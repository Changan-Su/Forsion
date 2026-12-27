import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { readDiagnosticsSummary, type DiagnosticsQuery } from '../services/diagnosticsSummary.js';
import router from './remote.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const ACCOUNT = 'account-for-fixture';
const owner = createHash('sha256').update(ACCOUNT).digest('hex');

type Row = Record<string, unknown>;

let db: Database.Database;
let queryCounts: Record<string, number>;

function makeDb(): Database.Database {
  const value = new Database(':memory:');
  value.exec(`
    CREATE TABLE chat_sessions (
      id TEXT PRIMARY KEY, kind TEXT, parent_session_id TEXT, app_id TEXT, model_id TEXT,
      archived INTEGER, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE chat_messages (
      id TEXT PRIMARY KEY, session_id TEXT, role TEXT, timestamp INTEGER, model_id TEXT,
      is_error INTEGER, tool_calls TEXT, tool_results TEXT, attachments TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY, session_id TEXT, app_id TEXT, status TEXT, current_step INTEGER,
      model_id TEXT, error TEXT, tokens_total INTEGER, input TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE agent_run_events (
      run_id TEXT, seq INTEGER, type TEXT, payload TEXT, created_at TEXT
    );
    CREATE TABLE special_agent_log (
      id TEXT PRIMARY KEY, agent TEXT, action TEXT, detail TEXT, session_ref TEXT, created_at TEXT
    );
    CREATE TABLE telemetry_ledger (
      day TEXT, event TEXT, dim TEXT, field TEXT, n INTEGER
    );
  `);
  value.prepare(`INSERT INTO chat_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'session-1', 'user', null, 'tangu', 'codex/gpt-6-luna', 0, '2026-12-20 10:00:00', '2026-12-27 10:00:00',
  );
  value.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'message-1', 'session-1', 'user', Date.parse('2026-12-27T09:00:00Z'), 'codex/gpt-6-luna', 0,
    JSON.stringify([{ function: { name: 'read_file', arguments: '{"path":"Notes"}' } }]), 'result text', JSON.stringify([{}]),
    '2026-12-27 09:00:00', '2026-12-27 09:01:00',
  );
  value.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'message-2', 'session-1', 'assistant', Date.parse('2026-12-27T09:02:00Z'), 'codex/gpt-6-luna', 1,
    '[]', 'second result', '[]', '2026-12-27 09:02:00', '2026-12-27 09:03:00',
  );
  value.prepare(`INSERT INTO chat_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'session-muse', 'muse', null, 'tangu', 'codex/gpt-6-luna', 0, '2026-12-26 10:00:00', '2026-12-27 08:00:00',
  );
  value.prepare(`INSERT INTO agent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'run-1', 'session-1', 'tangu', 'done', 4, 'codex/gpt-6-luna', null, 321,
    JSON.stringify({}), '2026-12-27 09:00:00', '2026-12-27 09:05:00',
  );
  value.prepare(`INSERT INTO agent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'run-muse', 'session-muse', 'tangu', 'failed', 2, 'codex/gpt-6-luna', 'timeout while waiting', 100,
    JSON.stringify({ background: 'muse', museOwner: owner, museTrigger: 'rule:private-name' }), '2026-12-27 07:00:00', '2026-12-27 07:02:00',
  );
  const event = value.prepare(`INSERT INTO agent_run_events VALUES (?, ?, ?, ?, ?)`);
  event.run('run-1', 1, 'usage', JSON.stringify({ prompt: 20, completion: 8, cached: 4, reasoningTokens: 2, llmMs: 30, ttftMs: 5, requestBytes: 200 }), '2026-12-27 09:01:00');
  event.run('run-1', 2, 'tool_call', JSON.stringify({ id: 'call-1', name: 'read_file', source: 'builtin' }), '2026-12-27 09:02:00');
  event.run('run-1', 3, 'tool_result', JSON.stringify({ id: 'call-1', name: 'read_file', source: 'builtin', isError: false, elapsedMs: 12 }), '2026-12-27 09:03:00');
  event.run('run-1', 4, 'status', JSON.stringify({ phase: 'llm_retry' }), '2026-12-27 09:04:00');
  event.run('run-1', 5, 'error', JSON.stringify({ error: 'hidden error text' }), '2026-12-27 09:04:30');
  event.run('run-muse', 1, 'usage', JSON.stringify({ prompt: 10, completion: 3, cached: 2, phase: 'muse-keepalive' }), '2026-12-27 07:01:00');
  event.run('run-muse', 2, 'approval_request', JSON.stringify({ approvalId: 'approval-1', name: 'read_file', reason: { kind: 'mode', mode: 'readonly' } }), '2026-12-27 07:01:10');
  event.run('run-muse', 3, 'approval_result', JSON.stringify({ approvalId: 'approval-1', action: 'approve', by: { via: 'local' } }), '2026-12-27 07:01:20');
  const log = value.prepare(`INSERT INTO special_agent_log VALUES (?, ?, ?, ?, ?, ?)`);
  log.run('log-1', 'historian', 'memory_added', 'private detail', 'session-1', '2026-12-27 06:00:00');
  log.run('log-2', 'historian', 'log_appended', 'private detail', 'session-1', '2026-12-27 06:01:00');
  log.run('log-3', 'historian', 'logXappended', 'must not match', 'session-1', '2026-12-27 06:02:00');
  const ledger = value.prepare(`INSERT INTO telemetry_ledger VALUES (?, ?, ?, ?, ?)`);
  ledger.run('2026-12-26', 'daily_muse', '', 'cyclesDone', 3);
  ledger.run('2026-12-26', 'daily_muse_card', 'feature', 'created', 2);
  ledger.run('2026-12-26', 'daily_memory', 'custom', 'addAgent', 1);
  ledger.run('2026-12-26', 'daily_memory', 'invalid-role', 'addAgent', 99);
  ledger.run('2026-12-26', 'other_event', '', 'cyclesDone', 99);
  return value;
}

function queryFor(value: Database.Database): DiagnosticsQuery {
  return async <T = Row[]>(sql: string, params: unknown[] = []): Promise<T> => {
    for (const match of sql.matchAll(/(?:FROM|JOIN)\s+([a-z_]+)/ig)) {
      const table = match[1];
      queryCounts[table] = (queryCounts[table] ?? 0) + 1;
    }
    const statement = value.prepare(sql);
    return (statement.reader ? statement.all(...params) : statement.run(...params)) as T;
  };
}

function legacySessionCounts(value: Database.Database): Row {
  const rows = value.prepare(`
    SELECT s.id, s.kind, s.parent_session_id, s.app_id, s.model_id, s.archived, s.created_at, s.updated_at,
           MAX(m.updated_at) AS changed_at
      FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
     WHERE s.kind IN ('user', 'teamwork', 'discussion', 'delegate')
       AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
     GROUP BY s.id ORDER BY changed_at DESC, s.id
  `).all('2026-12-20 12:00:00', '2026-12-27 12:00:00', Date.parse('2026-12-20T12:00:00Z')) as Row[];
  const sessions = rows.map((row) => {
    const messages = value.prepare(`
      SELECT m.is_error, m.tool_calls, length(m.tool_results) AS tool_result_chars, m.attachments
        FROM chat_messages m WHERE m.session_id = ?
         AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
    `).all(row.id, '2026-12-20 12:00:00', '2026-12-27 12:00:00', Date.parse('2026-12-20T12:00:00Z')) as Row[];
    return {
      id: row.id,
      kind: row.kind,
      ...(row.parent_session_id ? { parent: row.parent_session_id } : {}),
      ...(row.app_id ? { app: row.app_id } : {}),
      ...(typeof row.model_id === 'string' ? { model: row.model_id.split('/').pop() } : {}),
      archived: row.archived === 1,
      createdAt: new Date(`${String(row.created_at).replace(' ', 'T')}Z`).toISOString(),
      updatedAt: new Date(`${String(row.updated_at).replace(' ', 'T')}Z`).toISOString(),
      changedAt: new Date(`${String(row.changed_at).replace(' ', 'T')}Z`).toISOString(),
      messageCount: messages.length,
      errorCount: messages.filter((m) => m.is_error === 1).length,
      toolCallCount: messages.reduce((n, m) => n + JSON.parse(String(m.tool_calls || '[]')).length, 0),
      toolArgChars: messages.reduce((n, m) => n + JSON.parse(String(m.tool_calls || '[]')).reduce((s: number, c: any) => s + String(c?.function?.arguments ?? c?.arguments ?? '').length, 0), 0),
      toolResultChars: messages.reduce((n, m) => n + Number(m.tool_result_chars || 0), 0),
      attachmentCount: messages.reduce((n, m) => n + JSON.parse(String(m.attachments || '[]')).length, 0),
    };
  });
  return { sessions };
}

function setupHost(): void {
  queryCounts = {};
  configureTangu({
    host: {
      query: queryFor(db),
      getDbType: () => 'sqlite',
      getNowSql: () => 'CURRENT_TIMESTAMP',
      getDateSql: (column: string) => `date(${column})`,
      getDateSubSql: () => `date('now')`,
      authMiddleware: (req: any, res: any, next: () => void) => {
        if (req.headers.authorization !== 'Bearer engine-token') {
          res.status(401).json({ detail: 'Unauthorized' });
          return;
        }
        req.user = { userId: 'local-user' };
        next();
      },
      adminMiddleware: (_req: any, _res: any, next: () => void) => next(),
      log: () => {}, warn: () => {}, error: () => {},
    } as any,
    profile: createTanguProfile({ sandboxMode: 'none' }),
    brain: {} as any,
    billing: {} as any,
  } as any);
}

beforeEach(() => {
  db = makeDb();
  setupHost();
});

afterEach(() => db.close());

describe('diagnostics summary aggregation', () => {
  it('keeps the old SQL aggregates while excluding正文、路径和错误正文', async () => {
    const result = await readDiagnosticsSummary({
      now: NOW,
      sessionsSince: '2026-12-20 12:00:00',
      runsSince: '2026-12-20 12:00:00',
      until: '2026-12-27 12:00:00',
      ledgerAfter: '2026-12-20',
      ledgerBefore: '2026-12-27',
      runCursorAt: '2026-12-27 06:00:00',
      runBefore: '2026-12-27 12:00:00',
      accountId: ACCOUNT,
    }, queryFor(db));
    expect(result.version).toBe(1);
    expect(result.sessions).toEqual(legacySessionCounts(db));
    expect(result.sessions).not.toHaveProperty('sessions.0.messages');
    expect(result.runs).toMatchObject({
      cursor: { at: '2026-12-27 09:05:00', id: 'run-1' },
      runs: expect.arrayContaining([
        expect.objectContaining({
          id: 'run-1', session: 'session-1', kind: 'user', app: 'tangu', model: 'gpt-6-luna', status: 'done',
          steps: 4, tokens: 321, retries: 1, llmCalls: 1, prompt: 20, completion: 8, cached: 4,
          reasoning: 2, llmMs: 30, ttftMaxMs: 5, requestMaxBytes: 200, errorCount: 1,
          outcome: 'done', durationMs: 300000, tools: [{ name: 'read_file', n: 1, errors: 0, ms: 12, maxMs: 12 }],
        }),
        expect.objectContaining({
          id: 'run-muse', errorClass: 'timeout', outcome: 'error',
          muse: { trigger: 'rule', run: { calls: 0, input: 0, output: 0, reportedInput: 0, cached: 0 }, keepalive: { calls: 1, input: 10, output: 3, reportedInput: 10, cached: 2 } },
        }),
      ]),
      events: expect.arrayContaining([
        expect.objectContaining({ event: 'agent_run', props: expect.objectContaining({ mode: 'chat', llmCalls: 1, tokensIn: 20, tokensOut: 8, tokensCached: 4, retries: 1, outcome: 'done' }) }),
        expect.objectContaining({ event: 'tool_call', props: expect.objectContaining({ tool: 'read_file', toolSource: 'builtin', calls: 1, failures: 0, totalMs: 12, maxMs: 12 }) }),
      ]),
    });
    expect(result.runs).not.toEqual(expect.objectContaining({ error: expect.anything(), input: expect.anything() }));
    expect(result.memory).toEqual({ activity: [
      { at: expect.any(String), agent: 'historian', action: 'log_appended', session: 'session-1' },
      { at: expect.any(String), agent: 'historian', action: 'memory_added', session: 'session-1' },
    ] });
    expect(result.ledger).toEqual({ complete: true, days: [{ day: '2026-12-26', entries: [
      { event: 'daily_memory', dim: 'custom', field: 'addAgent', n: 1 },
      { event: 'daily_muse', field: 'cyclesDone', n: 3 },
      { event: 'daily_muse_card', dim: 'feature', field: 'created', n: 2 },
    ] }] });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('private detail');
    expect(serialized).not.toContain('hidden error text');
    expect(serialized).not.toContain('Notes');
  });

  it('runs a constant number of queries per table and honors section selection', async () => {
    const runQuery = queryFor(db);
    await readDiagnosticsSummary({ now: NOW, sessionsSince: '2026-12-20 12:00:00', runsSince: '2026-12-20 12:00:00', until: '2026-12-27 12:00:00', ledgerAfter: '2026-12-20', ledgerBefore: '2026-12-27' }, runQuery);
    expect(queryCounts).toEqual(expect.objectContaining({ chat_messages: 1, chat_sessions: 2, agent_runs: 1, agent_run_events: 1, special_agent_log: 1, telemetry_ledger: 1 }));
    const first = { ...queryCounts };
    db.prepare(`INSERT INTO chat_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('session-2', 'user', null, 'tangu', 'model', 0, '2026-12-26 10:00:00', '2026-12-27 11:00:00');
    db.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('message-3', 'session-2', 'user', Date.parse('2026-12-27T11:00:00Z'), 'model', 0, '[]', '', '[]', '2026-12-27 11:00:00', '2026-12-27 11:00:00');
    queryCounts = {};
    await readDiagnosticsSummary({ now: NOW, sections: ['sessions'] as const, sessionsSince: '2026-12-20 12:00:00', until: '2026-12-27 12:00:00' }, runQuery);
    expect(queryCounts).toEqual({ chat_messages: 1, chat_sessions: 1 });
    expect(first.chat_messages).toBe(1);
    expect(first.agent_run_events).toBe(1);
  });

  it('marks only the failed section and never turns a read failure into zeroes', async () => {
    const runQuery: DiagnosticsQuery = async <T = Row[]>(sql: string, params?: unknown[]) => {
      if (/special_agent_log/i.test(sql)) throw new Error('unreadable');
      const query = queryFor(db);
      return query<T>(sql, params);
    };
    const result = await readDiagnosticsSummary({ now: NOW, sections: ['sessions', 'memory'] as const, sessionsSince: '2026-12-20 12:00:00', runsSince: '2026-12-20 12:00:00', until: '2026-12-27 12:00:00' }, runQuery);
    expect(result.sessions).toMatchObject({ sessions: [expect.objectContaining({ id: 'session-1', messageCount: 2 })] });
    expect(result.memory).toEqual({ error: { code: 'READ_FAILED' } });
  });
});

function invoke(request: { headers?: Record<string, string>; remoteAddress?: string; query?: Record<string, unknown> } = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = {
      method: 'GET', url: '/agent/diagnostics/summary', body: {}, query: request.query ?? {},
      headers: request.headers ?? {}, socket: { remoteAddress: request.remoteAddress ?? '127.0.0.1' },
      on: vi.fn(),
    };
    const res = {
      status(code: number) { status = code; return this; },
      json(body: unknown) { resolve({ status, body }); },
    };
    router(req as any, res as any, reject);
  });
}

describe('diagnostics summary route boundary', () => {
  it('requires the engine bearer token and rejects LAN, remote, and embedded origins', async () => {
    expect((await invoke()).status).toBe(401);
    const auth = { authorization: 'Bearer engine-token' };
    expect((await invoke({ headers: auth, remoteAddress: '192.168.1.8' })).status).toBe(403);
    expect((await invoke({ headers: { ...auth, 'x-forsion-remote': 'lan' } })).status).toBe(403);
    expect((await invoke({ headers: { ...auth, 'x-forsion-remote': 'tunnel' } })).status).toBe(403);
    expect((await invoke({ headers: { ...auth, origin: 'https://embedded.example' } })).status).toBe(403);
  });

  it('allows only a loopback bearer request and can select sections', async () => {
    const result = await invoke({ headers: { authorization: 'Bearer engine-token' }, query: { sections: 'ledger' } });
    expect(result.status).toBe(200);
    expect(result.body.version).toBe(1);
    expect(result.body.ledger).toBeDefined();
    expect(result.body.sessions).toBeUndefined();
    expect(result.body.runs).toBeUndefined();
    expect(result.body.memory).toBeUndefined();
  });
});
