// Read-only projection of the Human registration (K v1, or K v2 fenced by a
// legacy cutover). An invalid known unit cannot prove that a destination is
// outside every sync tree.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { agentContentSyncable } from '../../tangu-agent/src/contracts/agentSyncRules'

type RecordValue = Record<string, unknown>
type AddRoot = (path: unknown, reservedSettings?: boolean) => void
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('state_unreadable')
}
function record(value: unknown): RecordValue {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as RecordValue
}
function directory(value: unknown) {
  const id = record(value)
  check(typeof id.dev === 'number' && Number.isInteger(id.dev) && id.dev >= 0)
  check(typeof id.ino === 'number' && Number.isInteger(id.ino) && id.ino > 0)
  if (id.birthtimeMs !== undefined) check(typeof id.birthtimeMs === 'number' && Number.isFinite(id.birthtimeMs) && id.birthtimeMs > 0)
  if (id.volumeId !== undefined) check(typeof id.volumeId === 'string' && id.volumeId.length > 0)
}
function handover(value: unknown) {
  const h = record(value)
  check(Number.isSafeInteger(h.generation) && Number.isFinite(h.at))
  return h
}
function registration(row: RecordValue, migrating: boolean, add: AddRoot) {
  check(typeof row.enabled === 'boolean' && (row.ask === null || (!row.enabled && (row.ask === 'partial' || row.ask === 'unknown-off'))))
  check(row.source === 'b' || row.source === 'legacy' || row.source === 'none')
  add(row.root)
  directory(row.rootIdentity)
  const reserved = row.settingsIdentity === (migrating ? null : undefined)
  if (migrating || row.settingsRoot !== null) add(row.settingsRoot, reserved)
  if (!reserved) directory(row.settingsIdentity)
}
const hash = /^[0-9a-f]{64}$/
// A recheck can justify an older migration receipt only if the recheck itself is readable.
function recheck(value: unknown) {
  const r = record(value)
  const uuid = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)
  const file = (p: string) => p.startsWith('human/') && agentContentSyncable(p, 'file') === true
  check(uuid(r.id) && (r.phase === 'draining' || r.phase === 'ready'))
  check([r.scan, r.whole].every(v => v === undefined || typeof v === 'boolean'))
  check(r.legacy === null || (typeof r.legacy === 'string' && hash.test(r.legacy)))
  for (const [path, entry] of Object.entries(record(r.b))) {
    const v = record(entry)
    check(file(path) && typeof v.pending === 'boolean')
    check(v.seq === null || (typeof v.seq === 'number' && Number.isSafeInteger(v.seq) && v.seq >= 0))
    check(v.hash === null || (typeof v.hash === 'string' && hash.test(v.hash)))
  }
  for (const [path, entry] of Object.entries(record(r.paths))) {
    check(file(path))
    if (entry === null) continue
    const v = record(entry)
    check(typeof v.version === 'string' && /^\d+:[a-f0-9]{64}$/.test(v.version))
    check(v.id === undefined || uuid(v.id))
    check(v.file === undefined || (v.id !== undefined && typeof v.file === 'string' && v.file.length > 0))
  }
}
function migration(value: unknown, add: AddRoot, bound?: RecordValue) {
  const m = record(value)
  registration(m, true, add)
  check(typeof m.id === 'string' && /^[0-9a-f-]{36}$/.test(m.id))
  check(typeof m.paused === 'boolean' && typeof m.live === 'boolean' && (m.source !== 'legacy' || m.live))
  check(m.previousHuman === undefined || m.previousHuman === 'engine' || m.previousHuman === 'content')
  const h = m.handover === undefined ? undefined : handover(m.handover)
  if (h) check(Array.isArray(h.uncertain) && h.uncertain.every(p => typeof p === 'string' && p.startsWith('human/')))
  check(Array.isArray(m.steps))
  const steps = m.steps.map(record)
  const last = steps.at(-1)
  check(Boolean(h) === Boolean(steps[0]?.done))
  const sequence = ['handover']
  if (m.source === 'b') sequence.push('freeze-b')
  if (m.live) sequence.push('freeze')
  sequence.push('prepare')
  if (m.live) sequence.push('move')
  sequence.push('publish', 'retire', 'owner', 'bound')
  const rollback = last?.name === 'rollback'
  if (m.rollbackReason !== undefined) check(rollback && m.rollbackReason === 'b_unreadable')
  if (m.released !== undefined) check(m.released === true && !steps.some(s => s.name === 'move' || s.name === 'publish'))
  if (rollback) {
    const intent = record(last.intent)
    check(h && m.previousHuman && intent.from === 'content' && intent.to === m.previousHuman)
    check(steps.length - 1 <= sequence.indexOf(m.live ? 'move' : 'publish') && last.done === Boolean(m.released))
    sequence[steps.length - 1] = 'rollback'
  }
  for (const [i, step] of steps.entries()) {
    check(i < sequence.length && step.name === sequence[i] && typeof step.done === 'boolean')
    if (!step.done && step !== last) check(rollback && i === steps.length - 2 && ['freeze', 'freeze-b', 'prepare'].includes(sequence[i]))
    const intent = record(step.intent)
    check(typeof intent.from === 'string' && typeof intent.to === 'string')
    const hashes = record(intent.hashes)
    check(Object.values(hashes).every(v => typeof v === 'string' && hash.test(v)))
    if (step.name === 'freeze-b') {
      check(hashes.versions && (hashes.human || hashes.settings))
      check(Object.keys(hashes).every(k => ['versions', 'human', 'settings'].includes(k)))
    } else check(Object.keys(hashes).every(k => k === 'account' || k === 'ledger' || /^[a-f0-9]{64}(?:\.tmp-[a-f0-9-]+)?$/.test(k)))
  }
  if (bound) {
    check(!m.released && m.source === bound.source)
    // A history recheck advances the unit's handover, never the published migration.
    check(h?.generation === bound.generation || (bound.recheck !== undefined && h
      && typeof h.generation === 'number' && typeof bound.generation === 'number' && h.generation < bound.generation))
    check(last?.name === 'bound' && last.done)
  }
}

// ---- Extend K v2 cutover validator, ported verbatim from Extend
// src/desktop/sync/cutoverStore.ts `validCutover` (and its helpers). Keep in
// lockstep with Extend: a looser check here would accept a record Extend refuses.
const isBindingUuid = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
interface DirectoryIdentity { dev: number; ino: number; birthtimeMs?: number; volumeId?: string }
function validDirectoryIdentity(value: unknown): value is DirectoryIdentity {
  if (!value || typeof value !== 'object') return false
  const v = value as DirectoryIdentity
  return Number.isInteger(v.dev) && v.dev >= 0 && Number.isInteger(v.ino) && v.ino > 0
    && (v.birthtimeMs === undefined || Number.isFinite(v.birthtimeMs) && v.birthtimeMs > 0)
    && (v.volumeId === undefined || typeof v.volumeId === 'string' && v.volumeId.length > 0)
}
interface Origin {
  ledgerHash: string
  rulesHash: string
  enabled: boolean
  paused: boolean
  owned: boolean
  root?: string
  rootIdentity?: DirectoryIdentity
}
const diskSteps = ['W04', 'W05', 'W06', 'W10', 'W11', 'W12', 'W13'] as const
type Hashes = Record<string, string>
interface DurableStep {
  name: typeof diskSteps[number]
  intent: { input: string; target: string; hashes: Hashes }
  proof?: string
}
const hex64 = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const key = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const fingerprint = (data: unknown): string => sha(JSON.stringify(data))
function validOrigin(v: unknown): v is Origin {
  return object(v) && hex64(v.ledgerHash) && hex64(v.rulesHash)
    && typeof v.enabled === 'boolean' && typeof v.paused === 'boolean' && typeof v.owned === 'boolean'
    && (v.root === undefined ? v.rootIdentity === undefined :
      typeof v.root === 'string' && isAbsolute(v.root) && !v.root.includes('\0') && validDirectoryIdentity(v.rootIdentity))
}
type CutoverRecord = Record<string, unknown> & { accountHash: string; origin: Origin }
function validCutover(v: unknown): v is CutoverRecord {
  if (!object(v) || v.protocol !== 1 || v.legacyFence !== true || !isBindingUuid(v.txId)
    || !hex64(v.accountHash) || !key(v.deviceId) || !isBindingUuid(v.accountEpoch)
    || !validOrigin(v.origin) || !validOrigin(v.initial) || !Array.isArray(v.steps) || v.steps.length > diskSteps.length
    || !object(v.handover) || !Array.isArray(v.outbox)) return false
  const binding = v.outcome === 'binding', initial = v.phase === 'W01'
  if (initial !== (v.outcome === 'undecided') || initial && !isDeepStrictEqual(v.initial, v.origin)) return false
  if (initial ? 'snapshotHash' in v : !hex64(v.snapshotHash)) return false
  if (binding) {
    if (!isBindingUuid(v.bindingId) || v.bindingGeneration !== 1 || !key(v.vaultId) || !v.origin.root
      || !Number.isSafeInteger(v.createdAt) || (v.createdAt as number) < 0) return false
  } else if ((!initial && v.outcome !== 'off' && v.outcome !== 'history-only')
    || ['bindingId', 'bindingGeneration', 'vaultId', 'createdAt'].some(k => k in v)) return false
  if (!initial && (v.outcome === 'off') !== (!v.origin.enabled || !v.origin.owned)) return false
  const steps = v.steps as DurableStep[]
  if (!steps.every((s, i) => object(s) && s.name === diskSteps[i] && object(s.intent)
    && hex64(s.intent.input) && hex64(s.intent.target) && object(s.intent.hashes)
    && Object.entries(s.intent.hashes).every(([k, h]) => hex64(h) && (k === 'ledger' || k === 'snapshot'
      || /^[a-f0-9]{64}(?:\.tmp-[a-f0-9-]+)?$/.test(k) && (k.includes('.tmp-') || k === h)))
    && (s.proof === s.intent.target || i === steps.length - 1 && s.proof === undefined))) return false
  if (steps.length && (steps[0].intent.hashes.ledger !== v.origin.ledgerHash || steps[0].intent.hashes.snapshot !== v.snapshotHash)) return false
  if (steps.length) {
    const [freeze, split, stage, archive, outside, notes, retire] = steps.map(s => s.intent)
    const { snapshot, ...original } = freeze.hashes
    void snapshot
    if (freeze.input !== fingerprint(v.origin) || freeze.target !== fingerprint(freeze.hashes)
      || split && (split.input !== freeze.target || Object.keys(split.hashes).length)
      || stage && (stage.input !== split.target || stage.target !== fingerprint(stage.hashes)
        || 'snapshot' in stage.hashes || Object.keys(stage.hashes).length && !stage.hashes.ledger)
      || archive && (!isDeepStrictEqual(archive.hashes, original) || archive.target !== fingerprint(original))
      || outside && !isDeepStrictEqual(outside, stage)
      || notes && (notes.input !== split.target || (binding
        ? !hex64(notes.hashes.ledger) || notes.target !== fingerprint(notes.hashes)
        : Object.keys(notes.hashes).length || notes.target !== fingerprint(null)))
      || retire && (retire.input !== split.target || !isDeepStrictEqual(retire.hashes, stage.hashes))) return false
  }
  const handover = v.handover, outbox = v.outbox
  const handed = v.phase === 'W15' || v.phase === 'W16'
  if (!handed) return v.phase === (steps.at(-1)?.name ?? (initial ? 'W01' : 'W03'))
    && handover.state === 'pending' && handover.hostReceiptHash === undefined && !outbox.length
    && v.firstCheck === (binding ? 'pending' : 'not-applicable')
  if (steps.at(-1)?.name !== 'W13' || !steps.at(-1)!.proof || handover.state !== 'handed-off'
    || !hex64(handover.hostReceiptHash)) return false
  const checked = v.firstCheck === 'checked' || v.firstCheck === 'checked-with-holds'
  if (v.phase === 'W15' ? v.firstCheck !== (binding ? 'pending' : 'not-applicable')
    : !binding || !checked && v.firstCheck !== 'checking') return false
  return outbox.length === (checked ? 2 : 1) && outbox.every((r, i) => object(r)
    && r.stage === (i ? 'checked' : 'handed-off') && (r.delivery === 'pending' || r.delivery === 'acked')
    && object(r.payload) && r.payload.txId === v.txId && r.payload.stage === r.stage
    && r.payloadHash === fingerprint(r.payload))
}

/** `scope` is the K file's directory name (sha256 of the account). A K v2 must name the same account. */
export function registeredHumanRoots(book: RecordValue, scope: string) {
  const paths: { path: string; reservedSettings: boolean }[] = []
  // Same shell rule as Extend parseKinds: v2 = fenced by a valid cutover; v1 must not carry cutover fields.
  if (book.version === 2) check(book.legacyFence === true && validCutover(book.cutover) && book.cutover.accountHash === scope)
  else check(book.version === 1 && !('legacyFence' in book) && !('cutover' in book))
  const kinds = record(book.kinds)
  check(!Object.hasOwn(kinds, '__proto__'))
  const add: AddRoot = (path, reservedSettings = false) => {
    check(typeof path === 'string' && isAbsolute(path) && !path.includes('\0'))
    paths.push({ path, reservedSettings })
  }
  // The cutover origin may legitimately be gone ('root-missing'): reserve it, don't require it.
  if (book.version === 2) {
    const cutover = book.cutover as CutoverRecord
    const root = cutover.origin.root
    if (root !== undefined) add(root, true)
    // The initial root (before a W02+ origin rewrite) is still a root the cutover touched: reserve it too.
    const initialRoot = (cutover.initial as Origin).root
    if (initialRoot !== undefined && initialRoot !== root) add(initialRoot, true)
  }
  if (kinds.human === undefined) return paths
  const human = record(kinds.human)
  const units = record(human.units)
  check(!Object.hasOwn(units, '__proto__'))
  if (human.migration !== undefined) {
    check(units.human === undefined)
    migration(human.migration, add)
  }
  if (units.human !== undefined) {
    const unit = record(units.human)
    registration(unit, false, add)
    check(unit.id === 'kind-human' && unit.state === 'bound' && Number.isFinite(unit.publishedAt))
    check(Number.isSafeInteger(unit.generation))
    check(handover(unit.handover).generation === unit.generation)
    if (unit.recheck !== undefined) recheck(unit.recheck)
    check(unit.paused === null || (typeof unit.paused === 'string' && unit.paused.length > 0))
    check(unit.pauseId === undefined || (typeof unit.pauseId === 'string' && unit.pauseId.length > 0))
    check(unit.recovering === undefined || unit.recovering === 'cloud' || unit.recovering === 'both')
    if (unit.firstRound !== null) {
      const states = Object.values(record(record(unit.firstRound).paths))
      check(states.every(s => s === 'pending' || s === 'checked' || s === 'delete-pending'))
    }
    if (unit.migration !== undefined) migration(unit.migration, add, unit)
  }
  return paths
}
