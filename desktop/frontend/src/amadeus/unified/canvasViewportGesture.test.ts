// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, Profiler, useEffect, useRef, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { EditorView } from '@milkdown/kit/prose/view'
import { createViewportGestureDriver, VIEWPORT_IDLE_MS, viewportInnerTransform, writeViewportDom } from './canvasViewportGesture'
import { forgetViewport, recallViewport, rememberViewport, type Viewport } from './canvasKit'
import { CanvasStage } from './canvasStage'
import { noteMemoryId } from './viewMemory'

const accumulate = (count: number): Viewport => ({ x: count * -3, y: count * 2, z: 1 + count / 100 })

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('canvas viewport gesture driver', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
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
    expect((host.firstElementChild as HTMLElement | null)?.style.transform).toBe(viewportInnerTransform({ x: 0, y: -count, z: 1 }))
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

  const stageProps = (path: string, getView: () => unknown = () => null) => ({
    path,
    active: true,
    getView: getView as () => EditorView | null,
    main: { x: 0, y: 0, w: 720 },
    mainStored: false,
    elements: [],
    tree: {},
    onElements: vi.fn(),
    onTree: vi.fn(),
    onMain: vi.fn(),
    timeline: { log: [], future: [] },
    onCommit: vi.fn(),
    children: createElement('div'),
  })

  const mountStage = (path: string, onRender: () => void, getView?: () => unknown) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const key = noteMemoryId(null, path)
    rememberViewport(key, { x: 0, y: 0, z: 1 })
    act(() => {
      root.render(createElement(Profiler, { id: 'canvas-stage', onRender }, createElement(CanvasStage, stageProps(path, getView))))
    })
    const stage = host.querySelector<HTMLElement>('.amx-stage')
    if (!stage) throw new Error('CanvasStage did not mount')
    return { host, root, stage, key }
  }

  it.each([10, 100])('routes real CanvasStage wheel input for %s events without intermediate renders', (count) => {
    vi.useFakeTimers()
    let updates = 0
    const mounted = mountStage(`canvas-stage-wheel-${count}`, (_id?: string, phase?: string) => { if (phase === 'update') updates++ })
    const inner = mounted.host.querySelector<HTMLElement>('.amx-stage-inner')!
    for (let i = 0; i < count; i++) {
      act(() => { mounted.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true })) })
    }
    expect(updates).toBe(0)
    expect(inner.style.transform).toBe(viewportInnerTransform({ x: 0, y: -count, z: 1 }))
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: 0, z: 1 })
    act(() => { vi.advanceTimersByTime(VIEWPORT_IDLE_MS) })
    expect(updates).toBe(1)
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: -count, z: 1 })
    act(() => mounted.root.unmount())
    mounted.host.remove()
  })

  it('uses the latest real stage viewport for a context-menu coordinate conversion during a gesture', () => {
    vi.useFakeTimers()
    const attrs: { x?: number; y?: number } = {}
    const view = {
      state: {
        schema: {
          nodes: {
            amadeusCanvasCard: { createAndFill: (next: { x: number; y: number }) => { Object.assign(attrs, next); return {} } },
            paragraph: { create: () => ({}) },
          },
          text: () => ({}),
        },
        doc: { content: { size: 0 }, descendants: () => {}, forEach: () => {} },
        tr: {
          insert() { return this },
          setMeta() { return this },
        },
      },
      dispatch: vi.fn(),
      focus: vi.fn(),
    }
    const mounted = mountStage('canvas-stage-coordinate', () => {}, () => view)
    mounted.stage.getBoundingClientRect = () => ({ left: 10, top: 20, right: 410, bottom: 320, width: 400, height: 300, x: 10, y: 20, toJSON: () => ({}) })
    act(() => { mounted.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true })) })
    act(() => { mounted.stage.dispatchEvent(new MouseEvent('contextmenu', { clientX: 110, clientY: 120, bubbles: true, cancelable: true })) })
    const newCard = Array.from(document.querySelectorAll<HTMLButtonElement>('.amx-canvas-menu button')).find((button) => button.textContent?.includes('新建卡片'))
    expect(newCard).toBeTruthy()
    act(() => { newCard!.click() })
    expect(attrs.x).toBe(-100)
    expect(attrs.y).toBe(86)
    act(() => mounted.root.unmount())
    mounted.host.remove()
  })

  it('flushes and disposes the real stage gesture timer on unmount', () => {
    vi.useFakeTimers()
    const pendingRaf = new Set<number>()
    let nextRaf = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = ++nextRaf
      pendingRaf.add(id)
      void callback
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { pendingRaf.delete(id) })
    const mounted = mountStage('canvas-stage-unmount', () => {})
    act(() => { mounted.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true })) })
    act(() => mounted.root.unmount())
    expect(() => vi.runOnlyPendingTimers()).not.toThrow()
    expect(vi.getTimerCount()).toBe(0)
    expect(pendingRaf).toEqual(new Set())
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: -12, z: 1 })
    mounted.host.remove()
  })

  it('flushes the real stage viewport when the window loses focus', () => {
    vi.useFakeTimers()
    let updates = 0
    const mounted = mountStage('canvas-stage-blur', (_id?: string, phase?: string) => { if (phase === 'update') updates++ })
    act(() => { mounted.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 7, bubbles: true })) })
    expect(updates).toBe(0)
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(updates).toBe(1)
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: -7, z: 1 })
    act(() => mounted.root.unmount())
    mounted.host.remove()
  })

  it('does not create inactive viewport memory and fits after a later active mount', () => {
    vi.useFakeTimers()
    const path = 'canvas-stage-inactive-fit'
    const key = noteMemoryId(null, path)
    forgetViewport(key)

    const inactiveHost = document.createElement('div')
    document.body.appendChild(inactiveHost)
    const inactiveRoot = createRoot(inactiveHost)
    act(() => inactiveRoot.render(createElement(CanvasStage, {
      ...stageProps(path),
      active: false,
    })))
    act(() => inactiveRoot.unmount())
    inactiveHost.remove()
    expect(recallViewport(key)).toBeUndefined()

    const activeHost = document.createElement('div')
    document.body.appendChild(activeHost)
    const activeRoot = createRoot(activeHost)
    const view: { dom: HTMLElement | null } = { dom: null }
    act(() => activeRoot.render(createElement(CanvasStage, {
      ...stageProps(path, () => view as never),
      children: createElement('div', { className: 'amx-ucard', 'data-anchor': 'far-card' }),
    })))
    const stage = activeHost.querySelector<HTMLElement>('.amx-stage')!
    const inner = activeHost.querySelector<HTMLElement>('.amx-stage-inner')!
    stage.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    const card = activeHost.querySelector<HTMLElement>('.amx-ucard')!
    card.getBoundingClientRect = () => ({
      left: 1000, top: 800, right: 1200, bottom: 1000, width: 200, height: 200,
      x: 1000, y: 800, toJSON: () => ({}),
    })
    view.dom = card
    act(() => { vi.advanceTimersByTime(220) })
    expect(inner.style.transform).toBe(viewportInnerTransform({ x: -700, y: -600, z: 1 }))
    expect(recallViewport(key)).toEqual({ x: -700, y: -600, z: 1 })
    act(() => activeRoot.unmount())
    activeHost.remove()
  })

  it('persists the latest visual viewport when an active stage is cut out', () => {
    vi.useFakeTimers()
    const mounted = mountStage('canvas-stage-cutout', () => {})
    act(() => { mounted.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 9, bubbles: true })) })
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: 0, z: 1 })
    act(() => mounted.root.render(createElement(CanvasStage, { ...stageProps('canvas-stage-cutout'), active: false })))
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: -9, z: 1 })
    expect(vi.getTimerCount()).toBe(0)
    act(() => mounted.root.unmount())
    expect(recallViewport(mounted.key)).toEqual({ x: 0, y: -9, z: 1 })
    expect(vi.getTimerCount()).toBe(0)
    mounted.host.remove()
  })
})
