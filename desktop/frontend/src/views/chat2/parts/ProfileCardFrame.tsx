/**
 * 资料卡的外壳和几样零件。本机的资料卡(ProfileCard.tsx)和插件的 `ctx.ui.openProfileCard`(pluginChatParts.tsx)
 * 画的是同一份:开合、贴着锚点走、手机贴底抽屉、Esc / 点外面 / 失焦收起都在这里,调用方只给卡里的内容。
 */
import { ViewportLayer } from '../../../amadeus/components/Dialogs'
import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { OverlayAt, createTextAnchor, openPanel, type Droplet } from '@lcl/engine'
import { registerMessages } from '../../../i18n'
import { currentPlatform } from '../../../services/platform'
import { withCorner } from './chatParts'
import '../profileCard.css'

registerMessages({
  'pc.label': { zh: '{name} 的资料', en: "{name}'s profile" },
})

const PHONE_MQ = '(hover: none) and (pointer: coarse)'
/** 同 ChangeReceipt:手机外壳,或触屏窄屏(网页在手机浏览器里)。 */
const phoneSheet = (): boolean => currentPlatform() === 'mobile' || (typeof matchMedia !== 'undefined' && matchMedia(PHONE_MQ).matches && window.innerWidth < 600)

/** 包一层动作:先做事再收卡;返回 false = 没办成(如输入框拒收 @),卡留着。 */
export type CardAct = (fn: () => void | boolean) => () => void
/** 同一时刻一张卡,本机的和插件的一起算:新的一挂上就收掉旧的,Esc 也就只有一张卡在听。 */
let live: { close(): void } | null = null

export interface ProfileCardControl { dismiss(): void }

export function ProfileCardFrame({ anchor, from, side, label, onClose, control, elRef, children }: {
  /** 点的那个元素(头像或名字条):卡贴着它开,液滴从它里面流出。 */
  anchor: HTMLElement
  from: 'avatar' | 'name'
  /** 贴着头像时开在哪边:头像在左往右开,自己的头像在右往左开。 */
  side: 'right' | 'left'
  label: string
  onClose: () => void
  control?: React.Ref<ProfileCardControl>
  elRef?: (el: HTMLElement) => void
  children: (act: CardAct) => React.ReactNode
}): React.ReactElement {
  const sheet = useRef(phoneSheet()).current
  const popRef = useRef<HTMLDivElement | null>(null)
  const drop = useRef<Droplet | null>(null)
  const closing = useRef(false)
  // 关:有液滴就倒放,放完再卸;动作(私聊、去资料页)要立刻发生,先发动作再关,不等动画
  const dismiss = (): void => {
    const d = drop.current
    if (!d) { onClose(); return }
    if (closing.current) return
    closing.current = true
    void d.retract().then(() => { if (drop.current === d) onClose() })
  }
  // 动作:返回 false = 没办成(如输入框拒收 @),卡留着
  const act = (fn: () => void | boolean) => () => { if (fn() !== false) dismiss() }
  const dismissRef = useRef(dismiss); dismissRef.current = dismiss

  const closeRef = useRef(onClose); closeRef.current = onClose
  useEffect(() => {
    const me = { close: () => closeRef.current() }
    const before = live
    live = me
    before?.close()
    return () => { if (live === me) live = null }
  }, [])
  // 锚点被整个摘走(那条消息、联系人条、整个视图没了):测量那条路只在锚点所在的列还在时才报得出来,手机抽屉没有测量。
  useEffect(() => {
    if (!anchor.isConnected) return
    const mo = new MutationObserver(() => { if (!anchor.isConnected) { mo.disconnect(); closeRef.current() } })
    for (let root: Node | undefined = anchor.getRootNode(); root; root = (root as ShadowRoot).host?.getRootNode()) mo.observe(root, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [anchor])

  useImperativeHandle(control, () => ({ dismiss: () => dismissRef.current() }), [])

  useLayoutEffect(() => {
    const el = popRef.current
    if (!el) return
    // 键盘能接着操作:焦点进卡(role=dialog);Esc 收卡时还给入口
    el.focus({ preventScroll: true })
    if (sheet) return
    const src = anchor.isConnected ? anchor : null
    if (src) drop.current = openPanel(src, el)
    return () => { drop.current?.cancel(); drop.current = null; closing.current = false }
  }, [anchor, sheet])

  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const target = e.target instanceof Node ? e.target : null
      if (target && (popRef.current?.contains(target) || anchor.contains(target))) return // 再点头像:开卡的那一边自己收
      dismissRef.current()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      const inside = !!popRef.current?.contains(document.activeElement)
      dismissRef.current()
      if (inside && anchor.isConnected) anchor.focus({ preventScroll: true })
    }
    const onBlur = (): void => dismissRef.current()
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [anchor, sheet])

  // 卡跟着头像走(锚在东西上的浮层跟滚动,不一滚就收):对话滚动 / 流式输出自动滚到底时卡一起挪,
  // 头像滚出可见区卡就淡出(data-anchor-hidden),那条消息没了才收。头像那种:量出「头像右边(你自己:左边)8px、顶边上 4px」那条竖线,
  // gap 取负的头像高 —— useClampedMenu 的 y = 锚点底 + gap,正好落在头像顶边上 4px。
  const follow = useMemo(() => {
    if (sheet) return null
    const a = anchor
    // owner 取整条对话(不是那一行):整条消息被重绘 / 移除时 owner 还在,测量才走得到 'lost' 把卡收掉;
    // 拿消息行当 owner 时行一摘 read() 就早早返回 null,卡永远透明地挂着。
    const owner = a.closest<HTMLElement>('.t2-stream') || a.closest<HTMLElement>('.t2-asst, .t2-userwrap') || a
    const right = side === 'left'
    return createTextAnchor(owner, () => {
      if (!a.isConnected) return 'lost'
      const r = a.getBoundingClientRect()
      if (!r.width || !r.height) return null
      if (from === 'name') return { rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, clipEl: a }
      const x = right ? r.left - 8 : r.right + 8
      // 裁剪按消息那一行算,不按头像:makeClipper 连元素自己的 overflow 也算,.t2-avatar 是 overflow:hidden(圆图),
      // 拿它当 clipEl 时头像旁边那条竖线永远在框外 → 卡一出生就 data-anchor-hidden(透明、不吃指针)。
      return { rect: { left: right ? x - 1 : x, right: right ? x : x + 1, top: r.top - 4, bottom: r.bottom }, clipEl: a.parentElement ?? a }
    }, { onLost: () => dismissRef.current() })
  }, [anchor, from, side, sheet])
  useEffect(() => () => follow?.dispose(), [follow])
  const gap = useMemo(() => (from === 'name' ? 6 : -(anchor.getBoundingClientRect().height + 4)), [anchor, from])

  const body = children(act)

  if (sheet) {
    return createPortal(
      <ViewportLayer className="pc-sheet-scrim" onClick={dismiss}>
        <div className="pc-card pc-card--sheet" role="dialog" aria-modal="true" tabIndex={-1} aria-label={label} onClick={(e) => e.stopPropagation()} ref={(el) => { popRef.current = el; if (el) elRef?.(el) }}>
          <div className="pc-grip" />
          {body}
        </div>
      </ViewportLayer>,
      document.body,
    )
  }
  // 贴着点的那个东西开:头像在左(助手)往右开、在右(你自己)往左开 —— 只夹不翻(卡在头像旁边,往上挪也盖不住头像);
  // 名字条往下开,下面放不下就翻到名字条上面(只夹会把卡推上来盖住刚点的名字条)。
  // x / y 只是第一帧(锚点量不出来时)的兜底,之后都按 follow 现量。
  const r = anchor.getBoundingClientRect()
  const right = side === 'left'
  return createPortal(
    <OverlayAt className="pc-card" role="dialog" aria-label={label} x={right ? r.left - 8 : r.right + 8} y={r.top - 4}
      anchor={follow} gap={gap} flip={from === 'name'} alignEnd={right} margin={8}
      innerRef={(el) => { popRef.current = el; if (el) { el.tabIndex = -1; elRef?.(el) } }}>
      {body}
    </OverlayAt>,
    document.body,
  )
}

export function CardHero({ portrait, corner, name, chip, handle, state, more, big = true }: { portrait: React.ReactNode; corner?: React.ReactNode; name: string; chip?: React.ReactNode; handle?: React.ReactNode; state?: React.ReactNode; more?: React.ReactNode; big?: boolean }) {
  const face = <span className={`pc-portrait${big ? '' : ' pc-portrait--sm'}`}>{portrait}</span>
  return <div className="pc-hero">
    {withCorner(face, corner)}
    <div className="pc-id">
      <div className="pc-name"><span className="pc-name-tx">{name}</span>{chip}</div>
      {handle && <div className="pc-handle">{handle}</div>}
      {state}
    </div>
    {more}
  </div>
}

export const CardChip = ({ children }: { children: React.ReactNode }) => <span className="pc-chip">{children}</span>

export function CardRows({ rows }: { rows: Array<{ label: string; value: React.ReactNode; key: string }> }) {
  if (!rows.length) return null
  return <dl className="pc-rows">{rows.map((r) => <div className="pc-row" key={r.key} data-row={r.key}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>
}

export function CardActs({ items }: { items: Array<{ id: string; icon: React.ReactNode; label: string; run?: () => void; disabled?: boolean; title?: string }> }) {
  if (!items.length) return null
  return <div className="pc-acts" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>
    {items.map((it) => <button key={it.id} type="button" data-act={it.id} disabled={it.disabled} title={it.title} onClick={it.run}>{it.icon}<span>{it.label}</span></button>)}
  </div>
}
