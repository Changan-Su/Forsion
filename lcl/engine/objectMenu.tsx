/**
 * 共用菜单渲染器 + 对象菜单的接入口(正典:仓根 docs/ToBeImproved/LCL对象动作统一方案_2026-11-07 §3.6 / §3.9)。
 *
 * 一份 `SheetMenu`(nativeSheetMenu 的条目模型)两种画法:装了 Android 原生半屏就走原生,否则画 `.ctx-menu`。
 * 一次只开一个菜单,画在自己的一个 React 根里(document.body 下 `[data-lcl-menu-host]`),所以任何界面(React 或
 * 纯 DOM、插件自己画的行)都能弹,不用在自己的树里留位置。
 *
 * 行为照笔记树的 TreeMenu(走查续六 6.9):`role="menu"`,打开时焦点进第一项,↑↓ / Home / End 走,Esc 关并把
 * 焦点还给发起处;按下菜单外面、在别处右键、窗口失焦都关。条目的标签是裸文本节点(台架按 `button:text-is(…)` 认行)。
 * 点了先关菜单再执行(执行里弹对话框时菜单已经收了)。
 */
import React, { useEffect, useMemo, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Check } from 'lucide-react'
import { rectAnchor } from './textAnchor'
import { OverlayAt } from './menuAnchor'
import { nativeSheetPresenter } from './nativeSheet'
import { MenuBranch, claimMenuSession, useMenuSession, moveMenuFocus, inMenu } from './menuController'
import { pickSheetItem, runNativeSheetMenu, type SheetMenu, type SheetMenuSection } from './nativeSheetMenu'
import { buildObjectMenu, menuHasItems, type ObjectMenuRequest, type ObjectRef, type Place } from './objects'

export interface MenuAt {
  x: number
  y: number
  /** 发起菜单的那层本身是浮层(Ribbon 收纳夹浮层)时,菜单要压在它上面。缺省用 `.ctx-menu` 的层级。 */
  zIndex?: number
  /** Esc 关菜单后焦点还给谁;缺省 = 打开时的焦点。 */
  returnFocus?: Element | null
  /** 额外的 class(给台架 / 个别样式认)。 */
  className?: string
  /** 从一个按钮弹出:菜单贴着它走(滚动、窗口变化都跟),下面放不下翻到上面;x / y 不再用。按它自己不算「点在外面」。 */
  trigger?: HTMLElement
  /** 和 trigger 对齐哪一边。缺省 end(「⋯」往左展开);start = 左缘对齐(药丸、下拉)。 */
  align?: 'start' | 'end'
  /** 先往哪边开,那边放不下翻到另一边。缺省 below;贴着输入框的按钮用 above,免得菜单盖住输入框。 */
  prefer?: 'below' | 'above'
}

export function MenuSurface({ menu, x, y, zIndex, returnFocus, className, onClose, trigger, align = 'end', prefer, managed }: MenuAt & { managed?: boolean; menu: SheetMenu; onClose: () => void }): React.ReactElement {
  useMenuSession(!managed, onClose)
  const ref = useRef<HTMLDivElement | null>(null)
  const anchor = useMemo(() => trigger ? rectAnchor(trigger, () => trigger.getBoundingClientRect()) : null, [trigger])
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const active = document.activeElement
    const back = returnFocus instanceof HTMLElement
      ? returnFocus.closest<HTMLElement>('button, [tabindex]') ?? returnFocus
      : active instanceof HTMLElement && active !== document.body ? active : null
    const root = ref.current
    // 长到要滚的菜单从选中的那项开始,不然打开时看不到现在选的是哪个
    const chosen = root && root.scrollHeight > root.clientHeight + 1 ? root.querySelector<HTMLButtonElement>('button[aria-checked="true"]:not(:disabled)') : null
    if (root && chosen) root.scrollTop = chosen.offsetTop - (root.clientHeight - chosen.offsetHeight) / 2
    const first = chosen ?? root?.querySelector<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)')
    first?.focus({ preventScroll: true })
    const outside = (t: EventTarget | null): boolean => !inMenu(ref.current, t)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
      if (back?.isConnected) back.focus({ preventScroll: true })
    }
    const onDown = (e: PointerEvent): void => { if (outside(e.target) && !(e.target instanceof Node && trigger?.contains(e.target))) close.current() }
    const onCtx = (e: MouseEvent): void => { if (outside(e.target)) close.current(); else e.preventDefault() }
    const onBlur = (): void => close.current()
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('contextmenu', onCtx, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('contextmenu', onCtx, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [returnFocus, trigger])
  return (
    <OverlayAt
      className={className ? `ctx-menu ${className}` : 'ctx-menu'}
      role="menu"
      aria-label={menu.title}
      x={x}
      y={y}
      anchor={anchor}
      gap={4}
      prefer={prefer}
      alignEnd={!!trigger && align === 'end'}
      style={zIndex != null ? { zIndex } : undefined}
      innerRef={(el) => { ref.current = el }}
      data-kbd=""
      data-lcl-menu=""
      onKeyDown={moveMenuFocus}
      onClick={e => e.stopPropagation()}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseMove={(e) => {
        e.currentTarget.removeAttribute('data-kbd')
        const b = (e.target as Element).closest('button')
        if (b && !b.disabled && b !== document.activeElement && e.currentTarget.contains(b)) b.focus({ preventScroll: true })
      }}
    >
      <MenuRows menu={menu} onPick={() => close.current()} />
    </OverlayAt>
  )
}

/** 一份 `SheetMenu` 画成 `.ctx-menu` 里的行(分节之间画分隔线)。`MenuSurface` 用它;自己有特殊行的菜单(笔记「⋯」的排版行)
 *  把对象那几项也经它画,接在自己的行后面(`leadingSeparator`)。点了先 `onPick`(关菜单)再执行。 */
export function MenuRows({ menu, onPick, leadingSeparator }: { menu: SheetMenu; onPick: () => void; leadingSeparator?: boolean }): React.ReactElement {
  return (
    <>
      {menu.sections.filter((s) => s.items.length).map((s, si) => (
        <React.Fragment key={si}>
          {(si > 0 || leadingSeparator) && <div className="ctx-separator" role="separator" />}
          {s.title && <div className="ctx-head">{s.title}</div>}
          {s.items.map((it) => it.children?.some(group => group.items.length) ? (
            <MenuBranch key={it.id} label={it.label} icon={it.icon} act={it.act ?? it.id} disabled={it.disabled} title={it.detail}>
              <MenuRows menu={{ sections: it.children }} onPick={onPick} />
            </MenuBranch>
          ) : (
            <button
              key={it.id}
              type="button"
              role={it.checked !== undefined ? 'menuitemradio' : 'menuitem'}
              aria-checked={it.checked}
              className={it.danger ? 'danger' : undefined}
              disabled={it.disabled || (!it.run && !it.prepare)}
              title={it.detail}
              data-act={it.act ?? it.id}
              onClick={() => pickSheetItem(it, onPick)}
            >
              {it.icon}{it.label}{it.checked ? <Check size={12} className="ctx-check" aria-hidden="true" /> : null}{it.aside ? <span className="ctx-shortcut">{it.aside}</span> : null}
            </button>
          ))}
        </React.Fragment>
      ))}
    </>
  )
}

// ─────────────────────────────── 单例宿主 ───────────────────────────────

let root: Root | null = null
let hostEl: HTMLElement | null = null
let seq = 0
let current: { id: number; onClose?: () => void; abort?: AbortController } | null = null

function ensureRoot(): Root {
  if (!root || !hostEl?.isConnected) {
    hostEl = document.createElement('div')
    hostEl.setAttribute('data-lcl-menu-host', '')
    hostEl.style.display = 'contents'
    document.body.appendChild(hostEl)
    root = createRoot(hostEl)
  }
  return root
}

function closeById(id: number): void {
  if (current?.id !== id) return
  const c = current
  current = null
  c.abort?.abort()
  root?.render(null)
  try { c.onClose?.() } catch (e) { console.error('[menu] onClose failed', e) }
}

export interface OpenMenuRequest extends MenuAt { menu: SheetMenu; onClose?: () => void }

/** 弹一个菜单(先关掉开着的那个)。没有条目就什么都不做。返回关闭函数。 */
export function openMenu(req: OpenMenuRequest): () => void {
  if (!menuHasItems(req.menu)) { closeMenu(); return () => {} }
  const id = ++seq
  closeMenu()
  if (seq !== id) { req.onClose?.(); return () => {} }
  let release = () => {}
  const onClose = () => { release(); req.onClose?.() }
  current = { id, onClose }
  release = claimMenuSession(() => closeById(id))
  if (current?.id !== id) { release(); return () => {} }
  const renderWeb = (): void => {
    ensureRoot().render(<MenuSurface managed key={id} {...req} onClose={() => closeById(id)} />)
  }
  if (nativeSheetPresenter()) {
    const abort = new AbortController()
    current = { id, onClose, abort }
    void runNativeSheetMenu(req.menu, {
      signal: abort.signal,
      onClose: () => { if (current?.id === id) { current = null; onClose() } },
    }).then((handled) => { if (!handled && current?.id === id && !abort.signal.aborted) renderWeb() })
  } else {
    current = { id, onClose }
    renderWeb()
  }
  return () => closeById(id)
}

export function closeMenu(): void { if (current) closeById(current.id) }
export function menuIsOpen(): boolean { return current != null }

/** 给一组对象弹菜单。没有任何可列的项 = 不弹、返回 false(调用方让事件照常冒泡)。 */
export function openObjectMenu(req: ObjectMenuRequest & MenuAt & { onClose?: () => void }): boolean {
  const menu = buildObjectMenu(req)
  if (!menuHasItems(menu)) return false
  openMenu({ ...req, menu })
  return true
}

// ─────────────────────────────── 接入 ───────────────────────────────

export interface ObjectMenuBinding {
  /** 右键的是谁;函数形式在右键那一刻现取(多选)。 */
  refs: ObjectRef[] | (() => ObjectRef[])
  place: Place
  /** 本处项,右键那一刻现取。 */
  placeSections?: () => SheetMenuSection[]
  zIndex?: number
  className?: string
}

/** contextmenu 处理函数:别人已经 preventDefault 的不管;没有可列的项不拦、事件照常冒泡(交给外层的区菜单)。 */
export function objectContextMenuHandler(get: () => ObjectMenuBinding): (e: MouseEvent | React.MouseEvent) => void {
  return (e) => {
    if (e.defaultPrevented) return
    const b = get()
    const refs = typeof b.refs === 'function' ? b.refs() : b.refs
    const opened = openObjectMenu({
      refs,
      place: b.place,
      placeSections: b.placeSections?.(),
      x: e.clientX,
      y: e.clientY,
      zIndex: b.zIndex,
      className: b.className,
      returnFocus: e.currentTarget instanceof Element ? e.currentTarget : null,
    })
    if (opened) { e.preventDefault(); e.stopPropagation() }
  }
}

/** React 接法:`<div onContextMenu={menu.onContextMenu}>`;「⋯」按钮用 `menu.openAt(el)`。回调稳定。 */
export function useObjectMenu(binding: ObjectMenuBinding): { onContextMenu: (e: React.MouseEvent) => void; openAt: (anchor: Element) => boolean } {
  const latest = useRef(binding)
  latest.current = binding
  const api = useRef<{ onContextMenu: (e: React.MouseEvent) => void; openAt: (anchor: Element) => boolean } | null>(null)
  if (!api.current) {
    api.current = {
      onContextMenu: objectContextMenuHandler(() => latest.current),
      openAt: (anchor) => {
        const b = latest.current
        const r = anchor.getBoundingClientRect()
        return openObjectMenu({
          refs: typeof b.refs === 'function' ? b.refs() : b.refs,
          place: b.place,
          placeSections: b.placeSections?.(),
          x: r.left,
          y: r.bottom + 4,
          zIndex: b.zIndex,
          className: b.className,
          returnFocus: anchor,
        })
      },
    }
  }
  return api.current
}

/** DOM 接法(非 React、插件自己画的行):返回解绑函数。 */
export function bindObject(el: Element, binding: ObjectMenuBinding | (() => ObjectMenuBinding)): () => void {
  const handler = objectContextMenuHandler(typeof binding === 'function' ? binding : () => binding)
  const h = handler as (e: Event) => void
  el.addEventListener('contextmenu', h)
  return () => el.removeEventListener('contextmenu', h)
}
