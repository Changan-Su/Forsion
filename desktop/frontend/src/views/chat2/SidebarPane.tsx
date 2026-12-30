import { localSessionActions } from './localSessionMenu'
import { sessionActions, sessionSections } from './sessionMenu'
import { businessSections, keepNativeMenu, menuKey, useBusinessMenu } from '../../components/CtxMenuButtons'
/**
 * 侧栏(编辑式新视觉,全量重写——非换肤)。完整复刻旧 Sidebar 的行为:
 * 按工作区分组(Cloud / Tangu 默认 常驻 + 本地)、组拖拽排序、折叠持久化、
 * 内联重命名、右键/省略号菜单(归档/删除/微信设为连接)、工作区菜单(改名/移除)、
 * 微信组连接状态、归档区、每区会话上限 + View More。底部常驻个人中心卡片 + 设置(品牌在全局顶栏)。
 * 样式全在 sidebar2.css(t2s- 前缀,token 驱动);右键菜单复用 base.css 的 .ctx-menu。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, Plus, MoreHorizontal, Pencil, Archive, ArchiveRestore, Trash2, ChevronRight, Folder, FolderOpen, Cloud, FolderPlus, SquarePen, Smartphone, Send, MessagesSquare, MessageSquare, Bot, GitBranch, Pin, PinOff, Info, CircleAlert, PanelTop } from 'lucide-react'
import { SessionIcon, SessionIconPicker } from '../../components/SessionIcon'
import { folderPadLeft, rowPadLeft } from '@amadeus/lib/treeIndent'
import { SidebarRow } from '../../components/SidebarRow'
import { dragGrab, landWhenMoved, moveTo, releasePoint, startOpenDrag, nativeSheetPresenter, presentNativePrompt, useNativeChromeSpaces, useSegDir, useSegFlow, type LandPoint, type SheetMenuItem } from '@lcl/engine'
import { ProjectIcon } from '../../components/ProjectIcon'
import { RemoveDialog } from '../../components/RemoveDialog'
import { isProjectWorkspace } from '../../stores/projectSettings'
import { sessionWorkspaceKey, type ChannelKind, type SessionRecord, type TanguDesktopConfig, type WorkspaceDescriptor } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { AnimatedCollapse } from '../../components/AnimatedUI'
import { registerMessages, useI18n } from '../../i18n'
import { useItemSelect, useSelectionFollowsActive } from '../itemSelect'
import { tipProps, tipT } from '../../hoverTip'
import { setChannelConnectedSession } from '../../services/backendService'
import { useChannels } from '../../stores/channelsStore'
import { setChatRefDrag } from '../../components/chatDragRef'
import { isOrbitPinned, orderOrbitEntries, type OrbitPinTimes } from './orbitPins'
import { displaySessionTitle, workspaceGroupLabel } from '../../sessionTitle'
import '../../styles/sidebar2.css'
import { AttentionDot, StatusMark } from './AttentionDot'
import { ProjectRelinkDialog, onProjectRelinked, swapKey, useMissingProjects } from './ProjectRelink'
import { SessionBgMark } from './BackgroundProcs'
import { EXPAND_STEPS, WS_EXPAND_EVENT, expandStepOf, expandedExtra, setExpandStep, setExpandedExtra } from './wsExpand'
import { mergeStatus, nestSessions, sessionAncestors, sessionDescendants, sessionRow, rowStatus, type RowStatus, type TreeNode } from './sessionTree'
import { homeTarget } from '../../services/engine/targets'
import { confirmDeleteSessions } from './sessionDelete'
import { toggleArchived, useArchivedFloatOpen } from './ArchivedView'
import { formatRowTime } from '../../format/time'
import { ListSection, PullHint, SwipeRow, closeOtherSwipes, dayBucket, usePullToSearch, withSections, type SwipeAction } from '../../components/phoneList'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { useApp } from '../../stores/appStore'
import { agentEngineOf } from '../../tangu/agentEngine'
import { engineSessionActions, pluginText } from '../../amadeus/plugins/tanguSeam'

const CHANNEL_ICONS: Partial<Record<ChannelKind, typeof Smartphone>> = { wechat: Smartphone, telegram: Send, qq: MessagesSquare }
/** 插件通道没有专属图标,统一用 Bot。 */
const channelIcon = (kind: ChannelKind): typeof Smartphone => CHANNEL_ICONS[kind] ?? Bot

registerMessages({
  'sidebar.openInNewTab': { zh: '在新标签页打开', en: 'Open in new tab' },
  'sidebar.archiveN': { zh: '归档 {n} 项', en: 'Archive {n}' },
  'sidebar.unarchiveN': { zh: '取消归档 {n} 项', en: 'Unarchive {n}' },
  'sidebar.deleteN': { zh: '删除 {n} 项', en: 'Delete {n}' },
  'sidebar.deleteConfirmN': { zh: '删除选中的 {n} 个会话？不可撤销。', en: 'Delete {n} selected chats? This cannot be undone.' },
  // Chat / Work 是产品词,中英同形;侧栏胶囊是唯一可见切换入口。
  'sidebar.mode.chat': { zh: 'Chat', en: 'Chat' },
  'sidebar.mode.work': { zh: 'Work', en: 'Work' },
  'sidebar.mode.tip': { zh: 'Chat：轻聊天，只列聊天会话；Work：完整工具面，列出全部项目', en: 'Chat: light conversations, chat sessions only. Work: full toolset, all projects' },
  'sidebar.pin': { zh: '置顶', en: 'Pin to top' },
  'sidebar.unpin': { zh: '取消置顶', en: 'Unpin' },
  'sidebar.ws.details': { zh: '查看详情', en: 'View details' },
  'sidebar.ws.removeTitle': { zh: '移除项目「{name}」？', en: 'Remove project "{name}"?' },
  'sidebar.ws.removeMsg': { zh: '会从侧栏移除它，并删除其中的 {count} 个会话，不可撤销。磁盘上的项目文件夹不会删除。', en: 'It is removed from the sidebar and its {count} session(s) are deleted. This cannot be undone. The project folder on disk is not deleted.' },
  'sidebar.ws.removeFiles': { zh: '同时删除相关文件：项目里的 .tangu 文件夹（Tangu 的指令、技能、计划），移到废纸篓', en: "Also delete related files: the project's .tangu folder (Tangu instructions, skills and plans), moved to the Trash" },
  'sidebar.ws.removeAction': { zh: '移除', en: 'Remove' },
  'sidebar.kids': { zh: '{n} 个子会话 · 点一下收起或展开', en: '{n} child sessions · click to collapse or expand' },
  'sidebar.branchSource': { zh: '来源：{path}', en: 'From: {path}' },
  'sidebar.branchMissing': { zh: '来源不可用', en: 'Source unavailable' },
  'sidebar.branchCycle': { zh: '来源关系存在循环', en: 'Cyclic source relationship' },
  'sidebar.branchBack': { zh: '全部会话', en: 'All sessions' },
  'sidebar.branchOpen': { zh: '查看此分支', en: 'View this branch' },
  'sidebar.showLess': { zh: '收起', en: 'Show less' },
  'sidebar.ws.openMain': { zh: '在主区打开', en: 'Open in main area' },
  'sidebar.ws.expandStep': { zh: '每次展开 {n} 条', en: 'Show {n} more per click' },
  'sidebar.projects': { zh: '项目', en: 'Projects' },
})

const branchIcon = <GitBranch className="t2s-lead-icon t2s-dim" />
const messageIcon = <MessageSquare className="t2s-lead-icon t2s-dim" />
const moreIcon = <MoreHorizontal size={14} />
const BackgroundMark = React.memo(SessionBgMark)

const COLLAPSE_KEY = 'forsion_tangu_collapsed_projects'
/** 收起了子会话的主会话 id(缺省全展开)。 */
const KIDS_COLLAPSE_KEY = 'forsion_tangu_collapsed_parents'
function loadKidsCollapsed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KIDS_COLLAPSE_KEY) || '[]')) } catch { return new Set() }
}
const WS_ORDER_KEY = 'forsion_tangu_workspace_order'

function loadCollapsed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')) } catch { return new Set() }
}
function saveCollapsed(s: Set<string>): void {
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...s])) } catch { /* ignore */ }
}
function loadWsOrder(): string[] {
  try { const v = JSON.parse(localStorage.getItem(WS_ORDER_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] }
}
function saveWsOrder(o: string[]): void {
  try { localStorage.setItem(WS_ORDER_KEY, JSON.stringify(o)) } catch { /* ignore */ }
}

export interface SidebarPaneProps {
  collapsed: boolean
  sessions: SessionRecord[]
  archivedSessions: SessionRecord[]
  activeId: string | null
  runningIds: Set<string>
  unreadIds: Set<string>
  /** P1-K3:会话 → 等你处理的审批 / 询问数(attentionStore.useSessionAttention)。优先级 等你处理 > 运行中 > 未读;缺省不画。 */
  attentionIds?: Map<string, { n: number; localOnly: boolean }>
  /** opts.newTab = ⌘/Ctrl 单击:把会话开进新标签页而不是就地。 */
  onSelect: (id: string, opts?: { newTab?: boolean }) => void
  cfg: TanguDesktopConfig
  modelId: string
  activeSession: SessionRecord | null
  workspaces: WorkspaceDescriptor[]
  onNewInWorkspace: (ws: WorkspaceDescriptor) => void
  onAddWorkspace: () => void
  onRenameWorkspace: (ws: WorkspaceDescriptor, name: string) => void
  onRemoveWorkspace: (ws: WorkspaceDescriptor, opts?: { deleteFiles?: boolean }) => void
  /** 组头菜单「查看详情」:右栏临时显示这个项目(不切会话)。只对本地 Project 出现。 */
  onShowWorkspaceDetails?: (ws: WorkspaceDescriptor) => void
  onRename: (id: string, title: string) => void
  onArchive: (id: string, archived: boolean) => void
  onDelete: (id: string) => void
  onOpenSettings: () => void
  onToast?: (text: string, error?: boolean) => void
  onAuthChange?: () => void
  showSpecial?: boolean
  onNewChat: () => void
  onOpenWorkspace: (wsKey: string) => void
  /** 共享「进入的工作区」key(与文件面板联动展开;不收其余)。 */
  activeWorkspaceKey?: string | null
  onEnterWorkspace?: (key: string) => void
  /** 某些会话是独立一级轨道,没有项目分组。返回 null = 选中时不联动任何项目;
   *  缺省仍按 sessionWorkspaceKey 处理,普通 SessionsView 行为不变。 */
  sessionWorkspaceKeyOf?: (session: SessionRecord) => string | null
  /** Chat/Work 模式胶囊(新对话行右侧);两者都给才渲染。 */
  mode?: 'chat' | 'work' | null
  onModeChange?: (m: 'chat' | 'work') => void
  /** 平铺:不画组头、不折叠、不限条数(Chat 模式只有一个无根组,组头是废话)。 */
  flat?: boolean
  /** 右键菜单、拖拽引用和工作区计数用的全集(sessions 可能被模式过滤过);缺省 = sessions / archivedSessions。 */
  allSessions?: SessionRecord[]
  allArchived?: SessionRecord[]
  /** 会话行前导图标的替身(返回非 null 才接管,否则照旧 MessageSquare)。OrbitsView 用它把「团队模式」
   *  的项目会话换成 Users 图标 —— 行高与排版一个像素都不动(方案 §3.5)。
   *  ⚠️ 返回的图标必须自带 `className="t2s-lead-icon t2s-dim"`:槽靠 `.t2s-lead-icon{width:1em}` 收住
   *  lucide 默认的 24px,漏了就把 26.8px 的二级行撑高。 */
  rowIcon?: (s: SessionRecord) => React.ReactNode
  /** 一级列表的排序:manual(缺省)= wsOrder 拖拽序;activity = 按最近活动(组内会话 updated_at 最大值)降序,
   *  与 extraRows 合成**一个**列表,组拖拽禁用(顺序是派生的)。轨道档用。 */
  orderBy?: 'manual' | 'activity'
  /** 额外的一级行(轨道档的私聊 / 引擎 / 团队行):at = 该行的最近活动时间戳(ms;0 = 从未),只在 orderBy='activity' 下参与混排。 */
  extraRows?: Array<{ key: string; at: number; node: React.ReactNode }>
  /** 轨道档一级条目的 Pin 时间。key 是 `ws:${workspaceKey}` / `row:${extraRow.key}`。 */
  pinnedEntries?: Readonly<OrbitPinTimes>
  onTogglePinned?: (entryKey: string) => void
  /** 用户显式进入一级条目时更新 Pin 区内的最近激活顺序;不写会话 updated_at。 */
  onActivateEntry?: (entryKey: string) => void
  /** P1-K7a:「我的电脑」分组(DeviceSessionSections)。排在本端条目之后、归档区之前;两种排序、平铺都渲染。 */
  deviceSections?: React.ReactNode
  /** 手机的整屏列表(布局「二」,样式见 components/phoneList.css):不分组,会话与 extraRows 合成**一条**按最近活动排的
   *  两行列表(标题 + 项目名 · 摘要),带日期分段,置顶的在最前;会话行左滑露出操作。置顶沿用 pinnedEntries,
   *  会话的 key 是 `ses:${id}`。只由两级导航的列表层传(lcl useListFirst);桌面 / 网页不走这条。 */
  timeline?: boolean
  /** 列表顶上的内容,在时间分段或项目分组之前,跟着列表滚。 */
  listHead?: React.ReactNode
  /** timeline 下「下拉搜索」要做的事(与顶栏搜索钮同一个动作);不给就没有下拉。 */
  onSearch?: () => void
}

/** 会话最近活动时间(ms):updated_at 随每条助手消息落库刷新(引擎 sqlStateStore.finalizeAssistantMessage),解析不了 = 0。 */
export function sessionActivityAt(updatedAt: string | null | undefined): number {
  const raw = String(updatedAt || '').trim()
  if (!raw) return 0
  const n = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T'))
  return Number.isFinite(n) ? n : 0
}

/** ids = 本次菜单的作用集合(右键落在多选里 → 整批;否则就它自己);archived 取被右键那条的状态。 */
interface MenuState { id: string; ids: string[]; x: number; y: number; archived: boolean }

/** 顶部入口行(新对话 / 记忆 / 后台智能体):图标 + 名 + 可选展开箭头。 */
export const SpecialRow: React.FC<{
  icon: React.ReactNode; title: string; active: boolean; onClick: () => void; onExpand?: () => void; act?: string
}> = ({ icon, title, active, onClick, onExpand, act }) => (
  <button type="button" className={`t2s-special${active ? ' active' : ''}`} data-act={act} onClick={onClick}>
    <span className="t2s-special-ic">{icon}</span>
    <span className="t2s-special-title">{title}</span>
    {onExpand && (
      <span className="t2s-special-go" onClick={(e) => { e.stopPropagation(); onExpand() }}><ChevronRight size={14} /></span>
    )}
  </button>
)

interface RowActions {
  select(s: SessionRecord, e: React.MouseEvent): void
  openMenu(e: React.MouseEvent, s: SessionRecord): void
  drag(s: SessionRecord, e: React.DragEvent<HTMLDivElement>): void
  toggleKids(id: string): void
  setPhoneBranch(id: string): void
}

const SessionListRow = React.memo(function SessionListRow({
  s, actions, depth, className, icon, kids, kidsHidden, kidsTitle, status, attention, time, label, source, timeline, project, editor,
}: {
  s: SessionRecord
  actions: React.RefObject<RowActions>
  depth: number
  className?: string
  icon: React.ReactNode
  kids: number
  kidsHidden: boolean
  kidsTitle?: string
  status: RowStatus
  attention?: { n: number; localOnly: boolean }
  time: string
  label: string
  source?: string
  timeline?: boolean
  project?: string
  editor: React.ReactElement | false
}) {
  const toggleBranch = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (timeline && depth >= 2) actions.current.setPhoneBranch(s.id)
    else actions.current.toggleKids(s.id)
  }
  const pad = rowPadLeft(Math.max(0, depth - 1))
  return (
    <SidebarRow
      as="button" className={className} selId={s.id}
      title={s.summary || s.title || undefined}
      depth={depth} style={{ ['--kid-pad' as string]: `${pad}px` }}
      lead={<>
        <SessionIcon emoji={s.emoji} fallback={icon} />
        {kids > 0 && (
          <span className={`t2s-chev t2s-lead-chev${kidsHidden ? '' : ' open'}`} onClick={toggleBranch}><ChevronRight size={12} /></span>
        )}
      </>}
      trailing={<>
        {kids > 0 && (
          <span className="t2s-kids" title={kidsTitle} onClick={toggleBranch}>
            <MessagesSquare />{kids}
          </span>
        )}
        <BackgroundMark sessionId={s.id} />
        {attention && status === 'wait' && !kidsHidden ? <AttentionDot n={attention.n} localOnly={attention.localOnly} /> : status && <StatusMark status={status} />}
        <span className="t2s-srow-time">{time}</span>
        <span className="t2s-srow-menu" onClick={(e) => actions.current.openMenu(e, s)}>{moreIcon}</span>
      </>}
      onClick={(e) => actions.current.select(s, e)}
      onKeyDown={menuKey} onContextMenu={(e) => actions.current.openMenu(e, s)}
      draggable={!timeline && !editor}
      onDragStart={(e) => actions.current.drag(s, e)}
    >
      {editor || (timeline || source !== undefined ? (
        <span className="t2s-srow-text">
          <span className="t2s-srow-title">{label}</span>
          {source !== undefined && <span className="t2s-branch-source" title={source}>{source}</span>}
          {timeline && (project || s.summary) && (
            <span className="t2s-srow-sub">{project && <span className="t2s-srow-tag">{project}</span>}{project && s.summary ? ' · ' : ''}{s.summary}</span>
          )}
        </span>
      ) : (
        <span className="t2s-srow-title">{label}</span>
      ))}
    </SidebarRow>
  )
})

export const SidebarPane: React.FC<SidebarPaneProps> = (p) => {
  const { t } = useI18n()
  const rootRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  usePullToSearch(scrollRef, p.timeline ? p.onSearch : undefined)
  const allSessions = p.allSessions ?? p.sessions
  const allArchived = p.allArchived ?? p.archivedSessions
  // 来源可跨项目或指向归档会话。只有需要显示来源或展开父级时才给这两份列表建一次索引。
  const ancestorsOf = useMemo(() => {
    let byId: Map<string, SessionRecord> | undefined
    return (s: SessionRecord) => {
      byId ??= new Map([...allSessions, ...allArchived].map((row) => [row.id, row]))
      return sessionAncestors(s, byId)
    }
  }, [allSessions, allArchived])
  // 会话行的多选(判据与文件树/笔记树同源,见 views/itemSelect)。范围选按 DOM 顺序,作用域 = 整个 aside。
  const sel = useItemSelect(rootRef)
  // 对话里点会话链接 / 后退换了当前会话:点开上一个时留下的单选跟过去(同笔记树,见 itemSelect.useSelectionFollowsActive)。
  useSelectionFollowsActive(sel, p.activeId)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [iconPicker, setIconPicker] = useState<{ id: string; current: string | null; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sessionLimit, setSessionLimit] = useState(() => {
    try { return Math.max(1, Number(localStorage.getItem('tangu_ws_session_limit')) || 5) } catch { return 5 }
  })
  useEffect(() => {
    const onChange = (): void => { try { setSessionLimit(Math.max(1, Number(localStorage.getItem('tangu_ws_session_limit')) || 5)) } catch { /* ignore */ } }
    window.addEventListener('tangu:wslimit', onChange)
    return () => window.removeEventListener('tangu:wslimit', onChange)
  }, [])
  // 「查看更多」分段展开:数存在 wsExpand 的模块级 Map 里(重启收回),这里只负责触发重渲。
  const [, bumpExpand] = useState(0)
  useEffect(() => {
    const onChange = (): void => bumpExpand((x) => x + 1)
    window.addEventListener(WS_EXPAND_EVENT, onChange)
    return () => window.removeEventListener(WS_EXPAND_EVENT, onChange)
  }, [])
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(loadCollapsed)
  const [kidsCollapsed, setKidsCollapsed] = useState<Set<string>>(loadKidsCollapsed)
  const toggleKids = (id: string): void => setKidsCollapsed((cur) => {
    const next = new Set(cur)
    if (!next.delete(id)) next.add(id)
    try { localStorage.setItem(KIDS_COLLAPSE_KEY, JSON.stringify([...next])) } catch { /* ignore */ }
    return next
  })
  const [phoneBranch, setPhoneBranch] = useState<string | null>(null)
  // A pinned phone child stays in the pinned section, with its real source path.
  const visibleTree = useMemo(() => p.timeline ? nestSessions(p.sessions,
    new Set(p.sessions.filter((s) => isOrbitPinned(p.pinnedEntries || {}, `ses:${s.id}`)).map((s) => s.id))) : [], [p.sessions, p.timeline, p.pinnedEntries])
  const treeById = useMemo(() => {
    const out = new Map<string, TreeNode<SessionRecord>>()
    const pending = [...visibleTree]
    while (pending.length) { const n = pending.pop()!; out.set(n.s.id, n); pending.push(...n.kids) }
    return out
  }, [visibleTree])
  const phoneRoot = phoneBranch ? treeById.get(phoneBranch) : undefined
  const [wsOrder, setWsOrder] = useState<string[]>(loadWsOrder)
  // 文件夹不在原处的本地项目(借鉴 magpie 9):只标记,菜单第一项「重新指向文件夹…」
  const missingProjects = useMissingProjects(p.workspaces.filter((w) => w.kind === 'local' && !w.system).map((w) => w.key).sort().join('\n'))
  const isMissing = (ws: WorkspaceDescriptor): boolean => ws.kind === 'local' && !ws.system && missingProjects.has(ws.key)
  const [relinking, setRelinking] = useState<{ ws: WorkspaceDescriptor; sessionId: string } | null>(null)
  useEffect(() => onProjectRelinked((from, to) => {
    setWsOrder((o) => { const next = swapKey(o, from, to); saveWsOrder(next); return next })
    setCollapsedGroups((c) => { if (!c.has(from)) return c; const next = new Set(swapKey([...c], from, to)); saveCollapsed(next); return next })
  }), [])
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  /** 拖起组头时指针在组头里的位置:松手处 = 拖影左上角,落位(LCL land)从那里滑进新位置。 */
  const dragGrabRef = useRef<LandPoint | null>(null)
  const renameRef = useRef<HTMLInputElement>(null)
  const didMountActiveWorkspace = useRef(false)
  const [wsMenu, setWsMenu] = useState<{ ws: WorkspaceDescriptor; x: number; y: number } | null>(null)
  const [wsRemoving, setWsRemoving] = useState<WorkspaceDescriptor | null>(null)
  const [wsRenaming, setWsRenaming] = useState<string | null>(null)
  const [wsDraft, setWsDraft] = useState('')
  const wsRenameRef = useRef<HTMLInputElement>(null)
  // 通道连接状态(channelsStore 15s 轮询):kind → 是否有运行中的账号(组头状态点)。
  const channelStatuses = useChannels((s) => s.channels)
  const channelRunning = useMemo(() => {
    const m = new Map<ChannelKind, boolean>()
    for (const c of channelStatuses) m.set(c.kind, c.runtime.some((r) => r.running))
    return m
  }, [channelStatuses])

  const workspaceOf = useMemo(() => {
    // 与 sessionWorkspaceKey 的 find 顺序一致，别名也能先于同名项目命中。
    const keys = new Map<string, string>()
    for (const ws of p.workspaces) {
      for (const key of [ws.key, ...(ws.sessionKeys ?? [])]) if (!keys.has(key)) keys.set(key, ws.key)
    }
    return (s: SessionRecord) => {
      const key = sessionWorkspaceKey(s)
      return keys.get(key) ?? key
    }
  }, [p.workspaces])
  const grouped = useMemo(() => {
    const byKey = new Map<string, SessionRecord[]>()
    for (const s of p.sessions) {
      const key = workspaceOf(s)
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key)!.push(s)
    }
    // 项目顺序和选中项会变，同一组记录的父子关系不变。手机时间线另有置顶规则。
    return new Map([...byKey].map(([key, items]) => [key, {
      items,
      nodes: p.timeline ? undefined : nestSessions(items),
      at: !p.timeline && p.orderBy === 'activity' ? items.reduce((m, s) => Math.max(m, sessionActivityAt(s.updated_at)), 0) : 0,
    }]))
  }, [workspaceOf, p.sessions, p.timeline, p.orderBy])

  const orderedWorkspaces = useMemo(() => {
    const byKey = new Map(p.workspaces.map((w) => [w.key, w] as const))
    const out: WorkspaceDescriptor[] = []
    for (const k of wsOrder) { const w = byKey.get(k); if (w) { out.push(w); byKey.delete(k) } }
    const rest = [...byKey.values()].sort((a, b) => (a.kind === 'channel' ? -1 : 0) - (b.kind === 'channel' ? -1 : 0))
    return [...out, ...rest]
  }, [p.workspaces, wsOrder])
  const dragIdx = dragKey ? orderedWorkspaces.findIndex((w) => w.key === dragKey) : -1

  /** 一级条目 = 工作区组 ∪ 额外行。manual = 组按 wsOrder;activity = 两者按最近活动降序合成一个列表
   *  (稳定排序:同一时间戳时额外行按给定序在前、组按手排序在后;从未活动的沉底)。 */
  type Entry = { key: string; at: number; ws?: WorkspaceDescriptor; node?: React.ReactNode; session?: SessionRecord }
  const entries = useMemo<Entry[]>(() => {
    // 手机时间线:没有组这一层,每条会话自己是一个条目,与额外行一起排。
    if (p.timeline) {
      return orderOrbitEntries<Entry>([
        ...(p.extraRows || []).map((r) => ({ key: `row:${r.key}`, at: r.at, node: r.node })),
        ...(phoneRoot ? [phoneRoot] : visibleTree).map(({ s }) => ({ key: `ses:${s.id}`, at: sessionActivityAt(s.updated_at), session: s })),
      ], p.pinnedEntries || {})
    }
    const wsEntries: Entry[] = orderedWorkspaces.map((ws) => ({
      key: `ws:${ws.key}`, ws,
      at: grouped.get(ws.key)?.at ?? 0,
    }))
    if (p.orderBy !== 'activity') return wsEntries
    const extra: Entry[] = (p.extraRows || []).map((r) => ({ key: `row:${r.key}`, at: r.at, node: r.node }))
    return orderOrbitEntries([...extra, ...wsEntries], p.pinnedEntries || {})
  }, [orderedWorkspaces, grouped, p.orderBy, p.extraRows, p.pinnedEntries, p.timeline, visibleTree, phoneRoot])
  const manualOrder = p.orderBy !== 'activity'

  /** 落到 targetKey 上 = 顶掉它的位置,其余顺次让位。语义与 ribbon 共用 lcl 的 moveTo(已单测),
   *  别再手写「插到目标之前」那套:下移一格会算成空操作,且永远排不到最末 = 用户报的「线显示了但松手没动」。 */
  const dropWorkspace = (targetKey: string, at?: { clientX: number; clientY: number }): void => {
    const from = dragKey
    const grab = dragGrabRef.current
    dragGrabRef.current = null
    setDragKey(null)
    setDragOverKey(null)
    if (!from || from === targetKey) return
    const keys = orderedWorkspaces.map((w) => w.key)
    const ti = keys.indexOf(targetKey)
    if (ti < 0 || !keys.includes(from)) return
    const next = moveTo(keys, from, ti)
    // 松手落位:组头从松手处滑进新位置,展开着的那块会话跟着同一段位移走(邻居不让位,DESIGN §3 动效)。
    // 在 setState 之前布置:此刻量到的还是旧位置,等提交后组头换了前一个兄弟才落。
    if (grab && at) {
      const sel = `.t2s-group[data-workspace-key="${CSS.escape(from)}"]`
      landWhenMoved(() => rootRef.current?.querySelector<HTMLElement>(sel), releasePoint(at, grab), {
        timeout: 400,
        with: (el) => {
          const n = el.nextElementSibling as HTMLElement | null
          return n && n.querySelector(':scope > * > .t2s-group-sessions') ? [n] : [] // AnimatedCollapse 外层 > 里层 > 会话列表
        },
      })
    }
    setWsOrder(next)
    saveWsOrder(next)
  }

  const toggleGroup = (key: string): void => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      saveCollapsed(next)
      return next
    })
  }
  /** 展开某工作区。**只展开自己,不动别人** —— 原先是手风琴(展开一个收起其余),
   *  用户拍板去掉:多个工作区可以同时开着。enterGroup = 展开 + 同步给文件面板。 */
  const openGroup = (key: string): void => {
    setCollapsedGroups((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      saveCollapsed(next)
      return next
    })
  }
  const enterGroup = (key: string): void => { p.onEnterWorkspace?.(key); openGroup(key) }
  // activeWorkspaceKey 的显式写入口(setActiveWorkspaceKey / setActiveId)已经原子地维护 openWorkspaceKeys。
  // 首次 mount 不能再按 active key 强开一次:切回 Tangu Space 会把用户离开前主动收起的项目弹开。
  // 挂载后的 key 变化仍要同步(例如另一侧文件面板进入了不同工作区)。
  useEffect(() => {
    if (!didMountActiveWorkspace.current) { didMountActiveWorkspace.current = true; return }
    if (p.activeWorkspaceKey != null) openGroup(p.activeWorkspaceKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.activeWorkspaceKey])

  const active = sessionRow(allSessions, p.activeId)
  const lastTreeActive = useRef(active?.id)
  useEffect(() => {
    const changed = lastTreeActive.current !== active?.id
    lastTreeActive.current = active?.id
    if (!changed || !active?.parent_session_id) return
    const { ancestors } = ancestorsOf(active)
    setKidsCollapsed((prev) => {
      const next = new Set(prev)
      for (const a of ancestors) next.delete(a.id)
      if (next.size === prev.size) return prev
      try { localStorage.setItem(KIDS_COLLAPSE_KEY, JSON.stringify([...next])) } catch { /* ignore */ }
      return next
    })
    const key = workspaceOf(active)
    openGroup(key)
    const group = grouped.get(key)
    const roots = group?.nodes ?? nestSessions(group?.items ?? [])
    const rootIds = new Set([active.id, ...ancestors.map((a) => a.id)])
    const rootIndex = roots.findIndex((n) => rootIds.has(n.s.id))
    if (rootIndex >= sessionLimit + (expandedExtra.get(key) || 0)) setExpandedExtra(key, rootIndex + 1 - sessionLimit)
    if (p.timeline) setPhoneBranch(ancestors.length > 2 ? ancestors.at(-1)!.id : null)
    const timer = window.setTimeout(() => rootRef.current?.querySelector<HTMLElement>(`[data-sel-id="${CSS.escape(active.id)}"]`)?.scrollIntoView({ block: 'nearest' }), 180)
    return () => window.clearTimeout(timer)
  }, [active, ancestorsOf, grouped, workspaceOf, p.timeline, sessionLimit])

  useEffect(() => { if (renaming) renameRef.current?.select() }, [renaming])
  useEffect(() => { if (wsRenaming) wsRenameRef.current?.select() }, [wsRenaming])
  const openMenu = (e: React.MouseEvent, s: SessionRecord) => {
    if (keepNativeMenu(e)) return
    e.preventDefault(); e.stopPropagation(); setWsMenu(null)
    // 右键落在已选中的会话上 → 整批;落在别处 → 改成只选它。
    const ids = sel.batch(s.id)
    if (ids.length === 1) sel.only(s.id)
    setMenu({ id: s.id, ids, x: e.clientX, y: e.clientY, archived: !!s.archived })
  }
  const openWsMenu = (e: React.MouseEvent, ws: WorkspaceDescriptor) => {
    if (keepNativeMenu(e)) return
    e.preventDefault(); e.stopPropagation(); setMenu(null)
    setWsMenu({ ws, x: e.clientX, y: e.clientY })
  }
  const commitRename = () => {
    if (renaming) p.onRename(renaming, draft.trim())
    setRenaming(null)
  }
  /** 重命名入口:Android 原生半屏输入(lcl nativeSheet 可选宿主)→ 与行内输入同一条提交规则(清空 = 把标题交还给 Historian);
   *  宿主缺席 / 呈现失败 → 行内输入(桌面、网页照旧)。 */
  const startRename = (id: string): void => {
    const s = [...allSessions, ...allArchived].find((x) => x.id === id)
    const inline = (): void => { setDraft(s?.title || ''); setRenaming(id) }
    if (!nativeSheetPresenter()) { inline(); return }
    void presentNativePrompt({ title: t('sidebar.rename'), initial: s?.title || '', confirm: t('common.confirm'), cancel: t('common.cancel') }).then((out) => {
      if (!out.handled) { inline(); return }
      if (out.value) p.onRename(id, out.value.text.trim())
    })
  }
  const startWsRename = (ws: WorkspaceDescriptor): void => {
    const inline = (): void => { setWsDraft(ws.name); setWsRenaming(ws.key) }
    if (!nativeSheetPresenter()) { inline(); return }
    void presentNativePrompt({ title: t('sidebar.ws.rename'), initial: ws.name, confirm: t('common.confirm'), cancel: t('common.cancel') }).then((out) => {
      if (!out.handled) { inline(); return }
      const next = out.value?.text.trim()
      if (next) p.onRenameWorkspace(ws, next)
    })
  }

  const sessionMenuItems = (m: MenuState): SheetMenuItem[] => {
    const one = m.ids.length === 1
    const s = [...allSessions, ...allArchived].find((x) => x.id === m.id)
    if (!s || !!s.archived !== m.archived) return []
    const allArchivedNow = () => m.ids.every(id => useApp.getState().archivedSessions.some(x => x.id === id))
    const items = sessionActions(t, {
      count: m.ids.length, archived: m.archived,
      openTab: () => p.onSelect(m.id, { newTab: true }),
      icon: () => setIconPicker({ id: m.id, current: s.emoji ?? null, x: m.x, y: m.y }),
      rename: () => startRename(m.id),
      archive: () => { for (const id of m.ids) p.onArchive(id, !m.archived); sel.clear() },
      remove: m.ids.every(id => p.archivedSessions.some(x => x.id === id)) ? () => {
        if (!allArchivedNow() || !confirmDeleteSessions(m.ids.length, displaySessionTitle(s.title, t), t) || !allArchivedNow()) return
        for (const id of m.ids) p.onDelete(id)
        sel.clear()
      } : undefined,
    })
    if (!one) return items
    items.push(...localSessionActions(t, m.id))
    if (s.project_path && !s.projectless && p.workspaces.some(w => isProjectWorkspace(w) && w.key === s.project_path)) {
      items.push({ id: 'open-project', label: t('sidebar.ws.openMain'), icon: <PanelTop size={13} />, run: () => p.onOpenWorkspace(s.project_path!) })
    }
    // 通道会话 → 「设为正在连接」(该通道的入站消息改走此会话)。
    const chWs = s?.project_path ? p.workspaces.find((w) => w.kind === 'channel' && w.key === s.project_path) : null
    if (s && chWs?.channel) {
      const Ic = channelIcon(chWs.channel)
      items.push({
        id: 'channel-connect', label: t('sidebar.channel.setAsConnected'), icon: <Ic size={13} />,
        run: () => {
          setMenu(null)
          void setChannelConnectedSession(homeTarget(), chWs.channel!, m.id)
            .then(() => p.onToast?.(t('sidebar.wechat.setConnectedOk')))
            .catch((e) => p.onToast?.(t('sidebar.wechat.setConnectedFail', { e: e?.message || e }), true))
        },
      })
    }
    // 跑在外部引擎上的对话:跑这个引擎的插件加的项(DSH 融合插件的「在工作台打开」,ctx.registerEngineHarness)
    if (one && s) {
      const slug = s.agent_config?.agentSlug
      const engine = s.agent_config?.engineId || agentEngineOf(useApp.getState().agentDefs?.find((a) => a.slug === slug))
      if (engine) for (const { owner, action } of engineSessionActions(engine)) {
        items.push({
          id: `plugin-${owner}-${action.id}`, label: pluginText(action.label, action.id), icon: <AppWindow size={13} />,
          run: () => {
            setMenu(null)
            try { action.run({ sessionId: s.id, ...(slug ? { agentSlug: slug } : {}) }) } catch (e) { console.error(`[amadeus] plugin "${owner}" session action threw`, e) }
          },
        })
      }
    }
    return items
  }
  const wsMenuItems = (w: NonNullable<typeof wsMenu>): SheetMenuItem[] => {
    const items: SheetMenuItem[] = []
    const carrier = isMissing(w.ws) ? [...allSessions, ...allArchived].find((s) => s.project_path === w.ws.key && !s.projectless) : undefined
    if (carrier) items.push({ id: 'ws-relink', act: 'ws-relink', label: t('relink.action'), icon: <FolderOpen size={13} />, run: () => { const ws = w.ws; setWsMenu(null); setRelinking({ ws, sessionId: carrier.id }) } })
    if (p.onTogglePinned) {
      const key = `ws:${w.ws.key}`
      const pinned = isOrbitPinned(p.pinnedEntries || {}, key)
      items.push({ id: pinned ? 'unpin' : 'pin', label: t(pinned ? 'sidebar.unpin' : 'sidebar.pin'), icon: pinned ? <PinOff size={13} /> : <Pin size={13} />, run: () => { setWsMenu(null); p.onTogglePinned?.(key) } })
    }
    // 详情按 sessionId 取项目上下文:没有一条会话能借的项目(如空的默认工作区)不给这一项,免得点了没反应
    if (p.onShowWorkspaceDetails && isProjectWorkspace(w.ws) && [...allSessions, ...allArchived].some((s) => s.project_path === w.ws.path && !s.projectless)) {
      items.push({ id: 'ws-details', act: 'ws-details', label: t('sidebar.ws.details'), icon: <Info size={13} />, run: () => { const ws = w.ws; setWsMenu(null); p.onShowWorkspaceDetails?.(ws) } })
    }
    if (!p.flat) {
      items.push({ id: 'ws-open-main', act: 'ws-open-main', label: t('sidebar.ws.openMain'), icon: <PanelTop size={13} />, run: () => { const key = w.ws.key; setWsMenu(null); p.onOpenWorkspace(key) } })
      const step = expandStepOf(w.ws.key)
      items.push({
        id: 'ws-step', label: t('sidebar.ws.expandStep', { n: step }), icon: <MoreHorizontal size={13} />,
        children: [{ items: EXPAND_STEPS.map(n => ({
          id: `ws-step-${n}`, act: 'ws-step', checked: n === step, label: t('sidebar.ws.expandStep', { n }),
          run: () => setExpandStep(w.ws.key, n),
        })) }],
      })
    }
    if (!w.ws.system) {
      items.push({ id: 'ws-rename', label: t('sidebar.ws.rename'), icon: <Pencil size={13} />, run: () => { const ws = w.ws; setWsMenu(null); startWsRename(ws) } })
      items.push({ id: 'ws-remove', act: 'ws-remove', danger: true, label: t('sidebar.ws.remove'), icon: <Trash2 size={13} />, run: () => { setWsRemoving(w.ws); setWsMenu(null) } })
    }
    return items
  }
  const sessionMenuTitle = (m: MenuState): string | undefined => {
    if (m.ids.length !== 1) return undefined
    const s = [...allSessions, ...allArchived].find((x) => x.id === m.id)
    return displaySessionTitle(s?.title, t)
  }
  useBusinessMenu(menu, menu && { title: sessionMenuTitle(menu), sections: sessionSections(sessionMenuItems(menu)) }, () => setMenu(null))
  useBusinessMenu(wsMenu, wsMenu && {
    title: workspaceGroupLabel(wsMenu.ws, t),
    sections: businessSections(wsMenuItems(wsMenu), ['ws-details', 'ws-open-main'], ['pin', 'unpin', 'ws-rename', 'ws-relink']),
  }, () => setWsMenu(null))
  const commitWsRename = () => {
    if (wsRenaming && wsDraft.trim()) {
      const ws = p.workspaces.find((w) => w.key === wsRenaming)
      if (ws) p.onRenameWorkspace(ws, wsDraft.trim())
    }
    setWsRenaming(null)
  }

  /** 工作区组头的前导槽:图标 ↔ hover 换箭头(与笔记树文件夹行同一套)。三个变体(重命名中/微信/普通)共用。
   *  本地工作区用 Folder/FolderOpen 表达展开态 —— 箭头默认不显,总得有东西担起「展开了没」。
   *  Project 设了图标(PROJECT 详情里换的 emoji / 图片)就换成它:展开态只剩 hover 箭头表达,与笔记树带 emoji 的文件夹同理。 */
  const wsLead = (ws: WorkspaceDescriptor, collapsed: boolean) => {
    const Ic = ws.kind === 'channel' ? channelIcon(ws.channel || 'wechat') : ws.kind === 'cloud' ? Cloud : ws.kind === 'rootless' ? MessagesSquare : collapsed ? Folder : FolderOpen
    return (
      <span className="t2s-lead">
        {isProjectWorkspace(ws) ? <ProjectIcon path={ws.path} className="amx-page-emoji t2s-project-icon" fallback={<Ic className="t2s-lead-icon" />} /> : <Ic className="t2s-lead-icon" />}
        <span className={`t2s-chev t2s-lead-chev${collapsed ? '' : ' open'}`} onClick={(e) => { e.stopPropagation(); toggleGroup(ws.key) }}>
          <ChevronRight size={12} />
        </span>
      </span>
    )
  }

  /** 时间线里左滑一行露出的操作。删除仍只给已归档的(先归档再删),所以活动会话是 置顶 / 重命名 / 归档。 */
  const swipeActions = (s: SessionRecord): SwipeAction[] => {
    const acts: SwipeAction[] = []
    if (!s.archived && p.onTogglePinned) {
      const pinned = isOrbitPinned(p.pinnedEntries || {}, `ses:${s.id}`)
      acts.push({ id: pinned ? 'unpin' : 'pin', label: t(pinned ? 'sidebar.unpin' : 'sidebar.pin'), icon: pinned ? <PinOff /> : <Pin />, run: () => p.onTogglePinned?.(`ses:${s.id}`) })
    }
    if (!s.archived) acts.push({ id: 'rename', label: t('sidebar.rename'), icon: <Pencil />, run: () => startRename(s.id) })
    acts.push({ id: s.archived ? 'unarchive' : 'archive', label: t(s.archived ? 'sidebar.unarchive' : 'sidebar.archive'), icon: s.archived ? <ArchiveRestore /> : <Archive />, tone: 'accent', run: () => p.onArchive(s.id, !s.archived) })
    // 同一条规矩、同一句确认:直接借菜单里的那一项(只有已归档的才有;归档区展开时才会渲染到这里)
    const del = s.archived ? sessionMenuItems({ id: s.id, ids: [s.id], x: 0, y: 0, archived: true }).find((it) => it.id === 'delete') : undefined
    if (del) acts.push({ id: 'delete', label: t('sidebar.delete'), icon: <Trash2 />, tone: 'danger', run: () => del.run?.() })
    return acts
  }
  /** 时间线第二行的项目名:无项目 / 常驻系统工作区(默认云 Project 等)不写,免得每行都挂着同一个词。 */
  const projectTag = (s: SessionRecord): string => {
    const key = workspaceOf(s)
    const ws = p.workspaces.find((w) => w.key === key)
    return ws && ws.kind !== 'rootless' && !ws.system ? workspaceGroupLabel(ws, t) : ''
  }

  const actions: RowActions = {
    openMenu,
    toggleKids,
    setPhoneBranch,
    select(s, e) {
      const act = sel.click(s.id, e)
      if (act.open === 'none') return
      p.onSelect(s.id, act.open === 'new' ? { newTab: true } : undefined)
      const workspaceKey = p.sessionWorkspaceKeyOf ? p.sessionWorkspaceKeyOf(s) : workspaceOf(s)
      if (workspaceKey) {
        p.onActivateEntry?.(`ws:${workspaceKey}`)
        enterGroup(workspaceKey)
      }
    },
    // 聊天区优先接收会话引用。拖到标签栏或主区正文时，若落点未接收引用，就在该处打开会话。
    drag(s, e) {
      const r = e.currentTarget.getBoundingClientRect()
      e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
      e.dataTransfer.effectAllowed = 'copy'
      // 拖已选中的会话 = 整批带走(引用块支持多条)。
      const all = [...allSessions, ...allArchived]
      const refs = sel.batch(s.id).map((id) => {
        const x = all.find((y) => y.id === id)
        return { kind: 'session' as const, id, title: displaySessionTitle(x?.title, t) }
      })
      setChatRefDrag(e.dataTransfer, refs)
      startOpenDrag(e.dataTransfer, { open: () => p.onSelect(s.id) })
    },
  }
  // 未重绘的行也要用最近一次提交的选择、菜单和拖拽逻辑。
  const rowActions = useRef(actions)
  React.useLayoutEffect(() => { rowActions.current = actions })

  const statusOf = (s: SessionRecord): RowStatus => rowStatus(s, !!p.attentionIds?.get(s.id), p.runningIds.has(s.id), p.unreadIds.has(s.id))
  const renderItem = (s: SessionRecord, tree?: { node?: TreeNode<SessionRecord>; depth: number; kidLast?: boolean }) => {
    const kids = tree?.node?.kids || []
    const treeDepth = tree?.depth || 0
    const isKid = treeDepth > 0
    const kidsHidden = kids.length > 0 && (kidsCollapsed.has(s.id) || (!!p.timeline && treeDepth >= 2))
    const att = p.attentionIds?.get(s.id)
    const st = kidsHidden ? mergeStatus([statusOf(s), ...sessionDescendants(tree!.node!).map(statusOf)]) : statusOf(s)
    const depth = (p.flat || p.timeline ? 0 : 1) + Math.min(3, treeDepth)
    const source = ((treeDepth === 0 && s.parent_session_id) || treeDepth > 3) ? ancestorsOf(s) : null
    const sourceLabel = !source ? undefined : source.cyclic ? t('sidebar.branchCycle') : source.missing ? t('sidebar.branchMissing')
      : t('sidebar.branchSource', { path: source.ancestors.map((a) => displaySessionTitle(a.title, t)).join(' › ') })
    const row = (
      <SessionListRow
        key={s.id} s={s} actions={rowActions} depth={depth}
        className={[s.id === p.activeId && 'active', sel.has(s.id) && 'sel', isKid && 't2s-kid', tree?.kidLast && 'last', kids.length > 0 && !kidsHidden && 't2s-has-kids'].filter(Boolean).join(' ') || undefined}
        icon={s.fork_message_id ? branchIcon : p.rowIcon?.(s) ?? messageIcon}
        kids={kids.length} kidsHidden={kidsHidden} kidsTitle={kids.length ? t('sidebar.kids', { n: kids.length }) : undefined}
        status={st} attention={att} time={formatRowTime(s.updated_at)}
        label={displaySessionTitle(s.title, t)} source={sourceLabel}
        timeline={p.timeline} project={p.timeline ? projectTag(s) : undefined}
        editor={renaming === s.id && (
          <input
            ref={renameRef}
            className="t2s-rename"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(null) }}
            onClick={(e) => e.stopPropagation()}
          />
        )}
      />
    )
    return p.timeline ? <SwipeRow key={s.id} actions={swipeActions(s)}>{row}</SwipeRow> : row
  }
  const renderNode = (n: TreeNode<SessionRecord>, depth = 0, last = false): React.ReactNode => (
    <React.Fragment key={n.s.id}>
      {renderItem(n.s, { node: n, depth, kidLast: last })}
      {n.kids.length > 0 && (p.timeline && depth >= 2 ? (
        <button className="t2s-branch-open" onClick={() => setPhoneBranch(n.s.id)}>{t('sidebar.branchOpen')} · {n.kids.length}<ChevronRight size={12} /></button>
      ) : <AnimatedCollapse open={!kidsCollapsed.has(n.s.id)}>{!kidsCollapsed.has(n.s.id) && n.kids.map((k, i) => renderNode(k, depth + 1, i === n.kids.length - 1))}</AnimatedCollapse>)}
    </React.Fragment>
  )
  const sourceLink = (s: SessionRecord) => {
    const origin = ancestorsOf(s)
    if (!origin.ancestors.length) return null
    return <nav className="t2s-branch-path" aria-label={t('sidebar.branchOpen')}>
      {origin.ancestors.map((a) => <button key={a.id} onClick={() => p.onSelect(a.id)}>{displaySessionTitle(a.title, t)}</button>)}
    </nav>
  }


  const dockHost = useNativeChromeSpaces()
  /** Chat | Work 胶囊滑块往哪边拉(写进 data-dir,后沿晚出发;见 sidebar2.css .t2s-vaultseg-thumb)。 */
  const modeDir = useSegDir(p.mode === 'work' ? 1 : 0)
  const modeThumb = useRef<HTMLDivElement>(null)
  useSegFlow(p.mode === 'work' ? 1 : 0, modeThumb) // 动效主题是水滴时滑块流过去
  // 12-19 方案 D + 2(docs/ToBeImproved/侧栏底栏已归档方案_2026-12-19/):底部不再钉东西。
  // 「添加本地项目」= 项目分区标题旁悬停才亮的 FolderPlus(有 pickDirectory 才出;列表里没有项目组时整行不出);
  // 「已归档 · N」= 列表最后一行,跟着列表滚,点开已归档 View(浮层 / 手机整页)。桌面与 Android Dock 宿主同一种摆法。
  const archivedCount = allArchived.length
  const archivedOpen = useArchivedFloatOpen()
  const firstWsKey = entries.find((en) => en.ws)?.key
  const projectHead = !p.timeline && !p.flat && !!firstWsKey && (
    <div className="t2s-section" data-act="projects-head">
      <span className="t2s-section-label">{t('sidebar.projects')}</span>
      {window.tangu?.pickDirectory && (
        <button type="button" className="t2s-group-add" data-act="add-project" title={t('sidebar.addLocalWorkspace')} aria-label={t('sidebar.addLocalWorkspace')} onClick={p.onAddWorkspace}><FolderPlus size={14} /></button>
      )}
    </div>
  )
  const archivedRow = archivedCount > 0 && (
    <button type="button" className={`t2s-srow t2s-archived-row${archivedOpen ? ' open' : ''}`} data-archived-entry="" data-act="archived" aria-expanded={archivedOpen} onClick={(e) => toggleArchived(e.currentTarget)}>
      <span className="t2s-chev"><Archive size={13} /></span>
      <span className="t2s-srow-title t2s-faint">{t('sidebar.archived')}</span>
      <span className="t2s-count">{archivedCount}</span>
    </button>
  )

  return (
    <aside className="t2s-side" ref={rootRef} data-timeline={p.timeline ? '' : undefined}>
      <div
        className="t2s-scroll"
        ref={scrollRef}
        data-under-dock={dockHost ? '' : undefined}
        onTouchStart={p.timeline ? closeOtherSwipes : undefined}
        // 拖组时整列表放行 drop:落在组间外边距 / 列表空白处也提交到当前落点,不再「松手什么都没发生」。
        onDragOver={(e) => { if (dragKey) { e.preventDefault(); e.dataTransfer.dropEffect = 'move' } }}
        onDrop={(e) => { if (dragKey && dragOverKey) { e.preventDefault(); dropWorkspace(dragOverKey, e) } }}
      >
        {p.showSpecial && (
          <div className="t2s-special-group">
            {/* 尺寸由 .t2s-special-ic > svg 的 --t2s-icon 接管,故不传 size(传了也无效)。 */}
            <div className="t2s-special-row">
              <SpecialRow icon={<SquarePen />} title={t('sidebar.newChat')} active={false} onClick={p.onNewChat} act="new-chat" />
              {p.mode && p.onModeChange && (
                <div className="t2s-vaultseg t2s-mode" role="tablist" aria-label={t('sidebar.mode.tip')} title={t('sidebar.mode.tip')}>
                  <div ref={modeThumb} className="t2s-vaultseg-thumb" data-side={p.mode} data-dir={modeDir} />
                  {(['chat', 'work'] as const).map((m) => (
                    <button key={m} type="button" role="tab" aria-selected={p.mode === m} data-mode={m} className={p.mode === m ? 'on' : undefined} onClick={() => p.onModeChange!(m)}>
                      {t(m === 'chat' ? 'sidebar.mode.chat' : 'sidebar.mode.work')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {p.timeline && p.onSearch && <PullHint />}
        {p.listHead}
        {p.timeline && phoneRoot && <nav className="t2s-branch-path" aria-label={t('sidebar.branchOpen')}>
          <button onClick={() => setPhoneBranch(null)}>{t('sidebar.branchBack')}</button>
          {sessionAncestors(phoneRoot.s, p.sessions).ancestors.map((a) => <button key={a.id} onClick={() => setPhoneBranch(a.id)}>{displaySessionTitle(a.title, t)}</button>)}
        </nav>}
        {p.timeline && withSections(entries, (en) => (isOrbitPinned(p.pinnedEntries || {}, en.key) ? 'pinned' : dayBucket(en.at))).map((x) => (
          'section' in x ? <ListSection key={`sec:${x.section}`} bucket={x.section} />
            : x.item.session ? <React.Fragment key={x.item.key}>{x.item.session.parent_session_id && !phoneRoot && sourceLink(x.item.session)}{renderNode(treeById.get(x.item.session.id)!)}</React.Fragment>
              : <React.Fragment key={x.item.key}>{x.item.node}</React.Fragment>
        ))}
        {!p.timeline && entries.map((en, wi) => {
              if (en.node) return <React.Fragment key={en.key}>{en.node}</React.Fragment>
              const ws = en.ws!
              // 「项目」分区标题落在第一个项目组上方(轨道档按活动混排时,私聊 / 团队行可能排在它前面)
              const head = en.key === firstWsKey ? projectHead : null
              const pinned = isOrbitPinned(p.pinnedEntries || {}, en.key)
              const group = grouped.get(ws.key)
              // 子会话挂在主会话下面(sessionTree.ts);条数上限只数主会话那一层,子会话跟着主会话走。
              const nodes = group?.nodes ?? []
              // 平铺(Chat 模式):整组直接铺开,不画组头、不折叠、不限条数(聊天列表就该是整份)。
              if (p.flat) return <div key={ws.key} className="t2s-group-sessions t2s-flat">{nodes.map((n) => <React.Fragment key={n.s.id}>{n.s.parent_session_id && sourceLink(n.s)}{renderNode(n)}</React.Fragment>)}</div>
              const isCollapsed = collapsedGroups.has(ws.key)
              const extra = expandedExtra.get(ws.key) || 0
              const shown = sessionLimit + extra
              // 组内会话行也认这一组的落点(否则松手落在会话行上 = 什么都没发生)。
              // 刻意不挂 dragLeave:落点粘住最后悬停过的组,松手落在组间那 4.5px 外边距里也照样成立
              // (列表级兜底见 .t2s-scroll 的 onDragOver/onDrop)。
              const dropOn = {
                // 回到源组上方要把落点清掉(否则线粘在别处,松手却按那条线提交);
                // onDrop 必须 stopPropagation:不然还会冒到 .t2s-scroll 兜底,拿闭包里的旧 dragOverKey 再提交一次。
                onDragOver: (e: React.DragEvent) => {
                  if (!dragKey) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  const k = dragKey === ws.key ? null : ws.key
                  if (dragOverKey !== k) setDragOverKey(k)
                },
                onDrop: (e: React.DragEvent) => { if (dragKey) { e.preventDefault(); e.stopPropagation(); dropWorkspace(ws.key, e) } },
              }
              // 顶掉目标位置 → 下移时落点在整块「之下」,插入线就得画到块下沿(展开态 = sessions 容器下沿),
              // 不能还画在组头上方骗人。也正因如此,拖到最后一组 = 能真的排到最末(旧的插入语义排不到)。
              const overThis = !!dragKey && dragOverKey === ws.key && dragKey !== ws.key
              const after = overThis && dragIdx >= 0 && dragIdx < wi
              const overCls = after ? (isCollapsed ? ' drag-over below' : '') : overThis ? ' drag-over' : ''
              return (
                <React.Fragment key={ws.key}>
                  {head}
                  <div
                    className={`t2s-group${overCls}${dragKey === ws.key ? ' dragging' : ''}`}
                    data-workspace-key={ws.key}
                    data-pinned={pinned ? 'true' : undefined}
                    data-active={p.activeWorkspaceKey === ws.key ? 'true' : undefined}
                    // 组头 = depth 0;减掉 toggle 自带内边距,槽才与组内会话行落在同一竖线(见 treeIndent.ts)。
                    style={{ paddingLeft: folderPadLeft(0) }}
                    {...tipProps(() => [
                      ws.path || '',
                      isMissing(ws) ? t('relink.missingTip', { path: ws.key }) : '',
                      tipT('tip.sessions', { count: group?.items.length ?? 0 }),
                    ].filter(Boolean))}
                    draggable={manualOrder && wsRenaming !== ws.key}
                    onKeyDown={menuKey} onContextMenu={(e) => openWsMenu(e, ws)}
                    onDragStart={(e) => {
                      // 用元素自身作拖影并按抓取点对齐光标(否则默认拖影/setState 重渲会让图标与光标错位)。
                      const r = e.currentTarget.getBoundingClientRect()
                      e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
                      e.dataTransfer.effectAllowed = 'move'
                      dragGrabRef.current = dragGrab(e.currentTarget, e)
                      setDragKey(ws.key)
                    }}
                    {...dropOn}
                    onDragEnd={() => { setDragKey(null); setDragOverKey(null) }}
                  >
                    {wsRenaming === ws.key ? (
                      <div className="t2s-group-toggle t2s-folder-row" style={{ cursor: 'default' }}>
                        {wsLead(ws, isCollapsed)}
                        <input
                          ref={wsRenameRef}
                          className="t2s-rename"
                          value={wsDraft}
                          onChange={(e) => setWsDraft(e.target.value)}
                          onBlur={commitWsRename}
                          onKeyDown={(e) => { if (e.key === 'Enter') commitWsRename(); if (e.key === 'Escape') setWsRenaming(null) }}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </div>
                    ) : ws.kind === 'channel' ? (
                      // 通道文件夹:纯展开折叠(与普通工作区一致)。行尾连接状态点。
                      <button className="t2s-group-toggle t2s-folder-row" onClick={() => { isCollapsed ? enterGroup(ws.key) : toggleGroup(ws.key) }}>
                        {wsLead(ws, isCollapsed)}
                        <span className="t2s-group-label">{workspaceGroupLabel(ws, t)}</span>
                        {pinned && <Pin className="t2o-pin-mark" aria-hidden="true" />}
                        <span className={`t2s-mini-dot${channelRunning.get(ws.channel || 'wechat') ? ' ok' : ''}`} />
                      </button>
                    ) : (
                      // 点组头 = 纯展开/折叠,**不跳主区**(用户拍板;进工作区详情走「查看更多」或组菜单)。
                      // 也**不算激活**(11-03 用户:置顶区不许因为展开折叠换顺序);开组里的会话才算(见会话行 onClick)。
                      // 已展开再点 = 折叠(toggleGroup 不动 activeWorkspaceKey,不会被联动 effect 弹回);收起时点 = 展开自己。
                      <button className="t2s-group-toggle t2s-folder-row" onClick={() => { isCollapsed ? enterGroup(ws.key) : toggleGroup(ws.key) }}>
                        {wsLead(ws, isCollapsed)}
                        <span className={`t2s-group-label${isMissing(ws) ? ' t2s-missing-name' : ''}`}>{workspaceGroupLabel(ws, t)}</span>
                        {isMissing(ws) && <span className="t2s-missing"><CircleAlert aria-hidden="true" />{t('relink.missing')}</span>}
                        {pinned && <Pin className="t2o-pin-mark" aria-hidden="true" />}
                      </button>
                    )}
                    {/* 行尾顺序:… 在左、+ 在右(同笔记树)。每组都有「在主区打开」与每次展开数,系统组也给菜单钮。 */}
                    <button type="button" className="t2s-group-add" title={t('sidebar.ws.menu')} onClick={(e) => openWsMenu(e, ws)}>{moreIcon}</button>
                    <button type="button" className="t2s-group-add" title={t('sidebar.newChatIn', { name: workspaceGroupLabel(ws, t) })} onClick={() => p.onNewInWorkspace(ws)}><Plus size={14} /></button>
                  </div>
                  <AnimatedCollapse open={!isCollapsed}>
                    <div className={`t2s-group-sessions${after && !isCollapsed ? ' drag-over-end' : ''}`} {...dropOn}>
                      {nodes.slice(0, shown).map((n) => <React.Fragment key={n.s.id}>{n.s.parent_session_id && sourceLink(n.s)}{renderNode(n)}</React.Fragment>)}
                      {(nodes.length > shown || extra > 0) && (
                        <div className="t2s-viewmore-row">
                          {/* 原地分段展开(不再跳主区;进主区走组菜单「在主区打开」)。数字是**余下几条**(U-37)。 */}
                          {nodes.length > shown && <button className="t2s-viewmore" onClick={() => setExpandedExtra(ws.key, (expandedExtra.get(ws.key) || 0) + expandStepOf(ws.key))}>{t('sidebar.viewMore')} · {nodes.length - shown}</button>}
                          {extra > 0 && <button className="t2s-viewmore" onClick={() => setExpandedExtra(ws.key, 0)}>{t('sidebar.showLess')}</button>}
                        </div>
                      )}
                    </div>
                  </AnimatedCollapse>
                </React.Fragment>
              )
        })}
        {p.deviceSections}
        {archivedRow}
      </div>

      {/* 个人中心卡片 + 设置已移到左侧 ribbon 底部(见 bootstrapEngine rb-settings / rb-account)。 */}


      {iconPicker && <SessionIconPicker sessionId={iconPicker.id} current={iconPicker.current} x={iconPicker.x} y={iconPicker.y} onClose={() => setIconPicker(null)} />}
      {relinking && <ProjectRelinkDialog ws={relinking.ws} sessionId={relinking.sessionId} onClose={() => setRelinking(null)} />}
      {wsRemoving && (
        <RemoveDialog
          title={t('sidebar.ws.removeTitle', { name: wsRemoving.name })}
          message={t('sidebar.ws.removeMsg', { count: [...allSessions, ...allArchived].filter((s) => s.project_path === wsRemoving.key).length })}
          confirmLabel={t('sidebar.ws.removeAction')}
          filesLabel={wsRemoving.kind === 'local' && window.tangu?.trashHostPath ? t('sidebar.ws.removeFiles') : undefined}
          onConfirm={(deleteFiles) => p.onRemoveWorkspace(wsRemoving, { deleteFiles })}
          onClose={() => setWsRemoving(null)}
        />
      )}
    </aside>
  )
}
