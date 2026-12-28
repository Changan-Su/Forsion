import { businessSections } from '../../components/CtxMenuButtons'
import { OperationCard } from './OperationCard'
import { PluginSettingsCard, pluginSettingsReport } from './PluginSettingsCard'
import { CompactionNotice } from './CompactionNotice'
import { BtwRelayTag } from './BtwRelayTag'
import { isMarketplaceTool } from '../../components/MarketPluginCards'
import { isStoreOffer, StoreOfferCards } from './StoreOfferCards'
import { PluginSandboxCard, isSandboxCardTool } from './PluginSandboxCard'
import { GitToolCard, gitRepoKey, gitStatusSuperseded, isGitTool, splitGitRuns } from './GitToolCard'
import { HumanUpdateCard } from '../../components/HumanUpdateCard'
import { humanChanges } from '../../services/humanCollaboration'
import { SelfUpdateReceipt } from '../../components/SelfUpdateReceipt'
import { ChangeReceipt } from './ChangeReceipt'
/**
 * 编辑式消息渲染(新视觉):助手在纸面流动(头像 + 安静署名 + 内容 + 悬浮动作),
 * 用户为暖色带尾气泡。子件(思考/工具/待办/审批/反问)以新 t2 风格内联呈现。
 * 接 UiMessage,故可直接喂真实 store 数据(集成期用);回调可选(预览传空)。
 */
import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type Ref } from 'react'
import { useStreamReveal } from './streamReveal'
import { Link2, Copy, RotateCcw, GitBranch, MessageCircleQuestion, CornerUpLeft, Pencil, Volume2, Square, Loader2, LogIn, Zap, History as HistoryIcon, FileCode2, MessageSquare, ShieldQuestion, CircleCheck, CircleX, CircleHelp, Clock, Undo2 } from 'lucide-react'
import { ArrowUpRight, FileInput, Gauge, StepForward } from 'lucide-react'
import { isInterruptedRunError, isLatestAnswer, isLatestRow, turnHasOutput } from './continueTurn'
import { isInflightTool } from '../../tangu/inflightTool'
import { isModelTierLocked, isTierLockedError, recentlyEndedTrial, tierLockedText, trialEndedAtOf } from '../../services/accountQuota'
import { useQuotaTierLock } from '../../tangu/quotaCap'
import { tanguQuotaPrompt, tanguQuotaPromptShownOnce } from '../../tangu/telemetry'
import { TURN_RESUME_OPEN, parseAutoResume, parseInterruptedNotice, type InterruptReason, type TurnResumeReason } from '../../../../../tangu-agent/src/contracts/turnResume'
import { isEngineModelNoApiKey, parseEngineModelNoApiKey } from '../../../../../tangu-agent/src/contracts/engineModelError'
import * as api from '../../services/backendService'
import type { UiMessage, TanguDesktopConfig, AgentConfig, StoredDesktopConfig, ToolEvent, InquiryRequest, SketchItem, LiveWait } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { PreviewTarget } from '../../components/WorkspaceFilePreview'
import { Markdown, RunContext } from '../../components/Markdown'
import { ChatWikiLink, WikiText } from '../../components/ChatWikiLink'
import { leadingCommand } from './composerTokens'
import { RefChipView, splitLeadingRefs } from './RefChipView'
import { splitLeadingQuotes } from './quotes'
import { refusedBody } from './safetyStop'
import { QuotePreview, QuoteTile, findQuoteSource } from './QuoteTile'
import { VoiceBubble } from '../../components/VoiceBubble'
import { FileNote, InlineFiles, useCreationEntry } from '../../components/InlineFiles'
import { SketchCards } from '../../components/SketchCard'
import { ChatIntelligentUi, ChatSketch } from '../../components/WidgetHost'
import { CarryReceipt } from '../../components/intelligentUiCarry'
import { PluginToolCard, WidgetFoldButton, usePlannedCardOf, useToolCardOf, type PlannedCardClaim, type ToolCardClaim } from '../../components/PluginToolCard'
import { HostWebCard, LocalWebCard, isHtmlFile, planWebCards, useSessionCwd, webCardsHere, type WebCardSpec } from './WebCards'
import { BoardCard, planBoardCards, type BoardCardSpec } from './BoardCards'
import { TableChangeCard, TableQueryCard } from './TableChangeCards'
import { planTableCards, planTableQueries, type TableCardSpec, type TableQuerySpec } from './tableCardPlan'
import { onceEach, planAmadeusCards, type AmadeusCardSpec } from './amadeusCardPlan'
import { AmadeusCard } from './AmadeusCards'
import { sketchFence } from '../../amadeus/blocks/sketch/format'
import { streamingArgString } from '../streamingWrite'
import { SystemPromptBlock } from '../../components/SystemPromptBlock'
import './chatAvatars' // 「聊天头像」开关落 <html data-chat-avatars>,见该文件
import './messageTap' // 手机:点一下消息,它的时间和那排按钮出来(整个文档一组监听),见该文件
import { quietTokens } from './messageQuiet'

import { citeIndexOf } from '../../../../../tangu-agent/src/contracts/citeSources'
import { CITE_HOVER } from './citeHover'

registerMessages({
  'chat.wait.queued': { zh: '排队中，尚未开始', en: 'Queued, waiting to start' },
  'chat.wait.response': { zh: '等待响应', en: 'Waiting for a response' },
  'study.progressLine': { zh: '学习 · 已记录 {topic} · 下次复习 {next}', en: 'Study · Recorded {topic} · Review {next}' },
  'delivery.captureMissing': { zh: '客户端实拍和结果尚未核实。请打开目标窗口，核对输入和结果后同屏截图。', en: 'Capture and outcome unverified. Open the client, check the input and result, and capture them together.' },
  'delivery.fileMissing': { zh: '未记录文件展示，请确认交付位置。', en: 'No file display recorded. Check the delivery location.' },
  'delivery.checkFile': { zh: '已展示文件，请打开核对内容。', en: 'File shown. Open it to check the contents.' },
  'delivery.limit': { zh: '已到轮数上限（{count} 轮）', en: 'Turn limit reached ({count} turns)' },
  'delivery.cut': { zh: '输出被截断', en: 'Output truncated' },
  'delivery.repeated': { zh: '工具连续失败', en: 'Repeated tool failures' },
  'delivery.recovery': { zh: '窗口恢复次数已用尽', en: 'Window recovery attempts exhausted' },
  'pc.openProfile': { zh: '查看 {name} 的资料', en: 'Open {name}\'s profile' },
  'pc.openMine': { zh: '查看我的资料', en: 'Open my profile' },
  'chat.team.working': { zh: '工作中 · {activity}', en: 'Working · {activity}' },
  'chat.team.workingIdle': { zh: '工作中', en: 'Working' },
  'chat.team.waiting': { zh: '等待你的审批', en: 'Waiting for your approval' },
  'chat.team.waitingAnswer': { zh: '等你回答', en: 'Waiting for your answer' },
  'chat.team.done': { zh: '已完成', en: 'Done' },
  'chat.approval.pointer': { zh: '{name} 等你批准 · 在输入框上方', en: '{name} is waiting for your approval · above the input box' },
  'chat.approval.pointerN': { zh: '{n} 项操作等你批准 · 在输入框上方', en: '{n} actions are waiting for your approval · above the input box' },
  'chat.inquiry.updateAnswered': { zh: '你答了「{q}」', en: 'You answered “{q}”' },
  'chat.inquiry.updateNone': { zh: '「{q}」没等到回答', en: 'No answer to “{q}”' },
  'chat.inquiry.answerQuote': { zh: '回答：{q}', en: 'Answered: {q}' },
  'chat.inquiry.answerQuoteMany': { zh: '回答了 {n} 个问题', en: 'Answered {n} questions' },
  'chat.inquiry.skippedQuote': { zh: '跳过了：{q}', en: 'Skipped: {q}' },
  'chat.inquiry.noAnswerQuote': { zh: '没回答：{q}', en: 'Not answered: {q}' },
  'chat.inquiry.pointer': { zh: '有问题等你回答 · 在输入框上方', en: 'A question is waiting for your answer · above the input box' },
  'chat.inquiry.expiredLine': { zh: '提问已过期 · {q}', en: 'Question expired · {q}' },
  'chat.inquiry.pointerN': { zh: '{n} 个问题等你回答 · 在输入框上方', en: '{n} questions are waiting for your answer · above the input box' },
  'chat.approval.update.approved': { zh: '已批准并执行 {name}', en: 'Approved and ran {name}' },
  'chat.approval.update.failed': { zh: '已批准，{name} 执行出错', en: 'Approved; {name} ran with an error' },
  'chat.approval.update.rejected': { zh: '已拒绝 {name}（没有执行）', en: 'Rejected {name} (not run)' },
  // M1B:别处答的(执行的电脑本机 / 另一台设备 / 消息通道)—— {where} = approval.byHost* / byDevice … 的「在哪」短语
  'chat.approval.update.byApproved': { zh: '{where}批准', en: 'Approved {where}' },
  'chat.approval.update.byRejected': { zh: '{where}拒绝', en: 'Rejected {where}' },
  // <background_update>(11-20):用户插话时被移到后台的命令结束了
  'chat.background.update.finished': { zh: '后台命令已结束（退出码 {code}）', en: 'Background command finished (exit code {code})' },
  'chat.background.update.ended': { zh: '后台命令已结束', en: 'Background command ended' },
  'chat.background.update.failed': { zh: '后台命令出错', en: 'Background command failed' },
  'chat.background.update.timedOut': { zh: '后台命令超过时限，已停止', en: 'Background command hit the time limit and was stopped' },
  'chat.background.update.stopped': { zh: '后台命令已停止', en: 'Background command stopped' },
})
const UPDATE_KEY = {
  approved: 'chat.approval.update.approved',
  failed: 'chat.approval.update.failed',
  rejected: 'chat.approval.update.rejected',
} as const
const backgroundKey = (r: BackgroundOutcome): string => r.status === 'finished'
  ? (r.exitCode === null ? 'chat.background.update.ended' : 'chat.background.update.finished')
  : r.status === 'timed_out' ? 'chat.background.update.timedOut'
    : r.status === 'failed' ? 'chat.background.update.failed' : 'chat.background.update.stopped'
import { isSelfWriteReceipt } from '../../services/selfUpdates'
import { ThinkTail, ToolGroup, useLastHeadline, describeTool, toolVerb } from '../../components/ToolGroup'
import { processEvidence } from './processEvidence'
import { dmBubbles, hasProcess, processSpanMs } from './dm'
import { DmWorkLine } from './DmParts'
import { useModeRender, useModeTerms } from './useModeRender'
import { useSpeechReveal } from './useSpeechReveal'
import { playSendFlight } from './sendFlight'
import { InquiryCard, PlanCard, TodoList } from '../../components/InquiryCard'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { activityLink } from '../../amadeus/plugins/tanguSeam'
import { desktopActivityAvailable } from '../../features/runtime'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { agentName, agentNames } from '../../agentName'
import { isHtmlCardTool } from '../../tangu/store/tanguSlice'
import { runResultText, type RunResult } from '../../builtins/runCommand'
import { SUB_PROVIDER_LABELS } from '../../components/OnboardingWizard'
import { UI_MODE, nativeChromeDrawsSpaces, nativeSheetPresenter, openMenu, runNativeSheetMenu, useEdgeNudge, type SheetMenuItem } from '@lcl/engine'
import { splitSuggestions, type FenceKind, type SuggestState, type TaskCard } from './suggest'
import { replyText } from './replyText'
import { CreationCards } from './CreationCards'
import { VideoTickets } from './VideoCards'
import { formatDate, formatDateTime, formatMessageTime } from '../../format/time'

import { GithubSkillImport } from './GithubSkillImport'
import { currentPlatform, usesClientInbox } from '../../services/platform'
import { tanguDelegatedAdmin } from '../../tangu/delegatedRole'
import { TaskCards, TaskTraces, type TaskLanding } from './TaskCards'
import { AUTOMATION_DM_ORIGIN, readAutomationDm } from '../../../../../tangu-agent/src/contracts/automationMessage'
import { MuseApprovalLine, MuseTodoCards, MuseTodoTraces, ProactiveMark, isProactive } from './MuseDm'
import { MuseCardLine, MuseFeedbackRow, museCardRef } from './MuseCards'
import { FallbackLine, FallbackModelName, QuotaChips, QuotaRemindChip, QUOTA_RE, isQuotaText, quotaResetFromError, stripQuotaAsk } from './QuotaRelay'
import { classifyRunErrorText, type RunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'
import { isMachineUserRow } from './machineRows'
import { CHILD_UPDATE_OPEN, ChildUpdateLine, ForkBlock, ForkScope, HandoffBlock, SESSION_MESSAGE_OPEN, SessionMessageLine, childIdsOf, handoffIdsOf } from './ChildSessions'
import { APPROVAL_UPDATE_OPEN, BACKGROUND_UPDATE_OPEN, INQUIRY_SKIPPED_ANSWER, INQUIRY_UPDATE_OPEN, approvalForCall, parseApprovalUpdate, parseBackgroundUpdate, parseInquiryUpdate, pickPlanInquiry, type ApprovalOutcome, type BackgroundOutcome } from './approvalQueue'
import { isRemoteApprover, wasDecidedHere } from '../../components/ApprovalCard'
import { answeredByText, approvalPreviewText } from '../../approvalReason'
import { refForSession, targetForSession, useSessionHostName } from '../../services/engine/targets'
import { AttachmentTile } from '../../components/AttachmentTile'
import { ImageStack, stackable } from '../../components/ImageStack'
import { UserFold } from './UserFold'
import { agentEngineErrorText } from '../../tangu/agentEngine'
export type { TaskLanding }
import './chat2.css'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

const isImageAtt = (a: { mimeType?: string; data?: string }): boolean => !!a.mimeType?.startsWith('image/') && !!a.data

export type OrderedToolPart =
  | { t: 'tools'; events: ToolEvent[] }
  | { t: 'sketch'; item: SketchItem }
  | { t: 'intelligent'; event: ToolEvent }
  | { t: 'marketplace'; event: ToolEvent }
  | { t: 'sandbox'; event: ToolEvent }
  | { t: 'pluginSettings'; event: ToolEvent }
  | { t: 'pluginCard'; event: ToolEvent; claim: ToolCardClaim }
  | { t: 'web'; event: ToolEvent; spec: WebCardSpec }
  | { t: 'board'; event: ToolEvent; spec: BoardCardSpec }
  | { t: 'table'; event: ToolEvent; spec: TableCardSpec | TableQuerySpec }
  | { t: 'amadeus'; event: ToolEvent; spec: AmadeusCardSpec }
  | { t: 'git'; events: ToolEvent[] }

/** 直播中还没收口的 sketch 调用 → 草稿卡(10-09,对标 ChatGPT Intelligent UI 边生成边渲染):tool_stream 已把参数增量
 *  累进 ev.arguments,这里从半截 JSON 里把 html 解出来。只在**直播**里算(live):历史 / 中断的未完成调用照旧不画幻影卡。 */
/** 用户气泡的正文:开头的斜杠命令画成一枚(和输入框里同一枚,见 ./composerTokens)。 */

/** 多题回答气泡里每行的问题简称:取第一句、最多 24 个字(按码点截,半个表情不留)。 */
function shortQuestion(q: string): string {
  const first = q.split(/[。？?！!\n]/)[0].trim() || q.trim()
  const cps = [...first]
  return cps.length > 24 ? cps.slice(0, 24).join('') + '…' : first
}

function UserText({ text, fileRefs }: React.ComponentProps<typeof WikiText>) {
  const lead = leadingCommand(text)
  return <>{lead && <span className="t2-cmd">{lead.cmd}</span>}<WikiText text={lead ? lead.rest : text} fileRefs={fileRefs} /></>
}

function draftSketchOf(ev: ToolEvent): SketchItem | undefined {
  if (!isHtmlCardTool(ev.name) || ev.done || !ev.arguments) return undefined
  const html = streamingArgString(ev.arguments, 'html')
  if (!html || !html.trim()) return undefined
  const title = streamingArgString(ev.arguments, 'title')
  return { callId: ev.id, html, ...(title ? { title } : {}), draft: true }
}

const failedIntelligentUi = (ev: ToolEvent): boolean => ev.name === 'intelligent_ui' && ev.done && (!!ev.isError || /^Error[:\s]/i.test(ev.result || ''))

/**
 * 把一个连续工具段按 Sketch 完成点切开。Sketch 的工具行仍留在前一组中,卡片紧跟其后(原生文档的工具行不留,见下)；
 * 后续工具另起一组,于是多个草图与正文都不会再被批量挪到消息末尾。
 * live=消息还在直播:没收口的 sketch 调用也出一张草稿卡(同 callId,终稿到达原地换成正式卡)。
 * cardOf=插件结果卡片的认领(toolResultCards.useToolCardOf):认领了的调用画卡片**代替**通用记录(同原生文档),
 * 前后的工具各成一组;没认领的(运行中、出错、插件停用 / 重载)照旧是通用记录。
 * webOf=本地网页卡 / 服务卡(WebCards.planWebCards):工具行留着,卡排在这一段工具的最后 —— 不切开工具组,
 * 卡自己判定不画时(文件在 Vite 项目里、地址还没认出、不是本机会话)不留下两截工具组。
 * boardOf=白板卡(BoardCards.planBoardCards):同网页卡,排在这一段工具的最后。
 * amadeusOf=日程 / 笔记卡(amadeusCardPlan.planAmadeusCards):同白板卡。
 * tableOf=多维表的改动卡和查询卡(tableCardPlan):同白板卡。
 */
export function partitionToolSegment(events: ToolEvent[], sketches?: SketchItem[], live = false, cardOf?: (ev: ToolEvent) => ToolCardClaim | undefined, webOf?: (ev: ToolEvent) => WebCardSpec | undefined, boardOf?: (ev: ToolEvent) => BoardCardSpec | undefined, amadeusOf?: (ev: ToolEvent) => AmadeusCardSpec | undefined, tableOf?: (ev: ToolEvent) => TableCardSpec | TableQuerySpec | undefined): OrderedToolPart[] {
  const sketchByCall = new Map((sketches || []).map((item) => [item.callId, item]))
  const parts: OrderedToolPart[] = []
  const webs: OrderedToolPart[] = []
  let tools: ToolEvent[] = []
  let gitRun: ToolEvent[] = []
  const flushTools = (): void => {
    if (tools.length) parts.push({ t: 'tools', events: tools })
    tools = []
  }
  for (const [i, ev] of events.entries()) {
    // 断在半截的调用(没开始 / 结果未知,见 inflightTool.ts):只进通用过程行画成灰色一步,不出任何结果卡(那些卡会把它当成功)。
    // 原生文档例外(#1090 07a):它没有副作用,到达的那部分照样画、标成未完成、按钮不可用,用户在卡上改过的也还在。
    if (isInflightTool(ev) && ev.name !== 'intelligent_ui') {
      if (gitRun.length) { flushTools(); parts.push({ t: 'git', events: gitRun }); gitRun = [] } // 前面跑完的几步 git 照样收口出卡
      tools.push(ev)
      continue
    }
    if (ev.name === 'intelligent_ui') {
      // 原生文档就是回答本身(10-13,对标 ChatGPT:整条回答是一棵组件树,没有「工具」这一层):
      // 生成中和成功的调用不在文档上面挂工具行;被拒收的那次留着,错误看得见。
      const failed = failedIntelligentUi(ev)
      if (failed) tools.push(ev)
      flushTools()
      // 失败即撤下残缺内容,不等同段重试成功;跨文字段的重绘也只显示新卡。
      if (!failed) parts.push({ t: 'intelligent', event: ev })
      continue
    }
    if (pluginSettingsReport(ev)) { flushTools(); parts.push({ t: 'pluginSettings', event: ev }); continue }
    const claim = cardOf?.(ev)
    // 收进「还有 N 张」的组件(不是按钮那一张)什么都不画,也不打断这段工具记录
    if (claim && (claim as PlannedCardClaim).hidden && !(claim as PlannedCardClaim).fold) continue
    if (claim) { flushTools(); parts.push({ t: 'pluginCard', event: ev, claim }); continue }
    if (isSandboxCardTool(ev)) { flushTools(); parts.push({ t: 'sandbox', event: ev }); continue }
    // git_* 的工具行留着,连续几步 git 跑完后接一张 Git 卡(GitToolCard;下一个不是 git 调用时收口)。
    // 多仓 Git:换了仓(结果的 repoInfo / 参数 repo)先把上一个仓的卡收口,再接这一步的工具行 —— 卡跟在自己那几行后面
    if (isGitTool(ev)) {
      if (ev.done && gitRun.length && gitRepoKey(gitRun[gitRun.length - 1]) !== gitRepoKey(ev)) { flushTools(); parts.push({ t: 'git', events: gitRun }); gitRun = [] }
      tools.push(ev)
      if (ev.done) gitRun.push(ev)
      if (gitRun.length && !(events[i + 1] && isGitTool(events[i + 1]))) { flushTools(); parts.push({ t: 'git', events: gitRun }); gitRun = [] }
      continue
    }
    tools.push(ev)
    if (isMarketplaceTool(ev) && ev.done && !ev.isError) { flushTools(); parts.push({ t: 'marketplace', event: ev }); continue }
    const web = webOf?.(ev)
    if (web) webs.push({ t: 'web', event: ev, spec: web })
    const board = boardOf?.(ev)
    if (board) webs.push({ t: 'board', event: ev, spec: board })
    const table = tableOf?.(ev)
    if (table) webs.push({ t: 'table', event: ev, spec: table })
    const amadeusCard = amadeusOf?.(ev)
    if (amadeusCard) webs.push({ t: 'amadeus', event: ev, spec: amadeusCard })
    const sketch = sketchByCall.get(ev.id) ?? (live ? draftSketchOf(ev) : undefined)
    if (!sketch) continue
    flushTools()
    parts.push({ t: 'sketch', item: sketch })
  }
  flushTools()
  return webs.length ? [...parts, ...webs] : parts
}

/** 头像回退:无图时取昵称首字(支持 CJK/emoji),对齐 desktop1.0。 */
export function firstChar(s?: string): string {
  const t = (s || '').trim()
  return t ? Array.from(t)[0].toUpperCase() : '?'
}

/** 运行错误人话化:undici 的 "fetch failed"/"terminated" 这类短语对用户零信息量,
 *  按特征映射成可行动的说明,原文保留在括号里供排查。未命中的原样透出。 */
/** 订阅直连(codex / xai)的 OAuth 凭证失效:上游把这句英文原样甩回来,用户唯一能做的动作是重新登录。
 *  ⚠️ 句式钉死在上游那句,**别放宽成泛 /expired/** —— Forsion 自家云 token 过期也会说 expired,那种
 *  要走 /login 重登 Forsion,不是去设置里重登直连账号;把人导到错的登录入口比不给按钮更坏。 */
const SUB_EXPIRED_RE = /provided authentication token is expired|try signing in again/i

const ERR_RULES: Array<[RegExp, string]> = [
  // 引擎自家错误码(agentLoop publish 的 error 字段是裸码):精确规则放前面
  [SUB_EXPIRED_RE, 'chat.err.subExpired'], // 比下面通用的 401 更具体,必须排在它前面
  [/\b(?:invalid_model|model_not_found|model_not_available|unsupported_model)\b/i, 'chat.err.retryModel'],
  [/\b(?:content_policy_violation|policy_violation|content_filter|safety_violation)\b/i, 'chat.err.retryPolicy'],
  [/token_quota_exceeded/i, 'chat.err.quota'],
  [/model_tier_locked/i, 'chat.err.tierLocked'], // 会员档位用不了这个模型(服务端 403);必须排在通用 401/403 前面
  [/masking_failed/, 'chat.err.maskFailed'], // 引擎 llm/outboundMask.ts:开着却跑不了 → 这一轮不发
  [/masking_blocked/, 'chat.err.maskBlocked'],
  [QUOTA_RE, 'chat.err.quotaUsed'], // 订阅额度 / 账单配额用完:几小时才重置,不是限流(必须排在 429 前面)
  [/engine_unavailable_remote/i, 'chat.err.engineRemote'], // 契约 C6:远程污点 run 不进外部引擎
  [/run_cost_exceeded/i, 'chat.err.runCost'],
  [/input_too_large/i, 'chat.err.inputTooLarge'],
  [/image_attachment_conversion_failed/i, 'chat.err.imageConversion'],
  [/group_needs_2_agents/i, 'chat.err.groupAgents'],
  [/^orphaned$|stale: process restarted/i, 'chat.err.orphaned'], // 真实产生方写 'stale: process restarted'(sqlStateStore.failStaleRuns)
  [/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i, 'chat.err.network'],
  [/terminated|ECONNRESET|socket hang up|premature close/i, 'chat.err.dropped'],
  [/ETIMEDOUT|timed? ?out/i, 'chat.err.timeout'],
  [/(^|\D)(401|403)(\D|$)|unauthorized|invalid[ _-]?api[ _-]?key/i, 'chat.err.auth'],
  [/(^|\D)429(\D|$)|rate[ _-]?limit|per ?minute|allocated quota exceeded/i, 'chat.err.rate'],
  [/(^|\D)5\d\d(\D|$)|bad gateway|overloaded/i, 'chat.err.server'],
]
/** 服务端 quotaExceededMessage 的两句提示,只认英文半句(中文那半措辞可以改):
 *  enable =「开关没开,开了就能用积分接着用」;topup =「开着,积分也用完了」 */
const QUOTA_POINTS_ENABLE_RE = /Turn on "Continue with points"/i
const QUOTA_POINTS_OUT_RE = /points have run out/i
/** 引擎给的类别(或按原文认出的)→ 文案键。只在 ERR_RULES 命中的是「通用」那几条(或没命中)时用:引擎自家的错误码说得更具体。 */
const GENERIC_ERR_KEYS = new Set(['chat.err.quotaUsed', 'chat.err.network', 'chat.err.dropped', 'chat.err.timeout', 'chat.err.auth', 'chat.err.rate', 'chat.err.server'])
const CREDITS_RE = /credit|balance|余额|欠费|payment required|(^|\D)402(\D|$)/i
function kindKey(kind: RunErrorKind, raw: string, hit: string | undefined): string | undefined {
  switch (kind) {
    case 'rate_limit': return 'chat.err.rate'
    case 'quota': return CREDITS_RE.test(raw) ? 'chat.err.credits' : 'chat.err.quotaUsed'
    case 'auth': return SUB_EXPIRED_RE.test(raw) ? 'chat.err.subExpired' : 'chat.err.auth'
    case 'network': return hit === 'chat.err.dropped' || hit === 'chat.err.timeout' ? hit : 'chat.err.network'
    case 'context': return 'chat.err.context'
    default: return hit
  }
}

/**
 * 失败那一行的说法(插件开发优化方案 11-23「报错先归类再出文案」):text = 人话(中英),raw = 原文,收进「看原文」(不再拼在括号里)。
 * kind = 引擎在 error 事件上给的类别;没有(旧引擎 / 重载回来的行)按原文认(contracts/runErrorKind.ts,与引擎同一份)。
 * 引擎自家的错误码(token_quota_exceeded、tierLocked、run_cost_exceeded…)仍按 ERR_RULES 走,它们说得比类别具体。
 */
export function describeRunError(raw: string | undefined, t: (k: string, v?: Record<string, unknown>) => string, modelName = '', trialEndedDate = '', kind?: RunErrorKind): { text: string; raw?: string } {
  const engineAgent = agentEngineErrorText(raw, t) // 跑在 DSH 上的 Agent 没跑起来(引擎发的 agent_engine_* 码,带引擎名)
  if (engineAgent) return { text: engineAgent, raw }
  if (!raw) return { text: t('chat.error') }
  raw = stripQuotaAsk(raw)
  if (isEngineModelNoApiKey(raw)) return engineModelNoApiKeyText(raw, t)
  const hit = ERR_RULES.find(([re, key]) => re.test(raw!) && (key !== 'chat.err.quotaUsed' || isQuotaText(raw!)))?.[1]
  // 这一句自己就说清了,不再把机器码 / JSON 回包挂出来(「复制错误」「看原文」照样拿得到原文)
  if (hit === 'chat.err.tierLocked') return { text: tierLockedText(raw, t, modelName, trialEndedDate) }
  // Forsion 额度用完:服务端在机器码后面补了一句积分提示(给不认识积分的旧客户端看,见 server quotaExceededMessage),
  // 只在积分帮得上时才补。这里按它选自己的说法;裸码 = 积分帮不上(后台任务、组织账号、已到预支硬顶)
  // 或老服务端,就不提积分(Codex 11-15)
  if (hit === 'chat.err.quota') {
    const key = QUOTA_POINTS_OUT_RE.test(raw) ? 'chat.err.quotaPointsOut' : QUOTA_POINTS_ENABLE_RE.test(raw) ? 'chat.err.quotaPoints' : 'chat.err.quota'
    return { text: t(key), raw: 'token_quota_exceeded' }
  }
  const k = !hit || GENERIC_ERR_KEYS.has(hit) ? kindKey(kind || classifyRunErrorText(raw), raw, hit) : hit
  if (k === 'chat.err.quotaUsed') {
    const time = quotaResetFromError(raw)
    return { text: t(time ? 'chat.err.quotaUsedAt' : 'chat.err.quotaUsed', { time }), raw }
  }
  return k ? { text: t(k), raw } : { text: raw }
}

/** 一行字的旧口径(人话 + 括号里的原文):给只能放一行字的地方和旧测试。 */
export function humanizeRunError(raw: string | undefined, t: (k: string, v?: Record<string, unknown>) => string, modelName = '', trialEndedDate = '', kind?: RunErrorKind): string {
  const d = describeRunError(raw, t, modelName, trialEndedDate, kind)
  return d.raw && d.raw !== d.text ? `${d.text}(${d.raw})` : d.text
}

/** 外部引擎的当前模型要 API key 而没有配(引擎拼的那一句见 tangu-agent/src/contracts/engineModelError.ts;实测来源:
 *  DSH 只用账号登录时,新会话的缺省模型走的是要 key 的那条线,不选模型每一句都失败)。点名当前模型和能换成哪些;
 *  引擎的原话留在括号里。句式拆不开(被截断 / 改写过)就给不点名的说法,整句留在括号里。 */
function engineModelNoApiKeyText(raw: string, t: (k: string, v?: Record<string, unknown>) => string): { text: string; raw: string } {
  const info = parseEngineModelNoApiKey(raw)
  if (!info?.model) return { text: t('chat.err.engineModelNoKey'), raw }
  const vars = { engine: info.engine, model: info.model, others: info.others.join(t('chat.err.listSep')) }
  return { text: t(info.others.length ? 'chat.err.engineModelNoKeyPick' : 'chat.err.engineModelNoKeyOnly', vars), raw: info.raw }
}

registerMessages({
  'chat.err.subExpired': {
    zh: '直连账号的登录已过期，需要重新登录',
    en: 'Your direct-connection sign-in has expired — please sign in again',
  },
  'chat.err.relogin': { zh: '重新登录 {provider}', en: 'Sign in to {provider} again' },
  'chat.err.quotaPage': { zh: '额度与积分', en: 'Quota & points' },
  'chat.err.quotaPoints': {
    zh: 'AI 额度已用尽：可以在「额度与积分」里开启「用积分继续」，用积分接着用；也可以使用重置卡立即恢复，或升级会员提高上限',
    en: 'AI quota used up — turn on "Continue with points" in Quota & points to keep going with your points, use a reset card to restore it now, or upgrade your plan',
  },
  'chat.err.quotaPointsOut': {
    zh: 'AI 额度用完了，积分也用完了：可以充值积分、使用重置卡立即恢复，或升级会员提高上限',
    en: 'Your AI quota and points are both used up — top up points, use a reset card to restore it now, or upgrade your plan',
  },
  'chat.err.retryModel': { zh: '当前模型不可用，请检查模型名称或切换模型', en: 'This model is unavailable. Check its name or switch models.' },
  'chat.err.retryPolicy': { zh: '服务商因内容政策拒绝了请求，请修改后再发送', en: 'The provider declined this request under its content policy. Revise it before sending.' },
  'chat.retry': { zh: '重试', en: 'Retry' },
  'chat.continue': { zh: '继续生成', en: 'Continue' },
  'chat.continueTip': { zh: '保留已生成的内容，从断开处接着写', en: 'Keep what was generated and pick up where it stopped' },
  'chat.truncated': { zh: '回答写到长度上限，停在了半句。', en: 'The reply hit the length limit and stopped mid-sentence.' },
  'chat.lengthResumed': { zh: '回答较长，写到长度上限后自动接着写了一次。', en: 'This reply was long; it hit the length limit and was continued once automatically.' },
  'chat.regenerateTip': { zh: '删掉这一轮，从你的消息重新生成', en: 'Discard this turn and regenerate from your message' },
  'msg.resumed': { zh: '从这里继续生成', en: 'Continued from here' },
  // 不是用户按停的中断(中断任务续跑方案 B 第 7、8 节):⏸ = 没自动接着做,给「继续生成」;↻ = 引擎重启后已经自动接着做了
  'msg.interruptedBy.appQuit': { zh: '应用退出时这一轮还没做完', en: 'This task was cut off when the app quit' },
  'msg.interruptedBy.appUpdate': { zh: '更新打断了这一轮', en: 'An update interrupted this task' },
  'msg.interruptedBy.engineRestart': { zh: '引擎重启打断了这一轮', en: 'The engine restarted mid-task' },
  'msg.interruptedBy.accountChange': { zh: '切换账号打断了这一轮', en: 'Switching accounts interrupted this task' },
  'msg.interruptedBy.engineStop': { zh: '引擎被停止，这一轮还没做完', en: 'The engine was stopped before this task finished' },
  'msg.interruptedBy.crash': { zh: '引擎意外退出，这一轮还没做完', en: 'The engine stopped unexpectedly before this task finished' },
  'msg.interruptedBy.workerRestart': { zh: '服务重启打断了这一轮', en: 'A server restart interrupted this task' },
  'msg.autoResumed.appQuit': { zh: '应用退出时这一轮还没做完，已接着做', en: 'The app quit mid-task — picked up where it left off' },
  'msg.autoResumed.appUpdate': { zh: '更新打断了这一轮，已接着做', en: 'An update interrupted this task — picked up where it left off' },
  'msg.autoResumed.engineRestart': { zh: '引擎重启打断了这一轮，已接着做', en: 'The engine restarted mid-task — picked up where it left off' },
  'msg.autoResumed.crash': { zh: '引擎意外退出，已接着做', en: 'The engine stopped unexpectedly — picked up where it left off' },
  'msg.autoResumed.workerRestart': { zh: '服务重启打断了这一轮，已接着做', en: 'A server restart interrupted this task — picked up where it left off' },
  'chat.copyError': { zh: '复制错误', en: 'Copy error' },
  'rewind.title': { zh: '回退到这条消息', en: 'Rewind to this message' },
  'rewind.counting': { zh: '正在统计改动…', en: 'Counting changes…' },
  'rewind.codeOnly': { zh: '仅回退代码（{n} 个文件）', en: 'Code only ({n} file(s))' },
  'rewind.convOnly': { zh: '仅回退对话（原文回输入框）', en: 'Conversation only (prompt back in the box)' },
  'rewind.both': { zh: '代码 + 对话都回退', en: 'Both code and conversation' },
  // 如实写覆盖范围:快照只挂在内置写文件工具上,终端命令与插件/MCP 工具的写入拿不到 pre-image。
  'rewind.scopeNote': {
    zh: '只覆盖 Agent 经内置写文件工具（write/edit/multi_edit/apply_patch）改过的文件；终端命令与插件/MCP 工具改的不在内。',
    en: 'Covers only files changed through the built-in file-writing tools (write/edit/multi_edit/apply_patch); changes made by shell commands or plugin/MCP tools are not included.',
  },
  'rewind.skippedNote': { zh: '另有 {n} 个文件当时太大未存快照，恢复不了。', en: '{n} file(s) were too large to snapshot and cannot be restored.' },
  'rewind.keepNote': { zh: 'Agent 新建、之后又被改动过的文件会原样保留，不会被删。', en: 'Files the agent created that changed afterwards are kept as-is, never deleted.' },
})

/** 该不该给「重新登录」按钮:句式命中 **且** 当前模型确实来自订阅直连(模型 id 前缀就是 provider id,
 *  见 tangu-agent 的 OAUTH_PROVIDERS)。认不出 provider 就只翻译文案、不给按钮 —— 免得把 BYO-key 或
 *  Forsion 云端的鉴权错误也导到直连登录入口去。 */
export function subLoginProvider(raw: string | undefined, modelId: string | undefined): string | null {
  if (!raw || !SUB_EXPIRED_RE.test(raw)) return null
  const id = (modelId || '').split('/')[0]
  return id && id in SUB_PROVIDER_LABELS ? id : null
}

/** 错误条尾巴上的「重新登录 X」:跳设置 → 模型页,订阅登录按钮就在那一节。
 *  订阅登录是 standalone 专属(providerLogin 这条 IPC 只有桌面壳有),别处那个设置页里根本没有登录
 *  入口 —— 按钮到了那儿就是条死路,故一并挡掉。 */
export function ReloginChip({ error, modelId }: { error?: string; modelId?: string }) {
  const { t } = useI18n()
  const id = subLoginProvider(error, modelId)
  if (!id || !window.tangu?.providerLogin) return null
  return (
    <button className="t2-relogin" onClick={() => useApp.getState().openSettings('model/m-providers')}>
      <LogIn size={12} /> {t('chat.err.relogin', { provider: SUB_PROVIDER_LABELS[id] })}
    </button>
  )
}

/** Forsion 额度用尽那条错误(和会员档位锁住的错误分开:只有前者算额度提示,匿名计数 quota_prompt 的 run-error 入口)。 */
const isQuotaExhaustedError = (error?: string): boolean => !!error && /token_quota_exceeded/i.test(error)
/** 运行出错那行的额度提示露出:每条消息只计一次(芯片随滚动 / 切会话重挂不重复计);两颗芯片同一条消息共用一次。 */
function useRunErrorQuotaShown(show: boolean, msgId: string | undefined): void {
  useEffect(() => { if (show && msgId) tanguQuotaPromptShownOnce('run-error', msgId) }, [show, msgId])
}

/** 额度用尽 / 会员档位用不了这个模型那两条错误后面的「升级会员」:打开支付中心。宿主没有支付中心(没装云账号扩展)就不给。 */
export function UpgradeChip({ error, msgId }: { error?: string; msgId?: string }) {
  const { t } = useI18n()
  const quota = isQuotaExhaustedError(error)
  const show = !!error && (isTierLockedError(error) || quota) && !!window.tangu?.openPayCenter
  useRunErrorQuotaShown(show && quota, msgId)
  if (!show) return null
  return (
    <button type="button" className="t2-relogin" data-testid="msg-upgrade" onClick={() => { if (quota) tanguQuotaPrompt('run-error', 'upgrade'); void window.tangu?.openPayCenter?.({ entry: 'run-error' }) }}>
      <ArrowUpRight size={12} /> {t('chat.err.upgrade')}
    </button>
  )
}

/** 额度用尽那条错误后面的「额度与积分」:打开云账号扩展画的那一页(「用积分继续」开关、重置卡、积分余额都在那)。
 *  扩展没注册这一页(没装 / 旧宿主 / 没登录云账号)就不给。 */
export function QuotaPageChip({ error, msgId }: { error?: string; msgId?: string }) {
  const { t } = useI18n()
  const hasPage = usePluginStore((s) => s.activeIds.includes('forsion-extend') &&
    s.settingsViews.some((v) => v.pluginId === 'forsion-extend' && v.item.id === 'quota' && v.item.category === 'forsion'))
  const show = isQuotaExhaustedError(error) && hasPage
  useRunErrorQuotaShown(show, msgId)
  if (!show) return null
  return (
    <button type="button" className="t2-relogin" data-testid="msg-quota-page"
      onClick={() => { tanguQuotaPrompt('run-error', 'more'); useApp.getState().openSettings('forsion/fx:forsion-extend:quota' as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0]) }}>
      <Gauge size={12} /> {t('chat.err.quotaPage')}
    </button>
  )
}

/** 内联文件渲染所需上下文(displayFiles 用)。 */
export interface FileCtx {
  cfg: TanguDesktopConfig
  sessionId: string
  execMode: AgentConfig['execMode']
  onOpenPreview?: (t: PreviewTarget) => void
}

/** 运行中已经发出、Agent 还没读到的那条(ChatView 按 steerPending 画在对话末尾,读到后同 id 原地转正)。 */
export interface PendingSend {
  paused?: boolean
  /** 本轮结束后才发(外部引擎 / /refine / /compact 等不能中途插话的):小字换成「本轮结束后发送」,没有「立即插话」。 */
  local: boolean
  /** 连发多条时小字只挂最后一条下面。 */
  hint: boolean
  onWithdraw: () => void
  onSteerNow?: () => void
}

export interface MessageHandlers {
  onCopy?: (text: string) => void
  onRegenerate?: () => void
  /** 接着问:从这条分出一支(主区就地换成新的那支)。 */
  onBranch?: () => void
  /** 顺便问:挂在这条上问,开在右边那块面板,不进对话。 */
  onAside?: () => void
  onEdit?: () => void
  /** 朗读本条(再次点击=停止);未配置 TTS 时不传 → 按钮不渲染。text = 摘掉建议围栏的正文。 */
  onSpeak?: (text: string) => void
  /** 点了自动化建议芯片:把这句话当作用户自己发的消息送出去(建议本身不建规则)。 */
  onSuggest?: (text: string) => void
  /** 任务卡(```forsion-task)的落点点击:卡片本身什么也不做,点了才发消息 / 建 Muse 日程。
   *  返回 false = 没做成(卡片保留按钮);其余(true / void)= 做成,卡片定格。 */
  onTask?: (card: TaskCard, landing: TaskLanding) => boolean | void | { childId: string } | Promise<boolean | void | { childId: string }>
  /** 有就说明这个视图在对话末尾画了卡片堆(10-23 方案 B):任务卡只在这里留一行,点了滚过去;审批 / 提问不再留「在输入框上方」那行。 */
  onJumpDeck?: () => void
  /** 回退到本条消息的时刻(B1):仅代码 / 仅对话 / 两者。 */
  onRewind?: (mode: 'code' | 'conversation' | 'both') => void
  /** 把这条回答插回笔记(评审 G3-08,见 insertToNote.ts);宿主没有 Amadeus 编辑能力时不传 → 按钮不渲染。text = 摘掉围栏的正文。 */
  onInsertNote?: (text: string) => void
  /** 插件结果卡片的 call.quote:挂成这块输入框上方的引用卡(同划线「引用」)。不传 → 退回主对话的输入框。 */
  onQuote?: (text: string) => void
  /** 原生卡的 compose 动作(#1086 03b):文字接到这段对话输入框已有内容的后面,不发送。只读视图不传 → 按钮不可用。 */
  onCompose?: (text: string) => void
  /** 回答失败后「重试」:同 /retry(从最后一条用户消息重发)。只读视图不传 → 不出按钮。 */
  onRetry?: () => void
  /** 「继续生成」:不删,发 <turn_resume> 接着写(store.continueRun)。这一轮有产出时才露出;只读视图不传。
   *  reason = 停下的原因(出错 / 写到输出上限 / 用户停下),决定那一行怎么跟模型说;缺省按出错。 */
  onContinue?: (reason?: TurnResumeReason) => void
}

/** 中断原因 → 文案 key(模块作用域只存 key,渲染期再 t())。↻ 只有能自动续的几种有文案,其余落回「从这里继续生成」。 */
const INTERRUPTED_LINE: Record<InterruptReason, string> = {
  app_quit: 'msg.interruptedBy.appQuit', app_update: 'msg.interruptedBy.appUpdate', engine_restart: 'msg.interruptedBy.engineRestart',
  account_change: 'msg.interruptedBy.accountChange', engine_stop: 'msg.interruptedBy.engineStop', crash: 'msg.interruptedBy.crash',
  worker_restart: 'msg.interruptedBy.workerRestart',
}
const AUTO_RESUMED_LINE: Partial<Record<InterruptReason, string>> = {
  app_quit: 'msg.autoResumed.appQuit', app_update: 'msg.autoResumed.appUpdate', engine_restart: 'msg.autoResumed.engineRestart',
  crash: 'msg.autoResumed.crash', worker_restart: 'msg.autoResumed.workerRestart',
}
export const interruptedLineKey = (reason: InterruptReason): string => INTERRUPTED_LINE[reason]
export const autoResumedLineKey = (reason: InterruptReason): string => AUTO_RESUMED_LINE[reason] || 'msg.resumed'

/**
 * 带原因的中断行(<turn_interrupted>\n[reason: …],引擎重启后没自动接着做时插的):一条说明原因的细线(⏸,同「已在此处打断」那条的样式),
 * 它是会话最后一行、会话没在跑时下面给「继续生成」(这一轮有产出)或「重试」(什么都还没产出,两者此时等价)。
 * 「继续生成」发的 <turn_resume> 带同一个原因:告诉模型不是用户停的。
 */
function InterruptedLine({ msg, reason, sessionId, handlers, rootRef }: { msg: UiMessage; reason: InterruptReason; sessionId?: string; handlers?: MessageHandlers; rootRef?: Ref<HTMLDivElement> }) {
  const { t } = useI18n()
  const can = useApp((s) => !!sessionId && !s.runningBySession[sessionId] && isLatestRow(s.messagesBySession[sessionId], msg.id))
  const hasOutput = useApp((s) => can && turnHasOutput(s.messagesBySession[sessionId!]))
  const canContinue = can && hasOutput && !!handlers?.onContinue
  const canRetry = can && !hasOutput && !!handlers?.onRetry
  return (
    <div ref={rootRef}>
      <div className="t2-sys t2-interrupted" data-interrupted={reason}>⏸ {t(interruptedLineKey(reason))}</div>
      {(canContinue || canRetry) && (
        <div className="t2-retry-row t2-interrupted-actions">
          {canContinue && <button type="button" className="t2-retry-btn lead" data-testid="msg-continue" title={t('chat.continueTip')} onClick={() => handlers!.onContinue!(reason)}><StepForward size={13} />{t('chat.continue')}</button>}
          {canRetry && <button type="button" className="t2-retry-btn lead" data-testid="msg-retry" onClick={() => handlers!.onRetry!()}><RotateCcw size={13} />{t('chat.retry')}</button>}
        </div>
      )}
    </div>
  )
}

/** 停在半截、但不是出错的两种(11-15,借鉴 DeepSeek chat-demo 方案 ①):用户按了停止 / 写到输出上限(引擎自动接过一次仍停在半句)。
 *  原因一行照「⏹ 已停止」的灰字;按钮行照出错那一行(RunErrorRow)。按钮只在这是会话最后一条回答、没在跑、这一轮有产出时出;
 *  停下的只给「继续生成」(「重新生成」悬停操作条里已有),截断的再给「重新生成」。 */
function HaltRow({ msg, sessionId, handlers }: { msg: UiMessage; sessionId?: string; handlers?: MessageHandlers }) {
  const { t } = useI18n()
  // 不是用户按停的中断(error = interrupted:<原因>):不说「已停止」,也不给会告诉模型「用户停的」那个「继续生成」——
  // 引擎重启后会补一行说明原因的线(自动接着做,或在那一行上给「继续生成」)
  const kind: TurnResumeReason | null = msg.status === 'stopped' ? (isInterruptedRunError(msg.error) ? null : 'stopped') : msg.status === 'done' && msg.truncated ? 'length' : null
  const can = useApp((s) => !!kind && !!sessionId && !s.runningBySession[sessionId]
    && isLatestAnswer(s.messagesBySession[sessionId], msg.id) && turnHasOutput(s.messagesBySession[sessionId]))
  if (!kind) return null
  const canContinue = can && !!handlers?.onContinue
  const canRegen = can && kind === 'length' && !!handlers?.onRetry
  return (
    <>
      <div className="t2-dim" data-halt={kind}>{kind === 'stopped' ? `⏹ ${t('chat.aborted')}` : t('chat.truncated')}</div>
      {(canContinue || canRegen) && (
        <div className="t2-retry-row">
          {canContinue && <button type="button" className="t2-retry-btn lead" data-testid="msg-continue" title={t('chat.continueTip')} onClick={() => handlers!.onContinue!(kind)}><StepForward size={13} />{t('chat.continue')}</button>}
          {canRegen && <button type="button" className="t2-retry-btn" data-testid="msg-retry" title={t('chat.regenerateTip')} onClick={() => handlers!.onRetry!()}><RotateCcw size={13} />{t('chat.action.regenerate')}</button>}
        </div>
      )}
    </>
  )
}

/** 失败那一行 + 下面「重试 · 复制错误」(走查续六 6.3)。只在会话最后一条、且没在跑时给重试:重试后新一轮接上,按钮自然消失。 */
function RunErrorRow({ msg, sessionId, modelId, handlers }: { msg: UiMessage; sessionId?: string; modelId?: string; handlers?: MessageHandlers }) {
  const { t, locale } = useI18n()
  const canRetry = useApp((s) => !!handlers?.onRetry && !!sessionId && !s.runningBySession[sessionId] && s.messagesBySession[sessionId]?.at(-1)?.id === msg.id)
  // 这一轮已有产出(正文 / 工具调用):「重试」会把它们删掉重来 —— 拆成「继续生成」(主)与「重新生成」两条路
  const canContinue = useApp((s) => canRetry && !!handlers?.onContinue && turnHasOutput(s.messagesBySession[sessionId!]))
  // 模型被会员档位拦下:modelId 是会话「现在」选着的模型,不一定是当时那个 —— 只有它确实还锁着才点名,否则说「这个模型」
  const tierLocked = isTierLockedError(msg.error)
  const { cap: multiplierCap, trials } = useQuotaTierLock(tierLocked)
  const sessionModel = useApp((s) => (tierLocked && modelId ? s.modelsResp?.models.find((m) => m.id === modelId) : undefined))
  const stillLocked = !!sessionModel && isModelTierLocked(sessionModel, multiplierCap, trials)
  const modelName = stillLocked ? sessionModel!.name : ''
  // 限时开放刚结束(7 天内)被拦:说「限时体验已于 {date} 结束」,不说倍率
  // 服务端回包里的结束时刻优先(后台提前结束时,本机记着的到期还在以后);没有再看本机见过的
  const trialEnded = stillLocked ? (trialEndedAtOf(msg.error) ?? recentlyEndedTrial(sessionModel!.id)) : null
  const trialEndedDate = trialEnded != null ? formatDate(trialEnded, { locale }) : ''
  // 人话一行 + 原文收进「看原文」(11-23):引擎带了类别按类别说,没带按原文认
  const described = describeRunError(msg.error, t, modelName, trialEndedDate, msg.errorKind)
  const hasRaw = !!described.raw && described.raw !== described.text
  const [rawOpen, setRawOpen] = useState(false)
  return (
    <>
      <div className="t2-tool err">
        <span className="t2-status-err">✕ {described.text}</span>
        {hasRaw && <button type="button" className="t2-err-raw-toggle" data-testid="msg-error-raw" aria-expanded={rawOpen} onClick={() => setRawOpen((v) => !v)}>{t(rawOpen ? 'chat.err.rawHide' : 'chat.err.rawShow')}</button>}
        <ReloginChip error={msg.error} modelId={modelId} />
        <QuotaPageChip error={msg.error} msgId={msg.id} />
        <UpgradeChip error={msg.error} msgId={msg.id} />
        <QuotaRemindChip error={msg.error} sessionId={sessionId} modelId={modelId} />
        <QuotaChips error={msg.error} messageId={msg.id} sessionId={sessionId} modelId={modelId} />
      </div>
      {hasRaw && rawOpen && <pre className="t2-err-raw" data-testid="msg-error-raw-text">{described.raw}</pre>}
      {(canRetry || (handlers?.onCopy && msg.error)) && (
        <div className="t2-retry-row">
          {canContinue && <button type="button" className="t2-retry-btn lead" data-testid="msg-continue" title={t('chat.continueTip')} onClick={() => handlers!.onContinue!()}><StepForward size={13} />{t('chat.continue')}</button>}
          {canRetry && <button type="button" className={canContinue ? 't2-retry-btn' : 't2-retry-btn lead'} data-testid="msg-retry" title={canContinue ? t('chat.regenerateTip') : undefined} onClick={() => handlers!.onRetry!()}><RotateCcw size={13} />{t(canContinue ? 'chat.action.regenerate' : 'chat.retryOriginal')}</button>}
          {handlers?.onCopy && msg.error && <button type="button" className="t2-retry-btn" onClick={() => handlers.onCopy!(msg.error!)}><Copy size={13} />{t('chat.copyError')}</button>}
        </div>
      )}
    </>
  )
}

type RewindMode = 'code' | 'conversation' | 'both'
type RewindStat = { files: number; skipped: number }
type TFn = ReturnType<typeof useI18n>['t']

/** 该时刻之后可回退的文件数(检查点涉及的路径去重,减去当时没存下快照的)。Web 菜单与原生半屏共用这一份口径。 */
function loadRewindStat(at: number, ctx?: FileCtx): Promise<RewindStat> {
  // at=0(消息没时间戳)时 rewindTo 会直接拒绝 → 这里也必须报 0,别把整会话的检查点算进来点亮按钮。
  if (!ctx?.sessionId || !at) return Promise.resolve({ files: 0, skipped: 0 })
  return api.listCheckpoints(targetForSession(ctx.sessionId), ctx.sessionId)
    .then((cps) => {
      const files = new Set<string>()
      const skipped = new Set<string>()
      for (const c of cps) {
        if (c.at < at) continue
        c.files.forEach((p) => files.add(p))
        c.skipped.forEach((p) => skipped.add(p))
      }
      // 能真回退的 = 全部条目减去「没存下快照」的那些(files 是全集,skipped 是它的子集)。
      skipped.forEach((p) => files.delete(p))
      return { files: files.size, skipped: skipped.size }
    })
    .catch(() => ({ files: 0, skipped: 0 }))
}
/** 回退菜单的唯一一份条目(三档);stat=null = 还在统计。 */
function rewindMenuItems(stat: RewindStat | null, t: TFn, onPick: (mode: RewindMode) => void): SheetMenuItem[] {
  const n = stat?.files ?? 0
  return [
    { id: 'code', label: stat ? t('rewind.codeOnly', { n }) : t('rewind.counting'), icon: <FileCode2 size={14} />, disabled: !n, run: () => onPick('code') },
    { id: 'conversation', label: t('rewind.convOnly'), icon: <MessageSquare size={14} />, run: () => onPick('conversation') },
    { id: 'both', label: t('rewind.both'), icon: <HistoryIcon size={14} />, disabled: !n, run: () => onPick('both') },
  ]
}
const rewindNote = (stat: RewindStat | null, t: TFn): string =>
  [t('rewind.scopeNote'), t('rewind.keepNote'), ...(stat?.skipped ? [t('rewind.skippedNote', { n: stat.skipped })] : [])].join(' ')

/** Android(lcl nativeSheet 可选宿主):先统计再呈现原生半屏。没有宿主 → false,调用方照旧开 Web 菜单;
 *  宿主呈现失败 → onFallback 开 Web 菜单。
 *  `signal` = 发起这次请求的那条消息还在不在场(EditorialMessage 在卸载 / 换会话 / 换消息时 abort):
 *  统计检查点可能很慢,期间用户切走了会话 —— 那就**不再弹**;已经弹出来的半屏随 signal 一起收掉,选了也不执行。
 *  否则「回退对话」会落在用户已经离开的那个会话上(onPick 闭包里绑的是发起时的会话与消息)。
 *  Web 菜单没有这个洞:它是消息自己的子节点,消息一卸载菜单就没了。`load` 仅供单测注入慢统计。 */
export function openNativeRewind(
  at: number, ctx: FileCtx | undefined, t: TFn, onPick: (mode: RewindMode) => void, onFallback: () => void,
  signal: AbortSignal, load: typeof loadRewindStat = loadRewindStat,
): boolean {
  if (!nativeSheetPresenter()) return false
  void load(at, ctx)
    .then((stat) => {
      if (signal.aborted) return true // 统计期间消息已不在场:不弹,也不回落 Web 菜单
      const pick = (mode: RewindMode): void => { if (!signal.aborted) onPick(mode) }
      return runNativeSheetMenu({ title: t('rewind.title'), sections: [{ items: rewindMenuItems(stat, t, pick), footer: rewindNote(stat, t) }] }, { signal })
    })
    .then((handled) => { if (!handled && !signal.aborted) onFallback() })
  return true
}

/**
 * 回退菜单(用户消息 hover):三档 + 覆盖范围说明。文件数=该时刻之后所有检查点涉及的路径去重,
 * 打开时才拉(时间线不常看,没必要跟着每条消息常驻)。
 */
const RewindMenu: React.FC<{ at: number; ctx?: FileCtx; onPick: (mode: RewindMode) => void }> = ({ at, ctx, onPick }) => {
  const { t } = useI18n()
  const [stat, setStat] = useState<RewindStat | null>(null)
  // 靠近底部时向上翻:.t2-stream 有 mask 自成层叠上下文,菜单的 z-index 出不去,会被悬浮输入卡盖住且点不到。
  const [up, setUp] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const edgeFix = useEdgeNudge(true, { boundary: '.t2-chat-view' })
  useEffect(() => {
    let alive = true
    void loadRewindStat(at, ctx).then((next) => { if (alive) setStat(next) })
    return () => { alive = false }
  }, [at, ctx?.sessionId, ctx?.cfg])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const limit = document.querySelector('.composer-anchor')?.getBoundingClientRect().top ?? window.innerHeight
    const r = el.getBoundingClientRect()
    if (r.bottom > limit - 4) setUp(true)
  }, [stat])
  return (
    <div
      ref={(el) => { ref.current = el; edgeFix.ref.current = el }}
      className={`composer-menu rewind-menu left${up ? ' up' : ''}`}
      style={edgeFix.style}
    >
      <div className="menu-section">{t('rewind.title')}</div>
      {rewindMenuItems(stat, t, onPick).map((it) => (
        <button key={it.id} className="menu-item" disabled={it.disabled} onClick={it.run}>
          {it.icon}
          <span className="grow">{it.label}</span>
        </button>
      ))}
      <div className="menu-section rewind-note">
        {t('rewind.scopeNote')} {t('rewind.keepNote')}
        {!!stat?.skipped && <> {t('rewind.skippedNote', { n: stat.skipped })}</>}
      </div>
    </div>
  )
}

/** <approval_update> 结局行下的「在哪批的」(M1B,K3 反方向):托盘模式下卡答完即撤,手机上只剩这一行 —— 按 approval_result.by
 *  (reducer 清洗过、挂在原审批上)补一行说明;本页自己答的不写。只在渲染层,不进给模型看的回灌正文。 */
function ApprovalUpdateBy({ sessionId, callId, status }: { sessionId?: string; callId: string; status: ApprovalOutcome['status'] }) {
  const { t } = useI18n()
  const req = useApp((s) => (sessionId ? approvalForCall(s.messagesBySession[sessionId], callId) : undefined))
  const hostName = useSessionHostName(sessionId) // S4:本会话所在的那台(焦点可能已换走)
  if (!req?.answeredBy) return null
  const where = answeredByText(req.answeredBy, { remotePage: isRemoteApprover(sessionId), answeredHere: wasDecidedHere(req.approvalId), hostName }, t as (k: string, v?: Record<string, unknown>) => string)
  if (!where) return null
  return <div className="t2-apv-update-by" data-answered-by>{t(status === 'rejected' ? 'chat.approval.update.byRejected' : 'chat.approval.update.byApproved', { where })}</div>
}

/** 结局行里的预览:原审批带 previewI18n(账号动作 / 发布网页)→ 与审批卡同一句、按界面语言;否则回灌行里的英文摘要。 */
function ApprovalUpdatePreview({ sessionId, callId, preview }: { sessionId?: string; callId: string; preview: string }) {
  const { t } = useI18n()
  const req = useApp((s) => (sessionId ? approvalForCall(s.messagesBySession[sessionId], callId) : undefined))
  const text = req?.previewI18n ? approvalPreviewText(req, t as (k: string, v?: Record<string, unknown>) => string) : preview
  return <span className="t2-apv-update-preview" title={text}>{text}</span>
}

function InsertNoteButton({ onInsert }: { onInsert: () => void }) {
  const { t } = useI18n()
  return (
    <button
      className="t2-iconbtn"
      data-act="insert-note"
      title={t('chat.action.insertNote')}
      aria-label={t('chat.action.insertNote')}
      onClick={onInsert}
    >
      <FileInput size={14} />
    </button>
  )
}

/** memo:流式时 ChatView 每来一段字就重渲一次,没变的消息在这里挡住 —— 不然长会话里每段字都把整段对话的消息外壳重跑一遍。
 *  只有 props 稳住才挡得住:ChatView 的 handlers 按消息 id 缓存、fileCtx / voice 走 useMemo。 */
/** 资料卡入口:ChatView 按这条消息认出发言人(views/chat2/profileCard.ts),卡贴着 anchor 开。 */
export type ProfileOpener = (msg: UiMessage, anchor: HTMLElement, from: 'avatar' | 'name') => void
/** 头像 / 名字条变成可按的入口(鼠标点、Enter / 空格);没有 onProfile 时什么都不加。 */
function profileHit(onProfile: ProfileOpener | undefined, msg: UiMessage, from: 'avatar' | 'name', open: boolean, label: string): HTMLAttributes<HTMLElement> & Record<string, unknown> {
  if (!onProfile) return {}
  return {
    'data-profile': '', role: 'button', tabIndex: 0, 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-label': label,
    onClick: (e: ReactMouseEvent<HTMLElement>) => { e.stopPropagation(); onProfile(msg, e.currentTarget, from) },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onProfile(msg, e.currentTarget, from) } },
  }
}

export const EditorialMessage = memo(EditorialMessageView)

function EditorialMessageView({ msg, avatarUrl, agentNameFallback, userName, userAvatar, handlers, fileCtx, rootRef, speakState, voice, modelId, showWaitDetails = false, footer, onBringBack, todoInTail = false, pending, onProfile, profileOpen, dm = false, dmCont = false }: { /** Agent 私聊(私聊聊天化方案 A):助手消息画成左侧气泡、过程收成「看过程」一行。 */ dm?: boolean; /** 私聊里紧跟在上一条助手消息后面(中间没有时间行 / 你的话):不重复画头像。 */ dmCont?: boolean; /** 点头像 / 名字条开资料卡(ChatView 给;缺省 = 头像只是画出来)。要稳定引用:这个组件是 memo 的。 */ onProfile?: ProfileOpener; /** 这条的资料卡开着(从头像还是名字条开的):入口保持高亮。 */ profileOpen?: 'avatar' | 'name'; /** 已发出、还没被 Agent 读到(见 PendingSend)。 */ pending?: PendingSend; /** 这条的任务清单画在对话末尾(ChatView 只给最新那份传):这里不再画。 */ todoInTail?: boolean; /** 助手气泡正文末尾的附加行(ChatView 给最后一条助手消息挂 run 统计)。 */ footer?: React.ReactNode; /** 分支里最后一条回答:「带回这里」把它作为引用挂进来源那支的输入框(ChatView 只给这一条传)。 */ onBringBack?: (text: string) => void; msg: UiMessage; avatarUrl?: string; agentNameFallback?: string; userName?: string; userAvatar?: string; handlers?: MessageHandlers; fileCtx?: FileCtx; rootRef?: Ref<HTMLDivElement>; speakState?: 'loading' | 'playing'; voice?: { on: boolean; cfg: TanguDesktopConfig; stored: StoredDesktopConfig | null }; /** 这条消息实际用的模型(仅用于认出订阅直连过期 → 给重登按钮;缺省=不给)。 */ modelId?: string; /** 测试性功能:显示发送上下文 / 等待首帧 / 已等待时间。默认关。 */ showWaitDetails?: boolean }) {
  const forkScope = useContext(ForkScope)
  // 消息里的 agentName 是收到时的显示名:现取,切语言 / 改名后旧消息也跟着变。重载时名册可能晚到,老记录那时认不出 slug,这里按名字再认一次
  const speakerName = useApp((s) => agentName(s.agentDefs.find((a) => (msg.agentId ? a.slug === msg.agentId : !!msg.agentName && agentNames(a).includes(msg.agentName)))))
  // shell 代码块「运行」的回传:结果作为用户消息发回**这条消息所在**的会话(run 活着自动变 steer)。
  // cwd 跟会话走(agent 的工作目录),没有就家目录。对象按会话 memo,别每次渲染新造一个(Markdown 是 React.memo)。
  const runSid = fileCtx?.sessionId
  const creation = useCreationEntry(runSid || '')
  const imageEdit = creation && !pending ? { sessionId: creation.sid, canvas: creation.images } : undefined
  const runCtx = useMemo(() => runSid ? {
    cwd: useApp.getState().configBySession[runSid]?.cwd || useApp.getState().sessions.find((s) => s.id === runSid)?.project_path || undefined,
    onRun: (r: RunResult) => { void useApp.getState().send(runResultText(r), [], undefined, undefined, undefined, runSid) },
  } : undefined, [runSid])
  // 独占一段的 `![[…]]` → 内联图片/音视频(Markdown 缺省关,只给助手消息开;理由见其 EmbedContext)。
  // 移动端不开:Android 没有 amadeus-asset 拦截器(同 ChatWikiLink 的 media 分支);无 readHostFile = 不在桌面壳里。
  const embedExec = fileCtx?.execMode
  // 会话在别的电脑上(桌面作为调用方):代码块的「运行」是这台电脑的终端、内联嵌入读的是这台电脑的盘 —— 都不是那台的,关掉。
  const elsewhere = !!runSid && refForSession(runSid).kind === 'unit'
  const embeds = useMemo(() => (runSid && !elsewhere && UI_MODE !== 'mobile' && window.tangu?.readHostFile ? { execMode: embedExec } : undefined), [runSid, embedExec, elsewhere])
  // 过程分段的证据(看过的图出缩略图、改过的文件点开):会话在别的电脑上时不读(那台的盘,隧道里传整张图不值),退回只有文字
  const procCfg = fileCtx?.cfg, procOpen = fileCtx?.onOpenPreview
  const procEvidence = useMemo(() => (runSid && procCfg && !elsewhere
    ? processEvidence({ cfg: procCfg, sessionId: runSid, execMode: embedExec, cwd: runCtx?.cwd, onOpenPreview: procOpen })
    : undefined), [runSid, procCfg, embedExec, runCtx?.cwd, procOpen, elsewhere])
  // 搜索来源编号:正文里指向这一轮搜索 / 读过的网页的链接补编号(没有搜索 / 读网页的回答是 null)
  const citeIndex = useMemo(() => citeIndexOf(msg), [msg.id, msg.content, msg.toolEvents])
  const cites = useMemo(() => (citeIndex ? { index: citeIndex, ...CITE_HOVER } : null), [citeIndex])
  const { t } = useI18n()
  // 插件结果卡片的认领(订阅渲染器 / 名单:插件晚加载或被停用时这条消息跟着重渲);
  // 组件再按整条回复排一次:同一参数只留最后一张、超过 5 张收进「还有 N 张」(三处画法共用这一个判定)
  const [widgetsOpen, setWidgetsOpen] = useState(false)
  const cardOf = usePlannedCardOf(useToolCardOf(), msg.toolEvents, widgetsOpen)
  const pluginCardNode = (ev: ToolEvent, claim: PlannedCardClaim): ReactNode => claim.hidden
    ? (claim.fold ? <WidgetFoldButton key={`fold-${ev.id}`} n={claim.fold} onExpand={() => setWidgetsOpen(true)} /> : null)
    : <PluginToolCard key={`ptc-${ev.id}`} event={ev} claim={claim} onQuote={handlers?.onQuote} fallback={<ToolGroup evidence={procEvidence} events={[ev]} context={msg.toolEvents} />} />
  // 本地网页卡 / 服务卡(网页卡片第二轮 1):整条消息一起排(多个 HTML 只给入口、挂在最后一次写上)
  const webCwd = useSessionCwd(runSid)
  // 引擎不在这台电脑上 / 沙箱会话不排(卡画不出来就别动工具组和附件);同一路径又 display_file 了 → 那张归附件区画
  const webHere = webCardsHere(runSid, fileCtx?.execMode)
  const fileRefs = useMemo(() => runSid && procCfg ? {
    sessionId: runSid, cfg: procCfg, execMode: embedExec, cwd: webCwd,
    local: webHere && embedExec === 'host' && !!window.tangu?.readHostFile,
    toolEvents: msg.toolEvents, displayFiles: msg.displayFiles,
  } : undefined, [runSid, procCfg, embedExec, webCwd, webHere, msg.toolEvents, msg.displayFiles])
  const webPlan = useMemo(() => {
    if (!webHere) return new Map<string, WebCardSpec>()
    const shown = new Set((msg.displayFiles ?? []).map((f) => f.path).filter(Boolean))
    return new Map([...planWebCards(msg.toolEvents, webCwd)].filter(([, w]) => w.kind !== 'local' || !shown.has(w.path)))
  }, [webHere, msg.toolEvents, msg.displayFiles, webCwd])
  const webOf = useCallback((ev: ToolEvent) => webPlan.get(ev.id), [webPlan])
  // 白板卡:每块被写过的板一张,挂在对它的最后一次成功写之后
  const boardPlan = useMemo(() => planBoardCards(msg.toolEvents), [msg.toolEvents])
  const boardOf = useCallback((ev: ToolEvent) => boardPlan.get(ev.id), [boardPlan])
  // 多维表改动卡:每张被改过的表一张,挂在对它的最后一次成功改动之后
  const tablePlan = useMemo(() => new Map<string, TableCardSpec | TableQuerySpec>([...planTableQueries(msg.toolEvents), ...planTableCards(msg.toolEvents)]), [msg.toolEvents])
  const tableCard = (spec: TableCardSpec | TableQuerySpec) => ('query' in spec ? <TableQueryCard key={`tableq-${spec.key}`} spec={spec} sessionId={runSid} /> : <TableChangeCard key={`table-${spec.key}`} spec={spec} sessionId={runSid} />)
  const tableOf = useCallback((ev: ToolEvent) => tablePlan.get(ev.id), [tablePlan])
  // 日程 / 笔记卡:日程一条消息一张(挂在最后一次成功的日程调用后),笔记每篇一张
  const amadeusPlan = useMemo(() => planAmadeusCards(msg.toolEvents), [msg.toolEvents])
  const amadeusOf = useCallback((ev: ToolEvent) => amadeusPlan.get(ev.id), [amadeusPlan])
  // 待办清单的「进行中」只在这一段还在流式、且会话的 run 还活着时转圈:停止 / 出错 / 断流后的孤儿气泡都不转。
  // steer 切段时 turn_boundary 把清单带进新段,跑着的那份在新段上转;旧段已 done,只留快照。
  const todoLive = useApp((s) => msg.status === 'streaming' && !!msg.todos?.length && (!runSid || !!s.runningBySession[runSid]))
  // 手机(有宿主画 Dock:Android 外壳、手机浏览器里的网页版):这条消息平时少写哪几样(名字 / 时间 / 那排按钮),见 messageQuiet.ts。
  // 写成根上的 data-quiet,剩下的归样式(chat2.css 文末);没有宿主画 Dock 的端恒为 undefined,不带这个属性。
  const quiet = useApp((s) => (runSid && nativeChromeDrawsSpaces() ? quietTokens(s.messagesBySession[runSid], s.configBySession[runSid], msg.id) : undefined))
  const [showWork, setShowWork] = useState(false) // 私聊:这条的过程行展开着(「看过程」)
  // 插件模式点名的宿主排版:分步 / 提示 / 来源卡 / 术语;process=folded 时过程收成一行(同私聊)。内置模式全空。
  const modeRender = useModeRender(runSid)
  const modeTerms = useModeTerms(msg.role === 'assistant' ? runSid : null, modeRender, msg.status === 'streaming' ? 'live' : msg.status)
  const folded = modeRender.process === 'folded'
  const workLine = dm || folded
  const progressLine = (() => {
    if (!folded || dm || msg.status === 'streaming') return
    const ev = msg.toolEvents?.slice().reverse().find(e => e.name === 'study_record' && e.done && !e.isError)
    if (!ev?.result) return
    try {
      const value = JSON.parse(ev.result)
      if (typeof value.topic === 'string' && typeof value.next === 'string')
        return t('study.progressLine', { topic: value.topic.slice(0, 48), next: value.next.slice(0, 10) })
    } catch { /* Keep the ordinary process line for incomplete results. */ }
  })()
  msg = useSpeechReveal(msg)
  // 建议芯片是一次性的:点了就等于用户按了回车,整排随即失效 —— 不然双击会把同一句排两遍。
  const [suggestSent, setSuggestSent] = useState(false)
  const [rewindOpen, setRewindOpen] = useState(false)
  const headline = useLastHeadline(msg.reasoning || '', msg.status === 'streaming' && msg.reasoningSince != null, msg.content.trim().length)
  const [previewQuote, setPreviewQuote] = useState<{ text: string; note?: string } | null>(null)
  const closeBubble = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => {
    closeBubble.current?.()
    closeBubble.current = null
  }, [runSid, msg.id, msg.status, msg.content, pending, !!handlers?.onEdit, !!handlers?.onRewind, !!handlers?.onCopy])
  const showBubbleMenu = (e: React.MouseEvent, content: string, actions: SheetMenuItem[] = [], title?: string): void => {
    if (e.defaultPrevented || !window.getSelection()?.isCollapsed ||
      (e.target as Element).closest('a, input, textarea, [contenteditable="true"], button, [role="button"], img, video, audio, canvas, .wikilink')) return
    const items: SheetMenuItem[] = []
    if (handlers?.onCopy) {
      items.push({ id: 'copy', label: t('chat.action.copy'), icon: <Copy size={14} />, run: () => handlers.onCopy?.(content) })
      if (runSid && !elsewhere && desktopActivityAvailable?.() && typeof activityLink === 'function') {
        items.push({ id: 'copy-reference', label: t('activity.copyRef'), icon: <Link2 size={14} />, run: () => handlers.onCopy?.(activityLink({ session: runSid, message: msg.id })) })
      }
    }
    items.push(...actions)
    if (!items.length) return
    e.preventDefault()
    e.stopPropagation()
    rewindReq.current?.abort()
    closeBubble.current = openMenu({
      x: e.clientX, y: e.clientY, returnFocus: e.currentTarget,
      menu: { title, sections: businessSections(items, ['withdraw', 'steer'], ['copy', 'copy-reference']) },
      onClose: () => { closeBubble.current = null },
    })
  }
  // 原生回退半屏的在途请求(Android):消息卸载、或它所属的会话 / 消息换了 → 作废(见 openNativeRewind)。
  const rewindReq = useRef<AbortController | null>(null)
  useEffect(() => () => { rewindReq.current?.abort(); rewindReq.current = null }, [msg.id, runSid])
  // 发送动效:刚发出的那条从输入框升上来(只在挂载时认一次,见 sendFlight.ts)
  const userWrapRef = useRef<HTMLDivElement | null>(null)
  const setUserWrap = (el: HTMLDivElement | null): void => {
    userWrapRef.current = el
    if (typeof rootRef === 'function') rootRef(el)
    else if (rootRef) (rootRef as React.MutableRefObject<HTMLDivElement | null>).current = el
  }
  // 流式尾巴淡入(streamReveal.ts):只认助手那支的根
  const asstRef = useRef<HTMLDivElement | null>(null)
  const setAsst = useCallback((el: HTMLDivElement | null): void => {
    asstRef.current = el
    if (typeof rootRef === 'function') rootRef(el)
    else if (rootRef) (rootRef as React.MutableRefObject<HTMLDivElement | null>).current = el
  }, [rootRef])
  useStreamReveal(asstRef, msg.role === 'assistant' && msg.status === 'streaming')
  useLayoutEffect(() => {
    if (msg.role === 'user' && userWrapRef.current) playSendFlight(userWrapRef.current, msg.content)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // 点外面/Esc 关回退菜单(同 Composer2 的 [data-cmenu] 约定)。
  useEffect(() => {
    if (!rewindOpen) return
    const onDown = (e: MouseEvent): void => {
      if ((e.target as HTMLElement)?.closest?.('[data-cmenu]')) return
      setRewindOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setRewindOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [rewindOpen])
  if (msg.role === 'system') {
    if (msg.compaction) return <div ref={rootRef}><CompactionNotice message={msg} sessionId={runSid} /></div>
    if (msg.groupVote) {
      const v = msg.groupVote
      return (
        <div ref={rootRef} className="t2-sys"><span className="t2-dim">{t('group.vote.round', { round: v.round })}</span> <b>{t('group.vote.tally', { end: v.endCount, total: v.total })}</b></div>
      )
    }
    if (!msg.content) return null
    return <div ref={rootRef} className="t2-sys">{msg.content}</div>
  }

  if (msg.role === 'user') {
    // 没发出去、或重试前要用户核对的机器行:下面的专用画法不带 footer,原因和操作按钮在这里补上
    if (footer && isMachineUserRow(msg.content)) return (
      <div ref={rootRef}>
        <EditorialMessageView msg={msg} fileCtx={fileCtx} />
        <div className="t2-userwrap t2-userwrap--failed"><div className="t2-user-col">{footer}</div></div>
      </div>
    )
    // 打断标记(引擎中止时落库的 <turn_interrupted> user 行):给模型看的机器行,对人渲染成一条
    // 轻分隔线,不摆成用户气泡(它不是用户「说」的话)。↑ 历史召回处已同规则滤除。
    if (msg.content.startsWith('<turn_interrupted>')) {
      // 带原因的(不是用户按停的,中断任务续跑方案 B):说原因 + 「继续生成」;用户按停留下的老式标记照旧
      const reason = parseInterruptedNotice(msg.content)
      if (reason) return <InterruptedLine msg={msg} reason={reason} sessionId={runSid} handlers={handlers} rootRef={rootRef} />
      return <div ref={rootRef} className="t2-sys t2-interrupted">⏹ {t('msg.interrupted')}</div>
    }
    // 「继续生成」行(<turn_resume>,用户点失败行上的「继续生成」发的):同一种轻分隔线,标出续写从哪接上。
    // 引擎重启后自动接着做插的那一行(第二行 [auto-resume: <原因>])按原因说清是哪种中断、已经接着做了
    if (msg.content.startsWith(TURN_RESUME_OPEN)) {
      const auto = parseAutoResume(msg.content)
      return <div ref={rootRef} className="t2-sys t2-interrupted" data-turn-resume={auto || ''}>↻ {t(auto ? autoResumedLineKey(auto) : 'msg.resumed')}</div>
    }
    // 挂起审批的结局回灌(引擎落库的 <approval_update> user 行):同理不是用户说的话 —— 每张一行结局。
    // 输出不在这里(引擎把真结果放回了原工具卡),这一行只说谁批了什么。
    // 子会话结果送回主会话(引擎落库的 <child_sessions_update> user 行):同理画成一行系统行。
    if (msg.content.startsWith(CHILD_UPDATE_OPEN)) return <div ref={rootRef}><ChildUpdateLine content={msg.content} parentId={runSid} /></div>
    // 别的会话发来的消息(<session_message>:子会话发给主会话 / 兄弟之间):同理不是用户说的话
    if (msg.content.startsWith(SESSION_MESSAGE_OPEN)) return <div ref={rootRef}><SessionMessageLine content={msg.content} /></div>
    // 挂起提问的答案回灌(<inquiry_update>,10-23):agent 没停下来等,答案到了这一行标出「它从这里接着用上了」
    if (msg.content.startsWith(INQUIRY_UPDATE_OPEN)) {
      const rows = parseInquiryUpdate(msg.content)
      return (
        // 12-11 用户选 A(方案页 docs/ToBeImproved/Chat细节美化方案_2026-12-11/answered.html):这是你的回答,画在你说话的位置 ——
        // 右侧气泡只放答案,上方一行小灰字引用问题(悬停看全文);没答的题只留一行灰字。别改回通栏居中的系统行。
        <div ref={rootRef} className="t2-userwrap t2-inquiry-answer" data-inquiry-update={rows.length}>
          <div className="t2-user-col">
            {(() => {
              const answered = rows.filter((r) => r.answered)
              const missed = rows.filter((r) => !r.answered)
              return <>
                {answered.length > 0 && <div className="t2-inquiry-quote" title={answered.map((r) => r.question).join('\n')}>
                  <CornerUpLeft size={11} aria-hidden="true" />
                  <span>{answered.length === 1 ? t('chat.inquiry.answerQuote', { q: answered[0].question }) : t('chat.inquiry.answerQuoteMany', { n: answered.length })}</span>
                </div>}
                {answered.length > 0 && <div className="t2-user t2-inquiry-bubble">
                  {/* 长答案(粘贴的多行)和普通消息一样折叠 */}
                  <UserFold lines={answered.reduce((n, r) => n + r.answer.split('\n').length, 0)}>
                    {answered.length === 1 ? answered[0].answer : answered.map((r) => <div key={r.callId}>{shortQuestion(r.question)} → {r.answer}</div>)}
                  </UserFold>
                </div>}
                {missed.map((r) => <div key={r.callId} className="t2-inquiry-quote is-missed" title={r.question}><span>{t(r.answer === INQUIRY_SKIPPED_ANSWER ? 'chat.inquiry.skippedQuote' : 'chat.inquiry.noAnswerQuote', { q: r.question })}</span></div>)}
              </>
            })()}
          </div>
        </div>
      )
    }
    // 被移到后台的命令结束了(<background_update>,11-20):同理是机器行,每条命令一行;输出不在这行里(模型自己去读)。
    // 复用审批结局那一行的排法:退出码 0 记成 approved 那档的绿勾,其余红叉。
    // 一条都解析不出来(用户自己打了这个标记开头的话)→ 照普通消息画,别画成一行空白
    const bgRows = msg.content.startsWith(BACKGROUND_UPDATE_OPEN) ? parseBackgroundUpdate(msg.content) : []
    if (bgRows.length) {
      const rows = bgRows
      return (
        <div ref={rootRef} className="t2-sys t2-apv-update" data-background-update={rows.length}>
          {rows.map((r) => {
            const ok = r.status === 'finished' && r.exitCode === 0
            return (
              <div key={r.processId} className="t2-apv-update-row" data-status={ok ? 'approved' : 'failed'}>
                {ok ? <CircleCheck size={12} /> : <CircleX size={12} />}
                <span className="t2-apv-update-what">{t(backgroundKey(r), { code: String(r.exitCode ?? '') })}</span>
                <span className="t2-apv-update-preview" title={r.command}>{r.command}</span>
              </div>
            )
          })}
        </div>
      )
    }
    if (msg.content.startsWith(APPROVAL_UPDATE_OPEN)) {
      const rows = parseApprovalUpdate(msg.content)
      return (
        <div ref={rootRef} className="t2-sys t2-apv-update" data-approval-update={rows.length}>
          {rows.map((r) => (
            <Fragment key={r.callId}>
              <div className="t2-apv-update-row" data-status={r.status}>
                {r.status === 'approved' ? <CircleCheck size={12} /> : <CircleX size={12} />}
                <span className="t2-apv-update-what">{t(UPDATE_KEY[r.status], { name: r.name })}</span>
                <ApprovalUpdatePreview sessionId={runSid} callId={r.callId} preview={r.preview} />
              </div>
              <ApprovalUpdateBy sessionId={runSid} callId={r.callId} status={r.status} />
            </Fragment>
          ))}
        </div>
      )
    }
    const name = userName || t('chat.you')
    // 输入框「已选择」芯片发送时拼成正文第一行;气泡里还原成同一套芯片(U-11)。
    // 目录标题用剥掉引用后的正文;复制 / 编辑仍拿原始 msg.content(发的是什么就是什么)。
    // 引用卡同理:紧跟在芯片行后面的那几段引用块还原成卡片(quotes.ts),正文从它们之后开始。
    const lead = splitLeadingRefs(msg.content)
    const quoted = splitLeadingQuotes(lead ? lead.body : msg.content)
    const body = quoted ? quoted.body : lead ? lead.body : msg.content
    const tocTitle = lead || quoted ? (body.trim() || lead?.refs.map((r) => r.name).join(' ') || quoted?.quotes[0] || '') : msg.content
    const atts = msg.attachments || []
    // 只发了附件、没写字:不摆一个空气泡
    const hasBubble = !!(lead || (quoted ? body.trim() : msg.content.trim()))
    const toggleRewind = (): void => {
      // Android:三档改由原生半屏呈现;没有原生宿主时照旧切换 Web 菜单。
      if (!rewindOpen) {
        rewindReq.current?.abort() // 连点:上一次还在统计 / 还开着的请求作废,只留这一次
        const req = new AbortController()
        rewindReq.current = req
        if (openNativeRewind(msg.timestamp, fileCtx, t, (mode) => handlers?.onRewind?.(mode), () => setRewindOpen(true), req.signal)) return
        rewindReq.current = null
      }
      setRewindOpen((v) => !v)
    }
    const onBubbleMenu = (e: React.MouseEvent): void => {
      const actions: SheetMenuItem[] = []
      if (pending) actions.push({ id: 'withdraw', label: t('chat.pending.withdraw'), icon: <Undo2 size={14} />, run: pending.onWithdraw })
      if (pending?.onSteerNow) actions.push({ id: 'steer', label: t('input.steer.now'), icon: <Zap size={14} />, run: pending.onSteerNow })
      if (handlers?.onEdit) actions.push({ id: 'edit', label: t('chat.action.edit'), icon: <Pencil size={14} />, run: handlers.onEdit })
      if (handlers?.onRewind) actions.push({ id: 'rewind', label: t('rewind.title'), icon: <HistoryIcon size={14} />, run: toggleRewind })
      showBubbleMenu(e, msg.content, actions, [...tocTitle.trim()].slice(0, 80).join(''))
    }
    return (
      <div ref={setUserWrap} className={`t2-userwrap${pending ? ' t2-userwrap--pending' : footer ? ' t2-userwrap--failed' : ''}`} id={`tocmsg-${msg.id}`} data-toc-msg-role="user" data-toc-title={tocTitle} data-quiet={quiet}>
        <div className="t2-user-col">
          <div className="t2-username" {...profileHit(onProfile, msg, 'name', profileOpen === 'name', t('pc.openMine'))}>{name}</div>
          {msg.role === 'user' && <BtwRelayTag sessionId={runSid} content={msg.content} timestamp={msg.timestamp} />}
          {previewQuote && <QuotePreview text={previewQuote.text} note={previewQuote.note} onClose={() => setPreviewQuote(null)} />}
          {(atts.length > 0 || quoted) && (
            // 附件磁贴(B2)挪到气泡上方、右对齐:图片一行在前,文件一行在后;不参与长提问折叠。
            // 引用磁贴(10-23)排在最上面一行:点了跳回原文闪两下,找不到原文(老分页 / 别处带来的引用)就看全文。
            <div className="t2-user-atts" onContextMenu={onBubbleMenu}>
              {quoted && (
                <div className="t2-user-atts-row">
                  {quoted.quotes.map((quote, i) => (
                    // 带回应的卡显示回应(两段引用之间的文字);最后一段后面的字分不出回应还是正文,照旧进气泡
                    <QuoteTile key={i} text={quote} note={quoted.notes[i]} title={t('quote.tile.jump')} onOpen={(el) => {
                      const source = runSid ? findQuoteSource(el, quote) : undefined
                      if (source && runSid) useApp.getState().setJumpTarget(runSid, source)
                      else setPreviewQuote({ text: quote, note: quoted.notes[i] })
                    }} />
                  ))}
                </div>
              )}
              {[atts.filter(isImageAtt), atts.filter((a) => !isImageAtt(a))].map((row, r) => row.length > 0 && (
                // 图片超过 3 张叠成一摞(ImageStack.tsx);3 张以内照旧平铺
                r === 0 && stackable(row.length) ? <ImageStack key={r} files={row} edit={imageEdit} /> :
                <div key={r} className="t2-user-atts-row">
                  {row.map((a, i) => <AttachmentTile key={`${a.name}-${i}`} file={a} view edit={imageEdit} />)}
                </div>
              ))}
            </div>
          )}
          {hasBubble && (
          <div className="t2-user" onContextMenu={onBubbleMenu}>
            <UserFold lines={body.split('\n').length}>
            {lead && (
              <div className="t2-user-refs">
                {lead.refs.map((r, i) => (
                  <RefChipView key={`${r.token}-${i}`} chip={r}>
                    {r.wiki ? <ChatWikiLink inner={r.wiki} /> : undefined}
                  </RefChipView>
                ))}
              </div>
            )}
            {lead || quoted ? (body && <UserText text={body} fileRefs={fileRefs} />) : <UserText text={msg.content} fileRefs={fileRefs} />}
            </UserFold>
          </div>
          )}
          {/* 这条消息随发带给模型的卡片勾选(#1097):引擎回执写进了上下文的卡;没回执的照实说没确认 */}
          {msg.uiCarry && <CarryReceipt carry={msg.uiCarry} />}
          {/* 用户消息只有「没发出去」那条(ChatView 的 failedSends)传 footer:换掉复制 / 编辑那一排,放原因 + 丢弃 / 重试 */}
          {pending ? (
            // 小字只说「还没读到」;撤回 / 立即插话桌面悬停才出(盖掉小字),触屏常驻;安卓原生宿主改走长按菜单
            <div className="t2-pending" data-native-menu={nativeSheetPresenter() ? '' : undefined}>
              {pending.hint && (
                <span className="t2-pending-cap" role="status">
                  <Clock size={11} />
                  {t(pending.paused ? 'chat.pending.paused' : pending.local ? 'chat.pending.afterTurn' : 'chat.pending.waiting')}
                  <span className="t2-pending-tip">{t(nativeSheetPresenter() ? 'chat.pending.tipHold' : 'chat.pending.tipRecall')}</span>
                </span>
              )}
              <span className="t2-pending-acts">
                <button type="button" className="t2-pending-btn" onClick={pending.onWithdraw}><Undo2 size={13} />{t('chat.pending.withdraw')}</button>
                {pending.onSteerNow && <button type="button" className="t2-pending-btn" onClick={pending.onSteerNow}><Zap size={13} />{t('input.steer.now')}</button>}
              </span>
            </div>
          ) : footer ?? (
          <div className="t2-actions">
            <MsgTime at={msg.timestamp} />
            {runSid && !elsewhere && desktopActivityAvailable?.() && typeof activityLink === 'function' && handlers?.onCopy &&
              <button className="t2-iconbtn" title={t('activity.copyRef')} data-activity-reference=""
                onClick={() => handlers.onCopy?.(activityLink({ session:runSid, message:msg.id }))}><Link2 size={14}/></button>}
            <button className="t2-iconbtn" title={t('chat.action.copy')} onClick={() => handlers?.onCopy?.(msg.content)}><Copy size={14} /></button>
            <button className="t2-iconbtn" title={t('chat.action.edit')} onClick={() => handlers?.onEdit?.()}><Pencil size={14} /></button>
            {handlers?.onRewind && (
              <span style={{ position: 'relative', display: 'inline-flex' }} data-cmenu>
                <button className="t2-iconbtn" data-act="rewind" title={t('rewind.title')} onClick={toggleRewind}><HistoryIcon size={14} /></button>
                {rewindOpen && (
                  <RewindMenu at={msg.timestamp} ctx={fileCtx} onPick={(mode) => { setRewindOpen(false); handlers.onRewind?.(mode) }} />
                )}
              </span>
            )}
          </div>
          )}
        </div>
        <div className="t2-avatar t2-user-avatar" style={!userAvatar ? { background: 'color-mix(in srgb, var(--text-muted) 22%, transparent)' } : undefined} {...profileHit(onProfile, msg, 'avatar', profileOpen === 'avatar', t('pc.openMine'))}>
          {userAvatar ? <img src={userAvatar} alt="" /> : firstChar(name)}
        </div>
      </div>
    )
  }

  // 自动化建议围栏不属于正文:渲染/复制/朗读都用摘干净的 body,芯片单独摆一排。
  const streaming = msg.status === 'streaming'
  const queued = msg.live?.phase === 'queued'
  const showLive = !!msg.live && (queued || showWaitDetails || msg.live.phase === 'describing')
  const foldedTool = folded && !dm && streaming && !msg.work && !showLive
    ? msg.toolEvents?.slice().reverse().find(ev => !ev.done) : undefined
  // 作品卡的按钮要宿主 IPC:只有桌面端认这种围栏,网页 / 手机端原样留在正文(不吞字)
  // Muse 私聊里它自己开口的那条(origin 只有引擎写得出,10-18 方案 B):待办卡的 `todo:` 头生效、审批围栏收成一行(MuseDm.tsx)。
  const museTodo = msg.origin === 'proactive:todo'
  const museApproval = msg.origin === 'proactive:approval'
  const fenceKinds: FenceKind[] = [...(window.tangu?.productsRegister ? ['suggest', 'task', 'creation'] as FenceKind[] : ['suggest', 'task'] as FenceKind[]), ...(museApproval ? ['approval'] as FenceKind[] : [])]
  const museCard = msg.origin === 'proactive:card' || msg.origin === 'proactive:notice' ? museCardRef(msg.content) : null
  const automationDm = msg.origin === AUTOMATION_DM_ORIGIN ? readAutomationDm(msg.content) : undefined
  const { text: body, items: suggestions, tasks, creations, approvals: museApprovals } = splitSuggestions(museCard ? museCard.text : refusedBody(automationDm?.body ?? msg.content, msg.refused), { streaming, kinds: automationDm ? [] : fenceKinds, todo: museTodo })
  const childIds = childIdsOf(msg.toolEvents) // 不用 hook:上面 system / user 两支提前 return 了
  // hand_off_task 挪出去的会话:过程行下面、正文前面单独一小块(不进下面的「从这里分出」)
  const handoffIds = handoffIdsOf(msg.toolEvents)
  const handoff = runSid && handoffIds.length > 0 ? <HandoffBlock key="handoff" sessionId={runSid} ids={handoffIds} onSuggest={handlers?.onSuggest} /> : null
  // sketch 卡 → 笔记里的交互块(```forsion-sketch 围栏,嵌入层按同一沙箱渲染);与回答的「插入笔记」同一条写口。
  const sketchActions = handlers?.onInsertNote
    ? (it: SketchItem) => <InsertNoteButton onInsert={() => handlers.onInsertNote?.(sketchFence(it.html))} />
    : undefined
  // 计划审阅的询问归计划卡(专属三态按钮),不再另起一张通用问答卡。
  const planInq = pickPlanInquiry(msg)
  const pendingApv = (msg.approvals || []).filter((a) => a.status === 'pending')
  const pendingAsk = (msg.inquiries || []).filter((q) => q !== planInq && q.status === 'pending')
  const awaitingAnswer = pendingAsk.length > 0 || planInq?.status === 'pending'
  const voiceMode = !!voice?.on && (msg.status === 'done' || msg.status === 'stopped')
  // 顺序段里已消费的 Sketch 不许再在底部画一次。旧历史/语音消息走尾部兼容路径。
  // A hot-updated chat can be running on a shell that predates saved HTML widgets.
  const renderSketch = (item: SketchItem) => {
    const props = { actions: sketchActions, stateScope: runSid ? `${runSid}:${msg.id}` : undefined, onAsk: handlers?.onSuggest }
    const key = `sketch-${item.callId}`
    if (typeof ChatSketch !== 'function') return item.html && <SketchCards key={key} items={[item]} {...props} />
    return <ChatSketch key={key} item={item} event={msg.toolEvents?.find((e) => e.id === item.callId)} sessionId={runSid} {...props} />
  }
  const availableSketchIds = new Set((msg.sketches || []).map((item) => item.callId))
  const inlineSketchIds = new Set<string>()
  if (!voiceMode) {
    for (const seg of msg.segments || []) {
      if (seg.t === 'tools') for (const id of seg.ids) if (availableSketchIds.has(id)) inlineSketchIds.add(id)
    }
  }
  const inlineToolIds = new Set(!voiceMode ? (msg.segments || []).flatMap(seg => seg.t === 'tools' ? seg.ids : []) : [])
  const trailingIntelligent = (msg.toolEvents || []).filter(ev => ev.name === 'intelligent_ui' && !failedIntelligentUi(ev) && !inlineToolIds.has(ev.id))
  const trailingSketches = (msg.sketches || []).filter((item) => !inlineSketchIds.has(item.callId))
  const trailingCards = (msg.toolEvents || []).flatMap((ev) => {
    const claim = inlineToolIds.has(ev.id) ? undefined : cardOf(ev)
    return claim ? [{ ev, claim }] : []
  })

  return (
    <>
    {msg.fallback && <FallbackLine fb={msg.fallback} />}
    <div ref={setAsst} className="t2-asst" id={`tocmsg-${msg.id}`} data-streaming={msg.status === 'streaming' ? '' : undefined} data-quiet={quiet}
      data-dm={dm ? '' : undefined} data-dm-cont={dm && dmCont ? '' : undefined} data-dm-work={workLine ? (showWork ? 'open' : 'closed') : undefined}>
      <div className="t2-avatar" style={!avatarUrl && msg.agentColor ? { background: msg.agentColor, color: '#fff' } : undefined} {...profileHit(onProfile, msg, 'avatar', profileOpen === 'avatar', t('pc.openProfile', { name: speakerName || msg.agentName || agentNameFallback || 'Tangu' }))}>{avatarUrl ? <img src={avatarUrl} alt="" /> : firstChar(speakerName || msg.agentName || agentNameFallback || 'Tangu')}</div>
      <div className="t2-asst-col" onContextMenu={e => {
        if ((msg.status !== 'done' && msg.status !== 'stopped') || !(e.target as Element).closest('.t2-content')) return
        const actions: SheetMenuItem[] = []
        if (handlers?.onRegenerate) actions.push({ id: 'regenerate', label: t('chat.action.regenerate'), icon: <RotateCcw size={14} />, run: handlers.onRegenerate })
        if (handlers?.onBranch) actions.push({ id: 'branch', label: t('chat.action.branch'), icon: <GitBranch size={14} />, run: handlers.onBranch })
        if (handlers?.onAside) actions.push({ id: 'aside', label: t('chat.action.aside'), icon: <MessageCircleQuestion size={14} />, run: handlers.onAside })
        showBubbleMenu(e, museCard ? body : replyText(msg, fenceKinds), actions)
      }}>
        <div className="t2-name" style={msg.agentColor ? { color: msg.agentColor } : undefined}>{onProfile
          ? <span className="t2-name-hit" {...profileHit(onProfile, msg, 'name', profileOpen === 'name', t('pc.openProfile', { name: speakerName || msg.agentName || agentNameFallback || 'Tangu' }))}>{speakerName || msg.agentName || agentNameFallback || 'Tangu'}</span>
          : speakerName || msg.agentName || agentNameFallback || 'Tangu'}{msg.fallback && <FallbackModelName fb={msg.fallback} />}{msg.status === 'streaming' && <span className="t2-dot" />}</div>
        {isProactive(msg) && <ProactiveMark at={msg.timestamp} rule={automationDm?.rule} />}
        {msg.systemPrompt && <SystemPromptBlock content={msg.systemPrompt} />}
        {(() => {
          // 思考原文整条消息只有一份:挂在第一条过程行上(前面还没有正文时);否则单独一行过程行放最前(只剩思考那一步)。
          // 这条「打头的过程行」两条渲染分支都放在同一个位置、同一个 key —— 思考中途第一个工具到达、或之后再追加工具,
          // 它都不重挂,用户展开着的思考不会被收起、焦点也不丢。
          // 「思考中」只在它是消息最后一块时亮,后面已经有东西了就不在上头闪。
          const think = (last: boolean) => msg.reasoning ? { reasoning: msg.reasoning, reasoningMs: msg.reasoningMs, thinking: last && msg.reasoningSince != null } : {}
          // 直播与带锚点的历史:按发生顺序渲染文字/工具,并把 Sketch 插在对应工具完成点。
          // 无段(旧历史 / 语音整条朗读)→ 回退老序:所有工具一块 + 全文。
          if (msg.segments?.length && !voiceMode) {
            // 流式正文末尾不画闪烁光标(09-16 用户要求去掉):「在输出」由署名旁的圆点与底部 run 统计行表达。
            // 一道围栏可能被中间的工具块切成两段 —— 状态要续读,否则后半段的建议原文会漏进正文。
            let fenceState: SuggestState | undefined
            // 只有**最后一个文本段**才能把未收口的围栏还回正文:靠前的段后面还有段,围栏可能在那里收口
            // (工具块把一道围栏切成两截),提前还回 = 原文泄漏进正文 + 后半段永远拼不成卡。
            const lastTextIdx = msg.segments.reduce((acc, s2, j) => (s2.t === 'text' ? j : acc), -1)
            const firstIdx = msg.segments.findIndex((s2) => s2.t === 'tools' || !!s2.text.trim())
            const evsOf = (ids: string[]) => ids.map((id) => msg.toolEvents?.find((e) => e.id === id)).filter(Boolean) as ToolEvent[]
            // 日程 / 笔记卡的锚点整条消息只消费一次:同一调用 id 在段里出现多次(旧的子会话流式记录)也只出一张卡
            const amadeusOnce = onceEach(amadeusOf)
            const tableOnce = onceEach(tableOf)
            const first = msg.segments[firstIdx]
            const firstParts = first?.t === 'tools' ? partitionToolSegment(evsOf(first.ids), msg.sketches, streaming, cardOf, webOf, boardOf, amadeusOnce, tableOnce) : []
            const headEvents = firstParts[0]?.t === 'tools' ? firstParts[0].events : undefined
            // 正在写的最后一块是不是工具:是的话,「在做什么 / 在想什么」都写在那一组的过程行上
            const lastSeg = msg.segments.reduce((acc, s2, j) => (s2.t === 'tools' ? s2.ids.length > 0 : !!s2.text.trim()) ? j : acc, -1)
            let tailInGroup = false
            const nodes = msg.segments.map((seg, i) => {
              if (seg.t === 'text') {
                // 安全审核拦下:固定文案在终稿末尾 = 最后一个文本段,摘掉改画灰字(同上面无段那支的 refusedBody)
                const parsed = splitSuggestions(i === lastTextIdx ? refusedBody(seg.text, msg.refused) : seg.text, { streaming: streaming || i !== lastTextIdx, state: fenceState, kinds: fenceKinds })
                fenceState = parsed.state
                const segBody = parsed.text
                if (!segBody.trim()) return null
                // 私聊:空行分开的几段画成几个气泡(dmBubbles 只拆纯文字);流式时最后一个气泡带 streaming-tail。
                const bubbles = dm ? dmBubbles(segBody) : [segBody]
                const md = (body: string, k = 0) => <Markdown proseBase={(i * 64 + k) * 1e6} content={body} anchorPrefix={`toc-${msg.id}`} run={runCtx} fileRefs={fileRefs} allowRun={!elsewhere} embeds={embeds} linkCards cites={cites} codeHead streaming={streaming} prose={modeRender.prose} terms={modeTerms} proseKey={msg.id} />
                return bubbles.length === 1
                  ? <div key={i} className="t2-content" data-streaming-tail={streaming && i === lastTextIdx || undefined}>{md(segBody)}</div>
                  : <Fragment key={i}>{bubbles.map((b, k) => <div key={k} className="t2-content" data-streaming-tail={streaming && i === lastTextIdx && k === bubbles.length - 1 || undefined}>{md(b, k)}</div>)}</Fragment>
              }
              const skip = i === firstIdx && headEvents ? 1 : 0
              const parts = (i === firstIdx ? firstParts : partitionToolSegment(evsOf(seg.ids), msg.sketches, streaming, cardOf, webOf, boardOf, amadeusOnce, tableOnce)).slice(skip)
              // 结果卡排在步骤后面也不算断:认这一段里最后一组步骤
              const lastTools = parts.reduce((acc, p, k) => (p.t === 'tools' ? k : acc), -1)
              const isTail = (k: number) => streaming && i === lastSeg && k === lastTools
              const tailPart = parts[lastTools]
              if (streaming && i === lastSeg && tailPart?.t === 'tools' && tailPart.events.some((ev) => !isSelfWriteReceipt(ev))) tailInGroup = true
              return parts.length ? (
                <Fragment key={i}>
                  {/* key 只认第一步:追加步骤时这一行不重挂,展开着的不会被收起 */}
                  {parts.map((part, k) => part.t === 'tools'
                    ? <ToolGroup evidence={procEvidence} key={`tools-${part.events[0].id}`} events={part.events} tail={isTail(k)} headline={isTail(k) ? headline : undefined} thinking={isTail(k) && msg.reasoningSince != null} running={msg.status === 'streaming'} approvals={msg.approvals} awaitingAnswer={awaitingAnswer} sessionId={runSid} context={msg.toolEvents} />
                    : part.t === 'marketplace'
                      ? !isStoreOffer(part.event) && <StoreOfferCards key={`market-${part.event.id}`} event={part.event} sessionId={runSid} />
                    : part.t === 'pluginSettings'
                      ? <PluginSettingsCard key={`ps-${part.event.id}`} event={part.event} sessionId={runSid} />
                    : part.t === 'sandbox'
                      ? <PluginSandboxCard key={`sandbox-${part.event.id}`} event={part.event} />
                    : part.t === 'web'
                      ? <HostWebCard key={`web-${part.event.id}`} spec={part.spec} sessionId={runSid} onAsk={handlers?.onSuggest} />
                    : part.t === 'board'
                      ? <BoardCard key={`board-${part.event.id}`} spec={part.spec} />
                    : part.t === 'table'
                      ? tableCard(part.spec)
                    : part.t === 'amadeus'
                      ? <AmadeusCard key={`amadeus-${part.spec.ident}`} spec={part.spec} messageId={msg.id} sessionId={runSid} />
                    : part.t === 'git'
                      ? (gitStatusSuperseded(part.events, msg.toolEvents) ? null : <GitToolCard key={`git-${part.events[0].id}`} events={part.events} sessionId={runSid} />)
                    : part.t === 'pluginCard'
                      ? pluginCardNode(part.event, part.claim)
                    : part.t === 'intelligent'
                      ? <RunContext.Provider key={`intelligent-${part.event.id}`} value={{ cwd: runCtx?.cwd, allowRun: false }}><ChatIntelligentUi messageEvents={msg.toolEvents} event={part.event} live={streaming} stateScope={runSid ? `${runSid}:${msg.id}` : undefined} onAsk={handlers?.onSuggest} onCompose={handlers?.onCompose} sessionId={runSid} messageId={msg.id} /></RunContext.Provider>
                    : renderSketch(part.item))}
                </Fragment>
              ) : null
            })
            const noneYet = nodes.every((n) => n == null)
            // 打头那一组后面只跟着它自己的结果卡时,它仍是最后一组步骤
            const headTail = streaming && (noneYet || (!!headEvents && lastSeg === firstIdx && !firstParts.slice(1).some((p) => p.t === 'tools')))
            const head = (!!msg.reasoning || !!headEvents) && <ToolGroup evidence={procEvidence} key="proc-head" events={headEvents || []} running={streaming} approvals={msg.approvals} awaitingAnswer={awaitingAnswer} sessionId={runSid} context={msg.toolEvents} tail={headTail} headline={headTail ? headline : undefined} {...think(headTail)} />
            const thinkTail = streaming && !!msg.reasoning && <ThinkTail reasoning={msg.reasoning} thinking={msg.reasoningSince != null} show={!headTail && !tailInGroup} />
            return <>{head}{handoff}{nodes}{thinkTail}</>
          }
          // 老序:插件卡片挪到尾部(trailingCards),不在这一行里再列一遍
          const head = (!!msg.reasoning || !!msg.toolEvents?.length) && <ToolGroup evidence={procEvidence} key="proc-head" events={(msg.toolEvents || []).filter((ev) => !cardOf(ev) && !pluginSettingsReport(ev))} running={streaming} approvals={msg.approvals} awaitingAnswer={awaitingAnswer} sessionId={runSid} context={msg.toolEvents} tail={streaming && !body} headline={!body ? headline : undefined} {...think(!body)} />
          return (
            <>
              {head}
              {handoff}
              {body && (
                voiceMode
                  ? <VoiceBubble text={body} stored={voice!.stored} anchorPrefix={`toc-${msg.id}`} />
                  : (dm ? dmBubbles(body) : [body]).map((b, k, all) => <div key={k} className="t2-content" data-streaming-tail={streaming && k === all.length - 1 || undefined}><Markdown proseBase={(1e4 + k) * 1e6} content={b} anchorPrefix={`toc-${msg.id}`} run={runCtx} fileRefs={fileRefs} allowRun={!elsewhere} embeds={embeds} linkCards cites={cites} codeHead streaming={streaming} prose={modeRender.prose} terms={modeTerms} proseKey={msg.id} /></div>)
              )}
            </>
          )
        })()}
        {/* 建议只是「可以做成什么」,点了才把这句话当用户消息发出去。
            只在 done 上渲染:中止/出错的回复里那半句建议还没写完,不该给出可发送的按钮。 */}
        {!!suggestions.length && msg.status === 'done' && (
          <div className="t2-suggest">
            {suggestions.map((s, i) => (
              <button
                key={i}
                className="t2-suggest-chip"
                disabled={suggestSent}
                onClick={() => { setSuggestSent(true); handlers?.onSuggest?.(s) }}
              >
                <Zap size={13} /> {s}
              </button>
            ))}
          </div>
        )}
        {!streaming && !elsewhere && currentPlatform() === 'web' && usesClientInbox() && !tanguDelegatedAdmin() &&
          [...new Set(msg.content.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[\w.%+\/-]+\/SKILL\.md\b/g))].slice(0, 8)
            .map(source => <GithubSkillImport key={source} source={source} />)}
        {/* 从这条分出去的:分支 / 顺便问 / start_session 开出的子会话,一块「从这里分出」(ChildSessions.tsx ForkBlock)。 */}
        {runSid && forkScope.inline && <ForkBlock sessionId={runSid} messageId={msg.id} childIds={childIds} onSuggest={handlers?.onSuggest} />}
        {/* 任务卡:顺手发现的、塞进当前对话会撑爆的活。track=true 的卡主按钮是「交给 Muse 追踪」。同样只在 done 上渲染。
            渲染与落点按钮在 TaskCards(与收件箱共用)。 */}
        {!!tasks.length && msg.status === 'done' && (handlers?.onJumpDeck && runSid
          ? museTodo
            ? <MuseTodoTraces tasks={tasks} ownerId={msg.id} sessionId={runSid} createdAt={msg.timestamp || undefined} onJump={handlers.onJumpDeck} />
            : <TaskTraces tasks={tasks} ownerId={msg.id} sessionId={runSid} createdAt={msg.timestamp || undefined} onJump={handlers.onJumpDeck} />
          : museTodo
            ? <MuseTodoCards tasks={tasks} ownerId={msg.id} onTask={handlers?.onTask} sessionId={runSid || undefined} createdAt={msg.timestamp || undefined} />
            : <TaskCards tasks={tasks} ownerId={msg.id} onTask={handlers?.onTask} sessionId={runSid || undefined} createdAt={msg.timestamp || undefined} />)}
        {museApprovals.map((id) => <MuseApprovalLine key={id} id={id} />)}
        {museCard && <MuseCardLine id={museCard.id} sessionId={runSid || undefined} onJump={handlers?.onJumpDeck} />}
        {(msg.origin === 'proactive' || museTodo) && !!runSid && <MuseFeedbackRow messageId={msg.id} sessionId={runSid} />}
        {/* 作品卡:把这条对话里做的东西变成「造物」(点了宿主才建文件夹 / 复制)。同样只在 done 上渲染。 */}
        {!!creations.length && msg.status === 'done' && <CreationCards cards={creations} sessionId={runSid} onJump={handlers?.onJumpDeck} createdAt={msg.timestamp || undefined} />}

        {/* Agent 自己写了东西:记忆 / 进化记录并成一行回执;协作说明是说给用户听的,单独一张请求卡。 */}
        {fileCtx && <SelfUpdateReceipt events={msg.toolEvents} sessionId={fileCtx.sessionId} agentSlug={msg.agentId} />}
        {/* 这一轮改了哪些文件(方案 A):只挂在一轮的最后一条回答上,数据由 ChatView 的 useChangeTrailDriver 拉 */}
        {!!runSid && <ChangeReceipt sessionId={runSid} msgId={msg.id} />}
        {fileCtx && <HumanUpdateCard changes={humanChanges(msg.toolEvents)} cfg={fileCtx.cfg} sessionId={fileCtx.sessionId} agentName={speakerName || msg.agentName || agentNameFallback} onJump={handlers?.onJumpDeck} createdAt={msg.timestamp || undefined} />}

        {msg.planProposal && (

          // 配对 kind='plan' 的询问 → 计划卡自带三态决策(批准/编辑后批准/打回);
          // 没配上(重载后的历史、或 plan 事件缺失)就只渲染正文,询问仍走下面通用卡兜底。
          <PlanCard key={planInq?.inquiryId || 'plan'} plan={msg.planProposal} req={planInq} />
        )}
        {!!msg.todos?.length && !todoInTail && <TodoList todos={msg.todos} live={todoLive} stopped={msg.status === 'stopped' || msg.status === 'error'} folded={!!handlers?.onJumpDeck} />}
        {/* 排队和图片转写不受等待详情开关影响。建议围栏可能让 content 非空但正文仍为空，等待提示按 body 判空。 */}
        {streaming && msg.live && showLive && <LiveWaitLine live={msg.live} />}
        {/* 并行团队:成员在自己的工作会话里干活,这条是它本次激活的占位 —— 一行动态(当前工具 / 等审批),发言到达才有正文;详情在 Team Desk。 */}
        {msg.status === 'streaming' && msg.work && (
          <div className="t2-dim chat-thinking-live" role="status" aria-live="polite" data-team-work={msg.work.waiting ? 'waiting' : 'working'}>
            <span className={msg.work.waiting ? undefined : 'chat-run-shimmer-text'}>
              {msg.work.waiting
                // 成员在等的是提问 / 计划拍板而不是审批时,别写「等待你的审批」(托盘里展开的是个问题,人会找不到审批)
                ? t(!pendingApv.length && awaitingAnswer ? 'chat.team.waitingAnswer' : 'chat.team.waiting')
                : msg.work.activity ? t('chat.team.working', { activity: msg.work.activity }) : t('chat.team.workingIdle')}
            </span>
          </div>
        )}
        {foldedTool && (() => {
          const cur = foldedTool
          const d = describeTool(cur)
          return <div className="t2-dim chat-thinking-live chat-run-shimmer-text" role="status" aria-live="polite" data-mode-current-tool="">{d.note || `${toolVerb(d, cur, t)}${d.target ? ` ${d.target}` : ''}`}</div>
        })()}
        {/* 私聊:过程收着,还没开口时画一个「正在输入」的气泡 —— 不然几分钟里线上什么都不动 */}
        {dm && !body && streaming && !msg.work && !showLive && <div className="t2-dm-typing" role="status" aria-label={t('chat.wait.response')} data-dm-typing=""><i /><i /><i /></div>}
        {!dm && !body && streaming && !msg.work && !showLive && !foldedTool && (folded || (!msg.toolEvents?.length && !msg.reasoning)) && (
          <div className="t2-dim chat-thinking-live chat-run-shimmer-text" role="status" aria-live="polite">
            {t(msg.reasoning && msg.reasoningSince != null ? 'chat.thinking' : 'chat.wait.response')}
          </div>
        )}
        {/* 并行团队:发言以 DONE 收尾 → 正文里的 DONE 已剥掉,这里一枚小标记(成员表态「我这边完了」)。 */}
        {msg.teamDone && msg.status !== 'streaming' && (
          <div className="t2-dim t2-team-done" data-team-done="1">✓ {t('chat.team.done')}</div>
        )}
        {!!msg.displayFiles?.length && fileCtx && (() => {
          // 网页卡片第二轮 1:本机会话里展示一个 .html = 本地网页卡,代替文件名小卡(在 Vite 这类项目里退回小卡)
          const isWeb = (f: NonNullable<UiMessage['displayFiles']>[number]): boolean => webHere && !f.sourceSessionId && isHtmlFile(f.path)
          const files = (list: NonNullable<UiMessage['displayFiles']>) => <InlineFiles files={list} cfg={fileCtx.cfg} sessionId={fileCtx.sessionId} execMode={fileCtx.execMode} onOpenPreview={fileCtx.onOpenPreview} />
          const rest = msg.displayFiles.filter((f) => !isWeb(f))
          return <>
            {!!rest.length && files(rest)}
            {msg.displayFiles.filter(isWeb).map((f) => <LocalWebCard key={f.path} sessionId={fileCtx.sessionId} path={f.path!} onAsk={handlers?.onSuggest} fallback={files([f])} />)}
            <FileNote files={msg.displayFiles} />
          </>
        })()}
        {/* 这条回答要的视频:在拍 / 拍好 / 没拍成;还没点开拍的留一行,指向对话末尾那张卡 */}
        {!!runSid && <VideoTickets messageId={msg.id} sessionId={runSid} onJump={handlers?.onJumpDeck} />}
        {/* Agent 主动推荐的卡排在回答写完之后;用户自己要来的卡留在原处 */}
        {(msg.toolEvents || []).filter(ev => isMarketplaceTool(ev) && (isStoreOffer(ev) ? msg.status !== 'streaming' : !inlineToolIds.has(ev.id))).map(ev => <StoreOfferCards key={`market-${ev.id}`} event={ev} sessionId={runSid} />)}
        {(msg.toolEvents || []).filter(ev => isSandboxCardTool(ev) && !inlineToolIds.has(ev.id)).map(ev => <PluginSandboxCard key={`sandbox-${ev.id}`} event={ev} />)}
        {(() => { const gitEvs = (msg.toolEvents || []).filter(ev => isGitTool(ev) && ev.done && !inlineToolIds.has(ev.id)); return gitEvs.length ? splitGitRuns(gitEvs).map((run) => <GitToolCard key={`git-${run[0].id}`} events={run} sessionId={runSid} />) : null })()}
        {/* 日程 / 笔记卡:没有分段的消息(老历史、语音)不经 partitionToolSegment,在这里补上 */}
        {[...amadeusPlan].filter(([id]) => !inlineToolIds.has(id)).map(([, spec]) => <AmadeusCard key={`amadeus-${spec.ident}`} spec={spec} messageId={msg.id} sessionId={runSid} />)}
        {[...tablePlan].filter(([id]) => !inlineToolIds.has(id)).map(([, spec]) => tableCard(spec))}
        {trailingIntelligent.map(ev => <RunContext.Provider key={ev.id} value={{ cwd: runCtx?.cwd, allowRun: false }}><ChatIntelligentUi messageEvents={msg.toolEvents} event={ev} live={streaming} stateScope={runSid ? `${runSid}:${msg.id}` : undefined} onAsk={handlers?.onSuggest} onCompose={handlers?.onCompose} sessionId={runSid} messageId={msg.id} /></RunContext.Provider>)}
        {trailingSketches.map(renderSketch)}
        {(msg.toolEvents || []).filter(ev => pluginSettingsReport(ev) && !inlineToolIds.has(ev.id)).map(ev => <PluginSettingsCard key={`ps-${ev.id}`} event={ev} sessionId={runSid} />)}
        {runSid && msg.operation ? <OperationCard msg={msg} sessionId={runSid} /> : null}
        {trailingCards.map(({ ev, claim }) => pluginCardNode(ev, claim))}
        {/* 审批卡在托盘里批(ApprovalTray);托盘在输入框上方的视图(预览 / 画布)流里留一行指路,对话末尾有卡片堆的不留(卡就在下面)。已兑现的不留痕 —— 结局看工具卡。
            团队成员的占位气泡已有「等待你的审批」那行,不重复。 */}
        {!msg.work && !handlers?.onJumpDeck && pendingApv.length > 0 && (
          <div className="t2-dim t2-apv-pointer" data-approval-pointer={pendingApv.length}>
            <ShieldQuestion size={12} />
            {pendingApv.length === 1 ? t('chat.approval.pointer', { name: pendingApv[0].name }) : t('chat.approval.pointerN', { n: pendingApv.length })}
          </div>
        )}
        {/* 待答的问题在托盘里答(流里一行指路);答过 / 过期的留在流里当问答记录。 */}
        {!msg.work && !handlers?.onJumpDeck && pendingAsk.length > 0 && (
          <div className="t2-dim t2-apv-pointer" data-inquiry-pointer={pendingAsk.length}>
            <CircleHelp size={12} />
            {pendingAsk.length === 1 ? t('chat.inquiry.pointer') : t('chat.inquiry.pointerN', { n: pendingAsk.length })}
          </div>
        )}
        {/* 有卡片堆的视图里,过期的提问(run 停了没答)只留一行,不再摆一张灰卡 */}
        {msg.inquiries?.filter((q) => q !== planInq && q.status !== 'pending').map((q) => (q.status === 'expired' && handlers?.onJumpDeck
          ? <div key={q.inquiryId} className="t2-dim t2-apv-pointer" data-inquiry-expired={q.inquiryId}><CircleX size={12} /><span>{t('chat.inquiry.expiredLine', { q: q.question })}</span></div>
          : <InquiryCard key={q.inquiryId} req={q} onAnswer={() => {}} />))}
        {msg.status === 'done' && msg.delivery?.v === 1 && Array.isArray(msg.delivery.items) && (
          <div className="t2-dim">
            {msg.delivery.limit && t('delivery.limit', { count: msg.delivery.limit.turns })}
            {msg.delivery.stopReason === 'output_limit' && !msg.truncated && t('delivery.cut')}
            {msg.delivery.stopReason === 'repeated_failure' && t('delivery.repeated')}
            {msg.delivery.stopReason === 'recovery_exhausted' && t('delivery.recovery')}
            {msg.delivery.items.map(item => <div key={item.id}>{item.missingCode === 'capture_unverified'
              ? t('delivery.captureMissing') : item.missingCode === 'file_missing' ? t('delivery.fileMissing') : t('delivery.checkFile')}</div>)}
          </div>
        )}
        {msg.status === 'done' && msg.refused && <div className="t2-dim" data-halt="refused">{t('chat.refused')}</div>}
        {msg.status === 'error' && <RunErrorRow msg={msg} sessionId={runSid} modelId={msg.fallback?.to ?? modelId} handlers={handlers} />}
        <HaltRow msg={msg} sessionId={runSid} handlers={handlers} />
        {msg.status === 'done' && msg.lengthResumed && !msg.truncated && <div className="t2-dim">{t('chat.lengthResumed')}</div>}
        {workLine && msg.status !== 'streaming' && hasProcess(msg) && <DmWorkLine summary={progressLine} spanMs={processSpanMs(msg)} open={showWork} onToggle={() => setShowWork((v) => !v)} />}
        {/* run 统计行放操作条之前:流式 → 完成时它原地不动,悬停出现的操作条长在下面,不会把它顶走。 */}
        {footer}
        {(msg.status === 'done' || msg.status === 'stopped') && (
          <div className="t2-actions">
            {runSid && !elsewhere && desktopActivityAvailable?.() && typeof activityLink === 'function' && handlers?.onCopy &&
              <button className="t2-iconbtn" title={t('activity.copyRef')} data-activity-reference=""
                onClick={() => handlers.onCopy?.(activityLink({ session:runSid, message:msg.id }))}><Link2 size={14}/></button>}
            <button className="t2-iconbtn" title={t('chat.action.copy')} onClick={() => handlers?.onCopy?.(museCard ? body : replyText(msg, fenceKinds))}><Copy size={14} /></button>
            {handlers?.onSpeak && !!body && (
              <button className="t2-iconbtn" title={t(speakState ? 'chat.action.stopSpeak' : 'chat.action.speak')} onClick={() => handlers.onSpeak?.(body)}>
                {speakState === 'loading' ? <Loader2 size={14} className="spin" /> : speakState === 'playing' ? <Square size={14} /> : <Volume2 size={14} />}
              </button>
            )}
            {handlers?.onInsertNote && !!body && <InsertNoteButton onInsert={() => handlers.onInsertNote?.(body)} />}
            <button className="t2-iconbtn" title={t('chat.action.regenerate')} onClick={() => handlers?.onRegenerate?.()}><RotateCcw size={14} /></button>
            {handlers?.onBranch && <button className="t2-iconbtn" title={t('chat.action.branch')} aria-label={t('chat.action.branch')} data-testid="msg-branch" onClick={() => handlers.onBranch?.()}><GitBranch size={14} /></button>}
            {handlers?.onAside && <button className="t2-iconbtn" title={t('chat.action.aside')} aria-label={t('chat.action.aside')} data-testid="msg-aside" onClick={() => handlers.onAside?.()}><MessageCircleQuestion size={14} /></button>}
            {onBringBack && !!body && <button className="t2-iconbtn t2-textbtn" data-testid="msg-bring-back" onClick={() => onBringBack(body)}><CornerUpLeft size={13} /> {t('chat.action.bringBack')}</button>}
            <MsgTime at={msg.timestamp} />
          </div>
        )}
      </div>
    </div>
    </>
  )
}

/** 操作行末尾的时刻;悬停给带年份的完整时间。0 / 缺省(旧历史没存)不画,免得冒出 1970。 */
function MsgTime({ at }: { at: number }) {
  if (!(at > 0)) return null
  return <span className="t2-msgtime" title={formatDateTime(at, { year: 'always' })}>{formatMessageTime(at)}</span>
}

/** 每秒刷新的已等待秒数(since=本次模型调用起点)。 */
function useElapsedSec(since: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [since])
  return Math.max(0, Math.floor((now - since) / 1000))
}

/** 等模型期间的实况行:正在发送上下文 N KB → 等待模型首帧,2 秒起带已等待秒数。
 *  2026-09-06 取证:本机 52% 墙钟在这段静默里,原先只有一行不动的 shimmer,用户报「卡住」。
 *  describing(10-07):主模型没有图像输入,截图在转成文字 —— 文案顺带说明原因,用户据此知道该换能看图的模型。 */
function LiveWaitLine({ live }: { live: LiveWait }) {
  const { t } = useI18n()
  const sec = useElapsedSec(live.since)
  const kb = Math.max(1, Math.round((live.bytes || 0) / 1024))
  const label = live.phase === 'queued' ? t('chat.wait.queued')
    : live.phase === 'describing' ? t('chat.wait.describing', { n: live.images || 1 })
    : live.phase === 'sending' && live.bytes ? t('chat.wait.sending', { kb }) : t('chat.wait.firstToken')
  return (
    <div className="t2-dim chat-thinking-live" role="status" aria-live="polite">
      <span className="chat-run-shimmer-text">{label}</span>
      {sec >= 2 && <span className="chat-wait-elapsed"> · {t('chat.wait.elapsed', { s: sec })}</span>}
    </div>
  )
}
