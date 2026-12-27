import { AgentBrief } from './AgentBrief'
import { WidgetSession } from './widgetSession'
import { useContext, useEffect, useMemo, useState } from 'react'
import { beginReturnTrip, getView, useSpaceStore, useWorkspace, type ViewProps } from '@lcl/engine'
import { ArrowRight, ArrowUpRight, Circle, FileText, SquarePen } from 'lucide-react'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { readTanguNewChat } from '@amadeus/plugins/tanguSeam'
import { InlineMarkdownText } from '@amadeus/blocks/database/todoTitle'
import { lazyRetry } from '../lazyRetry'
import { Suspense } from 'react'
import { openMuseHome } from './openMuseHome'
import { MuseIcon } from '../components/HomeAgentIcon'
import { useAmadeusPrefs } from '../amadeusPrefs'
import { useRecentViews } from '../recentViews'
import { watchAccountName } from '../services/accountName'
import { openNewChat } from '../sessionNav'
import { registerMessages, useI18n } from '../i18n'
import { formatDateName, formatDayTime, formatLongDate, formatTime } from '../format/time'
import type { HomeCardKind } from '../builtins/homeCardTypes'
import { useAgentSchedulePolling } from '../stores/agentScheduleStore'
import { useAgendaItems, usePendingTasks, type AgendaItem } from './DashboardCompactViews'
import { coversDay, daysRange, sameDay, startOfDay, startOfWeek, useWeekStart } from './calendar/dateUtils'
import { continueRows, type ContinueRow } from './homeContinue'
import { openRecent } from './openRecent'
import { useMuseSpaceView } from './museBrief/museBriefData'
import { HeroText, openLibraryFile } from './museBrief/MuseBriefView'
import './homeCards.css'

registerMessages({
  'homeCard.allTasks': { zh: '全部待办', en: 'All tasks' },
  'homeCard.planned': { zh: '计划待办', en: 'Planned tasks' },
  'homeCard.emptyList': { zh: '当前范围内没有待办', en: 'No tasks in this selection' },
  'homeCard.write': { zh: '写笔记', en: 'Write a note' },
  'homeCard.add': { zh: '记待办', en: 'Add a task' },
  'homeCard.ask': { zh: '问 Agent', en: 'Ask Agent' },
  'homeCard.next': { zh: '接下来 · {time}  {event}', en: 'Up next · {time}  {event}' },
  'homeCard.count': { zh: '今天还有 {n} 项待办', en: 'Tasks left today · {n}' },
  'homeCard.free': { zh: '今天没有更多安排', en: 'No more plans for today' },
  'homeCard.continue': { zh: '继续写作', en: 'Continue writing' },
  'homeCard.open': { zh: '打开文件', en: 'Open file' },
  'homeCard.first': { zh: '从一篇新笔记开始', en: 'Start a new note' },
  'homeCard.noFiles': { zh: '打开笔记或文件后，可以在这里继续。', en: 'Notes and files you open will appear here.' },
  'homeCard.noTasks': { zh: '今天的待办已经清空', en: 'All clear for today' },
  'homeCard.noEvents': { zh: '这天没有日程', en: 'No events on this day' },
  'homeCard.allDay': { zh: '全天', en: 'All day' },
  'homeCard.noBrief': { zh: '还没有今天的简报。打开卜算子的工作区，查看最近的记录和文件。', en: 'No brief yet today. Open Muse’s workspace to see recent notes and files.' },
  'homeCard.failed': { zh: '暂时无法读取简报', en: 'Could not load the brief' },
  'homeCard.workspace': { zh: '打开工作区', en: 'Open workspace' },
  'homeCard.taskDone': { zh: '完成「{name}」', en: 'Complete “{name}”' },
  'homeCard.full': { zh: '查看完整简报', en: 'Read full brief' },
})

const showView = (type: string) => useWorkspace.getState().openView(type, {}, 'main', { newTab: true })
const writeNote = () => { void usePageStore.getState().createPage() }
const todayTasks = (rows: ReturnType<typeof usePendingTasks>) => rows.filter(r => r.due.tone === 'today' || r.due.tone === 'overdue')
const onDay = (item: AgendaItem, day: Date) => coversDay(item.start, new Date(item.end), day)

function useMinute() {
  const [now, set] = useState(() => new Date())
  useEffect(() => {
    const id = setTimeout(() => set(new Date()), 60000 - now.getTime() % 60000)
    return () => clearTimeout(id)
  }, [now])
  return now
}

function NextUp({ now }: { now: Date }) {
  const { t } = useI18n()
  const tasks = todayTasks(usePendingTasks(startOfDay(now).getTime()))
  const events = useAgendaItems(startOfDay(now).getTime())
  const next = events.find(e => !e.allDay && onDay(e, now) && e.end >= now.getTime())
    ?? events.find(e => e.allDay && onDay(e, now))
  return <div className="hc-next">
    {next && <span>{t('homeCard.next', { time: next.allDay ? t('homeCard.allDay') : formatTime(next.start), event: next.title })}</span>}
    {!!tasks.length && <span>{t('homeCard.count', { n: tasks.length })}</span>}
    {!tasks.length && !next && t('homeCard.free')}
  </div>
}

function Welcome({ clock, project }: { clock: boolean; project?: string }) {
  const { t } = useI18n()
  const now = useMinute()
  const hour = now.getHours()
  const key = hour < 5 ? 'home.greet.night' : hour < 11 ? 'home.greet.morning' : hour < 18 ? 'home.greet.afternoon' : 'home.greet.evening'
  const [name, setName] = useState('')
  useEffect(() => watchAccountName(setName), [])
  const vault = usePageStore(s => s.vaultRoot)
  const Agent = useSpaceStore(s => s.spaces.find(space => space.id === 'tangu')?.icon)
  const chat = Agent && getView('chat') && readTanguNewChat()
  const Todo = getView('todo-list')?.icon
  return <>
    {clock && <strong className="hc-time">{formatTime(now)}</strong>}
    <time>{formatLongDate(now)}</time>
    {!clock && <h2>{project || (name ? t(key + '.named', { name }) : t(key))}</h2>}
    {!clock && getView('calendar') && <NextUp now={now}/>}
    {clock && chat && <div className="hc-composer hp-composer">
      <chat.Composer onDispatch={chat.send} onInputModeChange={() => {}} />
    </div>}
    <div className="hc-actions">
      {vault && getView('amadeus-editor') && <button onClick={writeNote}><SquarePen size={16}/>{t('homeCard.write')}</button>}
      {Todo && <button onClick={() => showView('todo-list')}><Todo size={16}/>{t('homeCard.add')}</button>}
      {Agent && chat && <button onClick={openNewChat}><Agent size={16}/>{t('homeCard.ask')}</button>}
    </div>
  </>
}

function Week() {
  const { t } = useI18n()
  useAgentSchedulePolling()
  useWeekStart()
  const now = useMinute()
  const start = startOfWeek(now)
  const session = useContext(WidgetSession)
  const [selected, select] = useState<Date | undefined>(session?.day)
  const day = selected && sameDay(startOfWeek(selected), start) ? selected : now
  const items = useAgendaItems(start.getTime())
  const events = items.filter(item => onDay(item, day))
  const days = daysRange(start, 7)
  const Calendar = getView('calendar')?.icon
  return <>
    <header><button onClick={() => showView('calendar')}>{t('homeCard.week')}{Calendar && <Calendar size={16}/>}</button></header>
    <div className="hc-week">{days.map(d =>
      <button key={d.getTime()} aria-label={formatLongDate(d)} aria-pressed={sameDay(d, day)} aria-current={sameDay(d, now) ? 'date' : undefined}
        onClick={() => { if (session) session.day = d; select(d) }}>
        <small>{formatDateName(d, 'weekdayNarrow')}</small><b>{d.getDate()}</b>
        <i data-scheduled={items.some(item => onDay(item, d)) || undefined}/>
      </button>)}</div>
    <div className="hc-list">{events.map(item => <button className="hc-row" key={item.key} onClick={() => showView('calendar')}>
      <time>{item.allDay || !sameDay(day, item.start) ? t('homeCard.allDay') : formatTime(item.start)}</time>
      <i style={{ backgroundColor: item.color }}/><span>{item.title || t('dashcompact.untitled')}</span><small>{item.source}</small>
    </button>)}
    {!events.length && <p>{t('homeCard.noEvents')}</p>}</div>
  </>
}

function Tasks({ params }: Pick<ViewProps, 'params'>) {
  const { t } = useI18n()
  const rows = usePendingTasks(startOfDay(useMinute()).getTime(), { view: 'today', ...params })
  const title = params.view === 'plan' ? 'homeCard.planned' : params.view === 'all' ? 'homeCard.allTasks' : 'homeCard.tasks'
  const Todo = getView('todo-list')?.icon
  return <>
    <header><button onClick={() => useWorkspace.getState().openView('todo-list', params, 'main', { newTab: true })}>{t(title)}<small>{rows.length}</small>{Todo && <Todo size={16}/>}</button></header>
    <div className="hc-list">{rows.map(row =>
      <div key={row.key} className="hc-row hc-task">
        <button type="button" aria-label={t('homeCard.taskDone', { name: row.name || t('dashcompact.untitled') })}
          disabled={row.readonly} onClick={row.complete}><Circle size={17}/></button>
        <span>{row.md ? <InlineMarkdownText md={row.name}/> : row.name || t('dashcompact.untitled')}</span>
        <small className={row.due.tone}>{row.due.label}</small>
      </div>)}
      {!rows.length && <p>{t(title === 'homeCard.tasks' ? 'homeCard.noTasks' : 'homeCard.emptyList')}</p>}
    </div>
  </>
}

function useWorkFiles() {
  const recents = useRecentViews(s => s.items)
  const prefsRecents = useAmadeusPrefs(s => s.recents)
  const pages = usePageStore(s => s.pages)
  const files = usePageStore(s => s.files)
  return useMemo(() => continueRows({ sessions: [], recents, prefsRecents, pages, files, sessionTitle: () => '' }, 12),
    [recents, prefsRecents, pages, files])
}

/** Opened from Home, Back on a phone returns to Home, not to the list of the Space it opened in. */
function openWork(row: ContinueRow) {
  const from = useSpaceStore.getState().activeSpaceId
  if (from === 'home') beginReturnTrip(from)
  openRecent(row)
}

function WorkLink({ row }: { row: ContinueRow }) {
  const Icon = getView(row.viewType || 'amadeus-editor')?.icon ?? FileText
  return <button className="hc-file" onClick={() => openWork(row)} title={row.id}>
    <i><Icon size={19}/></i><span><b>{row.title}</b><small>{row.at ? formatDayTime(row.at) : row.sub}</small></span>
  </button>
}

function Recent() {
  const { t } = useI18n()
  const files = useWorkFiles()
  return <><header>{t('homeCard.recent')}</header>
    {files.length ? <div className="hc-files">{files.slice(0, 3).map(row => <WorkLink key={row.key} row={row}/>)}</div> : <p>{t('homeCard.noFiles')}</p>}
  </>
}

function Resume() {
  const { t } = useI18n()
  const files = useWorkFiles()
  const row = files.find(r => r.kind === 'note') ?? files[0]
  const vault = usePageStore(s => s.vaultRoot)
  const [excerpt, set] = useState('')
  useEffect(() => {
    let active = true
    set('')
    if (vault && row?.kind === 'note') {
      void amadeus.readTextFile(row.id).then(text => {
        if (!active || !text) return
        const lines = text.slice(0, 4096).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/)
        set(lines.map(s => s.trim()).filter(s => s && !s.startsWith('<!--') && s !== '# ' + row.title).join(' ').slice(0, 240))
      }).catch(() => {})
    }
    return () => { active = false }
  }, [vault, row?.id, row?.kind, row?.at, row?.title])
  if (!row) return <><header>{t('homeCard.resume')}</header><p>{t('homeCard.noFiles')}</p>
    {vault && getView('amadeus-editor') && <button className="hc-go" onClick={writeNote}><SquarePen size={15}/>{t('homeCard.first')}</button>}</>
  return <>
    <header><button onClick={() => openWork(row)}>{t('homeCard.resume')}<ArrowUpRight size={16}/></button></header>
    <div className="hc-book">
      <section>
        <h3 title={row.title}>{row.title}</h3>
        <small>{[row.at && formatDayTime(row.at), row.sub].filter(Boolean).join(' · ')}</small>
        <button className="hc-go" onClick={() => openWork(row)}>{t(row.kind === 'note' ? 'homeCard.continue' : 'homeCard.open')}<ArrowRight size={15}/></button>
      </section>
      {excerpt && <blockquote><p>{excerpt}</p></blockquote>}
    </div>
  </>
}

const MuseReview = lazyRetry(()=>import('./HomeMaintenance').then(m=>({default:m.MuseReview})))
function MuseSummary() {
  const { t } = useI18n()
  const { view, failed } = useMuseSpaceView()
  const hero = view?.hero
  const file = view?.sections?.prepared !== false && view?.prepared[0]
  return <>
    <header><button onClick={() => void openMuseHome()}><MuseIcon size={24}/>{t('space.muse')}
      {hero && hero.at > 0 && <small>{formatDayTime(hero.at)}</small>}<ArrowUpRight size={16}/>
    </button></header>
    <Suspense fallback={null}><MuseReview/></Suspense>
    <article>{hero ? <HeroText text={hero.text} root={view?.libraryRoot}/> : t(failed ? 'homeCard.failed' : view === undefined ? 'dashcompact.loading' : 'homeCard.noBrief')}</article>
    {file && view?.libraryRoot
      ? <button className="hc-ready" onClick={() => openLibraryFile(view.libraryRoot, file.path)}><FileText size={16}/><span>{file.title || file.path}</span><ArrowUpRight size={15}/></button>
      : <button className="hc-ready" onClick={() => void openMuseHome()}>{t(hero ? 'homeCard.full' : 'homeCard.workspace')}<ArrowUpRight size={15}/></button>}
  </>
}

export default function HomeCard({ kind, params, leaf }: ViewProps & { kind: HomeCardKind }) {
  if (kind === 'brief') return <AgentBrief leaf={leaf} params={params}><MuseSummary/></AgentBrief>
  return <div className="hc" data-card={kind}>
    {kind === 'welcome' || kind === 'clock' ? <Welcome clock={kind === 'clock'} project={typeof params.project === 'string' ? params.project : undefined}/>
      : kind === 'week' ? <Week/> : kind === 'tasks' ? <Tasks params={params}/> : kind === 'resume' ? <Resume/> : <Recent/>}
  </div>
}
