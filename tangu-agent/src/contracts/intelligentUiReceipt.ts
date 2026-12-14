/**
 * The receipt for card state a message carried (#1097 IUI-10, step 2).
 *
 * A message typed after the user ticked a card carries that card's state (`ui_state`, #1086 03a); the engine answers
 * with the cards that went into the model's context (`uiStateSeen`). This turns that into what the chat shows under
 * the message, "Carried your ticks from <title> · N done": the card as it was when the message was sent, not as it is
 * now. The same summary comes from the run response while sending and from the messages endpoint when the chat is
 * reopened (the state itself is stored only on the run: agent_runs.input.uiState).
 */
import type { UIStateSeen, UIStateSnapshot } from './intelligentUiSnapshot.js'

/** Done items named in the receipt; the rest are counted. */
export const UI_RECEIPT_LABELS = 12

export type UIStateReceiptCard = UIStateSeen & {
  title: string
  pendingInputs?: number
  /** Checklists on the card. 0 = only inputs or values changed: the receipt does not speak of ticks. */
  lists: number
  done: number
  total: number
  /** Labels of the done items, in card order, at most UI_RECEIPT_LABELS. */
  doneLabels: string[]
}

/** An older engine's card-level acknowledgement cannot confirm individual form answers. */
export function pendingInputIds(card: UIStateSnapshot, seen: UIStateSeen): string[] | undefined {
  if (!Array.isArray(seen.inputIds)) return card.inputs.some(i => i.id.startsWith('form:')) ? undefined : []
  const included = new Set(seen.inputIds)
  return card.inputs.filter(i => !included.has(i.id)).map(i => i.id)
}

/** Cards that were seen, summarised from what was sent. Order follows `seen` (newest card first). */
export function uiStateReceipt(sent: readonly UIStateSnapshot[], seen: readonly UIStateSeen[]): UIStateReceiptCard[] {
  const out: UIStateReceiptCard[] = []
  for (const s of seen) {
    const card = sent.find(c => c.callId === s.callId && c.documentId === s.documentId)
    if (!card) continue
    const pending = pendingInputIds(card, s)
    if (!pending) continue
    const items = card.checklists.flatMap(c => c.items)
    const done = items.filter(i => i.done)
    out.push({
      callId: card.callId, documentId: card.documentId, title: card.title, lists: card.checklists.length,
      ...(s.inputIds ? { inputIds: s.inputIds } : {}),
      ...(pending.length ? { pendingInputs: pending.length } : {}),
      done: done.length, total: card.checklists.reduce((n, c) => n + c.items.length + (c.omitted || 0), 0),
      doneLabels: done.slice(0, UI_RECEIPT_LABELS).map(i => i.label),
    })
  }
  return out
}
