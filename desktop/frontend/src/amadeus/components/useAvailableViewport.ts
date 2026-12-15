import { useLayoutEffect, type RefObject } from 'react'
import { UI_ZOOM_EVENT, zoomOf } from '@lcl/engine'

// For a fixed, window-wide surface. The visual viewport already excludes the
// keyboard, including hosts which also resize their layout viewport.
export function useAvailableViewport(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const viewport = window.visualViewport
    const measure = () => {
      const zoom = zoomOf(el)
      const style = el.style
      style.setProperty('--viewport-zoom', String(zoom))
      if (!viewport) return
      // Insets originate at layout viewport edges. Consume only the portion
      // still intersecting the visible rectangle after panning or keyboard resize.
      const root = document.documentElement
      style.setProperty('--clipped-top', viewport.offsetTop + 'px')
      style.setProperty('--clipped-bottom', Math.max(0, root.clientHeight - viewport.offsetTop - viewport.height) + 'px')
      style.setProperty('--clipped-left', viewport.offsetLeft + 'px')
      style.setProperty('--clipped-right', Math.max(0, root.clientWidth - viewport.offsetLeft - viewport.width) + 'px')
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
      viewport?.removeEventListener('resize', measure)
      viewport?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      window.removeEventListener(UI_ZOOM_EVENT, measure)
    }
  }, [ref])
}
