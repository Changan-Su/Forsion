/**
 * 聊天里日程 / 笔记卡(views/chat2/AmadeusCards)唯一的宿主依赖(check:tanguboundary):读日历行补全信息、日历颜色、
 * 打开日历 Space 定位到那天那条、打开笔记。卡片动态 import 本文件(日历那批 store 在 node 单测里活不下来)。
 * 读失败 ≠ 空:没读到的行 / 还没加载完的库 = 不在结果里,卡只显示参数里有的内容,不据此判成「已删除」。
 */
import { setActiveSpace, useSpaceStore } from '@lcl/engine'
import { parseCalDate } from '@amadeus-shared/db/calDate'
import { getAggDb, watchAllDatabases, firstDateCol, firstCheckboxCol, type AggDb } from './store/dbAggregateStore'
import { resolveCalendarMembers, watchHumanCal, withHumanCal } from './store/calendarMembers'
import { useDbStore } from './store/dbStore'
import { HUMAN_CAL } from './store/humanCalendarIo'
import { useCalendarConfig, colorForDb } from './store/calendarConfigStore'
import { usePageStore } from './store/pageStore'
import { calendarAvailable } from '../builtins/calendar'
import { amadeusAvailable } from '../features/runtime'
import { openNote } from '../amadeusNav'

export interface CalRowInfo {
  title: string
  start?: string
  end?: string
  done?: boolean
  calendar: string
}

export interface CalLookup {
  /** Rows found by id (rows not found are simply absent: unknown, not deleted). */
  rows: Map<string, CalRowInfo>
  /** Calendar display name → colour (same colour the calendar view gives that calendar). */
  colors: Map<string, string>
}

/** The calendar Space is installed and enabled on this host (plugin off / web / mobile without it → no open button). */
export const calendarOpenable = (): boolean => calendarAvailable() && useSpaceStore.getState().spaces.some((s) => s.id === 'calendar')
export const notesOpenable = (): boolean => amadeusAvailable()

/** Watch the user's calendars for these row ids (+ calendar colours). Calls back right away and on every change. */
export function watchCalendarRows(ids: readonly string[], cb: (l: CalLookup) => void): () => void {
  if (!calendarAvailable()) return () => {}
  const want = new Set(ids)
  let all: AggDb[] = []
  const emit = (): void => {
    const vault = usePageStore.getState().vaultRoot ?? ''
    const byVault = useCalendarConfig.getState().byVault
    const human = useDbStore.getState().entries[HUMAN_CAL]?.status === 'ok' ? getAggDb(HUMAN_CAL) : null
    const members = withHumanCal(human, resolveCalendarMembers(all, vault, byVault), vault)
    const colors = new Map<string, string>()
    const rows = new Map<string, CalRowInfo>()
    members.forEach((m, i) => {
      if (!colors.has(m.db.name)) colors.set(m.db.name, colorForDb(vault, byVault, m.db.path, i))
      if (!want.size) return
      for (const r of m.db.rows) {
        if (!want.has(r.rowId) || rows.has(r.rowId)) continue
        const cal = parseCalDate(r.cells[m.dateCol] as string)
        const box = m.checkboxCol ?? firstCheckboxCol(m.db)?.id
        rows.set(r.rowId, { title: r.name, start: cal?.start, end: cal?.end, done: box ? r.cells[box] === true : undefined, calendar: m.db.name })
      }
    })
    // Non-member databases with a date column can still hold the row the tool wrote (calendar named by path).
    if (want.size) for (const db of all) {
      const dateCol = firstDateCol(db)?.id
      if (!dateCol) continue
      for (const r of db.rows) {
        if (!want.has(r.rowId) || rows.has(r.rowId)) continue
        const cal = parseCalDate(r.cells[dateCol] as string)
        const box = firstCheckboxCol(db)?.id
        rows.set(r.rowId, { title: r.name, start: cal?.start, end: cal?.end, done: box ? r.cells[box] === true : undefined, calendar: db.name })
      }
    }
    cb({ rows, colors })
  }
  const offHuman = watchHumanCal()
  const offDbs = watchAllDatabases((dbs) => { all = dbs; emit() })
  const offStores = [useDbStore.subscribe(emit), useCalendarConfig.subscribe(emit)]
  return () => { offHuman(); offDbs(); for (const off of offStores) off() }
}

/** Open the calendar Space. The calendar view is the Forsion Calendar plugin's (its own nav store, no jump request from
 *  outside yet), so the host cannot move it to `day` / highlight `rowId`: they are kept for when the plugin takes a jump. */
export function openCalendarAt(_day: string | null, _rowId?: string): void {
  setActiveSpace('calendar')
}

export function openNoteFromChat(path: string): void {
  void openNote(path)
}
