/**
 * 视频单子:Agent 写单,用户在卡上点「开拍」才拍。
 *
 * 必须一直成立:
 * - 开拍只有 shootTicket 一个入口,只有 routes/videoTickets.ts 调它。工具、插件、子 Agent、通道、自动化都到不了(videoShootGate.test.ts 钉住)。
 * - 先把「正在拍」和请求键落库,再往外发。请求键 = 单子 id + 第几次开拍,同一次点击不管重试几次都是同一个键。
 * - 单子行只用带 rev 的条件更新写:界面改参数、工具改单、后台轮询、别的引擎进程同时动它,谁也盖不掉谁。
 * - 成片核对过再放进项目的 generated/,不覆盖已有文件。
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { VideoClipView, VideoModel, VideoParams, VideoQuote, VideoTicket, VideoTicketField, VideoTicketState } from '../contracts/videoTickets.js';
import { query } from '../core/db.js';
import { withKeyLock } from '../core/keyLock.js';
import { tanguHome } from '../core/tanguHome.js';
import { VideoRefusedError, type VideoShoot, type VideosBrain } from '../seams/cloudBrain.js';
import { deps } from '../seams/runtime.js';
import { publishWithoutReplacing } from '../tools/builtin/imageDelivery.js';
import { decodeImage } from '../tools/builtin/imageEdit.js';
import { currentCloudAccount } from './cloudAccount.js';

/** 测试改短。 */
export const videoTiming = { pollMs: 5_000, maxWaitMs: 60_000, answerMs: 15_000 };
const PROMPT_MAX = 5000;
const DIRECT_LINK_MS = 36 * 3600_000;
const MAX_VIDEO_BYTES = 2 * 1024 ** 3;
const DOWNLOAD_MS = 30 * 60_000;

interface Frame { name: string; mime: string; sha256: string; file: string }
interface SavedClip { name: string; path: string; bytes: number }
interface Shot {
  requestId: string;
  /** null = 自带 Key,不经过云端。 */
  quoteId: string | null;
  /** 开拍时登录的云端账号:换了账号就先不查,免得把别人账号下「没这个任务」当成没拍成。 */
  account?: string | null;
  /** 每存一次加一,防两个进程各拿一份旧进度往外发。 */
  step: number;
  /** 往云端交过(可能已经收下)。没交过的才能不问云端直接取消。 */
  sent?: boolean;
  shoot: VideoShoot | null;
  files: Record<number, SavedClip>;
}
interface TicketData {
  prompt: string; params: VideoParams; modelName: string;
  cwd: string | null;
  frames: { first?: Frame; last?: Frame };
  anchorId: string; openedAt: number; attempt: number; notWaiting?: boolean;
  notice?: { code: string; message: string };
  revised?: VideoTicketField[];
  /** Agent 用 generate_video 写的(插件界面里建的、从片子派生的都不算)。 */
  byAgent?: true;
  /** Agent 写它时说了不进分镜。 */
  noShot?: true;
  /** 会话已经删了,等在拍的存好就删这张单。 */
  orphan?: boolean;
  shot?: Shot;
}
export interface TicketRow {
  id: string; userId: string; sessionId: string; sourceSessionId: string; sourceTitle?: string;
  state: VideoTicketState; rev: number; data: TicketData; createdAt: number;
}

export class VideoTicketError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'VideoTicketError'; }
}
const missing = () => new VideoTicketError(404, 'ticket_not_found', 'This video card no longer exists.');
const notDraft = () => new VideoTicketError(409, 'not_draft', 'This video has already been started.');

export function videosBrain(): VideosBrain {
  const videos = deps().brain.videos;
  if (!videos) throw new VideoTicketError(501, 'unavailable', 'Video is unavailable in this environment.');
  return videos;
}

const ticketDir = (id: string) => path.join(tanguHome(), 'video-tickets', id);
const COLS = 't.id, t.user_id, t.session_id, t.source_session_id, t.state, t.rev, t.data, t.created_at, s.title AS source_title';
const FROM = 'video_tickets t LEFT JOIN chat_sessions s ON s.id = t.source_session_id';
function toRow(r: any): TicketRow {
  return {
    id: r.id, userId: r.user_id, sessionId: r.session_id, sourceSessionId: r.source_session_id, sourceTitle: r.source_title ?? undefined,
    state: r.state, rev: Number(r.rev), data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data, createdAt: Number(r.created_at),
  };
}
export async function getTicket(userId: string, id: string): Promise<TicketRow | null> {
  const [r] = await query<any[]>(`SELECT ${COLS} FROM ${FROM} WHERE t.id = ? AND t.user_id = ?`, [id, userId]);
  return r ? toRow(r) : null;
}
/** 按 id 一次取几张;不在了的不给。 */
export async function getTickets(userId: string, ids: string[]): Promise<TicketRow[]> {
  if (!ids.length) return [];
  return (await query<any[]>(`SELECT ${COLS} FROM ${FROM} WHERE t.user_id = ? AND t.id IN (${ids.map(() => '?').join(', ')}) ORDER BY t.created_at`, [userId, ...ids])).map(toRow);
}
/** 这条对话里摆着的单子:自己要的,加上它的子会话(或 Muse)替它要的。 */
export async function listTickets(userId: string, sessionId: string): Promise<TicketRow[]> {
  const rows = await query<any[]>(
    `SELECT ${COLS} FROM ${FROM} WHERE t.user_id = ? AND (t.session_id = ? OR t.source_session_id = ?) ORDER BY t.created_at DESC LIMIT 200`, [userId, sessionId, sessionId]);
  return rows.map(toRow).reverse();
}

/** 插件界面里放着给用户写的空白单子(ctx.media.createVideo(sid, {})):一个字、一张图都没有。它不占「已有一张在等」的位置。 */
export const isBlankTicket = (t: TicketRow): boolean => !t.data.prompt.trim() && !t.data.frames.first && !t.data.frames.last;

/** 读 → 改 → 条件更新,被别人抢先就重读重改。change 抛错 = 不改。 */
async function mutate(userId: string, id: string, change: (row: TicketRow) => void): Promise<TicketRow> {
  for (let i = 0; i < 50; i++) {
    const row = await getTicket(userId, id);
    if (!row) throw missing();
    const before = row.rev;
    change(row);
    const done = await query<any[]>(`UPDATE video_tickets SET state = ?, rev = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ? AND rev = ? RETURNING rev`,
      [row.state, before + 1, JSON.stringify(row.data), Date.now(), id, userId, before]);
    if (done.length) return { ...row, rev: before + 1 };
  }
  throw new VideoTicketError(409, 'busy', 'This video card is being changed. Try again.');
}
const asDraft = (row: TicketRow) => { if (row.state !== 'draft') throw notDraft(); };

// ── 写单 ────────────────────────────────────────────────────────────────

async function storeFrame(id: string, slot: 'first' | 'last', source: { url: string; name: string }): Promise<Frame> {
  const { mime, b64 } = decodeImage(source.url);
  const bytes = Buffer.from(b64, 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await fs.mkdir(ticketDir(id), { recursive: true });
  // 文件名带内容哈希:换首帧时旧单子 / 正在上传的那次仍读得到自己那张
  const file = path.join(ticketDir(id), `${slot}-${sha256.slice(0, 16)}.${mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'}`);
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, bytes);
  await fs.rename(temp, file);
  return { name: source.name.slice(0, 200), mime, sha256, file };
}
async function frameBytes(frame: Frame): Promise<Buffer> {
  const bytes = await fs.readFile(frame.file).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== frame.sha256) {
    throw new VideoRefusedError('frame_missing', 'The first or last frame of this video is no longer readable. Pick it again.');
  }
  return bytes;
}
const frameUrl = async (frame: Frame) => `data:${frame.mime};base64,${(await frameBytes(frame)).toString('base64')}`;

export interface TicketDraft {
  prompt: string;
  params: Partial<VideoParams> & { model: string };
  firstFrame?: { url: string; name: string } | null;
  lastFrame?: { url: string; name: string } | null;
}
const cleanPrompt = (text: string) => {
  const prompt = text.trim();
  if (prompt.length > PROMPT_MAX) throw new VideoTicketError(400, 'prompt_too_long', `The description is ${prompt.length} characters; the limit is ${PROMPT_MAX}.`);
  return prompt;
};
/** 没点名模型时用哪个:prefer → 默认的 → 目录里第一个能用的。平台模型要有单价才能用;自带 Key 的不带 priced,算能用。 */
export function pickVideoModel(catalog: { models: VideoModel[]; defaultModelId?: string | null }, ...prefer: Array<string | null | undefined>): string | undefined {
  const usable = (id?: string | null): id is string => catalog.models.some((m) => m.id === id && (!m.priced || m.priced.length > 0));
  return [...prefer, catalog.defaultModelId, ...catalog.models.map((m) => m.id)].find(usable);
}
/** 首尾帧有没有以单子上存着的图为准,不听参数里写的。 */
const wanted = (data: TicketData, patch: Partial<VideoParams> = {}) => ({ ...data.params, ...patch, firstFrame: !!data.frames.first, lastFrame: !!data.frames.last });
const modelName = async (videos: VideosBrain, id: string) => (await videos.models().catch(() => null))?.models.find((m) => m.id === id)?.name ?? id;

export async function createTicket(where: { userId: string; sessionId: string; sourceSessionId: string; cwd: string | null; byAgent?: true; noShot?: true }, draft: TicketDraft, anchorId?: string): Promise<{ row: TicketRow; adjusted: string[] }> {
  const videos = videosBrain();
  const prompt = cleanPrompt(draft.prompt);
  const quoted = await videos.quote({ ...draft.params, firstFrame: !!draft.firstFrame, lastFrame: !!draft.lastFrame });
  const id = `vt_${randomBytes(10).toString('hex')}`;
  const now = Date.now();
  const data: TicketData = {
    prompt, params: quoted.params, modelName: await modelName(videos, quoted.params.model), cwd: where.cwd,
    frames: {
      ...(draft.firstFrame ? { first: await storeFrame(id, 'first', draft.firstFrame) } : {}),
      ...(draft.lastFrame ? { last: await storeFrame(id, 'last', draft.lastFrame) } : {}),
    },
    anchorId: anchorId ?? id, openedAt: now, attempt: 0, ...(where.byAgent ? { byAgent: true } : {}), ...(where.noShot ? { noShot: true } : {}),
  };
  await query(`INSERT INTO video_tickets (id, user_id, session_id, source_session_id, state, rev, data, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', 1, ?, ?, ?)`,
    [id, where.userId, where.sessionId, where.sourceSessionId, JSON.stringify(data), now, now]);
  return { row: (await getTicket(where.userId, id))!, adjusted: quoted.adjusted };
}

/** 卡上看得见的哪几项变了。画幅跟着首帧走时不单独算一项。 */
function changedFields(from: TicketData, to: TicketData): VideoTicketField[] {
  const params = (['model', 'duration', 'ratio', 'resolution', 'count', 'audio'] as const)
    .filter((k) => from.params[k] !== to.params[k] && !(k === 'ratio' && to.frames.first));
  return [
    ...params, ...(from.prompt === to.prompt ? [] : ['prompt' as const]),
    ...(from.frames.first?.sha256 === to.frames.first?.sha256 ? [] : ['firstFrame' as const]),
    ...(from.frames.last?.sha256 === to.frames.last?.sha256 ? [] : ['lastFrame' as const]),
  ];
}
/** 改单(工具,by = agent)和报价(界面)共用:合并改动、让云端归一参数,参数变了才存。patch 里没有的不动。
 *  follows = 跟着整片设置换:每次重读都问一遍单子还跟不跟,不跟就不改。人没有打开这张单子看过,Agent 之前改了什么的提示留着。 */
export async function editTicket(userId: string, id: string, patch: { prompt?: string; params?: Partial<VideoParams>; firstFrame?: TicketDraft['firstFrame']; lastFrame?: TicketDraft['lastFrame'] } = {}, by: 'user' | 'agent' = 'user', follows?: (row: TicketRow) => boolean): Promise<{ row: TicketRow; quote: VideoQuote }> {
  const videos = videosBrain();
  const prompt = patch.prompt === undefined ? undefined : cleanPrompt(patch.prompt);
  const start = await getTicket(userId, id);
  if (!start) throw missing();
  asDraft(start);
  const frames = {
    ...(patch.firstFrame ? { first: await storeFrame(id, 'first', patch.firstFrame) } : {}),
    ...(patch.lastFrame ? { last: await storeFrame(id, 'last', patch.lastFrame) } : {}),
  };
  const apply = (data: TicketData): TicketData => {
    const kept = { ...data.frames, ...frames };
    if (patch.firstFrame === null) { delete kept.first; delete kept.last; }
    if (patch.lastFrame === null) delete kept.last;
    return { ...data, frames: kept, ...(prompt === undefined ? {} : { prompt }) };
  };
  for (let i = 0; i < 10; i++) {
    const row = await getTicket(userId, id);
    if (!row) throw missing();
    asDraft(row);
    if (follows && !follows(row)) throw new VideoTicketError(409, 'changed', 'The card changed in the meantime.');
    const data = apply(row.data);
    const quote = await videos.quote(wanted(data, patch.params));
    const next: TicketData = { ...data, params: quote.params, ...(quote.params.model === data.params.model ? {} : { modelName: await modelName(videos, quote.params.model) }) };
    const fields = changedFields(row.data, next);
    if (fields.length) { if (by === 'agent') next.revised = follows ? [...new Set([...(row.data.revised ?? []), ...fields])] : fields; else if (!follows) delete next.revised; }
    if (JSON.stringify(next) === JSON.stringify(row.data)) return { row, quote };
    delete next.notice;
    let raced = false;
    // 报价要几百毫秒,这期间单子可能被别处改了:那份报价对不上新的单子,重来
    const saved = await mutate(userId, id, (r) => { asDraft(r); raced = r.rev !== row.rev; if (!raced) r.data = next; });
    if (!raced) return { row: saved, quote };
  }
  throw new VideoTicketError(409, 'busy', 'This video card is being changed. Try again.');
}

/** 只问价,单子一个字都不动:分镜页要给每个镜头隔一阵问一次。云端把参数改到了别的档(模型少了一档)时 quote 是 null ——
 *  单子上写的已经拍不了,要改得有人打开那张单子(editTicket)。 */
export async function lookAtPrice(userId: string, id: string): Promise<{ row: TicketRow; quote: VideoQuote | null }> {
  const videos = videosBrain();
  const row = await getTicket(userId, id);
  if (!row) throw missing();
  asDraft(row);
  const quote = await videos.quote(wanted(row.data));
  const kept = (Object.keys(quote.params) as Array<keyof VideoParams>).every((k) => quote.params[k] === row.data.params[k]);
  return { row, quote: kept ? quote : null };
}

export async function dismissTicket(userId: string, id: string): Promise<TicketRow> {
  return mutate(userId, id, (r) => { asDraft(r); r.state = 'dismissed'; });
}
/** 收起来的、过了 7 天的、没拍成的:回到可以开拍的样子。 */
export async function reopenTicket(userId: string, id: string): Promise<TicketRow> {
  return mutate(userId, id, (r) => {
    if (r.state === 'shooting' || r.state === 'done') throw notDraft();
    r.state = 'draft'; r.data.openedAt = Date.now(); delete r.data.shot; delete r.data.notice; delete r.data.notWaiting;
  });
}
/** 从一张单派生新单,都先出卡:again / edit = 同样的内容再来一张;next = 接着拍,首帧是上一条的最后一帧,描述留空等用户写。 */
export async function deriveTicket(userId: string, id: string, kind: 'again' | 'edit' | 'next', lastFrameOfClip?: string): Promise<TicketRow> {
  const src = await getTicket(userId, id);
  if (!src) throw missing();
  const { data } = src;
  const reuse = async (f?: Frame) => (f ? { url: await frameUrl(f), name: f.name } : null);
  if (kind === 'next' && !lastFrameOfClip) throw new VideoTicketError(400, 'frame_missing', 'The last frame of the previous clip is required.');
  const draft: TicketDraft = kind === 'next'
    ? { prompt: '', params: { ...data.params }, firstFrame: { url: lastFrameOfClip!, name: 'last-frame.jpg' } }
    : { prompt: data.prompt, params: { ...data.params }, firstFrame: await reuse(data.frames.first), lastFrame: await reuse(data.frames.last) };
  return (await createTicket({ userId, sessionId: src.sessionId, sourceSessionId: src.sourceSessionId, cwd: data.cwd }, draft, data.anchorId)).row;
}

// ── 开拍 ────────────────────────────────────────────────────────────────

const lock = <T>(id: string, fn: () => Promise<T>) => withKeyLock(`video-ticket:${id}`, fn);

/**
 * 用户在卡上点了「开拍」。返回时要么在拍,要么被拒(单子退回可开拍的样子,notice 写原因,quote 是新报价)。
 * 重复点:已经在拍就原样返回那一次。
 */
export async function shootTicket(userId: string, id: string, press: { rev: number; quoteId: string | null }): Promise<{ row: TicketRow; quote?: VideoQuote }> {
  let refusedQuote: VideoQuote | undefined;
  const first = lock(id, async () => {
    videosBrain();
    const now = await getTicket(userId, id);
    if (!now) throw missing();
    if (now.state === 'shooting') return;
    asDraft(now);
    if (now.rev !== press.rev) throw new VideoTicketError(409, 'changed', 'The card changed. Check it and press again.');
    if (!now.data.prompt) throw new VideoTicketError(400, 'prompt_missing', 'Describe what to film first.');
    const account = currentCloudAccount();
    if (press.quoteId && account === '') throw new VideoTicketError(409, 'signed_out', 'not_signed_in');
    await mutate(userId, id, (r) => {
      asDraft(r);
      if (r.rev !== press.rev) throw new VideoTicketError(409, 'changed', 'The card changed. Check it and press again.');
      r.state = 'shooting';
      r.data.attempt += 1;
      delete r.data.notice; delete r.data.notWaiting;
      r.data.shot = { requestId: `${id}-${r.data.attempt}`, quoteId: press.quoteId, ...(press.quoteId && account !== undefined ? { account } : {}), step: 0, shoot: null, files: {} };
    });
    refusedQuote = (await step(userId, id)).quote;
  });
  // 首尾帧上传、厂商排队都可能慢:先答「在拍」,剩下的后台接着做,界面靠轮询看到结果
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<void>((resolve) => { timer = setTimeout(resolve, videoTiming.answerMs); timer.unref?.(); });
  try { await Promise.race([first, slow]); } catch (error) { if (error instanceof VideoTicketError) throw error; console.warn('[video]', id, 'first attempt failed, retrying:', error instanceof Error ? error.message : error); }
  finally { clearTimeout(timer); void first.catch(() => {}); }
  watch(userId, id);
  return { row: (await getTicket(userId, id))!, ...(refusedQuote ? { quote: refusedQuote } : {}) };
}

/** 「取消」/「不等了」:还没开拍的取消掉、不扣;已经在拍的不动,拍完照样存。 */
export async function stopWaiting(userId: string, id: string): Promise<TicketRow> {
  await mutate(userId, id, (r) => { if (r.state !== 'shooting') throw new VideoTicketError(409, 'not_shooting', 'This video is not being filmed.'); r.data.notWaiting = true; });
  await lock(id, async () => {
    const row = await getTicket(userId, id);
    if (row?.state !== 'shooting') return;
    if (!row.data.shot?.shoot) { await withdraw(row); return; }
    const progress = saver(row);
    await progress(await videosBrain().cancel({ params: row.data.params }, row.data.shot.shoot));
    await settle(userId, id);
  }).catch((error) => console.warn('[video]', id, 'cancel failed:', error instanceof Error ? error.message : error));
  watch(userId, id);
  return (await getTicket(userId, id)) ?? (() => { throw missing(); })();
}

/** 点了取消、而且从没往外交过:直接收掉。交过的不知道对方收没收,只能接着问。返回收掉了没有。 */
async function withdraw(row: TicketRow): Promise<boolean> {
  const idle = (r: TicketRow) => r.state === 'shooting' && !!r.data.notWaiting && !!r.data.shot && !r.data.shot.shoot && !r.data.shot.sent;
  if (!idle(row)) return false;
  await mutate(row.userId, row.id, (r) => {
    if (!idle(r)) return;
    r.state = 'dismissed';
    r.data.shot!.shoot = { clips: Array.from({ length: r.data.params.count }, (_, index) => ({ index, state: 'cancelled' as const })) };
  });
  await forgetOrphan(row.userId, row.id);
  return true;
}

/** 把一次拍摄的进度写回去;别的进程已经往前走过了就抛,调用方据此停手。 */
function saver(row: TicketRow) {
  const shot = row.data.shot!;
  let expected = shot.step;
  return async (shoot: VideoShoot): Promise<void> => {
    await mutate(row.userId, row.id, (r) => {
      const now = r.data.shot;
      if (r.state !== 'shooting' || now?.requestId !== shot.requestId || now.step !== expected) throw new VideoTicketError(409, 'stale', 'Another process is already handling this video.');
      now.shoot = shoot; now.step = expected + 1;
    });
    expected += 1;
  };
}

/** 这几种只说明这一次没问成,说明不了前一次交出去的收没收。 */
const SAYS_NOTHING = new Set(['signed_out', 'unauthorized', 'forbidden', 'not_allowed', 'frame_missing']);

/** 往前推一步。end = 这张单子没有要等的了。 */
async function step(userId: string, id: string): Promise<{ end: boolean; quote?: VideoQuote }> {
  const row = await getTicket(userId, id);
  if (!row || row.state !== 'shooting' || !row.data.shot) return { end: true };
  const { shot, params, prompt, frames } = row.data;
  const save = saver(row);
  const unsure = !!shot.sent; // 前一次交过、没等到回音
  let shoot: VideoShoot;
  try {
    if (typeof shot.account === 'string') {
      const account = currentCloudAccount();
      if (account === '' && !shot.shoot && !unsure) throw new VideoRefusedError('signed_out', 'not_signed_in');
      if (account !== shot.account) throw new Error('signed in to a different account; waiting for the one that started this video');
    }
    if (await withdraw(row)) return { end: true };
    shoot = await videosBrain().advance({
      requestId: shot.requestId, quoteId: shot.quoteId, params, prompt,
      frames: async () => ({
        ...(params.firstFrame && frames.first ? { first: await frameUrl(frames.first) } : {}),
        ...(params.lastFrame && frames.last ? { last: await frameUrl(frames.last) } : {}),
      }),
      sending: async (on) => {
        if (unsure) return;
        await mutate(userId, id, (r) => {
          if (r.state !== 'shooting' || r.data.shot?.requestId !== shot.requestId) throw new VideoTicketError(409, 'stale', 'Another process is already handling this video.');
          if (on && r.data.notWaiting) throw new Error('cancelled before it was sent'); // 下一步由 withdraw 收掉
          r.data.shot.sent = on;
        });
      },
    }, shot.shoot, save);
  } catch (error) {
    if (!(error instanceof VideoRefusedError)) throw error;
    if (!shot.shoot) {
      if (unsure && SAYS_NOTHING.has(error.code)) throw error;
      // 什么都没拍、没扣:退回卡片,写上原因
      await mutate(userId, id, (r) => {
        if (r.state !== 'shooting' || r.data.shot?.requestId !== shot.requestId || r.data.shot.shoot) throw new VideoTicketError(409, 'stale', 'Another process is already handling this video.');
        r.state = 'draft'; delete r.data.shot; r.data.notice = { code: error.code, message: error.message }; r.data.openedAt = Date.now();
      });
      return { end: true, quote: error.quote };
    }
    if (error.code !== 'not_found') throw error;
    shoot = { ...shot.shoot, clips: shot.shoot.clips.map((c) => (c.state === 'queued' || c.state === 'running' ? { ...c, state: 'failed' as const, error: { code: 'upstream_failed', message: error.message } } : c)) };
  }
  if (JSON.stringify(shoot) !== JSON.stringify(shot.shoot)) await save(shoot);
  let trouble: unknown;
  for (const clip of shoot.clips) {
    if (clip.state !== 'ready' || !clip.video || shot.files[clip.index]) continue;
    try {
      const file = await saveClip(row, clip.index, clip.video);
      await mutate(userId, id, (r) => { if (r.data.shot?.requestId === shot.requestId) r.data.shot.files[clip.index] = file; });
    } catch (error) { trouble = error; }
  }
  // 自带 Key 的成片地址厂商只留 24 小时,过了就不可能再下到。云端的一直在,继续重试
  const expired = (startedAt?: string) => !shot.quoteId && !!startedAt && Date.now() - Date.parse(startedAt) > DIRECT_LINK_MS;
  if (trouble && shoot.clips.some((c) => c.state === 'ready' && expired(c.startedAt))) {
    const saved = (await getTicket(userId, id))?.data.shot?.files ?? {};
    await save({ ...shoot, clips: shoot.clips.map((c) => (c.state === 'ready' && !saved[c.index] && expired(c.startedAt)
      ? { ...c, state: 'failed' as const, error: { code: 'save_failed', message: trouble instanceof Error ? trouble.message : String(trouble) } } : c)) });
  }
  const end = await settle(userId, id);
  if (!end && trouble) throw trouble;
  return { end };
}

/** 每条都有结果、拍好的都落了盘 → 收尾。 */
async function settle(userId: string, id: string): Promise<boolean> {
  const row = await getTicket(userId, id);
  if (row?.state !== 'shooting') return true;
  const over = (r: TicketRow) => !!r.data.shot?.shoot && clipsOf(r).every((c) => c.state === 'ready' || c.state === 'failed' || c.state === 'cancelled');
  if (!over(row)) return false;
  await mutate(userId, id, (r) => {
    if (r.state !== 'shooting' || !over(r)) return;
    const clips = clipsOf(r);
    r.state = clips.some((c) => c.state === 'ready') ? 'done' : clips.some((c) => c.state === 'failed') ? 'failed' : 'dismissed';
  });
  await forgetOrphan(userId, id);
  return true;
}

/** 下载 → 核对 → 放进项目的 generated/;项目文件夹不在了就放引擎自己的文件夹。同名文件内容不同时换个名字。 */
async function saveClip(row: TicketRow, index: number, video: { url: string; bytes?: number; sha256?: string }): Promise<SavedClip> {
  const { cwd, attempt } = row.data;
  const inProject = !!cwd && await fs.stat(cwd).then((s) => s.isDirectory(), () => false);
  const dir = inProject ? path.join(cwd!, 'generated') : ticketDir(row.id);
  await fs.mkdir(dir, { recursive: true });
  const stem = `video-${row.id.slice(3, 11)}-${attempt}-${index + 1}`;
  // 每次一个新名字:另一个进程可能正在写自己那份;上次留下的那份可能和已经放好的成片是同一个文件(硬链接),重开会把成片截断
  const temp = path.join(dir, `.${stem}.${randomUUID().slice(0, 8)}.part`);
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) { // 进程中途没了留下的,下载时限早就过了
    if (!name.startsWith(`.${stem}.`) || !name.endsWith('.part')) continue;
    const left = path.join(dir, name);
    if (await fs.stat(left).then((s) => Date.now() - s.mtimeMs > 2 * DOWNLOAD_MS, () => false)) await fs.unlink(left).catch(() => {});
  }
  try {
    const res = await fetch(video.url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok || !res.body) throw new Error(`Downloading the finished video failed (${res.status}).`);
    const hash = createHash('sha256');
    let bytes = 0;
    await pipeline(Readable.fromWeb(res.body as any), new Transform({
      transform(chunk, _enc, done) {
        bytes += chunk.length;
        if (bytes > MAX_VIDEO_BYTES) { done(new Error('The finished video is too large.')); return; }
        hash.update(chunk);
        done(null, chunk);
      },
    }), createWriteStream(temp, { flags: 'wx' }));
    const sha256 = hash.digest('hex');
    if ((video.bytes != null && video.bytes !== bytes) || (video.sha256 && video.sha256 !== sha256)) throw new Error('The downloaded video does not match what the service stored.');
    const handle = await fs.open(temp, 'r+');
    try {
      if (!await completeMp4(handle, bytes)) throw new Error('The downloaded file is not a complete MP4 video.');
      await handle.sync();
    } finally { await handle.close(); }
    for (let n = 1; n <= 20; n++) {
      const name = n === 1 ? `${stem}.mp4` : `${stem}-${n}.mp4`;
      const file = path.join(dir, name);
      try { await publishWithoutReplacing(temp, file); }
      catch (error: any) {
        if (error?.code !== 'EEXIST') throw error;
        if (createHash('sha256').update(await fs.readFile(file)).digest('hex') !== sha256) continue;
      }
      return { name, path: file, bytes };
    }
    throw new Error('No free file name for the finished video.');
  } finally { await fs.unlink(temp).catch(() => {}); }
}

/** 逐个走顶层的盒子:以 ftyp 开头、有 moov 和 mdat、最后一个盒子正好到文件末尾。没下全的过不了(自带 Key 的厂商不给校验值)。 */
async function completeMp4(file: fs.FileHandle, size: number): Promise<boolean> {
  const seen = new Set<string>(), head = Buffer.alloc(16);
  for (let at = 0; at < size;) {
    const { bytesRead } = await file.read(head, 0, 16, at);
    if (bytesRead < 8) return false;
    const kind = head.toString('ascii', 4, 8), short = head.readUInt32BE(0);
    if (at === 0 && kind !== 'ftyp') return false;
    seen.add(kind);
    const length = short === 1 && bytesRead === 16 ? Number(head.readBigUInt64BE(8)) : short === 0 ? size - at : short;
    if (length < 8 || at + length > size) return false;
    at += length;
  }
  return seen.has('moov') && seen.has('mdat');
}

// ── 后台轮询 ────────────────────────────────────────────────────────────

const watching = new Set<string>();
/** 最近一次没推进成的原因,只给界面看;重启就没了,下一次轮询会再写。 */
const troubles = new Map<string, string>();
let stopped = false;
function watch(userId: string, id: string): void {
  if (stopped || watching.has(id)) return;
  watching.add(id);
  void (async () => {
    let wait = videoTiming.pollMs;
    try {
      while (!stopped) {
        try {
          if ((await lock(id, () => step(userId, id))).end) return;
          wait = videoTiming.pollMs;
          troubles.delete(id);
        } catch (error) {
          troubles.set(id, error instanceof Error ? error.message : String(error));
          wait = Math.min(videoTiming.maxWaitMs, wait * 2);
          console.warn('[video]', id, `not finished yet, next try in ${Math.round(wait / 1000)}s:`, error instanceof Error ? error.message : error);
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref?.(); });
      }
    } finally { watching.delete(id); troubles.delete(id); }
  })();
}
/** 引擎启动时把没拍完的接着等。没接视频服务、表还没建:什么都不做。 */
export async function resumeVideoTickets(): Promise<void> {
  stopped = false;
  if (!deps().brain.videos) return;
  const rows = await query<any[]>(`SELECT id, user_id FROM video_tickets WHERE state = 'shooting'`);
  for (const r of rows) watch(r.user_id, r.id);
}
export function stopVideoTickets(): void { stopped = true; }

// ── 给界面和工具看 ──────────────────────────────────────────────────────

/** 厂商报错里可能带签过名的地址,不给界面和模型看。 */
const noLinks = (text: string) => String(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi, '…');
function clipsOf(row: TicketRow): VideoClipView[] {
  const { shot, params } = row.data;
  if (!shot) return [];
  if (!shot.shoot) return Array.from({ length: params.count }, (_, index) => ({ index, state: 'queued' as const }));
  return shot.shoot.clips.map((c) => ({
    index: c.index,
    state: c.state === 'submitting' ? 'queued' : c.state === 'ready' && !shot.files[c.index] ? 'saving' : c.state,
    ...(c.startedAt ? { startedAt: c.startedAt } : {}), ...(c.error ? { error: { ...c.error, message: noLinks(c.error.message) } } : {}),
    ...(shot.files[c.index] ? { file: shot.files[c.index] } : {}),
  }));
}
/** viewedFrom = 正在看的那条对话:别的会话替它要的才写 from。 */
const shownFrame = (f: Frame) => ({ name: f.name, version: f.sha256.slice(0, 12) });
export function ticketView(row: TicketRow, viewedFrom = row.sessionId): VideoTicket {
  const { data } = row;
  return {
    id: row.id, sessionId: row.sessionId, anchorId: data.anchorId, rev: row.rev, state: row.state,
    ...(row.sourceSessionId !== viewedFrom ? { from: { sessionId: row.sourceSessionId, title: row.sourceTitle ?? '' } } : {}),
    prompt: data.prompt, params: data.params, modelName: data.modelName,
    frames: { ...(data.frames.first ? { first: shownFrame(data.frames.first) } : {}), ...(data.frames.last ? { last: shownFrame(data.frames.last) } : {}) },
    clips: clipsOf(row), ...(data.notWaiting ? { notWaiting: true } : {}), ...(data.notice ? { notice: { ...data.notice, message: noLinks(data.notice.message) } } : {}),
    ...(row.state === 'shooting' && !data.shot?.shoot ? { unconfirmed: true } : {}),
    ...(row.state === 'shooting' && troubles.has(row.id) ? { trouble: noLinks(troubles.get(row.id)!) } : {}),
    ...(data.revised ? { revised: data.revised } : {}), openedAt: data.openedAt, createdAt: row.createdAt,
  };
}
export async function ticketFrame(userId: string, id: string, slot: 'first' | 'last'): Promise<{ mime: string; bytes: Buffer }> {
  const frame = (await getTicket(userId, id))?.data.frames[slot];
  if (!frame) throw missing();
  return { mime: frame.mime, bytes: await frameBytes(frame) };
}
export async function ticketClipFile(userId: string, id: string, index: number): Promise<SavedClip> {
  const file = (await getTicket(userId, id))?.data.shot?.files[index];
  if (!file || !(await fs.stat(file.path).then((s) => s.isFile(), () => false))) throw new VideoTicketError(404, 'file_missing', 'The video file is no longer on this computer.');
  return file;
}
/** 会话没了、片子也有了结果:单子和首尾帧一起删。 */
async function forgetOrphan(userId: string, id: string): Promise<void> {
  const row = await getTicket(userId, id);
  if (!row?.data.orphan || row.state === 'shooting') return;
  await query(`DELETE FROM video_tickets WHERE id = ? AND user_id = ?`, [id, userId]);
  await fs.rm(ticketDir(id), { recursive: true, force: true }).catch(() => {});
}
/**
 * 删会话时一起删:单子和它存的首尾帧。成片在项目文件夹里,不动。子会话替主会话要的单子摆在主会话里,不跟着子会话删。
 * 在拍的先不删:还能取消的取消掉,已经开拍的照样扣,等它存进项目文件夹再删。
 */
export async function deleteSessionVideoTickets(sessionId: string): Promise<void> {
  for (const r of await query<any[]>(`SELECT id, user_id FROM video_tickets WHERE session_id = ? AND state = 'shooting'`, [sessionId])) {
    await mutate(r.user_id, r.id, (t) => { t.data.orphan = true; }).catch(() => {});
    void stopWaiting(r.user_id, r.id).catch(() => {});
  }
  const rows = await query<any[]>(`DELETE FROM video_tickets WHERE session_id = ? AND state <> 'shooting' RETURNING id`, [sessionId]);
  for (const r of rows) await fs.rm(ticketDir(r.id), { recursive: true, force: true }).catch(() => {});
}
