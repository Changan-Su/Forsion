/**
 * 视频单子(services/videoTickets.ts)。单子由 generate_video 写,拍不拍由用户在这里点。
 *   GET  /agent/sessions/:id/video-tickets          → { tickets, models, canShoot }
 *   POST /agent/video-tickets/:id/quote  { prompt?, params? } → { ticket, quote }  改动先存下再报价;不带改动 = 只重新报价
 *   POST /agent/video-tickets/:id/shoot  { rev, quote_id }    → { ticket, quote? }  唯一会花钱的一条
 *   POST /agent/video-tickets/:id/cancel | dismiss | reopen   → { ticket }
 *   POST /agent/video-tickets/:id/derive { kind, last_frame? } → { ticket }
 *   GET  /agent/video-tickets/:id/frames/:slot、/clips/:index  → 图 / 视频字节
 *
 * 能改、能开拍的:本机,以及登录了同一个账号的远端(隧道 / 点对点,头由本机的转发层盖章)。局域网配对的设备、没盖章的、
 * 委托管理员只能看。
 */
import { Router, type Response, type NextFunction } from 'express';
import { authMiddleware, type AuthRequest } from '../core/http.js';
import { query } from '../core/db.js';
import type { VideoParams, VideoTicketList } from '../contracts/videoTickets.js';
import { deps } from '../seams/runtime.js';
import { VideoRefusedError } from '../seams/cloudBrain.js';
import { LlmError } from '../core/types.js';
import { parseRemoteOrigin, remoteRole } from '../services/remoteOrigin.js';
import { deriveTicket, dismissTicket, editTicket, listTickets, reopenTicket, shootTicket, stopWaiting, ticketClipFile, ticketFrame, ticketView, VideoTicketError } from '../services/videoTickets.js';

const router = Router();

export function maySpend(headers: AuthRequest['headers']): boolean {
  const remote = parseRemoteOrigin(headers);
  if (!remote) return true;
  return remote.marked && (remote.via === 'tunnel' || remote.via === 'p2p') && !remoteRole(headers);
}
const owner = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (maySpend(req.headers)) return next();
  res.status(403).json({ code: 'view_only', error: 'view_only', detail: 'Sign in to the same Forsion account on this device to change or start a video.' });
};
const answer = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try { const body = await fn(req, res); if (!res.headersSent) res.json(body); }
  catch (error: any) {
    if (res.headersSent) return;
    if (error instanceof VideoTicketError) return void res.status(error.status).json({ code: error.code, error: error.code, detail: error.message });
    if (error instanceof VideoRefusedError) return void res.status(409).json({ code: error.code, error: error.code, detail: error.message, ...(error.quote ? { quote: error.quote } : {}) });
    const offline = error instanceof LlmError || error?.name === 'TimeoutError' || error instanceof TypeError; // fetch 连不上抛 TypeError
    const code = offline ? 'unreachable' : 'failed';
    res.status(offline ? 502 : 500).json({ code, error: code, detail: error?.message || 'video request failed' });
  }
};
const me = (req: AuthRequest) => req.user!.userId;

router.get('/agent/sessions/:id/video-tickets', authMiddleware, answer(async (req, res): Promise<VideoTicketList | void> => {
  const [own] = await query<any[]>(`SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?`, [req.params.id, me(req)]);
  if (!own) return void res.status(404).json({ detail: 'Session not found', error: 'session_not_found' });
  const rows = deps().brain.videos ? await listTickets(me(req), req.params.id) : [];
  const models = rows.length ? (await deps().brain.videos!.models().catch(() => null))?.models ?? [] : [];
  return { tickets: rows.map((r) => ticketView(r, req.params.id)), models, canShoot: maySpend(req.headers) };
}));

const PARAM_TYPES: Record<string, string> = { model: 'string', duration: 'number', ratio: 'string', resolution: 'string', count: 'number', audio: 'boolean' };
router.post('/agent/video-tickets/:id/quote', authMiddleware, owner, answer(async (req) => {
  const body = req.body || {};
  const params = Object.fromEntries(Object.entries(body.params && typeof body.params === 'object' ? body.params : {}).filter(([k, v]) => typeof v === PARAM_TYPES[k])) as Partial<VideoParams>;
  const { row, quote } = await editTicket(me(req), req.params.id, { params, ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}) });
  return { ticket: ticketView(row), quote };
}));
router.post('/agent/video-tickets/:id/shoot', authMiddleware, owner, answer(async (req) => {
  const { rev, quote_id: quoteId } = req.body || {};
  if (!Number.isInteger(rev) || !(quoteId === null || typeof quoteId === 'string')) throw new VideoTicketError(400, 'bad_request', 'rev and quote_id are required.');
  const { row, quote } = await shootTicket(me(req), req.params.id, { rev, quoteId });
  return { ticket: ticketView(row), ...(quote ? { quote } : {}) };
}));
router.post('/agent/video-tickets/:id/cancel', authMiddleware, owner, answer(async (req) => ({ ticket: ticketView(await stopWaiting(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/dismiss', authMiddleware, owner, answer(async (req) => ({ ticket: ticketView(await dismissTicket(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/reopen', authMiddleware, owner, answer(async (req) => ({ ticket: ticketView(await reopenTicket(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/derive', authMiddleware, owner, answer(async (req) => {
  const { kind, last_frame: lastFrame } = req.body || {};
  if (kind !== 'again' && kind !== 'edit' && kind !== 'next') throw new VideoTicketError(400, 'bad_request', 'kind must be again, edit or next.');
  return { ticket: ticketView(await deriveTicket(me(req), req.params.id, kind, typeof lastFrame === 'string' ? lastFrame : undefined)) };
}));

router.get('/agent/video-tickets/:id/frames/:slot', authMiddleware, answer(async (req, res) => {
  const { slot } = req.params;
  if (slot !== 'first' && slot !== 'last') throw new VideoTicketError(400, 'bad_request', 'The frame must be first or last.');
  const { mime, bytes } = await ticketFrame(me(req), req.params.id, slot);
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(bytes);
}));
router.get('/agent/video-tickets/:id/clips/:index', authMiddleware, answer(async (req, res) => {
  const file = await ticketClipFile(me(req), req.params.id, Number(req.params.index));
  await new Promise<void>((resolve, reject) => {
    res.sendFile(file.path, { dotfiles: 'allow', headers: { 'Content-Type': 'video/mp4' } }, (error) => (error ? reject(error) : resolve()));
  });
}));

export default router;
