/**
 * 会话行「等你处理」点(设备能力 MCP 方案 P1 · K3):有审批 / 询问在等人。优先级高于「运行中」「未读」(SidebarPane)。
 * 画在行尾(.t2s-st,sidebar2.css);K7 的跨设备分组行经 rowBadge 复用同一个组件。
 */
import React from 'react'
import { registerMessages, useI18n } from '../../i18n'
import type { RowStatus } from './sessionTree'

registerMessages({
  'sidebar.attention': { zh: '{n} 项等你处理', en: '{n} waiting for you' },
  'sidebar.attentionLocalOnly': { zh: '{n} 项等你处理 · 含只能在那台电脑上批准的操作', en: '{n} waiting for you · includes actions that can only be approved on that computer' },
  'sidebar.st.run': { zh: '正在运行', en: 'Running' },
  'sidebar.st.wait': { zh: '在等你回复', en: 'Waiting for your reply' },
  'sidebar.st.done': { zh: '做完了，还没看', en: 'Finished, not viewed yet' },
  'sidebar.st.newCount': { zh: '{n} 条新消息', en: '{n} new messages' },
  'sidebar.st.waitTag': { zh: '等你', en: 'Needs you' },
  'sidebar.st.waitTagN': { zh: '等你 {n}', en: 'Needs you {n}' },
})

/** 「等你」标签(12-18 方案 1F):强调色实心小胶囊带字,多个时带数;形状(带字胶囊)和在跑的三点、做完的圆点都不同。 */
const WaitTag: React.FC<{ n?: number; title: string }> = ({ n, title }) => {
  const { t } = useI18n()
  return <span className="t2s-st wait" data-attention={n} title={title}>{n && n > 1 ? t('sidebar.st.waitTagN', { n }) : t('sidebar.st.waitTag')}</span>
}

export const AttentionDot: React.FC<{ n: number; localOnly?: boolean }> = ({ n, localOnly }) => {
  const { t } = useI18n()
  return <WaitTag n={n} title={t(localOnly ? 'sidebar.attentionLocalOnly' : 'sidebar.attention', { n })} />
}

/** 会话行尾的状态(10-17 起状态从图标角挪到行尾;12-18 方案 1F + 2C):在跑 = 三个点依次亮(主题色);
 *  等你 = 强调色实心标签「等你」;做完了没看 = 强调色小点;看过了 = 不画。新消息数仍是红底白字(--danger)。
 *  「等你」有两个来源:审批 / 询问(上面的 AttentionDot,带个数)和模型说它在等用户回答(awaiting_user)。
 *  inline:旁边已经写着「在等你回复」之类的字(子会话行、子会话药丸),「等你」只画不带字的强调色短胶囊,免得字说两遍。
 *  muted:免打扰的会话,未读数画成灰的。 */
export const StatusMark: React.FC<{ status: RowStatus; title?: string; count?: number; inline?: boolean; muted?: boolean }> = ({ status, title, count, inline, muted }) => {
  const { t } = useI18n()
  if (!status) return null
  // Agent 主动发来没看的条数(私聊行):红色小胶囊带数,代替淡点
  if (status === 'done' && count && count > 0) {
    return <span className={`t2s-st t2s-st-count${muted ? ' is-muted' : ''}`} title={t('sidebar.st.newCount', { n: count })}>{count > 99 ? '99+' : count}</span>
  }
  const tip = title || t(`sidebar.st.${status}`)
  if (status === 'wait' && !inline) return <WaitTag title={tip} />
  // inline:旁边的字已经说了状态,记号只是装饰,不再给读屏重复一遍
  const a11y = inline ? { 'aria-hidden': true as const } : { title: tip }
  if (status === 'run') return <span className="t2s-st run" {...a11y}><i /><i /><i /></span>
  return <span className={`t2s-st ${status}${inline ? ' is-inline' : ''}`} {...a11y} />
}
