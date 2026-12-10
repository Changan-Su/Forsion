import { describe, expect, it, vi } from 'vitest'
import type { MiniFreeResizeLayout } from '../shared/miniFreeResize'
import { createMiniFreeResize, miniFreeResizeEnvelope } from './miniFreeResize'
import { resizeFromEdge, type Rect } from './windowGeometry'

const start = { x: 100, y: 190, width: 350, height: 290 }
const area = { x: -200, y: 40, width: 950, height: 760 }
const min = { width: 260, height: 160 }
const max = { width: 640, height: 900 }

function resizeFixture() {
  const setBounds = vi.fn((rect: Rect) => rect)
  const surface = { setBounds, setShape: vi.fn(), send: vi.fn<(layout: MiniFreeResizeLayout) => void>(), finished: vi.fn() }
  const gesture = createMiniFreeResize(surface)
  const envelope = miniFreeResizeEnvelope(start, 'nw', min, max, area)!
  const ack = () => gesture.painted(surface.send.mock.lastCall![0].id)
  return { gesture, envelope, surface, ack }
}

describe('Windows Mini free resize surface', () => {
  it('encloses each legal rect for the eight grips, including the work-area clamps', () => {
    for (const edge of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const surface = miniFreeResizeEnvelope(start, edge, min, max, area)!
      expect(surface.x).toBeGreaterThanOrEqual(area.x)
      expect(surface.y).toBeGreaterThanOrEqual(area.y)
      expect(surface.x + surface.width).toBeLessThanOrEqual(area.x + area.width)
      expect(surface.y + surface.height).toBeLessThanOrEqual(area.y + area.height)
      for (const dx of [-1000, -20, 0, 20, 1000]) {
        for (const dy of [-1000, -20, 0, 20, 1000]) {
          const rect = resizeFromEdge(start, edge, dx, dy, min, max, area)
          expect(rect.x).toBeGreaterThanOrEqual(surface.x)
          expect(rect.y).toBeGreaterThanOrEqual(surface.y)
          expect(rect.x + rect.width).toBeLessThanOrEqual(surface.x + surface.width)
          expect(rect.y + rect.height).toBeLessThanOrEqual(surface.y + surface.height)
        }
      }
    }
    expect(miniFreeResizeEnvelope({ ...start, x: -500 }, 'nw', min, max, area)).toBeUndefined()
    expect(miniFreeResizeEnvelope({ ...start, width: 650 }, 'w', min, max, area)).toBeUndefined()
  })

  it('keeps the native backing fixed, clips only acknowledged layouts, and restores the final rect on release', () => {
    const { gesture, envelope, surface, ack } = resizeFixture()
    const first = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
    const last = resizeFromEdge(start, 'nw', 35, 40, min, max, area)
    gesture.start(start, envelope, 0)
    const priming = surface.send.mock.lastCall![0].id
    expect(surface.setBounds).not.toHaveBeenCalled()
    expect(gesture.request(first)).toBe(true)
    ack()
    expect(surface.setBounds.mock.calls).toEqual([[envelope]])
    expect(surface.send.mock.lastCall![0].rect).toEqual({ ...first, x: first.x - envelope.x, y: first.y - envelope.y })
    expect(gesture.request(last)).toBe(true)
    expect(gesture.bounds()).toEqual(last)
    expect(gesture.release()).toBe(true)
    const clipBefore = surface.setShape.mock.calls.length
    gesture.painted(priming)
    expect(surface.setShape).toHaveBeenCalledTimes(clipBefore)
    ack()
    expect(surface.setShape.mock.lastCall![0]).toEqual([{ ...first, x: first.x - envelope.x, y: first.y - envelope.y }])
    expect(surface.setBounds).toHaveBeenCalledTimes(1)
    ack()
    expect(surface.setBounds.mock.calls).toEqual([[envelope], [last]])
    expect(surface.setShape.mock.lastCall![0]).toEqual([{ ...last, x: 0, y: 0 }])
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
    expect(surface.finished).toHaveBeenCalledWith(last, 0)
    expect(gesture.bounds()).toBeUndefined()
  })

  it('restores the requested rect if paint stalls and disregards a late callback', () => {
    vi.useFakeTimers()
    try {
      const { gesture, envelope, surface } = resizeFixture()
      gesture.start(start, envelope, 0)
      const priming = surface.send.mock.lastCall![0].id
      gesture.request(envelope)
      vi.runAllTimers()
      gesture.painted(priming)
      expect(surface.setBounds.mock.calls).toEqual([[envelope]])
      expect(surface.send.mock.lastCall![0].rect).toBeNull()
      expect(gesture.request(start)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a fast gesture without reserving space after the pointer is released', () => {
    const { gesture, envelope, surface } = resizeFixture()
    const requested = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
    gesture.start(start, envelope, 0)
    const priming = surface.send.mock.lastCall![0].id
    gesture.request(requested)
    expect(gesture.release()).toBe(true)
    gesture.painted(priming)
    expect(surface.setBounds.mock.calls).toEqual([[requested]])
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
  })

  it('abandons the fixed surface when native rounding prevents the expected envelope', () => {
    const { gesture, envelope, surface, ack } = resizeFixture()
    const requested = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
    surface.setBounds.mockReturnValueOnce({ ...envelope, width: envelope.width + 1 })
    gesture.start(start, envelope, 0)
    gesture.request(requested)
    ack()
    expect(surface.setBounds.mock.calls).toEqual([[envelope], [requested]])
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
    expect(gesture.request(start)).toBe(false)
  })
})
