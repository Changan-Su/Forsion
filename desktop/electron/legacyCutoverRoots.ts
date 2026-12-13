/**
 * Device-wide registry Q of roots reserved by a legacy cutover (G1). One file per device (dev and release split),
 * holding the roots of ALL accounts: a reserved root must not be driven by the old entry engine for any account.
 *
 * - Missing file = no reservations (null). Anything else that cannot be read or parsed throws
 *   `legacy-cutover-roots-unreadable`: callers treat that as unknown (fail closed), never as an empty list.
 * - Writes are tmp + fsync + rename, synchronous end to end (no await between read and rename).
 * - Overlap is judged on disk by pathRelation (parent / child / equal / realpath alias); 'unknown' counts as overlap.
 * - A row may carry the root's DirectoryIdentity (`identity`) and the owning transaction (`account`, `accountHash`, `deviceId`,
 *   `accountEpoch`): admission also refuses the same directory found under another path, and pending(account) can name a
 *   transaction whose handover record was never written.
 * - Forward compatible: unknown row keys (accountHash, deviceId, accountEpoch, rootIdentity, ...) and unknown top-level keys
 *   survive a read + rewrite unchanged.
 * - Leaf module: amadeus/settings imports it (config write admission), so it must not import settings back.
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync, type Stats } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { app } from 'electron'
import { isDevMode } from './forsionHome'
import { canonRoot } from './legacySyncOwnership'

/** Same shape and validation as Extend src/core/directoryIdentity.ts. */
export interface DirectoryIdentity { dev: number; ino: number; birthtimeMs?: number; volumeId?: string }
export interface LegacyCutoverOwner { account: string; accountHash: string; deviceId: string; accountEpoch: string }
export interface LegacyCutoverReservation extends Partial<LegacyCutoverOwner> { txId: string; root: string; identity?: DirectoryIdentity; [extra: string]: unknown }
export interface LegacyCutoverRoots { version: 1; revision: number; roots: LegacyCutoverReservation[]; [extra: string]: unknown }
export interface LegacyCutoverRootRequest { root: string; identity?: DirectoryIdentity }
export interface LegacyCutoverReserveOptions {
  owner?: LegacyCutoverOwner
  /** false: refuse a txId that has no row yet (an existing transaction still resumes). Default true. */
  allowNew?: boolean
}

const UNREADABLE = 'legacy-cutover-roots-unreadable'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const OWNER_KEYS = ['account', 'accountHash', 'deviceId', 'accountEpoch'] as const

export function validDirectoryIdentity(value: unknown): value is DirectoryIdentity {
  if (!value || typeof value !== 'object') return false
  const v = value as DirectoryIdentity
  return Number.isInteger(v.dev) && v.dev >= 0 && Number.isInteger(v.ino) && v.ino > 0
    && (v.birthtimeMs === undefined || Number.isFinite(v.birthtimeMs) && v.birthtimeMs > 0)
    && (v.volumeId === undefined || typeof v.volumeId === 'string' && v.volumeId.length > 0)
}

const pickIdentity = (v: DirectoryIdentity): DirectoryIdentity => ({
  dev: v.dev, ino: v.ino,
  ...(v.birthtimeMs !== undefined ? { birthtimeMs: v.birthtimeMs } : {}),
  ...(v.volumeId !== undefined ? { volumeId: v.volumeId } : {}),
})
const sameStoredIdentity = (a: DirectoryIdentity | undefined, b: DirectoryIdentity | undefined): boolean =>
  a === undefined || b === undefined ? a === b
    : a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs && a.volumeId === b.volumeId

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
    if (r.identity !== undefined && !validDirectoryIdentity(r.identity)) throw new Error(UNREADABLE)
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
 * Reserve roots for txId. Same txId + same roots, identities and (when given) owner = no-op (returns the stored record unchanged,
 * no write).
 * Same txId with anything different throws `legacy-cutover-tx-mismatch`. An unreadable Q throws (never overwritten).
 * `allowNew: false` refuses a txId with no row yet (`legacy-cutover-new-transactions-disabled`), before any write.
 */
export function reserveLegacyCutoverRoots(
  txId: string,
  roots: readonly (string | LegacyCutoverRootRequest)[],
  file: string = legacyCutoverRootsPath(),
  opts: LegacyCutoverReserveOptions = {},
): LegacyCutoverRoots {
  if (!UUID.test(txId)) throw new Error('legacy-cutover-invalid-tx')
  const requests = roots.map((r) => (typeof r === 'string' ? { root: r } : r))
  if (!requests.length || requests.some((r) => !r || typeof r.root !== 'string' || !path.isAbsolute(r.root))) throw new Error('legacy-cutover-invalid-root')
  const identities = new Map<string, DirectoryIdentity | undefined>()
  for (const r of requests) {
    if (r.identity !== undefined && !validDirectoryIdentity(r.identity)) throw new Error('legacy-cutover-invalid-root-identity')
    const root = canonRoot(r.root)
    const identity = r.identity === undefined ? undefined : pickIdentity(r.identity)
    if (identities.has(root) && !sameStoredIdentity(identities.get(root), identity)) throw new Error('legacy-cutover-invalid-root-identity')
    identities.set(root, identity)
  }
  const owner = opts.owner
  if (owner && OWNER_KEYS.some((k) => typeof owner[k] !== 'string' || !owner[k])) throw new Error('legacy-cutover-invalid-identity')
  const want = [...identities.keys()].sort()
  const cur = readLegacyCutoverRoots(file) ?? { version: 1 as const, revision: 0, roots: [] }
  const mine = cur.roots.filter((r) => r.txId === txId)
  if (mine.length) {
    const have = [...new Set(mine.map((r) => r.root))].sort()
    const sameRows = have.length === want.length && have.every((r, i) => r === want[i])
      && mine.every((r) => sameStoredIdentity(r.identity, identities.get(r.root)) && (!owner || OWNER_KEYS.every((k) => r[k] === owner[k])))
    if (sameRows) return cur
    throw new Error('legacy-cutover-tx-mismatch')
  }
  if (opts.allowNew === false) throw new Error('legacy-cutover-new-transactions-disabled')
  const rows = want.map((root): LegacyCutoverReservation => {
    const identity = identities.get(root)
    return { txId, root, ...(identity ? { identity } : {}), ...(owner ? { account: owner.account, accountHash: owner.accountHash, deviceId: owner.deviceId, accountEpoch: owner.accountEpoch } : {}) }
  })
  const next: LegacyCutoverRoots = { ...cur, version: 1, revision: cur.revision + 1, roots: [...cur.roots, ...rows] }
  writeLegacyCutoverRoots(file, next)
  return next
}

/** Could `current` be the directory a reservation recorded? Without a volume id the device number must match too.
 *  With one (dev numbers change across reboots and it cannot be read here) inode + birth time decide: a false hit only
 *  refuses a registration. */
function mayBeReservedDirectory(saved: DirectoryIdentity, current: { dev: number; ino: number; birthtimeMs: number }): boolean {
  return saved.ino === current.ino
    && (saved.birthtimeMs === undefined || saved.birthtimeMs === current.birthtimeMs)
    && (saved.volumeId !== undefined || saved.dev === current.dev)
}

/**
 * Is `root` (or a directory it sits in) a reserved directory by identity, whatever path it has now (moved, renamed, aliased)?
 * A root that does not exist has no identity to match. A stat failure other than "no entry" counts as a match (fail closed).
 */
export function sameReservedDirectory(root: string, reserved: readonly LegacyCutoverReservation[]): boolean {
  const saved = reserved.map((r) => r.identity).filter((v): v is DirectoryIdentity => v !== undefined)
  if (!saved.length) return false
  for (let cur = path.resolve(root); ; cur = path.dirname(cur)) {
    let st: Stats | undefined
    try { st = statSync(cur, { throwIfNoEntry: false }) } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return true
    }
    if (st && saved.some((id) => mayBeReservedDirectory(id, st))) return true
    if (path.dirname(cur) === cur) return false
  }
}

/** Lives in the Electron-free pathOverlap (contentSyncHost is bundled into the standalone Unit vault); re-exported here. */
export { overlapsReserved } from './pathOverlap'
