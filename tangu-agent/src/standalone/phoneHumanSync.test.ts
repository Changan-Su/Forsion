import express from 'express';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPhoneHumanSync } from './phoneHumanSync.js';
import { phoneHumanSyncEnabled, setPhoneHumanSync, syncPhoneHumanWithinBudget, updatePhoneHumanSyncInterval } from '../services/agentFileSync.js';
import type { StandaloneConfig } from './config.js';

vi.mock('../services/agentFileSync.js', () => ({
  phoneHumanSyncEnabled: vi.fn(() => false),
  phoneHumanSyncInterval: vi.fn(() => 60_000),
  setPhoneHumanSync: vi.fn(),
  syncPhoneHumanWithinBudget: vi.fn(async () => {}),
  updatePhoneHumanSyncInterval: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('phone human sync lifecycle', () => {
  const config = {
    localToken: 'phone-local-fixture', token: 'cloud-account-fixture', userId: 'phone',
    cloudUrl: 'https://phone-fixture.invalid',
  } as StandaloneConfig;

  it('allows only the phone local token and runs immediately when switched on', async () => {
    vi.mocked(phoneHumanSyncEnabled).mockReturnValue(false);
    const app = express();
    app.use(express.json());
    app.put('/agent/phone/human-sync', createPhoneHumanSync(config).setPreference);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (typeof address !== 'object' || !address) throw new Error('missing test port');
      const update = (credential: string, on: unknown) => fetch(`http://127.0.0.1:${address.port}/agent/phone/human-sync`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ on }),
      });
      expect((await update(config.token, true)).status).toBe(401);
      expect((await update(config.localToken!, 'true')).status).toBe(400);
      expect(setPhoneHumanSync).not.toHaveBeenCalled();
      expect((await update(config.localToken!, true)).status).toBe(204);
      expect(setPhoneHumanSync).toHaveBeenCalledWith(true);
      expect(syncPhoneHumanWithinBudget).toHaveBeenCalledWith('phone');
      expect((await update(config.localToken!, false)).status).toBe(204);
      expect(setPhoneHumanSync).toHaveBeenLastCalledWith(false);
      expect(syncPhoneHumanWithinBudget).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('starts background sync after readiness and reads the minimum interval from the account policy', async () => {
    vi.mocked(phoneHumanSyncEnabled).mockReturnValue(true);
    const fetchPolicy = vi.fn(async () => Response.json({ penzorMinIntervalSeconds: 95 }));
    vi.stubGlobal('fetch', fetchPolicy);
    const lifecycle = createPhoneHumanSync(config);
    expect(syncPhoneHumanWithinBudget).not.toHaveBeenCalled();
    lifecycle.ready();
    await vi.waitFor(() => expect(updatePhoneHumanSyncInterval).toHaveBeenCalledWith(95));
    expect(fetchPolicy).toHaveBeenCalledWith('https://phone-fixture.invalid/api/remotesync/sync/policy',
      expect.objectContaining({ headers: { Authorization: 'Bearer cloud-account-fixture' } }));
    expect(syncPhoneHumanWithinBudget).toHaveBeenCalledTimes(1);
    await lifecycle.shutdown(true);
    expect(syncPhoneHumanWithinBudget).toHaveBeenCalledTimes(2);
  });
});
