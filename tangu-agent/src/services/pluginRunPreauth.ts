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
 * - Two levels: a run started with `preauthorizeOwnTools: 'all'` asks for the 'all' level, which also skips the
 *   owner's confirmRequired asks (sending, deleting, payments, passwords). It needs its own consent card and its own
 *   record (`level: 'all'` on the grant; a standard grant has no level field, so older engines still read a file of
 *   standard grants; once any grant carries the level, older engines read the whole file as unknown = not granted). The
 *   'all' level includes the standard one; a run that asked only for the standard level never gets more than that.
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

/** 'granted-all' = consent at the 'all' level (includes the standard one). */
export type PreauthConsent = 'granted' | 'granted-all' | 'none' | 'unknown';
export type PreauthLevel = 'standard' | 'all';
export interface PreauthGrant { userId: string; pluginId: string; grantedAt: string; recordVersion: 1; level?: 'all' }
interface Store { version: 1; grants: PreauthGrant[] }
type Read = { ok: true; store: Store } | { ok: false; error: string };

const filePath = (): string => path.join(tanguHome(), FILE);
const GRANT_KEYS = ['userId', 'pluginId', 'grantedAt', 'recordVersion', 'level'];

function validGrant(g: any): g is PreauthGrant {
  return !!g && typeof g === 'object' && !Array.isArray(g)
    && Object.keys(g).every((k) => GRANT_KEYS.includes(k))
    && typeof g.userId === 'string' && !!g.userId
    && typeof g.pluginId === 'string' && !!g.pluginId
    && typeof g.grantedAt === 'string' && !Number.isNaN(Date.parse(g.grantedAt))
    && g.recordVersion === RECORD_VERSION
    && (!('level' in g) || g.level === 'all');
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
    return { ok: true, store: { version: 1, grants: j.grants.map((g: PreauthGrant) => ({ userId: g.userId, pluginId: g.pluginId, grantedAt: g.grantedAt, recordVersion: 1, ...(g.level === 'all' ? { level: 'all' } : {}) })) } };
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
/** Only the 'all' level was withdrawn in this process (the standard consent stays). */
const revokedAllPairs = new Set<string>();
const pairKey = (userId: string, pluginId: string): string => `${userId}\u0000${pluginId}`;

/** Consent for (user, plugin) was withdrawn in this process (revoke or plugin removed) and not given again since. */
export function preauthRevoked(userId: string, pluginId: string): boolean {
  return revokedPairs.has(pairKey(userId, pluginId)) || revokedPlugins.has(pluginId);
}

// approvals.ts settles open consent cards of the affected runs as declined (it imports this module, not the reverse).
let revokedListener: ((runIds: Set<string>, pluginId: string) => void) | undefined;
export function onPreauthRevoked(fn: (runIds: Set<string>, pluginId: string) => void): void { revokedListener = fn; }
function declineRuns(pluginId: string, match: (e: RunPreauth) => boolean, onlyAll = false): void {
  const ids = new Set<string>();
  for (const [runId, e] of runs) {
    if (e.owner !== pluginId || !match(e)) continue;
    if (onlyAll) e.allDeclined = true; else e.declined = true;
    ids.add(runId);
  }
  if (ids.size) try { revokedListener?.(ids, pluginId); } catch (e: any) { console.warn(`[plugin-preauth] could not close consent cards: ${e?.message || e}`); }
}

/** Has this user consented to pre-authorization for this plugin? Never throws. */
export function readPreauthConsent(userId: string, pluginId: string): PreauthConsent {
  if (!userId || !pluginId) return 'none';
  if (preauthRevoked(userId, pluginId)) return 'none';
  let r: Read;
  try { r = readStore(); } catch (e: any) { r = { ok: false, error: String(e?.message || e) }; }
  if (!r.ok) { console.warn(`[plugin-preauth] ${r.error}; treating consent as not given`); return 'unknown'; }
  const g = r.store.grants.find((x) => x.userId === userId && x.pluginId === pluginId);
  if (!g) return 'none';
  return g.level === 'all' && !revokedAllPairs.has(pairKey(userId, pluginId)) ? 'granted-all' : 'granted';
}

/** Record consent at a level ('all' includes the standard one; a standard grant never downgrades an 'all' one).
 *  Only the gate calls this, after the user approved the local-only consent card. Throws when it cannot write. */
export function recordPreauthConsent(userId: string, pluginId: string, level: PreauthLevel = 'standard', now: Date = new Date()): void {
  if (!userId || !pluginId) throw new Error('user and plugin are required');
  const all = level === 'all';
  const key = pairKey(userId, pluginId);
  update((store) => {
    // A plugin-wide removal this process could not write: drop every user's old grant for the plugin in this write,
    // so clearing the marker below revives nobody else's consent.
    const pluginGone = revokedPlugins.has(pluginId);
    const base = pluginGone ? store.grants.filter((g) => g.pluginId !== pluginId) : store.grants;
    const i = base.findIndex((g) => g.userId === userId && g.pluginId === pluginId);
    const cur = i >= 0 ? base[i] : undefined;
    // The level in effect right now (revocations this process could not write count). A standard approval never
    // produces or keeps a revoked 'all' level; it never downgrades a live one either.
    const liveAll = !!cur && cur.level === 'all' && !revokedPairs.has(key) && !revokedAllPairs.has(key);
    const wantAll = all || liveAll;
    const same = !!cur && !pluginGone && !revokedPairs.has(key) && (cur.level === 'all') === wantAll;
    if (same) return { result: undefined };
    const grant: PreauthGrant = { userId, pluginId, grantedAt: now.toISOString(), recordVersion: 1, ...(wantAll ? { level: 'all' as const } : {}) };
    const grants = i >= 0 ? base.map((g, k) => (k === i ? grant : g)) : [...base, grant];
    return { next: { version: 1, grants }, result: undefined };
  });
  // Cleared only once the record on disk matches.
  revokedPairs.delete(key);
  revokedPlugins.delete(pluginId);
  revokedAllPairs.delete(key);
}

/** Revoke one user's consent for a plugin (`level: 'all'`: only the 'all' level, the standard consent stays).
 *  Takes effect in this process even if the file cannot be rewritten;
 *  `persisted: false` = the record on disk could not be updated (it may come back after an engine restart). */
export function revokePreauthConsent(userId: string, pluginId: string, opts?: { level?: 'all' }): { persisted: boolean } {
  if (!userId || !pluginId) return { persisted: true };
  const onlyAll = opts?.level === 'all';
  if (onlyAll) revokedAllPairs.add(pairKey(userId, pluginId)); else revokedPairs.add(pairKey(userId, pluginId));
  declineRuns(pluginId, (e) => e.userId === userId && (!onlyAll || e.level === 'all'), onlyAll);
  try {
    update((store) => {
      const mine = (g: PreauthGrant): boolean => g.userId === userId && g.pluginId === pluginId;
      if (onlyAll) {
        if (!store.grants.some((g) => mine(g) && g.level === 'all')) return { result: undefined };
        const grants = store.grants.map((g) => (mine(g) ? { userId: g.userId, pluginId: g.pluginId, grantedAt: g.grantedAt, recordVersion: 1 as const } : g));
        return { next: { version: 1, grants }, result: undefined };
      }
      const rest = store.grants.filter((g) => !mine(g));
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
  /** The run asked for the 'all' level (`preauthorizeOwnTools: 'all'`); absent = standard. */
  level?: 'all';
  /** In-flight consent card for this run (one per run; parallel calls share it). */
  consentAsk?: Promise<boolean>;
  /** The user declined (or revoked) consent in this run, or it could not be saved: the rest of the run asks per call. */
  declined?: boolean;
  /** The one consent card of this run has settled (never asked twice in a run). */
  consentSettled?: boolean;
  /** The 'all' level was declined (or revoked) in this run: it keeps at most the standard level. */
  allDeclined?: boolean;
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

/** Effective consent for this run right now ('granted' only while the saved record reads granted).
 *  'granted-all' only for a run that asked for the 'all' level and has not declined it; otherwise an all-level
 *  record counts as 'granted'. */
export function runConsent(entry: RunPreauth): PreauthConsent {
  if (entry.declined) return 'none';
  if (preauthRevoked(entry.userId, entry.owner)) return 'none';
  const c = readPreauthConsent(entry.userId, entry.owner);
  if (c === 'granted-all' && (entry.level !== 'all' || entry.allDeclined)) return 'granted';
  return c;
}

/** Standard pre-authorization is in effect at this consent ('granted-all' includes it). */
export function consentGranted(c: PreauthConsent): boolean { return c === 'granted' || c === 'granted-all'; }

/** Card text for the consent prompt (English; desktop renders approval.preview.pluginPreauthConsent[All] when it has it). */
export function consentPreview(pluginId: string, level: PreauthLevel = 'standard'): { preview: string; previewI18n: { key: string; vars: Record<string, string> } } {
  if (level === 'all') return {
    preview: `Plugin "${pluginId}": allow ALL its computer actions to run without asking, in tasks this plugin starts.\n`
      + 'This includes sending messages, deleting, making payments and typing into password fields: it will do these without asking you. '
      + 'Other tools (shell commands, file writes, other plugins) keep your approval setting.',
    previewI18n: { key: 'approval.preview.pluginPreauthConsentAll', vars: { plugin: pluginId } },
  };
  return {
    preview: `Plugin "${pluginId}": allow its computer actions to run without asking each time, in tasks this plugin starts.\n`
      + 'Actions the plugin marks as needing confirmation (sending, deleting, payments, passwords) will still ask. '
      + 'Other tools (shell commands, file writes, other plugins) keep your approval setting.',
    previewI18n: { key: 'approval.preview.pluginPreauthConsent', vars: { plugin: pluginId } },
  };
}
