import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { createTanguProfile } from '../profiles/tangu.js';
import { configureTangu } from '../seams/runtime.js';
import { forwardInboxToChannels } from '../channels/forward.js';
import inbox from './inbox.js';

vi.mock('../channels/forward.js', () => ({ forwardInboxToChannels: vi.fn() }));

describe('POST /agent/inbox idempotency (HTTP + SQLite)', () => {
  const cfg = { userId: 'alice', localToken: 'local-test' };
  let db: ReturnType<typeof createSqliteHost>['db'];
  let server: Server;
  let url: string;
  const send = (msg: object) => fetch(url, {
    method: 'POST', headers: { authorization: 'Bearer local-test', 'content-type': 'application/json' },
    body: JSON.stringify({ title: ' Title ', body: ' Message ', ...msg }),
  });
  const post = async (msg: object) => {
    const res = await send(msg);
    expect(res.status).toBe(200);
    return await res.json() as { ok: boolean; id: string };
  };
  const rows = () => db.prepare("SELECT * FROM inbox_messages WHERE id <> 'old'").all();
  const key = { idempotencyKey: 'addon:checkup.1-A_b' };
  beforeEach(async () => {
    vi.mocked(forwardInboxToChannels).mockClear();
    cfg.userId = 'alice';
    const sqlite = createSqliteHost(cfg);
    db = sqlite.db;
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    db.exec(`CREATE TABLE inbox_messages (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT, sender_kind TEXT, sender_id TEXT,
      origin_broadcast_id TEXT, deliver_at TEXT, read_at TEXT, archived_at TEXT, deleted_at TEXT, created_at TEXT
    );
    INSERT INTO inbox_messages(id, user_id, title, sender_kind, sender_id) VALUES ('old', 'alice', 'Old', 'system', 'desktop');`);
    configureTangu({ host: sqlite.host, brain: {} as never, billing: {} as never, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await runMigration();
    server = express().use(express.json(), inbox).listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent/inbox`;
  });
  afterEach(() => { server?.close(); db.close(); });

  it('returns the original success and never re-forwards, even after soft deletion', async () => {
    const first = await post(key);
    expect(first).toEqual({ ok: true, id: expect.any(String) });
    db.prepare("UPDATE inbox_messages SET deleted_at = '2026-01-01' WHERE id = ?").run(first.id);
    expect(await post({ ...key, title: 'Recomposed', sender_id: ' desktop ' })).toEqual(first);
    expect(rows()).toEqual([expect.objectContaining({ title: 'Title', deleted_at: '2026-01-01' })]);
    expect(forwardInboxToChannels).toHaveBeenCalledTimes(1);
  });

  it('isolates authenticated users and plugin senders sharing a key', async () => {
    const sender = 'plugin:' + 'a'.repeat(63);
    const a = { ...key, sender_id: sender + 'a' };
    const b = { ...key, sender_id: sender + 'b' };
    const one = await post(a), two = await post(b);
    cfg.userId = 'bob';
    const three = await post(a);
    expect(new Set([one.id, two.id, three.id]).size).toBe(3);
    expect(await post(a)).toEqual(three);
    cfg.userId = 'alice';
    expect(await post(a)).toEqual(one);
    expect(await post(b)).toEqual(two);
    expect(forwardInboxToChannels).toHaveBeenCalledTimes(3);
  });

  it.each([8, 64])('distinguishes a lone surrogate from a replacement character after %i characters', async (length) => {
    const source = 's'.repeat(length);
    const a = { ...key, sender_id: source + '\ud800' };
    const b = { ...key, sender_id: source + '\ufffd' };
    const first = await post(a);
    expect((await post(b)).id).not.toBe(first.id);
    expect(await post(a)).toEqual(first);
    // A UTF-8 host can store both senders as the same display string.
    expect(db.prepare('SELECT COUNT(DISTINCT idempotency_key) AS n FROM inbox_messages').get()).toEqual({ n: 2 });
  });

  it('inserts and forwards only once for simultaneous requests', async () => {
    const replies = await Promise.all(Array.from({ length: 12 }, () => post(key)));
    expect(new Set(replies.map((r) => r.id)).size).toBe(1);
    expect(rows()).toHaveLength(1);
    expect(forwardInboxToChannels).toHaveBeenCalledTimes(1);
  });

  it('preserves unkeyed responses, normalization and separate deliveries', async () => {
    for (let i = 0; i < 2; i++) {
      const res = await send({});
      expect(res.status).toBe(200);
      expect(await res.text()).toMatch(/^\{"ok":true,"id":"[0-9a-f-]{36}"\}$/);
    }
    expect(rows()).toHaveLength(2);
    expect(forwardInboxToChannels).toHaveBeenCalledTimes(2);
    expect(forwardInboxToChannels).toHaveBeenCalledWith({ userId: 'alice', title: 'Title', body: 'Message', senderKind: 'system', senderId: 'desktop' });
    expect(rows()).toEqual(Array(2).fill(expect.objectContaining({ idempotency_key: null })));
  });

  it('migrates old rows without assigning keys and enforces uniqueness across migrations', async () => {
    const first = await post(key);
    await runMigration();
    expect(db.prepare("SELECT * FROM inbox_messages WHERE id = 'old'").get()).toMatchObject({ title: 'Old', idempotency_key: null });
    expect(await post(key)).toEqual(first);
    expect(() => db.prepare("UPDATE inbox_messages SET idempotency_key = ? WHERE id = 'old'").run(key.idempotencyKey)).toThrow(/UNIQUE/);
  });

  it('rejects invalid keys without writing and accepts 128 ASCII characters', async () => {
    for (const idempotencyKey of [null, 123, {}, '', 'x y', 'a/b', 'a\n', 'a'.repeat(129)]) {
      expect((await send({ idempotencyKey })).status).toBe(400);
    }
    expect(rows()).toHaveLength(0);
    expect(forwardInboxToChannels).not.toHaveBeenCalled();
    await post({ idempotencyKey: 'a'.repeat(128) });
  });
});
