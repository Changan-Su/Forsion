/**
 * 审批档的唯一一份:输入栏模式菜单(B2 二级面板 / 原生半屏)和私聊资料卡里的「审批」(私聊聊天化方案 A,12-18)都从这里取,
 * 不另算档位。生效档的解析链(会话存值 → Agent 定义 → 缺省)也只在这里写一份。
 * 引擎侧口径钉在 tangu-agent test/agentDefaultApproval.test.ts,改一边必须改另一边。
 */
import React from 'react'
import { Hand, Settings2, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react'
import type { SheetMenuItem } from '@lcl/engine'
import type { AgentConfig } from '../../../../../tangu-agent/src/contracts/clientTypes'
import '../../tangu/messages' // 审批档的文案在 Tangu 自己的片段里(input.approval.*)

export type ApprovalMode = NonNullable<AgentConfig['approvalMode']>

/** 顺序 = 从最谨慎到最放手,自定义压轴。full-auto 标 danger —— 这一档是把整台电脑交出去,不该和其余三档长得一样。 */
export const APPROVALS = [
  { id: 'readonly', Icon: Hand, key: 'input.approval.readonly', desc: 'input.approval.readonlyDesc' },
  { id: 'auto-edit', Icon: ShieldCheck, key: 'input.approval.autoEdit', desc: 'input.approval.autoEditDesc' },
  { id: 'full-auto', Icon: ShieldAlert, key: 'input.approval.fullAuto', desc: 'input.approval.fullAutoDesc', danger: true },
  { id: 'custom', Icon: Settings2, key: 'input.approval.custom', desc: 'input.approval.customDesc' },
] as const satisfies ReadonlyArray<{ id: ApprovalMode; Icon: LucideIcon; key: string; desc: string; danger?: boolean }>

/** 药丸 / 资料卡显示的生效档(只 host):会话存值 → Agent 定义 → 替我批准。私聊 / 团队会话由引擎建、不带审批档,
 *  兜底成别的就是谎报(09-22 反馈)。 */
export function effectiveApproval(sessionMode: AgentConfig['approvalMode'] | undefined, agentMode: string | undefined): ApprovalMode {
  return (sessionMode || agentMode || 'auto-edit') as ApprovalMode
}

export const approvalEntry = (mode: ApprovalMode): (typeof APPROVALS)[number] => APPROVALS.find((a) => a.id === mode) || APPROVALS[1]

export type ApprovalItem = SheetMenuItem & { approvalId: ApprovalMode }

/** 四档条目(原生半屏与 Web 二级面板同一份;run 只调同一个 setApproval)。 */
export function approvalItemsOf(current: ApprovalMode, t: (k: string) => string, set: (m: ApprovalMode) => void): ApprovalItem[] {
  return APPROVALS.map(({ id, Icon, key, desc, ...a }) => ({
    id: `approval:${id}`, approvalId: id, label: t(key), detail: t(desc), icon: <Icon size={14} className="approval-ic" />,
    checked: current === id, danger: 'danger' in a, run: () => set(id),
  }))
}
