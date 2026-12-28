/** Telegram 驱动报的账号必须是当前 token 的机器人:补发据此判断「还是原来那个账号」。 */
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ token: 'A' }));
vi.mock('./config.js', () => ({ channelSettings: () => ({ botToken: state.token }) }));
import { TelegramChannel } from './telegram.js';

const ids: Record<string, number> = { A: 1, B: 2 };
let online = true;
vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  if (!online) throw new Error('fetch failed');
  const [, token, method] = /bot([^/]+)\/(\w+)$/.exec(url)!;
  if (method === 'getUpdates') return new Promise(() => {});
  return { status: 200, ok: true, json: async () => ({ ok: true, result: { id: ids[token] } }) };
}));
const account = (d: TelegramChannel) => d.status()[0].accountId;
afterEach(() => { online = true; state.token = 'A'; vi.useRealTimers(); });

it('stops reporting the old bot as soon as the token changes', async () => {
  const d = new TelegramChannel();
  await d.verify();
  expect(account(d)).toBe('tg:1');
  state.token = 'B';
  expect(account(d)).toBe('tg');
  await d.start(async () => '');
  await vi.waitFor(() => expect(account(d)).toBe('tg:2'));
  d.stop();
});

it('keeps trying to identify itself when the network was down at start', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  online = false;
  const d = new TelegramChannel();
  await d.start(async () => '');
  await vi.advanceTimersByTimeAsync(100);
  await new Promise((r) => setImmediate(r));
  expect(account(d)).toBe('tg');
  online = true;
  for (let i = 0; i < 40 && account(d) === 'tg'; i++) { await vi.advanceTimersByTimeAsync(1000); await new Promise((r) => setImmediate(r)); }
  expect(account(d)).toBe('tg:1');
  d.stop();
});
