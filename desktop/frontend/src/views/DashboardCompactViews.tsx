import { readTodoParams } from './calendar/todoParams'
import { bucketOf, inView } from './calendar/todoGroups'
/** Built-in views 的 Dashboard 卡片面。
 *
 * 完整 Todo / Calendar / Inbox / Activity 都是为整页操作设计的；直接缩进卡片会同时保留工具栏、
 * 多层滚动与侧栏密度。这里保留同一数据源和关键动作，只把信息层级收敛成一眼能扫完的摘要。 */
import { desktopActivityAvailable } from '../features/runtime'
import './DashboardCompactViews.css'
import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Circle, Inbox, Pause, Play } from 'lucide-react'
import type { DashboardCardSize } from '@lcl/engine'
import { useWorkspace } from '@lcl/engine'
import { parseCalDate } from '@amadeus-shared/db/calDate'
import { setAggCell, firstDateCol } from '../amadeus/store/dbAggregateStore'
import { todoRowsOf, useCalendarMembers } from '../amadeus/store/calendarMembers'
import { useCalendarConfig, colorForDb, isHidden } from '../amadeus/store/calendarConfigStore'
import { useStableCalendarColors } from '../amadeus/store/calendarColors'
import { usePageStore } from '../amadeus/store/pageStore'
import { startOfDay, toLocalDate } from './calendar/dateUtils'
import { todoDueMeta } from './calendar/todoMeta'
import { useMdMarks, useMdCalDbs, patchMark } from '../amadeus/store/mdMarkStore'
import { openNoteAtHeading } from '../amadeusNav'
import { useAgentCalDbs, useAgentSchedulePolling } from '../stores/agentScheduleStore'
import { useOtherVaultCalDbs } from '../stores/otherVaultCalStore'
import { useIcsCalDbs } from '../stores/icsCalendarStore'
import { useInbox, parseUtc, type InboxMessage } from '../stores/inboxStore'
import { inboxSubtitle } from './inbox/inboxListSource'
import { SenderGlyph } from './inbox/SenderGlyph'
import { registerMessages, useI18n } from '../i18n'
import { InlineMarkdownText, todoTitleCol } from '../amadeus/blocks/database/todoTitle'
import { inlineMarkdownToPlain } from '../components/chatbox/chatBoxMarkdown'
import { formatMonthDay } from '../format/time'

registerMessages({
  'dashcompact.untitled': { zh: '未命名', en: 'Untitled' },
  'dashcompact.todoKpi': { zh: '项待完成', en: 'to do' },
  'dashcompact.todoEmpty': { zh: '没有待完成的待办', en: 'Nothing left to do' },
  'dashcompact.moreTodos': { zh: '还有 {n} 项', en: '{n} more' },
  'dashcompact.agendaKpi': { zh: '个近期日程', en: 'upcoming events' },
  'dashcompact.agendaEmpty': { zh: '未来 31 天没有日程', en: 'No events in the next 31 days' },
  'dashcompact.moreEvents': { zh: '还有 {n} 个日程', en: '{n} more events' },
  'dashcompact.inboxKpi': { zh: '封未读', en: 'unread' },
  'dashcompact.loading': { zh: '正在加载…', en: 'Loading…' },
  'dashcompact.inboxEmpty': { zh: '收件箱是空的', en: 'Your inbox is empty' },
  'dashcompact.activityKpi': { zh: '条最近活动', en: 'recent entries' },
  'dashcompact.pause': { zh: '暂停', en: 'Pause' },
  'dashcompact.resume': { zh: '继续', en: 'Resume' },
  'dashcompact.activityEmpty': { zh: '暂无活动', en: 'No activity yet' },
})

const limitFor = (size: DashboardCardSize, compact = 4): number =>
  size === 'full' ? compact + 4 : size === 'lg' ? compact + 2 : compact

export function usePendingTasks(midnight: number, params?: Record<string, unknown>) {
  const { db, src, view } = readTodoParams(params)
  const { locale } = useI18n()
  const members = useCalendarMembers()
  const marks = useMdMarks()
  const today = useMemo(() => new Date(midnight), [midnight])
  // Use the same scope as the embedded list, before building completion handlers.
  return useMemo(() => {
    const out: Array<{ key: string; name: string; md?: true; readonly?: boolean; complete: () => void; due: ReturnType<typeof todoDueMeta> }> = []
    for (const member of members) {
      if (!member.checkboxCol || src === 'md' || (db && member.db.path !== db)) continue
      const checkCol = member.checkboxCol
      for (const row of todoRowsOf(member)) {
        if (row.cells[checkCol] === true) continue
        const raw = typeof row.cells[member.dateCol] === 'string' ? String(row.cells[member.dateCol]) : ''
        if (!inView(view, bucketOf(raw, today))) continue
        out.push({ key: `db:${member.db.path}:${row.rowId}`, name: row.name, readonly: member.db.readonly, ...(todoTitleCol(member.db.columns, checkCol) ? { md: true as const } : {}), complete: () => setAggCell(member.db, row.rowId, checkCol, true), due: todoDueMeta(raw, today) })
      }
    }
    for (const mark of marks) if (mark.isTask && !mark.checked && !db && src !== 'db' && inView(view, bucketOf(mark.due ?? '', today))) {
      out.push({ key: `md:${mark.path}:${mark.line}`, name: mark.text, due: todoDueMeta(mark.due, today), complete: () => {
        if (!patchMark(mark, { checked: true })) void openNoteAtHeading(mark.path, mark.heading)
      } })
    }
    const plain = (r: { name: string; md?: true }): string => (r.md ? inlineMarkdownToPlain(r.name) : r.name)
    return out.sort((a, b) => a.due.sortTime - b.due.sortTime || plain(a).localeCompare(plain(b), 'zh'))
  }, [members, marks, today, locale, db, src, view])
}

export function TodoDashboardCard({ size, params }: { size: DashboardCardSize; params?: Record<string, unknown> }) {
  const { t } = useI18n()
  const rows = usePendingTasks(startOfDay(new Date()).getTime(), params)
  const undone = rows.length
  const shown = rows.slice(0, limitFor(size, 4))
  return (
    <div className="dash-compact dash-compact-list">
      <div className="dash-compact-kpi"><strong>{undone}</strong><span>{t('dashcompact.todoKpi')}</span></div>
      <div className="dash-compact-rows">
        {shown.map(row => <button key={row.key} className="dash-compact-row" onClick={row.complete}>
          <Circle size={14} /><span>{row.name ? (row.md ? <InlineMarkdownText md={row.name} /> : row.name) : t('dashcompact.untitled')}</span><em className={row.due.tone}>{row.due.label}</em>
        </button>)}
        {!shown.length && <div className="dash-compact-empty">{t('dashcompact.todoEmpty')}</div>}
      </div>
      {rows.length > shown.length && <div className="dash-compact-more">{t('dashcompact.moreTodos', { n: rows.length - shown.length })}</div>}
    </div>
  )
}

/** `md`: the title is a to-do list's inline Markdown (the to-do box writes it, 11-21): draw it with `InlineMarkdownText`, read it with `inlineMarkdownToPlain`. */
export interface AgendaItem { key: string; title: string; start: Date; end: number; allDay: boolean; color: string; source: string; md?: true }

/** 未来 31 天(含正在进行的)日程,按开始时间排。主页的日历近况卡也读它 —— 那边不开 Agent 日程轮询、只用已经拉到的,
 *  所以 useAgentSchedulePolling 留在下面的卡片里,不放进这里。 */
export function useAgendaItems(weekStartMs?: number): AgendaItem[] {
  const vault = usePageStore((s) => s.vaultRoot) ?? ''
  const members = useCalendarMembers()
  const agent = useAgentCalDbs()
  const md = useMdCalDbs()
  const other = useOtherVaultCalDbs()
  const ics = useIcsCalDbs()
  const byVault = useCalendarConfig((s) => s.byVault)
  useStableCalendarColors()
  return useMemo(() => {
    const sources = [
      ...members.map((member) => ({ db: member.db, dateCol: member.dateCol, md: todoTitleCol(member.db.columns, member.checkboxCol) !== null })),
      ...[...agent, ...other, ...ics, ...md]
        .map((db) => ({ db, dateCol: firstDateCol(db)?.id ?? '' }))
        .filter((source) => source.dateCol),
    ]
    const now = weekStartMs ?? Date.now()
    const end = now + 31 * 86400_000
    const out: AgendaItem[] = []
    // Only the weekly planner splits calendar events and tasks into separate cards.
    const taskSources = new Set(members.filter(m => m.checkboxCol).map(m => m.db.path))
    sources.forEach(({ db, dateCol, md }: { db: (typeof sources)[number]['db']; dateCol: string; md?: boolean }, index) => {
      if (weekStartMs !== undefined && taskSources.has(db.path)) return
      if (isHidden(vault, byVault, db.path)) return
      for (const row of db.rows) {
        const raw = typeof row.cells[dateCol] === 'string' ? String(row.cells[dateCol]) : ''
        const parsed = parseCalDate(raw)
        if (!parsed) continue
        const start = toLocalDate(parsed.start)
        const eventEnd = parsed.end ? toLocalDate(parsed.end).getTime()
          : start.getTime() + (weekStartMs === undefined ? 86400_000 : 0)
        if (eventEnd < now || start.getTime() > end) continue
        // title 留空串,占位文案在渲染期用 t() 补 —— 写进 memo 会被 deps 冻住,切语言不跟。
        out.push({ key: `${db.path}:${row.rowId}`, title: row.name, start, end: eventEnd, allDay: parsed.allDay, source: db.name, color: colorForDb(vault, byVault, db.path, index), ...(md ? { md: true as const } : {}) })
      }
    })
    return out.sort((a, b) => a.start.getTime() - b.start.getTime())
  }, [members, agent, other, ics, md, vault, byVault, weekStartMs])
}

export function CalendarDashboardCard({ size }: { size: DashboardCardSize }) {
  const { t } = useI18n()
  useAgentSchedulePolling()
  const items = useAgendaItems()
  const shown = items.slice(0, limitFor(size, 4))
  return (
    <div className="dash-compact dash-agenda">
      <div className="dash-compact-kpi"><strong>{items.length}</strong><span>{t('dashcompact.agendaKpi')}</span></div>
      <div className="dash-compact-rows">
        {shown.map((item) => (
          <div key={item.key} className="dash-compact-row dash-agenda-row">
            <i style={{ background: item.color }} />
            <span>{item.title ? (item.md ? <InlineMarkdownText md={item.title} /> : item.title) : t('dashcompact.untitled')}</span>
            <em>{formatMonthDay(item.start)}</em>
          </div>
        ))}
        {!shown.length && <div className="dash-compact-empty"><CalendarDays size={16} />{t('dashcompact.agendaEmpty')}</div>}
      </div>
      {items.length > shown.length && <div className="dash-compact-more">{t('dashcompact.moreEvents', { n: items.length - shown.length })}</div>}
    </div>
  )
}

const inboxTime = (message: InboxMessage): string => {
  const date = parseUtc(message.created_at)
  if (!date) return ''
  return formatMonthDay(date)
}

export function InboxDashboardCard({ size }: { size: DashboardCardSize }) {
  const { t } = useI18n()
  const { messages, loading, unreadCount, select, refreshList, refreshUnread } = useInbox()
  useEffect(() => { void refreshList(); void refreshUnread() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = messages.slice(0, limitFor(size, 4))
  const open = (message: InboxMessage): void => {
    if (desktopActivityAvailable()) {
      void import('./activity/activity').then(async ({openActivity}) => {
        if (!await openActivity(message.id)) {
          select(message.id)
          useWorkspace.getState().openView('inbox-reader', {}, 'main')
        }
      })
      return
    }
    select(message.id)
    useWorkspace.getState().openView('inbox-reader', {}, 'main')
  }
  return (
    <div className="dash-compact dash-compact-list">
      <div className="dash-compact-kpi"><strong>{unreadCount}</strong><span>{t('dashcompact.inboxKpi')}</span></div>
      <div className="dash-compact-rows">
        {shown.map((message) => (
          <button key={message.id} className="dash-compact-row" onClick={() => open(message)}>
            <SenderGlyph msg={message} size={18} />
            <span className={message.read_at ? undefined : 'is-unread'}>{message.title}<small>{inboxSubtitle(message)}</small></span>
            <em>{inboxTime(message)}</em>
          </button>
        ))}
        {!shown.length && <div className="dash-compact-empty"><Inbox size={16} />{loading ? t('dashcompact.loading') : t('dashcompact.inboxEmpty')}</div>}
      </div>
    </div>
  )
}

const ACTIVITY_RE = /^(\d{12}) (\S+)(.*)$/

export function ActivityDashboardCard({ size }: { size: DashboardCardSize }) {
  const { t } = useI18n()
  const [lines, setLines] = useState<string[]>([])
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (paused) return
    let alive = true
    const pull = async (): Promise<void> => {
      const text = (await window.tangu?.exportActivity?.(2).catch(() => '')) || ''
      if (alive) setLines(text.split('\n').filter((line) => ACTIVITY_RE.test(line)).slice(-limitFor(size, 6)))
    }
    void pull()
    const timer = window.setInterval(pull, 2000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [paused, size])
  return (
    <div className="dash-compact dash-activity-card">
      <div className="dash-compact-kpi"><strong>{lines.length}</strong><span>{t('dashcompact.activityKpi')}</span><button type="button" title={paused ? t('dashcompact.resume') : t('dashcompact.pause')} onClick={() => setPaused((value) => !value)}>{paused ? <Play size={12} /> : <Pause size={12} />}</button></div>
      <div className="dash-activity-lines">
        {lines.map((line, index) => {
          const match = ACTIVITY_RE.exec(line)
          return match ? <div key={`${match[1]}:${index}`}><time>{match[1].slice(6, 8)}:{match[1].slice(8, 10)}</time><b>{match[2]}</b><span>{match[3]}</span></div> : null
        })}
        {!lines.length && <div className="dash-compact-empty">{t('dashcompact.activityEmpty')}</div>}
      </div>
    </div>
  )
}
