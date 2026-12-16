import { useMemo, useSyncExternalStore } from 'react'
import { useDatabaseCore } from '../../plugins/databaseCore'
import type { DatabaseSourceChange, DatabaseSourceContribution, DatabaseSourceRecord, PluginContext } from '../../plugins/types'
import type { Inputs } from './combinedRows'

const empty: Inputs = { databases: [], notes: [], feeds: new Map(), ready: false, notesReady: false }
type Stop = () => void
type Live = { value: Inputs; listeners: Set<Stop>; stop: Stop }
// Only the raw read subscriptions are shared. Layout, selection, row actions and
// each embedded view's local filters stay with the component that owns them.
const pools = new WeakMap<PluginContext, Map<string, Live>>()

export function combinedInputs(context: PluginContext, sources: readonly string[], managing: boolean) {
  const ids = [...new Set(sources)].sort()
  const key = JSON.stringify([ids, managing])
  const read = () => pools.get(context)?.get(key)?.value ?? empty
  const subscribe = (notify: Stop) => {
    let pool = pools.get(context)
    if (!pool) pools.set(context, pool = new Map())
    let entry = pool.get(key)
    if (!entry) {
      const live: Live = { value: empty, listeners: new Set(), stop: () => {} }
      pool.set(key, live)
      live.stop = connect(context, ids, managing, patch => {
        live.value = { ...live.value, ...patch }
        for (const listener of live.listeners) listener()
      })
      entry = live
    }
    const listener = () => notify()
    entry.listeners.add(listener)
    return () => {
      if (!entry.listeners.delete(listener) || entry.listeners.size) return
      pool.delete(key)
      entry.stop()
    }
  }
  return { read, subscribe }
}

export function useInputs(context: PluginContext, sources: readonly string[], managing: boolean) {
  const key = JSON.stringify([...new Set(sources)].sort())
  const store = useMemo(() => combinedInputs(context, JSON.parse(key), managing), [context, key, managing])
  return useSyncExternalStore(store.subscribe, store.read, store.read)
}

function connect(context: PluginContext, ids: string[], managing: boolean, update: (patch: Partial<Inputs>) => void) {
  const calendar = ids.includes('tasks') || ids.includes('calendar')
  const paths = ids.filter(id => id.startsWith('db:')).map(id => id.slice(3))
  const off: Stop[] = []
  let alive = true
  const watch = (listen: () => Stop) => {
    try { off.push(listen()) } catch { /* unavailable until the source reconnects */ }
  }
  if ((managing || calendar || paths.length) && context.databases) {
    const databases = context.databases
    watch(() => databases.subscribe(({ databases, ready }) => {
      if (alive) update({ databases, ready })
    }, managing || calendar ? undefined : paths))
  }
  const { calendar: events, noteTasks } = context
  if (calendar && events?.subscribe) watch(() => events.subscribe!(snapshot => {
    if (alive) update({ calendar: snapshot })
  }))
  if (calendar && noteTasks) watch(() => noteTasks.subscribe(({ tasks, ready }) => {
    if (alive) update({ notes: ready ? tasks : [], notesReady: ready })
  }))

  const pluginIds = ids.filter(id => id.startsWith('plugin:'))
  let feeds = empty.feeds
  const active = new Map<string, { feed: DatabaseSourceContribution; stop: Stop }>()
  const detach = (id: string) => {
    const previous = active.get(id)
    if (!previous) return
    active.delete(id)
    try { previous.stop() } catch { /* isolate plugin teardown */ }
    feeds = new Map(feeds)
    feeds.delete(id)
    if (alive) update({ feeds })
  }
  const refresh = () => {
    for (const id of pluginIds) {
      const feed = useDatabaseCore.getState().feeds.get(id)
      if (!alive || feed === active.get(id)?.feed) continue
      detach(id)
      if (!alive || !feed || active.has(id) || useDatabaseCore.getState().feeds.get(id) !== feed) continue
      const link: { feed: DatabaseSourceContribution; stop: Stop } = { feed, stop: () => {} }
      active.set(id, link)
      const publish = (rows: readonly DatabaseSourceRecord[] | null) => {
        if (!alive || active.get(id) !== link) return
        const snapshot = readRecords(rows)
        if (!alive || active.get(id) !== link) return
        feeds = new Map(feeds)
        if (snapshot) {
          const updateRow = feed.update
          const fields = Array.isArray(feed.writable) ? [...feed.writable] : []
          if (typeof updateRow === 'function') for (const row of snapshot) {
            const revision = row.revision
            if (!revision) continue
            let busy = false
            const write = async (change: DatabaseSourceChange) => {
              if (busy || !alive || feeds.get(id) !== snapshot || active.get(id) !== link ||
                  useDatabaseCore.getState().feeds.get(id) !== feed) return false
              busy = true
              try {
                const ok = await updateRow.call(feed, row.id, revision, change)
                // A successful version must not be submitted again while awaiting publish.
                if (ok === true) return true
              } catch { /* keep the published value on errors */ }
              busy = false
              return false
            }
            writes.set(row, {
              toggle: fields.includes('done') && row.done !== undefined ? () => write({done: !row.done}) : undefined,
              move: fields.includes('date') && row.date && /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(row.date)
                ? (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && write({date: day + row.date!.slice(10)}) : undefined,
            })
          }
          feeds.set(id, snapshot)
        }
        else feeds.delete(id)
        update({ feeds })
      }
      // A plugin may initialize its data immediately after registerDatabaseSource
      // returns. Never call its subscription from inside the registration stack.
      queueMicrotask(() => {
        if (!alive || active.get(id) !== link || useDatabaseCore.getState().feeds.get(id) !== feed) return
        try {
          link.stop = feed.subscribe(publish)
          if (active.get(id) !== link) link.stop()
        } catch { if (active.get(id) === link) detach(id) }
      })
    }
  }
  if (pluginIds.length) {
    off.push(useDatabaseCore.subscribe(refresh))
    refresh()
  }
  return () => {
    alive = false
    for (const stop of off) { try { stop() } catch { /* isolate teardown */ } }
    for (const id of pluginIds) detach(id)
  }
}

const writes = new WeakMap<DatabaseSourceRecord, {
  toggle?: () => Promise<boolean>
  move?: (day: string) => false | Promise<boolean>
}>()
export const feedActions = (record: DatabaseSourceRecord) => writes.get(record)

function readRecords(rows: readonly DatabaseSourceRecord[] | null) {
  if (!Array.isArray(rows)) return
  try {
    const keys = new Set<string>()
    return rows.map(({ id, title, date, done, revision }) => {
      if (typeof id !== 'string' || !id || keys.has(id) || typeof title !== 'string') throw Error()
      keys.add(id)
      return { id, title, revision: typeof revision === 'string' ? revision : undefined, date: typeof date === 'string' ? date : undefined, done: typeof done === 'boolean' ? done : undefined }
    })
  } catch { return undefined }
}
