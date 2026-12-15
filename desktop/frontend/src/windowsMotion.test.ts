// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startupAppearanceHtml } from '../startupAppearancePlugin'
import { FILTER_ID } from '../../../lcl/engine/dropletFilter'

// Exercise the actual script emitted into the first HTML response, with no app JS loaded.
const html = startupAppearanceHtml().transformIndexHtml('<!-- forsion-windows-motion -->')
const run = new Function('window', 'document', 'location', 'matchMedia', 'requestAnimationFrame',
  html.slice('<script>'.length, -'</script>'.length))

function start(platform = 'win32', search = '', startupAppearance = {}, reduced = false, prefs: Record<string, string> = {}) {
  const frames: Array<() => void> = []
  run({ tangu: { platform, startupAppearance }, localStorage: { getItem: (key: string) => prefs[key] } }, document, { search }, () => ({ matches: reduced }),
    (callback: () => void) => frames.push(callback))
  return () => frames.shift()?.()
}

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers() })

describe('Windows first paint', () => {
  it('reuses the same liquid filter and drops the clipped surface after painting once', () => {
    const advance = start()
    start()
    expect(document.querySelectorAll('#' + FILTER_ID)).toHaveLength(1)
    const filter = document.getElementById(FILTER_ID)!
    expect(filter.getAttribute('color-interpolation-filters')).toBe('sRGB')
    expect(filter.children).toHaveLength(2)
    expect(document.querySelectorAll('.lcl-droplet')).toHaveLength(1)
    const parent = document.querySelector<HTMLElement>('.lcl-droplet')!.parentElement!
    expect(parent.style.pointerEvents).toBe('none')
    expect(parent.getAttribute('aria-hidden')).toBe('true')
    advance()
    expect(parent.isConnected).toBe(true)
    advance()
    expect(parent.isConnected).toBe(false)
    expect(filter.isConnected).toBe(true)
  })

  it('clears temporary surfaces even if frame callbacks are suspended', () => {
    vi.useFakeTimers()
    start()
    vi.advanceTimersByTime(1000)
    expect(document.querySelector('.lcl-droplet')).toBeNull()
  })

  it('skips other platforms, satellite windows, software rendering and reduced motion', () => {
    start('darwin')
    start('linux')
    start('win32', '?window=mini')
    start('win32', '', { softwareRendering: true })
    start('win32', '', { prefersReducedMotion: true })
    start('win32', '', {}, true)
    start('win32', '', {}, false, { forsion_motion_fade: '1' })
    start('win32', '', {}, false, { forsion_motion_theme: 'glide' })
    start('win32', '', {}, false, { forsion_motion_theme: 'stretch' })
    expect(document.body.children).toHaveLength(0)
  })
})
