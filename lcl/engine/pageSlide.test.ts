// @vitest-environment happy-dom
/** 整屏切换交给宿主时,画面(shownLeft)与 store(leftVisible)的先后:没宿主就是同一次渲染,有宿主就等快照拍完。 */
import { act, createElement as h, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./listFirst', async (original) => ({ ...(await original<object>()), listFirstNow: () => true }))
import { useWorkspace } from './singleColumnStore'
import { useSpaceStore } from './spaceRegistry'
import { drawerPreview, useDrawerDrag } from './SingleColumnHost'
import { followedLeft, installPageSlideHost, listLevelNow, pageSlideBack, usePageSlide, useShownLeft, type PageSlideHost } from './pageSlide'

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

/** 进到主区,装一个能跟手的宿主。 */
async function followable(over: Partial<PageSlideHost> = {}) {
  await flip(false)
  const covers: Array<ReturnType<typeof defer<void>>> = []
  const it = install({ uncover: () => { log.push(`uncover ${nav()}`); const x = defer<void>(); covers.push(x); return x.promise }, ...over })
  log = []
  return { ...it, covers }
}
const refused = vi.fn()

it('返回手势:盖板底下先画成列表,store 不动;成了才翻', async () => {
  const { shots, runs } = await followable()
  await act(async () => { expect(pageSlideBack.begin(refused)).toBe(true) })
  expect([nav(), followedLeft()]).toEqual(['detail', false])
  await act(async () => { shots[0].resolve(true) })
  expect([nav(), followedLeft(), useWorkspace.getState().leftVisible]).toEqual(['list', true, false])
  expect(listLevelNow()).toBe(true) // 顶栏的「⋯」按它取:不把对话那一页的菜单画到列表上
  await act(async () => { expect(pageSlideBack.commit()).toBe(true) })
  expect(useWorkspace.getState().leftVisible).toBe(true)
  await act(async () => { runs[0].resolve() })
  expect([nav(), followedLeft(), body().hasAttribute('data-slide')]).toEqual(['list', null, false])
  expect(log).toEqual(['capture back detail', 'run back list', 'settle'])
})

it('返回手势取消:宿主退完,页面画回主区,再撤盖板', async () => {
  const { shots, runs, covers } = await followable()
  await act(async () => { pageSlideBack.begin(refused) })
  await act(async () => { shots[0].resolve(true) })
  await act(async () => { pageSlideBack.cancel() })
  expect(nav()).toBe('list')
  await act(async () => { runs[0].resolve() })
  expect(log.at(-1)).toBe('uncover detail')
  expect(body().hasAttribute('data-slide')).toBe(true)
  await act(async () => { covers[0].resolve() })
  expect([nav(), body().hasAttribute('data-slide'), useWorkspace.getState().leftVisible]).toEqual(['detail', false, false])
  expect(listLevelNow()).toBe(false)
})

it('还没拍完就松手:成了照样翻,取消就当没发生', async () => {
  const { shots, runs } = await followable()
  await act(async () => { pageSlideBack.begin(refused); pageSlideBack.commit() })
  expect(useWorkspace.getState().leftVisible).toBe(false)
  await act(async () => { shots[0].resolve(true) })
  expect([nav(), useWorkspace.getState().leftVisible]).toEqual(['list', true])
  await act(async () => { runs[0].resolve() })
  await flip(false)
  await act(async () => { shots[1].resolve(false) })
  await act(async () => { pageSlideBack.begin(refused); pageSlideBack.cancel() })
  await act(async () => { shots[2].resolve(true) })
  expect([nav(), useWorkspace.getState().leftVisible, body().hasAttribute('data-slide')]).toEqual(['detail', false, false])
  expect(runs).toHaveLength(1)
})

it('返回手势拍不了:交还给原来的预览;宿主不支持跟手则起手就不接', async () => {
  refused.mockClear()
  const { shots } = await followable()
  await act(async () => { pageSlideBack.begin(refused) })
  await act(async () => { shots[0].resolve(false) })
  expect(refused).toHaveBeenCalledTimes(1)
  expect([nav(), followedLeft()]).toEqual(['detail', null])
  uninstall!(); install()
  expect(pageSlideBack.begin(refused)).toBe(false)
})

it('跟着手的时候改做别的 / 别处翻了 store:立即落定,这一下返回交回调用方', async () => {
  const { shots } = await followable()
  await act(async () => { pageSlideBack.begin(refused) })
  await act(async () => { shots[0].resolve(true) })
  await act(async () => { pageSlideBack.abort() })
  expect([nav(), body().hasAttribute('data-slide'), log.at(-1)]).toEqual(['detail', false, 'settle'])
  await act(async () => { pageSlideBack.begin(refused) })
  await act(async () => { shots[1].resolve(true) })
  await flip(true)
  expect(nav()).toBe('list')
  expect(pageSlideBack.commit()).toBe(false)
})

it('松手成了之后宿主才说拍不了:页面自己滑过去,不再拍第二次', async () => {
  const { shots } = await followable()
  await act(async () => { pageSlideBack.begin(refused); pageSlideBack.commit() })
  await act(async () => { shots[0].resolve(false) })
  expect([nav(), useWorkspace.getState().leftVisible, body().hasAttribute('data-slide')]).toEqual(['list', true, false])
  expect(log).toEqual(['capture back detail', 'settle'])
})

it('连着两下返回,第一下还没拍完:第一下当场落定在列表,第二下不再归它', async () => {
  const { shots } = await followable()
  await act(async () => { pageSlideBack.begin(refused); pageSlideBack.commit() })
  await act(async () => { pageSlideBack.finish() })
  expect([nav(), useWorkspace.getState().leftVisible]).toEqual(['list', true])
  expect([pageSlideBack.begin(refused), pageSlideBack.commit()]).toEqual([false, false])
  await act(async () => { shots[0].resolve(true) })
  expect([nav(), body().hasAttribute('data-slide')]).toEqual(['list', false])
})
