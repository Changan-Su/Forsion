/**
 * runs.start pre-authorization request (run input only, never agent_config; reused sessions do not inherit it)
 * and the owner plugin's approval list / answer API.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const m = vi.hoisted(() => ({
  alive: true, remote: false, db: null as any, runs: new Map<string, any>(),
  publish: vi.fn(async (..._a: any[]) => 1), enqueue: vi.fn(), abort: vi.fn(),
}));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { capabilities: { hostExec: true }, appId: 'app', defaultModelId: 'test/model' },
    state: { getAgentConfig: async (id: string) => m.db.prepare('SELECT agent_config FROM chat_sessions WHERE id = ?').get(id)?.agent_config ?? null },
    host: {
      query: async (sql: string, params: unknown[]) => {
        const st = m.db.prepare(sql);
        const args = params.map((v) => (typeof v === 'boolean' ? Number(v) : v));
        return st.reader ? st.all(...args) : (st.run(...args), []);
      },
      getDbType: () => 'sqlite',
    },
  }),
}));
vi.mock('../services/runStore.js', () => ({
  createRun: async (r: any) => { m.runs.set(r.id, { id: r.id, session_id: r.sessionId, user_id: r.userId, input: JSON.stringify(r.input), status: 'queued' }); },
  getRun: async (id: string) => m.runs.get(id) ?? null,
  listEventsFrom: async () => [],
}));
vi.mock('../services/eventBus.js', () => ({ publish: m.publish, subscribe: () => () => {} }));
vi.mock('../services/agentLoop.js', () => ({ enqueueRun: m.enqueue, abortRun: m.abort }));
vi.mock('../services/projectContext.js', () => ({ readProjectSettings: async () => null }));
vi.mock('../services/remoteOrigin.js', async (original) => ({
  ...await original<typeof import('../services/remoteOrigin.js')>(), effectiveRemote: () => (m.remote ? { via: 'tunnel' } : undefined),
}));

import { createPluginRuns } from './runs.js';
import { requestApproval, resolveApproval, setApprovalTray } from '../services/approvals.js';
import { runPreauth, clearRunPreauth, recordPreauthConsent, readPreauthConsent } from '../services/pluginRunPreauth.js';
import type { ToolCall } from '../core/types.js';

const home = mkdtempSync(path.join(os.tmpdir(), 'runs-preauth-home-'));
const cwd = mkdtempSync(path.join(os.tmpdir(), 'plugin-task-project-'));
const savedHome = process.env.TANGU_HOME;
process.env.TANGU_HOME = home;
afterAll(() => { process.env.TANGU_HOME = savedHome; rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); });

const OWNED = ['demo_click'];
const sdk = (owner = 'demo') => createPluginRuns(owner, () => m.alive, () => {}, () => OWNED);
const S1 = '11111111-1111-4111-8111-111111111111';
const R1 = '22222222-2222-4222-8222-222222222221';
const R2 = '22222222-2222-4222-8222-222222222222';
const call = (name: string, id = 'c1'): ToolCall => ({ id, type: 'function', function: { name, arguments: '{}' } }) as ToolCall;
const cards = (runId: string): any[] => m.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_request').map((c: any[]) => c[2]);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const inputOf = (runId: string) => JSON.parse(m.runs.get(runId).input);
const configOf = (sessionId: string) => JSON.parse(m.db.prepare('SELECT agent_config FROM chat_sessions WHERE id = ?').get(sessionId).agent_config);

beforeEach(() => {
  Object.assign(m, { alive: true, remote: false });
  m.runs.clear(); m.publish.mockClear(); m.enqueue.mockReset(); m.abort.mockClear();
  m.db = new Database(':memory:');
  m.db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, user_id TEXT, app_id TEXT, title TEXT, model_id TEXT, kind TEXT,
    parent_session_id TEXT, project_path TEXT, project_name TEXT, projectless INTEGER, agent_config TEXT)`);
});
afterEach(() => { m.db.close(); clearRunPreauth(R1); clearRunPreauth(R2); setApprovalTray(R1, false); setApprovalTray(R2, false); });

const start = (over: Record<string, unknown> = {}) =>
  sdk().start({ userId: 'u1', prompt: 'do it', cwd, sessionId: S1, requestId: R1, ...over } as any);

describe('runs.start pre-authorization request', () => {
  it('without the request: run input keeps exactly the old keys and nothing is registered', async () => {
    await start();
    expect(Object.keys(inputOf(R1)).sort()).toEqual(['agentConfig', 'approvalTray', 'attachments', 'message', 'origin', 'pluginOwner', 'userMessageId']);
    expect(runPreauth(R1)).toBeUndefined();
  });

  it('with the request: marked in run input, registered by run id, never written to agent_config', async () => {
    await start({ preauthorizeOwnTools: true });
    expect(inputOf(R1).pluginPreauth).toBe(true);
    expect(JSON.stringify(inputOf(R1).agentConfig)).not.toMatch(/preauth/i);
    expect(JSON.stringify(configOf(S1))).not.toMatch(/preauth/i);
    expect(runPreauth(R1)).toMatchObject({ owner: 'demo', userId: 'u1', sessionId: S1 });
  });

  it("'all' asks for the all level: same run input, registered with level all", async () => {
    await start({ preauthorizeOwnTools: 'all' });
    expect(inputOf(R1).pluginPreauth).toBe(true);
    expect(JSON.stringify(configOf(S1))).not.toMatch(/preauth/i);
    expect(runPreauth(R1)).toMatchObject({ owner: 'demo', userId: 'u1', sessionId: S1, level: 'all' });
  });

  it('true registers the standard level', async () => {
    await start({ preauthorizeOwnTools: true });
    expect(runPreauth(R1)?.level).toBeUndefined();
  });

  it('a run that cannot be queued leaves no registration behind', async () => {
    m.enqueue.mockImplementationOnce(() => { throw new Error('queue unavailable'); });
    await expect(start({ preauthorizeOwnTools: true })).rejects.toThrow(/queue unavailable/);
    expect(runPreauth(R1)).toBeUndefined();
  });

  it('disabling the plugin stops its pre-authorized runs and drops their registrations', async () => {
    const offs: Array<() => void> = [];
    const runs = createPluginRuns('demo', () => m.alive, (off) => offs.push(off), () => OWNED);
    await runs.start({ userId: 'u1', prompt: 'do it', cwd, sessionId: S1, requestId: R1, preauthorizeOwnTools: true });
    await runs.start({ userId: 'u1', prompt: 'again', cwd, sessionId: S1, requestId: R2 }); // no request: not stopped by this
    expect(runPreauth(R1)).toBeTruthy();
    m.alive = false;
    for (const off of offs) off(); // bootstrap runs runtime disposers when it stops the plugin
    expect(runPreauth(R1)).toBeUndefined();
    await tick(); await tick();
    expect(m.abort.mock.calls).toEqual([[R1]]);
  });

  it('a reused task session: the second run without the request is not pre-authorized', async () => {
    await start({ preauthorizeOwnTools: true });
    clearRunPreauth(R1); // first run settled
    await start({ requestId: R2 });
    expect(inputOf(R2).pluginPreauth).toBeUndefined();
    expect(runPreauth(R2)).toBeUndefined();
  });

  it.each<[string, Record<string, unknown>]>([
    ['read-only runs', { preauthorizeOwnTools: true, readOnly: true }],
    ['non-boolean values', { preauthorizeOwnTools: 'yes' }],
  ])('ignored for %s', async (_label, over) => {
    await start(over);
    expect(inputOf(R1).pluginPreauth).toBeUndefined();
    expect(runPreauth(R1)).toBeUndefined();
  });

  it('replaying the same request id does not register again', async () => {
    await start();
    await start({ preauthorizeOwnTools: true });
    expect(runPreauth(R1)).toBeUndefined();
  });
});

describe('consent query and revoke', () => {
  it('revoking closes an open consent card in this plugin\'s run as declined', async () => {
    await start({ preauthorizeOwnTools: true });
    setApprovalTray(R1, true);
    const p = requestApproval(R1, call('demo_click'), 'consent', undefined, { kind: 'consent', detail: 'demo' }, undefined, undefined,
      { localOnly: true, consent: true, runOwner: 'demo' });
    await tick();
    expect(await sdk().revokePreauthConsent('u1')).toEqual({ persisted: true });
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    expect(m.publish.mock.calls.find((c: any[]) => c[0] === R1 && c[1] === 'approval_result')![2]).toMatchObject({ action: 'reject', by: { via: 'plugin', callerName: 'demo' } });
  });

  it('reports granted / none and revoking is always allowed', async () => {
    expect(await sdk().preauthConsent('u1')).toBe('none');
    recordPreauthConsent('u1', 'demo');
    expect(await sdk().preauthConsent('u1')).toBe('granted');
    expect(await sdk('other').preauthConsent('u1')).toBe('none');
    m.alive = false;
    await sdk().revokePreauthConsent('u1');
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
  });

  it("reports granted-all; revoking with level 'all' keeps the standard consent", async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    expect(await sdk().preauthConsent('u1')).toBe('granted-all');
    expect(await sdk().revokePreauthConsent('u1', { level: 'all' })).toEqual({ persisted: true });
    expect(await sdk().preauthConsent('u1')).toBe('granted');
    await sdk().revokePreauthConsent('u1');
    expect(await sdk().preauthConsent('u1')).toBe('none');
  });
});

describe('owner plugin answers approvals in its own run', () => {
  /** A card as the gate raises it: runOwner from run input (main loop), toolOwner from the bound implementation. */
  const pendingIn = async (runId: string, name: string, opts: { protectedPath?: boolean; runOwner?: string | null } = {}) => {
    setApprovalTray(runId, true); // plugin task runs are tray runs (agentLoop registers it from input.approvalTray)
    const runOwner = opts.runOwner === null ? undefined : opts.runOwner ?? 'demo';
    const p = requestApproval(runId, call(name, `${name}-${cards(runId).length}`), `preview ${name}`, undefined,
      opts.protectedPath ? { kind: 'protected' } : { kind: 'mode', mode: 'auto-edit' }, undefined, undefined,
      { ...(runOwner ? { runOwner } : {}), ...(name.startsWith('demo_') ? { toolOwner: 'demo' } : {}) });
    await tick();
    return { card: cards(runId).at(-1), p };
  };

  it('lists pending items with what the plugin may do; status keeps waiting and adds a count', async () => {
    await start();
    const own = await pendingIn(R1, 'demo_click');
    const bash = await pendingIn(R1, 'run_bash');
    const list = await sdk().approvals(R1, 'u1');
    expect(list).toEqual([
      { approvalId: own.card.approvalId, tool: 'demo_click', preview: 'preview demo_click', reason: { kind: 'mode', mode: 'auto-edit' }, canApprove: true, canReject: true },
      { approvalId: bash.card.approvalId, tool: 'run_bash', preview: 'preview run_bash', reason: { kind: 'mode', mode: 'auto-edit' }, canApprove: false, canReject: false },
    ]);
    const status = await sdk().status(R1, 'u1');
    expect(Array.isArray(status.waiting)).toBe(true);
    expect(status.approvals).toBe(2);
    await sdk().answerApproval(R1, 'u1', own.card.approvalId, 'reject');
    await expect(own.p).resolves.toMatchObject({ action: 'reject' });
    await expect(sdk().answerApproval(R1, 'u1', bash.card.approvalId, 'reject')).rejects.toThrow(/cannot be answered/);
    await expect(sdk().answerApproval(R1, 'u1', bash.card.approvalId, 'approve', { source: 'native-gesture' })).rejects.toThrow(/cannot be approved/);
    resolveApproval(bash.card.approvalId, { action: 'reject' }, R1);
    await bash.p;
  });

  it('approve needs a native-gesture source and is recorded as a plugin answer', async () => {
    await start();
    const own = await pendingIn(R1, 'demo_click');
    await expect(sdk().answerApproval(R1, 'u1', own.card.approvalId, 'approve')).rejects.toThrow(/native user gesture/);
    await expect(sdk().answerApproval(R1, 'u1', own.card.approvalId, 'approve_always' as any, { source: 'native-gesture' })).rejects.toThrow(/approve or reject/);
    expect(await sdk().answerApproval(R1, 'u1', own.card.approvalId, 'approve', { source: 'native-gesture' })).toBe(true);
    await expect(own.p).resolves.toEqual({ action: 'approve' });
    const result = m.publish.mock.calls.find((c: any[]) => c[0] === R1 && c[1] === 'approval_result')![2];
    expect(result).toEqual({ approvalId: own.card.approvalId, action: 'approve', by: { via: 'plugin', callerName: 'demo' } });
    expect(await sdk().answerApproval(R1, 'u1', own.card.approvalId, 'reject')).toBe(false); // no longer pending
  });

  it('protected (local-only) items on its own tool: reject only', async () => {
    await start();
    const own = await pendingIn(R1, 'demo_click', { protectedPath: true });
    expect((await sdk().approvals(R1, 'u1'))[0]).toMatchObject({ canApprove: false, canReject: true });
    await expect(sdk().answerApproval(R1, 'u1', own.card.approvalId, 'approve', { source: 'native-gesture' })).rejects.toThrow(/cannot be approved/);
    expect(await sdk().answerApproval(R1, 'u1', own.card.approvalId, 'reject')).toBe(true);
    await own.p;
  });

  it('ownership: other users, other plugins, disabled plugins, remote runs, runs it did not start', async () => {
    await start();
    const own = await pendingIn(R1, 'demo_click');
    const id = own.card.approvalId;
    await expect(sdk().answerApproval(R1, 'u2', id, 'reject')).rejects.toThrow(/not owned/);
    await expect(sdk('other').answerApproval(R1, 'u1', id, 'reject')).rejects.toThrow(/not owned/);
    await expect(sdk('other').approvals(R1, 'u1')).rejects.toThrow(/not owned/);
    m.alive = false;
    await expect(sdk().answerApproval(R1, 'u1', id, 'reject')).rejects.toThrow(/disabled/);
    m.alive = true;
    m.remote = true;
    await expect(sdk().answerApproval(R1, 'u1', id, 'approve', { source: 'native-gesture' })).rejects.toThrow(/Remote|local/);
    m.remote = false;
    // A client follow-up run in the plugin's task session: listed (owned via the session) but not answerable.
    m.runs.set(R2, { id: R2, session_id: S1, user_id: 'u1', input: JSON.stringify({ origin: 'client' }), status: 'running' });
    const follow = await pendingIn(R2, 'demo_click', { runOwner: null });
    expect((await sdk().approvals(R2, 'u1'))[0]).toMatchObject({ canApprove: false, canReject: false });
    await expect(sdk().answerApproval(R2, 'u1', follow.card.approvalId, 'reject')).rejects.toThrow(/not started by this plugin/);
    resolveApproval(follow.card.approvalId, { action: 'reject' }, R2);
    await follow.p;
    await sdk().answerApproval(R1, 'u1', id, 'reject');
    await own.p;
  });
});
