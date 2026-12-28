/**
 * Durable tickets for legacy human/ write requests (cutover §C5, G1).
 *
 * Every write request the legacy channel sends for human/ (push / delete) gets a ticket persisted *before* the request leaves;
 * the ticket is settled only after the sync shadow has been persisted reflecting that path. A crash or a lost reply therefore
 * leaves the ticket on disk, and a later handover re-reads it instead of guessing from generations or an empty in-memory set.
 *
 * Ledger file: agents/.human-write-tickets-<scope>.json (engine-private dotfile, never synced or listed as an agent).
 * - absent  = no ticket-capable engine has run a human/ round for this account yet (handover widens the risk if a shadow exists);
 * - `incomplete:true` = an earlier ledger was unreadable and was set aside; tickets may be missing, handover widens the risk.
 * A failed read is never treated as an empty ledger: readers throw, writers set the broken file aside and mark the new one incomplete.
 */
import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { agentsDir } from '../core/tanguHome.js';
import { assertSyncPath, atomicSyncWrite, readSyncBytes } from './agentSyncPaths.js';

export type HumanWriteOp = 'put' | 'delete';
export interface HumanWriteTicket { id: string; path: string; op: HumanWriteOp; issuedAt: number }
export interface HumanWriteLedger { version: 1; createdAt: number; incomplete?: true; tickets: HumanWriteTicket[] }

const SCOPE = /^[a-f0-9]{64}$/;
const ledgerFile = (scope: string): string => {
  if (!SCOPE.test(scope)) throw new Error('invalid cloud account scope');
  return assertSyncPath(agentsDir(), join(agentsDir(), `.human-write-tickets-${scope}.json`));
};

function parseLedger(bytes: Buffer): HumanWriteLedger {
  const data = JSON.parse(bytes.toString('utf8')) as Partial<HumanWriteLedger> | null;
  if (!data || typeof data !== 'object' || data.version !== 1 || typeof data.createdAt !== 'number' || !Array.isArray(data.tickets)) throw new Error('human write ticket ledger is malformed');
  if (data.incomplete !== undefined && data.incomplete !== true) throw new Error('human write ticket ledger is malformed');
  for (const t of data.tickets as unknown[]) {
    const x = t as Partial<HumanWriteTicket> | null;
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || typeof x.path !== 'string' || !x.path.startsWith('human/') || (x.op !== 'put' && x.op !== 'delete') || typeof x.issuedAt !== 'number') throw new Error('human write ticket ledger is malformed');
  }
  return data as HumanWriteLedger;
}

/** Strict read: null = no ledger file; unreadable / malformed throws (never "no tickets"). */
export function readHumanWriteLedger(scope: string): HumanWriteLedger | null {
  const raw = readSyncBytes(agentsDir(), ledgerFile(scope));
  if (raw === null) return null;
  if (!raw.length) throw new Error('human write ticket ledger is empty');
  return parseLedger(raw);
}

function write(scope: string, ledger: HumanWriteLedger): void {
  atomicSyncWrite(agentsDir(), ledgerFile(scope), JSON.stringify(ledger, null, 2));
}

/** For writers: a broken ledger is moved aside (kept for inspection) and replaced by an `incomplete` one, so the legacy channel keeps
 *  working while every later handover still widens its risk. Moving it aside failing throws: then no request may leave. */
function loadForWrite(scope: string, now: number): HumanWriteLedger {
  try {
    return readHumanWriteLedger(scope) ?? { version: 1, createdAt: now, tickets: [] };
  } catch (e) {
    const file = ledgerFile(scope);
    renameSync(file, `${file}.unreadable-${now}-${randomUUID().slice(0, 8)}`);
    console.warn('[human write tickets] ledger unreadable, set aside and restarted as incomplete:', e instanceof Error ? e.message : String(e));
    return { version: 1, createdAt: now, incomplete: true, tickets: [] };
  }
}

/** Called at the start of a human/ round, before any request: from now on this account's writes are ticketed. A new ledger starts
 *  `incomplete` (an older engine may have sent unticketed writes); only a clean full round clears that (markHumanWriteLedgerComplete). */
export function ensureHumanWriteLedger(scope: string, now = Date.now()): void {
  let existing: HumanWriteLedger | null;
  try { existing = readHumanWriteLedger(scope); } catch { write(scope, loadForWrite(scope, now)); return; }
  if (!existing) write(scope, { version: 1, createdAt: now, incomplete: true, tickets: [] });
}

/** A human/ round (and the Settings partition, if any) reconciled every path without a per-file failure: earlier unticketed writes
 *  are now reflected in the shadows, so the ticket trail is complete from here on. */
export function markHumanWriteLedgerComplete(scope: string): void {
  const ledger = readHumanWriteLedger(scope);
  if (!ledger?.incomplete) return;
  delete ledger.incomplete;
  write(scope, ledger);
}

/** Persist a ticket before the request leaves. Throws when it cannot be persisted: the caller must not send the request. */
export function issueHumanWriteTicket(scope: string, path: string, op: HumanWriteOp, now = Date.now()): string {
  if (!path.startsWith('human/')) throw new Error('human write ticket path must be under human/');
  const ledger = loadForWrite(scope, now);
  const id = randomUUID();
  ledger.tickets.push({ id, path, op, issuedAt: now });
  write(scope, ledger);
  return id;
}

/** Settle every ticket on `path` once the shadow persisted a settled state for it. A failure only leaves tickets open (wider risk). */
export function settleHumanWriteTickets(scope: string, path: string): void {
  try {
    const ledger = readHumanWriteLedger(scope);
    if (!ledger || !ledger.tickets.some((t) => t.path === path)) return;
    ledger.tickets = ledger.tickets.filter((t) => t.path !== path);
    write(scope, ledger);
  } catch (e) {
    console.warn('[human write tickets] could not settle tickets; they stay open:', e instanceof Error ? e.message : String(e));
  }
}
