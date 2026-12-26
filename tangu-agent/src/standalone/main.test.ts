import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import express, { type Express, type Router } from 'express';
import { EventEmitter } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

function hold() {
  let release!: () => void, fail!: () => void;
  const promise = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
  return { promise, release, fail };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const phases: string[] = [];
const action = vi.fn();
const seed = vi.fn(async () => {}), createSkill = vi.fn();
let locked = false;
const startup = vi.fn(), plugins = vi.fn(), mount = vi.fn(), sync = vi.fn(), dispose = vi.fn(), diagnostic = vi.fn();
let connecting: ReturnType<typeof hold>, activating: ReturnType<typeof hold>;
let app: Express, listen: () => void, events: EventEmitter;

vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>(), writeSync: diagnostic }));
vi.mock('../core/socketTos.js', () => ({}));
vi.mock('../core/hostChannel.js', () => ({ startHostChannel: () => true }));
vi.mock('../core/tanguHome.js', () => ({ loadTanguEnv() {} }));
vi.mock('../core/config.js', () => ({ migrateLegacyConfig() {} }));
vi.mock('../core/accountScope.js', () => ({ isMultiAccount: () => false }));
vi.mock('../core/phoneMode.js', () => ({ phoneMode: () => false }));
vi.mock('./config.js', () => ({ parseConfig: () => ({ port: 0, host: '127.0.0.1' }), validate: () => [] }));
vi.mock('./credStore.js', () => ({ loadCreds: () => ({}) }));
vi.mock('./diagnostics.js', () => ({}));
vi.mock('./multiAccount.js', () => ({}));
vi.mock('./phoneHumanSync.js', () => ({}));
vi.mock('./amadeusSealRoute.js', () => ({ amadeusSealRoute: [vi.fn()] }));
vi.mock('./remoteLockGuard.js', () => ({ remoteLockGuard: (_req: unknown, res: express.Response, next: () => void) =>
  locked ? res.status(423).json({ locked: true }) : next() }));
vi.mock('./readyLine.js', () => ({ announceReady: () => phases.push('ready') }));
vi.mock('../llm/providerOAuth.js', () => ({ loadOAuthDirectProviders: async () => [] }));
vi.mock('../services/specialAgentsConfig.js', () => ({ applySpecialAgentEnableMigration() {} }));
vi.mock('../services/agentLoop.js', () => ({
  activeRunCount: () => 0, drainRunsForExit: async () => {},
  prepareRunRecovery: async () => { phases.push('register'); return async () => 0; },
}));
vi.mock('../services/shutdownIntentStore.js', () => ({ shutdownIntentForSelf: () => null }));
vi.mock('../services/amadeusWorkLifecycle.js', () => ({ amadeusWorkLifecycle: () => null }));
vi.mock('../services/realtimeVoice.js', () => ({ attachRealtimeVoice() {} }));
vi.mock('../services/customCommands.js', () => ({ seedExampleCommand() {} }));
vi.mock('../skills/localSkills.js', () => ({ seedBuiltinSkills: async () => {} }));
vi.mock('../profiles/index.js', () => ({ createTanguProfile: () => ({}) }));
vi.mock('../adapters/standalone/noopBilling.js', () => ({ createNoopBilling: () => ({}) }));
vi.mock('../engines/index.js', () => ({ createEngineManager: () => ({ list: () => [] }) }));
vi.mock('../engines/config.js', () => ({}));
vi.mock('../mcp/config.js', () => ({ loadMcpConfig: () => ({}), enabledServers: () => [['notes']] }));
vi.mock('../mcp/pluginServers.js', () => ({ bindPluginMcp: () => phases.push('bind') }));
vi.mock('../mcp/manager.js', () => ({
  createMcpManager: (_file: unknown, options: unknown) => ({
    start: () => { phases.push('mcp'); startup(options); return connecting.promise; },
    listStatus: () => [], dispose,
  }),
}));
vi.mock('../plugins/bootstrap.js', () => ({ activateAllPlugins: plugins, attachHostRouters: mount }));
vi.mock('../plugins/bundles.js', () => ({ seedBundleAgents: seed }));
vi.mock('../plugins/automationTemplates.js', () => ({ defaultTemplateEnv: async () => ({}), syncAllPluginTemplates: sync }));
vi.mock('./assemble.js', () => ({
  resolveSandboxMode: async () => 'none',
  setupHost: async () => ({ runBaseSchema: async () => phases.push('schema'), host: {
    authMiddleware: (req: express.Request, res: express.Response, next: () => void) =>
      req.headers.authorization ? next() : res.status(401).json({ denied: true }),
  } }),
  buildBrain: () => ({ providers: [] }),
  fixLegacyAppIds: async () => phases.push('fix'),
}));
vi.mock('../index.js', () => ({
  createTanguModule() {
    phases.push('host');
    const dataRouter = express.Router();
    dataRouter.post('/agent/skills/catalog', (_req, res) => { createSkill(); res.status(201).json({ ok: true }); });
    for (const key of ['sessions', 'models', 'plugins', 'channels', 'plugin-modes', 'plugin-addons']) dataRouter.get('/agent/' + key, (_req, res) => res.json({ [key]: [] }));
    dataRouter.post('/agent/special/automation/triggers/notes/fire', (_req, res) => { action(); res.json({ fired: true }); });
    return {
      userRouter: express.Router(), dataRouter, adminRouter: express.Router(),
      runMigration: async () => phases.push('migration'),
      startBackgroundTasks: () => phases.push('tasks'), dispose() {},
    };
  },
}));

// 请求经过入口的 Express 中间件和两组路由,不绑定本机端口。
function get(path: string, opts: { method?: string; anonymous?: boolean; remote?: boolean; signal?: AbortSignal; status?: (n: number) => void } = {}): Promise<unknown> {
  const req = new IncomingMessage(new Socket());
  req.method = opts.method ?? 'GET';
  if (!opts.anonymous) req.headers.authorization = 'local';
  if (opts.remote) req.headers['x-forsion-remote'] = 'remote';
  req.url = path;
  const res = new ServerResponse(req);
  return new Promise((resolve, reject) => {
    res.end = ((body: Buffer) => { opts.status?.(res.statusCode); resolve(JSON.parse(String(body))); return res; }) as typeof res.end;
    opts.signal?.addEventListener('abort', () => { res.emit('close'); resolve(null); });
    app(req, res, (err?: unknown) => err ? reject(err) : resolve(null));
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  phases.length = 0;
  locked = false;
  connecting = hold();
  activating = hold();
  events = new EventEmitter();
  const isolated = Object.create(process, {
    send: { value: undefined }, exit: { value: vi.fn() }, exitCode: { value: 0, writable: true },
    on: { value: events.on.bind(events) }, once: { value: events.once.bind(events) },
  });
  vi.stubGlobal('process', isolated);
  vi.stubEnv('TANGU_LISTEN_FIRST', undefined);
  vi.spyOn(express.application, 'listen').mockImplementation(function (this: Express, ...args: any[]) {
    app = this;
    listen = args.at(-1);
    phases.push('listen');
    return { address: () => ({ port: 8000 }), close: vi.fn() } as any;
  });
  plugins.mockImplementation(async (mark: (id: string) => void) => {
    phases.push('activate');
    mark('extra');
    await activating.promise;
    return mount;
  });
  mount.mockImplementation(({ userRouter }: { userRouter: Router }) => {
    phases.push('mount');
    userRouter.get('/extensions/notes/service/ping', (_req, res) => res.json({ ok: true }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('迁移后监听。两项后台工作都未完成时核心接口可用,插件就绪后挂一次路由并同步模板', async () => {
  await import('./main.js');
  await tick();
  expect(phases).toEqual(['schema', 'bind', 'host', 'mount', 'migration', 'fix', 'register', 'listen']);
  listen();
  expect(phases.slice(-4)).toEqual(['ready', 'mcp', 'activate', 'tasks']);
  expect(startup).toHaveBeenCalledTimes(1);
  expect(startup).toHaveBeenCalledWith(expect.objectContaining({ firstRunWaitMs: 1000 }));
  expect(plugins).toHaveBeenCalledTimes(1);
  expect(await get('/health')).toMatchObject({ ok: true, mode: 'standalone', hostShutdown: true });
  expect(await get('/agent/sessions')).toEqual({ sessions: [] });
  expect(await get('/agent/models')).toEqual({ models: [] });
  await vi.advanceTimersByTimeAsync(25_000);
  expect(await get('/health')).toMatchObject({ ok: true });
  expect(await get('/agent/sessions')).toEqual({ sessions: [] });
  expect(await get('/agent/models')).toEqual({ models: [] });
  expect(startup).toHaveBeenCalledTimes(1);
  expect(sync).not.toHaveBeenCalled();
  const listed = vi.fn();
  const list = get('/agent/plugins').then(listed);
  const channels = get('/agent/channels').then(listed);
  const modes = get('/agent/plugin-modes').then(listed);
  const addons = get('/agent/plugin-addons').then(listed);
  const scoped = get('/extensions/notes/service/ping').then(listed);
  const fire = get('/agent/special/automation/triggers/notes/fire', { method: 'POST' });
  await tick();
  expect(listed).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
  activating.release();
  await Promise.all([list, channels, modes, addons, scoped, fire]);
  await vi.dynamicImportSettled();
  expect(listed).toHaveBeenCalledWith({ plugins: [] });
  expect(listed).toHaveBeenCalledWith({ channels: [] });
  expect(listed).toHaveBeenCalledWith({ 'plugin-modes': [] });
  expect(listed).toHaveBeenCalledWith({ 'plugin-addons': [] });
  expect(listed).toHaveBeenCalledWith({ ok: true });
  expect(action).toHaveBeenCalledTimes(1);
  expect(mount).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledTimes(1);
  connecting.release();
  await tick();
  events.emit('exit', 0);
  expect(diagnostic).not.toHaveBeenCalled();
});

it('已有 Agent 的随包技能判空后，发布完成前同名创建请求不能到达路由', async () => {
  const copying = hold();
  let skill: string | undefined;
  seed.mockImplementationOnce(async () => {
    if (!skill) {
      await copying.promise;
      skill = 'bundle';
    }
  });
  createSkill.mockImplementationOnce(() => { skill = 'user'; });
  await import('./main.js');
  await tick();
  if (phases.includes('listen')) {
    listen();
    await get('/agent/skills/catalog', { method: 'POST' });
  }
  const accepted = createSkill.mock.calls.length;
  copying.release();
  await tick();
  if (!accepted) listen();
  activating.release();
  connecting.release();
  await vi.dynamicImportSettled();
  expect(accepted).toBe(0);
  expect(skill).toBe('bundle');
  expect(seed).toHaveBeenCalledTimes(1);
  expect(plugins).toHaveBeenCalledTimes(1);
  expect(plugins.mock.calls[0][2]).toEqual({ bundlesSeeded: true });
  expect(phases.indexOf('activate')).toBeGreaterThan(phases.indexOf('listen'));
});

it('关闭开关时按顺序等连接、激活、迁移和后台任务再监听', async () => {
  vi.stubEnv('TANGU_LISTEN_FIRST', '0');
  await import('./main.js');
  await tick();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(phases).toEqual(['schema', 'mcp']);
  connecting.release();
  await tick();
  expect(phases).toEqual(['schema', 'mcp', 'bind', 'host', 'activate']);
  activating.release();
  await tick();
  expect(phases.slice(-5)).toEqual(['mount', 'migration', 'fix', 'tasks', 'listen']);
  listen();
  await vi.dynamicImportSettled();
  expect(startup).toHaveBeenCalledTimes(1);
  expect(plugins).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(await get('/extensions/notes/service/ping')).toEqual({ ok: true });
});

it('就绪后仍报告未完成的 MCP 和插件,主动关停不报启动失败也不补挂迟到的路由', async () => {
  await import('./main.js');
  await tick();
  expect(phases.at(-1)).toBe('listen');
  listen();
  events.emit('exit', 0);
  expect(diagnostic).toHaveBeenCalledWith(2, expect.stringMatching(/mcp\(notes\).*plugin:extra/));
  const waiting = get('/agent/plugins');
  events.emit('SIGTERM');
  events.emit('exit', 0);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(plugins.mock.calls[0][1].aborted).toBe(true);
  expect(diagnostic).toHaveBeenCalledTimes(1);
  activating.release();
  connecting.release();
  expect(await waiting).toEqual({ detail: 'The engine is shutting down' });
  await tick();
  await vi.dynamicImportSettled();
  expect(mount).toHaveBeenCalledTimes(1);
  expect(sync).not.toHaveBeenCalled();
});

it('后台启动异常时核心接口继续响应,不根据不完整的插件列表同步模板', async () => {
  await import('./main.js');
  await tick();
  expect(phases.at(-1)).toBe('listen');
  listen();
  connecting.fail();
  activating.fail();
  await tick();
  expect(console.warn).toHaveBeenCalledTimes(2);
  expect(await get('/health')).toMatchObject({ ok: true });
  expect(await get('/agent/models')).toEqual({ models: [] });
  expect(mount).toHaveBeenCalledTimes(1);
  const status = vi.fn();
  await get('/agent/special/automation/triggers/notes/fire', { method: 'POST', status });
  expect(status).toHaveBeenCalledWith(503);
  expect(action).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
  expect(process.exit).not.toHaveBeenCalled();
});

it('插件请求先鉴权，取消和超时后不执行，恢复前复查远程锁', async () => {
  await import('./main.js');
  await tick();
  listen();
  const path = '/agent/special/automation/triggers/notes/fire';
  expect(await get(path, { anonymous: true, method: 'POST' })).toEqual({ denied: true });
  const denied = vi.fn();
  await get('/agent/plugin-addons', { remote: true, status: denied });
  expect(denied).toHaveBeenCalledWith(403);
  const cancel = new AbortController();
  const closed = get(path, { method: 'POST', signal: cancel.signal });
  await tick();
  cancel.abort();
  await closed;
  const status = vi.fn();
  const timed = get(path, { method: 'POST', status });
  await vi.advanceTimersByTimeAsync(15_000);
  await timed;
  expect(status).toHaveBeenCalledWith(503);
  const waiting = get(path, { method: 'POST' });
  await tick();
  locked = true;
  activating.release();
  connecting.release();
  expect(await waiting).toEqual({ locked: true });
  await tick();
  expect(action).not.toHaveBeenCalled();
});
