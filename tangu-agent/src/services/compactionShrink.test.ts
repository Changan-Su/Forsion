/**
 * 摘要请求本身被上游以输入过长拒收:缩小转写重发。
 * 假上游按转写长度拒收(超过 maxChars 就 400),不用「第一次拒、第二次放」的脚本 —— 那样重发一模一样的请求也会绿。
 */
import { summaryReply } from '../../test/summaryReply.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmError, type ChatMessage } from '../core/types.js';

const fake = vi.hoisted(() => ({
  query: vi.fn(), resolve: vi.fn(), build: vi.fn(), stream: vi.fn(), publish: vi.fn(), cost: vi.fn(),
  replacement: undefined as Record<string, unknown> | undefined,
}));
vi.mock('../core/db.js', () => ({ query: fake.query, messageTimeOrder: (dir: string) => `timestamp ${dir}` }));
vi.mock('./eventBus.js', () => ({ publish: fake.publish }));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({
  brain: { llm: fake.replacement ?? { resolveModelAndKey: fake.resolve, buildProviderPayload: fake.build, streamProviderCompletion: fake.stream } },
  billing: { calculateCost: fake.cost },
}) }));
import { compactSession, compactWorkingMessages, summarizeTopicRows, summaryMessage, tagMessageSource } from './compaction.js';
import { DEFAULT_COMPACTION_SETTINGS } from './compactionSettings.js';
import { estimateMessagesTokens, isLossy } from './contextBudget.js';
import { learnedWindow, resetContextWindowStoreForTest } from './contextWindowStore.js';
import { enterRunContext } from '../seams/runContext.js';

const GOAL = 'GOAL: port the parser. NEVER push to main.';
let ts = 0;
const row = (role: string, content: string, id: string, extra: object = {}): ChatMessage =>
  tagMessageSource({ role, content, ...extra } as ChatMessage, { id, ts: ++ts });
const toolRound = (n: number, result: string, args = '{}', name = 'run_command'): ChatMessage[] => {
  const src = { id: `a${n}`, ts: ++ts };
  return [
    tagMessageSource({ role: 'assistant', content: `step ${n}`, tool_calls: [{ id: `c${n}`, type: 'function', function: { name, arguments: args } }] } as any, src),
    tagMessageSource({ role: 'tool', tool_call_id: `c${n}`, content: result } as any, src),
  ];
};
const keepLast = (msgs: ChatMessage[], n: number) => ({ ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: estimateMessagesTokens(msgs.slice(-n)) });
const transcripts = (): string[] => fake.build.mock.calls.map(([o]) => o.messages[1].content);
const compact = (msgs: ChatMessage[], extra: object = {}, signal?: AbortSignal) =>
  compactWorkingMessages(msgs, 'm', 'tangu', signal, { settings: keepLast(msgs, 1), ...extra });

/** 超过 maxChars 就拒收;error 换成别的 LlmError 就测「不该重发」的那些。 */
let maxChars = Infinity;
let error = () => new LlmError(400, 'context_length_exceeded: prompt is too long');
beforeEach(() => {
  vi.clearAllMocks();
  fake.replacement = undefined;
  resetContextWindowStoreForTest();
  ts = 0; maxChars = Infinity;
  error = () => new LlmError(400, 'context_length_exceeded: prompt is too long');
  fake.query.mockResolvedValue([]);
  fake.cost.mockResolvedValue(0);
  fake.resolve.mockReset().mockResolvedValue({ model: { id: 'm' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' });
  fake.build.mockImplementation(async (o) => o);
  fake.stream.mockImplementation(async ({ payload }) => {
    if (payload.messages[1].content.length > maxChars) throw error();
    return { content: summaryReply('keep porting, never push'), finishReason: 'stop', usage: { prompt_tokens: 9, completion_tokens: 3 } };
  });
});

/** 目标 + 6 轮大工具输出 + 收尾一句。 */
const toolHeavy = () => [row('user', GOAL, 'u'), ...Array.from({ length: 6 }, (_, i) => toolRound(i, `HEAD${i} ` + 'x'.repeat(20_000) + ` TAIL${i}`)).flat(), row('user', 'tail', 'z')];
/** 目标 + 纯正文(没有工具内容可截)。 */
const textHeavy = (n = 8) => [row('user', GOAL, 'u'), ...Array.from({ length: n }, (_, i) => row(i % 2 ? 'user' : 'assistant', `TEXT${i} ` + 'y'.repeat(8_000), `t${i}`)), row('user', 'tail', 'z')];

describe('摘要请求被上游以输入过长拒收', () => {
  it('先截短工具结果和参数重发:覆盖范围不变、首尾留着、原消息不改;截短过的摘要不许推进持久检查点', async () => {
    maxChars = 60_000;
    const msgs = toolHeavy();
    msgs.splice(1, 0, ...toolRound(9, 'ok', JSON.stringify({ command: 'z'.repeat(5_000) })));
    const original = structuredClone(msgs);
    const tool = msgs[4];
    const r = await compact(msgs);
    expect(r).toMatchObject({ ok: true, shrunk: true, summarizedCount: original.length - 1 });
    const [first, second, ...rest] = transcripts();
    expect(rest).toEqual([]);
    expect(first).not.toContain('chars omitted');
    for (const t of [first, second]) expect(t.endsWith('This closing note is not part of the conversation.')).toBe(true);
    expect(second.length).toBeLessThan(first.length);
    expect(second).toContain(GOAL);
    for (let i = 0; i < 6; i++) { expect(second).toContain(`HEAD${i} `); expect(second).toContain(` TAIL${i}`); }
    expect(second).not.toContain('z'.repeat(700));
    expect(tool.content).toBe(original[4].content);
    expect(r.boundary?.lossy).toBe(true);
    expect(isLossy(msgs[0])).toBe(true);
  });

  it('仍被拒 / 没有工具内容可截 → 缩小前缀:边界正好是最后一条进了转写的行,其余原文一条不少', async () => {
    maxChars = 40_000;
    const msgs = textHeavy();
    const original = msgs.slice();
    const r = await compact(msgs);
    expect(r).toMatchObject({ ok: true, shrunk: true });
    const sent = transcripts();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(GOAL);
    const n = r.summarizedCount!;
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThan(original.length - 1);
    expect(r.boundary?.through?.id).toBe((original[n - 1] as any).content.split(' ')[0].replace('TEXT', 't'));
    expect(r.boundary?.lossy).toBeUndefined(); // 正文没截过,这段可以落检查点
    expect(sent[1]).toContain(String(original[n - 1].content));
    for (const m of original.slice(n)) expect(sent[1]).not.toContain(String(m.content));
    expect(msgs.slice(1)).toEqual(original.slice(n));
  });

  it('每次都比上一次小,最多发 3 次;一直被拒就停,上下文原样', async () => {
    maxChars = 0;
    for (const msgs of [toolHeavy(), textHeavy(20)]) {
      fake.build.mockClear(); fake.stream.mockClear();
      const original = msgs.slice();
      expect(await compact(msgs)).toMatchObject({ ok: false, reason: expect.stringContaining('prompt is too long') });
      const sizes = transcripts().map((t) => t.length);
      expect(sizes).toHaveLength(3);
      expect(sizes[1]).toBeLessThan(sizes[0]);
      expect(sizes[2]).toBeLessThan(sizes[1]);
      expect(msgs).toEqual(original);
    }
  });

  it('做不出更小的请求就不重发', async () => {
    maxChars = 0;
    const msgs = [row('user', GOAL + 'g'.repeat(3_000), 'u'), row('user', 'tail', 'z')];
    expect((await compact(msgs)).ok).toBe(false);
    expect(fake.stream).toHaveBeenCalledTimes(1);
  });

  it('工具调用和结果成对,上一份摘要始终全文带着', async () => {
    maxChars = 21_000;
    const prev = 'OLD-SUMMARY ' + 'keep the budget under 500. '.repeat(200);
    const msgs = [summaryMessage(prev), ...toolHeavy()];
    const r = await compact(msgs);
    expect(r.ok).toBe(true);
    expect(transcripts().length).toBe(3);
    for (const t of transcripts()) expect(t).toContain(`[Existing Summary]\n${prev.trim()}`);
    const open = new Set<string>();
    for (const m of msgs as any[]) {
      if (m.role === 'tool') expect(open.delete(m.tool_call_id)).toBe(true);
      for (const c of m.tool_calls ?? []) open.add(c.id);
    }
    expect(open.size).toBe(0);
  });

  it('工具结果本来就不长(5k 上下)→ 用更短的一档,仍覆盖整段;一整批并行调用拆不开也不会退成只总结第一句', async () => {
    maxChars = 30_000;
    const calls = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }));
    const src = { id: 'batch', ts: 5 };
    const batch = [tagMessageSource({ role: 'assistant', content: '', tool_calls: calls } as any, src),
      ...calls.map((c) => tagMessageSource({ role: 'tool', tool_call_id: c.id, content: `${c.id} ` + 'r'.repeat(5_000) } as any, src))];
    const msgs = [row('user', GOAL, 'u'), ...batch, row('user', 'tail', 'z')];
    expect(await compact(msgs)).toMatchObject({ ok: true, summarizedCount: 10 });
    expect(transcripts()).toHaveLength(2);
    for (const c of calls) expect(transcripts()[1]).toContain(`${c.id} rrr`);
    // 同样的一批换成截不短的正文:缩完只剩第一句 → 不发这种请求
    fake.build.mockClear();
    maxChars = 0;
    const text = [row('user', GOAL, 'u'), row('assistant', 'r'.repeat(40_000), 'big'), row('user', 'tail', 'z')];
    expect((await compact(text)).ok).toBe(false);
    expect(transcripts()).toHaveLength(1);
  });

  it('用户对 ask_user 的回答、待办和计划截短时留全文', async () => {
    maxChars = 60_000;
    const answer = 'a'.repeat(4_000) + ' NEVER-DELETE-PROD ' + 'a'.repeat(4_000);
    const todos = JSON.stringify({ todos: ['t'.repeat(2_000), 'UNFINISHED-MIGRATION'] });
    const msgs = toolHeavy();
    msgs.splice(1, 0, ...toolRound(7, answer, '{"question":"scope?"}', 'ask_user'), ...toolRound(8, 'ok', todos, 'todo_write'));
    expect((await compact(msgs)).ok).toBe(true);
    const last = transcripts().at(-1)!;
    expect(last).toContain('chars omitted');
    expect(last).toContain('NEVER-DELETE-PROD');
    expect(last).toContain('UNFINISHED-MIGRATION');
  });

  it('报错里写明了真实上限:按它缩,并记到摘要模型的 id 上;没写就不记', async () => {
    maxChars = 60_000;
    error = () => new LlmError(400, "This model's maximum context length is 20000 tokens. Please reduce the length of the messages.");
    const msgs = textHeavy(30);
    const r = await compact(msgs, { settings: { ...keepLast(msgs, 1), model: 'cheap' } });
    expect(r.ok).toBe(true);
    expect(fake.stream).toHaveBeenCalledTimes(2);
    expect(learnedWindow('cheap')).toBe(20_000);
    expect(learnedWindow('m')).toBeUndefined();
    error = () => new LlmError(400, 'prompt is too long');
    await compact(textHeavy(30), { settings: { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 10, model: 'other' } });
    expect(learnedWindow('other')).toBeUndefined();
  });

  it.each([
    ['普通 400', () => new LlmError(400, 'invalid temperature')],
    ['额度', () => new LlmError(402, 'insufficient balance')],
    ['以 400 送来的限流', () => new LlmError(400, 'too many tokens per minute')],
    ['以 400 送来的额度', () => new LlmError(400, 'Monthly token budget exceeded: 90000 tokens > 50000 maximum')],
    ['权限', () => new LlmError(403, 'prompt is too long')],
  ])('%s 不重发', async (_name, make) => {
    maxChars = 0; error = make;
    expect((await compact(toolHeavy())).ok).toBe(false);
    expect(fake.stream).toHaveBeenCalledTimes(1);
    expect(learnedWindow('m')).toBeUndefined();
  });

  it('首发就成功:只发一次,工具内容是全文', async () => {
    const msgs = toolHeavy();
    const r = await compact(msgs);
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty('shrunk');
    expect(r.boundary?.lossy).toBeUndefined();
    expect(transcripts()).toHaveLength(1);
    expect(transcripts()[0]).toContain('x'.repeat(20_000));
  });

  it('请求期间按停止 / 跳过,之后才到的拒绝不再触发重发', async () => {
    const ac = new AbortController();
    fake.stream.mockImplementation(async () => { ac.abort(); throw error(); });
    const msgs = toolHeavy();
    const original = msgs.slice();
    await expect(compact(msgs, {}, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fake.stream).toHaveBeenCalledTimes(1);
    expect(msgs).toEqual(original);
  });

  it('每次重发前都过额度检查,没过就不发;成功那次照常记用量', async () => {
    maxChars = 60_000;
    const check = vi.fn().mockResolvedValue(undefined);
    enterRunContext('u1', 'run-shrink');
    expect((await compact(toolHeavy(), { beforeRequest: check })).ok).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
    expect(fake.publish.mock.calls.filter((c) => c[1] === 'usage')).toHaveLength(1);
    fake.stream.mockClear();
    const deny = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new LlmError(409, 'Super Agent paused'));
    expect((await compact(toolHeavy(), { beforeRequest: deny })).ok).toBe(false);
    expect(fake.stream).toHaveBeenCalledTimes(1);
  });

  it('和「撞输出上限放宽重试」交替出现时,合计仍不超过 3 次,且放宽那次不会变回更大的转写', async () => {
    const msgs = textHeavy(30);
    const steps = [() => { throw error(); }, () => ({ content: 'cut', finishReason: 'length' }), () => { throw error(); }];
    fake.stream.mockImplementation(async () => (steps.shift() ?? (() => { throw new Error('too many requests'); }))());
    expect(await compact(msgs)).toMatchObject({ ok: false, reason: expect.stringContaining('prompt is too long') });
    expect(fake.stream).toHaveBeenCalledTimes(3);
    const sizes = transcripts().map((t) => t.length);
    expect(sizes[2]).toBeLessThanOrEqual(sizes[1]);
  });
});

describe('要落库的两路(/compact、话题记忆)只缩前缀、不截工具内容', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `r${i}`, role: i % 2 ? 'model' : 'user', content: (i ? `ROW${i} ` : GOAL) + 'w'.repeat(8_000), timestamp: 1_000 + i,
    tool_calls: i === 3 ? JSON.stringify([{ id: 'c', type: 'function', function: { name: 'run_command', arguments: '{}' } }]) : null,
    tool_results: i === 3 ? JSON.stringify([{ tool_call_id: 'c', content: 'q'.repeat(9_000) }]) : null,
  }));
  const seed = (list: any[]) => fake.query.mockImplementation(async (sql: string) => (/FROM chat_messages/.test(sql) ? list : []));
  const inserted = () => fake.query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO session_summaries'));

  it.each(['history', 'resolve'])('/compact keeps the original adapter for every retry and batch after reload during %s', async phase => {
    const other = { resolveModelAndKey: vi.fn(), buildProviderPayload: vi.fn(), streamProviderCompletion: vi.fn() };
    maxChars = 70_000;
    fake.query.mockImplementation(async (sql: string) => {
      if (!/FROM chat_messages/.test(sql)) return [];
      if (phase === 'history') fake.replacement = other;
      return rows(12);
    });
    fake.resolve.mockImplementationOnce(async () => {
      fake.replacement = other;
      return { model: { id: 'm' }, apiKey: '', baseUrl: 'https://local.invalid', apiModelId: 'm' };
    });
    const result = await compactSession('s', 'm');
    expect(other.resolveModelAndKey).not.toHaveBeenCalled();
    expect(other.buildProviderPayload.mock.calls.length).toBe(0);
    expect(other.streamProviderCompletion.mock.calls.length).toBe(0);
    expect(result).toMatchObject({ ok: true, throughTimestamp: 1_011 });
    expect(fake.stream.mock.calls.length).toBeGreaterThan(2);
    expect(inserted()).toHaveLength(1);
  });

  it('/compact:缩小后分批走完全部行,后面的批沿用试出来的大小,检查点落在最后一行', async () => {
    maxChars = 70_000;
    const list = rows(12);
    seed(list);
    expect(await compactSession('s', 'm')).toMatchObject({ ok: true, throughTimestamp: 1_011 });
    const sent = transcripts();
    expect(sent.filter((t) => t.length > maxChars)).toHaveLength(1); // 只有首发被拒,后面各批不再试超长的
    const accepted = sent.filter((t) => t.length <= maxChars).join('\n');
    for (const r of list) expect(accepted).toContain(r.content);
    expect(accepted).toContain('q'.repeat(9_000));
    expect(accepted).not.toContain('chars omitted');
    expect(inserted()).toHaveLength(1);
    expect(inserted()[0][1]).toContain('r11');
  });

  it('/compact:一直被拒 → 报失败,不写检查点,发送次数有上限', async () => {
    maxChars = 0;
    seed(rows(12));
    expect((await compactSession('s', 'm')).ok).toBe(false);
    expect(fake.stream).toHaveBeenCalledTimes(3);
    expect(inserted()).toHaveLength(0);
  });

  it('话题记忆:重发算进这个话题的次数,不越过 maxCalls', async () => {
    const ctx = { modelId: 'm', appId: 'tangu', settings: DEFAULT_COMPACTION_SETTINGS, topic: 'parser' };
    maxChars = 60_000;
    const ok = await summarizeTopicRows('s', rows(10), null, ctx);
    expect(ok.calls).toBe(3); // 1 次被拒 + 2 批
    expect(fake.stream).toHaveBeenCalledTimes(3);
    maxChars = 0;
    for (const [maxCalls, sent] of [[1, 1], [2, 1], [3, 2]]) { // 次数不够走完全部行就不重发
      fake.stream.mockClear();
      await expect(summarizeTopicRows('s', rows(10), null, { ...ctx, maxCalls })).rejects.toMatchObject({ calls: sent });
      expect(fake.stream).toHaveBeenCalledTimes(sent);
    }
  });
});
