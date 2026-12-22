/** Local, plugin-owned task sessions. Never borrow an Agent's private-session identity. */
import { randomUUID } from 'node:crypto';
import { holdEngineConversation } from '../engines/residentHold.js';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { query, getDbType } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { currentRunId } from '../seams/runContext.js';
import { createRun, getRun, listEventsFrom } from '../services/runStore.js';
import { subscribe } from '../services/eventBus.js';
import { listPrompts } from '../services/pendingPromptIndex.js';
import { readProjectSettings } from '../services/projectContext.js';
import { normalizeApprovalMode, storedApprovalMode, type ApprovalMode } from '../services/approvals.js';
import { getAgent } from '../agents/agentRegistry.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
import { effectiveRemote } from '../services/remoteOrigin.js';
import { isForbiddenProjectRoot } from '../tools/builtin/startProjectSession.js';
import type { RealtimeActUiReservationResult } from '../services/agentLoop.js';

export interface PluginRunStart {
  userId: string; prompt: string; cwd: string; modelId?: string; thinkingLevel?: string;
  agentSlug?: string; engineId?: string; engineModelId?: string; planMode?: boolean;
  parentSessionId?: string; sessionId?: string; requestId?: string; title?: string;
  readOnly?: boolean; toolNames?: string[]; resumeSessionId?: string;
}
/** Metadata only; a normal session's identity never grants plugin task ownership. */
export interface PluginRunContext {
  sessionId: string;
  cwd: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  approvalMode: ApprovalMode | null;
}
const decode = (x: any): any => typeof x === 'string' ? JSON.parse(x) : x || {};
const uuid = /^[a-f0-9]{8}-[a-f0-9-]{27,40}$/i;
const locks = new Map<string, Promise<unknown>>();
export function createPluginRuns(owner: string, alive: () => boolean, own: (off: () => void) => void = () => {}, ownedTools: () => string[] = () => []) {
  const check = (): void => {
    if (!alive()) throw new Error('Plugin is disabled');
    if (!deps().profile.capabilities.hostExec) throw new Error('Task runs require a local engine');
    const runId = currentRunId();
    if (runId && effectiveRemote({ runId })) throw new Error('Task dispatch requires local authorization');
  };
  const ownedSession = async (sessionId: string, userId: string) => {
    check();
    const rows = await query<any[]>('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?', [sessionId, userId]);
    const session = rows[0];
    if (!session || session.kind !== 'task' || decode(session.agent_config).pluginOwner !== owner) throw new Error('Task session not owned by this plugin');
    return session;
  };
  const owned = async (runId: string, userId: string) => {
    check();
    const run = await getRun(runId);
    if (!run) throw Object.assign(new Error('Run not found'), { code: 'RUN_NOT_FOUND' });
    if (run.user_id !== userId) throw new Error('Run not owned by this plugin');
    if (decode(run.input).pluginOwner !== owner) await ownedSession(run.session_id, userId);
    return run;
  };
  return {
    async context(sessionId: string, userId: string): Promise<PluginRunContext> {
      check();
      if (typeof sessionId !== 'string' || !sessionId.trim() || typeof userId !== 'string' || !userId.trim()) throw new Error('Session and authenticated user are required');
      // Callers supply req.user.userId from an authenticated scoped route, never a body owner.
      // Deliberately omit messages, title, and all other session data from this query.
      const rows = await query<Array<{ id: string; project_path: string | null; model_id: string | null; agent_config: unknown }>>(
        'SELECT id, project_path, model_id, agent_config FROM chat_sessions WHERE id = ? AND user_id = ?', [sessionId, userId],
      );
      check();
      const session = rows[0];
      if (!session) throw new Error('Session not found');
      const config = decode(session.agent_config);
      return {
        sessionId: session.id,
        cwd: typeof session.project_path === 'string' && path.isAbsolute(session.project_path) ? session.project_path : null,
        modelId: typeof session.model_id === 'string' && session.model_id ? session.model_id : null,
        thinkingLevel: typeof config?.thinkingLevel === 'string' && config.thinkingLevel ? config.thinkingLevel : null,
        approvalMode: normalizeApprovalMode(config?.approvalMode, `session ${session.id}`) ?? null,
      };
    },
    async start(p: PluginRunStart): Promise<{ sessionId: string; runId: string }> {
      check();
      if (!p.userId || !p.prompt?.trim() || p.prompt.length > 100_000 || !path.isAbsolute(p.cwd)) throw new Error('User, prompt and absolute project directory are required');
      if (p.agentSlug && p.engineId) throw new Error('Choose an Agent or an external engine');
      if (p.toolNames && (!Array.isArray(p.toolNames) || p.toolNames.some(n => n !== 'ask_user' && !ownedTools().includes(n)))) throw new Error('Only this plugin\'s tools can be bridged');
      if (p.resumeSessionId && (!p.engineId || !/^[a-zA-Z0-9_-]{1,160}$/.test(p.resumeSessionId))) throw new Error('Invalid external session');
      if (p.engineId && p.planMode) throw new Error('External engines do not support plan mode');
      if (p.engineId && (isHostSandboxRestricted() || !deps().engines?.list().some(e => e.id === p.engineId && e.available))) throw new Error('External engine is unavailable');
      if (p.agentSlug && !(await getAgent(p.agentSlug))) throw new Error('Agent not found');
      const cwd = await realpath(p.cwd);
      if (!(await stat(cwd)).isDirectory() || isForbiddenProjectRoot(cwd)) throw new Error('Invalid project directory');
      const sessionId = p.sessionId || randomUUID(), runId = p.requestId || randomUUID();
      if (!uuid.test(sessionId) || !uuid.test(runId)) throw new Error('Invalid task session or request ID');
      const key = `${owner}:${sessionId}`;
      const before = locks.get(key) || Promise.resolve();
      const work = before.catch(() => {}).then(async () => {
        check();
        const existing = await getRun(runId);
        if (existing) { const r = await owned(runId, p.userId); if (r.session_id !== sessionId) throw new Error('Request ID already used'); return { sessionId, runId }; }
        const defaults = await readProjectSettings(cwd);
        const rows = await query<any[]>('SELECT user_id, kind, agent_config, project_path FROM chat_sessions WHERE id = ?', [sessionId]);
        const session = rows[0];
        if (session && (session.user_id !== p.userId || session.kind !== 'task' || decode(session.agent_config).pluginOwner !== owner || session.project_path !== cwd)) throw new Error('Session is not owned by this plugin');
        if (p.parentSessionId) {
          const parents = await query<any[]>('SELECT user_id FROM chat_sessions WHERE id = ?', [p.parentSessionId]);
          if (parents[0]?.user_id !== p.userId) throw new Error('Parent session not found');
        }
        const modelId = p.modelId || defaults?.model || deps().profile.defaultModelId || '';
        if (!modelId && !p.engineId) throw new Error('Select a model');
        const approvalMode = session ? await storedApprovalMode(sessionId) : defaults?.approvalMode;
        const config = { ...(session ? decode(session.agent_config) : {}), pluginOwner: owner, execMode: 'host', cwd, preset: null,
          pluginReadOnly: !!p.readOnly || !!(session && decode(session.agent_config).pluginReadOnly), pluginToolNames: p.toolNames || [],
          ...(p.resumeSessionId ? { externalSession: { id:p.resumeSessionId,engineId:p.engineId,cwd } } : {}),
          agentSlug: p.agentSlug || null, engineId: p.engineId || null, engineModelId: p.engineModelId || null,
          planMode: !!p.planMode, thinkingLevel: p.thinkingLevel || defaults?.thinkingLevel,
          approvalMode: approvalMode || 'auto-edit' };
        check();
        if (!session) await query(
          `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, parent_session_id, project_path, project_name, projectless, agent_config) VALUES (?, ?, ?, ?, ?, 'task', ?, ?, ?, ?, ?)`,
          [sessionId, p.userId, deps().profile.appId, (p.title || p.prompt).slice(0, 200), modelId || null, p.parentSessionId || null, cwd, path.basename(cwd), false, JSON.stringify(config)],
        );
        else await query('UPDATE chat_sessions SET agent_config = ?, model_id = ? WHERE id = ? AND user_id = ?', [JSON.stringify(config), modelId || null, sessionId, p.userId]);
        await createRun({ id: runId, sessionId, userId: p.userId, appId: deps().profile.appId,
          modelId, assistantMessageId: randomUUID(), input: { pluginOwner: owner, origin: 'client', approvalTray: true,
            message: p.prompt, userMessageId: randomUUID(), attachments: [], agentConfig: config } });
        const { enqueueRun } = await import('../services/agentLoop.js');
        // Persisted runs survive a UI plugin toggle. Existing approvals remain native.
        enqueueRun(sessionId, runId);
        return { sessionId, runId };
      });
      locks.set(key, work);
      try { return await work; } finally { if (locks.get(key) === work) locks.delete(key); }
    },
    async followupParent(childSessionId: string, userId: string, requestId: string, message: string) {
      const child=await ownedSession(childSessionId,userId);
      if(!child.parent_session_id)return {delivered:false};
      if(!uuid.test(requestId)||!message.trim()||message.length>20000)throw new Error('Invalid follow-up');
      const parents=await query<any[]>('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?',[child.parent_session_id,userId]);
      const parent=parents[0];if(!parent)return {delivered:false};
      const config=decode(parent.agent_config),agent=config.agentSlug?await getAgent(config.agentSlug):null;
      const names=agent?.toolsList||config.pluginToolNames;
      const strict=agent?.toolsStrict||(config.pluginOwner===owner&&config.pluginReadOnly);
      if(!strict||!Array.isArray(names)||!names.length||names.some((n:string)=>n!=='ask_user'&&!ownedTools().includes(n)))return {delivered:false};
      const existing=await getRun(requestId);
      if(existing){if(existing.user_id!==userId||existing.session_id!==parent.id)throw new Error('Follow-up ID collision');return {delivered:true};}
      check();await createRun({id:requestId,sessionId:parent.id,userId,appId:deps().profile.appId,modelId:parent.model_id||'',assistantMessageId:randomUUID(),input:{origin:'client',approvalTray:true,pluginNotification:owner,message,userMessageId:randomUUID(),attachments:[],agentConfig:config}});
      const {enqueueRun}=await import('../services/agentLoop.js');enqueueRun(parent.id,requestId);return {delivered:true};
    },
    async sessionRuns(sessionId: string, userId: string) {
      await ownedSession(sessionId, userId);
      return await query<Array<{runId:string; status:string; createdAt:string}>>(
        `SELECT id AS "runId", status, created_at AS "createdAt" FROM agent_runs WHERE session_id = ? AND user_id = ? ORDER BY created_at ASC${getDbType() === 'sqlite' ? ', rowid ASC' : ''}`,
        [sessionId, userId]);
    },
    async usage(sessionId: string, userId: string) {
      await ownedSession(sessionId, userId);
      const rows = await query<any[]>('SELECT status, tokens_total, input FROM agent_runs WHERE session_id = ? AND user_id = ?', [sessionId,userId]);
      const unreportedRuns=rows.filter(r=>decode(r.input).agentConfig?.engineId&&!Number(r.tokens_total)).length;
      return { runs:rows.length,tokens:unreportedRuns===rows.length?null:rows.reduce((sum,r)=>sum+(Number(r.tokens_total)||0),0),completed:rows.filter(r=>r.status==='done').length,unreportedRuns };
    },
    async status(runId: string, userId: string) {
      const run = await owned(runId, userId);
      return { runId, sessionId: run.session_id, status: run.status, error: run.error,
        externalSessionId: decode(run.result).externalSessionId,
        tokens: run.tokens_total, summary: String(decode(run.result).content || '').slice(-16000), waiting: listPrompts().filter(p => p.runId === runId).map(p => p.kind) };
    },
    async events(runId: string, userId: string, cursor = 0) {
      await owned(runId, userId);
      return (await listEventsFrom(runId, Math.max(0, cursor))).slice(0, 200);
    },
    async subscribe(runId: string, userId: string, cb: () => void): Promise<() => void> {
      await owned(runId, userId);
      const off = subscribe(runId, () => { if (alive()) cb(); });
      if (!alive()) { off(); throw new Error('Plugin is disabled'); }
      own(off);
      cb(); // Re-read after subscription so a terminal event racing the ownership lookup is not lost.
      return off;
    },
    async stop(runId: string, userId: string) {
      await owned(runId, userId);
      const { abortRun } = await import('../services/agentLoop.js'); abortRun(runId);
    },
    /** Reserve one complete act_ui call from a host realtime parameter stream.
     * The engine executes it through the ordinary approval and ToolContext
     * path. Older engines simply omit this method and the plugin keeps its
     * existing host-side realtime fallback path. */
    async reserveActUi(runId: string, userId: string, callId: string, args: Record<string, unknown>): Promise<RealtimeActUiReservationResult> {
      await owned(runId, userId);
      if (typeof callId !== 'string' || !callId || callId.length > 256 || !args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error('Invalid realtime act_ui reservation');
      }
      const { reserveRealtimeActUi } = await import('../services/agentLoop.js');
      return reserveRealtimeActUi(runId, userId, callId, args);
    },
  };
}

export const pluginEngines = { list: () => (deps().engines?.list() || []).map(e => ({ ...e,
  available: e.available && !isHostSandboxRestricted(), ...(isHostSandboxRestricted() ? { reason: 'Local sandbox is enabled' } : {}),
})),
  /** 让常驻进程把一场 Forsion 对话的引擎会话接上(工作台打开它之前,见 engines/residentHold.ts)。userId = 这场对话的主人
   *  (插件路由里是 req.user.userId)。 */
  hold: (engineId: string, sessionId: string, userId: string) => holdEngineConversation(engineId, sessionId, userId),
};
