/** Web rows of a `.ctx-menu` built from the same `SheetMenuItem` data the Android native sheet gets
 *  (lcl nativeSheetMenu): one item list per menu, two renders. The DOM matches the hand-written menus it
 *  replaced — `<button>{icon} {label}</button>`, `.danger`, `data-act` — so styles and harnesses hold. */
import React, { useLayoutEffect, useRef } from 'react'
import { openMenu, type SheetMenu, type SheetMenuItem, type SheetMenuSection } from '@lcl/engine'

export function CtxMenuButtons({ items }: { items: readonly SheetMenuItem[] }): React.ReactElement {
  return (
    <>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className={it.danger ? 'danger' : undefined}
          data-act={it.act}
          role={it.checked !== undefined ? 'menuitemradio' : undefined}
          aria-checked={it.checked}
          disabled={it.disabled}
          onClick={it.run}
        >
          {it.icon} {it.label}
        </button>
      ))}
    </>
  )
}

/** Explicit groups preserve the order of capability-specific commands within each section. */
export function businessSections(items: SheetMenuItem[], ...groups: string[][]): SheetMenuSection[] {
  const sections: SheetMenuSection[] = groups.map(() => ({ items: [] }))
  const rest: SheetMenuSection = { items: [] }
  const destructive: SheetMenuSection = { items: [] }
  for (const item of items) {
    const section = item.danger ? destructive : sections[groups.findIndex(ids => ids.includes(item.id))] ?? rest
    section.items.push(item)
  }
  return [...sections, rest, destructive].filter(s => s.items.length)
}

/** The owner keeps the target. The controller owns focus, native presentation and dismissal.
 * Invalidate a snapshot when its commands, labels or capabilities change while it is visible. */
export function useBusinessMenu(at: { x: number; y: number } | null, menu: SheetMenu | null, close: () => void): void {
  const active = useRef<{ at: typeof at; signature: string; dismiss: () => void } | null>(null)
  useLayoutEffect(() => {
    const signature = JSON.stringify(menu, (key, value) => key === 'icon' || key === 'run' ? undefined : value)
    const prev = active.current
    if (prev && prev.at === at && prev.signature === signature) return
    active.current = null
    prev?.dismiss()
    if (!at) return
    if (prev?.at === at || !menu?.sections.some(s => s.items.length)) { close(); return }
    const dismiss = openMenu({ x: at.x, y: at.y, menu, onClose: () => {
      if (active.current?.at === at) { active.current = null; close() }
    } })
    active.current = { at, signature, dismiss }
  })
  useLayoutEffect(() => () => {
    const prev = active.current
    active.current = null
    prev?.dismiss()
  }, [])
}

/** Let the same contextmenu listener resolve selection and the pointer target. */
export function menuKey(e: React.KeyboardEvent<HTMLElement>): void {
  if (e.defaultPrevented || e.nativeEvent.isComposing || (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10'))) return
  if ((e.target as Element).closest('input, textarea, [contenteditable="true"]')) return
  const el = e.currentTarget
  const rect = el.getBoundingClientRect()
  const dispatched = el.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: rect.left + 16, clientY: rect.bottom,
  }))
  if (!dispatched) { e.preventDefault(); e.stopPropagation() }
}

export function keepNativeMenu(e: React.MouseEvent): boolean {
  return e.defaultPrevented || !!(e.target as Element).closest('input, textarea, [contenteditable="true"]') || window.getSelection()?.isCollapsed === false
}
