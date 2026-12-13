import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { buildSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import type { Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimHumanCutover, agentSyncDefault, cloudAccountScope, contentSyncOwnerState, contentSyncOwnership, registerAgentSyncIdentity, setAgentSyncDefault, setContentSyncOwnership } from '../services/cloudSyncAccount.js';
import { agentsDir } from '../core/tanguHome.js';
import type { AgentFilesBrain } from '../seams/cloudBrain.js';

const state = vi.hoisted(() => ({ hostExec: true, brain: {} as AgentFilesBrain, mirror: vi.fn(async () => {}), mark: vi.fn(() => {}), drain: vi.fn(async (_scope: string, _ms: number) => ({ drained: true, uncertain: [] as string[] })) }));
vi.mock('../core/http.js', () => ({
  authMiddleware: (req: express.Request & { user?: { userId: string } }, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'local' }; next();
  },
}));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ profile: { capabilities: { hostExec: state.hostExec } }, brain: { agentFiles: state.brain } }),
}));
vi.mock('../agents/humanFolder.js', () => ({ mirrorLegacyHuman: state.mirror, markHumanLibrary: state.mark }));
vi.mock('../services/agentFileSync.js', () => ({ drainHumanSync: state.drain }));
vi.mock('../services/memorySyncService.js', () => ({ syncNow: vi.fn(), getSyncStatus: vi.fn() }));
vi.mock('../agents/agentRegistry.js', () => ({}));
const { default: router } = await import('./memory.js');

const origin = 'http://127.0.0.1:9/cloud';
const alpha = cloudAccountScope(origin, 'alpha');
const beta = cloudAccountScope(origin, 'beta');
let url: string, server: Server, home: string;
const token = (id: string) => `header.${Buffer.from(JSON.stringify({ userId: id })).toString('base64url')}.signature`;
let currentToken = '';
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing fixture listener');
  url = `http://127.0.0.1:${address.port}/agent/sync/content-owner`;
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
});
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'forsion-content-owner-'));
  vi.stubEnv('TANGU_HOME', home);
  state.brain = {} as AgentFilesBrain;
  state.hostExec = true; state.mark.mockReset(); state.drain.mockClear();
  state.mirror.mockClear();
  currentToken = token('alpha');
  registerAgentSyncIdentity(state.brain, origin + '/', () => currentToken);
  setAgentSyncDefault(alpha, true);
  setAgentSyncDefault(beta, true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const put = (body: Record<string, unknown>) => fetch(url, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

it('rejects an old account claim when the engine now resolves a different cloud account', async () => {
  currentToken = token('beta');
  const response = await put({ enabled: true, expectedAccount: origin + '::alpha' });
  expect(response.status).toBe(409);
  expect(agentSyncDefault(alpha)).toBe(true);
  expect(agentSyncDefault(beta)).toBe(true);
  expect(state.mirror).not.toHaveBeenCalled();
});

it('claims only the matching account and retains compatibility with an old desktop request', async () => {
  const response = await put({ enabled: true, expectedAccount: origin + '::alpha' });
  expect(response.status).toBe(200);
  expect(agentSyncDefault(alpha)).toBe(false);
  expect(agentSyncDefault(beta)).toBe(true);
  currentToken = token('beta');
  expect((await put({ enabled: true })).status).toBe(200);
  expect(agentSyncDefault(beta)).toBe(false);
  expect(state.mirror).toHaveBeenCalledTimes(2);
});

const call = (method: string, path: string, body?: Record<string, unknown>) => fetch(url.replace('/agent/sync/content-owner', path), {
  method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
});

it('GET reads both bits back; the new body changes only the bit it names; the old body still changes both', async () => {
  expect(await (await call('GET', '/agent/sync/content-owner')).json()).toEqual({ human: false, agents: false });
  expect((await put({ human: true, expectedAccount: origin + '::alpha' })).status).toBe(200);
  expect(await (await call('GET', '/agent/sync/content-owner')).json()).toEqual({ human: true, agents: false });
  expect(agentSyncDefault(alpha)).toBe(false);
  expect((await put({ agents: true })).status).toBe(200);
  expect((await put({ human: false })).status).toBe(200);
  expect(contentSyncOwnership(alpha)).toEqual({ human: false, agents: true });
  expect(agentSyncDefault(alpha)).toBe(true); // human 还给引擎:总闸的同意照旧有效
  expect((await put({ enabled: false })).status).toBe(200);
  expect(contentSyncOwnership(alpha)).toEqual({ human: false, agents: false });
  expect((await put({ enabled: true, human: false })).status).toBe(400);
  expect((await put({})).status).toBe(400);
  expect(contentSyncOwnership(beta)).toEqual({ human: false, agents: false });
});

it('GET refuses a stale account and does not report a corrupt owner file as "nobody owns it"', async () => {
  expect((await call('GET', '/agent/sync/content-owner?expectedAccount=' + encodeURIComponent(origin + '::beta'))).status).toBe(409);
  writeFileSync(join(agentsDir(), '.cloudsync-default.json'), '{"accounts":');
  expect((await call('GET', '/agent/sync/content-owner')).status).toBe(500);
  expect((await put({ human: true })).status).toBe(500);
  expect(readFileSync(join(agentsDir(), '.cloudsync-default.json'), 'utf8')).toBe('{"accounts":');
});

it('a wrongly typed owner bit is unreadable, never read as "the engine owns human/"', async () => {
  for (const entry of [{ contentOwns: { human: 'true', agents: false } }, { contentOwns: { human: 1 } }, { contentOwns: 'content' }, { owner: 5 }, 'x']) {
    const body = JSON.stringify({ accounts: { [alpha]: entry } });
    writeFileSync(join(agentsDir(), '.cloudsync-default.json'), body);
    expect(() => contentSyncOwnership(alpha), JSON.stringify(entry)).toThrow('malformed');
    expect((await call('GET', '/agent/sync/content-owner')).status).toBe(500);
    expect(readFileSync(join(agentsDir(), '.cloudsync-default.json'), 'utf8')).toBe(body);
  }
});

it('GET content-owner/state returns the live bits and owner revision; stale account 409, corrupt file 500 (never revision 0)', async () => {
  const ownerState = async () => (await call('GET', '/agent/sync/content-owner/state?expectedAccount=' + encodeURIComponent(origin + '::alpha'))).json();
  const before = contentSyncOwnerState(alpha).revision;
  expect(await ownerState()).toEqual({ ok: true, human: false, agents: false, revision: before });
  expect((await put({ human: true })).status).toBe(200);
  const after = await ownerState();
  expect(after).toMatchObject({ ok: true, human: true, agents: false });
  expect(after.revision).toBe(contentSyncOwnerState(alpha).revision);
  expect(after.revision).toBe(before + 1);
  expect(await (await call('GET', '/agent/sync/content-owner')).json()).toEqual({ human: true, agents: false }); // old read unchanged
  expect((await call('GET', '/agent/sync/content-owner/state?expectedAccount=' + encodeURIComponent(origin + '::beta'))).status).toBe(409);
  for (const invalid of [{ accounts: { [alpha]: { revision: 'x' } } }, { accounts: { [alpha]: { revision: -1 } } }, []]) {
    writeFileSync(join(agentsDir(), '.cloudsync-default.json'), JSON.stringify(invalid));
    expect((await call('GET', '/agent/sync/content-owner/state')).status).toBe(500);
  }
});

it('content-touched never writes the owner and mirrors human/ only while content owns it', async () => {
  const file = join(agentsDir(), '.cloudsync-default.json');
  const before = readFileSync(file, 'utf8');
  expect((await call('POST', '/agent/sync/content-touched', {})).status).toBe(200);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(state.mirror).not.toHaveBeenCalled();
  expect((await put({ human: true })).status).toBe(200);
  state.mirror.mockClear();
  const owned = readFileSync(file, 'utf8');
  expect((await call('POST', '/agent/sync/content-touched', {})).status).toBe(200);
  expect(readFileSync(file, 'utf8')).toBe(owned);
  expect(state.mirror).toHaveBeenCalledTimes(1);
});

it('the old body keeps the old file shape and the old answer: owner only, no contentOwns, {ok:true}', async () => {
  const file = join(agentsDir(), '.cloudsync-default.json');
  const on = await put({ enabled: true, expectedAccount: origin + '::alpha' });
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ ok: true });
  const entry = JSON.parse(readFileSync(file, 'utf8')).accounts[alpha];
  expect(entry).toMatchObject({ enabled: true, owner: 'content' });
  expect(entry).not.toHaveProperty('contentOwns');
  expect(contentSyncOwnership(alpha)).toEqual({ human: true, agents: true }); // 老文件读作两位
  const off = await put({ enabled: false });
  expect(await off.json()).toEqual({ ok: true });
  const after = JSON.parse(readFileSync(file, 'utf8')).accounts[alpha];
  expect(after).not.toHaveProperty('owner');
  expect(after).not.toHaveProperty('contentOwns');
});

it('a new-body change already on disk is not reported as failed when only the mirror step fails', async () => {
  state.mirror.mockRejectedValueOnce(new Error('mirror down'));
  const r = await put({ human: true });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ ok: true, human: true, agents: false });
  expect(contentSyncOwnership(alpha)).toEqual({ human: true, agents: false });
});

describe('card 3: POST human-handover (12-09)', () => {
  const file = () => join(agentsDir(), '.cloudsync-default.json');
  const revision = () => JSON.parse(readFileSync(file(), 'utf8')).accounts[alpha].revision as number;
  it('writes the Human library marker first, flips only the human bit, never mirrors, waits for the round and returns what it says', async () => {
    let bitAtMark: boolean | undefined;
    state.mark.mockImplementation(() => { bitAtMark = contentSyncOwnership(alpha).human; });
    state.drain.mockResolvedValueOnce({ drained: false, uncertain: ['human/WidgetData/w_1/data.db'] });
    const r = await call('POST', '/agent/sync/human-handover', { expectedAccount: origin + '::alpha' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, human: true, agents: false, drained: false, uncertain: ['human/WidgetData/w_1/data.db'] });
    expect(bitAtMark).toBe(false); // 先记标记,再翻位
    expect(state.mirror).not.toHaveBeenCalled();
    expect(state.drain).toHaveBeenCalledWith(alpha, 30_000);
    expect(contentSyncOwnership(beta)).toEqual({ human: false, agents: false });
  });
  it('writes again when human already belongs to the new sync (revision moves), and clamps the wait', async () => {
    expect((await call('POST', '/agent/sync/human-handover', {})).status).toBe(200);
    const first = revision();
    expect((await call('POST', '/agent/sync/human-handover', { waitMs: 999_999 })).status).toBe(200);
    expect(revision()).toBe(first + 1);
    expect(state.drain).toHaveBeenLastCalledWith(alpha, 120_000);
    await call('POST', '/agent/sync/human-handover', { waitMs: -5 });
    expect(state.drain).toHaveBeenLastCalledWith(alpha, 0);
  });
  it('refuses a stale account and a marker it cannot write, before touching the owner file', async () => {
    const before = readFileSync(file(), 'utf8');
    expect((await call('POST', '/agent/sync/human-handover', { expectedAccount: origin + '::beta' })).status).toBe(409);
    state.mark.mockImplementation(() => { throw new Error('disk full'); });
    expect((await call('POST', '/agent/sync/human-handover', {})).status).toBe(500);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect(state.drain).not.toHaveBeenCalled();
  });
});

describe('cutover §C5: durable human handover keyed by txId (G1)', () => {
  const ownerFile = () => join(agentsDir(), '.cloudsync-default.json');
  const revision = () => JSON.parse(readFileSync(ownerFile(), 'utf8')).accounts[alpha].revision as number;
  const recordFile = () => join(agentsDir(), `.human-handover-${alpha}.json`);
  const record = (tx: string) => JSON.parse(readFileSync(recordFile(), 'utf8')).records[tx];
  const TX = 'tx-0001-aaaa', TX2 = 'tx-0002-bbbb';
  const begin = (body: Record<string, unknown> = {}) => call('POST', '/agent/sync/human-handover', { txId: TX, expectedAccount: origin + '::alpha', ...body });

  it('flips once: a same-txId retry neither rewrites the owner bit nor re-marks the library, and returns the stored drain', async () => {
    const before = revision();
    const r = await begin({ expectedOwnerRevision: before });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, txId: TX, state: 'drained', drained: true, uncertain: ['human/'], widened: true }); // no ticket ledger yet: widened
    expect(body.handover.drain.uncertain).toEqual([{ path: 'human/', prefix: true, sources: ['untracked-history'] }]);
    expect(revision()).toBe(before + 1);
    expect(record(TX)).toMatchObject({ state: 'drained', ownerRevisionBefore: before, flip: { ownerRevision: before + 1 } });
    const again = await begin({ expectedOwnerRevision: before });
    expect(again.status).toBe(200);
    expect((await again.json()).handover).toEqual(body.handover);
    expect(revision()).toBe(before + 1);
    expect(state.mark).toHaveBeenCalledTimes(1);
    expect(state.drain).toHaveBeenCalledTimes(1);
  });

  it('rejects an owner revision changed while the Human marker was waiting', async () => {
    const before = revision();
    state.mark.mockImplementationOnce(async () => {
      await Promise.resolve();
      setContentSyncOwnership(alpha, { agents: true });
    });
    const response = await begin({ expectedOwnerRevision: before });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ detail: 'owner_revision_conflict', ownerRevision: before + 1 });
    expect(contentSyncOwnerState(alpha)).toEqual({ human: false, agents: true, revision: before + 1 });
    expect(record(TX)).toBeUndefined();
    expect(state.drain).not.toHaveBeenCalled();
    expect((await begin({ expectedOwnerRevision: before + 1 })).status).toBe(200);
  });

  it('release-drain preserves owner bits and durably blocks another process from flipping them', async () => {
    const releaseDrain = (expectedOwnerRevision: number) => call('POST', '/agent/sync/human-handover/release-drain', {
      txId: TX, expectedAccount: origin + '::alpha', expectedOwnerRevision,
    });
    expect((await releaseDrain(revision())).status).toBe(409);
    expect(state.drain).not.toHaveBeenCalled();
    setContentSyncOwnership(alpha, { human: true });
    const live = revision();
    const frozen = contentSyncOwnerState(alpha);
    expect((await releaseDrain(live - 1)).status).toBe(409);
    const response = await releaseDrain(live);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ txId: TX, state: 'drained', drained: true });
    expect(contentSyncOwnerState(alpha)).toEqual(frozen);
    expect(existsSync(recordFile())).toBe(false);
    expect(state.mark).not.toHaveBeenCalled();
    const peerCode = buildSync({ platform: 'node', format: 'esm', bundle: true, packages: 'external', write: false,
      stdin: { resolveDir: process.cwd(), contents: `
      import { setContentSyncOwnership, setContentSyncOwner } from './src/services/cloudSyncAccount.ts';
      for (const change of [() => setContentSyncOwnership(process.argv[1], { human: false }), () => setContentSyncOwner(process.argv[1], false)]) {
        try { change(); process.exit(2); } catch (e) { if (e.message !== 'Human cutover is fenced') throw e; }
      }
    ` } }).outputFiles[0].text;
    const peer = spawnSync(process.execPath, ['--input-type=module', '-e', peerCode, alpha], { encoding: 'utf8' });
    expect(peer.status, peer.stderr).toBe(0);
    expect((await put({ enabled: false })).status).toBe(500);
    expect(contentSyncOwnerState(alpha)).toEqual(frozen);
    state.drain.mockImplementationOnce(async () => {
      setContentSyncOwnership(alpha, { agents: true });
      return { drained: true, uncertain: [] };
    });
    expect((await releaseDrain(live)).status).toBe(200);
    expect(contentSyncOwnerState(alpha)).toEqual({ human: true, agents: true, revision: live + 1 });
  });

  it('an unconfirmed drain is durable, blocks the bump, and is re-drained on retry; the bump is idempotent per txId', async () => {
    state.drain.mockResolvedValueOnce({ drained: false, uncertain: ['human/MEMORY.md'] });
    expect(await (await begin()).json()).toMatchObject({ state: 'drain-unconfirmed', drained: false });
    const commit = (generation: number) => call('POST', '/agent/sync/human-handover/commit', { txId: TX, generation, expectedAccount: origin + '::alpha' });
    const refused = await commit(7);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ detail: 'not_drained', state: 'drain-unconfirmed' });
    const rev = revision();
    const second = await (await begin()).json();
    expect(second).toMatchObject({ state: 'drained', drained: true });
    expect(second.uncertain).toContain('human/MEMORY.md'); // risk is monotone across attempts
    expect(second.handover.drain.attempts).toBe(2);
    expect(revision()).toBe(rev);
    expect(await (await commit(7)).json()).toMatchObject({ state: 'committed', handover: { bump: { generation: 7 } } });
    const at = record(TX).bump.at;
    expect((await commit(7)).status).toBe(200);
    expect(record(TX).bump.at).toBe(at);
    const other = await commit(8);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ detail: 'generation_conflict', generation: 7 });
    const read = await call('GET', `/agent/sync/human-handover/${TX}?expectedAccount=${encodeURIComponent(origin + '::alpha')}`);
    expect(await read.json()).toMatchObject({ state: 'committed', human: true, ownerRevision: rev, handover: { bump: { generation: 7 } } });
  });

  it('recovers a crash between the persisted intent and the recorded flip without flipping twice', async () => {
    const before = revision();
    writeFileSync(recordFile(), JSON.stringify({ version: 1, records: { [TX]: { version: 1, txId: TX, account: origin + '::alpha', state: 'intent', expectedOwnerRevision: null, ownerRevisionBefore: before, createdAt: 1, updatedAt: 1 } } }));
    expect(claimHumanCutover(alpha, before, { txId: TX, mode: 'flip' })).toBe(true); // the flip landed, the record did not
    const body = await (await begin()).json();
    expect(body).toMatchObject({ state: 'drained', handover: { flip: { ownerRevision: before + 1, recovered: true } } });
    expect(revision()).toBe(before + 1);
    expect(state.mark).toHaveBeenCalledTimes(1);
  });

  it('fails closed: stale owner revision, a second txId, unreadable tickets or record, unknown txId', async () => {
    const before = revision();
    const stale = await begin({ expectedOwnerRevision: before + 5 });
    expect(stale.status).toBe(409);
    expect(existsSync(recordFile())).toBe(false);
    state.drain.mockResolvedValueOnce({ drained: false, uncertain: [] });
    expect((await begin()).status).toBe(200);
    const busy = await call('POST', '/agent/sync/human-handover', { txId: TX2 });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ detail: 'handover_in_progress', txId: TX });
    writeFileSync(join(agentsDir(), `.human-write-tickets-${alpha}.json`), '{"version":1');
    expect((await begin()).status).toBe(500);
    expect(record(TX).state).toBe('drain-unconfirmed'); // never recorded as drained on an unreadable ledger
    expect((await call('GET', `/agent/sync/human-handover/${TX}`)).status).toBe(500);
    expect((await call('GET', '/agent/sync/human-handover/tx-unknown-1')).status).toBe(404);
    expect((await call('POST', '/agent/sync/human-handover', { txId: 'bad id' })).status).toBe(400);
    writeFileSync(recordFile(), '{');
    expect((await begin()).status).toBe(500);
  });
});
