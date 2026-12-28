/**
 * Durable human/ handover keyed by txId (cutover §C5 / §I3, G1). The legacy POST /agent/sync/human-handover without txId is untouched.
 *
 * One record per txId in agents/.human-handover-<scope>.json, with flip, drain and bump kept as separate steps:
 * - flip:  intent is persisted first, then markHumanLibrary + the owner bit flip (abort:false), then `owner-flipped`. A same-txId retry
 *          never rewrites the owner bit; a crash between intent and the recorded flip is resolved from the owner revision.
 * - drain: waits for the queued legacy rounds, then unions persisted tickets, shadow `pending` entries and the in-memory set into
 *          `uncertain` (monotone across attempts). `drained` is final and re-queried without waiting again.
 * - bump:  the host reports its committed Human generation; refused unless drained; same generation is idempotent, another one conflicts.
 * Every read is strict: an unreadable record, ledger or shadow throws instead of reading as empty.
 */
import { join } from 'node:path';
import { SETTINGS_SYNC_SHADOW } from '../contracts/forsionAccount.js';
import { parseSyncShadow } from '../contracts/agentSyncShadow.js';
import { agentsDir, humanDir, tanguHome } from '../core/tanguHome.js';
import { markHumanLibrary } from '../agents/humanFolder.js';
import { assertSyncPath, atomicSyncWrite, readSyncBytes } from './agentSyncPaths.js';
import { withMemoryDirectoryLock } from './memoryRepository.js';
import { claimHumanCutover, contentSyncOwnerState, readHumanCutoverFence } from './cloudSyncAccount.js';
import { drainHumanSync } from './agentFileSync.js';
import { readHumanWriteLedger } from './humanWriteTickets.js';
import { settingsAccountDir } from './settingsAccountPartition.js';

export type HandoverState = 'intent' | 'owner-flipped' | 'drain-unconfirmed' | 'drained' | 'committed';
export type RiskSource = 'ticket' | 'memory' | 'shadow-pending' | 'untracked-history';
/** `prefix:true` = every path under `path` is at risk (no complete ticket trail). */
export interface RiskTicket { path: string; prefix?: true; sources: RiskSource[]; ticketIds?: string[] }
export interface HandoverRecord {
  version: 1; txId: string; account: string;
  state: HandoverState;
  expectedOwnerRevision: number | null; ownerRevisionBefore: number;
  createdAt: number; updatedAt: number;
  trackedFlip?: true;
  flip?: { at: number; ownerRevision: number; recovered?: true };
  drain?: { at: number; attempts: number; drained: boolean; uncertain: RiskTicket[] };
  bump?: { at: number; generation: number };
}
interface HandoverFile { version: 1; records: Record<string, HandoverRecord> }

export class HandoverError extends Error {
  constructor(readonly code: 'invalid_tx' | 'handover_in_progress' | 'owner_revision_conflict' | 'owner_changed' | 'not_found' | 'not_drained' | 'generation_conflict' | 'account_changed', message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}

const TXID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
export const validTxId = (v: unknown): v is string => typeof v === 'string' && TXID.test(v);
const STATES: HandoverState[] = ['intent', 'owner-flipped', 'drain-unconfirmed', 'drained', 'committed'];
const recordFile = (scope: string): string => {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('invalid cloud account scope');
  return assertSyncPath(agentsDir(), join(agentsDir(), `.human-handover-${scope}.json`));
};

function readFile(scope: string): HandoverFile {
  const raw = readSyncBytes(agentsDir(), recordFile(scope));
  if (raw === null) return { version: 1, records: {} };
  const data = JSON.parse(raw.toString('utf8')) as Partial<HandoverFile> | null;
  if (!data || data.version !== 1 || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) throw new Error('handover record file is malformed');
  for (const [k, r] of Object.entries(data.records)) {
    if (!r || typeof r !== 'object' || r.txId !== k || !STATES.includes(r.state) || typeof r.account !== 'string' || typeof r.ownerRevisionBefore !== 'number') throw new Error('handover record file is malformed');
  }
  return data as HandoverFile;
}
function save(scope: string, file: HandoverFile, rec: HandoverRecord, now: number): HandoverRecord {
  rec.updatedAt = now;
  file.records[rec.txId] = rec;
  atomicSyncWrite(agentsDir(), recordFile(scope), JSON.stringify(file, null, 2));
  return rec;
}

const queues = new Map<string, Promise<unknown>>();
function serialized<T>(scope: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(scope) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(scope, tail);
  void tail.then(() => { if (queues.get(scope) === tail) queues.delete(scope); });
  return run;
}

function shadowPending(file: string): string[] {
  const parsed = parseSyncShadow(readSyncBytes(tanguHome(), assertSyncPath(tanguHome(), file)));
  if (!parsed.ok) throw new Error(`human sync shadow unreadable: ${parsed.reason}`);
  return Object.entries(parsed.files).filter(([, e]) => e.pending !== undefined).map(([p]) => p);
}

/** Current risk list from durable state (tickets + shadow pending) and the in-memory set. Throws when any source is unreadable. */
export function collectHumanRisk(scope: string, settingsKey: string | undefined, memory: string[]): RiskTicket[] {
  const out = new Map<string, RiskTicket>();
  const add = (path: string, source: RiskSource, ticketId?: string, prefix = false): void => {
    const t = out.get(path) ?? { path, ...(prefix ? { prefix: true as const } : {}), sources: [] };
    if (!t.sources.includes(source)) t.sources.push(source);
    if (ticketId) (t.ticketIds ??= []).push(ticketId);
    out.set(path, t);
  };
  const humanShadow = join(humanDir(), `.cloudsync-${scope}.json`);
  const settingsShadow = settingsKey ? join(settingsAccountDir(settingsKey), SETTINGS_SYNC_SHADOW) : null;
  const ledger = readHumanWriteLedger(scope);
  for (const t of ledger?.tickets ?? []) add(t.path, 'ticket', t.id);
  for (const p of memory) add(p, 'memory');
  for (const p of shadowPending(humanShadow)) add(`human/${p}`, 'shadow-pending');
  if (settingsShadow) for (const p of shadowPending(settingsShadow)) add(`human/${p}`, 'shadow-pending');
  // No complete ticket trail (no ticket-capable round yet, or a ledger that was set aside): an older engine may have sent a
  // first-time create that no shadow records. Widen to the whole slot, never backfill an empty list.
  if (!ledger || ledger.incomplete) add('human/', 'untracked-history', undefined, true);
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}
function unionRisk(a: RiskTicket[], b: RiskTicket[]): RiskTicket[] {
  const out = new Map<string, RiskTicket>();
  for (const t of [...a, ...b]) {
    const cur = out.get(t.path);
    if (!cur) { out.set(t.path, { ...t, sources: [...t.sources], ...(t.ticketIds ? { ticketIds: [...t.ticketIds] } : {}) }); continue; }
    for (const s of t.sources) if (!cur.sources.includes(s)) cur.sources.push(s);
    for (const id of t.ticketIds ?? []) if (!(cur.ticketIds ??= []).includes(id)) cur.ticketIds.push(id);
    if (t.prefix) cur.prefix = true;
  }
  return [...out.values()].sort((x, y) => x.path.localeCompare(y.path));
}

export interface HandoverIdentity { scope: string; account: string; settingsKey?: string }

/** begin (idempotent flip) + drain. Same txId retry never rewrites the owner bit. */
export function beginHumanHandover(id: HandoverIdentity, txId: string, opts: { expectedOwnerRevision?: number; waitMs: number; now?: () => number }): Promise<HandoverRecord> {
  const now = opts.now ?? Date.now;
  return serialized(id.scope, async () => {
    const openIntent = () => withMemoryDirectoryLock(agentsDir(), () => {
      const file = readFile(id.scope);
      const rec = file.records[txId];
      if (rec && rec.account !== id.account) throw new HandoverError('account_changed', 'Handover belongs to another account');
      const open = Object.values(file.records).find((r) => r.txId !== txId && r.state !== 'committed');
      if (!rec && open) throw new HandoverError('handover_in_progress', 'Another handover is in progress', { txId: open.txId });
      if (rec) return rec;
      const owner = contentSyncOwnerState(id.scope);
      if (opts.expectedOwnerRevision !== undefined && opts.expectedOwnerRevision !== owner.revision) {
        throw new HandoverError('owner_revision_conflict', 'Owner revision changed', { ownerRevision: owner.revision });
      }
      const t = now();
      return save(id.scope, file, { version: 1, txId, account: id.account, state: 'intent', trackedFlip: true,
        expectedOwnerRevision: opts.expectedOwnerRevision ?? null, ownerRevisionBefore: owner.revision, createdAt: t, updatedAt: t }, t);
    });
    let rec = openIntent();
    if (rec.state === 'intent') {
      await markHumanLibrary();
      rec = withMemoryDirectoryLock(agentsDir(), () => {
        const file = readFile(id.scope);
        const live = file.records[txId];
        const owner = contentSyncOwnerState(id.scope);
        if (!live || live.createdAt !== rec.createdAt || live.ownerRevisionBefore !== rec.ownerRevisionBefore) {
          throw new HandoverError('owner_revision_conflict', 'Handover intent changed', { ownerRevision: owner.revision });
        }
        if (live.state !== 'intent') return live;
        const fence = readHumanCutoverFence(id.scope);
        const recovered = fence?.txId === txId && fence.mode === 'flip';
        if (!claimHumanCutover(id.scope, live.ownerRevisionBefore, { txId, mode: 'flip' })) {
          // Only a tracked, unflipped intent is safe to drop. The host reopens it after a fresh owner read.
          if (live.trackedFlip && !recovered) {
            delete file.records[txId];
            atomicSyncWrite(agentsDir(), recordFile(id.scope), JSON.stringify(file, null, 2));
          }
          throw new HandoverError('owner_revision_conflict', 'Owner revision changed before the flip', { ownerRevision: owner.revision });
        }
        return save(id.scope, file, { ...live, state: 'owner-flipped',
          flip: { at: now(), ownerRevision: contentSyncOwnerState(id.scope).revision, ...(recovered ? { recovered: true as const } : {}) } }, now());
      });
    }
    return drainLocked(id, rec, opts.waitMs, now);
  });
}

async function drainLocked(id: HandoverIdentity, rec: HandoverRecord, waitMs: number, now: () => number): Promise<HandoverRecord> {
  if (rec.state === 'drained' || rec.state === 'committed') return rec;
  if (!contentSyncOwnerState(id.scope).human) throw new HandoverError('owner_changed', 'Human owner bit changed during the handover');
  const { drained, uncertain: memory } = await drainHumanSync(id.scope, waitMs);
  const risk = collectHumanRisk(id.scope, id.settingsKey, memory);
  return withMemoryDirectoryLock(agentsDir(), () => {
    const file = readFile(id.scope);
    const live = file.records[rec.txId];
    if (!live || !contentSyncOwnerState(id.scope).human) throw new HandoverError('owner_changed', 'Human owner changed while draining');
    if (live.state === 'drained' || live.state === 'committed') return live;
    const t = now();
    return save(id.scope, file, { ...live, state: drained ? 'drained' : 'drain-unconfirmed',
      drain: { at: t, attempts: (live.drain?.attempts ?? 0) + 1, drained, uncertain: unionRisk(live.drain?.uncertain ?? [], risk) } }, t);
  });
}

/** Release can certify a drain only while the existing owner bit already fences legacy Human writes. */
export function drainHumanForRelease(id: HandoverIdentity, txId: string, expectedOwnerRevision: number, waitMs: number) {
  return serialized(id.scope, async () => {
    if (!claimHumanCutover(id.scope, expectedOwnerRevision, { txId, mode: 'release' })) {
      const owner = contentSyncOwnerState(id.scope);
      throw new HandoverError(owner.revision !== expectedOwnerRevision ? 'owner_revision_conflict' : 'owner_changed',
        'Human writes are not fenced for release', { ownerRevision: owner.revision });
    }
    const { drained, uncertain } = await drainHumanSync(id.scope, waitMs);
    const fence = readHumanCutoverFence(id.scope);
    if (fence?.mode !== 'release' || fence.txId !== txId) throw new HandoverError('owner_changed', 'Human release fence changed');
    return { drained, risk: collectHumanRisk(id.scope, id.settingsKey, uncertain) };
  });
}

/** Record the host's committed Human generation (the bump). Refused unless the drain is durably confirmed. */
export function commitHumanHandover(id: HandoverIdentity, txId: string, generation: number, now: () => number = Date.now): Promise<HandoverRecord> {
  return serialized(id.scope, async () => withMemoryDirectoryLock(agentsDir(), () => {
    const file = readFile(id.scope);
    const rec = file.records[txId];
    if (!rec) throw new HandoverError('not_found', 'Unknown handover');
    if (rec.account !== id.account) throw new HandoverError('account_changed', 'Handover belongs to another account');
    if (rec.state === 'committed') {
      if (rec.bump?.generation !== generation) throw new HandoverError('generation_conflict', 'Handover already committed with another generation', { generation: rec.bump?.generation });
      return rec;
    }
    if (rec.state !== 'drained') throw new HandoverError('not_drained', 'Handover drain is not confirmed', { state: rec.state });
    if (!contentSyncOwnerState(id.scope).human) throw new HandoverError('owner_changed', 'Human owner bit changed during the handover');
    const t = now();
    return save(id.scope, file, { ...rec, state: 'committed', bump: { at: t, generation } }, t);
  }));
}

/** Strict read of the durable record plus the live owner state and live risk list. */
export async function readHumanHandover(id: HandoverIdentity, txId: string): Promise<{ handover: HandoverRecord; owner: ReturnType<typeof contentSyncOwnerState>; risk: RiskTicket[] }> {
  return serialized(id.scope, async () => {
    const rec = readFile(id.scope).records[txId];
    if (!rec) throw new HandoverError('not_found', 'Unknown handover');
    if (rec.account !== id.account) throw new HandoverError('account_changed', 'Handover belongs to another account');
    const { uncertain } = await drainHumanSync(id.scope, 0);
    return { handover: rec, owner: contentSyncOwnerState(id.scope), risk: collectHumanRisk(id.scope, id.settingsKey, uncertain) };
  });
}
