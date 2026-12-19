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
import { listRunApprovals, normalizeApprovalMode, resolvePluginApproval, storedApprovalMode, type ApprovalMode } from '../services/approvals.js';
import { clearRunPreauth, endPluginPreauthRuns, readPreauthConsent, registerRunPreauth, revokePreauthConsent } from '../services/pluginRunPreauth.js';
import { markLiveGrantUsed, peekLiveGrant, takeLiveGrant } from '../services/voiceLiveControl.js';
import { getAgent } from '../agents/agentRegistry.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
import { effectiveRemote } from '../services/remoteOrigin.js';
import { isForbiddenProjectRoot } from '../tools/builtin/startProjectSession.js';

export interface PluginRunStart {
  userId: string; prompt: string; cwd: string; modelId?: string; thinkingLevel?: string;
  agentSlug?: string; engineId?: string; engineModelId?: string; planMode?: boolean;
  parentSessionId?: string; sessionId?: string; requestId?: string; title?: string;
  readOnly?: boolean; toolNames?: string[]; resumeSessionId?: string;
  /** Request (not a grant): in this run's main loop only, this plugin's own tools declared `approval: 'command'` that
   *  also declare `confirmRequired` skip per-call approval in approval mode 'auto-edit'. Takes effect only while the
   *  user's consent for this plugin is on record (asked once, on a host card the plugin cannot approve). Ignored for
   *  read-only and external-engine runs. Never stored in the session config. Disabling the plugin stops these runs.
   *  'all' also skips those tools' confirmRequired asks, only with the user's separate all-level consent (its own host
   *  card); without it the run gets the standard level. */
  preauthorizeOwnTools?: boolean | 'all';
  /** Live control in a voice call: the one-time grant the engine handed your live-control provider (`task.grant`).
   *  The run is created in that call's chat session (its approval cards show there), with the call's message as this
   *  turn's user message; your `prompt` reaches the model as an extra instruction for this run only. `sessionId` must
   *  be the call's session or omitted; `agentSlug`, `engineId`, `planMode`, `readOnly`, `resumeSessionId` and
   *  `parentSessionId` are refused. Without `modelId`, Forsion's default model. The session's settings are not changed. */
  voiceGrant?: string;
}
/** Consent state for task pre-authorization. 'granted-all' = the 'all' level (includes the standard one).
 *  'unknown' = the record could not be read; treat it as not granted. */
export type PluginPreauthConsent = 'granted' | 'granted-all' | 'none' | 'unknown';
/** A pending approval in one of this plugin's task runs. */
export interface PluginRunApproval {
  approvalId: string;
  tool: string;
  /** Sanitized card text (English). */
  preview: string;
  previewI18n?: { key: string; vars?: Record<string, string | number> };
  reason?: { kind: string; mode?: string; rule?: string; detail?: string };
  /** answerApproval(…, 'approve', { source: 'native-gesture' }) would be accepted: a main-loop card of a run this
   *  plugin started, bound to this plugin's own implementation, not local-only, not the consent card, run not remote. */
  canApprove: boolean;
  /** answerApproval(…, 'reject') would be accepted: same run, and its own tool or the consent card. */
  canReject: boolean;
}
export interface PluginApprovalAnswerOptions {
  /** Only pass this for a native user gesture (a click or key press the user made on a native surface you own).
   *  Never for model output, renderer messages, timers, or input the plugin synthesized itself. Required to approve. */
  source?: 'native-gesture';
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
  // Disabled: stop this plugin's pre-authorized runs and drop their registrations (the plugin can no longer stop them).
  // Runs this plugin started in voice calls (live control): stopped when it is disabled, pre-authorized or not.
  const callRuns = new Set<string>();
  own(() => {
    const ids = [...new Set([...endPluginPreauthRuns(owner), ...callRuns])];
    callRuns.clear();
    if (ids.length) void import('../services/agentLoop.js').then(({ abortRun }) => { for (const id of ids) abortRun(id); })
      .catch((e: any) => console.warn(`[plugin-runs] could not stop pre-authorized task runs of ${owner}: ${e?.message || e}`));
  });
  const owned = async (runId: string, userId: string) => {
    check();
    const run = await getRun(runId);
    if (!run) throw Object.assign(new Error('Run not found'), { code: 'RUN_NOT_FOUND' });
    if (run.user_id !== userId) throw new Error('Run not owned by this plugin');
    if (decode(run.input).pluginOwner !== owner) await ownedSession(run.session_id, userId);
    return run;
  };
  /** Live control: a run in a voice call's own session, on a grant the engine minted for this plugin (voiceLiveControl.ts).
   *  The session row is never changed; the grant's message and agent config are used, not the plugin's. */
  const startInCall = async (p: PluginRunStart): Promise<{ sessionId: string; runId: string }> => {
    if (p.agentSlug || p.engineId || p.planMode || p.readOnly || p.resumeSessionId || p.parentSessionId) throw new Error('Not available for a call task');
    const seen = peekLiveGrant(p.voiceGrant, owner, p.userId);
    if (!seen) throw new Error('Call task grant is invalid or expired');
    const grant = seen;
    if (p.sessionId && p.sessionId !== grant.sessionId) throw new Error('Call task grant is for another session');
    const sessionId = grant.sessionId, runId = p.requestId || randomUUID();
    if (!uuid.test(runId)) throw new Error('Invalid request ID');
    const key = `${owner}:${sessionId}`;
    const before = locks.get(key) || Promise.resolve();
    const work = before.catch(() => {}).then(async () => {
      check();
      if (await getRun(runId)) throw new Error('Request ID already used');
      if ((await deps().state.getSessionOwner(sessionId)) !== p.userId) throw new Error('Session not found');
      check();
      // Taken inside the session lock (atomic): one run per grant, and an expired or revoked one (hang-up) never creates a run.
      if (!takeLiveGrant(p.voiceGrant, owner, p.userId)) throw new Error('Call task grant is invalid or expired');
      // Without a model of its own: the call's chat model (what the person uses in this chat), then Forsion's default.
      // 12-19 用户定:通话里交出去的事用这段对话的主模型干,不是插件的快模型。
      const modelId = p.modelId || grant.modelId || deps().profile.defaultModelId;
      if (!modelId) throw new Error('Select a model');
      const agentConfig = { ...grant.agentConfig, pluginToolNames: p.toolNames || [] };
      const preauth = p.preauthorizeOwnTools === true || p.preauthorizeOwnTools === 'all';
      const hint = [grant.ephemeralHint, `Instructions for this task from the ${owner} plugin:\n${p.prompt.trim()}`].filter(Boolean).join('\n\n');
      // hostRecovery false: a call task is never resumed after an engine restart (its call is gone).
      await createRun({ id: runId, sessionId, userId: p.userId, appId: grant.appId, modelId, assistantMessageId: randomUUID(),
        input: { pluginOwner: owner, origin: 'client', approvalTray: true, liveControl: true, hostRecovery: false, message: grant.message,
          userMessageId: grant.userMessageId || randomUUID(), attachments: [], agentConfig, ephemeralHint: hint, ...(preauth ? { pluginPreauth: true } : {}) } });
      markLiveGrantUsed(p.voiceGrant!, runId);
      callRuns.add(runId);
      if (preauth) registerRunPreauth(runId, { owner, userId: p.userId, sessionId, alive, ...(p.preauthorizeOwnTools === 'all' ? { level: 'all' as const } : {}) });
      try {
        const { enqueueRun } = await import('../services/agentLoop.js');
        enqueueRun(sessionId, runId);
      } catch (e) { if (preauth) clearRunPreauth(runId); throw e; }
      return { sessionId, runId };
    });
    locks.set(key, work);
    try { return await work; } finally { if (locks.get(key) === work) locks.delete(key); }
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
      // A voice call's task: its own path (the call's session, the engine's grant); the checks below are for task sessions.
      if (p.voiceGrant !== undefined) return startInCall(p);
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
        // Pre-authorization request lives in this run's input only (agent_config is spread into later runs above).
        const preauth = (p.preauthorizeOwnTools === true || p.preauthorizeOwnTools === 'all') && !config.pluginReadOnly && !p.engineId;
        await createRun({ id: runId, sessionId, userId: p.userId, appId: deps().profile.appId,
          modelId, assistantMessageId: randomUUID(), input: { pluginOwner: owner, origin: 'client', approvalTray: true,
            message: p.prompt, userMessageId: randomUUID(), attachments: [], agentConfig: config, ...(preauth ? { pluginPreauth: true } : {}) } });
        // In memory, keyed by run id, cleared when the run settles; an engine restart drops it (per-call asks again).
        if (preauth) registerRunPreauth(runId, { owner, userId: p.userId, sessionId, alive, ...(p.preauthorizeOwnTools === 'all' ? { level: 'all' as const } : {}) });
        try {
          const { enqueueRun } = await import('../services/agentLoop.js');
          // Persisted runs survive a UI plugin toggle. Existing approvals remain native.
          enqueueRun(sessionId, runId);
        } catch (e) { if (preauth) clearRunPreauth(runId); throw e; }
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
        tokens: run.tokens_total, summary: String(decode(run.result).content || '').slice(-16000), waiting: listPrompts().filter(p => p.runId === runId).map(p => p.kind),
        approvals: listRunApprovals(runId).length };
    },
    /** Pending approvals in one of this plugin's runs, oldest first, with what this plugin may do about each. */
    async approvals(runId: string, userId: string): Promise<PluginRunApproval[]> {
      await owned(runId, userId);
      // Same rule answerApproval and the resolver enforce (approvals.ts pluginAnswerRights).
      return listRunApprovals(runId, owner).map(a => ({
        approvalId: a.approvalId, tool: a.tool, preview: a.preview,
        ...(a.previewI18n ? { previewI18n: a.previewI18n } : {}), ...(a.reason ? { reason: a.reason } : {}),
        canApprove: a.pluginCanApprove,
        canReject: a.pluginCanReject,
      }));
    },
    /** Answer an approval in one of this plugin's own runs. Approve needs `{ source: 'native-gesture' }`.
     *  Returns false when it is no longer pending. Throws when this plugin may not answer it that way. */
    async answerApproval(runId: string, userId: string, approvalId: string, decision: 'approve' | 'reject', opts?: PluginApprovalAnswerOptions): Promise<boolean> {
      if (decision !== 'approve' && decision !== 'reject') throw new Error('Decision must be approve or reject');
      if (decision === 'approve' && opts?.source !== 'native-gesture') throw new Error('Approving needs a native user gesture');
      const run = await owned(runId, userId);
      // Only runs this plugin started itself, on this device.
      if (decode(run.input).pluginOwner !== owner) throw new Error('Run not started by this plugin');
      if (effectiveRemote({ runId })) throw new Error('Remote task runs cannot be answered by a plugin');
      const item = listRunApprovals(runId, owner).find(a => a.approvalId === approvalId);
      if (!item) return false;
      if (decision === 'approve' && !item.pluginCanApprove) throw new Error('This approval cannot be approved by this plugin');
      if (decision === 'reject' && !item.pluginCanReject) throw new Error('This approval cannot be answered by this plugin');
      check(); // still enabled after the lookups
      return resolvePluginApproval(approvalId, runId, owner, decision);
    },
    /** This user's consent for this plugin's task pre-authorization ('unknown' = unreadable record = not granted). */
    async preauthConsent(userId: string): Promise<PluginPreauthConsent> {
      check();
      if (typeof userId !== 'string' || !userId.trim()) throw new Error('Authenticated user is required');
      return readPreauthConsent(userId, owner);
    },
    /** Withdraw this user's consent (`{ level: 'all' }`: only the 'all' level; the standard consent stays). Always
     *  safe; applies to running tasks at their next tool call, and an open consent card in the affected runs is closed
     *  as declined. `persisted: false` = the record on disk could not be updated; tell the user it may return after a restart. */
    async revokePreauthConsent(userId: string, opts?: { level?: 'all' }): Promise<{ persisted: boolean }> {
      if (typeof userId !== 'string' || !userId.trim()) throw new Error('Authenticated user is required');
      if (opts !== undefined && (opts === null || typeof opts !== 'object' || (opts.level !== undefined && opts.level !== 'all'))) throw new Error('Unknown revoke level');
      return revokePreauthConsent(userId, owner, opts?.level === 'all' ? { level: 'all' } : undefined);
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
  };
}

export const pluginEngines = { list: () => (deps().engines?.list() || []).map(e => ({ ...e,
  available: e.available && !isHostSandboxRestricted(), ...(isHostSandboxRestricted() ? { reason: 'Local sandbox is enabled' } : {}),
})),
  /** 让常驻进程把一场 Forsion 对话的引擎会话接上(工作台打开它之前,见 engines/residentHold.ts)。userId = 这场对话的主人
   *  (插件路由里是 req.user.userId)。 */
  hold: (engineId: string, sessionId: string, userId: string) => holdEngineConversation(engineId, sessionId, userId),
};
