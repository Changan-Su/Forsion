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
import { validateUIDocument, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { documentEnv, sameValue, uiText, type UIRecordRow, type UIValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { UI_STATE_LIMITS, type UIStateChecklist, type UIStateSnapshot } from '../../../../tangu-agent/src/contracts/intelligentUiSnapshot'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { deriveChecklist, emptyUIState, formatUIQuantity, inputValues, readUIState, stateVars, uiStateKey, visible, type UIUserState } from './intelligentUiState'

type Locale = 'zh' | 'en'
/** One card's semantic state, without the identity the engine needs. */
export type UICardState = Pick<UIStateSnapshot, 'title' | 'inputs' | 'checklists' | 'state'>

const valueText = (v: UIValue): string => { try { return uiText(v) } catch { return JSON.stringify(v) } }

export function uiCardState(doc: UIDocument, state: UIUserState, locale: Locale, records?: readonly UIRecordRow[]): UICardState {
  const values = inputValues(doc, state)
  const vars = stateVars(doc, state)
  const env = documentEnv(doc, values, vars, locale, records)
  const inputs = doc.inputs.map(i => ({
    id: i.id,
    label: i.label,
    value: i.kind === 'choice' ? i.options.find(o => o.id === values[i.id])?.label ?? String(values[i.id]) : String(values[i.id]),
  }))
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
  const changed = (doc.state || []).filter(v => !sameValue(vars.get(v.id) ?? null, v.initial)).map(v => ({ id: v.id, value: valueText(vars.get(v.id) ?? null) }))
  return { title: doc.title, inputs, checklists, state: changed }
}

/** Same state → same signature. Identity is not part of it, so a card and its scan agree. */
export function uiCardSignature(s: UICardState): string {
  const text = JSON.stringify([s.inputs.map(i => [i.id, i.value]), s.checklists.map(c => [c.blockId, c.items.map(i => [i.id, i.done, i.remaining || '']), c.omitted || 0]), s.state.map(v => [v.id, v.value])])
  let h = 5381
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) | 0
  return `${(h >>> 0).toString(36)}:${text.length}`
}

// The signature each card had when the model last saw it. Absent = the document as the model wrote it.
const SENT = 'forsion_intelligent_ui_sent_v1'
function sentMap(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(SENT) || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}
export function markUICardsSent(entries: readonly { key: string; signature: string }[]): void {
  if (!entries.length) return
  try {
    const map = sentMap()
    for (const e of entries) { delete map[e.key]; map[e.key] = e.signature }
    const keys = Object.keys(map)
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete map[k]
    localStorage.setItem(SENT, JSON.stringify(map))
  } catch { /* storage denied: the next message may resend the same state, which is harmless */ }
}

export function intelligentDocOf(ev: ToolEvent): UIDocument | undefined {
  if (ev.name !== 'intelligent_ui' || !ev.done || ev.isError || typeof ev.result !== 'string' || /^Error[:\s]/i.test(ev.result) || !ev.arguments) return undefined
  try { return validateUIDocument(JSON.parse(JSON.parse(ev.arguments).document)) } catch { return undefined }
}

type ScanMessage = { id: string; role: string; toolEvents?: ToolEvent[] }
export type PendingUICard = { key: string; signature: string; snapshot: UIStateSnapshot }

/**
 * Cards in this conversation whose state changed since the model last saw it, newest first.
 * The key is the one the chat renders the card under (`${sessionId}:${messageId}`); saved widgets keep their
 * own key and are left to their own surface.
 */
export function pendingUICards(sessionId: string, messages: readonly ScanMessage[], locale: Locale, opts: { skip?: (ev: ToolEvent) => boolean; read?: (key: string) => UIUserState } = {}): PendingUICard[] {
  const read = opts.read ?? readUIState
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
      const now = uiCardState(doc, read(key), locale)
      const signature = uiCardSignature(now)
      if (signature === (sent[key] ?? uiCardSignature(uiCardState(doc, emptyUIState(), locale)))) continue
      out.push({ key, signature, snapshot: { v: 1, callId: ev.id, documentId: doc.id, ...now } })
    }
  }
  return out
}
