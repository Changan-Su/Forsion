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
vi.mock('./remoteLockGuard.js', () => ({ remoteLockGuard: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('./readyLine.js', () => ({ announceReady: () => phases.push('ready') }));
vi.mock('../llm/providerOAuth.js', () => ({ loadOAuthDirectProviders: async () => [] }));
vi.mock('../services/specialAgentsConfig.js', () => ({ applySpecialAgentEnableMigration() {} }));
vi.mock('../services/agentLoop.js', () => ({ activeRunCount: () => 0, drainRunsForExit: async () => {} }));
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
vi.mock('../plugins/bootstrap.js', () => ({ activateAllPlugins: plugins }));
vi.mock('../plugins/automationTemplates.js', () => ({ defaultTemplateEnv: async () => ({}), syncAllPluginTemplates: sync }));
vi.mock('./assemble.js', () => ({
  resolveSandboxMode: async () => 'none',
  setupHost: async () => ({ runBaseSchema: async () => phases.push('schema') }),
  buildBrain: () => ({ providers: [] }),
  fixLegacyAppIds: async () => phases.push('fix'),
}));
vi.mock('../index.js', () => ({
  createTanguModule() {
    phases.push('host');
    const dataRouter = express.Router();
    for (const key of ['sessions', 'models', 'plugins', 'channels']) dataRouter.get('/agent/' + key, (_req, res) => res.json({ [key]: [] }));
    return {
      userRouter: express.Router(), dataRouter, adminRouter: express.Router(),
      runMigration: async () => phases.push('migration'),
      startBackgroundTasks: () => phases.push('tasks'), dispose() {},
    };
  },
}));

// 请求经过入口的 Express 中间件和两组路由,不绑定本机端口。
function get(path: string): Promise<unknown> {
  const req = new IncomingMessage(new Socket());
  req.method = 'GET';
  req.url = path;
  const res = new ServerResponse(req);
  return new Promise((resolve, reject) => {
    res.end = ((body: Buffer) => { resolve(JSON.parse(String(body))); return res; }) as typeof res.end;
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
    userRouter.get('/extra', (_req, res) => res.json({ ok: true }));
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
  expect(phases).toEqual(['schema', 'bind', 'host', 'migration', 'fix', 'listen']);
  listen();
  expect(phases.slice(-4)).toEqual(['ready', 'mcp', 'activate', 'tasks']);
  expect(startup).toHaveBeenCalledTimes(1);
  expect(startup).toHaveBeenCalledWith(expect.objectContaining({ firstRunWaitMs: 1000 }));
  expect(plugins).toHaveBeenCalledTimes(1);
  expect(await get('/health')).toMatchObject({ ok: true, mode: 'standalone', hostShutdown: true });
  expect(await get('/agent/sessions')).toEqual({ sessions: [] });
  expect(await get('/agent/models')).toEqual({ models: [] });
  expect(await get('/extra')).toBeNull();
  expect(sync).not.toHaveBeenCalled();
  const listed = vi.fn();
  const list = get('/agent/plugins').then(listed);
  const channels = get('/agent/channels').then(listed);
  await tick();
  expect(listed).not.toHaveBeenCalled();
  activating.release();
  await Promise.all([list, channels]);
  await vi.dynamicImportSettled();
  expect(listed).toHaveBeenCalledWith({ plugins: [] });
  expect(listed).toHaveBeenCalledWith({ channels: [] });
  expect(await get('/extra')).toEqual({ ok: true });
  expect(mount).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledTimes(1);
  connecting.release();
  await tick();
  events.emit('exit', 0);
  expect(diagnostic).not.toHaveBeenCalled();
});

it('关闭开关时按顺序等连接、激活、迁移和后台任务再监听', async () => {
  vi.stubEnv('TANGU_LISTEN_FIRST', '0');
  await import('./main.js');
  await tick();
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
  expect(await get('/extra')).toEqual({ ok: true });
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
  expect(mount).not.toHaveBeenCalled();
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
  expect(sync).not.toHaveBeenCalled();
  expect(process.exit).not.toHaveBeenCalled();
});
