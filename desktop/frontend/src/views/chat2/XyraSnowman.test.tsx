// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XyraSnowman } from './XyraSnowman'
import { FRAME_MS } from './xyraSnowmanClock'

let root: Root
let push!: (on: boolean) => void
let see!: (on: boolean) => void
const put = vi.fn()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  put.mockClear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: put } as never)
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: (es: Array<{ isIntersecting: boolean }>) => void) { see = (on) => cb([{ isIntersecting: on }]) } observe(): void {} disconnect(): void {} })
  window.tangu = { onWindowActive: (cb: typeof push) => { push = cb; return () => {} } } as never // 退订后故意仍留着回调,模拟迟到的那一次
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<XyraSnowman />))
})
afterEach(() => { act(() => root.unmount()); delete window.tangu; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const frames = (ms: number): number => { const n = put.mock.calls.length; vi.advanceTimersByTime(ms); return put.mock.calls.length - n }

describe('堆雪人什么时候动', () => {
  it('主进程答复之前只画首帧;答复在前台才动,失焦就停', () => {
    expect(put).toHaveBeenCalledTimes(1); expect(frames(1000)).toBe(0)
    push(true); expect(frames(FRAME_MS * 5)).toBe(5)
    push(false); expect(frames(1000)).toBe(0)
  })
  it('一分钟没操作就停,动一下鼠标接着走', () => {
    push(true); vi.advanceTimersByTime(60_000); expect(frames(5000)).toBe(0)
    window.dispatchEvent(new Event('pointermove')); expect(frames(FRAME_MS * 3)).toBe(3)
  })
  it.each([
    ['观察器', () => see(false), () => see(true)],
    ['窗口状态', () => push(false), () => push(true)],
  ])('停着卸载后,迟到的%s回调不再起表', (_name, pause, late) => {
    push(true); pause(); expect(frames(1000)).toBe(0)
    act(() => root.unmount()); expect(vi.getTimerCount()).toBe(0)
    late(); expect(vi.getTimerCount()).toBe(0); expect(frames(1000)).toBe(0)
  })
})
