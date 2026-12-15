import { describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE, patchAppearance, readAppearance, MAX_IMAGE_LENGTH } from './startupAppearance'
const image = 'data:image/png;base64,aGVsbG8='
describe('startup appearance storage boundary', () => {
  it('rejects executable/remote assets, excessive payloads and invalid switches', () => {
    for (const bad of ['https://example.com/logo.png', 'javascript:alert(1)', 'data:text/html;base64,aA==', image + 'a'.repeat(MAX_IMAGE_LENGTH)]) {
      expect(() => patchAppearance(DEFAULT_APPEARANCE, { splash: { id: 'x', label: 'x', image: bad } })).toThrow()
    }
    expect(() => patchAppearance(DEFAULT_APPEARANCE, { animation: 'url(evil)' })).toThrow()
    expect(() => patchAppearance(DEFAULT_APPEARANCE, { nativeIcon: 'true' })).toThrow()
    expect(() => patchAppearance(DEFAULT_APPEARANCE, { scene: 'url(evil)' })).toThrow()
  })
  it('retains unrelated fields and strips unexpected asset fields', () => {
    const changed = patchAppearance(DEFAULT_APPEARANCE, { icon: { id: 'upload', label: 'Mine', image, code: '<script>' } })
    expect(changed.icon).toEqual({ id: 'upload', label: 'Mine', image })
    expect(patchAppearance(changed, { showSplash: false }).icon).toEqual(changed.icon)
    expect(patchAppearance(changed, { icon: null }).icon).toBeNull()
  })
  it('files saved before the scene existed boot with the crane and keep their other choices', () => {
    expect(DEFAULT_APPEARANCE.scene).toBeUndefined()
    const oldChoice = patchAppearance(DEFAULT_APPEARANCE, { scene: 'treeShadow', icon: { id: 'upload', label: 'Mine', image } })
    expect(patchAppearance(oldChoice, { animation: 'none' }).scene).toBe('treeShadow')
    const reset = patchAppearance(oldChoice, { scene: DEFAULT_APPEARANCE.scene })
    const stored = JSON.parse(JSON.stringify(reset))
    expect(stored).not.toHaveProperty('scene')
    expect(readAppearance(stored).icon).toEqual(oldChoice.icon)
    expect(readAppearance({ version: 1, scene: 'treeShadow' }).scene).toBeUndefined()
    expect(patchAppearance(DEFAULT_APPEARANCE, { scene: 'treeShadow' }).scene).toBe('treeShadow')
    expect(readAppearance({ version: 1, showSplash: true, animation: 'spin', icon: null, splash: null, nativeIcon: false }))
      .toEqual({ ...DEFAULT_APPEARANCE, animation: 'spin', nativeIcon: false })
    expect(readAppearance({ version: 1, scene: 'classic' }).scene).toBeUndefined()
    expect(patchAppearance({ ...DEFAULT_APPEARANCE, scene: 'classic' }, { showSplash: false }).scene).toBe('classic')
  })
  it('replaces old artwork but keeps new choices across restarts', () => {
    const asset = { id: 'upload', label: 'Mine', image }
    const old = { version: 1, scene: 'classic', splash: asset, icon: asset, nativeIcon: false, animation: 'none', showSplash: false }
    const upgraded = readAppearance(old)
    expect(upgraded).toEqual({ ...DEFAULT_APPEARANCE, icon: asset, nativeIcon: false, animation: 'none', showSplash: false })
    expect(old.splash).toBe(asset)
    for (const choice of [{ scene: 'treeShadow' }, { scene: 'classic' }, { splash: asset }]) {
      const next = patchAppearance(upgraded, choice)
      expect(readAppearance(JSON.parse(JSON.stringify(next)))).toEqual(next)
    }
  })
  it('invalid or unknown persisted versions boot with defaults', () => {
    expect(readAppearance({ version: 2, showSplash: false })).toEqual(DEFAULT_APPEARANCE)
    expect(readAppearance({ version: 1, icon: { image: 'bad' } })).toEqual(DEFAULT_APPEARANCE)
  })
})
