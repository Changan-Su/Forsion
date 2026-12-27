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
const startup = vi.fn(), plugins = vi.fn(), mount = vi.fn(), sync = vi.fn(), dispose = vi.fn();
let connecting: ReturnType<typeof hold>, activating: ReturnType<typeof hold>;
let app: Express, listen: () => void, events: EventEmitter;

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
vi.mock('../services/agentLoop.js', () => ({
  activeRunCount: () => 0, drainRunsForExit: async () => {},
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
vi.mock('../plugins/bootstrap.js', () => ({ activateAllPlugins: plugins }));
vi.mock('../plugins/automationTemplates.js', () => ({ defaultTemplateEnv: async () => ({}), syncAllPluginTemplates: sync }));
vi.mock('./assemble.js', () => ({
  resolveSandboxMode: async () => 'none',
  setupHost: async () => ({ runBaseSchema: async () => phases.push('schema'), host: {} }),
  buildBrain: () => ({ providers: [] }),
  fixLegacyAppIds: async () => phases.push('fix'),
}));
vi.mock('../index.js', () => ({
  createTanguModule() {
    phases.push('host');
    const dataRouter = express.Router();
    for (const key of ['sessions', 'models']) dataRouter.get('/agent/' + key, (_req, res) => res.json({ [key]: [] }));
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
  plugins.mockImplementation(async () => {
    phases.push('activate');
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

it('缺省不等 MCP 连上就监听,插件仍全部激活完才监听', async () => {
  await import('./main.js');
  await tick();
  expect(phases).toEqual(['schema', 'mcp', 'bind', 'host', 'activate']);
  expect(startup).toHaveBeenCalledWith(expect.objectContaining({ firstRunWaitMs: 1000 }));
  await vi.advanceTimersByTimeAsync(25_000);
  expect(phases).not.toContain('listen');
  activating.release();
  await tick();
  expect(phases.slice(-5)).toEqual(['mount', 'migration', 'fix', 'tasks', 'listen']);
  listen();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(await get('/health')).toMatchObject({ ok: true, mode: 'standalone', hostShutdown: true });
  expect(await get('/agent/sessions')).toEqual({ sessions: [] });
  expect(await get('/agent/models')).toEqual({ models: [] });
  expect(await get('/extensions/notes/service/ping')).toEqual({ ok: true });
  expect(startup).toHaveBeenCalledTimes(1);
  connecting.release();
});

it('关闭开关时先等首批 MCP 连接,再激活插件和监听', async () => {
  vi.stubEnv('TANGU_LISTEN_FIRST', '0');
  await import('./main.js');
  await tick();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(phases).toEqual(['schema', 'mcp']);
  expect(startup).toHaveBeenCalledWith(expect.objectContaining({ firstRunWaitMs: 0 }));
  connecting.release();
  await tick();
  expect(phases).toEqual(['schema', 'mcp', 'bind', 'host', 'activate']);
  activating.release();
  await tick();
  expect(phases.slice(-5)).toEqual(['mount', 'migration', 'fix', 'tasks', 'listen']);
  expect(startup).toHaveBeenCalledTimes(1);
});

it('MCP 启动报错只记日志,核心接口继续响应,之后能正常关停', async () => {
  await import('./main.js');
  connecting.fail();
  activating.release();
  await tick();
  expect(phases.at(-1)).toBe('listen');
  listen();
  await tick();
  expect(console.warn).toHaveBeenCalledTimes(1);
  expect(await get('/health')).toMatchObject({ ok: true });
  expect(process.exit).not.toHaveBeenCalled();
  events.emit('SIGTERM');
  expect(dispose).toHaveBeenCalledTimes(1);
});
