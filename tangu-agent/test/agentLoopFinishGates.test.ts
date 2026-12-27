/**
 * 主 loop「收尾闸门 + 中流恢复」仪器(harness 工程 2026-07-27 轮):
 *   ① 中流断线恢复:吐过帧后断线不再整 run 报废——段切分落库 + <stream_resume> 续写
 *   ② 完成度审计:收尾时 todo 有未完项 → <completion_audit> 回灌一次,逼继续/明说
 *   ③ 验证回路(/verify):收尾前跑命令,红→<verify_failed> 回灌逼修;两轮仍红→终稿如实标注
 * 公约同时被钉死:三种脚手架消息只进上下文,**绝不落库**。
 * 结构照抄 agentLoopTruncation.test.ts:真内存 SQLite + 真 loop,fake llm 按脚本逐轮出招。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { createRun, getRun } from '../src/services/runStore.js';
import { enqueueRun, enqueueSteer, abortRun } from '../src/services/agentLoop.js';
import { subscribe } from '../src/services/eventBus.js';
import { resolveInquiry } from '../src/services/inquiries.js';
import { LlmError } from '../src/core/types.js';
import { __resetQuotaRelay } from '../src/llm/quotaRelay.js';

const USER = 'u1';
let home: string;
let llmPayloads: any[];
/** 每轮一个出招函数;耗尽即抛(脚本写短了会立刻暴露)。 */
let script: Array<(o: any) => any>;
/** 订阅登录续期接缝(brain.llm.refreshModelKey)的替身;缺省 = 续不了。 */
let refreshKey: ((modelId: string) => Promise<string | null>) | undefined;
/** beforeEach 的 configureTangu 入参;要商店接缝的用例带上 brain.marketplace 再配一次。 */
let configured: any;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-gates-'));
  process.env.TANGU_HOME = home;
  llmPayloads = [];
  script = [];
  refreshKey = undefined;

  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));

  const fakeLlm: any = {
    resolveModelAndKey: async (id: string) => ({ model: { provider: 'test', name: id === 'fb' ? 'Fallback' : 'test' }, apiKey: id === 'fb' ? 'kfb' : 'k', baseUrl: 'b', apiModelId: id === 'fb' ? 'fb-api' : 'm' }),
    buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })) }),
    streamProviderCompletion: async (o: any) => {
      llmPayloads.push(o.payload);
      const step = script.shift();
      if (!step) throw new Error(`脚本耗尽:第 ${llmPayloads.length} 次 LLM 调用没有出招`);
      return step(o);
    },
    refreshModelKey: async (id: string) => (refreshKey ? refreshKey(id) : null),
  };
  const fakeBrain: any = {
    llm: fakeLlm,
    users: { getUserById: async () => ({ id: USER, username: 'u' }) },
    memory: { getMemory: async () => ({ content: '' }) },
    models: { hasDirectModel: () => false },
  };
  const fakeBilling: any = {
    canConsumeTokenPoints: async () => ({ ok: true }),
    consumeTokenPoints: async () => ({ ok: true }),
    calculateCost: async () => 0,
    logApiUsage: async () => {},
  };
  configured = { host, brain: fakeBrain, billing: fakeBilling, profile: createTanguProfile({ sandboxMode: 'none' }) };
  configureTangu(configured);
  await runMigration();
  await query(
    `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 't', 'm1', 'user')`,
    [USER],
  );
});

afterEach(() => {
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

const finalStep = (content: string) => () => ({
  content, reasoning: '', toolCalls: [], usage: { prompt_tokens: 10, completion_tokens: 5 }, finishReason: 'stop',
});
const todoWriteStep = (todos: Array<{ content: string; status: string }>) => () => ({
  content: '', reasoning: '',
  toolCalls: [{ id: 'tc1', type: 'function', function: { name: 'todo_write', arguments: JSON.stringify({ todos }) } }],
  usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'stop',
});
const sketchStep = () => () => ({
  content: '', reasoning: '',
  toolCalls: [{
    id: 'sk1', type: 'function',
    function: { name: 'intelligent_ui_html', arguments: JSON.stringify({ html: '<h1 class="fs-title">三方对比</h1>' }) },
  }],
  usage: { prompt_tokens: 10, completion_tokens: 20 }, finishReason: 'stop',
});
/** 上下文里的 user 文本全集(断言脚手架是否被喂给模型)。 */
const userTexts = (payload: any): string => (payload.messages as any[])
  .filter((m) => m.role === 'user')
  .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
  .join('\n---\n');

async function runToSettled(agentConfig: Record<string, any> = {}, msg = '干活', client?: string, clientCapabilities?: string[], extraInput: Record<string, unknown> = {}): Promise<any> {
  await createRun({
    id: 'R1', sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'A1',
    input: { message: msg, userMessageId: 'U1', attachments: [], agentConfig, ...(client ? { client } : {}), ...(clientCapabilities ? { clientCapabilities } : {}), ...extraInput },
  });
  enqueueRun('S', 'R1');
  const t0 = Date.now();
  for (;;) {
    const r = await getRun('R1');
    if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) return r;
    if (Date.now() - t0 > 15_000) throw new Error(`run 未结束(status=${r?.status})`);
    await new Promise((res) => setTimeout(res, 25));
  }
}

describe('Sketch 主动触发交付闸', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const callStep = (name: string, args: Record<string, unknown>) => () => ({
    content: '', reasoning: '',
    toolCalls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'stop',
  });
  const withImages = (generate: () => Promise<any>) => configureTangu({ ...configured, brain: { ...configured.brain, images: { listModels: async () => [{ id: 'img' }], generate } } });
  const nudged = () => llmPayloads.some((p) => userTexts(p).includes('<visual_delivery_check>'));

  it.each([
    ['要图片、画出来了 → 收尾不催', '给我画一张夜里城市天际线的图，当桌面壁纸用。', true, false],
    ['要图片、生图失败 → 照旧催一次', '给我画一张夜里城市天际线的图，当桌面壁纸用。', false, true],
    ['点名流程图、却画成了图片 → 照旧催一次', '画一张从注册到付款的流程图', true, true],
  ])('%s', async (_name, message, works, expected) => {
    withImages(async () => { if (!works) throw new Error('no quota'); return { images: [{ b64: PNG, mime: 'image/png' }] }; });
    script = [callStep('load_tools', { names: ['generate_image'] }), callStep('generate_image', { prompt: 'city skyline at night' }), finalStep('画好了。'), ...(expected ? [finalStep('就这样。')] : [])];
    const run = await runToSettled({ imageModelId: 'img' }, message, 'desktop/2.14.28');
    const results = JSON.stringify(await query<any[]>(`SELECT payload FROM agent_run_events WHERE run_id = 'R1' AND type = 'tool_result'`));
    expect(results).toContain(works ? 'Generated 1 image' : 'no quota'); // 真的画出来 / 真的失败,别空过
    expect(run.status).toBe('done');
    expect(nudged()).toBe(expected);
  }, 20_000);

  // 没报 intelligent-ui-form.v1 的旧客户端:插话换了要的东西,收尾按最新那句判,不沿用开头那句。
  it.each([
    ['图片 → 流程图:插话后又画成图片,照旧催', '给我画一张夜里城市天际线的图，当桌面壁纸用。', '改主意了，画一张流程图', true],
    ['流程图 → 图片:插话后图片画出来了,不催', '画一张从注册到付款的流程图', '改主意了，给我画一张城市夜景的图', false],
  ])('旧客户端插话,%s', async (_name, first, second, expected) => {
    withImages(async () => ({ images: [{ b64: PNG, mime: 'image/png' }] }));
    const draw = callStep('generate_image', { prompt: 'city at night' });
    script = [callStep('load_tools', { names: ['generate_image'] }), ...(expected ? [draw] : [sketchStep()]),
      () => { enqueueSteer('R1', { id: 'steer1', content: second }); return finalStep('画好了。')(); },
      draw, finalStep('换好了。'), ...(expected ? [finalStep('就这样。')] : [])];
    const run = await runToSettled({ imageModelId: 'img' }, first, 'desktop/2.14.28');
    expect(run.status).toBe('done');
    expect(llmPayloads.some((p) => userTexts(p).includes(second))).toBe(true);
    expect(nudged()).toBe(expected);
  }, 20_000);

  it('明确要求对比图:纯文字收尾会被催一次,调 sketch 后正常收尾', async () => {
    script = [
      finalStep('三款产品各有优缺点。'),
      sketchStep(),
      finalStep('图中的主要取舍是协作性和本地性。'),
    ];
    const run = await runToSettled({}, '画一张 Notion、Obsidian 和 Logseq 的定位对比图', 'desktop/2.8.0');
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(3);
    // 2026-09-15 起本轮信号随 TANGU_MEMORY_VOLATILE(缺省 tail)落在最后一条 user 消息,不再进系统提示。
    expect(userTexts(llmPayloads[0])).toContain('Visual-first note for this turn');
    expect(userTexts(llmPayloads[1])).toContain('<visual_delivery_check>');
    expect((llmPayloads[2].messages as any[]).some((m) => m.role === 'tool' && String(m.content).includes('HTML card accepted'))).toBe(true);
    const rows = await query<any[]>(`SELECT content, tool_calls FROM chat_messages WHERE session_id = 'S'`);
    expect(rows.some((r) => String(r.content).includes('visual_delivery_check'))).toBe(false);
    const persisted = rows.find((r) => r.tool_calls);
    const calls = typeof persisted?.tool_calls === 'string' ? JSON.parse(persisted.tool_calls) : persisted?.tool_calls;
    expect(calls?.[0]?.ui_content_offset).toBe('三款产品各有优缺点。'.length);
    // 10-20 改名的兼容层:线上协议仍叫 sketch(已发客户端只认它)→ 落库与上屏事件都叫旧名;发给模型时换回新名(工具表里只有新名)。
    expect(calls?.[0]?.function?.name).toBe('sketch');
    const events = await query<any[]>(`SELECT type, payload FROM agent_run_events WHERE run_id = 'R1' AND type IN ('tool_call', 'tool_result')`);
    expect(events.map((e) => (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload).name)).toEqual(['sketch', 'sketch']);
    expect((llmPayloads[2].messages as any[]).flatMap((m) => m.tool_calls ?? []).map((c: any) => c.function.name)).toEqual(['intelligent_ui_html']);
  }, 20_000);

  it('新客户端也拿线上的旧名(会话会拿到旧版上打开);卡里的新接口名落库前换成旧名;模型照着旧历史叫 sketch 也照样执行', async () => {
    const legacy = () => { const r: any = sketchStep()(); r.toolCalls[0].function.name = 'sketch'; r.toolCalls[0].function.arguments = JSON.stringify({ html: '<button onclick="window.forsionIntelligentUi.ask(\'更多\')">更多</button>' }); return r; };
    script = [legacy, finalStep('看图。')];
    const run = await runToSettled({}, '画一张 Notion、Obsidian 和 Logseq 的定位对比图', 'desktop/2.13.5', ['intelligent-ui.v1', 'intelligent-ui.v2']);
    expect(run.status).toBe('done');
    const [row] = await query<any[]>(`SELECT tool_calls FROM chat_messages WHERE session_id = 'S' AND tool_calls IS NOT NULL`);
    const calls = typeof row.tool_calls === 'string' ? JSON.parse(row.tool_calls) : row.tool_calls;
    expect(calls[0].function.name).toBe('sketch');
    expect(calls[0].function.arguments).toContain('window.forsionSketch.ask');
    const sent = (llmPayloads[1].messages as any[]).flatMap((m) => m.tool_calls ?? []);
    expect(sent.map((c: any) => c.function.name)).toEqual(['intelligent_ui_html']);
    expect(sent[0].function.arguments).toContain('window.forsionIntelligentUi.ask');
    expect((llmPayloads[1].messages as any[]).some((m) => m.role === 'tool' && String(m.content).includes('HTML card accepted'))).toBe(true);
  }, 20_000);

  it('没有要求画图的比较可直接用正文收尾', async () => {
    script = [finalStep('三款产品各有优缺点。')];
    const run = await runToSettled({}, '比较 Notion、Obsidian 和 Logseq 的定位和优缺点', 'desktop/2.8.0');
    expect(run.status).toBe('done');
    expect(llmPayloads).toHaveLength(1);
    expect(userTexts(llmPayloads[0])).not.toContain('Visual-first note for this turn');
  }, 20_000);

  it('纯文字显式退订:不注入本轮信号、不拦收尾', async () => {
    script = [finalStep('用文字给你结论。')];
    const run = await runToSettled({}, '只用文字比较 Notion 和 Obsidian，不要画图', 'desktop/2.8.0');
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(1);
    expect(userTexts(llmPayloads[0])).not.toContain('Visual-first note for this turn');
  }, 20_000);
});

describe('商店卡片之后不再重画(10-17 live:6 次里 2 次 sketch 把插件卡片又画了一遍)', () => {
  const entry = (id: string, author: string) => ({ id, name: 'PDF Notes', author, type: 'amadeus-plugin', source: 'zip', installSlug: `market-${id}`, summary: 'PDF notes', tags: ['pdf'], minAppVersion: '2.13.0', platforms: ['desktop'] });
  const marketStep = (recommend = false) => () => ({
    content: '', reasoning: '',
    toolCalls: [{ id: 'ms1', type: 'function', function: { name: recommend ? 'recommend_marketplace_plugin' : 'search_marketplace', arguments: JSON.stringify(recommend ? { id: 'a1' } : { query: 'pdf' }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'stop',
  });
  const toolText = (payload: any, id: string) => String((payload.messages as any[]).find((m) => m.role === 'tool' && m.tool_call_id === id)?.content || '');

  it('本 run 已出商店卡片 → sketch 不执行、回一句让模型用文字说', async () => {
    configureTangu({ ...configured, brain: { ...configured.brain, marketplace: { list: async () => [entry('a1', 'Alice'), entry('b2', 'Bob')], detail: async () => entry('a1', 'Alice') } } });
    script = [marketStep(true), sketchStep(), finalStep('这个候选可以整理 PDF 笔记。')];
    const run = await runToSettled({}, '帮我在商店找 PDF 笔记插件,推荐两个候选', 'desktop/2.13.4', ['marketplace-cards.v2']);
    expect(run.status).toBe('done');
    expect(toolText(llmPayloads[2], 'sk1')).toContain('already shown as plugin cards');
  }, 20_000);

  it('keeps recommendation JSON intact in events and history when the model gets a preview', async () => {
    const long = { ...entry('a1', 'Alice'), name: '阅读笔记'.repeat(60), summary: '保存原文位置'.repeat(60), description: '阅读笔记保存原文位置'.repeat(155).slice(0, 1500), readme: 'Long listing README'.repeat(500) };
    const llm = {
      ...configured.brain.llm,
      resolveModelAndKey: async (id: string) => {
        const resolved = await configured.brain.llm.resolveModelAndKey(id);
        return { ...resolved, model: { ...resolved.model, contextWindow: 40960 } }; // 装得下系统提示和本轮附注(不先触发压缩),又小到工具结果要给预览
      },
    };
    configureTangu({ ...configured, brain: { ...configured.brain, llm, marketplace: { list: async () => [long], detail: async () => long } } });
    script = [marketStep(true), finalStep('这个插件整理阅读摘录。')];
    const run = await runToSettled({}, '推荐一个 PDF 笔记插件', 'desktop/2.13.4', ['marketplace-cards.v2']);
    expect(run.status).toBe('done');
    expect(toolText(llmPayloads[1], 'ms1')).toContain('omitted');
    const [event] = await query<any[]>(`SELECT payload FROM agent_run_events WHERE run_id = 'R1' AND type = 'tool_result'`);
    const [message] = await query<any[]>(`SELECT tool_results FROM chat_messages WHERE session_id = 'S' AND role = 'model'`);
    const wire = JSON.parse(event.payload);
    const [saved] = JSON.parse(message.tool_results);
    expect(JSON.parse(wire.result).items[0]).toMatchObject({ id: long.id, description: long.description });
    expect(saved.content).toBe(wire.result);
    expect(JSON.parse(saved.content).items[0].readme).toBeUndefined();
  }, 20_000);

  it('同一批先推荐再画:推荐完成后不再重画', async () => {
    configureTangu({ ...configured, brain: { ...configured.brain, marketplace: { list: async () => [entry('a1', 'Alice'), entry('b2', 'Bob')], detail: async () => entry('a1', 'Alice') } } });
    const both = () => () => ({ ...marketStep(true)(), toolCalls: [...marketStep(true)().toolCalls, ...sketchStep()().toolCalls] });
    script = [both(), finalStep('两个候选作者不同。')];
    const run = await runToSettled({}, '帮我在商店找 PDF 笔记插件,推荐两个候选', 'desktop/2.13.4', ['marketplace-cards.v2']);
    expect(run.status).toBe('done');
    expect(toolText(llmPayloads[1], 'sk1')).toContain('already shown as plugin cards');
  }, 20_000);

  it('负对照:用户点名要图 → sketch 照常执行', async () => {
    configureTangu({ ...configured, brain: { ...configured.brain, marketplace: { list: async () => [entry('a1', 'Alice'), entry('b2', 'Bob')], detail: async () => entry('a1', 'Alice') } } });
    script = [marketStep(true), sketchStep(), finalStep('图里是商店的候选。')];
    const run = await runToSettled({}, '在商店找 PDF 笔记插件,画一张对比图给我', 'desktop/2.13.4', ['marketplace-cards.v2']);
    expect(run.status).toBe('done');
    expect(toolText(llmPayloads[2], 'sk1')).toContain('HTML card accepted');
  }, 20_000);
  it('仅搜索不算展示卡片', async () => {
    configureTangu({ ...configured, brain: { ...configured.brain, marketplace: { list: async () => [entry('a1', 'Alice')], detail: async () => null } } });
    script = [marketStep(), sketchStep(), finalStep('已画图。')];
    const run = await runToSettled({}, '帮我搜一搜 PDF 笔记插件', 'desktop/2.13.4', ['marketplace-cards.v2']);
    expect(run.status).toBe('done');
    expect(toolText(llmPayloads[2], 'sk1')).toContain('HTML card accepted');
  }, 20_000);
});

describe('中流断线恢复', () => {
  it('吐过帧后断线:段切分落库 + <stream_resume> 续写,run 照常 done;脚手架不落库', async () => {
    script = [
      (o) => { o.onToken?.('前半段,'); throw new TypeError('fetch failed'); }, // 中流断线(可重试类)
      finalStep('后半段收尾。'),
    ];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2);

    // 续写轮的上下文:半截正文以 assistant 轮在场 + <stream_resume> 指令在场
    const msgs2 = llmPayloads[1].messages as any[];
    expect(msgs2.some((m) => m.role === 'assistant' && String(m.content).includes('前半段'))).toBe(true);
    expect(userTexts(llmPayloads[1])).toContain('<stream_resume>');

    // 落库:两段助手消息(半截段 + 续写段),半截内容没丢
    const rows = await query<any[]>(`SELECT role, content FROM chat_messages WHERE session_id = 'S' ORDER BY timestamp ASC`);
    const modelRows = rows.filter((r) => r.role === 'model');
    expect(modelRows.length).toBe(2);
    expect(String(modelRows[0].content)).toContain('前半段');
    expect(String(modelRows[1].content)).toContain('后半段收尾');
    // 公约:脚手架绝不落库
    expect(rows.some((r) => String(r.content).includes('<stream_resume>'))).toBe(false);
  }, 20_000);
});

describe('中流断线恢复 · 边界(Codex 评审 #5)', () => {
  it('maxIterations=1 的末轮断线:续写不消耗迭代额度,同迭代重进,不以半截假 done', async () => {
    script = [
      (o) => { o.onToken?.('半截'); throw new TypeError('fetch failed'); },
      finalStep('完整收尾。'),
    ];
    const run = await runToSettled({ maxIterations: 1 });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2); // 修复前:循环耗尽,第二次调用根本不会发生
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S' AND role = 'model' ORDER BY timestamp ASC`);
    expect(String(rows.pop()!.content)).toContain('完整收尾');
  }, 20_000);
});

describe('完成度审计', () => {
  it('收尾时 todo 有未完项 → 回灌 <completion_audit>(含清单)续跑;只审一次;不落库', async () => {
    script = [
      todoWriteStep([{ content: '任务A', status: 'completed' }, { content: '任务B', status: 'pending' }]),
      finalStep('先收个尾。'), // 收尾企图:todo 还有任务B → 应被审计拦下
      finalStep('把任务B也处理完了。'), // 第二次收尾:auditNudged 放行(todo 仍未完也不再拦 = 只审一次)
    ];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(3);
    const audit = userTexts(llmPayloads[2]);
    expect(audit).toContain('<completion_audit>');
    expect(audit).toContain('任务B'); // 清单全文回灌
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S'`);
    expect(rows.some((r) => String(r.content).includes('<completion_audit>'))).toBe(false);
  }, 20_000);

  it('纯 reasoning 收尾企图被审计拦下续跑:providerItems(replay 态)不丢(Codex 终审 #2)', async () => {
    script = [
      todoWriteStep([{ content: '任务A', status: 'pending' }]),
      // 收尾企图:正文为空、只有 reasoning items(Responses 纯思考轮)→ 审计续跑时必须保住 replay 态
      () => ({
        content: '', reasoning: '', toolCalls: [],
        usage: { prompt_tokens: 10, completion_tokens: 5 }, finishReason: 'stop',
        outputItems: [{ type: 'reasoning', id: 'rs_x', encrypted_content: 'ENC' }],
      }),
      finalStep('处理完了。'),
    ];
    const r = await runToSettled();
    expect(r.status).toBe('done');
    expect(llmPayloads.length).toBe(3);
    expect(userTexts(llmPayloads[2])).toContain('<completion_audit>'); // 确认走的是审计续跑路径
    const replayed = (llmPayloads[2].messages as any[]).find(
      (m) => m.role === 'assistant' && Array.isArray(m.providerItems) && m.providerItems.length,
    );
    expect(replayed, '续跑轮必须带回 reasoning replay 态').toBeTruthy();
    expect(replayed.providerItems[0].encrypted_content).toBe('ENC');
  });

  it('todo 全完成 → 不审计,直接收尾', async () => {
    script = [
      todoWriteStep([{ content: '任务A', status: 'completed' }]),
      finalStep('全部完成。'),
    ];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2);
  }, 20_000);
});

describe('验证回路(/verify)', () => {
  it('验证命令红 → <verify_failed> 带输出尾巴回灌;两轮仍红 → 终稿如实标注;脚手架不落库', async () => {
    script = [
      todoWriteStep([{ content: 'x', status: 'completed' }]), // usedTools=true 且 todo 全完成(隔离审计)
      finalStep('做完了。'), // 收尾企图 1:verify 第 1 轮红 → 回灌逼修
      finalStep('修好了。'), // 收尾企图 2:verify 第 2 轮仍红 → 到顶,如实标注收尾
    ];
    const run = await runToSettled({ execMode: 'host', cwd: home, verifyCommand: 'echo BOOM >&2; exit 3' });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(3);
    const vf = userTexts(llmPayloads[2]);
    expect(vf).toContain('<verify_failed>');
    expect(vf).toContain('BOOM'); // 输出尾巴回灌
    expect(vf).toContain('exit 3');
    const rows = await query<any[]>(`SELECT role, content FROM chat_messages WHERE session_id = 'S'`);
    const finalRow = rows.filter((r) => r.role === 'model').pop();
    expect(String(finalRow!.content)).toContain('验证命令未通过'); // 最后仍红必须如实告知,不许装绿
    expect(rows.some((r) => String(r.content).includes('<verify_failed>'))).toBe(false);
  }, 20_000);

  it('验证命令执行期间 abort:命令被杀、run 走 aborted 而非带着验证结果假 done(Codex 评审 #6)', async () => {
    script = [
      todoWriteStep([{ content: 'x', status: 'completed' }]),
      finalStep('做完了。'),
    ];
    await createRun({
      id: 'R1', sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'A1',
      input: { message: '干活', userMessageId: 'U1', attachments: [], agentConfig: { execMode: 'host', cwd: home, verifyCommand: 'sleep 30' } },
    });
    enqueueRun('S', 'R1');
    // 等 loop 走到 verifying(两次 LLM 调用都发生后进入 sleep 30),再打断
    const t0 = Date.now();
    while (llmPayloads.length < 2) {
      if (Date.now() - t0 > 10_000) throw new Error('未进入验证阶段');
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 300)); // 给 spawn 一点起身时间
    abortRun('R1');
    const settled = Date.now();
    for (;;) {
      const r = await getRun('R1');
      if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) {
        expect(String(r.status)).toBe('aborted');
        expect(Date.now() - settled).toBeLessThan(5_000); // sleep 30 被杀,不是干等 30s
        break;
      }
      if (Date.now() - settled > 8_000) throw new Error('abort 后 run 未及时终结(验证命令没被杀?)');
      await new Promise((r2) => setTimeout(r2, 25));
    }
  }, 25_000);

  it('验证命令绿 → 一次通过,不多跑轮次', async () => {
    script = [
      todoWriteStep([{ content: 'x', status: 'completed' }]),
      finalStep('做完了。'),
    ];
    const run = await runToSettled({ execMode: 'host', cwd: home, verifyCommand: 'true' });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2);
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S' AND role = 'model'`);
    expect(String(rows.pop()!.content)).not.toContain('验证命令未通过');
  }, 20_000);
});

describe('计划提交兜底(2026-08-18 真机:模型把计划当普通文本回完就收尾)', () => {
  it('planMode 下收尾未调 exit_plan_mode → 回灌 <plan_submit_check> 续跑;只催一次;不落库', async () => {
    script = [
      finalStep('小计划:1. 读 a.txt 2. 追加一行。'), // 纯文本计划 = 用户没有批准入口
      finalStep('那我就不提交了。'), // 第二次收尾:planNudged 已用掉 → 放行(plan 模式也用于问答)
    ];
    const run = await runToSettled({ execMode: 'host', cwd: home, planMode: true });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2); // 催了一次(否则只会有 1 次调用)

    expect(userTexts(llmPayloads[1])).toContain('<plan_submit_check>');
    // 上一轮的纯文本计划要以 assistant 轮在场,否则模型看不懂在催什么
    expect((llmPayloads[1].messages as any[]).some((m) => m.role === 'assistant' && String(m.content).includes('小计划'))).toBe(true);

    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S'`);
    expect(rows.some((r) => String(r.content).includes('plan_submit_check'))).toBe(false); // 脚手架不落库
  }, 20_000);

  it('本 run 已调 exit_plan_mode 并获批 → 收尾不再催(否则重交计划、弹第二张卡)', async () => {
    script = [
      () => ({
        content: '', reasoning: '',
        toolCalls: [{ id: 'ep1', type: 'function', function: { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '1. 读 a.txt\n2. 追加一行' }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 }, finishReason: 'stop',
      }),
      finalStep('计划已批准,开始执行前先收尾。'),
    ];
    // 计划卡 = inquiry:台架替用户点「批准,退出计划模式(手动开始)」
    const off = subscribe('R1', (ev) => {
      if (ev.type === 'inquiry_request') setTimeout(() => resolveInquiry(ev.payload.inquiryId, '批准,退出计划模式(手动开始)'), 0);
    });
    try {
      const run = await runToSettled({ execMode: 'host', cwd: home, planMode: true });
      expect(run.status).toBe('done');
      expect(llmPayloads.length).toBe(2); // 修前是 3:批准后的收尾又被 <plan_submit_check> 拦下
      expect(userTexts(llmPayloads[1])).not.toContain('<plan_submit_check>');
    } finally { off(); }
  }, 20_000);

  it('负对照:非 planMode 收尾不催(否则普通会话每轮都被拦)', async () => {
    script = [finalStep('做完了。')];
    const run = await runToSettled({ execMode: 'host', cwd: home });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);
});

describe('动作兑现兜底(10-02 live:luna 说「我这就写」就收尾,零工具调用)', () => {
  it('要了动作 + 零工具 + 回复只承诺 → 回灌 <action_delivery_check> 续跑;只催一次;不落库', async () => {
    script = [finalStep('好，我这就写进去。'), finalStep('写不了,这里没有文件工具。')];
    const run = await runToSettled({ execMode: 'host', cwd: home }, '在我的工作文件夹里建一个 a.md,写上:你好');
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(2);
    expect(userTexts(llmPayloads[1])).toContain('<action_delivery_check>');
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S'`);
    expect(rows.some((r) => String(r.content).includes('action_delivery_check'))).toBe(false);
  }, 20_000);

  it('负对照:纯聊天没要动作 → 不催', async () => {
    script = [finalStep('我记住你了。累了就靠着我。')];
    const run = await runToSettled({ execMode: 'host', cwd: home }, '今天好累，陪我说说话');
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);

  it('下一轮是收尾轮(不给工具)→ 不催,催了也做不了(Codex 10-02)', async () => {
    script = [finalStep('好，我这就写进去。')];
    const run = await runToSettled({ execMode: 'host', cwd: home, maxIterations: 2 }, '在我的工作文件夹里建一个 a.md');
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);
});

describe('凭证失效续期(反馈 6a239e58:xAI 订阅 token 过期,502 被当网络抖动用旧 token 重试)', () => {
  const expired = () => { throw new LlmError(502, '{"error":"Invalid or expired credentials (auth_kind=bearer, upstream=PermissionDenied)"}'); };

  it('上游报凭证失效 → 强制续期一次 → 用新 token 立刻重试,run 照常 done', async () => {
    const keys: string[] = [];
    let refreshed = 0;
    refreshKey = async () => { refreshed++; return 'k2'; };
    script = [(o) => { keys.push(o.apiKey); return expired(); }, (o) => { keys.push(o.apiKey); return finalStep('好了')(); }];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(keys).toEqual(['k', 'k2']);
    expect(refreshed).toBe(1);
  }, 20_000);

  it('续不了(不是订阅登录 / refresh_token 也失效)→ 直接失败,不用旧 token 白重试三轮', async () => {
    script = [expired];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);

  it('续完仍被拒 → 不再续第二次', async () => {
    let refreshed = 0;
    refreshKey = async () => { refreshed++; return `k${refreshed + 1}`; };
    script = [expired, expired];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(refreshed).toBe(1);
    expect(llmPayloads.length).toBe(2);
  }, 20_000);

  it('负对照:普通 502 照旧按瞬时抖动重试,不触发续期', async () => {
    let refreshed = 0;
    refreshKey = async () => { refreshed++; return 'k2'; };
    script = [() => { throw new LlmError(502, 'Bad Gateway'); }, finalStep('好了')];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(refreshed).toBe(0);
  }, 20_000);
});

describe('回灌的加密推理被拒(借鉴 magpie 第三轮 19,10-28)', () => {
  const foreign = () => { throw Object.assign(new LlmError(400, 'The encrypted content for item rs_ could not be verified. Reason: Encrypted content could not be decrypted or parsed.'), { code: 'invalid_encrypted_content' }); };
  const reasoningToolStep = () => () => ({
    ...todoWriteStep([{ content: '任务A', status: 'completed' }])(),
    outputItems: [{ type: 'reasoning', id: 'rs_x', encrypted_content: 'ENC' }, { type: 'function_call', call_id: 'tc1', name: 'todo_write', arguments: '{}' }],
  });
  const withItems = (p: any) => (p.messages as any[]).filter((m) => Array.isArray(m.providerItems) && m.providerItems.length).length;
  const statusOf = (phase: string) => query<any[]>(`SELECT payload FROM agent_run_events WHERE run_id = 'R1' AND type = 'status'`)
    .then((rows) => rows.map((r) => JSON.parse(r.payload)).filter((p) => p.phase === phase)).catch(() => []);

  it('被拒:拿掉推理条目重发这一轮,成了;发 reasoning_dropped', async () => {
    script = [reasoningToolStep(), foreign, finalStep('好了')];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(llmPayloads.map(withItems)).toEqual([0, 1, 0]);
    expect((await statusOf('reasoning_dropped'))[0]).toMatchObject({ dropped: 1 });
  }, 20_000);

  it('只重发一次:拿掉之后还被拒就停下报错', async () => {
    script = [reasoningToolStep(), foreign, foreign];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(3);
  }, 20_000);

  it('流里来的被拒(502)也只重发一次:拿掉之后再被拒不走网关抖动的三次重试', async () => {
    const foreign502 = () => { throw Object.assign(new LlmError(502, 'The encrypted content for item rs_ could not be verified.'), { code: 'invalid_encrypted_content' }); };
    script = [reasoningToolStep(), foreign502, foreign502, finalStep('不该走到这')];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(3);
  }, 20_000);

  it('本来就没带推理:不重发(一模一样的请求只会再被拒)', async () => {
    script = [foreign];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(1);
    expect(await statusOf('reasoning_dropped')).toEqual([]);
  }, 20_000);
});

describe('额度用完接力(借鉴 magpie 方案 2,10-28)', () => {
  const quota = () => { throw Object.assign(new LlmError(429, 'The usage limit has been reached (resets in ~60 min)'), { resetsAt: Date.now() + 3_600_000 }); };
  const setFallback = (models: Record<string, unknown>) => writeFileSync(join(home, 'config.json'), JSON.stringify({ models }));
  beforeEach(() => __resetQuotaRelay());
  const statusOf = (phase: string) => query<any[]>(`SELECT payload FROM agent_run_events WHERE run_id = 'R1' AND type = 'status'`)
    .then((rows) => rows.map((r) => JSON.parse(r.payload)).filter((p) => p.phase === phase)).catch(() => []);

  it('没设后备:照今天的行为停下报错,只发一次请求', async () => {
    script = [quota];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);

  it('设了后备:还没吐字就换后备重发这一轮,发「改用了」事件,回答记实际模型和来由', async () => {
    setFallback({ quotaFallback: 'fb' });
    const keys: string[] = [];
    script = [(o) => { keys.push(o.apiKey); return quota(); }, (o) => { keys.push(o.apiKey); return finalStep('用后备答完了')(); }];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(keys).toEqual(['k', 'kfb']);
    const ev = await statusOf('model_fallback');
    expect(ev[0]).toMatchObject({ reason: 'quota', from: 'm1', to: 'fb', toName: 'Fallback' });
    const rows = await query<any[]>(`SELECT model_id, origin FROM chat_messages WHERE session_id = 'S' AND role = 'model'`);
    expect(rows.at(-1)).toMatchObject({ model_id: 'fb', origin: 'fallback:quota' });
  }, 20_000);

  it('后备也用完:停下报错,不往下找', async () => {
    setFallback({ quotaFallback: 'fb' });
    script = [quota, quota];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(llmPayloads.length).toBe(2);
  }, 20_000);

  it('「换之前先问我」开着:不换,这一轮停下,报错带上后备模型', async () => {
    setFallback({ quotaFallback: 'fb', quotaFallbackAsk: true });
    script = [quota];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('[quota_fallback_ask:fb]');
    expect(llmPayloads.length).toBe(1);
  }, 20_000);

  it('下一轮:重置时间没到就直接用后备,不再白发一次原模型', async () => {
    setFallback({ quotaFallback: 'fb' });
    script = [quota, finalStep('第一轮')];
    expect((await runToSettled()).status).toBe('done');
    const keys: string[] = [];
    script = [(o) => { keys.push(o.apiKey); return finalStep('第二轮')(); }];
    await query(`DELETE FROM agent_runs WHERE id = 'R1'`).catch(() => {});
    await query(`DELETE FROM agent_run_events WHERE run_id = 'R1'`).catch(() => {});
    expect((await runToSettled()).status).toBe('done');
    expect(keys).toEqual(['kfb']);
  }, 20_000);

  it('这一轮已经答过一步(工具轮)再撞上额度:不换,免得一段回答拼了两个模型', async () => {
    setFallback({ quotaFallback: 'fb' });
    const keys: string[] = [];
    script = [(o) => { keys.push(o.apiKey); return todoWriteStep([{ content: '任务A', status: 'completed' }])(); }, (o) => { keys.push(o.apiKey); return quota(); }];
    const run = await runToSettled();
    expect(run.status).toBe('failed');
    expect(keys).toEqual(['k', 'k']);
    expect(await statusOf('model_fallback')).toEqual([]);
  }, 20_000);

  it('「先问我」卡上点了「改用 X」(quotaFallbackNow):这一轮直接用后备,照样发事件、记来由', async () => {
    setFallback({ quotaFallback: 'fb', quotaFallbackAsk: true });
    const keys: string[] = [];
    script = [(o) => { keys.push(o.apiKey); return finalStep('用后备答完了')(); }];
    const run = await runToSettled({}, '干活', undefined, undefined, { quotaFallbackNow: true });
    expect(run.status).toBe('done');
    expect(keys).toEqual(['kfb']);
    expect((await statusOf('model_fallback'))[0]).toMatchObject({ reason: 'quota', to: 'fb' });
    const rows = await query<any[]>(`SELECT model_id, origin FROM chat_messages WHERE session_id = 'S' AND role = 'model'`);
    expect(rows.at(-1)).toMatchObject({ model_id: 'fb', origin: 'fallback:quota' });
  }, 20_000);

  it('负对照:秒级限流(rate limit)照旧退避重试,不换模型', async () => {
    setFallback({ quotaFallback: 'fb' });
    const keys: string[] = [];
    script = [(o) => { keys.push(o.apiKey); throw new LlmError(429, 'Rate limit reached, retry in 1s'); }, (o) => { keys.push(o.apiKey); return finalStep('好了')(); }];
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(keys).toEqual(['k', 'k']);
  }, 20_000);
});

describe('轮数上限(10-25:交互 run 默认不限)', () => {
  // 95 轮工具调用再收尾:旧默认 90 会在第 90 次调用剥掉工具、追加耗尽提示(用户 10-25 导出:48 分钟、113 次调用的正常任务被截)。
  const longScript = () => [
    ...Array.from({ length: 95 }, () => todoWriteStep([{ content: '任务A', status: 'completed' }])), // todo 全完成,隔离完成度审计
    finalStep('全部完成。'),
  ];
  const finalText = async () => {
    const rows = await query<any[]>(`SELECT role, content FROM chat_messages WHERE session_id = 'S'`);
    return String(rows.filter((r) => r.role === 'model').pop()?.content ?? '');
  };

  it('会话 / Agent 都没设上限 → 跑满 95 轮工具后自然收尾,没有末轮提示与耗尽提示', async () => {
    script = longScript();
    const run = await runToSettled();
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(96);
    expect(llmPayloads.some((p) => userTexts(p).includes('final iteration'))).toBe(false);
    expect(await finalText()).not.toContain('最大循环轮数');
  }, 30_000);

  it('负对照:显式 /loop 90 照旧在第 90 次调用收尾并点名来源', async () => {
    script = longScript();
    const run = await runToSettled({ maxIterations: 90 });
    expect(run.status).toBe('done');
    expect(llmPayloads.length).toBe(90);
    expect(userTexts(llmPayloads[89])).toContain('final iteration');
    expect(await finalText()).toContain('已达到最大循环轮数(90 轮,来自本会话 /loop 设置)');
  }, 30_000);
});
