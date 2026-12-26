import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStartupTiming } from './startupTiming'

function mainWindow() {
  const send = vi.fn()
  const visible = vi.fn(() => false)
  const win = Object.assign(new EventEmitter(), {
    isVisible: visible, isDestroyed: () => false, webContents: { send, isDestroyed: () => false },
  })
  return { win: win as unknown as BrowserWindow, visible, send }
}

describe('local desktop startup timing', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('records all six milestones from process start and defers a single write', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    let elapsed = 0
    const clock = vi.fn(() => ++elapsed)
    const { mark } = createStartupTiming(write, clock)
    mark('windowCreated')
    mark('firstFrame')
    mark('clickable')
    mark('engineReady')
    await vi.advanceTimersByTimeAsync(0)
    expect(write).not.toHaveBeenCalled()
    mark('inputReady')
    expect(write).not.toHaveBeenCalled()
    mark('windowCreated')
    mark('firstFrame')
    mark('engineReady')
    mark('inputReady')
    await vi.runAllTimersAsync()

    expect(clock).toHaveBeenCalledTimes(5)
    expect(write).toHaveBeenCalledTimes(1)
    const [samples] = write.mock.calls[0]
    expect(samples.map(s => s.stage)).toEqual(['processStart', 'windowCreated', 'firstFrame', 'clickable', 'engineReady', 'inputReady'])
    expect(samples[0].ms).toBe(0)
    for (const [index, sample] of samples.entries()) {
      expect(Number.isInteger(sample.ms)).toBe(true)
      if (index) expect(sample.ms).toBeGreaterThanOrEqual(samples[index - 1].ms!)
    }
  })

  it('keeps an early engine timestamp even when the splash still covers the window', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    let elapsed = 0
    const { mark } = createStartupTiming(write, () => ++elapsed)
    mark('windowCreated')
    mark('engineReady')
    mark('firstFrame')
    mark('engineReady')
    mark('clickable')
    mark('inputReady')
    await vi.runAllTimersAsync()
    const [samples] = write.mock.calls[0]
    expect(samples.map(s => s.stage)).toEqual(['processStart', 'windowCreated', 'engineReady', 'firstFrame', 'clickable', 'inputReady'])
    const offsets = samples.map(s => s.ms!)
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
  })

  it('waits for first paint and an actual show on a hidden launch', async () => {
    const { win, visible, send } = mainWindow()
    const timing = createStartupTiming(async () => {})
    timing.mark('windowCreated')
    timing.panelReady(win, () => true)
    expect(send).not.toHaveBeenCalled()
    timing.mark('firstFrame')
    win.emit('ready-to-show')
    await vi.runAllTimersAsync()
    expect(send).not.toHaveBeenCalled()
    visible.mockReturnValue(true)
    win.emit('show')
    expect(send.mock.calls).toEqual([['window:observeStartup']])
  })

  it('ignores a replaced window and observes a visible main window with an earlier first frame', () => {
    const old = mainWindow()
    const next = mainWindow()
    const timing = createStartupTiming(async () => {})
    timing.mark('windowCreated')
    timing.mark('firstFrame')
    let current = old.win
    timing.panelReady(old.win, () => current === old.win)
    current = next.win
    old.visible.mockReturnValue(true)
    old.win.emit('show')
    expect(old.send).not.toHaveBeenCalled()
    next.visible.mockReturnValue(true)
    timing.panelReady(next.win, () => true)
    expect(next.send).toHaveBeenCalledTimes(1)
  })

  it('starts the timeout after interaction is possible and leaves missing observations unknown', async () => {
    const write = vi.fn<Parameters<typeof createStartupTiming>[0]>(async () => {})
    const timing = createStartupTiming(write)
    timing.mark('windowCreated')
    timing.mark('clickable')
    timing.mark('firstFrame')
    timing.mark('inputReady')
    await vi.runAllTimersAsync()
    expect(write).not.toHaveBeenCalled()
    timing.mark('clickable')
    await vi.runAllTimersAsync()
    expect(write.mock.calls[0][0].slice(-2)).toEqual([
      { stage: 'engineReady', ms: null }, { stage: 'inputReady', ms: null },
    ])
    const { win, visible, send } = mainWindow()
    visible.mockReturnValue(true)
    timing.panelReady(win, () => true)
    expect(send).not.toHaveBeenCalled()
  })

  it('discards a failed local write without retrying on later signals', async () => {
    const write = vi.fn(async () => { throw new Error('unavailable') })
    const { mark } = createStartupTiming(write)
    mark('windowCreated')
    mark('firstFrame')
    mark('clickable')
    await vi.runAllTimersAsync()
    mark('inputReady')
    mark('engineReady')
    await vi.runAllTimersAsync()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('does not interrupt window startup if the renderer has gone away', () => {
    const { win, send, visible } = mainWindow()
    const timing = createStartupTiming(async () => {})
    timing.mark('windowCreated')
    timing.mark('firstFrame')
    visible.mockReturnValue(true)
    send.mockImplementation(() => { throw new Error('unavailable') })
    expect(() => timing.panelReady(win, () => true)).not.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })
})
