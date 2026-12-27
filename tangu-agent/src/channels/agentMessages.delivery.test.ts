import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configFile } from '../core/tanguHome.js';
import { channelHub } from './hub.js';
import { answerPresence, registerPresenceSink } from '../services/presenceQuery.js';
import { inboxSendProvider } from '../tools/builtin/inboxSend.js';
import { agentMessageText } from './agentMessages.js';

const state = vi.hoisted(() => ({ db: null as any, locked: false }));
vi.mock('../core/db.js', async orig => ({
  ...await orig<typeof import('../core/db.js')>(),
  query: async (sql: string, params: unknown[] = []) => {
    const stmt = state.db.prepare(sql);
    return stmt.reader ? stmt.all(...params) : (stmt.run(...params), []);
  },
}));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { appId: 'test', capabilities: { hostExec: true } },
    host: { transactionSync: undefined },
  }),
}));
vi.mock('../services/agentLoop.js', () => ({}));
vi.mock('../agents/agentRegistry.js', async orig => ({ ...await orig<typeof import('../agents/agentRegistry.js')>(), getAgent: async (slug: string) => (slug === 'aria' ? { slug, name: 'Aria' } : null) }));
vi.mock('../services/runStore.js', () => ({ createRun: vi.fn(), listEventsFrom: vi.fn(() => []) }));
vi.mock('../services/pendingPromptIndex.js', () => ({ listPrompts: () => [], onPromptChange: vi.fn() }));
vi.mock('../services/remoteLock.js', () => ({ remoteLocked: () => state.locked }));

const userId = 'owner';
const accountId = 'acct-1';
const peerId = 'direct-peer';
let dir: string;
let off: (() => void) | undefined;
let driver: any;

function schema(): void {
  state.db.exec(`
    CREATE TABLE tangu_wechat_bindings (
      id TEXT PRIMARY KEY, user_id TEXT, channel TEXT, account_id TEXT, peer_id TEXT,
      owner_last_inbound_at BIGINT, is_active BOOLEAN, updated_at BIGINT, session_id TEXT,
      remote_approval_mode TEXT
    );
    CREATE TABLE inbox_messages (
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT, sender_kind TEXT, sender_id TEXT,
      delivery TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE chat_sessions (
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, updated_at TEXT,
      proactive_at INTEGER, last_read_at INTEGER, awaiting_user BOOLEAN
    );
    CREATE TABLE chat_messages (
      id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER,
      model_id TEXT, is_error BOOLEAN, agent_slug TEXT, origin TEXT
    );
    CREATE TABLE tangu_channel_replies (channel TEXT, state TEXT);
  `);
}

function config(channels: Record<string, unknown> = { chat: { enabled: true, inboxForward: { enabled: false } } }): void {
  writeFileSync(configFile(), JSON.stringify({
    channels: { wechat: { enabled: false }, telegram: { enabled: false }, qq: { enabled: false }, ...channels },
    agentMessages: { enabled: true, channels: Object.fromEntries(Object.keys(channels).map(kind => [kind, true])) },
  }));
}

function bind(kind: string, id: string, at = Date.now(), sessionId = 'session-1'): void {
  state.db.prepare(`INSERT INTO tangu_wechat_bindings
    (id, user_id, channel, account_id, peer_id, owner_last_inbound_at, is_active, updated_at, session_id, remote_approval_mode)
    VALUES (?, ?, ?, ?, ?, ?, TRUE, ?, ?, 'auto-edit')`).run(id, userId, kind, accountId, peerId, at, at, sessionId);
}

function register(kind = 'chat', send: any = vi.fn(async () => ({ ok: true }))): () => void {
  driver = {
    kind,
    proactiveWindowHours: 24,
    start: async () => {},
    stop() {},
    status: vi.fn(() => [{ accountId, running: true }]),
    send,
    verify: async () => ({ accountId, label: kind }),
  };
  return channelHub.registerChannel({ driver, name: { zh: '假通道', en: `${kind} fixture` }, fields: [] });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-messages-delivery-'));
  vi.stubEnv('TANGU_HOME', dir);
  state.db = new Database(join(dir, 'state.db'));
  schema();
  config();
  state.locked = false;
  off = register();
});

afterEach(() => {
  off?.();
  off = undefined;
  state.db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** The tool as an agent calls it, in a task session on the computer. */
const send = (args: Record<string, unknown> = {}, ctx: Record<string, unknown> = {}) =>
  inboxSendProvider.tools()[0].execute!({ title: 'Report ready', body: 'All done.', channel: 'chat', user_asked: true, ...args },
    { userId, sessionId: 'task', agentSlug: 'aria', runOrigin: 'local', ...ctx } as any) as Promise<string>;
const receipts = () => state.db.prepare('SELECT delivery FROM inbox_messages ORDER BY rowid').all()
  .map((r: any) => (r.delivery ? JSON.parse(r.delivery) : null));
const desktop = (away: boolean) => registerPresenceSink(({ id }) => { answerPresence(id, away); });
const past = (status: string, minutes = 5) => state.db.prepare(`INSERT INTO inbox_messages (id, user_id, title, sender_kind, sender_id, delivery, created_at)
  VALUES (?, ?, 'old', 'agent', 'other', ?, ?)`).run(`${status}-${Math.random()}`, userId, JSON.stringify({ channel: 'chat', status }),
  new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 19).replace('T', ' '));

describe('agent messages', () => {
  let present: (() => void) | undefined;
  afterEach(() => { present?.(); present = undefined; });

  it('saves the message, sends it to the owner and tells the channel session what was sent', async () => {
    bind('chat', 'b');
    state.db.exec(`INSERT INTO chat_sessions (id, user_id, title) VALUES ('task', 'owner', 'Quarterly\nreport'), ('session-1', 'owner', 'Chat session')`);
    const drop = vi.spyOn(channelHub.service('chat'), 'dropComputerView');
    expect(await send({ body: 'All done.\n\n```forsion-task\ntitle: Next\n---\nBrief\n```' })).toBe('Saved to the inbox and sent to the user on chat fixture.');
    const text = 'Report ready\n\nAll done.\n\nAria · Quarterly report';
    expect(driver.send.mock.calls).toEqual([[accountId, peerId, text]]);
    expect(drop.mock.invocationCallOrder[0]).toBeLessThan(driver.send.mock.invocationCallOrder[0]);
    expect(receipts()).toEqual([{ channel: 'chat', status: 'sent' }]);
    expect(state.db.prepare('SELECT session_id, role, agent_slug, origin, content FROM chat_messages').all())
      .toEqual([{ session_id: 'session-1', role: 'model', agent_slug: 'aria', origin: 'proactive:channel', content: text }]);
  });

  it('does not add the message again when the agent already works in the channel session', async () => {
    bind('chat', 'b', Date.now(), 'task');
    state.db.exec(`INSERT INTO chat_sessions (id, user_id, title) VALUES ('task', 'owner', 'Chat session')`);
    await send();
    expect(state.db.prepare('SELECT * FROM chat_messages').all()).toEqual([]);
  });

  it('stays in the inbox unless the desktop says the user left', async () => {
    bind('chat', 'b');
    const atComputer = 'Saved to the inbox. Not sent to a channel: the user is at the computer.';
    expect(await send({ user_asked: false })).toBe(atComputer); // no desktop connected
    present = desktop(false);
    expect(await send({ user_asked: false })).toBe(atComputer);
    expect(driver.send).not.toHaveBeenCalled();
    expect(receipts()).toEqual([null, null]);
    present();
    present = desktop(true);
    expect(await send({ user_asked: false })).toContain('sent to the user on chat fixture');
  });

  it('sends while the user is at the computer when they asked for it, even if the agent names no channel', async () => {
    bind('chat', 'b');
    present = desktop(false);
    expect(await send({ channel: undefined })).toContain('sent to the user on chat fixture');
  });

  it('counts what went out in the last hour, whichever agent sent it', async () => {
    bind('chat', 'b');
    past('sent'); past('unconfirmed'); past('failed'); past('sent', 61);
    expect(await send()).toContain('sent to the user');
    expect(await send()).toBe('Saved to the inbox. Not sent to a channel: 3 messages already went out in the last hour. Do not try again this hour.');
    expect(driver.send).toHaveBeenCalledOnce();
    expect(receipts().at(-1)).toBeNull();
  });

  it('does not let messages sent together pass the limit', async () => {
    bind('chat', 'b');
    past('sent'); past('sent');
    let release!: () => void;
    driver.send.mockImplementation(() => new Promise(resolve => { release = () => resolve({ ok: true }); }));
    const both = [send(), send()];
    await vi.waitFor(() => expect(driver.send).toHaveBeenCalled());
    await vi.waitFor(() => expect(receipts()).toHaveLength(4));
    await new Promise(resolve => setTimeout(resolve, 30)); // time for the second one to go wrong
    release();
    await Promise.all(both);
    expect(driver.send).toHaveBeenCalledOnce();
  });

  it('counts a message as soon as it is about to be sent', async () => {
    bind('chat', 'b');
    let during: unknown;
    driver.send.mockImplementation(async () => { during = receipts(); return { ok: true }; });
    await send();
    expect(during).toEqual([{ channel: 'chat', status: 'unconfirmed' }]);
  });

  describe('with a second channel', () => {
    let mail: any; let offMail: () => void;
    beforeEach(() => {
      const chat = driver;
      offMail = register('mail');
      mail = driver; driver = chat;
      config({ chat: { enabled: true }, mail: { enabled: true } });
      bind('chat', 'b', Date.now() - 60_000);
      bind('mail', 'm');
    });
    afterEach(() => offMail());

    it('uses the channel the agent picked', async () => {
      await send();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('moves on after a clear failure and says so', async () => {
      driver.send.mockResolvedValue({ ok: false, error: 'secret detail' });
      expect(await send()).toBe('Saved to the inbox and sent to the user on mail fixture, because chat fixture cannot reach them right now. It is delivered. Do not send it again.');
      expect(receipts()).toEqual([{ channel: 'mail', status: 'sent' }]);
    });

    it.each([['no clear answer', async () => ({})], ['an exception', async () => { throw new Error('socket'); }]])('stops after %s', async (_name, result) => {
      driver.send.mockImplementation(result);
      expect(await send()).toBe('Saved to the inbox and passed to chat fixture, but it is not certain that it arrived. Do not send it again.');
      expect(mail.send).not.toHaveBeenCalled();
      expect(receipts()).toEqual([{ channel: 'chat', status: 'unconfirmed' }]);
    });

    it('names the picked channel when every channel fails, without the reason', async () => {
      driver.send.mockResolvedValue({ ok: false, error: 'secret detail' });
      mail.send.mockResolvedValue({ ok: false });
      expect(await send()).toBe('Saved to the inbox. Not sent to a channel: chat fixture did not accept it.');
      expect(receipts()).toEqual([{ channel: 'chat', status: 'failed' }]);
    });

    it('leaves out channels the user did not allow', async () => {
      const raw = { channels: { chat: { enabled: true }, mail: { enabled: true } }, agentMessages: { enabled: true, channels: { mail: false } } };
      writeFileSync(configFile(), JSON.stringify(raw));
      driver.send.mockResolvedValue({ ok: false });
      await send();
      expect(mail.send).not.toHaveBeenCalled();
    });
  });

  it('reports the picked channel as failed when nothing can reach the user', async () => {
    bind('chat', 'b', Date.now() - 25 * 3600_000);
    expect(await send()).toBe('Saved to the inbox. Not sent to a channel: none can reach the user right now.');
    expect(driver.send).not.toHaveBeenCalled();
    expect(receipts()).toEqual([{ channel: 'chat', status: 'failed' }]);
  });

  it('leaves a message to inbox forwarding when that already covers the channel', async () => {
    config({ chat: { enabled: true, inboxForward: { enabled: true, senders: ['aria'] } } });
    bind('chat', 'b');
    past('sent'); past('sent'); past('sent');
    expect(await send()).toBe("Saved to the inbox. The user's inbox forwarding also sends it to chat fixture.");
    await vi.waitFor(() => expect(driver.send).toHaveBeenCalled());
    expect(driver.send.mock.calls.map((c: unknown[]) => c[2])).toEqual(['📥 Report ready\n\nAll done.']);
    expect(receipts().at(-1)).toBeNull();
  });

  it('does not report a failure when forwarding still tries a channel past its time window', async () => {
    config({ chat: { enabled: true, inboxForward: { enabled: true, senders: 'all' } } });
    bind('chat', 'b', Date.now() - 25 * 3600_000);
    expect(await send()).toContain('inbox forwarding also sends it to chat fixture');
    expect(receipts()).toEqual([null]);
  });

  it('withdraws the computer task shown in the chat before a forwarded letter arrives', async () => {
    config({ chat: { enabled: true, inboxForward: { enabled: true, senders: 'all' } } });
    bind('chat', 'b');
    const drop = vi.spyOn(channelHub.service('chat'), 'dropComputerView');
    await send({ channel: undefined, user_asked: undefined });
    await vi.waitFor(() => expect(driver.send).toHaveBeenCalled());
    expect(drop).toHaveBeenCalled();
  });

  it('still reports the message as sent when the channel session cannot be updated', async () => {
    bind('chat', 'b');
    state.db.exec('DROP TABLE chat_messages');
    expect(await send()).toContain('sent to the user on chat fixture');
    expect(receipts()).toEqual([{ channel: 'chat', status: 'sent' }]);
  });

  it.each([
    ['remote access is stopped', () => { state.locked = true; }],
    ['the switch is turned off', () => { writeFileSync(configFile(), JSON.stringify({ channels: { chat: { enabled: true } }, agentMessages: { enabled: false } })); }],
    ['the settings cannot be read', () => { writeFileSync(configFile(), '{'); }],
    ['another contact takes over', () => { state.db.exec(`UPDATE tangu_wechat_bindings SET peer_id = 'someone-else'`); }],
  ])('sends nothing when %s while the desktop is being asked', async (_name, change) => {
    bind('chat', 'b');
    const real = channelHub.service('chat').activeBinding.bind(channelHub.service('chat'));
    let reads = 0;
    // The last read before sending is the third: before the question, after it, and right before sending.
    vi.spyOn(channelHub.service('chat'), 'activeBinding').mockImplementation(async id => { if (++reads === 3) change(); return real(id); });
    await send();
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(driver.send.mock.calls.filter((c: unknown[]) => c[1] === peerId)).toEqual([]);
    expect(receipts()[0]?.status).not.toBe('sent');
  });

  it('never sends to a group that is still bound', async () => {
    bind('chat', 'b');
    state.db.exec(`UPDATE tangu_wechat_bindings SET peer_id = 'group:1'`);
    expect(await send()).toContain('none can reach the user right now');
    expect(driver.send).not.toHaveBeenCalled();
  });

  it('never sends to a channel with many contacts', async () => {
    off?.();
    off = channelHub.registerChannel({ driver: { ...driver, kind: 'chat' }, name: { zh: '假通道', en: 'chat fixture' }, fields: [], multiPeer: true });
    bind('chat', 'b');
    expect(await send()).not.toContain('sent to the user');
    expect(driver.send).not.toHaveBeenCalled();
  });

  it.each([
    ['a subagent', { subAgentDepth: 1 }], ['a run started from a channel', { runOrigin: 'channel' }],
    ['a stand-in', { standIn: { slug: 'copy' } }], ['a Muse cycle', { muse: true }],
  ])('ignores the channel for %s', async (_name, ctx) => {
    bind('chat', 'b');
    expect(await send({}, ctx)).toContain('已投递到用户收件箱');
    expect(driver.send).not.toHaveBeenCalled();
    expect(receipts()).toEqual([null]);
  });
});

it('shortens the body and keeps the sender line', () => {
  const text = agentMessageText('Title', 'x'.repeat(5000), 'Aria', 'Report');
  expect(text.length).toBeLessThanOrEqual(3500);
  expect(text.endsWith('x…\n\nAria · Report')).toBe(true);
  expect(agentMessageText('Title', '', 'Aria', '')).toBe('Title\n\nAria');
});
