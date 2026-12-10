import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMiniResizeBacking, miniFrameCoversEdges } from './miniResizeBacking'

const initialBounds = { x: 20, y: 40, width: 400, height: 220 }
const nextBounds = { ...initialBounds, width: 500 }

function fixture(hidden = false) {
  const callbacks: Array<(size: { width: number; height: number }) => void> = []
  const stop = vi.fn()
  const showBacking = vi.fn()
  const hideBacking = vi.fn()
  const backing = createMiniResizeBacking({
    showBacking,
    hideBacking,
    watchPresentedFrames: (callback) => { callbacks.push(callback); return stop },
    canClearWithoutFrame: () => hidden,
  })
  return { backing, callbacks, showBacking, hideBacking, stop }
}

afterEach(() => vi.useRealTimers())

describe('Windows Mini resize backing', () => {
  it('rejects a full-sized captured buffer that still has a transparent edge strip', () => {
    const size = { width: 320, height: 240 }
    const bitmap = Buffer.alloc(size.width * size.height * 4, 255)
    expect(miniFrameCoversEdges(bitmap, size, 16)).toBe(true)
    for (let y = 26; y < 35; y++) bitmap[((y + 1) * size.width - 1) * 4 + 3] = 0
    expect(miniFrameCoversEdges(bitmap, size, 16)).toBe(false)
  })

  it('keeps the theme colour until the released size is actually presented', () => {
    const { backing, callbacks, showBacking, hideBacking, stop } = fixture()
    backing.setColor('#112233')
    expect(showBacking).not.toHaveBeenCalled()
    backing.update(initialBounds, 16)
    backing.update(nextBounds, 16)
    backing.settle({ width: 800, height: 440 }, 20)
    callbacks[0]({ width: 799, height: 440 })
    expect(showBacking.mock.calls).toEqual([[initialBounds, 16, '#112233'], [nextBounds, 16, '#112233']])
    expect(hideBacking).not.toHaveBeenCalled()
    callbacks[0]({ width: 800, height: 440 })
    expect(hideBacking).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('cancels the old release when a new drag starts and clears on docking or reload', () => {
    vi.useFakeTimers()
    const { backing, callbacks, showBacking, hideBacking, stop } = fixture()
    backing.update(initialBounds, 16)
    backing.settle({ width: 300, height: 200 }, 16)
    backing.update(nextBounds, 16)
    backing.setColor('#ffeedd')
    callbacks[0]({ width: 300, height: 200 })
    vi.runAllTimers()
    expect(showBacking.mock.calls.at(-1)).toEqual([nextBounds, 16, '#ffeedd'])
    expect(hideBacking).not.toHaveBeenCalled()
    backing.clear()
    expect(hideBacking).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('restores transparency and unsubscribes if an occluded window never presents', () => {
    vi.useFakeTimers()
    const { backing, stop, hideBacking } = fixture(true)
    backing.update(initialBounds, 16)
    backing.settle({ width: 300, height: 200 }, 16)
    vi.runAllTimers()
    expect(hideBacking).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops sampling a stalled visible window without exposing transparent strips', () => {
    vi.useFakeTimers()
    const { backing, stop, showBacking, hideBacking } = fixture()
    backing.update(initialBounds, 16)
    backing.settle({ width: 300, height: 200 }, 16)
    vi.runAllTimers()
    expect(showBacking.mock.calls).toEqual([[initialBounds, 16, '#fbf8f5']])
    expect(hideBacking).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledTimes(1)
    backing.clear()
    expect(hideBacking).toHaveBeenCalledTimes(1)
  })
})
