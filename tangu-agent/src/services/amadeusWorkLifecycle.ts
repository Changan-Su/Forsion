import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { moveToTrash, type TrashEntry } from './trash.js';
import { readAmadeusVault, type OnlineVaultRef } from '../core/amadeusVault.js';
import {
  isVaultSeq, validVaultFileId, VAULT_WORK_MAX_BYTES, vaultScopeKey, VaultCutoverWriteError, VaultWorkScopeChangedError, VaultWorkTooLargeError,
  type VaultLibraryScope, type VaultSealOutcome, type VaultSealReply, type VaultWorkRemote, type VaultWriteBarrier, type VaultWriteObserver, type VaultWriteReceipt,
} from '../core/amadeusWorkProtocol.js';
import type { HostServices } from '../seams/hostServices.js';
import type { AmadeusBrain } from '../seams/cloudBrain.js';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import {
  AmadeusWorkingCopy, listAmadeusLibraryCopies, listStoredAmadeusRoots, restoreStoredAmadeusWork, storedAmadeusWorkAbsent, trashedAmadeusWorkRoot, vaultWorkDirectory, vaultWorkRoot, withStoredAmadeusWork,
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
  deferredIdle?: Set<string>;
  saving?: { controller: AbortController; task: Promise<void> };
}

type Lease = { id: string; rootParent: string; controller: AbortController; expiresAt: number; timer?: ReturnType<typeof setTimeout> };
type Turn = { key: string; ref: OnlineVaultRef; lease?: Lease; revoked?: boolean };
const libraryKey = (ref: VaultLibraryScope & { account: string }) => JSON.stringify([ref.account, vaultScopeKey(ref)]);
export const VAULT_SEAL_MAX_LEASE_MS = 60_000;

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
  readonly #leases = new Map<string, Lease>();
  readonly #draining = new Map<string, { task: Promise<VaultSealReply>; rootParent: string }>();
  readonly #turns = new Map<string, Turn>();
  readonly #publishing = new Map<string, number>();
  readonly #restoring = new Set<{ root: string }>();
  readonly #commands = new Set<string[]>();
  readonly #recovering = new Set<StoredAmadeusWork>();
  readonly #receipts = new Map<string, Map<string, VaultWriteReceipt | null>>();
  readonly #sealedAtStop = new Set<string>();

  constructor(
    readonly brain: AmadeusBrain | undefined,
    readonly sessionOwner: (id: string) => Promise<string | null>,
    readonly sessionBusy: (id: string) => boolean,
    readonly sessionStorageId: Promise<string | undefined> = Promise.resolve(undefined),
  ) {
    this.#startup = this.#inventory().catch(() => { this.#unreadable.add(path.resolve(vaultWorkDirectory())); });
    this.#sweep = setInterval(() => {
      for (const id of this.#residues.keys()) void this.sweepResidues(id);
    }, RESIDUE_SWEEP_MS);
    this.#sweep.unref?.();
  }

  ready(): Promise<void> { return this.#startup; }

  turnScope(runId: string, ref: OnlineVaultRef): void {
    if (this.#turns.has(runId)) return;
    const key = libraryKey(ref);
    this.#turns.set(runId, { key, ref, lease: this.#lease(key) });
  }
  turnScopeEnded(runId: string): void { this.#turns.delete(runId); }
  isSealed(ref: OnlineVaultRef): boolean { return !!this.#lease(libraryKey(ref)); }
  async waitForSealDrain(ref: OnlineVaultRef): Promise<void> { await this.#draining.get(libraryKey(ref))?.task; }

  writeStatus(ref: OnlineVaultRef, runId?: string): 'sealed' | 'committed' | undefined {
    const key = libraryKey(ref);
    const turn = runId ? this.#turns.get(runId) : undefined;
    if (turn?.key === key && turn.revoked) return 'committed';
    if (turn?.key === key && turn.lease?.controller.signal.aborted && !this.#matchesSelection(ref)) return 'sealed';
    if (this.#lease(key)) return 'sealed';
  }

  writeBarrier(ref: OnlineVaultRef, lease?: Lease, runId?: string): VaultWriteBarrier {
    return async (scope, write) => {
      const key = libraryKey({ ...scope, account: ref.account });
      const status = this.writeStatus(ref, runId);
      if (status && (status === 'committed' || !lease || this.#lease(libraryKey(ref)) !== lease)) {
        throw new VaultCutoverWriteError(status === 'committed');
      }
      const current = this.#lease(key);
      if (current && current !== lease || this.#sealedAtStop.has(key)) throw new VaultCutoverWriteError();
      this.#publishing.set(key, (this.#publishing.get(key) ?? 0) + 1);
      try { return await write(); }
      finally {
        const count = this.#publishing.get(key)! - 1;
        if (count) this.#publishing.set(key, count);
        else this.#publishing.delete(key);
      }
    };
  }

  commandRoots(runId?: string): string[] {
    const roots = [...this.#leases].filter(([key]) => !!this.#lease(key)).map(([, lease]) => lease.rootParent);
    const turn = runId ? this.#turns.get(runId) : undefined;
    if (turn && this.writeStatus(turn.ref, runId)) roots.push(path.dirname(vaultWorkRoot(turn.ref, 'session')));
    return [...new Set(roots)];
  }

  trackCommand(protectedRoots: string[]): () => void {
    const roots = protectedRoots.map(canonicalFuturePath);
    this.#commands.add(roots);
    return () => { this.#commands.delete(roots); };
  }

  blocksWorkPath(target: string, runId?: string): boolean {
    return this.commandRoots(runId).some(rootParent => {
      const root = canonicalFuturePath(rootParent);
      const resolved = canonicalFuturePath(target);
      return pathWithin(resolved, root) || pathWithin(root, resolved);
    });
  }

  observeWrite(ref: OnlineVaultRef): VaultWriteObserver {
    return (path, ticket, scope = ticket?.scope ?? ref) => {
      const key = libraryKey({ ...scope, account: ref.account });
      const ledger = this.#receipts.get(key) ?? new Map<string, VaultWriteReceipt | null>();
      this.#receipts.set(key, ledger);
      if (!ticket) { ledger.set(path, null); return; }
      const prior = ledger.get(path);
      if (prior?.fileId === ticket.fileId && prior.seq > ticket.seq) return;
      if (prior && (prior.fileId !== ticket.fileId || prior.seq === ticket.seq && prior.hash !== ticket.hash)) {
        ledger.set(path, null);
        return;
      }
      const { fileId, seq, hash } = ticket;
      ledger.set(path, { path, fileId, seq, hash });
    };
  }

  #lease(key: string): Lease | undefined {
    const lease = this.#leases.get(key);
    if (lease && Date.now() >= lease.expiresAt) { this.#release(key, lease); return; }
    return lease;
  }

  #release(key: string, lease: Lease): void {
    if (this.#leases.get(key) !== lease) return;
    this.#leases.delete(key);
    clearTimeout(lease.timer);
    lease.controller.abort();
    this.#resumeIdle(key);
  }

  #schedule(key: string, lease: Lease, deadline: number): void {
    clearTimeout(lease.timer);
    lease.expiresAt = deadline;
    lease.timer = setTimeout(() => this.#release(key, lease), deadline - Date.now());
    lease.timer.unref?.();
  }

  renew(ref: OnlineVaultRef, id: string, deadline: number): boolean {
    const key = libraryKey(ref);
    const lease = this.#lease(key);
    if (lease?.id !== id || deadline <= Date.now() || this.#draining.has(key) || !this.#matchesSelection(ref)) return false;
    this.#schedule(key, lease, Math.max(lease.expiresAt, deadline));
    return true;
  }

  unseal(ref: OnlineVaultRef, id: string, outcome: VaultSealOutcome = 'cancelled'): boolean {
    const key = libraryKey(ref);
    const lease = this.#lease(key);
    if (outcome === 'committed') {
      for (const turn of this.#turns.values()) {
        if (turn.key === key && turn.lease?.id === id) turn.revoked = true;
      }
    } else {
      for (const turn of this.#turns.values()) {
        if (turn.key === key && turn.lease?.id === id) turn.lease = undefined;
      }
    }
    if (lease?.id !== id) return false;
    this.#release(key, lease);
    return true;
  }

  async seal(ref: OnlineVaultRef, id: string, deadline: number): Promise<VaultSealReply> {
    const key = libraryKey(ref);
    const rootParent = path.dirname(vaultWorkRoot(ref, 'session'));
    if (this.#lease(key) || this.#draining.has(key) || this.#publishing.has(key) ||
        [...this.#commands].some(roots => !roots.some(root => pathWithin(canonicalFuturePath(rootParent), root))) ||
        [...this.#restoring].some(({ root }) => path.dirname(root) === rootParent) ||
        [...this.#turns.values()].some(turn => turn.key === key && !turn.revoked) ||
        [...this.#recovering].some(copy => copy.manifest.account === ref.account && copy.manifest.libraryId === ref.libraryId)) {
      return { state: 'busy' };
    }
    if (this.#stop.signal.aborted || !this.#matchesSelection(ref)) return { state: 'unsupported' };
    if (deadline <= Date.now()) return { state: 'failed', reason: 'expired' };
    const lease: Lease = { id, rootParent, controller: new AbortController(), expiresAt: deadline };
    this.#leases.set(key, lease);
    this.#schedule(key, lease, deadline);
    const task = this.#drain(ref, key, lease);
    this.#draining.set(key, { task, rootParent });
    try {
      const result = await task;
      if (result.state !== 'sealed') this.#release(key, lease);
      return result;
    } finally {
      this.#draining.delete(key);
      if (!this.#leases.has(key)) this.#resumeIdle(key);
    }
  }

  #matchesSelection(ref: OnlineVaultRef): boolean {
    const account = this.brain?.accountNamespace?.();
    const current = readAmadeusVault(() => account);
    return current.kind === 'online' && !!current.registeredRoots && libraryKey(current.ref) === libraryKey(ref);
  }

  #sealedCopy(root: string): boolean {
    return [...this.#leases].some(([key, lease]) => lease.rootParent === path.dirname(root) && !!this.#lease(key));
  }

  async #drain(ref: OnlineVaultRef, key: string, lease: Lease): Promise<VaultSealReply> {
    const signal = lease.controller.signal;
    const valid = () => {
      signal.throwIfAborted();
      if (!this.#matchesSelection(ref)) throw new VaultWorkScopeChangedError();
    };
    try {
      await this.ready();
      await Promise.all([...this.#sessions.values()]
        .filter(session => [...session.copies.values()].some(copy => libraryKey(copy) === key)).map(session => session.saving?.task));
      valid();
      const notes = await this.brain?.library?.(ref, ref.account, signal);
      if (!notes?.work) return { state: 'unsupported' };
      const checkCloud = async () => {
        await notes.work!.checkWriteScope();
        let bytes = notes.work!.bytes;
        if (bytes === undefined) {
          bytes = 0;
          for (const { size } of (await notes.work!.tree()).files.values()) {
            if (!isVaultSeq(size)) throw new Error('Invalid Amadeus file size');
            bytes += size;
            if (bytes > VAULT_WORK_MAX_BYTES) throw new VaultWorkTooLargeError();
          }
        }
        if (!isVaultSeq(bytes)) throw new Error('Invalid Amadeus library size');
        if (bytes > VAULT_WORK_MAX_BYTES) throw new VaultWorkTooLargeError();
        if (vaultScopeKey(notes.work!.scope) !== vaultScopeKey(ref)) throw new VaultWorkScopeChangedError();
      };
      await checkCloud();
      for (const root of await listAmadeusLibraryCopies(ref)) {
        valid();
        const processed = await withStoredAmadeusWork(root, signal, async copy => {
          const { manifest: m, sessionId } = copy;
          if (m.account !== ref.account || m.libraryId !== ref.libraryId) throw new VaultWorkScopeChangedError();
          const snapshot = await copy.changes(signal);
          if (!snapshot.changes.size) return 'clean';
          if (this.blocksOpen(sessionId, root) || this.#residues.get(sessionId)?.has(root) ||
              m.recoverySince !== undefined || m.pendingDelete || m.automaticSaveBlocked || m.turnInProgress ||
              !m.sessionStorage || m.sessionStorage !== await this.sessionStorageId || !await this.sessionOwner(sessionId) ||
              [...snapshot.changes.values()].includes(null)) return 'pending';
          const result = await this.#flush(copy, ref, snapshot, signal, async () => 'unanswered', { lease, remote: notes.work });
          if (result.conflicts.length || result.localConflicts?.length) return 'conflict';
          if (result.scopeChanged) throw new VaultWorkScopeChangedError();
          if (result.pending.length || result.deleted || result.reverted) return 'write-failed';
          return (await copy.changes(signal)).changes.size ? 'pending' : 'clean';
        }, false);
        signal.throwIfAborted();
        if (processed === undefined && await storedAmadeusWorkAbsent(root)) continue;
        if (processed !== 'clean') return { state: 'failed', reason: processed ?? 'pending' };
      }
      await checkCloud();
      valid();
      const receipts: VaultWriteReceipt[] = [];
      const uncertain: string[] = [];
      for (const [path, receipt] of this.#receipts.get(key) ?? []) {
        if (receipt) receipts.push(receipt);
        else uncertain.push(path);
      }
      return { state: 'sealed', receipts, uncertain };
    } catch (error) {
      return { state: 'failed', reason: signal.aborted ? 'expired' :
        error instanceof VaultWorkScopeChangedError ? 'scope-changed' :
        error instanceof VaultWorkTooLargeError ? 'too-large' : 'write-failed' };
    }
  }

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
    session.deferredIdle?.clear();
    session.saving?.controller.abort();
  }

  turnEnded(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    if (!session || this.#stop.signal.aborted) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => this.#startIdleSave(sessionId, session), AMADEUS_WORK_IDLE_MS);
    session.idle.unref?.();
  }

  #startIdleSave(id: string, session: LiveSession): void {
    if (this.sessionBusy(id) || this.#stop.signal.aborted || session.saving || this.#sessions.get(id) !== session) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.#stop.signal]);
    const task = this.#flushSession(id, session, signal, true).finally(() => { session.saving = undefined; });
    session.saving = { controller, task };
  }

  #resumeIdle(key: string): void {
    if (this.#stop.signal.aborted || this.#draining.has(key)) return;
    for (const [id, session] of this.#sessions) {
      if (!session.deferredIdle?.has(key)) continue;
      const resume = () => {
        if (this.#lease(key) || !session.deferredIdle?.delete(key)) return;
        this.#startIdleSave(id, session);
      };
      void Promise.resolve(session.saving?.task).then(resume);
    }
  }

  stop(): void {
    clearInterval(this.#sweep);
    this.#stop.abort();
    for (const [key, lease] of this.#leases) {
      this.#sealedAtStop.add(key);
      this.#release(key, lease);
    }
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
    const root = trashedAmadeusWorkRoot(entry);
    if (!root) throw new Error('Invalid Amadeus working copy trash entry.');
    const signal = this.#stop.signal;
    for (;;) {
      signal.throwIfAborted();
      const parent = path.dirname(root);
      const sealed = [...this.#leases].find(([key, lease]) => lease.rootParent === parent && !!this.#lease(key));
      if (sealed) {
        const [, lease] = sealed;
        await new Promise<void>(resolve => lease.controller.signal.addEventListener('abort', () => resolve(), { once: true }));
      } else {
        const draining = [...this.#draining.values()].find(item => item.rootParent === parent);
        if (!draining) break;
        await draining.task;
      }
    }
    const restoring = { root };
    this.#restoring.add(restoring);
    try {
      const { placed, sessionId } = await restoreStoredAmadeusWork(entry);
      this.#rememberResidue(sessionId, root);
      return placed;
    } finally { this.#restoring.delete(restoring); }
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
      if (this.#frozen.has(root) || this.#sealedCopy(root)) continue;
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
    if (targetRoot && !this.#sealedCopy(targetRoot) && !this.#frozen.has(targetRoot) && this.#needsInspection(targetRoot) &&
        await this.#classify(targetRoot, signal)) this.#rechecked.add(targetRoot);
    const unclassified = this.#unclassified.get(sessionId);
    if (unclassified) {
      for (const root of unclassified) {
        if (!this.#sealedCopy(root) && !this.#frozen.has(root) && await this.#classify(root, signal)) unclassified.delete(root);
      }
      if (!unclassified.size) this.#unclassified.delete(sessionId);
    }
    const roots = this.#residues.get(sessionId);
    if (!roots) return;
    for (const root of roots) {
      if (signal.aborted || !inquiry.canAnswer()) break;
      if (this.#frozen.has(root) || this.#sealedCopy(root)) continue;
      await withStoredAmadeusWork(root, signal, async copy => {
        if (this.#sealedCopy(root)) return;
        this.#recovering.add(copy);
        try { await this.#recoverCopy(copy, root, ref, inquiry, signal, roots); }
        finally { this.#recovering.delete(copy); }
      }).catch(() => { if (!signal.aborted) inquiry.report(); });
    }
    if (!roots.size) this.#residues.delete(sessionId);
  }

  async #recoverCopy(copy: StoredAmadeusWork, root: string, ref: OnlineVaultRef | undefined, inquiry: RecoveryInquiry, signal: AbortSignal, roots: Set<string>) {
    const m = copy.manifest;
    if (m.recoverySince === undefined || m.account !== this.brain?.accountNamespace?.()) return;
    if (m.sessionStorage && m.sessionStorage !== await this.sessionStorageId) return;
    const selected = ref && m.account === ref.account && m.libraryId === ref.libraryId &&
      vaultWorkRoot(ref, copy.sessionId) === root ? ref : undefined;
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
        const result = await this.#flush(copy, target, offered, signal, count => inquiry.confirmDelete(count, name), { canSave: inquiry.canAnswer });
        inquiry.report(result);
        if ((await copy.changes(signal)).changes.size) return;
        await this.#checkScope(copy, target, signal, false, false);
        if (!await copy.discard(signal)) return;
      }
    }
    roots.delete(root);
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
    { idle = false, canSave, lease, remote }: { idle?: boolean; canSave?: () => boolean; lease?: Lease; remote?: VaultWorkRemote } = {}) {
    const check = () => {
      if (canSave && !canSave()) throw new VaultWorkScopeChangedError();
      const current = this.#lease(libraryKey(ref));
      if (current !== lease || this.#sealedAtStop.has(libraryKey(ref))) throw new VaultWorkScopeChangedError();
      return this.#checkScope(copy, ref, signal, idle, !canSave);
    };
    const roots = await check();
    const work = remote ?? (await this.brain?.library?.(ref, ref.account, signal))?.work;
    if (!work) throw new Error('The online Amadeus working copy is unavailable');
    return new AmadeusWorkingCopy(ref, work, copy.sessionId, signal, roots, async () => { await check(); },
      undefined, this.observeWrite(ref), this.writeBarrier(ref, lease))
      .finishStored(copy, snapshot, confirm);
  }

  async #flushSession(id: string, session: LiveSession, signal: AbortSignal, idle: boolean): Promise<void> {
    for (const [root, ref] of session.copies) {
      if (signal.aborted) return;
      const key = libraryKey(ref);
      const blocked = () => {
        if (!this.#leases.has(key) && !this.#draining.has(key)) return this.#sealedAtStop.has(key);
        if (idle && !signal.aborted) (session.deferredIdle ??= new Set()).add(key);
        return true;
      };
      if (blocked()) continue;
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
            await this.#flush(copy, ref, snapshot, signal, async () => 'unanswered', { idle });
            if (blocked()) return;
            if ((await copy.changes(signal)).changes.size) { this.#held.add(root); return; }
          }
          await this.#checkScope(copy, ref, signal, idle);
          if (blocked()) return;
          if (!await copy.discard(signal)) this.#rememberResidue(id, root);
        });
        if (!blocked() && !this.#held.has(root)) session.copies.delete(root);
      } catch {
        if (!signal.aborted && !blocked()) this.#held.add(root);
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
