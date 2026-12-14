// A gap report, never an attestation. A displayed file alone cannot verify its contents.
export type DeliveryStop = 'normal' | 'iteration_limit' | 'output_limit' | 'repeated_failure' | 'recovery_exhausted'
export type DeliveryKind = 'client_capture' | 'file'
export interface DeliveryArtifact {
  runId: string
  callId: string
  sha256: string
  source: 'browser_capture' | 'image_tool' | 'written_file' | 'unknown'
  producerCallId?: string
  producerRunId?: string
  targetId?: string
}
export interface Delivery {
  v: 1
  finalMessageId: string
  stopReason: DeliveryStop
  limit?: { source: string; turns: number }
  items: Array<{
    id: DeliveryKind
    state: 'handoff' | 'pending'
    missingCode: 'capture_unverified' | 'file_missing' | 'contents_unverified'
    nextAction: 'capture_and_read_back' | 'share_file' | 'check_contents'
    evidenceIds: string[]
  }>
  scopeId?: string
  remainingIds?: DeliveryKind[]
  // A captured preview is not proof of what happened in the target application.
  captures?: Array<{ runId: string; callId: string; source: 'browser_capture' | 'desk_preview'; targetId: string; sha256: string; observedAt: number }>
  prior?: Array<{ messageId: string; callId: string; outcome: 'recorded' | 'unknown' | 'not_started' | 'written' }>
  evidence: Array<{ id: string; messageId: string; check: 'display'; index: number; observedAt: number; artifact?: DeliveryArtifact }>
}


export const CAPTURE_TTL_MS = 120_000
const validId = (v: unknown) => typeof v === 'string' && !!v
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const timestamp = (v: number) => Number.isSafeInteger(v) && v > 0

function validBinding(d: Delivery, runId: string, e: Delivery['evidence'][number]) {
  const a = e.artifact
  if (!a || !validId(a.callId) || a.runId !== runId || !hash(a.sha256)) return false
  if (a.source === 'written_file') return validId(a.producerCallId) && validId(a.producerRunId)
  if (a.source === 'image_tool' || a.source === 'unknown') return !a.producerCallId && !a.targetId
  if (a.source !== 'browser_capture' || !hash(a.targetId) || !validId(a.producerCallId) || !Array.isArray(d.captures)) return false
  const matches = d.captures.filter(c => c?.callId === a.producerCallId)
  const c = matches[0]
  return matches.length === 1 && c.source === a.source && c.runId === runId && c.targetId === a.targetId &&
    c.sha256 === a.sha256 && timestamp(c.observedAt) && timestamp(e.observedAt) &&
    c.observedAt <= e.observedAt && e.observedAt - c.observedAt < CAPTURE_TTL_MS
}

// Recheck the actual opened bytes, not a digest copied from a card. The TTL
// applies at display time. History never grants a new capture or a new action.
export function deliveryArtifactFor(d: Delivery, runId: string, messageId: string, index: number, openedSha256: string) {
  if (d?.v !== 1 || !Array.isArray(d.evidence) || !runId || !messageId || !Number.isSafeInteger(index) || index < 0 || !hash(openedSha256)) return
  const matches = d.evidence.filter(e => e?.messageId === messageId && e.index === index)
  const e = matches[0]
  if (matches.length === 1 && e.check === 'display' && e.artifact?.sha256 === openedSha256 && validBinding(d, runId, e)) return e.artifact
}

// Old v1 projections without artifacts are still useful as gap reports.
export function validDelivery(d: Delivery, runId: string) {
  if (d?.v !== 1 || !validId(runId) || !validId(d.finalMessageId) || !Array.isArray(d.items) || !Array.isArray(d.evidence) ||
      !['normal', 'iteration_limit', 'output_limit', 'repeated_failure', 'recovery_exhausted'].includes(d.stopReason)) return false
  if (d.captures !== undefined && (!Array.isArray(d.captures) || !d.captures.every(c => c?.runId === runId &&
    validId(c.callId) && hash(c.sha256) && hash(c.targetId) && timestamp(c.observedAt) &&
    (c.source === 'browser_capture' || c.source === 'desk_preview')))) return false
  const ids = new Set<string>()
  const cards = new Set<string>()
  for (const e of d.evidence) {
    if (!e || e.check !== 'display' || !validId(e.messageId) || !validId(e.id) || ids.has(e.id) ||
        !Number.isSafeInteger(e.index) || e.index < 0 || !timestamp(e.observedAt) ||
        (e.artifact !== undefined && !validBinding(d, runId, e))) return false
    const key = JSON.stringify([e.messageId, e.index])
    if (cards.has(key)) return false
    cards.add(key)
    ids.add(e.id)
  }
  return d.items.every(i => {
    if (!i || !Array.isArray(i.evidenceIds) || !i.evidenceIds.every(id => ids.has(id))) return false
    if (i.id === 'client_capture') return i.state === 'handoff' && i.missingCode === 'capture_unverified' &&
      i.nextAction === 'capture_and_read_back' && !i.evidenceIds.length
    if (i.id !== 'file') return false
    return i.evidenceIds.length ? i.state === 'pending' && i.missingCode === 'contents_unverified' && i.nextAction === 'check_contents'
      : i.state === 'handoff' && i.missingCode === 'file_missing' && i.nextAction === 'share_file'
  })
}
