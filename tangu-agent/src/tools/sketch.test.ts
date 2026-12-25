import { describe, expect, it } from 'vitest';
import { createTanguProfile, createAiStudioProfile } from '../profiles/index.js';
import { getToolDefinitions, getToolCapabilities, executeTool } from './registry.js';
import type { ToolContext } from './toolTypes.js';
import { SKETCH_LESS_NOTE, SKETCH_SECTION, htmlCardToWire, sketchEnabledFor, sketchTurnSignalFor, visualsPrefOf, withHtmlCardName } from './builtin/sketch.js';
import { RENDER_RECEIPTS_CAP, closeRenderReceipts, hasPendingRenderReceipts, resolveRenderReceipt } from '../services/renderReceipts.js';
import { normalizeClientCapabilities } from '../routes/runs.js';

const toolNames = (ctx: ToolContext): string[] => getToolDefinitions(ctx).map((t) => t.function.name);

const tangu = createTanguProfile({ sandboxMode: 'none' });
const aiStudio = createAiStudioProfile();
const base = { userId: 'u1', sessionId: 's1' };

describe('sketch visibility gating (GUI client tag)', () => {
  it('is visible for a desktop client on the local tangu profile', () => {
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0' })).toContain('intelligent_ui_html');
  });

  it('is visible for web clients on the cloud ai-studio profile (sandbox mode)', () => {
    expect(toolNames({ ...base, appId: aiStudio.appId, profile: aiStudio, execMode: 'sandbox', client: 'web/1.2.3' })).toContain('intelligent_ui_html');
  });

  it('is hidden on the Capacitor-native mobile app (addJavascriptInterface bridge reaches sandboxed frames)', () => {
    expect(toolNames({ ...base, appId: aiStudio.appId, profile: aiStudio, execMode: 'sandbox', client: 'mobile/2.7.9' })).not.toContain('intelligent_ui_html');
  });

  it('is hidden without a client tag (TUI / automation / non-Desktop channel host)', () => {
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host' })).not.toContain('intelligent_ui_html');
  });

  it('is hidden in a channel-bound desktop session (the remote surface is plain text)', () => {
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0', channelSession: true })).not.toContain('intelligent_ui_html');
    expect(sketchEnabledFor({ client: 'desktop/2.8.0', channelSession: true })).toBe(false);
  });

  it('is hidden for cli/tui client tags', () => {
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'cli/1.0.0' })).not.toContain('intelligent_ui_html');
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'tui/1.0.0' })).not.toContain('intelligent_ui_html');
  });

  it('is hidden inside delegated subagents even under a GUI client (client leaks via ctx spread)', () => {
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0', subAgentDepth: 1 })).not.toContain('intelligent_ui_html');
  });

  it('is hidden when the user set interface visuals to off (ui_settings snapshot), visible for less/auto/unknown', () => {
    const gui = { client: 'desktop/2.13.0' };
    expect(sketchEnabledFor({ ...gui, uiSettings: { visuals: { value: 'off' } } })).toBe(false);
    expect(sketchEnabledFor({ ...gui, uiSettings: { visuals: { value: 'less' } } })).toBe(true);
    expect(sketchEnabledFor({ ...gui, uiSettings: { visuals: { value: 'auto' } } })).toBe(true);
    expect(sketchEnabledFor({ ...gui, uiSettings: { visuals: { value: 'garbage' } } })).toBe(true);
    expect(sketchEnabledFor(gui)).toBe(true);
    // 同一判定也管工具表:off 的 run 里模型拿不到 sketch。
    const ctx = { ...base, appId: tangu.appId, profile: tangu, execMode: 'host' as const, client: 'desktop/2.13.0', uiSettings: { visuals: { value: 'off' } } };
    expect(toolNames(ctx)).not.toContain('intelligent_ui_html');
    expect(visualsPrefOf({ visuals: { value: 'off' } })).toBe('off');
    expect(visualsPrefOf(undefined)).toBe('auto');
  });

  it('the run-frozen ctx.visuals wins over uiSettings refreshed mid-run by set_ui_setting (prompt and gate stay consistent)', () => {
    const gui = { client: 'desktop/2.13.0' };
    // run 开始时 auto(提示段已催画),中途回执把 uiSettings 改成 off → 工具仍在,与提示一致;下一次 run 才按 off 走
    expect(sketchEnabledFor({ ...gui, visuals: 'auto', uiSettings: { visuals: { value: 'off' } } })).toBe(true);
    expect(sketchEnabledFor({ ...gui, visuals: 'off', uiSettings: { visuals: { value: 'auto' } } })).toBe(false);
    expect(sketchEnabledFor({ ...gui, visuals: 'less' })).toBe(true);
  });

  it('is appended after existing tools (append-only prefix discipline)', () => {
    const names = toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0' });
    expect(names.indexOf('intelligent_ui_html')).toBeGreaterThan(names.indexOf('search_sessions'));
  });
});

describe('sketch prompt section (trigger)', () => {
  it('is gated by the same predicate as the tool itself (no drift between the two sites)', () => {
    const gui = { client: 'desktop/2.8.0' };
    expect(sketchEnabledFor(gui)).toBe(true);
    expect(sketchEnabledFor({ client: 'cli/1.0.0' })).toBe(false);
    expect(sketchEnabledFor({})).toBe(false);
    expect(sketchEnabledFor({ ...gui, subAgentDepth: 1 })).toBe(false);
    // 判定源真的是同一个:门开着时工具在场,门关着时不在场
    expect(toolNames({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', ...gui })).toContain('intelligent_ui_html');
  });

  it('stays out of plan mode, where a central read-only filter already drops the tool', () => {
    // 提示段在场 ⟺ 工具在场。计划模式的只读白名单里没有 sketch,提示段也必须一起缺席,
    // 否则模型照着段落去调一个不存在的工具,白烧一轮。
    const plan = { ...base, appId: tangu.appId, profile: tangu, execMode: 'host' as const, client: 'desktop/2.8.0', planMode: true };
    expect(toolNames(plan)).not.toContain('intelligent_ui_html');
    expect(sketchEnabledFor({ client: 'desktop/2.8.0', planMode: true })).toBe(false);
  });

  it('tells the model when to draw and gives it a composition floor', () => {
    expect(SKETCH_SECTION).toContain('intelligent_ui_html');
    expect(SKETCH_SECTION.toLowerCase()).toContain('compare');
    expect(SKETCH_SECTION.toLowerCase()).toContain('timeline');
    expect(SKETCH_SECTION).toContain('Do not wait for the user');
    expect(SKETCH_SECTION).toContain('Do not force every card');
    expect(SKETCH_SECTION).toContain('window.forsionIntelligentUi.setState');
    expect(SKETCH_SECTION).toContain('320px');
    expect(SKETCH_SECTION).toContain('comparison/ranking');
    expect(SKETCH_SECTION).toContain('hierarchy/architecture');
  });

  it('teaches progressive ordering and the ask() channel (card -> next user message), with a less-visuals note', () => {
    expect(SKETCH_SECTION).toContain('renders progressively');
    expect(SKETCH_SECTION).toContain('window.forsionIntelligentUi.ask(');
    expect(SKETCH_SECTION).toContain('never call it on load');
    expect(SKETCH_LESS_NOTE).toContain('only when they explicitly ask');
    const def = getToolDefinitions({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.13.0' })
      .find((t) => t.function.name === 'intelligent_ui_html');
    expect(def?.function.description).toContain('forsionIntelligentUi.ask(');
    expect(def?.function.description).toContain('.copy(');
    expect(def?.function.description).toContain('fs-compare');
    expect(def?.function.description).toContain('fs-layers');
    expect(def?.function.description).toContain('--fs-signal');
    expect(SKETCH_SECTION).toContain('layered stacks -> `fs-layers`; trees, decision branches, loops or arbitrary links -> inline SVG');
    expect(SKETCH_SECTION).toContain('JSON `<script>` stays inside its own tag');
    expect(SKETCH_SECTION).toContain('`fs-layers` (layered');
    expect(SKETCH_SECTION).toContain('fs-choice');
    expect(SKETCH_SECTION).toContain('fs-checklist');
    expect(SKETCH_SECTION).toContain('never add inline `style` attributes');
    expect(SKETCH_SECTION).toContain('window.forsionIntelligentUi.copy(');
  });

  it('description carries the theme contract (the model can only use vars it is told about)', () => {
    const def = getToolDefinitions({ ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0' })
      .find((t) => t.function.name === 'intelligent_ui_html');
    const d = def?.function.description || '';
    for (const v of ['--fs-bg', '--fs-text', '--fs-muted', '--fs-border', '--fs-rule', '--fs-accent', '--fs-s1']) {
      expect(d).toContain(v);
    }
    expect(d).toContain('never hardcode colors');
    expect(d).toContain('transparent card canvas');
    for (const cls of ['fs-header', 'fs-title', 'fs-subtitle', 'fs-plot', 'fs-source', 'fs-stat-grid', 'fs-bar-track']) {
      expect(d).toContain(cls);
    }
  });
});

describe('sketch proactive turn signal', () => {
  it('treats an explicit visual request as mandatory delivery', () => {
    const s = sketchTurnSignalFor('请画一张从注册到支付的用户旅程图');
    expect(s?.kind).toBe('explicit');
    expect(s?.section).toContain('Call `intelligent_ui_html` before finishing');
  });

  // 「画一张…图」说的可能是图片也可能是图解:没点出图解种类的,提醒里写明图片画出来就算交付,收尾也据 pictureFits 让位。
  it.each([
    '给我画一张夜里城市天际线的图，当桌面壁纸用。',
    '给我画一张雨后城市街头的图。',
    '生成一张小猫的图片',
    '画一张插图，配这篇童话',
    '帮我做一张活动海报的图，上面写时间和地点',
    '给我画一张比较可爱的猫的图',
    '画一张中秋月饼图',
    '给我画一张看板娘的图',
    '画一张说明书封面的图',
    '给我画一张海报，图上写说明文字',
    'Make me a pencil sketch of my cat.',
  ])('leaves room for a picture when no kind of diagram is named: %s', (message) => {
    for (const nativeUi of [false, true]) {
      const s = sketchTurnSignalFor(message, 'auto', nativeUi);
      expect(s).toMatchObject({ kind: 'explicit', pictureFits: true });
      expect(s?.section).toContain('do not add a card beside it');
      expect(s?.section).toContain('`intelligent_ui_html` before finishing'); // 要的其实是图解时照旧让它出卡
    }
  });

  it.each([
    '画一张流程图',
    '画一张用户从注册到付款的流程图。',
    '画张图解释一下',
    '画张图解释一下 TCP 三次握手。',
    '画一张图说明手机怎么换壁纸',
    '画一张图来解释一下',
    '画一张说明 TCP 三次握手的图',
    '画一张图演示一下冒泡排序',
    '解释日食，画一张图',
    '画一张示意图',
    '画一张 Notion、Obsidian 和 Logseq 的定位对比图',
    '画张图比较东京、大阪、京都的人口',
    '画一张饼图',
    '画一张壁纸的图，再画一张流程图说明配色',
    'Draw a diagram of a tree.',
    'Show a pie chart of the shares.',
  ])('keeps a named diagram mandatory: %s', (message) => {
    const s = sketchTurnSignalFor(message);
    expect(s?.kind).toBe('explicit');
    expect(s?.pictureFits).toBeUndefined();
    expect(s?.section).toContain('Call `intelligent_ui_html` before finishing');
  });

  it.each(['画一张壁纸', '画一张夏日海边的壁纸。', '画一幅插画', '做一张海报'])('never demands a card for a picture named without the word 图: %s', (message) => {
    expect(sketchTurnSignalFor(message)).toBeUndefined();
    expect(sketchTurnSignalFor(message, 'auto', true, true, true, true)?.kind).not.toBe('explicit');
  });

  it('keeps the wording for clients without HTML cards', () => {
    const s = sketchTurnSignalFor('给我画一张夜里城市天际线的图，当桌面壁纸用。', 'auto', true, true, false);
    expect(s?.pictureFits).toBeUndefined();
    expect(s?.section).toContain('This client renders only native');
  });

  it.each([
    '比较 Notion、Obsidian 和 Logseq 的定位、优缺点和价格',
    '从注册到付款有五个步骤，请解释整个用户旅程',
    '本周指标是 18、25、42、61，帮我分析增长趋势',
    'Give me a decision matrix comparing the three launch options',
  ])('proactively identifies a visual relationship without the word draw: %s', (message) => {
    expect(sketchTurnSignalFor(message)?.kind).toBe('implicit');
  });

  it.each([
    '直接拍，也不用先画图：一只橘猫在窗台上伸懒腰，8 秒。',
    '只用文字比较 Notion 和 Obsidian，不要画图',
    '修复 compare.ts 里的 compare function 并补单测',
    '答案是 42',
    'Refactor the layout function in src/layout.ts',
    '修复图表数据 18、25、42 渲染错误并补单测',
  ])('does not turn prose/code/single facts into visual noise: %s', (message) => {
    expect(sketchTurnSignalFor(message)).toBeUndefined();
  });

  it('visuals=less keeps an explicit request mandatory but drops the implicit signal', () => {
    expect(sketchTurnSignalFor('请画一张从注册到支付的用户旅程图', 'less')?.kind).toBe('explicit');
    expect(sketchTurnSignalFor('比较 Notion、Obsidian 和 Logseq 的定位、优缺点和价格', 'less')).toBeUndefined();
    expect(sketchTurnSignalFor('比较 Notion、Obsidian 和 Logseq 的定位、优缺点和价格', 'auto')?.kind).toBe('implicit');
  });

  it.each([
    '这周末想带爸妈去杭州玩两天，帮我安排一下。',
    '下周要搬家，我需要提前准备些什么？',
    '我在纠结买 MacBook Air 还是 MacBook Pro，主要写代码，偶尔剪视频，你建议哪个？',
    '第一次自己做红烧肉，四个人吃，给我食谱。',
    'Notion 和 Obsidian 哪个更适合记读书笔记？',
    "I'm hosting six friends for dinner on Saturday. What should I cook, and what do I need to buy?",
  ])('flags an answer the user will follow, tick off or choose from: %s', (message) => {
    expect(sketchTurnSignalFor(message)?.kind).toBe('actionable');
    expect(sketchTurnSignalFor(message, 'less')).toBeUndefined();
  });

  it.each([
    'TCP 三次握手里的第三次是做什么的？',
    '帮我把这句话翻译成英文：今天天气不错，适合出去走走。',
    '接下来怎么做？',
    '按计划继续',
    '修复 checklist.ts 的报错，推荐的写法是什么',
    '请只用文字推荐十本书，逐本解释适合谁及理由。',
    'Please explain the code step-by-step.',
    '这个还是失败了，你再试一次好吗？',
    'Translate this paragraph into Chinese: I recommend packing early. Make a checklist. Bring warm clothes.',
    '帮我把这段翻译成英文：推荐提前准备一份清单。',
  ])('leaves everyday agent talk, code tasks and text to be processed alone: %s', (message) => {
    expect(sketchTurnSignalFor(message)).toBeUndefined();
  });

  // 2026-10-13:和 ChatGPT 同题对照,词表抓不到的问法(跟进句、「怎么分配」「吃什么」「为什么」)交给模型按答案的形状自己定。
  it.each([
    '那四次挥手呢',
    '预算一千五以内呢',
    '那里有什么值得去的?',
    '晚饭吃什么',
    '红烧肉怎么做?四个人吃',
    '我月薪 15000,房租 4000,想一年存下 6 万,怎么分配?',
    '解释一下 TCP 为什么要三次握手',
    '好,那接下来怎么做',
  ])('hands an ordinary message to the model to shape, without a delivery nudge: %s', (message) => {
    const s = sketchTurnSignalFor(message, 'auto', true);
    expect(s?.kind).toBe('shape');
    expect(s?.section).toContain('with no view'); // 什么时候不出写在同一句提醒里
    expect(s?.section).toContain('materially helps'); // 只问流程里的一个细节(「第三次握手是做什么的」)不配图:visualauto 的 fact 那条钉着
    expect(sketchTurnSignalFor(message, 'less', true)).toBeUndefined();
    expect(sketchTurnSignalFor(message, 'auto', false)).toBeUndefined(); // 没有原生文档的客户端不发:为一份清单起 sketch 卡太重
  });

  it.each([
    '继续',
    '好的',
    'ok',
    '修复 checklist.ts 的报错，推荐的写法是什么',
    '帮我把这句话翻译成英文：今天天气不错，适合出去走走。',
    'Refactor the layout function in src/layout.ts',
    '把登录接口实现一下',
    '只用文字说说晚饭吃什么',
  ])('keeps the shape note out of acknowledgements, code work and text to be processed: %s', (message) => {
    expect(sketchTurnSignalFor(message, 'auto', true)).toBeUndefined();
  });

  it.each(['然后你来教我 l1 和 l2', '按五段式的结构讲解两讲', '直接告诉我教材哪里，我怎么看', 'Explain the relationship between microstates and distributions'])('keeps reading and teaching advisory: %s', message => {
    const section = sketchTurnSignalFor(message, 'auto', true, true)?.section || '';
    expect(section).toContain('Use normal chat Markdown for reading');
    expect(section).toContain('Choose the form afresh');
    expect(section).not.toContain('Default to calling');
    expect(section).not.toContain('make the call first');
    expect(section).toContain('Never invent controls');
  });

  it('makes mechanism guidance available even without native UI or a turn hint, subject to the requested format', () => {
    expect(sketchTurnSignalFor('It tips sideways. Why?', 'auto', false)).toBeUndefined();
    expect(SKETCH_SECTION).toContain('When visuals are on auto and the user leaves the form open');
    expect(SKETCH_SECTION).toContain('static diagram or another format take precedence');
    expect(SKETCH_SECTION).toContain('the host handles switching');
  });

  it('recognizes a changing condition and an outcome question independently of the subject', () => {
    for (const message of ['逐渐调节两个齿轮的轴间距，会怎样？', 'What happens as I rotate a polarized filter?']) {
      expect(sketchTurnSignalFor(message)?.section).toContain('Changing conditions');
      expect(sketchTurnSignalFor(message, 'less')).toBeUndefined();
    }
    expect(sketchTurnSignalFor('把以下描述改写成英文：逐渐移动，两点会怎样？')?.section || '').not.toContain('Changing conditions');
    for (const message of ['What happens as I rotate it? Return a JSON object only.', '逐渐调节间距，会怎样？用表格回答。']) {
      expect(sketchTurnSignalFor(message, 'auto', true)?.section || '').not.toContain('Changing conditions');
    }
    expect(sketchTurnSignalFor('How does the tax work?')?.section || '').not.toContain('Changing conditions');
  });

  it('names the native tool only when the client can render it', () => {
    const q = '下周要搬家，我需要提前准备些什么？';
    expect(sketchTurnSignalFor(q, 'auto', true)?.section).toContain('`intelligent_ui`');
    expect(sketchTurnSignalFor(q, 'auto', false)?.section).not.toContain('`intelligent_ui`');
    expect(sketchTurnSignalFor('请画一张从注册到支付的用户旅程图', 'auto', true)?.section).toContain('Call `intelligent_ui` or `intelligent_ui_html` before finishing');
  });

  it('ignores visual words that only occur inside a code fence', () => {
    expect(sketchTurnSignalFor('fix this:\n```ts\nconst chart = compare(a, b)\n```')).toBeUndefined();
  });
});

describe('sketch execution', () => {
  const ctx: ToolContext = { ...base, appId: tangu.appId, profile: tangu, execMode: 'host', client: 'desktop/2.8.0' };
  const call = (args: Record<string, unknown>) => ({
    id: 'c1', type: 'function' as const,
    function: { name: 'intelligent_ui_html', arguments: JSON.stringify(args) },
  });

  it('declares itself side-effect free', () => {
    expect(getToolCapabilities('intelligent_ui_html', ctx)).toMatchObject({ sideEffect: 'none', parallel: false });
  });

  it('returns a short confirmation for valid html', async () => {
    const r = await executeTool(call({ html: '<b>hi</b>' }) as any, ctx);
    expect(r.isError).toBe(false);
    // #1089:画卡发生在客户端,工具只能说「收到了」,不能说「画好了」
    expect(r.result).toBe('HTML card accepted and sent to the conversation.');
    expect(r.result).not.toMatch(/rendered/i);
  });

  it('registers a render receipt only when the client declared the receipts capability', async () => {
    const withCap = { ...ctx, runId: 'run-rr', clientCapabilities: [RENDER_RECEIPTS_CAP] };
    // agentLoop 给每次调用的 ctx 带上 toolCallId(= 事件里的工具调用 id);这里照样带
    const r = await executeTool(call({ html: '<b>hi</b>', title: 'Hi' }) as any, { ...withCap, toolCallId: 'rr-c1' });
    expect(r.result).toBe('HTML card accepted. It is loading in the conversation; the client reports if it fails to load.');
    expect(hasPendingRenderReceipts('run-rr')).toBe(true);
    expect(resolveRenderReceipt('run-rr', 'rr-c1', { phase: 'ready' }), 'keyed by the tool call id').toBe(true);
    // 没报能力 / 没有 runId:不登记(也就不会让收尾边界去等)
    await executeTool(call({ html: '<b>x</b>' }) as any, { ...ctx, runId: 'run-rr2', toolCallId: 'rr-c2' });
    expect(hasPendingRenderReceipts('run-rr2')).toBe(false);
    const noRun = await executeTool(call({ html: '<b>x</b>' }) as any, { ...ctx, clientCapabilities: [RENDER_RECEIPTS_CAP], toolCallId: 'rr-c3' });
    expect(noRun.result).toBe('HTML card accepted and sent to the conversation.');
    // 报错的调用不画卡,也不登记
    const bad = await executeTool(call({ html: ' ' }) as any, { ...withCap, runId: 'run-rr3', toolCallId: 'rr-c4' });
    expect(bad.isError).toBe(true);
    expect(hasPendingRenderReceipts('run-rr3')).toBe(false);
    closeRenderReceipts('run-rr');
  });

  it('keeps the receipts capability name inside the run ingress whitelist', () => {
    expect(normalizeClientCapabilities([RENDER_RECEIPTS_CAP])).toEqual([RENDER_RECEIPTS_CAP]);
  });

  it('rejects empty html', async () => {
    const r = await executeTool(call({ html: '  ' }) as any, ctx);
    expect(r.isError).toBe(true);
  });

  it('rejects oversized html (renderer must not draw rejected sketches)', async () => {
    const r = await executeTool(call({ html: 'x'.repeat(262_145) }) as any, ctx);
    expect(r.isError).toBe(true);
    expect(r.result).toContain('too large');
  });
});

// 10-20 改名 sketch → intelligent_ui_html 的兼容层:旧名照样能调、老客户端拿旧名、发给模型的历史统一成新名、存下来的工具名单照样认。
describe('HTML card rename compatibility', () => {
  const ctx = { ...base, profile: tangu, client: 'desktop/2.13.5' } as unknown as ToolContext;
  it('runs the card when the model calls the old name', async () => {
    const r = await executeTool({ id: 'c1', type: 'function', function: { name: 'sketch', arguments: JSON.stringify({ html: '<b>hi</b>' }) } } as any, ctx);
    expect(r).toMatchObject({ name: 'intelligent_ui_html', isError: false });
    expect(getToolCapabilities('sketch', ctx)).toEqual(getToolCapabilities('intelligent_ui_html', ctx));
  });
  it('keeps the wire name and card API every released client renders', () => {
    const call = { function: { name: 'intelligent_ui_html', arguments: JSON.stringify({ html: '<button onclick="window.forsionIntelligentUi.ask(\'x\')">x</button>' }) } };
    htmlCardToWire(call);
    expect(call.function.name).toBe('sketch');
    expect(call.function.arguments).toContain('window.forsionSketch.ask');
    const escaped = { function: { name: 'intelligent_ui_html', arguments: '{"html":"<script>window.forsion\\u0049ntelligentUi.setState({})</script>"}' } };
    htmlCardToWire(escaped);
    expect(JSON.parse(escaped.function.arguments).html).toBe('<script>window.forsionSketch.setState({})</script>');
    const other = { function: { name: 'read_file', arguments: 'forsionIntelligentUi' } };
    htmlCardToWire(other);
    expect(other.function).toEqual({ name: 'read_file', arguments: 'forsionIntelligentUi' });
  });
  it('sends the new name to the model, untouched when there is nothing old', () => {
    const fresh = [{ role: 'user', content: 'x' }, { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'read_file', arguments: '{}' } }] }];
    expect(withHtmlCardName(fresh as any)).toBe(fresh);
    const old = [...fresh, { role: 'assistant', tool_calls: [{ id: 'b', function: { name: 'sketch', arguments: '{"html":"<i onclick=\\"forsionSketch.copy(1)\\"/>"}' } }],
      providerItems: [{ type: 'reasoning' }, { type: 'function_call', name: 'sketch', arguments: '{"html":"forsionSketch"}' }] }];
    const out = withHtmlCardName(old as any) as any[];
    expect(out[2].tool_calls[0].function).toEqual({ name: 'intelligent_ui_html', arguments: '{"html":"<i onclick=\\"forsionIntelligentUi.copy(1)\\"/>"}' });
    expect(out[2].providerItems).toEqual([{ type: 'reasoning' }, { type: 'function_call', name: 'intelligent_ui_html', arguments: '{"html":"forsionIntelligentUi"}' }]);
    expect(out[1]).toBe(old[1]);
    expect((old[2] as any).tool_calls[0].function.name).toBe('sketch'); // 不改原数组(workingMessages 原样)
  });
  it('reads the old name in saved tool lists', async () => {
    const { shelvedOf } = await import('../agents/harnessStore.js');
    expect([...shelvedOf([{ id: 'e', kind: 'equip', title: 't', body: 'b', tools: ['sketch'] }] as any).tools]).toEqual(['intelligent_ui_html']);
    const strict = { ...ctx, toolsStrict: true, toolsList: ['intelligent_ui_html'] } as unknown as ToolContext;
    expect(toolNames(strict)).toContain('intelligent_ui_html');
  });
});
