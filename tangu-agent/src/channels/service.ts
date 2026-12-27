/**
 * 通道无关管线:入站消息 → 绑定校验 → (stop/审批/询问/slash) → Tangu run → 回复交付(分段+语音)。
 * 从 wechatRemote 移植泛化;微信/Telegram/QQ 共用,通道差异全部收在 ChannelDriver(传输层)。
 *
 * 会话语义(2026-07 起):无「默认会话」概念——每次连接(扫码/connect)都新建一个会话;
 * 通道会话统一落在该通道专属工作区(project_path),桌面侧栏按文件夹分组展示。
 * 新会话创建时盖上通道默认 Agent / LLM / 画图 / 语音模型(见 createChannelSession)。
 *
 * slash 命令的解析 / 分发 / 文案在 commands.ts(目录驱动);用户可见文案在 messages.ts(zh/en 成对)。
 *
 * 每个 peer 的运行态(09-25 重做,同日评审二轮再改):
 *   - runsByPeer:该 peer 发起、未结束的**全部** run(在跑 + 排队)。旧版只记一个 runId,run 进行中再发一条
 *     消息就指向了排队的那个,「停止」只停掉排队的、真正在跑的继续跑(r_7 补答 1)。
 *   - 每个 run **一个**事件订阅(trackRun → onRunEvent),审批 / 询问 / 结果全在这里登记与投递。旧版回复等待者
 *     自己订阅、在第一张卡处退订,此后到的第二张卡(并行子代理用父 runId 发 ask_user;/new 后两个会话各跑一个
 *     run)没人接,直接丢了。等待者现在只是一个「回复出口」(ReplySink):挂着时 run 的里程碑经它回给触发它的那条
 *     入站消息,没挂时经驱动主动推送。例外:审批卡一律主动推送(要拿送达结果,见 showPrompt)。
 *   - 卡片(审批 / 询问)每 peer 一条 FIFO:队首 = 正显示在聊天里的那张,「批准 / 拒绝」/ 答复只作用于它;答完 /
 *     作废后再显示下一张。旧版每 peer 一个槽,第二张直接覆盖第一张、第一张永远无人兑现。
 *   - 审批卡**显示出来**后 10 分钟无人应答 → 按拒绝兑现(rejectReason 与「用户拒绝」区分),并在通道里说一声。
 *   - 入站按 peer 串行**分派**(receive),分派完即放手:run 的回复不占住驱动的轮询循环(否则任务跑着的头 3 分钟里
 *     发「停止」要等到任务出第一条回复才被读到)。
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { v4 as uuidv4 } from 'uuid';
import { getDbType, query } from '../core/db.js';
import { isMultiAccount } from '../core/accountScope.js';
import { withKeyLock } from '../core/keyLock.js';
import { PAIRING_SENDER } from '../services/inboxCategory.js';
import { deps } from '../seams/runtime.js';
import { createRun, listEventsFrom } from '../services/runStore.js';
import { isProcessExiting } from '../services/runProgress.js';
import { abortRun, enqueueRun, sessionHasActiveRun } from '../services/agentLoop.js';
import { subscribe, type AgentEvent } from '../services/eventBus.js';
import { approvalLocalOnly, deferredPreview, normalizeApprovalMode, resolveApproval, type ApprovalMode as EngineApprovalMode } from '../services/approvals.js';
import { remoteLocked } from '../services/remoteLock.js';
import { resolveInquiry } from '../services/inquiries.js';
import { patchSessionAgentConfig, readSessionSettings, requestRunThinking, setSessionModelId } from '../services/sessionSettings.js';
import { chatModels, listModelCatalog } from '../services/modelCatalog.js';
import { readAgentsMeta, listAgents, getAgent, agentCapOf, isValidSlug, probeAgentApprovalMode } from '../agents/agentRegistry.js';
import { protectedPersona } from '../contracts/personaMigration.js';
import { isLegacyChannelPin } from '../agents/personaStandIns.js';
import { isStandInSlugShape, resolveRunIdentity } from '../agents/standIn.js';
import { resolveReplySegment, splitMessage, segmentDelayMs } from '../services/replySegment.js';
import { resolveVoiceMessage, synthesizeVoiceWav, VOICE_MESSAGE_PLUGIN_ID } from '../services/voiceMessage.js';
import { setPluginEnabled, setScopeSettings } from '../plugins/settingsStore.js';
import { channelSettings, channelWorkspaceDir, saveChannelSettings } from './config.js';
import { isPairedOwner, newPairingCode, pairingDigits, replaceOwner, type PairingCode } from './pairing.js';
import { isGroupPeer } from './groupPeer.js';
import { ChannelCommandCenter, normalizeChannelText, parseChannelCommand, stopReply, type ChannelCommandRuntime, type ChannelUsage } from './commands.js';
import { CHANNEL_NAME, CHANNEL_REPLY_MAX, channelMsg, clipReply, resolveChannelLocale, type ChannelLocale } from './messages.js';
import { channelApprovalLadder, tightenChannelApprovalForAgent } from './runApproval.js';
import type { ApprovalMode, BuiltinChannelKind, ChannelApprovalAction, ChannelApprovalCard, ChannelApprovalOutcome, ChannelDriver, ChannelInbound, ChannelKind, SendResult } from './types.js';
import {
  cancelBeforeResume, claimReply, dropChannelReplies, dropReply, listOwed, recipientStillBound, recordOwed, releaseReply, resolveOwed, settleReply, stillClaimed,
  type OwedOutcome, type OwedReply,
} from './owedReplies.js';
import { WORKSPACE_KIND } from '../workspace/runs.js';
import { WorkspaceTasks } from '../workspace/tasks.js';
import { sendInboxMessage } from '../tools/builtin/inboxSend.js';
import { UNREADABLE, rawConfigIsPluginMode, storedConfigForAdmission, storedIsPluginMode } from '../services/pluginModes.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const RUN_REPLY_TIMEOUT_MS = 180_000;
const NOTICE_INTERVAL_MS = 10 * 60_000;
const MAX_PEER_NOTICES = 1024;
/** 还有欠账时多久再看一次(启动恢复没处理完 / 通道还没连上 / 上次没发出去),逐次翻倍到上限。 */
const SETTLE_RETRY_MIN_MS = 2_000;
const SETTLE_RETRY_MAX_MS = 60_000;
/** 重启后接回来的 run 只看这几种事件(见 trackRun 的 owed)。 */
const RECOVERED_EVENTS = new Set(['plan', 'plan_approved', 'approval_request', 'approval_result', 'inquiry_request', 'inquiry_result', 'done', 'error']);

/** 通道审批无人应答的超时(之后按拒绝兑现)。hermes 5 分钟;通道消息常被手机通知延后,放宽到 10 分钟。 */
export const CHANNEL_APPROVAL_TIMEOUT_MS = 10 * 60_000;
const APPROVAL_TIMEOUT_MIN = Math.round(CHANNEL_APPROVAL_TIMEOUT_MS / 60_000);
// 给模型看的拒绝原因(英文):与「用户拒绝」区分开,模型才不会把沉默当成用户的意见。
export const APPROVAL_TIMEOUT_REASON = `No one answered this approval request in the chat channel within ${APPROVAL_TIMEOUT_MIN} minutes, so the action was not run.`;
export const APPROVAL_SUPERSEDED_REASON = 'The user sent a new message in the chat channel instead of answering this approval request, so the action was not run.';
// 只有通道**完全停止**(禁用 / 断开 / 凭据清空 / 引擎退出)或该账号被断开才走这条;换凭据只重启传输层,待批的卡片留着(见 hub.restartChannel)。
export const APPROVAL_CHANNEL_STOPPED_REASON = 'The chat channel was stopped or disconnected before anyone answered this approval request, so the action was not run.';
/**
 * 通道完全停止 / 账号断开时还挂着的询问(ask_user / 计划审阅)的兜底答复。所属 run 此时已被中止(releasePending → abandonRun),
 * 正常路径下询问随 abort 信号释放、用不到它;只有不带信号登记的询问才靠它从等待里出来(否则 run 永远卡着,询问不超时)。给模型看,英文。
 * 开头自带「[No answer]」:ask_user 给用户的答复贴「User answered:」标签,只有与 interaction.ts 的 SYSTEM_ANSWERS 逐字相同的
 * 系统代答才原样交回、不贴标签 —— 所以这串必须与 interaction.ts 里那份 INQUIRY_CHANNEL_STOPPED_ANSWER 逐字相同
 * (改一边忘了另一边,模型读到的就是「User answered: 通道停了」;interaction.test.ts 的钉子测试兜着)。
 */
export const INQUIRY_CHANNEL_STOPPED_ANSWER = '[No answer] The chat channel was stopped or disconnected before the user answered this question. This is a system note, not the user\'s reply: do not assume an answer; continue without it or wait for the user to reach out again.';
/** 审批卡(单条整张,或多条里的某一条)没发出去(驱动报失败):用户没看全,不在通道里批。给模型看,英文。 */
export const APPROVAL_DELIVERY_FAILED_REASON = 'All or part of this approval request could not be delivered to the chat channel, so the user could not review it in full there and it was not run. If it is still needed, ask the user to continue in Tangu Desktop, where they can review and approve the full action.';
/** 审批内容长到通道里分条也显示不全:不在通道里批(批准后执行的是完整参数,卡上看不到的尾巴不能替用户放行)。 */
export function approvalTooLongReason(chars: number): string {
  return `This action was too long (${chars} characters) to show in full in the chat channel, so the user could not review it there and it was not run. If it is still needed, split it into shorter steps, or ask the user to continue in Tangu Desktop, where they can review and approve the full action.`;
}

const STOP_RE = /^(stop|停止|取消|中止)$/i;
const APPROVE_RE = /^(批准|同意|确认|可以|好的?|是的?|yes|y|ok|approve|👍)$/i;
const REJECT_RE = /^(拒绝|不同意|不行|否|不|no|n|reject)$/i;
/**
 * 审批卡里的 preview **不截断**(批准后执行的是完整参数,旧版截到 1200 字,长命令末尾的删除 / 外传在卡上根本看不到):
 * 超过单条能放的就分条发,每条带 (i/n);超过条数上限就不在通道里批(按拒绝兑现,让用户去桌面端看全文)。
 * 每条 preview 片段 ≤ PREVIEW_PART_MAX,加上抬头 / 回复提示 / 排队提示 / 序号仍 < CHANNEL_REPLY_MAX。
 */
export const PREVIEW_PART_MAX = 1400;
export const APPROVAL_CARD_MAX_PARTS = 5;
/** 超时通知 / 过长拒绝里只引开头,提醒是哪个操作(不需要全文)。 */
const PREVIEW_HEAD_MAX = 300;
const PLAN_MAX = 1100;
/**
 * 询问卡里问题正文的上限(超出截断并注明去桌面端看全文,同 PLAN_MAX 的口径)。选项与回复提示**从不截**:
 * 回复序号映射的就是它们(旧版整卡 clipReply 到 1800 字,长问题把选项和提示截没了,用户回「2」却映射到没见过的选项)。
 * 整卡放不下一条就按 (i/n) 分条发全。
 */
export const INQUIRY_QUESTION_MAX = PREVIEW_PART_MAX * 3;
/** 审批档从严到宽的名次(启动对齐只收紧、建 run 取更严时比大小用)。 */
const APPROVAL_RANK: Record<ApprovalMode, number> = { readonly: 0, 'auto-edit': 1, 'full-auto': 2 };
/** 通道三档阶梯:custom / 不认识的档一律按 readonly 算(通道设置只提供三档;custom 只可能是遗留 / 手改的绑定值)。 */
const approvalLadder = channelApprovalLadder;

interface ConnectInput { userId: string; accountId: string; peerId?: string | null; label?: string | null; approvalMode?: ApprovalMode }

interface BindingRow {
  id: string;
  user_id: string;
  channel: string;
  account_id: string;
  peer_id: string | null;
  paired_at?: number | string | null;
  owner_last_inbound_at?: number | string | null;
  session_id: string;
  /** 库里是 VARCHAR,没有枚举约束:可能是旧版 / 手改的任意值,读的时候一律过 effectiveApprovalMode。 */
  remote_approval_mode: string | null;
}

interface PeerAddr { key: string; accountId: string; peerId: string }

/** 等用户在通道里回复的一张卡。每 peer 一条 FIFO(见 prompts),队首是正显示着的那张。 */
interface ApprovalPrompt extends PeerAddr {
  kind: 'approval';
  runId: string;
  approvalId: string;
  preview: string;
  localOnly?: boolean;
  approvalRunId?: string;
  /** 无人应答超时:这张卡**显示出来**时才起算(排队期间用户看不到它,不能替他计时)。 */
  timer?: ReturnType<typeof setTimeout>;
  /**
   * 还有条没确认送达(审批卡不论几条一律经主动推送发出,见 showPrompt):这期间「批准」不兑现(回一句「还在发」),
   * 「拒绝」照常兑现;任一条报失败即按「没发全」拒绝(onApprovalUndelivered)。
   * 旧版一发出就开放批准:用户看到第一条就回「批准」,执行的是含未送达尾巴的完整操作;单条卡走出口时连送达结果都没有,
   * 被限流丢了的卡用户没见过,随口一句「好」也会批掉它。
   */
  delivering?: boolean;
  /** 驱动有 sendApproval:这张卡交给驱动显示,由 respond 兑现;文字消息不碰它(见 dispatchInbound 的两处判断)。 */
  card?: ChannelApprovalCard;
  /** 卡已交给驱动(排队没轮到的驱动没见过,结束时不用通知)。 */
  offered?: boolean;
}

interface InquiryPrompt extends PeerAddr {
  kind: 'inquiry';
  runId: string;
  inquiryId: string;
  /** 登记时就渲染好的问题卡(plan 询问要用当时的计划正文)。 */
  text: string;
  /** 回复序号 n → answers[n-1](plan 询问是固定选项串的子集,wire 约定逐字不动)。 */
  answers: string[];
  /** exit_plan_mode 的计划审阅(通道自己答的才由通道代发「开始执行」,见 RunState.planAnsweredHere)。 */
  isPlan: boolean;
}

type Prompt = ApprovalPrompt | InquiryPrompt;

/**
 * run 的回复出口:挂着时 run 的下一个里程碑(卡片 / 结果)经它回给触发它的那条入站消息(首条 resolve,之后主动推送);
 * 没挂时由 output() 经驱动主动推送。每个 run 同一时刻至多一个。
 */
interface ReplySink {
  deliver(text: string): void;
  /** 摘下出口(停 typing、清计时器);还没回过话的,用 fallback 兑现 —— 不留悬挂的 promise。 */
  close(fallback?: string): void;
}

interface RunState {
  runId: string;
  addr: PeerAddr;
  agentSlug?: string;
  off: () => void;
  sink: ReplySink | null;
  /** exit_plan_mode 先发 plan 事件、再发 inquiry_request。 */
  planText: string;
  planAutoStart: boolean;
  /** 计划审阅由通道这边作答:只有这时批准「马上开始」后由通道代发执行消息(桌面答的由桌面自己发,两边都发就跑两遍)。 */
  planAnsweredHere: boolean;
  /** 被通道「停止」:aborted 终态不再单独回一句「任务已停止」(停止的回复已经说了),分段回复也即停。 */
  stopped: boolean;
  /** 已收到 done / error:之后只剩把回复发完,不再处理事件。 */
  ended: boolean;
  /** 重启后接回来的:它欠的那一行(owedReplies)。结局不在这里发,由 settleOwed 重新核对收件人之后发。 */
  owed?: OwedReply;
}

/** 分派结果:直接回一句,或一个要等的 run 回复(不能直接返回 Promise —— async 函数会把它摊平成等待)。 */
type Dispatched = string | { wait: Promise<string> };

/** 一条入站所属的「代」:通道 epoch(releasePending 递增)+ 该账号的断开代数(releasePendingFor 递增)。 */
interface InboundGen { epoch: number; accGen: number }

/**
 * 命令执行途中通道停止 / 账号断开:命令运行时的写操作闸抛这个,命令就地收手(commands.ts 的 run 把它收成「命令失败」,
 * dispatchInbound 见通道已换代把这句回复也吞掉 —— 用户看不到,只进开发日志)。
 */
class ChannelGoneError extends Error {
  constructor() { super('channel stopped or account disconnected while this command was running; command dropped'); }
}

export interface ChannelServiceOpts {
  kind: ChannelKind;
  driver: ChannelDriver;
  /** 未绑定 peer 收到消息时的提示(缺省按语言从 messages.ts 取)。 */
  unboundHint?: string;
  /** 入站文件落盘目录名(微信沿用历史 wechat-inbox)。 */
  inboxDirName: string;
  /** 新会话默认标题。 */
  sessionTitle: string;
  /** 回复文案里的通道名(插件通道传;内置按 messages.CHANNEL_NAME)。 */
  name?: { zh: string; en: string };
  /**
   * 承载本通道引擎的客户端面标识(desktop/2.9.9)。通常由 Desktop spawn 时经
   * TANGU_HOST_CLIENT 注入;显式值仅供其它宿主/测试注入。
   */
  hostClientTag?: string;
  /** 每 peer 一条绑定 + 一个会话(PluginChannelSpec.multiPeer;内置通道不开)。 */
  multiPeer?: boolean;
  /** 见 PluginChannelSpec.selfConnect。 */
  selfConnect?: boolean;
}

// 与 routes/runs.ts 的公开请求闸同形。这里读的是受信宿主 env,但仍收紧形状,
// 避免手动启动 standalone 时把脏值写进 client-stats;云端 brain-api 落 api_usage_logs 前还会再验一次。
const HOST_CLIENT_TAG_RE = /^(desktop|web|mobile|cli|tui)\/[A-Za-z0-9._-]{1,32}$/;
export function normalizeChannelHostClientTag(v: unknown): string | undefined {
  return typeof v === 'string' && HOST_CLIENT_TAG_RE.test(v) ? v : undefined;
}

export function parseJson(v: any): any {
  if (!v) return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
}

/**
 * 绑定上记着的审批档(记录值,随通道设置同步,见 syncApprovalMode)。与引擎同一个归一(H5 fail-closed):
 * 四个 id 原样(含遗留的 custom);**其它任何非空值 → readonly**;空 / 缺席 = 历史缺省 auto-edit(同建表 DEFAULT)。
 * 旧版把三档以外的一律落 auto-edit —— 库里一个拼错的 / 旧客户端写的值就把写文件放成免批。
 */
export function effectiveApprovalMode(binding: Pick<BindingRow, 'remote_approval_mode'>): EngineApprovalMode {
  return normalizeApprovalMode(binding.remote_approval_mode, 'channel binding') ?? 'auto-edit';
}

/**
 * 通道 run **实际**用的审批档:通道设置、绑定、Agent 自己的档(agentModes,设了才算)里**最严**的那档
 * (readonly < auto-edit < full-auto;custom / 不认识的按 readonly)。建 run 时只合前两者(身份还没定);
 * Agent 那层由 agentLoop 激活后按同一个函数收紧(runApproval.tightenChannelApprovalForAgent),/approval /status 报时带上。
 * 设置页收紧档位时先存设置、再异步同步绑定 —— 同步失败或还没轮到时,只看绑定就会按旧的宽档接单。取更严的一档,
 * 收紧即刻生效;放宽要等同步成功(绑定仍是记录值,不在这里改写)。通道 run 不现读会话存值(approvalModeSessionId),
 * 这里算出的就是整个 run 的档。
 */
export function channelRunApprovalMode(settingsMode: unknown, binding: Pick<BindingRow, 'remote_approval_mode'>, agentModes: readonly unknown[] = []): ApprovalMode {
  const s = approvalLadder(normalizeApprovalMode(settingsMode, 'channel settings') ?? 'auto-edit');
  const b = approvalLadder(effectiveApprovalMode(binding));
  return tightenChannelApprovalForAgent(APPROVAL_RANK[s] <= APPROVAL_RANK[b] ? s : b, agentModes);
}

/** 按行切 preview(尽量在换行处断,不拆代理对),每段 ≤ size。只切不删:各段拼回去就是原文。 */
export function splitPreview(text: string, size = PREVIEW_PART_MAX): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size; // 附近没有换行:硬切
    else cut += 1; // 换行留在前一段末尾
    const c = rest.charCodeAt(cut - 1);
    if (c >= 0xd800 && c <= 0xdbff) cut -= 1; // 不把代理对劈成两半
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

/** 驱动钉的 Agent(ChannelInbound.agentSlug):写法不合法当没钉。isValidSlug 只在真钉了才调。 */
const pinnedAgent = (slug: unknown): string | undefined => (typeof slug === 'string' && slug && isValidSlug(slug) ? slug : undefined);

function previewHead(text: string): string {
  return text.length > PREVIEW_HEAD_MAX ? `${text.slice(0, PREVIEW_HEAD_MAX)}…` : text;
}

/** 询问的答复:纯序号且在范围内 → 对应选项原文;否则原样当自由文本。 */
export function inquiryAnswerFor(answers: string[], text: string): string {
  if (/^\d{1,2}$/.test(text)) {
    const n = Number(text);
    if (n >= 1 && n <= answers.length) return answers[n - 1];
  }
  return text;
}

/** P1 · K3:受保护路径的审批只能在电脑上批准(方案 §6.3)。通道没有语言设置 → 双语同一条。 */
/** P1-K2:锁定时通道的回执。通道没有语言设置(引擎无 locale)→ 双语同一条。 */
export const REMOTE_LOCKED_CHANNEL_REPLY = '这台电脑已锁定远程访问，请在电脑上解锁后再试。\nRemote access to this computer is locked. Unlock it on the computer and try again.';
const lockedNow = (): boolean => { try { return remoteLocked(); } catch { return true; } };

const LOCAL_ONLY_EN = 'This can only be approved on the computer running it. Once you approve it there, the result will be sent here.';
function localOnlyPrompt(preview: string): string {
  return `⚠️ 这个操作只能在电脑上批准:\n${preview}\n\n在电脑上批准后,结果会发到这里;回复「拒绝」取消,或「停止」结束任务。\n\n${LOCAL_ONLY_EN} Reply "reject" to cancel or "stop" to end the task.`;
}
const LOCAL_ONLY_REFUSAL = `此操作只能在电脑上批准;在电脑上批准后,结果会发到这里。回复「拒绝」可取消。\n${LOCAL_ONLY_EN} Reply "reject" to cancel.`;

export class ChannelService {
  readonly kind: ChannelKind;
  readonly driver: ChannelDriver;
  private readonly opts: ChannelServiceOpts;
  private readonly hostClientTag?: string;
  private readonly commands = new ChannelCommandCenter();
  private readonly peerNotices = new Map<string, number>();
  /** 正在建的 run(createRun 到 trackRun 之间):补发那边看见库里有这一行也不去接。 */
  private readonly starting = new Set<string>();
  /** 接回来又跑完了的 run:终态事件先于落库,这一小段里别再接一次。 */
  private readonly recoveredEnded = new Set<string>();
  /** 传输层起来过、没被停掉:只有这时才补发。 */
  private settling = false;
  private settleTimer?: ReturnType<typeof setTimeout>;
  private settleDelay = SETTLE_RETRY_MIN_MS;
  private settlePass: Promise<void> | null = null;
  private settleAgain = false;
  /** 本通道跟踪中的 run(trackRun 登记,finishRun 摘掉)。 */
  private readonly runs = new Map<string, RunState>();
  /** peer → 该 peer 发起、尚未结束的 run(在跑 + 排队)。 */
  private readonly runsByPeer = new Map<string, Set<string>>();
  /** peer → 待用户回复的卡片 FIFO(队首正显示着;其余答完 / 作废一张再出一张)。 */
  private readonly prompts = new Map<string, Prompt[]>();
  /**
   * peer → 审批卡作废时刻(超时自动拒绝 / 桌面端代答 / run 在别处结束,且之后没有别的卡)。之后短时间内回
   * 「批准 / 拒绝」要答「已过期」,不能落成一条内容是「批准」的新任务。一次性:有新卡登记即清,无卡时被下一条非命令消息取用。
   */
  private readonly expiredApprovalAt = new Map<string, number>();
  // typing 指示:peer → 周期性重发「正在输入」的定时器(run 期间开启,出回复时关闭)。
  private readonly typingTimers = new Map<string, ReturnType<typeof setInterval>>();
  // 挂着的回复出口的强制结束器:stop()/服务重载时把所有等待中的回复 settle 掉,避免泄漏。
  private readonly pendingSettlers = new Set<() => void>();
  /** peer → 入站串行分派链的队尾(receive)。 */
  private readonly inboundChains = new Map<string, Promise<void>>();
  /** releasePending 递增:排在分派链里、还没轮到的入站随之作废;分派到一半的入站也据此不再起 run(见 dispatchInbound 的 channelGone)。 */
  private epoch = 0;
  /**
   * accountId → 断开代数(releasePendingFor 递增)。epoch 是全通道的,单账号断开不动它;这个账号的入站按**到达时**的代数认:
   * 排在分派链里还没轮到的、正在查绑定 / 跑命令 / 查会话 / 存入站文件 / createRun 的,都靠它知道「账号已断开,整条作废」。
   * 不清:键数以出现过的账号为上限;清掉会让代数回到 0,与分派中途记下的快照可能恰好相等。
   */
  private readonly accountGen = new Map<string, number>();
  /** 别人派来、在主人文件夹里做的活(ChannelInbound.workspace)。 */
  readonly tasks: WorkspaceTasks;

  constructor(opts: ChannelServiceOpts) {
    this.kind = opts.kind;
    this.driver = opts.driver;
    this.opts = opts;
    this.hostClientTag = normalizeChannelHostClientTag(opts.hostClientTag ?? process.env.TANGU_HOST_CLIENT);
    this.tasks = new WorkspaceTasks({
      kind: this.kind, driver: this.driver, locale: () => this.locale(), multiPeer: this.multiPeer,
      createSession: ({ userId, modelId, title, cwd, agentSlug }) => this.createChannelSession(userId, modelId, title, { cwd, agentSlug }, WORKSPACE_KIND),
      startRun: async (r) => {
        const cfg = parseJson(await deps().state.getAgentConfig(r.sessionId)) || {};
        await createRun({
          id: r.runId, sessionId: r.sessionId, userId: r.userId, appId: deps().profile.appId, modelId: r.modelId, assistantMessageId: uuidv4(),
          input: {
            message: r.message, userMessageId: uuidv4(), agentConfig: { ...cfg, execMode: 'host', cwd: r.cwd, agentSlug: r.agentSlug }, workspaceTask: r.workspaceTask, hostRecovery: false,
            ...(this.hostClientTag ? { client: this.hostClientTag } : {}),
            source: { channel: this.kind, accountId: r.accountId, openid: r.peerId, ...(this.multiPeer ? { multiPeer: true } : {}) },
          },
        });
        enqueueRun(r.sessionId, r.runId);
      },
      runLive: async (runId) => {
        const rows = await query<any[]>(`SELECT status FROM agent_runs WHERE id = ? LIMIT 1`, [runId]);
        return rows[0] ? ['queued', 'running', 'interrupted'].includes(String(rows[0].status)) : null;
      },
      notifyOwner: async (userId, agentSlug, m) => (await sendInboxMessage(userId, { ...m.zh, en: m.en, senderId: agentSlug, forward: false })).ok,
    });
  }

  get multiPeer(): boolean { return this.opts.multiPeer === true; }
  get pairingSupported(): boolean { return !this.multiPeer && this.kind !== 'wechat'; }
  #pairing?: PairingCode & { bindingId: string; accountId: string; attempts: number };
  /** The code that last succeeded. A driver may deliver the same message twice, and the repeat must not reach the agent. */
  #spent?: { code: string; peerId: string; until: number };
  private ownerReminder?: { bindingId: string; reply: string; pending: () => boolean };

  hasPendingCard(accountId: string, peerId: string): boolean {
    return !!this.prompts.get(this.peerKey(accountId, peerId))?.length;
  }

  rememberNotice(bindingId: string, reply: string, pending: () => boolean): void {
    this.ownerReminder = { bindingId, reply, pending };
  }
  private refusesGroup(peerId: string): boolean { return !this.multiPeer && isGroupPeer(this.kind, peerId); }

  private peerNotice(peerId: string, locale: ChannelLocale, reason: 'groupRefused' | 'pairingNeeded'): string {
    const now = Date.now();
    if ((this.peerNotices.get(peerId) ?? 0) > now) return '';
    if (this.peerNotices.size >= MAX_PEER_NOTICES) {
      for (const [id, expires] of this.peerNotices) {
        if (expires <= now) this.peerNotices.delete(id);
      }
      // 保留冷却中的联系人和群，防止轮换 ID 绕过十分钟的限制。
      if (this.peerNotices.size >= MAX_PEER_NOTICES) return '';
    }
    this.peerNotices.set(peerId, now + NOTICE_INTERVAL_MS);
    return channelMsg(locale, reason);
  }

  settings() { return channelSettings(this.kind); }
  workspaceDir(): string { return channelWorkspaceDir(this.kind); }
  /** 本通道回复语言(设置手选 → TANGU_LOCALE → 系统 → 平台缺省)。每次现算:改设置即时生效。 */
  locale(): ChannelLocale { return resolveChannelLocale(this.kind, this.settings().locale); }
  private async ensureWorkspaceDir(): Promise<string> {
    const dir = this.workspaceDir();
    await fsp.mkdir(dir, { recursive: true }).catch(() => {});
    return dir;
  }
  /** multiPeer:每 peer 自己的工作目录,入站文件落在这里。只是分开放,不是沙箱:host 工具走 `..` 照样够得着隔壁。
   *  账号一起哈希:不同账号可以有同一个 peerId;peerId 由驱动编码,哈希后才进路径。 */
  private peerWorkspaceDir(accountId: string, peerId: string): string {
    return path.join(this.workspaceDir(), 'peers', createHash('sha256').update(JSON.stringify([accountId, peerId])).digest('hex').slice(0, 16));
  }
  // multiPeer 的 id 由驱动编,可以带冒号:拼接会撞车(a:b + c 与 a + b:c),审批队列和 /stop 就串到别人头上了。
  private peerKey(accountId: string, peerId: string): string { return this.multiPeer ? JSON.stringify([accountId, peerId]) : `${accountId}:${peerId}`; }
  private peerKeyPrefix(accountId: string): string { return this.multiPeer ? `${JSON.stringify([accountId]).slice(0, -1)},` : `${accountId}:`; }

  /**
   * 通道**完全停止**(禁用 / 断开 / 凭据清空;引擎退出走 detachForExit):**中止**本通道发起的全部 run(在跑 + 排队),再结束所有挂起等待 +
   * 定时器 + 订阅,兜底兑现还挂着的卡片。
   * 为什么中止而不是放着:停了之后没人再订阅这些 run —— 结果无处可发,它再问一句 ask_user / 要一次审批也没人接;旧版还替用户
   * 答掉在等的询问,等于让模型带着「没人回答」接着在主机上跑、无人看管(Codex 评审二轮 #5)。
   * 换凭据 / 启用只重启传输层,不调这里(hub.restartChannel):service 实例常驻,run 订阅与卡片留着,答复与结果照样经新驱动走
   * —— 旧版重启也走这里,退订了全部 run,在等 ask_user 的 run 永远等下去、用户重启后的答复被当成新任务、在跑任务的结果也丢了。
   */
  releasePending(): void {
    this.epoch += 1;
    this.#pairing = undefined;
    this.stopSettling();
    this.ledger(dropChannelReplies(this.kind)); // 还没接回来的也作废:停用过的通道重新打开后不翻旧账
    const all = [...this.prompts.values()].flat();
    this.prompts.clear();
    for (const t of this.typingTimers.values()) clearInterval(t);
    this.typingTimers.clear();
    for (const settle of [...this.pendingSettlers]) settle();
    this.pendingSettlers.clear();
    // 先中止、再退订、最后兜底兑现(见 abandonRun / settleDropped)。
    for (const st of this.runs.values()) this.abandonRun(st);
    this.runs.clear();
    this.runsByPeer.clear();
    this.expiredApprovalAt.clear();
    this.inboundChains.clear();
    this.tasks.stopAll();
    this.settleDropped(all);
  }

  /**
   * 引擎退出:只放手。在飞 run 由 drainRunsForExit 按停因收尾(此刻还没收完),排队的留在库里;欠账行不动,下次启动照它接回 / 补发。
   * 不往通道说话:这时说「任务已停止」是假话,任务多半会自动续上。
   */
  detachForExit(): void {
    this.epoch += 1;
    this.#pairing = undefined;
    this.tasks.detach();
    this.stopSettling();
    for (const st of this.runs.values()) { st.ended = true; st.off(); st.sink?.close(); }
    for (const p of [...this.prompts.values()].flat()) if (p.kind === 'approval' && p.timer) clearTimeout(p.timer);
    for (const t of this.typingTimers.values()) clearInterval(t);
    this.typingTimers.clear();
    this.prompts.clear();
    this.pendingSettlers.clear();
    this.runs.clear();
    this.runsByPeer.clear();
    this.expiredApprovalAt.clear();
    this.inboundChains.clear();
  }

  /**
   * 断开**某一个账号**(微信多账号里只移除一个;其余账号照常在跑):只中止 / 释放这个账号名下的 run 与卡片,语义同 releasePending。
   * 旧版单账号断开只作废绑定 + 移除 iLink 账号,它名下在等 ask_user 的 run 永远等、结果推给一个已不存在的账号。
   * epoch 是全通道的,不动;分派链也不清(别的账号的入站照常排)。这个账号的旧入站由 accountGen 递增作废:还排在分派链里的,
   * 轮到时按到达代数整条丢弃(不回「未绑定」,也不在重新接入后被当成新任务);正在分派的,不认领 / 不兑现卡片 / 命令不写 / 不起 run
   * (run 行已落库的入队即中止)。
   */
  releasePendingFor(accountId: string): void {
    if (this.#pairing?.accountId === accountId) this.#pairing = undefined;
    this.accountGen.set(accountId, (this.accountGen.get(accountId) ?? 0) + 1); // 分派中途的该账号入站随之作废
    const dropped: Prompt[] = [];
    for (const [key, q] of [...this.prompts]) {
      if (!q.some((p) => p.accountId === accountId)) continue;
      dropped.push(...q);
      this.prompts.delete(key);
    }
    for (const st of [...this.runs.values()]) {
      if (st.addr.accountId !== accountId) continue;
      this.abandonRun(st); // 先中止再退订(同 releasePending)
      st.sink?.close(); // 摘出口:停 typing、清计时器、摘 pendingSettlers;账号正在移除,不再往它说话
      this.runs.delete(st.runId);
      this.runsByPeer.delete(st.addr.key);
    }
    for (const key of [...this.expiredApprovalAt.keys()]) if (key.startsWith(this.peerKeyPrefix(accountId))) this.expiredApprovalAt.delete(key);
    this.tasks.stopAll(accountId);
    this.settleDropped(dropped);
  }

  /**
   * 通道 / 账号不再管这个 run 了:中止它(在跑的走 AbortController —— 在等的审批 / 询问随 abort 信号同步释放;排队的出队并补终态),
   * 再退订。已收到 done / error 的(只剩把回复发完)不中止。先标 ended:中止途中若同步冒出事件(eventBus 已有 seq 时 emit 是同步的),
   * onRunEvent 一律忽略,不去往一个已停的通道推「任务已停止」/ 显示下一张卡。
   */
  private abandonRun(st: RunState): void {
    const live = !st.ended;
    st.ended = true;
    st.stopped = true;
    if (live) {
      abortRun(st.runId);
      this.ledger(dropReply(st.owed?.run_id ?? st.runId));
    }
    st.off();
  }

  /**
   * 兜底兑现被丢下的卡片:审批按拒绝、询问答「通道已停止 / 断开,没有答复」(原因都写清,给模型看的英文)。
   * 调用前相关 run 已被 abandonRun 中止 + 退订:正常路径下它们在等的 resolver 已随 abort 信号释放,这里 resolve* 回 false、无副作用;
   * 只有不带 abort 信号登记的(或已在桌面端答掉的)才轮到这里 —— 兑现是为了让已中止的 loop 从等待里出来收尾,不是替用户作答让它接着跑。
   * (退订在前:兑现会广播 approval_result / inquiry_result,不能再让订阅者去「显示下一张」/ 重挂出口。
   * 广播的落库在 eventBus 的 per-run 写链里,失败只记日志;引擎退出时这里的写入不会冒成未处理的 rejection。)
   */
  private settleDropped(prompts: Prompt[]): void {
    for (const p of prompts) {
      if (p.kind === 'approval') {
        if (p.timer) clearTimeout(p.timer);
        resolveApproval(p.approvalId, { action: 'reject', rejectReason: APPROVAL_CHANNEL_STOPPED_REASON });
        this.notifySettled(p, 'cancelled');
      } else {
        resolveInquiry(p.inquiryId, INQUIRY_CHANNEL_STOPPED_ANSWER);
      }
    }
  }

  // ── 绑定/会话 ──

  /**
   * 连接账号:登记账号行 + 作废该用户本通道全部旧绑定 + 新建绑定与**全新会话**。
   * 「连接即新会话」——不复用旧会话;历史会话仍留在通道工作区文件夹里可切回(/resume)。
   * 调用方显式带的审批档(微信扫码的 approval_mode)与设置不一致时写回设置并同步到本通道全部绑定 ——
   * 与 hub.applySettings 同一口径(设置是唯一真源,设置值 = 各绑定上的值);只写设置不同步的话,本通道别的绑定
   * 要到下次改设置才对齐。
   */
  async bindAccount(input: ConnectInput): Promise<{ sessionId: string }> {
    // Two windows can press Connect at once. Without the lock both would deactivate the old binding and then both add one.
    return withKeyLock(`channel-connect:${this.kind}`, () => this.connectAccount(input));
  }

  private async connectAccount(input: ConnectInput): Promise<{ sessionId: string }> {
    if (input.peerId && this.refusesGroup(input.peerId)) throw new Error(channelMsg(this.locale(), 'groupRefused'));
    if (this.pairingSupported && input.peerId) throw new Error(channelMsg(this.locale(), 'pairingNeeded'));
    const st = this.settings();
    const approval = input.approvalMode || st.approvalMode;
    const modeChanged = !!input.approvalMode && input.approvalMode !== st.approvalMode;
    if (modeChanged) saveChannelSettings(this.kind, { approvalMode: approval });
    // multiPeer 重复连接幂等:已有绑定都留着(换凭据不能把别的 peer 断开),没有才建一条等第一个 peer 接手。
    const kept = this.multiPeer ? await this.accountBinding(input.userId, input.accountId) : null;
    const sessionId = kept?.session_id ?? await this.createChannelSession(input.userId, undefined, undefined);
    await query(
      `INSERT INTO tangu_wechat_accounts (id, user_id, wx_user_id, channel, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET status = 'active', wx_user_id = ?, channel = ?, updated_at = CURRENT_TIMESTAMP`,
      [input.accountId, input.userId, input.label || null, this.kind, input.label || null, this.kind],
    );
    // 单活跃绑定不变式:每 (用户, 通道) 同一时刻只有一个 is_active 绑定。multiPeer 没有这条不变式。
    if (!this.multiPeer) {
      const old = this.pairingSupported ? await query<BindingRow[]>(
        `SELECT * FROM tangu_wechat_bindings WHERE user_id = ? AND channel = ? AND is_active = TRUE`, [input.userId, this.kind]) : [];
      await query(`UPDATE tangu_wechat_bindings SET is_active = FALSE WHERE user_id = ? AND channel = ?`, [input.userId, this.kind]);
      this.#pairing = this.#spent = undefined;
      // The next owner may be someone else, so the previous contact's tasks and cards end here, as they do on disconnect.
      for (const accountId of new Set(old.map((b) => b.account_id))) this.releasePendingFor(accountId);
      // 旧绑定没了:重启后接回来的 run 不再往旧联系人发卡片(结局由 settleOwed 核对后作废)
      for (const st of [...this.runs.values()]) if (st.owed?.user_id === input.userId) this.detachRecovered(st);
    }
    if (!kept) await query(
      `INSERT INTO tangu_wechat_bindings (id, user_id, channel, account_id, peer_id, session_id, remote_approval_mode, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [uuidv4(), input.userId, this.kind, input.accountId, input.peerId || null, sessionId, approval],
    );
    if (modeChanged) await this.syncApprovalMode(approval);
    return { sessionId };
  }

  /**
   * 把通道设置里的审批档同步到本通道**全部**绑定。旧版只在建绑定时写一次 remote_approval_mode,而通道 run 强制用它
   * —— 设置页收紧了档,已连接的会话照旧按老档跑(r_1 §3.2 缺陷 3,也是安全问题)。
   * 不动 updated_at:findBinding / activeBinding 按它排序,改设置不该改变「哪个绑定最新」。
   *
   * narrowOnly(引擎启动时的对齐用):只把**比设置宽**的绑定收紧到设置档,不放宽。启动时没有任何用户动作,
   * 而设置值可能来自兜底链(微信:TANGU_WECHAT_REMOTE_APPROVAL_MODE → 旧 wechat.remoteApprovalMode → 'auto-edit'),
   * 老客户端按 readonly 建的绑定不能因此被悄悄放宽到 auto-edit / full-auto。放宽只走用户在设置页的显式改动(applySettings)。
   * 改了几个、还有几个比设置严,都打日志。
   */
  async syncApprovalMode(mode: ApprovalMode, opts: { narrowOnly?: boolean } = {}): Promise<void> {
    if (!opts.narrowOnly) {
      await query(`UPDATE tangu_wechat_bindings SET remote_approval_mode = ? WHERE channel = ?`, [mode, this.kind]);
      return;
    }
    const rows = await query<any[]>(`SELECT id, remote_approval_mode FROM tangu_wechat_bindings WHERE channel = ?`, [this.kind]);
    // custom / 不认识的绑定值按 readonly 排名(建 run 时也按 readonly 用,见 channelRunApprovalMode):只会被算作「更严」,不会被改宽。
    const rank = (r: any): number => APPROVAL_RANK[approvalLadder(effectiveApprovalMode(r))];
    const looser = rows.filter((r) => rank(r) > APPROVAL_RANK[mode]);
    const stricter = rows.filter((r) => rank(r) < APPROVAL_RANK[mode]).length;
    for (const r of looser) {
      await query(`UPDATE tangu_wechat_bindings SET remote_approval_mode = ? WHERE id = ?`, [mode, r.id]);
    }
    if (looser.length) {
      const from = [...new Set(looser.map((r) => String(r.remote_approval_mode ?? 'null')))].join('/');
      console.warn(`[${this.kind}-channel] 启动对齐:${looser.length} 个绑定的审批档从 ${from} 收紧到设置档 ${mode}`);
    }
    if (stricter) console.warn(`[${this.kind}-channel] 启动对齐:${stricter} 个绑定比设置档 ${mode} 更严,保持不动(在设置页改一次审批档即全部对齐)`);
  }

  /**
   * 断开:作废绑定 + 账号行。带 accountId(微信单账号断开;两个调用方 routes/channels 与 wechatRemote 都先经这里再移除 iLink 账号)
   * 时顺带释放该账号名下挂着的卡片与 run(releasePendingFor)—— 不带时由调用方走 hub.stopChannel 完全停止。
   */
  async disconnect(userId: string, accountId?: string): Promise<{ ok: boolean }> {
    if (!accountId || this.#pairing?.accountId === accountId) this.#pairing = undefined;
    if (accountId) {
      await query(`UPDATE tangu_wechat_bindings SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND channel = ? AND account_id = ?`, [userId, this.kind, accountId]);
      await query(`UPDATE tangu_wechat_accounts SET status = 'inactive', updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND channel = ? AND id = ?`, [userId, this.kind, accountId]);
      this.releasePendingFor(accountId);
    } else {
      await query(`UPDATE tangu_wechat_bindings SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND channel = ?`, [userId, this.kind]);
      await query(`UPDATE tangu_wechat_accounts SET status = 'inactive', updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND channel = ?`, [userId, this.kind]);
    }
    return { ok: true };
  }

  /** 只作废,不清空联系人:清空的话,下一个来私聊的陌生人就成了主人。没作废成的下次启动再试,入站照样被拦。 */
  async releaseGroupBindings(): Promise<void> {
    if (this.multiPeer || this.kind === 'wechat') return;
    const rows = await query<BindingRow[]>(
      `SELECT * FROM tangu_wechat_bindings WHERE channel = ? AND is_active = TRUE`, [this.kind],
    );
    for (const b of rows) {
      if (!b.peer_id || !isGroupPeer(this.kind, b.peer_id)) continue;
      await this.notifyGroupRelease(b, b.peer_id).catch(() => console.warn(`[${this.kind}-channel] 群聊断开通知写入失败`));
      await query(
        `UPDATE tangu_wechat_bindings SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND channel = ? AND peer_id = ? AND is_active = TRUE`,
        [b.id, this.kind, b.peer_id],
      ).catch(() => console.warn(`[${this.kind}-channel] 群聊绑定作废失败`));
    }
  }

  private async notifyGroupRelease(b: BindingRow, peerId: string): Promise<void> {
    const [session] = await query<{ title: string | null }[]>(
      `SELECT title FROM chat_sessions WHERE id = ? AND user_id = ?`, [b.session_id, b.user_id],
    );
    // 会话名可能是群里的人用 /new 起的,而收件箱按 Markdown 渲染:放进行内代码,链接和图片都不会生效。
    const title = session?.title?.replace(/[\s\p{Cc}`]+/gu, ' ').trim().slice(0, 60);
    const name = this.opts.name ?? CHANNEL_NAME[this.kind as BuiltinChannelKind];
    const zh = name?.zh.trim() || this.opts.sessionTitle;
    const en = name?.en.trim() || this.opts.sessionTitle;
    const suffix = peerId.replace(/^(?:group:|-)/, '').slice(-4);
    const body = `Forsion 的通道现在只接受私聊。之前绑定的是一个群聊，群里每个人都能让 Agent 干活、批准操作，所以这次更新把它断开了。\n\n断开的是：${zh}，群聊编号末尾 ${suffix}${title ? `，对应会话 \`${title}\`` : ''}。会话记录还在。\n\n要重新接上：打开 设置 → 通道 → ${zh}，点「连接」，再用自己的账号私聊机器人，把电脑上显示的 6 位数字发给它。`;
    const bodyEn = `Forsion channels now accept direct messages only. Anyone in the connected group could give the agent tasks and approve actions, so this update disconnected the group.\n\nThe ${en} group ID ends in ${suffix}.${title ? ` The linked session was \`${title}\`.` : ''} Your session history is still available.\n\nTo reconnect, go to Settings → Channels → ${en}, click Connect, then send the 6 digits shown on your computer to the bot in a direct message from your own account.`;
    // 信里有会话信息，只写本地收件箱，不能转发到任何通道。
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, title_en, body_en, sender_kind, sender_id, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'system', 'channels', ?)
       ON CONFLICT (user_id, sender_kind, sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [uuidv4(), b.user_id, `${zh} 里绑定的群聊已断开`, body, `Group chat disconnected from ${en}`, bodyEn, `group-released:${b.id}`],
    );
  }

  /** 设置卡用:当前绑定,以及最近绑的是不是群。 */
  async bindingStatus(userId: string): Promise<{ binding: BindingRow | null; groupReleased: boolean }> {
    if (this.multiPeer || this.kind === 'wechat') return { binding: await this.activeBinding(userId), groupReleased: false };
    // SQLite 的时间戳只精确到秒，同秒内重连又断开时取最后插入的那条。
    const tie = getDbType() === 'sqlite' ? ', rowid DESC' : '';
    const [row] = await query<(BindingRow & { is_active: boolean | number })[]>(
      `SELECT * FROM tangu_wechat_bindings WHERE user_id = ? AND channel = ?
       ORDER BY is_active DESC, updated_at DESC, created_at DESC${tie} LIMIT 1`, [userId, this.kind],
    );
    // 作废没写成、行还活跃的群也按已断开报:它收发都已被拦,而「连接」要在没有绑定时才出现。
    const group = !!row?.peer_id && isGroupPeer(this.kind, row.peer_id);
    return { binding: row?.is_active && !group ? row : null, groupReleased: group };
  }

  /** 当前活跃绑定(含 peer 是否已确认),供状态展示与收件箱转发寻址。 */
  async activeBinding(userId: string): Promise<BindingRow | null> {
    const rows = await query<any[]>(
      `SELECT * FROM tangu_wechat_bindings WHERE user_id = ? AND channel = ? AND is_active = TRUE ORDER BY updated_at DESC LIMIT 1`,
      [userId, this.kind],
    );
    return (rows[0] as BindingRow) || null;
  }

  private async accountBinding(userId: string, accountId: string): Promise<BindingRow | null> {
    const rows = await query<any[]>(
      `SELECT * FROM tangu_wechat_bindings WHERE user_id = ? AND channel = ? AND account_id = ? AND is_active = TRUE ORDER BY updated_at DESC LIMIT 1`,
      [userId, this.kind, accountId],
    );
    return (rows[0] as BindingRow) || null;
  }

  /** Lets the page retire a code that was replaced or used up. The code itself never leaves with the status. */
  pairingExpiry(bindingId?: string): number | null {
    const p = this.#pairing;
    return p && p.bindingId === bindingId && p.expiresAt > Date.now() ? p.expiresAt : null;
  }

  /** Connect supplies its session ID so a delayed response cannot issue a code for a newer connection. */
  async issuePairing(userId: string, connection?: { sessionId: string; inbox: boolean }): Promise<PairingCode | null> {
    if (!this.pairingSupported) return null;
    const epoch = this.epoch;
    const initial = await this.activeBinding(userId);
    if (!initial || epoch !== this.epoch) return null;
    const accountId = initial.account_id;
    const gen = this.inboundGen(accountId);
    return withKeyLock(`channel-binding:${this.kind}:${accountId}`, async () => {
      const b = await this.accountBinding(userId, accountId);
      if (!b || b.id !== initial.id || (b.peer_id && this.refusesGroup(b.peer_id)) || this.isStaleGen(gen, accountId)
        || (connection ? connection.sessionId !== b.session_id
          : !this.driver.status().some(row => row.accountId === accountId && row.running))) return null;
      const pairing = newPairingCode(this.#pairing?.code);
      if (connection?.inbox) await this.notifyPairing(userId, pairing);
      if (this.isStaleGen(gen, accountId)) return null;
      this.#pairing = { ...pairing, bindingId: b.id, accountId, attempts: 0 };
      return pairing;
    });
  }

  private async notifyPairing(userId: string, { code, expiresAt }: PairingCode): Promise<void> {
    const name = this.opts.name ?? CHANNEL_NAME[this.kind as BuiltinChannelKind];
    const zh = name?.zh.trim() || this.opts.sessionTitle;
    const en = name?.en.trim() || this.opts.sessionTitle;
    // Written straight to the local inbox, not through the channel forwarder. PAIRING_SENDER hides it from remote callers and Muse.
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, title_en, body_en, sender_kind, sender_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'system', ?, ?)`,
      [uuidv4(), userId, `${zh} 配对码`,
        `请在 10 分钟内用自己的账号把 ${code} 私聊发给 ${zh} 机器人，只发数字。这个码失效后，在 设置 → 通道 里断开连接，再连接一次。`,
        `${en} pairing code`,
        `Send only ${code} to the ${en} bot in a direct message from your own account within 10 minutes. If the code stops working, disconnect and reconnect in Settings → Channels.`,
        PAIRING_SENDER, new Date(expiresAt).toISOString().slice(0, 19).replace('T', ' ')],
    );
  }

  /** Only called inside the account lock. A string consumes the message before commands, cards or runs. */
  private async ownerInbound(msg: ChannelInbound, gen: InboundGen, L: ChannelLocale): Promise<BindingRow | string | null> {
    const { accountId, peerId } = msg;
    const gone = () => this.isStaleGen(gen, accountId);
    const [b] = await query<BindingRow[]>(
      `SELECT * FROM tangu_wechat_bindings WHERE channel = ? AND account_id = ? AND is_active = TRUE
       ORDER BY updated_at DESC LIMIT 1`, [this.kind, accountId],
    );
    if (gone() || !peerId.trim()) return '';
    if (!b || (b.peer_id && this.refusesGroup(b.peer_id))) return null;
    if (this.#pairing && this.#pairing.expiresAt <= Date.now()) this.#pairing = undefined;
    const digits = pairingDigits(msg);
    if (digits && this.#spent?.code === digits && this.#spent.peerId === peerId && this.#spent.until > Date.now()) return channelMsg(L, 'paired');
    if (!digits || !this.#pairing || this.#pairing.bindingId !== b.id) {
      if (!b.peer_id) return this.peerNotice(peerId, L, 'pairingNeeded');
      if (b.peer_id === peerId) return b;
      return isPairedOwner(this.kind, b, this.multiPeer) ? '' : null;
    }
    const pairing = this.#pairing;
    if (digits !== pairing.code) {
      if (++pairing.attempts >= 10) this.#pairing = undefined;
      return channelMsg(L, 'pairingWrong');
    }

    const replacing = b.peer_id && b.peer_id !== peerId;
    if (replacing) {
      const ws = await this.ensureWorkspaceDir();
      if (gone() || this.#pairing !== pairing || pairing.expiresAt <= Date.now()) return '';
      await replaceOwner(b, peerId, Date.now(), this.sessionDefaults(ws));
    } else {
      const now = Date.now();
      const rows = b.peer_id
        ? await query<any[]>(`UPDATE tangu_wechat_bindings SET paired_at = ?, owner_last_inbound_at = ?
            WHERE id = ? AND peer_id = ? AND is_active = TRUE RETURNING id`, [now, now, b.id, peerId])
        : await query<any[]>(`UPDATE tangu_wechat_bindings SET peer_id = ?, paired_at = ?, owner_last_inbound_at = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND peer_id IS NULL AND is_active = TRUE RETURNING id`, [peerId, now, now, b.id]);
      if (!rows.length) return channelMsg(L, 'pairingRetry');
    }
    if (gone()) return '';
    this.#pairing = undefined;
    this.#spent = { code: digits, peerId, until: pairing.expiresAt };
    if (replacing) {
      this.ownerReminder = undefined;
      this.releasePendingFor(accountId);
      // Only this acknowledgement belongs to the new owner. Queued messages retain the previous generation.
      gen.accGen++;
      await this.stopOwed(b); // tasks from before a restart that this process has not picked up again yet
    }
    return channelMsg(L, 'paired');
  }

  private async findBinding(accountId: string, peerId: string, agentSlug: string | undefined, gone: () => boolean): Promise<BindingRow | null> {
    const exact = await query<any[]>(
      `SELECT * FROM tangu_wechat_bindings
       WHERE channel = ? AND account_id = ? AND peer_id = ? AND is_active = TRUE
       ORDER BY updated_at DESC LIMIT 1`,
      [this.kind, accountId, peerId],
    );
    if (exact[0]) return exact[0] as BindingRow;
    const fallback = await query<any[]>(
      `SELECT * FROM tangu_wechat_bindings
       WHERE channel = ? AND account_id = ? AND is_active = TRUE
       ORDER BY updated_at DESC LIMIT 1`,
      [this.kind, accountId],
    );
    const b = fallback[0] as BindingRow | undefined;
    if (this.multiPeer) {
      const known = b ?? await this.selfConnect(accountId);
      return known ? this.bindPeer(known, peerId, agentSlug, gone) : null;
    }
    if (this.kind === 'wechat' && b && !b.peer_id && !gone()) {
      await query(`UPDATE tangu_wechat_bindings SET peer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [peerId, b.id]);
      b.peer_id = peerId;
      return b;
    }
    // binding 已绑定其它联系人 → 拒绝其他 peer(peer 隔离,避免任意人借同一 binding 执行 host)。
    return null;
  }

  /** 账号有过绑定(哪怕已作废)就是断开过,不替用户连回去。 */
  private async selfConnect(accountId: string): Promise<BindingRow | null> {
    if (!this.opts.selfConnect) return null;
    const seen = await query<any[]>(`SELECT 1 FROM tangu_wechat_bindings WHERE channel = ? AND account_id = ? LIMIT 1`, [this.kind, accountId]);
    if (seen[0]) return null;
    const userId = process.env.TANGU_USER_ID || 'local';
    await this.bindAccount({ userId, accountId });
    return this.accountBinding(userId, accountId);
  }

  /**
   * multiPeer:已连接账号上的新 peer 开自己的绑定 + 会话 + 工作目录。第一个 peer 接手连接时建的那条空绑定,之后各开各的。
   * 账号没连接(查不到活跃绑定)不到这里,照旧回「未绑定」。在 findBinding 的账号锁里跑,同一 peer 并发两条也只开一次。
   * gone:建会话期间账号断开 / 通道停止,就不再写绑定(断开已作废全部绑定,这条写进去就成了复活)。
   */
  private async bindPeer(known: BindingRow, peerId: string, agentSlug: string | undefined, gone: () => boolean): Promise<BindingRow | null> {
    const cwd = this.peerWorkspaceDir(known.account_id, peerId);
    if (!known.peer_id) {
      await fsp.mkdir(cwd, { recursive: true }).catch(() => {});
      await patchSessionAgentConfig(known.session_id, { cwd });
      await query(`UPDATE chat_sessions SET projectless = TRUE WHERE id = ?`, [known.session_id]);
      if (gone()) return null;
      await query(`UPDATE tangu_wechat_bindings SET peer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [peerId, known.id]);
      return { ...known, peer_id: peerId };
    }
    const sessionId = await this.createChannelSession(known.user_id, undefined, undefined, { cwd, agentSlug });
    if (gone()) return null;
    const id = uuidv4();
    await query(
      `INSERT INTO tangu_wechat_bindings (id, user_id, channel, account_id, peer_id, session_id, remote_approval_mode, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, known.user_id, this.kind, known.account_id, peerId, sessionId, known.remote_approval_mode],
    );
    // 断开可能夹在上面的检查和 INSERT 之间:断开那条 UPDATE 作废了 known,没碰到还没落库的这行。
    const anchor = await query<any[]>(`SELECT id FROM tangu_wechat_bindings WHERE id = ? AND is_active = TRUE LIMIT 1`, [known.id]);
    if (!anchor[0]) {
      await query(`UPDATE tangu_wechat_bindings SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
      return null;
    }
    return { ...known, id, peer_id: peerId, session_id: sessionId };
  }

  private sessionDefaults(ws: string, modelId?: string, title?: string, peer?: { cwd: string; agentSlug?: string }) {
    const st = this.settings();
    const cfg: any = {
      execMode: 'host',
      approvalMode: st.approvalMode,
      cwd: peer?.cwd ?? ws,
      agentSlug: pinnedAgent(peer?.agentSlug) || st.agentSlug || readAgentsMeta().defaultSlug,
    };
    if (st.imageModelId) cfg.imageModelId = st.imageModelId;
    return { ws, title: title || this.opts.sessionTitle, modelId: modelId || st.modelId || deps().profile.defaultModelId || '', config: JSON.stringify(cfg) };
  }

  /** 在通道工作区新建会话并盖上通道默认(Agent/LLM/画图模型/审批)。 */
  async createChannelSession(userId: string, modelId?: string, title?: string, peer?: { cwd: string; agentSlug?: string }, kind = 'user'): Promise<string> {
    const ws = await this.ensureWorkspaceDir();
    if (peer) await fsp.mkdir(peer.cwd, { recursive: true }).catch(() => {});
    const profile = deps().profile;
    const defaults = this.sessionDefaults(ws, modelId, title, peer);
    const id = uuidv4();
    await deps().state.autoCreateSession({ id, userId, appId: profile.appId, title: defaults.title, modelId: defaults.modelId });
    // project_path 让桌面侧栏把它归入通道工作区组;cwd 让 host 执行有真实工作目录。
    // peer 会话 projectless:项目记忆按 project_path 算,不关的话 A 记下的项目事实会进 B 的上下文。
    await query(`UPDATE chat_sessions SET project_path = ?${peer ? ', projectless = TRUE' : ''}${kind === 'user' ? '' : ', kind = ?'} WHERE id = ?`, [ws, ...(kind === 'user' ? [] : [kind]), id]);
    await deps().state.setAgentConfig(id, defaults.config);
    return id;
  }

  /** 列出该用户本通道工作区下的会话(标注哪个是正在连接的)。 */
  async listProjectSessions(userId: string): Promise<Array<{ id: string; title: string; updated_at: any; connected: boolean; agentSlug: string | null }>> {
    const rows = await query<any[]>(
      `SELECT id, title, updated_at, agent_config FROM chat_sessions WHERE user_id = ? AND project_path = ? AND kind = 'user' ORDER BY updated_at DESC`,
      [userId, this.workspaceDir()],
    );
    const binding = await this.activeBinding(userId);
    const connected = binding?.session_id ?? null;
    return rows.map((r) => ({ id: r.id, title: r.title || this.opts.sessionTitle, updated_at: r.updated_at, connected: r.id === connected, agentSlug: (parseJson(r.agent_config) || {}).agentSlug || null }));
  }

  /** 设置某会话使用的 Normal Agent(按键合并 agentSlug,与桌面 PATCH 同锁)。 */
  async setSessionAgent(userId: string, sessionId: string, slug: string): Promise<{ ok: boolean }> {
    const rows = await query<any[]>(`SELECT id FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [sessionId, userId]);
    if (!rows[0]) throw new Error('Session not found');
    await patchSessionAgentConfig(sessionId, { agentSlug: slug });
    return { ok: true };
  }

  /**
   * 把「正在连接的 session」切换到 sessionId(校验归属;兜底补齐 host+cwd)。
   * 桌面端直接调(路由,不带 guard):挪此刻本通道的活跃绑定 —— 用户对当前状态的直接操作。
   * 通道命令(/new /resume)带 guard:
   *   stale     —— 中途通道停止 / 账号断开(可能已重新接入)的,不去挪新一代的绑定;
   *   binding —— 分派时认到的那一条绑定。UPDATE 只认这一行(且它此刻仍有效):stale 只能在 UPDATE **发出前**查,
   *              发出后账号断开又重新接入(或另一个账号扫码接入,单活跃绑定不变式作废了这条),按「用户 + 通道 + 活跃」
   *              匹配的 UPDATE 落地时会把新绑定指向旧命令选的会话(Codex 四轮 #4)。重新接入一律 INSERT 新 id 的行、
   *              断开只把行置为无效、没有任何路径把旧行改回有效 —— 绑定 id 本身就是持久化的代数,不必另加版本列,
   *              也不必和断开 / 接入串行:这条 UPDATE 无论何时落地,都只可能碰到旧行。
   *   一行没改到 = 这条绑定已被作废,按此刻的表分三种回(后两句会发到用户那边,不能是英文内部错误):
   *   ① 通道已换代(停止 / 本账号断开过)—— 抛 ChannelGoneError,回复由 dispatchInbound 吞掉;
   *   ② 没换代,但**同一账号**又接入了一次(Telegram / QQ 连接路由恒用同一 accountId 且不先断开;微信同号重扫 = addAccount
   *      再 bindAccount),新绑定还没认主或认的就是这个 peer —— 这个聊天其实仍连着,回「未绑定」是假话(Codex 四轮 #4 复核):
   *      如实说本次命令没生效,重发即落到新绑定上;
   *   ③ 其余(被另一个账号的接入顶掉,或新绑定已被别的 peer 认领)—— 对这个 peer 而言确实未绑定,回「未绑定」原文。
   */
  async setConnectedSession(
    userId: string,
    sessionId: string,
    guard?: { stale?: () => boolean; binding?: { id: string; account_id: string; peer_id: string | null } },
  ): Promise<{ ok: boolean }> {
    // 没带 binding 的 UPDATE 按「用户 + 通道」改:multiPeer 下会把所有 peer 指到同一个会话。
    if (this.multiPeer && !guard?.binding) throw new Error('This channel keeps one session per contact, so its connected session cannot be switched.');
    const stale = guard?.stale;
    const rows = await query<any[]>(`SELECT agent_config, project_path FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [sessionId, userId]);
    const s = rows[0];
    if (!s) throw new Error('Session not found');
    if (s.project_path !== this.workspaceDir()) throw new Error("Only sessions in this channel's workspace can be connected");
    // 插件模式的会话只收本机输入框的一句,通道不能绑它(绑了通道消息也进不去,还会落进历史)
    if (rawConfigIsPluginMode(s.agent_config)) throw new Error('Chats in a mode added by a plugin cannot be connected to a channel');
    const cfg = parseJson(s.agent_config) || {};
    if (cfg.execMode !== 'host' || !cfg.cwd) {
      if (stale?.()) throw new ChannelGoneError();
      await patchSessionAgentConfig(sessionId, { execMode: 'host', approvalMode: cfg.approvalMode || this.settings().approvalMode, cwd: cfg.cwd || s.project_path || this.workspaceDir() });
    }
    if (stale?.()) throw new ChannelGoneError();
    const b = guard?.binding;
    if (!b) {
      await query(`UPDATE tangu_wechat_bindings SET session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND channel = ? AND is_active = TRUE`, [sessionId, userId, this.kind]);
      return { ok: true };
    }
    // RETURNING 在 SQLite(≥3.35)与 Postgres 都可用(pendingApprovals 的抢占同一写法);读回空 = 没改到
    const hit = await query<any[]>(
      `UPDATE tangu_wechat_bindings SET session_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND channel = ? AND is_active = TRUE RETURNING id`,
      [sessionId, b.id, userId, this.kind],
    );
    if (!hit?.length) {
      if (stale?.()) throw new ChannelGoneError(); // ①
      const L = this.locale();
      // ② 只读不写:同账号的新绑定照旧连着接入时建的会话,旧命令不去挪它(接入是更晚的那次操作)
      const now = await query<any[]>(
        `SELECT * FROM tangu_wechat_bindings WHERE user_id = ? AND channel = ? AND account_id = ? AND is_active = TRUE`,
        [userId, this.kind, b.account_id],
      );
      // TODO(messages.ts):换成专用的「连接已重置,本次命令未生效,请重发」键;expired(「该请求已过期,或已在别处处理」)是
      // 暂用的真话 —— 命令确实因为别处的重新接入而失效
      if (now.some((r) => !r.peer_id || r.peer_id === b.peer_id)) throw new Error(channelMsg(L, 'expired'));
      throw new Error(this.opts.unboundHint ?? channelMsg(L, 'unbound', { channel: (this.opts.name ?? CHANNEL_NAME[this.kind as BuiltinChannelKind])[L] })); // ③
    }
    return { ok: true };
  }

  /**
   * 把一份媒体(图片/文件)发送到某会话当前连接的通道 peer。
   * 供 builtin 工具(channel_send_file / channel_send_image)与插件 SDK 调用 —— 错误串是给模型看的,英文。
   */
  async sendMediaForSession(userId: string, sessionId: string, buffer: Buffer, opts: { kind: 'image' | 'file'; fileName: string }, signal?: AbortSignal): Promise<SendResult> {
    const rows = await query<any[]>(
      `SELECT account_id, peer_id FROM tangu_wechat_bindings
       WHERE session_id = ? AND user_id = ? AND channel = ? AND is_active = TRUE
       ORDER BY updated_at DESC LIMIT 1`,
      [sessionId, userId, this.kind],
    );
    const b = rows[0];
    if (!b) return { ok: false, error: 'This session is not connected to a channel (no active binding). The user must connect the channel in Tangu Desktop settings and make this the connected session.' };
    if (!b.peer_id && this.pairingSupported) return { ok: false, error: 'Ask the user to direct-message the pairing code from Settings → Channels to the bot first.' };
    if (!b.peer_id) return { ok: false, error: 'The channel has no contact yet. Ask the user to send a message in the chat first, then retry.' };
    if (this.refusesGroup(b.peer_id)) return { ok: false, error: 'This channel cannot send media to a group chat.' };
    if (!this.driver.sendMedia) return { ok: false, error: 'This channel does not support sending media.' };
    return this.driver.sendMedia(b.account_id, b.peer_id, buffer, opts, signal);
  }

  /** 给该用户当前活跃绑定的 peer 发一条文本(收件箱转发等主动推送用)。 */
  async sendToOwner(userId: string, text: string): Promise<SendResult> {
    // 最新的绑定只是最后说话的 peer,不是主人:用户的收件箱不能发给它。
    if (this.multiPeer) return { ok: false, error: 'a multi-peer channel has no owner peer' };
    const b = await this.activeBinding(userId);
    if (!b) return { ok: false, error: 'no active binding' };
    if (!b.peer_id) return { ok: false, error: 'peer not established yet' };
    if (this.refusesGroup(b.peer_id)) return { ok: false, error: 'a group chat cannot own this channel' };
    return this.driver.send(b.account_id, b.peer_id, text);
  }

  // ── 入站管线 ──

  /**
   * 驱动入口(hub 接的是这个):立即返回 '',不占住驱动的轮询循环。
   * 同一 peer 的入站按到达顺序串行**分派**(校验绑定 / 停止 / 兑现卡片 / 命令 / 建 run 入队),分派完就放手 ——
   * run 的回复不在串行链上等,经 driver.send 推回。所以「停止」在任务跑着时也是即刻读到的,且一定排在它要停的那条
   * 任务的建 run 之后(不会先跑空、再让任务起来)。命令回复同样经 send 发出(驱动的发送本身按 peer / 账号串行,顺序不乱)。
   * 代价:驱动在分派之前就推进了游标(Telegram offset),分派中途崩溃这条不会重投 —— 此时 run 往往已落库,重投只会重复执行。
   */
  receive(msg: ChannelInbound, receivedAt: number | null = Date.now()): Promise<string> {
    const key = this.peerKey(msg.accountId, msg.peerId);
    // 到达时的代数(通道 epoch + 该账号断开代数),不是轮到分派时的:前面同一 peer 的慢分派(/compact、列模型、大文件)
    // 挡着时断开账号,releasePendingFor 不清分派链,排在后面的旧「批准」轮到时若现取快照,就成了新一代的入站 ——
    // 没重新接入则往已移除的账号回「未绑定」,已重新接入则当成一条新 host 任务「批准」起 run(Codex 三轮 b 复核 #1)。
    const gen = this.inboundGen(msg.accountId);
    const step = (this.inboundChains.get(key) ?? Promise.resolve()).then(async () => {
      if (this.isStaleGen(gen, msg.accountId)) return; // 排队期间通道停止 / 该账号断开:旧入站整条作废、不回话
      const r = await this.dispatchInbound(msg, gen, receivedAt);
      if (this.isStaleGen(gen, msg.accountId)) return;
      if (typeof r === 'string') {
        if (r) this.push(msg.accountId, msg.peerId, r);
      } else {
        void r.wait.then((t) => { if (t && !this.isStaleGen(gen, msg.accountId)) this.push(msg.accountId, msg.peerId, t); });
      }
    }).catch((e: any) => console.warn(`[${this.kind}-channel] 处理入站消息失败:`, e?.message || e));
    this.inboundChains.set(key, step);
    void step.then(() => { if (this.inboundChains.get(key) === step) this.inboundChains.delete(key); });
    return Promise.resolve('');
  }

  /** 处理一条入站并等到它的首条回复(测试与需要同步拿回复的调用方用;驱动走 receive)。 */
  async handleInbound(msg: ChannelInbound): Promise<string> {
    const r = await this.dispatchInbound(msg);
    return typeof r === 'string' ? r : r.wait;
  }

  /** 主动推一条文本给 peer(失败只记日志)。 */
  private push(accountId: string, peerId: string, text: string): void {
    void this.send(accountId, peerId, text);
  }

  /** 同 push,但回报是否送达(驱动报 ok:false 或抛错 = 没送达;已记日志)。发送在调用时同步发起,多条按调用顺序。 */
  private send(accountId: string, peerId: string, text: string): Promise<boolean> {
    return this.driver.send(accountId, peerId, text)
      .then((r) => {
        if (!r?.ok) console.warn(`[${this.kind}-channel] 推送失败:`, r?.error);
        return !!r?.ok;
      })
      .catch((e: any) => {
        console.warn(`[${this.kind}-channel] 推送失败:`, e?.message || e);
        return false;
      });
  }

  /** 一条入站到达时的停止代数(见 receive)。 */
  private inboundGen(accountId: string): InboundGen {
    return { epoch: this.epoch, accGen: this.accountGen.get(accountId) ?? 0 };
  }
  /** 该代数之后通道完全停止过(releasePending)或这个账号断开过(releasePendingFor)。两个代数都只增不减:一旦过期永远过期。 */
  private isStaleGen(gen: InboundGen, accountId: string): boolean {
    return gen.epoch !== this.epoch || gen.accGen !== (this.accountGen.get(accountId) ?? 0);
  }

  /** gen = 这条入站**到达**时的代数(receive 传入;handleInbound 直接调用时取调用这一刻)。 */
  private async dispatchInbound(msg: ChannelInbound, gen: InboundGen = this.inboundGen(msg.accountId), receivedAt: number | null = Date.now()): Promise<Dispatched> {
    const text = normalizeChannelText(msg.text);
    const attachments = msg.attachments ?? [];
    const key = this.peerKey(msg.accountId, msg.peerId);
    const addr: PeerAddr = { key, accountId: msg.accountId, peerId: msg.peerId };
    const L = this.locale();
    // 这里有好几个 await(绑定 / 会话 / 命令 / 存入站文件 / createRun),期间通道完全停止(releasePending)或这个账号被断开
    // (releasePendingFor)的 = 上一代的入站:不许再起一个没人接管的 host run(Codex 三轮),也不许拿新一代的状态办事。
    const channelGone = (): boolean => this.isStaleGen(gen, msg.accountId);
    if (channelGone()) return '';
    if (this.refusesGroup(msg.peerId)) return this.peerNotice(msg.peerId, L, 'groupRefused');
    // 先校验绑定:stop / 批准拒绝 / slash / 普通任务 都要求该 peer 已绑定(防未绑定 peer 绕过执行)。
    // 同一账号的不同联系人各有入站队列，所有权和配对码都要在账号锁内读取。
    const binding = await withKeyLock(`channel-binding:${this.kind}:${msg.accountId}`, async () => {
      if (channelGone()) return null;
      const b = this.pairingSupported
        ? await this.ownerInbound(msg, gen, L).catch(() => channelMsg(L, 'pairingRetry'))
        : await this.findBinding(msg.accountId, msg.peerId, msg.agentSlug, channelGone);
      if (typeof b === 'string') return b;
      if (b && receivedAt !== null && !channelGone() && !isMultiAccount() && !this.multiPeer && b.peer_id === msg.peerId && !isGroupPeer(this.kind, msg.peerId)) {
        // Not awaited: a slow or failed write must not hold up a message.
        void query(`UPDATE tangu_wechat_bindings SET owner_last_inbound_at = ?
          WHERE id = ? AND account_id = ? AND peer_id = ? AND is_active = TRUE
            AND (owner_last_inbound_at IS NULL OR owner_last_inbound_at < ?)`,
        [receivedAt, b.id, msg.accountId, msg.peerId, receivedAt]).catch(() => {});
      }
      return b;
    });
    // 查绑定期间通道停止 / 账号断开(停用再启用也算:epoch 已变,service 实例常驻)= 这条是上一代的入站:整条作废、零副作用
    // (回 '',连「未绑定」也不往重启后的驱动 / 已移除的账号说)。否则它会拿新一代的状态办事 —— 兑现重启后的新队首审批卡、
    // 停掉新一代的 run、迟到执行 /new /model 与数字选模型。这里到 stop / 批准拒绝 / 询问作答之间没有 await,查这一处即覆盖;
    // 命令 / 数字选模型自己还有 await,由 commandRuntime 的写操作闸 + 下面命令返回后的再查兜住(Codex 三轮 b #1 与复核 #2)。
    // 代数检查才是不变量,不靠按账号查绑定锁(FIFO)碰巧的排队顺序。
    if (channelGone()) return '';
    if (typeof binding === 'string') return binding;
    if (!binding) return this.opts.unboundHint ?? channelMsg(L, 'unbound', { channel: (this.opts.name ?? CHANNEL_NAME[this.kind as BuiltinChannelKind])[L] });

    const parsed = parseChannelCommand(text);
    // multiPeer 的 peer 不是通道主人:/resume 能切进别的 peer 的会话,/model /voice 写的是全通道设置。只留作用于自己的 /stop,其余当普通消息。
    const cmd = this.multiPeer && parsed?.name !== '/stop' ? null : parsed;
    const isVerdict = !cmd && (APPROVE_RE.test(text) || REJECT_RE.test(text));
    const head = this.prompts.get(key)?.[0];
    const reminder = this.ownerReminder;
    if (!head && reminder?.bindingId === binding.id) {
      if (isVerdict && !attachments.length && reminder.pending()) return lockedNow() ? REMOTE_LOCKED_CHANNEL_REPLY : reminder.reply;
      // Any other message moves the chat on, so a later "OK" answers the agent, not the reminder.
      this.ownerReminder = undefined;
    }

    // Channel Session 关闭时不驱动 agent 会话(收件箱转发独立于此,仍可能在推送)。
    if (!this.settings().sessions) return channelMsg(L, 'sessionsOff');

    // 停止:裸关键词与 /stop 同一条路(旧版 /stop 落进「未知命令」)。
    if (STOP_RE.test(text) || cmd?.name === '/stop') {
      const n = this.stopPeer(key);
      const pending = await this.stopOwed(binding);
      return channelGone() ? '' : stopReply(L, n + pending);
    }

    if (lockedNow()) return REMOTE_LOCKED_CHANNEL_REPLY;

    // 通道内审批:队首是审批卡时,「批准/拒绝」直接兑现它(无需回桌面)。命令照常执行,不动卡片。
    // 下面几步必须同步连着做:先摘卡再兑现(resolveApproval 会广播 approval_result,订阅者见卡已摘掉,不会当成「别处代答」);
    // 回复出口要在 run 的下一个事件之前挂上(run 在兑现后的微任务里才继续,同步挂上即赶得上)。
    if (head?.kind === 'approval' && !head.card && isVerdict) {
      const approve = APPROVE_RE.test(text);
      // 卡还没全部确认送达(单条卡也算:可能还没到、或已被限流丢了):不批(用户可能只看到了前几条,甚至一条都没看到),
      // 卡片原样留着、不记作废;「拒绝」任何时候都安全,照常兑现。
      if (approve && (head.localOnly || approvalLocalOnly(head.approvalId, head.approvalRunId ?? head.runId))) return LOCAL_ONLY_REFUSAL;
      if (approve && head.delivering) return channelMsg(L, 'approvalStillSending');
      this.takeHead(key);
      const ok = resolveApproval(head.approvalId, { action: approve ? 'approve' : 'reject' }, undefined, { via: 'channel' });
      const wait = ok ? this.waitForRunReply(head.runId) : null; // 先挂出口:下一张询问卡若是同一 run 的,它就是这条「批准」的回复(审批卡一律主动推送)
      this.afterHeadGone(key, head, !ok);
      this.releaseIfWaitingOnUser(head.runId);
      return wait ? { wait } : channelMsg(L, 'expired');
    }
    // 询问(ask_user / exit_plan_mode):队首是问题卡时,下一条非命令消息就是答复 —— 序号 → 选项原文,否则自由文本。
    // 「好 / 不」这类词在这里也是答复(不归审批,也不被「已过期」标记截走)。
    if (head?.kind === 'inquiry' && !cmd) {
      if (!text) return channelMsg(L, 'inquiryNeedsText');
      this.takeHead(key);
      const st = this.runs.get(head.runId);
      if (st && head.isPlan) st.planAnsweredHere = true; // 须在兑现前:plan_approved 紧随其后
      const ok = resolveInquiry(head.inquiryId, inquiryAnswerFor(head.answers, text));
      if (!ok && st) st.planAnsweredHere = false;
      const wait = ok ? this.waitForRunReply(head.runId) : null;
      this.afterHeadGone(key, head, false);
      this.releaseIfWaitingOnUser(head.runId);
      return wait ? { wait } : channelMsg(L, 'expired');
    }

    // slash 命令(目录驱动,见 commands.ts)。未知的 /x 在那边回「未知命令」,绝不落到下面当普通消息。
    // 命令途中通道停止 / 账号断开:写操作已被运行时的闸挡下(命令就地抛错收手),回复(多半是「命令失败」)也不往已停的通道说。
    if (cmd) {
      const reply = await this.commands.dispatch(this.commandRuntime(binding, key, L, channelGone), key, cmd);
      return channelGone() ? '' : reply;
    }

    // 刚作废的审批卡(超时 / 桌面端代答 / run 在别处结束)后迟到的「批准 / 拒绝」:答「已过期」,不当新任务。
    // 只在没有卡片待答时看(有卡时上面两支已接走);标记被这条消息取用即删。
    if (!head) {
      const expiredAt = this.expiredApprovalAt.get(key);
      if (expiredAt !== undefined) {
        this.expiredApprovalAt.delete(key);
        if (isVerdict && Date.now() - expiredAt < CHANNEL_APPROVAL_TIMEOUT_MS) return channelMsg(L, 'expired');
      }
    }

    // 刚列过模型:10 分钟内回个纯数字 = 选模型(有审批卡待答时数字不归它 —— 走下面当新消息,那张卡按放弃处理)。
    if (!head && /^\d{1,3}$/.test(text)) {
      const picked = await this.commands.tryPickNumber(this.commandRuntime(binding, key, L, channelGone), key, text);
      if (channelGone()) return ''; // 同上:选模型途中停了,不改模型(运行时挡下)、不回话
      if (picked !== null) return picked;
    }

    const rows = await query<any[]>(`SELECT model_id, agent_config, project_path FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [binding.session_id, binding.user_id]);
    // 通道已停 / 账号已断开:静默作废(回 '' —— receive 不推空串,不往已停的驱动 / 已移除的账号说话;也不再把入站文件落盘)。
    if (channelGone()) return '';
    const firstSession = rows[0];
    if (!firstSession) return channelMsg(L, 'sessionMissing');
    // 分身(11-09):这次是谁先按同一个解析器算一遍;会话里存的是另一个身份、又已经聊过 → 开新的会话历史、绑定改指它(见 standInSession)
    const initialCfg = parseJson(firstSession.agent_config) || {};
    const pin = pinnedAgent(msg.agentSlug);
    const stored = initialCfg.agentSlug;
    if (pin && protectedPersona(pin) && typeof stored === 'string' && stored !== pin && isValidSlug(stored)) {
      const owner = isStandInSlugShape(stored) ? (await getAgent(stored))?.standInOf : stored;
      if (owner && await isLegacyChannelPin(owner,pin,binding)) msg = {...msg,agentSlug:owner};
    }
    const runSessionId = await this.standInSession(binding, msg, initialCfg, firstSession.model_id, channelGone);
    if (runSessionId === null || channelGone()) return '';
    const session = runSessionId === binding.session_id ? firstSession
      : (await query<any[]>(`SELECT model_id, agent_config, project_path FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [runSessionId, binding.user_id]))[0];
    if (!session) return channelMsg(L, 'sessionMissing');
    const modelId = session.model_id || this.settings().modelId || deps().profile.defaultModelId || '';
    if (!modelId) return channelMsg(L, 'noModel');

    // 正显示的审批卡没答就发来新任务 → 视为放弃这张卡:按「被新消息取代」拒绝(原因如实告诉模型),旧 run 的结果照样推回
    // (旧版拒绝后没人再订阅,旧 run 的收尾回复就丢了)。排在它后面的卡接着显示 —— 用户还没见过它们,不替他放弃。
    // 上面有 await:只在这条消息到达时看到的那张卡仍是队首时才放弃它(这期间它可能已超时 / 被桌面答掉,换上来的新卡用户还没看到)。
    const stale = this.prompts.get(key)?.[0];
    if (stale && stale === head && stale.kind === 'approval' && !stale.card) {
      this.takeHead(key);
      const ok = resolveApproval(stale.approvalId, { action: 'reject', rejectReason: APPROVAL_SUPERSEDED_REASON });
      this.afterHeadGone(key, stale, false);
      const st = this.runs.get(stale.runId);
      if (ok && st) this.resumeIfIdle(st);
    }

    const runId = uuidv4();
    const assistantMessageId = uuidv4();
    const userMessageId = uuidv4();
    const currentCfg = parseJson(session.agent_config) || {};
    const st = this.settings();
    // 会话存的 agent_config 整份带进 run(思考档 / 轮数 / 计划模式 / 技能…都在里面;/think /loop 就是写它),
    // 只覆盖通道必须钉死的键。
    const agentConfig: any = {
      ...currentCfg,
      execMode: 'host',
      // 设置与绑定取更严的一档:设置页刚收紧、绑定同步失败 / 还没同步到,也不按旧的宽档接单。
      approvalMode: channelRunApprovalMode(st.approvalMode, binding),
      // host 执行需要真实 cwd:优先会话已存 cwd,其次 project_path,最后兜底通道工作区。
      cwd: currentCfg.cwd || session.project_path || this.workspaceDir(),
      // 驱动钉了就用它(agentLoop 写穿回会话存值);否则会话已选 agent,否则通道默认 agent,再兜底用户全局默认 agent。
      agentSlug: pinnedAgent(msg.agentSlug) || currentCfg.agentSlug || st.agentSlug || readAgentsMeta().defaultSlug,
    };
    if (!agentConfig.imageModelId && st.imageModelId) agentConfig.imageModelId = st.imageModelId;
    // 入站文件 → 落盘到会话工作区 <channel>-inbox/,把相对路径写进消息(host 工具可直接读;给模型看的,英文)。
    const fileNotes: string[] = [];
    for (const f of msg.files ?? []) {
      try {
        const saved = await this.saveInboundFile(agentConfig.cwd, f);
        fileNotes.push(`[The user sent a file; it was saved to ${saved}]`);
      } catch (e: any) {
        fileNotes.push(`[The user sent the file ${f.name}, but saving it failed: ${e?.message || e}]`);
      }
    }
    // 纯图片消息给个占位文本:部分 provider(如 Anthropic)拒绝空文本块,聊天记录里也更可读。
    const message = [text, ...fileNotes].filter(Boolean).join('\n') || (attachments.length ? '[image]' : '');
    if (lockedNow()) return REMOTE_LOCKED_CHANNEL_REPLY;
    if (channelGone()) return ''; // 存入站文件期间停了:同上,不建 run
    // 主人放行的活:这条消息的 run 多一个「开工」工具(workspace/tasks.ts)。同一条投两次,第二次到这里为止。
    const grant = msg.workspace;
    const claim = () => (grant ? this.tasks.offer({ grant, accountId: msg.accountId, peerId: msg.peerId, userId: binding.user_id, modelId, agentSlug: agentConfig.agentSlug, request: message, chatRunId: runId }) : null);
    let offer = claim();
    if (offer === 'duplicate' && await this.tasks.abandoned(grant!.taskKey)) offer = claim();
    if (offer === 'duplicate') return '';
    this.starting.add(runId); // 到 trackRun 为止:补发那边看见库里有这一行也不去接
    await createRun({
      id: runId,
      sessionId: runSessionId,
      userId: binding.user_id,
      appId: deps().profile.appId,
      modelId,
      assistantMessageId,
      input: {
        message,
        userMessageId,
        attachments, // 通道入站图片 → 与网页发图同一条多模态路径
        agentConfig,
        // 通道消息没有渲染层 POST /agent/runs 可自报端信息;继承托管引擎的 Desktop 端/版本。
        // 下游仍由 input.source.channel 区分微信/Telegram/QQ。
        ...(this.hostClientTag ? { client: this.hostClientTag } : {}),
        source: { channel: this.kind, accountId: msg.accountId, openid: msg.peerId, messageId: msg.messageId, ...(this.multiPeer ? { multiPeer: true } : {}) }, // multiPeer:分身按联系人分开(agents/standIn.ts)
      },
    }).catch((e) => { this.starting.delete(runId); if (offer) this.tasks.withdraw(offer.id); throw e; });
    // 只在本机生成、绑定校验之后写:重启后的收件人只认这一行(owedReplies 的不变量 1)
    await recordOwed({ run_id: runId, user_id: binding.user_id, channel: this.kind, account_id: msg.accountId, peer_id: msg.peerId, binding_id: binding.id })
      .catch((e: any) => console.warn(`[${this.kind}-channel] 记欠账失败(引擎若在任务途中重启,结果发不回来):`, e?.message || e));
    if (isProcessExiting()) return ''; // 引擎正在退出:行留在 queued,下次启动认领、跑完照欠账发回
    if (channelGone() || lockedNow()) {
      // createRun 期间停了:run 行已落库(queued),不能只 return —— recoverQueuedRuns 下次启动会把它当普通排队 run 重跑,
      // 照样没有通道在听。入队后立即中止:abortRun 对排队(出队 + 补 aborted 终态)与已起的(AbortController;runLoop 在
      // 钩子 / 采样之前就 throwIfAborted)都认。不 trackRun:没有订阅,结果不往已停的通道 / 已移除的账号推。
      // 这里到 enqueueRun 之间没有 await,不会再漏一个窗口。
      enqueueRun(runSessionId, runId);
      abortRun(runId);
      this.ledger(dropReply(runId));
      this.starting.delete(runId);
      return '';
    }
    if (offer) this.tasks.bind(offer.id);
    this.trackRun(runId, addr, agentConfig.agentSlug);
    this.starting.delete(runId);
    enqueueRun(runSessionId, runId);
    return { wait: this.waitForRunReply(runId) };
  }

  /**
   * 分身(11-09,agents/standIn.ts):这次 run 是谁用同一个解析器先算一遍。会话里存的身份和这次的不一样(本体 ↔ 分身,或换成了另一个分身)、
   * 而且会话里已经有消息 → 开一段新的会话历史:旧历史里有另一个身份的东西(本体的私事,或分身那边别人说的话)。新会话照旧建在通道工作区
   * (多联系人的建在这个联系人的目录),绑定只改分派时认到的这一条(同 /new 的 setConnectedSession 守卫);通道配置里存的仍是本体 slug。
   * 返回这次 run 用的会话 id;通道已停 / 账号已断开 → null。空会话直接用,身份由 agentLoop 写穿。agentLoop 那边还有一道同样的兜底。
   */
  private async standInSession(binding: BindingRow, msg: ChannelInbound, sessionCfg: any, modelId: string | null | undefined, gone: () => boolean): Promise<string | null> {
    const selected = pinnedAgent(msg.agentSlug) || (typeof sessionCfg.agentSlug === 'string' ? sessionCfg.agentSlug : '') || this.settings().agentSlug || readAgentsMeta().defaultSlug;
    const stored = typeof sessionCfg.agentSlug === 'string' ? sessionCfg.agentSlug : '';
    let id;
    try {
      if (!selected || !isValidSlug(selected)) return binding.session_id;
      id = await resolveRunIdentity(selected, { kind: this.kind, accountId: msg.accountId, peerId: msg.peerId, multiPeer: this.multiPeer });
    } catch { return binding.session_id; } // 解析失败交给 agentLoop(它用同一个解析器,失败会如实报错;换了身份的旧会话它也拒跑)
    if (stored === id.slug || (id.kind !== 'standin' && !isStandInSlugShape(stored))) return binding.session_id;
    if ((await deps().state.countSessionMessages(binding.session_id)) === 0) return binding.session_id;
    if (gone()) return null;
    const peer = this.multiPeer && binding.peer_id ? { cwd: this.peerWorkspaceDir(binding.account_id, binding.peer_id), agentSlug: pinnedAgent(msg.agentSlug) } : undefined;
    const sid = await this.createChannelSession(binding.user_id, modelId || undefined, undefined, peer);
    // 新会话记下这次解析用的本体(createChannelSession 缺省盖通道默认 Agent,会把会话里选过的别的本体换掉:Codex 评审 #8)
    const body = id.kind === 'standin' ? id.bodySlug : id.slug;
    const raw = await deps().state.getAgentConfig(sid);
    const cfg = (typeof raw === 'string' ? parseJson(raw) : raw) || {};
    if (cfg.agentSlug !== body) await deps().state.setAgentConfig(sid, JSON.stringify({ ...cfg, agentSlug: body }));
    if (gone()) return null;
    await this.setConnectedSession(binding.user_id, sid, { stale: gone, binding });
    return sid;
  }

  // ── run 跟踪 ──

  /** 停掉该 peer 的全部 run(在跑 + 排队),卡片全部作废。返回停了几个。 */
  private stopPeer(key: string): number {
    const ids = [...(this.runsByPeer.get(key) ?? [])];
    this.runsByPeer.delete(key);
    for (const id of ids) {
      const st = this.runs.get(id);
      if (st) st.stopped = true;
      this.ledger(dropReply(st?.owed?.run_id ?? id)); // 按过停止的不补发:先记下,再中止
      abortRun(id, { byUser: true }); // 在跑的走 AbortController;排队的出队并补终态(agentLoop.abortRun 两种都认)
    }
    // 卡片都属于这个 peer 的 run(刚全停了):审批 / 询问的 resolver 随 abort 信号释放,这里只摘表、清计时器。
    for (const p of this.prompts.get(key) ?? []) {
      if (p.kind !== 'approval') continue;
      if (p.timer) clearTimeout(p.timer);
      this.notifySettled(p, 'cancelled');
    }
    this.prompts.delete(key);
    return ids.length;
  }

  /**
   * 登记 run 归属 + 挂它唯一的事件订阅(必须在 enqueueRun 之前,事件才不会漏)。
   * 带 owed = 重启后接回来的:接的时候它可能早就在跑,先订阅、再从事件表补读已经发出、还没人答的卡片,之后按序处理;
   * 每张新卡发出前重新核对收件人(owedReplies 的不变量 5),对不上就放手,卡片仍可在桌面端答。
   */
  private trackRun(runId: string, addr: PeerAddr, agentSlug?: string, owed?: OwedReply): void {
    let set = this.runsByPeer.get(addr.key);
    if (!set) this.runsByPeer.set(addr.key, (set = new Set()));
    set.add(runId);
    const st: RunState = {
      runId, addr, agentSlug, off: () => {}, sink: null,
      planText: '', planAutoStart: false, planAnsweredHere: false, stopped: false, ended: false,
      ...(owed ? { owed } : {}),
    };
    this.runs.set(runId, st);
    if (owed) { this.followRecovered(st, owed); return; }
    st.off = subscribe(runId, (ev) => {
      try {
        this.onRunEvent(st, ev);
      } catch (e: any) {
        console.warn(`[${this.kind}-channel] 处理 run 事件 ${ev?.type} 失败:`, e?.message || e);
      }
    });
  }

  private followRecovered(st: RunState, owed: OwedReply): void {
    const handle = async (ev: AgentEvent): Promise<void> => {
      if (st.ended) return;
      if (ev.type === 'approval_request' || ev.type === 'inquiry_request') {
        const bound = await recipientStillBound(owed, this.multiPeer).catch(() => null); // null = 读不出来
        if (st.ended) return;
        if (!bound || !this.canSendTo(owed.account_id)) {
          this.detachRecovered(st);
          if (bound !== false) this.kickSettling(); // 只是此刻发不了:发得了时再接回来,没答的卡片会补读出来
          return;
        }
      }
      this.onRunEvent(st, ev);
    };
    let seen = 0;
    const warn = (e: any): void => console.warn(`[${this.kind}-channel] 处理续跑 run 的事件失败:`, e?.message || e);
    let chain = Promise.resolve();
    st.off = subscribe(st.runId, (ev) => {
      if (!RECOVERED_EVENTS.has(ev.type)) return;
      chain = chain.then(() => (ev.seq > seen ? handle(ev) : undefined)).catch(warn);
    });
    chain = chain.then(async () => {
      const past = (await listEventsFrom(st.runId, 0)).filter((e) => RECOVERED_EVENTS.has(e.type));
      const answered = new Set(past.flatMap((e) => (e.type === 'approval_result' ? [`a:${e.payload?.approvalId}`] : e.type === 'inquiry_result' ? [`i:${e.payload?.inquiryId}`] : [])));
      for (const e of past) {
        seen = e.seq;
        if (answered.has(e.type === 'approval_request' ? `a:${e.payload?.approvalId}` : e.type === 'inquiry_request' ? `i:${e.payload?.inquiryId}` : '')) continue;
        await handle(e);
      }
    }).catch(warn);
  }

  /** 不再替这个接回来的 run 说话:退订、摘掉它的卡片。run 照跑,卡片在桌面端仍可答。 */
  private detachRecovered(st: RunState): void {
    st.ended = true;
    const q = this.prompts.get(st.addr.key) ?? [];
    const shown = q[0]?.runId === st.runId ? q[0] : undefined;
    this.removePrompts(st);
    this.finalizeRun(st);
    if (shown) this.afterHeadGone(st.addr.key, shown, true);
  }

  /** 摘掉这个 run 名下的全部卡片(清计时器、通知驱动收卡)。 */
  private removePrompts(st: RunState): void {
    const q = this.prompts.get(st.addr.key) ?? [];
    for (const x of q) {
      if (x.runId !== st.runId || x.kind !== 'approval') continue;
      if (x.timer) clearTimeout(x.timer);
      this.notifySettled(x, 'cancelled');
    }
    const rest = q.filter((x) => x.runId !== st.runId);
    if (rest.length) this.prompts.set(st.addr.key, rest);
    else this.prompts.delete(st.addr.key);
  }

  private onRunEvent(st: RunState, ev: { type: string; payload?: any }): void {
    if (st.ended) return;
    const p = ev.payload || {};
    switch (ev.type) {
      case 'plan': st.planText = String(p.plan || ''); return;
      case 'plan_approved': st.planAutoStart = p.auto === true; return;
      case 'approval_request': {
        const approvalId = String(p.approvalId || '');
        if (!approvalId) return;
        const summary = String(p.preview || p.name || channelMsg(this.locale(), 'approvalPreviewFallback'));
        // 写类工具的闸门预览只有 `write /path (N chars)`:远程审批看不到要写什么,批准却按完整参数落盘。
        // 与收件箱同一口径(deferredPreview:摘要 + 完整改动),放不下就走下面的「过长,去桌面批」(Codex 09-26 四轮复核)。
        const preview = p.name && p.arguments != null
          ? deferredPreview({ id: approvalId, type: 'function', function: { name: String(p.name), arguments: String(p.arguments) } } as any, summary)
          : summary;
        // 分条也放不下:不在通道里批。requestApproval 先登记 resolver 再广播,这里同步兑现是安全的。结构化卡没有条数上限,驱动拿到的是全文。
        if (!this.driver.sendApproval && splitPreview(preview).length > APPROVAL_CARD_MAX_PARTS) {
          this.refuseTooLong(st, approvalId, preview);
          return;
        }
        const card: ChannelApprovalCard | undefined = this.driver.sendApproval
          ? { approvalId, runId: st.runId, toolName: String(p.name || ''), arguments: p.arguments == null ? '' : String(p.arguments), preview, localOnly: p.localOnly === true }
          : undefined;
        this.enqueuePrompt({ kind: 'approval', ...st.addr, runId: st.runId, approvalId, preview, localOnly: p.localOnly === true, approvalRunId: String(p.runId || st.runId), ...(card ? { card } : {}) });
        return;
      }
      case 'inquiry_request': {
        const inquiryId = String(p.inquiryId || '');
        if (!inquiryId) return;
        const { text, answers, isPlan } = this.renderInquiry(this.locale(), p, st.planText);
        this.enqueuePrompt({ kind: 'inquiry', ...st.addr, runId: st.runId, inquiryId, text, answers, isPlan });
        return;
      }
      // 兑现广播:通道自己兑现的,兑现前已摘掉卡片(这里找不到,忽略);还在表里 = 桌面端 / 别处代答了。
      case 'approval_result':
        this.settledElsewhere(st, (q) => q.kind === 'approval' && q.approvalId === p.approvalId, p.action === 'reject' ? 'rejected' : 'approved');
        return;
      case 'inquiry_result':
        this.settledElsewhere(st, (q) => q.kind === 'inquiry' && q.inquiryId === p.inquiryId);
        return;
      case 'done':
      case 'error':
        this.onRunEnd(st, ev.type, p);
        return;
      default:
        return; // token / tool_* 等流式事件:什么都不做(别每个 token 读一次 config.json)
    }
  }

  /** run 结束:它名下的卡作废(正显示的那张换下一张),结果经出口 / 主动推送送达,发完再摘掉 run。 */
  private onRunEnd(st: RunState, type: 'done' | 'error', p: any): void {
    st.ended = true;
    const key = st.addr.key;
    const q = this.prompts.get(key) ?? [];
    const shown = q[0]?.runId === st.runId ? q[0] : undefined;
    this.removePrompts(st);

    // 引擎停下的:不是结局,欠账行留着,重启后续上再发
    if (p.interrupted) { this.finalizeRun(st); return; }
    const L = this.locale();
    // 重启后接回来的:结局由 settleOwed 重新核对收件人之后发
    if (st.owed) {
      const kickoff = type === 'done' && st.planAutoStart && st.planAnsweredHere && !st.stopped;
      this.recoveredEnded.add(st.runId);
      this.finalizeRun(st);
      if (shown) this.afterHeadGone(key, shown, true);
      void this.settleOwed().then(() => { if (kickoff) this.kickoffPlan(st.addr); });
      return;
    }
    this.ledger(settleReply(st.runId)); // 先结清再发:发到一半进程没了,重启后也不会再发一遍
    if (type === 'done') {
      // 拟人分段(按 agent,回落全局):该 agent 开启时把回复拆成多条依次发出;否则单条。
      void this.deliverReply(String(p.content || channelMsg(L, 'done')), (t) => this.output(st, t), () => {
        // 只在计划是通道这边批的时候代发:桌面批的,桌面自己会在 run 结束后发执行消息(两边都发就跑两遍)。
        const kickoff = st.planAutoStart && st.planAnsweredHere && !st.stopped;
        this.finalizeRun(st);
        if (kickoff) this.kickoffPlan(st.addr);
      }, st);
    } else {
      if (p.aborted && st.stopped) this.output(st, ''); // 「停止」的回复已经说了,不再重复
      else this.output(st, p.aborted ? channelMsg(L, 'taskStopped') : channelMsg(L, 'taskFailed', { error: p.error || 'unknown error' }));
      this.finalizeRun(st);
    }
    // 结果先发,再换下一张卡(deliverReply 的首段是同步发出的)。
    if (shown) this.afterHeadGone(key, shown, true);
  }

  // ── 欠账:引擎重启后接回 / 补发(不变量见 owedReplies.ts)──

  /** 欠账表的写入只影响重启后的补发,失败不挡当前的回复。 */
  private ledger(p: Promise<unknown>): void {
    void p.catch((e: any) => console.warn(`[${this.kind}-channel] 写欠账表失败:`, e?.message || e));
  }

  /** 传输层起来了:开始处理欠账。 */
  startSettling(): void {
    this.settling = true;
    this.kickSettling();
  }

  kickSettling(): void {
    this.settleDelay = SETTLE_RETRY_MIN_MS;
    if (this.settling) void this.tasks.startUp().catch((e: any) => console.warn(`[${this.kind}-channel] 接回工作间的活失败:`, e?.message || e));
    void this.settleOwed();
  }

  private stopSettling(): void {
    this.settling = false;
    clearTimeout(this.settleTimer);
  }

  /** 过一遍欠账:还在跑的接回来,有结局的发回去;还有剩的定时再来。同一时刻只有一遍在走,期间又被叫到就再走一遍。 */
  settleOwed(): Promise<void> {
    if (this.settlePass) { this.settleAgain = true; return this.settlePass; }
    this.settlePass = (async () => {
      let left = false;
      do {
        this.settleAgain = false;
        left = await this.settleOnce().catch((e: any) => {
          console.warn(`[${this.kind}-channel] 处理欠账失败,稍后再试:`, e?.message || e);
          return true;
        });
      } while (this.settleAgain && this.settling);
      this.settlePass = null;
      if (!left || !this.settling) return;
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => void this.settleOwed(), this.settleDelay);
      this.settleTimer.unref?.();
      this.settleDelay = Math.min(this.settleDelay * 2, SETTLE_RETRY_MAX_MS);
    })();
    return this.settlePass;
  }

  /** 此刻能不能往这个账号发:通道开着、会话功能开着、没锁、驱动报这个账号连着(有的驱动 send 不看账号,换了凭据就会从别的账号发出去)。 */
  private canSendTo(accountId: string): boolean {
    if (!this.settling || isProcessExiting() || lockedNow()) return false;
    const st = this.settings();
    return st.enabled && st.sessions && this.driver.status().some((s) => s.accountId === accountId && s.running);
  }

  /** 返回还有没有剩的。 */
  private async settleOnce(): Promise<boolean> {
    if (!this.settling || isProcessExiting()) return false;
    let left = false;
    for (const o of await listOwed(this.kind)) {
      if (this.runs.has(o.run_id) || this.starting.has(o.run_id)) continue; // 本进程正跟着,结局走正常的回复
      const out = await resolveOwed(o);
      if (out.state === 'gone' || !(await recipientStillBound(o, this.multiPeer))) { await dropReply(o.run_id); continue; }
      if (this.runs.has(out.runId)) continue; // 已经接回来了,跑完会再叫到这里
      if (out.state === 'waiting' || !this.canSendTo(o.account_id)) { left = true; continue; }
      if (out.state === 'live') {
        if (this.recoveredEnded.has(out.runId)) { left = true; continue; }
        if (this.starting.has(o.run_id) || this.runs.has(o.run_id)) continue; // 上面的 await 期间刚起来的
        this.trackRun(out.runId, { key: this.peerKey(o.account_id, o.peer_id), accountId: o.account_id, peerId: o.peer_id }, out.agentSlug, o);
        continue;
      }
      if (!(await this.sendOwed(o, out))) left = true;
    }
    return left;
  }

  /** 发一条欠着的结局。返回这一行是否已结清。 */
  private async sendOwed(o: OwedReply, out: Exclude<OwedOutcome, { state: 'gone' | 'waiting' | 'live' }>): Promise<boolean> {
    const text = this.owedText(o, out);
    if (!(await claimReply(o.run_id))) return true; // 别的引擎进程发了,或刚被停止作废
    // 认领之后、发出之前最后核对一遍:上面每一步都有 await,期间联系人可能按了停止、绑定可能断开、通道可能停了或锁了
    const ok = await stillClaimed(o.run_id).then((mine) => mine && recipientStillBound(o, this.multiPeer)).catch(() => false);
    if (!ok || !this.canSendTo(o.account_id)) { await releaseReply(o, false); return false; }
    if (await this.send(o.account_id, o.peer_id, text)) { await settleReply(o.run_id); return true; }
    await releaseReply(o, true);
    return false;
  }

  private owedText(o: OwedReply, out: Exclude<OwedOutcome, { state: 'gone' | 'waiting' | 'live' }>): string {
    const L = this.locale();
    switch (out.state) {
      case 'done': {
        const text = out.content || channelMsg(L, 'done');
        // 长回复会被驱动切成几条:上次报失败时前几条可能已经到了,再发全文就重复。改发一句去桌面看
        return o.attempts > 0 && text.length > CHANNEL_REPLY_MAX ? channelMsg(L, 'resultInDesktop') : text;
      }
      case 'failed': return clipReply(channelMsg(L, 'taskFailed', { error: out.error || 'unknown error' }));
      case 'aborted': return channelMsg(L, 'taskStopped');
      default: return channelMsg(L, 'taskNotResumed');
    }
  }

  /** 联系人按停止时,连同重启后还没接回来的任务一起停;返回停了几个还没结局的。读写失败按没有算,不挡停止的回话。 */
  private async stopOwed(binding: BindingRow): Promise<number> {
    let n = 0;
    try {
      for (const o of await listOwed(this.kind)) {
        if (o.binding_id !== binding.id || this.runs.has(o.run_id) || this.starting.has(o.run_id)) continue;
        // 先让任务停下,再作废这一行:中途失败的话行还在,联系人至少等得到结局
        let out = await resolveOwed(o);
        if (out.state === 'waiting' && !(await cancelBeforeResume(out.runId))) out = await resolveOwed(o); // 记取消之前续跑刚好建起来了
        if (out.state === 'live') abortRun(out.runId, { byUser: true });
        await dropReply(o.run_id);
        if (out.state === 'live' || out.state === 'waiting') n++;
      }
    } catch (e: any) {
      console.warn(`[${this.kind}-channel] 停止重启前留下的任务失败:`, e?.message || e);
    }
    return n;
  }

  /** run 的回复发完:摘出口、摘 run、退订。 */
  private finalizeRun(st: RunState): void {
    st.sink?.close();
    this.finishRun(st);
  }

  private finishRun(st: RunState): void {
    const set = this.runsByPeer.get(st.addr.key);
    if (set) {
      set.delete(st.runId);
      if (!set.size) this.runsByPeer.delete(st.addr.key);
    }
    if (this.runs.get(st.runId) === st) this.runs.delete(st.runId);
    st.off();
  }

  /** 把 run 的一条回复送出:有出口走出口(首条回给触发它的入站消息),否则主动推送。空串 = 不说话。 */
  private output(st: RunState, text: string): void {
    if (st.sink) st.sink.deliver(text);
    else if (text) this.push(st.addr.accountId, st.addr.peerId, text);
  }

  // ── 卡片(审批 / 询问)队列 ──

  private enqueuePrompt(p: Prompt): void {
    this.expiredApprovalAt.delete(p.key); // 有新卡了:之前作废的那张不再是「批准 / 拒绝」的对象
    const q = this.prompts.get(p.key);
    if (q?.length) {
      // 排队:当前那张答完 / 作废后再显示。它的 run 此刻在等用户(只是卡还没轮到),摘掉出口 —— 否则 typing 一直转、
      // 3 分钟后还会推一句「仍在执行」。轮到它时经主动推送显示。
      q.push(p);
      this.runs.get(p.runId)?.sink?.close();
      return;
    }
    this.prompts.set(p.key, [p]);
    this.showPrompt(p);
  }

  /**
   * 审批内容分条也放不下(> APPROVAL_CARD_MAX_PARTS 条):按拒绝兑现(给模型的原因写清、建议拆小),告诉用户去桌面端看全文。
   * 不登记卡片;没有别的卡待答时记下作废时刻 —— 用户看完这句回「批准」要答「已过期」,不能落成一条内容是「批准」的新任务。
   */
  private refuseTooLong(st: RunState, approvalId: string, preview: string): void {
    const ok = resolveApproval(approvalId, { action: 'reject', rejectReason: approvalTooLongReason(preview.length) });
    if (!ok) return; // 已在别处答掉
    const L = this.locale();
    const key = st.addr.key;
    const pending = this.prompts.get(key)?.[0];
    let text = channelMsg(L, 'approvalTooLong', { chars: preview.length, head: previewHead(preview) });
    // 更早的卡还在等答复(并行工具调用:A 正显示、B 过长被拒):这句拒绝成了聊天里最后一条,用户回个「好的」就批了上面的 A。
    // 在**同一条**里点明「接下来的回复作用于上面那个」—— 分开推会跟经出口送出的拒绝抢顺序(见 showPrompt 多条那段)。
    if (pending) text += `\n\n${channelMsg(L, 'promptStillPending', { head: previewHead(pending.kind === 'approval' ? pending.preview : pending.text) })}`;
    this.output(st, clipReply(text));
    if (!pending) this.expiredApprovalAt.set(key, Date.now());
  }

  /**
   * 审批卡的各条消息:preview 全文照发(见 PREVIEW_PART_MAX 的注释),一条放得下就是原样一张卡;放不下则分条,
   * 首条带抬头、末条带回复提示与排队提示,每条前缀 (i/n)。抬头 / 提示取自同一条 approvalCard 文案,两种形态措辞一致。
   */
  private approvalCardParts(L: ChannelLocale, preview: string, queued: string): string[] {
    const chunks = splitPreview(preview);
    if (chunks.length === 1) return [clipReply(`${channelMsg(L, 'approvalCard', { preview, minutes: APPROVAL_TIMEOUT_MIN })}${queued}`)];
    const MARK = '\u0000';
    const [head, foot] = channelMsg(L, 'approvalCard', { preview: MARK, minutes: APPROVAL_TIMEOUT_MIN }).split(MARK);
    const n = chunks.length;
    // 末条点明共几条:(i/n) 之外再提醒一句 —— 驱动报失败的已由送达闸拒绝(onApprovalUndelivered);这句兜的是驱动报了成功、
    // 用户仍可能没看全的情况,别照样回「批准」。
    const check = `\n${channelMsg(L, 'approvalPartsCheck', { n })}`;
    return chunks.map((c, i) => {
      const tag = `(${i + 1}/${n})`;
      if (i === 0) return `${tag} ${head}${c}`;
      return i === n - 1 ? `${tag}\n${c}${foot}${check}${queued}` : `${tag}\n${c}`;
    });
  }

  /** 询问卡的各条消息:一条放得下原样发;放不下按 (i/n) 分条发全(选项与回复提示在末尾,绝不截掉),排队提示跟在末条。 */
  private inquiryCardParts(text: string, queued: string): string[] {
    if (text.length + queued.length <= CHANNEL_REPLY_MAX) return [`${text}${queued}`];
    const chunks = splitPreview(text);
    const n = chunks.length;
    return chunks.map((c, i) => {
      const tag = `(${i + 1}/${n})`;
      if (i === 0) return `${tag} ${c}`;
      return i === n - 1 ? `${tag}\n${c}${queued}` : `${tag}\n${c}`;
    });
  }

  /**
   * 显示一张卡(它此刻是队首):审批卡起 10 分钟计时。它 run 的出口随即摘下(run 在等用户)。
   * 单条询问卡且有出口:经出口回(回给触发它的入站消息);审批卡(不论几条)与多条询问卡:全部按序主动推送。
   */
  private showPrompt(p: Prompt): void {
    if (p.kind === 'approval' && p.card) { this.offerCard(p, p.card); return; }
    const L = this.locale();
    const more = (this.prompts.get(p.key)?.length ?? 1) - 1;
    const queued = more > 0 ? `\n\n${channelMsg(L, 'promptsQueued', { n: more })}` : '';
    const parts = p.kind === 'approval' ? (p.localOnly ? splitPreview(localOnlyPrompt(p.preview) + queued) : this.approvalCardParts(L, p.preview, queued)) : this.inquiryCardParts(p.text, queued);
    if (p.kind === 'approval') {
      p.timer = setTimeout(() => this.onApprovalTimeout(p), CHANNEL_APPROVAL_TIMEOUT_MS);
      p.timer.unref?.();
    }
    const sink = this.runs.get(p.runId)?.sink;
    // 审批卡一律走主动推送:出口(回给入站那条)拿不到送达结果,单条卡被限流丢了用户也就没看到,随口一句「好」却会批掉它。
    // 推送路径带送达确认(delivering),没发到就按「没发全」拒绝。询问卡答错了只是答错,仍可走出口。
    // 换路径不改传输:receive 对驱动恒回 '',出口兑现的那句也是 receive 经 push → driver.send 发的 —— 两条路是同一次
    // driver.send(QQ 被动回复的 msg_id / msg_seq、微信的 context_token 都按 peer 取,次数与配额不变),只差拿不拿送达结果。
    if (parts.length === 1 && sink && p.kind !== 'approval') {
      sink.deliver(parts[0]);
      sink.close();
      return;
    }
    // 多条(及审批卡):不能让首条走出口 —— 出口兑现的是入站那条的等待,它在后面的微任务里才发,同步推的第 2 条会抢到前面。
    // 摘下出口(以 '' 兑现:不说话),全部按序主动推送;三个驱动的发送都按调用顺序串行,顺序不乱。
    sink?.close();
    if (p.kind === 'approval') p.delivering = true; // 须在发出之前:send 在调用时同步发起
    const sends = parts.map((t) => this.send(p.accountId, p.peerId, t));
    if (p.kind !== 'approval') return;
    // 全部确认送达才开放「批准」(见 ApprovalPrompt.delivering)。有一条没送达:用户没看全,不能让一句「批准」放行看不到的那段 ——
    // 首个失败回报即按拒绝兑现(不等其余几条的重试;onApprovalUndelivered 只处理仍在队首的这张,重复调用无副作用)。
    for (const s of sends) void s.then((ok) => { if (!ok) this.onApprovalUndelivered(p); });
    void Promise.all(sends).then((oks) => { if (oks.every(Boolean)) p.delivering = false; });
  }

  /** 结构化审批卡:显示 = 交给驱动。起算超时、摘出口、送达闸都与文字审批卡相同。 */
  private offerCard(p: ApprovalPrompt, card: ChannelApprovalCard): void {
    p.timer = setTimeout(() => this.onApprovalTimeout(p), CHANNEL_APPROVAL_TIMEOUT_MS);
    p.timer.unref?.();
    this.runs.get(p.runId)?.sink?.close();
    p.delivering = true;
    p.offered = true;
    void new Promise<SendResult>((resolve) => resolve(this.driver.sendApproval!(p.accountId, p.peerId, card, (action) => this.answerCard(p, action))))
      .then((r) => {
        if (!r?.ok) console.warn(`[${this.kind}-channel] 审批卡发送失败:`, r?.error);
        return !!r?.ok;
      }, (e: any) => {
        console.warn(`[${this.kind}-channel] 审批卡发送失败:`, e?.message || e);
        return false;
      })
      .then((ok) => { if (ok) p.delivering = false; else this.onApprovalUndelivered(p); });
  }

  /** respond 的落点:只认仍在显示的这张。批准的三道闸与文字卡同口径,拒绝任何时候都行。 */
  private answerCard(p: ApprovalPrompt, action: ChannelApprovalAction): boolean {
    if (this.prompts.get(p.key)?.[0] !== p) return false;
    if (action === 'approve' && (p.delivering || lockedNow() || p.localOnly || approvalLocalOnly(p.approvalId, p.approvalRunId ?? p.runId))) return false;
    this.takeHead(p.key);
    const ok = resolveApproval(p.approvalId, { action }, undefined, { via: 'channel' });
    this.afterHeadGone(p.key, p, false);
    const st = this.runs.get(p.runId);
    if (ok && st) this.resumeIfIdle(st);
    if (!ok) this.notifySettled(p, 'cancelled'); // 卡其实已经结束了:respond 回 false,驱动也得能收卡
    return ok;
  }

  /** 告诉驱动这张交出去的卡结束了。驱动的错不影响管线。 */
  private notifySettled(p: ApprovalPrompt, outcome: ChannelApprovalOutcome): void {
    if (!p.card || !p.offered || !this.driver.settleApproval) return;
    void new Promise<void>((resolve) => resolve(this.driver.settleApproval!(p.accountId, p.peerId, p.approvalId, outcome) as void))
      .catch((e: any) => console.warn(`[${this.kind}-channel] 收审批卡失败:`, e?.message || e));
  }

  /** 卡片因超时 / 没送达结束时的告知:有 settleApproval 的驱动自己收卡写文案,否则照旧发文字(ok = 真的是这次兑现的)。 */
  private tellCardEnded(p: ApprovalPrompt, ok: boolean, outcome: ChannelApprovalOutcome, text: () => string): void {
    if (p.card && this.driver.settleApproval) this.notifySettled(p, ok ? outcome : 'cancelled');
    else if (ok) this.push(p.accountId, p.peerId, text());
  }

  /**
   * 审批卡(一律经主动推送发出)有条没送达(单条卡即整张):它若仍在显示、没人答,按「没发全」拒绝(给模型的原因写清),
   * 通知用户,换下一张卡。
   * 送达确认之前「批准」不兑现(delivering),所以失败回报到时这张卡要么还在队首、要么已被拒绝 / 超时 / 取代 / 别处答掉
   * (不在队首,不管)—— 不会有「先批准、后报没送达」。
   * 微信 iLink 限流重试后仍被限流 / 会话过期 / ret·errcode 非 0 都回 ok:false(ilinkRuntime.sendWithContext),走这里拒绝。
   * 通知本身走同一条可能被限流的管道,也可能丢;丢了只是少一句说明 —— 卡已拒绝,迟到的「批准」不会放行它
   * (没有下一张卡时记下作废时刻,答「已过期」;有下一张时作用于那张,它有自己的送达闸)。
   */
  private onApprovalUndelivered(p: ApprovalPrompt): void {
    if (this.prompts.get(p.key)?.[0] !== p) return;
    this.takeHead(p.key);
    const ok = resolveApproval(p.approvalId, { action: 'reject', rejectReason: APPROVAL_DELIVERY_FAILED_REASON });
    this.tellCardEnded(p, ok, 'undelivered', () => channelMsg(this.locale(), 'approvalDeliveryFailed', { head: previewHead(p.preview) }));
    this.afterHeadGone(p.key, p, true);
    const st = this.runs.get(p.runId);
    if (ok && st) this.resumeIfIdle(st);
  }

  /** 摘下队首(清它的计时器)。调用方随后必须调 afterHeadGone。 */
  private takeHead(key: string): Prompt | undefined {
    const p = this.prompts.get(key)?.shift();
    if (p?.kind === 'approval' && p.timer) { clearTimeout(p.timer); p.timer = undefined; }
    return p;
  }

  /**
   * 队首那张没了之后:还有卡 → 显示下一张;没卡了且没的是一张审批卡、又不是在通道里答掉的(markExpired)→ 记下作废时刻,
   * 迟到的「批准 / 拒绝」答「已过期」。队列里还有卡时不记 —— 那时「批准」的对象是新显示的那张。
   */
  private afterHeadGone(key: string, gone: Prompt, markExpired: boolean): void {
    const q = this.prompts.get(key);
    if (q?.length) { this.showPrompt(q[0]); return; }
    this.prompts.delete(key);
    if (markExpired && gone.kind === 'approval' && !gone.card) this.expiredApprovalAt.set(key, Date.now()); // 结构化卡不靠文字答,迟到的「好」就是普通消息
  }

  /** 卡片在桌面端 / 别处被答掉了:从队列摘掉;若正显示着,换下一张;run 若不再等任何显示中的卡,重挂出口接着推结果。 */
  private settledElsewhere(st: RunState, match: (p: Prompt) => boolean, outcome?: ChannelApprovalOutcome): void {
    const key = st.addr.key;
    const q = this.prompts.get(key);
    const i = q ? q.findIndex(match) : -1;
    if (!q || i < 0) return;
    const [p] = q.splice(i, 1);
    if (p.kind === 'approval') {
      if (p.timer) clearTimeout(p.timer);
      this.notifySettled(p, outcome ?? 'cancelled');
    }
    if (i === 0) this.afterHeadGone(key, p, true);
    this.resumeIfIdle(st);
  }

  /** 审批超时(它正显示着):按拒绝兑现(原因与用户拒绝区分),通知用户,换下一张卡,接着等 run 的结果推回来。 */
  private onApprovalTimeout(p: ApprovalPrompt): void {
    const q = this.prompts.get(p.key);
    if (!q || q[0] !== p) return;
    q.shift();
    p.timer = undefined;
    // 先摘再兑现:resolveApproval 会广播 approval_result,订阅者见卡已摘掉,不当「别处代答」。
    const ok = resolveApproval(p.approvalId, { action: 'reject', rejectReason: APPROVAL_TIMEOUT_REASON });
    this.tellCardEnded(p, ok, 'timeout', () => channelMsg(this.locale(), 'approvalTimedOut', { minutes: APPROVAL_TIMEOUT_MIN, preview: previewHead(p.preview) }));
    this.afterHeadGone(p.key, p, true);
    const st = this.runs.get(p.runId);
    if (ok && st) this.resumeIfIdle(st);
  }

  /**
   * run 刚从等卡中解脱(桌面代答 / 超时 / 被新消息取代):没有出口、它的下一张卡也没正显示着时,重挂一个出口
   * (typing + 结果主动推送)。须在兑现后**同步**调用,赶在 run 的下一个事件之前。
   */
  private resumeIfIdle(st: RunState): void {
    if (st.ended || st.sink || this.runs.get(st.runId) !== st) return;
    if (this.prompts.get(st.addr.key)?.some((p) => p.runId === st.runId)) return; // 它还有卡在显示 / 排队:仍在等用户
    const gen = this.inboundGen(st.addr.accountId);
    void this.waitForRunReply(st.runId).then((t) => {
      if (t && !this.isStaleGen(gen, st.addr.accountId)) this.push(st.addr.accountId, st.addr.peerId, t);
    });
  }

  /** run 还有卡排在队里(没轮到显示)= 仍在等用户:摘掉它的出口(同 enqueuePrompt 排队那支)。 */
  private releaseIfWaitingOnUser(runId: string): void {
    const st = this.runs.get(runId);
    if (st?.sink && this.prompts.get(st.addr.key)?.some((p) => p.runId === runId)) st.sink.close();
  }

  /**
   * 命令运行时:把 service 的能力按 commands.ts 的接缝暴露(每条命令现造,绑定 / 会话都是这一刻的)。
   * gone = 这条入站所属的代已过期(见 dispatchInbound 的 channelGone)。命令在 commands.ts 里还有 await(列模型 / 读会话 /
   * 建会话…),期间通道停止 / 账号断开的,写操作一律不做:闸在每个写回调的入口(和它自己的 await 之间)抛 ChannelGoneError。
   * 抛而不是静默跳过:commands.ts 在写之后还有同步副作用(对在跑 run 改思考档、记 / 忘编号列表、存通道默认模型),抛了整条命令收手。
   * 列模型虽是读,也在返回前过闸:/model 紧接着同步记下编号列表,不挡的话新一代回个数字会按用户没见过的列表换模型。
   */
  /**
   * /approval /status 报的档,与 agentLoop 激活后收紧的同一口径:通道设置 × 绑定 × 这次会用的 Agent 自己的档
   * (通道里按本体开关可能换成分身:再加上本体的档;读不到本体按 readonly)。只读不建:分身还没建出来 = 它自己没设档。
   */
  private async approvalModeFor(binding: BindingRow, agentSlug: string): Promise<ApprovalMode> {
    const modes: unknown[] = [];
    try {
      const id = await resolveRunIdentity(agentSlug, { kind: this.kind, accountId: binding.account_id, peerId: binding.peer_id ?? '', multiPeer: this.multiPeer });
      // 与 agentLoop 同一个探针:不在 = 不参与(分身还没建出来);读不出来 / 解析不了 = 只读;本体不在也按只读
      const probe = async (slug: string, absent: unknown): Promise<unknown> => {
        const p = await probeAgentApprovalMode(slug).catch(() => ({ state: 'unreadable' as const }));
        return p.state === 'ok' ? p.mode : p.state === 'absent' ? absent : 'readonly';
      };
      modes.push(await probe(id.slug, undefined));
      if (id.kind === 'standin') modes.push(await probe(id.bodySlug, 'readonly'));
    } catch {
      modes.push('readonly');
    }
    return channelRunApprovalMode(this.settings().approvalMode, binding, modes);
  }

  private commandRuntime(binding: BindingRow, key: string, locale: ChannelLocale, gone: () => boolean): ChannelCommandRuntime {
    const userId = binding.user_id;
    const sessionId = binding.session_id;
    const live = (): void => { if (gone() || lockedNow()) throw new ChannelGoneError(); };
    return {
      kind: this.kind,
      locale,
      approvalMode: channelRunApprovalMode(this.settings().approvalMode, binding), // 与建 run 同一口径(通道 × 绑定;Agent 那层见 approvalModeFor)
      approvalModeFor: (agentSlug) => this.approvalModeFor(binding, agentSlug),
      channelDefaults: () => { const st = this.settings(); return { agentSlug: st.agentSlug, modelId: st.modelId }; },
      defaultAgentSlug: () => readAgentsMeta().defaultSlug,
      workspaceDir: () => this.workspaceDir(),
      readSession: () => readSessionSettings(sessionId, userId),
      patchConfig: (patch) => { live(); return patchSessionAgentConfig(sessionId, patch); },
      setModel: (modelId) => { live(); return setSessionModelId(sessionId, userId, modelId); },
      listModels: async () => {
        const models = chatModels((await listModelCatalog(deps().profile)).models); // 与通道 run 同一个 profile
        live();
        return models;
      },
      listAgents: () => listAgents(),
      getAgent: (slug) => getAgent(slug),
      agentLoopCap: (def) => agentCapOf(def),
      newSession: async (title) => {
        live();
        const sid = await this.createChannelSession(userId, undefined, title);
        live(); // 建会话期间停了:新会话已落库(孤儿,留在通道工作区),但不把绑定挪过去
        await this.setConnectedSession(userId, sid, { stale: gone, binding });
      },
      listSessions: () => this.listProjectSessions(userId),
      // 只挪分派时认到的这一条绑定(binding.id):UPDATE 发出后才断开 / 重新接入的,落地时也碰不到新绑定
      connectSession: async (id) => { live(); await this.setConnectedSession(userId, id, { stale: gone, binding }); },
      compact: (focus, modelId, cfg) => { live(); return this.compactSession(sessionId, modelId, focus, cfg, live); },
      usage: () => this.sessionUsage(sessionId),
      sessionBusy: () => sessionHasActiveRun(sessionId),
      peerRunIds: () => [...(this.runsByPeer.get(key) ?? [])],
      stopPeer: () => { live(); return this.stopPeer(key); },
      pendingState: () => {
        const head = this.prompts.get(key)?.[0];
        return { approval: head?.kind === 'approval', inquiry: head?.kind === 'inquiry' };
      },
      requestRunThinking: (runId, level) => { live(); requestRunThinking(runId, level); },
      saveDefaultModel: (modelId) => { live(); saveChannelSettings(this.kind, { modelId }); },
      setVoice: async (on, slug) => {
        live();
        if (on) await setPluginEnabled(VOICE_MESSAGE_PLUGIN_ID, true); // 确保插件启用(通道-only 用户也能开)
        live();
        await setScopeSettings(VOICE_MESSAGE_PLUGIN_ID, { agentSlug: slug }, { apply: on });
      },
    };
  }

  /**
   * 与桌面 POST /agent/sessions/:id/compact 同一套:旋钮 = 会话 compaction > 该会话 Agent 的 [compaction] > config.json。
   * live:通道命令传入的写操作闸 —— 前面几个 await(动态 import / 读 Agent)期间通道停了就不开始压缩(已开始的整理跑完为止)。
   */
  private async compactSession(sessionId: string, modelId: string, focus: string, cfg: Record<string, unknown>, live: () => void): Promise<{ ok: boolean; summarizedCount?: number; reason?: string }> {
    const { isDelegateActive } = await import('../services/delegateTranscript.js');
    if (isDelegateActive(sessionId)) return { ok: false, reason: 'a delegated task is still running' };
    // 插件模式的会话不从通道压缩:压缩会把历史发给模型,不在统一准入里
    if (storedIsPluginMode(await deps().state.getAgentConfig(sessionId).then(storedConfigForAdmission, () => UNREADABLE))) return { ok: false, reason: 'not available in this mode' };
    // 动态 import:compaction 依赖面大(历史回放 / 后台用量),通道模块静态引它会把整串拖进每个引用 hub 的入口。
    const { compactSession } = await import('../services/compaction.js');
    const { resolveCompactionSettings, globalCompactionLayer } = await import('../services/compactionSettings.js');
    const slug = typeof cfg.agentSlug === 'string' ? cfg.agentSlug : '';
    const def = slug ? await getAgent(slug).catch(() => null) : null;
    live();
    return compactSession(sessionId, modelId, deps().profile.appId, undefined, {
      focus: focus || undefined,
      settings: resolveCompactionSettings((cfg as any).compaction, def?.compaction, globalCompactionLayer()),
    });
  }

  /** 本会话累计用量:tokens 与桌面 /usage 同口径(agent_runs.tokens_total 求和);费用按 usage 事件的 cost 在 JS 里累加(不写 SQL JSON 谓词)。 */
  private async sessionUsage(sessionId: string): Promise<ChannelUsage> {
    const rows = await query<any[]>(`SELECT COUNT(*) AS runs, COALESCE(SUM(tokens_total), 0) AS total FROM agent_runs WHERE session_id = ?`, [sessionId]);
    let cost: number | null = null;
    let cached = 0;
    try {
      const ev = await query<any[]>(
        `SELECT e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id WHERE r.session_id = ? AND e.type = 'usage'`,
        [sessionId],
      );
      cost = 0;
      for (const row of ev) {
        const p = parseJson(row.payload) || {};
        cost += Number(p.cost) || 0;
        cached += Number(p.cached) || 0;
      }
    } catch { cost = null; }
    return { tokens: Number(rows[0]?.total) || 0, runs: Number(rows[0]?.runs) || 0, cost, cached };
  }

  /**
   * 把一个入站文件写到会话工作区的 <channel>-inbox/ 下,返回相对 cwd 的路径。
   * 文件名做基本清洗(去路径分隔等),重名时追加 -1/-2… 不覆盖旧文件。
   */
  private async saveInboundFile(cwd: string, f: { name: string; buffer: Buffer }): Promise<string> {
    const inbox = path.join(cwd, this.opts.inboxDirName);
    await fsp.mkdir(inbox, { recursive: true });
    const safe = path.basename(f.name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) || `${this.kind}-file`;
    const ext = path.extname(safe);
    const stem = path.basename(safe, ext);
    let target = path.join(inbox, safe);
    for (let i = 1; i <= 99; i++) {
      try { await fsp.access(target); } catch { break; } // 不存在 → 用它
      target = path.join(inbox, `${stem}-${i}${ext}`);
    }
    await fsp.writeFile(target, f.buffer);
    return path.relative(cwd, target);
  }

  /**
   * 给 run 挂一个回复出口,等它的「下一个里程碑」:卡片(审批 / 询问)显示出来、或 run 结束 —— 由 onRunEvent 经出口投递。
   *  - 首条回复 resolve 本 promise(调用方负责发出);超时(180s)先回「仍在执行」、停 typing,但出口保留,之后的回复主动推送。
   *  - 卡片显示后出口即摘下(run 在等用户);用户答复 / 超时 / 桌面代答后再挂一个新的。
   * run 已结束 / 不在跟踪 → 立即以 '' 兑现。同一 run 已有出口时先把旧的收掉(不留悬挂的 promise)。
   */
  private waitForRunReply(runId: string): Promise<string> {
    const st = this.runs.get(runId);
    if (!st || st.ended) return Promise.resolve('');
    const { key, accountId, peerId } = st.addr;
    return new Promise<string>((resolve) => {
      let settled = false;
      let closed = false;
      const settle = (text: string): void => { if (!settled) { settled = true; resolve(text); } };
      const timer = setTimeout(() => {
        this.stopTyping(accountId, peerId, key);
        settle(channelMsg(this.locale(), 'stillRunning'));
      }, RUN_REPLY_TIMEOUT_MS);
      const sink: ReplySink = {
        deliver: (text) => {
          if (!settled) settle(text);
          else if (text) this.push(accountId, peerId, text);
        },
        close: (fallback = '') => {
          settle(fallback);
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          this.stopTyping(accountId, peerId, key);
          this.pendingSettlers.delete(forceSettle);
          if (st.sink === sink) st.sink = null;
        },
      };
      // stop()/服务重载时强制结束挂起的等待。
      const forceSettle = (): void => sink.close(channelMsg(this.locale(), 'serviceStopped'));
      st.sink?.close();
      st.sink = sink;
      this.pendingSettlers.add(forceSettle);
      this.startTyping(accountId, peerId, key);
    });
  }

  /**
   * 询问卡(纯文本):问题 + 编号选项。plan 询问(exit_plan_mode)的选项串是与 parsePlanAnswer 的 wire 约定,
   * 序号必须映射回**原串**;「需要修改(在输入框写反馈)」那项在通道里不列 —— 直接回文字就是反馈,选它反而把
   * 那句占位话当反馈回给模型。
   */
  private renderInquiry(L: ChannelLocale, payload: any, planText: string): { text: string; answers: string[]; isPlan: boolean } {
    const options: string[] = Array.isArray(payload.options) ? payload.options.map((o: unknown) => String(o ?? '')).filter(Boolean) : [];
    if (payload.kind === 'plan' && options.length >= 4) {
      const answers = [options[0], options[1], options[3]]; // 批准并自动开始 / 批准(手动开始)/ 拒绝
      const labels = [channelMsg(L, 'planApproveStart'), channelMsg(L, 'planApproveManual'), channelMsg(L, 'planReject')];
      const plan = planText.trim();
      const planBlock = plan ? (plan.length > PLAN_MAX ? `${plan.slice(0, PLAN_MAX)}\n${channelMsg(L, 'planTruncated')}` : plan) : '';
      const text = [planBlock, planBlock ? '' : null, channelMsg(L, 'planReady'), ...labels.map((l, i) => `${i + 1}. ${l}`), '', channelMsg(L, 'planHint')]
        .filter((x) => x !== null).join('\n');
      return { text, answers, isPlan: true };
    }
    const q = String(payload.question || '').trim();
    const question = q.length > INQUIRY_QUESTION_MAX ? `${splitPreview(q, INQUIRY_QUESTION_MAX)[0]}\n${channelMsg(L, 'inquiryTruncated')}` : q;
    const lines = [`❓ ${question}`];
    if (options.length) lines.push('', ...options.map((o, i) => `${i + 1}. ${o}`));
    lines.push('', channelMsg(L, options.length ? 'inquiryHintOptions' : 'inquiryHintFree'));
    return { text: lines.join('\n'), answers: options, isPlan: false };
  }

  /**
   * 计划「批准,马上开始执行」:桌面是客户端在 run 结束后自动发起执行消息;通道没有客户端,这里代发一条。
   * 走 receive:与用户自己的消息同一条串行链,回复主动推送。
   */
  private kickoffPlan(addr: PeerAddr): void {
    // A synthetic kickoff cannot extend the platform's window for proactive messages.
    void this.receive({ accountId: addr.accountId, peerId: addr.peerId, text: channelMsg(this.locale(), 'planKickoff') }, null);
  }

  /**
   * 把一条 done 回复送达通道。分段消息插件开启时拆成多条:首段同步送出(经出口即回给入站消息),其余段
   * 等拟人延迟后送出;被「停止」即停发。末了调 done() 收尾(摘出口 + 摘 run)。
   */
  private async deliverReply(
    content: string,
    deliver: (text: string) => void,
    done: () => void,
    st: RunState,
  ): Promise<void> {
    const { accountId, peerId } = st.addr;
    try {
      const seg = resolveReplySegment(st.agentSlug);
      const delayBase = seg.delayBase;
      const segs = seg.enabled ? splitMessage(content) : [content];
      // 只在本 run 被「停止」时中断;被新消息排在后面不算——每条回复都要发全,否则「回复中又发一条消息」
      // 会把上一条回复截成只剩第一段(实测的吞消息 bug)。新回复会经驱动限速排队跟在后面。
      const stopped = (): boolean => st.stopped;
      deliver(segs[0] ?? content);
      for (let i = 1; i < segs.length; i++) {
        if (stopped()) break;
        await sleep(segmentDelayMs(segs[i], delayBase));
        if (stopped()) break;
        void this.driver.setTyping?.(accountId, peerId, true).catch(() => {});
        deliver(segs[i]);
      }
      // 语音模式:文字之外,再把整条回复合成音频、当文件发一份。通道可配 TTS 模型/音色覆盖(缺省沿用「语音朗读」)。
      const cfg = this.settings();
      const base = resolveVoiceMessage(st.agentSlug);
      const voice = { ...base, model: cfg.ttsModelId || base.model, voice: cfg.ttsVoice || base.voice };
      if (voice.enabled && voice.wechat && this.driver.sendMedia && !stopped()) {
        if (voice.model) await this.sendVoiceFile(st, content, voice);
        else console.warn(`[${this.kind}-channel] 语音已开启但未配置 TTS 模型(设置→模型→语音朗读或通道语音模型),只发了文字。`);
      }
    } catch (e) {
      console.warn(`[${this.kind}-channel] deliverReply failed:`, e);
    } finally {
      done();
    }
  }

  /** 把整条回复合成音频、当**文件**发到通道(voice.wav)。失败静默(文字已发过,不影响主回复)。 */
  private async sendVoiceFile(
    st: RunState,
    text: string,
    cfg: { model: string; voice?: string; speed?: number; enabled: boolean; wechat: boolean },
  ): Promise<void> {
    try {
      const audio = await synthesizeVoiceWav(text, cfg); // WAV 字节
      if (st.stopped) return;
      const { accountId, peerId } = st.addr;
      const res = await this.driver.sendMedia?.(accountId, peerId, Buffer.from(audio), { kind: 'file', fileName: 'voice.wav' });
      if (!res?.ok) console.warn(`[${this.kind}-channel] 语音文件发送失败:`, res?.error);
    } catch (e: any) {
      console.warn(`[${this.kind}-channel] 语音文件合成/发送失败:`, e?.message || e);
    }
  }

  // ── typing 指示(run 期间周期重发「正在输入」,出回复时停止)──
  private startTyping(accountId: string, peerId: string, key: string): void {
    if (!this.driver.setTyping) return;
    const existing = this.typingTimers.get(key);
    if (existing) clearInterval(existing); // 多轮审批往返会重入 → 先清旧定时器避免泄漏
    const tick = (): void => { void this.driver.setTyping?.(accountId, peerId, true).catch(() => {}); };
    tick();
    this.typingTimers.set(key, setInterval(tick, 5_000));
  }
  private stopTyping(accountId: string, peerId: string, key: string): void {
    const t = this.typingTimers.get(key);
    if (t) { clearInterval(t); this.typingTimers.delete(key); }
    void this.driver.setTyping?.(accountId, peerId, false).catch(() => {});
  }
}
