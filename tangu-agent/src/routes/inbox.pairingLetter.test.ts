import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import inbox from './inbox.js';

const h = vi.hoisted(() => ({ db: null as any, afterRead: vi.fn() }));
vi.mock('../core/db.js', () => ({
  query: async (sql: string, params: any[] = []) => {
    const stmt = h.db.prepare(sql);
    if (!stmt.reader) { stmt.run(...params); return []; }
    const rows = stmt.all(...params);
    h.afterRead(sql);
    return rows;
  },
}));
vi.mock('../core/accountScope.js', () => ({ isMultiAccount: () => false }));
vi.mock('../core/http.js', () => ({ authMiddleware: vi.fn() }));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({ profile: { capabilities: { hostExec: true } } }) }));
vi.mock('../services/inboxPull.js', () => ({ pullBroadcastsOnce: vi.fn() }));
vi.mock('../services/agentMailbox.js', () => ({ localMail: vi.fn() }));
vi.mock('../channels/forward.js', () => ({ forwardInboxToChannels: vi.fn() }));

async function get(path: string, query = {}, headers = {}) {
  const route = inbox.stack.find((layer: any) => layer.route?.path === path && layer.route.methods.get)!.route!;
  const json = vi.fn();
  await route.stack.at(-1)!.handle({ query, headers, user: { userId: 'owner' } } as never, { json, status: () => ({ json }) } as never, vi.fn());
  return json.mock.calls[0][0];
}

beforeEach(() => {
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE inbox_messages (id TEXT, user_id TEXT, title TEXT, body TEXT, title_en TEXT, body_en TEXT, sender_kind TEXT, sender_id TEXT,
    origin_broadcast_id TEXT, thread TEXT, read_at TEXT, read_by TEXT, archived_at TEXT, deleted_at TEXT, deliver_at TEXT, attachments TEXT, expires_at TEXT,
    broadcast_kind TEXT, revised_at TEXT, created_at TEXT)`);
});
afterEach(() => { h.db.close(); h.afterRead.mockReset(); });

it.each(['open', 'archived'])('shows an %s pairing letter only on the computer itself', async place => {
  const add = h.db.prepare('INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, archived_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const archived = place === 'archived' ? '2026-01-01 00:00:00' : null;
  add.run('code', 'owner', 'Pairing code', '483920', 'system', 'channel-pairing', archived, '2026-01-01 00:00:02');
  add.run('plain', 'owner', 'Update', 'Hi', 'system', null, archived, '2026-01-01 00:00:01');
  const remote = { 'x-forsion-remote': 'lan' };
  const filter = place === 'archived' ? { filter: 'archived' } : {};
  const ids = async (query: object, headers = {}) => (await get('/agent/inbox', query, headers)).messages.map((m: any) => m.id).sort();
  expect(await ids(filter)).toEqual(['code', 'plain']);
  expect(await ids(filter, remote)).toEqual(['plain']);
  expect(await ids({ ...filter, include: 'code' }, remote)).toEqual(['plain']);
  if (place === 'archived') return;
  expect(await ids({ projection: 'headers' }, remote)).toEqual(['plain']);
  expect(await get('/agent/inbox/unread-count', {}, remote)).toMatchObject({ count: 1, latestId: 'plain' });
  expect(await get('/agent/inbox/unread-count', { excludeCloudOrigin: '1' }, remote)).toMatchObject({ count: 1, latestId: 'plain' });
  expect(await get('/agent/inbox/unread-count')).toMatchObject({ count: 2, latestId: 'code' });
});

const countLocal = () => get('/agent/inbox/unread-count', { excludeCloudOrigin: '1' });

it('keeps count, latest letter and revision together when delivery follows the visible row query', async () => {
  const add = h.db.prepare(`INSERT INTO inbox_messages (id, user_id, title, sender_kind, sender_id, read_at, created_at)
    VALUES (?, 'owner', ?, 'agent', 'automation:reminder', ?, ?)`);
  const first = '2026-01-01 00:00:00', second = '2026-01-01 00:00:01';
  add.run('A', 'Read', first, first);
  const before = await countLocal();
  expect(before).toMatchObject({ count: 0, latestId: 'A', latestAt: first });
  h.afterRead.mockClear().mockImplementationOnce(() => add.run('B', 'Reminder', null, second));
  expect(await countLocal()).toEqual(before);
  expect(h.afterRead).toHaveBeenCalledTimes(2); // One visible list and one set of legacy receipts.
  const after = await countLocal();
  expect(after).toMatchObject({ count: 1, latestId: 'B', latestAt: second });
  expect(after.revision).not.toBe(before.revision);
  expect(await countLocal()).toEqual(after);
});

it('matches list filtering, breaks ties by ID including read letters and leaves unfiltered counts intact', async () => {
  const at = '2026-01-01 00:00:00', later = '2026-01-01 00:00:01';
  const add = h.db.prepare(`INSERT INTO inbox_messages (id, user_id, title, body, body_en, origin_broadcast_id,
    read_at, archived_at, attachments, created_at, revised_at) VALUES (?, ?, 'Title', 'Body', 'Text', ?, ?, ?, ?, ?, ?)`);
  add.run('A', 'owner', null, null, null, JSON.stringify({ items: [{ kind: 'file' }] }), at, null);
  add.run('B', 'owner', null, at, null, null, at, later);
  add.run('C', 'owner', 'notice', null, null, null, later, null);
  add.run('D', 'owner', 'archived', null, at, null, later, null);
  add.run('E', 'other', null, null, null, null, later, null);
  const all = await get('/agent/inbox', { filter: 'all' });
  const local = all.messages.filter((m: any) => !m.origin_broadcast_id);
  const expected = local.filter((m: any) => !m.read_at && !m.archived_at).length;
  expect(expected).toBe(1);
  expect(await get('/agent/inbox/unread-count')).toEqual({ count: 2, latestId: 'C', latestAt: later, revision: later });
  const filtered = await countLocal();
  expect(filtered).toMatchObject({ count: expected, latestId: 'B', latestAt: at, supportsExcludeCloudOrigin: true,
    legacy: [{ id: 'D', archived_at: at }] });
  expect(JSON.stringify(filtered)).not.toMatch(/"(body|body_en|attachments)":/);
});
