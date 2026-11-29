import type { RequestHandler } from 'express';
import { parseOnlineVaultRef } from '../core/amadeusVault.js';
import { authMiddleware } from '../core/http.js';
import { validVaultFileId } from '../core/amadeusWorkProtocol.js';
import { amadeusWorkLifecycle, VAULT_SEAL_MAX_LEASE_MS } from '../services/amadeusWorkLifecycle.js';
import { hostSandboxBackend } from '../sandbox/hostSandbox.js';

export const amadeusSealRoute: RequestHandler[] = [authMiddleware, async (req, res) => {
  if (req.headers['x-forsion-remote'] !== undefined || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) {
    res.sendStatus(403);
    return;
  }
  const ref = parseOnlineVaultRef(req.body?.ref);
  const { id, leaseMs, expiresAt, outcome } = req.body ?? {};
  const action = req.params.action;
  if (!ref || !validVaultFileId(ref.vaultId) || !validVaultFileId(id) || !['seal', 'renew', 'unseal'].includes(String(action)) ||
      (action !== 'unseal' && (!Number.isSafeInteger(leaseMs) || leaseMs <= 0 || leaseMs > VAULT_SEAL_MAX_LEASE_MS ||
        !Number.isSafeInteger(expiresAt) || expiresAt > Date.now() + leaseMs)) ||
      (action === 'unseal' && outcome !== undefined && outcome !== 'cancelled' && outcome !== 'committed')) {
    res.sendStatus(400);
    return;
  }
  const work = amadeusWorkLifecycle();
  if (!work) {
    // An unmanaged standalone process never opens the desktop's online working copies.
    const unmanaged = !process.env.FORSION_AMADEUS_CONFIG?.trim();
    res.json(action === 'seal' ? unmanaged && expiresAt > Date.now()
      ? { state: 'sealed', receipts: [], uncertain: [] } : { state: 'unsupported' }
      : { ok: unmanaged });
    return;
  }
  try {
    if (action === 'renew') { res.json({ ok: work.renew(ref, id, expiresAt) }); return; }
    if (action === 'unseal') { res.json({ ok: work.unseal(ref, id, outcome ?? 'cancelled') }); return; }
    if (!hostSandboxBackend().available) { res.json({ state: 'unsupported' }); return; }
    res.json(await work.seal(ref, id, expiresAt));
  } catch {
    res.json(action === 'seal' ? { state: 'failed', reason: 'write-failed' } : { ok: false });
  }
}];
