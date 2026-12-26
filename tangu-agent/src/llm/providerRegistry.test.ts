import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as agents from '../agents/agentRegistry.js';
import { handleHostMessage, startHostChannel } from '../core/hostChannel.js';
import { configFile, providerAuthFile, providersFile } from '../core/tanguHome.js';
import { bindProviderReload, configureTangu, deps, withProviderSnapshot } from '../seams/runtime.js';
import { startRun, waitForRunSettlement } from '../services/agentLoop.js';
import { state, updatePreferences } from '../services/superAgent.js';
import { projectScope } from '../services/superProject.js';
import { runSuper } from '../services/superRuntime.js';
import { buildBrain } from '../standalone/assemble.js';
import type { StandaloneConfig } from '../standalone/config.js';
import { __channelState, __resetChannels, channelKeyOf, pauseChannel } from './channelGate.js';
import { createProviderRegistry } from './providerRegistry.js';
import { OAUTH_PROVIDERS } from './providerOAuth.js';

// Execute the standalone route registration in memory, without opening a port or starting background jobs.
function providerHttp(readProviderBrain: () => ReturnType<typeof deps>['brain']) {
  const main = readFileSync(new URL('../standalone/main.ts', import.meta.url), 'utf8');
  const section = (start: string, end: string) => {
    const a = main.indexOf(start);
    const b = main.indexOf(end, a);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    return main.slice(a, b);
  };
  const mount = new Function('express', 'readProviderBrain', 'bindProviderReload', 'withProviderSnapshot', `
    const hostShutdown = true, sandboxMode = 'none', phoneMode = () => false, engineVersion = () => 'test';
    const remoteLockGuard = (_req, _res, next) => next();
    let reloadProviders;
    ${section('if (readProviderBrain)', "enterPhase('plugins')")}
    ${section('let stopping = false;', "app.post('/agent/amadeus/")}
    return { app, reloadProviders };
  `);
  const { app, reloadProviders } = mount(express, readProviderBrain, bindProviderReload, withProviderSnapshot) as {
    app: express.Express; reloadProviders: () => boolean;
  };
  const request = (path: string) => new Promise<unknown>((resolve, reject) => {
    const req = new IncomingMessage(new Socket()) as express.Request;
    req.method = 'GET';
    req.url = path;
    const res = new ServerResponse(req) as express.Response;
    res.json = body => { resolve(body); return res; };
    app(req, res, (err?: unknown) => reject(err ?? new Error('Missing route')));
  });
  return { app, request, reloadProviders };
}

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
  const connection = { providerId: 'team/local', baseUrl: 'http://localhost:11434/v1' };
  const cfg: StandaloneConfig = {
    cloudUrl: '', token: '', databaseUrl: '', dataDir: 'memory', defaultModelId: '', port: 0, host: '127.0.0.1',
    userId: 'local', sandbox: 'none', providers: [], showHelp: false, showVersion: false, printConfig: false,
  };
  const save = (providers: unknown[]) => writeFileSync(configFile(), JSON.stringify({ providers }));
  const login = () => writeFileSync(providerAuthFile(), JSON.stringify({
    codex: { access_token: 'subscription', account_id: 'account', baseUrl: next.baseUrl, modelIds: ['chat'] },
  }));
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
  function managedHttp(requireSavedProviders = false) {
    const { brain, readProviderBrain } = buildBrain(cfg, { managedByDesktop: true, requireSavedProviders });
    configureTangu({ brain, profile: { capabilities: {} }, profileStore: {}, state: {} } as any);
    return providerHttp(readProviderBrain!);
  }
  function hostReply(reload: () => boolean) {
    const id = 'b'.repeat(32);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      handleHostMessage(JSON.stringify({ reloadProviders: id }), undefined, reload);
      expect(out).toHaveBeenCalledOnce();
      const line = out.mock.calls[0][0];
      if (line === `\nTANGU_PROVIDERS ${id} ok\n`) return true;
      expect(line === `\nTANGU_PROVIDERS ${id} failed\n`).toBe(true);
      return false;
    } finally { out.mockRestore(); }
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'provider-reload-'));
    vi.stubEnv('TANGU_HOME', home);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request'); }));
    save([original]);
  });
  afterEach(() => {
    __resetChannels();
    vi.useRealTimers();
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

  it.each(['reload', 'fallback'])('keeps existing routes ready after saving a connection named team/local (%s)', async mode => {
    const running = managedHttp();
    const before = await route();
    expect(before.first).toBe(true);
    save([original, connection]);
    const applied = hostReply(mode === 'fallback' ? () => false : running.reloadProviders);
    expect(applied).toBe(mode === 'reload');
    const current = applied ? running : managedHttp(true);
    expect(await current.request('/health')).toMatchObject({ ok: true, hostProviderReload: true });
    expect(catalog().map(p => p.providerId)).toEqual([original.providerId, connection.providerId]);
    expect(await route()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])('finishes a stream and its follow-up on the old endpoint while a new request uses the saved credentials (extra connection: %s)', async extra => {
    const { app, request, reloadProviders } = managedHttp();
    const health = await request('/health');
    expect(health).toMatchObject({ ok: true, hostProviderReload: true });
    const calls: { url: string; matched: boolean; body: unknown }[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const expected = calls.length < 2 ? original : next;
      calls.push({ url: String(url), matched: new Headers(init?.headers).get('authorization') === `Bearer ${expected.apiKey}`, body: init?.body });
      return new Response('data: {"choices":[{"delta":{"content":"o"}}]}\n\ndata: {"choices":[{"delta":{"content":"k"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    });
    const send = async (onToken?: (token: string) => void) => {
      const { model, apiModelId, baseUrl, apiKey } = await deps().brain.llm.resolveModelAndKey('local/chat');
      const payload = await deps().brain.llm.buildProviderPayload({ model, apiModelId, messages: [{ role: 'user', content: 'Hello' }], thinkingLevel: 'off' });
      const result = await deps().brain.llm.streamProviderCompletion({ baseUrl, apiKey, payload, onToken });
      expect(result.content).toBe('ok');
    };
    app.get('/stream', async (_req, res, fail) => {
      try {
        if (!calls.length) await send(token => {
          if (token !== 'o') return;
          save(extra ? [next, connection] : [next]);
          expect(hostReply(reloadProviders)).toBe(true);
        });
        await send();
        res.json({ ok: true });
      } catch (e) { fail(e); }
    });
    await request('/stream');
    expect(await request('/health')).toEqual(health);
    await request('/stream');
    expect(calls.map(c => c.url)).toEqual([original, original, next].map(p => p.baseUrl + '/chat/completions'));
    expect(calls.every(c => c.matched)).toBe(true);
    expect(new Set(calls.map(c => c.body)).size).toBe(1);
  });

  it.each(['deletion', 'another route for the same model', 'address', 'protocol', 'key', 'account', 'unresolved route', 'reload during lookup', 'other provider'])(
    'checks the active route before sending a queued Super Agent note after %s', async change => {
      vi.useFakeTimers();
      vi.stubEnv('FORSION_AMADEUS_CONFIG', '');
      vi.stubEnv('FORSION_AMADEUS_VAULT', home);
      vi.stubEnv('FORSION_REMOTE_LOCK_FILE', '');
      const agent = agents.buildAgentDef('reader', null, { name: 'Reader', systemPrompt: 'Read notes.' });
      vi.spyOn(agents, 'listAgents').mockResolvedValue([agent]);
      vi.spyOn(agents, 'getAgent').mockResolvedValue(agent);
      vi.spyOn(agents, 'isShippedAgent').mockResolvedValue(false);
      // An account keeps its queue across key changes. A second provider can claim the same bare model ID.
      const first = { ...original, accountId: 'group' };
      const other = { ...next, providerId: 'other', modelIds: change === 'another route for the same model' ? ['alpha'] : ['beta'] };
      save([first, other]);
      const reload = boot();
      const note = 'Sample project excerpt';
      const project = 'Work.md';
      writeFileSync(join(home, project), note);
      vi.setSystemTime(Date.now() + 60_000);
      state(s => {
        updatePreferences(s, agent.slug, { enabled: true, autonomy: 'work', model: 'alpha', project });
        s.minds[agent.slug].scope = projectScope(home, project).scope;
      });
      const { llm } = deps().brain;
      const build = vi.spyOn(llm, 'buildProviderPayload');
      const { model, baseUrl, apiKey } = await llm.resolveModelAndKey('alpha');
      const channel = channelKeyOf(model, baseUrl, apiKey, 'alpha');
      const deliveries: { url: string; hasNote: boolean; authorized: boolean }[] = [];
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        deliveries.push({ url: String(url), hasNote: String(init?.body).includes(note),
          authorized: new Headers(init?.headers).get('authorization') === `Bearer ${first.apiKey}` });
        return new Response('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } });
      });
      pauseChannel(channel, 1000);
      const pending = withProviderSnapshot(() => runSuper('local', async () => ({ billable: 0, gross: 0 }), async () => true));
      await vi.advanceTimersByTimeAsync(0);
      expect(__channelState(channel)?.waiting).toBe(1);
      expect(build.mock.calls[0][0].messages.some(m => String(m.content).includes(note))).toBe(true);
      expect(state().charges).toMatchObject([{ phase: 'review', pending: true }]);
      expect(deliveries).toHaveLength(0);

      if (change === 'deletion' || change === 'another route for the same model') save([other]);
      if (change === 'address') save([{ ...first, baseUrl: next.baseUrl }, other]);
      if (change === 'protocol') save([{ ...first, protocol: 'anthropic-messages' }, other]);
      if (change === 'key') save([{ ...first, apiKey: next.apiKey }, other]);
      if (change === 'account') save([{ ...first, accountId: 'another' }, other]);
      if (change === 'other provider') save([first, { ...other, baseUrl: 'https://three.invalid' }]);
      expect(hostReply(reload)).toBe(true);
      const current = deps().brain.llm;
      if (change === 'unresolved route') vi.spyOn(current, 'resolveModelAndKey').mockRejectedValueOnce(new Error('Unavailable'));
      if (change === 'reload during lookup') {
        const resolve = current.resolveModelAndKey;
        vi.spyOn(current, 'resolveModelAndKey').mockImplementationOnce(async id => {
          const found = await resolve(id);
          save([other]);
          expect(hostReply(reload)).toBe(true);
          return found;
        });
      }
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      expect(__channelState(channel)).toBeNull();
      if (change === 'reload during lookup') expect(catalog().map(p => p.providerId)).toEqual([other.providerId]);
      if (change === 'other provider') {
        expect(deliveries).toEqual([{ url: first.baseUrl + '/chat/completions', hasNote: true, authorized: true }]);
        expect(state().charges).toMatchObject([{ pending: false, tokens: 7 }]);
      } else {
        expect(deliveries).toEqual([]);
        expect(state().charges).toEqual([]);
      }
    },
  );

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
    login();
    writeFileSync(file, JSON.stringify([inline, extra]));
    const reload = boot({ providers: [inline], providersFile: file });
    writeFileSync(file, JSON.stringify({ providers: [{ ...next, providerId: 'inline' }, { ...next, providerId: 'extra' }] }));
    save([extra, { ...next, providerId: 'codex' }]);
    expect(reload()).toBe(true);
    expect(catalog().map(p => [p.providerId, p.baseUrl])).toEqual([
      ['inline', original.baseUrl], ['extra', next.baseUrl], ['codex', next.baseUrl],
    ]);
    save([]);
    expect(reload()).toBe(true);
    expect(catalog().at(-1)?.baseUrl).toBe(OAUTH_PROVIDERS.codex.baseUrl);
    const current = deps().brain;
    writeFileSync(file, '{');
    expect(reload).toThrow();
    expect(deps().brain).toBe(current);
  });

  it('picks up a new subscription from disk without network or writes and keeps the table on a broken read', async () => {
    const reload = boot();
    login();
    const raw = readFileSync(providerAuthFile(), 'utf8');
    save([next]);
    expect(reload()).toBe(true);
    const p = OAUTH_PROVIDERS.codex;
    expect(catalog().find(row => row.providerId === p.id)).toMatchObject({ baseUrl: p.baseUrl, protocol: p.protocol, modelIds: ['chat'] });
    const route = await deps().brain.llm.resolveModelAndKey('codex/chat');
    expect(route.apiKey === 'subscription' && route.baseUrl === p.baseUrl).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync(providerAuthFile(), 'utf8') === raw).toBe(true);
    const current = deps().brain;
    for (const broken of ['{', '[]', '{"codex":{}}']) {
      writeFileSync(providerAuthFile(), broken);
      expect(reload).toThrow();
      expect(deps().brain).toBe(current);
      expect(readFileSync(providerAuthFile(), 'utf8')).toBe(broken);
    }
    writeFileSync(providerAuthFile(), '{}');
    expect(reload()).toBe(true);
    expect(catalog().map(row => row.providerId)).toEqual(['local']);
  });

  it.each(['saved', 'file', 'inline'])('never grants %s configuration access to subscription credentials on boot or reload', async source => {
    login();
    const custom = { ...original, providerId: 'codex', oauth: true, protocol: 'openai-responses' as const };
    const file = join(home, 'extra.json');
    writeFileSync(file, JSON.stringify([custom]));
    save(source === 'saved' ? [custom] : []);
    const reload = boot(source === 'inline' ? { providers: [custom] } : source === 'file' ? { providersFile: file } : {});
    const usesOwnKey = async () => {
      const resolved = await deps().brain.llm.resolveModelAndKey('codex/chat');
      return resolved.baseUrl === custom.baseUrl && resolved.apiKey === custom.apiKey;
    };
    const initial = await usesOwnKey();
    expect(reload()).toBe(true);
    expect([initial, await usesOwnKey()]).toEqual([true, true]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [null], [{ ...original, baseUrl: '/' }], [{ ...original, baseUrl: 'file:///notes' }],
    [{ ...original, providerId: 1 }], [{ ...original, providerId: ' ' }], [{ ...original, apiKey: {} }],
    [{ ...original, protocol: 'unknown' }], [{ ...original, accountId: [] }],
    [{ ...original, fastTiers: { chat: 1 } }], [{ ...original, modelIds: [''] }],
  ])('rejects broken routes before publishing or reporting a managed restart ready (%#)', item => {
    const reload = boot();
    const current = deps().brain;
    save([next, item]);
    expect(reload).toThrow();
    expect(deps().brain).toBe(current);
    expect(() => buildBrain(cfg, { managedByDesktop: true, requireSavedProviders: true })).toThrow();
  });

  it('distinguishes an explicit deletion from an unreadable list during restart', () => {
    const restart = () => buildBrain(cfg, { managedByDesktop: true, requireSavedProviders: true });
    for (const raw of ['{"providers":{}}', '{}', '{']) {
      writeFileSync(configFile(), raw);
      expect(restart).toThrow();
    }
    save([]);
    expect(restart().providers).toEqual([]);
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
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    startHostChannel(stream, {}, undefined, reload);
    input.emit('data', line);
    startHostChannel(stream, { FORSION_HOST_STDIN: '1' }, undefined, reload);
    input.emit('data', '{"reloadProviders":true}\n' + line.slice(0, 12));
    expect(reload).not.toHaveBeenCalled();
    writeFileSync(configFile(), '{"providers":[{"apiKey":"fixture-reload-marker",}]}');
    input.emit('data', line.slice(12));
    expect(catalog()[0].baseUrl).toBe(original.baseUrl);
    save([next]);
    input.emit('data', line);
    expect(catalog()[0].baseUrl).toBe(next.baseUrl);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(err).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(out.mock.calls).toEqual([[`\nTANGU_PROVIDERS ${id} failed\n`], [`\nTANGU_PROVIDERS ${id} ok\n`]]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
