/** 主页卡的种类(11-07 方案 A):近况卡以外,一张卡可以是宿主内置的四张(卜算子·建议 / 收件箱 / 最近笔记 / 最近对话)、
 *  插件卡(manifest `widgets` + `ctx.widgets.provide`,宿主照同一套行样式画)或 Agent 做的小组件(w_…,原生文档)。
 *  卡头(图标 / 标题 / 归属 / 点了去哪)与卡身按 id 前缀分派 —— 只有 w_… 才去问引擎要原件。 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { CalendarDays, FileText, Globe, Inbox, LayoutGrid, ListTodo, MessagesSquare, Radar, RefreshCw, Sparkles } from 'lucide-react'
import { openMuseHome } from './openMuseHome'
import { launchSpace } from '../objects/space'
import { registerMessages, useI18n } from '../i18n'
import { WidgetHost, useWidgetTitle } from '../components/WidgetHost'
import { panelToast } from '../components/PanelNotice'
import { useApp } from '../stores/appStore'
import { useInbox, senderOf } from '../stores/inboxStore'
import { useAmadeusPrefs } from '../amadeusPrefs'
import { openNote } from '../amadeusNav'
import { openSessionHome } from '../sessionNav'
import { displaySessionTitle } from '../sessionTitle'
import { agentName } from '../agentName'
import { formatListTime } from '../format/time'
import { pluginWanted, usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { vocabIcon } from '../amadeus/plugins/pluginIcon'
import { HomeList, PluginListBody, type HomeListRow } from './PluginListCard'
export { HomeList, type HomeListRow } from './PluginListCard'
import { readTanguMuseStarters, subscribeTanguMuseStarters } from '../amadeus/plugins/tanguSeam'
import type { MuseStarter } from '../types'
import { useMuseTodosLive, useMuseTracksLive } from './museBrief/museBriefData'
import { trackWhen } from '../components/museViewFormat'
import { BUILTIN_WIDGET_SPACE, MUSE_CARD, SESSIONS_CARD, isBuiltinWidget, parsePluginWidgetId, type BuiltinWidget } from './homeWidgets'

registerMessages({
  'home.w.muse': { zh: '卜算子·建议', en: 'From Muse' },
  'home.w.inbox': { zh: '收件箱', en: 'Inbox' },
  'home.w.notes': { zh: '最近笔记', en: 'Recent notes' },
  'home.w.sessions': { zh: '最近对话', en: 'Recent chats' },
  'home.w.museTodos': { zh: '待你看的', en: 'For you' },
  'home.w.museTracking': { zh: '在跟的', en: 'Tracking' },
  'home.w.museTodosEmpty': { zh: '卜算子提的待办会出现在这里', en: 'To-dos Muse suggests show up here' },
  'home.w.museTrackingEmpty': { zh: '卜算子在跟的事会出现在这里', en: 'Things Muse is tracking show up here' },
  'home.w.museTodosMore': { zh: '还有 {n} 条', en: '{n} more' },
  'home.w.use': { zh: '用这句', en: 'Use this' },
  'home.w.next': { zh: '换一条', en: 'Next' },
  'home.w.museBusy': { zh: '输入框里还有没发的话，先发出去或清空再用这句', en: 'There is an unsent message in the input. Send or clear it first' },
  'home.w.museEmpty': { zh: '卜算子还没有建议', en: 'No suggestions from Muse yet' },
  'home.w.unread': { zh: '条未读', en: 'unread' },
  'home.w.notesEmpty': { zh: '还没打开过笔记', en: 'No notes opened yet' },
  'home.w.sessionsEmpty': { zh: '还没有对话', en: 'No chats yet' },
  'home.w.missingTitle': { zh: '插件卡', en: 'Plugin card' },
})

/** 主页把「打开输入框」交给卡(卜算子·建议点「用这句」:填进新对话草稿后要展开主页输入框)。 */
export const HomeWidgetEnv = createContext<{ openComposer: () => void }>({ openComposer: () => {} })

const NEW_CHAT_DRAFT = 'new' // 新对话草稿的键(和 Composer2 同一个;主页输入区恒是新对话)

export const BUILTIN_ICON: Record<BuiltinWidget, typeof Sparkles> = {
  'builtin:muse': Sparkles, 'builtin:inbox': Inbox, 'builtin:notes': FileText, 'builtin:sessions': MessagesSquare,
  'builtin:museTodos': ListTodo, 'builtin:museTracking': Radar,
}
const BUILTIN_SPACE = BUILTIN_WIDGET_SPACE
const builtinKey = (id: BuiltinWidget): string => `home.w.${id.slice('builtin:'.length)}`

// ── Muse 的开场建议(经 tanguSeam,Tangu 没激活 = 没有) ──
const NO_STARTERS: MuseStarter[] = []
export const useMuseStarterList = (): MuseStarter[] =>
  useSyncExternalStore(subscribeTanguMuseStarters, () => readTanguMuseStarters()?.list() ?? NO_STARTERS)

/** 默认摆放里的卜算子·建议:没有建议时这一格画最近对话(最近对话已经摆着就不替)。用户自己摆的也照此 —— 空卡不占栏。 */
export function useShownWidgetId(id: string, layoutHas: (id: string) => boolean): string {
  const empty = useMuseStarterList().length === 0
  // 拉建议的是这里而不是卜算子卡自己:没有建议时卡根本不挂,等它挂上再拉就永远拉不到
  const seam = useSyncExternalStore(subscribeTanguMuseStarters, () => !!readTanguMuseStarters())
  useEffect(() => { if (id === MUSE_CARD && seam) readTanguMuseStarters()?.refresh() }, [id, seam])
  return id === MUSE_CARD && empty && !layoutHas(SESSIONS_CARD) ? SESSIONS_CARD : id
}

export interface HomeWidgetHead {
  /** false = 画不出来(插件没装 / 没声明这张):栏里跳过,不占位。 */
  show: boolean
  title: string
  owner: string
  icon: React.ReactNode
  open?: () => void
}

/** 卡头的图标默认 13(卡头),收起成条用 16、收纳面板用 18。 */
export function useHomeWidgetHead(id: string, size = 13): HomeWidgetHead {
  const { t, locale } = useI18n()
  const plug = parsePluginWidgetId(id)
  const agent = useWidgetTitle(!plug && !isBuiltinWidget(id) ? id : '') // 只有 w_… 才问引擎
  const plugin = usePluginStore((s) => (plug ? s.plugins.find((p) => p.id === plug.pluginId) : undefined))
  if (isBuiltinWidget(id)) {
    const Icon = BUILTIN_ICON[id]
    const space = BUILTIN_SPACE[id]
    return { show: true, title: t(builtinKey(id)), owner: '', icon: <Icon size={size} />, open: space === 'muse' ? () => void openMuseHome() : space ? () => launchSpace(space) : undefined }
  }
  if (plug) {
    const spec = plugin?.widgets?.find((w) => w.id === plug.widgetId)
    // 编辑态里照样画(占位),好让用户看得见、拿得掉;平时不画(useShowableIds)
    if (!plugin || !spec || plugin.blocked) return { show: false, title: t('home.w.missingTitle'), owner: plugin ? pluginDisplayName(plugin, locale) : plug.pluginId, icon: <LayoutGrid size={size} /> }
    const space = spec.space
    const Vocab = vocabIcon(spec.icon)
    return {
      show: true,
      title: locale === 'en' && spec.titleEn ? spec.titleEn : spec.title,
      owner: pluginDisplayName(plugin, locale),
      icon: Vocab ? <Vocab size={size} /> : plugin.iconUrl ? <img className="hp-wcard-pic" src={plugin.iconUrl} alt="" style={{ width: size, height: size }} /> : <LayoutGrid size={size} />,
      open: space === 'muse' ? () => void openMuseHome() : space ? () => launchSpace(space) : undefined,
    }
  }
  return { show: true, title: agent.title, owner: agent.owner, icon: <LayoutGrid size={size} /> }
}

/** 一组 id 里画得出来的那些(栏的「有没有东西」、中间让位都按这个算)。 */
export function useShowableIds(ids: readonly string[]): string[] {
  const plugins = usePluginStore((s) => s.plugins)
  return ids.filter((id) => {
    const plug = parsePluginWidgetId(id)
    if (!plug) return true
    const p = plugins.find((x) => x.id === plug.pluginId)
    return !!p && !p.blocked && !!p.widgets?.some((w) => w.id === plug.widgetId)
  })
}

// ── 卡身 ──
/** 经典主页这一轮不分档:插件自绘组件按位置给个具名档(栏 = md、下排 1 格 = sm、2 格 = md),和仪表盘同一套词。 */
export function HomeWidgetBody({ id, wide, onRemove, faceSize }: { id: string; wide?: boolean; onRemove: () => void; faceSize?: 'sm' | 'md' | 'lg' }): React.JSX.Element {
  if (id === 'builtin:muse') return <MuseBody wide={!!wide} />
  if (id === 'builtin:inbox') return <InboxBody />
  if (id === 'builtin:notes') return <NotesBody />
  if (id === 'builtin:sessions') return <SessionsBody />
  if (id === 'builtin:museTodos') return <MuseTodosBody />
  if (id === 'builtin:museTracking') return <MuseTrackingBody />
  const plug = parsePluginWidgetId(id)
  if (plug) return <PluginListBody pluginId={plug.pluginId} widgetId={plug.widgetId} surface="home" />
  return <WidgetHost id={id} surface="home" size={faceSize ?? 'md'} onRemove={onRemove} />
}

const STARTER_ICON: Record<MuseStarter['source']['kind'], typeof Sparkles> = {
  calendar: CalendarDays, note: FileText, todo: ListTodo, session: MessagesSquare, web: Globe, muse: Sparkles,
}
/** 句子里所指的那段(引擎保证在句子里;万一不在,整句当正文)。 */
function splitStarter(s: MuseStarter): { pre: string; link: string; post: string } {
  const at = s.source.label ? s.text.indexOf(s.source.label) : -1
  return at < 0 ? { pre: s.text, link: '', post: '' } : { pre: s.text.slice(0, at), link: s.source.label, post: s.text.slice(at + s.source.label.length) }
}

/** 卜算子·建议:栏里 / 1 格是「一签」(一次一条,用这句 / 换一条),2 格是三行清单。点了 = 整句填进主页输入框(不发)。 */
function MuseBody({ wide }: { wide: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const env = useContext(HomeWidgetEnv)
  const list = useMuseStarterList()
  const [at, setAt] = useState(0)
  // 输入框里有自己写的字:不冲掉,打开输入框让人看到那份草稿,并说一句为什么没填
  const use = (s: MuseStarter): void => {
    const filled = readTanguMuseStarters()?.fill(NEW_CHAT_DRAFT, s.id)
    if (filled === false) panelToast(t('home.w.museBusy'))
    env.openComposer()
  }
  const open = (e: React.MouseEvent, s: MuseStarter): void => { e.stopPropagation(); readTanguMuseStarters()?.open(s.id) }
  if (!list.length) return <div className="hp-wl-empty">{t('home.w.museEmpty')}</div>
  const text = (s: MuseStarter): React.ReactNode => {
    const { pre, link, post } = splitStarter(s)
    return <>{pre}{link && <span className="hp-wsign-link" role="link" onClick={(e) => open(e, s)}>{link}</span>}{post}</>
  }
  if (wide) {
    return <HomeList empty="" rows={list.map((s) => { const Icon = STARTER_ICON[s.source.kind] || Sparkles; return { key: s.id, lead: <Icon size={13} />, title: text(s), onClick: () => use(s) } })} />
  }
  const i = Math.min(at, list.length - 1)
  const s = list[i]
  const Icon = STARTER_ICON[s.source.kind] || Sparkles
  return (
    <div className="hp-wsign">
      <div className="hp-wsign-src"><Icon size={12} /><span>{s.source.label}</span></div>
      <button type="button" className="hp-wsign-t" onClick={() => use(s)}>{text(s)}</button>
      <div className="hp-wl-foot">
        <button type="button" className="hp-wbtn" onClick={() => use(s)}>{t('home.w.use')}</button>
        {list.length > 1 && <button type="button" className="hp-wbtn ghost" onClick={() => setAt((i + 1) % list.length)}><RefreshCw size={12} />{t('home.w.next')}</button>}
        {list.length > 1 && <span className="hp-wdots" aria-hidden>{list.map((x, k) => <i key={x.id} className={k === i ? 'on' : undefined} />)}</span>}
      </div>
    </div>
  )
}

function InboxBody(): React.JSX.Element {
  const { t } = useI18n()
  const unread = useInbox((s) => s.unreadCount)
  const latest = useInbox((s) => s.messages.find((m) => !m.read_at) ?? s.messages[0])
  useEffect(() => {
    const st = useInbox.getState()
    void st.refreshUnread()
    if (!st.listLoaded) void st.refreshList()
  }, [])
  return (
    <button type="button" className="hp-wstat" onClick={() => launchSpace('inbox')}>
      <span className="hp-wbig"><b>{unread}</b><span>{t('home.w.unread')}</span></span>
      {latest && <span className="hp-wsub">{senderOf(latest)} · {latest.title}</span>}
    </button>
  )
}

const baseName = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')
function NotesBody(): React.JSX.Element {
  const { t } = useI18n()
  const recents = useAmadeusPrefs((s) => s.recents)
  const rows: HomeListRow[] = recents.slice(0, 4).map((p) => {
    const dir = p.includes('/') ? p.split('/').slice(-2, -1)[0] : ''
    return { key: p, lead: <FileText size={13} />, title: baseName(p), meta: dir || undefined, onClick: () => void openNote(p) }
  })
  return <HomeList rows={rows} empty={t('home.w.notesEmpty')} />
}

function SessionsBody(): React.JSX.Element {
  const { t } = useI18n()
  const sessions = useApp((s) => s.sessions)
  const defs = useApp((s) => s.agentDefs)
  const fallback = useApp((s) => s.defaultAgentSlug)
  const rows: HomeListRow[] = sessions
    .filter((s) => !s.archived && !s.parent_session_id)
    .slice()
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .slice(0, 4)
    .map((s) => {
      const name = agentName(defs.find((a) => a.slug === (s.agent_config?.agentSlug || fallback))) || ''
      const ini = s.emoji || (name ? Array.from(name)[0].toUpperCase() : '')
      return { key: s.id, lead: ini ? <span className="hp-wl-ini">{ini}</span> : <MessagesSquare size={13} />, title: displaySessionTitle(s.title, t), meta: s.updated_at ? formatListTime(s.updated_at) : undefined, onClick: () => openSessionHome(s.id) }
    })
  return <HomeList rows={rows} empty={t('home.w.sessionsEmpty')} />
}

// ── Muse Space 简报格子里的两张,放到主页上(11-08 方案 D):只看、点进 Muse Space 处理 ——
//    完成 / 略过 / 交给 Agent 都在简报那张卡上;主页列表卡的勾是只读的。
function MuseTodosBody(): React.JSX.Element {
  const { t } = useI18n()
  const { todos } = useMuseTodosLive(20_000)
  const go = (): void => { void openMuseHome() }
  const shown = (todos ?? []).slice(0, 4)
  return (
    <HomeList empty={todos ? t('home.w.museTodosEmpty') : ''}
      rows={shown.map((td) => ({ key: td.id, done: false, title: td.title, onClick: go }))}
      footer={todos && todos.length > shown.length ? <span>{t('home.w.museTodosMore', { n: todos.length - shown.length })}</span> : undefined} />
  )
}
function MuseTrackingBody(): React.JSX.Element {
  const { t } = useI18n()
  const tracks = useMuseTracksLive(60_000)
  const go = (): void => { void openMuseHome() }
  return (
    <HomeList empty={tracks ? t('home.w.museTrackingEmpty') : ''}
      rows={(tracks ?? []).slice(0, 4).map((e, i) => ({ key: e.id, time: trackWhen(e.date), now: i === 0, title: e.name, onClick: go }))} />
  )
}
