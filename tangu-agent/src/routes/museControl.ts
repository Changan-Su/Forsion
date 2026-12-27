/**
 * Admin-managed Muse settings, for the desktop host only (Forsion Extend fetches the envelope, the host relays it here).
 *   GET  /agent/special/muse/control                              → { control } (services/museControlState.ts MuseControlSnapshot)
 *   POST /agent/special/muse/control { ownerNamespace, envelope } → { result }. `managed: false` in the envelope releases the account.
 * POST also needs the host's per-boot secret (x-forsion-host-mark), which pages, plugins and Muse itself do not have.
 * Remote origins are refused, whatever the tunnel's own route table says.
 */
import { Router, type Response } from 'express';
import { authMiddleware, sendInternalError, type AuthRequest } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { applyMuseControl, museControlSnapshot } from '../services/museControlState.js';
import { fromHost, parseRemoteOrigin } from '../services/remoteOrigin.js';

const router = Router();
function refused(req: AuthRequest, res: Response): boolean {
  if (parseRemoteOrigin(req.headers)) { res.status(403).json({ detail: 'Only on this computer' }); return true; }
  if (!deps().profile.capabilities.hostExec) { res.status(404).json({ detail: 'Local engine only' }); return true; }
  return false;
}

router.get('/agent/special/muse/control', authMiddleware, async (req: AuthRequest, res) => {
  if (refused(req, res)) return;
  try { res.set('Cache-Control', 'no-store').json({ control: await museControlSnapshot() }); }
  catch (e) { sendInternalError(res, e, 'Muse control unavailable'); }
});

router.post('/agent/special/muse/control', authMiddleware, async (req: AuthRequest, res) => {
  if (refused(req, res)) return;
  if (!fromHost(req.headers)) return void res.status(403).json({ detail: 'Only the desktop host can change this' });
  try { res.json({ result: applyMuseControl(req.body?.ownerNamespace, req.body?.envelope) }); }
  catch (e) { sendInternalError(res, e, 'Muse control failed'); }
});

export default router;
