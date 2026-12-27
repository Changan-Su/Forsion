/**
 * 边跑边落库的写次数:重跑无害的调用(sideEffect 为 none / read)不为「开始」和「有结果」各写一次整行,
 * 它们的状态和结果由下一次写带上;有副作用的调用「开始」先落库再执行、结果一出来就写。
 * 真内存 SQLite + 真 agentLoop + 脚本化 fake llm(套路同 runResume.test.ts)。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { createRun, getRun } from './runStore.js';
import { enqueueRun, abortRun, recoverQueuedRuns, __resetExitForTests } from './agentLoop.js';
import { markRecoveryHost, NOT_RUN_RESULT } from './runProgress.js';

const USER = 'u1';
const HOST = { execMode: 'host', approvalMode: 'full-auto' };
const DEAD = `${spawnSync(process.execPath, ['-e', '0']).pid}:1700000000`; // 已退出的进程当持有者
let home: string;
let script: Array<(o: any) => Promise<any>>;
let streamCalls: number;
/** 每次落库成功的进度写:当时那一行的 tool_results,和落库那一刻的附带观测。 */
let writes: Array<{ results: any[]; seen: any }>;
let observe: () => any;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-progress-'));
  process.env.TANGU_HOME = home;
  script = [];
  streamCalls = 0;
  writes = [];
  observe = () => undefined;
  __resetExitForTests();
  markRecoveryHost(true);
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const fakeBrain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
      streamProviderCompletion: async (o: any) => {
        if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' };
        streamCalls++;
        const step = script.shift();
        if (!step) throw new Error(`脚本耗尽:第 ${streamCalls} 次流式调用没有出招`);
        return step(o);
      },
    },
    users: { getUserById: async () => ({ id: USER, username: 'u' }) },
    memory: { getMemory: async () => ({ content: '' }) },
    models: { hasDirectModel: () => false },
  };
  const fakeBilling: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  configureTangu({ host, brain: fakeBrain, billing: fakeBilling, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
  await runMigration();
  await seedSession('S');
  const st: any = deps().state;
  const orig = st.persistAssistantProgress.bind(st);
  st.persistAssistantProgress = async (m: any) => {
    const results = structuredClone(m.toolResults || []);
    await orig(m);
    writes.push({ results, seen: observe() });
  };
});

afterEach(() => {
  markRecoveryHost(false);
  __resetExitForTests();
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

async function seedSession(id: string): Promise<void> {
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, 'tangu', 't', 'm1', 'user')`, [id, USER]);
}
let seq = 0;
async function startRun(): Promise<string> {
  const runId = `PW${++seq}`;
  await createRun({
    id: runId, sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
    input: { message: 'go', userMessageId: `${runId}-u`, attachments: [], agentConfig: { ...HOST, cwd: home } },
  });
  enqueueRun('S', runId);
  return runId;
}
async function waitUntil(pred: () => boolean | Promise<boolean>, what: string, ms = 90_000): Promise<void> {
  const t0 = Date.now();
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error(`等待超时:${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function settled(runId: string): Promise<string> {
  await waitUntil(async () => !['queued', 'running'].includes(String((await getRun(runId))?.status)), `run ${runId} 收尾`);
  return String((await getRun(runId))?.status);
}
const parsed = (v: any): any => (typeof v === 'string' ? JSON.parse(v) : v);
const rowOf = async (id: string): Promise<any> => (await query<any[]>(`SELECT content, tool_calls, tool_results FROM chat_messages WHERE id = ?`, [id]))[0];
const resultsOf = async (id: string): Promise<any[]> => parsed((await rowOf(id))?.tool_results) ?? [];
const byId = (results: any[], id: string): any => results.find((r) => r?.tool_call_id === id);

const call = (id: string, name: string, args: any) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const bash = (id: string, command: string) => call(id, 'run_bash', { command });
/** 读一个只含自己 id 的文件:结果对没对上号一眼看得出。 */
const read = (id: string) => {
  writeFileSync(join(home, `${id}.txt`), `BODY-${id}`);
  return call(id, 'read_file', { path: join(home, `${id}.txt`) });
};
const toolTurn = (...calls: any[]) => async (): Promise<any> =>
  ({ content: '', reasoning: '', finishReason: 'tool_calls', usage: { prompt_tokens: 10, completion_tokens: 5 }, toolCalls: calls });
const finalTurn = (text: string) => async (o: any): Promise<any> => {
  o.onToken(text);
  return { content: text, reasoning: '', finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 5 }, toolCalls: [] };
};
const hang = async (o: any): Promise<any> => new Promise((_, reject) => {
  const fail = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  if (o.signal?.aborted) return fail();
  o.signal?.addEventListener('abort', fail, { once: true });
});
const toolTexts = (o: any): Record<string, string> =>
  Object.fromEntries((o.payload?.messages ?? []).filter((m: any) => m.role === 'tool').map((m: any) => [m.tool_call_id, String(m.content)]));

describe('progress writes around calls that are harmless to repeat', () => {
  it('a turn of read-only batches writes the row about once per batch, and the final row has every result', async () => {
    const batches = 20;
    const ids = Array.from({ length: batches }, (_, i) => `r${i}`);
    script = [...ids.map((id) => toolTurn(read(id))), finalTurn('All read.')];
    const runId = await startRun();
    expect(await settled(runId)).toBe('done');
    expect(writes.length, '每批执行前的那次写不能少').toBeGreaterThanOrEqual(batches);
    expect(writes.length).toBeLessThanOrEqual(batches + 1);
    // 上一批的结果由下一批执行前的那次写带上
    expect(String(byId(writes.at(-1)!.results, ids[batches - 2])?.content)).toContain(`BODY-${ids[batches - 2]}`);
    const results = await resultsOf(`${runId}-a`);
    for (const id of ids) expect(String(byId(results, id)?.content)).toContain(`BODY-${id}`);
  }, 120_000);

  it('a call with side effects is on disk as started before it runs, and its result is written without waiting for another call', async () => {
    const touched = (id: string): string => join(home, `${id}.touched`);
    observe = () => ({ b1: existsSync(touched('b1')), b2: existsSync(touched('b2')) });
    // b2 是整轮最后一个调用:带着它结果的进度写只能来自它自己
    script = [
      toolTurn(read('r1'), bash('b1', `echo hi > ${touched('b1')}`), read('r2')),
      toolTurn(read('r3'), bash('b2', `echo hi > ${touched('b2')}`)),
      finalTurn('Done.'),
    ];
    const runId = await startRun();
    expect(await settled(runId)).toBe('done');
    for (const id of ['b1', 'b2'] as const) {
      const started = writes.filter((w) => byId(w.results, id)?.inflight?.state === 'started');
      expect(started.length, `${id} 的「开始」落过库`).toBeGreaterThan(0);
      expect(started[0].seen[id], `${id} 的「开始」落库时它还没执行`).toBe(false);
      expect(existsSync(touched(id))).toBe(true);
      expect(writes.some((w) => typeof byId(w.results, id)?.content === 'string'), `${id} 的结果落过进度`).toBe(true);
    }
    // 同一批里排在前面的读,结果由后面那个调用的写带上
    const b2Started = writes.find((w) => byId(w.results, 'b2')?.inflight?.state === 'started')!;
    expect(String(byId(b2Started.results, 'r3')?.content)).toContain('BODY-r3');
  }, 120_000);

  it('killed after a read finished but before the next write: the resumed turn may repeat the read, not the call with side effects', async () => {
    const log = join(home, 'appended.log');
    script = [toolTurn(bash('b1', `echo once >> ${log}`), read('r1')), hang];
    const live = await startRun();
    await waitUntil(() => streamCalls === 2, '两个调用都跑完、第二次模型调用在等');
    await waitUntil(async () => typeof byId(await resultsOf(`${live}-a`), 'b1')?.content === 'string', 'b1 的结果落库');
    // 此刻强杀,库里就是这一行
    const row = await rowOf(`${live}-a`);
    const input = parsed((await query<any[]>(`SELECT input FROM agent_runs WHERE id = ?`, [live]))[0].input);
    abortRun(live, { byUser: true });
    await settled(live);
    expect(byId(parsed(row.tool_results), 'r1')?.inflight).toEqual({ state: 'pending', sideEffect: 'read' });
    // 照原样搬进另一个会话,持有者换成已死的进程
    await seedSession('S2');
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, model_id, is_error) VALUES ('K-u', 'S2', 'user', 'go', ?, 'm1', FALSE)`, [Date.now() - 5000]);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, model_id, is_error, tool_calls, tool_results) VALUES ('K-a', 'S2', 'model', ?, ?, 'm1', FALSE, ?, ?)`,
      [row.content, Date.now() - 4000, JSON.stringify(parsed(row.tool_calls)), JSON.stringify(parsed(row.tool_results))]);
    await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, model_id, assistant_message_id, input, owner) VALUES ('K', 'S2', ?, 'tangu', 'running', 'm1', 'K-a', ?, ?)`,
      [USER, JSON.stringify({ ...input, userMessageId: 'K-u' }), DEAD]);

    let replayed: Record<string, string> = {};
    let after: Record<string, string> = {};
    const r1Again = { ...read('r1'), id: 'r1-again' };
    // 续跑的模型照着上下文做:读重来一次;有副作用的那条也照原样再发一次,由引擎挡下
    const b1Again = bash('b1-again', `echo once >> ${log}`);
    script = [
      async (o) => { replayed = toolTexts(o); return toolTurn(r1Again, b1Again)(); },
      async (o) => { after = toolTexts(o); return finalTurn('Continued.')(o); },
    ];
    await recoverQueuedRuns();
    const resumeOf = async (): Promise<any> => (await query<any[]>(`SELECT id, status FROM agent_runs WHERE json_extract(input, '$.resumeOf') = 'K'`))[0];
    await waitUntil(async () => { const r = await resumeOf(); return !!r && !['queued', 'running'].includes(r.status); }, '续跑跑完');
    expect((await resumeOf()).status).toBe('done');
    expect(replayed.r1).toBe(NOT_RUN_RESULT);
    expect(replayed.b1, 'b1 带着真结果回放').toContain('exit');
    expect(after['r1-again'], '读真的重跑了').toContain('BODY-r1');
    expect(readFileSync(log, 'utf8').trim().split('\n'), 'b1 只生效一次').toEqual(['once']);
  }, 120_000);

  it('the last batch is all read-only: the final row has their real results and no in-flight records', async () => {
    script = [toolTurn(bash('b1', 'echo first')), toolTurn(read('r1'), read('r2'), read('r3')), finalTurn('Finished.')];
    const runId = await startRun();
    expect(await settled(runId)).toBe('done');
    expect(String((await rowOf(`${runId}-a`)).content)).toContain('Finished.');
    const results = await resultsOf(`${runId}-a`);
    expect(results.map((r) => r.tool_call_id)).toEqual(['b1', 'r1', 'r2', 'r3']);
    expect(results.some((r) => r.inflight)).toBe(false);
    for (const id of ['r1', 'r2', 'r3']) expect(String(byId(results, id).content)).toContain(`BODY-${id}`);
  }, 120_000);
});
