// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { languagePalette, paletteForLanguageSwitch, spacePaletteForLanguageSwitch } from './languagePalette'
import { mergeDiskThemes, clearDiskThemes } from './registry'
import { readFileSync } from 'fs'
import { resolve } from 'path'

// vitest 里 bundle 语言的 theme.css?url 取不到,注册表是空的:把真实的 genesis-2/theme.json 当磁盘主题合进来测它的 manifest。
const bundled = JSON.parse(readFileSync(resolve(__dirname, 'themes/genesis-2/theme.json'), 'utf8')) as Record<string, unknown>

describe('design language palette (Genesis 2.0)', () => {
  beforeEach(() => { localStorage.clear(); clearDiskThemes(); mergeDiskThemes([{ id: 'genesis-2', manifest: bundled, css: '' }]) })

  it('only the bundled genesis-2 carries a palette; unknown / custom palettes from disk manifests are ignored', () => {
    expect(languagePalette('genesis-2')).toBe('genesis2')
    expect(languagePalette('lovable')).toBeUndefined()
    expect(languagePalette('missing')).toBeUndefined()
    mergeDiskThemes([
      { id: 'evil', manifest: { id: 'evil', palette: 'nope;color:red' }, css: '' },
      { id: 'cust', manifest: { id: 'cust', palette: 'custom' }, css: '' },
      { id: 'inky', manifest: { id: 'inky', palette: 'ink' }, css: '' },
    ])
    expect(languagePalette('evil')).toBeUndefined()
    expect(languagePalette('cust')).toBeUndefined()
    expect(languagePalette('inky')).toBe('ink')
  })

  it('switching in applies the palette; switching back restores what the user had', () => {
    const into = paletteForLanguageSwitch('lovable', 'genesis-2', 'coral', 'sage')
    expect(into).toEqual({ skin: 'genesis2', bg: 'genesis2' })
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', into.skin, into.bg)).toEqual({ skin: 'coral', bg: 'sage' })
    // 用过一次就清掉:再换一次不会拿旧值
    expect(paletteForLanguageSwitch('genesis-2', 'soft', 'genesis2', 'genesis2')).toEqual({ skin: 'genesis2', bg: 'genesis2' })
  })

  it('a palette the user changed while on the language is kept, and the stale stash is dropped', () => {
    paletteForLanguageSwitch('lovable', 'genesis-2', 'cream', 'cream')
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'teal', 'genesis2')).toEqual({ skin: 'teal', bg: 'genesis2' })
    expect(localStorage.getItem('forsion_theme_palette_before_lang')).toBeNull()
  })

  it('same language, or no stash (user already sat on the palette), changes nothing', () => {
    expect(paletteForLanguageSwitch('genesis-2', 'genesis-2', 'teal', 'teal')).toEqual({ skin: 'teal', bg: 'teal' })
    paletteForLanguageSwitch('lovable', 'genesis-2', 'genesis2', 'genesis2')
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'genesis2', 'genesis2')).toEqual({ skin: 'genesis2', bg: 'genesis2' })
  })

  it('an unreadable stash is treated as unknown, not as a palette', () => {
    paletteForLanguageSwitch('lovable', 'genesis-2', 'cream', 'cream')
    localStorage.setItem('forsion_theme_palette_before_lang', '{"skin":"bogus","bg":"cream"}')
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'genesis2', 'genesis2')).toEqual({ skin: 'genesis2', bg: 'genesis2' })
  })

  it('Space overrides: the palette is set together with the language and cleared when leaving it', () => {
    expect(spacePaletteForLanguageSwitch(undefined, 'genesis-2', undefined, undefined)).toEqual({ skin: 'genesis2', bg: 'genesis2' })
    expect(spacePaletteForLanguageSwitch('genesis-2', undefined, 'genesis2', 'genesis2')).toEqual({ skin: undefined, bg: undefined })
    expect(spacePaletteForLanguageSwitch('genesis-2', 'soft', 'coral', 'genesis2')).toEqual({ skin: 'coral', bg: 'genesis2' })
  })
})
