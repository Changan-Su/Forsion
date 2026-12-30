import { GRID_STEP, type Viewport } from './canvasKit'

/** Wheel input has no end event, so the last event settles after a short idle gap. */
export const VIEWPORT_IDLE_MS = 80

export const viewportInnerTransform = (vp: Viewport): string =>
  `translate(${vp.x}px, ${vp.y}px) scale(${vp.z})`

const viewportGridStyle = (vp: Viewport, step = GRID_STEP): { step: string; transform: string } => {
  const size = step * vp.z
  const phase = (value: number): number => ((value % size) + size) % size
  return { step: `${size}px`, transform: `translate3d(${phase(vp.x)}px, ${phase(vp.y)}px, 0)` }
}

/** Apply the only DOM writes needed while a viewport gesture is in progress. */
export function writeViewportDom(vp: Viewport, inner: HTMLElement | null, grid: HTMLElement | null): void {
  if (inner) inner.style.transform = viewportInnerTransform(vp)
  if (grid) {
    const style = viewportGridStyle(vp)
    grid.style.setProperty('--amx-grid-step', style.step)
    grid.style.transform = style.transform
  }
}

export interface ViewportGestureDriver {
  update: (next: Viewport, settleAfterIdle?: boolean) => void
  flush: () => Viewport | null
  /** Drop the pending timer while retaining the latest visual value for unmount persistence. */
  cancel: () => Viewport | null
  /** Commit a programmatic camera change, after first committing any user gesture in flight. */
  commit: (next: Viewport) => void
  dispose: () => void
}

interface ViewportGestureDriverOptions {
  onVisual: (next: Viewport) => void
  onCommit: (next: Viewport) => void
}

/**
 * Keeps gesture updates out of React state until input settles. The latest value
 * remains available to coordinate conversion through the caller's ref.
 */
export function createViewportGestureDriver({ onVisual, onCommit }: ViewportGestureDriverOptions): ViewportGestureDriver {
  let pending: Viewport | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const clearTimer = (): void => {
    if (timer == null) return
    clearTimeout(timer)
    timer = null
  }

  const settle = (): Viewport | null => {
    clearTimer()
    const next = pending
    pending = null
    if (next && !disposed) onCommit(next)
    return next
  }

  const update = (next: Viewport, settleAfterIdle = true): void => {
    if (disposed) return
    onVisual(next)
    pending = next
    clearTimer()
    if (!settleAfterIdle) return
    timer = setTimeout(() => {
      timer = null
      settle()
    }, VIEWPORT_IDLE_MS)
  }

  const cancel = (): Viewport | null => {
    clearTimer()
    const next = pending
    pending = null
    return next
  }

  const commit = (next: Viewport): void => {
    if (disposed) return
    const before = cancel()
    if (before) onCommit(before)
    onVisual(next)
    onCommit(next)
  }

  return {
    update,
    flush: settle,
    cancel,
    commit,
    dispose: () => {
      clearTimer()
      pending = null
      disposed = true
    },
  }
}
