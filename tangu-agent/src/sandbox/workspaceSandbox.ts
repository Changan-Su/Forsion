/**
 * Command line for a workspace task: work handed over by someone other than the owner of this computer.
 *
 * The host sandbox tiers (hostSandbox.ts) restrict writing but read the whole disk. Here reading is denied too: a command
 * sees the system folders, the toolchains found on PATH (workspaceToolchain.ts), the folder of this one task and its own
 * temporary folder. HOME points into that temporary folder, the environment is rebuilt from an allowlist, and every kind
 * of socket is closed.
 *
 * There is no fallback. If the sandbox cannot be set up, or its self-test fails, no command runs.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import type { Writable } from 'node:stream';
import path from 'node:path';
import { assertHostSpawnAllowed } from '../core/hostSpawn.js';
import { agentsDir, forsionSharedDir, tanguHome } from '../core/tanguHome.js';
import { hostSandboxBackend } from './hostSandbox.js';
import { canonicalFuturePath, credentialPaths, protectedAncestors, protectedHostPaths } from './hostSandboxProtection.js';
import { isInside, resolveWorkspaceToolchain, type WorkspaceToolchain } from './workspaceToolchain.js';

export interface WorkspaceSandboxOptions {
  /** Stable per task and kept with it: after an engine restart the same id still finds processes the task left behind. */
  id: string;
  /** The only project folder the commands can read and write. */
  root: string;
  /** Further folders that must stay unreadable, e.g. the owner's notes. A root that touches one is refused. */
  forbidden?: string[];
  /** PATH to resolve toolchains from (default: the engine's). */
  path?: string;
  /** Commands can read the root and write only the temporary folder. */
  readOnly?: boolean;
  /** The one loopback port the commands may connect to: the engine's own proxy for a command the owner let onto the network (networkProxy.ts). */
  proxyPort?: number;
}
export interface WorkspaceSandbox {
  readonly id: string;
  readonly root: string;
  /** HOME and temporary files of the commands. */
  readonly scratch: string;
  spawn(argv: string[]): ChildProcess;
  shell(command: string): ChildProcess;
  /** Kills every process of the task that is running now; further commands can still be started. */
  stopCommands(): Promise<void>;
  /** Kills every process of the task, including ones that left the process group. Rejects if any survives. */
  stop(): Promise<void>;
  /** stop(), then removes the temporary folder. */
  dispose(): Promise<void>;
}
export interface WorkspaceShellCapability { shell: boolean; reason?: string }

const ID = /^[A-Za-z0-9-]{8,64}$/;
const uniq = <T>(list: T[]): T[] => [...new Set(list)];

/** Where the engine keeps task copies. The only part of the engine's own folder a workspace root may lie in. */
export const workspaceCopiesDir = (): string => path.join(tanguHome(), 'workspaces');

/** Never readable, whatever a toolchain or PATH entry suggests. The deny default already covers these; this keeps a wrong allow from opening them. */
function forbiddenPaths(extra: string[]): string[] {
  const home = ['.ssh', '.aws', '.gnupg', '.config', '.docker', '.kube', '.netrc', '.npmrc', '.git-credentials', 'Library/Keychains'].map((name) => path.join(os.homedir(), name));
  return uniq([...home, '/Library/Keychains', ...credentialPaths(), tanguHome(), forsionSharedDir(), agentsDir(), ...extra].map((p) => canonicalFuturePath(p)));
}

/** Canonical root, or an error naming why this folder cannot be a workspace. */
function checkedRoot(input: string, forbidden: string[]): string {
  if (!path.isAbsolute(input)) throw new Error('A workspace needs an absolute folder path');
  const root = realpathSync.native(input);
  if (!statSync(root).isDirectory()) throw new Error('A workspace has to be a folder');
  const home = canonicalFuturePath(os.homedir());
  if (isInside(home, root)) throw new Error('This folder contains the whole home folder and cannot be a workspace');
  const copies = canonicalFuturePath(workspaceCopiesDir());
  const isCopy = root !== copies && isInside(root, copies);
  const guarded = uniq([...forbidden, ...protectedHostPaths().map((p) => canonicalFuturePath(p))]);
  if (guarded.some((f) => isInside(f, root) || (isInside(root, f) && !(isCopy && isInside(copies, f))))) {
    throw new Error('This folder holds protected files and cannot be a workspace');
  }
  return root;
}

function workspaceEnvironment(scratch: string, toolchain: WorkspaceToolchain, developer: string | null, proxyPort?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (['USER', 'LOGNAME', 'LANG', 'TERM', 'TZ'].includes(key) || /^LC_[A-Z_]+$/.test(key)) env[key] = value;
  }
  const home = path.join(scratch, 'home');
  const proxy = proxyPort ? `http://127.0.0.1:${proxyPort}` : '';
  return {
    ...env,
    PATH: toolchain.path.join(path.delimiter), HOME: home,
    TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(scratch, 'cache'),
    npm_config_cache: path.join(scratch, 'npm-cache'), npm_config_update_notifier: 'false', PIP_CACHE_DIR: path.join(scratch, 'pip-cache'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    ...(developer ? { DEVELOPER_DIR: developer } : {}),
    ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, npm_config_proxy: proxy, npm_config_https_proxy: proxy } : {}),
  };
}

// ── macOS ────────────────────────────────────────────────────────────────────

/** The folder behind the /usr/bin/git and /usr/bin/python3 stubs. Resolved outside: the stubs need services that are closed inside. */
function developerDir(): string | null {
  try {
    const dir = realpathSync.native(execFileSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    return dir === '/Library/Developer/CommandLineTools' || /^\/Applications\/[^/]+\.app\/Contents\/Developer$/.test(dir) ? dir : null;
  } catch { return null; }
}

const DARWIN_READ_DIRS = [
  '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec', '/usr/share',
  '/System/Library', '/System/Cryptexes', '/System/iOSSupport', '/Library/Apple/System/Library', '/Library/Apple/usr',
  '/private/etc/ssl', '/private/var/db/dyld', '/private/var/db/timezone', '/private/var/select', '/dev/fd',
];
const DARWIN_READ_FILES = [
  '/', '/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/dev/dtracehelper',
  ...['bashrc', 'group', 'hosts', 'localtime', 'passwd', 'paths', 'profile', 'protocols', 'services', 'shells', 'zprofile', 'zshenv', 'zshrc'].map((n) => `/private/etc/${n}`),
];
/** What language runtimes ask for at startup. Everything else stays closed, the process list (`kern.proc`) included. */
const DARWIN_SYSCTL = [
  'kern.argmax', 'kern.boottime', 'kern.hostname', 'kern.iossupportversion', 'kern.maxfiles', 'kern.maxfilesperproc', 'kern.maxproc', 'kern.maxprocperuid',
  'kern.ngroups', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status', 'kern.osversion', 'kern.secure_kernel',
  'kern.tcsm_available', 'kern.tcsm_enable', 'kern.usrstack64', 'kern.version', 'kern.willshutdown', 'security.mac.lockdown_mode_state', 'sysctl.proc_cputype', 'sysctl.proc_native', 'vm.loadavg', 'vm.swapusage',
];

/** A name only this profile allows. `sandbox_check` from outside recognises the task's processes by it (see darwinMembers). */
const markerName = (id: string): string => `tangu.workspace.${id}`;

export function workspaceSeatbeltPolicy(input: { id: string; root: string; scratch: string; dirs: string[]; files: string[]; forbidden: string[]; readOnly?: boolean; proxyPort?: number }): string {
  const q = (s: string): string => {
    if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('A workspace path contains control characters');
    return JSON.stringify(s);
  };
  const own = [input.root, input.scratch];
  const readable = [
    ...uniq([...DARWIN_READ_DIRS, ...input.dirs, ...own]).map((p) => `(subpath ${q(p)})`),
    ...uniq([...DARWIN_READ_FILES, ...input.files]).map((p) => `(literal ${q(p)})`),
  ].join(' ');
  // Resolving a path stats each parent. This gives stat on those exact folders, not their listing or contents.
  const parents = uniq(['/etc', '/tmp', '/var', ...protectedAncestors([...DARWIN_READ_DIRS, ...DARWIN_READ_FILES, ...input.dirs, ...input.files, ...own])]);
  const forbidden = input.forbidden.map((p) => `(subpath ${q(p)})`).join(' ');
  return [
    '(version 1)', '(deny default)',
    // `deny default` alone still answers process-info for every process of the user, and that returns their environment.
    '(deny process-info* signal network* mach-lookup iokit-open)',
    '(allow process-fork)', `(allow process-exec* ${readable})`,
    '(allow signal (target same-sandbox))', '(allow process-info* (target same-sandbox))',
    `(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "machdep.") ${DARWIN_SYSCTL.map((n) => `(sysctl-name ${q(n)})`).join(' ')})`,
    '(allow ipc-posix-sem)',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow mach-lookup (global-name ${q(markerName(input.id))}))`,
    `(allow file-read* ${readable})`,
    '(allow file-write* (literal "/dev/null"))',
    ...(forbidden ? [`(deny file-read* file-write* process-exec* ${forbidden})`] : []),
    `(allow file-read-metadata ${parents.map((p) => `(literal ${q(p)})`).join(' ')})`,
    `(allow file-read* ${own.map((p) => `(subpath ${q(p)})`).join(' ')})`,
    `(allow file-write* ${(input.readOnly ? [input.scratch] : own).map((p) => `(subpath ${q(p)})`).join(' ')})`,
    ...(input.proxyPort ? [`(allow network-outbound (remote ip "localhost:${Math.trunc(input.proxyPort)}"))`] : []),
    // The folders themselves stay put. Moved away and replaced by a link, the path would lead engine code outside the sandbox somewhere else.
    `(deny file-write-unlink file-write-create ${own.map((p) => `(literal ${q(p)})`).join(' ')})`,
  ].join('\n');
}

type SandboxCheck = (pid: number, operation: string, type: number, variadicType: string, name: string) => number;
let darwinApi: { check: SandboxCheck; list(): number[] } | null = null;
function darwin(): { check: SandboxCheck; list(): number[] } {
  if (darwinApi) return darwinApi;
  const koffi: typeof import('koffi') = createRequire(import.meta.url)('koffi');
  const lib = koffi.load('/usr/lib/libSystem.B.dylib');
  const listAll = lib.func('int proc_listallpids(_Out_ int32_t *buffer, int size)') as (buffer: Int32Array | null, size: number) => number;
  darwinApi = {
    check: lib.func('int sandbox_check(int pid, const char *operation, int type, ...)') as unknown as SandboxCheck,
    list() {
      const buffer = new Int32Array(Math.max(4096, listAll(null, 0) * 2));
      const count = listAll(buffer, buffer.byteLength);
      if (count <= 0) throw new Error('Cannot list processes');
      return [...buffer.subarray(0, count)].filter((pid) => pid > 1 && pid !== process.pid);
    },
  };
  return darwinApi;
}
/**
 * A command can leave its process group (setsid, double fork) but not its sandbox. The profile allows looking up one name
 * made from the task id and denies every other, so a process that is allowed that name and refused a sibling name runs under
 * exactly this profile: unsandboxed processes are allowed both, other sandboxes refuse the first or allow both.
 */
export function darwinMembers(id: string): number[] {
  const api = darwin();
  const GLOBAL_NAME_NO_REPORT = 2 | 0x40000000;
  const allowed = (pid: number, name: string): boolean => api.check(pid, 'mach-lookup', GLOBAL_NAME_NO_REPORT, 'str', name) === 0;
  return api.list().filter((pid) => allowed(pid, markerName(id)) && !allowed(pid, `${markerName(id)}.absent`));
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
function signal(pid: number, name: NodeJS.Signals): void { try { process.kill(pid, name); } catch { /* already gone */ } }

/** Stops first and kills second: a stopped process cannot fork a replacement while the rest are being killed. */
async function killDarwinMembers(id: string): Promise<void> {
  let empty = 0;
  for (let round = 0; round < 100; round++) {
    const members = darwinMembers(id);
    if (!members.length) { if (++empty === 2) return; await pause(10); continue; }
    empty = 0;
    const frozen = new Set<number>();
    for (let fresh = members; fresh.length; fresh = darwinMembers(id).filter((pid) => !frozen.has(pid))) {
      for (const pid of fresh) { frozen.add(pid); signal(pid, 'SIGSTOP'); }
    }
    for (const pid of frozen) signal(pid, 'SIGKILL');
    await pause(20);
  }
  throw new Error('Some processes of this workspace task could not be stopped');
}

// ── Linux ────────────────────────────────────────────────────────────────────

const LINUX_ETC = ['alternatives', 'group', 'hosts', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'localtime', 'mime.types', 'nsswitch.conf', 'passwd', 'pki/tls/certs', 'protocols', 'services', 'ssl/certs', 'ssl/openssl.cnf'];

/** fd the system-call filter is handed to bwrap on. */
const SECCOMP_FD = 3;
/**
 * The network namespace does not cover sockets that live in the file system, and the workspace folder may hold one of the
 * owner's. This filter refuses every socket family except IPv4, IPv6 and netlink, which have nothing to reach inside the
 * namespace. socketpair stays, runtimes use it to talk to their children. io_uring is refused because it opens sockets
 * without the socket call, the keyring calls because keyrings are not covered by the other namespaces.
 */
export function workspaceSeccompFilter(arch: string = process.arch): Buffer {
  const table: Record<string, { audit: number; socket: number; refused: number[] }> = {
    x64: { audit: 0xc000003e, socket: 41, refused: [425, 248, 249, 250] },
    arm64: { audit: 0xc00000b7, socket: 198, refused: [425, 217, 218, 219] },
  };
  const t = table[arch];
  if (!t) throw new Error(`Workspace commands are unavailable on ${arch}`);
  const LOAD = 0x20; const EQ = 0x15; const GE = 0x35; const RET = 0x06;
  const ALLOW = 0x7fff0000; const KILL = 0x80000000; const EPERM = 0x00050001; const ENOSYS = 0x00050026;
  const program: Array<[code: number, whenTrue: number, whenFalse: number, value: number]> = [
    [LOAD, 0, 0, 4], [EQ, 1, 0, t.audit], [RET, 0, 0, KILL], // another ABI numbers its calls differently
    [LOAD, 0, 0, 0], [GE, 0, 1, 0x40000000], [RET, 0, 0, ENOSYS], // x32 calls on x64
    ...t.refused.flatMap((nr): Array<[number, number, number, number]> => [[EQ, 0, 1, nr], [RET, 0, 0, ENOSYS]]),
    [EQ, 0, 5, t.socket], [LOAD, 0, 0, 16], [EQ, 3, 0, 2], [EQ, 2, 0, 10], [EQ, 1, 0, 16], [RET, 0, 0, EPERM],
    [RET, 0, 0, ALLOW],
  ];
  const out = Buffer.alloc(program.length * 8);
  program.forEach(([code, whenTrue, whenFalse, value], i) => {
    out.writeUInt16LE(code, i * 8); out.writeUInt8(whenTrue, i * 8 + 2); out.writeUInt8(whenFalse, i * 8 + 3); out.writeUInt32LE(value, i * 8 + 4);
  });
  return out;
}

export function workspaceBubblewrapArgs(input: { root: string; scratch: string; toolchain: WorkspaceToolchain; argv: string[]; readOnly?: boolean }): string[] {
  // An empty root: a path that is not listed here does not exist inside. Own process namespace, so killing bwrap kills everything.
  const args = ['--die-with-parent', '--new-session', '--unshare-all', '--cap-drop', 'ALL', '--seccomp', String(SECCOMP_FD), '--ro-bind', '/usr', '/usr'];
  if (existsSync('/usr/local/etc') && !lstatSync('/usr/local/etc').isSymbolicLink()) args.push('--tmpfs', '/usr/local/etc');
  for (const dir of ['/bin', '/sbin', '/lib', '/lib32', '/lib64']) {
    if (!existsSync(dir)) continue;
    if (lstatSync(dir).isSymbolicLink()) args.push('--symlink', readlinkSync(dir), dir);
    else args.push('--ro-bind', dir, dir);
  }
  for (const name of LINUX_ETC) args.push('--ro-bind-try', `/etc/${name}`, `/etc/${name}`);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/run');
  const mounted = ['/usr'];
  const covered = (p: string): boolean => mounted.some((dir) => isInside(p, dir));
  for (const dir of [...input.toolchain.dirs].sort((a, b) => a.length - b.length)) {
    if (!covered(dir)) { args.push('--ro-bind', dir, dir); mounted.push(dir); }
  }
  for (const file of input.toolchain.files) if (!covered(file)) args.push('--ro-bind', file, file);
  for (const link of input.toolchain.links) if (!covered(link.path)) args.push('--symlink', link.target, link.path);
  args.push('--bind', input.scratch, input.scratch, input.readOnly ? '--ro-bind' : '--bind', input.root, input.root, '--chdir', input.root, '--', ...input.argv);
  return args;
}

// ── Common ───────────────────────────────────────────────────────────────────

/** Opens the command line of one task. Throws when this computer cannot confine reads; callers must not run the command another way. */
export function openWorkspaceSandbox(options: WorkspaceSandboxOptions): WorkspaceSandbox {
  assertHostSpawnAllowed('workspace command');
  if (!ID.test(options.id)) throw new Error('Invalid workspace task id');
  const backend = hostSandboxBackend();
  if (!backend.available || !backend.executable) throw new Error(`Workspace commands are unavailable: ${backend.reason}`);
  const executable = backend.executable;
  const forbidden = forbiddenPaths(options.forbidden ?? []);
  const root = checkedRoot(options.root, forbidden);
  const mac = process.platform === 'darwin';
  if (options.proxyPort && !mac) throw new Error('Network access for workspace commands is not available on this system');
  const toolchain = resolveWorkspaceToolchain(options.path ?? process.env.PATH ?? '', os.homedir(), forbidden);
  const developer = mac ? developerDir() : null;
  if (developer) {
    toolchain.dirs.push(developer.endsWith('/Contents/Developer') ? path.dirname(developer) : developer);
    toolchain.path.splice(toolchain.path.indexOf('/usr/bin'), 0, path.join(developer, 'usr', 'bin'));
  }
  const scratch = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-workspace-')));
  const children = new Set<ChildProcess>();
  let closed = false;
  try {
    mkdirSync(path.join(scratch, 'home'));
    const env = workspaceEnvironment(scratch, toolchain, developer, options.proxyPort);
    const policy = mac ? workspaceSeatbeltPolicy({
      id: options.id, root, scratch, dirs: toolchain.dirs, files: [...toolchain.files, ...toolchain.links.map((l) => l.path)],
      forbidden, readOnly: options.readOnly, proxyPort: options.proxyPort,
    }) : '';
    const filter = mac ? null : workspaceSeccompFilter();
    const run = (argv: string[]): ChildProcess => {
      assertHostSpawnAllowed('workspace command');
      if (closed) throw new Error('This workspace task has been stopped');
      if (!argv.length || argv.some((a) => typeof a !== 'string' || a.includes('\0'))) throw new Error('Invalid command argv');
      const args = mac ? ['-p', policy, '--', ...argv] : workspaceBubblewrapArgs({ root, scratch, toolchain, argv, readOnly: options.readOnly });
      const child = spawn(executable, args, { cwd: root, env, detached: true, stdio: filter ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'] });
      if (filter) {
        // bwrap reads the filter to the end before it starts the command; a filter that did not arrive ends bwrap with an error.
        const pipe = child.stdio[SECCOMP_FD] as Writable;
        pipe.on('error', () => { /* bwrap ended first; its exit code tells */ });
        pipe.end(filter);
      }
      children.add(child);
      child.once('close', () => children.delete(child));
      child.once('error', () => children.delete(child));
      return child;
    };
    const stopCommands = async (): Promise<void> => {
      const waiting = [...children].map((child) => new Promise<void>((resolve) => { child.once('exit', () => resolve()); if (child.exitCode !== null || child.signalCode !== null) resolve(); }));
      for (const child of children) if (child.pid && child.exitCode === null && child.signalCode === null) signal(-child.pid, 'SIGKILL');
      if (mac) await killDarwinMembers(options.id);
      await Promise.race([Promise.all(waiting), pause(5000).then(() => { throw new Error('Some processes of this workspace task could not be stopped'); })]);
    };
    const stop = async (): Promise<void> => { closed = true; await stopCommands(); };
    return {
      id: options.id, root, scratch, spawn: run, shell: (command) => run(['/bin/sh', '-c', command]), stopCommands, stop,
      async dispose() { await stop(); rmSync(scratch, { recursive: true, force: true }); },
    };
  } catch (e) { rmSync(scratch, { recursive: true, force: true }); throw e; }
}

/** After an engine restart: ends processes a task left behind. Linux needs nothing, they end with the engine. */
export async function stopLeftoverWorkspaceProcesses(id: string): Promise<void> {
  if (!ID.test(id)) throw new Error('Invalid workspace task id');
  if (process.platform === 'darwin') await killDarwinMembers(id);
}

async function output(child: ChildProcess, timeoutMs: number): Promise<{ code: number | null; text: string }> {
  let text = '';
  child.stdout?.on('data', (d) => { text += d; });
  child.stderr?.on('data', (d) => { text += d; });
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { if (child.pid) signal(-child.pid, 'SIGKILL'); reject(new Error('timed out')); }, timeoutMs);
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, text }); });
  });
}

async function selfTest(): Promise<WorkspaceShellCapability> {
  const backend = hostSandboxBackend();
  if (!backend.available) return { shell: false, reason: backend.reason };
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-workspace-check-')));
  let sandbox: WorkspaceSandbox | null = null;
  try {
    const canary = path.join(base, 'canary');
    const secret = randomUUID();
    writeFileSync(canary, secret);
    mkdirSync(path.join(base, 'root'));
    sandbox = openWorkspaceSandbox({ id: randomUUID(), root: path.join(base, 'root') });
    const probe = await output(sandbox.shell(`echo ready > ready && cat ready; cat '${canary}'; exit 0`), 15_000);
    if (!probe.text.includes('ready')) return { shell: false, reason: `The sandbox did not start: ${probe.text.trim().slice(0, 200)}` };
    if (probe.text.includes(secret)) return { shell: false, reason: 'The sandbox does not keep files outside the workspace private' };
    if (process.platform === 'darwin') {
      const child = sandbox.shell('echo up; exec /bin/sleep 60');
      await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('error', reject); child.once('close', () => reject(new Error('the process ended early'))); });
      if (!darwinMembers(sandbox.id).includes(child.pid!)) return { shell: false, reason: 'Processes of a task cannot be told apart, so they could not be stopped reliably' };
    }
    return { shell: true };
  } catch (e) {
    return { shell: false, reason: `The sandbox check failed: ${(e as Error).message}` };
  } finally {
    await sandbox?.dispose().catch(() => { /* reported by the check itself */ });
    rmSync(base, { recursive: true, force: true });
  }
}
let capability: Promise<WorkspaceShellCapability> | null = null;
/** Runs a real command; a success is remembered for the engine process, a failure is tried again. `shell: false` means the task gets file tools only. */
export function workspaceShellCapability(): Promise<WorkspaceShellCapability> {
  return capability ??= selfTest().then((result) => { if (!result.shell) capability = null; return result; });
}
