/**
 * 插件随包自动化模板的三个接口 + 规则路由对模板实例的放行(真 router、真落盘;鉴权与环境打桩)。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const h = vi.hoisted(() => ({ hostExec: true }));
vi.mock('../seams/runtime.js', async (orig) => ({ ...(await orig<typeof import('../seams/runtime.js')>()), deps: () => ({ profile: { appId: 'test', capabilities: { hostExec: h.hostExec } } }) }));
vi.mock('../core/http.js', async (orig) => ({ ...(await orig<typeof import('../core/http.js')>()), authMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../services/muse.js', async (orig) => ({ ...(await orig<typeof import('../services/muse.js')>()), kickMuse: () => {} }));
vi.mock('../tools/builtin/amadeus.js', async (orig) => ({ ...(await orig<typeof import('../tools/builtin/amadeus.js')>()), amadeusVaultPath: () => null }));
vi.mock('../agents/agentRegistry.js', async (orig) => ({ ...(await orig<typeof import('../agents/agentRegistry.js')>()), getAgent: async (slug: string) => (slug === 'helper' ? { slug } : null) }));
vi.mock('../plugins/automationTemplates.js', async (orig) => {
  const m = await orig<typeof import('../plugins/automationTemplates.js')>();
  return { ...m, defaultTemplateEnv: async () => ({ toolOk: (plugin: string, tool: string) => m.pluginAutomationSafeTools(plugin).includes(tool) }) };
});

let root = '';
let server: Server;
let base = '';
const PLUGIN = 'demo-shop';
const pluginDir = () => path.join(root, 'engine-plugins', PLUGIN);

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
  server = app.listen(0);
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
const rules = async (): Promise<any[]> => {
  const { triggersFile } = await import('../services/museTriggers.js');
  return JSON.parse(await fs.readFile(triggersFile(), 'utf8').catch(() => '[]'));
};
const ENDPOINTS: Array<['GET' | 'POST', string, unknown?]> = [
  ['GET', `/agent/special/automation/plugin-templates?plugin=${PLUGIN}`],
  ['POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: {}, locale: 'en' }],
  ['POST', '/agent/special/automation/plugin-templates/reset', { plugin: PLUGIN, key: 'restock' }],
];

describe('不变量 7:只认本机引擎', () => {
  it('云端 / 手机自己的引擎(hostExec=false)三个接口都 404,不写', async () => {
    h.hostExec = false;
    for (const [m, p, b] of ENDPOINTS) expect((await call(m, p, b)).status, p).toBe(404);
    expect(await rules()).toEqual([]);
  });
  it('手机经隧道 / 远程来源(x-forsion-remote)三个接口都 403,不写', async () => {
    for (const [m, p, b] of ENDPOINTS) expect((await call(m, p, b, { 'x-forsion-remote': 'tunnel' })).status, p).toBe(403);
    expect(await rules()).toEqual([]);
  });
});

describe('enable / 列表 / reset', () => {
  it('启用建出 enabled 实例并记 origin;再启用 409;列表带 instance', async () => {
    const r = await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: { qty: 5 }, locale: 'zh' });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    const [t] = await rules();
    expect([t.id, t.desc, t.enabled, t.actions[0].args.qty, t.origin.kind, t.origin.params]).toEqual([`plugin:${PLUGIN}:restock`, '补货', true, 5, 'plugin-template', { qty: 5 }]);
    expect(t.edited).toBeUndefined();
    expect((await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: {} })).status).toBe(409);
    const list = await call('GET', `/agent/special/automation/plugin-templates?plugin=${PLUGIN}`);
    const item = list.json.templates.find((x: any) => x.key === 'restock');
    expect(item.instance).toEqual({ id: `plugin:${PLUGIN}:restock`, enabled: true, edited: false, updateAvailable: false });
    expect(item.rule).toBeUndefined();
    expect(list.json.templates.find((x: any) => x.key === 'ask-helper').needsReview).toBe(true);
  });

  it('缺参数 / 类型不对:400 并说明哪一项', async () => {
    const r = await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'ask-helper', params: {} });
    expect([r.status, r.json.detail]).toEqual([400, 'Missing parameter "table"']);
    const r2 = await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: { qty: 'many' } });
    expect([r2.status, r2.json.detail]).toEqual([400, 'Parameter "qty" must be a number']);
    expect(await rules()).toEqual([]);
  });

  it('key 被插件代码 ensure 的规则占着:拒绝并写明', async () => {
    const put = await call('POST', '/agent/special/muse/triggers', { id: `plugin:${PLUGIN}:restock`, desc: 'code rule', cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'x' }], actor: 'plugin-ensure' });
    expect(put.status).toBe(200);
    const r = await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: {} });
    expect(r.status).toBe(409);
    expect(r.json.detail).toMatch(/already used by a rule the plugin's code creates/);
    expect((await rules())[0].origin).toBeUndefined();
  });

  it('★ 带 tool_call 的实例:面板 / 插件停用那种整量往返能关掉(200),不记 edited', async () => {
    await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'restock', params: {} });
    const [t] = await rules();
    const off = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: t.desc, cond_type: 'every', interval: '1h', cooldown_hours: t.cooldownHours, enabled: false, actions: t.actions });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    const [after] = await rules();
    expect([after.enabled, after.edited]).toEqual([false, undefined]);
    // 用户在构建器里改了内容 → edited;加一个别家的工具 → 拒绝
    const edit = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: 'My restock', cond_type: 'every', interval: '1h', enabled: false, actions: t.actions, actor: 'user' });
    expect(edit.status).toBe(200);
    expect((await rules())[0].edited).toBe(true);
    const foreign = await call('POST', '/agent/special/muse/triggers', { id: t.id, desc: 'x', cond_type: 'every', interval: '1h', enabled: false, actions: [...t.actions, { type: 'tool_call', tool: 'run_bash', args: {} }], actor: 'user' });
    expect(foreign.status).toBe(400);
    // reset:清 edited,启停不动
    const reset = await call('POST', '/agent/special/automation/plugin-templates/reset', { plugin: PLUGIN, key: 'restock' });
    expect(reset.status).toBe(200);
    const [r] = await rules();
    expect([r.desc, r.edited, r.enabled]).toEqual(['Restock', undefined, false]);
  });

  it('needsReview:enable 不建、回 draft;构建器带 origin 存下来 = 实例(内容没改不算 edited)', async () => {
    const r = await call('POST', '/agent/special/automation/plugin-templates/enable', { plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' }, locale: 'en' });
    expect([r.status, r.json.ok, r.json.error]).toEqual([200, false, 'needs-review']);
    expect(await rules()).toEqual([]);
    expect(r.json.draft.actions[0].prompt).toBe('Check Shop/Stock.db for {{row.name}}');
    expect(r.json.draft.origin).toMatchObject({ kind: 'plugin-template', plugin: PLUGIN, key: 'ask-helper', params: { table: 'Shop/Stock.db' } });
    // 插件 ensure 不能借这条路起 agent run
    const viaEnsure = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'plugin-ensure' });
    expect(viaEnsure.status).toBe(400);
    const saved = await call('POST', '/agent/special/muse/triggers', { ...r.json.draft, actor: 'user' });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const [t] = await rules();
    expect([t.id, t.origin.key, t.edited, t.actions[0].type]).toEqual([`plugin:${PLUGIN}:ask-helper`, 'ask-helper', undefined, 'agent_run']);
  });

  it('origin 与 id 对不上:400', async () => {
    const r = await call('POST', '/agent/special/muse/triggers', { id: `plugin:${PLUGIN}:other`, desc: 'x', cond_type: 'every', interval: '1h', origin: { kind: 'plugin-template', plugin: PLUGIN, key: 'restock', rev: 'aaaaaaaaaaaa' }, actor: 'user' });
    expect([r.status, r.json.detail]).toEqual([400, 'origin does not match the rule id']);
  });
});
