import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as post } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createMultiBrain } from '../adapters/standalone/multiBrain.js';
import { createNoopBilling } from '../adapters/standalone/noopBilling.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { saveAgent } from '../agents/agentRegistry.js';
import * as routes from '../contracts/cloudServiceRoutes.js';
import { query } from '../core/db.js';
import * as transport from '../core/util/publicHttp.js';
import * as dns from '../core/util/urlSafety.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { withOutboundMasking } from '../llm/outboundMask.js';
import { DIRECT_MARK, PROTOCOL_MARK } from '../llm/openaiCompat.js';
import { createProviderRegistry } from '../llm/providerRegistry.js';
import * as oauth from '../llm/providerOAuth.js';
import * as quota from '../llm/quotaRelay.js';
import { createTanguProfile } from '../profiles/index.js';
import { createProfileStore } from '../profiles/profileStore.js';
import assetsRouter from '../routes/assets.js';
import * as sandbox from '../sandbox/dockerProvider.js';
import { bindRunCloudAccount, runWithUserAgentScope } from '../seams/runContext.js';
import { configureTangu, deps } from '../seams/runtime.js';
import { tokenFileSource } from '../standalone/tokenFile.js';
import { executeCustomTool, loadCustomTools, prefetchCustomToolTable } from '../tools/customTools.js';
import { captureToolStep, executeTool } from '../tools/registry.js';
import { enqueueRun, waitForRunSettlement } from './agentLoop.js';
import { createRun, getRun } from './runStore.js';
import * as settings from './specialAgentsConfig.js';
import { runSubAgent } from './subAgent.js';
import { bindRunToken, createHttpStateStore, currentToken, dropRunToken, refreshRunToken } from './stateStore/httpStateStore.js';

vi.mock('node:https', async original => ({
  ...await original<typeof import('node:https')>(),
  request: vi.fn(() => { throw new Error('Unexpected HTTP dispatch'); }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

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
  vi.mocked(post).mockClear();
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

async function setup(localBilling = true, blockPersonal = false, token?: () => string, desktopRouteFile?: string) {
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
  const http = createHttpBrain({ cloudUrl: 'https://cloud.invalid', token: token ?? (() => account.current), desktopRouteFile });
  const registry = createProviderRegistry(['key', 'subscription'].map(providerId => ({
    providerId, baseUrl: 'https://provider.invalid', apiKey: 'test', oauth: providerId === 'subscription',
  })));
  const { llm, models, assets, users, cloud } = createMultiBrain(http, registry);
  const send = llm.streamProviderCompletion;
  const resolveModel = vi.spyOn(llm, 'resolveModelAndKey');
  const complete = vi.spyOn(llm, 'streamProviderCompletion');
  const profile = createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['calculator'] });
  profile.features.webSearch = false;
  const profileStore = createProfileStore({ baseline: profile, seedAppIds: ['work'], fileOverrides: {} });
  const billing = createNoopBilling();
  const preflight = vi.spyOn(billing, 'canConsumeTokenPoints');
  configureTangu({
    host, profile, profileStore, billing: localBilling ? billing : { ...billing, localUserForDirectModels: undefined },
    brain: { llm: blockPersonal ? withOutboundMasking(llm, () => ({ secrets: false, personal: true, action: 'block' })) : llm,
      models, assets, users, cloud, memory: { getMemory: async () => ({ content: '' }) } } as any,
  });
  await runMigration();
  let sequence = 0;
  async function run(modelId = 'key/m', config = {}, userId = 'local', appId = 'tangu', id = 'send-' + ++sequence, attachments: unknown[] = []) {
    const sessionId = id + '-session';
    await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, ?, 'Notes', ?, 'user')",
      [sessionId, userId, appId, modelId]);
    await createRun({
      id, sessionId, userId, appId, modelId, assistantMessageId: id + '-reply',
      input: { message: 'Go', userMessageId: id + '-message', attachments, timeZone: 'UTC',
        agentConfig: { execMode: 'sandbox', enabledToolIds: ['note'], enabledSkillIds: [], skillsConfigured: true,
          visionMode: 'off', systemPrompt: 'Answer briefly.', ...config } },
    });
    enqueueRun(sessionId, id);
    expect(await waitForRunSettlement(id, 8000)).toBe(true);
    return (await getRun(id))!.status;
  }
  const names = () => (JSON.parse(bodies.at(-1)!).tools || []).map((t: any) => t.function.name);
  const stages = () => log.mock.calls.map(([line]) => line).filter(line => line.startsWith('[agent-send]'));
  const bound = <T>(fn: () => Promise<T>) => runWithUserAgentScope('local', 'work', () => {
    bindRunCloudAccount(cloud!.runBinding?.() ?? cloud!.accountBinding!());
    return fn();
  });
  return { run, paths, bodies, order, account, replies, names, stages, log, warn, resolveModel, complete, preflight, profileStore, bound, host, send };
}

it('sends key and subscription requests without profile or tool calls when external tools are off', async () => {
  const h = await setup();
  for (const model of ['key/m', 'subscription/m']) expect(await h.run(model, { preset: 'chat' })).toBe('done');
  expect(h.paths).toEqual([direct, direct]);
  expect(h.stages().filter(s => s.includes('stage=request'))).toHaveLength(2);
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

const renewed = (userId: string, exp: number, scope = 'chat') =>
  'test.' + Buffer.from(JSON.stringify({ userId, scope, exp })).toString('base64url') + '.test';

it.each(['key/m', 'subscription/m', 'managed'])('keeps %s running after same-account renewal with external tools off', async model => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-04-10T12:00:00Z'));
  const control = await setup();
  expect(await control.run(model, { preset: 'chat' })).toBe('done');
  const file = join(home, 'access');
  writeFileSync(file, renewed('local', 100));
  const h = await setup(true, false, tokenFileSource(file));
  h.complete.mockImplementationOnce(opts => {
    writeFileSync(file, renewed('local', 200));
    return h.send(opts);
  });
  expect(await h.run(model, { preset: 'chat' })).toBe('done');
  expect(h.paths).toEqual(model === 'managed' ? [resolve, user, managed] : [direct]);
  expect(h.bodies).toEqual(control.bodies);
});

it.each([['other', 'chat'], ['local', 'different']])('rejects a changed account or scope (%s, %s) before dispatch', async (id, scope) => {
  const h = await setup();
  h.account.current = renewed('local', 100);
  h.complete.mockImplementationOnce(opts => {
    h.account.current = renewed(id, 200, scope);
    return h.send(opts);
  });
  expect(await h.run('key/m', { preset: 'chat' })).toBe('failed');
  expect(h.paths).toEqual([]);
});

it('sends the next managed request on the renewed run credential without inheriting old tool grants', async () => {
  const id = 'active';
  bindRunToken(id, 'active-session', 'first');
  try {
    const h = await setup(true, false, () => currentToken() ?? '');
    h.complete.mockImplementationOnce(opts => {
      refreshRunToken(id, 'next');
      return h.send(opts);
    });
    expect(await h.run('managed', {}, 'local', 'tangu', id)).toBe('done');
    expect(h.names()).not.toContain('note_read');
    expect(h.names()).not.toContain('note_count');
    expect(h.paths.filter(path => path === managed)).toHaveLength(1);
  } finally { dropRunToken(id); }
});

it('keeps a valid managed cache hit byte-identical during a pending refresh and resolves both runs', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-04-10T12:00:00Z'));
  const control = await setup();
  expect(await control.run('managed')).toBe('done');
  const h = await setup();
  expect(await h.run('managed', {}, 'local', 'tangu', 'seed')).toBe('done');
  const pending = deferred<Response>();
  h.replies[visible] = () => pending.promise;
  const run = h.run('managed');
  try {
    await vi.waitFor(() => expect(h.bodies).toHaveLength(2));
    expect(h.bodies[1]).toBe(control.bodies[0]);
    expect(h.paths.filter(path => path === resolve)).toHaveLength(2);
    expect(h.paths.filter(path => path === visible)).toHaveLength(2);
  } finally {
    pending.resolve(new Response(null, { status: 503 }));
    expect(await run).toBe('done');
  }
});

it.each(['subscription/m', 'managed'])('only queries the cloud user for managed image descriptions with %s', async visionModelId => {
  const h = await setup();
  expect(await h.run('key/m', { visionMode: 'always', visionModelId }, 'local', 'tangu', 'image',
    [{ type: 'image', url: 'https://example.invalid/image.png' }])).toBe('done');
  expect(h.paths.filter(p => p === direct || p === managed)).toEqual([visionModelId === 'managed' ? managed : direct, direct]);
  expect(h.paths.filter(p => p === user)).toHaveLength(visionModelId === 'managed' ? 1 : 0);
  expect(h.resolveModel).toHaveBeenCalledTimes(2);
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

it('measures intervals at the transport and the first text with a controlled clock', async () => {
  const h = await setup();
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  h.replies[visible] = () => { now += 11; return Response.json([]); };
  h.replies[user] = () => { now += 17; return Response.json({ id: 'cloud', username: 'account' }); };
  h.replies[managed] = () => {
    now += 23;
    return stream({ t: 'reasoning', d: 'thinking' }, { t: 'token', d: '' }, { t: 'token', d: 'o' }, { t: 'token', d: 'k' }, { t: 'done' });
  };
  h.complete.mockImplementationOnce(opts => {
    now += 3;
    return h.send({ ...opts, onReasoning: d => { opts.onReasoning?.(d); now += 5; } });
  });
  expect(await h.run('managed')).toBe('done');
  expect(h.stages().map(line => line.slice(line.indexOf('stage=')))).toEqual([
    'stage=running elapsedMs=0 segmentMs=0',
    'stage=tools_ready elapsedMs=11 segmentMs=11',
    'stage=request elapsedMs=31 segmentMs=20',
    'stage=first_text elapsedMs=59 segmentMs=28',
  ]);
});

it.each(['key/m', 'managed'])('does not report dispatch when outbound masking blocks %s', async model => {
  const h = await setup(true, true);
  expect(await h.run(model, { systemPrompt: 'Contact notes@example.org.' })).toBe('failed');
  expect(h.bodies).toHaveLength(0);
  expect(h.stages().map(line => line.match(/stage=(\w+)/)?.[1])).toEqual(['running', 'tools_ready']);
});

it('does not write send timings to a remote host', async () => {
  const h = await setup(false);
  Object.assign(h.host, { localSendTiming: undefined });
  expect(await h.run('managed')).toBe('done');
  expect(h.paths).toContain(managed);
  expect(h.stages()).toEqual([]);
});

it('marks text returned without deltas and never lets logging interrupt a response', async () => {
  const h = await setup();
  h.complete.mockResolvedValueOnce({ content: 'ok', reasoning: '', toolCalls: [], usage: { prompt_tokens: 5, completion_tokens: 1 } });
  expect(await h.run()).toBe('done');
  expect(h.stages().at(-1)).toContain('stage=first_text');
  h.log.mockImplementation(line => { if (line.startsWith('[agent-send]')) throw new Error('Unavailable'); });
  expect(await h.run()).toBe('done');
});

// SHA-256 of the system message, serialized tools and raw body captured with serial loading.
const wire = {
  'key/m': [
    '9a058a08ef590dc1a6cb1d20a925b899acfc5236aa18b3d95cd92fb0f82d3c57',
    'd61682b3994596ba2853ffed07f0ade307cfbf67377cf38149db74c2c7f8afdd',
    '0d299cec1495be7c6ab7c60a9cdc2c980efaef162b1bee644641a0d9edcdf2c8',
  ],
  managed: [
    '21872f6fdd7d98d2c2645799a5763e7bd74db1fb08788e2e68190c2cfc7cace3',
    'd61682b3994596ba2853ffed07f0ade307cfbf67377cf38149db74c2c7f8afdd',
    '10c7de8ce657b6a247c728010e171c497ec6c042dd7dce86a6d932b2610f9c20',
  ],
};

it.each(['key/m', 'managed'] as const)('keeps prompt, tool order and the complete %s request byte-identical on a cache hit', async model => {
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
  expect([cold.messages[0].content, JSON.stringify(cold.tools), control.bodies[0]]
    .map(s => createHash('sha256').update(s).digest('hex'))).toEqual(wire[model]);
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
  expect(await h.run()).toBe('failed');
  expect(h.bodies).toHaveLength(0);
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

it.each([visible, resolve, user])('stops managed dispatch after an account change at %s', async path => {
  const h = await setup();
  const response = h.replies[path];
  h.replies[path] = () => { h.account.current = 'two'; return response(); };
  expect(await h.run('managed')).toBe('failed');
  const requests = h.paths.filter(p => [resolve, user, managed].includes(p));
  expect(requests).toEqual(path === visible ? [] : path === resolve ? [resolve] : [resolve, user]);
  expect(h.stages().some(s => s.includes('stage=request'))).toBe(false);
});

it('keeps valid siblings on first read and recovers only the damaged ID on refresh', async () => {
  const h = await setup();
  const broken = { ...row('bad', 'broken'), code: null };
  h.replies[forced] = () => Response.json([broken, row('a', 'alpha'), row('b', 'beta')]);
  expect(await h.run()).toBe('done');
  expect(h.names().slice(-2)).toEqual(['alpha', 'beta']);
  h.replies[forced] = () => Response.json([{ ...broken, id: 'a' }, row('c', 'gamma')]);
  expect(await h.run()).toBe('done');
  expect(await h.run()).toBe('done');
  expect(h.names().slice(-2)).toEqual(['alpha', 'gamma']);
  expect(h.names()).not.toContain('beta');
});

it.each(['note_read', 'note_changed'])('reconciles a move to forced by ID even when the visible read fails (%s)', async name => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  h.replies[visible] = () => new Response(null, { status: 503 });
  h.replies[forced] = () => Response.json([{ ...row('note', name), description: 'Count notes.' }]);
  expect(await h.run()).toBe('done');
  expect(await h.run()).toBe('done');
  const tools = JSON.parse(h.bodies.at(-1)!).tools.map((t: any) => t.function);
  expect(tools.filter((t: any) => t.name.startsWith('note_')).map((t: any) => [t.name, t.description]))
    .toEqual([[name, 'Count notes.']]);
});

it('drops a stale forced record when it becomes visible but unselected', async () => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  h.replies[forced] = () => new Response(null, { status: 503 });
  h.replies[visible] = () => Response.json([row('required', 'note_count')]);
  expect(await h.run()).toBe('done');
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('note_count');
});

const selected = { enabledToolIds: ['note'] };
const read = (scope = 'work') => loadCustomTools('tangu', selected, prefetchCustomToolTable('tangu', selected, scope));
const ctx = { userId: 'local', sessionId: 'notes', appId: 'tangu' };
const action = { ...row('required', 'note_save'), executor: 'http', method: 'POST', url_template: 'https://example.invalid' };
function approvedPost(tools: Awaited<ReturnType<typeof read>>, turn: AbortController) {
  const context = {
    ...ctx, execMode: 'sandbox' as const, userConfirmedCall: true, userTurnSignal: turn.signal,
    customTools: new Map(tools.map(t => [t.name, t])),
  };
  const step = captureToolStep(context, 'turn', turn.signal);
  expect(step.bindings.has(action.name)).toBe(true);
  return executeTool({ id: 'save', type: 'function', function: { name: action.name, arguments: '{}' } }, context, step);
}

it.each(['permission', 'DNS'])('stops an approved POST steered while waiting for %s', async wait => {
  const h = await setup();
  const turn = new AbortController();
  const started = deferred<void>(), resume = deferred<void>();
  const lookup = vi.spyOn(dns, 'resolvePublicHttpUrl').mockImplementation(async raw => {
    if (wait === 'DNS') { started.resolve(); await resume.promise; }
    return { url: new URL(raw), addresses: ['192.0.2.1'] };
  });
  await h.bound(async () => {
    h.replies[forced] = () => Response.json([action]);
    const tools = await read();
    h.replies[forced] = async () => {
      if (wait === 'permission') { started.resolve(); await resume.promise; }
      return Response.json([action]);
    };
    const result = approvedPost(tools, turn);
    await started.promise;
    turn.abort();
    resume.resolve();
    const outcome = await result;
    expect(post).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(wait === 'permission' ? 0 : 1);
    expect(outcome.metadata?.notStarted).toBe('steered');
  });
});

it('does not report an already dispatched POST as unstarted on a steer', async () => {
  const h = await setup();
  const turn = new AbortController();
  const send = vi.spyOn(transport, 'fetchPublic').mockImplementation(async (_, init) => {
    init.onDispatch?.();
    turn.abort();
    throw new Error('Interrupted response');
  });
  await h.bound(async () => {
    h.replies[forced] = () => Response.json([action]);
    const result = await approvedPost(await read(), turn);
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.metadata?.notStarted).toBeUndefined();
    expect(result.result).toContain('Upstream outcome unknown');
  });
});

it('discards an old 200 after eviction and a 403 for another scope', async () => {
  const h = await setup();
  const send = vi.spyOn(transport, 'fetchPublic').mockRejectedValue(new Error('Unexpected dispatch'));
  await h.bound(async () => {
    h.replies[forced] = () => Response.json([action]);
    await read();
    h.replies[forced] = () => new Response(null, { status: 503 });
    const tools = await read();
    await vi.waitFor(() => expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('custom tools forced')));
    const pending = deferred<Response>();
    const check = vi.fn(() => pending.promise);
    h.replies[forced] = check;
    const result = approvedPost(tools, new AbortController());
    expect(check).toHaveBeenCalledTimes(1);
    h.replies[forced] = () => Response.json([]);
    for (let i = 1; i <= 128; i++) await read('scope-' + i);
    h.replies[forced] = () => new Response(null, { status: 403 });
    await read('scope-128');
    await vi.waitFor(() => expect(h.warn.mock.calls.filter(([line]) => line.includes('custom tools forced'))).toHaveLength(2));
    pending.resolve(Response.json([action]));
    expect((await result).isError).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

it('revokes the same account across credential renewals without sharing its snapshots', async () => {
  const h = await setup();
  const first = renewed('local', 100);
  h.account.current = first;
  const tools = await h.bound(() => read());
  h.account.current = renewed('local', 200);
  h.replies[forced] = () => new Response(null, { status: 403 });
  await h.bound(async () => { expect(await read()).toEqual([]); });
  h.account.current = first;
  h.replies[forced] = () => Response.json([row('required', 'note_count')]);
  const run = vi.spyOn(sandbox, 'runNode').mockRejectedValue(new Error('Unexpected execution'));
  await h.bound(async () => {
    const context = { ...ctx, execMode: 'sandbox' as const, customTools: new Map(tools.map(t => [t.name, t])) };
    expect(captureToolStep(context).bindings.has('note_read')).toBe(false);
    expect(await executeCustomTool(tools[1], {}, ctx)).toMatch(/^Error:/);
    expect(run).not.toHaveBeenCalled();
  });
});

it('withdraws a loaded grant on a tool catalog denial for the same user and app only', async () => {
  const h = await setup();
  const tools = await h.bound(() => read());
  const context = { ...ctx, execMode: 'sandbox' as const, customTools: new Map(tools.map(t => [t.name, t])) };
  const available = () => captureToolStep(context).bindings.has('note_read');
  const route = assetsRouter.stack.find((layer: any) => layer.route?.path === '/agent/tools')!.route!;
  h.replies[visible] = () => new Response(null, { status: 403 });
  const list = async (userId: string, appId: string) => {
    const json = vi.fn();
    await route.stack.at(-1)!.handle({ query: { appId }, user: { userId } } as never, { json } as never, vi.fn());
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ custom: [] }));
  };
  await list('local', 'work');
  await list('other', 'tangu');
  expect(available()).toBe(true);
  await list('local', 'tangu');
  expect(available()).toBe(false);
});

it.each(['openai-responses', 'anthropic-messages'])('filters withdrawn definitions after %s conversion', async protocol => {
  const h = await setup();
  await h.bound(async () => {
    const tools = (await read()).map(t => t.definition);
    const payload = { model: 'm', [DIRECT_MARK]: true, [PROTOCOL_MARK]: protocol, tools,
      tool_choice: 'auto', messages: [{ role: 'user', content: 'Go' }] };
    h.replies[visible] = () => new Response(null, { status: 403 });
    await read('other');
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return new Response('Unavailable', { status: 400 });
    });
    await expect(h.send({ apiKey: '', baseUrl: 'https://provider.invalid', payload })).rejects.toThrow();
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0])).not.toHaveProperty('tools');
    expect(JSON.parse(bodies[0])).not.toHaveProperty('tool_choice');
  });
});

it('blocks a direct protocol retry after switching accounts', async () => {
  const h = await setup();
  await h.bound(async () => {
    h.replies[direct] = () => {
      h.account.current = 'two';
      return new Response('Invalid reasoning_effort. Supported values: ["low","high"]', { status: 400 });
    };
    await expect(h.send({ apiKey: '', baseUrl: 'https://provider.invalid',
      payload: { model: 'm', [DIRECT_MARK]: true, reasoning_effort: 'max', messages: [] } })).rejects.toThrow();
    expect(h.bodies).toHaveLength(1);
  });
});

it('rechecks the grant after DNS even if the lookup started before a denial', async () => {
  const h = await setup();
  const lookup = deferred<{ url: URL; addresses: string[] }>();
  const resolveUrl = vi.spyOn(dns, 'resolvePublicHttpUrl').mockReturnValue(lookup.promise);
  await h.bound(async () => {
    h.replies[forced] = () => Response.json([action]);
    const result = approvedPost(await read(), new AbortController());
    await vi.waitFor(() => expect(resolveUrl).toHaveBeenCalledOnce());
    h.replies[visible] = () => new Response(null, { status: 401 });
    await read('other');
    lookup.resolve({ url: new URL(action.url_template), addresses: ['192.0.2.1'] });
    expect((await result).isError).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });
});

it.each([
  ['key/m', 'before build', 401], ['key/m', 'after build', 403],
  ['managed', 'before build', 403], ['managed', 'after build', 401],
  ['managed', 'during routing', 403],
] as const)('removes cached definitions from %s when denied %s (%i)', async (model, stage, status) => {
  const h = await setup(true, false, undefined, stage === 'during routing' ? join(home, 'routes') : undefined);
  expect(await h.run(model)).toBe('done');
  const original = h.names();
  expect(original).toContain('note_read');
  const refresh = deferred<Response>(), denied = deferred<void>();
  h.replies[forced] = () => refresh.promise;
  h.warn.mockImplementation(line => { if (line.includes('custom tools forced')) denied.resolve(); });
  const deny = async () => {
    refresh.resolve(new Response(null, { status }));
    await denied.promise;
  };
  let copied = false;
  if (stage === 'before build') {
    const llm = deps().brain.llm;
    const build = llm.buildProviderPayload;
    vi.spyOn(llm, 'buildProviderPayload').mockImplementationOnce(async opts => {
      copied = !!opts.tools?.some((t: any) => t.function.name === 'note_read');
      await deny();
      return build(opts);
    });
  } else if (stage === 'during routing') {
    const route = routes.fetchCloudRoute;
    vi.spyOn(routes, 'fetchCloudRoute').mockImplementation(async (url, init, read, transport) => {
      if (url.endsWith(managed)) {
        copied = true;
        await deny();
      }
      return route(url, init, read, transport);
    });
  } else {
    h.complete.mockImplementationOnce(async opts => {
      copied = opts.payload.tools.some((t: any) => t.function.name === 'note_read');
      await deny();
      return h.send(opts);
    });
  }
  expect(await h.run(model)).toBe('done');
  expect(copied).toBe(true);
  expect(h.bodies).toHaveLength(2);
  expect(h.names()).toEqual(original.filter((name: string) => !['note_read', 'note_count'].includes(name)));
  expect(h.bodies[1]).not.toContain('Read a note.');
});

it.each(['"oops"', '{"Accept":42}', '[]', 'null'])('retains HTTP settings and blocks execution with invalid headers %s', async invalid => {
  const h = await setup();
  const send = vi.spyOn(transport, 'fetchPublic').mockRejectedValue(new Error('Unexpected dispatch'));
  const tool = { ...row('note', 'note_read'), executor: 'http', url_template: 'https://example.invalid' };
  const headers = { Accept: 'text/plain' };
  await h.bound(async () => {
    h.replies[visible] = () => Response.json([{ ...tool, headers: JSON.stringify(headers) }]);
    expect((await read())[0].http?.headers).toEqual(headers);
    h.replies[visible] = () => Response.json([{ ...tool, headers: invalid }]);
    await read();
    await vi.waitFor(() => expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('custom tools visible')));
    const [cached] = await read();
    expect(cached.http?.headers).toEqual(headers);
    expect(await executeCustomTool(cached, {}, ctx)).toMatch(/^Error:/);
    expect(send).not.toHaveBeenCalled();
  });
});

it('retains 128 complete scopes and never borrows a different scope after eviction', async () => {
  const h = await setup();
  await h.bound(async () => {
    for (let i = 0; i < 128; i++) await read('scope-' + i);
    h.replies[visible] = h.replies[forced] = () => new Response(null, { status: 503 });
    expect((await read('scope-0')).map(t => t.name)).toEqual(['note_read', 'note_count']);
    expect(await read('scope-new')).toEqual([]);
    expect(await read('scope-1')).toEqual([]);
  });
});

it('reuses the tool selection across per-message mentions', async () => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  h.replies[visible] = () => new Response(null, { status: 503 });
  expect(await h.run('key/m', { mentionedProjects: [{ name: 'Notes', path: 'Work' }], requestedSkillIds: ['work'] })).toBe('done');
  expect(h.names()).toContain('note_read');
});

it('does not read or replace a cached table when the HTTP session configuration is unknown', async () => {
  const h = await setup();
  const store = createHttpStateStore({ cloudUrl: 'https://cloud.invalid' });
  const path = '/api/agent-state/sessions/notes/agent-config';
  vi.spyOn(deps().state, 'getAgentConfig').mockImplementation(() => store.getAgentConfig('notes'));
  const agentSlug = 'notes';
  await saveAgent({ slug: agentSlug, name: 'Notes', systemPrompt: 'Read notes.', tools: ['note'] });
  const run = () => h.run('key/m', { agentSlug });
  h.replies[path] = () => Response.json({ agentConfig: null });
  expect(await run()).toBe('done');
  expect(h.names()).toContain('note_read');
  h.replies[visible] = h.replies[forced] = () => Response.json([]);
  for (const failed of [
    () => new Response(null, { status: 404 }), () => Response.json({}), () => new Response('{'),
    ...['', 'null', '{', false, [], 0].map(agentConfig => () => Response.json({ agentConfig })),
  ]) {
    h.replies[path] = failed;
    const sent = h.bodies.length;
    await run();
    expect(h.paths.filter(p => p === visible || p === forced)).toHaveLength(2);
    if (h.bodies.length > sent) {
      expect(h.names()).not.toContain('note_read');
      expect(h.names()).not.toContain('note_count');
    }
    await expect(store.getAgentConfig('notes')).rejects.toThrow();
  }
  h.replies[path] = () => Response.json({ agentConfig: null });
  vi.spyOn(deps().state, 'countSessionMessages').mockImplementationOnce(async () => {
    h.replies[path] = () => new Response(null, { status: 404 });
    return 0;
  });
  await run();
  expect(h.paths.filter(p => p === visible || p === forced)).toHaveLength(2);
  h.replies[path] = () => Response.json({ agentConfig: null });
  expect(await run()).toBe('done');
  expect(h.names()).toContain('note_read');
  expect(h.paths.filter(p => p === visible || p === forced)).toHaveLength(4);
  h.replies[path] = () => Response.json({ agentConfig: '{}' });
  expect(await store.getAgentConfig('notes')).toBe('{}');
  h.replies['/api/agent-state/sessions/notes/owner'] = () => new Response(null, { status: 404 });
  expect(await store.getSessionOwner('notes')).toBeNull();
});

it.each(['tools = [', ''])('refuses cached custom tools when the Agent configuration is unreadable (%j)', async raw => {
  const h = await setup();
  const agentSlug = 'notes';
  await saveAgent({ slug: agentSlug, name: 'Notes', systemPrompt: 'Read notes.', tools: ['note'] });
  expect(await h.run('key/m', { agentSlug })).toBe('done');
  expect(h.names()).toContain('note_read');
  writeFileSync(join(home, 'agents', agentSlug, 'config.toml'), raw);
  expect(await h.run('key/m', { agentSlug })).toBe('done');
  expect(h.names()).not.toContain('note_read');
  expect(h.names()).not.toContain('note_count');
});

it('checks the exact tool after approval and denies changes, failures and account switches', async () => {
  const h = await setup();
  const run = vi.spyOn(sandbox, 'runNode').mockResolvedValue({ stdout: '__TANGU_RESULT__:"ok"', stderr: '', exitCode: 0, timedOut: false });
  await h.bound(async () => {
    const [, tool] = await read();
    expect(await executeCustomTool(tool, {}, ctx)).toBe('"ok"');
    expect(h.paths.filter(p => p === forced)).toHaveLength(2);
    expect(await executeCustomTool(tool, {}, { ...ctx, appId: 'work' })).toMatch(/^Error:/);
    expect(await executeCustomTool(tool, {}, { ...ctx, userId: 'other' })).toMatch(/^Error:/);
    for (const response of [
      Response.json([]), Response.json([{ ...row('required', 'note_count'), code: 'return 2;' }]),
      new Response(null, { status: 503 }),
    ]) {
      h.replies[forced] = () => response;
      expect(await executeCustomTool(tool, {}, ctx)).toMatch(/^Error:/);
    }
    h.replies[forced] = () => Response.json([row('required', 'note_count')]);
    h.account.current = 'two';
    expect(await executeCustomTool(tool, {}, ctx)).toMatch(/^Error:/);
    h.account.current = 'one';
    h.replies[forced] = () => new Response(null, { status: 403 });
    expect(await executeCustomTool(tool, {}, ctx)).toMatch(/^Error:/);
    h.replies[forced] = () => Response.json([row('required', 'note_count')]);
    expect(await executeCustomTool(tool, {}, ctx)).toMatch(/^Error:/);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it('never sends a cached HTTP action removed after the model received its definition', async () => {
  const h = await setup();
  const send = vi.spyOn(transport, 'fetchPublic').mockRejectedValue(new Error('Unexpected dispatch'));
  const record = { ...row('required', 'note_count'), executor: 'http', method: 'POST', url_template: 'https://example.invalid' };
  await h.bound(async () => {
    h.replies[forced] = () => Response.json([record]);
    await read();
    const tools = await read();
    const context = { ...ctx, execMode: 'sandbox' as const, customTools: new Map(tools.map(t => [t.name, t])) };
    const step = captureToolStep(context);
    expect(step.bindings.has(record.name)).toBe(true);
    h.replies[forced] = () => Response.json([]);
    const result = await executeTool({ id: 'count', type: 'function', function: { name: record.name, arguments: '{}' } }, context, step);
    expect(send).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.result).toContain('did not run');
  });
});

it.each([401, 403])('revokes cached grants after a %s even if subsequent reads are unavailable', async status => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  h.replies[forced] = () => new Response(null, { status });
  expect(await h.run()).toBe('done');
  h.replies[forced] = h.replies[visible] = () => new Response(null, { status: 503 });
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('note_count');
  expect(h.names()).not.toContain('note_read');
});

it('isolates named delegates and overlaps their own reads with every resolution', async () => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  const parentCtx = { ...ctx, sessionId: 'send-1-session', runId: 'send-1', execMode: 'sandbox', memoryOff: true } as const;
  const delegate = (agentSlug: string) => h.bound(() => runSubAgent({ task: 'Read notes.', modelId: 'managed', parentCtx, agentSlug }));
  for (const slug of ['notes', 'work']) await saveAgent({ slug, name: slug, systemPrompt: 'Read notes.', tools: ['note'] });
  h.order.length = 0;
  h.replies['/api/brain/skills'] = () => Response.json([]);
  h.replies[forced] = () => new Response(null, { status: 404 });
  h.replies[visible] = () => Response.json([row('note', 'delegate_note')]);
  await delegate('notes');
  const start = h.order.findIndex(p => [visible, forced, resolve].includes(p));
  expect(h.order.slice(start, start + 3).sort()).toEqual([visible, forced, resolve].sort());
  expect(h.names()).toContain('delegate_note');
  h.replies[visible] = () => new Response(null, { status: 503 });
  await delegate('notes');
  expect(h.names()).toContain('delegate_note');
  await delegate('work');
  expect(h.names()).not.toContain('delegate_note');
  expect(h.paths.filter(p => p === resolve)).toHaveLength(3);
});
