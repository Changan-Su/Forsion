/** 对话里主动推荐商店插件的闸和状态。库用真 SQLite(ON CONFLICT / RETURNING 是这里要钉的东西)。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE store_offers (user_id TEXT, item_id TEXT, session_id TEXT, status TEXT, created_at BIGINT, decided_at BIGINT, PRIMARY KEY (user_id, item_id))`);
  h.db.exec(`CREATE TABLE muse_cards (id TEXT, user_id TEXT, kind TEXT, target_key TEXT)`);
  return { query: async (sql: string, params: any[] = []) => { const st = h.db.prepare(sql); return st.reader ? st.all(...params) : (st.run(...params), []); } };
});
import { answerOffer, offerStates, offeredBefore, offersPaused, reserveOffer } from './storeOffers.js';

const NOW = 1_800_000_000_000, DAY = 86_400_000;
beforeEach(() => { h.db.exec('DELETE FROM store_offers; DELETE FROM muse_cards'); });

describe('主动推荐的闸', () => {
  it('同一条对话只提一次,同一个插件只提一次,一周最多三次;过了一周恢复', async () => {
    expect(await reserveOffer('u', 's1', 'a', NOW)).toBeNull();
    expect(await reserveOffer('u', 's1', 'b', NOW)).toContain('this conversation');
    expect(await reserveOffer('u', 's2', 'a', NOW)).toContain('already been offered');
    expect(await reserveOffer('u', 's2', 'b', NOW)).toBeNull();
    expect(await reserveOffer('u', 's3', 'c', NOW)).toBeNull();
    expect(await reserveOffer('u', 's4', 'd', NOW)).toContain('this week');
    expect(await offersPaused('u', 's4', NOW)).toContain('this week');
    expect(await reserveOffer('u', 's1', 'd', NOW + 8 * DAY)).toContain('this conversation');
    expect(await reserveOffer('u', 's4', 'd', NOW + 8 * DAY)).toBeNull();
    expect(await reserveOffer('other', 's1', 'a', NOW)).toBeNull();
  });
  it('同一轮并行推荐两个,只成一个', async () => {
    const got = await Promise.all([reserveOffer('u', 's', 'a', NOW), reserveOffer('u', 's', 'b', NOW)]);
    expect(got.filter((r) => r === null)).toHaveLength(1);
  });
  it('Muse 发过的插件卡也算提过', async () => {
    h.db.prepare(`INSERT INTO muse_cards VALUES ('1', 'u', 'plugin', 'plugin:a')`).run();
    expect(await offeredBefore('u', 'a')).toBe(true);
    expect(await offeredBefore('u', 'b')).toBe(false);
    expect(await reserveOffer('u', 's', 'a', NOW)).toContain('already been offered');
  });
});

describe('用户的回应', () => {
  it('不感兴趣可以撤销;撤销之后仍算提过;没提过的没有状态', async () => {
    await reserveOffer('u', 's', 'a', NOW);
    expect(await offerStates('u', ['a', 'b'])).toEqual({ a: 'shown' });
    expect(await answerOffer('u', 'a', 'dismiss')).toBe('dismissed');
    await reserveOffer('u', 's9', 'a', NOW); // 再推一次不会覆盖用户的回应
    expect(await offerStates('u', ['a'])).toEqual({ a: 'dismissed' });
    expect(await answerOffer('u', 'a', 'undo')).toBe('shown');
    expect(await offeredBefore('u', 'a')).toBe(true);
    expect(await answerOffer('u', 'missing', 'dismiss')).toBeNull();
    expect(await answerOffer('other', 'a', 'dismiss')).toBeNull();
  });
});
