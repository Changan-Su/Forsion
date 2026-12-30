import { deliveriesFor } from '../services/deliveryHistory.js';
import { acknowledgeSessionRead } from '../services/sessionRead.js';
/**
 * 会话 CRUD + 历史消息 + 会话级 agent 配置(桌面/多端客户端用;handler 自带 authMiddleware)。
 *   GET    /agent/sessions?archived=&limit=        列出本人本 app 的会话(updated_at 降序)
 *   POST   /agent/sessions { title?, model_id?, emoji? }
 *   PATCH  /agent/sessions/:id { title?, archived?, model_id?, emoji? }
 *   DELETE /agent/sessions/:id                     显式级联(messages/runs/steps/events——standalone 无 FK CASCADE)
 *   GET    /agent/sessions/:id/messages?limit=&before=
 *   POST   /agent/sessions/:id/messages/delete { ids }  按 id 截断消息(编辑重发 / 重新生成前清掉该点及之后)
 *   GET    /agent/sessions/:id/config              读 agent_config(enabledSkillIds/execMode/approvalMode/…)
 *   PUT    /agent/sessions/:id/config              整体替换 agent_config
 *   GET    /agent/sessions/:id/card-marks          任务卡 / 作品卡「处理过了」的记录 { marks }(services/cardMarks.ts)
 *   POST   /agent/sessions/:id/card-marks { marks }  按键并进(只加不减),回并好的整表 { marks }
 *   POST   /agent/sessions/:id/aside { question, quote?, thread?, attachments?, model_id?, thinking_level?, vision_mode?, vision_model_id? }  旁聊 /btw(SSE;答完存进 chat_asides)
 *   POST   /agent/sessions/:id/suggest { run_id? }  输入建议(JSON { suggestion };空串 = 没有)
 */
import { Router, type Response } from 'express';
import { L } from '../tui/i18n.js';
import { createHash } from 'node:crypto';
import { usageSessionKeyOf } from '../core/usageSession.js';
import { markedAmadeusRoots } from '../contracts/sessionDefaults.js';
import { v4 as uuidv4 } from 'uuid';
import { authMiddleware, AuthRequest, sendInternalError } from '../core/http.js';
import { getDbType, messageTimeOrder, query, sqliteLikely } from '../core/db.js';
import { dbTimeMs, liveRunStatus } from '../services/runStatus.js';
import { chatCardRows, chatHistoryPage } from '../services/chatHistoryPage.js';
import { failedRunsFor } from '../services/failedRuns.js';
import { uiStateSeenFor } from '../services/uiStateSeen.js';
import { messageMakesFor } from '../services/messageMakes.js';
import { normalizeSessionEmoji } from '../core/sessionEmoji.js';
import { resolveProfile } from '../seams/appProfile.js';
import { compactSession, getLatestSummary, rowCoverage, type Checkpoint } from '../services/compaction.js';
import { resolveCompactionSettings, globalCompactionLayer, updateGlobalCompaction, normalizeCompactionLayer, DEFAULT_COMPACTION_SETTINGS } from '../services/compactionSettings.js';
import { estimateTokensRough } from '../services/contextBudget.js';
import { deps } from '../seams/runtime.js';
import { bumpHistoryRevision } from '../services/historyRevision.js';
import { activeSessionIds, sessionHasActiveRun } from '../services/agentLoop.js';
import { queuedSessionIds } from '../llm/channelGate.js';
import { CHILD_RETRY_MESSAGE, childThinkingLevel, resolveChildModel, sendToChildSession, startChildSession } from '../services/childSessions.js';
import { errorKindOfRun } from '../llm/runErrorKind.js';
import { lastQuestions, soloLastLines } from '../services/soloLastLine.js';
import type { RunErrorKind } from '../contracts/runErrorKind.js';
import { museDmSessionId } from '../services/museDm.js';
import { DM_MOVE_MAX, cleanTopic, isAgentDmConfig, listDmTopics, moveDmMessages, renameDmTopic } from '../services/dmTopics.js';
import { staleAllDmTopicMemory } from '../services/dmTopicMemory.js';
import { getAgent, MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { branchSession } from '../services/sessionBranch.js';
import { importConversations, validateImportBody } from '../services/sessionImport.js';
import { changesStatus, libraryOpener, undoChanges } from '../services/tableStore.js';
import { listCheckpoints, restoreCodeSince, restoreCodeCheckpoint, CheckpointNotFoundError, listChanges, type ChangeWindow } from '../services/checkpoints.js';
import { listGitChangesMulti } from '../services/gitChanges.js';
import { extraRootsOf, listProjectRepos, repoCwd } from '../services/gitRepos.js';
import { canonicalProjectPath } from '../services/projectContext.js';
import { deleteSessionCascade } from '../services/sessionCleanup.js';
import { searchSessions, splitTerms, dayArg, fmtDate } from '../services/sessionSearch.js';
import { isValidSlug } from '../agents/agentRegistry.js';
import { isDelegateActive } from '../services/delegateTranscript.js';
import { ensureMemberSession, memberRunConfig } from '../services/teamRuns.js';
import { recoverTeamOutputs } from '../services/teamOutputs.js';
import { withKeyLock } from '../core/keyLock.js';
import { settleTeamPlanMode } from '../services/sessionSettings.js';
import { answerAside, asideAttachmentsTooLarge, asideThinkingLevel, attachmentMetas, deleteAside, listAsides, normalizeAsideInput, saveAside } from '../services/aside.js';
import { suggestNextPrompt } from '../services/promptSuggestion.js';
import { normalizeClientTag } from './runs.js';
import { parseRemoteOrigin, applyRemoteConfigWrite, remoteCwdViolation, remoteCwdErrorBody, remoteOriginMarker } from '../services/remoteOrigin.js';
import { computeSessionMode, isBuiltinMode, parsePluginMode, validModeKey } from '../core/modeTable.js';
import { UNREADABLE, modeEntryDenied, modeGrant, pluginModeSpec, rawConfigIsPluginMode, storedConfigForAdmission } from '../services/pluginModes.js';
import { WORKSPACE_KIND } from '../workspace/runs.js';
import { CardMarksFullError, liveCardMarks, mergeCardMarks, parseStoredCardMarks, readCardMarksBody } from '../services/cardMarks.js';

const router = Router();

// fork_session_id:分叉点那条消息所在的会话(分支的分支挂在树根下,来源支要从消息反查;只在 FROM chat_sessions 不起别名时可用)。
export const SESSION_COLS = 'id, title, summary, model_id, archived, emoji, agent_config, project_path, project_name, projectless, parent_session_id, fork_message_id, '
  + '(SELECT fm.session_id FROM chat_messages fm WHERE fm.id = chat_sessions.fork_message_id) AS fork_session_id, awaiting_user, created_at, updated_at';

/** preset 合法值:缺省/null(= work)、'coding'、'chat'。写接口对非法值 400,不静默折成 work(creview 09-07 E5)。 */
export function validPreset(v: unknown): boolean {
  return v == null || v === 'coding' || v === 'chat';
}

/** 轨道身份类会话事实(建会话写一次、跑过一轮即锁):preset(既有)+ 私聊(Agent / 外部引擎)+ 独立团队。
 *  运行模式键(groupChat / groupAgents)刻意不在此列 —— 它们要在会话中途可进可退。新增一项必须四处同改:
 *  POST 校验、PUT 校验 + 消息数门、本锁、引擎侧(agentLoop 的 pickSessionFacts/bindSessionFacts「存值为准」)。 */
export const LOCKED_SESSION_FACT_KEYS = ['preset', 'soloAgentSlug', 'soloEngineId', 'teamSlug', 'mode', 'modeFingerprint'] as const;
/** 只在建会话那一次写、之后两个配置写口都改不了的键:插件模式、它的声明指纹、那份声明给了什么(ModeGrant)。
 *  后两个另外只有「用新版本继续」(POST …/mode/continue)能换。 */
const CREATE_ONLY_KEYS = ['mode', 'modeFingerprint', 'modeGrant'] as const;
const SOLO_ENGINE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** 会话事实校验:非法返回错误串(写接口 400,不静默折成合法值),合法返回 null。三个轨道身份键互斥。 */
export function validSessionFacts(cfg: Record<string, any> | null | undefined): string | null {
  if (!cfg || typeof cfg !== 'object') return null;
  if (!validPreset(cfg.preset)) return 'invalid preset';
  if (!validModeKey(cfg.mode)) return 'invalid mode';
  // 插件模式第一版不许多人、不许私聊线 / 外部引擎(模式体系方案「边界」):建会话时就拒,不留一条跑不了的会话。
  if (parsePluginMode(cfg.mode) && (cfg.soloAgentSlug != null || cfg.soloEngineId != null || cfg.teamSlug != null || !!cfg.groupChat || cfg.engineId != null)) {
    return 'plugin modes cannot be combined with direct chats, teams or external engines';
  }
  for (const k of ['soloAgentSlug', 'teamSlug'] as const) {
    if (cfg[k] != null && (typeof cfg[k] !== 'string' || !isValidSlug(cfg[k]))) return `invalid ${k}`;
  }
  if (cfg.soloEngineId != null && (typeof cfg.soloEngineId !== 'string' || !SOLO_ENGINE_ID_RE.test(cfg.soloEngineId))) return 'invalid soloEngineId';
  const set = [cfg.soloAgentSlug, cfg.soloEngineId, cfg.teamSlug].filter((v) => v != null).length;
  if (set > 1) return 'soloAgentSlug / soloEngineId / teamSlug are mutually exclusive';
  return null;
}

/** 建会话时带的插件模式能不能落库:只在本机建、而且这个模式此刻装着、能跑(插件在、闸开着)。
 *  这样不会落下一条从一开始就跑不了的插件模式会话。 */
export function pluginModeCreateError(cfg: Record<string, any> | null | undefined, remote: boolean, hasProject = false): string | null {
  if (!cfg || !parsePluginMode(cfg.mode)) return null;
  if (remote) return 'Modes added by plugins can only be started on this computer';
  const spec = pluginModeSpec(cfg.mode);
  if (!spec) return 'This mode is not available. Install or enable its plugin first.';
  // 插件模式只在本机宿主上跑:沙箱里的工具审批闸不按模式的审批上限走
  if (cfg.execMode != null && cfg.execMode !== 'host') return 'Modes added by plugins only run on this computer, not in a sandbox';
  if (hasProject && !spec.facing.has('project')) return 'This mode cannot be used inside a project';
  if (!hasProject && !spec.facing.has('none')) return 'This mode needs a project';
  return null;
}

/** 建会话落库前:插件模式记下此刻的声明指纹和它给了哪些工具(和 mode 一起锁);客户端带来的这两样一律去掉。 */
export function stampModeFingerprint<T extends Record<string, any> | null>(cfg: T): T {
  if (!cfg || typeof cfg !== 'object') return cfg;
  const spec = parsePluginMode(cfg.mode) ? pluginModeSpec(cfg.mode) : undefined;
  const { modeFingerprint: _fp, modeGrant: _grant, ...rest } = cfg as Record<string, any>;
  return (spec ? { ...rest, modeFingerprint: spec.fingerprint, modeGrant: modeGrant(spec) } : rest) as T;
}

/** 空白会话锁的服务端不变量(creview 09-07 E4/F3,泛化到全部锁定键):会话一旦有消息,存值里**已有的**锁定键不可被整对象写接口
 *  改掉 —— 客户端加载窗口里从 {} 起步的 PUT、漏传、或写别的值都改不了;空白会话与不含该键的老会话照旧整体替换(逐键判断)。 */
export function applySessionFactLock(stored: unknown, cfg: Record<string, unknown>, messageCount: number): Record<string, unknown> {
  // mode 只在建会话那一次写(POST,和初始配置同一条 INSERT),之后任何写都改不了、加不上、删不掉 —— 不看消息数
  // (删光消息不解锁;存值是 SQL NULL 的老会话也补不进来)。
  for (const k of CREATE_ONLY_KEYS) {
    const storedV = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as any)[k] : undefined;
    if (Object.prototype.hasOwnProperty.call(cfg, k) || storedV !== undefined) {
      cfg = { ...cfg };
      if (storedV !== undefined) cfg[k] = storedV; else delete cfg[k];
    }
  }
  if (!stored || typeof stored !== 'object' || messageCount <= 0) return cfg;
  let out = cfg;
  for (const k of LOCKED_SESSION_FACT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(stored, k)) continue;
    if (out === cfg) out = { ...cfg };
    out[k] = (stored as any)[k];
  }
  return out;
}
/** 旧名(preset 单键时代)保留给既有调用方/测试;语义 = applySessionFactLock。 */
export const applyPresetLock = applySessionFactLock;

function hasLockedFactKey(stored: unknown): boolean {
  return !!stored && typeof stored === 'object' && LOCKED_SESSION_FACT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(stored, k));
}

function parseMaybeJson(v: any): any {
  if (v == null) return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
}

export function rowToSession(r: any): any {
  const agent_config = parseMaybeJson(r.agent_config);
  return { ...r, agent_config, mode: computeSessionMode(agent_config).id, projectless: !!r.projectless, awaiting_user: !!r.awaiting_user };
}

/** 取本人会话行(含 app 归属校验);不存在/非本人 → null。 */
async function getOwnSession(sessionId: string, userId: string): Promise<any | null> {
  const rows = await query<any[]>(
    `SELECT ${SESSION_COLS}, user_id, app_id FROM chat_sessions WHERE id = ? LIMIT 1`,
    [sessionId],
  );
  const s = rows[0];
  if (!s || s.user_id !== userId) return null;
  return s;
}

/** 先按会话挑最后一轮，只读失败轮的结果正文。 */
async function latestFailures(ids: string[]) {
  const out = new Map<string, { kind: RunErrorKind; error: string; at?: number; run_id: string }>();
  if (!ids.length) return out;
  try {
    const tie = getDbType() === 'sqlite' ? 'rowid' : 'updated_at';
    const rows = await query<any[]>(
      `SELECT id, session_id, error, result, updated_at FROM agent_runs WHERE id IN (
         SELECT id FROM (
           SELECT id, status, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, ${tie} DESC) AS rn
           FROM agent_runs WHERE session_id IN (${ids.map(() => '?').join(', ')})
         ) ranked WHERE rn = 1 AND status = 'failed'
       )`, ids);
    for (const r of rows) {
      out.set(String(r.session_id), {
        kind: errorKindOfRun(r), error: String(r.error || '').replace(/\s+/g, ' ').trim().slice(0, 300),
        at: dbTimeMs(r.updated_at), run_id: String(r.id),
      });
    }
  } catch (e: any) {
    console.warn('[sessions] failure lookup failed:', e?.message || e);
  }
  return out;
}

router.get('/agent/sessions', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const profile = resolveProfile(req.query.app_id ? String(req.query.app_id) : undefined);
    if (!profile) return res.status(400).json({ detail: `unknown app_id: ${req.query.app_id}` });
    const archived = req.query.archived === 'true';
    const limit = Math.floor(Math.min(Math.max(1, Number(req.query.limit) || 200), 500)); // floor:非整数插进 LIMIT 会成非法 SQL
    await recoverTeamOutputs(req.params.id, userId);
    // 排除 Special Agent(historian/muse)工作会话——它们隔离不进会话列表。工作间任务的会话只在这里给主人看,别的读历史的入口都只认 kind='user'。
    const rows = await query<any[]>(
      `SELECT ${SESSION_COLS} FROM chat_sessions
       WHERE user_id = ? AND app_id = ? AND archived = ? AND kind IN ('user', '${WORKSPACE_KIND}')
       ORDER BY updated_at DESC LIMIT ${limit}`,
      [userId, profile.appId, archived],
    );
    // busy = 本进程有在飞 / 排队 run:会话列表行尾的「在跑」要覆盖客户端没订阅的会话(主会话开出的子会话、自动接着做的那一轮)。
    const busy = activeSessionIds();
    // queued = 这个会话的模型请求正在通道闸前排队(llm/channelGate.ts:同一通道撞了限流 / 到了并发上限),子会话那行写「排队中」。
    const queued = queuedSessionIds();
    const sessions = rows.map(rowToSession);
    const failures = await latestFailures(sessions.filter((x) => !busy.has(x.id)
      && (!archived || (x.parent_session_id && !x.fork_message_id))).map((x) => String(x.id)));
    const lastLines = archived ? new Map() : await soloLastLines(sessions.filter((x) => x.agent_config?.soloAgentSlug).map((x) => String(x.id)));
    const questions = archived ? new Map() : await lastQuestions(sessions.filter((x) => x.awaiting_user
      && !x.agent_config?.soloAgentSlug && !x.agent_config?.soloEngineId).map((x) => String(x.id)));
    res.json({ sessions: sessions.map((x, i) => ({
      ...x, busy: busy.has(rows[i].id),
      ...(queued.has(rows[i].id) ? { queued: true } : {}),
      ...(failures.has(rows[i].id) ? { last_failure: failures.get(rows[i].id) } : {}),
      ...(questions.has(String(x.id)) ? { last_question: questions.get(String(x.id)) } : {}),
      ...(lastLines.has(String(x.id)) ? { last_line: lastLines.get(String(x.id)) } : {}),
    })) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list sessions failed' });
  }
});

// Resolve only matching metadata from the local SQLite catalog. This does not list
// other conversations or read their messages, and is unavailable on cloud engines.
router.post('/agent/sessions/usage-matches', authMiddleware, async (req: AuthRequest, res) => {
  if (getDbType() !== 'sqlite' || !deps().profile.capabilities.hostExec) return res.sendStatus(404);
  if (parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'Usage matches are available only on the host', code: 'LOCAL_ONLY' });
  const keys = req.body?.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 100
    || keys.some((key) => typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))) {
    return res.status(400).json({ detail: 'Invalid usage keys' });
  }
  const profile = resolveProfile(typeof req.body?.app_id === 'string' ? req.body.app_id : undefined);
  if (!profile) return res.status(400).json({ detail: 'Unknown app' });
  try {
    const scope = [req.user!.userId, profile.appId];
    const candidates = await query<Array<{ id: string }>>(
      "SELECT id FROM chat_sessions WHERE user_id = ? AND app_id = ? AND kind = 'user'", scope);
    const wanted = new Set<string>(keys);
    const matches = new Map<string, string>();
    for (const { id } of candidates) {
      const key = usageSessionKeyOf(id);
      if (key && wanted.has(key)) matches.set(id, key);
    }
    const ids = [...matches.keys()];
    res.set('Cache-Control', 'private, no-store');
    if (ids.length === 0) return res.json({ sessions: [] });
    const rows = await query<Array<{ id: string; title: string | null; project_path: string | null; project_name: string | null; projectless: boolean | number }>>(
      `SELECT id, title, project_path, project_name, projectless FROM chat_sessions
        WHERE user_id = ? AND app_id = ? AND kind = 'user' AND id IN (${ids.map(() => '?').join(', ')})`,
      [...scope, ...ids]);
    res.json({ sessions: rows.map((row) => ({ ...row, projectless: !!row.projectless, key: matches.get(row.id) })) });
  } catch {
    res.status(500).json({ detail: 'Cannot resolve local usage matches' });
  }
});

// 会话行的「主动发来没看」与「等你」(Muse 私聊方案 B,10-18):桌面全局轮询器每 4s 拉一次,私聊行尾状态与 Tangu 角标靠它。
//   unread   = Agent 在后台主动发来、用户还没打开过(proactive_at > last_read_at);一轮对话跑完没看的仍由客户端自己记
//   awaiting = 问句在等回话(awaiting_user),或 Muse 后台有待批的一步(算在 Muse 私聊上 —— 托盘里批完不起轮,awaiting_user 清不掉)
//   count    = 没读的主动消息条数(行尾红点上的数;11-04 加,老客户端不认它照旧只画点)
//   at       = 最近一条主动消息的时刻(客户端据此认「又来了一条」去重拉列表;读过之后再来一条,条数可能不变)
// 只返回有状态的会话,没有就是空表。
router.get('/agent/sessions/attention', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const appId = deps().profile.appId;
    const rows = await query<any[]>(
      `SELECT s.id, s.proactive_at, s.last_read_at, s.awaiting_user,
         (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.origin LIKE 'proactive%'
            AND m.timestamp > COALESCE(s.last_read_at, 0)) AS unread_count
       FROM chat_sessions s
       WHERE user_id = ? AND app_id = ? AND archived = ? AND kind = 'user'
         AND (awaiting_user = TRUE OR (proactive_at IS NOT NULL AND proactive_at > COALESCE(last_read_at, 0)))`,
      [userId, appId, false],
    );
    const out = new Map<string, { id: string; unread: boolean; awaiting: boolean; count: number; at: number }>(rows.map((r) => {
      const unread = Number(r.proactive_at || 0) > Number(r.last_read_at || 0);
      return [String(r.id), { id: String(r.id), unread, awaiting: !!r.awaiting_user, count: unread ? Number(r.unread_count) || 0 : 0, at: Number(r.proactive_at) || 0 }];
    }));
    if (deps().profile.capabilities.hostExec) {
      const [p] = await query<any[]>(
        `SELECT COUNT(*) AS n FROM pending_approvals WHERE user_id = ? AND agent_slug = ? AND status = 'pending'`, [userId, MUSE_AGENT_SLUG]);
      const sid = Number(p?.n) > 0 ? await museDmSessionId(userId, appId) : null;
      if (sid) out.set(sid, { id: sid, unread: out.get(sid)?.unread ?? false, awaiting: true, count: out.get(sid)?.count ?? 0, at: out.get(sid)?.at ?? 0 });
    }
    res.json({ sessions: [...out.values()] });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'session attention failed' });
  }
});

// 用户打开了这个会话:读到现在,收尾问句的「等你」也算看过(10-27:只清未读时点进去黄点不灭,要回一句才灭)。
// 不动 updated_at —— 读一下不该把会话顶到列表最上面。真在等的审批 / 询问另有来源,不受影响。
// 回报还没送回主会话的子会话(report_run_id)留着:送达时靠它告诉主会话 waiting_for_user(childSessions.deliverNow)。
router.post('/agent/sessions/:id/read', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    // New clients identify the message actually rendered. Keep legacy clients compatible,
    // but never let a delayed bounded receipt consume a later proactive arrival.
    let through = Date.now();
    let proactive = true; // Legacy unbounded receipts keep their existing behavior.
    if (req.body?.messageId !== undefined) {
      if (typeof req.body.messageId !== 'string' || !req.body.messageId) return res.status(400).json({ detail: 'Invalid messageId' });
      const [message] = await query<any[]>(`SELECT timestamp, origin FROM chat_messages WHERE id = ? AND session_id = ?`, [req.body.messageId, s.id]);
      if (!message) return res.status(404).json({ detail: 'Message not found' });
      through = Number(message.timestamp);
      proactive = typeof message.origin === 'string' && message.origin.startsWith('proactive');
      if (!Number.isSafeInteger(through) || through <= 0) return res.status(400).json({ detail: 'Invalid message timestamp' });
    }
    const result = await acknowledgeSessionRead(s.id, through, proactive);
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'mark read failed' });
  }
});

router.post('/agent/sessions', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const { title, model_id, emoji, app_id, project_path, project_name, projectless, agent_config } = req.body || {};
    const icon = normalizeSessionEmoji(emoji);
    if (emoji != null && emoji !== '' && !icon) return res.status(400).json({ detail: 'emoji must be one emoji' });
    const profile = resolveProfile(app_id);
    if (!profile) return res.status(400).json({ detail: `unknown app_id: ${app_id}` });
    // 初始 agent_config 与建会话同一条 INSERT(原子):客户端不必再补一次 PUT——补 PUT 失败会留下没有 preset/execMode 的
    // chat 会话,重载后被当 work 初始化(creview 09-07 F2)。老客户端不传 → null,行为不变。
    const rawCfg = agent_config && typeof agent_config === 'object' && !Array.isArray(agent_config) ? agent_config : null;
    // 远程建会话(契约 C7):初始配置按远程写的白名单收(从空存值写起)—— 否则远端种下的 verifyCommand / extraRoots / muse / systemPrompt
    // 会被本机下一次打开这个会话时原样带进本机 run。项目路径与 cwd 按 C8 校验。
    const remote = parseRemoteOrigin(req.headers);
    const hasProject = typeof project_path === 'string' && !!project_path && projectless !== true;
    const modeErr = pluginModeCreateError(rawCfg, !!remote, hasProject);
    if (modeErr) return res.status(400).json({ detail: modeErr, code: 'MODE_UNAVAILABLE' });
    const badCwd = remote ? remoteCwdViolation(project_path, rawCfg?.cwd) : null;
    if (badCwd) return res.status(400).json(remoteCwdErrorBody(badCwd));
    // preset 是会话事实(不在 C7 可写白名单里,因为既有会话的 preset 远端改不了):**建会话**时远端带来的、经 validSessionFacts 校验的
    // preset 原子落库 —— 否则远端建的空 Chat 会话重载后被当 Work 初始化(P0 第三轮 E7)。
    const remotePreset = remote && rawCfg && Object.prototype.hasOwnProperty.call(rawCfg, 'preset') ? { preset: rawCfg.preset } : {};
    const writtenCfg = remote ? { ...applyRemoteConfigWrite({}, rawCfg || {}, undefined, { create: true }), ...remotePreset, remoteOrigin: remoteOriginMarker(remote) } : rawCfg;
    const initCfg = stampModeFingerprint(writtenCfg && settleTeamPlanMode(writtenCfg)); // 团队模式下没有计划模式:建会话时就不存成两个都开
    const factErr = validSessionFacts(initCfg);
    if (factErr) return res.status(400).json({ detail: factErr });
    const id = uuidv4();
    await query(
      `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, emoji, project_path, project_name, projectless, agent_config)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, profile.appId,
       typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : 'New Chat',
       typeof model_id === 'string' && model_id ? model_id : profile.defaultModelId || null,
       icon,
       typeof project_path === 'string' && project_path ? project_path.slice(0, 1000) : null,
       typeof project_name === 'string' && project_name ? project_name.slice(0, 255) : null,
       projectless === true,
       initCfg ? JSON.stringify(initCfg) : null],
    );
    const rows = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [id]);
    res.json({ session: rowToSession(rows[0]) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'create session failed' });
  }
});

// 导入别处的聊天记录(2026-11-16,DeepSeek 网页导出等):每条外部对话建成一个能接着聊的会话。
// 初始配置与 POST /agent/sessions 同口径校验;追加不覆盖(同一条再导回 exists)。细节见 services/sessionImport.ts。
// 远端设备不能往这台导:导入是「把我自己的记录放进我这端」,不是替别的设备写历史。
router.post('/agent/sessions/import', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'Import is not available from a remote device', code: 'LOCAL_ONLY' });
    const userId = req.user!.userId;
    const { app_id, source, agent_config, model_id, projectless, conversations } = req.body || {};
    const profile = resolveProfile(app_id);
    if (!profile) return res.status(400).json({ detail: `unknown app_id: ${app_id}` });
    const bad = validateImportBody(source, conversations);
    if (bad) return res.status(400).json({ detail: bad });
    const rawCfg = agent_config && typeof agent_config === 'object' && !Array.isArray(agent_config) ? agent_config : null;
    if (rawCfg && Object.prototype.hasOwnProperty.call(rawCfg, 'imported')) return res.status(400).json({ detail: 'agent_config.imported is set by the engine' });
    if (rawCfg && rawCfg.mode != null && !isBuiltinMode(rawCfg.mode)) return res.status(400).json({ detail: 'Imported chats start in a built-in mode' });
    const initCfg = rawCfg && settleTeamPlanMode(rawCfg);
    const factErr = validSessionFacts(initCfg);
    if (factErr) return res.status(400).json({ detail: factErr });
    // 私聊轨道是「每个 Agent 一条活动会话」:导入的一批不能都塞进去,挂成普通的 Agent 会话(agentSlug)。
    if (initCfg && (initCfg.soloAgentSlug != null || initCfg.soloEngineId != null || initCfg.teamSlug != null)) {
      return res.status(400).json({ detail: 'Imported chats cannot join a private or team track; use agentSlug' });
    }
    if (model_id != null && (typeof model_id !== 'string' || model_id.length > 128)) return res.status(400).json({ detail: 'model_id must be a string' });
    const results = await importConversations({
      userId, appId: profile.appId, source,
      agentConfig: initCfg, modelId: (typeof model_id === 'string' && model_id) || profile.defaultModelId || null,
      projectless: projectless !== false, conversations,
    });
    res.json({ results });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'import failed' });
  }
});

// 从某条消息(含)处分支出新会话:继承到该点为止的历史(区别于 POST /agent/sessions 的空会话)。
// message_id 为分支点(通常是某条 AI 回复);title 可选(缺省取源会话标题)。
// fork_message_id 可选:分叉点记在哪条上(缺省 = message_id)。编辑重发 / 重新生成要把「旧的这一版」整份留成一支 ——
// 复制到最后一条(message_id),分叉点却在被改那条之前的回答上,画布才把旧那支和新主线画成同一张卡下的两个孩子。
router.post('/agent/sessions/:id/branch', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const messageId = typeof req.body?.message_id === 'string' ? req.body.message_id : '';
    if (!messageId) return res.status(400).json({ detail: 'message_id required' });
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const forkMessageId = typeof req.body?.fork_message_id === 'string' && req.body.fork_message_id ? req.body.fork_message_id : messageId;
    // 插件模式的会话不能分支:分支照抄历史和配置,等于绕过「只在本机建会话时写一次 mode」
    if (rawConfigIsPluginMode(s.agent_config)) return res.status(409).json({ detail: 'Not available in this mode', code: 'mode_entry_denied' });
    // 分支照抄源会话 agent_config(源会话的远程标记随之继承);远端发起的分支自己再记一笔 —— 随建会话的同一条 INSERT
    // (见 BranchSessionInput.configOverlay:先插后补会留一个无标记的窗口,复制失败时就一直无标记)。
    const remote = parseRemoteOrigin(req.headers);
    // 血缘:分支挂在**树根**下(分支的分支也挂根,左栏的树只画一层);树根 = 来源本身是分支时它的父,否则来源自己。
    // 从子会话分出的分支挂在子会话下(孙会话,左栏平铺)—— ponytail: 少见,要挂回主会话再说。
    // 不传标题时叫 New Chat,第一句新问题由 Historian 起名(同源标题的兄弟分支在树里认不出来)。
    const r = await branchSession({
      sourceSessionId: req.params.id, userId, appId: s.app_id, messageId, title: title ?? 'New Chat',
      parentSessionId: s.fork_message_id && s.parent_session_id ? String(s.parent_session_id) : req.params.id, forkMessageId,
      ...(remote ? { configOverlay: { remoteOrigin: remoteOriginMarker(remote) } } : {}),
    });
    if (!r) return res.status(404).json({ detail: 'branch source/message not found' });
    const rows = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [r.id]);
    res.json({ session: rowToSession(rows[0]), copied: r.copied });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'branch session failed' });
  }
});

// 某会话名下的 Background Session(@讨论 / Historian 辅助讨论等 kind≠'user' 的隐藏子会话,
// 经 parent_session_id 指回来源会话)。右栏「子聊天」轮询;各自带最新 run(id+status)供面板
// 订阅/回放——已结束的 run 由面板 SSE 重放全程。后台会话在主 run 结束后才出现是常态
//(Historian 辅助讨论),无法靠主 run 的实时 'subchat' 事件,故此持久端点是统一事实来源。
router.get('/agent/sessions/:id/background', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    // ?kind=teamwork:团队成员的工作会话(Team Desk 复原用;一人一条,按 agent_config.agentSlug 归属)。不传 = 所有隐藏子会话,最近 100 条。
    const kind = typeof req.query.kind === 'string' && /^[a-z]{1,16}$/.test(req.query.kind) ? req.query.kind : null;
    const rows = await query<any[]>(
      `SELECT id, kind, title, model_id, created_at, agent_config FROM chat_sessions
       WHERE parent_session_id = ? AND user_id = ? AND kind != 'user'${kind ? ' AND kind = ?' : ''}
       ORDER BY created_at DESC LIMIT 100`,
      kind ? [req.params.id, userId, kind] : [req.params.id, userId],
    );
    const background: any[] = [];
    for (const s of rows) {
      const r = await query<any[]>(
        `SELECT id, status FROM agent_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`,
        [s.id],
      );
      let agentSlug: string | null = null, model: string | null = s.model_id || null;
      try {
        const c = typeof s.agent_config === 'string' ? JSON.parse(s.agent_config) : s.agent_config; agentSlug = typeof c?.agentSlug === 'string' ? c.agentSlug : null;
        model = c?.engineId ? null : c?.delegateModel || model; // 外部 CLI 用它自己的模型,会话行里那个是父会话的
      } catch { /* 畸形配置按无归属 */ }
      background.push({
        sessionId: s.id, kind: s.kind, title: s.title, createdAt: s.created_at, agentSlug, model,
        runId: r[0]?.id || null, runStatus: isDelegateActive(s.id) ? 'running' : r[0]?.status || null,
      });
    }
    res.json({ background });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list background sessions failed' });
  }
});

// 任务卡「开个子会话」(方案「子会话与任务卡」第 3 步):用户点卡 → 在这个会话下开一个可见子会话,任务书当第一条消息;
// 做完同样送回主会话(services/childSessions.ts)。只在本机引擎。
router.post('/agent/sessions/:id/children', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!deps().profile.capabilities.hostExec) return res.status(404).json({ detail: 'not available in this deployment' });
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const childDenied = modeEntryDenied(storedConfigForAdmission(s.agent_config), 'child');
    if (childDenied) return res.status(409).json({ detail: 'Not available in this mode', code: childDenied });
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 20_000) return res.status(400).json({ detail: 'message required (max 20000 chars)' });
    const title = typeof req.body?.title === 'string' ? req.body.title : '';
    const remote = parseRemoteOrigin(req.headers);
    // 任务卡的 `agent:` 是模型写的串:认得才用,认不得跟主会话走
    const agent = typeof req.body?.agent === 'string' ? await getAgent(req.body.agent).catch(() => null) : null;
    // 任务卡的 `model:`(11-08 会话互通升级):同样是模型写的串,按用户的模型目录解析,认不得跟主会话走
    const picked = typeof req.body?.model === 'string' && req.body.model.trim().length <= 120 ? await resolveChildModel(req.body.model).catch(() => ({} as { id?: string })) : {};
    // 思考档:认不得的档名跟主会话走
    const level = typeof req.body?.thinking_level === 'string' ? childThinkingLevel(req.body.thinking_level) : undefined;
    const r = await startChildSession({ parentId: s.id, userId, modelId: s.model_id || '', title, message, ...(agent ? { agentSlug: agent.slug } : {}), ...(picked.id ? { model: picked.id } : {}), ...(level ? { thinkingLevel: level } : {}), ...(remote ? { remote } : {}) });
    // model = 实际用的那个:客户端要的没用上(目录这一刻没读到)时能当场说明,不悄悄换掉
    res.json({ sessionId: r.sessionId, runId: r.runId, title: r.title, model: r.model || null });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'start child session failed' });
  }
});

// 子会话失败后,父会话里那一行的「重试」:以主会话的名义给子会话再发一轮(走 fromParent,做完照常回报给主会话)。
router.post('/agent/sessions/:id/children/:childId/retry', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!deps().profile.capabilities.hostExec) return res.status(404).json({ detail: 'not available in this deployment' });
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    if (rawConfigIsPluginMode(s.agent_config)) return res.status(409).json({ detail: 'Not available in this mode', code: 'mode_entry_denied' });
    // 只重试「最近一轮失败、眼下没在跑」的子会话:失败行是列表快照,重试成功后再点(或两台设备各点一次)不能再开一轮重复副作用。
    // 读不到最近一轮(查询失败)按不知道处理,同样拒绝。
    if (activeSessionIds().has(req.params.childId) || !(await latestFailures([req.params.childId])).has(req.params.childId)) {
      return res.status(409).json({ detail: 'child session is not in a failed state' });
    }
    const remote = parseRemoteOrigin(req.headers);
    const r = await sendToChildSession({ parentId: s.id, userId, childId: req.params.childId, message: CHILD_RETRY_MESSAGE, ...(remote ? { remote } : {}) });
    res.json({ runId: r.runId, queued: r.queued });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'retry child session failed' });
  }
});

// Hidden child sessions can be opened without promoting them into the main session list.
router.post('/agent/sessions/:id/team-members/:slug', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parent = await getOwnSession(req.params.id, req.user!.userId);
    if (!parent) return res.status(404).json({ detail: 'Session not found' });
    const cfg = parseMaybeJson(parent.agent_config) || {};
    const slug = req.params.slug;
    const inline = (cfg.groupTempAgents || []).find((a: any) => a.slug === slug);
    if (!cfg.groupChat || (!cfg.groupAgents?.includes(slug) && !inline)) return res.status(404).json({ detail: 'Team member not found' });
    const member = inline || await getAgent(slug);
    if (!member) return res.status(404).json({ detail: 'Agent not found' });
    const a = {
      teamSessionId: parent.id, userId: req.user!.userId, appId: parent.app_id, modelId: parent.model_id,
      member, inlineDef: !!inline, teamRunId: '', delta: '', cycle: 0, roster: (cfg.groupAgents || []).join(', '),
      execMode: cfg.execMode || 'host', cwd: cfg.cwd || parent.project_path || undefined, extraRoots: cfg.extraRoots, amadeusExtraRoots: cfg.amadeusExtraRoots,
      wsProject: cfg.workspaceProject, approvalMode: cfg.approvalMode, signal: new AbortController().signal,
    };
    const id = await ensureMemberSession(a);
    let session = await getOwnSession(id, req.user!.userId);
    // Only initialize a new carrier. Never overwrite a running member's scope or user overrides.
    if (!parseMaybeJson(session.agent_config)?.execMode) {
      await query('UPDATE chat_sessions SET agent_config = ? WHERE id = ?', [JSON.stringify(memberRunConfig(a)), id]);
      session = await getOwnSession(id, req.user!.userId);
    }
    res.json({ session: rowToSession(session) });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'Open team member failed' }); }
});

router.get('/agent/sessions/:id/detail', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const session = await getOwnSession(req.params.id, req.user!.userId);
    if (!session) return res.status(404).json({ detail: 'Session not found' });
    res.json({ session: { ...rowToSession(session), delegate_running: isDelegateActive(session.id) } });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'load session failed' }); }
});

router.patch('/agent/sessions/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const { title, title_source, archived, model_id, emoji, project_path, project_name, projectless } = req.body || {};
    const icon = normalizeSessionEmoji(emoji);
    if (emoji !== undefined && emoji !== null && emoji !== '' && !icon) return res.status(400).json({ detail: 'emoji must be one emoji' });
    // 契约 C8:远端改会话的项目路径同样不许指到根 / 家目录 / 受保护目录(桌面据 project_path 给之后的 run 填 cwd)。
    const remote = parseRemoteOrigin(req.headers);
    const badCwd = remote ? remoteCwdViolation(project_path) : null;
    if (badCwd) return res.status(400).json(remoteCwdErrorBody(badCwd));
    const sets: string[] = [];
    const params: any[] = [];
    if (typeof title === 'string') {
      const nextTitle = title.trim().slice(0, 200);
      // 只有用户自己的改名入口带 title_source:'user'。手动 = Historian 此后不再动这个标题;用户把标题清空 = 交还给 Historian。
      // 前端发出第一句后写的占位标题带 'auto':不算手动,也盖不掉手动标题(本机列表可能还没刷到别的设备刚改的名字)。
      sets.push(title_source === 'auto' ? 'title = CASE WHEN title_manual THEN title ELSE ? END' : 'title = ?'); params.push(nextTitle);
      if (title_source === 'user') sets.push(`title_manual = ${nextTitle ? 'TRUE' : 'FALSE'}`);
    }
    if (typeof archived === 'boolean') { sets.push('archived = ?'); params.push(archived); }
    if (typeof model_id === 'string') { sets.push('model_id = ?'); params.push(model_id || null); }
    // Historian 写图标不走这里,这条路都是用户动的;清空也算,不然下一轮又被自动填上。
    if (typeof emoji === 'string' || emoji === null) { sets.push('emoji = ?', 'emoji_manual = TRUE'); params.push(icon); }
    if (typeof project_path === 'string' || project_path === null) { sets.push('project_path = ?'); params.push(project_path ? String(project_path).slice(0, 1000) : null); }
    if (typeof project_name === 'string' || project_name === null) { sets.push('project_name = ?'); params.push(project_name ? String(project_name).slice(0, 255) : null); }
    if (typeof projectless === 'boolean') { sets.push('projectless = ?'); params.push(projectless); }
    if (!sets.length) return res.status(400).json({ detail: 'nothing to update' });
    // `updated_at` 是会话列表的消息活动时间,不是通用行修改时间。改名、归档、换模型/项目
    // 都不能把项目顶到最近活动首位;它只由消息落库路径刷新。
    // 远端把项目路径改成别的目录 → 同一条 UPDATE 里给会话盖远程标记(已有标记保留原样):桌面设备页的主机文件读范围
    // 不认带标记的会话目录(D1)—— 否则远端 PATCH 一个本机会话的 project_path 就能把任意目录变成「本机会话根」。
    // 远端改标题 → 同理盖 remoteContent(P1 · M1A 复审 P1):标题是远端给的串,会进 Muse 的「最近会话标题」、无人值守 / 通道 run 的
    // 检索与本机 run 的自动召回;带这个键的会话由 remoteTaint.notRemoteTaintedSql 挡在这些自动上下文外。**不**盖 remoteOrigin:
    // 那个键还管 D1 的读范围,盖上会让手机改个名字的本机项目会话在设备页读不了自己的项目。
    // 读存值 → 合并 → 落库与 writeSessionConfig 同一把锁,不盖掉并发的配置写;分两条 UPDATE 会有「新值、无标记」的窗口。
    const newPath = typeof project_path === 'string' && project_path.trim() ? String(project_path).slice(0, 1000) : null;
    const pathChanged = !!(remote && newPath && newPath !== s.project_path);
    const titleChanged = !!(remote && typeof title === 'string' && title.trim().slice(0, 200) !== String(s.title ?? ''));
    if (remote && (pathChanged || titleChanged)) {
      await withKeyLock(`session:config:${req.params.id}`, async () => {
        const [row] = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ?`, [req.params.id]);
        const cfg = parseMaybeJson(row?.agent_config);
        const base = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
        const marks: Record<string, unknown> = {};
        if (pathChanged && base.remoteOrigin == null) marks.remoteOrigin = remoteOriginMarker(remote);
        if (titleChanged && base.remoteContent == null) marks.remoteContent = remoteOriginMarker(remote);
        const marked = Object.keys(marks).length > 0;
        const markSets = marked ? ['agent_config = ?'] : [];
        const markParams = marked ? [JSON.stringify({ ...base, ...marks })] : [];
        await query(`UPDATE chat_sessions SET ${[...sets, ...markSets].join(', ')} WHERE id = ?`, [...params, ...markParams, req.params.id]);
      });
    } else {
      await query(`UPDATE chat_sessions SET ${sets.join(', ')} WHERE id = ?`, [...params, req.params.id]);
    }
    const rows = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [req.params.id]);
    res.json({ session: rowToSession(rows[0]) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'update session failed' });
  }
});

router.delete('/agent/sessions/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    await deleteSessionCascade(req.params.id);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete session failed' });
  }
});

/** 消息列表的一页(最新的 limit 条,时间正序)。同一毫秒落库的几行按落库先后排(SQLite 带 rowid,#762 同类):只按 timestamp
 *  DESC 取再翻转时,中止那轮的半截回答和打断标记、一批同毫秒的插话会倒着显示,翻页时新一页接在旧一页前面也会错位。
 *  before 游标仍是 timestamp < before:客户端 listAllMessages 传「最早一条 +1」再按 id 去重,同毫秒跨页的行在那边补回;
 *  只有整页都落在同一毫秒时游标走不动(客户端已按「没有新行就停」收住)。PG 先不动(与 #762 同口径)。 */
export async function listMessagesPage(sessionId: string, limit: number, before = 0): Promise<any[]> {
  const rows = await query<any[]>(
    `SELECT id, role, content, reasoning, tool_calls, tool_results, attachments, display_files, agent_slug, origin, timestamp, model_id, is_error
     FROM chat_messages WHERE session_id = ?${before ? ' AND timestamp < ?' : ''}
     ORDER BY ${messageTimeOrder('DESC')} LIMIT ${Math.floor(Math.max(1, limit))}`,
    before ? [sessionId, before] : [sessionId],
  );
  return rows.reverse(); // 时间正序
}

// Only a client recovering a missed turn needs this lookup. A run can change
// assistant IDs without ever persisting its first, empty assistant message.
async function recoveryMessageIds(sessionId: string, userId: string, runId: string) {
  const rows = await query<any[]>(
    `SELECT r.assistant_message_id, e.type, e.payload
     FROM agent_runs r LEFT JOIN agent_run_events e ON e.run_id = r.id
       AND e.type IN ('turn_boundary', 'team_member', 'group_speaker', 'group_summary')
     WHERE r.id = ? AND r.session_id = ? AND r.user_id = ?`,
    [runId, sessionId, userId],
  );
  const ids = new Set<string>();
  const add = (id: unknown) => { if (typeof id === 'string' && id) ids.add(id); };
  for (const row of rows) {
    add(row.assistant_message_id);
    const event = parseMaybeJson(row.payload);
    if (row.type === 'turn_boundary') {
      add(event?.finalizedAssistantId);
      add(event?.newAssistantId);
      if (Array.isArray(event?.userMessages)) {
        for (const message of event.userMessages) add(message?.id);
      }
    } else {
      add(event?.messageId);
    }
  }
  return ids;
}

router.get('/agent/sessions/:id/messages', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const limit = Math.floor(Math.min(Math.max(1, Number(req.query.limit) || 200), 500)); // floor:非整数插进 LIMIT 会成非法 SQL
    const before = Number(req.query.before) || 0;
    const idParam = (key: string) => typeof req.query[key] === 'string' ? String(req.query[key]) : undefined;
    let known: Record<string, string> | undefined;
    if (req.query.known) {
      try { known = JSON.parse(String(req.query.known)); } catch { return res.status(400).json({ detail: 'Invalid message versions' }); }
      if (!known || typeof known !== 'object' || Array.isArray(known) || Object.keys(known).length > 500
        || Object.entries(known).some(([id, rev]) => !id || id.length > 128 || typeof rev !== 'string')) {
        return res.status(400).json({ detail: 'Invalid message versions' });
      }
    }
    const window = req.query.view === 'page' ? await chatHistoryPage(req.params.id, limit, {
      beforeId: idParam('before_id'), afterId: idParam('after_id'), aroundId: idParam('around_id'), known,
    }) : undefined;
    const rows = window ? window.rows : req.query.view === 'cards' ? await chatCardRows(req.params.id, limit) : await listMessagesPage(req.params.id, limit, before);
    const deliveries = window ? undefined : await deliveriesFor(req.params.id, rows);
    const recoveryRun = idParam('recovery_run');
    const membership = recoveryRun ? await recoveryMessageIds(req.params.id, userId, recoveryRun) : undefined;
    const body = JSON.stringify({
      ...(window && { page: window.page }),
      failed_runs: window ? window.failed : await failedRunsFor(req.params.id, rows),
      // Card state each user message carried to the model (#1097): the receipt under the message, after a reopen.
      ui_state_seen: window ? window.uiStateSeen : await uiStateSeenFor(req.params.id, rows),
      makes: window ? window.makes : await messageMakesFor(req.params.id, rows),
      messages: rows.map((r) => ({
        ...r,
        ...(membership && { recovery_run_id: membership.has(r.id) ? recoveryRun : null }),
        ...(deliveries?.has(r.id) && { delivery: deliveries.get(r.id) }),
        tool_calls: parseMaybeJson(r.tool_calls),
        tool_results: parseMaybeJson(r.tool_results),
        attachments: parseMaybeJson(r.attachments),
        display_files: parseMaybeJson(r.display_files),
      })),
    });
    const etag = `W/"${createHash('sha256').update(body).digest('base64url')}"`;
    res.set({ 'Cache-Control': 'private, no-store', ETag: etag });
    // Explicit browser validators also work through an authenticated no-store
    // proxy. Express's automatic check skips requests carrying no-cache.
    const candidate = req.get('If-None-Match');
    if (candidate?.split(',').some((tag) => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag.slice(2))) {
      res.status(304).end();
      return;
    }
    res.type('application/json').send(body);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list messages failed' });
  }
});

// 按精确 id 列表删除会话内消息：编辑重发 / 重新生成时，客户端先把「截断点及之后」的消息 id 传来清掉，
// 再发起新 run。服务端每轮从 DB 全量重建上下文(hydrateHistory)——不先截断，旧轮次会污染新生成。
// 用客户端给的精确 id(而非 timestamp 区间)删除，避免同毫秒时间戳的边界歧义。前端在「无在飞 run」时才触发。
router.post('/agent/sessions/:id/messages/delete', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const sid = req.params.id;
    const ids: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.filter((x: any) => typeof x === 'string' && x)
      : [];
    if (!ids.length) return res.json({ ok: true, deleted: 0 });
    // 在飞/排队 run 时拒绝:跨端共享同一会话时,删消息会让在跑的 run hydrate 出残缺历史 → 污染/重复轮次。
    const inflight = await query<any[]>(
      `SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`,
      [sid],
    );
    if (inflight.length || isDelegateActive(req.params.id)) return res.status(409).json({ detail: 'run in progress' });
    const idQuery = getDbType() === 'sqlite' ? 'SELECT value FROM json_each(?)' : 'SELECT json_array_elements_text(CAST(? AS json))';
    const idList = JSON.stringify(ids);
    // 删前取被删消息的最早时间戳:若落在某压缩检查点覆盖区内,该检查点摘要会继续叙述已删轮次 → 连带失效。
    const tsRows = await query<any[]>(
      `SELECT MIN(timestamp) AS mn FROM chat_messages WHERE session_id = ? AND id IN (${idQuery})`,
      [sid, idList],
    );
    const minTs = Number(tsRows[0]?.mn) || 0;
    await query(
      `DELETE FROM chat_messages WHERE session_id = ? AND id IN (${idQuery})`,
      [sid, idList],
    );
    // 失效覆盖到被删区间的压缩检查点(消息已删,摘要不能再吞失败,故吞错保响应)。
    if (minTs) {
      await query(`DELETE FROM session_summaries WHERE session_id = ? AND through_timestamp >= ?`, [sid, minTs]).catch(() => {});
    }
    bumpHistoryRevision(sid); // 正在跑的后台摘要(run 收尾后的惰性检查点)落库前复核版本 → 基于旧快照的结果作废
    await staleAllDmTopicMemory(sid); // 私聊话题记忆全部标过期:删掉的内容不能继续活在记忆里
    res.json({ ok: true, deleted: ids.length });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete messages failed' });
  }
});

router.get('/agent/sessions/:id/config', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    res.json({ agent_config: parseMaybeJson(s.agent_config) || {} });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'get config failed' });
  }
});

/** 从「按 e.id 降序」的 usage 事件里取最近一条**主循环**的(C-5:带 phase 的是后台调用,
 *  prompt 是压缩/子代理/脑暴自己的上下文)。PG 给 jsonb 对象、SQLite 给 JSON 字符串,故统一过
 *  parseMaybeJson;窗口内全是后台事件 → {} → contextTokens 0(与「没有事件」同义)。 */
export function pickMainLoopUsage(rows: Array<{ payload?: any }> | undefined): any {
  return mainLoopUsageIn(rows || []) ?? {};
}

/** 同一判别的「找没找到」版:分页要靠 undefined 决定继不继续往回翻(`{}` 分不开「找到一条空
 *  payload」与「一条主循环 usage 都没有」)。 */
function mainLoopUsageIn(rows: Array<{ payload?: any }>): any | undefined {
  for (const r of rows) {
    const p = parseMaybeJson(r?.payload);
    if (p && typeof p === 'object' && p.phase == null) return p;
  }
  return undefined;
}

/** 一页 usage 事件(按 e.id 降序);cursor=null 取最新一页,否则取 id < cursor 的下一页。 */
export type UsagePageFetcher = (cursor: number | null) => Promise<Array<{ id?: any; payload?: any }>>;

/**
 * 向前(时间倒序)翻页找最近一条**主循环** usage。
 * 固定 20 条窗口不行:一次 delegate 就能产出 20+ 条后台 usage,窗口内全是后台事件时本接口会
 * 谎报 contextTokens=0,尽管更早明明有有效的主循环记录(Codex 评审三轮 #7)。
 * 游标用 `e.id <`(而非 OFFSET):翻页期间有新事件写入也不会错位重复。
 * ponytail: 上限 10 页 × 20 条 = 200 行 —— 够覆盖已知生产者上限(delegate 24 轮 + 脑暴席位),
 * 再深的就如实回落 0,不为极端情形做无界扫描。
 */
export async function findMainLoopUsage(
  fetchPage: UsagePageFetcher,
  opts?: { pageSize?: number; maxPages?: number },
): Promise<any> {
  const pageSize = opts?.pageSize ?? 20;
  const maxPages = opts?.maxPages ?? 10;
  let cursor: number | null = null;
  for (let page = 0; page < maxPages; page++) {
    const rows = await fetchPage(cursor);
    if (!rows?.length) break;
    const hit = mainLoopUsageIn(rows);
    if (hit) return hit;
    if (rows.length < pageSize) break; // 最后一页,不用再翻
    const nextCursor = Number(rows[rows.length - 1]?.id);
    if (!Number.isFinite(nextCursor)) break; // 后端没给 id:退回单页行为,绝不死循环
    cursor = nextCursor;
  }
  return {};
}

/** 该会话最近一条主循环 usage 事件的 payload(没有 → {})。 */
function lastMainLoopUsage(sessionId: string): Promise<any> {
  return findMainLoopUsage(async (cursor) => query<any[]>(
    `SELECT e.id, e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
     WHERE r.session_id = ? AND ${sqliteLikely("e.type = 'usage'")}${cursor === null ? '' : ' AND e.id < ?'}
     ORDER BY e.id DESC LIMIT 20`,
    cursor === null ? [sessionId] : [sessionId, cursor],
  ));
}

const compactedContextTokens = (summary: string, lastUsage: any): number =>
  estimateTokensRough(summary) + Math.round(((Number(lastUsage?.systemBytes) || 0) + (Number(lastUsage?.toolsBytes) || 0)) / 4);
/**
 * 会话「当前上下文占用」:缺省 = 最近一条主循环 usage 的 prompt(实测)。例外:检查点已经**整行覆盖到最后一行**
 * ——只有手动 /compact 会这样(run 内压缩留着最近一段、惰性检查点只管 hydrate 窗口之外),且其后还没跑过新 run——
 * 那条 usage 是压缩前的,下个 run 回放的只剩 摘要 + 固定头(系统提示 + 工具定义,取上次实测的字节数),改报这个粗估。
 * 别把判据放宽成「检查点比 usage 新」:惰性检查点也满足,而它之后整个窗口照样回放,粗估会把 30 万报成 1 万。
 * ponytail: 手动压缩后紧跟一个没产生 usage 的失败 run(配额拒收)→ 多出的行让判据落空,退回压缩前的实测值,下一次成功调用自愈。
 * tail = 时间戳不早于检查点边界的那几行(rowsFromBoundary);整行覆盖到最后 = 它们全部判 covered,且里面有锚点那一行。
 * 空 / 查不到 / 缺锚点一律报实测值:空集合「全部已覆盖」恒真,惰性检查点之后的 30 万会被报成 1 万(11-20)。
 * 传单行也收(只看这一行,#778 的测试这么用)。
 */
type TailRow = { id: string; timestamp?: number | null };
export function sessionContextTokens(lastUsage: any, cp: Checkpoint | null, tail: TailRow | TailRow[] | undefined): number {
  const rows = Array.isArray(tail) ? tail : tail ? [tail] : [];
  const covered = !!cp && rows.length > 0
    && (!cp.throughMessageId || rows.some((r) => r.id === cp.throughMessageId))
    && rows.every((r) => rowCoverage(r, cp) === 'covered');
  if (!covered) return Number(lastUsage?.prompt) || 0;
  return compactedContextTokens(cp!.summary, lastUsage);
}

/** 时间戳不早于检查点边界的行(sessionContextTokens 逐行比检查点)。同一毫秒的几行不论谁先谁后都在里面,
 *  按 rowCoverage(含 through_peer_ids)逐行判 —— 不再只拿「最后一行」:那一毫秒有两行时只看其中一行判不准(11-20)。
 *  thin worker 没有本地库 / 查询失败 → undefined(照旧报实测值)。 */
export async function rowsFromBoundary(sessionId: string, cp: Checkpoint | null): Promise<TailRow[] | undefined> {
  if (!cp || !(cp.throughTimestamp > 0)) return undefined;
  return await query<any[]>(
    // 时间戳缺失 / 非正的行 hydrate 照样回放,rowCoverage 判它没覆盖 → 一并取回,别让它们漏在判据外(Codex 11-20 #8)
    `SELECT id, timestamp FROM chat_messages WHERE session_id = ? AND (timestamp >= ? OR timestamp IS NULL OR timestamp <= 0)`, [sessionId, cp.throughTimestamp],
  ).catch(() => undefined);
}

/** 本会话最后落库的一行。同一毫秒的几行按落库先后取最后那条。/usage 11-20 起改用 rowsFromBoundary,这里留给只要「最后一句」的调用方。
 *  thin worker 没有本地库 → 查不到就 undefined。 */
export async function lastMessageRow(sessionId: string): Promise<{ id: string; timestamp?: number | null } | undefined> {
  const rows = await query<any[]>(
    `SELECT id, timestamp FROM chat_messages WHERE session_id = ? ORDER BY ${messageTimeOrder('DESC')} LIMIT 1`, [sessionId],
  ).catch(() => []);
  return rows[0];
}

// 本会话累计 token 消耗（跨 run 求和），供客户端「本会话 token」显示。
// contextTokens = 最近一次 usage 事件的 prompt（当前上下文占用）：客户端只在流式期间收到 usage 事件，
// 重载/重开会话后没有它，上下文圈只能显示 0%（连「该不该压缩」都判断不了）。事件本就落库，这里回放最后一条主循环的（见 pickMainLoopUsage）。
router.get('/agent/sessions/:id/usage', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const rows = await query<any[]>(
      `SELECT COALESCE(SUM(tokens_total), 0) AS total FROM agent_runs WHERE session_id = ?`,
      [req.params.id],
    );
    // e.id 单调递增（PG BIGSERIAL / SQLite AUTOINCREMENT），跨 run 取真正的最后一条。
    // 每页 20 条再在 JS 里挑主循环那条(不写 SQL 的 JSON 谓词——PG jsonb 与 SQLite text 两套语法);
    // 整页都是后台事件就按游标继续往回翻(见 findMainLoopUsage 的上限说明)。
    const last = await lastMainLoopUsage(req.params.id);
    // 手动 /compact 不产生 usage:不看检查点的话,重开应用后环又回到压缩前那个数(09-20)。thin worker 没有本地库 → 查不到就照旧。
    const cp = await getLatestSummary(req.params.id);
    res.json({ tokensTotal: Number(rows[0]?.total) || 0, contextTokens: sessionContextTokens(last, cp, await rowsFromBoundary(req.params.id, cp)) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'usage failed' });
  }
});

// 本会话此刻在跑的那一轮「跑到哪了」:窗口 / 占用 / 压缩线 / 已花 token / 步数 / 用时 —— 与 session_status 工具同一份
// (services/runStatus.ts:数只活在主循环里,run 中途库里读不到)。没有 run 在跑 → { active:false },累计数照旧看 /usage。
router.get('/agent/sessions/:id/status', authMiddleware, async (req: AuthRequest, res) => {
  try {
    // 归属经状态接缝查,不直接读库:云端的 run 跑在执行节点上(网关按会话把这条请求转过去),那里没有本地库。
    if ((await deps().state.getSessionOwner(req.params.id)) !== req.user!.userId) return res.status(404).json({ detail: 'Session not found' });
    const run = liveRunStatus(req.params.id);
    res.json(run ? { active: true, run: { ...run, elapsedMs: Math.max(0, Date.now() - run.startedAt) } } : { active: false });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'status failed' });
  }
});

// 手动压缩上下文（slash / 按钮触发）：生成并持久化一个总结检查点，后续 run 起步即精简。
// ── 时间线骨架:会话内各 run 的事件序列(不含正文),供「设置→高级→导出日志」与
//    scripts/stall-timeline.mjs 归属「秒数去哪了」(2026-09-06 取证:本机 52% 墙钟在等首帧)。
//    token/reasoning/tool_stream 连续同类折叠成一段(首末时刻+条数);其余事件只留定位字段
//    (工具名/耗时/阶段/用量/首帧毫秒)。最近 40 个 run,单会话导出可控。──
export function timelineFields(type: string, p: any): Record<string, unknown> {
  switch (type) {
    case 'tool_call': return { name: p?.name };
    case 'tool_result': return { name: p?.name, elapsedMs: p?.elapsedMs, isError: !!p?.isError, outputChars: p?.outputChars };
    // context_info 的窗口 / 触发线与压缩事件的结果字段一并透传:09-19 那份反馈包(prompt 顶到 387k、零压缩事件)
    // 答不了「引擎当时认的窗口是多少、线在哪」,只能回生产后台反推。非这几类 status 上它们是 undefined,res.json 丢掉。
    case 'status': return {
      phase: p?.phase ?? p?.state, stage: p?.stage, bytes: p?.bytes, uploadMs: p?.uploadMs, attempt: p?.attempt, waitMs: p?.waitMs, iteration: p?.iteration,
      ctxWindow: p?.ctxWindow, ctxWindowSource: p?.ctxWindowSource, ctxWindowMax: p?.ctxWindowMax, compactAt: p?.compactAt, compactionEnabled: p?.compactionEnabled,
      reason: p?.reason, persisted: p?.persisted, fallback: p?.fallback, summarized: p?.summarized, beforeTokens: p?.beforeTokens, afterTokens: p?.afterTokens,
      // describing_images(主模型没有图像输入时的转写):张数 / 整段耗时 / 成败。bytes 与 uploadMs 上面已有。
      count: p?.count, elapsedMs: p?.elapsedMs, ok: p?.ok,
    };
    // phase 分辨「后台调用(compaction/historian/brainstorm/muse-judge/delegate)」与主循环调用(无 phase);
    // 缺了它导出的时间线两者混在一起,stall-timeline.mjs 也分不开。主循环侧 undefined,res.json 直接丢掉,不占体积。
    // A4/C-2 的仪器字段一并透传:cacheReported 分「上游没报缓存」与「真 0 命中」,systemBytes/toolsBytes
    // 是固定头的两块体量,headHash 串起 cache_probe,reasoningTokens 是推理分账 —— 少任何一个,
    // 导出的时间线都撑不起「缓存为什么没命中 / output 花在哪」这两问(Codex 评审三轮 #6)。
    // 主循环没报时这些键是 undefined,res.json 直接丢掉,不占导出体积。
    case 'usage': return {
      prompt: p?.prompt, completion: p?.completion, cached: p?.cached, phase: p?.phase,
      ttftMs: p?.ttftMs, uploadMs: p?.uploadMs, llmMs: p?.llmMs, requestBytes: p?.requestBytes, iteration: p?.iteration,
      cacheReported: p?.cacheReported, systemBytes: p?.systemBytes, toolsBytes: p?.toolsBytes,
      headHash: p?.headHash, reasoningTokens: p?.reasoningTokens,
    };
    // ponytail: 只带定位字段,不带 segments —— 逐段 hash/bytes 一次迭代九条,导出日志用不上;
    // 要逐段对比走 scripts/cache-hit-report.mjs,它直接读 agent_run_events。
    case 'cache_probe': return { probeSeq: p?.probeSeq, headHash: p?.headHash, changedSegments: p?.changedSegments, headHashSameAsAgentModel: p?.headHashSameAsAgentModel };
    case 'error': return { error: String(p?.error ?? '').slice(0, 200), aborted: !!p?.aborted };
    // 为什么问(escalate / mode / custom-ask)、引擎当时生效的档、团队转发的是哪位成员 —— 09-21 那份反馈只剩工具名,
    // 分不清「成员没跟上完全通行」和「越界写」。三者都不含路径 / 参数,可以进导出。
    case 'approval_request': return { name: p?.name, reason: p?.reason?.kind, mode: p?.reason?.mode, agent: p?.agentSlug };
    case 'approval_result': return { action: p?.action };
    default: return {};
  }
}
function timelineIso(v: any): string {
  if (v instanceof Date) return v.toISOString();
  const s = String(v ?? '');
  // SQLite CURRENT_TIMESTAMP 是无时区标记的 UTC;PG 侧已是 Date。带时区的原样解析。
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}
router.get('/agent/sessions/:id/timeline', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const runs = await query<any[]>(
      `SELECT id, status, model_id, error, created_at FROM agent_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 40`,
      [req.params.id],
    );
    runs.reverse(); // 时间正序
    const out: any[] = [];
    for (const r of runs) {
      // 流式帧只取时刻不取正文(payload 置 NULL):一个长 run 几万条 token 行,正文既没用又占传输。
      const rows = await query<any[]>(
        `SELECT seq, type, CASE WHEN type IN ('token','reasoning','tool_stream') THEN NULL ELSE payload END AS payload, created_at
         FROM agent_run_events WHERE run_id = ? ORDER BY seq`,
        [r.id],
      );
      const events: any[] = [];
      for (const row of rows) {
        const t = timelineIso(row.created_at);
        const last = events[events.length - 1];
        if (row.type === 'token' || row.type === 'reasoning' || row.type === 'tool_stream') {
          if (last && last.type === row.type && last.n) { last.tEnd = t; last.n++; continue; }
          events.push({ seq: row.seq, type: row.type, t, tEnd: t, n: 1 });
          continue;
        }
        events.push({ seq: row.seq, type: row.type, t, ...timelineFields(row.type, parseMaybeJson(row.payload)) });
      }
      out.push({ id: r.id, status: r.status, model_id: r.model_id, error: r.error || null, created_at: timelineIso(r.created_at), events });
    }
    res.json({ runs: out });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'timeline failed' });
  }
});

router.post('/agent/sessions/:id/compact', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const compactDenied = modeEntryDenied(storedConfigForAdmission(s.agent_config), 'compact');
    if (compactDenied) return res.status(409).json({ detail: 'Not available in this mode', code: compactDenied });
    const modelId = (typeof req.body?.model_id === 'string' && req.body.model_id) || s.model_id || '';
    if (!modelId) return res.status(400).json({ detail: '需要 model_id 才能压缩（会话未设模型）' });
    // 在途 run 正往 chat_messages 落段、也可能正落自己的检查点:手动压缩不与它并发(TUI 同款拒绝)。
    // 进程内 Map 看不到别的进程(TUI / 网关)的 run → 与删消息路由同样查 agent_runs 表(PI-DSH 评审 R6)。
    const inflight = await query<any[]>(
      `SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`,
      [req.params.id],
    );
    if (inflight.length || sessionHasActiveRun(req.params.id) || isDelegateActive(req.params.id)) return res.status(409).json({ detail: 'Session has an active run; compact after it finishes' });
    // instructions = /compact <focus>:一次性的 Additional focus(pi 同款),不落配置
    const focus = typeof req.body?.instructions === 'string' ? req.body.instructions.trim().slice(0, 2000) : '';
    // 旋钮与自动压缩同一契约:会话 agent_config.compaction > 该会话 Agent 的 [compaction] > config.json > 缺省
    let sessionCfg: any = (s as any).agent_config;
    if (typeof sessionCfg === 'string') { try { sessionCfg = JSON.parse(sessionCfg); } catch { sessionCfg = null; } }
    const agentSlug = typeof sessionCfg?.agentSlug === 'string' ? sessionCfg.agentSlug : '';
    const def = agentSlug ? await getAgent(agentSlug).catch(() => null) : null;
    const r = await compactSession(req.params.id, modelId, (s as any).app_id || 'tangu', undefined, {
      focus: focus || undefined,
      settings: resolveCompactionSettings(sessionCfg?.compaction, def?.compaction, globalCompactionLayer()),
    });
    if (!r.ok) return res.json({ ok: false, reason: r.reason });
    // 压缩后的上下文占用(粗估,见 sessionContextTokens):客户端的进度环读的是「最近一条主循环 usage」,手动压缩不产生
    // usage → 不给这个数,环会停在压缩前的值上,看起来像「压不下去」,直到下一条消息才自愈。重开应用走 /usage,同一个函数。
    const lastUsage = await lastMainLoopUsage(req.params.id).catch(() => ({}));
    res.json({ ok: true, summarizedCount: r.summarizedCount, throughTimestamp: r.throughTimestamp, contextTokens: compactedContextTokens(r.summary || '', lastUsage) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'compact failed' });
  }
});

// 旁聊(/btw):带着本会话上下文问一句题外话(services/aside.ts)。SSE:delta* → done | error。
// 不进主会话历史、不进 run 队列 —— 主 run 在飞也能问,且互不打断;客户端断开即中止上游请求。
// 答完写进 chat_asides(aside_id 续写那一条 / 没有就新开,挂在 message_id 上),done 带回 asideId。
// 每用户在飞上限:客户端一个会话一次一问,这道闸挡的是绕过客户端的并发刷(额度预检在请求前,并发时都能过预检)。
const ASIDE_MAX_IN_FLIGHT = 3;
const asideInFlight = new Map<string, number>();
router.post('/agent/sessions/:id/aside', authMiddleware, async (req: AuthRequest, res) => {
  const userId = req.user!.userId;
  const s = await getOwnSession(req.params.id, userId).catch(() => null);
  if (!s) return res.status(404).json({ detail: 'Session not found' });
  const asideDenied = modeEntryDenied(storedConfigForAdmission(s.agent_config), 'aside');
  if (asideDenied) return res.status(409).json({ detail: 'Not available in this mode', code: asideDenied });
  // 附件合计过大:回 400 带 code(客户端译成人话),不悄悄丢掉一部分 —— 用户会以为模型看到了
  if (asideAttachmentsTooLarge(req.body)) return res.status(400).json({ detail: 'Attachments too large', code: 'aside_attachments_too_large' });
  const input = normalizeAsideInput(req.body);
  if (!input) return res.status(400).json({ detail: 'question required' });
  const modelId = (typeof req.body?.model_id === 'string' && req.body.model_id) || s.model_id || resolveProfile(s.app_id)?.defaultModelId || '';
  if (!modelId) return res.status(400).json({ detail: 'model_id required' });
  const inFlight = asideInFlight.get(userId) || 0;
  if (inFlight >= ASIDE_MAX_IN_FLIGHT) return res.status(429).json({ detail: 'Too many side questions in flight' });
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.write(': open\n\n');
  const ac = new AbortController();
  // res 的 close 才是「连接没了」;req 的 close 在读完请求体时就会触发。
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const write = (event: object): void => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
    (res as any).flush?.();
  };
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': hb\n\n'); }, 15_000);
  asideInFlight.set(userId, inFlight + 1);
  try {
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
    const answer = await answerAside({
      sessionId: s.id, userId, modelId, appId: s.app_id, client: normalizeClientTag(req.body?.client),
      input, signal: ac.signal, onToken: (text) => write({ type: 'delta', text }),
      // 同主对话 run 的 agentConfig.visionMode / visionModelId(云端会话的引擎读不到本机 config.json,只能随请求带)
      visionMode: str(req.body?.vision_mode), visionModelId: str(req.body?.vision_model_id),
      thinkingLevel: asideThinkingLevel(req.body?.thinking_level),
      onStatus: (ev) => write({ type: 'status', ...ev }),
    });
    // 落库失败不影响这次回答(客户端照样拿到全文,只是重开时没有这一条)。附件只存记录(名字 / 类型 / 大小 / 缩略图),不存内容。
    const metas = attachmentMetas(input.attachments);
    const saved = answer.content
      ? await saveAside({
        asideId: typeof req.body?.aside_id === 'string' ? req.body.aside_id : undefined, sessionId: s.id, userId,
        messageId: typeof req.body?.message_id === 'string' ? req.body.message_id : undefined,
        turn: { question: input.question, ...(input.quote ? { quote: input.quote } : {}), answer: answer.content, ...(metas.length ? { attachments: metas } : {}) }, thread: input.thread,
      }).catch((e) => { console.warn('[aside] save failed:', e?.message || e); return undefined; })
      : undefined;
    write({ type: 'done', ...answer, modelId, ...(saved ? { asideId: saved.id, asideMessageId: saved.messageId } : {}) });
  } catch (e: any) {
    if (!ac.signal.aborted) write({ type: 'error', error: e?.message || 'side question failed' });
  } finally {
    clearInterval(heartbeat);
    const left = (asideInFlight.get(userId) || 1) - 1;
    if (left > 0) asideInFlight.set(userId, left); else asideInFlight.delete(userId);
    res.end();
  }
});

// 存下来的顺便问(「从这里分出」里重开 / 清空)。
router.get('/agent/sessions/:id/asides', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    res.json({ asides: await listAsides(s.id, userId) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list asides failed' });
  }
});

// Agent 私聊的自动话题(services/dmTopics.ts):消息 → 话题名。没有行 = 没分(界面当正常)。改名 / 挪段标 manual,后台不再动。
router.get('/agent/sessions/:id/dm-topics', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    if (!isAgentDmConfig(s.agent_config)) return res.json({ topics: [] });
    res.json({ topics: await listDmTopics(s.id) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list topics failed' });
  }
});

router.post('/agent/sessions/:id/dm-topics/rename', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    if (!isAgentDmConfig(s.agent_config)) return res.status(400).json({ detail: 'not an Agent direct chat' });
    const { from, to } = req.body || {};
    if (typeof from !== 'string' || !from.trim() || !cleanTopic(to)) return res.status(400).json({ detail: 'from and to are required' });
    const changed = await renameDmTopic(s.id, from, to);
    // 0 = 没找到这个名字(别处已经改过 / 名字对不上):告诉界面没改成,不假装成功
    if (!changed && from !== cleanTopic(to)) return res.status(409).json({ detail: 'topic not found', changed: 0 });
    res.json({ ok: true, changed });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'rename topic failed' });
  }
});

router.post('/agent/sessions/:id/dm-topics/move', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    if (!isAgentDmConfig(s.agent_config)) return res.status(400).json({ detail: 'not an Agent direct chat' });
    const { messageIds, to } = req.body || {};
    if (!cleanTopic(to) || !Array.isArray(messageIds) || !messageIds.length) return res.status(400).json({ detail: 'messageIds and to are required' });
    if (messageIds.length > DM_MOVE_MAX) return res.status(400).json({ detail: `at most ${DM_MOVE_MAX} messages per move` });
    const changed = await moveDmMessages(s.id, messageIds, to);
    if (!changed) return res.status(409).json({ detail: 'none of these messages are in this chat', changed: 0 });
    res.json({ ok: true, changed });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'move topic failed' });
  }
});

router.delete('/agent/sessions/:id/asides/:asideId', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    await deleteAside(req.params.asideId, s.id, userId);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete aside failed' });
  }
});

// 输入建议(services/promptSuggestion.ts):客户端收到 done 后来拉「用户下一句最可能发什么」,显示成输入框里的灰字。
// JSON { suggestion, usage? }。缺少有效快照、模型猜不准或服务已处理生成错误时，suggestion 为空串。
// 会话查询失败或不属于当前用户时返回 404。建议服务意外抛错时返回 500。
// 不落库、不进 run 队列。每个 run 的快照取走即删,所以一轮最多真调一次模型,不用另设并发闸。
router.post('/agent/sessions/:id/suggest', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const s = await getOwnSession(req.params.id, userId).catch(() => null);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    // 插件模式的会话不出建议:建议是另一次读历史 + 请求模型,不在模式的工具面和契约里
    if (rawConfigIsPluginMode(s.agent_config)) return res.json({ suggestion: '' });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const out = await suggestNextPrompt({
      sessionId: s.id, userId, appId: s.app_id,
      runId: typeof req.body?.run_id === 'string' ? req.body.run_id : undefined,
      client: normalizeClientTag(req.body?.client), signal: ac.signal,
    });
    if (!res.writableEnded) res.json(out);
  } catch (e) {
    sendInternalError(res, e, L('无法生成输入建议', 'Prompt suggestion failed'));
  }
});

/**
 * 全局压缩旋钮(config.json `compaction` 段)的读写口,供设置页用:
 *   GET /agent/compaction → { settings(全局层,只含已设字段), defaults, writable }
 *   PUT /agent/compaction { thresholdPercent: 30 } → { settings };某键给 null = 删掉交还缺省
 * 对下一个 run 生效(run 开头现读,不用重启)。⚠️ 写的是本进程的 config.json → 云端 worker(hostExec=false)
 * 一律 404,与 modelOverrides / providers 同门:那里一个进程服务所有用户。
 */
export function applyCompactionUpdate(body: any, hostExec: boolean): { code: number; body: any } {
  if (!hostExec) return { code: 404, body: { detail: 'Compaction settings are only available on a local engine (desktop / TUI)' } };
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length) return { code: 400, body: { detail: 'compaction fields required' } };
  try {
    return { code: 200, body: { settings: updateGlobalCompaction(body) } };
  } catch (e: any) {
    return { code: 400, body: { detail: e?.message || 'invalid compaction settings' } };
  }
}
router.get('/agent/compaction', authMiddleware, (_req, res) => {
  res.json({ settings: normalizeCompactionLayer(globalCompactionLayer()), defaults: DEFAULT_COMPACTION_SETTINGS, writable: deps().profile.capabilities.hostExec });
});
router.put('/agent/compaction', authMiddleware, (req, res) => {
  const r = applyCompactionUpdate(req.body, deps().profile.capabilities.hostExec);
  res.status(r.code).json(r.body);
});

// 会话内容级检索(P3):标题/摘要/**消息正文**。与模型侧 search_sessions 共用
// services/sessionSearch 的同一条 SQL —— 两边各写一份就会出现「界面搜得到、模型搜不到」。
// 与工具的唯一差别:不排除当前会话(用户就可能在找手上这段),且回传结构化命中(带 messageId 供跳转)。
router.get('/agent/sessions/search', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const profile = resolveProfile(req.query.app_id ? String(req.query.app_id) : undefined);
    if (!profile) return res.status(400).json({ detail: `unknown app_id: ${req.query.app_id}` });
    for (const k of ['before', 'after'] as const) {
      if (String(req.query[k] ?? '').trim() && !dayArg(req.query[k])) {
        return res.status(400).json({ detail: `${k} must be a YYYY-MM-DD date` });
      }
    }
    const hits = await searchSessions({
      userId,
      appId: profile.appId,
      terms: splitTerms(String(req.query.q ?? '')),
      limit: Math.floor(Math.min(Math.max(1, Number(req.query.limit) || 20), 50)),
      before: dayArg(req.query.before),
      after: dayArg(req.query.after),
    });
    res.json({
      hits: hits.map((h) => ({
        id: h.id,
        title: String(h.title ?? ''),
        summary: String(h.summary ?? ''),
        archived: h.archived === true || h.archived === 1 || h.archived === '1',
        updatedAt: fmtDate(h.updated_at),
        ...(h.hit ? { hit: h.hit } : {}),
      })),
    });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'search sessions failed' });
  }
});

// 文件改动记录:按时间窗(每轮回复一个窗)从检查点算「改了哪些文件 / 加减多少行」,只读。
//   GET changes?bounds=a,b,c   → 窗口 [a,b),[b,c),[c,∞);不带 bounds = 整个会话 [0,∞)
//   GET changes/diff?since=&until=&path=   → 单个窗口,带 patch(until 空 = 到现在;path 可选)
const MAX_CHANGE_ITEMS = 500;
/** 毫秒时间戳:非负安全整数,否则 null。 */
function msArg(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,16}$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isSafeInteger(n) ? n : null;
}

router.get('/agent/sessions/:id/changes', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const raw = req.query.bounds;
    if (raw !== undefined && typeof raw !== 'string') return res.status(400).json({ detail: 'bounds must be a comma-separated list' });
    let windows: ChangeWindow[] = [{ since: 0, until: null }];
    if (raw && raw.trim()) {
      const parts = raw.split(',');
      if (parts.length > MAX_CHANGE_ITEMS) return res.status(400).json({ detail: `at most ${MAX_CHANGE_ITEMS} bounds` });
      const nums = parts.map(msArg);
      if (nums.some((n, i) => n === null || (i > 0 && n < (nums[i - 1] as number)))) {
        return res.status(400).json({ detail: 'bounds must be ascending non-negative integer ms timestamps' });
      }
      windows = (nums as number[]).map((since, i) => ({ since, until: i + 1 < nums.length ? (nums[i + 1] as number) : null }));
    }
    const lists = await listChanges(req.params.id, windows);
    res.json({ windows: windows.map((w, i) => ({ since: w.since, until: w.until, files: lists[i] })) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list changes failed' });
  }
});

router.get('/agent/sessions/:id/changes/diff', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const since = msArg(req.query.since);
    if (since === null) return res.status(400).json({ detail: 'since (ms timestamp) is required' });
    const rawUntil = req.query.until;
    let until: number | null = null;
    if (rawUntil !== undefined && rawUntil !== '') {
      until = msArg(rawUntil);
      if (until === null || until < since) return res.status(400).json({ detail: 'until must be an ms timestamp >= since, or empty' });
    }
    const rawPath = req.query.path;
    if (rawPath !== undefined && (typeof rawPath !== 'string' || !rawPath)) return res.status(400).json({ detail: 'path must be a non-empty string' });
    const [files] = await listChanges(req.params.id, [{ since, until }], { diff: true, ...(rawPath ? { path: rawPath as string } : {}) });
    res.json({ files });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'diff changes failed' });
  }
});

// 审阅页「未提交(Git)」范围:会话所属项目目录(与 git 工具同口径:会话存档的 project_path,不认客户端给的目录)
// 相对 HEAD 的改动 + 未跟踪文件。只读;不在本机引擎 / 不是项目会话 / 目录没了 → available:false, reason:'nocwd'。
router.get('/agent/sessions/:id/changes/git', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const rawPath = req.query.path;
    if (rawPath !== undefined && (typeof rawPath !== 'string' || !rawPath)) return res.status(400).json({ detail: 'path must be a non-empty string' });
    const diff = req.query.diff === '1' || req.query.diff === 'true';
    const nocwd = { available: false, reason: 'nocwd', files: [] };
    if (!deps().profile.capabilities.hostExec || !s.project_path) return res.json(nocwd);
    let cwd: string;
    try { cwd = await canonicalProjectPath(String(s.project_path)); } catch { return res.json(nocwd); }
    // 11-07 多仓:项目碰得到的每个仓各列一份(额外文件夹只认本人本地请求,远程来的不带)
    const cfg = typeof s.agent_config === 'string' ? (() => { try { return JSON.parse(s.agent_config); } catch { return null; } })() : s.agent_config;
    const extra = parseRemoteOrigin(req.headers) ? [] : extraRootsOf(cfg);
    const repos = (await listProjectRepos(cwd, extra).catch(() => [])).slice(0, 20).map((r) => ({ id: r.id, name: r.name, label: r.label, root: r.root, group: r.group, dir: repoCwd(r) }));
    res.json(await listGitChangesMulti(cwd, repos, { diff, ...(rawPath ? { path: rawPath as string } : {}) }));
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list git changes failed' });
  }
});

// 代码检查点(rewind):列出本会话的写工具快照 / 把代码恢复到某时刻。
// 对话侧回退复用 messages/delete;两者由客户端按用户选的档位分别调用(仅代码/仅对话/两者)。
router.get('/agent/sessions/:id/checkpoints', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    res.json({ checkpoints: await listCheckpoints(req.params.id) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list checkpoints failed' });
  }
});

router.post('/agent/sessions/:id/checkpoints/restore', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    // 消息回退用墙钟 at;检查点撤销用明确身份,不能把排序序号冒充时间戳。
    const rawAt = req.body?.at;
    const checkpointId = req.body?.checkpointId;
    const hasAt = rawAt !== undefined;
    const hasCheckpointId = checkpointId !== undefined;
    if (hasAt === hasCheckpointId) return res.status(400).json({ detail: 'exactly one of at or checkpointId is required' });
    const at = Number(rawAt);
    if (hasAt && ((typeof rawAt !== 'number' && typeof rawAt !== 'string') || !Number.isFinite(at) || at <= 0)) {
      return res.status(400).json({ detail: 'at must be a positive ms timestamp' });
    }
    if (hasCheckpointId && (typeof checkpointId !== 'string' || !checkpointId.length || checkpointId.length > 128 || checkpointId.trim() !== checkpointId)) {
      return res.status(400).json({ detail: 'checkpointId must be a non-empty ID of at most 128 characters' });
    }
    // 单文件撤销:paths 只恢复这些路径。只有「没传」才是全部 —— null / [] 一律 400,
    // 免得前端一个空值把整段代码都回退了。
    const rawPaths = req.body?.paths;
    if (rawPaths !== undefined && (!Array.isArray(rawPaths) || !rawPaths.length || rawPaths.length > MAX_CHANGE_ITEMS
      || !rawPaths.every((p: unknown) => typeof p === 'string' && p.length > 0))) {
      return res.status(400).json({ detail: `paths must be 1-${MAX_CHANGE_ITEMS} non-empty strings` });
    }
    const keepEdited = req.body?.keepEdited;
    if (keepEdited !== undefined && typeof keepEdited !== 'boolean') return res.status(400).json({ detail: 'keepEdited must be a boolean' });
    // 与 messages/delete 同款闸:在飞 run 正在改文件,恢复会与它对写。
    const inflight = await query<any[]>(
      `SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`,
      [req.params.id],
    );
    if (inflight.length || isDelegateActive(req.params.id)) return res.status(409).json({ detail: 'run in progress' });
    const opts: { paths?: string[]; keepEdited?: boolean } = {};
    if (rawPaths !== undefined) opts.paths = rawPaths as string[];
    if (keepEdited !== undefined) opts.keepEdited = keepEdited;
    res.json(hasCheckpointId
      ? await restoreCodeCheckpoint(req.params.id, checkpointId, opts)
      : await restoreCodeSince(req.params.id, at, opts));
  } catch (e: any) {
    if (e instanceof CheckpointNotFoundError) return res.status(404).json({ detail: 'Checkpoint not found' });
    res.status(500).json({ detail: e?.message || 'restore checkpoint failed' });
  }
});

// 改多维表的撤销(services/tableStore.ts):一张改动卡 = 一条回复对一张表的若干次改动。记录只在做改动的那台设备上,
// 别的设备问到的是 known:false,卡上不给撤销。
const tableChangeIds = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.length <= 200 && v.every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x)) ? v as string[] : null;

router.get('/agent/sessions/:id/table-changes', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const ids = tableChangeIds(String(req.query.ids ?? '').split(',').filter(Boolean));
    if (!ids) return res.status(400).json({ detail: 'ids must be 1-200 change ids' });
    res.json(await changesStatus(req.params.id, ids));
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read table changes failed' });
  }
});

router.post('/agent/sessions/:id/table-changes/undo', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json({ detail: 'Session not found' });
    const ids = tableChangeIds(req.body?.ids);
    if (!ids) return res.status(400).json({ detail: 'ids must be 1-200 change ids' });
    // 不等这一轮跑完:按格比对 + 写锁,和还在改这张表的 Agent 不会互相盖掉。
    // 会让藏起来的内容重新公开时先回 needs_confirm,一处不写;用户点头后带着那次的 confirm 再来。
    const { confirm } = req.body;
    if (confirm !== undefined && (typeof confirm !== 'string' || !/^[0-9a-f]{64}$/.test(confirm))) return res.status(400).json({ detail: 'confirm must be the value of the last reply' });
    res.json(await undoChanges(req.params.id, ids, libraryOpener(deps().brain.amadeus), confirm ? { confirm } : {}));
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'undo table changes failed' });
  }
});

/** PATCH 体并进存值:null = 删这个键,其余逐键覆盖;没提到的键原样保留。 */
export function mergeConfigPatch(stored: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, unknown>) } : {};
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete out[k]; else out[k] = v; }
  return out;
}

/** 会话配置两个写口共用一条路径:PUT = 整对象替换(老客户端 / 新会话初始配置),PATCH = 只带要改的键、并进存值。
 *  客户端拿本地缓存整对象写回,会把别的窗口改过的、或同窗口先发后到的旧值一起盖回去 —— 审批档是引擎审批时现读的存值,
 *  被盖回去 = 悄悄放宽,所以桌面各 setter 走 PATCH。同会话的两种写都按会话串行:读存值 → 合并 → 落库之间不许别的写插进来。 */
async function writeSessionConfig(req: AuthRequest, res: Response, body: Record<string, any>, merge: boolean): Promise<void> {
  const id = req.params.id;
  await withKeyLock(`session:config:${id}`, async () => {
    const s = await getOwnSession(id, req.user!.userId);
    if (!s) return void res.status(404).json({ detail: 'Session not found' });
    const factErr = validSessionFacts(body);
    if (factErr) return void res.status(400).json({ detail: factErr });
    const stored = parseMaybeJson(s.agent_config);
    const msgCount = hasLockedFactKey(stored)
      ? Number((await query<any[]>(`SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?`, [id]))[0]?.n || 0)
      : 0;
    // 轨道身份键要改(存值里有、请求里不同)时,活动 run 期间一律 409:首轮 run 刚提交、用户消息还没落库(COUNT=0)那一瞬,
    // 锁按消息数是不生效的,而 dispatchRun 可能已按旧身份分了流(creview 09-16 P1)。
    // 漏传身份键不算「改」(锁会补回);只有请求里显式带了不同的值才算(PATCH 的 null = 删,也算)。
    const identityChange = hasLockedFactKey(stored) && LOCKED_SESSION_FACT_KEYS.some((k) => k !== 'preset'
      && Object.prototype.hasOwnProperty.call(stored, k) && (stored as any)[k] != null
      && Object.prototype.hasOwnProperty.call(body, k) && (body as any)[k] !== (stored as any)[k]);
    if (identityChange) {
      const active = await query<any[]>(`SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`, [id]);
      if (active.length) return void res.status(409).json({ detail: 'session identity is locked while a run is active' });
    }
    const merged = applySessionFactLock(stored, merge ? mergeConfigPatch(stored, body) : body, msgCount);
    // 远程写(契约 C7):只收白名单键(agentSlug / 模型 / 思考档 / 标题 / 审批档),其余键保留存值;审批档不许抬过上限(C3)。
    const remote = parseRemoteOrigin(req.headers);
    // 远程标记是引擎盖的(见 services/remoteOrigin.remoteOriginMarker):远程写走白名单本就动不了它;本机写(尤其 PUT 整对象替换、
    // 客户端拿不带标记的旧缓存写回)也不许把已有标记抹掉 —— 桌面设备页的主机文件读范围按它排除远端动过的会话目录(D1)。
    // 本机写**加**标记不拦(只会收紧)。
    const storedObj: Record<string, any> = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as any) : {};
    const storedMarker = storedObj.remoteOrigin;
    // remoteContent(远端改过标题类的键,见上面 PATCH /agent/sessions/:id)同理:本机写抹不掉;远程写走白名单本就保留存值。
    const storedContentMarker = storedObj.remoteContent;
    let cfg = remote ? applyRemoteConfigWrite(stored, merged)
      : { ...merged, ...(storedMarker != null ? { remoteOrigin: storedMarker } : {}), ...(storedContentMarker != null ? { remoteContent: storedContentMarker } : {}) };
    // 远端改了配置里的 title / name(白名单里仅有的两个「远端给的串」键)→ 同一次写里盖 remoteContent(已有则保留原值)。
    if (remote && storedContentMarker == null && (['title', 'name'] as const).some((k) => cfg[k] !== storedObj[k])) {
      cfg = { ...cfg, remoteContent: remoteOriginMarker(remote) };
    }
    if (storedObj.pluginOwner && s.kind === 'task') {
      cfg.pluginOwner = storedObj.pluginOwner;
      cfg.pluginReadOnly = storedObj.pluginReadOnly;
      cfg.pluginToolNames = storedObj.pluginToolNames;
      cfg.externalSession = storedObj.externalSession;
    }
    // 团队模式下没有计划模式(settleTeamPlanMode):在身份锁与远程白名单都合并完的最终值上结算 —— 开团队的那一笔顺手关掉计划模式,
    // 团队会话里开计划模式的那一笔落成关。不报错:客户端不等这个响应就改了本地值,报错只会让两边对不上。
    cfg = settleTeamPlanMode(cfg);
    if (cfg.amadeusExtraRoots !== undefined || storedObj.amadeusExtraRoots !== undefined) {
      cfg.amadeusExtraRoots = markedAmadeusRoots({
        extraRoots: cfg.extraRoots,
        amadeusExtraRoots: cfg.amadeusExtraRoots ?? storedObj.amadeusExtraRoots,
      });
    }
    // 锁合并之后再校验一次:请求体单看合法(只带 soloEngineId),合并回存值的 soloAgentSlug 就成了双身份 —— 这种写整条拒绝(creview 09-16 P0)。
    const mergedErr = validSessionFacts(cfg);
    if (mergedErr) return void res.status(400).json({ detail: mergedErr });
    // 配置变化不是消息活动:点击会话后的懒加载/补全也可能写配置,绝不能因此刷新列表排序。
    await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = ?`, [JSON.stringify(cfg), id]);
    res.json({ agent_config: cfg });
  });
}

/**
 * 「用新版本继续」:官方插件升级后,用户在原对话里点一下,这条会话改认现在这份声明。只换指纹和给了哪些工具,不换 mode。
 * 请求带上用户看到的那份指纹:点的工夫插件又升了一次,他同意的就不是现在这份,拒。
 */
router.post('/agent/sessions/:id/mode/continue', authMiddleware, async (req: AuthRequest, res) => {
  const refuse = (status: number, code: string, detail: string): void => { res.status(status).json({ code, error: code, detail }); };
  try {
    if (parseRemoteOrigin(req.headers)) return refuse(403, 'local_only', 'Do this on the computer the chat runs on.');
    const id = req.params.id;
    await withKeyLock(`session:config:${id}`, async () => {
      const s = await getOwnSession(id, req.user!.userId);
      if (!s) return refuse(404, 'session_not_found', 'Session not found');
      const stored = storedConfigForAdmission(s.agent_config) as Record<string, any> | null | typeof UNREADABLE;
      if (stored === UNREADABLE) return refuse(409, 'session_unreadable', 'The settings of this chat cannot be read.');
      if (!stored || !parsePluginMode(stored.mode)) return refuse(400, 'not_a_plugin_mode', 'This chat does not use a mode added by a plugin.');
      const spec = pluginModeSpec(stored.mode);
      if (!spec) return refuse(409, 'mode_unavailable', 'This mode is not available. Install or enable its plugin first.');
      if (!spec.official) return refuse(403, 'not_official', 'Start a new chat to use the updated mode.');
      if (req.body?.fingerprint !== spec.fingerprint) return refuse(409, 'mode_changed', 'The mode changed again. Check what is new and try again.');
      const unfit = pluginModeCreateError(stored, false, !!s.project_path && !s.projectless);
      if (unfit) return refuse(409, 'mode_unavailable', unfit);
      const active = await query<any[]>(`SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`, [id]);
      if (active.length) return refuse(409, 'running', 'Wait for the current reply to finish.');
      const cfg = stampModeFingerprint(stored);
      await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = ?`, [JSON.stringify(cfg), id]);
      res.json({ agent_config: cfg });
    });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'could not continue with the updated mode' });
  }
});

router.put('/agent/sessions/:id/config', authMiddleware, async (req: AuthRequest, res) => {
  try {
    await writeSessionConfig(req, res, req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}, false);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'put config failed' });
  }
});

router.patch('/agent/sessions/:id/config', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ detail: 'config patch must be an object' });
    await writeSessionConfig(req, res, req.body, true);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'patch config failed' });
  }
});

// 任务卡 / 作品卡「处理过了」的记录(chat_sessions.card_marks,services/cardMarks.ts):同一台引擎的各端(本机 / 手机 / 网页 /
// 连过来的电脑)共用,客户端 localStorage 只当缓存。会话不存在 / 不是本人的 → 404 带 error: 'session_not_found'(客户端据此把它和
// 「老引擎没这条路由」的 404 分开)。存值读不出来 → 500,不当空表,也不往回写。读写都带 user_id(核过归属之后会话被删、
// 同 id 被别人建回来,也碰不到别人那行)。
const cardMarksRow = async (id: string, userId: string): Promise<{ card_marks: unknown } | undefined> =>
  (await query<any[]>(`SELECT card_marks FROM chat_sessions WHERE id = ? AND user_id = ?`, [id, userId]))[0];
const sessionNotFound = { detail: 'Session not found', error: 'session_not_found' } as const;

router.get('/agent/sessions/:id/card-marks', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const s = await getOwnSession(req.params.id, req.user!.userId);
    if (!s) return res.status(404).json(sessionNotFound);
    const row = await cardMarksRow(req.params.id, req.user!.userId);
    if (!row) return res.status(404).json(sessionNotFound);
    res.json({ marks: liveCardMarks(parseStoredCardMarks(row.card_marks), Date.now()) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'get card marks failed' });
  }
});

router.post('/agent/sessions/:id/card-marks', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const now = Date.now();
    const userId = req.user!.userId;
    const incoming = readCardMarksBody(req.body, now);
    if (typeof incoming === 'string') return res.status(400).json({ detail: incoming });
    // 读存值 → 合并 → 落库按会话串行(两个客户端同时记不同的卡,谁也不能拿旧表把对方那条盖掉)。只动这一列,不碰 updated_at:
    // 记一张卡不是消息活动,不该把会话顶到列表最上面。
    // ponytail: 锁是进程内的(同 writeSessionConfig);多个进程共用一个 PG 时两次写仍可能互相盖掉一条 ——
    // 被盖掉的那条还在记它的那台客户端本机,下次读成功时补传(pendingTasks reconcile)。要严格再上行锁 / CAS。
    await withKeyLock(`session:card-marks:${req.params.id}`, async () => {
      const s = await getOwnSession(req.params.id, userId);
      if (!s) return void res.status(404).json(sessionNotFound);
      const row = await cardMarksRow(req.params.id, userId);
      if (!row) return void res.status(404).json(sessionNotFound);
      const merged = mergeCardMarks(parseStoredCardMarks(row.card_marks), incoming, now);
      await query(`UPDATE chat_sessions SET card_marks = ? WHERE id = ? AND user_id = ?`, [JSON.stringify(merged), req.params.id, userId]);
      res.json({ marks: merged });
    });
  } catch (e: any) {
    if (res.headersSent) return;
    if (e instanceof CardMarksFullError) return void res.status(413).json({ detail: e.message, error: 'card_marks_full' });
    res.status(500).json({ detail: e?.message || 'mark cards failed' });
  }
});

export default router;
