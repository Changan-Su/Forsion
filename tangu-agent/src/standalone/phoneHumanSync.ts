import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { phoneHumanSyncEnabled, phoneHumanSyncInterval, setPhoneHumanSync, syncPhoneHumanWithinBudget, updatePhoneHumanSyncInterval } from '../services/agentFileSync.js';
import type { StandaloneConfig } from './config.js';
import { cloudCredential } from './tokenFile.js';

export function createPhoneHumanSync(cfg: StandaloneConfig) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const expected = digest(`Bearer ${cfg.localToken}`);
  const tokenSource = cloudCredential(cfg);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let policyRequest: AbortController | undefined;

  const refreshPolicy = async (): Promise<void> => {
    if (!cfg.cloudUrl || !phoneHumanSyncEnabled()) return;
    const token = typeof tokenSource === 'function' ? tokenSource() : tokenSource;
    if (!token) return;
    const controller = new AbortController();
    policyRequest = controller;
    try {
      const response = await fetch(`${cfg.cloudUrl.replace(/\/+$/, '')}/api/remotesync/sync/policy`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        redirect: 'error',
      });
      if (response.ok) {
        const policy = await response.json() as { penzorMinIntervalSeconds?: unknown } | null;
        updatePhoneHumanSyncInterval(policy?.penzorMinIntervalSeconds);
      }
    } catch { /* Keep the last valid policy when the server is older or unavailable. */ }
    finally { if (policyRequest === controller) policyRequest = undefined; }
  };

  const sync = () => syncPhoneHumanWithinBudget(cfg.userId);
  const tick = async (): Promise<void> => {
    await Promise.all([sync(), refreshPolicy()]);
    if (!stopped) {
      timer = setTimeout(() => void tick(), phoneHumanSyncInterval());
      timer.unref();
    }
  };

  const setPreference: RequestHandler = (req, res) => {
    if (!cfg.localToken || !timingSafeEqual(expected, digest(req.get('authorization') ?? ''))) {
      res.sendStatus(401);
      return;
    }
    const on = req.body?.on;
    if (typeof on !== 'boolean') { res.status(400).json({ detail: 'on must be a boolean' }); return; }
    const wasOn = phoneHumanSyncEnabled();
    setPhoneHumanSync(on);
    if (!on) policyRequest?.abort();
    if (on && !wasOn) void sync();
    res.sendStatus(204);
  };
  return {
    setPreference,
    ready: () => { if (!stopped) void tick(); },
    shutdown: (flush: boolean) => {
      stopped = true;
      clearTimeout(timer);
      policyRequest?.abort();
      if (!flush) setPhoneHumanSync(false);
      return flush ? sync() : Promise.resolve();
    },
  };
}
