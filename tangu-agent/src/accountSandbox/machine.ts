/**
 * One account's sandbox: when it is opened, saved and closed.
 *
 *   closed → opening → open → closing → closed
 *
 * - While it is open, the work folder exists only in the sandbox. While it is closed, the last saved revision is the
 *   only copy and nobody can write. Nothing here falls back to a folder on this machine.
 * - Opening, saving and closing take turns (`exclusive`). Tools do not wait for a save; they wait for an open or a close.
 * - A new sandbox counts as open once every saved file is back and checked. One that was already running is saved first.
 *   If that save fails while the sandbox still answers, it opens all the same: the work is in there and nowhere else. The
 *   view then shows the failure, and saving is tried again every minute.
 * - "Saved" is only ever said after the host answered with a revision number. A file that is still there but could not be
 *   read keeps its earlier contents in the new revision, is reported by name, and counts as not saved.
 * - A sandbox is removed only after a save that left nothing out that could still be saved, with its other processes
 *   stopped from the copying on, so nothing can be written in between. If that cannot be made sure, it stays.
 * - When the host cannot be asked, the answer is "unknown": tools fail, nothing is assumed to be gone or empty.
 * - Leaving the engine never removes a sandbox. The next engine finds it and saves it first.
 */
import { randomUUID } from 'node:crypto';
import { AccountBox, BoxError, type LeftOut, type Mark, type ScanReport } from './box.js';
import { HostError, URL_BATCH, type AccountSandboxHost, type Budget, type Machine, type Opened } from './host.js';
import { contentKey, EMPTY_DIGEST, keepEarlier, MAX_FILE_BYTES, parseManifest, type Manifest } from './manifest.js';
import type { LocalFiles } from './localFiles.js';
import type { SandboxMemory, StateStore } from './stateStore.js';

export const TIMES = {
  /** Before the sandbox's end is pushed back, and how often. */
  extendMs: 10 * 60_000,
  saveMs: 5 * 60_000,
  retryMs: 60_000,
  /** How long unsaved files keep a sandbox alive that would otherwise be let go. */
  keepUnsavedMs: 60 * 60_000,
  idleMs: 10 * 60_000,
  idleUnusedMs: 3 * 60_000,
  /** A sandbox this old is replaced before the next task: the service ends it after some hours, whatever it is doing. */
  replaceMs: 5 * 60 * 60_000,
  /** How long a task may go on after the time is used up. */
  limitMs: 10 * 60_000,
  waitMs: 2 * 60_000,
  pollMs: 2000,
  /** How long the sandbox's other processes may stand still while files are copied. */
  pauseSec: 10,
  finalPauseSec: 60,
  /** How long they may stay stopped after the last save before the sandbox is removed. */
  holdSec: 10 * 60,
};
export type Times = typeof TIMES;

export type SandboxProblem = 'unknown' | 'limit' | 'busy' | 'not-available' | 'sign-in' | 'open-failed' | 'lost' | 'closing';
export class AccountSandboxError extends Error {
  constructor(readonly problem: SandboxProblem, message: string, readonly budget?: Budget) { super(message); this.name = 'AccountSandboxError'; }
}
export interface SandboxView {
  phase: 'closed' | 'opening' | 'open' | 'closing';
  revision: number | null;
  savedAt: string | null;
  /** Work since the last save. */
  unsavedSince: string | null;
  /** Files the last save had to leave out. */
  leftOut: LeftOut[];
  leftOutCount: number;
  /** The last save did not work. */
  failure: { since: string; message: string } | null;
  /** The sandbox ended with work in it that was never saved. */
  lost: { since: string; savedAt: string | null } | null;
  /** The last save had many fewer files than the one before. */
  removed: number;
  budget: Budget | null;
}
export interface MachineDeps {
  user: string;
  host: AccountSandboxHost;
  local: LocalFiles;
  store: StateStore;
  connect?: (machine: Machine) => AccountBox;
  /** Read each time, so changed settings apply without a restart. */
  times?: () => Partial<Times>;
  now?: () => number;
  log?: (message: string) => void;
  /** The time is used up and the extra minutes are over: stop this account's tasks. */
  onLimit?: () => void;
}
interface Live { box: AccountBox; seq: number; openedAt: number; expiresAt: number; extendedAt: number; digest: string | null; ran: boolean;
  /** The latest revision, once it had to be looked at. */
  last: Manifest | null;
  /** Closing was asked for but not answered, at this count of changes. If it is gone afterwards, nothing was lost. */
  closeAsked: number | null }

const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms).unref?.(); });
const message = (e: unknown): string => String((e as Error)?.message || e).slice(0, 300);
/** Left out for good, not because of a passing problem: they must not keep a sandbox alive. */
const PERMANENT = new Set(['too large', 'special', 'name', 'link']);
const SHOWN = 200;

interface SaveOptions {
  /** Keep the other processes stopped for so many seconds after the copying. */
  hold?: number;
  /** Runs before anything is registered; throwing stops the save. */
  check?: (manifest: Manifest, report: ScanReport) => Promise<void>;
}
/** The host says that this engine has no sandbox any more. */
const ENDED = ['SANDBOX_STALE', 'SANDBOX_GONE', 'SANDBOX_NOT_AVAILABLE'];
/** Only these answers to a commit say that this save did not become a revision. A refusal for another reason does not: an earlier try may have worked. */
const NOT_COMMITTED = ['SAVE_NOT_FOUND', 'CONTENT_MISSING', 'REVISION_CONFLICT', 'NOT_RESTORED', 'SANDBOX_STORAGE_UNAVAILABLE'];

export class AccountMachine {
  phase: SandboxView['phase'] = 'closed';
  private live: Live | null = null;
  private revision: number | null = null;
  private memory: SandboxMemory;
  private report: ScanReport | null = null;
  private removed = 0;
  private failure: { since: number; at: number; message: string } | null = null;
  private budget: Budget | null = null;
  private limitedAt: number | null = null;
  /** A save whose commit was never answered: whether it counts has to be asked before anything else is saved. */
  private unconfirmed: { id: string; digest: string } | null = null;
  private users = 0;
  private writers = 0;
  private tasks = 0;
  private lastUse: number;
  private lastSave = 0;
  /** Goes up with every use that can change files. */
  private changes = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private opening: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: MachineDeps) {
    this.now = deps.now ?? Date.now;
    this.lastUse = this.now();
    this.memory = deps.store.load();
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }
  private get t(): Times { return { ...TIMES, ...this.deps.times?.() }; }
  private log(text: string): void { this.deps.log?.(`[account-sandbox] ${this.deps.user}: ${text}`); }
  private remember(patch: Partial<SandboxMemory>): void {
    this.memory = { ...this.memory, ...patch };
    try { this.deps.store.save(this.memory); } catch (e) { this.log(`the sandbox record could not be written: ${message(e)}`); }
  }

  view(): SandboxView {
    return { phase: this.phase, revision: this.revision, savedAt: iso(this.memory.savedAt), unsavedSince: iso(this.memory.changedAt), leftOut: (this.report?.unsaved ?? []).slice(0, SHOWN), leftOutCount: this.report?.unsavedCount ?? 0,
      failure: this.failure ? { since: iso(this.failure.since)!, message: this.failure.message } : null,
      lost: this.memory.lost ? { since: iso(this.memory.lost.since)!, savedAt: iso(this.memory.lost.savedAt) } : null, removed: this.removed, budget: this.budget };
  }
  /** True only when everything is in the saved revision. */
  get saved(): boolean { return this.memory.changedAt === null && !this.failure && !this.unconfirmed && !this.memory.lost && !this.report?.unsavedCount; }
  get idle(): boolean { return this.phase === 'closed' && !this.opening; }
  /** Files the last save left out that a later one may still get. */
  private get waiting(): number { const r = this.report; return r ? r.unsaved.filter((f) => !PERMANENT.has(f.why)).length + r.unsavedCount - r.unsaved.length : 0; }

  // ── using it ──

  /** Opens it if needed, then runs `work` with it. `changes` = it may change files. */
  async use<T>(work: (box: AccountBox) => Promise<T>, opts: { changes: boolean }): Promise<T> {
    do await this.ensureOpen(); while (this.phase !== 'open'); // it may have started closing just now
    const live = this.live!;
    this.users++; this.lastUse = this.now(); live.ran = true;
    if (opts.changes) { this.writers++; this.touch(); }
    try { return await work(live.box); }
    catch (e) { if (e instanceof BoxError && e.kind === 'gone') await this.askWhetherItEnded(); throw e; }
    finally {
      this.users--; this.lastUse = this.now();
      // Again at the end: a save may have run in between, and a command writes until it finishes.
      if (opts.changes) { this.writers--; this.touch(); }
    }
  }
  private touch(): void { this.changes++; if (this.memory.changedAt === null) this.remember({ changedAt: this.now() }); }

  /** A task is about to start. Refuses when there is no time left, and replaces a sandbox that is close to its end. */
  async beginTask(): Promise<() => Promise<void>> {
    if (this.live && !this.tasks && this.now() - this.live.openedAt > this.t.replaceMs) await this.close('replace');
    await this.ensureOpen();
    if (this.budget?.reached) throw new AccountSandboxError('limit', 'The sandbox time is used up', this.budget);
    this.tasks++;
    let ended = false;
    return async () => {
      if (ended) return;
      ended = true; this.tasks--; this.lastUse = this.now();
      if (this.phase === 'open' && this.memory.changedAt !== null) await this.save('task').catch(() => {}); // the view says what went wrong
    };
  }

  ensureOpen(): Promise<void> {
    if (this.phase === 'open') return Promise.resolve();
    // Behind whatever is running now: a close that is under way finishes first.
    return this.opening ??= this.exclusive(async () => { if (this.phase !== 'open') await this.open(); }).finally(() => { this.opening = null; });
  }

  // ── opening ──

  private async open(): Promise<void> {
    this.phase = 'opening';
    try {
      for (let attempt = 0; ; attempt++) {
        const opened = await this.request();
        const box = (this.deps.connect ?? ((m) => new AccountBox(m)))(opened.machine);
        const now = this.now();
        this.live = { box, seq: opened.seq, openedAt: Date.parse(opened.openedAt), expiresAt: Date.parse(opened.expiresAt), extendedAt: opened.reattached ? 0 : now, digest: null, ran: false, last: null, closeAsked: null };
        this.revision = opened.latestRevision; this.budget = opened.budget; this.limitedAt = null; this.unconfirmed = null; this.failure = null; this.report = null; this.removed = 0;
        // Work was in a sandbox that is not this one: whatever was not saved there is gone.
        if (!opened.reattached && this.memory.changedAt !== null) this.noteLost();
        if (opened.savedAt && this.memory.savedAt === null) this.remember({ savedAt: Date.parse(opened.savedAt) });
        try {
          await box.install();
          // Before revision 1 the files of this machine were still being copied in: that starts over in an empty sandbox.
          if (opened.reattached && opened.restoredRevision !== null && opened.latestRevision > 0) await this.resume(opened);
          else if (opened.reattached) throw new BoxError('The previous engine left before the files were back', 'failed');
          else await this.restore(opened);
          if (!this.live) throw new AccountSandboxError('lost', 'The sandbox ended while it was being opened');
          this.phase = 'open'; this.lastUse = this.now();
          return;
        } catch (error) {
          this.log(`opening failed: ${message(error)}`);
          const seq = this.live?.seq;
          this.live = null;
          // A sandbox that was in use may hold work nobody saved: leave it running, the next attempt finds it again.
          if (opened.reattached && opened.restoredRevision !== null && opened.latestRevision > 0) throw error instanceof AccountSandboxError ? error : new AccountSandboxError('unknown', 'The sandbox is running but could not be reached');
          // Otherwise nothing is only in there: it was never declared filled, or the first copy can be repeated.
          if (seq !== undefined) await this.deps.host.close(this.deps.user, seq, opened.latestRevision).catch(() => {});
          if (attempt >= 1) throw new AccountSandboxError('open-failed', 'The sandbox could not be opened. The saved files are untouched.');
        }
      }
    } catch (error) { this.live = null; this.phase = 'closed'; throw this.explain(error); }
  }

  private async request(): Promise<Opened> {
    const until = this.now() + this.t.waitMs;
    for (;;) {
      try { return await this.deps.host.open(this.deps.user); }
      catch (e) {
        if (!(e instanceof HostError) || !['SANDBOX_STARTING', 'SANDBOX_BUSY'].includes(e.code) || this.now() >= until) throw e;
        await sleep(this.t.pollMs);
      }
    }
  }

  private explain(e: unknown): Error {
    if (e instanceof AccountSandboxError) return e;
    if (!(e instanceof HostError)) return new AccountSandboxError('open-failed', message(e));
    const reason = e.extra.reason;
    if (e.code === 'SANDBOX_LIMIT') { this.budget = { reached: reason === 'monthly' ? 'monthly' : 'daily', dayLeftSec: 0, monthLeftSec: 0, dailyMinutes: Number(e.extra.dailyMinutes) || 0 }; return new AccountSandboxError('limit', 'The sandbox time is used up', this.budget); }
    if (e.code === 'SANDBOX_BUSY' || e.code === 'SANDBOX_STARTING') return new AccountSandboxError('busy', 'All sandboxes are in use, try again in a moment');
    if (e.code === 'SANDBOX_NOT_AVAILABLE') return new AccountSandboxError('not-available', 'This account has no sandbox');
    if (e.code === 'VISITOR_AUTH_INVALID') return new AccountSandboxError('sign-in', 'The sandbox opens once the account has signed in again');
    if (e.code === 'SANDBOX_START_FAILED') return new AccountSandboxError('open-failed', 'The sandbox could not be started. The saved files are untouched.');
    return new AccountSandboxError('unknown', 'The state of the sandbox could not be checked');
  }

  /** It was running and filled: save it before anyone goes on. */
  private async resume(opened: Opened): Promise<void> {
    this.touch(); // whatever happened since the last save is not known
    try { await this.saveNow('resume', this.t.finalPauseSec); }
    catch (e) { if (!this.live) throw e; this.log(`saving after reconnecting failed: ${message(e)}`); } // kept in `failure`; the files are still in the sandbox
    if (this.memory.enrollment !== opened.enrollment) await this.importLocal(opened.enrollment, 'changed');
  }

  private async restore(opened: Opened): Promise<void> {
    const { host, user } = this.deps, live = this.live!;
    const revision = opened.latestRevision;
    let manifest: Manifest = { text: '', digest: EMPTY_DIGEST, entries: [], files: 0, bytes: 0 };
    if (revision > 0) {
      manifest = await this.fetchManifest(revision);
      const keys = [...new Set(manifest.entries.flatMap((e) => (e.kind === 'f' ? [contentKey(e)] : [])))];
      for (let at = 0; at < keys.length; at += URL_BATCH) {
        let batch = keys.slice(at, at + URL_BATCH);
        for (let round = 0; batch.length; round++) {
          if (round === 2) throw new Error(`${batch.length} saved files could not be fetched`);
          const urls = await host.downloads(user, batch);
          if (urls.length !== batch.length) throw new Error('The host did not name every saved file');
          batch = (await live.box.fetch(urls)).map((f) => f.path);
        }
      }
    }
    await live.box.place(manifest);
    await host.restored(user, live.seq, revision);
    live.digest = manifest.digest; live.last = manifest;
    if (revision === 0) await this.importLocal(opened.enrollment, 'first');
    else if (this.memory.enrollment !== opened.enrollment) await this.importLocal(opened.enrollment, 'changed');
  }

  private async fetchManifest(revision: number): Promise<Manifest> {
    const m = await this.deps.host.manifest(this.deps.user, revision);
    if (m.revision !== revision) throw new Error('The host sent another revision than the one asked for');
    return parseManifest(m.manifest, m);
  }

  /**
   * The account's folder on this machine, copied in once. first = everything, as revision 1. changed = the account was
   * without a sandbox for a while: what changed here since then goes into a folder of its own, so nothing is merged.
   * Every file is compared with the one here before the revision is registered. Until then the next opening starts over;
   * the files here are never changed, so nothing can get lost and this does not count as unsaved work.
   */
  private async importLocal(enrollment: number, kind: 'first' | 'changed'): Promise<void> {
    const live = this.live!, all = await this.deps.local.list();
    const before = this.memory.imported;
    const files = kind === 'first' ? all : all.filter((f) => !before || before[f.path] !== f.stamp);
    const done = (): void => this.remember({ enrollment, imported: Object.fromEntries(all.map((f) => [f.path, f.stamp])) });
    if (kind === 'first') live.digest = null; // revision 1 exists even for an empty folder: from then on this never runs again
    if (files.length || kind === 'first') {
      const prefix = kind === 'first' ? '' : `${await this.freeName(live, this.deps.local.lateFolder(this.now()))}/`;
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => { while (next < files.length) { const f = files[next++]; await live.box.put(prefix + f.path, f.file); } }));
      await this.saveNow('import', this.t.finalPauseSec, { check: async (manifest, report) => {
        const there = new Map(manifest.entries.map((e) => [e.path, e]));
        const skipped = report.skipped.map((s) => `${s.path}/`);
        for (const f of files) {
          const path = prefix + f.path, e = there.get(path);
          if (f.size > MAX_FILE_BYTES || (!e && skipped.some((s) => path.startsWith(s)))) continue; // never saved, and reported as such
          if (e?.kind !== 'f' || e.sha256 !== await f.sha256()) throw new Error('A file from this account did not arrive in the sandbox');
        }
        // Noted before the commit. If the engine ends in between, revision 1 does not exist and everything is copied again.
        if (kind === 'first') done();
      } });
    }
    done();
  }

  /** Nothing is ever copied into a folder that exists already. */
  private async freeName(live: Live, wanted: string): Promise<string> {
    const taken = new Set((live.last ??= await this.fetchManifest(this.revision!)).entries.map((e) => e.path.split('/')[0]));
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted} (${n})`;
    return name;
  }

  // ── saving ──

  save(reason: string): Promise<void> {
    return this.exclusive(async () => { if (this.phase === 'open') await this.saveNow(reason, reason === 'interval' ? this.t.pauseSec : this.t.finalPauseSec); });
  }

  private async saveNow(reason: string, seconds: number, opts: SaveOptions = {}): Promise<void> {
    this.lastSave = this.now();
    try {
      await this.saveOnce(reason, seconds, opts);
      const now = this.now();
      this.failure = this.waiting ? { since: this.failure?.since ?? now, at: now, message: `${this.waiting} files could not be read` } : null;
    }
    catch (error) {
      if (error instanceof HostError && ENDED.includes(error.code)) { this.ended(error.code); throw new AccountSandboxError('lost', 'The sandbox is no longer running'); }
      if (error instanceof BoxError && error.kind === 'gone') await this.askWhetherItEnded();
      if (this.live) { const now = this.now(); this.failure = { since: this.failure?.since ?? now, at: now, message: message(error) }; this.log(`saving failed (${reason}): ${message(error)}`); }
      throw error;
    }
  }

  private async saveOnce(reason: string, seconds: number, opts: SaveOptions): Promise<void> {
    const { host, user } = this.deps, live = this.live!;
    const seen = this.changes, started = this.now();
    if (this.unconfirmed) {
      const { id, digest } = this.unconfirmed;
      try {
        const done = await this.commit(live.seq, id);
        this.still(live);
        this.revision = done.revision; live.digest = digest; live.last = null;
        this.remember({ savedAt: Date.parse(done.savedAt) });
      } catch (e) { if (!(e instanceof HostError) || !NOT_COMMITTED.includes(e.code)) throw e; }
      this.unconfirmed = null;
    }
    for (let round = 0; ; round++) {
      const scan = await live.box.scan({ seconds, fresh: round > 0, hold: opts.hold });
      if (!('manifest' in scan)) throw new BoxError(this.marked(scan.mark), 'failed');
      const { report } = scan;
      this.still(live);
      const manifest = await this.withEarlier(live, scan.manifest, report);
      await opts.check?.(manifest, report);
      if (manifest.digest !== live.digest) {
        const id = randomUUID();
        const begun = await host.beginSave(user, live.seq, { saveId: id, base: this.revision!, manifest: manifest.text, entries: manifest.entries.length, digest: manifest.digest, reason,
          report: { ...report, skipped: report.skipped.slice(0, SHOWN), unsaved: report.unsaved.slice(0, SHOWN) } });
        let missing = begun.missing;
        for (let tries = 0; missing.length && tries < 2; tries++) {
          const failed: string[] = [];
          for (let at = 0; at < missing.length; at += URL_BATCH) failed.push(...(await live.box.upload(await host.uploads(user, live.seq, id, missing.slice(at, at + URL_BATCH)))).map((f) => f.path));
          missing = failed;
        }
        let done;
        try {
          if (missing.length) throw new HostError('CONTENT_MISSING', `${missing.length} files could not be sent`, 409);
          done = await this.commit(live.seq, id);
        } catch (e) {
          // The helper remembered a file as sent that the storage does not have: read everything again, once.
          if (e instanceof HostError && e.code === 'CONTENT_MISSING' && round === 0) continue;
          if (e instanceof HostError && !NOT_COMMITTED.includes(e.code)) this.unconfirmed = { id, digest: manifest.digest };
          throw e;
        }
        this.still(live);
        this.revision = done.revision; live.digest = manifest.digest; live.last = manifest; this.removed = done.removed;
        this.remember({ savedAt: Date.parse(done.savedAt) });
        await live.box.clean().catch(() => {});
        this.still(live);
      } else this.remember({ savedAt: started });
      this.report = report;
      if (opts.hold && !scan.stopped) throw new BoxError('Some processes in the sandbox could not be stopped', 'failed');
      // A command that is still running may write after the copying: only a save without one makes everything saved.
      const changedAt = this.waiting ? this.memory.changedAt ?? started : this.changes === seen && !this.writers ? null : started;
      this.remember({ changedAt, lost: reason === 'task' ? null : this.memory.lost });
      return;
    }
  }
  /** Adds what the last revision has of files and folders that are still there but not in this list. */
  private async withEarlier(live: Live, manifest: Manifest, report: ScanReport): Promise<Manifest> {
    if (!this.revision || (!report.unsaved.length && !report.skipped.length)) return manifest;
    const last = live.last ??= await this.fetchManifest(this.revision);
    // Throws when both together are over the limits. Saving without the earlier contents would delete them.
    return keepEarlier(manifest, last, report.unsaved.map((f) => f.path), report.skipped.map((f) => f.path));
  }
  /** An extension runs next to a save and may learn that the sandbox is over. What was noted then must not be written over. */
  private still(live: Live): void { if (this.live !== live) throw new AccountSandboxError('lost', 'The sandbox is no longer running'); }
  private marked(mark: Exclude<Mark, 'ok'>): string { return mark === 'missing' ? 'The sandbox lost the record of which folder is saved' : 'The work folder was replaced by another one, so it cannot be saved'; }

  /** The answer can get lost after the revision was registered. The id makes asking again safe. */
  private async commit(seq: number, saveId: string): Promise<{ revision: number; savedAt: string; removed: number }> {
    for (let tries = 0; ;) {
      try {
        const r = await this.deps.host.commit(this.deps.user, seq, saveId);
        if (!('remaining' in r)) return r;
      } catch (e) {
        if (!(e instanceof HostError) || e.code !== 'UNREACHABLE' || ++tries >= 4) throw e;
        await sleep(this.t.pollMs * tries);
      }
    }
  }

  // ── closing ──

  /** Saves and removes the sandbox. false = it stays, because something is not saved. */
  close(reason: string): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.phase !== 'open') return true;
      if (this.users || (reason === 'idle' && this.tasks)) return false;
      this.phase = 'closing';
      const live = this.live!, started = this.now(), { finalPauseSec, holdSec } = this.t;
      const stay = async (why?: string): Promise<boolean> => {
        if (!this.live) return true;
        if (why) { const now = this.now(); this.failure = { since: this.failure?.since ?? now, at: now, message: why }; this.log(why); }
        await live.box.release().catch((e) => this.log(`the processes go on by themselves in a few minutes: ${message(e)}`));
        if (!this.live) return true;
        this.touch(); // from here on they may write again
        this.phase = 'open';
        return false;
      };
      try { await this.saveNow(reason, finalPauseSec, { hold: holdSec }); } catch { return stay(); }
      if (this.waiting || this.memory.changedAt !== null) return stay();
      for (let tries = 1; ; tries++) {
        // Close to the end of the pause it is not asked for any more: a late request would remove what was written since.
        if (this.now() - started > (holdSec - 120) * 1000) return stay('Saving took too long to close the sandbox afterwards');
        try { await this.deps.host.close(this.deps.user, live.seq, this.revision!); break; }
        catch (e) {
          if (!this.live) return true;
          if (e instanceof HostError && ENDED.includes(e.code)) { this.ended(e.code); return true; }
          if (!(e instanceof HostError) || !e.refused) live.closeAsked = this.changes + 1; // counts the touch() in stay()
          if (tries >= 3 || (e instanceof HostError && e.refused)) return stay(`Closing was not confirmed: ${message(e)}`);
          await sleep(this.t.pollMs * tries);
        }
      }
      if (this.live === live) { this.live = null; this.phase = 'closed'; }
      return true;
    });
  }

  private noteLost(): void {
    this.remember({ lost: { since: this.memory.changedAt!, savedAt: this.memory.savedAt }, changedAt: null });
  }
  /** The host said so: this sandbox is over for this engine. */
  private ended(code: string): void {
    this.log(`the sandbox ended (${code})`);
    if (code !== 'SANDBOX_STALE' && this.live?.closeAsked === this.changes && !this.writers) this.remember({ changedAt: null });
    this.live = null; this.failure = null;
    if (this.phase !== 'opening') this.phase = 'closed'; // open() deals with it itself
    // Taken over by a newer engine, the files are there and that engine saves them. Otherwise they are gone.
    if (code !== 'SANDBOX_STALE' && this.memory.changedAt !== null) this.noteLost();
  }
  private async askWhetherItEnded(): Promise<void> {
    const live = this.live;
    if (!live) return;
    try { await this.extend(live); } catch { /* unknown: it stays as it is */ }
  }

  private async extend(live: Live): Promise<void> {
    const purpose = this.failure || (this.memory.changedAt !== null && !this.tasks) ? 'save' : 'use';
    try {
      const r = await this.deps.host.extend(this.deps.user, live.seq, purpose);
      if (this.live !== live) return;
      live.extendedAt = this.now(); live.expiresAt = Date.parse(r.expiresAt);
      this.budget = r.budget; this.limitedAt = r.budget.reached ? this.limitedAt ?? this.now() : null;
    } catch (e) {
      if (this.live === live && e instanceof HostError && ['SANDBOX_GONE', 'SANDBOX_STALE'].includes(e.code)) this.ended(e.code);
      throw e;
    }
  }

  // ── what time brings ──

  private ticking = false;
  private extending = false;
  /** While someone works, unsaved files are no reason to let the sandbox go; the 60 minutes run from the last use. */
  private get givenUp(): boolean {
    return !!this.failure && !this.users && !this.tasks && this.now() - Math.max(this.failure.since, this.lastUse) > this.t.keepUnsavedMs;
  }
  /** Also while it opens, saves or closes: sending many files can take longer than the sandbox has left. */
  private async keepAlive(live: Live): Promise<void> {
    const now = this.now();
    if (this.extending || this.givenUp || now - live.extendedAt < this.t.extendMs) return;
    this.extending = true;
    try { await this.extend(live); }
    catch (e) { live.extendedAt = now - this.t.extendMs + this.t.retryMs; this.log(`extending failed: ${message(e)}`); }
    finally { this.extending = false; }
  }
  /** Called every few seconds, also while an earlier call is still busy. */
  async tick(): Promise<void> {
    if (!this.live) return;
    await this.keepAlive(this.live);
    if (this.ticking || this.phase !== 'open' || !this.live) return;
    this.ticking = true;
    try {
      const live = this.live, now = this.now(), givenUp = this.givenUp;
      if (now > live.expiresAt + 120_000) { if (givenUp) this.ended('SANDBOX_GONE'); else await this.askWhetherItEnded(); }
      if (!this.live) return;
      if (this.limitedAt !== null && now - this.limitedAt >= this.t.limitMs && this.tasks) this.deps.onLimit?.();
      const quiet = !this.users && !this.tasks;
      if (quiet && (this.budget?.reached || now - this.lastUse >= (live.ran ? this.t.idleMs : this.t.idleUnusedMs))) {
        if (!this.failure || now - this.failure.at >= this.t.retryMs) await this.close('idle');
      } else if (this.failure ? now - this.failure.at >= this.t.retryMs : this.memory.changedAt !== null && now - Math.max(this.lastSave, this.memory.changedAt) >= this.t.saveMs) {
        await this.save('interval').catch(() => {});
      }
    } finally { this.ticking = false; }
  }
}
