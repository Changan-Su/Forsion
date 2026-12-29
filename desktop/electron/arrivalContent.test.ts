// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createArrivalContent, revealContent } from './arrivalContent'

const never = new Promise<void>(() => {})
const splash = (): Element | null => document.getElementById('tangu-splash')
const shell = (main: string): string => `<div class="dv-render-overlay" data-lcl-visible="true"><div class="dv-react-part"><main>${main}</main></div></div>`
const SHELL = shell('<p>text</p>')
const fill = (html: string): void => { document.getElementById('root')!.innerHTML = html }

describe('主进程这边', () => {
  it('有人要切过来才告诉页面;内容好了就不再等', async () => {
    const c = createArrivalContent()
    const told = vi.fn()
    void c.handedOver().then(told)
    await Promise.resolve()
    expect(told).not.toHaveBeenCalled()
    const waited = c.wait(never)
    await c.handedOver()
    c.ready()
    await waited
    expect(told).toHaveBeenCalled()
  })
  it('已经露过面:不等,也不碰开屏图', async () => {
    const c = createArrivalContent()
    const told = vi.fn()
    void c.handedOver().then(told)
    c.seen()
    await c.wait(never)
    expect(told).not.toHaveBeenCalled()
  })
  it('露过面以后重新载入:不再撤开屏图', async () => {
    const c = createArrivalContent()
    const waited = c.wait(never)
    c.ready()
    await waited
    c.seen()
    const told = vi.fn()
    void c.handedOver().then(told)
    await new Promise((r) => setTimeout(r, 0))
    expect(told).not.toHaveBeenCalled()
  })
  it('内容一直不好:到时限就放行', async () => {
    await createArrivalContent().wait(Promise.resolve())
  })
})

describe('页面这边', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div id="tangu-splash"></div><div id="root"></div>'
    Element.prototype.checkVisibility ??= function (this: Element) { return getComputedStyle(this).display !== 'none' } // happy-dom 没有,Electron 有
  })
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

  it('平常自己打开(没有人要切过来):开屏图原样', async () => {
    const ready = vi.fn()
    fill(SHELL)
    revealContent(never, ready)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(splash()).not.toBeNull()
    expect(ready).not.toHaveBeenCalled()
  })
  it('工作区画好了才撤开屏图,撤了才回报', async () => {
    const ready = vi.fn()
    revealContent(Promise.resolve(), ready)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(splash()).not.toBeNull()
    fill(SHELL)
    await vi.advanceTimersByTimeAsync(40)
    expect(splash()).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(ready).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['空的', ''], ['还透明着的骨架', '<div class="sk" style="opacity:0"></div>'], ['藏着的字', '<p style="display:none">text</p>'], ['只有样式', '<style>a{}</style>'],
  ])('主区里只有%s:等,600 毫秒到点照样露面', async (_name, main) => {
    const ready = vi.fn()
    fill(shell(main))
    revealContent(Promise.resolve(), ready)
    await vi.advanceTimersByTimeAsync(560)
    expect(splash()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(80)
    expect(splash()).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    expect(ready).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['字', '<p>text</p>'], ['显出来的骨架', '<div class="sk" style="opacity:1"></div>'], ['输入框', '<textarea></textarea>'], ['画布', '<canvas></canvas>'],
  ])('等的时候主区里有了%s:马上露面', async (_name, main) => {
    fill(shell(''))
    revealContent(Promise.resolve(), vi.fn())
    await vi.advanceTimersByTimeAsync(200)
    expect(splash()).not.toBeNull()
    fill(shell(main))
    await vi.advanceTimersByTimeAsync(40)
    expect(splash()).toBeNull()
  })
  it('只看最大的那块:旁边的栏有字、主区还空着,接着等', async () => {
    fill(SHELL + shell(''))
    const [side, main] = [...document.querySelectorAll('.dv-react-part')]
    side.getBoundingClientRect = () => ({ width: 200, height: 700 }) as DOMRect
    main.getBoundingClientRect = () => ({ width: 800, height: 700 }) as DOMRect
    revealContent(Promise.resolve(), vi.fn())
    await vi.advanceTimersByTimeAsync(300)
    expect(splash()).not.toBeNull()
  })
  it('登录页、出错页没有工作区:有内容 1.5 秒后照样露出来', async () => {
    const ready = vi.fn()
    fill('<form></form>')
    revealContent(Promise.resolve(), ready)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ready).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ready).toHaveBeenCalledTimes(1)
  })
})
