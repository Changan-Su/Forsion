import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { createTanguProfile } from '../profiles/index.js';
import { configureTangu } from '../seams/runtime.js';
import { STANDALONE_SCHEMA } from './schemaStandalone.js';
import { runMigration } from './migrate.js';

const INDEX = 'idx_agent_events_session_read';
const openDbs: Array<ReturnType<typeof createSqliteHost>['db']> = [];

function configureHost() {
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: 'owner' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  openDbs.push(db);
  return { host, db };
}

afterEach(() => {
  while (openDbs.length) openDbs.pop()!.close();
  vi.restoreAllMocks();
});

describe('SQLite session event index migration', () => {
  it('creates a partial index for session recovery event types', async () => {
    const { host, db } = configureHost();
    configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await runMigration();
    const row = db.prepare('SELECT sql FROM sqlite_master WHERE type = \'index\' AND name = ?').get(INDEX) as { sql?: string } | undefined;
    expect(row?.sql).toMatch(/ON agent_run_events\(run_id, type\)/);
    expect(row?.sql).toMatch(/type = 'usage'/);
    expect(row?.sql).toMatch(/type = 'turn_boundary'/);
  });

  it('continues startup when the optional index cannot be created', async () => {
    const { host, db } = configureHost();
    const originalQuery = host.query;
    const failingHost = {
      ...host,
      query: async <T = any>(sql: string, params?: any[]): Promise<T> => {
        if (sql.includes(`CREATE INDEX IF NOT EXISTS ${INDEX}`) || sql.includes('DROP INDEX IF EXISTS idx_agent_events_run')) {
          throw new Error('simulated index failure');
        }
        return originalQuery<T>(sql, params);
      },
    };
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureTangu({ host: failingHost, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await expect(runMigration()).resolves.toBeUndefined();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('session event index unavailable'), expect.anything());
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_run_events'").get()).toBeTruthy();
  });
});
