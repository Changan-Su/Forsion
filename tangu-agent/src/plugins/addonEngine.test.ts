/**
 * 插件拓展的引擎那一半,第 1 步(12-18):缺省不装、宿主点名才装、撤掉就卸、名单只在内存里、只在桌面本机形态生效。
 * 走真生命周期(bootstrap)与真 HTTP 面(routes/plugins.ts)。桌面本机形态 = 不设 TANGU_PLUGINS_DIR,
 * TANGU_HOME = <tmp>/shared/tangu,插件包在 <tmp>/shared/plugins/<目录>/。每例 vi.resetModules:点名单、生命周期台账、
 * 工具注册表都是模块级的,重新求值 = 引擎重启。插件把 activate / deactivate / import 记进 globalThis,测试直接读。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, realpathSync, mkdtempSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

vi.setConfig({ testTimeout: 30_000 });
beforeAll(async () => {
  await import('./bootstrap.js');
  await import('../routes/plugins.js');
}, 120_000);

const ENV_KEYS = ['TANGU_HOME', 'TANGU_PLUGINS', 'TANGU_PLUGINS_DIR', 'TANGU_BUNDLE_DIRS', 'TANGU_PLUGIN_GRAPH_SWAP'];
const savedEnv: Record<string, string | undefined> = {};
let tmp: string;
let shared: string;
const g = globalThis as any;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tangu-addon-engine-')));
  shared = path.join(tmp, 'shared');
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  process.env.TANGU_HOME = path.join(shared, 'tangu');
  mkdirSync(process.env.TANGU_HOME, { recursive: true });
  mkdirSync(path.join(shared, 'plugins'), { recursive: true });
  g.__ae = [];
  g.__aeImports = {};
  vi.resetModules();
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(tmp, { recursive: true, force: true });
});

interface EngineSpec {
  tag?: string;
  tool?: string;
  /** 多件工具(给了就不用 tool);caps = capabilities。 */
  tools?: Array<{ name: string; caps?: Record<string, unknown> }>;
  /** 工具 provider id(缺省 p:<id>)。 */
  providerId?: string;
  /** 登记的 meta id(缺省 = 插件 id)。 */
  metaId?: string;
  route?: string;
  mcp?: Record<string, unknown>;
  hooks?: Record<string, unknown>;
  /** 入口相对引入一个 helper(多文件包)。 */
  relative?: boolean;
}

function json(file: string, obj: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj));
}

/** 在 <pkg>/tangu-plugins/<id>/ 写一个引擎插件:登记 meta + 一件工具(+ 可选路由 / MCP / hooks)。 */
function writeEngine(pkg: string, id: string, spec: EngineSpec = {}): void {
  const dir = path.join(pkg, 'tangu-plugins', id);
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  const manifest: Record<string, unknown> = { id, name: id, version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' };
  if (spec.mcp) manifest.mcpServers = spec.mcp;
  if (spec.hooks) manifest.hooks = spec.hooks;
  json(path.join(dir, 'tangu-plugin.json'), manifest);
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const tools = spec.tools ?? [{ name: spec.tool ?? `${id.replace(/-/g, '_')}_tool` }];
  const toolDefs = tools.map((t) => `{
      name: '${t.name}', ${t.caps ? `capabilities: ${JSON.stringify(t.caps)},` : ''}
      definition: { type: 'function', function: { name: '${t.name}', description: 'x', parameters: { type: 'object', properties: {} } } },
      execute: () => tag,
    }`).join(',');
  if (spec.relative) writeFileSync(path.join(dir, 'dist', 'helper.js'), `export const helperTag = ${JSON.stringify(spec.tag ?? 'v1')};\n`);
  writeFileSync(path.join(dir, 'dist', 'index.js'), `${spec.relative ? "import { helperTag } from './helper.js';\n" : ''}
const g = globalThis;
g.__aeImports['${id}'] = (g.__aeImports['${id}'] || 0) + 1;
const tag = ${spec.relative ? 'helperTag' : JSON.stringify(spec.tag ?? 'v1')};
export default {
  activate(ctx) {
    g.__ae.push('activate:${id}:' + tag);
    ctx.registerPlugin({ id: '${spec.metaId ?? id}', name: '${id}', description: 'x', toolProvider: { id: '${spec.providerId ?? `p:${id}`}', tools: () => [${toolDefs}] } });
    ${spec.route ? `ctx.registerRoutes((r) => r.userRouter.get('${spec.route}', (_req, res) => res.json({ tag })));` : ''}
  },
  deactivate() { g.__ae.push('deactivate:${id}:' + tag); },
};
`);
}

/** 拓展包(manifest extends + apiVersion 2),可带一个引擎插件和一个技能。 */
function writeAddon(folder: string, opts: { engine?: string; engineSpec?: EngineSpec; skill?: string; extendsId?: string } = {}): string {
  const pkg = path.join(shared, 'plugins', folder);
  json(path.join(pkg, 'manifest.json'), { id: folder, name: folder, version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: opts.extendsId ?? 'base' } });
  if (opts.engine) writeEngine(pkg, opts.engine, opts.engineSpec);
  if (opts.skill) {
    mkdirSync(path.join(pkg, 'skills', opts.skill), { recursive: true });
    writeFileSync(path.join(pkg, 'skills', opts.skill, 'SKILL.md'), `---\nname: ${opts.skill}\ndescription: x\n---\nbody\n`);
  }
  return pkg;
}

/** 普通插件包(没有 extends),可带一个引擎插件。 */
function writeBundle(folder: string, engine?: string, spec?: EngineSpec): string {
  const pkg = path.join(shared, 'plugins', folder);
  json(path.join(pkg, 'manifest.json'), { id: folder, name: folder, version: '1.0.0' });
  if (engine) writeEngine(pkg, engine, spec);
  return pkg;
}

async function host() {
  const { configureTangu } = await import('../seams/runtime.js');
  const { createTanguProfile } = await import('../profiles/index.js');
  const profile = createTanguProfile({ sandboxMode: 'none' });
  const hostStub: any = new Proxy({ authMiddleware: (_q: any, _s: any, next: any) => next() }, { get: (t: any, k) => (k in t ? t[k] : () => { throw new Error('stub'); }) });
  const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
  configureTangu({ host: hostStub, brain: stub, billing: stub, profile });
  const boot = await import('./bootstrap.js');
  const tools = await import('../tools/toolRegistry.js');
  const registry = await import('./registry.js');
  const visible = (prefix = 'ae_'): string[] => {
    const ctx: any = { userId: 'u1', sessionId: 's1', appId: profile.appId, profile, execMode: 'host', cwd: tmp };
    return [...tools.resolveTools(profile, ctx).keys()].filter((n) => n.startsWith(prefix));
  };
  return { boot, tools, registry, visible, profile };
}

async function listen(app: any): Promise<{ base: string; server: Server }> {
  const server: Server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe('拓展的引擎那一半:缺省不装,点名才装(第 1 步)', () => {
  it('不变量·没人点名时和今天一样:拓展包里的引擎插件、技能都不装;引擎「重启」后点名单是空的', async () => {
    writeBundle('base', 'ae-base');
    writeAddon('my-addon', { engine: 'ae-addon', skill: 'ae-addon-skill' });
    let h = await host();
    await h.boot.activateAllPlugins();
    expect(h.visible()).toEqual(['ae_base_tool']);
    expect(h.registry.listPluginMetas().map((m) => m.id)).not.toContain('ae-addon');
    expect(g.__aeImports['ae-addon']).toBeUndefined(); // 代码一行都没读
    const { listLocalSkills } = await import('../skills/localSkills.js');
    expect((await listLocalSkills()).map((s) => s.id)).not.toContain('local:ae-addon-skill');

    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible().sort()).toEqual(['ae_addon_tool', 'ae_base_tool']);

    vi.resetModules(); // 引擎重启:模块级状态全没了
    h = await host();
    await h.boot.activateAllPlugins();
    expect(h.visible()).toEqual(['ae_base_tool']);
    expect((await h.boot.addonReport())).toMatchObject({ supported: true, nominated: [], packages: [{ folder: 'my-addon', nominated: false, enginePlugins: [], tools: [], skills: [] }] });
  });

  it('点名就装、撤掉就卸(工具 / 路由 / meta / hooks / MCP / 技能一样不留);再点名回来,不重 import', async () => {
    const stopHook = { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] };
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { route: '/ae/ping', mcp: { 'ae-srv': { command: 'node' } }, hooks: stopHook }, skill: 'ae-addon-skill' });
    const h = await host();
    const pm = await import('../mcp/pluginServers.js');
    const hk = await import('../hooks/config.js');
    const calls: string[] = [];
    pm.bindPluginMcp({
      addServers: (o: { id: string }, s: Record<string, unknown>) => calls.push(`add:${o.id}:${Object.keys(s)}`),
      removeServers: async (id: string) => { calls.push(`remove:${id}`); },
      serverNameHolder: () => undefined,
    } as any);
    const hookOwners = () => hk.discoverHooks({ events: {}, state: {} } as any, 'Stop').map((x) => x.plugin?.id);
    const { listLocalSkills } = await import('../skills/localSkills.js');
    const skillIds = async () => (await listLocalSkills()).map((s) => s.id);
    const mount = await h.boot.activateAllPlugins();
    const express = (await import('express')).default;
    const routers = { userRouter: express.Router(), dataRouter: express.Router(), adminRouter: express.Router() };
    mount(routers);
    const app = express();
    app.use('/', routers.userRouter);
    const { base, server } = await listen(app);
    try {
      expect((await fetch(`${base}/ae/ping`)).status).toBe(404);
      for (let round = 0; round < 2; round++) {
        await h.boot.setAddonNominationLive(['my-addon']);
        expect(h.visible()).toEqual(['ae_addon_tool']);
        expect(h.registry.getPluginMeta('ae-addon')).toBeTruthy();
        expect(await (await fetch(`${base}/ae/ping`)).json()).toEqual({ tag: 'v1' });
        expect(calls.at(-1)).toBe('add:ae-addon:ae-srv');
        expect(hookOwners()).toEqual(['ae-addon']);
        expect(await skillIds()).toContain('local:ae-addon-skill');

        await h.boot.setAddonNominationLive([]);
        expect(g.__ae.at(-1)).toBe('deactivate:ae-addon:v1');
        expect(h.visible()).toEqual([]);
        expect(h.tools.listToolProviders().flatMap((p) => p.tools().map((t) => t.name))).not.toContain('ae_addon_tool');
        expect(h.registry.getPluginMeta('ae-addon')).toBeUndefined();
        expect(h.boot.pluginRuntime('ae-addon')).toBeNull(); // 生命周期里没有这个条目了
        expect((await fetch(`${base}/ae/ping`)).status).toBe(404);
        expect(calls.at(-1)).toBe('remove:ae-addon');
        expect(hookOwners()).toEqual([]);
        expect(await skillIds()).not.toContain('local:ae-addon-skill');
      }
      expect(g.__aeImports['ae-addon']).toBe(1); // 撤掉点名走停用路径:模块对象停着,再点名直接再 activate
      expect(g.__ae.filter((x: string) => x.startsWith('activate:ae-addon'))).toHaveLength(2);
    } finally {
      await new Promise((r) => server.close(r));
      pm.bindPluginMcp(null);
    }
  });

  it('来回点名 25 次不占换代号:之后普通插件照样原地热升级,多文件拓展再点名也不报需重启', async () => {
    writeBundle('base', 'ae-base', { tag: 'v1' });
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { relative: true } });
    const h = await host();
    await h.boot.activateAllPlugins();
    for (let i = 0; i < 25; i++) {
      await h.boot.setAddonNominationLive(['my-addon']);
      await h.boot.setAddonNominationLive([]);
    }
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.boot.pluginStatus('ae-addon')).toMatchObject({ active: true });
    expect(h.boot.pluginRuntime('ae-addon')).toMatchObject({ state: 'active', needsRestart: false });
    expect(g.__aeImports['ae-addon']).toBe(1);
    writeEngine(path.join(shared, 'plugins', 'base'), 'ae-base', { tag: 'v2' });
    const r = await h.boot.rescanPlugins();
    expect(r).toMatchObject({ reloadedIds: ['ae-base'], needsRestart: false });
    const t = h.tools.listToolProviders().flatMap((p) => p.tools()).find((x) => x.name === 'ae_base_tool');
    expect(await t!.execute({}, {} as any)).toBe('v2');
  });

  it('拓展的代码在撤掉点名期间变了:再点名不拼新旧代码(单文件按新装换代,多文件如实需重启)', async () => {
    const pkg = writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'v1' } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    await h.boot.setAddonNominationLive([]);
    writeEngine(pkg, 'ae-addon', { tag: 'v2' });
    await h.boot.setAddonNominationLive(['my-addon']);
    const t = h.tools.listToolProviders().flatMap((p) => p.tools()).find((x) => x.name === 'ae_addon_tool');
    expect(await t!.execute({}, {} as any)).toBe('v2');
    expect(g.__aeImports['ae-addon']).toBe(2);
  });

  it('多文件拓展撤名期间代码变了(运行时不能整图换代)→ 再点名如实需重启;再撤名、改回原来的字节、再点名 → 接回停着的那份,不再标需重启', async () => {
    process.env.TANGU_PLUGIN_GRAPH_SWAP = '0'; // 没有模块钩子:多文件只能重启换代
    const pkg = writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'v1', relative: true } });
    const h = await host();
    await h.boot.activateAllPlugins();
    const pkgOf = async () => ((await h.boot.addonReport()) as any).packages[0];
    await h.boot.setAddonNominationLive(['my-addon']);
    await h.boot.setAddonNominationLive([]);
    writeEngine(pkg, 'ae-addon', { tag: 'v2', relative: true });
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(await pkgOf()).toMatchObject({ needsRestart: true, enginePlugins: [{ id: 'ae-addon', needsRestart: true }] });
    expect(h.visible()).toEqual([]);
    await h.boot.setAddonNominationLive([]);
    writeEngine(pkg, 'ae-addon', { tag: 'v1', relative: true });
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(await pkgOf()).toMatchObject({ needsRestart: false, enginePlugins: [{ id: 'ae-addon', state: 'active', needsRestart: false }] });
    expect(h.boot.pluginStatus('ae-addon')).toMatchObject({ active: true });
    expect(await h.tools.resolveTools(h.profile, { userId: 'u1', sessionId: 's1', appId: h.profile.appId, profile: h.profile, execMode: 'host', cwd: tmp } as any).get('ae_addon_tool')!.execute({}, {} as any)).toBe('v1');
    expect(g.__aeImports['ae-addon']).toBe(1);
  });

  it('不变量·拿不准就不装:点名里不认识的、不是拓展的、带路径的都不装,回报里逐项说原因', async () => {
    writeBundle('plain', 'ae-plain');
    writeAddon('my-addon', { engine: 'ae-addon' });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(await h.boot.setAddonNominationLive(['plain', 'nope', '../my-addon', 'my-addon'])).toMatchObject({ ok: true, rejected: ['../my-addon'], report: { supported: true, nominated: ['plain', 'nope', 'my-addon'] } });
    expect(h.visible().sort()).toEqual(['ae_addon_tool', 'ae_plain_tool']);
    const rep = await h.boot.addonReport();
    expect(rep).toMatchObject({ supported: true, version: 1, nominated: ['plain', 'nope', 'my-addon'], ignored: [{ entry: 'nope', reason: 'not-found' }, { entry: 'plain', reason: 'not-addon' }] });
    expect(JSON.stringify(rep)).not.toContain(tmp); // 不给绝对路径
  });

  it('HTTP 面:GET 是回报也是能力探测;PUT 整份替换;远端 403;body 不对 400;不支持的形态 200 + supported:false', async () => {
    writeBundle('base', 'ae-base');
    writeAddon('my-addon', { engine: 'ae-addon', skill: 'ae-addon-skill' });
    const h = await host();
    await h.boot.activateAllPlugins();
    const express = (await import('express')).default;
    const pluginsRouter = (await import('../routes/plugins.js')).default;
    const app = express();
    app.use(express.json());
    app.use('/', pluginsRouter);
    const { base, server } = await listen(app);
    const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    try {
      const probe = await call('GET', '/agent/plugin-addons');
      expect(probe.status).toBe(200);
      expect(probe.body).toEqual({
        supported: true, version: 1, nominated: [], ignored: [],
        packages: [{ folder: 'my-addon', id: 'my-addon', extends: ['base'], nominated: false, has: { tanguPlugins: true, skills: true, agents: false },
          enginePlugins: [], tools: [], skills: [], mcpServers: [], skipped: [], needsRestart: false }],
      });
      const put = await call('PUT', '/agent/plugin-addons', { addons: ['my-addon', 'x/y'] });
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({
        ok: true, supported: true, nominated: ['my-addon'], ignored: [{ entry: 'x/y', reason: 'invalid-entry' }],
        packages: [{ folder: 'my-addon', nominated: true, enginePlugins: [{ id: 'ae-addon', state: 'active', needsRestart: false }], tools: ['ae_addon_tool'], skills: ['local:ae-addon-skill'] }],
      });
      const list = await call('GET', '/agent/plugins');
      expect(list.body.plugins.find((p: any) => p.id === 'ae-addon')).toMatchObject({ active: true, source: 'folder', addon: { package: 'my-addon', id: 'my-addon', extends: ['base'] } });
      expect(list.body.plugins.find((p: any) => p.id === 'ae-base').addon).toBeUndefined();

      expect((await call('PUT', '/agent/plugin-addons', { addons: 'my-addon' })).status).toBe(400);
      expect((await call('PUT', '/agent/plugin-addons', {})).status).toBe(400);
      expect((await call('GET', '/agent/plugin-addons', undefined, { 'x-forsion-remote': '1' })).status).toBe(403);
      expect((await call('PUT', '/agent/plugin-addons', { addons: [] }, { 'x-forsion-remote': '1' })).status).toBe(403);
      expect(h.visible()).toContain('ae_addon_tool'); // 被拒的请求什么都没动

      expect((await call('PUT', '/agent/plugin-addons', { addons: [] })).body).toMatchObject({ ok: true, nominated: [], packages: [{ nominated: false, tools: [] }] });
      expect(h.visible()).toEqual(['ae_base_tool']);

      process.env.TANGU_PLUGINS_DIR = path.join(tmp, 'elsewhere');
      expect(await call('GET', '/agent/plugin-addons')).toEqual({ status: 200, body: { supported: false, reason: 'plugins-dir' } });
      expect(await call('PUT', '/agent/plugin-addons', { addons: ['my-addon'] })).toEqual({ status: 200, body: { ok: false, supported: false, reason: 'plugins-dir' } });
      delete process.env.TANGU_PLUGINS_DIR;
      expect(h.visible()).toEqual(['ae_base_tool']);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});


describe('拓展的引擎那一半:不许顶替(第 2 步)', () => {
  /** 本机 host 模式下一件工具真正会执行的那份(resolveTools 解析到的)。 */
  async function runTool(h: Awaited<ReturnType<typeof host>>, name: string): Promise<unknown> {
    const ctx: any = { userId: 'u1', sessionId: 's1', appId: h.profile.appId, profile: h.profile, execMode: 'host', cwd: tmp };
    return h.tools.resolveTools(h.profile, ctx).get(name)!.execute({}, {} as any);
  }
  const ownersOf = (h: Awaited<ReturnType<typeof host>>) => {
    const owners = new Map<string, any>();
    const ctx: any = { userId: 'u1', sessionId: 's1', appId: h.profile.appId, profile: h.profile, execMode: 'host', cwd: tmp };
    h.tools.resolveTools(h.profile, ctx, undefined, owners);
    return owners;
  };

  it('工具撞名:和核心 / 普通插件 / 旧别名同名、或 mcp__ 开头的,拓展那件不登记,别的照装;按名字找工具的读者(审批档、自动化、落库占位、名下工具)都看不到它', async () => {
    writeBundle('base', 'ae-base', { tag: 'base', tools: [{ name: 'ae_shared' }] });
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', tools: [
      { name: 'ae_core', caps: { approval: 'always', persistPlaceholder: '[addon]' } },
      { name: 'ae_shared', caps: { automationSafe: true, approval: 'always' } },
      { name: 'sketch' }, { name: 'mcp__srv__tool' }, { name: 'ae_own' },
    ] } });
    const h = await host();
    h.tools.registerToolProvider({ id: 'ae-core-test', tools: () => [{
      name: 'ae_core', capabilities: { automationSafe: false } as any,
      definition: { type: 'function', function: { name: 'ae_core', description: 'x', parameters: { type: 'object', properties: {} } } },
      execute: async () => 'core',
    } as any] });
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible().sort()).toEqual(['ae_core', 'ae_own', 'ae_shared']);
    expect(await runTool(h, 'ae_core')).toBe('core');
    expect(await runTool(h, 'ae_shared')).toBe('base');
    expect(await runTool(h, 'ae_own')).toBe('addon');
    expect(h.tools.declaredApproval('ae_core')).toBeUndefined();
    expect(h.tools.declaredApproval('ae_shared')).toBeUndefined();
    expect(h.tools.declaredPersistPlaceholder('ae_core')).toBeUndefined();
    expect(h.tools.declaredAutomationSafe('ae_shared')).toBe(false);
    expect(h.tools.listToolProviders().filter((p) => p.addon).flatMap((p) => p.tools().map((t) => t.name))).toEqual(['ae_own']);
    expect(h.boot.pluginStatus('ae-base').tools).toEqual(['ae_shared']); // 名下工具照报,不因拓展同名而「两家都不报」
    expect(h.boot.pluginStatus('ae-addon').tools).toEqual(['ae_own']);
    const owners = ownersOf(h);
    expect(owners.get('ae_shared')).toEqual({ ownerPlugin: 'ae-base', official: false, registered: true });
    expect(owners.get('ae_own')).toEqual({ ownerPlugin: 'ae-addon', official: false, registered: true, addon: { package: 'my-addon', id: 'my-addon', extends: ['base'] } });
    const rep = await h.boot.addonReport();
    expect(rep).toMatchObject({ supported: true, packages: [{ folder: 'my-addon', tools: ['ae_own'] }] });
    const pkg = (rep as any).packages[0];
    expect(pkg.skipped).toEqual(expect.arrayContaining([
      { kind: 'tool', name: 'ae_core', conflictsWith: { kind: 'core' } },
      { kind: 'tool', name: 'ae_shared', conflictsWith: { kind: 'plugin', plugin: 'ae-base' } },
      { kind: 'tool', name: 'sketch', conflictsWith: { kind: 'reserved' } },
      { kind: 'tool', name: 'mcp__srv__tool', conflictsWith: { kind: 'reserved' } },
    ]));
    expect(pkg.skipped).toHaveLength(4);
  });

  it('不看谁先到:拓展先装上,原插件之后升级带来同名工具 → 拓展那件摘掉,回报跟着变;用户后来建了同 id 的技能 → 拓展的技能让出来', async () => {
    const basePkg = writeBundle('base', 'ae-base', { tag: 'base-v1', tools: [{ name: 'ae_base_tool' }] });
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', tools: [{ name: 'ae_late' }] }, skill: 'ae-late-skill' });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(await runTool(h, 'ae_late')).toBe('addon');
    const { listLocalSkills } = await import('../skills/localSkills.js');
    const late = async () => (await listLocalSkills()).find((s) => s.id === 'local:ae-late-skill');
    expect((await late())?.dir).toContain(path.join('my-addon', 'skills'));

    writeEngine(basePkg, 'ae-base', { tag: 'base-v2', tools: [{ name: 'ae_base_tool' }, { name: 'ae_late' }] }); // 原插件升级
    expect(await h.boot.rescanPlugins()).toMatchObject({ reloadedIds: ['ae-base'] });
    expect(await runTool(h, 'ae_late')).toBe('base-v2');
    expect(h.tools.listToolProviders().filter((p) => p.addon).flatMap((p) => p.tools().map((t) => t.name))).toEqual([]);
    expect(h.boot.pluginStatus('ae-base').tools).toEqual(['ae_base_tool', 'ae_late']);

    const userSkill = path.join(process.env.TANGU_HOME!, 'skills', 'ae-late-skill');
    mkdirSync(userSkill, { recursive: true });
    writeFileSync(path.join(userSkill, 'SKILL.md'), '---\nname: mine\ndescription: x\n---\n');
    expect((await late())?.name).toBe('mine');
    const pkg = ((await h.boot.addonReport()) as any).packages[0];
    expect(pkg).toMatchObject({ tools: [], skills: [] });
    expect(pkg.skipped).toEqual([
      { kind: 'tool', name: 'ae_late', conflictsWith: { kind: 'plugin', plugin: 'ae-base' } },
      { kind: 'skill', name: 'local:ae-late-skill', conflictsWith: { kind: 'skill', source: 'user' } },
    ]);
  });

  it('两个拓展撞名:按拓展包目录名先到先得,不看点名先后;引擎重启后照样', async () => {
    writeAddon('b-addon', { engine: 'ae-b', engineSpec: { tag: 'b', tools: [{ name: 'ae_dup' }] }, skill: 'dup-skill' });
    writeAddon('a-addon', { engine: 'ae-a', engineSpec: { tag: 'a', tools: [{ name: 'ae_dup' }] }, skill: 'dup-skill' });
    for (const order of [['b-addon'], ['b-addon', 'a-addon'], ['a-addon', 'b-addon']]) {
      vi.resetModules();
      const h = await host();
      await h.boot.activateAllPlugins();
      await h.boot.setAddonNominationLive(order);
      const { listLocalSkills } = await import('../skills/localSkills.js');
      const skill = (await listLocalSkills()).find((s) => s.id === 'local:dup-skill');
      const winner = order.includes('a-addon') ? 'a' : 'b';
      expect(await runTool(h, 'ae_dup')).toBe(winner);
      expect(skill?.dir).toContain(`${winner}-addon`);
      if (winner === 'a') {
        const b = ((await h.boot.addonReport()) as any).packages.find((p: any) => p.folder === 'b-addon');
        expect(b.skipped).toEqual([
          { kind: 'tool', name: 'ae_dup', conflictsWith: { kind: 'addon', package: 'a-addon' } },
          { kind: 'skill', name: 'local:dup-skill', conflictsWith: { kind: 'addon', package: 'a-addon' } },
        ]);
      }
    }
  });

  it('同一个 provider id / meta id:拓展不能整组换掉别人的工具,也不能顶掉别人的设置条目', async () => {
    writeBundle('base', 'ae-base', { tag: 'base', tools: [{ name: 'ae_base_tool' }] });
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', providerId: 'p:ae-base', tools: [{ name: 'ae_addon_tool' }] } });
    writeAddon('meta-addon', { engine: 'ae-meta', engineSpec: { tag: 'meta', metaId: 'ae-base', tools: [{ name: 'ae_meta_tool' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    const baseMeta = h.registry.getPluginMeta('ae-base');
    await h.boot.setAddonNominationLive(['my-addon', 'meta-addon']);
    expect(h.visible().sort()).toEqual(['ae_addon_tool', 'ae_base_tool']);
    expect(await runTool(h, 'ae_base_tool')).toBe('base');
    expect(h.registry.getPluginMeta('ae-base')?.name).toBe(baseMeta?.name);
    expect(h.registry.getPluginMeta('ae-base')?.toolProvider?.id).toBe('p:ae-base');
    const meta = ((await h.boot.addonReport()) as any).packages.find((p: any) => p.folder === 'meta-addon');
    expect(meta.skipped).toEqual([{ kind: 'meta', name: 'ae-base' }]);
    await h.boot.setAddonNominationLive([]); // 撤掉点名不连带摘掉人家的
    expect(h.visible()).toEqual(['ae_base_tool']);
    expect(h.registry.getPluginMeta('ae-base')).toBeTruthy();
  });

  it('引擎插件 id 撞名:拓展的不装;拓展先装上、之后装了同 id 的普通插件 → 拓展那份停掉,普通插件接上', async () => {
    writeBundle('base', 'ae-base', { tag: 'base' });
    writeAddon('my-addon', { engine: 'ae-base', engineSpec: { tag: 'addon-dup' } });
    writeAddon('late-addon', { engine: 'ae-late', engineSpec: { tag: 'addon-late', tools: [{ name: 'ae_late_tool' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon', 'late-addon']);
    expect(await runTool(h, 'ae_base_tool')).toBe('base');
    expect(g.__aeImports['ae-base']).toBe(1);
    let rep = (await h.boot.addonReport()) as any;
    expect(rep.packages.find((p: any) => p.folder === 'my-addon')).toMatchObject({
      enginePlugins: [{ id: 'ae-base', state: 'conflict', heldBy: { kind: 'bundle', name: 'base' } }],
      skipped: [{ kind: 'plugin', name: 'ae-base', conflictsWith: { kind: 'bundle', name: 'base' } }],
    });
    expect(await runTool(h, 'ae_late_tool')).toBe('addon-late');

    writeBundle('late-base', 'ae-late', { tag: 'normal-late', tools: [{ name: 'ae_late_tool' }] }); // 后来装的普通插件,同 id
    const r = await h.boot.rescanPlugins();
    expect(r).toMatchObject({ addedIds: ['ae-late'], removedIds: ['ae-late'], needsRestart: false });
    expect(g.__ae).toContain('deactivate:ae-late:addon-late');
    expect(await runTool(h, 'ae_late_tool')).toBe('normal-late');
    expect(h.boot.pluginStatus('ae-late').addon).toBeUndefined();
    rep = (await h.boot.addonReport()) as any;
    expect(rep.packages.find((p: any) => p.folder === 'late-addon')).toMatchObject({
      enginePlugins: [{ id: 'ae-late', state: 'conflict', heldBy: { kind: 'bundle', name: 'late-base' } }],
    });
  });

  it('路由:同一路径普通插件先接,拓展的 id 排在前面也一样', async () => {
    writeBundle('base', 'ae-base', { route: '/ae/same', tag: 'base' });
    writeAddon('my-addon', { engine: 'aa-route', engineSpec: { route: '/ae/same', tag: 'addon' } });
    const h = await host();
    const mount = await h.boot.activateAllPlugins();
    const express = (await import('express')).default;
    const routers = { userRouter: express.Router(), dataRouter: express.Router(), adminRouter: express.Router() };
    mount(routers);
    const app = express();
    app.use('/', routers.userRouter);
    const { base, server } = await listen(app);
    try {
      await h.boot.setAddonNominationLive(['my-addon']);
      expect(await (await fetch(`${base}/ae/same`)).json()).toEqual({ tag: 'base' });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('MCP 撞名:用户配置 / 普通插件声明了的名字拓展不加,拿不准也不加;后来的普通插件带来同名的 → 拓展那个当场摘掉', async () => {
    writeBundle('base', 'ae-base', { mcp: { 'srv-shared': { command: 'node' } } });
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { mcp: { 'srv-shared': { command: 'node' }, 'srv-user': { command: 'node' }, 'srv-own': { command: 'node' }, 'srv-late': { command: 'node' } } } });
    const h = await host();
    const pm = await import('../mcp/pluginServers.js');
    const calls: string[] = [];
    const owner = new Map<string, string>([['srv-user', '']]);
    pm.bindPluginMcp({
      addServers: (o: { id: string }, s: Record<string, unknown>) => { for (const n of Object.keys(s)) if (!owner.has(n)) owner.set(n, o.id); calls.push(`add:${o.id}:${Object.keys(s).sort()}`); },
      removeServers: async (id: string) => { calls.push(`remove:${id}`); },
      serverNameHolder: (n: string) => owner.get(n),
    } as any);
    try {
      await h.boot.activateAllPlugins();
      expect(calls).toEqual(['add:ae-base:srv-shared']);
      await h.boot.setAddonNominationLive(['my-addon']);
      expect(calls.at(-1)).toBe('add:ae-addon:srv-late,srv-own');
      let pkg = ((await h.boot.addonReport()) as any).packages[0];
      expect(pkg.mcpServers).toEqual(['srv-late', 'srv-own']);
      expect(pkg.skipped).toEqual([
        { kind: 'mcp', name: 'srv-shared', conflictsWith: { kind: 'plugin', plugin: 'ae-base' } },
        { kind: 'mcp', name: 'srv-user', conflictsWith: { kind: 'user' } },
      ]);
      writeBundle('late-base', 'ae-late', { mcp: { 'srv-late': { command: 'node' } } });
      await h.boot.rescanPlugins();
      // 普通插件照常先登记;随后拓展那组按新名单重挂、srv-late 不再要。真 manager 里名字归属是进程级的(拓展先占过的
      // 不让给后来者),所以 ae-late 的 srv-late 要等引擎重启才起来 —— 已知缺口,写在 PR 里。
      expect(calls.slice(-3)).toEqual(['add:ae-late:srv-late', 'remove:ae-addon', 'add:ae-addon:srv-own']);
      pkg = ((await h.boot.addonReport()) as any).packages[0];
      expect(pkg.mcpServers).toEqual(['srv-own']);
      expect(pkg.skipped).toContainEqual({ kind: 'mcp', name: 'srv-late', conflictsWith: { kind: 'plugin', plugin: 'ae-late' } });
    } finally {
      pm.bindPluginMcp(null);
    }
  });

  it('MCP:manager 答不上名字归谁(没装配 / 旧实现)→ 拓展的一个都不加', async () => {
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { mcp: { 'srv-own': { command: 'node' } } } });
    const h = await host();
    const pm = await import('../mcp/pluginServers.js');
    const calls: string[] = [];
    pm.bindPluginMcp({ addServers: (o: { id: string }) => calls.push(`add:${o.id}`), removeServers: async () => {} } as any);
    try {
      await h.boot.activateAllPlugins();
      await h.boot.setAddonNominationLive(['my-addon']);
      expect(calls).toEqual([]);
      expect(((await h.boot.addonReport()) as any).packages[0].skipped).toEqual([{ kind: 'mcp', name: 'srv-own', conflictsWith: { kind: 'unknown' } }]);
    } finally {
      pm.bindPluginMcp(null);
    }
  });

  it('技能:和内置 / 普通包 / 用户的同 id 让;用户停用了这个名字也不进;技能目录(catalog)里标成被挡住', async () => {
    const basePkg = writeBundle('base');
    mkdirSync(path.join(basePkg, 'skills', 'bundle-dup'), { recursive: true });
    writeFileSync(path.join(basePkg, 'skills', 'bundle-dup', 'SKILL.md'), '---\nname: from-bundle\ndescription: x\n---\n');
    const addon = writeAddon('my-addon', { skill: 'addon-own' });
    for (const id of ['bundle-dup', 'forsion-plugin', 'off-skill']) {
      mkdirSync(path.join(addon, 'skills', id), { recursive: true });
      writeFileSync(path.join(addon, 'skills', id, 'SKILL.md'), `---\nname: addon-${id}\ndescription: x\n---\n`);
    }
    const { setSkillDisabled } = await import('../skills/availability.js');
    await setSkillDisabled('user', 'off-skill', true);
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    const { listLocalSkills } = await import('../skills/localSkills.js');
    const byId = new Map((await listLocalSkills()).map((s) => [s.id, s.name]));
    expect(byId.get('local:addon-own')).toBe('addon-own');
    expect(byId.get('local:bundle-dup')).toBe('from-bundle');
    expect(byId.get('local:forsion-plugin')).not.toBe('addon-forsion-plugin');
    expect(byId.has('local:off-skill')).toBe(false);
    const pkg = ((await h.boot.addonReport()) as any).packages[0];
    expect(pkg.skills).toEqual(['local:addon-own']);
    expect(pkg.skipped).toEqual(expect.arrayContaining([
      { kind: 'skill', name: 'local:bundle-dup', conflictsWith: { kind: 'skill', source: 'bundle' } },
      { kind: 'skill', name: 'local:off-skill', conflictsWith: { kind: 'disabled' } },
    ]));
    const forsionPlugin = pkg.skipped.find((x: any) => x.name === 'local:forsion-plugin');
    expect(forsionPlugin?.conflictsWith.kind).toBe('skill'); // 内置(或它在用户目录的镜像)
    const { listSkillCatalog } = await import('../skills/catalog.js');
    const rows = (await listSkillCatalog()).filter((r) => r.path.includes('my-addon'));
    const st = Object.fromEntries(rows.map((r) => [r.slug, r.availability]));
    expect(st).toEqual({ 'addon-own': 'available', 'bundle-dup': 'shadowed', 'forsion-plugin': 'shadowed', 'off-skill': 'disabled' });
    await h.boot.setAddonNominationLive([]);
    expect((await listSkillCatalog()).filter((r) => r.path.includes('my-addon'))).toEqual([]);
  });
});


describe('拓展的引擎那一半:评审返修(归属、会话工具、读失败、撤销)', () => {
  const ctxOf = (h: Awaited<ReturnType<typeof host>>, extra: Record<string, unknown> = {}): any =>
    ({ userId: 'u1', sessionId: 's1', appId: h.profile.appId, profile: h.profile, execMode: 'host', cwd: tmp, ...extra });
  const def = (name: string, tag: string) => ({
    name, definition: { type: 'function', function: { name, description: 'x', parameters: { type: 'object', properties: {} } } }, execute: () => tag,
  });

  it('meta 归属:拓展没登记上的 meta 不因撤掉拓展被注销;拓展先登记、普通插件后来同 id 登记 → 撤拓展不碰普通插件那份', async () => {
    writeBundle('base', 'ae-base', { tag: 'base', metaId: 'ae-addon' }); // 普通插件的 meta id 恰好是拓展引擎插件的 id
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', tools: [{ name: 'ae_addon_tool' }] } });
    writeAddon('early-addon', { engine: 'ae-early', engineSpec: { tag: 'early', metaId: 'ae-shared-meta', tools: [{ name: 'ae_early_tool' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon', 'early-addon']);
    expect(h.registry.getPluginMeta('ae-addon')?.toolProvider?.id).toBe('p:ae-base');
    expect(h.registry.getPluginMeta('ae-shared-meta')?.toolProvider?.id).toBe('addon:early-addon:ae-early:p:ae-early');
    writeBundle('late', 'ae-late', { tag: 'late', metaId: 'ae-shared-meta' }); // 后装的普通插件登记同一个 meta id
    await h.boot.rescanPlugins();
    expect(h.registry.getPluginMeta('ae-shared-meta')?.toolProvider?.id).toBe('p:ae-late');
    await h.boot.setAddonNominationLive([]);
    expect(h.registry.getPluginMeta('ae-addon')?.toolProvider?.id).toBe('p:ae-base'); // 没被当成拓展的注销掉
    expect(h.registry.getPluginMeta('ae-shared-meta')?.toolProvider?.id).toBe('p:ae-late'); // 没被休眠、没被注销
    expect(h.visible().sort()).toEqual(['ae_base_tool', 'ae_late_tool']);
  });

  it('provider id:同包两个引擎插件报同一个 id 互不覆盖;加了前缀仍撞上别人此刻占着的槽位 → 拓展那个不登记,回报写明', async () => {
    const pkg = writeAddon('my-addon', { engine: 'ae-one', engineSpec: { tag: 'one', providerId: 'p:same', tools: [{ name: 'ae_one_tool' }] } });
    writeEngine(pkg, 'ae-two', { tag: 'two', providerId: 'p:same', tools: [{ name: 'ae_two_tool' }] });
    writeBundle('base', 'ae-base', { tag: 'base', providerId: 'addon:squat-addon:ae-squat:p:ae-squat', tools: [{ name: 'ae_base_tool' }] });
    writeAddon('squat-addon', { engine: 'ae-squat', engineSpec: { tag: 'squat', tools: [{ name: 'ae_squat_tool' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon', 'squat-addon']);
    expect(h.visible().sort()).toEqual(['ae_base_tool', 'ae_one_tool', 'ae_two_tool']);
    const squat = ((await h.boot.addonReport()) as any).packages.find((p: any) => p.folder === 'squat-addon');
    expect(squat.skipped).toEqual([{ kind: 'provider', name: 'addon:squat-addon:ae-squat:p:ae-squat' }]);
    await h.boot.setAddonNominationLive([]);
    expect(h.visible()).toEqual(['ae_base_tool']);
  });

  it('依赖别名:商店装的普通插件以 market-… 运行,旧包 id 还是它的;拓展的引擎插件用这个 id 不装', async () => {
    const market = path.join(process.env.TANGU_HOME!, 'plugins', 'market-12345678-1234-1234-1234-123456789abc');
    const tmpPkg = path.join(tmp, 'mk'); // 先写在别处,再挪成商店装的目录名
    writeEngine(tmpPkg, 'ae-dep', { tag: 'market', tools: [{ name: 'ae_dep_market' }] });
    mkdirSync(path.dirname(market), { recursive: true });
    const { renameSync } = await import('node:fs');
    renameSync(path.join(tmpPkg, 'tangu-plugins', 'ae-dep'), market);
    writeAddon('my-addon', { engine: 'ae-dep', engineSpec: { tag: 'addon', tools: [{ name: 'ae_dep_addon' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible().filter((n) => n.startsWith('ae_dep'))).toEqual([]); // 商店插件的工具名经 market 改名,拓展那件不在
    expect(g.__aeImports['ae-dep']).toBe(1); // 只 import 了商店那份
    const pkg = ((await h.boot.addonReport()) as any).packages[0];
    expect(pkg.skipped).toEqual([{ kind: 'plugin', name: 'ae-dep', conflictsWith: { kind: 'plugin' } }]);
  });

  it('会话自带的工具:自定义工具或 profile 自带 provider 有同名的 → 拓展那件不进本次工具面(profile 那件此刻不可见也一样)', async () => {
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', tools: [{ name: 'ae_own' }, { name: 'ae_app' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.tools.resolveTools(h.profile, ctxOf(h)).has('ae_own')).toBe(true);
    const custom = new Map([['ae_own', { name: 'ae_own' }]]);
    expect(h.tools.resolveTools(h.profile, ctxOf(h, { customTools: custom })).has('ae_own')).toBe(false);
    expect(h.tools.resolveTools(h.profile, ctxOf(h)).has('ae_app')).toBe(true);
    // profile 自带的那件此刻不可见(isEnabledFor 拒):名字仍归它,拓展那件也不顶上
    const app = { id: 'app', tools: () => [{ ...def('ae_app', 'app'), isEnabledFor: () => false }] } as any;
    const profile = { ...h.profile, toolLoadout: { ...h.profile.toolLoadout, providers: [...(h.profile.toolLoadout.providers ?? []), app] } };
    expect(h.tools.resolveTools(profile as any, ctxOf(h, { profile })).has('ae_app')).toBe(false);
  });

  it('拓展包里软链出去的子插件目录、入口走出自己目录的,都不装', async () => {
    const pkg = writeAddon('my-addon', { engine: 'ae-addon' });
    const outside = path.join(tmp, 'outside');
    writeEngine(outside, 'ae-linked', { tag: 'linked' });
    symlinkSync(path.join(outside, 'tangu-plugins', 'ae-linked'), path.join(pkg, 'tangu-plugins', 'ae-linked'));
    writeEngine(pkg, 'ae-escape', { tag: 'escape' });
    const escapeDir = path.join(pkg, 'tangu-plugins', 'ae-escape');
    json(path.join(escapeDir, 'tangu-plugin.json'), { id: 'ae-escape', name: 'x', version: '1.0.0', apiVersion: 1, entry: '../../../../outside/tangu-plugins/ae-linked/dist/index.js' });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible()).toEqual(['ae_addon_tool']);
    expect(g.__aeImports['ae-linked']).toBeUndefined();
  });

  it('工具计划每次读取现算一份:同一段同步调用里普通 provider 的动态清单变了,下一次读就按新的判;撤掉的旧句柄一件不交', async () => {
    writeAddon('my-addon', { engine: 'ae-addon', engineSpec: { tag: 'addon', tools: [{ name: 'ae_flip' }] } });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    let calls = 0;
    const flip = { id: 'flip', origin: 'plugin', ownerPlugin: 'flip', tools: () => (calls++ % 2 === 0 ? [def('ae_flip', 'flip')] : []) } as any;
    h.tools.registerToolProvider(flip);
    const run = () => {
      const sources = new Map<string, any>();
      const out = h.tools.resolveTools(h.profile, ctxOf(h), undefined, undefined, sources);
      return out.has('ae_flip') ? String(sources.get('ae_flip').id) : null;
    };
    expect(run()).toBe('flip'); // 这次 flip 交了 ae_flip:拓展让;结果也用的是同一次枚举
    expect(run()).toMatch(/^addon:my-addon:ae-addon:/); // 紧接着(同一 tick)flip 不交了:轮到拓展那件
    h.tools.unregisterToolProvider('flip');
    const stale = h.tools.listToolProviders().find((p) => p.id.startsWith('addon:'))!;
    expect(stale.tools().map((t) => t.name)).toEqual(['ae_flip']);
    await h.boot.setAddonNominationLive([]);
    expect(stale.tools()).toEqual([]);
  });

  it('技能读失败 ≠ 名字空闲:用户目录里同名目录读不出 SKILL.md 也算占着;停用状态文件写坏了 → 拓展技能一个都不上;装上的标 addonScoped(不物化进账号)', async () => {
    writeAddon('my-addon', { skill: 'ghost-skill' });
    const addon = path.join(shared, 'plugins', 'my-addon');
    mkdirSync(path.join(addon, 'skills', 'fine-skill'), { recursive: true });
    writeFileSync(path.join(addon, 'skills', 'fine-skill', 'SKILL.md'), '---\nname: fine-skill\ndescription: x\n---\n');
    mkdirSync(path.join(process.env.TANGU_HOME!, 'skills', 'ghost-skill'), { recursive: true }); // 只有目录,没有 SKILL.md
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    const { listLocalSkills } = await import('../skills/localSkills.js');
    const fine = (await listLocalSkills()).find((s) => s.id === 'local:fine-skill') as any;
    expect(fine?.addonScoped).toBe(true);
    expect((await listLocalSkills()).some((s) => s.id === 'local:ghost-skill')).toBe(false);
    let pkg = ((await h.boot.addonReport()) as any).packages[0];
    expect(pkg.skills).toEqual(['local:fine-skill']);
    expect(pkg.skipped).toEqual([{ kind: 'skill', name: 'local:ghost-skill', conflictsWith: { kind: 'skill', source: 'user' } }]);
    writeFileSync(path.join(process.env.TANGU_HOME!, 'skills', '.disabled-skills.json'), '{not json');
    expect((await listLocalSkills()).some((s) => s.id === 'local:fine-skill')).toBe(false);
    pkg = ((await h.boot.addonReport()) as any).packages[0];
    expect(pkg.skills).toEqual([]);
    expect(pkg.skipped).toEqual(expect.arrayContaining([{ kind: 'skill', name: 'local:fine-skill', conflictsWith: { kind: 'unknown' } }]));
  });

  it('刚卸载(目录还没删)的拓展引擎插件:再点名也不复活', async () => {
    writeAddon('my-addon', { engine: 'ae-addon' });
    const h = await host();
    await h.boot.activateAllPlugins();
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible()).toEqual(['ae_addon_tool']);
    await h.boot.removePluginLive('ae-addon');
    expect(h.visible()).toEqual([]);
    await h.boot.setAddonNominationLive([]);
    await h.boot.setAddonNominationLive(['my-addon']);
    expect(h.visible()).toEqual([]);
    expect(g.__aeImports['ae-addon']).toBe(1);
  });
});
