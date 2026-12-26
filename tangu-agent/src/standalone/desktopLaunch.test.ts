import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAccountCore, type AccountCoreDeps } from '../../../desktop/electron/accountCore';
import { createDeferredRestart, RESTART_POLL_MS } from '../../../desktop/electron/engineRestart';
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
    const child = new EventEmitter();
    return Object.assign(child, { exitCode: null, signalCode: null, kill: () => child.emit('exit', 0, null) });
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
    expect(cloud.defaultModel).toBe('work');
    expect('token' in cloud || 'url' in cloud).toBe(false);
  } finally {
    setCloudTokenSource(null);
    launch.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it('upgrades a legacy login after an offline start and reads and writes the online library after a single idle restart', async () => {
  const home = mkdtempSync(join(tmpdir(), 'desktop-launch-'));
  vi.stubEnv('TANGU_HOME', join(home, 'tangu'));
  vi.stubEnv('TANGU_TOKEN_FILE', '');
  vi.stubEnv('FORSION_DEFAULT_CALENDAR', 'off');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const day = 86400;
  const now = Math.floor(Date.now() / 1000);
  const cloudUrl = 'https://cloud.test';
  const jwt = (iat: number, jti?: string) =>
    `fixture.${Buffer.from(JSON.stringify({ userId: 'work', jti, iat, exp: iat + 14 * day })).toString('base64url')}.unsigned`;
  const boot = jwt(now - day);
  const fresh = jwt(now + day, 'session');
  const ref = { libraryId: 'work', vaultId: 'work', prefix: 'Amadeus/' };
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/health')) return Response.json({});
    const renewed = new Headers(init.headers).get('authorization') === `Bearer ${fresh}`;
    seen.push(renewed ? init.method || 'GET' : 'unexpected');
    if (url.includes('/libraries?')) return Response.json({ libraries: [{ ...ref, id: ref.libraryId, kind: 'own' }] });
    if (init.method === 'PUT') return Response.json({ seq: 2 });
    return Response.json({ id: 'note', seq: 1, content: 'text' });
  });
  try {
    const { BackendManager } = await import('../../../desktop/electron/backendManager');
    vi.spyOn(BackendManager, 'resolveEntry').mockReturnValue('engine');
    vi.spyOn(BackendManager, 'resolveLaunch').mockReturnValue(['engine']);
    const manager = new BackendManager();
    saveCreds({ cloudUrl, token: boot });
    const start = async () => {
      await manager.start({ cloudUrl, sandbox: 'none', defaultWorkspaceDir: home });
      const [args, env] = launch.mock.calls.at(-1)! as [string[], NodeJS.ProcessEnv];
      for (const key of ['TANGU_TOKEN', 'TANGU_LOCAL_TOKEN']) vi.stubEnv(key, env[key]);
      return buildBrain(parseConfig(args.slice(1)), { managedByDesktop: true }).brain.amadeus!;
    };
    let notes: Awaited<ReturnType<typeof start>>;
    let busy = true;
    const deferred = createDeferredRestart({
      probe: async () => busy ? 'busy' : 'idle',
      restart: async () => { notes = await start(); },
    });
    const core = createAccountCore({
      loadCreds: loadTanguCreds, saveCreds: saveTanguCreds,
      onLegacyRenewal: (url, token) => {
        if (manager.startedWithCloudCredential(url, token)) void deferred.request();
      },
    } as AccountCoreDeps);
    core.setRefresher(async () => { throw new Error('offline'); });
    let starting!: ReturnType<typeof start>;
    await core.startBackendWithRefresh(readTanguCredsStrict, () => { starting = start(); });
    notes = await starting;
    const original = notes;
    const account = original.accountNamespace!()!;
    expect(launch.mock.calls.length).toBe(1);
    expect(loadTanguCreds().token === boot).toBe(true);
    await vi.advanceTimersByTimeAsync(day * 1000);
    core.setRefresher(async () => core.writeCreds({ cloudUrl, token: fresh }));
    await core.refresh();
    core.onAuthFileMaybeChanged();
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(launch.mock.calls.length).toBe(1);
    await expect(original.library!(ref, account)).rejects.toThrow();
    expect(seen).toHaveLength(0);
    busy = false;
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(launch.mock.calls.length).toBe(2);
    expect(manager.startedWithCloudCredential(cloudUrl, boot)).toBe(false);
    const library = await notes.library!(ref, account);
    const file = await library!.read('Notes.md');
    expect(file.content).toBe('text');
    expect(await library!.write('Notes.md', 'updated', { baseSeq: file.seq })).toMatchObject({ seq: 2 });
    expect(seen).toEqual(['GET', 'GET', 'GET', 'PUT']);
    expect(launch.mock.calls[0][1].TANGU_LOCAL_TOKEN === launch.mock.calls[1][1].TANGU_LOCAL_TOKEN).toBe(true);
    expect(deferred.isPending()).toBe(false);
  } finally {
    setCloudTokenSource(null);
    launch.mockClear();
    vi.restoreAllMocks();
    vi.useRealTimers();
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
  const tui = readFileSync(new URL('../tui/main.tsx', import.meta.url), 'utf8');
  for (const main of [entry, tui]) expect(main.includes('loadCreds(cfg.cloudUrl)')).toBe(true);
});
