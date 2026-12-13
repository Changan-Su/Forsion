/**
 * G1 legacy cutover host: the Genesis side of the human/ handover for one cutover transaction (txId).
 *
 * - reserve / begin: reserve the transaction's roots in registry Q (origin.root + cutover.initial.root), persist a durable
 *   handover record beside Q (`handover/<txId>.json`, tmp + fsync + rename), then (begin) ask Tangu to flip the owner bit
 *   (POST /agent/sync/human-handover {txId, waitMs: 0}).
 *   Q rows carry the root DirectoryIdentity and the transaction owner. Without allowNewTransactions === true a txId that has
 *   neither a record nor a Q row is refused before any write; an existing transaction resumes.
 * - pending(account): every transaction of the account in a record or in Q (a Q row without a record = crash window) that
 *   is not committed or released. Anything it cannot attribute throws (the caller fences the account).
 * - ownerRevision: read() asks Tangu for the account's live owner revision (null = unknown). begin forwards
 *   expectedOwnerRevision, keeps it in the record and sends it on every handover call; Tangu compares it atomically when it
 *   opens the intent and a mismatch throws `owner-revision-mismatch`. When Tangu confirms it holds no record, the host
 *   record goes back to 'reserved' so the caller can read a fresh revision and begin again.
 * - engine(): 'local' | 'external' (unknown = external). begin / drain / commit read it live and refuse an
 *   external engine (no offline handover yet).
 * - drain: re-call the same route until Tangu reports drained; each answer is persisted. `uncertain` / `widened` are kept
 *   verbatim (widened:true = all of human/ is at risk).
 * - commit: refused unless the record says drained. One config write (settings.commitLegacyCutoverOwnership) bumps the
 *   human generation, writes mirror:'off' explicitly and the cutoverTxId marker; then Tangu /commit with that generation.
 *   A retry answers from the marker (same generation), so a crash between the config write and the record update resumes.
 * - release: a durable release-mode intent uses a dedicated drain-only engine endpoint. It writes a config marker and
 *   preserves the legacy masks before clearing the legacy ledger's owned bit. Human ownership and generation stay put.
 * - exitProof: built from the raw disk (readSyncOwnershipDisk), never from ownership.get(). receiptHash binds only this
 *   transaction's durable evidence (record, its own Q rows, this account's ownership digest, the ownership answer), so the
 *   same evidence gives the same hash after a restart. current() is synchronous and rechecks live: host revision, config
 *   publish revision, the raw ownership, the record, this transaction's Q rows and (unclaimed) the .owned claim.
 *
 * Fail closed throughout: a missing / unreadable record, Q or config is an error, never an empty result.
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import {
  legacyCutoverRootsPath, readLegacyCutoverRoots, reserveLegacyCutoverRoots, type DirectoryIdentity, type LegacyCutoverRootRequest,
} from './legacyCutoverRoots'
import { canonRoot, contentSyncOwnedStrict, legacyContentStatePath } from './legacySyncOwnership'
import { publishSyncRootConfig, syncRootRevision } from './syncRootAdmission'
import { commitLegacyCutoverOwnership, currentCloudAccountId, markLegacyCutoverRelease, readSyncOwnershipDisk, readSyncOwnershipDiskNow, type SyncOwnershipDisk } from './amadeus/settings'

// ---- ExitProof shape: must match Extend src/desktop/sync/cutoverArchive.ts (ExitPermit / ExitProof) ----
export interface TransactionIdentity {
  txId: string
  accountHash: string
  deviceId: string
  accountEpoch: string
}
export interface ExitPermit extends TransactionIdentity {
  hostRevision: number
  receiptHash: string
}
export interface ExitProof extends ExitPermit {
  current(): ExitPermit | null
  writersStopped: true
  ownership: 'unclaimed' | 'release-settled' | {
    drained: true
    owner: 'content'
    disk: { human: 'content'; mirror: 'off'; humanGeneration: number }
    committedGeneration: number
    masksPreserved: true
  }
}

/** Injected Tangu engine caller (local engine HTTP). Resolve with the HTTP status and parsed JSON body; reject on transport failure. */
export type TanguCaller = (req: { method: 'POST' | 'GET'; path: string; body?: unknown; timeoutMs?: number }) => Promise<{ status: number; body: unknown }>

/** What begin needs besides txId / account: the rest of the transaction identity and the roots to reserve. */
export interface LegacyCutoverBeginInput {
  accountHash: string
  deviceId: string
  accountEpoch: string
  origin: { root?: string; rootIdentity?: DirectoryIdentity }
  cutover?: { initial?: { root?: string; rootIdentity?: DirectoryIdentity } }
  /** From read().ownerRevision. Tangu refuses the flip when the live owner revision differs (`owner-revision-mismatch`). */
  expectedOwnerRevision?: number
  mode?: 'release'
}

export type LegacyCutoverState = 'reserved' | 'begun' | 'drain-unconfirmed' | 'drained' | 'committed' | 'released'
export interface LegacyCutoverRecord {
  version: 1
  identity: TransactionIdentity
  account: string
  /** Canonical roots reserved in Q for this txId (sorted). */
  roots: string[]
  state: LegacyCutoverState
  /** Last Tangu handover state as reported (intent | owner-flipped | drain-unconfirmed | drained | committed). */
  engineState?: string
  /** Verbatim from Tangu. widened:true ⇒ contains 'human/' (whole human/ at risk; never compare exact paths). */
  uncertain: string[]
  widened: boolean
  drainAttempts: number
  /** Raw disk humanGeneration (0 = none) observed when Tangu reported drained: the commit CAS base. */
  expectedGeneration?: number
  committedGeneration?: number
  /** Forwarded to Tangu on every handover call of this transaction. */
  expectedOwnerRevision?: number
  mode?: 'release'
  /** Hash of the exact legacy ledger with owned:false, also valid after Extend archives the file. */
  releaseLedgerHash?: string
  updatedAt: string
}

export type LegacyCutoverEngine = 'local' | 'external'

export interface LegacyCutoverHostOptions {
  call: TanguCaller
  /** Registry Q file; the handover records live beside it in `handover/`. */
  rootsFile?: string
  /** Only === true lets reserve / begin open a txId that has no record and no Q row yet. */
  allowNewTransactions?: boolean
  /** Current engine shape (desktop: managed = local). Absent = local. A failed read counts as external. */
  engine?: () => LegacyCutoverEngine
  /** When writing L, recheck the durable engine fence under the owner file lock. */
  releaseFence?(account: string, txId: string, commit?: () => void): boolean
  /** Engine waitMs per drain call (Tangu caps it at 120 s). */
  drainWaitMs?: number
  /** Drain calls before giving up with state drain-unconfirmed (the record stays resumable). */
  maxDrainAttempts?: number
  now?: () => Date
}

export interface LegacyCutoverHost {
  reserve(txId: string, account: string, input: LegacyCutoverBeginInput): Promise<LegacyCutoverRecord>
  begin(txId: string, account: string, input: LegacyCutoverBeginInput): Promise<LegacyCutoverRecord>
  /** Unsettled transactions of the account, from the records and from Q rows without a record. Sorted by txId. */
  pending(account: string): Promise<TransactionIdentity[]>
  drain(txId: string): Promise<LegacyCutoverRecord>
  commit(txId: string): Promise<number>
  release(txId: string): Promise<LegacyCutoverRecord>
  read(txId: string): Promise<{ record: LegacyCutoverRecord; disk: SyncOwnershipDisk; ownerRevision: number | null }>
  exitProof(txId: string): Promise<ExitProof>
  /** In-memory host revision: bumped on every Q, record or config change made through this host. */
  revision(): number
  /** Current engine shape; unknown is external. */
  engine(): LegacyCutoverEngine
}

export const LEGACY_CUTOVER_DRAIN_WAIT_MS = 30_000
export const OWNER_REVISION_MISMATCH = 'owner-revision-mismatch'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX64 = /^[0-9a-f]{64}$/
const STATES: readonly LegacyCutoverState[] = ['reserved', 'begun', 'drain-unconfirmed', 'drained', 'committed', 'released']
const ENGINE_STATES = ['intent', 'owner-flipped', 'drain-unconfirmed', 'drained', 'committed']
const RECORD_UNREADABLE = 'legacy-cutover-record-unreadable'
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')
const isCounter = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const sameIdentity = (a: TransactionIdentity, b: TransactionIdentity) =>
  a.txId === b.txId && a.accountHash === b.accountHash && a.deviceId === b.deviceId && a.accountEpoch === b.accountEpoch

const stableJson = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v ?? null)
}

function parseRecord(raw: string, txId: string): LegacyCutoverRecord {
  let v: unknown
  try { v = JSON.parse(raw) } catch { throw new Error(RECORD_UNREADABLE) }
  if (!isRecord(v) || v.version !== 1 || !isRecord(v.identity) || typeof v.account !== 'string' || !v.account
    || !isStrArr(v.roots) || !v.roots.length || !STATES.includes(v.state as LegacyCutoverState)
    || !isStrArr(v.uncertain) || typeof v.widened !== 'boolean' || !Number.isSafeInteger(v.drainAttempts)) throw new Error(RECORD_UNREADABLE)
  const id = v.identity
  if (id.txId !== txId || typeof id.accountHash !== 'string' || typeof id.deviceId !== 'string' || typeof id.accountEpoch !== 'string') throw new Error(RECORD_UNREADABLE)
  for (const k of ['expectedGeneration', 'committedGeneration', 'expectedOwnerRevision'] as const) {
    if (v[k] !== undefined && (!Number.isSafeInteger(v[k]) || (v[k] as number) < 0)) throw new Error(RECORD_UNREADABLE)
  }
  if (v.state === 'committed' && !((v.committedGeneration as number) >= 1)) throw new Error(RECORD_UNREADABLE)
  if (v.mode !== undefined && (v.mode !== 'release' || v.state === 'committed' || v.expectedGeneration !== undefined
    || v.committedGeneration !== undefined || v.expectedOwnerRevision === undefined)) throw new Error(RECORD_UNREADABLE)
  if (v.releaseLedgerHash !== undefined && (v.mode !== 'release' || typeof v.releaseLedgerHash !== 'string' || !HEX64.test(v.releaseLedgerHash))) {
    throw new Error(RECORD_UNREADABLE)
  }
  if (v.state === 'released' && v.releaseLedgerHash === undefined) throw new Error(RECORD_UNREADABLE)
  if (v.state === 'drained' && v.mode !== 'release' && v.expectedGeneration === undefined) throw new Error(RECORD_UNREADABLE)
  return v as unknown as LegacyCutoverRecord
}

function atomicWrite(file: string, data: string): void {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeSync(fd, data)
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

/** Roots the transaction reserves: origin.root and cutover.initial.root (canonical, deduped, sorted). */
export function legacyCutoverTxRoots(input: LegacyCutoverBeginInput): string[] {
  return [...new Set(legacyCutoverRootRequests(input).map((r) => canonRoot(r.root)))].sort()
}

/** origin and cutover.initial as Q requests, each with its root identity when given. */
function legacyCutoverRootRequests(input: LegacyCutoverBeginInput): LegacyCutoverRootRequest[] {
  const raw = [input?.origin, input?.cutover?.initial].filter((r) => r?.root !== undefined) as Array<{ root: unknown; rootIdentity?: DirectoryIdentity }>
  if (!raw.length || raw.some((r) => typeof r.root !== 'string' || !path.isAbsolute(r.root))) throw new Error('legacy-cutover-invalid-root')
  return raw.map((r) => ({ root: r.root as string, ...(r.rootIdentity !== undefined ? { identity: r.rootIdentity } : {}) }))
}

function releaseLedger(file: string): { owned: boolean; released: string; hash: string } | null {
  try {
    const entry = lstatSync(file, { throwIfNoEntry: false })
    if (!entry) return null
    if (!entry.isFile()) throw new Error()
    const raw = readFileSync(file, 'utf8')
    const data: unknown = JSON.parse(raw)
    // Extend archives only the exact frozen ledger with this one field changed.
    if (!isRecord(data) || typeof data.owned !== 'boolean' || JSON.stringify(data) !== raw) throw new Error()
    const released = JSON.stringify({ ...data, owned: false })
    return { owned: data.owned, released, hash: createHash('sha256').update(released).digest('hex') }
  } catch { throw new Error('legacy-cutover-release-ledger-unreadable') }
}

interface EngineAnswer { state: string; drained: boolean; uncertain: string[]; widened: boolean }

function parseEngineAnswer(res: { status: number; body: unknown }, txId: string): EngineAnswer {
  const b = res.body
  if (res.status !== 200) {
    const code = isRecord(b) ? String(b.detail ?? b.error ?? '') : ''
    if (res.status === 409 && code === 'owner_revision_conflict') throw new Error(OWNER_REVISION_MISMATCH)
    throw new Error(`legacy-cutover-engine-${res.status}${code ? `:${code}` : ''}`)
  }
  if (!isRecord(b) || b.ok !== true || b.txId !== txId || !ENGINE_STATES.includes(b.state as string) || typeof b.drained !== 'boolean'
    || !isStrArr(b.uncertain) || typeof b.widened !== 'boolean') throw new Error('legacy-cutover-engine-malformed')
  // Contract: widened ⇒ 'human/' is in uncertain. A widened answer without it is not trusted.
  if (b.widened && !b.uncertain.includes('human/')) throw new Error('legacy-cutover-engine-malformed')
  if (b.drained !== (b.state === 'drained' || b.state === 'committed')) throw new Error('legacy-cutover-engine-malformed')
  return { state: b.state as string, drained: b.drained, uncertain: [...b.uncertain], widened: b.widened }
}

export function createLegacyCutoverHost(opts: LegacyCutoverHostOptions): LegacyCutoverHost {
  const rootsFile = () => opts.rootsFile ?? legacyCutoverRootsPath()
  const recordFile = (txId: string) => {
    if (typeof txId !== 'string' || !UUID.test(txId)) throw new Error('legacy-cutover-invalid-tx')
    return path.join(path.dirname(rootsFile()), 'handover', `${txId.toLowerCase()}.json`)
  }
  const now = () => (opts.now?.() ?? new Date()).toISOString()
  let revision = 0
  let publishing = 0
  const chains = new Map<string, Promise<unknown>>()
  const engineMode = (): LegacyCutoverEngine => {
    if (!opts.engine) return 'local'
    try { return opts.engine() === 'local' ? 'local' : 'external' } catch { return 'external' }
  }
  const requireLocalEngine = () => {
    if (engineMode() !== 'local') throw new Error('legacy-cutover-engine-external')
  }

  /** The account's live owner revision from Tangu. null = unknown (external engine, engine down, old engine, bad answer). */
  const liveOwnerRevision = async (account: string): Promise<number | null> => {
    if (engineMode() !== 'local') return null
    try {
      const res = await opts.call({ method: 'GET', path: `/agent/sync/content-owner/state?expectedAccount=${encodeURIComponent(account)}`, timeoutMs: 15_000 })
      const b = res.body
      return engineMode() === 'local' && res.status === 200 && isRecord(b) && b.ok === true && isCounter(b.revision) ? b.revision : null
    } catch { return null }
  }
  /** True only when Tangu answers that it holds no handover record for txId (the intent was never opened). */
  const engineHasNoRecord = async (rec: LegacyCutoverRecord): Promise<boolean> => {
    try {
      const res = await opts.call({
        method: 'GET',
        path: `/agent/sync/human-handover/${encodeURIComponent(rec.identity.txId)}?expectedAccount=${encodeURIComponent(rec.account)}`,
        timeoutMs: 15_000,
      })
      return res.status === 404 && isRecord(res.body) && res.body.detail === 'not_found'
    } catch { return false }
  }

  /** Per-txId serial: begin / drain / commit for one transaction never interleave in this process. */
  const serial = <T>(txId: string, work: () => Promise<T>): Promise<T> => {
    const prev = chains.get(txId) ?? Promise.resolve()
    const next = prev.then(work, work)
    chains.set(txId, next.catch(() => {}))
    return next
  }

  /** Every host write: bump the revision before and after, and mark a publish in flight meanwhile. */
  const publish = async <T>(work: () => Promise<T> | T): Promise<T> => {
    publishing++
    revision++
    try { return await work() } finally { revision++; publishing-- }
  }

  /** null = no record. Anything else that cannot be read throws (a dangling link is not "no record"). */
  const readRecord = (txId: string): LegacyCutoverRecord | null => {
    const file = recordFile(txId)
    let raw: string
    try { raw = readFileSync(file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
        let entry: unknown
        try { entry = lstatSync(file, { throwIfNoEntry: false }) } catch { throw new Error(RECORD_UNREADABLE) }
        if (!entry) return null
      }
      throw new Error(RECORD_UNREADABLE)
    }
    return parseRecord(raw, txId)
  }
  const requireRecord = (txId: string): LegacyCutoverRecord => {
    const r = readRecord(txId)
    if (!r) throw new Error('legacy-cutover-record-missing')
    return r
  }
  const writeRecord = (rec: LegacyCutoverRecord) =>
    publish(() => atomicWrite(recordFile(rec.identity.txId), JSON.stringify({ ...rec, updatedAt: now() }, null, 2)))
      .then(() => requireRecord(rec.identity.txId))

  async function reopenAfterOwnerConflict(rec: LegacyCutoverRecord, error: unknown) {
    if (rec.state !== 'begun' || !(error instanceof Error) || error.message !== OWNER_REVISION_MISMATCH ||
      !await engineHasNoRecord(rec)) return
    const { expectedOwnerRevision: _revision, mode: _mode, ...back } = rec
    await writeRecord({ ...back, state: 'reserved' })
  }

  const handoverCall = async (rec: LegacyCutoverRecord, waitMs: number) => {
    requireLocalEngine()
    const res = await opts.call({
      method: 'POST',
      path: rec.mode === 'release' ? '/agent/sync/human-handover/release-drain' : '/agent/sync/human-handover',
      body: {
        txId: rec.identity.txId, expectedAccount: rec.account, waitMs,
        ...(rec.expectedOwnerRevision !== undefined ? { expectedOwnerRevision: rec.expectedOwnerRevision } : {}),
      },
      timeoutMs: waitMs + 15_000,
    })
    return parseEngineAnswer(res, rec.identity.txId)
  }

  /** Persist an engine answer. drained only from drained === true; uncertain / widened verbatim. */
  const applyAnswer = async (rec: LegacyCutoverRecord, a: EngineAnswer): Promise<LegacyCutoverRecord> => {
    const next: LegacyCutoverRecord = { ...rec, engineState: a.state, uncertain: a.uncertain, widened: a.widened }
    if (a.drained) {
      const disk = await readSyncOwnershipDisk(rec.account)
      if (disk.cutoverTxId !== null && disk.cutoverTxId !== rec.identity.txId) throw new Error('legacy-cutover-tx-conflict')
      next.state = 'drained'
      // CAS base for commit; a marker already on disk (crash after the config write) keeps the stored base.
      if (rec.mode !== 'release') {
        next.expectedGeneration = disk.cutoverTxId === rec.identity.txId ? (rec.expectedGeneration ?? 0) : (disk.v2?.humanGeneration ?? 0)
      }
    } else {
      next.state = a.state === 'intent' ? 'begun' : 'drain-unconfirmed'
    }
    return writeRecord(next)
  }

  const reserveInner = async (txId: string, account: string, input: LegacyCutoverBeginInput): Promise<LegacyCutoverRecord> => {
    if (typeof txId !== 'string' || !UUID.test(txId)) throw new Error('legacy-cutover-invalid-tx')
    if (typeof account !== 'string' || !account) throw new Error('invalid-account')
    const identity: TransactionIdentity = { txId, accountHash: input?.accountHash, deviceId: input?.deviceId, accountEpoch: input?.accountEpoch }
    if (typeof identity.accountHash !== 'string' || !HEX64.test(identity.accountHash)) throw new Error('legacy-cutover-invalid-identity')
    if (typeof identity.deviceId !== 'string' || !identity.deviceId) throw new Error('legacy-cutover-invalid-identity')
    if (typeof identity.accountEpoch !== 'string' || !UUID.test(identity.accountEpoch)) throw new Error('legacy-cutover-invalid-identity')
    const requests = legacyCutoverRootRequests(input)
    const roots = legacyCutoverTxRoots(input)
    const existing = readRecord(txId)
    if (existing && (!sameIdentity(existing.identity, identity) || existing.account !== account
      || existing.roots.length !== roots.length || existing.roots.some((r, i) => r !== roots[i]))) throw new Error('legacy-cutover-tx-mismatch')
    // Q first: a root must be masked before anything can claim it. Same txId + same rows = no write.
    // A record without Q rows is still an existing transaction; Q itself refuses a txId it has never seen when new ones are off.
    const allowNew = opts.allowNewTransactions === true || !!existing
    const owner = { account, accountHash: identity.accountHash, deviceId: identity.deviceId, accountEpoch: identity.accountEpoch }
    await publish(() => publishSyncRootConfig(() => reserveLegacyCutoverRoots(txId, requests, rootsFile(), { owner, allowNew })))
    if (existing) return existing
    return writeRecord({ version: 1, identity, account, roots, state: 'reserved', uncertain: [], widened: false, drainAttempts: 0, updatedAt: now() })
  }

  /** Every handover record on disk. A missing directory = none; an unreadable directory or record throws. */
  const allRecords = (): LegacyCutoverRecord[] => {
    const dir = path.join(path.dirname(rootsFile()), 'handover')
    let names: string[]
    try { names = readdirSync(dir) } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return []
      throw new Error(RECORD_UNREADABLE)
    }
    const out: LegacyCutoverRecord[] = []
    for (const name of names) {
      const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/.exec(name)
      if (!m) continue
      let raw: string
      try { raw = readFileSync(path.join(dir, name), 'utf8') } catch { throw new Error(RECORD_UNREADABLE) }
      let txId: unknown
      try { txId = (JSON.parse(raw) as { identity?: { txId?: unknown } })?.identity?.txId } catch { throw new Error(RECORD_UNREADABLE) }
      if (typeof txId !== 'string' || txId.toLowerCase() !== m[1]) throw new Error(RECORD_UNREADABLE)
      out.push(parseRecord(raw, txId))
    }
    return out
  }

  const host: LegacyCutoverHost = {
    reserve: (txId, account, input) => serial(txId, () => reserveInner(txId, account, input)),

    begin: (txId, account, input) => serial(txId, async () => {
      if (input?.mode !== undefined && input.mode !== 'release') throw new Error('legacy-cutover-mode-unsupported')
      const expected = input?.expectedOwnerRevision
      if (expected !== undefined && !isCounter(expected)) throw new Error('legacy-cutover-invalid-owner-revision')
      if (input.mode === 'release' && expected === undefined) throw new Error('legacy-cutover-invalid-owner-revision')
      // No offline handover: an external engine is refused before anything is written.
      requireLocalEngine()
      let rec = await reserveInner(txId, account, input)
      const fresh = rec.state === 'reserved'
      if (!fresh && rec.mode !== input.mode) throw new Error('legacy-cutover-tx-mismatch')
      if (rec.state === 'drained' || rec.state === 'committed' || rec.state === 'released') return rec
      if (fresh && input.mode === 'release' && !releaseLedger(legacyContentStatePath(account))?.owned) {
        throw new Error('legacy-cutover-release-unclaimed')
      }
      // A retry keeps the revision this transaction was begun with; another value is another intent.
      if (!fresh && expected !== undefined && rec.expectedOwnerRevision !== expected) throw new Error('legacy-cutover-tx-mismatch')
      // Persist intent before contacting the engine: 'reserved' only ever means the engine was never asked
      // (a timeout / crash after the engine flipped must not leave a record that exitProof reads as unclaimed).
      if (fresh) rec = await writeRecord({
        ...rec, state: 'begun',
        ...(input.mode === 'release' ? { mode: input.mode } : {}),
        ...(expected !== undefined ? { expectedOwnerRevision: expected } : {}),
      })
      // Same txId re-call = drain retry on the engine side; it never rewrites the owner bit.
      let answer: EngineAnswer
      try { answer = await handoverCall(rec, 0) } catch (e) {
        // Only reopen once Tangu proves it has no surviving intent.
        await reopenAfterOwnerConflict(rec, e)
        throw e
      }
      return applyAnswer(rec, answer)
    }),

    pending: async (account) => {
      if (typeof account !== 'string' || !account) throw new Error('invalid-account')
      // Q before the records: reserve writes Q first, so a transaction is never missed between the two reads.
      const q = readLegacyCutoverRoots(rootsFile())
      const records = new Map(allRecords().map((r) => [r.identity.txId.toLowerCase(), r]))
      const out = new Map<string, TransactionIdentity>()
      for (const [key, rec] of records) if (rec.account === account && rec.state !== 'committed' && rec.state !== 'released') out.set(key, { ...rec.identity })
      const qOnly = new Map<string, { account: string; id: TransactionIdentity }>()
      for (const row of q?.roots ?? []) {
        const key = row.txId.toLowerCase()
        const rec = records.get(key)
        if (rec) {
          if (row.account !== undefined && row.account !== rec.account) throw new Error('legacy-cutover-pending-unknown')
          continue
        }
        // Only Q: the record was never written. A row that cannot name its owner fences every account.
        if (typeof row.account !== 'string' || typeof row.accountHash !== 'string' || typeof row.deviceId !== 'string'
          || typeof row.accountEpoch !== 'string') throw new Error('legacy-cutover-pending-unknown')
        const id: TransactionIdentity = { txId: row.txId, accountHash: row.accountHash, deviceId: row.deviceId, accountEpoch: row.accountEpoch }
        const seen = qOnly.get(key)
        if (seen && (seen.account !== row.account || !sameIdentity(seen.id, id))) throw new Error('legacy-cutover-pending-unknown')
        qOnly.set(key, { account: row.account, id })
      }
      for (const [key, row] of qOnly) if (row.account === account) out.set(key, row.id)
      return [...out.values()].sort((a, b) => (a.txId < b.txId ? -1 : a.txId > b.txId ? 1 : 0))
    },

    drain: (txId) => serial(txId, async () => {
      let rec = requireRecord(txId)
      if (rec.state === 'reserved') throw new Error('legacy-cutover-not-begun')
      const max = Math.max(1, opts.maxDrainAttempts ?? 4)
      for (let i = 0; i < max && rec.state !== 'drained' && rec.state !== 'committed' && rec.state !== 'released'; i++) {
        let answer: EngineAnswer
        try { answer = await handoverCall(rec, opts.drainWaitMs ?? LEGACY_CUTOVER_DRAIN_WAIT_MS) } catch (e) {
          await reopenAfterOwnerConflict(rec, e)
          throw e
        }
        rec = await applyAnswer({ ...rec, drainAttempts: rec.drainAttempts + 1 }, answer)
      }
      return rec
    }),

    commit: (txId) => serial(txId, async () => {
      const rec = requireRecord(txId)
      if (rec.mode === 'release') throw new Error('legacy-cutover-tx-mismatch')
      if (rec.state === 'committed') {
        const disk = await readSyncOwnershipDisk(rec.account)
        if (disk.cutoverTxId !== txId || disk.v2?.humanGeneration !== rec.committedGeneration) throw new Error('legacy-cutover-disk-diverged')
        return rec.committedGeneration as number
      }
      if (rec.state !== 'drained' || rec.expectedGeneration === undefined) throw new Error('legacy-cutover-not-drained')
      requireLocalEngine()
      // One config write: bump + mirror:'off' + cutoverTxId. A retry after a crash answers from the marker (no second bump).
      const generation = await publish(() => commitLegacyCutoverOwnership(rec.account, txId, { expectedGeneration: rec.expectedGeneration as number, entryRoots: rec.roots }))
      requireLocalEngine()
      const res = await opts.call({
        method: 'POST',
        path: '/agent/sync/human-handover/commit',
        body: { txId, generation, expectedAccount: rec.account },
        timeoutMs: 15_000,
      })
      if (res.status !== 200) {
        const b = res.body
        const code = isRecord(b) ? String(b.detail ?? b.error ?? '') : ''
        throw new Error(`legacy-cutover-engine-${res.status}${code ? `:${code}` : ''}`)
      }
      await writeRecord({ ...rec, state: 'committed', engineState: 'committed', committedGeneration: generation })
      return generation
    }),

    release: (txId) => serial(txId, async () => {
      let rec = requireRecord(txId)
      const { account } = rec
      if (rec.mode !== 'release' || (rec.state !== 'drained' && rec.state !== 'released')) throw new Error('legacy-cutover-not-release-drained')
      if (currentCloudAccountId() !== account) throw new Error('account_changed')
      verifyReserved(rec, readLegacyCutoverRoots(rootsFile()))
      const file = legacyContentStatePath(account)
      if (rec.state === 'released') {
        if (!releaseSettled(rec, readSyncOwnershipDiskNow(account))) throw new Error('legacy-cutover-release-stale')
        return rec
      }
      if (!opts.releaseFence?.(account, txId)) throw new Error('legacy-cutover-release-fence-lost')
      const source = releaseLedger(file)
      if (!source || (rec.releaseLedgerHash ? source.hash !== rec.releaseLedgerHash : !source.owned)) {
        throw new Error('legacy-cutover-release-stale')
      }
      if (!rec.releaseLedgerHash) rec = await writeRecord({ ...rec, releaseLedgerHash: source.hash })
      await publish(() => markLegacyCutoverRelease(account, txId))
      // Reconfirm the existing Human writer fence before changing the ledger.
      const answer = await handoverCall(rec, 0)
      if (!answer.drained) throw new Error('legacy-cutover-not-release-drained')
      await publish(() => {
        requireLocalEngine()
        if (currentCloudAccountId() !== account) throw new Error('account_changed')
        verifyReserved(rec, readLegacyCutoverRoots(rootsFile()))
        const live = releaseLedger(file)
        if (!live || live.hash !== rec.releaseLedgerHash || !releaseMasks(rec, readSyncOwnershipDiskNow(account))) {
          throw new Error('legacy-cutover-release-stale')
        }
        if (!opts.releaseFence?.(account, txId, () => {
          if (live.owned) atomicWrite(file, live.released)
        })) throw new Error('legacy-cutover-release-fence-lost')
        if (!releaseLedger(file) || !releaseSettled(rec, readSyncOwnershipDiskNow(account))) {
          throw new Error('legacy-cutover-release-stale')
        }
      })
      return writeRecord({ ...rec, state: 'released' })
    }),

    read: async (txId) => {
      const record = requireRecord(txId)
      const disk = await readSyncOwnershipDisk(record.account)
      // Read last and live: the caller forwards it as expectedOwnerRevision and Tangu compares it at the flip.
      return { record, disk, ownerRevision: await liveOwnerRevision(record.account) }
    },

    exitProof: async (txId) => {
      const start = snapshot(txId)
      if (!start) throw new Error('legacy-cutover-exit-busy')
      const rec = requireRecord(txId)
      const disk = await readSyncOwnershipDisk(rec.account)
      const q = readLegacyCutoverRoots(rootsFile())
      verifyReserved(rec, q)

      let ownership: ExitProof['ownership']
      if (rec.state === 'committed') {
        const v2 = disk.v2
        const g = rec.committedGeneration as number
        if (!v2 || disk.cutoverTxId !== txId || v2.human !== 'content' || v2.mirror !== 'off' || v2.humanGeneration !== g) {
          throw new Error('legacy-cutover-exit-refused:disk')
        }
        ownership = { drained: true, owner: 'content', disk: { human: 'content', mirror: 'off', humanGeneration: g }, committedGeneration: g, masksPreserved: true }
      } else if (rec.state === 'released' && releaseSettled(rec, disk)) {
        ownership = 'release-settled'
      } else if (rec.state === 'reserved' && disk.v2 === null && disk.cutoverTxId === null && !disk.legacyEntryRoots.length
        && !contentSyncOwnedStrict(rec.account)) {
        ownership = 'unclaimed'
      } else {
        throw new Error(`legacy-cutover-exit-refused:${rec.state}`)
      }

      const end = snapshot(txId)
      if (!end || end.key !== start.key || readSyncOwnershipDiskNow(rec.account).digest !== disk.digest) {
        throw new Error('legacy-cutover-exit-busy')
      }
      const hostRevision = end.revision
      const receiptHash = receiptOf(rec, txRows(q, txId), disk.digest, ownership)
      const permit: ExitPermit = { ...rec.identity, hostRevision, receiptHash }
      const account = rec.account
      return {
        ...permit,
        writersStopped: true,
        ownership,
        // Live recheck, including ownership writes made outside this process.
        current: () => {
          if (publishing || revision !== hostRevision) return null
          try {
            if (syncRootRevision() !== end.config) return null
            const live = readRecord(txId)
            const liveDisk = readSyncOwnershipDiskNow(account)
            if (!live || receiptOf(live, txRows(readLegacyCutoverRoots(rootsFile()), txId), liveDisk.digest, ownership) !== receiptHash) return null
            if (ownership === 'unclaimed' && contentSyncOwnedStrict(account)) return null
            if (ownership === 'release-settled' && !releaseSettled(live, liveDisk)) return null
            return { ...permit }
          } catch { return null }
        },
      }
    },

    revision: () => revision,

    engine: engineMode,
  }

  function verifyReserved(rec: LegacyCutoverRecord, q: ReturnType<typeof readLegacyCutoverRoots>) {
    const rows = txRows(q, rec.identity.txId)
    const reserved = new Set(rows.map((r) => r.root))
    if (!rec.roots.every((r) => reserved.has(r)) || rows.some((r) => r.account !== undefined && r.account !== rec.account)) {
      throw new Error('legacy-cutover-exit-refused:roots-unreserved')
    }
  }

  function releaseMasks(rec: LegacyCutoverRecord, disk: SyncOwnershipDisk): boolean {
    if (disk.cutoverTxId !== rec.identity.txId || disk.v2?.mirror !== 'off') return false
    const masks = new Set(disk.v2.entryRoots.map(canonRoot))
    return disk.legacyEntryRoots.every((root) => masks.has(canonRoot(root)))
  }

  function releaseSettled(rec: LegacyCutoverRecord, disk: SyncOwnershipDisk): boolean {
    if (currentCloudAccountId() !== rec.account || !releaseMasks(rec, disk) ||
      !opts.releaseFence?.(rec.account, rec.identity.txId)) return false
    const ledger = releaseLedger(legacyContentStatePath(rec.account))
    return !ledger || (!ledger.owned && ledger.hash === rec.releaseLedgerHash)
  }

  /** This transaction's own Q rows, in a stable order (other transactions' rows and the global Q revision stay out). */
  function txRows(q: ReturnType<typeof readLegacyCutoverRoots>, txId: string) {
    return (q?.roots ?? []).filter((r) => r.txId === txId).sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0))
  }
  /** Durable evidence only: the record (minus its write time), its Q rows, this account's ownership digest and the answer. */
  function receiptOf(rec: LegacyCutoverRecord, rows: unknown[], diskDigest: string, ownership: ExitProof['ownership']): string {
    const { updatedAt: _written, ...record } = rec
    return createHash('sha256').update(stableJson({ record, rows, diskDigest, ownership })).digest('hex')
  }

  /** Synchronous fingerprint of everything a proof depends on: host revision, config publish revision, Q revision and the
   *  record bytes, used to detect a write landing while a proof is built. null while a publish is in flight (here or any
   *  config publish) or when anything is unreadable. */
  function snapshot(txId: string): { key: string; revision: number; config: number } | null {
    if (publishing) return null
    try {
      const config = syncRootRevision() // throws state_unreadable while a config publish is in flight
      const q = readLegacyCutoverRoots(rootsFile())
      let rec = ''
      try { rec = readFileSync(recordFile(txId), 'utf8') } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') return null }
      const recHash = createHash('sha256').update(rec).digest('hex')
      return { key: `${revision}:${config}:${q?.revision ?? 'none'}:${recHash}`, revision, config }
    } catch { return null }
  }

  return host
}
