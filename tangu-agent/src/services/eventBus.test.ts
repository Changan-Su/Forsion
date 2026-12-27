import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { callPluginExternalTool } from '../plugins/externalTools.js';
import { createTanguProfile } from '../profiles/index.js';
import runs from '../routes/runs.js';
import sessions from '../routes/sessions.js';
import { configureTangu, deps } from '../seams/runtime.js';
import { registerToolProvider, unregisterToolProvider } from '../tools/toolRegistry.js';
import { __resetExitForTests, drainRunsForExit } from './agentLoop.js';
import { resolveApproval } from './approvals.js';
import { cleanup, drain, publish, subscribe, type AgentEvent } from './eventBus.js';
import { bumpHistoryRevision } from './historyRevision.js';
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
  db.exec(`INSERT INTO chat_sessions (id, user_id) VALUES ('session', 'reader'), ('work', 'reader');
    INSERT INTO agent_runs (id, session_id, user_id, status, assistant_message_id) VALUES
      ('r', 'session', 'reader', 'running', 'reply'), ('other', 'work', 'reader', 'running', 'other-reply')`);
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

it('stores 1,000 live deltas in at most 16 commits with the same rows as 1,000 individual commits', async ({ onTestFinished }) => {
  // 控制数据库默认时刻与自增起点，连同 id 和 created_at 一起比。
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  db.function('current_timestamp', () => '2026-01-01 00:00:00');
  // 触发器与事件在同一事务内写入。每次插入时从另一连接看已提交的前缀，能识别逐行自动提交。
  const reader = new Database(join(home, 'Counts'));
  onTestFinished(() => reader.close());
  reader.pragma('journal_mode = WAL');
  reader.exec('CREATE TABLE recorded (seq INTEGER)');
  db.prepare('ATTACH DATABASE ? AS audit').run(reader.name);
  const count = reader.prepare('SELECT COUNT(*) FROM recorded').pluck();
  const visible = new Set<number>();
  const observe = () => { visible.add(Number(count.get())); };
  db.function('observe', observe);
  db.exec(`CREATE TEMP TRIGGER record_write AFTER INSERT ON main.agent_run_events
    BEGIN INSERT INTO recorded VALUES (NEW.seq); SELECT observe(); END`);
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
    observe();
    expect(count.get()).toBe(1000);
    return rows();
  };
  const batched = await send();
  expect(batched.map(({ seq, type, payload }) => ({ seq, type, payload: JSON.parse(payload) }))).toEqual(frames);
  expect(visible.size - 1).toBeLessThanOrEqual(16);
  expect([...visible]).toEqual([...Array.from({ length: 16 }, (_, i) => i * 64), 1000]);
  expect(prepare.mock.calls.filter(([sql]) => sql.includes('MAX(seq)'))).toHaveLength(1);
  expect(inserts(prepare.mock.calls)).toHaveLength(1);

  cleanup('r');
  db.exec("DELETE FROM recorded; DELETE FROM agent_run_events; DELETE FROM sqlite_sequence WHERE name = 'agent_run_events'");
  vi.stubEnv('TANGU_EVENT_BATCH', '0');
  visible.clear();
  expect(await send()).toEqual(batched);
  expect(visible.size - 1).toBe(1000);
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
  // 快照只含取样时数据库里可见的行，不触发下一次定时冲刷。
  const snapshot = new Database(db.serialize());
  try {
    expect(rows('r', snapshot).map(r => JSON.parse(r.payload).delta)).toEqual(['a', 'b']);
  } finally {
    snapshot.close();
  }
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([1, 2, 3]);
});

it('keeps the publication second when the batch crosses a UTC second', async () => {
  vi.setSystemTime(new Date('2026-01-01T00:00:00.980Z'));
  db.function('current_timestamp', () => new Date().toISOString().slice(0, 19).replace('T', ' '));
  await publish('r', 'token', { delta: 'a' });
  await vi.advanceTimersByTimeAsync(30);
  await publish('r', 'token', { delta: 'b' });
  await vi.advanceTimersByTimeAsync(20);
  expect(rows().map(r => r.created_at)).toEqual(['2026-01-01 00:00:00', '2026-01-01 00:00:01']);
});

it('makes frames visible to an independent reader of the shared SQLite file without a timer', async () => {
  const local = createSqliteHost({ dataDir: join(home, 'Work'), localToken: 'local-' + 'fixture', userId: 'reader' });
  db.close();
  db = local.db;
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ ...deps(), host: local.host });
  await runMigration();
  db.exec("INSERT INTO agent_runs (id, session_id, user_id) VALUES ('r', 'session', 'reader')");
  const reader = new Database(db.name, { readonly: true });
  try {
    await publish('r', 'token', { delta: 'a' });
    expect(rows('r', reader).map(r => r.seq)).toEqual([1]);
    await publish('r', 'token', { delta: 'b' });
    expect(reader.prepare('SELECT seq FROM agent_run_events WHERE run_id = ? AND seq > ?').all('r', 1)).toEqual([{ seq: 2 }]);
  } finally {
    reader.close();
  }
});

it.each([null, ''])('writes each frame immediately without a usable assistant message id (%s)', async id => {
  db.prepare("UPDATE agent_runs SET assistant_message_id = ? WHERE id = 'r'").run(id);
  const tx = vi.spyOn(deps().host, 'transactionSync');
  await publish('r', 'token', { delta: 'a' });
  expect(rows().map(r => r.seq)).toEqual([1]);
  await publish('r', 'token', { delta: 'b' });
  expect(rows().map(r => r.seq)).toEqual([1, 2]);
  expect(tx).not.toHaveBeenCalled();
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

it('keeps the published sequence when a history edit leaves the same run in place', async () => {
  await publish('r', 'token', { delta: 'a' });
  bumpHistoryRevision('session');
  expect(await publish('r', 'token', { delta: 'b' })).toBe(2);
  expect((await listEventsFrom('r', 0)).map(e => e.payload.delta)).toEqual(['a', 'b']);
});

it('deletes the events and their run atomically', async () => {
  await publish('r', 'token', { delta: 'a' });
  await drain('r');
  db.exec(`CREATE TRIGGER prevent_delete BEFORE DELETE ON agent_runs
    BEGIN SELECT RAISE(ABORT, 'cannot delete'); END`);
  await expect(deleteSessionCascade('session')).rejects.toThrow('cannot delete');
  expect(rows().map(r => r.seq)).toEqual([1]);
});

async function openStream(fromSeq: string, runId = 'r') {
  const route = runs.stack.find((l: any) => l.route?.path === '/agent/runs/:id/events')!.route!;
  const req = Object.assign(new EventEmitter(), { params: { id: runId }, user: { userId: 'reader' }, query: { fromSeq } });
  const received: AgentEvent[] = [];
  const res = { setHeader: vi.fn(), end: vi.fn(), write: (s: string) => {
    if (s.startsWith('data: ')) received.push(JSON.parse(s.slice(6)));
  } };
  await route.stack.at(-1)!.handle(req as never, res as never, vi.fn());
  return { req, res, received };
}

it('replays the pending suffix through the SSE route and continues live without duplicates', async () => {
  await publish('r', 'token', { delta: 'a' });
  await publish('r', 'token', { delta: 'b' });
  await publish('r', 'token', { delta: 'c' });
  expect(rows()).toEqual([]);
  const { req, received } = await openStream('1');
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

it.each(['error', 'done'])('delivers a live %s to an open SSE connection when the initial sequence is unknown', async type => {
  db.exec("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('r', 7, 'status', 'null')");
  const { req, res, received } = await openStream('7');
  const live = vi.fn();
  subscribe('r', live);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(deps().host, 'query').mockRejectedValueOnce(new Error('unavailable'));
  const payload = type === 'error' ? { error: 'unavailable' } : { content: 'Answer' };
  expect(await publish('r', type, payload)).toBe(0);
  await drain('r');
  req.emit('close');
  expect(live).toHaveBeenCalledWith({ seq: 0, type, payload });
  expect(received).toEqual([{ seq: 8, type, payload }]);
  expect(res.end).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
  expect(rows().map(r => r.seq)).toEqual([7]);
});

it.each(['1', '0'])('delivers and replays the first Desktop MCP approval after a failed sequence read with batching set to %s', async setting => {
  vi.stubEnv('TANGU_EVENT_BATCH', setting);
  const name = 'test_write';
  const execute = vi.fn(async () => 'ok');
  registerToolProvider({ id: 'external-test', origin: 'plugin', tools: () => [{
    name, execute, capabilities: { externalMcp: true, sideEffect: 'write' },
    definition: { type: 'function', function: { name, description: 'Test', parameters: { type: 'object', properties: {} } } },
  }] });
  const { host } = deps();
  configureTangu({ ...deps(), profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [name] }) });
  const live: AgentEvent[] = [];
  let runId = '';
  let reads = 0;
  const query = host.query.bind(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  vi.spyOn(host, 'query').mockImplementation(async (sql, params) => {
    if (sql.includes('MAX(seq)') && ++reads === 1) {
      runId = params![0];
      subscribe(runId, event => live.push(event));
      started();
      throw new Error('unavailable');
    }
    return query(sql, params);
  });
  const controller = new AbortController();
  const operation = callPluginExternalTool('reader', name, {}, controller.signal);
  try {
    await Promise.race([reading, operation]);
    expect(runId).toBeTruthy();
    await drain(runId);
    expect(reads).toBe(1);
    expect(live).toEqual([{ seq: 1, type: 'approval_request', payload: expect.objectContaining({ name, approvalId: expect.any(String) }) }]);
    const { req, received } = await openStream('0', runId);
    req.emit('close');
    expect(received).toEqual(live);
    expect(execute).not.toHaveBeenCalled();
    const { approvalId } = received[0].payload;
    expect(resolveApproval(approvalId, { action: 'approve' }, runId)).toBe(true);
    expect(resolveApproval(approvalId, { action: 'approve' }, runId)).toBe(false);
    expect(await operation).toMatchObject({ result: 'ok' });
    expect(execute).toHaveBeenCalledTimes(1);
    await drain(runId);
    expect(live.map(e => [e.seq, e.type])).toEqual([[1, 'approval_request'], [2, 'approval_result']]);
    expect(await listEventsFrom(runId, 0)).toEqual(live);
  } finally {
    controller.abort();
    await operation.catch(() => {});
    unregisterToolProvider('external-test');
    if (runId) { await drain(runId); cleanup(runId); }
  }
});

it('does not insert an approval before existing history when the initial sequence read fails', async () => {
  db.exec("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('r', 7, 'status', 'null')");
  const live = vi.fn();
  subscribe('r', live);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(deps().host, 'query').mockRejectedValueOnce(new Error('unavailable'));
  expect(await publish('r', 'approval_request', { approvalId: 'pending' })).toBe(0);
  expect(live).not.toHaveBeenCalled();
  expect(await listEventsFrom('r', 0)).toEqual([{ seq: 7, type: 'status', payload: null }]);
  expect(await publish('r', 'status', { state: 'running' })).toBe(8);
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([7, 8]);
});

it.each(['missing run', 'failed insert'])('never announces an unconfirmed first approval after a failed read (%s)', async reason => {
  if (reason === 'missing run') db.exec("DELETE FROM agent_runs WHERE id = 'r'");
  else db.exec(`CREATE TRIGGER refuse_approval BEFORE INSERT ON agent_run_events
    BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
  const live = vi.fn();
  subscribe('r', live);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const query = vi.spyOn(deps().host, 'query').mockRejectedValueOnce(new Error('unavailable'));
  expect(await publish('r', 'approval_request', { approvalId: 'pending' })).toBe(0);
  expect(query).toHaveBeenCalledTimes(1);
  expect(errors).toHaveBeenCalledTimes(reason === 'missing run' ? 1 : 2);
  expect(live).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it.each(['disabled', 'no synchronous transactions'])('reads committed history without waiting for an individual write (%s)', async mode => {
  const { host } = deps();
  if (mode === 'disabled') vi.stubEnv('TANGU_EVENT_BATCH', '0');
  else delete host.transactionSync;
  db.exec("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('r', 1, 'status', 'null')");
  const query = host.query.bind(host);
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(host, 'query').mockImplementation(async (sql, params) => {
    if (sql.startsWith('INSERT INTO agent_run_events')) await gate;
    return query(sql, params);
  });
  await publish('r', 'token', { delta: 'a' });
  const received = vi.fn();
  const replay = listEventsFrom('r', 0).then(received);
  const route = sessions.stack.find((l: any) => l.route?.path === '/agent/sessions/:id/timeline')!.route!;
  const json = vi.fn();
  const timeline = route.stack.at(-1)!.handle({ params: { id: 'session' }, user: { userId: 'reader' } } as never, { json } as never, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  try {
    expect(received).toHaveBeenCalledWith([{ seq: 1, type: 'status', payload: null }]);
    expect(json.mock.calls[0][0].runs[0].events).toEqual([expect.objectContaining({ seq: 1, type: 'status' })]);
  } finally {
    resume();
    await Promise.all([replay, timeline]);
  }
});

it.each(['0', '1'])('does not write a frame if notification throws with batching set to %s', async setting => {
  vi.stubEnv('TANGU_EVENT_BATCH', setting);
  subscribe('r', () => { throw new Error('subscriber failed'); });
  await expect(publish('r', 'token', { delta: 'a' })).rejects.toThrow('subscriber failed');
  await drain('r');
  expect(rows()).toEqual([]);
});

it.each(['0', '1'])('records the same delta after a synchronous subscriber edit with batching set to %s', async setting => {
  vi.stubEnv('TANGU_EVENT_BATCH', setting);
  await publish('r', 'status', { state: 'running' });
  await drain('r');
  subscribe('r', ev => { ev.payload.delta = 'b'; });
  const payload = { delta: 'a' };
  const sent = publish('r', 'token', payload);
  expect(payload.delta).toBe('b');
  payload.delta = 'changed later';
  await sent;
  await drain('r');
  expect(JSON.parse(rows()[1].payload)).toEqual({ delta: 'b' });
});

it('rolls back a failed transaction and tries each row once, including those after the bad row', async () => {
  db.exec(`CREATE TRIGGER reject_frame BEFORE INSERT ON agent_run_events WHEN NEW.seq = 2
    BEGIN SELECT RAISE(ABORT, 'invalid frame'); END`);
  const tx = vi.spyOn(deps().host, 'transactionSync');
  const original = deps().host.query.bind(deps().host);
  let beforeFallback: unknown[] | undefined;
  const query = vi.spyOn(deps().host, 'query').mockImplementation((sql, params) => {
    if (sql.startsWith('INSERT INTO agent_run_events')) beforeFallback ??= rows();
    return original(sql, params);
  });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const delta of ['a', 'b', 'c']) await publish('r', 'token', { delta });
  await drain('r');
  expect(tx).toHaveBeenCalledTimes(1);
  expect(beforeFallback).toEqual([]);
  expect(query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).map(([, args]) => args![1])).toEqual([1, 2, 3]);
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0][0]).toContain('run=r seq=2');
  expect(rows().map(r => r.seq)).toEqual([1, 3]);
  await publish('r', 'token', { delta: 'd' });
  await vi.advanceTimersByTimeAsync(50);
  expect(tx).toHaveBeenCalledTimes(2);
  expect(rows().map(r => r.seq)).toEqual([1, 3, 4]);
});

function pauseFallback() {
  const { host } = deps();
  const query = host.query.bind(host);
  vi.spyOn(host, 'transactionSync').mockImplementationOnce(() => { throw new Error('rollback'); });
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(host, 'query').mockImplementation(async (sql, params) => {
    if (sql.startsWith('INSERT INTO agent_run_events') && params?.[1] === 1) await gate;
    return query(sql, params);
  });
  return resume;
}

it('keeps subsequent writes and replay behind a pending fallback', async () => {
  const resume = pauseFallback();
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

it('does not restore a deleted run from an in-flight fallback or a frame arriving during deletion', async () => {
  const resume = pauseFallback();
  await publish('r', 'token', { delta: 'a' });
  await vi.advanceTimersByTimeAsync(50);
  const deletion = deleteSessionCascade('session');
  await vi.advanceTimersByTimeAsync(0);
  await publish('r', 'token', { delta: 'b' });
  resume();
  await deletion;
  await drain('r');
  expect(rows()).toEqual([]);
});

it.each(['done', 'failed'])('flushes a frame published while %s is waiting for the previous fallback', async status => {
  const resume = pauseFallback();
  const { state } = deps();
  db.exec(`CREATE TRIGGER require_tail BEFORE UPDATE OF status ON agent_runs
    WHEN (SELECT COUNT(*) FROM agent_run_events WHERE run_id = NEW.id) <> 2
    BEGIN SELECT RAISE(ABORT, 'missing tail'); END`);
  await publish('r', 'token', { delta: 'a' });
  await vi.advanceTimersByTimeAsync(50);
  const finish = status === 'done'
    ? state.completeRun!({ messageId: 'reply', sessionId: 'session', modelId: 'model', content: 'ab', reasoning: '', toolCalls: [], toolResults: [] },
        { runId: 'r', result: { content: 'ab' } })
    : state.updateRunStatus('r', status);
  await publish('r', 'token', { delta: 'b' });
  resume();
  await finish;
  expect((await state.getRun('r'))!.status).toBe(status);
});

it('waits for a new run writing during shutdown while an earlier fallback is paused', async () => {
  const resume = pauseFallback();
  await publish('r', 'token', { delta: 'a' });
  await vi.advanceTimersByTimeAsync(50);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { host } = deps();
  const query = host.query.bind(host);
  host.query = async (sql, params) => {
    if (sql.startsWith('INSERT INTO agent_run_events') && params?.[0] === 'other') await gate;
    return query(sql, params);
  };
  let finished = false;
  const exit = drainRunsForExit(3000).then(() => { finished = true; });
  await publish('other', 'token', { delta: 'b' });
  resume();
  await vi.advanceTimersByTimeAsync(0);
  const early = finished;
  release();
  await exit;
  expect(early).toBe(false);
  expect(rows()).toHaveLength(1);
  expect(rows('other')).toHaveLength(1);
});

it('distinguishes the existing shutdown deadline from a completed drain', async () => {
  const resume = pauseFallback();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await publish('r', 'token', { delta: 'a' });
  const exit = drainRunsForExit(1500);
  try {
    await vi.advanceTimersByTimeAsync(1500);
    await exit;
    expect(rows()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('shutdown'));
  } finally {
    resume();
    await drain('r');
  }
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
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const query = vi.spyOn(deps().host, 'query').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([{ m: 'invalid' }]);
  const live = vi.fn();
  subscribe('r', live);
  expect(await publish('r', 'token', { delta: 'a' })).toBe(0);
  expect(await publish('r', 'token', { delta: 'b' })).toBe(0);
  expect(query).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(2);
  expect(live).not.toHaveBeenCalled();
  expect(await publish('r', 'token', { delta: 'c' })).toBe(8);
  await drain('r');
  expect(rows().map(r => r.seq)).toEqual([7, 8]);
});
