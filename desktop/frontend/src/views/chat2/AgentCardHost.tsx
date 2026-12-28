/**
 * 头像以外的 Agent 名字入口(主页 Super 进度的「管理 Super Agent」…)开的资料卡:宿主经 agentProfileNav.showAgentCard 递请求,
 * 这里接、画聊天头像那张 ProfileCard(随用随走:先就地看,卡上「资料」开浮动面板,要整页再从面板去)。
 * 经外壳的旁聊挂点一起挂(tanguSeam 的 TanguBtwHost),主窗 / 手机各一份;卡本体懒加载,不压开机包。
 * 接不了就回 false,入口照旧整页:名册里没有这个 Agent(卡上只剩一句「已删除 / 读不到」)、焦点在别的 Unit(卡只读、没有「资料」)。
 * 入口不在了就收:锚点被摘掉、所在 View 被藏起(切 Space)、滚出可见区 —— 聊天里的卡靠那条对话发现「锚点没了」,
 * 这里的入口散在各处,没有一个比它活得久的容器可盯,所以直接盯锚点本身的可见性。
 */
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useApp } from '../../stores/appStore'
import { useEngineFocus } from '../../services/engine/targets'
import { setAgentCardHost } from '../agentProfileNav'
import type { ProfileCardOpen } from './ProfileCard'

const ProfileCard = lazy(() => import('./ProfileCard').then((m) => ({ default: m.ProfileCard })))

type Open = ProfileCardOpen & { slug: string; seq: number }

export function AgentCardHost(): React.ReactElement | null {
  const [open, setOpen] = useState<Open | null>(null)
  const current = useRef<Open | null>(null)
  current.current = open
  useEffect(() => setAgentCardHost({
    open: ({ slug, anchor }) => {
      const p = current.current
      // 再点同一个入口 = 收,先于能不能开的判断(卡开着时名册 / 焦点变了,再点也得能收掉;卡的点外收起放过了锚点,由开卡的一方收,同 ChatView)
      if (p && p.anchor === anchor && p.slug === slug) { setOpen(null); return true }
      if (useEngineFocus.getState().ref.kind !== 'home' || !useApp.getState().agentDefs.some((a) => a.slug === slug)) {
        setOpen(null)
        return false
      }
      setOpen({ subject: { kind: 'agent', slug }, slug, anchor, from: 'name', seq: (p?.seq ?? 0) + 1 })
      return true
    },
    close: () => setOpen(null),
  }), [])
  useEffect(() => {
    if (!open || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.target === open.anchor && !e.isIntersecting)) setOpen((p) => (p?.seq === open.seq ? null : p))
    })
    io.observe(open.anchor)
    return () => io.disconnect()
  }, [open])
  if (!open) return null
  return <Suspense fallback={null}><ProfileCard key={open.seq} open={open} onClose={() => setOpen((p) => (p?.seq === open.seq ? null : p))} /></Suspense>
}
