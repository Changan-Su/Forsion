/** 多维表的「紧凑」样子:聊天表格卡(以及卡片区 / 仪表盘 / 主页里的同一张卡)的卡身和卡底。
 *  行、筛选、排序、公式、引用全是 DbTable 算好交进来的,和原表同一份;这里只管在固定高度里画多少。
 *  图表、看板、日历用原来的组件,加了 compact 才少画。格子一律是纯文字:不认链接、双链,不加载外部图片。 */
import { useMemo, useState, type ReactNode } from 'react'
import { viewsOf, type CellValue, type ColumnType, type DbColumn, type DbFile, type DbRow, type DbView } from '@amadeus-shared/db/schema'
import { parseCalDate, splitSide } from '@amadeus-shared/db/calDate'
import { computeStat } from '@amadeus-shared/db/viewQuery'
import { formatNumber } from '@amadeus-shared/db/numberFormat'
import { chartAggOf, computeChartSlices } from '@amadeus-shared/dashboardData'
import { registerMessages, useI18n } from '../../../i18n'
import { addDays, startOfWeek, useWeekStart } from '../../../views/calendar/dateUtils'
import { ChartViewBody, resolveChartGroupCol } from './ChartBody'
import { CARD_COLS, cardSpan, queryColumns } from './dbCardParams'
import { DRAFT_VIEW_ID } from './draftViews'
import type { FormMemo } from './FormBody'
import './dbCard.css'

registerMessages({
  'dbcard.rows': { zh: '{n} 行', en: '{n} rows' },
  'dbcard.row1': { zh: '1 行', en: '1 row' },
  'dbcard.groups': { zh: '{n} 类', en: '{n} groups' },
  'dbcard.total': { zh: '合计 {v}', en: 'Total {v}' },
  'dbcard.moreRows': { zh: '还有 {n} 行', en: '{n} more rows' },
  'dbcard.moreRow1': { zh: '还有 1 行', en: '1 more row' },
  'dbcard.moreCards': { zh: '还有 {n}', en: '{n} more' },
  'dbcard.moreLanes': { zh: '还有 {n} 列', en: '{n} more columns' },
  'dbcard.was': { zh: '回答时是 {v}', en: 'Was {v} when answered' },
  'dbcard.open': { zh: '打开原表', en: 'Open table' },
  'dbcard.none': { zh: '没有符合条件的记录', en: 'No matching records' },
  'dbcard.noAnswers': { zh: '还没有人填', en: 'No answers yet' },
  'dbcard.noRecords': { zh: '还没有记录', en: 'No records yet' },
  'dbcard.needDate': { zh: '这张表没有日期列，画不成日历', en: 'No date column to show on a calendar' },
  'dbcard.needSelect': { zh: '这张表没有单选列，画不成看板', en: 'No select column to group into a board' },
  'dbcard.earlier': { zh: '往前两周', en: 'Two weeks earlier' },
  'dbcard.later': { zh: '往后两周', en: 'Two weeks later' },
})

/** DatabaseEmbed 的 compact 参数:看哪个视图、多窄、回答时是多少、点了去哪。 */
export interface DbCompactSpec {
  viewId: string
  /** 窄:手机,或卡片区这种窄栏。每行两层字,看板一屏两列。 */
  narrow?: boolean
  sumCol?: string
  was?: { n: number; sum?: number }
  /** 打开原表;给了行 id 就停在那条记录。 */
  onOpen: (rowId?: string) => void
  /** 停在问卷时用(DbFormFace)。 */
  form: {
    /** 这里能原地展开。不能的地方(仪表盘、主页,格子高度固定)点一下去完整问卷。 */
    expands: boolean
    open: boolean
    onToggle: (open: boolean) => void
    memo: FormMemo
    /** 交一份。false = 没写进表:填的字留着,可以再交一次。 */
    onSubmit: (cells: Record<string, CellValue>) => Promise<boolean>
    /** 交完要去表格的问卷:切到表格那一格。 */
    onGoTable: () => void
  }
}

export interface CompactCell { text: string; chips?: { label: string; className: string }[] }

/** 行数和合计的一句话:「11 行 · 合计 ¥749」。sumText 不带「合计」给「回答时是…」用。 */
const useCounts = () => {
  const { t } = useI18n()
  return (n: number, unit: 'rows' | 'groups'): string => (unit === 'groups' ? t('dbcard.groups', { n }) : n === 1 ? t('dbcard.row1') : t('dbcard.rows', { n }))
}

const numberIn = (rows: DbRow[], colId: string): number => Number(computeStat(rows, colId, 'number', 'sum'))

/** 合计哪一列:参数点名的,其次视图自己在合计的。不是数字的列不算。 */
export function totalColumn(db: DbFile, view: DbView, sumCol: string | undefined, kindOf: (id: string) => ColumnType | null): DbColumn | null {
  const stat = Object.entries(view.stats ?? {}).find(([, s]) => s === 'sum')?.[0]
  for (const id of [sumCol, view.type === 'chart' && view.agg !== 'count' ? view.valueCol : undefined, stat]) {
    const c = id ? db.columns.find((x) => x.id === id) : undefined
    if (c && kindOf(c.id) === 'number') return c
  }
  return null
}

/** 日历停在哪两周:本周和上一周有记录就停在这两周,没有就停在最近一条记录那里。 */
export function calendarStart(days: { s: string; e: string }[], today: Date): Date {
  const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const here = addDays(startOfWeek(today), -7)
  const [a, b, t] = [ymd(here), ymd(addDays(here, 13)), ymd(today)]
  if (!days.length || days.some((x) => x.s <= b && x.e >= a)) return here
  const past = days.filter((x) => x.s <= t).map((x) => x.s).sort().at(-1)
  const near = past ?? days.map((x) => x.s).sort()[0]
  const [y, m, d] = near.split('-').map(Number)
  return addDays(startOfWeek(new Date(y, m - 1, d)), past ? -7 : 0)
}

export interface KanbanCompact { lanes: number; cards: number; more: (n: number) => string }
export interface CalendarCompact { start: Date; perDay: number }

export function DbCompact({ spec, db, rows, allRows, view, visCols, dateCol, settled, kindOf, rowTitle, cellOf, openRow, coverOf, renderKanban, renderCalendar }: {
  spec: DbCompactSpec
  db: DbFile
  rows: DbRow[]
  /** 不管条件,表里一共几行。 */
  allRows: number
  view: DbView
  visCols: DbColumn[]
  dateCol?: DbColumn
  /** 引用到的别的表都读到了:没读到之前合计会偏小,先不说「回答时是…」。 */
  settled: boolean
  kindOf: (id: string) => ColumnType | null
  rowTitle: (r: DbRow) => string
  cellOf: (r: DbRow, c: DbColumn) => CompactCell
  openRow: (rowId: string) => void
  coverOf: (r: DbRow) => ReactNode
  renderKanban: (p: { compact: KanbanCompact; valueCol?: DbColumn }) => ReactNode
  renderCalendar: (p: { compact: CalendarCompact }) => ReactNode
}) {
  const { t } = useI18n()
  const counts = useCounts()
  const total = totalColumn(db, view, spec.sumCol, kindOf)
  const query = view.id === DRAFT_VIEW_ID
  // 合计列要靠别的表算、那张表还没读到:先不写合计,不拿偏小的数充数
  const sum = total && (settled || total.type === 'number') ? numberIn(rows, total.id) : null
  const type = view.type
  const cols = useMemo(
    () => (query ? queryColumns(view, db, total?.id, kindOf) : visCols.slice(0, CARD_COLS)),
    [query, view, db, total?.id, visCols], // eslint-disable-line react-hooks/exhaustive-deps
  )

  // 日历:一次露两周,脚注里前后翻
  const firstDow = useWeekStart()
  const [shift, setShift] = useState(0)
  const start = useMemo(() => {
    if (type !== 'calendar' || !dateCol) return null
    const days = rows.flatMap((r) => {
      const raw = r.cells[dateCol.id]
      const c = typeof raw === 'string' ? parseCalDate(raw) : null
      if (!c) return []
      const s = splitSide(c.start).date
      const e = c.end ? splitSide(c.end).date : s
      return [{ s, e: e >= s ? e : s }]
    })
    return calendarStart(days, new Date())
  }, [type, dateCol?.id, rows, firstDow]) // eslint-disable-line react-hooks/exhaustive-deps

  const groupCol = type === 'chart' ? resolveChartGroupCol(db, view) : null
  const groups = groupCol ? computeChartSlices(rows, groupCol.id, view.valueCol && db.columns.some((c) => c.id === view.valueCol) && chartAggOf(view.agg) !== 'count' ? view.valueCol : null, chartAggOf(view.agg), { max: Infinity }).length : 0
  const kanbanCol = type === 'kanban' ? db.columns.find((c) => c.id === view.groupBy && kindOf(c.id) === 'select' && c.type !== 'rowlink') ?? db.columns.find((c) => kindOf(c.id) === 'select' && c.type !== 'rowlink') : undefined
  const laneCount = kanbanCol ? new Set(rows.map((r) => { const v = r.cells[kanbanCol.id]; return typeof v === 'string' && (kanbanCol.options ?? []).includes(v) ? v : '' })).size : 0
  const maxLanes = spec.narrow ? Infinity : 5

  let face: ReactNode
  let left: ReactNode = null
  if (!rows.length) face = <div className="dbc-mid">{t(allRows || view.filters?.length ? 'dbcard.none' : viewsOf(db).some((v) => v.type === 'form') ? 'dbcard.noAnswers' : 'dbcard.noRecords')}</div>
  else if (type === 'chart') face = <ChartViewBody db={db} rows={rows} view={view} kindOf={kindOf} compact />
  else if (type === 'kanban') {
    face = kanbanCol
      ? renderKanban({ compact: { lanes: maxLanes, cards: 3, more: (n) => t('dbcard.moreCards', { n }) }, valueCol: total ?? visCols.slice(1).find((c) => c.id !== kanbanCol.id) })
      : <div className="dbc-mid">{t('dbcard.needSelect')}</div>
    if (laneCount > maxLanes) left = <button type="button" className="dbc-link" onClick={() => spec.onOpen()}>{t('dbcard.moreLanes', { n: laneCount - maxLanes })}</button>
  } else if (type === 'calendar') {
    if (start) {
      const from = addDays(start, shift * 14)
      const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      face = renderCalendar({ compact: { start: from, perDay: spec.narrow ? 1 : 2 } })
      left = (
        <span className="dbc-range">
          <button type="button" className="dbc-step" aria-label={t('dbcard.earlier')} title={t('dbcard.earlier')} onClick={() => setShift((n) => n - 1)}>‹</button>
          <span>{cardSpan(ymd(from), ymd(addDays(from, 13)))}</span>
          <button type="button" className="dbc-step" aria-label={t('dbcard.later')} title={t('dbcard.later')} onClick={() => setShift((n) => n + 1)}>›</button>
        </span>
      )
    } else face = <div className="dbc-mid">{t('dbcard.needDate')}</div>
  } else {
    const shown = type === 'gallery' ? rows.slice(0, spec.narrow ? 2 : 4) : rows.slice(0, 5)
    const open = (r: DbRow) => ({ role: 'button', tabIndex: 0, onClick: () => openRow(r.id), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(r.id) } } })
    const cell = (r: DbRow, c: DbColumn): ReactNode => {
      if (c.id === db.columns[0]?.id) return rowTitle(r)
      const v = cellOf(r, c)
      return v.chips ? v.chips.map((x, i) => <span key={i} className={`amx-db-chip ${x.className}`}>{x.label}</span>) : v.text
    }
    const kind = (c: DbColumn): string => (c.id === db.columns[0]?.id ? 'title' : kindOf(c.id) ?? 'text')
    if (type === 'gallery') {
      face = <div className="dbc-gallery">{shown.map((r) => (
        <div key={r.id} className="dbc-tile" {...open(r)}><span className="dbc-cover">{coverOf(r)}</span><span className="dbc-tile-title">{rowTitle(r)}</span></div>
      ))}</div>
    } else if (spec.narrow) {
      // 窄处每行两层字:标题 + 日期在左,金额在右
      const money = total ?? cols.find((c) => kindOf(c.id) === 'number')
      const sub = cols.slice(1).find((c) => kindOf(c.id) === 'date') ?? cols.slice(1).find((c) => c.id !== money?.id)
      face = <div className="dbc-list">{shown.map((r) => (
        <div key={r.id} className="dbc-line" {...open(r)}>
          <span className="dbc-line-main"><span>{rowTitle(r)}</span>{sub && <small>{cell(r, sub)}</small>}</span>
          {money && <span className="dbc-num">{cell(r, money)}</span>}
        </div>
      ))}</div>
    } else {
      const track = (c: DbColumn): string => (kind(c) === 'title' ? 'minmax(0, 4fr)' : kind(c) === 'number' ? 'minmax(56px, 1fr)' : kind(c) === 'date' ? 'minmax(max-content, 1.2fr)' : 'minmax(64px, 1.2fr)')
      face = (
        <div className="dbc-table" role="table" style={{ gridTemplateColumns: cols.map(track).join(' ') }}>
          <div className="dbc-tr dbc-th" role="row">{cols.map((c) => <span key={c.id} role="columnheader" data-kind={kind(c)}>{c.name}</span>)}</div>
          {shown.map((r) => <div key={r.id} className="dbc-tr" {...open(r)}>{cols.map((c) => <span key={c.id} data-kind={kind(c)}>{cell(r, c)}</span>)}</div>)}
        </div>
      )
    }
    const more = rows.length - shown.length
    if (more > 0) left = <button type="button" className="dbc-link" onClick={() => spec.onOpen()}>{more === 1 ? t('dbcard.moreRow1') : t('dbcard.moreRows', { n: more })}</button>
  }

  const was = settled && spec.was && (spec.was.n !== rows.length || (spec.was.sum !== undefined && sum !== null && Math.abs(spec.was.sum - sum) > 0.005)) ? spec.was : null
  const money = (n: number): string => formatNumber(n, total ?? undefined)
  return (
    <>
      <div className="dbc-face" data-view={type}><div className="dbc-swap" key={view.id}>{face}</div></div>
      <div className="dbc-foot">
        {left}
        {was && <span className="dbc-note">{t('dbcard.was', { v: wasText(was, counts, money) })}</span>}
        <span className="dbc-sum">{[counts(type === 'chart' && rows.length ? groups : rows.length, type === 'chart' && rows.length ? 'groups' : 'rows'), ...(sum !== null && rows.length ? [t('dbcard.total', { v: money(sum) })] : [])].join(' · ')}</span>
        <button type="button" className="dbc-link" data-act="dbcard-open" onClick={() => spec.onOpen()}>{t('dbcard.open')}</button>
      </div>
    </>
  )
}

const wasText = (was: { n: number; sum?: number }, counts: (n: number, unit: 'rows') => string, money: (n: number) => string): string =>
  [counts(was.n, 'rows'), ...(was.sum === undefined ? [] : [money(was.sum)])].join(' · ')
/** 「回答时是 11 行 · ¥749」:表读不到、列没了的时候也要说,那时没有列格式可用就只写数。 */
export function useWasText(): (was: { n: number; sum?: number } | undefined, col?: DbColumn | null) => string {
  const { t } = useI18n()
  const counts = useCounts()
  return (was, col) => (was ? t('dbcard.was', { v: wasText(was, counts, (n) => formatNumber(n, col ?? undefined)) }) : '')
}
