import { useAgentVisibility } from '../tangu/agentVisibility'
import { agentActions } from './chat2/agentMenu'
import { businessSections, menuKey, useBusinessMenu } from '../components/CtxMenuButtons'
import { PersonaMigration } from '../tangu/PersonaMigration'
/**
 * 轨道侧栏(新档位 `orbits`)—— 方案 `docs/ToBeImproved/新工作区与轨道体系_方案_2026-09-16.md` §3。
 *
 * 轨道只有两种:**项目轨道**(可展开会话)与 **Agent 轨道**(私聊 / 持久团队,以自己的 Library 为工作区)。
 * 团队与主动式是**运行模式**,不是第三、第四种轨道。本视图把三种**行形状**混排在 40px 一级行里:
 *   ① 私聊行(Agent 轨道)② 团队行(Agent 轨道)③ 项目行(项目轨道,整段复用 SidebarPane)。
 * **一个列表、按最近消息时间降序**(09-16 用户拍板:Agent / 团队 / 项目不分块,一起按最新消息排):私聊 / 引擎 / 团队行
 * 作为 `extraRows` 交给 SidebarPane 与项目组按 `at` 合成一个列表(orderBy='activity');从未有过会话的沉底,同时间戳保持名册序。
 *
 * 三源分别取数、**不给 `WorkspaceDescriptor.kind` 加成员**(§D15:20+ 消费点全无穷举检查,加成员 tsc 零报错
 * 而行为异构漂移)。工作区固定 Work,胶囊只筛选 All / Direct / Team / Project;私聊为 host-only(云端 agent 行点击改开新对话),
 * 云端侧不列 Agent 轨道行(§3.5)。
 *
 * 样式全在 `chat2/orbits.css`(`.t2o-` 前缀,不改 `sidebar2.css` 本体);几何见该文件头注。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { isRosterEngine } from '../tangu/agentEngine'
import { Archive, ArrowLeft, Blocks, MoreHorizontal, EyeOff, Pencil, Pin, PinOff, Plus, Settings, SquarePen, Trash2, UserPlus, Users, UsersRound, FolderPlus, MessageSquarePlus, Workflow } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { museAvailable } from '../features/runtime'
import { useCommandStore, useListFirst, useNativeChromeExtras, useSegDir, useShownLeft, useSpaceStore, useSegFlow, useWorkspace, activeMainPanel, type SheetMenuItem } from '@lcl/engine'
import { SidebarPane, SpecialRow, sessionActivityAt } from './chat2/SidebarPane'
import { SidebarRow } from '../components/SidebarRow'
import { ListChips, ListFab, ListHint } from '../components/phoneList'
import { EngineIcon } from '../components/EngineIcon'
import { useApp } from '../stores/appStore'
import { useAttention, useSessionAttention, useSoloStatus } from '../stores/attentionStore' // P1-K3
import { StatusMark } from './chat2/AttentionDot'
import type { RowStatus } from './chat2/sessionTree'
import { openSpecial } from './SpecialViews'
import { openNewChat, openSession, openSolo, openTeam, rotateSolo } from '../sessionNav'
import { AvatarStack } from '../components/AvatarStack'
import { AgentAvatar } from '../components/AgentAvatar'
import { tipProps, tipT } from '../hoverTip'
import { formatRelative, formatRowTime } from '../format/time'
import { TeamEditor } from '../components/TeamEditor'
import { AgentUninstallDialog } from '../components/UninstallDialog'
import { showDetails } from '../stores/detailsSubject'
import * as api from '../services/backendService'
import { usePageStore } from '../amadeus/store/pageStore'
import { sessionsInMode, workspacesInMode } from './sessionMode'
import { dmTaskParents } from '../../../../tangu-agent/src/contracts/dmTasks'
import { registerMessages, useI18n } from '../i18n'
import { isHomeSession, isIndependentOrbitConfig, isTeamImageAvatar, sessionWorkspaceKey, type NormalAgentDef, type SessionRecord, type TeamDef } from '../../../../tangu-agent/src/contracts/clientTypes'
import { amadeusAvailable, runLocationsAvailable } from '../features/runtime'
import { ensureAmadeusReady } from '../amadeusPlugins'
import { currentPlatform } from '../services/platform'
import { DeviceSessionSections, attentionBadge } from './chat2/DeviceSessionSections' // P1-K7a
import { announceOrbitPins, isOrbitPinned, onOrbitPinsChanged, readOrbitPins, sameOrbitPins, toggleOrbitPin, touchOrbitPin, writeOrbitPins, type OrbitPinTimes } from './chat2/orbitPins'
import { onProjectRelinked } from './chat2/ProjectRelink'
import './chat2/orbits.css'
import { accountStorageId, onAccountStorageChanged, useEngineFocus, homeKind, homeTarget, useRemoteCapability } from '../services/engine/targets'
import { artificialHostAvailable, automationInTangu, openAutomationPage, openCreationsPage } from './tanguPageNav'
import { useBuiltins, openMuseHome } from '../builtins'
import { backToChats, openAgentCreation, openAgentProfile, openAgentsSpace, openPhoneAgentsRoster } from './agentProfileNav'
import { askString } from '../amadeus/components/askString'
import { agentName } from '../agentName'

registerMessages({
  'orbits.filter.label': { zh: '筛选列表', en: 'Filter list' },
  'orbits.filter.all': { zh: '全部', en: 'All' },
  'orbits.filter.agent': { zh: '私聊', en: 'Direct' },
  'orbits.filter.team': { zh: '团队', en: 'Teams' },
  'orbits.filter.project': { zh: '项目', en: 'Projects' },
  'orbits.plus.tip': { zh: '新建 Agent、团队或项目', en: 'New agent, team or project' },
  'orbits.plus.agent': { zh: '新建 Agent', en: 'New agent' },
  'orbits.plus.team': { zh: '新建团队', en: 'New team' },
  'orbits.plus.project': { zh: '新建项目', en: 'New project' },
  'orbits.create.agent': { zh: '新 Agent', en: 'New agent' },
  'orbits.create.team': { zh: '新团队', en: 'New team' },
  'orbits.create.project': { zh: '新项目', en: 'New project' },
  'orbits.create.projectName': { zh: '项目名称', en: 'Project name' },
  'orbits.row.menu': { zh: '更多', en: 'More' },
  'orbits.row.pin': { zh: '置顶', en: 'Pin to top' },
  'orbits.row.unpin': { zh: '取消置顶', en: 'Unpin' },
  'orbits.row.newSession': { zh: '新会话', en: 'New session' },
  'orbits.row.newSessionMemory': { zh: '新会话（先总结记忆）', en: 'New session (save memory first)' },
  'orbits.row.editTeam': { zh: '编辑团队', en: 'Edit team' },
  'orbits.row.deleteTeam': { zh: '删除团队', en: 'Delete team' },
  'orbits.team.deleted': { zh: '团队已删除（历史会话保留，只读）', en: 'Team deleted (past sessions are kept, read-only)' },
  'orbits.team.confirmDelete': { zh: '删除团队「{name}」？会连同它的 TEAM.md 与 Library 一起删除，不可恢复。', en: 'Delete team "{name}"? Its TEAM.md and Library folder are deleted with it and cannot be recovered.' },
  'orbits.row.openMuseDashboard': { zh: '打开卜算子主页', en: 'Open Muse dashboard' },
  'orbits.gone.agent': { zh: '该 Agent 已删除，只剩历史会话', en: 'This agent was deleted; only its past sessions remain' },
  'orbits.gone.engine': { zh: '该引擎已卸载，只剩历史会话', en: 'This engine is no longer installed; only its past sessions remain' },
  'orbits.gone.team': { zh: '该团队已删除，只剩历史会话', en: 'This team was deleted; only its past sessions remain' },
  'orbits.gone.agentBadge': { zh: '已删除', en: 'Deleted' },
  'orbits.gone.engineBadge': { zh: '已卸载', en: 'Uninstalled' },
  'orbits.gone.teamBadge': { zh: '已删除', en: 'Deleted' },
  'orbits.gone.archive': { zh: '归档历史会话', en: 'Archive past chats' },
  'orbits.team.deleteBusy': { zh: '这个团队还有会话在运行，先停掉再删', en: 'This team still has a running session; stop it before deleting' },
  'orbits.row.editAgent': { zh: '编辑 Agent', en: 'Edit agent' },
  'orbits.row.details': { zh: '查看详情', en: 'View details' },
  'orbits.row.deleteAgent': { zh: '删除 Agent', en: 'Delete agent' },
  'orbits.badge.running': { zh: '运行中', en: 'Running' },
  'orbits.badge.proactive': { zh: 'Super Agent · 已开启主动模式', en: 'Super Agent · Proactive mode enabled' },
  'orbits.badge.home': { zh: '卜算子主页', en: 'Muse dashboard' },
  'orbits.badge.super': { zh: 'Super', en: 'Super' },
  'orbits.st.new': { zh: '有新消息', en: 'New messages' },
  'orbits.engine.needsSignin': { zh: '待登录', en: 'Needs sign-in' },
  'orbits.muse.unavailable': { zh: '卜算子插件尚未启用', en: 'The Muse plugin is disabled' },
  // 一级行悬停提示的类型词(评审 U-19 轻量版:不改 40px 单行,只在 hoverTip 里补「类型 · 相对时间」)。
  'orbits.tip.team': { zh: '团队', en: 'Team' },
  'orbits.tip.line': { zh: '{kind} · {when}', en: '{kind} · {when}' },
  // 手机的整屏列表(布局「二」)
  'orbits.phone.search': { zh: '搜索', en: 'Search' },
  'orbits.phone.hint': { zh: '向左滑动一行：置顶、重命名、归档。长按右下角的按钮：新建 Agent、团队或项目。', en: 'Swipe a row left to pin, rename or archive it. Press and hold the button at the bottom right for a new agent, team or project.' },
})

interface MenuAt { x: number; y: number }
interface RowMenu extends MenuAt { kind: 'agent' | 'engine' | 'team' | 'gone'; slug: string; entryKey: string }

/** 下钻的那一级仍在同一个左栏里(Agents 名册 / 自动化规则列表)。手机把返回交给原生页头和系统返回,资料页在屏上时让壳先退回名册。 */
function DrillSidebar({ title, act, children }: { title: string; act: string; children: React.ReactNode }) {
  const phone = useListFirst()
  const shown = useWorkspace((s) => s.leftVisible)
  const holdsBack = phone && shown
  useNativeChromeExtras(holdsBack ? { where: 'list', nestedList: { title, onBack: () => backToChats(true) } } : null)
  useEffect(() => {
    if (!holdsBack) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      if (!(e as CustomEvent).detail?.probe) backToChats(true)
    }
    const report = (): void => { window.dispatchEvent(new Event('forsion:mobile-list-back-change')) }
    window.addEventListener('forsion:mobile-list-back', onBack)
    report()
    return () => { window.removeEventListener('forsion:mobile-list-back', onBack); report() }
  }, [holdsBack])
  if (phone) return <>{children}</>
  return <div className="t2o">
    <div className="t2o-head">
      <div className="t2s-special-group">
        <div className="t2s-special-row">
          <SpecialRow icon={<ArrowLeft />} title={title} active={false} act={act} onClick={() => backToChats(false)} />
        </div>
      </div>
    </div>
    {children}
  </div>
}

export function AgentsSidebar({ children }: { children: React.ReactNode }) {
  const { t } = useI18n()
  return <DrillSidebar title={t('agentProfile.space')} act="agents-back">{children}</DrillSidebar>
}

/** 自动化下钻(12-12):「← 自动化」= 切回最近的对话标签,自动化标签留着(同 Agents)。 */
export function AutomationSidebar({ children }: { children: React.ReactNode }) {
  const { t } = useI18n()
  return <DrillSidebar title={t('space.automation')} act="automation-back">{children}</DrillSidebar>
}

// An older host has no way to tell us when Android starts revealing the list.
// Keep its updates synchronous throughout the gesture.
const useListOnScreen = useShownLeft ?? (() => true)

// 手机进入对话后列表仍挂着。让消息先显示，返回预览、切回列表或切换账号时立即用最新内容。
function OrbitProjects({ phone, scope, children }: { phone: boolean; scope: symbol; children: React.ReactNode }) {
  const onScreen = useListOnScreen()
  const hidden = useWorkspace((s) => phone && !onScreen && !s.leftVisible && !('leftDocked' in s && s.leftDocked))
  const current = useMemo(() => ({ scope, children }), [scope, children])
  const deferred = React.useDeferredValue(hidden ? current : null)
  return <div className="t2o-projects">{hidden && deferred?.scope === scope ? deferred.children : children}</div>
}

/** 把按钮的矩形换成菜单锚点(贴左下角,留 4px 缝)。 */
function anchorOf(e: React.MouseEvent | React.KeyboardEvent): MenuAt {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  return { x: r.left, y: r.bottom + 4 }
}

/** sideFilter(工作区 view 左栏胶囊):与 SessionsView 逐字同义 —— cloud=只看云端、local=只看本地、
 *  undefined=不过滤。Agent 轨道是 host-only,cloud 侧整块不列。 */
export function OrbitsView({ sideFilter }: { sideFilter?: 'local' | 'cloud' } = {}) {
  useRemoteCapability((c) => c.epoch) // 桌面:中转口到位 / 换号后 runLocationsAvailable() 才变,订阅它好重渲染「我的电脑」分组
  const { t, locale } = useI18n()
  // 手机的整屏列表(两级导航的列表层):一颗悬浮主按钮 + 分类胶囊 + 按时间排的两行列表,搜索在原生顶栏上。
  const phone = useListFirst()
  // 自动化 / 造物入口行(12-12):闸同原来注册那两个 Space 的闸;造物跟着插件页的开关即时出没。
  const automationRow = automationInTangu()
  const creationsRow = useBuiltins((b) => b.enabled.artificial) && artificialHostAvailable()
  // 同宿主 useActiveMainType:有 Dockview 时看主区前台面板(焦点在侧栏也算),单列壳看激活的标签
  const creationsFront = useWorkspace((w) => w.api ? ((activeMainPanel(w.api)?.params ?? {}) as { __type?: string }).__type === 'artificial' : w.mainTabs.find((tab) => tab.active)?.type === 'artificial')
  // 快速查找走宿主注册的命令(核心插件化 2e-5:不直连宿主的 quickFind 模块)
  const openSearch = (): void => useCommandStore.getState().run('quick-find')
  useNativeChromeExtras(phone ? { where: 'list', search: { label: t('orbits.phone.search'), run: openSearch } } : null)
  // ⚠️ 这段 store 映射照抄 SessionsView(同一批 props 要原样喂给 SidebarPane);只多取 Agent 轨道那几项。
  const s0 = useApp(useShallow((state) => ({
    runningBySession: state.runningBySession,
    sessions: state.sessions,
    archivedSessions: state.archivedSessions,
    activeId: state.activeId,
    unread: state.unread,
    cfg: state.cfg,
    modelsResp: state.modelsResp,
    setActiveId: state.setActiveId,
    setNewChatWs: state.setNewChatWs,
    setNewChatCfg: state.setNewChatCfg,
    setNewChatModel: state.setNewChatModel,
    openSettings: state.openSettings,
    workspaces: state.workspaces,
    createInWorkspace: state.createInWorkspace,
    addLocalWorkspace: state.addLocalWorkspace,
    addCloudProject: state.addCloudProject,
    cloudProjects: state.cloudProjects,
    renameWorkspace: state.renameWorkspace,
    removeWorkspace: state.removeWorkspace,
    renameSession: state.renameSession,
    archiveSession: state.archiveSession,
    deleteSession: state.deleteSession,
    toast: state.toast,
    connect: state.connect,
    activeWorkspaceKey: state.activeWorkspaceKey,
    setActiveWorkspaceKey: state.setActiveWorkspaceKey,
    sessionMode: state.sessionMode,
    setSessionMode: state.setSessionMode,
    // Agent 轨道三源
    agentDefs: state.agentDefs,
    defaultAgentSlug: state.defaultAgentSlug,
    agentAvatars: state.agentAvatars,
    engines: state.engines,
    configBySession: state.configBySession,
    teams: state.teams,
    teamAvatars: state.teamAvatars,
    refreshTeams: state.refreshTeams,
    refreshSessions: state.refreshSessions,
  })))
  // P1-K7a:本端的一切(项目组、私聊 / 团队轨道行、墓碑、活动时间)只看本端会话;在「我的电脑」上的会话(已注入的那几条)
  // 归 DeviceSessionSections —— 否则 Mac 上的私聊会话会在手机上长出一条轨道行,Mac 路径长出本地项目组。
  const homeSessions = useMemo(() => s0.sessions.filter(isHomeSession), [s0.sessions])
  const homeArchived = useMemo(() => s0.archivedSessions.filter(isHomeSession), [s0.archivedSessions])
  const s = useMemo(() => ({ ...s0, sessions: homeSessions, archivedSessions: homeArchived }), [s0, homeSessions, homeArchived])
  // 卡片墙在前台时选中的是「造物」行,会话 / 轨道行都不亮。
  const selectedSessionId = creationsFront ? null : s.activeId
  // 旧的持久化快照 / 未刷新前可能没有 teams:按空表渲染,不让一个 undefined 把整块侧栏交给 ErrorBoundary。
  const teams = Array.isArray(s.teams) ? s.teams : []
  const [teamEditor, setTeamEditor] = useState<{ team: TeamDef | null } | null>(null)
  const [agentRemoving, setAgentRemoving] = useState<NormalAgentDef | null>(null)
  const runningIds = useMemo(() => new Set(Object.keys(s.runningBySession)), [s.runningBySession])
  const attentionIds = useSessionAttention() // P1-K3「等你处理」点
  const activeSession = s.sessions.find((x) => x.id === s.activeId) || s.archivedSessions.find((x) => x.id === s.activeId) || null
  const amadeusRoot = usePageStore((state) => state.vaultRoot)
  // 智库是 workspaces() 里的常驻文件夹,但库是懒加载的:冷启动直接进 Tangu、没碰过笔记 / 日历时 vaultRoot 为空,
  // 列表里就没有这一项(库里有会话时只剩靠会话撑出来的旧名组)。左栏一挂上就唤起(幂等,同 WorkspaceView / AgentDesk)。
  // 只在桌面:手机本来 1.2 秒后就恢复;网页冷启动常直接落在 Tangu,提前整库恢复会打开上次那篇,
  // 那篇若已在别处删掉、树快照还是旧的,在线桥会把 404 当新建写回空页(Codex 评审 P2)。
  useEffect(() => { if (currentPlatform() === 'desktop' && amadeusAvailable()) ensureAmadeusReady() }, [])
  const [plusMenu, setPlusMenu] = useState<MenuAt | null>(null)
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null)
  const [pinnedEntries, setPinnedEntries] = useState<OrbitPinTimes>(readOrbitPins)

  const updatePins = (change: (prev: Readonly<OrbitPinTimes>) => OrbitPinTimes): void => {
    setPinnedEntries((prev) => {
      const next = change(prev)
      if (next !== prev) { writeOrbitPins(next); announceOrbitPins() }
      return next
    })
  }
  const togglePinned = (entryKey: string): void => updatePins((prev) => toggleOrbitPin(prev, entryKey))
  // 对话页自己的菜单也能切 Pin(手机的「⋯」,chat2/chatPageMenu):它改的是存的那一份,这里跟着重读;
  // 这里自己写完也会喊一声(对话页的菜单要跟着换字),重读回来没变就不换状态。
  useEffect(() => onOrbitPinsChanged(() => setPinnedEntries((prev) => { const next = readOrbitPins(); return sameOrbitPins(prev, next) ? prev : next })), [])
  // 项目重新指向了新文件夹:置顶按分组键存,跟着换键(新键已置顶 = 合并进了一个置顶的项目,留它的)
  useEffect(() => onProjectRelinked((from, to) => updatePins((prev) => {
    const was = prev[`ws:${from}`]
    if (was === undefined) return prev
    const next = { ...prev }
    delete next[`ws:${from}`]
    if (next[`ws:${to}`] === undefined) next[`ws:${to}`] = was
    return next
  })), [])
  const activatePinned = (entryKey: string): void => updatePins((prev) => touchOrbitPin(prev, entryKey))
  /** 非 Project 一级行共用同一份菜单状态；`…` 锚到按钮下方，右键锚到指针位置。 */
  const showRowMenu = (at: MenuAt, kind: RowMenu['kind'], slug: string, entryKey: string): void => {
    setPlusMenu(null)
    setRowMenu({ ...at, kind, slug, entryKey })
  }
  const openRowMenuAtAnchor = (e: React.MouseEvent | React.KeyboardEvent, kind: RowMenu['kind'], slug: string, entryKey: string): void => {
    e.preventDefault(); e.stopPropagation(); showRowMenu(anchorOf(e), kind, slug, entryKey)
  }
  const openRowMenuAtPointer = (e: React.MouseEvent, kind: RowMenu['kind'], slug: string, entryKey: string): void => {
    e.preventDefault(); e.stopPropagation(); showRowMenu({ x: e.clientX, y: e.clientY }, kind, slug, entryKey)
  }

  // This workspace stays in Work; filtering changes the list only, never the active conversation.
  const mode = 'work' as const
  const [filter, setFilter] = useState<'all' | 'agent' | 'team' | 'project'>(() => {
    const saved = localStorage.getItem('forsion_orbits_filter')
    return saved === 'agent' || saved === 'team' || saved === 'project' ? saved : 'all'
  })
  const dmTasks = useMemo(() => dmTaskParents(s.sessions, s.configBySession), [s.sessions, s.configBySession])
  /** Agent 轨道的会话(私聊 / 独立团队)不属于任何项目 —— 不剔掉的话 `projectless:true` 会把它们
   *  落进「不在项目中工作」组(§3.5)。未打开过的会话也判得出:refreshSessions 已用列表行自带的
   *  agent_config 预填 configBySession。它们结构上 projectless 但语义上属于各自的工作轨道。 */
  const inOrbit = (x: SessionRecord): boolean => {
    // 列表行的 agent_config 是冷启动真源;configBySession 尚未预填时也必须判得出,否则会闪进 rootless。
    // 私聊的后台任务跟着私聊走(话题里点得到),同样不进项目 / 无项目列表。
    return isIndependentOrbitConfig(s.configBySession[x.id] || x.agent_config) || dmTasks.has(x.id)
  }
  useEffect(() => { if (s.sessionMode !== 'work') s.setSessionMode('work') }, [s.sessionMode, s.setSessionMode])

  useEffect(() => {
    if (!plusMenu && !rowMenu) return
    const close = (): void => { setPlusMenu(null); setRowMenu(null) }
    // The + button and rows live inside the list scroller (12-13): a menu pinned at its open-time coordinates would
    // detach from its anchor once the list scrolls, so scrolling closes it (scrolls inside the menu itself don't).
    const onScroll = (e: Event): void => { if (!(e.target instanceof Element && e.target.closest('.ctx-menu'))) close() }
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    document.addEventListener('scroll', onScroll, true)
    return () => { window.removeEventListener('click', close); window.removeEventListener('contextmenu', close); document.removeEventListener('scroll', onScroll, true) }
  }, [plusMenu, rowMenu])

  // 侧过滤:会话的云/本地归属 = project_path 有无(appStore 同判据);工作区按 kind。
  const inSide = (p: string | null | undefined): boolean => (sideFilter === 'cloud' ? !p : !!p)
  const sideOf = sideFilter ? (x: { project_path?: string | null }) => inSide(x.project_path) : undefined
  const sessions = useMemo(() => sessionsInMode(s.sessions, mode, sideOf).filter((x) => !inOrbit(x)), [s.sessions, s.configBySession, sideFilter, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  // 归档区不剔除轨道会话:删掉的团队 / 卸载的引擎留下的历史在这里仍找得到(只读口径)。
  const archivedSessions = useMemo(() => sessionsInMode(s.archivedSessions, mode, sideOf), [s.archivedSessions, sideFilter, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const workspaces = useMemo(() => {
    const all = s.workspaces()
    const sideKeep = sideFilter ? (w: (typeof all)[number]) => (sideFilter === 'cloud' ? w.kind === 'cloud' || w.kind === 'rootless' : w.kind !== 'cloud' && w.kind !== 'rootless') : undefined
    return workspacesInMode(all, mode, sideKeep)
  }, [s, sideFilter, amadeusRoot, mode])

  // ── Agent 轨道 ───────────────────────────────────────────────────────────
  // 本地 agent:排除 createdBy:'system'(historian 之类的内建),但 Muse 例外 —— 它有自己的一行。
  // 顺序照 agentDefs 已有的顺序(= agents/.meta.json 的 order),不在这里另排一遍。
  // 云端(web)的 agent 定义没有 libraryDir ⇒ 开不了私聊(引擎 solo 端点 404),但照样列出,点击改为「用该 Agent 开新对话」
  // (09-27 用户报 web 看不到默认 Agent)。卜算子需本地 Library 或已启用的主页视图。
  const { hidden, toggle } = useAgentVisibility(s.agentDefs)
  const hasMuseDashboard = useBuiltins(s => s.enabled.muse) && museAvailable()
  const agents = useMemo(() => s.agentDefs.filter((a) => !a.disabled && !hidden.has(a.slug) && (a.slug === 'muse' ? (hasMuseDashboard || !!a.libraryDir) : a.createdBy !== 'system')), [s.agentDefs, hasMuseDashboard, hidden])
  // One local read per catalog generation. Neither private activity nor
  // previously fetched badges may follow a user to another account or Unit.
  const account = React.useSyncExternalStore(onAccountStorageChanged, accountStorageId, () => null)
  const home = useEngineFocus(st => st.ref.kind === 'home')
  const showFlags = home && sideFilter !== 'cloud' && homeKind() !== 'cloud' && agents.length > 0
  const scope = useMemo(() => Symbol(), [account, agents, showFlags, s.cfg])
  const [flags, setFlags] = useState<{ scope: symbol; enabled: Set<string> }>()
  useEffect(() => {
    setFlags(undefined)
    if (!showFlags) return
    let serial = 0
    const refresh = () => {
      const current = ++serial
      void api.superFlags(homeTarget()).then(result => {
        if (serial !== current) return
        setFlags(Array.isArray(result.enabled) ? { scope, enabled: new Set(result.enabled) } : undefined)
      }).catch(() => { if (serial === current) setFlags(undefined) })
    }
    refresh()
    const off = api.onSuperChange(refresh)
    window.addEventListener('focus', refresh)
    return () => { serial++; off(); window.removeEventListener('focus', refresh) }
  }, [showFlags, scope])
  const cloudAgent = (slug: string): boolean => !agents.find((a) => a.slug === slug)?.libraryDir
  const installedEngines = useMemo(() => s.engines.filter((e) => e.status !== 'not-installed'), [s.engines])
  // 名册里有 Agent 形态的引擎(DSH,11-14):它以 Agent 的身份出现在上面那几行里,引擎行不再单列 ——
  // 只有以前和这个引擎私聊过(还有活动的引擎私聊会话)时留着那一行,不然那几场对话在左栏就找不到了。
  const engineRows = useMemo(() => installedEngines.filter((e) => !isRosterEngine(e.id) || s.sessions.some((x) => s.configBySession[x.id]?.soloEngineId === e.id)), [installedEngines, s.sessions, s.configBySession])
  /** 幽灵会话(creview 09-16):活动会话里带轨道身份、但对应实体已不在(agent 删了 / 引擎卸了 / 团队删了但会话未归档)——
   *  它们被 inOrbit 从项目区剔除,若不给一行入口,切走之后就再也回不去。每个身份一行「墓碑」,点击直接打开最新那条会话。 */
  const tombstones = useMemo(() => {
    // 存在性按完整名单判:停用的 Agent 只是从轨道上收起,不是删了(否则它的私聊会当「已删除」墓碑冒出来)
    const have = { agent: new Set(s.agentDefs.map((a) => a.slug)), engine: new Set(installedEngines.map((e) => e.id)), team: new Set(teams.map((t) => t.slug)) }
    const out = new Map<string, { kind: 'agent' | 'engine' | 'team'; id: string; sessionId: string }>()
    for (const x of s.sessions) {
      const c = s.configBySession[x.id]
      const ident = c?.soloAgentSlug ? ['agent', c.soloAgentSlug] as const : c?.soloEngineId ? ['engine', c.soloEngineId] as const : c?.teamSlug ? ['team', c.teamSlug] as const : null
      if (!ident || have[ident[0]].has(ident[1])) continue
      const key = `${ident[0]}:${ident[1]}`
      if (!out.has(key)) out.set(key, { kind: ident[0], id: ident[1], sessionId: x.id }) // s.sessions 按 updated_at 降序 → 第一条即最新
    }
    return [...out.values()]
  }, [s.sessions, s.configBySession, s.agentDefs, installedEngines, teams])
  /** 私聊行尾状态(10-18 Muse 私聊方案 B):身份 → 它最新那条私聊的状态(等你 / 有新消息);在跑仍是图标角那颗转圈点。 */
  const soloStatus = useSoloStatus()
  const soloSession = useMemo(() => {
    const out = new Map<string, string>()
    for (const x of s.sessions) {
      const c = s.configBySession[x.id]
      const key = c?.soloAgentSlug ? `agent:${c.soloAgentSlug}` : c?.soloEngineId ? `engine:${c.soloEngineId}` : null
      if (key && !out.has(key)) out.set(key, x.id) // s.sessions 按 updated_at 降序 → 第一条即最新
    }
    return out
  }, [s.sessions, s.configBySession])
  const soloMark = (ident: string): RowStatus => {
    const v = soloStatus.get(soloSession.get(ident) || '') || ''
    return v === 'run' ? '' : v
  }
  const dmAttention = useAttention((st) => st.dm)
  /** 它主动发来、还没读的条数(行尾红点上的数;老引擎不报 = 0,照旧只画点)。 */
  const soloCount = (ident: string): number => dmAttention[soloSession.get(ident) || '']?.count || 0
  /** 有活跃 run 的私聊 agent(按运行中的 run 反查,O(running) 不是 O(会话×agent))。 */
  const runningSolo = useMemo(() => {
    const out = new Set<string>()
    for (const id of Object.keys(s.runningBySession)) {
      const c = s.configBySession[id]
      if (c?.soloAgentSlug) out.add(c.soloAgentSlug)
      if (c?.soloEngineId) out.add(`engine:${c.soloEngineId}`)
    }
    return out
  }, [s.runningBySession, s.configBySession])
  /** 每个轨道身份的最近活动(= 其活动会话里最大的 updated_at;从未 = 0),供一级行与项目组混排。 */
  const activityByIdent = useMemo(() => {
    const out = new Map<string, number>()
    for (const x of s.sessions) {
      const c = s.configBySession[x.id]
      const key = c?.soloAgentSlug ? `agent:${c.soloAgentSlug}` : c?.soloEngineId ? `engine:${c.soloEngineId}` : c?.teamSlug ? `team:${c.teamSlug}` : null
      if (!key) continue
      out.set(key, Math.max(out.get(key) || 0, sessionActivityAt(x.updated_at)))
    }
    return out
  }, [s.sessions, s.configBySession])
  /** Agent 私聊的最后一句话(引擎会话列表的只读字段 last_line,私聊聊天化方案 A):最近那条私聊的。没有 = 不知道,照旧写「私聊」。 */
  const lastLineBySlug = useMemo(() => {
    // 先挑最近那条私聊,再看它带没带 —— 不拿另一条(别的设备上同名 Agent)的话配这条的时间
    const out = new Map<string, { text?: string; at?: number; updated: number }>()
    for (const x of s.sessions) {
      const slug = (s.configBySession[x.id] ?? x.agent_config)?.soloAgentSlug
      if (!slug) continue
      const updated = sessionActivityAt(x.updated_at)
      if ((out.get(slug)?.updated ?? -1) < updated) out.set(slug, { text: x.last_line?.text, at: x.last_line?.at, updated })
    }
    return out
  }, [s.sessions, s.configBySession])
  /** 一级行的悬停提示(U-19):名字一行 +「类型 · 相对时间」一行;从未有过会话只写类型。取代原生 title,免得两层提示叠在一起。
   *  类型词复用既有词条(私聊 = agentSelect.direct、主动式 = orbits.badge.proactive)。 */
  const rowTipLine = (kindKey: string, identKey: string): string => {
    const at = activityByIdent.get(identKey) || 0
    const kind = tipT(kindKey)
    return at ? tipT('orbits.tip.line', { kind, when: formatRelative(at, { locale }) }) : kind
  }
  // 同一行信息也给键盘与读屏(Codex 第一轮 B2-4):聚焦(:focus-visible)时照样弹提示;可访问描述带上「类型 · 相对时间」。
  const rowTip = (name: string, kindKey: string, identKey: string) => ({
    ...tipProps(() => [name, rowTipLine(kindKey, identKey)], { focus: true }),
    'aria-description': rowTipLine(kindKey, identKey),
  })
  const agentNames = useMemo(() => agents.map((a) => agentName(a)), [agents])

  // 高亮源 = 当前会话的轨道身份,不另造通道(§3.2)。
  // 正看着后台任务时,选中的是它所属的那段私聊。
  const activeRowId = selectedSessionId ? dmTasks.get(selectedSessionId) ?? selectedSessionId : null
  const activeCfg = activeRowId ? s.configBySession[activeRowId] : undefined
  const activeSpaceId = useSpaceStore((st) => st.activeSpaceId)
  // Agent workspaces are local-only; the cloud sidebar does not expose them.
  const showOrbitBlock = sideFilter !== 'cloud' && (agents.length > 0 || engineRows.length > 0 || teams.length > 0 || tombstones.length > 0)

  const openMuse = (): void => {
    if (!hasMuseDashboard) { s.toast(t('orbits.muse.unavailable'), true); return }
    void openMuseHome()
  }

  /** 项目下「团队模式」的二级会话行:只换前导图标,26.797px 行高与排版一个像素都不动(§3.5)。 */
  const teamIcon = (x: SessionRecord): React.ReactNode =>
    (s.configBySession[x.id]?.groupChat ? <Users className="t2s-lead-icon t2s-dim" /> : null)

  /** 头像边长:桌面 30px(仓内既有的头像档);手机列表层的 px 被放大过,33px ≈ 44dp 的图标块。 */
  const avatarSize = phone ? 33 : 30
  /** 一级行(私聊 / 引擎 / 团队 / 墓碑)的唯一一份结构。桌面 = 40px 单行;手机列表层 = 与会话行同一种两行的行
   *  (名字 + 类型,最近活动的时间在行尾;「⋯」让给长按)。两种形状共用同一套点击与菜单。 */
  const orbitRow = (o: {
    rowKey: string; entryKey: string; kind: RowMenu['kind']; slug: string; active: boolean; gone?: boolean
    tip: Record<string, unknown>; leadClass?: string; lead: React.ReactNode; name: string; badge?: string; superAgent?: boolean; sub: string; at: number; onOpen: () => void
    status?: RowStatus; count?: number
    /** 私聊行名字下面那句最后一句话(有才画两行;私聊聊天化方案 A) */
    preview?: string
  }): React.ReactElement => {
    const superBadge = o.superAgent ? <span className="t2o-super">{t('orbits.badge.super')}</span> : null
    const mark = o.status ? <StatusMark status={o.status} count={o.count} title={o.status === 'done' ? t('orbits.st.new') : undefined} /> : null
    const pinned = isOrbitPinned(pinnedEntries, o.entryKey)
    const open = (): void => { activatePinned(o.entryKey); o.onOpen() }
    if (phone) {
      return (
        <SidebarRow
          key={o.rowKey} as="button" className={o.active ? 'active' : undefined} style={{ paddingLeft: undefined }}
          lead={o.lead} trailing={o.at || mark || superBadge ? <>{superBadge}{o.at ? <span className="t2s-srow-time">{formatRowTime(o.at)}</span> : null}{mark}</> : undefined}
          onClick={open} onKeyDown={menuKey} onContextMenu={(e) => openRowMenuAtPointer(e, o.kind, o.slug, o.entryKey)}
        >
          <span className="t2s-srow-text">
            <span className="t2s-srow-title">{o.name}</span>
            <span className="t2s-srow-sub">{o.preview || (o.badge ? `${o.sub} · ${o.badge}` : o.sub)}</span>
          </span>
        </SidebarRow>
      )
    }
    return (
      <button
        key={o.rowKey}
        type="button"
        className={`t2o-row${o.gone ? ' t2o-row-gone' : ''}${o.active ? ' active' : ''}${o.preview ? ' t2o-row--dm' : ''}`}
        data-pinned={pinned ? 'true' : undefined}
        {...o.tip}
        onClick={open}
        onKeyDown={menuKey} onContextMenu={(e) => openRowMenuAtPointer(e, o.kind, o.slug, o.entryKey)}
      >
        <span className={`t2o-lead${o.leadClass ? ` ${o.leadClass}` : ''}`}>{o.lead}</span>
        {o.preview ? (
          // 私聊像聊天列表:名字下面最后一句话,右边时间和未读数(私聊聊天化方案 A)
          <span className="t2o-text"><span className="t2o-name">{o.name}</span><span className="t2o-preview">{o.preview}</span></span>
        ) : <span className="t2o-name">{o.name}</span>}
        {superBadge}
        {o.badge && <span className="t2o-badge">{o.badge}</span>}
        {pinned && <Pin className="t2o-pin-mark" aria-hidden="true" />}
        {o.preview ? <span className="t2o-meta">{o.at ? <span className="t2o-time">{formatRowTime(o.at)}</span> : null}{mark}</span> : mark}
        <span
          className="t2o-tail"
          role="button"
          tabIndex={0}
          aria-label={t('orbits.row.menu')}
          title={t('orbits.row.menu')}
          onClick={(e) => openRowMenuAtAnchor(e, o.kind, o.slug, o.entryKey)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            openRowMenuAtAnchor(e, o.kind, o.slug, o.entryKey)
          }}
        ><MoreHorizontal size={14} /></span>
      </button>
    )
  }

  const agentRow = (slug: string, name: string): React.ReactElement => {
    const proactive = showFlags && flags?.scope === scope && flags.enabled.has(slug)
    const entryKey = `row:agent:${slug}`
    const url = s.agentAvatars[slug]
    const isMuse = slug === 'muse'
    // Local Muse retains private chat. Without a library, open its dashboard.
    const museDashboardOnly = isMuse && cloudAgent(slug)
    const destination = museDashboardOnly ? 'orbits.badge.home' : 'agentSelect.direct'
    const kind = proactive ? 'orbits.badge.proactive' : destination
    const cloud = !isMuse && cloudAgent(slug)
    const active = museDashboardOnly ? activeSpaceId === 'muse' : cloud ? false : activeCfg?.soloAgentSlug === slug
    return orbitRow({
      rowKey: `agent:${slug}`, entryKey, kind: 'agent', slug, active,
      tip: rowTip(name || slug, kind, `agent:${slug}`),
      superAgent: proactive,
      name: name || slug, sub: t(destination), at: activityByIdent.get(`agent:${slug}`) || 0,
      status: soloMark(`agent:${slug}`), count: soloCount(`agent:${slug}`),
      preview: museDashboardOnly || cloud ? undefined : lastLineBySlug.get(slug)?.text,
      onOpen: () => {
        if (museDashboardOnly) openMuse()
        else if (cloud) { openNewChat(); useApp.getState().selectNewChatAgent(slug) }
        else openSolo('agent', slug)
      },
      lead: <>
        {/* 首字一律中性底色(09-25 用户拍板,不按 slug 上彩色);同姓撞字靠 initialFor 取不同的字。 */}
        <AgentAvatar name={name || slug} url={url} siblings={agentNames} size={avatarSize} className="t2o-avatar" initialClassName="t2o-avatar-text" />
        {runningSolo.has(slug) && <span className="t2s-dot running" title={t('orbits.badge.running')} />}
      </>,
    })
  }

  // 一级列表的轨道行(私聊 / 引擎 / 团队 / 墓碑):交给 SidebarPane 与项目组按最近活动混排;云端侧整批不列(§3.5)。
  const orbitRows: Array<{ key: string; at: number; node: React.ReactNode }> = []
  if (showOrbitBlock) {
    const at = (key: string): number => activityByIdent.get(key) || 0
    for (const a of agents) orbitRows.push({ key: `agent:${a.slug}`, at: at(`agent:${a.slug}`), node: agentRow(a.slug, agentName(a)) })
    for (const e of engineRows) {
      orbitRows.push({ key: `engine:${e.id}`, at: at(`engine:${e.id}`), node: orbitRow({
        rowKey: `engine:${e.id}`, entryKey: `row:engine:${e.id}`, kind: 'engine', slug: e.id, active: activeCfg?.soloEngineId === e.id,
        tip: rowTip(e.name || e.id, 'agentSelect.direct', `engine:${e.id}`),
        name: e.name || e.id, badge: e.status === 'needs-signin' ? t('orbits.engine.needsSignin') : undefined,
        sub: t('agentSelect.direct'), at: at(`engine:${e.id}`), onOpen: () => openSolo('engine', e.id), status: soloMark(`engine:${e.id}`),
        leadClass: 't2o-lead-box',
        lead: <><EngineIcon engineId={e.id} size={16} />{runningSolo.has(`engine:${e.id}`) && <span className="t2s-dot running" title={t('orbits.badge.running')} />}</>,
      }) })
    }
    // 团队行(Agent 轨道的持久团队):组合头像;点击直入该团队最新会话,不内联展开(§3.4)。
    for (const tm of teams) {
      orbitRows.push({ key: `team:${tm.slug}`, at: at(`team:${tm.slug}`), node: orbitRow({
        rowKey: `team:${tm.slug}`, entryKey: `row:team:${tm.slug}`, kind: 'team', slug: tm.slug, active: activeCfg?.teamSlug === tm.slug,
        tip: rowTip(tm.name, 'orbits.tip.team', `team:${tm.slug}`),
        name: tm.name, sub: t('orbits.tip.team'), at: at(`team:${tm.slug}`), onOpen: () => openTeam(tm.slug),
        lead: (
          <AvatarStack
            items={tm.members.map((m) => ({ slug: m.slug, name: agentName(s.agentDefs.find((a) => a.slug === m.slug)) || m.slug, avatarUrl: s.agentAvatars[m.slug] }))}
            emoji={isTeamImageAvatar(tm.avatar) ? undefined : tm.avatar || undefined}
            imageUrl={s.teamAvatars[tm.slug]}
            size={avatarSize}
          />
        ),
      }) })
    }
    for (const g of tombstones) {
      const rowKey = `gone:${g.kind}:${g.id}`
      orbitRows.push({ key: rowKey, at: at(`${g.kind}:${g.id}`), node: orbitRow({
        rowKey, entryKey: `row:${rowKey}`, kind: 'gone', slug: g.id, gone: true,
        active: !creationsFront && !!(s.activeId === g.sessionId || (activeCfg && (activeCfg.soloAgentSlug === g.id || activeCfg.soloEngineId === g.id || activeCfg.teamSlug === g.id))),
        tip: { title: t(g.kind === 'engine' ? 'orbits.gone.engine' : g.kind === 'team' ? 'orbits.gone.team' : 'orbits.gone.agent') },
        name: g.id, badge: t(g.kind === 'engine' ? 'orbits.gone.engineBadge' : g.kind === 'team' ? 'orbits.gone.teamBadge' : 'orbits.gone.agentBadge'), sub: t(g.kind === 'team' ? 'orbits.tip.team' : 'agentSelect.direct'), at: at(`${g.kind}:${g.id}`),
        onOpen: () => openSession(g.sessionId),
        lead: <AgentAvatar name={g.id} size={phone ? avatarSize : undefined} className="t2o-avatar" initialClassName="t2o-avatar-text t2o-avatar-gone" />,
      }) })
    }
  }


  const createAgent = (): void => { setPlusMenu(null); openAgentCreation() }
  const createTeam = (): void => { setPlusMenu(null); setTeamEditor({ team: null }) }
  const createProject = (): void => {
    setPlusMenu(null)
    if (window.tangu?.pickDirectory) { void s.addLocalWorkspace(); return }
    void askString(t('orbits.create.project'), '', { label: t('orbits.create.projectName') }).then((name) => {
      if (name) void s.addCloudProject(name)
    })
  }
  /** Web and native menus share the same creation callbacks as the primary action. */
  const plusMenuItems = (): SheetMenuItem[] => [
    { id: 'new-agent', label: t('orbits.plus.agent'), icon: <UserPlus size={13} />, run: createAgent },
    { id: 'new-team', label: t('orbits.plus.team'), icon: <UsersRound size={13} />, run: createTeam },
    { id: 'new-project', label: t('orbits.plus.project'), icon: <FolderPlus size={13} />, run: createProject },
  ]
  const rowMenuItems = (m: RowMenu): SheetMenuItem[] => {
    const items: SheetMenuItem[] = []
    if (m.kind === 'agent' && !agents.some(a => a.slug === m.slug)) return []
    if (m.kind === 'team' && !teams.some(team => team.slug === m.slug)) return []
    if (m.kind === 'engine' && !installedEngines.some(e => e.id === m.slug)) return []
    if (m.kind === 'agent') {
      items.push({ id: 'hide-agent', label: t('agentVisibility.hide'), icon: <EyeOff size={13} />, run: () => {
        setRowMenu(null)
        const ok = toggle(m.slug)
        s.toast(t(ok ? 'agentVisibility.hint' : 'agentVisibility.failed'), !ok)
      } })
      items.push(...agentActions(t, m.slug === 'muse' ? undefined : m.slug,
        cloudAgent(m.slug) ? undefined : () => openSolo('agent', m.slug)))
    }
    const pinned = isOrbitPinned(pinnedEntries, m.entryKey)
    items.push({ id: pinned ? 'unpin' : 'pin', label: t(pinned ? 'orbits.row.unpin' : 'orbits.row.pin'), icon: pinned ? <PinOff size={13} /> : <Pin size={13} />, run: () => { const key = m.entryKey; setRowMenu(null); togglePinned(key) } })
    if (m.kind === 'agent' && m.slug === 'muse') {
      if (!cloudAgent(m.slug)) items.push({ id: 'new-session-memory', label: t('orbits.row.newSessionMemory'), icon: <MessageSquarePlus size={13} />, run: () => { setRowMenu(null); rotateSolo('agent', 'muse') } })
      if (hasMuseDashboard) items.push({ id: 'open-muse', label: t('orbits.row.openMuseDashboard'), icon: <SquarePen size={13} />, run: () => { setRowMenu(null); openMuse() } })
      items.push({ id: 'muse-settings', label: t('muse.settings'), icon: <Settings size={13} />, run: () => { setRowMenu(null); s.openSettings('agents/ag-special/muse') } })
    }
    if (m.kind === 'agent' && m.slug !== 'muse') {
      // 「新会话(先总结记忆)」= rotate 端点:归档旧私聊 + 建新,后台采记忆(§5.3)。云端 Agent 没有私聊,不给。
      if (!cloudAgent(m.slug)) items.push({ id: 'new-session-memory', label: t('orbits.row.newSessionMemory'), icon: <MessageSquarePlus size={13} />, run: () => { const slug = m.slug; setRowMenu(null); rotateSolo('agent', slug) } })
      items.push({ id: 'edit-agent', label: t('orbits.row.editAgent'), icon: <Pencil size={13} />, run: () => { setRowMenu(null); openAgentProfile(m.slug) } })
      // 默认 Agent 引擎拒删(同名册的禁用口径)
      if (m.slug !== 'xyra' && m.slug !== s.defaultAgentSlug && !cloudAgent(m.slug)) {
        items.push({ id: 'agent-delete', act: 'agent-delete', danger: true, label: t('orbits.row.deleteAgent'), icon: <Trash2 size={13} />, run: () => { const def = agents.find((a) => a.slug === m.slug) || null; setRowMenu(null); setAgentRemoving(def) } })
      }
    }
    if (m.kind === 'gone') {
      // 墓碑行只靠活动会话撑着:归档掉它们这行就没了,归档区里照样找得到(删 Agent 时引擎已经这么做,这里给删得早的、别的设备上删的收尾)
      items.push({
        id: 'archive-gone', label: t('orbits.gone.archive'), icon: <Archive size={13} />,
        run: () => {
          setRowMenu(null)
          const ident = m.entryKey.replace(/^row:gone:/, '')
          const ids = s.sessions.filter((x) => {
            const c = s.configBySession[x.id] || x.agent_config
            return (c?.soloAgentSlug ? `agent:${c.soloAgentSlug}` : c?.soloEngineId ? `engine:${c.soloEngineId}` : c?.teamSlug ? `team:${c.teamSlug}` : '') === ident
          }).map((x) => x.id)
          void (async () => { for (const id of ids) await s.archiveSession(id, true) })()
        },
      })
    }
    if (m.kind === 'engine') {
      items.push({ id: 'new-session', label: t('orbits.row.newSession'), icon: <MessageSquarePlus size={13} />, run: () => { const id = m.slug; setRowMenu(null); rotateSolo('engine', id) } })
    }
    if (m.kind === 'team') {
      items.push({ id: 'edit-team', label: t('orbits.row.editTeam'), icon: <Pencil size={13} />, run: () => { const tm = teams.find((x) => x.slug === m.slug) || null; setRowMenu(null); setTeamEditor({ team: tm }) } })
      items.push({
        id: 'delete-team', danger: true, label: t('orbits.row.deleteTeam'), icon: <UsersRound size={13} />,
        run: () => {
          const slug = m.slug; setRowMenu(null)
          // 引擎侧 fs.rm 整个 teams/<slug>/(含 Library/ 里的用户内容),不可逆 —— 与 SidebarPane 删工作区同款先确认。
          const tm = teams.find((x) => x.slug === slug)
          if (!window.confirm(t('orbits.team.confirmDelete', { name: tm?.name || slug }))) return
          void api.deleteTeam(homeTarget(), slug)
            .then((r) => { if (!r || r.ok !== true) throw new Error('delete failed') })
            .then(() => Promise.all([s.refreshTeams(), s.refreshSessions(s.cfg)]))
            .then(() => {
              // 当前正开着这个团队的会话 → 它已被归档,换到新对话,别让人继续往已删的 cwd 里发消息
              if (s.activeId && s.configBySession[s.activeId]?.teamSlug === slug) openNewChat()
              s.toast(t('orbits.team.deleted'))
            })
            .catch((e: any) => s.toast(/409|run_active/.test(String(e?.message || '')) ? t('orbits.team.deleteBusy') : (e?.message || String(e)), true))
        },
      })
    }
    return items
  }
  useBusinessMenu(plusMenu, plusMenu && { title: t('orbits.plus.tip'), sections: [{ items: plusMenuItems() }] }, () => setPlusMenu(null))
  useBusinessMenu(rowMenu, rowMenu && {
    sections: businessSections(rowMenuItems(rowMenu), ['direct', 'new-session', 'new-session-memory', 'open-muse'], ['agent-details', 'edit-agent', 'edit-team', 'muse-settings']),
  }, () => setRowMenu(null))

  const FILTERS = ['all', 'agent', 'team', 'project'] as const
  const filterAt = FILTERS.indexOf(filter)
  /** 筛选胶囊滑块往哪边拉(写进 data-dir,后沿晚出发;见 sidebar2.css .t2s-vaultseg-thumb)。 */
  const filterDir = useSegDir(filterAt)
  const filterThumb = useRef<HTMLDivElement>(null)
  useSegFlow(filterAt, filterThumb) // 动效主题是水滴时滑块流过去
  const pickFilter = (kind: typeof filter): void => { setFilter(kind); localStorage.setItem('forsion_orbits_filter', kind) }
  const newSession = (): void => { s.setSessionMode('work'); openNewChat() }
  const primaryCreate = {
    all: { id: 'new-chat', label: t('orbits.row.newSession'), run: newSession },
    agent: { id: 'new-agent', label: t('orbits.create.agent'), run: createAgent },
    team: { id: 'new-team', label: t('orbits.create.team'), run: createTeam },
    project: { id: 'new-project', label: t('orbits.create.project'), run: createProject },
  }[filter]

  // Desktop entry rows (new + Agents / Automation / Creations) live inside the list's scroller (12-13): they scroll away
  // with the sessions while the filter chips above stay pinned. The selected category drives the primary action; + keeps all shortcuts.
  const entryHead = phone ? null : <div className="t2o-head">
        <div className="t2s-special-group">
          <div className="t2s-special-row">
            {/* 尺寸由 `.t2o .t2s-special-ic > svg` 的 --t2s-icon 接管,故不传 size(传了也无效)。
                data-act follows the action; all keeps the existing check:newtab anchor. */}
            <SpecialRow icon={<SquarePen />} title={primaryCreate.label} active={false} act={primaryCreate.id} onClick={primaryCreate.run} />
            <button
              type="button"
              className="t2o-plus"
              aria-label={t('orbits.plus.tip')}
              title={t('orbits.plus.tip')}
              onClick={(e) => { e.stopPropagation(); setRowMenu(null); setPlusMenu(anchorOf(e)) }}
            ><Plus size={14} /></button>
          </div>
          <div className="t2s-special-row">
            <SpecialRow icon={<Users />} title={t('agentProfile.space')} active={false} act="agents" onClick={openAgentsSpace} />
          </div>
          {/* 自动化 / 造物并入 Tangu(12-12):四个胶囊档都显示,行里没有「＋」。自动化下钻,入口行上不需要选中态;
              造物在主区开卡片墙标签、左栏不动,所以它在前台时这一行选中(会话行同时取消选中)。 */}
          {automationRow && <div className="t2s-special-row">
            <SpecialRow icon={<Workflow />} title={t('space.automation')} active={false} act="automation" onClick={openAutomationPage} />
          </div>}
          {creationsRow && <div className="t2s-special-row">
            <SpecialRow icon={<Blocks />} title={t('space.artificial')} active={creationsFront} act="artificial" onClick={openCreationsPage} />
          </div>}
        </div>
      </div>

  return (
    <div className="t2o">
      {activeSpaceId === 'tangu' && sideFilter !== 'cloud' && <PersonaMigration />}
      {/* 手机的整屏列表:新建在悬浮主按钮上(见文末),这里只留分类胶囊。 */}
      {phone && <ListChips label={t('orbits.filter.label')} items={FILTERS.map((id) => ({ id, label: t(`orbits.filter.${id}`) }))} value={filter} onChange={pickFilter} />}
      {/* 格数 / 当前格走 --seg-n / --seg-i(同 ⌘P 四格),滑块按左右两条边定位 —— 别在滑块上写 transform / width。 */}
      {!phone && <div className="t2o-filters t2s-vaultseg" role="tablist" aria-label={t('orbits.filter.label')}
        style={{ '--seg-n': FILTERS.length, '--seg-i': filterAt } as React.CSSProperties}>
        <div ref={filterThumb} className="t2s-vaultseg-thumb" data-dir={filterDir} />
        {FILTERS.map((kind) => <button key={kind} role="tab" type="button"
          data-filter={kind} aria-selected={filter === kind} className={filter === kind ? 'on' : undefined}
          onClick={() => pickFilter(kind)}>{t(`orbits.filter.${kind}`)}</button>)}
      </div>}
      {/* 项目轨道 + 上面的轨道行:整段复用 SidebarPane(折叠持久化 / 多选 / 右键菜单全白拿;activity 排序下组拖拽禁用)。 */}
      <OrbitProjects phone={phone} scope={scope}>
        <SidebarPane
          collapsed={false}
          // 手机:「项目」之外的三档都是一条按时间排的两行列表;「项目」照旧按项目分组(项目级的操作都在组头上)。
          timeline={phone && filter !== 'project'}
          listHead={entryHead || <>
            {filter !== 'project' && <ListHint id="tangu">{t('orbits.phone.hint')}</ListHint>}
            <div data-timeline={filter === 'project' ? '' : undefined}>
              <SidebarRow as="button" className="t2o-agents-entry" style={{ paddingLeft: undefined }} lead={<Users size={22} color="var(--text-muted)" />} onClick={openPhoneAgentsRoster}>
                <span className="t2s-srow-text">
                  <span className="t2s-srow-title">{t('agentProfile.space')}</span>
                  <span className="t2s-srow-sub">{agentNames.slice(0, 2).join(locale === 'zh' ? '、' : ', ')}</span>
                </span>
              </SidebarRow>
            </div>
          </>}
          onSearch={openSearch}
          orderBy="activity"
          pinnedEntries={pinnedEntries}
          onTogglePinned={togglePinned}
          onActivateEntry={activatePinned}
          extraRows={orbitRows.filter((row) => filter === 'all' || (filter === 'team' ? /^(gone:)?team:/.test(row.key) : filter === 'agent' ? /^(gone:)?(agent|engine):/.test(row.key) : false))}
          sessions={filter === 'all' || filter === 'project' ? sessions : []}
          archivedSessions={archivedSessions}
          // 右键菜单/拖拽/计数仍要拿未经过模式与侧过滤的全集;会话查找统一走全局快速查找(⌘P)。
          allSessions={s.sessions}
          allArchived={s.archivedSessions}
          activeId={selectedSessionId}
          runningIds={runningIds}
          attentionIds={attentionIds}
          unreadIds={s.unread}
          cfg={s.cfg}
          modelId={activeSession?.model_id || s.cfg.modelId || s.modelsResp?.defaultModelId || ''}
          activeSession={activeSession}
          onSelect={(id, o) => openSession(id, o)}
          // 「新对话」行由 entryHead(.t2o-head,经 listHead 进滚动区)自己画(要挂「+」菜单),这里关掉免得画两份。
          showSpecial={false}
          onNewChat={() => openNewChat()}
          rowIcon={teamIcon}
          onOpenWorkspace={(wsKey) => openSpecial('workspace', wsKey)}
          workspaces={filter === 'all' || filter === 'project' ? workspaces : []}
          onNewInWorkspace={(ws) => void s.createInWorkspace(ws, { here: true })}
          onAddWorkspace={() => void s.addLocalWorkspace()}
          onRenameWorkspace={(ws, name) => void s.renameWorkspace(ws, name)}
          onRemoveWorkspace={(ws, o) => void s.removeWorkspace(ws, o)}
          onShowWorkspaceDetails={(ws) => { if (ws.path) showDetails({ kind: 'project', path: ws.path }) }}
          onRename={(id, title) => void s.renameSession(id, title)}
          onArchive={(id, a) => void s.archiveSession(id, a)}
          onDelete={(id) => void s.deleteSession(id)}
          onOpenSettings={() => s.openSettings()}
          onToast={s.toast}
          onAuthChange={() => { setTimeout(() => void s.connect(s.cfg), 1500) }}
          activeWorkspaceKey={s.activeWorkspaceKey}
          onEnterWorkspace={(key) => s.setActiveWorkspaceKey(key)}
          sessionWorkspaceKeyOf={(session) => inOrbit(session) ? null : sessionWorkspaceKey(session, workspaces)}
          deviceSections={runLocationsAvailable() && (filter === 'all' || filter === 'project') ? <DeviceSessionSections activeId={selectedSessionId} runningIds={runningIds} unreadIds={s.unread} rowBadge={(x) => attentionBadge(attentionIds, x.id)} /> : undefined}
        />
      </OrbitProjects>

      {phone && <ListFab label={primaryCreate.label} icon={<SquarePen />} onClick={primaryCreate.run} onMenu={(at) => { setRowMenu(null); setPlusMenu(at) }} />}


      {agentRemoving && (
        // 删掉的正是当前私聊的 Agent → 换到新对话,别让人继续往已删的 Agent 发消息(同删团队)
        <AgentUninstallDialog slug={agentRemoving.slug} name={agentName(agentRemoving)} onClose={() => setAgentRemoving(null)}
          onDone={() => { if (s.activeId && s.configBySession[s.activeId]?.soloAgentSlug === agentRemoving.slug) openNewChat() }} />
      )}
      {teamEditor && (
        <TeamEditor
          agents={s.agentDefs.filter(a => a.createdBy !== 'system' && !a.disabled && a.slug !== 'muse' &&
            (!hidden.has(a.slug) || teamEditor.team?.members.some(member => member.slug === a.slug)))}
          team={teamEditor.team}
          onClose={() => setTeamEditor(null)}
          onSaved={(saved) => { const isNew = !teamEditor.team; setTeamEditor(null); if (isNew) openTeam(saved.slug) }}
        />
      )}
    </div>
  )
}
