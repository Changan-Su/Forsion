/**
 * 导出时间线(GET /agent/sessions/:id/timeline,「设置→高级→导出日志」与 scripts/stall-timeline.mjs 的另一个数据源)
 * 的字段裁剪:usage 必须带 phase(否则后台调用与主循环调用在导出里混成一团),cache_probe 必须有自己的 case
 * (此前落进 default 返回 {},headHash/changedSegments/probeSeq 一个都到不了导出)。
 */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { chatHistoryPage } from '../services/chatHistoryPage.js';
import { createSqlStateStore } from '../services/stateStore/sqlStateStore.js';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import * as loop from '../services/agentLoop.js';
import sessions, { timelineFields } from './sessions.js';

describe('timelineFields', () => {
  it('usage 带 phase:后台调用可与主循环调用分开', () => {
    const bg = timelineFields('usage', { prompt: 100, completion: 20, cached: 80, phase: 'compaction', ttftMs: 12, iteration: 0 });
    expect(bg.phase).toBe('compaction');
    expect(bg.prompt).toBe(100);
    // 主循环调用不带 phase:undefined,res.json 会直接丢掉这个键,不占导出体积。
    const loop = timelineFields('usage', { prompt: 100, completion: 20, cached: 80, iteration: 1 });
    expect(loop.phase).toBeUndefined();
    expect(JSON.parse(JSON.stringify(loop))).not.toHaveProperty('phase');
  });

  it('A4/C-2 仪器字段透传:cacheReported:false 与 reasoningTokens:0 都不能被当成「没这回事」', () => {
    const f = timelineFields('usage', {
      prompt: 100, completion: 20, cached: 0,
      cacheReported: false, systemBytes: 4096, toolsBytes: 0,
      headHash: 'abc123def4567890', reasoningTokens: 0,
    });
    // 「上游没报缓存」必须原样到导出:落成 undefined 就与老格式/真 0 命中混作一谈。
    expect(f.cacheReported).toBe(false);
    expect(f.reasoningTokens).toBe(0);
    expect(f.toolsBytes).toBe(0); // 末轮不发 tools 就是 0 字节,别被 `||` 吞成 undefined
    expect(f.systemBytes).toBe(4096);
    expect(f.headHash).toBe('abc123def4567890');
    // 这几个键在 JSON 里要真的在(false/0 不是「缺省」)。
    const round = JSON.parse(JSON.stringify(f));
    expect(round).toHaveProperty('cacheReported', false);
    expect(round).toHaveProperty('reasoningTokens', 0);
  });

  it('后台调用没报这些字段时,键仍是 undefined(res.json 丢掉,不占导出体积)', () => {
    const f = timelineFields('usage', { prompt: 100, completion: 20, cached: 80, phase: 'compaction' });
    expect(JSON.parse(JSON.stringify(f))).not.toHaveProperty('reasoningTokens');
    expect(JSON.parse(JSON.stringify(f))).not.toHaveProperty('cacheReported');
  });

  it('cache_probe 有自己的 case:头指纹与变化段进得了导出', () => {
    const f = timelineFields('cache_probe', {
      sessionId: 's1', runId: 'r1', iteration: 2, probeSeq: 3,
      headHash: 'abc123def4567890',
      segments: [{ name: 'tools', hash: 'ff00', bytes: 42 }],
      changedSegments: ['tail:runtime'],
      headHashSameAsAgentModel: false,
    });
    expect(f.probeSeq).toBe(3);
    expect(f.headHash).toBe('abc123def4567890');
    expect(f.changedSegments).toEqual(['tail:runtime']);
    expect(f.headHashSameAsAgentModel).toBe(false);
    // ponytail: 逐段明细不进导出(一次迭代九条),要逐段对比走 scripts/cache-hit-report.mjs。
    expect(f).not.toHaveProperty('segments');
  });

  it('approval_request 带「为什么问 / 生效档 / 哪位成员」,不带路径与参数', () => {
    const f = timelineFields('approval_request', {
      approvalId: 'a1', name: 'write_file', arguments: '{"path":"C:\\\\x"}', preview: 'write C:\\x',
      reason: { kind: 'escalate', mode: 'auto-edit' }, agentSlug: 'xie', agentName: 'Xie', messageId: 'm1', runId: 'r1',
    });
    expect(f).toEqual({ name: 'write_file', reason: 'escalate', mode: 'auto-edit', agent: 'xie' });
  });
});

describe('GET /agent/sessions', () => {
  beforeEach(async () => {
    const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: 'reader' });
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }), brain: {} as any, billing: {} as any });
    await runMigration();
    vi.spyOn(loop, 'activeSessionIds').mockReturnValue(new Set(['busy']));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function list(archived = false) {
    const route = sessions.stack.find((l: any) => l.route?.path === '/agent/sessions' && l.route.methods.get)!.route!;
    const json = vi.fn();
    await route.stack.at(-1)!.handle({ query: { archived: String(archived) }, params: {}, user: { userId: 'reader' } } as never, { json } as never, vi.fn());
    return Object.fromEntries(json.mock.calls[0][0].sessions.map((x: any) => [x.id, x]));
  }

  it('opens a local session through its own runs, including the next usage page', async () => {
    await query("INSERT INTO chat_sessions (id, user_id) VALUES ('s', 'reader'), ('other', 'reader')");
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES
      ('u', 's', 'user', 'ask', 1), ('a', 's', 'model', 'reply', 2)`);
    await query(`INSERT INTO agent_runs (id, session_id, user_id, status, assistant_message_id) VALUES
      ('r', 's', 'reader', 'done', 'a'), ('elsewhere', 'other', 'reader', 'done', 'b'),
      ('foreign', 's', 'another-account', 'running', 'c')`);
    const usage = (id: string, seq: number, payload: object) => query(
      "INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, ?, 'usage', ?)", [id, seq, JSON.stringify(payload)]);
    await usage('r', 1, { prompt: 42 });
    for (let i = 2; i <= 21; i++) await usage('r', i, { phase: 'compaction', prompt: 99 });
    await usage('elsewhere', 1, { prompt: 100 });

    const calls = vi.spyOn(deps().host, 'query').mock.calls;
    const runs = await createSqlStateStore().listActiveRunsBySession('s', 'reader');
    expect(runs.map(row => row.id)).toEqual(['r']);
    expect((await chatHistoryPage('s', 24, {})).rows.map(row => row.id)).toEqual(['u', 'a']);
    const route = sessions.stack.find((l: any) => l.route?.path === '/agent/sessions/:id/usage' && l.route.methods.get)!.route!;
    const json = vi.fn();
    await route.stack.at(-1)!.handle({ params: { id: 's' }, user: { userId: 'reader' } } as never, { json } as never, vi.fn());
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ contextTokens: 42 }));

    // Inspect the real statements. Tiny fixtures hide the cost of scanning other sessions in timing tests.
    const reads = calls.filter(([sql]) => /SELECT id, status, assistant_message_id|AS delivery FROM|e\.type = '(turn_boundary|usage)'/.test(sql));
    expect(reads).toHaveLength(5);
    for (const [sql, params] of reads) {
      const plan = await query<{ detail: string }[]>(`EXPLAIN QUERY PLAN ${sql}`, params);
      expect.soft(plan[0].detail, sql).toMatch(/SEARCH .*\(session_id=\?/);
      if (sql.includes('agent_run_events')) expect.soft(plan[1].detail, sql).toMatch(/SEARCH .*\(run_id=\? AND type=\?/);
    }
  });

  it('tags only the requested run’s reply and steers, scoped to the session and account', async () => {
    await query("INSERT INTO chat_sessions (id, user_id) VALUES ('s', 'reader')");
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES
      ('a', 's', 'model', 'first', 1), ('u', 's', 'user', 'steer', 2),
      ('b', 's', 'model', 'last', 3), ('c', 's', 'model', 'elsewhere', 4)`);
    await query(`INSERT INTO agent_runs (id, session_id, user_id, status, assistant_message_id) VALUES
      ('old', 's', 'reader', 'aborted', 'a'), ('other', 's', 'reader', 'running', 'missing'),
      ('different', 'another-session', 'reader', 'done', 'c'), ('foreign', 's', 'another-account', 'done', 'c')`);
    const event = { finalizedAssistantId: 'a', userMessages: [{ id: 'u', content: 'private-event-text' }], newAssistantId: 'b' };
    await query("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('old', 1, 'turn_boundary', ?)", [JSON.stringify(event)]);
    await query("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('old', 2, 'token', ?)", [JSON.stringify({ newAssistantId: 'c' })]);
    const route = sessions.stack.find((l: any) => l.route?.path === '/agent/sessions/:id/messages' && l.route.methods.get)!.route!;
    async function read(recovery_run?: string) {
      const req = { params: { id: 's' }, user: { userId: 'reader' }, query: { recovery_run }, get: () => undefined };
      const res = { set: vi.fn(), type: vi.fn().mockReturnThis(), send: vi.fn() };
      await route.stack.at(-1)!.handle(req as never, res as never, vi.fn());
      const body = res.send.mock.calls[0][0];
      expect(body).not.toContain('private-event-text');
      return JSON.parse(body).messages.map((m: any) => m.recovery_run_id);
    }
    expect(await read()).toEqual([undefined, undefined, undefined, undefined]);
    expect(await read('old')).toEqual(['old', 'old', 'old', null]);
    for (const id of ['foreign', 'different', 'other', 'missing']) expect(await read(id)).toEqual([null, null, null, null]);
    for (const [seq, type, messageId] of [[1, 'team_member', 'a'], [2, 'group_speaker', 'b'], [3, 'group_summary', 'c']]) {
      await query("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('other', ?, ?, ?)",
        [seq, type, JSON.stringify({ messageId, text: 'private-event-text', newAssistantId: 'u' })]);
    }
    expect(await read('other')).toEqual(['other', null, 'other', 'other']);
  });

  it('同秒按行序只取各自末轮，忙时不带失败，归档只给子会话', async () => {
    for (const id of ['success', 'fixed', 'twice', 'busy', 'child', 'archived', 'archived-child']) {
      await query(`INSERT INTO chat_sessions (id, user_id, parent_session_id, archived) VALUES (?, 'reader', ?, ?)`,
        [id, id.endsWith('child') ? 'twice' : null, id.startsWith('archived')]);
      await query(`INSERT INTO agent_runs (id, session_id, user_id, status, created_at, error)
        VALUES (?, ?, 'reader', ?, '2026-01-01 12:00:00', ?)`, [id, id, id === 'success' ? 'done' : 'failed', id]);
    }
    await query(`INSERT INTO agent_runs (id, session_id, user_id, status, created_at, updated_at, error, result) VALUES
      ('ok', 'fixed', 'reader', 'done', '2026-01-01 12:00:00', NULL, NULL, NULL),
      ('last', 'twice', 'reader', 'failed', '2026-01-01 12:00:00', '2026-01-01 13:00:00', 'retry', '{"errorKind":"quota"}')`);
    const rows = await list();
    for (const id of ['success', 'fixed', 'busy']) expect(rows[id]).not.toHaveProperty('last_failure');
    expect(rows.twice.last_failure).toEqual({ kind: 'quota', error: 'retry', at: Date.parse('2026-01-01T13:00:00Z'), run_id: 'last' });
    expect(rows.child.last_failure.error).toBe('child');
    const old = await list(true);
    expect(old.archived).not.toHaveProperty('last_failure');
    expect(old['archived-child'].last_failure.error).toBe('archived-child');
  });

  it('只给在等回复的非归档普通会话带最近一条有效助手消息', async () => {
    for (const id of ['ask', 'idle', 'soloAgentSlug', 'soloEngineId', 'old', 'empty']) {
      await query(`INSERT INTO chat_sessions (id, user_id, agent_config, awaiting_user, archived) VALUES (?, 'reader', ?, ?, ?)`,
        [id, JSON.stringify({ [id]: 'sample' }), id !== 'idle', id === 'old']);
      if (id !== 'empty') await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, 'model', 'Earlier?', 1)`, [id, id]);
    }
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES
      ('q', 'ask', 'assistant', 'Done. Should we continue?', 2), ('blank', 'ask', 'model', '', 3),
      ('machine', 'ask', 'model', '<turn_resume>continue', 4), ('u', 'ask', 'user', 'OK', 5)`);
    const rows = await list();
    expect(rows.ask.last_question).toEqual({ id: 'q', text: 'Should we continue?', at: 2 });
    for (const id of ['idle', 'soloAgentSlug', 'soloEngineId', 'empty']) expect(rows[id]).not.toHaveProperty('last_question');
    expect((await list(true)).old).not.toHaveProperty('last_question');
  });
});
