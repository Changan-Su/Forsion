/**
 * 插件随包自动化模板:格式校验、参数代入、同步、重置、启用。规则落盘走真 TANGU_HOME,模板走真目录;
 * 引擎插件那一半(目录 + automationSafe 工具 + provider 归属)用 setTemplateEngineHost 注入。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { MuseTrigger } from '../services/museTriggers.js';
import {
  buildTemplateRule, enableTemplate, listPluginTemplates, pluginAutomationSafeTools, pluginOwnsProvider, ruleOwnsProvider, resetTemplateInstance, resolveParams,
  setTemplateEngineHost, substituteParams, syncPluginTemplates, templateListItem, templateRev, type TemplateEnv,
} from './automationTemplates.js';

let root = '';
let pluginDir = '';
const PLUGIN = 'demo-shop';
const ID = `plugin:${PLUGIN}:low-stock`;
const VAULT_A = '/vault-a';
const env: TemplateEnv = { vaultPath: VAULT_A, toolOk: (plugin, tool) => plugin === PLUGIN && tool === 'demo_restock' };
const defaultHost = () => setTemplateEngineHost({
  plugins: () => [{ id: PLUGIN, dir: pluginDir }],
  automationSafeTools: (ids) => (ids.includes(PLUGIN) ? ['demo_restock'] : []),
  providerPlugin: (pid) => ({ 'demo-provider': PLUGIN, 'other-provider': 'other-plugin' } as Record<string, string>)[pid],
});

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-templates-'));
  process.env.TANGU_HOME = path.join(root, 'home');
  process.env.TANGU_PLUGINS_DIR = path.join(root, 'engine-plugins'); // 界面插件包不扫(单测各自注入)
  pluginDir = path.join(root, 'engine-plugins', PLUGIN);
  defaultHost();
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
  delete process.env.TANGU_PLUGINS_DIR;
});
beforeEach(async () => {
  vi.restoreAllMocks();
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
/** 监听库表的模板(库绑定、监听列预检用)。 */
const dbTpl = (over: Record<string, unknown> = {}) => tpl({
  params: [{ key: 'table', type: 'db', name: { zh: '表', en: 'Table' } }],
  rule: { cond_type: 'db_changed', path: '{{param.table}}', event: 'row_added', actions: [{ type: 'notify', title: 'New row' }] },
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
/** 走真「启用」那条路建一条实例。 */
async function enable(params: Record<string, unknown>, locale: 'zh' | 'en' = 'zh', e: TemplateEnv = env, key = 'low-stock'): Promise<MuseTrigger> {
  const r = await enableTemplate(PLUGIN, key, params, locale, e);
  if (!r.ok) throw new Error(`${r.error} ${r.detail ?? ''}`);
  return r.trigger;
}
/** readdir 读目录这一下确定地失败(不靠 chmod:root 下照样读得动)。 */
function failReaddirOnce(): void {
  vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' }));
}
/** 把 env 的监听列预检卡在一道门上,返回放行函数(造「快照之后、提交之前」的交错)。 */
function gatedEnv(): { env: TemplateEnv; entered: Promise<void>; release: () => void } {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const enteredP = new Promise<void>((r) => { entered = r; });
  return { env: { ...env, precheck: async () => { entered(); await gate; return null; } }, entered: enteredP, release };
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
    await writeTpl('sets-observe', tpl({ rule: { observe: true, cond_type: 'every', interval: '1h' } }));
    await writeTpl('no-en', tpl({ name: { zh: '只有中文' } }));
    await writeTpl('huge', tpl({ description: { zh: 'x', en: 'y' }, pad: 'x'.repeat(33 * 1024) }));
    await writeTpl('Bad_Key', tpl());
    await writeTpl('null-params', tpl({ params: null }));
    await writeTpl('number-key', tpl({ params: [{ key: 7, type: 'text', name: { zh: '七', en: 'Seven' } }] }));
    await writeTpl('no-cond', tpl({ rule: { interval: '1h', actions: [{ type: 'notify', title: 'x' }] } }));
    const byKey = Object.fromEntries((await listed()).map((t) => [t.key, t.invalid]));
    expect(byKey.v2).toMatch(/formatVersion/);
    expect(byKey.broken).toMatch(/JSON/);
    expect(byKey.undeclared).toMatch(/undeclared parameter "\{\{param\.nope\}\}"/);
    expect(byKey['sets-desc']).toMatch(/desc/);
    expect(byKey['sets-observe']).toMatch(/observe/);
    expect(byKey['no-en']).toMatch(/name/);
    expect(byKey.huge).toMatch(/32 KB/);
    expect(byKey.Bad_Key).toMatch(/File name/);
    expect(byKey['null-params']).toMatch(/params must be a list/);
    expect(byKey['number-key']).toMatch(/Invalid param key: 7/);
    expect(byKey['no-cond']).toMatch(/rule is invalid/);
  });

  it('★ 评审 1:决定权限和形状的字段(cond_type / agent_slug / actions[].type)不许用参数;agent_slug 不是字符串也算要人看过', async () => {
    const kind = [{ key: 'kind', type: 'text', name: { zh: '类型', en: 'Kind' }, default: 'notify' }];
    await writeTpl('dyn-type', tpl({ params: kind, rule: { cond_type: 'every', interval: '1h', actions: [{ type: '{{param.kind}}', title: 'x', agentSlug: 'helper', prompt: 'p' }] } }));
    await writeTpl('dyn-cond', tpl({ params: kind, rule: { cond_type: '{{param.kind}}', interval: '1h' } }));
    await writeTpl('dyn-agent', tpl({ params: [{ key: 'who', type: 'agent', name: { zh: '谁', en: 'Who' }, default: 'helper' }], rule: { cond_type: 'every', interval: '1h', agent_slug: '{{param.who}}', prompt: 'p' } }));
    await writeTpl('num-agent', tpl({ params: [], rule: { cond_type: 'every', interval: '1h', agent_slug: 7, prompt: 'p' } }));
    const byKey = Object.fromEntries((await listed()).map((t) => [t.key, t]));
    expect(byKey['dyn-type'].invalid).toMatch(/actions\[\]\.type must not use a parameter/);
    expect(byKey['dyn-cond'].invalid).toMatch(/cond_type must not use a parameter/);
    expect(byKey['dyn-agent'].invalid).toMatch(/agent_slug must not use a parameter/);
    expect(byKey['num-agent'].needsReview).toBe(true);
    // 启用:按代入、归一后的最终规则判,要人看过 → 不建,回草稿
    const r = await enableTemplate(PLUGIN, 'num-agent', {}, 'en', env);
    expect(!r.ok && r.error).toBe('needs-review');
    await expect(rawRules()).rejects.toThrow(); // 没写出规则文件
  });

  it('★ 评审 21:名额只数有效模板,排在前面的坏文件不挤掉后面的有效模板;多出来的有效模板记无效', async () => {
    for (const k of ['a-bad', 'a-bad2', 'a-bad3']) await writeTpl(k, '{ broken');
    for (let i = 0; i < 16; i++) await writeTpl(`t${String(i).padStart(2, '0')}`, tpl());
    let all = await listed();
    expect(all.filter((t) => !t.invalid)).toHaveLength(16);
    await writeTpl('t16', tpl());
    all = await listed();
    expect(all.filter((t) => !t.invalid)).toHaveLength(16);
    expect(all.find((t) => t.key === 't16')?.invalid).toMatch(/at most 16/);
  });

  it('★ 列表时的规则校验不拿占位值误判:没默认值的参数填 time / interval / datetime / path 的模板不算无效,开启时按真值校验', async () => {
    const one = (key: string, type: string) => [{ key, type, name: { zh: '值', en: 'Value' } }];
    const note = [{ type: 'notify', title: 'Hi' }];
    await writeTpl('daily', tpl({ params: one('when', 'text'), rule: { cond_type: 'daily_at', time: '{{param.when}}', actions: note } }));
    await writeTpl('gap', tpl({ params: one('gap', 'text'), rule: { cond_type: 'every', interval: '{{param.gap}}', actions: note } }));
    await writeTpl('once', tpl({ params: one('at', 'text'), rule: { cond_type: 'at', datetime: '{{param.at}}', actions: note } }));
    await writeTpl('grow', tpl({ params: one('doc', 'file'), rule: { cond_type: 'file_chars_gte', path: '{{param.doc}}', n: 100, actions: note } }));
    const all = await listed();
    expect(all.map((t) => [t.key, t.invalid ?? null])).toEqual([['daily', null], ['gap', null], ['grow', null], ['once', null]]);
    expect((await enableTemplate(PLUGIN, 'daily', { when: '09:00' }, 'en', env)).ok).toBe(true);
    const bad = await enableTemplate(PLUGIN, 'gap', { gap: 'whenever' }, 'en', env);
    expect(!bad.ok && [bad.status, bad.error]).toEqual([400, 'invalid-rule']);
  });

  it('没有 automations/ = 没有模板;读不出来 = 不知道(ok:false;不靠 chmod)', async () => {
    await fs.rm(path.join(pluginDir, 'automations'), { recursive: true });
    expect(await listPluginTemplates(PLUGIN)).toEqual({ ok: true, templates: [] });
    await writeTpl('low-stock', tpl());
    failReaddirOnce();
    expect((await listPluginTemplates(PLUGIN)).ok).toBe(false);
  });

  it('★ 评审 3:界面插件包认包里内嵌的引擎插件;同 id 的无关独立引擎插件不并进来;provider 归属按名下引擎插件判', async () => {
    const bundle = path.join(root, 'bundles', 'demo-ui');
    await fs.mkdir(bundle, { recursive: true });
    await fs.writeFile(path.join(bundle, 'manifest.json'), JSON.stringify({ id: 'demo-ui', name: 'Demo UI' }));
    await writeTpl('hello', tpl(), bundle);
    const stray = path.join(root, 'stray-engine');
    await writeTpl('stray', tpl(), stray);
    const saved = process.env.TANGU_PLUGINS_DIR;
    delete process.env.TANGU_PLUGINS_DIR;
    process.env.TANGU_BUNDLE_DIRS = JSON.stringify([bundle]);
    setTemplateEngineHost({
      plugins: () => [
        { id: 'demo-ui-engine', dir: path.join(bundle, 'tangu-plugins', 'engine'), bundleDir: bundle },
        { id: 'demo-ui', dir: stray }, // 独立装的、恰好同 id 的引擎插件
      ],
      automationSafeTools: (ids) => ids.flatMap((i) => (i === 'demo-ui-engine' ? ['ui_tool'] : i === 'demo-ui' ? ['stray_tool'] : [])),
      providerPlugin: (pid) => ({ 'ui-provider': 'demo-ui-engine', 'stray-provider': 'demo-ui' } as Record<string, string>)[pid],
    });
    try {
      const r = await listPluginTemplates('demo-ui');
      expect(r.ok && r.templates.map((t) => t.key)).toEqual(['hello']);
      expect(pluginAutomationSafeTools('demo-ui')).toEqual(['ui_tool']);
      expect(pluginAutomationSafeTools('someone-else')).toEqual([]);
      expect([pluginOwnsProvider('demo-ui', 'ui-provider'), pluginOwnsProvider('demo-ui', 'stray-provider'), pluginOwnsProvider('demo-ui', undefined)]).toEqual([true, false, false]);
      // 执行期:模板来源的规则仍只认包里的引擎;没有来源的 plugin:demo-ui: 规则也认同 id 引擎插件自己的(它经 SDK 存的就在这个前缀下)
      const tplRule = { id: 'plugin:demo-ui:hello', origin: { kind: 'plugin-template' as const, plugin: 'demo-ui', key: 'hello', rev: 'r' } };
      const sdkRule = { id: 'plugin:demo-ui:restock' };
      expect([ruleOwnsProvider(tplRule, 'ui-provider'), ruleOwnsProvider(tplRule, 'stray-provider')]).toEqual([true, false]);
      expect([ruleOwnsProvider(sdkRule, 'ui-provider'), ruleOwnsProvider(sdkRule, 'stray-provider'), ruleOwnsProvider(sdkRule, 'other-provider')]).toEqual([true, true, false]);
      expect(ruleOwnsProvider({ id: 'w-abc123' }, 'stray-provider')).toBe(false);
    } finally {
      delete process.env.TANGU_BUNDLE_DIRS;
      process.env.TANGU_PLUGINS_DIR = saved;
      defaultHost();
    }
    expect([pluginOwnsProvider(PLUGIN, 'demo-provider'), pluginOwnsProvider(PLUGIN, 'other-provider')]).toEqual([true, false]);
  });

  it('★ 评审 22:插件手册与 skill 里的 JSON 示例原样能解析、能建出规则', async () => {
    const docs = [
      ['skills/forsion-plugin/references/tangu-host-apis.md', '随包自动化模板'],
      ['../docs/customization/plugin-development.md', '## 随包自动化模板'],
      ['../docs/customization/plugin-development.en.md', '## Bundled automation templates'],
    ];
    for (const [file, heading] of docs) {
      const text = await fs.readFile(path.resolve(file), 'utf8');
      const from = text.indexOf(heading);
      expect(from, file).toBeGreaterThan(-1);
      const block = /```json\n([\s\S]*?)\n```/.exec(text.slice(from));
      expect(block, file).toBeTruthy();
      await writeTpl('new-order', block![1]);
      const [t] = await listed();
      expect(t.invalid, file).toBeUndefined();
      const p = resolveParams(t, { table: 'Shop/Orders.db' });
      expect(p.ok, file).toBe(true);
      if (!p.ok) continue;
      const b = buildTemplateRule(PLUGIN, t, p.values, 'en', env);
      expect(b.ok, `${file} ${JSON.stringify(b)}`).toBe(true);
      if (b.ok) expect([b.value.maxPerDay, (b.value.cond as { path?: string }).path]).toEqual([20, 'Shop/Orders.db']);
    }
  });
});

describe('参数代入', () => {
  it('★ 不变量 5:{{row.x}} 等运行时占位符原样保留;整串 number 占位符换成数字;对象键不动', () => {
    const out = substituteParams(tpl().rule, { table: 'Shop/Stock.db', min: 20 }, { table: 'db', min: 'number' }) as any;
    expect(out.actions[0]).toEqual({ type: 'notify', title: '{{row.name}} 低于 20', body: 'table Shop/Stock.db · {{ row.qty }} · 20' });
    expect(out.actions[1].args).toEqual({ qty: 20, table: 'Shop/Stock.db', '{{param.min}}': 'key stays' });
  });

  it('★ 评审 19:`__proto__` 键按自有键复制,不改原型', () => {
    const src = JSON.parse('{"args":{"__proto__":{"polluted":"{{param.a}}"},"x":1}}');
    const out = substituteParams(src, { a: 'A' }, { a: 'text' }) as any;
    expect(Object.hasOwn(out.args, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(out.args)).toBe(Object.prototype);
    expect(out.args.polluted).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(out.args, '__proto__')?.value).toEqual({ polluted: 'A' });
  });

  it('★ 评审 19:代入后字段超长 → 报错,不截断', async () => {
    await writeTpl('low-stock', tpl({ params: [{ key: 'note', type: 'text', name: { zh: '备注', en: 'Note' } }], rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'notify', title: '{{param.note}} {{row.name}}' }] } }));
    const [t] = await listed();
    const b = buildTemplateRule(PLUGIN, t, { note: 'x'.repeat(199) }, 'en', env);
    expect(!b.ok && b.error).toMatch(/"actions\[0\]\.title" is too long/);
    expect(buildTemplateRule(PLUGIN, t, { note: 'short' }, 'en', env).ok).toBe(true);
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

  it('tool_call 只许本插件声明了 automationSafe 的工具', async () => {
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'tool_call', tool: 'run_bash', args: {} }] } }));
    const [t] = await listed();
    const b = buildTemplateRule(PLUGIN, t, { table: 'Shop/Stock.db', min: 1 }, 'en', env);
    expect(!b.ok && b.error).toMatch(/not an automation-safe tool of this plugin/);
  });
});

describe('启用', () => {
  it('建出 plugin:<插件>:<key> 实例,origin 记参数、参数类型和当时的库;再启用 409', async () => {
    await writeTpl('low-stock', tpl());
    const t = await enable({ table: 'Shop/Stock.db' });
    expect([t.id, t.enabled, t.origin]).toEqual([ID, true, { kind: 'plugin-template', plugin: PLUGIN, key: 'low-stock', rev: (await listed())[0].rev, params: { table: 'Shop/Stock.db', min: 20 }, paramTypes: { table: 'db', min: 'number' }, vault: VAULT_A }]);
    const again = await enableTemplate(PLUGIN, 'low-stock', { table: 'Shop/Stock.db' }, 'zh', env);
    expect(!again.ok && again.status).toBe(409);
  });

  it('★ 一份模板只一条实例:要人看过的模板已有(w-)实例时先报 409,不再交草稿', async () => {
    await writeTpl('ask', tpl({ params: [], rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'check' }] } }));
    const first = await enableTemplate(PLUGIN, 'ask', {}, 'en', env);
    expect(!first.ok && first.error).toBe('needs-review');
    expect(!first.ok && first.draft && 'id' in first.draft).toBe(false); // 存成普通 w- 规则,不是 plugin: id
    const { upsertTrigger, validateTriggerInput } = await tri();
    const v = validateTriggerInput({ ...(first as any).draft, enabled: true }, { allowToolCall: false });
    if (!v.ok) throw new Error(v.error);
    await upsertTrigger(v.value, undefined, { actor: 'user', origin: (first as any).draft.origin });
    const second = await enableTemplate(PLUGIN, 'ask', {}, 'en', env);
    expect(!second.ok && [second.status, second.error]).toEqual([409, 'instance-exists']);
  });

  it('★ 评审 14:监听列预检不过 → 不建', async () => {
    await writeTpl('rows', dbTpl());
    const r = await enableTemplate(PLUGIN, 'rows', { table: 'Shop/Orders.db' }, 'en', { ...env, precheck: async () => 'Column is a formula' });
    expect(!r.ok && [r.status, r.detail]).toEqual([400, 'Column is a formula']);
    await expect(rawRules()).rejects.toThrow();
  });
});

describe('模板同步', () => {
  it('★ 没 edited 的实例跟上新版:内容按存的参数重建、rev 更新,启停不动;再跑一次不写', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db', min: 5 });
    await seed([{ ...(await rule()), enabled: false, disabledBy: 'user' }]);
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'notify', title: 'v2 {{param.min}} {{row.name}}' }] } }));
    const newRev = (await listed())[0].rev;
    expect((await syncPluginTemplates(PLUGIN, env)).changed.map((t) => t.id)).toEqual([ID]);
    const cur = await rule();
    expect([(cur.cond as any).interval, cur.actions, cur.origin?.rev, cur.origin?.params, cur.enabled, cur.disabledBy])
      .toEqual(['2h', [{ type: 'notify', title: 'v2 5 {{row.name}}' }], newRev, { table: 'Shop/Stock.db', min: 5 }, false, 'user']);
    const { triggersFile } = await tri();
    const before = await fs.stat(triggersFile());
    expect((await syncPluginTemplates(PLUGIN, env)).changed).toEqual([]);
    expect((await fs.stat(triggersFile())).mtimeMs).toBe(before.mtimeMs);
  });

  it('★ edited 的不动,列表里 updateAvailable', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    await seed([{ ...(await rule()), desc: 'My wording', edited: true }]);
    const before = await rawRules();
    await writeTpl('low-stock', tpl({ description: { zh: '新版', en: 'New' } }));
    expect((await syncPluginTemplates(PLUGIN, env)).changed).toEqual([]);
    expect(await rawRules()).toBe(before);
    const item = templateListItem((await listed())[0], PLUGIN, JSON.parse(before));
    expect(item.instance).toEqual({ id: ID, enabled: true, edited: true, pausedByPlugin: false, updateAvailable: true });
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
      async () => { await writeTpl('low-stock', tpl({ description: { zh: 'v3', en: 'v3' } })); failReaddirOnce(); },
    ];
    for (const [i, change] of variants.entries()) {
      await change();
      expect((await syncPluginTemplates(PLUGIN, env)).changed, `variant ${i}`).toEqual([]);
      expect(await rawRules(), `variant ${i}`).toBe(before);
    }
  });

  it('★ 评审 15:新版加了带默认值的参数、或同名参数换了类型 → 不自动跟,列表 updateAvailable + 原因', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    const before = await rawRules();
    const added = tpl({ params: [...tpl().params, { key: 'log', type: 'db', name: { zh: '日志表', en: 'Log table' }, default: 'Shop/Log.db' }] });
    const retyped = tpl({ params: [{ key: 'table', type: 'text', name: { zh: '表', en: 'Table' } }, tpl().params[1]] });
    for (const [body, reason] of [[added, /adds parameter "log"/], [retyped, /"table" changed type/]] as const) {
      await writeTpl('low-stock', body);
      const r = await syncPluginTemplates(PLUGIN, env);
      expect(r.changed).toEqual([]);
      expect(r.blocked[ID]).toMatch(reason);
      expect(await rawRules()).toBe(before);
      const item = templateListItem(r.templates![0], PLUGIN, r.rules!, r.blocked);
      expect(item.instance?.updateAvailable).toBe(true);
      expect(item.instance?.updateBlocked).toMatch(reason);
    }
  });

  it('★ 评审 6:重建用实例自己的库(两库同名表不改绑);没开库时不重建', async () => {
    await writeTpl('rows', dbTpl());
    await enable({ table: 'Shop/Orders.db' }, 'en', env, 'rows');
    const id = `plugin:${PLUGIN}:rows`;
    expect(((await rule(id)).cond as any).vault).toBe(VAULT_A);
    await writeTpl('rows', dbTpl({ description: { zh: '新描述', en: 'New wording' } }));
    // 当前库换成 B(里面也有一张 Shop/Orders.db):同步后仍监听 A
    expect((await syncPluginTemplates(PLUGIN, { ...env, vaultPath: '/vault-b' })).changed.map((t) => t.id)).toEqual([id]);
    const cur = await rule(id);
    expect([(cur.cond as any).vault, cur.origin?.vault, cur.origin?.rev]).toEqual([VAULT_A, VAULT_A, (await listed())[0].rev]);
    // 没开库:不重建
    await writeTpl('rows', dbTpl({ description: { zh: '第三版', en: 'Third' } }));
    const before = await rawRules();
    const r = await syncPluginTemplates(PLUGIN, { toolOk: env.toolOk });
    expect([r.changed, r.blocked[id]]).toEqual([[], 'No library is open']);
    expect(await rawRules()).toBe(before);
  });

  it('★ 评审 14:同步写盘前跑监听列预检,不过就不写', async () => {
    await writeTpl('rows', dbTpl());
    await enable({ table: 'Shop/Orders.db' }, 'en', env, 'rows');
    await writeTpl('rows', dbTpl({ rule: { cond_type: 'db_changed', path: '{{param.table}}', event: 'cell_changed', column_id: 'total', actions: [{ type: 'notify', title: 'Changed' }] } }));
    const before = await rawRules();
    const r = await syncPluginTemplates(PLUGIN, { ...env, precheck: async () => 'Column "total" is a formula column' });
    expect([r.changed, r.blocked[`plugin:${PLUGIN}:rows`]]).toEqual([[], 'Column "total" is a formula column']);
    expect(await rawRules()).toBe(before);
  });

  it('★ 评审 13:同一插件的两次同步串行,慢的那次不会把新版回滚成旧版', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '2h', actions: [{ type: 'notify', title: 'v2' }] } }));
    const g = gatedEnv();
    const slow = syncPluginTemplates(PLUGIN, g.env); // 读到 v2,卡在预检
    await g.entered;
    await writeTpl('low-stock', tpl({ rule: { cond_type: 'every', interval: '3h', actions: [{ type: 'notify', title: 'v3' }] } }));
    const fast = syncPluginTemplates(PLUGIN, env); // 排在 slow 后面
    g.release();
    const slowResult = await slow;
    expect(slowResult.changed).toEqual([]); // 提交前发现模板已换成 v3:v2 不落盘
    await fast;
    const cur = await rule();
    expect([(cur.cond as any).interval, cur.origin?.rev]).toEqual(['3h', (await listed())[0].rev]);
  });

  it('★ 不变量 1:规则文件解析不了 → 同步与重置都抛错,不写、不改名', async () => {
    await writeTpl('low-stock', tpl());
    const { triggersFile } = await tri();
    await fs.mkdir(path.dirname(triggersFile()), { recursive: true });
    await fs.writeFile(triggersFile(), '[{"id":', 'utf8');
    await expect(syncPluginTemplates(PLUGIN, env)).rejects.toThrow();
    await expect(resetTemplateInstance(PLUGIN, 'low-stock', env)).rejects.toThrow();
    await expect(enableTemplate(PLUGIN, 'low-stock', { table: 'Shop/Stock.db' }, 'en', env)).rejects.toThrow();
    expect(await fs.readFile(triggersFile(), 'utf8')).toBe('[{"id":');
    expect((await fs.readdir(path.dirname(triggersFile()))).some((n) => n.includes('.bad-'))).toBe(false);
  });
});

describe('重置', () => {
  it('按存的参数用当前模板重建、清 edited、rev 更新,启停不动;desc 沿用实例原来的语言;返回的就是提交的那条', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db', min: 7 }, 'en');
    await seed([{ ...(await rule()), desc: 'Mine', cooldownHours: 5, edited: true, enabled: false }]);
    await writeTpl('low-stock', tpl({ name: { zh: '库存告急', en: 'Stock is low' } }));
    const r = await resetTemplateInstance(PLUGIN, 'low-stock', env);
    expect(r.ok).toBe(true);
    const cur = await rule();
    expect([cur.desc, cur.edited, cur.enabled, cur.origin?.rev, cur.origin?.params]).toEqual(['Stock is low', undefined, false, (await listed())[0].rev, { table: 'Shop/Stock.db', min: 7 }]);
    expect(r.ok && r.trigger).toEqual(cur);
  });

  it('★ 评审 7:重置期间用户存了内容 → 409,不盖用户刚存的', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    const g = gatedEnv();
    const pending = resetTemplateInstance(PLUGIN, 'low-stock', g.env);
    await g.entered;
    const { upsertTrigger } = await tri();
    const cur = await rule();
    const saved = await upsertTrigger({ desc: 'User wording', cond: cur.cond, prompt: cur.prompt, cooldownHours: cur.cooldownHours, agentSlug: cur.agentSlug, enabled: true, actions: cur.actions } as any, ID, { actor: 'user' });
    expect(saved.ok).toBe(true);
    g.release();
    const r = await pending;
    expect(!r.ok && r.status).toBe(409);
    expect([(await rule()).desc, (await rule()).edited]).toEqual(['User wording', true]);
  });

  it('要人看过的新版:plugin: 实例 409 不写;w- 实例交回带 expectedRev 的草稿,不写', async () => {
    await writeTpl('low-stock', tpl());
    await enable({ table: 'Shop/Stock.db' });
    const before = await rawRules();
    const review = tpl({ rule: { cond_type: 'every', interval: '1h', actions: [{ type: 'send_message', agentSlug: 'helper', delivery: 'inbox', source: 'fixed', body: '{{param.table}}' }] } });
    await writeTpl('low-stock', review);
    const r = await resetTemplateInstance(PLUGIN, 'low-stock', env);
    expect(!r.ok && r.status).toBe(409);
    expect(await rawRules()).toBe(before);
    // 同一模板改成 w- 实例(要人看过那条路存下的)
    const inst = JSON.parse(before)[0];
    await seed([{ ...inst, id: 'w-abc123' }]);
    const w = await resetTemplateInstance(PLUGIN, 'low-stock', env);
    expect(!w.ok && w.error).toBe('needs-review');
    const draft = !w.ok ? w.draft as any : {};
    expect([draft.id, draft.actions[0].body, draft.origin.rev, typeof draft.expectedRev]).toEqual(['w-abc123', 'Shop/Stock.db', (await listed())[0].rev, 'string']);
  });
});
