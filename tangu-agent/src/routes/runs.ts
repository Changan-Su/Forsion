import { validZone } from '../contracts/requestZone.js';
/**
 * agent-core 用户路由（handler 自带 authMiddleware）：
 *   POST /agent/runs                 起一个 run（异步），返回 {runId, assistantMessageId, userMessageId}
 *   GET  /agent/runs/:id/events      SSE：先回放 agent_run_events(seq>fromSeq) 再订阅 live（可恢复）
 *   GET  /agent/runs?session_id=     列出该 session 的在飞/最近 run（刷新恢复用）
 *   POST /agent/runs/:id/abort       中止
 */
import { UNREADABLE, modeEntryDenied, storedConfigForAdmission } from '../services/pluginModes.js';
import { normalizeSecretEnv, setRunSecretEnv } from '../sandbox/runSecretEnv.js';
import { normalizeUIAppCards } from '../shared/intelligentCards.js';
import { normalizeUIStateSnapshots, uiStateContext } from '../contracts/intelligentUiSnapshot.js';
import { Router, type Response } from 'express';
import { L } from '../tui/i18n.js';
import { isDeepStrictEqual } from 'node:util';
import { currentCloudAccount, accountChanged } from '../services/cloudAccount.js';
import { createHash } from 'node:crypto';
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { authMiddleware, AuthRequest, sendInternalError } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { resolveProfile } from '../seams/appProfile.js';
import { type AgentRun, createRun, getRunForUser, listActiveRunsBySession, listEventsFrom } from '../services/runStore.js';
import { enqueueRun, abortRun, enqueueSteer, offerPartial, activeReaderId, expediteSteer, cancelSteer, waitForRunSettlement, isRunLive } from '../services/agentLoop.js';
import { isInterruptReason } from '../contracts/turnResume.js';
import { currentEventSeq, subscribe, type AgentEvent } from '../services/eventBus.js';
import { skipRunCompaction } from '../services/runCompaction.js';
import { parseRemoteOrigin, sanitizeRemoteAgentConfig, taintRunRemote, remoteCwdViolation, remoteCwdErrorBody } from '../services/remoteOrigin.js';
import { normalizeMake } from '../contracts/composerMake.js';

const router = Router();

/**
 * 客户端面标识白名单(信任边界:值来自客户端,会进 admin 统计的 group-by 与展示)。
 * 锁死 `<平台>/<版本>` 形态且平台只认自家客户端(cli/tui 预留)——不只挡脏字符,还挡任意串:
 * 认证用户能造高基数标签污染无分页的统计分组(2026-08-03 Codex 评审)。不合法 → undefined。
 */
// ⚠️ 只列**客户端**家族:引擎自起的后台 run(muse.ts / automation.ts)直接写 input.client=`muse/<ver>`|`automation/<ver>`,
// 不经本路由;这里若放行它们,任何认证调用者都能把自己的 run 伪装成后台用量(Codex 09-10 P2-11)。
const CLIENT_TAG_RE = /^(desktop|web|mobile|cli|tui)\/[A-Za-z0-9._-]{1,32}$/;


export function normalizeClientTag(v: unknown): string | undefined {
  return typeof v === 'string' && CLIENT_TAG_RE.test(v) ? v : undefined;
}

/**
 * GUI 自报的可派发命令目录 + 设置快照(信任边界:值来自客户端,且**会进模型上下文**)。
 * 与 client tag 同一条链:白名单消毒后随 input 落 JSONB,不加列、不动 stateStore 接缝。
 *
 * 消毒不是洁癖 —— 目录是模型每轮可读的文本,不封顶就等于给了客户端一个无限长的提示词注入位。
 * 条目数、字段长度、参数 schema 体积全部封顶;超出即截断,不报错(老客户端多送字段不该起不了 run)。
 */
// ⚠️ 必须容得下渲染端真实的 id 形态:插件命令是 `amadeus:<pluginId>:<命令 id>` 三段拼的,
// 而插件 id 本身就能到 64 字符,且插件作者常在 id 里用 `.`。收窄成 64/无点会让**合法**的插件
// 命令在这里被静默丢掉 —— 目录里有、派发时说不存在(Codex 评审 2026-09-04 P2-13)。
const UI_CMD_ID_RE = /^[A-Za-z0-9:._-]{1,160}$/;
// 排除 __proto__:`out[k] = …` 对它是改原型链不是加键(客户端可控的键名进 Object 字面量,必须挡)。
const UI_KEY_RE = /^(?!__proto__$)[A-Za-z0-9_]{1,64}$/;

/**
 * 目录文本进模型上下文 = 提示词注入面(插件作者写的字符串,宿主只是搬运工)。
 * 截断挡不住指令,只挡得住体积。这里额外做两件事:剥掉换行与控制字符(含 bidi 覆写),
 * 让一条 description 无法伪造出新的段落/小节去冒充系统指令。
 */
export function sanitizeText(v: string, max: number): string {
  return v
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
const MAX_UI_COMMANDS = 200;
const MAX_UI_DESC = 300;
const MAX_UI_PARAMS_CHARS = 2000;
const MAX_UI_SETTINGS = 40;
/** 目录**总**字节预算。⚠️ 只有逐项上限时,200 条 × (300 描述 + 2000 params + 300 state) ≈ 520KB,
 *  离通用工具结果上限还很远,足够把有用的上下文整片挤出去(Codex 评审 2026-09-04 P1-7 的量级那半)。
 *  超出即停止收录,并在末尾留一条 truncated 记号 —— 静默截断会让模型以为它看到的就是全部。 */
const MAX_UI_CATALOG_CHARS = 24_000;

export function normalizeUiCommands(v: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(v)) return undefined; // 字段缺席 = 老客户端 → 界面面工具整体不注册
  const out: Array<Record<string, unknown>> = [];
  let budget = MAX_UI_CATALOG_CHARS;
  for (const raw of v.slice(0, MAX_UI_COMMANDS)) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id : '';
    const description = typeof o.description === 'string' ? sanitizeText(o.description, MAX_UI_DESC) : '';
    if (!UI_CMD_ID_RE.test(id) || !description) continue;
    const entry: Record<string, unknown> = { id, description };
    if (o.params && typeof o.params === 'object' && !Array.isArray(o.params)) {
      try {
        if (JSON.stringify(o.params).length <= MAX_UI_PARAMS_CHARS) entry.params = o.params;
      } catch { /* 带环的对象:丢掉 params,保留命令本身 */ }
    }
    if (typeof o.state === 'string' && o.state) {
      const st = sanitizeText(o.state, MAX_UI_DESC);
      if (st) entry.state = st;
    }
    const cost = id.length + description.length + (entry.params ? JSON.stringify(entry.params).length : 0) + String(entry.state ?? '').length;
    if (cost > budget) {
      out.push({ id: '_truncated', description: `catalog truncated: ${v.length - out.length} more command(s) not listed` });
      break;
    }
    budget -= cost;
    out.push(entry);
  }
  return out;
}

/** 每项设置上送 `{value, allowed}`。
 *  ⚠️ **合法值必须由渲染端给**,引擎不许自己维护一份枚举:主题包与插件字体是可上盘的,
 *  三个内置设计语言的真实 id 也是 `lovable|genesis-2|soft`(Genesis 的 id 是 lovable,不是 genesis)。
 *  引擎侧硬编码提示 = 保证会漂,而漂了的表现是模型照着提示发一个必被拒的值(Codex 评审 P2-11)。 */
export function normalizeUiSettings(v: unknown): Record<string, { value: string; allowed?: string[] }> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, { value: string; allowed?: string[] }> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>).slice(0, MAX_UI_SETTINGS)) {
    if (!UI_KEY_RE.test(k) || !raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const value = typeof o.value === 'string' || typeof o.value === 'number' || typeof o.value === 'boolean'
      ? sanitizeText(String(o.value), MAX_UI_DESC) : '';
    const entry: { value: string; allowed?: string[] } = { value };
    if (Array.isArray(o.allowed)) {
      const allowed = o.allowed
        .filter((x): x is string => typeof x === 'string')
        .slice(0, 60)
        .map((x) => sanitizeText(x, 64))
        .filter(Boolean);
      if (allowed.length) entry.allowed = allowed;
    }
    out[k] = entry;
  }
  return out;
}

/**
 * 客户端能力握手(手机操控,契约 tangu-agent/docs/phone-control.md §2):发起端自报它的原生层能执行哪些动作族。
 * 信任边界:值来自客户端,决定哪些 `clientCapability` 工具进模型的工具面(toolRegistry 中央闸)。
 * 数组、≤24 项(先截前 24 项再校验)、每项 `<ns>.<name>`、去重、排序;不合法项静默丢弃(老客户端多送 / 新客户端多送都不该起不了 run)。
 * 24:桌面本地已报满 16 项(面能力 + 商店两项 + 界面渲染 9 项),再加 intelligent-ui-layers.v1 就会被截;客户端把新能力排在
 * 整份列表最后,老引擎(16)只丢掉它自己。
 * 缺席或全被丢弃 → undefined(不落 input)。
 */
const CLIENT_CAP_RE = /^[a-z][a-z0-9-]{0,23}\.[a-z0-9-]{1,16}$/;
const MAX_CLIENT_CAPS = 24;
export function normalizeClientCapabilities(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = new Set<string>();
  const dropped: unknown[] = [];
  for (const x of v.slice(0, MAX_CLIENT_CAPS)) if (typeof x === 'string' && CLIENT_CAP_RE.test(x)) out.add(x); else dropped.push(x);
  // 丢弃仍然静默(不起不了 run),但留一行日志:10-27 原型把能力名写成两个点,被丢了也没人知道,两条腿拿到同一份说明
  // 值来自客户端:只记有界摘要,不递归序列化(深层嵌套数组会让 JSON.stringify 抛 RangeError → run 起不来)
  if (dropped.length || v.length > MAX_CLIENT_CAPS) console.warn('[agent-core] client_capabilities dropped:', dropped.slice(0, 8).map((x) => typeof x === 'string' ? JSON.stringify(x.slice(0, 40)) : typeof x).join(', '), v.length > MAX_CLIENT_CAPS ? `(+${v.length - MAX_CLIENT_CAPS} over the cap)` : '');
  return out.size ? [...out].sort() : undefined;
}

/**
 * 多行文本消毒(客户端动作回执的 text:候选列表 / 以后 T2 的屏幕树,**要保留换行**)。
 * 与 sanitizeText 同一份危险字符集(控制字符 + 零宽 + bidi 覆写),只放过 \n 与 \t;\r 统一成 \n。
 * 剥掉而不是换空格:这里不折叠空白,换空格会把对齐的行弄乱。
 */
export function sanitizeMultilineText(v: string, max: number): string {
  return v
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, '')
    .slice(0, max);
}

const CLIENT_RESULT_CODE_RE = /^[a-z_]{1,32}$/;
const CLIENT_RESULT_IMAGE_RE = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_CLIENT_RESULT_TEXT = 48_000;
const MAX_CLIENT_RESULT_IMAGE = 2.5 * 1024 * 1024;

/**
 * 客户端动作回执(inquiries 路由 cc_ 分支 phase:'result')的消毒,契约 §3.3。回执会被工具格式化后**进模型上下文**,
 * 而发它的是手机上的原生层 —— 内容里可能有别的 App 自己取的名字(候选列表)。所以每个字段按类型收、按长度截,
 * 不合规的字段直接丢(ok 除外:只有字面量 true 才算成功)。
 */
export function normalizeClientResult(b: Record<string, unknown>): import('../tools/toolTypes.js').ClientActionResult {
  const text = (k: string, max: number, multi = false): string | undefined => {
    const v = b[k];
    if (typeof v !== 'string') return undefined;
    const s = multi ? sanitizeMultilineText(v, max) : sanitizeText(v, max);
    return s || undefined;
  };
  const out: import('../tools/toolTypes.js').ClientActionResult = { ok: b.ok === true };
  if (typeof b.code === 'string' && CLIENT_RESULT_CODE_RE.test(b.code)) out.code = b.code;
  const error = text('error', 500); if (error) out.error = error;
  const t = text('text', MAX_CLIENT_RESULT_TEXT, true); if (t) out.text = t;
  const app = text('app', 80); if (app) out.app = app;
  if (typeof b.image === 'string' && b.image.length <= MAX_CLIENT_RESULT_IMAGE && CLIENT_RESULT_IMAGE_RE.test(b.image)) out.image = b.image;
  if (typeof b.handoff === 'boolean') out.handoff = b.handoff;
  if (typeof b.verified === 'boolean') out.verified = b.verified;
  return out;
}

/** 界面动作回执里的设置新值(key → value):键/条数/长度与 normalizeUiSettings 同一套上限;值域不收(run 内不变)。 */
export function normalizeUiValues(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>).slice(0, MAX_UI_SETTINGS)) {
    if (!UI_KEY_RE.test(k) || typeof raw !== 'string') continue;
    out[k] = sanitizeText(raw, MAX_UI_DESC);
  }
  return Object.keys(out).length ? out : undefined;
}

// The run primary key is also the atomic acceptance boundary across workers.
const validRequestId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9-]{16,64}$/i.test(id);
// Windows choose different request IDs. A failed run admits just one successor,
// in a namespace disjoint from the string IDs of ordinary sends.
const requestRunId = (user: string, session: string, id: string, retryOf?: string) =>
  uuidv5(JSON.stringify([user, currentCloudAccount(), session, retryOf ? ['retry', retryOf] : id]), '8ef7f32a-b0ab-4ca0-89df-67d4efab09a5');

// Serialize matching submissions before touching the worker completion outbox.
// The database primary key still arbitrates races between processes.
const creating = new Map<string, Promise<void>>();
async function acceptRequest(run: Parameters<typeof createRun>[0]) {
  const pending = creating.get(run.id);
  if (pending) await pending;
  const existing = await getRunForUser(run.id, run.userId);
  if (existing) return existing;
  const concurrent = creating.get(run.id);
  if (concurrent) {
    await concurrent;
    const accepted = await getRunForUser(run.id, run.userId);
    if (!accepted) throw new Error('Could not confirm run acceptance');
    return accepted;
  }
  const insert = createRun(run);
  creating.set(run.id, insert);
  try {
    await insert;
    return null;
  } catch (error) {
    const accepted = await getRunForUser(run.id, run.userId);
    if (!accepted) throw error;
    return accepted;
  } finally { creating.delete(run.id); }
}

router.get('/agent/runs/receipt', authMiddleware, async (req: AuthRequest, res) => {
  const user = req.user!.userId;
  const { session_id: session, client_request_id: id, retry_of: retryOf } = req.query;
  if (typeof session !== 'string' || !validRequestId(id) || (retryOf !== undefined && !validRequestId(retryOf))) {
    return res.sendStatus(400);
  }
  res.set('Cache-Control', 'no-store');
  try {
    if (await deps().state.getSessionOwner(session) !== user) return res.sendStatus(404);
    const run = await getRunForUser(requestRunId(user, session, id, retryOf), user);
    if (!run || run.session_id !== session) return res.json({ accepted: false });
    if (!retryOf) return res.json({ accepted: true });
    const input = typeof run.input === 'string' ? JSON.parse(run.input) : run.input;
    return res.json({ accepted: input?.retryOf === retryOf && input.clientRequestId === id });
  } catch { return res.sendStatus(503); }
});

// Mini can close before the start receipt arrives. Cancellation uses the same
// account, session and request ID as the start, even if the POSTs arrive in reverse order.
const cancelledVoiceStarts = new Set<string>();
router.post('/agent/runs/voice-start/abort', authMiddleware, async (req: AuthRequest, res) => {
  const user = req.user!.userId;
  const { session_id: session, client_request_id: id } = req.body || {};
  if (parseRemoteOrigin(req.headers) || typeof session !== 'string' || !validRequestId(id)) return res.sendStatus(400);
  try {
    if (await deps().state.getSessionOwner(session) !== user) return res.sendStatus(404);
    const runId = requestRunId(user, session, id);
    if (!cancelledVoiceStarts.has(runId)) {
      cancelledVoiceStarts.add(runId);
      setTimeout(() => cancelledVoiceStarts.delete(runId), 120_000).unref();
    }
    const run = await getRunForUser(runId, user);
    if (!run) return res.json({ settled: false });
    const input = typeof run.input === 'string' ? JSON.parse(run.input) : run.input;
    if (run.session_id !== session || input?.voiceCall !== true) return res.sendStatus(404);
    abortRun(runId, { byUser: true });
    const settled = await waitForRunSettlement(runId);
    const status = (await getRunForUser(runId, user))?.status;
    res.json({ runId, settled, status });
  } catch { res.sendStatus(503); }
});

// 起一个 run
router.post('/agent/runs', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const { session_id, model_id, app_id, message, attachments, agent_config, client, ui_commands, ui_settings, approval_tray, client_capabilities, user_message_id, ephemeral_hint, ui_cards, ui_state, quota_fallback, secret_env } = req.body || {};
    if (agent_config != null && (typeof agent_config !== 'object' || Array.isArray(agent_config))) {
      return res.status(400).json({ detail: 'agent_config must be an object' });
    }
    // 远程来源(契约 C1:unitWeb 盖的 x-forsion-remote;设备页自报的 client 也是 desktop/…,单看 client 分不出本机与远程。
    // 只认头、绝不认 body;本机专属数据面 read_computer_history 与召回里的电脑历史会话也据此拒):剥 verifyCommand / engineId / extraRoots / 设备能力,审批档钳到上限。
    // ⚠️ 手机分支的顶层 client_capabilities 握手合进来时,远程请求必须丢弃它:本机引擎给它注册的手机工具,回执打的是云端。
    const remote = parseRemoteOrigin(req.headers);
    // 契约 C8:远程 run 的 cwd 不许是根 / 家目录 / 受保护目录(或其祖先)—— cwd 是 auto-edit 下免审批的可写根。
    const badCwd = remote ? remoteCwdViolation(agent_config?.cwd) : null;
    if (badCwd) return res.status(400).json(remoteCwdErrorBody(badCwd));
    const agentConfig = remote ? sanitizeRemoteAgentConfig(agent_config || {}) : agent_config || {};
    // 客户端面标识(desktop/2.7.4 等,统计维度,与 app_id 正交)。客户端自报,白名单校验后
    // 随 input 落库(不加列:input 本就是 JSONB,免动 stateStore 接缝);不合法静默丢弃。
    const clientTag = normalizeClientTag(client);
    const localDesktopBrowser = !remote && /^desktop\//.test(clientTag || '')
      && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    // 秘密环境变量(sandbox/runSecretEnv.ts):只在内存、不进 input、不落库;远程来源静默丢弃(不让插件的 run 因此失败)。
    const secretEnv = normalizeSecretEnv(secret_env);
    if (!secretEnv) return res.status(400).json({ detail: 'secret_env must map UPPER_CASE names to strings' });
    const uiCommandsNorm = normalizeUiCommands(ui_commands);
    const timeZone = validZone(req.body?.time_zone);
    const uiSettingsNorm = normalizeUiSettings(ui_settings);
    const clientCapsNorm = normalizeClientCapabilities(client_capabilities);
    // 接缝①(G1):app_id 经请求流入(缺省=本进程装配的 profile);未知 app_id 拒绝。
    const profile = resolveProfile(app_id);
    if (!profile) {
      return res.status(400).json({ detail: `unknown app_id: ${app_id}` });
    }
    const modelId = model_id || profile.defaultModelId || '';
    if (!session_id || !modelId) {
      return res.status(400).json({ detail: 'session_id and model_id are required' });
    }
    // 入站硬帽(防 2026-06-10 的巨型粘贴事故;窗口相对的细闸门在 agentLoop):
    // 400k 字符 ≈ 远超任何正常输入,直接 400,别让它进队列/落库。
    const MAX_INPUT_CHARS = Number(process.env.TANGU_MAX_INPUT_CHARS) || 400_000;
    if (typeof message === 'string' && message.length > MAX_INPUT_CHARS) {
      return res.status(400).json({
        detail: `消息过长(${message.length.toLocaleString()} 字符,上限 ${MAX_INPUT_CHARS.toLocaleString()})。请把大段材料保存为文件后让 agent 用工具读取。`,
      });
    }

    // session 可能尚未从客户端同步到服务端（AI Studio 客户端建 session、懒同步）。
    // 存在且属他人 → 拒绝；不存在 → 自动建一条（agent 端自给自足，避免新会话首条消息 404）。
    const owner = await deps().state.getSessionOwner(session_id);
    if (owner && owner !== userId) {
      return res.status(404).json({ detail: 'Session not found' });
    }
    if ((await import('../services/delegateTranscript.js')).isDelegateActive(session_id)) {
      return res.status(409).json({ detail: 'This delegated task is still running. Continue after it finishes.' });
    }
    if (!owner) {
      const title =
        typeof message === 'string' && message.trim() ? message.trim().slice(0, 60) : 'New Chat';
      await deps().state.autoCreateSession({ id: session_id, userId, appId: profile.appId, title, modelId });
      // 建会话是「已存在就什么都不做」:别的账号若抢在上面那次读和这次插入之间用同一个 id 建了会话,这次插入是空操作。
      // 建完再读一次归属(只在新会话的第一条消息上多这一次读),不是自己的就照「属他人」处理,否则这条 run 会建在别人的会话上。
      // 云端 worker 上 server 的「建 run 验归属」现在也拒得掉(HttpStateStore 在 handler 期带的是请求自己的令牌;2026-10-10 之前带的是
      // 会话上绑的那枚、那时是对方的,那道检查会放行),但那是走到建 run 之后的 500。这一读留着:在前面就给出 404。
      // 两种先后次序钉在 runs.sessionOwner.worker.test.ts。
      if ((await deps().state.getSessionOwner(session_id)) !== userId) {
        return res.status(404).json({ detail: 'Session not found' });
      }
    }

    // user 消息不在此落库，改由 runLoop 在 run 真正开始时插入（见 agentLoop），
    // 以保证排队 run 的消息时间戳排在上一个 run 的 assistant 之后、会话顺序正确。
    // 语音通话在网关上委派 run 时(server agent-core 的 realtime):本轮用户消息就是通话里已经落库的那行转写,复用它的 id ——
    // 那次插入是 ON CONFLICT DO NOTHING,库里留用户原话,不另写一条「模型转述的任务」。别人的行 id 传进来也只是这次不插入,读不到也改不了别人的内容。
    // ephemeral_hint 只进本 run 的模型上下文(实时模型对这句话的理解)。两项都不收远程来源的。
    const voiceRow = !remote && typeof user_message_id === 'string' && /^[0-9a-f-]{36}$/i.test(user_message_id) ? user_message_id : null;
    const voiceHint = !remote && typeof ephemeral_hint === 'string' ? ephemeral_hint.trim().slice(0, 2000) : '';
    let userMessageId = voiceRow || uuidv4();

    // 卡片上用户改过、模型还没看到的状态(勾选 / 输入 / 按钮改过的值,#1086 03a):只有画原生卡的客户端才有。
    // 只进本 run 的上下文(agentLoop 附在本轮 user 尾部),不落 chat_messages;远程来源照收 —— 是用户自己卡上的数据,不带权限。
    // 回执 uiStateSeen = 真写进上下文的卡:客户端只把这些记为「模型看过了」,超长没放进去的、老引擎(不回执)都留到下次再带。
    const uiState = clientCapsNorm?.includes('intelligent-ui.v1') && Array.isArray(ui_state) && ui_state.length ? normalizeUIStateSnapshots(ui_state) : [];
    const uiStateSeen = uiStateContext(uiState).seen;

    // Settings the composer was on when this message was sent; the loop decides whether the chat's mode can use them.
    let make = normalizeMake(req.body.make);
    const requestId = req.body.client_request_id;
    if (requestId !== undefined && (!validRequestId(requestId) || secret_env != null)) {
      return res.status(400).json({ detail: 'Invalid client request' });
    }
    const retryOf = req.body.retry_of;
    if (retryOf !== undefined && (!validRequestId(retryOf) || !requestId || voiceRow)) return res.sendStatus(400);
    const runId = requestId ? requestRunId(userId, session_id, requestId, retryOf) : uuidv4();
    const fingerprint = requestId ? createHash('sha256').update(JSON.stringify([req.body, remote])).digest('hex') : undefined;
    const receipt = (existing: AgentRun) => {
      const stored = typeof existing.input === 'string' ? JSON.parse(existing.input) : existing.input;
      if (existing.session_id !== session_id || stored?.requestFingerprint !== fingerprint) {
        return res.status(409).json({ detail: 'Client request already used for a different payload' });
      }
      return res.json({ runId, assistantMessageId: existing.assistant_message_id, userMessageId: stored.userMessageId, ...(uiStateSeen.length ? { uiStateSeen } : {}) });
    };
    if (retryOf) {
      // The accepted run may already have appended an answer or replaced the tail.
      // Only the first submission needs to prove that the original is still retryable.
      const accepted = await getRunForUser(runId, userId);
      if (accepted) return receipt(accepted);
      const previous = await getRunForUser(retryOf, userId);
      const prior = typeof previous?.input === 'string' ? JSON.parse(previous.input) : previous?.input;
      if (!previous || previous.session_id !== session_id || previous?.status !== 'failed' || !prior?.userMessageId ||
          prior.origin !== 'client' || prior.message !== message || accountChanged(prior) ||
          !isDeepStrictEqual(prior.remote, remote) || !isDeepStrictEqual(prior.attachments, attachments || [])) {
        return res.status(409).json({ detail: 'Original request changed' });
      }
      const state = deps().state;
      const count = await state.countSessionMessages(session_id);
      const tail = count ? await state.listSessionMessagesWindow(session_id, 2, count - 1) : [];
      if (tail.length !== 1 || tail[0].role !== 'user' || tail[0].id !== prior.userMessageId ||
          tail[0].content !== prior.message || (await state.listSteps(retryOf)).some(step => step.toolCalls?.length || step.toolResults?.length)) {
        // Another request may have finished between the receipt read and the tail read.
        const concurrent = await getRunForUser(runId, userId);
        if (concurrent) return receipt(concurrent);
        return res.status(409).json({ detail: 'Review previous progress before sending' });
      }
      userMessageId = prior.userMessageId;
      make = normalizeMake(prior.make);
      for (const key of ['requestedSkillIds', 'priorityAgent', 'mentionedAgentSlugs', 'mentionedProjects']) {
        if (prior.agentConfig?.[key] !== undefined) agentConfig[key] = prior.agentConfig[key];
      }
    }
    const assistantMessageId = uuidv4();
    const run = {
      id: runId,
      sessionId: session_id,
      userId,
      appId: profile.appId,
      modelId,
      assistantMessageId,
      input: {
        message, userMessageId, attachments: attachments || [], agentConfig,
        ...(fingerprint ? { requestFingerprint: fingerprint } : {}),
        ...(retryOf ? { retryOf, clientRequestId: requestId } : {}),
        ...(clientTag ? { client: clientTag } : {}),
        ...(localDesktopBrowser ? { localDesktopBrowser: true } : {}),
        // 远程污点:只由这里(与派生 run 的显式抄写)落进 input,loop / 审批闸据此钳制;请求体里的同名字段不作数。
        ...(remote ? { remote } : {}),
        // 直接来自客户端输入区(审批档据此在审批时现读会话设置,见 agentLoop.approvalModeSessionId)。
        // 不能拿 client 标签判:createRun 会把它抄进派生 run(团队成员 / 讨论),那些 run 的档不归自己的会话管。
        origin: 'client',
        // 界面面能力握手:字段在场(哪怕空数组)= 渲染端够新,会处理 ui_cmd 事件。缺席 → 工具不注册。
        ...(uiCommandsNorm ? { uiCommands: uiCommandsNorm } : {}),
        ...(timeZone && { timeZone }),
        ...(uiSettingsNorm ? { uiSettings: uiSettingsNorm } : {}),
        // 同一类握手:在场 = 渲染端有输入框上方的审批托盘(能攒多张、run 往后跑了也兑现得了)。缺席照旧串行阻塞。
        ...(approval_tray === true ? { approvalTray: true } : {}),
        // 客户端原生能力(phone.intents 等):只从本路由进 —— 派生 run(团队 / 讨论 / 子代理)自建 input,不继承。
        ...(clientCapsNorm ? { clientCapabilities: clientCapsNorm } : {}),
        ...(voiceHint ? { ephemeralHint: voiceHint } : {}),
        ...(!remote && req.body.voice_call === true && { voiceCall: true }),
        // 网关语音委派(复用通话里的消息 ID / 带语音提示):和本机 WebSocket 委派一样标成语音代跑,插件模式的统一准入据此拒
        ...(voiceRow || voiceHint ? { voiceDelegate: true } : {}),
        // 「换之前先问我」卡上点了「改用 X」:这一轮直接用设置里的后备模型(llm/quotaRelay.ts)
        ...(quota_fallback === true ? { quotaFallbackNow: true } : {}),
        ...(clientCapsNorm?.includes('intelligent-ui.v1') ? { uiCards: normalizeUIAppCards(ui_cards) } : {}),
        ...(uiState.length ? { uiState } : {}),
        ...(make ? { make } : {}),
      },
    };
    if (run.input.voiceCall && cancelledVoiceStarts.has(runId)) return res.status(409).json({ reason: 'cancelled' });
    const existing = requestId ? await acceptRequest(run) : await createRun(run);
    if (existing) return receipt(existing);

    if (!remote) setRunSecretEnv(runId, secretEnv);
    enqueueRun(session_id, runId); // 同会话已有在飞 run 则排队，否则立刻起；均不 await

    if (run.input.voiceCall && cancelledVoiceStarts.has(runId)) abortRun(runId, { byUser: true });
    res.json({ runId, assistantMessageId, userMessageId, ...(uiStateSeen.length ? { uiStateSeen } : {}) });
  } catch (err: any) {
    console.error('[agent-core] POST /agent/runs error:', err);
    res.status(500).json({ detail: err?.message || 'Failed to start run' });
  }
});

// 列出 session 的在飞/最近 run
router.get('/agent/runs', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const sessionId = req.query.session_id as string;
    if (!sessionId) return res.status(400).json({ detail: 'session_id is required' });
    const voice = req.query.voice === '1';
    const runs = await listActiveRunsBySession(sessionId, userId, voice);
    if (voice) {
      const snapshot = await Promise.all(runs.map(async r => {
        if (r.status !== 'running' && r.status !== 'queued') return r;
        const lastSeq = await currentEventSeq(r.id);
        return { ...r, lastSeq, readerId: activeReaderId(r.id) };
      }));
      return res.json({ runs: snapshot });
    }
    res.json({ runs });
  } catch (err: any) {
    res.status(500).json({ detail: err?.message || 'Failed to list runs' });
  }
});

// SSE 事件流（回放 + live）
router.get('/agent/runs/:id/events', authMiddleware, async (req: AuthRequest, res) => {
  const userId = req.user!.userId;
  const runId = req.params.id;
  let fromSeq: number;
  try {
    fromSeq = parseInt((req.query.fromSeq as string) || '0', 10) || 0;
  } catch {
    return res.status(400).json({ detail: L('fromSeq 只能传一个事件序号', 'Provide a single event sequence number for fromSeq') });
  }

  let run: AgentRun | null;
  try {
    run = await getRunForUser(runId, userId);
  } catch (err) {
    return sendInternalError(res, err, L('无法读取运行记录', 'Failed to get run'));
  }
  if (!run) return res.status(404).json({ detail: 'Run not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.write(': open\n\n');

  let lastSent = fromSeq;
  let ended = false;
  let unsub: () => void = () => {};
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  // 客户端断开：仅解绑订阅，不杀 run（先于任何 await 注册，避免 replay 期间断开导致监听泄漏）
  req.on('close', () => {
    if (!ended) {
      ended = true;
      unsub();
    }
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
  });

  const safeWrite = (s: string) => {
    if (ended || res.writableEnded) return;
    try {
      res.write(s);
      // 部署在压缩/反代之后时,小事件可能滞留在 gzip 缓冲直到下次写入(群聊结束的 ended/总结提问尤甚:
      // 其后是长时间 await 用户回答,无后续写入触发 flush)。compression 中间件会挂 res.flush;无则 undefined → 安全空操作。
      (res as any).flush?.();
    } catch { /* socket closed */ }
  };
  const endStream = () => {
    if (ended) return;
    ended = true;
    unsub();
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    try { res.end(); } catch { /* ignore */ }
  };

  // 心跳：每 15s 发一行 SSE 注释，撑住长工具执行/思考期间的连接，
  // 既防代理掐死空闲连接，又给客户端「服务端还活着」的活跃信号（重置其 inactivity 看门狗）。
  heartbeat = setInterval(() => safeWrite(': hb\n\n'), 15_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();
  const writeEvent = (ev: AgentEvent) => {
    if (ended || ev.seq <= lastSent) return; // seq 去重
    lastSent = ev.seq;
    safeWrite(`data: ${JSON.stringify(ev)}\n\n`);
    if (ev.type === 'done' || ev.type === 'error') endStream();
  };

  // 先订阅 live（缓冲），再回放 DB，避免回放与 live 之间漏事件
  let caughtUp = false;
  const buffer: AgentEvent[] = [];
  unsub = subscribe(runId, (ev) => {
    if (!caughtUp) buffer.push(ev);
    else writeEvent(ev);
  });

  try {
    const past = await listEventsFrom(runId, fromSeq);
    for (const ev of past) writeEvent(ev);
  } catch (err) {
    console.error('[agent-core] replay error:', err);
  }
  caughtUp = true;
  for (const ev of buffer) writeEvent(ev);

  // 用「最新」状态判断终态（避免连接建立瞬间的 stale 快照）；若终态但未发过 done/error，补发一条，
  // 保证客户端 onDone/onError 一定触发（已完成 run 的恢复场景）。
  if (!ended) {
    const fresh = await getRunForUser(runId, userId).catch(() => run);
    const st = fresh?.status || run.status;
    // 收尾时 done 先落库、done 事件后发(一轮答完就先记 done,免得崩在发事件之前被当成没答完续跑):这段空档里
    // run 还在本进程收尾,真的 done 事件(带 toolOffsets / truncated)马上就到 —— 别抢先补一条残缺的,等订阅送来。
    const settlingLive = st === 'done' && isRunLive(runId);
    if (['done', 'failed', 'aborted', 'interrupted'].includes(st) && !settlingLive) {
      const result = typeof fresh?.result === 'string' ? safeParse(fresh.result) : fresh?.result;
      if (st === 'done') {
        writeEvent({ seq: lastSent + 1, type: 'done', payload: { content: result?.content ?? '', ...(result?.delivery?.v === 1 && { delivery: result.delivery }) } });
      } else if (st === 'interrupted') {
        // 与 run 收尾时发的那条同形(agentLoop catch):error 'interrupted' + aborted + interrupted 原因(从 error 'interrupted:<原因>' 取)
        const why = String(fresh?.error || '').replace(/^interrupted:/, '');
        writeEvent({ seq: lastSent + 1, type: 'error', payload: { error: 'interrupted', aborted: true, ...(isInterruptReason(why) ? { interrupted: why } : {}) } });
      } else {
        writeEvent({ seq: lastSent + 1, type: 'error', payload: { error: fresh?.error || st, aborted: st === 'aborted' } });
      }
      endStream();
    }
  }
});

function safeParse(s: any): any {
  if (s == null) return null;
  if (typeof s !== 'string') return s;
  try { return JSON.parse(s); } catch { return null; }
}

// 中止
router.post('/agent/runs/:id/abort', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const run = await getRunForUser(req.params.id, userId);
    if (!run) return res.status(404).json({ detail: 'Run not found' });
    abortRun(req.params.id, { byUser: true });
    const settled = await waitForRunSettlement(req.params.id);
    const fresh = await getRunForUser(req.params.id, userId);
    // success 只代表接受取消;settled + status 才代表已退出。字段向后兼容现有客户端/网关。
    res.json({ success: true, settled, status: fresh?.status || run.status });
  } catch (err: any) {
    res.status(500).json({ detail: err?.message || 'Failed to abort run' });
  }
});

// Cancel only the optional idle summary, bound to an explicit operation and run owner.
router.post('/agent/runs/:id/compaction/skip', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const operationId = req.body?.operationId;
    if (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(operationId)) {
      return res.status(400).json({ detail: 'operationId is required' });
    }
    const run = await getRunForUser(req.params.id, req.user!.userId);
    if (!run) return res.status(404).json({ detail: 'Run not found' });
    const result = skipRunCompaction(req.params.id, operationId);
    return res.status(result.ok || result.reason === 'already_settled' ? 200 : 409).json(result);
  } catch (err: any) {
    res.status(500).json({ detail: err?.message || 'Failed to skip compaction' });
  }
});

async function admitRunInput(req: AuthRequest, res: Response) {
  const run = await getRunForUser(req.params.id, req.user!.userId);
  if (!run) {
    res.status(404).json({ detail: 'Run not found' });
    return;
  }
  const remote = parseRemoteOrigin(req.headers);
  if (remote) {
    const stored = await deps().state.getAgentConfig(String(run.session_id)).then(storedConfigForAdmission, () => UNREADABLE);
    const code = modeEntryDenied(stored, 'steer-remote');
    if (code) {
      res.status(409).json({ detail: 'Not available in this mode', code });
      return;
    }
  }
  return { remote };
}

router.post('/agent/runs/:id/partial', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { text, seq, attachments, images, readerId, utteranceId, withdraw } = req.body || {};
    const limit = Math.min(2000, Number(process.env.TANGU_MAX_INPUT_CHARS) || 400_000);
    if ((withdraw !== true && (typeof text !== 'string' || !text.trim() || text.length > limit)) || !Number.isSafeInteger(seq) || seq < 0 || attachments?.length || images?.length) {
      return res.status(400).json({ accepted: false });
    }
    const admission = await admitRunInput(req, res);
    if (!admission) return;
    if (typeof readerId !== 'string' || typeof utteranceId !== 'string' || !utteranceId || utteranceId.length > 100) return res.json({ accepted: false });
    const accepted = offerPartial(req.params.id, withdraw === true ? '' : text, seq, readerId, utteranceId);
    if (accepted && admission.remote) taintRunRemote(req.params.id, admission.remote);
    res.json({ accepted });
  } catch {
    res.status(500).json({ accepted: false });
  }
});

router.post('/agent/runs/:id/steer', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const { message, attachments } = req.body || {};
    // flush 复用 steer 路由(不另开端点)。⚠️ 云端网关不在本进程跑 loop:它必须按 run 亲和把 steer
    // 代理到 worker(server/microserver/agent-core/fleetDispatch.ts,2026-09-27 前漏了 → 恒 409 not_active)。
    // A flush only wakes already queued input. It never cancels the task or resends text.
    if (req.body?.flush === true) {
      const run = await getRunForUser(req.params.id, userId);
      if (!run) return res.status(404).json({ detail: 'Run not found' });
      const ok = expediteSteer(req.params.id);
      return res.status(ok ? 200 : 409).json({ ok, reason: ok ? undefined : 'not_active' });
    }
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ detail: 'message is required' });
    }
    const MAX_INPUT_CHARS = Number(process.env.TANGU_MAX_INPUT_CHARS) || 400_000;
    if (message.length > MAX_INPUT_CHARS) {
      return res.status(400).json({ detail: `消息过长(${message.length.toLocaleString()} 字符,上限 ${MAX_INPUT_CHARS.toLocaleString()})。` });
    }
    const admission = await admitRunInput(req, res);
    if (!admission) return;
    const { remote } = admission;
    const userMessageId = uuidv4();
    const make = normalizeMake(req.body.make);
    let live: Promise<void> | undefined;
    const ok = enqueueSteer(req.params.id, {
      id: userMessageId,
      content: message,
      voice: !remote && req.body.voice_call === true,
      ...(typeof req.body.readerId === 'string' && typeof req.body.utteranceId === 'string' && req.body.utteranceId.length <= 100 &&
        { readerId: req.body.readerId, utteranceId: req.body.utteranceId }),
      attachments: Array.isArray(attachments) ? attachments : [],
      ...(Array.isArray(req.body.images) && { images: req.body.images }),
      // 远端插话不把本机前台命令挪进后台(染色在入队之后,订阅者在入队时就被叫到,只能看消息自己的标记)
      ...(remote ? { viaRemote: true } : {}),
      // 「另起话题」(输入区 ⌘Enter / 发送键菜单):手头没做完的挪到独立会话,这句在这里答(agentLoop.NEW_TOPIC_NOTE)
      ...(req.body?.newTopic === true ? { newTopic: true } : {}),
      ...(make ? { make } : {}),
    }, commit => { live = commit; });
    if (!ok) return res.status(409).json({ detail: 'run not active', reason: 'not_active' });
    // 远端 steer 本机 run:注入的文字从下一迭代起驱动它 → 染色,审批闸 / 路径策略 / 验证命令从此按远程钳制(C3)。
    // 只在入队成功后登记(失败的 steer 不占表);与 enqueueSteer 同一同步段,loop 在迭代边界消费前必已染上。
    if (remote) taintRunRemote(req.params.id, remote);
    if (live) {
      await live;
      return res.json({ ok: true, userMessageId, delivered: 'tool' });
    }
    res.json({ ok: true, userMessageId });
  } catch (err: any) {
    res.status(500).json({ detail: err?.message || 'Failed to steer run' });
  }
});

// 撤回一条尚未注入的转向消息(前端「删除 / ↑撤回编辑」)。已注入或 run 已终结 → 404,
// 前端据此判断「来不及了」(消息已进对话或已被丢弃)。
router.delete('/agent/runs/:id/steer/:messageId', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const run = await getRunForUser(req.params.id, req.user!.userId);
    if (!run) return res.status(404).json({ detail: 'Run not found' });
    const ok = cancelSteer(req.params.id, req.params.messageId);
    if (!ok) return res.status(404).json({ detail: 'steer message not queued', reason: 'not_queued' });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ detail: err?.message || 'Failed to cancel steer' });
  }
});

export default router;
