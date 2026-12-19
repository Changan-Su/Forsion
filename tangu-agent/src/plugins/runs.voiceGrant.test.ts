/**
 * Live control in a voice call: runs.start({ voiceGrant }) creates the run in the call's own session on a grant only
 * the engine mints (voiceLiveControl.ts), never changes that session, and is refused without a valid grant.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const m = vi.hoisted(() => ({ alive: true, db: null as any, runs: new Map<string, any>(), enqueue: vi.fn(), abort: vi.fn(), owner: 'u1' as string | null }));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { capabilities: { hostExec: true }, appId: 'app', defaultModelId: 'test/model' },
    state: { getSessionOwner: async () => m.owner },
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
  createRun: async (r: any) => { m.runs.set(r.id, { id: r.id, session_id: r.sessionId, user_id: r.userId, model_id: r.modelId, input: JSON.stringify(r.input), status: 'queued' }); },
  getRun: async (id: string) => m.runs.get(id) ?? null,
  listEventsFrom: async () => [],
}));
vi.mock('../services/eventBus.js', () => ({ publish: async () => 1, subscribe: () => () => {} }));
vi.mock('../services/agentLoop.js', () => ({ enqueueRun: m.enqueue, abortRun: m.abort }));
vi.mock('../services/projectContext.js', () => ({ readProjectSettings: async () => null }));

import { createPluginRuns } from './runs.js';
import { clearRunPreauth, runPreauth } from '../services/pluginRunPreauth.js';
import { liveControlAvailability, mintLiveGrant, provideLiveControl, resetLiveControlForTest, revokeLiveGrants, startLiveControl, stopLiveControl } from '../services/voiceLiveControl.js';

const home = mkdtempSync(path.join(os.tmpdir(), 'runs-voice-home-'));
const cwd = mkdtempSync(path.join(os.tmpdir(), 'plugin-voice-cwd-'));
const savedHome = process.env.TANGU_HOME;
process.env.TANGU_HOME = home;
afterAll(() => { process.env.TANGU_HOME = savedHome; rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); });

const CALL = '33333333-3333-4333-8333-333333333333';
const R1 = '44444444-4444-4444-8444-444444444441';
const R2 = '44444444-4444-4444-8444-444444444442';
const SESSION_CONFIG = JSON.stringify({ thinkingLevel: 'high', approvalMode: 'auto-edit', agentSlug: 'helper' });
const sdk = (owner = 'cu') => createPluginRuns(owner, () => m.alive, () => {}, () => ['cu_click']);
const grant = (over: Record<string, unknown> = {}) => mintLiveGrant({
  owner: 'cu', userId: 'u1', sessionId: CALL, callId: 'call-1', appId: 'tangu', modelId: 'session/model', message: 'open music',
  userMessageId: 'voice-row-1', ephemeralHint: 'This request came from a voice call.', agentConfig: { thinkingLevel: 'low' }, ...over,
} as any);
const inputOf = (runId: string) => JSON.parse(m.runs.get(runId).input);
const sessionRow = () => m.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(CALL);

beforeEach(() => {
  m.alive = true; m.owner = 'u1'; m.runs.clear(); m.enqueue.mockReset();
  m.db = new Database(':memory:');
  m.db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, user_id TEXT, app_id TEXT, title TEXT, model_id TEXT, kind TEXT,
    parent_session_id TEXT, project_path TEXT, project_name TEXT, projectless INTEGER, agent_config TEXT)`);
  m.db.prepare(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, 'u1', 'tangu', 'Call', 'session/model', 'chat', ?)`).run(CALL, SESSION_CONFIG);
});
afterEach(() => { m.db.close(); clearRunPreauth(R1); clearRunPreauth(R2); resetLiveControlForTest(); });

const start = (over: Record<string, unknown> = {}) =>
  sdk().start({ userId: 'u1', prompt: 'Freefall instructions', cwd, requestId: R1, toolNames: ['cu_click'], ...over } as any);

describe('runs.start with a voice call grant', () => {
  it('runs in the call session with the call message; the session row is untouched', async () => {
    const before = sessionRow();
    const r = await start({ voiceGrant: grant(), modelId: 'voice/model', preauthorizeOwnTools: true });
    expect(r).toEqual({ sessionId: CALL, runId: R1 });
    expect(m.runs.get(R1)).toMatchObject({ session_id: CALL, user_id: 'u1', model_id: 'voice/model' });
    const input = inputOf(R1);
    expect(input).toMatchObject({ pluginOwner: 'cu', origin: 'client', approvalTray: true, liveControl: true, message: 'open music',
      userMessageId: 'voice-row-1', pluginPreauth: true, agentConfig: { thinkingLevel: 'low', pluginToolNames: ['cu_click'] } });
    expect(input.ephemeralHint).toContain('This request came from a voice call.');
    expect(input.ephemeralHint).toContain('Instructions for this task from the cu plugin:\nFreefall instructions');
    expect(sessionRow()).toEqual(before);
    expect(runPreauth(R1)).toMatchObject({ owner: 'cu', userId: 'u1', sessionId: CALL });
    expect(m.enqueue).toHaveBeenCalledWith(CALL, R1);
    // the plugin can follow its own run (status / stop go through `owned`)
    await expect(sdk().status(R1, 'u1')).resolves.toMatchObject({ sessionId: CALL });
  });

  it("without a model of its own, the call's chat model is used; without the request nothing is pre-authorized", async () => {
    await start({ voiceGrant: grant() });
    expect(m.runs.get(R1).model_id).toBe('session/model');
    expect(inputOf(R1).pluginPreauth).toBeUndefined();
    expect(runPreauth(R1)).toBeUndefined();
  });

  it('a grant starts one run only; a failure before the run exists can retry with it', async () => {
    const g = grant();
    m.owner = 'someone-else';
    await expect(start({ voiceGrant: g })).rejects.toThrow(/Session not found/);
    m.owner = 'u1';
    await start({ voiceGrant: g });
    await expect(start({ voiceGrant: g, requestId: R2 })).rejects.toThrow(/invalid or expired/);
    // a used request id is never handed back for another grant
    await expect(start({ voiceGrant: grant() })).rejects.toThrow(/already used/);
  });

  it('two concurrent starts with one grant create one run; a revoked grant (hang-up) creates none', async () => {
    const g = grant();
    const both = await Promise.allSettled([start({ voiceGrant: g }), start({ voiceGrant: g, requestId: R2 })]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(m.runs.size).toBe(1);
    m.runs.clear();
    const h = grant({ callId: 'call-2' });
    revokeLiveGrants('call-2');
    await expect(start({ voiceGrant: h })).rejects.toThrow(/invalid or expired/);
    expect(m.runs.size).toBe(0);
  });

  it('refuses forged, foreign, expired and mismatched grants, and options a call task cannot have', async () => {
    await expect(start({ voiceGrant: 'not-a-grant' })).rejects.toThrow(/invalid or expired/);
    await expect(sdk('other').start({ userId: 'u1', prompt: 'x', cwd, requestId: R1, voiceGrant: grant() } as any)).rejects.toThrow(/invalid or expired/);
    await expect(start({ voiceGrant: grant(), userId: 'u2' })).rejects.toThrow(/invalid or expired/);
    await expect(start({ voiceGrant: mintLiveGrant({ owner: 'cu', userId: 'u1', sessionId: CALL, appId: 'a', modelId: 'm', message: 'x', agentConfig: {} }, Date.now() - 120_000) })).rejects.toThrow(/invalid or expired/);
    await expect(start({ voiceGrant: grant(), sessionId: '55555555-5555-4555-8555-555555555555' })).rejects.toThrow(/another session/);
    for (const bad of [{ agentSlug: 'x' }, { engineId: 'claude' }, { planMode: true }, { readOnly: true }, { parentSessionId: CALL }])
      await expect(start({ voiceGrant: grant(), ...bad })).rejects.toThrow(/Not available for a call task/);
    await expect(start({ voiceGrant: grant(), toolNames: ['run_bash'] })).rejects.toThrow(/Only this plugin/);
    expect(m.runs.size).toBe(0);
  });

  it('disabling the plugin stops its call runs, pre-authorized or not; they are never resumed after a restart', async () => {
    const offs: Array<() => void> = [];
    const runs = createPluginRuns('cu', () => m.alive, (off) => offs.push(off), () => ['cu_click']);
    await runs.start({ userId: 'u1', prompt: 'x', cwd, requestId: R1, voiceGrant: grant() } as any);
    expect(inputOf(R1).hostRecovery).toBe(false);
    m.abort.mockClear();
    offs.forEach((f) => f());
    await new Promise((r) => setTimeout(r, 20));
    expect(m.abort).toHaveBeenCalledWith(R1);
  });

  it('a disabled plugin cannot start one', async () => {
    m.alive = false;
    await expect(start({ voiceGrant: grant() })).rejects.toThrow(/disabled/);
  });
});

describe('live control provider registry', () => {
  const any = (x: unknown) => x as any;
  const provider = (over: Record<string, unknown> = {}) => ({
    availability: async () => 'ready' as const, start: async () => ({ runId: R1 }), stop: async () => true, callEnded: () => {}, ...over,
  });

  it('one provider; unknown, failing, hung or missing availability reads as unavailable', async () => {
    const a = async () => (await liveControlAvailability('u1')).availability;
    expect(await a()).toBe('unavailable');
    const off = provideLiveControl('cu', any(provider()), () => true);
    expect(() => provideLiveControl('other', any(provider()), () => true)).toThrow(/already provided/);
    expect(await liveControlAvailability('u1')).toEqual({ availability: 'ready', owner: 'cu' });
    off();
    provideLiveControl('cu', any(provider({ availability: async () => 'yes' })), () => true);
    expect(await a()).toBe('unavailable');
    provideLiveControl('cu', any(provider({ availability: async () => { throw new Error('x'); } })), () => true);
    expect(await a()).toBe('unavailable');
    provideLiveControl('cu', any(provider({ availability: () => new Promise(() => {}) })), () => true);
    const t0 = Date.now();
    expect(await a()).toBe('unavailable');
    expect(Date.now() - t0).toBeLessThan(3000);
    let alive = true;
    provideLiveControl('cu', any(provider()), () => alive);
    alive = false;
    expect(await a()).toBe('unavailable');
  });

  it('a run id the provider did not create with the grant is refused; another provider is never asked', async () => {
    provideLiveControl('cu', any(provider({ start: async () => ({ runId: 'some-other-run' }) })), () => true);
    const t = { userId: 'u1', callId: 'call-1', sessionId: CALL, task: 'x', grant: { appId: 'tangu', modelId: 'm', message: 'x', agentConfig: {} } };
    const sink = { progress: () => {}, hangUp: () => {} };
    await expect(startLiveControl({ ...t, owner: 'cu' }, sink)).rejects.toThrow(/with its grant/);
    await expect(startLiveControl({ ...t, owner: 'other' }, sink)).rejects.toThrow(/not available/);
    let stopped = 0;
    resetLiveControlForTest();
    provideLiveControl('cu', any(provider({ stop: async () => { stopped++; return true; } })), () => true);
    expect(await stopLiveControl('other', 'u1', 'call-1')).toBe(true);
    expect(stopped).toBe(0);
    expect(await stopLiveControl('cu', 'u1', 'call-1')).toBe(true);
    expect(stopped).toBe(1);
  });

  it('the grant handed to the provider is single-purpose and dropped after start', async () => {
    let seen = '';
    provideLiveControl('cu', provider({ start: async (t: any) => { seen = t.grant; return await start({ voiceGrant: t.grant }); } }) as any, () => true);
    const r = await startLiveControl({ userId: 'u1', callId: 'call-1', owner: 'cu', sessionId: CALL, task: 'open music',
      grant: { appId: 'tangu', modelId: 'session/model', message: 'open music', agentConfig: {} } }, { progress: () => {}, hangUp: () => {} });
    expect(r).toEqual({ runId: R1 });
    await expect(start({ voiceGrant: seen, requestId: R2 })).rejects.toThrow(/invalid or expired/);
  });
});
