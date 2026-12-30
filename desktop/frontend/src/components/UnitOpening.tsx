/** 切到「个人」或组织、对方还没准备好:盖满这扇窗,说正在打开谁。什么时候出、什么时候收在 localUnits.tsx。 */
import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { OrgMark, useUnitOpening } from './localUnits'

export function UnitOpening(): React.ReactElement | null {
  const opening = useUnitOpening((s) => s.opening)
  return opening && createPortal(<Notice name={opening.name} personal={opening.id === 'default'} />, document.body)
}

function Notice({ name, personal }: { name: string; personal: boolean }): React.ReactElement {
  const { t } = useI18n()
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement
    layer.current?.focus({ preventScroll: true })
    // 盖着的时候键盘不动到下面的工作区。带修饰键的只拦在页面里,系统菜单的快捷键(隐藏、退出)照常
    const onKey = (e: KeyboardEvent): void => {
      e.stopPropagation()
      if (!e.metaKey && !e.ctrlKey) e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <div ref={layer} tabIndex={-1} className="unit-opening" role="status" data-unit-opening="">
        <OrgMark name={name} className={`org-mark--opening${personal ? ' org-mark--person' : ''}`} />
        <div>{t('unit.org.opening', { name })}</div>
      </div>
    </div>
  )
}
