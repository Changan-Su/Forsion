/**
 * Device-wide registry Q of roots reserved by a legacy cutover (G1). One file per device (dev and release split),
 * holding the roots of ALL accounts: a reserved root must not be driven by the old entry engine for any account.
 *
 * - Missing file = no reservations (null). Anything else that cannot be read or parsed throws
 *   `legacy-cutover-roots-unreadable`: callers treat that as unknown (fail closed), never as an empty list.
 * - Writes are tmp + fsync + rename, synchronous end to end (no await between read and rename).
 * - Overlap is judged on disk by pathRelation (parent / child / equal / realpath alias); 'unknown' counts as overlap.
 * - Forward compatible: unknown row keys (accountHash, deviceId, accountEpoch, rootIdentity, ...) and unknown top-level keys
 *   survive a read + rewrite unchanged.
 * - Leaf module: amadeus/settings imports it (config write admission), so it must not import settings back.
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { app } from 'electron'
import { isDevMode } from './forsionHome'
import { canonRoot } from './legacySyncOwnership'
import { pathRelation } from './pathOverlap'

export interface LegacyCutoverReservation { txId: string; root: string; [extra: string]: unknown }
export interface LegacyCutoverRoots { version: 1; revision: number; roots: LegacyCutoverReservation[]; [extra: string]: unknown }

const UNREADABLE = 'legacy-cutover-roots-unreadable'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Beside the Amadeus config: same directory as amadeus/settings configFile() (userData). Not imported from settings (cycle). */
export function legacyCutoverRootsPath(): string {
  return path.join(app.getPath('userData'), isDevMode() ? 'legacy-cutover.dev' : 'legacy-cutover', 'roots.json')
}

/** Strict parse; any deviation throws (fail closed). */
export function parseLegacyCutoverRoots(raw: string): LegacyCutoverRoots {
  let v: unknown
  try { v = JSON.parse(raw) } catch { throw new Error(UNREADABLE) }
  if (!isRecord(v) || v.version !== 1 || !Number.isSafeInteger(v.revision) || (v.revision as number) < 0 || !Array.isArray(v.roots)) throw new Error(UNREADABLE)
  const roots = v.roots.map((r): LegacyCutoverReservation => {
    if (!isRecord(r) || typeof r.txId !== 'string' || !UUID.test(r.txId) || typeof r.root !== 'string' || !path.isAbsolute(r.root)) throw new Error(UNREADABLE)
    return { ...r, txId: r.txId, root: r.root }
  })
  return { ...v, version: 1, revision: v.revision as number, roots }
}

/** null = no Q file (no reservations). Unreadable / corrupt / dangling link = throws. */
export function readLegacyCutoverRoots(file: string = legacyCutoverRootsPath()): LegacyCutoverRoots | null {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      let entry: unknown
      try { entry = lstatSync(file, { throwIfNoEntry: false }) } catch { throw new Error(UNREADABLE) }
      if (!entry) return null // readFile reports ENOENT for a dangling link too: an existing entry is not "no file"
    }
    throw new Error(UNREADABLE)
  }
  return parseLegacyCutoverRoots(raw)
}

function writeLegacyCutoverRoots(file: string, next: LegacyCutoverRoots): void {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeSync(fd, JSON.stringify(next, null, 2))
    fsyncSync(fd)
  } catch (e) {
    closeSync(fd)
    try { unlinkSync(tmp) } catch { /* best effort */ }
    throw e
  }
  closeSync(fd)
  try { renameSync(tmp, file) } catch (e) {
    try { unlinkSync(tmp) } catch { /* best effort */ }
    throw e
  }
  try { const d = openSync(dir, 'r'); try { fsyncSync(d) } finally { closeSync(d) } } catch { /* directory fsync unsupported (Windows) */ }
}

/**
 * Reserve roots for txId. Same txId + same root set = no-op (returns the stored record unchanged, no write).
 * Same txId with a different root set throws `legacy-cutover-tx-mismatch`. An unreadable Q throws (never overwritten).
 */
export function reserveLegacyCutoverRoots(txId: string, roots: readonly string[], file: string = legacyCutoverRootsPath()): LegacyCutoverRoots {
  if (!UUID.test(txId)) throw new Error('legacy-cutover-invalid-tx')
  if (!roots.length || roots.some((r) => typeof r !== 'string' || !path.isAbsolute(r))) throw new Error('legacy-cutover-invalid-root')
  const want = [...new Set(roots.map(canonRoot))].sort()
  const cur = readLegacyCutoverRoots(file) ?? { version: 1 as const, revision: 0, roots: [] }
  const mine = cur.roots.filter((r) => r.txId === txId)
  if (mine.length) {
    const have = [...new Set(mine.map((r) => r.root))].sort()
    if (have.length === want.length && have.every((r, i) => r === want[i])) return cur
    throw new Error('legacy-cutover-tx-mismatch')
  }
  const next: LegacyCutoverRoots = { ...cur, version: 1, revision: cur.revision + 1, roots: [...cur.roots, ...want.map((root) => ({ txId, root }))] }
  writeLegacyCutoverRoots(file, next)
  return next
}

/** Does root touch any reserved root (equal / inside / contains / alias)? 'unknown' counts as overlap. */
export function overlapsReserved(root: string, reserved: readonly string[]): boolean {
  return reserved.some((r) => pathRelation(root, r) !== 'none')
}
