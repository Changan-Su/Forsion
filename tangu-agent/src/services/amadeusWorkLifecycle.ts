import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { moveToTrash, type TrashEntry } from './trash.js';
import { readAmadeusVault, type OnlineVaultRef } from '../core/amadeusVault.js';
import { validVaultFileId, VaultWorkScopeChangedError } from '../core/amadeusWorkProtocol.js';
import type { HostServices } from '../seams/hostServices.js';
import type { AmadeusBrain } from '../seams/cloudBrain.js';
import {
  AmadeusWorkingCopy, listStoredAmadeusRoots, restoreStoredAmadeusWork, storedAmadeusWorkAbsent, vaultWorkRoot, withStoredAmadeusWork,
  type DeleteDecision, type StoredAmadeusWork, type WorkResult, type WorkSnapshot,
} from './amadeusWorkingCopy.js';

export const AMADEUS_WORK_IDLE_MS = 30 * 60_000;
export const AMADEUS_WORK_RECOVERY_MS = 30 * 24 * 60 * 60_000;
export const AMADEUS_WORK_EXIT_MS = 3_500;
const RESIDUE_SWEEP_MS = 60_000;

export async function amadeusSessionStorageId(host: HostServices): Promise<string | undefined> {
  const key = 'amadeus.sessionStorageId';
  const read = () => host.query<Array<{ value: string }>>('SELECT value FROM global_settings WHERE "key" = ?', [key]);
  let rows = await read();
  if (!rows.length) {
    await host.query('INSERT INTO global_settings ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO NOTHING', [key, randomUUID()]);
    rows = await read();
  }
  return validVaultFileId(rows[0]?.value) ? rows[0].value : undefined;
}

interface RecoveryInquiry {
  signal: AbortSignal;
  canAnswer(): boolean;
  ask(name: string, count: number, signal: AbortSignal): Promise<'save' | 'discard' | undefined>;
  confirmDelete(count: number, name: string): Promise<DeleteDecision>;
  report(result?: WorkResult): void;
}

interface LiveSession {
  copies: Map<string, OnlineVaultRef>;
  idle?: ReturnType<typeof setTimeout>;
  saving?: { controller: AbortController; task: Promise<void> };
}

export class AmadeusWorkLifecycle {
  readonly #sessions = new Map<string, LiveSession>();
  readonly #residues = new Map<string, Set<string>>();
  readonly #held = new Set<string>();
  readonly #frozen = new Set<string>();
  readonly #unclassified = new Map<string, Set<string>>();
  readonly #unreadable = new Set<string>();
  readonly #rechecked = new Set<string>();
  readonly #stop = new AbortController();
  readonly #startup: Promise<void>;
  readonly #sweep: ReturnType<typeof setInterval>;

  constructor(
    readonly brain: AmadeusBrain | undefined,
    readonly sessionOwner: (id: string) => Promise<string | null>,
    readonly sessionBusy: (id: string) => boolean,
    readonly sessionStorageId: Promise<string | undefined> = Promise.resolve(undefined),
  ) {
    this.#startup = this.#inventory().catch(() => {});
    this.#sweep = setInterval(() => {
      for (const id of this.#residues.keys()) void this.sweepResidues(id);
    }, RESIDUE_SWEEP_MS);
    this.#sweep.unref?.();
  }

  ready(): Promise<void> { return this.#startup; }

  blocksOpen(sessionId: string, root: string): boolean {
    return this.#frozen.has(root) || !!this.#unclassified.get(sessionId)?.has(root) || this.#needsInspection(root);
  }

  freeze(root: string): void { this.#frozen.add(root); }

  #needsInspection(root: string): boolean {
    return !this.#rechecked.has(root) && [path.dirname(root), path.dirname(path.dirname(root)),
      path.dirname(path.dirname(path.dirname(root)))].some(dir => this.#unreadable.has(dir));
  }

  register(sessionId: string, root: string, ref: OnlineVaultRef): void {
    if (this.#stop.signal.aborted) return;
    let session = this.#sessions.get(sessionId);
    if (!session) this.#sessions.set(sessionId, session = { copies: new Map() });
    session.copies.set(root, ref);
  }

  turnStarting(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    if (!session) return;
    clearTimeout(session.idle);
    session.saving?.controller.abort();
  }

  turnEnded(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    if (!session || this.#stop.signal.aborted) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      if (this.sessionBusy(sessionId) || this.#stop.signal.aborted) return;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, this.#stop.signal]);
      const task = this.#flushSession(sessionId, session, signal, true).finally(() => { session.saving = undefined; });
      session.saving = { controller, task };
    }, AMADEUS_WORK_IDLE_MS);
    session.idle.unref?.();
  }

  stop(): void {
    clearInterval(this.#sweep);
    this.#stop.abort();
    for (const session of this.#sessions.values()) clearTimeout(session.idle);
  }

  /** The budget starts at the stop request, including time spent settling runs and idle saves. */
  async shutdown(drained: Promise<void>, flush: boolean, budgetMs = AMADEUS_WORK_EXIT_MS): Promise<void> {
    this.stop();
    if (!flush) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(); }, budgetMs);
    });
    const save = async () => {
      await Promise.all([...this.#sessions].map(async ([id, session]) => {
        if (this.sessionBusy(id)) await drained;
        await session.saving?.task;
        if (!controller.signal.aborted && !this.sessionBusy(id)) {
          await this.#flushSession(id, session, controller.signal, false);
        }
      }));
    };
    try { await Promise.race([deadline, save()]); }
    finally { clearTimeout(timer); controller.abort(); }
  }

  async #inventory(): Promise<void> {
    const signal = this.#stop.signal;
    const { roots, unreadable } = await listStoredAmadeusRoots();
    for (const dir of unreadable) this.#unreadable.add(dir);
    for (const root of roots) {
      if (signal.aborted) break;
      if (await this.#classify(root, signal)) continue;
      const id = path.basename(root);
      let unknown = this.#unclassified.get(id);
      if (!unknown) this.#unclassified.set(id, unknown = new Set());
      unknown.add(root);
    }
  }

  async #classify(root: string, signal: AbortSignal): Promise<boolean | undefined> {
    const classified = await withStoredAmadeusWork(root, signal, async copy => {
      const { changes } = await copy.changes(signal);
      signal.throwIfAborted();
      if (!changes.size && await copy.discard(signal)) return true;
      const m = copy.manifest;
      if (m.recoverySince === undefined) {
        m.recoverySince = Date.now();
        await copy.save();
      }
      if (await this.#sessionDeleted(copy) || this.#expired(copy)) {
        await this.#trash(copy, signal);
      } else this.#rememberResidue(copy.sessionId, root);
      return true;
    }).catch(() => false);
    return classified ?? await storedAmadeusWorkAbsent(root).catch(() => false);
  }

  #rememberResidue(id: string, root: string): void {
    let roots = this.#residues.get(id);
    if (!roots) this.#residues.set(id, roots = new Set());
    roots.add(root);
  }

  async #sessionDeleted(copy: StoredAmadeusWork): Promise<boolean> {
    const stored = copy.manifest.sessionStorage;
    return !!stored && stored === await this.sessionStorageId &&
      await this.sessionOwner(copy.sessionId).catch(() => undefined) === null;
  }

  async restore(entry: TrashEntry): Promise<Map<string, string>> {
    const { placed, root, sessionId } = await restoreStoredAmadeusWork(entry);
    this.#rememberResidue(sessionId, root);
    return placed;
  }

  #expired(copy: StoredAmadeusWork): boolean {
    return copy.manifest.recoverySince !== undefined && Date.now() - copy.manifest.recoverySince >= AMADEUS_WORK_RECOVERY_MS;
  }

  async #ask(recoverySince: number, name: string, count: number, inquiry: RecoveryInquiry, signal: AbortSignal) {
    const expiry = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const remaining = recoverySince + AMADEUS_WORK_RECOVERY_MS - Date.now();
      if (remaining <= 0) expiry.abort();
      else {
        // Node uses signed 32-bit delays; a 30-day timer must be armed in stages.
        timer = setTimeout(schedule, Math.min(remaining, 0x7fffffff));
        timer.unref?.();
      }
    };
    schedule();
    try { return await inquiry.ask(name, count, AbortSignal.any([signal, expiry.signal])); }
    finally { clearTimeout(timer); }
  }

  async #trash(copy: StoredAmadeusWork, signal: AbortSignal) {
    copy.checkRemovalPaths();
    signal.throwIfAborted();
    await moveToTrash({
      kind: 'file', ref: copy.sessionId, name: copy.manifest.ref?.name ?? copy.sessionId,
      paths: [{ path: copy.root }, { path: copy.manifestFile }, { path: copy.bases }],
      extra: { amadeusWork: copy.root },
      beforeMove: () => { copy.checkRemovalPaths(); signal.throwIfAborted(); },
    });
  }

  async sweepResidues(id: string): Promise<void> {
    const signal = this.#stop.signal;
    const roots = this.#residues.get(id);
    if (!roots || signal.aborted || this.sessionBusy(id)) return;
    for (const root of roots) {
      if (this.#frozen.has(root)) continue;
      await withStoredAmadeusWork(root, signal, async copy => {
        if (this.sessionBusy(id) || (!this.#expired(copy) && !await this.#sessionDeleted(copy))) return;
        const { changes } = await copy.changes(signal);
        if (changes.size) await this.#trash(copy, signal);
        else if (!await copy.discard(signal)) return;
        roots.delete(root);
      }).catch(() => {});
    }
    if (!roots.size) this.#residues.delete(id);
  }

  async recover(sessionId: string, ref: OnlineVaultRef | undefined, inquiry?: RecoveryInquiry): Promise<void> {
    await this.ready();
    await this.#sessions.get(sessionId)?.saving?.task;
    if (!inquiry || this.#stop.signal.aborted) return;
    const signal = AbortSignal.any([inquiry.signal, this.#stop.signal]);
    const targetRoot = ref && vaultWorkRoot(ref, sessionId);
    if (targetRoot && !this.#frozen.has(targetRoot) && this.#needsInspection(targetRoot) &&
        await this.#classify(targetRoot, signal)) this.#rechecked.add(targetRoot);
    const unclassified = this.#unclassified.get(sessionId);
    if (unclassified) {
      for (const root of unclassified) {
        if (!this.#frozen.has(root) && await this.#classify(root, signal)) unclassified.delete(root);
      }
      if (!unclassified.size) this.#unclassified.delete(sessionId);
    }
    const roots = this.#residues.get(sessionId);
    if (!roots) return;
    for (const root of roots) {
      if (signal.aborted || !inquiry.canAnswer()) break;
      if (this.#frozen.has(root)) continue;
      await withStoredAmadeusWork(root, signal, async copy => {
        const m = copy.manifest;
        if (m.recoverySince === undefined || m.account !== this.brain?.accountNamespace?.()) return;
        if (m.sessionStorage && m.sessionStorage !== await this.sessionStorageId) return;
        const selected = ref && m.account === ref.account && m.libraryId === ref.libraryId &&
          vaultWorkRoot(ref, sessionId) === root ? ref : undefined;
        const name = m.ref?.name ?? selected?.name;
        if (!name) return;
        const offered = await copy.changes(signal);
        if (!offered.changes.size) {
          if (!await copy.discard(signal)) return;
        }
        else if (this.#expired(copy)) await this.#trash(copy, signal);
        else {
          const answer = await this.#ask(m.recoverySince, name, offered.changes.size, inquiry, signal);
          if (!signal.aborted && this.#expired(copy)) {
            await this.#trash(copy, signal);
            roots.delete(root);
            return;
          }
          if (!answer || signal.aborted || !inquiry.canAnswer() || m.account !== this.brain?.accountNamespace?.()) return;
          const current = await copy.changes(signal);
          if (current.files.size !== offered.files.size || [...offered.files].some(([rel, hash]) => current.files.get(rel) !== hash)) {
            inquiry.report();
            return;
          }
          if (answer === 'discard') {
            if (!await copy.discard(signal, offered)) return;
          }
          else {
            const target = m.ref ?? selected;
            if (!target) { inquiry.report(); return; }
            const result = await this.#flush(copy, target, offered, signal, count => inquiry.confirmDelete(count, name), false, inquiry.canAnswer);
            inquiry.report(result);
            if ((await copy.changes(signal)).changes.size) return;
            await this.#checkScope(copy, target, signal, false, false);
            if (!await copy.discard(signal)) return;
          }
        }
        roots.delete(root);
      }).catch(() => { if (!signal.aborted) inquiry.report(); });
    }
    if (!roots.size) this.#residues.delete(sessionId);
  }

  async #checkScope(copy: StoredAmadeusWork, ref: OnlineVaultRef, signal: AbortSignal, idle = false, requireSelected = true): Promise<readonly string[]> {
    signal.throwIfAborted();
    if (idle && this.sessionBusy(copy.sessionId)) throw new Error('The Amadeus session is active');
    if (copy.manifest.account !== ref.account || copy.manifest.libraryId !== ref.libraryId ||
        vaultWorkRoot(ref, copy.sessionId) !== copy.root) throw new VaultWorkScopeChangedError();
    const account = this.brain?.accountNamespace?.();
    const current = readAmadeusVault(() => account);
    if (account !== ref.account || !current.registeredRoots || (requireSelected &&
        (current.kind !== 'online' || current.ref.account !== ref.account || current.ref.libraryId !== ref.libraryId ||
        current.ref.vaultId !== ref.vaultId || current.ref.prefix !== ref.prefix))) {
      throw new VaultWorkScopeChangedError();
    }
    return current.registeredRoots;
  }

  async #flush(copy: StoredAmadeusWork, ref: OnlineVaultRef, snapshot: WorkSnapshot, signal: AbortSignal, confirm: (count: number) => Promise<DeleteDecision>,
    idle = false, canSave?: () => boolean) {
    const check = () => {
      if (canSave && !canSave()) throw new VaultWorkScopeChangedError();
      return this.#checkScope(copy, ref, signal, idle, !canSave);
    };
    const roots = await check();
    const notes = await this.brain?.library?.(ref, ref.account, signal);
    if (!notes?.work) throw new Error('The online Amadeus working copy is unavailable');
    return new AmadeusWorkingCopy(ref, notes.work, copy.sessionId, signal, roots, async () => { await check(); })
      .finishStored(copy, snapshot, confirm);
  }

  async #flushSession(id: string, session: LiveSession, signal: AbortSignal, idle: boolean): Promise<void> {
    for (const [root, ref] of session.copies) {
      if (signal.aborted) return;
      if (this.#held.has(root) || this.#frozen.has(root) || this.#residues.get(id)?.has(root)) continue;
      try {
        await withStoredAmadeusWork(root, signal, async copy => {
          if (copy.manifest.sessionStorage !== await this.sessionStorageId) return;
          const owner = await this.sessionOwner(id);
          await this.#checkScope(copy, ref, signal, idle);
          if (copy.manifest.recoverySince !== undefined) return;
          const lastActive = copy.manifest.lastActiveAt;
          if (idle && lastActive !== undefined && Date.now() - lastActive < AMADEUS_WORK_IDLE_MS) {
            this.#held.add(root);
            return;
          }
          const snapshot = await copy.changes(signal);
          if (snapshot.changes.size) {
            if (owner === null || copy.manifest.pendingDelete || copy.manifest.automaticSaveBlocked || copy.manifest.turnInProgress) {
              this.#held.add(root);
              return;
            }
            await this.#flush(copy, ref, snapshot, signal, async () => 'unanswered', idle);
            if ((await copy.changes(signal)).changes.size) { this.#held.add(root); return; }
          }
          await this.#checkScope(copy, ref, signal, idle);
          if (!await copy.discard(signal)) this.#rememberResidue(id, root);
        });
        if (!this.#held.has(root)) session.copies.delete(root);
      } catch {
        if (!signal.aborted) this.#held.add(root);
      }
    }
    if (!session.copies.size && !this.sessionBusy(id)) this.#sessions.delete(id);
  }
}

let lifecycle: AmadeusWorkLifecycle | undefined;
export function startAmadeusWorkLifecycle(...args: ConstructorParameters<typeof AmadeusWorkLifecycle>): AmadeusWorkLifecycle {
  lifecycle?.stop();
  return lifecycle = new AmadeusWorkLifecycle(...args);
}
export const amadeusWorkLifecycle = () => lifecycle;
export function stopAmadeusWorkLifecycle(): void {
  lifecycle?.stop();
  lifecycle = undefined;
}
