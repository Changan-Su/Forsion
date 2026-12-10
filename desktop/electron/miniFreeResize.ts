import type { MiniFreeResizeLayout } from '../shared/miniFreeResize'
import { miniResizeShape } from './miniResizeShape'
import { resizeFromEdge, type Rect } from './windowGeometry'

const WAIT_MS = 500
const same = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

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

// A fractional-DPI HWND can round its content rect out by one DIP. All
// logical rectangles must still fit inside it and stay at their screen anchors.
const coversRoundedEnvelope = (actual: Rect, envelope: Rect): boolean =>
  contains(actual, envelope) && envelope.x - actual.x <= 1 && envelope.y - actual.y <= 1 &&
  actual.x + actual.width - envelope.x - envelope.width <= 1 &&
  actual.y + actual.height - envelope.y - envelope.height <= 1

const relative = (rect: Rect, origin: Rect): Rect => ({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y })

interface FreeResizeSurface {
  setBounds(rect: Rect): Rect | undefined
  setShape(rects: Rect[]): void
  send(layout: MiniFreeResizeLayout): void
  finished(rect: Rect, radius: number): void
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
  released: boolean
  pending?: { id: number; rect: Rect }
}

export function createMiniFreeResize(surface: FreeResizeSurface) {
  let gesture: Gesture | undefined
  let sequence = 0
  let deadline: ReturnType<typeof setTimeout> | undefined

  const setShape = (rect: Rect, origin: Rect, radius: number): void => {
    const { x, y } = relative(rect, origin)
    const rounded = miniResizeShape(rect.width, rect.height, radius)
    surface.setShape(rounded.length
      ? rounded.map(row => ({ ...row, x: row.x + x, y: row.y + y }))
      : [{ x, y, width: rect.width, height: rect.height }])
  }
  const finish = (): void => {
    const current = gesture
    if (!current) return
    gesture = undefined
    clearTimeout(deadline)
    const actual = surface.setBounds(current.requested)
    if (!actual) return
    setShape(actual, actual, current.radius)
    surface.send({ id: ++sequence, rect: null })
    surface.finished(actual, current.radius)
  }
  const askToPaint = (current: Gesture, rect: Rect, origin: Rect): void => {
    const id = ++sequence
    current.pending = { id, rect }
    deadline = setTimeout(finish, WAIT_MS)
    deadline.unref?.()
    const layout: MiniFreeResizeLayout = { id, rect: relative(rect, origin) }
    if (current.anchorRight) layout.right = origin.x + origin.width - rect.x - rect.width
    if (current.anchorBottom) layout.bottom = origin.y + origin.height - rect.y - rect.height
    surface.send(layout)
  }
  const next = (current: Gesture): void => {
    if (current.pending || !current.backing) return
    if (!same(current.requested, current.painted)) askToPaint(current, current.requested, current.backing)
    else if (current.released) finish()
  }

  return {
    start(start: Rect, envelope: Rect, radius: number, edge: string): void {
      const current: Gesture = {
        start, envelope, requested: start, painted: start, radius, released: false,
        anchorRight: edge.includes('w'), anchorBottom: edge.includes('n'),
      }
      gesture = current
      askToPaint(current, start, start)
    },
    request(rect: Rect): boolean {
      if (!gesture) return false
      if (!contains(gesture.envelope, rect)) {
        finish()
        return false
      }
      gesture.requested = rect
      next(gesture)
      return true
    },
    release(): boolean {
      if (!gesture) return false
      if (!gesture.backing) finish()
      else {
        gesture.released = true
        next(gesture)
      }
      return true
    },
    painted(id: number): void {
      const current = gesture
      const request = current?.pending
      if (!current || request?.id !== id) return
      clearTimeout(deadline)
      current.pending = undefined
      if (!current.backing) {
        setShape(current.start, current.start, current.radius)
        const actual = surface.setBounds(current.envelope)
        if (!actual || !coversRoundedEnvelope(actual, current.envelope)) { finish(); return }
        current.backing = actual
        setShape(current.start, actual, current.radius)
        askToPaint(current, current.requested, actual)
        return
      }
      current.painted = request.rect
      setShape(current.painted, current.backing, current.radius)
      next(current)
    },
    bounds: () => gesture?.requested,
    finish,
    dispose(): void {
      gesture = undefined
      clearTimeout(deadline)
    },
  }
}
