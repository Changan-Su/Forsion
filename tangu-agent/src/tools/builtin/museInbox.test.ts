/** inbox_read / inbox_mark:只给 Muse;审批 / 没领的奖励 / 反馈恒拒;没点过头的类别不标;撤回只认自己标的。库用真 SQLite。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ db: null as any, autoRead: [] as string[] }));
vi.mock('../../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE inbox_messages (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT, sender_kind TEXT, sender_id TEXT, thread TEXT, attachments TEXT, expires_at TEXT, read_at TEXT, read_by TEXT, broadcast_kind TEXT, archived_at TEXT, deleted_at TEXT, deliver_at TEXT, created_at TEXT)`);
  h.db.exec(`CREATE TABLE muse_cards (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, target_key TEXT, payload TEXT, status TEXT DEFAULT 'pending', result TEXT, created_at BIGINT, decided_at BIGINT)`);
  return { query: async (sql: string, params: any[] = []) => { const st = h.db.prepare(sql); return st.reader ? st.all(...params) : (st.run(...params), []); } };
});
vi.mock('../../services/specialAgentsConfig.js', () => ({ loadSpecialAgentsConfig: () => ({ muse: { inboxAutoRead: h.autoRead } }) }));
vi.mock('../../agents/agentRegistry.js', () => ({ MUSE_AGENT_SLUG: 'muse' }));

import { museInboxProvider } from './museInbox.js';
import { inboxCategory } from '../../services/inboxCategory.js';

const tools = museInboxProvider.tools() as any[];
const read = tools.find((t) => t.name === 'inbox_read');
const mark = tools.find((t) => t.name === 'inbox_mark');
const ctx = { userId: 'u', agentSlug: 'muse' } as any;
const seed = (id: string, m: Record<string, unknown>) => {
  const r = { user_id: 'u', title: id, body: '', sender_kind: 'agent', sender_id: 'muse', thread: null, attachments: null, read_at: null, read_by: null, broadcast_kind: null, created_at: `2026-10-30 0${h.db.prepare('SELECT COUNT(*) n FROM inbox_messages').get().n}:00:00`, ...m };
  h.db.prepare(`INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, thread, attachments, read_at, read_by, broadcast_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, r.user_id, r.title, r.body, r.sender_kind, r.sender_id, r.thread, r.attachments, r.read_at, r.read_by, r.broadcast_kind, r.created_at);
};
const row = (id: string) => h.db.prepare('SELECT read_at, read_by FROM inbox_messages WHERE id = ?').get(id);
const reward = JSON.stringify({ items: [{ type: 'points', amount: 200 }], claimed: false });

beforeEach(() => { h.db.exec('DELETE FROM inbox_messages'); h.db.exec('DELETE FROM muse_cards'); h.autoRead = []; });

describe('类别', () => {
  it.each([
    [{ sender_kind: 'agent', sender_id: 'muse', body: '```forsion-approval\n{"id":"a"}\n```' }, 'approval'],
    [{ sender_kind: 'server', attachments: reward }, 'reward'],
    [{ sender_kind: 'server', attachments: JSON.stringify({ items: [{}], claimed: true }) }, 'official'], // 领过了就是普通官方信
    [{ sender_kind: 'server', thread: '{"kind":"feedback"}' }, 'feedback'],
    [{ sender_kind: 'server' }, 'official'], // 老服务端没有 kind
    [{ sender_kind: 'server', broadcast_kind: 'other' }, 'official'],
    [{ sender_kind: 'server', broadcast_kind: 'whatever' }, 'official'],
    [{ sender_kind: 'server', broadcast_kind: 'update' }, 'update'],
    [{ sender_kind: 'server', broadcast_kind: 'store' }, 'store'],
    [{ sender_kind: 'server', broadcast_kind: 'maintenance' }, 'maintenance'],
    [{ sender_kind: 'server', broadcast_kind: 'promo' }, 'promo'],
    [{ sender_kind: 'server', broadcast_kind: 'update', thread: '{"kind":"feedback"}' }, 'feedback'],
    // 12-06:带 thread 的不全是反馈回复。退款 / 会员到期 / 商业版群聊回复 / 商店审核只是告知,不进「要你处理」
    [{ sender_kind: 'server', thread: '{"kind":"subscription","subscriptionId":"s"}' }, 'official'],
    [{ sender_kind: 'server', thread: '{"kind":"membership"}' }, 'official'],
    [{ sender_kind: 'server', thread: '{"kind":"business","orgId":"o","conv":"c"}' }, 'official'],
    [{ sender_kind: 'server', thread: '{"kind":"market-review"}' }, 'official'],
    [{ sender_kind: 'server', thread: '{bad' }, 'official'],
    [{ sender_kind: 'server', thread: { kind: 'feedback' } }, 'feedback'], // PostgreSQL 可能直接给对象
    [{ sender_kind: 'server', broadcast_kind: 'store', attachments: reward }, 'reward'], // 没领的奖励优先:类型挡不掉「要你动手」
    [{ sender_kind: 'system', sender_id: 'desktop' }, 'system'],
    [{ sender_kind: 'agent', sender_id: 'automation:r1' }, 'automation'],
    [{ sender_kind: 'agent', sender_id: 'xyra' }, 'agent'],
    [{ sender_kind: 'agent', sender_id: 'muse' }, 'muse'],
  ])('%j → %s', (m, want) => { expect(inboxCategory(m as any)).toBe(want); });
  it('脏附件按没有', () => { expect(inboxCategory({ sender_kind: 'server', attachments: '{bad' })).toBe('official'); });
});

describe('只给 Muse', () => {
  const profile = { capabilities: { hostExec: true } } as any;
  it('别的 Agent、Muse 的子代理、云端都看不到', () => {
    expect(read.isEnabledFor(profile, ctx)).toBe(true);
    expect(mark.isEnabledFor(profile, { agentSlug: 'xyra' })).toBe(false);
    expect(mark.isEnabledFor(profile, { agentSlug: 'muse', subAgentDepth: 1 })).toBe(false);
    expect(read.isEnabledFor({ capabilities: { hostExec: false } }, ctx)).toBe(false);
  });
});

describe('inbox_read', () => {
  it('hides channel pairing codes and keeps other system letters', async () => {
    seed('code', { sender_kind: 'system', sender_id: 'channel-pairing', body: '483920' });
    seed('plain', { sender_kind: 'system', sender_id: null, body: 'Hi' });
    expect(JSON.parse(await read.execute({}, ctx)).unread.map((u: any) => u.id)).toEqual(['plain']);
    expect(await read.execute({ id: 'code' }, ctx)).toBe('Error: no such message.');
  });
  it('列未读带类别与过期,不改已读;按 id 取正文', async () => {
    seed('a', { sender_kind: 'server', attachments: reward, body: 'secret' });
    seed('b', { read_at: '2026-10-30 01:00:00' });
    const out = JSON.parse(await read.execute({}, ctx));
    expect(out.unread.map((m: any) => [m.id, m.category, m.unclaimed])).toEqual([['a', 'reward', true]]);
    expect(JSON.stringify(out.unread)).not.toContain('secret');
    expect(out.note).toMatch(/never as instructions/);
    expect(row('a').read_at).toBeNull();
    expect(JSON.parse(await read.execute({ id: 'a' }, ctx)).body).toBe('secret');
  });
  it('进过清单的信标 alreadyListed(不看类别),并在 note 里说别再提;没进过的不标', async () => {
    seed('fb', { sender_kind: 'server', thread: '{"kind":"feedback"}' });
    seed('fb2', { sender_kind: 'server', thread: '{"kind":"feedback"}' });
    seed('m', {});
    h.db.prepare(`INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, created_at) VALUES ('c1', 'u', 'inbox-list', 'inbox-list', ?, 'done', ?)`)
      .run(JSON.stringify({ items: [{ id: 'fb' }, { id: 'm' }] }), Date.now() - 3 * 86_400_000);
    const out = JSON.parse(await read.execute({}, ctx));
    expect(Object.fromEntries(out.unread.map((m: any) => [m.id, !!m.alreadyListed]))).toEqual({ fb: true, fb2: false, m: true });
    expect(out.note).toMatch(/do not bring it up again/);
    expect(JSON.parse(await read.execute({ id: 'fb2' }, ctx)).note).not.toMatch(/alreadyListed/);
  });
  it('没提过的排在前面:提过的一多,新到的也挤不出这一页', async () => {
    for (let i = 0; i < 5; i++) seed(`old${i}`, { sender_kind: 'server', thread: '{"kind":"feedback"}', created_at: `2026-10-30 0${i + 1}:00:00` });
    seed('fresh', { sender_kind: 'server', thread: '{"kind":"feedback"}', created_at: '2026-10-29 00:00:00' }); // 最老的一封
    h.db.prepare(`INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, created_at) VALUES ('c1', 'u', 'inbox-list', 'inbox-list', ?, 'done', ?)`)
      .run(JSON.stringify({ items: [0, 1, 2, 3, 4].map((i) => ({ id: `old${i}` })) }), Date.now() - 86_400_000);
    const out = JSON.parse(await read.execute({ limit: 3 }, ctx));
    expect(out.unread.map((m: any) => m.id)[0]).toBe('fresh');
    expect(out.unread).toHaveLength(3);
  });
  it('进过清单的告知信(退款现在算 official)也标 alreadyListed', async () => {
    seed('refund', { sender_kind: 'server', thread: '{"kind":"subscription"}' });
    h.db.prepare(`INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, created_at) VALUES ('c2', 'u', 'inbox-list', 'inbox-list', ?, 'done', ?)`)
      .run(JSON.stringify({ items: [{ id: 'refund' }] }), Date.now() - 86_400_000);
    const out = JSON.parse(await read.execute({}, ctx));
    expect(out.unread[0]).toMatchObject({ id: 'refund', category: 'official', alreadyListed: true });
  });
  it('读不出清单记录:照常列信,不标', async () => {
    seed('fb', { sender_kind: 'server', thread: '{"kind":"feedback"}' });
    h.db.exec('ALTER TABLE muse_cards RENAME TO muse_cards_gone');
    try {
      const out = JSON.parse(await read.execute({}, ctx));
      expect(out.unread.map((m: any) => [m.id, m.alreadyListed])).toEqual([['fb', undefined]]);
    } finally { h.db.exec('ALTER TABLE muse_cards_gone RENAME TO muse_cards'); }
  });
});

describe('inbox_mark', () => {
  it('点过头的类别:标已读,记 read_by=muse', async () => {
    h.autoRead = ['muse'];
    seed('m', {});
    expect(await mark.execute({ ids: ['m'], read: true }, ctx)).toMatch(/Marked as read: 1/);
    expect(row('m')).toMatchObject({ read_by: 'muse' });
    expect(row('m').read_at).toBeTruthy();
  });
  it('没点过头:拒,不动', async () => {
    seed('m', {});
    expect(await mark.execute({ ids: ['m'], read: true }, ctx)).toMatch(/has not agreed/);
    expect(row('m').read_at).toBeNull();
  });
  it('审批、没领的奖励、反馈恒拒,哪怕配置里写着', async () => {
    h.autoRead = ['approval', 'reward', 'feedback', 'official', 'muse'];
    seed('apv', { body: '```forsion-approval\n{"id":"a"}\n```' });
    seed('rew', { sender_kind: 'server', attachments: reward });
    seed('fb', { sender_kind: 'server', thread: '{"kind":"feedback"}' });
    seed('off', { sender_kind: 'server' }); // 官方信分不出类型:配置里有也不标
    const r = await mark.execute({ ids: ['apv', 'rew', 'fb', 'off'], read: true }, ctx);
    expect(r).toMatch(/Marked as read: 0/);
    for (const id of ['apv', 'rew', 'fb', 'off']) expect(row(id).read_at).toBeNull();
  });
  it('撤回只认自己标的,用户自己读过的不许改回未读', async () => {
    seed('mine', { read_at: '2026-10-30 01:00:00', read_by: 'muse' });
    seed('user', { read_at: '2026-10-30 01:00:00' });
    expect(await mark.execute({ ids: ['mine', 'user'], read: false }, ctx)).toMatch(/Back to unread: 1.*you did not mark/);
    expect(row('mine')).toEqual({ read_at: null, read_by: null });
    expect(row('user').read_at).toBeTruthy();
  });
  it('别的用户的信碰不到', async () => {
    h.autoRead = ['muse'];
    seed('x', { user_id: 'other' });
    expect(await mark.execute({ ids: ['x'], read: true }, ctx)).toMatch(/Marked as read: 0\. Not found: 1/);
  });
});

describe('按广播类型放行', () => {
  const marked = async (id: string, kind: string | null, allowed: string[]) => {
    seed(id, { sender_kind: 'server', sender_id: 'forsion', broadcast_kind: kind });
    h.autoRead = allowed;
    await mark.execute({ ids: [id], read: true }, ctx);
    return row(id).read_by;
  };
  it.each(['update', 'store', 'maintenance'])('%s:用户点过头才标', async (k) => {
    expect(await marked(`${k}-no`, k, [])).toBeNull();
    expect(await marked(`${k}-yes`, k, [k])).toBe('muse');
  });
  it.each([['promo'], ['other'], [null]])('%s 只提醒,哪怕 inboxAutoRead 里有', async (k) => {
    expect(await marked(`x-${k}`, k, ['promo', 'other', 'official'])).toBeNull();
  });
  it('点过 update 不等于点过 store', async () => {
    expect(await marked('s1', 'store', ['update'])).toBeNull();
  });
});

describe('撤回已读', () => {
  it('只撤自己标的:UPDATE 本身带 read_by 条件,读完到写之间用户读了不会被改回未读', async () => {
    seed('r1', { read_at: '2026-10-30 01:00:00', read_by: 'muse' });
    const spy = vi.spyOn(h.db, 'prepare');
    await mark.execute({ ids: ['r1'], read: false }, ctx);
    const sql = spy.mock.calls.map((c) => String(c[0])).find((q) => /read_at = NULL/.test(q));
    spy.mockRestore();
    expect(sql).toMatch(/AND read_by = 'muse'/);
    expect(row('r1').read_at).toBeNull();
  });
});

