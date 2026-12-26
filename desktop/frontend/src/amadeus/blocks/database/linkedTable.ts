/** The table a widget records into (contracts/widgetLink), found by its id and read live from dbStore. The link says where the
 *  table was last seen; renames, moves and copies are sorted out here.
 *  "Gone" is only said with proof that the table is in the trash (the engine looks there). Everything else that cannot be
 *  read is "elsewhere" (the link names another vault) or "unread". */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { linkedRecords, type LinkedRecords, type WidgetTableLink } from '../../../../../../tangu-agent/src/contracts/widgetLink'
import { MISSING_FIELD } from '../../../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { coerceForDisplay, sortsOf, viewsOf, type CellValue, type ColumnType, type DbColumn, type DbFile, type DbRow, type DbView } from '@amadeus-shared/db/schema'
import { applyFilters, applySorts } from '@amadeus-shared/db/viewQuery'
import { evalRowFormulas, isErrorValue, nowStr, todayStr } from '@amadeus-shared/db/formula'
import { computeRowsLookups } from '@amadeus-shared/db/lookup'
import { amadeus } from '../../api'
import { fileReferenceKey } from '../../store/fileIdentity'
import { useDbStore } from '../../store/dbStore'
import { usePageStore } from '../../store/pageStore'
import { kindOfIn } from './DatabaseEmbed'
import { resolveBaseType } from './propertyTypes'
import { linkLabel, rowLinkIds } from './rowLink'

export type LostTable = { status: 'gone'; trash?: string } | { status: 'elsewhere' } | { status: 'unread' }
export type LinkedTableState = { status: 'loading' } | { status: 'ok'; path: string; ref: string; db: DbFile } | LostTable

const DB_RE = /\.db$/i
const vaultName = (): string => {
  const s = usePageStore.getState()
  return s.onlineVault?.name ?? s.vaultRoot?.split(/[\\/]/).filter(Boolean).pop() ?? ''
}
const byName = (link: WidgetTableLink): LostTable => (link.vaultName && link.vaultName !== vaultName() ? { status: 'elsewhere' } : { status: 'unread' })

/** Every table file of the open vault, once all of them have been read. null = some could not be: no conclusion. */
async function scan(tableId: string): Promise<{ hits: string[] } | null> {
  const page = usePageStore.getState()
  if (page.filesPendingFor) return null
  const paths = page.files.filter((f) => DB_RE.test(f))
  await Promise.all(paths.map((p) => useDbStore.getState().load(p, p)))
  const { entries } = useDbStore.getState()
  const read = paths.map((p) => ({ p, e: entries[fileReferenceKey(p, p)] }))
  const hits = read.filter(({ e }) => e?.status === 'ok' && e.data?.tableId === tableId).map(({ p }) => p)
  return hits.length || read.every(({ e }) => e?.status === 'ok') ? { hits } : null
}

/** `ask`: the engine's word on a table that is not in the vault (it can look in the trash). Absent on web and phone. */
export function useLinkedTable(link: WidgetTableLink | null, ask?: () => Promise<LostTable>): LinkedTableState & { retry: () => void } {
  const root = usePageStore((s) => s.vaultRoot)
  const online = usePageStore((s) => s.onlineVault?.vaultId)
  const files = usePageStore((s) => s.files)
  const pending = usePageStore((s) => s.filesPendingFor)
  const gen = useDbStore((s) => s.gen)
  const [at, setAt] = useState<string | null>(null)
  const [lost, setLost] = useState<LostTable | null>(null)
  const [again, setAgain] = useState(0)
  const asked = useRef(ask)
  asked.current = ask
  const t = link?.t, hint = link?.db ?? ''
  const path = at ?? hint
  const entry = useDbStore((s) => (path ? s.entries[fileReferenceKey(path, path)] : undefined))
  const other = !!link?.vault && !!online && online !== link.vault
  useEffect(() => { setAt(null); setLost(null) }, [root, t, hint])
  useEffect(() => { if (t && root && !other && path) void useDbStore.getState().load(path, path) }, [t, path, gen, root, other, files])
  // A file moved outside the app leaves its old copy in dbStore: a path that is no longer in the list is looked up again.
  // `sure`: the list the lookup confirmed this path against (some files are never listed).
  const [sure, setSure] = useState<readonly string[] | null>(null)
  const listed = useMemo(() => !!pending || files.includes(path), [pending, files, path])
  const read = !!t && entry?.status === 'ok' && entry.path === path && entry.data?.tableId === t
  const hit = read && (listed || sure === files)
  const settled = !!entry && entry.status !== 'loading'
  useEffect(() => {
    if (!link || !root || other || hit || !settled) { if (hit) setLost(null); return }
    let live = true
    const to = (p: string): void => { if (!live) return; if (p !== path) setAt(p); else {
      setSure(files)
      // The file has the id, yet it may not read as a table here (a newer format, damaged): say so instead of loading forever.
      void useDbStore.getState().reload(p, p).catch(() => false).then(() => {
        const e = useDbStore.getState().entries[fileReferenceKey(p, p)]
        if (live && !(e?.status === 'ok' && e.data?.tableId === link.t)) setLost({ status: 'unread' })
      })
    } }
    void (async () => {
      if (amadeus.findDatabaseByTableId) {
        const found = await amadeus.findDatabaseByTableId(link.t, hint).catch(() => null)
        if (found?.status === 'found') { to(found.path); return }
        if (found?.status !== 'none') { if (live) setLost({ status: 'unread' }); return }
      } else {
        const all = await scan(link.t)
        if (all?.hits.length === 1) { to(all.hits[0]); return }
        if (!all || all.hits.length) { if (live) setLost({ status: 'unread' }); return }
      }
      const said = await asked.current?.().catch(() => null)
      if (live) setLost(said ?? byName(link))
    })()
    return () => { live = false }
  }, [t, hint, path, hit, settled, root, other, files, pending, gen, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const retry = (): void => { setLost(null); setAt(null); setAgain((n) => n + 1); if (hint) void useDbStore.getState().reload(hint, hint) }
  if (!link) return { status: 'loading', retry }
  if (other) return { status: 'elsewhere', retry }
  if (!root) return { status: 'unread', retry }
  if (read && (hit || !lost)) return { status: 'ok', path, ref: entry.identity ?? fileReferenceKey(path, path), db: entry.data!, retry }
  return { ...(lost ?? { status: 'loading' as const }), retry }
}

/** The view a link names; undefined = the table's rows as they are. A view that was deleted reads the same way, and the card says so. */
export const linkedView = (db: DbFile, link: WidgetTableLink): DbView | undefined => (link.view ? viewsOf(db).find((v) => v.id === link.view) : undefined)

export interface LinkedRows extends LinkedRecords {
  /** The view sorts: the first rows are the ones to show. */
  sorted: boolean
  /** Values in the date columns: only these are written as dates on the card. */
  dates: ReadonlySet<string>
}

/** The rows of the linked view as the card's records. null while the table (or one it links to) is still being read. */
export function useLinkedRows(link: WidgetTableLink | null, db: DbFile | null, used: readonly string[]): LinkedRows | null {
  const refs = useMemo(() => [...new Set((db?.columns ?? []).flatMap((c) => (c.refDb && (c.type === 'rowlink' || c.type === 'lookup') ? [c.refDb] : [])))], [db?.columns])
  const gen = useDbStore((s) => s.gen)
  useEffect(() => { for (const p of refs) void useDbStore.getState().load(p, p) }, [refs, gen])
  const others = useDbStore(useShallow((s) => refs.map((p) => s.entries[fileReferenceKey(p, p)])))
  // Conditions such as "this month" and formulas with today() or now() move with the clock.
  const usesNow = [db, ...others.map((e) => e?.data)].some((d) => d?.columns.some((c) => c.type === 'formula' && /\bnow\s*\(/i.test(c.formula ?? '')))
  const [clock, setClock] = useState(() => (usesNow ? nowStr() : todayStr()))
  useEffect(() => {
    const tick = (): void => setClock(usesNow ? nowStr() : todayStr())
    tick()
    const timer = setInterval(tick, 15_000)
    return () => clearInterval(timer)
  }, [usesNow])
  return useMemo(() => {
    if (!db || !link || others.some((e) => !e || e.status === 'loading')) return null
    return linkedRowsOf(link, db, used, (p) => others[refs.indexOf(p)]?.data ?? null)
  }, [db, link, refs, others, used, clock]) // eslint-disable-line react-hooks/exhaustive-deps -- clock: the rows are computed again when the day turns
}

/** Pure part of useLinkedRows. `tableAt`: the tables this one links to. */
export function linkedRowsOf(link: WidgetTableLink, db: DbFile, used: readonly string[], tableAt: (path: string) => DbFile | null): LinkedRows {
  const kindOf = kindOfIn(db.columns)
  const opts = { today: todayStr(), now: nowStr() }
  const computed = db.columns.some((c) => c.type === 'formula' || c.type === 'lookup')
  const lookups = db.columns.some((c) => c.type === 'lookup') ? computeRowsLookups(db, db.rows, tableAt, opts) : null
  const all: DbRow[] = !computed ? db.rows : db.rows.map((r, i) => {
    const cells = { ...r.cells, ...lookups?.[i] }
    return { ...r, cells: { ...cells, ...evalRowFormulas(db.columns, cells, opts) } }
  })
  const titles = (c: DbColumn, v: CellValue | undefined): string[] => {
    const target = c.refDb ? tableAt(c.refDb) : null
    return rowLinkIds(v).map((id) => { const row = target?.rows.find((x) => x.id === id); return row ? linkLabel(target!, row, c.titleCol) : id })
  }
  const show = (c: DbColumn, v: CellValue | undefined): CellValue => {
    if (c.type === 'rowlink') return titles(c, v)
    const from = c.type === 'lookup' ? c.refDb ?? db.columns.find((x) => x.id === c.lookupRel)?.refDb : undefined
    if (from && !tableAt(from)) return MISSING_FIELD
    return isErrorValue(v) ? MISSING_FIELD : v ?? null
  }
  const view = linkedView(db, link)
  const sorts = view ? sortsOf(view) : []
  const rows = applySorts(applyFilters(all, view?.filters, kindOf, view?.filterMode), sorts, (r, id) => {
    const c = db.columns.find((x) => x.id === id)
    if (!c) return ''
    if (c.type === 'rowlink') return titles(c, r.cells[id]).join(', ')
    const base = resolveBaseType(c.type), v = c.type === 'formula' || c.type === 'lookup' ? r.cells[id] ?? null : coerceForDisplay(r.cells[id], base)
    if (typeof v === 'number') return v
    if (base === 'number') return Number.NEGATIVE_INFINITY
    if (base === 'checkbox') return v === true ? 1 : 0
    return Array.isArray(v) ? v.join(', ') : String(v ?? '')
  })
  const days = db.columns.filter((c) => kindOf(c.id) === 'date')
  const dates = new Set(rows.flatMap((r) => days.map((c) => r.cells[c.id]).filter((v): v is string => typeof v === 'string')))
  return { ...linkedRecords(db, rows, link, used, show, (c) => kindOf(c.id) ?? ('text' as ColumnType)), sorted: sorts.length > 0, dates }
}
