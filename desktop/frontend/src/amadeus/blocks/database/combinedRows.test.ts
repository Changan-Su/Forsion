import { describe, expect, it, vi } from 'vitest'
import { renameDbMetadata } from '@amadeus-shared/db/renameMetadata'
import { parseDb, serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import { combinedInputs } from './combinedInputs'
import type { DatabaseSourceRecord, PluginCalendarSnapshot, PluginContext, PluginDatabase } from '../../plugins/types'
import { basePair, collectRows, type Inputs } from './combinedRows'
import { registerFeed, useDatabaseCore } from '../../plugins/databaseCore'

const file: DbFile = {
  version: 2, name: 'Work', columns: [{ id: 'name', name: 'Name', type: 'text' }],
  rows: [], views: [{ id: 'a', type: 'combined', name: 'Overview', combined: basePair }],
}
const db: PluginDatabase = {
  path: 'work.db', kind: 'table', name: 'Work', columns: [],
  rows: [{ id: 'one', cells: { due: '2026-12-14T11:00', done: false }, name: 'Same' }],
}
const calendar = {
  members: [{ path: db.path, dateCol: 'due', checkboxCol: 'done' }], hidden: [], ready: true,
  overlays: [], icsSubscriptions: [], defaultPath: null, colors: {},
} satisfies PluginCalendarSnapshot
const input: Inputs = { databases: [db], calendar, notesReady: true, ready: true, notes: [], feeds: new Map() }
const setCell = vi.fn(() => true)
const ctx = { databases: { setCell } } as unknown as PluginContext
const run = (sources: string[], data = input) => collectRows({ ...basePair, sources }, data, ctx, db.path, db, vi.fn(), () => false)

describe('combined database views', () => {
  it('round-trips configuration and rejects empty or invalid layouts', () => {
    const raw = serializeDb(file)
    expect(JSON.parse(raw).version).toBe(3)
    expect(JSON.parse(serializeDb({ ...file, views: [] })).version).toBe(2)
    expect(parseDb(raw)).toMatchObject({ ok: true, data: { views: file.views } })
    for (const patch of [{ sources: [] }, { left: 'not-a-layout' }]) {
      expect(parseDb(JSON.stringify({ ...file, views: [{ ...file.views![0], combined: { ...basePair, ...patch } }] })).ok).toBe(false)
    }
  })
  it('renames only database references, preserving row strings, unrelated keys and plugin IDs', () => {
    const sources = ['db:old.db', 'plugin:example:old', 'db:b.db']
    const raw = JSON.stringify({ ...file, views: [{ ...file.views![0], combined: { ...basePair, sources } }],
      rows: [{ id: 'r', cells: { name: 'db:old.db' } }], other: { sources } })
    const next = renameDbMetadata(raw, path => path === 'old.db' ? 'new.db' : path)
    expect(next).toBe(raw.replace('"sources":["db:old.db"', '"sources":["db:new.db"'))
    expect(renameDbMetadata(raw, path => path)).toBe(raw)
  })
  it('coalesces by original identity, guards writeback and preserves the time', () => {
    const { items, duplicates } = run(['self', 'tasks', 'calendar'])
    expect(items).toHaveLength(1)
    expect(duplicates).toBe(2)
    expect(items[0].via).toEqual(['tasks', 'calendar', 'self'])
    expect(run(['calendar']).items[0].source).toBe('calendar')
    expect(items[0].toggle?.()).toBe(true)
    expect(setCell).toHaveBeenCalledExactlyOnceWith(db.path, 'one', 'done', true, { value: false })
    items[0].move?.('2026-12-15')
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'due', '2026-12-15T11:00', { value: '2026-12-14T11:00' })
  })
  it('keeps equal titles from different origins separate and never writes to a provider', () => {
    const key = 'plugin:review:cards'
    const feeds = new Map([[key, [{ id: 'one', title: 'Same', date: '2026-12-14' }]]])
    const result = run(['self', key], { ...input, feeds })
    expect(result.items).toHaveLength(2)
    expect(result.items[1].toggle).toBeUndefined()
    expect(result.items[1].move).toBeUndefined()
    expect(run([key]).unavailable.has(key)).toBe(true)
    expect(run([key], { ...input, feeds: new Map([[key, []]]) }).unavailable.size).toBe(0)
  })
  it('counts a single note once across different folder views and retains both filters', () => {
    const databases = ['a.db', 'b.db'].map(path => ({ ...db, kind: 'notes' as const, path }))
    const result = run(['db:a.db', 'db:b.db'], { ...input, databases })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].via).toEqual(['db:a.db', 'db:b.db'])
    expect(result.duplicates).toBe(1)
  })
  it('retains read-only overlays, excludes other vaults and agents and respects calendar visibility', () => {
    const overlays = (['ics', 'agent', 'otherVault'] as const).map(origin => ({
      ...db, origin, path: origin, columns: [{ id: 'due', name: 'Date', type: 'date', base: 'date' as const }],
    }))
    const result = run(['calendar'], { ...input, calendar: { ...calendar, overlays, hidden: [db.path] } })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].key).toContain('ics')
    expect(result.items[0].move).toBeUndefined()
    expect(result.items[0].toggle).toBeUndefined()
    expect(run(['tasks'], { ...input, calendar: { ...calendar, myCalendar: 'unknown' } }).unavailable.has('tasks')).toBe(true)
  })
  it('rejects stale note locations and coalesces a scheduled note task', () => {
    const note = { id: 'a.md:1', path: 'a.md', checked: false, isTask: true, text: 'One', due: '2026-12-14', heading: '', title: 'A', tags: [] }
    const { items } = run(['tasks', 'calendar'], { ...input, databases: [], notes: [note] })
    const loading = run(['tasks'], { ...input, notes: [note], notesReady: false })
    expect(loading.items.map(item => item.title)).toEqual(['Same'])
    expect(loading.unavailable.has('tasks')).toBe(true)
    const task = items.find(row => row.title === 'One')!
    expect(task.via).toEqual(['tasks', 'calendar'])
    expect(task.toggle?.()).toBe(false)
    expect(task.move?.('2026-12-15')).toBe(false)
  })
  it('honors disabled plugins, duplicate registration and disposal', () => {
    const feed = { id: 'cards', title: 'Cards', subscribe: () => () => {} }
    const off = registerFeed('demo', feed)
    expect(() => registerFeed('demo', feed)).toThrow()
    off()
    expect(useDatabaseCore.getState().feeds.size).toBe(0)
  })
})

describe('combined field mappings', () => {
  const mappings = [{ source: 'self', title: 'subject', date: 'next', done: 'ready' }]
  const subject: PluginDatabase = { ...db,
    columns: ['text','date','checkbox'].map((base,i) => ({ id: ['subject','next','ready'][i], base, type: base, name: base })),
    rows: [{ ...db.rows[0], cells: { ...db.rows[0].cells, subject: 'Alpha', next: '2026-12-17T14:00', ready: true } }],
  }
  it('keeps source identity, redirects only mapped writes, and never falls back to a different writable field', () => {
    const runMapped = (self: PluginDatabase) => collectRows({ ...basePair, mappings }, input, ctx, db.path, self, vi.fn(), () => false)
    const [item] = runMapped(subject).items
    expect(item).toMatchObject({ title: 'Alpha', day: '2026-12-17', done: true })
    item.toggle!()
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'ready', undefined, { value: true })
    item.move!('2026-12-20')
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'next', '2026-12-20T14:00', { value: '2026-12-17T14:00' })
    const stale = runMapped(db)
    expect(stale.unavailable.has('self')).toBe(true)
    expect(stale.items[0].toggle).toBeUndefined()
    expect(stale.items[0].move).toBeUndefined()
  })
  it('uses original member columns for merged tasks and events', () => {
    const spec = { ...basePair, sources: ['self', 'tasks', 'calendar'], mappings }
    const [item] = collectRows(spec, input, ctx, db.path, subject, vi.fn(), () => false).items
    expect(item).toMatchObject({ day: '2026-12-14', done: false })
    item.toggle!()
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'done', true, { value: false })
    item.move!('2026-12-20')
    expect(setCell).toHaveBeenLastCalledWith(db.path, 'one', 'due', '2026-12-20T11:00', { value: '2026-12-14T11:00' })
  })
  it('upgrades only mapped files, follows source renames and leaves field IDs unchanged', () => {
    const source = 'db:old.db'
    const combined = { ...basePair, sources: [source], mappings: [{ source, title: source }] }
    const raw = serializeDb({ ...file, views: [{ ...file.views![0], combined }] })
    expect(JSON.parse(raw).version).toBe(4)
    expect(JSON.parse(renameDbMetadata(raw, () => 'new.db')).views[0].combined).toMatchObject({
      sources: ['db:new.db'], mappings: [{ source: 'db:new.db', title: source }],
    })
  })
})

describe('combined source subscriptions', () => {
  it('shares reads across three placements, releasing only on last unmount', () => {
    const stop = vi.fn()
    const subscribe = vi.fn((publish: (state: { databases: PluginDatabase[]; ready: boolean }) => void) => {
      publish({ databases: [db], ready: true })
      return stop
    })
    const context = { databases: { subscribe } } as unknown as PluginContext
    const a = combinedInputs(context, ['db:b.db', 'db:work.db'], false)
    const b = combinedInputs(context, ['db:work.db', 'db:b.db', 'db:work.db'], false)
    const c = combinedInputs(context, ['db:b.db', 'db:work.db'], false)
    expect(subscribe).not.toHaveBeenCalled()
    const listeners = [vi.fn(), vi.fn(), vi.fn()]
    const disconnect = [a, b, c].map((store, i) => store.subscribe(listeners[i]))
    expect(subscribe).toHaveBeenCalledOnce()
    expect(subscribe).toHaveBeenCalledWith(expect.any(Function), ['b.db', 'work.db'])
    expect(a.read()).toBe(b.read())
    expect(c.read().databases).toEqual([db])
    disconnect[1]()
    subscribe.mock.calls[0][0]({ databases: [], ready: true })
    expect(listeners.map(fn => fn.mock.calls.length)).toEqual([1, 0, 1])
    disconnect[0]()
    expect(stop).not.toHaveBeenCalled()
    disconnect[2]()
    disconnect[2]()
    expect(stop).toHaveBeenCalledOnce()
    expect(a.read().ready).toBe(false)
    const unmount = b.subscribe(vi.fn())
    subscribe.mock.calls[0][0]({ databases: [], ready: true })
    expect(b.read().databases).toEqual([db])
    unmount()
  })

  it('keeps different contexts, requested tables and management subscriptions independent', () => {
    const subscribe = vi.fn(() => vi.fn())
    const context = { databases: { subscribe } } as unknown as PluginContext
    const a = combinedInputs(context, ['db:work.db'], false)
    const b = combinedInputs({ ...context }, ['db:work.db'], false)
    const c = combinedInputs(context, ['db:private.db'], false)
    const d = combinedInputs(context, ['db:work.db'], true)
    const off = [a, b, c, d].map(store => store.subscribe(vi.fn()))
    expect(subscribe).toHaveBeenCalledTimes(4)
    expect(subscribe).toHaveBeenLastCalledWith(expect.any(Function), undefined)
    off.forEach(fn => fn())
  })

  it('waits for registration to finish and skips cancelled plugin starts', async () => {
    const store = combinedInputs(ctx, ['plugin:demo:late'], false)
    const off = store.subscribe(vi.fn())
    let initialized = false
    const subscribe = vi.fn((send: (rows: readonly DatabaseSourceRecord[]) => void) => {
      if (!initialized) throw Error('Registration is still running')
      send([{ id: 'one', title: 'Ready' }])
      return vi.fn()
    })
    const plugin = { id: 'late', title: 'Late', subscribe }
    registerFeed('demo', plugin)()
    const stop = registerFeed('demo', plugin)
    try {
      expect(subscribe).not.toHaveBeenCalled()
      initialized = true
      await Promise.resolve()
      expect(subscribe).toHaveBeenCalledOnce()
      expect(store.read().feeds.get('plugin:demo:late')?.[0].title).toBe('Ready')
    } finally { stop(); off() }
  })

  it('reconnects only the affected read-only plugin and rejects stale results', async () => {
    const key = 'plugin:demo:agenda'
    const sources = [key, 'tasks']
    const notes = vi.fn(() => vi.fn())
    const scope = { noteTasks: { subscribe: notes } } as unknown as PluginContext
    const stores = [0, 1, 2].map(() => combinedInputs(scope, sources, false))
    const unsub = stores.map(store => store.subscribe(vi.fn()))
    const read = stores[0].read
    const stop = vi.fn()
    const subscribe = vi.fn((publish: (rows: readonly DatabaseSourceRecord[] | null) => void) => {
      publish([{ id: 'a', title: 'First', done: true }])
      return stop
    })
    const plugin = { id: 'agenda', title: 'Agenda', subscribe }
    const result = () => run([key], read())
    let disable = registerFeed('demo', plugin)
    try {
      await Promise.resolve()
      expect(subscribe).toHaveBeenCalledOnce()
      expect(result().items[0].toggle).toBeUndefined()
      disable()
      expect(stop).toHaveBeenCalledOnce()
      expect(result().unavailable.has(key)).toBe(true)
      disable = registerFeed('demo', plugin)
      await Promise.resolve()
      expect(subscribe).toHaveBeenCalledTimes(2)
      subscribe.mock.calls[0][0](null)
      expect(result().items[0].title).toBe('First')
      subscribe.mock.calls[1][0]([{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }])
      expect(result().unavailable.has(key)).toBe(true)
      subscribe.mock.calls[1][0]([])
      expect(result().unavailable.has(key)).toBe(false)
      expect(notes).toHaveBeenCalledOnce()
    } finally {
      unsub.forEach(fn => fn())
      disable()
    }
    expect(stop).toHaveBeenCalledTimes(2)
  })
})

describe('dashboard views', () => {
  it('intersects local and transient selections without changing the source', async () => {
    const { scopedRows, inRange } = await import('./linkedCards')
    const rows = ['A','B','C'].map((name,i) => ({id:name,cells:{name,priority:i===2?'low':'high'}}))
    const data = { ...file, columns: [...file.columns,{id:'priority',name:'Priority',type:'text'}] }
    const local = {dashField:'priority',dashEquals:'high'}
    expect(scopedRows(rows,data,local)).toHaveLength(2)
    expect(scopedRows(rows,data,local,{owner:'chart',scope:'',field:'name',value:'B'})).toEqual([rows[1]])
    expect(scopedRows(rows,data,{dashField:'missing'})).toEqual([])
    expect(rows).toHaveLength(3)
    expect(inRange('2026-12-20','week','2026-12-15')).toBe(true)
    expect(inRange('2026-12-21','week','2026-12-15')).toBe(false)
    expect(inRange('2026-12-14','today','2026-12-15')).toBe(false)
  })
})

it('writes only advertised fields with the observed revision and drops stale or repeated clicks', async () => {
  const key = 'plugin:demo:write'
  const store = combinedInputs(ctx, [key], false)
  let publish!: (rows: DatabaseSourceRecord[]) => void
  const update = vi.fn(async () => true)
  const off = registerFeed('demo', {
    id: 'write', title: 'Write', writable: ['done', 'date'], update,
    subscribe(fn) { publish = fn; return () => {} },
  })
  const stop = store.subscribe(vi.fn())
  const item = () => run([key], store.read()).items[0]
  try {
    await Promise.resolve()
    const row = { id: 'a', title: 'A', done: false, date: '2026-10-01T17:20' }
    publish([row])
    expect(item().toggle).toBeUndefined()
    publish([{ ...row, revision: '1' }])
    const stale = item()
    publish([{ ...row, revision: '2' }])
    expect(await stale.toggle!()).toBe(false)
    const current = item()
    expect(await Promise.all([current.toggle!(), current.toggle!()])).toEqual([true, false])
    expect(update).toHaveBeenCalledWith('a', '2', { done: true })
    publish([{ ...row, revision: '3' }])
    update.mockResolvedValueOnce(false)
    expect(await item().move!('2026-10-03')).toBe(false)
    expect(update).toHaveBeenLastCalledWith('a', '3', { date: '2026-10-03T17:20' })
    const last = item()
    off()
    expect(await last.toggle!()).toBe(false)
    expect(update).toHaveBeenCalledTimes(2)
  } finally { stop(); off() }
})
