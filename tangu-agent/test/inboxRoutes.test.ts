/**
 * /agent/inbox 路由集成测试:真 SQLite(内存)+ 真 express(listen 随机端口,fetch 直打,不引 supertest)。
 * 覆盖:filter 可见集(scheduled 档已下线;legacy 未到期 deliver_at 行不冒出)/unread-count(latestId 含已读)/
 * PATCH 读写/read-all 不动 legacy 未投递行/软删语义(视图消失但广播游标仍含该行)/pull 无 seam 时优雅降级。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { configureTangu, deps } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import inboxRouter from '../src/routes/inbox.js';

const USER = 'u1';
let srv: Server;
let base: string;

const api = async (path: string, init?: RequestInit): Promise<any> => {
  const r = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x', ...(init?.headers || {}) },
  });
  return r.json();
};

const utc = (msOffset: number): string => new Date(Date.now() + msOffset).toISOString().slice(0, 19).replace('T', ' ');

async function seed(id: string, opts: Partial<Record<'deliver_at' | 'read_at' | 'archived_at' | 'deleted_at' | 'origin' | 'created_at', string | null>> = {}): Promise<void> {
  await query(
    `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, deliver_at, read_at, archived_at, deleted_at, created_at)
     VALUES (?, ?, ?, '', 'agent', 'xyra', ?, ?, ?, ?, ?, ?)`,
    [id, USER, `标题-${id}`, opts.origin ?? null, opts.deliver_at ?? null, opts.read_at ?? null, opts.archived_at ?? null, opts.deleted_at ?? null, opts.created_at ?? utc(0)],
  );
}

beforeAll(async () => {
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();

  const app = express();
  app.use(express.json());
  app.use(inboxRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;

  // 六态种子(created_at 递增控制排序):m1 未读已投/m2 已读/m3 归档/m4 软删+广播锚/
  // m5 legacy 未到期定时行(功能已下线,读端日落过滤仍须挡住它)/m6 过去 deliver_at 已投未读
  await seed('m1', { created_at: utc(-50_000) });
  await seed('m2', { read_at: utc(-40_000), created_at: utc(-40_000) });
  await seed('m3', { archived_at: utc(-30_000), created_at: utc(-30_000) });
  await seed('m4', { deleted_at: utc(-20_000), origin: 'b1', created_at: utc(-20_000) });
  await seed('m5', { deliver_at: utc(3600_000), created_at: utc(-10_000) });
  await seed('m6', { deliver_at: utc(-5_000), created_at: utc(-5_000) });
});

afterAll(() => { srv?.close(); });

describe('/agent/inbox', () => {
  it('未带 token → 401', async () => {
    const r = await fetch(`${base}/agent/inbox`);
    expect(r.status).toBe(401);
  });

  it('filter=all:已投递、未归档、未删(m6 由过去 deliver_at 生效)', async () => {
    const { messages } = await api('/agent/inbox?filter=all');
    expect(messages.map((m: any) => m.id)).toEqual(['m6', 'm2', 'm1']);
  });

  it('filter=unread', async () => {
    const { messages } = await api('/agent/inbox?filter=unread');
    expect(messages.map((m: any) => m.id)).toEqual(['m6', 'm1']);
  });

  it('filter=archived;scheduled 档已下线(未知值按 all,legacy 未到期行 m5 不冒出)', async () => {
    expect((await api('/agent/inbox?filter=archived')).messages.map((m: any) => m.id)).toEqual(['m3']);
    const { messages } = await api('/agent/inbox?filter=scheduled');
    expect(messages.map((m: any) => m.id)).toEqual(['m6', 'm2', 'm1']);
    expect(messages.some((m: any) => 'deliver_at' in m)).toBe(false); // serialize 不再回传 deliver_at
  });

  it('unread-count:count=未读数,latestId=最新已投递(含已读)', async () => {
    const r = await api('/agent/inbox/unread-count');
    expect(r.count).toBe(2);
    expect(r.latestId).toBe('m6');
  });

  it('PATCH read 往返 + 归档不隐含已读', async () => {
    expect((await api('/agent/inbox/m1', { method: 'PATCH', body: JSON.stringify({ read: true }) })).ok).toBe(true);
    expect((await api('/agent/inbox/unread-count')).count).toBe(1);
    expect((await api('/agent/inbox/m1', { method: 'PATCH', body: JSON.stringify({ read: false }) })).ok).toBe(true);
    expect((await api('/agent/inbox/unread-count')).count).toBe(2);
    // 空 body → 400
    const bad = await fetch(`${base}/agent/inbox/m1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' }, body: '{}' });
    expect(bad.status).toBe(400);
  });

  it('read-all:清未读但不动 legacy 未投递行', async () => {
    expect((await api('/agent/inbox/read-all', { method: 'POST' })).ok).toBe(true);
    expect((await api('/agent/inbox/unread-count')).count).toBe(0);
    const m5 = await query<any[]>(`SELECT read_at FROM inbox_messages WHERE id = 'm5'`);
    expect(m5[0].read_at).toBeNull();
  });

  it('DELETE 软删:视图消失、广播游标仍含软删行', async () => {
    expect((await api('/agent/inbox/m6', { method: 'DELETE' })).ok).toBe(true);
    const { messages } = await api('/agent/inbox?filter=all');
    expect(messages.map((m: any) => m.id)).not.toContain('m6');
    // m4 是软删的广播行,MAX 游标必须仍能看到它(不过滤 deleted_at)
    const cur = await query<any[]>(`SELECT MAX(created_at) AS c FROM inbox_messages WHERE user_id = ? AND origin_broadcast_id IS NOT NULL`, [USER]);
    expect(cur[0].c).toBeTruthy();
    // 已删的再删 → 404
    const r = await fetch(`${base}/agent/inbox/m6`, { method: 'DELETE', headers: { Authorization: 'Bearer x' } });
    expect(r.status).toBe(404);
  });

  it('pull:未配置云端(brain 无 inbox seam)→ 200 优雅降级', async () => {
    const r = await api('/agent/inbox/pull', { method: 'POST' });
    expect(r.pulled).toBe(false);
    expect(r.added).toBe(0);
  });
});

describe('/agent/inbox 领取条件', () => {
  const REQ = { minVersion: '2.11.0', tiers: ['plus', 'pro'] };
  const ITEMS = [{ kind: 'points', amount: 1 }];
  const c1 = async (): Promise<any> => (await api('/agent/inbox?filter=all')).messages.find((x: any) => x.id === 'c1');
  beforeAll(async () => {
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, attachments, created_at)
       VALUES ('c1', ?, '奖励', '', 'server', 'forsion', 'b-c1', ?, ?)`,
      [USER, JSON.stringify({ items: ITEMS, claimed: false, requires: REQ }), utc(-1_000)],
    );
  });
  afterAll(() => { delete (deps().brain as any).inbox; });

  it('列表把 requires 原样带给阅读面板', async () => {
    expect((await c1()).attachments).toEqual({ items: ITEMS, claimed: false, requires: REQ });
  });

  it('thread 判别列:服务端广播行解析成 {kind,ticketId,event};agent 信带同形 JSON / 坏 id / 坏 JSON 一律 null(信任闸)', async () => {
    const TID = '11111111-1111-4111-8111-111111111111';
    const ins = (id: string, kind: string, thread: string | null) => query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, thread, created_at) VALUES (?, ?, ?, '', ?, 'forsion', ?, ?, ?)`,
      [id, USER, `t-${id}`, kind, kind === 'server' ? `b-${id}` : null, thread, utc(1_000)],
    );
    await ins('th1', 'server', JSON.stringify({ kind: 'feedback', ticketId: TID, event: 'admin_reply' }));
    await ins('th2', 'agent', JSON.stringify({ kind: 'feedback', ticketId: TID, event: 'admin_reply' }));
    await ins('th3', 'server', JSON.stringify({ kind: 'feedback', ticketId: '../etc' }));
    await ins('th4', 'server', '{oops');
    const r = await api('/agent/inbox?filter=all');
    const by = (id: string) => r.messages.find((m: any) => m.id === id);
    expect(by('th1').thread).toEqual({ kind: 'feedback', ticketId: TID, event: 'admin_reply' });
    expect(by('th2').thread).toBeNull();
    expect(by('th3').thread).toBeNull();
    expect(by('th4').thread).toBeNull();
    for (const id of ['th1', 'th2', 'th3', 'th4']) await query(`DELETE FROM inbox_messages WHERE id = ?`, [id]);
  });

  it('领取:body.client 原样转发;服务端 403 claim_requirements_unmet 透传错误码且本地不翻 claimed;满足后再领才翻', async () => {
    const claimBroadcast = vi.fn()
      .mockRejectedValueOnce(Object.assign(
        new Error(JSON.stringify({ error: 'claim_requirements_unmet', detail: '需要客户端 2.11.0 及以上版本才能领取' })), { status: 403 }))
      .mockResolvedValueOnce({ claimed: true, alreadyClaimed: false });
    (deps().brain as any).inbox = { claimBroadcast };
    const r1 = await fetch(`${base}/agent/inbox/c1/claim`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' }, body: JSON.stringify({ client: 'desktop/2.10.1' }),
    });
    expect(r1.status).toBe(403);
    expect(await r1.json()).toEqual({ error: 'claim_requirements_unmet', detail: '需要客户端 2.11.0 及以上版本才能领取' });
    expect(claimBroadcast).toHaveBeenLastCalledWith('b-c1', 'desktop/2.10.1');
    expect((await c1()).attachments.claimed).toBe(false);

    expect(await api('/agent/inbox/c1/claim', { method: 'POST', body: JSON.stringify({ client: 'desktop/2.11.0' }) })).toEqual({ ok: true, alreadyClaimed: false });
    expect(claimBroadcast).toHaveBeenLastCalledWith('b-c1', 'desktop/2.11.0');
    expect((await c1()).attachments).toEqual({ items: ITEMS, claimed: true, requires: REQ });
  });

  it('老桌面不带 client → 转发 undefined(服务端按「没报版本」处理)', async () => {
    const claimBroadcast = vi.fn().mockResolvedValue({ claimed: true, alreadyClaimed: true });
    (deps().brain as any).inbox = { claimBroadcast };
    await api('/agent/inbox/c1/claim', { method: 'POST' });
    expect(claimBroadcast).toHaveBeenLastCalledWith('b-c1', undefined);
  });
});

describe('POST /agent/inbox/mirror(12-06:云端那份已读 / 已归档 → 本机那份标已读)', () => {
  const row = async (id: string) => (await query<any[]>(`SELECT read_at, read_by, archived_at FROM inbox_messages WHERE id = ?`, [id]))[0];
  it('按 origin_broadcast_id 标已读、记 read_by=cloud、不碰归档;早读过的不改;别的用户、软删的不碰;脏 id 跳过', async () => {
    await seed('mr1', { origin: 'bc-1' });
    await seed('mr2', { origin: 'bc-2' });
    await seed('mr3', { origin: 'bc-3', read_at: utc(-60_000) });
    await seed('mr4', { origin: 'bc-4', deleted_at: utc(-60_000) });
    await query(`INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id) VALUES ('mr5', 'other', 't', '', 'server', 'forsion', 'bc-1')`);
    const r = await api('/agent/inbox/mirror', { method: 'POST', body: JSON.stringify({ items: [
      { broadcastId: 'bc-1' }, { broadcastId: 'bc-2', archived: true }, { broadcastId: 'bc-3' }, { broadcastId: 'bc-4' }, { broadcastId: "x' OR 1=1 --" },
    ] }) });
    expect(r).toMatchObject({ ok: true });
    expect(await row('mr1')).toMatchObject({ read_by: 'cloud' });
    expect((await row('mr1')).read_at).toBeTruthy();
    expect((await row('mr2')).read_at).toBeTruthy();
    expect((await row('mr2')).archived_at).toBeNull(); // 归档不抄
    expect(await row('mr3')).toMatchObject({ read_at: utc(-60_000).slice(0, 19), read_by: null }); // 早读过的不改
    expect((await row('mr4')).read_at).toBeNull();
    expect((await row('mr5')).read_at).toBeNull();
    for (const id of ['mr1', 'mr2', 'mr3', 'mr4', 'mr5']) await query(`DELETE FROM inbox_messages WHERE id = ?`, [id]);
  });
  it('没带 items → 400', async () => {
    const r = await fetch(`${base}/agent/inbox/mirror`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' }, body: '{}' });
    expect(r.status).toBe(400);
  });
});
