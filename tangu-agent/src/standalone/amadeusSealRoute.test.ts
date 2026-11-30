import { afterEach, expect, it, vi } from 'vitest';
import { amadeusSealRoute } from './amadeusSealRoute.js';

const state = vi.hoisted(() => ({ work: undefined as any, auth: vi.fn(), sandbox: true }));
vi.mock('../core/http.js', () => ({ authMiddleware: state.auth }));
vi.mock('../services/amadeusWorkLifecycle.js', () => ({ amadeusWorkLifecycle: () => state.work, VAULT_SEAL_MAX_LEASE_MS: 60_000 }));
vi.mock('../sandbox/hostSandbox.js', () => ({ hostSandboxBackend: () => ({ available: state.sandbox }) }));

const ref = { kind: 'online', account: 'a'.repeat(64), name: 'Notes', vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/' };
const id = 'fixture-lease';

async function invoke(action: string, values = {}, headers = {}, address = '127.0.0.1') {
  const req = {
    params: { action }, headers, socket: { remoteAddress: address },
    body: { ref, id, leaseMs: 20_000, expiresAt: Date.now() + 19_000, ...values },
  };
  const res = { sendStatus: vi.fn(), json: vi.fn() };
  await amadeusSealRoute[1](req as never, res as never, vi.fn());
  return { req, res };
}

afterEach(() => { vi.unstubAllEnvs(); state.work = undefined; state.sandbox = true; });

it('requires the existing bearer middleware and rejects remote calls without acquiring a lease', async () => {
  expect(amadeusSealRoute[0]).toBe(state.auth);
  state.work = { seal: vi.fn() };
  expect((await invoke('seal', {}, { 'x-forsion-remote': 'tunnel' })).res.sendStatus).toHaveBeenCalledWith(403);
  expect((await invoke('seal', {}, {}, '192.0.2.1')).res.sendStatus).toHaveBeenCalledWith(403);
  expect(state.work.seal).not.toHaveBeenCalled();
});

it('only reports an empty inventory when the standalone process is unmanaged', async () => {
  vi.stubEnv('FORSION_AMADEUS_CONFIG', undefined);
  expect((await invoke('seal')).res.json).toHaveBeenCalledWith({ state: 'sealed', receipts: [], uncertain: [] });
  vi.stubEnv('FORSION_AMADEUS_CONFIG', '/unused/fixture-config.json');
  expect((await invoke('seal')).res.json).toHaveBeenCalledWith({ state: 'unsupported' });
});

it('validates deferred deadlines and scopes before handing the request to the lifecycle', async () => {
  state.work = { seal: vi.fn(async () => ({ state: 'busy' })), renew: vi.fn(() => true), unseal: vi.fn(() => true) };
  expect((await invoke('seal', { leaseMs: 60_001 })).res.sendStatus).toHaveBeenCalledWith(400);
  expect((await invoke('seal', { expiresAt: Date.now() + 25_000 })).res.sendStatus).toHaveBeenCalledWith(400);
  expect((await invoke('seal', { ref: { ...ref, prefix: 'Amadeus/../' } })).res.sendStatus).toHaveBeenCalledWith(400);
  expect(state.work.seal).not.toHaveBeenCalled();
  const seal = await invoke('seal');
  expect(state.work.seal).toHaveBeenCalledExactlyOnceWith(ref, id, seal.req.body.expiresAt);
  expect(seal.res.json).toHaveBeenCalledWith({ state: 'busy' });
  const renew = await invoke('renew');
  expect(state.work.renew).toHaveBeenCalledExactlyOnceWith(ref, id, renew.req.body.expiresAt);
  expect(renew.res.json).toHaveBeenCalledWith({ ok: true });
  expect((await invoke('unseal')).res.json).toHaveBeenCalledWith({ ok: true });
  expect(state.work.unseal).toHaveBeenCalledExactlyOnceWith(ref, id, 'cancelled');
  expect((await invoke('unseal', { outcome: 'committed' })).res.json).toHaveBeenCalledWith({ ok: true });
  expect(state.work.unseal).toHaveBeenLastCalledWith(ref, id, 'committed');
  expect((await invoke('unseal', { outcome: 'unknown' })).res.sendStatus).toHaveBeenCalledWith(400);
});

it('G4c review 8 keeps the library online if host commands cannot be sandboxed', async () => {
  state.sandbox = false;
  state.work = { seal: vi.fn(async () => ({ state: 'sealed', receipts: [], uncertain: [] })) };
  expect((await invoke('seal')).res.json).toHaveBeenCalledWith({ state: 'unsupported' });
  expect(state.work.seal).not.toHaveBeenCalled();
});
