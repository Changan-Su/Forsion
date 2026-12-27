/**
 * 一条对话的分镜:哪几张视频单子拼成一条片子、什么次序、每个镜头用哪一条。存成对话工作文件夹 generated/ 里的一份 JSON
 * (没有文件夹的对话存在引擎自己的文件夹),插件停用或卸载后还在。
 *
 * 必须一直成立:
 * - 只有 write() 写这份文件。界面和 Agent 的工具交来的都是「一步改动」,在锁里套到此刻盘上那一份上再写,所以别人刚改的不会被旧的一份盖掉;
 *   改名、整排、删、改整片设置带着「我看到的旧值」(was / cards),对不上就一个字都不写,把最新的一份给回去。
 * - 读不到(文件或文件夹不见了、解析不了、版本太新、找到的比写过的旧)不等于没有镜头:抛 TroubleError,谁也不会拿着空的或旧的一份往下写。
 *   库里那一行(storyboards)记着「在哪、写到第几版」,用来分清没写过、不见了和旧的一份(复制出来的文件夹、还原的备份)。
 *   第一次写之前先把位置记下(版本记 0),写完再记版本;中间断了,下次读到时补上。用户说了「重新来」以后的第一次写不先记,写完才记。
 * - 对话换了文件夹:读的时候两处都看,用版本最高的一份;下一次写就写进现在的文件夹,原来那份留在原处。
 * - 单子 id 是从文件里读来的,用之前都核一遍是这条对话的(cardsOf)。
 * - 先写临时文件、刷盘、再改名换上:断电留下的是旧的那份完整文件。换上之前拿要写的那份原样读一遍,读不回来就不写。
 * - 只存次序和引用。描述、参数留在单子上;单子或片子不在了,镜头照样留着。
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { clipRef, followsFilm, type Storyboard, type StoryboardChange, type StoryboardFilm, type StoryboardShot, type StoryboardTrouble, type StoryboardView } from '../contracts/storyboard.js';
import { FOLLOW_FRAME, type VideoParams } from '../contracts/videoTickets.js';
import { withConfigLock, writeAtomic } from '../core/config.js';
import { withKeyLock } from '../core/keyLock.js';
import { query } from '../core/db.js';
import { tanguHome } from '../core/tanguHome.js';
import { storedConfigForAdmission, storedIsPluginMode, UNREADABLE } from './pluginModes.js';
import { createTicket, dismissTicket, editTicket, getTicket, getTickets, isBlankTicket, listTickets, pickVideoModel, reopenTicket, ticketView, videosBrain, VideoTicketError, type TicketRow } from './videoTickets.js';

const KIND = 'forsion-storyboard';
const VERSION = 1;
const MAX_BYTES = 1024 * 1024;
const MAX_SHOTS = 100;
const MAX_CARDS = 50;
const MAX_NAME = 60;
const SHOT_ID = /^sh_[0-9a-f]{12}$/;
const CARD_ID = /^vt_[0-9a-f]{20}$/;
const CLIP_REF = /^video:(vt_[0-9a-f]{20})\/(\d{1,3})$/;

/** 盘上那一份。不认识的键原样留着:改动都在读出来的对象上做。 */
interface OnDisk extends Storyboard { kind: typeof KIND; version: number; session: string }

export class StoryboardError extends VideoTicketError {
  /** 没写成的时候盘上那一份(write 填),给界面和 Agent 换上。 */
  latest?: Storyboard;
  constructor(code: string, message: string) { super(409, code, message); this.name = 'StoryboardError'; }
}
const SAYS: Record<StoryboardTrouble, string> = {
  missing: 'The storyboard file is not there right now.',
  no_folder: 'The folder of this chat is not there right now.',
  damaged: 'The storyboard file cannot be read. The user can start over on the storyboard page; the unreadable file is kept next to the new one.',
  too_new: 'The storyboard was written by a newer version of Forsion.',
  older: 'The storyboard file that is there now is older than the last one written here.',
};
export class TroubleError extends StoryboardError { constructor(readonly trouble: StoryboardTrouble) { super(`storyboard_${trouble}`, SAYS[trouble]); } }

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const view = (b: Storyboard): Storyboard => ({
  rev: b.rev, film: { ...(b.film.model ? { model: b.film.model } : {}), ...(b.film.ratio ? { ratio: b.film.ratio } : {}), ...(b.film.resolution ? { resolution: b.film.resolution } : {}) },
  shots: b.shots.map((s) => ({ id: s.id, name: s.name, cards: [...s.cards], ...(s.pick ? { pick: s.pick } : {}) })),
});

// ── 盘上 ────────────────────────────────────────────────────────────────

function parse(text: string, sessionId: string): OnDisk {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new TroubleError('damaged'); }
  if (!isObj(v) || v.kind !== KIND || !Number.isSafeInteger(v.version)) throw new TroubleError('damaged');
  if (v.version > VERSION) throw new TroubleError('too_new');
  const optional = (x: unknown): boolean => x === undefined || typeof x === 'string';
  const cards = new Set<string>(), ids = new Set<string>();
  const good = v.session === sessionId && Number.isSafeInteger(v.rev) && v.rev > 0
    && isObj(v.film) && optional(v.film.model) && optional(v.film.ratio) && optional(v.film.resolution) // 以后多出来的清晰度也要读得回来
    && Array.isArray(v.shots) && v.shots.every((s: unknown) => {
      if (!isObj(s) || !SHOT_ID.test(s.id) || ids.has(s.id) || typeof s.name !== 'string' || !Array.isArray(s.cards) || !s.cards.length) return false;
      ids.add(s.id);
      for (const c of s.cards) { if (typeof c !== 'string' || !CARD_ID.test(c) || cards.has(c)) return false; cards.add(c); }
      return s.pick === undefined || (typeof s.pick === 'string' && s.cards.includes(CLIP_REF.exec(s.pick)?.[1]));
    });
  if (!good) throw new TroubleError('damaged');
  return v as OnDisk;
}
const readsBack = (text: string, sessionId: string): boolean => { try { parse(text, sessionId); return Buffer.byteLength(text) <= MAX_BYTES; } catch { return false; } };
/** null = 没有这个文件。别的读不出来都抛。 */
function load(file: string, sessionId: string): OnDisk | null {
  let text: string;
  try {
    if (statSync(file).size > MAX_BYTES) throw new TroubleError('damaged');
    text = readFileSync(file, 'utf8');
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null;
    throw error instanceof TroubleError ? error : new TroubleError('damaged');
  }
  return parse(text, sessionId);
}
const isFolder = (dir: string): boolean => { try { return statSync(dir).isDirectory(); } catch { return false; } };
const homeFile = (name: string): string => path.join(tanguHome(), 'storyboards', name);

/** 会话 id 要进文件名。 */
const FILE_ID = /^[\w-]{1,64}$/;
interface Place { name: string; /** 上次写在哪;没写过是空。 */ recorded: string | null; /** 写到第几版;0 = 记了位置,还没确认写成。 */ rev: number; /** 对话现在的文件夹里该在的位置。 */ fresh: string; folder: string | null }
async function placeOf(userId: string, sessionId: string): Promise<Place> {
  if (!FILE_ID.test(sessionId)) throw new VideoTicketError(400, 'bad_request', 'This chat cannot have a storyboard.');
  const [session] = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ? AND user_id = ?`, [sessionId, userId]);
  if (!session) throw new VideoTicketError(404, 'session_not_found', 'This chat no longer exists.');
  const cfg = storedConfigForAdmission(session.agent_config);
  if (cfg !== null && !isObj(cfg)) throw new TroubleError('no_folder'); // 会话的设置读不出来 = 不知道文件夹在哪
  const folder = typeof cfg?.cwd === 'string' && cfg.cwd ? cfg.cwd as string : null;
  const [row] = await query<any[]>(`SELECT path, rev FROM storyboards WHERE session_id = ? AND user_id = ?`, [sessionId, userId]);
  const name = `storyboard-${sessionId}.json`;
  return { name, recorded: row?.path || null, rev: Number(row?.rev ?? 0), fresh: folder ? path.join(folder, 'generated', name) : homeFile(name), folder };
}
/** 记下在哪、第几版。只往前记:两次写挨着时,晚到的旧版本不盖新的。 */
const remember = (userId: string, sessionId: string, file: string, rev: number): Promise<unknown> => query(
  `INSERT INTO storyboards (session_id, user_id, path, rev, updated_at) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (session_id) DO UPDATE SET path = excluded.path, rev = excluded.rev, updated_at = excluded.updated_at WHERE excluded.rev >= storyboards.rev`,
  [sessionId, userId, file, rev, Date.now()]);
/** to = 下一次写在哪。 */
interface Found { file: string; board: OnDisk; to: string }
/** 上次写的地方和对话现在的文件夹都看,用版本最高的一份,一样高用现在文件夹里的。null = 真的没写过。 */
function find(at: Place, sessionId: string): Found | null {
  let best: { file: string; board: OnDisk } | null = null, bad: TroubleError | null = null, freshBad = false;
  for (const file of new Set([at.fresh, at.recorded])) {
    if (!file) continue;
    try {
      const board = load(file, sessionId);
      if (board && (!best || board.rev > best.board.rev)) best = { file, board };
    } catch (error) {
      if (!(error instanceof TroubleError)) throw error;
      bad ??= error; freshBad ||= file === at.fresh;
    }
  }
  const gone = !!at.folder && !isFolder(at.folder);
  // 现在的文件夹不在,或那里有一份读不懂的:照旧写在找到的那份上,不盖它
  if (best && best.board.rev >= at.rev) return { ...best, to: gone || freshBad ? best.file : at.fresh };
  if (bad) throw bad;
  if (best) throw new TroubleError('older');
  if (gone) throw new TroubleError('no_folder');
  if (at.recorded && at.rev) throw new TroubleError('missing');
  return null;
}
/** 版本号接着上一份数:「重新来」以后的新一份不会和旧的撞号。 */
const empty = (sessionId: string, rev: number): OnDisk => ({ kind: KIND, version: VERSION, rev, session: sessionId, film: {}, shots: [] });
/** 文件已经写好了,这一步只是记账:没记成下次读到时再补,不把写成的说成没写成。 */
async function note(userId: string, sessionId: string, at: Place, found: Pick<Found, 'file' | 'board'>): Promise<void> {
  if (found.file === at.recorded && found.board.rev === at.rev) return;
  await remember(userId, sessionId, found.file, found.board.rev).catch((error) => console.warn('[storyboard] could not note where it is:', error?.message));
}

/** 唯一写这份文件的地方。edit 在锁里、对着盘上最新的一份做,不能等待;返回 false = 不用写,抛错 = 不写。
 *  从认位置到记账整段按对话排队:中间对话换了文件夹,后来的一步不会写到另一处去。 */
const write = (userId: string, sessionId: string, edit: (board: Storyboard) => void | false): Promise<Storyboard> =>
  withKeyLock(`storyboard-file:${sessionId}`, () => writeNow(userId, sessionId, edit));
async function writeNow(userId: string, sessionId: string, edit: (board: Storyboard) => void | false): Promise<Storyboard> {
  const at = await placeOf(userId, sessionId);
  if (!find(at, sessionId) && at.recorded !== at.fresh) await remember(userId, sessionId, at.fresh, 0);
  const done = withConfigLock(homeFile(at.name), (stillMine) => {
    const next = find(at, sessionId) ?? { file: at.fresh, board: empty(sessionId, at.rev), to: at.fresh };
    const before = view(next.board);
    try { if (edit(next.board) === false) return next; } catch (error) { if (error instanceof StoryboardError) error.latest = before; throw error; }
    if (next.board.shots.length > MAX_SHOTS || next.board.shots.some((s) => s.cards.length > MAX_CARDS)) throw new StoryboardError('storyboard_full', `A storyboard holds up to ${MAX_SHOTS} shots, with up to ${MAX_CARDS} cards each.`);
    next.board.rev += 1;
    const text = `${JSON.stringify(next.board, null, 2)}\n`;
    if (!readsBack(text, sessionId)) throw new StoryboardError('storyboard_invalid', 'This change would leave a storyboard that cannot be read again, so nothing was written.');
    writeAtomic(next.to, text, stillMine);
    return { ...next, file: next.to };
  });
  if (done.board.shots.length || done.board.rev > at.rev) await note(userId, sessionId, at, done);
  // 写的时候对话正好被删:刚记的那一行和引擎文件夹里的那份跟着清掉
  if (!(await query<any[]>(`SELECT 1 FROM chat_sessions WHERE id = ?`, [sessionId])).length) await deleteSessionStoryboard(sessionId);
  return view(done.board);
}

/** 读不到就抛。没写过是没有镜头的一份。 */
export async function readStoryboard(userId: string, sessionId: string): Promise<Storyboard> {
  const at = await placeOf(userId, sessionId), found = find(at, sessionId);
  if (found) await note(userId, sessionId, at, found);
  return view(found?.board ?? empty(sessionId, at.rev));
}
/** 随单子列表一起给界面的那份。没写过 = undefined。只看设置读得出来、确实是插件模式的对话:别的对话没有分镜,不能因为它看不了单子。 */
export async function listedStoryboard(userId: string, sessionId: string, agentConfig: unknown): Promise<StoryboardView | undefined> {
  const cfg = storedConfigForAdmission(agentConfig);
  if (cfg === UNREADABLE || !storedIsPluginMode(cfg) || !FILE_ID.test(sessionId)) return undefined;
  try {
    const board = await readStoryboard(userId, sessionId);
    return board.shots.length || board.film.model ? board : undefined;
  } catch (error) {
    if (error instanceof TroubleError) return { trouble: error.trouble };
    throw error;
  }
}
/** 用户定了。文件不见了 → 重新来(版本号接着数)。读不懂 → 坏的那份改名留在原处,再重新来;原来还有一份旧的好的,就停在 older 等用户再定。
 *  找到的是旧的一份 → 就用它。文件夹不在、版本太新:什么都不做,抛出去。 */
export const settleStoryboard = (userId: string, sessionId: string): Promise<void> => withKeyLock(`storyboard-file:${sessionId}`, async () => {
  const at = await placeOf(userId, sessionId);
  const trouble = (): StoryboardTrouble | null => { try { find(at, sessionId); return null; } catch (error) { if (error instanceof TroubleError) return error.trouble; throw error; } };
  const was = trouble();
  if (was === 'damaged') withConfigLock(homeFile(at.name), () => {
    for (const file of new Set([at.fresh, at.recorded])) {
      if (!file) continue;
      try { load(file, sessionId); } catch (error) { if (error instanceof TroubleError && error.trouble === 'damaged') renameSync(file, file.replace(/\.json$/, `.damaged-${Date.now()}.json`)); }
    }
  });
  const now = was === 'damaged' ? trouble() : was;
  if (now === 'missing') await query(`UPDATE storyboards SET path = '' WHERE session_id = ? AND user_id = ?`, [sessionId, userId]);
  else if (now === 'older') {
    if (was !== 'older') return;
    await query(`UPDATE storyboards SET rev = 0 WHERE session_id = ? AND user_id = ?`, [sessionId, userId]);
    await writeNow(userId, sessionId, (b) => { b.rev = Math.max(b.rev, at.rev); }); // 版本号接着新的那份数
  } else if (now) throw new TroubleError(now);
});
/** 删对话:忘掉这一行,引擎自己文件夹里的那份删掉。项目文件夹里的不动。 */
export async function deleteSessionStoryboard(sessionId: string): Promise<void> {
  await query(`DELETE FROM storyboards WHERE session_id = ?`, [sessionId]);
  if (FILE_ID.test(sessionId)) rmSync(homeFile(`storyboard-${sessionId}.json`), { force: true });
}

// ── 改 ──────────────────────────────────────────────────────────────────

const cleanName = (name: unknown): string => (typeof name === 'string' ? name.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, MAX_NAME) : '');
const filmOf = (p: VideoParams): StoryboardFilm => ({ model: p.model, ...(p.ratio === FOLLOW_FRAME ? {} : { ratio: p.ratio }), resolution: p.resolution });
const sameFilm = (a: StoryboardFilm, b: StoryboardFilm): boolean => a.model === b.model && a.ratio === b.ratio && a.resolution === b.resolution;
const newShot = (name: unknown, card: string, pick?: string): StoryboardShot => ({ id: `sh_${randomBytes(6).toString('hex')}`, name: cleanName(name), cards: [card], ...(pick ? { pick } : {}) });
const changed = () => new StoryboardError('changed', 'The storyboard changed in the meantime.');
function shotIn(b: Storyboard, id: string): StoryboardShot {
  const shot = b.shots.find((s) => s.id === id);
  if (!shot) throw changed();
  return shot;
}
function insert(b: Storyboard, shot: StoryboardShot, after: string | null | undefined): void {
  if (after === undefined) { b.shots.push(shot); return; }
  const at = after === null ? 0 : b.shots.findIndex((s) => s.id === after) + 1;
  if (after !== null && !at) throw changed();
  b.shots.splice(at, 0, shot);
}
const has = (b: Storyboard, card: string): boolean => b.shots.some((s) => s.cards.includes(card));
const unused = (b: Storyboard, card: string): void => { if (has(b, card)) throw new StoryboardError('already_in', 'This clip is already in the storyboard.'); };
const cardIn = async (userId: string, sessionId: string, id: string): Promise<TicketRow> => {
  const row = await getTicket(userId, id);
  if (!row || row.sessionId !== sessionId) throw new VideoTicketError(404, 'ticket_not_found', 'This video card is not in this chat.');
  return row;
};
const hasClip = (row: TicketRow, ref: string): boolean => ticketView(row).clips.some((c) => clipRef(row.id, c.index) === ref && c.state !== 'failed' && c.state !== 'cancelled');
/** 分镜里写着的单子,只认这条对话的。文件在项目文件夹里,别的程序也写得到。 */
export const cardsOf = async (userId: string, sessionId: string, ids: string[]): Promise<TicketRow[]> => (await getTickets(userId, ids)).filter((r) => r.sessionId === sessionId);

export async function changeStoryboard(userId: string, sessionId: string, c: StoryboardChange, by: 'user' | 'agent' = 'user'): Promise<Storyboard> {
  if (by === 'agent' && (c.do === 'pick' || (c.do === 'add' && c.pick))) throw new VideoTicketError(403, 'not_allowed', 'Only the user chooses which take is used.');
  // 放进来和删掉都要连着动单子:排队做,「删」还没收完单子时「放回来」不会插进中间
  return c.do === 'add' || c.do === 'remove' ? withKeyLock(`storyboard-cards:${sessionId}`, () => change(userId, sessionId, c, by)) : change(userId, sessionId, c, by);
}
async function change(userId: string, sessionId: string, c: StoryboardChange, by: 'user' | 'agent'): Promise<Storyboard> {
  switch (c.do) {
    case 'add': {
      const given = c.cards?.length ? c.cards : c.card ? [c.card] : [];
      const rows = given.length ? await Promise.all(given.map((id) => cardIn(userId, sessionId, id))) : [await emptyCard(userId, sessionId)];
      const [row] = rows;
      const giveUp = async (): Promise<void> => { if (!given.length) await dismissTicket(userId, row.id).catch(() => {}); };
      if (by === 'agent' && rows.some((r) => r.state === 'dismissed')) throw new VideoTicketError(409, 'put_aside', 'The user put this card aside, so only the user can bring it back.');
      if (c.pick && !rows.some((r) => hasClip(r, c.pick!))) throw new VideoTicketError(400, 'bad_request', 'pick must name a clip of this card.');
      let board: Storyboard;
      try {
        board = await write(userId, sessionId, (b) => {
          for (const r of rows) unused(b, r.id);
          insert(b, { ...newShot(c.name, row.id, c.pick), cards: rows.map((r) => r.id) }, c.after);
          if (!b.film.model) b.film = filmOf(row.data.params);
        });
      } catch (error) { await giveUp(); throw error; }
      // 删掉的镜头放回来:它那张没拍的单子跟着回来
      for (const r of rows) if (r.state === 'dismissed' && !r.data.shot) await reopenTicket(userId, r.id).catch((error) => console.warn('[storyboard] could not bring the card back:', error?.message));
      return board;
    }
    case 'rename': return write(userId, sessionId, (b) => { const s = shotIn(b, c.shot); if (s.name !== c.was) throw changed(); s.name = cleanName(c.name); });
    case 'move': return write(userId, sessionId, (b) => {
      const s = shotIn(b, c.shot), before = b.shots.map((x) => x.id).join();
      if (c.after === c.shot) return false;
      b.shots.splice(b.shots.indexOf(s), 1);
      insert(b, s, c.after);
      return b.shots.map((x) => x.id).join() === before ? false : undefined;
    });
    case 'order': return write(userId, sessionId, (b) => {
      const now = b.shots.map((s) => s.id).join();
      if (now !== c.was.join() || [...c.order].sort().join() !== [...c.was].sort().join()) throw changed();
      if (now === c.order.join()) return false;
      b.shots.sort((x, y) => c.order.indexOf(x.id) - c.order.indexOf(y.id));
    });
    case 'remove': {
      const rows = await cardsOf(userId, sessionId, c.cards);
      const mine = () => new VideoTicketError(409, 'already_filmed', 'This shot has been filmed, or one of its cards is gone, so only the user can remove it.');
      if (by === 'agent' && (rows.some((r) => r.data.shot) || rows.length < c.cards.length)) throw mine();
      // Agent 删:先把没拍的单子收起来占住。用户抢先点了开拍,这里就收不起来,镜头也就不删
      const put: string[] = [];
      const putBack = async (): Promise<void> => { for (const id of put) await reopenTicket(userId, id).catch((error) => console.warn('[storyboard] the card stays put aside:', id, error?.message)); };
      if (by === 'agent') for (const r of rows) {
        if (r.state === 'draft') try { await dismissTicket(userId, r.id); put.push(r.id); } catch { await putBack(); throw mine(); }
      }
      let board: Storyboard;
      try {
        board = await write(userId, sessionId, (b) => {
          const s = shotIn(b, c.shot);
          if (s.cards.join() !== c.cards.join()) throw changed();
          b.shots.splice(b.shots.indexOf(s), 1);
        });
      } catch (error) { await putBack(); throw error; }
      if (by === 'user') for (const r of rows) if (r.state === 'draft') await dismissTicket(userId, r.id).catch(() => {}); // 刚好被点了开拍:照样拍
      return board;
    }
    case 'pick': {
      const card = CLIP_REF.exec(c.clip)?.[1];
      if (!card || !hasClip(await cardIn(userId, sessionId, card), c.clip)) throw new VideoTicketError(400, 'bad_request', 'clip must name a clip in this chat.');
      return write(userId, sessionId, (b) => { const s = shotIn(b, c.shot); if (!s.cards.includes(card)) throw changed(); if (s.pick === c.clip) return false; s.pick = c.clip; });
    }
    case 'film': return withKeyLock(`storyboard-film:${sessionId}`, () => changeFilm(userId, sessionId, c, by)); // 上一次的单子跟完了再换下一次
    default: throw new VideoTicketError(400, 'bad_request', 'Unknown change.');
  }
}

/** 换整片的设置:没拍的镜头里原来跟整片一致的跟着换。换不成的(云端没答应)就成了「自己的设置」,界面照实写。 */
async function changeFilm(userId: string, sessionId: string, c: Extract<StoryboardChange, { do: 'film' }>, by: 'user' | 'agent'): Promise<Storyboard> {
  await readStoryboard(userId, sessionId); // 读不到就停在这里,先说读不到
  const want = { ...c.was, ...c.set }; // 写的时候核过盘上就是 was
  if (!want.model) throw new VideoTicketError(409, 'no_shots', 'Add a shot first.');
  const { params } = await videosBrain().quote({ model: want.model, resolution: want.resolution, ...(want.ratio ? { ratio: want.ratio } : {}), firstFrame: false, lastFrame: false });
  const film: StoryboardFilm = { model: params.model, ...(want.ratio ? { ratio: params.ratio } : {}), resolution: params.resolution };
  let old: StoryboardFilm = {};
  const board = await write(userId, sessionId, (b) => {
    if (!sameFilm(b.film, c.was)) throw changed();
    old = { ...b.film };
    if (sameFilm(b.film, film)) return false;
    for (const k of ['model', 'ratio', 'resolution'] as const) delete b.film[k]; // 不认识的键留着
    Object.assign(b.film, film);
  });
  if (sameFilm(old, film)) return board;
  // 逐张问价要一会儿,这期间用户可能自己改了哪张:写之前再看一眼还跟着旧的设置才换
  const follows = (t: TicketRow): boolean => t.state === 'draft' && followsFilm(t.data.params, old);
  for (const t of (await cardsOf(userId, sessionId, board.shots.flatMap((s) => s.cards))).filter(follows)) {
    await editTicket(userId, t.id, { params: { model: film.model, resolution: film.resolution, ...(film.ratio ? { ratio: film.ratio } : {}) } }, by, follows)
      .catch((error) => console.warn('[storyboard]', t.id, 'kept its own settings:', error?.message));
  }
  return board;
}

/** 「加一个镜头」:一张空白单子,用整片的设置。写上东西之前哪儿都不出。 */
async function emptyCard(userId: string, sessionId: string): Promise<TicketRow> {
  const { film } = await readStoryboard(userId, sessionId); // 读不到就停在这里,不建单子
  const model = film.model ?? pickVideoModel(await videosBrain().models());
  if (!model) throw new VideoTicketError(409, 'no_model', 'No video model is available.');
  const { folder } = await placeOf(userId, sessionId);
  return (await createTicket({ userId, sessionId, sourceSessionId: sessionId, cwd: folder }, { prompt: '', params: { ...film, model } })).row;
}

/** 从一条片子派生的单子跟着它进分镜:「再来一条」「改一改」是同一个镜头的另一条,「接着拍」是它后面的新镜头。 */
export async function joinDerived(userId: string, source: string, made: TicketRow, kind: 'again' | 'edit' | 'next'): Promise<void> {
  const at = { userId, sessionId: made.sessionId };
  const [session] = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ? AND user_id = ?`, [at.sessionId, userId]);
  const board = await listedStoryboard(userId, at.sessionId, session?.agent_config); // 普通对话没有分镜;读不到时照样能再来一条
  if (!board || !('shots' in board) || !board.shots.some((s) => s.cards.includes(source))) return;
  await write(at.userId, at.sessionId, (b) => {
    const s = b.shots.find((x) => x.cards.includes(source));
    if (!s || has(b, made.id)) return false;
    if (kind === 'next') insert(b, newShot('', made.id), s.id); else s.cards.push(made.id);
  });
}

// ── Agent 写的单子怎么变成镜头 ───────────────────────────────────────────
//   shot 写 "none"              → 不进分镜,以后也不会被一起排进去(单子上记着 noShot)
//   shot 是已有镜头的 id 或名字    → 那个镜头的另一条
//   shot 是新名字                → 排在最后的新镜头
//   没写 shot,分镜里已经有镜头     → 排在最后的新镜头,没有名字
//   没写 shot,还没有分镜          → 回同一句话时已经写过另一张:两张都排进去;没有:只是一张单子
// 新建分镜时,回同一句话时先写的那几张排在它前面:只算没拍的、不是空白的、没写 "none" 的。用户中途插一句话就算下一句。
// 别的单子(更早写的、没记着是回哪句话的)留在对话里不动,要算进片子就用 edit_storyboard 的 add。

/** 建单子之前先认:指的是哪个镜头。那个镜头还有没拍的单子时给回那张单子的 id,该改它,不该再写一张。 */
export function existingShot(board: Storyboard, tickets: TicketRow[], shot: string | undefined): { shot: StoryboardShot; draft?: string } | null {
  const found = shot ? board.shots.find((s) => s.id === shot) ?? board.shots.find((s) => s.name && s.name === cleanName(shot)) : undefined;
  if (!found) return null;
  const draft = found.cards.find((id) => tickets.some((t) => t.id === id && t.state === 'draft'));
  return { shot: found, ...(draft ? { draft } : {}) };
}
/** began = 分镜是这一下才有镜头的。null = 这张不进分镜。 */
export async function placeAgentCard(row: TicketRow, shot: string | undefined): Promise<{ board: Storyboard; began: boolean } | null> {
  if (shot?.trim().toLowerCase() === 'none') return null;
  const { userId, sessionId } = row;
  const waiting = (await listTickets(userId, sessionId)).filter((t) => t.id !== row.id && t.sessionId === sessionId && t.state === 'draft' && !!t.data.turnId && t.data.turnId === row.data.turnId && !t.data.noShot && !isBlankTicket(t));
  let placed = false, began = false;
  const board = await write(userId, sessionId, (b) => {
    if (!b.shots.length && !shot && !waiting.length) return false;
    placed = true; began = !b.shots.length;
    if (has(b, row.id)) return false; // 建单之后、到这里之前,用户已经把它放进去了
    const same = existingShot(b, [], shot)?.shot;
    if (same) { same.cards.push(row.id); return; }
    if (shot && SHOT_ID.test(shot)) throw changed(); // 指名的那个镜头刚被删掉:别拿它的 id 当新镜头的名字
    if (!b.shots.length) for (const t of waiting) b.shots.push(newShot('', t.id));
    b.shots.push(newShot(shot, row.id));
    if (!b.film.model) b.film = filmOf((waiting[0] ?? row).data.params);
  });
  return placed ? { board, began } : null;
}
