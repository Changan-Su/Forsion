import { useLayoutEffect, type RefObject } from 'react'
import { dockIsHidden, UI_ZOOM_EVENT } from './menuAnchor'
import './availableViewport.css'

// Visual viewport sizes are screen px on every engine, so the divisor must be the
// real zoom. menuAnchor's zoomOf reads 1 where currentCSSZoom is missing (Chrome
// before 128, still the system WebView on many phones). That is right for its rects,
// which those engines report unzoomed, but here it made the layer 1.15x the screen.
function layerZoom(el: HTMLElement) {
  if (el.currentCSSZoom) return el.currentCSSZoom
  let zoom = 1
  for (let n: Element | null = el; n; n = n.parentElement) zoom *= parseFloat(getComputedStyle(n).zoom) || 1
  return zoom
}

// For a fixed, window-wide surface. The visual viewport already excludes the
// keyboard, including hosts which also resize their layout viewport.
export function useAvailableViewport(ref: RefObject<HTMLElement | null>, active = true) {
  useLayoutEffect(() => {
    if (!active) return
    const el = ref.current
    if (!el) return
    return observeViewport(el)
  }, [ref, active])
}

// Native panels keep their intrinsic size and auto margins. Backdrops fill
// the visible viewport. Both consume the same edge measurements.
export function observeViewport(el: HTMLElement) {
  const viewport = window.visualViewport
  const panel = el.tagName === 'DIALOG' && !el.classList.contains('dialog-frame')
  if (panel) el.setAttribute('data-viewport-panel', '')
  let frame = 0
  const reveal = () => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== el && el.contains(active))
      active.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  const measure = () => {
    const zoom = layerZoom(el)
    const style = el.style
    style.setProperty('--viewport-zoom', String(zoom))
    if (dockIsHidden(el.ownerDocument)) style.setProperty('--viewport-dock', '0')
    else style.removeProperty('--viewport-dock')
    if (!viewport) return
    // Insets originate at layout viewport edges. Consume only the portion
    // still intersecting the visible rectangle after panning or keyboard resize.
    const root = document.documentElement
    style.setProperty('--clipped-top', viewport.offsetTop + 'px')
    style.setProperty('--clipped-bottom', Math.max(0, root.clientHeight - viewport.offsetTop - viewport.height) + 'px')
    style.setProperty('--clipped-left', viewport.offsetLeft + 'px')
    style.setProperty('--clipped-right', Math.max(0, root.clientWidth - viewport.offsetLeft - viewport.width) + 'px')
    if (panel || el.hasAttribute('data-viewport-layer')) {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reveal)
    }
    if (panel) return
    style.left = viewport.offsetLeft / zoom + 'px'
    style.top = viewport.offsetTop / zoom + 'px'
    style.width = viewport.width / zoom + 'px'
    style.height = viewport.height / zoom + 'px'
  }
  measure()
  viewport?.addEventListener('resize', measure)
  viewport?.addEventListener('scroll', measure)
  window.addEventListener('resize', measure)
  window.addEventListener(UI_ZOOM_EVENT, measure)
  return () => {
    cancelAnimationFrame(frame)
    viewport?.removeEventListener('resize', measure)
    viewport?.removeEventListener('scroll', measure)
    window.removeEventListener('resize', measure)
    window.removeEventListener(UI_ZOOM_EVENT, measure)
  }
}
