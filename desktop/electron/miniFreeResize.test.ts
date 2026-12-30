import { describe, expect, it, vi } from 'vitest'
import type { MiniFreeResizeLayout } from '../shared/miniFreeResize'
import { createMiniFreeResize, miniFreeResizeEnvelope, miniInitialResizeBacking } from './miniFreeResize'
import { pointInRect, resizeFromEdge, type Rect } from './windowGeometry'

const start = { x: 100, y: 190, width: 350, height: 290 }
const area = { x: -200, y: 40, width: 950, height: 760 }
const remaining = { x: area.x + area.width, y: 0, width: 1280, height: 720 }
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
  it('reserves a full viewport only for a single standard DPI display within two megapixels', () => {
    const hd = { x: 0, y: 0, width: 1920, height: 1080 }
    expect(miniInitialResizeBacking(start, hd, 1, 1)).toEqual(hd)
    expect(miniInitialResizeBacking(start, hd, 1, 2)).toBeUndefined()
    expect(miniInitialResizeBacking(start, area, 1.25, 1)).toBeUndefined()
    expect(miniInitialResizeBacking(start, { ...hd, width: 3840, height: 2160 }, 1, 1)).toBeUndefined()
    expect(miniInitialResizeBacking({ ...start, x: -25 }, hd, 1, 1)).toBeUndefined()
  })

  it('switches back to card bounds even if a display changes before the initial paint arrives', () => {
    const { surface } = resizeFixture()
    let bounds = area
    surface.setBounds.mockImplementation(rect => (bounds = rect))
    const resize = createMiniFreeResize({ ...surface, readBacking: () => bounds })
    expect(resize.reserveBeforeShow(start, area, 16)).toBe(true)
    const show = vi.fn()
    resize.waitForInitialPaint(show)
    const initial = surface.send.mock.lastCall![0]
    resize.displayChanged(area)
    expect(bounds).toEqual(start)
    expect(resize.hasRetained()).toBe(false)
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
    resize.painted(initial.id)
    expect(show).toHaveBeenCalledOnce()
    expect(resize.reserveBeforeShow(start, area, 16)).toBe(false)
  })

  it('a display change during an unpainted resize keeps the last request, then ignores the stale paint', () => {
    const { surface } = resizeFixture()
    let bounds = area
    surface.setBounds.mockImplementation(rect => (bounds = rect))
    const resize = createMiniFreeResize({ ...surface, readBacking: () => bounds })
    expect(resize.reserveBeforeShow(start, area, 16)).toBe(true)
    const envelope = miniFreeResizeEnvelope(start, 'e', min, max, area)!
    resize.start(start, envelope, 16, 'e')
    const requested = { ...start, width: start.width + 25 }
    resize.request(requested)
    const id = surface.send.mock.lastCall![0].id
    resize.displayChanged(area)
    resize.painted(id)
    expect(bounds).toEqual(requested)
    expect(resize.active()).toBe(false)
    expect(resize.hasRetained()).toBe(false)
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
  })

  it('discards a pending per-gesture frame when a mixed-DPI display disconnects', () => {
    const { gesture, envelope, surface, ack } = resizeFixture()
    expect(gesture.displayChanged(area)).toBe(false)
    gesture.start(start, envelope, 16, 'nw')
    const requested = { x: 60, y: 150, width: 390, height: 330 }
    gesture.request(requested)
    ack()
    const stale = surface.send.mock.lastCall![0].id
    expect(gesture.displayChanged(remaining)).toBe(true)
    gesture.painted(stale)
    expect(gesture.active()).toBe(false)
    expect(surface.setBounds.mock.lastCall![0]).toEqual({ ...requested, x: remaining.x })
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
    expect(gesture.displayChanged(remaining)).toBe(false)
  })

  it.each([false, true])('brings the card inside a smaller work area, mid-gesture=%s', resizing => {
    const { surface } = resizeFixture()
    const original = { x: 0, y: 0, width: 1920, height: 1080 }
    const smaller = { x: -120, y: 32, width: 1280, height: 720 }
    const card = { ...start, x: 1550, y: 770 }
    let bounds = original
    surface.setBounds.mockImplementation(rect => (bounds = rect))
    const resize = createMiniFreeResize({ ...surface, readBacking: () => bounds })
    expect(resize.reserveBeforeShow(card, original, 0)).toBe(true)
    if (resizing) {
      resize.start(card, miniFreeResizeEnvelope(card, 'w', min, max, original)!, 0, 'w')
      resize.request({ ...card, x: 1500, width: 400 })
    }
    const stale = surface.send.mock.lastCall?.[0].id
    resize.displayChanged(smaller)
    if (stale !== undefined) resize.painted(stale)
    expect(bounds.width).toBe(resizing ? 400 : card.width)
    expect(bounds.height).toBe(card.height)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(smaller.x + smaller.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(smaller.y + smaller.height)
    expect(surface.setShape.mock.lastCall![0]).toEqual([{ ...bounds, x: 0, y: 0 }])
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
    expect(resize.active() || resize.hasRetained()).toBe(false)
  })

  it('a reload invalidates both the old hidden frame callback and its timer', async () => {
    vi.useFakeTimers()
    const { surface } = resizeFixture()
    const show = vi.fn()
    let resolve!: () => void
    const capture = vi.fn(() => new Promise<void>(done => { resolve = done }))
    const resize = createMiniFreeResize({ ...surface, capture, readBacking: () => area })
    try {
      resize.reserveBeforeShow(start, area, 0)
      resize.waitForInitialPaint(show)
      const old = surface.send.mock.lastCall![0].id
      resize.painted(old)
      expect(show).not.toHaveBeenCalled()
      expect(capture).toHaveBeenCalledWith({ ...start, x: start.x - area.x, y: start.y - area.y })
      resize.cancelInitialPaint()
      resize.waitForInitialPaint(show)
      const fresh = surface.send.mock.lastCall![0]
      expect(fresh.id).toBeGreaterThan(old)
      expect(fresh.initial).toBe(true)
      resolve()
      resize.painted(old)
      await vi.advanceTimersByTimeAsync(350)
      expect(show).not.toHaveBeenCalled()
      resize.painted(fresh.id)
      resolve()
      await vi.advanceTimersByTimeAsync(350)
      expect(show).toHaveBeenCalledOnce()
      expect(resize.hasRetained()).toBe(true)
    } finally { resize.dispose(); vi.useRealTimers() }
  })

  it.each([false, true])('holds the native viewport across an unacknowledged release, opposite drag=%s', move => {
    const { surface } = resizeFixture()
    let bounds = area
    surface.setBounds.mockImplementation(rect => (bounds = rect))
    const resize = createMiniFreeResize({ ...surface, readBacking: () => bounds })
    resize.reserveBeforeShow(start, area, 0)
    resize.start(start, miniFreeResizeEnvelope(start, 'e', min, max, area)!, 0, 'e')
    const seen = { ...start, width: 400 }
    resize.request(seen)
    resize.painted(surface.send.mock.lastCall![0].id)
    const east = { ...seen, width: 440 }
    resize.request(east)
    const stale = surface.send.mock.lastCall![0].id
    resize.release()
    expect(resize.prepareResize()).toEqual(seen)
    resize.painted(stale)
    const west = { ...seen, x: seen.x - 30, width: seen.width + 30 }
    if (move) {
      resize.start(seen, miniFreeResizeEnvelope(seen, 'w', min, max, area)!, 0, 'w')
      expect(resize.request(west)).toBe(true)
    }
    resize.release()
    const final = surface.send.mock.lastCall![0]
    expect(final.id).toBeGreaterThan(stale)
    const target = move ? west : east
    expect(final.rect).toEqual({ ...target, x: target.x - area.x, y: target.y - area.y })
    resize.painted(final.id)
    resize.painted(stale)
    expect(resize.bounds()).toEqual(target)
    expect(surface.setShape.mock.lastCall![0]).toEqual([final.rect])
    expect(surface.setBounds).toHaveBeenCalledExactlyOnceWith(area)
    expect(resize.hasRetained()).toBe(true)
    resize.dispose()
  })

  it('prepares all eight grip envelopes before showing and retains the painted viewport on release', () => {
    const { surface } = resizeFixture()
    const backing = miniInitialResizeBacking(start, area, 1, 1)!
    const cover = vi.fn()
    const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => backing })
    expect(resize.reserveBeforeShow(start, backing, 0)).toBe(true)
    const local = { ...start, x: start.x - backing.x, y: start.y - backing.y }
    expect(surface.setShape).toHaveBeenCalledExactlyOnceWith([local])
    const show = vi.fn()
    resize.waitForInitialPaint(show)
    const initial = surface.send.mock.lastCall![0]
    expect(initial.rect).toEqual(local)
    expect(show).not.toHaveBeenCalled()
    resize.painted(initial.id)
    expect(show).toHaveBeenCalledOnce()
    for (const edge of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const grip = miniFreeResizeEnvelope(start, edge, min, max, area)!
      expect(grip.x).toBeGreaterThanOrEqual(backing.x)
      expect(grip.y).toBeGreaterThanOrEqual(backing.y)
      expect(grip.x + grip.width).toBeLessThanOrEqual(backing.x + backing.width)
      expect(grip.y + grip.height).toBeLessThanOrEqual(backing.y + backing.height)
    }
    const envelope = miniFreeResizeEnvelope(start, 'nw', min, max, area)!
    const last = resizeFromEdge(start, 'nw', -50, -60, min, max, area)
    resize.start(start, envelope, 0, 'nw')
    expect(resize.request(last)).toBe(true)
    expect(resize.release()).toBe(true)
    resize.painted(surface.send.mock.lastCall![0].id)
    expect(surface.setBounds).toHaveBeenCalledExactlyOnceWith(backing)
    expect(cover).not.toHaveBeenCalled()
    expect(surface.finished).toHaveBeenCalledExactlyOnceWith(last, 0, true)
    expect(resize.bounds()).toEqual(last)
    expect(resize.active()).toBe(false)
  })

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

  it('keeps both grip directions on the original viewport after narrowing the opposite edge', () => {
    const { surface } = resizeFixture()
    const original = { x: 536, y: 77, width: 420, height: 444 }
    const workArea = { x: 0, y: 0, width: 1024, height: 728 }
    const backing = miniInitialResizeBacking(original, workArea, 1, 1)!
    const cover = vi.fn()
    const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => backing })
    expect(resize.reserveBeforeShow(original, backing, 16)).toBe(true)

    const east = miniFreeResizeEnvelope(original, 'e', min, max, workArea)!
    const narrow = resizeFromEdge(original, 'e', -100, 0, min, max, workArea)
    resize.start(original, east, 16, 'e')
    expect(resize.request(narrow)).toBe(true)
    expect(resize.release()).toBe(true)
    resize.painted(surface.send.mock.lastCall![0].id)

    const west = miniFreeResizeEnvelope(narrow, 'w', min, max, workArea)!
    const wide = resizeFromEdge(narrow, 'w', -260, 0, min, max, workArea)
    resize.start(narrow, west, 16, 'w')
    expect(resize.request(wide)).toBe(true)
    expect(resize.release()).toBe(true)
    resize.painted(surface.send.mock.lastCall![0].id)

    expect(wide.x).toBeLessThan(original.x + original.width - max.width)
    expect(wide.x + wide.width).toBe(narrow.x + narrow.width)
    expect(surface.setBounds).toHaveBeenCalledExactlyOnceWith(backing)
    expect(cover).not.toHaveBeenCalled()
    expect(resize.bounds()).toEqual(wide)
  })

  it('restores a title-translated work-area viewport before a new resize crosses its old edge', async () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 0, width: 1024, height: 728 }
      const original = { x: 580, y: 0, width: 420, height: 444 }
      const translated = { ...workArea, x: -135, y: 68 }
      const moved = { ...original, x: 445, y: 68 }
      const { surface } = resizeFixture()
      const removeCover = vi.fn()
      const cover = vi.fn().mockResolvedValue(removeCover)
      let viewport = workArea
      surface.setBounds.mockImplementation(rect => (viewport = rect))
      const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
      expect(resize.reserveBeforeShow(original, workArea, 16)).toBe(true)
      viewport = translated
      surface.setBounds.mockClear()
      surface.setShape.mockClear()

      resize.rebaseRetained(workArea)
      expect(cover).toHaveBeenCalledExactlyOnceWith(moved, translated, 16, expect.any(AbortSignal))
      expect(surface.setBounds).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(0)
      expect(surface.setBounds).toHaveBeenCalledExactlyOnceWith(workArea)
      expect(resize.bounds()).toEqual(moved)
      const [during] = surface.setShape.mock.calls[0][0] as Rect[]
      for (const owner of [translated, workArea]) {
        expect(pointInRect(moved.x + 210 - owner.x, moved.y + 222 - owner.y, during)).toBe(true)
      }
      const paint = surface.send.mock.lastCall![0]
      expect(paint).toMatchObject({ rect: moved, viewport: { width: 1024, height: 728 } })
      expect(removeCover).not.toHaveBeenCalled()
      resize.painted(paint.id)
      await vi.advanceTimersByTimeAsync(48)
      expect(removeCover).toHaveBeenCalledTimes(1)

      const envelope = miniFreeResizeEnvelope(moved, 'e', min, max, workArea)!
      const expanded = resizeFromEdge(moved, 'e', 135, 0, min, max, workArea)
      expect(expanded.x + expanded.width).toBeGreaterThan(translated.x + translated.width)
      surface.setBounds.mockClear()
      resize.start(moved, envelope, 16, 'e')
      expect(resize.request(expanded)).toBe(true)
      expect(resize.release()).toBe(true)
      resize.painted(surface.send.mock.lastCall![0].id)
      expect(surface.setBounds).not.toHaveBeenCalled()
      expect(resize.bounds()).toEqual(expanded)
      expect(resize.active()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a compact viewport alone and cancels an unpainted title handoff on another move', async () => {
    const workArea = { x: 0, y: 0, width: 1024, height: 728 }
    const card = { x: 445, y: 68, width: 420, height: 444 }
    const translated = { ...workArea, x: -135, y: 68 }
    const { surface } = resizeFixture()
    const removeCover = vi.fn()
    let finishCover!: (release: () => void) => void
    const cover = vi.fn(() => new Promise<() => void>(resolve => { finishCover = resolve }))
    let viewport = card
    const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
    expect(resize.reserveBeforeShow(card, card, 16)).toBe(true)
    resize.rebaseRetained(workArea)
    expect(cover).not.toHaveBeenCalled()

    expect(resize.reserveBeforeShow({ ...card, x: 580, y: 0 }, workArea, 16)).toBe(true)
    viewport = translated
    surface.setBounds.mockClear()
    resize.rebaseRetained(workArea)
    expect(cover).toHaveBeenCalledTimes(1)
    expect(resize.prepareTitleMove()).toBe(true)
    finishCover(removeCover)
    await vi.waitFor(() => expect(removeCover).toHaveBeenCalledTimes(1))
    expect(surface.setBounds).not.toHaveBeenCalled()
    expect(resize.bounds()).toEqual(card)
  })

  it('keeps the title snapshot through a second grip before the rebased layout paints', async () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 0, width: 1024, height: 728 }
      const original = { x: 536, y: 77, width: 420, height: 444 }
      const moved = { ...original, x: 446 }
      const { surface } = resizeFixture()
      const releaseCover = vi.fn()
      const cover = vi.fn().mockResolvedValue(releaseCover)
      let viewport = workArea
      surface.setBounds.mockImplementation(rect => (viewport = rect))
      const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
      expect(resize.reserveBeforeShow(original, workArea, 16)).toBe(true)
      viewport = { ...workArea, x: -90 }
      resize.rebaseRetained(workArea)
      await vi.advanceTimersByTimeAsync(0)
      expect(viewport).toEqual(workArea)
      expect(resize.prepareTitleMove()).toBe(false)
      const rebasePaint = surface.send.mock.lastCall![0].id
      surface.setBounds.mockClear()

      // The IPC anchor resets the grip, then the queue starts it only when
      // actual pointer movement reports a new size.
      resize.prepareResize()
      expect(resize.request(moved)).toBe(false)
      expect(releaseCover).not.toHaveBeenCalled()
      const envelope = miniFreeResizeEnvelope(moved, 'n', min, max, workArea)!
      resize.start(moved, envelope, 16, 'n')
      const firstGripPaint = surface.send.mock.lastCall![0].id
      const changed = resizeFromEdge(moved, 'n', 0, 35, min, max, workArea)
      expect(resize.request(changed)).toBe(true)
      resize.painted(rebasePaint)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).not.toHaveBeenCalled()
      expect(surface.send.mock.lastCall![0].id).toBe(firstGripPaint)
      resize.painted(firstGripPaint)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).toHaveBeenCalledOnce()
      expect(cover).toHaveBeenCalledOnce()
      expect(surface.setBounds).not.toHaveBeenCalled()
      expect(resize.release()).toBe(true)
      resize.painted(surface.send.mock.lastCall![0].id)
      expect(resize.bounds()).toEqual(changed)
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds the snapshot across release and a third action until the latest layout paints', async () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 0, width: 1024, height: 728 }
      const original = { x: 536, y: 77, width: 420, height: 444 }
      const moved = { ...original, x: 446 }
      const { surface } = resizeFixture()
      const releaseCover = vi.fn()
      const cover = vi.fn().mockResolvedValue(releaseCover)
      let viewport = workArea
      surface.setBounds.mockImplementation(rect => (viewport = rect))
      const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
      expect(resize.reserveBeforeShow(original, workArea, 16)).toBe(true)
      viewport = { ...workArea, x: -90 }
      resize.rebaseRetained(workArea)
      await vi.advanceTimersByTimeAsync(0)
      surface.setBounds.mockClear()
      const rebasePaint = surface.send.mock.lastCall![0].id
      const north = miniFreeResizeEnvelope(moved, 'n', min, max, workArea)!
      expect(resize.prepareResize()).toEqual(moved)
      resize.start(moved, north, 16, 'n')
      const northPaint = surface.send.mock.lastCall![0].id
      expect(resize.request(resizeFromEdge(moved, 'n', 0, 35, min, max, workArea))).toBe(true)
      expect(resize.release()).toBe(true)

      expect(resize.prepareTitleMove()).toBe(false)
      expect(resize.prepareResize()).toEqual(moved)
      expect(resize.bounds()).toEqual(moved)
      expect(resize.request(moved)).toBe(false)
      const east = miniFreeResizeEnvelope(moved, 'e', min, max, workArea)!
      resize.start(moved, east, 16, 'e')
      const eastPaint = surface.send.mock.lastCall![0].id
      const expanded = resizeFromEdge(moved, 'e', 115, 0, min, max, workArea)
      expect(resize.request(expanded)).toBe(true)
      resize.painted(rebasePaint)
      resize.painted(northPaint)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).not.toHaveBeenCalled()
      expect(resize.prepareTitleMove()).toBe(false)
      resize.painted(eastPaint)
      expect(resize.prepareTitleMove()).toBe(true)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).toHaveBeenCalledOnce()
      expect(cover).toHaveBeenCalledOnce()
      expect(surface.setBounds).not.toHaveBeenCalled()
      expect(resize.release()).toBe(true)
      resize.painted(surface.send.mock.lastCall![0].id)
      expect(resize.bounds()).toEqual(expanded)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['dispose', 'timeout'] as const)('releases a pending title snapshot once on %s', async endBy => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 0, width: 1024, height: 728 }
      const original = { x: 536, y: 77, width: 420, height: 444 }
      const { surface } = resizeFixture()
      const releaseCover = vi.fn()
      const cover = vi.fn().mockResolvedValue(releaseCover)
      let viewport = workArea
      surface.setBounds.mockImplementation(rect => (viewport = rect))
      const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
      expect(resize.reserveBeforeShow(original, workArea, 16)).toBe(true)
      viewport = { ...workArea, x: -90 }
      resize.rebaseRetained(workArea)
      await vi.advanceTimersByTimeAsync(0)
      const moved = { ...original, x: 446 }
      expect(resize.prepareResize()).toEqual(moved)
      resize.start(moved, miniFreeResizeEnvelope(moved, 'n', min, max, workArea)!, 16, 'n')
      expect(resize.release()).toBe(true)
      expect(resize.prepareTitleMove()).toBe(false)
      if (endBy === 'dispose') resize.dispose()
      else {
        await vi.advanceTimersByTimeAsync(600)
        // The original resize watchdog gives the compact fallback its own
        // bounded paint interval while the matching cover still protects it.
        expect(releaseCover).not.toHaveBeenCalled()
        expect(resize.prepareTitleMove()).toBe(false)
      }
      await vi.advanceTimersByTimeAsync(500)
      expect(releaseCover).toHaveBeenCalledOnce()
      expect(resize.prepareTitleMove()).toBe(true)
      expect(resize.active()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the rebased snapshot through the priming ACK of a constrained viewport', async () => {
    vi.useFakeTimers()
    try {
      const workArea = { x: 0, y: 0, width: 1024, height: 728 }
      const original = { x: 536, y: 77, width: 420, height: 444 }
      const moved = { ...original, x: 446 }
      const { surface } = resizeFixture()
      const releaseCover = vi.fn()
      const cover = vi.fn().mockResolvedValue(releaseCover)
      let clampWorkArea = false
      let viewport = workArea
      surface.setBounds.mockImplementation(rect => (viewport = clampWorkArea && rect.y === 0 && rect.height === 728
        ? { ...rect, y: 1, height: 727 } : rect))
      const resize = createMiniFreeResize({ ...surface, cover, readBacking: () => viewport })
      expect(resize.reserveBeforeShow(original, workArea, 16)).toBe(true)
      viewport = { ...workArea, x: -90 }
      clampWorkArea = true
      resize.rebaseRetained(workArea)
      await vi.advanceTimersByTimeAsync(0)
      expect(viewport).toMatchObject({ y: 1, height: 727 })
      clampWorkArea = false

      expect(resize.prepareResize()).toEqual(moved)
      const north = miniFreeResizeEnvelope(moved, 'n', min, max, workArea)!
      expect(north.y).toBe(0)
      resize.start(moved, north, 16, 'n')
      const primePaint = surface.send.mock.lastCall![0].id
      expect(resize.prepareTitleMove()).toBe(false)
      resize.painted(primePaint)
      const viewportPaint = surface.send.mock.lastCall![0].id
      expect(viewport).toEqual(north)
      expect(viewportPaint).not.toBe(primePaint)
      expect(resize.prepareTitleMove()).toBe(false)
      expect(resize.prepareResize()).toEqual(moved)
      resize.painted(primePaint)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).not.toHaveBeenCalled()
      resize.painted(viewportPaint)
      await vi.advanceTimersByTimeAsync(48)
      expect(releaseCover).toHaveBeenCalledOnce()
      expect(resize.prepareTitleMove()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the native backing fixed, clips only acknowledged layouts, and restores the final rect on release', () => {
    const { gesture, envelope, surface, ack } = resizeFixture()
    const first = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
    const last = resizeFromEdge(start, 'nw', 35, 40, min, max, area)
    gesture.start(start, envelope, 0, 'nw')
    const priming = surface.send.mock.lastCall![0].id
    expect(surface.send.mock.lastCall![0]).toMatchObject({ right: 0, bottom: 0 })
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
      gesture.start(start, envelope, 0, 'nw')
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
    gesture.start(start, envelope, 0, 'nw')
    const priming = surface.send.mock.lastCall![0].id
    gesture.request(requested)
    expect(gesture.release()).toBe(true)
    gesture.painted(priming)
    expect(surface.setBounds.mock.calls).toEqual([[requested]])
    expect(surface.send.mock.lastCall![0].rect).toBeNull()
  })

  it('keeps a 125% DPI backing when a non-dragged side rounds out by one DIP', () => {
    const { gesture, surface, ack } = resizeFixture()
    const initial = { x: 160, y: 164, width: 340, height: 331 }
    const logicalBacking = { x: 0, y: 164, width: 500, height: 331 }
    const first = { x: 105, y: 164, width: 395, height: 331 }
    const end = { x: 97, y: 164, width: 403, height: 331 }
    const rounded = { ...logicalBacking, height: 332 }
    surface.setBounds.mockReturnValueOnce(rounded)
    gesture.start(initial, logicalBacking, 0, 'w')
    gesture.request(first)
    ack()
    ack()
    gesture.request(end)
    ack()
    gesture.release()
    expect(surface.setBounds.mock.calls).toEqual([[logicalBacking], [end]])
    expect(surface.finished).toHaveBeenCalledWith(end, 0)
  })

  it('uses the actual rounded native origin for each logical layout and clip', () => {
    const { gesture, envelope, surface, ack } = resizeFixture()
    const actual = { x: envelope.x - 1, y: envelope.y - 1, width: envelope.width + 1, height: envelope.height + 1 }
    const first = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
    const end = resizeFromEdge(start, 'nw', -30, -40, min, max, area)
    surface.setBounds.mockReturnValueOnce(actual)
    gesture.start(start, envelope, 0, 'nw')
    gesture.request(first)
    ack()
    const firstLayout = { ...first, x: first.x - actual.x, y: first.y - actual.y }
    expect(surface.send.mock.lastCall![0]).toMatchObject({ rect: firstLayout, right: 0, bottom: 0 })
    ack()
    expect(surface.setShape.mock.lastCall![0]).toEqual([firstLayout])
    gesture.request(end)
    const endLayout = { ...end, x: end.x - actual.x, y: end.y - actual.y }
    expect(surface.send.mock.lastCall![0]).toMatchObject({ rect: endLayout, right: 0, bottom: 0 })
    ack()
    expect(surface.setShape.mock.lastCall![0]).toEqual([endLayout])
    gesture.release()
    expect(surface.setBounds.mock.calls).toEqual([[envelope], [end]])
  })

  it('keeps the two origin-moving handoffs covered until the matching viewport is painted', async () => {
    vi.useFakeTimers()
    try {
      const { envelope, surface } = resizeFixture()
      const visible = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
      const removeOpening = vi.fn()
      const removeClosing = vi.fn()
      const cover = vi.fn().mockResolvedValueOnce(removeOpening).mockResolvedValueOnce(removeClosing)
      const gesture = createMiniFreeResize({ ...surface, cover })
      const ack = () => gesture.painted(surface.send.mock.lastCall![0].id)
      gesture.start(start, envelope, 0, 'nw')
      expect(surface.setShape.mock.lastCall![0]).toEqual([{ ...start, x: 0, y: 0 }])
      expect(surface.send).not.toHaveBeenCalled()
      expect(gesture.request(visible)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      ack()
      const middle = { x: -45, y: 115, width: 495, height: 365 }
      expect(surface.setBounds.mock.calls).toEqual([[middle], [envelope]])
      const center = { x: start.x + start.width / 2, y: start.y + start.height / 2 }
      for (const [index, owners] of [[start, middle], [middle, envelope]].entries()) {
        const [mask] = surface.setShape.mock.calls[index + 1][0] as Rect[]
        expect(surface.setShape.mock.invocationCallOrder[index + 1]).toBeLessThan(surface.setBounds.mock.invocationCallOrder[index])
        for (const owner of owners) {
          expect(pointInRect(center.x - owner.x, center.y - owner.y, mask)).toBe(true)
          expect(pointInRect(owner.x + mask.x, owner.y + mask.y, start)).toBe(true)
          expect(pointInRect(owner.x + mask.x + mask.width, owner.y + mask.y + mask.height, start)).toBe(true)
        }
      }
      ack()
      expect(removeOpening).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(48)
      expect(removeOpening).toHaveBeenCalledTimes(1)
      expect(surface.setShape.mock.invocationCallOrder.at(-1)!).toBeLessThan(removeOpening.mock.invocationCallOrder[0])
      ack()
      gesture.release()
      expect(surface.setBounds).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(surface.setBounds).toHaveBeenCalledTimes(2)
      expect(surface.send.mock.lastCall![0]).toMatchObject({
        rect: { ...visible, x: 0, y: 0 },
        viewport: { width: envelope.width, height: envelope.height },
      })
      ack()
      await vi.advanceTimersByTimeAsync(48)
      const middleClosing = { x: -55, y: 100, width: 505, height: 380 }
      expect(surface.setBounds.mock.calls).toEqual([[middle], [envelope], [middleClosing], [visible]])
      expect(surface.setShape.mock.lastCall![0]).toEqual([{ ...visible, x: 0, y: 0 }])
      expect(surface.send.mock.lastCall![0].rect).toBeNull()
      ack()
      expect(removeClosing).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(48)
      expect(removeClosing).toHaveBeenCalledTimes(1)
      expect(gesture.bounds()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])('paints the final card after fast release, display disconnected before final paint=%s', async disconnected => {
    vi.useFakeTimers()
    try {
      const { envelope, surface } = resizeFixture()
      const opening = vi.fn(), closing = vi.fn()
      const cover = vi.fn().mockResolvedValueOnce(opening).mockResolvedValueOnce(closing)
      const gesture = createMiniFreeResize({ ...surface, cover })
      const requested = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
      const middle = { x: -45, y: 115, width: 495, height: 365 }
      const ack = () => gesture.painted(surface.send.mock.lastCall![0].id)
      gesture.start(start, envelope, 16, 'nw')
      gesture.request(requested)
      gesture.release()
      await vi.advanceTimersByTimeAsync(0)
      const priming = surface.send.mock.lastCall![0].id
      expect(surface.setBounds).not.toHaveBeenCalled()
      ack()
      expect(surface.send.mock.lastCall![0].viewport).toEqual({ width: envelope.width, height: envelope.height })
      ack()
      await vi.advanceTimersByTimeAsync(48)
      expect(opening).toHaveBeenCalledTimes(1)
      ack()
      await vi.advanceTimersByTimeAsync(0)
      expect(cover.mock.lastCall?.[0]).toEqual(requested)
      expect(surface.send.mock.lastCall![0]).toMatchObject({ rect: { ...requested, x: 0, y: 0 } })
      gesture.release()
      gesture.painted(priming)
      expect(surface.setBounds.mock.calls).toEqual([[middle], [envelope]])
      ack()
      await vi.advanceTimersByTimeAsync(48)
      const compact = surface.send.mock.lastCall![0].id
      gesture.painted(priming)
      const middleClosing = { x: -55, y: 100, width: 505, height: 380 }
      expect(surface.setBounds.mock.calls).toEqual([[middle], [envelope], [middleClosing], [requested]])
      expect(surface.send.mock.lastCall![0]).toEqual({ id: compact, rect: null,
        viewport: { width: requested.width, height: requested.height } })
      expect(closing).not.toHaveBeenCalled()
      if (disconnected) {
        expect(gesture.displayChanged(remaining)).toBe(true)
        expect(closing).toHaveBeenCalledOnce()
      }
      gesture.painted(compact)
      await vi.advanceTimersByTimeAsync(48)
      expect(closing).toHaveBeenCalledTimes(1)
      expect(gesture.bounds()).toBeUndefined()
      expect(surface.setBounds.mock.lastCall![0]).toEqual(disconnected ? { ...requested, x: remaining.x } : requested)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cleans up one Mini cover independently of another active Mini', async () => {
    vi.useFakeTimers()
    try {
      const first = resizeFixture(), second = resizeFixture()
      const removeFirst = vi.fn(), removeSecond = vi.fn()
      const a = createMiniFreeResize({ ...first.surface, cover: vi.fn().mockResolvedValue(removeFirst) })
      const b = createMiniFreeResize({ ...second.surface, cover: vi.fn().mockResolvedValue(removeSecond) })
      a.start(start, first.envelope, 16, 'nw')
      b.start(start, second.envelope, 16, 'nw')
      await vi.advanceTimersByTimeAsync(0)
      const firstPaint = first.surface.send.mock.lastCall![0].id
      a.dispose()
      a.painted(firstPaint)
      expect(removeFirst).toHaveBeenCalledTimes(1)
      expect(first.surface.setBounds).not.toHaveBeenCalled()
      expect(removeSecond).not.toHaveBeenCalled()
      b.painted(second.surface.send.mock.lastCall![0].id)
      expect(second.surface.setBounds).toHaveBeenCalledWith(second.envelope)
      b.dispose()
      expect(removeSecond).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns a stalled held gesture to the fallback so subsequent moves are not swallowed', async () => {
    vi.useFakeTimers()
    try {
      const { envelope, surface } = resizeFixture()
      const remove = vi.fn()
      const gesture = createMiniFreeResize({ ...surface, cover: vi.fn().mockResolvedValue(remove) })
      gesture.start(start, envelope, 16, 'nw')
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(500)
      expect(gesture.request(envelope)).toBe(false)
      expect(gesture.release()).toBe(false)
      expect(surface.setBounds.mock.calls).toEqual([[start]])
      expect(gesture.bounds()).toBeUndefined()
      expect(remove).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the native background transparent until the opening cover is ready, even after a quick release', async () => {
    const { envelope, surface } = resizeFixture()
    const beginBacking = vi.fn()
    let show!: (close: () => void) => void
    const cover = vi.fn(() => new Promise<() => void>(resolve => { show = resolve }))
    const host = { ...surface, cover, beginBacking }
    const gesture = createMiniFreeResize(host)
    const close = vi.fn()
    gesture.start(start, envelope, 16, 'nw')
    gesture.request({ x: 60, y: 160, width: 390, height: 320 })
    gesture.release()
    expect(surface.setShape).toHaveBeenCalledOnce()
    expect(beginBacking).not.toHaveBeenCalled()
    expect(surface.setBounds).not.toHaveBeenCalled()
    expect(surface.send).not.toHaveBeenCalled()
    show(close)
    await vi.waitFor(() => expect(surface.send).toHaveBeenCalledOnce())
    expect(beginBacking).not.toHaveBeenCalled()
    gesture.painted(surface.send.mock.lastCall![0].id)
    expect(beginBacking).toHaveBeenCalledOnce()
    expect(beginBacking.mock.invocationCallOrder[0]).toBeLessThan(surface.setBounds.mock.invocationCallOrder[0])
    gesture.dispose()
    expect(close).toHaveBeenCalledOnce()
  })

  it('does not activate a stale native background after cancelling a pending cover', async () => {
    const { envelope, surface } = resizeFixture()
    const beginBacking = vi.fn(), close = vi.fn()
    const host = { ...surface, cover: vi.fn().mockResolvedValue(close), beginBacking }
    const gesture = createMiniFreeResize(host)
    gesture.start(start, envelope, 16, 'nw')
    gesture.dispose()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(beginBacking).not.toHaveBeenCalled()
  })

  it('keeps an interrupted resize transparent while cancelling its pending snapshot', async () => {
    const { envelope, surface } = resizeFixture()
    const beginBacking = vi.fn(), close = vi.fn()
    const host = { ...surface, cover: vi.fn().mockResolvedValue(close), beginBacking }
    const gesture = createMiniFreeResize(host)
    gesture.start(start, envelope, 16, 'nw')
    const target = { x: 60, y: 160, width: 390, height: 320 }
    gesture.request(target)
    expect(beginBacking).not.toHaveBeenCalled()
    gesture.finish()
    expect(surface.setBounds).toHaveBeenCalledExactlyOnceWith(target)
    expect(beginBacking).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(beginBacking).not.toHaveBeenCalled()
  })

  it.each(['empty', 'error'])('allows the mask to settle when the snapshot is %s', async result => {
    vi.useFakeTimers()
    try {
      const { envelope, surface } = resizeFixture()
      const beginBacking = vi.fn()
      const cover = async () => {
        if (result === 'error') throw new Error('capture failed')
        return undefined
      }
      const gesture = createMiniFreeResize({ ...surface, cover, beginBacking })
      gesture.start(start, envelope, 16, 'nw')
      await vi.advanceTimersByTimeAsync(47)
      expect(surface.send).not.toHaveBeenCalled()
      expect(beginBacking).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(surface.send).toHaveBeenCalledOnce()
      expect(beginBacking).not.toHaveBeenCalled()
      gesture.painted(surface.send.mock.lastCall![0].id)
      expect(beginBacking).toHaveBeenCalledOnce()
      expect(beginBacking.mock.invocationCallOrder[0]).toBeLessThan(surface.setBounds.mock.invocationCallOrder[0])
      gesture.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts ordinary paint if a transient cover never prepares', async () => {
    vi.useFakeTimers()
    try {
      const { envelope, surface } = resizeFixture()
      const cover = vi.fn<(rect: Rect, origin: Rect, radius: number, signal: AbortSignal) => Promise<undefined>>(
        () => new Promise(() => {}),
      )
      const beginBacking = vi.fn()
      const host = { ...surface, cover, beginBacking }
      const gesture = createMiniFreeResize(host)
      gesture.start(start, envelope, 0, 'nw')
      expect(beginBacking).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(250)
      expect(beginBacking).not.toHaveBeenCalled()
      expect(cover.mock.lastCall![3].aborted).toBe(true)
      expect(surface.send.mock.lastCall![0].rect).toEqual({ ...start, x: 0, y: 0 })
      gesture.painted(surface.send.mock.lastCall![0].id)
      expect(beginBacking).toHaveBeenCalledOnce()
      gesture.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([{ width: 2, height: 0 }, { width: 0, height: -1 }])(
    'abandons the fixed surface when native rounding materially changes or clips the envelope (%j)', (delta) => {
      const { gesture, envelope, surface, ack } = resizeFixture()
      const requested = resizeFromEdge(start, 'nw', -20, -30, min, max, area)
      surface.setBounds.mockReturnValueOnce({
        ...envelope,
        width: envelope.width + delta.width,
        height: envelope.height + delta.height,
      })
      gesture.start(start, envelope, 0, 'nw')
      gesture.request(requested)
      ack()
      expect(surface.setBounds.mock.calls).toEqual([[envelope], [requested]])
      expect(surface.send.mock.lastCall![0].rect).toBeNull()
      expect(gesture.request(start)).toBe(false)
    })
})
