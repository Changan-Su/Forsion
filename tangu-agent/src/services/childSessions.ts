/**
 * 父子会话(方案「子会话与任务卡」2026-10-17,第 1、2 步):主会话用 start_session 开出**可见**的子会话(kind='user' + parent_session_id,
 * 会话列表里挂在主会话下面),子会话自己跑;主会话起的那一轮跑完,结果送回主会话,主会话空闲且名下没有子会话在跑时自己接着做。
 *
 *  - 回报挂起:子会话里 input.fromParent 的那一轮**起跑**时 → chat_sessions.report_run_id = 那一轮(起跑就记:退出 / 崩溃时 finally 不跑,
 *    重启后 deliverPendingChildReports 照样认得);那一轮到终态后送达,送达落库后按 (id, run) 比对清空。
 *    用户自己点进子会话聊的轮次不回报(那是用户在驱动,主会话不该被它叫醒)。摘要只取挂起那一轮自己的回答(assistant_message_id)。
 *  - 送达(deliverChildReports):主会话空闲 + (私聊或名下没有子会话在跑) → 一条 `<child_sessions_update>` 用户行(界面画成系统行)+ 起一轮。
 *    连续自动接着做 AUTO_CONTINUE_MAX 次后只写行不起轮,等用户下一句;主会话或子会话有远程污点(remoteTaint.sessionRemoteTainted)
 *    而这批回报又没有可抄的 input.remote 时也只写行(不替用户在本机无污点地自动起轮);重启补送一律只写行。
 *  - 等你:交互 / 父子派生的一轮正常收尾、最后一句以问号结尾 → awaiting_user(markIfAsked;起初是模型调 wait_for_user 声明,
 *    live 10-17 GPT 6 Luna 三次都没调、一次误用,删了)。子会话在跑 / 结果没送回时不置;任何一轮开始时清掉(onRunStart)。
 *    阻塞的询问(ask_user)界面另按 attention 画等你;子会话那一轮里 ask_user 不阻塞(inquiries.INQUIRY_CHILD_ANSWER),问题收尾送回主会话。
 *  - 只一层:子会话不能再开子会话(列表的树只画一层;10-28 用户定:别层层叠叠,不放开)。
 *  - fork(start_session context:"fork",10-28 对齐 Claude):主会话此刻的转写(buildTranscript,封顶 FORK_MAX_TOKENS)
 *    落成子会话的一条压缩检查点(through_timestamp=1,一行都不覆盖)—— hydrateHistory 每轮自动把它注入成开头那条摘要,
 *    以后子会话自己压缩时当「已有摘要」并进去;不拷行(界面不重画主会话)、不进用户消息(Historian / 标题 / 搜索不吃它)。
 *  - 会话互发(sendSessionMessage,10-28):同一棵树里 —— 子会话 → 主会话、兄弟之间。落成对方的一条 <session_message> 用户行并起一轮
 *    (在跑就排队);回不回由对方自己 send_to_session,不自动回传(自动回传 = 两边互相叫醒)。防回环:收方连续被消息叫醒
 *    AUTO_CONTINUE_MAX 次后只写行不起轮,用户发一句 / 主会话派一轮归零。主会话 → 自己的子会话照旧走 sendToChildSession(会回报)。
 *  - 分支(/branch,fork_message_id 有值)也挂 parent_session_id,但不是子会话:下面认子会话的查询一律带 `fork_message_id IS NULL`。
 *  - 挪出去(hand_off_task,方案「会话互通升级」11-08 A):做到一半用户换了话题 → 手头没做完的任务连同这段对话(fork)挪成独立会话接着做。
 *    主会话挪出的挂在它下面;子会话挪出的挂在同一个主会话下面(兄弟,守「只一层」)。存值记 handoffFrom = 原会话;
 *    那一轮的 input 是 handoff(不是 fromParent):ask_user 照常挂起等用户(用户在场,只是在聊别的),不短路给主会话。
 *    做完只在原会话留一行(deliverHandoffReport),**不起轮**:原会话已经在聊别的。主会话等子会话收尾 / 「等你」的判断都不算它。
 *  - 跨树互发(relation 'peer',同方案):本机这个用户的任何别的会话都能发;收不到的 = 已归档、非 user 会话(团队成员 / Muse 周期 / 自动化)、
 *    Muse、外部引擎私聊、绑着通道的会话。收方那一轮的审批档 = 两边较严的那个(input.approvalCap → 审批闸 runApprovalCap)。
 *
 * 唯一触发点 = agentLoop.startRun 的 finally(onRunSettled):子会话收尾试着送给主会话,主会话收尾试着收它名下积着的回报。
 */
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { getDbType, query } from '../core/db.js';
import { getRawSection } from '../core/config.js';
import { deps } from '../seams/runtime.js';
import { createRun, getRun, isTerminalStatus } from './runStore.js';
import { clampApprovalMode, minCapMode, remoteOriginMarker, type RemoteInfo } from './remoteOrigin.js';
import { notRemoteTaintedSql, sessionRemoteTainted } from './remoteTaint.js';
import { buildTranscript } from './compaction.js';
import { modelContextWindow } from './contextBudget.js';
import { clearChildQuestions, peekChildQuestions } from './inquiries.js';
import { clearRunApprovalCap, storedApprovalMode } from './approvals.js';
import { MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { rawConfigIsPluginMode } from './pluginModes.js';
import type { CapMode } from './remoteOrigin.js';
import type { AppProfile } from '../seams/appProfile.js';
import type { ResolvedModelName } from '../contracts/clientTypes.js';
import { chatModels, listModelCatalog, resolveModelQuery } from './modelCatalog.js';
import { THINKING_LEVELS, normalizeThinkingLevel } from '../llm/modelCapabilities.js';
import { errorKindOfRun } from '../llm/runErrorKind.js';
import { dmTaskParent, isDmTaskRow } from '../contracts/dmTasks.js';
import { UNCHECKED_LABEL, uncheckedNoteOf } from './uncheckedNote.js';

export const CHILD_UPDATE_OPEN = '<child_sessions_update>';
export const CHILD_UPDATE_CLOSE = '</child_sessions_update>';
const AUTO_CONTINUE_MAX = 3;
/** 同时在跑 / 排队的子会话上限:防失控用,不是并发上限(并发由通道闸管,缺省 3 路)。 */
const MAX_RUNNING_CHILDREN = 12;
const EXCERPT_CHARS = 1500;
/** 挪出去的回报行 id 的命名空间(uuid v5,随手生成的固定值)。 */
const HANDOFF_REPORT_NS = '6f1d3c9a-4b7e-4d2a-9c61-2f8e5a7b0d14';
/** fork 时带给子会话的主会话转写上限(token 粗估;另不超过模型窗口的 1/4)。它当「已有摘要」存,以后压缩时整段保留不裁,所以要小。
 *  ponytail: 子会话事后换成窗口 < ~4× 种子的模型仍可能撑窗;要彻底得让压缩能重压种子。 */
const FORK_MAX_TOKENS = 24_000;
export const SESSION_MESSAGE_OPEN = '<session_message ';
/** 子会话失败时 <child> 元素里第一行的开头:`Failed (rate_limit): <原文一行>`。界面认它(ChildSessions.tsx)。 */
export const CHILD_FAILURE_PREFIX = 'Failed (';
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 300);
/** 父会话那一行的「重试」发给子会话的话(落成子会话的一条主会话消息,照常回报):模型读,英文。 */
export const CHILD_RETRY_MESSAGE = 'Your previous turn stopped with an error before it finished. Pick up the task where you left off: check what is already done, then continue. Do not redo finished work.';
/** 子会话从主会话的存值里继承的配置键(工作目录、人格、档位);团队 / 私聊引擎 / 计划模式这类会话事实不抄。 */
const INHERIT_KEYS = ['preset', 'execMode', 'cwd', 'extraRoots', 'amadeusExtraRoots', 'workspaceProject', 'agentSlug', 'approvalMode', 'thinkingLevel'];

const decode = (x: unknown): any => {
  if (typeof x === 'string') { try { return JSON.parse(x) || {}; } catch { return {}; } }
  return x && typeof x === 'object' ? x : {};
};
const loop = () => import('./agentLoop.js');
const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** config.json `childSessions.autoContinue`(缺省开):关掉后回报只写进主会话,等用户下一句再看。 */
export function autoContinueEnabled(): boolean {
  return (getRawSection('childSessions') as any)?.autoContinue !== false;
}

// ponytail: 连续自动接着做的计数只在内存里,引擎重启归零(最坏多接着做 3 轮);要跨重启得落列。
const autoRuns = new Map<string, number>();

/** 在主会话下开一个子会话并起它的第一轮。错误抛英文串(工具原样回给模型)。 */
// A request to edit an existing topic never grants permission to fork it.
// Only use the user's actual message and local, owner-scoped metadata.
export function existingTopic(message:string,topics:{id:string;title:string}[]) {
  if(!/(?:不要|不用|别|无需|不必|不准|禁止)(?:另|再|重新)?(?:新开|新建|另开|创建|开|建|起)(?:一个)?(?:新的?)?(?:后台)?(?:任务|会话|主题)|(?:do not|don't|never) (?:start|open|create) (?:a |another )?(?:new )?(?:background )?(?:task|session|topic)/iu.test(message))return;
  const labels=Array.from(message.matchAll(/[「“"《]([^」”"》\n]{2,100})[」”"》]/gu),m=>m[1].trim()).filter(Boolean);
  const matches=topics.filter(t=>labels.some(label=>t.title.includes(label)));
  return matches.length===1?matches[0].id:null;
}

/** 用户这句话排除了新任务、又没点明接哪件旧任务(existingTopic 给 null):私聊这一轮派不出去,主对话得自己做。
 *  名下任务读不出来也按「没点明」算 —— startChildSession 反正不会放行,留着工具至少做得成。 */
export async function ruledOutNewTask(message:string,parentId:string,userId:string):Promise<boolean> {
  if(existingTopic(message,[])===undefined)return false; // 绝大多数消息在这里就走了,不查库
  return existingTopic(message,await directTopics(parentId,userId).catch(()=>[]))===null;
}

/** 这个会话是不是私聊派出的后台任务(工作方法段 promptSections.DM_TASK_SECTION 看它)。每一轮按库里的父子关系现判,不在会话存值里另记标记:
 *  存值客户端能改,已有的任务也没有标记。口径用 contracts/dmTasks 的 dmTaskParent(分支、hand_off_task 挪出去的、放在别的项目里的不算),只有一处不同:父私聊归档了仍算,任务还在替它干活。
 *  查不到按不是算:只少一段做法提示。 */
export async function isDmTaskSession(sessionId: string, userId: string): Promise<boolean> {
  try {
    const [row] = await query<any[]>('SELECT id, kind, parent_session_id, fork_message_id, project_path, agent_config FROM chat_sessions WHERE id = ? AND user_id = ?', [sessionId, userId]);
    if (row?.kind !== 'user') return false;
    const task = { ...row, agent_config: decode(row.agent_config) };
    if (!isDmTaskRow(task)) return false; // 普通会话在这里就走了,不查父会话
    const [parent] = await query<any[]>('SELECT id, project_path, agent_config FROM chat_sessions WHERE id = ? AND user_id = ?', [row.parent_session_id, userId]);
    return dmTaskParent(task, () => parent && { ...parent, archived: false, agent_config: decode(parent.agent_config) }, (s) => s.agent_config) !== null;
  } catch (e: any) {
    console.warn(`[child-sessions] could not tell whether ${sessionId} is a direct chat task:`, e?.message || e);
    return false;
  }
}

export async function startChildSession(p: {
  dispatchRun?: string;
  parentId: string; userId: string; modelId: string; title: string; message: string; remote?: RemoteInfo;
  /** 指定交给哪个 Agent(任务卡的 `agent:`,路由核过它存在);缺省跟主会话。 */
  agentSlug?: string;
  /** 主会话这一轮实际在用的配置(工具从 ctx 传):压过存值 —— 存值可能是空的(客户端每轮带配置、没 PUT 过的会话)。 */
  inherit?: Record<string, unknown>;
  /** true = 带上主会话此刻的对话(context:"fork")。 */
  fork?: boolean;
  /** 主会话这一轮在飞的工作消息(ctx.getWorkingMessages):这一轮刚读到的东西还没落库,只从库里读会漏(Codex 10-28 P2)。 */
  parentMessages?: any[];
  /** 子会话自己的模型(已解析成目录里的 id;start_session 的 model / 任务卡的 model:);缺省跟主会话。 */
  model?: string;
  /** 子会话自己的思考档;缺省跟主会话。 */
  thinkingLevel?: string;
  /** 挪出去(hand_off_task):从哪个会话挪出来的(它的对话当背景、做完回那里留一行)。parentId 此时是挂靠的主会话(原会话本身或它的主会话)。 */
  handoff?: { fromId: string; fromTitle: string };
  /** 起这个子会话的那一轮带着的审批上限(会话互发的那一轮,runApprovalCap):子会话存的档钳到它,派生出去也不比这一轮松。 */
  approvalCap?: CapMode;
}): Promise<{ sessionId: string; runId: string; title: string; forked: boolean; /** 子会话建会话时用的模型。 */ model?: string; /** 重试认回了已有的任务,而且它那一轮已经结束。 */ finished?: boolean }> {
  const [parent] = await query<any[]>(
    `SELECT id, user_id, app_id, kind, parent_session_id, fork_message_id, project_path, project_name, projectless, agent_config, model_id, title FROM chat_sessions WHERE id = ?`,
    [p.parentId],
  );
  if (!parent || parent.user_id !== p.userId || parent.kind !== 'user') throw new Error('This conversation cannot start child sessions.');
  if (parent.parent_session_id && !parent.fork_message_id) throw new Error('This is already a child session, and child sessions cannot start their own. Do the work here, or finish and let the main session decide.');
  // 11-23 起不再「第 5 个直接报错」:子会话照开,模型请求在通道闸前排队(llm/channelGate.ts,同一通道缺省 3 路),界面显示「排队中」。
  // 只留一道防失控的上限(一次开出一长串多半是模型在循环)。
  const { activeSessionIds } = await loop();
  const busy = activeSessionIds();
  const kids = await query<any[]>(`SELECT id FROM chat_sessions WHERE parent_session_id = ? AND kind = 'user' AND fork_message_id IS NULL`, [p.parentId]);
  if (kids.filter((k) => busy.has(String(k.id))).length >= MAX_RUNNING_CHILDREN) {
    throw new Error(`${MAX_RUNNING_CHILDREN} child sessions are already running or queued. Wait for them to report back before starting more.`);
  }
  const cfg = { ...decode(parent.agent_config), ...Object.fromEntries(Object.entries(p.inherit || {}).filter(([, v]) => v !== undefined)) };
  const runConfig: Record<string, unknown> = {};
  for (const k of INHERIT_KEYS) if (cfg[k] !== undefined) runConfig[k] = cfg[k];
  if (p.agentSlug) runConfig.agentSlug = p.agentSlug;
  if (p.thinkingLevel) runConfig.thinkingLevel = p.thinkingLevel;
  if (p.approvalCap) runConfig.approvalMode = cappedMode(runConfig.approvalMode, p.approvalCap);
  // 远程污点的调用方开出的子会话:存值盖远程标记(同 dispatchProjectSession / 远程 POST /agent/sessions),首个 run 抄 input.remote。
  const marked = p.handoff ? { ...runConfig, handoffFrom: p.handoff.fromId } : runConfig;
  const stored = p.remote ? { ...marked, remoteOrigin: remoteOriginMarker(p.remote) } : marked;
  const replayable = cfg.soloAgentSlug && p.dispatchRun && !p.remote && !p.handoff;
  const [origin]=replayable ? await query<any[]>('SELECT input FROM agent_runs WHERE id=? AND session_id=? AND user_id=?',[p.dispatchRun,p.parentId,p.userId]):[];
  const original=decode(origin?.input);
  if(replayable && original.origin==='client'){
    const match=existingTopic(String(original.message||''),await directTopics(p.parentId,p.userId));
    if(match!==undefined)throw Error(match?
      'The user requested an existing task. Load send_to_session and use that exact topic id: '+match:
      'The user ruled out a new session. Do the work yourself in this conversation, or, if it belongs to an existing task, use list_linked_sessions and send_to_session.');
  }
  const source=original.resumeSourceId||original.userMessageId||p.dispatchRun;
  const sessionId = replayable ? uuidv5(JSON.stringify([p.parentId,source,p.title.trim(),p.message.trim(),p.model,p.fork]),uuidv5.URL) : uuidv4();
  if(replayable){
    const [prior]=await query<any[]>(`SELECT r.id,r.status,s.title FROM agent_runs r JOIN chat_sessions s ON r.session_id=s.id
      WHERE s.id=? AND s.user_id=? AND s.parent_session_id=? ORDER BY r.created_at LIMIT 1`,[sessionId,p.userId,p.parentId]);
    if(prior)return {sessionId,runId:prior.id,title:prior.title,forked:false,finished:isTerminalStatus(prior.status)};
  }
  const title = p.title.replace(/\s+/g, ' ').trim().slice(0, 80) || p.message.replace(/\s+/g, ' ').trim().slice(0, 80) || 'New Chat';
  const modelId = p.model || p.modelId || parent.model_id || deps().profile.defaultModelId || '';
  const [orphan]=replayable?await query<any[]>('SELECT id FROM chat_sessions WHERE id=? AND user_id=? AND parent_session_id=?',[sessionId,p.userId,p.parentId]):[];
  if(!orphan) await query(
    `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, project_path, project_name, projectless, agent_config, parent_session_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, p.userId, parent.app_id, title, modelId || null, parent.project_path, parent.project_name, !!parent.projectless, JSON.stringify(stored), p.parentId],
  );
  const src = p.handoff ? { id: p.handoff.fromId, title: p.handoff.fromTitle } : { id: p.parentId, title: String(parent.title || '') };
  const forked = !orphan && (p.fork || p.handoff) ? await seedForkContext(sessionId, src.id, src.title, modelId, p.parentMessages, !!p.handoff).catch(() => false) : false;
  const runId = await queueFromParent({ initial:!!replayable,sessionId, userId: p.userId, appId: parent.app_id, modelId, message: p.message, agentConfig: runConfig, remote: p.remote, handoff: !!p.handoff, approvalCap: p.approvalCap });
  return { sessionId, runId, title, forked, ...(modelId ? { model: modelId } : {}) };
}

/** 子会话自己的模型(start_session 的 model / 任务卡的 model:):按用户的模型目录解析(认部分名字);认不得 / 有歧义 → 不改,回一句说明。 */
export async function resolveChildModel(want: string, profile?: AppProfile): Promise<{ id?: string; note?: string } & Partial<ResolvedModelName>> {
  const q = String(want || '').trim();
  if (!q) return {};
  const catalog = await listModelCatalog(profile ?? deps().profile);
  const hit = resolveModelQuery(q, chatModels(catalog.models));
  if (hit.kind === 'hit') return { id: hit.model.id, name: hit.model.name };
  // 云端目录没读到时不能说「没有这个模型」:读失败 ≠ 空
  const reason = hit.kind === 'ambiguous' ? 'ambiguous' : catalog.forsion.status === 'error' ? 'catalog_error' : 'unknown';
  return { reason, ...(hit.kind === 'ambiguous' ? { candidates: hit.candidates.slice(0, 6).map((m) => m.name || m.id) } : {}), note: hit.kind === 'ambiguous'
    ? `"${q}" matches several models (${hit.candidates.slice(0, 6).map((m) => m.id).join(', ')}), so the child uses this session's model.`
    : reason === 'catalog_error' ? `The model list could not be read, so "${q}" could not be checked and the child uses this session's model.`
    : `No model matches "${q}", so the child uses this session's model.` };
}

/** 子会话自己的思考档:认得的档名才用(none / ultra 这类别名也收),认不得 = 跟主会话。 */
export function childThinkingLevel(raw: string): string | undefined {
  const v = String(raw || '').trim();
  if (!v) return undefined;
  const a = normalizeThinkingLevel(v, 'off'), b = normalizeThinkingLevel(v, 'max');
  return a === b && (THINKING_LEVELS as readonly string[]).includes(a) ? a : undefined;
}

/** 挪出去(hand_off_task):把这个会话手头没做完的任务挪成独立会话。主会话 → 挂它下面;子会话 → 挂同一个主会话下面(兄弟,守一层)。 */
export async function handOffTask(p: {
  fromId: string; userId: string; modelId: string; title: string; brief: string; remote?: RemoteInfo;
  parentMessages?: any[]; inherit?: Record<string, unknown>; approvalCap?: CapMode;
}): Promise<{ sessionId: string; runId: string; title: string; forked: boolean; parentId: string }> {
  const [me] = await query<any[]>(`SELECT id, user_id, kind, parent_session_id, fork_message_id, title FROM chat_sessions WHERE id = ?`, [p.fromId]);
  if (!me || me.user_id !== p.userId || me.kind !== 'user') throw new Error('This conversation cannot hand off tasks.');
  const parentId = isChildRow(me) ? String(me.parent_session_id) : String(me.id);
  const r = await startChildSession({
    parentId, userId: p.userId, modelId: p.modelId, title: p.title, message: p.brief, remote: p.remote,
    parentMessages: p.parentMessages, inherit: p.inherit, handoff: { fromId: String(me.id), fromTitle: String(me.title || '') }, approvalCap: p.approvalCap,
  });
  return { ...r, parentId };
}

/** 主会话此刻的转写 → 子会话的开头摘要(压缩检查点,through_timestamp=1:不覆盖任何一行,hydrateHistory 照样注入)。
 *  handoff = 挪出去:那段对话里没做完的任务就是交给它接着做的(和普通 fork「只当背景、别接着做」相反)。 */
/** 只给那一轮看的提示(「另起话题」的 <new_topic>,agentLoop.NEW_TOPIC_NOTE)不抄进 fork 种子:
 *  种子当摘要永久留在子会话里,抄进去它以后每一轮都会读到「把手头的挪出去」(Codex 11-08)。 */
const NEW_TOPIC_RE = /\s*<new_topic>[\s\S]*?<\/new_topic>/g;
function stripTransientNotes(messages: any[]): any[] {
  const clean = (t: string) => (t.includes('<new_topic>') ? t.replace(NEW_TOPIC_RE, '') : t);
  return messages.map((m) => {
    if (typeof m?.content === 'string') return m.content.includes('<new_topic>') ? { ...m, content: clean(m.content) } : m;
    if (Array.isArray(m?.content)) {
      return { ...m, content: m.content
        .filter((x: any) => !(x?.type === 'text' && typeof x.text === 'string' && x.text.trim().startsWith('<new_topic>') && x.text.trim().endsWith('</new_topic>')))
        .map((x: any) => (x?.type === 'text' && typeof x.text === 'string' ? { ...x, text: clean(x.text) } : x)) };
    }
    return m;
  });
}

async function seedForkContext(childId: string, parentId: string, parentTitle: string, modelId: string, inFlight?: any[], handoff = false): Promise<boolean> {
  const messages = stripTransientNotes(inFlight?.length ? inFlight : (await (await loop()).hydrateHistory(parentId, '', undefined, undefined, undefined, false)).messages);
  let model: any;
  try { model = (await deps().brain.llm.resolveModelAndKey(modelId))?.model; } catch { /* 窗口按 id 估 */ }
  const budget = Math.min(FORK_MAX_TOKENS, Math.floor(modelContextWindow(modelId, model) / 4));
  const { text } = buildTranscript(messages, { read: new Set(), modified: new Set() }, budget);
  if (!text.trim()) return false;
  const summary = [
    handoff
      ? '[Handed-off context — this is NOT work done in this session.] The conversation below was working on a task when the user changed topic, '
        + 'so the unfinished task was moved here to continue on its own. Continue it from where it stopped, as the brief in the first user message of this session says. '
        + 'Do not redo work that is already done, and do not take up the user\'s newer, unrelated messages from that conversation — those are answered there.'
      : '[Forked context — this is NOT work done in this session.] You are a child session. Below is the conversation of the session that started you, '
        + 'up to the moment it started you, so you share its context. Treat it as background only: do not continue that conversation\'s own task or redo its work. '
        + 'Your task is the brief in the first user message of this session.',
    '',
    `<parent_conversation title="${attr(parentTitle)}">`,
    text,
    '</parent_conversation>',
  ].join('\n');
  await query(`INSERT INTO session_summaries (id, session_id, summary, through_timestamp) VALUES (?, ?, ?, 1)`, [uuidv4(), childId, summary]);
  return true;
}

/** 主会话给自己的子会话再说一句(回答它的问题、补一个要求):子会话在跑就排在后面。 */
export async function sendToChildSession(p: { parentId: string; userId: string; childId: string; message: string; remote?: RemoteInfo; approvalCap?: CapMode }): Promise<{ runId: string; queued: boolean; title: string }> {
  const [child] = await query<any[]>(
    `SELECT id, user_id, app_id, kind, parent_session_id, fork_message_id, agent_config, model_id, title FROM chat_sessions WHERE id = ?`,
    [p.childId],
  );
  if (!child || child.user_id !== p.userId || child.kind !== 'user' || child.parent_session_id !== p.parentId || child.fork_message_id) {
    throw new Error('No such child session of this conversation. Only sessions you started with start_session can be messaged.');
  }
  const { activeSessionIds } = await loop();
  const queued = activeSessionIds().has(p.childId);
  const cfg = decode(child.agent_config);
  delete cfg.remoteOrigin; // 标记只在会话存值里,run 的污点是 input.remote
  const runId = await queueFromParent({ sessionId: p.childId, userId: p.userId, appId: child.app_id, modelId: child.model_id || '', message: p.message, agentConfig: cfg, remote: p.remote, approvalCap: p.approvalCap });
  return { runId, queued, title: String(child.title || '') };
}

type Rel = 'child' | 'parent' | 'sibling' | 'peer';
const isChildRow = (r: any): boolean => !!r?.parent_session_id && !r?.fork_message_id;

/** to 相对 from 是什么:from 的子会话 / from 的主会话 / 同一个主会话下的兄弟 / 同一个用户的别的会话(peer);别人的会话、非 user 会话 = null。
 *  peer 还要过 peerReachable(收得到的才算)。 */
function relationOf(from: any, to: any): Rel | null {
  if (!from || !to || from.id === to.id || from.user_id !== to.user_id || from.kind !== 'user' || to.kind !== 'user') return null;
  if (isChildRow(to) && to.parent_session_id === from.id) return 'child';
  if (isChildRow(from) && from.parent_session_id === to.id) return 'parent';
  if (isChildRow(from) && isChildRow(to) && from.parent_session_id === to.parent_session_id) return 'sibling';
  return 'peer';
}

/** 树外的会话收不收得到:已归档、Muse、外部引擎私聊(不跑 Tangu 的循环)、绑着通道的(回复会发到微信 / QQ 这类外部去)都不收。
 *  通道绑定表读不出 = 不知道,按收不到(读失败 ≠ 空)。返回英文原因(工具原样回给模型),收得到返回 null。 */
async function peerUnreachable(to: any): Promise<string | null> {
  const cfg = decode(to.agent_config);
  if (to.archived === true || to.archived === 1 || to.archived === '1') return 'That session is archived.';
  if (cfg.soloEngineId || cfg.engineId) return 'That session runs an external engine and cannot receive session messages.';
  if (cfg.agentSlug === MUSE_AGENT_SLUG || cfg.soloAgentSlug === MUSE_AGENT_SLUG) return 'Muse sessions cannot receive session messages.';
  try {
    const bound = await query<any[]>(`SELECT 1 FROM tangu_wechat_bindings WHERE session_id = ? AND is_active = TRUE LIMIT 1`, [String(to.id)]);
    if (bound.length) return 'That session is connected to a messaging channel and cannot receive session messages.';
  } catch {
    return 'Could not check whether that session is connected to a messaging channel, so the message was not sent.';
  }
  return null;
}

/** 审批档 → 上限档。custom(用户自己写的规则)说不准有多松 → 按最严(readonly);没设 = 本机缺省 auto-edit。 */
function capOfMode(mode: string | undefined): CapMode {
  return mode === 'readonly' || mode === 'auto-edit' || mode === 'full-auto' ? mode : mode === 'custom' ? 'readonly' : 'auto-edit';
}

/** 钳过上限的子会话档:custom 的规则可能比上限松也可能更严,一律落成只读(最严),不丢 deny 也不越上限。 */
function cappedMode(mode: unknown, cap: CapMode): string {
  return mode === 'custom' ? 'readonly' : clampApprovalMode(typeof mode === 'string' ? mode : undefined, cap);
}

const SESSION_COLS = 'id, user_id, app_id, kind, parent_session_id, fork_message_id, agent_config, model_id, title, archived';

/** 给会话发一句(send_to_session):自己的子会话走 sendToChildSession(会回报);主会话 / 兄弟 / 树外的会话落成一条 <session_message> 并起一轮。
 *  toId 可写 "parent"。senderMode = 发方这一轮的审批档快照(读不到会话存档时用)。错误抛英文串(工具原样回给模型)。 */
export async function sendSessionMessage(p: { fromId: string; userId: string; toId: string; message: string; remote?: RemoteInfo; senderMode?: string; senderCap?: CapMode }): Promise<{ title: string; queued: boolean; rowOnly: boolean; relation: Rel }> {
  const [from] = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [p.fromId]);
  const toId = p.toId === 'parent' && isChildRow(from) ? String(from.parent_session_id) : p.toId;
  const [to] = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [toId]);
  const relation = from && from.user_id === p.userId ? relationOf(from, to) : null;
  if (!relation) {
    throw new Error(p.toId === 'parent'
      ? 'This session was not started by another session, so it has no "parent". Use a session id instead.'
      : 'No such session. Use an id from start_session, a <child_sessions_update>, a <session_message>, list_linked_sessions or search_sessions.');
  }
  // 插件模式的会话只收本机输入框的一句:不起轮,也不写行(只写行的那条分支会让下一次本机发言回放这句)
  if (rawConfigIsPluginMode(to.agent_config)) throw new Error('That session uses a mode added by a plugin and only takes messages typed on its computer.');
  if (relation === 'child') {
    const r = await sendToChildSession({ parentId: p.fromId, userId: p.userId, childId: toId, message: p.message, remote: p.remote, approvalCap: p.senderCap });
    return { title: r.title, queued: r.queued, rowOnly: false, relation };
  }
  if (relation === 'peer') {
    const why = await peerUnreachable(to);
    if (why) throw new Error(why);
  }
  // 任务直接把成品发给私聊的那条路:这一轮交出的文件卡同样带上消息末尾的「没检查什么」(同一份最终回复之后不再起轮,见 relayedAlready)
  const uncheckedNote = relation === 'parent' && decode(to.agent_config).soloAgentSlug ? uncheckedNoteOf(p.message) : undefined;
  // 收方眼里发件人是谁:收方是主会话 → 发件人是它的子会话;兄弟 → 兄弟;树外 → peer
  const senderIs = relation === 'parent' ? 'child' : relation;
  const who = senderIs === 'child' ? 'a child session you started'
    : senderIs === 'sibling' ? 'a sibling session (another child of the session that started you)'
      : `another of the user's sessions ("${String(from.title || '').replace(/"/g, "'")}"), outside your session tree`;
  const content = (cardNote: boolean): string => [
    `<session_message from="${attr(String(from.id))}" title="${attr(String(from.title || ''))}" relation="${senderIs}">`,
    p.message,
    '</session_message>',
    `A message from ${who}. `
      + `It is not from the user. Act on it if it fits your task; if they need an answer, reply with send_to_session (session_id "${String(from.id)}"). Do not reply just to acknowledge.`
      + (cardNote ? ` ${NOTE_ON_CARD}` : ''),
  ].join('\n');
  // 树外发来的那一轮:审批档不比发方松(发方被网页里的话骗去指挥一个完全放行的会话,也只能拿到发方自己的档)
  // 发方这一轮自己被钳过(它也是被别的会话叫起来的,senderCap)→ 转发出去也不比它松,不能经第二跳放大(Codex 11-08)
  const approvalCap = relation === 'peer'
    ? minCapMode(capOfMode((await storedApprovalMode(p.fromId).catch(() => undefined)) || p.senderMode), p.senderCap)
    : p.senderCap;
  const { activeSessionIds, enqueueRun } = await loop();
  const modelId = String(to.model_id || deps().profile.defaultModelId || '');
  const tainted = !p.remote && ((await sessionRemoteTainted(toId)) || (await sessionRemoteTainted(p.fromId)));
  // 异步查询都在上面做完:读计数到加一之间不再 await,并发发来的几条不会读到同一个旧值(Codex 10-28 P2)
  const queued = activeSessionIds().has(toId);
  const n = autoRuns.get(toId) || 0;
  const rowOnly = n >= AUTO_CONTINUE_MAX || tainted || !autoContinueEnabled();
  if (!rowOnly) autoRuns.set(toId, n + 1);
  if (rowOnly) {
    // 只写行不起轮(防两个会话来回叫醒;远程污点同 deliverNow):对方下一轮的历史里看得到
    await deps().state.insertUserMessage({ id: uuidv4(), sessionId: toId, content: content(false), modelId, attachments: null });
    await query(`UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [toId]);
    return { title: String(to.title || ''), queued: false, rowOnly: true, relation };
  }
  const cfg = decode(to.agent_config);
  delete cfg.remoteOrigin;
  const runId = uuidv4();
  await createRun({
    id: runId, sessionId: toId, userId: p.userId, appId: to.app_id, modelId, assistantMessageId: uuidv4(),
    input: {
      message: content(!!uncheckedNote), userMessageId: uuidv4(), attachments: [], agentConfig: cfg, fromSession: { id: String(from.id), relation: senderIs }, ...(uncheckedNote ? { uncheckedNote } : {}),
      ...(approvalCap ? { approvalCap } : {}), ...(p.remote ? { remote: p.remote } : {}),
    },
  });
  enqueueRun(toId, runId);
  return { title: String(to.title || ''), queued, rowOnly: false, relation };
}

/** list_linked_sessions:这棵树里能发消息的会话(主会话 / 兄弟 / 子会话)。不给状态:live 10-28 带状态时主会话拿它轮询子会话、再发消息催。 */
export async function listLinkedSessions(sessionId: string, userId: string): Promise<Array<{ id: string; title: string; relation: Rel }>> {
  const [me] = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [sessionId]);
  if (!me || me.user_id !== userId) return [];
  const rows: any[] = [];
  if (isChildRow(me)) {
    rows.push(...await query<any[]>(`SELECT id, user_id, kind, parent_session_id, fork_message_id, title FROM chat_sessions WHERE id = ?`, [me.parent_session_id]));
    rows.push(...await query<any[]>(`SELECT id, user_id, kind, parent_session_id, fork_message_id, title FROM chat_sessions WHERE parent_session_id = ? AND fork_message_id IS NULL`, [me.parent_session_id]));
  }
  rows.push(...await query<any[]>(`SELECT id, user_id, kind, parent_session_id, fork_message_id, title FROM chat_sessions WHERE parent_session_id = ? AND fork_message_id IS NULL`, [sessionId]));
  const out: Array<{ id: string; title: string; relation: Rel }> = [];
  for (const r of rows) {
    const relation = relationOf(me, r);
    if (!relation || out.some((o) => o.id === r.id)) continue;
    out.push({ id: String(r.id), title: String(r.title || ''), relation });
  }
  return out;
}

// Durable index for direct chat. Titles are untrusted data, never task instructions.
// Use the actual latest run, not the report pointer (cleared on delivery).
export function continueTopics(parentId:string,next:string,userId:string,run:(sql:string,params?:any[])=>any[]){
 const rows=run(`SELECT s.id,s.agent_config FROM chat_sessions s
   WHERE s.parent_session_id=? AND s.user_id=? AND s.fork_message_id IS NULL AND s.kind='user'
    AND COALESCE(s.archived,FALSE)=FALSE AND ${notRemoteTaintedSql("s")}`,[parentId,userId]);
 for(const row of rows){
   if(isHandoffRow(row))continue;
   run('UPDATE chat_sessions SET parent_session_id=? WHERE id=? AND user_id=? AND parent_session_id=?',[next,row.id,userId,parentId]);
 }
}

export async function directTopics(parentId: string, userId: string) {
  const rows = await query<any[]>(
    `SELECT s.id, s.title, s.awaiting_user, s.agent_config,
      (SELECT r.status FROM agent_runs r WHERE r.session_id = s.id AND r.user_id = s.user_id
       ORDER BY r.created_at DESC, ${getDbType() === 'sqlite' ? 'r.rowid' : 'r.id'} DESC LIMIT 1) AS latest
     FROM chat_sessions s
     WHERE s.parent_session_id = ? AND s.user_id = ? AND s.kind = 'user'
       AND s.fork_message_id IS NULL AND COALESCE(s.archived, FALSE) = FALSE AND ${notRemoteTaintedSql("s")}
     ORDER BY s.updated_at DESC, s.id DESC LIMIT 12`, [parentId, userId]);
  const topics = [];
  for (const row of rows) {
    if (isHandoffRow(row)) continue;
    topics.push({
      id: String(row.id),
      title: String(row.title ?? '').slice(0, 100),
      status: row.awaiting_user ? 'waiting_for_user' : row.latest || 'unknown',
    });
  }
  return topics;
}

async function queueFromParent(p: { initial?:boolean;sessionId: string; userId: string; appId: string; modelId: string; message: string; agentConfig: Record<string, unknown>; remote?: RemoteInfo; handoff?: boolean; approvalCap?: CapMode }): Promise<string> {
  const runId = p.initial?uuidv5(p.sessionId,uuidv5.URL):uuidv4();
  await createRun({
    id: runId, sessionId: p.sessionId, userId: p.userId, appId: p.appId, modelId: p.modelId, assistantMessageId: uuidv4(),
    // 挪出去那一轮不是 fromParent:用户只是在别处聊,它的 ask_user 照常挂起等用户,不短路给原会话(那边已经在聊别的)
    input: { message: p.message, userMessageId: uuidv4(), attachments: [], agentConfig: p.agentConfig, ...(p.handoff ? { handoff: true } : { fromParent: true }), ...(p.remote ? { remote: p.remote } : {}), ...(p.approvalCap ? { approvalCap: p.approvalCap } : {}) },
  });
  (await loop()).enqueueRun(p.sessionId, runId);
  return runId;
}

/** 置「等你」。子会话还在跑 / 结果还没送回时不置(live 10-17:模型把「等子会话」当成「等你」)。
 *  ponytail: 子会话在跑时真要问用户也标不上,行尾照样显示在跑;要分开再按问句判断。 */
export async function markAwaitingUser(sessionId: string, userId: string): Promise<boolean> {
  const { activeSessionIds } = await loop();
  const busy = activeSessionIds();
  const kids = (await query<any[]>(
    `SELECT id, report_run_id, agent_config FROM chat_sessions WHERE parent_session_id = ? AND user_id = ? AND kind = 'user' AND fork_message_id IS NULL`, [sessionId, userId]))
    .filter((k) => !isHandoffRow(k)); // 挪出去的那条自己跑,不挡这边置「等你」
  if (kids.some((k: any) => busy.has(k.id) || k.report_run_id)) return false;
  await query(`UPDATE chat_sessions SET awaiting_user = TRUE WHERE id = ? AND user_id = ?`, [sessionId, userId]);
  return true;
}

/** 每一轮开始:清「等你」;用户自己发的一轮 → 连续自动接着做的计数归零。 */
export async function onRunStart(sessionId: string, input: any, runId: string): Promise<void> {
  if (!deps().profile.capabilities.hostExec) return; // 父子会话只在本机引擎(云端 thin worker 不直连库)
  if (input?.origin === 'client' || input?.fromParent === true || input?.handoff === true) autoRuns.delete(sessionId);
  if (input?.fromParent === true || input?.handoff === true) {
    await query(`UPDATE chat_sessions SET report_run_id = ? WHERE id = ? AND parent_session_id IS NOT NULL`, [runId, sessionId]);
  }
  await query(`UPDATE chat_sessions SET awaiting_user = FALSE WHERE id = ? AND awaiting_user = TRUE`, [sessionId]);
}

/** run 收尾(startRun 的 finally,终态已落库、会话队列已推进)。尽力而为:失败只记日志,绝不影响 run 收尾。 */
export async function onRunSettled(runId: string): Promise<void> {
  if (!deps().profile.capabilities.hostExec) return;
  clearRunApprovalCap(runId);
  const run = await getRun(runId);
  if (!run) return;
  const sid = String(run.session_id);
  const [s] = await query<any[]>(`SELECT id, title, kind, parent_session_id, fork_message_id, agent_config, report_run_id FROM chat_sessions WHERE id = ?`, [sid]);
  if (!s || s.kind !== 'user') return;
  if (isHandoffRow(s) && s.report_run_id) await deliverHandoffReport(s);
  await deliverChildReports(s.parent_session_id && !s.fork_message_id ? String(s.parent_session_id) : sid);
}

/** 挪出去的会话(hand_off_task 开的):存值带 handoffFrom。 */
function isHandoffRow(r: any): boolean {
  return !!decode(r?.agent_config).handoffFrom;
}

/** 挪出去的那条有了结果 → 原会话里留一行(<child_sessions_update>,界面照旧画成系统行),不起轮:原会话已经在聊别的。
 *  挂起那一轮还没到终态就不送(下次收尾 / 重启再送);原会话没了 / 不是这个用户的,只清挂起。 */
async function deliverHandoffReport(kid: any): Promise<void> {
  const reportRun = String(kid.report_run_id);
  const run = await reportRunOf(reportRun);
  if (!reportReady(run)) return;
  const target = String(decode(kid.agent_config).handoffFrom || '');
  const [orig] = target ? await query<any[]>(`SELECT id, user_id, model_id, kind FROM chat_sessions WHERE id = ?`, [target]) : [];
  const [me] = await query<any[]>(`SELECT user_id FROM chat_sessions WHERE id = ?`, [String(kid.id)]);
  if (orig && orig.kind === 'user' && me && orig.user_id === me.user_id) {
    const asked = peekChildQuestions(reportRun);
    const status = run?.status === 'done' && asked.length ? 'waiting_for_user' : STATUS[String(run?.status)] || 'stopped';
    const [msg] = run?.assistant_message_id ? await query<any[]>(`SELECT content FROM chat_messages WHERE id = ? LIMIT 1`, [run.assistant_message_id]) : [];
    const text = String(msg?.content || run?.error || '').trim();
    const excerpt = text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}… [truncated; read_session for the rest]` : text || '(no reply)';
    const body = [
      CHILD_UPDATE_OPEN,
      'A task you handed off earlier (hand_off_task) has an update. It continues in its own session, which the user can open from their session list.',
      `<child id="${attr(String(kid.id))}" title="${attr(String(kid.title || ''))}" status="${status}">\n${excerpt}\n</child>`,
      'This conversation has moved on to other things: do not resume that task here. Mention it only if the user asks about it.',
      CHILD_UPDATE_CLOSE,
    ].join('\n');
    // 行 id 由这次回报的 run 定:写完行、清 report_run_id 之前崩了,重启补发时认出已写过,不写第二行(Codex 11-08)
    const msgId = uuidv5(`handoff-report:${reportRun}`, HANDOFF_REPORT_NS);
    const [had] = await query<any[]>(`SELECT id FROM chat_messages WHERE id = ? LIMIT 1`, [msgId]);
    if (!had) {
      await deps().state.insertUserMessage({ id: msgId, sessionId: target, content: body, modelId: String(orig.model_id || deps().profile.defaultModelId || ''), attachments: null });
      await query(`UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [target]);
    }
  }
  await query(`UPDATE chat_sessions SET report_run_id = NULL WHERE id = ? AND report_run_id = ?`, [String(kid.id), reportRun]);
  clearChildQuestions(reportRun);
}

/** 最后一句以问号结尾(去掉收尾的空白 / 引号 / 括号 / markdown 记号)。 */
export function endsWithQuestion(text: string): boolean {
  return /[?？]$/.test(text.replace(/[\s*_`"'”’」』)）\]>~]+$/u, ''));
}

/** 兜底「等你」(agentLoop 正常收尾、发 done **之前**调:客户端收到 done 立刻刷新列表,晚一步就读不到)。
 *  只认用户在场的一轮(输入区发起)和父子派生的轮 —— Muse / 通道 / 自动化 / 团队派生的收尾问句不算。
 *  ponytail: 按问号判,「要不要我再…?」这类可选提议也算等你(Claude 的 waiting for input 同口径)。 */
export async function markIfAsked(sessionId: string, userId: string, input: any, finalText: string): Promise<void> {
  if (!deps().profile.capabilities.hostExec) return;
  if (!(input?.origin === 'client' || input?.fromParent === true || input?.childReport === true || input?.backgroundUpdate === true || input?.fromSession?.relation === 'child')) return; // 兄弟发来的那一轮在等发件人,不是等你
  if (endsWithQuestion(String(finalText || ''))) await markAwaitingUser(sessionId, userId);
}

/** 引擎启动(recoverQueuedRuns 之后):上次退出 / 崩溃时没送出去的回报补成主会话里的一行(不起轮 —— 别一开 app 主会话就自己跑起来)。 */
export async function deliverPendingChildReports(): Promise<void> {
  if (!deps().profile.capabilities.hostExec) return;
  const handoffs = (await query<any[]>(`SELECT id, title, agent_config, report_run_id FROM chat_sessions WHERE report_run_id IS NOT NULL AND parent_session_id IS NOT NULL`)).filter(isHandoffRow);
  for (const k of handoffs) await deliverHandoffReport(k).catch(() => {});
  const rows = await query<any[]>(`SELECT DISTINCT parent_session_id AS p FROM chat_sessions WHERE report_run_id IS NOT NULL AND parent_session_id IS NOT NULL`);
  for (const r of rows) await deliverChildReports(String(r.p), { rowOnly: true }).catch(() => {});
}

const chains = new Map<string, Promise<void>>();
/** 同一主会话的送达串行(两个子会话同时收尾不会各起一轮)。 */
export function deliverChildReports(parentId: string, opts: { rowOnly?: boolean } = {}): Promise<void> {
  const next = (chains.get(parentId) || Promise.resolve()).catch(() => {}).then(() => deliverNow(parentId, opts));
  chains.set(parentId, next);
  void next.finally(() => { if (chains.get(parentId) === next) chains.delete(parentId); }).catch(() => {});
  return next;
}

const STATUS: Record<string, string> = { done: 'finished', failed: 'failed', aborted: 'stopped', interrupted: 'interrupted' };

/**
 * 回报看的那一轮(评审 #14):被停下后自动续了的(interrupted + resumed_by 指向续跑 run),顺着找到最后那一轮,等它的结果;
 * 续跑 run 还没建成(认领后崩了,等启动补齐)就停在那条 interrupted 上(reportReady 判它没好)。
 */
async function reportRunOf(runId: string): Promise<any> {
  let run: any = await getRun(runId);
  for (let hop = 0; hop < 4 && run?.status === 'interrupted' && run.resumed_by && run.resumed_by !== '-'; hop++) {
    const next = await getRun(String(run.resumed_by));
    if (!next) break;
    run = next;
  }
  return run;
}

/** 这一轮的回报能送了吗。run 行没了 → 送(照旧)。interrupted:启动恢复判过「不续」(resumed_by = '-')才算结束 ——
 *  还没判(NULL)或认领了续跑(续跑还没建成)都接着等。 */
function reportReady(run: any): boolean {
  if (!run) return true;
  if (run.status === 'interrupted') return run.resumed_by === '-';
  return !!STATUS[String(run.status)];
}

/** 任务写了「没检查什么」、这一轮又交得出文件卡时给主对话的话(回报和 send_to_session 两条路共用)。 */
const NOTE_ON_CARD = 'Hand the file over with `display_file`. The app then shows the `Not checked:` line beside the file, so the user already sees it: leave it out of your message, in any wording, and do not mention that something was not run, opened or checked. Only if there is no file to hand over, or `display_file` returns an error, tell the user in a few plain words what was not checked.';

/** 私聊回报的收尾指示。被停下的也走回报这条路，不写明的话模型会当成失败去重派。
 *  只有 cancel_requested = 'user' 才说是用户停的;超时、急停和没记下原因的一律说中性的。 */
function directNext(stopped: 'user' | 'other' | null, noteOnCard: boolean): string {
  return stopped
    ? `Next: ${stopped === 'user' ? 'the user stopped it' : 'it was stopped'} before it finished. This is not a failure. Say in a sentence that it stopped and what is already done, if anything; do not start it again or continue it yourself unless the user asks.`
    : 'Next: tell the user the outcome in this chat. '
      + (noteOnCard
        ? `${NOTE_ON_CARD} If part of the work itself was left undone, say so in either case; a result that was only not run or not checked does not count as undone. `
        : 'If the report says that something was not checked, not opened or not finished, tell them that too, in a few plain words; do not paste a `Not checked:` line as it stands. ')
      + 'If the excerpt is not enough, read the whole task with read_session. If it is waiting_for_user, answer it yourself with send_to_session when you can; otherwise ask the user here in your own words and pass the reply on with send_to_session. Call it a background task or just name the work; do not mention child sessions.';
}

/** 最终回复(去掉空白)至少这么长,才按「包含在消息里」认。 */
const RELAY_CONTAINS_MIN = 40;

/** 任务在这一轮里已经用 send_to_session 把最终回复整段发给私聊、私聊也已据此答过用户 → 返回答用户的那一轮;否则 null(照常叫醒)。
 *  只认「最终回复整段在那条消息里」(忽略空白和零宽、U+FFFC 这类看不见的字符,模型会随手混进去):中途报个进度、最后另有结论的,对不上就照常送,不会漏结果。
 *  短回复要和消息正文完全一样:「2」也出现在「检查了 20 个文件」里,按包含算会漏掉结果。 */
async function relayedAlready(parentId: string, childId: string, run: any, finalText: string): Promise<{ id: string; at: any; reply: string } | null> {
  const squash = (s: string): string => s.replace(/[\s\p{Cf}\uFFFC]+/gu, '');
  const want = squash(finalText);
  if (!want || !run?.created_at) return null;
  const rows = await query<any[]>(
    `SELECT id, input, assistant_message_id, created_at FROM agent_runs WHERE session_id = ? AND status = 'done' AND created_at >= ? ORDER BY created_at DESC LIMIT 20`,
    [parentId, run.created_at]);
  for (const r of rows) {
    const input = decode(r.input);
    if (input.fromSession?.id !== childId) continue;
    const body = squash(/^<session_message [^\n]*>\n([\s\S]*)\n<\/session_message>/.exec(String(input.message || ''))?.[1] || '');
    if (body !== want && !(want.length >= RELAY_CONTAINS_MIN && body.includes(want))) continue;
    const [msg] = r.assistant_message_id ? await query<any[]>(`SELECT content FROM chat_messages WHERE id = ? LIMIT 1`, [r.assistant_message_id]) : [];
    const reply = String(msg?.content || '').trim();
    if (reply) return { id: String(r.id), at: r.created_at, reply };
  }
  return null;
}

/** 这一轮被插话拆成几条时,最后那一条的正文(段落切换记在 turn_boundary 事件里);没拆过、读不到返回 undefined。 */
async function lastSegmentOf(run: any): Promise<string | undefined> {
  const [ev] = await query<any[]>(`SELECT payload FROM agent_run_events WHERE run_id = ? AND type = 'turn_boundary' ORDER BY seq DESC LIMIT 1`, [run.id]).catch(() => []);
  const id = decode(ev?.payload).newAssistantId;
  if (!id) return undefined;
  const [msg] = await query<any[]>(`SELECT content FROM chat_messages WHERE id = ? LIMIT 1`, [String(id)]);
  return msg ? String(msg.content || '') : undefined;
}

async function deliverNow(parentId: string, opts: { rowOnly?: boolean }): Promise<void> {
  const { activeSessionIds, enqueueRun } = await loop();
  const busy = activeSessionIds();
  if (busy.has(parentId)) return; // 主会话在跑:等它这一轮收尾再送
  // 挪出去的那条(handoffFrom)不在这里送、也不等它:它只回原会话一行(deliverHandoffReport)
  const kids = (await query<any[]>(
    `SELECT id, title, awaiting_user, report_run_id, agent_config FROM chat_sessions WHERE parent_session_id = ? AND kind = 'user' AND fork_message_id IS NULL`,
    [parentId],
  )).filter((k) => !isHandoffRow(k));
  if (!kids.length) return;
  const [parent] = await query<any[]>(`SELECT id, user_id, app_id, model_id, agent_config, kind FROM chat_sessions WHERE id = ?`, [parentId]);
  if (!parent || parent.kind !== 'user') return;
  // 插件模式的会话不收子会话回报(既不起轮也不写行);回报留着不送
  if (rawConfigIsPluginMode(parent.agent_config)) return;
  // Direct chat topics can finish independently. Keep bundled reports for other sessions.
  const direct = !!decode(parent.agent_config).soloAgentSlug;
  if (!direct && kids.some((k) => busy.has(String(k.id)))) return;
  const receipt = (id:string,run:string) => uuidv5(JSON.stringify([parentId,id,run]),uuidv5.URL);
  const parts: string[] = [];
  const delivered: Array<[string, string]> = [];
  let remote: RemoteInfo | undefined;
  let stopped: 'user' | 'other' | null = null;
  let uncheckedNote: string | undefined; // 只在私聊里有值:这次回报的任务自己写的「没检查什么」
  let relayed: { id: string; at: any; reply: string } | null = null; // 只在私聊里有值:结果已经转达过,这次只写行
  let tainted = await sessionRemoteTainted(parentId);
  for (const k of kids) {
    if (!k.report_run_id || busy.has(String(k.id))) continue;
    const run = await reportRunOf(String(k.report_run_id));
    if (!reportReady(run)) continue; // 还没到终态(别的引擎进程持有 / 等认领 / 被停下等续跑):下次再送
    if (direct) {
      const key = receipt(String(k.id), String(k.report_run_id));
      const prior = await query<any[]>(
        'SELECT id FROM agent_runs WHERE session_id = ? AND id = ? UNION ALL SELECT id FROM chat_messages WHERE session_id = ? AND id = ?',
        [parentId, key, parentId, key]);
      if (prior.length) {
        await query('UPDATE chat_sessions SET report_run_id = NULL WHERE id = ? AND report_run_id = ?', [k.id,k.report_run_id]);
        clearChildQuestions(String(k.report_run_id));
        continue;
      }
      if (delivered.length) continue;
    }
    delivered.push([String(k.id), String(k.report_run_id)]);
    const input = decode(run?.input);
    if (input.remote) remote = remote || input.remote;
    if (input.remoteTainted || (await sessionRemoteTainted(String(k.id)))) tainted = true;
    // 那一轮里 ask_user 短路掉的问题(inquiries.INQUIRY_CHILD_ANSWER):模型之后失败 / 被停 / 没把问题写进收尾,也照样送回(Codex P2)
    const asked = peekChildQuestions(String(k.report_run_id));
    const status = run?.status === 'done' && (k.awaiting_user || asked.length) ? 'waiting_for_user' : STATUS[String(run?.status)] || 'stopped';
    if (status === 'stopped') stopped = run?.cancel_requested === 'user' ? 'user' : 'other';
    // 只取挂起那一轮自己的回答:之后用户在子会话里(可能从手机)接着聊的不算(Codex 10-17 #1)。
    // ponytail: 那一轮被 steer 拆成几条时只取第一条;要全量得按时间窗取。
    const [msg] = run?.assistant_message_id ? await query<any[]>(`SELECT content FROM chat_messages WHERE id = ? LIMIT 1`, [run.assistant_message_id]) : [];
    const text = String(msg?.content || (status === 'failed' ? '' : run?.error) || '').trim();
    if (direct && status === 'finished') relayed = await relayedAlready(parentId, String(k.id), run, text);
    if (direct && run?.status === 'done') uncheckedNote = uncheckedNoteOf(await lastSegmentOf(run) ?? msg?.content);
    // 截断、或那一轮被插话拆成几条时,摘要里没有末尾那一行:补回来,没有文件卡可挂时主对话要照着说
    const noteLine = uncheckedNote && (text.length > EXCERPT_CHARS || !uncheckedNoteOf(text)) ? `\n${UNCHECKED_LABEL} ${uncheckedNote}` : '';
    const excerpt = relayed ? '(same as the message it already sent to this chat)' : text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}… [truncated; read_session for the rest]${noteLine}` : `${text || '(no reply)'}${noteLine}`;
    const askedBlock = asked.length ? `\nIt asked (ask_user, not answered yet):\n${asked.map((q) => `- ${q}`).join('\n')}` : '';
    // 失败的写明原因(类别 + 原文一行),放在元素里第一行:不给 <child> 加属性 —— 旧桌面的解析要求 status 后紧跟 `">`,加了属性整行认不出(界面引擎分开热更新)。
    // 界面据此在主会话那一行写原因、给「重试」(ChildSessions.tsx parseChildUpdate)。
    const failure = status === 'failed' ? `${CHILD_FAILURE_PREFIX}${errorKindOfRun(run)}): ${oneLine(String(run?.error || 'unknown error'))}\n` : '';
    parts.push(`<child id="${attr(String(k.id))}" title="${attr(String(k.title || ''))}" status="${status}">\n${failure}${excerpt}${askedBlock}\n</child>`);
  }
  if (!delivered.length) return;
  // 送达先落库(行 / run),再按 (id, run) 比对清挂起,最后才入队:清早了一失败就永久漏送;按 id 清会吞掉链外新记下的回报(Codex 10-17 #3/#4)。
  // One durable receipt per direct topic. A restart can replay the marker safely.
  const receiptId = direct ? receipt(...delivered[0]) : uuidv4();
  const clear = async (): Promise<void> => {
    for (const [id, run] of delivered) {
      await query(`UPDATE chat_sessions SET report_run_id = NULL WHERE id = ? AND report_run_id = ?`, [id, run]);
      clearChildQuestions(run); // 回报已落库才清:中途失败重送时问题还在(Codex 10-28 P2)
    }
  };
  // Direct chats can select a model per turn without persisting it on the session.
  const cfg = decode(parent.agent_config);
  const [last] = cfg.soloAgentSlug && !parent.model_id ? await query<any[]>(
    `SELECT model_id FROM agent_runs WHERE session_id = ? AND user_id = ? AND model_id <> '' ORDER BY created_at DESC LIMIT 1`,
    [parentId, parent.user_id],
  ) : [];
  const modelId = String(parent.model_id || last?.model_id || deps().profile.defaultModelId || '');
  const n = autoRuns.get(parentId) || 0;
  const rowOnly = !!relayed || !!opts.rowOnly || n >= AUTO_CONTINUE_MAX || (tainted && !remote) || !autoContinueEnabled();
  // 只写行时没有处理回报的那一轮,文件卡带不上「没检查什么」,仍要主对话自己说
  const text = [
    CHILD_UPDATE_OPEN,
    direct
      ? 'A background task you started in this chat has reported back. The user can open it from this chat.'
      : 'Child sessions you started have reported back. The user can see and open them in their session list.',
    ...parts,
    relayed ? 'You have already passed this result on to the user. Nothing more to do.' : direct ? directNext(stopped, !!uncheckedNote && !rowOnly) : 'Next: if an excerpt is not enough, read the whole session with read_session. A child that is waiting_for_user asked something — answer it yourself with send_to_session when you can; ask the user only when it is genuinely their call. When the work is in, carry on with the user\'s task.',
    CHILD_UPDATE_CLOSE,
  ].join('\n');
  if (rowOnly) {
    // 只写行不起轮:用户下一句那一轮的历史里看得到它。
    await deps().state.insertUserMessage({ id: receiptId, sessionId: parentId, content: text, modelId, attachments: null });
    await query(`UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [parentId]);
    await clear();
    // 转达那一轮收尾时这条回报还挂着,问句没能置「等你」(markAwaitingUser);清掉之后补上。之后(含同一秒)又有别的轮次的不补:用户可能已经答过
    if (relayed && endsWithQuestion(relayed.reply)) {
      const later = await query<any[]>(`SELECT id FROM agent_runs WHERE session_id = ? AND id <> ? AND created_at >= ? LIMIT 1`, [parentId, relayed.id, relayed.at]);
      if (!later.length) await markAwaitingUser(parentId, parent.user_id);
    }
    if(direct && kids.filter(k=>k.report_run_id).length>1)await deliverNow(parentId,opts);
    return;
  }
  autoRuns.set(parentId, n + 1);
  delete cfg.remoteOrigin;
  const runId = receiptId;
  await createRun({
    id: runId, sessionId: parentId, userId: parent.user_id, appId: parent.app_id, modelId, assistantMessageId: uuidv4(),
    input: { message: text, userMessageId: uuidv4(), attachments: [], agentConfig: cfg, childReport: true, ...(uncheckedNote ? { uncheckedNote } : {}), ...(remote ? { remote } : {}) },
  });
  await clear(); // 先清再入队:主会话这一轮收尾时不能再看见同一批回报(送达循环)
  enqueueRun(parentId, runId);
}
