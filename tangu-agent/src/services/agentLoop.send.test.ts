import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createMultiBrain } from '../adapters/standalone/multiBrain.js';
import { createNoopBilling } from '../adapters/standalone/noopBilling.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { query } from '../core/db.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { createProviderRegistry } from '../llm/providerRegistry.js';
import * as oauth from '../llm/providerOAuth.js';
import * as quota from '../llm/quotaRelay.js';
import { createTanguProfile } from '../profiles/index.js';
import { createProfileStore } from '../profiles/profileStore.js';
import { configureTangu } from '../seams/runtime.js';
import { enqueueRun, waitForRunSettlement } from './agentLoop.js';
import { createRun, getRun } from './runStore.js';
import * as settings from './specialAgentsConfig.js';

const visible = '/api/brain/custom-tools';
const forced = visible + '/forced';
const resolve = '/api/brain/llm/resolve';
const user = '/api/brain/users/me';
const managed = '/api/brain/llm/build-and-stream';
const direct = '/chat/completions';
const row = (id: string, name: string) => ({
  id, name, description: 'Read a note.', parameters: { type: 'object', properties: {} },
  executor: 'javascript', code: 'return 1;',
});
const stream = (...frames: unknown[]) => new Response(frames.map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
  { headers: { 'content-type': 'text/event-stream' } });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'send-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.spyOn(oauth, 'freshOAuthCred').mockResolvedValue(undefined);
  // Identical requests in two fresh sessions must not recall one another.
  vi.spyOn(settings, 'memoryUse').mockReturnValue({ remember: false, pastSessions: false, dailyTidy: false });
});

afterEach(() => {
  quota.__resetQuotaRelay();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function setup(localBilling = true) {
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: 'local' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const log = vi.spyOn(host, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(host, 'warn').mockImplementation(() => {});
  const paths: string[] = [], bodies: string[] = [], order: string[] = [];
  const account = { current: 'one' };
  const replies: Record<string, () => Response | Promise<Response>> = {
    [visible]: () => Response.json([row('skip', 'not_selected'), row('note', 'note_read')]),
    [forced]: () => Response.json([row('required', 'note_count')]),
    [user]: () => Response.json({ id: 'cloud', username: 'account' }),
    [resolve]: () => Response.json({ model: { id: 'managed', provider: 'test', name: 'Test' }, apiModelId: 'm' }),
    [managed]: () => stream({ t: 'reasoning', d: 'thinking' }, { t: 'token', d: 'o' }, { t: 'token', d: 'k' }, { t: 'done' }),
    [direct]: () => stream({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
  };
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    const path = new URL(url).pathname;
    paths.push(path);
    order.push(path);
    if (path === managed || path === direct) bodies.push(String(opts.body));
    if (!replies[path]) throw new Error('Unexpected request');
    const response = await replies[path]();
    order.push('returned');
    return response;
  });
  const http = createHttpBrain({ cloudUrl: 'https://cloud.invalid', token: () => account.current });
  const registry = createProviderRegistry(['key', 'subscription'].map(providerId => ({
    providerId, baseUrl: 'https://provider.invalid', apiKey: 'test', oauth: providerId === 'subscription',
  })));
  const { llm, models, assets, users, cloud } = createMultiBrain(http, registry);
  const resolveModel = vi.spyOn(llm, 'resolveModelAndKey');
  const complete = vi.spyOn(llm, 'streamProviderCompletion');
  const profile = createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['calculator'] });
  profile.features.webSearch = false;
  const profileStore = createProfileStore({ baseline: profile, seedAppIds: ['work'], fileOverrides: {} });
  const billing = createNoopBilling();
  const preflight = vi.spyOn(billing, 'canConsumeTokenPoints');
  configureTangu({
    host, profile, profileStore, billing: localBilling ? billing : { ...billing, localUserForDirectModels: undefined },
    brain: { llm, models, assets, users, cloud, memory: { getMemory: async () => ({ content: '' }) } } as any,
  });
  await runMigration();
  let sequence = 0;
  async function run(modelId = 'key/m', config = {}, userId = 'local', appId = 'tangu', id = 'send-' + ++sequence) {
    const sessionId = id + '-session';
    await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, ?, 'Notes', ?, 'user')",
      [sessionId, userId, appId, modelId]);
    await createRun({
      id, sessionId, userId, appId, modelId, assistantMessageId: id + '-reply',
      input: { message: 'Go', userMessageId: id + '-message', attachments: [], timeZone: 'UTC',
        agentConfig: { execMode: 'sandbox', enabledToolIds: ['note'], enabledSkillIds: [], skillsConfigured: true,
          visionMode: 'off', systemPrompt: 'Answer briefly.', ...config } },
    });
    enqueueRun(sessionId, id);
    expect(await waitForRunSettlement(id, 8000)).toBe(true);
    return (await getRun(id))!.status;
  }
  const names = () => (JSON.parse(bodies.at(-1)!).tools || []).map((t: any) => t.function.name);
  const stages = () => log.mock.calls.map(([line]) => line).filter(line => line.startsWith('[agent-send]'));
  return { run, paths, bodies, order, account, replies, names, stages, log, warn, resolveModel, complete, preflight, profileStore };
}

it('sends key and subscription requests without profile or tool calls when external tools are off', async () => {
  const h = await setup();
  for (const model of ['key/m', 'subscription/m']) expect(await h.run(model, { preset: 'chat' })).toBe('done');
  expect(h.paths).toEqual([direct, direct]);
  expect(oauth.freshOAuthCred).toHaveBeenCalledTimes(1);
  expect(h.preflight).toHaveBeenCalledWith('local', 0);
  expect(await h.run('key/m', { planMode: true })).toBe('done');
  await h.profileStore.upsert('tangu', { features: { customTools: false } });
  expect(await h.run()).toBe('done');
  expect(h.paths.filter(path => path.startsWith('/api/'))).toHaveLength(0);
});

it('keeps the profile lookup for billing that requires a cloud user', async () => {
  const h = await setup(false);
  expect(await h.run()).toBe('done');
  expect(h.paths.filter(p => p === user)).toHaveLength(1);
  expect(h.preflight).toHaveBeenCalledWith('cloud', 0);
});

it('starts both tool reads and managed resolution before any response, and resolves every run', async () => {
  const h = await setup();
  expect(await h.run('managed')).toBe('done');
  expect(h.order.slice(0, 3).sort()).toEqual([resolve, visible, forced].sort());
  h.replies[user] = () => new Response(null, { status: 404 });
  expect(await h.run('managed')).toBe('failed');
  expect(h.paths.filter(p => p === resolve)).toHaveLength(2);
  expect(h.paths.filter(p => p === user)).toHaveLength(2);
  expect(h.paths.filter(p => p === managed)).toHaveLength(1);
});

it('never reuses a managed resolution after the model is disabled', async () => {
  const h = await setup();
  expect(await h.run('managed')).toBe('done');
  h.replies[resolve] = () => new Response('Model disabled', { status: 403 });
  expect(await h.run('managed')).toBe('failed');
  expect(h.paths.filter(p => p === resolve)).toHaveLength(2);
  expect(h.paths.filter(p => p === managed)).toHaveLength(1);
  expect(h.paths.filter(p => p === user)).toHaveLength(1);
});

it('checks the cloud user when a direct provider runs out of quota and hands off to a managed model', async () => {
  vi.spyOn(quota, 'relaySettings').mockReturnValue({ fallback: 'managed', ask: false });
  const h = await setup();
  h.replies[direct] = () => new Response('quota', { status: 402 });
  expect(await h.run()).toBe('done');
  expect(h.paths.filter(p => ![visible, forced].includes(p))).toEqual([direct, resolve, user, managed]);
});

it('logs each send stage once, counting text only after reasoning', async () => {
  const h = await setup();
  const seen: number[] = [];
  h.complete.mockImplementationOnce(async opts => {
    opts.onReasoning?.('thinking');
    opts.onToken?.('');
    seen.push(h.stages().length);
    opts.onToken?.('o');
    seen.push(h.stages().length);
    opts.onToken?.('k');
    return { content: 'ok', reasoning: 'thinking', toolCalls: [], usage: { prompt_tokens: 5, completion_tokens: 1 } };
  });
  expect(await h.run('managed')).toBe('done');
  expect(seen).toEqual([3, 4]);
  expect(h.stages().map(line => line.match(/stage=(\w+) elapsedMs=\d+ segmentMs=\d+$/)?.[1]))
    .toEqual(['running', 'tools_ready', 'request', 'first_text']);
});

it('marks text returned without deltas and never lets logging interrupt a response', async () => {
  const h = await setup();
  h.complete.mockResolvedValueOnce({ content: 'ok', reasoning: '', toolCalls: [], usage: { prompt_tokens: 5, completion_tokens: 1 } });
  expect(await h.run()).toBe('done');
  expect(h.stages().at(-1)).toContain('stage=first_text');
  h.log.mockImplementation(line => { if (line.startsWith('[agent-send]')) throw new Error('Unavailable'); });
  expect(await h.run()).toBe('done');
});

it.each(['key/m', 'managed'])('keeps prompt, tool order and the complete %s request byte-identical on a cache hit', async model => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-04-10T12:00:00Z'));
  // Managed requests carry the run and session IDs. Use the same IDs and history in separate in-memory stores.
  const control = await setup();
  expect(await control.run(model)).toBe('done');
  const h = await setup();
  expect(await h.run(model, {}, 'local', 'tangu', 'seed')).toBe('done');
  expect(h.names()).toContain('note_read');
  expect(h.names().slice(-2)).toEqual(['note_read', 'note_count']);
  expect(h.names()).not.toContain('not_selected');
  h.replies[visible] = () => Response.json([row('note', 'note_updated')]);
  expect(await h.run(model)).toBe('done');
  const cold = JSON.parse(control.bodies[0]);
  const warm = JSON.parse(h.bodies[1]);
  expect(cold.messages[0].content).toContain('Answer briefly.');
  expect(warm.messages[0].content).toBe(cold.messages[0].content);
  expect(JSON.stringify(warm.tools)).toBe(JSON.stringify(cold.tools));
  expect(h.bodies[1]).toBe(control.bodies[0]);
  expect(await h.run(model)).toBe('done');
  expect(h.names()).toContain('note_updated');
  expect(h.resolveModel).toHaveBeenCalledTimes(3);
});

it('shares a pending refresh and sends from the snapshot even if the refresh has not finished', async () => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(done => { release = done; });
  h.replies[visible] = h.replies[forced] = () => pending;
  const runs = Promise.all([h.run(), h.run()]);
  try {
    await vi.waitFor(() => expect(h.bodies).toHaveLength(3), { timeout: 3000 });
    expect(h.names()).toContain('note_read');
    expect(h.paths.filter(p => p === visible)).toHaveLength(2);
    expect(h.paths.filter(p => p === forced)).toHaveLength(2);
  } finally {
    release(new Response(null, { status: 503 }));
    await runs;
  }
});

it('retries a cold failure, keeps the last good source on failed refresh and accepts a real empty list', async () => {
  const h = await setup();
  h.replies[visible] = () => new Response(null, { status: 503 });
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('note_read');
  expect(h.names()).toContain('note_count');
  h.replies[visible] = () => Response.json([row('note', 'note_read')]);
  expect(await h.run()).toBe('done');
  expect(h.names()).toContain('note_read');
  h.replies[forced] = () => Response.json([]);
  for (const failure of [
    new Response(null, { status: 404 }), new Response('invalid'), Response.json([{}]),
    Response.json([{ ...row('note', 'broken'), parameters: '{' }]),
    Response.json([{ ...row('note', 'broken'), executor: 'http', url_template: 'https://example.invalid', headers: '{' }]),
  ]) {
    h.replies[visible] = () => failure;
    expect(await h.run()).toBe('done');
    expect(h.names()).toContain('note_read');
  }
  expect(h.names()).not.toContain('note_count');
  expect(h.warn.mock.calls.filter(([message]) => message.includes('custom tools visible'))).toHaveLength(6);
  h.replies[visible] = () => Response.json([]);
  expect(await h.run()).toBe('done');
  expect(h.names()).toContain('note_read');
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('note_read');
});

it('isolates tool snapshots by credential, run owner, app, Agent configuration and effective permissions', async () => {
  const h = await setup();
  let revision = 0;
  h.replies[forced] = () => Response.json([row('required', 'required_' + ++revision)]);
  const check = async (config = {}, owner = 'local', app = 'tangu') => {
    expect(await h.run('key/m', config, owner, app)).toBe('done');
    expect(h.names()).toContain('required_' + revision);
  };
  await check();
  h.account.current = 'two';
  await check();
  await check({}, 'other');
  await check({}, 'local', 'work');
  await check({ enabledToolIds: [] });
  expect(h.names()).not.toContain('note_read');
  await check({ approvalMode: 'readonly' });
  await h.profileStore.upsert('tangu', { toolBuiltins: ['get_datetime'] });
  await check();
  expect(revision).toBe(7);
});

it('discards a read completed under another credential and never serves it after switching back', async () => {
  const h = await setup();
  h.replies[visible] = () => {
    h.account.current = 'two';
    return Response.json([row('note', 'other_account')]);
  };
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('other_account');
  h.account.current = 'one';
  h.replies[visible] = () => Response.json([row('note', 'own_note')]);
  expect(await h.run()).toBe('done');
  expect(h.names()).toContain('own_note');
});

it('checks the credential on each request even when the original account returns before the response', async () => {
  const h = await setup();
  h.replies[visible] = () => {
    h.account.current = 'two';
    queueMicrotask(() => { h.account.current = 'one'; });
    return Response.json([row('note', 'own_note')]);
  };
  expect(await h.run()).toBe('done');
  expect(h.paths).not.toContain(forced);
  expect(h.names()).toContain('own_note');
  expect(h.names()).not.toContain('note_count');
});
