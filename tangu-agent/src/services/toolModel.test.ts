import { toolModelTiming } from './toolModelTiming.js';
import { LlmError } from '../core/types.js';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { configureTangu } from '../seams/runtime.js';
import { executeTool } from '../tools/registry.js';
import { registerToolProvider, unregisterToolProvider } from '../tools/toolRegistry.js';
import { createTanguProfile } from '../profiles/index.js';
import { makeAskModel, TOOL_MODEL_LIMITS, type AskModel, type ToolModelRun } from './toolModel.js';

const profile = createTanguProfile({ sandboxMode: 'none' });
const IMAGE = 'data:image/jpeg;base64,AAAA';
let stream: ReturnType<typeof vi.fn>, payload: ReturnType<typeof vi.fn>, consume: ReturnType<typeof vi.fn>, log: ReturnType<typeof vi.fn>, allowed: boolean;
let charged: number[], over: boolean;
const run = (patch: Partial<ToolModelRun> = {}): ToolModelRun => ({
  modelId: 'p/m', userId: 'u', sessionId: 's', runId: 'r', appId: 'app', client: 'desktop/1.0.0', thinkingLevel: () => 'high',
  charge: (c) => charged.push(c), costExceeded: () => over, ...patch,
});

function observeTiming() {
  const samples: Readonly<Record<string, number | undefined>>[] = [];
  toolModelTiming.observe = sample => { samples.push(sample); };
  onTestFinished(() => { delete toolModelTiming.observe; });
  return samples;
}

beforeEach(() => {
  charged = []; over = false; allowed = true;
  payload = vi.fn(async (o: unknown) => o);
  stream = vi.fn(async ({ onToken }: { onToken: (d: string) => void }) => { onToken('click 1'); onToken(' 2\n'); return { content: 'click 1 2\n', usage: { prompt_tokens: 100, completion_tokens: 5, cached_tokens: 7 } }; });
  consume = vi.fn(async () => ({ ok: true })); log = vi.fn(async () => {});
  configureTangu({
    host: { query: async () => [] }, profile,
    brain: {
      llm: { resolveModelAndKey: async () => ({ model: { name: 'M', provider: 'p' }, apiKey: 'secret', baseUrl: 'x', apiModelId: 'm' }), buildProviderPayload: payload, streamProviderCompletion: stream },
      users: { getUserById: async () => ({ id: 'u', username: 'me' }) }, models: { listDirectProviders: () => [{ providerId: 'p', noVisionModelIds: ['blind'] }] },
    },
    billing: { calculateCost: async (_m: string, i: number, o: number) => i + o, canConsumeTokenPoints: async () => ({ ok: allowed }), consumeTokenPoints: consume, logApiUsage: log },
  } as never);
});

describe('askModel', () => {
  it('streams the reply, uses the model of the run and settles it once', async () => {
    const got: string[] = [];
    await expect(makeAskModel(run())({ instructions: 'I', text: 'T', images: [IMAGE], thinking: 'low', onText: (d) => got.push(d) })).resolves.toEqual({ text: 'click 1 2\n' });
    expect(got).toEqual(['click 1', ' 2\n']);
    expect(payload.mock.calls[0][0]).toMatchObject({ apiModelId: 'm', thinkingLevel: 'low', client: 'desktop/1.0.0', usageSource: 'app', projectSource: '' });
    expect(JSON.stringify(payload.mock.calls[0][0].messages)).toContain(IMAGE);
    expect(charged).toEqual([105]); expect(consume).toHaveBeenCalledTimes(1); expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0].slice(0, 12)).toEqual(['me', 'p/m', 'M', 'p', 100, 5, true, undefined, 'app', 105, 7, 'desktop/1.0.0']);
  });

  it('reports only timings, sizes and actual usage, distinguishing missing cache data from zero', async () => {
    const samples = observeTiming();
    const ask = makeAskModel(run());
    await ask({ instructions: 'Private', text: 'Hello', images: [IMAGE] });
    stream.mockImplementationOnce(async ({ onResponseStart, onToken }) => {
      onResponseStart(); onToken('Private reply');
      return { content: 'Private reply', usage: { prompt_tokens: 51, cached_tokens: 0 } };
    }).mockRejectedValueOnce(Object.assign(new Error('Private reason'), { status: 429, retryAfterMs: 3100 }));
    await ask({ instructions: '', text: 'Hello' });
    await expect(ask({ instructions: '', text: 'Hi' })).rejects.toThrow('Private reason');
    expect(samples).toHaveLength(3);
    expect(samples[0]).toMatchObject({ images: 1, imageBytes: 3, instructionChars: 7, textChars: 5, promptTokens: 100, cachedTokens: 7, firstTextMs: expect.any(Number) });
    expect(samples[1]).toMatchObject({ cachedTokens: 0, responseMs: expect.any(Number), requestAt: expect.any(Number), prepareMs: expect.any(Number) });
    expect(samples[2]).toMatchObject({ status: 429, retryAfterMs: 3100 });
    expect(samples[2].cachedTokens).toBeUndefined();
    for (const sample of samples) {
      for (const value of Object.values(sample)) expect(value === undefined || Number.isFinite(value)).toBe(true);
    }
  });

  it('reports the initial image size and settles even when a callback clears the input', async () => {
    const samples = observeTiming();
    const ask = makeAskModel(run());
    const images = [IMAGE];
    await ask({ instructions: '', text: 'Hi', images, onText: () => { images.length = 0; } });
    const failed = Object.assign(new LlmError(502, 'Please try again in 3.877s.'), { code: 'rate_limit_exceeded' });
    stream.mockImplementationOnce(async ({ onToken }) => { onToken('answer'); throw failed; });
    images.push(IMAGE);
    await expect(ask({ instructions: '', text: 'Hi', images, onText: () => { images[0] = null as never; } })).rejects.toBe(failed);
    expect(consume).toHaveBeenCalledTimes(2);
    expect(samples[0]).toMatchObject({ images: 1, imageBytes: 3 });
    expect(samples[1]).toMatchObject({ images: 1, imageBytes: 3, status: 502, rateLimited: 1, retryAfterMs: 3877 });
  });

  it('settles before diagnostics and never reads a plugin failure as a provider error', async () => {
    const samples = observeTiming();
    const ask = makeAskModel(run());
    const unreadable = Object.defineProperty(new Error('callback failed'), 'status', {
      get() { throw new Error('unreadable status'); },
    });
    const localLimit = Object.assign(new Error('plugin busy'), { status: 429, retryAfterMs: 123 });
    const unreadableUsage = Object.defineProperty(new Error('plugin closed'), 'partialUsage', {
      get() { throw new Error('unreadable usage'); },
    });
    for (const failure of [unreadableUsage, unreadable, localLimit]) {
      await expect(ask({ instructions: '', text: 'Hi', onText: () => { throw failure; } })).rejects.toBe(failure);
    }
    expect(consume).toHaveBeenCalledTimes(3);
    expect(charged).toHaveLength(3);
    expect(samples).toHaveLength(3);
    for (const sample of samples) {
      expect(sample.rateLimited).toBe(0);
      expect(sample.status).toBeUndefined();
      expect(sample.retryAfterMs).toBeUndefined();
    }
  });

  it('preserves answers, failures and charges when an observer throws or rejects', async () => {
    onTestFinished(() => { delete toolModelTiming.observe; });
    const ask = makeAskModel(run());
    const failure = new Error('provider failure');
    const request = { instructions: '', text: 'Hi' };
    for (const observe of [() => { throw new Error('no space'); }, async () => { throw new Error('closed'); }]) {
      toolModelTiming.observe = observe;
      await expect(ask(request)).resolves.toEqual({ text: 'click 1 2\n' });
      stream.mockImplementationOnce(async ({ onToken }) => { onToken('answer'); throw failure; });
      await expect(ask(request)).rejects.toBe(failure);
    }
    expect(consume).toHaveBeenCalledTimes(4);
    expect(charged).toHaveLength(4);
  });

  it('does not count an estimate or the empty usage defaults as measured tokens', async () => {
    const samples = observeTiming();
    const ask = makeAskModel(run());
    for (const usage of [{ prompt_tokens: 0, completion_tokens: 0 }, { prompt_estimated: true, prompt_tokens: 120, completion_tokens: 4 }]) {
      stream.mockResolvedValueOnce({ content: 'ok', usage });
      await ask({ instructions: '', text: 'Hi' });
    }
    expect(samples).toHaveLength(2);
    for (const sample of samples) {
      expect(sample.promptTokens).toBeUndefined();
      expect(sample.completionTokens).toBeUndefined();
      expect(sample.cachedTokens).toBeUndefined();
    }
  });

  it('puts a line break between the parts of one reply', async () => {
    const got: string[] = [];
    stream.mockImplementation(async ({ onToken, onTextPart }: { onToken: (d: string) => void; onTextPart: () => void }) => { onToken('click 1 2'); onTextPart(); onToken('wait\n'); onTextPart(); return { content: 'click 1 2wait\n' }; });
    await expect(makeAskModel(run())({ instructions: '', text: 'T', onText: (d) => got.push(d) })).resolves.toEqual({ text: 'click 1 2\nwait\n' });
    expect(got.join('')).toBe('click 1 2\nwait\n');
  });

  it('never raises the thinking level', async () => {
    for (const [level, want] of [['off', 'off'], ['minimal', 'minimal'], ['low', 'low'], ['max', 'low']] as const) {
      payload.mockClear(); await makeAskModel(run({ thinkingLevel: () => level }))({ instructions: '', text: 'T', thinking: 'low' });
      expect(payload.mock.calls[0][0].thinkingLevel).toBe(want);
    }
  });

  it('sends nothing without quota, over the run limit, or with a picture the model cannot see', async () => {
    allowed = false; await expect(makeAskModel(run())({ instructions: '', text: 'T' })).rejects.toThrow('token_quota_exceeded');
    allowed = true; over = true; await expect(makeAskModel(run())({ instructions: '', text: 'T' })).rejects.toThrow('run_cost_limit');
    over = false; await expect(makeAskModel(run({ modelId: 'p/blind' }))({ instructions: '', text: 'T', images: [IMAGE] })).rejects.toThrow('model_has_no_vision');
    await expect(makeAskModel(run())({ instructions: '', text: 'T', images: ['https://example.com/a.png'] })).rejects.toThrow('data URLs');
    expect(stream).not.toHaveBeenCalled(); expect(consume).not.toHaveBeenCalled();
  });

  it('settles what was streamed when it is stopped, and passes nothing on afterwards', async () => {
    const samples = observeTiming();
    const stop = new AbortController(), got: string[] = [];
    stream.mockImplementation(async ({ onToken, signal }: { onToken: (d: string) => void; signal: AbortSignal }) => { onToken('click 1 2\n'); stop.abort(); onToken('click 3 4\n'); signal.throwIfAborted(); });
    await expect(makeAskModel(run(), stop.signal)({ instructions: '', text: 'T', onText: (d) => got.push(d) })).rejects.toThrow();
    expect(got).toEqual(['click 1 2\n']); expect(charged).toHaveLength(1); expect(log.mock.calls[0][7]).toBe('aborted');
    expect(samples).toHaveLength(1);
    expect(samples[0].cachedTokens).toBeUndefined();
    expect(samples[0].rateLimited).toBe(0);
    await expect(makeAskModel(run(), stop.signal)({ instructions: '', text: 'T' })).rejects.toThrow(); expect(stream).toHaveBeenCalledTimes(1);
  });

  it('settles by the usage the provider reported, and nothing for a request that was never accepted', async () => {
    stream.mockImplementation(async ({ onResponseStart }: { onResponseStart: () => void }) => { onResponseStart(); throw Object.assign(new Error('cut'), { partialUsage: { prompt_tokens: 40, completion_tokens: 2, cached_tokens: 9 } }); });
    await expect(makeAskModel(run())({ instructions: '', text: 'T' })).rejects.toThrow('cut'); expect(charged).toEqual([42]); expect(log.mock.calls[0][10]).toBe(9);
    stream.mockImplementation(async () => { throw new Error('masking_blocked: 1'); });
    await expect(makeAskModel(run())({ instructions: '', text: 'T' })).rejects.toThrow('masking_blocked'); expect(charged).toEqual([42]); expect(consume).toHaveBeenCalledTimes(1);
  });

  it('sends no picture when all pictures go to the image model, and files masked values under the session', async () => {
    await expect(makeAskModel(run({ visionMode: 'always' }))({ instructions: '', text: 'T', images: [IMAGE] })).rejects.toThrow('images_always_transcribed'); expect(stream).not.toHaveBeenCalled();
    await makeAskModel(run({ visionMode: 'always' }))({ instructions: '', text: 'T' }); expect(stream.mock.calls[0][0]).toMatchObject({ maskScope: run().sessionId });
  });

  it('limits the calls of one tool call', async () => {
    const ask = makeAskModel(run());
    for (let i = 0; i < TOOL_MODEL_LIMITS.calls; i++) await ask({ instructions: '', text: 'T' });
    await expect(ask({ instructions: '', text: 'T' })).rejects.toThrow('60 times'); expect(stream).toHaveBeenCalledTimes(TOOL_MODEL_LIMITS.calls);
  });

  it('reaches only a tool that declares hostModel', async () => {
    const seen: Record<string, { ask?: AskModel; raw: unknown }> = {};
    const tool = (name: string, hostModel?: boolean) => ({ name, definition: { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }, mode: 'both', capabilities: { sideEffect: 'read', ...(hostModel ? { hostModel } : {}) },
      execute: (_a: unknown, ctx: { askModel?: AskModel; toolModel?: unknown }) => { seen[name] = { ask: ctx.askModel, raw: ctx.toolModel }; return 'ok'; } });
    const provider = { id: 'ask-model-test', origin: 'plugin', tools: () => [tool('ask_yes', true), tool('ask_no')] } as never;
    registerToolProvider(provider);
    try {
      const ctx = { userId: 'u', sessionId: 's', appId: profile.appId, profile, execMode: 'host', cwd: '/tmp', approvalMode: 'full-auto', toolModel: run() } as never;
      for (const name of ['ask_yes', 'ask_no']) await executeTool({ id: name, type: 'function', function: { name, arguments: '{}' } } as never, ctx);
      expect(typeof seen.ask_yes.ask).toBe('function'); expect(seen.ask_yes.raw).toBeUndefined();
      expect(seen.ask_no).toEqual({ ask: undefined, raw: undefined });
      await expect(seen.ask_yes.ask!({ instructions: '', text: 'T' })).rejects.toThrow('has ended'); expect(stream).not.toHaveBeenCalled();
    } finally { unregisterToolProvider('ask-model-test'); }
  });
});

it.each([{ finishReason: 'refusal' }, { finishReason: 'content_filter' }, { finishReason: 'length' }, { streamEndedEarly: true }])('27 charges but rejects incomplete or refused replies %j', async status => {
  stream.mockImplementationOnce(async ({ onToken }) => {
    onToken('click');
    return { ...status, content: 'click', usage: { prompt_tokens: 4, completion_tokens: 3 } };
  });
  await expect(makeAskModel(run())({ instructions: '', text: 'T' })).rejects.toThrow();
  expect(charged).toEqual([7]);
  expect(log.mock.calls[0][6]).toBe(false);
});

it('28 reserves costs across concurrent tools and releases the estimate after settlement', async () => {
  const shared = run({ costExceeded: (reserved = 0) => reserved > 1500 });
  const request = { text: 'T', instructions: '' };
  const outcomes = await Promise.allSettled([makeAskModel(shared)(request), makeAskModel(shared)(request)]);
  expect(outcomes.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(stream).toHaveBeenCalledOnce();
  await expect(makeAskModel(shared)(request)).resolves.toBeDefined();
});

it('29 keeps prompt text out of the provider debug label', () => {
  const label = readFileSync('src/adapters/standalone/multiBrain.ts', 'utf8').split('llmDebug.set(payload,')[1].split('\n')[0];
  expect(label).not.toMatch(/system=|messages|\bsys\b/);
});
