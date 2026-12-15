import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { followAnchor } from '@lcl/engine/menuAnchor'

export function HomeMenu({
  anchor,
  close,
  children,
}: {
  anchor: HTMLElement
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const el = ref.current!
    const stop = followAnchor(el, anchor, { alignEnd: true })
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) dismiss.current()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
    return () => {
      stop()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [anchor])
  return createPortal(
    <div
      ref={ref}
      className="home-menu"
      role="group"
      onClick={(e) => {
        if ((e.target as Element).closest('button:enabled')) {
          anchor.focus({ preventScroll: true })
          close()
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.stopPropagation()
          anchor.focus({ preventScroll: true })
          close()
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
        ]?.focus()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
