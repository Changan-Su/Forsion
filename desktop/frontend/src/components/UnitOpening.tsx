/** 切到「个人」或组织、对方还没准备好:盖满这扇窗,说正在打开谁,可以先不去了。什么时候出、什么时候收在 localUnits.tsx。 */
import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { OrgMark, stayInUnit, useUnitOpening } from './localUnits'

export function UnitOpening(): React.ReactElement | null {
  const opening = useUnitOpening((s) => s.opening)
  return opening && createPortal(<Notice name={opening.name} personal={opening.id === 'default'} />, document.body)
}

function Notice({ name, personal }: { name: string; personal: boolean }): React.ReactElement {
  const { t } = useI18n()
  const stay = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement
    stay.current?.focus({ preventScroll: true })
    // 盖着的时候键盘也只归这一层:不让快捷键动到下面的工作区
    const onKey = (e: KeyboardEvent): void => {
      const press = e.target === stay.current && (e.key === 'Enter' || e.key === ' ')
      if (press) return
      e.stopPropagation()
      // 带修饰键的只拦在页面里,系统菜单的快捷键(隐藏、退出)照常
      if (!e.metaKey && !e.ctrlKey) e.preventDefault()
      if (e.key === 'Escape') stayInUnit()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <div className="unit-opening" role="dialog" aria-modal="true" aria-label={t('unit.org.opening', { name })} data-unit-opening="">
        <OrgMark name={name} className={`org-mark--opening${personal ? ' org-mark--person' : ''}`} />
        <div role="status">{t('unit.org.opening', { name })}</div>
        <button ref={stay} type="button" className="dialog-btn" onClick={stayInUnit}>{t('unit.org.stay')}</button>
      </div>
    </div>
  )
}
