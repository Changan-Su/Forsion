/** 多账号引擎不起广播拉取:没有自己的账号(只有云端地址、没有令牌),拉了只会每轮 401。单账号本地形态照旧起。 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const multi = vi.hoisted(() => ({ on: false }));
vi.mock('../core/accountScope.js', () => ({ isMultiAccount: () => multi.on }));
vi.mock('../core/db.js', () => ({ query: vi.fn(async () => []) }));
vi.mock('../channels/forward.js', () => ({ forwardInboxToChannels: () => {} }));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ profile: { capabilities: { hostExec: true } }, host: { log() {} }, brain: { inbox: { listBroadcasts: async () => [] } } }),
}));

import { startInboxPull, stopInboxPull } from './inboxPull.js';

describe('startInboxPull × 多账号引擎', () => {
  afterEach(() => { stopInboxPull(); vi.useRealTimers(); });

  it('多账号模式:不排定时器', () => {
    vi.useFakeTimers();
    multi.on = true;
    startInboxPull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('单账号本地形态:照旧起(首拉 + 每 5 分钟)', () => {
    vi.useFakeTimers();
    multi.on = false;
    startInboxPull();
    expect(vi.getTimerCount()).toBe(2);
  });
});
