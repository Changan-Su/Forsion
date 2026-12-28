/** 真 loop 接缝:私聊那一轮发给模型的 system 和 tools。工具面和契约各自有单测,这里钉的是 agentLoop 把两边接成同一个判定。 */
import { settleActivityWrites } from './userActivity.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { displayFileProvider } from '../tools/builtin/displayTools.js';
import * as gates from './dmTurnGates.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { createRun } from './runStore.js';
import { subscribe } from './eventBus.js';
import { saveAgent } from '../agents/agentRegistry.js';
import { abortRun, enqueueRun, waitForRunSettlement } from './agentLoop.js';

const TASKS = 'background tasks do the work'; // 只派活那份契约独有的一句
const runId = 'dm-1';
let home: string;
/** 每次带正文的模型请求,按发出次序。 */
let all: Array<{ messages: any[]; tools: any[] }>;
/** 模型依次回的工具调用,用完就直接收尾。 */
let calls: Array<{ name: string; args: Record<string, unknown> }>;
let sent: { messages: any[]; tools: any[] } | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-dm-'));
  process.env.TANGU_HOME = home;
  sent = undefined; all = []; calls = [];
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none' }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: structuredClone(o.messages), tools: o.tools }),
        streamProviderCompletion: async (o: any) => {
          if (o.onToken) { sent ??= o.payload; all.push(o.payload); }
          const next = o.onToken ? calls.shift() : undefined;
          if (next) return { content: '', toolCalls: [{ id: `c${all.length}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }], usage: { prompt_tokens: 100, completion_tokens: 2 }, finishReason: 'tool_calls' };
          o.onToken?.('Done.');
          return { content: 'Done.', toolCalls: [], usage: { prompt_tokens: 100, completion_tokens: 2 }, finishReason: 'stop' };
        },
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) }, models: { hasDirectModel: () => false },
    } as any,
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} } as any,
  });
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', 'u1', 'tangu', 't', 'm1', 'user')`);
});
afterEach(async () => {
  abortRun(runId); await waitForRunSettlement(runId, 2000);
  delete process.env.TANGU_HOME; await settleActivityWrites(); rmSync(home, { recursive: true, force: true });
});

async function firstRequest(message: string, dm = true, cfg: Record<string, unknown> = {}) {
  // 是不是私聊由会话存值定(bindSessionFacts),run 自己带的不算
  if (dm) {
    await saveAgent({ slug: 'heron', name: 'Heron', systemPrompt: 'Be brief.' } as any);
    await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'S'`, [JSON.stringify({ soloAgentSlug: 'heron', agentSlug: 'heron' })]);
  }
  await createRun({ id: runId, sessionId: 'S', userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: 'a1',
    input: { message, origin: 'client', userMessageId: 'u1', attachments: [], client: 'desktop/2.14.4', clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false }, ...cfg } } });
  const done = new Promise<void>((resolve, reject) => {
    const off = subscribe(runId, (event) => {
      if (event.type === 'error') { off(); reject(new Error(JSON.stringify(event.payload))); }
      if (event.type === 'done') { off(); resolve(); }
    });
  });
  enqueueRun('S', runId);
  await done; await waitForRunSettlement(runId, 2000);
  return {
    system: sent!.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('\n'),
    tail: JSON.stringify(sent!.messages.filter((m) => m.role === 'user').at(-1)?.content),
    tools: sent!.tools.map((t) => t.function.name) as string[],
  };
}

it('私聊:system 是只派活的契约,工具里有 start_session、没有写文件和跑命令', async () => {
  const r = await firstRequest('做一个网页');
  expect(r.system).toContain(TASKS);
  expect(r.tools).toContain('start_session');
  for (const n of ['write_file', 'edit_file', 'run_bash', 'delegate']) expect(r.tools, n).not.toContain(n);
}, 15_000);

it('私聊里说了别开新任务:这一轮工具照旧、用原来的契约,并写明自己做', async () => {
  const r = await firstRequest('别开新任务,就在这里帮我写一个 hello.txt');
  expect(r.system).toContain('## Direct Chat');
  expect(r.system).not.toContain(TASKS);
  expect(r.tools).toContain('write_file');
  expect(r.tail).toContain('do the work yourself right here');
}, 15_000);

it('普通会话:没有私聊契约,工具照旧', async () => {
  const r = await firstRequest('做一个网页', false);
  expect(r.system).not.toContain('## Direct Chat');
  expect(r.tools).toContain('write_file');
}, 15_000);

// 用户点名要图时,本轮提醒最容易提到画卡工具
it('私聊派得了任务:整份请求都不提数据卡;会话设了不开子会话时照旧有', async () => {
  calls = [{ name: 'list_linked_sessions', args: {} }];
  await firstRequest('给我画一张对比图,用卡片展示');
  expect(all.length).toBeGreaterThan(1); // 工具结果回来之后的那次请求也要查
  for (const [i, req] of all.entries()) expect(JSON.stringify(req), `第 ${i + 1} 次请求`).not.toMatch(/intelligent_ui|list_intelligent_cards|local:intelligent-ui/);
}, 15_000);

it('私聊派不了任务:数据卡和它的提示段都在', async () => {
  const r = await firstRequest('给我画一张对比图,用卡片展示', true, { noChildSessions: true });
  expect(r.tools).toContain('intelligent_ui');
  expect(r.system).toContain('intelligent_ui');
}, 15_000);

const TASK_HOW = '## Background Task';
/** 会话 K 挂在 S 下面;返回它这一轮的 system。wake = 主会话用 send_to_session 叫醒。 */
async function childSystem(o: { dm: boolean; wake?: boolean; row?: Record<string, unknown>; config?: Record<string, unknown>; parent?: boolean }) {
  if (o.dm) await saveAgent({ slug: 'heron', name: 'Heron', systemPrompt: 'Be brief.' } as any);
  await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'S'`, [JSON.stringify(o.dm ? { soloAgentSlug: 'heron', agentSlug: 'heron' } : {})]);
  const config = { execMode: 'host', cwd: home, approvalMode: 'auto-edit', compaction: { enabled: false }, ...o.config };
  const { startChildSession, sendToChildSession } = await import('./childSessions.js');
  const settled = async (id: string) => { await waitForRunSettlement(id, 5000); for (let i = 0; i < 200 && !['done', 'error'].includes((await query<any[]>('SELECT status FROM agent_runs WHERE id = ?', [id]))[0]?.status); i++) await new Promise((r) => setTimeout(r, 25)); };
  const kid = await startChildSession({ parentId: 'S', userId: 'u1', modelId: 'm1', title: 'k', message: 'KIDTASK make a page', inherit: config });
  await settled(kid.runId);
  if (o.row) for (const [k, v] of Object.entries(o.row)) {
    // archived 改父私聊;其余改任务自己,parent 时父私聊也一起改
    if (k !== 'archived') await query(`UPDATE chat_sessions SET ${k} = ? WHERE id = ?`, [v, kid.sessionId]);
    if (o.parent) await query(`UPDATE chat_sessions SET ${k} = ? WHERE id = 'S'`, [v]);
  }
  if (o.wake || o.row) {
    sent = undefined;
    const r = await sendAgain(kid.sessionId, !!o.row, config, sendToChildSession);
    await settled(r);
  }
  const system = all.map((x) => x.messages).filter((m) => JSON.stringify(m).includes(o.wake || o.row ? 'KIDAGAIN' : 'KIDTASK')).at(-1);
  return JSON.stringify(system!.filter((m: any) => m.role === 'system'));
}
/** 分支收不到 sendToChildSession,就当用户自己在里面续聊。 */
async function sendAgain(id: string, direct: boolean, agentConfig: Record<string, unknown>, send: any): Promise<string> {
  if (!direct) return (await send({ parentId: 'S', userId: 'u1', childId: id, message: 'KIDAGAIN make it red' })).runId;
  await createRun({ id: 'again', sessionId: id, userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: 'again-a', input: { message: 'KIDAGAIN', origin: 'client', userMessageId: 'again-u', attachments: [], agentConfig } });
  enqueueRun(id, 'again');
  return 'again';
}

it('私聊派出的后台任务:第一轮就有做法段,写明文件工具、从简自查、被拒不换办法', async () => {
  const s = await childSystem({ dm: true });
  expect(s).toContain(TASK_HOW);
  for (const t of ['`write_file`', '`list_dir`', 'in the working folder', 'additional working folders', 'reading the file back', 'Do run what has to work', 'Coding Task Contract', 'did not open or run', 'not only that call']) expect(s, t).toContain(t);
}, 20_000);

it('send_to_session 叫醒的那一轮也有', async () => {
  expect(await childSystem({ dm: true, wake: true })).toContain(TASK_HOW);
}, 20_000);

it.each([
  ['普通会话开的子会话', { dm: false }],
  ['普通会话开的子会话,被叫醒的那一轮', { dm: false, wake: true }],
  ['私聊的分支', { dm: true, row: { fork_message_id: 'm0' } }],
  ['放在别的项目里的任务', { dm: true, row: { project_path: '/other/project' } }],
  ['从私聊挪出去的会话', { dm: true, row: { agent_config: JSON.stringify({ handoffFrom: 'S' }) } }],
] as Array<[string, any]>)('%s:没有做法段', async (_label, o) => {
  expect(await childSystem(o)).not.toContain(TASK_HOW);
}, 20_000);

it.each([
  ['父私聊归档了,任务还在替它干活', { row: { archived: 1 }, parent: true }],
  ['和父私聊在同一个项目里', { row: { project_path: '/same/project' }, parent: true }],
] as Array<[string, any]>)('%s:照旧有做法段', async (_label, o) => {
  expect(await childSystem({ dm: true, ...o })).toContain(TASK_HOW);
}, 20_000);

it('私聊主对话和普通会话:没有做法段', async () => {
  expect((await firstRequest('你好')).system).not.toContain(TASK_HOW);
}, 15_000);
it('普通会话自己:没有做法段', async () => {
  expect((await firstRequest('你好', false)).system).not.toContain(TASK_HOW);
}, 15_000);

it('stops waiting for a file card requested directly at the end of a chat', async () => {
  const tools = displayFileProvider.tools();
  const display = tools.find(t => t.name === 'display_file')!;
  let release!: () => void;
  const execute = vi.fn((_args, ctx) => new Promise<string>(resolve => {
    release = () => { ctx.displayFile({ name: 'late', path: 'late' }); resolve('late'); };
  }));
  vi.spyOn(gates, 'fallbackCardPaths').mockReturnValue([join(home, 'deliverable.md')]);
  vi.spyOn(displayFileProvider, 'tools').mockReturnValue(tools.map(t => t === display
    ? { ...t, capabilities: { sideEffect: 'read' }, execute } : t));
  const events: string[] = [];
  const off = subscribe(runId, e => events.push(e.type));
  const result = firstRequest('别开新任务,就在这里帮我写一个 hello.txt').catch(e => e.message);
  try {
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce(), { timeout: 2000 });
    abortRun(runId, { byUser: true });
    expect(await waitForRunSettlement(runId, 500)).toBe(true);
    release();
    expect(await result).toContain('aborted');
    expect(events).not.toContain('display_file');
  } finally {
    release?.();
    await result;
    off();
    vi.restoreAllMocks();
  }
});
