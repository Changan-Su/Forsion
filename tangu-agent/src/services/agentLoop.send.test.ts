import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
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
  vi.spyOn(host, 'warn').mockImplementation(() => {});
  const paths: string[] = [], bodies: string[] = [], order: string[] = [];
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
  const http = createHttpBrain({ cloudUrl: 'https://cloud.invalid', token: () => 'one' });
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
    brain: { llm, models, assets, users, cloud, memory: { getMemory: async () => ({ content: '' }) } } as any,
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
  return { run, paths, bodies, order, replies, names, stages, log, resolveModel, complete, preflight, profileStore, host, send };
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

it('measures intervals from the start of the run to the first text with a controlled clock', async () => {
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
    'stage=request elapsedMs=28 segmentMs=17',
    'stage=first_text elapsedMs=59 segmentMs=31',
  ]);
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

it.each(['key/m', 'managed'] as const)('keeps prompt, tool order and the %s request before retry metadata byte-identical to serial loading', async model => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-04-10T12:00:00Z'));
  const h = await setup();
  expect(await h.run(model)).toBe('done');
  const body = JSON.parse(h.bodies[0]);
  let payload = h.bodies[0];
  if (model === 'managed') {
    expect(body.attemptTrace).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), step: 1 });
    const suffix = ',"attemptTrace":' + JSON.stringify(body.attemptTrace) + '}';
    expect(payload.endsWith(suffix)).toBe(true);
    payload = payload.slice(0, -suffix.length) + '}';
  }
  expect([body.messages[0].content, JSON.stringify(body.tools), payload]
    .map(s => createHash('sha256').update(s).digest('hex'))).toEqual(wire[model]);
  expect(body.messages[0].content).toContain('Answer briefly.');
  expect(h.names().slice(-2)).toEqual(['note_read', 'note_count']);
  expect(h.names()).not.toContain('not_selected');
});

it('reads both tool lists once per run and sends only what that read returned', async () => {
  const h = await setup();
  expect(await h.run()).toBe('done');
  expect(h.names()).toContain('note_read');
  h.replies[visible] = () => Response.json([]);
  h.replies[forced] = () => new Response(null, { status: 503 });
  expect(await h.run()).toBe('done');
  expect(h.names()).not.toContain('note_read');
  expect(h.names()).not.toContain('note_count');
  expect(h.paths.filter(p => p === visible)).toHaveLength(2);
  expect(h.paths.filter(p => p === forced)).toHaveLength(2);
});
