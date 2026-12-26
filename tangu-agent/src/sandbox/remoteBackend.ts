/**
 * Runs sandboxed code on an E2B-compatible service.
 *
 * Rules this file keeps:
 *   - No fallback. When the service fails, the caller gets the reason; Docker is never used instead.
 *   - The sandbox is offline unless an admin accepted otherwise. The create flag is not trusted: every new sandbox is
 *     asked to reach the internet before any user file goes in, and is removed if it can.
 *   - No credentials go in: no environment variables, no tokens, and the API key stays on the control plane (e2bClient.ts).
 *   - Results live in the session directory, not in the sandbox. Changed files are fetched after every call, also after
 *     a timeout or a stop, before the sandbox is removed.
 *   - Every sandbox is created with a lifetime a little longer than one call plus the idle time, so one that nobody
 *     removes ends by itself.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { SandboxBackend, SessionSandbox } from './backend.js';
import { listConfined, readConfined, unlinkConfined, writeConfined } from './confinedFs.js';
import {
  beginExec, checkPackages, endExec, INSTALL_ONLY_BINARY, INSTALL_TIMEOUT_MS, MAX_CAPTURE, MAX_OUTPUT, PIP_INDEX_URL, PKG_DIR,
  type ExecOpts, type ExecResult,
} from './dockerProvider.js';
import { assertServiceUrl, E2bClient, E2bError, type E2bConnection, type E2bSandbox } from './e2bClient.js';
import { pythonKernelDriver } from './pythonKernelDriver.js';
import {
  AGENT_DIR, AGENT_FILE, agentCommand, DRIVER_FILE, parseAgentReply, PREPARE_COMMAND, REMOTE_AGENT, REMOTE_PACKAGES, REMOTE_WORKSPACE,
} from './remoteSandboxAgent.js';

export interface RemoteSandboxConfig extends E2bConnection {
  template: string;
  /** false (default): refuse to run when the sandbox can reach the internet. */
  allowInternet: boolean;
  maxConcurrent: number;
  execTimeoutSec: number;
  idleSec: number;
  /** Refuse templates larger than this. The template fixes the size; it cannot be chosen when creating a sandbox. */
  maxVcpu: number;
  maxMemoryMB: number;
}

export type SandboxPurpose = 'session' | 'install' | 'node';
/**
 * Shared bookkeeping outside this process: how many sandboxes are open everywhere and how long each user had one today.
 * `open` and `renew` throw a SandboxQuotaError to refuse. A lease that is never closed counts until it expires.
 */
export interface SandboxLedger {
  open(input: { purpose: SandboxPurpose; ttlSec: number }): Promise<{ id: string }>;
  renew(id: string, input: { ttlSec: number; sandboxId?: string }): Promise<void>;
  close(id: string): Promise<void>;
}
export class SandboxQuotaError extends Error {
  constructor(readonly reason: 'concurrency' | 'daily' | 'unavailable', message: string) { super(message); this.name = 'SandboxQuotaError'; }
}

const LIFETIME_MARGIN_SEC = 60;
const SLOT_WAIT_MS = 60_000;
const RECOVER_MS = 20_000;
const MAX_FILES = 500;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_PULL_BYTES = 128 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 300 * 1024 * 1024;
const TRANSFERS = 8;
/** Addresses used to find out whether a sandbox is online. Reachable from mainland China and from elsewhere. */
export const NETWORK_TARGETS = (process.env.AGENT_SANDBOX_NETWORK_TARGETS || '223.5.5.5:53,119.29.29.29:53,1.1.1.1:443,8.8.8.8:53,mirrors.aliyun.com:443,pypi.org:443')
  .split(',').map((target) => target.trim()).filter(Boolean);

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  return value;
}
function text(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${name} is missing or not valid`);
  return value.trim();
}

/** Throws on anything unusable, so a damaged setting is never mistaken for a different valid one. */
export function parseRemoteConfig(raw: any): RemoteSandboxConfig {
  if (!raw || typeof raw !== 'object') throw new Error('The sandbox setting is not an object');
  const config: RemoteSandboxConfig = {
    apiUrl: assertServiceUrl(text(raw.apiUrl, 'API address', 300), 'API address').href.replace(/\/+$/, ''),
    domain: text(raw.domain, 'Sandbox domain', 200).toLowerCase(),
    apiKey: text(raw.apiKey, 'API key', 500),
    template: text(raw.template, 'Template', 200),
    allowInternet: raw.allowInternet === true,
    maxConcurrent: integer(raw.maxConcurrent, 'Sandbox limit', 1, 200),
    execTimeoutSec: integer(raw.execTimeoutSec, 'Time limit per call', 5, 270),
    idleSec: integer(raw.idleSec, 'Idle time', 10, 3600),
    maxVcpu: integer(raw.maxVcpu, 'vCPU limit', 1, 64),
    maxMemoryMB: integer(raw.maxMemoryMB, 'Memory limit', 128, 262_144),
    ...(raw.sandboxUrl === undefined ? {} : { sandboxUrl: text(raw.sandboxUrl, 'Sandbox address', 300) }),
  };
  new E2bClient(config); // checks the addresses
  return config;
}

// ── process-wide state ──────────────────────────────────────────────────────
interface Box {
  sandbox: E2bSandbox;
  leaseId: string | null;
  /** When the service ends it by itself. */
  endsAt: number;
  backend: RemoteBackend;
  /** Removes it if nobody is using it right now; how a full process makes room. */
  release: (() => Promise<void>) | null;
  lastUsed: number;
}
const boxes = new Set<Box>();
let opening = 0;
let waiting = 0;
const bootId = randomUUID();
let instanceId = '';
let ledger: SandboxLedger | null = null;
let lastFailure: { at: string; message: string } | null = null;

export function configureRemoteSandboxes(opts: { instanceId?: string; ledger?: SandboxLedger | null }): void {
  if (opts.instanceId !== undefined) instanceId = opts.instanceId;
  if (opts.ledger !== undefined) ledger = opts.ledger;
}

export function remoteSandboxStatus() {
  return { active: boxes.size + opening, busy: [...boxes].filter((box) => !box.release).length, waiting, lastFailure };
}

function noteFailure(error: unknown): void {
  if ((error as Error)?.name === 'AbortError' || error instanceof SandboxQuotaError) return;
  lastFailure = { at: new Date().toISOString(), message: String((error as Error)?.message || error).slice(0, 300) };
  console.warn('[sandbox] remote:', lastFailure.message);
}

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

async function each<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal!.reason ?? new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/** Stops waiting on abort. The work itself goes on; the caller deals with what it still returns. */
function abandonable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

async function agent(sandbox: E2bSandbox, command: string, opts: { timeoutMs: number; signal?: AbortSignal; maxOutputBytes?: number }): Promise<any> {
  const result = await sandbox.run(command, opts);
  const reply = parseAgentReply(result.stdout);
  if (reply === null) throw new E2bError(`The sandbox helper did not answer (exit ${result.exitCode}): ${result.stderr.trim().slice(-300) || 'no output'}`);
  return reply;
}

async function prepare(sandbox: E2bSandbox, signal?: AbortSignal): Promise<void> {
  // The address of a sandbox that was created a moment ago may not answer yet.
  for (let attempt = 0; ; attempt++) {
    try {
      const made = await sandbox.run(PREPARE_COMMAND, { user: 'root', timeoutMs: 30_000, signal });
      if (made.exitCode !== 0) throw new E2bError(`Preparing the sandbox failed (exit ${made.exitCode}): ${made.stderr.trim().slice(-300)}`);
      break;
    } catch (error: any) {
      const early = error instanceof E2bError && (error.code === 'disconnected' || error.code === 'network' || [404, 502, 503, 504].includes(error.status ?? 0));
      if (!early || attempt >= 4) throw error;
      await pause(300 * 2 ** attempt, signal);
    }
  }
  await Promise.all([
    sandbox.write(AGENT_FILE, REMOTE_AGENT, { signal }),
    sandbox.write(DRIVER_FILE, pythonKernelDriver(MAX_CAPTURE), { signal }),
  ]);
}

/** Addresses the sandbox could open a connection to. */
async function reachable(sandbox: E2bSandbox, signal?: AbortSignal): Promise<string[]> {
  const reply = await agent(sandbox, agentCommand('probe', ...NETWORK_TARGETS), { timeoutMs: 20_000, signal });
  if (!Array.isArray(reply.reached)) throw new E2bError('The sandbox did not report whether it is online');
  return reply.reached.map(String);
}

/** Leaves the sandbox offline or reports that it is not. */
async function goOffline(client: E2bClient, sandbox: E2bSandbox, signal?: AbortSignal): Promise<{ offline: boolean; reached: string[]; how: 'create' | 'update' | null }> {
  let reached = await reachable(sandbox, signal);
  if (!reached.length) return { offline: true, reached, how: 'create' };
  try { await client.denyInternet(sandbox.id, signal); } catch (error) { signal?.throwIfAborted(); return { offline: false, reached, how: null }; }
  reached = await reachable(sandbox, signal);
  return { offline: !reached.length, reached, how: reached.length ? null : 'update' };
}

export class RemoteBackend implements SandboxBackend {
  readonly kind = 'remote' as const;
  readonly id: string;
  readonly client: E2bClient;
  private sizeChecked = false;

  constructor(readonly config: RemoteSandboxConfig) {
    this.client = new E2bClient(config);
    this.id = `remote:${sha256(JSON.stringify(config)).slice(0, 16)}`;
  }

  get lifetimeSec(): number { return this.config.execTimeoutSec + this.config.idleSec + LIFETIME_MARGIN_SEC; }

  openSession(session: { id: string; dir: string }): RemoteSessionSandbox { return new RemoteSessionSandbox(this, session.dir); }

  /** Takes a place in this process, then in the shared ledger. An idle sandbox of this process is removed to make room. */
  private async admit(purpose: SandboxPurpose, ttlSec: number, signal?: AbortSignal): Promise<string | null> {
    const deadline = Date.now() + SLOT_WAIT_MS;
    waiting++;
    try {
      for (;;) {
        signal?.throwIfAborted();
        if (boxes.size + opening < this.config.maxConcurrent) {
          opening++; // held by the caller from here on; given back below when the ledger refuses
          try { return ledger ? (await ledger.open({ purpose, ttlSec })).id : null; }
          catch (error) {
            opening--;
            if (!(error instanceof SandboxQuotaError) || error.reason !== 'concurrency') throw error;
          }
        }
        const idle = [...boxes].filter((box) => box.release).sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (idle) { await idle.release!(); continue; }
        if (Date.now() >= deadline) throw new SandboxQuotaError('concurrency', `All ${this.config.maxConcurrent} sandboxes are in use. Nothing was run; try again in a minute.`);
        await pause(1_000, signal);
      }
    } finally { waiting--; }
  }

  /** A sandbox that is prepared and, unless told otherwise, known to be offline. Removed again if any step fails. */
  async open(purpose: SandboxPurpose, opts: { online?: boolean; lifetimeSec?: number; signal?: AbortSignal }): Promise<Box> {
    const { signal } = opts;
    const ttlSec = opts.lifetimeSec ?? this.lifetimeSec;
    const leaseId = await this.admit(purpose, ttlSec, signal);
    let box: Box | null = null;
    let creating: Promise<E2bSandbox> | null = null;
    let counted = true; // `opening` stands for this sandbox until it is in `boxes`
    const createdAt = Date.now();
    const adopt = (sandbox: E2bSandbox): Box => {
      const made: Box = { sandbox, leaseId, endsAt: createdAt + ttlSec * 1000, backend: this, release: null, lastUsed: Date.now() };
      boxes.add(made);
      if (counted) { counted = false; opening--; }
      return made;
    };
    try {
      const allowInternet = !!opts.online || this.config.allowInternet;
      // Not cancelled mid-request: a sandbox the service made anyway would be left running with nobody knowing its id.
      creating = this.client.create({ template: this.config.template, timeoutSec: ttlSec, allowInternet,
        metadata: { app: 'tangu', instance: instanceId, boot: bootId, purpose, ...(leaseId ? { lease: leaseId } : {}) } });
      const sandbox = await abandonable(creating, signal);
      box = adopt(sandbox);
      if (leaseId) void ledger?.renew(leaseId, { ttlSec, sandboxId: sandbox.id }).catch(() => {}); // the id is only for the admin page
      const checks: Promise<unknown>[] = [prepare(sandbox, signal)];
      if (!this.sizeChecked) checks.push(this.checkSize(sandbox.id, signal));
      await Promise.all(checks);
      if (!allowInternet) {
        const network = await goOffline(this.client, sandbox, signal);
        if (!network.offline) {
          throw new E2bError(`The sandbox service did not turn off internet access (reached ${network.reached.join(', ')}), so no code was run. An administrator can choose to use this service with internet access in the sandbox settings.`, undefined, 'online');
        }
      }
      return box;
    } catch (error) {
      noteFailure(error);
      const drop = async (): Promise<void> => { if (leaseId) await ledger?.close(leaseId).catch(() => {}); };
      if (box) await this.close(box);
      else if (creating && signal?.aborted) void creating.then((late) => this.close(adopt(late)), drop);
      else await drop();
      throw error;
    } finally { if (counted) { counted = false; opening--; } }
  }

  private async checkSize(id: string, signal?: AbortSignal): Promise<void> {
    const info = await this.client.info(id, signal);
    const { cpuCount, memoryMB } = info ?? {};
    if ((cpuCount ?? 0) > this.config.maxVcpu || (memoryMB ?? 0) > this.config.maxMemoryMB) {
      throw new E2bError(`The sandbox template is larger than allowed: ${cpuCount ?? '?'} vCPU / ${memoryMB ?? '?'} MB, limit ${this.config.maxVcpu} vCPU / ${this.config.maxMemoryMB} MB. Raise the limit in the sandbox settings or use a smaller template.`, undefined, 'too-big');
    }
    this.sizeChecked = true;
  }

  /** Never throws: a sandbox that could not be removed ends by itself, and its lease then counts until that moment. */
  async close(box: Box): Promise<void> {
    if (!boxes.delete(box)) return;
    box.release = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.client.kill(box.sandbox.id, AbortSignal.timeout(10_000));
        if (box.leaseId) await ledger?.close(box.leaseId).catch(() => {});
        return;
      } catch (error) {
        if (attempt === 2) noteFailure(new Error(`Sandbox ${box.sandbox.id} could not be removed (${(error as Error).message}); it ends by itself at ${new Date(box.endsAt).toISOString()}`));
        else await pause(500 * (attempt + 1));
      }
    }
  }

  /** Makes sure the sandbox outlives one more call and the idle time after it. */
  async extend(box: Box, signal?: AbortSignal): Promise<void> {
    if (box.endsAt - Date.now() >= (this.config.execTimeoutSec + LIFETIME_MARGIN_SEC / 2) * 1000 + this.config.idleSec * 500) return;
    if (box.leaseId) await ledger?.renew(box.leaseId, { ttlSec: this.lifetimeSec });
    const from = Date.now();
    await this.client.extend(box.sandbox.id, this.lifetimeSec, signal);
    box.endsAt = from + this.lifetimeSec * 1000;
  }

  async runNode(script: string, opts: ExecOpts = {}): Promise<ExecResult> {
    const timeoutMs = opts.timeoutMs ?? this.config.execTimeoutSec * 1000;
    const box = await this.open('node', { signal: opts.signal });
    const kind = opts.kind || 'node';
    const started = beginExec(box.sandbox.id, opts.runId ?? null, kind);
    let out: ExecResult = { stdout: '', stderr: '', exitCode: null, timedOut: false };
    try {
      await box.sandbox.write(`${AGENT_DIR}/script.js`, script, { signal: opts.signal });
      const r = await box.sandbox.run(`node - < '${AGENT_DIR}/script.js'`, { cwd: REMOTE_WORKSPACE, timeoutMs, signal: opts.signal, maxOutputBytes: MAX_OUTPUT });
      out = { stdout: r.stdout, stderr: r.stderr + (r.truncated ? '\n[output-limit]' : ''), exitCode: r.exitCode, timedOut: false };
    } catch (error) {
      if (opts.signal?.aborted) out = { ...out, aborted: true, stderr: '[aborted]' };
      else if (error instanceof E2bError && error.code === 'timeout') out = { ...out, timedOut: true, stderr: '[timeout]' };
      else { noteFailure(error); throw error; }
    } finally {
      await this.close(box);
      endExec(box.sandbox.id, opts.runId ?? null, kind, started, out);
    }
    return out;
  }

  /**
   * Installs in a separate sandbox that is online and holds no user files, and keeps the result as one archive on this
   * machine. The archive is only ever moved, never unpacked here. It is unpacked inside the sessions that asked for it.
   */
  async installPackages(packages: string[], opts: ExecOpts & { session?: SessionSandbox } = {}): Promise<ExecResult> {
    const checked = checkPackages(packages);
    if ('error' in checked) return { stdout: '', stderr: checked.error, exitCode: 1, timedOut: false };
    const pip = ['pip', 'install', '--target', `${AGENT_DIR}/packages`, '--no-input', '--no-cache-dir', '--disable-pip-version-check',
      ...(PIP_INDEX_URL ? ['--index-url', PIP_INDEX_URL] : []), ...(INSTALL_ONLY_BINARY ? ['--only-binary', ':all:'] : []), ...checked.packages];
    const session = opts.session instanceof RemoteSessionSandbox ? opts.session : null;
    const dir = path.join(PKG_DIR, 'remote');
    const archive = path.join(dir, `${sha256(JSON.stringify([this.config.apiUrl, this.config.template, pip, [...checked.packages].sort()])).slice(0, 32)}.tgz`);
    if (await fsp.stat(archive).then((s) => s.isFile(), () => false)) {
      session?.addPackages(archive, checked.packages);
      return { stdout: `Already downloaded: ${checked.packages.join(' ')}`, stderr: '', exitCode: 0, timedOut: false };
    }
    const timeoutMs = opts.timeoutMs ?? INSTALL_TIMEOUT_MS;
    const box = await this.open('install', { online: true, lifetimeSec: Math.ceil(timeoutMs / 1000) + 180, signal: opts.signal });
    const started = beginExec(box.sandbox.id, opts.runId ?? null, 'pip-install');
    let out: ExecResult = { stdout: '', stderr: '', exitCode: null, timedOut: false };
    try {
      const quoted = pip.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ');
      const r = await box.sandbox.run(`python3 -m ${quoted}`, { timeoutMs, signal: opts.signal, maxOutputBytes: MAX_OUTPUT });
      out = { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, timedOut: false };
      if (r.exitCode === 0) {
        const packed = await box.sandbox.run(`tar -czf ${AGENT_DIR}/packages.tgz -C ${AGENT_DIR}/packages .`, { timeoutMs: 120_000, signal: opts.signal });
        if (packed.exitCode !== 0) throw new E2bError(`Packing the installed packages failed: ${packed.stderr.trim().slice(-300)}`);
        await fsp.mkdir(dir, { recursive: true });
        const partial = `${archive}.${randomUUID()}.part`;
        try {
          await box.sandbox.download(`${AGENT_DIR}/packages.tgz`, partial, { maxBytes: MAX_PACKAGE_BYTES, signal: opts.signal, timeoutMs: 180_000 });
          await fsp.rename(partial, archive);
        } finally { await fsp.rm(partial, { force: true }); }
        session?.addPackages(archive, checked.packages);
      }
    } catch (error) {
      if (opts.signal?.aborted) out = { ...out, exitCode: null, aborted: true, stderr: '[aborted]' };
      else if (error instanceof E2bError && error.code === 'timeout') out = { ...out, exitCode: null, timedOut: true, stderr: '[timeout]' };
      else { noteFailure(error); throw error; }
    } finally {
      await this.close(box);
      endExec(box.sandbox.id, opts.runId ?? null, 'pip-install', started, out);
    }
    return out;
  }

  /** Removes what an earlier process of this instance left behind. */
  async sweep(): Promise<number> {
    if (!instanceId) return 0;
    const left = (await this.client.list({ app: 'tangu', instance: instanceId })).filter((info) => info.metadata.boot !== bootId);
    for (const info of left) {
      await this.client.kill(info.id);
      if (info.metadata.lease) await ledger?.close(info.metadata.lease).catch(() => {});
    }
    if (left.length) console.log(`[sandbox] removed ${left.length} remote sandbox(es) left by an earlier process`);
    return left.length;
  }
}

/** Removes every sandbox of this process (shutdown). */
export async function closeAllRemoteSandboxes(): Promise<void> { await Promise.all([...boxes].map((box) => box.backend.close(box))); }

/** Paths come from the sandbox, where the code that ran controls them. */
function acceptablePath(rel: unknown): rel is string {
  return typeof rel === 'string' && !!rel && rel.length <= 1_000 && !/[\\\u0000]/.test(rel) && !rel.startsWith('/')
    && rel.split('/').every((part) => part && part !== '.' && part !== '..');
}

class RemoteSessionSandbox implements SessionSandbox {
  private box: Box | null = null;
  private busy = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the sandbox holds, as far as both sides agree: path → content hash. */
  private synced = new Map<string, string>();
  /** In the sandbox but not here (too large, unreadable name): never treat as deleted on this side. */
  private remoteOnly = new Set<string>();
  private hashes = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  /** Outlive the sandbox: a new one gets them again. */
  private packages = new Map<string, string[]>();
  private unpacked = new Set<string>();

  constructor(private readonly backend: RemoteBackend, private readonly dir: string) {}

  get running(): boolean { return !!this.box; }
  get kernelAlive(): boolean { return !!this.box; }

  addPackages(archive: string, names: string[]): void { this.packages.set(archive, names); }

  private take(): Box | null {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const box = this.box;
    this.box = null;
    this.synced.clear(); this.remoteOnly.clear(); this.unpacked.clear();
    return box;
  }

  async dispose(): Promise<void> {
    const box = this.take();
    if (box) await this.backend.close(box);
  }

  private async localFiles(): Promise<{ files: Map<string, string>; present: Set<string> }> {
    const out = new Map<string, string>();
    const seen = new Set<string>();
    for (const file of await listConfined(this.dir)) {
      const rel = file.rel.split(path.sep).join('/');
      seen.add(rel);
      const known = this.hashes.get(rel);
      if (known && known.size === file.size && known.mtimeMs === file.mtimeMs) { out.set(rel, known.hash); continue; }
      const data = await readConfined(this.dir, file.rel, { maxBytes: MAX_FILE_BYTES });
      if (!data) continue;
      const hash = sha256(data);
      this.hashes.set(rel, { size: file.size, mtimeMs: file.mtimeMs, hash });
      out.set(rel, hash);
    }
    for (const rel of this.hashes.keys()) if (!seen.has(rel)) this.hashes.delete(rel);
    return { files: out, present: seen };
  }

  /** Sends what changed here since the last call. Returns the paths to delete over there and the files that stayed here. */
  private async push(box: Box, signal: AbortSignal | undefined): Promise<{ removed: string[]; notSent: string[] }> {
    const { files, present } = await this.localFiles();
    const changed = [...files].filter(([rel, hash]) => this.synced.get(rel) !== hash).map(([rel]) => rel);
    await each(changed, TRANSFERS, async (rel) => {
      signal?.throwIfAborted();
      const data = await readConfined(this.dir, rel, { maxBytes: MAX_FILE_BYTES });
      if (!data) return;
      await box.sandbox.write(`${REMOTE_WORKSPACE}/${rel}`, data, { signal });
      this.synced.set(rel, sha256(data));
      this.remoteOnly.delete(rel);
    });
    const removed = [...this.synced.keys()].filter((rel) => !present.has(rel) && !this.remoteOnly.has(rel));
    for (const rel of removed) this.synced.delete(rel);
    for (const archive of this.packages.keys()) {
      if (this.unpacked.has(archive)) continue;
      if (!(await fsp.stat(archive).then((s) => s.isFile(), () => false))) { this.packages.delete(archive); continue; } // cache was cleared: the import error tells the model to install again
      const target = `${AGENT_DIR}/${path.basename(archive)}`;
      await box.sandbox.write(target, { file: archive }, { signal, timeoutMs: 180_000 });
      const r = await box.sandbox.run(`tar -xzf ${target} -C ${REMOTE_PACKAGES} && rm -f ${target}`, { timeoutMs: 120_000, signal });
      if (r.exitCode !== 0) throw new E2bError(`Unpacking installed packages in the sandbox failed: ${r.stderr.trim().slice(-300)}`);
      this.unpacked.add(archive);
    }
    return { removed, notSent: [...present].filter((rel) => !files.has(rel)) };
  }

  /** Brings back what the code created, changed or deleted. Returns notes about anything that stayed behind. */
  private async pull(box: Box, listing: any, signal?: AbortSignal): Promise<string[]> {
    const notes: string[] = [];
    const rows: unknown[] = Array.isArray(listing?.files) ? listing.files : [];
    const remote = new Map<string, { size: number; hash: string }>();
    let refused = 0;
    for (const row of rows) {
      const [rel, size, hash] = Array.isArray(row) ? row : [];
      if (acceptablePath(rel) && Number.isSafeInteger(size) && size >= 0 && typeof hash === 'string') remote.set(rel, { size, hash });
      else refused++;
    }
    const wanted: string[] = [];
    const left: string[] = [];
    let total = 0;
    for (const [rel, file] of remote) {
      if (this.synced.get(rel) === file.hash) continue;
      if (file.size > MAX_FILE_BYTES || wanted.length >= MAX_FILES || total + file.size > MAX_PULL_BYTES) { left.push(rel); this.remoteOnly.add(rel); continue; }
      total += file.size;
      wanted.push(rel);
    }
    const conflicts: string[] = [];
    await each(wanted, TRANSFERS, async (rel) => {
      try {
        const data = await box.sandbox.read(`${REMOTE_WORKSPACE}/${rel}`, { maxBytes: MAX_FILE_BYTES, signal });
        const hash = sha256(data);
        const current = await readConfined(this.dir, rel);
        const before = this.synced.get(rel);
        let target = rel;
        // Another tool wrote the same file here while the code ran. Keep both.
        if (current && sha256(current) !== before && sha256(current) !== hash) {
          const { dir, name, ext } = path.posix.parse(rel);
          target = path.posix.join(dir, `${name}.sandbox-${Date.now().toString(36)}${ext}`);
          conflicts.push(`${rel} → ${target}`);
        }
        await writeConfined(this.dir, target, data);
        if (target === rel) this.synced.set(rel, hash); else this.synced.set(rel, remote.get(rel)!.hash);
        this.remoteOnly.delete(rel);
      } catch (error) {
        signal?.throwIfAborted();
        this.remoteOnly.add(rel);
        left.push(rel);
      }
    });
    // A list that is cut short or partly unreadable cannot prove a file is gone.
    if (listing?.complete === true && !refused) {
      for (const [rel, hash] of [...this.synced]) {
        if (remote.has(rel)) continue;
        const current = await readConfined(this.dir, rel);
        if (current && sha256(current) === hash) await unlinkConfined(this.dir, rel);
        this.synced.delete(rel);
      }
    }
    if (left.length) notes.push(`${left.length} file(s) could not be copied back from the sandbox and will be lost: ${left.slice(0, 10).join(', ')}${left.length > 10 ? ', …' : ''} (limits: ${MAX_FILE_BYTES >> 20} MB per file, ${MAX_FILES} files and ${MAX_PULL_BYTES >> 20} MB per call)`);
    if (refused) notes.push(`${refused} file(s) with unusable names were not copied back from the sandbox`);
    if (conflicts.length) notes.push(`Changed in the workspace while the code ran, so the version from the sandbox was saved next to it: ${conflicts.join(', ')}`);
    return notes;
  }

  /** Last chance for files the code already wrote: stop it, fetch them, remove the sandbox. */
  private async recover(): Promise<string[]> {
    const box = this.box;
    if (!box) return [];
    const signal = AbortSignal.timeout(RECOVER_MS);
    let notes: string[];
    try {
      const listing = await agent(box.sandbox, agentCommand('stop'), { timeoutMs: RECOVER_MS, signal, maxOutputBytes: 4_000_000 });
      notes = await this.pull(box, listing, signal);
    } catch { notes = ['Files changed by this call could not be copied back from the sandbox']; }
    await this.dispose();
    return notes;
  }

  private startIdleTimer(box: Box): void {
    box.release = async () => { if (!this.busy && this.box === box) await this.dispose(); };
    box.lastUsed = Date.now();
    this.idleTimer = setTimeout(() => { void box.release?.(); }, this.backend.config.idleSec * 1000);
    this.idleTimer.unref?.();
  }

  async run(code: string, opts: { signal?: AbortSignal; runId?: string; timeoutMs?: number }): Promise<ExecResult> {
    const { signal } = opts;
    const timeoutMs = opts.timeoutMs ?? this.backend.config.execTimeoutSec * 1000;
    this.busy = true;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.box) this.box.release = null;
    let startedAt = 0;
    let name = '';
    const finish = (r: ExecResult): ExecResult => { if (startedAt) endExec(name, opts.runId ?? null, 'python:session', startedAt, r); return r; };
    try {
      signal?.throwIfAborted();
      const request = `${AGENT_DIR}/request-${randomUUID()}.json`;
      const send = async (box: Box): Promise<string[]> => {
        const { removed, notSent } = await this.push(box, signal);
        await box.sandbox.write(request, JSON.stringify({ code: Buffer.from(code, 'utf8').toString('base64'), remove: removed }), { signal });
        return notSent;
      };
      let notSent: string[] | null = null;
      if (this.box) {
        // The service may have ended it meanwhile. Nothing has run yet, so starting over loses only variables.
        try { await this.backend.extend(this.box, signal); notSent = await send(this.box); }
        catch (error) {
          await this.dispose();
          if (signal?.aborted || error instanceof SandboxQuotaError) throw error;
        }
      }
      if (!notSent) { this.box = await this.backend.open('session', { signal }); notSent = await send(this.box); }
      const box = this.box!;
      name = box.sandbox.id;
      startedAt = beginExec(name, opts.runId ?? null, 'python:session');
      let reply: any;
      try {
        reply = await agent(box.sandbox, agentCommand('run', request), { timeoutMs, signal, maxOutputBytes: MAX_CAPTURE * 12 + 4_000_000 });
      } catch (error) {
        const timedOut = error instanceof E2bError && error.code === 'timeout';
        if (!timedOut && !signal?.aborted) throw error;
        const notes = await this.recover();
        return finish({ stdout: '', stderr: [timedOut ? '[timed out]' : '[aborted]', ...notes.map((note) => `[${note}]`)].join('\n'), exitCode: 1, timedOut, aborted: !timedOut });
      }
      const notes = await this.pull(box, reply, signal);
      const ok = reply.ok === true && !notes.length;
      if (notSent.length) notes.push(`Not available in the sandbox because they are larger than ${MAX_FILE_BYTES >> 20} MB: ${notSent.slice(0, 10).join(', ')}`);
      return finish({
        stdout: String(reply.stdout ?? '').slice(0, MAX_CAPTURE),
        stderr: [String(reply.stderr ?? '').slice(0, MAX_CAPTURE), ...notes.map((note) => `[${note}]`)].filter(Boolean).join('\n'),
        exitCode: ok ? 0 : 1, timedOut: false, aborted: false,
      });
    } catch (error) {
      const hadStarted = !!startedAt;
      finish({ stdout: '', stderr: '', exitCode: null, timedOut: false, aborted: !!signal?.aborted });
      const notes = this.box ? await this.recover() : [];
      if (signal?.aborted || error instanceof SandboxQuotaError) throw error;
      noteFailure(error);
      const lost = hadStarted ? ` ${notes.length ? `${notes.join('. ')}.` : 'Files the code had already written were copied back.'}` : '';
      throw new Error(`The remote sandbox failed: ${(error as Error).message}.${lost}`.replace(/\.\.(\s|$)/g, '.$1'));
    } finally {
      this.busy = false;
      if (this.box) this.startIdleTimer(this.box);
    }
  }
}
