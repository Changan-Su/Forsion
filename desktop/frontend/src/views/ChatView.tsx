import { useAgentVisibility } from '../tangu/agentVisibility'
/** 主区聊天 leaf：followActive 跟随侧栏；分屏 leaf 用 sessionId 固定会话。 */
import { Fragment, lazy, memo, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MutableRefObject, type ReactNode } from 'react'
import { AnimatePresence } from 'framer-motion'
import { ArrowDown, ChevronRight, CircleAlert, Clapperboard, Folder, History, SquarePen, MessageCircleQuestion, MessageSquare, Quote, Waypoints } from 'lucide-react'
import type { AgentConfig, UiMessage } from '../../../../tangu-agent/src/contracts/clientTypes'
import { appendReviewDraft, setDraftField, useDraftField } from './chat2/composerDrafts'
import type { FailedSend } from '../tangu/store/failedSend'
import { trackChatReadReceipt } from './chat2/chatReadReceipt'
import { useCreationDesk } from './chat2/useCreationDesk'
import { useKnownModeRenders, useModeRender } from './chat2/useModeRender'
import { isPluginModeId } from './chatModes'
import { EmptyModeCard, ModeCardSlot, useModeCardMount } from './chat2/ModeCards'
import { Composer2 } from './chat2/Composer2'
import { usePanelSession, type PanelSession } from './chat2/panelSession'
import { chatReadingKey, readChatPosition, trackChatReading, type ChatReadingController } from './chat2/chatReadingPosition'
import { agentEngineOf, agentEnginePlaceholder, agentEngineState, chatEngineOf } from '../tangu/agentEngine'
import { sessionAgentSlug } from '../../../../tangu-agent/src/contracts/sessionAgent'
import { AgentSelectStrip } from '../components/AgentSelectStrip'
import { displaySessionTitle, soloSessionTitle } from '../sessionTitle'
import { ProjectSelector } from '../components/ProjectSelector'
import { RunLocationPicker, useRunPickerVisible } from '../components/RunLocationPicker' // P1-K7a
import { useRemoteNewChatWorkspaces } from '../stores/newChatWorkspaces'
import { WorkspaceFilePreview } from '../components/WorkspaceFilePreview'
import { CreationContext, targetFor, WorksContext } from '../components/InlineFiles'
import { openWsFile } from './wsFileNav'
import { openNewChat, openSession, openTaskChat, rotateSolo, taskJumpLeaf, useDmTaskJump } from '../sessionNav'
import { TeamEditor } from '../components/TeamEditor'
import { postMuseFeedback, saveAgentScheduleEntry } from '../services/backendService'
import { runTaskCard } from './chat2/taskLanding'
import { NO_QUOTE_DRAFT, notesFor, quoteAdded, quoteNoted, quotesFor } from './chat2/quotes'
import { ReplyPopover } from './chat2/QuoteTile'
import { askOriginOf, insertReplyToNote } from './chat2/insertToNote'
import { windowKind, isDockWindow } from '../windowKind'
import { amadeusAvailable } from '../features/runtime'
import { resolveDeskPath } from '../stores/deskPlan'
import { useDeskAcceptsFiles } from '../amadeus/plugins/deskCompanion'
import { ToolCardDeskVisible, ToolCardDeskContext, toolCardDeskFor, toolCardDeskFits } from '../components/PluginToolCard'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { EditorialMessage, type MessageHandlers, type PendingSend } from './chat2/EditorialMessage'
import { EditBubble } from './chat2/EditBubble'
import { expandUserFold } from './chat2/UserFold'
import { ApprovalTray, DeckPill, useDeckPresence, type DeckItem } from './chat2/ApprovalTray'
import { pendingCreationCardsOf, pendingHumanCardsOf, pendingTaskCardsOf, tasksOf, useTaskHandledVersion } from './chat2/pendingTasks'
import { useHumanAckVersion } from '../components/HumanUpdateCard'
import { creationCardsSupported, useSessionCreation } from './chat2/CreationCards'
import { TodoList } from '../components/InquiryCard'
import { useMusePendingApprovals, useMusePendingTodos } from './chat2/MuseDm'
import { useMusePendingCards } from './chat2/MuseCards'
import { APPROVAL_UPDATE_OPEN, BACKGROUND_UPDATE_OPEN, INQUIRY_UPDATE_OPEN, pendingPromptsOf } from './chat2/approvalQueue'
import { userWordsOf } from './chat2/machineRows'
import { isContinuationRow, type TurnResumeReason } from '../../../../tangu-agent/src/contracts/turnResume'
import { turnHasOutput } from './chat2/continueTurn'
import { CHILD_UPDATE_OPEN, ChildFromLine, ChildSessionsPill, SESSION_MESSAGE_OPEN, childIdsOf } from './chat2/ChildSessions'
import { VideoStrip } from './chat2/VideoCards'
import { useModeSide } from './chat2/modeSide'
import { useModeDesk } from './chat2/modeDesk'
import { CHAT_TOP, pendingVideoCardsOf, useInView, useVideoTicketDriver } from './chat2/videoTickets'
import { TicketsInModeView, TicketsInStoryboard, VideoTickets } from './chat2/VideoCards'
import { SessionPeekHost } from '../components/ChatWikiLink'
import { RunStatsLine } from './chat2/RunStatsLine'
import { SessionTraceLines, useSessionTraces } from '../components/SessionTraces'
import { SessionOpening } from '../components/SessionOpening'
import { ExtraFolders } from '../components/ExtraFolders'
import { inRunWindow } from '../stores/runStats'
import { EmptyState2 } from './chat2/EmptyState2'
import { useSessionHistory } from './useSessionHistory'
import { MuseStarters } from './chat2/MuseStarters'
import { freshCenterOn, startersPlace } from './chat2/freshLayout'
import { NEW_CHAT_DRAFT } from './chat2/composerDrafts'
import { FloatingToc } from './chat2/FloatingToc'
import { PullReview, ReviewContext } from './chat2/PullReview'
import type { ReviewTarget } from './chat2/pullReviewModel'
import { TaskSummary } from './chat2/TaskSummary'
import { useChatPageMenu } from './chat2/chatPageMenu'
import { useChangeTrailDriver } from './chat2/changeTrail'
import { BgStrip } from './chat2/BackgroundProcs'
import { useApp, activeChatModelId, noteTypedWhileStarting } from '../stores/appStore'
import { stickyDefaults, withAmadeusWorkspace, applyPreset } from '../../../../tangu-agent/src/contracts/sessionDefaults'
import { newSessionPreset, amadeusLandingRoot, type QueueItem } from '../tangu/store/tanguSlice'
import { settleModes } from '../stores/projectSettings'
import { currentPlatform } from '../services/agentRunService'
import { hasChatRef, readChatRefs } from '../components/chatDragRef'
import { getView, useNativeChromeInstalled, useWorkspace, useSpaceStore, UI_MODE, IS_VIEW_WINDOW, Skeleton, scrollToElement, cancelScrollToElement, SCROLL_TO_ELEMENT_EVENT, useViewModes, ViewHead, inSingleColumnShell, useWideLayout } from '@lcl/engine'
import { useTranscriptWindow } from './chat2/useTranscriptWindow'
import { useTailFirst } from './chat2/useTailFirst'
import { sessionRow } from './chat2/sessionTree'
import { useResettableState } from './chat2/useResettableState'
import { OperationContext, OperationPanel } from './chat2/OperationCard'
import { AgentDesk, DeskCard, useDeskHome } from './chat2/AgentDesk'
import { DeskSwitch, HumanDeskCard, HumanDeskPanel, HumanDeskSideCard, useHumanLiveChip } from './chat2/HumanDesk'
import { HistorianStatus } from './chat2/HistorianStatus'
import { registerChatRight } from '../tangu/chatRight'
import { SummarySlot, useSummaryOwner } from './chat2/SummaryView'
import { DeskChip, SummaryMovedHint, useDeskChip, useSummaryMovedHint } from './chat2/SummaryChips'
import { SUMMARY_VIEW, revealSummary, useSummaryHost, useSummaryInFront } from '../stores/summaryHost'
import { TeamStatus } from './chat2/TeamDesk'
import { ChildChatPanel, SubChatStatus } from './chat2/ChildChatPanel'
import { openBtw, quoteInMainChat } from './chat2/btwStore'
import { registerPeekHost, useChildChat } from '../stores/childChatStore'
import { ChatCanvas, armCanvasEnter, chatAnchor, useCanvasKids, useChatCanvasPref, type CanvasAnchor } from './chat2/ChatCanvas'
import { TeamSummary } from './chat2/TeamSummary'
import { finishedReplyCount, tailTodoOf } from './chat2/tailTodo'
import { hasFacts, summarizeTask } from './chat2/taskFacts'
import { openOf, useSummaryOpen } from './chat2/summaryOpen'
import { registerMessages, useI18n } from '../i18n'
import { effectiveTtsConfig, speakMessage, stopSpeaking, subscribeTts, ttsState, type TtsState } from '../services/ttsService'
import { accountStorageId, focusTarget, homeTarget, isPhoneRef, refForSession, sameRef, targetForSession, useComposerRef, useEngineFocus } from '../services/engine/targets'
import { skillPinScope, useScopedSkills } from './chat2/useScopedSkills'
import type { ViewProps } from '@lcl/engine/types'
import { useShallow } from 'zustand/react/shallow'
import { createStore, useStore, type StoreApi } from 'zustand'
import './chat2/chat2.css'
import { ViewSelectionBar } from '../components/selectionBar/ViewSelectionBar'
import { usePageStore } from '../amadeus/store/pageStore'
import { useCodeStudio } from '../stores/codeStudioStore'
import { projectName } from './coding/studioModel'
import './coding/studioMessages'
import { selectableChatModels } from './chatModelCatalog'
import { llmRetryLine, llmRetryErrorTail } from './chat2/llmRetryLine'
import { useChatWaitDetailsEnabled } from '../chatWaitDetails'
import { QuotaAdvisoryBanner } from '../components/QuotaAdvisoryBanner'
import { TargetHealthNotice, useComposerReady, useComposerStarting, useTargetComposerPlaceholder } from '../components/TargetHealthNotice'
import { agentName, agentNames } from '../agentName'
import { ProfileCard, type ProfileCardOpen } from './chat2/ProfileCard'
import { CHAT_TOPIC_PREFIX, isAgentDm, dmTimeRows, useDmTagSync, useDmTags, useDmTopics } from './chat2/dm'
import { QuotaPauseLine } from './chat2/QuotaPauseLine'
import { DmContactBar, DmEmpty, DmHero, DmTimeRow, jumpToTopic, useDmNativeChrome } from './chat2/DmParts'
import { continuations } from './chat2/parts/chatParts'
import { effectiveApproval } from './chat2/approvalModes'
import { ConfirmDialog } from '../amadeus/components/Dialogs'
import { speakerOf } from './chat2/profileCardModel'
import { mentionAgentIn } from './chat2/mentionAgent'
import { XyraSnowman } from './chat2/XyraSnowman'
import { snowmanOn } from './chat2/xyraSnowmanClock'
import type { ProfileOpener } from './chat2/EditorialMessage'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { tanguCount } from '../tangu/telemetry'

const EMPTY_MESSAGES: UiMessage[] = []
const EMPTY_CONFIG: AgentConfig = {}
const EMPTY_FAILED: FailedSend[] = []
const EMPTY_USAGE: { ctx: number; base: number; live: number; runCost?: number; costLimit?: number } = { ctx: 0, base: 0, live: 0 }
const EMPTY_STEER: QueueItem[] = []
const EMPTY_STRS: string[] = []
/** 列表里不画的消息:团队总结(单独挂尾部)与只有工作占位、没东西可看的成员气泡。 */
const isHiddenInList = (m: UiMessage): boolean =>
  !!m.teamSummary || (!!m.work && !m.content && !m.error && !m.approvals?.length && !m.inquiries?.length)

/** 侧边拼接面板递来的那扇 App 窗口(leaf params 是不透明数据,逐字段挑)。 */
function appRefOf(raw: unknown): { app: string; bundleId?: string; pid: number; windowId: number; title: string } | null {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
  if (!r || typeof r.pid !== 'number' || typeof r.windowId !== 'number') return null
  return { app: String(r.app ?? ''), bundleId: typeof r.bundleId === 'string' ? r.bundleId : undefined, pid: r.pid, windowId: r.windowId, title: String(r.title ?? '') }
}

/** 「回到底部」键自己管显隐。它在滚动起手的那一下翻转;原来是 ChatView 的 state,翻一次就把整段对话的每条消息
 *  重渲一遍(2026-10-11 实测:中端手机速度下每次滑动起手顿约 150ms)。ChatView 只握一个写入口(`setter`),不随它重渲。 */
function JumpToBottom({ setter, title, replies, onClick }: { setter: MutableRefObject<(show: boolean) => void>; title: string; replies: number; onClick: () => void }) {
  const { t } = useI18n()
  const [show, setShow] = useState(false)
  // 借 Comma:离开底部那一刻记下回答条数,之后新落下的整条回答(用户自己的不算)写在键上,变成「↓ N 条新消息」
  const base = useRef(replies)
  const latest = useRef(replies)
  latest.current = replies
  setter.current = (next) => setShow((prev) => { if (next && !prev) base.current = latest.current; return next })
  if (!show) return null
  const n = Math.max(0, replies - base.current)
  return (
    <button className={`jump-bottom t2-jump${n ? ' t2-jump--count' : ''}`} title={title} onClick={onClick}>
      <ArrowDown size={n ? 14 : 16} />
      {n > 0 && <span>{t(n === 1 ? 'chat.newMessage' : 'chat.newMessages', { n })}</span>}
    </button>
  )
}

// 额度请求跟随视图。切页换落点、滚动离开末尾都只需刷新这一条提示。
type QuotaTail = { host: HTMLDivElement | null; atTail: boolean }
function ChatQuota({ tail, visible, ...props }: ComponentProps<typeof QuotaAdvisoryBanner> & { tail: StoreApi<QuotaTail> }) {
  const { host, atTail } = useStore(tail)
  return <QuotaAdvisoryBanner {...props} tailHost={host} atTail={atTail} visible={!!host && visible} />
}

/** 划线所在的那条回答(EditorialMessage 根节点 id = tocmsg-<消息 id>);不在某条回答里 → undefined(引擎挂到最近一条回答)。 */
function selectedMessageId(): string | undefined {
  const node = window.getSelection()?.anchorNode
  const el = node instanceof Element ? node : node?.parentElement
  const id = el?.closest('.t2-asst[id^="tocmsg-"]')?.id
  return id ? id.slice('tocmsg-'.length) : undefined
}

/** 划线在画布卡 / 阅读栏里:那张卡是哪个会话的(卡 key = `${会话 id}:${提问 id}`)。分支卡上的消息 id 是复制出来的,顺便问得挂在它自己的会话上。 */
function selectedCanvasSessionId(): string | undefined {
  const node = window.getSelection()?.anchorNode
  const el = node instanceof Element ? node : node?.parentElement
  const d = el?.closest<HTMLElement>('[data-cv-node], [data-cv-read]')?.dataset
  const k = d?.cvNode ?? d?.cvRead
  return k?.includes(':') ? k.slice(0, k.indexOf(':')) : undefined
}

/** 失败行 / 右栏失败卡的「重试」(走查续六 6.3)只送一次:删消息到新 run 起来之间 running 还没置上,连点或两处各点一下
 *  会排两次 /retry,第二次把第一次的回答删掉重跑(Codex 评审)。run 起来或 30 秒后放开。
 *  「继续生成」共用这一把闸:续写和重试同时点下去,后到的那个不许再发。没发出去(返回 false)当场放开。 */
const retrying = new Set<string>()
function retryOnce(sid: string | null | undefined, act: 'retry' | 'continue' = 'retry', reason?: TurnResumeReason, expectedTail?: string): void {
  if (!sid || retrying.has(sid)) return
  retrying.add(sid)
  const done = (): void => { retrying.delete(sid); off(); clearTimeout(timer) }
  const off = useApp.subscribe((s) => { if (s.runningBySession[sid]) done() })
  const timer = setTimeout(done, 30_000)
  const st = useApp.getState()
  void (act === 'continue' ? st.continueRun(sid, reason ? { reason } : undefined) : st.retry(sid, undefined, expectedTail)).then((ok) => { if (!ok) done() }, done)
}

const NO_VIDEOS: DeckItem[] = []
const NO_KID_MESSAGES: Array<UiMessage[] | undefined> = []

registerMessages({
  'chat.panel.resume': { zh: '继续', en: 'Resume' },
  'chat.panel.draft': { zh: '草稿', en: 'Draft' },
  'chat.panel.new': { zh: '新会话', en: 'New session' },
})

function CompanionChat({ leaf, params }: ViewProps) {
  const panel = usePanelSession()
  const watchRuns = useApp(s => s.activeId !== panel.activeId)
  return <ChatSession key={panel.key} leaf={leaf} params={params} activeId={panel.activeId} panel={panel}
    studioChat={false} inCodingSpace={false} watchRuns={watchRuns} />
}

export function ChatView(props: ViewProps) {
  const { leaf, params } = props
  if (leaf.type === 'chat-panel' && !params.childSurface && !params.miniSurface && !params.readOnly && !params.studio && !params.modeLock) {
    if (typeof params.sessionId === 'string' && params.sessionId) {
      return <LinkedChat {...props} params={{ ...params, followActive: false }} />
    }
    if (params.followActive !== false) return <CompanionChat {...props} />
  }
  return <LinkedChat {...props} />
}

function LinkedChat({ leaf, params: leafParams }: ViewProps) {
  // 动态里点开的回复卡:不接管右栏摘要,分支 / 顺便问这些要另开一栏的入口收起来。
  // 只在链接预览层里生效:同一组参数落到主区或分屏时按普通会话走。
  const params = useMemo<ViewProps['params']>(() => leaf.preview && leafParams.replyCard ? { ...leafParams, miniSurface: true, childSurface: true } : leafParams, [leaf.preview, leafParams])
  const globalActiveId = useApp(state => state.activeId)
  const followActive = params.followActive !== false
  // Saved Coding layouts predate the studio param; the active Space supplies the same scope.
  const inCodingSpace = useSpaceStore(state => state.activeSpaceId === 'coding')
  const studioChat = followActive && (!!params.studio || inCodingSpace)
  const pinnedSessionId = typeof params.sessionId === 'string' ? params.sessionId : null
  const behindCode = useWorkspace(state => state.mainTabs.some(tab => tab.active && tab.type === 'code-studio'))
  const preceding = useRef(globalActiveId)
  if (!behindCode || studioChat) preceding.current = globalActiveId
  const activeId = followActive ? preceding.current : pinnedSessionId
  // 固定分屏只关心自己是否需要轮询，其余会话之间切换时正文和输入框都不用重画。
  const watchRuns = !!params.miniSurface || activeId !== globalActiveId
  return <ChatSession leaf={leaf} params={params} activeId={activeId} studioChat={studioChat} inCodingSpace={inCodingSpace} watchRuns={watchRuns} />
}

const ChatSession = memo(function ChatSession({ leaf, params, activeId, studioChat, inCodingSpace, watchRuns, panel }: ViewProps & {
  panel?: PanelSession
  activeId: string | null; studioChat: boolean; inCodingSpace: boolean; watchRuns: boolean
}) {
  const { t } = useI18n()
  const showWaitDetails = useChatWaitDetailsEnabled()
  const childSelections = useChildChat((state) => state.selected)
  const [raiseTeam, setRaiseTeam] = useState(false)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const [quotaTail] = useState(() => createStore<QuotaTail>(() => ({ host: null, atTail: true })))
  const setQuotaTailHost = useCallback((host: HTMLDivElement | null) => quotaTail.setState({ host }), [quotaTail])
  const streamingNodeRef = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)
  // Following pauses while the user presses anything in the transcript or works inside a card that opts in
  // ([data-follow-hold], e.g. Intelligent UI): what they are operating must not slide away under them (#1090 07a).
  // A pause never turns following off; only an upward gesture does. It ends on release, when focus leaves the card
  // (a card's own follow-up button lets go of it), or when the window loses focus, and then catches up.
  const followHold = useRef({ pointer: false, focus: false })
  const readingPosition = useRef<ChatReadingController | null>(null)
  const ownerSpace = useRef(useSpaceStore.getState().activeSpaceId).current
  const isActiveSpace = useSpaceStore(state => state.activeSpaceId === ownerSpace)
  const tabInFront = useWorkspace(state => state.mainTabs.find(tab => tab.id === leaf.id)?.front ?? true)
  const activityChat = leaf.type === 'activity-chat'
  // 回复卡和动态页面里的聊天都是「回一句」:发出去之前草稿留着,引用跟着会话走,关掉再开还在。
  // 未读不跟这个走:动态页面里不算读过,开卡算读过(下面的 preserveUnread 只看 activityChat)
  const activityReply = activityChat || !!(leaf.preview && params.replyCard)
  const followActive = !panel && params.followActive !== false
  const inAmadeusSpace = useSpaceStore(state => state.activeSpaceId === 'amadeus')
  const studioRoot = useCodeStudio(state => studioChat ? state.activeProject : null)
  // 手机的「⋯」只装这一页的事:主区的对话页把这条对话的动作交给外壳(右栏里的对话面板、子会话没有)
  // P1-K6:输入框对着的那台是「我的电脑」且没连上 → 「等待那台连上」;S4 起按本会话所在的那台(空白新对话 = 焦点)
  const targetPlaceholder = useTargetComposerPlaceholder(activeId)
  const composerTargetReady = useComposerReady(activeId)
  const composerStarting = useComposerStarting(activeId)
  const runPickerOn = useRunPickerVisible() // P1-K7a:「在哪运行」有得选(Chat 模式据此多出那一栏;桌面 Work 模式的药丸恒在)
  const remoteWs = useRemoteNewChatWorkspaces() // 桌面:运行位置在别的电脑上 → 项目药丸列那台的项目
  // 历史在拉:空消息 ≠ 空会话 —— 拉取期间显示会话骨架屏,别把有消息的会话先亮成空状态(EmptyState2)。
  const historyLoading = useApp((state) => !!(activeId && state.historyLoading[activeId]))
  const s = useApp(useShallow((state) => ({
    activeSession: sessionRow(state.sessions, activeId) ?? sessionRow(state.archivedSessions, activeId) ?? null,
    activeMessages: (activeId && state.messagesBySession[activeId]) || EMPTY_MESSAGES,
    failedSends: (activeId && state.failedBySession[activeId]) || EMPTY_FAILED,
    activeRun: activeId ? state.runningBySession[activeId] : undefined,
    runStats: (activeId && state.runStatsBySession[activeId]) || null,
    historianEnabled: state.specialEnabled.historian,
    execConfig: (activeId && state.configBySession[activeId]) || EMPTY_CONFIG,
    activeUsage: (activeId && state.usageBySession[activeId]) || EMPTY_USAGE,
    activeCtxInfo: (activeId && state.ctxInfoBySession[activeId]) || null,
    isGroupVoting: !!(activeId && state.groupVoting[activeId]),
    llmRetry: (activeId && state.llmRetryBySession[activeId]) || null,
    compacting: activeId ? state.compactingBySession[activeId] : undefined,
    cfg: state.cfg,
    authInfo: state.authInfo,
    desktopConfig: state.desktopConfig,
    modelsResp: state.modelsResp,
    newChatWs: state.newChatWs,
    newChatCfg: state.newChatCfg,
    newChatModel: state.newChatModel,
    sessionMode: state.sessionMode,
    setSessionMode: state.setSessionMode,
    pendingDraft: state.pendingDraft,
    setPendingDraft: state.setPendingDraft,
    pendingShare: state.pendingShare,
    takePendingShare: state.takePendingShare,
    pendingChatQuote: state.pendingChatQuote,
    clearPendingChatQuote: state.clearPendingChatQuote,
    draftRefs: state.draftRefs,
    appendRefs: state.appendRefs,
    clearDraftRefs: state.clearDraftRefs,
    queuePaused: !!(activeId && state.runControlBySession[activeId]?.paused),
    steerPending: (activeId && state.steerPendingBySession[activeId]) || EMPTY_STEER,
    steerSent: (activeId && state.steerSentBySession[activeId]) || EMPTY_STRS,
    steerRestore: (activeId && state.steerRestoreBySession[activeId]) || null,
    jumpTarget: state.jumpTarget,
    clearJumpTarget: state.clearJumpTarget,
    withdrawSteer: state.withdrawSteer,
    steerNow: state.steerNow,
    clearSteerRestore: state.clearSteerRestore,
    engines: state.engines,
    engineCaps: state.engineCaps,
    agentDefs: state.agentDefs,
    agentAvatars: state.agentAvatars,
    defaultAgentSlug: state.defaultAgentSlug,
    skillsList: state.skillsList,
    connState: state.connState,
    filePreview: state.filePreview,
    toast: state.toast,
    editUserMessage: state.editUserMessage,
    regenerate: state.regenerate,
    branchFromMessage: state.branchFromMessage,
    rewindTo: state.rewindTo,
    decideApproval: state.decideApproval,
    answerInquiry: state.answerInquiry,
    setFilePreview: state.setFilePreview,
    setNewChatCfg: state.setNewChatCfg,
    selectSessionAgent: state.selectSessionAgent,
    workspaces: state.workspaces,
    setNewChatWs: state.setNewChatWs,
    addLocalWorkspace: state.addLocalWorkspace,
    cloneGitProject: state.cloneGitProject,
    addCloudProject: state.addCloudProject,
    setSessionModel: state.setSessionModel,
    setSessionEngineModel: state.setSessionEngineModel,
    setSessionThinking: state.setSessionThinking,
    setSessionFast: state.setSessionFast,
    setDefaultModel: state.setDefaultModel,
    setModelContextWindow: state.setModelContextWindow,
    setSessionMaxIterations: state.setSessionMaxIterations,
    setSessionPlanMode: state.setSessionPlanMode,
    setSessionNoChildSessions: state.setSessionNoChildSessions,
    voiceOnByAgent: state.voiceOnByAgent,
    setVoiceMode: state.setVoiceMode,
    setSessionGroup: state.setSessionGroup,
    newSession: state.newSession,
    openSettings: state.openSettings,
    setExecConfig: state.setExecConfig,
    send: state.send,
    stop: state.stop,
    compact: state.compact,
  })))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const jumpSetter = useRef<(show: boolean) => void>(() => {})
  const setShowJump = useCallback((show: boolean): void => {
    jumpSetter.current(show)
    if (quotaTail.getState().atTail === show) quotaTail.setState({ atTail: !show })
  }, [quotaTail])
  // 输入框上方的引用卡,可挂多段;只在挂它们的那个会话里显示、发送(归属见 quotes.ts 的 QuoteDraft)
  const localQuotes = useState(NO_QUOTE_DRAFT)
  const draftKey = panel?.draftKey ?? activeId ?? NEW_CHAT_DRAFT
  const sessionQuotes = useDraftField(draftKey, 'quoteDraft')
  const [quoteDraft, setQuoteDraft] = activityReply || panel ? sessionQuotes : localQuotes
  const quoteSid = activeId ?? null
  const quotes = quotesFor(quoteDraft, quoteSid)
  const quoteNotes = notesFor(quoteDraft, quoteSid)
  // 划选「引用」先弹的就地回复框(选中的字 + 选区位置;收起选区后照样知道开在哪)
  const [replyAt, setReplyAt, closeReply] = useResettableState<{ text: string; rect: { left: number; top: number; bottom: number } } | null>(null)
  useEffect(closeReply, [quoteSid, closeReply])
  const [refDrop, setRefDrop] = useState(false) // 工作区条目拖到聊天区上方(整块高亮)
  const childSession = useChildChat((state) => activeId ? state.sessions[activeId] : undefined)
  const activeSession = s.activeSession || childSession
  const activeModel = (s.modelsResp?.models || []).find((m) => m.id === (activeSession?.model_id || s.cfg.modelId || s.modelsResp?.defaultModelId || '')) || null
  // 切模型后 SSE 重放会把 setSessionModel 清掉的旧 context_info 复活——事件带的 modelId 与当前
  // 会话模型不一致就视同没有(老引擎事件不带 modelId → 放行,保持兼容)
  const activeCtxInfo = s.activeCtxInfo && (!s.activeCtxInfo.modelId || !activeModel || s.activeCtxInfo.modelId === activeModel.id) ? s.activeCtxInfo : null
  const activeUsage = s.activeUsage
  const activeMessages = s.activeMessages
  // 「↓ N 条新消息」:只数画出来、已经说完的回答(在跑的空气泡、成员占位、团队总结、系统行都不算)
  const replyCount = useMemo(() => finishedReplyCount(activeMessages, isHiddenInList), [activeMessages])
  // 画到流里的那一段(长会话先是末尾几条、空闲时往上补,见 useTailFirst;桌面与网页 10-16 起也这样,原来只有手机);
  // 数据层的判断仍看活跃尾部。搜索和阅读位置按消息 id 加载附近的一页。
  const readingKey = activeId ? chatReadingKey(ownerSpace, leaf.id, activeId, s.execConfig.engineId) : ''
  const savedReading = useMemo(() => readingKey ? readChatPosition(readingKey) : undefined, [readingKey])
  const taskJump = useDmTaskJump((x) => {
    if (!x.target || x.target.sessionId !== activeId) return null
    const owner = taskJumpLeaf(activeId) // 同一段私聊开在几块聊天里时只让一块去跳
    return owner && owner !== leaf.id ? null : x.target
  })
  const jumpId = s.jumpTarget?.sessionId === activeId ? s.jumpTarget?.messageId : undefined
  const restore = useMemo(() => ({ done: false, id: !savedReading?.follow ? savedReading?.messageId?.replace(/^tocmsg-/, '') : undefined }), [readingKey, savedReading])
  const restoreId = restore.done ? undefined : restore.id
  const transcript = useTranscriptWindow(activeId, activeMessages, jumpId || restoreId, chatScrollRef, stickToBottom)
  useEffect(() => {
    if (jumpId || (!transcript.awaiting && !historyLoading)) restore.done = true
  }, [restore, jumpId, transcript.awaiting, historyLoading])
  const singleColumnShell = inSingleColumnShell()
  const wideLayout = useWideLayout(singleColumnShell)
  const deferFirstBatch = singleColumnShell && !wideLayout
  const shownMessages = useTailFirst(transcript.rows, activeId || null, !restoreId && !jumpId && !transcript.browsing, deferFirstBatch)
  const waitingForTail = deferFirstBatch && activeMessages.length > 0 && shownMessages.length === 0
  // 运行中发出、Agent 还没读到的插话:按下 Enter 就画进对话末尾(像 Codex / Claude 那样「发出去了」),不再挂在输入框上方排队。
  // 引擎读到时 turn_boundary 带回**同一个 id** 的用户消息,插在收尾那段之后 —— 和这里的位置一样,同 key 原地转正、不重挂。
  // 画布模式没有这条流,等待区照旧留在输入框上方(Composer2 steerInline)。
  const [recallSteer, setRecallSteer] = useState<string | null>(null)
  const pendingSend = useMemo(() => {
    const list = s.steerPending
    const msgs: UiMessage[] = list.map((p) => ({ id: p.id, role: 'user', content: p.text, attachments: p.attachments, status: 'done', timestamp: 0 }))
    const props = new Map<string, PendingSend>(list.map((p, i) => [p.id, {
      local: !!p.localOnly,
      paused: !!p.localOnly && s.queuePaused,
      hint: i === list.length - 1,
      // 撤回交给输入框做(和 ↑ 同一条路:文字接回草稿前面,不顶掉打了一半的字)
      onWithdraw: () => setRecallSteer(p.id),
      onSteerNow: p.localOnly || !activeId ? undefined : () => { void useApp.getState().steerNow(activeId) },
    }]))
    return { msgs, props }
  }, [s.steerPending, s.queuePaused, activeId])
  // 分支里最后一条做完的回答带「带回这里」:作为引用挂进来源那一支的输入框(由用户发,agent 不往别的支写)
  const bringBackTo = activeSession?.fork_message_id ? (activeSession.fork_session_id || activeSession.parent_session_id || null) : null
  const bringBackMsgId = bringBackTo && !params.childSurface ? [...activeMessages].reverse().find((m) => m.role === 'assistant' && m.status === 'done')?.id : undefined
  const bringBack = (text: string): void => {
    if (!bringBackTo) return
    const st = useApp.getState()
    const target = st.sessions.find((x) => x.id === bringBackTo) || st.archivedSessions.find((x) => x.id === bringBackTo)
    openSession(bringBackTo)
    quoteInMainChat(text)
    s.toast(t('chat.bringBack.done', { title: displaySessionTitle(target?.title, t) }))
  }
  const pendingApprovals = useMemo(() => pendingPromptsOf(activeMessages), [activeMessages])
  const pendingCountRef = useRef(0)
  const pendingPlans = useMemo(() => {
    if (!pendingApprovals.some(item => item.kind === 'plan')) return 0
    return activeMessages.reduce((count, m) => count + (m.planProposal ? m.inquiries?.filter(q => q.status === 'pending' && q.kind === 'plan').length || 0 : 0), 0)
  }, [pendingApprovals, activeMessages])
  const running = !!s.activeRun
  // 每轮改了哪些文件(回执 / 改动卡共用):这里拉一次,回执只订阅自己那份,流式时不打扰已经 memo 的消息
  useChangeTrailDriver(activeId, activeMessages, !!running)
  // 对话末尾的卡片堆(10-23 方案「待确认卡片」B):挡着 agent 的在前,还在等你选的任务卡垫底
  const taskHandledV = useTaskHandledVersion()
  // Muse 私聊里它提的待办:引擎确认还 pending 的才进卡片堆
  const cardRows = transcript.cardRows
  const museTodoIds = useMemo(() => cardRows.filter((m) => m.origin === 'proactive:todo').flatMap((m) => tasksOf(m).map((c) => c.todo || '')).filter(Boolean).join(','), [cardRows])
  const musePendingTodos = useMusePendingTodos(museTodoIds, taskHandledV)
  const pendingTasks = useMemo(() => (activeId ? pendingTaskCardsOf(cardRows, activeId, Date.now(), musePendingTodos) : []), [cardRows, activeId, taskHandledV, musePendingTodos])
  // 协作请求卡(Agent 改了协作说明)与作品卡也是交互卡片(10-23 用户定):没处理的进卡片堆,垫在任务卡后面
  const humanAckV = useHumanAckVersion()
  const pendingHuman = useMemo(() => (activeId ? pendingHumanCardsOf(cardRows) : []), [cardRows, activeId, humanAckV])
  const sessionInCreation = useSessionCreation(activeId ?? undefined).inCreation
  // 视频确认卡:单子在引擎里,这里读列表、算每张画在哪条消息下面
  const videos = useVideoTicketDriver(activeId, cardRows, !!running, childIdsOf)
  const allPendingVideos = useMemo(() => pendingVideoCardsOf(videos), [videos])
  // 建单时还没有回答的片子画在对话最前面;一句话都没有的对话也画。没翻到头时不画:那时「前面没有回答」只是没加载
  const topVideos = !!activeId && !transcript.hasEarlier && !waitingForTail && [...videos.places.values()].includes(CHAT_TOP)
  const pendingCreations = useMemo(() => (activeId && creationCardsSupported() && !sessionInCreation ? pendingCreationCardsOf(cardRows, activeId) : []), [cardRows, activeId, taskHandledV, sessionInCreation])
  // 对话末尾那一行任务清单:只放这一轮的(在跑那条回答自己的;没在跑时最后一条回答还没做完的),其余几份在各自回答里收成一行。见 tailTodo.ts
  const tailTodo = useMemo(() => tailTodoOf(activeMessages, running, isHiddenInList), [activeMessages, running])
  // 团队总结只画最新那份,画在它在对话里的位置(原来钉在末尾:新一轮在出的回答上面压着上一轮的总结,翻到旧页也挂在页底)
  const latestSummaryId = useMemo(() => { for (let i = shownMessages.length - 1; i >= 0; i--) if (shownMessages[i].teamSummary) return shownMessages[i].id; return null }, [shownMessages])
  const execConfig = s.execConfig
  // Vault 切换会即时重算 Project 列表与系统工作根;不能只在 s.workspaces() 里 getState 快照,
  // 否则 appStore 本身没变化时 React 不会重渲染选择器。
  const amadeusRoot = usePageStore((state) => state.vaultRoot)
  // 会话在别的电脑上(桌面作为调用方):这台电脑的笔记库 / 文件夹都不属于它的工作范围,也不许把本机路径写进那台的会话配置
  const { hidden } = useAgentVisibility(raiseTeam ? s.agentDefs : undefined, activeId)
  const sessionRef = useComposerRef(activeId)
  const sessionElsewhere = sessionRef.kind === 'unit'

  // 主区划线后交给侧栏的引用可能先于 chat-panel 挂载；目标承载一出现就消费，其他 ChatView 不碰。
  useEffect(() => {
    const pending = s.pendingChatQuote
    if (!isActiveSpace || !pending || pending.targetType !== leaf.type) return
    setQuoteDraft((prev) => quoteAdded(prev, quoteSid, pending.text))
    s.clearPendingChatQuote(pending.seq)
  }, [isActiveSpace, leaf.type, quoteSid, s.pendingChatQuote, s.clearPendingChatQuote])

  // 在 Amadeus 里呼出的空白新对话:没显式选项目时落在笔记库 —— 药丸与 cwd 显示的必须是 send() 真会用的那个落点(同读 amadeusLandingRoot)。
  const landingRoot = inAmadeusSpace && amadeusRoot ? amadeusLandingRoot() : null
  const mvCfg: AgentConfig = withAmadeusWorkspace(activeId
    // 已有会话:配置未加载完(execMode 缺失)时按 project_path 兜底判 host/sandbox,避免加载窗口内
    // 拖文件误走 25MB 上传;配置一旦到达(含用户显式选的 sandbox)即以 execConfig 为准。
    ? (execConfig.execMode ? execConfig : {
        execMode: activeSession?.project_path ? 'host' : 'sandbox',
        approvalMode: 'auto-edit',
        cwd: activeSession?.project_path || undefined,
        ...execConfig,
      })
    // 空态:药丸显示的必须是这条消息**实际会用**的档位 —— 即 stickyDefaults(上次用的),
    // 否则会出现「显示自动编辑、发出去却是全自动」的错位。
    : (() => {
        // 模式先于工作区:chat 会话恒 sandbox + 无根(方案 §2.1 接缝 0),与 send() 的建会话规则同源(newSessionPreset)。
        const preset = newSessionPreset(s.sessionMode, s.newChatWs, currentPlatform())
        const cloud = preset === 'chat' || s.newChatWs?.kind === 'cloud' || s.newChatWs?.kind === 'rootless'
        // settleModes:与建会话同一口径结算 Ultra(草稿换了云端 / 引擎 / 团队,或 Agent 自带非 max 档,药丸就不显示 Ultra)与「团队模式下没有计划模式」
        return settleModes(applyPreset({
          execMode: cloud ? 'sandbox' : 'host',
          ...stickyDefaults(s.desktopConfig, !cloud, preset, s.newChatCfg.agentSlug || s.defaultAgentSlug),
          ...s.newChatCfg,
          // 排在草稿之后:改审批档会把当时显示的 cwd 抄进草稿,之后换了项目 / 换了库它就是旧的;send() 建会话时同样以落点为准。
          cwd: cloud ? undefined : (s.newChatWs?.path || landingRoot || undefined),
        }, preset) as AgentConfig)
      })(), sessionElsewhere ? null : amadeusRoot) // 别的电脑上的会话 / 草稿:这台电脑的笔记库不并进它的工作范围
  // `/` 技能选择器:本地项目再叠上那个项目的技能(.claude/skills 等),按会话 / 落点单独拉,不写回全局 skillsList。
  // 已有会话按 sessionId;空白新对话(与主页共用同一份新对话草稿)按这条消息真会落的目录(mvCfg.cwd;云端 / chat 预设为空)。
  const blankProject = !activeId && mvCfg.execMode === 'host' ? (mvCfg.cwd || null) : null
  // 插件模式点名的卡:课题条(对话 / 画布切换那一行居中);空会话卡在 EmptyState2 里由 EmptyModeCard 自己挂卸。内置模式都是 null。
  const modeRender = useModeRender(activeId)
  // 生成单放哪:模式声明了 composer.ticket 的放输入区上方,其余在对话末尾的卡片堆
  const videosAbove = modeRender.composer?.ticket === 'above'
  const viewShowsTicket = useInView(activeId)
  const videosInView = modeRender.composer?.ticket === 'view' && viewShowsTicket
  const modeList = useApp(state => state.pluginModes)
  const registered = useKnownModeRenders()
  const learning = registered.find(m => m.id === 'plugin:study/study' && m.empty)
  const entry = modeList.find(m => m.id === learning?.id)
  const showEntry = !!learning && !params.miniSurface && !studioChat && modeRender.modeId === 'task' && activeMessages.length === 0 && mvCfg.execMode === 'host'
  useEffect(() => { if (showEntry) void useApp.getState().refreshPluginModes?.() }, [showEntry, activeId])
  const subjectCard = useModeCardMount(modeRender.head?.kind === 'subject' ? modeRender.head.card : null, activeId, mvCfg.cwd)
  const focusNow = useEngineFocus((f) => f.ref)
  const skillTarget = useMemo(
    () => (activeId ? (activeSession?.project_path ? targetForSession(activeId) : null) : blankProject ? focusTarget() : null),
    [activeId, activeSession?.project_path, blankProject, focusNow],
  )
  const skillListScope = activeId
    ? (skillTarget ? { sessionId: activeId, projectPath: activeSession?.project_path || undefined } : null)
    : (blankProject ? { projectPath: blankProject } : null)
  const { skills: composerSkills, refresh: refreshComposerSkills } = useScopedSkills(skillTarget, skillListScope, s.skillsList)
  // 钉选芯片的项目作用域:已有会话还没加载出来 = undefined(不知道),芯片一枚不动
  const skillScope = activeId ? (activeSession ? skillPinScope(activeSession.project_path) : undefined) : skillPinScope(blankProject)
  // 团队成员会话(子聊天里直接追问):审批闸只听团队会话此刻的档(引擎 agentLoop.approvalModeSessionId),
  // 成员会话自己的存值不算数 → 药丸显示团队档、改也改团队会话(与团队主区药丸同一条写路径)。
  // 成员身份同引擎按父链接核实:父会话 id 由 ChildChatPanel 的 Team Desk 成员行给,须等于配置里的 teamMember ——
  // 分支会话会把 teamMember 原样抄走,引擎不认,这里也不认(否则在分支里改档会改到原团队)。
  // 团队配置没在本地(理论上不会:子聊天只挂在团队会话的 ChatView 下)就不接管 —— 整对象 PUT 会冲掉团队配置。
  const teamSid = typeof params.teamSessionId === 'string' && params.teamSessionId === mvCfg.teamMember?.teamSessionId ? params.teamSessionId : undefined
  const teamCfg = useApp((state) => (teamSid ? state.configBySession[teamSid] : undefined))
  const mvModelId = activeChatModelId({ ...s, activeId }) // 与建会话落库、startRun、ctx.tangu.activeModel() 同源,勿就地展开回退链
  const visibleModels = useMemo(() => s.modelsResp?.models ? selectableChatModels(s.modelsResp.models) : null, [s.modelsResp?.models])
  const curEngineId = activeId ? execConfig.engineId : s.newChatCfg.engineId
  const streamingId = useMemo(() => activeMessages.find((m) => m.status === 'streaming')?.id ?? null, [activeMessages])
  // run 统计(耗时 · tokens · 思考)挂在本 run 最后一条画出来的助手气泡末尾;run 结束后冻结,直到下一个 run 覆盖。
  // 本 run 还没有可见气泡(团队成员都在干活、占位被隐藏)→ 运行中在列表末尾单独起一行。
  const runStats = s.runStats
  const runStatsMsgId = useMemo(() => {
    if (!runStats) return null
    for (let i = activeMessages.length - 1; i >= 0; i--) {
      const m = activeMessages[i]
      if (m.role === 'assistant' && !isHiddenInList(m)) return inRunWindow(runStats, m.timestamp) ? m.id : null
    }
    return null
  }, [activeMessages, runStats])
  // 留痕:后台复盘在这段对话之后写下的东西,钉在触发它的那条回复后面(子会话面是别人的工作记录,不留)。
  const traces = useSessionTraces(activeId, useMemo(() => activeMessages.filter((m) => m.role === 'assistant' && !isHiddenInList(m)), [activeMessages]), !params.childSurface)
  // composer ↑↓ 历史召回:本会话已发送的用户消息(旧→新)+ steer 入队即记的补充池(被删/撤回的插话
  // 仍可从 ↑ 找回;已注入的会同时出现在消息里,按文本去重)。打断标记是机器行,不进历史。
  const sentHistory = useMemo(() => {
    const users = activeMessages.filter((m) => m.role === 'user' && !isContinuationRow(m.content) && !m.content.startsWith(APPROVAL_UPDATE_OPEN) && !m.content.startsWith(INQUIRY_UPDATE_OPEN) && !m.content.startsWith(BACKGROUND_UPDATE_OPEN) && !m.content.startsWith(CHILD_UPDATE_OPEN) && !m.content.startsWith(SESSION_MESSAGE_OPEN)).map((m) => m.content)
    const have = new Set(users)
    return [...users, ...s.steerSent.filter((x) => !have.has(x) && !isContinuationRow(x))]
  }, [activeMessages, s.steerSent])

  const chatAgentSlug = mvCfg.agentSlug || s.defaultAgentSlug
  const chatAgentAvatar = chatAgentSlug ? s.agentAvatars[chatAgentSlug] : undefined
  // 历史助手消息(recordToUi 不盖 agentName)的名字回退:引擎会话→引擎名,否则→会话 agent 名;
  // 否则 EditorialMessage 只能退到「Tangu」,改名后旧对话仍显示基础名。响应 agentDefs,故连上后自动纠正。
  const chatAgentName = curEngineId
    ? s.engines.find((e) => e.id === curEngineId)?.name
    : (chatAgentSlug ? agentName(s.agentDefs.find((a) => a.slug === chatAgentSlug)) : undefined)
  const userName = s.authInfo?.nickname || s.authInfo?.username || undefined
  const userAvatar = s.authInfo?.avatar || undefined
  // 语音消息:该会话 agent 是否开启(voice-message 插件设置驱动);渲染语音条还需配了朗读 TTS 模型。
  const voiceOn = chatAgentSlug ? !!s.voiceOnByAgent[chatAgentSlug] : false

  // 头像资料卡(方案 B,docs/ToBeImproved/聊天头像资料卡方案_2026-11-27):点消息的头像 / 名字条开。
  // 回调要稳定(EditorialMessage 是 memo 的):发言人上下文放 ref,开卡时现读;只给开着卡的那条传 profileOpen。
  const [profile, setProfile, closeProfile] = useResettableState<(ProfileCardOpen & { msgId: string }) | null>(null)
  const speakerCtx = useRef({ agentDefs: s.agentDefs, groupTempAgents: mvCfg.groupTempAgents, engineId: curEngineId || undefined, engineName: chatAgentName, chatAgentSlug })
  speakerCtx.current = { agentDefs: s.agentDefs, groupTempAgents: mvCfg.groupTempAgents, engineId: curEngineId || undefined, engineName: chatAgentName, chatAgentSlug }
  const openProfile = useCallback<ProfileOpener>((m, anchor, from) => {
    setProfile((p) => (p && p.anchor === anchor ? null : { msgId: m.id, anchor, from, subject: m.role === 'user' ? { kind: 'user' } : speakerOf(m, speakerCtx.current) }))
  }, [])
  useEffect(closeProfile, [activeId, closeProfile])
  // 「@ 它」只给这张输入卡能 @ 到的:私聊里 @ 的是项目;群聊只认成员;普通会话不 @ 自己、不 @ 停用的
  const groupMembers = mvCfg.groupChat && (mvCfg.groupAgents?.length || 0) >= 2 ? [...(mvCfg.groupAgents || []), ...(mvCfg.groupTempAgents || []).map((a) => a.slug)] : null
  const canMention = (slug: string): boolean => {
    if (params.readOnly || mvCfg.soloAgentSlug || mvCfg.soloEngineId) return false
    if (groupMembers) return groupMembers.includes(slug)
    const def = s.agentDefs.find((a) => a.slug === slug)
    return !!def && !def.disabled && slug !== chatAgentSlug
  }
  const profileSlug = profile && (profile.subject.kind === 'agent' ? profile.subject.slug : profile.subject.kind === 'temp' ? profile.subject.def.slug : null)
  // Agent 私聊(私聊聊天化方案 A,12-18):联系人条、气泡、时间行、一行输入栏、资料卡里的审批 / 从头开始。外部引擎私聊不算。
  const dm = isAgentDm(mvCfg) && !params.childSurface
  const dmSlug = dm ? mvCfg.soloAgentSlug! : ''
  const dmAgentDef = dm ? s.agentDefs.find((a) => a.slug === dmSlug) : undefined // 引擎把私聊的回合钉在 soloAgentSlug 上
  const dmApproval = effectiveApproval(mvCfg.approvalMode, dmAgentDef?.approvalMode)
  const [confirmOver, setConfirmOver, closeConfirm] = useResettableState(false)
  const dmIsCurrent = dm && !!activeId && !(activeSession as { archived?: boolean } | null)?.archived && sameRef(refForSession(activeId), focusNow)
  useEffect(closeConfirm, [activeId, closeConfirm])
  const openDmProfile = useCallback((anchor: HTMLElement, from: 'avatar' | 'name') => {
    setProfile((p) => (p && p.anchor === anchor ? null : { msgId: 'dm-bar', anchor, from, subject: { kind: 'agent', slug: dmSlug } }))
  }, [dmSlug])

  useEffect(() => { useApp.getState().ensureEngineCaps(curEngineId || undefined) }, [curEngineId])
  // 跑在外部引擎上的 Agent(定义里的 engine,11-14):身份照旧是这个 Agent(名字、头像、记忆),输入框按引擎那一套(引擎的模型、
  // 没有思考档 / Ultra / 语音)。没选人 = 发送时补的缺省 Agent,同一个口径。团队 / 群聊 / 显式选了引擎的会话不算。
  const runAgentSlug = mvCfg.soloAgentSlug || (mvCfg.engineId || mvCfg.soloEngineId || mvCfg.groupChat || mvCfg.teamSlug || mvCfg.teamMember ? mvCfg.agentSlug || '' : sessionAgentSlug(mvCfg, s.defaultAgentSlug)) // 插件任务会话见 sessionAgentSlug
  const runAgentDef = runAgentSlug && !mvCfg.engineId && !mvCfg.soloEngineId && !mvCfg.groupChat && !mvCfg.teamMember ? s.agentDefs.find((a) => a.slug === runAgentSlug) : undefined
  const agentEngine = agentEngineOf(runAgentDef)
  const agentEngineHere = agentEngineState(agentEngine, s.engines)
  const composerEngine = chatEngineOf(mvCfg, s.agentDefs, s.defaultAgentSlug) || undefined // 同右栏补页(features/tangu.tsx)的口径
  useEffect(() => { if (agentEngine && agentEngineHere === 'ready') useApp.getState().ensureEngineCaps(agentEngine) }, [agentEngine, agentEngineHere])
  useEffect(() => { if (chatAgentSlug) void useApp.getState().refreshVoiceMode(chatAgentSlug) }, [chatAgentSlug])

  // DOM 登记在 workspace 层,右栏(目录)跟随最近聚焦的 Chat leaf。
  // 用 callback ref 而非一次性 effect:.t2-stream 会因 <ErrorBoundary key={activeId}> 在切会话时重挂,
  // 一次性登记会留下旧的(已脱离文档的)div → 右栏 ChatToc 扫到空 DOM。callback ref 每次挂载都重登记。
  const registerChatScroll = useCallback((el: HTMLDivElement | null) => {
    chatScrollRef.current = el
    useWorkspace.getState().registerChatSurface(leaf.id, el)
  }, [leaf.id])
  const newerHistoryRef = useRef<HTMLButtonElement>(null)

  // 输入卡悬浮在正文之上(不占布局)→ 它的实高得回传给 CSS:正文底部留白、底部渐隐止点、
  // 「回到底」按钮三处都按 --t2-composer-h 让位。高度随芯片行/多行草稿/steer 队列实时变,
  // 只能量不能算;写在 .t2-chat-view 上,对话列和展开的作品共用。
  const composerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = composerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const col = el.parentElement
    let lastHeight = -1
    const apply = (): void => {
      const height = el.offsetHeight
      if (height === lastHeight) return
      lastHeight = height
      col?.parentElement?.style.setProperty('--t2-composer-h', `${height}px`)
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useSessionHistory(activeId, activityChat, watchRuns)

  const soloAgentSlug = activeSession?.agent_config?.soloAgentSlug
  const soloAgent = soloAgentSlug ? s.agentDefs.find((a) => a.slug === soloAgentSlug) : undefined
  // 每个 leaf 维护自己的标题，避免分屏时误改第一块 Chat tab。会话清单尚未加载但 sessionId 已从
  // Mini handoff 到达时用稳定占位；不能再另挂一段「新对话」标题 effect 与本段来回改名(React #185)。
  useEffect(() => {
    if (params.studio && !inCodingSpace) return
    leaf.setTitle(activeSession?.title ? soloSessionTitle(activeSession.title, soloAgent, t) : (activeId ? 'Tangu Agent' : t('sidebar.newChat')))
  }, [activeId, activeSession?.title, soloAgent, leaf, t])

  // 内容级搜索命中 → 打开会话后滚到那条消息并闪一下(P3)。消息还没到齐时不动手:
  // 历史是异步拉的,早滚一次会落在错的位置;拉完仍找不到 = 命中落在更早的分页里,如实提示而不是假装跳了。
  useEffect(() => {
    const jt = s.jumpTarget
    if (!jt || jt.sessionId !== activeId || historyLoading || transcript.awaiting) return
    const el = [...(chatScrollRef.current?.querySelectorAll<HTMLElement>('[id^="tocmsg-"]') ?? [])].find(item => item.id === `tocmsg-${jt.messageId}`)
    if (!el) {
      if (activeMessages.length) { s.toast(t('search.jumpOutOfWindow'), true); s.clearJumpTarget() }
      return // 消息还没渲染出来:等下一次 activeMessages 变更再试
    }
    // 命中可能在长提问折叠起来的那截里(不知道落在哪一段):跳到用户消息先展开
    expandUserFold(el)
    const root = chatScrollRef.current
    // 不随 effect 清理:下一行 clearJumpTarget 改了依赖、effect 立刻重跑,清理会把这个定时器掐掉 → 类永远摘不掉,再跳到同一条就不闪了
    const flash = (): void => { el.classList.add('t2-jump-flash'); window.setTimeout(() => el.classList.remove('t2-jump-flash'), 1100) }
    if (root) {
      stickToBottom.current = false
      // 落地后再量再补:上面的消息带 content-visibility,进视口才量出真实高度。
      // 落稳了才闪:刚打开的长会话从底部平滑滚上去要大半秒,先闪就在半路放完了(10-24 ⌘P ⌘↵ 台架实测:到位时 1.1s 已过)
      scrollToElement(root, el, 24, flash)
    } else flash()
    s.clearJumpTarget()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.jumpTarget?.seq, activeId, historyLoading, transcript.awaiting, shownMessages])

  // 子会话药丸(2.2)点了:滚回那块子会话块、到位后闪两下(同搜索跳转的落点双闪,闪的是块本身不是整条消息)
  const jumpToChildBlock = useCallback((el: HTMLElement): void => {
    const root = chatScrollRef.current
    const flash = (): void => { el.classList.add('t2-jump-flash'); window.setTimeout(() => el.classList.remove('t2-jump-flash'), 1100) }
    if (!root) { flash(); return }
    stickToBottom.current = false
    scrollToElement(root, el, 24, flash)
  }, [])

  const scrollToBottom = useCallback((smooth = false): void => {
    const el = chatScrollRef.current
    if (!el) return
    readingPosition.current?.cancel()
    cancelScrollToElement(el) // 刚点过目录 / 搜索跳转:那边落地后的补正不许再把人拉回去
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    stickToBottom.current = true
    setShowJump(false)
    readingPosition.current?.save()
  }, [])

  // Follow actual content height, including complete team remarks and their presentation animation.
  // Only an upward user gesture releases the anchor; a layout-induced scroll event cannot release it.
  useLayoutEffect(() => {
    const root = chatScrollRef.current
    pendingCountRef.current = pendingPlans
    if (!root || !activeId) { stickToBottom.current = !s.jumpTarget && !taskJump; return }
    const controller = trackChatReading(readingKey, root, stickToBottom, !!s.jumpTarget || !!taskJump)
    readingPosition.current = controller
    setShowJump(!stickToBottom.current)
    return () => { controller.dispose(); if (readingPosition.current === controller) readingPosition.current = null }
  }, [activeId, readingKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { readingPosition.current?.restore(historyLoading || transcript.awaiting || shownMessages.length < transcript.rows.length) }, [readingKey, shownMessages, historyLoading, transcript.awaiting, transcript.rows.length])
  useEffect(() => {
    const el = chatScrollRef.current
    const content = el?.querySelector('.t2-stream-inner')
    if (!el || !content) return
    // Geometry changes cannot tell user scrolling from content-visibility corrections.
    // Only explicit gestures/navigation release follow; a downward gesture at the end
    // (or scrollToBottom) restores it. No initial geometry read during the Space commit.
    let previousTop: number | undefined
    let pointerDown = false
    let resumeOnDown = false
    const release = (): void => { readingPosition.current?.cancel(); stickToBottom.current = false; resumeOnDown = false; setShowJump(true) }
    const hold = followHold.current
    hold.pointer = hold.focus = false
    const holding = (): boolean => hold.pointer || hold.focus
    const update = (): void => {
      const top = el.scrollTop
      const atBottom = el.scrollHeight - top - el.clientHeight < 40
      if (pointerDown && previousTop !== undefined) {
        if (top < previousTop) release()
        else if (top > previousTop) resumeOnDown = true
      }
      // This button is after the entire transcript. A selector walk on every
      // scroll frame visits every message even when no newer history exists.
      const hasNewer = !!newerHistoryRef.current
      if (atBottom && resumeOnDown && !hasNewer) stickToBottom.current = true
      previousTop = top
      setShowJump((!atBottom || hasNewer) && (!stickToBottom.current || holding()))
    }
    const onWheel = (e: WheelEvent): void => { if (e.deltaY < 0) release(); else if (e.deltaY > 0) resumeOnDown = true }
    let touchY = 0
    const onTouchStart = (e: TouchEvent): void => { touchY = e.touches[0]?.clientY || 0 }
    const onTouchMove = (e: TouchEvent): void => {
      const y = e.touches[0]?.clientY || 0
      if (y > touchY) release(); else if (y < touchY) resumeOnDown = true
      touchY = y
    }
    const down = (e: PointerEvent): void => {
      pointerDown = e.pointerType !== 'touch'
      previousTop = el.scrollTop
      hold.pointer = true
      // Android can scroll to a message without a touchmove (accessibility,
      // keyboard, or focus). Following on pointerup would move another reply
      // under the finger before the browser sends the click.
      if (!pointerDown && window.tangu?.mobile && stickToBottom.current && el.scrollHeight - previousTop - el.clientHeight >= 40) release()
    }
    const up = (): void => { pointerDown = false; if (hold.pointer) { hold.pointer = false; follow() } }
    // A release in another app never reaches this window.
    const away = (): void => { up() }
    const inCard = (n: EventTarget | null): boolean => n instanceof Element && el.contains(n) && !!n.closest('[data-follow-hold]')
    // A menu the card opened, drawn on body: the user is still working on that card.
    const inPop = (n: EventTarget | null): boolean => n instanceof Element && !!n.closest('[data-follow-hold="pop"]')
    const focusIn = (e: FocusEvent): void => { hold.focus = inCard(e.target) }
    const focusOut = (e: FocusEvent): void => { if (hold.focus && !inCard(e.relatedTarget) && !inPop(e.relatedTarget)) { hold.focus = false; follow() } }
    // Leaving a menu on body is heard only here, not on the transcript.
    const focusElsewhere = (e: FocusEvent): void => { if (hold.focus && !inCard(e.target) && !inPop(e.target)) { hold.focus = false; follow() } }
    const onKey = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || (e.target as HTMLElement)?.isContentEditable) return
      if (['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey)) release()
      else if (['ArrowDown', 'PageDown', 'End', ' '].includes(e.key)) resumeOnDown = true
    }
    function follow(): void {
      if (readingPosition.current?.restoring) return
      if (!stickToBottom.current || !el!.isConnected || el!.clientHeight <= 0) return
      // Paused: stay put, and offer the way down once new content has gone past the bottom.
      if (holding()) { if (el!.scrollHeight - el!.scrollTop - el!.clientHeight >= 40) setShowJump(true); return }
      el!.scrollTop = el!.scrollHeight
      setShowJump(false)
    }
    // 高度在排版后变化时当帧贴底。再排一个 rAF 会让一帧先按旧的滚动位置画出来。
    const ro = new ResizeObserver(follow)
    ro.observe(content, { box: 'border-box' }) // includes the space reserved above the composer
    ro.observe(el)
    // ResizeObserver handles the first delivered size and later changes; no duplicate
    // synchronous follow here while React is still committing the new page.
    el.addEventListener('scroll', update, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('pointerdown', down)
    el.addEventListener('keydown', onKey)
    el.addEventListener('focusin', focusIn)
    el.addEventListener('focusout', focusOut)
    document.addEventListener('focusin', focusElsewhere)
    el.addEventListener(SCROLL_TO_ELEMENT_EVENT, release)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', away)
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', update); el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart); el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('pointerdown', down); el.removeEventListener('keydown', onKey)
      el.removeEventListener('focusin', focusIn); el.removeEventListener('focusout', focusOut)
      document.removeEventListener('focusin', focusElsewhere)
      hold.pointer = hold.focus = false
      el.removeEventListener(SCROLL_TO_ELEMENT_EVENT, release)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', away)
    }
  }, [activeId])

  const compactingOn = s.compacting !== undefined
  useLayoutEffect(() => {
    const held = followHold.current.pointer || followHold.current.focus
    if (!waitingForTail && stickToBottom.current && !s.jumpTarget && !taskJump && !readingPosition.current?.restoring && !held) scrollToBottom()
  }, [activeMessages, historyLoading, waitingForTail, scrollToBottom, compactingOn])

  // 新计划待拍板时强制定位到底部:拍板区在输入框上方的托盘里,但计划正文在流里,得让人看得到。
  // 审批与普通提问不算:它们整张在托盘里恒可见,再把人拽到底部正是「打断阅读」的一半。
  useEffect(() => {
    if (pendingPlans > pendingCountRef.current && stickToBottom.current && !followHold.current.pointer && !followHold.current.focus) scrollToBottom(true)
    pendingCountRef.current = pendingPlans
  }, [pendingPlans, scrollToBottom])

  const copy = (text: string): void => { try { void navigator.clipboard.writeText(text) } catch { /* ignore */ } }
  // 朗读:配置了 TTS 模型才显示入口;点击播放/合成中的消息 = 停止。
  const [tts, setTts] = useState<TtsState>(ttsState())
  useEffect(() => subscribeTts(setTts), [])
  const ttsCfg = effectiveTtsConfig(s.desktopConfig, s.modelsResp, !!s.authInfo?.loggedIn && s.authInfo.tokenValid !== false)
  const ttsEnabled = !!ttsCfg?.ttsModelId?.trim()
  const speak = (id: string, text: string): void => {
    if (tts?.key === id) { stopSpeaking(); return }
    speakMessage(homeTarget(), ttsCfg, id, text).catch((e: any) => {
      s.toast(e?.message === 'EMPTY' ? t('tts.noText') : t('tts.failed', { e: e?.message || e }), true)
    })
  }
  const editSession = useRef<string | null>(null)
  const startEdit = (id: string, content: string): void => {
    editSession.current = activeId
    setEditingId(id)
    setEditText(content)
  }
  useEffect(() => {
    if (!activeId || activeId !== editSession.current || !editingId || activeMessages.some(m => m.id === editingId)) return
    // Rewound by another device while this editor was open. Keep its unsent text
    // alongside the existing composer draft.
    if (editText) setDraftField(draftKey, 'text', previous => [previous, editText].filter(Boolean).join('\n\n'))
    setEditingId(null)
    s.toast(t('chat.history.editRecovered'))
  }, [activeId, activeMessages, editingId, editText, s.toast, t])
  const saveEdit = (text: string): void => { if (editingId && text.trim()) { s.editUserMessage(editingId, text.trim(), activeId); transcript.reset(); scrollToBottom() } setEditingId(null) }

  // 传给每条消息的对象要稳住,EditorialMessage 的 memo 才挡得住「流式每来一段字,整段对话的消息都重渲一遍」。
  // handlers 按「会话 + 哪几个按钮在」整组缓存、组里按消息 id 各一份;函数体经 handlerEnv 取当下的值(提交后才会被点到),不会拿到旧闭包。
  const handlerEnv = useRef({ s, activeId, activeMessages, copy, speak, startEdit, activeSession, mvModelId, transcript, scrollToBottom })
  useLayoutEffect(() => { handlerEnv.current = { s, activeId, activeMessages, copy, speak, startEdit, activeSession, mvModelId, transcript, scrollToBottom } })
  const readOnly = !!params.readOnly
  const childSurface = !!params.childSurface
  // 插件把对话定死在自己的一个模式上(mountChat 的 mode):输入框不给换模式的入口
  const modeLock = params.modeLock as { renew(): void } | undefined
  const canInsertNote = amadeusAvailable() && !!amadeusRoot && !isDockWindow() && windowKind() !== 'floating'
  const handlerCache = useMemo(() => new Map<string, MessageHandlers>(), [activeId, readOnly, childSurface, canInsertNote, ttsEnabled])
  // 待读插话只有「复制」(撤回 / 立即插话走 PendingSend);编辑 / 回退要等它真的进了对话
  const pendingHandlers = useMemo<MessageHandlers>(() => ({ onCopy: (text) => handlerEnv.current.copy(text) }), [])
  const handlersFor = (id: string): MessageHandlers => {
    const hit = handlerCache.get(id)
    if (hit) return hit
    const env = (): typeof handlerEnv.current => handlerEnv.current
    const withHistory = async (action: () => void) => {
      const sid = env().activeId
      if (!sid) return
      if (!env().activeMessages.some(m => m.id === id) && !await useApp.getState().ensureHistoryDepth(sid, id)) return
      if (env().activeId === sid) action()
    }
    const h: MessageHandlers = {
      onCopy: (text) => env().copy(text),
      onRegenerate: readOnly ? undefined : () => void withHistory(() => {
        const e = env()
        e.s.regenerate(id, e.activeId)
        if (e.transcript.browsing) { e.transcript.reset(); e.scrollToBottom() }
      }),
      onRetry: readOnly ? undefined : () => retryOnce(env().activeId, 'retry', undefined, id),
      onContinue: readOnly ? undefined : (reason) => retryOnce(env().activeId, 'continue', reason),
      onBranch: childSurface ? undefined : () => void env().s.branchFromMessage(id, env().activeId),
      // 顺便问(挂在这条回答上):开在右边那块面板,不进对话
      onAside: childSurface ? undefined : () => { const e = env(); if (e.activeId) openBtw({ sessionId: e.activeId, title: e.activeSession?.title, modelId: e.mvModelId || undefined, messageId: id }) },
      onEdit: readOnly ? undefined : () => void withHistory(() => env().startEdit(id, useApp.getState().messagesBySession[env().activeId!]?.find(m => m.id === id)?.content ?? '')),
      onRewind: readOnly ? undefined : (mode) => void withHistory(async () => {
        const e = env()
        await e.s.rewindTo(id, mode, e.activeId)
        if (e.activeId && env().activeId === e.activeId && !useApp.getState().messagesBySession[e.activeId]?.some(m => m.id === id)) {
          e.transcript.reset(); e.scrollToBottom()
        }
      }),
      // 建议芯片 = 用户自己把这句话打进去按了回车(运行中则落进 steer 等待区)。
      onSuggest: readOnly ? undefined : (text) => void env().s.send(text, [], undefined, undefined, undefined, env().activeId),
      onTask: (card, landing) => runTaskCard(card, landing, env().activeId),
      onJumpDeck: () => scrollToBottom(true),
      // 回答插回笔记(G3-08):由「问 Tangu」发起的对话优先插回出处那篇;宿主没有 Amadeus 编辑能力就不出按钮。
      onInsertNote: canInsertNote ? (text) => void insertReplyToNote(text, askOriginOf(env().transcript.rows, id)) : undefined,
      // 插件结果卡片的 call.quote:同划线「引用」,挂进这块输入框
      onQuote: (text) => { const sid = env().activeId ?? null; setQuoteDraft((prev) => quoteAdded(prev, sid, text)) },
      // 原生卡的 compose 动作(#1086 03b):接在已写的字后面、不发送,光标落进输入框。卡片改过的状态由发送时的 ui_state 带(03a),这里不重复写进字里。
      onCompose: readOnly ? undefined : (text) => {
        const sid = env().activeId
        if (!sid) return
        setDraftField(panel?.draftKey ?? sid, 'text', (previous) => [previous, text].filter(Boolean).join('\n\n'))
        requestAnimationFrame(() => { const el = composerRef.current?.querySelector<HTMLTextAreaElement>('textarea'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) } })
      },
      ...(ttsEnabled ? { onSpeak: (text: string) => env().speak(id, text) } : {}),
    }
    handlerCache.set(id, h)
    return h
  }
  const fileCtx = useMemo(() => ({ cfg: s.cfg, sessionId: activeId || '', execMode: mvCfg.execMode, onOpenPreview: s.setFilePreview }), [s.cfg, activeId, mvCfg.execMode, s.setFilePreview])
  const voice = useMemo(() => (ttsEnabled ? { on: voiceOn, cfg: s.cfg, stored: s.desktopConfig } : undefined), [ttsEnabled, voiceOn, s.cfg, s.desktopConfig])

  const hasMessages = activeMessages.length > 0 || s.failedSends.length > 0
  // 私聊的时间行与「接着上一条」(不重复画头像):只看列表里画得出来的用户 / 助手消息
  const dmName = dm ? (agentName(s.agentDefs.find((a) => a.slug === dmSlug)) || dmSlug) : ''
  // 自动话题(第二步):打开私聊时拉、每轮跑完后过一会儿再拉(Historian 在后台打标);没分的消息不算换话题
  useDmTagSync(dm ? activeId : null, !!running)
  const dmTags = useDmTags(dm ? activeId : null)
  const dmTopicList = useDmTopics(dm ? activeId : null)
  // 时间行只用后台任务的名字和建立时刻;任务状态一变列表就换新数组,按内容记住,免得整段时间行跟着重算
  const dmStartsKey = dm ? JSON.stringify(dmTopicList.filter((x) => !x.id.startsWith(CHAT_TOPIC_PREFIX)).map(({ id, title, createdAt }) => ({ id, title, createdAt }))) : '[]'
  const dmStarts = useMemo(() => JSON.parse(dmStartsKey) as Array<{ id: string; title: string; createdAt: number }>, [dmStartsKey])
  const { dmTimes, dmCont } = useMemo(() => {
    if (!dm) return { dmTimes: undefined, dmCont: new Set<string>() }
    const visible = shownMessages.filter((m) => !isHiddenInList(m) && (m.role === 'user' || m.role === 'assistant'))
    const tagOf = new Map(dmTags.map((x) => [x.messageId, x.topic]))
    const times = dmTimeRows(visible, (id) => tagOf.get(id), dmStarts)
    return { dmTimes: times, dmCont: continuations(visible.map((m) => ({ id: m.id, left: m.role === 'assistant' })), times) }
  }, [dm, shownMessages, dmTags, dmStarts])

  // 从私聊外面点开一件后台任务:等这段私聊的消息画出来,跳到任务开始的地方;那里不在当前页上就直接打开任务(jumpToTopic 自己退)
  useEffect(() => {
    if (!taskJump || !dm || taskJump.sessionId !== activeId || historyLoading || transcript.awaiting || !shownMessages.length) return
    readingPosition.current?.cancel()
    stickToBottom.current = false
    const now = dmTopicList.find((x) => x.id === taskJump.taskId)
    jumpToTopic(activeId, { id: taskJump.taskId, title: now?.title || taskJump.title, status: now?.status }, t, chatScrollRef.current)
    useDmTaskJump.getState().clear()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskJump?.seq, dm, activeId, historyLoading, transcript.awaiting, shownMessages])
  // 输入卡上方那一栏的两半(JSX 在 .composer-anchor 里):项目那半只在空白新对话上;开场那半还包括已建好但没发过消息的会话。
  const projectBarOn = !activeId && (!studioChat || !!studioRoot) && (mvCfg.preset !== 'chat' || (runPickerOn && !studioChat))
  const openingOn = !hasMessages && !historyLoading && !params.miniSurface && !params.childSurface && !mvCfg.teamSlug && !mvCfg.groupChat && !mvCfg.teamMember && !mvCfg.soloEngineId && !mvCfg.engineId && s.connState === 'ok'
  // 空对话居中 → 首发落底(freshLayout.ts):小窗 / 子会话面板 / 手机不居中 —— 手机一点输入框键盘就把它顶到键盘上沿,先居中再被顶走等于跳两次。
  // 不画 Muse 建议的地方(右栏对话)也不居中,贴底:与下面画不画建议读同一个 startersPlace。
  // 原生手机包里 UI_MODE 恒为 desktop,判手机还要看 window.tangu?.mobile。
  const startersHere = startersPlace(leaf)
  const freshCenter = freshCenterOn({ loc: leaf.loc, type: leaf.type, mini: !!params.miniSurface, child: !!params.childSurface, mobile: UI_MODE === 'mobile' || !!window.tangu?.mobile })
  // 从有消息的会话点「新对话」进来:输入区从底部升回中间(只认挂载那一刻,EmptyState2 自己记)
  const hadMessagesRef = useRef(false)
  const freshRise = hadMessagesRef.current && !hasMessages && !activeId
  useEffect(() => { hadMessagesRef.current = hasMessages }, [hasMessages])
  // 系统消息和隐藏的占位不影响底对齐，也不算积分提示之后的一条新消息。
  const lastShownMessage = useMemo(() => {
    for (let index = shownMessages.length - 1; index >= 0; index--) {
      const message = shownMessages[index]
      if (message.role !== 'system' && !isHiddenInList(message)) return message
    }
    return null
  }, [shownMessages])
  const lastFailedSend = s.failedSends.at(-1)?.id
  const anyShown = (hasMessages && lastShownMessage !== null) || s.failedSends.length > 0
  const quotaMessageAnchor = JSON.stringify([activeId, lastShownMessage?.id, pendingSend.msgs.at(-1)?.id, lastFailedSend])
  // Agent Desk 只在会话开始后显示:草稿与已建 ID 但未发消息的新会话都不挂载,也不占右侧车道。
  // 例外(10-13):Muse 私聊一进来就挂 —— 它的 Desk 空闲时演 Muse Space(见 useDeskHome),不必等第一条消息。
  // 桌面端默认开(移动端没有);用户可在设置→高级关掉,窄容器由 CSS 容器查询兜底隐藏。
  const deskHome = useDeskHome(activeId)
  const deskEnabled = !!activeId && (hasMessages || !!deskHome) && !params.childSurface && !studioChat && UI_MODE !== 'mobile' && !!s.desktopConfig?.agentDeskEnabled
  // Desk 收不收文件(与 store 写入口、引用条同一判据):always 伴随面生效时 Desk 只演伴随面,点开文件一律走新标签页。
  const deskTakesFiles = useDeskAcceptsFiles(deskEnabled)
  const deskQuote = useCallback((text: string) => setQuoteDraft((prev) => quoteAdded(prev, quoteSid, text)), [quoteSid])
  // Human Desk 在看时,这条会话的输入框自动挂一枚引用(走今天的引用芯片;× 它 = 停止在看)
  const humanChip = useHumanLiveChip(deskEnabled ? activeId : null)
  // 插件结果卡片的 Desk 落点只在 Desk 真看得见时成立(判定在 toolCardDeskFor;这里量聊天视图宽度,对齐 CSS 容器查询)
  const chatViewRef = useRef<HTMLDivElement>(null)
  const readReceiptCleanup = useRef<(() => void) | null>(null)
  const registerChatView = useCallback((el: HTMLDivElement | null) => {
    readReceiptCleanup.current?.()
    chatViewRef.current = el
    readReceiptCleanup.current = el && activeId && !params.readOnly ? trackChatReadReceipt(el, activeId) : null
  }, [activeId, params.readOnly])
  const chatColRef = useRef<HTMLDivElement>(null)
  // 私聊在手机上:联系人(头像、状态小字、「话题 N」)画进原生顶栏,不画网页里的联系人条(私聊聊天化方案 A)
  const dmPage = leaf.loc === 'main' && leaf.type !== 'chat-panel' && !params.childSurface && !params.readOnly
  const nativeBar = useNativeChromeInstalled() && dmPage
  const dmNative = useDmNativeChrome(activeId, dmSlug, running, () => { const el = chatColRef.current; if (el) openDmProfile(el, 'avatar') })
  useChatPageMenu(dmPage && singleColumnShell ? activeId : null, nativeBar && dm ? dmNative : undefined)
  // The sidebar tween changes the width every frame. Only crossing a layout
  // breakpoint changes placement; keep pixel values out of ChatView state.
  const [deskFits, setDeskFits] = useState(true)
  const [creationFits, setCreationFits] = useState(true)
  useEffect(() => {
    const el = chatViewRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      setDeskFits(toolCardDeskFits(width))
      setCreationFits(Math.round(width) >= 940)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const deskOpenNow = useApp((state) => (activeId ? state.deskBySession[activeId]?.mode === 'open' : false))
  // 团队成员列表嵌入 Pin Summary 的运行状态,Agent Desk 保持独立。
  const teamDesk = !params.childSurface && !studioChat && UI_MODE !== 'mobile' && !!mvCfg.groupChat && (mvCfg.groupAgents?.length || 0) >= 2
  // 画布(方案「Chat 画布分支」第二步):同一棵会话树的另一种看法。偏好按树根记 —— 在画布里点到别的支,不会翻回对话。
  // 不给画布的地方:团队 / 群聊、私聊 Agent / 引擎、子会话面板、小窗、钉住会话的分屏、Coding 工作台、手机(没有这条标签栏)。
  // 画布开着「显示子会话」时,子会话也是那棵树上的一支(单击它的卡会把主区切过来,画布得留在原来那棵树上):
  // 父会话是树根 → 树根;父会话是一支 → 那一支的树根;父会话自己是子会话(孙会话不画)→ 照旧自成一棵
  const canvasKids = useCanvasKids()
  const kidParent = useApp((s) => (canvasKids && activeSession && !activeSession.fork_message_id && activeSession.parent_session_id
    ? s.sessions.find((x) => x.id === activeSession.parent_session_id) : undefined))
  const kidRoot = kidParent ? (kidParent.fork_message_id ? kidParent.parent_session_id : kidParent.parent_session_id ? undefined : kidParent.id) : undefined
  const treeRoot = activeSession?.fork_message_id ? (activeSession.parent_session_id || activeId) : kidRoot || activeId
  const canvasAllowed = !!activeId && followActive && leaf.loc === 'main' && !singleColumnShell && !params.childSurface && !params.miniSurface && !params.readOnly && !studioChat
    && !mvCfg.groupChat && !mvCfg.teamSlug && !mvCfg.teamMember && !mvCfg.soloAgentSlug && !mvCfg.soloEngineId && !mvCfg.engineId
  // 左右分屏摆着两条对话时,听最近点过的那条
  const mainShowsMe = useWorkspace((s) => !!s.mainTabs.find((tab) => tab.id === leaf.id)?.front
    && (s.focusedChatLeafId === leaf.id || !s.mainTabs.some((tab) => tab.front && tab.type === 'chat' && tab.id !== leaf.id)))
  const modeSideHere = mainShowsMe && isActiveSpace && leaf.loc === 'main' && UI_MODE !== 'mobile' && !window.tangu?.mobile && !singleColumnShell && !params.childSurface && !params.miniSurface && !params.readOnly && !studioChat
  useModeSide(activeId, (activeId && modeRender.side) || null, modeSideHere)
  const [canvasPref, setCanvasPref] = useChatCanvasPref(treeRoot)
  const canvasOn = canvasAllowed && canvasPref.on
  // 会话列表里带着最后一句话的不是没聊过，是历史没读到：不出场
  const snowman = snowmanOn({
    empty: !hasMessages && !historyLoading && !activeSession?.last_line, mini: !!params.miniSurface, child: !!params.childSurface,
    dm, studio: !!studioChat, canvas: canvasOn, modeCard: !!modeRender.empty || !!modeRender.composer?.quick?.length,
  })
  const [canvasExit, setCanvasExit] = useState(false) // 刚切回对话:画布留一会儿播退场
  // 按下「对话 / 画布」胶囊那一刻就量好对齐哪条:松手时胶囊先激活这个视图,那一下对话流的滚动位置会短暂归零(台架实测),再量就歪了
  const segAnchor = useRef<{ at: number; a: CanvasAnchor | null } | null>(null)
  // 卡片栈(概览)住在原生右栏(views/chat2/SummaryView):主区前台那一格是它的主人,用 portal 把 TaskSummary 画进去。
  // 子会话面板、mini、侧栏对话永不当主人;画布 / 审阅 / 子会话面板不再管这叠(概览仍跟父对话)。
  const summaryEligible = !params.childSurface && !params.miniSurface && leaf.loc === 'main' && leaf.type !== 'chat-panel'
  // 没注册右栏「概览」的环境(单列 / 平板 / 手机):照搬家前的样子在对话列里内联画这叠(≥760 才出来、正文让位)
  const summaryInline = !params.childSurface && !getView(SUMMARY_VIEW)
  const [railOut, setRailOut] = useState(false) // 内联形态:刚切到画布那 450ms 留着播卡片往右收
  useEffect(() => { if (!railOut) return; const t = setTimeout(() => setRailOut(false), 450); return () => clearTimeout(t) }, [railOut])
  const summaryOwner = useSummaryOwner(leaf.id, summaryEligible && !summaryInline)
  const summaryFront = useSummaryInFront()
  const nativeRight = summaryEligible && !summaryInline && !IS_VIEW_WINDOW && !singleColumnShell && UI_MODE !== 'mobile' && !window.tangu?.mobile
  const dockAside = nativeRight && !!activeId && !!childSelections[activeId]?.aside
  const summaryHere = summaryOwner && summaryFront && !dockAside
  const humanOpen = useApp(state => activeId && state.humanDeskBySession[activeId]?.open)
  const occupied = deskOpenNow || !!humanOpen
  const dockDesk = nativeRight && occupied
  // 对话里的胶囊点了能不能开右栏:有规则右栏(桌面 / web 宽屏)、概览注册了、对话列不窄于 760;否则照旧向上弹
  // 分离出去的普通窗口(IS_VIEW_WINDOW)只装主区,store 不往它的右栏开东西:胶囊照旧向上弹清单
  const canRevealSummary = nativeRight && deskFits
  const revealSummaryHere = (card?: string): void => {
    if (dockAside && activeId) useChildChat.getState().close(activeId)
    if (!summaryOwner) useWorkspace.getState().activateLeaf(leaf.id) // 分屏的另一格:先让它成主区当前那格,概览才跟它
    revealSummary(card, activeId ?? null)
  }
  const [review, setReview] = useState<ReviewTarget>()
  const showReview = review && review.sessionId === activeId && !canvasOn && !params.childSurface
  // 模式把这条对话的作品 / 分镜放上 Agent Desk(surround.desk)。Desk 这会儿摆不出来时:不自动展开,点图和分镜在标签页里打开
  const modeDesk = useModeDesk({
    sessionId: activeId, desk: modeRender.desk, title: activeSession?.title || '', messages: activeMessages, loading: historyLoading, running: !!running, videos,
    on: leaf.loc === 'main' && leaf.type !== 'chat-panel' && UI_MODE !== 'mobile' && !window.tangu?.mobile && !singleColumnShell && !params.childSurface && !params.miniSurface && !params.readOnly && !studioChat,
    front: modeSideHere, reachable: deskTakesFiles && !canvasOn && !showReview && ((nativeRight && deskOpenNow) || deskFits),
  })
  // 排进分镜的单子不在对话末尾画,收成一行指到分镜
  const boarded = modeDesk.storyboard
  const pendingVideos = useMemo(() => (boarded ? allPendingVideos.filter((x) => !boarded.cards.has(x.ticket.id)) : allPendingVideos), [allPendingVideos, boarded])
  const storyboardLine = boarded && pendingVideos.length < allPendingVideos.length ? (
    <button type="button" className="t2-dim t2-tasktrace t2-tasktrace-jump" data-storyboard-line="" onClick={boarded.open}>
      <Clapperboard size={13} /><span>{t(boarded.shots === 1 ? 'modeDesk.storyboardOne' : 'modeDesk.storyboard', { n: boarded.shots })}</span><ChevronRight size={12} />
    </button>
  ) : null
  useLayoutEffect(() => {
    if (!nativeRight || !isActiveSpace || !tabInFront || !activeId) return
    return registerChatRight((sid, request) => {
      if (sid !== activeId || !chatViewRef.current?.getClientRects().length) return false
      if (request === 'desk' && (!deskEnabled || canvasOn || showReview)) return false
      if (request === 'desk' && useChildChat.getState().selected[sid]?.aside) useChildChat.getState().close(sid)
      if (!summaryOwner) useWorkspace.getState().activateLeaf(leaf.id)
      if (!summaryFront) revealSummary()
      return true
    })
  }, [nativeRight, isActiveSpace, tabInFront, activeId, deskEnabled, canvasOn, showReview, summaryOwner, leaf.id, summaryFront])
  const deskCardsOk = summaryInline || (!canvasOn && !showReview && (nativeRight || deskFits)) // 概览里给不给两张 Desk 卡(见 TaskSummary 的 desk / humanDesk)
  // Desk 胶囊只在开得了概览、概览里也给 Desk 卡的地方出(窄列 / mini / 侧栏对话 / 画布 / 审阅时点了没处去)
  const deskChip = useDeskChip(deskEnabled && canRevealSummary && deskCardsOk ? activeId : null, running, summaryHere)
  const movedHint = useSummaryMovedHint(summaryOwner && canRevealSummary, summaryHere)
  // 对话末尾那行折叠清单:概览在前台、进度卡此刻正摊开着同一份清单时不画(两处重复);别的情况照旧画,不许两边都没有。
  // 判断跟 TaskSummary 同源:summarizeTask 的 todos(同一个数组引用)+ 它出进度卡的条件 hasFacts + 进度卡的开合(进度卡不参与挤压,
  // 开合 = 用户点过的 ?? 自动的 ?? 缺省开)。画布 / 审阅时概览那叠是 off 的;窄于 760 照旧画。tailTodo 本身不动(DeckPill / todoInTail 照读)。
  // Desk 占满右栏时，概览仍在前台，但进度卡已经看不见了。
  const summaryCardsVisible = summaryHere && !(dockDesk && deskEnabled)
  const progressOpen = useSummaryOpen((st) => openOf(st.by[activeId ?? ''], 'progress', true))
  const summaryMounted = useSummaryHost((s) => !!s.host) // 宿主没挂上 = SummaryPortal 什么都不画
  const checkProgress = summaryCardsVisible && summaryMounted && deskFits && !canvasOn && !showReview && progressOpen
  const tailInSummary = useMemo(() => {
    if (!tailTodo || !checkProgress) return false
    const facts = summarizeTask(activeMessages, running)
    return hasFacts(facts) && facts.todos === tailTodo.todos && facts.todos.length > 0
  }, [tailTodo, checkProgress, activeMessages, running])
  // Muse 私聊:它后台排队的审批也进卡片堆(排在本会话的审批 / 提问之后、任务卡之前)
  // 回复卡也带 childSurface,但它看的是这段会话本身:Muse 排队的审批和卡片照样能在卡里答
  const museInbox = mvCfg.soloAgentSlug === 'muse' && (!params.childSurface || !!params.replyCard)
  const museApprovals = useMusePendingApprovals(museInbox)
  const museCards = useMusePendingCards(museInbox, activeId, `${activeMessages.length}:${running}`)
  // 外部引擎在别处等你批准(融合插件:DSH 的审批在工作台里等着)——挡着这一轮,排最前
  const engineNotices = useApp((st) => (activeId ? st.engineNoticesBySession[activeId] : undefined))
  // Agent 私聊:分出去的子会话在等你批准 → 它的审批卡也进这叠卡片(12-19 用户选 B,权限不放宽)。卡的内容来自子会话 run 的事件流,
  // 所以先替它补加载历史、接上还在跑的 run;审批照旧挂在子会话的消息上、按子会话兑现。
  const waitingKids = useMemo(() => dmTopicList.filter((x) => x.status === 'wait' && !x.id.startsWith(CHAT_TOPIC_PREFIX)), [dmTopicList])
  const waitingKey = waitingKids.map((x) => x.id).join(',')
  // 连上 / 重连后再接一次(断线时那次读失败了)
  const connOk = s.connState === 'ok'
  useEffect(() => { if (connOk) for (const id of waitingKey ? waitingKey.split(',') : []) void useApp.getState().attachSessionRuns(id) }, [waitingKey, connOk]) // eslint-disable-line react-hooks/exhaustive-deps
  // 只订阅等着的那几个子会话的消息(别的会话流式时不重画这一页)
  const kidMessages = useApp(useShallow((st) => (waitingKey ? waitingKey.split(',').map((id) => st.messagesBySession[id]) : NO_KID_MESSAGES)))
  const childApprovals = useMemo(() => waitingKids.flatMap((k, i) => pendingPromptsOf(kidMessages[i])
    .flatMap((p) => (p.kind === 'approval' ? [{ kind: 'child-approval' as const, id: p.id, messageId: p.messageId, childId: k.id, childTitle: k.title || '', req: p.req }] : []))),
  [waitingKids, kidMessages])
  const deckItems = useMemo<DeckItem[]>(() => [
    ...(engineNotices ?? []).map((notice) => ({ kind: 'notice' as const, id: `notice:${notice.id}`, messageId: '', notice, engineId: composerEngine, agentSlug: runAgentSlug || undefined })),
    ...pendingApprovals,
    ...childApprovals,
    ...museApprovals.map((info) => ({ kind: 'muse-approval' as const, id: `muse:${info.id}`, messageId: '', info })),
    ...pendingTasks,
    ...pendingHuman.map((h) => (h.agentName || !chatAgentName ? h : { ...h, agentName: chatAgentName })), // 同流里那张的署名
    ...pendingCreations,
    ...(videosAbove || videosInView ? [] : pendingVideos),
    ...museCards.map((card) => ({ kind: 'muse-card' as const, id: `muse-card:${card.id}`, messageId: '', card })),
  ], [engineNotices, composerEngine, runAgentSlug, pendingApprovals, childApprovals, museApprovals, pendingTasks, pendingHuman, pendingCreations, pendingVideos, videosAbove, videosInView, museCards, chatAgentName])
  // 卡片堆进退场只给「刚发生的」:同一个会话里从没有到有、从有到没有;换会话、恢复的直接出现 / 消失
  const deckShown = useDeckPresence(deckItems, activeId ?? '')
  const videoShown = useDeckPresence<DeckItem>(videosAbove ? pendingVideos : NO_VIDEOS, activeId ?? '')
  const trayOf = (shown: typeof deckShown, part: string): ReactNode => shown.items.length ? (
    <ApprovalTray
      // 每个会话一份托盘状态(展开项 / 已送出锁),别从上一个会话带过来
      key={`${part}${activeId ?? ''}`}
      sessionId={activeId ?? undefined}
      items={shown.items}
      fresh={shown.fresh}
      leaving={shown.leaving}
      onDecide={(mid, aid, action, args) => s.decideApproval(mid, aid, action, args, activeId)}
      onDecideIn={(sid, mid, aid, action, args) => s.decideApproval(mid, aid, action, args, sid)}
      onAnswer={(mid, iid, ans) => s.answerInquiry(mid, iid, ans, activeId)}
      onTask={(card, landing) => runTaskCard(card, landing, activeId)}
    />
  ) : null
  const deck = trayOf(deckShown, '')
  const inlineDesk = toolCardDeskFor({ sessionId: activeId, takesFiles: deskTakesFiles, canvas: canvasOn, fits: deskFits, childOpen: !!(activeId && childSelections[activeId]), deskOpen: deskOpenNow })
  // 「对话 / 画布」= 视图模式(lcl viewModes):胶囊在这一列的头行左端,⌥⌘V 切换;记忆照旧按树根
  useViewModes(leaf.id, canvasAllowed ? {
    modes: [
      { value: 'chat', label: t('chatcanvas.seg.chat'), icon: MessageSquare },
      { value: 'canvas', label: t('chatcanvas.seg.canvas'), icon: Waypoints },
    ],
    value: canvasOn ? 'canvas' : 'chat',
    onChange: (v) => {
      const on = v === 'canvas'
      const p = segAnchor.current
      if (on) armCanvasEnter(p && performance.now() - p.at < 1000 ? p.a : chatAnchor(chatViewRef.current)) // 进场对齐对话流里正看着的那条
      setCanvasExit(!on)
      setRailOut(on)
      setCanvasPref({ on })
    },
    ariaLabel: t('chatcanvas.seg.aria'),
  } : null)

  // 工作区(会话/笔记/文件)拖进来即引用:**整个聊天区**都是落区,不用瞄准输入框。
  // 只吃 chatDragRef 的两个 MIME —— OS 文件仍归输入框卡片那套(附件/路径插入),两条路不打架。
  // 概览的卡片栈经 portal 画在右栏,它的合成事件沿 React 树冒泡到这里:只认 DOM 上真在聊天区里的(别让拖过右栏时聊天区亮落区)。
  // ⚠️不在 portal 外层 stopPropagation —— 合成事件的 stopPropagation 也停原生冒泡,document 上的 fileDropGuard 就接不到,文件拖进右栏会整窗导航走。
  const inChat = (e: React.SyntheticEvent): boolean => e.currentTarget.contains(e.target as Node)
  const onRefDragOver = (e: React.DragEvent): void => {
    if (!inChat(e) || !hasChatRef(e.dataTransfer)) return
    e.preventDefault() // 不 preventDefault 就不会有 drop 事件
    e.dataTransfer.dropEffect = 'copy'
    if (!refDrop) setRefDrop(true)
  }
  // 拖拽在别处结束(松在窗口外、内层吞了 drop、切走窗口)时 dragleave 不一定来,窗口级收尾。
  useEffect(() => {
    if (!refDrop) return
    const clear = (): void => setRefDrop(false)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear, true)
      window.removeEventListener('blur', clear)
    }
  }, [refDrop])
  const [panelRefs, setPanelRefs] = useState<typeof s.draftRefs>(null)
  const onRefDrop = (e: React.DragEvent): void => {
    setRefDrop(false)
    if (!inChat(e) || !hasChatRef(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    // 结构化交给 Composer(它转成「已选择」芯片)——不再拼成文本再解析回来。
    const refs = readChatRefs(e.dataTransfer)
    if (!refs.length) return
    if (panel) setPanelRefs(prev => ({ refs, seq: (prev?.seq ?? 0) + 1 }))
    else s.appendRefs(refs)
  }

  const [expandedRun, setExpandedRun] = useState<string>()
  const activeRun = s.activeRun
  const toolCardDesk = nativeRight ? (deskTakesFiles && !canvasOn && !showReview ? activeId : null) : inlineDesk
  const canExpand = !!inlineDesk && !deskOpenNow && !humanOpen && !childSelections[inlineDesk] && !showReview
  const operation = useMemo(() => canExpand && activeRun ? {
    run: activeRun, expanded: expandedRun === activeRun,
    toggle: () => setExpandedRun(expandedRun === activeRun ? undefined : activeRun),
  } : null, [canExpand, activeRun, expandedRun])
  useEffect(() => { if (!operation?.expanded) setExpandedRun(undefined) }, [operation])
  const phoneCanvas = !!window.tangu?.mobile && !params.childSurface && !studioChat && ownerSpace === 'tangu' && isActiveSpace
  const creation = useCreationDesk((window.tangu?.mobile ? phoneCanvas : deskTakesFiles) && !activityChat && followActive && leaf.loc === 'main' && !params.miniSurface && !params.readOnly
    && !canvasOn && (!sessionElsewhere || (phoneCanvas && isPhoneRef(sessionRef))) && !window.tangu?.remoteCaller && activeId
    && !childSelections[activeId] && !showReview && !operation?.expanded ? activeId : null)
  const outerPeekHost = useContext(SessionPeekHost)
  const peekHost = params.childSurface ? outerPeekHost : !params.miniSurface && UI_MODE !== 'mobile' && !window.tangu?.mobile && activeId ? activeId : null
  // 动态浮层里的会话条目也开这块的小窗(它不在聊天里,拿不到 SessionPeekHost):登记自己,动态按「看得见」挑一块挂
  useEffect(() => {
    const el = chatViewRef.current
    if (!el || params.childSurface || activityChat || !peekHost || ownerSpace !== 'tangu' || showReview) return
    return registerPeekHost(el, peekHost)
  }, [peekHost, params.childSurface, activityChat, ownerSpace, showReview])
  const deskPanel = deskEnabled && (!creation.current || occupied) && activeId && (!childSelections[activeId] || dockDesk) && !canvasOn && !showReview ? (
    <AgentDesk sessionId={activeId} onQuote={deskQuote} switcher={<DeskSwitch sessionId={activeId} />}
      humanPanel={<HumanDeskPanel sessionId={activeId} switcher={<DeskSwitch sessionId={activeId} />} />} />
  ) : null
  const childPanel = !params.childSurface && activeId ? <ChildChatPanel key={activeId} parentId={activeId} /> : null
  // 向上分批补正文时，右栏仍读同一份完整消息，沿用卡片可避免重复测量整栏。
  const showSummary = summaryInline ? (!canvasOn || railOut) : summaryOwner
  const summary = useMemo(() => showSummary ? (
    <TaskSummary
      sessionId={activeId}
      dmTopics={dm}
      onRetry={params.readOnly ? undefined : () => retryOnce(activeId)}
      onContinue={params.readOnly || !turnHasOutput(activeMessages) ? undefined : () => retryOnce(activeId, 'continue')}
      desk={deskEnabled && activeId && deskCardsOk ? <DeskCard key="desk" sessionId={activeId} /> : null}
      humanDesk={deskEnabled && activeId && deskCardsOk ? <HumanDeskCard key="humandesk" sessionId={activeId} /> : null}
      teamStatus={activeId ? <>
        {teamDesk && <TeamStatus sessionId={activeId} />}
        <SubChatStatus sessionId={activeId} />
      </> : undefined}
      messages={activeMessages}
      running={running}
      cwd={mvCfg.cwd}
      modelId={mvModelId}
      hostCwd={mvCfg.execMode === 'host' ? mvCfg.cwd : undefined}
      extraRoots={mvCfg.extraRoots}
      lockedRoots={mvCfg.execMode === 'host' && amadeusRoot && !sessionElsewhere ? [amadeusRoot] : []}
      // 只有本机会话谈得上「加本机文件夹」;沙箱会话的工作区不在本机。
      onAddRoot={mvCfg.execMode === 'host' && activeId && !sessionElsewhere ? () => {
        void window.tangu?.pickDirectory?.().then((dir) => {
          if (!dir) return
          const cur = useApp.getState().configBySession[activeId]?.extraRoots || []
          if (dir === mvCfg.cwd || cur.includes(dir)) return // 已是默认目录/已加过
          useApp.getState().setExecConfig({ extraRoots: [...cur, dir] }, activeId)
        })
      } : undefined}
      onRemoveRoot={mvCfg.execMode === 'host' && activeId ? (p) => {
        if (p === amadeusRoot) return
        const cur = useApp.getState().configBySession[activeId]?.extraRoots || []
        useApp.getState().setExecConfig({ extraRoots: cur.filter((x) => x !== p) }, activeId)
      } : undefined}
      onJumpToAttention={() => scrollToBottom(true)}
      // 「正在编辑」只在 Desk 收文件时出现(always 伴随面 = 走 Desk 关闭的老路:隐藏)。别退回开标签页:
      // WsFileView 只读一次盘、没有 watcher,写到一半的新文件会「加载失败」、edit_file 显示改前内容。
      onShowEditing={deskTakesFiles && activeId ? (p) => useApp.getState().deskShowFile(activeId, p) : undefined}
      onOpenFile={(f) => {
        // 设成「在 Agent Desk 展开」且 Desk 开着且这文件定位得到 → 上演出格;其余一律新标签页。
        const abs = f.path ? resolveDeskPath(f.path, mvCfg.cwd) : null
        if (deskTakesFiles && activeId && abs && s.desktopConfig?.summaryOpenIn === 'desk') {
          useApp.getState().deskShowFile(activeId, abs)
          return
        }
        openWsFile(targetFor(f, s.cfg, activeId || '', mvCfg.execMode))
      }}
    />
  ) : null, [showSummary, activeId, dm, params.readOnly, activeMessages, deskEnabled, deskCardsOk, teamDesk, running,
    mvCfg.cwd, mvCfg.execMode, mvCfg.extraRoots, mvModelId, amadeusRoot, sessionElsewhere, scrollToBottom, deskTakesFiles,
    s.cfg, s.desktopConfig?.summaryOpenIn])
  const full = !!creation.current && (phoneCanvas || creation.expanded || !creationFits || occupied)
  return (
    <CreationContext.Provider value={creation.entry}>
    <WorksContext.Provider value={modeDesk.works}>
    <TicketsInStoryboard.Provider value={boarded}>
    {/* 会话链接点了开右边的迷你会话小窗(12-19「随用随走」);小窗只挂在非子会话、非 Mini、非手机的这块聊天里 */}
    {/* 小窗里面(childSurface)沿用外层的挂点:小窗里再点会话链接 / 子会话行 = 小窗就地换成它,不整页换、也不挂到没有面板的会话下 */}
    <SessionPeekHost.Provider value={peekHost}>
    <ReviewContext.Provider value={params.childSurface || canvasOn || window.tangu?.remoteCaller || sessionElsewhere ? null : setReview}>
    <OperationContext.Provider value={operation}>
    <ToolCardDeskVisible.Provider value={!nativeRight || (summaryHere && summaryMounted && isActiveSpace)}>
    <ToolCardDeskContext.Provider value={toolCardDesk}>
    <div
      ref={registerChatView}
      className={`t2-chat-view${refDrop ? ' refdrop' : ''}`}
      data-dm={dm ? '' : undefined}
      data-creation={creation.current ? full ? 'full' : 'side' : undefined}
      data-chat-surface={leaf.type}
      data-canvas={canvasOn ? '' : undefined}
      data-session-id={activeId || undefined}
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'row', minWidth: 0 }}
      onDragOver={onRefDragOver}
      // 只有真的离开整块才撤高亮(子元素间移动会连发 leave/enter)
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setRefDrop(false) }}
      onDrop={onRefDrop}
      onPointerDownCapture={(e) => { if (!canvasOn && (e.target as Element).closest?.('[data-testid="chat-canvas-seg"]')) segAnchor.current = { at: performance.now(), a: chatAnchor(chatViewRef.current) } }}
    >
      {raiseTeam && mvCfg.soloAgentSlug && activeId && <TeamEditor
        agents={s.agentDefs.filter((a) => a.createdBy !== 'system' && !!a.libraryDir && ((!a.disabled && !hidden.has(a.slug)) || a.slug === mvCfg.soloAgentSlug))} team={null} initialMembers={[mvCfg.soloAgentSlug]}
        onClose={() => setRaiseTeam(false)} onSaved={(saved) => {
          setRaiseTeam(false)
          const parentId = activeId
          void useApp.getState().ensureTeamSession(saved.slug).then((session) => {
            if (!session) return
            useApp.getState().setSeedOnce(session.id, parentId)
            openSession(session.id, { newTab: true })
          })
        }} />}
      {/* data-kb-*: on a phone the column travels with the keyboard (mobile/src/keyboardRise.ts) — the whole of it while
          a conversation is on screen and at its end (it is laid out from the bottom up there, so it lands where layout
          puts it afterwards), the input alone otherwise: an empty chat's mark is centred, not bottom-anchored.
          Markers only; nothing reads them elsewhere. */}
      <div ref={chatColRef} className="t2-chat-col" data-kb-rise={anyShown ? 'end' : undefined}>
        {profile && <ProfileCard key={profile.msgId + profile.from} open={profile} onClose={closeProfile}
          onMention={profileSlug && canMention(profileSlug) ? (slug) => mentionAgentIn(chatColRef.current, slug) : undefined}
          dm={dm && activeId ? {
            slug: dmSlug, approval: dmApproval, running,
            onApproval: (m) => s.setExecConfig({ execMode: 'host', approvalMode: m, cwd: mvCfg.cwd }, activeId),
            // 引擎按 Agent 找「现在这段私聊」:只有正看着的就是它(没归档、在焦点那台上)时才给,免得归档了别的那段
            onStartOver: dmIsCurrent ? () => setConfirmOver(true) : undefined,
          } : undefined} />}
        {/* 「从头开始」= 现在 /new 那条路(归档 + 总结进记忆),先问一句;它正在干活时卡上那一项是灰的,这里再挡一道 */}
        {confirmOver && dm && <ConfirmDialog title={t('pc.dm.startOver')} message={t('dm.startOverConfirm')} confirmLabel={t('pc.dm.startOver')} danger={false}
          onClose={closeConfirm} onConfirm={() => { closeConfirm(); if (!running && dmIsCurrent) void rotateSolo('agent', dmSlug) }} />}
      {/* 头行只盖这一列(右栏卡片不动、不放会话标题);画布模式下它浮在舞台上面 */}
      {!params.miniSurface && <ViewHead leafId={leaf.id} testId="chat-canvas-seg" className={subjectCard && !subjectCard.hidden ? 't2-subject-head' : undefined}>
        {subjectCard && !subjectCard.hidden ? <ModeCardSlot mount={subjectCard} className="t2-subject" /> : null}
      </ViewHead>}
      {panel && activeId && <div className="t2-panel-head">
        <span className="t2-panel-session-title" title={displaySessionTitle(activeSession?.title, t)}>{displaySessionTitle(activeSession?.title, t)}</span>
        <button type="button" className="icon-btn" title={t('chat.panel.new')} aria-label={t('chat.panel.new')} onClick={panel.fresh}>
          <SquarePen size={16} />
        </button>
      </div>}
      {/* 私聊:对话列顶上是联系人(头像、名字、状态小字、「话题 N」),不是标题;没有「⋯」(右栏开合归整个 Tangu) */}
      {dm && nativeBar && dmNative.pop}
      {dm && !params.miniSurface && !nativeBar && <DmContactBar sessionId={activeId} slug={dmSlug} running={running}
        onProfile={openDmProfile} profileOpen={profile?.msgId === 'dm-bar' ? profile.from : undefined} />}
      {/* Human Desk 的东西拿到了主区时,摘要栏卡片栈不在场(右栏、窄过 760、画布)→ 卡在对话顶上;栏在场时 CSS 让掉它 */}
      {deskEnabled && activeId && !params.childSurface && !summaryHere && <HumanDeskSideCard sessionId={activeId} />}
      <ErrorBoundary key={activeId || 'none'}>
        <div className="t2-chat-body">
          {hasMessages && <FloatingToc scrollContainerRef={chatScrollRef} scanTrigger={shownMessages.length} />}
          <div className="t2-stream" data-kb-end ref={registerChatScroll}>
            {/* data-has-messages:样式靠它认「流里画着消息气泡」(短会话贴着输入区排,见 chat2.css)。只有总结卡 / 系统行、其余都不进列表的
                会话不算 —— 对齐原来的 `:has(> .t2-asst, > .t2-userwrap)`。
                别改回 `:has(…)` 再接 `> :first-child`:那种写法让页面上**任何地方**插入 / 移除一个元素都把整段对话的样式重算一遍。 */}
            <TicketsInModeView.Provider value={videosInView}>
            <div className="t2-stream-inner" data-has-messages={anyShown || topVideos ? '' : undefined}>
            {transcript.hasEarlier && !canvasOn && <button type="button" className="t2-history-page" onClick={transcript.earlier}>{t('chat.history.earlier')}</button>}
            {hasMessages && <ChildFromLine session={activeSession} />}
            {topVideos && <VideoTickets messageId={CHAT_TOP} sessionId={activeId!} />}
            {dm && hasMessages && !waitingForTail && !transcript.hasEarlier && !canvasOn && <DmHero slug={dmSlug} />}
            {!hasMessages || waitingForTail ? (
              // 空状态本身不在流里(见下面 .t2-chat-col 直属的那份):流只占输入框以上,
              // 在里面居中 = 视觉上偏高。骨架屏留在流里 —— 它替代的是消息,本就该从顶部排。
              historyLoading || waitingForTail ? <Skeleton variant="chat" /> : null
            ) : (
              // 待读插话和正文放进同一个数组:读到后同 id 的真消息接替它时 React 认成同一个节点
              // 已经进了正文的(turn_boundary 抢在 POST 应答前到)不再画一份,免得同 key 两个节点
              (pendingSend.msgs.length && !canvasOn && !transcript.hasNewer ? [...shownMessages, ...pendingSend.msgs.filter((p) => !activeMessages.some((x) => x.id === p.id))] : shownMessages).map((m) => {
                // 私聊:隔 5 分钟以上出一行时间(DmTimeRow 和这一条同一个 Fragment)
                const tr = dm ? dmTimes?.get(m.id) : undefined
                const row = ((): React.ReactNode => {
                const pend = pendingSend.props.get(m.id)
                if (pend && !activeMessages.some((x) => x.id === m.id)) {
                  return <EditorialMessage key={m.id} msg={m} pending={pend} userName={userName} userAvatar={userAvatar} fileCtx={fileCtx} handlers={pendingHandlers} />
                }
                if (isHiddenInList(m)) return m.id === latestSummaryId ? <TeamSummary key={m.id} message={m} /> : null
                if (m.role === 'user' && m.id === editingId) {
                  return <EditBubble key={m.id} original={m.content} value={editText} onChange={setEditText} userName={userName} userAvatar={userAvatar}
                    onSend={saveEdit} onCancel={() => setEditingId(null)} />
                }
                return (
                  <EditorialMessage
                    key={m.id}
                    msg={m}
                    showWaitDetails={showWaitDetails}
                    rootRef={m.id === streamingId ? streamingNodeRef : undefined}
                    footer={(m.id === runStatsMsgId && runStats) || traces.has(m.id) ? <>
                      {m.id === runStatsMsgId && runStats && <RunStatsLine stats={runStats} />}
                      {traces.has(m.id) && <SessionTraceLines traces={traces.get(m.id)!} sessionId={activeId || ''} />}
                    </> : undefined}
                    avatarUrl={m.role !== 'assistant' ? undefined : (() => {
                      // 群聊发言人:优先 agentId,缺失时按名反查 slug(agentDefs 晚到时自动纠正);仍无则不回退会话默认头像。
                      const aid = m.agentId || (m.agentName ? s.agentDefs.find((a) => agentNames(a).includes(m.agentName!))?.slug : undefined)
                      if (aid) return s.agentAvatars[aid]
                      if (m.agentName) return undefined
                      return curEngineId ? undefined : chatAgentAvatar
                    })()}
                    agentNameFallback={chatAgentName}
                    onProfile={openProfile}
                    profileOpen={profile?.msgId === m.id ? profile.from : undefined}
                    onBringBack={m.id === bringBackMsgId ? bringBack : undefined}
                    userName={userName}
                    userAvatar={userAvatar}
                    fileCtx={fileCtx}
                    modelId={mvModelId}
                    speakState={tts?.key === m.id ? tts.phase : undefined}
                    voice={voice}
                    handlers={handlersFor(m.id)}
                    todoInTail={m.id === tailTodo?.id}
                    dm={dm}
                    dmCont={dm && dmCont.has(m.id)}
                  />
                )
                })()
                // 私聊里每行都包同一个 Fragment(key 不变),时间行出现 / 消失时消息本身不重挂载(展开的过程、朗读不丢)
                return dm && row ? <Fragment key={m.id}>{tr && <DmTimeRow key="t" at={tr.at} withDay={tr.withDay} topic={tr.topic} tasks={tr.tasks} segment={tr.ids} sessionId={activeId} />}{row}</Fragment> : row
              })
            )}
            {/* 借 Comma:没发出去的那几条留在末尾,淡掉的气泡 + 原因 · 丢弃 · 重试(原因的原文在悬停提示里) */}
            {transcript.hasNewer && !canvasOn && <button ref={newerHistoryRef} type="button" className="t2-history-page" data-history-newer onClick={transcript.newer}>{t('chat.history.newer')}</button>}
            {s.failedSends.map((f) => (
              <EditorialMessage
                key={f.id}
                msg={{ id: f.id, role: 'user', content: f.text, attachments: f.attachments, status: 'done', timestamp: f.at }}
                userName={userName}
                userAvatar={userAvatar}
                fileCtx={fileCtx}
                footer={
                  <div className="t2-failed" role="status">
                    <span className="t2-failed-why" title={f.detail}><CircleAlert size={13} />{t(f.review ? 'chat.retryReview' : f.uncertain ? 'chat.retryUnknown' : `chat.failed.${f.reason}`)}</span>
                    {f.reason === 'quota' && <button type="button" className="t2-failed-btn" onClick={() => useApp.getState().openSettings('forsion')}>{t('chat.failed.credits')}</button>}
                    <button type="button" className="t2-failed-btn" onClick={() => useApp.getState().discardFailed(activeId!, f.id)}>{t('chat.failed.discard')}</button>
                    {(f.review || f.uncertain) && userWordsOf(f.text) && <button type="button" className="t2-failed-btn" onClick={() => {
                      appendReviewDraft(draftKey, userWordsOf(f.text))
                      setDraftField(draftKey, 'attachments', old => [...old, ...f.attachments])
                      if (f.workspaceFiles?.length) setDraftField(draftKey, 'wsFiles', old => [...old, ...f.workspaceFiles!])
                      useApp.getState().discardFailed(activeId!, f.id)
                    }}>{t('chat.retryEdit')}</button>}
                    {!f.review && <button type="button" className="t2-failed-btn primary" onClick={() => { void useApp.getState().retryFailed(activeId!, f.id) }}>{t(f.uncertain ? 'chat.retryCheck' : 'chat.failed.retry')}</button>}
                  </div>
                }
              />
            ))}
            {running && runStats && !runStatsMsgId && runStats.finishedAt == null && <div className="t2-runstats-solo"><RunStatsLine stats={runStats} /></div>}
            {running && activeId && s.isGroupVoting && <div className="t2-sys"><span className="t2-dot" /> {t('group.voting.inProgress')}</div>}
            {running && activeId && s.llmRetry && (
              <div className="t2-sys t2-retry" title={s.llmRetry.error}>
                ⟳ {llmRetryLine(s.llmRetry, t)}
                {llmRetryErrorTail(s.llmRetry) ? <span className="t2-retry-err">{llmRetryErrorTail(s.llmRetry)}</span> : null}
              </div>
            )}
            {s.compacting !== undefined && (
              <div className="t2-compact" role="status" aria-live="polite">
                <div className="t2-compact-head">
                  <span>{t('input.compacting')}</span>
                  <span className="t2-compact-pct">{s.compacting}%</span>
                </div>
                <div className="t2-compact-track"><div className="t2-compact-fill" style={{ width: `${s.compacting}%` }} /></div>
              </div>
            )}
            {/* 对话末尾:任务清单一行 + 等你处理的卡片堆,跟着最新内容走(画布模式下卡片堆回到输入框上方) */}
            {/* 翻到较早的一页时清单那行不画在页底(它说的是最新这一轮);卡片堆和失败气泡照画:里面有没发出去的草稿和要你点的重试 */}
            {!canvasOn && ((tailTodo && !transcript.hasNewer && !tailInSummary) || deck || storyboardLine) && (
              <div className="t2-tail" data-pending-deck>
                {tailTodo && !transcript.hasNewer && !tailInSummary && <TodoList key={tailTodo.id} todos={tailTodo.todos!} live={tailTodo.status === 'streaming' && running} stopped={tailTodo.status === 'stopped' || tailTodo.status === 'error'} folded />}
                {storyboardLine}
                {deck}
              </div>
            )}
            {dmSlug === 'muse' && activeId && anyShown && !canvasOn && !transcript.hasNewer && <QuotaPauseLine sessionId={activeId} />}
            {!params.childSurface && <div ref={setQuotaTailHost} className="t2-thread-quota-slot" />}
            </div>
            </TicketsInModeView.Provider>
          </div>
          <JumpToBottom key={activeId || ''} setter={jumpSetter} title={t('chat.jumpToBottom')} replies={replyCount} onClick={() => { transcript.reset(); scrollToBottom(true) }} />
          {/* 划线条(全应用同一条,components/selectionBar):这里接管「带去对话」那一格 —— 引用 / 顺便问(10-18 起「在侧栏提问」并进顺便问,开在右边那块面板),
              行为与原来的胶囊菜单一字不差;翻译和插件动作(⋯)由共用的那一层给。条自己 portal 到 body。 */}
          <ViewSelectionBar
            view="chat"
            watch={canvasOn ? chatColRef : chatScrollRef} // 画布开着:卡和右边阅读栏都在对话流外面,看这一列(别看整个视图:右边子会话面板里嵌着另一个 ChatView,两条菜单会叠在一起 —— Codex 评审)
            watchKey={`${activeId}:${activeMessages.length}:${canvasOn ? 'canvas' : 'chat'}`}
            dense={leaf.type === 'chat-panel'}
            source={() => ({ title: activeSession?.title || undefined, sessionId: activeId || undefined })}
            lead={(sel, done) => [
              { id: 'quote', label: t('chat.action.quote'), icon: <Quote size={14} />, lead: true, testId: 'selection-quote', onRun: () => { setReplyAt({ text: sel.text, rect: sel.rect }); done() } },
              // 划线顺便问:选中的那段作为引用,挂在它所在的那条回答上,主对话里什么都不发
              ...(activeId ? [{ id: 'btw', label: t('btw.selectionAction'), icon: <MessageCircleQuestion size={14} />, testId: 'selection-btw', onRun: () => {
                const sid = selectedCanvasSessionId() || activeId
                openBtw({ sessionId: sid, title: (sid === activeId ? activeSession : useApp.getState().sessions.find((x) => x.id === sid))?.title, quote: sel.text, modelId: mvModelId || undefined, messageId: selectedMessageId() })
                done()
              } }] : []),
            ]}
          />
          {replyAt && (
            <ReplyPopover
              text={replyAt.text}
              rect={replyAt.rect}
              onClose={closeReply}
              onAdd={(note) => {
                setQuoteDraft((prev) => quoteAdded(prev, quoteSid, replyAt.text, note))
                closeReply()
                composerRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus() // 接着写这条消息
              }}
            />
          )}
        </div>
      </ErrorBoundary>
      {!params.childSurface && (
        <ChatQuota
          tail={quotaTail}
          loggedIn={!!s.authInfo?.loggedIn && s.authInfo.tokenValid !== false}
          account={s.authInfo?.accountId ?? accountStorageId()}
          messageAnchor={quotaMessageAnchor}
          blocked={lastShownMessage?.status === 'error' && /\btoken_quota_exceeded\b/i.test(lastShownMessage.error ?? '')}
          visible={anyShown && tabInFront && isActiveSpace && !canvasOn && !historyLoading && !waitingForTail && !transcript.hasNewer}
          onToast={s.toast}
        />
      )}
      {/* 画布盖在对话流上(流照旧挂着、只是藏起来:切回来滚动位置还在);按树根挂,点到别的支时舞台不重挂。
          ⚠️ key 带前缀:和上面正文的 key={activeId} 是兄弟,在主线上两者同为会话 id → React 认重,
          画布开着换会话时旧正文删不掉,回到对话就上下叠两份(10-20 用户报) */}
      {(canvasOn || (canvasExit && canvasAllowed)) && activeId && treeRoot && (
        <ChatCanvas
          key={`canvas:${treeRoot}`} rootId={treeRoot} activeId={activeId} dir={canvasPref.dir} onDir={(dir) => setCanvasPref({ dir })} onChat={() => setCanvasPref({ on: false })}
          exiting={!canvasOn} onExited={() => setCanvasExit(false)}
        />
      )}

      {/* 空状态优先保持 view 居中;空间不足时按 composer 实高向上避让,小高度逐级精简。 */}
      {/* 历史读失败也是「没消息」:会话列表里带着最后一句话的就不是没聊过,不出初次招呼 */}
      {!hasMessages && !historyLoading && !canvasOn && dm && !activeSession?.last_line && <DmEmpty slug={dmSlug} />}
      {!hasMessages && !historyLoading && !canvasOn && !dm && !topVideos && <EmptyState2 center={freshCenter} rise={freshRise} compact={!!params.miniSurface} title={params.miniSurface ? t('mini.chatHint') : studioChat ? t('studio.chatTitle') : undefined} subtitle={studioChat ? t(studioRoot ? 'studio.chatHint' : 'studio.chooseProject') : undefined}>
        {(fallback: ReactNode) => <>
          {modeRender.empty && !params.miniSurface ? <EmptyModeCard cardKey={modeRender.empty.card} sessionId={activeId} cwd={mvCfg.cwd} fallback={fallback} />
            : <>{fallback}{showEntry && entry && <button type="button" className="btn sm" style={{ pointerEvents: 'auto' }} onClick={() => panel ? panel.openMode(entry.id) : void useApp.getState().newModeSession(entry.id)}>{entry.name[document.documentElement.lang.startsWith('zh') ? 'zh' : 'en']} · {t('input.mode.newChat')}</button>}</>}
          {panel && panel.resumeTitle !== null && <button type="button" className="t2-btn ghost t2-panel-resume" onClick={() => panel.resume()} disabled={panel.sending}>
            <History size={16} aria-hidden="true" />{t('chat.panel.resume')}
            <span className="t2-panel-session-title" title={displaySessionTitle(panel.resumeTitle, t)}>{displaySessionTitle(panel.resumeTitle, t)}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>}
          {!!panel?.olderDrafts.length && <div className="t2-panel-drafts">
            {panel.olderDrafts.map(row => <button key={row.id} type="button" className="t2-btn ghost t2-panel-resume"
              onClick={() => panel.resume(row.id)} disabled={panel.sending}>
              <SquarePen size={16} aria-hidden="true" />{t('chat.panel.draft')}
              <span className="t2-panel-session-title" title={displaySessionTitle(row.title, t)}>{displaySessionTitle(row.title, t)}</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>)}
          </div>}
        </>}
      </EmptyState2>}

      {/* 输入区整簇(新对话的项目栏 + 输入卡)一起悬浮:它们**都在 .composer-anchor 里**,
          正文才能真正铺满整列。留在外面就会各占一段布局,反倒被悬浮的卡盖住。
          新加与输入卡同簇的东西请一并放进来 —— 高度由 anchor 统一量成 --t2-composer-h。 */}
      {/* 聊天里弹的 toast(成就 / 引导任务)挂到这里:输入卡上方 12px、同一条中线(lib/chatToastDock,走查续六 6.5) */}
      <div className="t2-toast-dock" />
      <div className="composer-anchor" data-kb-rise ref={composerRef}>
        {/* 输入卡上方那一栏:左边是「在哪运行 / 项目 / 额外文件夹」几枚胶囊,右边是开场那一行;两半各有各的出现条件,栏本身只要有一半在就在。
            开场不再单占一行排在这一栏下面 —— 那样它夹在项目胶囊和输入卡之间(用户 10-13 报丑);一行放不下时整栏朝上折,胶囊始终贴着输入卡。
            ⚠️ 两半在同一个父节点下的固定位置:项目那半随建会话消失时,开场那一行不重挂(重挂 = 当成「看过了」)。 */}
        {(projectBarOn || openingOn) && (
          <div className="newchat-projectbar" data-perch={snowman || undefined}>
            <div className="newchat-projectbar-inner">
              {/* Chat 无项目:不露项目选择器，否则会悄悄建成 Work 会话。Coding Studio 另要求先选定项目。
                  P1-K7a:手机上另有「在哪运行」药丸(Chat 模式也要有 —— 聊天会话同样可以建在电脑上),排在项目药丸之前。 */}
              {projectBarOn && <>
                {/* 药丸自己判要不要画:手机 = 有得选才画;桌面主窗口恒画(至少标出「这台电脑」) */}
                {!studioChat && <RunLocationPicker />}
                {mvCfg.preset !== 'chat' && (studioChat && studioRoot ? <div className="project-pill" title={studioRoot} data-studio-project={studioRoot}><Folder size={13} /><span className="project-pill-name">{projectName(studioRoot)}</span></div> : <ProjectSelector
                  workspaces={remoteWs ?? s.workspaces()}
                  value={s.newChatWs?.key ?? landingRoot ?? null}
                  onChange={(w) => s.setNewChatWs(w)}
                  // 「添加本地项目 / 云端项目」加的都是这一端的:运行位置在别的电脑上时不给
                  onAddProject={!remoteWs && window.tangu?.pickDirectory ? () => void s.addLocalWorkspace() : undefined}
                  onCloneProject={!remoteWs && window.tangu?.pickDirectory ? () => void s.cloneGitProject() : undefined}
                  onAddCloudProject={remoteWs ? undefined : (name) => void s.addCloudProject(name)}
                />)}
                {/* Coding Studio 的新对话也要露:草稿里的额外文件夹照样会随它建的会话带走,看不见胶囊 = 没人看见的授权(Codex 评审) */}
                <ExtraFolders />
              </>}
              {/* 开场:新对话(还没有消息)时说一句上次之后后台替这个 Agent 写下了什么。团队 / 群聊 / 成员会话 / 外部引擎 / 小窗不出(那里没有「这一个 Agent」)。 */}
              {openingOn && <SessionOpening slug={chatAgentSlug} />}
            </div>
          </div>
        )}

        {/* 概览不在前台(右栏收着 / 前台是别的标签 / 这格不是主人)时,后台进程、Desk 新东西、概览搬家提示退到输入框上方这一行。
          * 点了 = 展开右栏到概览并滚到那张卡;没有规则右栏或对话列窄于 760 时后台胶囊照旧向上弹清单 */}
        {activeId && !params.childSurface && !summaryHere && (hasMessages || deskChip || movedHint) && <BgStrip sessionId={activeId} messages={activeMessages}
          onReveal={canRevealSummary ? () => revealSummaryHere('bg') : undefined}
          lead={deskChip || movedHint ? <>
            {movedHint && <SummaryMovedHint onOpen={() => revealSummaryHere()} onDismiss={movedHint.done} />}
            {deskChip && <DeskChip name={deskChip.name} onClick={() => { deskChip.dismiss(); revealSummaryHere('desk') }} />}
          </> : undefined} />}
        <AnimatePresence>
          {s.filePreview && (
            <WorkspaceFilePreview key={s.filePreview.name} target={s.filePreview} onClose={() => s.setFilePreview(null)} />
          )}
        </AnimatePresence>
        <Composer2
          sessionId={activeId}
          dm={dm ? { name: dmName, approval: dmApproval, onShield: (el) => openDmProfile(chatColRef.current?.querySelector<HTMLElement>('.t2-dm-bar-avatar') ?? el, 'avatar') } : undefined}
          activityReply={activityReply}
          // 卡片堆在对话末尾时这里只放「↓ N 件等你」药丸(滚出视野才露);画布模式下卡片堆本身回到这里。
          // 「N 件等你」与子会话药丸(借鉴 Comma 2.2)同一排;两颗都不露时这一排是空的(CSS :empty 收掉)
          approvalTray={<>{canvasOn ? deck : (
            <div className="t2-deckpill-row">
              {deckItems.length > 0 && <DeckPill key={activeId ?? ''} rootRef={chatScrollRef} composerRef={composerRef} count={deckItems.length} todos={tailTodo?.todos} onClick={() => { transcript.reset(); scrollToBottom(true) }} />}
              <ChildSessionsPill key={`child-${activeId ?? ''}`} rootRef={chatScrollRef} sessionId={activeId} onJump={jumpToChildBlock} />
            </div>
          )}{trayOf(videoShown, 'video:')}<VideoStrip sessionId={activeId} /></>}
          perch={snowman ? <XyraSnowman /> : undefined}
          advisory={!params.childSurface ? <TargetHealthNotice sessionId={activeId} /> : undefined}
          // 实时语音:只有跟随侧栏的主区聊天接得住(固定会话的分屏/隐藏标签不许抢交接);发往的就是本视图的会话
          panel={panel}
          draftScope={studioChat && studioRoot ? 'studio:'+studioRoot : undefined}
          liveOwner={followActive && leaf.loc === 'main'}
          liveSessionKey={activeId}
          disabled={!!params.readOnly || !composerTargetReady || (studioChat && !studioRoot) || agentEngineHere !== 'ready'}
          editableWhileDisabled={composerStarting && !params.readOnly && !(studioChat && !studioRoot) && agentEngineHere === 'ready'}
          onTypeWhileDisabled={followActive && !activeId ? noteTypedWhileStarting : undefined}
          disabledPlaceholder={studioChat && !studioRoot ? t('studio.chooseProject') : agentEnginePlaceholder(agentEngine, agentEngineHere, t) || targetPlaceholder}
          running={running}
          execConfig={teamCfg ? { ...mvCfg, approvalMode: teamCfg.approvalMode || mvCfg.approvalMode } : mvCfg}
          teamApproval={!!teamCfg}
          models={visibleModels}
          modelsResponse={s.modelsResp}
          modelId={mvModelId}
          onModelChange={(id) => { tanguCount('modelSwitchUser'); s.setSessionModel(id, activeId, !params.childSurface) }}
          engines={s.engines}
          engineId={composerEngine}
          engineModels={composerEngine ? (s.engineCaps[composerEngine]?.models ?? []) : undefined}
          engineModelId={mvCfg.engineModelId || (agentEngine ? runAgentDef?.engineModel : undefined)}
          onEngineModelChange={activeId ? (id) => s.setSessionEngineModel(id, activeId) : (id) => s.setNewChatCfg((c) => ({ ...c, engineModelId: id || undefined }))}
          engineCommands={composerEngine ? (s.engineCaps[composerEngine]?.commands ?? []) : undefined}
          thinkingLevel={mvCfg.thinkingLevel}
          ultra={mvCfg.ultra}
          onThinkingChange={(lv, ultra) => s.setSessionThinking(lv, activeId, !params.childSurface, ultra)}
          fast={mvCfg.fast}
          onFastChange={(on) => s.setSessionFast(on, activeId)}
          defaultModelIds={{
            backgroundModelId: s.desktopConfig?.backgroundModelId || '',
            imageModelId: s.cfg.imageModelId || '',
            visionModelId: s.cfg.visionModelId || '',
          }}
          onDefaultModelChange={s.setDefaultModel}
          // 写的是引擎 config.json 的 modelOverrides;露不露由引擎的 modelOverridesWritable 决定(ModelPill 里判)
          onContextWindowChange={(id, n) => void s.setModelContextWindow(id, n)}
          maxIterations={mvCfg.maxIterations}
          onMaxIterationsChange={activeId ? (n) => s.setSessionMaxIterations(n, activeId) : (n) => s.setNewChatCfg((c) => ({ ...c, maxIterations: n }))}
          verifyCommand={mvCfg.verifyCommand}
          onVerifyCommandChange={activeId
            ? (cmd) => s.setExecConfig({ verifyCommand: cmd || undefined }, activeId)
            : (cmd) => s.setNewChatCfg((c) => ({ ...c, verifyCommand: cmd || undefined }))}
          planMode={mvCfg.planMode}
          // 成员会话不给计划模式:团队模式下没有它(成员的配置每次激活按团队重写,这里开了也不作数)。
          onPlanModeChange={teamCfg || modeLock ? undefined : activeId ? (v) => s.setSessionPlanMode(v, activeId) : (v) => s.setNewChatCfg((c) => ({ ...c, planMode: v }))}
          noChildSessions={mvCfg.noChildSessions}
          // 会话进行中也能改:存进会话配置(引擎起的那几轮 —— 子会话回报叫醒、会话消息、续跑 —— 读的是存值)
          onNoChildSessionsChange={teamCfg || modeLock ? undefined : activeId ? (v) => s.setSessionNoChildSessions(v, activeId) : (v) => s.setNewChatCfg((c) => ({ ...c, noChildSessions: v || undefined }))}
          preset={mvCfg.preset}
          onPresetChange={activeId ? undefined : (p) => s.setSessionMode(p)}
          voiceMode={voiceOn}
          onVoiceModeChange={chatAgentSlug ? (on) => void s.setVoiceMode(chatAgentSlug, on) : undefined}
          groupChat={mvCfg.groupChat}
          groupAgents={mvCfg.groupAgents}
          groupTempAgents={mvCfg.groupTempAgents}
          // Solo agents create a separate team from the add menu; project and team sessions edit their roster in place.
          onGroupChange={params.childSurface || mvCfg.soloAgentSlug || mvCfg.soloEngineId ? undefined : activeId ? (patch) => s.setSessionGroup(patch, activeId) : (patch) => s.setNewChatCfg((c) => ({ ...c, ...patch }))}
          onAddAgent={mvCfg.soloAgentSlug ? () => setRaiseTeam(true) : undefined}
          // 成员会话不给「任务」行(现状)。点「任务」只关计划和团队,不动审批档(B2,12-18)。
          modeLock={modeLock}
          onNormalWork={teamCfg || modeLock ? undefined : () => {
            if (activeId && isPluginModeId(modeRender.modeId)) return openTaskChat(activeId)
            const patch: Partial<AgentConfig> = { planMode: false, groupChat: false }
            if (mvCfg.teamSlug && !mvCfg.agentSlug) patch.agentSlug = mvCfg.groupAgents?.[0] || s.defaultAgentSlug
            if (activeId) s.setExecConfig(patch, activeId)
            else { s.setSessionMode('work'); s.setNewChatCfg((cfg) => ({ ...cfg, ...patch })) }
          }}
          skills={composerSkills}
          onSkillsWanted={refreshComposerSkills}
          skillScope={skillScope}
          agents={s.agentDefs}
          // 拍板 ⑪:对话中可切 Agent,入口先放模式切换菜单;群聊态 / 私聊(钉死)/ 引擎会话不给。
          onAgentSwitch={!params.childSurface && activeId && hasMessages && !mvCfg.groupChat && !mvCfg.soloAgentSlug && !mvCfg.soloEngineId && !mvCfg.teamSlug && !mvCfg.engineId ? (slug) => s.selectSessionAgent(slug, activeId) : undefined}
          currentAgentSlug={mvCfg.agentSlug || s.defaultAgentSlug}
          // 收件人芯片(11-02 起在工具行里,方案 A)。Chat 固定使用创建时的当前默认 Agent，不露选择器；Work 的云会话仍可选 Agent，外部引擎仍 host-only。
          // 轨道方案 §4:门控去掉 `!groupChat`(06-25 那道「群聊态无单一主 agent」门的理由随选择条消失 ——
          // **这枚就是群聊/团队模式的配置器**),换成轨道身份钉死的三把锁(私聊 / 私聊引擎 / 独立团队)。开聊后收起,会话中换人走模式菜单。
          recipientChip={!params.miniSurface && !params.childSurface && !hasMessages && mvCfg.preset !== 'chat' && !mvCfg.soloAgentSlug && !mvCfg.soloEngineId && !mvCfg.teamSlug
            ? <AgentSelectStrip sessionId={activeId} cfg={mvCfg} />
            : undefined}
          // 私聊(Agent 轨道):@ 候选换成本机项目 → 派遣(方案 §5.4);只有带路径的本地工作区(派遣工具 host-only)。
          mentionProjects={mvCfg.soloAgentSlug ? s.workspaces().filter((w) => w.kind === 'local' && !!w.path).map((w) => ({ name: w.name, path: w.path! })) : undefined}
          onNewSession={params.childSurface ? undefined : panel ? panel.fresh : () => {
            if (mvCfg.soloAgentSlug) { if (!running) void rotateSolo('agent', mvCfg.soloAgentSlug) }
            else if (mvCfg.soloEngineId) { if (!running) void rotateSolo('engine', mvCfg.soloEngineId) }
            else void s.newSession()
          }}
          onBranch={!params.childSurface && activeId ? () => void s.branchFromMessage(undefined, activeId) : undefined}
          onOpenSettings={() => s.openSettings('skills')}
          // 成员会话只转 approvalMode:Composer2 顺手带的 cwd / execMode 是成员的,整对象 PUT 进团队会话会盖掉团队的。
          onExecConfigChange={teamSid && teamCfg
            ? (patch) => { if (patch.approvalMode) s.setExecConfig({ approvalMode: patch.approvalMode }, teamSid) }
            : (patch) => s.setExecConfig(patch, activeId)}
          onSend={async (text, attachments, workspaceFiles, skillIds, mentions, opts) => {
            if (studioChat) {
              const target = useCodeStudio.getState().prepareRun()
              if (!target) return false
              return useApp.getState().send(text, attachments, workspaceFiles, skillIds, mentions, target.sessionId, false, true, opts)
            }
            return s.send(text, attachments, workspaceFiles, skillIds, mentions, activeId, false, !activityReply, opts)
          }}
          onStop={() => s.stop(activeId)}
          quotes={quotes}
          quoteNotes={quoteNotes}
          onQuoteNote={(quote, note) => setQuoteDraft((prev) => quoteNoted(prev, quoteSid, quote, note))}
          onRemoveQuote={(index) => setQuoteDraft((prev) => {
            const list = quotesFor(prev, quoteSid)
            return quoteNoted({ sid: quoteSid, list: list.filter((_, i) => i !== index), notes: notesFor(prev, quoteSid) }, quoteSid, list[index] ?? '', '')
          })}
          onClearQuote={() => setQuoteDraft(NO_QUOTE_DRAFT)}
          // /btw [问题]:带本会话上下文旁聊(会话级浮窗);输入框挂着的引用一并带过去
          onBtw={activeId ? (question, quote) => openBtw({ sessionId: activeId, title: activeSession?.title, question, quote, modelId: mvModelId || undefined }) : undefined}
          // 引擎 context_info 报的窗口是真实预算口径(覆盖表/族兜底),优先于模型列表值——两边可能不一致
          contextWindow={activeCtxInfo?.ctxWindow || activeModel?.contextWindow || 0}
          ctxInfo={activeCtxInfo}
          ctxTokens={activeUsage.ctx}
          sessionTokens={activeUsage.base + activeUsage.live}
          runCost={activeUsage.runCost}
          costLimit={activeUsage.costLimit}
          onCompact={(focus) => void s.compact(activeId, focus)}
          seedText={panel ? null : s.steerRestore ?? (params.childSurface ? null : s.pendingDraft)}
          seedShare={params.childSurface || leaf.type === 'chat-panel' || (s.pendingShare?.sessionId && s.pendingShare.sessionId !== activeId) ? null : s.pendingShare}
          takeSeedShare={s.takePendingShare}
          appendRefs={panel ? panelRefs : params.childSurface ? null : s.draftRefs}
          onAppendRefsConsumed={panel ? () => setPanelRefs(null) : s.clearDraftRefs}
          // 侧栏聊天默认引用主区当前笔记；Space 的主区分栏可显式 opt-in，
          // 让同屏 ChatView 也跟随旁边的 Amadeus 文档。
          autoRefFromMain={!params.childSurface && (!!panel || leaf.loc !== 'main' || params.autoRefFromMain === true)}
          liveRef={params.childSurface ? null : humanChip}
          onLiveRefRemove={activeId ? () => useApp.getState().humanDeskAct(activeId, { type: 'stop' }) : undefined}
          appRef={!params.childSurface ? appRefOf(params.appRef) : null}
          onSeedConsumed={() => { if (s.steerRestore && activeId) s.clearSteerRestore(activeId); else if (!params.childSurface) s.setPendingDraft(null) }}
          sentHistory={sentHistory}
          pendingSteer={s.steerPending}
          steerInline={!canvasOn}
          withdrawSteerRequest={recallSteer}
          onWithdrawSteerRequestDone={() => setRecallSteer(null)}
          onCancelSteer={activeId ? (id) => { void s.withdrawSteer(activeId, id) } : undefined}
          onWithdrawSteer={activeId ? (id) => s.withdrawSteer(activeId, id) : undefined}
          onSteerNow={activeId ? () => { void s.steerNow(activeId) } : undefined}
        />
        {/* Muse 的开场建议(新对话、没消息时;开场那一行出现的同一组条件):Chat Box 正下方最多三行 */}
        {openingOn && !studioChat && !dm && startersHere && <MuseStarters draftKey={activeId ?? NEW_CHAT_DRAFT} centered={freshCenter} />}
      </div>
      {/* 后台记忆维护的观察者(12-05 起没有界面:状态条撤掉,提醒 / 留痕 / 图标回流照旧)。⚠️ 留在 ChatView 里无条件挂,
        * 别跟着卡片栈进 portal:右栏一收它就停 */}
      {/* ⚠️ key 带前缀:它和上面正文的 <ErrorBoundary key={activeId}> 同为 .t2-chat-col 的直属子节点,同 key → React 认重,
        * 每次重渲都新挂一份正文、旧的删不掉;正文里的 ref / effect 回写状态又触发重渲 → 渲染线程死循环(12-19,同画布那条) */}
      {!params.childSurface && activeId && s.historianEnabled && <HistorianStatus key={`historian:${activeId}`} sessionId={activeId} />}
      {/* 摘要栏卡片栈(进度 / 后台 / 产物 / 来源 / 工作范围 / 插件卡 / Agent Desk 卡片态)住在原生右栏「概览」(SummaryView):
        * 主区前台这格是主人时画进右栏宿主;props / context / 按会话的开合原样 */}
      {summary && <SummarySlot panel={dockAside ? childPanel : dockDesk ? deskPanel : null} inline={summaryInline} off={canvasOn || !!showReview} sessionId={activeId ?? null}>
        {summary}
      </SummarySlot>}
      </div>
      {creation.current && <ErrorBoundary key={'creation:' + creation.current.key}>
        <Suspense fallback={null}><CreationDesk desk={creation} work={creation.current} full={full} canSplit={!phoneCanvas && creationFits && !occupied} /></Suspense>
      </ErrorBoundary>}
      {showReview && <PullReview key={JSON.stringify(review)} target={review} readOnly={!!params.readOnly} close={() => setReview(undefined)} />}
      {operation?.expanded && deskEnabled && !creation.current && activeId && !childSelections[activeId] && !canvasOn && !showReview
        ? <OperationPanel key={operation.run} sid={activeId} /> : !nativeRight && deskPanel}
      {!dockAside && childPanel}
    </div>
    </ToolCardDeskContext.Provider>
    </ToolCardDeskVisible.Provider>
    </OperationContext.Provider>
    </ReviewContext.Provider>
    </SessionPeekHost.Provider>
    </TicketsInStoryboard.Provider>
    </WorksContext.Provider>
    </CreationContext.Provider>
  )
})

/** 本地时刻 → 日程锚点串 `YYYY-MM-DDTHH:mm`(与 agentSchedule 的 calendarDate 编码同款;绝不走 toISOString=UTC)。 */

const CreationDesk = lazy(() => import('./chat2/CreationDesk'))
