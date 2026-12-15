import { useLayoutEffect, type RefObject } from 'react'
import { UI_ZOOM_EVENT, zoomOf } from '@lcl/engine/menuAnchor'
import './availableViewport.css'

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

// A column of non-shrinking controls around one scrollable body.
export function usePanelScroll(panel: RefObject<HTMLElement | null>, body: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const box = panel.current!
    const content = body.current!
    const reveal = () => {
      const target = document.activeElement
      if (target instanceof HTMLElement && box.contains(target) && target !== content)
        target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    const fit = () => {
      // Measure the real chrome, including wrapped actions. Never derive the
      // threshold from the scroll mode itself (that would oscillate).
      const css = getComputedStyle(box)
      const children = Array.from(box.children)
      const chrome = children.reduce((sum, child) => {
        if (child === content) return sum
        const style = getComputedStyle(child)
        return sum + child.clientHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
      }, 0)
      const room = box.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
        - (children.length - 1) * (parseFloat(css.rowGap) || 0) - chrome
      box.toggleAttribute('data-scroll-panel', room < 4 * parseFloat(css.fontSize))
      reveal()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    for (const child of box.children) observer.observe(child)
    if (content.firstElementChild) observer.observe(content.firstElementChild)
    box.addEventListener('focusin', reveal)
    return () => {
      observer.disconnect()
      box.removeEventListener('focusin', reveal)
    }
  }, [panel, body])
}
