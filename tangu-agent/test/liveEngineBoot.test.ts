import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootWithLiveModel } from '../scripts/lib/live-engine-boot.mjs';
import { CODEX_MODELS_CLIENT_VERSION, loadOAuthDirectProviders, OAUTH_PROVIDERS } from '../src/llm/providerOAuth.js';
import { createProviderRegistry } from '../src/llm/providerRegistry.js';
import { createMultiBrain } from '../src/adapters/standalone/multiBrain.js';
import { createHttpBrain } from '../src/adapters/standalone/httpBrain.js';

const modelId = 'codex/gpt-6-luna';
let isolated: string;
let authPath: string;
let authLink: string;

beforeEach(() => {
  isolated = mkdtempSync(join(tmpdir(), 'tangu-live-engine-boot-'));
  const home = join(isolated, 'tangu');
  mkdirSync(home);
  vi.stubEnv('TANGU_HOME', home);
  authPath = join(isolated, 'fixture-auth.json');
  authLink = join(isolated, 'provider-auth.json');
  writeFileSync(authPath, JSON.stringify({
    codex: {
      access_token: 'fixture',
      baseUrl: OAUTH_PROVIDERS.codex.baseUrl,
      modelIds: ['gpt-6-luna'],
      modelIdsAt: Date.now(),
      modelIdsClientVersion: CODEX_MODELS_CLIENT_VERSION,
      fastTiers: {},
    },
  }), { mode: 0o600 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(isolated, { recursive: true, force: true });
});

describe('Live engine boot', () => {
  it('loads the direct model on both boots and drops the credential link after each preflight', async () => {
    const requests = vi.fn(async () => Response.json({ detail: 'Fixture route not found' }, { status: 404 }));
    vi.stubGlobal('fetch', requests);
    const cloud = createHttpBrain({ cloudUrl: 'http://fixture.invalid', token: 'fixture' });
    for (const pid of [1, 2]) {
      let providers: Awaited<ReturnType<typeof loadOAuthDirectProviders>> = [];
      await expect(bootWithLiveModel({
        authPath, authLink, modelId, directOnly: true,
        async launch() {
          expect(lstatSync(authLink).isSymbolicLink()).toBe(true);
          providers = await loadOAuthDirectProviders();
          return { pid };
        },
        async listModels() {
          return providers.flatMap(provider => provider.modelIds?.map(id => ({
            id: `${provider.providerId}/${id}`, source: 'direct',
          })) ?? []);
        },
      })).resolves.toEqual({ pid });
      expect(existsSync(authLink)).toBe(false);
      const brain = createMultiBrain(cloud, createProviderRegistry(providers));
      expect((await brain.llm.resolveModelAndKey(modelId)).apiModelId).toBe('gpt-6-luna');
    }
    expect(requests).not.toHaveBeenCalled();
  });

  it('rejects a hosted model with the same id when the fixture requires direct routing', async () => {
    await expect(bootWithLiveModel({
      authPath, authLink, modelId, directOnly: true,
      launch: async () => ({ ok: true }),
      listModels: async () => [{ id: modelId, source: 'forsion' }],
    })).rejects.toThrow(`did not load ${modelId} as a direct model`);
    expect(existsSync(authLink)).toBe(false);
  });

  it('removes the credential link when the engine fails to start', async () => {
    const listModels = vi.fn();
    await expect(bootWithLiveModel({
      authPath, authLink, modelId,
      launch: async () => { throw new Error('Engine startup failed'); },
      listModels,
    })).rejects.toThrow('Engine startup failed');
    expect(listModels).not.toHaveBeenCalled();
    expect(existsSync(authLink)).toBe(false);
  });

  it('allows hosted models for scenarios without a direct-model requirement', async () => {
    await expect(bootWithLiveModel({
      authPath, authLink, modelId,
      launch: async () => ({ ok: true }),
      listModels: async () => [{ id: modelId, source: 'forsion' }],
    })).resolves.toEqual({ ok: true });
    expect(existsSync(authLink)).toBe(false);
  });
});
