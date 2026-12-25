// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { adjustedWeight, applyWindowsType, canAdjustFont, getStrength, refreshWindowsType, setStrength } from './windowsType'

describe('Windows small UI type', () => {
  it('uses the reference ramp and yields to native weight as pixels increase', () => {
    const roles = ['caption', 'meta', 'body', 'heading'] as const
    expect(roles.map((r, i) => adjustedWeight(r, 11 + i, 1, 100))).toEqual([500, 475, 450, 425])
    expect(adjustedWeight('meta', 12, 1.25, 100)).toBe(444)
    for (const [i, role] of roles.entries()) {
      let previous = 580
      for (const scale of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3]) {
        const weight = adjustedWeight(role, 11 + i, scale, 160)
        expect(weight).toBeLessThanOrEqual(previous)
        expect(weight).toBeGreaterThanOrEqual(400)
        previous = weight
      }
      expect(previous).toBe(400)
      expect(adjustedWeight(role, 11 + i, 1, 0)).toBe(400)
      expect(adjustedWeight(role, 16, 1, 160)).toBe(400)
    }
  })

  it('keeps custom theme stacks and explicit font choices', () => {
    for (const font of ['system', 'wenkai', 'plugin.custom']) expect(canAdjustFont(font, 'soft')).toBe(false)
    expect(canAdjustFont('', 'external')).toBe(false)
    expect(canAdjustFont('inter', 'external')).toBe(true)
    expect(canAdjustFont('noto-sans', 'soft')).toBe(true)
  })

  it('keeps scale local, replays strength changes and removes inactive overrides', () => {
    const root = document.documentElement
    root.dataset.theme = 'genesis-2'
    root.style.setProperty('--ui-font-meta', '12px')
    const key = 'forsion_windows_type_strength'
    localStorage.setItem(key, 'bad-value')
    try {
      vi.stubGlobal('devicePixelRatio', 1)
      vi.stubGlobal('tangu', { platform: 'linux' })
      applyWindowsType('')
      expect(root.dataset.winType).toBeUndefined()
      vi.stubGlobal('tangu', { platform: 'win32' })
      applyWindowsType('')
      expect(getStrength()).toBe(100)
      expect(root.dataset.winType).toBe('meta')
      const weight = () => root.style.getPropertyValue('--win-weight-meta')
      expect(weight()).toBe('475')
      const sheet = document.createElement('style')
      sheet.textContent = ':root { --uiz: 1.15; }'
      document.head.appendChild(sheet)
      refreshWindowsType()
      expect(weight()).toBe(adjustedWeight('meta', 12, 1.15, 100).toString())
      sheet.remove()
      root.style.setProperty('--uiz', '1.25')
      refreshWindowsType()
      expect(weight()).toBe('444')
      vi.stubGlobal('devicePixelRatio', 2)
      window.dispatchEvent(new Event('focus'))
      expect(weight()).toBe('')
      expect(root.dataset.winFace).toBeUndefined()
      vi.stubGlobal('devicePixelRatio', 1)
      setStrength(0)
      expect(localStorage.getItem(key)).toBe('0')
      expect(root.dataset.winType).toBeUndefined()
      localStorage.removeItem(key)
      window.dispatchEvent(new StorageEvent('storage', { key }))
      expect(weight()).toBe('444')
      applyWindowsType('system')
      expect(weight()).toBe('')
      expect(root.dataset.winType).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
      localStorage.removeItem(key)
      root.removeAttribute('style')
      delete root.dataset.theme
    }
  })
})
