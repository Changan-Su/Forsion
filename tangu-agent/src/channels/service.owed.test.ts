/**
 * 引擎重启后通道欠着的回话(owedReplies + ChannelService.settleOwed):真 SQLite,假驱动。
 * 重点钉「绝不发错人」和「只发一次」;整条链(真引擎 kill -9 / 正常重启)见 scripts/channel-resume.repro.mjs。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ChannelDriver } from './types.js';

const state = vi.hoisted(() => ({
  db: null as any,
  listeners: new Map<string, Set<(ev: any) => void>>(),
  events: new Map<string, any[]>(),
  settings: {} as any,
  locked: false,
  aborted: [] as Array<[string, any]>,
  approvals: [] as Array<[string, any]>,
  /** 命中的 SQL 执行前先跑一下(模拟夹在中间的断开 / 读失败)。 */
  before: null as null | ((sql: string) => void),
}));

vi.mock('../core/db.js', () => ({
  getDbType: () => 'sqlite',
  getOlderThanSql: (col: string, min: number) => `${col} < datetime('now', '-${min} minutes')`,
  query: vi.fn(async (sql: string, params: any[] = []) => {
    state.before?.(sql);
    const stmt = state.db.prepare(sql);
    return stmt.reader ? stmt.all(...params) : (stmt.run(...params), []);
  }),
}));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({ profile: { appId: 'tangu', capabilities: { hostExec: true } }, state: {} }) }));
vi.mock('../services/runStore.js', () => ({ createRun: vi.fn(), listEventsFrom: vi.fn(async (id: string) => state.events.get(id) ?? []) }));
vi.mock('../services/agentLoop.js', () => ({ abortRun: vi.fn((id: string, o: any) => { state.aborted.push([id, o]); }), enqueueRun: vi.fn(), sessionHasActiveRun: () => false }));
vi.mock('../services/eventBus.js', () => ({
  subscribe: (id: string, l: (ev: any) => void) => {
    const set = state.listeners.get(id) ?? new Set();
    state.listeners.set(id, set.add(l));
    return () => { set.delete(l); };
  },
}));
vi.mock('../services/approvals.js', async (orig) => ({
  ...(await orig<typeof import('../services/approvals.js')>()),
  resolveApproval: vi.fn((id: string, d: any) => { state.approvals.push([id, d]); return true; }),
}));
vi.mock('../services/remoteLock.js', () => ({ remoteLocked: () => state.locked }));
vi.mock('./config.js', () => ({ channelSettings: () => state.settings, saveChannelSettings: vi.fn(), channelWorkspaceDir: () => '/nonexistent/chat' }));

import { ChannelService } from './service.js';
import { MAX_ATTEMPTS, claimReply, recordOwed } from './owedReplies.js';
import { SELF_OWNER } from '../services/runOwner.js';
import { markProcessExiting } from '../services/runProgress.js';

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const owed = (id = 'r1'): any => state.db.prepare('SELECT * FROM tangu_channel_replies WHERE run_id = ?').get(id);
const exec = (sql: string, ...p: any[]): void => { state.db.prepare(sql).run(...p); };

function addRun(id: string, o: Record<string, any> = {}): void {
  const r = { session_id: 's1', user_id: 'u1', status: 'done', input: {}, result: null, error: null, resumed_by: null, owner: SELF_OWNER, ...o };
  exec('INSERT INTO agent_runs (id, session_id, user_id, status, input, result, error, resumed_by, owner) VALUES (?,?,?,?,?,?,?,?,?)',
    id, r.session_id, r.user_id, r.status, JSON.stringify(r.input), r.result ? JSON.stringify(r.result) : null, r.error, r.resumed_by, r.owner);
}
/** 原 run 被停下、续跑 run 处于 tail 的状态。 */
function addResumed(tail: Record<string, any> = { status: 'done', result: { content: 'ANSWER' } }): void {
  addRun('r1', { status: 'interrupted', error: 'interrupted:crash', resumed_by: 'r2' });
  addRun('r2', { input: { trigger: 'recovery', resumeOf: 'r1' }, ...tail });
}
const owe = (o: Record<string, string> = {}): Promise<void> => recordOwed({ run_id: 'r1', user_id: 'u1', channel: 'chat', account_id: 'acct', peer_id: 'alice', binding_id: 'b1', ...o } as any);
const emit = (id: string, seq: number, type: string, payload: any = {}): void => { for (const l of [...(state.listeners.get(id) ?? [])]) l({ seq, type, payload }); };

function make(send?: (text: string) => { ok: boolean; error?: string }) {
  const sent: string[] = [];
  const online = { accounts: ['acct'] };
  const driver: ChannelDriver = {
    kind: 'chat', start: async () => {}, stop: () => {},
    status: () => online.accounts.map((accountId) => ({ accountId, running: true })),
    send: async (a, p, text) => { sent.push(`${a}/${p}: ${text}`); return send?.(text) ?? { ok: true }; },
  };
  const svc = new ChannelService({ kind: 'chat', driver, inboxDirName: 'x', sessionTitle: 'Chat', unboundHint: 'unbound' });
  return { svc, sent, online, run: async () => { svc.startSettling(); await svc.settleOwed(); await flush(); } };
}

beforeEach(async () => {
  state.db = new Database(':memory:');
  state.db.exec(`
    CREATE TABLE agent_runs (id TEXT PRIMARY KEY, session_id TEXT, user_id TEXT, status TEXT, input TEXT, result TEXT, error TEXT, resumed_by TEXT, owner TEXT, cancel_requested TEXT);
    CREATE TABLE tangu_wechat_accounts (id TEXT PRIMARY KEY, user_id TEXT, wx_user_id TEXT, channel TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE tangu_wechat_bindings (id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT, peer_id TEXT, session_id TEXT, remote_approval_mode TEXT, is_active BOOLEAN DEFAULT TRUE, created_at TEXT, updated_at TEXT);
    CREATE TABLE tangu_channel_replies (run_id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT, peer_id TEXT, binding_id TEXT, state TEXT, attempts INTEGER, created_at TEXT);
    INSERT INTO tangu_wechat_bindings (id, user_id, channel, account_id, peer_id, session_id) VALUES ('b1', 'u1', 'chat', 'acct', 'alice', 's1');
  `);
  Object.assign(state, { events: new Map(), listeners: new Map(), settings: { enabled: true, sessions: true, locale: 'en', approvalMode: 'auto-edit' }, locked: false, aborted: [], approvals: [], before: null });
  await owe();
});
afterEach(() => { markProcessExiting(false); vi.useRealTimers(); state.db.close(); });

describe('what is sent after a restart', () => {
  it('sends the resumed result to the original contact, once', async () => {
    addResumed();
    const a = make();
    await a.run();
    await a.svc.settleOwed();
    await make().run(); // 又重启一次
    expect(a.sent).toEqual(['acct/alice: ANSWER']);
    expect(owed().state).toBe('sent');
  });

  it.each([
    ['failed', () => addResumed({ status: 'failed', error: 'boom' }), 'The task failed: boom'],
    ['stopped on the desktop', () => addResumed({ status: 'aborted' }), 'The task was stopped.'],
    ['not resumed', () => addRun('r1', { status: 'interrupted', resumed_by: '-' }), 'Tangu restarted'],
  ])('says something when the task %s', async (_n, seed, text) => {
    seed();
    const { sent, run } = make();
    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(text);
  });

  it('only one of two engines sharing the database sends', async () => {
    addResumed();
    const [a, b] = [make(), make()];
    await Promise.all([a.run(), b.run()]);
    expect([...a.sent, ...b.sent]).toEqual(['acct/alice: ANSWER']);
  });

  it('waits while recovery has not decided yet or another engine is running it', async () => {
    addRun('r1', { status: 'running', owner: '1:1' });
    const { sent, run } = make();
    await run();
    expect(sent).toEqual([]);
    expect(owed().state).toBe('owed');
  });

  it('keeps the row through an engine exit but drops it when the channel is turned off', async () => {
    addResumed({ status: 'running' });
    const { svc, run } = make();
    await run();
    markProcessExiting();
    svc.detachForExit();
    await flush();
    expect(owed().state).toBe('owed');
    expect(state.aborted).toEqual([]);
    markProcessExiting(false);
    const again = make();
    await again.run();
    again.svc.releasePending();
    await flush();
    expect(owed().state).toBe('dropped');
    expect(state.aborted.map((x) => x[0])).toEqual(['r2']);
  });
});

describe('who it is never sent to', () => {
  it.each([
    ['the binding was removed', `UPDATE tangu_wechat_bindings SET is_active = FALSE`],
    ['the contact differs', `UPDATE tangu_wechat_bindings SET peer_id = 'bob'`],
    ['the account differs', `UPDATE tangu_wechat_bindings SET account_id = 'other'`],
    ['the owner differs', `UPDATE tangu_wechat_bindings SET user_id = 'u2'`],
    ['the same contact was reconnected under a new binding', `UPDATE tangu_wechat_bindings SET id = 'b2'`],
  ])('nothing when %s', async (_n, sql) => {
    addResumed();
    exec(sql);
    const { sent, run } = make();
    await run();
    expect(sent).toEqual([]);
    expect(owed().state).toBe('dropped');
  });

  it('nothing for a run without a row, whatever its input claims', async () => {
    exec('DELETE FROM tangu_channel_replies');
    addRun('r1', { result: { content: 'ANSWER' }, input: { source: { channel: 'chat', accountId: 'acct', openid: 'alice' } } });
    const { sent, run } = make();
    await run();
    expect(sent).toEqual([]);
  });

  it.each([
    ['does not point back', { input: { trigger: 'recovery', resumeOf: 'someone-else' } }],
    ['is in another session', { session_id: 's9' }],
    ['belongs to another user', { user_id: 'u9' }],
  ])('nothing when the resumed run %s', async (_n, bad) => {
    addResumed({ status: 'done', result: { content: 'PRIVATE' }, ...bad });
    const { sent, run } = make();
    await run();
    expect(sent).toEqual([]);
  });

  it('nothing when the binding goes away between claiming and sending', async () => {
    addResumed();
    let checks = 0;
    state.before = (sql) => { if (sql.includes('FROM tangu_wechat_bindings') && ++checks === 2) exec('UPDATE tangu_wechat_bindings SET is_active = FALSE'); };
    const { sent, run } = make();
    await run();
    expect(checks).toBeGreaterThanOrEqual(2);
    expect(sent).toEqual([]);
  });

  it('nothing, and nothing lost, when the binding cannot be read', async () => {
    addResumed();
    state.before = (sql) => { if (sql.includes('FROM tangu_wechat_bindings')) throw new Error('disk I/O error'); };
    const { sent, run } = make();
    await run();
    expect(sent).toEqual([]);
    expect(owed().state).toBe('owed');
  });

  it.each([
    ['locked', (_: any) => { state.locked = true; }],
    ['channel disabled', () => { state.settings.enabled = false; }],
    ['channel sessions off', () => { state.settings.sessions = false; }],
    ['a different bot is connected', (h: any) => { h.online.accounts = ['other']; }],
  ])('holds back while %s', async (_n, set) => {
    addResumed();
    const h = make();
    set(h);
    await h.run();
    expect(h.sent).toEqual([]);
    expect(owed().state).toBe('owed');
  });
});

it('"stop" while the result is being claimed drops it for good', async () => {
  addResumed();
  const { svc, sent, run } = make();
  let once = true;
  state.before = (sql) => { if (once && sql.includes("state = 'sending'")) { once = false; exec(`UPDATE tangu_channel_replies SET state = 'dropped'`); } };
  await run();
  await svc.settleOwed();
  expect(once).toBe(false);
  expect(sent).toEqual([]);
  expect(owed().state).toBe('dropped');
});

describe('undelivered', () => {
  it('retries, then gives up', async () => {
    addResumed();
    const { svc, sent, run } = make(() => ({ ok: false, error: 'offline' }));
    await run();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await svc.settleOwed();
    expect(sent).toHaveLength(MAX_ATTEMPTS);
    expect(owed().state).toBe('dropped');
  });

  it('does not repeat a long answer that may have been partly delivered', async () => {
    addResumed({ status: 'done', result: { content: 'x'.repeat(5000) } });
    let n = 0;
    const { svc, sent, run } = make(() => ({ ok: ++n > 1 }));
    await run();
    await svc.settleOwed();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('Open Tangu Desktop');
  });
});

describe('a resumed run that is still going', () => {
  const request = { seq: 3, type: 'approval_request', payload: { approvalId: 'a1', name: 'run_bash', preview: 'rm x', arguments: '{}' } };

  it('finishes a recovered reply on a live terminal event without a stored sequence', async () => {
    addResumed({ status: 'running' });
    state.events.set('r2', [{ seq: 2, type: 'approval_result', payload: { approvalId: 'a1' } }]);
    const { sent, run } = make();
    await run();
    emit('r2', 0, 'done', { content: 'ANSWER' });
    exec(`UPDATE agent_runs SET status = 'done', result = '{"content":"ANSWER"}' WHERE id = 'r2'`);
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('ANSWER');
  });

  it('shows the card it asked for before the channel was up, and sends the result once', async () => {
    addResumed({ status: 'running' });
    state.events.set('r2', [{ seq: 1, type: 'approval_request', payload: { approvalId: 'a0', preview: 'old' } }, { seq: 2, type: 'approval_result', payload: { approvalId: 'a0' } }, request]);
    const { svc, sent, run } = make();
    await run();
    emit('r2', 3, request.type, request.payload); // 补读里已经有的,现场又来一遍
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('rm x');
    void svc.receive({ accountId: 'acct', peerId: 'alice', text: 'approve' });
    await flush();
    expect(state.approvals).toEqual([['a1', { action: 'approve' }]]);
    emit('r2', 4, 'done', { content: 'ANSWER' });
    exec(`UPDATE agent_runs SET status = 'done', result = '{"content":"ANSWER"}' WHERE id = 'r2'`);
    await flush();
    expect(sent.slice(1)).toEqual(['acct/alice: ANSWER']);
  });

  it('sends no card once the binding is gone, and leaves the approval to the desktop', async () => {
    addResumed({ status: 'running' });
    const { sent, run } = make();
    await run();
    exec('UPDATE tangu_wechat_bindings SET is_active = FALSE');
    emit('r2', 3, request.type, request.payload);
    await flush();
    expect(sent).toEqual([]);
    expect(state.approvals).toEqual([]);
  });

  it('holds the card while the binding cannot be read or the account is offline, then shows it', async () => {
    addResumed({ status: 'running' });
    const { svc, sent, online, run } = make();
    await run();
    state.events.set('r2', [request]);
    let fail = 1;
    state.before = (sql) => { if (fail && sql.includes('FROM tangu_wechat_bindings')) { fail--; online.accounts = []; throw new Error('disk I/O error'); } };
    emit('r2', 3, request.type, request.payload);
    await flush();
    expect(sent).toEqual([]);
    expect(state.approvals).toEqual([]);
    online.accounts = ['acct'];
    await svc.settleOwed();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('rm x');
  });

  it('"stop" ends it and nothing follows', async () => {
    addResumed({ status: 'running' });
    const { svc, sent, run } = make();
    await run();
    void svc.receive({ accountId: 'acct', peerId: 'alice', text: 'stop' });
    await flush();
    emit('r2', 5, 'error', { error: 'aborted', aborted: true });
    exec(`UPDATE agent_runs SET status = 'aborted' WHERE id = 'r2'`);
    await flush();
    await svc.settleOwed();
    expect(state.aborted).toEqual([['r2', { byUser: true }]]);
    expect(sent).toEqual(['acct/alice: Stopped the current task.']);
  });

  it('"stop" before recovery picked the task up keeps it from being resumed', async () => {
    addRun('r1', { status: 'interrupted' });
    const { svc, sent } = make();
    void svc.receive({ accountId: 'acct', peerId: 'alice', text: 'stop' });
    await flush();
    expect(state.db.prepare('SELECT cancel_requested FROM agent_runs').get().cancel_requested).toBe('user');
    expect(owed().state).toBe('dropped');
    expect(sent).toEqual(['acct/alice: Stopped the current task.']);
  });
});

it('a claimed row cannot be claimed again', async () => {
  expect(await claimReply('r1')).toBe(true);
  expect(await claimReply('r1')).toBe(false);
});
