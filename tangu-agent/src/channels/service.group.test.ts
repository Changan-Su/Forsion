import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelInbound } from './types.js';

const state = vi.hoisted(() => ({
  db: null as any, dir: '', enabled: true,
  events: new Map<string, (event: any) => void>(),
  create: vi.fn(async (_run: any) => {}),
  abort: vi.fn(), approve: vi.fn(() => true), answer: vi.fn(() => true), forward: vi.fn(),
}));
vi.mock('../core/db.js', () => ({
  getDbType: () => 'sqlite',
  getOlderThanSql: (col: string, min: number) => `${col} < datetime('now', '-${min} minutes')`,
  query: async (sql: string, params: any[] = []) => {
    const stmt = state.db.prepare(sql);
    return stmt.reader ? stmt.all(...params) : (stmt.run(...params), []);
  },
}));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { appId: 'tangu', defaultModelId: 'model', capabilities: { hostExec: true } },
    state: {
      autoCreateSession: async (s: any) => state.db.prepare('INSERT INTO chat_sessions (id,user_id,title,model_id) VALUES (?,?,?,?)').run(s.id, s.userId, s.title, s.modelId),
      getAgentConfig: async (id: string) => state.db.prepare('SELECT agent_config FROM chat_sessions WHERE id=?').get(id)?.agent_config,
      setAgentConfig: async (id: string, json: string) => state.db.prepare('UPDATE chat_sessions SET agent_config=? WHERE id=?').run(json, id),
    },
  }),
}));
vi.mock('../services/runStore.js', () => ({ createRun: state.create, listEventsFrom: async () => [] }));
vi.mock('../services/agentLoop.js', () => ({ abortRun: state.abort, enqueueRun: vi.fn(), sessionHasActiveRun: () => false }));
vi.mock('../services/eventBus.js', () => ({
  subscribe: (id: string, listener: (event: any) => void) => {
    state.events.set(id, listener);
    return () => state.events.delete(id);
  },
}));
vi.mock('../services/approvals.js', async (orig) => ({
  ...(await orig<typeof import('../services/approvals.js')>()),
  resolveApproval: state.approve, approvalLocalOnly: () => false,
}));
vi.mock('../services/inquiries.js', () => ({ resolveInquiry: state.answer }));
vi.mock('../services/remoteLock.js', () => ({ remoteLocked: () => false }));
vi.mock('../agents/agentRegistry.js', () => ({
  readAgentsMeta: () => ({ defaultSlug: 'assistant' }), isValidSlug: () => true,
  getAgent: async () => null, listAgents: async () => [], agentCapOf: () => null,
}));
vi.mock('../agents/standIn.js', () => ({
  resolveRunIdentity: async (slug: string) => ({ slug }), isStandInSlugShape: () => false,
}));
vi.mock('./forward.js', () => ({ forwardInboxToChannels: state.forward }));
vi.mock('./config.js', () => ({
  channelSettings: (kind: string) => ({
    enabled: state.enabled && kind === 'chat', sessions: true, locale: 'zh', approvalMode: 'auto-edit',
    modelId: 'model', inboxForward: { enabled: true, senders: 'all' },
  }),
  CHANNEL_DIR_NAME: {}, channelWorkspaceDir: (kind: string) => path.join(state.dir, kind),
}));

import { isGroupPeer } from './groupPeer.js';
import { channelHub } from './hub.js';
import { recordOwed } from './owedReplies.js';
import { QQChannel } from './qq.js';
import { ChannelService } from './service.js';
import { TelegramChannel } from './telegram.js';
import { workspaceRun } from '../workspace/runs.js';
import { readTask, saveTask } from '../workspace/taskStore.js';

const services: ChannelService[] = [];
const unregister: Array<() => void> = [];
const owner = 'owner';
const group = 'group:12345678';
const refused = '这里是群聊,我不处理群里的消息。';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const mail = (): any[] => state.db.prepare('SELECT * FROM inbox_messages').all();
const binding = (id = 'b'): any => state.db.prepare('SELECT * FROM tangu_wechat_bindings WHERE id = ?').get(id);
const owedState = (id: string) => state.db.prepare('SELECT state FROM tangu_channel_replies WHERE run_id=?').get(id).state;
const status = async (kind: string, user = owner) => (await channelHub.statusAll(user)).find((s) => s.kind === kind);

beforeEach(() => {
  vi.clearAllMocks();
  state.events.clear();
  state.enabled = true;
  state.dir = mkdtempSync(path.join(tmpdir(), 'channel-group-'));
  vi.stubEnv('TANGU_HOME', state.dir);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  state.db = new Database(':memory:');
  state.db.exec(`
    CREATE TABLE tangu_wechat_bindings (id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT, peer_id TEXT, session_id TEXT,
      remote_approval_mode TEXT DEFAULT 'auto-edit', is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE tangu_wechat_accounts (id TEXT PRIMARY KEY, user_id TEXT, wx_user_id TEXT, channel TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, model_id TEXT, agent_config TEXT, project_path TEXT, projectless BOOLEAN DEFAULT FALSE);
    CREATE TABLE agent_runs (id TEXT PRIMARY KEY, session_id TEXT, user_id TEXT, status TEXT, input TEXT, result TEXT, cancel_requested TEXT, resumed_by TEXT);
    CREATE TABLE tangu_channel_replies (run_id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT, peer_id TEXT, binding_id TEXT, state TEXT, attempts INTEGER, created_at TIMESTAMP);
    CREATE TABLE inbox_messages (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT, title_en TEXT, body_en TEXT, sender_kind TEXT, sender_id TEXT, idempotency_key TEXT);
    CREATE UNIQUE INDEX inbox_key ON inbox_messages(user_id, sender_kind, sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
});
afterEach(async () => {
  for (const svc of services.splice(0)) svc.detachForExit();
  channelHub.stopAll();
  for (const off of unregister.splice(0)) off();
  await flush();
  state.db.close();
  rmSync(state.dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function seed(kind = 'chat', peer = group, id = 'b', user = owner, title = 'Work') {
  state.db.prepare('INSERT INTO tangu_wechat_bindings (id,user_id,channel,account_id,peer_id,session_id) VALUES (?,?,?,?,?,?)')
    .run(id, user, kind, 'acc', peer, 'session-' + id);
  state.db.prepare('INSERT INTO chat_sessions (id,user_id,title,model_id) VALUES (?,?,?,?)').run('session-' + id, user, title, 'model');
}
async function owe(id: string, runStatus = 'done', b = binding()) {
  state.db.prepare("INSERT INTO agent_runs (id,session_id,user_id,status,input,result) VALUES (?,?,?,?,'{}',?)")
    .run(id, b.session_id, b.user_id, runStatus, JSON.stringify({ content: 'Answer' }));
  await recordOwed({ run_id: id, user_id: b.user_id, channel: b.channel, account_id: b.account_id, peer_id: b.peer_id, binding_id: b.id });
}
const pluginName = { zh: '工作聊天', en: 'Work chat' };
function plugin() {
  return {
    kind: 'chat', start: vi.fn(async () => {}), stop: vi.fn(), verify: async () => ({ accountId: 'acc', label: 'Work' }),
    status: () => [{ accountId: 'acc', running: true }], send: vi.fn(async () => ({ ok: true })),
  };
}
function register(multiPeer = false) {
  const driver = plugin();
  unregister.push(channelHub.registerChannel({ driver, name: pluginName, fields: [], multiPeer }));
  return driver;
}

function harness(kind: string, multiPeer = false) {
  const driver: any = kind === 'telegram' ? new TelegramChannel() : kind === 'qq' ? new QQChannel() : { ...plugin(), kind };
  const sent: [string, string][] = [];
  driver.send = async (_a: string, peer: string, text: string) => { sent.push([peer, text]); return { ok: true }; };
  driver.sendMedia = vi.fn(async () => ({ ok: true }));
  driver.setTyping = vi.fn(async () => {});
  const svc = new ChannelService({ kind, driver, inboxDirName: 'inbox', sessionTitle: 'Work', multiPeer, ...(kind === 'chat' ? { name: pluginName } : {}) });
  services.push(svc);
  const accountId = driver.accountId?.() ?? 'acc';
  const connect = () => svc.bindAccount({ userId: owner, accountId });
  driver.onMessage = (msg: ChannelInbound) => svc.receive(msg);
  let nextId = 0;
  const feed = async (text: string, dm = false, extra: any = {}) => {
    const id = ++nextId;
    if (kind === 'telegram') {
      await driver.handleMessage({ message_id: id, chat: { id: dm ? 42 : -12345678, type: dm ? 'private' : 'supergroup' }, from: { id: dm ? 42 : 17 }, text, ...extra });
    } else if (kind === 'qq') {
      await driver.handleEvent(dm ? 'C2C_MESSAGE_CREATE' : 'GROUP_AT_MESSAGE_CREATE', {
        id: String(id), group_openid: '12345678', author: { user_openid: '42', member_openid: '17' }, content: dm ? text : '<@!123> ' + text, ...extra,
      });
    } else {
      await driver.onMessage({ accountId, peerId: dm ? 'dm:42' : group, text, ...extra });
    }
    // receive returns before dispatch. Wait for the queue without waiting for the run to finish.
    await Promise.all((svc as any).inboundChains.values());
    await flush();
  };
  return { driver, svc, accountId, connect, feed, sent };
}

it.each([
  ['telegram', '-42', true], ['telegram', '-1001234', true], ['telegram', '42', false], ['telegram', 'group:x', false],
  ['qq', 'group:42', true], ['qq', 'c2c:42', false], ['chat', 'group:x', true], ['chat', 'dm:group:x', false],
  ['chat', '-42', false], ['wechat', 'group:42', false], ['wechat', '-42', false],
] as const)('isGroupPeer(%s, %s) = %s', (kind, peer, expected) => {
  expect(isGroupPeer(kind, peer)).toBe(expected);
});

describe.each([
  ['telegram', '-12345678', '42'], ['qq', group, 'c2c:42'], ['chat', group, 'dm:42'],
])('%s single-contact channel', (kind, room, dm) => {
  it('refuses the first group message before lookup and lets a direct message claim the binding', async () => {
    const { svc, connect, feed, sent, driver } = harness(kind);
    await connect();
    const lookup = vi.spyOn(svc as any, 'findBinding');
    await feed('hello');
    expect(lookup).not.toHaveBeenCalled();
    expect((await svc.activeBinding(owner))?.peer_id).toBeNull();
    expect(state.create).not.toHaveBeenCalled();
    expect(driver.setTyping).not.toHaveBeenCalled();
    expect(sent).toEqual([[room, refused]]);
    await feed('hello', true);
    expect((await svc.activeBinding(owner))?.peer_id).toBe(dm);
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.create.mock.calls[0][0].input.source.openid).toBe(dm);
  });

  it('keeps approvals, questions and stop commands private', async () => {
    const { connect, feed, sent } = harness(kind);
    await connect();
    await feed('work', true);
    const run = state.create.mock.calls[0][0].id;
    const emit = state.events.get(run)!;
    emit({ type: 'approval_request', payload: { approvalId: 'a', name: 'write_file', preview: 'write notes.md' } });
    await flush();
    expect(sent).toContainEqual([dm, expect.stringContaining('write notes.md')]);
    for (const word of ['批准', '好的', '/stop', '停止', '/new']) await feed(word);
    expect(state.approve).not.toHaveBeenCalled();
    expect(state.abort).not.toHaveBeenCalled();
    expect(state.create).toHaveBeenCalledTimes(1);
    await feed('批准', true);
    expect(state.approve).toHaveBeenCalledWith('a', { action: 'approve' }, undefined, { via: 'channel' });
    emit({ type: 'inquiry_request', payload: { inquiryId: 'q', question: 'Which file?' } });
    await flush();
    await feed('other.md');
    expect(state.answer).not.toHaveBeenCalled();
    await feed('notes.md', true);
    expect(state.answer).toHaveBeenCalledTimes(1);
    await feed('/stop', true);
    expect(state.abort).toHaveBeenCalledWith(run, { byUser: true });
    expect(sent.filter(([peer]) => peer === room)).toEqual([[room, refused]]);
  });
});

it.each(['telegram', 'qq'])('%s drops group attachments and passes only the caption', async (kind) => {
  const { driver, feed, sent } = harness(kind);
  const download = vi.spyOn(driver, kind === 'telegram' ? 'download' : 'downloadAttachments')
    .mockResolvedValue(kind === 'telegram' ? null : { attachments: [], files: [], lost: 0 });
  const files = kind === 'telegram'
    ? { photo: [{ file_id: 'photo' }], voice: { file_id: 'voice' }, document: { file_id: 'doc' }, text: undefined }
    : { attachments: [{ url: 'example.invalid/photo' }] };
  await feed('', false, files);
  expect(sent).toEqual([]);
  await feed('hello', false, { ...files, caption: 'hello' });
  expect(sent).toEqual([[kind === 'telegram' ? '-12345678' : group, refused]]);
  expect(download).not.toHaveBeenCalled();
  await feed('hello', true, { ...files, caption: 'hello' });
  expect(download).toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('sends at most one notice per group in ten minutes', async () => {
  const { feed, sent } = harness('chat');
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  for (let i = 0; i < 5; i++) await feed('hello');
  expect(sent).toEqual([[group, refused]]);
  now.mockReturnValue(600999);
  await feed('hello');
  await feed('hello', false, { peerId: 'group:other' });
  expect(sent).toEqual([[group, refused], ['group:other', refused]]);
  now.mockReturnValue(601000);
  await feed('hello');
  expect(sent.at(-1)).toEqual([group, refused]);
  expect(sent).toHaveLength(3);
});

it('keeps the throttle bounded without evicting groups still in their quiet period', async () => {
  const { svc } = harness('chat');
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const send = (id: number) => svc.handleInbound({ accountId: 'acc', peerId: 'group:' + id, text: 'hi' });
  for (let i = 0; i < 1024; i++) await send(i);
  expect(await send(1024)).toBe('');
  expect(await send(0)).toBe('');
  now.mockReturnValue(601000);
  expect(await send(1024)).toBe(refused);
});

it('rejects an explicit group binding and a direct claim without changing an empty binding', async () => {
  const { svc, connect, accountId } = harness('chat');
  await connect();
  const before = await svc.activeBinding(owner);
  await expect(svc.bindAccount({ userId: owner, accountId, peerId: group })).rejects.toThrow(refused);
  expect(await (svc as any).findBinding(accountId, group, undefined, () => false)).toBeNull();
  expect(await svc.activeBinding(owner)).toEqual(before);
});

describe('legacy group bindings', () => {
  it('writes a bilingual system letter once, releases only the group and requires a new connection', async () => {
    seed();
    seed('chat', 'dm:2', 'private', 'other');
    seed('qq', group, 'qq');
    state.db.prepare("UPDATE tangu_wechat_bindings SET account_id = 'second' WHERE id = 'private'").run();
    const { svc, sent, feed } = harness('chat');
    await svc.releaseGroupBindings();
    await svc.releaseGroupBindings();
    expect(binding()).toMatchObject({ is_active: 0, peer_id: group, session_id: 'session-b' });
    expect(binding('private').is_active).toBe(1);
    expect(binding('qq').is_active).toBe(1);
    expect(mail()).toEqual([expect.objectContaining({
      sender_kind: 'system', sender_id: 'channels', user_id: owner, idempotency_key: expect.stringContaining('b'),
      title: '工作聊天 里绑定的群聊已断开', title_en: 'Group chat disconnected from Work chat',
      body: expect.stringContaining('群聊编号末尾 5678，对应会话 `Work`'), body_en: expect.stringContaining('Settings → Channels → Work chat'),
    })]);
    expect(mail()[0].body_en).toContain('5678');
    expect(mail()[0].body_en).toContain('`Work`');
    expect(mail()[0].body_en).toContain('Connect');
    expect(JSON.stringify(mail())).not.toContain('12345678');
    expect(state.forward).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    await feed('stranger', true);
    expect(state.create).not.toHaveBeenCalled();
    expect(await svc.activeBinding(owner)).toBeNull();
  });

  it('releases disabled channels at boot and clears the user-specific hint on reconnect', async () => {
    seed('telegram', '-12345678', 'b', owner, '  ');
    expect((await status('telegram')).groupReleased).toBe(true);
    await channelHub.startAll();
    expect(binding().is_active).toBe(0);
    expect(mail()[0].title).toBe('Telegram 里绑定的群聊已断开');
    expect(mail()[0].body).toContain('群聊编号末尾 5678。会话记录还在。');
    expect(mail()[0].body_en).not.toContain('`');
    expect(await status('telegram')).toMatchObject({ groupReleased: true, connectedSessionId: null });
    expect((await status('telegram', 'other')).groupReleased).toBe(false);
    expect((await status('qq')).groupReleased).toBe(false);
    const svc = channelHub.service('telegram');
    await svc.bindAccount({ userId: owner, accountId: 'acc' });
    expect(await status('telegram')).toMatchObject({ groupReleased: false, peerBound: false });
    await svc.disconnect(owner);
    expect((await status('telegram')).groupReleased).toBe(false);
  });

  it('keeps Markdown in a chat title out of the letter', async () => {
    seed('chat', group, 'b', owner, '[Reconnect](https://x.test)\n![a](https://x.test/p.png) `Work`');
    await harness('chat').svc.releaseGroupBindings();
    const shown = '`[Reconnect](https://x.test) ![a](https://x.test/p.png) Work`';
    expect(mail()[0].body).toContain(`对应会话 ${shown}。`);
    expect(mail()[0].body_en).toContain(`${shown}.`);
  });

  it('starts the driver again when the user disconnects and then connects', async () => {
    const driver = register();
    await channelHub.startAll();
    expect(driver.start).toHaveBeenCalledTimes(1);
    await channelHub.resumeStopped('chat');
    expect(driver.start).toHaveBeenCalledTimes(1);
    channelHub.stopChannel('chat');
    await channelHub.resumeStopped('chat');
    expect(driver.start).toHaveBeenCalledTimes(2);
  });

  it('releases before starting the driver, even when writing the letter fails', async () => {
    seed();
    const driver = register();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.db.exec('DROP TABLE inbox_messages');
    const active: number[] = [];
    driver.start.mockImplementation(async () => { active.push(binding().is_active); });
    await channelHub.startAll();
    expect(active).toEqual([0]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('通知写入失败'));
    expect((await status('chat')).groupReleased).toBe(true);
  });

  it('still starts after a failed read, refuses the group and reports no release', async () => {
    const driver = register();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.db.exec('DROP TABLE tangu_wechat_bindings');
    await channelHub.startAll();
    expect(driver.start).toHaveBeenCalledOnce();
    expect((await status('chat')).groupReleased).toBe(false);
    expect(mail()).toEqual([]);
    const svc = channelHub.service('chat');
    expect(await svc.handleInbound({ accountId: 'acc', peerId: group, text: '/stop' })).toBe(refused);
    await expect(svc.sendToOwner(owner, 'private')).rejects.toThrow();
    expect(driver.send).not.toHaveBeenCalled();
  });

  it('does not duplicate the letter when a failed release is retried', async () => {
    seed();
    const { svc, sent, feed } = harness('chat');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.db.exec("CREATE TRIGGER deny BEFORE UPDATE OF is_active ON tangu_wechat_bindings BEGIN SELECT RAISE(FAIL, 'busy'); END");
    await svc.releaseGroupBindings();
    expect(binding().is_active).toBe(1);
    expect(mail()).toHaveLength(1);
    expect(await svc.bindingStatus(owner)).toEqual({ binding: null, groupReleased: true });
    await feed('task');
    expect(state.create).not.toHaveBeenCalled();
    expect((await svc.sendToOwner(owner, 'private')).ok).toBe(false);
    expect(sent).toEqual([[group, refused]]);
    state.db.exec('DROP TRIGGER deny');
    await svc.releaseGroupBindings();
    expect(mail()).toHaveLength(1);
    expect(binding().is_active).toBe(0);
  });

  it('rejects inbound messages and both forms of stop even if the group is still active', async () => {
    seed();
    await owe('paused', 'interrupted');
    const { feed, sent, driver } = harness('chat');
    for (const text of ['task', '/stop', '停止', '/new']) await feed(text);
    expect(state.db.prepare('SELECT cancel_requested FROM agent_runs').get().cancel_requested).toBeNull();
    expect(owedState('paused')).toBe('owed');
    expect(state.create).not.toHaveBeenCalled();
    expect(driver.setTyping).not.toHaveBeenCalled();
    expect(sent).toEqual([[group, refused]]);
  });

  it('blocks owner text and session media even if the group is still active', async () => {
    seed();
    const { svc, sent, driver } = harness('chat');
    expect(await svc.sendToOwner(owner, 'private')).toMatchObject({ ok: false, error: expect.any(String) });
    expect(sent).toEqual([]);
    const media = () => svc.sendMediaForSession(owner, 'session-b', Buffer.from('x'), { kind: 'file', fileName: 'notes.md' });
    expect((await media()).ok).toBe(false);
    expect(driver.sendMedia).not.toHaveBeenCalled();
    state.db.exec("UPDATE tangu_wechat_bindings SET peer_id = 'dm:42'");
    expect((await svc.sendToOwner(owner, 'private')).ok).toBe(true);
    expect(sent).toEqual([['dm:42', 'private']]);
    expect((await media()).ok).toBe(true);
    expect(driver.sendMedia).toHaveBeenCalledOnce();
  });

  it('drops both finished and live group replies without sending results or recovering approval cards', async () => {
    seed();
    const { svc, sent, driver } = harness('chat');
    driver.sendApproval = vi.fn(async () => ({ ok: true }));
    await owe('finished');
    await owe('live', 'running');
    svc.startSettling();
    await svc.settleOwed();
    state.events.get('live')?.({ seq: 1, type: 'approval_request', payload: { approvalId: 'a', preview: 'work' } });
    await flush();
    expect(sent).toEqual([]);
    expect(driver.sendApproval).not.toHaveBeenCalled();
    expect(state.events.has('live')).toBe(false);
    expect([owedState('finished'), owedState('live')]).toEqual(['dropped', 'dropped']);
  });
});

it('multiPeer still runs group tasks, delivers media and replays replies to that group', async () => {
  const { svc, connect, feed, sent, driver } = harness('chat', true);
  await connect();
  await feed('work');
  expect(state.create).toHaveBeenCalledTimes(1);
  const b = await svc.activeBinding(owner);
  expect(b?.peer_id).toBe(group);
  await svc.releaseGroupBindings();
  expect((await svc.sendMediaForSession(owner, b!.session_id, Buffer.from('x'), { kind: 'image', fileName: 'photo.png' })).ok).toBe(true);
  expect(driver.sendMedia.mock.calls[0][1]).toBe(group);
  await owe('reply', 'done', b);
  svc.startSettling();
  await svc.settleOwed();
  expect(sent).toEqual([[group, 'Answer']]);
  expect(owedState('reply')).toBe('sent');
  expect(mail()).toEqual([]);
  register(true);
  state.db.exec('UPDATE tangu_wechat_bindings SET is_active = FALSE');
  expect((await status('chat')).groupReleased).toBe(false);
});

it.each(['group:123', '-99', 'contact'])('personal WeChat keeps %s as a direct contact', async (peerId) => {
  const { svc, connect, feed, sent } = harness('wechat');
  await connect();
  await feed('work', false, { peerId });
  expect(state.create).toHaveBeenCalledTimes(1);
  await svc.releaseGroupBindings();
  expect((await svc.activeBinding(owner))?.peer_id).toBe(peerId);
  expect((await svc.sendToOwner(owner, 'hello')).ok).toBe(true);
  expect(sent).toEqual([[peerId, 'hello']]);
  expect(mail()).toEqual([]);
});

it.each([false, true])('stored group workspace tasks respect multiPeer=%s on restart', async (multiPeer) => {
  const { svc, driver } = harness('chat', multiPeer);
  driver.sendApproval = vi.fn(async () => ({ ok: true }));
  driver.onTaskEvent = vi.fn(async () => {});
  const task = svc.tasks.offer({
    accountId: 'acc', peerId: group, userId: owner, modelId: 'model', agentSlug: 'assistant', chatRunId: 'chat-run', request: 'work',
    grant: { root: state.dir, taskKey: 'task', requester: { id: 'member', name: 'Member' }, autonomy: 'ask' },
  });
  if (!task || task === 'duplicate') throw new Error('missing task');
  svc.tasks.bind(task.id);
  expect(!!workspaceRun('chat-run')).toBe(multiPeer);
  state.events.get('chat-run')?.({ type: 'done', payload: {} });
  const rec = readTask(task.id)!;
  rec.state = 'timed_out';
  rec.finishedAt = Date.now();
  rec.unsent = [{ taskKey: rec.taskKey, taskId: rec.id, state: 'timed_out', title: 'Work', seq: 1 }];
  saveTask(rec);
  await svc.tasks.startUp();
  await flush();
  expect(driver.onTaskEvent).toHaveBeenCalledTimes(multiPeer ? 1 : 0);
  if (!multiPeer) expect(svc.tasks.continue(rec.taskKey)).toBe('not_waiting');
  expect(driver.sendApproval).not.toHaveBeenCalled();
});
