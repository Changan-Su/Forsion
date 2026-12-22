import { describe, it, expect, afterEach, vi } from 'vitest';
import { openaiToResponsesBody, streamOpenAiResponses, stableSessionUuid } from './openaiResponses.js';
import { ACCOUNT_MARK, RUN_MARK, SESSION_MARK } from './openaiCompat.js';
import { openCodeSessionId } from './opencodeGo.js';

describe('openaiToResponsesBody', () => {
  it('maps system→instructions, messages→input, tools flattened, tool result→function_call_output', () => {
    const body = openaiToResponsesBody({
      model: 'gpt-5-codex',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'OUT' },
      ],
      tools: [{ type: 'function', function: { name: 'read', description: 'd', parameters: { type: 'object' } } }],
      tool_choice: 'auto',
    });
    expect(body.instructions).toBe('SYS');
    expect(body.input[0]).toEqual({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] });
    expect(body.input).toContainEqual({ type: 'function_call', call_id: 'c1', name: 'read', arguments: '{}' });
    expect(body.input).toContainEqual({ type: 'function_call_output', call_id: 'c1', output: 'OUT' });
    expect(body.tools[0]).toMatchObject({ type: 'function', name: 'read', parameters: { type: 'object' } });
    expect(body.tool_choice).toBe('auto');
    expect(body.store).toBe(false);
  });

  // D1 的另一半:agentLoop 现在无条件把 reasoning_content 挂到本 run 内存里的 assistant 消息上,
  // 这条钉住它绝不随 Responses body 上 wire —— 订阅私有端点见未知字段直接 400。
  it('assistant 的 reasoning_content 不进 body(白名单重建,未知端点绝不发未知字段)', () => {
    const body = openaiToResponsesBody({
      model: 'gpt-5-codex',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'VISIBLE-BODY', reasoning_content: 'COT-SECRET' },
      ],
    });
    // 两条一起才不是空断言:正文进了 body(这条 assistant 确实被转换过),思考没进。
    expect(JSON.stringify(body)).toContain('VISIBLE-BODY');
    expect(JSON.stringify(body)).not.toContain('COT-SECRET');
  });

  it('reasoning_effort → body.reasoning(effort+summary),max_tokens → max_output_tokens(官方直连思考档)', () => {
    const body = openaiToResponsesBody({ model: 'gpt-5.6-luna', messages: [], reasoning_effort: 'medium', max_tokens: 1200 });
    expect(body.reasoning).toEqual({ effort: 'medium', summary: 'auto' });
    expect(body.max_output_tokens).toBe(1200);
    const plain = openaiToResponsesBody({ model: 'gpt-5-codex', messages: [] });
    expect(plain.reasoning).toBeUndefined(); // Codex 订阅路径不带 → 逆向契约不动
  });

  it('include encrypted reasoning 无条件发(codex-rs 同款):缺省 effort 服务端仍可能按模型默认思考,门控会让延续性静默失效', () => {
    for (const payload of [
      { model: 'm', messages: [], reasoning_effort: 'high' },
      { model: 'm', messages: [], reasoning_effort: 'none' },
      { model: 'm', messages: [] },
    ]) {
      expect(openaiToResponsesBody(payload).include).toEqual(['reasoning.encrypted_content']);
    }
  });

  it('reasoning_summary=none 关摘要(headless 省输出);verbosity 经 text_verbosity → body.text', () => {
    const noSum = openaiToResponsesBody({ model: 'm', messages: [], reasoning_effort: 'high', reasoning_summary: 'none' });
    expect(noSum.reasoning).toEqual({ effort: 'high' }); // summary 键整个不出现
    const low = openaiToResponsesBody({ model: 'm', messages: [], text_verbosity: 'low' });
    expect(low.text).toEqual({ verbosity: 'low' });
    const plain = openaiToResponsesBody({ model: 'm', messages: [] });
    expect(plain.text).toBeUndefined();
  });

  it('Fast 档:service_tier 原样上顶层(Codex CLI 同款),没写就不出现', () => {
    expect(openaiToResponsesBody({ model: 'm', messages: [], service_tier: 'priority' }).service_tier).toBe('priority');
    expect('service_tier' in openaiToResponsesBody({ model: 'm', messages: [] })).toBe(false);
  });

  it('reasoning 延续性:assistant 带 providerItems → 原样回灌,不再由文本重建', () => {
    const items = [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a"}' },
    ];
    const body = openaiToResponsesBody({
      model: 'm',
      messages: [
        { role: 'user', content: 'go' },
        { role: 'assistant', content: 'reading', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }], providerItems: items },
        { role: 'tool', tool_call_id: 'call_1', content: 'DATA' },
      ],
    });
    expect(body.input[1]).toEqual(items[0]); // reasoning item 原样在位
    expect(body.input[2]).toEqual(items[1]);
    expect(body.input[3]).toEqual({ type: 'function_call_output', call_id: 'call_1', output: 'DATA' });
    // 不应再出现由文本重建的 assistant message / function_call(会与 items 重复)
    expect(body.input.filter((i: any) => i.type === 'function_call')).toHaveLength(1);
    expect(body.input.some((i: any) => i.type === 'message' && i.role === 'assistant')).toBe(false);
  });

  it('无 providerItems(跨 run 水合的历史)→ 文本重建,优雅降级', () => {
    const body = openaiToResponsesBody({
      model: 'm',
      messages: [{ role: 'assistant', content: 'done', tool_calls: [] }],
    });
    expect(body.input[0]).toEqual({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] });
  });

  it('官方 BYOK(无 accountId)带 body 级 prompt_cache_key;订阅路径不发', () => {
    const byok = openaiToResponsesBody({ model: 'm', messages: [], prompt_cache_key: 'sess-1' });
    expect(byok.prompt_cache_key).toBe('sess-1');
    const sub = openaiToResponsesBody({ model: 'm', messages: [], prompt_cache_key: 'sess-1', [ACCOUNT_MARK]: 'acct' });
    expect(sub.prompt_cache_key).toBeUndefined();
  });

  it('订阅路径不发 max_output_tokens(私有端点 400 "Unsupported parameter"——self_brainstorm 真机首跑三席全灭实证 07-31)', () => {
    const sub = openaiToResponsesBody({ model: 'm', messages: [], max_tokens: 2000, [ACCOUNT_MARK]: 'acct' });
    expect(sub.max_output_tokens).toBeUndefined();
    // 官方 BYOK 不受影响(上方既有用例已断言 1200 在场,这里只守订阅分支)
  });
});

describe('stableSessionUuid(缓存/路由粘性:同会话稳定,不再每请求随机)', () => {
  it('UUID 形状直用(小写化);非 UUID 稳定哈希;空值回退随机', () => {
    const u = '018FAAC3-D278-7DC1-AFD0-C7BEA738F73C';
    expect(stableSessionUuid(u)).toBe(u.toLowerCase());
    const a = stableSessionUuid('sess_abc');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(stableSessionUuid('sess_abc')).toBe(a); // 稳定
    expect(stableSessionUuid('sess_xyz')).not.toBe(a);
    expect(stableSessionUuid(undefined)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('streamOpenAiResponses SSE parse', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])('recognizes premature EOF when the terminal event is absent (completed=%s)', async (complete) => {
    const text = 'data: {"type":"response.output_text.delta","delta":"Your train departs at"}\n\n' +
      (complete ? 'data: {"type":"response.completed","response":{}}\n\n' : '');
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(text)));
    const result = await streamOpenAiResponses({
      apiKey: 'k', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] },
    });
    expect(result.streamEndedEarly).toBe(complete ? undefined : true);
  });

  /** 只喂一条 response.completed,取回归一化后的 usage。 */
  const usageOf = async (u: any): Promise<any> => {
    const sse = `data: ${JSON.stringify({ type: 'response.completed', response: { usage: u } })}\n`;
    vi.stubGlobal('fetch', () =>
      Promise.resolve({
        ok: true,
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }),
      }),
    );
    const res = await streamOpenAiResponses({
      apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] },
    } as any);
    return res.usage;
  };

  it('Codex 订阅额度用尽:错误带重置时间,且不可重试(R5)', async () => {
    const { isRetryableLlmError } = await import('./retry.js');
    vi.stubGlobal('fetch', () => Promise.resolve({
      ok: false, status: 429,
      json: async () => ({ error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', resets_at: Date.now() / 1000 + 600 } }),
    }));
    const err: any = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] } } as any).catch((e) => e);
    expect(err.status).toBe(429);
    expect(err.message).toMatch(/usage limit has been reached \(resets in ~(9|10) min, at \d{4}-\d\d-\d\dT[\d:.]+Z\)/);
    expect(err.resetsAt).toBeGreaterThan(Date.now() + 500_000);
    expect(isRetryableLlmError(err)).toBe(false);
  });

  // 厂商原文(magpie codex_quota_group_test.go):额度用完也可能在 200 的流里以 response.failed / error 事件出现
  it('流里的额度用完(response.failed / error 事件)认得出，带 code 与重置时刻;按分钟的限流不算', async () => {
    const { isQuotaExhaustedLlmError, isRetryableLlmError } = await import('./retry.js');
    const failWith = async (ev: any) => {
      const sse = `data: ${JSON.stringify({ type: 'response.created', response: { id: 'r0', status: 'in_progress' } })}\n\ndata: ${JSON.stringify(ev)}\n\n`;
      vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
      return streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] } } as any).catch((e) => e);
    };
    const failed = await failWith({ type: 'response.failed', sequence_number: 1, response: { id: 'r0', status: 'failed', error: { code: 'usage_limit_reached', message: "You've hit your usage limit. Upgrade to Pro, or try again in 2 hours." } } });
    expect([failed.code, isQuotaExhaustedLlmError(failed), isRetryableLlmError(failed)]).toEqual(['usage_limit_reached', true, false]);
    const errEv: any = await failWith({ type: 'error', error: { type: 'usage_limit_reached', code: 'usage_limit_reached', message: 'The usage limit has been reached', resets_in_seconds: 7200 } });
    expect(isQuotaExhaustedLlmError(errEv)).toBe(true);
    expect(errEv.resetsAt).toBeGreaterThan(Date.now() + 7_000_000);
    expect(errEv.message).toMatch(/resets in ~120 min/);
    const codeOnly = await failWith({ type: 'response.failed', response: { id: 'r0', status: 'failed', error: { code: 'insufficient_quota', message: 'Upgrade your plan to continue.' } } });
    expect(isQuotaExhaustedLlmError(codeOnly)).toBe(true); // 正文没提额度，只有 code 写着
    const topLevel = await failWith({ type: 'error', code: 'insufficient_quota', message: 'Upgrade your plan', sequence_number: 1, param: null });
    expect([topLevel.code, isQuotaExhaustedLlmError(topLevel), isRetryableLlmError(topLevel)]).toEqual(['insufficient_quota', true, false]);
    const rate = await failWith({ type: 'response.failed', response: { id: 'r0', status: 'failed', error: { code: 'rate_limit_exceeded', message: 'Rate limit reached for gpt-5.5 on tokens per min. Please try again in 11.054s.' } } });
    expect([isQuotaExhaustedLlmError(rate), isRetryableLlmError(rate)]).toEqual([false, true]);
  });

  // 厂商原文(magpie overflow_stream_test.go,ChatGPT 后端 2026-10-13 实拍):超长在 200 的流里先来 error 再来 response.failed
  it('流里的超长按 400 抛(压缩后重试认得出),额度仍带 code、其余仍是 502', async () => {
    const { isRetryableLlmError, isQuotaExhaustedLlmError } = await import('./retry.js');
    const { isContextOverflowError } = await import('../services/contextWindowStore.js');
    const failWith = async (ev: any) => {
      const sse = `data: ${JSON.stringify({ type: 'response.created', response: { id: 'r0', status: 'in_progress' } })}\n\ndata: ${JSON.stringify(ev)}\n\n`;
      vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
      return streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] } } as any).catch((e) => e);
    };
    const overflow = { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model. Please adjust your input and try again.', param: 'input' };
    for (const ev of [{ type: 'error', error: overflow, sequence_number: 2 }, { type: 'response.failed', response: { id: 'r0', status: 'failed', error: overflow } }]) {
      const err = await failWith(ev);
      expect([err.status, err.code, isContextOverflowError(err), isRetryableLlmError(err)]).toEqual([400, 'context_length_exceeded', true, false]);
    }
    // 只有 code 写着超长、正文是别的话:照样认
    const codeOnly = await failWith({ type: 'response.failed', response: { status: 'failed', error: { code: 'context_length_exceeded', message: 'Request rejected.' } } });
    expect(isContextOverflowError(codeOnly)).toBe(true);
    const quota = await failWith({ type: 'response.failed', response: { status: 'failed', error: { code: 'usage_limit_reached', message: "You've hit your usage limit." } } });
    expect([quota.status, isQuotaExhaustedLlmError(quota)]).toEqual([502, true]);
    // 限流 / 额度 / 服务端错的正文会撞上超长表(「too many tokens」「N tokens > M maximum」「exceeds the limit of N」):不许判成超长(Codex 评审)
    const notOverflow = [
      { code: 'rate_limit_exceeded', message: 'Too many tokens per minute. Please try again in 8s.' },
      { code: 'usage_limit_reached', message: 'Daily token quota exceeded: 12000 tokens > 10000 maximum' },
      { code: 'billing_hard_limit_reached', message: 'Monthly token budget exceeded: 12000 tokens > 10000 maximum' },
      { code: 'server_error', message: 'Request exceeds the limit of 5000 concurrent requests' },
      { message: 'Too many tokens per minute, slow down' }, // 没 code 只有正文
    ];
    for (const error of notOverflow) {
      const err = await failWith({ type: 'response.failed', response: { status: 'failed', error } });
      expect([err.status, isContextOverflowError(err)], JSON.stringify(error)).toEqual([502, false]);
    }
    // invalid_request_error + 超长正文(Anthropic 风格的 code)照样认
    const typed = await failWith({ type: 'error', error: { type: 'invalid_request_error', message: "This model's maximum context length is 128000 tokens." } });
    expect([typed.status, isContextOverflowError(typed)]).toEqual([400, true]);
    const other = await failWith({ type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'An error occurred while processing your request.' } } });
    expect([other.status, isContextOverflowError(other), isRetryableLlmError(other)]).toEqual([502, false, true]);
  });

  // 与 openaiCompat 同一条极性契约:两套协议对「没报 / 报了 0」必须给出同一语义。
  it('reasoning_tokens 极性:上游没报 → 整个键缺席;明确报 0 → 键在且为 0', async () => {
    expect(await usageOf({ input_tokens: 10, output_tokens: 5 })).not.toHaveProperty('reasoning_tokens');
    expect(await usageOf({ input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 } }))
      .toHaveProperty('reasoning_tokens', 0);
  });

  it('parses streamed text + function_call into normalized OpenAI shape', async () => {
    const ev = (o: any): string => `data: ${JSON.stringify(o)}\n`;
    const sse = [
      ev({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'read_file', arguments: '' } }),
      ev({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"path":' }),
      ev({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"a.txt"}' }),
      ev({ type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' } }),
      ev({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'read_file', arguments: '{"path":"a.txt"}' } }),
      ev({ type: 'response.output_text.delta', delta: 'hello' }),
      ev({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 3 } } } }),
    ].join('');
    vi.stubGlobal('fetch', () =>
      Promise.resolve({
        ok: true,
        body: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(sse));
            c.close();
          },
        }),
      }),
    );

    const res = await streamOpenAiResponses({
      apiKey: 'x',
      baseUrl: 'https://example/codex',
      payload: { model: 'gpt-5-codex', messages: [], [ACCOUNT_MARK]: 'acct_1' },
    } as any);

    expect(res.content).toBe('hello');
    expect(res.toolCalls).toEqual([{ id: 'call_abc', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }]);
    expect(res.usage.prompt_tokens).toBe(10);
    expect(res.usage.reasoning_tokens).toBe(3); // 隐藏思考量拆账
    expect(res.finishReason).toBe('tool_calls');
    // 原始 output items 完整带回(reasoning 延续性的原料),顺序保持
    expect(res.outputItems?.map((i: any) => i.type)).toEqual(['reasoning', 'function_call']);
    expect(res.outputItems?.[0].encrypted_content).toBe('ENC');
  });

  it('executes final arguments from parallel calls even when deltas are absent or incomplete', async () => {
    const items = ['https://help.obsidian.md/data-storage', 'https://www.notion.com/help/export-your-content']
      .map((url, i) => ({ type: 'function_call', id: `fc_${i}`, call_id: `call_${i}`, name: 'web_fetch', arguments: JSON.stringify({ url }) }));
    const events = [
      ...items.map((item, i) => ({ type: 'response.output_item.added', output_index: i, item: { ...item, arguments: '' } })),
      { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"url":' },
      // Completion order can differ from creation order; replacing never concatenates a partial prefix.
      ...[1, 0].map(i => ({ type: 'response.output_item.done', output_index: i, item: items[i] })),
      { type: 'response.completed', response: {} },
    ];
    const sse = events.map(e => `data: ${JSON.stringify(e)}\n`).join('');
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
    const delta = vi.fn();
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-6-luna', messages: [] }, onToolCallDelta: delta } as any);
    expect(res.toolCalls.map(c => c.function.arguments)).toEqual(items.map(i => i.arguments));
    expect(res.toolCalls.map(c => c.id)).toEqual(['call_0', 'call_1']);
    expect(res.outputItems).toEqual(items);
    expect(delta).toHaveBeenCalledWith({ id: 'call_0', name: 'web_fetch', argsLen: items[0].arguments.length, args: items[0].arguments, argsDelta: items[0].arguments });
    expect(delta).toHaveBeenCalledWith({ id: 'call_1', name: 'web_fetch', argsLen: items[1].arguments.length, args: items[1].arguments, argsDelta: items[1].arguments.slice('{"url":'.length) });
  });

  it('a final function item without an added event is retained, but incomplete responses stay non-executable', async () => {
    const item = { type: 'function_call', id: 'fc_final', call_id: 'call_final', name: 'read_file', arguments: '{"path":"notes.md"}' };
    const sse = [{ type: 'response.output_item.done', output_index: 0, item }, { type: 'response.incomplete', response: {} }].map(e => `data: ${JSON.stringify(e)}\n`).join('');
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-6-luna', messages: [] } } as any);
    expect(res.toolCalls).toEqual([{ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } }]);
    expect(res.finishReason).toBe('length');
    expect(res.outputItems).toBeUndefined();
  });

  it('done-only calls retain provider order even when completion events arrive backwards', async () => {
    const items = ['write_file', 'read_file'].map((name, i) => ({ type: 'function_call', id: `fc_${i}`, call_id: `call_${i}`, name, arguments: i ? '{"path":"notes.md"}' : '{"path":"notes.md","content":"hello"}' }));
    const sse = [...[1, 0].map(i => ({ type: 'response.output_item.done', output_index: i, item: items[i] })), { type: 'response.completed', response: {} }].map(e => `data: ${JSON.stringify(e)}\n`).join('');
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-6-luna', messages: [] } } as any);
    expect(res.toolCalls.map(c => c.function.name)).toEqual(['write_file', 'read_file']);
    expect(res.outputItems).toEqual(items);
  });

  it('Codex 逆向头只在订阅路径(accountId)发;官方 BYOK 纯 Bearer——OpenAI-Beta 头会静默压掉 reasoning summary(实测 0 vs 160 条)', async () => {
    const sse = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n';
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', (_url: any, init: any) => {
      seen.push(init.headers);
      return Promise.resolve({
        ok: true,
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }),
      });
    });

    await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://api.openai.com/v1', payload: { model: 'gpt-5.6-luna', messages: [] } } as any);
    await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://chatgpt.com/backend-api/codex', payload: { model: 'gpt-5-codex', messages: [], [ACCOUNT_MARK]: 'acct_1' } } as any);

    expect(seen[0]['OpenAI-Beta']).toBeUndefined();
    expect(seen[0].originator).toBeUndefined();
    expect(seen[0]['chatgpt-account-id']).toBeUndefined();
    expect(seen[1]['OpenAI-Beta']).toBe('responses=experimental');
    expect(seen[1]['chatgpt-account-id']).toBe('acct_1');
  });

  it('OpenCode Go 的 /responses(导入的 Codex 配置):带会话头;官方 OpenAI 不带', async () => {
    const sse = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n';
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', (_url: any, init: any) => {
      seen.push(init.headers);
      return Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) });
    });
    await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://opencode.ai/inference/go/openai/v1', payload: { model: 'gpt-6-luna', messages: [], [SESSION_MARK]: 'sess-1' } } as any);
    await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://opencode.ai/inference/go/openai/v1', payload: { model: 'gpt-6-luna', messages: [], [RUN_MARK]: 'run-1' } } as any);
    await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://api.openai.com/v1', payload: { model: 'gpt-6-luna', messages: [], [SESSION_MARK]: 'sess-1' } } as any);
    expect(seen[0]['x-opencode-session']).toBe(openCodeSessionId('sess-1'));
    expect(seen[1]['x-opencode-session']).toBe(openCodeSessionId('run-1'));
    expect(seen[2]['x-opencode-session']).toBeUndefined();
  });

  it('response.incomplete 的原因是 content_filter:单独报 content_filter(安全审核拦下),不并进 length 去自动续写', async () => {
    const sse = [
      'data: {"type":"response.output_text.delta","delta":"半截"}',
      'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":5,"output_tokens":3},"incomplete_details":{"reason":"content_filter"}}}',
      '',
    ].join('\n');
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) }));
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-6-luna', messages: [] } } as any);
    expect(res.finishReason).toBe('content_filter');
    expect(res.outputItems).toBeUndefined();
  });

  it.each(['item', 'completed', 'part', 'delta'])('marks a refusal-only response as content_filter from %s', async source => {
    const part = { type: 'refusal', refusal: 'Unable to help.' };
    const item = { type: 'message', role: 'assistant', content: [part] };
    const events = [
      ...(source === 'item' ? [{ type: 'response.output_item.done', item }] : []),
      ...(source === 'part' ? [{ type: 'response.content_part.done', part }] : []),
      ...(source === 'delta' ? [{ type: 'response.refusal.delta', delta: part.refusal }] : []),
      { type: 'response.completed', response: source === 'completed' ? { output: [item] } : {} },
    ];
    const onToken = vi.fn();
    vi.stubGlobal('fetch', async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://example/codex', payload: { model: 'gpt-6-luna', messages: [] }, onToken } as any);
    expect(res).toMatchObject({ content: '', finishReason: 'content_filter', toolCalls: [] });
    expect(res.streamEndedEarly).not.toBe(true);
    expect(res.outputItems).toBeUndefined();
    expect(onToken).not.toHaveBeenCalled();
  });

  it('response.incomplete(输出截断)归一化为 finishReason=length——半截函数参数不得伪装成 tool_calls 被执行', async () => {
    const sse = [
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc1","call_id":"call_1","name":"write_file","arguments":""}}',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc1","delta":"{\\"path\\":\\"a.txt\\",\\"content\\":\\"半截"}',
      'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":5,"output_tokens":99},"incomplete_details":{"reason":"max_output_tokens"}}}',
      '',
    ].join('\n');
    vi.stubGlobal('fetch', () =>
      Promise.resolve({
        ok: true,
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }),
      }),
    );
    const res = await streamOpenAiResponses({ apiKey: 'x', baseUrl: 'https://api.openai.com/v1', payload: { model: 'gpt-5.6-luna', messages: [] } } as any);
    expect(res.finishReason).toBe('length');
    expect(res.toolCalls.length).toBe(1); // 调用保留(供 loop 置错回喂),但绝不能报 tool_calls
  });
});

// ── B4①(C-6):Codex 后端的粘性路由态 x-codex-turn-state ───────────────────────
describe('x-codex-turn-state 回带(TANGU_CODEX_TURN_STATE)', () => {
  const OLD = process.env.TANGU_CODEX_TURN_STATE;
  afterEach(() => {
    vi.unstubAllGlobals();
    if (OLD === undefined) delete process.env.TANGU_CODEX_TURN_STATE;
    else process.env.TANGU_CODEX_TURN_STATE = OLD;
  });

  const SSE = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n';
  const stubFetch = (seen: Array<Record<string, string>>, turnState: string | null = 'TS-1') =>
    vi.stubGlobal('fetch', (_u: any, init: any) => {
      seen.push(init.headers);
      return Promise.resolve({
        ok: true,
        headers: new Headers(turnState ? { 'x-codex-turn-state': turnState } : {}),
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(SSE)); c.close(); } }),
      });
    });
  const call = (runId?: string, accountId: string | null = 'acct_1') =>
    streamOpenAiResponses({
      apiKey: 'x', baseUrl: 'https://chatgpt.com/backend-api/codex',
      payload: {
        model: 'gpt-5-codex', messages: [],
        ...(accountId ? { [ACCOUNT_MARK]: accountId } : {}),
        ...(runId ? { [RUN_MARK]: runId } : {}),
      },
    } as any);

  it('闸开:同 run 的后续请求回带,换一个 run 不带(跨 run 回带 = 把别人的路由态贴上去)', async () => {
    process.env.TANGU_CODEX_TURN_STATE = '1';
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen);
    await call('run-A');
    await call('run-A');
    await call('run-B');
    await call('run-A');
    expect(seen[0]['x-codex-turn-state']).toBeUndefined(); // 首请求无从回带
    expect(seen[1]['x-codex-turn-state']).toBe('TS-1');
    expect(seen[2]['x-codex-turn-state']).toBeUndefined(); // 新 run:不继承
    expect(seen[3]['x-codex-turn-state']).toBe('TS-1');
  });

  it('闸关(缺省)一次都不回带', async () => {
    // 显式清掉实验变量:测试进程若本来就带着 TANGU_CODEX_TURN_STATE=1 启动,这条用例实际测的是
    // 「闸开」并会红(评审 #11)。还原交给本 describe 的 afterEach(它按 OLD 逐字恢复)。
    delete process.env.TANGU_CODEX_TURN_STATE;
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen);
    await call('run-C');
    await call('run-C');
    expect(seen[1]['x-codex-turn-state']).toBeUndefined();
  });

  it('没有 run 身份时不回带(宁可测不出,不串 run)', async () => {
    process.env.TANGU_CODEX_TURN_STATE = '1';
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen);
    await call(undefined);
    await call(undefined);
    expect(seen[1]['x-codex-turn-state']).toBeUndefined();
  });

  it('上游根本没给这个头 → 无可回带(报表据此把「不存在」与「无效果」分开)', async () => {
    process.env.TANGU_CODEX_TURN_STATE = '1';
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, null);
    await call('run-D');
    await call('run-D');
    expect(seen[1]['x-codex-turn-state']).toBeUndefined();
  });
});

describe('过载换路由(Codex 订阅端点的 session_id)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const OK = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n';
  const OVERLOADED = `data: ${JSON.stringify({ type: 'response.failed', response: { error: { code: 'server_is_overloaded', message: 'Our servers are currently overloaded. Please try again later.' } } })}\n`;
  const BAD_REQUEST = `data: ${JSON.stringify({ type: 'response.failed', response: { error: { code: 'invalid_request_error', message: 'bad' } } })}\n`;
  /** 按顺序吐 bodies 里的流;记下每次请求头。 */
  const stubFetch = (seen: Array<Record<string, string>>, bodies: string[]) => {
    let i = 0;
    vi.stubGlobal('fetch', (_u: any, init: any) => {
      seen.push(init.headers);
      const sse = bodies[Math.min(i++, bodies.length - 1)];
      return Promise.resolve({ ok: true, headers: new Headers(), body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) });
    });
  };
  const call = (key: string | undefined, accountId: string | null = 'acct_1') =>
    streamOpenAiResponses({
      apiKey: 'x', baseUrl: 'https://chatgpt.com/backend-api/codex',
      payload: { model: 'gpt-6-luna', messages: [], ...(key ? { prompt_cache_key: key } : {}), ...(accountId ? { [ACCOUNT_MARK]: accountId } : {}) },
    } as any);

  it('过载一次后,同一把键的后续请求换到新 session_id 并一直用它;别的键不变', async () => {
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, [OK, OVERLOADED, OK, OK, OK]);
    await call('agent:reroute-a:gpt-6-luna');
    await expect(call('agent:reroute-a:gpt-6-luna')).rejects.toThrow(/overloaded/);
    await call('agent:reroute-a:gpt-6-luna');
    await call('agent:reroute-a:gpt-6-luna');
    await call('agent:reroute-b:gpt-6-luna');
    const original = stableSessionUuid('agent:reroute-a:gpt-6-luna');
    expect(seen[0].session_id).toBe(original);
    expect(seen[1].session_id).toBe(original); // 过载的那次还是原键
    expect(seen[2].session_id).not.toBe(original);
    expect(seen[3].session_id).toBe(seen[2].session_id); // 换过之后稳定,新路由能积累缓存
    expect(seen[4].session_id).toBe(stableSessionUuid('agent:reroute-b:gpt-6-luna'));
  });

  it('换过的键再过载,再换一次', async () => {
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, [OVERLOADED, OVERLOADED, OK]);
    await expect(call('agent:reroute-c:gpt-6-luna')).rejects.toThrow();
    await expect(call('agent:reroute-c:gpt-6-luna')).rejects.toThrow();
    await call('agent:reroute-c:gpt-6-luna');
    expect(new Set(seen.map((h) => h.session_id)).size).toBe(3);
  });

  it('不是过载的失败不换键', async () => {
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, [BAD_REQUEST, OK]);
    await expect(call('agent:reroute-d:gpt-6-luna')).rejects.toThrow();
    await call('agent:reroute-d:gpt-6-luna');
    expect(seen[1].session_id).toBe(stableSessionUuid('agent:reroute-d:gpt-6-luna'));
  });

  it('迟到的过载失败不再换掉已经换好的键(同一把键的并发请求)', async () => {
    const seen: Array<Record<string, string>> = [];
    const pending: Array<(sse: string) => void> = [];
    vi.stubGlobal('fetch', (_u: any, init: any) => {
      seen.push(init.headers);
      return new Promise((resolve) => pending.push((sse) => resolve({ ok: true, headers: new Headers(), body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) })));
    });
    const key = 'agent:reroute-f:gpt-6-luna';
    const p = call(key);
    const q = call(key); // 和 p 一起用原键发出
    await vi.waitFor(() => expect(pending.length).toBe(2));
    pending[0](OVERLOADED);
    await expect(p).rejects.toThrow(); // p 先失败 → 换到新键
    const r = call(key);
    await vi.waitFor(() => expect(pending.length).toBe(3));
    pending[2](OK);
    await r;
    pending[1](OVERLOADED);
    await expect(q).rejects.toThrow(); // q 迟到的失败:映射已不是它发出时的键,不动
    const t = call(key);
    await vi.waitFor(() => expect(pending.length).toBe(4));
    pending[3](OK);
    await t;
    expect(seen[1].session_id).toBe(seen[0].session_id);
    expect(seen[2].session_id).not.toBe(seen[0].session_id);
    expect(seen[3].session_id).toBe(seen[2].session_id);
  });

  it('官方 Responses(BYOK,没有账号标记)不发 session_id,也不记换路由', async () => {
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, [OVERLOADED, OK, OK]);
    await expect(call('agent:reroute-g:gpt-6-luna', null)).rejects.toThrow();
    await call('agent:reroute-g:gpt-6-luna', null);
    expect(seen[1].session_id).toBeUndefined();
    await call('agent:reroute-g:gpt-6-luna');
    expect(seen[2].session_id).toBe(stableSessionUuid('agent:reroute-g:gpt-6-luna'));
  });

  it('换路由后不回带这个 run 旧的 x-codex-turn-state', async () => {
    const OLD = process.env.TANGU_CODEX_TURN_STATE;
    process.env.TANGU_CODEX_TURN_STATE = '1';
    try {
      const seen: Array<Record<string, string>> = [];
      const bodies = [OK, OVERLOADED, OK];
      let i = 0;
      vi.stubGlobal('fetch', (_u: any, init: any) => {
        seen.push(init.headers);
        const sse = bodies[i++];
        return Promise.resolve({ ok: true, headers: new Headers({ 'x-codex-turn-state': 'TS-old' }), body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) });
      });
      const run = (k: string) => streamOpenAiResponses({
        apiKey: 'x', baseUrl: 'https://chatgpt.com/backend-api/codex',
        payload: { model: 'gpt-6-luna', messages: [], prompt_cache_key: k, [ACCOUNT_MARK]: 'acct_1', [RUN_MARK]: 'run-reroute-h' },
      } as any);
      await run('agent:reroute-h:gpt-6-luna');
      await expect(run('agent:reroute-h:gpt-6-luna')).rejects.toThrow();
      await run('agent:reroute-h:gpt-6-luna');
      expect(seen[1]['x-codex-turn-state']).toBe('TS-old');
      expect(seen[2]['x-codex-turn-state']).toBeUndefined();
    } finally {
      if (OLD === undefined) delete process.env.TANGU_CODEX_TURN_STATE;
      else process.env.TANGU_CODEX_TURN_STATE = OLD;
    }
  });

  it('换路由按账号分开:一个账号过载不改另一个账号同名键的 session_id', async () => {
    const seen: Array<Record<string, string>> = [];
    stubFetch(seen, [OVERLOADED, OK, OK]);
    const key = 'agent:reroute-i:gpt-6-luna';
    await expect(call(key, 'acct_A')).rejects.toThrow();
    await call(key, 'acct_B');
    await call(key, 'acct_A');
    expect(seen[1].session_id).toBe(stableSessionUuid(key));
    expect(seen[2].session_id).not.toBe(stableSessionUuid(key));
  });

  it('换路由后迟到的成功响应不把旧路由的 turn-state 写回', async () => {
    const OLD = process.env.TANGU_CODEX_TURN_STATE;
    process.env.TANGU_CODEX_TURN_STATE = '1';
    try {
      const seen: Array<Record<string, string>> = [];
      const pending: Array<(sse: string) => void> = [];
      vi.stubGlobal('fetch', (_u: any, init: any) => {
        seen.push(init.headers);
        return new Promise((resolve) => pending.push((sse) => resolve({ ok: true, headers: new Headers({ 'x-codex-turn-state': 'TS-old' }), body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }) })));
      });
      const run = () => streamOpenAiResponses({
        apiKey: 'x', baseUrl: 'https://chatgpt.com/backend-api/codex',
        payload: { model: 'gpt-6-luna', messages: [], prompt_cache_key: 'agent:reroute-j:gpt-6-luna', [ACCOUNT_MARK]: 'acct_1', [RUN_MARK]: 'run-reroute-j' },
      } as any);
      const a = run();
      const b = run(); // 和 a 一起用原键发出
      await vi.waitFor(() => expect(pending.length).toBe(2));
      pending[0](OVERLOADED);
      await expect(a).rejects.toThrow();
      pending[1](OK);
      await b; // 迟到的成功:带回的是旧路由的 turn-state
      const c = run();
      await vi.waitFor(() => expect(pending.length).toBe(3));
      pending[2](OK);
      await c;
      expect(seen[2].session_id).not.toBe(seen[0].session_id);
      expect(seen[2]['x-codex-turn-state']).toBeUndefined();
    } finally {
      if (OLD === undefined) delete process.env.TANGU_CODEX_TURN_STATE;
      else process.env.TANGU_CODEX_TURN_STATE = OLD;
    }
  });

  it('HTTP 503 也算过载', async () => {
    const seen: Array<Record<string, string>> = [];
    let i = 0;
    vi.stubGlobal('fetch', (_u: any, init: any) => {
      seen.push(init.headers);
      if (i++ === 0) return Promise.resolve(new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 }));
      return Promise.resolve({ ok: true, headers: new Headers(), body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(OK)); c.close(); } }) });
    });
    await expect(call('agent:reroute-e:gpt-6-luna')).rejects.toThrow();
    await call('agent:reroute-e:gpt-6-luna');
    expect(seen[1].session_id).not.toBe(stableSessionUuid('agent:reroute-e:gpt-6-luna'));
  });
});
