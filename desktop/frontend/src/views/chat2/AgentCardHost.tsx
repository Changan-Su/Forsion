/**
 * 头像以外的 Agent 名字入口(主页 Super 进度的「管理 Super Agent」…)开的资料卡:宿主经 agentProfileNav.showAgentCard 递请求,
 * 这里接、画聊天头像那张 ProfileCard(随用随走:先就地看,卡上「资料」开浮动面板,要整页再从面板去)。
 * 经外壳的旁聊挂点一起挂(tanguSeam 的 TanguBtwHost),主窗 / 手机各一份;卡本体懒加载,不压开机包。
 * 接不了就回 false,入口照旧整页:名册里没有这个 Agent(卡上只剩一句「已删除 / 读不到」)、焦点在别的 Unit(卡只读、没有「资料」)。
 */
import React, { Suspense, lazy, useEffect, useState } from 'react'
import { useApp } from '../../stores/appStore'
import { useEngineFocus } from '../../services/engine/targets'
import { setAgentCardHost } from '../agentProfileNav'
import type { ProfileCardOpen } from './ProfileCard'

const ProfileCard = lazy(() => import('./ProfileCard').then((m) => ({ default: m.ProfileCard })))

export function AgentCardHost(): React.ReactElement | null {
  const [open, setOpen] = useState<(ProfileCardOpen & { seq: number }) | null>(null)
  useEffect(() => setAgentCardHost(({ slug, anchor, owner }) => {
    if (useEngineFocus.getState().ref.kind !== 'home') return false
    if (!useApp.getState().agentDefs.some((a) => a.slug === slug)) return false
    // 再点同一个入口 = 收(卡的点外收起放过了锚点,由开卡的一方自己收,同 ChatView)
    setOpen((p) => (p && p.anchor === anchor ? null : { subject: { kind: 'agent', slug }, anchor, from: 'name', owner, seq: (p?.seq ?? 0) + 1 }))
    return true
  }), [])
  if (!open) return null
  return <Suspense fallback={null}><ProfileCard key={open.seq} open={open} onClose={() => setOpen(null)} /></Suspense>
}
