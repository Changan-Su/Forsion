import { useLayoutEffect, type RefObject } from 'react'

/** The browser dock has the same release-to-pick contract as NativeChromeBar.
 * Measure the actual hit boxes once (they include body zoom and the gap). A
 * stationary finger costs no frames once the 52 ms trail has caught up. */
export function useBrowserDock(ref: RefObject<HTMLElement | null>, cells: string, selected: number) {
  useLayoutEffect(() => {
    const dock = ref.current
    if (!dock || selected < 0) return
    const buttons = [...dock.querySelectorAll<HTMLButtonElement>('button.bmc-destination')]
    if (buttons.length < 2) return
    let pointer: number | null = null
    let x = 0, y = 0, first = 0, step = 0, frame = 0, last = 0
    let head = selected, tail = selected
    let dragging = false, suppress = false, trail = false
    const tick = (now: number) => {
      frame = 0
      tail += (head - tail) * (1 - Math.exp(-Math.max(0, now - last) / 52))
      last = now
      if (Math.abs(head - tail) > .002) frame = requestAnimationFrame(tick)
      else tail = head
      dock.style.setProperty('--bmc-tail', String(tail))
    }
    const down = (e: PointerEvent) => {
      if (pointer !== null || !e.isPrimary || e.button !== 0) return
      const a = buttons[0].getBoundingClientRect(), b = buttons[1].getBoundingClientRect()
      if (!a.width || b.left === a.left) return
      first = a.left + a.width / 2
      step = b.left - a.left
      // Keep taps on their own button, even if the mouse leaves the dock before slop.
      if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId)
      pointer = e.pointerId
      x = e.clientX; y = e.clientY
      suppress = false
    }
    const at = (clientX: number) => Math.min(buttons.length - 1, Math.max(0, (clientX - first) / step))
    const move = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return
      if (e.pointerType === 'mouse' && !e.buttons) { reset(); return }
      if (!dragging) {
        const dx = Math.abs(e.clientX - x), dy = Math.abs(e.clientY - y)
        if (dy > 7 && dy >= dx) { pointer = null; suppress = true; return }
        if (dx < 7) return
        dragging = true
        dock.setPointerCapture(e.pointerId)
        dock.dataset.tracking = ''
        trail = matchMedia('(prefers-reduced-motion: no-preference)').matches &&
          !document.documentElement.matches('[data-motion-fade="on"], [data-motion-theme="glide"]')
        tail = selected
        last = performance.now()
      }
      head = at(e.clientX)
      dock.style.setProperty('--bmc-head', String(head))
      if (trail && !frame) frame = requestAnimationFrame(tick)
    }
    const reset = () => {
      pointer = null
      dragging = false
      cancelAnimationFrame(frame); frame = 0
      delete dock.dataset.tracking
      dock.style.removeProperty('--bmc-head')
      dock.style.removeProperty('--bmc-tail')
    }
    const up = (e: PointerEvent) => {
      if (dragging && e.type === 'lostpointercapture' && e.target !== dock) return
      if (pointer !== e.pointerId) return
      const pick = dragging && e.type === 'pointerup' ? buttons[Math.round(at(e.clientX))] : null
      suppress = dragging
      reset()
      if (pick) pick.click()
    }
    const click = (e: MouseEvent) => {
      if (!suppress || !e.detail) return
      suppress = false
      e.preventDefault(); e.stopPropagation()
    }
    dock.addEventListener('pointerdown', down)
    dock.addEventListener('pointermove', move)
    dock.addEventListener('pointerup', up)
    dock.addEventListener('pointercancel', up)
    dock.addEventListener('lostpointercapture', up)
    dock.addEventListener('click', click, true)
    window.addEventListener('resize', reset)
    window.addEventListener('blur', reset)
    return () => {
      reset()
      dock.removeEventListener('pointerdown', down)
      dock.removeEventListener('pointermove', move)
      dock.removeEventListener('pointerup', up)
      dock.removeEventListener('pointercancel', up)
      dock.removeEventListener('lostpointercapture', up)
      dock.removeEventListener('click', click, true)
      window.removeEventListener('resize', reset)
      window.removeEventListener('blur', reset)
    }
  }, [ref, cells, selected])
}
