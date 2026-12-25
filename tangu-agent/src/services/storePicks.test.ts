/** The weekly shortlist: what leaves the device, what comes back into the list, and what survives a failure.
 *  Real SQLite, and a real HTTP server standing in for the model, so the whole outgoing body is checked. */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as any, brain: null as any, list: vi.fn(), installed: new Set<string>() as Set<string> | null, on: true, activity: '' }));
vi.mock('../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  return { getDbType: () => 'sqlite', query: async (sql: string, params: any[] = []) => { const st = h.db.prepare(sql); return st.reader ? st.all(...params) : (st.run(...params), []); } };
});
vi.mock('../seams/runtime.js', () => ({ isConfigured: () => true, deps: () => ({ profile: { capabilities: { hostExec: true }, defaultModelId: 'fake/m' }, brain: h.brain, billing: { calculateCost: async () => 0, consumeTokenPoints: async () => {}, logApiUsage: async () => {} } }) }));
vi.mock('../plugins/installedStoreEntries.js', () => ({ installedStoreSlugs: () => h.installed }));
vi.mock('./storeSettings.js', () => ({ storeSuggestionsOn: () => h.on }));
vi.mock('../core/config.js', async (orig) => ({ ...(await orig<object>()), getRawSection: () => undefined }));
vi.mock('../core/tanguHome.js', async (orig) => ({ ...(await orig<object>()), forsionSharedDir: () => h.activity }));

import { createMultiBrain } from '../adapters/standalone/multiBrain.js';
import { createProviderRegistry } from '../llm/providerRegistry.js';
import { resetStoreMatchForTests } from './storeMatch.js';
import { dismissedPlugins, dismissPlugin, offeredBefore, restorePlugin } from './storeOffers.js';
import { currentPicks, musePicks, pagePicks, needMet, noteNeed, refreshPicks } from './storePicks.js';

const NOW = Date.now(), DAY = 86_400_000;
const item = (id: string, zh: string, more = {}) => ({ id, name: `Name ${id}`, type: 'amadeus-plugin', installSlug: `market-${id}`, summary: '', tags: [], author: 'Sample Studio', storefront: { zh, en: '' }, ...more });
const CATALOG = [item('minutes', '录音整理成纪要'), item('cards', '把笔记做成闪卡'), item('phone', '只有手机能用', { platforms: ['android'] }), item('raw', '没审核', { reviewed: false }), item('bills', '看收支')];
let server: Server; let bodies: any[] = []; let answer: () => string = () => ''; let status = 200;
const reply = (picks: unknown) => { answer = () => JSON.stringify({ picks }); };
const sent = () => { const c = bodies.at(-1).messages[1].content; return JSON.parse(typeof c === 'string' ? c : c.map((x: any) => x.text).join('')); };
const pick = (id: string, from = ['c1'], reason = '你常整理会议') => ({ id, from, reason });

beforeAll(async () => {
  h.activity = mkdtempSync(path.join(tmpdir(), 'store-picks-'));
  mkdirSync(path.join(h.activity, 'activity'));
  server = createServer((q, r) => { let s = ''; q.on('data', (d) => { s += d; }); q.on('end', () => {
    bodies.push(JSON.parse(s));
    if (status !== 200) { r.writeHead(status); r.end('{}'); return; }
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    r.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: answer() }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  h.brain = { ...createMultiBrain({ llm: {}, assets: {} } as any, createProviderRegistry([{ providerId: 'fake', baseUrl: base, apiKey: 'k' }] as any)), marketplace: { list: h.list } };
  h.db.exec(`CREATE TABLE chat_sessions (id TEXT, user_id TEXT, title TEXT, kind TEXT, agent_config TEXT, updated_at TIMESTAMP, title_manual BOOLEAN NOT NULL DEFAULT FALSE);
    CREATE TABLE special_agent_log (id TEXT, user_id TEXT, agent TEXT, action TEXT, detail TEXT, session_ref TEXT);
    CREATE TABLE agent_runs (id TEXT, session_id TEXT, input TEXT);
    CREATE TABLE store_offers (user_id TEXT, item_id TEXT, session_id TEXT, status TEXT, created_at BIGINT, decided_at BIGINT, PRIMARY KEY (user_id, item_id));
    CREATE TABLE muse_cards (id TEXT, user_id TEXT, kind TEXT, target_key TEXT, status TEXT, decided_at BIGINT);
    CREATE TABLE store_picks (user_id TEXT PRIMARY KEY, picks TEXT, made_at BIGINT NOT NULL DEFAULT 0, tried_at BIGINT NOT NULL DEFAULT 0);
    CREATE TABLE store_needs (user_id TEXT, need TEXT, session_id TEXT, created_at BIGINT, PRIMARY KEY (user_id, need));`);
});
afterAll(() => { server.close(); rmSync(h.activity, { recursive: true, force: true }); });

const session = (title: string, more: { kind?: string; config?: string; daysAgo?: number; manual?: boolean } = {}) =>
  h.db.prepare(`INSERT INTO chat_sessions VALUES (?, 'u', ?, ?, ?, ?, ?)`).run(title, title, more.kind ?? 'user', more.config ?? null, new Date(NOW - (more.daysAgo ?? 1) * DAY).toISOString(), Number(more.manual ?? true));
const made = () => { const r = h.db.prepare(`SELECT picks, made_at FROM store_picks`).get(); return r ? { ids: r.picks ? JSON.parse(r.picks).map((p: any) => p.id) : null, madeAt: r.made_at } : null; };

beforeEach(() => {
  h.db.exec('DELETE FROM chat_sessions; DELETE FROM special_agent_log; DELETE FROM agent_runs; DELETE FROM store_offers; DELETE FROM muse_cards; DELETE FROM store_picks; DELETE FROM store_needs');
  resetStoreMatchForTests(); h.list.mockReset().mockResolvedValue(CATALOG);
  h.installed = new Set(['market-bills', 'my-private-tool']); h.on = true; bodies = []; status = 200;
  const d = new Date(NOW), p = (n: number) => String(n).padStart(2, '0'), day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, ts = `${day.replace(/-/g, '')}0900`;
  writeFileSync(path.join(h.activity, 'activity', `${day}.log`), [
    `${ts} view.open f="秘密 计划/合同 v2.docx"`, `${ts} file.save f=notes/secret-name.md`, `${ts} view.open f=notes/other.md`, `${ts} view.open f=letter.zhang`,
    `${ts} agent.edit f=agent.py`, `${ts} file.save f=auto.csv o=muse`, `${ts} file.create f=remote.pdf remote=1`, `${ts} chat.send s=1 "看看 report.pdf"`].join('\n'));
  session('整理组会录音'); session('新对话', { manual: false }); session('旧话题', { daysAgo: 40 }); session('子任务', { kind: 'child' }); session('手机上改过的', { config: '{"remoteContent":true}' });
  reply([pick('minutes')]);
});

describe('what leaves the device', () => {
  it('the whole request holds the fixed instructions, the public catalog and the four agreed kinds, nothing else', async () => {
    await dismissPlugin('u', 'cards');
    await noteNeed('u', 's9', '手环 睡眠 同步');
    expect(await refreshPicks('u')).toBe('made');
    expect(bodies).toHaveLength(1);
    const { messages, ...rest } = bodies[0];
    // Everything beside the messages is a scalar request option; no tools, metadata or identifiers.
    for (const [key, value] of Object.entries(rest)) expect(['string', 'number', 'boolean'].includes(typeof value) || key === 'stream_options', key).toBe(true);
    expect(JSON.stringify(rest)).not.toMatch(/组会|docx|手环|"u"|store-picks-/);
    expect(messages.map((m: any) => [m.role, Object.keys(m).sort()])).toEqual([['system', ['content', 'role']], ['user', ['content', 'role']]]);
    expect(messages[0].content).not.toMatch(/组会|docx|手环|Name /);
    const text = (c: unknown): string => typeof c === 'string' ? c : (c as any[]).map((x) => x.text).join('');
    expect(JSON.parse(text(messages[1].content))).toEqual({
      // Complete and the same for everyone: dismissed and phone-only entries stay in, so their absence says nothing.
      catalog: [['minutes', '录音整理成纪要'], ['cards', '把笔记做成闪卡'], ['phone', '只有手机能用'], ['bills', '看收支']].map(([id, does]) => ({ id, name: `Name ${id}`, does })),
      chats: [{ ref: 'c1', title: '整理组会录音' }],
      files: [{ ref: 'f1', type: 'md', count: 2 }, { ref: 'f2', type: 'docx', count: 1 }],
      needs: [{ ref: 'n1', need: '手环 睡眠 同步' }],
      installed: ['Name bills'],
    });
  });
  it('a title that may be the first message itself is not sent; one the Historian wrote is, until something else replaces it', async () => {
    session('我和老婆离婚的财产怎么分,房子是婚前', { manual: false }); session('论文引用格式', { manual: false }); session('帮我看看这段合同', { manual: false });
    const wrote = h.db.prepare(`INSERT INTO special_agent_log VALUES (?, 'u', 'historian', 'title_updated', ?, ?)`);
    wrote.run('1', '论文引用格式', '论文引用格式'); wrote.run('2', '合同条款', '帮我看看这段合同');
    await refreshPicks('u');
    expect(sent().chats.map((c: any) => c.title).sort()).toEqual(['整理组会录音', '论文引用格式'].sort());
    expect(JSON.stringify(bodies)).not.toMatch(/离婚|这段合同/);
  });
  it('a need from a conversation another device had a hand in is not sent', async () => {
    await noteNeed('u', '手机上改过的', '远端写的词'); await noteNeed('u', 's9', '手环');
    await refreshPicks('u');
    expect(sent().needs.map((n: any) => n.need)).toEqual(['手环']);
  });
  it('switching off while the request is being prepared keeps it from going out', async () => {
    h.list.mockImplementation(async () => { h.on = false; return CATALOG; });
    expect(await refreshPicks('u', true)).toBe('kept');
    expect(bodies).toHaveLength(0);
  });
  it('sends nothing when suggestions are off, installed plugins cannot be read, the catalog is missing, or there is no record to go on', async () => {
    h.on = false; expect(await refreshPicks('u', true)).toBe('off');
    h.on = true; h.installed = null; expect(await refreshPicks('u', true)).toBe('kept');
    h.installed = new Set(); h.list.mockRejectedValue(new Error('offline')); resetStoreMatchForTests(); expect(await refreshPicks('u', true)).toBe('kept');
    h.list.mockResolvedValue(CATALOG); resetStoreMatchForTests(); h.db.exec('DELETE FROM chat_sessions'); expect(await refreshPicks('u', true)).toBe('kept');
    expect(bodies).toHaveLength(0);
  });
});

describe('what becomes the list', () => {
  it('keeps only known plugins whose records exist; one that meets an earlier need goes first', async () => {
    await noteNeed('u', 's9', '背单词');
    reply([pick('minutes'), pick('made-up'), pick('raw'), pick('phone', ['c7']), pick('phone', []), pick('bills', ['c1'], ''), pick('cards', ['n1'], '你找过背单词的工具'), pick('minutes')]);
    expect(await refreshPicks('u')).toBe('made');
    expect(made()!.ids).toEqual(['cards', 'minutes']);
  });
  it('a failed, cut-off or unreadable answer keeps the previous list; only an explicit empty list replaces it', async () => {
    await refreshPicks('u');
    const first = made();
    for (const bad of ['', 'sorry', '{"picks":"none"}', JSON.stringify({ picks: [pick('made-up')] })]) {
      answer = () => bad;
      expect(await refreshPicks('u', true, NOW + DAY)).toBe('kept');
      expect(made()).toEqual(first);
    }
    status = 400; expect(await refreshPicks('u', true, NOW + DAY)).toBe('kept'); expect(made()).toEqual(first);
    status = 200; reply([]); expect(await refreshPicks('u', true, NOW + DAY)).toBe('made'); expect(made()!.ids).toEqual([]);
  });
  it('is made once a week; a failed attempt waits a day before sending again', async () => {
    await refreshPicks('u', false, NOW);
    expect(await refreshPicks('u', false, NOW + 6 * DAY)).toBe('fresh');
    answer = () => 'sorry';
    expect(await refreshPicks('u', false, NOW + 8 * DAY)).toBe('kept');
    expect(await refreshPicks('u', false, NOW + 8 * DAY + 20 * 3_600_000)).toBe('fresh');
    expect(bodies).toHaveLength(2);
    reply([pick('cards')]);
    expect(await refreshPicks('u', false, NOW + 9 * DAY)).toBe('made');
  });
});

describe('who sees it', () => {
  const ids = async (client?: any) => (await currentPicks('u', client)).picks.map((p) => p.id);
  it('leaves out what is installed, turned down or not for this device; unknown installed plugins show nothing', async () => {
    reply([pick('minutes'), pick('cards'), pick('phone'), pick('bills')]);
    await refreshPicks('u');
    expect(await ids({ version: '2.15.0', platform: 'macos' })).toEqual(['minutes', 'cards']);
    expect(await ids({ version: '2.15.0', platform: 'android' })).toEqual(['minutes', 'cards', 'phone']);
    await dismissPlugin('u', 'cards');
    expect(await ids()).toEqual(['minutes']);
    h.installed = new Set(['market-minutes']); expect(await ids()).toEqual(['bills']);
    h.installed = null; expect(await ids()).toEqual([]);
    h.installed = new Set(); h.on = false; expect(await ids()).toEqual([]);
  });
  it('the store page does not wait for the catalog; what is installed or turned down is still left out', async () => {
    reply([pick('minutes'), pick('cards'), pick('bills')]);
    h.installed = new Set(); await refreshPicks('u');
    resetStoreMatchForTests(); h.list.mockImplementation(() => new Promise(() => {}));
    h.installed = new Set(['market-bills']); await dismissPlugin('u', 'cards');
    expect((await pagePicks('u')).picks).toEqual([{ id: 'minutes', reason: '你常整理会议' }]);
    h.installed = null; expect((await pagePicks('u')).picks).toEqual([]);
    h.on = false; expect(await pagePicks('u')).toEqual({ picks: [], madeAt: made()!.madeAt });
  });
  it('asking for a new list during a background check still makes one', async () => {
    await refreshPicks('u', false, NOW);
    const [quiet, asked] = await Promise.all([refreshPicks('u', false, NOW + DAY), refreshPicks('u', true, NOW + DAY)]);
    expect([quiet, asked]).toEqual(['fresh', 'made']);
  });
  it('Muse gets the ones not offered before', async () => {
    reply([pick('minutes'), pick('cards')]);
    await refreshPicks('u');
    h.db.prepare(`INSERT INTO store_offers VALUES ('u', 'minutes', 's1', 'shown', ?, NULL)`).run(NOW);
    const hint = await musePicks('u');
    expect(hint).toContain('- cards | Name cards | 把笔记做成闪卡 | 你常整理会议');
    expect(hint).not.toContain('- minutes');
  });
});

describe('turned-down plugins and unmet needs', () => {
  it('a "Not interested" in the store counts everywhere and can be taken back', async () => {
    await dismissPlugin('u', 'cards');
    expect(await dismissedPlugins('u')).toEqual(['cards']); expect(await offeredBefore('u', 'cards')).toBe(true);
    await restorePlugin('u', 'cards');
    expect(await dismissedPlugins('u')).toEqual([]); expect(await offeredBefore('u', 'cards')).toBe(false);
  });
  it('one turned down on a Muse card is listed too; taking it back leaves the card alone and it is still not offered again', async () => {
    h.db.exec(`INSERT INTO muse_cards VALUES ('m', 'u', 'plugin', 'plugin:cards', 'dismissed', 5)`);
    expect(await dismissedPlugins('u')).toEqual(['cards']);
    await restorePlugin('u', 'cards');
    expect(await dismissedPlugins('u')).toEqual([]); expect(await offeredBefore('u', 'cards')).toBe(true);
    expect(h.db.prepare(`SELECT status FROM muse_cards`).get().status).toBe('dismissed');
    await dismissPlugin('u', 'cards'); expect(await dismissedPlugins('u')).toEqual(['cards']);
  });
  it('a need is dropped once the same conversation was shown a plugin for it; an unrelated plugin drops nothing', async () => {
    await noteNeed('u', 's1', '背单词'); await noteNeed('u', 's1', '手环 同步'); await noteNeed('u', 's2', '背单词 打卡');
    const left = () => h.db.prepare(`SELECT need FROM store_needs ORDER BY need`).all().map((r: any) => r.need);
    await needMet('u', 's1', item('minutes', '录音整理成纪要')); expect(left()).toHaveLength(3);
    await needMet('u', 's1', item('cards', '把笔记做成闪卡')); expect(left()).toEqual(['手环 同步', '背单词 打卡'].sort());
  });
});
