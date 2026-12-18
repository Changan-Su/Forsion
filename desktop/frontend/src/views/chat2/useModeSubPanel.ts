/**
 * 模式菜单里两颗二级面板(「任务 ›」切 Agent、「审批 ›」选档)共用的一份:落位、离开收起、键盘进出。
 *
 * - 落位与 ModelPill 同一套:横向 右 → 左 → 叠在菜单上方,纵向贴触发行、越界向上夹(nestedPanelPlacement / nestedPanelTop)。
 *   面板挂在行容器里、行容器**不定位** —— 包含块仍是 `.composer-menu--mode`,否则 --cm-sub-top 算出来的位置全错。
 * - 指针移到 / Tab 到菜单里别的行就收起:两颗二级面板都从右侧出,不能叠。行与面板之间的空隙不是「行」,不算离开。
 * - 同一张菜单里两块互斥:打开时在 `.composer-menu` 上同步派 SUB_OPEN_EVENT,另一块听到就收起 ——
 *   不等各自的 open 副作用先后(快速从「任务」扫到「审批」时离开监听还没装上)。
 * - 键盘:触发钮上 → 展开并把焦点放进面板(当前项,没有就第一项);浮出的面板里 ↑ / ↓ 在可用项间移(首尾不绕),
 *   ← / Esc 收起、焦点回触发钮。inline(窄 View,面板内联)沿用原来的 Esc 返回;上下由 ComposerMenuSurface 管。
 * - 面板因指针移到别的行 / 另一块打开而收起时,焦点若在面板里就交回触发钮(不触发聚焦即展开),不落到 body。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { nestedPanelPlacement, nestedPanelTop, UI_ZOOM_EVENT, useEdgeNudge, zoomOf, type NestedPanelPlacement } from '@lcl/engine'
import { composerMenuHasFocus } from '../../components/ComposerMenuSurface'

/** 二级面板打开时在所属 `.composer-menu` 上派的事件,detail = 打开的那一行的行容器 */
const SUB_OPEN_EVENT = 'cm-sub-open'
const SUB_ITEMS = '[role^="menuitem"]:not(:disabled)'

export function useModeSubPanel({ inline, triggerSelector }: { inline?: boolean; triggerSelector: string }) {
  const [open, setOpenState] = useState(false)
  const [placement, setPlacement] = useState<NestedPanelPlacement>('right')
  const [subTop, setSubTop] = useState(0)
  const rowRef = useRef<HTMLDivElement>(null)
  const subRef = useRef<HTMLDivElement>(null)
  const focusOnOpen = useRef(false)
  /** ← / Esc 退回触发钮时,别让触发钮的「聚焦即展开」又把面板打开 */
  const skipFocusOpen = useRef(false)
  const subFix = useEdgeNudge(open && !inline ? placement : '', { boundary: '.t2-chat-view' })
  const trigger = (): HTMLElement | null | undefined => rowRef.current?.querySelector<HTMLElement>(triggerSelector)
  /** 焦点交回触发钮,但不让它的 onFocus 再把面板打开 */
  const focusTriggerQuietly = (): void => {
    skipFocusOpen.current = true
    trigger()?.focus({ preventScroll: true })
    skipFocusOpen.current = false
  }
  /** 收起;焦点在面板里就先交回触发钮 */
  const close = (): void => {
    if (subRef.current?.contains(document.activeElement)) focusTriggerQuietly()
    setOpenState(false)
  }
  /** 打开前同步通知同一张菜单里的另一块收起 */
  const setOpen = (next: boolean): void => {
    if (next) rowRef.current?.closest('.composer-menu')?.dispatchEvent(new CustomEvent(SUB_OPEN_EVENT, { detail: rowRef.current }))
    setOpenState(next)
  }

  useEffect(() => {
    const row = rowRef.current
    const menu = row?.closest('.composer-menu')
    if (!row || !menu) return
    const other = (e: Event): void => { if ((e as CustomEvent).detail !== row) close() }
    menu.addEventListener(SUB_OPEN_EVENT, other)
    return () => menu.removeEventListener(SUB_OPEN_EVENT, other)
  }, [])

  useLayoutEffect(() => {
    const row = rowRef.current
    const sub = subRef.current
    const menu = row?.closest<HTMLElement>('.composer-menu')
    if (inline || !open || !row || !sub || !menu) return
    const update = (): void => {
      const menuRect = menu.getBoundingClientRect()
      const boundaryRect = (menu.closest('.t2c-card') || menu.closest('.t2-chat-view'))?.getBoundingClientRect()
      const viewRect = menu.closest('.t2-chat-view')?.getBoundingClientRect()
      const zoom = zoomOf(sub)
      const next = boundaryRect
        ? nestedPanelPlacement(menuRect.left, menuRect.right, sub.offsetWidth, boundaryRect.left, boundaryRect.right, zoom)
        : 'right'
      setPlacement((prev) => prev === next ? prev : next)
      const nextTop = nestedPanelTop(row.getBoundingClientRect().top, sub.offsetHeight, menuRect.top, menuRect.bottom, viewRect?.top ?? 0, viewRect?.bottom ?? window.innerHeight, zoom)
      setSubTop((prev) => Math.abs(prev - nextTop) < 0.5 ? prev : nextTop)
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener(UI_ZOOM_EVENT, update)
    const ro = new ResizeObserver(update)
    ro.observe(menu)
    ro.observe(sub)
    const boundary = menu.closest('.t2c-card') || menu.closest('.t2-chat-view')
    if (boundary) ro.observe(boundary)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener(UI_ZOOM_EVENT, update)
      ro.disconnect()
    }
  }, [open, inline])

  useEffect(() => {
    const menu = rowRef.current?.closest('.composer-menu')
    if (!open || !menu) return
    const leave = (e: Event): void => {
      const item = (e.target as Element | null)?.closest?.('.menu-item')
      if (item && !rowRef.current?.contains(item)) close()
    }
    menu.addEventListener('pointerover', leave)
    menu.addEventListener('focusin', leave)
    return () => {
      menu.removeEventListener('pointerover', leave)
      menu.removeEventListener('focusin', leave)
    }
  }, [open])

  // 键盘打开(→)后焦点落进面板:当前项优先
  useEffect(() => {
    if (!open || !focusOnOpen.current) return
    focusOnOpen.current = false
    const sub = subRef.current
    const target = sub?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)')
      || sub?.querySelector<HTMLElement>(SUB_ITEMS)
    target?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const back = (e: KeyboardEvent) => {
      const inSub = !!subRef.current?.contains(document.activeElement)
      // 浮出的面板不在 compact 的 portal 里,ComposerMenuSurface 不管它的上下:这里在面板内的可用项间移
      if (!inline && inSub && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const items = Array.from(subRef.current!.querySelectorAll<HTMLElement>(SUB_ITEMS))
        const at = items.indexOf(document.activeElement as HTMLElement)
        const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
        e.preventDefault(); e.stopImmediatePropagation()
        next?.focus({ preventScroll: true })
        return
      }
      // inline 原来只认 Esc 返回;浮出的面板 ← / Esc 都回到触发行(Esc 只退一层,不关整个菜单)
      if (e.key !== 'Escape' && e.key !== 'ArrowLeft') return
      if (inline ? !composerMenuHasFocus(subRef.current, rowRef.current) : !inSub) return
      if (inline && e.key === 'ArrowLeft' && !inSub) return
      e.preventDefault(); e.stopImmediatePropagation(); setOpenState(false)
      focusTriggerQuietly()
    }
    document.addEventListener('keydown', back, true)
    return () => document.removeEventListener('keydown', back, true)
  }, [open, inline])

  /** 挂在触发钮上:→ 展开并进面板 */
  const onTriggerKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowRight') return
    e.preventDefault()
    focusOnOpen.current = true
    if (open) {
      // 已经开着(悬停 / 聚焦展开的):直接把焦点送进去
      focusOnOpen.current = false
      const sub = subRef.current
      ;(sub?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') || sub?.querySelector<HTMLElement>(SUB_ITEMS))?.focus({ preventScroll: true })
    } else setOpen(true)
  }

  /** inline 面板顶上的「返回」 */
  const back = (): void => { setOpenState(false); trigger()?.focus() }
  /** 触发钮 onFocus 用:键盘退回来的那次聚焦不展开 */
  const openOnFocus = (): void => { if (!skipFocusOpen.current) setOpen(true) }

  return { open, setOpen, placement, subTop, rowRef, subRef, subFix, onTriggerKeyDown, back, openOnFocus }
}
