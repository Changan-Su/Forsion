/**
 * 插件拓展的引擎那一半,第 1 步(12-18):缺省不装、宿主点名才装、撤掉就卸、名单只在内存里、只在桌面本机形态生效。
 * 走真生命周期(bootstrap)与真 HTTP 面(routes/plugins.ts)。桌面本机形态 = 不设 TANGU_PLUGINS_DIR,
 * TANGU_HOME = <tmp>/shared/tangu,插件包在 <tmp>/shared/plugins/<目录>/。每例 vi.resetModules:点名单、生命周期台账、
 * 工具注册表都是模块级的,重新求值 = 引擎重启。插件把 activate / deactivate / import 记进 globalThis,测试直接读。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, realpathSync, mkdtempSync } from 'node:fs';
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

  it('不变量·拿不准就不装:点名里不认识的、不是拓展的、带路径的都不装,回报里逐项说原因', async () => {
    writeBundle('plain', 'ae-plain');
    writeAddon('my-addon', { engine: 'ae-addon' });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(await h.boot.setAddonNominationLive(['plain', 'nope', '../my-addon', 'my-addon'])).toEqual({ ok: true, rejected: ['../my-addon'] });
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


