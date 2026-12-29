import { describe, expect, it } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { getOlderThanSql } from '../core/db.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { createTanguProfile } from '../profiles/index.js';
import { configureTangu } from '../seams/runtime.js';
import { runMigration } from './migrate.js';
import { STANDALONE_SCHEMA } from './schemaStandalone.js';

const INDEX_NAME = 'idx_agent_events_type_created';
const SESSION_INDEX = 'idx_agent_events_session_read';

function usageQuery(windowMinutes: number): string {
  const olderThan = getOlderThanSql('e.created_at', windowMinutes);
  return `SELECT e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
     JOIN chat_sessions s ON s.id = r.session_id
     WHERE s.kind = 'muse' AND s.user_id = ? AND e.type = 'usage' AND NOT (${olderThan})`;
}

function seedEvents(db: ReturnType<typeof createSqliteHost>['db']): void {
  db.exec(`
    INSERT INTO chat_sessions (id, user_id, app_id, kind) VALUES
      ('muse-session', 'owner', 'tangu', 'muse'),
      ('other-session', 'other', 'tangu', 'muse'),
      ('user-session', 'owner', 'tangu', 'user');
    INSERT INTO agent_runs (id, session_id, user_id, status) VALUES
      ('muse-run', 'muse-session', 'owner', 'done'),
      ('other-run', 'other-session', 'other', 'done'),
      ('user-run', 'user-session', 'owner', 'done');
  `);
  const insert = db.prepare(`
    INSERT INTO agent_run_events (run_id, seq, type, payload, created_at)
    VALUES (?, ?, ?, ?, datetime('now', ?))
  `);
  for (let i = 0; i < 2_000; i++) {
    const type = i % 3 === 0 ? 'usage' : 'token';
    const age = i % 4 === 0 ? '-120 minutes' : '-1 minutes';
    insert.run('muse-run', i + 1, type, JSON.stringify({ run: 'muse', i }), age);
    insert.run('other-run', i + 1, type, JSON.stringify({ run: 'other', i }), age);
    insert.run('user-run', i + 1, type, JSON.stringify({ run: 'user', i }), age);
  }
}

function planDetails(db: ReturnType<typeof createSqliteHost>['db'], sql: string): string[] {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('owner') as Array<{ detail: string }>).map((row) => row.detail);
}

function resultPayloads(db: ReturnType<typeof createSqliteHost>['db'], sql: string): string[] {
  return (db.prepare(sql).all('owner') as Array<{ payload: string }>)
    .map((row) => row.payload)
    .sort();
}

describe('usage event index migration', () => {
  it('moves the budget query off a full event-table scan and preserves results', async () => {
    const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: 'owner' });
    try {
      db.exec(toSqliteDDL(STANDALONE_SCHEMA));
      configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
      await runMigration();
      // Both indexes can narrow a usage scan. Start without either to exercise the full-scan control.
      db.exec(`DROP INDEX IF EXISTS ${INDEX_NAME}; DROP INDEX IF EXISTS ${SESSION_INDEX}`);
      seedEvents(db);

      const sql = usageQuery(60);
      const beforePlan = planDetails(db, sql);
      expect(beforePlan).toContain('SCAN e');
      const beforeResults = resultPayloads(db, sql);
      expect(beforeResults).toHaveLength(500);

      await runMigration();
      const afterPlan = planDetails(db, sql);
      expect(afterPlan.some((detail) => detail.includes(`USING INDEX ${INDEX_NAME}`))).toBe(true);
      expect(afterPlan.some((detail) => /^SCAN e(?:\s|$)/.test(detail))).toBe(false);
      expect(resultPayloads(db, sql)).toEqual(beforeResults);

      await runMigration();
      const indexCount = (db.prepare(`SELECT count(*) AS count FROM sqlite_master WHERE type = 'index' AND name = ?`).get(INDEX_NAME) as { count: number }).count;
      expect(indexCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it('continues migration and leaves a full-scan fallback when neither index can be created', async () => {
    const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: 'owner' });
    const failed = new Set<string>();
    const originalQuery = host.query;
    const failingHost = {
      ...host,
      query: async <T = any>(sql: string, params?: any[]): Promise<T> => {
        const name = [INDEX_NAME, SESSION_INDEX].find(index => sql.includes(`CREATE INDEX IF NOT EXISTS ${index}`));
        if (name) {
          failed.add(name);
          throw new Error('simulated index creation failure');
        }
        return originalQuery<T>(sql, params);
      },
    };
    try {
      db.exec(toSqliteDDL(STANDALONE_SCHEMA));
      configureTangu({ host: failingHost, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
      await expect(runMigration()).resolves.toBeUndefined();
      expect(failed).toEqual(new Set([INDEX_NAME, SESSION_INDEX]));
      seedEvents(db);

      const sql = usageQuery(60);
      expect(planDetails(db, sql)).toContain('SCAN e');
      expect(resultPayloads(db, sql)).toHaveLength(500);
      const events = await host.query<{ seq: number }[]>(
        "SELECT seq FROM agent_run_events WHERE run_id = ? AND type = 'usage' ORDER BY seq LIMIT 2", ['user-run']);
      expect(events.map(e => e.seq)).toEqual([1, 4]);
    } finally {
      db.close();
    }
  });
});
