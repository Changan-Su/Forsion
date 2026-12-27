import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noticeText, noticeReply, selectNoticeTargets, type NoticeRequest } from './ownerNotice.js';
import { configFile } from '../core/tanguHome.js';
import { channelHub } from './hub.js';
import { saveNoticeSettings } from './config.js';

const state = vi.hoisted(() => ({
  db: null as any, locked: false, prompts: [] as any[], create: vi.fn(),
}));
vi.mock('../core/db.js', async orig => ({
  ...await orig<typeof import('../core/db.js')>(),
  query: async (sql: string, params: unknown[] = []) => {
    const stmt = state.db.prepare(sql);
    return stmt.reader ? stmt.all(...params) : (stmt.run(...params), []);
  },
}));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({ profile: { capabilities: { hostExec: true } } }) }));
vi.mock('../services/runStore.js', () => ({ createRun: state.create }));
vi.mock('../services/agentLoop.js', () => ({}));
vi.mock('../services/remoteLock.js', () => ({ remoteLocked: () => state.locked }));
vi.mock('../services/pendingPromptIndex.js', () => ({ listPrompts: () => state.prompts, onPromptChange: vi.fn() }));

const input: NoticeRequest = { count: 1, deviceName: 'Study Mac', locale: 'en', hasPhone: false };
const owner = 'local';
const now = 1_800_000_000_000;
const hour = 3_600_000;
const sent: string[] = [];
const tries: string[] = [];
let dir: string;
let seq = 0;
let off: () => void;
function prompt() {
  return { id: String(++seq), sessionId: 's', createdAt: now - 60_000, remote: null, tool: 'private', sessionTitle: 'private' };
}
function bind(kind: string, at: number | null, peer: string | null = 'dm') {
  state.db.prepare('INSERT INTO tangu_wechat_bindings VALUES (?,?,?,?,?,?,TRUE,?)')
    .run(kind, owner, kind, 'a', peer, at, now);
}
const deliver = () => channelHub.noticeOwner(owner, input);
const status = () => channelHub.ownerNoticeStatus(owner);
const inbound = (text: string, peerId = 'dm') => channelHub.service('chat').handleInbound({ accountId: 'a', peerId, text });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'notice-'));
  vi.stubEnv('TANGU_HOME', dir);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  vi.spyOn(Date, 'now').mockReturnValue(now);
  state.db = new Database(join(dir, 'test.db'));
  state.db.exec(`CREATE TABLE tangu_wechat_bindings (id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT,
    peer_id TEXT, owner_last_inbound_at BIGINT, is_active BOOLEAN, updated_at BIGINT);
    CREATE TABLE tangu_channel_replies (channel TEXT, state TEXT);
    CREATE TABLE global_settings ("key" TEXT PRIMARY KEY, value TEXT);`);
  state.locked = false;
  state.prompts = [prompt()];
  tries.length = sent.length = 0;
  off = channelHub.registerChannel({
    driver: {
      kind: 'chat', start: async () => {}, stop() {}, status: () => [], verify: async () => ({ accountId: 'a', label: 'Chat' }),
      send: async () => ({ ok: false }), proactiveWindowHours: 2,
    },
    name: { zh: '聊天', en: 'Chat' }, fields: [],
  });
  const channels: Record<string, unknown> = {};
  for (const kind of channelHub.kinds()) {
    channels[kind] = { enabled: true, locale: 'zh' };
    vi.spyOn(channelHub.service(kind).driver, 'status').mockReturnValue([{ accountId: 'a', running: true }]);
    vi.spyOn(channelHub.service(kind).driver, 'send').mockImplementation(async (_a, _p, text) => {
      tries.push(kind);
      sent.push(text);
      return { ok: true };
    });
  }
  writeFileSync(configFile(), JSON.stringify({ channels }));
});
afterEach(() => {
  vi.restoreAllMocks();
  off();
  state.db.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('delivery', () => {
  it('auto stops at the first success and uses the UI language', async () => {
    bind('qq', now);
    bind('telegram', now - hour);
    bind('chat', now - 1);
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['chat']);
    expect(sent).toEqual(['1 task on “Study Mac” needs your attention.\nTo stop these, go to Settings → Channels.']);
  });
  it('retries explicit failures in order, with unknown time before QQ', async () => {
    bind('qq', now);
    bind('telegram', null);
    bind('chat', now - 10);
    bind('wechat', now - hour);
    for (const kind of ['chat', 'wechat', 'telegram']) {
      vi.mocked(channelHub.service(kind).driver.send).mockImplementation(async () => { tries.push(kind); return { ok: false }; });
    }
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['chat', 'wechat', 'telegram', 'qq']);
  });
  it('never changes the selected channel and consumes the hint only on success', async () => {
    bind('telegram', now);
    bind('chat', now - 50);
    saveNoticeSettings({ channel: 'chat' });
    vi.mocked(channelHub.service('chat').driver.send).mockResolvedValueOnce({ ok: false });
    expect(await deliver()).toBe(false);
    expect(sent).toEqual([]);
    expect(await deliver()).toBe(true);
    expect(sent[0]).toContain('To stop');
    expect(state.db.prepare('SELECT value FROM global_settings WHERE "key"=?').get('owner_notice_sent')).toEqual({ value: '1' });
    state.db.close();
    state.db = new Database(join(dir, 'test.db'));
    state.prompts = [prompt()];
    expect(await deliver()).toBe(true);
    expect(sent[1]).toBe('1 task on “Study Mac” needs your attention.');
    expect(tries).toEqual(['chat', 'chat']);
  });
  it('excludes stale, missing, and unknown window timestamps, including the 24-hour boundary', async () => {
    bind('wechat', now - 24 * hour);
    bind('chat', null);
    expect(await status()).toMatchObject({ enabled: true, available: false, reason: 'expired' });
    expect(await deliver()).toBe(false);
    state.db.prepare('UPDATE tangu_wechat_bindings SET owner_last_inbound_at = ? WHERE channel = ?').run(now - 24 * hour + 1, 'wechat');
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['wechat']);
    saveNoticeSettings({ channel: 'chat' });
    expect(await status()).toMatchObject({ available: false, reason: 'selected' });
  });
  it('rechecks enabled, group ownership, unbound peers and multiPeer', async () => {
    bind('telegram', now, '-123');
    bind('qq', now, 'group:1');
    bind('wechat', now, null);
    bind('chat', now);
    writeFileSync(configFile(), JSON.stringify({ channels: { telegram: { enabled: true }, chat: { enabled: false }, qq: { enabled: true } } }));
    expect(await status()).toMatchObject({ available: false, reason: 'unbound' });
    const target = { kind: 'chat', enabled: true, multiPeer: true, peer: 'dm', busy: false, lastInbound: now };
    expect(selectNoticeTargets([target], 'chat', now).ready).toEqual([]);
    expect(await deliver()).toBe(false);
    expect(sent).toEqual([]);
  });
  it.each(['approval', 'inquiry'])('skips a chat with an open %s', async kind => {
    bind('chat', now);
    const queue = (channelHub.service('chat') as any).prompts;
    queue.set('a:dm', [{ kind }]);
    expect(await status()).toMatchObject({ available: false, reason: 'busy' });
    expect(await deliver()).toBe(false);
    queue.clear();
    expect(await status()).toMatchObject({ available: true });
  });
  it('checks lock, setting, stale count and repeated requests at dispatch', async () => {
    bind('telegram', null);
    state.locked = true;
    expect(await deliver()).toBe(false);
    state.locked = false;
    saveNoticeSettings({ enabled: false });
    expect(await deliver()).toBe(false);
    saveNoticeSettings({ enabled: true });
    state.prompts.push({ ...prompt(), sessionId: 'other' });
    expect(await deliver()).toBe(false);
    state.prompts.pop();
    expect(await Promise.all([deliver(), deliver()])).toEqual([true, true]); // the second only learns it was delivered
    expect(sent).toHaveLength(1);
  });
  it('skips a stopped driver and a chat whose owner just changed', async () => {
    bind('chat', now);
    bind('telegram', now - 5);
    const old = await channelHub.service('chat').activeBinding(owner);
    vi.spyOn(channelHub.service('chat'), 'activeBinding').mockResolvedValueOnce(old);
    state.db.prepare("UPDATE tangu_wechat_bindings SET peer_id = 'someone-new' WHERE channel = 'chat'").run();
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['telegram']);
    state.prompts = [prompt()];
    for (const kind of ['chat', 'telegram']) vi.mocked(channelHub.service(kind).driver.status).mockReturnValue([{ accountId: 'a', running: false }]);
    expect((await status()).available).toBe(false);
    expect(await deliver()).toBe(false);
  });
  it('keeps working when another channel cannot be read', async () => {
    bind('telegram', now);
    vi.spyOn(channelHub.service('chat'), 'activeBinding').mockRejectedValue(new Error('busy'));
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['telegram']);
  });
  it('does not fall back if the emergency stop takes effect during delivery', async () => {
    bind('telegram', now);
    bind('qq', now);
    vi.mocked(channelHub.telegramDriver.send).mockImplementation(async () => { state.locked = true; return { ok: false }; });
    expect(await deliver()).toBe(false);
    expect(sent).toEqual([]);
  });

  it('does not send on an unreadable config or guess that a throwing driver failed', async () => {
    bind('chat', now);
    bind('qq', now);
    vi.mocked(channelHub.service('chat').driver.send).mockRejectedValueOnce(new Error('unknown delivery'));
    await expect(deliver()).rejects.toThrow('unknown delivery');
    writeFileSync(configFile(), '{');
    await expect(deliver()).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});

describe('owner messages', () => {
  it('a synthetic plan kickoff does not renew the proactive window', async () => {
    bind('chat', now - 3 * hour);
    writeFileSync(configFile(), JSON.stringify({ channels: { chat: { enabled: true, sessions: false } } }));
    const service = channelHub.service('chat') as any;
    service.kickoffPlan({ accountId: 'a', peerId: 'dm' });
    await Promise.all(service.inboundChains.values());
    expect((await status()).reason).toBe('expired');
  });

  it('a real approval card takes priority over a previous reminder', async () => {
    bind('chat', now);
    expect(await deliver()).toBe(true);
    const queue = (channelHub.service('chat') as any).prompts;
    queue.set('a:dm', [{ kind: 'approval', localOnly: true }]);
    try {
      expect(await inbound('批准')).not.toBe(noticeReply(input));
      expect(queue.get('a:dm')).toHaveLength(1);
      expect(state.create).not.toHaveBeenCalled();
    } finally { queue.clear(); }
  });

  it('records only the actual owner and still receives when the update fails', async () => {
    bind('chat', null);
    writeFileSync(configFile(), JSON.stringify({ channels: { chat: { enabled: true, sessions: false } } }));
    await inbound('hello', 'group:7');
    await inbound('hello', 'stranger');
    expect((await status()).available).toBe(false);
    const reply = await inbound('hello');
    state.db.close();
    state.db = new Database(join(dir, 'test.db'));
    expect((await status()).available).toBe(true);
    expect(state.db.prepare('SELECT owner_last_inbound_at FROM tangu_wechat_bindings').get()).toEqual({ owner_last_inbound_at: now });
    state.db.exec('ALTER TABLE tangu_wechat_bindings DROP COLUMN owner_last_inbound_at');
    expect(await inbound('hello')).toBe(reply);
  });
  it('answers verdicts only in the receiving chat while the reported prompt still waits', async () => {
    bind('chat', now);
    bind('telegram', null);
    expect(await deliver()).toBe(true);
    expect(tries).toEqual(['chat']);
    for (const text of ['批准', '拒绝', 'YES', '👍']) expect(await inbound(text)).toBe(noticeReply(input));
    expect(state.create).not.toHaveBeenCalled();
    writeFileSync(configFile(), JSON.stringify({ channels: { chat: { enabled: true, sessions: false }, telegram: { enabled: true, sessions: false } } }));
    expect(await channelHub.service('telegram').handleInbound({ accountId: 'a', peerId: 'dm', text: 'yes' })).not.toBe(noticeReply(input));
    state.prompts = [prompt()];
    expect(await inbound('批准')).not.toBe(noticeReply(input));
  });
  it('stops answering for the reminder once the owner says something else', async () => {
    bind('chat', now);
    writeFileSync(configFile(), JSON.stringify({ channels: { chat: { enabled: true, sessions: false } } }));
    expect(await deliver()).toBe(true);
    expect(await inbound('好')).toBe(noticeReply(input));
    await inbound('/status');
    expect(await inbound('好')).not.toBe(noticeReply(input));
  });
});

it('uses fixed bilingual text, device sanitization, singular/plural, and optional phone guidance', () => {
  const zh = { ...input, locale: 'zh' as const, count: 2, deviceName: '书房\n的\x00 Mac', hasPhone: true };
  expect(noticeText(zh, true)).toBe('「书房的 Mac」上有 2 件事在等你处理。\n不想收到，在 设置 → 通道 里关。');
  expect(noticeText(zh, false, true)).toBe('「书房的 Mac」上有 2 件事在等你处理。回「看看」可以在这里处理。');
  expect(noticeText(input, false, true)).toBe('1 task on “Study Mac” needs your attention. Reply “show” to handle it here.');
  expect(noticeReply(zh)).toBe('这里批不了：要批的内容没有发到聊天里。请回到「书房的 Mac」，或打开手机上的 Forsion 处理。');
  expect(noticeReply({ ...zh, hasPhone: false })).toBe('这里批不了：要批的内容没有发到聊天里。请回到「书房的 Mac」处理。');
  expect(noticeText({ ...input, count: 2 }, false)).toBe('2 tasks on “Study Mac” need your attention.');
  expect(noticeReply(input)).toBe('You can’t approve this here because the details weren’t sent to this chat. Go back to “Study Mac” to handle it.');
  expect(noticeReply({ ...input, hasPhone: true })).toContain('Go back to “Study Mac”, or open Forsion on your phone.');
  expect(noticeText({ ...input, deviceName: '\u2028\r\u202e' }, false)).toContain('“this computer”');
  expect(noticeText({ ...zh, deviceName: ' ' }, false)).toContain('「这台电脑」');
  expect(noticeText({ ...input, deviceName: '🐦'.repeat(61) }, false)).toContain('“' + '🐦'.repeat(60) + '”');
});
