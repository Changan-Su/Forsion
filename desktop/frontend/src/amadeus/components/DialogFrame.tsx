import { tabbables } from '../../hooks/useFocusTrap'
import { isImeKeyEvent } from '@lcl/engine/ime'
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useExitGhost } from '@lcl/engine'
import { useAvailableViewport } from './useAvailableViewport'
import './dialogFrame.css'

// Mount inside the host's .am-app theme scope. Native modality keeps background
// controls inert. Child overlays must live inside the dialog or use the top layer.
export function DialogFrame({ title, children, footer, onClose, sheet, panelClass = '' }: {
  title: string
  children: ReactNode
  footer: ReactNode
  onClose: () => void
  sheet?: boolean
  panelClass?: string
}) {
  const titleId = useId()
  const overlay = useRef<HTMLDialogElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const imeEscape = useRef(false)
  useExitGhost(overlay)
  useLayoutEffect(() => {
    const dialog = overlay.current!
    dialog.showModal()
    body.current!.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => dialog.close()
  }, [])
  useAvailableViewport(overlay)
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
      const room = box.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
        - 2 * parseFloat(css.rowGap) - box.firstElementChild!.clientHeight - box.lastElementChild!.clientHeight
      box.toggleAttribute('data-scroll-panel', room < 4 * parseFloat(css.fontSize))
      reveal()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    for (const child of box.children) observer.observe(child)
    observer.observe(content.firstElementChild!)
    box.addEventListener('focusin', reveal)
    return () => {
      observer.disconnect()
      box.removeEventListener('focusin', reveal)
    }
  }, [])
  return (
    <dialog ref={overlay} className={sheet ? 'dialog-overlay dialog-frame un-sheet' : 'dialog-overlay dialog-frame'}
      aria-labelledby={titleId} aria-modal="true"
      onMouseDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) { e.preventDefault(); onClose() } }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false }}
      onKeyDown={e => {
        if (e.key === 'Escape' && (composing.current || isImeKeyEvent(e))) {
          // Native cancel can follow compositionend in the same key dispatch.
          imeEscape.current = true
          setTimeout(() => { imeEscape.current = false }, 0)
          e.stopPropagation()
          return
        }
        if (e.defaultPrevented || isImeKeyEvent(e)) return
        if (e.key === 'Tab') {
          // A browser would otherwise include its address bar in the cycle.
          const stops = tabbables(e.currentTarget)
          const first = stops[0], last = stops[stops.length - 1]
          if (e.target === (e.shiftKey ? first : last)) {
            e.preventDefault()
            ;(e.shiftKey ? last : first).focus()
          }
        }
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
      onCancel={e => {
        e.preventDefault()
        if (!composing.current && !imeEscape.current) onClose()
      }}>
      <div className={'dialog ' + panelClass} ref={panel}>
        <div className="dialog-title" id={titleId}>{title}</div>
        <div className="dialog-body" ref={body} tabIndex={0} role="region" aria-labelledby={titleId}>
          <div className="dialog-content">{children}</div>
        </div>
        <div className="dialog-footer">{footer}</div>
      </div>
    </dialog>
  )
}
