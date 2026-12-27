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

  it('includes an older referenced letter only in its own visible folder', async () => {
    const ids = async (id:string) => (await api('/agent/inbox?filter=all&limit=1&include='+id)).messages.map((m:any) => m.id);
    expect(await ids('m1')).toEqual(['m6','m1']);
    for (const id of ['m3','m4','m5','m6']) expect(await ids(id)).toEqual(['m6']);
  });

  it('passive header projection excludes expired letters without archiving and omits message bodies', async () => {
    await seed('passive',{created_at:utc(-1000)});
    try {
      await query("UPDATE inbox_messages SET body='secret',expires_at=? WHERE id='passive'", [utc(-100)]);
      const {messages} = await api('/agent/inbox?projection=headers');
      expect(messages.map((m:any)=>m.id)).toEqual(['m6','m2','m1']);
      expect(await query("SELECT archived_at FROM inbox_messages WHERE id='passive'")).toEqual([{archived_at:null}]);
      await query("UPDATE inbox_messages SET expires_at=NULL WHERE id='passive'");
      expect((await api('/agent/inbox?projection=headers&limit=1')).messages[0]).toMatchObject({id:'passive',body:''});
    } finally { await query("DELETE FROM inbox_messages WHERE id='passive'"); }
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

  it('unread-count 可排除云端镜像,保留旧响应形状且不返回正文', async () => {
    const ids = ['filter-local', 'filter-cloud', 'filter-read', 'filter-archived', 'filter-attachment', 'filter-other'];
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-local', USER, 'local', '正文', null, null, null, null, utc(2_000)],
    );
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-cloud', USER, 'cloud', '镜像正文', 'broadcast-1', null, null, null, utc(2_001)],
    );
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-read', USER, 'read', '已读正文', null, utc(1_000), null, null, utc(2_002)],
    );
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-archived', USER, 'archived', '归档正文', null, null, utc(1_000), null, utc(2_003)],
    );
    const latestAt = utc(4_000);
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-attachment', USER, 'attachment', '附件正文', null, null, null, JSON.stringify({ items: [{ kind: 'file' }], claimed: false }), latestAt],
    );
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, read_at, archived_at, attachments, created_at)
       VALUES (?, ?, ?, ?, 'server', 'fixture', ?, ?, ?, ?, ?)`,
      ['filter-other', 'other-user', 'other', '别的账号', null, null, null, null, utc(5_000)],
    );
    try {
      const old = await api('/agent/inbox/unread-count');
      const filtered = await api('/agent/inbox/unread-count?excludeCloudOrigin=1');
      const currentFrontendView = await api('/agent/inbox?filter=all');
      expect(old.supportsExcludeCloudOrigin).toBeUndefined();
      expect(Object.keys(old).sort()).toEqual(['count', 'latestAt', 'latestId']);
      expect(old).toEqual({ count: 5, latestId: 'filter-attachment', latestAt });
      expect(filtered).toMatchObject({ latestId: old.latestId, latestAt });
      expect(Object.keys(filtered).sort()).toEqual(['count', 'latestAt', 'latestId', 'legacy', 'revision', 'supportsExcludeCloudOrigin']);
      expect(filtered.supportsExcludeCloudOrigin).toBe(true);
      expect(filtered.count).toBe(old.count - 1);
      expect(filtered.count).toBe(currentFrontendView.messages.filter((m: any) => !m.origin_broadcast_id && !m.read_at && !m.archived_at).length);
      expect(filtered).not.toHaveProperty('body');
      expect(filtered).not.toHaveProperty('attachments');
      expect(filtered.legacy.every((m: any) => !('body' in m) && !('attachments' in m))).toBe(true);
      const beforeArchive = filtered.revision;
      await query(`UPDATE inbox_messages SET archived_at = ? WHERE id = 'filter-read'`, [utc(3_000)]);
      const afterArchive = await api('/agent/inbox/unread-count?excludeCloudOrigin=1');
      expect(afterArchive.revision).not.toBe(beforeArchive);
    } finally {
      await query(`DELETE FROM inbox_messages WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    }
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
    const readAt = utc(-60_000); // 只算一次:写入和断言各算一次的话,跨秒就差 1 秒
    await seed('mr3', { origin: 'bc-3', read_at: readAt });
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
    expect(await row('mr3')).toMatchObject({ read_at: readAt, read_by: null }); // 早读过的不改
    expect((await row('mr4')).read_at).toBeNull();
    expect((await row('mr5')).read_at).toBeNull();
    for (const id of ['mr1', 'mr2', 'mr3', 'mr4', 'mr5']) await query(`DELETE FROM inbox_messages WHERE id = ?`, [id]);
  });
  it('没带 items → 400', async () => {
    const r = await fetch(`${base}/agent/inbox/mirror`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' }, body: '{}' });
    expect(r.status).toBe(400);
  });
});

describe('thread: addon-proposal(插件拓展提议卡,第 3 期 C5)', () => {
  const PID = '22222222-2222-4222-8222-222222222222';
  /** 服务端 proposals.ts threadOf 的原样形状。 */
  const valid = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'addon-proposal', event: 'created', proposalId: PID, itemId: 'item-1',
    parent: { id: 'item-1', name: 'Flashcards' },
    addon: { name: 'Anki sync', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' },
    hooks: {
      declared: { extends: [{ id: 'flashcards', minVersion: '1.0.0' }], overlay: { commands: { export: { title: 'Export to Anki' } } } },
      reported: { selfReported: true, items: [{ kind: 'command', id: 'export', where: 'after' }] },
    },
    message: 'Adds an Anki export.', proposer: { id: 'user-9', name: 'lin' },
    reviewed: false, publish: false, publishedItemId: null, status: 'open', note: null,
    ...over,
  });
  let n = 0;
  const thread = async (t: unknown, kind = 'server'): Promise<any> => {
    const id = `ap${++n}`;
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, origin_broadcast_id, thread, created_at) VALUES (?, ?, ?, '', ?, 'forsion', ?, ?, ?)`,
      [id, USER, `t-${id}`, kind, kind === 'server' ? `b-${id}` : null, typeof t === 'string' ? t : JSON.stringify(t), utc(2_000)],
    );
    const r = await api('/agent/inbox?filter=all&limit=200');
    await query(`DELETE FROM inbox_messages WHERE id = ?`, [id]);
    return r.messages.find((m: any) => m.id === id).thread;
  };

  it('服务端广播的合法提议 → 按服务端的形状重建(只留认得的键,命令改写只留 id)', async () => {
    expect(await thread(valid({ extraKey: 'dropped' }))).toEqual({
      kind: 'addon-proposal', event: 'created', proposalId: PID, itemId: 'item-1',
      parent: { id: 'item-1', name: 'Flashcards' },
      addon: { name: 'Anki sync', packageId: 'anki-sync', version: '0.1.0', kind: 'feature' },
      hooks: {
        declared: { extends: [{ id: 'flashcards' }], overlay: { commands: { export: {} } } },
        reported: { selfReported: true, items: [{ kind: 'command', id: 'export', where: 'after' }] },
      },
      message: 'Adds an Anki export.', proposer: { id: 'user-9', name: 'lin' },
      reviewed: false, publish: false, publishedItemId: null, status: 'open', note: null,
    });
    // 作者的决定、并入(带版本)、没附挂接清单、空说明、适配拓展
    expect(await thread(valid({ event: 'declined', status: 'declined', note: 'Not now.' }))).toMatchObject({ event: 'declined', status: 'declined', note: 'Not now.' });
    expect(await thread(valid({ event: 'absorbed', status: 'absorbed', version: '2.0.0' }))).toMatchObject({ event: 'absorbed', version: '2.0.0' });
    expect(await thread(valid({ hooks: { declared: { extends: [{ id: 'a' }, { id: 'b' }], overlay: null }, reported: null }, message: '', addon: { name: 'Bridge', packageId: null, version: null, kind: 'adapter' } })))
      .toMatchObject({ hooks: { declared: { extends: [{ id: 'a' }, { id: 'b' }], overlay: null }, reported: null }, message: '', addon: { packageId: null, version: null, kind: 'adapter' } });
    // 清单 256 项照收(服务端的上限)
    const many = Array.from({ length: 256 }, (_, i) => ({ id: `c${i}` }));
    const t = await thread(valid({ hooks: { declared: null, reported: { selfReported: true, items: many } } }));
    expect(t.hooks.reported.items).toHaveLength(256);
    // 引擎重建的那份再过一遍还是它自己(桌面用同一套核法)
    expect(await thread(await thread(valid()))).toEqual(await thread(valid()));
  });

  it('不是服务端广播的(本地 / agent 信带同形 JSON)→ 无线程', async () => {
    expect(await thread(valid(), 'agent')).toBeNull();
    expect(await thread(valid(), 'system')).toBeNull();
  });

  it('任何一项形状不对 / 超上限 / 不在枚举里 → 整条当无线程(普通消息)', async () => {
    const long = (n: number) => 'x'.repeat(n);
    const bad: [string, Record<string, unknown>][] = [
      ['proposalId 不是 uuid', { proposalId: '../x' }],
      ['proposalId 类型', { proposalId: 7 }],
      ['itemId 形状', { itemId: 'a/b', parent: { id: 'a/b', name: null } }],
      ['itemId 超长', { itemId: long(129), parent: { id: long(129), name: null } }],
      ['parent.id 和 itemId 不一致', { parent: { id: 'other', name: null } }],
      ['parent.name 超长(商店条目名最长 255)', { parent: { id: 'item-1', name: long(256) } }],
      ['event 不在枚举里', { event: 'hacked' }],
      ['status 不在枚举里', { status: 'merged' }],
      ['addon.name 超长', { addon: { name: long(101), packageId: null, version: null, kind: 'feature' } }],
      ['addon.name 换行', { addon: { name: 'a\nb', packageId: null, version: null, kind: 'feature' } }],
      ['addon.name 空', { addon: { name: '  ', packageId: null, version: null, kind: 'feature' } }],
      ['addon.packageId 形状', { addon: { name: 'x', packageId: 'Bad_ID', version: null, kind: 'feature' } }],
      ['addon.version 超长', { addon: { name: 'x', packageId: null, version: long(65), kind: 'feature' } }],
      ['addon.kind 枚举', { addon: { name: 'x', packageId: null, version: null, kind: 'content' } }],
      ['message 超长', { message: long(4001) }],
      ['message 类型', { message: ['x'] }],
      ['note 超长', { note: long(1001) }],
      ['proposer.id 形状', { proposer: { id: 'a b', name: 'lin' } }],
      ['proposer.name 超长', { proposer: { id: 'u', name: long(101) } }],
      ['proposer 缺', { proposer: null }],
      ['reviewed 不是 false', { reviewed: true }],
      ['publish 类型', { publish: 'yes' }],
      ['publishedItemId 形状', { publishedItemId: 'a b' }],
      ['version 超长', { event: 'absorbed', status: 'absorbed', version: long(65) }],
      ['hooks 缺', { hooks: null }],
      ['declared.extends 超过两项', { hooks: { declared: { extends: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], overlay: null }, reported: null } }],
      ['declared.extends id 形状', { hooks: { declared: { extends: [{ id: 'A!' }], overlay: null }, reported: null } }],
      ['overlay 命令 id 形状', { hooks: { declared: { extends: [{ id: 'a' }], overlay: { commands: { '../x': {} } } }, reported: null } }],
      ['overlay 超过 64 条', { hooks: { declared: { extends: [{ id: 'a' }], overlay: { commands: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`c${i}`, { hidden: true }])) } }, reported: null } }],
      ['reported 没标 selfReported', { hooks: { declared: null, reported: { items: [] } } }],
      ['reported 超过 256 项', { hooks: { declared: null, reported: { selfReported: true, items: Array.from({ length: 257 }, () => ({})) } } }],
      ['reported 项的字段名', { hooks: { declared: null, reported: { selfReported: true, items: [{ '1bad': 'x' }] } } }],
      ['reported 项的值是对象', { hooks: { declared: null, reported: { selfReported: true, items: [{ id: { x: 1 } }] } } }],
      ['reported 项的文字超长', { hooks: { declared: null, reported: { selfReported: true, items: [{ id: long(501) }] } } }],
      ['reported 项超过 16 个字段', { hooks: { declared: null, reported: { selfReported: true, items: [Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 1]))] } } }],
    ];
    for (const [why, over] of bad) expect(await thread(valid(over)), why).toBeNull();
    expect(await thread('{not json')).toBeNull();
  });

  it('老形状不受影响(feedback / market-comment 照旧)', async () => {
    const TID = '11111111-1111-4111-8111-111111111111';
    expect(await thread({ kind: 'feedback', ticketId: TID, event: 'admin_reply' })).toEqual({ kind: 'feedback', ticketId: TID, event: 'admin_reply' });
    expect(await thread({ kind: 'market-comment', itemId: 'i1', commentId: 'c1', itemName: 'X' })).toEqual({ kind: 'market-comment', itemId: 'i1', commentId: 'c1', itemName: 'X' });
    expect(await thread({ kind: 'something-else', id: 1 })).toBeNull();
  });
});
