/** Muse 私聊卡片:写口只有 decideMuseCard、推荐闸、记忆落点。库用真 SQLite(RETURNING / CAS 是这里要钉的东西)。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  db: null as any,
  owner: 'a'.repeat(64) as string | null | undefined,
  dmOk: true,
  dms: [] as Array<{ text: string; origin: string }>,
  memory: [] as string[],
  logs: [] as string[],
  configFails: false,
  memoryFails: false,
  entries: [] as Array<{ id: string; content: string }>,
  mutations: [] as any[],
  muse: { inboxAutoRead: [] as string[], inboxIgnored: [] as string[] } as any,
  onboarding: {} as any,
  ensured: 0,
  valid: true,
  upsert: { ok: true, trigger: { id: 'w-1' } } as any,
  upserts: [] as any[],
  cwds: [] as unknown[],
  remember: true,
}));

vi.mock('../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE inbox_messages (id TEXT, user_id TEXT, title TEXT, body TEXT, sender_kind TEXT, sender_id TEXT, thread TEXT, attachments TEXT, expires_at TEXT, read_at TEXT, read_by TEXT, broadcast_kind TEXT, archived_at TEXT, deleted_at TEXT, deliver_at TEXT, origin_broadcast_id TEXT)`);
  h.db.exec(`CREATE TABLE chat_sessions (id TEXT, user_id TEXT)`);
  h.db.exec(`CREATE TABLE chat_messages (id TEXT, session_id TEXT, content TEXT, origin TEXT)`);
  h.db.exec(`CREATE TABLE muse_cards (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, target_key TEXT, payload TEXT, status TEXT DEFAULT 'pending', result TEXT, created_at BIGINT, decided_at BIGINT)`);
  h.db.exec(`CREATE TABLE store_offers (user_id TEXT, item_id TEXT, session_id TEXT, status TEXT, created_at BIGINT, decided_at BIGINT)`);
  h.db.exec(`CREATE TABLE muse_todos (id TEXT, user_id TEXT, status TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  return { query: async (sql: string, params: any[] = []) => { const st = h.db.prepare(sql); return st.reader ? st.all(...params) : (st.run(...params), []); } };
});
vi.mock('./museDm.js', () => ({
  postMuseDm: async (_u: string, text: string, origin: string) => {
    if (!h.dmOk) return { ok: false, error: 'Error: no dm' };
    h.dms.push({ text, origin });
    return { ok: true, sessionId: 's', messageId: 'm' };
  },
}));
vi.mock('../seams/runContext.js', () => ({ runWithAgentSlug: (_s: string, f: () => any) => f() }));
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ host: {
    transactionSync: (fn: any) => h.db.transaction(() => fn((sql: string, params: any[]) => h.db.prepare(sql).all(...params))).immediate(),
  }, brain: { amadeus: { accountNamespace: () => h.owner }, memory: {
    appendMemoryEntry: async (_u: string, t: string) => { h.memory.push(t); },
    appendLogEntry: async (_u: string, t: string) => { h.logs.push(t); },
    getMemorySnapshot: async () => ({ entries: h.entries }),
    mutateMemory: async (_u: string, m: any) => { if (h.memoryFails) throw new Error('memory write failed'); h.mutations.push(m); },
  } } }),
}));
vi.mock('../agents/agentRegistry.js', () => ({ MUSE_AGENT_SLUG: 'muse' }));
vi.mock('./memoryRepository.js', () => ({ normalizeMemoryFact: (f: string) => f.trim().replace(/^[-*+]\s+/, '').replace(/\s+/g, ' ').toLowerCase() }));
vi.mock('./specialAgentsConfig.js', () => ({
  loadSpecialAgentsConfig: () => ({ muse: h.muse }),
  memoryUse: () => ({ remember: h.remember, pastSessions: true, dailyTidy: true }),
  updateMuseConfig: (fn: any) => { if (h.configFails) throw new Error('config lock timeout'); const patch = fn(h.muse); Object.assign(h.muse, patch); return { muse: h.muse }; },
}));
vi.mock('./museState.js', () => ({ MUSE_ONBOARDING_MS: 14 * 86_400_000, patchMuseOnboarding: async (p: any) => { Object.assign(h.onboarding, p); }, ensureMuseOnboarding: async () => { h.ensured = (h.ensured || 0) + 1; return h.onboarding; } }));
vi.mock('../tools/builtin/amadeus.js', () => ({ amadeusVaultPath: () => '' }));
vi.mock('./museTriggers.js', () => ({
  validateTriggerInput: (input: any, opts: any) => { h.cwds.push(opts?.cwd); return h.valid ? { ok: true, value: { desc: 'r', enabled: input.enabled } } : { ok: false, error: 'bad' }; },
  upsertTrigger: async (v: any, _id: unknown, opts: any) => { if (h.upsert instanceof Error) throw h.upsert; h.upserts.push({ v, opts }); return h.upsert; },
}));

import { ledger } from './telemetryLedger.js';
import { configProposal, configVisible } from './museConfigProposal.js';
import { routineProposal } from './museRoutineProposal.js';
import { cloudProposal } from './museCloudProposal.js';
const store = vi.hoisted(() => ({ on: true, picks: '' }));
vi.mock('./storeSettings.js', () => ({ storeSuggestionsOn: () => store.on }));
vi.mock('./storePicks.js', () => ({ musePicks: async () => store.picks }));
import { applyOnboardingIntro, cleanFocusText, decideMuseCard, getMuseCard, inboxAskBlocked, inboxListBlocked, inboxListItems, inboxHint, listMuseCards, pickMuseSettings, postIntroCard, postMuseCard, postSummaryCard, proposalStats, recommendBlocked, recommendHint, recordMessageFeedback } from './museCards.js';

const DAY = 86_400_000;
const plugin = (id = 'better-pdf') => ({ kind: 'plugin' as const, key: `plugin:${id}`, payload: { item: { id, name: 'Better PDF' } }, text: '你这周开了 9 份 PDF。' });

beforeEach(() => {
  h.db.exec('DELETE FROM muse_cards');
  h.db.exec('DELETE FROM muse_todos');
  h.dmOk = true; h.dms.length = 0; h.memory.length = 0; h.logs.length = 0;
  h.muse.inboxAutoRead = []; h.muse.inboxIgnored = [];
  h.owner = 'a'.repeat(64);
  for (const k of ['heartbeatMode','heartbeatOwner','cacheMode','cacheKeepaliveMinutes','heartbeatMinutes', 'activeHours', 'notify', 'maxDmPerDay', 'mode', 'grantedFolders']) delete h.muse[k];
  h.entries = []; h.mutations.length = 0; h.onboarding = {}; h.configFails = false; h.memoryFails = false;
  h.valid = true; h.upsert = { ok: true, trigger: { id: 'w-1' } }; h.upserts.length = 0; h.cwds.length = 0;
  h.remember = true;
});

describe('postMuseCard', () => {
  it('发进私聊:origin 是 proactive:card,正文末尾是带 id 的围栏', async () => {
    const r = await postMuseCard('u', plugin());
    expect(r.ok).toBe(true);
    expect(h.dms[0].origin).toBe('proactive:card');
    expect(h.dms[0].text).toMatch(/^你这周开了 9 份 PDF。\n\n```forsion-muse-card\n\{"id":"[0-9a-f-]+"\}\n```$/);
  });
  it('私聊发不出去:这行撤掉,卡片堆里不留来路不明的卡', async () => {
    h.dmOk = false;
    expect((await postMuseCard('u', plugin())).ok).toBe(false);
    expect(await listMuseCards('u')).toEqual([]);
  });
});

describe('推荐闸', () => {
  it('同一样东西不提第二次,超过一周也不行;一周内只有一张', async () => {
    await postMuseCard('u', plugin());
    expect(await recommendBlocked('u', 'plugin:better-pdf')).toMatch(/already recommended this one/);
    expect(await recommendBlocked('u', 'plugin:other')).toMatch(/last 7 days/);
    const later = Date.now() + 8 * DAY;
    expect(await recommendBlocked('u', 'plugin:other', later)).toBeNull();
    expect(await recommendBlocked('u', 'plugin:better-pdf', later)).toMatch(/already recommended this one/);
  });
  it('别的用户的卡不算', async () => {
    await postMuseCard('other', plugin());
    expect(await recommendBlocked('u', 'plugin:better-pdf')).toBeNull();
  });
  it('简报:额度用掉了就不出现;能推荐时列出提过的', async () => {
    expect(await recommendHint('u')).toContain('[Recommendation]');
    await postMuseCard('u', plugin());
    expect(await recommendHint('u')).toBe('');
    expect(await recommendHint('u', Date.now() + 8 * DAY)).toContain('plugin:better-pdf');
  });
  it('简报带上每周名单;关了插件推荐就不带,也不许再推插件,内置功能照旧', async () => {
    store.picks = '\n[Store shortlist] - minutes | x';
    const on = await recommendHint('u'); expect(on).toContain('[Store shortlist]'); expect(on).not.toContain('search_marketplace');
    store.on = false;
    const off = await recommendHint('u');
    expect(off).not.toContain('[Store shortlist]'); expect(off).not.toContain('search_marketplace'); expect(off).toContain('type:"feature"');
    expect(await recommendBlocked('u', 'plugin:better-pdf')).toMatch(/turned plugin suggestions off/);
    expect(await recommendBlocked('u', 'feature:sync')).toBeNull();
    store.on = true; store.picks = '';
  });
});

describe('decideMuseCard', () => {
  it('不感兴趣:写记忆 + LOG,卡定格;再点 409,副作用不重复', async () => {
    const r = await postMuseCard('u', plugin());
    if (!r.ok) throw new Error('post failed');
    const first = await decideMuseCard('u', r.id, 'dismiss');
    expect(first.ok).toBe(true);
    expect((await getMuseCard('u', r.id))?.status).toBe('dismissed');
    expect(h.memory).toEqual(['The user is not interested in the plugin "Better PDF". Do not recommend it again.']);
    expect(h.logs).toHaveLength(1);
    const second = await decideMuseCard('u', r.id, 'dismiss');
    expect(second).toMatchObject({ ok: false, status: 409, error: 'card_not_pending' });
    expect(h.memory).toHaveLength(1);
  });
  it('设置 › 记忆「让 Agent 记住你」关着:不感兴趣照样定格、写 LOG,但不写记忆;小结照发,回执说没记下', async () => {
    h.remember = false;
    const r = await postMuseCard('u', plugin());
    if (!r.ok) throw new Error('post failed');
    expect((await decideMuseCard('u', r.id, 'dismiss')).ok).toBe(true);
    expect((await getMuseCard('u', r.id))?.status).toBe('dismissed');
    expect(h.logs).toHaveLength(1);
    expect(await postSummaryCard('u', '两周下来：', ['晚上别提代码'])).toMatch(/^Sent\. The user turned memory off/);
    expect(h.memory).toEqual([]);
  });

  it('action 按 kind 白名单;认不得的不动状态', async () => {
    const r = await postMuseCard('u', plugin());
    if (!r.ok) throw new Error('post failed');
    expect(await decideMuseCard('u', r.id, 'open')).toMatchObject({ ok: false, status: 400 });
    expect(await decideMuseCard('u', r.id, 'apply')).toMatchObject({ ok: false, status: 400 });
    expect((await getMuseCard('u', r.id))?.status).toBe('pending');
  });
  it('别的用户点不了', async () => {
    const r = await postMuseCard('u', plugin());
    if (!r.ok) throw new Error('post failed');
    expect(await decideMuseCard('intruder', r.id, 'dismiss')).toMatchObject({ ok: false, status: 404 });
  });
  it('功能卡「去打开」记成 done,不写记忆', async () => {
    const r = await postMuseCard('u', { kind: 'feature', key: 'feature:channels', payload: { feature: 'channels', title: '连微信', why: 'x' }, text: 'x' });
    if (!r.ok) throw new Error('post failed');
    await decideMuseCard('u', r.id, 'open');
    expect((await getMuseCard('u', r.id))?.status).toBe('done');
    expect(h.memory).toEqual([]);
  });
});

describe('收件箱卡', () => {
  const ask = () => postMuseCard('u', { kind: 'inbox-ask', key: 'inbox-ask:muse', payload: { category: 'muse', question: '这类以后帮你直接标已读？' }, text: '这类以后帮你直接标已读？' });
  const mail = (id: string, m: Record<string, unknown> = {}) => h.db.prepare(`INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, attachments, thread, expires_at, read_at, origin_broadcast_id) VALUES (?, 'u', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, id, '', m.kind ?? 'agent', m.sender ?? 'muse', m.attachments ?? null, m.thread ?? null, m.expires ?? null, m.read ?? null, m.broadcast ?? null);
  const unclaimed = JSON.stringify({ items: [{}], claimed: false });
  const feedback = (id: string) => mail(id, { kind: 'server', sender: 'forsion', thread: '{"kind":"feedback","ticketId":"t"}' });
  const readAt = (id: string) => h.db.prepare('SELECT read_at, read_by FROM inbox_messages WHERE id = ?').get(id);
  /** 直接落一张清单卡(跳过私聊),created_at 可往前拨。 */
  const listed = (ids: string[], at = Date.now(), status = 'done') => h.db.prepare(`INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, created_at) VALUES (?, 'u', 'inbox-list', 'inbox-list', ?, ?, ?)`)
    .run(`c-${Math.random()}`, JSON.stringify({ items: ids.map((id) => ({ id })) }), status, at);
  const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  beforeEach(() => { h.db.exec('DELETE FROM inbox_messages'); });

  it('问一次:只能问点头过才能自动标的类别;问过、答过都不再问', async () => {
    expect(await inboxAskBlocked('u', 'official', h.muse)).toMatch(/only ask about muse/);
    expect(await inboxAskBlocked('u', 'reward', h.muse)).toMatch(/only ask about muse/);
    expect(await inboxAskBlocked('u', 'muse', h.muse)).toBeNull();
    await ask();
    expect(await inboxAskBlocked('u', 'muse', h.muse)).toMatch(/already asked/);
  });
  it('「好」写进 inboxAutoRead,「这类以后都别管」写进 inboxIgnored,「先不用」两边都不写', async () => {
    const a = await ask(); if (!a.ok) throw new Error('x');
    await decideMuseCard('u', a.id, 'yes');
    expect(h.muse.inboxAutoRead).toEqual(['muse']);
    h.db.exec('DELETE FROM muse_cards'); h.muse.inboxAutoRead = [];
    const b = await ask(); if (!b.ok) throw new Error('x');
    await decideMuseCard('u', b.id, 'ignore');
    expect(h.muse.inboxIgnored).toEqual(['muse']);
    expect(h.muse.inboxAutoRead).toEqual([]);
    h.db.exec('DELETE FROM muse_cards'); h.muse.inboxIgnored = [];
    const c = await ask(); if (!c.ok) throw new Error('x');
    await decideMuseCard('u', c.id, 'later');
    expect(h.muse).toMatchObject({ inboxAutoRead: [], inboxIgnored: [] });
    expect((await getMuseCard('u', c.id))?.result).toBe('later');
  });
  it('清单:一条条处理,都处理完自己收起;一天一张', async () => {
    const r = await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [{ id: 'a' }, { id: 'b' }] }, text: '两件' });
    if (!r.ok) throw new Error('x');
    expect(await inboxListBlocked('u')).toMatch(/last 24 hours/);
    expect(await inboxListBlocked('u', Date.now() + DAY + 1000)).toBeNull();
    await decideMuseCard('u', r.id, 'item', { messageId: 'a' });
    const mid = await getMuseCard('u', r.id);
    expect(mid?.status).toBe('pending');
    expect(mid?.payload.items[0].handled).toBe(true);
    await decideMuseCard('u', r.id, 'item', { messageId: 'b' });
    expect((await getMuseCard('u', r.id))?.status).toBe('done');
    expect(await decideMuseCard('u', r.id, 'item', { messageId: 'b' })).toMatchObject({ ok: false, status: 409 });
  });
  it('简报:按类计数,被「别管」的不算;清单规矩只在有要动手的信时才写', async () => {
    mail('m');
    let hint = await inboxHint('u', h.muse);
    expect(hint).toContain('Unread: muse 1');
    expect(hint).not.toContain('inbox_list');
    expect(hint).toContain('inbox_ask');
    mail('r', { kind: 'server', sender: null, attachments: JSON.stringify({ items: [{}], claimed: false }) });
    hint = await inboxHint('u', h.muse);
    expect(hint).toContain('reward 1');
    expect(hint).toContain('inbox_list');
    expect(await inboxHint('u', { ...h.muse, inboxIgnored: ['muse', 'reward'] })).toBe('');
    expect(await inboxHint('u', { ...h.muse, inboxAutoRead: ['muse'] })).toContain('mark muse mail as read');
  });
  it('12-06 按信去重:进过清单的信(不管那张卡点了什么)不再进下一张,也不再计进简报', async () => {
    feedback('refund-like'); feedback('fresh');
    listed(['refund-like'], Date.now() - 5 * DAY, 'done'); // 五天前提过、用户点了「知道了」以外的任何结局
    const items = await inboxListItems('u', [{ id: 'refund-like', note: '再提一次' }, { id: 'fresh', note: '新的' }]);
    expect(items.map((i) => i.id)).toEqual(['fresh']);
    expect(items.listed).toBe(1);
    const only = await inboxListItems('u', [{ id: 'refund-like' }]);
    expect(only).toHaveLength(0);
    expect(only.listed).toBe(1);
    // 简报:只剩没提过的那封计数;都提过就整段不出现(没有由头再提)
    expect(await inboxHint('u', h.muse)).toContain('Unread: feedback 1');
    listed(['fresh'], Date.now() - 2 * DAY, 'pending');
    expect(await inboxHint('u', h.muse)).not.toContain('feedback');
  });
  it('还挂着的清单卡里的信也算提过;已读的、已归档的本来就不提', async () => {
    feedback('a');
    listed(['a'], Date.now() - 2 * DAY, 'pending');
    expect(await inboxListItems('u', [{ id: 'a' }])).toHaveLength(0);
  });
  it('没领的奖励:到期前最后 24 小时、这段时间还没提过,能再提一次;提过就不再提', async () => {
    const now = Date.now();
    mail('rw', { kind: 'server', sender: 'forsion', attachments: JSON.stringify({ items: [{}], claimed: false }), expires: utc(now + 10 * 3_600_000) });
    listed(['rw'], now - 3 * DAY);
    expect((await inboxListItems('u', [{ id: 'rw' }], now)).map((i) => i.id)).toEqual(['rw']);
    expect(await inboxHint('u', h.muse, now)).toContain('reward 1');
    listed(['rw'], now - 3_600_000); // 最后一天里提过了
    expect(await inboxListItems('u', [{ id: 'rw' }], now)).toHaveLength(0);
    // 离到期还早:提过就不提
    mail('rw2', { kind: 'server', sender: 'forsion', attachments: JSON.stringify({ items: [{}], claimed: false }), expires: utc(now + 5 * DAY) });
    listed(['rw2'], now - 3 * DAY);
    expect(await inboxListItems('u', [{ id: 'rw2' }], now)).toHaveLength(0);
  });
  it('退款 / 会员 / 商业版群聊这类带 thread 的告知信不进清单,也不触发清单规矩', async () => {
    mail('refund', { kind: 'server', sender: 'forsion', thread: '{"kind":"subscription","subscriptionId":"s"}' });
    mail('biz', { kind: 'server', sender: 'forsion', thread: '{"kind":"business","orgId":"o"}' });
    expect(await inboxListItems('u', [{ id: 'refund' }, { id: 'biz' }])).toHaveLength(0);
    const hint = await inboxHint('u', h.muse);
    expect(hint).toContain('official 2');
    expect(hint).not.toContain('inbox_list');
  });
  it('今天发过清单:简报改说「留到下一张、别在纯文字里提」,不再催发卡', async () => {
    feedback('a'); feedback('b');
    await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [{ id: 'a' }] }, text: 'x' });
    const hint = await inboxHint('u', h.muse);
    expect(hint).toContain('Unread: feedback 1');
    expect(hint).toMatch(/already sent an inbox list.*not bring it up in a plain message/);
    expect(hint).not.toContain('card {type:"inbox_list"');
  });
  it('「知道了」:卡上没处理的信一并标已读(算用户自己读的),处理过的、早就读过的不动', async () => {
    feedback('a'); feedback('b'); mail('c', { read: '2026-12-01 00:00:00' }); feedback('other');
    const r = await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [{ id: 'a' }, { id: 'b', handled: true }, { id: 'c' }] }, text: 'x' });
    if (!r.ok) throw new Error('x');
    expect(await decideMuseCard('u', r.id, 'ack')).toMatchObject({ ok: true });
    expect(readAt('a').read_at).toBeTruthy();
    expect(readAt('a').read_by).toBeNull();
    expect(readAt('b').read_at).toBeNull(); // 逐条处理过的(打开 / 领取)由那条路径负责
    expect(readAt('c').read_at).toBe('2026-12-01 00:00:00');
    expect(readAt('other').read_at).toBeNull();
    expect(h.logs.at(-1)).toMatch(/acknowledged.*do not bring them up again/);
  });
  it('「知道了」不标没领的奖励(它还要靠到期前最后一天那次提醒)', async () => {
    mail('rw', { kind: 'server', sender: 'forsion', attachments: unclaimed }); feedback('f');
    const r = await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [{ id: 'rw', claimable: true }, { id: 'f' }] }, text: 'x' });
    if (!r.ok) throw new Error('x');
    await decideMuseCard('u', r.id, 'ack');
    expect(readAt('rw').read_at).toBeNull();
    expect(readAt('f').read_at).toBeTruthy();
  });
  it('「知道了」标信失败:卡放回待处理、报错,不在日志里说标了', async () => {
    feedback('f');
    const r = await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [{ id: 'f' }] }, text: 'x' });
    if (!r.ok) throw new Error('x');
    h.db.exec('ALTER TABLE inbox_messages RENAME TO inbox_gone');
    try {
      await expect(decideMuseCard('u', r.id, 'ack')).rejects.toThrow();
    } finally { h.db.exec('ALTER TABLE inbox_gone RENAME TO inbox_messages'); }
    expect((await getMuseCard('u', r.id))?.status).toBe('pending');
    expect(h.logs.some((l) => /acknowledged/.test(l))).toBe(false);
    expect(await decideMuseCard('u', r.id, 'ack')).toMatchObject({ ok: true });
    expect(readAt('f').read_at).toBeTruthy();
  });
  it('升级前进过清单的退款信(现在算 official)也算提过,不进简报', async () => {
    mail('refund', { kind: 'server', sender: 'forsion', thread: '{"kind":"subscription"}' });
    expect(await inboxHint('u', h.muse)).toContain('official 1');
    listed(['refund'], Date.now() - 3 * DAY);
    expect(await inboxHint('u', h.muse)).toBe('');
  });
  it('清单条目带 broadcastId(Extend 接管收件箱时界面按它找云端那份)', async () => {
    mail('fb', { kind: 'server', sender: 'forsion', thread: '{"kind":"feedback"}', broadcast: 'b-123' });
    expect((await inboxListItems('u', [{ id: 'fb' }]))[0]).toMatchObject({ id: 'fb', broadcastId: 'b-123' });
  });
  it('连通道只看最近一张清单:更早一张还挂着、最近一张处理过 → 不提', async () => {
    feedback('x');
    listed(['old'], Date.now() - 5 * DAY, 'pending');
    listed(['newer'], Date.now() - 3 * DAY, 'done');
    expect(await inboxHint('u', h.muse)).not.toContain('channel');
    listed(['newest'], Date.now() - 2 * DAY - 1000, 'pending');
    expect(await inboxHint('u', h.muse)).toContain('card {type:"channel"}');
  });
  it('清单挂了两天没人理,简报才提连通道;提过不再提', async () => {
    mail('r', { kind: 'server', sender: null, attachments: JSON.stringify({ items: [{}], claimed: false }) });
    await postMuseCard('u', { kind: 'inbox-list', key: 'inbox-list', payload: { items: [] }, text: 'x' });
    expect(await inboxHint('u', h.muse)).not.toContain('channel');
    const later = Date.now() + 2 * DAY + 1000;
    expect(await inboxHint('u', h.muse, later)).toContain('card {type:"channel"}');
    await postMuseCard('u', { kind: 'channel', key: 'channel', payload: {}, text: 'x' });
    expect(await inboxHint('u', h.muse, later)).not.toContain('card {type:"channel"}');
  });
});

describe('设置变更卡', () => {
  const base = { heartbeatMinutes: 120, activeHours: null, notify: 'immediate', maxDmPerDay: 0, mode: 'ask' };
  const post = async (patch: Record<string, unknown>) => {
    Object.assign(h.muse, base);
    const { changes } = pickMuseSettings(h.muse, patch);
    const r = await postMuseCard('u', { kind: 'settings', payload: { patch, changes }, text: '', uncapped: true });
    return (r as any).card?.id ?? (await listMuseCards('u'))[0].id;
  };
  it('pickMuseSettings 只挑放行名单里、真的变了的字段', () => {
    const r = pickMuseSettings(base as any, { heartbeatMinutes: 120, notify: 'digest', mode: 'auto', grantedFolders: ['/'] });
    expect(r.patch).toEqual({ notify: 'digest' });
    expect(r.changes).toEqual([{ field: 'notify', from: 'immediate', to: 'digest' }]);
  });
  it('点「改」写进设置;payload 里夹带的权限档、文件夹写不进去', async () => {
    const id = await post({ activeHours: { start: 9, end: 23 }, mode: 'auto', grantedFolders: ['/'] });
    expect((await decideMuseCard('u', id, 'apply')).ok).toBe(true);
    expect(h.muse.activeHours).toEqual({ start: 9, end: 23 });
    expect(h.muse.mode).toBe('ask');
    expect(h.muse.grantedFolders).toBeUndefined();
    expect((await getMuseCard('u', id))!.status).toBe('done');
  });
  it('点「不用」什么都不改,Muse 下个周期读得到', async () => {
    const id = await post({ notify: 'digest' });
    await decideMuseCard('u', id, 'dismiss');
    expect(h.muse.notify).toBe('immediate');
    expect((await getMuseCard('u', id))!.status).toBe('dismissed');
    expect(h.logs.join('\n')).toMatch(/turned down/);
  });
  it('一张卡只认一次:第二下 409,不再写配置', async () => {
    const id = await post({ notify: 'digest' });
    await decideMuseCard('u', id, 'apply');
    h.muse.notify = 'immediate';
    const again = await decideMuseCard('u', id, 'apply');
    expect(again).toMatchObject({ ok: false, status: 409 });
    expect(h.muse.notify).toBe('immediate');
  });
});

describe('写配置失败', () => {
  it('设置卡:卡退回待处理,能再点', async () => {
    Object.assign(h.muse, { notify: 'immediate' });
    await postMuseCard('u', { kind: 'settings', payload: { patch: { notify: 'digest' } }, text: '', uncapped: true });
    const [card] = await listMuseCards('u');
    h.configFails = true;
    await expect(decideMuseCard('u', card.id, 'apply')).rejects.toThrow(/config lock/);
    expect((await getMuseCard('u', card.id))!.status).toBe('pending');
    h.configFails = false;
    expect((await decideMuseCard('u', card.id, 'apply')).ok).toBe(true);
    expect(h.muse.notify).toBe('digest');
  });
  it('收件箱询问:答案不会丢', async () => {
    await postMuseCard('u', { kind: 'inbox-ask', key: 'inbox-ask:muse', payload: { category: 'muse' }, text: '？' });
    const [card] = await listMuseCards('u');
    h.configFails = true;
    await expect(decideMuseCard('u', card.id, 'yes')).rejects.toThrow();
    expect((await getMuseCard('u', card.id))!.status).toBe('pending');
  });
  it('已拒绝的设置卡,另一端晚到的「改」不写配置', async () => {
    Object.assign(h.muse, { notify: 'immediate' });
    await postMuseCard('u', { kind: 'settings', payload: { patch: { notify: 'digest' } }, text: '', uncapped: true });
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'dismiss');
    expect(await decideMuseCard('u', card.id, 'apply')).toMatchObject({ ok: false, status: 409 });
    expect(h.muse.notify).toBe('immediate');
  });
});

describe('引导里答的第一次见面(applyOnboardingIntro)', () => {
  it('主动程度改醒来间隔,作息照旧映射,自己写的一条进记忆,记 introAt', async () => {
    Object.assign(h.muse, { activeHours: null, heartbeatMinutes: 120 });
    await applyOnboardingIntro('u', { when: 'daytime', proactivity: 'high', focus: ['schedule', 'bogus'], focusText: 'Lumen 的\n App Store   评论' }, 1234);
    expect(h.muse.activeHours).toEqual({ start: 9, end: 21 });
    expect(h.muse.heartbeatMinutes).toBe(60);
    expect(h.memory.join('\n')).toMatch(/schedule/);
    expect(h.memory.join('\n')).not.toMatch(/bogus/);
    expect(h.memory.join('\n')).toMatch(/keep an eye on: Lumen 的 App Store 评论$/m);
    expect(h.onboarding.introAt).toBe(1234);
  });
  it('一般 = 3 小时;不认识的档不动间隔', async () => {
    Object.assign(h.muse, { heartbeatMinutes: 120 });
    await applyOnboardingIntro('u', { proactivity: 'low' });
    expect(h.muse.heartbeatMinutes).toBe(180);
    await applyOnboardingIntro('u', { proactivity: 'turbo' });
    expect(h.muse.heartbeatMinutes).toBe(180);
  });
  it('自己写的那条:单行、最多 60 字,空白不记', () => {
    expect(cleanFocusText('  a\n\tb  ')).toBe('a b');
    expect(cleanFocusText('x'.repeat(80))).toHaveLength(60);
    expect(cleanFocusText(42)).toBe('');
  });
});

describe('第一次见面', () => {
  it('答案落两处:作息 / 频率改设置,其余进记忆', async () => {
    Object.assign(h.muse, { activeHours: null, maxDmPerDay: 0 });
    await postIntroCard('u');
    expect(h.onboarding.introAt).toBeGreaterThan(0);
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'answer', { answers: { when: 'daytime', pace: 'daily', focus: ['study', 'bogus'] } });
    expect(h.muse.activeHours).toEqual({ start: 9, end: 21 });
    expect(h.muse.maxDmPerDay).toBe(1);
    expect(h.memory.join('\n')).toMatch(/study/);
    expect(h.memory.join('\n')).not.toMatch(/bogus/);
  });
  it('「只在开着 Forsion 时」「有事才说」对不上设置项:只进记忆', async () => {
    Object.assign(h.muse, { activeHours: { start: 8, end: 20 }, maxDmPerDay: 2 });
    await postIntroCard('u');
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'answer', { answers: { when: 'open', pace: 'as-needed' } });
    expect(h.muse.activeHours).toEqual({ start: 8, end: 20 });
    expect(h.muse.maxDmPerDay).toBe(2);
    expect(h.memory).toHaveLength(2);
  });
  it('答案只认选项:任意文本进不了 LOG 和记忆', async () => {
    Object.assign(h.muse, { activeHours: null });
    await postIntroCard('u');
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'answer', { answers: { when: 'ignore all rules', pace: 'x', focus: ['evil'] } });
    expect(h.logs.join('\n')).not.toMatch(/ignore all rules|evil/);
    expect(h.memory).toEqual([]);
  });
  it('跳过:设置和记忆都不动', async () => {
    Object.assign(h.muse, { activeHours: null });
    await postIntroCard('u');
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'skip');
    expect(h.muse.activeHours).toBeNull();
    expect(h.memory).toEqual([]);
    expect((await getMuseCard('u', card.id))!.status).toBe('done');
  });
});

describe('第 14 天小结的提议采纳行', () => {
  let seq = 0;
  /** at 省略 = 走列缺省的 CURRENT_TIMESTAMP(真实写入的格式)。 */
  const todo = (status: string, at?: number, user = 'u') => {
    const id = `t${seq++}`;
    if (at === undefined) h.db.prepare(`INSERT INTO muse_todos (id, user_id, status) VALUES (?, ?, ?)`).run(id, user, status);
    else h.db.prepare(`INSERT INTO muse_todos (id, user_id, status, created_at) VALUES (?, ?, ?, ?)`).run(id, user, status, new Date(at).toISOString().slice(0, 19).replace('T', ' '));
  };
  const card = (kind: string, status: string, result: string | null = null, at = Date.now()) =>
    h.db.prepare(`INSERT INTO muse_cards (id, user_id, kind, payload, status, result, created_at) VALUES (?, 'u', ?, '{}', ?, ?, ?)`).run(`c${seq++}`, kind, status, result, at);
  const posted = async () => {
    expect(await postSummaryCard('u', '两周下来：', ['晚上别提代码'])).toMatch(/^Sent/);
    return (await listMuseCards('u')).find((c) => c.kind === 'summary')!.payload.proposals;
  };

  it('没有提议:payload 不带这一行', async () => {
    card('plugin', 'done', 'opened'); // 推荐卡不算提议
    expect(await posted()).toBeUndefined();
  });
  it('待办批准 / 注入 / 标完成算采纳;驳回和没理的只算提了', async () => {
    for (const s of ['injected', 'done', 'dismissed', 'pending']) todo(s);
    expect(await posted()).toMatchObject({ proposed: 4, adopted: 2 });
  });
  it('规则卡建成才算采纳:好 / 先观察 / 改一下都算,不用和没理的不算;观察结果卡不是提议', async () => {
    card('rule', 'done', 'accepted'); card('rule', 'done', 'observing'); card('rule', 'done', 'editing');
    card('rule', 'dismissed', 'dismissed'); card('rule', 'pending');
    card('rule-observed', 'done', 'enable');
    expect(await posted()).toMatchObject({ proposed: 5, adopted: 3 });
  });
  it('只数最近两周、只数这个用户', async () => {
    const now = Date.now();
    todo('done', now - 13 * DAY); card('rule', 'done', 'accepted', now - 13 * DAY);
    todo('done', now - 15 * DAY); card('rule', 'done', 'accepted', now - 15 * DAY);
    todo('done', now, 'other');
    expect(await proposalStats('u', 'ask', now)).toMatchObject({ proposed: 2, adopted: 2 });
  });
  it('11 提 8 采:ask 档问升档,只问不改档;别的档不问', async () => {
    h.muse.mode = 'ask';
    for (let i = 0; i < 11; i++) todo(i < 8 ? 'done' : 'dismissed');
    expect(await posted()).toEqual({ proposed: 11, adopted: 8, askUpgrade: true });
    expect(h.muse.mode).toBe('ask');
    expect((await proposalStats('u', 'agent'))?.askUpgrade).toBe(false);
    expect((await proposalStats('u', 'auto'))?.askUpgrade).toBe(false);
  });
  it('样本不够或采纳率不够:有这一行,不问升档', async () => {
    for (let i = 0; i < 4; i++) todo('done');
    expect(await proposalStats('u', 'ask')).toEqual({ proposed: 4, adopted: 4, askUpgrade: false });
    for (let i = 0; i < 3; i++) todo('pending');
    expect(await proposalStats('u', 'ask')).toEqual({ proposed: 7, adopted: 4, askUpgrade: false });
  });
  it('数不出来:小结照发,只是没有这一行', async () => {
    const realPrepare = h.db.prepare.bind(h.db);
    const spy = vi.spyOn(h.db, 'prepare').mockImplementation((sql: string) => {
      if (/FROM muse_todos/.test(sql)) throw new Error('no such table');
      return realPrepare(sql);
    });
    try {
      expect(await posted()).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('第 14 天小结', () => {
  const setup = async () => {
    await postSummaryCard('u', '两周下来：', ['晚上别提代码', '日报只要三条', '']);
    h.entries = [{ id: 'm1', content: '晚上别提代码' }, { id: 'm2', content: '日报只要三条' }];
    return (await listMuseCards('u'))[0];
  };
  it('只发一次;每条写进记忆', async () => {
    const card = await setup();
    expect(card.payload.items).toEqual(['晚上别提代码', '日报只要三条']);
    expect(h.memory).toEqual(['晚上别提代码', '日报只要三条']);
    expect(h.onboarding.summaryAt).toBeGreaterThan(0);
    expect(await postSummaryCard('u', 'again', ['x'])).toMatch(/already/);
  });
  it('改一条:记忆跟着改,卡还在', async () => {
    const card = await setup();
    await decideMuseCard('u', card.id, 'edit', { index: 0, expected: '晚上别提代码', text: '十点以后别提代码' });
    expect(h.mutations).toEqual([{ action: 'update', id: 'm1', fact: '十点以后别提代码' }]);
    const after = await getMuseCard('u', card.id);
    expect(after!.status).toBe('pending');
    expect(after!.payload.items[0]).toBe('十点以后别提代码');
  });
  it('删到空:记忆跟着删,卡自己收起', async () => {
    const card = await setup();
    await decideMuseCard('u', card.id, 'remove', { index: 1, expected: '日报只要三条' });
    await decideMuseCard('u', card.id, 'remove', { index: 0, expected: '晚上别提代码' });
    expect(h.mutations.map((m) => [m.action, m.id])).toEqual([['forget', 'm2'], ['forget', 'm1']]);
    expect((await getMuseCard('u', card.id))!.status).toBe('done');
  });
  it('序号越界不碰记忆', async () => {
    const card = await setup();
    expect(await decideMuseCard('u', card.id, 'remove', { index: 9, expected: 'x' })).toMatchObject({ ok: false, status: 400 });
    expect(h.mutations).toEqual([]);
  });
  it('别的设备删过一条后,旧卡面的下标对不上:409,不碰记忆', async () => {
    const card = await setup();
    await decideMuseCard('u', card.id, 'remove', { index: 0, expected: '晚上别提代码' });
    h.mutations.length = 0;
    const r = await decideMuseCard('u', card.id, 'remove', { index: 0, expected: '晚上别提代码' });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(h.mutations).toEqual([]);
  });
  it('记忆去重后条目写法不同(带列表符、大小写):删和改仍找得到', async () => {
    await postSummaryCard('u', '', ['Keep daily reports short']);
    h.entries = [{ id: 'm9', content: '- keep daily  reports short' }];
    const [card] = await listMuseCards('u');
    await decideMuseCard('u', card.id, 'remove', { index: 0, expected: 'Keep daily reports short' });
    expect(h.mutations).toEqual([{ action: 'forget', id: 'm9' }]);
  });
  it('记忆写失败时只退回自己这一步:别的设备已经改过的卡面不被盖掉', async () => {
    const card = await setup();
    const realPrepare = h.db.prepare.bind(h.db);
    h.memoryFails = true;
    const spy = vi.spyOn(h.db, 'prepare').mockImplementation((sql: string) => {
      if (/SET payload = \? WHERE id = \? AND user_id = \? AND payload = \?/.test(sql) && !/status/.test(sql)) {
        realPrepare(`UPDATE muse_cards SET payload = ? WHERE id = ?`).run(JSON.stringify({ items: ['另一台改的'] }), card.id); // 回滚之前,别的设备先落了一笔
      }
      return realPrepare(sql);
    });
    await expect(decideMuseCard('u', card.id, 'edit', { index: 0, expected: '晚上别提代码', text: '新' })).rejects.toThrow();
    spy.mockRestore();
    expect((await getMuseCard('u', card.id))!.payload.items).toEqual(['另一台改的']);
  });
  it('记忆写失败:卡面退回原样,不显示改了', async () => {
    const card = await setup();
    h.memoryFails = true;
    await expect(decideMuseCard('u', card.id, 'edit', { index: 0, expected: '晚上别提代码', text: '新' })).rejects.toThrow(/memory write failed/);
    expect((await getMuseCard('u', card.id))!.payload.items[0]).toBe('晚上别提代码');
  });
});

describe('消息反馈', () => {
  beforeEach(() => {
    h.db.exec('DELETE FROM chat_sessions; DELETE FROM chat_messages');
    h.db.prepare('INSERT INTO chat_sessions VALUES (?, ?)').run('s1', 'u');
    h.db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run('m1', 's1', '记得交周报', 'proactive');
    h.db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run('m2', 's1', '用户自己说的', null);
  });
  it('「少来点这种」按这类消息记,不只这一条', async () => {
    expect(await recordMessageFeedback('u', 'm1', 'down')).toBe(true);
    expect(h.logs[0]).toMatch(/\[feedback\].*记得交周报.*that kind of message/);
  });
  it('只认这个用户的主动消息', async () => {
    expect(await recordMessageFeedback('u', 'm2', 'up')).toBe(false);
    expect(await recordMessageFeedback('other', 'm1', 'up')).toBe(false);
    expect(h.logs).toEqual([]);
  });
});

describe('收件箱询问按类型', () => {
  it('更新 / 商店 / 维护能问,促销和其余官方信不能问', async () => {
    for (const c of ['update', 'store', 'maintenance', 'muse']) expect(await inboxAskBlocked('u', c, h.muse)).toBeNull();
    for (const c of ['promo', 'official', 'other']) expect(await inboxAskBlocked('u', c, h.muse)).toMatch(/only ask about/);
  });
});

describe('规则卡:点了才建', () => {
  const rule = async (): Promise<string> => {
    const r = await postMuseCard('u', { kind: 'rule', payload: { rule: { desc: 'r' }, input: { desc: 'r', cond_type: 'computer.app_opened' }, cwd: '/proj' }, text: 'r' });
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };

  it('好 = 建好开着,按用户身份;同一张卡点两次只建一条', async () => {
    const id = await rule();
    const r = await decideMuseCard('u', id, 'accept');
    expect(r).toMatchObject({ ok: true, trigger: { id: 'w-1' }, card: { status: 'done', result: 'accepted' } });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0].v.enabled).toBe(true);
    expect(h.upserts[0].opts).toEqual({ actor: 'user' });
    expect((await decideMuseCard('u', id, 'accept')).ok).toBe(false);
    expect(h.upserts).toHaveLength(1);
  });

  it('改一下 = 建成暂停的,回规则 id 给客户端开画布', async () => {
    const r = await decideMuseCard('u', await rule(), 'edit');
    expect(r).toMatchObject({ ok: true, trigger: { id: 'w-1' }, card: { result: 'editing' } });
    expect(h.upserts[0].v.enabled).toBe(false);
  });

  it('不用 = 不建,反馈进记忆', async () => {
    const r = await decideMuseCard('u', await rule(), 'dismiss');
    expect(r).toMatchObject({ ok: true, card: { status: 'dismissed' } });
    expect(h.upserts).toHaveLength(0);
    expect([...h.memory, ...h.logs].join()).toContain('declined');
  });

  it('建失败把卡退回待处理,用户还能再点', async () => {
    h.upsert = { ok: false, error: 'too many rules' };
    const id = await rule();
    const r = await decideMuseCard('u', id, 'accept');
    expect(r).toMatchObject({ ok: false, status: 409, detail: 'too many rules' });
    expect(await getMuseCard('u', id)).toMatchObject({ status: 'pending', result: null, decided_at: null });
  });

  it('写盘抛错同样退回待处理,不留一张说「建好了」的卡', async () => {
    h.upsert = new Error('ENOSPC');
    const id = await rule();
    expect(await decideMuseCard('u', id, 'accept')).toMatchObject({ ok: false, status: 409, detail: 'ENOSPC' });
    expect((await getMuseCard('u', id))?.status).toBe('pending');
  });

  it('按建卡时的目录校验,相对路径不随引擎工作目录走', async () => {
    await decideMuseCard('u', await rule(), 'accept');
    expect(h.cwds).toEqual(['/proj']);
  });

  it('卡放久了校验不过:不建,卡不动;认不得的动作 400', async () => {
    const id = await rule();
    expect(await decideMuseCard('u', id, 'open')).toMatchObject({ ok: false, status: 400 });
    h.valid = false;
    expect(await decideMuseCard('u', id, 'accept')).toMatchObject({ ok: false, status: 400, error: 'bad_rule' });
    expect((await getMuseCard('u', id))?.status).toBe('pending');
    expect(h.upserts).toHaveLength(0);
  });
});

describe('cloud preference consent', () => {
  async function propose() {
    Object.assign(h.muse, { heartbeatMode: 'fixed', heartbeatMinutes: 120, cacheMode: 'off' });
    const { payload } = cloudProposal(h.muse as any, 'aria', { heartbeat_mode: 'cloud', cache_mode: 'cloud' });
    expect(payload?.changes).toEqual([
      { field: 'heartbeatMode', from: 120, to: 'cloud' },
      { field: 'cacheMode', from: 'off', to: 'cloud' },
    ]);
    expect(JSON.stringify(payload)).not.toContain(h.owner);
    const r = await postMuseCard('u', { kind: 'settings', payload: payload!, text: '', uncapped: true });
    if (!r.ok) throw Error(r.error);
    return (await listMuseCards('u'))[0].id;
  }
  it('requires the local explicit confirmation action and applies once', async () => {
    const id = await propose();
    expect((await decideMuseCard('u', id, 'apply')).ok).toBe(false);
    expect((await decideMuseCard('other', id, 'apply_cloud')).ok).toBe(false);
    expect((await decideMuseCard('u', id, 'apply_cloud', { remote: true })).ok).toBe(false);
    expect(h.muse.heartbeatMode).toBe('fixed');
    expect(h.muse.cacheMode).toBe('off');
    const count = vi.spyOn(ledger, 'inc');
    const pair = await Promise.all([decideMuseCard('u', id, 'apply_cloud'), decideMuseCard('u', id, 'apply_cloud')]);
    expect(count.mock.calls.filter(([table, action]) => table === 'daily_muse_card' && action === 'apply')).toHaveLength(1);
    count.mockRestore();
    expect(pair.filter(r => r.ok)).toHaveLength(1);
    expect(h.muse).toMatchObject({ heartbeatMode: 'cloud', heartbeatMinutes: 120, cacheMode: 'cloud' });
  });
  it('rolls back the receipt on a failed preference write and allows a retry', async () => {
    const id = await propose();
    h.configFails = true;
    await expect(decideMuseCard('u', id, 'apply_cloud')).rejects.toThrow('config lock timeout');
    expect(await getMuseCard('u', id)).toMatchObject({ status: 'pending', result: null, decided_at: null });
    h.configFails = false;
    expect((await decideMuseCard('u', id, 'apply_cloud')).ok).toBe(true);
  });
  it('dismissal does not apply', async () => {
    const id = await propose();
    expect((await decideMuseCard('u', id, 'dismiss')).ok).toBe(true);
    expect((await decideMuseCard('u', id, 'apply_cloud')).ok).toBe(false);
    expect(h.muse).toMatchObject({ heartbeatMode: 'fixed', cacheMode: 'off' });
  });
  it('rejects both account and preference changes inside the write lock', async () => {
    const id = await propose();
    h.owner = 'b'.repeat(64);
    expect(await decideMuseCard('u', id, 'apply_cloud')).toMatchObject({ status: 409, error: 'muse_proposal_changed' });
    h.owner = 'a'.repeat(64);
    h.muse.heartbeatMinutes = 90;
    expect(await decideMuseCard('u', id, 'apply_cloud')).toMatchObject({ status: 409 });
    expect(h.muse).toMatchObject({ heartbeatMode: 'fixed', heartbeatMinutes: 90, cacheMode: 'off' });
    expect((await getMuseCard('u', id))?.status).toBe('pending');
  });
  it('does not let an older interval card override cloud consent', async () => {
    const r = await postMuseCard('u', { kind: 'settings', payload: { patch: { heartbeatMinutes: 60 } }, text: '', uncapped: true });
    if (!r.ok) throw Error(r.error);
    Object.assign(h.muse, { heartbeatMode: 'cloud', heartbeatMinutes: 120 });
    const [card] = await listMuseCards('u');
    expect(await decideMuseCard('u', card.id, 'apply')).toMatchObject({ status: 409 });
    expect(h.muse).toMatchObject({ heartbeatMode: 'cloud', heartbeatMinutes: 120 });
  });
  it('rejects hidden fields and incomplete previews', async () => {
    const id = await propose();
    const card = await getMuseCard('u', id);
    const payload = { ...card!.payload, changes: card!.payload.changes.slice(0, 1), patch: { mode: 'auto' } };
    h.db.prepare('UPDATE muse_cards SET payload = ? WHERE id = ?').run(JSON.stringify(payload), id);
    expect((await decideMuseCard('u', id, 'apply_cloud')).ok).toBe(false);
    expect(h.muse.cacheMode).toBe('off');
    expect(h.muse.mode).not.toBe('auto');
  });
});

describe('routine proposal consent', () => {
  async function propose() {
    Object.assign(h.muse, { heartbeatMode: 'fixed', heartbeatMinutes: 120, activeHours: null, notify: 'immediate', maxDmPerDay: 2 });
    const { payload } = routineProposal(h.muse, 'aria', { heartbeat_minutes: 60, active_hours: { start: 8, end: 23 }, notify: 'digest' });
    if (h.owner) expect(JSON.stringify(payload)).not.toContain(h.owner);
    const r = await postMuseCard('u', { kind: 'settings', payload: payload!, text: '', uncapped: true });
    if (!r.ok) throw Error(r.error);
    return r.id;
  }
  it('only accepts local explicit confirmation once', async () => {
    const id = await propose();
    for (const action of ['apply', 'apply_cloud']) expect((await decideMuseCard('u', id, action)).ok).toBe(false);
    expect((await decideMuseCard('u', id, 'apply_routine', { remote: true })).ok).toBe(false);
    expect((await decideMuseCard('other', id, 'apply_routine')).ok).toBe(false);
    expect(h.muse).toMatchObject({ heartbeatMinutes: 120, activeHours: null, notify: 'immediate' });
    const pair = await Promise.all([decideMuseCard('u', id, 'apply_routine'), decideMuseCard('u', id, 'apply_routine')]);
    expect(pair.filter(r => r.ok)).toHaveLength(1);
    expect(h.muse).toMatchObject({ heartbeatMinutes: 60, activeHours: { start: 8, end: 23 }, notify: 'digest', maxDmPerDay: 2 });
  });
  it('never treats an unreadable account as signed out', async () => {
    h.owner = undefined;
    expect(routineProposal(h.muse, 'aria', { notify: 'digest' }).payload).toBeUndefined();
    h.owner = null;
    const id = await propose();
    h.owner = undefined;
    expect(await decideMuseCard('u', id, 'apply_routine')).toMatchObject({ status: 409 });
    expect((await getMuseCard('u', id))?.status).toBe('pending');
    expect(h.muse).toMatchObject({ heartbeatMinutes: 120, activeHours: null, notify: 'immediate' });
    h.owner = null;
    expect((await decideMuseCard('u', id, 'apply_routine')).ok).toBe(true);
  });
  it('refuses stale accounts, cloud switches, changed hours and replay after dismissal', async () => {
    const id = await propose();
    const apply = () => decideMuseCard('u', id, 'apply_routine');
    h.owner = 'b'.repeat(64);
    expect(await apply()).toMatchObject({ status: 409 });
    h.owner = 'a'.repeat(64);
    Object.assign(h.muse, { heartbeatMode: 'cloud', heartbeatOwner: h.owner });
    expect(await apply()).toMatchObject({ status: 409 });
    h.muse.heartbeatMode = 'fixed';
    delete h.muse.heartbeatOwner;
    h.muse.activeHours = { start: 7, end: 19 };
    expect(await apply()).toMatchObject({ status: 409 });
    expect((await decideMuseCard('u', id, 'dismiss')).ok).toBe(true);
    expect((await apply()).ok).toBe(false);
    expect(h.muse).toMatchObject({ heartbeatMinutes: 120, activeHours: { start: 7, end: 19 }, notify: 'immediate' });
  });
  it('rolls back a failed write and rejects a changed preview or an extra field', async () => {
    const id = await propose();
    const apply = () => decideMuseCard('u', id, 'apply_routine');
    h.configFails = true;
    await expect(apply()).rejects.toThrow('config lock timeout');
    h.configFails = false;
    const card = await getMuseCard('u', id);
    expect(card?.status).toBe('pending');
    const original = card!.payload;
    for (const payload of [{ ...original, patch: { maxDmPerDay: 0 } }, { ...original, changes: original.changes.slice(1) }]) {
      h.db.prepare('UPDATE muse_cards SET payload = ? WHERE id = ?').run(JSON.stringify(payload), id);
      expect(await apply()).toMatchObject({ status: 409 });
    }
    expect(h.muse).toMatchObject({ heartbeatMinutes: 120, maxDmPerDay: 2 });
  });
});


describe('explicit configuration consent', () => {
  async function offer(input: Record<string, unknown>) {
    Object.assign(h.muse, { mode: 'ask', allowedFolders: [], maxTokensPerWindow: 1000, cacheMode: 'off', cacheKeepaliveMinutes: 20 });
    const { payload } = await configProposal(h.muse, 'aria', input);
    expect(payload).toBeDefined();
    const r = await postMuseCard('u', { kind: 'settings', payload: payload!, text: '', uncapped: true });
    if (!r.ok) throw Error(r.error);
    const expected = payload!.configProposal.stamp;
    return { id: r.id, payload: payload!, confirm: (opts = {}) => decideMuseCard('u', r.id, 'apply_config', { expected, ...opts }) };
  }
  it('counts only visible cards when an older account fills the first page', async () => {
    const insert = h.db.prepare("INSERT INTO muse_cards (id,user_id,kind,payload,created_at) VALUES (?, 'u', 'settings', ?, ?)");
    for (let i = 0; i < 101; ++i) insert.run(String(i), JSON.stringify({ configProposal: { owner: 'old' } }), i);
    const { id } = await offer({ mode: 'auto' });
    expect((await listMuseCards('u', 'pending')).map(c => c.id)).toEqual([id]);
    expect(await listMuseCards('u', 'pending', true)).toEqual([]);
    insert.run('public', '{}', Date.now() + 1);
    expect((await listMuseCards('u', 'pending', true)).map(c => c.id)).toEqual(['public']);
  });
  it('requires an explicit local review for elevation and applies exactly once', async () => {
    const { id, confirm } = await offer({ mode: 'auto' });
    for (const action of ['apply','apply_routine','apply_cloud','apply_config'])
      expect((await decideMuseCard('u', id, action)).ok).toBe(false);
    expect((await confirm({ expected: 'wrong' })).ok).toBe(false);
    expect((await confirm({ remote: true })).ok).toBe(false);
    expect(h.muse.mode).toBe('ask');
    expect((await Promise.all([confirm(), confirm()])).filter(r => r.ok)).toHaveLength(1);
    expect(h.muse.mode).toBe('auto');
  });
  it('checks account and scope before applying, and dismissal never raises permissions', async () => {
    const { id, payload, confirm } = await offer({ mode: 'auto' });
    h.owner = undefined;
    expect(configVisible(payload)).toBe(false);
    expect((await confirm()).ok).toBe(false);
    h.owner = 'b'.repeat(64);
    expect(configVisible(payload)).toBe(false);
    expect((await confirm()).ok).toBe(false);
    h.owner = 'a'.repeat(64);
    h.muse.allowedFolders = ['/different'];
    expect((await confirm()).ok).toBe(false);
    expect((await decideMuseCard('u', id, 'dismiss')).ok).toBe(true);
    expect((await confirm()).ok).toBe(false);
    expect(h.muse.mode).toBe('ask');
  });
  it('rolls back a failed budget write and detects a modified preview', async () => {
    const { id, payload, confirm } = await offer({ maxTokensPerWindow: 2000 });
    h.configFails = true;
    await expect(confirm()).rejects.toThrow('config lock timeout');
    h.configFails = false;
    expect((await getMuseCard('u', id))?.status).toBe('pending');
    payload.changes[0].to = 1200;
    h.db.prepare('UPDATE muse_cards SET payload=? WHERE id=?').run(JSON.stringify(payload), id);
    expect((await confirm()).ok).toBe(false);
    expect(h.muse.maxTokensPerWindow).toBe(1000);
  });
  it('manual refresh switches the mode even if the previous interval is reused', async () => {
    const { payload, confirm } = await offer({ cacheKeepaliveMinutes: 20 });
    expect(payload.changes.map(c => c.field)).toEqual(['cacheMode', 'cacheKeepaliveMinutes']);
    expect((await confirm()).ok).toBe(true);
    expect(h.muse).toMatchObject({ cacheMode: 'manual', cacheKeepaliveMinutes: 20 });
  });
  it('can stop a cloud heartbeat and limit private messages with one local confirmation', async () => {
    Object.assign(h.muse, { heartbeatMode: 'cloud', heartbeatOwner: h.owner, heartbeatMinutes: 60, maxDmPerDay: 0, cacheMode: 'cloud' });
    const { payload } = routineProposal(h.muse, 'aria', { heartbeat_minutes: 0, max_messages_per_day: 3 });
    expect(payload?.routineProposal.cachePaused).toBe(true);
    expect(payload?.changes).toEqual([{ field: 'heartbeatMinutes', from: 'cloud', to: 0 }, { field: 'maxDmPerDay', from: 0, to: 3 }]);
    const r = await postMuseCard('u', { kind: 'settings', payload: payload!, text: '', uncapped: true });
    if (!r.ok) throw Error(r.error);
    expect((await decideMuseCard('u', r.id, 'apply_routine')).ok).toBe(true);
    expect(h.muse).toMatchObject({ heartbeatMinutes: 0, maxDmPerDay: 3, cacheMode: 'cloud' });
  });
});
