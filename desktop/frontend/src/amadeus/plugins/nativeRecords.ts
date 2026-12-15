import type { DatabaseSourceContribution, DatabaseSourceRecord } from './types'

// Only host-created providers own navigation. Never deserialize callbacks or
// trust a plugin with a similar source name. Keep details out of .db files.
export type NativeRecord = DatabaseSourceRecord & {
  from: string
  to: string
  category: string
  unread?: boolean
  report?: boolean
  link: string
  open: () => Promise<boolean>
}
type Publish = (rows: NativeRecord[] | null) => void
const native = new WeakMap<DatabaseSourceContribution, Map<string,NativeRecord>>()
export const isNativeSource = (source?: DatabaseSourceContribution) => !!source && native.has(source)
export function getNativeRecord(source: DatabaseSourceContribution | undefined, key: string) {
  const rows = source && native.get(source)
  if (!rows) return
  return rows.get(JSON.parse(key)[1])
}

// One live subscription per provider even with several embeds open.
export function nativeFeed(id: string, label: () => string, watch: (publish:Publish) => () => void) {
  const records = new Map<string,NativeRecord>()
  type Listener = Parameters<DatabaseSourceContribution['subscribe']>[0]
  const listeners = new Set<Listener>()
  let current: DatabaseSourceRecord[] | null = null
  let stop: (() => void) | undefined
  let generation = 0
  const feed: DatabaseSourceContribution = {
    id, get title() { return label() },
    subscribe(listener) {
      listeners.add(listener)
      listener(current)
      if (!stop) {
        const ticket = ++generation
        stop = watch(rows => {
          if (generation !== ticket) return
          records.clear()
          for (const row of rows ?? []) records.set(row.id,row)
          current = rows && Array.from(records.values(), ({id,title,date}) => ({id,title,date}))
          for (const publish of listeners) publish(current)
        })
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return
        generation++
        records.clear()
        current = null
        stop?.()
        stop = undefined
      }
    },
  }
  native.set(feed,records)
  return feed
}
