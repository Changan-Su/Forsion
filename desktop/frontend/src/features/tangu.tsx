import { AGENT_PEEK_VIEW } from '../views/agentProfileNav'
import { Archive, MessageCircle, MessageCircleQuestion, BookOpen, FolderOpen, Bot, Users, Terminal, GitCompareArrows, GalleryVerticalEnd } from 'lucide-react'
import { activeMainPanel, addCommand, registerView, setActiveSpace, useSpaceStore, useWorkspace } from '@lcl/engine'
import { openSession } from '../sessionNav'
import { activeChatModelId, useApp } from '../stores/appStore'
import { TANGU_SLICE } from '../tangu/store/tanguSlice'
import { translate } from '../i18n'
import { ChatView } from '../views/ChatView'
import { PreviewBody } from '../views/chat2/OperationCard'
import { ChatPreview } from '../views/chat2/ChatPreview'
import { fillBlankDraft, setDraftField, useComposerDrafts, watchInboxDraftAccounts } from '../views/chat2/composerDrafts'
import { ProcessLogView } from '../views/chat2/BackgroundProcs'
import { ChangesView } from '../views/chat2/ChangesView'
import { BtwHost, BtwPanel, BtwSideView } from '../views/chat2/BtwPanel'
import { AgentCardHost } from '../views/chat2/AgentCardHost'
import { btwSeedOf, btwWebVisible, openBtw, quoteInMainChat, useBtw } from '../views/chat2/btwStore'
import { PersonaMigration } from '../tangu/PersonaMigration'
import { GithubSkillImport } from '../views/chat2/GithubSkillImport'
import { FilesPanel, bumpDir } from '../views/chat2/FilesPanel'
import { ensureAppRefCommand } from '../views/chat2/appRefCommand'
import { MemoryPanelView, SubchatsView, SessionFilesView, TocView } from '../views/RightViews'
import { AgentsDetailSpecialView, WorkspaceDetailSpecialView, openSpecial } from '../views/SpecialViews'
import { ARCHIVED_VIEW, ArchivedViewFactory, openArchived } from '../views/chat2/ArchivedView'
import { AgentPeekView, AgentsSpaceView, AgentsRosterView, TanguDetailsView } from '../views/AgentProfileView'
import { hasNativeFeature, tanguProbeAvailable } from './runtime'
import { quoteInChatPanel } from '../views/chat2/chatPanelQuote'
import { SessionTabIcon } from '../components/SessionIcon'
import { chatEngineOf } from '../tangu/agentEngine'
import { engineRailViewType, subscribeEngineHarness, setTanguChatOutline, setTanguChatViews, setTanguDrafts, setTanguInboxTasks, setTanguIntelligentUi, setTanguMuseStarters, setTanguNewChat, setTanguPrefs, setTanguShell, setTanguSidebarModes, type TanguHost, type TanguChatParts, type TanguVideoCards } from '../amadeus/plugins/tanguSeam'
import { IntelligentUi, NativeDocument } from '../components/IntelligentUi'
import { tableCardTitle, tableUndoNote } from '../views/chat2/TableChangeCards'
import { TableRowsView } from '../views/chat2/TableRowsView'
import { inboxTasks } from '../views/chat2/inboxTasks'
import { WorksPicking } from '../views/chat2/worksPick'
import { installShootPress } from '../views/chat2/videoTickets'
import { dismissStarter, refreshMuseStarters, useMuseStarters } from '../views/chat2/museStarterStore'
import { fillStarter, openSource } from '../views/chat2/MuseStarters'
import { usePageStore } from '../amadeus/store/pageStore'
import { isChatAvatarsOn, setChatAvatarsOn } from '../views/chat2/chatAvatars'
import { isPromptSuggestOn, setPromptSuggest } from '../views/chat2/promptSuggest'
import { NewChatComposer, mountNewChatComposer, sendFromNewChat, startNewChatCall } from '../views/newChatComposer'
import { openAgentPicker } from '../components/AgentSelectStrip'
import { AgentsSidebar, AutomationSidebar, OrbitsView } from '../views/OrbitsView'
import { SessionsView } from '../views/SessionsView'
import { showDetails } from '../stores/detailsSubject'
import { SUMMARY_VIEW, summaryAvailable, decideSummaryMoved } from '../stores/summaryHost'
import { SummaryView } from '../views/chat2/SummaryView'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { startQuotaReminders } from '../views/chat2/quotaReminderScheduler'
import { windowKind } from '../windowKind'

const CHAT_RIGHT_IN_OTHER_SPACES = [{ type: SUMMARY_VIEW, params: {} }, { type: 'tangu-details', params: {} }, { type: 'workspace', params: { mode: 'files' } }, { type: 'outline', params: {} }]

const app = () => useApp.getState()
const ws = () => useWorkspace.getState()

/**
 * 链接预览卡上的「当前页 / 新标签页」:回复卡里的聊天是一张跟着自己那段会话走的小卡,原样搬进主区会把原页换成
 * 一个定住的聊天。改走「切到 Tangu、照常打开这段会话」。别的聊天预览(没带 replyCard)照旧。
 */
function openReplyCardSessionInMain(params: Record<string, unknown>, mode: 'current' | 'newTab'): boolean {
  if (params.replyCard !== true || typeof params.sessionId !== 'string') return false
  setActiveSpace('tangu')
  openSession(params.sessionId, { newTab: mode === 'newTab' })
  return true
}

/** 主区对话跑在外部引擎上、跑它的插件登记了右栏页(registerEngineHarness 的 railView)时,右栏在组后面补上那页
 *  (lcl ViewDef.rightExtras:不抢前台,换到别处的对话就关)。那页跟的是全局当前会话(插件用不带参数的
 *  ctx.tangu.agentStatus());主区钉住的是另一场时不补,免得右栏挂着别的对话的页。新对话看 newChatCfg。 */
function chatRailExtras(params: Record<string, unknown>): Array<{ type: string; params: Record<string, unknown> }> {
  const s = app()
  if (params.followActive === false && typeof params.sessionId === 'string' && params.sessionId !== s.activeId) return []
  const sid = s.activeId
  const cfg = sid ? (s.configBySession[sid] || [...s.sessions, ...s.archivedSessions].find((x) => x.id === sid)?.agent_config) : s.newChatCfg
  const engine = chatEngineOf(cfg, s.agentDefs, s.defaultAgentSlug)
  const type = engine ? engineRailViewType(engine) : null
  return type ? [{ type, params: {} }] : []
}
/** 补页的输入变了(换会话 / 换 Agent / Agent 改了引擎 / 插件登记或撤掉)→ 右栏重新对账。按主区那一格的参数算
 *  (钉住的格子和跟随的格子结果不同);流式回答时这几样的引用不变,直接跳过。主区换格子由 lcl 自己对账。 */
let watchingRail = false
function watchChatRail(): void {
  if (watchingRail) return
  watchingRail = true
  let inputs: unknown[] = []
  let last = ''
  const poke = (): void => {
    const api = ws().api
    const main = api ? activeMainPanel(api) : null
    const now = chatRailExtras((main?.params as Record<string, unknown> | undefined) ?? {}).map((p) => p.type).join('|')
    if (now === last) return
    last = now
    ws().refreshTabs()
  }
  useApp.subscribe((s) => {
    const next = [s.activeId, s.configBySession, s.newChatCfg, s.agentDefs, s.defaultAgentSlug, s.sessions]
    if (next.length === inputs.length && next.every((v, i) => v === inputs[i])) return
    inputs = next
    poke()
  })
  subscribeEngineHarness(poke)
}

const blankNewChat = (): void => {
  const s = app()
  s.setActiveId(null)
  s.setNewChatWs(null)
  s.setNewChatCfg(() => ({}))
  s.setNewChatModel(null)
  ws().openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
}

/** 对话被复制 / 搬去别的窗口(标签右键的拆分、在新窗口打开 / 移到新窗口、拖进别的窗口):跟随型的主对话钉住此刻的会话,
 *  否则副本 / 新窗口会跟随它自己那边的当前会话(口径同下面的 splitChat)。已经钉住的原样带走。 */
const pinChatCopy = ({ replyCard: _cardOnly, ...params }: Record<string, unknown>): Record<string, unknown> | null => {
  // replyCard 只属于预览卡上那一份:分屏、新窗口、拖出去的副本是普通聊天
  if (params.followActive === false) return params
  const pinned = app().activeId
  // 新对话还没有会话可钉:钉成「没有会话」的副本发了消息也看不到(Codex 评审)→ 告诉引擎做不出副本,菜单不给拆分 / 在新窗口打开
  if (!pinned) return null
  return { ...params, followActive: false, sessionId: pinned, reuseKey: `session:${pinned}` }
}

const splitChat = (): void => {
  const active = ws().getActiveLeaf()
  if (active?.type !== 'chat') { ws().splitActive('right'); return }
  const pinned = typeof active.params.sessionId === 'string' ? active.params.sessionId : app().activeId
  ws().splitActive('right', { followActive: false, sessionId: pinned, reuseKey: `session:${pinned || 'new'}` })
}

/** Tangu 唯一的入口(界面热更新 3b / 3c):store 半身、视图、给宿主的接缝、ctx.tangu 探针、命令都从这里进,宿主(installEngine)只调这一个。
 *  第 4 步打包版从界面包里取同一个函数;`host` 只装入口 import 不到的宿主私有件。
 *  **无条件调用、按段门控**:探针的门比 Tangu 宽 —— automation-only / 老档案没有 Tangu 界面,插件照样要 ctx.tangu
 *  (模型 / agent / startChat),只是没有对话那几块。排在布局恢复与插件宿主之前:视图要先进注册表,
 *  ctx.tangu 的有无在建 plugin context 那一刻定。 */
import { installMusePreferences } from '../tangu/musePreferences'
import { dmBubbles } from '../views/chat2/dmBubbles'
/** ctx.media 用的视频单子状态和卡片。卡片回头会引到插件宿主,所以用到时再装。 */
async function videoCards(): Promise<TanguVideoCards> {
  const [{ quoteTicket, actOnTicket, takeTicket, videosOf, watchVideos, takeBoard, boardTurnOf, freshVideoTickets }, { mountPluginVideo, mountStoryboardBar }, { mountPluginPicture }] = await Promise.all([import('../views/chat2/videoTickets'), import('../views/chat2/videoSurface'), import('../views/chat2/PictureForm')])
  return { quoteTicket, actOnTicket, takeTicket, videosOf, watchVideos, takeBoard, boardTurnOf, freshVideoTickets, mount: mountPluginVideo, mountPicture: mountPluginPicture, mountBar: mountStoryboardBar }
}

/** 插件用的聊天零件(资料卡、联系人条、消息列、会话行、空状态头),和本机私聊同一份,用到时再装。 */
const chatParts = (): Promise<TanguChatParts> => import('../views/chat2/parts/pluginChatParts').then((m) => m.pluginChatParts)

export function activateTangu(host: TanguHost): void {
  installMusePreferences(host)
  installShootPress(host)
  // store 半身先装(不看档案:宿主的连接 / 换号流程也读写会话字段,automation-only 档案同样要)
  host.installSlice(TANGU_SLICE)
  // 宿主外壳用的界面件(旁聊、文件树、特殊视图;3d):以前是宿主静态 import 的,任何档案都有 —— 同样不看档案
  setTanguShell({
    BtwHost, BtwPanel, btwSeedOf, quoteInMainChat,
    btwPageVisible: (activeId) => btwWebVisible(useBtw.getState().webOpen, activeId),
    closeBtwPage: () => useBtw.getState().closeWeb(),
    subscribeBtw: (cb) => useBtw.subscribe(cb),
    FilesPanel, bumpDir, openSpecial, GithubSkillImport, PersonaMigration,
    openProjectMemory: (path) => showDetails({ kind: 'project', path, records: { at: Date.now(), texts: [] } }),
    AgentCardHost,
  })
  registerTanguViews()
  if (tanguProbeAvailable()) {
    // 编辑器「问 Tangu」只在注册了 chat-panel 的宿主上给(与 registerTanguViews 同一个谓词)
    host.installProbe(hasNativeFeature('tangu') ? { askInChat: quoteInChatPanel, videoCards, chatParts, splitChatText: dmBubbles } : {})
  }
  registerTanguCommands()
  // 「到时提醒我」的定时器只在主窗跑(installEngine 每个窗口都走一遍;外观预览窗也是 main,带 #preview)
  if (hasNativeFeature('tangu') && typeof location !== 'undefined' && windowKind() === 'main' && location.hash !== '#preview') startQuotaReminders()
}

/** Tangu 的命令(核心插件化 2e-4,原在 bootstrapEngine)。命令面板 / 快捷键表里这几条挨在一起。 */
export function registerTanguCommands(): void {
  // The panel can have a different session or deliberately be blank while the main chat is running.
  const commandSession = () => {
    const leaf = ws().getActiveLeaf()
    if (leaf?.type === 'chat-panel') return ws().chatSurfaces[leaf.id]?.closest<HTMLElement>('[data-chat-surface]')?.dataset.sessionId ?? null
    return app().activeId
  }
  // 应用 / 窗口引用的快捷键(双 ⌘):开机就注册,别等第一张输入卡 —— 停在没有输入卡的 Space 上启动时全局那条订阅会一直没人要。
  // 写进笔记那条路不要对话,所以照旧不随 tangu 门控(没装 Tangu 时它还该不该在,第 3 步定)。
  ensureAppRefCommand()
  if (!hasNativeFeature('tangu')) return
  addCommand({ id: 'new-chat', title: () => app().tr('sidebar.newChat'), keywords: 'new chat 新对话', hotkey: 'mod+n', run: blankNewChat , invoke: {
    description: 'Start a new, empty chat in the window the user is talking to you from. Use it when the user asks to start over or open a fresh conversation.',
  } })
  // 旁聊(/btw;⌘; 同 Claude Desktop):带当前会话上下文问一句题外话,开在会话级 Floating Panel 里。
  // 新对话草稿(activeId=null)没有上下文可带 → 不开。不给 invoke:这是用户自己的旁路,不是 agent 能替用户点的动作。
  addCommand({ id: 'chat-btw', title: () => translate('btw.cmd'), keywords: 'btw by the way side question aside 顺便问 旁聊', hotkey: 'mod+;', run: () => {
    const s = app()
    const activeId = commandSession()
    if (!activeId) return
    const activeSession = s.sessions.find((x) => x.id === activeId) || s.archivedSessions.find((x) => x.id === activeId) || null
    openBtw({ sessionId: activeId, title: activeSession?.title, modelId: activeChatModelId({ ...s, activeId, activeSession }) || undefined })
  } })
  addCommand({ id: 'open-archived', icon: Archive, title: () => translate('archived.cmd'), keywords: 'archived archive chats 已归档 归档 会话', run: () => openArchived() })
  addCommand({ id: 'split-right', title: () => app().tr('command.splitRight'), keywords: 'split 分屏', hotkey: 'mod+\\', run: splitChat })
  // 换 Agent(⌘⇧A;⌘J 已是底部面板):点开新对话 / 空会话输入卡里的收件人芯片,搜索框即聚焦。没有芯片(已开聊)时不做事。
  addCommand({ id: 'switch-agent', icon: Users, title: () => translate('agentSelect.switch'), keywords: 'agent switch recipient team 换 Agent 选择 收件人 团队', hotkey: 'mod+shift+a', run: openAgentPicker })
  addCommand({
    id: 'show-chat-panel',
    icon: MessageCircle,
    title: () => translate('tangu.cmd.showChatPanel'),
    keywords: 'chat panel side conversation 侧栏 对话 面板',
    run: () => ws().showSideView('right', 'chat-panel'),
  })
  addCommand({ id: 'stop-run', title: () => app().tr('command.stop'), keywords: 'stop 停止', run: async () => {
    const leaf = ws().getActiveLeaf()
    const pinned = leaf && ['chat', 'chat-panel', 'activity-chat', 'mini-tangu'].includes(leaf.type) && leaf.params.followActive === false
    await app().stop(pinned ? (typeof leaf.params.sessionId === 'string' ? leaf.params.sessionId : null) : commandSession())
  } })
  addCommand({ id: 'compact', title: () => app().tr('command.compact'), keywords: 'compact 压缩', run: () => void app().compact(commandSession()) })
  addCommand({ id: 'branch', title: () => app().tr('command.branch'), keywords: 'branch 分支', run: () => void app().branchFromMessage(undefined, commandSession()) })
}

let stopInboxDraftAccounts: (() => void) | undefined

/** Activate only the Tangu package's native view contributions. */
export function registerTanguViews(): void {
  decideSummaryMoved() // 新装 / 升级在布局落盘之前判一次(概览搬进右栏的一次性提示、新装右栏缺省展开)
  if (!hasNativeFeature('tangu')) return
  // 给宿主的接缝(核心插件化 2e):收件箱里的任务卡由 Tangu 画,宿主只管放;设置页的两个聊天开关读写走 Tangu;
  // 主页的新对话输入区(和 ctx.tangu.mountComposer)是 Tangu 交出的同一份;工作区侧栏的轨道 / 会话列表两种模式也由 Tangu 交出。
  setTanguInboxTasks(inboxTasks)
  setTanguPrefs({ chatAvatars: { get: isChatAvatarsOn, set: setChatAvatarsOn }, promptSuggest: { get: isPromptSuggestOn, set: setPromptSuggest } })
  setTanguNewChat({ Composer: NewChatComposer, send: sendFromNewChat, startCall: startNewChatCall, mount: mountNewChatComposer, blank: blankNewChat })
  setTanguIntelligentUi({ IntelligentUi, NativeDocument, tableChange: { title: tableCardTitle, undoNote: tableUndoNote, Rows: TableRowsView } }) // 卡片区 / 仪表盘 / 主页上的小组件经它画
  setTanguDrafts({
    fillBlank: (key, text, account) => {
      stopInboxDraftAccounts ??= watchInboxDraftAccounts(useApp)
      return fillBlankDraft(key, text, account)
    },
    read: () => Object.fromEntries(Object.entries(useComposerDrafts.getState()).map(([k, d]) => [k, { text: d.text, pastes: d.pastes }])),
    fill: (key, d) => {
      const cur = useComposerDrafts.getState()[key]
      if (d.text && !cur?.text) setDraftField(key, 'text', d.text)
      if (d.pastes.length && !cur?.pastes.length) setDraftField(key, 'pastes', d.pastes)
    },
    // 手机主页的起步建议:已问过用户(或里面就是上一条建议)才会调到这里
    replace: (key, d) => {
      setDraftField(key, 'text', d.text)
      setDraftField(key, 'pastes', d.pastes)
    },
    attach: (key, att) => setDraftField(key, 'attachments', (list) => [...list, att]),
    subscribe: (fn) => useComposerDrafts.subscribe(fn),
  })
  // 主页「卜算子·建议」卡(11-07):宿主画行,数据与填进草稿(含引用芯片、发出去才算采纳)留在这边
  const starterOf = (id: string) => useMuseStarters.getState().list.find((x) => x.id === id)
  setTanguMuseStarters({
    list: () => useMuseStarters.getState().list,
    subscribe: (fn) => useMuseStarters.subscribe(fn),
    refresh: () => { void refreshMuseStarters() },
    fill: (key, id) => { const s = starterOf(id); return s ? fillStarter(key, s, usePageStore.getState().vaultRoot) : false },
    dismiss: (id) => dismissStarter(id),
    open: (id) => { const s = starterOf(id); if (!s) return false; openSource(s, usePageStore.getState().vaultRoot); return true },
  })
  setTanguSidebarModes({ Orbits: OrbitsView, Sessions: SessionsView, Agents: () => <AgentsSidebar><AgentsRosterView /></AgentsSidebar>, Automation: AutomationSidebar })
  setTanguChatOutline(TocView) // 「大纲」视图在主区是对话时画会话目录
  setTanguChatViews({ Chat: ChatView, Preview: ChatPreview, OperationPreview: PreviewBody, WorksPicking }) // 宿主嵌固定会话处(图像工作室 / 插件聊天 / mini)与外观预览窗口
  // chat 可关闭(浏览器式):关掉主区最后一个 view → 显示「新建标签页」启动器(见 workspaceStore.closeLeaf)。
  registerView({
    type: 'chat', kind: 'entity',
    // Tangu 对话跟随 Space 默认右栏。其他 Space 打开主区对话时仍用独立的对话组。
    get rightCompanions() { return useSpaceStore.getState().activeSpaceId === 'tangu' ? undefined : CHAT_RIGHT_IN_OTHER_SPACES },
    rightExtras: chatRailExtras, idParam: 'sessionId', openInMain: openReplyCardSessionInMain, displayName: () => app().tr('workbench.chat'), icon: MessageCircle, TabIcon: SessionTabIcon, factory: (props) => <ChatView {...props} />, singleton: true, workspaceSource: 'orbits', copyParams: pinChatCopy,
  })
  watchChatRail()
  // 侧栏独立选择会话，与主区共用消息和运行状态。未固定会话时图标也不跟随主区。
  registerView({ type: 'chat-panel', kind: 'aux', displayName: () => translate('tangu.view.chatPanel'), icon: MessageCircle,
    TabIcon: ({ params, size }) => typeof params.sessionId === 'string'
      ? <SessionTabIcon params={{ ...params, followActive: false }} size={size} /> : <MessageCircle size={size} />,
    factory: (props) => <ChatView {...props} />, singleton: true })
  // 旁聊的侧栏形态(划线「在侧栏提问」):带着主区当前会话的上下文问,不进主对话;浮窗版 /btw 照旧。
  registerView({ type: 'btw-panel', kind: 'aux', displayName: () => translate('btw.title'), icon: MessageCircleQuestion, factory: () => <BtwSideView />, singleton: true })
  // 概览(对话右侧卡片栈搬进原生右栏,2026-12-18):手机 / 单列不注册(rightRules 的 usable 把它从组里滤掉,手机现状不变)。
  if (summaryAvailable()) registerView({ type: SUMMARY_VIEW, kind: 'aux', displayName: () => translate('tsum.view'), icon: GalleryVerticalEnd, factory: () => <SummaryView />, singleton: true })
  registerView({ type: 'tangu-details', kind: 'aux', displayName: () => translate('agentProfile.title'), icon: Bot, factory: (props) => <TanguDetailsView {...props} />, singleton: true })
  // Bot 专属 Tangu 本体(tangu-details / agents-detail);Agent 名册与 Agents 页用 Users,与 Agents Space 的图标一致(评审 U-22)。
  registerView({ type: 'agents-roster', kind: 'aux', displayName: () => translate('agentProfile.roster'), icon: Users, factory: () => <AgentsRosterView />, singleton: true })
  registerView({ type: 'agent-profile', kind: 'page', displayName: () => translate('agentProfile.space'), icon: Users, factory: (props) => props.leaf.preview && props.params.fromAgentCard
    ? <AgentPeekView {...props} /> : <AgentsSpaceView {...props} />,
    singleton: true, workspaceSource: 'agents', copyParams: (params) => ({ ...params }) })
  // 资料卡「资料」开的 Floating Panel(peekAgentProfile):主窗不动,面板里看紧凑资料;不进标签页,不进 Space 布局
  registerView({ type: AGENT_PEEK_VIEW, kind: 'page', displayName: () => translate('agentProfile.peek.view'), icon: Users, factory: (props) => <AgentPeekView {...props} />, singleton: true, forms: { main: true } })
  // 右栏视图(可关,可重开)
  registerView({ type: 'memory', kind: 'aux', displayName: () => app().tr('panel.tab.memory'), icon: BookOpen, factory: () => <MemoryPanelView />, singleton: true })
  registerView({ type: 'subchats', kind: 'aux', displayName: () => app().tr('panel.tab.subchats'), icon: MessageCircle, factory: () => <SubchatsView />, singleton: true })
  // 后台进程的输出(摘要栏「后台」卡点行 → Desk 里开;Desk 不收文件时开标签页)
  // 改动审阅页(任务概览「改动」卡的「审阅全部」→ Desk 宽格里开;Desk 不收文件时开标签页)
  registerView({ type: 'tangu-changes', kind: 'page', displayName: () => translate('changes.title'), icon: GitCompareArrows, factory: (props) => <ChangesView {...props} />, closable: true, singleton: false })
  registerView({ type: 'process-log', kind: 'page', displayName: () => translate('bg.view'), icon: Terminal, factory: (props) => <ProcessLogView {...props} />, closable: true, singleton: false })
  registerView({ type: 'session-files', kind: 'aux', displayName: () => app().tr('panel.tab.workspace'), icon: FolderOpen, factory: () => <SessionFilesView />, singleton: true })
  // 主区特殊视图(按需从侧栏打开,不进默认布局)。旧 'wechat' 视图已退役:恢复布局时未注册类型被引擎自动剔除。
  registerView({ type: 'agents-detail', kind: 'page', displayName: () => app().tr('special.agents.title'), icon: Bot, factory: () => <AgentsDetailSpecialView />, singleton: true })
  registerView({ type: 'workspace-detail', kind: 'page', displayName: () => app().tr('app.workspace'), icon: FolderOpen, factory: () => <WorkspaceDetailSpecialView />, singleton: true })
  // 已归档(12-19 方案 D):缺省以 Space 浮层(bare,卡面自己画)打开,可全屏成主区标签页。入口 = 侧栏列表末行 / 命令面板。
  registerView({ type: ARCHIVED_VIEW, kind: 'page', displayName: () => app().tr('sidebar.archived'), icon: Archive, factory: (v) => <ArchivedViewFactory leaf={v.leaf} surface={v.surface} />, singleton: true, forms: { main: true, bare: true } })
}
