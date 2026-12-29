import { expect, it } from 'vitest';
import { sendWithEffort, confirmEffort } from './effortWire.js';
import { openaiToAnthropicBody } from './anthropicMessages.js';
import { buildOpenAiCompatPayload, compatWireMessages, tuneOpenAiDirectPayload, PROTOCOL_MARK } from './openaiCompat.js';
import { createProviderRegistry } from './providerRegistry.js';
import { modelSupportsVision, resolveModelCapability } from './modelCapabilities.js';
import { modelContextWindow } from '../services/contextBudget.js';
import { hostedOptions, thinkingCatalog } from '../services/modelCatalog.js';

const flash = 'moonshot-ai/kimi-k3.2-flash';

it.each([
  ['https://api.tokenplus.cn/v1', flash],
  ['https://api.tokenplus.ai/v1', flash + '?provider=moonshot-ai'],
])('keeps the TokenPlus route, five Kimi Flash levels and tool reasoning at %s', (baseUrl, modelId) => {
  const reg = createProviderRegistry([{ providerId: 'custom', baseUrl, protocol: 'openai', modelIds: [modelId] }]);
  const { model, apiModelId } = reg.resolve('custom/' + modelId)!;
  const cap = resolveModelCapability({ baseUrl, modelId: apiModelId, protocol: 'openai' });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  expect(thinkingCatalog(cap)).toEqual({ thinkingLevels: levels });
  expect(modelContextWindow('custom/' + modelId)).toBe(1_000_000);
  expect(modelSupportsVision(modelId)).toBe(true);
  const call = { id: 't1', type: 'function' as const, function: { name: 'lookup', arguments: '{}' } };
  const assistant = { role: 'assistant' as const, content: '', reasoning_content: 'prior', tool_calls: [call] };
  for (const requested of ['off', 'minimal', ...levels]) {
    const payload = buildOpenAiCompatPayload({ model, apiModelId, maxTokens: 8192, temperature: 0.7,
      messages: [assistant, { role: 'tool', tool_call_id: 't1', content: 'ok' }] });
    const expected = levels.includes(requested) ? requested : 'low';
    expect(tuneOpenAiDirectPayload(payload, requested, baseUrl)).toBe(expected);
    expect(payload).toMatchObject({ model: modelId, reasoning_effort: expected, max_completion_tokens: 8192 });
    expect(payload[PROTOCOL_MARK]).toBe('openai');
    for (const key of ['temperature', 'max_tokens', 'thinking', 'enable_thinking']) {
      expect(payload).not.toHaveProperty(key);
    }
    expect(compatWireMessages(payload, { baseUrl })[0]).toEqual(assistant);
  }
});

it.each([
  ['https://api.tokenplus.cn.example.org/v1', flash],
  ['https://relay.example/v1', flash],
  ['https://api.tokenplus.cn/v1', flash + '-other'],
  ['https://api.tokenplus.cn/v1', 'other/kimi-k3.2-flash'],
])('does not extend Kimi replay or native fields to %s %s', (baseUrl, modelId) => {
  const cap = resolveModelCapability({ baseUrl, modelId });
  expect(cap.format).toBe('prefix');
  expect(cap.replayReasoning).toBeUndefined();
});

it('uses DeepSeek Messages effort instead of ignored Claude budgets only on the official host', () => {
  for (const level of ['off', 'low', 'high', 'max', 'xhigh']) {
    for (const host of ['api.deepseek.com', 'api.deepseek.com.example.org']) {
      const p = { model: 'deepseek-flash', messages: [], [PROTOCOL_MARK]: 'anthropic-messages' };
      tuneOpenAiDirectPayload(p, level, 'https://' + host + '/anthropic');
      const b = openaiToAnthropicBody(p);
      if (host !== 'api.deepseek.com') expect(b.thinking.budget_tokens).toBeGreaterThan(0);
      else {
        expect(b.thinking).toEqual({ type: level === 'off' ? 'disabled' : 'enabled' });
        expect(b.output_config?.effort).toBe(level === 'off' ? undefined : level === 'xhigh' ? 'high' : level);
      }
    }
  }
});

it('uses server choices for opaque model ids without copying other fields', () => {
  const o = hostedOptions({ id: 'opaque', thinkingOptions: { thinkingLevels: ['low', 'high'], arbitrary: 1 } });
  expect(o.thinkingLevels).toEqual(['low', 'high']);
  expect(o).not.toHaveProperty('arbitrary');
});

it.each(['chat', 'messages', 'responses'] as const)('retries one explicit rejection and caches a successful downgrade per endpoint and account: %s', async protocol => {
  const field = protocol === 'chat' ? 'reasoning_effort' : protocol === 'messages' ? 'output_config.effort' : 'reasoning.effort';
  const [name, key] = field.split('.');
  const body = { model: 'm', [name]: key ? { effort: 'max' } : 'max' };
  const sent: string[] = [];
  const send = async (wire: any) => {
    const value = key ? wire[name][key] : wire[name];
    sent.push(value);
    return value === 'high' ? new Response('ok') : new Response('Invalid ' + field + '. Supported values: ["low","high"]', { status: 400 });
  };
  for (const account of ['one', 'one', 'two']) confirmEffort(await sendWithEffort(protocol, 'example', account, body, send), 'stop', 'ok', 0);
  expect(sent).toEqual(['max', 'high', 'high', 'max', 'high']);
  await sendWithEffort(protocol, 'example', 'one', body, send, undefined, true);
  expect(sent.at(-1)).toBe('max');
});

it('does not retry Off, raise Low, or retry unrelated errors', async () => {
  for (const [effort, status, field] of [['low', 400, 'reasoning_effort'], ['none', 400, 'reasoning_effort'], ['max', 429, 'reasoning_effort'], ['max', 400, 'temperature']] as const) {
    let calls = 0;
    await sendWithEffort('chat', 'other', '', { reasoning_effort: effort }, async () => {
      calls++;
      return new Response('Invalid ' + field + '. Supported values: high', { status });
    });
    expect(calls).toBe(1);
  }
});

it.each([
  'Invalid temperature. reasoning_effort supported values: high',
  'Invalid reasoning_effort. Supported values: high, other',
  'Invalid reasoning_effort. Supported values: high, max',
  '{"error":{"param":"temperature","message":"Invalid reasoning_effort. Supported values: high"}}',
])('rejects ambiguous lists and other parameters: %s', async error => {
  let calls = 0;
  await sendWithEffort('chat', 'ambiguous', '', { reasoning_effort: 'max' }, async () => {
    calls++;
    return new Response(error, { status: 400 });
  });
  expect(calls).toBe(1);
});

it('expires learned values and never caches a failed retry', async () => {
  const realNow = Date.now;
  let now = realNow();
  const seen: string[] = [];
  try {
    Date.now = () => now;
    const send = async (body: any) => {
      seen.push(body.reasoning_effort);
      if (body.reasoning_effort === 'high' && seen.length > 2) return new Response('ok');
      return new Response(JSON.stringify({ error: { param: 'reasoning_effort', message: 'Unsupported value. Allowed values: low, high' } }), { status: 400 });
    };
    for (const advance of [0, 0, 599999, 2]) {
      now += advance;
      confirmEffort(await sendWithEffort('chat', 'clock', '', { reasoning_effort: 'max' }, send), 'stop', 'ok', 0);
    }
    expect(seen).toEqual(['max', 'high', 'max', 'high', 'high', 'max', 'high']);
  } finally { Date.now = realNow; }
});

it('reads a common Responses allowed-values error without a param and keeps rejection bodies intact', async () => {
  const body = { model: 'm', reasoning: { effort: 'max', summary: 'auto' } };
  const reasons: object[] = [];
  const result = await sendWithEffort('responses', 'relay', '', body, async wire => {
    reasons.push(wire.reasoning);
    return new Response("Unsupported value: 'reasoning.effort' does not support 'max'. Supported values are: 'low', 'medium', and 'high'.", { status: 400 });
  });
  expect(reasons).toEqual([body.reasoning, { effort: 'high', summary: 'auto' }]);
  expect(await result.text()).toContain('Unsupported value');
});

it('does not learn a downgrade on a 200 SSE error, truncated stream, or empty answer', async () => {
  const sent: string[] = [];
  const send = async (b: any) => {
    sent.push(b.reasoning_effort);
    return b.reasoning_effort === 'max'
      ? new Response('Invalid reasoning_effort. Supported values: high', { status: 400 })
      : new Response('data: {"error":{"message":"failed"}}\n\n');
  };
  for (const finish of ['error', 'length', 'stop', 'error']) {
    const res = await sendWithEffort('chat', 'sse', '', { reasoning_effort: 'max' }, send);
    if (finish !== 'error') confirmEffort(res, finish, finish === 'stop' ? '' : 'partial', 0);
  }
  expect(sent).toEqual(['max','high','max','high','max','high','max','high']);
});
