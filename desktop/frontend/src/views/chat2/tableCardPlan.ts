/**
 * Which table card goes after which tool call (pure; drawn by TableChangeCards). Queries: planTableQueries. Changes: One card per table per message,
 * after the last call that changed it, holding everything the message did to that table. The rows come from the
 * structured half of the tool result (`metadata.tableChange`), so they are what was written at that moment.
 */
import type { ToolEvent } from '../../types'
import type { TableChange, TableColumnInfo, TableRowEdit, TableRowInfo, TableRows } from '../../../../../tangu-agent/src/contracts/tableChange'
import { isInflightTool } from '../../tangu/inflightTool'

export interface TableCardSpec extends TableRows {
  /** Stable for the card while the message grows: vault + table path. */
  key: string
  db: string
  vault?: string
  name: string
  /** Change ids in the order they were made: what the undo call takes. */
  ids: string[]
}

/** The live card after a query: where it looked is in event.dbCard, the rows are read by the card itself. */
export interface TableQuerySpec { key: string; query: ToolEvent; db: string; vault?: string }

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Cells once `edit` is in. It lists only filled cells, so the ones it emptied have to go. */
function after(row: TableRowInfo, edit: TableRowEdit): TableRowInfo['cells'] {
  const cells = { ...row.cells, ...edit.cells }
  for (const x of edit.changed) if (!(x.col in edit.cells)) delete cells[x.col]
  return cells
}

/** Columns of all changes, in table order as far as each change shows it; option colours are joined. */
function joinColumns(lists: TableColumnInfo[][]): TableColumnInfo[] {
  const out: TableColumnInfo[] = []
  for (const list of lists) {
    let at = 0
    for (const c of list) {
      const i = out.findIndex((x) => x.id === c.id)
      if (i < 0) { out.splice(at, 0, c); at++; continue }
      out[i] = { ...out[i], ...c, ...(out[i].chips || c.chips ? { chips: { ...out[i].chips, ...c.chips } } : {}) }
      at = i + 1
    }
  }
  return out
}

/**
 * Several changes to one table read as one: a row added and then edited is an added row with its final values, a cell
 * edited twice goes from its first value to its last, a row added and then deleted is not there at all.
 */
export function joinChanges(changes: TableChange[]): TableRows {
  if (changes.length === 1) { const { columns, added, edited, deleted, counts, newOptions } = changes[0]; return { columns, added, edited, deleted, counts, ...(newOptions ? { newOptions } : {}) } }
  const added = new Map<string, TableRowInfo>()
  const edited = new Map<string, TableRowEdit>()
  const deleted = new Map<string, TableRowInfo>()
  // The lists may be cut, so totals are the calls' own counts minus the overlaps that can be seen.
  const counts = { added: 0, edited: 0, deleted: 0 }
  for (const c of changes) {
    counts.added += c.counts.added; counts.edited += c.counts.edited; counts.deleted += c.counts.deleted
    for (const r of c.added) added.set(r.id, r)
    for (const r of c.edited) {
      const fresh = added.get(r.id)
      if (fresh) {
        counts.edited--
        added.set(r.id, { id: r.id, cells: after(fresh, r) })
        continue
      }
      const prev = edited.get(r.id)
      if (!prev) { edited.set(r.id, r); continue }
      counts.edited--
      const cells = new Map(prev.changed.map((x) => [x.col, x]))
      for (const y of r.changed) cells.set(y.col, { ...y, before: cells.has(y.col) ? cells.get(y.col)!.before : y.before })
      const changed = [...cells.values()].filter((x) => !same(x.before, x.after))
      if (changed.length) edited.set(r.id, { id: r.id, cells: after(prev, r), changed })
      else { edited.delete(r.id); counts.edited-- }
    }
    for (const r of c.deleted) {
      if (added.delete(r.id)) { counts.added--; counts.deleted--; continue }
      const prev = edited.get(r.id)
      if (prev) { edited.delete(r.id); counts.edited-- }
      // Show the row as it was before this message, not half way through it.
      deleted.set(r.id, prev ? { id: r.id, cells: { ...r.cells, ...Object.fromEntries(prev.changed.map((x) => [x.col, x.before])) } } : r)
    }
  }
  const newOptions = changes.flatMap((c) => c.newOptions ?? [])
  return {
    ...(newOptions.length ? { newOptions } : {}),
    columns: joinColumns(changes.map((c) => c.columns)),
    added: [...added.values()], edited: [...edited.values()], deleted: [...deleted.values()],
    counts: { added: Math.max(counts.added, added.size), edited: Math.max(counts.edited, edited.size), deleted: Math.max(counts.deleted, deleted.size) },
  }
}

/** Tool call id → the card drawn after it. */
export function planTableCards(events: ToolEvent[] | undefined): Map<string, TableCardSpec> {
  const byTable = new Map<string, { last: string; changes: TableChange[] }>()
  for (const ev of events ?? []) {
    const c = ev.tableChange
    if (!c || !ev.done || ev.isError || ev.parked || isInflightTool(ev)) continue
    const key = `${c.vault ?? ''}|${c.db}`
    const cur = byTable.get(key)
    if (cur) { cur.last = ev.id; cur.changes.push(c) } else byTable.set(key, { last: ev.id, changes: [c] })
  }
  return new Map([...byTable].map(([key, { last, changes }]) => {
    const now = changes[changes.length - 1]
    return [last, { key, db: now.db, ...(now.vault ? { vault: now.vault } : {}), name: now.name, ids: changes.map((c) => c.changeId), ...joinChanges(changes) }]
  }))
}

/** Tool call id → the query card drawn after it. One card per table per message: the last query wins, also when it has
 *  no card, and a table the message also changed has its change card instead. */
export function planTableQueries(events: ToolEvent[] | undefined): Map<string, TableQuerySpec> {
  const changed = new Set([...planTableCards(events).values()].map((c) => c.key))
  const byTable = new Map<string, TableQuerySpec>()
  for (const ev of events ?? []) {
    const c = ev.dbCard
    if (!c || !ev.done || ev.isError || ev.parked || isInflightTool(ev)) continue
    const key = `${c.vault ?? ''}|${c.db}`
    if (c.none) byTable.delete(key)
    else if (!changed.has(key)) byTable.set(key, { key, query: ev, db: c.db, ...(c.vault ? { vault: c.vault } : {}) })
  }
  return new Map([...byTable.values()].map((s) => [s.query.id, s]))
}
