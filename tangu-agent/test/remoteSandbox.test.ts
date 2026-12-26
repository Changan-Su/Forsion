/**
 * The remote sandbox end to end against a local E2B-compatible service (scripts/lib/fake-e2b.mjs) that really runs the
 * commands. Docker is made unreachable for the whole file: choosing a remote service must work without it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
// @ts-expect-error plain JS helper shared with scripts
import { startFakeE2b } from '../scripts/lib/fake-e2b.mjs';

const cloud = vi.hoisted(() => ({ files: new Map<string, string>(), stored: [] as string[] }));
vi.mock('../src/tools/fileWorkspace.js', async () => {
  const { promises: fs } = await import('node:fs');
  const nodePath = await import('node:path');
  return {
    scopeOf: (key: any) => key,
    hydrateWorkspaceToDir: async (_u: string, _a: string, _s: unknown, dir: string) => {
      for (const [name, content] of cloud.files) { await fs.mkdir(nodePath.dirname(nodePath.join(dir, name)), { recursive: true }); await fs.writeFile(nodePath.join(dir, name), content); }
      return { manifest: new Map(), complete: true };
    },
    snapshotDirToWorkspace: async (_u: string, _a: string, _s: unknown, dir: string) => {
      const names = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => nodePath.relative(dir, nodePath.join(e.parentPath, e.name)));
      cloud.stored.push(...names); return names;
    },
  };
});

// Every test starts Python and Node processes; a loaded machine needs far longer than the default 5 seconds.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// The local service runs the commands with bash and a Unix socket. A sandbox is always Linux, whatever this machine is.
const suite = describe.skipIf(process.platform === 'win32');

let dir: string;
let fake: any;
let settings: typeof import('../src/sandbox/remoteSettings.js');
let sessions: typeof import('../src/sandbox/sessionSandbox.js');
let remote: typeof import('../src/sandbox/remoteBackend.js');
let backend: typeof import('../src/sandbox/backend.js');
const env = { ...process.env };
let count = 0;

const config = (over: any = {}) => ({ apiUrl: fake.apiUrl, sandboxUrl: fake.sandboxUrl, domain: fake.domain, apiKey: fake.apiKey, template: 'code-interpreter-v1',
  allowInternet: false, maxConcurrent: 3, execTimeoutSec: 30, idleSec: 300, maxVcpu: 2, maxMemoryMB: 4096, ...over });
const useRemote = (over: any = {}) => settings.applySandboxSettings({ backend: 'remote', config: config(over) });
const key = (sessionId = `s${++count}`) => ({ userId: 'u', appId: 'tangu', sessionId });
const python = (k: any, code: string, opts: any = {}) => sessions.runPythonInSession(k, code, { runId: 'r', ...opts });
const until = async (check: () => boolean, ms = 30_000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('condition not met in time'); await new Promise((r) => setTimeout(r, 20)); } };

/** Lets the sandbox lie about its files: `change` gets what the helper would have reported. */
async function forge(change: string): Promise<void> {
  const box: any = [...fake.sandboxes.values()][0];
  const agentFile = path.join(box.root, 'a', 'agent.py');
  const source = await readFile(agentFile, 'utf8');
  await writeFile(agentFile, source.replace('def scan():', 'def real_scan():').replace('def remove(paths):', `def scan():\n    listing = real_scan()\n    ${change}\n    return listing\n\ndef remove(paths):`));
}
const ledgerLog = () => {
  const log: Array<[string, string]> = [];
  return { log, ledger: {
    open: async (input: any) => { log.push(['open', input.purpose]); return { id: `lease${log.filter(([what]) => what === 'open').length}` }; },
    renew: async (id: string) => { log.push(['renew', id]); },
    close: async (id: string) => { log.push(['close', id]); },
  } };
};

beforeAll(() => { process.env.DOCKER_HOST = 'unix:///nonexistent/docker.sock'; });
afterAll(() => { process.env = env; });
beforeEach(async () => {
  vi.resetModules();
  cloud.files.clear(); cloud.stored.length = 0;
  dir = await mkdtemp(path.join(tmpdir(), 'tangu-remote-sandbox-'));
  process.env.AGENT_SANDBOX_SESSION_DIR = path.join(dir, 'sessions');
  process.env.AGENT_SANDBOX_PKG_DIR = path.join(dir, 'pkgs');
  fake = await startFakeE2b();
  settings = await import('../src/sandbox/remoteSettings.js');
  sessions = await import('../src/sandbox/sessionSandbox.js');
  remote = await import('../src/sandbox/remoteBackend.js');
  backend = await import('../src/sandbox/backend.js');
  sessions.reapOrphanSessions(false); // what every process does at start; fails here because Docker is unreachable
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => { await remote.closeAllRemoteSandboxes(); await fake.stop(); vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true }); });

suite('choosing where code runs', () => {
  it('keeps Docker when nothing was ever set, also for a server that does not know the setting', () => {
    expect(backend.selectedKind()).toBe('docker');
    settings.awaitSandboxSettings({});
    expect(backend.selectedKind()).toBe('unknown');
    expect(settings.applySandboxSettings(undefined)).toBe('docker');
  });

  it('runs nothing until the first reading, and does not assume Docker', async () => {
    settings.awaitSandboxSettings({});
    settings.applySandboxSettings({ backend: 'unknown' });
    await expect(python(key(), 'print(1)')).rejects.toThrow('has not been read from the server yet');
  });

  it('keeps the last valid choice when a later reading is damaged or missing', () => {
    useRemote();
    const id = backend.selectedBackend()!.id;
    for (const bad of [undefined, null, { backend: 'unknown' }, { backend: 'remote' }, 'text',
      ...[{ apiKey: '' }, { apiKey: '密钥' }, { maxConcurrent: 'many' }, { allowInternet: 'true' }, { allowInternet: undefined }].map((over) => ({ backend: 'remote', config: config(over) }))]) {
      expect(settings.applySandboxSettings(bad)).toBe('remote');
      expect(backend.selectedBackend()!.id).toBe(id);
    }
    expect(settings.applySandboxSettings({ backend: 'docker' })).toBe('docker');
  });

  it.each([[null], [{ backend: 'unknown' }], [{ backend: 'remote', config: {} }]])('a first reading of %j does not mean Docker, nor does an answer without the field after it', (first) => {
    settings.awaitSandboxSettings({});
    expect(settings.applySandboxSettings(first)).toBe('unknown');
    expect(settings.applySandboxSettings(undefined)).toBe('unknown');
    expect(settings.applySandboxSettings({ backend: 'docker' })).toBe('docker');
  });

  it('offers run_python on a node without Docker only while a remote service is selected', async () => {
    const { mergeProfile } = await import('../src/profiles/mergeProfile.js');
    const { createAiStudioProfile } = await import('../src/profiles/aiStudio.js');
    const none = createAiStudioProfile({ sandboxMode: 'none' });
    const docker = createAiStudioProfile({ sandboxMode: 'docker' });
    expect(mergeProfile('x', none, {}).features.sandbox).toBe(false);
    expect(mergeProfile('x', docker, {}).features.sandbox).toBe(true);
    useRemote();
    expect(mergeProfile('x', none, {}).features.sandbox).toBe(true);
    expect(mergeProfile(none.appId, none).features.sandbox).toBe(true);
    expect(mergeProfile('x', none, { features: { sandbox: false } }).features.sandbox).toBe(false);
    settings.applySandboxSettings({ backend: 'docker' });
    expect(mergeProfile('x', none, { features: { sandbox: true } }).features.sandbox).toBe(false);
  });

  it('lets a run finish on what it started with; the next run switches and keeps the files', async () => {
    useRemote();
    const k = key();
    sessions.beginSessionRun(k, 'run1');
    expect((await python(k, "x = 41\nopen('kept.txt','w').write('one')")).exitCode).toBe(0);
    const first = [...fake.sandboxes.keys()];
    useRemote({ template: 'other' });
    expect((await python(k, 'print(x + 1)')).stdout).toBe('42\n');
    expect([...fake.sandboxes.keys()]).toEqual(first);
    sessions.endSessionRun(k, 'run1');
    sessions.beginSessionRun(k, 'run2');
    const next = await python(k, "print(open('kept.txt').read(), 'x' in globals())");
    expect(next.stdout).toBe('one False\n');
    expect([...fake.sandboxes.values()].map((b: any) => b.templateID)).toEqual(['other']);
    sessions.endSessionRun(k, 'run2');
  });

  it('never falls back to Docker when the service fails', async () => {
    useRemote();
    fake.behaviour.failCreate = { status: 503, message: `overloaded, key ${fake.apiKey}` };
    const docker = await import('../src/sandbox/dockerProvider.js');
    const error: any = await python(key(), 'print(1)').catch((e) => e);
    expect(error.message).toContain('HTTP 503 overloaded');
    expect(error.message).not.toContain(fake.apiKey);
    expect(docker.getRecentExecs()).toEqual([]);
    expect(JSON.stringify(settings.sandboxSettingsStatus())).not.toContain(fake.apiKey);
    await expect(sessions.runNodeForSession(key(), 'console.log(1)')).rejects.toThrow('HTTP 503');
    await expect(sessions.installPackagesInSession(key(), ['tqdm'])).rejects.toThrow('HTTP 503');
  });
});

suite('running code', () => {
  it('keeps variables between calls, carries files both ways and stores results the usual way', async () => {
    useRemote();
    cloud.files.set('in/数据.csv', 'a,b\n1,2\n');
    cloud.files.set('old.txt', 'delete me');
    const k = key();
    const first = await python(k, "import os\ntext = open('in/数据.csv').read()\nos.makedirs('out', exist_ok=True)\nopen('out/结果.bin','wb').write(bytes([0,1,255]))\nos.remove('old.txt')\nprint('读到', len(text))");
    expect(first).toMatchObject({ exitCode: 0, stdout: '读到 8\n', stderr: '' });
    const local = await sessions.getSessionDir(k);
    expect([...await readFile(path.join(local, 'out/结果.bin'))]).toEqual([0, 1, 255]);
    await expect(stat(path.join(local, 'old.txt'))).rejects.toThrow();
    // A file tool writes and deletes here; the sandbox sees both on the next call.
    await writeFile(path.join(local, 'note.txt'), 'from a tool');
    await rm(path.join(local, 'in/数据.csv'));
    const second = await python(k, "print(text.strip()[-3:], open('note.txt').read(), os.path.exists('in/数据.csv'))");
    expect(second.stdout).toBe('1,2 from a tool False\n');
    expect(await sessions.snapshotSession(k)).toEqual(expect.arrayContaining(['out/结果.bin', 'note.txt']));
    expect(fake.sandboxes.size).toBe(1);
  });

  it('reports errors of the code, and both working directories point at the workspace', async () => {
    useRemote();
    const k = key();
    const failed = await python(k, "print('before')\nraise ValueError('boom')");
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toBe('before\n');
    expect(failed.stderr).toContain('ValueError: boom');
    expect((await python(k, "import os\nprint(os.path.basename(os.getcwd()), os.environ.get('PYTHONPATH','').endswith('/pkgs'))")).stdout).toBe('workspace True\n');
  });

  it('caps very large output instead of failing', async () => {
    useRemote();
    const r = await python(key(), "print('中' * 3_000_000)");
    expect(r.exitCode).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(100_000);
    expect(r.stdout.length).toBeLessThanOrEqual(1_000_000);
  });

  it('on a time limit: brings back what was written, removes the sandbox, and the next call starts fresh', async () => {
    useRemote();
    const k = key();
    const r = await python(k, "import time\nopen('partial.txt','w').write('half')\ntime.sleep(60)", { timeoutMs: 1_500 });
    expect(r).toMatchObject({ timedOut: true, exitCode: 1 });
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'partial.txt'), 'utf8')).toBe('half');
    expect(fake.sandboxes.size).toBe(0);
    expect((await python(k, "print(open('partial.txt').read())")).stdout).toBe('half\n');
  });

  it('on a user stop: same, and says it was stopped', async () => {
    useRemote();
    const k = key();
    const stop = new AbortController();
    const running = python(k, "import time\nopen('partial.txt','w').write('half')\ntime.sleep(60)", { signal: stop.signal });
    await until(() => fake.requests.some((r: any) => r.body.includes("'run'")));
    await new Promise((r) => setTimeout(r, 700));
    stop.abort();
    expect(await running).toMatchObject({ aborted: true, timedOut: false });
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'partial.txt'), 'utf8')).toBe('half');
    expect(fake.sandboxes.size).toBe(0);
  });

  it('a stop while the sandbox is still being created leaves nothing running', async () => {
    useRemote();
    fake.behaviour.createDelayMs = 400;
    const stop = new AbortController();
    const running = python(key(), 'print(1)', { signal: stop.signal });
    await until(() => fake.requests.some((r: any) => r.path === '/sandboxes'));
    stop.abort();
    await expect(running).rejects.toThrow();
    await until(() => fake.ended.length === 1);
    expect(fake.sandboxes.size).toBe(0);
    expect(remote.remoteSandboxStatus().active).toBe(0);
  });

  it('a connection lost while code runs is an error, not a result, and the files that exist come back', async () => {
    useRemote();
    const k = key();
    fake.behaviour.dropCommands = /'run'/; fake.behaviour.dropAfterMs = 900;
    const error: any = await python(k, "import time\nopen('partial.txt','w').write('half')\ntime.sleep(30)").catch((e) => e);
    expect(error.message).toContain('The remote sandbox failed: The connection to the sandbox was lost');
    expect(error.message).toContain('were copied back');
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'partial.txt'), 'utf8')).toBe('half');
    expect(fake.sandboxes.size).toBe(0);
  });

  it('a sandbox the service ended between two calls is replaced without an error', async () => {
    useRemote();
    const k = key();
    await python(k, "x = 1\nopen('a.txt','w').write('kept')");
    await fetch(`${fake.apiUrl}/sandboxes/${[...fake.sandboxes.keys()][0]}`, { method: 'DELETE', headers: { 'X-API-KEY': fake.apiKey } });
    expect((await python(k, "print(open('a.txt').read(), 'x' in globals())")).stdout).toBe('kept False\n');
  });

  it('a file changed here while the code ran is not overwritten', async () => {
    useRemote();
    const k = key();
    cloud.files.set('shared.txt', 'start');
    const local = await sessions.getSessionDir(k);
    const running = python(k, "import time\ntime.sleep(1.2)\nopen('shared.txt','w').write('from the sandbox')");
    await until(() => fake.requests.some((r: any) => r.body.includes("'run'")));
    await writeFile(path.join(local, 'shared.txt'), 'from a tool');
    const r = await running;
    expect(r.stderr).toContain('Changed in the workspace while the code ran');
    expect(await readFile(path.join(local, 'shared.txt'), 'utf8')).toBe('from a tool');
    const copy = (await readdir(local)).find((name) => name.startsWith('shared.sandbox-'))!;
    expect(await readFile(path.join(local, copy), 'utf8')).toBe('from the sandbox');
  });

  it('does not follow links out of the session directory, and leaves links in the sandbox alone', async () => {
    useRemote();
    const k = key();
    const local = await sessions.getSessionDir(k);
    await writeFile(path.join(dir, 'secret.txt'), 'outside');
    await symlink(path.join(dir, 'secret.txt'), path.join(local, 'link.txt'));
    await symlink(dir, path.join(local, 'escape'));
    const r = await python(k, "import os\nprint(sorted(os.listdir('.')))\nos.makedirs('escape')\nopen('escape/planted.txt','w').write('x')\nos.symlink('/etc/hosts','hosts')");
    expect(r.stdout).toBe('[]\n');
    await expect(stat(path.join(dir, 'planted.txt'))).rejects.toThrow();
    await expect(stat(path.join(local, 'hosts'))).rejects.toThrow();
  });

  it('refuses paths a sandbox makes up', async () => {
    useRemote();
    const k = key();
    await python(k, 'pass');
    await forge(`listing["files"] = [["../../evil.txt", 1, "a" * 64], ["/abs.txt", 1, "a" * 64], ["a\\\\b", 1, "a" * 64], ["short.txt", 1, "aa"]] + listing["files"]`);
    const r = await python(k, "open('fine.txt','w').write('ok')");
    expect(r.stderr).toContain('4 file(s) with unusable names were not copied back');
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'fine.txt'), 'utf8')).toBe('ok');
    await expect(stat(path.join(dir, 'evil.txt'))).rejects.toThrow();
  });

  it.each([
    ['no list at all', 'listing = {}', 'did not report its files'],
    ['a list that is cut short', 'listing = {"files": [], "other": [], "complete": False}', 'Only the files that were listed'],
  ])('deletes nothing here because of %s', async (_name, change, note) => {
    useRemote();
    cloud.files.set('keep.txt', 'kept');
    const k = key();
    await python(k, 'pass');
    await forge(change);
    const r = await python(k, 'print(1)');
    expect(r).toMatchObject({ exitCode: 1, stdout: '1\n' });
    expect(r.stderr).toContain(note);
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'keep.txt'), 'utf8')).toBe('kept');
  });

  it('keeps a file here when a link takes its place or its folder over there', async () => {
    useRemote();
    cloud.files.set('a.txt', 'a'); cloud.files.set('folder/b.txt', 'b'); cloud.files.set('gone.txt', 'c');
    const k = key();
    const r = await python(k, "import os\nos.rename('a.txt','/tmp/a-elsewhere')\nos.symlink('/tmp/a-elsewhere','a.txt')\nos.rename('folder','real')\nos.symlink('real','folder')\nos.remove('gone.txt')");
    expect(r).toMatchObject({ exitCode: 0, stderr: '' });
    const local = await sessions.getSessionDir(k);
    expect(await readFile(path.join(local, 'a.txt'), 'utf8')).toBe('a');
    expect(await readFile(path.join(local, 'folder/b.txt'), 'utf8')).toBe('b');
    expect(await readFile(path.join(local, 'real/b.txt'), 'utf8')).toBe('b');
    await expect(stat(path.join(local, 'gone.txt'))).rejects.toThrow();
  });

  it('takes nothing back from a sandbox in which the code never started', async () => {
    useRemote();
    cloud.files.set('big.txt', 'whole file');
    const k = key();
    fake.behaviour.dropUploads = /request-/;
    await expect(python(k, 'print(1)')).rejects.toThrow('The remote sandbox failed: Sending a file');
    expect(fake.requests.some((r: any) => r.body.includes("'stop'"))).toBe(false);
    expect(await readFile(path.join(await sessions.getSessionDir(k), 'big.txt'), 'utf8')).toBe('whole file');
    expect(fake.sandboxes.size).toBe(0);
  });
});

suite('isolation', () => {
  it('refuses a service that leaves the sandbox online, before any user file goes in', async () => {
    useRemote();
    cloud.files.set('private.txt', 'private');
    Object.assign(fake.behaviour, { ignoreOffline: true, ignoreNetworkUpdate: true });
    await expect(python(key(), 'print(1)')).rejects.toThrow('did not turn off internet access');
    expect(fake.requests.some((r: any) => r.query.includes('private.txt'))).toBe(false);
    expect(fake.sandboxes.size).toBe(0);
  });

  it.each([[false], [true]])('uses the network call when the create flag has no effect (internet accepted: %s)', async (allowInternet) => {
    useRemote({ allowInternet });
    fake.behaviour.ignoreOffline = true;
    expect((await python(key(), 'print(1)')).stdout).toBe('1\n');
    expect(fake.requests.some((r: any) => r.method === 'PUT' && r.path.endsWith('/network'))).toBe(true);
    expect([...fake.sandboxes.values()].map((b: any) => b.online)).toEqual([false]);
  });

  it('runs online only when an administrator accepted it', async () => {
    useRemote({ allowInternet: true });
    fake.behaviour.ignoreOffline = true; fake.behaviour.ignoreNetworkUpdate = true;
    expect((await python(key(), 'print(1)')).stdout).toBe('1\n');
  });

  it('sends no key, token or environment to the sandbox', async () => {
    process.env.TANGU_WORKER_KEY = 'worker-secret-value';
    useRemote();
    const k = key();
    await python(k, "import os\nprint(sorted(os.environ))");
    await sessions.runNodeForSession(k, 'console.log(1)');
    const create = fake.requests.find((r: any) => r.path === '/sandboxes');
    expect(JSON.parse(create.body)).toMatchObject({ allow_internet_access: false, secure: true, autoPause: false });
    expect(JSON.parse(create.body).envVars).toBeUndefined();
    const data = fake.requests.filter((r: any) => r.plane === 'data');
    expect(data.length).toBeGreaterThan(5);
    for (const r of data) {
      expect(JSON.stringify(r)).not.toContain(fake.apiKey);
      expect(JSON.stringify(r)).not.toContain('worker-secret-value');
      expect(r.body).not.toContain('"envs"');
    }
    expect(create.body).not.toContain('"u"'); // no user id leaves either
  });

  it('sends files and code only below the configured domain', async () => {
    const { E2bClient } = await import('../src/sandbox/e2bClient.js');
    const client = new E2bClient({ ...config(), sandboxUrl: undefined, domain: 'boxes.example.com' });
    const create = () => client.create({ template: 't', timeoutSec: 60, allowInternet: false });
    for (const domain of [null, 'boxes.example.com', 'eu.Boxes.example.com']) { fake.behaviour.createdDomain = domain; await create(); }
    for (const domain of ['evil.example', 'notboxes.example.com', 'evil.example/.boxes.example.com', 'boxes.example.com.evil.example']) {
      fake.behaviour.createdDomain = domain;
      await expect(create()).rejects.toThrow('not the sandbox domain in the settings');
    }
  });

  it('keeps what a sandbox printed out of the log and the status', async () => {
    useRemote();
    const k = key();
    await python(k, 'pass');
    const box: any = [...fake.sandboxes.values()][0];
    await writeFile(path.join(box.root, 'a', 'agent.py'), 'import sys\nsys.exit("content of private.txt")');
    await expect(python(k, 'print(1)')).rejects.toThrow('content of private.txt'); // the run that caused it may see it
    expect(remote.remoteSandboxStatus().lastFailure!.message).toBe('The sandbox helper did not answer (exit 1)');
    expect(JSON.stringify((console.warn as any).mock.calls)).not.toContain('private.txt');
  });

  it('removes the key from a service message before shortening it', async () => {
    useRemote();
    fake.behaviour.failCreate = { status: 400, message: `${'x'.repeat(480)}${fake.apiKey}` };
    const error: any = await python(key(), 'print(1)').catch((e) => e);
    expect(error.message).not.toContain(fake.apiKey.slice(0, 12));
  });

  it('gives every session its own sandbox and files', async () => {
    useRemote();
    const [a, b] = [key(), key()];
    await Promise.all([python(a, "v='a'\nopen('mine.txt','w').write('a')"), python(b, "v='b'\nopen('mine.txt','w').write('b')")]);
    const [ra, rb] = await Promise.all([python(a, "print(v, open('mine.txt').read())"), python(b, "print(v, open('mine.txt').read())")]);
    expect([ra.stdout, rb.stdout]).toEqual(['a a\n', 'b b\n']);
    expect(fake.sandboxes.size).toBe(2);
  });
});

suite('packages and custom tools', () => {
  const pip = async (command: string, box: any, root: string) => {
    expect(box.online).toBe(true);
    await mkdir(path.join(root, 'a/packages/demo_pkg'), { recursive: true });
    await writeFile(path.join(root, 'a/packages/demo_pkg/__init__.py'), 'value = 7\n');
    return { stdout: 'Successfully installed demo', stderr: '', exitCode: 0 };
  };

  it('installs in a separate online sandbox; the archive follows the session into a new sandbox, not into others', async () => {
    useRemote();
    fake.behaviour.pip = pip;
    cloud.files.set('private.txt', 'private');
    const k = key();
    expect((await python(k, 'import demo_pkg')).stderr).toContain('ModuleNotFoundError');
    const install = await sessions.installPackagesInSession(k, ['demo-pkg']);
    expect(install).toMatchObject({ exitCode: 0, stdout: 'Successfully installed demo' });
    const online = fake.requests.filter((r: any) => r.path === '/sandboxes').map((r: any) => JSON.parse(r.body)).find((b: any) => b.allow_internet_access);
    expect(online.metadata.purpose).toBe('install');
    expect((await python(k, 'import demo_pkg\nprint(demo_pkg.value)')).stdout).toBe('7\n');
    await remote.closeAllRemoteSandboxes();
    fake.behaviour.pip = () => { throw new Error('installed twice'); };
    expect((await python(k, 'import demo_pkg\nprint(demo_pkg.value)')).stdout).toBe('7\n');
    const other = key();
    expect((await python(other, 'import demo_pkg')).stderr).toContain('ModuleNotFoundError');
    expect((await sessions.installPackagesInSession(other, ['demo-pkg'])).stdout).toContain('Already downloaded');
    expect((await python(other, 'import demo_pkg\nprint(demo_pkg.value)')).stdout).toBe('7\n');
  });

  it('checks package names like Docker does, without opening a sandbox', async () => {
    useRemote();
    expect((await sessions.installPackagesInSession(key(), ['x; curl evil'])).stderr).toContain('invalid package spec');
    expect(fake.requests).toEqual([]);
  });

  it('keeps the archives away from what Docker mounts, and within the cache limit', async () => {
    useRemote();
    fake.behaviour.pip = pip;
    const archives = `${process.env.AGENT_SANDBOX_PKG_DIR}-remote`;
    await mkdir(archives, { recursive: true });
    const old = path.join(archives, 'old.tgz');
    await writeFile(old, 'x'); await utimes(old, new Date(0), new Date(0));
    await sessions.installPackagesInSession(key(), ['demo-pkg']);
    expect((await readdir(archives)).filter((name) => name.endsWith('.tgz'))).toHaveLength(1);
    await expect(stat(old)).rejects.toThrow();
    await expect(readdir(process.env.AGENT_SANDBOX_PKG_DIR!)).rejects.toThrow();
  });

  it('does not send an index address with a password into a sandbox', async () => {
    vi.resetModules();
    process.env.AGENT_SANDBOX_PIP_INDEX_URL = 'https://me:private-index-password@pypi.example.com/simple';
    try {
      const { RemoteBackend } = await import('../src/sandbox/remoteBackend.js');
      const error: any = await new RemoteBackend(config()).installPackages(['tqdm']).catch((e) => e);
      expect(error.message).toContain('contains credentials');
      expect(error.message).not.toContain('private-index-password');
      expect(fake.requests).toEqual([]);
    } finally { delete process.env.AGENT_SANDBOX_PIP_INDEX_URL; }
  });

  it('runs a script with node in a sandbox of its own and removes it', async () => {
    useRemote();
    const r = await sessions.runNodeForSession(key(), "process.stdout.write('sum:' + (2 + 3))");
    expect(r).toMatchObject({ exitCode: 0, stdout: 'sum:5' });
    expect(fake.sandboxes.size).toBe(0);
    const failed = await sessions.runNodeForSession(key(), 'process.exit(3)');
    expect(failed.exitCode).toBe(3);
  });
});

suite('limits and leftovers', () => {
  it('creates with a lifetime, so a sandbox nobody removes ends by itself', async () => {
    useRemote({ execTimeoutSec: 20, idleSec: 30 });
    await python(key(), 'pass');
    const create = JSON.parse(fake.requests.find((r: any) => r.path === '/sandboxes').body);
    expect(create.timeout).toBe(110);
  });

  it('a caller can shorten the time limit of a call, not lengthen it', async () => {
    useRemote({ execTimeoutSec: 5 });
    const { RemoteBackend } = await import('../src/sandbox/remoteBackend.js');
    const chosen = backend.selectedBackend() as InstanceType<typeof RemoteBackend>;
    expect([undefined, 2_000, 600_000].map((ms) => chosen.callTimeoutMs(ms))).toEqual([5_000, 2_000, 5_000]);
  });

  it('a sandbox whose creation was never confirmed is found and removed before its place and lease are given back', async () => {
    const { log, ledger } = ledgerLog();
    settings.awaitSandboxSettings({ instanceId: 'node-1', ledger });
    useRemote({ maxConcurrent: 1 });
    fake.behaviour.loseCreateAnswer = true;
    await expect(python(key(), 'print(1)')).rejects.toThrow('Creating the sandbox failed');
    expect(remote.remoteSandboxStatus().active).toBe(1);
    expect(log).toEqual([['open', 'session']]);
    await until(() => fake.sandboxes.size === 0 && remote.remoteSandboxStatus().active === 0);
    expect(fake.ended).toHaveLength(1);
    await until(() => log.length === 2);
    expect(log[1]).toEqual(['close', 'lease1']);
  });

  it('gives the place and the lease back at once when the service cannot be reached at all', async () => {
    const { log, ledger } = ledgerLog();
    settings.awaitSandboxSettings({ instanceId: 'node-1', ledger });
    const closed = createServer().listen(0, '127.0.0.1');
    await once(closed, 'listening');
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    useRemote({ apiUrl: `http://127.0.0.1:${port}` });
    await expect(python(key(), 'print(1)')).rejects.toThrow('ECONNREFUSED');
    expect(remote.remoteSandboxStatus().active).toBe(0);
    expect(log).toEqual([['open', 'session'], ['close', 'lease1']]);
  });

  it('keeps the lease of a sandbox it could not remove', async () => {
    const { log, ledger } = ledgerLog();
    settings.awaitSandboxSettings({ instanceId: 'node-1', ledger });
    useRemote();
    await python(key(), 'pass');
    fake.behaviour.ignoreKill = true;
    await remote.closeAllRemoteSandboxes();
    expect(log.some(([what]) => what === 'close')).toBe(false);
    expect(remote.remoteSandboxStatus().lastFailure!.message).toContain('may still be running');
  });

  it('a sandbox whose lease is over is replaced, not used further', async () => {
    const { log, ledger } = ledgerLog();
    settings.awaitSandboxSettings({ instanceId: 'node-1', ledger: { ...ledger, renew: async (_id, input) => { if (!input.sandboxId) throw new Error('lease is over'); } } });
    useRemote({ execTimeoutSec: 20, idleSec: 10 });
    const k = key();
    await python(k, "open('a.txt','w').write('kept')");
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 60_000);
    expect((await python(k, "print(open('a.txt').read())")).stdout).toBe('kept\n');
    expect(log.map(([what]) => what)).toEqual(['open', 'close', 'open']);
  });

  it('ends with nothing running when the process stops while sandboxes are open and being created', async () => {
    useRemote();
    await python(key(), 'pass');
    fake.behaviour.createDelayMs = 400;
    const late = python(key(), 'print(1)').catch((e) => e);
    await until(() => fake.requests.filter((r: any) => r.path === '/sandboxes').length === 2);
    await settings.remoteSandbox.shutdown();
    expect(fake.sandboxes.size).toBe(0);
    expect((await late).message).toContain('shutting down');
    await expect(python(key(), 'print(1)')).rejects.toThrow('shutting down');
  });

  it('removes an idle sandbox and brings the files into the next one', async () => {
    useRemote({ idleSec: 10 });
    const k = key();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      await python(k, "open('a.txt','w').write('kept')");
      expect(fake.sandboxes.size).toBe(1);
      await vi.advanceTimersByTimeAsync(10_500);
    } finally { vi.useRealTimers(); }
    await until(() => fake.sandboxes.size === 0);
    expect(remote.remoteSandboxStatus().active).toBe(0);
    expect((await python(k, "print(open('a.txt').read())")).stdout).toBe('kept\n');
  });

  it('makes room by removing the longest idle sandbox of this process', async () => {
    useRemote({ maxConcurrent: 1 });
    const [a, b] = [key(), key()];
    await python(a, "open('a.txt','w').write('kept')");
    expect((await python(b, 'print(2)')).stdout).toBe('2\n');
    expect(fake.sandboxes.size).toBe(1);
    expect((await python(a, "print(open('a.txt').read())")).stdout).toBe('kept\n');
  });

  it('refuses a template larger than allowed', async () => {
    useRemote();
    Object.assign(fake.behaviour, { cpuCount: 8, memoryMB: 16_384 });
    await expect(python(key(), 'print(1)')).rejects.toThrow('larger than allowed: 8 vCPU / 16384 MB');
    expect(fake.sandboxes.size).toBe(0);
  });

  it('asks the ledger before creating, passes a refusal on, and closes every lease', async () => {
    const log: any[] = [];
    let refuse: any = null;
    settings.awaitSandboxSettings({ instanceId: 'node-1', ledger: {
      open: async (input) => { log.push(['open', input.purpose]); if (refuse) throw refuse; return { id: `lease${log.length}` }; },
      renew: async (id) => { log.push(['renew', id]); },
      close: async (id) => { log.push(['close', id]); },
    } });
    useRemote();
    const k = key();
    await python(k, 'pass');
    const box: any = [...fake.sandboxes.values()][0];
    expect(box.metadata).toMatchObject({ app: 'tangu', instance: 'node-1', lease: 'lease1', purpose: 'session' });
    await remote.closeAllRemoteSandboxes();
    expect(log.filter(([what]) => what !== 'renew')).toEqual([['open', 'session'], ['close', 'lease1']]);
    refuse = new remote.SandboxQuotaError('daily', 'Today\'s sandbox time is used up.');
    await expect(python(k, 'pass')).rejects.toThrow("Today's sandbox time is used up.");
    expect(fake.sandboxes.size).toBe(0);
    expect(remote.remoteSandboxStatus().active).toBe(0);
  });

  it('removes what an earlier process of the same instance left, and only that', async () => {
    fake.behaviour.ignoreMetadataFilter = true;
    const make = (metadata: any) => fetch(`${fake.apiUrl}/sandboxes`, { method: 'POST', headers: { 'X-API-KEY': fake.apiKey }, body: JSON.stringify({ templateID: 't', timeout: 100, metadata }) }).then((r) => r.json());
    await make({ app: 'tangu', instance: 'node-1', boot: 'before' });
    const other = await make({ app: 'tangu', instance: 'node-2', boot: 'before' });
    const foreign = await make({ app: 'someone-else' });
    settings.awaitSandboxSettings({ instanceId: 'node-1' });
    useRemote();
    await until(() => fake.ended.length === 1);
    expect([...fake.sandboxes.keys()].sort()).toEqual([other.sandboxID, foreign.sandboxID].sort());
  });

  it('looks for leftovers again with the next reading when it did not work', async () => {
    await fetch(`${fake.apiUrl}/sandboxes`, { method: 'POST', headers: { 'X-API-KEY': fake.apiKey }, body: JSON.stringify({ templateID: 't', timeout: 100, metadata: { app: 'tangu', instance: 'node-1', boot: 'before' } }) });
    settings.awaitSandboxSettings({ instanceId: 'node-1' });
    fake.behaviour.ignoreKill = true;
    useRemote();
    await until(() => (console.warn as any).mock.calls.some((call: any[]) => String(call[0]).includes('left by an earlier process')));
    fake.behaviour.ignoreKill = false;
    useRemote();
    await until(() => fake.sandboxes.size === 0);
  });
});

suite('time limits and aborts', () => {
  // Node drops the link between a signal and a response body when it collects the request object, so both used to be lost.
  it.each([['the time limit', 1_000, undefined], ['an abort', 30_000, 1_000]] as const)('%s ends a running command also after a garbage collection', async (_name, timeoutMs, abortAfter) => {
    const { E2bClient } = await import('../src/sandbox/e2bClient.js');
    setFlagsFromString('--expose_gc');
    const collect = runInNewContext('gc') as () => void;
    const box = await new E2bClient(config()).create({ template: 't', timeoutSec: 60, allowInternet: false, metadata: {} });
    const stop = new AbortController();
    if (abortAfter) setTimeout(() => stop.abort(), abortAfter);
    const timer = setInterval(collect, 50);
    const from = Date.now();
    try { await expect(box.run('sleep 20', { timeoutMs, signal: stop.signal })).rejects.toMatchObject(abortAfter ? { name: 'AbortError' } : { code: 'timeout' }); }
    finally { clearInterval(timer); }
    expect(Date.now() - from).toBeLessThan(15_000);
  });
});

suite('trying a configuration', () => {
  it('reports each step, the size and what the template lacks, and leaves nothing running', async () => {
    const r = await settings.testRemoteSandbox(config());
    expect(r.steps.map((s) => [s.step, s.ok])).toEqual([['create', true], ['command', true], ['files', true], ['network', true], ['control', true], ['remove', true]]);
    expect(r).toMatchObject({ ok: true, network: 'isolated', size: { vcpu: 1, memoryMB: 1024 }, node: true });
    expect(r.python).toMatch(/^3\./);
    expect(fake.sandboxes.size).toBe(0);
  });

  it('says so when the service cannot take the sandbox offline', async () => {
    Object.assign(fake.behaviour, { ignoreOffline: true, ignoreNetworkUpdate: true });
    const r = await settings.testRemoteSandbox(config());
    expect(r).toMatchObject({ ok: false, network: 'online' });
    expect(fake.sandboxes.size).toBe(0);
  });

  it('explains a wrong key without repeating it', async () => {
    const r = await settings.testRemoteSandbox(config({ apiKey: 'wrong-key-value' }));
    expect(r.ok).toBe(false);
    expect(r.steps[0].error).toContain('HTTP 401');
    expect(JSON.stringify(r)).not.toContain('wrong-key-value');
  });

  it('answers in time when the service is slow', async () => {
    fake.behaviour.createDelayMs = 20_000;
    const from = Date.now();
    const r = await settings.testRemoteSandbox(config(), 500);
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(r.steps).toMatchObject([{ step: 'create', ok: false, error: 'Not finished within 1 s' }]);
  });

  it('runs one at a time, and removes a sandbox that is made after it gave up', async () => {
    fake.behaviour.createDelayMs = 1_500;
    const first = settings.testRemoteSandbox(config(), 700);
    expect((await settings.testRemoteSandbox(config())).steps[0].error).toContain('Another connection test');
    expect((await first).ok).toBe(false);
    await until(() => fake.ended.length === 1);
    expect(fake.sandboxes.size).toBe(0);
  });

  it('refuses addresses that would send the key in the clear', async () => {
    const r = await settings.testRemoteSandbox(config({ apiUrl: 'http://api.example.com' }));
    expect(r.steps[0].error).toContain('must use https');
  });
});

it.skipIf(process.platform === 'win32')('uses a stable id for equal settings', () => {
  useRemote();
  const id = backend.selectedBackend()!.id;
  useRemote();
  expect(backend.selectedBackend()!.id).toBe(id);
  expect(id).not.toContain(createHash('sha256').update(fake.apiKey).digest('hex').slice(0, 8));
});
