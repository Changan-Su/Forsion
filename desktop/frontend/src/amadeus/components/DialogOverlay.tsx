// Preserve custom panels, nested portals and their existing dismissal semantics.
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useAvailableViewport } from './useAvailableViewport'
import { useRef, type HTMLAttributes } from 'react'
import { useExitGhost } from '@lcl/engine'

export function DialogOverlay({ className, trapFocus = false, ...rest }: HTMLAttributes<HTMLDivElement> & { trapFocus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useExitGhost(ref)
  useAvailableViewport(ref)
  useFocusTrap(ref, { enabled: trapFocus })
  return <div tabIndex={trapFocus ? -1 : undefined} data-viewport-layer="" ref={ref} className={className ? `dialog-overlay ${className}` : 'dialog-overlay'} {...rest} />
}
