// @vitest-environment happy-dom
/**
 * 首屏脚本(desktop / web / mobile 三份 index.html 里的 FOUC 脚本)与 registry 启动解析同口径。
 *
 * 12-12 起缺省设计语言 = Genesis 2.0(genesis-2,配色 genesis2);存着任何语言的人照旧(含 lovable)。
 * 首屏脚本是手抄的一份规则,和 registry.resolveInitialLang / Skin / Bg 一旦分叉,首帧与 React 接管后的那帧
 * 不一样 = 启动闪一下。这里把三份脚本原样跑在假 localStorage 上,逐个状态与 registry 对照。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  DEFAULT_LANG, FALLBACK_LANG, PALETTE_STASH_KEY, listLanguages, resolveInitialBg, resolveInitialLang, resolveInitialSkin, themeRegistry,
  type ThemeManifest,
} from './registry'
import { paletteForLanguageSwitch } from './languagePalette'

const HTML = {
  desktop: resolve(__dirname, '../../index.html'),
  web: resolve(__dirname, '../../../../web/index.html'),
  mobile: resolve(__dirname, '../../../../mobile/index.html'),
}

function firstFrameScript(file: string): string {
  const html = readFileSync(file, 'utf8')
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const hit = blocks.filter((b) => b.includes("localStorage.getItem('forsion_theme_lang')"))
  if (hit.length !== 1) throw new Error(`${file}: expected exactly one first-frame theme script, found ${hit.length}`)
  return hit[0]
}

/** 原样跑首屏脚本,读它落在 <html> 上的三根轴。 */
function runFirstFrame(src: string, store: Record<string, string>): { theme?: string; skin?: string; bg?: string } {
  const dataset: Record<string, string> = {}
  const root = { dataset, classList: { add() {}, remove() {} }, style: {} as Record<string, string> }
  const fakeLs = {
    getItem: (k: string) => (Object.hasOwn(store, k) ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v) },
    removeItem: (k: string) => { delete store[k] },
  }
  const fakeWindow = { matchMedia: () => ({ matches: false }) }
  new Function('localStorage', 'document', 'window', 'location', src)(fakeLs, { documentElement: root }, fakeWindow, { search: '' })
  return { theme: dataset.theme, skin: dataset.skin, bg: dataset.bg }
}

function registryAxes(store: Record<string, string>): { theme: string; skin: string; bg: string } {
  localStorage.clear()
  for (const [k, v] of Object.entries(store)) localStorage.setItem(k, v)
  return { theme: resolveInitialLang(), skin: resolveInitialSkin(), bg: resolveInitialBg() }
}

// vitest 里 bundle 语言的 theme.css?url 取不到,注册表是空的:按真实 theme.json 把内置语言放进去(带 cssUrl = bundle 项)。
const BUNDLED = ['genesis-2', 'lovable', 'soft']
const saved: Record<string, (typeof themeRegistry)[string] | undefined> = {}
beforeAll(() => {
  for (const id of BUNDLED) {
    saved[id] = themeRegistry[id]
    const manifest = JSON.parse(readFileSync(resolve(__dirname, `themes/${id}/theme.json`), 'utf8')) as ThemeManifest
    themeRegistry[id] = { manifest: { ...manifest, id }, cssUrl: `${id}.css` }
  }
})
afterAll(() => {
  for (const id of BUNDLED) {
    if (saved[id]) themeRegistry[id] = saved[id]!
    else delete themeRegistry[id]
  }
})
beforeEach(() => localStorage.clear())

const L = 'forsion_theme_lang', S = 'forsion_theme_skin', B = 'forsion_theme_bg'

/** [说明, 存储状态, 期望(theme / skin / bg)] —— 期望写死,三份脚本与 registry 都要等于它。 */
const CASES: Array<[string, Record<string, string>, { theme: string; skin: string; bg: string }]> = [
  ['old profile without theme keys retains its pre-upgrade default for rollback', { forsion_tangu_onboarding_done: '1' }, { theme: 'lovable', skin: 'cream', bg: 'cream' }],
  ['theme reset after upgrade', { forsion_tangu_onboarding_done: '1', 'forsion.onboarding.genesis2.v1': 'null' }, { theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' }],
  ['fresh profile', {}, { theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' }],
  ['fresh, only a dark mode preference', { forsion_theme_pref: 'dark' }, { theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' }],
  ['fresh, empty-string language key', { [L]: '' }, { theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' }],
  ['existing Genesis user (all keys, as applyTheme writes them)', { [L]: 'lovable', [S]: 'cream', [B]: 'cream', forsion_theme: 'dark' }, { theme: 'lovable', skin: 'cream', bg: 'cream' }],
  ['stored Genesis with no palette keys keeps the classic palette', { [L]: 'lovable' }, { theme: 'lovable', skin: 'cream', bg: 'cream' }],
  ['stored Genesis 2.0', { [L]: 'genesis-2', [S]: 'genesis2', [B]: 'genesis2' }, { theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' }],
  ['stored Soft', { [L]: 'soft', [S]: 'lavender' }, { theme: 'soft', skin: 'lavender', bg: 'lavender' }],
  ['language never chosen but own palette stored: palette kept', { [S]: 'teal' }, { theme: 'genesis-2', skin: 'teal', bg: 'teal' }],
  ['language never chosen, both palette axes stored', { [S]: 'coral', [B]: 'sage' }, { theme: 'genesis-2', skin: 'coral', bg: 'sage' }],
  ['language never chosen, only background stored', { [B]: 'teal' }, { theme: 'genesis-2', skin: 'genesis2', bg: 'teal' }],
  ['legacy preset maps to an explicit language', { forsion_theme_preset: 'echo' }, { theme: 'lovable', skin: 'coral', bg: 'coral' }],
  ['legacy preset lovable', { forsion_theme_preset: 'lovable' }, { theme: 'lovable', skin: 'cream', bg: 'cream' }],
  // 退役的 Glass:迁到 Genesis 2.0 但配色不动(retiredLanguage.ts),也不算「没选过」
  ['retired Glass with its palette keys', { [L]: 'genesis-glass', [S]: 'teal', [B]: 'teal' }, { theme: 'genesis-2', skin: 'teal', bg: 'teal' }],
  ['retired Glass without palette keys keeps the classic palette', { [L]: 'genesis-glass' }, { theme: 'genesis-2', skin: 'cream', bg: 'cream' }],
]

describe('first frame matches registry boot resolution', () => {
  for (const [name, file] of Object.entries(HTML)) {
    const src = firstFrameScript(file)
    for (const [label, store, want] of CASES) {
      it(`${name}: ${label}`, () => {
        expect(runFirstFrame(src, { ...store })).toEqual(want)
        expect(registryAxes(store)).toEqual(want)
      })
    }
    it(`${name}: a stored disk theme that is not merged yet keeps its id on the first frame and its palette`, () => {
      const store = { [L]: 'my-theme', [S]: 'sage' }
      expect(runFirstFrame(src, { ...store })).toEqual({ theme: 'my-theme', skin: 'sage', bg: 'sage' })
      // registry 首帧还没合并磁盘主题:落到基底 Genesis(initThemes 合并后接回 my-theme),不是缺省 Genesis 2.0
      expect(registryAxes(store)).toEqual({ theme: FALLBACK_LANG, skin: 'sage', bg: 'sage' })
    })
    it(`${name}: a stored disk theme without palette keys does not get the Genesis 2.0 palette`, () => {
      expect(runFirstFrame(src, { [L]: 'my-theme' })).toMatchObject({ skin: 'cream', bg: 'cream' })
      expect(registryAxes({ [L]: 'my-theme' })).toMatchObject({ skin: 'cream', bg: 'cream' })
    })
    it(`${name}: an invalid stored id falls back to Genesis, not Genesis 2.0`, () => {
      expect(runFirstFrame(src, { [L]: 'Bad Id!' }).theme).toBe('lovable')
      expect(registryAxes({ [L]: 'Bad Id!' }).theme).toBe('lovable')
    })
  }
})

describe('Genesis 2.0 as the default', () => {
  it('constants: the default moves, the unavailable-language fallback stays Genesis', () => {
    expect(DEFAULT_LANG).toBe('genesis-2')
    expect(FALLBACK_LANG).toBe('lovable')
  })

  it('language list: Genesis 2.0 first, Genesis second', () => {
    expect(listLanguages().map((e) => e.manifest.id).slice(0, 3)).toEqual(['genesis-2', 'lovable', 'soft'])
  })

  it('a fresh profile that later picks Genesis lands on the classic palette, not the Genesis 2.0 one', () => {
    const boot = registryAxes({})
    expect(boot).toEqual({ theme: 'genesis-2', skin: 'genesis2', bg: 'genesis2' })
    expect(JSON.parse(localStorage.getItem(PALETTE_STASH_KEY) || 'null')).toEqual({ skin: 'cream', bg: 'cream' })
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', boot.skin, boot.bg)).toEqual({ skin: 'cream', bg: 'cream' })
  })

  it('a fresh profile that changed the palette first keeps it when picking Genesis', () => {
    registryAxes({})
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'teal', 'teal')).toEqual({ skin: 'teal', bg: 'teal' })
  })

  it('the classic stash is seeded only for a never-chosen language, and never overwrites an existing one', () => {
    registryAxes({ [L]: 'lovable' })
    expect(localStorage.getItem(PALETTE_STASH_KEY)).toBeNull()
    registryAxes({ [S]: 'teal' })
    expect(localStorage.getItem(PALETTE_STASH_KEY)).toBeNull()
    registryAxes({ [PALETTE_STASH_KEY]: '{"skin":"coral","bg":"sage"}' })
    expect(JSON.parse(localStorage.getItem(PALETTE_STASH_KEY)!)).toEqual({ skin: 'coral', bg: 'sage' })
  })

  it('a background stored on its own survives switching to Genesis later', () => {
    const boot = registryAxes({ [B]: 'teal' })
    expect(boot).toEqual({ theme: 'genesis-2', skin: 'genesis2', bg: 'teal' })
    expect(JSON.parse(localStorage.getItem(PALETTE_STASH_KEY)!)).toEqual({ skin: 'cream', bg: 'teal' })
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'genesis2', 'teal')).toEqual({ skin: 'cream', bg: 'teal' })
    // Reset the one-shot stash before exercising a second, independent switch.
    registryAxes({ [B]: "teal" })
    expect(paletteForLanguageSwitch('genesis-2', 'lovable', 'genesis2', 'genesis2')).toEqual({ skin: 'cream', bg: 'teal' })
  })

  it('a legacy preset whose language is unavailable falls back to Genesis, not the default', () => {
    const soft = themeRegistry['soft']
    delete themeRegistry['soft']
    try {
      expect(registryAxes({ forsion_theme_preset: 'dreamer' })).toEqual({ theme: 'lovable', skin: 'lavender', bg: 'lavender' })
      expect(localStorage.getItem(PALETTE_STASH_KEY)).toBeNull()
    } finally { themeRegistry['soft'] = soft }
  })

  it('unreadable storage counts as unknown, not as never chosen', () => {
    const g = globalThis as unknown as { localStorage: Storage }
    const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied') } })
    try {
      expect(resolveInitialLang()).toBe('lovable')
      expect(resolveInitialSkin()).toBe('cream')
    } finally {
      if (orig) Object.defineProperty(globalThis, 'localStorage', orig)
      else delete (g as { localStorage?: Storage }).localStorage
    }
  })
})
