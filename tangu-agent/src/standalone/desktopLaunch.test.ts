import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAccountCore, type AccountCoreDeps } from '../../../desktop/electron/accountCore';
import { loadTanguCreds, readTanguCredsStrict, saveTanguCreds } from '../../../desktop/electron/forsionAuth';
import { getRawSection, migrateLegacyConfig } from '../core/config.js';
import { startHostChannel } from '../core/hostChannel.js';
import { authFile, configFile } from '../core/tanguHome.js';
import { setCloudTokenSource } from '../services/cloudAccount.js';
import { buildBrain, setupHost } from './assemble.js';
import { parseConfig } from './config.js';
import { saveCreds } from './credStore.js';

// In an engine-only install Electron is a virtual module. Resolve it from the desktop when installed there.
let electron = 'electron';
try { electron = createRequire(new URL('../../../desktop/electron/backendManager.ts', import.meta.url)).resolve('electron'); } catch {}
vi.doMock(electron, () => ({ app: { isPackaged: false, getVersion: () => '1.0.0', getPath: () => process.env.TANGU_HOME } }));
vi.mock('../../../desktop/electron/clipExtension', () => ({ clipSourceDir: () => '' }));
vi.mock('../../../desktop/electron/amadeus/settings', () => ({ amadeusConfigPath: () => '' }));
vi.mock('node:net', async (original) => ({
  ...await original<typeof import('node:net')>(),
  createServer: () => ({
    listen: (_port: number, _host: string, done: () => void) => done(),
    address: () => ({ port: 9876 }), close: (done: () => void) => done(), on: () => {},
  }),
}));
const launch = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: (_command: string, args: string[], { env }: { env: NodeJS.ProcessEnv }) => {
    launch(args, env);
    return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  },
}));

it('uses the desktop launch arguments and one running engine through first login renewal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'desktop-launch-'));
  vi.stubEnv('TANGU_HOME', join(home, 'tangu'));
  vi.stubEnv('TANGU_TOKEN_FILE', '');
  vi.stubEnv('TANGU_DATABASE_URL', '');
  vi.stubEnv('FORSION_DEFAULT_CALENDAR', 'off');
  const cloudUrl = 'https://cloud.test';
  const now = Math.floor(Date.now() / 1000);
  const token = (iat: number) => {
    const payload = { userId: 'work', jti: 'session', iat, exp: iat + 14 * 86400 };
    return `fixture.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.unsigned`;
  };
  const boot = token(now - 86400);
  const fresh = token(now);
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url).endsWith('/health')) return Response.json({});
    const auth = new Headers(init.headers).get('authorization');
    seen.push(auth === `Bearer ${boot}` ? 'boot' : auth === `Bearer ${fresh}` ? 'renewed' : 'unexpected');
    return Response.json({});
  });
  try {
    const { BackendManager } = await import('../../../desktop/electron/backendManager');
    vi.spyOn(BackendManager, 'resolveEntry').mockReturnValue('engine');
    vi.spyOn(BackendManager, 'resolveLaunch').mockReturnValue(['engine']);
    const manager = new BackendManager();
    saveCreds({ cloudUrl, token: boot, model: 'work' });
    expect(existsSync(configFile())).toBe(false);
    const core = createAccountCore({ loadCreds: loadTanguCreds, saveCreds: saveTanguCreds } as AccountCoreDeps);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    let writes = 0;
    core.setRefresher(async () => {
      const before = core.currentAuthKey();
      await pending;
      if (core.currentAuthKey() !== before) return;
      core.writeCreds({ token: fresh });
      writes++;
    });
    let starting: Promise<unknown> | undefined;
    const done = core.startBackendWithRefresh(readTanguCredsStrict, () => {
      starting = manager.start({ cloudUrl, sandbox: 'none', defaultWorkspaceDir: home });
    });
    await starting;
    expect(launch.mock.calls.length).toBe(1);
    const [args, env] = launch.mock.calls[0] as [string[], NodeJS.ProcessEnv];
    for (const key of ['TANGU_HOME', 'TANGU_TOKEN', 'TANGU_LOCAL_TOKEN']) vi.stubEnv(key, env[key]);
    const managedByDesktop = startHostChannel(new EventEmitter() as NodeJS.ReadableStream, env);
    expect(managedByDesktop).toBe(true);
    migrateLegacyConfig({ keepSharedAuth: managedByDesktop });
    const cfg = parseConfig(args.slice(1));
    expect(cfg.token === boot && cfg.cloudUrl === cloudUrl).toBe(true);
    const { host } = await setupHost({ ...cfg, dataDir: 'memory' });
    const { brain } = buildBrain(cfg, { managedByDesktop });
    const authorized = (value: string) => {
      const next = vi.fn();
      const res = { status: () => res, json: () => {} };
      host.authMiddleware({ headers: { authorization: `Bearer ${value}` } } as never, res as never, next);
      return next.mock.calls.length === 1;
    };
    expect(authorized(manager.getToken())).toBe(true);
    expect(authorized(boot)).toBe(false);
    const query = () => brain.cloud!.request({ path: '/api/usage/stats' });
    await query();
    finish();
    await done;
    await query();
    expect(writes).toBe(1);
    expect(launch.mock.calls.length).toBe(1);
    expect(seen).toEqual(['boot', 'renewed']);
    expect(authorized(manager.getToken())).toBe(true);
    expect(authorized(fresh)).toBe(false);
    expect(loadTanguCreds().token === fresh).toBe(true);
    expect(existsSync(authFile() + '.bak')).toBe(false);
    const cloud = getRawSection('cloud') as Record<string, unknown>;
    expect(cloud.url === cloudUrl && cloud.defaultModel === 'work').toBe(true);
    expect('token' in cloud).toBe(false);
  } finally {
    setCloudTokenSource(null);
    launch.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it('the engine entry uses the host channel for both migration and cloud requests', () => {
  const entry = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
  expect(entry.includes('const hostShutdown = startHostChannel(')).toBe(true);
  expect(entry.includes('migrateLegacyConfig({ keepSharedAuth: hostShutdown })')).toBe(true);
  expect(entry.includes('buildBrain(cfg, { managedByDesktop: hostShutdown })')).toBe(true);
});
