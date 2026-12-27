// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect, useRef, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createViewportGestureDriver, VIEWPORT_IDLE_MS, viewportInnerTransform, writeViewportDom } from './canvasViewportGesture'
import type { Viewport } from './canvasKit'

const accumulate = (count: number): Viewport => ({ x: count * -3, y: count * 2, z: 1 + count / 100 })

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('canvas viewport gesture driver', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([10, 100])('dispatches %s wheel events with one stage render after settling', (count) => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.appendChild(host)
    let root: Root | null = createRoot(host)
    let stageRenders = 0

    function Probe(): ReactElement {
      stageRenders++
      const [state, setState] = useState<Viewport>({ x: 0, y: 0, z: 1 })
      const latest = useRef(state)
      const inner = useRef<HTMLDivElement | null>(null)
      const grid = useRef<HTMLDivElement | null>(null)
      const driver = useRef<ReturnType<typeof createViewportGestureDriver> | null>(null)
      if (!driver.current) {
        driver.current = createViewportGestureDriver({
          onVisual: (next) => {
            latest.current = next
            writeViewportDom(next, inner.current, grid.current)
          },
          onCommit: setState,
        })
      }
      useEffect(() => {
        const onWheel = (event: WheelEvent): void => {
          const cur = latest.current
          driver.current!.update({ x: cur.x - event.deltaX, y: cur.y - event.deltaY, z: cur.z })
        }
        host.addEventListener('wheel', onWheel)
        return () => {
          driver.current!.cancel()
          driver.current!.dispose()
          host.removeEventListener('wheel', onWheel)
        }
      }, [])
      return createElement('div', { 'data-state-x': String(state.x), 'data-state-y': String(state.y), ref: inner }, createElement('div', { ref: grid }))
    }

    act(() => { root!.render(createElement(Probe)) })
    for (let i = 0; i < count; i++) {
      act(() => { host.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true })) })
    }
    expect(stageRenders).toBe(1)
    expect(host.firstElementChild?.getAttribute('data-state-x')).toBe('0')
    act(() => { vi.advanceTimersByTime(VIEWPORT_IDLE_MS) })
    expect(stageRenders).toBe(2)
    expect(host.firstElementChild?.getAttribute('data-state-x')).toBe('0')
    expect(host.firstElementChild?.getAttribute('data-state-y')).toBe(String(-count))
    expect(host.firstElementChild?.style.transform).toBe(viewportInnerTransform({ x: 0, y: -count, z: 1 }))
    act(() => root!.unmount())
    root = null
    host.remove()
  })

  it.each([10, 100])('keeps %s wheel updates out of stage renders until input settles', (count) => {
    vi.useFakeTimers()
    const inner = document.createElement('div')
    const grid = document.createElement('div')
    let latest: Viewport = { x: 0, y: 0, z: 1 }
    let state: Viewport = latest
    let renders = 0
    const driver = createViewportGestureDriver({
      onVisual: (next) => {
        latest = next
        writeViewportDom(next, inner, grid)
      },
      onCommit: (next) => {
        state = next
        renders++
      },
    })

    for (let i = 1; i <= count; i++) driver.update(accumulate(i))

    expect(renders).toBe(0)
    expect(latest).toEqual(accumulate(count))
    expect(inner.style.transform).toBe(viewportInnerTransform(accumulate(count)))
    expect(grid.style.getPropertyValue('--amx-grid-step')).toBe(`${24 * accumulate(count).z}px`)
    vi.advanceTimersByTime(VIEWPORT_IDLE_MS)
    expect(renders).toBe(1)
    expect(state).toEqual(accumulate(count))
    expect(vi.getTimerCount()).toBe(0)
    driver.dispose()
  })

  it('keeps a slow pointer gesture uncommitted until pointerup explicitly flushes it', () => {
    vi.useFakeTimers()
    const commits: Viewport[] = []
    const driver = createViewportGestureDriver({ onVisual: () => {}, onCommit: (next) => commits.push(next) })
    const last = { x: -44, y: 18, z: 0.9 }
    driver.update({ x: -10, y: 4, z: 1 }, false)
    vi.advanceTimersByTime(VIEWPORT_IDLE_MS * 3)
    driver.update(last, false)
    expect(commits).toEqual([])
    expect(driver.flush()).toEqual(last)
    expect(commits).toEqual([last])
    driver.dispose()
  })

  it('coordinate conversion can read the latest visual viewport before state commits', () => {
    vi.useFakeTimers()
    const rect = { left: 10, top: 20 }
    const latest = { current: { x: 0, y: 0, z: 1 } as Viewport }
    const driver = createViewportGestureDriver({
      onVisual: (next) => { latest.current = next },
      onCommit: () => {},
    })
    driver.update({ x: -60, y: 30, z: 2 })
    const toStage = (clientX: number, clientY: number): { x: number; y: number } => ({
      x: ((clientX - rect.left) - latest.current.x) / latest.current.z,
      y: ((clientY - rect.top) - latest.current.y) / latest.current.z,
    })
    expect(toStage(110, 120)).toEqual({ x: 80, y: 35 })
    driver.cancel()
    driver.dispose()
  })

  it('commits a pending gesture before a later programmatic viewport and never lets the idle timer overwrite it', () => {
    vi.useFakeTimers()
    const commits: Viewport[] = []
    const driver = createViewportGestureDriver({ onVisual: () => {}, onCommit: (next) => commits.push(next) })
    const pending = { x: -20, y: 12, z: 1.1 }
    const later = { x: 80, y: -40, z: 0.75 }
    driver.update(pending)
    driver.commit(later)
    vi.advanceTimersByTime(VIEWPORT_IDLE_MS)
    expect(commits).toEqual([pending, later])
    driver.dispose()
  })

  it('cancels the idle callback on unmount while returning the latest viewport for persistence', () => {
    vi.useFakeTimers()
    const commits: Viewport[] = []
    const driver = createViewportGestureDriver({ onVisual: () => {}, onCommit: (next) => commits.push(next) })
    const pending = { x: 14, y: -8, z: 1.25 }
    driver.update(pending)
    const retained = driver.cancel()
    driver.dispose()
    expect(retained).toEqual(pending)
    expect(() => vi.runOnlyPendingTimers()).not.toThrow()
    expect(commits).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
