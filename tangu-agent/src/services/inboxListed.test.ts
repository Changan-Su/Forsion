/** listedBefore:按信认「提过了」;没领的奖励到期前最后一天能再提一次;PG 给的 Date 按墙钟当 UTC 读。 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../core/db.js', () => ({ query: async () => [] }));
import { listedBefore } from './inboxListed.js';

const HOUR = 3_600_000;
const reward = JSON.stringify({ items: [{}], claimed: false });
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** 模拟 PGlite / pg:不带时区的 TIMESTAMP 按本地时区读成 Date(墙钟字段 = 存的 UTC 墙钟)。 */
const pgDate = (ms: number) => { const d = new Date(ms); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()); };

describe('listedBefore', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  it('没进过清单 → 不算', () => { expect(listedBefore({ id: 'a' }, new Map(), now)).toBe(false); });
  it('进过 → 算,不管类别', () => { expect(listedBefore({ id: 'a' }, new Map([['a', [now - 5 * 24 * HOUR]]]), now)).toBe(true); });
  it('没领的奖励:最后 24 小时里、这段时间没提过 → 能再提一次', () => {
    const m = new Map([['r', [now - 3 * 24 * HOUR]]]);
    expect(listedBefore({ id: 'r', attachments: reward, expires_at: utc(now + 10 * HOUR) }, m, now)).toBe(false);
    expect(listedBefore({ id: 'r', attachments: reward, expires_at: utc(now + 30 * HOUR) }, m, now)).toBe(true);
    expect(listedBefore({ id: 'r', attachments: reward, expires_at: utc(now - HOUR) }, m, now)).toBe(true); // 过期了不提
    const again = new Map([['r', [now - 3 * 24 * HOUR, now - 2 * HOUR]]]);
    expect(listedBefore({ id: 'r', attachments: reward, expires_at: utc(now + 10 * HOUR) }, again, now)).toBe(true);
  });
  it('PG 回的 Date 与 SQLite 的串同一个判断(不随引擎时区偏;钉在 UTC-8,伦敦冬天是 UTC 测不出来)', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const m = new Map([['r', [now - 3 * 24 * HOUR]]]);
      expect(listedBefore({ id: 'r', attachments: reward, expires_at: pgDate(now + 20 * HOUR) }, m, now)).toBe(false); // 按 UTC 读还剩 20h:能再提
      expect(listedBefore({ id: 'r', attachments: reward, expires_at: pgDate(now + 30 * HOUR) }, m, now)).toBe(true);
      for (const exp of [now + 20 * HOUR, now + 30 * HOUR]) {
        expect(listedBefore({ id: 'r', attachments: reward, expires_at: pgDate(exp) }, m, now))
          .toBe(listedBefore({ id: 'r', attachments: reward, expires_at: utc(exp) }, m, now));
      }
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  });
});
