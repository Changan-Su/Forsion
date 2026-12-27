import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import {
  CONTEXT_WINDOW_TOKENS,
  LONG_CONTEXT_DEFAULT_TOKENS,
  defaultContextWindowCap,
  INPUT_HARD_RATIO,
  INPUT_WARN_RATIO,
  compactionThreshold,
  CompactionAttemptGuard,
  effectiveContextWindowInfo,
  modelContextWindow,
  modelContextWindowInfo,
  estimateTokensRough,
  estimateMessageTokens,
  estimateMessagesTokens,
  compactContext,
  trimOldestToFit,
  pinMessage,
  capToolResult,
  capHistoryContent,
} from './contextBudget.js';
import { resetModelOverridesForTest } from './modelOverrides.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 用户覆盖层默认读真家目录的 config.json —— 整个套件钉成内存表,开发机上有没有 modelOverrides 段都不影响断言。
beforeEach(() => resetModelOverridesForTest());

// 落盘断言必须钉住家目录:不钉的话 capToolResult 会往开发者真实的 ~/.tangu 里写测试垃圾(dev/正式家目录隔离)。
const testHome = mkdtempSync(join(tmpdir(), 'tangu-spill-home-'));
process.env.TANGU_HOME = testHome;
afterAll(() => { delete process.env.TANGU_HOME; try { rmSync(testHome, { recursive: true, force: true }); } catch { /* ignore */ } });

describe('modelContextWindowInfo 来源标注', () => {
  it('model 元数据 / family 族表 / default 兜底 三档来源正确', () => {
    expect(modelContextWindowInfo('m', { context_window: 200000 })).toEqual({ tokens: 200000, source: 'model' })
    expect(modelContextWindowInfo('claude-opus-5')).toEqual({ tokens: 1_000_000, source: 'family' })
    expect(modelContextWindowInfo('whatever')).toEqual({ tokens: CONTEXT_WINDOW_TOKENS, source: 'default' })
    // 无效元数据(<4k)不算 model 档,落到后续档位
    expect(modelContextWindowInfo('whatever', { context_window: 100 }).source).toBe('default')
  })
  it('族表同时按模型对象的 apiModelId 匹配:目录导入的 pr-<hash> id 不再一律落默认档(2026-09-11 生产实报)', () => {
    const hashId = 'pr-4cbcb1891e630b889b329a3dd0a77df84c2406e0babae76e'
    expect(modelContextWindowInfo(hashId, { contextWindow: null, apiModelId: 'gpt-6-astra' })).toEqual({ tokens: 272_000, source: 'family' })
    expect(modelContextWindowInfo('Auto', { apiModelId: 'claude-opus-5' })).toEqual({ tokens: 1_000_000, source: 'family' })
    // admin 把 272K 填成 272:模型自报值无效 → 仍靠 apiModelId 走族表,而不是默认档
    expect(modelContextWindowInfo(hashId, { contextWindow: 272, apiModelId: 'gpt-6-astra' })).toEqual({ tokens: 272_000, source: 'family' })
    // 有效的自报值压过族表
    expect(modelContextWindowInfo(hashId, { contextWindow: 272_000, apiModelId: 'gpt-6-astra' }).source).toBe('model')
    // id 命中优先于 apiModelId(数组顺序)
    expect(modelContextWindowInfo('kimi/kimi-k3', { apiModelId: 'gpt-5' })).toEqual({ tokens: 1_000_000, source: 'family' })
  })
  it('用户本机 modelOverrides 压过模型自报 / 族表,但低于 4k 的脏值被滤掉', () => {
    resetModelOverridesForTest({ 'pr-x': { contextWindow: 500_000 }, 'codex/gpt-5.6-sol': { contextWindow: 1_050_000 }, dirty: { contextWindow: 272 } })
    expect(modelContextWindowInfo('pr-x', { contextWindow: 272_000, apiModelId: 'gpt-6-astra' })).toEqual({ tokens: 500_000, source: 'override' })
    expect(modelContextWindowInfo('codex/gpt-5.6-sol')).toEqual({ tokens: 1_050_000, source: 'override' })
    expect(modelContextWindowInfo('dirty')).toEqual({ tokens: CONTEXT_WINDOW_TOKENS, source: 'default' })
    expect(modelContextWindowInfo('untouched', { contextWindow: 200_000 })).toEqual({ tokens: 200_000, source: 'model' })
  })
})

describe('effectiveContextWindowInfo — 自动识别的窗口封顶 272k,人填的覆盖才开更大(09-22,对标 Codex)', () => {
  it('族表 / admin 自报的大窗口封顶到缺省上限,max 留住模型本身的窗口;小于上限的原样', () => {
    // 11-06:支持 1M 的模型缺省 512k,其余(含 400k / 500k 级)仍 272k
    expect(effectiveContextWindowInfo('claude-opus-5')).toEqual({ tokens: LONG_CONTEXT_DEFAULT_TOKENS, source: 'family', max: 1_000_000 })
    expect(effectiveContextWindowInfo('pr-glm', { context_window: 1_000_000 })).toEqual({ tokens: LONG_CONTEXT_DEFAULT_TOKENS, source: 'model', max: 1_000_000 })
    expect(effectiveContextWindowInfo('pr-big', { context_window: 1_048_576 })).toEqual({ tokens: LONG_CONTEXT_DEFAULT_TOKENS, source: 'model', max: 1_048_576 })
    expect(effectiveContextWindowInfo('pr-mid', { context_window: 500_000 })).toEqual({ tokens: CONTEXT_WINDOW_TOKENS, source: 'model', max: 500_000 })
    expect(effectiveContextWindowInfo('claude-haiku-4-5')).toEqual({ tokens: 200_000, source: 'family', max: 200_000 })
    expect(effectiveContextWindowInfo('whatever')).toEqual({ tokens: CONTEXT_WINDOW_TOKENS, source: 'default', max: CONTEXT_WINDOW_TOKENS })
  })
  it('用户本机覆盖不封顶(模型菜单「开启更高上下文」写的就是它),往小改也照听;max 仍是自动识别值', () => {
    resetModelOverridesForTest({ 'claude-opus-5': { contextWindow: 1_000_000 }, 'kimi-k3': { contextWindow: 128_000 } })
    expect(effectiveContextWindowInfo('claude-opus-5')).toEqual({ tokens: 1_000_000, source: 'override', max: 1_000_000 })
    expect(effectiveContextWindowInfo('kimi-k3')).toEqual({ tokens: 128_000, source: 'override', max: 1_000_000 })
  })
  it('摘要目标用的 modelContextWindow 不封顶:它问的是摘要模型吃得下多少', () => {
    expect(modelContextWindow('claude-opus-5')).toBe(1_000_000)
  })
  it('uncapped(Ultra):自动识别的拉满到模型本身的窗口;本来就不超上限的不变;人填的覆盖照旧说了算', () => {
    expect(effectiveContextWindowInfo('claude-opus-5', undefined, true)).toEqual({ tokens: 1_000_000, source: 'family', max: 1_000_000 })
    expect(effectiveContextWindowInfo('pr-glm', { context_window: 1_000_000 }, true)).toEqual({ tokens: 1_000_000, source: 'model', max: 1_000_000 })
    expect(effectiveContextWindowInfo('claude-haiku-4-5', undefined, true)).toEqual({ tokens: 200_000, source: 'family', max: 200_000 })
    expect(effectiveContextWindowInfo('whatever', undefined, true)).toEqual({ tokens: CONTEXT_WINDOW_TOKENS, source: 'default', max: CONTEXT_WINDOW_TOKENS })
    resetModelOverridesForTest({ 'kimi-k3': { contextWindow: 128_000 } })
    expect(effectiveContextWindowInfo('kimi-k3', undefined, true)).toEqual({ tokens: 128_000, source: 'override', max: 1_000_000 })
  })
})

describe('compactionThreshold — 窗口 − 预留(借 pi reserveTokens 的绝对余量口径)', () => {
  it('预留 = max(reserveTokens, 5% 窗口):大窗口按比例、中窗口按绝对值', () => {
    expect(compactionThreshold(272_000, 16_384)).toBe(272_000 - 16_384);
    expect(compactionThreshold(200_000, 16_384)).toBe(200_000 - 16_384);
    expect(compactionThreshold(1_000_000, 16_384)).toBe(950_000); // 5% = 50k > 16k
  });
  it('小窗口:预留封顶在窗口一半,触发线不低于 50%(台架 4k/8k 窗不至于每轮都压)', () => {
    expect(compactionThreshold(4_000, 16_384)).toBe(2_000);
    expect(compactionThreshold(8_000, 16_384)).toBe(4_000);
    expect(compactionThreshold(40_000, 2_048)).toBe(40_000 - 2_048);
  });
  it('thresholdPercent 只会把线往下拉:缺省 95 对任何窗口都不改行为;1M 窗调到 30 → 300k', () => {
    for (const w of [4_000, 32_000, 200_000, 272_000, 1_000_000]) expect(compactionThreshold(w, 16_384, 95)).toBe(compactionThreshold(w, 16_384));
    expect(compactionThreshold(1_000_000, 16_384, 30)).toBe(300_000);
    expect(compactionThreshold(1_000_000, 16_384, 25.9)).toBe(259_000);
    for (const bad of [0, 100, -5, NaN, undefined]) expect(compactionThreshold(1_000_000, 16_384, bad as any)).toBe(950_000);
  });
  it('百分比线的地板 = 2 × keepRecent + 24k(压缩后的体量之上留出余量),且永不高于「窗口 − 预留」', () => {
    expect(compactionThreshold(272_000, 16_384, 10)).toBe(64_000); // 27.2k 低于压缩后体量 → 抬到地板
    expect(compactionThreshold(128_000, 16_384, 10)).toBe(64_000);
    expect(compactionThreshold(32_000, 16_384, 25)).toBe(16_000); // 地板高过旧线 → 旧线说了算,小窗口不受百分比影响
    expect(compactionThreshold(100_000, 16_384, 30, 2_000)).toBe(30_000); // keepRecent 小 → 地板 28k,百分比生效(live 台架用这组)
  });
  it('CompactionAttemptGuard 按触发线判「压缩后仍在高位」', () => {
    const guard = new CompactionAttemptGuard();
    guard.record(97_000, 100_000, undefined, 90_000);
    expect(guard.shouldAttempt(97_000)).toBe(false); // 仍高于线且没涨够 2%
    expect(guard.shouldAttempt(99_100)).toBe(true);
    guard.record(50_000, 100_000, undefined, 90_000);
    expect(guard.shouldAttempt(91_000)).toBe(true); // 压到线下了,下次越线就能再压
  });
});

describe('modelContextWindow', () => {
  it('falls back to global default with no override/obj', () => {
    expect(modelContextWindow(undefined)).toBe(CONTEXT_WINDOW_TOKENS);
    expect(modelContextWindow('whatever')).toBe(CONTEXT_WINDOW_TOKENS);
  });
  it('reads context_window / contextWindow from the model object', () => {
    expect(modelContextWindow('m', { context_window: 200000 })).toBe(200000);
    expect(modelContextWindow('m', { contextWindow: 32000 })).toBe(32000);
  });
  it('ignores sub-4k garbage windows', () => {
    expect(modelContextWindow('m', { context_window: 100 })).toBe(CONTEXT_WINDOW_TOKENS);
  });
  it('falls back to family window when the model object has none (WB-Bench 64k premature-compaction fix)', () => {
    expect(modelContextWindow('codex/gpt-5.6-terra')).toBe(272_000);
    expect(modelContextWindow('gpt-5')).toBe(272_000);
    expect(modelContextWindow('gpt-6-astra')).toBe(272_000);
    expect(modelContextWindow('codex/gpt-6-astra')).toBe(272_000);
    expect(modelContextWindow('openai/gpt-6-astra')).toBe(272_000);
    expect(modelContextWindow('gpt-6-astra', { context_window: 922_000 })).toBe(922_000);
    expect(modelContextWindowInfo('codex/gpt-6-sol')).toEqual({ tokens: 272_000, source: 'family' });
    expect(modelContextWindowInfo('gpt-6-luna')).toEqual({ tokens: 272_000, source: 'family' });
    expect(modelContextWindowInfo('gpt-6.1-terra')).toEqual({ tokens: 272_000, source: 'family' });
    for (const id of ['gpt-6.2-sol', 'gpt-6.2-astra', 'codex/gpt-6.2-sol', 'openai/gpt-6.2-astra', 'gpt-6.3-astra', 'codex/gpt-6.3-astra']) expect(modelContextWindowInfo(id)).toEqual({ tokens: 272_000, source: 'family' });
    for (const id of ['gpt-6.1-sol', 'codex/gpt-6.1-sol', 'openai/gpt-6.1-sol']) {
      expect(modelContextWindowInfo(id)).toEqual({ tokens: 272_000, source: 'family' });
    }
    expect(modelContextWindowInfo('pr-sol61', { apiModelId: 'gpt-6.1-sol' })).toEqual({ tokens: 272_000, source: 'family' });
    expect(modelContextWindow('codex-mini-latest')).toBe(200_000); // o4-mini 底,272k 会溢出
    expect(modelContextWindow('claude-sonnet-4-5')).toBe(200_000);
    // Claude 5 家族 / Opus 4.7 起是 1M;4.6 及更早、Haiku 4.5 仍 200k(族表首命中,顺序即契约)
    expect(modelContextWindow('claude-sonnet-5')).toBe(1_000_000);
    expect(modelContextWindow('claude-fable-5')).toBe(1_000_000);
    expect(modelContextWindow('claude-opus-4-7')).toBe(1_000_000);
    expect(modelContextWindowInfo('claude-opus-5-5')).toEqual({ tokens: 1_000_000, source: 'family' }); // 官方 1M,无需 beta 头
    expect(modelContextWindow('claude-opus-4-6')).toBe(200_000);
    expect(modelContextWindow('claude-haiku-4-5-20251001')).toBe(200_000);
    expect(modelContextWindow('claude-haiku-5-5')).toBe(1_000_000); // Haiku 5.5 起也是 1M
    expect(modelContextWindow('claude-3-5-sonnet-20241022')).toBe(200_000); // 族名后直接跟日期的老 id 不许被当成 1M 族
    expect(modelContextWindow('kimi-k3')).toBe(1_000_000);
    expect(modelContextWindow('kimi/kimi-k2.8-preview')).toBe(1_000_000);
    expect(modelContextWindow('kimi/kimi-k2.7-code')).not.toBe(1_000_000);
    expect(modelContextWindow('kimi-k2-thinking')).toBe(CONTEXT_WINDOW_TOKENS);
    expect(modelContextWindow('gemini-2.5-pro')).toBe(1_000_000);
    expect(modelContextWindow('gemini-embedding-001')).toBe(CONTEXT_WINDOW_TOKENS); // 非主线 gemini 变体保守
    expect(modelContextWindow('deepseek-chat')).toBe(CONTEXT_WINDOW_TOKENS); // 未收录族维持默认
    expect(modelContextWindow('deepseek-v4-flash')).toBe(1_000_000);
    // 网关转售的 V4 也该拿 1M —— 这条族规则**刻意不锚 ^**(与能力表的 host 限定规则不同口径)
    expect(modelContextWindow('deepseek-ai/DeepSeek-V4-Pro')).toBe(1_000_000);
    expect(modelContextWindow('myv4legacy')).toBe(CONTEXT_WINDOW_TOKENS); // 只认 deepseek-v4 字面,不认裸 v4
    // 2026-08 新族:同样不锚 ^,网关转售名也要拿到 1M
    expect(modelContextWindow('glm-5.3')).toBe(1_000_000);
    expect(modelContextWindow('zai-org/GLM-5.3-Flash')).toBe(1_000_000);
    expect(modelContextWindow('glm-5.2')).toBe(CONTEXT_WINDOW_TOKENS); // 5.2 是 200k 级,不该被 5.3 规则吞
    expect(modelContextWindow('Qwen/Qwen3.8-Max')).toBe(1_000_000);
    expect(modelContextWindow('qwen3.8-27b')).toBe(CONTEXT_WINDOW_TOKENS); // 小尺寸变体窗口未核实 → 保守默认
    // 模型对象自带值仍然优先于族兜底
    expect(modelContextWindow('gpt-5', { context_window: 64_000 })).toBe(64_000);
  });
});

describe('contextBudget constants', () => {
  it('hold the audited ratios', () => {
    expect(INPUT_HARD_RATIO).toBe(0.5);
    expect(INPUT_WARN_RATIO).toBe(0.25);
  });
  it('default context window is 272k when env unset (2026-09-11 起;原 128k 让未收录模型 64k 就折叠)', () => {
    // CI 不设 TANGU_CONTEXT_WINDOW_TOKENS
    if (!process.env.TANGU_CONTEXT_WINDOW_TOKENS) {
      expect(CONTEXT_WINDOW_TOKENS).toBe(272_000);
      expect(LONG_CONTEXT_DEFAULT_TOKENS).toBe(512_000);
      expect(defaultContextWindowCap(1_000_000)).toBe(512_000);
      expect(defaultContextWindowCap(999_999)).toBe(272_000);
    }
    expect(CONTEXT_WINDOW_TOKENS).toBeGreaterThanOrEqual(4_000);
  });
});

describe('estimateTokensRough (CJK-aware)', () => {
  it('returns 0 for empty', () => {
    expect(estimateTokensRough('')).toBe(0);
  });
  it('counts ascii ~4 chars/token', () => {
    expect(estimateTokensRough('abcd')).toBe(1); // ceil(4/4)
    expect(estimateTokensRough('a')).toBe(1); // ceil(1/4)
  });
  it('counts non-ascii ~1 token/char', () => {
    expect(estimateTokensRough('中文')).toBe(2); // ceil(0/4)+2
    expect(estimateTokensRough('ab中')).toBe(2); // ceil(2/4)=1 + 1
  });
});

describe('estimateMessageTokens / estimateMessagesTokens', () => {
  it('adds 8 role overhead + content estimate (string)', () => {
    expect(estimateMessageTokens({ role: 'user', content: 'abcd' })).toBe(9); // 8 + 1
  });
  it('handles text parts and budgets images independently of URL length', () => {
    expect(estimateMessageTokens({ role: 'user', content: [{ type: 'text', text: 'abcd' }] })).toBe(9);
    const url = 'x'.repeat(80);
    expect(estimateMessageTokens({ role: 'user', content: [{ type: 'image_url', image_url: { url } }] })).toBe(4104); // role overhead + image heuristic
    expect(estimateMessageTokens({ role: 'user', content: [{ type: 'image_url', image_url: { url: url.repeat(1000) } }] })).toBe(4104);
  });
  it('includes tool_calls arguments', () => {
    expect(estimateMessageTokens({ role: 'assistant', tool_calls: [{ function: { arguments: 'abcd' } }] })).toBe(9);
  });
  it('counts providerItems replay state(encrypted reasoning 不计会低估预算→小窗口撞 overflow)', () => {
    const bare = estimateMessageTokens({ role: 'assistant', content: 'abcd' });
    const withItems = estimateMessageTokens({
      role: 'assistant', content: 'abcd',
      providerItems: [{ type: 'reasoning', encrypted_content: 'E'.repeat(400) }],
    });
    expect(withItems).toBeGreaterThan(bare + 90); // ≥ 序列化长度/4 量级
  });
  it('sums across messages', () => {
    const msgs = [
      { role: 'user', content: 'abcd' },
      { role: 'assistant', content: 'abcd' },
    ] as any;
    expect(estimateMessagesTokens(msgs)).toBe(18);
  });
});

describe('compactContext', () => {
  function buildMsgs() {
    const msgs: any[] = [{ role: 'system', content: 'sys' }];
    for (let i = 1; i < 50; i++) msgs.push({ role: 'user', content: 'm' + i });
    // protected: index 2 (< startProtectEnd=4) and index 45 (>= lastProtectStart=30)
    msgs[2] = { role: 'tool', content: 'a'.repeat(1000) };
    msgs[45] = { role: 'tool', content: 'b'.repeat(1000) };
    // foldable middle (4 <= i < 30)
    msgs[10] = { role: 'tool', content: 'x'.repeat(1000) };
    msgs[15] = { role: 'user', content: 'y'.repeat(9000) };
    return msgs;
  }

  it('folds middle tool + truncates middle long msgs, protecting head/tail', () => {
    const msgs = buildMsgs();
    const r = compactContext(msgs);
    expect(r.changed).toBe(true);
    expect(r.savedChars).toBeGreaterThan(0);
    expect(Array.isArray(r.breakdown)).toBe(true);
    expect(r.breakdown.length).toBe(3);
    // protected boundaries untouched
    expect(msgs[2].content.length).toBe(1000);
    expect(msgs[45].content.length).toBe(1000);
    // middle folded/truncated
    expect(msgs[10].content).toContain('tool output folded');
    expect(msgs[15].content).toContain('context compacted: omitted');
  });

  it('tool fold keeps the tail(错误/测试汇总几乎都在结尾)且 assistant 折叠丢弃 providerItems', () => {
    const msgs = buildMsgs();
    const toolBody = 'H'.repeat(500) + 'MIDDLE'.repeat(100) + 'TAIL_ERROR_SUMMARY';
    (msgs[10] as any).content = toolBody;
    (msgs[15] as any).providerItems = [{ type: 'reasoning', id: 'rs', encrypted_content: 'E' }];
    compactContext(msgs);
    expect(msgs[10].content.endsWith('TAIL_ERROR_SUMMARY')).toBe(true); // 尾部保留
    expect(msgs[10].content.length).toBeLessThan(toolBody.length);
    expect((msgs[15] as any).providerItems).toBeUndefined(); // 折叠改写正文 → 原始 items 一并作废
  });

  it('is idempotent (second pass is a no-op)', () => {
    const msgs = buildMsgs();
    compactContext(msgs);
    const second = compactContext(msgs);
    expect(second.changed).toBe(false);
    expect(second.savedChars).toBe(0);
  });
});

describe('capToolResult / capHistoryContent', () => {
  it('leaves sub-limit text unchanged', () => {
    const s = 'a'.repeat(50);
    expect(capToolResult(s)).toBe(s);
    expect(capHistoryContent(s)).toBe(s);
  });
  it('caps oversize tool result with a middle truncation + spill path (E4)', () => {
    // 头尾各自可识别:中段被切掉后 head/tail 不能互相冒充。
    const s = 'H'.repeat(100_000) + 'MIDDLE_ONLY_MARKER' + 'T'.repeat(100_000);
    const out = capToolResult(s);
    expect(out.length).toBeLessThanOrEqual(48_000); // 模型可见量 ≤ 帽(≈12k token,Codex 对齐)
    expect(out.startsWith('H'.repeat(34_000))).toBe(true);
    expect(out.endsWith('T'.repeat(12_000))).toBe(true);
    expect(out).not.toContain('MIDDLE_ONLY_MARKER'); // 中段截断,不是尾截断
    const cut = s.length - 34_000 - 12_000;
    expect(out).toContain(`omitted ${cut} chars of ${s.length} total`);

    // 全文落盘 + 路径写进标记 —— 截断不再是信息湮灭。
    const file = /saved on the host at (\S+) \(/.exec(out)?.[1];
    expect(file).toBeTruthy();
    expect(readFileSync(file!, 'utf-8')).toBe(s);

    // 落点是**引擎家目录**而非 os.tmpdir():tmpdir 会被系统/重启回收,而历史回放几天后 hydrate
    // 出同一条工具结果时,标记里的路径还得指向真文件。
    expect(file!.startsWith(join(testHome, 'tool-spill'))).toBe(true);
    // 标记必须如实说明这是宿主机路径(sandbox execMode 下模型的 read_file/grep 够不着),
    // 否则模型会照着标记白试一轮。
    expect(out).toContain('not reachable from a sandboxed execution mode');

    // 确定性:同输入必须字节相同(historyReplay 也走这条路径,随机名 = 前缀缓存逐轮清零)。
    expect(capToolResult(s)).toBe(out);
  });
  it('leaves a result at exactly the cap untouched', () => {
    const s = 'a'.repeat(48_000);
    expect(capToolResult(s)).toBe(s);
  });
  it('caps oversize history content keeping head+tail (帽与工具结果帽解耦,仍是 100k)', () => {
    const s = 'a'.repeat(200_000);
    const out = capHistoryContent(s);
    expect(out.length).toBeLessThan(s.length);
    expect(out).toContain('history message too large');
    expect(out.startsWith('a'.repeat(2_000))).toBe(true);
    expect(out.endsWith('a'.repeat(500))).toBe(true);
  });
});

describe('770k-token incident gate math', () => {
  it('flags input above 50% window as too large', () => {
    const big = '中'.repeat(CONTEXT_WINDOW_TOKENS * INPUT_HARD_RATIO + 1); // each CJK ≈ 1 token
    expect(estimateTokensRough(big)).toBeGreaterThan(CONTEXT_WINDOW_TOKENS * INPUT_HARD_RATIO);
  });
  it('lets a normal small input pass the gate', () => {
    const small = 'hello world '.repeat(50);
    expect(estimateTokensRough(small)).toBeLessThan(CONTEXT_WINDOW_TOKENS * INPUT_WARN_RATIO);
  });
});

describe('trimOldestToFit — 摘要失败后的最后兜底:从最旧处成段丢到放得下', () => {
  const m = (role: string, content: string, extra: any = {}) => ({ role, content, ...extra }) as any;
  const big = (tag: string) => tag + ' ' + 'x'.repeat(4_000); // ≈1k token
  const convo = () => [
    m('system', 'SYS'),
    m('user', big('OLD-ASK')),
    m('assistant', big('A1'), { tool_calls: [{ id: 't1' }] }), m('tool', big('R1'), { tool_call_id: 't1' }),
    m('assistant', big('A2')),
    m('user', big('CURRENT-ASK')),
    m('assistant', big('A3'), { tool_calls: [{ id: 't3' }] }), m('tool', big('R3'), { tool_call_id: 't3' }),
  ];

  it('丢最旧的段直到估算 ≤ 目标;工具调用与结果一起丢,不留孤立 tool;留标记', () => {
    const msgs = convo();
    expect(trimOldestToFit(msgs, 3_500)).toEqual({ dropped: 4 });
    const text = msgs.map((x: any) => String(x.content).split(' ')[0]);
    expect(text).toEqual(['SYS', '[Context', 'CURRENT-ASK', 'A3', 'R3']);
    expect(String(msgs[1].content)).toContain('4 earlier messages were dropped');
    expect(msgs.some((x: any, i: number) => x.role === 'tool' && msgs[i - 1]?.role !== 'assistant')).toBe(false);
  });

  it('最近一条 user、最后一段、锚定消息都不丢;放不下就停在那里', () => {
    const msgs = convo();
    pinMessage(msgs[4]);
    expect(trimOldestToFit(msgs, 0)).toEqual({ dropped: 3 });
    expect(msgs.map((x: any) => String(x.content).split(' ')[0])).toEqual(['SYS', '[Context', 'A2', 'CURRENT-ASK', 'A3', 'R3']);
  });

  it('已在目标内 → 不动;再丢一次 → 只改标记里的计数,不叠第二条标记', () => {
    const msgs = convo();
    expect(trimOldestToFit(msgs, 1_000_000)).toEqual({ dropped: 0 });
    expect(msgs).toHaveLength(8);
    trimOldestToFit(msgs, 6_500); // 丢 OLD-ASK
    msgs.splice(2, 0, m('assistant', big('LATER'))); // 标记之后又来了旧内容
    expect(trimOldestToFit(msgs, 4_500)).toEqual({ dropped: 3 }); // LATER + A1/R1
    const markers = msgs.filter((x: any) => String(x.content).startsWith('[Context trimmed'));
    expect(markers).toHaveLength(1);
    expect(String(markers[0].content)).toMatch(/^\[Context trimmed: \d+ earlier/);
    expect(Number(/\d+/.exec(String(markers[0].content))![0])).toBe(4);
  });

  it('「最近一条 user」只认真消息:工具截图之类的合成 user 不顶替任务本身', () => {
    const real = new Set<any>();
    const msgs = [m('system', 'SYS'), m('user', big('HUMAN-ASK')),
      m('assistant', big('A1'), { tool_calls: [{ id: 't1' }] }), m('tool', big('R1'), { tool_call_id: 't1' }),
      m('user', big('SCREENSHOT'))];
    real.add(msgs[1]);
    trimOldestToFit(msgs, 0, 0, (x) => real.has(x));
    expect(msgs.map((x: any) => String(x.content).split(' ')[0])).toEqual(['SYS', '[Context', 'HUMAN-ASK', 'SCREENSHOT']);
  });
});


describe('cuts never split an emoji', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // Both parities at both ends.
  const cases = ['', 'a'].flatMap((pre) => ['', 'z'].map((post) => `${pre}${'😀'.repeat(60_000)}${post}`));
  it('in capped tool results and history messages; the omitted count matches what was cut', () => {
    for (const s of cases) for (const out of [capToolResult(s), capHistoryContent(s)]) {
      expect(lone.test(out)).toBe(false);
      const [head, tail] = out.split(/\n…\[[^\]]*\]…\n/);
      expect(Number(/omitted (\d+)/.exec(out)![1])).toBe(s.length - head.length - tail.length);
    }
  });
  it('in mechanically compacted messages', () => {
    for (const s of cases) {
      const msgs: any[] = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'tool', content: s }));
      expect(compactContext(msgs).changed).toBe(true);
      expect(msgs[10].content.length).toBeLessThan(1000);
      expect(msgs[15].content.length).toBeLessThan(3000);
      for (const m of msgs) expect(lone.test(m.content)).toBe(false);
    }
  });
});
