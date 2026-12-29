/**
 * 聊天里日程 / 笔记卡(views/chat2/AmadeusCards)唯一的宿主依赖(check:tanguboundary):读日历行补全信息、日历颜色、
 * 打开日历 Space、打开笔记。卡片动态 import 本文件(日历那批 store 在 node 单测里活不下来)。
 * 读失败 ≠ 空:没读到的行 / 还没加载完的库 / 认不出唯一一张表的 = 查不到(未知),卡只显示参数里有的内容,不据此判成「已删除」。
 * 订阅共享:所有日程卡共用一份按当前智库算的索引,最后一张卡卸载时停掉监听。
 */
import { useSpaceStore } from '@lcl/engine'
import { parseCalDate } from '@amadeus-shared/db/calDate'
import { markedAmadeusRoots } from '../../../../tangu-agent/src/contracts/sessionDefaults'
import { getAggDb, watchAllDatabases, firstDateCol, firstCheckboxCol, type AggDb } from './store/dbAggregateStore'
import { resolveCalendarMembers, watchHumanCal, withHumanCal } from './store/calendarMembers'
import { useDbStore } from './store/dbStore'
import { HUMAN_CAL } from './store/humanCalendarIo'
import { useCalendarConfig, colorForDb } from './store/calendarConfigStore'
import { usePageStore } from './store/pageStore'
import { calendarAvailable } from '../builtins/calendar'
import { openSpaceWithTarget } from './plugins/openTargets'
import { calendarOpenTarget, CALENDAR_PLUGIN_ID } from './calendarOpenTarget'
import { amadeusAvailable } from '../features/runtime'
import { openDb, openDbAt, openNote } from '../amadeusNav'
import { useApp } from '../stores/appStore'
import { refForSession } from '../services/engine/targets'

export interface CalRowInfo {
  title: string
  start?: string
  end?: string
  /** set = parsed; empty = the date cell is blank; unknown = something is there the calendar cannot read. */
  dateState: 'set' | 'empty' | 'unknown'
  done?: boolean
  calendar: string
}

export interface CalLookup {
  /** The row of the calendar the call named (database path, else a display name only one table has); undefined = unknown. */
  row(calendar: string | undefined, id: string): CalRowInfo | undefined
  /** Colour the calendar view gives that calendar (same resolution as `row`). */
  color(calendar: string | undefined): string | undefined
  /** Database path of that calendar (same resolution as `row`); undefined = unknown. */
  path(calendar: string | undefined): string | undefined
}

/** The calendar Space is installed and enabled on this host (plugin off / web / mobile without it → no open button). */
export const calendarOpenable = (): boolean => calendarAvailable() && useSpaceStore.getState().spaces.some((s) => s.id === 'calendar')

/**
 * The note this session wrote is in the vault open right now, on this machine. The receipt only has a relative path, so
 * the session must be local (not a Unit's) and every vault it has run in (its marked Amadeus roots, or a cwd at the vault
 * root) must be exactly the active vault; anything else (remote session, no active vault, no session config) = cannot tell.
 */
export function noteOpenable(sessionId: string | undefined): boolean {
  if (!amadeusAvailable() || !sessionId || refForSession(sessionId).kind !== 'home') return false
  const vault = usePageStore.getState().vaultRoot
  if (!vault) return false
  // The engine's stored config only (the session list row): the local configBySession gets the active vault stamped in
  // when history loads, which would make any session look pinned to whatever vault is open now.
  const s = useApp.getState()
  const cfg = [...s.sessions, ...s.archivedSessions].find((x) => x.id === sessionId)?.agent_config
  if (!cfg || typeof cfg !== 'object') return false
  const roots = new Set(markedAmadeusRoots(cfg))
  if (cfg.cwd === vault) roots.add(vault)
  return roots.size === 1 && roots.has(vault)
}

/** Same question for a table the agent changed: an online library is named by its id, a local vault as for notes. */
export function tableOpenable(sessionId: string | undefined, vault: string | undefined): boolean {
  if (!vault) return !usePageStore.getState().onlineVault && noteOpenable(sessionId)
  return amadeusAvailable() && !!sessionId && refForSession(sessionId).kind === 'home' && usePageStore.getState().onlineVault?.vaultId === vault
}

/** `view`: stop on this saved view, by name. */
export const openTable = (db: string, view?: string): void => (view ? openDbAt(db, { view }) : openDb(db))

/** Re-check noteOpenable when the active vault or the session list changes. */
export function watchNoteOpenable(cb: () => void): () => void {
  let vault = usePageStore.getState().vaultRoot
  const offPage = usePageStore.subscribe((s) => { if (s.vaultRoot !== vault) { vault = s.vaultRoot; cb() } })
  let rows = [useApp.getState().sessions, useApp.getState().archivedSessions]
  const offApp = useApp.subscribe((s) => { if (s.sessions !== rows[0] || s.archivedSessions !== rows[1]) { rows = [s.sessions, s.archivedSessions]; cb() } })
  return () => { offPage(); offApp() }
}

interface Table { db: AggDb; dateCol?: string; boxCol?: string; color?: string }

function buildLookup(all: AggDb[]): CalLookup {
  const vault = usePageStore.getState().vaultRoot ?? ''
  const byVault = useCalendarConfig.getState().byVault
  const human = useDbStore.getState().entries[HUMAN_CAL]?.status === 'ok' ? getAggDb(HUMAN_CAL) : null
  const members = withHumanCal(human, resolveCalendarMembers(all, vault, byVault), vault)
  const byPath = new Map<string, Table>()
  members.forEach((m, i) => {
    byPath.set(m.db.path, { db: m.db, dateCol: m.dateCol, boxCol: m.checkboxCol ?? firstCheckboxCol(m.db)?.id, color: colorForDb(vault, byVault, m.db.path, i) })
  })
  // Non-member databases with a date column can still hold the row the tool wrote.
  for (const db of all) if (!byPath.has(db.path)) byPath.set(db.path, { db, dateCol: firstDateCol(db)?.id, boxCol: firstCheckboxCol(db)?.id })
  const byName = new Map<string, Table[]>()
  // Same names the tool accepts: display name, or the file name without .db (the path itself is byPath).
  for (const t of byPath.values()) for (const n of new Set([t.db.name, (t.db.path.split('/').pop() ?? '').replace(/\.db$/i, '')])) byName.set(n, [...(byName.get(n) ?? []), t])
  const table = (calendar: string | undefined): Table | undefined => {
    if (!calendar) return undefined
    const exact = byPath.get(calendar)
    if (exact) return exact
    const named = byName.get(calendar)
    return named?.length === 1 ? named[0] : undefined // two tables with that name: cannot tell which
  }
  return {
    row(calendar, id) {
      const t = table(calendar)
      const r = t?.db.rows.find((x) => x.rowId === id)
      if (!t || !r) return undefined
      const cell = t.dateCol ? r.cells[t.dateCol] : undefined
      const cal = parseCalDate(cell as string)
      const dateState = !t.dateCol ? 'unknown' : cal ? 'set' : cell == null || cell === '' ? 'empty' : 'unknown'
      return { title: r.name, start: cal?.start, end: cal?.end, dateState, done: t.boxCol ? r.cells[t.boxCol] === true : undefined, calendar: t.db.name }
    },
    color: (calendar) => table(calendar)?.color,
    path: (calendar) => table(calendar)?.db.path,
  }
}

const subscribers = new Set<(l: CalLookup) => void>()
let current: CalLookup | null = null
let stop: (() => void) | null = null

function start(): void {
  let all: AggDb[] = []
  const emit = (): void => {
    current = buildLookup(all)
    for (const cb of subscribers) cb(current)
  }
  const offHuman = watchHumanCal()
  const offDbs = watchAllDatabases((dbs) => { all = dbs; emit() })
  let vault = usePageStore.getState().vaultRoot
  const offs = [
    useDbStore.subscribe(emit),
    useCalendarConfig.subscribe(emit),
    usePageStore.subscribe((s) => { if (s.vaultRoot !== vault) { vault = s.vaultRoot; emit() } }),
  ]
  stop = () => { offHuman(); offDbs(); for (const off of offs) off() }
}

/** Share one watch of the active vault's calendars between all event cards; the last card to leave stops it. */
export function watchCalendars(cb: (l: CalLookup) => void): () => void {
  if (!calendarAvailable()) return () => {}
  subscribers.add(cb)
  if (!stop) start()
  else if (current) cb(current)
  return () => {
    if (!subscribers.delete(cb) || subscribers.size) return
    stop?.()
    stop = null
    current = null
  }
}

/** Open the calendar Space at `day` with row `rowId` of database `db` highlighted. The calendar view is the Forsion Calendar
 *  plugin's, so the host hands it the place as an open target in the plugin's name (the same path as its own
 *  `ctx.app.openSpace(id, { target })`, which also respects a Space locked to its own window). A calendar plugin that does
 *  not take open targets yet just shows the Space, as before. */
export function openCalendarAt(day: string | null, rowId?: string, db?: string): void {
  void openSpaceWithTarget(CALENDAR_PLUGIN_ID, 'calendar', { value: calendarOpenTarget(day, db, rowId) }, { kind: 'chat-card' })
}

/** Open the note only if this session's vault is still the active one (checked again at click time). */
export function openNoteFromChat(path: string, sessionId: string | undefined): boolean {
  if (!noteOpenable(sessionId)) return false
  void openNote(path)
  return true
}
