import { displayAvatar, displayAccountOf } from '../../services/backendService'
/**
 * Tangu 的 store 半身:会话 / 消息 / run / 输入框 / Desk / 插话排队 / 工作区导航这一侧的状态与动作。
 * 核心插件化第 2a 步从 stores/appStore.ts 原样搬来(方案 docs/ToBeImproved/Tangu核心插件化方案_2026-10-17.md 第 9 节)。
 * 仍是**同一个** useApp 实例:appStore 用 createTanguSlice 把这一半拼进去,一次 set 照旧能同时改两边的字段,
 * 139 个 import 方和测试照旧从 stores/appStore 取 useApp / AppState / 这里导出的辅助函数(那边转出)。
 * 宿主那一侧的东西(账号代 / 目录代计数、unit 轮询节拍与等恢复、焦点那台的家目录拉取)经 TanguSliceDeps 交进来,
 * 不 import appStore 的值 —— 它是组装点,反过来引会成环。
 */
import { requestChatRight } from '../chatRight'
import { dmTaskParent, isDmTaskRow } from '../../../../../tangu-agent/src/contracts/dmTasks'
import type { EnginePluginMode } from '../../views/chatModes'
import { isAutoLiveView, BROWSER_TOOL, nextReplyOperation } from '../operation'
import { CASCADE_VOICE_HINT } from '../../services/voiceCascadeHint'
import { sessionOnScreen, useChildChat } from '../../stores/childChatStore'
import { readGroupSpeech, splitDoneMark } from '../../../../../tangu-agent/src/contracts/groupSpeech'
import { createRunEventBatch } from './runEventBatch'
import { publishUIArrivals, uiArrivalKey } from './intelligentUiArrivals'
import type { ComposerMake } from '../../../../../tangu-agent/src/contracts/composerMake'
import type { ProjectSettings, AgentConfig, AgentRunEvent, Attachment, CtxInfo, FailedRunRecord, UIStateSeenRecord, MessageMakeRecord, ModelsResponse, NormalAgentDef, MsgSeg, SessionRecord, SketchItem, SubChat, TanguDesktopConfig, TodoItem, ToolEvent, UiMessage, WorkspaceDescriptor, StoredDesktopConfig, TeamDef, ThinkingLevel } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { clearDeviceSticky, noteDeviceRefusal } from '../../services/deviceMarks' // P1-K7a
import { tanguDelegatedAdmin } from '../delegatedRole'
import { DEFAULT_CLOUD_PROJECT, DEFAULT_LOCAL_WORKSPACE_KEY, ROOTLESS_WORKSPACE_KEY, cloudProjectKey, isHomeSession, isIndependentOrbitConfig, isTeamImageAvatar, sessionWorkspaceKey, SHOW_SYSTEM_PROMPT_KEY, THINKING_LEVELS } from '../../../../../tangu-agent/src/contracts/clientTypes'
import * as api from '../../services/backendService'
import { bindSession, focusRef, focusTarget, forgetSession, homeTarget, inheritBinding, inheritChildRows, refForSession, sameRef, setFocusTarget, targetForRef, targetForSession, targetKeyOf, withLocation, yieldToHomeListing, HOME_REF, type EngineTarget, type TargetKey, type TargetRef } from '../../services/engine/targets'
import { capsForRef } from '../../services/engine/targetCaps'
import { healthOf, isTerminal } from '../../services/engine/health'
import { isProjectWorkspace, newSessionConfig, projectDefaultsForNewSession, settleModes, settlePlanMode } from '../../stores/projectSettings'
import { abortRunAndWait, checkRunReceipt, cancelSteer, currentPlatform, expediteSteer, listActiveRuns, resolveApproval, resolveInquiry, sendRenderReceipt, startRun, steerRun, subscribeRunEvents } from '../../services/agentRunService'
import { forgetSketchRun, markLiveSketch, setSketchReceiptSink, sketchReceiptKey } from '../../components/SketchCard' // 经 SketchCard 转出:不加新的宿主依赖(见那边的注释)
import { effectiveTtsConfig, speakMessage, stopSpeaking, ttsState } from '../../services/ttsService'
import { sessionCallMode } from '../../services/realtimeCall'
import { splitSuggestions } from '../../views/chat2/suggest'
import { clearSuggestion, requestSuggestion } from '../../views/chat2/promptSuggest'
import { restoreStoppedInput, sessionCreatedFor } from '../../views/chat2/composerDrafts'
import type { ChatRef } from '../../components/chatDragRef'
import type { PreviewTarget } from '../../components/WorkspaceFilePreview'
import { openWsFile } from '../../views/wsFileNav'
import { effectiveSessionMode } from '../../views/sessionMode'
import { track } from '../../achievements/store'
import { tanguCount, tanguModelCount, tanguSetting } from '../telemetry'
import { initFirstRun, noteRunEnded, noteSessionsListed } from '../firstRun'
import { finishRunStats, stepRunStats, type RunStats } from '../../stores/runStats'
import { AGENT_WRITE_TOOLS, DESK_EDIT_TOOLS, DESK_PERSIST_KEY, agentSlot, agentWriteChecks, deskIdentity, deskItemFor, deskPathId, deskReduce, deskSessionsChanged, adoptDeskArrangement, extractStreamingString, isDuplicateShow, liveDeskPath, packDeskMap, resolveDeskPath, unpackDeskMap, type DeskAction, type DeskCore, type DeskItem, type DeskSnapshot } from '../../stores/deskPlan'
import { deskAcceptsFiles } from '../../amadeus/plugins/deskCompanion'
import { HUMAN_DESK_PERSIST_KEY, adoptHumanDesk, deskSideOf, humanDeskPauseMs, humanDeskReduce, humanDeskSessionsChanged, humanWatching, packHumanDeskMap, unpackHumanDeskMap, type DeskSide, type HumanDeskAction, type HumanDeskCore, type HumanDeskState } from '../../stores/humanDeskPlan'
import { usePageStore } from '../../amadeus/store/pageStore'
import { currentLocale, registerMessages, translate, translationValues } from '../../i18n'
import { pointsReadToken, publishAccountQuota, reconcilePointsRead } from '../../services/accountQuota'
import { sanitizeAnswerBy, sanitizeApprovalAddon, sanitizeApprovalBrowser, sanitizeApprovalPreviewI18n, sanitizeApprovalReason, sanitizeApprovalRemote } from '../../approvalReason'
import { normalizeSessionEmoji } from '../../../../../tangu-agent/src/contracts/sessionEmoji'
import { isRunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'
import { turnResumeMarker, isContinuationRow, isInterruptReason, parseInterruptedNotice, type InterruptReason, type TurnResumeReason } from '../../../../../tangu-agent/src/contracts/turnResume'
import { inflightFromResult, markUnfinishedInflight, type ToolEventWithInflight } from '../inflightTool'
import { forgetUICardsSent, markUICardsSent, pendingUICards, seenUICards } from '../../components/intelligentUiSnapshot'
import { forgetUIStateForSession, uiStateKey } from '../../components/intelligentUiState'
import { uiStateReceipt } from '../../../../../tangu-agent/src/contracts/intelligentUiReceipt'
import { savedChatWidget, savedWidgetOf } from '../../services/widgetClient'
import { interruptedRunError, isInterruptedRunError } from '../../views/chat2/continueTurn'
import { isEngineModelNoApiKey } from '../../../../../tangu-agent/src/contracts/engineModelError'
import { DEFAULT_APPROVAL, applyPreset, stickyDefaults, withAmadeusWorkspace } from '../../../../../tangu-agent/src/contracts/sessionDefaults'
export { DEFAULT_APPROVAL, DEFAULT_THINKING, applyPreset, stickyDefaults, withAmadeusWorkspace } from '../../../../../tangu-agent/src/contracts/sessionDefaults'
import type { StoreApi } from 'zustand'
import { defaultModelOf, newChatModelId, rememberedModelId, reloadDesktopConfig, writeFocusModel, type AppState } from '../../stores/appStore'
import '../messages' // Tangu 自己的文案片段(核心插件化 2c)
import { failReason, requireUploaded, type FailedSend } from './failedSend'
import { notifySteerDropped } from './steerDropped'
import { cancelQuotaReminder } from './quotaReminders'
import { sourcesFromMetadata } from '../../../../../tangu-agent/src/contracts/citeSources'
import { parseTableApproval, tableResultMeta } from '../../../../../tangu-agent/src/contracts/tableChange'
import type { WebSource } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { agentName, agentNames } from '../../agentName'
import { pinsDefaultAgent, sessionAgentSlug } from '../../../../../tangu-agent/src/contracts/sessionAgent'


// 本文件自带的词条片段(命名空间 `appstore.*`,与其它文件不重叠)。
// store 活在 React 之外,取词一律走模块级 `translate`,不能用 hook。
registerMessages({
  'chat.retryOriginal': { zh: '重试原消息', en: 'Retry original message' },
  'chat.retryUnknown': { zh: '暂时无法确认是否送达，请先核对会话', en: 'Delivery is uncertain. Check the conversation first.' },
  'chat.retryReview': { zh: '请核对原消息和上次进度后再发送', en: 'Review the original message and previous progress before sending.' },
  'chat.retryEdit': { zh: '放入输入框', en: 'Add to composer' },
  'chat.retryCheck': { zh: '核对后重试', en: 'Check and retry' },
  'appstore.dispatchStarted': { zh: '已在 {name} 新建会话开工', en: 'Started a session in {name}' },
  // 团队模式下没有计划模式(成员不吃它):开团队时顺手关掉 / 团队会话里开不了
  'appstore.planOffForTeam': { zh: '计划模式已关闭：团队模式下不能用', en: 'Plan mode was turned off: it is not available in team mode' },
  'appstore.planNotInTeam': { zh: '团队模式下不能开计划模式', en: 'Plan mode is not available in team mode' },
  'app.ctxWindowSaveFail': { zh: '上下文上限没保存：{e}', en: 'Could not save the context limit: {e}' },
  'solo.engineTooOld': { zh: '当前引擎版本不支持私聊/团队会话，请升级引擎', en: 'This engine version does not support direct or team sessions; please update the engine' },
  'solo.rotateBusy': { zh: '这条私聊还在运行中，等它结束再开新会话', en: 'This direct chat is still running; wait for it to finish before starting a new session' },
  'group.ended.done': { zh: '全员表示已完成', en: 'All members are done' },
  'group.ended.settled': { zh: '没有新的发言了，讨论结束', en: 'No new remarks; the discussion ended' },
  'appstore.contentTruncated': { zh: '[输出过长，界面已截断显示]', en: '[Output too long, truncated for display]' },
  'appstore.stopping': { zh: '正在停止，等待任务退出…', en: 'Stopping; waiting for the run to exit…' },
  'appstore.stopFailed': { zh: '停止尚未确认：{e}', en: 'Stop not confirmed: {e}' },
  'appstore.steerQueued': { zh: '插话已请求，将在安全边界接入；原任务继续保留。', en: 'Steering requested at the next safe boundary; the original task is preserved.' },
  'appstore.steerFailed': { zh: '暂未加速插话，消息仍保留在等待区：{e}', en: 'Could not expedite steering; your message remains queued: {e}' },
  'appstore.steerDiscardedCall': { zh: '插话中断了此工具调用的生成；工具尚未执行。', en: 'Steering interrupted this tool call during generation; it was not executed.' },
  'approval.sendFail': { zh: '审批没送达：{e}，请重试', en: 'Approval was not delivered: {e} — please retry' },
  // 审批档 PUT 失败:引擎按存值审批,没存上就不能停在新档上
  'appstore.approvalSaveFailed': { zh: '审批档没能保存，已恢复为原来的档（{e}）', en: 'Couldn’t save the approval mode; restored the previous one ({e})' },
  'appstore.approvalSaveRaced': { zh: '审批档被更早的一次保存覆盖，已改为实际生效的档', en: 'An earlier save overwrote the approval mode; now showing the one in effect' },
  // agent 经 update_session_settings 改了会话设置(session_config_changed)。*In = 改的不是眼前这个会话(后台会话的 run)。
  // 换模型不进当前 run:回复进行中插的话会并进这一轮(steer),仍用原模型 → 只能说「这轮回复结束后」。
  'appstore.agentSwitchedModel': { zh: 'Agent 已把本会话的模型切到 {model}，本轮回复结束后的下一条消息起生效', en: 'The agent switched this conversation to {model}; it takes effect after this reply finishes' },
  'appstore.agentSwitchedModelIn': { zh: 'Agent 已把「{title}」的模型切到 {model}，本轮回复结束后的下一条消息起生效', en: 'The agent switched “{title}” to {model}; it takes effect after that reply finishes' },
  'appstore.agentSetThinking': { zh: 'Agent 已把本会话的思考深度调为「{level}」', en: 'The agent set this conversation’s thinking depth to {level}' },
  'appstore.agentSetThinkingIn': { zh: 'Agent 已把「{title}」的思考深度调为「{level}」', en: 'The agent set the thinking depth of “{title}” to {level}' },
})

/** 主区特殊视图(从侧栏特殊卡片打开;作主区 leaf,与对话同组 tab)。 */
export type SpecialKind = 'agents' | 'workspace'
/** send 的附加选项(放在位置参数之后,免得再往那串位置参数里加)。newTopic:运行中这条按「另起话题」插话(11-08)。 */
type RetrySource = { failedRunId?: string; scope?: string; skillIds?: string[]; mentions?: FailedSend['mentions'] }
type RetryTarget = RetrySource & { make?: ComposerMake; userId: string; text: string; attachments: Attachment[]; tailId: string; scope: string }
function sessionModel(state: AppState, sessionId: string): string | undefined {
  return state.sessions.find(s => s.id === sessionId)?.model_id || useChildChat.getState().sessions[sessionId]?.model_id
    || defaultModelOf(state, refForSession(sessionId)) || state.modelsResp?.defaultModelId || undefined
}

function runDefaults(state: AppState, agentConfig: AgentConfig, onUnit: boolean): AgentConfig {
  agentConfig = settleModes(agentConfig)
  if (!onUnit && !agentConfig.imageModelId && state.cfg.imageModelId) agentConfig.imageModelId = state.cfg.imageModelId
  if (!onUnit && !agentConfig.videoModelId && state.desktopConfig?.videoModelId) agentConfig.videoModelId = state.desktopConfig?.videoModelId
  // 辅助视觉模型:本端刚改完就生效(不必等引擎那边 config.json 的 60s 槽缓存过期)。
  if (!onUnit && !agentConfig.visionModelId && state.cfg.visionModelId) agentConfig.visionModelId = state.cfg.visionModelId
  // 同理带上「何时转写」档:云端会话的引擎读不到本机 config.json,不带就永远按 auto 跑。
  if (!onUnit && !agentConfig.visionMode && state.cfg.visionMode) agentConfig.visionMode = state.cfg.visionMode
  return agentConfig
}

/** make:这条发出时输入框参数行的设置。插话、排队、重试、编辑重发都带原来那份,不取当下的。 */
/** fresh:只管这一次隐式新建的会话用什么模型 / 思考档(任务卡「新会话」),不经过空白新对话的草稿 —— 那是用户正在写的下一条的。 */
export interface SendOpts {
  /** A companion that owns its selection receives the new session instead of activating it in the main view. */
  onPanelCreated?: (id: string) => void
  panelDraftKey?: string
  voiceStarted?: (runId: string) => void
  fresh?: { model?: string; thinkingLevel?: AgentConfig['thinkingLevel'] }
  make?: ComposerMake
  newTopic?: boolean
  requestId?: string
  retryOf?: string
  scope?: string
  pin?: RetryTarget
}

function newRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

function retryMatches(rows: UiMessage[], pin: RetryTarget): boolean {
  const user = rows.slice().reverse().find(m => m.role === 'user' && !isContinuationRow(m.content))
  return rows.at(-1)?.id === pin.tailId && user?.id === pin.userId && user.content === pin.text &&
    (user.attachments?.length ?? 0) === pin.attachments.length && pin.attachments.every((a, i) => {
      const other = user.attachments?.[i]
      return other?.name === a.name && other.mimeType === a.mimeType && other.size === a.size && other.data === a.data
    })
}

const VOICE_MESSAGE_PLUGIN_ID = 'voice-message' // 语音消息插件 id(与 plugins/voice-message 一致)
/** 按账号区分的未读键:第一次用时(建 store 那一刻,host 已就位)取一次就定住 —— 与原先模块加载时取一次同一时机。 */
let unreadKey: string | undefined
const UNREAD_KEY = (): string => (unreadKey ??= host.contentStorageKey('forsion_tangu_unread_sessions'))
function loadUnread(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(UNREAD_KEY()) || '[]')) } catch { return new Set() }
}
function saveUnread(s: Set<string>): void {
  try { localStorage.setItem(UNREAD_KEY(), JSON.stringify([...s])) } catch { /* ignore */ }
}

/** sketch 工具事件 → 卡片载荷。只认**有结果**且非错的调用:引擎尺寸闸拒掉的不画;
 *  result 闸兼防重载分歧——recordToUi 对历史事件一律 done:true,run 中止在 tool_result 前的调用
 *  只有它能挡住(直播路径没画过的卡,重载也不该补画)。参数残缺=当没有。 */
/** HTML 卡的工具名:10-20 改名为 intelligent_ui_html;旧会话、比本机旧的引擎(远程执行节点)发来的还叫 sketch。 */
export const isHtmlCardTool = (name: string): boolean => name === 'intelligent_ui_html' || name === 'sketch'

export function sketchFromToolEvent(ev: ToolEvent): SketchItem | undefined {
  if (!isHtmlCardTool(ev.name) || !ev.done || ev.isError || /^Error[:\s]/i.test(ev.result ?? '') || ev.result === undefined || !ev.arguments) return undefined
  try {
    const a = JSON.parse(ev.arguments)
    const html = typeof a.html === 'string' ? a.html.trim() : ''
    // Only a committed edit may reserve a slot without inline HTML. ChatSketch reads its saved revision.
    if (!html && !(Array.isArray(a.edits) && savedChatWidget(ev))) return undefined
    return { callId: ev.id, html, title: typeof a.title === 'string' && a.title ? a.title : undefined }
  } catch { return undefined }
}

/** 落库的工具结果上的结构化来源(搜索来源编号):只认 web_search / web_fetch,老消息没有。 */
const sourcesOfResult = (name: string | undefined, res: any): { sources: WebSource[] } | undefined => {
  const sources = sourcesFromMetadata(name, res?.metadata)
  return sources ? { sources } : undefined
}

/** todo_write 的参数 → 清单,和引擎 todo.ts 同一套归一(状态不认识当 pending、空内容丢掉、截断),
 *  这样重开看到的和在线时 todo 事件推的是同一份。参数解析不了 / todos 不是数组 → undefined(当没写过,不当清空)。 */
export function todosFromArgs(raw: string): TodoItem[] | undefined {
  try {
    const list = JSON.parse(raw)?.todos
    if (!Array.isArray(list)) return undefined
    const STATUS = ['pending', 'in_progress', 'completed']
    return list.slice(0, 50).map((t: any) => ({
      content: String(t?.content ?? '').slice(0, 500),
      status: (STATUS.includes(t?.status) ? t.status : 'pending') as TodoItem['status'],
    })).filter((t: TodoItem) => t.content)
  } catch { return undefined }
}

/** 历史行 → UI 消息(tool_calls/tool_results 配对成 toolEvents)。 */
export function recordToUi(r: any, resolveGroup?: (name: string, slug?: string) => { slug?: string; name?: string; color: string }, resolveSlug?: (slug: string) => string | undefined): UiMessage {
  const role = r.role === 'model' || r.role === 'assistant' ? 'assistant' : 'user'
  let content = r.content || ''
  const teamSummary = role === 'assistant' && content.startsWith('**📋 Historian**\n\n')
  if (teamSummary) content = content.slice('**📋 Historian**\n\n'.length)
  let agentId: string | undefined
  let agentName: string | undefined
  let teamDone = false
  let agentColor: string | undefined
  if (role === 'assistant' && resolveGroup) {
    const speech = readGroupSpeech(content)
    if (speech) {
      agentName = speech.name
      content = speech.text
      teamDone = speech.done
      const g = resolveGroup(agentName, r.agent_slug)
      agentId = g.slug
      agentName = g.name || agentName
      agentColor = g.color
    }
  }
  // 非群聊:用消息自身存的 agent_slug 还原展示身份(头像/昵称),否则重载只能回退到「会话默认 agent」。
  // 旧消息无此列(NULL)→ 不盖,仍走会话回退。不设 agentColor:单聊保持默认配色,不染群聊那种彩色名。
  if (role === 'assistant' && !agentId && r.agent_slug) {
    agentId = r.agent_slug
    agentName = resolveSlug?.(r.agent_slug) || agentName
  }
  const msg: UiMessage = {
    id: r.id, role, content, reasoning: r.reasoning || undefined,
    attachments: r.attachments || undefined,
    ...(r.delivery?.v === 1 && r.delivery.finalMessageId === r.id && { delivery: r.delivery }),
    displayFiles: Array.isArray(r.display_files) && r.display_files.length ? r.display_files : undefined,
    status: 'done', timestamp: Number(r.timestamp) || 0,
    ...(r.history_order != null ? { historyOrder: r.history_order } : {}),
    agentId, agentName, agentColor,
    ...(teamDone ? { teamDone: true } : {}),
    ...(teamSummary ? { teamSummary: true } : {}),
    // Muse 自己开口发进私聊的(引擎 museDm.ts:proactive / proactive:todo / proactive:approval):消息头上画「主动发来 · 时间」。
    ...(role === 'assistant' && typeof r.origin === 'string' && r.origin.startsWith('proactive') ? { origin: r.origin } : {}),
    ...(role === 'assistant' && r.origin === 'fallback:quota' && r.model_id ? { fallback: { to: String(r.model_id), reason: 'quota' } } : {}),
    ...(role === 'assistant' && r.origin === 'refused' ? { refused: true } : {}),
  }
  if (role === 'assistant' && Array.isArray(r.tool_calls) && r.tool_calls.length) {
    const results = new Map<string, any>((Array.isArray(r.tool_results) ? r.tool_results : []).map((t: any) => [t.tool_call_id, t]))
    msg.toolEvents = r.tool_calls.map((c: any) => {
      const res = results.get(c.id)
      const rawOffset = c.ui_content_offset
      // 引擎边跑边落库的占位(断在半截:没开始 / 结果未知,见 inflightTool.ts):不当成功(result 留空)也不当报错,挂 inflight 画成灰色一步
      const inflight = inflightFromResult(res)
      return {
        id: c.id, name: c.function?.name || c.name || 'tool', arguments: c.function?.arguments,
        result: res && !inflight ? String(res.content ?? '') : undefined, isError: (!inflight && res?.isError) || false,
        ...(inflight ? { inflight } : {}),
        ...(Array.isArray(res?.masked) && res.masked.length ? { masked: res.masked } : {}),
        ...(sourcesOfResult(c.function?.name || c.name, res) ?? {}),
        ...tableResultMeta(c.function?.name || c.name, res?.metadata),
        startedAt: res?.startedAt, elapsedMs: res?.elapsedMs, outputChars: res?.outputChars,
        parallelGroup: res?.parallelGroup, artifactPath: res?.artifactPath, done: true,
        ...(res?.parked === true ? { parked: true } : {}),
        contentOffset: typeof rawOffset === 'number' && Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : undefined,
      }
    })
    // 新消息把工具发生时的正文偏移存在 tool_call 上,所以重载后仍能恢复
    // 「正文 -> Sketch/工具 -> 正文」；旧消息没有锚点,继续走末尾回退,不猜位置。
    msg.segments = segmentsFromHistory(content, msg.toolEvents)
  }
  // 计划卡重载后不该消失:plan 事件不落库,但计划全文原样在 exit_plan_mode 的 tool_call 参数里。
  // sketch 卡同理 back-fill:HTML 原样在 sketch 调用参数里,零新列零迁移。
  if (msg.toolEvents) {
    for (const ev of msg.toolEvents) {
      const sk = sketchFromToolEvent(ev)
      if (sk) { (msg.sketches ||= []).push(sk); continue }
      // 任务清单同理:todo 事件不落库,整单原样在 todo_write 的参数里 —— 取这条回答里最后一次成功的写入(空清单也算,= 清空)
      if (ev.name === 'todo_write' && ev.arguments && !ev.isError && ev.result !== undefined) { // 断在半截的占位 result 为空:不算写成
        const todos = todosFromArgs(ev.arguments)
        if (todos) msg.todos = todos
        continue
      }
      if (ev.name !== 'exit_plan_mode' || !ev.arguments) continue
      try {
        const p = String(JSON.parse(ev.arguments).plan ?? '').trim()
        if (p) msg.planProposal = p
      } catch { /* 参数残缺:当没有 */ }
    }
  }
  if (r.is_error) msg.status = 'error'
  return msg
}

/**
 * 接上一条**还在跑**的 run 时,它的回答行若已在历史里(引擎边跑边落库:做到一半的正文 + 占位工具结果,recordToUi 记成 done),
 * 清成空的在跑气泡再订阅:订阅从 seq 0 回放,正文 / 思考 / 工具调用由回放原样重建 —— 不清就会把落库的那半截再拼一遍,
 * 占位也会把在跑的那一步画成「被打断」。计划卡、草图卡、审批等不在回放里重建的字段留着(草图按 callId 去重)。
 */
export function replayRow(m: UiMessage): UiMessage {
  return { ...m, content: '', segments: undefined, toolEvents: undefined, reasoning: undefined, status: 'streaming' }
}

/**
 * 重开对话时补回失败的那几轮(引擎 services/failedRuns.ts 随消息一起带来)。失败而没有正文的一轮不落回答行,
 * 原因只在 run 上:有半截回答落了库的,在那一行上补失败状态与原因;没有的,按在线时那个气泡的 id 补一行(排在用户那一句后面)。
 * 原因是 run 上记的原串,与在线 error 事件同一串,渲染层照旧翻译。已是失败 / 停止状态的不动。
 */
/**
 * Reopened chats: the cards each user message carried (#1097), from the messages endpoint (services/uiStateSeen.ts). Merged by
 * id: rows without a record keep what they have (a receipt shown while sending, an engine that could not look it up);
 * absent receipts (an older engine) change nothing. Unchanged rows keep their identity.
 */
export function withUICarry(ui: UiMessage[], receipts: UIStateSeenRecord[] | undefined): UiMessage[] {
  if (!receipts?.length) return ui
  const byId = new Map(receipts.map(r => [r.user_message_id, r.cards]))
  return ui.map(m => {
    const cards = m.role === 'user' ? byId.get(m.id) : undefined
    if (!cards?.length || JSON.stringify(m.uiCarry?.cards) === JSON.stringify(cards)) return m
    return { ...m, uiCarry: { ...m.uiCarry, cards } }
  })
}
/** 重开对话时把每条消息发出时的参数行设置接回去(引擎 services/messageMakes.ts);没有记录的行不动。 */
export function withMakes(ui: UiMessage[], makes: MessageMakeRecord[] | undefined): UiMessage[] {
  if (!makes?.length) return ui
  const byId = new Map(makes.map(r => [r.user_message_id, r.make]))
  return ui.map(m => (m.role === 'user' && !m.make && byId.has(m.id) ? { ...m, make: byId.get(m.id) } : m))
}
const receiptsChange = (rows: UiMessage[], receipts: UIStateSeenRecord[] | undefined): boolean =>
  !!receipts?.some(r => { const m = rows.find(x => x.id === r.user_message_id); return !!m && JSON.stringify(m.uiCarry?.cards) !== JSON.stringify(r.cards) })

export function withFailedRuns(ui: UiMessage[], failed: FailedRunRecord[], stamp: { agentId?: string; agentName?: string } = {}): UiMessage[] {
  if (!failed.length) return ui
  const out = [...ui]
  for (const f of failed) {
    if (!f?.assistant_message_id) continue
    // 不是用户按停的中断(interrupted:<原因>)不是失败:引擎会在后面补一行说明原因 / 自动接着做,这里不画红色失败行
    if (isInterruptedRunError(f.error)) continue
    const retrySource: RetrySource = { failedRunId: f.failedRunId }
    const error = f.error || 'error'
    const i = out.findIndex((m) => m.id === f.assistant_message_id)
    if (i >= 0) {
      if (out[i].role === 'assistant' && out[i].status !== 'error' && out[i].status !== 'stopped') out[i] = { ...out[i], ...retrySource, status: 'error', error }
      continue
    }
    out.push({ ...retrySource, id: f.assistant_message_id, role: 'assistant', content: '', status: 'error', error, timestamp: Number(f.timestamp) || Date.now(), ...stamp })
  }
  return out
}

/**
 * 历史里紧跟在某条回答行后面的带原因中断说明(引擎在被非用户原因打断、没自动续的那一轮后面补的 `<turn_interrupted>` + reason)
 * → 原因;中间只跳过系统行,碰到别的行就算没有。用户按停留下的老式说明不带原因,不算。
 */
export function interruptedNoticeAfter(rows: ReadonlyArray<{ id?: unknown; role?: unknown; content?: unknown }>, assistantId: string): InterruptReason | undefined {
  const i = rows.findIndex((r) => r.id === assistantId)
  if (i < 0) return undefined
  let j = i + 1
  while (j < rows.length && rows[j].role === 'system') j++
  const next = rows[j]
  if (!next || next.role !== 'user' || typeof next.content !== 'string') return undefined
  return parseInterruptedNotice(next.content) ?? undefined
}

/**
 * 重开对话 / 轮询合并时,把「被打断」挂回那一轮的回答行(评审 #7)。回答行落库时不带状态,recordToUi 一律记成 done ——
 * 关着自动续跑时冷开对话,右栏 / 摘要就会和正文的 ⏸ 一起说「已完成」。紧挨在带原因中断说明前面的那条回答行
 * (中间只跳过系统行;碰到用户行就停 —— 那一轮还没有回答)改成和在线时一样的安静停住(stopped + interrupted:<原因>)。
 * 只改 done 的(在跑 / 失败 / 停止的不动);没改的行原样返回同一个对象 —— pollSession 按对象相等短路,不能每轮都换新。
 */
export function withInterruptedTurns(list: UiMessage[]): UiMessage[] {
  let out: UiMessage[] | null = null
  for (let i = 0; i < list.length; i++) {
    if (list[i].role !== 'user') continue
    const reason = parseInterruptedNotice(list[i].content)
    if (!reason) continue
    let j = i - 1
    while (j >= 0 && list[j].role === 'system') j--
    const a = j >= 0 ? list[j] : undefined
    if (!a || a.role !== 'assistant' || a.status !== 'done') continue
    out ??= [...list]
    out[j] = { ...a, status: 'stopped', error: interruptedRunError(reason) }
  }
  return out ?? list
}

type GroupRef = { current: string; groupSeen?: boolean; group?: boolean; groupEnded?: boolean; reuseNext?: boolean }
/** 团队成员的工作状态一行(见 teamWorkBySession)。 */
/**
 * 对话里那行黄字的状态(引擎 status 事件):
 *  - phase 'retry':llm_retry,「第 N/M 次重试,Xs 后」;overload = 服务过载,文案换「服务繁忙」
 *  - phase 'wait_network':llm_wait_network,断网等网中(不倒计时);llm_network_back / 下一次 llm_call 撤掉
 * 缺 phase 的老数据按 'retry' 画。
 */
export interface LlmRetryState {
  attempt: number
  max: number
  waitMs: number
  error?: string
  phase?: 'retry' | 'wait_network' | 'queue'
  overload?: boolean
  /** 开始等网的时刻(wait_network) */
  since?: number
  /** queue:rate_limit = 同一通道撞了限流、整体暂停;busy = 同一通道同时在飞的请求到了上限(引擎 llm/channelGate.ts) */
  reason?: 'rate_limit' | 'busy'
  /** queue:同时在飞的上限 */
  limit?: number
}

export interface TeamWorkMember {
  slug: string
  name: string
  /** 成员的工作会话(kind=teamwork)与当前子 run;Team Desk 展开态按 runId 订阅它的流。 */
  sessionId?: string
  runId?: string
  /** 本次激活在团队会话里的发言 id(占位气泡)。 */
  messageId?: string
  status: 'idle' | 'working' | 'waiting' | 'done' | 'failed'
  task?: string
  activity?: string
  since: number
}
export { splitDoneMark }
/** 团队成员转发的审批 / 询问按它本次激活的占位气泡落;没带 messageId(普通 run / 老引擎)落当前发言人气泡。 */
const targetOfFor = (get: () => AppState, sessionId: string, current: () => string) => (pl: any): string => {
  const mid = typeof pl?.messageId === 'string' ? pl.messageId : ''
  if (mid && (get().messagesBySession[sessionId] || []).some((m) => m.id === mid)) return mid
  return current()
}
function groupColor(slug: string): string {
  if (slug === '__host__') return '#b8860b'
  let h = 0
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0
  return `hsl(${h % 360} 62% 45%)`
}
/** 重载历史时还原发言人。前缀里的名字是发言当时的显示名,切语言 / 改名后对不上,所以先认记录自带的 agent_slug;
 *  老记录没有这一列才按前缀找,任一名字或 slug 都算。主持人的记录 agent_slug 是会话 agent,要先判。 */
export function groupSpeakerResolver(agentDefs: NormalAgentDef[], hostName: string) {
  return (name: string, slug?: string): { slug?: string; name?: string; color: string } => {
    if (name === '主持人' || name === 'Host' || name === hostName) return { slug: '__host__', color: groupColor('__host__') }
    const a = agentDefs.find((x) => x.slug === slug) || agentDefs.find((x) => x.slug === name || agentNames(x).includes(name))
    if (a) return { slug: a.slug, name: agentName(a), color: groupColor(a.slug) }
    return { slug, color: groupColor(slug || name) } // 临时 agent / 名字未在册:仍给稳定派生色(头像靠 ChatView 按名兜底)
  }
}
function appendSubText(s: SubChat, delta: string): SubChat {
  const segs = s.segs.slice()
  const last = segs[segs.length - 1]
  if (last && last.t === 'text') segs[segs.length - 1] = { ...last, text: last.text + delta }
  else segs.push({ t: 'text', text: delta })
  return { ...s, segs }
}

// 助手消息顺序段(直播归约):文字并入尾部 text 段;连续工具并入尾部 tools 段——保留文字↔工具发生顺序。
export function pushTextSeg(segs: MsgSeg[] | undefined, delta: string): MsgSeg[] {
  if (!delta) return segs || []
  const next = (segs || []).slice()
  const last = next[next.length - 1]
  if (last && last.t === 'text') next[next.length - 1] = { t: 'text', text: last.text + delta }
  else next.push({ t: 'text', text: delta })
  return next
}
export function pushToolSeg(segs: MsgSeg[] | undefined, id: string): MsgSeg[] {
  // 一个调用只登记一次位置:子会话的 tool_stream 每个参数增量和收尾的 tool 都会再报同一 id(否则一段里出 [c1,c1,c1])
  if (segs?.some((s) => s.t === 'tools' && s.ids.includes(id))) return segs
  const next = (segs || []).slice()
  const last = next[next.length - 1]
  if (last && last.t === 'tools') next[next.length - 1] = { t: 'tools', ids: [...last.ids, id] }
  else next.push({ t: 'tools', ids: [id] })
  return next
}

/**
 * 用持久化工具锚点重建消息顺序。所有调用都必须有合法、单调的偏移；否则整条回退旧渲染，
 * 避免把混合版本消息的工具或 Sketch 猜到错误段落里。
 */
export function segmentsFromHistory(content: string, events: Pick<ToolEvent, 'id' | 'contentOffset'>[] | undefined): MsgSeg[] | undefined {
  if (!events?.length || events.some((ev) => !Number.isInteger(ev.contentOffset))) return undefined
  let cursor = 0
  let segs: MsgSeg[] = []
  for (const ev of events) {
    const at = ev.contentOffset as number
    if (at < cursor || at < 0 || at > content.length) return undefined
    segs = pushTextSeg(segs, content.slice(cursor, at))
    segs = pushToolSeg(segs, ev.id)
    cursor = at
  }
  segs = pushTextSeg(segs, content.slice(cursor))
  return segs
}

function terminalSegments(content: string, events: ToolEvent[] | undefined, toolOffsets: unknown): MsgSeg[] | undefined {
  if (!Array.isArray(toolOffsets)) return undefined
  const at = new Map<unknown, unknown>(toolOffsets.map((o: any) => [o?.id, o?.offset]))
  // 只排落库的调用:流出了参数却没执行的调用(末轮被丢弃),重载后同样没有卡片。
  const anchored = (events || []).filter((ev) => at.has(ev.id)).map((ev) => ({ ...ev, contentOffset: at.get(ev.id) as number }))
  return anchored.length ? segmentsFromHistory(content, anchored) : pushTextSeg([], content)
}

/**
 * done 时用终稿和 toolOffsets 重排顺序段,与重开会话一致。旧引擎无锚点或锚点无效时保留直播段。
 * 去空白后正文与工具序列没出入时也保留直播段,避免重渲染。
 */
export function settleSegments(content: string, live: MsgSeg[] | undefined, events: ToolEvent[] | undefined, toolOffsets: unknown): MsgSeg[] | undefined {
  const next = terminalSegments(content, events, toolOffsets)
  // 工具 id 前缀空格作分隔:正文已去掉全部空白,不会与之混淆;连续/被空白段隔开的工具块签名相同。
  const sig = (segs: MsgSeg[] | undefined) => (segs || []).map((s) => (s.t === 'text' ? s.text.replace(/\s+/g, '') : s.ids.map((id) => ` ${id}`).join(''))).join('')
  return next && sig(next) !== sig(live) ? next : undefined
}

function settleErrorText(m: Pick<UiMessage, 'content' | 'segments' | 'toolEvents'>, terminal: { content?: unknown; toolOffsets?: unknown }): Pick<UiMessage, 'content' | 'segments'> {
  const { content: finalText, toolOffsets } = terminal
  if (typeof finalText !== 'string' || (!finalText && !Array.isArray(toolOffsets))) {
    return { content: m.content, segments: m.segments }
  }
  const content = capContent(finalText)
  const settled = terminalSegments(content, m.toolEvents, toolOffsets)
  if (settled) return { content, segments: settled }
  const live = m.segments || []
  if (live.map(s => s.t === 'text' ? s.text : '').join('') === content) return { content, segments: m.segments }
  // Older terminal events do not carry persisted offsets. Keep the tool anchors already shown.
  let offset = 0
  const anchors: Pick<ToolEvent, 'id' | 'contentOffset'>[] = []
  for (const seg of live) {
    if (seg.t === 'text') offset += seg.text.length
    else for (const id of seg.ids) anchors.push({ id, contentOffset: Math.min(offset, content.length) })
  }
  return { content, segments: segmentsFromHistory(content, anchors) ?? pushTextSeg(undefined, content) }
}

// 非响应式跨事件状态(App.tsx 的 useRef Map/Set)。
/** 助手身份盖章:外部引擎→引擎名(无 agentId,不冒用 Tangu agent 头像);否则非群聊用会话 agent(或默认 agent)slug+名;空=基础 Tangu。送出/恢复/续聊共用,保证恢复的 run 不退回「TANGU」。 */
function agentStamp(s: Pick<AppState, 'engines' | 'agentDefs' | 'defaultAgentSlug'>, config?: AgentConfig): { agentId?: string; agentName?: string } {
  if (config?.engineId) {
    const eng = s.engines.find((e) => e.id === config.engineId)
    return { agentName: eng?.name || config.engineId }
  }
  const slug = sessionAgentSlug(config, s.defaultAgentSlug)
  if (!config?.groupChat && slug) {
    const a = s.agentDefs.find((x) => x.slug === slug)
    if (a) return { agentId: a.slug, agentName: agentName(a) }
  }
  return {}
}

const runAborts = new Map<string, AbortController>()
const subscribedRuns = new Set<string>()
/** 「换之前先问我」卡上点了「改用 X」:regenerate 过了门槛才记,紧接着那一次 send 带上 quota_fallback(引擎这一轮直接用后备)。
 *  只认几秒内的:重发半路失败没走到 send,也不会漏到之后哪条消息上。 */
const quotaFallbackNext = new Map<string, number>()
// Only a pending abort defers terminal events and recovery. A failed abort releases both.
// User Stop pauses this session's queue until manual input. Its version outlives resume
// so a late steer conflict cannot start a new run. A pending start owns its receipt.
interface RunControl {
  starting?: PendingStart
  detached?: boolean
  stopVersion?: number
  paused?: boolean
  unconfirmed?: boolean
}

interface PendingStart {
  scope: string
  receipt: ReturnType<typeof startRun>
  discovered?: (runId: string) => void
  stoppedId?: string
}

function controlPatch(s: AppState, sid: string, patch: Partial<RunControl>) {
  return { runControlBySession: { ...s.runControlBySession, [sid]: { ...s.runControlBySession[sid], ...patch } } }
}

const stoppedRuns = new Set<string>()
const stopRequests = new Map<string, Promise<boolean>>()
const stopTerminals = new Map<string, { assistantId: string; event: AgentRunEvent }>()
// 计划批准时选了「自动开始执行」的 **run**:该 run done 时消费、自动发起执行消息(engine plan_approved 带 auto)。
// ⚠️ 按 runId 记而非 sessionId(Codex 评审 #4):按会话记的话,用户 stop 掉计划 run 后标记泄漏,
// 该会话下一个无关 run 的 done 会莫名自动「开始执行」。所有终结路径统一在 endRun 清理。
const planAutoStart = new Set<string>()
/**
 * G2 · 界面动作的**发起窗口**登记表:只有起这条 run 的这个渲染实例才执行 `ui_cmd`(及转交 `client_cmd`)。
 *
 * ⚠️ 少了这道闸会出两种错,而且都不报错、只是行为诡异:
 *  ① **重放** —— run 事件是「回放 + 实时」,客户端永远从 seq 0 订阅(agentRunService 的
 *     subscribeRunEvents),而 loadHistory / pollSession 会对在飞 run 重新订阅。run 还没结束时
 *     用户刷新一下或切走再切回来,历史里那条 ui_cmd 会被**再执行一遍**,把用户手动改回去的值
 *     又压掉。
 *  ② **扇出** —— subscribedRuns 是模块级的,只在**单个 JS realm 内**去重;每个 BrowserWindow /
 *     浏览器标签页 / 手机各持一份,同一条 run 会被 N 个窗口各执行一次。
 * deskCapture 不需要这道闸是因为它的效果朝**引擎**去(截图 POST 回去),引擎侧先到先得、其余
 * 410;而界面动作是终局的、朝渲染端去,引擎那边没有可仲裁的位置。
 *
 * ⚠️ 已知降级(接受):渲染端 reload 会连着模块级 Map 一起没,该 run 后续的界面动作在所有窗口
 *    都不会执行 → 引擎 8s 超时,超时文案已写明「回到那个窗口 / 让用户自己去设置里改」。
 * 所有终结路径统一在 endRun 清理(同 planAutoStart)。
 */
// 值 = 发起 / 转向时用的来路:手机指令要回到那台引擎领取,而焦点与会话绑定可能在指令到达前就变了。
const uiActionOwnedRuns = new Map<string, EngineTarget['via']>()
// HTML 卡渲染回执(#1089)的出口:只有本窗口发起的 run 的卡会被 markLiveSketch(同 G2 归属),回执打到会话所在的引擎。
// 热更新的界面包跑在旧宿主上时这几个导出是 undefined(旧宿主也不报回执能力,引擎不会等):先判再调。
if (typeof setSketchReceiptSink === 'function') setSketchReceiptSink((run, callId, body) => { void sendRenderReceipt(targetForSession(run.sessionId), run.runId, callId, body) })
/**
 * G3 · 已处理过的 ackId。**G2 的按 run 归属挡不住这一格**:
 * 云端 worker 上报事件是**至少一次**语义 —— `httpStateStore` 的注释写得很直白:server 已提交但
 * 响应丢失时会重发,而事件表 append-only 无幂等键,重复那条会拿到**新的 seq**。所以按 seq 去重
 * 也没用,只有按 ackId 去重才准(Codex 评审 2026-09-04 P1-1)。
 * 桌面直连基本碰不到,这是一个只在 web/安卓上炸的故障 —— 本机跑一万次都正常。
 * 不随 run 清理:ackId 全局唯一且带随机段,留着比误清一次重放便宜得多;上限兜底防无限增长。
 */
const uiActionDoneAcks = new Set<string>()
const MAX_DONE_ACKS = 2000
// 收尾或额度拦截后刷新消息末尾的额度提示。旧读在途时，结束后补一次额度拦截触发的新读取。
let quotaCheckBusy = false
let quotaErrorRefreshPending = false
function refreshRunQuota(blocked = false): void {
  if (typeof window === 'undefined' || !window.tangu?.accountQuota) return
  if (quotaCheckBusy) {
    if (blocked) quotaErrorRefreshPending = true
    return
  }
  quotaCheckBusy = true
  const generation = host.authGen()
  const pointsToken = pointsReadToken()
  void window.tangu.accountQuota().then((r) => {
    if (generation !== host.authGen()) return
    // 发出之后「用积分继续」被写过:这份是旧读取,开关以已确认的值为准(别把开着的显示回关)
    const j = reconcilePointsRead(r?.status === 200 ? r.json : null, pointsToken)
    if (!j) return
    // Chat View 的内联额度提示与 run 收尾共用这份刚拉到的真值，避免结束瞬间再打一遍额度请求。
    publishAccountQuota(j, pointsToken)
  }).catch(() => {}).finally(() => {
    if (generation !== host.authGen()) return
    quotaCheckBusy = false
    if (quotaErrorRefreshPending) {
      quotaErrorRefreshPending = false
      refreshRunQuota(true)
    }
  })
}
// 卡死兜底:SSE 偶尔丢「终止帧」(后端 run 挂死/被 orphan janitor 标失败但事件没进流)→ 助手消息永远停在
// streaming。看门狗周期性查:该 run 已不在后端活跃集 → 重载消息收尾(有内容标 done,无则 error),解除卡死。
const runWatchdogs = new Map<string, ReturnType<typeof setInterval>>()
type HistoryReply = Awaited<ReturnType<typeof api.listHistory>>
export interface TranscriptPage { messages: UiMessage[]; page?: api.ChatPage }
const tailPages = new Map<string, api.ChatPage>()
const expandedHistory = new Set<string>()
const historyProtocols = new Map<TargetKey, { scope: string; paged: boolean }>()
function forgetHistory(sid: string): void {
  loadedHistory.delete(sid)
  expandedHistory.delete(sid)
  tailPages.delete(sid)
  historyInflight.delete(sid)
}
const pollingHistory = new Set<string>()
const pollingRuns = new Set<string>()
const loadedHistory = new Set<string>()
/** 在途的历史加载:重复调用等同一份(建了分支马上发的,要等配置到了再发,不然拿空配置把继承来的 Agent 冲成缺省) */
const historyInflight = new Map<string, Promise<void>>()
let webHistoryValidator: { key: string; etag: string } | undefined

/** 下一个新会话的模式(**唯一**判定源;空态药丸、send() 隐式建会话、createInWorkspace 三处同源):
 *  ① 项目会话(cloud/local)恒 work —— chat 按定义不带 Project;② 用户在空态显式选过就听他的;
 *  ③ 无根会话默认 chat;④ 没选工作区:全端默认 Work(方案 D5)。
 *  ⚠️ platform 由调用方每次现算传入(currentPlatform()),别在模块级冻结。 */

/** 「不在项目中工作」无根工作区描述符(项目列表底部常驻项、选 chat 时的落点、web 端 /new 的落点)。 */
export const rootlessWs = (t: AppState['tr']): WorkspaceDescriptor =>
  ({ key: ROOTLESS_WORKSPACE_KEY, name: t('input.project.dontWork'), kind: 'rootless', path: null, system: true })

/** 引擎有真实 host FS:managed 桌面,或设备页(unitPage,引擎是对方的 managed 引擎)。 */
/** loadProjectIcon 按项目路径的请求代数(只认最后一次的结果)。 */
const projectIconLoads = new Map<string, number>()

/** 项目端点的定位:优先借该项目的任一会话(按 sessionId 绑定);一个会话都没有(会话删光后又添加回来)就按路径读用户侧记录。 */
const projectRef = (s: Pick<AppState, 'sessions' | 'archivedSessions'>, path: string): { sessionId: string } | { cwd: string } => {
  const carrier = [...s.sessions, ...s.archivedSessions].find((x) => x.project_path === path && !x.projectless)
  return carrier ? { sessionId: carrier.id } : { cwd: path }
}

const isHostCapable = (s: Pick<AppState, 'desktopMode'>): boolean =>
  // P1-K6 S2:焦点在「我的电脑」→ 引擎是那台电脑的 managed 引擎,有真实 host FS(按目标能力判,不看本端的 desktopMode)。
  // 只用于「新会话建在哪」(焦点)这一侧;已有会话的 host 能力按它自己的目标判(capsForRef(refForSession(sid)))。
  focusRef().kind === 'unit' ? capsForRef(focusRef()).hostFs
    : s.desktopMode === 'managed' || (typeof window !== 'undefined' && !!window.tangu?.unitPage && window.tangu.hostFiles !== false)

/** P1-K6 S4:项目端点按载体会话所在的目标发(项目图标 / 项目默认项是那台引擎上的记录);没有载体会话 → 焦点(新会话会建在那)。 */
const projectTarget = (ref: { sessionId: string } | { cwd: string }): EngineTarget =>
  'sessionId' in ref ? targetForSession(ref.sessionId) : focusTarget()

/**
 * 这个会话所在的引擎此刻能不能用(P1-K6 S4:会话按绑定走,不再一律等于焦点):
 * - 会话就在焦点上 → 焦点的连接态(connState,S2 语义原样:焦点那台没连上就等它);
 * - 本端会话而焦点在别的电脑 → 可用(本端 = 云端,失败照常 toast;焦点那台连不上不该锁住本端会话);
 * - 绑在另一台(非焦点)电脑 → 看它的健康格:未知 / ready = 先试,离线 / 终局 = 不可用(轮询暂停、历史不拉)。
 */
export function sessionReachable(s: Pick<AppState, 'connState'>, sessionId: string): boolean {
  const ref = refForSession(sessionId)
  if (sameRef(ref, focusRef())) return s.connState === 'ok'
  if (ref.kind === 'home') return true
  const st = healthOf(targetKeyOf(ref)).state
  return st === 'ready' || st === 'unknown'
}

/** 输入框能不能发(P1-K6 S4):空白新对话 = 建在焦点上 → 焦点的连接态;已有会话 → 它自己的目标。
 *  非焦点的那台只在终局态(设备被移除 / 身份 / 凭据 / 拒绝)锁输入框 —— 离线类照 S2 焦点 run 中断线时的口径不锁(发出去会给人话)。 */
export function composerReady(s: Pick<AppState, 'connState'>, sessionId: string | null | undefined): boolean {
  if (!sessionId) return s.connState === 'ok'
  const ref = refForSession(sessionId)
  if (sameRef(ref, focusRef())) return s.connState === 'ok'
  if (ref.kind === 'home') return true
  return !isTerminal(healthOf(targetKeyOf(ref)))
}
/** unit 会话的轮询间隔(home 仍是 bootstrap 的 4s):经 hub 的每条请求都吃全局限流。按目标记上次轮询的时刻(S4:会话可能在不同的电脑上)。 */
const UNIT_POLL_MS = 12_000
const AUTO_TITLE_RETRY_MS = 25_000 // two more tries span 50 s of the relay's one-minute window

/** 新对话在「没有显式 Project 选择」时的真实落点。
 *
 * 发送链、/new 与 Homepage 的 Project pill 必须共用这一处：否则 Homepage 会显示一个项目，
 * `send()` 却按 sessionMode/端能力把会话写进另一个项目（09-08 实报「聊完找不到」）。
 * 显式项目永远原样保留；Chat 的隐式落点是「不在项目中工作」；Work 再按 host 能力落
 * 本地默认工作区或默认云 Project。 */
type NewSessionDirsSource = Pick<AppState, 'defaultWsDir' | 'homeDir'> & { focusDirs?: AppState['focusDirs'] }
/** 新会话落点用的家目录 / 默认工作区:桌面把运行位置放在别的电脑上时是那台的(focusDirs),否则就是 homeDir / defaultWsDir
 *  (手机 / 网页版换焦点时已把那台的换进这两个字段)。 */
export function newSessionDirs(s: NewSessionDirsSource): { homeDir: string | undefined; defaultWsDir: string } {
  return s.focusDirs ?? { homeDir: s.homeDir, defaultWsDir: s.defaultWsDir }
}

export function resolveNewSessionWorkspace(
  s: Pick<AppState, 'sessionMode' | 'newChatWs' | 'desktopMode' | 'tr'> & NewSessionDirsSource,
  platform: 'desktop' | 'web' | 'mobile',
): WorkspaceDescriptor {
  if (s.newChatWs) return s.newChatWs
  if (newSessionPreset(s.sessionMode, null, platform) === 'chat') return rootlessWs(s.tr)
  // 在 Amadeus 里呼出的对话:落点是笔记库。排在 chat 判定之后 —— Chat 会话照旧不带项目。
  const vault = amadeusLandingRoot(s)
  if (vault) return amadeusWs(vault, s.tr)
  if (isHostCapable(s)) {
    const dirs = newSessionDirs(s)
    const path = dirs.defaultWsDir || dirs.homeDir || null
    return {
      key: path || DEFAULT_LOCAL_WORKSPACE_KEY,
      name: s.tr('app.defaultWorkspace'),
      kind: 'local',
      path,
      system: true,
      isDefault: true,
      sessionKeys: path ? [path] : [],
    }
  }
  return {
    key: cloudProjectKey(DEFAULT_CLOUD_PROJECT),
    name: DEFAULT_CLOUD_PROJECT,
    kind: 'cloud',
    path: null,
    system: true,
    project: DEFAULT_CLOUD_PROJECT,
  }
}

/** 新对话发送那一刻会套用谁的**项目默认项**(默认 Agent / 默认团队 / 模型 …):返回项目路径,不套则 null。
 *  send() 与新对话「Agent 选择条」的状态句共用这一处(Codex 第一轮 B2-1:状态句曾只看显式选的项目,
 *  没显式选时漏掉隐式落点 = 默认工作区项目的默认团队,界面说「默认 Agent」、实际起了多人团队)。
 *  口径:chat 预设不进项目;落点须是项目工作区(isProjectWorkspace,本地且有 path);家目录引擎拒收,跳过。 */
export function newChatProjectPath(
  s: Pick<AppState, 'sessionMode' | 'newChatWs' | 'desktopMode' | 'tr'> & NewSessionDirsSource,
  platform: 'desktop' | 'web' | 'mobile',
): string | null {
  const ws = resolveNewSessionWorkspace(s, platform)
  if (newSessionPreset(s.sessionMode, ws, platform) === 'chat') return null
  return isProjectWorkspace(ws) && ws.path !== newSessionDirs(s).homeDir ? ws.path : null
}

const SESSION_MODE_KEY = 'forsion_tangu_session_mode'
function loadSessionMode(): SessionMode | null {
  try { const v = localStorage.getItem(SESSION_MODE_KEY); return v === 'chat' || v === 'work' ? v : null } catch { return null }
}
function saveSessionMode(m: SessionMode): void {
  try { localStorage.setItem(SESSION_MODE_KEY, m) } catch { /* 无 storage(隐私窗口等)就只活在内存里 */ }
}

/** 新会话模式的唯一判定源。矩阵:项目工作区 ⇒ work(显式选 chat 也压不过,chat 按定义不带 Project);
 *  无根工作区 ⇒ chat(用户 09-07 拍板:「不在项目中工作」这一个无根项目**就是** Chat 的项目,Work 模式里它的 + 建的也是 chat);
 *  没选工作区 ⇒ 侧栏模式(用户手选),再无 ⇒ 全端默认 Work。 */
export function newSessionPreset(
  choice: SessionMode | null,
  ws: WorkspaceDescriptor | null | undefined,
  platform: 'desktop' | 'web' | 'mobile',
): 'chat' | undefined {
  if (ws && ws.kind !== 'rootless') return undefined
  if (ws?.kind === 'rootless') return 'chat'
  return effectiveSessionMode(choice, platform) === 'chat' ? 'chat' : undefined
}


const activeAmadeusRoot = (): string | null => usePageStore.getState().vaultRoot || null
/** 笔记库的工作区描述符:项目列表里的常驻项,也是在 Amadeus 里呼出的新对话的隐式落点(两处同一份,键 = 库根)。 */
const amadeusWs = (root: string, t: AppState['tr']): WorkspaceDescriptor => ({
  key: root, name: t('app.amadeusWorkspace', { name: root.split(/[\\/]/).filter(Boolean).pop() || 'Vault' }), kind: 'local', path: root, system: true,
})
/** 在 Amadeus Space 里呼出的新对话(右栏对话面板)没显式选项目时落在哪座库;别的 Space → null(仍是默认工作区)。
 *  用户 2026-10-13 定:在 Amadeus 里呼出的 Tangu,工作目录应是 Amadeus 工作区。焦点在「我的电脑」上不算(那台没有这座库);
 *  没有 host FS 的端不算;库根就是默认工作区时也不算(本来就落在那儿,别换一个名字)。
 *  空态的项目药丸 / cwd(ChatView)与建会话(resolveNewSessionWorkspace)同读这一处。 */
export function amadeusLandingRoot(s: Pick<AppState, 'desktopMode' | 'defaultWsDir' | 'homeDir'> = store.get()): string | null {
  if (host.activeSpaceId() !== 'amadeus' || focusRef().kind !== 'home' || !isHostCapable(s)) return null
  const root = activeAmadeusRoot()
  return root && root !== (s.defaultWsDir || s.homeDir) ? root : null
}

/** P1-K7a(K7 §3.6 / S6):建在「我的电脑」上的会话,手机本地的这些键一律不带 —— 手机的 Amadeus 根(extraRoots)、云端项目名、
 *  外部引擎、验证命令、轨道身份。引擎侧(C7 / C8)也会剥 / 拒,这里不依赖它;cwd 只可能是在那台上选的项目(调用方给的 path)。 */
const REMOTE_DROP_INIT_KEYS = ['extraRoots', 'workspaceProject', 'engineId', 'engineModelId', 'verifyCommand', 'soloAgentSlug', 'teamSlug'] as const
export function remoteSafeInit(c: AgentConfig): AgentConfig {
  const out = { ...c } as Record<string, unknown>
  for (const k of REMOTE_DROP_INIT_KEYS) delete out[k]
  return out as AgentConfig
}
/** 记住「上次用的」审批档/思考档:**新会话据此起步**。先落内存(web/mobile 无 window.tangu,
 *  至少本次会期内粘住),再异步写盘(桌面跨重启)。 */
function rememberDefaults(patch: Partial<StoredDesktopConfig>): void {
  store.set((s) => ({ desktopConfig: { ...((s.desktopConfig || {}) as StoredDesktopConfig), ...patch } }))
  void window.tangu?.setConfig?.(patch).catch(() => {})
}
/** 审批档写入(按会话,把在途的一批攒在一起)。引擎审批时现读会话**存值**(压过 run 快照),没存上 = 没改。
 *  全部落定再判:药丸对齐「最后一次存上的档」(一个都没存上 = 这批之前的档),与最新点的不同就报一声。
 *  中途不回滚 —— 更早那次可能在后一次失败之后才存上,也可能比后一次晚落库。
 *  ponytail: 拿「落定顺序」近似服务端落库顺序;整对象 PUT 的真顺序(含同窗口其它 setter 晚到的 PUT 把审批档盖回去)
 *  只有服务端按键合并才管得住,另开。 */
const approvalWrites = new Map<string, { issued: number; pending: number; mode: AgentConfig['approvalMode']; stored: AgentConfig['approvalMode']; err: Error | null }>()
/** 会话配置落库一律按键合并:只发这次改的键(api.patchSessionConfig);老引擎没有 PATCH → 回落整对象 PUT(本地最新整对象)。 */
/** 「进造物」挪会话与发送互斥:挪的一方(作品卡从点下到挪完,含复制那几秒)与发送的一方(从进入 send 到 run 起来 / 失败,
 *  中间可能在传附件)谁先占住谁先做,另一方不动手 —— 否则这一轮带着旧目录的配置起跑,会话却已经指到新目录。 */
const movingSessions = new Set<string>()
/** 正在重试的失败气泡 id:连点「重试」只发一次。 */
const retrying = new Set<string>()
/** continueRun 在途的会话(send 回来之前):同一轮失败只续一次。 */
const continuing = new Set<string>()
const sendingSessions = new Map<string, number>()
/** 占住这条会话来挪;它正在发送,或已有一张作品卡在挪 → false(调用方什么都别做)。 */
export const lockSessionMove = (sid: string): boolean => {
  if (movingSessions.has(sid) || sendingSessions.has(sid)) return false
  movingSessions.add(sid)
  return true
}
export const unlockSessionMove = (sid: string): void => { movingSessions.delete(sid) }
const markSending = (sid: string, delta: 1 | -1): void => {
  const n = (sendingSessions.get(sid) ?? 0) + delta
  if (n > 0) sendingSessions.set(sid, n); else sendingSessions.delete(sid)
}

function saveSessionConfig(sid: string, patch: Partial<AgentConfig>): Promise<unknown> {
  return api.patchSessionConfig(targetForSession(sid), sid, patch, () => store.get().configBySession[sid] || {})
}
/** 会话自己存的模型(列表 / 归档 / 子聊天缓存;不含全局默认 —— 那是 sendMessage 回退链的后半段,不是会话的值)。 */
function sessionModelOf(s: Pick<AppState, 'sessions' | 'archivedSessions'>, sid: string): string {
  return s.sessions.find((x) => x.id === sid)?.model_id || s.archivedSessions.find((x) => x.id === sid)?.model_id
    || useChildChat.getState().sessions[sid]?.model_id || ''
}
/** 这个会话实际跑的模型:会话自己存的,没有就按发送那条回退链落到全局默认(匿名遥测 v3 model_feedback 用)。 */
function effectiveModelOf(s: AppState, sid: string): string {
  return sessionModelOf(s, sid) || defaultModelOf(s, refForSession(sid)) || s.modelsResp?.defaultModelId || ''
}
/** run 收尾:首次运行(只算新装,见 tangu/firstRun.ts)。时长取本窗口的 run 统计(重挂的取触发它的用户消息时间起算)。 */
function noteRunEnd(s: AppState, sessionId: string, runId: string, outcome: 'done' | 'error' | 'aborted', error?: string): void {
  try {
    const rs = s.runStatsBySession[sessionId]
    noteRunEnded({ outcome, ...(error ? { error } : {}), ...(rs?.runId === runId ? { durationMs: Date.now() - rs.startedAt } : {}) })
  } catch { /* 遥测不影响收尾 */ }
}
/** 外部引擎的提示(status/engine_notice):文案 zh/en 由引擎给,按钮只能指插件给这个引擎登记的对话菜单项(见 ApprovalTray)。 */
export interface EngineNoticeUi { id: string; text: { zh?: string; en?: string }; action?: { id: string; label: { zh?: string; en?: string } } }
const noticeStr = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
function cleanEngineNotice(n: any): EngineNoticeUi | null {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(n.id)) return null
  const text = { zh: noticeStr(n.text?.zh, 160), en: noticeStr(n.text?.en, 160) }
  if (!text.zh && !text.en) return null
  const a = n.action
  const action = a && typeof a.id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(a.id) ? { id: a.id, label: { zh: noticeStr(a.label?.zh, 40), en: noticeStr(a.label?.en, 40) } } : undefined
  return { id: n.id, text, ...(action ? { action } : {}) }
}
function clearEngineNotices(set: (fn: (s: AppState) => Partial<AppState>) => void, sessionId: string): void {
  set((s) => {
    if (!s.engineNoticesBySession[sessionId]) return {}
    const { [sessionId]: _done, ...rest } = s.engineNoticesBySession
    return { engineNoticesBySession: rest }
  })
}

/** 会话模型的**本地**改写:列表 / 归档 / 子聊天缓存 + 作废 ctx 环。不落库、不动全局默认 ——
 *  setSessionModel(用户在药丸上换)与 session_config_changed(agent 在引擎侧已写库)共用,两处别各写各的。 */
function patchSessionModelLocal(sid: string, modelId: string): void {
  const child = useChildChat.getState().sessions[sid]
  if (child) useChildChat.getState().remember({ ...child, model_id: modelId })
  store.set((s) => {
    // 换模型即作废旧 context_info:窗口值/来源标注是按旧模型算的,留着会让 ctx 环分母错到下一次 run
    const { [sid]: _stale, ...ctxRest } = s.ctxInfoBySession
    return {
      sessions: s.sessions.map((x) => (x.id === sid ? { ...x, model_id: modelId } : x)),
      archivedSessions: s.archivedSessions.map((x) => (x.id === sid ? { ...x, model_id: modelId } : x)),
      ctxInfoBySession: ctxRest,
    }
  })
}
/** 会话配置的本地底:已加载的 configBySession,缺了退到列表行自带的 agent_config;两者都没有 = undefined。 */
function sessionConfigBaseOf(s: Pick<AppState, 'configBySession' | 'sessions' | 'archivedSessions'>, sid: string): AgentConfig | undefined {
  return s.configBySession[sid] || [...s.sessions, ...s.archivedSessions].find((x) => x.id === sid)?.agent_config
}
/** 读引擎失败后隔多久再读一次(只重试这一次)。 */
export const AGENT_CONFIG_READ_RETRY_MS = 300
/** send 起跑前等本会话在途对账的上限:超时照本地值起跑 —— 引擎卡住不能连发送一起卡死。 */
export const AGENT_CONFIG_SYNC_WAIT_MS = 3000
const READ_FAILED = Symbol('read-failed')
/** 读一次,失败(断连 / 引擎重启窗口)隔 AGENT_CONFIG_READ_RETRY_MS 再读一次;两次都失败 = READ_FAILED。 */
async function readWithRetry<T>(read: () => Promise<T>): Promise<T | typeof READ_FAILED> {
  try { return await read() } catch { /* 再给一次 */ }
  await new Promise((r) => setTimeout(r, AGENT_CONFIG_READ_RETRY_MS))
  try { return await read() } catch { return READ_FAILED }
}
/** session_config_changed 的对账:事件只当「引擎那边改过,去读一次」的信号,落到本地的是**引擎现值**而不是载荷。
 *  事件存库、订阅从 seq 0 回放(重启 / 第二个窗口 / pollSession 重新订阅在飞 run)—— 直接套载荷会把 agent 早先的值
 *  盖过用户之后在药丸上的改动,下一次 send 再按它起跑。只在载荷与本地不同的字段上读;读的过程中本地被用户改了 → 用户赢;
 *  只有引擎现值 == 载荷(agent 这一笔仍是最新)才提示。
 *  读失败(重试一次仍失败)→ 该字段**保留本地、不套载荷**:载荷可能正是回放出来的旧值,断连那一刻套上去就把用户后来的改动盖掉
 *  (Codex 评审 09-25)。只经 queueAgentConfigSync 调用 —— 同一会话的对账必须串行。 */
async function syncAgentSessionConfig(sid: string, want: { modelId?: string; thinkingLevel?: ThinkingLevel }): Promise<void> {
  const generation = host.authGen()
  const s0 = store.get()
  const modelBefore = sessionModelOf(s0, sid)
  const base = sessionConfigBaseOf(s0, sid)
  const levelBefore = base?.thinkingLevel
  const checkModel = !!want.modelId && want.modelId !== modelBefore
  // 本地连会话配置都没有就不凭空造一条 {thinkingLevel}:残缺条目会挡住 refreshSessions 的整份预填(那里只填「本地还没有」的会话)
  const checkLevel = !!want.thinkingLevel && !!base && levelBefore !== want.thinkingLevel
  if (!checkModel && !checkLevel) return // 值未变(常见于回放、引擎现值就是 agent 这笔):不读、不提示
  const c = targetForSession(sid)
  const [engineModel, engineLevel] = await Promise.all([
    checkModel ? readWithRetry(() => api.getSessionDetail(c, sid)).then((r) => (r === READ_FAILED ? '' : r?.model_id || '')) : Promise.resolve(''),
    checkLevel
      ? readWithRetry(() => api.getSessionConfig(c, sid)).then((r) => (r === READ_FAILED ? undefined : THINKING_LEVELS.find((lv) => lv === r?.thinkingLevel)))
      : Promise.resolve(undefined),
  ])
  if (generation !== host.authGen() || !sameRef(c.ref, targetForSession(sid).ref)) return
  const s = store.get()
  const tr = s.tr
  const here = sid === s.activeId
  const title = () => [...s.sessions, ...s.archivedSessions].find((x) => x.id === sid)?.title
    || useChildChat.getState().sessions[sid]?.title || tr('sidebar.newChat')
  if (checkModel && engineModel && engineModel !== modelBefore && sessionModelOf(s, sid) === modelBefore) {
    patchSessionModelLocal(sid, engineModel)
    if (engineModel === want.modelId) {
      const model = s.modelsResp?.models.find((m) => m.id === engineModel)?.name || engineModel
      s.toast(here ? tr('appstore.agentSwitchedModel', { model }) : tr('appstore.agentSwitchedModelIn', { model, title: title() }))
    }
  }
  const baseNow = sessionConfigBaseOf(store.get(), sid)
  if (checkLevel && engineLevel && engineLevel !== levelBefore && baseNow && baseNow.thinkingLevel === levelBefore) {
    // 只合并这一个键:其余键可能正有本窗口的在途写(loadSessionHistory 取 local-wins 也是这个理由)
    store.set((st) => ({ configBySession: { ...st.configBySession, [sid]: { ...(st.configBySession[sid] || baseNow), thinkingLevel: engineLevel } } }))
    if (engineLevel === want.thinkingLevel) {
      const level = tr(`input.thinkingShort.${engineLevel}`)
      s.toast(here ? tr('appstore.agentSetThinking', { level }) : tr('appstore.agentSetThinkingIn', { level, title: title() }))
    }
  }
}
/** 按会话串行的对账链。并行各读各的会互踩:同一轮 agent 连改两次(A→B→C),两笔都记下「之前 = A」,
 *  先落地的 B 让后一笔「本地仍是 A」的守卫失效,读到的最新值 C 被丢掉,药丸停在 B、下一轮按 B 起跑。
 *  串起来后一笔的「之前」取在前一笔落地之后。链排空即删(按身份比),别让之后的 send 白等一个早已落定的 promise。 */
const agentConfigSyncs = new Map<string, Promise<void>>()
function queueAgentConfigSync(sid: string, want: { modelId?: string; thinkingLevel?: ThinkingLevel }): void {
  const next = (agentConfigSyncs.get(sid) || Promise.resolve()).then(() => syncAgentSessionConfig(sid, want)).catch(() => {})
  agentConfigSyncs.set(sid, next)
  void next.finally(() => { if (agentConfigSyncs.get(sid) === next) agentConfigSyncs.delete(sid) })
}
/** send 起跑前等本会话在途的对账(上限 AGENT_CONFIG_SYNC_WAIT_MS,超时照本地值走):不等 = 下一轮按对账前的旧模型 /
 *  思考档起跑,把 agent 刚在引擎里写的值盖回去。
 *  超时就把这条链摘掉:会话读取的 fetch 没有超时,引擎重启窗口里的死连接能挂好几分钟 —— 不摘,这期间每次 send 都白等满上限。
 *  挂着的那笔日后落地也无害:syncAgentSessionConfig 只在「本地仍是读之前的值」时才套。 */
async function waitAgentConfigSync(sid: string): Promise<void> {
  const pending = agentConfigSyncs.get(sid)
  if (!pending) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = await Promise.race([
    pending.then(() => false),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(true), AGENT_CONFIG_SYNC_WAIT_MS) }),
  ])
  clearTimeout(timer)
  if (timedOut && agentConfigSyncs.get(sid) === pending) agentConfigSyncs.delete(sid)
}
/** 正停在 waitAgentConfigSync 里的 send(按会话)。这段等待最长 AGENT_CONFIG_SYNC_WAIT_MS、输入框毫无反馈、草稿要等 send 落定才清 ——
 *  用户以为没发出去再按一次回车,两次一起出等待、双双走到 startRun,引擎把第二条排成新 run = 同一句发两遍(Codex 评审 09-25)。
 *  等待期间同会话再来的 send 直接不受理(返回 false:输入框留着草稿,第一次落定时照常清掉)。
 *  只守这段有上限的等待,不守到 startRun 落定:startRun 没有超时,守过去的话一次挂死的请求会把会话锁住、此后每次发送都静默吞掉。 */
const sendsAwaitingSync = new Set<string>()
const MAX_MSG_CHARS = 1_500_000 // 单条助手正文软上限(防超长正文+markdown 重渲染撑爆渲染进程)
const MAX_LIVE_SESSIONS = 8 // 内存中保留消息的会话数上限(LRU,切走的旧会话淘汰,下次进入重新拉)
const recentSessions: string[] = [] // 最近查看的会话 id(MRU 在前),用于 LRU 淘汰
let pendingChatQuoteSeq = 0 // 引用消费后 state 会清空，序号需在 state 外保持单调，旧 effect 才不会误清新交接
/** 会话列表的 `updated_at` 只表示消息活动。发送/收到消息时前端先乐观推进,让轨道排序即时响应;
 *  点击、加载历史或改配置不走这里。后端消息落库会写入同一事实,下次刷新自然收敛。 */
function touchSessionActivity(
  s: { sessions: SessionRecord[]; archivedSessions: SessionRecord[] },
  sessionId: string,
  at = Date.now(),
): Partial<Pick<AppState, 'sessions' | 'archivedSessions'>> {
  const updated_at = new Date(at).toISOString()
  if (s.sessions.some((x) => x.id === sessionId)) {
    return { sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, updated_at } : x)) }
  }
  if (s.archivedSessions.some((x) => x.id === sessionId)) {
    return { archivedSessions: s.archivedSessions.map((x) => (x.id === sessionId ? { ...x, updated_at } : x)) }
  }
  return {}
}
/** 单条正文超上限则截断 + 标注(后端仍完整落库;仅界面侧防 OOM)。 */
/** 一段思考收口(正文 / 工具 / 结束到来):把这段的时长累进 reasoningMs。没在思考就不动。 */
function endThink(m: UiMessage): Partial<UiMessage> {
  return m.reasoningSince == null ? {} : { reasoningSince: undefined, reasoningMs: (m.reasoningMs || 0) + Math.max(0, Date.now() - m.reasoningSince) }
}

function capContent(s: string): string {
  // 取词在调用时发生(不是模块加载时),切语言后新截断的消息立刻用新语言。
  return s.length >= MAX_MSG_CHARS ? s.slice(0, MAX_MSG_CHARS) + '\n\n' + translate('appstore.contentTruncated') : s
}
/** Agent Desk per-session 状态。纯 UI 态:不落库、不持久化、刷新即散场。 */
export interface DeskState {
  /** 从上到下的演出项(至多 2 格,2 格=上下分屏)。 */
  items: DeskItem[]
  /** agent 建议的宽度档位;用户拖过(userResized)后不再被 agent 覆盖。仅 open 态生效。 */
  size: 'half' | 'wide'
  /** 展示形态:缺省=卡片态(Pin Summary 下方的预览小卡);'open'=展开成侧板。
   *  用户可随时点卡片放大/缩回;agent 也可在 desk_present 里用 size(card/half/wide)显式切换
   *  (2026-07-26 用户裁决,废「形态 100% 用户主权」);自动上台(deskAutoShow)仍永不改形态。 */
  mode?: 'open'
  /** 用户拖出的自定义占比(0-1,优先于 size 档位;比例制对 body zoom 免疫)。 */
  fraction?: number
  userResized?: boolean
  note?: string
  /** 手动控制(11-23 方案 A)的摆法字段,含义见 deskPlan.ts 的 DeskCore;split = 上格占比(缺省各半)。 */
  noteFor?: string[]
  recent?: DeskItem[]
  fresh?: string
  solo?: number
  split?: number
}

/** Desk 会话快照:变更后合并落盘(直播格在 pack 时剔除,超容量按最近展示截断)。Agent 的变更等 500ms 合并,
 *  用户动手立刻落(另一扇窗要马上跟)。写的时候只覆盖**这扇窗动过的会话**,其余照盘上的(原来整张表后写胜,
 *  两扇窗各摆各的会互相盖掉)。另一扇窗经 storage 事件收到后只认摆法那几项(installDeskSync)。
 *  写失败(配额/隐私模式)静默容忍,退化回"刷新散场"。 */
let deskPersistTimer: ReturnType<typeof setTimeout> | null = null
const deskDirty = new Set<string>()
function flushDesk(): void {
  if (deskPersistTimer) { clearTimeout(deskPersistTimer); deskPersistTimer = null }
  if (!deskDirty.size) return
  try {
    const disk = unpackDeskMap(localStorage.getItem(DESK_PERSIST_KEY))
    const mine = store.get().deskBySession
    for (const sid of deskDirty) {
      if (mine[sid]) disk[sid] = mine[sid] as DeskSnapshot
      else delete disk[sid]
    }
    deskDirty.clear()
    localStorage.setItem(DESK_PERSIST_KEY, packDeskMap(disk))
  } catch { /* ignore */ }
}
function persistDeskSoon(sessionId?: string, now = false): void {
  if (typeof localStorage === 'undefined') return
  if (sessionId) deskDirty.add(sessionId)
  else for (const sid of Object.keys(store.get().deskBySession)) deskDirty.add(sid)
  if (now) { flushDesk(); return }
  if (deskPersistTimer) clearTimeout(deskPersistTimer)
  deskPersistTimer = setTimeout(flushDesk, 500)
}

/** 同一条会话开在两扇窗(主窗 + 独立窗):一扇摆了,另一扇跟着变。独立窗收不到主窗那次 run 的事件,
 *  所以摆法只经 localStorage 走:收到 storage 事件 → 对每条摆法变了的会话,换上对面的摆法(条目、钉住、
 *  最近放过的、点、说明、分界、只看一格);形态与宽度(mode / fraction / size)是每扇窗自己的,不跟。
 *  同一样东西(身份相同、钉住相同)留本窗的条目对象,不因两扇窗各自生成的 key 不同而重挂;本窗自己的直播格
 *  按 Agent 落位规则重新摆回去(直播格不落盘,对面看不见它)。 */
let deskSyncInstalled = false
function installDeskSync(): void {
  if (deskSyncInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  deskSyncInstalled = true
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== DESK_PERSIST_KEY || e.newValue === null) return
    const incoming = unpackDeskMap(e.newValue)
    const touched = deskSessionsChanged(unpackDeskMap(e.oldValue), incoming)
    if (!touched.length) return
    const news: string[] = []
    store.set((s) => {
      let changed = false
      const next = { ...s.deskBySession }
      for (const sid of touched) {
        const cur = next[sid]
        let adopted = adoptDeskArrangement(cur, incoming[sid])
        // 本窗 Human Desk 展开着:对面的「展开」不带过来(本窗还没有这条摆法时 adopt 会借对面的 mode;右边一次只展开一块)
        if (adopted.mode === 'open' && cur?.mode !== 'open' && s.humanDeskBySession[sid]?.open) adopted = { ...adopted, mode: undefined }
        if (adopted !== cur) { next[sid] = adopted; changed = true }
        const had = new Set((cur?.items || []).map(deskIdentity))
        if (adopted.items.some((x) => !had.has(deskIdentity(x))) || (adopted.fresh && adopted.fresh !== cur?.fresh)) news.push(sid)
      }
      return changed ? { deskBySession: next } : {}
    })
    for (const sid of news) humanSeesAgentNews(sid)
  })
}

// ── Human Desk(11-23 第三轮):快照、两扇窗同步、自动暂停 ──

function restoredHumanDesks(raw: string | null): Record<string, HumanDeskState> {
  const out: Record<string, HumanDeskState> = {}
  for (const [sid, core] of Object.entries(unpackHumanDeskMap(raw))) out[sid] = core.item ? { ...core, paused: true } : core
  return out
}

/** 只覆盖这次动过的会话(同 flushDesk):Human Desk 的动作全是你的手,立刻落,另一扇窗马上跟。写失败静默。 */
function persistHumanDesk(sessionId: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    const disk = unpackHumanDeskMap(localStorage.getItem(HUMAN_DESK_PERSIST_KEY))
    const mine = store.get().humanDeskBySession[sessionId]
    // out(拿到了主区)也落盘:重启后卡照旧指向那个标签,另一扇窗靠这次写盘跟上(Codex 评审:漏了它 = 拿走只在本窗有效)
    if (mine) disk[sessionId] = { item: mine.item, recent: mine.recent, stopped: mine.stopped, out: mine.out } as HumanDeskCore
    else delete disk[sessionId]
    localStorage.setItem(HUMAN_DESK_PERSIST_KEY, packHumanDeskMap(disk))
  } catch { /* ignore */ }
}

let humanDeskSyncInstalled = false
function installHumanDeskSync(): void {
  if (humanDeskSyncInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  humanDeskSyncInstalled = true
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== HUMAN_DESK_PERSIST_KEY || e.newValue === null) return
    const incoming = unpackHumanDeskMap(e.newValue)
    const touched = humanDeskSessionsChanged(unpackHumanDeskMap(e.oldValue), incoming)
    if (!touched.length) return
    store.set((s) => {
      let changed = false
      const next = { ...s.humanDeskBySession }
      for (const sid of touched) {
        const cur = next[sid]
        const adopted = adoptHumanDesk(cur, incoming[sid])
        if (adopted !== cur) { next[sid] = adopted; changed = true }
      }
      return changed ? { humanDeskBySession: next } : {}
    })
  })
}

/** 切走 Human Desk(切到 Agent Desk / 收起)时起表,满时长还没回来 → 这扇窗暂停在看(引用芯片随之摘掉);回来(展开它)就撤表、接着看。
 *  表是每扇窗自己的:另一扇窗闲在 Agent Desk 上不会把你正在写的这扇暂停。 */
const humanPauseTimers = new Map<string, ReturnType<typeof setTimeout>>()
function armHumanPause(sessionId: string): void {
  if (humanPauseTimers.has(sessionId)) return // 「离开」从第一次切走算起,来回切 Agent / 收起不重新计时
  const cur = store.get().humanDeskBySession[sessionId]
  if (!humanWatching(cur) || (cur?.out && cur.tabHere)) return // 拿到了主区、那个标签正看得见 = 在场
  humanPauseTimers.set(sessionId, setTimeout(() => {
    humanPauseTimers.delete(sessionId)
    store.set((s) => {
      const h = s.humanDeskBySession[sessionId]
      // 在主区时「在场」只认那个标签看不看得见:展开的 Human Desk 那时只是占位,不算在看(Codex 评审)
      if (!h?.item || h.paused || (h.out ? h.tabHere : deskSideOf(s.deskBySession[sessionId]?.mode, h.open) === 'human')) return {}
      return { humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...h, paused: true } } }
    })
  }, humanDeskPauseMs()))
}
function disarmHumanPause(sessionId: string): void {
  const t = humanPauseTimers.get(sessionId)
  if (t) { clearTimeout(t); humanPauseTimers.delete(sessionId) }
}

/** Agent Desk 被展开了(你点了它的卡 / 切换件 / 引用,或 Agent 在两块都收着时撑开):Human Desk 收回,切换件上的点算看过了,起暂停表。 */
function humanYieldsToAgent(sessionId: string): void {
  const h = store.get().humanDeskBySession[sessionId]
  if (h && (h.open || h.agentDot)) {
    store.set((s) => {
      const c = s.humanDeskBySession[sessionId]
      return c ? { humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...c, open: undefined, agentDot: undefined } } } : {}
    })
  }
  armHumanPause(sessionId)
}

/** Human Desk 展开着时 Agent 往 Agent Desk 放了东西:不切换右边(r3 §5「Agent 不抢」),只在切换件「Agent」那段亮点。 */
function humanSeesAgentNews(sessionId: string): boolean {
  const h = store.get().humanDeskBySession[sessionId]
  if (!h?.open || deskSideOf(store.get().deskBySession[sessionId]?.mode, h.open) !== 'human') return false
  if (!h.agentDot) store.set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...s.humanDeskBySession[sessionId], agentDot: true } } }))
  return true
}

const soloRotateInflight = new Map<string, Promise<{ session: SessionRecord; memory: 'queued' | 'skipped' | 'none' } | null>>()
async function rotateSoloImpl(get: () => AppState, set: (fn: (st: AppState) => Partial<AppState> | AppState) => void, kind: 'agent' | 'engine', id: string): Promise<{ session: SessionRecord; memory: 'queued' | 'skipped' | 'none' } | null> {
    const t = get().tr
    try {
      const loc = focusRef()
      const r = await api.soloRotate(targetForRef(loc) ?? focusTarget(), kind, id)
      if (!r?.session?.id) throw new Error(t('solo.engineTooOld'))
      if (bindSession(r.session.id, loc) === 'conflict') throw new Error(t('app.cannotCreateSession')) // S4:私聊会话在焦点那台上
      // 旧的活动私聊会话已在引擎侧归档:本地列表同步挪到归档区(不重拉整表)。
      const key = kind === 'agent' ? 'soloAgentSlug' : 'soloEngineId'
      set((st) => {
        const olds = st.sessions.filter((s) => s.id !== r.session.id && st.configBySession[s.id]?.[key] === id)
        if (!olds.length) return {}
        const ids = new Set(olds.map((s) => s.id))
        // 引擎把旧私聊下的话题(子会话)挂到了新的那条上:本地跟着挂过去,新私聊的「话题 N」不用等下一次整表刷新
        const moved = (s: SessionRecord): SessionRecord => (s.parent_session_id && ids.has(s.parent_session_id) && !s.fork_message_id && !(s.agent_config as { handoffFrom?: unknown } | null)?.handoffFrom ? { ...s, parent_session_id: r.session.id } : s) // 同引擎 continueTopics:分支、交接的不挪
        return {
          sessions: st.sessions.filter((s) => !ids.has(s.id)).map(moved),
          archivedSessions: [...olds.map((s) => ({ ...s, archived: true })), ...st.archivedSessions],
        }
      })
      get().adoptSession(r.session, { fresh: true })
      return r
    } catch (e: any) {
      const busy = /409|run_active/.test(String(e?.message || ''))
      get().toast(busy ? t('solo.rotateBusy') : (e?.message || t('app.cannotCreateSession')), true)
      return null
    }
}

/** desk_present 的视图没给 name(插件自己摆的画面,引擎不知道界面语言)→ 用注册时的视图标题;没注册就退回类型名。 */
function deskViewTitle(type: string): string {
  const d = host.viewDisplayName(type)
  return (typeof d === 'function' ? d() : d) || type
}

/** 宿主交给 Tangu 半身的接缝(第 2a 步;将来 `@forsion/host` 门面的第一版):Tangu 半身只经这里碰宿主自己的模块级状态。 */
export interface TanguSliceDeps {
  /** 账号代:换号即递增,在途加载回来后与发起时比对,不一致就丢弃。 */
  authGen(): number
  /** 目标的连接代:显式连接或已连的 Unit 掉线时递增。旧热更新宿主可能尚未提供。 */
  connectionGen?(key: TargetKey): number
  /** 账号代 + 焦点代:目录类加载(Agent / 团队 / 云项目)按它丢弃过期结果。 */
  catalogToken(): string
  /** unit 会话按目标记的上次轮询时刻(宿主的手动重试 / 等恢复也写它)。 */
  unitPollAt: Map<TargetKey, number>
  /** 那台电脑掉进可恢复态时挂一个后台等恢复(焦点那台转去焦点那条)。 */
  ensureUnitRecovery(key: TargetKey): void
  /** 焦点那台的家目录 / 默认工作区正在拉:发第一条消息建会话前等它一下。 */
  focusProfilePending(): Promise<void> | null
  /** 行为日志(activity/log 的 act)。 */
  act(event: string, detail?: Record<string, unknown>): void
  /** 诊断里的界面动作记录(diag 的 recordUiAction;客户端动作的每个出口都记,含被闸拦掉的)。 */
  recordUiAction(entry: Record<string, unknown>): void
  /** 本端能力面(手机操控等;services/clientSurfaces)。 */
  getClientSurface(ns: string): { exec(req: { runId: string; ackId: string; body: string; local?: boolean }): void | Promise<void> } | undefined
  notifyClientSurfaces(event: 'runEnd', runId: string): void
  /** 引擎目标的目录缓存(services/engine/catalog)。 */
  catalogFor(key: TargetKey): { models: ModelsResponse | null } | null
  rememberCatalog(key: TargetKey, patch: { agents?: NormalAgentDef[]; defaultAgentSlug?: string }): void
  ensureCatalog(key: TargetKey, opts: { force?: boolean }): Promise<unknown>
  /** 按账号区分的本地存储键、当前 Space、已注册视图的显示名(@lcl/engine)。 */
  contentStorageKey(base: string): string
  activeSpaceId(): string
  viewDisplayName(type: string): string | (() => string) | undefined
  /** 界面动作 / Agent 命令(agentCommands)与「从 Git 克隆」对话框:都按需加载,store 不在模块加载时拖它们进来。 */
  loadAgentCommands(): Promise<{
    applyUiSetting(key: unknown, value: unknown): Promise<UiCommandResult>
    runAgentCommand(id: unknown, args?: Record<string, unknown>): Promise<UiCommandResult>
    readUiValues(): Record<string, string>
  }>
  askGitClone(): Promise<{ path: string; name: string } | null>
  /** Agent 写文件的归属账本(stores/agentWriteLedger;Amadeus 编辑器据此认出是 Tangu 写的,回灌时不当成外部改动)。 */
  noteAgentWriteStart(callId: string, targets: ReturnType<typeof agentWriteChecks>): void
  noteAgentWriteLive(callId: string, absPath: string): void
  noteAgentWriteEnd(callId: string, ok?: boolean): void
  agentWriteKnown(callId: string): boolean
}
/** 侧栏 Chat / Work 模式(与 views/sessionMode 的 SessionMode 同形)。 */
type SessionMode = 'chat' | 'work'
/** 界面动作 / Agent 命令的结果(与 agentCommands 的 UiActionResult 同形)。 */
type UiCommandResult = { ok: boolean; error?: string; state?: string; result?: string; pending?: boolean }
let sessionRefreshSequence = 0
let pluginModeRefreshSequence = 0
let appliedSessionRefresh = 0
let host: TanguSliceDeps
/** 组装时绑定的 store 句柄:模块级辅助函数(不在 createTanguSlice 闭包里)经它读写,不 import useApp。 */
let store: { get: StoreApi<AppState>['getState']; set: StoreApi<AppState>['setState'] }

function historyRows(reply: HistoryReply, state: AppState): UiMessage[] {
  const group = groupSpeakerResolver(state.agentDefs, state.tr('group.host'))
  const slug = (id: string) => agentName(state.agentDefs.find(a => a.slug === id))
  return reply.messages.map(r => recordToUi(r, group, slug))
}

export function compareHistoryRows(a: UiMessage, b: UiMessage): number {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp
  if (a.historyOrder === undefined || b.historyOrder === undefined) return 0
  return a.historyOrder < b.historyOrder ? -1 : a.historyOrder > b.historyOrder ? 1 : 0
}

function reconcileHistory(rows: UiMessage[], reply: HistoryReply, state: AppState, sid: string): UiMessage[] {
  const withFailures = withFailedRuns(rows, reply.failedRuns, agentStamp(state, state.configBySession[sid]))
  return withInterruptedTurns(withMakes(withUICarry(withFailures.sort(compareHistoryRows), reply.uiStateSeen), reply.makes))
}

// A missed turn_boundary can leave several persisted messages after the streaming bubble.
// The engine can omit an empty first segment or replace its ID with a team speaker's.
function recoveredTurn(
  records: HistoryReply['messages'], cur: UiMessage, state: AppState, sid: string,
  runId: string, active: Awaited<ReturnType<typeof listActiveRuns>>, allowEmptyReply: boolean,
): UiMessage[] | undefined {
  const pending = new Set((state.steerPendingBySession[sid] || []).filter(p => !p.localOnly).map(p => p.id))
  // A new run can start between the status poll and the history read. Prefer
  // persisted IDs over adjacent rows, even when the status poll saw no other run.
  const tagged = records.some(m => m.recovery_run_id !== undefined)
  if (tagged) {
    records = records.filter(m => m.recovery_run_id === runId || (m.role === 'user' && pending.has(m.id)))
  }
  let start = records.findIndex(r => r.id === cur.id)
  if (start >= 0) {
    if (!['model', 'assistant'].includes(records[start].role)) return
  } else {
    if (cur.content || cur.toolEvents?.length || cur.displayFiles?.length || cur.work || cur.approvals?.length || cur.inquiries?.length) return
    const visible = new Set((state.messagesBySession[sid] || []).map(m => m.id))
    start = records.findIndex(r => (r.role === 'user' && pending.has(r.id)) || (tagged && !visible.has(r.id)))
    if (start < 0) return
  }
  let messages = records.slice(start)
  if (!tagged) {
    // Older engines omit membership. Stop at a known reply, or at the first
    // unconfirmed question if another run has no visible anchor.
    const others = active.filter(r => r.id !== runId)
    const anchors = new Set(others.flatMap(r => r.assistant_message_id ? [r.assistant_message_id] : []))
    // Active runs come first, then settled runs by most recent update. An
    // older empty run cannot bound this turn, even if the current run stopped.
    const position = active.findIndex(r => r.id === runId)
    const unplaced = active.some((r, i) => r.id !== runId && (i < position || !r.status || r.status === 'running' || r.status === 'queued') &&
      (!r.assistant_message_id || !records.some(m => m.id === r.assistant_message_id)))
    const unknownQuestion = (r: HistoryReply['messages'][number]) => r.role === 'user' && !pending.has(r.id)
    let end = messages.findIndex((r, i) => i > 0 && (anchors.has(r.id) || (unplaced && unknownQuestion(r))))
    if (end > 0) {
      while (end > 0 && unknownQuestion(messages[end - 1])) end--
      messages = messages.slice(0, end)
    }
  }
  if (messages.some(r => !r.id || (typeof r.content !== 'string' && r.content !== null) || !['model', 'assistant', 'user'].includes(r.role))) return
  const rows = historyRows({ messages, failedRuns: [] }, state)
  // Cancellation or quota exhaustion can save a steer without writing either reply.
  if (allowEmptyReply && messages.every(r => r.role === 'user' && (tagged || pending.has(r.id)))) return [...rows, cur]
  if (!rows.some(m => m.role === 'assistant' && (m.content || m.toolEvents?.length || m.displayFiles?.length || m.refused))) return
  return rows
}

// Retain local run details (approvals, timing, identity) while replacing the persisted payload
// as a unit. Optional parts absent from the final answer must not leak out of a discarded draft.
function restoreReply(saved: UiMessage, local?: UiMessage): UiMessage {
  const content = capContent(saved.content)
  return {
    ...local, ...saved, ...(local && endThink(local)), content, live: undefined,
    timestamp: saved.timestamp || local?.timestamp || 0,
    agentId: saved.agentId ?? local?.agentId, agentName: saved.agentName ?? local?.agentName, agentColor: saved.agentColor ?? local?.agentColor,
    toolEvents: saved.toolEvents, segments: content === saved.content ? saved.segments : segmentsFromHistory(content, saved.toolEvents),
    sketches: saved.sketches, planProposal: saved.planProposal, todos: saved.todos, refused: saved.refused,
  }
}

function finishHistory(s: AppState, sid: string) {
  const historyLoading = { ...s.historyLoading }
  delete historyLoading[sid]
  return { historyLoading }
}

function mergeHistory(sid: string, reply: HistoryReply, { previous, awaitingRuns, firstPage }: {
  previous?: api.ChatPage; awaitingRuns?: boolean; firstPage?: boolean
} = {}): void {
  store.set(s => {
    // The first page settles loading even when it is empty. A concurrent poll must not settle it.
    const ready = firstPage ? finishHistory(s, sid) : undefined
    const existing = s.messagesBySession[sid] || []
    const removed = new Set(reply.page?.removed)
    const resetPersisted = !!previous?.ids.length && previous.ids.every(id => removed.has(id))
    if (resetPersisted) expandedHistory.delete(sid)
    if (!reply.messages.length && !reply.failedRuns.length && !removed.size && !receiptsChange(existing, reply.uiStateSeen) && !reply.makes?.some(r => existing.some(m => m.id === r.user_message_id && !m.make))) return ready ?? s
    const byId = new Map(historyRows(reply, s).map(m => [m.id, m]))
    for (const m of existing) {
      if ((removed.has(m.id) || (resetPersisted && m.historyOrder !== undefined)) && m.status !== 'streaming') continue
      const persisted = byId.get(m.id)
      const oldVersion = previous?.versions[m.id]
      const changed = oldVersion !== undefined && reply.page?.versions[m.id] !== oldVersion
      if (changed && persisted && m.status !== 'streaming') {
        // Live approvals, attachments to the conversation, and other UI-only
        // state survive a remote edit to the persisted content.
        byId.set(m.id, { ...m, ...persisted, toolEvents: persisted.toolEvents, segments: persisted.segments,
          status: m.status === 'done' ? persisted.status : m.status })
      } else byId.set(m.id, m.historyOrder === undefined && persisted?.historyOrder !== undefined ? { ...m, historyOrder: persisted.historyOrder } : m)
    }
    const merged = reconcileHistory([...byId.values()], reply, s, sid)
    if (merged.length === existing.length && merged.every((m, i) => existing[i] === m)) return ready ?? s
    // Persisted tool results can precede the run's terminal event. Publish the guard with
    // the new rows, without delaying history or making an unchanged poll unfold old cards.
    const pending = awaitingRuns && !s.runningBySession[sid] && merged.some(m => m.uiCarry?.cards.length)
    return { ...ready, messagesBySession: { ...s.messagesBySession, [sid]: merged },
      ...(pending ? { uiRunCheckBySession: { ...s.uiRunCheckBySession, [sid]: 'pending' as const } } : {}) }
  })
}

type SessionRuns = Awaited<ReturnType<typeof listActiveRuns>>

function runsForSession(s: AppState, sid: string, runs: SessionRuns): SessionRuns {
  const foreign = new Set(Object.entries(s.runningBySession).filter(([id]) => id !== sid).map(([, run]) => run))
  return runs.filter(r => (!r.session_id || r.session_id === sid) && (!r.sessionId || r.sessionId === sid) && !foreign.has(r.id))
}

function recoverActiveRuns(sid: string, runs: SessionRuns): void {
  const state = store.get()
  const stamp = agentStamp(state, state.configBySession[sid])
  const active = runsForSession(state, sid, runs)
  if (runs.length && !active.length) return
  // Queued runs can be stopped but must not displace the running stream.
  const run = active.find(r => r.status === 'running' && r.assistant_message_id)
  const live = run ?? active.find(r => r.status === 'running' || r.status === 'queued')
  const control = state.runControlBySession[sid]
  const detached = !run && !!live
  if (!!control?.detached !== detached || (!live && control?.unconfirmed && !state.runningBySession[sid])) {
    store.set(s => controlPatch(s, sid, { detached, ...(!live ? { unconfirmed: false } : {}) }))
  }
  if (live && control?.starting?.discovered && control.starting.scope === sessionTargetScope(targetForSession(sid))) {
    control.starting.discovered(live.id)
  }
  const id = run?.assistant_message_id
  if (run && id && !state.runningBySession[sid] && !subscribedRuns.has(run.id)) {
    store.set(s => {
      const list = s.messagesBySession[sid] || []
      const messages: UiMessage[] = list.some(m => m.id === id)
        ? list.map(m => m.id === id ? replayRow(m) : m)
        : [...list, { id, role: 'assistant', content: '', status: 'streaming', timestamp: Date.now(), ...stamp }]
      return { messagesBySession: { ...s.messagesBySession, [sid]: messages } }
    })
    store.get().subscribeRun(sid, run.id, id)
  }
  // Active rows are now streaming. Keep any contrary terminal evidence even if the
  // history projection itself says done (e.g. a tool result persisted before a stop).
  const unresolved = active.some(r => !r.assistant_message_id && !['done', 'failed', 'aborted', 'interrupted'].includes(r.status))
  const blocked = active.flatMap(r => r.assistant_message_id && !['running', 'queued', 'done'].includes(r.status) ? [r.assistant_message_id] : [])
  const check = unresolved ? 'pending' : blocked.length ? blocked : undefined
  store.set(s => {
    const prev = s.uiRunCheckBySession[sid]
    if (prev === check || (Array.isArray(prev) && Array.isArray(check) && prev.length === check.length && prev.every((id, i) => id === check[i]))) return s
    const next = { ...s.uiRunCheckBySession }
    if (check) next[sid] = check
    else delete next[sid]
    return { uiRunCheckBySession: next }
  })
}

function sessionTargetScope(target: EngineTarget): string {
  return JSON.stringify([host.authGen(), target.key, target.base, target.via])
}

// While a new session is being created, a panel can outlive its original account, device or vault.
function panelCreationGuard() {
  const target = sessionTargetScope(focusTarget())
  const vault = activeAmadeusRoot()
  return () => target !== sessionTargetScope(focusTarget()) || !sameRef(focusRef(), focusTarget().ref) || vault !== activeAmadeusRoot()
}

function historyConnectionKey(target: EngineTarget): string {
  return JSON.stringify([sessionTargetScope(target), host.connectionGen?.(target.key)])
}

/** 这条会话的历史读到没有（正在读不算），以及它此刻要向哪个连接读。连接变了，途中的读取会作废。 */
export function historyReadState(sid: string): { loaded: boolean; connection: string; home: boolean } {
  const target = targetForSession(sid)
  return { loaded: loadedHistory.has(sid) && !historyInflight.has(sid), connection: historyConnectionKey(target), home: target.ref.kind === 'home' }
}

function historyProtocol(target: EngineTarget, scope = historyConnectionKey(target)): boolean | undefined {
  const known = historyProtocols.get(target.key)
  return known?.scope === scope ? known.paged : undefined
}

async function readTail(sid: string, target: EngineTarget, options: {
  previous?: api.ChatPage
  conditional?: boolean
  etag?: string
  timeoutMs?: number
} = {}): Promise<(HistoryReply & { etag?: string | null }) | null> {
  const { previous, conditional, etag, timeoutMs } = options
  const readLegacy = () => conditional ? api.pollHistory(target, sid, etag) : api.listHistory(target, sid, 200, undefined, undefined, timeoutMs)
  const scope = historyConnectionKey(target)
  if (historyProtocol(target, scope) === false) return readLegacy()
  const reply = await api.listHistory(target, sid, api.CHAT_PAGE_SIZE, undefined, { known: previous?.versions }, timeoutMs).catch((error: unknown) => {
    if ((error as { status?: number } | null)?.status !== 400) throw error
    return undefined
  })
  if (scope !== historyConnectionKey(targetForSession(sid))) return null
  // A 400 only falls back for this request. An engine that ignores the query
  // returns a legacy list, which we can remember until its connection changes.
  if (!reply) return readLegacy()
  if (host.connectionGen && (reply.page || Array.isArray(reply.messages))) {
    if (reply.page || historyProtocol(target, scope) !== true) {
      historyProtocols.set(target.key, { scope, paged: !!reply.page })
    }
  }
  if (!reply.page && (conditional || reply.messages.length === api.CHAT_PAGE_SIZE)) return readLegacy()
  return reply
}

export interface TanguState {
  sessions: SessionRecord[]
  archivedSessions: SessionRecord[]
  activeId: string | null
  /** 当前「进入」的工作区 key:会话面板 + 文件面板共享。只管「置顶 / 联动展开它」,**不再收起其余**。 */
  activeWorkspaceKey: string | null
  /** 文件面板里展开着的工作区(多开;手风琴已去掉)。放 store 而非组件 state = 切侧栏模式重挂后不塌。 */
  openWorkspaceKeys: string[]
  agentDefs: NormalAgentDef[]
  agentAvatars: Record<string, string>
  defaultAgentSlug: string
  newChatWs: WorkspaceDescriptor | null
  /** 云端 Project 名列表(Penzor Cloud-Workspaces/Projects/;connect 后拉取,失败=只有默认 Tangu)。 */
  cloudProjects: string[]
  /** 已启用通道的工作区文件夹快照(channelsStore 轮询后写入;workspaces() 合并展示)。 */
  channelWorkspaces: WorkspaceDescriptor[]
  newChatCfg: AgentConfig
  newChatModel: string | null
  /** P1-K6 S2:焦点在「我的电脑」时按设备记住的「上次用的模型」(home 恒 '')。新会话的默认模型回退链读它。 */
  focusModelId: string
  /** 桌面:运行位置停在别的电脑上时,**那台**的家目录 / 默认工作区(新会话落点用,见 newSessionDirs)。null = 在这台电脑上。
   *  桌面不像手机那样把它们换进 homeDir / defaultWsDir —— 侧栏、文件面板、设置读的都是这台电脑自己的目录。 */
  focusDirs: { homeDir: string | undefined; defaultWsDir: string } | null
  /** 空态暂存的「下一个新会话」模式(DSH staged pick):null = Work/工作区默认;建会话时消费并清空。 */
  /** 侧栏 Chat/Work 模式(新对话行右侧胶囊;持久化 localStorage,web/mobile 也有):决定新会话的 preset 与侧栏列表的过滤。
   *  null = 用户没手选过 → 默认 Work(effectiveSessionMode),读时解析。已创建会话的模式仍是会话事实(空白会话锁),不随它变。 */
  sessionMode: SessionMode | null
  /** 瞬态:外部入口(反馈诊断/对话建 agent/插件)预填聊天框的草稿;Composer2 mount 消费一次即清,不落盘。 */
  pendingDraft: string | null
  /** 瞬态:外部入口(手机「分享到 Forsion」)交给主聊天框的一份内容。与 pendingDraft 两处不同:文字是**接在**已有草稿
   *  后面(别的 App 分享进来,不该顶掉用户打了一半的字);取走即清(takePendingShare),只给第一个来取的。不落盘。 */
  /** sessionId:只给这个会话的聊天视图接(顺便问「放进输入框」带上,免得被别的钉住的聊天标签先接走);缺省 = 谁先挂谁接。 */
  pendingShare: { text: string; files: File[]; sessionId?: string } | null
  /** Chat View 划线后的定向引用交接。与 pendingDraft 分开:主区 chat 和侧栏 chat-panel 会同时挂载，
   *  只有 targetType 对应的承载面消费，避免选中文字误落进主输入框。 */
  pendingChatQuote: { targetType: string; text: string; seq: number } | null
  /** 拖引用进聊天:结构化引用直接进输入框上方的「已选择」芯片条(不是往草稿里塞文本 —— 那条老路
   *  要把 token 再解析回来,拖到「工作区根目录下的裸文件名」这类无分隔符路径就认不出了)。
   *  seq 让连拖同一条也能触发。 */
  draftRefs: { refs: ChatRef[]; seq: number } | null
  /** steer 等待区:run 跑动中发出的消息先等在这里,引擎 turn_boundary 注入后才进对话(id=引擎 userMessageId)。
   *  localOnly = 排队项(Codex 同款):/compact、/refine 这类只能在 run 之间执行的命令,以及排在它们后面发的消息。
   *  不进引擎,本轮结束(或压缩完成)后按先后逐条执行 —— 见 queueAfterRun / drainQueued。
   *  kind = 这条是命令(compact / retry;显式存,不从正文反推:正文恰好是「/compact」的普通消息照样当消息发)。 */
  steerPendingBySession: Record<string, Array<QueueItem>>
  /** ↑ 历史召回的补充池:steer 消息**入队即记**(类 pi addToHistory-on-enqueue),被删/被撤回后仍能从 ↑ 找回。 */
  steerSentBySession: Record<string, string[]>
  /** run 终结时未送达的插话回填输入框(per-session,防串会话;ChatView 并进 seedText 通道)。 */
  steerRestoreBySession: Record<string, string | undefined>
  /** 没发出去的那几条(借 Comma):留在会话末尾,带丢弃 / 重试(failedSend.ts)。 */
  failedBySession: Record<string, FailedSend[]>
  /** 会话搜索命中后的跳转目标:打开会话 → ChatView 滚到该消息并高亮一次。seq 让同一目标可重复触发。 */
  jumpTarget: { sessionId: string; messageId: string; seq: number } | null
  filePreview: PreviewTarget | null
  messagesBySession: Record<string, UiMessage[]>
  configBySession: Record<string, AgentConfig>
  runningBySession: Record<string, string>
  /** 项目默认项缓存(按 project_path;null = 查过、没有)。建该项目会话时**同步**读,不在 send() 里等网络。 */
  projectSettingsByPath: Record<string, ProjectSettings | null>
  rememberProjectSettings(path: string, settings: ProjectSettings | null): void
  /** 缓存缺席时借该项目任一会话拉一次(本地引擎,毫秒级);没有会话可借 / 老引擎没有这个接口 → null 且不缓存。 */
  ensureProjectSettings(path: string): Promise<ProjectSettings | null>
  /** 项目图标图片的 objectURL(按项目路径;侧栏组头与 PROJECT 详情共用一份)。'' = 拉过 / 在途,没有图。 */
  projectIconUrls: Record<string, string>
  /** 拉项目图标图片;force = 换图 / 移除后重拉(旧 URL revoke)。 */
  loadProjectIcon(path: string, force?: boolean): Promise<void>
  runControlBySession: Record<string, RunControl | undefined>
  stoppingBySession: Record<string, string | undefined>
  groupVoting: Record<string, boolean>
  /** LLM 瞬时失败重试中 / 断网等网中(引擎 status/llm_retry、llm_wait_network):渲染那行黄字。任何后续非 status 事件即清除。 */
  llmRetryBySession: Record<string, LlmRetryState | undefined>
  /** 手动 Compact 进度 0-100(undefined = 未在压缩)。ponytail: 客户端估算,compact 接口一次性返回没有进度信号。 */
  compactingBySession: Record<string, number | undefined>
  subChatsBySession: Record<string, SubChat[]>
  /** 并行团队(09-16 第四轮):每个团队会话里成员的工作状态(team_member / team_activity 事件驱动;Team Desk 与状态条读它)。 */
  teamWorkBySession: Record<string, Record<string, TeamWorkMember>>
  /** 打开 / 重载团队会话时从 /background?kind=teamwork 复原成员表(不覆盖已有实时状态)。 */
  hydrateTeamWork(sessionId: string): Promise<void>
  /** 每会话最近一次 run 的等待统计(耗时 / tokens / 思考时长);run 结束后冻结保留到下一个 run。见 runStats.ts。 */
  runStatsBySession: Record<string, RunStats | undefined>
  usageBySession: Record<string, { ctx: number; base: number; live: number; runCost?: number; costLimit?: number }>
  /** 引擎 context_info 事件(每 run 一条):窗口值+来源、注入段分解、指令文件、历史规模。ctx 环弹层消费。 */
  ctxInfoBySession: Record<string, CtxInfo>
  /** 外部引擎给正在跑的这一轮的提示(status/engine_notice,如「DSH 在工作台里等你批准」);进审批托盘,这一轮结束就清掉。 */
  engineNoticesBySession: Record<string, EngineNoticeUi[]>
  /** Agent Desk:聊天右侧演出面板的 per-session 状态。 */
  deskBySession: Record<string, DeskState>
  /** Human Desk(你动手、Agent 跟着看,11-23 第三轮):每条会话一样东西 + 在看 / 停止 + 最近放过的。core 落盘、两扇窗同步;
   *  展开 / 自动暂停 / 切换件上的点 / 你在第几节是每扇窗自己的(见 stores/humanDeskPlan.ts)。 */
  humanDeskBySession: Record<string, HumanDeskState>
  /** 语音消息:按 agent 的生效开关(voice-message 插件启用 + 该 agent apply)。缓存,首次进会话惰性拉取。 */
  voiceOnByAgent: Record<string, boolean>
  unread: Set<string>
  // Phase 3: 特殊视图(主区 leaf)目标
  detailWsKey: string | null
  activeSpecial: SpecialKind | null
  pushNotice(text: string): void
  patchMessage(sessionId: string, messageId: string, fn: (m: UiMessage) => UiMessage): void
  reduceEvent(sessionId: string, runId: string, assistantRef: { current: string; liveCards?: Set<string> }, ev: AgentRunEvent): void
  subscribeRun(sessionId: string, runId: string, assistantId: string, fresh?: boolean): void
  refreshSessions(c: TanguDesktopConfig): Promise<SessionRecord[]>
  refreshCloudProjects(c: TanguDesktopConfig): Promise<void>
  /** 新建云端 Project 并选为 new chat 目标。 */
  addCloudProject(name: string): Promise<void>
  /** 把 Background Session(@讨论/Historian 辅助讨论等,经 /background 端点轮询)合并进该会话的子聊天列表。 */
  mergeBackgroundSubChats(sessionId: string, items: Array<{ runId: string; title: string; status: string; kind?: string }>): void
  refreshAgents(): void
  /** 历史拉取在途(按会话):ChatView 据此显示会话骨架屏而非空状态(module 级 loadedHistory 不响应式)。 */
  historyLoading: Record<string, boolean>
  /** A pending run lookup guards the history tail. Known unsuccessful replies are guarded by id. */
  uiRunCheckBySession: Record<string, 'pending' | readonly string[] | undefined>
  clearUnread(ids: readonly string[]): void
  /** quiet：给不是用户点出来的补读用。missing = 会话已经不在了（404）时不弹提示，恢复出来的旧标签页可能指着删掉的会话；all = 失败都不弹。 */
  loadSessionHistory(sessionId: string, options?: { preserveUnread?: boolean; quiet?: 'missing' | 'all' }): Promise<void>
  historyTail(sessionId: string): api.ChatPage | undefined
  readTranscriptPage(sessionId: string, cursor: api.ChatPageCursor): Promise<TranscriptPage>
  ensureHistoryDepth(sessionId: string, messageId?: string, needPrompt?: boolean): Promise<boolean>
  pollSession(sessionId: string): Promise<void>
  /** 不是当前会话、但要它在跑的 run 的事件(审批卡):补加载历史、接上它还在跑的 run。私聊里等你批准的子会话用(审批卡进私聊的卡片堆)。 */
  attachSessionRuns(sessionId: string): Promise<void>
  /** 实时语音通话代跑 Tangu run 用的模型与 agent_config(与 sendMessage 起 run 同一套取法,只读不固化)。 */
  voiceRunParams(sessionId: string, chatCall?: boolean): { modelId: string; agentConfig: AgentConfig }
  /** 选择会话。Space 的被动账本恢复传 revealWorkspace:false,只恢复聊天、不替用户展开 Project。 */
  setActiveId(id: string | null, opts?: { revealWorkspace?: boolean }): void
  setActiveWorkspaceKey(key: string | null): void
  /** 展开/收起一个工作区;open 省略 = 翻转。 */
  toggleOpenWorkspace(key: string, open?: boolean): void
  workspaces(): WorkspaceDescriptor[]
  defaultWorkspace(): WorkspaceDescriptor
  /** here = 这个工作区是**本端**的(侧栏分组的「+」、添加本地项目):桌面上运行位置若停在别的电脑上,先切回这台电脑再建 ——
   *  不然这台电脑的路径会被拿去那台电脑上当项目目录。手机 / 网页版不认这个参数(那里本端 = 云端,没有本机路径)。 */
  createInWorkspace(ws: WorkspaceDescriptor, opts?: { here?: boolean; mode?: string; onPanelCreated?: (id: string) => void }): Promise<void>
  newSession(): Promise<void>
  /** 引擎报来的插件模式(闸关 / 老引擎 = 空)。菜单里的插件行读它。 */
  pluginModes: EnginePluginMode[]
  refreshPluginModes(): Promise<void>
  /** 用一个插件模式另开一条会话(本机、和当前会话同一个项目;mode 随建会话请求原子落库,之后改不了)。 */
  newModeSession(mode: string, panel?: { activeId: string | null; created: (id: string) => void }): Promise<void>
  addLocalWorkspace(): Promise<void>
  /** 从 Git 克隆:弹克隆对话框,克隆成功后把那个文件夹加成项目(同 addLocalWorkspace 的落点)。 */
  cloneGitProject(): Promise<void>
  /** 缺省是用户亲手改名(Historian 此后不再动,清空 = 交还);auto = 发出第一句后的占位标题,不算手动。 */
  renameSession(id: string, title: string, auto?: boolean): Promise<void>
  setSessionEmoji(id: string, emoji: string | null): Promise<boolean>
  archiveSession(id: string, archived: boolean): Promise<void>
  deleteSession(id: string): Promise<void>
  renameWorkspace(ws: WorkspaceDescriptor, name: string): Promise<void>
  /** 把一条会话挪进另一个本地项目文件夹(「进造物」):改 project_path / name + 这条会话的工作目录,两处都落盘才算挪过去。
   *  locked = 私聊 / 独立团队(工作目录被身份锁住)与 Chat 预设(没有本机文件工具);running = 还在跑(agent 正往原目录写);
   *  failed = 保存失败(已回滚并提示)。非 moved 时调用方改为在那个文件夹开新对话。 */
  moveSessionToProject(sessionId: string, dir: string, name: string): Promise<'moved' | 'locked' | 'running' | 'failed'>
  /** deleteFiles = 同时把项目里的 `.tangu/` 移进系统废纸篓(项目文件夹本身不动)。 */
  removeWorkspace(ws: WorkspaceDescriptor, opts?: { deleteFiles?: boolean }): Promise<void>
  /** 删除 Agent(卸载确认框;侧栏 / 名册 / 商店共用):本机引擎整份挪进回收站(返回 trashId,撤销 / 回收站页恢复用),
   *  私聊缺省归档、deleteChats 一并删。失败抛错。 */
  removeAgent(slug: string, opts?: { deleteChats?: boolean }): Promise<{ trashId?: string }>
  /** holdFailed:没发出去的那条留在会话末尾(借 Comma 的失败气泡)并当作「收下了」返回 true —— 只给输入框里手打的那条用;
   *  其余调用方(编辑重发、插件、文档任务……)靠 false 回滚 / 报错,照旧 toast + false。
   *  opts.newTopic:会话有 run 在跑时,这条按「另起话题」插进去(steerRun 带 newTopic,11-08);没在跑就是普通发送。 */
  send(text: string, attachments: Attachment[], workspaceFiles?: Attachment[], skillIds?: string[], mentions?: { priorityAgent?: string; mentionAgents?: string[]; mentionProjects?: Array<{ name: string; path: string }> }, sessionId?: string | null, fromQueue?: boolean, holdFailed?: boolean, opts?: SendOpts): Promise<boolean>
  /** send 的本体;只给 send 用(send 在外面套了「作品卡挪会话」互斥,直接调它会绕过)。 */
  sendNow(text: string, attachments: Attachment[], workspaceFiles?: Attachment[], skillIds?: string[], mentions?: { priorityAgent?: string; mentionAgents?: string[]; mentionProjects?: Array<{ name: string; path: string }> }, sessionId?: string | null, fromQueue?: boolean, holdFailed?: boolean, opts?: SendOpts): Promise<boolean>
  /** 撤回一条等待中的插话(删除/↑取回)。返回消息文本;已注入或来不及则 null(等待区交给事件流收拾)。 */
  /** 撤回一条还没被读到的插话,返回它的文字和附件(撤回方负责放回输入框,附件不能丢);来不及则 null。 */
  withdrawSteer(sessionId: string, msgId: string): Promise<{ text: string; attachments?: Attachment[] } | null>
  /** 「立即插话」:打断当前 run,把等待区消息按序强发。 */
  steerNow(sessionId?: string | null): Promise<void>
  stop(sessionId?: string | null, source?: 'user' | 'automatic'): Promise<boolean>
  /** false = 没重发出去(已回滚并提示)。fromQueue:排队出队时调用,跳过排队判定。 */
  truncateAndResend(fromIndex: number, text: string, attachments: Attachment[], sessionId?: string | null, fromQueue?: boolean, pin?: RetryTarget): Promise<boolean>
  /** /retry:重跑最后一条用户消息。运行中 / 有排队项时排到本轮结束后,点击时锁定原消息。 */
  retry(sessionId?: string | null, pin?: RetryTarget, expectedTail?: string): Promise<boolean>
  /** 「继续生成」:回答因报错 / 额度用完 / 写到输出上限 / 被用户停下而停在半截 → 什么都不删,发一条 <turn_resume> 机器行让模型接着写
   *  (retry / regenerate 是删掉重来)。reason 决定那一行怎么跟模型说停下的原因,缺省 error。
   *  quotaFallback:额度卡上点了「改用 X」,这一次直接走后备。false = 没发出去(在跑 / 发送失败,已 toast)。 */
  continueRun(sessionId?: string | null, opts?: { quotaFallback?: boolean; reason?: TurnResumeReason }): Promise<boolean>
  editUserMessage(messageId: string, newText: string, sessionId?: string | null): void
  regenerate(messageId: string, sessionId?: string | null, opts?: { quotaFallback?: boolean }): void
  /** 返回新分支的会话 id;没建成(没有可分的回答 / 引擎拒绝)= null,已 toast。 */
  branchFromMessage(messageId?: string, sessionId?: string | null): Promise<string | null>
  /** 回退到某条消息的时刻(借 Claude Code rewind):'code'=只回滚 agent 写工具改过的文件,
   *  'conversation'=只截断该消息及之后的对话(原文回填输入框,不自动重发),'both'=两者。 */
  rewindTo(messageId: string, mode: 'code' | 'conversation' | 'both', sessionId?: string | null): Promise<void>
  /** instructions = `/compact <focus>`:本次摘要的一次性关注点(引擎 Additional focus),不落配置。 */
  compact(sessionId?: string | null, instructions?: string, fromQueue?: boolean): Promise<void>
  /** 记下「打开该会话后滚到这条消息」(内容级搜索的命中项);打开会话本身由调用方走既有 onSelect/openSession。
   *  ⚠️ 不在 store 里直接调 openSession:sessionNav 依赖 store,反向 import 会成环。 */
  setJumpTarget(sessionId: string, messageId?: string): void
  clearJumpTarget(): void
  /** false = 没送达(网络 / 超时 / 非 2xx),托盘据此解锁重试;已不在等待(410)也算送达过了。 */
  /** 'gone' = 引擎 410(别处已答 / 过期):卡不再待批,但这一端的决定**没有**被接受 —— 别写「已批准」回执 */
  decideApproval(messageId: string, approvalId: string, action: 'approve' | 'approve_always' | 'approve_site' | 'reject', argsOverride?: Record<string, any>, sessionId?: string | null): Promise<boolean | 'gone'>
  /** 兑现一次询问。返回 false = 没送达(网络/非 2xx)→ 调用方(计划卡)得解锁按钮重试。 */
  answerInquiry(messageId: string, inquiryId: string, answer: string, sessionId?: string | null): Promise<boolean | 'gone'>
  /** Agent Desk:接收 desk_present 事件(白名单校验/静音/档位策略都在这)。 */
  deskPresent(sessionId: string, spec: Record<string, any>): void
  /** Agent Desk:编辑类工具成功后把目标文件自动搬上顶格(host 会话限定)。 */
  deskAutoShow(sessionId: string, toolId: string): void
  /** Agent Desk:编辑参数还在流式生成时把「直播格」搬上顶格(Cursor 式;内容由 LivePane 直接订阅)。 */
  deskLiveSync(sessionId: string, msgId: string, toolId: string, tool: string): void
  /** Agent Desk:清掉顶格残留的直播格(工具失败/未能落盘切换时)。 */
  deskLiveClear(sessionId: string, toolId: string): void
  /** Agent Desk:用户主动点开某文件(TaskSummary「正在编辑」入口):解除静音并上台。 */
  /** view 省略 = 按文件类型自动路由;给了(如 PDF 引用要跳到第 N 页)就照它挂原生视图。 */
  deskShowFile(sessionId: string, path: string, view?: { type: string; params?: Record<string, unknown> }, name?: string): void
  /** Agent Desk:会话模式声明的作品 / 分镜放上来(落位见 deskPlan 的 'mode' 动作)。open = 同时展开 —— 只在用户点了、
   *  或这条会话唯一一次自动展开时给。返回 false = Desk 不收东西(设置里关了 / 被伴随面整块占着),什么都没做;收成卡片时照收,返回 true。 */
  deskShowMode(sessionId: string, view: { type: string; params?: Record<string, unknown> }, opts?: { place?: boolean; keep?: boolean; show?: boolean; open?: boolean }): boolean
  patchDesk(sessionId: string, patch: Partial<DeskState>): void
  /** Agent Desk 摆法动作(手动控制 ▾ / ⋯ / 拖放 / 钉住 / 清空;纯决策在 deskPlan.deskReduce)。立刻落盘。 */
  deskAct(sessionId: string, action: DeskAction): void
  /** Human Desk 动作:放上来(顺带把右边切到 Human Desk)/ 拿掉 / 停止 / 继续看(纯决策在 humanDeskPlan.humanDeskReduce,立刻落盘);
   *  section = 展开态算出的「你在第几节」(内存)。 */
  humanDeskAct(sessionId: string, action: HumanDeskAction | { type: 'section'; section?: HumanDeskState['section'] } | { type: 'agentNews' } | { type: 'tabHere'; here: boolean }): void
  /** 右边展开哪一块(两块共用、一次一块):'agent' / 'human' / null = 都收起。切走 Human Desk 满一分钟自动暂停在看。 */
  setDeskSide(sessionId: string, side: DeskSide): void
  setExecConfig(patch: Pick<AgentConfig, 'execMode' | 'approvalMode' | 'cwd' | 'extraRoots' | 'verifyCommand'>, sessionId?: string | null): void
  /** remember=false:本次切换是「跟随 agent 预设」而非用户主动挑,不动新会话的起步默认。 */
  setSessionModel(modelId: string, sessionId?: string | null, remember?: boolean): void
  setSessionThinking(level: NonNullable<AgentConfig['thinkingLevel']>, sessionId?: string | null, remember?: boolean, ultra?: boolean): void
  /** Fast 档开关(对标 Codex /fast):写会话键 fast,并记成新会话的起步值。 */
  setSessionFast(fast: boolean | 'ultra', sessionId?: string | null): void
  /** 本机某模型的上下文窗口覆盖(tokens;null = 交还自动识别,即缺省上限 272k)。模型菜单「上下文上限」写这里,与设置页
   *  输入框是同一份 modelOverrides;只在本机引擎可用(云端 worker 404)。写完重拉模型列表并作废该模型的 context_info,
   *  进度环当场换分母。失败只 toast。 */
  setModelContextWindow(modelId: string, tokens: number | null): Promise<void>
  setSessionMaxIterations(n: number | null, sessionId?: string | null): void
  setSessionPlanMode(on: boolean, sessionId?: string | null): void
  /** 不开子会话(会话设置,缺省允许):开着时引擎从这个会话的工具表里拿掉 start_session / delegate。 */
  setSessionNoChildSessions(on: boolean, sessionId?: string | null): void
  /** 语音消息(按 agent,单一真源=voice-message 插件设置)。 */
  refreshVoiceMode(slug?: string | null): Promise<void>
  setVoiceMode(slug: string, on: boolean): Promise<void>
  setSessionEngine(engineId: string, sessionId?: string | null): void
  setSessionEngineModel(engineModelId: string, sessionId?: string | null): void
  setSessionGroup(patch: Pick<AgentConfig, 'groupChat' | 'groupAgents' | 'groupTempAgents'>, sessionId?: string | null): void
  /** 私聊(Agent 轨道):拿到/建立该 Agent 或外部引擎的活动私聊会话并并进列表(不切 activeId —— 导航由 sessionNav.openSolo 做)。 */
  ensureSoloSession(kind: 'agent' | 'engine', id: string): Promise<SessionRecord | null>
  /** 私聊「新会话(先总结记忆)」:旧会话归档、新会话进列表;返回新会话与记忆采集状态;活动 run 时返回 null 并提示。 */
  rotateSoloSession(kind: 'agent' | 'engine', id: string): Promise<{ session: SessionRecord; memory: 'queued' | 'skipped' | 'none' } | null>
  /** 把引擎侧建好的会话并进本地列表(去重 + 预填 agent_config);fresh=刚建的空会话才标「历史已加载」,既有会话仍要拉历史与活跃 run。 */
  adoptSession(session: SessionRecord, opts?: { fresh?: boolean }): void
  /** 一次 PUT 合并多个字段(选择条一次操作只发一笔,免得并发整体替换互相冲掉)。 */
  patchSessionConfig(patch: Partial<AgentConfig>, sessionId?: string | null): void
  /** 独立团队(Agent 轨道):定义列表(host-only;云端恒空)。 */
  teams: TeamDef[]
  /** 图片头像团队的 slug → objectURL(同 agentAvatars;refreshTeams 整表重拉)。 */
  teamAvatars: Record<string, string>
  refreshTeams(): Promise<void>
  /** 拿到/建立该团队的活动会话并并进列表(导航由 sessionNav.openTeam 做)。 */
  ensureTeamSession(slug: string): Promise<SessionRecord | null>
  /** 一次性播种源(拍板 ⑬):某会话的**下一次**发送带 groupSeedSessionId(私聊里拉起群聊 → 团队首会话播私聊摘要),发完即清。run 事实,不落库。 */
  seedOnceBySession: Record<string, string>
  setSeedOnce(sessionId: string, fromSessionId: string): void
  selectSessionAgent(slug: string, sessionId?: string | null, extraPatch?: Partial<AgentConfig>): void
  selectNewChatAgent(slug: string): void
  setNewChatWs(ws: WorkspaceDescriptor | null): void
  setNewChatCfg(fn: (c: AgentConfig) => AgentConfig): void
  setSessionMode(p: SessionMode): void
  setNewChatModel(id: string | null): void
  /** 预填聊天框草稿(外部 via-chat 入口的统一接缝);Composer2 消费后自行清空。 */
  setPendingDraft(text: string | null): void
  setPendingShare(share: { text: string; files: File[]; sessionId?: string } | null): void
  /** 取走并清空:返回值只给第一个来取的人。 */
  takePendingShare(): { text: string; files: File[]; sessionId?: string } | null
  /** 把选中文字作为引用交给指定 Chat View；seq 使连续交接同一段文字也会重新触发。 */
  setPendingChatQuote(targetType: string, text: string): void
  /** 只清掉自己消费的那一版，防止较晚的交接被旧 effect 清空。 */
  clearPendingChatQuote(seq: number): void
  /** Composer 消费掉「未送达插话」的回填后清位(per-session)。 */
  clearSteerRestore(sessionId: string): void
  /** 重试一条没发出去的:断在半路(offline)的先查引擎是不是其实收下了,收下了就只把它拉进来、不再发。 */
  retryFailed(sessionId: string, id: string): Promise<void>
  discardFailed(sessionId: string, id: string): void
  appendRefs(refs: ChatRef[]): void
  clearDraftRefs(): void
  /** opts.newTab(⌘/Ctrl 单击文件行)= 强开新标签页,不聚焦已开的同路径页。 */
  setFilePreview(p: PreviewTarget | null, opts?: { newTab?: boolean }): void
  setDetailWsKey(k: string | null): void
  setActiveSpecial(k: SpecialKind | null): void
}

/** 由 stores/appStore.ts 在建 useApp 时调用一次。 */
export function createTanguSlice(set: StoreApi<AppState>['setState'], get: StoreApi<AppState>['getState'], h: TanguSliceDeps): TanguState {
  host = h
  store = { get, set }
  initFirstRun() // 首次运行(遥测 v3)的首启时刻:建 store = 开窗那一刻,早于首启引导(sinceFirstLaunchS 要把引导算进去)
  installDeskSync() // 两扇窗同一条会话的 Desk 摆法经 localStorage 同步
  installHumanDeskSync() // Human Desk 同理(只同步放着的东西、最近放过的、停止)
  return tanguMembers(set, get)
}

/** 焦点那台的目标键(home / unit:<id>)。宿主那边也有一份同样的一行。 */
const focusKey = (): TargetKey => targetKeyOf(focusRef())

/** 换号(onAuthChanged)时 Tangu 这一侧的模块级状态复位:额度提示的去重、已拉过历史的会话集合。 */
export function resetTanguAuthScope(): void {
  quotaCheckBusy = false
  quotaErrorRefreshPending = false
  loadedHistory.clear()
  tailPages.clear()
  expandedHistory.clear()
  historyProtocols.clear()
  historyInflight.clear()
  webHistoryValidator = undefined
}
/** 换号且不是托管模式:中止全部在途 run 的订阅与看门狗(订阅静默退出、不走 endRun)。 */
export function abortAllTanguRuns(): void {
  runAborts.forEach((controller) => controller.abort())
  runAborts.clear()
  subscribedRuns.clear()
  runWatchdogs.forEach((wd) => clearInterval(wd))
  runWatchdogs.clear()
}
/** 换号时收掉开在别的电脑上的那条 run(托管模式下本机会话留着)。 */
export function abortTanguRun(runId: string): void {
  runAborts.get(runId)?.abort()
  runAborts.delete(runId)
  subscribedRuns.delete(runId)
  clearInterval(runWatchdogs.get(runId))
  runWatchdogs.delete(runId)
}

/** 交给宿主 `installTanguSlice` 的那一份(界面热更新 3c,经 activateTangu 的 host.installSlice):store 半身,
 *  加宿主在换号 / 换焦点时要调的复位。这几个动的是本模块的模块级状态(runAborts / loadedHistory …),宿主不能自己静态 import ——
 *  打包版里宿主那份和界面包那份是两份模块,清的会是空表。 */
export const TANGU_SLICE = { create: createTanguSlice, abortAllRuns: abortAllTanguRuns, abortRun: abortTanguRun, resetAuthScope: resetTanguAuthScope }

const tanguMembers = (set: StoreApi<AppState>['setState'], get: StoreApi<AppState>['getState']): TanguState => ({
  sessions: [],
  archivedSessions: [],
  activeId: null,
  activeWorkspaceKey: null,
  openWorkspaceKeys: [],
  agentDefs: [],
  agentAvatars: {},
  defaultAgentSlug: 'xyra',
  newChatWs: null,
  cloudProjects: [],
  channelWorkspaces: [],
  newChatCfg: {},
  newChatModel: null,
  focusModelId: '',
  focusDirs: null,
  sessionMode: loadSessionMode(),
  pendingDraft: null,
  pendingShare: null,
  pendingChatQuote: null,
  draftRefs: null,
  steerPendingBySession: {},
  steerSentBySession: {},
  steerRestoreBySession: {},
  failedBySession: {},
  jumpTarget: null,
  filePreview: null,
  messagesBySession: {},
  historyLoading: {},
  uiRunCheckBySession: {},
  configBySession: {},
  // 上次各会话展示的内容随快照复活("上次展示的东西还展示着");直播格是瞬态,不在快照里
  deskBySession: typeof localStorage !== 'undefined' ? unpackDeskMap(localStorage.getItem(DESK_PERSIST_KEY)) : {},
  // 重启后 Human Desk 收着(展开是每扇窗自己的、不落盘)→ 算你不在场:暂停,展开它才接着看
  humanDeskBySession: typeof localStorage !== 'undefined' ? restoredHumanDesks(localStorage.getItem(HUMAN_DESK_PERSIST_KEY)) : {},
  voiceOnByAgent: {},
  runningBySession: {},
  projectSettingsByPath: {},
  projectIconUrls: {},
  runControlBySession: {},
  stoppingBySession: {},
  groupVoting: {},
  llmRetryBySession: {},
  compactingBySession: {},
  subChatsBySession: {},
  teamWorkBySession: {},
  runStatsBySession: {},
  usageBySession: {},
  ctxInfoBySession: {},
  engineNoticesBySession: {},
  unread: loadUnread(),
  detailWsKey: null,
  activeSpecial: null,

  pushNotice: (text) => {
    const sid = get().activeId
    if (!sid) { get().toast(text); return }
    set((s) => ({
      messagesBySession: {
        ...s.messagesBySession,
        [sid]: [...(s.messagesBySession[sid] || []), {
          id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'system' as const, content: text, status: 'done' as const, timestamp: Date.now(),
        }],
      },
    }))
  },

  patchMessage: (sessionId, messageId, fn) => {
    set((s) => {
      const list = s.messagesBySession[sessionId]
      if (!list) return s
      const i = list.findIndex((m) => m.id === messageId)
      if (i < 0) return s
      const next = list.slice()
      next[i] = fn(next[i])
      return { messagesBySession: { ...s.messagesBySession, [sessionId]: next } }
    })
  },

  reduceEvent: (sessionId, runId, assistantRef, ev) => {
    // 旧订阅迟到的 token/终态不得污染新 run。停止中的终态先保留,等后端 finally 退出确认。
    if (get().runningBySession[sessionId] !== runId) return
    if (get().stoppingBySession[sessionId] === runId && (ev.type === 'done' || ev.type === 'error')) {
      stopTerminals.set(runId, { assistantId: assistantRef.current, event: ev })
      return
    }
    const t = get().tr
    const { patchMessage } = get()
    const pl = ev.payload || {}
    const rs = get().runStatsBySession[sessionId]
    if (rs?.runId === runId) {
      const nextRs = stepRunStats(rs, ev, Date.now())
      if (nextRs !== rs) set((s) => ({ runStatsBySession: { ...s.runStatsBySession, [sessionId]: nextRs } }))
    }
    const assistantId = assistantRef.current
    const targetOf = targetOfFor(get, sessionId, () => assistantRef.current)
    // 团队成员的审批 / 询问在等 → Team Desk 与状态条上标「等待审批」;兑现后回到工作中(只动已登记的成员)。
    const setTeamStatus = (sid: string, slug: string, status: 'waiting' | 'working'): void => set((s) => {
      const cur = s.teamWorkBySession[sid]
      if (!cur?.[slug] || (status === 'working' && cur[slug].status !== 'waiting')) return {}
      return { teamWorkBySession: { ...s.teamWorkBySession, [sid]: { ...cur, [slug]: { ...cur[slug], status } } } }
    })
    // 重试 / 等网提示自清:只认「流恢复了」(token / 推理 / 工具调用)和 run 终态(done / error);重发的 llm_call 与
    // llm_network_back 在 status 分支里撤,run 收尾 endRun 兜底撤。等待期间来的无关事件(如回答了先前挂起的提问 →
    // inquiry_result)不撤:引擎每段等待只报一次,撤了就不会再出现。
    if (RETRY_BANNER_CLEARERS.has(ev.type) && get().llmRetryBySession[sessionId]) {
      set((s) => ({ llmRetryBySession: { ...s.llmRetryBySession, [sessionId]: undefined } }))
    }
    const upsertSubChat = (id: string, fn: (s: SubChat) => SubChat, init?: Partial<SubChat>) => {
      set((s) => {
        const list = s.subChatsBySession[sessionId] || []
        const idx = list.findIndex((x) => x.id === id)
        if (idx < 0) {
          const base: SubChat = { id, kind: 'subagent', title: id.slice(0, 8), streaming: true, segs: [], ...init }
          return { subChatsBySession: { ...s.subChatsBySession, [sessionId]: [...list, fn(base)] } }
        }
        const next = list.slice()
        next[idx] = fn(next[idx])
        return { subChatsBySession: { ...s.subChatsBySession, [sessionId]: next } }
      })
    }
    switch (ev.type) {
      case 'token':
        patchMessage(sessionId, assistantId, (m) => {
          // 单条正文软上限:超长正文 + markdown 重渲染会持续吃渲染进程内存(白屏 OOM 诱因之一)。
          if (m.content.length >= MAX_MSG_CHARS) return m // 已达上限,停止累积(后端仍完整落库)
          // ponytail: 顺序段用原始 delta;极长消息 capContent 后 segments 文字或略长于 content——罕见且已降级,不特殊处理。
          // 首帧到达:清掉等待实况(live 只在没有任何帧时存在,这里的条件展开让常态 token 零开销)
          return { ...m, content: capContent(m.content + (pl.delta || '')), segments: pushTextSeg(m.segments, pl.delta || ''), ...endThink(m), ...(m.live ? { live: undefined } : {}) }
        })
        break
      case 'reasoning':
        patchMessage(sessionId, assistantId, (m) => ({ ...m, reasoning: (m.reasoning || '') + (pl.delta || ''), reasoningSince: m.reasoningSince ?? Date.now(), ...(m.live ? { live: undefined } : {}) }))
        break
      case 'system_prompt':
        patchMessage(sessionId, assistantId, (m) => ({ ...m, systemPrompt: pl.content || '' }))
        break
      case 'tool_stream':
        patchMessage(sessionId, assistantId, (m) => {
          const evs = (m.toolEvents || []).slice()
          const i = evs.findIndex((tt) => tt.id === pl.id)
          if (i >= 0) { evs[i] = { ...evs[i], arguments: (evs[i].arguments || '') + (pl.delta || '') }; return { ...m, toolEvents: evs, ...(m.live ? { live: undefined } : {}) } }
          evs.push({ id: pl.id, name: pl.name || 'tool', arguments: pl.delta || '', done: false })
          return { ...m, toolEvents: evs, segments: pushToolSeg(m.segments, pl.id), ...endThink(m), ...(m.live ? { live: undefined } : {}) }
        })
        // Agent Desk 直播:编辑参数还在流式生成就上台(state 只动上台/路径就位两次,内容 LivePane 自己订)。
        if (pl.name && DESK_EDIT_TOOLS.has(String(pl.name))) get().deskLiveSync(sessionId, assistantId, String(pl.id), String(pl.name))
        // 「Tangu 正在改这篇」(评审 G3-05):目标路径一完整流出来就登记进归属账本的提示区(不参与归属认领),
        // 打开着这篇的编辑器据此挂一个不阻塞的胶囊。登记过就不再每个 delta 重扫参数。
        if (pl.name && DESK_EDIT_TOOLS.has(String(pl.name)) && !host.agentWriteKnown(String(pl.id))) {
          const ev = (get().messagesBySession[sessionId] || []).find((m) => m.id === assistantId)?.toolEvents?.find((tt) => tt.id === pl.id)
          const raw = extractStreamingString(ev?.arguments || '', 'path')
          if (raw?.done) {
            const cfg = get().configBySession[sessionId] || {}
            const abs = resolveDeskPath(raw.value, cfg.cwd || get().sessions.find((x) => x.id === sessionId)?.project_path || undefined)
            if (abs) host.noteAgentWriteLive(String(pl.id), abs)
          }
        }
        break
      case 'tool_call':
        if (pl.name === 'generate_image') { track('image.generate', 1, pl.id ? String(pl.id) : undefined); host.act('image.generate') }
        // 使用指南「让 Tangu 操作电脑」:电脑操作插件(首方)的两个动作工具。ponytail: 写死了工具名(引擎的 tool_call 不带来源插件);
        // 引擎给 tool_call 补上所属插件 id 后改成按 id 认。只计数,不碰审批 —— 审批那边照旧不认插件工具名
        if (pl.name === 'act_ui' || pl.name === 'jev_ui') track('computer.use', 1, pl.id ? String(pl.id) : undefined)
        // 写类工具记进归属账本(G3-03):编辑器回灌时据此认出「这是 Tangu 改的」。cwd 口径同 deskAutoShow。
        if (pl.name && AGENT_WRITE_TOOLS.has(String(pl.name))) {
          const cfg = get().configBySession[sessionId] || {}
          const cwd = cfg.cwd || get().sessions.find((x) => x.id === sessionId)?.project_path || undefined
          host.noteAgentWriteStart(String(pl.id), agentWriteChecks(String(pl.name), typeof pl.arguments === 'string' ? pl.arguments : JSON.stringify(pl.arguments ?? {}), cwd))
        }
        patchMessage(sessionId, assistantId, (m) => {
          if (pl.name === BROWSER_TOOL && m.operation?.runId !== runId) m = { ...m, operation: { runId } }
          const evs = (m.toolEvents || []).slice()
          const i = evs.findIndex((tt) => tt.id === pl.id)
          // inflight: undefined —— 历史里的占位(断在半截)这会儿在线接上了,别再画成「被打断」
          const item = { id: pl.id, name: pl.name, arguments: pl.arguments, done: false, startedAt: pl.startedAt, parallelGroup: pl.parallelGroup, inflight: undefined }
          if (i >= 0) { evs[i] = { ...evs[i], ...item }; return { ...m, toolEvents: evs, ...endThink(m), ...(m.live ? { live: undefined } : {}) } }
          evs.push(item)
          return { ...m, toolEvents: evs, segments: pushToolSeg(m.segments, pl.id), ...endThink(m), ...(m.live ? { live: undefined } : {}) }
        })
        break
      case 'tool_result': {
        // 挂起的调用(审批托盘)在用户拍板后才出真结果,那时 run 早切到了后面的段 —— 按工具 id 找回它所在的消息。
        const list = get().messagesBySession[sessionId] || []
        const owner = list.find((m) => m.id === assistantId)?.toolEvents?.some((tt) => tt.id === pl.id)
          ? assistantId
          : [...list].reverse().find((m) => m.toolEvents?.some((tt) => tt.id === pl.id))?.id ?? assistantId
        let liveSketch = ''
        let savedEdit = false
        patchMessage(sessionId, owner, (m) => {
          const evs = (m.toolEvents || []).slice()
          const i = evs.findIndex((tt) => tt.id === pl.id)
          if (i >= 0) {
            evs[i] = {
              ...evs[i], result: String(pl.result ?? ''), isError: !!pl.isError, done: true, inflight: undefined, // 真结果到了:占位作废
              startedAt: pl.startedAt ?? evs[i].startedAt, elapsedMs: pl.elapsedMs, outputChars: pl.outputChars,
              parallelGroup: pl.parallelGroup ?? evs[i].parallelGroup, artifactPath: pl.artifactPath,
              parked: pl.parked === true || undefined,
              masked: Array.isArray(pl.masked) && pl.masked.length ? pl.masked : undefined,
              sources: sourcesFromMetadata(evs[i].name || pl.name, pl.metadata),
              ...tableResultMeta(evs[i].name || pl.name, pl.metadata),
            } as ToolEventWithInflight
            // sketch 完成即上卡(挂 tool_result 不挂 tool_call:引擎尺寸闸拒掉的不画;callId 去重防 SSE 重放双画)
            const sk = sketchFromToolEvent(evs[i])
            if (sk && !(m.sketches || []).some((s) => s.callId === sk.callId)) {
              liveSketch = sk.callId
              savedEdit = !sk.html
              return { ...m, toolEvents: evs, sketches: [...(m.sketches || []), sk] }
            }
          }
          return { ...m, toolEvents: evs }
        })
        // 渲染回执(#1089):本窗口发起、没在停止的 run 里新画出的卡,从此回报画没画成(历史回放不走这条,不回报)
        if (liveSketch && uiActionOwnedRuns.has(runId) && !stoppedRuns.has(runId) && typeof markLiveSketch === 'function' && typeof sketchReceiptKey === 'function') markLiveSketch(sketchReceiptKey(`${sessionId}:${owner}`, liveSketch), { runId, sessionId, callId: liveSketch }, savedEdit) // 键与 EditorialMessage 给卡的 stateScope(会话:消息)同形
        host.noteAgentWriteEnd(String(pl.id), !pl.isError) // 归属账本:成功 → 宽限期;失败 → 立即撤销(不是写类工具的 id 查不到,无操作)
        if (!pl.isError) get().deskAutoShow(sessionId, String(pl.id)) // 成功:磁盘真身顶格(覆盖直播格)
        // 插件结果卡片声明落点 desk 的:直播到达这一刻进 Desk 一次(按需加载:卡片模块拉着插件宿主,store 不静态引它)
        if (!pl.isError && !pl.parked) void import('../../components/PluginToolCard').then((m) => m.placeLiveToolCard(sessionId, String(pl.id))).catch(() => {})
        const call = list.find((m) => m.id === owner)?.toolEvents?.find((tt) => tt.id === pl.id)
        if (call?.name === 'intelligent_ui' && !call.done && !pl.isError && !pl.parked) {
          assistantRef.liveCards?.add(uiArrivalKey(sessionId, owner, call.id))
        }
        // 动过小组件的工具回来 → 卡片区 / 仪表盘 / 主页上同一张原件重读
        if (!pl.isError) void import('../../services/widgetClient').then((m) => m.noteToolResult(call?.name)).catch(() => {})
        get().deskLiveClear(sessionId, String(pl.id)) // 失败/未切换成功的直播格残留在此清场(成功路径上是 no-op)
        break
      }
      case 'display_file':
        patchMessage(sessionId, assistantId, (m) => ({
          ...m, displayFiles: [...(m.displayFiles || []), { name: pl.name, mime: pl.mime, path: pl.path, dataUrl: pl.dataUrl, ...(pl.sha256 ? { sha256: pl.sha256 } : {}), ...(pl.source ? { source: pl.source } : {}), ...(pl.note ? { note: pl.note } : {}) }],
        }))
        break
      case 'desk_present':
        if (isAutoLiveView(pl, get().messagesBySession[sessionId]?.find(m => m.id === assistantId))) {
          patchMessage(sessionId, assistantId, m => ({
            ...m, operation: { ...(m.operation?.runId === runId ? m.operation : {}), runId, computer: true },
          }))
          break
        }
        get().deskPresent(sessionId, pl)
        break
      // desk_screenshot:引擎在等一张图 —— 截 Desk 面板回传(懒加载防 store↔views 循环依赖)。
      case 'ui_cmd': {
        // 界面动作(set_ui_setting / run_ui_command)。三道闸,缺一个都会在真实网络下出错:
        //  G2 归属 —— 非本窗口发起的一律不执行,**也不回执**(回了等于替别的窗口答,引擎会把
        //             「没人执行」误判成成功)。
        //  G3 去重 —— 云端至少一次投递会把同一条 ui_cmd 送两遍(见 uiActionDoneAcks 头注)。
        //  先占后做 —— 标记必须在 await 之前落,否则两条重复事件会在动态 import 期间双双穿过。
        // 每个出口都记进 diag.uiActionLog(含被闸拦掉的):静默丢弃正是导出日志最该照出来的那格。
        const ackId = typeof pl.ackId === 'string' ? pl.ackId : ''
        const req = pl.kind === 'setting'
          ? { kind: 'setting', key: String(pl.key ?? ''), value: String(pl.value ?? '') }
          : { kind: 'command', id: String(pl.id ?? ''), args: pl.args }
        const drop = !ackId ? 'no-ackId' : !uiActionOwnedRuns.has(runId) ? 'not-owner' : uiActionDoneAcks.has(ackId) ? 'duplicate' : ''
        if (drop) { host.recordUiAction({ runId, ackId, ...req, drop }); break }
        if (uiActionDoneAcks.size >= MAX_DONE_ACKS) uiActionDoneAcks.clear()
        uiActionDoneAcks.add(ackId)
        const target = targetForSession(sessionId) // run 的回执打到会话所在的引擎(S4:绑定表;未绑 = home)
        void (async () => {
          const [{ applyUiSetting, runAgentCommand, readUiValues }, { sendUiAck }] = await Promise.all([
            host.loadAgentCommands(),
            import('../../services/agentRunService'),
          ])
          // ⚠️ await 之后必须**重查**:安卓 WebView 挂起超过 8s、或用户按了停止,这条事件仍会在
          //    恢复后落地。不重查 = 引擎早已报失败/run 已结束,界面却在几十秒后自己动了一下
          //    (Codex 评审 P1-4)。
          if (stoppedRuns.has(runId) || !uiActionOwnedRuns.has(runId)) { host.recordUiAction({ runId, ackId, ...req, drop: 'stopped' }); return }
          const r = pl.kind === 'setting'
            ? await applyUiSetting(pl.key, pl.value)
            : await runAgentCommand(pl.id, pl.args && typeof pl.args === 'object' ? pl.args : undefined)
          // 回执带全份设置新值(在 setter 落地**之后**读):引擎据此刷新 run 内快照,同 run 里再 list 才是新值。
          // pending(setter 没在时限内落地)就不带:那一刻读到的还是旧值,写进引擎等于把病换个出口再犯一次。
          const ack = await sendUiAck(target, runId, ackId, { ok: r.ok, error: r.error, state: r.state, ...('result' in r && r.result ? { result: r.result } : {}), ...(r.pending ? {} : { settings: readUiValues() }) })
          host.recordUiAction({ runId, ackId, ...req, ok: r.ok, error: r.error, state: r.state, ack })
        })().catch((e) => { host.recordUiAction({ runId, ackId, ...req, drop: 'exception', error: String((e as Error)?.message || e) }) /* 动态 import 失败也不该炸掉事件流,引擎会超时兜住 */ })
        break
      }
      case 'client_cmd': {
        // 客户端动作(phone_* 工具,契约 tangu-agent/docs/phone-control.md §3.1)。与 ui_cmd 共用 G2 / G3,
        // 但**只转交给能力面、JS 永不回执**:claim / result 由原生自己发,引擎的 pending 表才是唯一权威。
        // 这几道闸只是早筛(省一次注定 410 的 claim);漏过去的重放 / 伪造由原生 claim 兜底。
        //  - 被闸拦掉也不回执:回了等于替别的窗口/设备作答(同 ui_cmd G2 的理由)。
        //  - 全程同步、没有 await,所以 stopped 在这里查一次就够;⚠️ 将来在转交前加 await 必须补重查。
        // diag 只记 ns 与闸名,**绝不记 body**(可能含短信正文;引擎侧 [client-cmd] 日志同样不写载荷)。
        const ackId = typeof pl.ackId === 'string' ? pl.ackId : ''
        const ns = typeof pl.ns === 'string' ? pl.ns : ''
        const body = typeof pl.body === 'string' ? pl.body : ''
        const via = uiActionOwnedRuns.get(runId)
        const surface = ns ? host.getClientSurface(ns) : undefined
        const drop = !ackId ? 'no-ackId' : !ns || !body ? 'invalid'
          : !via ? 'not-owner' : uiActionDoneAcks.has(ackId) ? 'duplicate'
          : ns === 'phone' && via !== 'phone' && via !== 'cloud' ? 'unsupported-target'
          : stoppedRuns.has(runId) ? 'stopped' : !surface ? 'no-surface' : ''
        const rec = { runId, ackId, kind: 'client', id: ns }
        if (drop || !surface) { host.recordUiAction({ ...rec, drop }); break }
        if (uiActionDoneAcks.size >= MAX_DONE_ACKS) uiActionDoneAcks.clear()
        uiActionDoneAcks.add(ackId)
        host.recordUiAction(rec)
        const fail = (e: unknown) => host.recordUiAction({ ...rec, drop: 'exception', error: String((e as Error)?.message || e) })
        // 能力面抛错(同步或异步)不许炸掉事件流;引擎那侧 claim 超时自会兜住。
        try { void Promise.resolve(surface.exec({ runId, ackId, body, ...(ns === 'phone' && via === 'phone' ? { local: true } : {}) })).catch(fail) } catch (e) { fail(e) }
        break
      }
      case 'desk_capture_request':
        if (pl.shotId) {
          void import('../../views/chat2/deskCapture').then((m) => m.answerDeskCapture(String(pl.runId || runId), sessionId, String(pl.shotId)))
        }
        break
      case 'approval_request': {
        // reason 白名单清洗:审批事件会持久化重放,一条畸形 payload 不清洗 = 每次渲染都炸(同 context_info 纪律)
        const reason = sanitizeApprovalReason(pl.reason)
        const remote = sanitizeApprovalRemote(pl.remote) // P1-K1:远程会话来源(同样白名单清洗)
        const previewI18n = sanitizeApprovalPreviewI18n(pl.previewI18n) // 散文类预览的结构化版(卡上按界面语言渲染)
        const browser = sanitizeApprovalBrowser(pl.browser) // 12-07 按网站放行:动作落在用户自己的浏览器标签上
        const addon = sanitizeApprovalAddon(pl.addon) // 工具来自拓展:卡上写来路
        const table = parseTableApproval(pl.table) // 改多维表:逐行列出
        // 落点:团队成员的转发事件带 messageId(它本次激活的占位气泡)与子 runId;普通 run 落当前气泡(群聊里首位发言人的占位已被改名成持久 id,
        // 用闭包常量 assistantId 会落到一条不存在的消息上 —— 一律走 ref.current)。
        patchMessage(sessionId, targetOf(pl), (m) => ({
          ...m, live: undefined, work: m.work ? { ...m.work, waiting: true } : m.work,
          approvals: [...(m.approvals || []), { approvalId: pl.approvalId, runId: String(pl.runId || runId), name: pl.name, arguments: pl.arguments, preview: pl.preview || '', ...(previewI18n ? { previewI18n } : {}), status: 'pending' as const, ...(reason ? { reason } : {}), ...(remote ? { remote } : {}), ...(pl.localOnly === true ? { localOnly: true } : {}) /* P1-K3 */, ...(browser ? { browser } : {}), ...(addon ? { addon } : {}), ...(table ? { table } : {}), ...(typeof pl.toolCallId === 'string' ? { toolCallId: pl.toolCallId } : {}) }],
        }))
        if (typeof pl.agentSlug === 'string') setTeamStatus(sessionId, pl.agentSlug, 'waiting')
        break
      }
      case 'approval_result': {
        // 挂起的审批(托盘 run)拍板时 run 往往已切到后面的段:按 approvalId 找回挂着它的消息,否则卡会一直留在托盘里(Codex 09-27)
        const owner = (get().messagesBySession[sessionId] || []).find((m) => m.approvals?.some((a) => a.approvalId === pl.approvalId))?.id ?? targetOf(pl)
        patchMessage(sessionId, owner, (m) => ({
          ...m, work: m.work ? { ...m.work, waiting: false } : m.work,
          // P1-K3:by = 谁答的(白名单清洗);卡片收起时写「在 X 上」
          approvals: (m.approvals || []).map((a) => { if (a.approvalId !== pl.approvalId) return a; const answeredBy = sanitizeAnswerBy(pl.by); return { ...a, status: pl.action === 'reject' ? ('rejected' as const) : ('approved' as const), ...(answeredBy ? { answeredBy } : {}) } }),
        }))
        if (typeof pl.agentSlug === 'string') setTeamStatus(sessionId, pl.agentSlug, 'working')
        break
      }
      case 'session_title':
        // Historian 在 run 起点只凭用户消息出了标题 → 不等 done 后 6s 那次刷新。
        void get().refreshSessions(get().cfg).catch(() => {})
        break
      case 'session_created': {
        // 私聊里 @项目派遣(start_project_session):引擎在项目里建了一条可见会话 → 刷新列表 + 提示(侧栏没有轮询)。
        // nested = start_session 开的子会话:左栏挂在本会话下面、对话里有子会话块,不弹提示。
        void get().refreshSessions(get().cfg).catch(() => {})
        if (!pl.nested) get().toast(get().tr('appstore.dispatchStarted', { name: String(pl.projectName || pl.projectPath || '') }))
        break
      }
      case 'inquiry_request': {
        const inq = {
          inquiryId: pl.inquiryId, runId: String(pl.runId || runId), question: pl.question || '',
          options: Array.isArray(pl.options) ? pl.options : [], status: 'pending' as const,
          // kind='plan' → 渲染专属计划卡(批准 / 编辑后批准 / 打回);未知值当通用问答。
          ...(pl.kind === 'plan' ? { kind: 'plan' as const } : {}),
          ...(pl.allowFreeText === false ? { allowFreeText: false as const } : {}),
        }
        const gref = assistantRef as GroupRef
        if (gref.group && gref.groupEnded) {
          const id = `grp-inq-${pl.inquiryId}`
          gref.current = id
          gref.reuseNext = true
          set((s) => ({
            messagesBySession: {
              ...s.messagesBySession,
              [sessionId]: [...(s.messagesBySession[sessionId] || []), {
                id, role: 'assistant' as const, content: '', status: 'done' as const, timestamp: Date.now(),
                agentId: '__host__', agentName: t('group.host'), agentColor: groupColor('__host__'), inquiries: [inq],
              }],
            },
          }))
        } else {
          patchMessage(sessionId, targetOf(pl), (m) => ({ ...m, work: m.work ? { ...m.work, waiting: true } : m.work, inquiries: [...(m.inquiries || []), inq] }))
          if (typeof pl.agentSlug === 'string') setTeamStatus(sessionId, pl.agentSlug, 'waiting')
        }
        break
      }
      case 'inquiry_result':
        // 挂起的提问(托盘 run,10-23)答的时候 run 往往已切到后面的段:按 inquiryId 找回挂着它的消息(同 approval_result)
        patchMessage(sessionId, (get().messagesBySession[sessionId] || []).find((m) => m.inquiries?.some((q) => q.inquiryId === pl.inquiryId))?.id ?? targetOf(pl), (m) => ({
          ...m, work: m.work ? { ...m.work, waiting: false } : m.work,
          inquiries: (m.inquiries || []).map((q) => { if (q.inquiryId !== pl.inquiryId) return q; const answeredBy = sanitizeAnswerBy(pl.by); return { ...q, status: 'answered' as const, answer: String(pl.answer ?? ''), ...(answeredBy ? { answeredBy } : {}) } }), // P1-K3
        }))
        if (typeof pl.agentSlug === 'string') setTeamStatus(sessionId, pl.agentSlug, 'working')
        break
      case 'plan':
        patchMessage(sessionId, assistantId, (m) => ({ ...m, planProposal: String(pl.plan || '') }))
        break
      case 'todo':
        patchMessage(sessionId, assistantId, (m) => ({ ...m, todos: Array.isArray(pl.todos) ? pl.todos : [] }))
        break
      case 'plan_approved':
        set((s) => ({ configBySession: { ...s.configBySession, [sessionId]: { ...(s.configBySession[sessionId] || {}), planMode: false } } }))
        // 「批准,自动开始执行」:本 run 收尾(done)后自动发起执行(本轮工具集已冻结只读,执行必须是新 run)。
        if (pl.auto) planAutoStart.add(runId)
        if (pl.file) get().toast(t('app.planArchived', { file: pl.file }))
        break
      case 'session_config_changed': {
        // agent 经 update_session_settings 改了会话模型 / 思考档:引擎已落库,这里只同步本地缓存。
        // 不同步 = 下一次 run 仍按 store 里的旧值起跑(sendMessage 读 sessions[].model_id / configBySession),把引擎刚写的值盖回去。
        // 只读不写(引擎已写,再写一次会和用户并发改互踩);不动全局默认 cfg.modelId —— agent 改一个会话不该顺手改掉用户新会话的默认模型。
        // 载荷可能是回放的旧值 → 不直接套,读引擎现值再对账;按会话串行(连改两次不互踩),send 起跑前会等它落地。
        const sid = typeof pl.sessionId === 'string' && pl.sessionId ? pl.sessionId : sessionId
        const modelId = typeof pl.modelId === 'string' ? pl.modelId.trim() : ''
        const level = THINKING_LEVELS.find((lv) => lv === pl.thinkingLevel)
        queueAgentConfigSync(sid, { modelId: modelId || undefined, thinkingLevel: level })
        break
      }
      case 'app_settings_changed':
        // agent 经 update_app_settings 改了本机 config.json(引擎已落盘)。这里缓存着那份配置:界面显示、朗读开关,
        // 以及随每次 run 透传的默认 / 识图模型 —— 不重读,界面是旧值,下一次 run 还会把旧的识图模型带过去盖住新值。
        // 事件存库、重新订阅会回放 → 只当「去重读一次」的信号,载荷不落地(重读是幂等的)。
        reloadDesktopConfig()
        break
      case 'team_output': {
        const row = pl.message
        if (!row?.id || row.role !== 'model') break
        const msg = recordToUi(row, () => ({ slug: row.agent_slug, color: groupColor(row.agent_slug) }))
        set((s) => {
          const list = s.messagesBySession[sessionId] || []
          if (list.some((m) => m.id === msg.id)) return {}
          return { messagesBySession: { ...s.messagesBySession, [sessionId]: [...list, msg] } }
        })
        break
      }
      case 'group_speaker': {
        const ref = assistantRef as GroupRef
        ref.group = true
        const slug = String(pl.slug || '')
        const name = agentName(get().agentDefs.find((a) => a.slug === slug)) || String(pl.name || slug)
        const round = Number(pl.round) || 0
        const color = groupColor(slug)
        // 用后端下发的持久 uuid 作气泡 id → 与落库行对齐,轮询/重载按 id 合并不再产生重复。旧后端无 messageId 时回退合成 id。
        const mid = String(pl.messageId || '') || `grp-${slug}-${round}-${Date.now()}`
        if (pl.phase === 'start') {
          const wasFirst = !ref.groupSeen
          ref.reuseNext = false
          ref.groupSeen = true
          ref.current = mid
          set((s) => {
            const list = s.messagesBySession[sessionId] || []
            // 并行团队:team_member start 已经按同一个 messageId 建了占位气泡 → 只把指针指过去,不再建第二条。
            const existing = list.find((m) => m.id === mid)
            if (existing) {
              // Runtime placeholders have no position in the public transcript until they speak.
              if (!existing.work) return {}
              return { messagesBySession: { ...s.messagesBySession, [sessionId]: [
                ...list.filter((m) => m.id !== mid), { ...existing, work: undefined, timestamp: Date.now() },
              ] } }
            }
            // 首位发言人:把 run 占位气泡(assistantId)就地改成持久 uuid 并盖发言人身份(保留已有内容);
            // 其余发言人:各自追加一条以持久 uuid 为 id 的气泡。id 对齐落库行 → 轮询/重载不产生重复。
            if (wasFirst) {
              const idx = list.findIndex((m) => m.id === assistantId)
              if (idx >= 0) {
                const next = list.slice()
                next[idx] = { ...next[idx], id: mid, status: 'streaming', agentId: slug, agentName: name, agentColor: color, groupRound: round }
                return { messagesBySession: { ...s.messagesBySession, [sessionId]: next } }
              }
            }
            return { messagesBySession: { ...s.messagesBySession, [sessionId]: [...list, { id: mid, role: 'assistant' as const, content: '', status: 'streaming' as const, timestamp: Date.now(), agentId: slug, agentName: name, agentColor: color, groupRound: round }] } }
          })
        } else if (pl.phase === 'end') {
          // 并行团队:成员的发言不再逐 token 流进团队 run,end 带正文 → 这里整段落进气泡(老引擎不带 text 时正文已由 token 填好)。
          const raw = typeof pl.text === 'string' ? pl.text : ''
          const { text, done } = raw ? splitDoneMark(raw) : { text: '', done: false }
          // 旧引擎不带 messageId:start / end 各合成一次 id 对不上 → 按当前发言人指针落,否则气泡永远 streaming(Codex 09-16 r4 #9)。
          patchMessage(sessionId, pl.messageId ? mid : ref.current, (m) => ({ ...m, status: 'done', work: undefined, ...(raw ? { content: capContent(text), segments: pushTextSeg(undefined, text), teamDone: done, revealAt: m.revealAt || (m.status === 'streaming' ? Date.now() : undefined) } : {}) }))
        }
        break
      }
      case 'team_member': {
        // 并行团队:成员本次激活的起止(方案 §6.4)。start → 按发言的持久 id 建一条占位气泡(首位成员收养 run 占位),正文等 group_speaker end;
        // end reason=failed → 占位气泡标错;done 的正文由 group_speaker end 填。同时维护 Team Desk 的成员表。
        const ref = assistantRef as GroupRef
        const slug = String(pl.slug || '')
        const name = agentName(get().agentDefs.find((a) => a.slug === slug)) || String(pl.name || slug)
        const mid = String(pl.messageId || '')
        if (pl.phase === 'start' && mid) {
          const wasFirst = !ref.groupSeen
          ref.group = true; ref.groupSeen = true; ref.reuseNext = false; ref.current = mid
          set((s) => {
            const list = s.messagesBySession[sessionId] || []
            // 已有同 id 的气泡(重放 / 迟到事件)不再建;唯一例外是「首位成员收养 run 占位」且引擎把占位 id 当作发言 id(老引擎 / 单测夹具)。
            if (list.some((m) => m.id === mid) && !(wasFirst && mid === assistantId)) return {}
            const bubble = { id: mid, role: 'assistant' as const, content: '', status: 'streaming' as const, timestamp: Date.now(), agentId: slug, agentName: name, agentColor: groupColor(slug), groupRound: Number(pl.cycle) || 0, work: { activity: String(pl.task || '') } }
            const idx = wasFirst ? list.findIndex((m) => m.id === assistantId) : -1
            const next = idx >= 0 ? list.map((m, i) => (i === idx ? { ...m, ...bubble } : m)) : [...list, bubble]
            return { messagesBySession: { ...s.messagesBySession, [sessionId]: next } }
          })
        } else if (pl.phase === 'end' && mid && pl.reason === 'done') {
          set((s) => ({ messagesBySession: { ...s.messagesBySession, [sessionId]: (s.messagesBySession[sessionId] || [])
            .filter((m) => m.id !== mid || m.content.trim() || m.approvals?.length || m.inquiries?.length)
            .map((m) => m.id === mid ? { ...m, work: undefined, status: 'done' as const } : m),
          } }))
        } else if (pl.phase === 'end' && mid && pl.reason === 'failed') {
          patchMessage(sessionId, mid, (m) => ({ ...m, status: 'error', work: undefined, error: String(pl.error || 'activation failed') }))
        } else if (pl.phase === 'end' && mid && pl.reason === 'aborted') {
          patchMessage(sessionId, mid, (m) => ({ ...m, status: 'stopped', work: undefined }))
        }
        // S4:成员这次的工作会话在团队会话那台上 → 路由跟它走;撞上本端会话 / 别处的 id(R-16)不收,留原来那条
        const reported = pl.phase === 'start' ? String(pl.sessionId || '') : ''
        const memberSid = reported && inheritChildRows([{ sessionId: reported }], sessionId).length ? reported : ''
        set((s) => {
          const cur = s.teamWorkBySession[sessionId] || {}
          const prev = cur[slug] || { slug, name, status: 'idle' as const, since: Date.now() }
          const next = pl.phase === 'start'
            ? { ...prev, name, sessionId: String(memberSid || prev.sessionId || ''), runId: String(pl.runId || ''), messageId: mid, status: 'working' as const, task: String(pl.task || ''), activity: undefined, since: Date.now() }
            : { ...prev, name, runId: String(pl.runId || prev.runId || ''), messageId: mid || prev.messageId, status: (pl.reason === 'failed' ? 'failed' : pl.reason === 'aborted' ? 'idle' : 'done') as TeamWorkMember['status'], activity: undefined, since: Date.now() }
          return { teamWorkBySession: { ...s.teamWorkBySession, [sessionId]: { ...cur, [slug]: next } } }
        })
        break
      }
      case 'team_activity': {
        // 成员子 run 的一次工具调用 → 占位气泡与 Team Desk 上的一行动态(过程 token 不进团队 run)。
        const slug = String(pl.slug || '')
        const activity = `${String(pl.tool || '')}${pl.argsPreview ? ' ' + String(pl.argsPreview).slice(0, 80) : ''}`
        // tool 单列:activity 在 start 时是任务句子,状态推导(agentStatus)不能从文案里猜工具名。
        if (pl.messageId) patchMessage(sessionId, String(pl.messageId), (m) => (m.work ? { ...m, work: { ...m.work, activity, tool: String(pl.tool || '') || undefined } } : m))
        set((s) => {
          const cur = s.teamWorkBySession[sessionId] || {}
          if (!cur[slug]) return {}
          return { teamWorkBySession: { ...s.teamWorkBySession, [sessionId]: { ...cur, [slug]: { ...cur[slug], activity } } } }
        })
        break
      }
      case 'group_summary': {
        const id = String(pl.messageId || '')
        if (!id || !pl.text) break
        set((s) => ({ messagesBySession: { ...s.messagesBySession, [sessionId]: [
          ...(s.messagesBySession[sessionId] || []).filter((m) => m.id !== id),
          { id, role: 'assistant', content: String(pl.text), status: 'done', timestamp: Date.now(), teamSummary: true },
        ] } }))
        break
      }
      case 'group_voting':
        set((s) => ({ groupVoting: { ...s.groupVoting, [sessionId]: true } }))
        break
      case 'group_vote': {
        set((s) => ({ groupVoting: { ...s.groupVoting, [sessionId]: false } }))
        const votes = Array.isArray(pl.votes) ? pl.votes : []
        set((s) => ({
          messagesBySession: { ...s.messagesBySession, [sessionId]: [...(s.messagesBySession[sessionId] || []), {
            id: `vote-${pl.round}-${Date.now()}`, role: 'system', content: '', status: 'done', timestamp: Date.now(),
            groupVote: { round: Number(pl.round) || 0, endCount: Number(pl.endCount) || 0, total: Number(pl.total) || votes.length, votes },
          }] },
        }))
        break
      }
      case 'group_ended': {
        (assistantRef as GroupRef).groupEnded = true
        set((s) => {
          const cur = s.teamWorkBySession[sessionId]
          if (!cur) return {}
          const next = Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, { ...v, status: v.status === 'failed' ? v.status : ('idle' as const), activity: undefined }]))
          return { teamWorkBySession: { ...s.teamWorkBySession, [sessionId]: next } }
        })
        const reasonMap: Record<string, string> = {
          done: t('group.ended.done'), settled: t('group.ended.settled'), vote: t('group.ended.vote'), max_rounds: t('group.ended.maxRounds'), cost_limit: t('group.ended.costLimit'), quota: t('group.ended.quota'),
        }
        const reason = reasonMap[String(pl.reason)] || t('group.ended.default')
        set((s) => ({
          messagesBySession: { ...s.messagesBySession, [sessionId]: [...(s.messagesBySession[sessionId] || []), {
            id: `ended-${Date.now()}`, role: 'system', content: t('group.ended.line', { rounds: Number(pl.rounds) || 0, reason }), status: 'done', timestamp: Date.now(),
          }] },
        }))
        break
      }
      case 'usage': {
        // C-5:带 phase 的是后台调用(压缩/子代理/脑暴/判官)的用量,prompt 是它自己那一小段上下文,
        // 不是主对话的——放进去上下文进度条会在每次 delegate/脑暴/压缩时塌成子代理的体量。
        // (后台事件刻意不带 total/costTotal/costLimit,故 live 与成本闸本就不受影响,只需拦这一处。)
        if (pl.phase) break
        // 成本闸预警(H3):越过上限 80% 的那一刻提示一次(runCost 是引擎发的绝对值,新 run 从小
        // 值重来,阈值判断天然按 run 复位,无需另存旗标)。
        const prev = get().usageBySession[sessionId]
        const runCost = pl.costTotal != null ? Number(pl.costTotal) : prev?.runCost
        const costLimit = pl.costLimit != null ? Number(pl.costLimit) : prev?.costLimit
        if (
          runCost != null && costLimit != null && costLimit > 0 &&
          runCost >= costLimit * 0.8 && (prev?.runCost == null || prev.runCost < costLimit * 0.8)
        ) {
          // 落进产生事件的那个会话(勿用 pushNotice:它追加到 activeId,后台会话的警告会错挂到用户正看的会话)
          set((s) => ({
            messagesBySession: { ...s.messagesBySession, [sessionId]: [...(s.messagesBySession[sessionId] || []), {
              id: `costwarn-${runId}-${ev.seq}`, role: 'system', content: get().tr('cost.nearCap', { used: Math.round(runCost).toLocaleString(), limit: costLimit.toLocaleString() }), status: 'done', timestamp: Date.now(),
            }] },
          }))
        }
        set((s) => {
          const u = s.usageBySession[sessionId] || { ctx: 0, base: 0, live: 0 }
          return { usageBySession: { ...s.usageBySession, [sessionId]: { ...u, ctx: pl.prompt || u.ctx, live: pl.total || u.live, runCost, costLimit } } }
        })
        break
      }
      case 'turn_boundary': {
        const newId = pl.newAssistantId
        const users: Array<{ id: string; content: string; make?: ComposerMake }> = Array.isArray(pl.userMessages) ? pl.userMessages : []
        // 附件随注入迁移(Codex 评审 #2):turn_boundary 刻意只带 id/content(附件可达数 MB,不过 SSE),
        // 附件从等待区条目上就地合并进新用户消息;引擎落库时存了 attachments,刷新后两边一致。
        const pendAtt = new Map((get().steerPendingBySession[sessionId] || [])
          .filter((p) => p.attachments?.length).map((p) => [p.id, p.attachments!] as const))
        const pendMake = new Map((get().steerPendingBySession[sessionId] || []).map((p) => [p.id, p.make] as const))
        // 注入达成:这些消息离开 steer 等待区(下方 additions 负责把它们插进对话)。
        if (users.length) {
          const injected = new Set(users.map((u) => u.id))
          set((s) => ({ steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: (s.steerPendingBySession[sessionId] || []).filter((p) => !injected.has(p.id)) } }))
        }
        set((s) => {
          const list = s.messagesBySession[sessionId] || []
          const have = new Set(list.map((m) => m.id))
          // 后端 finalizedAssistantId 与乐观/恢复气泡 id 不一致时,回退到当前正在累积的 assistantRef,
          // 否则那条气泡会被孤立(永远「思考中」)且新段无身份退回「TANGU」。
          // 并行团队:首批成员还没 settle 时 lastMessageId 为空 → 事件不带 finalizedAssistantId;此时绝不能拿当前占位气泡当「已收尾」
          // 去标完成 / 删除(它可能正承载审批卡,删了子 run 就永久等人;Codex 09-16 r4 #3)。团队模式下只信明确的 id。
          const grp = !!(assistantRef as GroupRef).group
          const finalizedId = have.has(pl.finalizedAssistantId) ? pl.finalizedAssistantId : grp ? '' : assistantRef.current
          const prevSeg = list.find((m) => m.id === finalizedId)
          const keep = (m: UiMessage): boolean => !!m.work || (m.approvals || []).some((a) => a.status === 'pending') || (m.inquiries || []).some((q) => q.status === 'pending')
          // 任务清单挪进新段(不抄):旧段原来各留一份快照,一轮插两次话就多出两行像卡住的「2/4 …」
          const carryTodos = !!(newId && newId !== finalizedId && prevSeg?.todos?.length)
          const operation = !grp && newId && newId !== finalizedId && prevSeg
            ? nextReplyOperation(prevSeg, runId) : undefined
          const next = list
            .map((m) => (carryTodos && m.id === finalizedId ? { ...m, todos: undefined } : m))
            .map((m) => (finalizedId && m.id === finalizedId && !m.work ? {
              ...m, ...(operation && { operation: undefined }), content: capContent(pl.finalizedContent || m.content), status: 'done' as const, ...endThink(m),
              toolEvents: m.toolEvents?.map((tool) => !tool.done && tool.startedAt == null
                ? { ...tool, done: true, isError: true, result: translate('appstore.steerDiscardedCall') } : tool),
            } : m))
            .filter((m) => !(finalizedId && m.id === finalizedId && !m.content.trim() && !(m.toolEvents?.length) && !keep(m)))
          const additions: UiMessage[] = []
          for (const u of users) if (!have.has(u.id)) additions.push({ id: u.id, role: 'user', content: u.content, attachments: pendAtt.get(u.id), ...((u.make ?? pendMake.get(u.id)) ? { make: u.make ?? pendMake.get(u.id) } : {}), status: 'done', timestamp: Date.now() })
          // 任务清单跟着当前段走:跑着转圈、停在这段报「已停止」;旧段不留快照(上面已拿走)
          if (newId && !have.has(newId)) additions.push({ id: newId, role: 'assistant', content: '', status: 'streaming', timestamp: Date.now() + 1, agentId: prevSeg?.agentId, agentName: prevSeg?.agentName, ...(operation && { operation }), ...(carryTodos ? { todos: prevSeg!.todos } : {}) })
          // 回放(重开 / pollSession 接上在跑的 run)时新段已经在历史里了:引擎边跑边落库,那一行带着做到一半的正文 / 占位结果,
          // 接下来回放的 token 会再拼一遍 —— 清成空的在跑气泡,由回放重建。只清从历史来的(不是 streaming):在线时新段 id 不会事先存在,
          // 团队成员那种事先摆好的在跑占位不动
          // 新段已在历史里(重连回放):清单同样挪过去;它自己落库时写过清单(历史重建出来的)就用它自己的
          const replayed = newId && have.has(newId) ? next.map((m) => (m.id === newId && m.role === 'assistant' ? {
            ...(m.status !== 'streaming' ? replayRow(m) : m), ...(operation && { operation }), ...(carryTodos && m.todos === undefined ? { todos: prevSeg!.todos } : {}),
          } : m)) : next
          return { messagesBySession: { ...s.messagesBySession, [sessionId]: [...replayed, ...additions] } }
        })
        if (users.length) set((s) => touchSessionActivity(s, sessionId))
        if (newId) assistantRef.current = newId
        break
      }
      case 'done':
        if (assistantRef.liveCards && !pl.refused) publishUIArrivals(assistantRef.liveCards)
        clearEngineNotices(set, sessionId)
        set((s) => ({ messagesBySession: { ...s.messagesBySession, [sessionId]: (s.messagesBySession[sessionId] || []).map((m) =>
          m.compaction?.runId === runId && m.compaction.status === 'running'
            ? { ...m, content: get().tr('ctx.compaction.failed'), compaction: { ...m.compaction, status: 'failed' as const, skippable: false } } : m) } }))
        patchMessage(sessionId, assistantId, (m) => {
          // 新引擎带 toolOffsets:终稿说了算(空串也算 —— 被丢弃的流式正文不许回填),顺序段一并收敛(见 settleSegments)。
          const settled = Array.isArray(pl.toolOffsets) && typeof pl.content === 'string'
          const content = capContent(settled ? pl.content : (pl.content || m.content))
          return {
            ...m, content, status: 'done' as const, live: undefined, ...endThink(m),
            ...(pl.delivery?.v === 1 && pl.delivery.finalMessageId === assistantId && { delivery: pl.delivery }),
            ...(settled ? { segments: settleSegments(content, m.segments, m.toolEvents, pl.toolOffsets) ?? m.segments } : {}),
            // 写到输出上限:引擎自动接过一次 / 接过还停在半句(只在这次 done 上,重载即无,同「已停止」)
            truncated: pl.truncated === true ? true : undefined,
            lengthResumed: pl.lengthResumed === true ? true : undefined,
            approvals: (m.approvals || []).map((a) => (a.status === 'pending' ? { ...a, status: 'expired' as const } : a)),
            inquiries: (m.inquiries || []).map((q) => (q.status === 'pending' ? { ...q, status: 'expired' as const } : q)),
            // 安全审核拦下:流出来的那截正文已被上面的终稿换掉,思考一并清掉(引擎也不落库)
            ...(pl.refused === true ? { refused: true, reasoning: undefined } : {}),
          }
        })
        set((s) => touchSessionActivity(s, sessionId))
        // 自动朗读:仅当前活跃会话的新完成回复(历史加载走 loadSessionHistory 不经本 reducer,无误触发)。
        // 每次 done 实时拉 config 而非用 store 缓存:设置模态开着改的开关/音色立即生效(store 副本只在关模态时刷新)。
        // The call already reads this reply sentence by sentence.
        if (sessionId === get().activeId && window.tangu?.getConfig && sessionCallMode(sessionId) !== 'chat') {
          void window.tangu.getConfig().then((raw) => {
            const st = get()
            const dc = effectiveTtsConfig(raw, st.modelsResp, !!st.authInfo?.loggedIn && st.authInfo.tokenValid !== false)
            if (!dc?.ttsAutoSpeak || !dc?.ttsModelId) return
            const msg = (st.messagesBySession[sessionId] || []).find((m) => m.id === assistantId)
            // 摘掉自动化建议围栏再念:手动朗读走的是 EditorialMessage 传来的 body,这里不摘就会
            // 把「forsion-suggest」和反引号念出来 —— 同一条消息两个入口读出两样东西。
            const spoken = msg?.content ? splitSuggestions(msg.content, { kinds: ['suggest', 'task', 'creation'] }).text : ''
            if (spoken.trim()) {
              speakMessage(homeTarget(), dc, assistantId, spoken).catch((e: any) => {
                if (e?.message !== 'EMPTY') get().toast(get().tr('tts.failed', { e: e?.message || e }), true)
              })
            }
          }).catch(() => {})
        }
        set((s) => {
          const u = s.usageBySession[sessionId]
          if (!u) return s
          return { usageBySession: { ...s.usageBySession, [sessionId]: { ctx: u.ctx, base: u.base + u.live, live: 0 } } }
        })
        {
          // 计划「批准并自动开始」:**先**消费本 run 的标记(endRun 会兜底清掉一切终结 run 的标记),
          // 再 endRun 清 running,最后发 kickoff(此刻无活跃 run → 正常起新 run 而非误走 steer)。
          // kickoff 也走排队:endRun 按先后执行排队项,排在用户先前排的 /compact 等之后,不与它们抢跑。
          const autoKick = planAutoStart.delete(runId)
          expireRunPrompts(set, sessionId, runId)
          if (autoKick) queueAfterRun(set, sessionId, { text: t('plan.autoKickoff') })
          noteRunEnd(get(), sessionId, runId, 'done')
          endRun(set, get, sessionId, runId)
        }
        refreshRunQuota()
        setTimeout(() => { void get().refreshSessions(get().cfg).catch(() => {}) }, 6000)
        // 输入建议(默认关):不看是不是眼前这个会话 —— 这一轮跑着的时候切走了,回来也该有那一句。
        // 后面还排着要接着跑的,只作废旧的那句。
        if (!get().runningBySession[sessionId] && !queueBusy(get(), sessionId)) void requestSuggestion(sessionId, runId)
        else clearSuggestion(sessionId)
        break
      case 'error': {
        clearEngineNotices(set, sessionId)
        // 不是用户按停的中断(退出 / 更新 / 引擎重启 / 换账号,中断任务续跑方案 B):引擎带 interrupted:<原因>。
        // 不当用户停下(不画「⏹ 已停止」+「继续生成」)、也不当失败(不画红色失败行):气泡安静收住,
        // 没等到结果的工具调用记成「结果未知」;引擎重启后会补一行说明原因 / 自动接着做(pollSession 拉回来)。
        const interrupted = isInterruptReason(pl.interrupted) ? pl.interrupted : pl.error === 'interrupted' ? null : undefined
        const quiet = interrupted !== undefined
        const aborted = !!pl.aborted || quiet
        set((s) => ({ messagesBySession: { ...s.messagesBySession, [sessionId]: (s.messagesBySession[sessionId] || []).map((m) =>
          m.compaction?.runId === runId && m.compaction.status === 'running'
            ? { ...m, content: get().tr(aborted ? 'ctx.compaction.aborted' : 'ctx.compaction.failed'), compaction: { ...m.compaction, status: aborted ? 'aborted' as const : 'failed' as const, skippable: false } } : m) } }))
        patchMessage(sessionId, assistantId, (m) => ({
          ...m, ...settleErrorText(m, pl), live: undefined, ...endThink(m),
          status: aborted ? ('stopped' as const) : ('error' as const),
          error: quiet ? interruptedRunError(interrupted) : aborted ? undefined : (pl.error || 'error'),
          // 引擎给失败归的类(限流 / 额度 / 登录 / 网络 / 上下文 / 其他):按它出文案,原文收进「看原文」。旧引擎不带 → 按原文认
          ...(!quiet && !aborted && isRunErrorKind(pl.errorKind) ? { errorKind: pl.errorKind } : {}),
          ...(quiet ? { toolEvents: markUnfinishedInflight(m.toolEvents) } : {}),
          approvals: (m.approvals || []).map((a) => (a.status === 'pending' ? { ...a, status: 'expired' as const } : a)),
          inquiries: (m.inquiries || []).map((q) => (q.status === 'pending' ? { ...q, status: 'expired' as const } : q)),
        }))
        expireRunPrompts(set, sessionId, runId)
        noteRunEnd(get(), sessionId, runId, pl.aborted ? 'aborted' : 'error', pl.aborted ? undefined : String(pl.error || ''))
        const session = get().sessions.find(x => x.id === sessionId)
        const cfg = get().configBySession[sessionId] ?? session?.agent_config
        const failedTask = !aborted && !cfg?.soloAgentSlug && !cfg?.soloEngineId && !(session && isDmTaskRow(session))
        endRun(set, get, sessionId, runId) // planAutoStart 的作废清理在 endRun 里统一做(含 stop/看门狗路径)
        if (!aborted) {
          // 引擎先发这条事件、后写失败状态,稍后再取原因;头一次没赶上(库忙、请求失败)还有一次
          for (const ms of [1500, 6000]) setTimeout(() => { void get().refreshSessions(get().cfg).catch(() => {}) }, ms)
          // endRun 按 activeId(最后打开的会话)判要不要记未读,切去别的 Space 或离开窗口它都不变:人不在眼前时补记
          const watched = typeof document !== 'undefined' && !document.hidden && document.hasFocus() && sessionOnScreen(sessionId)
          if (failedTask && !watched && !get().unread.has(sessionId)) {
            const unread = new Set(get().unread).add(sessionId)
            saveUnread(unread)
            set({ unread })
          }
        }
        clearSuggestion(sessionId)
        if (!aborted && typeof pl.error === 'string' && /\btoken_quota_exceeded\b/i.test(pl.error)) {
          refreshRunQuota(true)
        }
        // 外部引擎的当前模型缺 API key:提示叫用户去模型菜单里换一个(或先去引擎那边登录)。菜单里那份清单启动后只取一次,
        // 记下它可能过时了:用户登录之后再打开模型菜单,就让引擎重新探测(这时当场取没用:多半还没登录)。
        if (!aborted && isEngineModelNoApiKey(pl.error)) {
          const cfg = sessionConfigBaseOf(get(), sessionId)
          get().ensureEngineCaps(cfg?.engineId || cfg?.soloEngineId, 'stale') // 私聊会话两样都存着,以防只剩身份键
        }
        // 托管模式下 token 过期不会让本地端点 401,而是表现为 run 出错(后端→云端 401)。做一次真实 whoami 复检,
        // 仅确认凭证已失效才提示重登录(避免把模型/网络错误误判为过期)。
        if (!aborted && get().authInfo?.loggedIn) {
          void window.tangu?.authStatus?.()
            .then((a) => { if (a?.loggedIn && a.tokenValid === false) get().handleAuthExpired() })
            .catch(() => {})
        }
        break
      }
      case 'subchat': {
        const id = String(pl.id || '')
        const kind = pl.kind === 'discussion' ? 'discussion' : 'subagent'
        if (id) upsertSubChat(id, (s) => ({ ...s, kind, title: pl.title || s.title, runId: pl.runId || s.runId, sessionId: pl.sessionId || s.sessionId }), { kind, title: pl.title, runId: pl.runId, sessionId: pl.sessionId })
        break
      }
      case 'subagent': {
        const id = String(pl.subId || '')
        if (!id) break
        const child = get().subChatsBySession[sessionId]?.find((x) => x.id === id)
        const childId = String(pl.sessionId || child?.sessionId || '')
        if (childId) {
          // 续用时同一 subId 再跑一轮:start 带这一轮自己的 messageId,否则新内容会流进上一轮的气泡。
          const mid = String(pl.messageId || child?.messageId || `delegate:${childId}`)
          set((state) => {
            const messages = state.messagesBySession[childId] || []
            if (messages.some((m) => m.id === mid)) return {}
            const followUp: UiMessage[] = pl.userMessageId ? [{ id: String(pl.userMessageId), role: 'user', content: String(pl.task || ''), status: 'done', timestamp: Date.now() }] : []
            return { messagesBySession: { ...state.messagesBySession, [childId]: [...messages, ...followUp, { id: mid, role: 'assistant', content: '', status: 'streaming', timestamp: Date.now(), agentName: pl.label || child?.title }] } }
          })
          // These events belong to the parent run; a child has no independent run until a follow-up.
          if (pl.phase === 'token') patchMessage(childId, mid, (m) => ({ ...m, content: capContent(m.content + (pl.delta || '')), segments: pushTextSeg(m.segments, pl.delta || ''), status: 'streaming' }))
          if (pl.phase === 'reasoning') patchMessage(childId, mid, (m) => ({ ...m, reasoning: (m.reasoning || '') + (pl.delta || ''), status: 'streaming' }))
          if (pl.phase === 'tool_stream') patchMessage(childId, mid, (m) => {
            const events = [...(m.toolEvents || [])]
            const index = events.findIndex((tool) => tool.id === pl.id)
            if (index >= 0) events[index] = { ...events[index], arguments: (events[index].arguments || '') + (pl.delta || '') }
            else events.push({ id: pl.id, name: pl.name || 'tool', arguments: pl.delta || '', done: false })
            return { ...m, toolEvents: events, segments: pushToolSeg(m.segments, pl.id) }
          })
          if (pl.phase === 'tool') {
            const toolId = String(pl.id || `tool:${ev.seq}`)
            patchMessage(childId, mid, (m) => ({ ...m, toolEvents: [...(m.toolEvents || []).filter((v) => v.id !== toolId), { id: toolId, name: String(pl.name), arguments: pl.args, result: pl.preview, isError: !!pl.isError, done: true }], segments: pushToolSeg(m.segments, toolId) }))
          }
          if (pl.phase === 'done') patchMessage(childId, mid, (m) => ({ ...m, status: pl.error ? 'error' : 'done', error: pl.error }))
        }
        if (pl.phase === 'token' && pl.delta) upsertSubChat(id, (s) => appendSubText(s, String(pl.delta)))
        else if (pl.phase === 'tool') upsertSubChat(id, (s) => ({ ...s, segs: [...s.segs, { t: 'tool', name: String(pl.name || ''), args: pl.args, preview: pl.preview, error: !!pl.isError }] }))
        else if (pl.phase === 'start') upsertSubChat(id, (s) => ({ ...s, title: pl.label || s.title, streaming: true, messageId: pl.messageId || s.messageId, ...(pl.model ? { model: String(pl.model), thinking: pl.thinking, toolCallId: pl.toolCallId } : {}), segs: pl.userMessageId ? [...s.segs, { t: 'text', text: '' }] : s.segs }), { kind: 'subagent', title: pl.label }) // 续用另起一段,没调工具时两轮回答不拼在一起
        else if (pl.phase === 'done') upsertSubChat(id, (s) => ({ ...s, streaming: false }))
        break
      }
      case 'status':
        if (pl.state === 'queued' || pl.state === 'running') {
          patchMessage(sessionId, assistantId, m => {
            if (pl.state === 'running') return m.live?.phase === 'queued' ? { ...m, live: undefined } : m
            return m.live?.phase === 'queued' ? m : { ...m, live: { phase: 'queued', since: Date.now() } }
          })
        }
        // 外部引擎的提示(融合插件:DSH 的审批在工作台里等着):进审批托盘;clear 撤掉。事件会回放,入口再洗一遍
        if (pl.phase === 'engine_notice') {
          const notice = pl.notice && typeof pl.notice.id === 'string' ? pl.notice : null
          if (!notice) break
          set((s) => {
            const rest = (s.engineNoticesBySession[sessionId] || []).filter((x) => x.id !== notice.id)
            const clean = notice.clear === true ? null : cleanEngineNotice(notice)
            const next = clean ? [...rest, clean] : rest
            return { engineNoticesBySession: { ...s.engineNoticesBySession, [sessionId]: next } }
          })
          break
        }
        // context 视图数据(H5/H8/B2):整包存下,ctx 环弹层渲染
        if (pl.phase === 'context_info') {
          set((s) => ({ ctxInfoBySession: { ...s.ctxInfoBySession, [sessionId]: {
            ctxWindow: Number(pl.ctxWindow) || 0,
            ctxWindowSource: String(pl.ctxWindowSource || 'default'),
            ...(Number(pl.ctxWindowMax) > 0 ? { ctxWindowMax: Number(pl.ctxWindowMax) } : {}),
            ...(pl.ultra === true ? { ultra: true } : {}),
            // 元素级清洗:事件会持久化重放,一条畸形 payload 不清洗=每次渲染都炸(弹层在 ErrorBoundary 外)
            sections: (Array.isArray(pl.sections) ? pl.sections : [])
              .filter((it: any) => it && typeof it === 'object')
              .map((it: any) => ({ k: String(it.k ?? ''), tokens: Number(it.tokens) || 0 })),
            files: (Array.isArray(pl.files) ? pl.files : []).filter((f: any): f is string => typeof f === 'string'),
            filesTruncated: !!pl.filesTruncated,
            historyCount: Number(pl.historyCount) || 0,
            historyTokens: Number(pl.historyTokens) || 0,
            ...(pl.compactionEnabled !== false && Number(pl.compactAt) > 0 ? { compactAt: Number(pl.compactAt) } : {}),
            // 白名单:版本漂移下未知档位会在 ModelPill 渲染成原始 i18n 键,按本 reducer 的清洗纪律挡在入口
            ...(THINKING_LEVELS.includes(pl.thinkingRequested) ? { thinkingRequested: pl.thinkingRequested } : {}),
            ...(THINKING_LEVELS.includes(pl.thinkingEffective) ? { thinkingEffective: pl.thinkingEffective } : {}),
            ...(Number(pl.maxIterations) > 0 ? { maxIterations: Number(pl.maxIterations) } : {}),
            ...(['session', 'agent', 'default', 'automation', 'muse'].includes(pl.maxIterationsSource) ? { maxIterationsSource: pl.maxIterationsSource } : {}),
            ...(typeof pl.modelId === 'string' && pl.modelId ? { modelId: pl.modelId } : {}),
          } } }))
          break
        }
        // 压缩后的占用:引擎紧跟 'compacted' 发一条 compaction_budget(压缩后的估算)。不接它,进度环要等压缩后那次
        // 模型调用**整轮跑完**才来 usage ——「已压缩」提示出来了、环还停在压缩前(09-20)。实测:估 13379,随后 usage 12722。
        // changed=false = 摘要了但没变小(保留段本身就超线),环不动;下一条 usage 照常用实测值校正。
        if (pl.phase === 'compaction_budget') {
          if (pl.changed && Number(pl.afterTokens) > 0) set((s) => ({ usageBySession: { ...s.usageBySession, [sessionId]: { ...(s.usageBySession[sessionId] || { base: 0, live: 0 }), ctx: Number(pl.afterTokens) } } }))
          break
        }
        // New engines give each summary an identity. Start is visible immediately; terminal
        // events replace this same line, and replay cannot resurrect an already settled action.
        if (typeof pl.operationId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(pl.operationId) &&
          ['compacting', 'compacted', 'compaction_skipped', 'compaction_failed'].includes(pl.phase)) {
          const id = `compaction-${runId}-${pl.operationId}`
          const reason = pl.reason === 'idle' || pl.reason === 'overflow' ? pl.reason : 'threshold'
          const state = pl.phase === 'compacting' ? 'running' : pl.phase === 'compacted' ? 'completed'
            : pl.phase === 'compaction_skipped' ? 'skipped' : pl.aborted ? 'aborted' : 'failed'
          const line = state === 'running' ? get().tr(reason === 'idle' ? 'ctx.compacting.idle' : 'ctx.compacting.required', { n: Number(pl.idleMinutes) || 60 })
            : state === 'skipped' ? get().tr('ctx.compaction.skipped')
              : state === 'aborted' ? get().tr('ctx.compaction.aborted')
                : state === 'failed' ? get().tr(pl.continuing === true ? 'ctx.compaction.failedContinue' : 'ctx.compaction.failed')
                  : Number(pl.trimmed) > 0 ? get().tr('ctx.compacted.trimmed', { n: Number(pl.trimmed) })
                    : pl.fallback ? get().tr('ctx.compacted.auto', { saved: (Number(pl.savedChars) || 0).toLocaleString() })
                      : get().tr(reason === 'idle' ? 'ctx.compacted.idle' : reason === 'overflow' ? 'ctx.compacted.overflow' : 'ctx.compacted.forced')
          set((s) => {
            const messages = s.messagesBySession[sessionId] || []
            const old = messages.find((m) => m.id === id)
            if (old?.compaction && old.compaction.status !== 'running') return {}
            const message: UiMessage = {
              id, role: 'system', content: line, status: 'done', timestamp: old?.timestamp ?? Date.now(),
              compaction: { runId, operationId: pl.operationId, reason, status: state,
                skippable: state === 'running' && reason === 'idle' && pl.skippable === true,
                ...(reason === 'idle' ? { idleMinutes: Number(pl.idleMinutes) || 60 } : {}),
                ...(pl.continuing === true ? { continuing: true } : {}),
              },
            }
            return { messagesBySession: { ...s.messagesBySession, [sessionId]: old ? messages.map((m) => m.id === id ? message : m) : [...messages, message] } }
          })
          break
        }
        // 自动压缩提示(H4):此前 ctx% 突然回落零提示,与手动 /compact 的明确回执反差。
        // 只认 'compacted'(forced 路径先发 'compacting' 再发 'compacted',避免一次压缩两条)。
        // context_over_budget(10-26):压缩后仍超成本封顶,引擎按模型真实窗口照发 —— 说一句费用会更高,每 run 一次。
        if (pl.phase === 'compacted' || pl.phase === 'context_over_budget') {
          // forced+fallback = 摘要失败退回机械折叠 → 用机械折叠措辞,不许谎称「已生成摘要」;trimmed = 兜底丢了最早的几条;
          // reason=overflow = 上游拒收超长输入后压缩重试(09-15),措辞说明这一轮重发过。
          const line = pl.phase === 'context_over_budget'
            ? get().tr('ctx.overBudget', { budget: (Number(pl.budgetTokens) || 0).toLocaleString() })
            : Number(pl.trimmed) > 0
              ? get().tr('ctx.compacted.trimmed', { n: Number(pl.trimmed) })
              : pl.forced && !pl.fallback
                ? pl.reason === 'idle' ? get().tr('ctx.compacted.idle', { n: Number(pl.idleMinutes) || 60 }) : get().tr(pl.reason === 'overflow' ? 'ctx.compacted.overflow' : 'ctx.compacted.forced')
                : get().tr('ctx.compacted.auto', { saved: (Number(pl.savedChars) || 0).toLocaleString() })
          set((s) => ({
            messagesBySession: { ...s.messagesBySession, [sessionId]: [...(s.messagesBySession[sessionId] || []), {
              // id 掺 seq(per-run 单调):中流断线恢复会 iteration-1 重进同一迭代号,纯 iteration 会撞 React key
              id: `compacted-${runId}-${ev.seq}`, role: 'system', content: line, status: 'done', timestamp: Date.now(),
            }] },
          }))
          break
        }
        // 主模型没有图像输入:工具截图 / 附件图先交给辅助模型转成文字,一步可以是几十秒(10-07 反馈 dbb04870:
        // observe_ui 之后 36s 没有任何事件,界面不动,用户以为卡死)。start 落 live、done 清掉;这一行不受「等待详情」开关管。
        if (pl.phase === 'describing_images') {
          patchMessage(sessionId, assistantId, (m) => (pl.stage === 'done'
            ? (m.live?.phase === 'describing' ? { ...m, live: undefined } : m)
            : { ...m, live: { phase: 'describing' as const, since: Date.now(), images: Math.max(1, Number(pl.count) || 1) } }))
          break
        }
        // 模型调用等待实况:sending(正在上传上下文)→ accepted(已送达,等首帧)。首帧/工具/结束即清(见 token 等分支)。
        // since 续用上一条(重试后引擎重发 sending 不归零):用户看到的是「这次调用总共等了多久」。
        if (pl.phase === 'llm_call') {
          // 重发了:「几秒后重试」的倒计时和「网络已断开」都已过时,不能挂到首帧(llm_network_back 漏了也兜住)
          if (get().llmRetryBySession[sessionId]) {
            set((s) => ({ llmRetryBySession: { ...s.llmRetryBySession, [sessionId]: undefined } }))
          }
          patchMessage(sessionId, assistantId, (m) => ({
            ...m,
            live: {
              phase: pl.stage === 'accepted' ? ('accepted' as const) : ('sending' as const),
              since: m.live?.phase === 'queued' ? Date.now() : m.live?.since ?? Date.now(),
              ...(Number(pl.bytes) > 0 ? { bytes: Number(pl.bytes) } : {}),
              ...(pl.uploadMs != null && Number(pl.uploadMs) >= 0 ? { uploadMs: Number(pl.uploadMs) } : {}),
            },
          }))
          break
        }
        // 这一轮换了模型(额度用完接力 / 服务端停用):回答前面画「改用了」那一行
        if (pl.phase === 'model_fallback' && pl.to) {
          patchMessage(sessionId, assistantId, (m) => ({ ...m, fallback: {
            to: String(pl.to), ...(pl.toName ? { toName: String(pl.toName) } : {}), ...(pl.from ? { from: String(pl.from) } : {}),
            ...(pl.reason ? { reason: String(pl.reason) } : {}), ...(Number(pl.resetsAt) > 0 ? { resetsAt: Number(pl.resetsAt) } : {}),
          } }))
          break
        }
        // 引擎的其余 status(generating 进度等)对桌面 UI 无用,只取网络重试 / 等网提示。
        if (pl.phase === 'llm_retry') {
          set((s) => ({
            llmRetryBySession: {
              ...s.llmRetryBySession,
              [sessionId]: {
                phase: 'retry',
                attempt: Number(pl.attempt) || 1, max: Number(pl.max) || 0,
                waitMs: Number(pl.waitMs) || 0, error: pl.error ? String(pl.error) : undefined,
                ...(pl.overload === true ? { overload: true } : {}),
              },
            },
          }))
        }
        // 断网:引擎停下等网(不扣次数、最长 30 分钟),网回来在同一轮接着发
        if (pl.phase === 'llm_wait_network') {
          set((s) => ({
            llmRetryBySession: {
              ...s.llmRetryBySession,
              [sessionId]: {
                phase: 'wait_network', attempt: 0, max: 0, waitMs: 0,
                since: Number(pl.since) || Date.now(), error: pl.error ? String(pl.error) : undefined,
              },
            },
          }))
        }
        // 通道闸排队(引擎 llm/channelGate.ts):同一通道撞了限流整体暂停 / 同时在飞的请求到了上限。发出时 llm_call 撤掉。
        if (pl.phase === 'llm_queue') {
          set((s) => ({
            llmRetryBySession: {
              ...s.llmRetryBySession,
              [sessionId]: {
                phase: 'queue', attempt: 0, max: 0, waitMs: Number(pl.waitMs) || 0, since: Date.now(),
                reason: pl.reason === 'rate_limit' ? 'rate_limit' : 'busy', ...(Number(pl.limit) > 0 ? { limit: Number(pl.limit) } : {}),
              },
            },
          }))
        }
        if (pl.phase === 'llm_network_back' && get().llmRetryBySession[sessionId]) {
          set((s) => ({ llmRetryBySession: { ...s.llmRetryBySession, [sessionId]: undefined } }))
        }
        break
      default: break
    }
  },

  subscribeRun: (sessionId, runId, assistantId, fresh = false) => {
    if (subscribedRuns.has(runId)) return
    subscribedRuns.add(runId)
    clearSuggestion(sessionId) // 输入建议只活到下一轮起跑;在这里作废,不看这个会话的输入框此刻挂没挂着
    cancelQuotaReminder(sessionId) // 这个会话又跑了一轮(重试 / 接着聊 / 别的窗口发的):「到时提醒我」挂的那一轮已不是最后失败的那轮
    const ac = new AbortController()
    runAborts.set(runId, ac)
    // Reattaching to an existing run starts at seq 0. A resumed stream has no
    // reliable live boundary either, even when transport deduplication hides the rewind.
    const assistantRef = { current: assistantId, liveCards: fresh ? new Set<string>() : undefined }
    const replay = () => { assistantRef.liveCards = undefined }
    let lastSeq = 0
    const events = createRunEventBatch((ev) => get().reduceEvent(sessionId, runId, assistantRef, ev))
    const closeEvents = () => events.close()
    ac.signal.addEventListener('abort', closeEvents, { once: true })
    set((s) => {
      // 起点 = 紧挨着的触发用户消息时间:发送时就是此刻,刷新重挂时是库里那条的时间(否则会从重挂那一刻重新计时)。
      // 前面不是用户消息(Muse/自动化触发)→ 退到助手消息自己的时间(库里那条 ≈ run 开始;新补的占位 = 此刻)。
      // ponytail: 团队 run 的占位 id 不落库,重挂时只能从此刻算;引擎 runs 列表没有起始时间,要准得让引擎补字段。
      const list = s.messagesBySession[sessionId] || []
      const i = list.findIndex((m) => m.id === assistantId)
      const prev = list[i - 1]
      const now = Date.now()
      const from = prev?.role === 'user' && prev.timestamp > 0 ? prev.timestamp : list[i]?.timestamp || now
      const startedAt = Math.min(from, now)
      return {
        runningBySession: { ...s.runningBySession, [sessionId]: runId },
        runStatsBySession: { ...s.runStatsBySession, [sessionId]: { runId, startedAt, tokens: 0, thinkMs: 0, thinkTracked: now - startedAt < 5000 } },
      }
    })
    // 看门狗:每 30s 查一次。仅当助手消息仍在 streaming、且后端活跃集已无此 run(终止帧丢失 / 被判失败)
    // 才兜底收尾——后端还在跑(慢模型/长任务)时 run 仍在活跃集,绝不误杀。
    // P1-K6 S2:run 的目标在订阅时定一次(S2 = 焦点);unit 目标不健康(离线 / 引擎没起)时看门狗不收尾 ——
    // 查不到活跃集是因为连不上,不是 run 没了(SSE 那边正暂停等恢复)。
    const runKey = targetForSession(sessionId).key
    // A live history row has no seq watermark. Only a terminal snapshot can replace the stream;
    // while active, the SSE reader must recover from the last contiguous seq instead.
    const watchdogMs = 30000
    let sawGap = false, replayUntil = 0
    const recoverSnapshot = async (gap = false): Promise<void> => {
      if (gap) { sawGap = true; replayUntil = 0 }
      const recovering = sawGap
      if (Date.now() < replayUntil) return
      if (get().runningBySession[sessionId] !== runId) return
      if (stoppedRuns.has(runId)) return // 停止请求的退出确认归 stop() 管,DB 终态不等于清理完毕。
      if (runKey !== 'home' && healthOf(runKey).state !== 'ready') return
      const cur = (get().messagesBySession[sessionId] || []).find((m) => m.id === assistantRef.current)
      if (!cur || cur.status !== 'streaming') return
      let active: Awaited<ReturnType<typeof listActiveRuns>>
      try { active = await listActiveRuns(targetForSession(sessionId), sessionId) } catch { return }
      if (active.some((r) => r.id === runId && (r.status === 'running' || r.status === 'queued' || !r.status))) return
      // 后端已不跑此 run,但 UI 还卡 streaming → 重载消息收尾。
      // 按 run ID 认引擎记的终态(评审 #7):只有明确 done 才标完成。失败照引擎记的原因画失败行;中断照在线时那样安静收住;
      // 别处按停的(aborted)= 停止。列表只给最近五条、在跑的排前,这个 run 被挤出去就查不到 —— 查不到时从历史里找线索
      // (失败记录 / 紧跟的带原因中断说明),都没有就画「事件流中断」,不因为有半截正文就说做完了。
      const recorded = active.find((r) => r.id === runId)?.status
      if (gap && recorded !== 'done' && recorded !== 'aborted' && recorded !== 'failed' && recorded !== 'interrupted') return
      let records: HistoryReply['messages']
      let failedError: string | undefined
      let noticeReason: InterruptReason | undefined
      try {
        if (recorded === 'done' || recorded === 'aborted') {
          records = await api.listMessages(targetForSession(sessionId), sessionId, recovering ? 500 : undefined, undefined, recovering ? runId : undefined)
        } else {
          const h = await api.listHistory(targetForSession(sessionId), sessionId, recovering ? 500 : undefined, undefined, recovering ? { recoveryRun: runId } : undefined)
          records = h.messages
          failedError = h.failedRuns.find((f) => f.assistant_message_id === assistantRef.current)?.error || undefined
          noticeReason = interruptedNoticeAfter(h.messages, assistantRef.current)
        }
        if (!Array.isArray(records)) return
        if (recovering && records.length >= 500 && !records.some(r => r.id === cur.id)) {
          const history = await api.listAllMessages(targetForSession(sessionId), sessionId, { timeoutMs: 15000, recoveryRun: runId })
          if (!history.complete && !history.messages.some(r => r.id === cur.id)) return
          records = history.messages
        }
      } catch { return }
      if (ac.signal.aborted || stoppedRuns.has(runId) || get().runningBySession[sessionId] !== runId) return
      // Check after both reads: the watchdog can race a gap recovery, in either order.
      if (assistantRef.current !== cur.id || Date.now() < replayUntil || recovering !== sawGap) return
      const rec = records.find(r => r.id === cur.id)
      const snapshot = recovering ? recoveredTurn(records, cur, get(), sessionId, runId, active,
        recorded === 'aborted' || recorded === 'failed' || recorded === 'interrupted') : undefined
      if (gap && !snapshot) return
      // Flush before replacing the text and anchored tools together. No command is replayed.
      events.flush()
      const outcome = recorded === 'done' || recorded === 'aborted' || recorded === 'interrupted' || recorded === 'failed' ? recorded
        : failedError ? 'failed' : noticeReason ? 'interrupted' : 'unknown'
      const settle = (m: UiMessage): UiMessage => {
        const content = recovering ? m.content : rec?.content || m.content
        if (outcome === 'interrupted') return { ...m, content, status: 'stopped', error: interruptedRunError(noticeReason), toolEvents: markUnfinishedInflight(m.toolEvents) }
        if (outcome === 'failed') return { ...m, content, status: 'error', error: failedError || get().tr('app.eventStreamInterrupted') }
        if (outcome === 'aborted') return { ...m, content, status: 'stopped' }
        if (outcome === 'done' && (content || snapshot)) return { ...m, content, status: 'done' }
        return { ...m, content, status: 'error', error: get().tr('app.eventStreamInterrupted') }
      }
      if (!snapshot) get().patchMessage(sessionId, cur.id, settle)
      else set(s => {
        const list = s.messagesBySession[sessionId] || []
        const index = list.findIndex(m => m.id === cur.id)
        if (index < 0) return s
        const existing = new Map(list.map(m => [m.id, m]))
        const pending = s.steerPendingBySession[sessionId] || []
        const injected = new Set<string>()
        const restored = snapshot.map(m => {
          const local = existing.get(m.id)
          if (m.role === 'user') {
            injected.add(m.id)
            return { ...local, ...m, make: m.make ?? local?.make ?? pending.find(p => p.id === m.id)?.make, attachments: m.attachments ?? local?.attachments ?? pending.find(p => p.id === m.id)?.attachments }
          }
          return restoreReply(m, local)
        })
        // A trailing steer finalized the preceding answer. An unwritten
        // next segment must not change that answer's completion status.
        const last = restored.length - 1
        if (restored[last]?.role === 'assistant') restored[last] = settle(restored[last])
        const ids = new Set(restored.map(m => m.id))
        const next = [...list.slice(0, index), ...restored, ...list.slice(index + 1).filter(m => !ids.has(m.id))]
        return {
          messagesBySession: { ...s.messagesBySession, [sessionId]: next },
          steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: pending.filter(p => p.localOnly || !injected.has(p.id)) },
        }
      })
      stoppedRuns.add(runId)
      ac.abort() // 停掉还在空转的 SSE 重连循环
      expireRunPrompts(set, sessionId, runId) // 引擎查实已不跑:它那边的审批早没了,托盘里别留死卡
      endRun(set, get, sessionId, runId)
    }
    runWatchdogs.set(runId, setInterval(() => { void recoverSnapshot() }, watchdogMs))
    void subscribeRunEvents(targetForSession(sessionId), runId, ev => {
      if (!Number.isSafeInteger(ev.seq) || ev.seq <= lastSeq) replay()
      lastSeq = ev.seq
      events.push(ev)
    }, ac.signal, () => recoverSnapshot(true), () => {
      // Defer even an in-flight watchdog poll for one interval. A stalled transport still has a backstop.
      sawGap = true
      replayUntil = Date.now() + watchdogMs
    }, replay)
      .catch((e) => {
        events.flush() // buffered output precedes transport failure, just as it precedes an SSE error
        if (get().runningBySession[sessionId] !== runId || stoppedRuns.has(runId)) return
        if (!stoppedRuns.has(runId)) {
          get().patchMessage(sessionId, assistantRef.current, (m) => ({ ...m, status: 'error', error: e?.message || get().tr('app.eventStreamInterrupted') }))
        }
        endRun(set, get, sessionId, runId)
      })
      .finally(() => { events.close(); ac.signal.removeEventListener('abort', closeEvents) })
  },

  refreshSessions: async (c) => {
    void c // 请求走 homeTarget()(活目标现读 store.cfg);c 只是历史签名
    if (tanguDelegatedAdmin()) return [] // 委托管理员:会话与消息不归它管,那台设备也不放(删 Agent 后的刷新等调用点一并不发)
    const generation = host.authGen()
    const sequence = ++sessionRefreshSequence
    // P1-K6 S4(INTEGRATION R-17):列表**只拉本端**,并保留已注入的 unit 记录(在那台电脑上建的 / K7 打开的那一条)。
    // 不把整台电脑的会话列表并进 appStore.sessions —— 22 个读者(workspaces() 等)会把 Mac 的路径当成本机项目;设备分组归 K7。
    const t = homeTarget()
    initFirstRun() // 兜底:建 store 时存储读不了的话这里再试(已有记录就不动)
    const [act, arch] = await Promise.all([api.listSessions(t, false), api.listSessions(t, true)])
    if (generation !== host.authGen()) return []
    noteSessionsListed([...act, ...arch]) // 本端列表真读回来了:首启前就有会话 = 升级上来的,首次运行不发(旧一轮的结果也是真列表)
    if (sequence < appliedSessionRefresh) return get().sessions
    appliedSessionRefresh = sequence
    // 本端列表 = 本端会话的权威证据:早先被设备自报的同 id 抢绑到那台的(启动时列表还没回来就绑上了),撤回本端;
    // 那条会话此前按那台拉过的历史作废,下次打开从本端重拉。
    for (const id of yieldToHomeListing([...act, ...arch].map((x) => x.id))) forgetHistory(id)
    let merged: SessionRecord[] = act
    // 引擎报的 busy 从有到无 = 那一轮跑完了;本端没订阅它(子会话 / 自动接着做的一轮)就没人标未读 —— 这里补上(当前会话不标)。
    const wasBusy = new Set(get().sessions.filter((x) => x.busy).map((x) => x.id))
    const finished = act.filter((x) => wasBusy.has(x.id) && !x.busy && x.id !== get().activeId && !get().runningBySession[x.id]).map((x) => x.id)
    if (finished.length) {
      const next = new Set(get().unread)
      for (const id of finished) next.add(id)
      saveUnread(next)
      set({ unread: next })
    }
    set((s) => {
      // 列表行自带 agent_config:本地还没有的会话先用它预填。重载/切入会话时 loadSessionHistory 到达前不再按 {} 渲染成 work,
      // 加载窗口里的任何配置写也从存值起步而不是从 {} 起步把 preset 冲掉(creview 09-07 F3;服务端 PUT 另有锁兜底)。
      const configBySession = { ...s.configBySession }
      for (const x of [...act, ...arch]) if (x.agent_config && !configBySession[x.id]) configBySession[x.id] = x.agent_config
      const listed = new Set([...act, ...arch].map((x) => x.id))
      const keep = (x: SessionRecord): boolean => x.location?.kind === 'unit' && !listed.has(x.id)
      merged = [...act, ...s.sessions.filter((x) => keep(x) && !x.archived)]
      return { sessions: merged, archivedSessions: [...arch, ...s.archivedSessions.filter(keep)], configBySession }
    })
    return merged
  },

  rememberProjectSettings: (path, settings) => set((st) => ({ projectSettingsByPath: { ...st.projectSettingsByPath, [path]: settings } })),
  ensureProjectSettings: async (path) => {
    const cached = get().projectSettingsByPath
    if (path in cached) return cached[path]
    if (!isHostCapable(get())) return null
    try {
      const ref = projectRef(get(), path)
      const settings = await api.getProjectSettings(projectTarget(ref), ref, { timeoutMs: 1500 })
      get().rememberProjectSettings(path, settings)
      return settings
    } catch { return null }
  },
  loadProjectIcon: async (path, force) => {
    // 不设 host 门:只有 settings.icon 已指向图片才会走到这里(那份记录本就来自能读项目的引擎);external 模式连本机引擎也要能显示
    if (!force && path in get().projectIconUrls) return
    const gen = (projectIconLoads.get(path) ?? 0) + 1
    projectIconLoads.set(path, gen)
    set((st) => ({ projectIconUrls: { ...st.projectIconUrls, [path]: st.projectIconUrls[path] ?? '' } })) // 在途占位:两个侧栏实例不双发
    const iconRef = projectRef(get(), path)
    const url = await api.fetchProjectIcon(projectTarget(iconRef), iconRef)
    // 换图后的强制重拉与更早的一次并发时,先发的晚到不能盖掉新图
    if (projectIconLoads.get(path) !== gen) { if (url) URL.revokeObjectURL(url); return }
    set((st) => {
      const old = st.projectIconUrls[path]
      if (old) URL.revokeObjectURL(old)
      const next = { ...st.projectIconUrls }
      if (url) next[path] = url
      else delete next[path] // 没图 / 拉失败不占缓存:下次挂载或重连再拉
      return { projectIconUrls: next }
    })
  },
  hydrateTeamWork: async (sessionId) => {
    // 打开 / 重载团队会话:成员的工作会话与最近一次 run 从持久端点复原(实时事件只覆盖本客户端订阅着的团队 run)。已有实时状态的成员不覆盖。
    let rows: api.BackgroundSessionInfo[] = []
    try { rows = await api.getBackgroundSessions(targetForSession(sessionId), sessionId, 'teamwork') } catch { return }
    rows = inheritChildRows(rows, sessionId) // 成员工作会话在父会话那台上(S4);撞上本端会话 / 别处的行丢掉(R-16)
    set((s) => {
      const cur = s.teamWorkBySession[sessionId] || {}
      const next = { ...cur }
      for (const r of rows) {
        if (!r.agentSlug || next[r.agentSlug]) continue
        const running = r.runStatus === 'running' || r.runStatus === 'queued'
        const name = agentName(s.agentDefs.find((a) => a.slug === r.agentSlug)) || r.agentSlug
        next[r.agentSlug] = { slug: r.agentSlug, name, sessionId: r.sessionId, runId: r.runId || undefined, status: running ? 'working' : r.runStatus === 'failed' ? 'failed' : r.runId ? 'done' : 'idle', since: Date.now() }
      }
      return { teamWorkBySession: { ...s.teamWorkBySession, [sessionId]: next } }
    })
  },

  mergeBackgroundSubChats: (sessionId, items) => {
    if (!items.length) return
    set((s) => {
      const list = s.subChatsBySession[sessionId] || []
      let changed = false
      const next = [...list]
      for (const it of items) {
        const streaming = it.status === 'running' || it.status === 'queued'
        const idx = next.findIndex((x) => x.id === it.runId)
        if (idx < 0) {
          next.push({ id: it.runId, kind: 'discussion', title: it.title, runId: it.runId, streaming, segs: [], ...(it.kind ? { bgKind: it.kind } : {}) })
          changed = true
        } else if (next[idx].streaming !== streaming || (it.kind && next[idx].bgKind !== it.kind)) {
          next[idx] = { ...next[idx], streaming, ...(it.kind ? { bgKind: it.kind } : {}) }
          changed = true
        }
      }
      return changed ? { subChatsBySession: { ...s.subChatsBySession, [sessionId]: next } } : {}
    })
  },

  refreshAgents: () => {
    const c = focusTarget() // S2:Agent 目录随焦点(管理面板读 home 那份:stores/homeCatalog.ts)
    const key = focusKey()
    const generation = host.catalogToken()
    void api.listAgents(c).then((defs) => {
      if (generation !== host.catalogToken()) return
      set({ agentDefs: defs })
      host.rememberCatalog(key, { agents: defs })
      const account = key === 'home' ? displayAccountOf(get().authInfo) : undefined
      void Promise.all(defs.filter(a => a.avatar || a.legacyMusePortrait).map(async a =>
        [a.slug, await displayAvatar(a, account, () => api.fetchAgentAvatar(c, a.slug))] as const))
        .then((pairs) => set((s) => {
          if (generation !== host.catalogToken() || s.agentDefs !== defs) {
            pairs.forEach(([, url]) => { if (url) URL.revokeObjectURL(url) })
            return {}
          }
          Object.values(s.agentAvatars).forEach((u) => { try { URL.revokeObjectURL(u) } catch { /* ignore */ } })
          return { agentAvatars: Object.fromEntries(pairs.filter(([, u]) => u) as Array<[string, string]>) }
        }))
    }).catch(() => { if (generation === host.catalogToken()) set({ agentDefs: [] }) })
    void api.getAgentsMeta(c).then((m) => { if (generation === host.catalogToken()) { set({ defaultAgentSlug: m.defaultSlug || 'xyra' }); host.rememberCatalog(key, { defaultAgentSlug: m.defaultSlug || 'xyra' }) } }).catch(() => { /* ignore */ })
  },

  historyTail: sid => tailPages.get(sid),
  readTranscriptPage: async (sid, cursor) => {
    const generation = host.authGen()
    const target = targetForSession(sid)
    const reply = await api.listHistory(target, sid, api.CHAT_PAGE_SIZE, undefined, cursor)
    if (generation !== host.authGen() || !sameRef(target.ref, refForSession(sid))) throw new Error('Session changed')
    return { page: reply.page, messages: reconcileHistory(historyRows(reply, get()), reply, get(), sid) }
  },

  ensureHistoryDepth: async (sid, messageId, needPrompt) => {
    await get().loadSessionHistory(sid)
    if (!loadedHistory.has(sid)) return false
    const target = targetForSession(sid)
    const legacy = historyProtocol(target) === false
    const tail = tailPages.get(sid)
    if (!messageId && !needPrompt && (expandedHistory.has(sid) || (!tail && legacy) || tail?.older === false)) return true
    const generation = host.authGen()
    try {
      // Full-history consumers and edits explicitly request the history they use.
      // Never pass a sparse suffix to truncate/rewind.
      let reply = await api.listHistory(target, sid, 200, undefined, legacy ? undefined : {})
      let records = reply.messages
      const failures = [...reply.failedRuns]
      // Card receipts of every page read (#1097); one page without them (older engine) leaves them all out.
      let receipts = reply.uiStateSeen ? [...reply.uiStateSeen] : undefined
      let makes = reply.makes ?? []
      // Include a predecessor as well, so edits at a page boundary fork from
      // the actual preceding message and regenerate can find its question.
      const needsEarlier = () => {
        const index = messageId ? records.findIndex(m => m.id === messageId) : records.length
        return !!messageId && index <= 0 || !!needPrompt && !records.slice(0, index).some(m => m.role === 'user' && !isContinuationRow(m.content || ''))
      }
      while (needsEarlier() && reply.page?.older && records.length) {
        const beforeId = records[0].id
        reply = await api.listHistory(target, sid, 200, undefined, { beforeId })
        if (!reply.page || reply.page.missing || !reply.messages.length || reply.messages[0].id === beforeId) return false
        records = [...reply.messages, ...records]
        failures.push(...reply.failedRuns)
        makes = [...(reply.makes ?? []), ...makes]
        receipts = receipts && reply.uiStateSeen ? [...reply.uiStateSeen, ...receipts] : undefined
      }
      if (generation !== host.authGen() || !sameRef(target.ref, refForSession(sid)) || (messageId && !records.some(m => m.id === messageId))) return false
      mergeHistory(sid, { messages: records, failedRuns: failures, ...(receipts ? { uiStateSeen: receipts } : {}), makes, page: undefined })
      expandedHistory.add(sid)
      return true
    } catch (e: any) {
      if (generation === host.authGen()) get().toast(get().tr('app.historyLoadFail', { e: e?.message || e }), true)
      return false
    }
  },

  clearUnread: (ids) => {
    const unread = get().unread
    if (!ids.some(id => unread.has(id))) return
    const next = new Set(unread)
    for (const id of ids) next.delete(id)
    saveUnread(next)
    set({ unread: next })
  },

  loadSessionHistory: async (sessionId, options) => {
    const generation = host.authGen()
    const t = get().tr
    if (!sessionId || !sessionReachable(get(), sessionId)) return // S4:按会话所在的引擎判,不一律看焦点的连接态
    if (!options?.preserveUnread) get().clearUnread([sessionId])
    if (loadedHistory.has(sessionId)) return historyInflight.get(sessionId)
    loadedHistory.add(sessionId)
    let landed!: () => void
    const inflight = new Promise<void>((r) => { landed = r })
    historyInflight.set(sessionId, inflight)
    // The same rows can be returned on reconnect. Start the run check independently
    // of whether mergeHistory replaces any messages. A failed lookup remains pending.
    set((s) => ({
      historyLoading: { ...s.historyLoading, [sessionId]: true },
      uiRunCheckBySession: { ...s.uiRunCheckBySession, [sessionId]: 'pending' as const },
    }))
    try {
      const target = targetForSession(sessionId)
      const scope = historyConnectionKey(target)
      const configRead = api.getSessionConfig(target, sessionId).catch(() => ({} as AgentConfig))
      const runsRead = listActiveRuns(target, sessionId).catch(() => undefined)
      const reply = await readTail(sessionId, target)
      if (generation !== host.authGen() || historyInflight.get(sessionId) !== inflight) return
      if (!reply || scope !== historyConnectionKey(targetForSession(sessionId))) { loadedHistory.delete(sessionId); return }
      if (reply.page) tailPages.set(sessionId, reply.page)
      mergeHistory(sessionId, reply, { firstPage: true })
      const stillOpen = () => generation === host.authGen() && historyInflight.get(sessionId) === inflight
      const applyConfig = configRead.then(config => {
        if (!stillOpen()) return
        // 配置拉取失败/为空时,别把本机(project_path)会话降级成非 host——否则 execMode 缺失,拖文件走
        // 「上传工作区(25MB 限制)」而非本机路径插入,且因 loadedHistory 已标记不再重拉 → 刷新前一直卡住。
        // 从会话记录的 project_path 派生 host 兜底,真实 config 覆盖其上(用户显式设过 sandbox 时仍以 config 为准)。
        const sess = get().sessions.find((x) => x.id === sessionId) || get().archivedSessions.find((x) => x.id === sessionId)
        // 会话在别的电脑上:不并这一端的笔记库根(与建会话 / 发消息同一口径;否则它存进会话配置,下一条消息就带着本机路径发给那台)
        const base: AgentConfig = withAmadeusWorkspace(sess?.project_path
          ? { execMode: 'host', approvalMode: DEFAULT_APPROVAL, cwd: sess.project_path }
          : {}, refForSession(sessionId).kind === 'unit' ? null : activeAmadeusRoot())
        // 本地已有的键优先(local-wins):本地每次改配置都会同步 PUT,永远不旧于服务端;而这里的
        // fetch 可能与「新会话初始配置 PUT」竞速,整体替换会把刚选好的 agentSlug/thinkingLevel 冲掉。
        set((s) => ({ configBySession: { ...s.configBySession, [sessionId]: { ...base, ...config, ...(s.configBySession[sessionId] || {}) } } }))
      })
      // ctx 只有流式 usage 事件会喂,重开会话后本地是空的 → 用服务端回放的「最近一次上下文占用」兜底
      // (本地已有值更新,不覆盖:历史加载可能与正在跑的 run 竞速)。
      void api.getSessionUsage(target, sessionId)
        .then(({ base, ctx }) => {
          if (generation !== host.authGen() || !sameRef(target.ref, refForSession(sessionId))) return
          set(s => ({ usageBySession: { ...s.usageBySession, [sessionId]: { ...s.usageBySession[sessionId], ctx: s.usageBySession[sessionId]?.ctx || ctx, base, live: 0 } } }))
        })
        .catch(() => {})
      await Promise.all([applyConfig, runsRead.then(active => {
        if (stillOpen() && active) recoverActiveRuns(sessionId, active)
      })])
    } catch (e: any) {
      if (generation !== host.authGen() || historyInflight.get(sessionId) !== inflight) return
      loadedHistory.delete(sessionId)
      if (options?.quiet === 'all' || (options?.quiet === 'missing' && e?.status === 404)) return
      get().toast(t('app.historyLoadFail', { e: e?.message || e }), true)
    } finally {
      landed()
      if (generation !== host.authGen() || historyInflight.get(sessionId) !== inflight) return
      historyInflight.delete(sessionId)
      if (get().historyLoading[sessionId]) set(s => finishHistory(s, sessionId))
    }
  },

  voiceRunParams: (sessionId, chatCall = false) => {
    const stored = get().configBySession[sessionId] || {}
    const ref = refForSession(sessionId)
    const agentConfig: AgentConfig = { ...(ref.kind === 'unit' ? stored : withAmadeusWorkspace(stored, activeAmadeusRoot())) }
    delete (agentConfig as Record<string, unknown>).groupMaxRounds
    delete (agentConfig as Record<string, unknown>).groupIntensity
    // 只读不固化:通话的人设和它代跑的 run 要是同一个 Agent。插件任务会话给引擎那边的内置默认(实时通话侧没带 slug 会回落用户缺省)。
    if (!agentConfig.agentSlug) { const slug = sessionAgentSlug(agentConfig, get().defaultAgentSlug); if (slug) agentConfig.agentSlug = slug }
    if (chatCall) return {
      modelId: sessionModel(get(), sessionId) || '',
      agentConfig: runDefaults(get(), agentConfig, ref.kind === 'unit'),
    }
    const modelId = get().sessions.find((x) => x.id === sessionId)?.model_id || defaultModelOf(get(), ref) || get().modelsResp?.defaultModelId || ''
    return { modelId, agentConfig }
  },

  attachSessionRuns: async (sessionId) => {
    if (!sessionId || !sessionReachable(get(), sessionId)) return
    await get().loadSessionHistory(sessionId, { preserveUnread: true })
    // 历史可能是它开始等批之前加载的:再读一次在跑的 run,没订阅的接上(从头重放事件,审批卡就挂回消息上)。读失败 = 下次再来
    const target = targetForSession(sessionId)
    const scope = sessionTargetScope(target)
    const active = await listActiveRuns(target, sessionId).catch(() => undefined)
    if (active && scope === sessionTargetScope(targetForSession(sessionId)) && sessionReachable(get(), sessionId)) recoverActiveRuns(sessionId, active)
  },
  pollSession: async (sessionId) => {
    if (!sessionId || get().activeId !== sessionId || get().runningBySession[sessionId]) return
    const web = currentPlatform() === 'web'
    // P1-K6:会话在「我的电脑」上 → 每 12s 一次(bootstrap 的全局轮询是 4s;经 hub 的请求吃全局限流),那台不健康时暂停。
    // S4 起按**会话所在的那台**判(不再看焦点)。不因 SSE 在线而跳过:它还负责拉带外消息(有人在那台电脑本机往同一会话打字)。
    const pollRef = refForSession(sessionId)
    if (pollRef.kind === 'unit') {
      const key = targetKeyOf(pollRef)
      const st = healthOf(key).state
      if (st !== 'ready' && st !== 'unknown') { host.ensureUnitRecovery(key); return } // 暂停,但确保有人在等它恢复
      if (sameRef(pollRef, focusRef()) && get().connState !== 'ok') return // 焦点那台还在连 / 没连上:connect 自己会拉
      const now = Date.now()
      if (now - (host.unitPollAt.get(key) ?? 0) < UNIT_POLL_MS) return
      host.unitPollAt.set(key, now)
    }
    const target = targetForSession(sessionId)
    const targetScope = sessionTargetScope(target)
    const scope = historyConnectionKey(target)
    const key = JSON.stringify([scope, sessionId])
    const runKey = JSON.stringify([targetScope, sessionId])
    let runs: Promise<void> | undefined
    let runsChecked = false
    if (!pollingRuns.has(runKey)) {
      pollingRuns.add(runKey)
      runs = listActiveRuns(target, sessionId).then(active => {
        if (get().activeId === sessionId && !get().runningBySession[sessionId]
          && targetScope === sessionTargetScope(targetForSession(sessionId))) {
          recoverActiveRuns(sessionId, active)
          runsChecked = true
        }
      }).catch(() => { /* retry on the next poll */ }).finally(() => { pollingRuns.delete(runKey) })
    }
    if ((web && document.visibilityState === 'hidden') || historyInflight.has(sessionId) || pollingHistory.has(key)) {
      await runs
      return
    }
    const lastRunId = get().runStatsBySession[sessionId]?.runId
    // Streaming rows are preserved by mergeHistory. If a newly discovered run
    // already finished, retry history rather than merging an older snapshot.
    const canMerge = () => get().activeId === sessionId && scope === historyConnectionKey(targetForSession(sessionId))
      && !historyInflight.has(sessionId)
      && (get().runningBySession[sessionId] || get().runStatsBySession[sessionId]?.runId === lastRunId)
    // Paged engines send changed rows by revision. Legacy web history uses an
    // ETag when the transport can carry it; the Unit hub strips that header.
    const conditional = web && target.via !== 'unit'
    const etag = conditional && webHistoryValidator?.key === key && get().messagesBySession[sessionId]
      ? webHistoryValidator.etag : undefined
    const timeoutMs = web ? 15_000 : undefined
    pollingHistory.add(key)
    try {
      const previous = tailPages.get(sessionId)
      const reply = await readTail(sessionId, target, { previous, conditional, etag, timeoutMs })
      if (!canMerge()) return
      if (reply) {
        const last = previous?.ids.slice().reverse().find(id => !reply.page?.removed?.includes(id))
        if (last && reply.page?.older && !reply.page.ids.some(id => previous!.versions[id] !== undefined)) {
          // More than a page arrived between polls. Catch up chronologically,
          // committing only after the last page so destructive actions see no gap.
          let afterId: string | undefined = last
          const bridge: HistoryReply[] = []
          while (afterId) {
            const part = await api.listHistory(target, sessionId, 200, undefined, { afterId }, timeoutMs)
            if (!canMerge()) return
            if (!part.page || part.page.missing || !part.page.ids.length) break
            bridge.push(part)
            const next = part.page.ids.at(-1)
            if (!part.page.newer || next === afterId || part.page.ids.includes(reply.page.ids[0])) break
            afterId = next
          }
          for (const part of bridge) mergeHistory(sessionId, part, { awaitingRuns: !runsChecked })
        }
        if (reply.page) tailPages.set(sessionId, reply.page)
        mergeHistory(sessionId, reply, { previous: reply.page ? previous : undefined, awaitingRuns: !runsChecked })
        if (conditional) webHistoryValidator = reply.etag ? { key, etag: reply.etag } : undefined
      }
    } catch { /* retry on the next poll */ } finally {
      pollingHistory.delete(key)
      await runs
    }
  },

  setActiveId: (id, opts) => {
    // 选/建会话 → 焦点回对话,清掉特殊视图高亮。
    // Space 的被动账本恢复不等于进入任何 Project:清空激活键,但不改 openWorkspaceKeys,
    // 因而用户离开前手工展开/收起的集合原样保留。
    set({ activeId: id, activeSpecial: null, ...(opts?.revealWorkspace === false ? { activeWorkspaceKey: null } : {}) })
    // 进了某个本地项目的会话 → 顺手预取它的项目默认项(本地 GET,毫秒级),之后在这个项目里「新对话」直接同步读缓存。
    const entered = id ? get().sessions.find((x) => x.id === id) : undefined
    if (entered?.project_path && !entered.projectless) void get().ensureProjectSettings(entered.project_path)
    if (id) {
      // LRU:把当前会话提到最前;超出上限的旧会话淘汰其内存消息(非运行中),下次进入重新拉。
      const i = recentSessions.indexOf(id)
      if (i >= 0) recentSessions.splice(i, 1)
      recentSessions.unshift(id)
      if (recentSessions.length > MAX_LIVE_SESSIONS) {
        const evict = recentSessions.splice(MAX_LIVE_SESSIONS).filter((sid) => sid !== id && !get().runningBySession[sid])
        if (evict.length) {
          set((s) => {
            const next = { ...s.messagesBySession }
            for (const sid of evict) { delete next[sid]; forgetHistory(sid) }
            return { messagesBySession: next }
          })
        }
      }
      void get().loadSessionHistory(id)
      // 文件面板和会话列表共用激活键。启动、恢复或从特殊视图返回时也要展开会话所在的项目，
      // 否则文件面板会全部收起。仅恢复布局时，调用方可要求保留之前的展开状态。
      if (opts?.revealWorkspace === false) return
      const { sessions, archivedSessions, configBySession, workspaces, setActiveWorkspaceKey } = get()
      const find = (key: string) => sessions.find(x => x.id === key)
      const current = find(id)
      const row = current ?? archivedSessions.find(x => x.id === id)
      // 独立轨道和私聊任务不展开项目。只查当前任务的父会话，归档项仍按原分组显示。
      if (!row || isIndependentOrbitConfig(configBySession[id] ?? row.agent_config)) return
      if (current && dmTaskParent(current, find, parent => configBySession[parent.id] ?? parent.agent_config)) return
      setActiveWorkspaceKey(sessionWorkspaceKey(row, workspaces()))
    }
  },
  setActiveWorkspaceKey: (key) => set((s) => {
    // 同组切换无需再通知所有订阅者。手动收起不改变激活键，再进入时仍应展开。
    const open = key && !s.openWorkspaceKeys.includes(key) ? [...s.openWorkspaceKeys, key] : s.openWorkspaceKeys
    return key === s.activeWorkspaceKey && open === s.openWorkspaceKeys ? s : { activeWorkspaceKey: key, openWorkspaceKeys: open }
  }),

  toggleOpenWorkspace: (key, open) => set((s) => {
    const has = s.openWorkspaceKeys.includes(key)
    const want = open ?? !has
    if (want === has) return s
    return { openWorkspaceKeys: want ? [...s.openWorkspaceKeys, key] : s.openWorkspaceKeys.filter((k) => k !== key) }
  }),

  defaultWorkspace: () => {
    const path = get().defaultWsDir || get().homeDir || null
    return {
      key: path || DEFAULT_LOCAL_WORKSPACE_KEY,
      name: get().tr('app.defaultWorkspace'),
      kind: 'local',
      path,
      sessionKeys: path ? [path] : [],
    }
  },

  workspaces: () => {
    const { defaultWsDir, homeDir, sessions, archivedSessions, cloudProjects, channelWorkspaces, tr: t } = get()
    const defPath = defaultWsDir || homeDir || null
    const defaultName = t('app.defaultWorkspace')
    // 默认工作区是逻辑身份，不是某次启动算出的路径：它在版本之间换过（~/Tangu → Vault/Sessions →
    // 10-29 起新用户 ~/Forsion/Sessions），老会话记的还是当时的路径。
    // 保留会话的真实 project_path，但把各语言下以「默认工作区」创建过的路径都收为同组别名。
    const defaultNames = new Set([defaultName, ...translationValues('app.defaultWorkspace')])
    // P1-K7a(K7 §3.4):只看本端会话 —— 已注入的「我的电脑」上的会话带着 Mac 的路径,并进来就是手机上的「幽灵本地项目」
    const allSessions = [...sessions, ...archivedSessions].filter(isHomeSession)
    const defaultSessionKeys = new Set<string>(defPath ? [defPath] : [])
    for (const s of allSessions) {
      if (s.project_path && s.project_name && defaultNames.has(s.project_name)) defaultSessionKeys.add(s.project_path)
    }
    const defaultKey = defPath || DEFAULT_LOCAL_WORKSPACE_KEY
    const amadeusRoot = activeAmadeusRoot()
    // 云端 Project 列表(默认 Tangu 恒在首位);每个项目一个工作区分组。
    // 并上会话行派生的项目名:/agent/projects 拉取失败/滞后时,含该 project_name 的会话
    // 仍有组头可挂(否则 SidebarPane 只渲染 workspaces() 里的组,这些会话会整组隐身)。
    const projSet = new Set<string>([DEFAULT_CLOUD_PROJECT, ...cloudProjects])
    for (const s of allSessions) {
      if (!s.projectless && !s.project_path && s.project_name) projSet.add(s.project_name)
    }
    const projNames = [...projSet]
    const list: WorkspaceDescriptor[] = [
      ...projNames.map((p): WorkspaceDescriptor => ({
        key: cloudProjectKey(p), name: p, kind: 'cloud', path: null, system: p === DEFAULT_CLOUD_PROJECT, project: p,
      })),
      { key: defaultKey, name: defaultName, kind: 'local', path: defPath, system: true, isDefault: true, sessionKeys: [...defaultSessionKeys] },
    ]
    const seen = new Set<string>([...projNames.map(cloudProjectKey), defaultKey, ...defaultSessionKeys])
    // Vault 不再只在「编辑器 + 文件自动模式」临时出现:它是常驻系统工作区,可直接作为新会话 cwd。
    if (amadeusRoot && !seen.has(amadeusRoot)) {
      list.push(amadeusWs(amadeusRoot, t))
      seen.add(amadeusRoot)
    }
    // 已启用通道的专属工作区文件夹(webot/tgbot/qqbot;channelsStore 轮询维护,通道停用则回落普通本地组)。
    for (const cw of channelWorkspaces) {
      if (!seen.has(cw.key)) { list.push(cw); seen.add(cw.key) }
    }
    for (const s of allSessions) {
      if (s.project_path && s.project_path !== defPath && !seen.has(s.project_path)) {
        seen.add(s.project_path)
        list.push({ key: s.project_path, name: s.project_name || s.project_path.split('/').filter(Boolean).pop() || t('app.workspace'), kind: 'local', path: s.project_path })
      }
    }
    // 对齐 Codex:项目列表底部常驻「不在项目中工作」;会话有独立标记,不挤进默认 Cloud Project。
    list.push(rootlessWs(t))
    return list
  },

  createInWorkspace: async (ws, opts) => {
    const t = get().tr
    try {
      const panelChanged = opts?.onPanelCreated && panelCreationGuard()
      if (panelChanged && (focusRef().kind !== 'home' || ws.kind === 'channel')) throw new Error(t('app.cannotCreateSession'))
      if (opts?.here && currentPlatform() === 'desktop' && focusRef().kind === 'unit') await setFocusTarget(HOME_REF)
      // S4:新会话建在焦点上 —— 位置与项目目录在**同一段同步代码**里定下(下面等项目默认项的空当里焦点可能被换走:
      // 目录按这台电脑算、位置却读到那台,就是把这台电脑的路径发给那台;Codex 评审 10-14)。here = 钉死在本端。
      const loc: TargetRef = opts?.here && currentPlatform() === 'desktop' ? HOME_REF : focusRef()
      // 通道文件夹:走引擎通道会话接口(盖默认 Agent/模型 + 切为正在连接),不是普通 createSession。
      if (ws.kind === 'channel' && ws.channel) {
        const sid = await api.newChannelSession(homeTarget(), ws.channel)
        host.act('chat.new', { s: sid.slice(0, 6) })
        await get().refreshSessions(get().cfg)
        loadedHistory.add(sid)
        get().setActiveId(sid)
        return
      }
      // 模式先于工作区:chat 会话恒 projectless + sandbox(方案 §2.1 接缝 0,强制只写在客户端建会话处;引擎绝不按 preset 改 execMode)。
      // 插件模式的会话按任务那一档建(Chat 预设不当模式),只建在本机。
      const preset = opts?.mode ? undefined : newSessionPreset(get().sessionMode, ws, currentPlatform())
      if (opts?.mode && loc.kind !== 'home') throw new Error(t('app.cannotCreateSession'))
      const chat = preset === 'chat'
      const dirs = newSessionDirs(get())
      const path = !chat && ws.kind === 'local' ? (ws.path || dirs.defaultWsDir || dirs.homeDir || null) : null
      const cloudProject = !chat && ws.kind === 'cloud' ? (ws.project || DEFAULT_CLOUD_PROJECT) : null
      // 新会话延续「上次用的」档位(审批 + 思考;模型走 cfg.modelId 的老路)。初始配置随建会话请求**原子**落库
      // (引擎 ≥ 本版 POST 接 agent_config;老引擎忽略该字段 → 回来的 agent_config 为空,再补一次 PUT):
      // 补 PUT 失败会留下没有 preset/execMode 的 chat 会话,重载后被当 work 初始化(creview 09-07 F2)。
      const sticky = stickyDefaults(get().desktopConfig, !!path, preset, get().defaultAgentSlug)
      // 模型当场固化,与 send() 同一条回退链(项目默认 → 记忆 → 目录缺省):不传的话引擎按**启动时**读到的缺省模型落库
      // (profile.defaultModelId 不跟着 config.json 变),之后在会话里换过的模型要到重启才对这里建出来的会话生效。
      // 空白新对话草稿里的 newChatModel 不算 —— 那是给下一条空态消息的,这里也不吃草稿的 Agent / 档位。
      // 回退那份和 loc 一起在等项目默认项**之前**取:等的空当里焦点换到别的电脑,读到的会是那台的模型(Codex 评审 10-14)。
      const fallbackModel = newChatModelId({ ...get(), newChatModel: null })
      // 项目默认项(PROJECT 详情里定的,本机):只对用户自己添加的本地项目生效,夹在「上次用的档位」之上;等一次本地 GET 无妨,这里是按钮点击。
      const projectDefaults = path && isProjectWorkspace(ws) ? projectDefaultsForNewSession(await get().ensureProjectSettings(path).catch(() => null), get().teams) : { config: {} }
      if (panelChanged?.()) return
      const model_id = projectDefaults.model || fallbackModel
      // 回来即绑定 loc(路由真源),插列表前经 withLocation 打标
      const base = applyPreset(path
        ? { ...newSessionConfig(sticky, projectDefaults.config), execMode: 'host', cwd: path }
        : { ...sticky, execMode: 'sandbox', ...(cloudProject ? { workspaceProject: cloudProject } : {}) }, preset)
      // P1-K7a(S6):在那台电脑上建的会话不带手机本地的 Amadeus 根等(remoteSafeInit)
      const init: AgentConfig = settleModes(loc.kind === 'unit' ? remoteSafeInit(base) : withAmadeusWorkspace(base, activeAmadeusRoot()))
      // Chat 不提供 Agent 选择器：创建时就把当下默认 Agent 固化为会话事实，避免空会话期间
      // 全局默认异步刷新后首轮“换人”。Work 仍保留空态选择器，按原逻辑到发送时固化。
      if (preset === 'chat' && get().defaultAgentSlug) init.agentSlug = get().defaultAgentSlug
      // 插件模式只在本机宿主上跑(引擎建会话时拒 sandbox):不带沙箱,也不带云端项目
      if (opts?.mode) { (init as Record<string, unknown>).mode = opts.mode; init.execMode = 'host'; delete init.workspaceProject; delete init.groupChat; delete init.planMode }
      const created = await api.createSession(targetForRef(loc) ?? focusTarget(), {
        ...(path
          ? { project_path: path, project_name: ws.name }
          : cloudProject ? { project_name: cloudProject }
          : (ws.kind === 'rootless' || chat) ? { projectless: true } : {}),
        ...(model_id ? { model_id } : {}),
        agent_config: init,
      })
      if (panelChanged?.()) return
      if (bindSession(created.id, loc) === 'conflict') throw new Error(t('app.cannotCreateSession'))
      if (loc.kind === 'unit') clearDeviceSticky(loc.unitId) // P1-K7a:建成了 = 那台先前的拒绝已不成立
      const s = withLocation(created)
      host.act('chat.new', { s: s.id.slice(0, 6) })
      set((st) => ({ sessions: [s, ...st.sessions] }))
      loadedHistory.add(s.id) // 先标记再 setActiveId(其内部 loadSessionHistory 会拉空配置冲掉 init,同 send)
      if (opts?.onPanelCreated) opts.onPanelCreated(s.id)
      else get().setActiveId(s.id)
      // 插件模式:引擎建会话时记下的声明指纹只在回来的 agent_config 里,并进本地配置(输入框药丸据此判「模式已更新」)
      const stamped = opts?.mode ? s.agent_config as Record<string, unknown> | null | undefined : undefined
      const localCfg: AgentConfig = typeof stamped?.modeFingerprint === 'string' ? { ...init, modeFingerprint: stamped.modeFingerprint, modeGrant: stamped.modeGrant } as AgentConfig : init
      set((st) => ({ messagesBySession: { ...st.messagesBySession, [s.id]: [] }, configBySession: { ...st.configBySession, [s.id]: localCfg } }))
      if (!s.agent_config) void backfillSessionConfig(s.id, init)
    } catch (e: any) {
      // P1-K7a:在那台电脑上建会话被拒(开关关 / 没被允许)→ 记成粘滞拒绝,设备分组与「在哪运行」据此显示那台的状态
      const where = focusRef()
      if (where.kind === 'unit') noteDeviceRefusal(where.unitId, e)
      get().toast(t('app.createSessionFail', { e: e?.message || e }), true)
    }
  },

  pluginModes: [],
  refreshPluginModes: async () => {
    // 菜单打开时的旧请求可能比启停通知后的重查更晚返回。
    const seq = ++pluginModeRefreshSequence
    const generation = host.authGen()
    const modes = await api.listPluginModes(homeTarget()).catch(() => [])
    if (seq === pluginModeRefreshSequence && generation === host.authGen()) set({ pluginModes: modes })
  },
  newModeSession: (mode, panel) => {
    const id = panel ? panel.activeId : get().activeId
    const cur = get().sessions.find((x) => x.id === id)
    const path = cur?.project_path
    const ws: WorkspaceDescriptor = path
      ? { key: path, name: cur?.project_name || path.split('/').filter(Boolean).pop() || path, kind: 'local', path }
      : resolveNewSessionWorkspace(get(), currentPlatform())
    return get().createInWorkspace(ws, { here: true, mode, onPanelCreated: panel?.created })
  },

  newSession: () => {
    // 「新建会话」(/new、侧栏按钮)没有显式工作区 → 与空态打字同一条模式规则(newSessionPreset,D5):
    // chat → 无根会话;work → 有 host FS 走默认工作区,没有(web/mobile)走默认云项目——与 send() 的落点一致
    // (defaultWorkspace() 在 web 上是 path 为空的 local 描述符,会建出既无项目也非无根的会话;creview 09-07 F4)。
    return get().createInWorkspace(resolveNewSessionWorkspace(get(), currentPlatform()))
  },

  addLocalWorkspace: async () => {
    const dir = await window.tangu?.pickDirectory?.({ purpose: 'project' })
    if (!dir) return
    await get().createInWorkspace({ key: dir, name: dir.split('/').filter(Boolean).pop() || dir, kind: 'local', path: dir }, { here: true })
  },

  cloneGitProject: async () => {
    // 动态引入:对话框带样式和图标,store 不在模块加载时拖它进来
    const cloned = await host.askGitClone()
    if (!cloned) return
    await get().createInWorkspace({ key: cloned.path, name: cloned.name, kind: 'local', path: cloned.path })
  },

  refreshCloudProjects: async (c) => {
    if (tanguDelegatedAdmin()) return // 项目列表在委托管理员的白名单外
    const generation = host.catalogToken()
    try {
      const names = await api.listProjects(focusTarget())
      if (generation === host.catalogToken()) set({ cloudProjects: names })
    } catch { /* 云端不可用/standalone → 保持现值(workspaces() 恒补默认 Tangu) */ }
  },

  addCloudProject: async (name) => {
    const t = get().tr
    const clean = name.trim().slice(0, 100)
    if (!clean) return
    try {
      await api.createProject(homeTarget(), clean)
      set((st) => ({ cloudProjects: st.cloudProjects.includes(clean) ? st.cloudProjects : [...st.cloudProjects, clean] }))
      const ws = get().workspaces().find((w) => w.kind === 'cloud' && w.project === clean)
      if (ws) set({ newChatWs: ws })
    } catch (e: any) {
      get().toast(t('app.createProjectFail', { e: e?.message || e }), true)
    }
  },

  renameSession: async (id, title, auto) => {
    const cur = [...get().sessions, ...get().archivedSessions].find((x) => x.id === id)
    if (cur && (cur.title || '') === title) return // 改名框没改字就失焦:不算改名,不然只是点开看看就把标题锁住了
    set((s) => ({
      sessions: s.sessions.map((x) => (x.id === id ? { ...x, title } : x)),
      archivedSessions: s.archivedSessions.map((x) => (x.id === id ? { ...x, title } : x)),
    }))
    const target = targetForSession(id)
    const generation = host.authGen()
    const listBeforeWrite = appliedSessionRefresh
    const write = () => api.updateSession(target, id, { title, title_source: auto ? 'auto' : 'user' })
    // The automatic title follows a send, not a rename. When the relay is over its per-minute limit it waits and tries again;
    // null = given up because meanwhile the user renamed the chat, the account changed or the chat moved to another computer. A list refresh may have put the old empty title back.
    const writeAuto = async (tries = 3): Promise<unknown> => {
      try { return await write() } catch (e: any) {
        if (e?.status !== 429 || tries <= 1) throw e
        await new Promise((done) => setTimeout(done, AUTO_TITLE_RETRY_MS))
        const now = [...get().sessions, ...get().archivedSessions].find((x) => x.id === id)
        const untouched = !!now && (!now.title || now.title === 'New Chat' || now.title === title)
        return untouched && generation === host.authGen() && sameRef(target.ref, refForSession(id)) ? writeAuto(tries - 1) : null
      }
    }
    try {
      if (await (auto ? writeAuto() : write()) === null) return
      if (auto) { // same reason: show the saved title again if a refresh dropped it
        const saved = (x: SessionRecord) => (x.id === id && (!x.title || x.title === 'New Chat') ? { ...x, title } : x)
        set((s) => ({ sessions: s.sessions.map(saved), archivedSessions: s.archivedSessions.map(saved) }))
      }
      // A refresh started before the PATCH committed may have read the old title.
      if (target.ref.kind === 'home' && generation === host.authGen() && listBeforeWrite !== sessionRefreshSequence) {
        void get().refreshSessions(get().cfg).catch(() => {})
      }
    } catch (e: any) {
      get().toast(get().tr('app.renameFail', { e: e?.message || e }), true)
    }
  },

  setSessionEmoji: async (id, value) => {
    const emoji = normalizeSessionEmoji(value)
    if (value !== null && !emoji) { get().toast(get().tr('session.icon.invalid'), true); return false }
    try {
      const result = await api.updateSession(targetForSession(id), id, { emoji })
      const apply = (x: SessionRecord): SessionRecord => x.id === id ? { ...x, emoji: result.emoji } : x
      set((s) => ({ sessions: s.sessions.map(apply), archivedSessions: s.archivedSessions.map(apply) }))
      return true
    } catch (e: any) { get().toast(get().tr('session.icon.saveFail', { e: e?.message || e }), true); return false }
  },

  archiveSession: async (id, archived) => {
    try {
      await api.updateSession(targetForSession(id), id, { archived })
      // S4:在别的电脑上的会话不在本端列表里,refreshSessions 拉不到它 —— 本地挪到归档区 / 挪回来(打标沿用)
      if (refForSession(id).kind === 'unit') set((s) => {
        const rec = [...s.sessions, ...s.archivedSessions].find((x) => x.id === id)
        if (!rec) return {}
        const moved = { ...rec, archived }
        return archived
          ? { sessions: s.sessions.filter((x) => x.id !== id), archivedSessions: [moved, ...s.archivedSessions.filter((x) => x.id !== id)] }
          : { archivedSessions: s.archivedSessions.filter((x) => x.id !== id), sessions: [moved, ...s.sessions.filter((x) => x.id !== id)] }
      })
      await get().refreshSessions(get().cfg)
      if (archived && get().activeId === id) get().setActiveId(null)
    } catch (e: any) { get().toast(get().tr('app.operationFail', { e: e?.message || e }), true) }
  },

  deleteSession: async (id) => {
    try {
      await api.deleteSession(targetForSession(id), id)
      forgetSession(id)
      forgetUIStateForSession(id) // 卡片状态跟着会话走;存成小组件的按小组件存,不受影响(#1091)
      set((s) => ({ sessions: s.sessions.filter((x) => x.id !== id), archivedSessions: s.archivedSessions.filter((x) => x.id !== id) }))
      forgetHistory(id)
      if (get().activeId === id) get().setActiveId(null)
    } catch (e: any) { get().toast(get().tr('app.deleteFail', { e: e?.message || e }), true) }
  },

  renameWorkspace: async (ws, name) => {
    const t = get().tr
    const newName = name.trim().slice(0, 255)
    if (!newName || ws.system || ws.kind !== 'local') return
    const targets = [...get().sessions, ...get().archivedSessions].filter((s) => s.project_path === ws.key)
    if (!targets.length || newName === ws.name) return
    set((s) => ({
      sessions: s.sessions.map((x) => (x.project_path === ws.key ? { ...x, project_name: newName } : x)),
      archivedSessions: s.archivedSessions.map((x) => (x.project_path === ws.key ? { ...x, project_name: newName } : x)),
    }))
    try { await Promise.all(targets.map((s) => api.updateSession(targetForSession(s.id), s.id, { project_name: newName }))) }
    catch (e: any) { get().toast(t('app.wsRenameFail', { e: e?.message || e }), true) }
  },

  moveSessionToProject: async (sessionId, dir, name) => {
    const cur = get().sessions.find((x) => x.id === sessionId)
    if (!cur) return 'failed'
    const cfg = get().configBySession[sessionId] || cur.agent_config || {}
    if (cfg.soloAgentSlug || cfg.teamSlug || cfg.preset === 'chat') return 'locked'
    if (get().runningBySession[sessionId]) return 'running'
    const prev = { project_path: cur.project_path, project_name: cur.project_name, projectless: cur.projectless }
    const prevCfg = get().configBySession[sessionId]
    const restore = () => set((s) => {
      const configBySession = { ...s.configBySession }
      if (prevCfg) configBySession[sessionId] = prevCfg; else delete configBySession[sessionId]
      return { sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, ...prev } : x)), configBySession }
    })
    set((s) => ({
      sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, project_path: dir, project_name: name, projectless: false } : x)),
      configBySession: { ...s.configBySession, [sessionId]: { ...(prevCfg || {}), cwd: dir, execMode: 'host' } },
    }))
    // 两处都落盘才算挪过去:会话的 project_path(侧栏分组 / 详情)与会话配置的 cwd(引擎按它定工作目录)。
    // 配置没存上就把已改的会话改回去(尽力),不留「分组在新目录、重载后 cwd 还是旧目录」的半截状态。
    let sessionSaved = false
    try {
      await api.updateSession(targetForSession(sessionId), sessionId, { project_path: dir, project_name: name, projectless: false })
      sessionSaved = true
      await saveSessionConfig(sessionId, { cwd: dir, execMode: 'host' })
      return 'moved'
    } catch (e: any) {
      // 会话已改、配置没存上:把会话改回去;改不回去就如实说「挪了一半」,本地留服务端的真实状态(会话在新项目、工作目录还是旧的)
      const reverted = !sessionSaved || await api.updateSession(targetForSession(sessionId), sessionId, prev).then(() => true, () => false)
      if (reverted) restore()
      else set((s) => {
        const configBySession = { ...s.configBySession }
        if (prevCfg) configBySession[sessionId] = prevCfg; else delete configBySession[sessionId]
        return { configBySession }
      })
      get().toast(get().tr(reverted ? 'app.moveToProjectFail' : 'app.moveToProjectHalf', { e: e?.message || e, name }), true)
      return 'failed'
    }
  },

  removeWorkspace: async (ws, opts) => {
    const t = get().tr
    if (ws.system || ws.kind !== 'local') return
    const targets = [...get().sessions, ...get().archivedSessions].filter((s) => s.project_path === ws.key)
    if (!targets.length) return
    try {
      await Promise.all(targets.map((s) => api.deleteSession(targetForSession(s.id), s.id)))
      const ids = new Set(targets.map((s) => s.id))
      ids.forEach(forgetSession)
      ids.forEach((id) => forgetUIStateForSession(id))
      set((s) => ({ sessions: s.sessions.filter((x) => !ids.has(x.id)), archivedSessions: s.archivedSessions.filter((x) => !ids.has(x.id)) }))
      ids.forEach((id) => forgetHistory(id))
      if (get().activeId && ids.has(get().activeId!)) get().setActiveId(null)
      if (opts?.deleteFiles && ws.path) {
        // 相关文件 = 项目里的 .tangu/(引擎 WORKSPACE_DIR_NAME:指令、技能、计划、图标);会话已删,文件进废纸篓可恢复
        const sep = ws.path.includes('\\') ? '\\' : '/'
        await window.tangu?.trashHostPath?.(`${ws.path.replace(/[\\/]+$/, '')}${sep}.tangu`)
          .catch((e: any) => get().toast(t('app.wsTrashFail', { e: e?.message || e }), true))
      }
      get().toast(t('app.wsRemoved', { name: ws.name }))
    } catch (e: any) {
      get().toast(t('app.wsRemoveFail', { e: e?.message || e }), true)
      void get().refreshSessions(get().cfg).catch(() => {})
    }
  },

  removeAgent: async (slug, opts) => {
    const t = get().tr
    const r = await api.deleteAgentDef(homeTarget(), slug, opts)
    if (!r?.ok) throw new Error(t('agentProfile.deleteFailed'))
    set((s) => {
      const agentDefs = s.agentDefs.filter((a) => a.slug !== slug)
      return { agentDefs, defaultAgentSlug: s.defaultAgentSlug === slug ? (agentDefs[0]?.slug || 'xyra') : s.defaultAgentSlug }
    })
    get().refreshAgents()
    void get().refreshSessions(get().cfg).catch(() => {}) // 引擎已把它的私聊归档:挪进归档区,工作区不留「已删除」那行
    window.dispatchEvent(new Event('forsion:agents-changed'))
    window.tangu?.requestMainAction?.('agents-changed')
    return { trashId: r.trashId }
  },

  // ── Agent Desk:聊天右侧演出面板。会话级快照落 localStorage(persistDeskSoon),
  //    重开会话/重启应用时上次展示的内容复活;直播格是流式瞬态,不落快照。 ──
  deskPresent: (sessionId, spec) => {
    if (!deskAcceptsFiles(!!get().desktopConfig?.agentDeskEnabled)) return // always 伴随面 = Desk 不收文件
    const cur = get().deskBySession[sessionId]
    const views = (Array.isArray(spec?.views) ? spec.views : [])
      .filter((v: any) => v && ((v.type === 'file' && typeof v.path === 'string' && v.path)
        || (v.type === 'view' && typeof v.view === 'string' && v.view)))
      .slice(0, 2)
    if (!views.length) return
    const ts = Date.now()
    const items: DeskItem[] = views.map((v: any, i: number) => v.type === 'view'
      ? {
          key: `view:${v.view}@${ts}:${i}`, path: '', name: v.name || deskViewTitle(v.view), at: ts,
          view: { type: v.view, ...(v.params && typeof v.params === 'object' && !Array.isArray(v.params) ? { params: v.params } : {}) },
        }
      : { key: `${v.path}@${ts}:${i}`, path: v.path, name: v.name || v.path.split(/[\\/]/).pop() || v.path, at: ts })
    const size: DeskState['size'] = cur?.userResized
      ? cur.size
      : (spec.size === 'wide' ? 'wide' : spec.size === 'half' ? 'half' : cur?.size || 'half')
    // size 也是形态指令(用户裁决):card=收回卡片,half/wide=展开侧板;不带 size=保持现状。
    // Human Desk 展开着:Agent 不抢右边(r3 §5),half / wide 也不撑开,只在切换件「Agent」那段亮点(humanSeesAgentNews)
    const humanHere = deskSideOf(cur?.mode, get().humanDeskBySession[sessionId]?.open) === 'human'
    const mode: DeskState['mode'] = spec.size === 'card' ? undefined
      : (spec.size === 'half' || spec.size === 'wide') && !humanHere ? 'open' : cur?.mode
    // 落位听钉住(deskReduce 'present'):钉住的格不动,第一样进没钉的格,第二样进「最近放过的」;一格没钉 = 原样整个换掉
    const placed = deskReduce(cur ?? { items: [] }, { type: 'present', items, note: typeof spec.note === 'string' ? spec.note : undefined })
    set((s) => ({ deskBySession: { ...s.deskBySession, [sessionId]: { ...cur, ...placed, size, mode } as DeskState } }))
    persistDeskSoon(sessionId)
    if (humanHere) humanSeesAgentNews(sessionId)
    else if (mode === 'open' && cur?.mode !== 'open') humanYieldsToAgent(sessionId)
  },
  deskAct: (sessionId, action) => {
    const prev = get().deskBySession[sessionId]
    const next = deskReduce(prev ?? { items: [] }, action)
    if (prev && next === (prev as DeskCore)) return
    set((s) => ({ deskBySession: { ...s.deskBySession, [sessionId]: { ...(s.deskBySession[sessionId] ?? { size: 'half' as const }), ...next } as DeskState } }))
    persistDeskSoon(sessionId, true) // 用户动手:立刻落,另一扇窗马上跟
  },
  deskAutoShow: (sessionId, toolId) => {
    if (!deskAcceptsFiles(!!get().desktopConfig?.agentDeskEnabled)) return
    const cur = get().deskBySession[sessionId]
    const cfg = get().configBySession[sessionId] || {}
    const session = get().sessions.find((x) => x.id === sessionId)
    // 面板读文件走 readHostFile,只对本机会话有意义(execMode 未加载时按 project_path 兜底,同 ChatView)。
    if (cfg.execMode ? cfg.execMode !== 'host' : !session?.project_path) return
    let ev: { name?: string; arguments?: string } | undefined
    const msgs = get().messagesBySession[sessionId] || []
    outer: for (let i = msgs.length - 1; i >= 0; i--) {
      for (const e of msgs[i].toolEvents || []) if (e.id === toolId) { ev = e; break outer }
    }
    if (!ev?.name || !DESK_EDIT_TOOLS.has(ev.name)) return
    let raw = ''
    try { raw = String(JSON.parse(ev.arguments || '{}')?.path || '') } catch { return }
    const p = resolveDeskPath(raw, cfg.cwd || session?.project_path || undefined)
    if (!p) return
    const now = Date.now()
    // 直播格必须被磁盘真身替换,节流只防「磁盘格连续重挂」。节流看的是这次会被换掉的那格:
    // 没钉 = 顶格(#790 原样);有钉 = 正演着这份文件的钉住格,否则 Agent 那格。
    const items = cur?.items ?? []
    const hasLive = items.some((x) => x.live?.toolId === toolId)
    const tgt = !items.some((x) => x.pin)
      ? items[0]
      : items.find((x) => x.pin && !x.live && deskPathId(x.path) === deskPathId(p)) ?? items[agentSlot(items)]
    if (!hasLive && !tgt?.live && isDuplicateShow(tgt, p, now)) return
    const item = deskItemFor(p, now)
    set((s) => {
      const c = s.deskBySession[sessionId] ?? { items: [], size: 'half' as const }
      return { deskBySession: { ...s.deskBySession, [sessionId]: { ...c, ...deskReduce(c, { type: 'land', item, toolId }) } } }
    })
    persistDeskSoon(sessionId)
    humanSeesAgentNews(sessionId)
  },
  deskLiveSync: (sessionId, msgId, toolId, tool) => {
    if (!deskAcceptsFiles(!!get().desktopConfig?.agentDeskEnabled)) return
    const cur = get().deskBySession[sessionId]
    const cfg = get().configBySession[sessionId] || {}
    const session = get().sessions.find((x) => x.id === sessionId)
    if (cfg.execMode ? cfg.execMode !== 'host' : !session?.project_path) return
    const top = cur?.items.find((x) => x.live?.toolId === toolId) // 直播格不一定在顶格(上格钉住时在下格)
    const already = !!top
    if (already && top!.path) return // 已上台且路径就位:内容直播由 LivePane 订阅,state 不再动
    // 两格都钉:不上直播,只亮点 —— 点已经亮着就别每段增量都动 state
    if (!already && cur && agentSlot(cur.items) < 0 && cur.fresh === `live:${toolId}`) return
    // 从累积参数里试提目标路径(可能还没流到)
    let p: string | null = null
    const msgs = get().messagesBySession[sessionId] || []
    outer: for (let i = msgs.length - 1; i >= 0; i--) {
      for (const e of msgs[i].toolEvents || []) if (e.id === toolId) {
        // 路径闭合前不认(没闭合时条目 path 留空,界面显示「正在起草…」)
        p = liveDeskPath(e.arguments || '', cfg.cwd || session?.project_path || undefined)
        break outer
      }
    }
    if (already && !p) return
    const item: DeskItem = {
      key: `live:${toolId}`, // key 稳定:路径就位不 remount,tool_result 换磁盘格才 remount
      path: p || '',
      name: p ? (p.split(/[\\/]/).pop() || p) : '…',
      at: Date.now(),
      live: { msgId, toolId, tool },
    }
    let changed = false
    set((s) => {
      const c = s.deskBySession[sessionId] ?? { items: [], size: 'half' as const }
      const next = deskReduce(c, { type: 'live', item })
      if (next.items === c.items && next.fresh === c.fresh) return {}
      changed = true
      return { deskBySession: { ...s.deskBySession, [sessionId]: { ...c, ...next } } }
    })
    if (changed) persistDeskSoon(sessionId) // 直播格本身不落盘,但它可能挤掉了要落盘的磁盘格
    if (changed) humanSeesAgentNews(sessionId)
  },
  deskLiveClear: (sessionId, toolId) => {
    let changed = false
    set((s) => {
      const c = s.deskBySession[sessionId]
      if (!c) return {}
      const next = deskReduce(c, { type: 'liveClear', toolId }) // 带着 bumped 的直播格 → 回到直播前的摆法
      if (next === (c as DeskCore)) return {}
      changed = true
      return { deskBySession: { ...s.deskBySession, [sessionId]: { ...c, ...next } } }
    })
    if (changed) persistDeskSoon(sessionId)
  },
  deskShowFile: (sessionId, path, view, name) => {
    if (!deskAcceptsFiles(!!get().desktopConfig?.agentDeskEnabled)) return
    // 两格都钉着、Agent 正在写这份(直播没上台)时点「正在编辑」行 → 把直播请进来(落位照引用的规则)
    const msgs = get().messagesBySession[sessionId] || []
    const cfg = get().configBySession[sessionId] || {}
    const cwd = cfg.cwd || get().sessions.find((x) => x.id === sessionId)?.project_path || undefined
    let liveItem: DeskItem | null = null
    if (!view && !(get().deskBySession[sessionId]?.items ?? []).some((x) => x.live)) {
      outer: for (let i = msgs.length - 1; i >= 0; i--) {
        for (const e of msgs[i].toolEvents || []) {
          if (e.done || !DESK_EDIT_TOOLS.has(e.name)) continue
          const p = liveDeskPath(e.arguments || '', cwd)
          if (p && deskPathId(p) === deskPathId(path)) {
            liveItem = { key: `live:${e.id}`, path: p, name: p.split(/[\\/]/).pop() || p, at: Date.now(), live: { msgId: msgs[i].id, toolId: e.id, tool: e.name } }
            break outer
          }
        }
      }
    }
    set((s) => {
      const c = s.deskBySession[sessionId] ?? { items: [], size: 'half' as const }
      // 已经是同一份文件的同类视图(点第二条引用)→ 复用原 key:key 一变整个视图重挂
      // (PDF 重下一次、代码重建 CodeMirror)。只换 view.params(新页码/行号),没挂载完的视图
      // 据此以正确位置开场。文件身份键 = pdfPath(PDF 阅读器)/ path(WsFileView)/ filePath(插件文件视图:
      // 接管了 PDF 的插件,同一份的第二条引用也要原地收落点,e2e:pdfcite --plugin 的 P2),
      // **必须非空才算同一份** —— 两个都没带路径参数的视图不能被判成同一个。
      const fileKeyOf = (v?: { type: string; params?: Record<string, unknown> } | null): unknown =>
        v?.params?.pdfPath ?? v?.params?.path ?? v?.params?.filePath
      const sameView = (x: DeskItem): boolean => !!view && x.view?.type === view.type
        && fileKeyOf(view) != null && fileKeyOf(x.view) === fileKeyOf(view)
      // 直播格写完前不换内容(点的是 Desk 上已有的 → 条目不动,只展开);落位规则见 deskPlan.deskCite
      const item = liveItem ?? { ...deskItemFor(path, Date.now(), name), ...(view ? { view } : {}) }
      const next = deskReduce(c, { type: 'cite', path, item, sameView })
      // 用户点了「正在编辑」入口 = 用户动作,直接展开(卡片态 → 侧板)
      return { deskBySession: { ...s.deskBySession, [sessionId]: { ...c, ...next, mode: 'open' as const } } }
    })
    persistDeskSoon(sessionId, true)
    requestChatRight(sessionId, 'desk')
    humanYieldsToAgent(sessionId) // 你点的引用 / 「正在编辑」:右边换成 Agent Desk
  },
  deskShowMode: (sessionId, view, opts = {}) => {
    if (!deskAcceptsFiles(!!get().desktopConfig?.agentDeskEnabled)) return false
    // key 按会话和视图定死:同一样东西再放一次还是它,不重挂
    const item: DeskItem = { key: `mode:${view.type}:${sessionId}`, path: '', name: deskViewTitle(view.type), at: Date.now(), view: { ...view, params: { ...view.params, sessionId } } }
    get().deskAct(sessionId, { type: 'mode', item, place: opts.place, keep: opts.keep, show: opts.show })
    if (opts.open) {
      get().patchDesk(sessionId, { mode: 'open' })
      requestChatRight(sessionId, 'desk')
    } else humanSeesAgentNews(sessionId)
    return true
  },
  patchDesk: (sessionId, patch) => {
    set((s) => {
      // upsert:卡片态是默认态,展开/拖宽可能发生在 desk 态还没建过的时候
      const c = s.deskBySession[sessionId] ?? { items: [], size: 'half' as const }
      return { deskBySession: { ...s.deskBySession, [sessionId]: { ...c, ...patch } } }
    })
    persistDeskSoon(sessionId)
    // 一次只展开一块:Agent Desk 展开了,Human Desk 就收回(Agent 自己撑开的那几处在调用前已判过 Human Desk 在不在)
    if (patch.mode === 'open') humanYieldsToAgent(sessionId)
    else if ('mode' in patch) armHumanPause(sessionId)
  },
  humanDeskAct: (sessionId, action) => {
    if (action.type === 'agentNews') { humanSeesAgentNews(sessionId); return } // 插件结果卡片那条落点(PluginToolCard)
    if (action.type === 'tabHere') {
      // 拿到主区的那个标签在这扇窗里看得见 / 看不见了(HumanDesk.tsx 的标签监视):看得见 = 在场,撤表、接着看;看不见 = 起表
      const h = get().humanDeskBySession[sessionId]
      if (!h?.out) return
      if (!!h.tabHere !== action.here || (action.here && h.paused)) {
        set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...s.humanDeskBySession[sessionId], tabHere: action.here ? true : undefined, ...(action.here ? { paused: undefined } : {}) } } }))
      }
      if (action.here) disarmHumanPause(sessionId); else armHumanPause(sessionId)
      return
    }
    if (action.type === 'section') {
      const h = get().humanDeskBySession[sessionId]
      if (!h || JSON.stringify(h.section ?? null) === JSON.stringify(action.section ?? null)) return
      set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...s.humanDeskBySession[sessionId], section: action.section } } }))
      return
    }
    const prev = get().humanDeskBySession[sessionId] ?? {}
    const next = humanDeskReduce(prev, action)
    // 「继续看」也撤掉自动暂停(你明说要接着看);放上来 / 拿掉换了东西,小节作废
    const runtime = action.type === 'resume' && prev.paused ? { paused: undefined }
      : action.type === 'put' || action.type === 'remove' ? { section: undefined, tabHere: undefined }
      // 拿到主区:东西不在 Human Desk 上了 → 这扇窗的展开收回(右边空出来);小节留着,主区那个标签接着算
      : action.type === 'takeOut' ? { open: undefined, agentDot: undefined } : null
    if (next !== prev || runtime) {
      set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...(s.humanDeskBySession[sessionId] ?? {}), ...next, ...runtime } } }))
      if (next !== prev) persistHumanDesk(sessionId)
    }
    // 你往 Human Desk 放东西 = 你的动作:右边切到 Human Desk(r3 §5)
    if (action.type === 'put') { get().setDeskSide(sessionId, 'human'); return }
    if (action.type === 'retarget') return // 改名跟路径:在不在场、离开的表都不动
    disarmHumanPause(sessionId)
    // 拿到主区:在不在场改看那个标签(监视一会儿报 tabHere);先起表,标签一露面就撤
    if (action.type === 'takeOut') { armHumanPause(sessionId); return }
    // 不在 Human Desk 上点的「继续看」(卡片上):接着看,离开的表重新起
    if (action.type === 'resume' && deskSideOf(get().deskBySession[sessionId]?.mode, get().humanDeskBySession[sessionId]?.open) !== 'human') armHumanPause(sessionId)
  },
  setDeskSide: (sessionId, side) => {
    const cur = get().deskBySession[sessionId]
    if (side) requestChatRight(sessionId, 'desk')
    if (side === 'agent') { get().patchDesk(sessionId, { mode: 'open' }); return }
    if (cur?.mode === 'open') get().patchDesk(sessionId, { mode: undefined })
    if (side === 'human' && get().humanDeskBySession[sessionId]?.out) {
      // 东西在主区:展开的这块只是占位(转到标签页 / 放回来),不算回来看 —— 暂停照旧跟着那个标签走
      set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...s.humanDeskBySession[sessionId], open: true } } }))
      if (!get().humanDeskBySession[sessionId]?.tabHere) armHumanPause(sessionId)
      return
    }
    if (side === 'human') {
      disarmHumanPause(sessionId)
      set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...(s.humanDeskBySession[sessionId] ?? {}), open: true, paused: undefined } } }))
      return
    }
    const h = get().humanDeskBySession[sessionId]
    if (h?.open) set((s) => ({ humanDeskBySession: { ...s.humanDeskBySession, [sessionId]: { ...s.humanDeskBySession[sessionId], open: undefined } } }))
    armHumanPause(sessionId)
  },
  send: async (text, attachments, workspaceFiles, skillIds, mentions, targetSessionId, fromQueue, holdFailed, opts) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (sid && movingSessions.has(sid)) { get().toast(get().tr('app.sessionMoving'), true); return false }
    if (sid) markSending(sid, 1)
    try { return await get().sendNow(text, attachments, workspaceFiles, skillIds, mentions, targetSessionId, fromQueue, holdFailed, opts) } finally { if (sid) markSending(sid, -1) }
  },

  sendNow: async (text, attachments, workspaceFiles, skillIds, mentions, targetSessionId, fromQueue, holdFailed, opts) => {
    track('chat.send')
    const t = get().tr
    let sid = targetSessionId === undefined ? get().activeId : targetSessionId
    const stopping = sid && get().stoppingBySession[sid]
    if (sid && stopping && !(await stopRequests.get(sid))) return false
    const wasNewChat = !sid
    let implicitInit: AgentConfig | null = null
    let implicitModelId: string | undefined // 隐式建会话时定下的模型(含项目默认):首轮 run 必须用同一个,否则「会话记的是项目模型、第一句却跑在全局模型上」
    if (!sid) {
      const panelChanged = opts?.onPanelCreated && panelCreationGuard()
      // S2:焦点刚切到「我的电脑」时,它的家目录 / 默认工作区还在路上(/unit/config):等一下(≤3s),
      // 否则第一条消息会按「没有 host FS 路径」建出沙箱会话
      if (focusRef().kind === 'unit' && host.focusProfilePending()) await Promise.race([host.focusProfilePending(), delay(3000)])
      if (panelChanged?.()) return false
      // S4:位置与下面的项目目录在同一段同步代码里定下(见 createInWorkspace),回来即绑定
      const loc = focusRef()
      const ws = resolveNewSessionWorkspace(get(), currentPlatform())
      // 设备页(unitPage)与 managed 同判:引擎是对方的 managed 引擎,有真实 host FS(defaultWsDir/homeDir
      // 已经 /unit/config 透传)。判成 external 会把新对话全建成云端 sandbox —— host 工具整个消失
      // (desk_present「当前环境没有该工具」)、直连模型被过滤、药丸显示「选择模型」(2026-08-24 用户实报三症状同根)。
      const hostCapable = isHostCapable(get())
      // 模式先于工作区(与空态药丸、createInWorkspace 同源 newSessionPreset):chat 会话恒 projectless + sandbox,
      // 不进默认 Tangu Project(否则全用户 chat 挤进同一个 proj:Tangu 容器/kernel,per-session 语义全失,方案 D8)。
      const preset = newSessionPreset(get().sessionMode, ws, currentPlatform())
      const chat = preset === 'chat'
      const rootless = chat || ws?.kind === 'rootless'
      const dirs = newSessionDirs(get())
      const path = chat ? null : ws
        ? (ws.kind === 'local' ? (ws.path || dirs.defaultWsDir || dirs.homeDir || null) : null)
        : (hostCapable ? (dirs.defaultWsDir || dirs.homeDir || null) : null)
      // 云沙箱新会话一律落云端 Project(选择器未选 = 默认 Tangu 项目):文件跨会话共享且 Penzor 可见。
      // 无根会话刻意不传 Project:引擎按 session 隔离临时工作区,不会混进默认 Tangu Project。
      const cloudProject = rootless ? null : path ? null : (ws?.kind === 'cloud' ? (ws.project || DEFAULT_CLOUD_PROJECT) : DEFAULT_CLOUD_PROJECT)
      // 模型**当场固化**(记忆兜底也算,同下面的 agentSlug):不传的话引擎按 profile.defaultModelId
      // 落库,而输入栏显示的是 newChatModelId() —— 两边一错开就是「发送后药丸跳回默认模型」。
      // 项目默认项:缓存命中直接用(setActiveId / setNewChatWs 已预取);冷缓存 = 重启后第一次隐式新会话(默认工作区从不经 setNewChatWs)
      // → 等一次本地 GET(≤1.5s,同 createInWorkspace),否则默认工作区的项目默认项首条消息就漏掉(codex 评审 09-23)。家目录引擎拒收,跳过。
      // 与选择条状态句同源(newChatProjectPath):非 chat 且落点是项目工作区时 path 恰为 ws.path(isProjectWorkspace 要求 local + path)。
      const projectPath = newChatProjectPath(get(), currentPlatform())
      const projectDefaults = projectPath ? projectDefaultsForNewSession(await get().ensureProjectSettings(projectPath).catch(() => null), get().teams) : { config: {} }
      if (panelChanged?.()) return false
      const model_id = opts?.fresh?.model || get().newChatModel || projectDefaults.model || newChatModelId(get())
      // 初始配置先算好、随建会话请求原子落库(老引擎忽略 agent_config → 回来为空 → 补 PUT;同 createInWorkspace)。
      // 显式选择(newChatCfg)> 项目默认 > 上次用的档位(newSessionConfig)。
      const draft = newSessionConfig(stickyDefaults(get().desktopConfig, !!path, preset, get().newChatCfg.agentSlug || projectDefaults.config.agentSlug || get().defaultAgentSlug), projectDefaults.config,
        opts?.fresh?.thinkingLevel ? { ...get().newChatCfg, thinkingLevel: opts.fresh.thinkingLevel, ultra: false } : get().newChatCfg)
      const base = applyPreset(path
        ? { ...draft, execMode: 'host', cwd: path }
        // 草稿里的额外文件夹(ExtraFolders)只给本机会话:云端 / 无项目 / Chat 会话不带(那里看不到那几枚胶囊,带进去就是没人看见的授权)
        : { ...draft, execMode: 'sandbox', cwd: undefined, extraRoots: undefined, ...(cloudProject ? { workspaceProject: cloudProject } : {}) }, preset)
      // P1-K7a(S6):在那台电脑上建的会话不带手机本地的 Amadeus 根 / 云端项目名 / 外部引擎等(remoteSafeInit)
      const init: AgentConfig = settleModes(loc.kind === 'unit' ? remoteSafeInit(base) : withAmadeusWorkspace(base, activeAmadeusRoot()))
      // 新会话生效的 agent 当场固化(默认兜底也算):不落库的话后续轮次会随易变的
      // defaultAgentSlug 重新解析,同一会话可能「换人」。
      if (!init.agentSlug && get().defaultAgentSlug) init.agentSlug = get().defaultAgentSlug
      let createErr: unknown = null
      const created = await api.createSession(targetForRef(loc) ?? focusTarget(), {
        ...(path
          ? { project_path: path, project_name: ws?.name || t('app.defaultWorkspace') }
          : rootless ? { projectless: true }
          : { project_name: cloudProject! }),
        ...(model_id ? { model_id } : {}),
        agent_config: init,
      }).catch((e) => { createErr = e; return null })
      if (panelChanged?.()) return false
      if (!created || bindSession(created.id, loc) === 'conflict') {
        // P1-K7a:在那台电脑上被拒 → 粘滞拒绝(设备状态)+ 那句本地化的拒绝原因(开关关着 / 等那台允许 …),而不是笼统的「建不了」
        if (loc.kind === 'unit' && createErr) {
          noteDeviceRefusal(loc.unitId, createErr)
          get().toast((createErr as Error)?.message || t('app.cannotCreateSession'), true)
        } else get().toast(t('app.cannotCreateSession'), true)
        return false
      }
      if (loc.kind === 'unit') clearDeviceSticky(loc.unitId)
      const s = withLocation(created)
      // 草稿里的额外文件夹(ExtraFolders)是给这一个会话的授权:本机会话建成、带走了它们,就从草稿拿掉,否则会不声不响带进之后每个新对话。
      // 建失败的不清(原样留着重发);这个会话没带走的也不清(云端 / Chat / 建在别的电脑上:胶囊只是暂时不显示,回到本机项目时还在)。
      // 只拿掉这个会话真带走的那几个:建会话请求在途时又加进草稿的,留给下一个新对话。
      const took = path && loc.kind !== 'unit' ? init.extraRoots || [] : []
      set((st) => {
        const { extraRoots: drafted, ...rest } = st.newChatCfg
        const left = (drafted || []).filter((r) => !took.includes(r))
        return { sessions: [s, ...st.sessions], ...(drafted && left.length !== drafted.length ? { newChatCfg: left.length ? { ...rest, extraRoots: left } : rest } : {}) }
      })
      // 必须先标记再 setActiveId:setActiveId 内部会 void loadSessionHistory,新会话此刻服务端
      // 配置还是空的,拉回来会把下面刚写入的 init(含选中的 agentSlug/thinkingLevel)整体
      // 冲掉 → 第二轮就「换人」。先标记使其 no-op。
      loadedHistory.add(s.id)
      if (opts?.onPanelCreated) opts.onPanelCreated(s.id)
      else {
        sessionCreatedFor(text, s.id)
        get().setActiveId(s.id)
      }
      sid = s.id
      implicitInit = init
      implicitModelId = model_id
      set((st) => ({ configBySession: { ...st.configBySession, [s.id]: init } }))
      if (!s.agent_config) void backfillSessionConfig(s.id, init)
    }
    const sessionId = sid
    const version = get().runControlBySession[sessionId]?.stopVersion
    const stoppedSinceSend = () => get().runControlBySession[sessionId]?.stopVersion !== version
    // agent 刚改了本会话模型 / 思考档、对账还在飞 → 先等它落地再读 store(下面的配置与 sessionModelId 都在这之后读)
    // 等待期间同会话的第二次 send 不受理(见 sendsAwaitingSync);检查与登记同步完成,中间不许有 await。
    // 没有在途对账就不登记、不 await:与引入等待之前逐字同路,连发的程序化调用照旧各自起跑。
    if (!wasNewChat) {
      if (sendsAwaitingSync.has(sessionId)) return false
      if (agentConfigSyncs.has(sessionId)) {
        sendsAwaitingSync.add(sessionId)
        try { await waitAgentConfigSync(sessionId) } finally { sendsAwaitingSync.delete(sessionId) }
      }
    }
    if (opts?.scope && opts.scope !== sessionTargetScope(targetForSession(sessionId))) return false
    host.act(wasNewChat ? 'chat.new' : 'chat.send', { s: sessionId.slice(0, 6), text })
    // Agent Desk:新一条用户消息解除「用户关过面板」的静音。
    const storedAgentConfig = implicitInit || get().configBySession[sessionId] || {}
    // P1-K7a(K7 §4.1 run 路径字段):会话在「我的电脑」上 → 不并手机的 Amadeus 根、不带手机设置里的生图 / 视觉模型(那台有它自己的)
    const onUnit = refForSession(sessionId).kind === 'unit'
    const scopedAgentConfig = onUnit ? storedAgentConfig : withAmadeusWorkspace(storedAgentConfig, activeAmadeusRoot())
    let agentConfig = { ...scopedAgentConfig }
    // 09-16 起团队模式没有轮数上限 / 强度(成员各自以 DONE 表态收场):老会话存下来的这两个键不再随 run 发出,
    // 否则引擎会把 groupMaxRounds 当成显式硬上限(那是留给讨论 / Historian 辅助等内部调用方的)。存值不动,只是不带。
    delete (agentConfig as Record<string, unknown>).groupMaxRounds
    delete (agentConfig as Record<string, unknown>).groupIntensity
    // 存量本机会话第一次发送时补齐系统 Vault 根:不仅本轮权限生效,后续 UI/重启也保持同一工作范围。
    if (!implicitInit && scopedAgentConfig !== storedAgentConfig) {
      set((st) => ({ configBySession: { ...st.configBySession, [sessionId]: scopedAgentConfig } }))
      void saveSessionConfig(sessionId, { extraRoots: scopedAgentConfig.extraRoots }).catch(() => {})
    }
    if (pinsDefaultAgent(agentConfig) && get().defaultAgentSlug) {
      // 插件任务会话不钉(见 sessionAgent.ts):插件每轮重定 agentSlug,钉了这一轮就换成缺省 Agent 来答。
      // 会话没有显式选 agent → 用全局默认兜底,并**固化进会话配置**(本地 + 后端)。
      // defaultAgentSlug 是易变全局(启动异步刷新/用户改默认),不固化的话同一会话前后两轮
      // 可能解析出不同 agent(实例:turn1 qinche → turn2 xyra「换人」)。
      agentConfig.agentSlug = get().defaultAgentSlug
      const pinned = { ...(get().configBySession[sessionId] || {}), agentSlug: agentConfig.agentSlug }
      set((st) => ({ configBySession: { ...st.configBySession, [sessionId]: pinned } }))
      void saveSessionConfig(sessionId, { agentSlug: pinned.agentSlug }).catch(() => {})
    }
    if (skillIds?.length) agentConfig.requestedSkillIds = skillIds
    const seedFrom = get().seedOnceBySession[sessionId]
    if (seedFrom) agentConfig.groupSeedSessionId = seedFrom // 发送成功后才清(下面 startRun 之后):网络失败重试仍要带上
    if (mentions?.priorityAgent) agentConfig.priorityAgent = mentions.priorityAgent
    if (mentions?.mentionAgents?.length) agentConfig.mentionedAgentSlugs = mentions.mentionAgents
    if (mentions?.mentionProjects?.length) agentConfig.mentionedProjects = mentions.mentionProjects // 私聊里 @项目派遣(run 事实,不落库)
    // Ultra 的资格按本条 run 的实际配置结算(换过引擎 / 进了团队模式 / 档位不是 max 的会话不带它),与药丸显示同一口径;团队模式下不带计划模式。
    agentConfig = runDefaults(get(), agentConfig, onUnit)
    try { if (localStorage.getItem(SHOW_SYSTEM_PROMPT_KEY) === '1') agentConfig.debugSystemPrompt = true } catch { /* ignore */ }
    if (workspaceFiles?.length) {
      try {
        const uploaded = await api.uploadWorkspaceFiles(targetForSession(sessionId), sessionId, workspaceFiles.map((f) => ({ path: f.name, content: f.data, encoding: 'base64' as const, mimeType: f.mimeType })))
        requireUploaded(uploaded, workspaceFiles.length)
        get().toast(t('app.filesUploaded', { count: workspaceFiles.length }))
      } catch (e: any) {
        get().toast(t('app.workspaceUploadFail', { e: e?.message || e }), true)
        return false // Keep the draft and its files. Never start or steer a run without its input.
      }
    }
    // 借 Comma:startRun 没成的那条落在会话末尾,带丢弃 / 重试(failedSend.ts);随后 return true = 输入框照常清空,字在那条气泡里。
    // 手打和明确重试走 holdFailed，普通排队消息由队列自己查回执。
    // steer 失败不走这条(照旧提示 + 字留在输入框):插话被引擎收下后要到迭代边界才进历史,重试前查不出它到没到,会插两遍(Codex 评审)。
    const requestId = opts?.requestId || newRequestId()
    const scope = opts?.scope || sessionTargetScope(targetForSession(sessionId))
    if (scope !== sessionTargetScope(targetForSession(sessionId))) return false
    const known = holdFailed ? (get().messagesBySession[sessionId] || []).map(m => m.id) : []
    const recordFailed = (sid: string, e: any): void => {
      const at = Date.now()
      const uncertain = !e?.status || e.status >= 500 || e.status === 408
      const review = e?.status === 409
      const item: FailedSend = { scope, requestId, retryOf: opts?.retryOf, uncertain, review, id: `failed-${at}-${Math.random().toString(36).slice(2, 6)}`, text, attachments, make: opts?.make, skillIds, mentions, reason: failReason(e), detail: String(e?.message || e), at, known }
      set((st) => ({ failedBySession: { ...st.failedBySession, [sid]: [...(st.failedBySession[sid] || []), item] } }))
    }
    if (stoppedSinceSend() || (fromQueue && get().runControlBySession[sessionId]?.paused)) return false
    const activeRunId = get().runningBySession[sessionId]
    if (opts?.pin && (activeRunId || !retryMatches(get().messagesBySession[sessionId] || [], opts.pin))) return false
    if (opts?.requestId && (activeRunId || (!fromQueue && queueBusy(get(), sessionId)))) return false
    if (!fromQueue) resumeQueue(get, set, sessionId)
    // 排队(先于 steer 判):队里已有东西 / 压缩或排队消息在途 / 运行中的 /refine(引擎只在 run 开头认它)→ 排到队尾,保住先后。
    // 空闲时队里还有(上一条排队消息没发出去)也走队:入队即试着取,顺带重试卡住的队首。
    // ponytail: 排队消息只带正文 + 附件(同 steer),@ 提及 / 技能钉选不随队。
    // 「另起话题」(opts.newTopic)进了队也不带:队里的只在 run 收尾后才发,那时已没有手头的活可挪(同 409 回退)。
    if (!fromQueue && (queueBusy(get(), sessionId) || (activeRunId && /^\/refine(\s|$)/.test(text)))) {
      queueAfterRun(set, sessionId, { text, attachments, make: opts?.make })
      set((s) => ({ steerSentBySession: { ...s.steerSentBySession, [sessionId]: [...(s.steerSentBySession[sessionId] || []), text] } }))
      drainQueued(get, set, sessionId)
      return true
    }
    if (activeRunId) {
      try {
        const target = targetForSession(sessionId)
        const sr = await steerRun(target, activeRunId, { message: text, attachments, ...(opts?.newTopic ? { newTopic: true } : {}), ...(opts?.make ? { make: opts.make } : {}) })
        if (scope !== sessionTargetScope(targetForSession(sessionId))) return false
        if (stoppedSinceSend() && (!sr.ok || get().runningBySession[sessionId] !== activeRunId)) {
          if (sr.ok && sr.userMessageId && get().messagesBySession[sessionId]?.some(m => m.id === sr.userMessageId)) return true
          // A rejected panel send stays in its original draft, including its structured references.
          if (!opts?.panelDraftKey) restoreStoppedInput(sessionId, [{ text, attachments }], true)
          return false
        }
        if (sr.ok) {
          // G2 所有权转移:用户此刻在**这个**窗口/这台设备说话,界面动作就该落在这里。
          // 只在 startRun 处认领的话,「A 设备起 run、用户换到 B 设备追一句」会让 A 替 B 执行并
          // 回报成功,而 B 什么都不动;A 已关闭时 B 则永远超时(Codex 评审 2026-09-04 P1-3)。
          // 转向是显式的用户动作,拿它当归属信号是安全的 —— 不会像「恢复订阅也认领」那样把
          // 扇出放回来。
          uiActionOwnedRuns.set(activeRunId, target.via)
          // 不直接上屏:消息进「steer 等待区」,引擎在迭代边界注入并发 turn_boundary 后才进对话
          // (此前的立即上屏是谎报——引擎此刻还没读到它)。入队即记 ↑ 历史(类 pi):删/撤回后仍可找回。
          set((s) => steerAcceptPatch(s, sessionId, activeRunId, { id: sr.userMessageId || `u-${Date.now()}`, text, attachments, ...(opts?.panelDraftKey ? { panelDraftKey: opts.panelDraftKey } : {}), ...(opts?.make ? { make: opts.make } : {}) }))
          return true
        }
      } catch (e: any) { get().toast(t('app.sendFail', { e: e?.message || e }), true); return false }
    }
    // 与输入栏「显示的模型」(mvModelId)同一回退链:newChat/会话模型 → 全局 cfg.modelId → 后端默认模型。
    // 否则新会话(未显式选模型、cloud.defaultModel 又空)会发出空 model_id → 后端 400「model_id required」。
    const sessionModelId = wasNewChat
      ? (implicitModelId || newChatModelId(get()))
      : sessionModel(get(), sessionId)
    const quotaFallback = Date.now() - (quotaFallbackNext.get(sessionId) ?? 0) < 15_000
    quotaFallbackNext.delete(sessionId)
    // 卡片上用户做过、模型还没看到的(勾选 / 输入 / 按钮改过的值,#1086 03a):随这条消息带给引擎,只进本轮上下文。
    // 小组件卡的状态归小组件自己(对话 / 卡片区 / 仪表盘共用一份),这里不带。读不了就不带,不挡发送。
    let cards: ReturnType<typeof pendingUICards> = []
    try {
      const desktop = currentPlatform() === 'desktop'
      cards = pendingUICards(sessionId, get().messagesBySession[sessionId] || [], currentLocale() === 'en' ? 'en' : 'zh', { skip: (ev) => desktop && !!savedWidgetOf(ev.result) })
    } catch { cards = [] }
    try {
      const sentCards = cards.filter((c) => !c.carried), uiState = sentCards.map((c) => c.snapshot)
      const target = targetForSession(sessionId)
      const receiptRequest = startRun(target, { sessionId, requestId, ...(opts?.voiceStarted && { voiceCall: true, ephemeralHint: CASCADE_VOICE_HINT }), retryOf: opts?.retryOf, message: text, modelId: sessionModelId, attachments, agentConfig, ...(quotaFallback ? { quotaFallback } : {}), ...(uiState.length ? { uiState } : {}), ...(opts?.make ? { make: opts.make } : {}) })
      const starting: PendingStart = { receipt: receiptRequest, scope }
      set(s => controlPatch(s, sessionId, { starting }))
      let r: Awaited<typeof receiptRequest>
      try { r = await receiptRequest } finally {
        if (get().runControlBySession[sessionId]?.starting === starting) set(s => controlPatch(s, sessionId, { starting: undefined }))
      }
      if (scope !== sessionTargetScope(targetForSession(sessionId))) return false
      opts?.voiceStarted?.(r.runId)
      // A status read can identify and stop the run before the POST returns.
      if (starting.stoppedId === r.runId) return true
      // 只记引擎回执写进上下文的卡(+ 本条正文自带状态的卡);老引擎不回执 → 留到下次再带,无害。
      markUICardsSent(seenUICards(cards, r.uiStateSeen))
      // Under the message (#1097): what reached the model, as sent; what the engine did not confirm, said as such.
      const receipt = uiStateReceipt(uiState, r.uiStateSeen || [])
      const unconfirmed = sentCards.filter((c) => !receipt.some((x) => x.callId === c.snapshot.callId && x.documentId === c.snapshot.documentId))
        .map((c) => ({ callId: c.snapshot.callId, documentId: c.snapshot.documentId, title: c.snapshot.title, lists: c.snapshot.checklists.length }))
      const uiCarry = receipt.length || unconfirmed.length ? { cards: receipt, ...(unconfirmed.length ? { unconfirmed } : {}) } : undefined
      if (typeof window !== 'undefined') window.tangu?.reportComputerUseChat?.('start', sessionId, r.runId)
      uiActionOwnedRuns.set(r.runId, target.via) // G2:本窗口是这条 run 的发起者 → 只有本窗口执行它的界面动作
      if (seedFrom) set((st) => { const next = { ...st.seedOnceBySession }; delete next[sessionId]; return { seedOnceBySession: next } })
      // 助手身份盖章:外部引擎名 / Normal Agent / 群聊由 group_speaker 逐发言人盖(见 agentStamp)。
      const stamp = agentStamp(get(), agentConfig)
      const source: RetrySource = { failedRunId: r.runId, scope, skillIds, mentions }
      const sentAt = Date.now()
      set((s) => ({
        ...touchSessionActivity(s, sessionId, sentAt),
        messagesBySession: { ...s.messagesBySession, [sessionId]: [
          ...(s.messagesBySession[sessionId] || []).filter(m => !opts?.retryOf || (m as UiMessage & RetrySource).failedRunId !== opts.retryOf),
          ...((s.messagesBySession[sessionId] || []).some(m => m.id === r.userMessageId) ? [] : [
            { id: r.userMessageId, role: 'user' as const, content: text, attachments, status: 'done' as const, timestamp: sentAt, ...(uiCarry ? { uiCarry } : {}), ...(opts?.make ? { make: opts.make } : {}) },
          ]),
          { ...source, id: r.assistantMessageId, role: 'assistant', content: '', status: 'streaming', timestamp: sentAt + 1, ...stamp },
        ] },
      }))
      get().subscribeRun(sessionId, r.runId, r.assistantMessageId, true)
      set((s) => ({ usageBySession: { ...s.usageBySession, [sessionId]: { ctx: s.usageBySession[sessionId]?.ctx || 0, base: s.usageBySession[sessionId]?.base || 0, live: 0 } } }))
      const sess = get().sessions.find((s) => s.id === sessionId)
      if (sess && (!sess.title || sess.title === 'New Chat') && !sess.agent_config?.soloAgentSlug) void get().renameSession(sessionId, text.slice(0, 30), true) // 私聊没起过题时显示 Agent 名(soloSessionTitle)
      return true
    } catch (e: any) {
      if (scope !== sessionTargetScope(targetForSession(sessionId))) return false
      // Keep an explicit rejection editable. A lost receipt must go through the usual request-id check.
      const rejected = opts?.panelDraftKey && e?.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 409
      if (!holdFailed || rejected) { get().toast(t('app.sendFail', { e: e?.message || e }), true); return false }
      recordFailed(sessionId, e)
      return true
    }
  },

  withdrawSteer: async (sessionId, msgId) => {
    const item = (get().steerPendingBySession[sessionId] || []).find((p) => p.id === msgId)
    if (!item) return null
    const runId = get().runningBySession[sessionId]
    if (runId && !item.localOnly) {
      const r = await cancelSteer(targetForSession(sessionId), runId, msgId).catch(() => ({ ok: false, gone: false }))
      // 来不及(已注入/引擎已收尾):等待区的这条交给 turn_boundary 或 endRun 收拾,别在这里硬拔。
      if (!r.ok) return null
    }
    set((s) => ({ steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: (s.steerPendingBySession[sessionId] || []).filter((p) => p.id !== msgId) } }))
    if (item.kind !== 'compact' && item.kind !== 'retry') notifySteerDropped(sessionId, [{ id: item.id, text: item.text }])
    if (resumeQueue(get, set, sessionId)) drainQueued(get, set, sessionId)
    tanguCount('chatSteerWithdraw')
    return { text: item.text, attachments: item.attachments }
  },

  steerNow: async (targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    const runId = get().runningBySession[sid]
    if (!runId || !(get().steerPendingBySession[sid] || []).some((p) => !p.localOnly) || get().stoppingBySession[sid]) return
    resumeQueue(get, set, sid)
    tanguCount('chatSteer')
    try {
      const result = await expediteSteer(targetForSession(sid), runId)
      if (result.ok && get().runningBySession[sid] === runId) get().toast(translate('appstore.steerQueued'))
      // Only turn_boundary removes the queued messages, including their attachments.
    } catch (e: any) {
      get().toast(translate('appstore.steerFailed', { e: e?.message || String(e) }), true)
    }
  },

  stop: (targetSessionId, source = 'user') => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return Promise.resolve(true)
    const control = get().runControlBySession[sid]
    const pending = get().stoppingBySession[sid] && stopRequests.get(sid)
    if (pending) {
      if (source === 'user' && !control?.paused) pauseQueue(set, sid)
      return pending
    }
    const target = targetForSession(sid)
    const scope = sessionTargetScope(target)
    const sameTarget = () => scope === sessionTargetScope(targetForSession(sid))
    let runId = get().runningBySession[sid]
    if (source === 'user') pauseQueue(set, sid)
    const markStopping = (id: string) => set(s => ({ stoppingBySession: { ...s.stoppingBySession, [sid]: id } }))
    markStopping(runId || 'pending')
    get().toast(translate('appstore.stopping'))
    const starting = control?.starting
    let confirmed = false
    const request: Promise<boolean> = (async () => {
      try {
        if (!runId) {
          if (starting) {
            if (starting.scope !== scope) return false
            const found = new Promise<string>(resolve => { starting.discovered = resolve })
            runId = await Promise.race([starting.receipt.then(r => r.runId), found])
            starting.discovered = undefined
          } else {
            const snapshot = await listActiveRuns(target, sid)
            if (!sameTarget()) return false
            const runs = runsForSession(get(), sid, snapshot)
            if (snapshot.length && !runs.length) throw new Error(translate('agentrun.stopUnconfirmed'))
            const live = runs.find(r => r.status === 'running') ?? runs.find(r => r.status === 'queued')
            runId = get().runningBySession[sid] || live?.id || ''
            if (!runId) {
              if (live || runs.some(r => !['done', 'failed', 'aborted', 'interrupted'].includes(r.status))) throw new Error(translate('agentrun.stopUnconfirmed'))
              confirmed = true
              set(s => controlPatch(s, sid, { detached: false, unconfirmed: false }))
              return true
            }
          }
          if (!sameTarget() || !runId) return false
          markStopping(runId)
        }
        tanguCount('chatStop')
        tanguModelCount('stop', effectiveModelOf(get(), sid))
        stoppedRuns.add(runId)
        planAutoStart.delete(runId)
        const status = await abortRunAndWait(target, runId, sid)
        if (!sameTarget()) return false
        confirmed = true
        if (starting) starting.stoppedId = runId
        if (get().runningBySession[sid] !== runId) {
          set(s => controlPatch(s, sid, { detached: false, unconfirmed: false }))
          return status !== 'failed'
        }
        if (!stopTerminals.has(runId)) {
          set((s) => ({ messagesBySession: { ...s.messagesBySession, [sid]: (s.messagesBySession[sid] || []).map((m) =>
            m.status === 'streaming' ? { ...m, live: undefined, ...endThink(m),
              // An engine exit during cancellation also ends this run.
              status: status === 'aborted' || status === 'interrupted' ? 'stopped' as const : status === 'failed' ? 'error' as const : 'done' as const,
              ...(status === 'failed' ? { error: translate('agentrun.stopUnconfirmed') } : {}),
            } : m) } }))
          endRun(set, get, sid, runId, status === 'aborted' || status === 'interrupted' ? 'aborted' : 'failed')
        }
        return status !== 'failed'
      } catch (e: unknown) {
        if (!sameTarget()) return false
        get().toast(translate('appstore.stopFailed', { e: e instanceof Error ? e.message : String(e) }), true)
        return false
      }
    })().finally(() => {
      if (starting) starting.discovered = undefined
      if (runId) stoppedRuns.delete(runId)
      const terminal = stopTerminals.get(runId)
      stopTerminals.delete(runId)
      if (stopRequests.get(sid) !== request) return
      stopRequests.delete(sid)
      if (!get().stoppingBySession[sid]) return
      set(s => ({
        stoppingBySession: { ...s.stoppingBySession, [sid]: undefined },
        ...(!confirmed && !terminal && sameTarget() ? controlPatch(s, sid, { unconfirmed: true, detached: !s.runningBySession[sid] }) : {}),
      }))
      if (terminal && sameTarget()) get().reduceEvent(sid, runId, { current: terminal.assistantId }, terminal.event)
    })
    stopRequests.set(sid, request)
    return request
  },

  truncateAndResend: async (fromIndex, text, attachments, targetSessionId, fromQueue, pin) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return false
    let list = get().messagesBySession[sid] || []
    const cut = list[fromIndex]
    if (!cut) return false
    if (tailPages.get(sid)?.older) {
      if (!await get().ensureHistoryDepth(sid, cut.id) || get().runningBySession[sid]) return false
      list = get().messagesBySession[sid] || []
      fromIndex = list.findIndex(m => m.id === cut.id)
      if (fromIndex < 0) return false
    }
    const removed = list.slice(fromIndex)
    const removedIds = new Set(removed.map(m => m.id))
    tanguCount('chatTruncateResend') // 截断重发真正落下的次数(重试 / 改了再发 / 重新生成都走这里;各自的入口另计)
    // 编辑重发 / 重新生成 / retry:删之前把整份对话复制成一支「旧版本」分支(方案 docs/ToBeImproved/编辑重发分支与编辑框方案_2026-10-28 ①),
    // 新的这一版就是主线。复制到最后一条落库的,分叉点在被改那条之前落库的那条(改第一句时就是它自己 —— 旧那支在画布上成并排的第二棵)。
    // 哪些落了库以引擎为准(本地有停掉的空占位、失败后还原回来的已删条、失败但落了半截的回答,都猜不准):先读最新一页。
    // 排队重试在 DELETE 途中可能因目标变化而取消重发。即使只落库了用户原话，也必须先留旧版。
    // 编辑和重新生成仍只为已有回答留旧版。读失败 / 复制失败时不删。
    const target = targetForSession(sid)
    const stillPinned = () => !pin || (sessionTargetScope(targetForSession(sid)) === pin.scope &&
      !get().runningBySession[sid] && retryMatches(get().messagesBySession[sid] || [], pin))
    if (!stillPinned()) return false
    const PAGE = 500
    try {
      const records = await api.listMessages(target, sid, PAGE)
      const onServer = new Set(records.map((r) => r.id))
      const last = records[records.length - 1]
      if (pin && (!stillPinned() || !last || !removedIds.has(last.id) ||
          !records.some(r => r.id === pin.userId && r.role === 'user'))) return false
      // A persisted native card can be the whole reply. A missing result or an older schema must not
      // make it disposable. Also protect a card whose saved row may be beyond this page.
      const hasAnswer = records.some(r => removedIds.has(r.id) && r.role !== 'user' && (
        (r.content || '').trim() || r.tool_calls?.some(c => (c.function?.name || c.name) === 'intelligent_ui')
      ))
      const unverifiedCard = records.length >= PAGE && removed.some(m => !onServer.has(m.id) && m.toolEvents?.some(e => e.name === 'intelligent_ui'))
      if (last && (pin || hasAnswer || unverifiedCard)) {
        const before = list.slice(0, fromIndex).reverse()
        // ponytail: 改的那句比最新一页还早(>500 条之前)时,页外的按「不是占位」猜
        const fork = before.find((m) => onServer.has(m.id))
          || (records.length >= PAGE ? before.find((m) => m.role !== 'system' && !m.work && !!m.content.trim()) : undefined)
          || removed.find((m) => onServer.has(m.id)) || records[0]
        const title = (get().sessions.find((x) => x.id === sid)?.title || '').trim() || 'New Chat'
        const branched = await api.branchSession(target, sid, last.id, t('chat.oldVersion', { title }), fork.id)
        if (pin && (sessionTargetScope(targetForSession(sid)) !== pin.scope || !branched?.id || branched.id === sid)) return false
        if (inheritBinding(branched.id, sid) === 'conflict') throw new Error(t('app.cannotCreateSession'))
        const keep = withLocation(branched)
        set((st) => ({ sessions: [keep, ...st.sessions.filter((x) => x.id !== keep.id)] }))
      }
    } catch (e: any) { get().toast(t('app.keepOldFail', { e: e?.message || e }), true); return false }
    if (!stillPinned()) return false
    try {
      const result = await api.deleteMessages(target, sid, removed.map((m) => m.id))
      if (pin && !result.ok) return false
    } catch (e: any) { get().toast(t('app.truncateFail', { e: e?.message || e }), true); return false }
    if (!stillPinned()) return false
    set((s) => ({ messagesBySession: { ...s.messagesBySession, [sid]: (s.messagesBySession[sid] || []).filter(m => !removedIds.has(m.id)) } }))
    // 被删的那句带过卡片勾选(#1097):那一轮的上下文跟着没了,这几张卡记回「模型没看过」,重发时照样带上。
    forgetUICardsSent(removed.flatMap((m) => m.role === 'user' ? m.uiCarry?.cards || [] : []).flatMap((c) => {
      const owner = list.find((x) => x.role === 'assistant' && x.toolEvents?.some((e) => e.id === c.callId))
      return owner ? [uiStateKey(`${sid}:${owner.id}`, c.callId, c.documentId)] : []
    }))
    // 正在朗读的消息被删(重新生成/编辑重发)→ 停播,否则音频没了停止按钮还在响。
    const speaking = ttsState()
    if (speaking && removed.some((m) => m.id === speaking.key)) stopSpeaking()
    const ok = await get().send(text, attachments, undefined, pin?.skillIds, pin?.mentions, sid, fromQueue, !!pin, pin ? { scope: pin.scope, make: cut.make } : cut.make ? { make: cut.make } : undefined)
    if (!ok) {
      set((s) => ({ messagesBySession: { ...s.messagesBySession, [sid]: [...(s.messagesBySession[sid] || []).filter(m => !removedIds.has(m.id)), ...removed].sort((a, b) => a.timestamp - b.timestamp) } }))
      get().toast(t('app.resendFailed'), true)
    }
    return ok
  },

  retry: async (targetSessionId, pin, expectedTail) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return false
    const scope = sessionTargetScope(targetForSession(sid))
    const rows = () => get().messagesBySession[sid] || []
    if (!pin) {
      if (expectedTail && rows().at(-1)?.id !== expectedTail) return false
      const resumed = resumeQueue(get, set, sid)
      if (queueDispatchingRetry.has(sid) || get().steerPendingBySession[sid]?.some(q => q.kind === 'retry')) {
        if (resumed) drainQueued(get, set, sid)
        return true
      }
      const tail = rows().at(-1)
      const findUser = () => rows().slice().reverse().find(m => m.role === 'user' && !isContinuationRow(m.content))
      if (!findUser() && tailPages.get(sid)?.older && !await get().ensureHistoryDepth(sid, undefined, true)) return false
      if (tail?.id !== rows().at(-1)?.id || scope !== sessionTargetScope(targetForSession(sid))) return false
      const user = findUser()
      if (!user || !tail) { get().toast(translate('input.slash.nothingToRetry'), true); return false }
      const source = tail as UiMessage & RetrySource
      if (source.scope && source.scope !== scope) return false
      tanguCount('chatRetry')
      queueAfterRun(set, sid, { text: '/retry', kind: 'retry', pin: {
        scope, userId: user.id, tailId: tail.id, text: user.content, attachments: structuredClone(user.attachments || []),
        failedRunId: source.failedRunId, skillIds: source.skillIds, mentions: source.mentions, make: user.make,
      } })
      drainQueued(get, set, sid)
      return true
    }
    if (scope !== pin.scope) { get().toast(translate('chat.retryReview'), true); return true }
    const review = () => {
      if (scope !== sessionTargetScope(targetForSession(sid))) return true
      const item: FailedSend = { ...pin, id: newRequestId(), reason: 'refused', review: true, detail: '', at: Date.now(), known: [] }
      set(st => ({ failedBySession: { ...st.failedBySession, [sid]: [...(st.failedBySession[sid] || []), item] } }))
      return true
    }
    if (!retryMatches(rows(), pin) || get().runningBySession[sid]) return review()
    const u = rows().findIndex(m => m.id === pin.userId)
    const turn = rows().slice(u + 1)
    if (turn.some(m => m.toolEvents?.length || m.approvals?.length)) return review()
    if (turn.at(-1)?.status === 'error' && !turn.some(m => m.content.trim())) {
      if (!pin.failedRunId || turn.length !== 1) return review()
      const records = await api.listMessages(targetForSession(sid), sid, 2).catch(() => null)
      if (records?.at(-1)?.id !== pin.userId || !retryMatches(rows(), pin) || get().runningBySession[sid] ||
          scope !== sessionTargetScope(targetForSession(sid))) return review()
      const ok = await get().send(pin.text, pin.attachments, undefined, pin.skillIds, pin.mentions, sid, true, true, { retryOf: pin.failedRunId, scope, pin, make: pin.make })
      return ok || review()
    }
    return await get().truncateAndResend(u, pin.text, pin.attachments, sid, true, pin) || review()
  },

  continueRun: async (targetSessionId, opts) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    // 起 run 往返途中 running 还没置上:失败行、右栏卡、额度按钮各点一下也只发一次(Codex 评审)
    if (!sid || get().runningBySession[sid] || continuing.has(sid)) return false
    continuing.add(sid)
    // 接着做的还是上一句的活:用上一句发出时的参数行设置
    const make = (get().messagesBySession[sid] || []).slice().reverse().find((m) => m.role === 'user' && !isContinuationRow(m.content))?.make
    if (opts?.quotaFallback) quotaFallbackNext.set(sid, Date.now())
    try { return await get().send(turnResumeMarker(opts?.reason ?? 'error'), [], undefined, undefined, undefined, sid, undefined, undefined, make ? { make } : undefined) } finally { continuing.delete(sid) }
  },

  editUserMessage: (messageId, newText, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid || get().runningBySession[sid]) return
    const list = get().messagesBySession[sid] || []
    const idx = list.findIndex((m) => m.id === messageId)
    if (idx < 0 || list[idx].role !== 'user') return
    tanguCount('chatEditResend')
    tanguModelCount('editResend', effectiveModelOf(get(), sid))
    void get().truncateAndResend(idx, newText, list[idx].attachments || [], sid)
  },

  regenerate: async (messageId, targetSessionId, opts) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid || get().runningBySession[sid]) return
    const current = get().messagesBySession[sid] || []
    if (tailPages.get(sid)?.older && !current.slice(0, Math.max(0, current.findIndex(m => m.id === messageId))).some(m => m.role === 'user' && !isContinuationRow(m.content))) {
      if (!await get().ensureHistoryDepth(sid, messageId, true) || get().runningBySession[sid]) return
    }
    const list = get().messagesBySession[sid] || []
    const idx = list.findIndex((m) => m.id === messageId)
    if (idx < 0) return
    let u = idx - 1
    while (u >= 0 && (list[u].role !== 'user' || isContinuationRow(list[u].content))) u--
    if (u < 0) { get().toast(t('app.regenNoUser'), true); return }
    tanguCount('chatRegenerate')
    tanguModelCount('regenerate', effectiveModelOf(get(), sid))
    if (opts?.quotaFallback) quotaFallbackNext.set(sid, Date.now())
    void get().truncateAndResend(u, list[u].content, list[u].attachments || [], sid)
  },

  rewindTo: async (messageId, mode, targetSessionId) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    if (get().runningBySession[sid]) { get().toast(t('rewind.busy'), true); return }
    if (mode !== 'code' && tailPages.get(sid)?.older &&
        (!await get().ensureHistoryDepth(sid, messageId) || get().runningBySession[sid])) return
    const list = get().messagesBySession[sid] || []
    const idx = list.findIndex((m) => m.id === messageId)
    if (idx < 0) return
    const at = list[idx].timestamp
    if (!at) { get().toast(t('rewind.noTime'), true); return }
    tanguCount('chatRewind')
    // 代码先回滚:失败就整体中止 —— 对话删了没法重来,而代码没回滚的话「回退」是假的。
    if (mode !== 'conversation') {
      try {
        const r = await api.restoreCheckpoint(targetForSession(sid), sid, at)
        const n = r.restored.length + r.deleted.length
        // 逐路径失败是装在 200 响应里的,不抛异常 —— 不看它就会「代码没回滚成功、对话已经删掉」。
        if (r.failed.length) {
          get().toast(t('rewind.codePartial', { n, bad: r.failed.length }), true)
          return
        }
        // conflicts = agent 建的、但你后来改过的文件:引擎故意没删,如实说,别让人以为回干净了。
        if (r.conflicts?.length) get().toast(t('rewind.codeConflict', { n, kept: r.conflicts.length }), true)
        // skipped = 当时就没存下快照(过大/读不了),是已在菜单里明示过的边界,不阻断。
        else if (r.skipped.length) get().toast(t('rewind.codeSkipped', { n, bad: r.skipped.length }), true)
        else get().toast(t('rewind.codeDone', { n }))
      } catch (e: any) { get().toast(t('rewind.codeFail', { e: e?.message || e }), true); return }
    }
    if (mode !== 'code') {
      const removed = list.slice(idx)
      const removedIds = new Set(removed.map(m => m.id))
      try { await api.deleteMessages(targetForSession(sid), sid, removed.map((m) => m.id)) }
      catch (e: any) { get().toast(t('app.truncateFail', { e: e?.message || e }), true); return }
      const speaking = ttsState()
      if (speaking && removed.some((m) => m.id === speaking.key)) stopSpeaking()
      set((s) => {
        // 上下文分解是按「回退前那些消息」算的,删完还挂着就是假数据(且刻意不重发 → 没人来刷新它)。
        const ctx = { ...s.ctxInfoBySession }
        delete ctx[sid]
        return {
          messagesBySession: { ...s.messagesBySession, [sid]: (s.messagesBySession[sid] || []).filter(m => !removedIds.has(m.id)) },
          ctxInfoBySession: ctx,
          // 原 prompt 回填输入框(类 Claude Code:回退不自动重发,改不改由用户定)。
          ...(list[idx].role === 'user' && list[idx].content
            ? { steerRestoreBySession: { ...s.steerRestoreBySession, [sid]: list[idx].content } }
            : {}),
        }
      })
    }
  },

  branchFromMessage: async (messageId, targetSessionId) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return null
    const list = get().messagesBySession[sid] || []
    let id = messageId
    if (!id) { for (let i = list.length - 1; i >= 0; i--) { if (list[i].role === 'assistant') { id = list[i].id; break } } }
    if (!id) { get().toast(t('chat.branchEmpty'), true); return null }
    tanguCount('chatBranch')
    try {
      // 不带标题:引擎记成 New Chat,第一句新问题由 Historian 起名(兄弟分支同叫「X（分支）」在树里认不出来)
      const branched = await api.branchSession(targetForSession(sid), sid, id)
      // S4:分支在父会话那台引擎上建(远程污点同向传播,C5)→ 路由跟父会话走
      if (inheritBinding(branched.id, sid) === 'conflict') throw new Error(t('app.cannotCreateSession'))
      const s = withLocation(branched)
      set((st) => ({ sessions: [s, ...st.sessions] }))
      get().setActiveId(s.id)
      get().toast(t('chat.branched'))
      return s.id
    } catch (e: any) { get().toast(t('app.branchFail', { e: e?.message || e }), true); return null }
  },

  compact: async (targetSessionId, instructions, fromQueue) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    if (get().compactingBySession[sid] !== undefined) return // 压缩中,别叠第二次
    if (!fromQueue) resumeQueue(get, set, sid)
    if (!fromQueue) tanguCount('chatCompact') // 手动压缩那一下;排队轮到时不重复计
    // 运行中 / 队里有东西 / 排队消息在途:排进等待区,轮到再压(引擎不许与在途 run 并发,直发只会 409)
    if (get().runningBySession[sid] || (!fromQueue && queueBusy(get(), sid))) {
      const text = instructions ? `/compact ${instructions}` : '/compact'
      const last = (get().steerPendingBySession[sid] || []).at(-1)
      if (!(last?.kind === 'compact' && last.text === text)) queueAfterRun(set, sid, { text, kind: 'compact', focus: instructions }) // 只去相邻的重复点击
      drainQueued(get, set, sid)
      return
    }
    const modelId = get().sessions.find((s) => s.id === sid)?.model_id || get().cfg.modelId || get().modelsResp?.defaultModelId || ''
    const setPct = (pct: number | undefined) =>
      set((st) => ({ compactingBySession: { ...st.compactingBySession, [sid]: pct } }))
    // ponytail: 百分比是客户端估算 —— compact 是一次性 POST,服务端不吐进度。缓动 1-e^(-t/8s) 逼近
    // 90%,响应到达才冲 100%。要真实百分比得把该接口改成 SSE(阶段 + 已生成 token/上限),暂不值得。
    setPct(0)
    const t0 = Date.now()
    const timer = setInterval(() => setPct(Math.round(90 * (1 - Math.exp(-(Date.now() - t0) / 8000)))), 120)
    try {
      const r = await api.compactSession(targetForSession(sid), sid, modelId, instructions)
      // 进度环读的是「最近一条主循环 usage」,手动压缩不产生 usage:不就地改,环会停在压缩前的值上(看着像没压下去),下一条消息才自愈。
      if (r.ok && Number(r.contextTokens) > 0) set((st) => ({ usageBySession: { ...st.usageBySession, [sid]: { ...(st.usageBySession[sid] || { base: 0, live: 0 }), ctx: Number(r.contextTokens) } } }))
      get().pushNotice(r.ok ? t('input.compactDone', { n: r.summarizedCount || 0 }) : t('input.compactSkip', { reason: r.reason || '' }))
    } catch (e: any) { get().toast(t('input.compactFail', { e: e?.message || e }), true) }
    finally {
      clearInterval(timer)
      setPct(100) // 满格停一拍再撤,别让进度条在半途消失
      setTimeout(() => {
        set((st) => (st.compactingBySession[sid] === 100
          ? { compactingBySession: { ...st.compactingBySession, [sid]: undefined } }
          : {}))
        drainQueued(get, set, sid)
      }, 700)
    }
  },

  decideApproval: async (messageId, approvalId, action, argsOverride, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return false
    const approval = (get().messagesBySession[sid] || []).find((m) => m.id === messageId)?.approvals?.find((a) => a.approvalId === approvalId)
    if (!approval?.runId) return false
    let r: Awaited<ReturnType<typeof resolveApproval>>
    try {
      r = await resolveApproval(targetForSession(sid), approval.runId, approvalId, action, argsOverride)
    } catch (e: any) {
      get().toast(get().tr('approval.sendFail', { e: e?.message || e }), true)
      return false
    }
    // 410 = 已不在等待。只把**仍待批**的那张置过期:重复点击时第二下必然 410,而 approval_result 可能已先到,
    // 那张早就是「已批准」了 —— 无条件覆盖会把已送达的决定改判成「已过期」(评审 09-27)。
    if (r.gone) {
      get().patchMessage(sid, messageId, (m) => ({ ...m, approvals: (m.approvals || []).map((a) => (a.approvalId === approvalId && a.status === 'pending' ? { ...a, status: 'expired' as const } : a)) }))
      return 'gone'
    }
    // P1-K3:受保护路径的审批只能在执行它的电脑上批准(引擎 403 APPROVAL_LOCAL_ONLY)—— 卡保持待批(还能拒绝),不写成「发送失败」
    if (!r.ok && r.code === 'APPROVAL_LOCAL_ONLY') { get().toast(get().tr('approval.localOnlyToast'), true); return false }
    // 其余失败必须上屏(设备页改了命令 → 引擎 400 REMOTE_ARGS_OVERRIDE_FORBIDDEN;以前静默吞掉,卡片挂着、按钮像没反应)
    if (!r.ok) { get().toast(get().tr('approval.sendFail', { e: r.message || 'HTTP' }), true); return false }
    return true
  },

  answerInquiry: async (messageId, inquiryId, answer, targetSessionId) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return false
    const inquiry = (get().messagesBySession[sid] || []).find((m) => m.id === messageId)?.inquiries?.find((q) => q.inquiryId === inquiryId)
    if (!inquiry?.runId) return false
    let r: Awaited<ReturnType<typeof resolveApproval>>
    try {
      r = await resolveInquiry(targetForSession(sid), inquiry.runId, inquiryId, answer)
    } catch (e: any) {
      get().toast(t('inquiry.sendFail', { e: e?.message || e }), true)
      return false // 没送达:卡片解锁,用户能重试(否则决策按钮永久置灰=死路)
    }
    if (r.gone) {
      // 只把仍待答的置过期(理由同 decideApproval:重复提交的第二下 410,回执可能已先到)
      get().patchMessage(sid, messageId, (m) => ({ ...m, inquiries: (m.inquiries || []).map((q) => (q.inquiryId === inquiryId && q.status === 'pending' ? { ...q, status: 'expired' as const } : q)) }))
      return 'gone'
    }
    if (!r.ok) { get().toast(t('inquiry.sendFail', { e: 'HTTP' }), true); return false }
    return true
  },

  setExecConfig: (patch, targetSessionId) => {
    if (patch.approvalMode) {
      // 审批档 = 新会话的起步档(lastApprovalMode):真变了才算一次设置改动(匿名遥测 setting_change,键 approval.defaultMode)
      if (patch.approvalMode !== (get().desktopConfig as StoredDesktopConfig | null | undefined)?.lastApprovalMode) tanguSetting('approval.defaultMode', patch.approvalMode)
      rememberDefaults({ lastApprovalMode: patch.approvalMode })
    }
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) { set((s) => ({ newChatCfg: { ...s.newChatCfg, ...patch } })); return } // 空态:落新会话草稿
    const prev = get().configBySession[sid]
    const next = { ...(prev || {}), ...patch }
    set((s) => ({ configBySession: { ...s.configBySession, [sid]: next } }))
    // 只发变了的键:Composer2 的 setApproval 顺手带着没变的 execMode / cwd,原样发出去会把别的窗口改过的值写回去。
    // 审批档照发 —— 同档重点在有在途写入时也是这批里的一次写入(见 approvalWrites)。
    const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => k === 'approvalMode' || v !== (prev as Record<string, unknown> | undefined)?.[k]))
    if (!Object.keys(changed).length) return
    const put = saveSessionConfig(sid, changed)
    const mode = patch.approvalMode
    // 其余键随每个 run 的 agentConfig 下发,本地值当场就生效;只有审批档是引擎审批时现读存值 → 只它等结果、失败回滚。
    // 同档重点也算:前一次还在途时,它就是这批里最新的一次。
    if (!mode || (mode === prev?.approvalMode && !approvalWrites.has(sid))) { void put.catch(() => {}); return }
    const b = approvalWrites.get(sid) ?? { issued: 0, pending: 0, mode, stored: prev?.approvalMode, err: null }
    approvalWrites.set(sid, b)
    const n = ++b.issued
    b.pending += 1
    b.mode = mode
    // 存上的档以响应为准(引擎回的是落库后的整份配置):老引擎回落 PUT 时 full() 在回落那一刻现拼,可能已带着后一次点的档
    void put.then((res) => { b.stored = res && typeof res === 'object' && 'approvalMode' in res ? (res as AgentConfig).approvalMode : mode; if (n === b.issued) b.err = null },
      (e) => { if (n === b.issued) b.err = e instanceof Error ? e : new Error(String(e)) })
      .then(() => {
        if (--b.pending) return // 这批还有在途的:全部落定再判
        approvalWrites.delete(sid)
        if (b.stored === b.mode) return // 最后落库的就是最新点的
        const back = b.stored
        set((s) => (s.configBySession[sid] ? { configBySession: { ...s.configBySession, [sid]: { ...s.configBySession[sid], approvalMode: back } } } : {}))
        // 没报错也可能分叉:更早那次比最新那次晚落库(按落定顺序)
        get().toast(b.err ? translate('appstore.approvalSaveFailed', { e: b.err.message }) : translate('appstore.approvalSaveRaced'), true)
      })
  },

  setSessionModel: (modelId, targetSessionId, remember = true) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    // 在会话里换模型 = 也换掉全局默认(新会话延续);cfg.modelId 本来就是「新会话用哪个模型」的真源。
    if (remember) {
      tanguCount('modelSwitchRemember') // 换的同时记成新会话默认(Agent 预设带来的切换传 remember=false,不计);用户手动换的次数在药丸那几处另计
      // S2:会话在「我的电脑」上时记在那台设备名下(那台的模型表不是这台手机的;别把手机自己的缺省模型改成那边的)。
      // S4:按会话所在的位置记(空白新对话 = 焦点),不再一律看焦点。
      const where = sid ? refForSession(sid) : focusRef()
      if (where.kind === 'unit') { writeFocusModel(where, modelId); if (sameRef(where, focusRef())) set({ focusModelId: modelId }) }
      else set((s) => { const remembered = rememberedModelId(modelId, s.modelsResp); void window.tangu?.setConfig?.({ modelId: remembered }); return { cfg: { ...s.cfg, modelId: remembered } } })
      // 这次选的就是「新会话用哪个模型」的最新答案:空白新对话草稿里更早定下的那个(newChatModel 排在记忆前面,发出去之后也不清)
      // 不能再压着它 —— 否则经归档 / 切 Space / /sessions 回到空白新对话时,药丸还是旧的那个,发出去也是。
      if (sid && sameRef(where, focusRef())) set({ newChatModel: null })
    }
    if (!sid) { set({ newChatModel: modelId }); return }
    patchSessionModelLocal(sid, modelId)
    void api.updateSession(targetForSession(sid), sid, { model_id: modelId }).catch((e) => get().toast(get().tr('app.modelSwitchSaveFail', { e: e?.message || e }), true))
  },

  setSessionThinking: (level, targetSessionId, remember = true, ultra) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    // Ultra 只跟 max 同在:显式换成别的档 = 关掉 Ultra;调用方没表态(ultra 缺省,如换 Agent 带来的档)且仍是 max 时不动它。
    const nextUltra = level === 'max' ? ultra : false
    // 记忆按 preset 分槽(D36):chat 会话里调的档位只写 chat 槽,不污染下一个 work 会话的起步档;反之亦然。chat 槽没有 Ultra。
    const preset = sid ? get().configBySession[sid]?.preset : newSessionPreset(get().sessionMode, get().newChatWs, currentPlatform())
    // work 槽再按 Agent 分(11-23):这一轮的 Agent 记一份,全局那份照写(没记过的 Agent 回落它)
    // 草稿的 Agent 与建会话同序:显式选择 > 项目默认(同步缓存,setNewChatWs 已预取)> 全局默认
    const draftProject = sid ? null : newChatProjectPath(get(), currentPlatform())
    const draftProjectAgent = draftProject ? projectDefaultsForNewSession(get().projectSettingsByPath[draftProject], get().teams).config.agentSlug : undefined
    const agent = preset === 'chat' ? undefined : sid ? (get().configBySession[sid]?.agentSlug || get().defaultAgentSlug) : (get().newChatCfg.agentSlug || draftProjectAgent || get().defaultAgentSlug)
    const byAgent = agent ? { lastThinkingByAgent: { ...(get().desktopConfig?.lastThinkingByAgent || {}), [agent]: level } } : {}
    if (remember) rememberDefaults(preset === 'chat' ? { lastChatThinkingLevel: level } : { lastThinkingLevel: level, ...byAgent, ...(nextUltra !== undefined ? { lastUltra: nextUltra } : {}) })
    // 草稿里显式记 false(而不是删键):建会话时 sticky 只补缺席的键,删掉的话上次的 Ultra 会被补回来。
    if (!sid) { set((s) => ({ newChatCfg: { ...s.newChatCfg, thinkingLevel: level, ...(nextUltra !== undefined ? { ultra: nextUltra } : {}) } })); return }
    // 已有会话:关 = 删键(PATCH 里 undefined 上线为 null)。
    get().patchSessionConfig({ thinkingLevel: level, ...(nextUltra !== undefined ? { ultra: nextUltra || undefined } : {}) }, sid)
  },

  setSessionFast: (fast, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    rememberDefaults({ lastFast: fast })
    // 草稿里显式记 false(同 Ultra):建会话时 sticky 只补缺席的键,删掉的话上次的 Fast 会被补回来。
    if (!sid) { set((s) => ({ newChatCfg: { ...s.newChatCfg, fast } })); return }
    get().patchSessionConfig({ fast: fast || undefined }, sid)
  },

  setModelContextWindow: async (modelId, tokens) => {
    try {
      await api.setModelContextWindow(homeTarget(), modelId, tokens)
      // 写的是本端(home 类);焦点在「我的电脑」时顶层 modelsResp 是那台的目录,别拿 home 的覆盖它
      if (focusRef().kind === 'unit') { void host.ensureCatalog('home', { force: true }); return }
      const next = await api.listModels(homeTarget())
      // 进度环优先读上一轮 run 的 context_info(只在切模型时清):不一并作废,改完还显示旧分母直到下一条消息。
      // 在飞的会话留着:这一轮开跑时定的窗口 / 压缩线不会变,换了分母环就和真在用的预算对不上(Codex 09-22 #2)。
      set((s) => ({ modelsResp: next, ctxInfoBySession: Object.fromEntries(Object.entries(s.ctxInfoBySession).filter(([sid, v]) => v.modelId !== modelId || !!s.runningBySession[sid])) }))
    } catch (e: any) {
      get().toast(get().tr('app.ctxWindowSaveFail', { e: e?.message || e }), true)
    }
  },

  setSessionMaxIterations: (n, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    get().patchSessionConfig({ maxIterations: n }, sid)
  },

  setSessionPlanMode: (on, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    get().patchSessionConfig({ planMode: on }, sid)
  },

  setSessionNoChildSessions: (on, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    // 关 = 删键(PATCH 里 undefined 上线为 null):缺省就是允许
    get().patchSessionConfig({ noChildSessions: on || undefined }, sid)
  },

  refreshVoiceMode: async (slug) => {
    // 语音消息插件是本地引擎能力:云 web 无本地后端,早期还会拿初始默认 cfg(localhost:8787)打一发
    // 连接拒绝的请求(控制台红噪音)且把失败缓存成关 —— 云端直接视为关,不发请求。
    if ((window as any).tangu?.cloudWeb) return
    if (!slug || get().voiceOnByAgent[slug] !== undefined) return // 已缓存不重复拉
    try {
      const plugins = await api.listPlugins(homeTarget())
      const enabled = !!plugins.find((p) => p.id === VOICE_MESSAGE_PLUGIN_ID)?.enabled
      let on = false
      if (enabled) {
        const v = await api.getPluginSettings(homeTarget(), VOICE_MESSAGE_PLUGIN_ID, `agent:${slug}`).catch(() => ({} as Record<string, any>))
        on = v?.apply !== false // apply 默认开
      }
      set((s) => ({ voiceOnByAgent: { ...s.voiceOnByAgent, [slug]: on } }))
    } catch { /* 插件不可用/云端 → 视为关 */ }
  },

  setVoiceMode: async (slug, on) => {
    set((s) => ({ voiceOnByAgent: { ...s.voiceOnByAgent, [slug]: on } })) // 乐观更新
    try {
      if (on) await api.setPluginEnabled(homeTarget(), VOICE_MESSAGE_PLUGIN_ID, true).catch(() => {}) // 确保插件启用
      await api.putPluginSettings(homeTarget(), VOICE_MESSAGE_PLUGIN_ID, `agent:${slug}`, { apply: on })
    } catch (e: any) {
      set((s) => ({ voiceOnByAgent: { ...s.voiceOnByAgent, [slug]: !on } })) // 失败回滚
      get().toast(get().tr('voice.toggleFailed', { e: e?.message || String(e) }), true)
    }
  },

  setSessionEngine: (engineId, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    if (get().configBySession[sid]?.preset === 'chat') return // chat 会话不委托外部引擎(引擎侧 chatPresetLocked 同样拒)
    get().patchSessionConfig({ engineId: engineId || undefined, engineModelId: undefined, ...(engineId ? { groupChat: false, groupAgents: undefined, agentSlug: undefined } : {}) }, sid)
  },

  setSessionEngineModel: (engineModelId, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    get().patchSessionConfig({ engineModelId: engineModelId || undefined }, sid)
  },

  seedOnceBySession: {},
  setSeedOnce: (sessionId, fromSessionId) => set((st) => ({ seedOnceBySession: { ...st.seedOnceBySession, [sessionId]: fromSessionId } })),
  teams: [],
  teamAvatars: {},
  refreshTeams: async () => {
    if (tanguDelegatedAdmin()) return // 团队在委托管理员的白名单外
    const c = focusTarget() // S2:团队目录随焦点
    const generation = host.catalogToken()
    const listed = await api.listTeams(c)
    if (generation !== host.catalogToken()) return // S4:换焦点不再清会话,旧焦点慢到的目录别盖新焦点的
    const teams = Array.isArray(listed) ? listed : []
    set({ teams })
    // 图片头像要带鉴权拉成 objectURL(同 refreshAgents);整表替换,旧 URL 一并回收。
    const pairs = await Promise.all(teams.filter((tm) => isTeamImageAvatar(tm.avatar)).map(async (tm) => [tm.slug, await api.fetchTeamAvatar(c, tm.slug)] as const))
    set((s) => {
      Object.values(s.teamAvatars).forEach((u) => { try { URL.revokeObjectURL(u) } catch { /* ignore */ } })
      return { teamAvatars: Object.fromEntries(pairs.filter(([, u]) => u) as Array<[string, string]>) }
    })
  },
  ensureTeamSession: async (slug) => {
    const t = get().tr
    try {
      const loc = focusRef()
      const { session, created } = await api.teamSessionOpen(targetForRef(loc) ?? focusTarget(), slug)
      if (!session?.id) throw new Error(t('solo.engineTooOld'))
      if (bindSession(session.id, loc) === 'conflict') throw new Error(t('app.cannotCreateSession')) // S4:团队会话在焦点那台上
      get().adoptSession(session, { fresh: created === true })
      return session
    } catch (e: any) {
      get().toast(e?.message || t('app.cannotCreateSession'), true)
      return null
    }
  },

  ensureSoloSession: async (kind, id) => {
    const t = get().tr
    try {
      const loc = focusRef()
      // 私聊行对应的活动会话已经在本地列表时，直接复用它。
      // 之前每次点击都先请求 solo/open，即使会话已存在也要等网络返回后才导航，
      // 私聊切换因此表现成卡住几秒。焦点目标不同的会话不能复用，仍走引擎解析。
      const key = kind === 'agent' ? 'soloAgentSlug' : 'soloEngineId'
      const existing = get().sessions.find((candidate) => {
        if (!sameRef(refForSession(candidate.id), loc)) return false
        const cfg = get().configBySession[candidate.id] ?? candidate.agent_config
        return cfg?.[key] === id
      })
      if (existing) return existing
      const { session, created } = await api.soloOpen(targetForRef(loc) ?? focusTarget(), kind, id)
      if (!session?.id) throw new Error(t('solo.engineTooOld')) // 老引擎对未知路由回 200 空对象:别把 undefined 并进列表
      if (bindSession(session.id, loc) === 'conflict') throw new Error(t('app.cannotCreateSession')) // S4:私聊会话在焦点那台上
      get().adoptSession(session, { fresh: created === true })
      return session
    } catch (e: any) {
      get().toast(e?.message || t('app.cannotCreateSession'), true)
      return null
    }
  },

  rotateSoloSession: (kind, id) => {
    // 同一私聊的 rotate 在飞时复用同一个 Promise(双击 / 多处入口不会连续归档刚建的会话)。
    const key = `${kind}:${id}`
    const inflight = soloRotateInflight.get(key)
    if (inflight) return inflight
    const p = rotateSoloImpl(get, set, kind, id).finally(() => { soloRotateInflight.delete(key) })
    soloRotateInflight.set(key, p)
    return p
  },

  /** 把引擎侧建好的会话并进本地列表(去重 + 预填 agent_config + 标记历史已加载,免得 setActiveId 拉空历史冲掉配置)。 */
  patchSessionConfig: (patch, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    // 团队模式下没有计划模式:所有会话级 setter 都经这里,规矩只在这一处结算(引擎存的时候也这么落,见 settleTeamPlanMode)。
    const prev = get().configBySession[sid] || {}
    const merged = { ...prev, ...patch }
    let out = patch
    if (settlePlanMode(merged) !== merged) {
      if (!prev.planMode) {
        // 在团队会话里开计划模式:这一键不作数(别的键照写)
        const { planMode: _refused, ...rest } = patch
        out = rest
        get().pushNotice(translate('appstore.planNotInTeam'))
      } else {
        // 开团队时计划模式开着(或老会话存着两个都开):同一笔里关掉
        out = { ...patch, planMode: false }
        if ('groupChat' in patch || 'planMode' in patch) get().pushNotice(translate('appstore.planOffForTeam'))
      }
    }
    if (!Object.keys(out).length) return
    set((s) => ({ configBySession: { ...s.configBySession, [sid]: { ...(s.configBySession[sid] || {}), ...out } } }))
    void saveSessionConfig(sid, out).catch(() => {})
  },

  adoptSession: (raw, opts) => {
    const session = withLocation(raw) // S4(R-15):插进 appStore.sessions 的记录一律经 withLocation 打标(位置只从绑定表派生)
    if (opts?.fresh) loadedHistory.add(session.id) // 冷启动打开既有私聊/团队会话:必须正常 loadSessionHistory(历史 + 活跃 run 订阅)
    set((st) => {
      // `/open` 返回既有会话时只原位刷新数据。快速查找带回的归档会话仍属于归档列表。
      const upsert = (rows: SessionRecord[]): SessionRecord[] => rows.some((row) => row.id === session.id)
        ? rows.map((row) => row.id === session.id ? (session.last_line || !row.last_line ? session : { ...session, last_line: row.last_line }) : row) // /open 不带 last_line:留着列表里那句
        : [session, ...rows]
      return {
        sessions: session.archived ? st.sessions.filter((s) => s.id !== session.id) : upsert(st.sessions),
        archivedSessions: session.archived ? upsert(st.archivedSessions) : st.archivedSessions.filter((s) => s.id !== session.id),
        configBySession: { ...st.configBySession, [session.id]: session.agent_config || st.configBySession[session.id] || {} },
        messagesBySession: st.messagesBySession[session.id] ? st.messagesBySession : { ...st.messagesBySession, [session.id]: [] },
      }
    })
  },

  setSessionGroup: (patch, targetSessionId) => {
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    // 轨道身份锁在 store 层也守一道:私聊永不进团队模式;团队的工作区身份固定,运行模式可切换。
    const cur = get().configBySession[sid]
    if ((cur?.soloAgentSlug || cur?.soloEngineId) && patch.groupChat) return
    get().patchSessionConfig(patch, sid)
  },

  selectSessionAgent: (slug, targetSessionId, extraPatch) => {
    const t = get().tr
    const sid = targetSessionId === undefined ? get().activeId : targetSessionId
    if (!sid) return
    const def = slug ? get().agentDefs.find((a) => a.slug === slug) : null
    // extraPatch 与 agentSlug 同一笔 PUT(选择条降回单人时要连团队字段一起写,拆成两笔会互相冲掉)。
    get().patchSessionConfig({ ...(extraPatch || {}), agentSlug: slug || undefined }, sid)
    // remember=false:这是 agent 预设强加的,不该把用户的「新会话默认模型/思考档」也一并改掉。
    // 跑在外部引擎上的 Agent(def.engine):它的 model / 思考档是换回 Tangu 时用的,这时不套(模型按它的 engineModel,见引擎 agentLoop)
    if (def?.model && !def.engine) get().setSessionModel(def.model, sid, false)
    if (def?.thinkingLevel && !def.engine) get().setSessionThinking(def.thinkingLevel, sid, false)
    get().pushNotice(def ? t('input.agentActive', { name: agentName(def) }) : t('input.agentCleared'))
  },

  selectNewChatAgent: (slug) => {
    const found = slug ? get().agentDefs.find((a) => a.slug === slug) : null
    const def = found?.engine ? null : found // 跑在外部引擎上的 Agent 不套它的 Tangu 模型 / 思考档(同 selectSessionAgent)
    set((s) => ({ newChatCfg: { ...s.newChatCfg, agentSlug: slug || undefined, ...(def?.thinkingLevel ? { thinkingLevel: def.thinkingLevel, ...(def.thinkingLevel !== 'max' ? { ultra: false } : {}) } : {}) } }))
    if (def?.model) set({ newChatModel: def.model })
  },

  setNewChatWs: (ws) => {
    // 桌面:运行位置在别的电脑上时,只有项目药丸的远端列表给的(带那台的 unitId)才是那台的项目;其余来路(Coding Studio、项目详情、
    // 创作卡片 …)给的都是这台电脑的文件夹 —— 运行位置先回这台电脑,不然这台电脑的路径会被拿去那台当项目目录。
    // refocus 会清草稿的项目,所以等它做完再落。
    const f = focusRef()
    if (ws && currentPlatform() === 'desktop' && f.kind === 'unit' && ws.unitId !== f.unitId) {
      void setFocusTarget(HOME_REF).then(() => get().setNewChatWs(ws)).catch(() => {})
      return
    }
    set({ newChatWs: ws })
    if (isProjectWorkspace(ws)) void get().ensureProjectSettings(ws.path)
  },
  setNewChatCfg: (fn) => {
    // 草稿同一条规矩:团队模式下没有计划模式(见 patchSessionConfig)
    const prev = get().newChatCfg
    const raw = fn(prev)
    const next = settlePlanMode(raw)
    set({ newChatCfg: next })
    if (next !== raw) get().toast(translate(prev.planMode ? 'appstore.planOffForTeam' : 'appstore.planNotInTeam'))
  },
  setSessionMode: (p) => set((s) => {
    // 持久模式(不是「下一个会话用一次」):侧栏胶囊 / 空态模式节 / /chat /work 三个入口都改它。
    // chat 无项目 → 空态的工作区选择清空(选择器随之隐藏);work 从无根退回端默认工作区。
    // 思考档按 preset 分槽(D36):切模式就丢掉草稿里的档位,让目标槽的缺省生效(不能写 undefined,展开会把 sticky 压掉)。
    saveSessionMode(p)
    // Ultra 跟着档位一起丢:留着的 ultra:false 会挡住目标槽的 lastUltra(creview 09-27)。
    const { thinkingLevel: _drop, ultra: _dropUltra, ...rest } = s.newChatCfg
    return {
      sessionMode: p,
      newChatWs: p === 'chat' || s.newChatWs?.kind === 'rootless' ? null : s.newChatWs,
      newChatCfg: rest,
    }
  }),
  setNewChatModel: (id) => set({ newChatModel: id }),
  setPendingDraft: (text) => set({ pendingDraft: text }),
  setPendingShare: (share) => set({ pendingShare: share && (share.text || share.files.length) ? share : null }),
  takePendingShare: () => { const share = get().pendingShare; if (share) set({ pendingShare: null }); return share },
  setPendingChatQuote: (targetType, text) => set({ pendingChatQuote: { targetType, text, seq: ++pendingChatQuoteSeq } }),
  clearPendingChatQuote: (seq) => set((s) => (s.pendingChatQuote?.seq === seq ? { pendingChatQuote: null } : {})),
  clearSteerRestore: (sessionId) => set((s) => ({ steerRestoreBySession: { ...s.steerRestoreBySession, [sessionId]: undefined } })),
  discardFailed: (sessionId, id) => set((s) => ({ failedBySession: { ...s.failedBySession, [sessionId]: (s.failedBySession[sessionId] || []).filter((f) => f.id !== id) } })),
  retryFailed: async (sessionId, id) => {
    const item = (get().failedBySession[sessionId] || []).find((f) => f.id === id)
    if (!item || retrying.has(id)) return
    tanguCount('chatRetryFailed')
    retrying.add(id)
    try {
      const target = targetForSession(sessionId)
      const valid = () => !!item.scope && sessionTargetScope(targetForSession(sessionId)) === item.scope &&
        get().failedBySession[sessionId]?.includes(item)
      if (item.review || !valid()) return
      if (item.uncertain || item.reason === 'offline') {
        const accepted = item.requestId ? await checkRunReceipt(target, sessionId, item.requestId, item.retryOf) : null
        if (!valid()) return
        if (accepted === null) { get().toast(translate('chat.retryUnknown'), true); return }
        if (accepted) { get().discardFailed(sessionId, id); void get().pollSession(sessionId); return }
      }
      if (get().runningBySession[sessionId] || queueBusy(get(), sessionId) ||
          (get().messagesBySession[sessionId] || []).some(m => !item.known.includes(m.id))) {
        set(st => ({ failedBySession: { ...st.failedBySession, [sessionId]: st.failedBySession[sessionId].map(f =>
          f === item ? { ...f, review: true } : f) } }))
        return
      }
      if (await get().send(item.text, item.attachments, item.workspaceFiles, item.skillIds, item.mentions, sessionId, false, true,
        { requestId: item.uncertain ? item.requestId : undefined, retryOf: item.retryOf, scope: item.scope, make: item.make })) get().discardFailed(sessionId, id)
    } finally { retrying.delete(id) }
  },

  setJumpTarget: (sessionId, messageId) => {
    // 目标要先落下再开会话:ChatView 那侧是「消息到齐了就滚」,顺序反了会错过第一次渲染。
    set((s) => ({ jumpTarget: messageId ? { sessionId, messageId, seq: (s.jumpTarget?.seq || 0) + 1 } : null }))
  },
  clearJumpTarget: () => set({ jumpTarget: null }),
  appendRefs: (refs) => set((s) => ({ draftRefs: { refs, seq: (s.draftRefs?.seq || 0) + 1 } })),
  clearDraftRefs: () => set({ draftRefs: null }),
  // 预览改道:所有入口(文件面板/右栏工作区/对话内联)汇聚于此 —— 一律开主区标签页(wsfile 视图)。
  // 原 chatbox 上方浮层暂时停用(filePreview 永不置非空,ChatView 渲染块保留但不触发)。
  setFilePreview: (p, opts) => { if (p) openWsFile(p, opts); else set({ filePreview: null }) },
  setDetailWsKey: (k) => set({ detailWsKey: k }),
  setActiveSpecial: (k) => set({ activeSpecial: k }),
})


// ═══ P1-K6 S2:焦点目标(整端切到一台电脑)的编排 ═══

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 新会话的初始配置补写(老引擎 POST 不收 agent_config):远端目标没有整对象 PUT(deny-remote)→ 按键 PATCH。
 *  S4:按会话所在的目标判(建会话那一刻已绑好),不看此刻的焦点。 */
function backfillSessionConfig(sessionId: string, init: AgentConfig): Promise<unknown> {
  const t = targetForSession(sessionId)
  if (!capsForRef(refForSession(sessionId)).putSessionConfig) {
    return api.patchSessionConfig(t, sessionId, init, () => init).catch(() => {})
  }
  return api.putSessionConfig(t, sessionId, init).catch(() => {})
}

/** steer 被引擎受理后的等待区落位(Codex 评审 #1):turn_boundary 走 SSE,可能抢在 POST 响应之前
 *  到达——消息已上屏、或 run 已易主/终结时**不进等待区**(否则 chip 永久残留,run 终结还会把已
 *  送达的消息错误回填输入框)。↑ 历史(steerSent)无条件记:「入队即记」是它的公约。 */
export function steerAcceptPatch(
  s: Pick<AppState, 'messagesBySession' | 'runningBySession' | 'steerPendingBySession' | 'steerSentBySession'>,
  sessionId: string,
  runId: string,
  item: QueueItem,
): Partial<AppState> {
  const sent = { steerSentBySession: { ...s.steerSentBySession, [sessionId]: [...(s.steerSentBySession[sessionId] || []), item.text] } }
  const already = (s.messagesBySession[sessionId] || []).some((m) => m.id === item.id)
  const stillRunning = s.runningBySession[sessionId] === runId
  if (already || !stillRunning) return sent
  return { ...sent, steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: [...(s.steerPendingBySession[sessionId] || []), item] } }
}

/** run 已确定终结(done / error / 看门狗查实引擎不在跑):该 run 的待批审批与询问一律置过期。
 *  按 runId 扫整个会话 —— 待批的不一定挂在当前气泡上(run 往后跑会切段,审批托盘从全会话收集),
 *  只置灰当前气泡会在托盘里留下永远批不动的死卡。SSE 断流那条路不调:引擎可能还在等,卡得留着能批
 *  (真死了点一下会 410 → decideApproval 自己置灰)。 */
function expireRunPrompts(set: (fn: (s: AppState) => Partial<AppState>) => void, sessionId: string, runId: string): void {
  set((s) => {
    const list = s.messagesBySession[sessionId]
    const live = (m: UiMessage): boolean =>
      !!m.approvals?.some((a) => a.runId === runId && a.status === 'pending') || !!m.inquiries?.some((q) => q.runId === runId && q.status === 'pending')
    if (!list?.some(live)) return {}
    return {
      messagesBySession: {
        ...s.messagesBySession,
        [sessionId]: list.map((m) => (!live(m) ? m : {
          ...m,
          approvals: m.approvals?.map((a) => (a.runId === runId && a.status === 'pending' ? { ...a, status: 'expired' as const } : a)),
          inquiries: m.inquiries?.map((q) => (q.runId === runId && q.status === 'pending' ? { ...q, status: 'expired' as const } : q)),
        })),
      },
    }
  })
}

/** 撤重试 / 等网横幅的事件:流恢复了或 run 收尾了(其余非 status 事件不撤,见 reduceEvent)。 */
const RETRY_BANNER_CLEARERS = new Set(['token', 'reasoning', 'tool_call', 'tool_stream', 'done', 'error'])

/** run 结束清理(对齐 App.tsx endRun):删句柄/订阅 + 清 running + 非活跃则标未读。 */
function endRun(set: (fn: (s: AppState) => Partial<AppState>) => void, get: () => AppState, sessionId: string, runId: string, compactionEnd: 'failed' | 'aborted' = 'failed'): void {
  runAborts.get(runId)?.abort()
  runAborts.delete(runId)
  subscribedRuns.delete(runId)
  stoppedRuns.delete(runId)
  stopTerminals.delete(runId)
  // 计划自动开始的兜底清理:done 路径在调 endRun **之前**已消费;其余一切终结路径(stop/错误/看门狗)
  // 在此作废,防止标记泄漏到该会话后续无关 run(Codex 评审 #4)。
  planAutoStart.delete(runId)
  if (typeof window !== 'undefined') window.tangu?.reportComputerUseChat?.('end', sessionId, runId)
  uiActionOwnedRuns.delete(runId) // G2 归属标记随 run 终结释放(同 planAutoStart,统一在此清理)
  if (typeof forgetSketchRun === 'function') forgetSketchRun(runId) // 这条 run 的卡不再回报渲染回执(引擎那头也已收尾)
  host.notifyClientSurfaces('runEnd', runId) // 能力面(手机操控)随 run 终结收尾;尽力而为,原生对未知 runId 应无操作
  const wd = runWatchdogs.get(runId)
  if (wd) { clearInterval(wd); runWatchdogs.delete(runId) }
  let ended = false
  let dropped: QueueItem[] = []
  let restoreDraft = false
  set((s) => {
    // 迟到的旧 run 终结事件不碰任何状态(尤其不许动等待区——新 run 的插话还排着队)。
    if (s.runningBySession[sessionId] !== runId) return {}
    ended = true
    const next = { ...s.runningBySession }
    delete next[sessionId]
    // run 终结时还没被注入的插话:引擎侧队列已丢,回填该会话的输入框(类 pi「Esc=先取回队列再中止」)。
    // 自然收尾(done)前引擎会把队列全量注入,这里有货基本只出现在中止/失败路径。
    const pending = s.steerPendingBySession[sessionId] || []
    const localDrafts = pending.filter((p) => p.localOnly)
    const leftover = pending.filter((p) => !p.localOnly)
    dropped = leftover
    const mainInputs = leftover.filter(p => !p.panelDraftKey)
    const control = s.runControlBySession[sessionId]
    restoreDraft = !!control?.paused
    const rs = s.runStatsBySession[sessionId]
    return {
      runningBySession: next,
      ...(control?.unconfirmed || control?.detached ? controlPatch(s, sessionId, { unconfirmed: false, detached: false }) : {}),
      ...(s.uiRunCheckBySession[sessionId] === 'pending' ? { uiRunCheckBySession: { ...s.uiRunCheckBySession, [sessionId]: undefined } } : {}),
      // Poll/confirmed stop can finish without an SSE terminal. Retire the pending action too.
      ...((s.messagesBySession[sessionId] || []).some(m => m.compaction?.runId === runId && m.compaction.status === 'running') ? {
        messagesBySession: { ...s.messagesBySession, [sessionId]: s.messagesBySession[sessionId].map(m =>
          m.compaction?.runId === runId && m.compaction.status === 'running'
            ? { ...m, content: s.tr(compactionEnd === 'aborted' ? 'ctx.compaction.aborted' : 'ctx.compaction.failed'),
              compaction: { ...m.compaction, status: compactionEnd, skippable: false } } : m) },
      } : {}),
      // 列表行是上次刷新时的快照:本端订阅的这一轮收了尾就别再让行尾转圈;上一轮留下的失败和问句也作废,不然要亮到下一次刷新
      ...(s.sessions.some((x) => x.id === sessionId && (x.busy || x.last_failure || x.last_question)) ? { sessions: s.sessions.map((x) => (x.id === sessionId ? {
        ...x, busy: false,
        last_failure: x.last_failure?.run_id === runId ? x.last_failure : undefined,
        ...(x.last_question ? { awaiting_user: false, last_question: undefined } : {}),
      } : x)) } : {}),
      ...(rs?.runId === runId ? { runStatsBySession: { ...s.runStatsBySession, [sessionId]: finishRunStats(rs, Date.now()) } } : {}),
      stoppingBySession: { ...s.stoppingBySession, [sessionId]: undefined },
      // 靠轮询确认停止、没收到 SSE 终态时:重试 / 等网横幅也一并撤,别挂到下一轮
      ...(s.llmRetryBySession[sessionId] ? { llmRetryBySession: { ...s.llmRetryBySession, [sessionId]: undefined } } : {}),
      ...(leftover?.length ? {
        steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: localDrafts },
        ...(!restoreDraft && mainInputs.length ? { steerRestoreBySession: { ...s.steerRestoreBySession, [sessionId]: mainInputs.map((p) => p.text).join('\n\n') } } : {}),
      } : {}),
    }
  })
  // Several views of the same session can have different drafts. Return each unconsumed steer to its sender.
  const byDraft = new Map<string, QueueItem[]>()
  for (const item of dropped) {
    if (!item.panelDraftKey && !restoreDraft) continue
    const key = item.panelDraftKey ?? sessionId
    const items = byDraft.get(key) ?? []
    items.push(item)
    byDraft.set(key, items)
  }
  for (const [key, items] of byDraft) restoreStoppedInput(key, items)
  notifySteerDropped(sessionId, dropped) // 退回输入框的插话没进对话(顺便问传话卡据此恢复成可发)
  if (get().activeId !== sessionId) {
    const next = new Set(get().unread)
    next.add(sessionId)
    saveUnread(next)
    set(() => ({ unread: next }))
  }
  // 引擎说「在别处等你批准」的提示随这一轮收尾撤掉:停止 / 看门狗 / 断流这些路径不经 done / error
  if (ended) clearEngineNotices(set, sessionId)
  if (ended) drainQueued(get, set, sessionId)
}

type SetFn = (fn: (s: AppState) => Partial<AppState>) => void
export type QueueItem = { panelDraftKey?: string; make?: ComposerMake; requestId?: string; scope?: string; pin?: RetryTarget; id: string; text: string; attachments?: Attachment[]; localOnly?: boolean; kind?: 'compact' | 'retry'; focus?: string }

/** drainQueued 发出的 send 还在途(startRun 未回,running 还没置上)的会话:这段时间新来的也得排队,不许抢跑。 */
const queueDispatchingRetry = new Set<string>()
const queueDispatching = new Map<string, object>()
const QUEUE_DISPATCH_VALVE_MS = 30_000

/** 新来的消息 / 命令是否必须排队:队里已有排队项、压缩中、或排队消息正在发出。 */
/** 这一条 send(…, skillIds) 的技能钉选能不能真的到引擎(任务卡「在这里做」走 /skill 隐藏通道前问一句,taskLanding.ts):
 *  · 会话在跑 / 在压缩 / 队列在派发 → send 转成插话或排队,那两条只带正文和附件,钉选不随过去;
 *  · chat 预设(已有会话的配置,或新会话将落成 chat)→ 引擎整个不开技能,requestedSkillIds 被丢掉。
 *  sessionId 为空 = 新会话。答 false 时调用方应把引导语留在正文里。 */
export function skillPinReaches(st: AppState, sessionId: string | null): boolean {
  if (!sessionId) return newSessionPreset(st.sessionMode, resolveNewSessionWorkspace(st, currentPlatform()), currentPlatform()) !== 'chat'
  if (st.configBySession[sessionId]?.preset === 'chat') return false
  return !st.runningBySession[sessionId] && !queueBusy(st, sessionId) && !(st.steerPendingBySession[sessionId] || []).length
}

function pauseQueue(set: SetFn, sid: string): void {
  set(s => controlPatch(s, sid, { paused: true, stopVersion: (s.runControlBySession[sid]?.stopVersion ?? 0) + 1 }))
}

function resumeQueue(get: () => AppState, set: SetFn, sid: string): boolean {
  if (!get().runControlBySession[sid]?.paused) return false
  set(s => controlPatch(s, sid, { paused: false }))
  return true
}

function queueBusy(st: AppState, sessionId: string): boolean {
  return queueDispatching.has(sessionId) || st.compactingBySession[sessionId] !== undefined
    || (st.steerPendingBySession[sessionId] || []).some((p) => p.localOnly)
}

/** 进排队(localOnly):不进引擎,等本轮结束 / 压缩完成后由 drainQueued 逐条执行。 */
function queueAfterRun(set: SetFn, sessionId: string, item: Omit<QueueItem, 'id' | 'localOnly'>, front = false): void {
  const q: QueueItem = { ...item, id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, localOnly: true }
  set((s) => {
    const list = s.steerPendingBySession[sessionId] || []
    return { steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: front ? [q, ...list] : [...list, q] } }
  })
}

/** 空闲(无 run、不在压缩、没有在途的排队消息)时取队首一条执行;下一条等这条的 run 收尾(endRun)或压缩完成再取。 */
function drainQueued(get: () => AppState, set: SetFn, sessionId: string): void {
  const st = get()
  if (st.runControlBySession[sessionId]?.paused || st.runningBySession[sessionId] || st.compactingBySession[sessionId] !== undefined || queueDispatching.has(sessionId)) return
  const item = (st.steerPendingBySession[sessionId] || []).find((p) => p.localOnly)
  if (!item) return
  set((s) => ({ steerPendingBySession: { ...s.steerPendingBySession, [sessionId]: (s.steerPendingBySession[sessionId] || []).filter((p) => p.id !== item.id) } }))
  if (item.kind === 'compact') { void get().compact(sessionId, item.focus, true); return }
  const token = {}
  const release = (): boolean => queueDispatching.get(sessionId) === token && queueDispatching.delete(sessionId)
  queueDispatching.set(sessionId, token)
  // ponytail: startRun 没有超时;挂死的一次请求不许把整条队卡住 —— 30s 未回就放开闸接着取(不中止它,
  // 晚到的成功照常接上;引擎按会话串行 run)。要更紧就给 startRun 加 opt-in timeoutMs。
  const valve = setTimeout(() => { if (release()) drainQueued(get, set, sessionId) }, QUEUE_DISPATCH_VALVE_MS)
  if (item.pin) queueDispatchingRetry.add(sessionId)
  const requestId = item.requestId || newRequestId()
  const scope = item.scope || sessionTargetScope(targetForSession(sessionId))
  const dispatchMessage = async () => {
    if (scope !== sessionTargetScope(targetForSession(sessionId))) return false
    if (item.requestId) {
      const accepted = await checkRunReceipt(targetForSession(sessionId), sessionId, requestId)
      if (scope !== sessionTargetScope(targetForSession(sessionId)) || accepted == null) return false
      if (accepted) { await get().pollSession(sessionId); return true }
      if (get().runningBySession[sessionId] || queueDispatching.get(sessionId) !== token) return false
    }
    return get().send(item.text, item.attachments || [], undefined, undefined, undefined, sessionId, true, false, { requestId, scope, make: item.make })
  }
  const dispatch = item.kind === 'retry' ? get().retry(sessionId, item.pin) : dispatchMessage()
  void dispatch
    .catch(() => false)
    .then((ok) => {
      if (item.pin) queueDispatchingRetry.delete(sessionId)
      clearTimeout(valve)
      release()
      // 没发出去(网络 / 额度;send 已 toast):放回队首,后面的不越过它。下一次发送 / 压缩会连它一起重试,也可 × 掉。
      if (!ok) queueAfterRun(set, sessionId, { text: item.text, attachments: item.attachments, make: item.make, kind: item.kind, pin: item.pin, requestId, scope }, true)
      // 发出去了:run 已起,endRun 再取下一条;这里再 drain 一次只为兜住「在途期间 run 已经结束」
      else drainQueued(get, set, sessionId)
    })
}
