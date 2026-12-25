/**
 * 作品卡收尾检查(creation_card_check)接在真 agentLoop 上:真内存 SQLite + 脚本化 fake llm(套路同 agentLoop.lengthResume.test.ts)。
 *   ① 装载 forsion-creations → 回复说「点下面的按钮」却没代码块 → 补催一次 → 补上的只有代码块,终稿 = 原回复 + 空行 + 代码块。
 *   ② 出口:补催后模型说「不是在提议」/ 什么都没写 → 那一发丢掉,终稿与落库都只有原回复(用户看不到一句「我没有在提议」)。
 *   ③ 只催一次:补催后仍没卡 → 不再催(一共三发)。
 *   ④ 不催:没装载 creations;终稿已有卡;工作目录在造物项目里;子代理会话;轮数不够(倒数第二轮)。
 *   ⑤ 补催后模型接着去调工具 → 不丢字,照常收尾。
 *   ⑥ 原回复把开栏写在句尾、留下没收口的围栏 → 先补一行收口再接卡,桌面认得出。
 *   ⑦ 补催那一发是试探:不直播,留下时按终稿拼法一次发出(直播 = 终稿);插话来了作废;截断不续写;被安全审核拦下静默丢掉;
 *      配了验证命令多留一轮。
 * 负对照:删掉 agentLoop 里 `creationCardNudgeNeeded(` 那段 → ① ③ 红;删掉 creationDrop → ② 红。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
import { subscribe } from './eventBus.js';
import { enqueueRun, enqueueSteer, expediteSteer } from './agentLoop.js';
import { LlmError } from '../core/types.js';

const USER = 'u1';
let home: string;
let script: Array<(o: any) => Promise<any>>;
let streamCalls: number;
let seenMessages: any[][];
let finalizeSpy: any;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-creationcard-'));
  process.env.TANGU_HOME = home;
  script = [];
  streamCalls = 0;
  seenMessages = [];
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const fakeBrain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
      streamProviderCompletion: async (o: any) => {
        if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' };
        streamCalls++;
        seenMessages.push((o.payload?.messages || o.messages || []).map((m: any) => ({ role: m.role, content: m.content })));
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

/** 一发流式回答:逐段 onToken,再按给定的 finishReason 收尾。 */
const say = (text: string, finishReason: string) => async (o: any) => {
  for (const piece of text.match(/.{1,6}/gsu) || []) o.onToken(piece);
  return { content: text, reasoning: '', toolCalls: [], usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason };
};

let runSeq = 0;
async function runToEnd(
  extra: Record<string, unknown> = {},
  onStatus?: (payload: any, runId: string) => void,
): Promise<{ runId: string; status: string; done: any; statuses: any[]; live: string; reasoning: string; order: string[] }> {
  const runId = `CC${++runSeq}`;
  await createRun({
    id: runId, sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
    input: { message: '日常小工具的计数器每数满 10 下就提醒我一次', userMessageId: `${runId}-u`, attachments: [], agentConfig: { execMode: 'sandbox', cwd: home, ...extra } },
  });
  let done: any = null;
  const statuses: any[] = [];
  let live = ''; // 直播出去的正文(token 事件依次拼起来):桌面 done 时拿它和终稿比
  let reasoning = '';
  const order: string[] = []; // token / tool_stream / tool_call 的先后(桌面按第一帧锚定工具卡)
  const off = subscribe(runId, (ev) => {
    if (['token', 'tool_stream', 'tool_call'].includes(ev.type)) order.push(ev.type);
    if (ev.type === 'done') done = ev.payload;
    if (ev.type === 'status') { statuses.push(ev.payload); onStatus?.(ev.payload, runId); }
    if (ev.type === 'token') live += String((ev.payload as any)?.delta ?? '');
    if (ev.type === 'reasoning') reasoning += String((ev.payload as any)?.delta ?? '');
  });
  enqueueRun('S', runId);
  try {
    const t0 = Date.now();
    for (;;) {
      const r = await getRun(runId);
      if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) return { runId, status: String(r.status), done, statuses, live, reasoning, order };
      if (Date.now() - t0 > 15_000) throw new Error(`run 未结束(status=${r?.status})`);
      await new Promise((res) => setTimeout(res, 20));
    }
  } finally { off(); }
}

const lastPersisted = (): string => { const c = finalizeSpy.mock.calls; return String(c[c.length - 1]?.[0]?.content ?? ''); };
const lastUserText = (msgs: any[]): string => String([...msgs].reverse().find((m) => m.role === 'user')?.content ?? '');


const F = '```';
const ASK = '我按拓展方案做:每数满 10 下提醒一次。请点下面的按钮创建项目。';
const BLOCK = `${F}forsion-creation\nname: 计数提醒\n${F}`;
const callSkill = (id = 'local:forsion-creations') => async () => ({
  content: '', reasoning: '', toolCalls: [{ id: `us${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name: 'use_skill', arguments: JSON.stringify({ skill_id: id }) } }],
  usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'tool_calls',
});
const callTool = (name: string, args: Record<string, unknown>) => async () => ({
  content: '', reasoning: '', toolCalls: [{ id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'tool_calls',
});
const phases = (statuses: any[], phase: string) => statuses.filter((s) => s?.phase === phase);

describe('creation_card_check: loaded forsion-creations, reply asks for the button, no block', () => {
  it('nudges once; the follow-up block is appended after the reply', async () => {
    script = [callSkill(), say(ASK, 'stop'), say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(3);
    expect(lastUserText(seenMessages[2])).toContain('<creation_card_check>');
    expect(r.done?.content).toBe(`${ASK}\n\n${BLOCK}`);
    expect(lastPersisted()).toBe(`${ASK}\n\n${BLOCK}`);
    const nudge = phases(r.statuses, 'creation_card_nudge');
    expect(nudge).toHaveLength(1);
    expect(nudge[0].replyChars, '台架据此切出补上的那段').toBe(ASK.length);
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ added: true, extraChars: 0 })]);
    // 直播与终稿逐字一致:补上的那段按终稿拼法(空行 + 代码块)一次发出,开栏独占一行(Codex 12-07 #3)
    expect(r.live).toBe(r.done.content);
  });

  it('reply left a fence open (opener at the end of a sentence) → close it first, so the appended block still renders', async () => {
    // 12-07 cardstep 实测:「…按钮。```forsion-creation\nname: X\n```」开栏不在行首,最后那行 ``` 反倒开了个空围栏,补上的卡会被吞进去。
    const broken = `${ASK}${F}forsion-creation\nname: 计数提醒\n${F}`;
    script = [callSkill(), say(broken, 'stop'), say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(`${broken}\n\n${F}\n\n${BLOCK}`);
    expect(lastPersisted()).toBe(r.done?.content);
    const { splitSuggestions } = await import('../contracts/chatFences.js');
    expect(splitSuggestions(r.done.content, { kinds: ['creation'] }).creations.map((c) => c.name)).toEqual(['计数提醒']);
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ added: true, closedFence: true })]);
  });

  it('exit: the follow-up says it is not proposing → dropped, the user sees only the reply', async () => {
    script = [callSkill(), say(ASK, 'stop'), async (o: any) => { o.onReasoning?.('Not a proposal.'); return say('I am not proposing a creation here.', 'stop')(o); }];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(ASK);
    expect(lastPersisted()).toBe(ASK);
    expect(r.live, '丢掉的那一发一个字都没直播过').toBe(ASK);
    expect(r.reasoning).not.toContain('Not a proposal');
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ added: false })]);
  });

  it('exit: the follow-up writes nothing → the reply stays as it was', async () => {
    script = [callSkill(), say(ASK, 'stop'), say('', 'stop')];
    const r = await runToEnd();
    expect(r.done?.content).toBe(ASK);
    expect(lastPersisted()).toBe(ASK);
  });

  it('nudges only once: a follow-up still without a block is dropped and the run ends', async () => {
    script = [callSkill(), say(ASK, 'stop'), say('还是请点下面的按钮。', 'stop')];
    const r = await runToEnd();
    expect(streamCalls, '没有第二次补催').toBe(3);
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(1);
    expect(r.done?.content).toBe(ASK);
  });

  it('extra words beside the block are kept and counted (the harness judges them)', async () => {
    script = [callSkill(), say(ASK, 'stop'), say(`按钮在这里:\n\n${BLOCK}`, 'stop')];
    const r = await runToEnd();
    expect(r.done?.content).toBe(`${ASK}\n\n按钮在这里:\n\n${BLOCK}`);
    expect(phases(r.statuses, 'creation_card_nudge_result')[0]).toEqual(expect.objectContaining({ added: true, extraChars: '按钮在这里:'.length }));
  });

  it('a follow-up that goes on calling tools is not dropped', async () => {
    script = [callSkill(), say(ASK, 'stop'), callTool('todo_write', { todos: [{ content: 'a', status: 'completed' }] }), say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ tools: true })]);
    expect(r.done?.content).toContain(ASK);
    expect(r.done?.content).toContain(BLOCK);
  });
});

describe('creation_card_check: the follow-up is a probe (not streamed until kept)', () => {
  it('a user message arriving as the nudge starts cancels the probe; its answer is kept (Codex 12-07 #1)', async () => {
    let steered = false;
    script = [callSkill(), say(ASK, 'stop'), say('2+2 是 4。', 'stop')];
    const r = await runToEnd({}, (p, id) => {
      if (p?.phase === 'creation_card_nudge' && !steered) { steered = true; enqueueSteer(id, { id: 'steer-cc', content: '顺便问下:2+2 等于几?' }); }
    });
    expect(r.status).toBe('done');
    expect(steered).toBe(true);
    expect(streamCalls).toBe(3);
    expect(seenMessages[2].some((m) => String(m.content).includes('<creation_card_check>')), '催的那条撤掉了').toBe(false);
    expect(lastUserText(seenMessages[2])).toContain('2+2');
    expect(String(r.done?.content)).toContain('2+2 是 4。');
    expect(r.live).toContain('2+2 是 4。');
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ added: false, cancelled: 'steer' })]);
  });

  it('an expedited user message during the probe retry backoff cancels the probe; its answer is kept (Codex 12-07 re-review P1)', async () => {
    let steered = false;
    script = [callSkill(), say(ASK, 'stop'), async () => { throw new LlmError(502, 'upstream disconnected'); }, say('2+2 是 4。', 'stop')];
    const r = await runToEnd({}, (p, id) => {
      if (p?.phase === 'llm_retry' && !steered) { steered = true; enqueueSteer(id, { id: 'steer-rb', content: '顺便问下:2+2 等于几?' }); expediteSteer(id); }
    });
    expect(r.status).toBe('done');
    expect(steered).toBe(true);
    const last = seenMessages[seenMessages.length - 1];
    expect(last.some((m) => String(m.content).includes('<creation_card_check>')), '催的那条撤掉了').toBe(false);
    expect(String(r.done?.content)).toContain('2+2 是 4。');
    expect(phases(r.statuses, 'creation_card_nudge_result')).toEqual([expect.objectContaining({ cancelled: 'steer' })]);
  }, 20_000);

  it('the probe stream breaks mid-way: the unseen half is not merged, the probe is asked again and kept', async () => {
    script = [callSkill(), say(ASK, 'stop'), async (o: any) => { o.onToken('I was '); throw new LlmError(502, 'upstream disconnected'); }, say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(`${ASK}\n\n${BLOCK}`);
    expect(r.live).toBe(r.done.content);
    expect(lastUserText(seenMessages[3])).toContain('<creation_card_check>');
  }, 20_000);

  it('tool previews of the probe are not streamed; its preamble goes out before the tool', async () => {
    script = [callSkill(), say(ASK, 'stop'), async (o: any) => {
      o.onToolCallDelta?.({ id: 'tp1', name: 'get_datetime', argsDelta: '{}', argsLen: 2 });
      return { ...(await callTool('get_datetime', {})()), content: '先看一下时间。' };
    }, say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.order.filter((t) => t === 'tool_stream')).toHaveLength(0);
    // 试探那一发的工具(get_datetime)是最后一次 tool_call;开场白那段 token 在它之前
    const toolAt = r.order.lastIndexOf('tool_call');
    expect(r.live.indexOf('先看一下时间。')).toBeGreaterThan(0);
    expect(r.order.slice(0, toolAt).filter((t) => t === 'token').length, '开场白在工具之前发出').toBeGreaterThan(Math.ceil(ASK.length / 6));
  });

  it('a follow-up cut by the output limit is not resumed; without a card it is dropped (Codex 12-07 #4)', async () => {
    script = [callSkill(), say(ASK, 'stop'), say('I was not ', 'length')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(3);
    expect(r.done?.content).toBe(ASK);
    expect(phases(r.statuses, 'length_resume')).toHaveLength(0);
  });

  it('a kept follow-up cut by the output limit is not resumed either (the card is in; nothing is glued after it)', async () => {
    script = [callSkill(), say(ASK, 'stop'), say(`${BLOCK}\n\nAnd one more th`, 'length')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(streamCalls).toBe(3);
    expect(phases(r.statuses, 'length_resume')).toHaveLength(0);
    expect(String(r.done?.content).startsWith(`${ASK}\n\n${BLOCK}`)).toBe(true);
  });

  it('a follow-up stopped by the safety filter is dropped silently (no notice: the user never saw it)', async () => {
    script = [callSkill(), say(ASK, 'stop'), say('x', 'refusal')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.done?.content).toBe(ASK);
    expect(r.live).toBe(ASK);
  });

  it('a follow-up that calls tools: its unstreamed preamble is sent before the tools, separated like the final text', async () => {
    script = [callSkill(), say(ASK, 'stop'), async () => ({ ...(await callTool('get_datetime', {})()), content: '先看一下时间。' }), say(BLOCK, 'stop')];
    const r = await runToEnd();
    expect(r.status).toBe('done');
    expect(r.live.replace(/\s+/g, '')).toBe(String(r.done?.content).replace(/\s+/g, ''));
    expect(r.live).toContain(`${ASK}\n\n先看一下时间。`);
  });
});

describe('creation_card_check: does not nudge', () => {
  it('forsion-creations was not loaded in this run', async () => {
    script = [callSkill('local:forsion-plugin'), say(ASK, 'stop')];
    const r = await runToEnd();
    expect(streamCalls).toBe(2);
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
    expect(r.done?.content).toBe(ASK);
  });

  it('the reply already has a card the desktop renders', async () => {
    script = [callSkill(), say(`${ASK}\n\n${BLOCK}`, 'stop')];
    const r = await runToEnd();
    expect(streamCalls).toBe(2);
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
  });

  it('the working folder is already a creation (sidecar)', async () => {
    const proj = join(home, 'proj');
    mkdirSync(join(proj, '.tangu'), { recursive: true });
    writeFileSync(join(proj, '.tangu', '.forsion-product.json'), '{}');
    script = [callSkill(), say(ASK, 'stop')];
    const r = await runToEnd({ cwd: proj });
    expect(streamCalls).toBe(2);
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
  });

  it('a delegated (sub-agent) session', async () => {
    script = [callSkill(), say(ASK, 'stop')];
    const r = await runToEnd({ delegatedFrom: 'parent-session' });
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
  });

  it('the run will run a verify command (host): two more iterations are kept back — repair with tools + a recheck (Codex 12-07 #5)', async () => {
    script = [callSkill(), say(ASK, 'stop')];
    const r = await runToEnd({ execMode: 'host', maxIterations: 5, verifyCommand: 'true' });
    expect(r.status).toBe('done');
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
    // 正对照:多一轮就够,照常催
    script = [callSkill(), say(ASK, 'stop'), say(BLOCK, 'stop')];
    const r2 = await runToEnd({ execMode: 'host', maxIterations: 6, verifyCommand: 'true' });
    expect(r2.status).toBe('done');
    expect(phases(r2.statuses, 'creation_card_nudge')).toHaveLength(1);
  });

  it('no room for a follow-up (second-to-last iteration)', async () => {
    script = [callSkill(), say(ASK, 'stop')];
    const r = await runToEnd({ maxIterations: 3 });
    expect(streamCalls).toBe(2);
    expect(phases(r.statuses, 'creation_card_nudge')).toHaveLength(0);
  });
});
