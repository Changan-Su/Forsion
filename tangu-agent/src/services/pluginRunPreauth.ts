/**
 * Scoped pre-authorization for plugin task runs.
 *
 * A plugin that starts a task run (plugins/runs.ts `start({ preauthorizeOwnTools: true })`) may ask that its own
 * `approval: 'command'` tools skip per-call approval in that one run. The request is only a request:
 * - It is registered here in memory by runId when the run is created and cleared when the run settles (also when it
 *   is cancelled while queued or refused before starting). An engine restart drops it (the run then asks per call as
 *   before). Nothing here is read from run input or agent_config, so a client cannot inject it and a reused task
 *   session does not inherit it. When the plugin is disabled its pre-authorized runs are stopped (endPluginPreauthRuns).
 * - Only the implementation the call is bound to counts, and only if it is the owner plugin's own tool declaring
 *   `approval: 'command'` and `confirmRequired` (approvals.preauthScope).
 * - It only takes effect while a user consent record for (userId, pluginId) exists. The record is written
 *   only after the user approves a local-only consent card that the plugin itself cannot approve; if it cannot be
 *   written the user has not consented (this run included).
 * - Read failure != empty: a consent file that exists but cannot be read or parsed (or has unknown fields)
 *   is "unknown" → not granted, and is never overwritten.
 *
 * The gate (approvals.gateToolCall) owns every other rule; this module only answers "is this run pre-authorized
 * for this tool right now" and stores the consent record.
 */
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { tanguHome } from '../core/tanguHome.js';
import { withConfigLock } from '../core/config.js';

const FILE = 'plugin-preauth-consent.json';
const RECORD_VERSION = 1;

export type PreauthConsent = 'granted' | 'none' | 'unknown';
export interface PreauthGrant { userId: string; pluginId: string; grantedAt: string; recordVersion: 1 }
interface Store { version: 1; grants: PreauthGrant[] }
type Read = { ok: true; store: Store } | { ok: false; error: string };

const filePath = (): string => path.join(tanguHome(), FILE);
const GRANT_KEYS = ['userId', 'pluginId', 'grantedAt', 'recordVersion'];

function validGrant(g: any): g is PreauthGrant {
  return !!g && typeof g === 'object' && !Array.isArray(g)
    && Object.keys(g).every((k) => GRANT_KEYS.includes(k))
    && typeof g.userId === 'string' && !!g.userId
    && typeof g.pluginId === 'string' && !!g.pluginId
    && typeof g.grantedAt === 'string' && !Number.isNaN(Date.parse(g.grantedAt))
    && g.recordVersion === RECORD_VERSION;
}

/** Missing file = no grants. Present but unreadable / dangling link / bad JSON / unknown version or fields = unknown. */
function readStore(): Read {
  const file = filePath();
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') {
      try { lstatSync(file); return { ok: false, error: `cannot read ${FILE}: it is a link to a missing file` }; } catch { /* really absent */ }
      return { ok: true, store: { version: 1, grants: [] } };
    }
    return { ok: false, error: `cannot read ${FILE}: ${e?.code || e?.message || e}` };
  }
  try {
    const j = JSON.parse(raw);
    const valid = j && typeof j === 'object' && !Array.isArray(j)
      && Object.keys(j).every((k) => k === 'version' || k === 'grants')
      && j.version === 1 && Array.isArray(j.grants) && j.grants.every(validGrant);
    if (!valid) return { ok: false, error: `${FILE} is not in the expected format` };
    return { ok: true, store: { version: 1, grants: j.grants.map((g: PreauthGrant) => ({ userId: g.userId, pluginId: g.pluginId, grantedAt: g.grantedAt, recordVersion: 1 })) } };
  } catch {
    return { ok: false, error: `${FILE} is not valid JSON` };
  }
}

/** Read-modify-write under the cross-process config lock. Throws (and writes nothing) when the file cannot be read. */
function update<T>(mutate: (store: Store) => { next?: Store; result: T }): T {
  const file = filePath();
  return withConfigLock(file, (stillMine) => {
    const r = readStore();
    if (!r.ok) throw new Error(r.error);
    const { next, result } = mutate(r.store);
    if (!next) return result;
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      if (!stillMine()) throw new Error(`${FILE} lock was taken over; nothing was written`);
      renameSync(tmp, file);
    } catch (e) { rmSync(tmp, { force: true }); throw e; }
    return result;
  });
}

// Revocation is always safe: if the file cannot be rewritten, this process still treats the consent as gone.
const revokedPairs = new Set<string>();
const revokedPlugins = new Set<string>();
const pairKey = (userId: string, pluginId: string): string => `${userId}\u0000${pluginId}`;

/** Consent for (user, plugin) was withdrawn in this process (revoke or plugin removed) and not given again since. */
export function preauthRevoked(userId: string, pluginId: string): boolean {
  return revokedPairs.has(pairKey(userId, pluginId)) || revokedPlugins.has(pluginId);
}

// approvals.ts settles open consent cards of the affected runs as declined (it imports this module, not the reverse).
let revokedListener: ((runIds: Set<string>, pluginId: string) => void) | undefined;
export function onPreauthRevoked(fn: (runIds: Set<string>, pluginId: string) => void): void { revokedListener = fn; }
function declineRuns(pluginId: string, match: (e: RunPreauth) => boolean): void {
  const ids = new Set<string>();
  for (const [runId, e] of runs) if (e.owner === pluginId && match(e)) { e.declined = true; ids.add(runId); }
  if (ids.size) try { revokedListener?.(ids, pluginId); } catch (e: any) { console.warn(`[plugin-preauth] could not close consent cards: ${e?.message || e}`); }
}

/** Has this user consented to pre-authorization for this plugin? Never throws. */
export function readPreauthConsent(userId: string, pluginId: string): PreauthConsent {
  if (!userId || !pluginId) return 'none';
  if (preauthRevoked(userId, pluginId)) return 'none';
  let r: Read;
  try { r = readStore(); } catch (e: any) { r = { ok: false, error: String(e?.message || e) }; }
  if (!r.ok) { console.warn(`[plugin-preauth] ${r.error}; treating consent as not given`); return 'unknown'; }
  return r.store.grants.some((g) => g.userId === userId && g.pluginId === pluginId) ? 'granted' : 'none';
}

/** Record consent. Only the gate calls this, after the user approved the local-only consent card. Throws when it cannot write. */
export function recordPreauthConsent(userId: string, pluginId: string, now: Date = new Date()): void {
  if (!userId || !pluginId) throw new Error('user and plugin are required');
  revokedPairs.delete(pairKey(userId, pluginId));
  revokedPlugins.delete(pluginId);
  update((store) => (store.grants.some((g) => g.userId === userId && g.pluginId === pluginId)
    ? { result: undefined }
    : { next: { version: 1, grants: [...store.grants, { userId, pluginId, grantedAt: now.toISOString(), recordVersion: 1 }] }, result: undefined }));
}

/** Revoke one user's consent for a plugin. Takes effect in this process even if the file cannot be rewritten;
 *  `persisted: false` = the record on disk could not be updated (it may come back after an engine restart). */
export function revokePreauthConsent(userId: string, pluginId: string): { persisted: boolean } {
  if (!userId || !pluginId) return { persisted: true };
  revokedPairs.add(pairKey(userId, pluginId));
  declineRuns(pluginId, (e) => e.userId === userId);
  try {
    update((store) => {
      const rest = store.grants.filter((g) => !(g.userId === userId && g.pluginId === pluginId));
      return rest.length === store.grants.length ? { result: undefined } : { next: { version: 1, grants: rest }, result: undefined };
    });
    return { persisted: true };
  } catch (e: any) {
    console.warn(`[plugin-preauth] could not rewrite ${FILE} while revoking: ${e?.message || e}`);
    return { persisted: false };
  }
}

/** Plugin uninstalled: drop every user's consent for it. */
export function clearPluginPreauthConsents(pluginId: string): void {
  if (!pluginId) return;
  revokedPlugins.add(pluginId);
  declineRuns(pluginId, () => true);
  try {
    update((store) => {
      const rest = store.grants.filter((g) => g.pluginId !== pluginId);
      return rest.length === store.grants.length ? { result: undefined } : { next: { version: 1, grants: rest }, result: undefined };
    });
  } catch (e: any) { console.warn(`[plugin-preauth] could not rewrite ${FILE} while clearing ${pluginId}: ${e?.message || e}`); }
}

// ── Per-run registry ──────────────────────────────────────────────────────────

export interface RunPreauth {
  owner: string;
  userId: string;
  sessionId: string;
  /** The owner plugin is still enabled. */
  alive: () => boolean;
  /** In-flight consent card for this run (one per run; parallel calls share it). */
  consentAsk?: Promise<boolean>;
  /** The user declined (or revoked) consent in this run, or it could not be saved: the rest of the run asks per call. */
  declined?: boolean;
  /** The one consent card of this run has settled (never asked twice in a run). */
  consentSettled?: boolean;
}
const runs = new Map<string, RunPreauth>();

export function registerRunPreauth(runId: string, entry: RunPreauth): void { runs.set(runId, entry); }
export function clearRunPreauth(runId: string): void { runs.delete(runId); }
export function runPreauth(runId: string): RunPreauth | undefined { return runs.get(runId); }

/** The plugin was disabled: drop its runs' registrations and return their ids (the caller stops them). */
export function endPluginPreauthRuns(pluginId: string): string[] {
  const ids: string[] = [];
  for (const [runId, e] of runs) if (e.owner === pluginId) { runs.delete(runId); ids.push(runId); }
  return ids;
}

/** Effective consent for this run right now ('granted' only while the saved record reads granted). */
export function runConsent(entry: RunPreauth): PreauthConsent {
  if (entry.declined) return 'none';
  if (preauthRevoked(entry.userId, entry.owner)) return 'none';
  return readPreauthConsent(entry.userId, entry.owner);
}

/** Card text for the consent prompt (English; desktop renders approval.preview.pluginPreauthConsent when it has it). */
export function consentPreview(pluginId: string): { preview: string; previewI18n: { key: string; vars: Record<string, string> } } {
  return {
    preview: `Plugin "${pluginId}": allow its computer actions to run without asking each time, in tasks this plugin starts.\n`
      + 'Actions the plugin marks as needing confirmation (sending, deleting, payments, passwords) will still ask. '
      + 'Other tools (shell commands, file writes, other plugins) keep your approval setting.',
    previewI18n: { key: 'approval.preview.pluginPreauthConsent', vars: { plugin: pluginId } },
  };
}
