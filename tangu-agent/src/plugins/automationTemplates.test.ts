/**
 * 插件随包自动化模板:格式校验、参数代入、同步、重置。规则落盘走真 TANGU_HOME,模板走真目录;
 * 引擎插件那一半(目录 + automationSafe 工具)用 setTemplateEngineHost 注入。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { MuseTrigger } from '../services/museTriggers.js';
import {
  buildTemplateRule, listPluginTemplates, pluginAutomationSafeTools, resetTemplateInstance, resolveParams, setTemplateEngineHost,
  substituteParams, syncPluginTemplates, templateListItem, templateRev, type TemplateEnv,
} from './automationTemplates.js';

let root = '';
let pluginDir = '';
const PLUGIN = 'demo-shop';
const ID = `plugin:${PLUGIN}:low-stock`;
const env: TemplateEnv = { toolOk: (plugin, tool) => plugin === PLUGIN && tool === 'demo_restock' };

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-templates-'));
  process.env.TANGU_HOME = path.join(root, 'home');
  process.env.TANGU_PLUGINS_DIR = path.join(root, 'engine-plugins'); // 界面插件包不扫(单测各自注入)
  pluginDir = path.join(root, 'engine-plugins', PLUGIN);
  setTemplateEngineHost({
    plugins: () => [{ id: PLUGIN, dir: pluginDir }],
    automationSafeTools: (ids) => (ids.includes(PLUGIN) ? ['demo_restock'] : []),
  });
});
afterAll(async () => {
  await fs.chmod(path.join(pluginDir, 'automations'), 0o755).catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
  delete process.env.TANGU_PLUGINS_DIR;
});
beforeEach(async () => {
  await fs.chmod(path.join(pluginDir, 'automations'), 0o755).catch(() => {});
  await fs.rm(pluginDir, { recursive: true, force: true });
  await fs.rm(path.join(root, 'home'), { recursive: true, force: true });
  await fs.mkdir(path.join(pluginDir, 'automations'), { recursive: true });
});

const tpl = (over: Record<string, unknown> = {}) => ({
  formatVersion: 1,
  name: { zh: '库存低于安全线', en: 'Stock below safety level' },
  description: { zh: '低于安全线时提醒补货', en: 'Remind to restock below the safety level' },
  params: [
    { key: 'table', type: 'db', name: { zh: '库存表', en: 'Stock table' } },
    { key: 'min', type: 'number', name: { zh: '安全线', en: 'Safety level' }, default: 20 },
  ],
  rule: {
    cond_type: 'every', interval: '1h',
    actions: [
      { type: 'notify', title: '{{row.name}} 低于 {{param.min}}', body: 'table {{param.table}} · {{ row.qty }} · {{param.min}}' },
      { type: 'tool_call', tool: 'demo_restock', args: { qty: '{{param.min}}', table: '{{param.table}}', '{{param.min}}': 'key stays' } },
    ],
  },
  ...over,
});
async function writeTpl(key: string, body: unknown, dir = pluginDir): Promise<void> {
  await fs.mkdir(path.join(dir, 'automations'), { recursive: true });
  await fs.writeFile(path.join(dir, 'automations', `${key}.json`), typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
}
const tri = () => import('../services/museTriggers.js');
async function seed(list: MuseTrigger[]): Promise<void> {
  const { triggersFile } = await tri();
  await fs.mkdir(path.dirname(triggersFile()), { recursive: true });
  await fs.writeFile(triggersFile(), JSON.stringify(list, null, 2), 'utf8');
}
async function rawRules(): Promise<string> {
  const { triggersFile } = await tri();
  return fs.readFile(triggersFile(), 'utf8');
}
const rule = async (id = ID): Promise<MuseTrigger> => JSON.parse(await rawRules()).find((t: MuseTrigger) => t.id === id);
async function listed() {
  const r = await listPluginTemplates(PLUGIN);
  if (!r.ok) throw new Error(r.error);
  return r.templates;
}
/** 用模板「启用」那条路建一条实例(真 upsertTrigger,带 origin)。 */
async function enable(params: Record<string, unknown>, locale: 'zh' | 'en' = 'zh'): Promise<MuseTrigger> {
  const { upsertTrigger } = await tri();
  const t = (await listed()).find((x) => x.key === 'low-stock')!;
  const p = resolveParams(t, params);
  if (!p.ok) throw new Error(p.error);
  const b = buildTemplateRule(PLUGIN, t, p.values, locale, env);
  if (!b.ok) throw new Error(b.error);
  const r = await upsertTrigger(b.value, ID, { allowPluginCreate: true, actor: 'user', origin: { kind: 'plugin-template', plugin: PLUGIN, key: 'low-stock', rev: t.rev!, params: p.values }, createOnly: true });
  if (!r.ok) throw new Error(r.error);
  return r.trigger;
}

describe('模板格式', () => {
  it('有效模板:字段、12 位 rev、键顺序不影响 rev、needsReview', async () => {
    await writeTpl('low-stock', tpl());
    await writeTpl('ask-agent', tpl({ params: [], rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'check' }] } }));
    const [ask, low] = await listed();
    expect(low.invalid).toBeUndefined();
    expect(low.rev).toMatch(/^[0-9a-f]{12}$/);
    expect(low.params?.map((p) => p.key)).toEqual(['table', 'min']);
    expect([low.needsReview, ask.needsReview]).toEqual([false, true]);
    const reordered = Object.fromEntries(Object.entries(tpl()).reverse());
    expect(templateRev(reordered)).toBe(low.rev);
  });

  it('★ 无效的照样列出来并写明原因(不当它不存在)', async () => {
    await writeTpl('v2', tpl({ formatVersion: 2 }));
    await writeTpl('broken', '{"formatVersion": 1,');
    await writeTpl('undeclared', tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: '{{param.nope}}' }] } }));
    await writeTpl('sets-desc', tpl({ rule: { desc: 'x', cond_type: 'every', interval: '1h' } }));
    await writeTpl('no-en', tpl({ name: { zh: '只有中文' } }));
    await writeTpl('huge', tpl({ description: { zh: 'x', en: 'y' }, pad: 'x'.repeat(33 * 1024) }));
    await writeTpl('Bad_Key', tpl());
    const byKey = Object.fromEntries((await listed()).map((t) => [t.key, t.invalid]));
    expect(byKey.v2).toMatch(/formatVersion/);
    expect(byKey.broken).toMatch(/JSON/);
    expect(byKey.undeclared).toMatch(/undeclared parameter "\{\{param\.nope\}\}"/);
    expect(byKey['sets-desc']).toMatch(/desc/);
    expect(byKey['no-en']).toMatch(/name/);
    expect(byKey.huge).toMatch(/32 KB/);
    expect(byKey.Bad_Key).toMatch(/File name/);
  });

  it('每个插件最多 16 个,多出来的记无效', async () => {
    for (let i = 0; i < 17; i++) await writeTpl(`t${String(i).padStart(2, '0')}`, tpl());
    const all = await listed();
    expect(all.filter((t) => !t.invalid)).toHaveLength(16);
    expect(all[16].invalid).toMatch(/at most 16/);
  });

  it('没有 automations/ = 没有模板;读不出来 = 不知道(ok:false)', async () => {
    await fs.rm(path.join(pluginDir, 'automations'), { recursive: true });
    expect(await listPluginTemplates(PLUGIN)).toEqual({ ok: true, templates: [] });
    await writeTpl('low-stock', tpl());
    await fs.chmod(path.join(pluginDir, 'automations'), 0o000);
    if (process.getuid?.() === 0) return; // root 读得动,测不了
    expect((await listPluginTemplates(PLUGIN)).ok).toBe(false);
  });

  it('界面插件包(共享域 plugins/<id>/)的 automations/ 也认;它内嵌的引擎插件的 automationSafe 工具算它自己的', async () => {
    const bundle = path.join(root, 'bundles', 'demo-ui');
    await fs.mkdir(bundle, { recursive: true });
    await fs.writeFile(path.join(bundle, 'manifest.json'), JSON.stringify({ id: 'demo-ui', name: 'Demo UI' }));
    await writeTpl('hello', tpl(), bundle);
    const saved = process.env.TANGU_PLUGINS_DIR;
    delete process.env.TANGU_PLUGINS_DIR;
    process.env.TANGU_BUNDLE_DIRS = JSON.stringify([bundle]);
    setTemplateEngineHost({
      plugins: () => [{ id: 'demo-ui-engine', dir: path.join(bundle, 'tangu-plugins', 'engine'), bundleDir: bundle }],
      automationSafeTools: (ids) => (ids.includes('demo-ui-engine') ? ['ui_tool'] : []),
    });
    try {
      const r = await listPluginTemplates('demo-ui');
      expect(r.ok && r.templates.map((t) => t.key)).toEqual(['hello']);
      expect(pluginAutomationSafeTools('demo-ui')).toEqual(['ui_tool']);
      expect(pluginAutomationSafeTools('someone-else')).toEqual([]);
    } finally {
      delete process.env.TANGU_BUNDLE_DIRS;
      process.env.TANGU_PLUGINS_DIR = saved;
      setTemplateEngineHost({ plugins: () => [{ id: PLUGIN, dir: pluginDir }], automationSafeTools: (ids) => (ids.includes(PLUGIN) ? ['demo_restock'] : []) });
    }
  });
});

describe('参数代入', () => {
  it('★ 不变量 5:{{row.x}} 等运行时占位符原样保留;整串 number 占位符换成数字;对象键不动', () => {
    const out = substituteParams(tpl().rule, { table: 'Shop/Stock.db', min: 20 }, { table: 'db', min: 'number' }) as any;
    expect(out.actions[0]).toEqual({ type: 'notify', title: '{{row.name}} 低于 20', body: 'table Shop/Stock.db · {{ row.qty }} · 20' });
    expect(out.actions[1].args).toEqual({ qty: 20, table: 'Shop/Stock.db', '{{param.min}}': 'key stays' });
  });

  it('参数值里带 {{param.x}} 不会被二次代入', () => {
    expect(substituteParams('{{param.a}}-{{param.b}}', { a: '{{param.b}}', b: 'B' }, { a: 'text', b: 'text' })).toBe('{{param.b}}-B');
  });

  it('缺必填、类型不对、db 不是 .db 都说明是哪一项;没给的取 default', async () => {
    await writeTpl('low-stock', tpl());
    const [t] = await listed();
    expect(resolveParams(t, {})).toEqual({ ok: false, error: 'Missing parameter "table"' });
    expect(resolveParams(t, { table: 'Shop/Stock.db', min: '5' })).toEqual({ ok: false, error: 'Parameter "min" must be a number' });
    expect(resolveParams(t, { table: 'notes.md' })).toEqual({ ok: false, error: 'Parameter "table" must be a .db table' });
    expect(resolveParams(t, { table: 'Shop/Stock.db' })).toEqual({ ok: true, values: { table: 'Shop/Stock.db', min: 20 } });
  });

  it('插件手册里的示例(db_changed + row_added + 整串 number 参数进 max_per_day)能解析、能建出规则', async () => {
    await writeTpl('new-order', {
      formatVersion: 1,
      name: { zh: '新订单提醒', en: 'Remind me of new orders' },
      description: { zh: '订单表新增一行时提醒', en: 'Notify when a row is added to the order table' },
      params: [
        { key: 'table', type: 'db', name: { zh: '订单表', en: 'Order table' } },
        { key: 'perDay', type: 'number', name: { zh: '每天至多', en: 'At most per day' }, default: 20 },
      ],
      rule: {
        cond_type: 'db_changed', path: '{{param.table}}', event: 'row_added', max_per_day: '{{param.perDay}}',
        actions: [{ type: 'notify', title: '新订单', body: '{{row.客户}}:{{row.数量}} 件' }],
      },
    });
    const [t] = await listed();
    expect(t.invalid).toBeUndefined();
    expect(t.needsReview).toBe(false);
    const p = resolveParams(t, { table: 'Shop/Orders.db' });
    expect(p).toEqual({ ok: true, values: { table: 'Shop/Orders.db', perDay: 20 } });
    if (!p.ok) return;
    const b = buildTemplateRule(PLUGIN, t, p.values, 'en', { ...env, vaultPath: '/vault' });
    expect(b.ok, JSON.stringify(b)).toBe(true);
    if (!b.ok) return;
    expect(b.value.desc).toBe('Remind me of new orders');
    expect(b.value.maxPerDay).toBe(20);
    expect(b.value.cond).toMatchObject({ type: 'db_changed', path: 'Shop/Orders.db', event: 'row_added' });
    expect(b.value.actions).toEqual([{ type: 'notify', title: '新订单', body: '{{row.客户}}:{{row.数量}} 件' }]);
  });

  it('tool_call 只许本插件声明了 automationSafe 的工具', async () => {
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'tool_call', tool: 'run_bash', args: {} }] } }));
    const [t] = await listed();
    const b = buildTemplateRule(PLUGIN, t, { table: 'Shop/Stock.db', min: 1 }, 'en', env);
    expect(!b.ok && b.error).toMatch(/not an automation-safe tool of this plugin/);
  });
});

describe('模板同步', () => {
  it('★ 没 edited 的实例跟上新版:内容按存的参数重建、rev 更新,启停不动;再跑一次不写', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db', min: 5 });
    await seed([{ ...(await rule()), enabled: false, disabledBy: 'user' }]);
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'notify', title: 'v2 {{param.min}} {{row.name}}' }] } }));
    const newRev = (await listed())[0].rev;
    expect(await syncPluginTemplates(PLUGIN, env)).toEqual([ID]);
    const cur = await rule();
    expect([(cur.cond as any).interval, cur.actions, cur.origin?.rev, cur.origin?.params, cur.enabled, cur.disabledBy])
      .toEqual(['2h', [{ type: 'notify', title: 'v2 5 {{row.name}}' }], newRev, { table: 'Shop/Stock.db', min: 5 }, false, 'user']);
    const { triggersFile } = await tri();
    const before = await fs.stat(triggersFile());
    expect(await syncPluginTemplates(PLUGIN, env)).toEqual([]);
    expect((await fs.stat(triggersFile())).mtimeMs).toBe(before.mtimeMs);
  });

  it('★ edited 的不动,列表里 updateAvailable', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    await seed([{ ...(await rule()), desc: 'My wording', edited: true }]);
    const before = await rawRules();
    await writeTpl('low-stock', tpl({ description: { zh: '新版', en: 'New' } }));
    expect(await syncPluginTemplates(PLUGIN, env)).toEqual([]);
    expect(await rawRules()).toBe(before);
    const item = templateListItem((await listed())[0], PLUGIN, JSON.parse(before));
    expect(item.instance).toEqual({ id: ID, enabled: true, edited: true, updateAvailable: true });
  });

  it('★ 不变量 2:参数对不上新模板 / 新版要人看过 / 模板变无效 / 模板没了 / 目录读不出 —— 都不删不改不关', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    const before = await rawRules();
    const variants: Array<() => Promise<void>> = [
      () => writeTpl('low-stock', tpl({ params: [...tpl().params, { key: 'owner', type: 'text', name: { zh: '负责人', en: 'Owner' } }] })),
      () => writeTpl('low-stock', tpl({ params: [], rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: 'x' }] } })),
      () => writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: '{{param.table}}' }] } })),
      () => writeTpl('low-stock', tpl({ formatVersion: 2 })),
      () => writeTpl('low-stock', '{ nope'),
      () => fs.rm(path.join(pluginDir, 'automations', 'low-stock.json')),
      async () => { await writeTpl('low-stock', tpl({ description: { zh: 'v3', en: 'v3' } })); await fs.chmod(path.join(pluginDir, 'automations'), 0o000); },
    ];
    for (const [i, change] of variants.entries()) {
      await change();
      expect(await syncPluginTemplates(PLUGIN, env), `variant ${i}`).toEqual([]);
      expect(await rawRules(), `variant ${i}`).toBe(before);
      await fs.chmod(path.join(pluginDir, 'automations'), 0o755).catch(() => {});
    }
  });

  it('★ 不变量 1:规则文件解析不了 → 同步与重置都抛错,不写、不改名', async () => {
    await writeTpl('low-stock', tpl());
    const { triggersFile } = await tri();
    await fs.mkdir(path.dirname(triggersFile()), { recursive: true });
    await fs.writeFile(triggersFile(), '[{"id":', 'utf8');
    await expect(syncPluginTemplates(PLUGIN, env)).rejects.toThrow();
    await expect(resetTemplateInstance(PLUGIN, 'low-stock', env)).rejects.toThrow();
    expect(await fs.readFile(triggersFile(), 'utf8')).toBe('[{"id":');
    expect((await fs.readdir(path.dirname(triggersFile()))).some((n) => n.includes('.bad-'))).toBe(false);
  });
});

describe('重置', () => {
  it('按存的参数用当前模板重建、清 edited、rev 更新,启停不动;desc 沿用实例原来的语言', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db', min: 7 }, 'en');
    await seed([{ ...(await rule()), desc: 'Mine', cooldownHours: 5, edited: true, enabled: false }]);
    await writeTpl('low-stock', tpl({ name: { zh: '库存告急', en: 'Stock is low' } }));
    const r = await resetTemplateInstance(PLUGIN, 'low-stock', env);
    expect(r.ok).toBe(true);
    const cur = await rule();
    expect([cur.desc, cur.edited, cur.enabled, cur.origin?.rev, cur.origin?.params]).toEqual(['Stock is low', undefined, false, (await listed())[0].rev, { table: 'Shop/Stock.db', min: 7 }]);
  });

  it('要人看过的模板:不写,交回 draft', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    const before = await rawRules();
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'send_message', agentSlug: 'helper', delivery: 'inbox', source: 'fixed', body: '{{param.table}}' }] } }));
    const r = await resetTemplateInstance(PLUGIN, 'low-stock', env);
    expect(!r.ok && r.error).toBe('needs-review');
    expect(!r.ok && (r.draft as any).actions[0].body).toBe('Shop/Stock.db');
    expect(await rawRules()).toBe(before);
  });
});
