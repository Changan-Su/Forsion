/**
 * 引擎插件生命周期(bootstrap):停用调 deactivate、工具撤下但槽位保留 → 再启用回原位;requiresPlugins 依赖门控与级联;
 * 热路由分发器;原地升级(入口破缓存)与相对 import 的如实需重启;目录消失注销;卸载墓碑;无依赖时启动顺序 = id 序;
 * activate / deactivate 限时与 busy 隔离;provider 归属;指纹覆盖 helper;多文件 ESM 经模块钩子整图换代(没钩子 / CommonJS 如实需重启);
 * 热换代封顶;
 * HTTP 面字段形状。真临时插件目录(tangu-plugin.json + dist/index.js 纯 ESM),TANGU_HOME / TANGU_PLUGINS_DIR 隔离;
 * 每例 vi.resetModules 拿一份全新的宿主模块图(bootstrap / registry / toolRegistry / settingsStore 都有模块级状态)。
 * 插件把 activate/deactivate 记进 globalThis.__lc,测试直接读。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync, rmSync, realpathSync, symlinkSync, cpSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import nodeModule from 'node:module';
import { Socket, type AddressInfo } from 'node:net';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';

/** 运行时有同步模块钩子(Node ≥ 22.15)才整图换代。发版门禁的 test job 跑 Node 20:那里多文件包一律需重启,
 *  由「运行时没有模块钩子」那条覆盖,依赖钩子的用例跳过。 */
const GRAPH = typeof (nodeModule as { registerHooks?: unknown }).registerHooks === 'function';

interface Host {
  boot: typeof import('./bootstrap.js');
  tools: typeof import('../tools/toolRegistry.js');
  registry: typeof import('./registry.js');
}

interface PluginSpec {
  schedule?: boolean;
  channel?: boolean;
  resident?: boolean;
  skills?: boolean;
  agentSettings?: boolean;
  models?: boolean;
  version?: string;
  requires?: unknown;
  defaultEnabled?: boolean;
  /** 新旧代码标记:工具 execute 与路由都回它。 */
  tag?: string;
  /** 注册一条 userRouter GET 路由。 */
  route?: string;
  /** activate 末尾抛错(此前已 registerPlugin)。 */
  throwInActivate?: boolean;
  /** 入口相对 import 一个 helper,工具回 helper 里的标记(证明换代后跑的是新 helper)。 */
  relative?: boolean;
  /** 不登记 meta、只挂裸 provider(forsion-worker 一类:设置页没有开关)。 */
  noMeta?: boolean;
  /** 第一次 activate(登记完之后)吊住,直到 globalThis.__release[id]()。 */
  hangActivateOnce?: boolean;
  /** 第一次 deactivate 吊住,直到 globalThis.__release[id]()。 */
  hangDeactivateOnce?: boolean;
  /** 工具 provider id(缺省 plugin:<id>)。 */
  providerId?: string;
  /** 工具名(缺省 <id 下划线>_tool)。 */
  toolName?: string;
  /** manifest 的 mcpServers。 */
  mcp?: Record<string, unknown>;
  /** manifest 的 hooks。 */
  hooks?: Record<string, unknown>;
}

const ENV_KEYS = ['TANGU_HOME', 'TANGU_PLUGINS', 'TANGU_PLUGINS_DIR', 'TANGU_BUNDLE_DIRS', 'TANGU_PLUGIN_GRAPH_SWAP'];
const savedEnv: Record<string, string | undefined> = {};
let tmp: string;
let pluginsRoot: string;
let deniedPath: string | undefined;
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  const check = (file: unknown) => {
    if (deniedPath && file === deniedPath) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
  };
  return {
    ...fs,
    readdirSync(file: string, ...args: any[]) { check(file); return (fs.readdirSync as any)(file, ...args); },
    readFileSync(file: string, ...args: any[]) { check(file); return (fs.readFileSync as any)(file, ...args); },
  };
});
const lc = (): string[] => (globalThis as any).__lc;
const toolOf = (id: string): string => `${id.replace(/-/g, '_')}_tool`;

// 冷启动要转译整张核心模块图(bootstrap → index.js,数秒);先热一遍转译缓存,之后每例 resetModules 只付求值成本。
// 求值本身每例也要 1-2s(全量并行跑时更久),超时放宽到 20s —— 这是真实成本,不是在掩盖漏定时器。
vi.setConfig({ testTimeout: 20_000 });
beforeAll(async () => {
  await import('./bootstrap.js');
  await import('../routes/plugins.js');
}, 120_000);

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tangu-lifecycle-')));
  pluginsRoot = path.join(tmp, 'plugins');
  mkdirSync(pluginsRoot, { recursive: true });
  mkdirSync(path.join(tmp, 'home'), { recursive: true });
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  process.env.TANGU_HOME = path.join(tmp, 'home');
  process.env.TANGU_PLUGINS_DIR = pluginsRoot;
  (globalThis as any).__lc = [];
  (globalThis as any).__lcImports = {};
  (globalThis as any).__hung = {};
  (globalThis as any).__release = {};
  vi.resetModules();
});

afterEach(() => {
  deniedPath = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

async function host(): Promise<Host> {
  return {
    boot: await import('./bootstrap.js'),
    tools: await import('../tools/toolRegistry.js'),
    registry: await import('./registry.js'),
  };
}

function writePlugin(id: string, spec: PluginSpec = {}): void {
  const dir = path.join(pluginsRoot, id);
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  const manifest: Record<string, unknown> = { id, name: id, version: spec.version ?? '1.0.0', apiVersion: 1, entry: 'dist/index.js' };
  if (spec.requires !== undefined) manifest.requiresPlugins = spec.requires;
  if (spec.mcp !== undefined) manifest.mcpServers = spec.mcp;
  if (spec.hooks !== undefined) manifest.hooks = spec.hooks;
  writeFileSync(path.join(dir, 'tangu-plugin.json'), JSON.stringify(manifest));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const tag = JSON.stringify(spec.tag ?? 'v1');
  const tool = spec.toolName ?? toolOf(id);
  if (spec.relative) writeFileSync(path.join(dir, 'dist', 'helper.js'), `export const helperTag = ${tag};\n`);
  const provider = `{ id: '${spec.providerId ?? `plugin:${id}`}', tools: () => [{
        name: '${tool}',
        ${spec.schedule ? 'capabilities: { automationSafe: true },' : ''}
        definition: { type: 'function', function: { name: '${tool}', description: 'x', parameters: { type: 'object', properties: {} } } },
        execute: () => ${spec.relative ? 'helperTag' : 'tag'},
      }] }`;
  writeFileSync(path.join(dir, 'dist', 'index.js'), `${spec.relative ? "import { helperTag } from './helper.js';\n" : ''}
const g = globalThis;
g.__lcImports['${id}'] = (g.__lcImports['${id}'] || 0) + 1;
const tag = ${tag};
export default {
  activate(ctx) {
    g.__lc.push('activate:${id}:' + tag);
    ${spec.noMeta
      ? `ctx.registerToolProvider(${provider});`
      : `ctx.registerPlugin({ id: '${id}', name: '${id}', description: 'x', defaultEnabled: ${spec.defaultEnabled ?? true}, toolProvider: ${provider} });`}
    ${spec.agentSettings ? `g.__agentSettingsCtx = ctx; ctx.registerAgentSettings({ fields: [{ key: 'language', type: 'string', description: 'Current language' }], read: () => ({ language: tag }) });` : ''}
    ${spec.channel ? `ctx.registerChannel({ name: { en: 'Notes', zh: '笔记' }, fields: [], driver: { kind: '${id}', verify() {}, stop() {} } });` : ''}
    ${spec.resident ? `ctx.registerResidentEngine({ engineId: '${id}', connect: async () => { g.__lc.push('connect:${id}'); return null; }, modelSeesImages: async () => true });` : ''}
    ${spec.skills ? `g.__skillCtx = ctx; ctx.registerSkillProvider({ id: 'external', list: async () => [{ id: 'release', name: 'Release', description: 'Release fixture', content: tag }] });` : ''}
    ${spec.models ? `g.__modelCtx = ctx; ctx.registerModelProvider({ id: 'source', listModels: async () => [{ id: 'model', name: tag }], resolveModel: async () => ({ id: 'model', name: tag }), stream: async () => ({ content: tag, reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }) });` : ''}
    ${spec.route ? `ctx.registerRoutes((r) => r.userRouter.get('${spec.route}', (_req, res) => res.json({ tag })));` : ''}
    ${spec.schedule ? `return ctx.sdk.automation.save('report', { description: 'Notes', type: 'daily_at', time: '08:00', enabled: false, tool: '${tool}', args: {} });` : ''}
    ${spec.throwInActivate ? "throw new Error('boom');" : ''}
    ${spec.hangActivateOnce ? `if (!g.__hung['a:${id}']) { g.__hung['a:${id}'] = 1; return new Promise((r) => { g.__release['${id}'] = r; }); }` : ''}
  },
  deactivate() {
    g.__lc.push('deactivate:${id}:' + tag);
    ${spec.hangDeactivateOnce ? `if (!g.__hung['d:${id}']) { g.__hung['d:${id}'] = 1; return new Promise((r) => { g.__release['${id}'] = r; }); }` : ''}
  },
};
`);
}

/** 本机 host 模式下模型可见的插件工具(按喂给 LLM 的顺序)。configureTangu 用桩:内置工具门禁读 deps() 不至于抛。 */
async function visibleTools(h: Host): Promise<string[]> {
  const { configureTangu } = await import('../seams/runtime.js');
  const { createTanguProfile } = await import('../profiles/index.js');
  const profile = createTanguProfile({ sandboxMode: 'none' });
  const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
  configureTangu({ host: stub, brain: stub, billing: stub, profile });
  const ctx: any = { userId: 'u1', sessionId: 's1', appId: profile.appId, profile, execMode: 'host', cwd: tmp };
  return [...h.tools.resolveTools(profile, ctx).keys()].filter((n) => n.startsWith('lc_'));
}

async function execTool(h: Host, name: string): Promise<string> {
  const t = h.tools.listToolProviders().flatMap((p) => p.tools()).find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not registered`);
  return t.execute({}, {} as any);
}

async function listen(app: any): Promise<{ base: string; server: Server }> {
  const server: Server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

function request(app: import('express').Express, url: string, method = 'GET'): Promise<any> {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = url;
  req.headers.authorization = 'Bearer local';
  const res = new ServerResponse(req);
  return new Promise((resolve, reject) => {
    res.end = ((body: Buffer) => { resolve(JSON.parse(String(body))); return res; }) as typeof res.end;
    app(req, res, (err?: unknown) => err ? reject(err) : resolve(null));
  });
}

async function recoveryHost() {
  const h = await host();
  const { createTanguModule } = await import('../index.js');
  const { createTanguProfile } = await import('../profiles/index.js');
  const { createSqliteHost } = await import('../adapters/standalone/sqliteHost.js');
  const { toSqliteDDL } = await import('../core/dialectDDL.js');
  const { STANDALONE_SCHEMA } = await import('../db/schemaStandalone.js');
  const { withPluginModelProviders } = await import('../llm/pluginModels.js');
  const { createRun, getRun } = await import('../services/runStore.js');
  const { query } = await import('../core/db.js');
  const startup = await import('./startup.js');
  const express = (await import('express')).default;
  const { host: local, db } = createSqliteHost({ dataDir: 'memory', localToken: 'local', userId: 'u1' });
  const stream = vi.fn(async () => ({ content: 'done', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' }));
  const brain = withPluginModelProviders({
    llm: { resolveModelAndKey: async (id: string) => ({ model: { id, provider: 'test', name: id }, apiModelId: id }),
      buildProviderPayload: async (o: any) => o, streamProviderCompletion: stream },
    models: { listGlobalModels: async () => [{ id: 'base' }] }, users: { getUserById: async () => ({ id: 'u1' }) },
    memory: { getMemory: async () => ({ content: '' }) },
  } as any);
  const resolve = vi.spyOn(brain.llm, 'resolveModelAndKey');
  const tools = vi.fn(async () => ({ text: 'done', isError: false }));
  const billing = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  const mod = createTanguModule({ host: local, brain, billing: billing as any, profile: createTanguProfile({ sandboxMode: 'none' }),
    mcp: { toolsForRun: () => new Map(), callTool: tools, listStatus: () => [] } as any });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  await mod.runMigration();
  const app = express();
  app.use(mod.userRouter, mod.dataRouter);
  const seed = async (id: string, status: string, extra = {}, model = 'base', owner = '0:1') => {
    await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, 'u1','tangu','Notes','base','user')", [id]);
    await createRun({ id, sessionId: id, userId: 'u1', appId: 'tangu', modelId: model, assistantMessageId: id + '-a',
      input: { origin: 'client', message: 'Notes', userMessageId: id + '-u', agentConfig: {}, hostRecovery: true, ...extra } });
    await query('UPDATE agent_runs SET status = ?, owner = ? WHERE id = ?', [status, owner, id]);
  };
  const loops = await import('../services/agentLoop.js');
  vi.spyOn(await import('../llm/sleepDetector.js'), 'startSleepDetector').mockImplementation(() => {});
  vi.spyOn(await import('../core/phoneMode.js'), 'backgroundGates').mockReturnValue({ muse: false, inbox: false, browserBridge: false, sandboxJanitors: false });
  vi.spyOn(await import('../services/videoTickets.js'), 'resumeVideoTickets').mockResolvedValue(undefined);
  vi.spyOn(await import('../services/childSessions.js'), 'deliverPendingChildReports').mockResolvedValue(undefined);
  vi.spyOn(await import('../services/trash.js'), 'startTrashJanitor').mockImplementation(() => {});
  vi.spyOn(await import('../services/telemetrySnapshot.js'), 'startTelemetrySnapshots').mockImplementation(() => {});
  vi.spyOn(await import('../services/deviceTagContext.js'), 'startDeviceRenameWatch').mockReturnValue(() => {});
  vi.spyOn(await import('../channels/hub.js'), 'startChannels').mockResolvedValue(undefined);
  const start = () => new Promise<number>((resolve, reject) => {
    const recover = loops.recoverQueuedRuns;
    vi.spyOn(loops, 'recoverQueuedRuns').mockImplementation(() => {
      const recovery = recover();
      recovery.then(resolve, reject);
      return recovery;
    });
    mod.startBackgroundTasks({ sandbox: false, historian: false, profilePolling: false, eventRetention: false });
  });
  return { ...h, app, db, seed, start, getRun, startup, resolve, stream, tools, loops, query };
}

describe('插件加载期间的任务恢复', () => {
  const remote = { remote: { via: 'lan', marked: false } };
  it.each([false, true])('启动恢复时可以停止旧任务，急停后提前解锁 = %s', async emergency => {
    const h = await recoveryHost();
    const lock = path.join(tmp, 'lock.json');
    vi.stubEnv('FORSION_REMOTE_LOCK_FILE', lock);
    writeFileSync(lock, '{"lock":null}');
    await h.seed('remote', 'queued', remote);
    if (emergency) {
      await h.seed('local', 'queued');
      await h.seed('old', 'running', remote);
      await h.seed('pending', 'interrupted', remote);
      await h.query("UPDATE agent_runs SET resumed_by = 'missing', error = 'interrupted:crash' WHERE id = 'pending'");
      await h.seed('channel', 'queued', { source: { channel: 'notes' } });
    }
    let release!: () => void;
    h.startup.trackPluginStartup(new Promise<void>(r => { release = r; }), new AbortController().signal);
    vi.useFakeTimers({ toFake: ['Date'] });
    const recovering = h.start();
    try {
      await new Promise(r => setImmediate(r));
      vi.setSystemTime(Date.now() + 11_000);
      expect(h.resolve).not.toHaveBeenCalled();
      if (emergency) {
        const report = await request(h.app, '/agent/remote/estop', 'POST');
        expect(report.aborted.map((r: any) => r.runId).sort()).toEqual(['channel', 'old', 'pending', 'remote']);
        expect(await request(h.app, '/agent/remote/unlock', 'POST')).toMatchObject({ locked: false });
      } else {
        expect(await request(h.app, '/agent/runs/remote/abort', 'POST')).toMatchObject({ settled: true, status: 'aborted' });
      }
      vi.useRealTimers();
      release();
      expect(await recovering).toBe(emergency ? 1 : 0);
      expect((await h.getRun('remote'))?.status).toBe('aborted');
      if (emergency) {
        expect(await h.loops.waitForRunSettlement('local', 8000)).toBe(true);
        expect((await h.getRun('local'))?.status).toBe('done');
        expect((await h.getRun('channel'))?.status).toBe('aborted');
        expect((await h.getRun('old'))?.status).toBe('aborted');
        expect((await h.getRun('pending'))?.status).toBe('aborted');
        expect(await h.getRun('missing')).toBeNull();
        expect(await h.query("SELECT id FROM agent_runs WHERE session_id = 'old'")).toEqual([{ id: 'old' }]);
      } else {
        expect(h.resolve).not.toHaveBeenCalled();
        expect(h.stream).not.toHaveBeenCalled();
      }
      expect(h.tools).not.toHaveBeenCalled();
    } finally {
      release();
      await recovering;
      await Promise.all(h.loops.ownRunIds().map(id => h.loops.waitForRunSettlement(id, 8000)));
      await new Promise(r => setImmediate(r));
      h.db.close();
    }
  });

  it('整批启动失败时独立收尾孤立任务，在线和重连的事件流都收到终态', async () => {
    const h = await recoveryHost();
    const { SELF_OWNER } = await import('../services/runOwner.js');
    await h.seed('lost', 'running');
    await h.seed('stopped', 'running');
    await h.seed('cancelled', 'interrupted');
    await h.query("UPDATE agent_runs SET cancel_requested = 'user' WHERE id IN ('stopped', 'cancelled')");
    await h.seed('active', 'running', {}, 'base', SELF_OWNER);
    writePlugin('lc-broken');
    writeFileSync(path.join(pluginsRoot, 'lc-broken', 'tangu-plugin.json'), JSON.stringify({ id: 'lc-broken', apiVersion: 1, entry: {} }));
    const signal = new AbortController().signal;
    h.startup.trackPluginStartup(h.boot.activateAllPlugins(undefined, signal).then(() => {}), signal);
    const events = () => {
      const req = new IncomingMessage(new Socket());
      req.method = 'GET';
      req.url = '/agent/runs/lost/events';
      req.headers.authorization = 'Bearer local';
      const res = new ServerResponse(req);
      const frames: unknown[] = [];
      res.write = ((body: string) => { if (body.startsWith('data: ')) frames.push(JSON.parse(body.slice(6))); return true; }) as typeof res.write;
      const end = vi.spyOn(res, 'end').mockReturnValue(res);
      h.app(req, res);
      return { frames, end, req };
    };
    const live = events();
    await new Promise(r => setImmediate(r));
    expect(live.end).not.toHaveBeenCalled();
    await h.startup.pluginStartup!.settled;
    void h.start();
    try {
      await vi.waitFor(() => expect(live.end).toHaveBeenCalledTimes(1));
      expect(h.startup.pluginStartup?.status).toBe('failed');
      expect((await h.getRun('lost'))?.status).toBe('interrupted');
      expect((await h.getRun('stopped'))?.status).toBe('aborted');
      expect((await h.getRun('cancelled'))?.status).toBe('aborted');
      expect((await h.getRun('active'))?.status).toBe('running');
      expect(live.frames).toMatchObject([{ type: 'error', payload: { error: 'interrupted', interrupted: 'crash' } }]);
      const replay = events();
      await vi.waitFor(() => expect(replay.end).toHaveBeenCalledTimes(1));
      expect(replay.frames).toEqual(live.frames);
      expect(h.resolve).not.toHaveBeenCalled();
      expect(await h.query("SELECT id FROM agent_runs WHERE session_id = 'lost'")).toEqual([{ id: 'lost' }]);
    } finally {
      live.req.emit('close');
      h.db.close();
    }
  });

  it.each(['directory', 'manifest', 'partial', 'bundle'])('重扫读不完整时保留登记和失败状态，补齐后只按原模型续跑一次 %s', async failure => {
    const h = await recoveryHost();
    const id = 'lc-model';
    const model = 'plugin:lc-model/source/model';
    const bundle = path.join(tmp, 'Work');
    if (failure === 'bundle') {
      delete process.env.TANGU_PLUGINS_DIR;
      process.env.TANGU_BUNDLE_DIRS = JSON.stringify([bundle]);
      pluginsRoot = path.join(bundle, 'tangu-plugins');
      mkdirSync(pluginsRoot, { recursive: true });
      writeFileSync(path.join(bundle, 'manifest.json'), '{"id":"work"}');
    }
    const manifest = path.join(pluginsRoot, id, 'tangu-plugin.json');
    writePlugin(id, { models: true });
    await h.boot.activateAllPlugins();
    const original = readFileSync(manifest);
    await h.seed('previous', 'interrupted', {}, model);
    await h.query("UPDATE agent_runs SET error = 'interrupted:crash' WHERE id = 'previous'");
    const resumed = () => h.query<any[]>("SELECT id, model_id FROM agent_runs WHERE session_id = 'previous' AND id <> 'previous'");
    const signal = new AbortController().signal;
    const activation = h.boot.activateAllPlugins(() => { throw new Error('unavailable'); }, signal);
    h.startup.trackPluginStartup(activation.then(() => {}), signal);
    await h.startup.pluginStartup!.settled;
    expect(h.startup.pluginStartup?.status).toBe('failed');
    const recovering = h.start();
    await new Promise(r => setImmediate(r));
    try {
      if (failure === 'partial') writeFileSync(manifest, '{"id":');
      else if (failure === 'bundle') deniedPath = path.join(bundle, 'manifest.json');
      else deniedPath = failure === 'directory' ? pluginsRoot : manifest;
      await expect(h.boot.rescanPlugins()).rejects.toThrow();
      expect(h.boot.pluginStatus(id).active).toBe(true);
      expect(h.startup.pluginStartup?.status).toBe('failed');
      expect(h.resolve).not.toHaveBeenCalled();
      expect(await resumed()).toEqual([]);
      deniedPath = undefined;
      writeFileSync(manifest, original);
      await h.boot.rescanPlugins();
      await h.boot.rescanPlugins();
      expect(h.startup.pluginStartup).toBeUndefined();
      expect(await recovering).toBe(1);
      const runs = await resumed();
      expect(runs).toEqual([{ id: expect.any(String), model_id: model }]);
      expect(await h.loops.waitForRunSettlement(runs[0].id, 8000)).toBe(true);
      expect(h.resolve.mock.calls.every(([id]) => id === model)).toBe(true);
    } finally {
      deniedPath = undefined;
      if (!h.startup.pluginStartup) await recovering;
      await Promise.all(h.loops.ownRunIds().map(id => h.loops.waitForRunSettlement(id, 8000)));
      await new Promise(r => setImmediate(r));
      h.db.close();
    }
  });

  it('启动已播种，后台激活不再播种，运行中重扫照常播种', async () => {
    const h = await host();
    const seed = vi.spyOn(await import('./bundles.js'), 'seedBundleAgents').mockResolvedValue([]);
    await h.boot.activateAllPlugins(undefined, new AbortController().signal, { bundlesSeeded: true });
    expect(seed).not.toHaveBeenCalled();
    await h.boot.rescanPlugins();
    expect(seed).toHaveBeenCalledTimes(1);
  });
});

describe('plugin Agent settings sources', () => {
  it('revokes on disable, rejects stale registrations and rolls back failed activation', async () => {
    writePlugin('lc-settings', { agentSettings: true });
    writePlugin('lc-settings-failed', { agentSettings: true, throwInActivate: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    const { engineAgentSettings } = await import('./agentSettings.js');
    expect((await engineAgentSettings.read('lc-settings')).fields?.[0].value).toBe('v1');
    expect((await engineAgentSettings.read('lc-settings-failed')).error).toBe('not_exposed');
    const stale = (globalThis as any).__agentSettingsCtx;
    await h.boot.setPluginEnabledLive('lc-settings', false);
    stale.registerAgentSettings({ fields: [], read: () => ({}) });
    expect((await engineAgentSettings.read('lc-settings')).error).toBe('not_exposed');
    await h.boot.setPluginEnabledLive('lc-settings', true);
    expect((await engineAgentSettings.read('lc-settings')).fields?.[0].value).toBe('v1');
  });
});

describe('plugin skill sources', () => {
  it('owns marketplace namespaces and revokes registrations on disable, re-enable and uninstall', async () => {
    writePlugin('lc-skills', { skills: true });
    const ids = ['market-11111111-1111-4111-8111-111111111111', 'market-22222222-2222-4222-8222-222222222222'];
    for (const id of ids) cpSync(path.join(pluginsRoot, 'lc-skills'), path.join(pluginsRoot, id), { recursive: true });
    rmSync(path.join(pluginsRoot, 'lc-skills'), { recursive: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    const { listPluginSkills } = await import('../skills/pluginSkills.js');
    expect((await listPluginSkills()).map(skill => skill.id)).toEqual(ids.map(id => `local:plugin/${id}/external/release`));
    const stale = (globalThis as any).__skillCtx;
    await h.boot.setPluginEnabledLive(ids[1], false);
    stale.registerSkillProvider({ id: 'late', list: async () => [{ id: 'release', name: 'Late', description: '', content: 'stale' }] });
    expect((await listPluginSkills()).map(skill => skill.id)).toEqual([`local:plugin/${ids[0]}/external/release`]);
    await h.boot.setPluginEnabledLive(ids[1], true);
    expect(await listPluginSkills()).toHaveLength(2);
    await h.boot.removePluginLive(ids[1]);
    expect((await listPluginSkills()).map(skill => skill.id)).toEqual([`local:plugin/${ids[0]}/external/release`]);
  });

  it('rolls back a source registered by a failed activation', async () => {
    writePlugin('lc-bad-skills', { skills: true, throwInActivate: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    const { listPluginSkills } = await import('../skills/pluginSkills.js');
    expect(await listPluginSkills()).toEqual([]);
  });
});

describe('plugin model sources', () => {
  it('激活未完成时能读取已有会话和基础目录，完成后目录补齐并挂载路由', async () => {
    writePlugin('lc-notes', { models: true, hangActivateOnce: true, route: '/agent/notes' });
    const h = await host();
    const { createTanguModule } = await import('../index.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const { createSqliteHost } = await import('../adapters/standalone/sqliteHost.js');
    const { toSqliteDDL } = await import('../core/dialectDDL.js');
    const { STANDALONE_SCHEMA } = await import('../db/schemaStandalone.js');
    const { withPluginModelProviders } = await import('../llm/pluginModels.js');
    const { query } = await import('../core/db.js');
    const startup = await import('./startup.js');
    const express = (await import('express')).default;
    const { host: local, db } = createSqliteHost({ dataDir: 'memory', localToken: 'local', userId: 'u1' });
    const brain = withPluginModelProviders({ models: { listGlobalModels: async () => [{ id: 'base' }] }, llm: {} } as any);
    const mod = createTanguModule({ host: local, brain, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    await mod.runMigration();
    await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('Notes','u1','tangu','Notes','base','user')");
    const app = express();
    app.use(mod.userRouter, mod.dataRouter);
    const signal = new AbortController().signal;
    const activation = h.boot.activateAllPlugins(undefined, signal);
    startup.trackPluginStartup(activation.then(() => {}), signal);
    try {
      await vi.waitFor(() => expect((globalThis as any).__release['lc-notes']).toBeTypeOf('function'));
      expect(await request(app, '/agent/sessions')).toMatchObject({ sessions: [{ id: 'Notes' }] });
      expect(await request(app, '/agent/models')).toMatchObject({ pluginStartup: 'loading', models: [{ id: 'base' }] });
      h.boot.attachHostRouters(mod);
      expect(await request(app, '/agent/notes')).toBeNull();
      (globalThis as any).__release['lc-notes']();
      await startup.pluginStartup!.settled;
      const catalog = await request(app, '/agent/models');
      expect(catalog.pluginStartup).toBeUndefined();
      expect(catalog.models.map((m: any) => m.id)).toContain('plugin:lc-notes/source/model');
      expect(await request(app, '/agent/notes')).toEqual({ tag: 'v1' });
    } finally {
      (globalThis as any).__release['lc-notes']?.();
      await activation;
      db.close();
    }
  }, 15000);

  it('整批激活失败仍处理遗留任务，重扫成功后启动一次巡检并恢复路由', async () => {
    const h = await host();
    const express = (await import('express')).default;
    const { createTanguModule } = await import('../index.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const startup = await import('./startup.js');
    const muse = vi.spyOn(await import('../services/muse.js'), 'startMuseSupervisor').mockImplementation(() => {});
    const recover = vi.spyOn(await import('../services/agentLoop.js'), 'recoverQueuedRuns').mockResolvedValue(0);
    vi.spyOn(await import('../services/childSessions.js'), 'deliverPendingChildReports').mockResolvedValue(undefined);
    vi.spyOn(await import('../llm/sleepDetector.js'), 'startSleepDetector').mockImplementation(() => {});
    vi.spyOn(await import('../core/phoneMode.js'), 'backgroundGates').mockReturnValue({ muse: true, inbox: false, browserBridge: false, sandboxJanitors: false });
    const profile = createTanguProfile({ sandboxMode: 'none' });
    const mod = createTanguModule({ host: {} as any, brain: {} as any, billing: {} as any,
      profile: { ...profile, capabilities: { ...profile.capabilities, hostExec: false } } });
    const app = express();
    app.use(mod.userRouter);
    const signal = new AbortController().signal;
    const activation = h.boot.activateAllPlugins(() => { throw new Error('unavailable'); }, signal);
    startup.trackPluginStartup(activation.then(() => {}), signal);
    try {
      mod.startBackgroundTasks({ sandbox: false, historian: false, profilePolling: false, eventRetention: false });
      await startup.pluginStartup!.settled;
      expect(startup.pluginStartup?.status).toBe('failed');
      expect(muse).not.toHaveBeenCalled();
      expect(recover).toHaveBeenCalledTimes(1);
      h.boot.attachHostRouters(mod);
      writePlugin('lc-route', { route: '/agent/notes' });
      await h.boot.rescanPlugins();
      await h.boot.rescanPlugins();
      expect(startup.pluginStartup).toBeUndefined();
      expect(muse).toHaveBeenCalledTimes(1);
      expect(recover).toHaveBeenCalledTimes(1);
      expect(await request(app, '/agent/notes')).toEqual({ tag: 'v1' });
    } finally { vi.restoreAllMocks(); }
  }, 15000);

  it('后台激活期间不提供未确认启用的工具、模型、技能和设置,完成后只给启用项', async () => {
    writePlugin('lc-off', { defaultEnabled: false, models: true, skills: true });
    writePlugin('lc-pending', { hangActivateOnce: true, models: true, skills: true, agentSettings: true });
    const h = await host();
    await visibleTools(h);
    const { listPluginModels } = await import('../llm/pluginModels.js');
    const { listPluginSkills } = await import('../skills/pluginSkills.js');
    const { engineAgentSettings } = await import('./agentSettings.js');
    const ready = h.boot.activateAllPlugins(undefined, new AbortController().signal);
    await vi.waitFor(() => expect((globalThis as any).__release['lc-pending']).toBeTypeOf('function'), { timeout: 5000 });
    try {
      expect(await visibleTools(h)).toEqual([]);
      expect(await listPluginModels()).toEqual([]);
      expect(await listPluginSkills()).toEqual([]);
      expect(engineAgentSettings.hasAny()).toBe(false);
      expect((await engineAgentSettings.read()).plugins).toEqual([]);
      expect(await engineAgentSettings.read('lc-pending')).toEqual({ kind: 'plugin_settings', source: 'engine', error: 'not_exposed' });
    } finally {
      (globalThis as any).__release['lc-pending']();
      await ready;
    }
    expect(await visibleTools(h)).toEqual(['lc_pending_tool']);
    expect((await listPluginModels()).map(m => m.id)).toEqual(['plugin:lc-pending/source/model']);
    expect((await listPluginSkills()).map(s => s.sourcePluginId)).toEqual(['lc-pending']);
    expect(engineAgentSettings.hasAny()).toBe(true);
    expect((await engineAgentSettings.read()).plugins?.map(p => p.id)).toEqual(['lc-pending']);
    expect((await engineAgentSettings.read('lc-pending')).fields?.[0].value).toBe('v1');
  });

  it('激活中可用自己的工具保存计划，工具对外仍要等启用检查', async () => {
    writePlugin('lc-schedule', { schedule: true });
    const h = await host();
    await visibleTools(h);
    await h.boot.activateAllPlugins(undefined, new AbortController().signal);
    expect(h.boot.pluginStatus('lc-schedule').active).toBe(true);
    const { loadTriggers } = await import('../services/museTriggers.js');
    expect((await loadTriggers()).find(t => t.id === 'plugin:lc-schedule:report')?.actions?.[0]).toMatchObject({ tool: 'lc_schedule_tool' });
  });

  it('等待停用时关停，不再向仍在运行的实例发布声明的贡献', async () => {
    writePlugin('lc-a', { mcp: { notes: { command: 'node' } } });
    writePlugin('lc-off', { defaultEnabled: false, hangDeactivateOnce: true });
    const h = await host();
    const pm = await import('../mcp/pluginServers.js');
    const addServers = vi.fn();
    pm.bindPluginMcp({ addServers } as any);
    const ac = new AbortController();
    const ready = h.boot.activateAllPlugins(undefined, ac.signal);
    await vi.waitFor(() => expect((globalThis as any).__release['lc-off']).toBeTypeOf('function'), { timeout: 5000 });
    ac.abort();
    (globalThis as any).__release['lc-off']();
    await ready;
    expect(addServers).not.toHaveBeenCalled();
    pm.bindPluginMcp(null);
  });

  it('关停后不再激活下一个插件', async () => {
    writePlugin('lc-a', { hangActivateOnce: true });
    writePlugin('lc-b');
    const h = await host();
    const ac = new AbortController();
    const ready = h.boot.activateAllPlugins(undefined, ac.signal);
    await vi.waitFor(() => expect((globalThis as any).__release['lc-a']).toBeTypeOf('function'), { timeout: 5000 });
    ac.abort();
    (globalThis as any).__release['lc-a']();
    await ready;
    expect(lc()).toEqual(['activate:lc-a:v1', 'deactivate:lc-a:v1']);
    expect(h.boot.pluginStatus('lc-a').active).toBe(false);
  });

  it('保留转发设置的通道也必须等插件通过启用检查才收到收件箱正文', async () => {
    writePlugin('lc-off', { defaultEnabled: false, channel: true });
    writePlugin('lc-pending', { channel: true, hangActivateOnce: true });
    const h = await host();
    await visibleTools(h);
    const { channelHub } = await import('../channels/hub.js');
    const { ChannelService } = await import('../channels/service.js');
    const settings = await import('../channels/config.js');
    const read = settings.channelSettings;
    vi.spyOn(settings, 'channelSettings').mockImplementation(kind => ({
      ...read(kind), enabled: kind.startsWith('lc-'), inboxForward: { enabled: true, senders: 'all' },
    }));
    const send = vi.spyOn(ChannelService.prototype, 'sendToOwner').mockResolvedValue({ ok: true });
    const ready = h.boot.activateAllPlugins(undefined, new AbortController().signal);
    const forward = () => channelHub.forwardInbox({ userId: 'u1', title: 'Notes', body: 'Work', senderKind: 'system' });
    try {
      await vi.waitFor(() => expect((globalThis as any).__release['lc-pending']).toBeTypeOf('function'));
      forward();
      expect(send).not.toHaveBeenCalled();
      (globalThis as any).__release['lc-pending']();
      await ready;
      forward();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.contexts[0]).toBe(channelHub.service('lc-pending'));
    } finally {
      (globalThis as any).__release['lc-pending']?.();
      await ready;
      vi.restoreAllMocks();
    }
  });

  it('后台激活完成前不启动通道或连接常驻引擎,完成后只启动启用的通道一次', async () => {
    writePlugin('lc-off', { defaultEnabled: false, channel: true });
    writePlugin('lc-pending', { channel: true, resident: true, hangActivateOnce: true });
    const h = await host();
    await visibleTools(h);
    const { channelHub } = await import('../channels/hub.js');
    const { residentHostFor, residentModelSeesImages } = await import('../engines/residentHosts.js');
    const boot = vi.spyOn(channelHub as any, 'bootChannel').mockResolvedValue(undefined);
    await channelHub.startAll();
    boot.mockClear();
    const ready = h.boot.activateAllPlugins(undefined, new AbortController().signal);
    await vi.waitFor(() => expect((globalThis as any).__release['lc-pending']).toBeTypeOf('function'), { timeout: 5000 });
    const settled = vi.fn();
    const connection = residentHostFor('lc-pending')!.host.connect().then(settled);
    try {
      expect(boot).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      expect(lc()).not.toContain('connect:lc-pending');
      expect(await residentModelSeesImages('lc-pending', 'model')).toBeUndefined();
      for (const kind of ['lc-off', 'lc-pending']) {
        expect(channelHub.has(kind)).toBe(false);
        expect(channelHub.kinds()).not.toContain(kind);
        expect(channelHub.channelOwner(kind)).toBeUndefined();
        expect(() => channelHub.service(kind)).toThrow(/unknown channel/);
      }
    } finally {
      (globalThis as any).__release['lc-pending']();
      await ready;
    }
    await vi.waitFor(() => expect(boot.mock.calls).toEqual([['lc-pending']]));
    expect(channelHub.has('lc-off')).toBe(false);
    expect(channelHub.has('lc-pending')).toBe(true);
    await connection;
    expect(lc().filter(s => s === 'connect:lc-pending')).toHaveLength(1);
    expect(await residentModelSeesImages('lc-pending', 'model')).toBe(true);
    boot.mockRestore();
  });

  it('removes native catalog entries on disable, ignores stale registrations and restores on re-enable', async () => {
    writePlugin('lc-models', { models: true });
    const h = await host();
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const { withPluginModelProviders } = await import('../llm/pluginModels.js');
    const brain = withPluginModelProviders({ models: { listGlobalModels: async () => [] }, llm: {} } as any);
    const profile = createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ host: {} as any, brain, billing: {} as any, profile });
    await h.boot.activateAllPlugins();
    const { listModelCatalog } = await import('../services/modelCatalog.js');
    expect((await listModelCatalog(profile)).models.map(m => m.id)).toEqual(['plugin:lc-models/source/model']);
    const stale = (globalThis as any).__modelCtx;
    await h.boot.setPluginEnabledLive('lc-models', false);
    stale.registerModelProvider({ id: 'late' });
    expect((await listModelCatalog(profile)).models).toEqual([]);
    await h.boot.setPluginEnabledLive('lc-models', true);
    expect((await listModelCatalog(profile)).models.map(m => m.id)).toEqual(['plugin:lc-models/source/model']);
    await h.boot.removePluginLive('lc-models');
    expect((await listModelCatalog(profile)).models).toEqual([]);
  });

  it('rolls back failed activations and refuses non-local registration', async () => {
    writePlugin('lc-bad-models', { models: true, throwInActivate: true });
    const h = await host();
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const { listPluginModels } = await import('../llm/pluginModels.js');
    const profile = createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ host: {} as any, brain: {} as any, billing: {} as any, profile });
    await h.boot.activateAllPlugins();
    expect(await listPluginModels()).toEqual([]);
    writePlugin('lc-cloud-models', { models: true });
    profile.capabilities.hostExec = false;
    await h.boot.rescanPlugins();
    expect(await listPluginModels()).toEqual([]);
  });
});

describe('UUID marketplace engine identity', () => {
  it('keeps same-manifest metadata and tools separate, while SDK calls accept their declared names', async () => {
    writePlugin('lc-shared');
    const source = path.join(pluginsRoot, 'lc-shared');
    const file = path.join(source, 'dist', 'index.js');
    writeFileSync(file, readFileSync(file, 'utf8').replace('activate(ctx) {', 'activate(ctx) { globalThis.__marketContexts ||= {}; globalThis.__marketContexts[ctx.paths.pluginDir] = ctx;').replace("name: 'lc_shared_tool',", "name: 'lc_shared_tool', capabilities: { automationSafe: true },"));
    const ids = ['market-11111111-1111-4111-8111-111111111111', 'market-22222222-2222-4222-8222-222222222222'];
    for (const id of ids) cpSync(source, path.join(pluginsRoot, id), { recursive: true });
    rmSync(source, { recursive: true });
    const h = await host(); await h.boot.activateAllPlugins();
    for (const id of ids) expect(h.registry.getPluginMeta(id)?.id).toBe(id);
    const providers = h.tools.listToolProviders().filter(p => p.id.includes('market-'));
    expect(providers.length).toBe(2);
    const tools = providers.flatMap(p => p.tools());
    expect(new Set(tools.map(t => t.name)).size).toBe(2);
    expect(tools.every(t => t.definition.function.name === t.name && t.name.length <= 64)).toBe(true);
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    configureTangu({ host: {} as any, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    for (const id of ids) {
      const ctx = (globalThis as any).__marketContexts[path.join(pluginsRoot, id)];
      await expect(ctx.sdk.runs.start({ userId: 'u1', prompt: 'Test', cwd: tmp, requestId: 'bad', toolNames: ['lc_shared_tool'] })).rejects.toThrow('Invalid task session');
      await expect(ctx.sdk.runs.start({ userId: 'u1', prompt: 'Test', cwd: tmp, toolNames: ['foreign_tool'] })).rejects.toThrow('Only this plugin');
      await expect(ctx.sdk.automation.save('../bad', { description: 'Test', type: 'every', interval: '1h', tool: 'lc_shared_tool', args: {}, enabled: true })).rejects.toThrow('Invalid schedule key');
    }
    await h.boot.setPluginEnabledLive(ids[0], false);
    expect(h.tools.listToolProviders().filter(p => p.id.includes('market-') && p.tools().length).length).toBe(1);
    delete (globalThis as any).__marketContexts;
  });
});

describe('manifest mcpServers', () => {
  it('只给收敛后在跑的插件起(启动期随即休眠的不拉子进程);停用撤下,再启用重新加', async () => {
    const stopHook = { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] };
    writePlugin('lc-m', { mcp: { srv: { command: 'node', args: ['${pluginDir}/s.js'] } }, hooks: stopHook });
    writePlugin('lc-moff', { defaultEnabled: false, mcp: { srv2: { command: 'node' } }, hooks: stopHook });
    const h = await host();
    const pm = await import('../mcp/pluginServers.js');
    const hk = await import('../hooks/config.js');
    const hookOwners = () => hk.discoverHooks({ events: {}, state: {} }, 'Stop').map((x) => x.plugin?.id);
    const calls: string[] = [];
    pm.bindPluginMcp({
      addServers: (o: { id: string }, s: Record<string, { args?: string[]; cwd?: string }>) => calls.push(`add:${o.id}:${Object.keys(s)}:${typeof s.srv?.args?.[0] === 'string' && path.resolve(s.srv.args[0]) === path.join(pluginsRoot, 'lc-m', 's.js')}:${s.srv?.cwd === path.join(pluginsRoot, 'lc-m')}`),
      removeServers: async (id: string) => { calls.push(`remove:${id}`); },
    } as any);
    await h.boot.activateAllPlugins();
    expect(calls).toEqual(['add:lc-m:srv:true:true']);
    expect(hookOwners()).toEqual(['lc-m']); // 随即休眠的 lc-moff 没挂上
    await h.boot.setPluginEnabledLive('lc-m', false);
    expect(calls.at(-1)).toBe('remove:lc-m');
    expect(hookOwners()).toEqual([]);
    await h.boot.setPluginEnabledLive('lc-moff', true);
    expect(calls.at(-1)).toBe('add:lc-moff:srv2:false:false');
    await h.boot.setPluginEnabledLive('lc-m', true);
    expect(calls.at(-1)).toBe('add:lc-m:srv:true:true');
    pm.bindPluginMcp(null);
  });
});

describe('启停', () => {
  it('停用 → 调 deactivate、工具撤下(槽位保留);再启用 → 同一模块再 activate、工具回到原位', async () => {
    writePlugin('lc-a');
    writePlugin('lc-b');
    writePlugin('lc-off', { defaultEnabled: false });
    const h = await host();
    await h.boot.activateAllPlugins();
    // 未启用的启动期也激活一次(meta / defaultEnabled 只有激活后才知道),随即休眠
    expect(lc()).toEqual(['activate:lc-a:v1', 'activate:lc-b:v1', 'activate:lc-off:v1', 'deactivate:lc-off:v1']);
    expect(await visibleTools(h)).toEqual(['lc_a_tool', 'lc_b_tool']);
    expect(h.registry.getPluginMeta('lc-off')).toMatchObject({ id: 'lc-off', name: 'lc-off' }); // 休眠仍列出
    expect(h.registry.getPluginMeta('lc-off')!.toolProvider).toBeUndefined();

    await h.boot.setPluginEnabledLive('lc-a', false);
    expect(lc().at(-1)).toBe('deactivate:lc-a:v1');
    expect(await visibleTools(h)).toEqual(['lc_b_tool']);
    expect(h.tools.listToolProviders().map((p) => p.id).filter((id) => id.startsWith('plugin:lc'))).toEqual(['plugin:lc-a', 'plugin:lc-b', 'plugin:lc-off']); // 槽位还在(空)
    expect(h.boot.pluginStatus('lc-a')).toEqual({ active: false, version: '1.0.0' }); // 是停用不是等前置:没有 waitingFor

    await h.boot.setPluginEnabledLive('lc-a', true);
    expect(lc().at(-1)).toBe('activate:lc-a:v1');
    expect(await visibleTools(h)).toEqual(['lc_a_tool', 'lc_b_tool']); // 回原位,不是追加到 lc_b 之后
    expect((globalThis as any).__lcImports['lc-a']).toBe(1); // 再启用复用同一模块对象,没重 import

    await h.boot.setPluginEnabledLive('lc-off', true);
    expect(await visibleTools(h)).toEqual(['lc_a_tool', 'lc_b_tool', 'lc_off_tool']);
    expect(h.boot.pluginStatus('lc-off').active).toBe(true);
  });

  it('绕过 setPluginEnabledLive 直接落盘开关(通道开语音那条路)→ 照样当场激活 / 休眠', async () => {
    writePlugin('lc-direct', { defaultEnabled: false });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(h.boot.pluginStatus('lc-direct').active).toBe(false);
    const store = await import('./settingsStore.js');
    await store.setPluginEnabled('lc-direct', true);
    await vi.waitFor(() => expect(h.boot.pluginStatus('lc-direct').active).toBe(true));
    expect(await visibleTools(h)).toEqual(['lc_direct_tool']);
    await store.setPluginEnabled('lc-direct', false);
    await vi.waitFor(() => expect(h.boot.pluginStatus('lc-direct').active).toBe(false));
    expect(await visibleTools(h)).toEqual([]);
  });

  it('activate 抛错:半截注册回滚、休眠带 lastError、调一次 deactivate 收尾;重扫不重试,显式拨开关才重试', async () => {
    writePlugin('lc-bad', { throwInActivate: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(lc()).toEqual(['activate:lc-bad:v1', 'deactivate:lc-bad:v1']);
    expect(await visibleTools(h)).toEqual([]); // 抛错前 registerPlugin 带进来的工具已撤
    expect(h.registry.getPluginMeta('lc-bad')).toBeDefined(); // 仍列出,好让用户看到 lastError
    expect(h.boot.pluginStatus('lc-bad')).toMatchObject({ active: false, lastError: 'boom' });

    await h.boot.rescanPlugins(); // 代码没变 → 不自动重试
    expect(lc()).toHaveLength(2);
    await h.boot.setPluginEnabledLive('lc-bad', true); // 显式拨开关 → 重试(仍抛)
    expect(lc().filter((x) => x.startsWith('activate:'))).toHaveLength(2);
    expect(h.boot.pluginStatus('lc-bad').lastError).toBe('boom');
  });
});

describe('限时、隔离与归属(Codex 10-02)', () => {
  it('activate 吊死:不堵生命周期链,超时记失败;那次没落定前拨开关也不叠第二份,落定后才起', async () => {
    writePlugin('lc-hang', { hangActivateOnce: true });
    writePlugin('lc-ok');
    const h = await host();
    h.boot.lifecycleTimeouts.activateMs = 150;
    await h.boot.activateAllPlugins(); // 没被吊住
    expect(h.boot.pluginStatus('lc-hang')).toMatchObject({ active: false, lastError: 'activate timed out after 150ms' });
    expect(await visibleTools(h)).toEqual(['lc_ok_tool']); // 吊住前登记的工具已撤
    await h.boot.setPluginEnabledLive('lc-ok', false); // 链没被堵
    await h.boot.setPluginEnabledLive('lc-hang', true); // 显式重试:上一次 activate 还挂着 → 不起第二份
    expect(h.boot.pluginStatus('lc-hang')).toEqual({ active: false, version: '1.0.0', settling: true });
    expect(lc().filter((x) => x.startsWith('activate:lc-hang'))).toHaveLength(1);
    (globalThis as any).__release['lc-hang']();
    await vi.waitFor(() => expect(h.boot.pluginStatus('lc-hang').active).toBe(true));
    expect(lc().filter((x) => x.startsWith('activate:lc-hang'))).toHaveLength(2);
    expect(await visibleTools(h)).toEqual(['lc_hang_tool']);
  });

  it('deactivate 超时:照常拆完;那次没落定前再启用不起(迟到的收尾会清掉新实例),落定后才起', async () => {
    writePlugin('lc-slow', { hangDeactivateOnce: true });
    const h = await host();
    h.boot.lifecycleTimeouts.deactivateMs = 150;
    await h.boot.activateAllPlugins();
    await h.boot.setPluginEnabledLive('lc-slow', false);
    expect(await visibleTools(h)).toEqual([]); // 超时也照常撤
    await h.boot.setPluginEnabledLive('lc-slow', true);
    expect(h.boot.pluginStatus('lc-slow')).toEqual({ active: false, version: '1.0.0', settling: true });
    expect(lc()).toEqual(['activate:lc-slow:v1', 'deactivate:lc-slow:v1']);
    (globalThis as any).__release['lc-slow']();
    await vi.waitFor(() => expect(h.boot.pluginStatus('lc-slow').active).toBe(true));
    expect(lc()).toEqual(['activate:lc-slow:v1', 'deactivate:lc-slow:v1', 'activate:lc-slow:v1']);
  });

  it('两个插件撞了同一个 provider id:后注册的覆盖;前者停用不清掉后者的工具', async () => {
    writePlugin('lc-a', { providerId: 'plugin:shared' });
    writePlugin('lc-b', { providerId: 'plugin:shared' });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(await visibleTools(h)).toEqual(['lc_b_tool']);
    // 名下工具只报此刻真归它的:被覆盖的一方不报,桌面不许它给 lc_b_tool 挂结果卡片
    expect(h.boot.pluginStatus('lc-a').tools).toBeUndefined();
    expect(h.boot.pluginStatus('lc-b').tools).toEqual(['lc_b_tool']);
    await h.boot.setPluginEnabledLive('lc-a', false);
    expect(await visibleTools(h)).toEqual(['lc_b_tool']);
    await h.boot.setPluginEnabledLive('lc-b', false);
    expect(await visibleTools(h)).toEqual([]);
  });

  it('不同 provider 注册同名工具:名下工具谁都不报(桌面不许任何一家给它挂结果卡片);一家停用后另一家才报', async () => {
    writePlugin('lc-a', { toolName: 'same_tool' });
    writePlugin('lc-b', { toolName: 'same_tool' });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(h.boot.pluginStatus('lc-a').tools).toBeUndefined();
    expect(h.boot.pluginStatus('lc-b').tools).toBeUndefined();
    await h.boot.setPluginEnabledLive('lc-a', false);
    expect(h.boot.pluginStatus('lc-b').tools).toEqual(['same_tool']);
  });

  it.skipIf(!GRAPH)('只改 helper(入口与版本都没动)也算换了代码:整图换代,工具读到新 helper', async () => {
    writePlugin('lc-rel', { relative: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    writeFileSync(path.join(pluginsRoot, 'lc-rel', 'dist', 'helper.js'), 'export const helperTag = "v2-changed";\n');
    expect(await h.boot.rescanPlugins()).toMatchObject({ reloadedIds: ['lc-rel'], needsRestart: false });
    expect(await execTool(h, 'lc_rel_tool')).toBe('v2-changed');
  });

  it('热升级判定:单文件照热升;多文件 ESM 有模块钩子才热升;CommonJS / 自带 node_modules / 没钩子时引入写法再隐蔽也认得出', async () => {
    const { cannotHotSwap } = await import('./loader.js');
    const probe = (code: string, extra: { files?: Record<string, string>; links?: Record<string, string>; esm?: boolean } = {}): boolean => {
      const dir = mkdtempSync(path.join(tmp, 'hs-'));
      writeFileSync(path.join(dir, 'index.js'), code);
      if (extra.esm !== false) writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      for (const [name, body] of Object.entries(extra.files ?? {})) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), body);
      }
      for (const [name, target] of Object.entries(extra.links ?? {})) symlinkSync(target, path.join(dir, name), 'dir');
      return cannotHotSwap({ dir, entryUrl: pathToFileURL(path.join(dir, 'index.js')).href } as any);
    };
    const single = "import fs from 'node:fs'; await import('node:path'); console.log(import.meta.url)";
    expect(probe(single)).toBe(false);
    expect(probe('module.exports = { activate() {} }', { esm: false })).toBe(true);
    expect(probe("import { a } from /* c */ './h.js'", { files: { 'h.js': 'export const a = 1' } })).toBe(!GRAPH); // 有钩子整图换代
    expect(probe("import { a } from './h.js'", { esm: false, files: { 'h.js': 'exports.a = 1' } })).toBe(true); // 非 module 作用域
    expect(probe("import h from './h.cjs'", { files: { 'h.cjs': 'module.exports = 1' } })).toBe(true);
    expect(probe("import { a } from './h.js'", { files: { 'h.js': "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); export const a = require('./x.json')" } })).toBe(true);
    expect(probe("import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); require('node:fs')")).toBe(false); // esbuild banner 那种
    expect(probe(single, { files: { 'node_modules/dep/index.js': '' } })).toBe(true);
    expect(probe("import { a } from './lib/h.js'", { files: { 'lib/package.json': '{}', 'lib/h.js': 'exports.a = 1' } })).toBe(true); // 子作用域 CommonJS
    // Codex 10-02 第二轮:证明不了整张模块图都会换代 → 需重启
    const helper = { 'h.js': 'export const a = 1' };
    expect(probe("import { a } from './h.js'; import s from '../shared.mjs'", { files: helper })).toBe(true); // 引到插件根外
    expect(probe("import { a } from './h.js'; await import('/opt/x.js')", { files: helper })).toBe(true); // 绝对路径
    expect(probe("import { a } from './h.js'; const m = await import(url)", { files: helper })).toBe(true); // import(变量)
    expect(probe("import { a } from './dist/h.js'", { files: { 'dist/h.js': "import d from 'dep'; export const a = d", 'dist/node_modules/dep/index.cjs': 'module.exports = 1' } })).toBe(true); // 深层 node_modules
    expect(probe("import h from './.lib/helper.cjs'", { files: { '.lib/helper.cjs': 'module.exports = 1' } })).toBe(true); // 点目录里的 CommonJS
    expect(probe("import { a } from './h.js'", { files: { 'h.js': "import { createRequire } from 'node:module'; const req = createRequire(import.meta.url); export const a = req('./r.mjs')", 'r.mjs': 'export default 1' } })).toBe(true); // 改了名的 require
    expect(probe("import { createRequire as cr } from 'node:module'; const load = cr(import.meta.url); load('./x.json')")).toBe(true); // 改名导入 + 改名调用,单文件也拦
    expect(probe("import { createRequire } from 'node:module'; createRequire(import.meta.url)('./x.json')")).toBe(true); // 当场调用
    expect(probe("import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url); require('node:fs'); __require('node:path')")).toBe(false); // CU 的 esbuild banner
    // 误报回归(10-02 拿本机全部引擎插件实测:stickers / beacon-engine 被误判需重启)
    expect(probe("export default { description: 'Path of the image to import (relative to the working dir)' }")).toBe(false); // 文案里的 import (
    expect(probe("// we could import (lazily) later\nexport const a = 1")).toBe(false); // 注释里的 import (
    expect(probe("import { createRequire } from 'node:module'; export const D = createRequire(import.meta.url)('node:sqlite').DatabaseSync")).toBe(false); // 当场调用只拿内置
    expect(probe("export const r = (loader) => loader.import(name)")).toBe(false); // 方法调用
    const outside = mkdtempSync(path.join(tmp, 'hs-ext-'));
    writeFileSync(path.join(outside, 'h.js'), 'export const a = 1');
    expect(probe("import { a } from './lib/h.js'", { links: { lib: outside } })).toBe(true); // 软链出去
    process.env.TANGU_PLUGIN_GRAPH_SWAP = '0'; // 没钩子:只认单文件
    expect(probe("import { a } from /* c */ './h.js'")).toBe(true);
    expect(probe("await import(/* c */ './h.js')")).toBe(true);
    expect(probe('const m = await import(url)')).toBe(true);
    expect(probe(single)).toBe(false);
  });

  it('热换代封顶:本进程换代满 20 次后按需重启处理(旧模块卸不掉)', async () => {
    writePlugin('lc-gen');
    const h = await host();
    await h.boot.activateAllPlugins();
    let n = 0;
    for (; n < 25; n++) {
      writePlugin('lc-gen', { tag: `g${n}`, version: `1.0.${n + 1}` });
      if ((await h.boot.rescanPlugins()).needsRestart) break;
    }
    expect(n).toBe(20);
    expect(await execTool(h, 'lc_gen_tool')).toBe('g19'); // 老实例照跑
  });
});

describe('requiresPlugins 依赖', () => {
  it('前置停用 → 依赖者(及其下游)先于前置休眠(off / waiting);前置启用 → 按拓扑序级联回来;missing / version / cycle', async () => {
    writePlugin('lc-base', { version: '1.5.0' });
    writePlugin('lc-dep', { requires: ['lc-base'] });
    writePlugin('lc-top', { requires: ['lc-dep'] });
    writePlugin('lc-ver', { requires: [{ id: 'lc-base', minVersion: '2.0.0', market: 'ignored' }] });
    writePlugin('lc-miss', { requires: ['lc-nope'] });
    writePlugin('lc-cy1', { requires: ['lc-cy2'] });
    writePlugin('lc-cy2', { requires: ['lc-cy1'] });
    const h = await host();
    await h.boot.activateAllPlugins();
    const st = h.boot.pluginStatus;

    expect(await visibleTools(h)).toEqual(['lc_base_tool', 'lc_dep_tool', 'lc_top_tool']);
    expect(st('lc-dep')).toEqual({ active: true, version: '1.0.0', requiresPlugins: [{ id: 'lc-base' }], tools: ['lc_dep_tool'] });
    expect(st('lc-ver').waitingFor).toEqual([{ id: 'lc-base', reason: 'version', minVersion: '2.0.0', have: '1.5.0' }]);
    expect(st('lc-miss').waitingFor).toEqual([{ id: 'lc-nope', reason: 'missing' }]);
    expect(st('lc-cy1').waitingFor).toEqual([{ id: 'lc-cy2', reason: 'cycle' }]);
    expect(st('lc-cy2').waitingFor).toEqual([{ id: 'lc-cy1', reason: 'cycle' }]);
    for (const id of ['lc-ver', 'lc-miss', 'lc-cy1', 'lc-cy2']) expect(lc()).toContain(`deactivate:${id}:v1`);

    let mark = lc().length;
    await h.boot.setPluginEnabledLive('lc-base', false);
    expect(lc().slice(mark)).toEqual(['deactivate:lc-top:v1', 'deactivate:lc-dep:v1', 'deactivate:lc-base:v1']); // 依赖者先停
    expect(st('lc-dep')).toMatchObject({ active: false, waitingFor: [{ id: 'lc-base', reason: 'off' }] });
    expect(st('lc-top')).toMatchObject({ active: false, waitingFor: [{ id: 'lc-dep', reason: 'waiting' }] });
    expect(st('lc-base').waitingFor).toBeUndefined(); // 自己被关的不给 waitingFor
    expect(await visibleTools(h)).toEqual([]);

    mark = lc().length;
    await h.boot.setPluginEnabledLive('lc-base', true);
    expect(lc().slice(mark)).toEqual(['activate:lc-base:v1', 'activate:lc-dep:v1', 'activate:lc-top:v1']);
    expect(await visibleTools(h)).toEqual(['lc_base_tool', 'lc_dep_tool', 'lc_top_tool']);

    // 装上缺的前置 → 依赖者自动激活
    writePlugin('lc-nope');
    const r = await h.boot.rescanPlugins();
    expect(r.addedIds).toEqual(['lc-nope']);
    expect(st('lc-miss')).toMatchObject({ active: true });
    expect(st('lc-miss').waitingFor).toBeUndefined();
  });
});

describe('热路由', () => {
  it('mount 之前激活的插件路由在 mount 时补挂;mount 之后经 rescan 激活的即时可达;停用后落空(404),再启用回来', async () => {
    writePlugin('lc-early', { route: '/agent/lc-early' });
    const h = await host();
    const mount = await h.boot.activateAllPlugins();
    const express = (await import('express')).default;
    const routers = { userRouter: express.Router(), dataRouter: express.Router(), adminRouter: express.Router() };
    routers.userRouter.get('/agent/core', (_req, res) => { res.json({ core: true }); });
    mount(routers);
    const app = express();
    app.use('/', routers.userRouter);
    app.use('/', routers.dataRouter);
    const { base, server } = await listen(app);
    try {
      expect(await (await fetch(`${base}/agent/lc-early`)).json()).toEqual({ tag: 'v1' });
      expect((await fetch(`${base}/agent/lc-hot`)).status).toBe(404);

      writePlugin('lc-route', { route: '/agent/lc-hot' });
      const r = await h.boot.rescanPlugins();
      expect(r).toEqual({ addedIds: ['lc-route'], reloadedIds: [], removedIds: [], needsRestart: false });
      expect(h.registry.pluginsNeedingRestart.size).toBe(0);
      const res = await fetch(`${base}/agent/lc-hot`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ tag: 'v1' });
      expect((await fetch(`${base}/agent/core`)).status).toBe(200); // 核心路由不受影响

      await h.boot.setPluginEnabledLive('lc-route', false);
      expect((await fetch(`${base}/agent/lc-hot`)).status).toBe(404);
      expect((await fetch(`${base}/agent/lc-early`)).status).toBe(200);
      await h.boot.setPluginEnabledLive('lc-route', true);
      expect((await fetch(`${base}/agent/lc-hot`)).status).toBe(200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('捆绑包里的引擎插件:通道归属按发现目录记', () => {
  it('归属取目录,不取插件自报;ctx 上有能力探测的键', async () => {
    delete process.env.TANGU_PLUGINS_DIR;
    const shared = path.join(tmp, 'shared');
    process.env.TANGU_HOME = path.join(shared, 'tangu');
    mkdirSync(process.env.TANGU_HOME, { recursive: true });
    const bundle = path.join(shared, 'plugins', 'acme-chat');
    const dir = path.join(bundle, 'tangu-plugins', 'lc-chan');
    mkdirSync(path.join(dir, 'dist'), { recursive: true });
    writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ id: 'acme', name: 'x', version: '1.0.0' }));
    writeFileSync(path.join(dir, 'tangu-plugin.json'), JSON.stringify({ id: 'lc-chan', name: 'lc-chan', version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' }));
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(path.join(dir, 'dist', 'index.js'), `export default { activate(ctx) {
  ctx.registerPlugin({ id: 'lc-chan', name: 'lc-chan', description: JSON.stringify({ ...ctx.channelCapabilities, ...ctx.toolCapabilities }) });
  ctx.registerChannel({
    multiPeer: true, owner: { engine: 'forged', bundle: 'forged' },
    driver: { kind: 'lcchan', start: async () => {}, stop() {}, status: () => [], send: async () => ({ ok: true }), verify: async () => ({ accountId: 'a', label: 'a' }) },
    name: { zh: 'x', en: 'x' }, fields: [],
  });
} };\n`);
    const h = await host();
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
    const hostStub: any = new Proxy({}, { get: () => () => [] });
    configureTangu({ host: hostStub, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await h.boot.activateAllPlugins();
    const { channelHub } = await import('../channels/hub.js');
    expect(h.boot.pluginRuntime('lc-chan')).toMatchObject({ source: 'bundle', slug: 'acme-chat', state: 'active' });
    expect(channelHub.has('lcchan')).toBe(true);
    const st = (await channelHub.statusAll('u1')).find((c) => c.kind === 'lcchan');
    expect(st.plugin.owner).toEqual({ engine: 'lc-chan', bundle: 'acme-chat' });
    expect(st.plugin.multiPeer).toBe(true);
    const { getPluginMeta } = await import('./registry.js');
    expect(JSON.parse(String(getPluginMeta('lc-chan')?.description))).toEqual({ multiPeer: true, agentPin: true, sendApproval: true, workspace: true, remoteWorkspace: true, approvalEdit: true });
  });
});

describe('捆绑包里的引擎插件:scoped 路由挂在安装目录名下', () => {
  it('目录名和包清单里的 id 不一样时路由跟目录名走 —— 桌面拼请求路径用的也必须是目录名(商店按 install_slug 落目录)', async () => {
    delete process.env.TANGU_PLUGINS_DIR; // 设了它 = 只认那一个目录,捆绑包整体停用
    const shared = path.join(tmp, 'shared');
    process.env.TANGU_HOME = path.join(shared, 'tangu');
    mkdirSync(process.env.TANGU_HOME, { recursive: true });
    const bundle = path.join(shared, 'plugins', 'store-slug');
    const dir = path.join(bundle, 'tangu-plugins', 'lc-kern');
    mkdirSync(path.join(dir, 'dist'), { recursive: true });
    writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ id: 'real-id', name: 'x', version: '1.0.0' }));
    writeFileSync(path.join(dir, 'tangu-plugin.json'), JSON.stringify({ id: 'lc-kern', name: 'lc-kern', version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' }));
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(path.join(dir, 'dist', 'index.js'), `export default { activate(ctx) {
  ctx.registerPlugin({ id: 'lc-kern', name: 'lc-kern', description: 'x' });
  ctx.registerScopedRoutes((r) => r.get('/ping', (req, res) => res.json({ user: req.user.userId })));
} };\n`);
    const h = await host();
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
    const hostStub: any = new Proxy(
      { authMiddleware: (req: any, _res: any, next: () => void) => { req.user = { userId: 'u1' }; next(); } },
      { get: (t: any, k) => t[k] ?? (() => { throw new Error('stub'); }) },
    );
    configureTangu({ host: hostStub, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }) });
    const mount = await h.boot.activateAllPlugins();
    const express = (await import('express')).default;
    const routers = { userRouter: express.Router(), dataRouter: express.Router(), adminRouter: express.Router() };
    mount(routers);
    const app = express();
    app.use('/', routers.userRouter);
    const { base, server } = await listen(app);
    try {
      const hit = await fetch(`${base}/extensions/store-slug/lc-kern/ping`);
      expect(hit.status).toBe(200);
      expect(await hit.json()).toEqual({ user: 'u1' });
      expect((await fetch(`${base}/extensions/real-id/lc-kern/ping`)).status).toBe(404); // 包清单里的 id 不是路由的一部分
      // 前缀不分大小写:桌面把手动装的 `My-Plugin` 这类目录名转成小写再拼,靠的就是这一条
      expect((await fetch(`${base}/extensions/Store-Slug/lc-kern/ping`)).status).toBe(200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('local market runtime evidence', () => {
  it('does not count in-flight, failed or disabled activations as loaded', async () => {
    writePlugin('lc-pending', { hangActivateOnce: true });
    writePlugin('lc-fail', { throwInActivate: true });
    const { boot } = await host();
    const ready = boot.activateAllPlugins();
    await vi.waitFor(() => expect((globalThis as any).__release['lc-pending']).toBeTypeOf('function'), { timeout: 5000 });
    expect(boot.pluginRuntime('lc-pending')).toMatchObject({ state: 'pending' });
    expect(boot.pluginRuntime('lc-pending')).not.toHaveProperty('loadedVersion');
    (globalThis as any).__release['lc-pending']();
    await ready;
    expect(boot.pluginRuntime('lc-fail')).toMatchObject({ state: 'failed' });
    expect(boot.pluginRuntime('lc-fail')).not.toHaveProperty('loadedVersion');
    expect(boot.pluginRuntime('lc-pending')).toMatchObject({ state: 'active', loadedVersion: '1.0.0' });
    await boot.setPluginEnabledLive('lc-pending', false);
    expect(boot.pluginRuntime('lc-pending')).not.toHaveProperty('loadedVersion');
    expect(boot.pluginRuntime('absent')).toBeNull();
  });

  it('compares bytes across equal timestamps and separates manifest-only updates', async () => {
    const id = 'lc-check';
    const file = path.join(pluginsRoot, id, 'dist/index.js');
    writePlugin(id);
    utimesSync(file, 1000, 1000);
    const h = await host();
    await h.boot.activateAllPlugins();
    const read = () => h.boot.pluginRuntime(id);
    writePlugin(id, { tag: 'v2' });
    utimesSync(file, 1000, 1000);
    expect(read()).toMatchObject({ comparison: 'different', loadedVersion: '1.0.0' });
    expect(await execTool(h, 'lc_check_tool')).toBe('v1');
    expect((await h.boot.rescanPlugins()).reloadedIds).toEqual([id]);
    expect(await execTool(h, 'lc_check_tool')).toBe('v2');
    expect(read()?.comparison).toBe('same');
    writePlugin(id, { tag: 'v2', version: '3' });
    expect(read()).toMatchObject({ comparison: 'manifest', loadedVersion: '1.0.0', diskVersion: '3' });
    await h.boot.rescanPlugins();
    expect(read()).toMatchObject({ comparison: 'manifest', loadedVersion: '3' });
    expect(await execTool(h, 'lc_check_tool')).toBe('v2');
  });

  it('invalidates same-version static JSON imports even with unchanged size and timestamps', async () => {
    const id = 'lc-json';
    writePlugin(id, { relative: true });
    const dist = path.join(pluginsRoot, id, 'dist');
    const file = path.join(dist, 'tag.json');
    writeFileSync(path.join(dist, 'helper.js'), `import tag from './tag.json' with { type: 'json' }; export const helperTag = tag.value;`);
    const replace = (value: string) => {
      writeFileSync(file, JSON.stringify({ value }));
      utimesSync(file, 1000, 1000);
    };
    replace('v1');
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(await execTool(h, 'lc_json_tool')).toBe('v1');
    replace('v2');
    expect(h.boot.pluginRuntime(id)?.comparison).toBe('different');
    const scan = await h.boot.rescanPlugins();
    expect(scan.needsRestart).toBe(!GRAPH);
    expect(await execTool(h, 'lc_json_tool')).toBe(GRAPH ? 'v2' : 'v1');
    expect(h.boot.pluginRuntime(id)?.comparison).toBe(GRAPH ? 'same' : 'different');
  });

  it('retains old code for package resolution changes, clears restart on rollback and fails closed on unreadable scopes', async () => {
    const id = 'lc-scope';
    writePlugin(id);
    const file = path.join(pluginsRoot, id, 'package.json');
    const h = await host();
    await h.boot.activateAllPlugins();
    writeFileSync(file, '{"description":"new","type":"module"}');
    expect(await h.boot.rescanPlugins()).toMatchObject({ needsRestart: false, reloadedIds: [] });
    writeFileSync(file, '{"type":"module","imports":{"#a":"./dist/a.js"}}');
    expect((await h.boot.rescanPlugins()).needsRestart).toBe(true);
    expect(h.boot.pluginRuntime(id)).toMatchObject({ loadedVersion: '1.0.0', comparison: 'different', needsRestart: true });
    writePlugin(id, { version: '2', tag: 'v2' });
    writeFileSync(file, '{"type":"module","exports":"./dist/index.js"}');
    expect((await h.boot.rescanPlugins()).needsRestart).toBe(true);
    expect(h.boot.pluginRuntime(id)).toMatchObject({ loadedVersion: '1.0.0', diskVersion: '2' });
    expect(await execTool(h, 'lc_scope_tool')).toBe('v1');
    writeFileSync(file, '{');
    expect(h.boot.pluginRuntime(id)?.comparison).toBe('unknown');
    writePlugin(id);
    expect((await h.boot.rescanPlugins()).needsRestart).toBe(false);
    expect(h.boot.pluginRuntime(id)).toMatchObject({ needsRestart: false, comparison: 'same' });
  });
});

describe('与磁盘同步(rescan)', () => {
  it.skipIf(!GRAPH)('原地升级:改写代码 → 热换代(旧 deactivate 先于新 activate);入口相对引入的 helper 也是新一代', async () => {
    writePlugin('lc-up');
    writePlugin('lc-rel', { relative: true });
    writePlugin('lc-sub', { requires: ['lc-up'] });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(await execTool(h, 'lc_up_tool')).toBe('v1');

    writePlugin('lc-up', { tag: 'v2', version: '1.1.0' });
    writePlugin('lc-rel', { tag: 'v2', version: '1.1.0', relative: true });
    const mark = lc().length;
    const r = await h.boot.rescanPlugins();
    expect(r).toEqual({ addedIds: [], reloadedIds: ['lc-rel', 'lc-up'], removedIds: [], needsRestart: false });
    expect(await execTool(h, 'lc_up_tool')).toBe('v2');
    expect(await execTool(h, 'lc_rel_tool')).toBe('v2'); // helper 跟着换代,不是 ESM 缓存里的旧 helper
    // 依赖者随前置换代重启:先停依赖者,再停旧版本;新版本起来后依赖者再起
    expect(lc().slice(mark)).toEqual([
      'deactivate:lc-sub:v1', 'deactivate:lc-up:v1', 'deactivate:lc-rel:v1', 'activate:lc-rel:v2', 'activate:lc-up:v2', 'activate:lc-sub:v1',
    ]);
    expect(h.registry.pluginsNeedingRestart.size).toBe(0);
    expect(h.boot.pluginStatus('lc-up')).toMatchObject({ active: true, version: '1.1.0' });
    expect(await visibleTools(h)).toEqual(['lc_rel_tool', 'lc_up_tool', 'lc_sub_tool']); // 启动拓扑序的槽位,换代不挪位

    const r2 = await h.boot.rescanPlugins(); // 代码没再变 → 不重复换代
    expect(r2).toEqual({ addedIds: [], reloadedIds: [], removedIds: [], needsRestart: false });
  });

  it('运行时没有模块钩子(或 TANGU_PLUGIN_GRAPH_SWAP=0):多文件插件不热升,老实例照跑、如实需重启', async () => {
    process.env.TANGU_PLUGIN_GRAPH_SWAP = '0';
    writePlugin('lc-rel', { relative: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    writePlugin('lc-rel', { tag: 'v2', version: '1.1.0', relative: true });
    expect(await h.boot.rescanPlugins()).toEqual({ addedIds: [], reloadedIds: [], removedIds: [], needsRestart: true });
    expect(await execTool(h, 'lc_rel_tool')).toBe('v1');
    expect(h.registry.pluginsNeedingRestart.has('lc-rel')).toBe(true);
  });

  it('目录消失 → 注销(removedIds),调 deactivate,工具与 meta 都没了;卸载后目录未删前的重扫不复活,重装新代码才回来', async () => {
    writePlugin('lc-gone');
    writePlugin('lc-keep');
    writePlugin('lc-del');
    const h = await host();
    await h.boot.activateAllPlugins();

    rmSync(path.join(pluginsRoot, 'lc-gone'), { recursive: true, force: true });
    const r = await h.boot.rescanPlugins();
    expect(r).toEqual({ addedIds: [], reloadedIds: [], removedIds: ['lc-gone'], needsRestart: false });
    expect(lc()).toContain('deactivate:lc-gone:v1');
    expect(h.registry.getPluginMeta('lc-gone')).toBeUndefined();
    expect(await visibleTools(h)).toEqual(['lc_del_tool', 'lc_keep_tool']);

    await h.boot.removePluginLive('lc-del'); // DELETE 路由的生命周期半截
    expect(lc().at(-1)).toBe('deactivate:lc-del:v1');
    expect(h.registry.getPluginMeta('lc-del')).toBeUndefined();
    expect(await visibleTools(h)).toEqual(['lc_keep_tool']);
    expect((await h.boot.rescanPlugins()).addedIds).toEqual([]); // 目录还没删:不复活

    writePlugin('lc-del', { tag: 'v2', version: '1.0.1' }); // 同路径重装新代码
    expect((await h.boot.rescanPlugins()).addedIds).toEqual(['lc-del']);
    expect(await execTool(h, 'lc_del_tool')).toBe('v2'); // 破了入口缓存,不是旧模块
  });
});

describe('启动顺序', () => {
  it('无依赖 = id 字母序(工具顺序不变);没登记 meta 的插件常开;有依赖按拓扑、同层 id 序;前置声明消毒', async () => {
    writePlugin('lc-c');
    writePlugin('lc-a');
    writePlugin('lc-b', { noMeta: true });
    const h = await host();
    await h.boot.activateAllPlugins();
    expect(lc()).toEqual(['activate:lc-a:v1', 'activate:lc-b:v1', 'activate:lc-c:v1']); // 没有 deactivate:lc-b(无开关 = 常开)
    expect(await visibleTools(h)).toEqual(['lc_a_tool', 'lc_b_tool', 'lc_c_tool']);

    const { discoverPlugins } = await import('./loader.js');
    // 与桌面 sanitizeRequiresPlugins 同口径:依赖自己 / 非 kebab / 重复丢弃;minVersion 非点分数字只丢 minVersion
    writePlugin('lc-a', { requires: ['lc-c', { id: 'lc-b', minVersion: 'v1.0', name: 'B', market: 'x' }, 'Bad_Id', 'lc-a', 'lc-c', 42, { id: 'lc-d', minVersion: '1.x' }, { id: 'lc-e', minVersion: '2.13.8-beta.3' }, { id: 'lc-f', minVersion: '2.13.8+build.1' }] });
    const found = discoverPlugins();
    expect(found.map((d) => d.manifest.id)).toEqual(['lc-b', 'lc-c', 'lc-a']);
    // 预发布号 / +build.N 的最低版本保留(以前被当成「非点分数字」悄悄丢掉,依赖就不再有版本闸)
    expect(found.find((d) => d.manifest.id === 'lc-a')!.requiresPlugins).toEqual([{ id: 'lc-c' }, { id: 'lc-b', minVersion: 'v1.0' }, { id: 'lc-d' }, { id: 'lc-e', minVersion: '2.13.8-beta.3' }, { id: 'lc-f', minVersion: '2.13.8+build.1' }]);
  });

  it('compareVersions:前导 v 忽略、缺段按 0', async () => {
    const { compareVersions } = await import('./loader.js');
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('v1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.5.0', '2.0.0')).toBe(-1);
    // 预发布排在正式版之前(以前只比数字段:装着 2.13.8-beta.3 的依赖被当成满足 minVersion 2.13.8);+build.N 有序
    expect(compareVersions('2.13.8-beta.3', '2.13.8')).toBe(-1);
    expect(compareVersions('2.13.8', '2.13.8-beta.3')).toBe(1);
    expect(compareVersions('2.13.8-beta.10', '2.13.8-beta.9')).toBe(1);
    expect(compareVersions('2.13.8+build.1', '2.13.8')).toBe(1);
  });
});

describe('HTTP 面(routes/plugins.ts)', () => {
  it('GET 列表带 active / version / requiresPlugins / waitingFor;PUT 级联并回带列表;rescan / DELETE 形状', async () => {
    writePlugin('lc-base');
    writePlugin('lc-dep', { requires: [{ id: 'lc-base', minVersion: '1.0.0' }] });
    const h = await host();
    await h.boot.activateAllPlugins();
    const { configureTangu } = await import('../seams/runtime.js');
    const { createTanguProfile } = await import('../profiles/index.js');
    const auth: any = new Proxy({ authMiddleware: (_q: any, _s: any, next: any) => next() }, {
      get: (t: any, k) => (k in t ? t[k] : () => { throw new Error('stub'); }),
    });
    const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
    configureTangu({ host: auth, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }) });
    const express = (await import('express')).default;
    const pluginsRouter = (await import('../routes/plugins.js')).default;
    const app = express();
    app.use(express.json());
    app.use('/', pluginsRouter);
    const { base, server } = await listen(app);
    const call = async (method: string, p: string, body?: unknown): Promise<any> => {
      const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      expect(res.status).toBe(200);
      return res.json();
    };
    try {
      const runtime = await call('GET', '/agent/plugins/lc-dep/runtime');
      expect(runtime.runtime).toMatchObject({ id: 'lc-dep', slug: 'lc-dep', state: 'active', loadedVersion: '1.0.0' });
      expect(JSON.stringify(runtime)).not.toContain(tmp);
      expect((await fetch(base + '/agent/plugins/lc-dep/runtime', { headers: { 'x-forsion-remote': '1' } })).status).toBe(403);
      const list = await call('GET', '/agent/plugins');
      const dep = list.plugins.find((p: any) => p.id === 'lc-dep');
      expect(dep).toMatchObject({ enabled: true, needsRestart: false, active: true, version: '1.0.0', requiresPlugins: [{ id: 'lc-base', minVersion: '1.0.0' }], source: 'folder', tools: ['lc_dep_tool'] });
      expect(dep.waitingFor).toBeUndefined();

      const put = await call('PUT', '/agent/plugins/lc-base/enabled', { enabled: false });
      expect(put).toMatchObject({ ok: true, enabled: false, active: false });
      expect(put.plugins.find((p: any) => p.id === 'lc-dep')).toMatchObject({ active: false, waitingFor: [{ id: 'lc-base', reason: 'off' }] });
      expect(put.plugins.find((p: any) => p.id === 'lc-dep').tools).toBeUndefined(); // 休眠了就不报名下工具

      const rescan = await call('POST', '/agent/plugins/rescan');
      expect(rescan).toMatchObject({ ok: true, addedIds: [], reloadedIds: [], removedIds: [], needsRestart: false });
      expect(Array.isArray(rescan.plugins)).toBe(true);

      expect(await call('DELETE', '/agent/plugins/lc-base')).toEqual({ ok: true, restartRequired: false });
      const after = await call('GET', '/agent/plugins');
      expect(after.plugins.map((p: any) => p.id)).toEqual(['lc-dep']);
      expect(after.plugins[0].waitingFor).toEqual([{ id: 'lc-base', reason: 'missing', minVersion: '1.0.0' }]);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
