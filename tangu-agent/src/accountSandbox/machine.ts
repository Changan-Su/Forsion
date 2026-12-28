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
 * - A request that got no answer may have been carried out, or may still be. Before anything that depends on it, either the
 *   host is asked, or enough time passes that it cannot happen any more. Nothing is guessed from an error.
 * - When the host cannot be asked, the answer is "unknown": tools fail, nothing is assumed to be gone or empty.
 * - Leaving the engine never removes a sandbox. The next engine finds it and saves it first.
 * - Once another engine holds the sandbox, this one is done with the account: opening again would push that engine out.
 * - "Changed" and "used" are two things. What this engine cannot be sure of counts as changed and is saved again. Only what
 *   somebody's command or tool may have written counts as used, and only that can be reported as lost.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  /** How long a request to close may still be carried out, and how long the processes stay stopped when one got no answer. */
  closeWindowSec: 120,
  closeSettleSec: 125,
  /** How old the host's word that this engine still holds the sandbox may be before a use, and how long its silence is bridged. */
  confirmMs: 10_000,
  bridgeMs: 2 * 60_000,
};
export type Times = typeof TIMES;

export type SandboxProblem = 'unknown' | 'limit' | 'busy' | 'not-available' | 'sign-in' | 'open-failed' | 'lost' | 'closing' | 'unsaved';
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
  /** Which engine asks to open. One per process unless a test plays several. */
  engine?: Engine;
  /** Read each time, so changed settings apply without a restart. */
  times?: () => Partial<Times>;
  now?: () => number;
  log?: (message: string) => void;
  /** The time is used up and the extra minutes are over: stop this account's tasks. */
  onLimit?: () => void;
}
/** The host turns down a request to open that is older than one it carried out, and one of an engine that was replaced. */
export interface Engine { id: string; startedAt: number; attempt: number }
const THIS_ENGINE: Engine = { id: randomUUID(), startedAt: Date.now(), attempt: 0 };
interface Live { box: AccountBox; seq: number; openedAt: number; expiresAt: number; extendedAt: number; confirmedAt: number; stopAt: number | null; digest: string | null; ran: boolean;
  /** The latest revision, once it had to be looked at. */
  last: Manifest | null;
  /** A request to close got no answer: it may be gone, so the host is asked before a tool goes in. */
  unsure: boolean;
  /** How many uses there had been when closing was last asked for. */
  usesAtClose: number | null }

const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms).unref?.(); });
const message = (e: unknown): string => String((e as Error)?.message || e).slice(0, 300);
/** Left out for good, not because of a passing problem: they must not keep a sandbox alive. */
const PERMANENT = new Set(['too large', 'special', 'name', 'link']);
const SHOWN = 200;

type Committed = { revision: number; savedAt: string; removed: number };
interface SaveOptions {
  /** Keep the other processes stopped for so many seconds after the copying. */
  hold?: number;
  /** Runs before anything is registered; throwing stops the save. */
  check?: (manifest: Manifest, report: ScanReport) => Promise<void>;
}
/** The host says that this engine has no sandbox any more. */
const ENDED = ['SANDBOX_STALE', 'SANDBOX_GONE', 'SANDBOX_NOT_AVAILABLE'];
/** Refusals to close that hold for every earlier request with the same time and revision too. */
const CLOSE_SETTLED = ['REVISION_CONFLICT', 'CLOSE_TOO_LATE'];
const within = <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  work.catch(() => {});
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new HostError('UNREACHABLE', 'The host did not answer in time')), Math.max(0, ms)); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

export class AccountMachine {
  phase: SandboxView['phase'] = 'closed';
  private live: Live | null = null;
  private revision: number | null = null;
  private memory: SandboxMemory;
  private report: ScanReport | null = null;
  private removed = 0;
  private failure: { since: number; at: number; message: string } | null = null;
  /** Everything is saved, but the sandbox could not be closed. Saving again does not end it. */
  private closeFailure: { since: number; at: number; message: string } | null = null;
  private budget: Budget | null = null;
  private limitedAt: number | null = null;
  /**
   * The last save whose commit was sent. Only three things settle it: its revision number, a newer save that the host took,
   * or opening again. An error does not, whatever it says: an earlier request for the same save may still be at work.
   */
  private pending: { id: string; manifest: Manifest } | null = null;
  private users = 0;
  private writers = 0;
  private tasks = 0;
  private lastUse: number;
  private lastSave = 0;
  /** Goes up with every use that can change files. */
  private changes = 0;
  /** The part of them that was somebody's command or tool. */
  private writes = 0;
  private uses = 0;
  /** Another engine holds the sandbox. This one never opens it again. */
  private takenOver = false;
  /** The last scan found registered programs running in the background. */
  private background = false;
  /** The sandbox this engine had last. */
  private lastBox: string | null = null;
  private readonly engine: Engine;
  private queue: Promise<unknown> = Promise.resolve();
  private opening: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: MachineDeps) {
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine ?? THIS_ENGINE;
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
  /** `must` = what follows may only happen once this is on disk. */
  private remember(patch: Partial<SandboxMemory>, must = false): void {
    const next = { ...this.memory, ...patch };
    try { this.deps.store.save(next); }
    catch (e) {
      this.log(`the sandbox record could not be written: ${message(e)}`);
      if (must) throw new AccountSandboxError('unknown', 'The sandbox record could not be written, so nothing was changed');
    }
    this.memory = next;
  }

  view(): SandboxView {
    const failure = this.failure ?? this.closeFailure;
    return { phase: this.phase, revision: this.revision, savedAt: iso(this.memory.savedAt), unsavedSince: iso(this.memory.changedAt), leftOut: (this.report?.unsaved ?? []).slice(0, SHOWN), leftOutCount: this.report?.unsavedCount ?? 0,
      failure: failure ? { since: iso(failure.since)!, message: failure.message } : null,
      lost: this.memory.lost ? { since: iso(this.memory.lost.since)!, savedAt: iso(this.memory.lost.savedAt) } : null, removed: this.removed, budget: this.budget };
  }
  /** True only when everything is in the saved revision. */
  get saved(): boolean { return this.memory.changedAt === null && !this.failure && !this.pending && !this.memory.lost && !this.report?.unsavedCount; }
  get idle(): boolean { return this.phase === 'closed' && !this.opening; }
  /** Files the last save left out that a later one may still get. */
  private get waiting(): number { const r = this.report; return r ? r.unsaved.filter((f) => !PERMANENT.has(f.why)).length + r.unsavedCount - r.unsaved.length : 0; }

  // ── using it ──

  /** Opens it if needed, then runs `work` with it. `changes` = it may change files. */
  async use<T>(work: (box: AccountBox) => Promise<T>, opts: { changes: boolean }): Promise<T> {
    let live: Live;
    do { await this.ensureOpen(); live = this.live!; if (live) await this.confirm(live); }
    while (this.phase !== 'open' || this.live !== live || live.unsure); // it may have started closing just now
    if (this.over(live)) throw this.limit();
    if (opts.changes) this.touch(true);
    this.users++; this.uses++; this.lastUse = this.now(); live.ran = true; this.closeFailure = null;
    if (opts.changes) this.writers++;
    try { return await work(live.box); }
    catch (e) { if (e instanceof BoxError && e.kind === 'gone') await this.askWhetherItEnded(); throw e; }
    finally {
      this.users--; this.lastUse = this.now();
      // Again at the end: a save may have run in between, and a command writes until it finishes.
      if (opts.changes) { this.writers--; try { this.touch(true); } catch { /* the record had it before; what is known here stays right */ } }
    }
  }
  /** Looks into a sandbox that is running, without keeping it for that: a page asks again and again. null = none is open. */
  async look<T>(work: (box: AccountBox) => Promise<T>): Promise<{ value: T } | null> {
    if (this.phase !== 'closed') await (this.opening ?? this.queue.catch(() => {}));
    const live = this.live;
    if (this.phase !== 'open' || !live || live.unsure) return null;
    await this.confirm(live);
    if (this.live !== live || (this.phase as string) !== 'open') return null; // it may have started closing while the host was asked
    this.users++;
    try { return { value: await work(live.box) }; }
    catch (e) { if (e instanceof BoxError && e.kind === 'gone') await this.askWhetherItEnded(); throw e; }
    finally { this.users--; }
  }
  /** The last saved list. null = there is none, or a sandbox is running and has to be asked. */
  async savedFiles(): Promise<Manifest | null> {
    const s = await this.deps.host.status(this.deps.user);
    if (!s.enrolled || !s.latestRevision || (s.open && !s.budget.reached)) return null;
    const m = await this.deps.host.manifest(this.deps.user);
    return parseManifest(m.manifest, m);
  }
  async savedFileUrl(key: string): Promise<string> { return (await this.deps.host.downloads(this.deps.user, [key]))[0]?.url ?? ''; }

  /** `used` = by a command or tool, not only by this engine being unsure. Then the record must be written before the work starts. */
  private touch(used: boolean): void {
    this.changes++; if (used) this.writes++;
    const now = this.now(), patch = { ...(this.memory.changedAt === null ? { changedAt: now } : {}), ...(used && this.memory.usedAt === null ? { usedAt: now } : {}) };
    if (Object.keys(patch).length) this.remember(patch, used);
  }
  private limit(): AccountSandboxError { return new AccountSandboxError('limit', 'The sandbox time is used up', this.budget ?? undefined); }
  /** Without a task the time is over at once; a running one has the extra minutes. */
  private over(live: Live): boolean {
    const now = this.now();
    return this.limitedAt !== null && (!this.tasks || now - this.limitedAt >= this.t.limitMs || (live.stopAt !== null && now >= live.stopAt));
  }
  private noteBudget(budget: Budget): void { this.budget = budget; this.limitedAt = budget.reached ? this.limitedAt ?? this.now() : null; }

  /** Whether this engine still holds the sandbox. `strict` = silence is not bridged. */
  private async confirm(live: Live, strict = false): Promise<void> {
    if (this.now() - live.confirmedAt < (strict ? 1000 : this.t.confirmMs)) return;
    try {
      const s = await this.deps.host.status(this.deps.user);
      if (s.enrolled && s.open && s.seq === live.seq) { live.confirmedAt = this.now(); this.noteBudget(s.budget); return; }
      // Another number, or none: extending tells. A host that names no number is not asked to extend at every step.
      if (!strict && s.enrolled && s.open && s.seq === undefined && this.now() - live.extendedAt < 60_000) { live.confirmedAt = this.now(); return; }
      await this.extend(live);
    } catch (e) {
      if (this.live === live && !(e instanceof AccountSandboxError) && !strict && this.now() - live.confirmedAt < this.t.bridgeMs) return;
      throw this.explain(e);
    }
  }

  /** A task is about to start. Refuses when there is no time left, and replaces a sandbox that is close to its end. */
  async beginTask(): Promise<() => Promise<void>> {
    this.lastUse = this.now();
    if (this.live && !this.tasks && this.now() - this.live.openedAt > this.t.replaceMs && !(await this.close('replace'))) {
      throw new AccountSandboxError('closing', 'The sandbox has to be replaced, but its files could not be saved yet');
    }
    for (let round = 0; ; round++) {
      await this.ensureOpen();
      const live = this.live;
      if (live) {
        try { await this.confirm(live, true); }
        catch (e) { if (round || this.live === live || this.takenOver) throw e; } // it ended while nobody worked: open the next one
      }
      if (live && this.live === live) break;
      if (round > 2) throw new AccountSandboxError('unknown', 'The state of the sandbox could not be checked');
    }
    if (this.limitedAt !== null) throw this.limit();
    if (this.failure && this.now() - this.failure.since > this.t.keepUnsavedMs) {
      await this.save('task').catch(() => {});
      if (this.failure) throw new AccountSandboxError('unsaved', 'The files of the sandbox could not be saved for an hour, so nothing new is started');
    }
    this.tasks++;
    let ended = false;
    return async () => {
      if (ended) return;
      ended = true; this.tasks--; this.lastUse = this.now();
      if (this.phase === 'open' && this.memory.changedAt !== null) await this.save('task').catch(() => {}); // the view says what went wrong
    };
  }

  ensureOpen(): Promise<void> {
    if (this.phase === 'open' && !this.live?.unsure) return Promise.resolve();
    if (this.takenOver) return Promise.reject(this.taken());
    // Behind whatever is running now: a close that is under way finishes first.
    return this.opening ??= this.exclusive(async () => {
      if (this.phase === 'open' && this.live?.unsure) await this.askWhetherItIsThere(this.live);
      if (this.phase !== 'open') await this.open();
    }).finally(() => { this.opening = null; });
  }

  private taken(): AccountSandboxError { return new AccountSandboxError('unknown', 'Another engine is using the sandbox of this account'); }

  /** Sent after the time in which the unanswered request could have been carried out, so a yes settles it. */
  private async askWhetherItIsThere(live: Live): Promise<void> {
    try { await this.extend(live); live.unsure = false; }
    catch (e) { if (this.live === live) throw this.explain(e); }
  }

  // ── opening ──

  private async open(): Promise<void> {
    this.phase = 'opening';
    try {
      for (let attempt = 0; ; attempt++) {
        const opened = await this.request();
        const box = (this.deps.connect ?? ((m) => new AccountBox(m)))(opened.machine);
        const now = this.now();
        this.live = { box, seq: opened.seq, openedAt: Date.parse(opened.openedAt), expiresAt: Date.parse(opened.expiresAt), extendedAt: opened.reattached ? 0 : now, confirmedAt: now, stopAt: null, digest: null, ran: false, last: null, unsure: false, usesAtClose: null };
        this.revision = opened.latestRevision; this.limitedAt = null; this.noteBudget(opened.budget); this.pending = null; this.failure = null; this.closeFailure = null; this.report = null; this.removed = 0;
        this.remember({ seq: opened.seq }); // from here on an engine that was replaced cannot write the record
        // Work was in a sandbox that is not this one: whatever was not saved there is gone.
        const another = this.lastBox !== null && this.lastBox !== opened.machine.sandboxId;
        this.lastBox = opened.machine.sandboxId;
        if ((!opened.reattached || another) && this.memory.changedAt !== null) this.noteLost();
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
          // Should this get through late, it finds a newer `seq` and is turned down.
          if (seq !== undefined) await this.deps.host.extend(this.deps.user, seq, 'save').then((r) => this.deps.host.close(this.deps.user, seq, opened.latestRevision, this.closeUntil(r.now))).catch(() => {});
          if (attempt >= 1) throw new AccountSandboxError('open-failed', 'The sandbox could not be opened. The saved files are untouched.');
        }
      }
    } catch (error) { this.live = null; this.phase = 'closed'; throw this.explain(error); }
  }

  private async request(): Promise<Opened> {
    const until = this.now() + this.t.waitMs;
    for (;;) {
      try { return await this.deps.host.open(this.deps.user, { engine: this.engine.id, startedAt: this.engine.startedAt, attempt: ++this.engine.attempt }); }
      catch (e) {
        if (e instanceof HostError) this.noteHolder(e);
        if (!(e instanceof HostError) || !['SANDBOX_STARTING', 'SANDBOX_BUSY', 'OPEN_SUPERSEDED'].includes(e.code) || this.now() >= until) throw e;
        await sleep(this.t.pollMs);
      }
    }
  }

  /**
   * Only the answer to `open` tells who should hold the sandbox: there the host compares the engines. Any other call with an
   * old number also fails for the newer engine, when its sandbox was gone and an older one opened first; it opens again.
   * And only a named engine that is not this one counts: a late request of its own can replace a number too.
   */
  private noteHolder(e: HostError): void { if (e.code === 'SANDBOX_STALE' && typeof e.extra.engine === 'string' && e.extra.engine !== this.engine.id) this.takenOver = true; }

  private explain(e: unknown): Error {
    if (e instanceof AccountSandboxError) return e;
    if (this.takenOver) return this.taken();
    if (!(e instanceof HostError)) return new AccountSandboxError('open-failed', message(e));
    const reason = e.extra.reason;
    if (e.code === 'SANDBOX_LIMIT') { this.budget = { reached: reason === 'monthly' || reason === 'stopped' ? reason : 'daily', dayLeftSec: 0, monthLeftSec: 0, dailyMinutes: Number(e.extra.dailyMinutes) || 0 }; return new AccountSandboxError('limit', 'The sandbox time is used up', this.budget); }
    if (e.code === 'SANDBOX_BUSY' || e.code === 'SANDBOX_STARTING' || e.code === 'OPEN_SUPERSEDED') return new AccountSandboxError('busy', 'All sandboxes are in use, try again in a moment');
    if (e.code === 'SANDBOX_GONE' || e.code === 'SANDBOX_STALE') return new AccountSandboxError('lost', 'The sandbox is no longer running');
    if (e.code === 'SANDBOX_NOT_AVAILABLE') return new AccountSandboxError('not-available', 'This account has no sandbox');
    if (e.code === 'VISITOR_AUTH_INVALID') return new AccountSandboxError('sign-in', 'The sandbox opens once the account has signed in again');
    if (e.code === 'SANDBOX_START_FAILED') return new AccountSandboxError('open-failed', 'The sandbox could not be started. The saved files are untouched.');
    return new AccountSandboxError('unknown', 'The state of the sandbox could not be checked');
  }

  /** It was running and filled: save it before anyone goes on. */
  private async resume(opened: Opened): Promise<void> {
    this.touch(false); // whatever happened since the last save is not known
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
    const m = await this.deps.host.manifest(this.deps.user, revision).catch((e) => {
      // Asked without a `seq`, this answer is about the account. It does not say that the sandbox is gone.
      throw e instanceof HostError && e.code === 'SANDBOX_NOT_AVAILABLE' ? this.explain(e) : e;
    });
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
      const sent = new Map<string, string>(), folder = await mkdtemp(join(tmpdir(), 'account-sandbox-'));
      let next = 0;
      try {
        // What is sent and what is hashed is one private copy: the file here may be swapped for another one at any time.
        const copied = await Promise.allSettled(Array.from({ length: 4 }, async () => { while (next < files.length) {
          const f = files[next++], copy = join(folder, String(next));
          sent.set(f.path, await f.take(copy)); await live.box.put(prefix + f.path, copy); await rm(copy, { force: true });
        } }));
        for (const c of copied) if (c.status === 'rejected') throw c.reason; // after all of them have stopped
      } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
      await this.saveNow('import', this.t.finalPauseSec, { check: async (manifest, report) => {
        const there = new Map(manifest.entries.map((e) => [e.path, e]));
        const skipped = report.skipped.map((s) => `${s.path}/`);
        for (const f of files) {
          const path = prefix + f.path, e = there.get(path);
          if (f.size > MAX_FILE_BYTES || (!e && skipped.some((s) => path.startsWith(s)))) continue; // never saved, and reported as such
          if (e?.kind !== 'f' || e.sha256 !== sent.get(f.path)) throw new Error('A file from this account did not arrive in the sandbox');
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
      if (error instanceof HostError && ENDED.includes(error.code)) { this.ended(error); throw new AccountSandboxError('lost', 'The sandbox is no longer running'); }
      if (error instanceof BoxError && error.kind === 'gone') await this.askWhetherItEnded();
      if (this.live) { const now = this.now(); this.failure = { since: this.failure?.since ?? now, at: now, message: message(error) }; this.log(`saving failed (${reason}): ${message(error)}`); }
      throw error;
    }
  }

  private async saveOnce(reason: string, seconds: number, opts: SaveOptions): Promise<void> {
    const { host, user } = this.deps, live = this.live!;
    const seen = this.changes, written = this.writes, started = this.now();
    let fresh = false, asked = false;
    for (;;) {
      if (this.pending) await this.askAboutPending(live);
      const scan = await live.box.scan({ seconds, fresh, hold: opts.hold });
      if (!('manifest' in scan)) throw new BoxError(this.marked(scan.mark), 'failed');
      const { report } = scan;
      this.still(live);
      const manifest = await this.withEarlier(live, scan.manifest, report);
      await opts.check?.(manifest, report);
      // With a save still open, being equal to the last known revision proves nothing.
      if (manifest.digest !== live.digest || this.pending) {
        const id = randomUUID();
        let begun;
        try { begun = await host.beginSave(user, live.seq, { saveId: id, base: this.revision!, manifest: manifest.text, entries: manifest.entries.length, digest: manifest.digest, reason,
          report: { ...report, skipped: report.skipped.slice(0, SHOWN), unsaved: report.unsaved.slice(0, SHOWN) } }); }
        catch (e) {
          // The open save became a revision after all, since it was asked about.
          if (e instanceof HostError && e.code === 'REVISION_CONFLICT' && !asked && this.pending) { asked = true; if (await this.askAboutPending(live)) continue; }
          throw e;
        }
        this.still(live);
        this.pending = null;
        let missing = begun.missing;
        for (let tries = 0; missing.length && tries < 2; tries++) {
          const failed: string[] = [];
          for (let at = 0; at < missing.length; at += URL_BATCH) failed.push(...(await live.box.upload(await host.uploads(user, live.seq, id, missing.slice(at, at + URL_BATCH)))).map((f) => f.path));
          missing = failed;
        }
        try {
          if (missing.length) throw new HostError('CONTENT_MISSING', `${missing.length} files could not be sent`, 409);
          this.pending = { id, manifest };
          const done = await this.commit(live.seq, id);
          this.still(live);
          this.adopt(live, manifest, done);
        } catch (e) {
          // The helper remembered a file as sent that the storage does not have: read everything again, once.
          if (e instanceof HostError && e.code === 'CONTENT_MISSING' && !fresh) { fresh = true; continue; }
          throw e;
        }
        await live.box.clean().catch(() => {});
        this.still(live);
      } else this.remember({ savedAt: started });
      this.report = report;
      this.background = scan.background;
      if (opts.hold && !scan.stopped) throw new BoxError('Some processes in the sandbox could not be stopped', 'failed');
      // A command that is still running may write after the copying: only a save without one makes everything saved. With
      // `hold` the ones in the background stand still too.
      const running = !!this.writers || (scan.background && !opts.hold);
      const changedAt = this.waiting ? this.memory.changedAt ?? started : this.changes === seen && !running ? null : started;
      const usedAt = this.waiting ? this.memory.usedAt : this.writes === written && !running ? null : started;
      this.remember({ changedAt, usedAt, lost: reason === 'task' ? null : this.memory.lost });
      return;
    }
  }
  private adopt(live: Live, manifest: Manifest, done: Committed): void {
    this.revision = done.revision; live.digest = manifest.digest; live.last = manifest; this.removed = done.removed; this.pending = null;
    this.remember({ savedAt: Date.parse(done.savedAt) });
  }
  /** false = still not known, whatever the answer was. */
  private async askAboutPending(live: Live): Promise<boolean> {
    const { id, manifest } = this.pending!;
    let done;
    try { done = await this.commit(live.seq, id, 1); }
    catch (e) { if (!(e instanceof HostError) || ENDED.includes(e.code)) throw e; this.still(live); return false; }
    this.still(live);
    this.adopt(live, manifest, done);
    return true;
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
  private async commit(seq: number, saveId: string, limit = 4): Promise<Committed> {
    for (let tries = 0; ;) {
      try {
        const r = await this.deps.host.commit(this.deps.user, seq, saveId);
        if (!('remaining' in r)) return r;
      } catch (e) {
        if (!(e instanceof HostError) || e.code !== 'UNREACHABLE' || ++tries >= limit) throw e;
        await sleep(this.t.pollMs * tries);
      }
    }
  }

  // ── closing ──

  /** Saves and removes the sandbox. false = it stays, because something is not saved or closing was not confirmed. */
  close(reason: string): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.phase !== 'open') return true;
      if (this.users || (reason === 'idle' && this.tasks)) return false;
      this.phase = 'closing';
      const live = this.live!, started = this.now(), startedAlso = performance.now(), { finalPauseSec, holdSec, closeSettleSec } = this.t;
      // One of these clocks may stand still while the computer sleeps, the other may be set back.
      const passed = (): number => Math.max(this.now() - started, performance.now() - startedAlso);
      const stay = async (why?: string): Promise<boolean> => {
        if (!this.live) return true;
        if (why) { const now = this.now(); this.closeFailure = { since: this.closeFailure?.since ?? now, at: now, message: why }; this.log(why); }
        await live.box.release().catch((e) => this.log(`the processes go on by themselves in a few minutes: ${message(e)}`));
        if (!this.live) return true;
        // From here on they may write again. With programs in the background that is work, not only doubt.
        try { this.touch(this.background); } catch { /* noted in memory; the record is written with the next change */ }
        this.phase = 'open';
        return false;
      };
      try { await this.saveNow(reason, finalPauseSec, { hold: holdSec }); } catch { return stay(); }
      if (this.waiting || this.memory.changedAt !== null) return stay();
      if (this.givenUp) return stay('Closing keeps failing, the sandbox is left to run out');
      // What follows takes up to `closeSettleSec` after an answer, and must be over well before the processes go on by themselves.
      const late = (): boolean => passed() > (holdSec - 240) * 1000, tooLate = 'Saving took too long to close the sandbox afterwards';
      if (late()) return stay(tooLate);
      let until: string;
      try { until = this.closeUntil((await this.extend(live, 'save')).now); }
      catch (e) { return stay(`The sandbox could not be closed: ${message(e)}`); }
      if (late()) return stay(tooLate); // the computer may have slept while it was asked
      const answered = performance.now(), left = (): number => closeSettleSec * 1000 - (performance.now() - answered);
      let unanswered = false, last: unknown = null;
      live.usesAtClose = this.uses;
      for (let tries = 1; tries <= 3 && left() > 0; tries++) {
        if (tries > 1) await sleep(Math.min(this.t.pollMs * (tries - 1), left()));
        try {
          await within(this.deps.host.close(this.deps.user, live.seq, this.revision!, until), left());
          if (this.live === live) {
            this.live = null; this.phase = 'closed'; this.closeFailure = null;
            // The processes had been running again for a while when it was removed.
            if (passed() > holdSec * 1000) { this.remember({ changedAt: started, usedAt: started }); this.noteLost(); }
          }
          return true;
        } catch (e) {
          if (!this.live) return true;
          last = e;
          if (e instanceof HostError && ENDED.includes(e.code)) { this.ended(e); return true; }
          if (e instanceof HostError && CLOSE_SETTLED.includes(e.code)) { unanswered = false; break; }
          if (e instanceof HostError && e.refused) break;
          unanswered = true;
        }
      }
      if (unanswered) {
        // One of them may still be carried out. Only when its time is over can nothing written from now on be removed.
        await sleep(Math.max(0, left()));
        live.unsure = true;
      }
      return stay(`Closing was not confirmed: ${message(last)}`);
    });
  }
  private closeUntil(now: string): string { return new Date(Date.parse(now) + this.t.closeWindowSec * 1000).toISOString(); }

  private noteLost(): void {
    const { usedAt, savedAt, lost } = this.memory;
    // Nobody used it after the last complete save: this engine was only unsure, and everything is in that save.
    this.remember({ ...(usedAt === null ? {} : { lost: lost ?? { since: usedAt, savedAt } }), changedAt: null, usedAt: null });
  }
  /** The host said so: this sandbox is over for this engine. */
  private ended(answer: HostError): void {
    this.log(`the sandbox ended (${answer.code}${answer.extra.ended ? `, ${String(answer.extra.ended)}` : ''})`);
    // Closed by this engine's own request, which is only sent once everything is saved, and nobody went in afterwards.
    if (answer.extra.ended === 'closed' && this.live?.usesAtClose === this.uses) this.remember({ changedAt: null, usedAt: null });
    this.live = null; this.failure = null; this.closeFailure = null;
    if (this.phase !== 'opening') this.phase = 'closed'; // open() deals with it itself
    // Taken over by a newer engine, the files are there and that engine saves them. Otherwise they are gone.
    if (answer.code !== 'SANDBOX_STALE' && this.memory.changedAt !== null) this.noteLost();
  }
  private async askWhetherItEnded(): Promise<void> {
    const live = this.live;
    if (!live) return;
    try { await this.extend(live); } catch { /* unknown: it stays as it is */ }
  }

  private async extend(live: Live, purpose: 'use' | 'save' = this.failure || ((this.memory.changedAt !== null || this.closeFailure) && !this.tasks) ? 'save' : 'use'): Promise<{ now: string }> {
    try {
      const r = await this.deps.host.extend(this.deps.user, live.seq, purpose);
      this.still(live);
      live.extendedAt = live.confirmedAt = this.now(); live.expiresAt = Date.parse(r.expiresAt);
      live.stopAt = r.stopAt && purpose === 'use' ? this.now() + Date.parse(r.stopAt) - Date.parse(r.now) : null;
      this.noteBudget(r.budget);
      return r;
    } catch (e) {
      if (this.live === live && e instanceof HostError && ENDED.includes(e.code)) this.ended(e);
      throw e;
    }
  }

  // ── what time brings ──

  private ticking = false;
  private extending = false;
  /** While someone works, neither unsaved files nor a failing close are a reason to let the sandbox go; the 60 minutes run from the last use. */
  private get givenUp(): boolean {
    if (this.users || this.tasks) return false;
    return [this.failure, this.closeFailure].some((f) => !!f && this.now() - Math.max(f.since, this.lastUse) > this.t.keepUnsavedMs);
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
      const live = this.live, now = this.now();
      // The host notes the end about two minutes after the time. One that was given up is asked about later: that must not extend it.
      if (now > live.expiresAt + (this.givenUp ? 240_000 : 120_000)) await this.askWhetherItEnded();
      if (!this.live) return;
      if (this.limitedAt !== null && now - this.limitedAt >= this.t.limitMs && this.tasks) this.deps.onLimit?.();
      const quiet = !this.users && !this.tasks;
      if (quiet && (this.budget?.reached || now - this.lastUse >= (live.ran ? this.t.idleMs : this.t.idleUnusedMs))) {
        if (now - Math.max(this.failure?.at ?? 0, this.closeFailure?.at ?? 0) >= this.t.retryMs) await this.close('idle');
      } else if (this.failure ? now - this.failure.at >= this.t.retryMs : this.memory.changedAt !== null && now - Math.max(this.lastSave, this.memory.changedAt) >= (this.closeFailure ? this.t.retryMs : this.t.saveMs)) {
        await this.save('interval').catch(() => {});
      }
    } finally { this.ticking = false; }
  }
}
