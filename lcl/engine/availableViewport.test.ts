// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { observeViewport } from './availableViewport'

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; document.body.removeAttribute('style') })

/** A window-wide layer under `body { zoom: 1.15 }`; `zoom` = what the engine answers for currentCSSZoom. */
function layerWidth(zoom?: number, outer = '') {
  vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { width: 414, height: 828, offsetTop: 0, offsetLeft: 0 }))
  document.body.style.setProperty('zoom', '1.15')
  document.body.innerHTML = '<div><div data-viewport-layer></div></div>'
  const el = document.querySelector<HTMLElement>('[data-viewport-layer]')!
  if (outer) el.parentElement!.style.setProperty('zoom', outer)
  Object.defineProperty(el, 'currentCSSZoom', { configurable: true, value: zoom })
  observeViewport(el)()
  return [parseFloat(el.style.width), parseFloat(el.style.height), parseFloat(el.style.getPropertyValue('--viewport-zoom'))]
}

it('fills the screen exactly where the engine reports its zoom', () => {
  expect(layerWidth(1.15)).toEqual([expect.closeTo(360), expect.closeTo(720), 1.15])
})
it('fills it just the same where currentCSSZoom does not exist (WebView before 128)', () => {
  expect(layerWidth()).toEqual([expect.closeTo(360), expect.closeTo(720), 1.15])
  expect(layerWidth(undefined, '2')[0]).toBeCloseTo(180) // every zoomed ancestor counts
})
