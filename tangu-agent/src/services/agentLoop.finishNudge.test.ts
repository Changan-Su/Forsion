/**
 * 收尾补催之后模型照提示「什么都不写」:按没催过收尾(services/finishNudge.ts、agentLoop 的 nudgeRestore)。
 * 真内存 SQLite + 脚本化 fake llm(套路同 agentLoop.creationCardCheck.test.ts)。
 *   ① 完成度审计 → 先一发 todo_write → 再一发空的:落库正文 = 催之前那条回复原样;finalTurnText 非空;
 *      下一个 run 的请求里没有空正文的 assistant 轮、没有那条提示。
 *   ② 动作兑现 → 直接一发空的:同上三点。
 *   ③ finalTurnText 的三个读者:Historian / 输入建议快照的尾巴(stashSuggestionSeed,① 断言)、自动化草稿 composedMessage(run 结果
 *      automationDraft,③ 审计经 todo 那条路、③b 动作兑现直接空的那条路)各有断言;② 的快照尾巴在不还原时也是那条回复(它本来就在上下文末尾),
 *      所以 ② 的 finalTurnText 靠 ③b 钉;Amadeus 工作副本能不能发布(amadeusWorkMayPublish)读的是同一个 finalTurnText 变量,不另测。
 *   ④ 空的那一发只带思考项、收尾时正好来了插话:那一发不进上下文(不出现空正文的 assistant 轮),催的那条撤掉。
 *   ⑤ 催之后写了字(模型补了「还剩什么」)→ 照常并进终稿,不还原。
 *   ⑥ 催之前那条回复是截断的半句 → 不还原;⑦ 催之后真干了活(不只 todo_write)→ 不还原、不挪那条回复(Codex 12-08 #2 #3)。
 *   验证回路不参与还原(没过还要拦着发布):见 agentLoop.amadeusVault.test.ts「Codex 12-08 #1」。
 * 负对照:删掉收尾处 `nudgeRestore` 那段 → ① ③ ③b 红;把 turnMsg 改回见 outputItems 就推 → ④ 红。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stashed = vi.hoisted(() => [] as Array<{ sessionId: string; runId: string; seed: any }>);
vi.mock('./promptSuggestion.js', async (orig) => ({
  ...(await orig<typeof import('./promptSuggestion.js')>()),
  stashSuggestionSeed: (sessionId: string, runId: string, seed: any) => { stashed.push({ sessionId, runId, seed }); },
}));

import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { createRun, getRun } from './runStore.js';
import { subscribe } from './eventBus.js';
import { enqueueRun, enqueueSteer } from './agentLoop.js';
import { AUTOMATION_DRAFT_BACKGROUND } from './automationDraft.js';
import { NUDGE_NOTICE_RULES } from './finishNudge.js';

const USER = 'u1';
let home: string;
let script: Array<(o: any) => Promise<any>>;
let streamCalls: number;
let seen: any[][]; // 每次流式调用发出去的消息(role / content / 有没有 tool_calls)
let finalizeSpy: any;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-finishnudge-'));
  process.env.TANGU_HOME = home;
  script = [];
  streamCalls = 0;
  seen = [];
  stashed.length = 0;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const fakeBrain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
      streamProviderCompletion: async (o: any) => {
        if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' };
        streamCalls++;
        seen.push((o.payload?.messages || o.messages || []).map((m: any) => ({ role: m.role, content: m.content, calls: !!m.tool_calls?.length })));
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
  finalizeSpy = vi.spyOn(deps().state, 'finalizeAssistantMessage');
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 't', 'm1', 'user')`, [USER]);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

const usage = { prompt_tokens: 10, completion_tokens: 10 };
const say = (text: string, extra: Record<string, unknown> = {}) => async (o: any) => {
  for (const piece of text.match(/.{1,6}/gsu) || []) o.onToken(piece);
  return { content: text, reasoning: '', toolCalls: [], usage, finishReason: 'stop', ...extra };
};
const callTool = (name: string, args: Record<string, unknown>) => async () => ({
  content: '', reasoning: '', toolCalls: [{ id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  usage, finishReason: 'tool_calls',
});
const TODOS_OPEN = [{ content: '改 README 标题', status: 'completed' }, { content: '在 CHANGELOG 记一行', status: 'pending' }];

let runSeq = 0;
async function runToEnd(message: string, extraInput: Record<string, unknown> = {}, onStatus?: (p: any, runId: string) => void, agentConfig: Record<string, unknown> = {}) {
  const runId = `FN${++runSeq}`;
  await createRun({
    id: runId, sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
    input: { message, userMessageId: `${runId}-u`, attachments: [], agentConfig: { execMode: 'sandbox', cwd: home, ...agentConfig }, ...extraInput },
  });
  let done: any = null; let live = ''; const statuses: any[] = [];
  const off = subscribe(runId, (ev) => {
    if (ev.type === 'done') done = ev.payload;
    if (ev.type === 'token') live += String((ev.payload as any)?.delta ?? '');
    if (ev.type === 'status') { statuses.push(ev.payload); onStatus?.(ev.payload, runId); }
  });
  enqueueRun('S', runId);
  try {
    const t0 = Date.now();
    for (;;) {
      const r = await getRun(runId);
      if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) return { runId, run: r, status: String(r.status), done, live, statuses };
      if (Date.now() - t0 > 15_000) throw new Error(`run 未结束(status=${r?.status})`);
      await new Promise((res) => setTimeout(res, 20));
    }
  } finally { off(); }
}
const lastPersisted = (): string => { const c = finalizeSpy.mock.calls; return String(c[c.length - 1]?.[0]?.content ?? ''); };
const hasNotice = (msgs: any[], tag: string) => msgs.some((m) => String(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).includes(tag));
const emptyAssistant = (msgs: any[]) => msgs.filter((m) => m.role === 'assistant' && !m.calls && !String(m.content ?? '').trim());
const seedOf = (runId: string) => stashed.find((s) => s.runId === runId)?.seed;
const assistantTexts = (msgs: any[]) => msgs.filter((m) => m.role === 'assistant').map((m) => String(m.content ?? ''));

/** 下一个 run 发出去的历史:没有空正文的 assistant 轮,没有那条提示,催之前那条回复在。 */
async function expectCleanNextRun(tag: string, reply: string) {
  script = [say('好的。')];
  const n = await runToEnd('谢谢');
  expect(n.status).toBe('done');
  const msgs = seen[seen.length - 1];
  expect(emptyAssistant(msgs), '下一次请求里没有空正文的 assistant 轮').toEqual([]);
  expect(hasNotice(msgs, tag), '那条提示不进历史').toBe(false);
  expect(assistantTexts(msgs).some((t) => t.includes(reply))).toBe(true);
}

describe('finish nudges: the model writes nothing after the nudge → finish as if not nudged', () => {
  it('① completion audit → todo_write → empty: persisted reply unchanged, finalTurnText kept, next run clean', async () => {
    const REPLY = '第 ① 步改好了:README 标题现在是「# Demo 工具」。第 ②、③ 步还没动,等你说再做。';
    script = [
      callTool('todo_write', { todos: TODOS_OPEN }),
      say(REPLY),
      callTool('todo_write', { todos: [{ content: '改 README 标题', status: 'completed' }, { content: '在 CHANGELOG 记一行(等用户说)', status: 'pending' }] }),
      say(''),
    ];
    const r = await runToEnd('先把第 ① 步做了。');
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(4);
    const nudge = seen[2][seen[2].length - 1];
    expect(String(nudge.content)).toContain('<completion_audit>');
    expect(String(nudge.content)).toContain(NUDGE_NOTICE_RULES);
    expect(r.statuses.some((s) => s?.phase === 'completion_audit')).toBe(true);
    expect(r.done?.content).toBe(REPLY);
    expect(lastPersisted()).toBe(REPLY);
    expect(r.live).toBe(REPLY);
    // finalTurnText:Historian / 输入建议的快照尾巴就是那条回复,只出现一次,那条提示不在里面
    const msgs = seedOf(r.runId).getMessages();
    expect(msgs[msgs.length - 1]).toMatchObject({ role: 'assistant', content: REPLY });
    expect(assistantTexts(msgs).filter((t) => t.includes(REPLY))).toHaveLength(1);
    expect(hasNotice(msgs, '<completion_audit>')).toBe(false);
    await expectCleanNextRun('<completion_audit>', REPLY);
  });

  it('② action delivery → empty: same three points', async () => {
    const REPLY = '好，我记下了。';
    script = [say(REPLY), say('')];
    const r = await runToEnd('帮我把这句记下来:周五交报告。');
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(2);
    const nudge = seen[1][seen[1].length - 1];
    expect(String(nudge.content)).toContain('<action_delivery_check>');
    expect(String(nudge.content)).toContain(NUDGE_NOTICE_RULES);
    expect(r.done?.content).toBe(REPLY);
    expect(lastPersisted()).toBe(REPLY);
    const msgs = seedOf(r.runId).getMessages();
    expect(msgs[msgs.length - 1]).toMatchObject({ role: 'assistant', content: REPLY });
    expect(assistantTexts(msgs).filter((t) => t.includes(REPLY))).toHaveLength(1);
    expect(hasNotice(msgs, '<action_delivery_check>')).toBe(false);
    await expectCleanNextRun('<action_delivery_check>', REPLY);
  });

  it('③ automation draft: composedMessage (run result automationDraft) is the reply before the nudge', async () => {
    await query(`UPDATE chat_sessions SET todos = ? WHERE id = 'S'`, [JSON.stringify(TODOS_OPEN)]);
    const REPLY = '提醒文案:周五下午三点前把报告交给王老师。';
    script = [callTool('get_datetime', {}), say(REPLY), say('')];
    const r = await runToEnd('写一条提醒文案', { background: AUTOMATION_DRAFT_BACKGROUND });
    expect(r.status).toBe('done');
    expect(r.statuses.some((s) => s?.phase === 'completion_audit')).toBe(true);
    const result = typeof r.run.result === 'string' ? JSON.parse(r.run.result) : r.run.result;
    expect(result?.automationDraft).toBe(REPLY);
  });

  it('③b automation draft + action delivery → directly empty: composedMessage is the reply (finalTurnText restored)', async () => {
    const REPLY = '好，我记下了。';
    script = [say(REPLY), say('')];
    const r = await runToEnd('帮我把这句记下来:周五交报告。', { background: AUTOMATION_DRAFT_BACKGROUND });
    expect(r.status).toBe('done');
    expect(r.statuses.some((s) => s?.phase === 'action_delivery_nudge')).toBe(true);
    const result = typeof r.run.result === 'string' ? JSON.parse(r.run.result) : r.run.result;
    expect(result?.automationDraft).toBe(REPLY);
  });

  it('⑥ the reply before the nudge was cut at the output limit → not restored (a fragment is not delivered as the draft; Codex 12-08 #2)', async () => {
    const CUT = '我这就把收据发给财务，稍后';
    script = [say(CUT, { finishReason: 'length' }), say('')];
    const r = await runToEnd('帮我把收据发给财务', { background: AUTOMATION_DRAFT_BACKGROUND });
    expect(r.status).toBe('done');
    expect(r.statuses.some((s) => s?.phase === 'action_delivery_nudge')).toBe(true);
    const result = typeof r.run.result === 'string' ? JSON.parse(r.run.result) : r.run.result;
    expect(result?.automationDraft).toBeUndefined();
  });

  it('⑦ after the nudge the model did real work (not just todo_write), then wrote nothing → not restored, the reply is not moved after the work (Codex 12-08 #3)', async () => {
    const REPLY = 'CHANGELOG 那一行还没加。';
    script = [callTool('todo_write', { todos: TODOS_OPEN }), say(REPLY), callTool('get_datetime', {}), say('')];
    const r = await runToEnd('README 第一行写的是什么?');
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(REPLY);
    const msgs = seedOf(r.runId).getMessages();
    const last = msgs[msgs.length - 1];
    expect(last.role === 'assistant' && String(last.content) === REPLY, '那条回复没被挪到工具结果后面').toBe(false);
  });

  it('a background receipt starting a new run cannot request an action', async () => {
    script = [say('好，我记下了。'), say('')];
    const r = await runToEnd('帮我记下来：周五交报告。', { backgroundUpdate: true });
    expect(r.status).toBe('done');
    expect(r.statuses.some(s => s?.phase === 'action_delivery_nudge')).toBe(false);
  });

  it('a lookup for a new plan does not reactivate the old checklist', async () => {
    script = [callTool('todo_write', { todos: TODOS_OPEN }), say('清单已列好。'), say('')];
    const old = await runToEnd('请先列一份清单。');
    expect(old.statuses.some(s => s?.phase === 'completion_audit')).toBe(true);
    script = [callTool('get_datetime', {}), say('方案分两步。'), say('')];
    const r = await runToEnd('查日期，只给活动方案。');
    expect(r.status).toBe('done');
    expect(r.statuses.some(s => s?.phase === 'completion_audit')).toBe(false);
  });

  it.each([true, false])('uses only human steering for action intent (machine=%s)', async (machine) => {
    let runId = '';
    script = [
      async (o) => {
        expect(enqueueSteer(runId, { id: 'scope', machine, content: '帮我记下来：周五交报告。' })).toBe(true);
        return say('收到。')(o);
      },
      say('好，我记下了。'),
      say(''),
    ];
    const r = await runToEnd('今天星期几？', {}, (_p, id) => { runId = id; });
    expect(r.status).toBe('done');
    expect(hasNotice(seen[1], '周五交报告')).toBe(true);
    expect(r.statuses.some(s => s?.phase === 'action_delivery_nudge')).toBe(!machine);
  });

  it('④ the empty follow-up carries only reasoning items and a steer arrives: no empty assistant turn, nudge withdrawn', async () => {
    const REPLY = '好，我记下了。';
    let runId = '';
    script = [
      say(REPLY),
      async () => {
        enqueueSteer(runId, { id: 'steer-fn', content: '顺便问下:2+2 等于几?' });
        return { content: '', reasoning: 'r', toolCalls: [], usage, finishReason: 'stop', outputItems: [{ type: 'reasoning', id: 'rs1', summary: [] }] };
      },
      say('2+2 是 4。'),
    ];
    const r = await runToEnd('帮我把这句记下来:周五交报告。', {}, (_p, id) => { runId = id; });
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(3);
    expect(emptyAssistant(seen[2]), '插话那一发的请求里没有空正文的 assistant 轮').toEqual([]);
    expect(hasNotice(seen[2], '<action_delivery_check>'), '催的那条撤掉了').toBe(false);
    expect(String(seen[2][seen[2].length - 1].content)).toContain('2+2');
  });

  it('⑧ verify fails, the next shot is reasoning-only and empty, a steer arrives: no empty assistant turn, <verify_failed> kept (Codex 12-08 round 2 #3)', async () => {
    let runId = '';
    script = [
      callTool('get_datetime', {}),
      say('Done.'),
      async () => {
        enqueueSteer(runId, { id: 'steer-vf', content: '顺便问下:2+2 等于几?' });
        return { content: '', reasoning: 'r', toolCalls: [], usage, finishReason: 'stop', outputItems: [{ type: 'reasoning', id: 'rs2', summary: [] }] };
      },
      say('2+2 是 4。'),
    ];
    const r = await runToEnd('Run the task', {}, (_p, id) => { runId = id; }, { execMode: 'host', verifyCommand: 'exit 2', maxIterations: 8 });
    expect(r.status).toBe('done');
    expect(r.statuses.some((s) => s?.phase === 'verify_failed')).toBe(true);
    expect(streamCalls).toBe(4);
    expect(emptyAssistant(seen[3]), '插话那一发的请求里没有空正文的 assistant 轮').toEqual([]);
    expect(hasNotice(seen[3], '<verify_failed>'), '验证没过的输出留着').toBe(true);
  });

  it('⑤ the model does write after the nudge → appended as before, no restore', async () => {
    const REPLY = 'README 第一行是 `# Old Tool`。';
    const MORE = '另外,清单上改名的三步还没做。';
    script = [callTool('todo_write', { todos: TODOS_OPEN }), say(REPLY), callTool('todo_write', { todos: TODOS_OPEN }), say(MORE)];
    const r = await runToEnd('README 第一行写的是什么?');
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(`${REPLY}\n\n${MORE}`);
    expect(lastPersisted()).toBe(`${REPLY}\n\n${MORE}`);
    const msgs = seedOf(r.runId).getMessages();
    expect(msgs[msgs.length - 1]).toMatchObject({ role: 'assistant', content: MORE });
  });
});

it('limits successful-read nudges to the next payload, without persisting them', async () => {
  const read = () => callTool('list_dir', { path: home });
  script = [read(), read(), read(), callTool('list_dir', { path: '.' }), say('Finished.')];
  const n = await runToEnd('List this folder', {}, undefined, { execMode: 'host' });
  expect(n.status).toBe('done');
  const tag = 'same read succeeded';
  expect(seen.map(m => hasNotice(m, tag))).toEqual([false, false, false, true, false]);
  await expectCleanNextRun(tag, 'Finished.');
});

it('defers a detour before dispatch after opening the requested note and permits a justified retry', async () => {
  const note = join(home, 'Atlas.md');
  writeFileSync(note, '# Images');
  const external = join(home, '..', 'absent-' + runSeq, 'example.md');
  const outside = () => callTool('read_file', { path: external });
  script = [
    callTool('read_file', { path: note }), callTool('list_dir', { path: home }),
    callTool('list_dir', { path: '.' }), outside(), outside(), say('Done.'),
  ];
  const n = await runToEnd('[[' + note + '|Atlas]]\n排成并排分栏', {}, undefined, { execMode: 'host' });
  expect(n.status).toBe('done');
  expect(hasNotice(seen[4], 'outside the note workspace')).toBe(true);
  expect(hasNotice(seen[5], 'file not found')).toBe(true);
});

it('dispatches native column edits through the ordinary host approval and write path', async () => {
  const note = join(home, 'Atlas.md');
  writeFileSync(note, '# Atlas\n\nNorth\n\nSouth\n');
  script = [
    callTool('read_file', { path: note }),
    callTool('multi_edit', { path: note, edits: [], note_columns: ['3,5'] }),
    say('Done.'),
  ];
  const n = await runToEnd('[[' + note + '|Atlas]]\n排成并排分栏', {}, undefined, { execMode: 'host', approvalMode: 'full-auto' });
  expect(n.status).toBe('done');
  expect(hasNotice(seen[2], 'applied 2 edit')).toBe(true);
  const updated = readFileSync(note, 'utf8');
  expect(updated).toContain('amadeus_layout: ');
  expect(updated).toMatch(/North[\s\S]*South/);
});
