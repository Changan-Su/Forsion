/**
 * 模式菜单的「普通模式」行 + 二级 Agent 面板(09-22 用户:可切换的 Agent 平铺在模式菜单里太长,收进普通模式)。
 *
 * 行本身 = 切回普通模式(`data-normal-work`,语义不变);右侧「当前 Agent ›」悬停 / 聚焦 / 点击展开 `.cm-sub`,
 * 选中 = 对话中切换 Agent(拍板 ⑪,只换人,不动计划 / 团队 / 审批档)。触屏没有悬停,右侧那枚是它唯一的入口。
 * 落位、离开收起、键盘进出与「审批 ›」(ApprovalModeItem)共用 useModeSubPanel;
 * 面板挂在行容器里、行容器**不定位** —— 包含块仍是 `.composer-menu--mode`。
 */
import React from 'react'
import { Bot, Check, ChevronRight, ChevronLeft } from 'lucide-react'
import type { SheetMenuItem } from '@lcl/engine'
import { useModeSubPanel } from './useModeSubPanel'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { AgentAvatar } from '../../components/AgentAvatar'
import type { NormalAgentDef } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { agentName } from '../../agentName'

interface NormalModeProps {
  inline?: boolean
  active: boolean
  disabled?: boolean
  /** 行尾的小字:点了会另开一条对话时写「另开」 */
  detail?: string
  agents: NormalAgentDef[]
  currentAgentSlug?: string
  onNormalWork: () => void
  /** 不给(群聊态 / 引擎会话 / 空白会话)= 没有二级面板,行退回单按钮。 */
  onAgentSwitch?: (slug: string) => void
  onClose: () => void
}

/** 「普通模式」行 + 「切换 Agent」二级的唯一一份条目:Web 行 / 浮出面板与 Android 原生半屏(二级 = 推入页)共用。
 *  `agentSwitch` 为 null = 没有二级(同 Web:没给 onAgentSwitch 或名册里没有可切换的 Agent)。 */
export function normalModeItems(p: NormalModeProps, t: ReturnType<typeof useI18n>['t']): { normal: SheetMenuItem; agentSwitch: SheetMenuItem | null; agents: SheetMenuItem[] } {
  const list = p.agents.filter((a) => a.createdBy !== 'system')
  const current = p.agents.find((a) => a.slug === p.currentAgentSlug)
  const normal: SheetMenuItem = {
    id: 'normal-work', label: t('input.normalWork'), icon: <Bot size={14} />, detail: p.detail, checked: p.active, disabled: p.disabled,
    run: () => { p.onNormalWork(); p.onClose() },
  }
  const agents: SheetMenuItem[] = p.onAgentSwitch ? list.map((a) => ({
    id: `agent:${a.slug}`, label: agentName(a), icon: <Bot size={14} />, checked: p.currentAgentSlug === a.slug,
    run: () => { p.onAgentSwitch!(a.slug); p.onClose() },
  })) : []
  const agentSwitch: SheetMenuItem | null = agents.length ? {
    id: 'agent-switch', label: t('input.agentSwitch.section'), detail: agentName(current), icon: <Bot size={14} />,
    children: [{ items: agents }],
  } : null
  return { normal, agentSwitch, agents }
}

export function NormalModeItem(props: NormalModeProps): React.ReactElement {
  const { currentAgentSlug, agents, inline } = props
  const { t } = useI18n()
  const { open, setOpen, placement, subTop, rowRef, subRef, subFix, onTriggerKeyDown, back, openOnFocus } = useModeSubPanel({ inline, triggerSelector: '[data-agent-switch]' })
  const items = normalModeItems(props, t)
  const openSub = items.agentSwitch ? () => setOpen(true) : undefined
  const current = agents.find((a) => a.slug === currentAgentSlug)
  const avatars = useApp((s) => s.agentAvatars)
  const names = agents.map((a) => agentName(a))

  return (
    <div ref={rowRef} className="mode-normal-row" data-inline={inline || undefined} onPointerEnter={inline ? undefined : openSub}>
      <button className={`menu-item${items.normal.checked ? ' active' : ''}`} data-normal-work disabled={items.normal.disabled} onClick={items.normal.run}>
        {items.normal.icon}<span className="grow">{items.normal.label}</span>
        {items.normal.checked ? <Check size={13} /> : items.normal.detail && <span className="menu-meta">{items.normal.detail}</span>}
      </button>
      {openSub && (
        <button className="menu-item mode-agent-trigger" data-agent-switch aria-haspopup="menu" aria-expanded={open}
          title={t('input.agentSwitch.section')} onFocus={inline ? undefined : openOnFocus} onClick={openSub} onKeyDown={onTriggerKeyDown}>
          {current && <span className="mode-agent-name">{agentName(current)}</span>}
          <ChevronRight size={13} />
        </button>
      )}
      {open && openSub && (
        <div
          ref={(el) => { subRef.current = el; subFix.ref.current = el }}
          className={`cm-sub ${inline ? 'cm-sub--inline' : placement}`}
          data-pane="agents"
          role="menu"
          style={{ ...subFix.style, '--cm-sub-top': `${subTop}px` } as React.CSSProperties}
        >
          {inline && <button type="button" className="menu-item" onClick={back}><ChevronLeft size={13} />{t('common.back')}</button>}
          <div className="menu-section">{t('input.agentSwitch.section')}</div>
          {items.agents.map((it) => {
            const slug = it.id.slice('agent:'.length)
            return (
            <button key={it.id} role="menuitemradio" aria-checked={!!it.checked}
              className={`menu-item${it.checked ? ' active' : ''}`}
              onClick={it.run}>
              {/* ponytail: 原生半屏(normalModeItems.icon)仍是 Bot,它吃不了 <img>;Web 浮层画真头像,与选择条同一枚 */}
              <AgentAvatar name={it.label} url={avatars[slug]} siblings={names} imgClassName="agent-pill-avatar" initialClassName="agent-pill-initial" />
              <span className="grow">{it.label}</span>
              {it.checked && <Check size={13} />}
            </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
