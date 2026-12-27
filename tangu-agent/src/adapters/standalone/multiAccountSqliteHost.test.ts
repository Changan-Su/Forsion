import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, expect, it, vi } from 'vitest';
import { runWithAccount } from '../../core/accountScope.js';
import { runMigration } from '../../db/migrate.js';
import { createTanguProfile } from '../../profiles/index.js';
import runs from '../../routes/runs.js';
import { configureTangu } from '../../seams/runtime.js';
import * as loop from '../../services/agentLoop.js';
import { cleanup, drain, hasLocalBatch, publish } from '../../services/eventBus.js';
import { listEventsFrom } from '../../services/runStore.js';
import { deleteSessionCascade } from '../../services/sessionCleanup.js';
import { createMultiAccountSqliteHost } from './multiAccountSqliteHost.js';

const home = vi.hoisted(() => {
  const dir = require('node:fs').mkdtempSync(`${process.cwd()}/Notes-`);
  vi.stubEnv('TANGU_HOME', dir);
  vi.stubEnv('TANGU_MULTI_ACCOUNT', '1');
  vi.stubEnv('TANGU_EVENT_BATCH', undefined);
  return dir;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('flushes from outside the account scope using one compiled insert per connection', async () => {
  const multi = createMultiAccountSqliteHost({ localToken: 'local-' + 'fixture', provision: runMigration });
  const ids = ['first', 'second'];
  try {
    configureTangu({ host: multi.host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }), brain: {} as any, billing: {} as any });
    for (const id of ids) await multi.ensureAccount(id);
    vi.useFakeTimers();
    const prepare = vi.spyOn(Database.prototype, 'prepare');
    for (const id of ids) {
      await runWithAccount(id, async () => {
        await multi.host.query("INSERT INTO agent_runs (id, session_id, user_id, assistant_message_id) VALUES (?, ?, ?, ?)", [id, id, id, `${id}-reply`]);
        await publish(id, 'token', { delta: id });
        await publish(id, 'reasoning', { delta: id });
        expect(await multi.host.query('SELECT seq FROM agent_run_events')).toEqual([]);
      });
    }
    for (const id of ids) await drain(id);
    for (const id of ids) {
      const rows = await runWithAccount(id, () => multi.host.query('SELECT run_id, seq FROM agent_run_events ORDER BY seq'));
      expect(rows).toEqual([{ run_id: id, seq: 1 }, { run_id: id, seq: 2 }]);
    }
    expect(prepare.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO agent_run_events'))).toHaveLength(2);
  } finally {
    for (const id of ids) { await drain(id); cleanup(id); }
    multi.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('checks that the run still exists after a deletion from another connection', async () => {
  const multi = createMultiAccountSqliteHost({ localToken: 'local-' + 'fixture', provision: runMigration });
  try {
    configureTangu({ host: multi.host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }), brain: {} as any, billing: {} as any });
    await multi.ensureAccount('work');
    vi.useFakeTimers();
    await runWithAccount('work', async () => {
      await multi.host.query("INSERT INTO agent_runs (id, session_id, user_id, assistant_message_id) VALUES ('r', 'session', 'work', 'reply')");
      const [{ file }] = await multi.host.query('PRAGMA database_list');
      const other = new Database(file);
      try {
        await publish('r', 'token', { delta: 'a' });
        expect(other.prepare('SELECT seq FROM agent_run_events').all()).toEqual([]);
        other.exec("DELETE FROM agent_runs WHERE id = 'r'");
        await drain('r');
        expect(other.prepare('SELECT seq FROM agent_run_events').all()).toEqual([]);
      } finally {
        other.close();
      }
    });
  } finally {
    await drain('r');
    cleanup('r');
    multi.close();
    vi.useRealTimers();
  }
});

async function submit(userId: string, sessionId: string) {
  const route = runs.stack.find((l: any) => l.route?.path === '/agent/runs' && l.route.methods.post)!.route!;
  const req = { user: { userId }, headers: {}, body: {
    session_id: sessionId, client_request_id: 'request-00000001', model_id: 'model', message: 'Hello',
  } };
  const json = vi.fn();
  await route.stack.at(-1)!.handle(req as never, { json } as never, vi.fn());
  return json.mock.calls[0][0] as { runId: string; assistantMessageId: string };
}

it.each(['timer', 'replay', 'fallback', 'publish'])('keeps deleted frames out of a reused request on %s', async mode => {
  const multi = createMultiAccountSqliteHost({ localToken: 'local-' + 'fixture', provision: runMigration });
  const { host } = multi;
  const session = `notes-${mode}`;
  let resume: (() => void) | undefined;
  const ids: string[] = [];
  try {
    configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }), brain: {} as any, billing: {} as any });
    await multi.ensureAccount(mode);
    vi.spyOn(loop, 'enqueueRun').mockImplementation(() => {});
    vi.useFakeTimers();
    await runWithAccount(mode, async () => {
      const { runId, assistantMessageId } = await submit(mode, session);
      const other = await submit(mode, `work-${mode}`);
      ids.push(runId, other.runId);
      const events = () => host.query('SELECT seq, payload FROM agent_run_events WHERE run_id = ? ORDER BY seq', [runId]);
      await publish(runId, 'token', { delta: 'deleted' });
      const attempts: number[] = [];
      if (mode === 'fallback') {
        await publish(runId, 'reasoning', { delta: 'also deleted' });
        const gate = new Promise<void>(resolve => { resume = resolve; });
        const query = host.query.bind(host);
        vi.spyOn(host, 'transactionSync').mockImplementationOnce(() => { throw new Error('rollback'); });
        vi.spyOn(host, 'query').mockImplementation(async (sql, params) => {
          if (sql.startsWith('INSERT INTO agent_run_events') && params?.[0] === runId) {
            attempts.push(params[1]);
            await gate;
          }
          return query(sql, params);
        });
        await vi.advanceTimersByTimeAsync(50);
        expect(attempts).toEqual([1]);
      }
      await publish(other.runId, 'token', { delta: 'keep' });
      expect(hasLocalBatch(runId)).toBe(true);
      expect(await events()).toEqual([]);
      await deleteSessionCascade(session);
      const next = await submit(mode, session);
      expect(next.runId).toBe(runId);
      expect(next.assistantMessageId).not.toBe(assistantMessageId);
      if (mode === 'timer') await vi.advanceTimersByTimeAsync(50);
      expect(hasLocalBatch(runId)).toBe(mode !== 'timer');
      resume?.();
      if (mode !== 'publish') {
        expect(await listEventsFrom(runId, 0)).toEqual([]);
        expect(await events()).toEqual([]);
      }
      if (mode === 'fallback') expect(attempts).toEqual([1, 2]);
      expect(await publish(runId, 'token', { delta: 'new' })).toBe(1);
      expect(await listEventsFrom(runId, 0)).toEqual([{ seq: 1, type: 'token', payload: { delta: 'new' } }]);
      expect(await listEventsFrom(other.runId, 0)).toEqual([{ seq: 1, type: 'token', payload: { delta: 'keep' } }]);
    });
  } finally {
    resume?.();
    for (const id of ids) { await drain(id); cleanup(id); }
    multi.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
