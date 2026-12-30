/**
 * The semantic state of native Intelligent UI cards, for the model (#1086, 03a).
 *
 * A card keeps what the user did on it (values, ticks, button-changed state) in this client only. Two paths hand it on:
 *  - the card's own model action writes it into the visible follow-up message;
 *  - a message typed in the composer carries each card the user changed since the model last saw it (`ui_state`),
 *    which the engine adds to that run's context as data.
 * "Last saw" is a signature per card, so an unchanged card is never resent and a change made after a send is.
 * Folds and zoom are display state and stay out.
 */
import { intelligentDocOf } from '../../../../tangu-agent/src/contracts/intelligentUiSurface'
import type { UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { documentEnv, sameValue, uiText, type UIRecordRow, type UIValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { UI_STATE_LIMITS, type UIStateChecklist, type UIStateSeen, type UIStateSnapshot } from '../../../../tangu-agent/src/contracts/intelligentUiSnapshot'
import { pendingInputIds } from '../../../../tangu-agent/src/contracts/intelligentUiReceipt'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { confirmedField, formIssue, deriveChecklist, emptyUIState, formatUIQuantity, inputValues, readUIStateIfKnown, stateVars, uiStateKey, visible, type UIUserState } from './intelligentUiState'

type Locale = 'zh' | 'en'
/** One card's semantic state, without the identity the engine needs. `canon` is its raw form (option ids, typed values):
 *  what the signature is taken from, never sent. */
export type UICardState = Pick<UIStateSnapshot, 'title' | 'inputs' | 'checklists' | 'state'> & { canon: string }

const valueText = (v: UIValue): string => { try { return uiText(v) } catch { return JSON.stringify(v) } }

export function uiCardState(doc: UIDocument, state: UIUserState, locale: Locale, records?: readonly UIRecordRow[], table = false): UICardState {
  const values = inputValues(doc, state)
  const vars = stateVars(doc, state)
  const env = documentEnv(doc, values, vars, locale, records, table)
  const inputs: UICardState['inputs'] = []
  const rawInputs: [string, UIValue][] = []
  for (const i of doc.inputs) {
    const raw = values[i.id]
    if (i.kind === 'choice' && i.multiple && Array.isArray(raw) && raw.length < i.min) continue
    const label = (id: string) => i.kind === 'choice' ? i.options.find(o => o.id === id)?.label ?? id : id
    // Eight 160-character labels fit the snapshot value budget even when they contain quotes.
    const value = Array.isArray(raw) ? raw.map(label).join(' · ') || '[]' : label(String(raw))
    inputs.push({ id: i.id, label: i.label, value })
    rawInputs.push([i.id, raw])
  }
  for (const block of doc.blocks) {
    if (block.kind !== 'form') continue
    const fields = block.fields.map(field => ({ field, raw: confirmedField(state.values, block.id, field) }))
    if (fields.some(({ field, raw }) => formIssue(field, raw))) continue
    for (const { field, raw } of fields) {
      if (!raw.trim()) continue
      const id = `form:${field.id}`
      const value = field.kind === 'choice' ? field.options.find(o => o.id === raw.trim())!.label : raw
      inputs.push({ id, label: field.label, value })
      rawInputs.push([id, raw])
    }
  }
  const checklists: UIStateChecklist[] = []
  for (const block of doc.blocks) {
    if (block.kind !== 'checklist' || !visible(block.when, values, env)) continue
    const rows = deriveChecklist(block, values, state, env)
    const items = rows.slice(0, UI_STATE_LIMITS.items).map(row => {
      let id = row.key
      try { const k = JSON.parse(row.key); if (Array.isArray(k) && typeof k[1] === 'string') id = k[1] } catch { /* the row key itself */ }
      const amount = row.amount === undefined ? '' : ` ${formatUIQuantity(row.amount)} ${row.unit || ''}`.trimEnd()
      return { id, label: `${row.label}${amount}`, done: row.checked, ...(row.shortfall !== undefined ? { remaining: `${formatUIQuantity(row.shortfall)} ${row.unit || ''}`.trim() } : {}) }
    })
    if (!items.length) continue
    const omitted = rows.length - items.length
    checklists.push({ blockId: block.id, ...(block.title ? { title: block.title } : {}), items, ...(omitted > 0 ? { omitted } : {}) })
  }
  // Only what the buttons changed: the model wrote the initial values itself.
  const moved = (doc.state || []).filter(v => !sameValue(vars.get(v.id) ?? null, v.initial))
  const changed = moved.map(v => ({ id: v.id, value: valueText(vars.get(v.id) ?? null) }))
  const canon = JSON.stringify([
    rawInputs,
    checklists.map(c => [c.blockId, c.items.map(i => [i.id, i.done, i.remaining ?? null]), c.omitted ?? 0]),
    moved.map(v => [v.id, vars.get(v.id) ?? null]),
  ])
  return { title: doc.title, inputs, checklists, state: changed, canon }
}

/** Same state → same signature (53-bit hash of the raw form). Identity is not part of it, so a card and its scan agree. */
export function uiCardSignature(s: UICardState): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < s.canon.length; i++) { const c = s.canon.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677) }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}:${s.canon.length}`
}

// The signature each card had when the model last saw it. Absent = the document as the model wrote it.
const SENT = 'forsion_intelligent_ui_sent_v1'
// A partial receipt stores field ids alongside the hash, never the user's answers.
type PartialReceipt = { signature: string; pending: string[] }
function sentMap(): Record<string, string | PartialReceipt> | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(SENT) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined
  } catch { return undefined }
}
// A card's follow-up button already wrote this state into its visible message. The send that carries that message skips the
// card (no duplicate) and marks it seen once the run starts; if that send fails, the card is pending again for the next one.
const inMessage = new Map<string, string>()
export function noteUICardInMessage(key: string, signature: string): void { inMessage.set(key, signature) }

export function markUICardsSent(entries: readonly { key: string; signature: string; pending?: string[] }[]): void {
  if (!entries.length) return
  try {
    const map = sentMap()
    if (!map) return
    for (const e of entries) {
      delete map[e.key]
      map[e.key] = e.pending?.length ? { signature: e.signature, pending: e.pending } : e.signature
    }
    const keys = Object.keys(map)
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete map[k]
    localStorage.setItem(SENT, JSON.stringify(map))
  } catch { /* storage denied: the next message may resend the same state, which is harmless */ }
}

/** The message that carried these cards is gone (retry, edit and resend, regenerate): its run's context went with it, so they
 *  count as unseen again and the resend carries them (#1097). */
export function forgetUICardsSent(keys: readonly string[]): void {
  if (!keys.length) return
  try {
    const map = sentMap()
    if (!map) return
    for (const k of keys) delete map[k]
    localStorage.setItem(SENT, JSON.stringify(map))
  } catch { /* storage denied: the resend may go without the card; the next message carries it */ }
}

export { intelligentDocOf }

type ScanMessage = { id: string; role: string; toolEvents?: ToolEvent[] }
/** carried: the state is in this message's own text (the card's button); not sent again as `ui_state`. */
export type PendingUICard = { key: string; signature: string; snapshot: UIStateSnapshot; carried?: boolean; pending?: string[] }

/** Which pending cards to mark seen once a run started: those its text carried and those the engine receipted. */
export function seenUICards(cards: readonly PendingUICard[], receipt: readonly UIStateSeen[] | undefined): PendingUICard[] {
  return cards.flatMap(c => {
    if (c.carried) return [c]
    const seen = receipt?.find(r => r.callId === c.snapshot.callId && r.documentId === c.snapshot.documentId)
    if (!seen) return []
    const pending = pendingInputIds(c.snapshot, seen)
    if (!pending) return []
    return [pending.length ? { ...c, pending } : c]
  })
}

/**
 * Cards in this conversation whose state changed since the model last saw it, newest first. Known limits: only messages
 * loaded in the store are scanned (a card ticked on an older transcript page waits until it is loaded), and a message sent
 * while a run is working steers that run without card state (it goes with the next started run).
 * The key is the one the chat renders the card under (`${sessionId}:${messageId}`); saved widgets keep their
 * own key and are left to their own surface.
 */
export function pendingUICards(sessionId: string, messages: readonly ScanMessage[], locale: Locale, opts: { skip?: (ev: ToolEvent) => boolean; read?: (key: string, doc: UIDocument) => UIUserState } = {}): PendingUICard[] {
  const read = opts.read ?? ((key: string, doc: UIDocument) => readUIStateIfKnown(key, undefined, doc))
  const sent = sentMap()
  const out: PendingUICard[] = []
  for (let m = messages.length - 1, seen = 0; m >= 0 && seen < 40 && out.length < UI_STATE_LIMITS.cards; m--) {
    const msg = messages[m]
    if (msg.role !== 'assistant' || !msg.toolEvents?.length) continue
    seen++
    for (const ev of [...msg.toolEvents].reverse()) {
      if (out.length >= UI_STATE_LIMITS.cards) break
      if (opts.skip?.(ev)) continue
      const doc = intelligentDocOf(ev)
      if (!doc) continue
      const key = uiStateKey(`${sessionId}:${msg.id}`, ev.id, doc.id)
      const stored = read(key, doc)
      if (!stored) continue
      const now = uiCardState(doc, stored, locale)
      const signature = uiCardSignature(now)
      const last = sent?.[key]
      if (signature === (last ?? uiCardSignature(uiCardState(doc, emptyUIState(), locale)))) continue
      // A full resend in the same order would lose the same fields on every turn. On an edit, send
      // the current values again, giving previously omitted fields priority over the others.
      let inputs = now.inputs
      if (last && typeof last === 'object' && Array.isArray(last.pending) && last.pending.length) {
        const waiting = new Set(last.pending)
        const first = inputs.filter(i => waiting.has(i.id))
        if (first.length) inputs = signature === last.signature ? first : [...first, ...inputs.filter(i => !waiting.has(i.id))]
      }
      // The engine trims from the tail. One confirmed form (at most six short answers)
      // fits in full at the front. Keep this order local to the outgoing snapshot so
      // existing signatures and partial receipts still match after an upgrade.
      const form = inputs.filter(i => i.id.startsWith('form:'))
      if (form.length) inputs = [...form, ...inputs.filter(i => !i.id.startsWith('form:'))]
      // Read once: this send carries the button's message, or the note is stale and the card goes as ui_state.
      const carried = inMessage.get(key) === signature
      inMessage.delete(key)
      out.push({ key, signature, snapshot: { v: 1, callId: ev.id, documentId: doc.id, title: now.title, inputs, checklists: now.checklists, state: now.state }, ...(carried ? { carried } : {}) })
    }
  }
  return out
}
