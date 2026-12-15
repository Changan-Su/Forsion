import { useLayoutEffect, type RefObject } from 'react'
import './availableViewport.css'
export { useAvailableViewport, observeViewport } from '@lcl/engine/availableViewport'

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
