import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('electron', () => ({
  app: { commandLine: { getSwitchValue: () => 'x11' } },
  BrowserWindow: { getAllWindows: () => [] },
  screen: { getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 2000, height: 1200 } }) },
}))
const { showAt, takeOver } = await import('./unitSwitchWindows')
const { createArrivalContent } = await import('./arrivalContent')
const bounds = { x: 10, y: 10, width: 800, height: 600 }
const realPlatform = process.platform
const onPlatform = (p: string): void => { Object.defineProperty(process, 'platform', { value: p }) }

function fakeWindow(over: Record<string, unknown> = {}) {
  const w = {
    opacity: 1, visible: false, gone: false, max: false, full: false, steps: [] as number[],
    isMinimized: () => false, isFullScreen: () => w.full, isMaximized: () => w.max, isVisible: () => w.visible, isDestroyed: () => w.gone,
    getBounds: () => bounds, setBounds: () => {}, maximize: () => { w.max = true }, unmaximize: () => { w.max = false },
    setFullScreen: (on: boolean) => { w.full = on }, once: (_: string, f: () => void) => { setTimeout(f, 0) }, removeListener: () => {},
    setOpacity: (n: number) => { if (w.gone) throw new Error('destroyed'); w.opacity = n; w.steps.push(n) },
    webContents: { executeJavaScript: async () => 1, isCrashed: () => false },
    ...over,
  }
  return w
}
const show = (w: ReturnType<typeof fakeWindow>, state = 'normal', present = () => { w.visible = true }) =>
  showAt(w as any, { bounds, state } as any, present)

/** 等 ms 还没好就算卡住。 */
const within = <T>(p: Promise<T>, ms: number): Promise<T | 'stuck'> => Promise.race([p, new Promise<'stuck'>((r) => setTimeout(() => r('stuck'), ms))])

beforeEach(() => onPlatform('darwin'))
afterEach(() => { vi.restoreAllMocks(); onPlatform(realPlatform) })

describe('淡入', () => {
  it('从完全透明升到完全不透明,中途不回落', async () => {
    const w = fakeWindow()
    let at: number | undefined
    await show(w, 'normal', () => { at = w.opacity; w.visible = true })
    expect(at).toBe(0)
    expect(w.steps).toEqual([...w.steps].sort((a, b) => a - b))
    expect(w.opacity).toBe(1)
  })
  it('减少动态效果也淡入,只变透明度:位置只摆一次,露面之前就摆好', async () => {
    const at: string[] = []
    const w = fakeWindow({ setBounds: () => { at.push(w.visible ? 'moved' : 'placed') } })
    await show(w)
    expect(readFileSync(join(__dirname, 'main.ts'), 'utf8')).not.toContain('prefersReducedMotion')
    expect(w.steps.length).toBeGreaterThan(2)
    expect(at).toEqual(['placed'])
  })
  it('页面不出帧:照样升到不透明', async () => {
    const w = fakeWindow({ webContents: { executeJavaScript: () => new Promise(() => {}), isCrashed: () => false } })
    await show(w)
    expect(w.opacity).toBe(1)
  })
  it('淡到一半系统时钟往回拨:照样按时升到不透明', async () => {
    const w = fakeWindow()
    const real = Date.now
    let back = 0
    vi.spyOn(Date, 'now').mockImplementation(() => real() - back)
    setTimeout(() => { back = 3_600_000 }, 40)
    const r = await within(show(w), 1_500)
    const { opacity } = w
    w.gone = true // 没结束的循环到此为止
    expect(r).not.toBe('stuck')
    expect(opacity).toBe(1)
    expect(Math.min(...w.steps)).toBeGreaterThanOrEqual(0)
  })
  it('计时的钟都不走:走满步数也会结束', async () => {
    const w = fakeWindow()
    vi.spyOn(Date, 'now').mockReturnValue(1)
    vi.spyOn(performance, 'now').mockReturnValue(1)
    const r = await within(show(w), 1_500)
    const { opacity } = w
    w.gone = true
    expect(r).not.toBe('stuck')
    expect(opacity).toBe(1)
  })
  it('露出来那一步抛错:报失败,窗口不留半透明', async () => {
    const w = fakeWindow()
    await expect(show(w, 'normal', () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(w.opacity).toBe(1)
  })
  it('淡到一半页面崩了:报失败,窗口不留半透明', async () => {
    const w = fakeWindow({ webContents: { executeJavaScript: async () => { throw new Error('crashed') }, isCrashed: () => true } })
    await expect(show(w)).rejects.toThrow()
    expect(w.opacity).toBe(1)
  })
  it('淡到一半窗口没了:报失败', async () => {
    const w = fakeWindow()
    const shown = show(w)
    setTimeout(() => { w.gone = true }, 40)
    await expect(shown).rejects.toThrow()
  })
})

describe('直接切,不碰透明度', () => {
  it.each(['win32', 'linux'])('%s', async (p) => {
    onPlatform(p)
    const w = fakeWindow(); await show(w)
    expect(w.steps).toEqual([]); expect(w.visible).toBe(true)
  })
  it.each(['fullscreen', 'maximized'])('%s', async (state) => {
    const w = fakeWindow(); await show(w, state)
    expect(w.steps).toEqual([]); expect(w.visible).toBe(true)
  })
  it('本来就看得见', async () => {
    const w = fakeWindow({ visible: true }); await show(w)
    expect(w.steps).toEqual([])
  })
})

describe('接手:等内容,再露面', () => {
  /** 一个主窗:closed 要等 close() 才来。 */
  const mainWindow = () => {
    const events = new EventEmitter()
    const w = fakeWindow({
      visible: false,
      once: (ev: string, f: () => void) => { if (ev === 'closed') events.once(ev, f); else setTimeout(f, 0) },
      removeListener: events.removeListener.bind(events),
    })
    return { w, events, content: createArrivalContent(), close: () => { w.gone = true; events.emit('closed') } }
  }
  const bench = (limitMs: number, over: Record<string, unknown> = {}) => {
    const b = { at: mainWindow(), asked: 0, made: 0, locked: false, shown: [] as unknown[], reveal: vi.fn() }
    const go = () => takeOver({ bounds, state: 'normal' }, {
      blocked: () => b.locked, rendererUp: Promise.resolve(), reveal: b.reveal, limitMs,
      main: () => { b.asked++; if (b.at.w.gone) { b.made++; b.at = mainWindow() } return { win: b.at.w as any, content: b.at.content } },
      present: (w: any) => { w.visible = true; b.shown.push(w) },
      ...over,
    })
    return { b, go }
  }
  const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('releases the close listener and deadline after each Windows hand-off', async () => {
    onPlatform('win32')
    vi.useFakeTimers()
    try {
      const { b, go } = bench(15_000)
      const existing = vi.fn()
      b.at.events.on('closed', existing)
      b.at.content.seen()
      for (let i = 0; i < 5; i++) await go()
      expect(b.at.events.listeners('closed')).toEqual([existing])
      expect(vi.getTimerCount()).toBe(0)
      vi.spyOn(b.at.content, 'wait').mockRejectedValueOnce(new Error('failed'))
      await expect(go()).rejects.toThrow('failed')
      expect(b.at.events.listeners('closed')).toEqual([existing])
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('内容好了才露面', async () => {
    const { b, go } = bench(5_000)
    const going = go()
    await tick(30)
    expect(b.shown).toEqual([])
    b.at.content.ready()
    await going
    expect(b.shown).toEqual([b.at.w])
  })
  it('等内容的时候被锁:不露面,报失败', async () => {
    const { b, go } = bench(5_000)
    const going = go()
    await tick(10)
    b.locked = true
    b.at.content.ready()
    await expect(going).rejects.toThrow('locked')
    expect(b.shown).toEqual([])
    expect(b.reveal).not.toHaveBeenCalled()
  })
  it('退出全屏的时候被锁:也不露面', async () => {
    const { b, go } = bench(5_000)
    b.at.w.full = true
    b.at.w.setFullScreen = (on: boolean) => { b.at.w.full = on; b.locked = true }
    b.at.content.ready()
    await expect(go()).rejects.toThrow('locked')
    expect(b.shown).toEqual([])
  })
  it('等内容的时候窗口没了:马上重建,等新窗口的内容', async () => {
    const { b, go } = bench(5_000)
    const going = go()
    await tick(10)
    b.at.close()
    await tick(30)
    expect(b.made).toBe(1)
    expect(b.shown).toEqual([])
    b.at.content.ready()
    expect(await within(going, 1_000)).not.toBe('stuck')
    expect(b.shown).toEqual([b.at.w])
  })
  it('窗口被别处重建:旧窗口的内容好了不算数', async () => {
    const { b, go } = bench(5_000)
    const old = b.at
    const going = go()
    await tick(10)
    b.at = mainWindow()
    old.content.ready()
    old.close()
    await tick(30)
    expect(b.shown).toEqual([])
    b.at.content.ready()
    await going
    expect(b.shown).toEqual([b.at.w])
  })
  it('重建的窗口一直载入不了:到原来的时限报失败,对方不收起', async () => {
    const { b, go } = bench(300)
    const start = performance.now()
    const going = go()
    await tick(200)
    b.at.close()
    await expect(within(going, 1_000)).rejects.toThrow('did not load')
    expect(b.made).toBe(1)
    expect(b.shown).toEqual([])
    expect(performance.now() - start).toBeLessThan(300 + 150)
  })
  it('没换过窗口、内容一直没好:到时限照样露面', async () => {
    const { b, go } = bench(100)
    expect(await within(go(), 1_000)).not.toBe('stuck')
    expect(b.shown).toEqual([b.at.w])
  })
  it('应用还在启动:不抢在启动流程前面建窗', async () => {
    let up = () => {}
    const { b, go } = bench(5_000, { rendererUp: new Promise<void>((r) => { up = r }) })
    const going = go()
    await tick(30)
    expect(b.asked).toBe(0)
    up()
    b.at.content.ready()
    await going
    expect(b.shown).toEqual([b.at.w])
  })
  it('没接成的兜底、接手的窗口意外没了:重建的窗口不等载入就露面', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main).toMatch(/reappear: \(\) => showMainNow\(\)/)
    expect(main).toMatch(/could not take over:', e\); showMainNow\(\)/)
    expect(main).toMatch(/unitSwitch\?\.handed\(\)\) setImmediate\(showMainNow\)/)
    expect(main).toMatch(/function showMainNow[^}]*showMainWindow\(restoreAndPresent\)/)
  })
})
