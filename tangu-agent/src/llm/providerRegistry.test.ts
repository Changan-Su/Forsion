import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHostChannel } from '../core/hostChannel.js';
import { configFile, providersFile } from '../core/tanguHome.js';
import { bindProviderReload, configureTangu, deps, withProviderSnapshot } from '../seams/runtime.js';
import { startRun, waitForRunSettlement } from '../services/agentLoop.js';
import { buildBrain } from '../standalone/assemble.js';
import type { StandaloneConfig } from '../standalone/config.js';
import { createProviderRegistry } from './providerRegistry.js';

// /agent/models 把直连模型暴露为 `<providerId>/<模型>`(修「与云端托管模型同名被去重吞掉」),
// 该约定依赖这里的两种解析形式 —— 契约钉死:形式 1 前缀命中(含模型名自带斜杠)、形式 2 裸名精确命中。
describe('providerRegistry.resolve(直连模型路由表)', () => {
  const reg = createProviderRegistry([
    { providerId: 'openai', baseUrl: 'https://api.openai.com/v1/', apiKey: 'k', modelIds: ['gpt-5.6-luna'] },
    { providerId: 'Other', baseUrl: 'https://api.siliconflow.cn/v1', modelIds: ['zai-org/GLM-5.2'] },
  ]);

  it('形式 1:<providerId>/<模型> 前缀命中,apiModelId 剥掉前缀', () => {
    const r = reg.resolve('openai/gpt-5.6-luna');
    expect(r?.apiModelId).toBe('gpt-5.6-luna');
    expect(r?.baseUrl).toBe('https://api.openai.com/v1'); // 尾斜杠已归一
  });

  it('形式 1:模型名自带斜杠也只剥第一段(Other/zai-org/GLM-5.2)', () => {
    const r = reg.resolve('Other/zai-org/GLM-5.2');
    expect(r?.apiModelId).toBe('zai-org/GLM-5.2');
  });

  it('形式 2:裸名精确命中 modelIds(旧会话存的裸 id 兼容)', () => {
    expect(reg.resolve('gpt-5.6-luna')?.apiModelId).toBe('gpt-5.6-luna');
    expect(reg.resolve('zai-org/GLM-5.2')?.apiModelId).toBe('zai-org/GLM-5.2'); // 带斜杠裸名:前缀查不到 provider 后回落精确命中
  });

  it('未命中 → null;has 与 resolve 一致(agentLoop 降级闸用 has)', () => {
    expect(reg.resolve('gpt-5.5')).toBeNull();
    expect(reg.has('openai/gpt-5.6-luna')).toBe(true);
    expect(reg.has('gpt-5.5')).toBe(false);
  });
});

describe('desktop provider reload', () => {
  let home: string;
  const original = { providerId: 'local', baseUrl: 'https://one.invalid', apiKey: 'first', modelIds: ['alpha'] };
  const next = { ...original, baseUrl: 'https://two.invalid', apiKey: 'second', modelIds: ['beta'] };
  const cfg: StandaloneConfig = {
    cloudUrl: '', token: '', databaseUrl: '', dataDir: 'memory', defaultModelId: '', port: 0, host: '127.0.0.1',
    userId: 'local', sandbox: 'none', providers: [], showHelp: false, showVersion: false, printConfig: false,
  };
  const save = (providers: unknown[]) => writeFileSync(configFile(), JSON.stringify({ providers }));
  const catalog = () => deps().brain.models.listDirectProviders?.() ?? [];
  const route = async () => {
    const { baseUrl, apiKey } = await deps().brain.llm.resolveModelAndKey('local/chat');
    const has = deps().brain.models.hasDirectModel!;
    return { baseUrl, first: apiKey === original.apiKey, second: apiKey === next.apiKey, alpha: has('alpha'), beta: has('beta') };
  };
  function boot(overrides: Partial<StandaloneConfig> = {}, claimRunStart?: (id: string) => Promise<boolean>) {
    const { brain, readProviderBrain } = buildBrain({ ...cfg, ...overrides }, { managedByDesktop: true });
    configureTangu({ brain, profile: { capabilities: {} }, profileStore: {}, state: { claimRunStart } } as any);
    return bindProviderReload(readProviderBrain!);
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'provider-reload-'));
    vi.stubEnv('TANGU_HOME', home);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request'); }));
    save([original]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('pins the table before run admission, including for a run started in another request', async () => {
    const seen = new Map<string, Awaited<ReturnType<typeof route>>>();
    const reload = boot({}, async id => {
      seen.set(id, await route());
      return false; // Stop at admission without starting a model turn.
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = await route();
    await withProviderSnapshot(async () => {
      startRun('first');
      save([next]);
      expect(reload()).toBe(true);
      startRun('second');
      await Promise.all(['first', 'second'].map(id => waitForRunSettlement(id)));
      expect(await route()).toEqual(before);
      expect(seen.get('first')).toEqual(before);
    });
    const after = await route();
    expect(after).toEqual({ baseUrl: next.baseUrl, first: false, second: true, alpha: false, beta: true });
    expect(seen.get('second')).toEqual(after);
    expect(catalog()[0]).not.toHaveProperty('apiKey');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('finishes a stream and its follow-up on the old endpoint while a new request uses the saved credentials', async () => {
    const reload = boot();
    const calls: { url: string; matched: boolean; body: unknown }[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const expected = calls.length < 2 ? original : next;
      calls.push({ url: String(url), matched: new Headers(init?.headers).get('authorization') === `Bearer ${expected.apiKey}`, body: init?.body });
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    });
    const send = async (onToken?: () => void) => {
      const { model, apiModelId, baseUrl, apiKey } = await deps().brain.llm.resolveModelAndKey('local/chat');
      const payload = await deps().brain.llm.buildProviderPayload({ model, apiModelId, messages: [{ role: 'user', content: 'Hello' }], thinkingLevel: 'off' });
      const result = await deps().brain.llm.streamProviderCompletion({ baseUrl, apiKey, payload, onToken });
      expect(result.content).toBe('ok');
    };
    await withProviderSnapshot(async () => {
      await send(() => { save([next]); reload(); });
      await send();
    });
    await withProviderSnapshot(() => send());
    expect(calls.map(c => c.url)).toEqual([original, original, next].map(p => p.baseUrl + '/chat/completions'));
    expect(calls.every(c => c.matched)).toBe(true);
    expect(new Set(calls.map(c => c.body)).size).toBe(1);
  });

  it('adds the first provider and removes the last without replacing local services', async () => {
    save([]);
    const reload = boot();
    const { memory, assets } = deps().brain;
    expect(catalog()).toEqual([]);
    save([original]);
    expect(reload()).toBe(true);
    expect((await route()).first).toBe(true);
    save([]);
    expect(reload()).toBe(true);
    expect(catalog()).toEqual([]);
    expect(deps().brain.models.hasDirectModel?.('local/chat')).toBe(false);
    expect(deps().brain.memory).toBe(memory);
    expect(deps().brain.assets).toBe(assets);
    expect(buildBrain(cfg).readProviderBrain).toBeUndefined();
  });

  it('preserves inline, file, saved and subscription precedence and rejects an unreadable explicit file', () => {
    const file = join(home, 'extra.json');
    const inline = { ...original, providerId: 'inline' };
    const extra = { ...original, providerId: 'extra' };
    const subscription = { ...original, oauth: true };
    writeFileSync(file, JSON.stringify([inline, extra]));
    const reload = boot({ providers: [inline], providersFile: file, oauthProviders: [subscription] });
    writeFileSync(file, JSON.stringify({ providers: [{ ...next, providerId: 'inline' }, { ...next, providerId: 'extra' }] }));
    save([extra, next]);
    expect(reload()).toBe(true);
    expect(catalog().map(p => [p.providerId, p.baseUrl])).toEqual([
      ['inline', original.baseUrl], ['extra', next.baseUrl], ['local', next.baseUrl],
    ]);
    save([]);
    expect(reload()).toBe(true);
    expect(catalog().at(-1)?.baseUrl).toBe(original.baseUrl);
    const current = deps().brain;
    writeFileSync(file, '{');
    expect(reload).toThrow();
    expect(deps().brain).toBe(current);
  });

  it.each(['', '{', '{}', '{"providers":null}', '{"providers":[null]}',
    JSON.stringify({ providers: [next, { ...original, modelIds: 'broken' }] })])('rejects invalid input without publishing or writing it back (%#)', raw => {
    const reload = boot();
    const current = deps().brain;
    writeFileSync(providersFile(), JSON.stringify([next]));
    writeFileSync(configFile(), raw);
    expect(reload).toThrow();
    expect(deps().brain).toBe(current);
    expect(readFileSync(configFile(), 'utf8')).toBe(raw);
  });

  it('only accepts framed host requests and never echoes a malformed configuration or its parse error', () => {
    const reload = vi.fn(boot());
    const input = new EventEmitter();
    const stream = input as NodeJS.ReadableStream;
    const id = 'a'.repeat(32);
    const line = JSON.stringify({ reloadProviders: id }) + '\n';
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    startHostChannel(stream, {}, undefined, reload);
    input.emit('data', line);
    startHostChannel(stream, { FORSION_HOST_STDIN: '1' }, undefined, reload);
    input.emit('data', '{"reloadProviders":true}\n' + line.slice(0, 12));
    expect(reload).not.toHaveBeenCalled();
    writeFileSync(configFile(), '{"providers":[{"apiKey":private}]}');
    input.emit('data', line.slice(12));
    expect(catalog()[0].baseUrl).toBe(original.baseUrl);
    save([next]);
    input.emit('data', line);
    expect(catalog()[0].baseUrl).toBe(next.baseUrl);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(out.mock.calls).toEqual([[`\nTANGU_PROVIDERS ${id} failed\n`], [`\nTANGU_PROVIDERS ${id} ok\n`]]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
