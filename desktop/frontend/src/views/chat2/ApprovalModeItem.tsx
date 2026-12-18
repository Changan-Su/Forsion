/**
 * 模式菜单的「审批 ›」行 + 二级审批档面板(B2,12-18):四档不再平铺在一级,收进和「任务 ›」同一种 `.cm-sub`。
 *
 * 行是一整颗按钮,没有主体动作:悬停 / 聚焦 / 点击都展开二级(触屏和键盘的入口是点击和 →)。
 * 条目来自 Composer2 的 approvalItems / editRulesItem —— 与 Android 原生半屏同一份、同一个 setApproval,这里不另算档位。
 * ⚠️ 行和行容器都不能带 `.approval-item`、不能定位:行一旦定位就成了 `.cm-sub` 的包含块,nestedPanelTop 的结果全错。
 */
import React from 'react'
import { Check, ChevronLeft, ChevronRight, ShieldCheck } from 'lucide-react'
import type { SheetMenuItem } from '@lcl/engine'
import { useI18n } from '../../i18n'
import { useModeSubPanel } from './useModeSubPanel'
import '../../tangu/messages' // 「审批」词条在 Tangu 的文案片段里

export interface ApprovalModeItemProps {
  inline?: boolean
  items: Array<SheetMenuItem & { approvalId: string }>
  editRules: SheetMenuItem | null
  /** 团队会话:显示和改的都是团队档,二级面板顶上写明「改动对全队生效」 */
  teamNote?: string
}

export function ApprovalModeItem({ inline, items, editRules, teamNote }: ApprovalModeItemProps): React.ReactElement {
  const { t } = useI18n()
  const { open, setOpen, placement, subTop, rowRef, subRef, subFix, onTriggerKeyDown, back, openOnFocus } = useModeSubPanel({ inline, triggerSelector: '[data-approval-row]' })
  const current = items.find((it) => it.checked)
  const openSub = (): void => setOpen(true)

  return (
    <div ref={rowRef} className="mode-approval-row" data-inline={inline || undefined} onPointerEnter={inline ? undefined : openSub}>
      <button className="menu-item" data-approval-row aria-haspopup="menu" aria-expanded={open}
        title={teamNote} onFocus={inline ? undefined : openOnFocus} onClick={openSub} onKeyDown={onTriggerKeyDown}>
        <ShieldCheck size={14} />
        <span className="grow">{t('input.approvalSection')}</span>
        {current && <span className="menu-meta">{current.label}</span>}
        <ChevronRight size={13} />
      </button>
      {open && (
        <div
          ref={(el) => { subRef.current = el; subFix.ref.current = el }}
          className={`cm-sub ${inline ? 'cm-sub--inline' : placement}`}
          data-pane="approval"
          role="menu"
          style={{ ...subFix.style, '--cm-sub-top': `${subTop}px` } as React.CSSProperties}
        >
          {inline && <button type="button" className="menu-item" onClick={back}><ChevronLeft size={13} />{t('common.back')}</button>}
          {teamNote && <div className="menu-section">{teamNote}</div>}
          {items.map((it) => (
            <button key={it.approvalId} role="menuitemradio" aria-checked={!!it.checked}
              className={`menu-item mode-approval-opt${it.checked ? ' active' : ''}${it.danger ? ' danger' : ''}`}
              data-approval-opt={it.approvalId} onClick={it.run}>
              {it.icon}
              <span className="grow mode-approval-text">
                <span>{it.label}</span>
                <span className="mode-approval-desc">{it.detail}</span>
              </span>
              {it.checked && <Check size={13} className="approval-ck" />}
            </button>
          ))}
          {editRules && (<>
            <div className="mode-menu-gap" aria-hidden="true" />
            <button role="menuitem" className="menu-item" data-approval-rules title={editRules.detail} onClick={editRules.run}>
              {editRules.icon}
              <span className="grow">{editRules.label}</span>
            </button>
          </>)}
        </div>
      )}
    </div>
  )
}
