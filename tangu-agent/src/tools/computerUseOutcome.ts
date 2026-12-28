const OUTCOMES = ['not_sent', 'sent_unverified', 'confirmed', 'partial', 'unknown'] as const;
const REASONS = ['focus_changed', 'stale_state', 'policy', 'helper_unavailable', 'unsafe_text', 'cancelled'] as const;

export interface ComputerUseOutcomeReceipt {
  version: 1;
  outcome: typeof OUTCOMES[number];
  reason?: typeof REASONS[number];
}

/** Rebuild a plugin self-report without copying text, objects, or extension fields. */
export function sanitizeComputerUseOutcome(raw: unknown): ComputerUseOutcomeReceipt | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  try {
    if (Array.isArray(raw)) return undefined;
    const version = Object.getOwnPropertyDescriptor(raw, 'version')?.value;
    const outcome = Object.getOwnPropertyDescriptor(raw, 'outcome')?.value;
    const reasonField = Object.getOwnPropertyDescriptor(raw, 'reason');
    const reason = reasonField?.value;
    if (version !== 1 || !OUTCOMES.includes(outcome) ||
        (reasonField && (!('value' in reasonField) || (reason !== undefined && !REASONS.includes(reason))))) return undefined;
    return { version: 1, outcome, ...(reason !== undefined ? { reason } : {}) };
  } catch {
    return undefined;
  }
}
