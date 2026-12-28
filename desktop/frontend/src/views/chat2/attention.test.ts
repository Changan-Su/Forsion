import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchForeground, watchIdle } from './attention'

type Doc = EventTarget & { hidden: boolean; focus: boolean; activeElement: { localName: string } | null; hasFocus(): boolean }
let doc: Doc
let win: EventTarget & { tangu?: unknown }
const fire = (target: EventTarget, name: string): void => { target.dispatchEvent(new Event(name)) }

beforeEach(() => {
  vi.useFakeTimers()
  doc = Object.assign(new EventTarget(), { hidden: false, focus: true, activeElement: null, hasFocus() { return this.focus } }) as Doc
  win = new EventTarget()
  vi.stubGlobal('document', doc); vi.stubGlobal('window', win)
})
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('窗口在不在前台', () => {
  it('桌面端听主进程的,不理本页的 blur;藏起来也算不在', () => {
    let push!: (on: boolean) => void
    const off = vi.fn(), change = vi.fn()
    win.tangu = { onWindowFocused: vi.fn(), onWindowActive: (cb: typeof push) => { push = cb; return off } }
    const w = watchForeground(change)
    expect(w.active()).toBe(false); push(true); expect(w.active()).toBe(true); change.mockClear() // 答复之前不算在前台
    doc.focus = false; fire(win, 'blur'); vi.runAllTimers()
    expect(w.active()).toBe(true); expect(change).not.toHaveBeenCalled()
    push(false); expect(w.active()).toBe(false); expect(change).toHaveBeenCalledTimes(1)
    push(false); expect(change).toHaveBeenCalledTimes(1)
    push(true); expect(w.active()).toBe(true)
    doc.hidden = true; fire(doc, 'visibilitychange'); expect(w.active()).toBe(false); expect(change).toHaveBeenCalledTimes(3)
    w.stop(); expect(off).toHaveBeenCalledOnce()
  })
  it.each([['手机 App', { mobile: {} }], ['没有失焦通知的旧 preload', { onWindowFocused: vi.fn() }]])('%s:只看可见', (_name, tangu) => {
    win.tangu = tangu; doc.focus = false
    const w = watchForeground(vi.fn())
    fire(win, 'blur'); expect(w.active()).toBe(true)
    doc.hidden = true; expect(w.active()).toBe(false)
    w.stop()
  })
  it('网页版:挂上时就不在前台,不在返回前回调', () => {
    doc.focus = false
    const change = vi.fn(), w = watchForeground(change)
    expect(w.active()).toBe(false); expect(change).not.toHaveBeenCalled()
    w.stop()
  })
  it('网页版:焦点进内嵌页不算离开,之后切走和切回都能发现', () => {
    const w = watchForeground(vi.fn())
    doc.focus = false; fire(win, 'blur') // 那一刻焦点还没落定
    doc.focus = true; doc.activeElement = { localName: 'iframe' }; vi.advanceTimersByTime(0)
    expect(w.active()).toBe(true)
    doc.focus = false; vi.advanceTimersByTime(2000); expect(w.active()).toBe(false)
    doc.focus = true; vi.advanceTimersByTime(2000); expect(w.active()).toBe(true)
    doc.activeElement = null; vi.advanceTimersByTime(2000); expect(vi.getTimerCount()).toBe(0)
    doc.focus = false; fire(win, 'blur'); vi.advanceTimersByTime(0); expect(w.active()).toBe(false)
    w.stop()
  })
})

describe('有没有人在操作', () => {
  it('一直有操作就不停;最后一次操作满时限才算空闲,再动一下立刻恢复', () => {
    const change = vi.fn(), w = watchIdle(60_000, change)
    for (let i = 0; i < 9; i++) { vi.advanceTimersByTime(10_000); fire(win, 'pointermove') }
    vi.advanceTimersByTime(59_999); expect(w.idle()).toBe(false); expect(change).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1); expect(w.idle()).toBe(true); expect(change).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    fire(win, 'touchstart'); expect(w.idle()).toBe(false); expect(change).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000); expect(w.idle()).toBe(true)
    w.stop(); fire(win, 'keydown'); expect(change).toHaveBeenCalledTimes(3)
  })
  it('连续操作不重设计时器', () => {
    const w = watchIdle(60_000, vi.fn()), set = vi.spyOn(globalThis, 'setTimeout')
    for (let i = 0; i < 200; i++) fire(win, 'pointermove')
    expect(set).not.toHaveBeenCalled(); set.mockRestore()
    w.stop()
  })
})
