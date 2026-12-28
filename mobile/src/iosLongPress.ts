/** Press and hold on iOS, told to the page the way Android's WebView tells it.
 *
 *  Every long-press menu in the shared pages listens for `contextmenu`: that is what a held finger sends in Chromium.
 *  WebKit sends nothing and counts the hold as a tap, so holding "New session" would start one instead of offering the
 *  other kinds. Same rules as Chromium: one finger that stays put, not where the page has taken the touch over
 *  (`preventDefault`, `touch-action: none`: a canvas has its own timer), and a hold the page answers is not a click too. */
import { Capacitor } from '@capacitor/core'

/** Shorter than WebKit's own hold (500 ms, which selects text), so a menu is there before that looks for a word. */
const HOLD_MS = 450
const SLOP = 10

const takesTouch = (el: Element | null): boolean => {
  for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).touchAction === 'none') return true
  return false
}

export function installIosLongPress(): void {
  if (Capacitor.getPlatform() !== 'ios') return
  let timer = 0
  let x = 0
  let y = 0
  let answered = false
  const drop = (): void => { window.clearTimeout(timer); timer = 0 }
  window.addEventListener('touchstart', (e) => {
    drop()
    if (e.touches.length !== 1) return
    const target = e.target as Element
    const t = e.touches[0]
    x = t.clientX
    y = t.clientY
    timer = window.setTimeout(() => {
      timer = 0
      if (e.defaultPrevented || !target.isConnected || takesTouch(target)) return
      answered = !target.dispatchEvent(new PointerEvent('contextmenu', {
        bubbles: true, cancelable: true, composed: true, view: window, pointerType: 'touch', button: 2, clientX: x, clientY: y,
      }))
    }, HOLD_MS)
  }, { capture: true, passive: true })
  window.addEventListener('touchmove', (e) => {
    const t = e.touches[0]
    if (timer && Math.hypot(t.clientX - x, t.clientY - y) > SLOP) drop()
  }, { capture: true, passive: true })
  window.addEventListener('touchend', drop, true)
  window.addEventListener('touchcancel', drop, true)
  // Letting go is still a tap to WebKit, and it lands on whatever is under the finger by then: a row of the menu that has
  // just opened. preventDefault on touchend comes too late for it (seen on iOS 27.2), so the tap itself is dropped.
  window.addEventListener('pointerdown', () => { answered = false }, true)
  for (const type of ['mousedown', 'mouseup', 'click'] as const) {
    window.addEventListener(type, (e) => {
      if (!answered || !e.isTrusted) return
      e.preventDefault()
      e.stopImmediatePropagation()
    }, true)
  }
}
