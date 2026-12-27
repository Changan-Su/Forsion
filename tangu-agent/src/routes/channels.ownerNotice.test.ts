import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFile } from '../core/tanguHome.js';
import { onNoticeSettingsChange, readNoticeConfig } from '../channels/config.js';
import router from './channels.js';

const state = vi.hoisted(() => ({ multi: false, host: true, send: vi.fn(async () => true) }));
vi.mock('../core/accountScope.js', async orig => ({
  ...await orig<typeof import('../core/accountScope.js')>(), isMultiAccount: () => state.multi,
}));
vi.mock('../core/http.js', () => ({
  authMiddleware: (req: any, _res: any, next: () => void) => { req.user = { userId: 'owner' }; next(); },
}));
vi.mock('../channels/hub.js', () => ({ channelHub: {
  available: () => state.host,
  statusAll: async () => [],
  has: (kind: string) => ['chat', 'shared'].includes(kind),
  service: (kind: string) => ({ multiPeer: kind === 'shared' }),
  ownerNoticeStatus: async () => ({ ...readNoticeConfig().settings, available: true }),
  noticeOwner: state.send,
} }));

let dir: string;
const initial = { channels: { chat: { enabled: true, sessions: false }, ownerNotice: { enabled: false } }, other: 42 };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'notice-route-'));
  vi.stubEnv('TANGU_HOME', dir);
  writeFileSync(configFile(), JSON.stringify(initial));
  state.send.mockClear();
});
afterEach(() => {
  state.host = true;
  state.multi = false;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function call(method: string, body?: unknown, remote = false, url = '/agent/channels/owner-notice', remoteAddress = '127.0.0.1') {
  return new Promise<{ code: number; data?: any }>((resolve, reject) => {
    let code = 200;
    const req = { method, url, body, socket: { remoteAddress }, headers: remote ? { 'x-forsion-remote': 'lan' } : {} };
    const res = {
      status(n: number) { code = n; return this; },
      json(data: unknown) { resolve({ code, data }); },
      sendStatus(n: number) { resolve({ code: n }); },
    };
    router(req as any, res as any, reject);
  });
}

const valid = { count: 2, locale: 'en', deviceName: 'Study Mac', hasPhone: true };

it('exposes the search flag only locally with readable settings', async () => {
  const flag = async (remote = false) => (await call('GET', undefined, remote, '/agent/channels')).data.ownerNoticeEnabled;
  expect(await flag()).toBe(true);
  await call('PUT', { enabled: false });
  expect(await flag()).toBe(false);
  expect(await flag(true)).toBeUndefined();
  writeFileSync(configFile(), '');
  expect(await flag()).toBeUndefined();
});

it.each(['GET', 'POST', 'PUT'])('%s is local and single-account only', async method => {
  expect((await call(method, valid, true)).code).toBe(403);
  expect((await call(method, valid, false, undefined, '192.168.1.5')).code).toBe(403);
  state.host = false;
  expect((await call(method, valid)).code).toBe(404);
  state.host = true;
  state.multi = true;
  expect((await call(method, valid)).code).toBe(404);
  expect(state.send).not.toHaveBeenCalled();
});

it('accepts only structured messages', async () => {
  for (const patch of [{ text: 'arbitrary' }, { count: 0 }, { count: 1.2 }, { locale: 'fr' }, { hasPhone: 1 }, { deviceName: {} }]) {
    expect((await call('POST', { ...valid, ...patch })).code).toBe(400);
  }
  expect(await call('POST', valid)).toEqual({ code: 200, data: { ok: true } });
  expect(state.send).toHaveBeenCalledExactlyOnceWith('owner', valid);
});

it('defaults without writing and merges just the requested preference', async () => {
  const changed = vi.fn();
  const off = onNoticeSettingsChange(changed);
  try {
    expect((await call('GET')).data).toEqual({ enabled: true, channel: 'auto', available: true });
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toEqual(initial);
    expect((await call('PUT', { channel: 'chat' })).data.channel).toBe('chat');
    expect((await call('PUT', { enabled: false })).data.enabled).toBe(false);
    for (const patch of [{ channel: 'shared' }, { channel: 'missing' }, { enabled: 1 }, { text: 'abc' }, {}]) {
      expect((await call('PUT', patch)).code).toBe(400);
    }
    expect(changed).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toEqual({ ...initial, ownerNotice: { enabled: false, channel: 'chat' } });
  } finally { off(); }
});

it.each(['', '{', '{"ownerNotice":null}', '{"ownerNotice":{"enabled":"false"}}'])('does not overwrite unreadable settings (%s)', async raw => {
  writeFileSync(configFile(), raw);
  expect((await call('GET')).code).toBe(503);
  expect((await call('PUT', { enabled: true })).code).toBe(503);
  expect(readFileSync(configFile(), 'utf8')).toBe(raw);
});
