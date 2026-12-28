/**
 * One account's running sandbox as the engine uses it: the helper's operations, and nothing about when they happen.
 *
 * The machine belongs to its user, who can change everything on it. Answers are size-limited, parsed strictly and checked
 * against what was asked for.
 */
import { randomUUID } from 'node:crypto';
import { E2bError, E2bSandbox } from '../sandbox/e2bClient.js';
import { HELPER_SOURCE } from './helper.js';
import type { Machine } from './host.js';
import { MAX_FILE_BYTES, MAX_MANIFEST_BYTES, parseManifest, type Manifest } from './manifest.js';

export const WORK_DIR = '/work';
export const STATE_DIR = '/opt/account-sandbox';

/** `gone` = the sandbox itself does not answer as one any more; the host decides whether it really ended. */
export class BoxError extends Error {
  constructor(message: string, readonly kind: 'gone' | 'busy' | 'failed') { super(message); this.name = 'BoxError'; }
}
export interface LeftOut { path: string; why: string }
export interface ScanReport { skipped: LeftOut[]; skippedCount: number; unsaved: LeftOut[]; unsavedCount: number }
export type Mark = 'ok' | 'missing' | 'replaced';

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** Works for a template whose commands run as root, and for one where the user has password-free sudo. */
const ROOT = `S=; [ "$(id -u)" = 0 ] || { sudo -n true 2>/dev/null && S='sudo -n'; }`;

function leftOut(raw: unknown): LeftOut[] {
  return (Array.isArray(raw) ? raw : []).slice(0, 200).filter((x) => typeof x?.path === 'string').map((x) => ({ path: x.path.slice(0, 500), why: String(x.why ?? '').slice(0, 40) }));
}
const count = (n: unknown): number => (Number.isSafeInteger(n) && (n as number) >= 0 ? n as number : 0);

export class AccountBox {
  readonly sandbox: E2bSandbox;
  /** Only in a real sandbox: stopping "every other process" of a developer's machine would be a disaster. */
  private readonly freeze: boolean;

  constructor(machine: Machine) {
    this.sandbox = new E2bSandbox({ apiUrl: 'https://unused.invalid', domain: machine.domain, apiKey: '', ...(machine.sandboxUrl ? { sandboxUrl: machine.sandboxUrl } : {}) },
      machine.sandboxId, machine.domain, machine.accessToken, machine.trafficToken);
    this.freeze = !machine.sandboxUrl;
  }

  private fail(error: unknown): never {
    if (error instanceof BoxError) throw error;
    const e = error as E2bError;
    // Nothing answers, or the service says there is no such sandbox. 'timeout' is a slow command in a live one.
    if (e instanceof E2bError && (e.status === 404 || e.status === 502 || e.status === 410 || e.code === 'unreachable' || e.code === 'disconnected' || e.code === 'network')) throw new BoxError(e.summary, 'gone');
    throw new BoxError(e instanceof E2bError ? e.summary : String((e as Error)?.message || e), 'failed');
  }

  async install(): Promise<void> {
    try {
      const dirs = await this.sandbox.run(`${ROOT}; $S mkdir -p ${quote(`${STATE_DIR}/io`)} && $S chown -R "$(id -u)" ${quote(STATE_DIR)}`, { timeoutMs: 30_000 });
      if (dirs.exitCode !== 0) throw new BoxError('The sandbox could not be prepared', 'failed');
      await this.sandbox.write(`${STATE_DIR}/helper.py`, HELPER_SOURCE, { timeoutMs: 30_000 });
    } catch (e) { this.fail(e); }
  }

  private async call(op: string, input: object, timeoutMs: number): Promise<any> {
    const id = randomUUID();
    const io = `${STATE_DIR}/io/${id}`;
    try {
      await this.sandbox.write(`${io}.json`, JSON.stringify(input), { timeoutMs: 60_000 });
      const r = await this.sandbox.run(`${ROOT}; $S python3 ${[`${STATE_DIR}/helper.py`, op, STATE_DIR, WORK_DIR, id].map(quote).join(' ')}`, { timeoutMs, maxOutputBytes: 4000 });
      const size = Number(r.stdout.trim());
      if (r.exitCode !== 0 || !Number.isSafeInteger(size) || size <= 0) throw new BoxError(`The sandbox helper did not finish (${op})`, 'failed');
      const data = await this.sandbox.read(`${io}.out`, { maxBytes: MAX_MANIFEST_BYTES * 2 + 1_000_000, timeoutMs: 60_000 });
      if (data.length !== size) throw new BoxError('An answer from the sandbox was cut off', 'failed');
      let out: any;
      try { out = JSON.parse(data.toString('utf8')); } catch { throw new BoxError('An answer from the sandbox cannot be read', 'failed'); }
      if (out?.ok !== true) throw new BoxError(out?.why === 'time' ? 'Copying the changed files took too long' : `The sandbox helper failed (${op}): ${String(out?.why ?? '').slice(0, 300)}`, out?.why === 'time' ? 'busy' : 'failed');
      return out;
    } catch (e) { return this.fail(e); }
    finally { void this.sandbox.run(`${ROOT}; $S rm -f ${quote(`${io}.out`)}`, { timeoutMs: 10_000 }).catch(() => {}); }
  }

  /** Whether the work folder is still the one that was filled. */
  async check(): Promise<Mark> { const { mark } = await this.call('check', {}, 30_000); return mark === 'ok' || mark === 'missing' ? mark : 'replaced'; }
  async mark(): Promise<void> { await this.call('mark', {}, 30_000); }

  /**
   * Lists the work folder and sets aside a copy of everything that changed since the last time. `seconds` bounds how long
   * the machine's other processes stand still.
   */
  async scan(opts: { seconds: number; fresh?: boolean }): Promise<{ mark: Mark; manifest: Manifest; report: ScanReport } | { mark: Exclude<Mark, 'ok'> }> {
    const out = await this.call('scan', { maxFile: MAX_FILE_BYTES, freeze: this.freeze, seconds: opts.seconds, fresh: !!opts.fresh }, opts.seconds * 1000 + 300_000);
    if (out.mark !== 'ok') return { mark: out.mark === 'missing' ? 'missing' : 'replaced' };
    const manifest = parseManifest(String(out.manifest), { entries: out.entries, digest: out.digest });
    return { mark: 'ok', manifest, report: { skipped: leftOut(out.skipped), skippedCount: count(out.skippedCount), unsaved: leftOut(out.unsaved), unsavedCount: count(out.unsavedCount) } };
  }

  private async transfer(op: 'fetch' | 'upload', items: Array<{ key: string }>): Promise<LeftOut[]> {
    const { failed } = await this.call(op, { items }, 20 * 60_000);
    if (!Array.isArray(failed)) throw new BoxError('An answer from the sandbox cannot be read', 'failed');
    return failed.map((f) => ({ path: String(f?.key), why: String(f?.why ?? '').slice(0, 100) }));
  }
  /** Both return what failed, by content key. */
  fetch(items: Array<{ key: string; url: string }>): Promise<LeftOut[]> { return this.transfer('fetch', items); }
  upload(items: Array<{ key: string; url: string; headers: Record<string, string> }>): Promise<LeftOut[]> { return this.transfer('upload', items); }

  /** Fills an empty work folder from the fetched contents. Throws unless the folder reads back as exactly this list. */
  async place(manifest: Manifest): Promise<void> {
    const out = await this.call('place', { manifest: manifest.text, digest: manifest.digest, maxFile: MAX_FILE_BYTES }, 15 * 60_000);
    if (out.digest !== manifest.digest || out.entries !== manifest.entries.length) throw new BoxError('The restored folder does not match the saved list', 'failed');
  }
  async clean(): Promise<void> { await this.call('clean', {}, 60_000); }

  /** Sends one file from this machine into the work folder. */
  async put(path: string, file: string): Promise<void> {
    try { await this.sandbox.write(`${WORK_DIR}/${path}`, { file }, { timeoutMs: 300_000 }); } catch (e) { this.fail(e); }
  }
}
