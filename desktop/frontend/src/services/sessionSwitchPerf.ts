/** Opt-in, privacy-safe marks for measuring a session switch.
 * Enable from DevTools with `globalThis.__FORSION_SESSION_PERF__ = true`.
 * Marks contain only a local sequence and a phase, never session data. */
let nextSequence = 0
let currentSequence = 0
let pending = false

function enabled(): boolean {
  return (globalThis as { __FORSION_SESSION_PERF__?: boolean }).__FORSION_SESSION_PERF__ === true
}

function mark(phase: string, sequence: number): void {
  if (!enabled() || typeof performance === 'undefined' || typeof performance.mark !== 'function') return
  performance.mark(`tangu-session|${sequence}|${phase}`)
}

export function beginSessionSwitch(): void {
  currentSequence = ++nextSequence
  pending = true
  mark('open', currentSequence)
}

export function prepareSessionSwitch(): void {
  if (!pending) beginSessionSwitch()
}

export function markSessionSwitch(phase: 'active' | 'history-request' | 'history-ready' | 'visible' | 'usable'): void {
  if (!currentSequence) return
  mark(phase, currentSequence)
  if (phase === 'active') pending = false
}
