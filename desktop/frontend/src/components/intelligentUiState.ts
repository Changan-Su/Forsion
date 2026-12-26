import { snapUIValue, validUIDate, UI_FORM_VALUE_LIMIT, type UIFormField, type UIInputValue, type UIBlock, type UICondition, type UIDocument, type UIInput } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { MISSING_FIELD, truthy, uiValueIssue, type DocumentEnv, type UIValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
export { uiStateKey } from '../../../../tangu-agent/src/contracts/intelligentUiSurface'

/**
 * What the user did on a native Intelligent UI card, kept on this device (#1091 IUI-08).
 *
 * Two kinds of state, stored apart in one record per card:
 *  - semantic (`values`, `purchased`, `vars`): the user's progress. Continuations (`ui_state`) and any later sync use only this;
 *  - view (`expanded`): folds and zoom, this device only.
 * Business records (a widget's data.db) are never copied here.
 *
 * Revisions: a document's content revision (a widget's `rev`) is not its state schema. Each stored input value and state var
 * keeps the shape it was written under (number / choice + its option set; the type of a var's initial value). A revision that
 * changes a field's shape shows that field at its initial value instead of reusing the old value by name; the old value stays
 * stored, so a view of the older revision still reads it, and the next edit of the field under the new shape replaces it.
 * Values written before shapes were kept fall back to a type check.
 *
 * Writes are patches: the entries this update changed, laid over a fresh read of the card's record. Two windows changing
 * different entries both keep theirs. Each entry carries the id of the write that set it; when another window's write lands
 * a stale copy over an entry this window just set (cross-process storage is eventually consistent), the `storage` event puts
 * it back. A later deliberate change by the other window carries a new write id and wins.
 *
 * Lifecycle: an unreadable record is copied aside before it is replaced; a record from a newer format is never overwritten
 * (this view works in memory); storage that throws leaves the card working in memory. The old single list of 48 cards is
 * copied over once, card by card, and removed only after every card reads back. Deleting a chat deletes its cards' records.
 * Restoring from the chat record or another device is not here: the engine keeps no raw card state (#1091 follow-up).
 */
export type UIUserState = {
  values: Record<string, UIInputValue>
  purchased: Record<string, number | true>
  expanded: Record<string, boolean>
  /** v2 state values the card's buttons changed. Derived values are never stored. */
  vars: Record<string, UIValue>
}
export const emptyUIState = (): UIUserState => ({ values: {}, purchased: {}, expanded: {}, vars: {} })
const LEGACY = 'forsion_intelligent_ui_v1'
/** One record per card: PREFIX + its `uiStateKey`. */
export const UI_STATE_PREFIX = 'forsion_iui_state:'
const SET_ASIDE = 'forsion_iui_state_unreadable:'
export const UI_STATE_FORMAT = 2
const MAX_STATE = 65_536
/** A bounded cache: past this many cards the oldest go first, those holding only folds before any with progress. */
const MAX_CARDS = 200
/** list = a plan's checklist opened from its one-line row (#1097); display state like the rest, never sent to the model. */
export const uiExpansionKey = (kind: 'source' | 'disclosure' | 'image' | 'list', blockId: string, resourceId?: string): string => JSON.stringify([kind, blockId, resourceId || null])
const BAD_KEY = (k: string): boolean => k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 240
function stateOf(raw: unknown): UIUserState {
  const out = emptyUIState()
  if (!raw || typeof raw !== 'object') return out
  for (const field of ['values', 'purchased', 'expanded', 'vars'] as const) {
    const v = (raw as Record<string, unknown>)[field]
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue
    for (const [k, x] of Object.entries(v)) {
      if (BAD_KEY(k)) continue
      if (field === 'values') {
        if (typeof x === 'string' && x.length <= (k.startsWith('form:') ? UI_FORM_VALUE_LIMIT : 80) || typeof x === 'number' && Number.isFinite(x)) out.values[k] = x as string | number
        if (Array.isArray(x) && x.length <= 8 && x.every(v => typeof v === 'string' && v.length <= 80)) out.values[k] = x
      }
      if (field === 'purchased' && (x === true || typeof x === 'number' && Number.isFinite(x) && x >= 0)) out.purchased[k] = x
      if (field === 'expanded' && typeof x === 'boolean') out.expanded[k] = x
      if (field === 'vars' && !uiValueIssue(x)) out.vars[k] = x as UIValue
    }
  }
  return out
}

// ── State schema: the shape each stored field was written under ──
/** Per field id: input → `n` | `c:<option set>` | `m:<option set>`; var → the type of its initial value. */
export type UIStateShape = { values: Record<string, string>; vars: Record<string, string> }
const hash = (s: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}
export const uiInputShape = (input: UIInput): string =>
  input.kind === 'choice' ? `${input.multiple ? 'm' : 'c'}:${hash(JSON.stringify(input.options.map(o => o.id).sort()))}` : 'n'
export const uiValueShape = (v: UIValue): string => v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v === 'object' ? 'record' : typeof v
/** The document's state schema version: changes exactly when some input or state var changes shape. Content edits (labels,
 *  text, blocks, bounds) leave it alone. */
export function uiStateSchema(doc: UIDocument): string {
  return hash(JSON.stringify([doc.inputs.map(i => [i.id, uiInputShape(i)]).sort(), (doc.state || []).map(s => [s.id, uiValueShape(s.initial)]).sort()]))
}
type MultiChoice = Extract<UIInput, { multiple: true }>
const own = <T>(values: Record<string, T> | undefined, id: string): T | undefined =>
  values && Object.hasOwn(values, id) ? values[id] : undefined
const validPicks = (input: MultiChoice, v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= input.max && new Set(v).size === v.length && v.every(k => input.options.some(o => o.id === k))
const picksOrInitial = (input: MultiChoice, value: unknown): string[] => validPicks(input, value) ? value : input.initial
const legacyFits = (input: UIInput, v: UIInputValue): boolean =>
  input.kind === 'choice' && input.multiple ? validPicks(input, v) :
  input.kind === 'choice' ? input.options.some(o => o.id === v) : typeof v === 'number' && Number.isFinite(v)
/** The stored state as this document can use it. A field stored under another shape is left out (the document's initial value
 *  shows) and listed in `reset`; nothing is written. Fields the document does not have are kept for the views that do. */
export function reconcileUIState(doc: UIDocument, state: UIUserState, shape?: UIStateShape): { state: UIUserState; reset: string[] } {
  const reset: string[] = []
  const values = { ...state.values }, vars = { ...state.vars }
  for (const input of doc.inputs) {
    if (!Object.hasOwn(values, input.id)) continue
    const was = own(shape?.values, input.id)
    const incompatible = was !== undefined && was !== uiInputShape(input)
    // Bounds can change while the set of option ids (and hence the shape) stays the same.
    if (incompatible || ((was === undefined || (input.kind === 'choice' && input.multiple)) && !legacyFits(input, values[input.id]))) {
      delete values[input.id]; reset.push(`input:${input.id}`)
    }
  }
  for (const s of doc.state || []) {
    if (!Object.hasOwn(vars, s.id)) continue
    const was = own(shape?.vars, s.id), now = uiValueShape(s.initial)
    // Before shapes were kept: the value's own type against the initial's (a null initial takes any value).
    if (was !== undefined ? was !== now : now !== 'null' && uiValueShape(vars[s.id]) !== now) { delete vars[s.id]; reset.push(`state:${s.id}`) }
  }
  return { state: reset.length ? { ...state, values, vars } : state, reset }
}

// ── The stored record ──
const FIELDS = ['values', 'purchased', 'expanded', 'vars'] as const
type Field = (typeof FIELDS)[number]
type Rec = Record<string, unknown>
type Envelope = {
  f: typeof UI_STATE_FORMAT
  /** Last write, ms: eviction order. */
  at: number
  sem: { values: Rec; purchased: Rec; vars: Rec }
  view: { expanded: Rec }
  shape: UIStateShape
  /** The write id that last set or removed each entry, `field\u0000key`. */
  by: Record<string, string>
  /** The state schema and content revision of the last writer's document. */
  schema?: string
  content?: string | number
}
type Loaded =
  | { status: 'ok'; env: Envelope; raw: string }
  | { status: 'absent' }
  /** Not JSON or not a record: copied aside before anything replaces it. */
  | { status: 'unreadable'; raw: string }
  /** Written by a newer Forsion: read as empty here, never overwritten. */
  | { status: 'newer' }
const blank = (): Envelope => ({ f: UI_STATE_FORMAT, at: 0, sem: { values: {}, purchased: {}, vars: {} }, view: { expanded: {} }, shape: { values: {}, vars: {} }, by: {} })
const strings = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) if (!BAD_KEY(k) && typeof x === 'string' && x.length <= 64) out[k] = x
  return out
}
function load(target: Storage, key: string): Loaded {
  const raw = target.getItem(UI_STATE_PREFIX + key)
  if (raw === null) return { status: 'absent' }
  let v: any
  try { v = JSON.parse(raw) } catch { return { status: 'unreadable', raw } }
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.f !== 'number') return { status: 'unreadable', raw }
  if (v.f > UI_STATE_FORMAT) return { status: 'newer' }
  if (v.f !== UI_STATE_FORMAT) return { status: 'unreadable', raw }
  const s = stateOf({ ...(v.sem || {}), expanded: v.view?.expanded })
  return { status: 'ok', raw, env: {
    f: UI_STATE_FORMAT, at: typeof v.at === 'number' ? v.at : 0,
    sem: { values: s.values, purchased: s.purchased, vars: s.vars }, view: { expanded: s.expanded },
    shape: { values: strings(v.shape?.values), vars: strings(v.shape?.vars) }, by: strings(v.by),
    ...(typeof v.schema === 'string' ? { schema: v.schema } : {}),
    ...(typeof v.content === 'string' || typeof v.content === 'number' ? { content: v.content } : {}),
  } }
}
const stateFrom = (env: Envelope): UIUserState =>
  ({ values: env.sem.values, purchased: env.sem.purchased, expanded: env.view.expanded, vars: env.sem.vars }) as UIUserState
const fieldOf = (env: Envelope, f: Field): Rec => f === 'expanded' ? env.view.expanded : env.sem[f]
const isEmpty = (r: Rec): boolean => Object.keys(r).length === 0
const hasProgress = (env: Envelope): boolean => !isEmpty(env.sem.values) || !isEmpty(env.sem.purchased) || !isEmpty(env.sem.vars)
const sameEntry = (a: Rec, b: Rec, k: string): boolean =>
  Object.hasOwn(a, k) ? Object.hasOwn(b, k) && (Object.is(a[k], b[k]) || JSON.stringify(a[k]) === JSON.stringify(b[k])) : !Object.hasOwn(b, k)

// ── The old list of 48, copied over once ──
let legacyStuck: string | undefined
function migrateLegacy(target: Storage): void {
  const raw = target.getItem(LEGACY)
  if (raw === null || raw === legacyStuck) return
  let list: unknown
  try { list = JSON.parse(raw) } catch { list = undefined }
  // Unparseable: left as it is (read failure is not "empty"), and not retried in this window.
  if (!Array.isArray(list)) { legacyStuck = raw; return }
  // What the old reader read: the last 48 well-formed entries, newest last.
  const cards = list.filter((e): e is { key: string; state: unknown } => !!e && typeof e.key === 'string' && e.key.length < 1000).slice(-48)
  const now = Date.now()
  cards.forEach((e, i) => {
    // A card already in the new store was written since: it wins.
    if (target.getItem(UI_STATE_PREFIX + e.key) !== null) return
    const s = stateOf(e.state), env = blank()
    env.at = now - (cards.length - i); env.sem = { values: s.values, purchased: s.purchased, vars: s.vars }; env.view = { expanded: s.expanded }
    try { target.setItem(UI_STATE_PREFIX + e.key, JSON.stringify(env)) } catch { /* checked below */ }
  })
  if (cards.every(e => target.getItem(UI_STATE_PREFIX + e.key) !== null)) { try { target.removeItem(LEGACY) } catch { legacyStuck = raw } }
  else legacyStuck = raw // storage full: the old list stays whole; the next start tries again
}

// ── Eviction ──
function cardKeys(target: Storage): string[] {
  const out: string[] = []
  if (typeof target.key !== 'function' || typeof target.length !== 'number') return out
  for (let i = 0; i < target.length; i++) { const k = target.key(i); if (k?.startsWith(UI_STATE_PREFIX)) out.push(k.slice(UI_STATE_PREFIX.length)) }
  return out
}
/** Drops `count` cards (folds-only first, saved widgets last), never `keep` and never a record this version cannot read. */
function evict(target: Storage, count: number, keep: string): void {
  const all = cardKeys(target).filter(k => k !== keep).flatMap(k => {
    const l = load(target, k)
    let widget = false
    try { widget = (JSON.parse(k) as unknown[])[0] === 'widget' } catch { /* a chat card's key */ }
    return l.status === 'ok' ? [{ k, at: l.env.at, progress: hasProgress(l.env), widget }] : []
  })
  // Folds-only first, then chat cards, saved widgets (their dashboard state) last; oldest first within each.
  all.sort((a, b) => Number(a.progress) - Number(b.progress) || Number(a.widget) - Number(b.widget) || a.at - b.at)
  for (const c of all.slice(0, count)) target.removeItem(UI_STATE_PREFIX + c.k)
}
function put(target: Storage, key: string, env: Envelope, expected: string | null): boolean {
  const text = JSON.stringify(env)
  if (text.length > MAX_STATE * 4) return false
  // The original envelope includes the per-entry writer ids. Check it again even after a quota
  // retry: a different edit or a deletion must never be overwritten with the stale merged copy.
  const slot = UI_STATE_PREFIX + key
  if (target.getItem(slot) !== expected) return false
  try { target.setItem(slot, text) } catch {
    // Full: make room once, from the oldest cards.
    try {
      evict(target, 16, key)
      if (target.getItem(slot) !== expected) return false
      target.setItem(slot, text)
    } catch { return false }
  }
  if (target.getItem(slot) !== text) return false
  try { const n = cardKeys(target).length; if (n > MAX_CARDS) evict(target, n - MAX_CARDS, key) } catch { /* the cache stays a little over */ }
  return true
}

// ── Reading ──
const storageOf = (storage?: Storage): Storage => storage ?? localStorage
/** How a card's record reads: `unreadable` and `newer` are not "nothing stored". */
export function readUIStateStatus(key: string, storage?: Storage): 'ok' | 'absent' | 'unreadable' | 'newer' | 'denied' {
  try { const target = storageOf(storage); migrateLegacy(target); return load(target, key).status } catch { return 'denied' }
}
/** A missing record means initial values. An unreadable record cannot confirm a reset or a change. */
export function readUIStateIfKnown(key: string, storage?: Storage, doc?: UIDocument): UIUserState | undefined {
  try {
    const target = storageOf(storage)
    migrateLegacy(target)
    const l = load(target, key)
    if (l.status !== 'ok') return l.status === 'absent' ? emptyUIState() : undefined
    const state = stateFrom(l.env)
    return doc ? reconcileUIState(doc, state, l.env.shape).state : state
  } catch { return undefined }
}
/** The initial render can still show defaults if storage is unavailable. */
export function readUIState(key: string, storage?: Storage, doc?: UIDocument): UIUserState {
  return readUIStateIfKnown(key, storage, doc) ?? emptyUIState()
}

// One saved widget can be on screen in several places (chat, card rail, dashboard) under one key, and in several windows.
// A write tells the others to re-read, so none of them writes its stale snapshot back over it.
const readers = new Set<(key: string, from: unknown) => void>()
const tell = (key: string, from: unknown): void => { queueMicrotask(() => { for (const f of readers) f(key, from) }) }
export function subscribeUIState(fn: (key: string, from: unknown) => void): () => void {
  listenAcrossWindows()
  readers.add(fn)
  return () => { readers.delete(fn) }
}

// ── Writing ──
/** `shape`: what this write recorded as the entry's shape (undefined = none), so a repair restores it with the value. */
type Change = { f: Field; k: string; has: boolean; v?: unknown; base?: string; shape?: string; pick?: { input: MultiChoice; option: string } }
const slotOf = (c: Change): string => [c.f, c.k, ...(c.pick ? [c.pick.option] : [])].join('\u0000')
/** Keep the array on disk for existing readers. Each option has its own writer, including a removal.
 * Stage a group's entire patch before checking max so a swap at the limit works in either order. */
function applyPicks(env: Envelope, changes: readonly Change[], writer: (c: Change) => string, repair = false): boolean {
  const groups = new Map<string, Change[]>()
  for (const c of changes) if (c.pick) {
    if (!groups.has(c.k)) groups.set(c.k, [])
    groups.get(c.k)!.push(c)
  }
  for (const [key, edits] of groups) {
    const input = edits[0].pick!.input, shape = uiInputShape(input)
    const previousShape = own(env.shape.values, key)
    const current = own(env.sem.values, key)
    const changedShape = previousShape !== undefined && previousShape !== shape
    const replacing = changedShape || (current !== undefined && !validPicks(input, current))
    // A passive repair cannot discard an old widget's selection. Only an explicit edit may
    // replace an incompatible value, starting from the same defaults the user saw.
    if (repair && replacing) continue
    const merged = new Set(changedShape ? input.initial : picksOrInitial(input, current))
    for (const c of edits) {
      const option = c.pick!.option
      if (c.has) merged.add(option); else merged.delete(option)
    }
    if (merged.size > input.max || edits.some(c => uiInputShape(c.pick!.input) !== shape)) {
      if (repair) continue
      return false
    }
    env.sem.values[key] = [...merged]
    env.shape.values[key] = shape
    if (replacing) for (const o of input.options) env.by[`values\u0000${key}\u0000${o.id}`] = writer(edits[0])
    for (const c of edits) env.by[slotOf(c)] = writer(c)
  }
  return true
}
/** What this window set lately, per card, so a stale copy another window lands over it can be put back. */
const recent = new Map<string, { at: number; id: string; changes: Change[] }[]>()
const RECENT_MS = 10_000
let seq = 0
const writeId = (): string => `${Date.now().toString(36)}.${(seq++).toString(36)}.${Math.random().toString(36).slice(2, 6)}`
function applyChanges(env: Envelope, changes: readonly Change[], id: string, doc?: UIDocument): boolean {
  if (!applyPicks(env, changes, () => id)) return false
  const inputs = new Map(doc?.inputs.map(i => [i.id, i]) ?? []), vars = new Map((doc?.state || []).map(s => [s.id, s]))
  for (const c of changes) {
    if (c.pick) continue
    const to = fieldOf(env, c.f)
    if (c.has) to[c.k] = c.v; else delete to[c.k]
    env.by[`${c.f}\u0000${c.k}`] = id
    if (c.f !== 'values' && c.f !== 'vars') continue
    const shape = env.shape[c.f]
    const sig = !c.has ? undefined : c.f === 'values' ? (inputs.get(c.k) ? uiInputShape(inputs.get(c.k)!) : undefined) : (vars.get(c.k) ? uiValueShape(vars.get(c.k)!.initial) : undefined)
    c.shape = sig
    if (sig) shape[c.k] = sig; else delete shape[c.k]
  }
  // Ids of removed entries are kept while they may still be needed to restore a removal; past 200 the oldest go.
  const gone = Object.keys(env.by).filter(k => { const [f, key] = k.split('\u0000'); return !Object.hasOwn(fieldOf(env, f as Field) ?? {}, key) })
  for (const k of gone.slice(0, Math.max(0, gone.length - 200))) delete env.by[k]
  return true
}
type WriteOptions = { doc?: UIDocument; previous?: UIUserState; contentRevision?: string | number }

/** localStorage has no atomic compare-and-set. All interactive picks on this card must hold the
 * same cross-window lock, including the read and the limit check. Never retry unlocked on denial. */
async function withCardLock<T>(key: string, work: () => T): Promise<T | false> {
  try {
    if (!globalThis.navigator?.locks?.request) return false
    return await navigator.locks.request(UI_STATE_PREFIX + key, work)
  } catch { return false }
}

/** Commit explicit toggles only. A second click while waiting for the lock may undo the first. */
export function commitUIPicks(key: string, doc: UIDocument, input: MultiChoice, edits: ReadonlyMap<string, boolean>,
  from?: unknown, contentRevision?: string | number, canCommit?: () => boolean): Promise<UIUserState | false> {
  return withCardLock(key, () => (!canCommit || canCommit()) && commitUIState(key, previous => {
    const picks = new Set(picksOrInitial(input, own(previous.values, input.id)))
    for (const [option, checked] of edits) {
      if (checked) picks.add(option); else picks.delete(option)
    }
    return { ...previous, values: { ...previous.values, [input.id]: [...picks] } }
  }, undefined, from, { doc, contentRevision }))
}

/** Stores the card's state. With `previous` (the state this view last had), only what changed from it is written, over a fresh
 *  read: entries another view or window changed meanwhile are kept. Without it, the whole state replaces the stored one.
 *  False = not stored (too big, storage full or denied, a newer-format record): the caller keeps what it would have dropped. */
export function writeUIState(key: string, state: UIUserState, storage?: Storage, from?: unknown, opts: WriteOptions = {}): boolean {
  return commitUIState(key, state, storage, from, opts) !== false
}
/** The merged state lets the writer show other windows' edits without waiting for its own storage event. */
function commitUIState(key: string, update: UIUserState | ((previous: UIUserState) => UIUserState), storage?: Storage, from?: unknown, opts: WriteOptions = {}): UIUserState | false {
  try {
    const target = storageOf(storage)
    migrateLegacy(target)
    listenAcrossWindows()
    const l = load(target, key)
    if (l.status === 'newer') return false
    // Do not replace an unknown set of answers with a partial edit.
    if (l.status === 'unreadable' && (opts.doc?.blocks.some(b => b.kind === 'form') ||
      opts.doc?.inputs.some(i => i.kind === 'choice' && i.multiple))) return false
    if (l.status === 'unreadable') { try { if (target.getItem(SET_ASIDE + key) === null) target.setItem(SET_ASIDE + key, l.raw) } catch { return false } }
    const env = l.status === 'ok' ? l.env : blank()
    const merged = () => opts.doc ? reconcileUIState(opts.doc, stateFrom(env), env.shape).state : stateFrom(env)
    const patch = typeof update === 'function' || opts.previous !== undefined
    const previous = opts.previous ?? (patch ? merged() : stateFrom(env))
    const state = typeof update === 'function' ? update(previous) : update
    if (new TextEncoder().encode(JSON.stringify(state)).length > MAX_STATE) return false
    const changes: Change[] = []
    for (const f of FIELDS) {
      const a = previous[f] as Rec, b = state[f] as Rec
      if (a === b) continue
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (sameEntry(a, b, k)) continue
        const input = f === 'values' && patch && opts.doc?.inputs.find(i => i.id === k)
        if (input && input.kind === 'choice' && input.multiple && Object.hasOwn(b, k)) {
          const before = picksOrInitial(input, own(previous.values, k)), after = own(state.values, k)
          if (!validPicks(input, after)) return false
          const stored = own(env.sem.values, k)
          const replace = stored !== undefined && !validPicks(input, stored)
          for (const option of replace ? input.options.map(o => o.id) : new Set([...before, ...after])) {
            const has = after.includes(option)
            if (!replace && has === before.includes(option)) continue
            const c: Change = { f, k, has, pick: { input, option } }
            c.base = own(env.by, slotOf(c))
            changes.push(c)
          }
          continue
        }
        changes.push({ f, k, has: Object.hasOwn(b, k), v: own(b, k), base: own(env.by, `${f}\u0000${k}`) })
      }
    }
    if (!changes.length) return merged()
    const id = writeId()
    if (!applyChanges(env, changes, id, opts.doc)) return false
    env.at = Date.now()
    if (opts.doc) env.schema = uiStateSchema(opts.doc)
    if (opts.contentRevision !== undefined) env.content = opts.contentRevision
    if (!put(target, key, env, l.status === 'absent' ? null : l.raw)) return false
    const now = Date.now(), list = (recent.get(key) || []).filter(r => now - r.at < RECENT_MS)
    list.push({ at: now, id, changes })
    recent.set(key, list)
    tell(key, from)
    return merged()
  } catch { return false /* Storage denied/full: in-memory interactions remain available. */ }
}

/** Another window wrote this card. Entries this window set lately that now read as they did before its write (the other
 *  window wrote a stale copy, not a change of its own) are put back. */
function repair(target: Storage, key: string): void {
  const now = Date.now(), mine = (recent.get(key) || []).filter(r => now - r.at < RECENT_MS)
  if (!mine.length) { recent.delete(key); return }
  recent.set(key, mine)
  const l = load(target, key)
  if (l.status !== 'ok') return
  const env = l.env, back: Change[] = []
  // Per entry: our latest change, every id we wrote it under, and the id it had before our first write still remembered.
  const slots = new Map<string, { id: string; c: Change; ours: Set<string>; base: string | undefined }>()
  for (const r of mine) for (const c of r.changes) {
    const slot = slotOf(c), had = slots.get(slot)
    if (had) { had.ours.add(r.id); had.id = r.id; had.c = c } else slots.set(slot, { id: r.id, c, ours: new Set([r.id]), base: c.base })
  }
  const ids = new Map<Change, string>()
  for (const [slot, { id, c, ours, base }] of slots) {
    const by = own(env.by, slot)
    if (by === id) continue // still ours
    // Back to an id from before our latest write (ours, or the one it had before we started): the other window wrote a stale
    // copy and never touched this entry. Any other id is a change of its own.
    if ((by !== undefined && ours.has(by)) || by === base) { back.push(c); ids.set(c, id) }
  }
  if (!back.length) return
  applyPicks(env, back, c => ids.get(c)!, true)
  // If every restoration conflicted with a newer shape or max, do not trigger another storage event.
  if (back.every(c => c.pick && own(env.by, slotOf(c)) !== ids.get(c))) return
  for (const c of back) {
    if (c.pick) continue
    const to = fieldOf(env, c.f)
    if (c.has) to[c.k] = c.v; else delete to[c.k]
    env.by[`${c.f}\u0000${c.k}`] = ids.get(c)!
    if (c.f === 'values' || c.f === 'vars') { if (c.shape) env.shape[c.f][c.k] = c.shape; else delete env.shape[c.f][c.k] }
  }
  env.at = now
  put(target, key, env, l.raw)
}
let listening = false
function listenAcrossWindows(): void {
  if (listening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  listening = true
  window.addEventListener('storage', (e: StorageEvent) => {
    if (!e.key?.startsWith(UI_STATE_PREFIX)) return
    const key = e.key.slice(UI_STATE_PREFIX.length)
    if (recent.get(key)?.some(r => r.changes.some(c => c.pick))) {
      void withCardLock(key, () => repair(localStorage, key)).then(() => tell(key, undefined))
      return
    }
    try { repair(localStorage, key) } catch { /* storage denied: the other window's state shows as it is */ }
    tell(key, undefined)
  })
}
/** For tests: another window's write to this card arrived. */
export function noteUIStateWrittenElsewhere(key: string, storage?: Storage): void {
  try { repair(storageOf(storage), key) } catch { /* as above */ }
  tell(key, undefined)
}

/** The chat was deleted: its cards' records go with it (saved widgets keep theirs). */
export function forgetUIStateForSession(sessionId: string, storage?: Storage): void {
  try {
    const target = storageOf(storage)
    migrateLegacy(target)
    for (const k of cardKeys(target)) {
      let scope: unknown
      try { scope = (JSON.parse(k) as unknown[])[0] } catch { continue }
      if (typeof scope === 'string' && scope.startsWith(`${sessionId}:`)) { target.removeItem(UI_STATE_PREFIX + k); target.removeItem(SET_ASIDE + k); recent.delete(k) }
    }
  } catch { /* storage denied: nothing was stored */ }
}
export function inputValues(doc: UIDocument, state: UIUserState): Record<string, UIInputValue> {
  return Object.fromEntries(doc.inputs.map(input => {
    const v = own(state.values, input.id)
    if (input.kind === 'choice' && input.multiple) return [input.id, picksOrInitial(input, v)]
    return [input.id, input.kind === 'choice'
      ? typeof v === 'string' && input.options.some(o => o.id === v) ? v : input.initial
      : typeof v === 'number' && Number.isFinite(v)
        ? snapUIValue(v, input)
        : input.initial]
  }))
}
/** Keep confirmed fields in the existing per-entry patch store. A colon cannot occur in a document id.
 * Fields are separate from expression inputs: a private answer cannot flow into a computed label or URL. */
export const formFieldKey = (block: string, field: UIFormField): string =>
  `form:${block}:${field.kind}:${field.id}${field.kind === 'choice' ? ':' + hash(JSON.stringify(field.options.map(o => o.id).sort())) : ''}`
export function confirmedField(values: UIUserState['values'], block: string, field: UIFormField): string {
  const value = own(values, formFieldKey(block, field))
  return typeof value === 'string' ? value : ''
}

export function formIssue(field: UIFormField, raw: string): 'required' | 'length' | 'choice' | 'date' | 'number' | 'min' | 'max' | 'step' | undefined {
  const value = raw.trim()
  if (!value) return field.required ? 'required' : undefined
  switch (field.kind) {
    case 'text': return raw.length > field.maxLength || /[\r\n]/.test(raw) ? 'length' : undefined
    case 'choice': return field.options.some(o => o.id === value) ? undefined : 'choice'
    case 'date': return validUIDate(value) ? undefined : 'date'
    case 'number': {
      if (value.length > UI_FORM_VALUE_LIMIT || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) return 'number'
      const n = Number(value)
      if (field.min !== undefined && n < field.min) return 'min'
      if (field.max !== undefined && n > field.max) return 'max'
      if (field.step !== undefined) {
        const ticks = (n - (field.min ?? 0)) / field.step
        if (!Number.isFinite(ticks) || Math.abs(ticks - Math.round(ticks)) > 1e-6) return 'step'
      }
    }
  }
}
/** State values for this render: what the buttons stored, else the document's initial values. */
export function stateVars(doc: UIDocument, state: UIUserState): Map<string, UIValue> {
  return new Map((doc.state || []).map(s => [s.id, Object.hasOwn(state.vars, s.id) ? state.vars[s.id] : s.initial]))
}
/** An expression condition that fails hides its block, like one that is false. */
export function visible(when: UICondition | undefined, values: Record<string, UIInputValue>, env?: DocumentEnv): boolean {
  if (!when) return true
  if ('expr' in when) { const c = env?.cell(when.expr); return !!c?.ok && c.value !== MISSING_FIELD && truthy(c.value) }
  return own(values, when.input) === when.equals
}
export type ShoppingRow = { key: string; itemId?: string; label: string; amount?: number; unit?: string; checked: boolean; shortfall?: number }
export function deriveChecklist(block: Extract<UIBlock, { kind: 'checklist' }>, values: Record<string, UIInputValue>, state: UIUserState, env?: DocumentEnv): ShoppingRow[] {
  const rows = new Map<string, ShoppingRow>()
  for (const item of block.items) {
    if (!visible(item.when, values, env)) continue
    const q = item.quantity
    const key = JSON.stringify([block.id, item.itemKey || item.id, q?.unit || null])
    const amount = q ? q.value * (q.scaleBy ? Number(own(values, q.scaleBy)) / q.base! : 1) : undefined
    const previous = rows.get(key)
    const label = env && item.label.includes('{{') ? env.text(item.label) : item.label // v2:条目文字里的 {{ }} 按当前值算成纯文字
    // A merged row has no single source id. Never substitute the grouping key for a document item id.
    rows.set(key, { key, itemId: previous ? undefined : item.id, label: previous?.label || label, amount: amount === undefined ? undefined : amount + (previous?.amount || 0), unit: q?.unit, checked: false })
  }
  return [...rows.values()].map(row => {
    const bought = own(state.purchased, row.key)
    const checked = row.amount === undefined ? bought === true : typeof bought === 'number' && bought + 1e-8 >= row.amount
    return { ...row, checked, shortfall: !checked && typeof bought === 'number' && bought > 0 && row.amount !== undefined ? Math.max(0, row.amount - bought) : undefined }
  })
}
export function formatUIQuantity(value: number): string { return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value) }

/** Entries one view of a card changed, per field: what it hands on when the card moves to another storage key. */
export type UITouched = Record<Field, Set<string>>
export const noTouches = (): UITouched => ({ values: new Set(), purchased: new Set(), expanded: new Set(), vars: new Set() })
export const touchedAny = (touched: UITouched): boolean => FIELDS.some(f => touched[f].size > 0)
export function noteUITouches(touched: UITouched, before: UIUserState, after: UIUserState): void {
  for (const f of FIELDS) {
    const a = before[f] as Rec, b = after[f] as Rec
    if (a === b) continue
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!sameEntry(a, b, k)) touched[f].add(k)
  }
}
/** The stored state with only the touched entries laid over it: set where the view has them, removed where it cleared them. */
export function overlayUIState(stored: UIUserState, local: UIUserState, touched: UITouched): UIUserState {
  const out: UIUserState = { values: { ...stored.values }, purchased: { ...stored.purchased }, expanded: { ...stored.expanded }, vars: { ...stored.vars } }
  for (const f of FIELDS) {
    const from = local[f] as Rec, to = out[f] as Rec
    for (const k of touched[f]) { if (Object.hasOwn(from, k)) to[k] = from[k]; else delete to[k] }
  }
  return out
}
/** A card moves from one storage key to another (a chat card saved as a widget): the entries changed under the old key
 *  go over the new key's stored state, once; the old entry is then dropped so it cannot override later changes.
 *  `local` = the state and touches of the view doing the move (covers cleared entries too); without it, what the old
 *  key stored (the card was not on screen when it moved). `doc` = the card's document: the moved fields keep its shapes. */
export function handOffUIState(from: string, to: string, local?: { state: UIUserState; touched: UITouched }, storage?: Storage, doc?: UIDocument): UIUserState {
  let target: Storage
  try { target = storageOf(storage) } catch { return local?.state ?? emptyUIState() }
  const stored = readUIState(to, target, doc)
  let had = false
  try { had = load(target, from).status === 'ok' } catch { /* storage denied */ }
  let next = stored
  if (local && touchedAny(local.touched)) next = overlayUIState(stored, local.state, local.touched)
  else if (had) {
    const old = readUIState(from, target, doc), touched = noTouches()
    for (const f of FIELDS) for (const k of Object.keys(old[f])) touched[f].add(k)
    next = overlayUIState(stored, old, touched)
  }
  // The old record goes only once the new one holds its entries; else it stays and the next hand-off tries again.
  const moved = next === stored || writeUIState(to, next, target, undefined, { doc, previous: stored })
  if (had && moved) try { target.removeItem(UI_STATE_PREFIX + from); recent.delete(from) } catch { /* storage denied */ }
  return next
}
