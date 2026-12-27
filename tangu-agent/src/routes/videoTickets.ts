/**
 * 视频单子(services/videoTickets.ts)。单子由 generate_video 或插件(ctx.media)写,拍不拍由用户在这里点。
 *   GET  /agent/sessions/:id/video-tickets          → { tickets, models, canShoot, storyboard? }  分镜只给这台电脑上的界面
 *   POST /agent/video-tickets/:id/quote  { prompt?, params? } → { ticket, quote }  改动先存下再报价;不带改动 = 只重新报价
 *   POST /agent/video-tickets/:id/quote  { look: true }       → { ticket, quote | null }  只看价,单子不动
 *   POST /agent/video-tickets/:id/shoot  { rev, quote_id, permit? } → { ticket, quote? }  唯一会花钱的一条;桌面拉起的引擎另要一张开拍凭证(services/shootPermit.ts)
 *   POST /agent/video-tickets/:id/cancel | dismiss | reopen   → { ticket }
 *   POST /agent/video-tickets/:id/derive { kind, last_frame? } → { ticket }
 *   GET  /agent/video-tickets/:id/frames/:slot、/clips/:index  → 图 / 视频字节
 *   GET  /agent/video-models                          → { models, defaultModelId }
 *   POST /agent/video-quote { params, first_frame?, last_frame? } → { quote }  输入框参数行的价钱(first_frame / last_frame 是有没有图),什么都不建
 *   POST /agent/sessions/:id/video-tickets { plugins, prompt?, params?, first_frame?, last_frame? } → { ticket }  插件建单,什么都不拍
 *   POST /agent/sessions/:id/storyboard { plugins, change } → { storyboard }  改分镜的一步(services/storyboard.ts);对不上时 409 带最新的一份
 *   POST /agent/sessions/:id/storyboard { plugins, settle: true } → 文件不见了或读不懂就重新来(坏的那份改名留着);找到的是旧的一份就用它
 *   GET  /agent/sessions/:id/pictures?plugins=、/pictures/:picture → { batches } / 图片字节  插件看自己模式的对话里 Agent 画过的图,只读
 *
 * 替插件办事的请求带 plugins(它那个包里的引擎插件 id,桌面宿主填):只放行这些插件自己的模式的会话,见 forPlugin。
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
import { refuseShoot } from '../services/shootPermit.js';
import { decodeImage } from '../tools/builtin/imageEdit.js';
import { rawConfigOwnedBy, storedConfigForAdmission, UNREADABLE } from '../services/pluginModes.js';
import type { StoryboardChange } from '../contracts/storyboard.js';
import { changeStoryboard, joinDerived, listedStoryboard, settleStoryboard, StoryboardError } from '../services/storyboard.js';
import { listSessionPictures, sessionPictureFile } from '../services/sessionPictures.js';
import { createTicket, deriveTicket, dismissTicket, editTicket, getTicket, getTickets, listTickets, lookAtPrice, pickVideoModel, reopenTicket, shootTicket, stopWaiting, ticketClipFile, ticketFrame, ticketView, videosBrain, VideoTicketError, type TicketDraft } from '../services/videoTickets.js';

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
const refuse = (res: Response, error: any): void => {
  if (res.headersSent) return;
  if (error instanceof VideoTicketError) return void res.status(error.status).json({ code: error.code, error: error.code, detail: error.message, ...(error instanceof StoryboardError && error.latest ? { storyboard: error.latest } : {}) });
  if (error instanceof VideoRefusedError) return void res.status(409).json({ code: error.code, error: error.code, detail: error.message, ...(error.quote ? { quote: error.quote } : {}) });
  const offline = error instanceof LlmError || error?.name === 'TimeoutError' || error instanceof TypeError; // fetch 连不上抛 TypeError
  const code = offline ? 'unreachable' : 'failed';
  res.status(offline ? 502 : 500).json({ code, error: code, detail: error?.message || 'video request failed' });
};
const answer = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try { const body = await fn(req, res); if (!res.headersSent) res.json(body); } catch (error) { refuse(res, error); }
};
const me = (req: AuthRequest) => req.user!.userId;

/** 请求里写了替哪个插件办事就核一次:这条会话是不是它的模式。没写 = 宿主自己的界面,返回 false。 */
async function forPlugin(req: AuthRequest, sessionId: string | undefined): Promise<boolean> {
  const given = req.body?.plugins ?? req.query.plugins;
  if (given === undefined) return false;
  if (parseRemoteOrigin(req.headers)) throw new VideoTicketError(403, 'local_only', 'Plugins use videos only on the computer the chat runs on.');
  const plugins = (Array.isArray(given) ? given : String(given).split(',')).filter((x): x is string => typeof x === 'string' && !!x);
  const [row] = sessionId ? await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ? AND user_id = ?`, [sessionId, me(req)]) : [];
  if (!row || !rawConfigOwnedBy(row.agent_config, plugins)) throw new VideoTicketError(403, 'not_your_mode', 'A plugin can only use videos in chats of its own mode.');
  return true;
}
/** 同上,按单子摆在哪条对话里核。 */
const ticketForPlugin = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try { if ((req.body?.plugins ?? req.query.plugins) !== undefined) await forPlugin(req, (await getTicket(me(req), req.params.id))?.sessionId); } catch (error) { return refuse(res, error); }
  next();
};

router.get('/agent/video-models', authMiddleware, answer(async () => {
  const { models, defaultModelId } = await videosBrain().models();
  return { models, defaultModelId: pickVideoModel({ models, defaultModelId }) ?? null };
}));

router.post('/agent/video-quote', authMiddleware, owner, answer(async (req) => {
  const body = req.body || {};
  const params = paramsIn(body.params);
  const model = params.model ?? pickVideoModel(await videosBrain().models());
  if (!model) throw new VideoTicketError(409, 'no_model', 'No video model is available.');
  return { quote: await videosBrain().quote({ ...params, model, firstFrame: body.first_frame === true, lastFrame: body.last_frame === true }) };
}));

router.get('/agent/sessions/:id/video-tickets', authMiddleware, answer(async (req, res): Promise<VideoTicketList | void> => {
  const [own] = await query<any[]>(`SELECT id, agent_config FROM chat_sessions WHERE id = ? AND user_id = ?`, [req.params.id, me(req)]);
  if (!own) return void res.status(404).json({ detail: 'Session not found', error: 'session_not_found' });
  const plugin = await forPlugin(req, req.params.id);
  const storyboard = parseRemoteOrigin(req.headers) ? undefined : await listedStoryboard(me(req), req.params.id, own.agent_config);
  let rows = (deps().brain.videos ? await listTickets(me(req), req.params.id) : []).filter((r) => !plugin || r.sessionId === req.params.id);
  // 列表只取最近 200 张;分镜里更早的那些补上,不然镜头会说单子不在了
  const listed = new Set(rows.map((r) => r.id)), early = storyboard && 'shots' in storyboard ? storyboard.shots.flatMap((s) => s.cards).filter((id) => !listed.has(id)) : [];
  if (early.length && deps().brain.videos) rows = [...(await getTickets(me(req), early)).filter((r) => r.sessionId === req.params.id), ...rows];
  const models = rows.length ? (await deps().brain.videos!.models().catch(() => null))?.models ?? [] : [];
  return { tickets: rows.map((r) => ticketView(r, req.params.id)), models, canShoot: maySpend(req.headers), ...(storyboard ? { storyboard } : {}) };
}));

const PARAM_TYPES: Record<string, string> = { model: 'string', duration: 'number', ratio: 'string', resolution: 'string', count: 'number', audio: 'boolean' };
const paramsIn = (given: unknown) => Object.fromEntries(Object.entries(given && typeof given === 'object' ? given : {}).filter(([k, v]) => typeof v === PARAM_TYPES[k])) as Partial<VideoParams>;
/** 首尾帧:{ data: data URL, name } = 换成这张;null = 去掉;没写 = 不动。 */
function frameIn(given: any): TicketDraft['firstFrame'] | undefined {
  if (given === undefined || given === null) return given;
  if (typeof given?.data !== 'string') throw new VideoTicketError(400, 'bad_frame', 'A frame needs its picture as a data URL.');
  try { decodeImage(given.data); } catch (error) { throw new VideoTicketError(400, 'bad_frame', error instanceof Error ? error.message : String(error)); }
  return { url: given.data, name: typeof given.name === 'string' && given.name.trim() ? given.name.trim() : 'frame' };
}
const framesIn = (body: any): Pick<TicketDraft, 'firstFrame' | 'lastFrame'> => ({ firstFrame: frameIn(body.first_frame), lastFrame: frameIn(body.last_frame) });

router.post('/agent/sessions/:id/video-tickets', authMiddleware, owner, answer(async (req, res) => {
  const body = req.body || {};
  if (!await forPlugin(req, req.params.id)) throw new VideoTicketError(400, 'bad_request', 'plugins is required.');
  const [session] = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ? AND user_id = ?`, [req.params.id, me(req)]);
  const cfg = storedConfigForAdmission(session?.agent_config);
  if (!cfg || cfg === UNREADABLE) throw new VideoTicketError(409, 'session_unreadable', 'The settings of this chat cannot be read.');
  const { cwd } = cfg as { cwd?: unknown };
  const params = paramsIn(body.params);
  const model = params.model ?? pickVideoModel(await videosBrain().models());
  if (!model) throw new VideoTicketError(409, 'no_model', 'No video model is available.');
  const { row } = await createTicket({ userId: me(req), sessionId: req.params.id, sourceSessionId: req.params.id, cwd: typeof cwd === 'string' && cwd ? cwd : null },
    { prompt: typeof body.prompt === 'string' ? body.prompt : '', params: { ...params, model }, ...framesIn(body) });
  res.status(201);
  return { ticket: ticketView(row) };
}));
router.post('/agent/video-tickets/:id/quote', authMiddleware, owner, ticketForPlugin, answer(async (req) => {
  const body = req.body || {};
  if (body.look === true) { const { row, quote } = await lookAtPrice(me(req), req.params.id); return { ticket: ticketView(row), quote }; }
  const { row, quote } = await editTicket(me(req), req.params.id, { params: paramsIn(body.params), ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}), ...framesIn(body) });
  return { ticket: ticketView(row), quote };
}));
router.post('/agent/video-tickets/:id/shoot', authMiddleware, owner, answer(async (req) => {
  const { rev, quote_id: quoteId, permit } = req.body || {};
  if (!Number.isInteger(rev) || !(quoteId === null || typeof quoteId === 'string')) throw new VideoTicketError(400, 'bad_request', 'rev and quote_id are required.');
  const refusal = refuseShoot(req.headers, { id: req.params.id, rev, quoteId }, permit);
  if (refusal) {
    const now = await getTicket(me(req), req.params.id);
    if (now && now.state !== 'draft') return { ticket: ticketView(now) }; // 同一个请求重发时单子可能已经在拍、已经拍完:交回它现在的样子,别说没拍
    throw new VideoTicketError(403, refusal, refusal === 'app_outdated' ? 'Nothing was filmed: the Forsion app on the computer is too old to start videos. Update it there.' : 'Nothing was filmed: a video starts only when the user presses the button in Forsion.');
  }
  const { row, quote } = await shootTicket(me(req), req.params.id, { rev, quoteId });
  return { ticket: ticketView(row), ...(quote ? { quote } : {}) };
}));
router.post('/agent/video-tickets/:id/cancel', authMiddleware, owner, answer(async (req) => ({ ticket: ticketView(await stopWaiting(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/dismiss', authMiddleware, owner, ticketForPlugin, answer(async (req) => ({ ticket: ticketView(await dismissTicket(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/reopen', authMiddleware, owner, answer(async (req) => ({ ticket: ticketView(await reopenTicket(me(req), req.params.id)) })));
router.post('/agent/video-tickets/:id/derive', authMiddleware, owner, answer(async (req) => {
  const { kind, last_frame: lastFrame } = req.body || {};
  if (kind !== 'again' && kind !== 'edit' && kind !== 'next') throw new VideoTicketError(400, 'bad_request', 'kind must be again, edit or next.');
  const made = await deriveTicket(me(req), req.params.id, kind, typeof lastFrame === 'string' ? lastFrame : undefined);
  // 别的设备看不到分镜,但在那边点「再来一条」「接着拍」的是用户自己,新单子照样跟着源头进分镜
  // 源头在分镜里、新单子却没能排进去:别留一张游离的单子
  try { await joinDerived(me(req), req.params.id, made, kind); } catch (error) { await dismissTicket(me(req), made.id).catch(() => {}); throw error; }
  return { ticket: ticketView(made) };
}));

const text = (v: unknown): v is string => typeof v === 'string';
const absent = (v: unknown): v is undefined => v === undefined;
const filmIn = (v: any): boolean => !!v && typeof v === 'object' && ['model', 'ratio', 'resolution'].every((k) => absent(v[k]) || text(v[k]));
const CHANGES: { [K in StoryboardChange['do']]: (c: any) => boolean } = {
  add: (c) => (absent(c.name) || text(c.name)) && (absent(c.card) || text(c.card)) && (absent(c.cards) || (Array.isArray(c.cards) && c.cards.every(text))) && (absent(c.pick) || (text(c.pick) && (text(c.card) || !!c.cards?.length))) && (absent(c.after) || c.after === null || text(c.after)),
  rename: (c) => text(c.shot) && text(c.name) && text(c.was),
  move: (c) => text(c.shot) && (c.after === null || text(c.after)),
  order: (c) => Array.isArray(c.order) && c.order.every(text) && Array.isArray(c.was) && c.was.every(text),
  remove: (c) => text(c.shot) && Array.isArray(c.cards) && c.cards.every(text),
  pick: (c) => text(c.shot) && text(c.clip),
  film: (c) => filmIn(c.set) && filmIn(c.was),
};
router.post('/agent/sessions/:id/storyboard', authMiddleware, owner, answer(async (req) => {
  const { change, settle } = req.body || {};
  if (!await forPlugin(req, req.params.id)) throw new VideoTicketError(400, 'bad_request', 'plugins is required.');
  if (settle === true) { await settleStoryboard(me(req), req.params.id); return {}; }
  if (!change || !Object.hasOwn(CHANGES, change.do) || !CHANGES[change.do as StoryboardChange['do']](change)) throw new VideoTicketError(400, 'bad_request', 'change is not a storyboard change.');
  return { storyboard: await changeStoryboard(me(req), req.params.id, change) };
}));

router.get('/agent/video-tickets/:id/frames/:slot', authMiddleware, ticketForPlugin, answer(async (req, res) => {
  const { slot } = req.params;
  if (slot !== 'first' && slot !== 'last') throw new VideoTicketError(400, 'bad_request', 'The frame must be first or last.');
  const { mime, bytes } = await ticketFrame(me(req), req.params.id, slot);
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(bytes);
}));
router.get('/agent/video-tickets/:id/clips/:index', authMiddleware, ticketForPlugin, answer(async (req, res) => {
  const file = await ticketClipFile(me(req), req.params.id, Number(req.params.index));
  await new Promise<void>((resolve, reject) => {
    res.sendFile(file.path, { dotfiles: 'allow', headers: { 'Content-Type': 'video/mp4' } }, (error) => (error ? reject(error) : resolve()));
  });
}));

/** 画过的图只给插件(宿主自己的界面从对话里就有),所以必须写替哪个插件看。 */
const picturesFor = async (req: AuthRequest): Promise<void> => {
  if (!await forPlugin(req, req.params.id)) throw new VideoTicketError(400, 'bad_request', 'plugins is required.');
};
router.get('/agent/sessions/:id/pictures', authMiddleware, answer(async (req) => {
  await picturesFor(req);
  return { batches: await listSessionPictures(req.params.id) };
}));
router.get('/agent/sessions/:id/pictures/:picture', authMiddleware, answer(async (req, res) => {
  await picturesFor(req);
  const file = await sessionPictureFile(req.params.id, req.params.picture);
  if (!file) throw new VideoTicketError(404, 'file_missing', 'The picture is no longer on this computer, or it was changed.');
  res.setHeader('Content-Type', file.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(file.bytes);
}));

export default router;
