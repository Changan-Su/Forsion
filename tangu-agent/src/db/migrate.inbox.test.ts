import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createLocalHost } from '../adapters/standalone/localHost.js';
import { createEmbeddedHost } from '../adapters/standalone/embeddedHost.js';
import { createTanguProfile } from '../profiles/tangu.js';
import type { HostServices } from '../seams/hostServices.js';
import { configureTangu } from '../seams/runtime.js';
import { runMigration } from './migrate.js';

const index = 'idx_inbox_messages_idempotency';
const cfg = { userId: 'test', localToken: 'test' };

// 取实际发给连接池的那一条语句。拆成两次 query 就不能保证锁和建索引在同一连接上。
async function indexStatement(host: HostServices): Promise<string> {
  const statements: string[] = [];
  configureTangu({
    host: { ...host, query: async <T>(sql: string) => { statements.push(sql); return [] as T; } },
    brain: {} as never, billing: {} as never, profile: createTanguProfile({ sandboxMode: 'none' }),
  });
  await runMigration();
  const matches = statements.filter((sql) => sql.includes(index));
  expect(matches).toHaveLength(1);
  return matches[0];
}

it('serializes the inbox index in one PostgreSQL transaction and leaves PGlite unchanged', async () => {
  const external = createLocalHost({ ...cfg, databaseUrl: 'postgresql://localhost/test' });
  const embedded = await createEmbeddedHost(cfg);
  try {
    expect(await indexStatement(embedded.host)).toMatch(/^\s*CREATE UNIQUE INDEX/i);
    expect(await indexStatement(external.host)).toMatch(/^\s*DO\b.*pg_advisory_xact_lock\(.*CREATE UNIQUE INDEX/is);
  } finally {
    await embedded.db.close();
    await external.pool.end();
  }
}, 30_000);

// TANGU_TEST_POSTGRES_URL 指向测试库。先不提交第一份索引，等第二个会话确实在等它，再放行。
const databaseUrl = process.env.TANGU_TEST_POSTGRES_URL;
it.runIf(databaseUrl)('both external PostgreSQL sessions finish the first inbox index migration', async () => {
  const { host, pool } = createLocalHost({ ...cfg, databaseUrl: databaseUrl! });
  const sql = await indexStatement(host);
  const schema = 'inbox_' + randomUUID().replaceAll('-', '');
  const a = await pool.connect();
  const b = await pool.connect();
  let inTransaction = false;
  try {
    await a.query(`CREATE SCHEMA ${schema}`);
    await a.query(`CREATE TABLE ${schema}.inbox_messages (user_id text, sender_kind text, sender_id text, idempotency_key text)`);
    await a.query(`BEGIN; SET LOCAL search_path TO ${schema}`);
    inTransaction = true;
    await b.query(`SET search_path TO ${schema}`);
    const pid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await a.query(sql);
    const second = b.query(sql).catch((error: Error) => error);
    await vi.waitFor(async () => {
      const r = await a.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting', [pid]);
      expect(r.rows[0].waiting).toBe(true);
    });
    await a.query('COMMIT');
    inTransaction = false;
    const result = await second;
    if (result instanceof Error) throw result;
    const r = await b.query('SELECT indexname FROM pg_indexes WHERE schemaname = $1', [schema]);
    expect(r.rows).toEqual([{ indexname: index }]);
  } finally {
    if (inTransaction) await a.query('ROLLBACK');
    await a.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    a.release();
    b.release();
    await pool.end();
  }
});
