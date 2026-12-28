// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createArrivalContent, revealContent } from './arrivalContent'

const never = new Promise<void>(() => {})
const splash = (): Element | null => document.getElementById('tangu-splash')
const SHELL = '<div class="dv-render-overlay" data-lcl-visible="true"><div class="dv-react-part"><main></main></div></div>'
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
