// Adapted from @excalidraw/laser-pointer in excalidraw/excalidraw#12621.
// The fork owns point streamlining. Constant-width ink pins pressure to 1
// and disables simplification, so only its XY outline and speed are needed.
import type { OutlineParts } from './freehandOutline'

type Point = [number, number, number]
export type ForkLaserPointer = {
  addPoint(point: Point): void
  stabilizeTail(): void
  stablePoints: Point[]
}

const vec = {
  add([ax, ay, ar]: Point, [bx, by, br]: Point): Point {
    return [ax + bx, ay + by, ar + br]
  },
  sub([ax, ay, ar]: Point, [bx, by, br]: Point): Point {
    return [ax - bx, ay - by, ar - br]
  },
  smul([x, y, r]: Point, s: number): Point {
    return [x * s, y * s, r * s]
  },
  norm([x, y, r]: Point): Point {
    return [x / Math.sqrt(x ** 2 + y ** 2), y / Math.sqrt(x ** 2 + y ** 2), r]
  },
  rot([x, y, r]: Point, rad: number): Point {
    return [Math.cos(rad) * x - Math.sin(rad) * y, Math.sin(rad) * x + Math.cos(rad) * y, r]
  },
  angle(p: Point, p1: Point, p2: Point) {
    return Math.atan2(p2[1] - p[1], p2[0] - p[0]) - Math.atan2(p1[1] - p[1], p1[0] - p[0])
  },
  normAngle(a: number) {
    return Math.atan2(Math.sin(a), Math.cos(a))
  },
  mag([x, y]: Point) {
    return Math.sqrt(x ** 2 + y ** 2)
  },
  dist([ax, ay]: Point, [bx, by]: Point): number {
    return Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2)
  },
}

export class ConstantOutline {
  private readonly forwardPoints: Point[] = []
  private readonly backwardPoints: Point[] = []
  private nextIndex = 1
  private prevSpeed = 0

  constructor(
    private readonly laser: ForkLaserPointer,
    private readonly size: number,
  ) {}

  append(points: readonly (readonly number[])[], from: number) {
    for (let i = from; i < points.length; i++) {
      this.laser.addPoint([points[i][0], points[i][1], 1])
    }
  }

  parts(): OutlineParts | null {
    this.laser.stabilizeTail()
    const points = this.laser.stablePoints
    if (points.length < 3) return null
    if (!this.forwardPoints.length) {
      const cap = this.getStartCap(points)
      this.forwardPoints.push(...cap)
      this.backwardPoints.push(cap[0])
    }
    this.extendOutlineSides(points)
    return {
      head: this.forwardPoints,
      middle: this.getEndCap(points).reverse(),
      footReversed: this.backwardPoints,
    }
  }

  /** Adds the outline sides of the points from `this.nextIndex` on. */
  private extendOutlineSides(points: Point[]) {
    const { forwardPoints, backwardPoints } = this
    let speed = this.prevSpeed

    const len = points.length

    let i = this.nextIndex
    for (; i < len - 1; i++) {
      const p = points[i - 1]
      const c = points[i]
      const n = points[i + 1]

      const d = vec.dist(p, c)
      speed = this.prevSpeed + (d - this.prevSpeed) * 0.2

      const cSize = this.size

      const dirPC = vec.norm(vec.sub(p, c))
      const dirNC = vec.norm(vec.sub(n, c))
      const p1dirPC = vec.rot(dirPC, Math.PI / 2)
      const p2dirPC = vec.rot(dirPC, -Math.PI / 2)
      const p1dirNC = vec.rot(dirNC, Math.PI / 2)
      const p2dirNC = vec.rot(dirNC, -Math.PI / 2)

      const p1PC = vec.add(c, vec.smul(p1dirPC, cSize))
      const p2PC = vec.add(c, vec.smul(p2dirPC, cSize))
      const p1NC = vec.add(c, vec.smul(p1dirNC, cSize))
      const p2NC = vec.add(c, vec.smul(p2dirNC, cSize))

      const ftdir = vec.add(p1dirPC, p2dirNC)
      const btdir = vec.add(p2dirPC, p1dirNC)

      const paPC = vec.add(c, vec.smul(vec.mag(ftdir) === 0 ? dirPC : vec.norm(ftdir), cSize))
      const paNC = vec.add(c, vec.smul(vec.mag(btdir) === 0 ? dirNC : vec.norm(btdir), cSize))

      const cAngle = vec.normAngle(vec.angle(c, p, n))
      const D_ANGLE = (75 / 180) * Math.PI * (speed > 35 ? 0.5 : 1)

      if (Math.abs(cAngle) < D_ANGLE) {
        const tAngle = Math.abs(vec.normAngle(Math.PI - cAngle)) // turn angle

        if (tAngle === 0) {
          continue
        }

        if (cAngle < 0) {
          backwardPoints.push(p2PC, paNC)

          for (let theta = 0; theta <= tAngle; theta += tAngle / 4) {
            forwardPoints.push(vec.add(c, vec.rot(vec.smul(p1dirPC, cSize), theta)))
          }

          for (let theta = tAngle; theta >= 0; theta -= tAngle / 4) {
            backwardPoints.push(vec.add(c, vec.rot(vec.smul(p1dirPC, cSize), theta)))
          }

          backwardPoints.push(paNC, p1NC)
        } else {
          forwardPoints.push(p1PC, paPC)

          for (let theta = 0; theta <= tAngle; theta += tAngle / 4) {
            backwardPoints.push(vec.add(c, vec.rot(vec.smul(p1dirPC, -cSize), -theta)))
          }

          for (let theta = tAngle; theta >= 0; theta -= tAngle / 4) {
            forwardPoints.push(vec.add(c, vec.rot(vec.smul(p1dirPC, -cSize), -theta)))
          }
          forwardPoints.push(paPC, p2NC)
        }
      } else {
        forwardPoints.push(paPC)
        backwardPoints.push(paNC)
      }

      this.prevSpeed = speed
    }

    this.nextIndex = i
  }

  private getStartCap(points: Point[]) {
    const [first, second] = points

    const dirFS = vec.norm(vec.sub(second, first))
    const ppdirFS = vec.rot(dirFS, -Math.PI / 2)

    const startCapSize = this.size
    const startCap: Point[] = []

    // Lowered threshold to 0.1,
    // ensuring virtually all strokes get proper rounded caps for visual consistency.
    if (startCapSize > 0.1) {
      for (let theta = 0; theta <= Math.PI; theta += Math.PI / 16) {
        startCap.unshift(vec.add(first, vec.rot(vec.smul(ppdirFS, startCapSize), -theta)))
      }

      startCap.unshift(vec.add(first, vec.smul(ppdirFS, -startCapSize)))
    } else {
      startCap.push(first)
    }

    return startCap
  }

  private getEndCap(points: Point[]) {
    const len = points.length
    const penultimate = points[len - 2]
    const ultimate = points[len - 1]

    const dirPU = vec.norm(vec.sub(penultimate, ultimate))
    const ppdirPU = vec.rot(dirPU, Math.PI / 2)

    const endCapSize = this.size
    const endCap: Point[] = []

    for (let theta = 0; theta <= Math.PI * 3; theta += Math.PI / 16) {
      endCap.push(vec.add(ultimate, vec.rot(vec.smul(ppdirPU, -endCapSize), -theta)))
    }

    return endCap
  }
}
