/**
 * 商店自动化条目(第 3 步):只读草稿(同一套模板校验 + requiresPlugins 工具归属)、origin.kind='market' 的形状与落盘、
 * 只读导出(去运行状态、去 cond.vault、本机值换参数位)。规则落盘走真 TANGU_HOME。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { MuseTrigger, ValidatedTrigger } from '../services/museTriggers.js';
import {
  draftMarketTemplate, exportRuleTemplate, marketTemplate, originForSave, parseOriginInput, ruleOwnerPlugin, setTemplateEngineHost, templateRev,
  type TemplateEnv,
} from './automationTemplates.js';

let root = '';
const PLUGIN = 'demo-shop';
const VAULT = '/vault-a';
const env: TemplateEnv = { vaultPath: VAULT, toolOk: (plugin, tool) => plugin === PLUGIN && tool === 'demo_restock' };
const SOURCE = { kind: 'market', itemId: 'item-0001', version: '1.0.0' };

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-market-auto-'));
  process.env.TANGU_HOME = path.join(root, 'home');
  process.env.TANGU_PLUGINS_DIR = path.join(root, 'engine-plugins');
  setTemplateEngineHost({
    plugins: () => [{ id: PLUGIN, dir: path.join(root, 'engine-plugins', PLUGIN) }],
    automationSafeTools: (ids) => (ids.includes(PLUGIN) ? ['demo_restock'] : []),
  });
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
  delete process.env.TANGU_PLUGINS_DIR;
});
beforeEach(async () => { await fs.rm(path.join(root, 'home'), { recursive: true, force: true }); });

const tri = () => import('../services/museTriggers.js');
const rulesExist = async (): Promise<boolean> => fs.stat((await tri()).triggersFile()).then(() => true, () => false);

const briefing = (over: Record<string, unknown> = {}) => ({
  formatVersion: 1,
  name: { zh: '每日晨报', en: 'Daily briefing' },
  description: { zh: '每天早上汇总', en: 'A summary every morning' },
  params: [
    { key: 'agent', type: 'agent', name: { zh: '用哪个 Agent', en: 'Agent' } },
    { key: 'at', type: 'text', name: { zh: '几点', en: 'Time' }, default: '08:30' },
  ],
  requiresPlugins: [{ id: PLUGIN, name: { zh: '示例商店', en: 'Demo shop' } }],
  rule: {
    cond_type: 'daily_at', time: '{{param.at}}',
    actions: [
      { type: 'agent_run', agentSlug: '{{param.agent}}', prompt: 'Summarize yesterday for me.' },
      { type: 'tool_call', tool: 'demo_restock', args: { qty: 3 } },
    ],
  },
  ...over,
});

describe('template-draft(商店条目只读草稿)', () => {
  it('同一套校验与代入:草稿带库、origin.kind=market、rev = 模板规范 JSON 指纹;不写规则文件', async () => {
    const t = briefing();
    const r = draftMarketTemplate(t, { agent: 'helper' }, SOURCE, 'zh', env);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.needsReview).toBe(true);
    expect(r.draft).toMatchObject({ desc: '每日晨报', cond_type: 'daily_at', time: '08:30', vault: VAULT });
    expect(r.draft).not.toHaveProperty('enabled'); // 不定启停:新加的由构建器按缺省开,换新版沿用原规则
    expect((r.draft.actions as Array<Record<string, unknown>>)[0]).toMatchObject({ type: 'agent_run', agentSlug: 'helper' });
    expect(r.draft.origin).toEqual({
      kind: 'market', itemId: 'item-0001', version: '1.0.0', rev: templateRev(t),
      params: { agent: 'helper', at: '08:30' }, paramTypes: { agent: 'agent', at: 'text' },
    });
    expect(await rulesExist()).toBe(false);
  });

  it('没填的参数不挡草稿:草稿里留占位符、缺的键随结果回去,origin.params 只记填了的;填了不合规的仍 400', () => {
    const r = draftMarketTemplate(briefing(), {}, SOURCE, 'en', env);
    expect(r).toMatchObject({ ok: true, missing: ['agent'] });
    if (!r.ok) return;
    expect((r.draft.actions as Array<Record<string, unknown>>)[0]).toMatchObject({ agentSlug: '{{param.agent}}' });
    expect(r.draft.origin).toMatchObject({ params: { at: '08:30' } });
    expect(draftMarketTemplate(briefing(), { agent: 'helper', at: 'x'.repeat(2000) }, SOURCE, 'en', env)).toMatchObject({ ok: false, status: 400 });
  });

  it('模板无效 / requiresPlugins 超额 / 来源不对 → 400', () => {
    expect(draftMarketTemplate(briefing({ formatVersion: 2 }), { agent: 'helper' }, SOURCE, 'en', env)).toMatchObject({ ok: false, status: 400, error: 'invalid-template' });
    const five = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, name: { zh: 'x', en: 'x' } }));
    expect(draftMarketTemplate(briefing({ requiresPlugins: five }), { agent: 'helper' }, SOURCE, 'en', env)).toMatchObject({ ok: false, error: 'invalid-template' });
    expect(draftMarketTemplate(briefing(), { agent: 'helper' }, { ...SOURCE, kind: 'plugin' }, 'en', env)).toMatchObject({ ok: false, error: 'bad-request' });
    expect(draftMarketTemplate(briefing(), { agent: 'helper' }, { ...SOURCE, itemId: '../x' }, 'en', env)).toMatchObject({ ok: false, error: 'bad-request' });
    expect(marketTemplate({ ...briefing(), pad: 'x'.repeat(33 * 1024) })).toMatchObject({ ok: false });
  });

  it('tool_call 只许 requiresPlugins 里那几个插件的 automationSafe 工具', () => {
    const r = draftMarketTemplate(briefing({ requiresPlugins: [{ id: 'other-plugin', name: { zh: '别家', en: 'Other' } }] }), { agent: 'helper' }, SOURCE, 'en', env);
    expect(r).toMatchObject({ ok: false, status: 400, error: 'invalid-rule' });
    if (!r.ok) expect(r.detail).toMatch(/demo_restock/);
    expect(draftMarketTemplate(briefing({ requiresPlugins: undefined }), { agent: 'helper' }, SOURCE, 'en', env)).toMatchObject({ ok: false, error: 'invalid-rule' });
  });
});

describe('origin.kind = market', () => {
  const origin = { kind: 'market', itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345', params: { agent: 'helper' }, paramTypes: { agent: 'agent' } };

  it('只认新建或 w- 规则;plugin: 规则拒;形状不对拒', () => {
    expect(parseOriginInput(origin, undefined)).toEqual({ ok: true, value: origin });
    expect(parseOriginInput(origin, 'w-abc123').ok).toBe(true);
    expect(parseOriginInput(origin, 'plugin:demo-shop:x').ok).toBe(false);
    expect(parseOriginInput(origin, 'custom-rule').ok).toBe(false); // 只认 w-
    expect(parseOriginInput({ ...origin, itemId: 'a b' }, undefined).ok).toBe(false);
    expect(parseOriginInput({ ...origin, rev: 'nope' }, undefined).ok).toBe(false);
    expect(parseOriginInput({ ...origin, paramTypes: { agent: 'shell' } }, undefined).ok).toBe(false);
    expect(parseOriginInput({ ...origin, params: { agent: { nested: 1 } } }, undefined).ok).toBe(false);
  });

  it('不归任何插件(不赋予权限),保存时原样记下、不记 edited', async () => {
    const parsed = parseOriginInput(origin, undefined);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(ruleOwnerPlugin({ id: 'w-abc123', origin: parsed.value })).toBeUndefined();
    const fo = await originForSave(parsed.value, { desc: 'x' } as ValidatedTrigger, env);
    expect(fo).toEqual({ ok: true, origin: parsed.value, edited: false });
  });

  it('保存时规则里还留着声明过的参数位 → 400 bad-params(构建器没挡住的字段也不许原样存下);别的 {{…}} 不管', async () => {
    const parsed = parseOriginInput({ ...origin, paramTypes: { agent: 'agent', topic: 'text' } }, undefined);
    if (!parsed.ok) throw new Error(parsed.error);
    const left = { desc: 'x', cond: { type: 'every', interval: '1h', only: { text: '{{param.topic}}' } } } as unknown as ValidatedTrigger;
    expect(await originForSave(parsed.value, left, env)).toMatchObject({ ok: false, status: 400, code: 'bad-params' });
    const other = { desc: '{{param.nope}} {{date}}', cond: { type: 'every', interval: '1h' } } as unknown as ValidatedTrigger;
    expect(await originForSave(parsed.value, other, env)).toMatchObject({ ok: true });
  });

  it('落盘:新建带 origin;同一条目再建 → instance-exists;带 expectedRev 换成新版只换 origin', async () => {
    const { upsertTrigger, validateTriggerInput, triggerRev, loadTriggersStrict } = await tri();
    const v = validateTriggerInput({ desc: 'Daily briefing', cond_type: 'daily_at', time: '08:30', actions: [{ type: 'notify', title: 'hi' }] }, { allowToolCall: true });
    if (!v.ok) throw new Error(v.error);
    const o = parseOriginInput(origin, undefined);
    if (!o.ok) throw new Error(o.error);
    const a = await upsertTrigger(v.value, undefined, { actor: 'user', origin: o.value });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.trigger.id).toMatch(/^w-/);
    expect(a.trigger.origin).toEqual(origin);
    expect(a.trigger.edited).toBeUndefined();
    expect(await upsertTrigger(v.value, undefined, { actor: 'user', origin: o.value })).toMatchObject({ ok: false, error: 'instance-exists' });
    const next = { ...o.value, version: '1.1.0', rev: '0123456789ab' };
    const b = await upsertTrigger(v.value, a.trigger.id, { actor: 'user', origin: next, expectedRev: triggerRev(a.trigger) });
    expect(b.ok).toBe(true);
    const stored = (await loadTriggersStrict()).find((t) => t.id === a.trigger.id);
    expect(stored?.origin).toEqual(next);
    expect(stored?.edited).toBeUndefined();
  });

  it('锁内:market 来源落在非 w- id 上被拒(解析之外的最后一道)', async () => {
    const { upsertTrigger, validateTriggerInput } = await tri();
    const v = validateTriggerInput({ desc: 'x', cond_type: 'daily_at', time: '08:30', actions: [{ type: 'notify', title: 'hi' }] }, { allowToolCall: true });
    if (!v.ok) throw new Error(v.error);
    const o = parseOriginInput(origin, undefined);
    if (!o.ok) throw new Error(o.error);
    expect(await upsertTrigger(v.value, 'custom-rule', { actor: 'user', origin: o.value })).toMatchObject({ ok: false });
    expect(await rulesExist()).toBe(false);
  });
});

describe('export(发布到商店)', () => {
  const stored = (over: Partial<MuseTrigger> = {}): MuseTrigger => ({
    id: 'w-abc123', desc: 'New order follow-up', enabled: true, createdAt: '2026-12-01T00:00:00.000Z', lastFiredAt: '2026-12-18T08:30:00.000Z',
    cond: { type: 'db_changed', path: 'Orders/Orders.db', vault: VAULT, event: 'row_added' },
    cooldownHours: 0,
    actions: [
      { type: 'agent_run', agentSlug: 'helper', prompt: 'Check the new order {{row.id}}.' },
      { type: 'send_message', agentSlug: 'helper', delivery: 'inbox', source: 'fixed', body: 'New order' },
      { type: 'db_row_add', path: 'Orders/Log.db', cells: { note: '{{row.id}}' } },
      { type: 'tool_call', tool: 'demo_restock', args: { qty: 3, file: '/Users/someone/Notes/a.md' } },
    ],
    firedDay: { day: '2026-12-18', n: 2 }, disabledReason: 'x', disabledBy: 'user', observe: true, observeSince: '2026-12-01', observeBy: 'muse',
    observeReportedAt: '2026-12-08', origin: { kind: 'market', itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345' }, edited: true, pausedByPlugin: true,
    ...over,
  } as MuseTrigger);

  it('不带运行状态与 vault;本机值换成参数位(同值同参数),参数表与 replaced 对得上;能原样当商店模板用', () => {
    const r = exportRuleTemplate(stored());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = JSON.stringify(r.template);
    for (const k of ['lastFiredAt', 'firedDay', 'disabledReason', 'disabledBy', 'observe', 'origin', 'edited', 'pausedByPlugin', 'vault', 'createdAt', 'w-abc123', 'enabled', 'helper', '/Users/someone', 'Orders/Orders.db']) {
      expect(text).not.toContain(k);
    }
    expect(r.template).toMatchObject({ formatVersion: 1, name: { zh: 'New order follow-up', en: 'New order follow-up' }, requiresPlugins: [{ id: PLUGIN }] });
    const rule = r.template.rule as Record<string, unknown>;
    expect(rule).toMatchObject({ cond_type: 'db_changed', path: '{{param.path}}', event: 'row_added' });
    const actions = rule.actions as Array<Record<string, unknown>>;
    expect(actions[0].agentSlug).toBe('{{param.agent}}');
    expect(actions[1].agentSlug).toBe('{{param.agent}}');
    expect(actions[0].prompt).toBe('Check the new order {{row.id}}.');
    expect(actions[2].path).toBe('{{param.path2}}');
    expect(actions[3]).toEqual({ type: 'tool_call', tool: 'demo_restock', args: { qty: 3, file: '{{param.file}}' } });
    expect((r.template.params as Array<{ key: string; type: string }>).map((p) => [p.key, p.type])).toEqual([['path', 'db'], ['agent', 'agent'], ['path2', 'db'], ['file', 'file']]);
    expect(r.replaced).toContainEqual({ path: 'cond.path', key: 'path', value: 'Orders/Orders.db', type: 'db' });
    expect(r.replaced.filter((x) => x.key === 'agent')).toHaveLength(2);
    expect(marketTemplate(r.template).ok).toBe(true);
  });

  it('旧式规则(agent_slug / 只有顶层 Muse 提示词)不导出,错误码 legacy-rule', () => {
    expect(exportRuleTemplate(stored({ actions: undefined, agentSlug: 'helper', prompt: 'x' }))).toMatchObject({ ok: false, error: 'legacy-rule' });
    expect(exportRuleTemplate(stored({ actions: undefined, prompt: 'Look at my notes' }))).toMatchObject({ ok: false, error: 'legacy-rule' });
  });

  it('私密值默认全换成参数位:工具参数字符串叶子(含假密钥)、cells / match.value、equals / where 值、一次性日期;每一处都记进 replaced', () => {
    const SECRET = 'sk-test-SENTINEL-0000';
    const r = exportRuleTemplate(stored({
      cond: { type: 'db_changed', path: 'Orders/Orders.db', vault: VAULT, event: 'cell_changed', columnId: 'status', equals: 'Paid by Alice', where: [{ column: 'owner', op: 'eq', value: 'alice@example.com' }] } as MuseTrigger['cond'],
      actions: [
        { type: 'tool_call', tool: 'demo_restock', args: { qty: 3, auth: { apiKey: SECRET }, note: 'for Alice' } },
        { type: 'db_row_edit', path: 'Orders/Log.db', match: { column: 'customer', value: 'Alice Zhang' }, cells: { note: 'VIP customer', id: '{{row.id}}' } },
      ],
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = JSON.stringify(r.template);
    for (const leak of [SECRET, 'Paid by Alice', 'alice@example.com', 'for Alice', 'Alice Zhang', 'VIP customer', 'Orders/']) expect(text).not.toContain(leak);
    expect(text).toContain('{{row.id}}'); // 模板写法本身不是私密值,原样留着
    const paths = r.replaced.map((x) => x.path);
    for (const p of ['cond.equals', 'cond.where[0].value', 'actions[0].args.auth.apiKey', 'actions[0].args.note', 'actions[1].match.value', 'actions[1].cells.note']) expect(paths).toContain(p);
    expect(r.replaced.find((x) => x.path === 'actions[0].args.auth.apiKey')?.value).toBe(SECRET);
    expect(marketTemplate(r.template).ok).toBe(true);
    // 夹着运行时占位符的混合叶子:本机路径前缀、密钥、人名逐段换成参数位,{{row.x}} 和扩展名原样留着
    const mixed = exportRuleTemplate(stored({ cond: { type: 'daily_at', time: '08:00' } as MuseTrigger['cond'], actions: [
      { type: 'tool_call', tool: 'demo_restock', args: { out: '/Users/someone/private/{{row.name}}.md', tag: 'sk-MIXED-SENTINEL {{row.id}}' } },
      { type: 'db_row_add', path: 'Orders/Log.db', cells: { note: '{{row.name}} handled by Alice', sep: '{{row.a}}/{{row.b}}' } },
    ] }));
    expect(mixed.ok).toBe(true);
    if (mixed.ok) {
      const text = JSON.stringify(mixed.template);
      for (const bad of ['/Users/someone', 'MIXED-SENTINEL', 'Alice']) expect(text).not.toContain(bad);
      const acts = (mixed.template.rule as { actions: Array<Record<string, any>> }).actions;
      expect(acts[0].args.out).toMatch(/^\{\{param\.\w+\}\}\{\{row\.name\}\}\.md$/);
      expect(acts[0].args.tag).toMatch(/^\{\{param\.\w+\}\} \{\{row\.id\}\}$/);
      expect(acts[1].cells.note).toMatch(/^\{\{row\.name\}\} \{\{param\.\w+\}\}$/);
      expect(acts[1].cells.sep).toBe('{{row.a}}/{{row.b}}');
      expect(mixed.replaced).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'actions[0].args.out', value: '/Users/someone/private/', type: 'text' }),
        expect.objectContaining({ path: 'actions[0].args.tag', value: 'sk-MIXED-SENTINEL' }),
        expect.objectContaining({ path: 'actions[1].cells.note', value: 'handled by Alice' }),
      ]));
    }
    // 参数位超过商店上限(8)照样导出、带 maxParams,弹窗里改回几个固定值再过校验
    const many = exportRuleTemplate(stored({ cond: { type: 'daily_at', time: '08:00' } as MuseTrigger['cond'], actions: [{ type: 'tool_call', tool: 'demo_restock', args: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, `secret value ${i}`])) }] }));
    expect(many.ok).toBe(true);
    if (many.ok) { expect((many.template.params as unknown[]).length).toBe(10); expect(many.maxParams).toBe(8); expect(JSON.stringify(many.template)).not.toContain('secret value') }
    const at = exportRuleTemplate(stored({ cond: { type: 'at', datetime: '2026-12-31T09:00' } as MuseTrigger['cond'], actions: [{ type: 'notify', title: 'Hi' }] }));
    expect(at.ok).toBe(true);
    if (!at.ok) return;
    expect((at.template.rule as Record<string, unknown>).datetime).toBe('{{param.datetime}}');
    expect(at.replaced).toContainEqual({ path: 'cond.datetime', key: 'datetime', value: '2026-12-31T09:00', type: 'text' });
  });
});

describe('草稿不再用 x 试填', () => {
  it('没默认值的时间 / 间隔 / 一次性日期参数:草稿照样能开,占位符原样留着,missing 列出来', () => {
    const tpl = (rule: Record<string, unknown>, key: string) => ({ formatVersion: 1, name: { zh: '提醒', en: 'Reminder' }, params: [{ key, type: 'text', name: { zh: key, en: key } }], rule });
    for (const [key, rule] of [
      ['when', { cond_type: 'daily_at', time: '{{param.when}}', actions: [{ type: 'notify', title: 'Hi' }] }],
      ['gap', { cond_type: 'every', interval: '{{param.gap}}', actions: [{ type: 'notify', title: 'Hi' }] }],
      ['day', { cond_type: 'at', datetime: '{{param.day}}', actions: [{ type: 'notify', title: 'Hi' }] }],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = draftMarketTemplate(tpl(rule, key), {}, SOURCE, 'en', env);
      expect(r, key).toMatchObject({ ok: true, missing: [key] });
      if (r.ok) expect(JSON.stringify(r.draft)).toContain(`{{param.${key}}}`);
    }
  });

  it('没有本机库时模板自带的 vault 一律丢掉', () => {
    const t = briefing({ rule: { cond_type: 'daily_at', time: '08:00', vault: '/someone/else', actions: [{ type: 'notify', title: 'Hi' }] } });
    const r = draftMarketTemplate(t, { agent: 'helper' }, SOURCE, 'en', { ...env, vaultPath: undefined });
    if (r.ok) expect(r.draft).not.toHaveProperty('vault');
  });
});
