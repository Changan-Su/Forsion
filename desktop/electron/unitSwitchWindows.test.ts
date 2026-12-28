import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  screen: { getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 2000, height: 1200 } }) },
}))
const { showAt } = await import('./unitSwitchWindows')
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
const show = (w: ReturnType<typeof fakeWindow>, state = 'normal', present = () => { w.visible = true }, claim = () => true) =>
  showAt(w as any, { bounds, state } as any, claim, present)

beforeEach(() => onPlatform('darwin'))
afterEach(() => onPlatform(realPlatform))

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
    await expect(shown).rejects.toThrow('gone')
  })
})

describe('接手', () => {
  /** 最大化、还原、摆位置、露面都记下来;Electron 在 macOS 上最大化会把收着的窗口带出来。 */
  const traced = (over: Record<string, unknown> = {}) => {
    const did: string[] = []
    const w = fakeWindow({
      isMinimized: () => true, restore: () => { did.push('restore') }, setBounds: () => { did.push('bounds') },
      maximize: () => { did.push('maximize'); w.max = true; w.visible = true }, unmaximize: () => { did.push('unmaximize'); w.max = false }, ...over,
    })
    return { w, did }
  }
  it.each(['normal', 'maximized', 'fullscreen'])('对方不等了(%s):窗口一下都不动', async (state) => {
    const { w, did } = traced()
    expect(await show(w, state, () => { did.push('present') }, () => false)).toBe(false)
    expect([did, w.steps, w.visible, w.full]).toEqual([[], [], false, false])
  })
  it.each(['normal', 'maximized'])('接手以后当场露面,中间没有等待(%s)', async (state) => {
    const { w, did } = traced()
    let later = false
    let gap: boolean | null = null
    const shown = show(w, state, () => { did.push('present'); gap = later; w.visible = true }, () => { did.push('claim'); void Promise.resolve().then(() => { later = true }); return true })
    expect(await shown).toBe(true)
    expect(did[0]).toBe('claim')
    expect(did.at(-1)).toBe('present')
    expect(gap).toBe(false)
  })
  it('要先退全屏的:退完才接手', async () => {
    const { w, did } = traced({ isMinimized: () => false })
    w.full = true
    let full: boolean | null = null
    await show(w, 'normal', undefined, () => { full = w.full; did.push('claim'); return true })
    expect(full).toBe(false)
    expect(did[0]).toBe('claim')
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
