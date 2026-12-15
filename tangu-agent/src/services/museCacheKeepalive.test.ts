import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedModel, Tool } from '../core/types.js';
import { buildOpenAiCompatPayload, DIRECT_MARK, tuneOpenAiDirectPayload } from '../llm/openaiCompat.js';
import { beginMuseCache, clearMuseCache, museCacheDue, refreshMuseCache, rememberMusePrefix } from './museCacheKeepalive.js';
import { loadSpecialAgentsConfig, normalizeConfig, saveSpecialAgentsConfig } from './specialAgentsConfig.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The real database + durable accounting boundary is exercised in museCacheCycle.test.
vi.mock('./superBudget.js',()=>({meterMuse:async()=>({id:'receipt',finish:vi.fn()})}));
const llm = {
  resolveModelAndKey: vi.fn(),
  buildProviderPayload: vi.fn(async (opts) => buildOpenAiCompatPayload(opts)),
  streamProviderCompletion: vi.fn(),
};
const appendEvent = vi.fn();
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ profile: { appId: 'tangu' }, brain: { llm }, state: { appendEvent }, billing: { calculateCost: () => 1 } }),
}));

const minute = 60_000;
const cfg = normalizeConfig({ muse: { enabled: true, cacheKeepalive: true, modelId: 'model' } }).muse;
const resolved: ResolvedModel = { model: { [DIRECT_MARK]: true, id: 'model', provider: 'test', name: 'test' }, apiKey: 'mock', baseUrl: 'https://example.invalid', apiModelId: 'api' };
const usage = { prompt_tokens: 1700, cached_tokens: 1664, completion_tokens: 1 };
const poll = vi.fn();
const due = () => museCacheDue(cfg, 'scope', poll);
const refresh = () => refreshMuseCache(cfg, 'scope', poll, () => true);

function capture() {
  const tools: Tool[] = [{ type: 'function', function: { name: 'read', description: 'stable', parameters: { type: 'object', properties: {} } } }];
  rememberMusePrefix('run', 'model', resolved, 'system', 'medium', tools);
  tools[0].function.description = 'changed';
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  llm.resolveModelAndKey.mockResolvedValue(resolved);
  llm.streamProviderCompletion.mockResolvedValue({ usage, toolCalls: [{ function: { name: 'ignored' } }] });
  beginMuseCache(cfg, 'run', 'session', 'scope', Date.now());
});
afterEach(() => { clearMuseCache(); vi.useRealTimers(); });

describe('Muse prompt cache', () => {
  it('requires explicit opt-in, defaults to 20 minutes and persists only settings', () => {
    expect(normalizeConfig({ muse: { cacheKeepalive: 'true' } }).muse).toMatchObject({ cacheKeepalive: false, cacheKeepaliveMinutes: 20 });
    expect(normalizeConfig({ muse: { cacheKeepaliveMinutes: 0 } }).muse.cacheKeepaliveMinutes).toBe(1);
    const home = mkdtempSync(join(tmpdir(), 'muse-cache-'));
    vi.stubEnv('TANGU_HOME', home);
    try {
      saveSpecialAgentsConfig({ muse: { cacheKeepalive: true, cacheKeepaliveMinutes: 7 } });
      saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 90 } });
      expect(loadSpecialAgentsConfig().muse).toMatchObject({ cacheKeepalive: true, cacheKeepaliveMinutes: 7, heartbeatMinutes: 90 });
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { force: true, recursive: true });
    }
  });

  it('postpones a refresh for natural work and coalesces same-group polls', async () => {
    capture();
    vi.advanceTimersByTime(19 * minute);
    rememberMusePrefix('run', 'model', resolved, 'system', 'medium');
    vi.advanceTimersByTime(minute);
    await Promise.all([refresh(), refresh()]);
    expect(llm.streamProviderCompletion).not.toHaveBeenCalled();
    vi.advanceTimersByTime(19 * minute);
    await Promise.all([refresh(), refresh()]);
    expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(1);
  });

  it.each(['route', 'tools', 'system'])('drops the old plan after %s changes', async (change) => {
    capture();
    rememberMusePrefix('run', 'model', change === 'route' ? { ...resolved, apiModelId: 'another' } : resolved,
      change === 'system' ? 'changed' : 'system', 'medium', change === 'tools' ? [] : undefined);
    vi.advanceTimersByTime(21 * minute);
    await refresh();
    expect(llm.streamProviderCompletion).not.toHaveBeenCalled();
  });

  it('reuses the fixed head and tools, never the volatile tail, and charges the source run exactly once per interval', async () => {
    capture();
    expect(due()).toBe(false);
    vi.advanceTimersByTime(20 * minute - 1);
    await refresh();
    expect(llm.resolveModelAndKey).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(poll).toHaveBeenCalledTimes(1);
    await Promise.all([refresh(), refresh()]);
    expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(1);
    const { payload, maskScope } = llm.streamProviderCompletion.mock.calls[0][0];
    expect(maskScope).toBe('session');
    expect(payload.messages).toEqual([{ role: 'system', content: 'system' }, { role: 'user', content: expect.stringContaining('Reply OK') }]);
    expect(payload.tools[0].function.description).toBe('stable');
    expect(payload.max_tokens).toBe(8);
    expect(llm.buildProviderPayload.mock.calls[0][0]).toMatchObject({ cacheKey: 'session', agentId: 'muse', thinkingLevel: 'medium' });
    expect(appendEvent).toHaveBeenCalledWith('run', 'usage', expect.objectContaining({ phase: 'muse-keepalive', cached: 1664, prompt: 1700, completion: 1 }));
    for (let i = 2; i <= 6; i++) { vi.advanceTimersByTime(20 * minute); await refresh(); }
    expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(5); // 120 分钟到点，交给正式心跳
    expect(appendEvent).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['deepseek-flash', 'https://api.deepseek.com/v1'],
    ['deepseek-v4-pro', 'https://api.deepseek.com/v1'],
    ['qwen3.8-flash', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ])('keeps the original request settings and prefix through the %s adapter', async (apiModelId, baseUrl) => {
    const target = { ...resolved, apiModelId, baseUrl };
    llm.resolveModelAndKey.mockResolvedValueOnce(target);
    const head = [{ role: 'system', content: 'system' }] as const;
    const messages = [...head, { role: 'user' as const, content: 'volatile' }];
    rememberMusePrefix('run', 'model', target, 'system', 'medium');
    vi.advanceTimersByTime(20 * minute);
    await refresh();
    const main = buildOpenAiCompatPayload({ model: target.model, apiModelId, messages, cacheKey: 'session', agentId: 'muse', thinkingLevel: 'medium' });
    const ping = llm.streamProviderCompletion.mock.calls[0][0].payload;
    tuneOpenAiDirectPayload(main, 'medium', { apiModelId, baseUrl });
    tuneOpenAiDirectPayload(ping, llm.buildProviderPayload.mock.calls[0][0].thinkingLevel, { apiModelId, baseUrl });
    expect(ping.max_tokens).toBe(8);
    expect(ping.messages.at(-1).content).not.toBe('volatile');
    expect({ ...ping, messages: ping.messages.slice(0, -1), max_tokens: undefined })
      .toEqual({ ...main, messages: main.messages.slice(0, -1) });
  });

  it('does not inherit a completed run quota grace key on a hosted provider', async () => {
    const hosted = { ...resolved, model: { ...resolved.model, [DIRECT_MARK]: false } };
    llm.resolveModelAndKey.mockResolvedValueOnce(hosted);
    rememberMusePrefix('run', 'model', hosted, 'system', 'medium');
    vi.advanceTimersByTime(20 * minute);
    await refresh();
    expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(1);
    expect(llm.buildProviderPayload.mock.calls[0][0].cacheKey).toBeUndefined();
  });

  it('preserves reported output while suspending refreshes without input usage', async () => {
    capture();
    vi.advanceTimersByTime(20 * minute);
    llm.streamProviderCompletion.mockResolvedValueOnce({ usage: { completion_tokens: 5 } });
    await refresh();
    expect(appendEvent).toHaveBeenCalledWith('run', 'usage', expect.objectContaining({ prompt: 0, completion: 5, cacheReported: false }));
    vi.advanceTimersByTime(20 * minute);
    expect(due()).toBe(false);
  });

  it('stops an unbounded stream and suspends refresh for the cycle if there is no usage', async () => {
    capture();
    vi.advanceTimersByTime(20 * minute);
    llm.streamProviderCompletion.mockImplementationOnce(async ({ onToken }) => {
      onToken('x'.repeat(65));
      return {};
    });
    await refresh();
    expect(llm.streamProviderCompletion.mock.calls[0][0].signal.aborted).toBe(true);
    vi.advanceTimersByTime(20 * minute);
    expect(due()).toBe(false);
    expect(appendEvent).not.toHaveBeenCalled();
  });

  it('reschedules a non-poll multiple and drops stale callbacks on disable', () => {
    capture();
    expect(due()).toBe(false);
    const changed = { ...cfg, cacheKeepaliveMinutes: 7 };
    expect(museCacheDue(changed, 'scope', poll)).toBe(false);
    vi.advanceTimersByTime(7 * minute);
    expect(poll).toHaveBeenCalledTimes(1);
    expect(museCacheDue(changed, 'scope', poll)).toBe(true);
    expect(museCacheDue({ ...cfg, cacheKeepalive: false }, 'scope', poll)).toBe(false);
    vi.advanceTimersByTime(20 * minute);
    expect(due()).toBe(false);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('never replays a previous cycle or crosses a vault, model or provider boundary', async () => {
    capture();
    beginMuseCache(cfg, 'next', 'other', 'scope', Date.now());
    capture(); // late response from the preceding cycle
    vi.advanceTimersByTime(20 * minute);
    await refresh();
    for (const [modelId, scope] of [['other', 'scope'], ['model', 'new-vault']]) {
      beginMuseCache(cfg, 'run', 'session', 'scope', Date.now());
      capture();
      vi.advanceTimersByTime(20 * minute);
      expect(museCacheDue({ ...cfg, modelId }, scope, poll)).toBe(false);
      await refresh();
    }
    expect(llm.resolveModelAndKey).not.toHaveBeenCalled();
    beginMuseCache(cfg, 'run', 'session', 'scope', Date.now());
    capture();
    vi.advanceTimersByTime(20 * minute);
    llm.resolveModelAndKey.mockResolvedValueOnce({ ...resolved, baseUrl: 'https://other.invalid' });
    await refresh();
    expect(llm.buildProviderPayload).not.toHaveBeenCalled();
  });

  it('counts partial usage without retrying or executing a second request when cancelled', async () => {
    capture();
    vi.advanceTimersByTime(20 * minute);
    llm.streamProviderCompletion.mockRejectedValueOnce({ partialUsage: usage });
    await refresh();
    await refresh();
    expect(appendEvent).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20 * minute);
    llm.buildProviderPayload.mockImplementationOnce(async () => { clearMuseCache(); return {}; });
    await refresh();
    expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(1);
    expect(due()).toBe(false);
  });
});

it('stops the current cycle after two costly refreshes', async () => {
  capture();
  llm.streamProviderCompletion.mockResolvedValue({ usage: { ...usage, cached_tokens: 0 } });
  for(let i=0;i<4;i++){
    vi.advanceTimersByTime(20*minute);
    await refresh();
  }
  expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(2);
});

it('counts partial usage toward the consecutive loss limit',async()=>{
  capture();
  llm.streamProviderCompletion.mockRejectedValue({partialUsage:{...usage,cached_tokens:10}});
  for(let i=0;i<3;i++){
    vi.advanceTimersByTime(20*minute);
    await refresh();
  }
  expect(llm.streamProviderCompletion).toHaveBeenCalledTimes(2);
});
