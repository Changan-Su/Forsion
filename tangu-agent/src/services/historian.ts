/**
 * 云端 Historian(网关进程跑;worker 恒 historian:false,本地形态由 localHistorian 负责)。两条路:
 * ① AI Studio 会话:周期扫描「空闲超过 idleMinutes 且自上次复盘后有新活动」的会话,有值得留痕的就追加一条日志。
 * ② tangu 会话(web/安卓):与桌面同一套规则(12-04 方案 B「史官退场」)—— thin worker 跑完一轮经 state-API 把 run 写成 done,
 *    SqlStateStore 的 run-done 监听回调 onCloudRunDone:第一轮只看用户的话起标题;主模型几轮没记就补记一次(按用户自己的
 *    「每几轮」,缺省 3,第 1 轮也看)。按实际用量扣用户主额度(补记打 muse/ 标签,但网关这条扣费路还不分桶,见下文)。
 *
 * 触发标记：每趟（含判定为「无内容」）都置 chat_sessions.historian_last_summary_at=NOW()，
 * 配合扫描谓词 `last IS NULL OR last < updated_at`，保证只在会话有**新活动**后才再扫，不重复处理。
 * 成本：背景任务、用户未主动发起 → 只记 usage（projectSource='ai-studio-historian'），默认不扣用户配额。
 */
import { withoutPluginLines } from '../contracts/modeProvenance.js';
import { query, getOlderThanSql } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { claudeThinkingHeadroom } from '../llm/openaiCompat.js';
import type { ChatMessage } from '../core/types.js';
import { historianConfig } from './historianConfig.js';
import { runWithUserAgentScope } from '../seams/runContext.js';
import { loadUserHistorianConfig } from './historianConfig.js';
import { offScript } from '../core/scriptCheck.js';
import { setRunDoneListener } from './stateStore/sqlStateStore.js';
import { isPlaceholderTitle, userTurns } from './localHistorian.js';
import { fillInCursor, fillInDue, fillInDetail, FILLIN_ACTION } from './memoryFillIn.js';
import { backgroundClientTag } from '../core/version.js';
import { v4 as uuidv4 } from 'uuid';
import { cloudGetAgent } from '../agents/cloudAgentStore.js';
import { resolveMemorySlug } from '../agents/agentRegistry.js';
import { redactSecrets } from '../core/redact.js';
import { REMEMBER_FACT_MAX_CHARS } from '../tools/builtin/memoryLog.js';
import { HISTORIAN_EMOJI_FIELD } from '../core/sessionEmoji.js';
import { applyHistorianEmoji } from './sessionEmoji.js';

// ── 注入依赖的 lazy 别名(保持下方调用点不变)──
const resolveModelAndKey = (modelId: string) => deps().brain.llm.resolveModelAndKey(modelId);
const buildProviderPayload = (opts: any) => deps().brain.llm.buildProviderPayload(opts);
const streamProviderCompletion = (opts: any) => deps().brain.llm.streamProviderCompletion(opts);
const calculateCost = (modelId: string, tin: number, tout: number, model?: any) => deps().billing.calculateCost(modelId, tin, tout, model);
const consumeTokenPoints = (userId: string, amount: number) => deps().billing.consumeTokenPoints(userId, amount);
const canConsumeTokenPoints = (userId: string, amount: number) => deps().billing.canConsumeTokenPoints(userId, amount);
const logApiUsage = (...args: any[]) => (deps().billing.logApiUsage as any)(...args);
const getUserById = (id: string) => deps().brain.users.getUserById(id);
const appendLogEntry = (userId: string, text: string) => deps().brain.memory.appendLogEntry(userId, text);

const BATCH = 20;
const MAX_TRANSCRIPT_CHARS = 6000;
// 只复盘近 24h 有活动的会话:开关打开那一刻,historian_last_summary_at 为空的历史会话全都满足谓词,
// 不设回看窗就会把几个月前的会话重新起标题、把旧对话当「今天」写进 LOG。
const LOOKBACK_MINUTES = 24 * 60;
const MEMORY_MAX_PER_PASS = 3;
const MEMORY_CONTEXT_CHARS = 3000; // 注入现有记忆的**尾部**(最新条目),防重复;头部是最老的条目
// redactSecrets 只认得出 sk-/ghp_ 之类的令牌形状;「数据库密码是 hunter2」这种自由文本靠提示词不可靠 → 提到凭据的候选整条丢。
// ponytail: 关键词黑名单,会误杀「用户偏好用 1Password」这类无害条目;误杀只是少记一条,漏放是凭据进长期记忆。
const CREDENTIAL_RE = /password|passwd|passphrase|secret|token|api[ _-]?key|private key|credential|密码|口令|密钥|私钥|令牌|验证码/i;
const HISTORIAN_CHARGE_USER = false; // AI Studio 空闲复盘:背景任务默认不扣用户配额;置 true 则按 cost 扣(tangu 按轮版恒扣)
const JUDGE_TIMEOUT_MS = 90_000; // 与桌面 Historian 的执行槽预算一致;上游挂住不能把网关的并发槽永久占住
const MAX_CONCURRENT = 8;        // 全网关同时在跑的按轮维护上限;满了本轮跳过(不排队),下个到点轮再来

const HISTORIAN_PROMPT =
  'You are a "historian". Below is a recent conversation between a user and an AI. ' +
  'If it contains facts, conclusions, or outputs worth recording long-term (e.g. a task was completed, a clear conclusion was reached, a file was generated, or the user expressed a clear long-term preference), ' +
  "write a single concise log entry in the language the conversation itself is written in (≤60 characters; no pleasantries, do not restate the whole text, no quotes). " +
  'If there is nothing worth recording, reply with a single word: NOTHING. ' +
  'Do not output anything other than the log entry or NOTHING.';

type Resolved = Awaited<ReturnType<typeof resolveModelAndKey>>;

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** 启动 historian:AI Studio 周期扫描(默认每 2min)+ tangu 按轮监听。幂等;admin enabled=false 时两路都空跑。 */
export function startHistorian(intervalMs = 120_000): void {
  if (timer) return;
  timer = setInterval(() => { void tick(); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  setRunDoneListener((runId) => { void onCloudRunDone(runId); });
}

/** 停止 historian(dispose/热加载用)。 */
export function stopHistorian(): void {
  if (timer) { clearInterval(timer); timer = null; }
  setRunDoneListener(null);
}

/** 单趟扫描(startHistorian 的定时体;导出供台架直接驱动)。 */
export async function tick(): Promise<void> {
  const cfg = historianConfig();
  if (!cfg.enabled || !cfg.modelId) return; // admin 未开启 / 未配模型 → 空跑
  if (running) return; // 防 tick 重叠
  running = true;
  try {
    const rows = await query<any[]>(
      `SELECT s.id, s.user_id
         FROM chat_sessions s
        WHERE s.app_id = 'ai-studio'
          AND s.archived = FALSE
          AND ${getOlderThanSql('s.updated_at', cfg.idleMinutes)}
          AND NOT (${getOlderThanSql('s.updated_at', LOOKBACK_MINUTES)})
          AND (s.historian_last_summary_at IS NULL OR s.historian_last_summary_at < s.updated_at)
        ORDER BY s.updated_at ASC
        LIMIT ?`,
      [BATCH],
    );
    if (!rows.length) return;

    // 整批共用一次模型解析；失败（如配置的模型被禁用）则本 tick 跳过，下 tick 重试（不标记，不丢会话）。
    let resolved: Resolved;
    try {
      resolved = await resolveModelAndKey(cfg.modelId);
    } catch (e: any) {
      console.warn('[historian] 解析摘要模型失败（检查 admin 配置的模型是否启用）:', e?.message || e);
      return;
    }

    for (const r of rows) {
      try {
        await summarizeSession(r.id, r.user_id, cfg.modelId, resolved);
      } catch (e: any) {
        console.warn(`[historian] session ${r.id} 复盘失败:`, e?.message || e);
      }
    }
  } catch (e: any) {
    console.warn('[historian] tick failed:', e?.message || e);
  } finally {
    running = false;
  }
}

const markPass = (sessionId: string) =>
  query(`UPDATE chat_sessions SET historian_last_summary_at = CURRENT_TIMESTAMP WHERE id = ?`, [sessionId]).catch(() => {});

/** 最近消息（去空 / 去 tool 行）拼 transcript 并截断兜成本；空串 = 无可复盘内容。 */
async function buildTranscript(sessionId: string): Promise<string> {
  const msgs = await query<any[]>(
    `SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY timestamp DESC LIMIT 30`,
    [sessionId],
  );
  msgs.reverse();
  const lines: string[] = [];
  for (const m of msgs) {
    const role = m.role === 'model' ? 'assistant' : m.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const content = String(m.content || '').trim();
    if (!content) continue;
    lines.push(`${role === 'user' ? 'User' : 'Assistant'}: ${content}`); // 标签别用中文:模型会拿它当「用户的语言」
  }
  let transcript = lines.join('\n').trim();
  if (transcript.length > MAX_TRANSCRIPT_CHARS) transcript = transcript.slice(-MAX_TRANSCRIPT_CHARS);
  return transcript;
}

async function summarizeSession(sessionId: string, userId: string, modelId: string, resolved: Resolved): Promise<void> {
  const transcript = await buildTranscript(sessionId);
  if (!transcript) { await markPass(sessionId); return; } // 无可复盘内容，仍标记避免重扫

  const { model, apiKey, baseUrl, apiModelId } = resolved;
  const messages = [
    { role: 'system', content: HISTORIAN_PROMPT },
    { role: 'user', content: transcript },
  ] as ChatMessage[];
  const payload = await buildProviderPayload({
    model, apiModelId, messages,
    projectSource: '', // 不叠 ai-studio 项目层，保持 historian 指令干净
    temperature: 0.3,
    // 不给档位 = 关思考;Claude 自适应族在托管 prefix 档下照样会想,300 会被吃光(别的模型照旧)
    maxTokens: 300 + claudeThinkingHeadroom({ model, apiModelId }),
    stream: true,
  });
  const res = await streamProviderCompletion({ apiKey, baseUrl, payload });

  // 记 usage（默认不扣配额）。失败不阻断。
  try {
    const user = await getUserById(userId);
    const cost = await calculateCost(modelId, res.usage.prompt_tokens, res.usage.completion_tokens);
    await logApiUsage(
      user?.username || userId, modelId, model.name, model.provider,
      res.usage.prompt_tokens, res.usage.completion_tokens, true, undefined, 'ai-studio-historian', cost,
    );
    if (HISTORIAN_CHARGE_USER) await consumeTokenPoints(userId, cost).catch(() => {});
  } catch { /* 记账失败不阻断复盘 */ }

  const out = String(res.content || '').trim();
  const skip = !out || out.toUpperCase() === 'NOTHING' || out.length < 4 || out.length > 200;
  if (!skip) {
    await appendLogEntry(userId, out).catch((e: any) => console.warn('[historian] appendLog failed:', e?.message || e));
  }
  await markPass(sessionId); // 无论是否写日志都标记本趟
}

// ── tangu 云端会话(web/安卓)的按轮那一半:第一轮标题 + 记忆补记(12-04 方案 B,与桌面同一套规则) ─────────────
// 桌面 localHistorian 挂在引擎的 run 钩子上;云端 run 在 thin worker 跑(无库、无持久文件),所以由网关在 worker 上报 done 时触发。
//   - 标题:标题还是占位时起一次(缺省第一轮),只看用户发的话(这几轮 run 的输入原话),同一次选图标;太短 / 只有附件等下一句,最多第 3 句。
//   - 补记:上一次补记或上一次成功的 remember 之后完成了 everyRounds 轮就补一次(第 1 轮也看;游标 memoryFillIn.ts,从库里现算)。
//     记忆只追加、不改写(云端主模型改删记忆要等逐条接口,方案第 4 步):候选过与桌面同款的 No-op 门,经 seam 的 appendMemoryEntry(去重 + 软上限)落库,
//     每趟限 3 条、并把现有记忆尾部喂进去防重复。当天日志 12-04 撤掉(主模型 log_event 自己写)。
// ⚠️ 计费缺口:补记的调用打 muse/ 标签(用量归因),但网关进程内扣费经接缝的两参 consumeTokenPoints,落的仍是主额度(AI 额度)——
//   server 的接缝不转额度桶,要进后台额度得 server 那边给 consumeTokenPoints 加桶参数(随第 4 步一起做)。标题本来就留在 AI 额度。

const busySessions = new Set<string>();
// ponytail: 同一会话最后维护过的轮次,防 done 重报(重试的状态 POST)重复写记忆;进程内 Map,单网关够用,
// 多网关实例会各跑一次 —— 要跨实例去重得落库(如 special_agent_log 唯一键)。上限到了整表清空,代价是极少数重复一趟。
const lastRound = new Map<string, number>();
/** 补记的用量标签(卜算子的 muse/ 族)。 */
const museTag = (): string => backgroundClientTag('muse');
const TITLE_MAX_ROUND = 3;
const TITLE_MIN_CHARS = 4;

/** 模型:用户显式选的 → admin 配的 → tangu 的辅助模型槽 → tangu 对话默认。
 *  不用 resolveBackgroundModelId:网关的 profile.appId 是 ai-studio 基线,查到的是别的 app 的槽。 */
async function resolveModel(userModel: string, adminModel: string): Promise<string> {
  if (userModel || adminModel) return userModel || adminModel;
  try {
    const r = await deps().brain.models.listModelsForProject?.('tangu');
    return String(r?.backgroundModelId || r?.defaultModelId || '');
  } catch { return ''; }
}

const logActivity = (userId: string, action: string, detail: string, sessionId: string) =>
  query(`INSERT INTO special_agent_log (id, user_id, agent, action, detail, session_ref) VALUES (?, ?, 'historian', ?, ?, ?)`,
    [uuidv4(), userId, action, detail.slice(0, 1000), sessionId]).catch((e: any) => console.warn(`[historian] 写活动记录失败(${action}):`, e?.message || e));

/** run 落成 done 的回调(SqlStateStore 监听,fire-and-forget,绝不抛)。 */
export async function onCloudRunDone(runId: string): Promise<void> {
  try {
    const admin = historianConfig();
    if (!admin.enabled) return; // 平台总开关
    const run = (await query<any[]>(`SELECT session_id, user_id FROM agent_runs WHERE id = ? LIMIT 1`, [runId]))[0];
    if (!run?.session_id) return;
    const sessionId = String(run.session_id);
    const userId = String(run.user_id);
    const user = await loadUserHistorianConfig(userId);
    // 两样各自的开关(12-05):起标题看 autoTitle,补记看 fillIn;都关才整轮不做
    if (!user.fillIn && !user.autoTitle) return;
    const s = (await query<any[]>(
      `SELECT id, title, title_manual, emoji, emoji_manual, agent_config, kind, app_id, archived FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`,
      [sessionId, userId],
    ))[0];
    if (!s || s.app_id !== 'tangu' || (s.kind && s.kind !== 'user') || s.archived === true || s.archived === 1) return;
    const cursor = await fillInCursor(sessionId);
    const round = cursor.rounds;
    if (round < 1) return;
    if ((lastRound.get(sessionId) || 0) >= round) return;
    const titleMaybe = user.autoTitle && !s.title_manual && round <= TITLE_MAX_ROUND;
    const fillDue = user.fillIn && fillInDue(cursor, user.everyRounds);
    if (!titleMaybe && !fillDue) return;
    if (busySessions.has(sessionId) || busySessions.size >= MAX_CONCURRENT) return;
    busySessions.add(sessionId);
    let titleFailed = false;
    try {
      const modelId = await resolveModel(user.modelId, admin.modelId);
      if (modelId) {
        const row = { ...s, user_id: userId };
        // 两样各自兜错:起标题失败(上游报错)不连带跳过这一轮的补记;补记跑完落了标记,重报时游标不再到点,只重试标题
        if (titleMaybe) await titleFromUserWords(row, modelId, round, user.autoEmoji).catch((e: any) => { titleFailed = true; console.warn(`[historian] tangu session ${sessionId.slice(0, 8)} 起标题失败:`, e?.message || e); });
        if (fillDue) await fillInTanguSession(row, modelId, cursor.lastDoneRunId);
      }
      // 跑完才记轮次:超时 / 上游报错的这一轮,done 重报时还能再来(在飞期间的重报由 busySessions 挡)
      if (titleFailed) return;
      if (lastRound.size > 50_000) lastRound.clear();
      lastRound.set(sessionId, round);
    } finally {
      busySessions.delete(sessionId);
    }
  } catch (e: any) {
    console.warn(`[historian] tangu run ${runId} 维护失败:`, e?.message || e);
  }
}

/** 额度预检 + 一次调用 + 按实际用量扣用户主额度(不论输出能否用 —— 模型已经跑了)。预检不过 → null(静默跳过这一轮,不报错、不欠费)。 */
async function chargedCompletion(userId: string, modelId: string, messages: ChatMessage[], maxTokens: number, estChars: number, source: string, client?: string): Promise<string | null> {
  const { model, apiKey, baseUrl, apiModelId } = await resolveModelAndKey(modelId);
  const est = await calculateCost(modelId, (estChars + 2000) / 4, maxTokens, model).catch(() => 0);
  const pre = await canConsumeTokenPoints(userId, est).catch(() => ({ ok: false }));
  if (!pre.ok) return null;
  const signal = AbortSignal.timeout(JUDGE_TIMEOUT_MS);
  const payload = await buildProviderPayload({
    model, apiModelId, messages,
    projectSource: '',
    temperature: 0.3,
    maxTokens: maxTokens + claudeThinkingHeadroom({ model, apiModelId }), // Claude 自适应族另留思考余量,别的模型照旧
    stream: true,
    signal,
    thinkingLevel: 'low', // 不给 = 关思考。只给到 low:DeepSeek 类端点按 high 思考时,推理吃光上限、只剩空正文
    ...(client ? { client } : {}),
  });
  const res = await streamProviderCompletion({ apiKey, baseUrl, payload, provider: (model as any)?.provider, signal });
  try {
    const cost = await calculateCost(modelId, res.usage.prompt_tokens, res.usage.completion_tokens, model);
    await consumeTokenPoints(userId, cost).catch((e: any) => console.warn(`[historian] tangu 扣费失败 user=${userId} cost=${cost}:`, e?.message || e));
    const user = await getUserById(userId);
    await logApiUsage(
      user?.username || userId, modelId, model.name, model.provider,
      res.usage.prompt_tokens, res.usage.completion_tokens, true, undefined, source, cost,
      ...(client ? [undefined, client] : []),
    );
  } catch { /* 记账失败不阻断维护 */ }
  return String(res.content || '');
}

/** 起标题:只看用户发的话,同一次选图标。起过(哪怕模型给的就是占位)就不再起。 */
async function titleFromUserWords(row: { id: string; user_id: string; title: any; emoji?: string | null; emoji_manual?: any }, modelId: string, round: number, autoEmoji: boolean): Promise<void> {
  const sessionId = String(row.id);
  const userId = String(row.user_id);
  if ((await query<any[]>(`SELECT 1 AS one FROM special_agent_log WHERE session_ref = ? AND agent = 'historian' AND action = 'title_updated' LIMIT 1`, [sessionId])).length) return;
  let turns = await userTurns(sessionId);
  if (!turns.length) {
    // 老 worker 建的 run 没存输入原话:退回会话里用户的消息(不含 Agent 回复)
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = ? AND role = 'user' ORDER BY timestamp ASC LIMIT ${TITLE_MAX_ROUND}`, [sessionId]).catch(() => []);
    turns = rows.map((r) => ({ text: String(r.content || '').trim(), files: [] as string[] })).filter((t) => t.text);
  }
  const current = String(row.title || '');
  if (!turns.length || !isPlaceholderTitle(current, turns[0].text)) return;
  const used = turns.slice(0, TITLE_MAX_ROUND);
  const words = used.map((t) => t.text).join('\n');
  if (words.replace(/\s+/g, '').length < TITLE_MIN_CHARS && round < TITLE_MAX_ROUND) return; // 太短 / 只有附件:等下一句
  const wantEmoji = autoEmoji && !row.emoji && !row.emoji_manual;
  const said = used.map((t) => `User: ${t.text}${t.files.length ? `${t.text ? '\n' : ''}[Attachments: ${t.files.join(', ')}]` : ''}`).join('\n').slice(0, 1500);
  const sys =
    'Write a title for a chat session from the user\'s own messages below: a short phrase capturing what the user wants, in the language the conversation itself is written in — match the user\'s own messages, never translate; ' +
    'at most 20 characters for Chinese, Japanese or Korean, otherwise at most 6 words. Only the user\'s words are shown, never the assistant\'s replies. Attachments appear by file name only. ' +
    `Output STRICT JSON (no markdown fence): {"title": string${wantEmoji ? ', "emoji": string' : ''}}${wantEmoji ? `\n${HISTORIAN_EMOJI_FIELD}` : ''}`;
  // 起标题留在 AI 额度(不打 muse/),后台额度用完也照样有标题
  const out = await chargedCompletion(userId, modelId, [{ role: 'system', content: sys }, { role: 'user', content: `[User's messages]\n${said}` }] as ChatMessage[], 200, said.length, 'tangu-historian');
  if (out == null) return;
  const j = parseJson(out);
  if (!j) { console.warn(`[historian] tangu session ${sessionId} 标题输出不是 JSON(${out.length} 字,原文不进日志)`); return; }
  // 标题也可能把用户贴的令牌复述出来 → 同样脱敏
  const title = redactSecrets(String(j.title ?? '').trim().replace(/^["'《「]+|["'》」]+$/g, '')).slice(0, 60);
  // 写成了用户没用过的文字(英文对话出中文标题,见 core/scriptCheck.ts)→ 这次不改名;云端这路没有改写重试,下一轮再来
  if (!title || title.length < 2 || offScript(title, words)) return;
  // CAS:扫描到写回之间用户手改过标题就不覆盖。
  const hit = await query<any[]>(`UPDATE chat_sessions SET title = ? WHERE id = ? AND COALESCE(title, '') = ? AND title_manual = FALSE RETURNING id`, [title, sessionId, current])
    .catch((e: any) => { console.warn('[historian] tangu 标题更新失败:', e?.message || e); return []; });
  if (!hit.length) return;
  await logActivity(userId, 'title_updated', title, sessionId);
  if (wantEmoji && (await loadUserHistorianConfig(userId)).autoEmoji) {
    await applyHistorianEmoji(sessionId, userId, j.emoji)
      .catch((e: any) => console.warn('[historian] tangu icon update failed:', e?.message || e));
  }
}

const TANGU_FILLIN_PROMPT =
  'You work in the background on a chat session between a user and an AI assistant, filling in long-term memory the assistant did not record itself. ' +
  'Based on the recent conversation below, output STRICT JSON (no markdown fence): {"memory": string[]}\n' +
  '- "memory": NEW long-term memory entries about the user (usually an empty array). ' +
  'Include an entry ONLY if a future conversation would plausibly go better because of it: stable facts or preferences the user stated or enforced, ' +
  'high-leverage procedural knowledge proven to work, landmines to avoid. ' +
  'Never include: one-off requests, temporary or task-status facts, summaries of what happened, restated common knowledge, ' +
  'or anything already covered by [Existing memory]. ' +
  "One short self-contained sentence per entry, in the language the conversation itself is written in; replace any token/key/password with [REDACTED]. " +
  `At most ${MEMORY_MAX_PER_PASS} entries. When in doubt, leave it out — an empty array is the normal outcome.\n` +
  'Output nothing other than the JSON object.';

function parseJson(raw: string): any {
  let s = String(raw || '').trim();
  if (s.startsWith('```')) s = s.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
  try { const j = JSON.parse(s); return j && typeof j === 'object' ? j : null; } catch { return null; }
}

/** 补记的候选过闸:≤3 条、超长丢、提到凭据的整条丢、令牌形状脱敏。 */
function memoryCandidatesOf(j: any): string[] {
  return (Array.isArray(j?.memory) ? j.memory : [])
    .map((c: unknown) => redactSecrets(String(c ?? '').replace(/\s*[\r\n]+\s*/g, '; ').trim()))
    .filter((c: string) => c.length >= 4 && c.length <= REMEMBER_FACT_MAX_CHARS && c.toUpperCase() !== 'NOTHING' && !CREDENTIAL_RE.test(c))
    .slice(0, MEMORY_MAX_PER_PASS);
}

async function fillInTanguSession(
  row: { id: string; user_id: string; agent_config: any },
  modelId: string,
  lastDoneRunId: string | undefined,
): Promise<void> {
  const sessionId = String(row.id);
  const userId = String(row.user_id);
  // 会话绑定 agent → 记忆落该 agent 的记忆域(cloudGetAgent 含内置预设兜底,resolveMemorySlug 折叠 shareDefaultMemory);
  // 绑了 agent 却解析不出(删了 / 读库失败)→ 记忆域未知:这一趟不补,免得这段对话的事实落进默认记忆、串给无关会话。
  let memSlug: string | undefined;
  try {
    const raw = row.agent_config;
    const cfg0 = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    if (cfg0?.agentSlug) {
      const def = await cloudGetAgent(userId, String(cfg0.agentSlug)).catch(() => null);
      if (!def) return;
      memSlug = resolveMemorySlug(def);
    }
  } catch { return; }
  const transcript = await buildTranscript(sessionId);
  if (!transcript) return;
  // 记忆域用 als.run 包住整段(不用 enterWith):回调跑在上报 done 的请求链上,不能改它的上下文,也不能串给别的会话。
  await runWithUserAgentScope(userId, memSlug || '', async () => {
    let existingMemory = '';
    // 插件模式记下的行不给:补记的模型会照抄它们写回成不带来源记号的新条目,那句指令就洗成了普通记忆
    try { existingMemory = withoutPluginLines(String((await deps().brain.memory.getMemory(userId)).content || '')).slice(-MEMORY_CONTEXT_CHARS); } catch { /* 读不到就不给 */ }
    const out = await chargedCompletion(userId, modelId, [
      { role: 'system', content: TANGU_FILLIN_PROMPT },
      { role: 'user', content: `[Existing memory]\n${existingMemory || '(empty)'}\n\n[Conversation]\n${transcript}` },
    ] as ChatMessage[], 800, MEMORY_CONTEXT_CHARS + transcript.length, 'tangu-historian', museTag());
    if (out == null) return;
    const j = parseJson(out);
    if (!j) { console.warn(`[historian] tangu session ${sessionId} 补记输出不是 JSON(${out.length} 字,原文不进日志)`); return; }
    const facts = memoryCandidatesOf(j);
    for (const fact of facts) {
      const r = await deps().brain.memory.appendMemoryEntry(userId, fact, { dedup: true })
        .catch((e: any) => { console.warn('[historian] tangu appendMemory failed:', e?.message || e); return null; });
      if (r?.appended) console.log(`[historian] tangu session ${sessionId.slice(0, 8)} 补记进长期记忆 1 条(${memSlug || 'default'})`); // 不打原文:记忆内容不进服务端日志
      if (r?.reason === 'full') break;
    }
    // 补记跑完就落标记(哪怕一条没出):「没记的轮数」从这一轮重新数。回答里没有 memory 字段 = 没答,不落,下一轮再来
    if (!Array.isArray((j as any).memory)) { console.warn(`[historian] tangu session ${sessionId.slice(0, 8)} 补记回答里没有 memory 字段,不落标记`); return; }
    if (lastDoneRunId) await logActivity(userId, FILLIN_ACTION, fillInDetail(lastDoneRunId, `candidates=${facts.length}`), sessionId);
  });
}
