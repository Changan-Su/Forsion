// A gap report, never an attestation. A displayed file alone cannot verify its contents.
export type DeliveryStop = 'normal' | 'iteration_limit' | 'output_limit' | 'repeated_failure' | 'recovery_exhausted'
export type DeliveryKind = 'client_capture' | 'file'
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
  evidence: Array<{ id: string; messageId: string; check: 'display'; index: number; observedAt: number }>
}
