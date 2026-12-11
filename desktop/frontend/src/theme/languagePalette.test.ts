// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { languagePalette, paletteForLanguageSwitch, spacePaletteForLanguageSwitch } from './languagePalette'
import { mergeDiskThemes, clearDiskThemes, themeRegistry, type ThemeManifest } from './registry'
import { readFileSync } from 'fs'
import { resolve } from 'path'

// vitest 里 bundle 语言的 theme.css?url 取不到,注册表是空的:把真实的 genesis-2/theme.json 按 bundle 项(带 cssUrl)放进去。
const bundled = JSON.parse(readFileSync(resolve(__dirname, 'themes/genesis-2/theme.json'), 'utf8')) as ThemeManifest

describe('design language palette (Genesis 2.0)', () => {
  beforeEach(() => { localStorage.clear(); clearDiskThemes(); themeRegistry['genesis-2'] = { manifest: bundled, cssUrl: 'bundled.css' } })

  it('only bundled languages carry a palette; disk / store manifests are ignored even with a valid id', () => {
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
    expect(languagePalette('inky')).toBeUndefined()
    themeRegistry['bundled-custom'] = { manifest: { ...bundled, palette: 'custom' }, cssUrl: 'x.css' }
    expect(languagePalette('bundled-custom')).toBeUndefined()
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

  it('Space overrides: the palette is set together with the language, and the Space\'s own overrides come back when leaving', () => {
    // 原先跟随全局 → 换走后照旧跟随全局
    expect(spacePaletteForLanguageSwitch('s1', undefined, 'genesis-2', undefined, undefined)).toEqual({ skin: 'genesis2', bg: 'genesis2' })
    expect(spacePaletteForLanguageSwitch('s1', 'genesis-2', undefined, 'genesis2', 'genesis2')).toEqual({ skin: undefined, bg: undefined })
    // 原先有自己的覆盖(陶土 × 苔绿)→ 换走后还原,不丢
    spacePaletteForLanguageSwitch('s2', 'soft', 'genesis-2', 'coral', 'sage')
    expect(spacePaletteForLanguageSwitch('s2', 'genesis-2', 'soft', 'genesis2', 'genesis2')).toEqual({ skin: 'coral', bg: 'sage' })
    // 期间自己换过配色:按用户的来
    spacePaletteForLanguageSwitch('s3', undefined, 'genesis-2', 'teal', 'teal')
    expect(spacePaletteForLanguageSwitch('s3', 'genesis-2', 'soft', 'coral', 'genesis2')).toEqual({ skin: 'coral', bg: 'genesis2' })
    expect(localStorage.getItem('forsion_theme_palette_before_lang.s3')).toBeNull()
  })
})
