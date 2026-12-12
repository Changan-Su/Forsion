/** Chat card versions (#1090). Derived from the loaded transcript only. No model-supplied links or writes. */
import type { ToolEvent, UiMessage } from './clientTypes.js'
import { validateUIDocument, type UIDocument } from './intelligentUi.js'
import type { UIStateSeen } from './intelligentUiSnapshot.js'
import { isContinuationRow } from './turnResume.js'

/** The existing local state key. Chat scopes are sessionId:messageId, even when a provider reuses call ids. */
export const uiStateKey = (scope: string, callId: string, documentId: string): string => JSON.stringify([scope, callId, documentId, 1])

/** Only completed, successful documents can be carried or form a revision. */
export function intelligentDocOf(ev: ToolEvent): UIDocument | undefined {
  if (ev.name !== 'intelligent_ui' || !ev.done || ev.isError || typeof ev.result !== 'string' || /^Error[:\s]/i.test(ev.result) || !ev.arguments) return undefined
  try { return validateUIDocument(JSON.parse(JSON.parse(ev.arguments).document), { actions: true }) } catch { return undefined }
}

export const uiChecklists = (doc: UIDocument) => doc.blocks.flatMap(b => b.kind === 'checklist' ? [b] : [])

/** #1181 checklist evidence alone is sufficient for an unconfirmed hint, never for a version link. */
export function continues(earlier: UIDocument, later: UIDocument): boolean {
  const before = uiChecklists(earlier)
  if (!before.length) return false
  const ids = new Set(before.map(b => b.id)), labels = new Set(before.flatMap(b => b.items.map(i => i.label.trim())))
  return uiChecklists(later).some(b => ids.has(b.id) || new Set(b.items.map(i => i.label.trim()).filter(l => labels.has(l))).size >= 2)
}

export type UISurfaceRevision = Readonly<{
  surfaceId: string
  revision: number
  baseKey: string | null
  latestKey: string
}>

type SurfaceMessage = Pick<UiMessage, 'id' | 'role' | 'content'> & {
  toolEvents?: readonly ToolEvent[]
  uiCarry?: { cards: readonly UIStateSeen[]; unconfirmed?: readonly UIStateSeen[] }
  uiStateSeen?: readonly UIStateSeen[]
}
type Card = { key: string; doc: UIDocument }
const refKey = (r: UIStateSeen) => uiStateKey('', r.callId, r.documentId)

/**
 * Resolve receipts against cards strictly before their question. A receipt names no message: when the
 * same pair occurred twice, neither card is a proven source. Only extend a unique, current tip once
 * per answer. Multiple possible parents or children, stale bases and missing history start new surfaces.
 */
export function buildUISurfaces(
  sessionId: string, messages: readonly SurfaceMessage[], readDocument = intelligentDocOf,
): ReadonlyMap<string, UISurfaceRevision> {
  const revisions = new Map<string, UISurfaceRevision>()
  const latest = new Map<string, string>()
  const prior = new Map<string, Card | null>()
  let sources = new Set<Card>()
  const children = new Map<Card, Card | null>()

  const finishAnswer = () => {
    for (const [parent, child] of children) {
      if (!child) continue
      const base = revisions.get(parent.key)!
      if (latest.get(base.surfaceId) !== parent.key) continue
      revisions.set(child.key, { surfaceId: base.surfaceId, revision: base.revision + 1, baseKey: parent.key, latestKey: child.key })
      latest.set(base.surfaceId, child.key)
    }
    children.clear()
  }
  for (const message of messages) {
    if (message.role === 'user' && !isContinuationRow(message.content)) {
      finishAnswer()
      sources = new Set()
      for (const ref of message.uiCarry?.cards ?? message.uiStateSeen ?? []) {
        const source = prior.get(refKey(ref))
        if (source) sources.add(source)
      }
    }
    if (message.role !== 'assistant') continue
    for (const event of message.toolEvents ?? []) {
      const doc = readDocument(event)
      if (!doc) continue
      const key = uiStateKey(`${sessionId}:${message.id}`, event.id, doc.id)
      if (revisions.has(key)) continue
      const card = { key, doc }
      const ref = refKey({ callId: event.id, documentId: doc.id })
      prior.set(ref, prior.has(ref) ? null : card)
      revisions.set(key, { surfaceId: key, revision: 1, baseKey: null, latestKey: key })
      latest.set(key, key)
      const matches = [...sources].filter(source => continues(source.doc, doc))
      // A child matching two parents also makes both parents ambiguous for their other children.
      for (const parent of matches) children.set(parent, matches.length === 1 && !children.has(parent) ? card : null)
    }
  }
  finishAnswer()
  for (const [key, revision] of revisions) {
    const latestKey = latest.get(revision.surfaceId)!
    if (latestKey !== key) revisions.set(key, { ...revision, latestKey })
  }
  return revisions
}
