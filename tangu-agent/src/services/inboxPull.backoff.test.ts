/** 凭据被拒(401)时拉长间隔、同一段只记一行;拉成功一次回到 5 分钟。别的失败照旧每轮记、间隔不变。 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({ fail: null as null | string, calls: 0, logs: [] as string[] }));
vi.mock('../core/db.js', () => ({ query: vi.fn(async () => []) }));
vi.mock('../channels/forward.js', () => ({ forwardInboxToChannels: () => {} }));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { capabilities: { hostExec: true } },
    host: { log: (m: string) => st.logs.push(m) },
    brain: { inbox: { listBroadcasts: async () => { st.calls++; if (st.fail) throw new Error(st.fail); return []; } } },
  }),
}));

import { startInboxPull, stopInboxPull } from './inboxPull.js';

const MIN = 60_000;
async function advance(ms: number) { await vi.advanceTimersByTimeAsync(ms); }

describe('inboxPull × 401 退避', () => {
  afterEach(() => { stopInboxPull(); vi.useRealTimers(); st.fail = null; st.calls = 0; st.logs = []; });

  it('401:间隔 10、20、40 分钟……,只记一行;成功后回到 5 分钟', async () => {
    vi.useFakeTimers();
    st.fail = 'brain /api/brain/inbox/broadcasts 401';
    startInboxPull();
    await advance(15_000);
    expect(st.calls).toBe(1);
    await advance(5 * MIN);
    expect(st.calls, '不是 5 分钟后再拉').toBe(1);
    await advance(5 * MIN);
    expect(st.calls).toBe(2); // 第一次之后 10 分钟
    await advance(20 * MIN);
    expect(st.calls).toBe(3); // 再 20 分钟
    await advance(24 * 60 * MIN);
    expect(st.calls, '一天里最多十来次,不是 288 次').toBeLessThan(12);
    expect(st.logs.length).toBe(1);
    expect(st.logs[0]).toMatch(/401 \(backing off\)$/);

    st.fail = null;
    await advance(6 * 60 * MIN); // 退避到顶 6 小时,这一轮成功
    const after = st.calls;
    await advance(5 * MIN);
    expect(st.calls, '成功后回到 5 分钟一轮').toBe(after + 1);
  });

  it('别的失败(断网 / 5xx):照旧每 5 分钟一轮,每轮记一行', async () => {
    vi.useFakeTimers();
    st.fail = 'brain /api/brain/inbox/broadcasts 502';
    startInboxPull();
    await advance(15_000 + 10 * MIN);
    expect(st.calls).toBe(3);
    expect(st.logs.length).toBe(3);
  });
});
