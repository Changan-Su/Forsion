/**
 * 插件随包自动化模板的五个接口 + 规则路由对模板来源的处理(真 router、真落盘;鉴权与环境打桩)。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const h = vi.hoisted(() => ({ hostExec: true, profile: undefined as unknown }));
vi.mock('../seams/runtime.js', async (orig) => ({ ...(await orig<typeof import('../seams/runtime.js')>()), deps: () => ({ profile: h.profile ?? { appId: 'test', capabilities: { hostExec: h.hostExec } } }) }));
vi.mock('../core/http.js', async (orig) => ({ ...(await orig<typeof import('../core/http.js')>()), authMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../services/muse.js', async (orig) => ({ ...(await orig<typeof import('../services/muse.js')>()), kickMuse: () => {} }));
vi.mock('../tools/builtin/amadeus.js', async (orig) => ({ ...(await orig<typeof import('../tools/builtin/amadeus.js')>()), amadeusVaultPath: () => null }));
vi.mock('../agents/agentRegistry.js', async (orig) => ({ ...(await orig<typeof import('../agents/agentRegistry.js')>()), getAgent: async (slug: string) => (slug === 'helper' ? { slug } : null) }));
vi.mock('../plugins/automationTemplates.js', async (orig) => {
  const m = await orig<typeof import('../plugins/automationTemplates.js')>();
  return { ...m, defaultTemplateEnv: async () => ({ vaultPath: '/vault', toolOk: (plugin: string, tool: string) => m.pluginAutomationSafeTools(plugin).includes(tool) }) };
});

let root = '';
let server: Server;
let base = '';
const PLUGIN = 'demo-shop';
const pluginDir = () => path.join(root, 'engine-plugins', PLUGIN);
const TPL = '/agent/special/automation/plugin-templates';

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-tpl-routes-'));
  process.env.TANGU_HOME = path.join(root, 'home');
  process.env.TANGU_PLUGINS_DIR = path.join(root, 'engine-plugins');
  const { setTemplateEngineHost } = await import('../plugins/automationTemplates.js');
  setTemplateEngineHost({ plugins: () => [{ id: PLUGIN, dir: pluginDir() }], automationSafeTools: (ids) => (ids.includes(PLUGIN) ? ['demo_restock'] : []) });
  const express = (await import('express')).default;
  const router = (await import('./special.js')).default;
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(async () => {
  server?.close();
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
  delete process.env.TANGU_PLUGINS_DIR;
});
beforeEach(async () => {
  h.hostExec = true;
  h.profile = undefined;
  delete process.env.TANGU_PHONE;
  await fs.rm(path.join(root, 'home'), { recursive: true, force: true });
  await fs.rm(pluginDir(), { recursive: true, force: true });
  await fs.mkdir(path.join(pluginDir(), 'automations'), { recursive: true });
  await writeTpl('restock', {
    formatVersion: 1, name: { zh: '补货', en: 'Restock' },
    params: [{ key: 'qty', type: 'number', name: { zh: '数量', en: 'Quantity' }, default: 3 }],
    rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'tool_call', tool: 'demo_restock', args: { qty: '{{param.qty}}' } }] },
  });
  await writeTpl('ask-helper', {
    formatVersion: 1, name: { zh: '问助手', en: 'Ask helper' },
    params: [{ key: 'table', type: 'db', name: { zh: '表', en: 'Table' } }],
    rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'Check {{param.table}} for {{row.name}}' }] },
  });
});

async function writeTpl(key: string, body: unknown): Promise<void> {
  await fs.writeFile(path.join(pluginDir(), 'automations', `${key}.json`), JSON.stringify(body), 'utf8');
}
async function call(method: 'GET' | 'POST', p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const triggersPath = async () => (await import('../services/museTriggers.js')).triggersFile();
const rules = async (): Promise<any[]> => JSON.parse(await fs.readFile(await triggersPath(), 'utf8').catch(() => '[]'));
const ENDPOINTS: Array<['GET' | 'POST', string, unknown?]> = [
  ['GET', `${TPL}?plugin=${PLUGIN}`],
  ['POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {}, locale: 'en' }],
  ['POST', `${TPL}/reset`, { plugin: PLUGIN, key: 'restock' }],
  ['POST', `${TPL}/pause`, { plugin: PLUGIN, seq: 1 }],
  ['POST', `${TPL}/resume`, { plugin: PLUGIN, seq: 2 }],
  ['GET', `${TPL}?plugin=${PLUGIN}&sync=0`],
  ['POST', `${TPL}/draft`, { plugin: PLUGIN, key: 'restock', params: {}, rev: 'aaaaaaaaaaaa' }],
  ['POST', `${TPL}/set-enabled`, { id: `plugin:${PLUGIN}:restock`, plugin: PLUGIN, key: 'restock', enabled: true }],
];
/** 要人看过的模板:enable 拿草稿 → 构建器(actor user)原样存下。 */
async function saveReviewedDraft(): Promise<any> {
  const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
  expect([r.status, r.json.error]).toEqual([200, 'needs-review']);
  const saved = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'user' });
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  return saved.json.trigger;
}

describe('★ 不变量 7 / 评审 4:模板接口只认这台电脑的桌面', () => {
  it('云端引擎(hostExec=false)五个接口都 404,不写', async () => {
    h.hostExec = false;
    for (const [m, p, b] of ENDPOINTS) expect((await call(m, p, b)).status, p).toBe(404);
    expect(await rules()).toEqual([]);
  });
  it('手机经隧道 / 代理来的(x-forsion-remote)五个接口都 403,不写', async () => {
    for (const [m, p, b] of ENDPOINTS) expect((await call(m, p, b, { 'x-forsion-remote': 'tunnel' })).status, p).toBe(403);
    expect(await rules()).toEqual([]);
  });
  it('手机本地引擎(真 Tangu 配置,hostExec=true + TANGU_PHONE=1)五个接口都 403,不写', async () => {
    const { createTanguProfile } = await import('../profiles/tangu.js');
    h.profile = createTanguProfile({ sandboxMode: 'none' });
    expect((h.profile as any).capabilities.hostExec).toBe(true);
    process.env.TANGU_PHONE = '1';
    for (const [m, p, b] of ENDPOINTS) expect((await call(m, p, b)).status, p).toBe(403);
    expect(await rules()).toEqual([]);
  });
});

describe('enable / 列表 / reset', () => {
  it('启用建出 enabled 实例并记 origin;再启用 409;列表带 instance', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: { qty: 5 }, locale: 'zh' });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    const [t] = await rules();
    expect([t.id, t.desc, t.enabled, t.actions[0].args.qty, t.origin.kind, t.origin.params, t.origin.vault]).toEqual([`plugin:${PLUGIN}:restock`, '补货', true, 5, 'plugin-template', { qty: 5 }, '/vault']);
    expect(t.edited).toBeUndefined();
    expect((await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} })).status).toBe(409);
    const list = await call('GET', `${TPL}?plugin=${PLUGIN}`);
    const item = list.json.templates.find((x: any) => x.key === 'restock');
    expect(item.instance).toEqual({ id: `plugin:${PLUGIN}:restock`, enabled: true, edited: false, pausedByPlugin: false, updateAvailable: false });
    expect(item.rule).toBeUndefined();
    expect(list.json.templates.find((x: any) => x.key === 'ask-helper').needsReview).toBe(true);
  });

  it('缺参数 / 类型不对:400 并说明哪一项', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: {} });
    expect([r.status, r.json.detail]).toEqual([400, 'Missing parameter "table"']);
    const r2 = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: { qty: 'many' } });
    expect([r2.status, r2.json.detail]).toEqual([400, 'Parameter "qty" must be a number']);
    expect(await rules()).toEqual([]);
  });

  it('key 被插件代码 ensure 的规则占着:拒绝并写明', async () => {
    const put = await call('POST', '/agent/special/muse/triggers', { id: `plugin:${PLUGIN}:restock`, desc: 'code rule', cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'x' }], actor: 'plugin-ensure' });
    expect(put.status).toBe(200);
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    expect(r.status).toBe(409);
    expect(r.json.detail).toMatch(/already used by a rule the plugin's code creates/);
    expect((await rules())[0].origin).toBeUndefined();
  });

  it('★ 带 tool_call 的实例:面板 / 插件停用那种整量往返能关掉(200),不记 edited;改内容记 edited;别家工具 400;reset 清 edited', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    const [t] = await rules();
    const off = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: t.desc, cond_type: 'every', interval: '1h', cooldown_hours: t.cooldownHours, enabled: false, actions: t.actions });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    const [after] = await rules();
    expect([after.enabled, after.edited]).toEqual([false, undefined]);
    const edit = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: 'My restock', cond_type: 'every', interval: '1h', enabled: false, actions: t.actions, actor: 'user' });
    expect(edit.status).toBe(200);
    expect((await rules())[0].edited).toBe(true);
    const foreign = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: 'x', cond_type: 'every', interval: '1h', enabled: false, actions: [...t.actions, { type: 'tool_call', tool: 'run_bash', args: {} }], actor: 'user' });
    expect(foreign.status).toBe(400);
    const reset = await call('POST', `${TPL}/reset`, { plugin: PLUGIN, key: 'restock' });
    expect(reset.status).toBe(200);
    const [r] = await rules();
    expect([r.desc, r.edited, r.enabled]).toEqual(['Restock', undefined, false]);
    expect(reset.json.trigger.desc).toBe('Restock');
  });
});

describe('★ 评审第一节 / 不变量 1:要人看过的模板存成普通 w- 规则,origin 不当权限', () => {
  it('enable 不建、回草稿(没有 id);构建器存下来 = w- 规则带 origin(没改不算 edited);同一模板再存 409', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    expect([r.status, r.json.ok, r.json.error]).toEqual([200, false, 'needs-review']);
    expect(await rules()).toEqual([]);
    expect(r.json.draft.id).toBeUndefined();
    expect(r.json.draft.actions[0].prompt).toBe('Check Shop/Stock.db for {{row.name}}');
    expect(r.json.draft.origin).toMatchObject({ kind: 'plugin-template', plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' } });
    const saved = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'user' });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const [t] = await rules();
    expect([t.id.startsWith('w-'), t.origin.key, t.origin.vault, t.edited, t.actions[0].type]).toEqual([true, 'ask-helper', '/vault', undefined, 'agent_run']);
    const again = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'user' });
    expect(again.status).toBe(409);
    expect(await rules()).toHaveLength(1);
    // 列表按 origin 找到这条 w- 实例
    const list = await call('GET', `${TPL}?plugin=${PLUGIN}`);
    expect(list.json.templates.find((x: any) => x.key === 'ask-helper').instance).toMatchObject({ id: t.id, enabled: true });
  });

  it('★ 评审 3:带模板来源的 w- 规则只许本插件的 automationSafe 工具(保存时就拒,和执行时的归属核对一致)', async () => {
    const w = await saveReviewedDraft();
    const [t] = await rules();
    const builtin = await call('POST', '/agent/special/muse/triggers', { id: w.id, desc: t.desc, cond_type: 'every', interval: '2h', enabled: true, actions: [...t.actions, { type: 'tool_call', tool: 'web_search', args: { query: 'x' } }], actor: 'user' });
    expect(builtin.status).toBe(400);
    expect(builtin.json.detail).toMatch(/not an automation-safe tool of this plugin/);
    expect((await rules())[0].actions).toEqual(t.actions);
  });

  it('★ 评审 9:w- 实例的新版要人看过 → reset 交草稿 → 存下后 rev / 内容跟上、不算 edited、列表不再提示有新版', async () => {
    const w = await saveReviewedDraft();
    await writeTpl('ask-helper', {
      formatVersion: 1, name: { zh: '问助手', en: 'Ask helper' },
      params: [{ key: 'table', type: 'db', name: { zh: '表', en: 'Table' } }],
      rule: { cond_type: 'every', interval: '3h', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'Recheck {{param.table}}' }] },
    });
    const before = await call('GET', `${TPL}?plugin=${PLUGIN}`);
    const item = before.json.templates.find((x: any) => x.key === 'ask-helper');
    expect(item.instance).toMatchObject({ id: w.id, updateAvailable: true, updateBlocked: 'The new version needs review' });
    const reset = await call('POST', `${TPL}/reset`, { plugin: PLUGIN, key: 'ask-helper' });
    expect([reset.status, reset.json.error, reset.json.draft.id]).toEqual([200, 'needs-review', w.id]);
    const saved = await call('POST', '/agent/special/muse/triggers', { ...reset.json.draft, actor: 'user' });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const [t] = await rules();
    expect([t.id, t.cond.interval, t.actions[0].prompt, t.origin.rev, t.edited]).toEqual([w.id, '3h', 'Recheck Shop/Stock.db', item.rev, undefined]);
    const after = await call('GET', `${TPL}?plugin=${PLUGIN}`);
    expect(after.json.templates.find((x: any) => x.key === 'ask-helper').instance).toEqual({ id: w.id, enabled: true, edited: false, pausedByPlugin: false, updateAvailable: false });
    // 同一张草稿再交一次:版本已经变了 → 409
    expect((await call('POST', '/agent/special/muse/triggers', { ...reset.json.draft, actor: 'user' })).status).toBe(409);
  });

  it('构建器里改过草稿再存 → edited', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    const draft = { ...r.json.draft, actions: [{ ...r.json.draft.actions[0], prompt: 'Look at it' }] };
    expect((await call('POST', '/agent/special/muse/triggers', { ...draft, actor: 'user' })).status).toBe(200);
    expect((await rules())[0].edited).toBe(true);
  });

  it('plugin: id 带 agent_run / send_message / agent_slug 一律 400(actor=user 也一样);plugin: id 带 origin 400', async () => {
    const id = `plugin:${PLUGIN}:ask-helper`;
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    const { origin, ...draft } = r.json.draft;
    for (const actor of ['user', 'plugin-ensure', undefined]) {
      expect((await call('POST', '/agent/special/muse/triggers', { ...draft, id, actor })).status, String(actor)).toBe(400);
    }
    expect((await call('POST', '/agent/special/muse/triggers', { id, desc: 'x', cond_type: 'every', interval: '1h', agent_slug: 'helper', prompt: 'p', actor: 'user' })).status).toBe(400);
    const withOrigin = await call('POST', '/agent/special/muse/triggers', { ...draft, id, origin, actor: 'user' });
    expect([withOrigin.status, withOrigin.json.detail]).toEqual([400, 'origin is only accepted on rules the user saves (not plugin: ids)']);
    expect(await rules()).toEqual([]);
  });

  it('origin 指向不存在的模板 / 旧版本:不存', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    const gone = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, origin: { ...r.json.draft.origin, key: 'nope' }, actor: 'user' });
    expect(gone.status).toBeGreaterThanOrEqual(400);
    const stale = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, origin: { ...r.json.draft.origin, rev: 'aaaaaaaaaaaa' }, actor: 'user' });
    expect(stale.status).toBe(409);
    expect(await rules()).toEqual([]);
  });

  it('★ 评审 5:规则文件坏了,带 origin 的保存拒绝:文件原样、不搬走、不新建', async () => {
    const r = await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    const file = await triggersPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '[{"id":', 'utf8');
    const saved = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'user' });
    expect(saved.status).toBe(500);
    expect(await fs.readFile(file, 'utf8')).toBe('[{"id":');
    expect((await fs.readdir(path.dirname(file))).filter((n) => n.includes('.bad-'))).toEqual([]);
  });
});

describe('★ 评审 18:远程读规则列表不带本机参数', () => {
  it('经代理(x-forsion-remote)读 /muse/triggers:origin 只剩 kind / plugin / key / rev;本机读完整', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: { qty: 4 } });
    await saveReviewedDraft();
    const remote = await call('GET', '/agent/special/muse/triggers', undefined, { 'x-forsion-remote': 'tunnel' });
    expect(remote.status).toBe(200);
    for (const t of remote.json.triggers) expect(Object.keys(t.origin).sort()).toEqual(['key', 'kind', 'plugin', 'rev']);
    expect(JSON.stringify(remote.json)).not.toMatch(/Shop\/Stock\.db"|\/vault|paramTypes/);
    const local = await call('GET', '/agent/special/muse/triggers');
    expect(local.json.triggers.find((t: any) => t.origin.key === 'restock').origin.params).toEqual({ qty: 4 });
  });
});

describe('★ 评审 10:pause / resume', () => {
  it('pause 关掉本插件的模板实例(含 w- id)不记 disabledBy;resume 开回;用户关掉的不开回', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    const w = await saveReviewedDraft();
    const paused = await call('POST', `${TPL}/pause`, { plugin: PLUGIN, seq: 100 });
    expect([paused.status, paused.json.ids.sort()]).toEqual([200, [`plugin:${PLUGIN}:restock`, w.id].sort()]);
    expect((await rules()).map((t) => [t.enabled, t.disabledBy ?? null])).toEqual([[false, null], [false, null]]);
    // 用户在停用期间把 restock 标成自己关的
    const list = await rules();
    list[0].disabledBy = 'user';
    await fs.writeFile(await triggersPath(), JSON.stringify(list, null, 2), 'utf8');
    const resumed = await call('POST', `${TPL}/resume`, { plugin: PLUGIN, seq: 200 });
    expect([resumed.status, resumed.json.ids]).toEqual([200, [w.id]]);
    expect((await rules()).map((t) => t.enabled)).toEqual([false, true]);
    expect((await call('POST', `${TPL}/pause`, { plugin: 'Bad Id', seq: 1 })).status).toBe(400);
    expect((await call('POST', `${TPL}/pause`, { plugin: PLUGIN })).status).toBe(400); // 没有 seq
  });

  it('★ 返修 A:旧 seq 回 409 stale-seq、不执行;暂停期间新建的实例落成 enabled:false + pausedByPlugin,resume 后才开', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    expect((await call('POST', `${TPL}/pause`, { plugin: PLUGIN, seq: 300 })).status).toBe(200);
    const before = JSON.stringify(await rules());
    const stale = await call('POST', `${TPL}/resume`, { plugin: PLUGIN, seq: 299 });
    expect([stale.status, stale.json.error]).toEqual([409, 'stale-seq']);
    expect(JSON.stringify(await rules())).toBe(before);
    const w = await saveReviewedDraft(); // 带 origin 的新建:内容照存,开关压住
    expect(w).toMatchObject({ enabled: false, pausedByPlugin: true });
    const list = await call('GET', `${TPL}?plugin=${PLUGIN}&sync=0`);
    expect(list.json.pluginPaused).toBe(true);
    expect(list.json.templates.find((x: any) => x.key === 'ask-helper').instance).toMatchObject({ id: w.id, enabled: false, pausedByPlugin: true });
    const resumed = await call('POST', `${TPL}/resume`, { plugin: PLUGIN, seq: 301 });
    expect(resumed.json.ids.sort()).toEqual([`plugin:${PLUGIN}:restock`, w.id].sort());
    expect((await rules()).map((t) => [t.enabled, t.pausedByPlugin ?? null])).toEqual([[true, null], [true, null]]);
    // resume 之后迟到的旧 pause:认得出是旧的,不执行
    expect((await call('POST', `${TPL}/pause`, { plugin: PLUGIN, seq: 300 })).status).toBe(409);
    expect((await rules()).every((t) => t.enabled)).toBe(true);
  });
});

describe('★ 返修 B / C / D:set-enabled、只读列表与草稿、库绑定', () => {
  it('set-enabled 只翻开关(不动内容、不记 edited,关 = disabledBy user);规则不在 / 不是这份模板 → 409 不重建;插件停用中打开 → 压住', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: { qty: 4 } });
    const [t] = await rules();
    const off = await call('POST', `${TPL}/set-enabled`, { id: t.id, plugin: PLUGIN, key: 'restock', enabled: false });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    const [a] = await rules();
    expect({ ...a, enabled: true, disabledBy: undefined }).toEqual({ ...t, disabledBy: undefined });
    expect([a.enabled, a.disabledBy, a.edited]).toEqual([false, 'user', undefined]);
    const wrongKey = await call('POST', `${TPL}/set-enabled`, { id: t.id, plugin: PLUGIN, key: 'ask-helper', enabled: true });
    expect([wrongKey.status, wrongKey.json.error]).toEqual([409, 'rule-gone']);
    expect((await call('POST', `${TPL}/pause`, { plugin: PLUGIN, seq: 10 })).status).toBe(200);
    const held = await call('POST', `${TPL}/set-enabled`, { id: t.id, plugin: PLUGIN, key: 'restock', enabled: true });
    expect([held.status, held.json.pausedByPlugin, held.json.trigger.enabled]).toEqual([200, true, false]);
    expect((await call('POST', `${TPL}/resume`, { plugin: PLUGIN, seq: 11 })).json.ids).toEqual([t.id]);
    await fs.writeFile(await triggersPath(), '[]', 'utf8');
    const gone = await call('POST', `${TPL}/set-enabled`, { id: t.id, plugin: PLUGIN, key: 'restock', enabled: true });
    expect([gone.status, gone.json.error]).toEqual([409, 'rule-gone']);
    expect(await rules()).toEqual([]);
  });

  it('GET ?sync=0 不同步、不写(落后的实例照旧,规则文件字节不变),带规则条数与上限;坏文件 500 不改名', async () => {
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    await writeTpl('restock', {
      formatVersion: 1, name: { zh: '补货', en: 'Restock' },
      params: [{ key: 'qty', type: 'number', name: { zh: '数量', en: 'Quantity' }, default: 3 }],
      rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'tool_call', tool: 'demo_restock', args: { qty: '{{param.qty}}' } }] },
    });
    const file = await triggersPath();
    const bytes = await fs.readFile(file, 'utf8');
    const list = await call('GET', `${TPL}?plugin=${PLUGIN}&sync=0`);
    expect(list.status).toBe(200);
    expect([list.json.ruleCount, list.json.maxRules, list.json.pluginPaused]).toEqual([1, 50, false]);
    expect(list.json.templates.find((x: any) => x.key === 'restock').instance).toMatchObject({ updateAvailable: true });
    expect(await fs.readFile(file, 'utf8')).toBe(bytes);
    await fs.writeFile(file, '[{"id":', 'utf8');
    expect((await call('GET', `${TPL}?plugin=${PLUGIN}&sync=0`)).status).toBe(500);
    expect(await fs.readFile(file, 'utf8')).toBe('[{"id":');
    expect((await fs.readdir(path.dirname(file))).filter((n) => n.includes('.bad-'))).toEqual([]);
  });

  it('草稿只读:什么都不建,带解析出的库;rev 对不上 409;已有实例 409;enable / reset 带旧 rev / expectedRev 409', async () => {
    const list = await call('GET', `${TPL}?plugin=${PLUGIN}&sync=0`);
    const rev = list.json.templates.find((x: any) => x.key === 'ask-helper').rev;
    const d = await call('POST', `${TPL}/draft`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, rev, locale: 'en' });
    expect([d.status, d.json.needsReview, d.json.draft.vault, d.json.draft.origin.vault, d.json.draft.id]).toEqual([200, true, '/vault', '/vault', undefined]);
    expect(await fs.stat(await triggersPath()).catch(() => null)).toBeNull();
    expect((await call('POST', `${TPL}/draft`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'x.db' }, rev: 'aaaaaaaaaaaa' })).json.error).toBe('template-changed');
    expect((await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {}, rev: 'aaaaaaaaaaaa' })).status).toBe(409);
    expect(await fs.stat(await triggersPath()).catch(() => null)).toBeNull();
    const saved = await call('POST', '/agent/special/muse/triggers', { ...d.json.draft, actor: 'user' });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const again = await call('POST', `${TPL}/draft`, { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, rev });
    expect([again.status, again.json.error]).toEqual([409, 'instance-exists']);
    await call('POST', `${TPL}/enable`, { plugin: PLUGIN, key: 'restock', params: {} });
    const resetStale = await call('POST', `${TPL}/reset`, { plugin: PLUGIN, key: 'restock', expectedRev: 'aaaaaaaaaaaaaaaa' });
    expect([resetStale.status, resetStale.json.error]).toEqual([409, 'rule-changed']);
    const resetOldTpl = await call('POST', `${TPL}/reset`, { plugin: PLUGIN, key: 'restock', rev: 'aaaaaaaaaaaa' });
    expect([resetOldTpl.status, resetOldTpl.json.error]).toEqual([409, 'template-changed']);
  });

  it('★ 返修 D:带 origin 的保存核对库 —— 草稿的库和规则条件绑的库对不上就拒,不建', async () => {
    await writeTpl('watch', {
      formatVersion: 1, name: { zh: '盯表', en: 'Watch table' },
      params: [{ key: 'table', type: 'db', name: { zh: '表', en: 'Table' } }],
      rule: { cond_type: 'db_changed', path: '{{param.table}}', event: 'row_added', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'Look at {{row.name}}' }] },
    });
    const rev = (await call('GET', `${TPL}?plugin=${PLUGIN}&sync=0`)).json.templates.find((x: any) => x.key === 'watch').rev;
    const d = await call('POST', `${TPL}/draft`, { plugin: PLUGIN, key: 'watch', params: { table: 'Shop/Stock.db' }, rev, locale: 'en' });
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    const moved = await call('POST', '/agent/special/muse/triggers', { ...d.json.draft, vault: '/other-vault', actor: 'user' });
    expect([moved.status, moved.json.error]).toEqual([409, 'vault-mismatch']);
    const forged = await call('POST', '/agent/special/muse/triggers', { ...d.json.draft, origin: { ...d.json.draft.origin, vault: '/other-vault' }, actor: 'user' });
    expect([forged.status, forged.json.error]).toEqual([409, 'vault-mismatch']);
    expect(await rules()).toEqual([]);
    const ok = await call('POST', '/agent/special/muse/triggers', { ...d.json.draft, actor: 'user' });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect([ok.json.trigger.cond.vault, ok.json.trigger.origin.vault]).toEqual(['/vault', '/vault']);
  });
});
