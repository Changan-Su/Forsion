import { isRetryableLlmError, withLlmRetry } from './retry.js';
/** 三个直连客户端都把 Retry-After 响应头挂到 LlmError.retryAfterMs 上(重试链据此等待,llm/retry.ts)。 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { streamOpenAiCompat } from './openaiCompat.js';
import { streamOpenAiResponses } from './openaiResponses.js';
import { streamAnthropicMessages } from './anthropicMessages.js';

afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, headers: Record<string, string>, body = { error: { message: 'Rate limit reached for requests' } }) =>
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })));

describe('Retry-After 进报错', () => {
  it('openaiCompat:retry-after 秒数', async () => {
    reply(429, { 'retry-after': '7' });
    const err: any = await streamOpenAiCompat({ apiKey: 'k', baseUrl: 'https://api.openai.com/v1', payload: { model: 'gpt-x', messages: [] } } as any).catch((e) => e);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(7000);
  });
  it('openaiResponses:retry-after-ms 优先', async () => {
    reply(429, { 'retry-after-ms': '1500', 'retry-after': '9' });
    const err: any = await streamOpenAiResponses({ apiKey: 'k', baseUrl: 'https://example/codex', payload: { model: 'gpt-5-codex', messages: [] } } as any).catch((e) => e);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(1500);
  });
  it('anthropicMessages:529 过载 + HTTP-date', async () => {
    const at = new Date(Date.now() + 20_000).toUTCString();
    reply(529, { 'retry-after': at }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } as any);
    const err: any = await streamAnthropicMessages({ apiKey: 'k', baseUrl: 'https://api.anthropic.com', payload: { model: 'claude-x', messages: [] } } as any).catch((e) => e);
    expect(err.status).toBe(529);
    expect(err.retryAfterMs).toBeGreaterThan(17_000);
    expect(err.retryAfterMs).toBeLessThanOrEqual(20_000);
  });
  it('没有这个头 → 不挂', async () => {
    reply(503, {});
    const err: any = await streamOpenAiCompat({ apiKey: 'k', baseUrl: 'https://api.openai.com/v1', payload: { model: 'gpt-x', messages: [] } } as any).catch((e) => e);
    expect(err.status).toBe(503);
    expect(err.retryAfterMs).toBeUndefined();
  });
});

describe('terminal failures and narrowly scoped malformed stops', () => {
  const compat = async (frame: unknown, baseUrl = 'https://openrouter.ai/api/v1') => {
    vi.stubGlobal('fetch', async () => new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n'));
    return streamOpenAiCompat({ apiKey: 'k', baseUrl, payload: { model: 'm', messages: [] } } as any);
  };
  it.each([streamOpenAiCompat, streamAnthropicMessages, streamOpenAiResponses])('preserves HTTP failure over body hints', async stream => {
    reply(403, {});
    const error = await stream({ apiKey: 'k', baseUrl: 'https://example/v1', payload: { model: 'm', messages: [] } } as any).catch(e => e);
    expect(error.status).toBe(403);
    expect(isRetryableLlmError(error)).toBe(false);
  });
  it.each(['model_not_found', 'content_policy_violation', 'insufficient_quota', 'invalid_request_error'])('does not resend %s', async code => {
    const error = await compat({ error: { code, message: 'unavailable' } }).catch(e => e);
    expect(error.code).toBe(code);
    expect(isRetryableLlmError(error)).toBe(false);
  });
  it('requires an empty, non-refusal OpenRouter stop without tools', async () => {
    const stop = { finish_reason: 'stop', native_finish_reason: 'MALFORMED_RESPONSE' };
    const error = await compat({ choices: [stop] }).catch(e => e);
    expect(error.code).toBe('MALFORMED_RESPONSE');
    expect(isRetryableLlmError(error)).toBe(true);
    await compat({ choices: [stop] }, 'https://example/v1');
    for (const choice of [{ finish_reason: 'stop' }, { ...stop, finish_reason: 'length' },
      { ...stop, delta: { refusal: 'no' } }, { ...stop, delta: { content: 'ok' } },
      { ...stop, delta: { tool_calls: [{ index: 0, function: { name: 'read' } }] } }]) await compat({ choices: [choice] });
  });
});

it('includes only the transport reason code in a fetch error', async () => {
  vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed', {
    cause: Object.assign(new Error('private connection details'), { code: 'ECONNREFUSED', hostname: 'private.example' }),
  }); });
  await expect(streamOpenAiCompat({ apiKey: 'k', baseUrl: 'https://example/v1', payload: { model: 'm', messages: [] } } as any))
    .rejects.toMatchObject({ message: 'fetch failed (ECONNREFUSED)' });
});

it('a Responses terminal model error is attempted once and keeps its code in history', async () => {
  const frame = { type: 'response.failed', response: { error: { code: 'model_not_found', message: 'unavailable' } } };
  const fetch = vi.fn(async () => new Response('data: ' + JSON.stringify(frame) + '\n\n'));
  vi.stubGlobal('fetch', fetch);
  await expect(withLlmRetry(() => streamOpenAiResponses({ apiKey: 'k', baseUrl: 'https://example/v1', payload: { model: 'm', messages: [] } } as any)))
    .rejects.toMatchObject({ message: '[model_not_found] unavailable' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
