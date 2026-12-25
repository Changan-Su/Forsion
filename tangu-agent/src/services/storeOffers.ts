/**
 * 对话里主动推荐过的商店插件(store_offers):一个插件一行,记它在哪条对话里提过、用户怎么回应。
 *
 * 不放进 muse_cards:那张表牵着 Muse 每周一张的额度、待处理清单和遥测,对话里的推荐不该占它们。
 * 但「提过 / 不感兴趣」两边共用:Muse 建卡前查这里,这里也查 Muse 发过的插件卡。
 *
 * 用户自己开口找插件时不查这些闸(asked)。
 */
import { query } from '../core/db.js';

export type StoreOfferStatus = 'shown' | 'dismissed' | 'installed';

const WEEK_MS = 7 * 86_400_000;
/** 一条对话最多主动推荐一次;一周最多三次。 */
const PER_WEEK = 3;

/** 这个插件之前主动提过吗(对话或 Muse,包括用户点了不感兴趣的)。 */
export async function offeredBefore(userId: string, itemId: string): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT 1 FROM store_offers WHERE user_id = ? AND item_id = ? UNION ALL SELECT 1 FROM muse_cards WHERE user_id = ? AND target_key = ? LIMIT 1`,
    [userId, itemId, userId, `plugin:${itemId}`],
  );
  return !!rows?.length;
}

/** 这条对话提过了,或这一周提够了。 */
export async function offersPaused(userId: string, sessionId: string, now = Date.now()): Promise<string | null> {
  const recent = await query<any[]>(`SELECT session_id, created_at FROM store_offers WHERE user_id = ? AND (session_id = ? OR created_at > ?)`, [userId, sessionId, now - WEEK_MS]);
  if ((recent || []).some((r) => r.session_id === sessionId)) return 'this conversation already had one plugin offer.';
  if ((recent || []).length >= PER_WEEK) return 'they have had enough plugin offers this week.';
  return null;
}

/**
 * 占一次主动推荐:过闸和记录是同一条语句,同一轮并行调用两次也只会成一次。null = 占到了;否则是拒绝理由(英文,回给模型)。
 */
export async function reserveOffer(userId: string, sessionId: string, itemId: string, now = Date.now()): Promise<string | null> {
  const rows = await query<any[]>(
    `INSERT INTO store_offers (user_id, item_id, session_id, status, created_at)
     SELECT ?, ?, ?, 'shown', ?
     WHERE NOT EXISTS (SELECT 1 FROM store_offers WHERE user_id = ? AND (item_id = ? OR session_id = ?))
       AND NOT EXISTS (SELECT 1 FROM muse_cards WHERE user_id = ? AND target_key = ?)
       AND (SELECT COUNT(*) FROM store_offers WHERE user_id = ? AND created_at > ?) < ${PER_WEEK}
     ON CONFLICT (user_id, item_id) DO NOTHING RETURNING item_id`,
    [userId, itemId, sessionId, now, userId, itemId, sessionId, userId, `plugin:${itemId}`, userId, now - WEEK_MS],
  );
  if (rows?.length) return null;
  return await offeredBefore(userId, itemId) ? 'they have already been offered this plugin.' : await offersPaused(userId, sessionId, now) ?? 'another offer was just made.';
}

/** 这些插件里,主动推荐过的各是什么状态。用户自己要来的卡不在里面。 */
export async function offerStates(userId: string, itemIds: string[]): Promise<Record<string, StoreOfferStatus>> {
  const ids = [...new Set(itemIds)].slice(0, 12);
  if (!ids.length) return {};
  const rows = await query<any[]>(`SELECT item_id, status FROM store_offers WHERE user_id = ? AND item_id IN (${ids.map(() => '?').join(', ')})`, [userId, ...ids]);
  return Object.fromEntries((rows || []).map((r) => [String(r.item_id), r.status as StoreOfferStatus]));
}

/** 在商店里点「不感兴趣」:没提过的插件也记得住,对话和 Muse 从此不提它。不占每周次数(created_at 为 0)。 */
export async function dismissPlugin(userId: string, itemId: string, now = Date.now()): Promise<void> {
  await query(
    `INSERT INTO store_offers (user_id, item_id, session_id, status, created_at, decided_at) VALUES (?, ?, '', 'dismissed', 0, ?)
     ON CONFLICT (user_id, item_id) DO UPDATE SET status = 'dismissed', decided_at = excluded.decided_at`, [userId, itemId, now]);
}
/** 从「不感兴趣」里拿回来。只在商店里点掉的整行删掉,以后还能提;对话或 Muse 提过的仍算提过,不会再主动提。
 *  Muse 那张卡的状态不动,在这里留一行 shown 盖过它(见 dismissedPlugins)。 */
export async function restorePlugin(userId: string, itemId: string): Promise<void> {
  const [muse] = (await query<any[]>(`SELECT 1 AS x FROM muse_cards WHERE user_id = ? AND target_key = ? AND kind = 'plugin' AND status = 'dismissed' LIMIT 1`, [userId, `plugin:${itemId}`])) || [];
  if (muse) await query(`INSERT INTO store_offers (user_id, item_id, session_id, status, created_at) VALUES (?, ?, '', 'shown', 0) ON CONFLICT (user_id, item_id) DO NOTHING`, [userId, itemId]);
  else await query(`DELETE FROM store_offers WHERE user_id = ? AND item_id = ? AND created_at = 0`, [userId, itemId]);
  await query(`UPDATE store_offers SET status = 'shown', decided_at = NULL WHERE user_id = ? AND item_id = ? AND status = 'dismissed'`, [userId, itemId]);
}
/** 点过「不感兴趣」的插件,新的在前:对话里、Muse 那张卡上、商店里点的都算。 */
export async function dismissedPlugins(userId: string): Promise<string[]> {
  const rows = await query<any[]>(
    `SELECT item_id AS id, decided_at AS at FROM store_offers WHERE user_id = ? AND status = 'dismissed'
     UNION SELECT SUBSTR(m.target_key, 8) AS id, m.decided_at AS at FROM muse_cards m WHERE m.user_id = ? AND m.kind = 'plugin' AND m.status = 'dismissed' AND m.target_key LIKE 'plugin:%'
       AND NOT EXISTS (SELECT 1 FROM store_offers o WHERE o.user_id = m.user_id AND o.item_id = SUBSTR(m.target_key, 8))
     ORDER BY at DESC`, [userId, userId]);
  return (rows || []).map((r) => String(r.id));
}

/** 用户在卡上的回应。撤销把它放回「提过」,不会让它重新被推荐。没有这条记录 → null。 */
export async function answerOffer(userId: string, itemId: string, action: 'dismiss' | 'undo' | 'installed', now = Date.now()): Promise<StoreOfferStatus | null> {
  const status: StoreOfferStatus = action === 'dismiss' ? 'dismissed' : action === 'installed' ? 'installed' : 'shown';
  const rows = await query<any[]>(
    `UPDATE store_offers SET status = ?, decided_at = ? WHERE user_id = ? AND item_id = ? RETURNING status`,
    [status, action === 'undo' ? null : now, userId, itemId],
  );
  return rows?.length ? status : null;
}
