// @vitest-environment happy-dom
/** 整屏切换交给宿主时,画面(shownLeft)与 store(leftVisible)的先后:没宿主就是同一次渲染,有宿主就等快照拍完。 */
import { act, createElement as h, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./listFirst', async (original) => ({ ...(await original<object>()), listFirstNow: () => true }))
import { useWorkspace } from './singleColumnStore'
import { useSpaceStore } from './spaceRegistry'
import { drawerPreview, useDrawerDrag } from './SingleColumnHost'
import { installPageSlideHost, usePageSlide, useShownLeft, type PageSlideHost } from './pageSlide'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let div: HTMLDivElement
let root: Root
let uninstall: (() => void) | null = null
let renders: boolean[] = []
let log: string[] = []

function Shell() {
  const ref = useRef<HTMLDivElement | null>(null)
  const shown = useShownLeft()
  useDrawerDrag(ref, false, true, false)
  usePageSlide(ref)
  renders.push(shown)
  return h('div', { className: 'mb-shell', 'data-list-first': '', 'data-nav': shown ? 'list' : 'detail' },
    h('div', { ref, className: 'mb-body' },
      h('div', { className: 'mb-drawer mb-drawer--left' }), h('div', { className: 'mb-main' }), h('div', { className: 'mb-push-dim' })))
}
const nav = (): string | undefined => document.querySelector<HTMLElement>('.mb-shell')!.dataset.nav
const body = (): HTMLElement => document.querySelector<HTMLElement>('.mb-body')!
const flip = (v: boolean): Promise<void> => act(async () => { useWorkspace.setState({ leftVisible: v }) })
const defer = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }

function install(over: Partial<PageSlideHost> = {}) {
  const shots: Array<ReturnType<typeof defer<boolean>>> = []
  const runs: Array<ReturnType<typeof defer<void>>> = []
  uninstall = installPageSlideHost({
    ready: () => true,
    capture: (d) => { log.push(`capture ${d} ${nav()}`); const x = defer<boolean>(); shots.push(x); return x.promise },
    run: (d) => { log.push(`run ${d} ${nav()}`); const x = defer<void>(); runs.push(x); return x.promise },
    settle: () => { log.push('settle') },
    ...over,
  })
  return { shots, runs }
}

beforeEach(async () => {
  useWorkspace.setState({ leftVisible: true, rightVisible: false })
  div = document.createElement('div')
  document.body.appendChild(div)
  root = createRoot(div)
  await act(async () => { root.render(h(Shell)) })
  document.querySelector<HTMLElement>('.mb-drawer--left')!.getBoundingClientRect = () => ({ width: 412 }) as DOMRect
  renders = []; log = []
})
afterEach(async () => {
  uninstall?.(); uninstall = null
  await act(async () => { root.unmount() })
  div.remove()
  vi.useRealTimers()
})

it('没装宿主:画面与 store 同一次渲染', async () => {
  await flip(false)
  expect(nav()).toBe('detail')
  expect(renders).toEqual([false])
  expect(body().hasAttribute('data-slide')).toBe(false)
})

it('宿主关着:同上,不问它拍照', async () => {
  install({ ready: () => false })
  await flip(false)
  expect(renders).toEqual([false])
  expect(log).toEqual([])
})

it('有宿主:快照拍完之前画面不动;拍完一步换好并关掉过渡,滑完恢复', async () => {
  const { shots, runs } = install()
  await flip(false)
  expect(useWorkspace.getState().leftVisible).toBe(false)
  expect(nav()).toBe('list')
  expect(renders).not.toContain(false)
  await act(async () => { shots[0].resolve(true) })
  expect(nav()).toBe('detail')
  expect(body().hasAttribute('data-slide')).toBe(true)
  expect(log).toEqual(['capture open list', 'run open detail'])
  await act(async () => { runs[0].resolve() })
  expect(body().hasAttribute('data-slide')).toBe(false)
  await flip(true)
  expect(log.at(-1)).toBe('capture back detail')
})

it.each(['refused', 'threw'])('拍照没成(%s):画面跟上,过渡照旧走页面自己的', async (how) => {
  install({ capture: () => (how === 'threw' ? Promise.reject(new Error('gone')) : Promise.resolve(false)) })
  await flip(false)
  expect(nav()).toBe('detail')
  expect(body().hasAttribute('data-slide')).toBe(false)
  expect(log).toEqual(['settle'])
})

it('拍照没有回音:到点就不等了,晚到的回音不起作用', async () => {
  vi.useFakeTimers()
  const { shots } = install()
  await flip(false)
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(nav()).toBe('detail')
  await act(async () => { shots[0].resolve(true); await vi.advanceTimersByTimeAsync(0) })
  expect(body().hasAttribute('data-slide')).toBe(false)
  expect(log).toEqual(['capture open list', 'settle'])
})

it('还没拍完又翻回来:画面从没变过', async () => {
  const { shots } = install()
  await flip(false)
  await flip(true)
  await act(async () => { shots[0].resolve(true) })
  expect(nav()).toBe('list')
  expect(renders).not.toContain(false)
  expect(log).toEqual(['capture open list', 'settle'])
})

it('滑动中又翻:先落定这一次,再从新状态重新拍', async () => {
  const { shots, runs } = install()
  await flip(false)
  await act(async () => { shots[0].resolve(true) })
  await flip(true)
  expect(log).toEqual(['capture open list', 'run open detail', 'settle', 'capture back detail'])
  expect(nav()).toBe('detail')
  await act(async () => { runs[0].resolve() }) // 旧的那次收尾不许动新的
  await act(async () => { shots[1].resolve(true) })
  expect(nav()).toBe('list')
  expect(body().hasAttribute('data-slide')).toBe(true)
  await act(async () => { runs[1].resolve() })
  expect(body().hasAttribute('data-slide')).toBe(false)
})

it('拖拽 / 返回预览落定的那一翻:同一次提交里跟上', async () => {
  install()
  await flip(true)
  await act(async () => { useWorkspace.setState({ leftVisible: false }); uninstall!(); uninstall = null })
  expect(nav()).toBe('detail')
  install(); log = []
  expect(drawerPreview.begin('left')).toBe(true)
  await act(async () => { drawerPreview.end(true) })
  expect(nav()).toBe('list')
  expect(log).toEqual([])
})

it('换 Space 时布局重建带着翻的几下不接;下一拍起照常', async () => {
  vi.useFakeTimers()
  const { shots } = install()
  await act(async () => { useSpaceStore.setState({ activeSpaceId: 'other' }); useWorkspace.setState({ leftVisible: false }) })
  expect(nav()).toBe('detail')
  expect(log).toEqual([])
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  await flip(true)
  expect(log).toEqual(['capture back detail'])
  // 拍着的时候换了 Space:当场作罢
  await act(async () => { useSpaceStore.setState({ activeSpaceId: 'tangu' }) })
  expect(nav()).toBe('list')
  await act(async () => { shots[0].resolve(true) })
  expect(body().hasAttribute('data-slide')).toBe(false)
})

it.each(['data-phone-page', 'data-native-sheet'])('壳上盖着别的(%s):不接', async (attr) => {
  install()
  document.querySelector('.mb-shell')!.setAttribute(attr, 'open')
  await flip(false)
  expect(nav()).toBe('detail')
  expect(log).toEqual([])
})
