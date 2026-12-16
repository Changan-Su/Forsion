/**
 * 私聊(Agent 轨道 / 独立 State)会话端点 —— host-only(与 routes/agents.ts 的 ensureLocal 同形,云端 404)。
 *   POST /agent/solo/:kind/:id/open    → { session, created }  该 Agent / 外部引擎的活动私聊会话;没有就建一条
 *   POST /agent/solo/:kind/:id/rotate  → { session, memory }   「新会话(先总结记忆)」:旧会话有活动 run → 409;
 *                                         Agent:强制 Historian 采一次候选(后台,含标题/摘要)→ 归档旧会话 → 建新 → 候选采完后 Dream 整固
 *                                         引擎:没有 Tangu 记忆,只归档 + 建新(memory:'none')
 * kind = 'agent' | 'engine'。会话形状(方案 §5.1):kind='user' + projectless + agent_config{ soloAgentSlug | soloEngineId,
 * execMode:'host', cwd:<Library>, preset:null };轨道身份键由 routes/sessions.ts 的锁与 agentLoop 的条件绑定钉死。
 * 单点建会话:多窗口/多设备同时点头像也只会得到同一条活动会话(先查后建,与 open 同一条查询)。
 */
import { Router, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { mkdirSync } from 'node:fs';
import { authMiddleware, AuthRequest } from '../core/http.js';
import { query } from '../core/db.js';
import { soloPredicate, type SoloKind } from '../services/sessionCleanup.js';
import { deps } from '../seams/runtime.js';
import { getAgent, isValidSlug, libDirOf, resolveMemorySlug } from '../agents/agentRegistry.js';
import { engineLibDir } from '../core/tanguHome.js';
import { SESSION_COLS, rowToSession } from './sessions.js';
import { forceHistorianForSession } from '../services/localHistorian.js';
import { startMemoryDream } from '../services/memoryDream.js';
import { assertAccountWrite, StorageLimitError } from '../services/accountStorage.js';
import { withKeyLock } from '../core/keyLock.js';

const router = Router();
const ENGINE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ENGINE_UNTITLED = 'New Chat';

function ensureLocal(res: any): boolean {
  if (!deps().profile.capabilities.hostExec) {
    res.status(404).json({ detail: '私聊仅在本地(桌面/TUI)可用' });
    return false;
  }
  return true;
}

/** 解析路径参数:agent 要存在于本地 agents 目录;engine 要在引擎管理器里注册。返回建会话所需的三样东西。 */
async function resolveSolo(kind: string, id: string): Promise<{ kind: SoloKind; title: string; cwd: string; agentConfig: Record<string, unknown>; modelId: string | null; memSlug: string | null } | null> {
  if (kind === 'agent') {
    if (!isValidSlug(id)) return null;
    const def = await getAgent(id);
    if (!def) return null;
    const cwd = def.libraryDir || libDirOf(id);
    return {
      kind, title: ENGINE_UNTITLED, cwd, memSlug: resolveMemorySlug(def), // 名字随语言和改名变,不落库:桌面按 agent_config.soloAgentSlug 现取
      modelId: def.model || null,
      agentConfig: { soloAgentSlug: id, agentSlug: id, execMode: 'host', cwd, preset: null },
    };
  }
  if (kind === 'engine') {
    if (!ENGINE_ID_RE.test(id)) return null;
    const engines = deps().engines;
    if (!engines?.has(id)) return null;
    const item = engines.list().find((e) => e.id === id);
    const cwd = engineLibDir(id);
    return {
      kind, title: item?.name || id, cwd, memSlug: null, modelId: null,
      agentConfig: { soloEngineId: id, engineId: id, execMode: 'host', cwd, preset: null },
    };
  }
  return null;
}

/** 活动私聊会话:未归档的那条(谓词见 sessionCleanup.soloPredicate)。 */
async function activeSolo(userId: string, appId: string, kind: SoloKind, id: string): Promise<any | null> {
  const pred = soloPredicate(kind);
  const rows = await query<any[]>(
    `SELECT ${SESSION_COLS} FROM chat_sessions WHERE user_id = ? AND app_id = ? AND archived = ? AND kind = 'user' AND ${pred}
     ORDER BY updated_at DESC LIMIT 1`,
    [userId, appId, false, id],
  );
  return rows[0] ? rowToSession(rows[0]) : null;
}

async function hasActiveRun(sessionId: string): Promise<boolean> {
  const rows = await query<any[]>(`SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued','running') LIMIT 1`, [sessionId]);
  return rows.length > 0;
}

async function createSolo(userId: string, appId: string, r: NonNullable<Awaited<ReturnType<typeof resolveSolo>>>,previous?:string): Promise<any> {
  try { mkdirSync(r.cwd, { recursive: true }); } catch { /* 目录建不了也让会话建起来:cwd 缺失时 fs 工具会按越界/不存在报错,可见可修 */ }
  const id = uuidv4();
  const sql=`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, emoji, project_path, project_name, projectless, agent_config)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const args=[id, userId, appId, r.title.slice(0, 200), r.modelId || deps().profile.defaultModelId || null, null, null, null, true, JSON.stringify(r.agentConfig)];
  if(previous){
    const host=deps().host;
    const {continueTopics}=await import('../services/childSessions.js');
    if(!host.transactionSync)throw Error('Local transaction unavailable');
    host.transactionSync(run=>{
      run('UPDATE chat_sessions SET archived = ? WHERE id = ? AND user_id=?',[true,previous,userId]);
      run(sql,args);
      if(r.kind==='agent')continueTopics(previous,id,userId,run);
    });
  }else await query(sql,args);
  const rows = await query<any[]>(`SELECT ${SESSION_COLS} FROM chat_sessions WHERE id = ?`, [id]);
  return rowToSession(rows[0]);
}

/** 活动私聊会话的 id(不建)。 */
export async function activeSoloId(userId: string, appId: string, kind: SoloKind, id: string): Promise<string | null> {
  return (await activeSolo(userId, appId, kind, id))?.id ?? null;
}

/** Deliver inside the same lock used to open or rotate this Agent's active Solo. */
export async function withAgentSoloSession<T>(
  userId: string, slug: string, use: (session: { id: string }) => Promise<T>,
): Promise<T | null> {
  const appId = deps().profile.appId;
  const r = await resolveSolo('agent', slug);
  if (!r) return null;
  return withKeyLock(`solo:${userId}:agent:${slug}`, async () => {
    const session = await activeSolo(userId, appId, 'agent', slug) ?? await createSolo(userId, appId, r);
    return use(session);
  });
}

// Separate route patterns let the multi-account router select Agent chats
// without mounting the external engine endpoint or duplicating session logic.
function openSolo(kind: SoloKind) {
  return async (req: AuthRequest, res: Response) => {
    if (!ensureLocal(res)) return;
    try {
      const userId = req.user!.userId;
      const appId = deps().profile.appId;
      const r = await resolveSolo(kind, req.params.id);
      if (!r) return res.status(404).json({ detail: 'unknown agent or engine' });
      // 先查后建按 (user, kind, id) 串行:两个窗口同时点头像只得一条(creview 09-16 P1)。
      const out = await withKeyLock(`solo:${userId}:${r.kind}:${req.params.id}`, async () => {
        const cur = await activeSolo(userId, appId, r.kind, req.params.id);
        if (cur) return { session: cur, created: false };
        // Reopening an existing conversation stays available at the storage limit.
        await assertAccountWrite(userId, Number(req.headers['content-length']) || 0);
        return { session: await createSolo(userId, appId, r), created: true };
      });
      res.json(out);
    } catch (e: any) {
      if (e instanceof StorageLimitError) return res.status(507).json({ code: e.code, detail: e.message });
      res.status(500).json({ detail: e?.message || 'solo open failed' });
    }
  };
}

router.post('/agent/solo/agent/:id/open', authMiddleware, openSolo('agent'));
router.post('/agent/solo/engine/:id/open', authMiddleware, openSolo('engine'));

router.post('/agent/solo/:kind/:id/rotate', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const appId = deps().profile.appId;
    const r = await resolveSolo(req.params.kind, req.params.id);
    if (!r) return res.status(404).json({ detail: 'unknown agent or engine' });
    await withKeyLock(`solo:${userId}:${r.kind}:${req.params.id}`, async () => {
    const cur = await activeSolo(userId, appId, r.kind, req.params.id);
    if (cur && (await hasActiveRun(cur.id))) { res.status(409).json({ detail: 'run_active' }); return; }
    // 记忆:只有 Agent 私聊有 Tangu 记忆。强制采候选在后台跑(Historian 自带 90s 预算与并发上限),采完再 Dream 整固;
    // 本地 Historian 不跳过 archived,先归档不影响它;客户端拿到新会话即可继续,采集状态经 memory 字段告知。
    let memory: 'queued' | 'skipped' | 'none' = 'none';
    if (cur && r.kind === 'agent' && r.memSlug) {
      const started = forceHistorianForSession(cur.id, userId, r.memSlug);
      memory = started ? 'queued' : 'skipped';
      if (started) void started.then((ran) => { if (ran) startMemoryDream(userId, r.memSlug!, { trigger: 'archive' }); }).catch(() => {});
    }
    const session=await createSolo(userId,appId,r,cur?.id);
    res.json({ session, memory });
    });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'solo rotate failed' });
  }
});

export default router;
