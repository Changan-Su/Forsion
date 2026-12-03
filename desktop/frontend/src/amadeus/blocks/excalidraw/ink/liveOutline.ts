// Only the stylus append path vouches for a reusable prefix. Restored elements,
// edits, exports after lift and inactive boards use the fork's normal renderer.
import { ConstantOutline, type ForkLaserPointer } from './constantOutline'
import { FreehandOutline, OutlineSvgPath } from './freehandOutline'

type Samples = {
  points: readonly (readonly number[])[]
  pressures: readonly number[]
  simulatePressure: boolean
}
type Cap = { cap?: boolean; taper?: boolean | number }
type Brush = {
  thinning?: number
  smoothing?: number
  streamline?: number
  simulatePressure?: boolean
  easing?: string
  start?: Cap
  end?: Cap
}
type InkElement = Samples & {
  strokeWidth: number
  strokeOptions?: { variability?: string }
  customData?: { strokeOptions?: { options?: Brush } }
}
type Generator = FreehandOutline | ConstantOutline
type PathCache = {
  generator: Generator
  svg: OutlineSvgPath
  count: number
  firstPressure?: number
  lastPressure?: number
  cached?: string
  brush?: Brush
  constant: boolean
  width: number
  streamline: number
}
type LiveStroke = { samples: Samples; plain?: PathCache; custom?: PathCache }
const live = new WeakMap<object, LiveStroke>()
const sine = (t: number) => Math.sin((t * Math.PI) / 2)
const linear = (t: number) => t

export function recordAppend(element: Samples, next: Samples) {
  const state = live.get(element)
  // A promoted stroke or an external replacement needs a new generator.
  // The preceding endpoint is still in the variable generator’s mutable tail.
  if (
    state &&
    state.samples.points === element.points &&
    state.samples.pressures === element.pressures &&
    state.samples.simulatePressure === next.simulatePressure
  ) {
    state.samples = next
  } else {
    live.set(element, { samples: next })
  }
}

export function finishOutline(element: object) {
  live.delete(element)
}

export function liveSvgPath(
  element: InkElement,
  kind: 'plain' | 'custom',
  streamline: number,
  createLaser: (element: InkElement) => ForkLaserPointer,
  easings?: Record<string, (t: number) => number>,
): string | undefined {
  const state = live.get(element)
  if (
    !state ||
    state.samples.points !== element.points ||
    state.samples.pressures !== element.pressures ||
    state.samples.simulatePressure !== element.simulatePressure
  )
    return

  const brush = kind === 'custom' ? element.customData?.strokeOptions?.options : undefined
  if (kind === 'custom') {
    // Flat caps and tapers have a different outline, sometimes depending on
    // total length. Keep the fork's renderer for those brushes.
    if (
      !brush ||
      brush.start?.taper ||
      brush.end?.taper ||
      brush.start?.cap === false ||
      brush.end?.cap === false
    )
      return
    streamline = brush.streamline ?? 0.5
  }
  const constant = kind === 'plain' && element.strokeOptions?.variability === 'constant'
  let cache = state[kind]
  if (
    !cache ||
    cache.brush !== brush ||
    cache.constant !== constant ||
    cache.width !== element.strokeWidth ||
    cache.streamline !== streamline ||
    (!constant && !element.simulatePressure && cache.firstPressure !== element.pressures[0])
  ) {
    const generator = constant
      ? new ConstantOutline(createLaser(element), element.strokeWidth * 1.4)
      : new FreehandOutline({
          size: element.strokeWidth * 4.25,
          thinning: brush ? (brush.thinning ?? 0.5) : 0.6,
          smoothing: brush?.smoothing ?? 0.5,
          streamline,
          simulatePressure: brush?.simulatePressure ?? element.simulatePressure,
          easing: brush ? (easings?.[brush.easing ?? ''] ?? linear) : sine,
        })
    cache = state[kind] = {
      generator,
      svg: new OutlineSvgPath(),
      count: 0,
      firstPressure: element.pressures[0],
      brush,
      constant,
      width: element.strokeWidth,
      streamline,
    }
  }

  const lastPressure = element.pressures[element.points.length - 1]
  if (cache.count !== element.points.length || (!constant && cache.lastPressure !== lastPressure)) {
    const generator = cache.generator
    if (generator instanceof ConstantOutline) generator.append(element.points, cache.count)
    else generator.update(element.points, element.simulatePressure ? null : element.pressures)
    const parts = generator instanceof ConstantOutline ? generator.parts() : generator.getParts()
    cache.cached = parts ? cache.svg.build(parts) : undefined
    cache.count = element.points.length
    cache.lastPressure = lastPressure
  }
  return cache.cached
}
