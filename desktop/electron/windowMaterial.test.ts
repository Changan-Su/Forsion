import { describe, expect, it, vi } from 'vitest'
import { applyWindowMaterial, nativeGlassSupported, parseWindowMaterialRequest, windowsSupportsBackdrop, type MaterialWindow } from './windowMaterial'

function fakeWindow(): MaterialWindow & {
  setBackgroundColor: ReturnType<typeof vi.fn>
  setVibrancy: ReturnType<typeof vi.fn>
  setBackgroundMaterial: ReturnType<typeof vi.fn>
} {
  return {
    isDestroyed: () => false,
    setBackgroundColor: vi.fn(),
    setVibrancy: vi.fn(),
    setBackgroundMaterial: vi.fn(),
  }
}

describe('window material', () => {
  it('Mini retains an alpha backing in every theme and on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      for (const material of ['opaque', 'system-glass'] as const) {
        const win = fakeWindow()
        applyWindowMaterial(win, { material, mode: 'dark', backgroundColor: '#141414' }, platform, true)
        expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
        expect(win.setVibrancy).not.toHaveBeenCalledWith('sidebar', expect.anything())
      }
    }
  })
  it('只接受白名单材质与明暗值', () => {
    expect(parseWindowMaterialRequest({ material: 'system-glass', mode: 'dark' }))
      .toEqual({ material: 'system-glass', mode: 'dark' })
    expect(parseWindowMaterialRequest({ material: 'blur(999px)', mode: 'dark' })).toBeNull()
    expect(parseWindowMaterialRequest({ material: 'opaque', mode: 'auto' })).toBeNull()
    expect(parseWindowMaterialRequest({ material: 'opaque', mode: 'light', backgroundColor: '#FBF5EF' }))
      .toEqual({ material: 'opaque', mode: 'light', backgroundColor: '#fbf5ef' })
    expect(parseWindowMaterialRequest({ material: 'opaque', mode: 'light', backgroundColor: 'red;url(x)' })).toBeNull()
    expect(parseWindowMaterialRequest(null)).toBeNull()
  })

  it('macOS 系统玻璃使用透明窗口底 + 高透 sidebar vibrancy', () => {
    const win = fakeWindow()
    applyWindowMaterial(win, { material: 'system-glass', mode: 'light' }, 'darwin')
    expect(win.setBackgroundColor).toHaveBeenCalledWith('#00000000')
    expect(win.setVibrancy).toHaveBeenCalledWith('sidebar', { animationDuration: 180 })
  })

  it('撤下玻璃与非 macOS 降级均按明暗恢复实色窗口底', () => {
    const mac = fakeWindow()
    applyWindowMaterial(mac, { material: 'opaque', mode: 'dark' }, 'darwin')
    expect(mac.setVibrancy).toHaveBeenCalledWith(null, { animationDuration: 140 })
    expect(mac.setBackgroundColor).toHaveBeenCalledWith('#252327')

    // Windows 10 / 版本号读不出:没有 DWM 背景材质,回实色,也不去调材质接口
    const win = fakeWindow()
    expect(applyWindowMaterial(win, { material: 'system-glass', mode: 'light' }, 'win32', false, '10.0.19045'))
      .toEqual({ native: false, supported: false })
    expect(win.setVibrancy).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
    expect(win.setBackgroundColor).toHaveBeenCalledWith('#fbf8f5')

    const linux = fakeWindow()
    expect(applyWindowMaterial(linux, { material: 'system-glass', mode: 'light' }, 'linux', false, '6.8.0'))
      .toEqual({ native: false, supported: false })
    expect(linux.setBackgroundColor).toHaveBeenCalledWith('#fbf8f5')
  })

  it('Windows 11 22H2+ 系统玻璃用 Acrylic + 全透窗口底;撤下时清材质并回实色', () => {
    const win = fakeWindow()
    expect(applyWindowMaterial(win, { material: 'system-glass', mode: 'dark', backgroundColor: '#141414' }, 'win32', false, '10.0.26200'))
      .toEqual({ native: true, supported: true })
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic')
    expect(win.setVibrancy).not.toHaveBeenCalled()

    expect(applyWindowMaterial(win, { material: 'opaque', mode: 'dark', backgroundColor: '#141414' }, 'win32', false, '10.0.26200'))
      .toEqual({ native: false, supported: true })
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#141414')
  })

  it('原生玻璃的平台判定:mac 都行,Windows 从 22621 起', () => {
    expect(windowsSupportsBackdrop('10.0.22621')).toBe(true)
    expect(windowsSupportsBackdrop('10.0.22000')).toBe(false)
    expect(windowsSupportsBackdrop('10.0.19045')).toBe(false)
    expect(windowsSupportsBackdrop('')).toBe(false)
    expect(nativeGlassSupported('darwin', '24.0.0')).toBe(true)
    expect(nativeGlassSupported('linux', '6.8.0')).toBe(false)
  })

  it('实色窗口底优先跟随当前 skin，而不是写死 cream', () => {
    const mac = fakeWindow()
    applyWindowMaterial(mac, { material: 'opaque', mode: 'light', backgroundColor: '#fbf5ef' }, 'darwin')
    expect(mac.setBackgroundColor).toHaveBeenCalledWith('#fbf5ef')

    const win = fakeWindow()
    applyWindowMaterial(win, { material: 'system-glass', mode: 'dark', backgroundColor: '#141414' }, 'win32', false, '10.0.19045')
    expect(win.setBackgroundColor).toHaveBeenCalledWith('#141414')
  })
})
