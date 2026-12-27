import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { createTanguProfile } from '../profiles/index.js';
import runs from '../routes/runs.js';
import { configureTangu, deps } from '../seams/runtime.js';
import { __resetExitForTests, drainRunsForExit } from './agentLoop.js';
import { cleanup, drain, publish, subscribe, type AgentEvent } from './eventBus.js';
import { listEventsFrom } from './runStore.js';
import { deleteSessionCascade } from './sessionCleanup.js';

const home = vi.hoisted(() => {
  const dir = require('node:fs').mkdtempSync(`${process.cwd()}/Notes-`);
  vi.stubEnv('TANGU_HOME', dir);
  return dir;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

let db: Database.Database;
const rows = (id = 'r', source = db) =>
  source.prepare('SELECT * FROM agent_run_events WHERE run_id = ? ORDER BY id').all(id) as any[];

beforeEach(async () => {
  vi.stubEnv('TANGU_EVENT_BATCH', undefined);
  const local = createSqliteHost({ dataDir: 'memory', localToken: 'local-' + 'fixture', userId: 'reader' });
  db = local.db;
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host: local.host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }), brain: {} as any, billing: {} as any });
  await runMigration();
  db.exec(`INSERT INTO chat_sessions (id, user_id) VALUES ('session', 'reader');
    INSERT INTO agent_runs (id, session_id, user_id, status) VALUES ('r', 'session', 'reader', 'running')`);
  vi.useFakeTimers();
});

afterEach(async () => {
  for (const id of ['r', 'other']) {
    await drain(id);
    cleanup(id);
  }
  __resetExitForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
});

it('stores 1,000 live deltas in at most 16 commits with the same rows as 1,000 individual commits', async () => {
  // 控制数据库默认时刻与自增起点，连同 id 和 created_at 一起比。
  db.function('current_timestamp', () => '2026-01-01 00:00:00');
  const { host } = deps();
  const tx = vi.spyOn(host, 'transactionSync');
  const query = vi.spyOn(host, 'query');
  const prepare = vi.spyOn(db, 'prepare');
  const inserts = (calls: unknown[][]) => calls.filter(([sql]) => String(sql).startsWith('INSERT INTO agent_run_events'));
  const frames = Array.from({ length: 1000 }, (_, i) => ({
    seq: i + 1, type: ['token', 'reasoning', 'tool_stream', 'subagent'][i % 4],
    payload: { delta: `文${i}`, ...(i % 4 === 3 && { phase: 'token', subId: 'child' }) },
  }));
  const send = async () => {
    const live: AgentEvent[] = [];
    const off = subscribe('r', ev => live.push(ev));
    for (const frame of frames) await publish('r', frame.type, frame.payload);
    expect(live).toEqual(frames);
    off();
    await drain('r');
    return rows();
  };
  const batched = await send();
  expect(batched.map(({ seq, type, payload }) => ({ seq, type, payload: JSON.parse(payload) }))).toEqual(frames);
  expect(tx).toHaveBeenCalledTimes(16);
  expect(tx.mock.calls.length + inserts(query.mock.calls).length).toBeLessThanOrEqual(16);
  expect(inserts(prepare.mock.calls)).toHaveLength(1);

  cleanup('r');
  db.exec("DELETE FROM agent_run_events; DELETE FROM sqlite_sequence WHERE name = 'agent_run_events'");
  vi.stubEnv('TANGU_EVENT_BATCH', '0');
  tx.mockClear();
  query.mockClear();
  expect(await send()).toEqual(batched);
  expect(tx).not.toHaveBeenCalled();
  expect(inserts(query.mock.calls)).toHaveLength(1000);
  expect(inserts(prepare.mock.calls)).toHaveLength(1);
});

it('starts the window at the first frame and leaves only the last window outside the database snapshot', async () => {
  await publish('r', 'token', { delta: 'a' });
  await vi.advanceTimersByTimeAsync(40);
  const delta = { delta: 'b' };
  await publish('r', 'reasoning', delta);
  delta.delta = 'changed';
  expect(rows()).toEqual([]);
  await vi.advanceTimersByTimeAsync(10);
  await publish('r', 'tool_stream', { delta: 'c' });
  // 重新打开已提交的数据，不运行定时器和退出逻辑。
  const snapshot = new Database(db.serialize());
  try {
    expect(rows('r', snapshot).map(r => JSON.parse(r.payload).delta)).toEqual(['a', 'b']);
  } finally {
    snapshot.close();
  }
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([1, 2, 3]);
});

it('drains even unawaited first publishes, in order, without flushing other runs', async () => {
  await publish('other', 'subagent', { phase: 'reasoning', delta: 'wait' });
  const first = publish('r', 'token', { delta: 'a' });
  const second = publish('r', 'token', { delta: 'b' });
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([1, 2]);
  expect(await Promise.all([first, second])).toEqual([1, 2]);
  expect(rows('other')).toEqual([]);
  await publish('other', 'usage', { prompt: 3 });
  await vi.advanceTimersByTimeAsync(0);
  expect(rows('other').map(r => r.type)).toEqual(['subagent', 'usage']);
});

it('finishes the pending write before seeding a reopened run', async () => {
  await publish('r', 'token', { delta: 'a' });
  expect(rows()).toEqual([]);
  cleanup('r');
  expect(await publish('r', 'token', { delta: 'b' })).toBe(2);
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([1, 2]);
});

it('does not put buffered frames back after their session is deleted', async () => {
  await publish('other', 'token', { delta: 'keep' });
  await publish('r', 'token', { delta: 'a' });
  expect(rows()).toEqual([]);
  await deleteSessionCascade('session');
  expect(rows('other')).toEqual([]);
  await vi.advanceTimersByTimeAsync(50);
  expect(rows()).toEqual([]);
  expect(rows('other')).toHaveLength(1);
});

it('replays the pending suffix through the SSE route and continues live without duplicates', async () => {
  await publish('r', 'token', { delta: 'a' });
  await publish('r', 'token', { delta: 'b' });
  await publish('r', 'token', { delta: 'c' });
  expect(rows()).toEqual([]);
  const route = runs.stack.find((l: any) => l.route?.path === '/agent/runs/:id/events')!.route!;
  const req = Object.assign(new EventEmitter(), { params: { id: 'r' }, user: { userId: 'reader' }, query: { fromSeq: '1' } });
  const received: AgentEvent[] = [];
  const res = { setHeader: vi.fn(), end: vi.fn(), write: (s: string) => {
    if (s.startsWith('data: ')) received.push(JSON.parse(s.slice(6)));
  } };
  await route.stack.at(-1)!.handle(req as never, res as never, vi.fn());
  expect(received.map(e => e.seq)).toEqual([2, 3]);
  const next = publish('r', 'token', { delta: 'd' });
  expect(received.map(e => e.payload.delta)).toEqual(['b', 'c', 'd']);
  await next;
  req.emit('close');
  expect(await listEventsFrom('r', 3)).toEqual(received.slice(2));
});

it('includes a frame in replay requested synchronously by its subscriber', async () => {
  let replay!: Promise<AgentEvent[]>;
  subscribe('r', () => { replay = listEventsFrom('r', 0); });
  await publish('r', 'token', { delta: 'a' });
  expect(await replay).toEqual([{ seq: 1, type: 'token', payload: { delta: 'a' } }]);
});

it('rolls back a failed transaction and tries each row once, including those after the bad row', async () => {
  db.exec(`CREATE TRIGGER reject_frame BEFORE INSERT ON agent_run_events WHEN NEW.seq = 2
    BEGIN SELECT RAISE(ABORT, 'invalid frame'); END`);
  const tx = vi.spyOn(deps().host, 'transactionSync');
  const query = vi.spyOn(deps().host, 'query');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const delta of ['a', 'b', 'c']) await publish('r', 'token', { delta });
  await drain('r');
  expect(tx).toHaveBeenCalledTimes(1);
  expect(query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).map(([, args]) => args![1])).toEqual([1, 2, 3]);
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0][0]).toContain('run=r seq=2');
  expect(rows().map(r => r.seq)).toEqual([1, 3]);
  await publish('r', 'token', { delta: 'd' });
  await vi.advanceTimersByTimeAsync(50);
  expect(tx).toHaveBeenCalledTimes(2);
  expect(rows().map(r => r.seq)).toEqual([1, 3, 4]);
});

it('keeps subsequent writes and replay behind a pending fallback', async () => {
  const { host } = deps();
  const query = host.query.bind(host);
  vi.spyOn(host, 'transactionSync').mockImplementationOnce(() => { throw new Error('rollback'); });
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(host, 'query').mockImplementation(async (sql, params) => {
    if (sql.startsWith('INSERT INTO agent_run_events') && params?.[1] === 1) await gate;
    return query(sql, params);
  });
  await publish('r', 'token', { delta: 'a' });
  await publish('r', 'token', { delta: 'b' });
  await vi.advanceTimersByTimeAsync(50);
  await publish('r', 'token', { delta: 'c' });
  let returned = false;
  const replay = listEventsFrom('r', 0).then(events => { returned = true; return events; });
  await vi.advanceTimersByTimeAsync(0);
  const early = returned;
  resume();
  expect(early).toBe(false);
  expect((await replay).map(e => e.seq)).toEqual([1, 2, 3]);
  expect(rows().map(r => r.seq)).toEqual([1, 2, 3]);
});

it.each(['done', 'failed', 'aborted', 'interrupted'])('flushes before the run status becomes %s', async status => {
  db.exec(`CREATE TRIGGER require_frame BEFORE UPDATE OF status ON agent_runs
    WHEN NOT EXISTS (SELECT 1 FROM agent_run_events WHERE run_id = NEW.id AND seq = 1)
    BEGIN SELECT RAISE(ABORT, 'missing frame'); END`);
  await publish('r', 'token', { delta: 'part' });
  expect(rows()).toEqual([]);
  const { state } = deps();
  if (status === 'done') {
    const message = { messageId: 'reply', sessionId: 'session', modelId: 'model', content: 'Full answer', reasoning: '', toolCalls: [], toolResults: [] };
    await state.completeRun!(message, { runId: 'r', result: { content: message.content } });
    db.exec('DELETE FROM agent_run_events');
    expect(db.prepare("SELECT content FROM chat_messages WHERE id = 'reply'").get()).toEqual({ content: message.content });
    expect(JSON.parse((await state.getRun('r'))!.result)).toEqual({ content: message.content });
  } else {
    await state.updateRunStatus('r', status);
  }
  expect((await state.getRun('r'))!.status).toBe(status);
});

it('flushes on shutdown even when the run task is no longer registered', async () => {
  await publish('r', 'token', { delta: 'a' });
  await publish('other', 'subagent', { phase: 'tool_stream', delta: 'b' });
  expect(rows()).toEqual([]);
  await drainRunsForExit(3000);
  expect(rows()).toHaveLength(1);
  expect(rows('other')).toHaveLength(1);
  await publish('r', 'token', { delta: 'c' });
  await vi.advanceTimersByTimeAsync(0);
  expect(rows().map(r => r.seq)).toEqual([1, 2]);
});

it('does not allocate from zero when the last sequence cannot be read', async () => {
  db.exec("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('r', 7, 'status', 'null')");
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(deps().host, 'query').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([{ m: 'invalid' }]);
  const live = vi.fn();
  subscribe('r', live);
  await publish('r', 'token', { delta: 'a' });
  await publish('r', 'token', { delta: 'b' });
  expect(live).not.toHaveBeenCalled();
  expect(await publish('r', 'token', { delta: 'c' })).toBe(8);
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([7, 8]);
});
