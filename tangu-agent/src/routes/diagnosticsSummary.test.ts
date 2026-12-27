import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { readDiagnosticsSummary, type DiagnosticsQuery } from '../services/diagnosticsSummary.js';
import router from './remote.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const HORIZON = '2026-12-21 00:00:00';
const SINCE = '2026-12-20 12:00:00';
const UNTIL = '2026-12-27 12:00:00';
const ACCOUNT = 'account-for-fixture';
const OWNER = createHash('sha256').update(ACCOUNT).digest('hex');
type Row = Record<string, any>;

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
    JSON.stringify([{ function: { name: 'read_file', arguments: '{"path":"Notes"}' }, arguments: 'ignore-this' }]), 'result text', JSON.stringify([{}]),
    '2026-12-27 09:00:00', '2026-12-27 09:01:00',
  );
  value.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'message-2', 'session-1', 'assistant', Date.parse('2026-12-27T09:02:00Z'), 'codex/gpt-6-luna', 1,
    '[]', 'second result', '[]', '2026-12-27 09:02:00', '2026-12-27 09:03:00',
  );
  value.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'message-top-level-arguments', 'session-1', 'assistant', Date.parse('2026-12-27T09:03:30Z'), 'codex/gpt-6-luna', 0,
    JSON.stringify([{ arguments: 'ignore-this-too' }]), 'third result', '[]', '2026-12-27 09:03:30', '2026-12-27 09:03:31',
  );
  value.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'message-old-timestamp', 'session-1', 'assistant', Date.parse('2026-12-20T11:00:00Z'), 'codex/gpt-6-luna', 0,
    '[]', 'old timestamp', '[]', '2026-12-20 11:00:00', '2026-12-27 09:04:00',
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
    JSON.stringify({ background: 'muse', museOwner: OWNER, museTrigger: 'rule:private-name' }), '2026-12-27 07:00:00', '2026-12-27 07:02:00',
  );
  value.prepare(`INSERT INTO agent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'run-cu', 'session-1', 'tangu', 'done', 1, 'codex/gpt-6-luna', null, 1,
    JSON.stringify({}), '2026-12-27 08:00:00', '2026-12-27 08:01:00',
  );
  const event = value.prepare(`INSERT INTO agent_run_events VALUES (?, ?, ?, ?, ?)`);
  event.run('run-1', 1, 'usage', JSON.stringify({ prompt: 20, completion: 8, cached: 4, reasoningTokens: 2, llmMs: 30, ttftMs: 5, requestBytes: 200 }), '2026-12-27 09:01:00');
  event.run('run-1', 2, 'tool_call', JSON.stringify({ id: 'call-1', name: 'read_file', source: 'builtin' }), '2026-12-27 09:02:00');
  event.run('run-1', 3, 'tool_result', JSON.stringify({ id: 'call-1', name: 'read_file', source: 'builtin', isError: false, elapsedMs: 12 }), '2026-12-27 09:03:00');
  event.run('run-1', 4, 'status', JSON.stringify({ phase: 'llm_retry' }), '2026-12-27 09:04:00');
  event.run('run-1', 5, 'status', JSON.stringify({ phase: 'context_info', telemetry: { agentRole: 'xyra', recallEntries: 2, recallHistory: 3, recallTruncated: false }, sections: [{ k: 'memory', tokens: 4 }] }), '2026-12-27 09:04:10');
  event.run('run-1', 6, 'status', JSON.stringify({ phase: 'context_info', telemetry: { agentRole: 'muse', recallEntries: 99 }, sections: [{ k: 'memory', tokens: 99 }] }), '2026-12-27 09:04:20');
  event.run('run-1', 7, 'error', JSON.stringify({ error: 'hidden error text' }), '2026-12-27 09:04:30');
  event.run('run-muse', 1, 'usage', JSON.stringify({ prompt: 10, completion: 3, cached: 2, phase: 'muse-keepalive' }), '2026-12-27 07:01:00');
  event.run('run-muse', 2, 'approval_request', JSON.stringify({ approvalId: 'approval-1', name: 'read_file', reason: { kind: 'mode', mode: 'readonly' } }), '2026-12-27 07:01:10');
  event.run('run-muse', 3, 'approval_result', JSON.stringify({ approvalId: 'approval-1', action: 'approve', by: { via: 'local' } }), '2026-12-27 07:01:20');
  event.run('run-cu', 1, 'tool_call', JSON.stringify({ id: 'cu-1', name: 'act_ui', source: 'plugin', pluginId: 'computer-use' }), '2026-12-27 08:00:10');
  event.run('run-cu', 2, 'tool_result', JSON.stringify({ id: 'cu-1', name: 'act_ui', source: 'plugin', pluginId: 'computer-use', parked: false, metadata: { computerUse: { version: 1, outcome: 'confirmed', reason: 'policy' } } }), '2026-12-27 08:00:20');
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

function oldSessions(value: Database.Database): Row {
  const rows = value.prepare(`
    SELECT s.id, s.kind, s.parent_session_id, s.app_id, s.model_id, s.archived, s.created_at, s.updated_at,
           MAX(m.updated_at) AS changed_at
      FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
     WHERE s.kind IN ('user', 'teamwork', 'discussion', 'delegate')
       AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
     GROUP BY s.id ORDER BY changed_at DESC, s.id
  `).all(SINCE, UNTIL, Date.parse(`${HORIZON.replace(' ', 'T')}Z`)) as Row[];
  return { sessions: rows.map((row) => {
    const messages = value.prepare(`
      SELECT m.is_error, m.tool_calls, length(m.tool_results) AS tool_result_chars, m.attachments
        FROM chat_messages m WHERE m.session_id = ?
         AND m.updated_at >= ? AND m.updated_at < ? AND m.timestamp >= ?
    `).all(row.id, SINCE, UNTIL, Date.parse(`${HORIZON.replace(' ', 'T')}Z`)) as Row[];
    return {
      id: row.id,
      kind: row.kind,
      ...(row.parent_session_id ? { parent: row.parent_session_id } : {}),
      ...(row.app_id ? { app: row.app_id } : {}),
      ...(typeof row.model_id === 'string' ? { model: row.model_id } : {}),
      ...(row.archived ? { archived: true } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: messages.length,
      toolCallCount: messages.reduce((n, m) => n + JSON.parse(String(m.tool_calls || '[]')).length, 0),
      toolArgChars: messages.reduce((n, m) => n + JSON.parse(String(m.tool_calls || '[]')).reduce((s: number, c: any) => s + String(c?.function?.arguments ?? '').length, 0), 0),
      toolResultChars: messages.reduce((n, m) => n + Number(m.tool_result_chars || 0), 0),
      attachmentCount: messages.reduce((n, m) => n + JSON.parse(String(m.attachments || '[]')).length, 0),
    };
  }) };
}

function oldRunRows(value: Database.Database): Row[] {
  return value.prepare(`
    SELECT r.id, r.session_id, r.app_id, r.status, r.current_step, r.model_id,
           substr(r.error, 1, 2000) AS error, r.tokens_total, r.created_at, r.updated_at, s.kind,
           CASE WHEN s.kind = 'muse' AND json_valid(r.input) THEN
             CASE WHEN json_extract(r.input, '$.background') = 'muse' THEN substr(COALESCE(json_extract(r.input, '$.museTrigger'), ''), 1, 11) END
           END AS muse_trigger
      FROM agent_runs r LEFT JOIN chat_sessions s ON s.id = r.session_id
     WHERE r.updated_at >= ? AND r.updated_at < ?
       AND (COALESCE(s.kind, '') <> 'muse' OR CASE WHEN json_valid(r.input) THEN json_extract(r.input, '$.museOwner') = ? ELSE 0 END)
     ORDER BY r.updated_at DESC, r.id
  `).all(HORIZON, UNTIL, OWNER) as Row[];
}

function oldRunContract(value: Database.Database): Row[] {
  return oldRunRows(value).map((row) => {
    const events = value.prepare(`
      SELECT e.type, e.seq, json_extract(e.payload, '$.name') AS name, json_extract(e.payload, '$.isError') AS failed,
             json_extract(e.payload, '$.elapsedMs') AS ms, json_extract(e.payload, '$.prompt') AS prompt,
             json_extract(e.payload, '$.completion') AS completion, json_extract(e.payload, '$.cached') AS cached,
             json_extract(e.payload, '$.reasoningTokens') AS reasoning, json_extract(e.payload, '$.llmMs') AS llm_ms,
             json_extract(e.payload, '$.ttftMs') AS ttft_ms, json_extract(e.payload, '$.requestBytes') AS request_bytes,
             json_extract(e.payload, '$.phase') AS phase
        FROM agent_run_events e
       WHERE e.run_id = ? AND e.type IN ('usage', 'tool_result', 'error', 'status') AND json_valid(e.payload)
       ORDER BY e.seq
    `).all(row.id) as Row[];
    const usage = { llmCalls: 0, prompt: 0, completion: 0, cached: 0, reasoning: 0, llmMs: 0, ttftMaxMs: 0, requestMaxBytes: 0 };
    const tools = new Map<string, Row>();
    let retries = 0;
    for (const event of events) {
      const n = (v: unknown) => typeof v === 'number' && v > 0 ? v : 0;
      if (event.type === 'usage') {
        usage.llmCalls++;
        usage.prompt += n(event.prompt); usage.completion += n(event.completion); usage.cached += n(event.cached);
        usage.reasoning += n(event.reasoning); usage.llmMs += n(event.llm_ms); usage.ttftMaxMs = Math.max(usage.ttftMaxMs, n(event.ttft_ms));
        usage.requestMaxBytes = Math.max(usage.requestMaxBytes, n(event.request_bytes));
      } else if (event.type === 'tool_result') {
        const tool = tools.get(String(event.name)) ?? { name: String(event.name), n: 0, errors: 0, ms: 0, maxMs: 0 };
        tool.n++;
        if (event.failed) tool.errors++;
        tool.ms += n(event.ms); tool.maxMs = Math.max(tool.maxMs, n(event.ms));
        tools.set(String(event.name), tool);
      } else if (event.phase === 'llm_retry') retries++;
    }
    const out: Row = {
      id: row.id, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
      steps: Number(row.current_step) || 0, tokens: Number(row.tokens_total) || 0, retries, ...usage, tools: [...tools.values()],
    };
    if (row.session_id) out.session = row.session_id;
    if (row.kind && ['user', 'teamwork', 'discussion', 'delegate', 'muse', 'historian', 'subagent'].includes(row.kind)) out.kind = row.kind;
    if (row.app_id) out.app = row.app_id;
    if (row.model_id) out.model = row.model_id;
    if (row.kind === 'muse' && typeof row.muse_trigger === 'string') {
      const muse = { calls: 0, input: 0, output: 0, reportedInput: 0, cached: 0 };
      for (const event of events.filter((item) => item.type === 'usage' && item.phase === 'muse-keepalive')) {
        muse.calls++; muse.input += Number(event.prompt) || 0; muse.output += Number(event.completion) || 0; muse.reportedInput += Number(event.prompt) || 0; muse.cached += Number(event.cached) || 0;
      }
      out.muse = { trigger: row.muse_trigger.split(':')[0], run: { calls: 0, input: 0, output: 0, reportedInput: 0, cached: 0 }, keepalive: muse };
    }
    const computerUse = value.prepare(`
      SELECT json_extract(payload, '$.metadata.computerUse.outcome') AS outcome,
             json_extract(payload, '$.metadata.computerUse.reason') AS reason
        FROM agent_run_events
       WHERE run_id = ? AND type = 'tool_result' AND json_valid(payload)
         AND json_extract(payload, '$.source') = 'plugin'
         AND json_extract(payload, '$.pluginId') = 'computer-use'
         AND json_extract(payload, '$.name') = 'act_ui'
         AND json_extract(payload, '$.parked') = 0
         AND json_extract(payload, '$.metadata.computerUse.version') = 1
    `).all(row.id) as Row[];
    if (computerUse.length) out.computerUse = {
      version: 1,
      outcomes: Object.fromEntries(computerUse.map((item) => [item.outcome, computerUse.filter((x) => x.outcome === item.outcome).length]).filter(([key], index, list) => list.findIndex(([other]) => other === key) === index)),
      reasons: Object.fromEntries(computerUse.map((item) => [item.reason, computerUse.filter((x) => x.reason === item.reason).length]).filter(([key], index, list) => list.findIndex(([other]) => other === key) === index)),
    };
    return out;
  });
}

function oldTelemetryEvents(value: Database.Database): Row[] {
  const result: Row[] = [];
  const mode = (kind: string) => ({ user: 'chat', teamwork: 'team', discussion: 'team', delegate: 'delegate', muse: 'muse' } as Row)[kind] ?? 'other';
  const outcome = (status: string) => status === 'done' ? 'done' : status === 'failed' ? 'error' : status === 'aborted' ? 'aborted' : 'other';
  for (const run of oldRunRows(value)) {
    const rows = value.prepare(`
      SELECT e.type, json_extract(e.payload, '$.id') AS id, json_extract(e.payload, '$.name') AS name,
             json_extract(e.payload, '$.source') AS source, json_extract(e.payload, '$.isError') AS failed,
             json_extract(e.payload, '$.elapsedMs') AS ms, json_extract(e.payload, '$.prompt') AS prompt,
             json_extract(e.payload, '$.completion') AS completion, json_extract(e.payload, '$.cached') AS cached,
             json_extract(e.payload, '$.phase') AS phase, json_extract(e.payload, '$.approvalId') AS approval_id,
             json_extract(e.payload, '$.reason.kind') AS reason_kind, json_extract(e.payload, '$.reason.mode') AS reason_mode,
             json_extract(e.payload, '$.action') AS action, json_extract(e.payload, '$.by.via') AS via, e.created_at AS at
        FROM agent_run_events e
       WHERE e.run_id = ? AND e.type IN ('usage', 'tool_call', 'tool_result', 'status', 'approval_request', 'approval_result') AND json_valid(e.payload)
       ORDER BY e.seq
    `).all(run.id) as Row[];
    const usage = { llmCalls: 0, tokensIn: 0, tokensOut: 0, tokensCached: 0, retries: 0 };
    const sourceByCall = new Map<string, string>();
    const tools = new Map<string, Row>();
    const asks = new Map<string, { reasonKind: string; mode: string; at: number }>();
    const answers = new Map<string, { action?: string; via?: string; at: number }>();
    for (const event of rows) {
      if ((event.type === 'tool_call' || event.type === 'tool_result') && typeof event.id === 'string' && event.source != null) sourceByCall.set(event.id, event.source);
      if (event.type === 'usage') {
        usage.llmCalls++; usage.tokensIn += Number(event.prompt) || 0; usage.tokensOut += Number(event.completion) || 0; usage.tokensCached += Number(event.cached) || 0;
      } else if (event.type === 'tool_result' && typeof event.name === 'string') {
        const publicName = event.source === 'plugin' ? 'plugin' : event.source === 'mcp' || event.name.startsWith('mcp__') ? 'mcp' : event.name;
        const tool = tools.get(publicName) ?? { tool: publicName, toolSource: event.source ?? 'other', calls: 0, failures: 0, totalMs: 0, maxMs: 0 };
        tool.calls++; if (event.failed) tool.failures++; tool.totalMs += Number(event.ms) || 0; tool.maxMs = Math.max(tool.maxMs, Number(event.ms) || 0); tools.set(publicName, tool);
      } else if (event.type === 'status' && event.phase === 'llm_retry') usage.retries++;
      else if (event.type === 'approval_request') asks.set(String(event.approval_id), { reasonKind: ['custom-ask', 'escalate', 'mode', 'protected', 'control', 'always'].includes(event.reason_kind) ? event.reason_kind : 'other', mode: ['readonly', 'auto-edit', 'full-auto', 'custom'].includes(event.reason_mode) ? event.reason_mode : 'other', at: Date.parse(`${String(event.at).replace(' ', 'T')}Z`) });
      else if (event.type === 'approval_result') answers.set(String(event.approval_id), { action: event.action, via: event.via, at: Date.parse(`${String(event.at).replace(' ', 'T')}Z`) });
    }
    const ts = new Date(Date.parse(`${String(run.updated_at).replace(' ', 'T')}Z`)).toISOString();
    const props: Row = {
      modelId: run.model_id, providerKind: String(run.model_id).startsWith('codex/') ? 'codex' : 'byok', mode: mode(run.kind), steps: Number(run.current_step) || 0,
      ...usage, durationMs: Date.parse(`${String(run.updated_at).replace(' ', 'T')}Z`) - Date.parse(`${String(run.created_at).replace(' ', 'T')}Z`), outcome: outcome(run.status),
    };
    if (run.status !== 'done' && String(run.error).toLowerCase().includes('timeout')) props.errorClass = 'timeout';
    const context = value.prepare(`
      SELECT json_extract(payload, '$.telemetry.agentRole') AS agent_role, json_extract(payload, '$.telemetry.recallEntries') AS recall_entries,
             json_extract(payload, '$.telemetry.recallHistory') AS recall_history, json_extract(payload, '$.telemetry.recallTruncated') AS recall_truncated,
             json_type(payload, '$.sections') AS sections_type,
             (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'memory') AS memory_tokens,
             (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'human') AS human_tokens,
             (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'profile') AS profile_tokens,
             (SELECT total(json_extract(s.value, '$.tokens')) FROM json_each(payload, '$.sections') s WHERE json_extract(s.value, '$.k') = 'project') AS project_tokens
        FROM agent_run_events WHERE run_id = ? AND type = 'status' AND json_valid(payload) AND json_extract(payload, '$.phase') = 'context_info'
       ORDER BY seq LIMIT 1
    `).get(run.id) as Row | undefined;
    if (context) {
      if (context.agent_role) props.agentRole = context.agent_role;
      if (context.recall_entries != null) props.recallEntries = context.recall_entries;
      if (context.recall_history != null) props.recallHistory = context.recall_history;
      if (context.recall_truncated != null) props.recallTruncated = context.recall_truncated === 1;
      if (context.sections_type === 'array') {
        props.memoryTokens = context.memory_tokens || 0; props.humanTokens = context.human_tokens || 0; props.profileTokens = context.profile_tokens || 0; props.projectTokens = context.project_tokens || 0;
      }
    }
    result.push({ event: 'agent_run', ts, props });
    for (const tool of tools.values()) result.push({ event: 'tool_call', ts, props: { ...tool, runOutcome: outcome(run.status) } });
    for (const [approvalId, ask] of asks) {
      const answer = answers.get(approvalId);
      result.push({ event: 'approval', ts, props: { toolSource: 'other', reasonKind: ask.reasonKind, mode: ask.mode, asked: 1, approved: answer?.action === 'approve' || answer?.action === 'approve_always' ? 1 : 0, rejected: answer?.action === 'reject' ? 1 : 0, expired: answer ? 0 : 1, decideSecTotal: answer ? Math.max(0, Math.round((answer.at - ask.at) / 1000)) : 0, remoteAnswers: answer?.via && answer.via !== 'local' ? 1 : 0 } });
    }
  }
  return result;
}

function oldMemory(value: Database.Database): Row {
  const rows = value.prepare(`
    SELECT agent, action, session_ref, created_at FROM special_agent_log
     WHERE created_at >= ? AND created_at < ?
       AND (action GLOB 'memory*' OR action GLOB 'harness*' OR action GLOB 'project_memory*' OR action GLOB 'human*' OR action GLOB 'dream*' OR action GLOB 'log_appended*')
     ORDER BY created_at DESC, rowid DESC
  `).all(HORIZON, UNTIL) as Row[];
  return { activity: rows.map((row) => ({ at: row.created_at, agent: row.agent, action: row.action, session: row.session_ref })) };
}

function oldLedger(value: Database.Database): Row {
  const rows = value.prepare(`
    SELECT day, event, dim, field, n FROM telemetry_ledger
     WHERE day > ? AND day < ? AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
       AND event IN ('daily_muse', 'daily_muse_card', 'daily_memory', 'daily_judge', 'daily_human')
     ORDER BY day, event, dim, field
  `).all('2026-12-20', '2026-12-27') as Row[];
  const allowed = new Set(['cyclesDone', 'created', 'addAgent']);
  const validDim = (row: Row) => row.event === 'daily_muse' ? row.dim === '' : row.event === 'daily_muse_card' ? row.dim === 'feature' : row.event === 'daily_memory' && row.dim === 'custom';
  return { complete: true, days: [{ day: '2026-12-26', entries: rows.filter((row) => allowed.has(row.field) && validDim(row)).map((row) => ({ event: row.event, ...(row.dim ? { dim: row.dim } : {}), field: row.field, n: row.n })) }] };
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
  it('matches the five old SQL readers field by field without returning content', async () => {
    const result = await readDiagnosticsSummary({
      now: NOW, sessionsSince: SINCE, runsSince: HORIZON, until: UNTIL, ledgerAfter: '2026-12-20', ledgerBefore: '2026-12-27',
      runCursorAt: '2026-12-06 00:00:00', runBefore: UNTIL, accountId: ACCOUNT,
    }, queryFor(db));
    expect(result.version).toBe(1);
    expect(result.sessions).toEqual(oldSessions(db));
    expect((result.runs as any).runs).toEqual(oldRunContract(db));
    expect((result.runs as any).events).toEqual(oldTelemetryEvents(db));
    expect(result.memory).toEqual(oldMemory(db));
    expect(result.ledger).toEqual(oldLedger(db));
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('private detail');
    expect(serialized).not.toContain('hidden error text');
    expect(serialized).not.toContain('Notes');
  });

  it('uses the fixed seven-day horizon and includes runs when no cursor is supplied', async () => {
    db.prepare(`INSERT INTO agent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'run-horizon', 'session-1', 'tangu', 'done', 1, 'codex/gpt-6-luna', null, 1, JSON.stringify({}), HORIZON, HORIZON,
    );
    const result = await readDiagnosticsSummary({ now: NOW, sections: ['runs'], until: UNTIL, accountId: ACCOUNT }, queryFor(db));
    const runs = (result.runs as any).runs as Row[];
    expect(runs.some((run) => run.id === 'run-1')).toBe(true);
    expect(runs.some((run) => run.id === 'run-horizon')).toBe(true);
  });

  it('marks malformed session arrays and run events as failed sections', async () => {
    db.prepare(`UPDATE chat_messages SET tool_calls = ? WHERE id = 'message-1'`).run('{bad');
    const sessionResult = await readDiagnosticsSummary({ now: NOW, sections: ['sessions'], sessionsSince: SINCE, until: UNTIL }, queryFor(db));
    expect(sessionResult.sessions).toEqual({ error: { code: 'READ_FAILED' } });

    db.prepare(`UPDATE agent_run_events SET payload = ? WHERE run_id = 'run-1' AND seq = 1`).run('{bad');
    const runResult = await readDiagnosticsSummary({ now: NOW, sections: ['runs'], runsSince: HORIZON, until: UNTIL }, queryFor(db));
    expect(runResult.runs).toEqual({ error: { code: 'READ_FAILED' } });
  });

  it('keeps computer-use counts and never overwrites the first context event', async () => {
    const result = await readDiagnosticsSummary({ now: NOW, sections: ['runs'], runsSince: HORIZON, until: UNTIL, runCursorAt: HORIZON }, queryFor(db));
    const runs = (result.runs as any).runs as Row[];
    expect(runs.find((run) => run.id === 'run-cu')?.computerUse).toEqual({ version: 1, outcomes: { confirmed: 1 }, reasons: { policy: 1 } });
    const event = ((result.runs as any).events as Row[]).find((item) => item.event === 'agent_run' && item.props.modelId === 'codex/gpt-6-luna');
    expect(event.props.agentRole).toBe('xyra');
    expect(event.props.memoryTokens).toBe(4);
  });

  it('does not return user-writable identifier shapes', async () => {
    db.prepare(`INSERT INTO chat_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'local@example.invalid', 'user', null, 'tangu', 'private:model', 0, '2026-12-27 10:00:00', '2026-12-27 10:00:00',
    );
    db.prepare(`INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'message-private-id', 'local@example.invalid', 'user', Date.parse('2026-12-27T10:00:00Z'), 'private:model', 0, '[]', '', '[]', '2026-12-27 10:00:00', '2026-12-27 10:00:00',
    );
    db.prepare(`INSERT INTO agent_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'run-private-model', 'session-1', 'tangu', 'done', 1, 'private:model', null, 1, JSON.stringify({}), '2026-12-27 10:00:00', '2026-12-27 10:01:00',
    );
    const result = await readDiagnosticsSummary({ now: NOW, until: UNTIL, accountId: ACCOUNT }, queryFor(db));
    expect(JSON.stringify(result)).not.toContain('local@example.invalid');
    expect(JSON.stringify(result)).not.toContain('private:model');
  });

  it('uses a constant number of table queries and honors section selection', async () => {
    const runQuery = queryFor(db);
    await readDiagnosticsSummary({ now: NOW, sessionsSince: SINCE, runsSince: HORIZON, until: UNTIL, ledgerAfter: '2026-12-20', ledgerBefore: '2026-12-27' }, runQuery);
    expect(queryCounts).toEqual(expect.objectContaining({ chat_messages: 1, chat_sessions: 2, agent_runs: 1, agent_run_events: 1, special_agent_log: 1, telemetry_ledger: 1 }));
    const first = { ...queryCounts };
    queryCounts = {};
    await readDiagnosticsSummary({ now: NOW, sections: ['sessions'], sessionsSince: SINCE, until: UNTIL }, runQuery);
    expect(queryCounts).toEqual({ chat_messages: 1, chat_sessions: 1 });
    expect(first.agent_run_events).toBe(1);
  });

  it('marks only the failed section and never turns a read failure into zeroes', async () => {
    const runQuery: DiagnosticsQuery = async <T = Row[]>(sql: string, params?: unknown[]) => {
      if (/special_agent_log/i.test(sql)) throw new Error('unreadable');
      return queryFor(db)<T>(sql, params);
    };
    const result = await readDiagnosticsSummary({ now: NOW, sections: ['sessions', 'memory'], sessionsSince: SINCE, until: UNTIL }, runQuery);
    expect(result.sessions).toMatchObject({ sessions: [expect.objectContaining({ id: 'session-1', messageCount: 3 })] });
    expect(result.memory).toEqual({ error: { code: 'READ_FAILED' } });
  });
});

function invoke(request: { headers?: Record<string, string>; remoteAddress?: string; query?: Record<string, unknown> } = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = {
      method: 'GET', url: '/agent/diagnostics/summary', body: {}, query: request.query ?? {},
      headers: request.headers ?? {}, socket: { remoteAddress: request.remoteAddress ?? '127.0.0.1' }, on: vi.fn(),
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

  it('accepts the returned empty run cursor when no terminal run exists', async () => {
    db.prepare(`UPDATE agent_runs SET status = 'running'`).run();
    const auth = { authorization: 'Bearer engine-token' };
    const first = await invoke({ headers: auth, query: { sections: 'runs', until: UNTIL, accountId: ACCOUNT } });
    expect(first.status).toBe(200);
    const firstRuns = first.body.runs;
    expect(firstRuns.events).toEqual([]);
    expect(firstRuns.cursor.id).toBe('');

    const second = await invoke({
      headers: auth,
      query: {
        sections: 'runs', until: UNTIL, accountId: ACCOUNT,
        runCursorAt: firstRuns.cursor.at, runCursorId: firstRuns.cursor.id,
      },
    });
    expect(second.status).toBe(200);
    expect(second.body.runs).not.toEqual({ error: { code: 'READ_FAILED' } });
    expect(second.body.runs.events).toEqual([]);
    expect(second.body.runs.cursor).toEqual(firstRuns.cursor);
  });

  it('accepts a returned terminal cursor without repeating its events or runs', async () => {
    const auth = { authorization: 'Bearer engine-token' };
    const first = await invoke({ headers: auth, query: { sections: 'runs', until: UNTIL, accountId: ACCOUNT } });
    expect(first.status).toBe(200);
    const firstRuns = first.body.runs;
    expect(firstRuns.events.length).toBeGreaterThan(0);
    const firstRunIds = firstRuns.runs.map((run: Row) => run.id);

    const second = await invoke({
      headers: auth,
      query: {
        sections: 'runs', until: UNTIL, accountId: ACCOUNT,
        runCursorAt: firstRuns.cursor.at, runCursorId: firstRuns.cursor.id,
      },
    });
    expect(second.status).toBe(200);
    expect(second.body.runs.events).toEqual([]);
    expect(second.body.runs.cursor).toEqual(firstRuns.cursor);
    expect(second.body.runs.runs.map((run: Row) => run.id)).toEqual(expect.arrayContaining(firstRunIds));
  });

  it('rejects every invalid cursor or day parameter before any table read', async () => {
    const auth = { authorization: 'Bearer engine-token' };
    const invalid = [
      ['runCursorId', 'bad/id'],
      ['runCursorAt', 'not-a-time'],
      ['runBefore', 'not-a-time'],
      ['ledgerAfter', 'not-a-day'],
      ['ledgerBefore', 'not-a-day'],
      ['museUsageAfter', 'not-a-day'],
    ] as const;
    for (const [name, value] of invalid) {
      queryCounts = {};
      const result = await invoke({ headers: auth, query: { sections: 'memory', [name]: value } });
      expect(result.status, name).toBe(400);
      expect(result.body, name).toEqual({ error: { code: 'INVALID_QUERY' } });
      expect(queryCounts, name).toEqual({});
    }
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
