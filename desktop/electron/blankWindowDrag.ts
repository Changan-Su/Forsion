// Electron drag rectangles consume clicks, wheel and file drops. Only start a
// manual move on the background itself, never by climbing from its contents.
const surfaces = [
  '.t2s-side .t2s-scroll', '.amx-welcome', '.amx-editor:has(> .amx-welcome)',
  '.hp-root', '.hp-root > .hp-stack', '.hp-root > .hp-rail',
  '.t2-chat-body > .t2-stream', '.t2-chat-body > .t2-stream > .t2-stream-inner'
].join(',')

function busy(): boolean {
  return document.documentElement.matches('[data-dv-dragging], [data-lcl-sash-drag]') || !!document.querySelector('.rb-dragging')
}

function background(e: PointerEvent): HTMLElement | null {
  const t = e.target
  if (!(t instanceof HTMLElement) || !t.matches(surfaces) || t.isContentEditable ||
      t.closest('[draggable=true], [role=button], .hp-editing, .hp-secondary-open, .hp-layer-focused, .hp-organizer-host') || busy()) return null
  // Overlay scrollbars do not reserve clientWidth.
  const scroller = t.closest('.t2-stream') ?? t
  const r = scroller.getBoundingClientRect()
  if (scroller.scrollHeight > scroller.clientHeight && Math.min(r.right - e.clientX, e.clientX - r.left) < 16) return null
  if (scroller.scrollWidth > scroller.clientWidth && r.bottom - e.clientY < 16) return null
  return t
}

export function installBlankWindowDrag(send: (phase: 'start' | 'move' | 'end', x?: number, y?: number) => boolean): void {
  let pending: { down: PointerEvent; target: HTMLElement; moving: boolean } | undefined
  let swallowClick = false
  function cancel(): void {
    const p = pending
    pending = undefined
    if (!p?.moving) return
    send('end')
    if (p.target.hasPointerCapture(p.down.pointerId)) p.target.releasePointerCapture(p.down.pointerId)
  }
  window.addEventListener('pointerdown', e => {
    if (!e.isTrusted) return
    cancel()
    swallowClick = false
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.buttons !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const target = background(e)
    if (target) pending = { down: e, target, moving: false }
  }, true)
  // A fast drag can reach mouse-up before Chromium delivers a pressed move.
  // Also apply the last few pixels coalesced into the release event.
  function update(e: PointerEvent, releasing: boolean): void {
    const p = pending
    if (!p || !e.isTrusted || p.down.pointerId !== e.pointerId) return
    if (!p.target.isConnected || (e.buttons & ~1)) return cancel()
    if (!releasing && !e.buttons) return
    const dx = e.screenX - p.down.screenX
    const dy = e.screenY - p.down.screenY
    if (!p.moving) {
      if (Math.hypot(dx, dy) < 5) return
      if (busy() || window.getSelection()?.isCollapsed === false) return cancel()
      if (!send('start')) return cancel()
      p.moving = swallowClick = true
      if (!releasing) p.target.setPointerCapture(e.pointerId)
    }
    send('move', dx, dy)
  }
  window.addEventListener('pointermove', e => update(e, false), true)
  window.addEventListener('pointerup', e => {
    if (!e.isTrusted || pending?.down.pointerId !== e.pointerId) return
    if (e.button === 0) update(e, true)
    cancel()
  }, true)
  window.addEventListener('click', e => {
    if (swallowClick && e.isTrusted && e.detail && e.button === 0) {
      swallowClick = false
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }, true)
  for (const name of ['pointercancel', 'lostpointercapture', 'dragstart', 'wheel', 'pagehide']) {
    window.addEventListener(name, cancel, { capture: true, passive: true })
  }
  window.addEventListener('blur', cancel)
}
