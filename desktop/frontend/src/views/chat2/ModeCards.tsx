/**
 * 插件模式点名的小结卡挂到小结栏以外的位置:课题条(surround.head)、空会话卡(empty.card)。
 * 卡的正文仍由插件 mount 画(同 TaskSummary 的 PluginCard 用的 SummaryCardHost);宿主只给位置。
 * 挂载点是一块常驻的 div,先挂再决定放不放进界面:卡 update({ hidden: true }) 时外面整条不占位。
 * 调用方只在卡该出现的时候给 key(空会话卡:有消息 / 画布 / 迷你视图时不给),不出现就卸载,插件的订阅和计时器随之停。
 */
import { motionSurface } from '@amadeus/plugins/pluginMotion'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSummaryCards, type SummaryCardEntry } from '../../amadeus/plugins/summaryCards'
import { ownsCard } from './useModeRender'

export interface ModeCardMount { el: HTMLDivElement; hidden: boolean; key: string }

/** 按 key 在插件小结卡里找,且注册者要是 key 里写的那个插件;找不到 = null(调用方照旧画)。 */
export function useSummaryCardEntry(key: string | null | undefined): SummaryCardEntry | null {
  const list = useSummaryCards()
  return useMemo(() => (key ? list.find((e) => ownsCard(e, key)) ?? null : null), [list, key])
}

export function useModeCardMount(key: string | null | undefined, sessionId: string | null | undefined, cwd: string | null | undefined): ModeCardMount | null {
  const entry = useSummaryCardEntry(key)
  const [hidden, setHidden] = useState(false)
  const el = useMemo(() => (entry && sessionId && typeof document !== 'undefined' ? document.createElement('div') : null), [entry, sessionId])
  useEffect(() => {
    if (!entry || !el || !sessionId) return
    setHidden(false)
    let live = true
    let off: void | (() => void)
    try {
      motionSurface(el)
      off = entry.mount(el, {
        sessionId, cwd: cwd ?? null,
        update: (patch) => { if (live && typeof patch?.hidden === 'boolean') setHidden(patch.hidden) },
      })
    } catch { setHidden(true) }
    return () => {
      live = false
      try { if (typeof off === 'function') off() } catch { /* 插件自己的卸载出错不拖垮宿主 */ }
      el.replaceChildren()
    }
  }, [entry, el, sessionId, cwd]) // 工作目录晚到 / 改了:重挂(同小结栏的 PluginCard)
  return entry && el ? { el, hidden, key: entry.key } : null
}

/** 把常驻挂载点放进这里(卸载时取走,不销毁:卡的状态跟着挂载点走)。 */
export function ModeCardSlot({ mount, className }: { mount: ModeCardMount; className?: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    box.appendChild(mount.el)
    return () => { if (mount.el.parentElement === box) box.removeChild(mount.el) }
  }, [mount.el])
  return <div ref={ref} className={className} data-mode-card={mount.key} />
}

/** 空会话卡:自己挂、自己卸(EmptyState2 卸载 = 卡卸载);卡没登记或 hidden 时画 fallback(原来的空状态)。 */
export function EmptyModeCard({ cardKey, sessionId, cwd, fallback }: { cardKey: string; sessionId: string | null; cwd: string | null | undefined; fallback: React.ReactNode }): React.JSX.Element {
  const mount = useModeCardMount(cardKey, sessionId, cwd)
  return mount && !mount.hidden ? <ModeCardSlot mount={mount} className="t2-empty-card" /> : <>{fallback}</>
}
