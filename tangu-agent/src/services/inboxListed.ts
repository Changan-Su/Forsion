/**
 * 哪些信 Muse 已经摆到用户面前过(12-06):按信认,不按卡认。
 *
 * 从前唯一的闸是「24 小时一张收件箱清单」—— 一封信只要还没读,过了 24 小时就又进下一张清单,
 * 用户点「知道了」也只收卡不碰信,于是同一封退款通知被提了五遍。现在一封信进过任何一张清单(不管那张卡是
 * 还挂着、点了「知道了」还是逐条处理完),之后的简报、清单和 inbox_read 都把它当「提过了」;
 * 唯一的例外是没领的奖励:到期前 24 小时内、且这段时间里还没提过,可以再提一次(过期就领不到了)。
 *
 * 真源是 muse_cards 里 inbox-list 卡的 payload.items[].id(建卡时引擎从库里挑的,不是模型写的),不另加列。
 */
import { query } from '../core/db.js';
import { unclaimedAttachment } from './inboxCategory.js';

const DAY_MS = 86_400_000;

/** 信 id → 进过清单的时刻(毫秒,升序)。读失败抛给调用方:当「不知道」处理,别当「没提过」。 */
export async function inboxListings(userId: string): Promise<Map<string, number[]>> {
  const rows = await query<any[]>(`SELECT payload, created_at FROM muse_cards WHERE user_id = ? AND kind = 'inbox-list'`, [userId]);
  const out = new Map<string, number[]>();
  for (const r of rows || []) {
    let items: unknown;
    try { items = JSON.parse(String(r.payload))?.items; } catch { continue; } // 脏行:这张卡里有哪些信说不清,跳过
    if (!Array.isArray(items)) continue;
    const at = Number(r.created_at) || 0;
    for (const i of items) {
      const id = typeof i?.id === 'string' ? i.id : '';
      if (!id) continue;
      const list = out.get(id);
      if (list) list.push(at); else out.set(id, [at]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

/** expires_at(TIMESTAMP,不带时区,存的是 UTC 墙钟)→ 毫秒。SQLite 回 'YYYY-MM-DD HH:MM:SS';PGlite / pg 回 Date,
 *  但它们把不带时区的值按引擎本地时区读(Codex 12-06 在 America/Los_Angeles 实测:12:00 读成 20:00Z),
 *  所以 Date 取它的本地墙钟字段再当 UTC 拼回去。认不出 → NaN。 */
function utcMs(v: unknown): number {
  if (v instanceof Date) return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds());
  const s = String(v ?? '').trim();
  if (!s) return NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(' ', 'T') : `${s.slice(0, 19).replace(' ', 'T')}Z`);
}

/** 这封信算不算已经提过(纯函数)。没领的奖励在到期前最后 24 小时、且这段时间里没提过 → 不算,可以再提一次。 */
export function listedBefore(
  r: { id: string; attachments?: unknown; expires_at?: unknown },
  listings: Map<string, number[]>,
  now = Date.now(),
): boolean {
  const at = listings.get(r.id);
  if (!at?.length) return false;
  if (unclaimedAttachment(r)) {
    const expires = utcMs(r.expires_at);
    const lastDay = expires - DAY_MS;
    if (Number.isFinite(expires) && now >= lastDay && now < expires && at.every((t) => t < lastDay)) return false;
  }
  return true;
}
