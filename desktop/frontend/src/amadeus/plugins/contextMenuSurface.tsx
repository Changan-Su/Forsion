/** `ctx.ui.contextMenu`(2026-10-18,主页插件化 S7):宿主样式的右键菜单 —— 和内置主页、Ribbon 一样的 `.ctx-menu`,
 *  按视口坐标落位、放不下自己翻面;限高(`.ctx-menu-scroll`),项多 / 窗口矮时自己滚。同一时刻只开一个;点菜单外、按 Esc、
 *  窗口失焦都会关,点了某一项也关 —— `keepOpen` 时不关(勾选清单连勾),插件改完状态用句柄的 `update(items)` 换一份行。
 *  走查续八 8.16(2026-10-26):行带图标 / 快捷键提示,分隔线、小节标题;锚在按钮下(`{ anchor, align }`);
 *  Android 上同一份数据走原生底部抽屉(lcl nativeSheetMenu,小节 = 抽屉的分组)。 */
import { createRoot } from 'react-dom/client'
import { Check } from 'lucide-react'
import { OverlayAt, claimMenuSession, moveMenuFocus, nativeSheetPresenter, runNativeSheetMenu, type SheetMenuSection } from '@lcl/engine'
import { pluginText } from './pluginText'
import { markPluginSurface } from './pluginSurfaces'
import { vocabIcon } from './pluginIcon'
import { addonMenuOpen } from './addons/host'
import './pluginParts.css'

export type PluginMenuEntry =
  | { kind: 'item'; label: unknown; run(): void; prepare?(): () => void; icon?: string; shortcut?: string; checked?: boolean; disabled?: boolean; danger?: boolean }
  | { kind: 'sep' }
  | { kind: 'head'; label: unknown }
export type PluginMenuAt = { x: number; y: number } | { anchor: HTMLElement; align?: 'start' | 'end'; side?: 'bottom' | 'top' }
/** `owner`:开菜单的插件 id —— 菜单记作它的表面(ctx.ui.capture / record:自己开的菜单盖在自己视图上不算「被挡」)。 */
export interface PluginMenuOptions { keepOpen?: boolean; owner?: string; point?: import('./addons/points').PointMenu }
/** 调用 = 关;`update` = 换一份行(关了之后是空操作)。 */
export type PluginMenuHandle = (() => void) & { update(items: readonly PluginMenuEntry[]): void }


/** 锚在元素上:菜单默认在元素下方 4px,`side: 'top'` 先试上方;放不下翻到另一侧。 */
/** 浮层挂哪:锚点在开着的模态对话框里 → 挂进那个 <dialog>(挂 body 会在顶层之下、还是 inert,点不到)。 */
export function overlayLayer(anchor?: Element | null): HTMLElement {
  return (anchor?.closest('dialog[open]') as HTMLElement | null) ?? document.body
}

export function anchorPoint(at: PluginMenuAt): { x: number; y: number; anchorTop?: number; prefer?: 'below' | 'above'; alignEnd?: boolean } {
  if (!('anchor' in at)) return at
  const r = at.anchor.getBoundingClientRect()
  return { x: at.align === 'end' ? r.right : r.left, y: r.bottom + 4, anchorTop: r.top - 4, prefer: at.side === 'top' ? 'above' : 'below', alignEnd: at.align === 'end' }
}

const Icon = ({ name }: { name?: string }) => {
  const G = vocabIcon(name)
  return G ? <G size={13} className="plugin-menu-ic" /> : <span className="plugin-menu-ic" aria-hidden />
}

/** 安卓原生抽屉:分隔与小节都切成分组(小节名 = 组标题)。 */
function toSheet(list: readonly PluginMenuEntry[], guard: (run: () => void) => void): SheetMenuSection[] {
  const out: SheetMenuSection[] = [{ items: [] }]
  list.forEach((it, i) => {
    if (it.kind === 'item') {
      const G = vocabIcon(it.icon)
      out[out.length - 1].items.push({ id: `i${i}`, label: pluginText(it.label), ...(G ? { icon: <G size={16} /> } : {}), ...(it.checked ? { checked: true } : {}),
        ...(it.danger ? { danger: true } : {}), ...(it.disabled ? { disabled: true } : {}), run: () => guard(() => it.run()),
        ...(it.prepare && { prepare: () => {
          const run = it.prepare!()
          return () => guard(run)
        } }) })
    } else out.push(it.kind === 'head' ? { title: pluginText(it.label), items: [] } : { items: [] })
  })
  return out.filter((s) => s.items.length)
}

export function openPluginContextMenu(
  at: PluginMenuAt, items: readonly PluginMenuEntry[], guard: (run: () => void) => void, onClosed?: () => void, opts: PluginMenuOptions = {},
): PluginMenuHandle {
  // 插件拓展「菜单加一项」:插件开的菜单在打开那一刻按挂接表加项、包住 update(addons/;关着 / 宿主自己开的原样打开)
  const point = opts.point
  const lifetime = new AbortController()
  const closed = () => {
    lifetime.abort()
    point?.close()
    onClosed?.()
  }
  return addonMenuOpen(opts.owner, items, (list) => openMenuNow(at, list, guard, closed, opts), point, lifetime.signal)
}

function openMenuNow(
  at: PluginMenuAt, items: readonly PluginMenuEntry[], guard: (run: () => void) => void, onClosed: (() => void) | undefined, opts: PluginMenuOptions,
): PluginMenuHandle {
  let menu: PluginMenuHandle | undefined
  let closed = false
  const release = claimMenuSession(() => {
    closed = true
    menu?.()
  })
  const finish = () => {
    release()
    onClosed?.()
  }
  if (closed) {
    finish()
    return Object.assign(() => {}, { update() {} })
  }
  menu = presentMenu(at, items, guard, finish, opts)
  return menu
}

function presentMenu(
  at: PluginMenuAt, items: readonly PluginMenuEntry[], guard: (run: () => void) => void, onClosed: () => void, opts: PluginMenuOptions,
): PluginMenuHandle {
  if (nativeSheetPresenter() && !opts.keepOpen) {
    const ctl = new AbortController()
    let fallback: PluginMenuHandle | undefined
    const close = (): void => {
      if (fallback) return fallback()
      if (ctl.signal.aborted) return
      ctl.abort()
      onClosed?.()
    }
    // The sheet has no in-place update. Retire its snapshot without closing the logical menu.
    const showWeb = (next: readonly PluginMenuEntry[]): void => {
      if (fallback) return fallback.update(next)
      if (ctl.signal.aborted) return
      ctl.abort()
      fallback = webMenu(at, next, guard, onClosed, opts)
    }
    void runNativeSheetMenu({ sections: toSheet(items, guard) }, { signal: ctl.signal, onClose: close })
      .then(shown => { if (!shown) showWeb(items) })
    return Object.assign(close, { update: showWeb })
  }
  return webMenu(at, items, guard, onClosed, opts)
}

function webMenu(at: PluginMenuAt, items: readonly PluginMenuEntry[], guard: (run: () => void) => void, onClosed: (() => void) | undefined, opts: PluginMenuOptions): PluginMenuHandle {
  const host = document.createElement('div')
  overlayLayer('anchor' in at ? at.anchor : document.elementFromPoint?.(at.x, at.y)).append(host)
  if (opts.owner) markPluginSurface(host, opts.owner)
  const root = createRoot(host)
  const trigger = 'anchor' in at ? at.anchor : document.activeElement
  let open = true
  const close = (): void => {
    if (!open) return
    open = false
    document.removeEventListener('pointerdown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', close)
    root.unmount()
    host.remove()
    onClosed?.()
  }
  const onDown = (e: PointerEvent): void => {
    if (e.target instanceof Node && host.contains(e.target)) return
    // 点的是锚点按钮本身:关掉就好,别让按钮的 click 紧接着再开一份(「再点一下收起」)
    if ('anchor' in at && e.target instanceof Node && at.anchor.contains(e.target)) {
      const eat = (c: Event): void => c.stopImmediatePropagation()
      at.anchor.addEventListener('click', eat, { capture: true, once: true })
      window.setTimeout(() => at.anchor.removeEventListener('click', eat, { capture: true }), 800) // 按下后拖走了没有 click:别吞下一次
    }
    close()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    close()
    if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) {
      trigger.focus({ preventScroll: true })
    }
  }
  document.addEventListener('pointerdown', onDown, true)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', close)
  const p = anchorPoint(at)
  let revision = 0
  const paint = (list: readonly PluginMenuEntry[]): void => {
    const version = ++revision
    const rows = list.filter((it): it is Extract<PluginMenuEntry, { kind: 'item' }> => it.kind === 'item')
    const firstEnabled = rows.find(row => !row.disabled)
    const anyIcon = rows.some((it) => vocabIcon(it.icon))
    const anyChecked = rows.some((it) => typeof it.checked === 'boolean')
    root.render(
      <OverlayAt className="ctx-menu ctx-menu-scroll plugin-menu" x={p.x} y={p.y} anchorTop={p.anchorTop} prefer={p.prefer} alignEnd={p.alignEnd}
        role="menu" onKeyDown={moveMenuFocus} onContextMenu={(e) => e.preventDefault()}>
        {list.map((it, i) => it.kind === 'sep' ? <div key={i} className="ctx-separator" role="separator" />
          : it.kind === 'head' ? <div key={i} className="ctx-head" role="presentation">{pluginText(it.label)}</div>
            : (
              <button key={i} type="button" role={typeof it.checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem'} aria-checked={typeof it.checked === 'boolean' ? it.checked : undefined}
                autoFocus={it === firstEnabled} className={it.danger ? 'danger' : undefined} disabled={it.disabled}
                onClick={() => {
                  if (!open || version !== revision || it.disabled) return
                  // Capture the selected row's subject before closing discards the menu.
                  const run = it.prepare ? it.prepare() : () => it.run()
                  if (!opts.keepOpen) close()
                  guard(run)
                }}>
                {anyIcon ? <Icon name={it.icon} /> : anyChecked ? <Check size={13} style={{ opacity: it.checked ? 1 : 0 }} /> : null}
                <span className="plugin-menu-label">{pluginText(it.label)}</span>
                {it.shortcut ? <kbd className="ctx-shortcut">{it.shortcut}</kbd> : null}
                {anyIcon && anyChecked ? <Check size={13} className="plugin-menu-check" style={{ opacity: it.checked ? 1 : 0 }} /> : null}
              </button>
            ))}
      </OverlayAt>,
    )
  }
  paint(items)
  return Object.assign(close, { update: (next: readonly PluginMenuEntry[]) => { if (open) paint(next) } })
}
