// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { productHtml } from '../productHtml'
import type { ProductProfile } from '../../shared/product'
import { FONT_UI_KEY, LOCALE_KEY } from './types'
import { getFont } from './fontPresets'

const copy = { zh: '使用说明', en: 'Instructions' }
const build: ProductProfile = {
  id: 'test', isolated: true, displayName: 'Sample', defaultSpace: 'sample', spaces: [], agentBackend: true, market: false,
  branding: {
    version: 1, skin: 'zhi', background: 'sage', font: 'inter', material: 'flat',
    navigation: 'top', appearance: true, motion: 'pulse', attribution: 'about',
    logo: 'data:image/png;base64,AA==', view: 'plugin:example:main', guide: [copy], about: copy, support: copy,
  },
}

const html = productHtml(readFileSync(join(__dirname, '../index.html'), 'utf8'), build)
const early = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes('forsion_theme_lang'))![1]
const startup = readFileSync(join(__dirname, '../startupAppearance.js'), 'utf8')
function firstFrame(languages: string[] = []) {
  const root = document.createElement('html')
  new Function('localStorage', 'document', 'window', 'location', early)(localStorage, { documentElement: root }, {
    matchMedia: () => ({ matches: false }), tangu: { platform: 'win32' }, navigator: { languages },
  }, { search: '' })
  return root
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  vi.stubGlobal('__FORSION_PRODUCT__', build)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  localStorage.clear()
})

describe('Desktop branding', () => {
  it('keeps help available when a registered factory throws, then retries in place', async () => {
    const { createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { flushSync } = await import('react-dom')
    const { registerView, unregisterView } = await import('@lcl/engine')
    const { FloatingViewSurface } = await import('./components/FloatingViewSurface')
    const host = document.createElement('div')
    document.body.append(host)
    const caught = vi.fn()
    const root = createRoot(host, { onCaughtError: caught })
    const type = 'plugin:example:broken'
    let broken = true
    registerView({ type, displayName: 'Example', factory: () => {
      if (broken) throw new Error('failed to open the test view')
      return 'Ready'
    } })
    try {
      flushSync(() => root.render(createElement('main', null,
        createElement('button', { id: 'guide' }, 'Help'),
        createElement(FloatingViewSurface, { target: { type }, keepTitle: true }))))
      expect(caught).toHaveBeenCalled()
      const help = host.querySelector('#guide')
      expect(help?.textContent).toBe('Help')
      const retry = host.querySelector<HTMLButtonElement>('[data-action="retry"]')
      expect(retry).not.toBeNull()
      broken = false
      flushSync(() => retry!.click())
      expect(host.querySelector('[data-view]')?.textContent).toBe('Ready')
      expect(host.querySelector('#guide')).toBe(help)
    } finally {
      root.unmount()
      unregisterView(type)
    }
  })

  it('never activates from a runtime profile', async () => {
    vi.stubGlobal('__FORSION_PRODUCT__', undefined)
    vi.stubGlobal('__FORSION_PRODUCT_RUNTIME__', build)
    const { isolatedDesktop, productBrand } = await import('./buildProduct')
    expect(isolatedDesktop).toBe(false)
    expect(productBrand).toBeUndefined()
  })

  it.each([
    { saved: {}, skin: 'zhi', bg: 'sage', flat: '1', font: 'inter' },
    { saved: { forsion_theme_skin: 'cream' }, skin: 'cream', bg: 'sage', flat: '1', font: 'inter' },
    { saved: { forsion_theme_bg: 'lavender' }, skin: 'zhi', bg: 'lavender', flat: '1', font: 'inter' },
    { saved: { forsion_theme_skin: 'genesis2', forsion_theme_bg: 'cream', forsion_theme_flat: '0', [FONT_UI_KEY]: 'system' },
      skin: 'genesis2', bg: 'cream', flat: '0', font: 'system' },
    { saved: { forsion_theme_preset: 'lovable' }, skin: 'cream', bg: 'cream', flat: '1', font: 'inter' },
  ])('resolves missing axes independently without seeding preferences ($saved)', async ({ saved, skin, bg, flat, font }) => {
    for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v)
    const root = firstFrame()
    const frame = root.dataset
    expect([frame.skin, frame.bg, frame.flat]).toEqual([skin, bg, flat])
    expect(root.style.getPropertyValue('--product-splash-font')).toBe(getFont(font)?.stack)
    const { resolveInitialSkin, resolveInitialBg } = await import('./theme/registry')
    const { readFont } = await import('./uiFont')
    expect([resolveInitialSkin(), resolveInitialBg(), readFont('ui')]).toEqual([skin, bg, font])
    for (const k of ['forsion_theme_skin', 'forsion_theme_bg', 'forsion_theme_flat', FONT_UI_KEY]) {
      expect(localStorage.getItem(k)).toBe((saved as Record<string, string>)[k] ?? null)
    }
  })

  it('uses the saved language and font for the first paint without changing settings', () => {
    expect(firstFrame(['en-US']).lang).toBe('en')
    localStorage.setItem('forsion_region', 'CN')
    expect(firstFrame(['en-US']).lang).toBe('zh')
    localStorage.setItem(LOCALE_KEY, 'en')
    localStorage.setItem(FONT_UI_KEY, 'noto-sans')
    const root = firstFrame(['zh-CN'])
    expect(root.lang).toBe('en')
    expect(root.style.getPropertyValue('--product-splash-font')).toBe(getFont('noto-sans')?.stack)
    expect(localStorage.length).toBe(3)
  })

  it('does not replace unreadable font preferences', async () => {
    const { readFont } = await import('./uiFont')
    const setItem = vi.fn()
    const getItem = vi.fn(() => { throw new Error('unavailable') })
    vi.stubGlobal('localStorage', { setItem, getItem })
    expect(readFont('ui')).toBe('')
    expect(getItem).toHaveBeenCalledWith(FONT_UI_KEY)
    expect(setItem).not.toHaveBeenCalled()
  })

  it.each([
    [{}, false, 'pulse'],
    [{}, true, 'none'],
    [{ animation: 'none' }, false, 'none'],
    [{ showSplash: false }, false, null],
  ] as const)('applies startup preferences %j with reduced motion %s', (prefs, reduced, expected) => {
    const root = document.createElement('div')
    root.id = 'tangu-splash'
    root.innerHTML = '<div class="product-start" data-product-motion="pulse"></div>'
    document.body.append(root)
    const head = document.createElement('head')
    const doc = { head, documentElement: document.documentElement, createElement: (tag: string) => document.createElement(tag),
      getElementById: (id: string) => document.getElementById(id) }
    const host = { tangu: { startupAppearance: { initial: { version: 1, ...prefs } } } }
    new Function('window', 'document', 'location', 'matchMedia', 'requestAnimationFrame', 'setTimeout', startup)(
      host, doc, { search: '' }, () => ({ matches: reduced }), () => 1, () => 1)
    expect(root.isConnected ? root.dataset.customMotion : null).toBe(expected)
    if (expected) expect(root.dataset.scene).toBe('product')
  })
})
