import { describe, expect, it, vi } from 'vitest'
import { createLocalBrakeGate } from './localBrakeGate'

describe('local acoustic brake debounce', () => {
  it('waits for the confirmation window and emits once', () => {
    vi.useFakeTimers()
    try {
      const run = vi.fn()
      const gate = createLocalBrakeGate(120)
      gate.arm(run)
      expect(run).not.toHaveBeenCalled()
      vi.advanceTimersByTime(119)
      expect(run).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(run).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(300)
      expect(run).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('cancels a likely playback-only onset and invalidates an earlier timer', () => {
    vi.useFakeTimers()
    try {
      const run = vi.fn()
      const gate = createLocalBrakeGate(120)
      gate.arm(run)
      gate.cancel()
      vi.advanceTimersByTime(200)
      expect(run).not.toHaveBeenCalled()
      gate.arm(run)
      gate.arm(run)
      vi.advanceTimersByTime(120)
      expect(run).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
})
