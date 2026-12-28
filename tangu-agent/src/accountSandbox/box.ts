/**
 * One account's running sandbox as the engine uses it: the helper's operations, and nothing about when they happen.
 *
 * The machine belongs to its user, who can change everything on it. Answers are size-limited, parsed strictly and checked
 * against what was asked for.
 */
import { randomUUID } from 'node:crypto';
import { E2bError, E2bSandbox } from '../sandbox/e2bClient.js';
import { HELPER_SOURCE } from './helper.js';
import { TOOLS_SOURCE } from './toolsProgram.js';
import type { Machine } from './host.js';
import { MAX_FILE_BYTES, MAX_MANIFEST_BYTES, parseManifest, type Manifest } from './manifest.js';

import { WORK_DIR } from './paths.js';
export { WORK_DIR };
export const STATE_DIR = '/opt/account-sandbox';

/** `gone` = the sandbox itself does not answer as one any more; the host decides whether it really ended. */
export class BoxError extends Error {
  constructor(message: string, readonly kind: 'gone' | 'busy' | 'failed') { super(message); this.name = 'BoxError'; }
}
/** What a tool asked for was refused in the sandbox. `code` is an errno name, or one of tools.py. */
export class BoxRefusal extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'BoxRefusal'; }
}
/** Sent, but no answer came back, not even when asked again: it may have happened. */
export class BoxUnknown extends Error {
  constructor() { super('The sandbox did not answer, so it is not known whether this was done. Look at the current state before doing it again.'); this.name = 'BoxUnknown'; }
}
export interface LeftOut { path: string; why: string }
export interface ScanReport { skipped: LeftOut[]; skippedCount: number; unsaved: LeftOut[]; unsavedCount: number }
export type Mark = 'ok' | 'missing' | 'replaced';

/** The longest a normal save keeps everything here stopped. A closing one takes longer, but then no tool is at work. */
const STANDSTILL_MS = 75_000;
const READ_ONLY = new Set(['wait', 'output', 'list', 'stat', 'readdir', 'read', 'sha', 'search', 'glob', 'tree', 'document']);
const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** Works for a template whose commands run as root, and for one where the user has password-free sudo. */
const ROOT = `S=; [ "$(id -u)" = 0 ] || { sudo -n true 2>/dev/null && S='sudo -n'; }`;

/** The names may be cut at MAX_NAMES, the count never is. Numbers that do not fit together mean the answer cannot be used. */
const MAX_NAMES = 40_000;
function leftOut(raw: unknown, total: unknown): LeftOut[] {
  if (!Array.isArray(raw) || !Number.isSafeInteger(total) || (total as number) < raw.length || raw.length !== Math.min(total as number, MAX_NAMES) || !raw.every((x) => typeof x?.path === 'string' && typeof x.why === 'string')) {
    throw new BoxError('The sandbox did not say properly which files were left out', 'failed');
  }
  return raw.map((x) => ({ path: x.path, why: x.why.slice(0, 40) }));
}

export class AccountBox {
  readonly sandbox: E2bSandbox;
  /** Only in a real sandbox. With a local test service it would stop the processes of the machine the test runs on. */
  private readonly freeze: boolean;

  constructor(machine: Machine) {
    this.sandbox = new E2bSandbox({ apiUrl: 'https://unused.invalid', domain: machine.domain, apiKey: '', ...(machine.sandboxUrl ? { sandboxUrl: machine.sandboxUrl } : {}) },
      machine.sandboxId, machine.domain, machine.accessToken, machine.trafficToken);
    this.freeze = !machine.sandboxUrl;
  }

  private fail(error: unknown): never {
    if (error instanceof BoxError || error instanceof BoxUnknown) throw error;
    const e = error as E2bError;
    // Nothing answers, or the service says there is no such sandbox. 'timeout' is a slow command in a live one.
    if (e instanceof E2bError && (e.status === 404 || e.status === 502 || e.status === 410 || e.code === 'unreachable' || e.code === 'disconnected' || e.code === 'network')) throw new BoxError(e.summary, 'gone');
    throw new BoxError(e instanceof E2bError ? e.summary : String((e as Error)?.message || e), 'failed');
  }

  async install(): Promise<void> {
    try {
      // The engine before this one may have left calls behind that would still write. The brackets keep the pattern from finding this very command.
      const dirs = await this.sandbox.run(`${ROOT}; $S pkill -f ${quote(`${STATE_DIR}/[h]elper.py`)} 2>/dev/null && sleep 0.3; $S mkdir -p ${quote(`${STATE_DIR}/io`)} ${quote(`${STATE_DIR}/tools/calls`)} && $S chown -R "$(id -u)" ${quote(STATE_DIR)}`, { timeoutMs: 30_000 });
      if (dirs.exitCode !== 0) throw new BoxError('The sandbox could not be prepared', 'failed');
      await this.sandbox.write(`${STATE_DIR}/helper.py`, HELPER_SOURCE, { timeoutMs: 30_000 });
      await this.sandbox.write(`${STATE_DIR}/tools.py`, TOOLS_SOURCE, { timeoutMs: 30_000 });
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

  /**
   * Lists the work folder and sets aside a copy of everything that changed since the last time. `seconds` bounds how long
   * the machine's other processes stand still. With `hold` they stay stopped for so many seconds more, or until `release`.
   * `stopped` = every one of them could be stopped. `background` = something started here through `start` is still running.
   */
  async scan(opts: { seconds: number; fresh?: boolean; hold?: number }): Promise<{ mark: Mark; manifest: Manifest; report: ScanReport; stopped: boolean; background: boolean } | { mark: Exclude<Mark, 'ok'> }> {
    const out = await this.call('scan', { maxFile: MAX_FILE_BYTES, freeze: this.freeze, seconds: opts.seconds, fresh: !!opts.fresh, hold: opts.hold ?? 0 }, opts.seconds * 1000 + 300_000);
    if (out.mark !== 'ok') return { mark: out.mark === 'missing' ? 'missing' : 'replaced' };
    const manifest = parseManifest(String(out.manifest), { entries: out.entries, digest: out.digest });
    return { mark: 'ok', manifest, stopped: out.stopped === true, background: out.background !== false, report: { skipped: leftOut(out.skipped, out.skippedCount), skippedCount: out.skippedCount, unsaved: leftOut(out.unsaved, out.unsavedCount), unsavedCount: out.unsavedCount } };
  }
  async release(): Promise<void> { if (this.freeze) await this.call('release', {}, 30_000); }

  private async transfer(op: 'fetch' | 'upload', items: Array<{ key: string }>): Promise<LeftOut[]> {
    const { failed } = await this.call(op, { items }, 20 * 60_000);
    if (!Array.isArray(failed)) throw new BoxError('An answer from the sandbox cannot be read', 'failed');
    return failed.map((f) => ({ path: String(f?.key), why: String(f?.why ?? '').slice(0, 100) }));
  }
  /** Both return what failed, by content key. */
  fetch(items: Array<{ key: string; url: string }>): Promise<LeftOut[]> { return this.transfer('fetch', items); }
  upload(items: Array<{ key: string; url: string; headers: Record<string, string> }>): Promise<LeftOut[]> { return this.transfer('upload', items); }

  /** Fills an empty work folder from the fetched contents and marks it as the one that may be saved. Throws unless the folder reads back as exactly this list. */
  async place(manifest: Manifest): Promise<void> {
    const out = await this.call('place', { manifest: manifest.text, digest: manifest.digest, maxFile: MAX_FILE_BYTES }, 15 * 60_000);
    if (out.digest !== manifest.digest || out.entries !== manifest.entries.length) throw new BoxError('The restored folder does not match the saved list', 'failed');
  }
  async clean(): Promise<void> { await this.call('clean', {}, 60_000); }

  /**
   * One operation of tools.py. Asked again with the same id when the answer does not come: it does its work only once.
   * `answerMs` = how long it may take by itself. On top of that it may stand still while files are saved.
   */
  async tool<T = any>(op: string, input: object, opts: { answerMs?: number; signal?: AbortSignal; maxBytes?: number } = {}): Promise<T> {
    const id = randomUUID(), text = JSON.stringify(input), direct = text.length <= 48_000;
    const command = `python3 ${[`${STATE_DIR}/tools.py`, op, STATE_DIR, id, direct ? Buffer.from(text).toString('base64') : '-'].map(quote).join(' ')}`;
    let sent = direct;
    for (let tries = 1; ; tries++) {
      try {
        if (!sent) { await this.sandbox.write(`${STATE_DIR}/tools/calls/${id}.in`, text, { timeoutMs: 120_000, signal: opts.signal }); sent = true; }
        const r = await this.sandbox.run(command, { timeoutMs: (opts.answerMs ?? 30_000) + STANDSTILL_MS, maxOutputBytes: opts.maxBytes ?? 2_000_000, signal: opts.signal });
        const cut = r.stdout.indexOf('\n'), line = r.stdout.slice(cut + 1).trimEnd();
        let out: any;
        try { out = JSON.parse(line); } catch { /* below */ }
        if (r.truncated || Number(r.stdout.slice(0, cut)) !== line.length || !out || typeof out !== 'object') throw new BoxError(`An answer from the sandbox cannot be read (${op})`, 'failed');
        if (out.ok === true) return out;
        if (out.code !== 'PENDING') throw new BoxRefusal(String(out.why ?? '').slice(0, 500), String(out.code ?? 'FAILED'));
        throw new BoxUnknown();
      } catch (e) {
        opts.signal?.throwIfAborted();
        if (e instanceof BoxRefusal) throw e;
        if (tries < 3) { await new Promise((r) => { setTimeout(r, 500 * tries); }); continue; }
        if (READ_ONLY.has(op) || e instanceof BoxUnknown) return this.fail(e);
        try { this.fail(e); } catch (known) { throw known instanceof BoxError && known.kind === 'gone' ? known : new BoxUnknown(); }
      }
    }
  }
  /** Fetches a file into this machine. */
  async download(path: string, target: string, maxBytes: number, signal?: AbortSignal): Promise<void> {
    try { await this.sandbox.download(path, target, { maxBytes, signal, timeoutMs: 300_000 }); } catch (e) { signal?.throwIfAborted(); this.fail(e); }
  }

  /** Sends one file from this machine into the work folder. */
  async put(path: string, file: string): Promise<void> {
    try { await this.sandbox.write(`${WORK_DIR}/${path}`, { file }, { timeoutMs: 300_000 }); } catch (e) { this.fail(e); }
  }
}
