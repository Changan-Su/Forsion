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
  it('reuses the liquid filter and drops the non-interactive surface after painting once', () => {
    const advance = start()
    start()
    expect(document.querySelectorAll('#' + FILTER_ID)).toHaveLength(1)
    const filter = document.getElementById(FILTER_ID)!
    expect(filter.getAttribute('color-interpolation-filters')).toBe('sRGB')
    expect(filter.children).toHaveLength(2)
    expect(document.querySelectorAll('[data-motion-primer]')).toHaveLength(1)
    const parent = document.querySelector<HTMLElement>('[data-motion-primer]')!
    expect(parent.style.pointerEvents).toBe('none')
    expect(parent.inert).toBe(true)
    expect(parent.style.width).toBe('272px')
    expect(parent.style.height).toBe('448px')
    expect(Number(parent.style.opacity)).toBeLessThanOrEqual(0.004)
    expect(parent.getAttribute('aria-hidden')).toBe('true')
    advance()
    expect(parent.isConnected).toBe(true)
    advance()
    expect(parent.isConnected).toBe(false)
    expect(filter.isConnected).toBe(true)
  })

  it('ignores callbacks from the hidden window and releases after a visible paint', async () => {
    let show!: () => void
    const shown = new Promise<void>(resolve => { show = resolve })
    const advance = start('win32', '', { whenShown: () => shown })
    const host = document.querySelector('[data-motion-primer]')!
    advance()
    advance()
    expect(host.isConnected).toBe(true)
    show()
    await shown
    advance()
    expect(host.isConnected).toBe(true)
    advance()
    expect(host.isConnected).toBe(false)
  })

  it('clears temporary surfaces even if frame callbacks are suspended', () => {
    vi.useFakeTimers()
    start()
    vi.advanceTimersByTime(10000)
    expect(document.querySelector('[data-motion-primer]')).toBeNull()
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
