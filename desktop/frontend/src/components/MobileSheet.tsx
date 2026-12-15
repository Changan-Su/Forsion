import React from 'react'
import { X } from 'lucide-react'
import { useI18n } from '../i18n'
import { useAvailableViewport, usePanelScroll } from '../amadeus/components/useAvailableViewport'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { isImeKeyEvent } from '@lcl/engine/ime'
import './mobileSheet.css'

export function MobileSheet({ title, onClose, scrimProps, className, children, footer, focusClose }: {
  title: string
  onClose(): void
  scrimProps?: React.HTMLAttributes<HTMLDivElement> & { [attr: `data-${string}`]: string }
  className?: string
  children: React.ReactNode
  footer?: React.ReactNode
  focusClose?: boolean
}) {
  const { t } = useI18n()
  const scrim = React.useRef<HTMLDivElement>(null)
  const sheet = React.useRef<HTMLDivElement>(null)
  const body = React.useRef<HTMLDivElement>(null)
  const close = React.useRef<HTMLButtonElement>(null)
  useAvailableViewport(scrim)
  usePanelScroll(sheet, body)
  useFocusTrap(sheet, { initial: focusClose ? close : body })
  return (
    <div {...scrimProps} ref={scrim} className={['mb-sheet-scrim', 'us-scrim', scrimProps?.className].filter(Boolean).join(' ')} onClick={onClose}>
      <div ref={sheet} className={`mb-sheet us-sheet${className ? ` ${className}` : ''}`}
        role="dialog" aria-modal="true" aria-label={title}
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented || isImeKeyEvent(e)) return
          e.stopPropagation()
          onClose()
        }}>
        <div className="mb-sheet-grip" />
        <div className="us-head">
          <span className="us-head-title">{title}</span>
          <button type="button" className="us-icon-btn" aria-label={t('common.close')} ref={close} onClick={onClose}><X size={18} /></button>
        </div>
        <div ref={body} tabIndex={-1} className="us-body">{children}</div>
        {footer && <div className="us-footer">{footer}</div>}
      </div>
    </div>
  )
}
