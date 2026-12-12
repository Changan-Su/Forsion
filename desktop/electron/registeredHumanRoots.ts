// Read-only projection of the version 1 Human registration. An invalid
// known unit cannot prove that a destination is outside every sync tree.
import { isAbsolute } from 'node:path'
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

export function registeredHumanRoots(book: RecordValue) {
  const paths: { path: string; reservedSettings: boolean }[] = []
  check(book.version === 1)
  const kinds = record(book.kinds)
  check(!Object.hasOwn(kinds, '__proto__'))
  if (kinds.human === undefined) return paths
  const human = record(kinds.human)
  const units = record(human.units)
  check(!Object.hasOwn(units, '__proto__'))
  const add: AddRoot = (path, reservedSettings = false) => {
    check(typeof path === 'string' && isAbsolute(path) && !path.includes('\0'))
    paths.push({ path, reservedSettings })
  }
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
