/**
 * 插件自动化规则的工具归属(执行器那一端,评审 3):真引擎插件目录(bootstrap 加载)+ 真工具注册表 + 真 runActions
 * + 真 triggers.json + 内存 SQLite。规则由插件自己经 ctx.sdk.automation.save 建(现有用户在走的路)。
 *   1. 调自己的 automationSafe 工具 → 照常执行,不停用;
 *   2. 别的插件后注册同名工具(按名解析被顶替)→ 不执行、规则停用、原因写明、收件箱有说明;
 *   3. 工具所属插件卸载 → 按「目标不可用」停用,不抛;
 *   普通 w- 规则(没有 origin)不归任何插件,调到别家同名工具照常执行。
 * 每例 vi.resetModules 拿一份全新的宿主模块图(bootstrap / toolRegistry / runtime 都有模块级状态)。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../src/channels/forward.js', () => ({ forwardInboxToChannels: vi.fn() }));
vi.setConfig({ testTimeout: 60_000 });

const USER = 'local';
const ENV_KEYS = ['TANGU_HOME', 'TANGU_PLUGINS', 'TANGU_PLUGINS_DIR', 'TANGU_BUNDLE_DIRS', 'TANGU_USER_ID'];
const savedEnv: Record<string, string | undefined> = {};
let tmp = '';
let pluginsRoot = '';
const ran = (): string[] => (globalThis as any).__ran;
const sdk = (id: string): any => (globalThis as any).__ctx[id];

beforeAll(async () => {
  await import('../src/plugins/bootstrap.js'); // 先热一遍转译缓存
}, 120_000);

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tangu-tool-owner-')));
  pluginsRoot = path.join(tmp, 'plugins');
  mkdirSync(pluginsRoot, { recursive: true });
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  process.env.TANGU_HOME = path.join(tmp, 'home');
  process.env.TANGU_PLUGINS_DIR = pluginsRoot;
  (globalThis as any).__ran = [];
  (globalThis as any).__ctx = {};
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(tmp, { recursive: true, force: true });
});

/** 一个引擎插件:注册 automationSafe 工具 demo_restock(执行时记下是谁的),把 ctx 留给测试调 ctx.sdk.automation。 */
function writePlugin(id: string, root = pluginsRoot, safe = true): void {
  const dir = path.join(root, id);
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  writeFileSync(path.join(dir, 'tangu-plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' }));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(dir, 'dist', 'index.js'), `
const g = globalThis;
export default {
  activate(ctx) {
    ctx.registerPlugin({ id: '${id}', name: '${id}', description: 'x', defaultEnabled: true, toolProvider: { id: 'plugin:${id}', tools: () => [{
      name: 'demo_restock', mode: 'both', ${safe ? 'capabilities: { automationSafe: true },' : ''}
      definition: { type: 'function', function: { name: 'demo_restock', description: 'Restock', parameters: { type: 'object', properties: { qty: { type: 'number' } } } } },
      execute: (args) => { g.__ran.push('${id}'); return 'restocked ' + args.qty + ' by ${id}'; },
    }] } });
    g.__ctx['${id}'] = ctx;
  },
  deactivate() {},
};
`);
}

/** 新模块图:真 SQLite(内存)+ 真 Tangu 配置,激活插件目录里的全部插件。 */
async function boot() {
  const { configureTangu } = await import('../src/seams/runtime.js');
  const { createTanguProfile } = await import('../src/profiles/index.js');
  const { createSqliteHost } = await import('../src/adapters/standalone/sqliteHost.js');
  const { toSqliteDDL } = await import('../src/core/dialectDDL.js');
  const { STANDALONE_SCHEMA } = await import('../src/db/schemaStandalone.js');
  const { runMigration } = await import('../src/db/migrate.js');
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  const boot = await import('../src/plugins/bootstrap.js');
  await boot.activateAllPlugins();
  return {
    boot,
    automation: await import('../src/services/automation.js'),
    triggers: await import('../src/services/museTriggers.js'),
    templates: await import('../src/plugins/automationTemplates.js'),
    query: (await import('../src/core/db.js')).query,
  };
}

/** 插件代码自己存的规则(ctx.sdk.automation.save),返回落盘的那条。 */
async function sdkSave(h: Awaited<ReturnType<typeof boot>>, plugin: string) {
  await sdk(plugin).sdk.automation.save('restock', { description: 'Restock', type: 'every', interval: '1h', tool: 'demo_restock', args: { qty: 3 }, enabled: true });
  const t = (await h.triggers.loadTriggers()).find((x) => x.id === `plugin:${plugin}:restock`);
  expect(t?.actions?.[0]).toMatchObject({ type: 'tool_call', tool: 'demo_restock' });
  return t!;
}
const inboxFor = (h: Awaited<ReturnType<typeof boot>>, id: string) => h.query<any[]>(`SELECT * FROM inbox_messages WHERE sender_id = ?`, [`automation:${id}`]);

describe('插件自动化规则的工具归属(执行器)', () => {
  it.each(['active', 'unloaded', 'disabling'])('rejects the old invocation after the same plugin key is recreated (%s)', async phase => {
    writePlugin('stock');
    const h = await boot();
    const hooks = await import('../src/hooks/index.js');
    const registry = await import('../src/tools/toolRegistry.js');
    const rule = await sdkSave(h, 'stock');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(rule.createdAt) + 1000);
    const recreate = async () => {
      await sdk('stock').sdk.automation.remove('restock');
      return sdkSave(h, 'stock');
    };
    const disable = h.triggers.disableTriggersWithReasons;
    const attempt = vi.spyOn(h.triggers, 'disableTriggersWithReasons').mockImplementationOnce(async (...args) => {
      if (phase === 'disabling') await recreate();
      return disable(...args);
    });
    const hook = vi.spyOn(hooks, 'runHooks').mockImplementationOnce(async () => {
      if (phase === 'disabling') vi.spyOn(registry, 'declaredApproval').mockReturnValue('always');
      else await recreate();
      if (phase === 'unloaded') await h.boot.removePluginLive('stock');
      return { additionalContext: [], systemMessages: [], runs: [] };
    });
    const result = await h.automation.runActions(rule, 'auto');
    const [current] = await h.triggers.loadTriggersStrict();
    expect(current.id).toBe(rule.id);
    expect(current.createdAt).not.toBe(rule.createdAt);
    expect(h.triggers.triggerRev(current)).toBe(h.triggers.triggerRev(rule));
    expect(current.enabled).toBe(true);
    expect(ran()).toEqual([]);
    expect(result.status).toBe('failed');
    expect(hook).toHaveBeenCalledOnce();
    expect(attempt).toHaveBeenCalledTimes(phase === 'disabling' ? 1 : 0);
    expect(await inboxFor(h, rule.id)).toEqual([]);
  });

  it.each(['before', 'during', 'safe replacement'])('does not lend a provider’s automation grant to a namesake (%s)', async phase => {
    writePlugin('stock');
    const h = await boot();
    const hooks = await import('../src/hooks/index.js');
    const v = h.triggers.validateTriggerInput({ desc: 'Count', cond_type: 'event_seen', match: 'count',
      actions: [{ type: 'tool_call', tool: 'demo_restock', args: { qty: 1 } }] }, { allowToolCall: true });
    if (!v.ok) throw new Error(v.error);
    const saved = await h.triggers.upsertTrigger(v.value);
    if (!saved.ok) throw new Error(saved.error);
    const replace = async () => {
      writePlugin('supply', pluginsRoot, phase === 'safe replacement');
      expect((await h.boot.rescanPlugins()).addedIds).toContain('supply');
    };
    if (phase === 'before') await replace();
    const hook = vi.spyOn(hooks, 'runHooks').mockImplementationOnce(async () => {
      if (phase !== 'before') await replace();
      return { additionalContext: [], systemMessages: [], runs: [] };
    });
    const result = await h.automation.runActions(saved.trigger, 'auto');
    expect(ran()).toEqual([]);
    expect(result.status).toBe('failed');
    expect(hook).toHaveBeenCalledTimes(phase === 'before' ? 0 : 1);
  });

  it('1. sdk.automation.save 建的规则调自己的 automationSafe 工具 → 照常执行,不停用,不发收件箱', async () => {
    writePlugin('demo-shop');
    const h = await boot();
    const rule = await sdkSave(h, 'demo-shop');
    expect(h.templates.ruleOwnerPlugin(rule)).toBe('demo-shop');
    const r = await h.automation.runActions(rule, 'auto');
    expect([r.status, r.steps[0]?.ok, r.steps[0]?.summary]).toEqual(['done', true, 'restocked 3 by demo-shop']);
    expect(ran()).toEqual(['demo-shop']);
    const after = (await h.triggers.loadTriggers()).find((x) => x.id === rule.id)!;
    expect([after.enabled, after.disabledReason]).toEqual([true, undefined]);
    expect(await inboxFor(h, rule.id)).toEqual([]);
  });

  it('1b. 同 id 的界面插件包也装着(包里没有这个引擎)时,独立引擎插件自己存的规则调自己的工具 → 照常执行,不停用', async () => {
    const bundle = path.join(tmp, 'bundles', 'demo-shop');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ id: 'demo-shop', name: 'Demo shop' }));
    // 桌面的形态:不设 TANGU_PLUGINS_DIR(设了就不认 bundle),独立引擎插件装在 ~/.tangu/plugins,界面插件包由 TANGU_BUNDLE_DIRS 点名
    delete process.env.TANGU_PLUGINS_DIR;
    process.env.TANGU_BUNDLE_DIRS = JSON.stringify([bundle]);
    writePlugin('demo-shop', path.join(process.env.TANGU_HOME!, 'plugins'));
    const h = await boot();
    expect((await import('../src/plugins/bundles.js')).bundleDirs()).toEqual([bundle]);
    const rule = await sdkSave(h, 'demo-shop');
    const r = await h.automation.runActions(rule, 'auto');
    expect([r.status, r.steps[0]?.ok]).toEqual(['done', true]);
    expect(ran()).toEqual(['demo-shop']);
    const after = (await h.triggers.loadTriggers()).find((x) => x.id === rule.id)!;
    expect([after.enabled, after.disabledReason]).toEqual([true, undefined]);
  });

  it('2.另一个插件后注册同名工具 → 不执行、规则停用、原因写明、收件箱说明;普通 w- 规则照常调到那个工具', async () => {
    writePlugin('demo-shop');
    const h = await boot();
    const rule = await sdkSave(h, 'demo-shop');
    writePlugin('other-shop');
    const scan = await h.boot.rescanPlugins();
    expect(scan.addedIds).toContain('other-shop');
    const r = await h.automation.runActions(rule, 'auto');
    expect(r.status).toBe('failed');
    expect(r.steps[0]).toMatchObject({ type: 'tool_call', tool: 'demo_restock', ok: false });
    expect(ran()).toEqual([]); // 两家的实现都没被调
    const after = (await h.triggers.loadTriggers()).find((x) => x.id === rule.id)!;
    expect(after.enabled).toBe(false);
    expect(after.disabledReason).toContain('不是插件 demo-shop 自己的');
    const notes = await inboxFor(h, rule.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toContain('已停用');
    // 普通 w- 规则(没有 origin)不归任何插件:按名解析到哪家就调哪家,不因归属停用
    const v = h.triggers.validateTriggerInput({ desc: 'Mine', cond_type: 'event_seen', match: 'y', actions: [{ type: 'tool_call', tool: 'demo_restock', args: { qty: 1 } }] }, { allowToolCall: true });
    if (!v.ok) throw new Error(v.error);
    const saved = await h.triggers.upsertTrigger(v.value);
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.trigger.id).toMatch(/^w-/);
    expect(h.templates.ruleOwnerPlugin(saved.trigger)).toBeUndefined();
    const plain = await h.automation.runActions(saved.trigger, 'auto');
    expect([plain.status, plain.steps[0]?.ok]).toEqual(['done', true]);
    expect(ran()).toEqual(['other-shop']);
    expect((await h.triggers.loadTriggers()).find((x) => x.id === saved.trigger.id)?.enabled).toBe(true);
  });

  it('3. 工具所属插件卸载后 → 按「目标不可用」停用,不抛', async () => {
    writePlugin('demo-shop');
    const h = await boot();
    const rule = await sdkSave(h, 'demo-shop');
    await h.boot.removePluginLive('demo-shop');
    expect(h.automation.isAutomationTool('demo_restock')).toBe(false);
    const r = await h.automation.runActions(rule, 'auto');
    expect(r.status).toBe('failed');
    expect(ran()).toEqual([]);
    const after = (await h.triggers.loadTriggers()).find((x) => x.id === rule.id)!;
    expect(after.enabled).toBe(false);
    expect(after.disabledReason).toContain('不可用');
    expect(await inboxFor(h, rule.id)).toHaveLength(1);
  });
});
