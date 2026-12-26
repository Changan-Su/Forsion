import type { TaskNote } from './taskNotes'

type Position = { priority: number; date: number; note?: TaskNote }
export type Stay = { scope: string; source: unknown; seen: Map<string, Position> }

export function previousRows(stay: Stay | null, scope: string, source: unknown) {
  return stay?.scope === scope && stay.source === source ? stay.seen : new Map<string, Position>()
}

export function retained(seen: ReadonlyMap<string, Position>, key: string) {
  const prior = seen.get(key)
  return prior?.priority === 3 ? undefined : prior
}

/** 只保留仍在列表里的行。待批解除时丢掉整条记录，避免恢复更早的失败。 */
export function settle<T extends Position & { key: string }>(rows: T[], seen: ReadonlyMap<string, Position>) {
  const order = new Map<string, number>()
  for (const key of seen.keys()) order.set(key, order.size)
  const sorted = rows.map(row => {
    const prev = retained(seen, row.key)
    if (prev && (prev.priority > row.priority || (prev.priority === row.priority && prev.date > row.date))) {
      return { ...row, priority: prev.priority, date: prev.date }
    }
    return row
  }).sort((a, b) => b.priority - a.priority || b.date - a.date
    || (order.get(a.key) ?? seen.size) - (order.get(b.key) ?? seen.size))
  const next = new Map<string, Position>()
  for (const { key, priority, date, note } of sorted) next.set(key, { priority, date, note })
  return { sorted, next }
}
