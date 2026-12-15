import { observeViewport } from '../amadeus/components/useAvailableViewport'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, X } from 'lucide-react'
import { useI18n } from '../i18n'
import './homeDialog.css'

export function HomeDialog({
  title,
  kind,
  busy,
  close,
  children,
  hint,
  action,
  tools,
}: {
  title: string
  kind: string
  busy?: boolean
  close: () => void
  children: ReactNode
  hint?: ReactNode
  action?: ReactNode
  tools?: ReactNode
}) {
  const { t } = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    const stop = observeViewport(el)
    return () => { stop(); el.close() }
  }, [])
  return createPortal(
    <dialog
      className={'home-dialog ' + kind}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <strong>{title}</strong>
        {tools}
        <button disabled={busy} onClick={close} aria-label={t('homeFiles.Close')}>
          <X size={16} />
        </button>
      </header>
      <div className="home-body">{children}</div>
      <footer>
        <small>{hint}</small>
        <button disabled={busy} onClick={close}>
          {t(action ? 'homeBoard.Cancel' : 'homeFiles.Close')}
        </button>
        {action}
      </footer>
    </dialog>,
    document.body,
  )
}

export function HomeOption({
  selected,
  onClick,
  title,
  detail,
  icon,
}: {
  selected: boolean
  onClick: () => void
  title: string
  detail: string
  icon?: ReactNode
}) {
  return (
    <button type="button" className="home-option" aria-pressed={selected} onClick={onClick}>
      {icon}
      <span>
        {title}
        <small>{detail}</small>
      </span>
      {selected && <Check size={16} />}
    </button>
  )
}
