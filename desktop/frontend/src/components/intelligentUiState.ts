import { snapUIValue, type UIBlock, type UICondition, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { truthy, uiValueIssue, type DocumentEnv, type UIValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'

export type UIUserState = {
  values: Record<string, string | number>
  purchased: Record<string, number | true>
  expanded: Record<string, boolean>
  /** v2 state values the card's buttons changed. Derived values are never stored. */
  vars: Record<string, UIValue>
}
export const emptyUIState = (): UIUserState => ({ values: {}, purchased: {}, expanded: {}, vars: {} })
const STORAGE = 'forsion_intelligent_ui_v1'
const MAX_STATE = 65_536
type Entry = { key: string; state: UIUserState }
export const uiStateKey = (scope: string, callId: string, documentId: string): string => JSON.stringify([scope, callId, documentId, 1])
/** list = a plan's checklist opened from its one-line row (#1097); display state like the rest, never sent to the model. */
export const uiExpansionKey = (kind: 'source' | 'disclosure' | 'image' | 'list', blockId: string, resourceId?: string): string => JSON.stringify([kind, blockId, resourceId || null])
function stateOf(raw: unknown): UIUserState {
  const out = emptyUIState()
  if (!raw || typeof raw !== 'object') return out
  for (const field of ['values', 'purchased', 'expanded', 'vars'] as const) {
    const v = (raw as Record<string, unknown>)[field]
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue
    for (const [k, x] of Object.entries(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 240) continue
      if (field === 'values' && (typeof x === 'string' && x.length <= 80 || typeof x === 'number' && Number.isFinite(x))) out.values[k] = x as string | number
      if (field === 'purchased' && (x === true || typeof x === 'number' && Number.isFinite(x) && x >= 0)) out.purchased[k] = x
      if (field === 'expanded' && typeof x === 'boolean') out.expanded[k] = x
      if (field === 'vars' && !uiValueIssue(x)) out.vars[k] = x as UIValue
    }
  }
  return out
}
function entries(storage: Storage): Entry[] {
  const raw = storage.getItem(STORAGE)
  if (!raw || raw.length > MAX_STATE * 48) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  return Array.isArray(parsed) ? parsed.filter((v): v is Entry => !!v && typeof v.key === 'string' && v.key.length < 1000).slice(-48) : []
}
export function readUIState(key: string, storage?: Storage): UIUserState {
  try { return stateOf(entries(storage ?? localStorage).find(e => e.key === key)?.state) } catch { return emptyUIState() }
}
// One saved widget can be on screen in several places (chat, card rail, dashboard) under one key.
// A write tells the others to re-read, so none of them writes its stale snapshot back over it.
const readers = new Set<(key: string, from: unknown) => void>()
export function subscribeUIState(fn: (key: string, from: unknown) => void): () => void {
  readers.add(fn)
  return () => { readers.delete(fn) }
}
export function writeUIState(key: string, state: UIUserState, storage?: Storage, from?: unknown): void {
  try {
    if (new TextEncoder().encode(JSON.stringify(state)).length > MAX_STATE) return
    const target = storage ?? localStorage
    target.setItem(STORAGE, JSON.stringify([...entries(target).filter(e => e.key !== key).slice(-47), { key, state }]))
    queueMicrotask(() => { for (const f of readers) f(key, from) })
  } catch { /* Storage denied/full: in-memory interactions remain available. */ }
}
export function inputValues(doc: UIDocument, state: UIUserState): Record<string, string | number> {
  return Object.fromEntries(doc.inputs.map(input => {
    const v = state.values[input.id]
    return [input.id, input.kind === 'choice'
      ? input.options.some(o => o.id === v) ? v : input.initial
      : typeof v === 'number' && Number.isFinite(v)
        ? snapUIValue(v, input)
        : input.initial]
  }))
}
/** State values for this render: what the buttons stored, else the document's initial values. */
export function stateVars(doc: UIDocument, state: UIUserState): Map<string, UIValue> {
  return new Map((doc.state || []).map(s => [s.id, Object.hasOwn(state.vars, s.id) ? state.vars[s.id] : s.initial]))
}
/** An expression condition that fails hides its block, like one that is false. */
export function visible(when: UICondition | undefined, values: Record<string, string | number>, env?: DocumentEnv): boolean {
  if (!when) return true
  if ('expr' in when) { const c = env?.cell(when.expr); return !!c?.ok && truthy(c.value) }
  return values[when.input] === when.equals
}
export type ShoppingRow = { key: string; label: string; amount?: number; unit?: string; checked: boolean; shortfall?: number }
export function deriveChecklist(block: Extract<UIBlock, { kind: 'checklist' }>, values: Record<string, string | number>, state: UIUserState, env?: DocumentEnv): ShoppingRow[] {
  const rows = new Map<string, ShoppingRow>()
  for (const item of block.items) {
    if (!visible(item.when, values, env)) continue
    const q = item.quantity
    const key = JSON.stringify([block.id, item.itemKey || item.id, q?.unit || null])
    const amount = q ? q.value * (q.scaleBy ? Number(values[q.scaleBy]) / q.base! : 1) : undefined
    const previous = rows.get(key)
    const label = env && item.label.includes('{{') ? env.text(item.label) : item.label // v2:条目文字里的 {{ }} 按当前值算成纯文字
    rows.set(key, { key, label: previous?.label || label, amount: amount === undefined ? undefined : amount + (previous?.amount || 0), unit: q?.unit, checked: false })
  }
  return [...rows.values()].map(row => {
    const bought = state.purchased[row.key]
    const checked = row.amount === undefined ? bought === true : typeof bought === 'number' && bought + 1e-8 >= row.amount
    return { ...row, checked, shortfall: !checked && typeof bought === 'number' && bought > 0 && row.amount !== undefined ? Math.max(0, row.amount - bought) : undefined }
  })
}
export function formatUIQuantity(value: number): string { return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value) }

const FIELDS = ['values', 'purchased', 'expanded', 'vars'] as const
/** Entries one view of a card changed, per field: what it hands on when the card moves to another storage key. */
export type UITouched = Record<(typeof FIELDS)[number], Set<string>>
export const noTouches = (): UITouched => ({ values: new Set(), purchased: new Set(), expanded: new Set(), vars: new Set() })
export const touchedAny = (touched: UITouched): boolean => FIELDS.some(f => touched[f].size > 0)
const sameEntry = (a: Record<string, unknown>, b: Record<string, unknown>, k: string): boolean =>
  Object.hasOwn(a, k) ? Object.hasOwn(b, k) && (Object.is(a[k], b[k]) || JSON.stringify(a[k]) === JSON.stringify(b[k])) : !Object.hasOwn(b, k)
export function noteUITouches(touched: UITouched, before: UIUserState, after: UIUserState): void {
  for (const f of FIELDS) {
    const a = before[f] as Record<string, unknown>, b = after[f] as Record<string, unknown>
    if (a === b) continue
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!sameEntry(a, b, k)) touched[f].add(k)
  }
}
/** The stored state with only the touched entries laid over it: set where the view has them, removed where it cleared them. */
export function overlayUIState(stored: UIUserState, local: UIUserState, touched: UITouched): UIUserState {
  const out: UIUserState = { values: { ...stored.values }, purchased: { ...stored.purchased }, expanded: { ...stored.expanded }, vars: { ...stored.vars } }
  for (const f of FIELDS) {
    const from = local[f] as Record<string, unknown>, to = out[f] as Record<string, unknown>
    for (const k of touched[f]) { if (Object.hasOwn(from, k)) to[k] = from[k]; else delete to[k] }
  }
  return out
}
/** A card moves from one storage key to another (a chat card saved as a widget): the entries changed under the old key
 *  go over the new key's stored state, once; the old entry is then dropped so it cannot override later changes.
 *  `local` = the state and touches of the view doing the move (covers cleared entries too); without it, what the old
 *  key stored (the card was not on screen when it moved). */
export function handOffUIState(from: string, to: string, local?: { state: UIUserState; touched: UITouched }, storage?: Storage): UIUserState {
  const target = storage ?? localStorage
  const stored = readUIState(to, target)
  let had = false
  try { had = entries(target).some(e => e.key === from) } catch { /* storage denied */ }
  let next = stored
  if (local && touchedAny(local.touched)) next = overlayUIState(stored, local.state, local.touched)
  else if (had) {
    const old = readUIState(from, target), touched = noTouches()
    for (const f of FIELDS) for (const k of Object.keys(old[f])) touched[f].add(k)
    next = overlayUIState(stored, old, touched)
  }
  if (next !== stored) writeUIState(to, next, target)
  if (had) try { target.setItem(STORAGE, JSON.stringify(entries(target).filter(e => e.key !== from))) } catch { /* storage denied */ }
  return next
}
