import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, expect, it, vi } from 'vitest';
import { runWithAccount } from '../../core/accountScope.js';
import { runMigration } from '../../db/migrate.js';
import { createTanguProfile } from '../../profiles/index.js';
import { configureTangu } from '../../seams/runtime.js';
import { cleanup, drain, publish } from '../../services/eventBus.js';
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
        await multi.host.query("INSERT INTO agent_runs (id, session_id, user_id) VALUES (?, ?, ?)", [id, id, id]);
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
      await multi.host.query("INSERT INTO agent_runs (id, session_id, user_id) VALUES ('r', 'session', 'work')");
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
