import type { MiniFreeResizeLayout } from '../shared/miniFreeResize'
import { miniResizeShape } from './miniResizeShape'
import { growRect, resizeFromEdge, visibleRect, type Rect } from './windowGeometry'

const WAIT_MS = 500
const INITIAL_WAIT_MS = 1500
const COVER_WAIT_MS = 250
const COVER_HOLD_MS = 48
const same = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

const originMoves = (a: Rect, b: Rect): boolean => a.x !== b.x || a.y !== b.y

type RectSize = Pick<Rect, 'width' | 'height'>
const contains = (outer: Rect, inner: Rect): boolean =>
  outer.x <= inner.x && outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height

/** The farthest valid rect contains every rect for this grip. North and west
 * grips share the opposite anchor by offsetting the card within that surface. */
export function miniFreeResizeEnvelope(start: Rect, edge: string, min: RectSize, max: RectSize, workArea: Rect): Rect | undefined {
  const dx = edge.includes('w') ? -max.width : edge.includes('e') ? max.width : 0
  const dy = edge.includes('n') ? -max.height : edge.includes('s') ? max.height : 0
  const envelope = resizeFromEdge(start, edge, dx, dy, min, max, workArea)
  if (contains(workArea, envelope) && contains(envelope, start)) return envelope
}

/** An earlier resize can move the anchor of the next grip. Keep every
 * on-display sequence inside the same native viewport, including a reversal
 * from one edge to its opposite. The native region still follows the card. */
export function miniInitialResizeBacking(card: Rect, workArea: Rect, scale: number, displayCount: number): Rect | undefined {
  // Keep the work-area surface to at most 8 MiB per BGRA frame. Larger or mixed-DPI
  // desktops keep the per-gesture viewport until native handoff has been verified there.
  if (displayCount !== 1 || scale !== 1 || workArea.width * workArea.height > 2 * 1024 * 1024) return
  if (contains(workArea, card)) return { ...workArea }
}

// A fractional-DPI HWND can round its content rect out by one DIP. All
// logical rectangles must still fit inside it and stay at their screen anchors.
const coversRoundedEnvelope = (actual: Rect, envelope: Rect): boolean =>
  contains(actual, envelope) && envelope.x - actual.x <= 1 && envelope.y - actual.y <= 1 &&
  actual.x + actual.width - envelope.x - envelope.width <= 1 &&
  actual.y + actual.height - envelope.y - envelope.height <= 1

const relative = (rect: Rect, origin: Rect): Rect => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y })
function fitCard(rect: Rect, area: Rect): Rect {
  const width = Math.min(rect.width, area.width), height = Math.min(rect.height, area.height)
  return {
    x: Math.max(area.x, Math.min(rect.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(rect.y, area.y + area.height - height)),
    width, height,
  }
}

interface FreeResizeSurface {
  readBacking?(): Rect | undefined
  beginBacking?(): void
  capture?(local: Rect): Promise<unknown>
  setBounds(rect: Rect): Rect | undefined
  setShape(rects: Rect[]): void
  send(layout: MiniFreeResizeLayout): void
  finished(rect: Rect, radius: number, retained?: true): void
  cover?(rect: Rect, backing: Rect, radius: number, signal: AbortSignal): Promise<(() => void) | undefined>
}

interface Gesture {
  start: Rect
  envelope: Rect
  requested: Rect
  painted: Rect
  radius: number
  anchorRight: boolean
  anchorBottom: boolean
  backing?: Rect
  cover?: () => void
  coverAttempt?: AbortController
  coverHold?: ReturnType<typeof setTimeout>
  compactPaint?: number
  rebase?: true
  rebasePaint?: number
  restartOnResize?: true
  released: boolean
  pending?: { id: number; rect: Rect; compact?: true }
}

export function createMiniFreeResize(surface: FreeResizeSurface) {
  let allowRetention = !!surface.readBacking
  let gesture: Gesture | undefined
  let retained: { local: Rect; radius: number } | undefined
  let initialPaint: { id: number; show: () => void; capturing?: true } | undefined
  let sequence = 0
  let deadline: ReturnType<typeof setTimeout> | undefined

  const setShape = (rect: Rect, origin: Rect, radius: number): void => {
    const { x, y } = relative(rect, origin)
    const rounded = miniResizeShape(rect.width, rect.height, radius)
    surface.setShape(rounded.length
      ? rounded.map(row => ({ ...row, x: row.x + x, y: row.y + y }))
      : [{ x, y, width: rect.width, height: rect.height }])
  }
  const resizeUnderCover = (from: Rect, target: Rect, visible: Rect, radius: number): Rect | undefined => {
    // Win32 can use either origin with the same region while it applies new
    // bounds. Keep that region inside the covered card at both positions.
    const interior = growRect(visible, -Math.ceil(radius) - 1)
    const stepX = Math.floor(interior.width / 2) - 2
    const stepY = Math.floor(interior.height / 2) - 2
    if (stepX < 1 || stepY < 1) return surface.setBounds(target)
    const count = Math.ceil(Math.max(Math.abs(from.x - target.x) / stepX, Math.abs(from.y - target.y) / stepY, 1))
    let previous = from
    for (let step = 1; step <= count; step++) {
      const towards = (start: number, end: number): number => start + Math.round((end - start) * step / count)
      const x = towards(from.x, target.x), y = towards(from.y, target.y)
      const upcoming = {
        x, y,
        width: towards(from.x + from.width, target.x + target.width) - x,
        height: towards(from.y + from.height, target.y + target.height) - y,
      }
      const safe = visibleRect(relative(interior, previous), relative(interior, upcoming))
      if (safe.width < 1 || safe.height < 1) return
      surface.setShape([safe])
      const actual = surface.setBounds(upcoming)
      if (!actual) return
      previous = actual
    }
    return previous
  }
  const dropCover = (current: Gesture): void => {
    current.coverAttempt?.abort()
    current.coverAttempt = undefined
    current.cover?.()
    current.cover = undefined
    clearTimeout(current.coverHold)
    current.coverHold = undefined
  }
  const end = (current: Gesture): void => {
    gesture = undefined
    clearTimeout(deadline)
    dropCover(current)
  }
  const parkedBounds = (origin = surface.readBacking?.()): Rect | undefined => {
    if (!retained || !origin) return
    const { local } = retained
    return { ...local, x: local.x + origin.x, y: local.y + origin.y }
  }
  const cancelInitialPaint = (): void => {
    if (!initialPaint) return
    initialPaint = undefined
    clearTimeout(deadline)
  }
  const compactRetained = (area?: Rect): void => {
    if (gesture?.rebase) end(gesture)
    const rect = parkedBounds(), radius = retained?.radius
    retained = undefined
    if (!rect || radius === undefined) return
    const actual = surface.setBounds(area ? fitCard(rect, area) : rect)
    if (!actual) return
    setShape(actual, actual, radius)
    surface.send({ id: ++sequence, rect: null })
  }
  const retainedLayout = (origin: Rect): MiniFreeResizeLayout | undefined => {
    if (!retained) return
    return { id: ++sequence, rect: retained.local, viewport: { width: origin.width, height: origin.height } }
  }
  const arm = (callback: () => void, wait = WAIT_MS): void => {
    clearTimeout(deadline)
    deadline = setTimeout(callback, wait)
    deadline.unref?.()
  }
  const holdPaint = (current: Gesture, callback: () => void): void => {
    current.coverHold = setTimeout(() => {
      current.coverHold = undefined
      if (gesture === current) callback()
    }, COVER_HOLD_MS)
    current.coverHold.unref?.()
  }
  const compact = (current: Gesture, keepCover: boolean): void => {
    clearTimeout(deadline)
    current.released = true
    current.pending = undefined
    if (!keepCover || !same(current.requested, current.painted)) dropCover(current)
    const actual = current.cover && current.backing
      ? resizeUnderCover(current.backing, current.requested, current.requested, current.radius)
      : surface.setBounds(current.requested)
    if (!actual) { end(current); return }
    setShape(actual, actual, current.radius)
    const id = ++sequence
    if (keepCover && current.cover) {
      current.compactPaint = id
      current.requested = actual
      arm(() => end(current))
    } else end(current)
    const layout: MiniFreeResizeLayout = { id, rect: null }
    if (current.compactPaint !== undefined) layout.viewport = { width: actual.width, height: actual.height }
    surface.send(layout)
    surface.finished(actual, current.radius)
  }
  const finish = (): void => {
    const current = gesture
    if (!current) return
    if (current.compactPaint || current.rebase) end(current)
    else compact(current, false)
  }
  const takeCover = (current: Gesture, rect: Rect, origin: Rect, next: () => void): void => {
    if (!surface.cover) { next(); return }
    const attempt = new AbortController()
    current.coverAttempt = attempt
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<undefined>(resolve => {
      timer = setTimeout(() => { attempt.abort(); resolve(undefined) }, COVER_WAIT_MS)
      timer.unref?.()
    })
    const showing = surface.cover(rect, origin, current.radius, attempt.signal).catch(() => undefined)
    void Promise.race([showing, timedOut]).then(cover => {
      clearTimeout(timer)
      if (gesture !== current || current.coverAttempt !== attempt) { cover?.(); return }
      current.coverAttempt = undefined
      current.cover = cover
      next()
    })
  }
  const askToPaint = (current: Gesture, rect: Rect, origin: Rect): void => {
    const id = ++sequence
    if (current.rebasePaint !== undefined) current.rebasePaint = id
    current.pending = { id, rect }
    arm(() => compact(current, current.released))
    const layout: MiniFreeResizeLayout = { id, rect: relative(rect, origin) }
    if (current.anchorRight) layout.right = origin.x + origin.width - rect.x - rect.width
    if (current.anchorBottom) layout.bottom = origin.y + origin.height - rect.y - rect.height
    if ((current.cover || surface.readBacking) && current.backing) layout.viewport = { width: origin.width, height: origin.height }
    surface.send(layout)
  }
  const stageCompact = (current: Gesture, backing: Rect): void => {
    if (!current.cover) { compact(current, false); return }
    // The compact HWND can briefly reuse the larger compositor frame. Paint
    // the card at the new viewport origin while the cover still masks it.
    const id = ++sequence
    const rect = { ...current.painted, x: 0, y: 0 }
    current.pending = { id, rect, compact: true }
    arm(() => compact(current, true))
    surface.send({ id, rect, viewport: { width: backing.width, height: backing.height } })
  }
  const next = (current: Gesture): void => {
    const backing = current.backing
    if (current.pending || current.coverAttempt || current.coverHold || current.compactPaint || current.restartOnResize || !backing) return
    if (!same(current.requested, current.painted)) {
      askToPaint(current, current.requested, backing)
    } else if (current.released) {
      if (allowRetention) {
        // Keep the painted viewport after release. Moving or shrinking its
        // HWND would let Windows switch composited pixels and hit-testing apart.
        retained = { local: relative(current.painted, backing), radius: current.radius }
        end(current)
        surface.finished(current.painted, current.radius, true)
      } else if (originMoves(backing, current.requested)) {
        takeCover(current, current.painted, backing, () => stageCompact(current, backing))
      } else compact(current, false)
    }
  }

  return {
    reserveBeforeShow(card: Rect, backing: Rect, radius: number): boolean {
      if (!allowRetention) return false
      const actual = surface.setBounds(backing)
      if (!actual || !contains(actual, card)) {
        allowRetention = false
        surface.setBounds(card)
        return false
      }
      retained = { local: relative(card, actual), radius }
      setShape(card, actual, radius)
      return true
    },
    displayChanged(workArea: Rect): boolean {
      if (!allowRetention && !gesture) return false
      allowRetention = false
      const waiting = initialPaint
      cancelInitialPaint()
      if (gesture) {
        const fitted = fitCard(gesture.requested, workArea)
        if (!same(fitted, gesture.requested)) {
          gesture.requested = fitted
          gesture.compactPaint = undefined
        }
      }
      finish()
      compactRetained(workArea)
      waiting?.show()
      return true
    },
    cancelInitialPaint,
    waitForInitialPaint(show: () => void): void {
      if (initialPaint || gesture) return
      const origin = surface.readBacking?.()
      const layout = origin && retainedLayout(origin)
      if (!layout) { show(); return }
      initialPaint = { id: layout.id, show }
      arm(() => {
        initialPaint = undefined
        compactRetained()
        show()
      }, INITIAL_WAIT_MS)
      surface.send({ ...layout, initial: true })
    },
    rebaseRetained(workArea: Rect): void {
      const from = surface.readBacking?.(), radius = retained?.radius
      if (gesture || initialPaint || !surface.cover || !from || radius === undefined) return
      // A title drag can translate the work-area-sized HWND. Reuse that same
      // surface on this display without expanding a compact resize viewport.
      if (!originMoves(from, workArea) || Math.abs(from.width - workArea.width) > 1 ||
          Math.abs(from.height - workArea.height) > 1) return
      const card = parkedBounds(from)
      if (!card || !contains(workArea, card)) return
      const current: Gesture = {
        start: card, envelope: workArea, requested: card, painted: card, radius,
        released: true, rebase: true, anchorRight: false, anchorBottom: false,
      }
      gesture = current
      takeCover(current, card, from, () => {
        const measured = surface.readBacking?.()
        if (!current.cover || !measured || !same(measured, from)) { end(current); return }
        const actual = resizeUnderCover(from, workArea, card, radius) ?? surface.readBacking?.()
        // If Windows limited an intermediate move, preserve the same screen
        // rect using its actual viewport. A clipped card needs compact bounds.
        const backing = actual && contains(actual, card) ? actual : surface.setBounds(card)
        if (!backing) { end(current); return }
        const visible = contains(backing, card) ? card : backing
        retained = { local: relative(visible, backing), radius }
        setShape(visible, backing, radius)
        const layout = retainedLayout(backing)!
        current.rebasePaint = layout.id
        arm(() => end(current))
        surface.send(layout)
      })
    },
    prepareTitleMove(): boolean {
      const current = gesture
      // An owned snapshot is still at the previous screen position. A new
      // native move can continue once the rebased card has actually painted.
      if (current?.rebasePaint !== undefined && !current.coverHold) return false
      if (current?.rebase) end(current)
      return true
    },
    prepareResize(): Rect | undefined {
      // The down event establishes its anchor. Preserve an already rebased
      // cover and its visible anchor until the first size change takes over.
      if (gesture?.rebasePaint !== undefined || gesture?.restartOnResize) {
        gesture.restartOnResize = true
        return gesture.painted
      }
      // The next grip can go down before the final paint ACK of the last
      // gesture. Anchor it to the region that received the press. A click
      // without movement resumes the old request on release.
      if (allowRetention && gesture?.released && gesture.backing && gesture.pending && !gesture.cover) {
        const { backing, painted } = gesture
        clearTimeout(deadline)
        gesture.pending = undefined
        gesture.restartOnResize = true
        surface.send({ id: ++sequence, rect: relative(painted, backing), viewport: { width: backing.width, height: backing.height } })
        return painted
      }
      finish()
    },
    start(start: Rect, envelope: Rect, radius: number, edge: string): void {
      let rebaseCover: (() => void) | undefined
      let rebasePaint: number | undefined
      if (gesture?.rebase || gesture?.restartOnResize) {
        if (gesture.rebasePaint !== undefined && gesture.cover) {
          rebasePaint = gesture.rebasePaint
          rebaseCover = gesture.cover
          gesture.cover = undefined
        } else if (gesture.restartOnResize && gesture.backing && allowRetention) {
          retained = { local: relative(start, gesture.backing), radius }
        }
        end(gesture)
      }
      const current: Gesture = {
        start, envelope, requested: start, painted: start, radius, released: false, cover: rebaseCover, rebasePaint,
        anchorRight: edge.includes('w'), anchorBottom: edge.includes('n'),
      }
      gesture = current
      const backing = (retained || rebaseCover) && surface.readBacking?.()
      if (backing && contains(backing, envelope)) {
        retained = undefined
        current.backing = backing
        setShape(start, backing, radius)
        surface.beginBacking?.()
        if (current.cover) askToPaint(current, start, backing)
        return
      }
      compactRetained()
      // Mask the old HWND before painting the opaque backing into its viewport.
      setShape(start, start, radius)
      const prime = () => {
        if (current.released && !current.cover) compact(current, false)
        else askToPaint(current, start, start)
      }
      if (surface.cover && !current.cover && originMoves(start, envelope)) {
        const maskedAt = performance.now()
        takeCover(current, start, start, () => {
          // A failed capture can return before DWM applies the rounded region.
          // The first layout also paints a solid page background.
          if (!current.cover && !current.released && performance.now() - maskedAt < COVER_HOLD_MS) holdPaint(current, prime)
          else prime()
        })
      }
      else prime()
    },
    request(rect: Rect): boolean {
      if (!gesture || gesture.rebase || gesture.restartOnResize) return false
      if (gesture.released) return true
      if (!contains(gesture.envelope, rect)) {
        finish()
        return false
      }
      gesture.requested = rect
      next(gesture)
      return true
    },
    release(): boolean {
      const current = gesture
      if (!current) return false
      current.restartOnResize = undefined
      if (current.rebase) return false
      if (current.released) { next(current); return true }
      current.released = true
      if (!current.backing) {
        if (same(current.start, current.requested) || (!current.coverAttempt && !current.cover)) compact(current, false)
      } else next(current)
      return true
    },
    painted(id: number): void {
      if (initialPaint?.id === id) {
        const waiting = initialPaint
        if (waiting.capturing) return
        const finish = (): void => {
          if (initialPaint !== waiting) return
          cancelInitialPaint()
          waiting.show()
        }
        if (!surface.capture || !retained) { finish(); return }
        // A CSS ACK can precede the first frame of the hidden HWND. Both the
        // capture and the timeout belong to this document, even across reload.
        waiting.capturing = true
        arm(finish, 300)
        try { void surface.capture(retained.local).then(finish, finish) } catch { finish() }
        return
      }
      const current = gesture
      if (!current) return
      if (current.rebase) {
        if (current.rebasePaint === id && !current.coverHold) {
          clearTimeout(deadline)
          holdPaint(current, () => end(current))
        }
        return
      }
      if (current.compactPaint !== undefined) {
        if (current.compactPaint === id && !current.coverHold) {
          clearTimeout(deadline)
          holdPaint(current, () => end(current))
        }
        return
      }
      const request = current.pending
      if (request?.id !== id) return
      clearTimeout(deadline)
      current.pending = undefined
      if (request.compact) {
        holdPaint(current, () => compact(current, true))
        return
      }
      if (!current.backing) {
        // The first layout was acknowledged. A cancelled snapshot or stale
        // paint cannot turn a still-rectangular owner opaque.
        surface.beginBacking?.()
        const actual = current.cover
          ? resizeUnderCover(current.start, current.envelope, current.start, current.radius)
          : surface.setBounds(current.envelope)
        if (!actual || !coversRoundedEnvelope(actual, current.envelope)) { compact(current, true); return }
        current.backing = actual
        setShape(current.start, actual, current.radius)
        // Repaint directly underneath the opening snapshot before moving it.
        askToPaint(current, current.cover ? current.start : current.requested, actual)
        return
      }
      if (current.rebasePaint === id) current.rebasePaint = undefined
      const backing = current.backing
      const commit = (): void => {
        current.painted = request.rect
        setShape(request.rect, backing, current.radius)
        dropCover(current)
        next(current)
      }
      if (current.cover) holdPaint(current, commit)
      else commit()
    },
    bounds: () => (gesture?.restartOnResize ? gesture.painted : gesture?.requested) ?? parkedBounds(),
    active: () => gesture !== undefined,
    hasRetained: () => retained !== undefined,
    refreshRetainedShape(): void {
      if (!retained) return
      const origin = surface.readBacking?.(), rect = parkedBounds(origin)
      if (origin && rect) {
        const layout = retainedLayout(origin)
        if (layout) surface.send(layout)
        setShape(rect, origin, retained.radius)
      }
    },
    compactRetained,
    finish,
    dispose(): void {
      if (gesture) end(gesture)
      clearTimeout(deadline)
      initialPaint = undefined
      retained = undefined
    },
  }
}
