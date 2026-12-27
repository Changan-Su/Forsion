/** Admin-managed Muse settings. Real config files, routes, scheduler and SQLite; only the cloud and the model are stand-ins. */
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { buildOpenAiCompatPayload } from '../llm/openaiCompat.js';
import { createTanguProfile } from '../profiles/index.js';
import museControlRouter from '../routes/museControl.js';
import specialRouter from '../routes/special.js';
import { configureTangu } from '../seams/runtime.js';
import { museSettingsProvider } from '../tools/builtin/museSettings.js';
import { __museAliveBeatForTests, __museTickForTests, seedLoadoutReviewOnce, stopMuseSupervisor } from './muse.js';
import { applyOnboardingIntro, decideMuseCard, postMuseCard } from './museCards.js';
import { MuseControlled, parseEnvelope, readMuseControl } from './museControl.js';
import { applyMuseControl, museControlSnapshot } from './museControlState.js';
import { effectiveMuseConfig } from './effectiveMuse.js';
import { __resetBackgroundSlotCacheForTests, applySpecialAgentEnableMigration, loadSpecialAgentsConfig, resolveBackgroundModelId, saveSpecialAgentsConfig, updateMuseConfig } from './specialAgentsConfig.js';
import { state } from './superAgent.js';
import { setProtection } from './superCenter.js';

const A = 'a'.repeat(64), B = 'b'.repeat(64);
const cloud = { heartbeat: { mode: 'cloud' }, cache: { mode: 'cloud' }, activeHours: 'all', model: 'cloud-background' };
const env = (revision: number, settings: unknown = cloud) => ({ v: 1, revision, managed: true, settings });
const release = (revision: number) => ({ v: 1, revision, managed: false });
let owner: string | null | undefined = A;
let advice: Record<string, unknown> = {};
let bg = 'admin-bg', direct = '';
const posts: string[] = [];
let home: string, srv: Server, base: string, db: any;

const configText = () => readFileSync(join(home, 'config.json'), 'utf8');
const layerFile = () => join(home, 'muse-control', `${A}.json`);
const runs = () => db.prepare('SELECT count(*) n FROM agent_runs').get().n as number;
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as any };
};
/** Three hours pass with the computer awake, so a 60 or 120 minute heartbeat is due. The scheduler keeps its last cycle in memory. */
function threeHoursLater() {
  const now = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] });
  for (let sec = 5; sec <= 10_800; sec += 5) __museAliveBeatForTests(now + sec * 1000);
  vi.setSystemTime(now + 10_800_000);
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'muse-control-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_USER_ID', 'local');
  const sqlite = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'local' });
  db = sqlite.db;
  const brain = {
    cloud: { accountBinding: () => owner, request: async ({ path }: any) => {
      posts.push(path.split('/').at(-1));
      return { status: 200, json: { active: true, minutes: 60, cacheMinutes: 20, binding: 'b', version: 1, reason: 'steady', cycle: 'c1', ...advice } };
    } },
    amadeus: { accountNamespace: () => owner },
    llm: {
      resolveModelAndKey: async (id: string) => ({ model: { id, provider: 'test', name: 'test' }, apiKey: 'mock', baseUrl: 'https://example.invalid', apiModelId: id }),
      buildProviderPayload: async (opts: any) => buildOpenAiCompatPayload(opts),
      streamProviderCompletion: async () => ({ content: 'ok', reasoning: '', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 1 } }),
    },
    models: { hasDirectModel: (id: string) => !!direct && id === direct, listModelsForProject: async () => ({ backgroundModelId: bg }), listGlobalModels: async () => [{ id: bg }, { id: 'own' }, { id: 'local-bg' }].filter((m) => m.id) },
    users: { getUserById: async () => ({ id: 'local', username: 'local' }) },
    memory: { getMemory: async () => ({ content: '' }) },
  };
  const billing = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host: sqlite.host, brain: brain as any, billing: billing as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  await seedLoadoutReviewOnce(new Date(Date.now() + 2 * 86_400_000));
  applySpecialAgentEnableMigration();
  const app = express();
  app.use(express.json());
  app.use(specialRouter);
  app.use(museControlRouter);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
}, 30_000);
afterAll(() => {
  vi.useRealTimers();
  stopMuseSupervisor();
  srv?.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  owner = A; advice = {}; bg = 'admin-bg'; posts.length = 0;
  __resetBackgroundSlotCacheForTests();
  rmSync(join(home, 'muse-control'), { recursive: true, force: true });
  saveSpecialAgentsConfig({ muse: { enabled: true, modelId: 'own', heartbeatMode: 'fixed', heartbeatMinutes: 120, cacheMode: 'manual', cacheKeepaliveMinutes: 45, activeHours: { start: 9, end: 21 }, notify: 'immediate' } });
});

it('accepts only the exact envelope shape', () => {
  expect(parseEnvelope(env(1))).toEqual(env(1));
  for (const bad of [null, {}, { ...release(1), v: 2 }, { v: 1, managed: false }, { v: 1, revision: 1 }, { v: 1, revision: -1, managed: false }, env(1, {}), env(1, { enabled: true }), env(1, { heartbeat: { mode: 'fixed', minutes: 1 } }),
    env(1, { cache: { mode: 'cloud' } }), env(1, { activeHours: null }), env(1, { model: 'x' })]) expect(parseEnvelope(bad)).toBeNull();
});

it('overlays the managed values without touching the user\'s own, and release restores them', async () => {
  const before = configText();
  expect(applyMuseControl(A, env(1))).toEqual({ ok: true, changed: true });
  expect(effectiveMuseConfig()).toMatchObject({ heartbeatMode: 'cloud', heartbeatOwner: A, cacheMode: 'cloud', activeHours: null, enabled: true });
  expect(configText()).toBe(before);
  // Saving something that is not managed, and writing the whole config back, keep the user's own values.
  saveSpecialAgentsConfig({ muse: { notify: 'digest' } });
  saveSpecialAgentsConfig({ muse: { ...loadSpecialAgentsConfig().muse, notify: 'immediate' } });
  expect(applyMuseControl(A, release(2))).toEqual({ ok: true, changed: true });
  expect(effectiveMuseConfig()).toEqual(loadSpecialAgentsConfig().muse);
  expect(effectiveMuseConfig()).toMatchObject({ modelId: 'own', heartbeatMode: 'fixed', heartbeatMinutes: 120, cacheMode: 'manual', cacheKeepaliveMinutes: 45, activeHours: { start: 9, end: 21 } });
  expect(configText()).toBe(before);
});

it('leaves items that were not sent to the user', () => {
  applyMuseControl(A, env(1, { activeHours: { start: 22, end: 6 } }));
  expect(effectiveMuseConfig()).toEqual({ ...loadSpecialAgentsConfig().muse, activeHours: { start: 22, end: 6 }, controlledBy: `${A}:1` });
  saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 90 } });
  expect(effectiveMuseConfig().heartbeatMinutes).toBe(90);
});

it('belongs to one account: signing out or switching takes it out of effect', () => {
  applyMuseControl(A, env(1));
  const own = loadSpecialAgentsConfig().muse;
  for (const other of [null, B]) { owner = other; expect(effectiveMuseConfig()).toEqual(own); expect(() => saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 120 } })).not.toThrow(); }
  expect(applyMuseControl(A, env(2))).toEqual({ ok: false, reason: 'account' });
  owner = A;
  expect(readMuseControl()).toMatchObject({ state: 'managed', revision: 1 });
  owner = undefined; // credentials unreadable: not "signed out"
  expect(readMuseControl().state).toBe('unreadable');
});

it('keeps the last state for anything that is not an explicit release', () => {
  applyMuseControl(A, env(1));
  const stored = readFileSync(layerFile(), 'utf8');
  for (const bad of [undefined, null, '', {}, { managed: false }, { v: 1, revision: 2, settings: cloud }, { v: 1, revision: 2, managed: 'false' }, { detail: 'internal error' },
    { ...release(2), settings: cloud }, { ...env(2), extra: 1 }, env(2, { cache: { mode: 'manual', minutes: 20 } }), env(2, { heartbeat: { mode: 'cloud' }, cache: { mode: 'manual', minutes: 20 } }),
    env(2, { heartbeat: { mode: 'fixed', minutes: 60 }, cache: { mode: 'manual', minutes: 60 } })])
    expect(applyMuseControl(A, bad)).toEqual({ ok: false, reason: 'invalid' });
  expect(readFileSync(layerFile(), 'utf8')).toBe(stored);
});

it('an older revision never wins, and repeating one writes nothing', () => {
  applyMuseControl(A, env(5));
  const at = statSync(layerFile(), { bigint: true });
  expect(applyMuseControl(A, env(5, { activeHours: 'all' }))).toEqual({ ok: true, changed: false });
  expect(applyMuseControl(A, release(4))).toEqual({ ok: true, changed: false });
  expect(statSync(layerFile(), { bigint: true }).ino).toBe(at.ino);
  applyMuseControl(A, release(6));
  expect(applyMuseControl(A, env(5))).toEqual({ ok: true, changed: false }); // a late reply after the release
  expect(readMuseControl()).toEqual({ state: 'released', revision: 6 });
  // The same holds once the file is damaged, whether or not its revision can still be made out.
  for (const damaged of ['{"v":1,"revision":6,"mana', '']) {
    writeFileSync(layerFile(), damaged);
    expect(applyMuseControl(A, env(5))).toEqual({ ok: false, reason: 'read-failed' });
    expect(readMuseControl()).toEqual({ state: 'unreadable' });
    expect(applyMuseControl(A, release(6))).toEqual({ ok: true, changed: true });
  }
  rmSync(layerFile());
  expect(applyMuseControl(A, release(0))).toEqual({ ok: true, changed: false });
  expect(readMuseControl()).toEqual({ state: 'none' });
});

it('refuses managed fields on every local write path and still saves the rest', async () => {
  const before = loadSpecialAgentsConfig().muse;
  // A card from before the account was managed.
  const old = await postMuseCard('local', { kind: 'settings', payload: { patch: { heartbeatMinutes: 60 }, changes: [] }, text: '', uncapped: true } as any) as any;
  applyMuseControl(A, env(1));
  // `heartbeatMinutes: 120` equals the user's own value. It must not look saved.
  for (const muse of [{ heartbeatMinutes: 120 }, { heartbeatMode: 'off' }, { heartbeatHours: 1 }, { cacheMode: 'off' }, { cacheKeepaliveMinutes: 5 }, { activeHours: null }, { modelId: '' }, { modelId: 'x', notify: 'digest' }]) {
    const r = await call('POST', '/agent/special/config', { muse });
    expect([r.status, r.json.error], JSON.stringify(muse)).toEqual([409, 'muse_controlled']);
  }
  expect((await call('POST', '/agent/special/super', { slug: 'muse', patch: { model: 'x' } })).status).toBe(409);
  expect(() => saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 60 } })).toThrow(MuseControlled);
  expect(() => updateMuseConfig(() => ({ activeHours: null }))).toThrow(MuseControlled);

  const cardId = db.prepare('SELECT id FROM muse_cards ORDER BY created_at DESC LIMIT 1').get().id;
  expect(old.ok).toBe(true);
  expect(await decideMuseCard('local', cardId, 'apply')).toMatchObject({ ok: false, status: 409, error: 'muse_controlled' });
  expect(db.prepare('SELECT status FROM muse_cards WHERE id = ?').get(cardId).status).toBe('pending');

  const cards = () => db.prepare('SELECT count(*) n FROM muse_cards').get().n;
  const sent = cards();
  const tool = (name: string) => (museSettingsProvider.tools() as any[]).find((t) => t.name === name);
  const muse = { userId: 'local', agentSlug: 'muse', runOrigin: 'local' }, aria = { ...muse, agentSlug: 'aria' };
  for (const [name, args, ctx] of [['propose_muse_settings', { heartbeat_minutes: 60 }, muse], ['propose_muse_routine', { all_day: true }, aria], ['propose_muse_cloud', { cache_mode: 'off' }, muse], ['propose_muse_cloud', { cache_mode: 'manual', manual_minutes: 30 }, muse], ['propose_muse_config', { modelId: 'x' }, muse]] as const)
    expect(await tool(name).execute(args, ctx), name).toMatch(/Forsion manages/);
  expect(cards()).toBe(sent);
  expect(await tool('propose_muse_settings').execute({ notify: 'digest' }, muse)).toMatch(/confirm the card/);

  expect(loadSpecialAgentsConfig().muse).toEqual(before);
  expect((await call('POST', '/agent/special/config', { muse: { notify: 'digest', maxDmPerDay: 3 } })).status).toBe(200);
  await applyOnboardingIntro('local', { when: 'anytime', proactivity: 'high' });
  expect(loadSpecialAgentsConfig().muse).toEqual({ ...before, notify: 'digest', maxDmPerDay: 3 });
  saveSpecialAgentsConfig({ muse: { maxDmPerDay: 0 } });
  // An older page flips the switch by sending the whole section back.
  expect((await call('POST', '/agent/special/config', { muse: { ...loadSpecialAgentsConfig().muse, enabled: false } })).status).toBe(200);
  expect(loadSpecialAgentsConfig().muse.enabled).toBe(false);
  saveSpecialAgentsConfig({ muse: { enabled: true } });

  const view = (await call('GET', '/agent/special/config')).json;
  expect(view.museControl).toEqual({ unreadable: false, fields: ['heartbeat', 'cache', 'activeHours', 'model'], settings: cloud });
  expect(view.config.muse.heartbeatMinutes).toBe(120);
  expect((await call('GET', '/agent/special/config', undefined, { 'x-forsion-remote': 'tunnel' })).json.museControl).toBeUndefined();
});

it('the route is for this computer only', async () => {
  vi.stubEnv('TANGU_REMOTE_MARK_SECRET', 'per-boot');
  const remote = { 'x-forsion-remote': 'tunnel' }, host = { 'x-forsion-host-mark': 'per-boot' };
  // The page and Muse hold the engine token. That alone cannot release the account or push the revision out of reach.
  for (const mark of [{}, { 'x-forsion-host-mark': 'x' }] as Record<string, string>[])
    expect((await call('POST', '/agent/special/muse/control', { ownerNamespace: A, envelope: release(999) }, mark)).status).toBe(403);
  expect((await call('POST', '/agent/special/muse/control', { ownerNamespace: A, envelope: env(1) }, { ...remote, ...host })).status).toBe(403);
  expect((await call('GET', '/agent/special/muse/control', undefined, { ...remote, ...host })).status).toBe(403);
  expect((await call('GET', '/agent/special/muse/control')).status).toBe(403);
  expect(readMuseControl().state).toBe('none');
  expect((await call('POST', '/agent/special/muse/control', { ownerNamespace: B, envelope: env(1) }, host)).json).toEqual({ result: { ok: false, reason: 'account' } });
  expect((await call('POST', '/agent/special/muse/control', { ownerNamespace: A, envelope: env(1) }, host)).json).toEqual({ result: { ok: true, changed: true } });
  expect((await call('GET', '/agent/special/muse/control', undefined, host)).json.control).toEqual({
    v: 1, account: A, state: 'managed', revision: 1, reason: null,
    effective: { heartbeat: { mode: 'cloud' }, cache: { mode: 'cloud' }, activeHours: 'all', model: { source: 'cloud-background', id: 'admin-bg' } },
    local: { heartbeat: { mode: 'fixed', minutes: 120 }, cache: { mode: 'manual', minutes: 45 }, activeHours: { start: 9, end: 21 }, model: { source: 'explicit', id: 'own' } },
  });
});

it('the managed model skips both local picks and never falls back to one', async () => {
  const { saveSection } = await import('../core/config.js');
  saveSection('models', { background: 'local-bg' });
  expect(await resolveBackgroundModelId('')).toBe('local-bg');
  applyMuseControl(A, env(1));
  expect(await resolveBackgroundModelId(effectiveMuseConfig().modelId)).toBe('admin-bg');
  direct = 'admin-bg'; // the user's own key under the same ID would be used first
  expect(await resolveBackgroundModelId(effectiveMuseConfig().modelId)).toBe('');
  direct = '';
  bg = ''; __resetBackgroundSlotCacheForTests();
  expect(await resolveBackgroundModelId(effectiveMuseConfig().modelId)).toBe('');
  expect((await museControlSnapshot()).reason).toBe('model');
  saveSection('models', {});
});

it('a queued fixed heartbeat is dropped when the account or the managed settings change before it starts', async () => {
  const { fixedStillAllowed } = await import('./museHeartbeat.js');
  applyMuseControl(A, env(1, { heartbeat: { mode: 'fixed', minutes: 60 }, activeHours: 'all' }));
  const queued = { owner: A, control: `${A}:1` };
  expect(fixedStillAllowed(60, queued)).toBe(true);
  owner = B;
  saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 60, activeHours: null } });
  expect(fixedStillAllowed(60, queued)).toBe(false);
  owner = A;
  applyMuseControl(A, env(2, { heartbeat: { mode: 'fixed', minutes: 60 }, activeHours: 'all', model: 'cloud-background' }));
  expect(fixedStillAllowed(60, queued)).toBe(false);
  const hour = new Date().getHours();
  applyMuseControl(A, env(3, { heartbeat: { mode: 'fixed', minutes: 60 }, activeHours: { start: (hour + 2) % 24, end: (hour + 3) % 24 } }));
  expect(fixedStillAllowed(60, { owner: A, control: `${A}:3` })).toBe(false);
  applyMuseControl(A, env(4, { heartbeat: { mode: 'fixed', minutes: 60 }, activeHours: 'all' }));
  expect(fixedStillAllowed(60, { owner: A })).toBe(false); // queued before this account was managed
  expect(fixedStillAllowed(60, { owner: A, control: `${A}:4` })).toBe(true);
  state((s) => setProtection(s, { key: 'paused', value: true } as any));
  expect(fixedStillAllowed(60, { owner: A, control: `${A}:4` })).toBe(false);
  state((s) => setProtection(s, { key: 'paused', value: false } as any));
});

it('finishing the first run leaves the user\'s own values alone while they are managed', async () => {
  const { completeFirstHeartbeat } = await import('./specialAgentsConfig.js');
  const { updateSection } = await import('../core/config.js');
  updateSection('specialAgents', (sec: any) => ({ ...sec, muse: { ...sec.muse, heartbeatFirstRun: true, cacheMode: 'off', cacheKeepalive: false } }));
  applyMuseControl(A, env(1));
  saveSpecialAgentsConfig({ muse: { ...loadSpecialAgentsConfig().muse } }); // an older page sending everything back
  expect(loadSpecialAgentsConfig().muse.heartbeatFirstRun).toBe(true);
  const before = configText();
  completeFirstHeartbeat(A);
  expect(configText()).toBe(before);
  applyMuseControl(A, env(2, { heartbeat: { mode: 'off' }, cache: { mode: 'off' } }));
  applyMuseControl(A, env(3, { cache: { mode: 'off' } }));
  completeFirstHeartbeat(A);
  expect(loadSpecialAgentsConfig().muse).toMatchObject({ heartbeatMode: 'cloud', cacheMode: 'off' });
});

it('a cloud heartbeat runs only with a permit; Muse off or paused starts nothing', async () => {
  applyMuseControl(A, env(1));
  saveSpecialAgentsConfig({ muse: { enabled: false } });
  threeHoursLater();
  await __museTickForTests();
  expect([runs(), posts]).toEqual([0, []]);
  expect((await museControlSnapshot()).reason).toBe('muse-off');
  expect(loadSpecialAgentsConfig().muse.enabled).toBe(false);

  saveSpecialAgentsConfig({ muse: { enabled: true } });
  state((s) => setProtection(s, { key: 'paused', value: true } as any));
  await __museTickForTests();
  expect(runs()).toBe(0);
  expect((await museControlSnapshot()).reason).toBe('muse-off');
  state((s) => setProtection(s, { key: 'paused', value: false } as any));

  advice = { active: false, reason: 'model' };
  (await import('./museHeartbeat.js')).resetHeartbeat();
  await __museTickForTests();
  expect(runs()).toBe(0);
  expect((await museControlSnapshot()).reason).toBe('model');

  advice = {};
  (await import('./museHeartbeat.js')).resetHeartbeat();
  posts.length = 0;
  await __museTickForTests();
  expect(posts.slice(0, 2)).toEqual(['advice', 'start']);
  expect(runs()).toBe(1);
  expect(db.prepare('SELECT model_id FROM agent_runs').get().model_id).toBe('admin-bg');
  await vi.waitFor(() => expect(db.prepare('SELECT status FROM agent_runs').get().status).toBe('done'), { timeout: 6000 });
}, 20_000);

it('an unreadable layer stops timed heartbeats instead of running on the user\'s values', async () => {
  saveSpecialAgentsConfig({ muse: { activeHours: null } });
  applyMuseControl(A, env(1));
  writeFileSync(layerFile(), '');
  const n = runs();
  threeHoursLater();
  await __museTickForTests();
  expect(runs()).toBe(n);
  expect(await museControlSnapshot()).toMatchObject({ state: 'unreadable', revision: null, reason: 'read-failed' });
  expect(() => saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 60 } })).toThrow(MuseControlled);

  // The next envelope for this account replaces the broken file and keeps a copy of it.
  expect(applyMuseControl(A, release(20))).toEqual({ ok: true, changed: true });
  expect(readdirSync(join(home, 'muse-control', 'config-backup'))).toHaveLength(1);
  // Same clock, same user settings: without the broken layer the fixed heartbeat is due and runs.
  await __museTickForTests();
  expect(runs()).toBe(n + 1);
}, 20_000);
