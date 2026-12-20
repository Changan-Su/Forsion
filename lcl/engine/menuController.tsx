import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { nestedPanelPlacement, OverlayAt, visibleMenuRect, zoomOf } from './menuAnchor'

/** Only traverse the current page. Search fields retain their native editing keys. */
export function moveMenuFocus(e: React.KeyboardEvent<HTMLElement>): boolean {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false
  const key = e.key
  const input = e.target instanceof Element && e.target.matches('input,textarea,[contenteditable=true]')
  if (input && key !== 'ArrowDown' && key !== 'ArrowUp') return false
  const prefix = key.length === 1 && !!key.trim()
  if (!prefix && !['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(key)) return false
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
  const i = rows.indexOf(document.activeElement as HTMLButtonElement)
  const next = prefix ? [...rows.slice(i + 1), ...rows.slice(0, i + 1)].find(row =>
    (row.getAttribute('aria-label') || row.textContent || '').trim().toLocaleLowerCase().startsWith(key.toLocaleLowerCase()))
    : key === 'Home' ? rows[0] : key === 'End' ? rows[rows.length - 1]
    : key === 'ArrowUp' ? rows[i <= 0 ? rows.length - 1 : i - 1] : rows[(i + 1) % rows.length]
  if (!next) return false
  e.preventDefault()
  e.stopPropagation()
  e.currentTarget.setAttribute('data-kbd', '')
  next.focus({ preventScroll: true })
  next.scrollIntoView?.({ block: 'nearest' })
  return true
}

export function inMenu(root: HTMLElement | null, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !root) return false
  if (root.contains(target)) return true
  let branch = target.closest('[data-menu-branch]')
  const seen = new Set<Element>()
  while (branch && !seen.has(branch)) {
    seen.add(branch)
    const trigger = Array.from(document.querySelectorAll('button[aria-controls]')).find(el => el.getAttribute('aria-controls') === branch?.id)
    if (!trigger) break
    if (root.contains(trigger)) return true
    branch = trigger.closest('[data-menu-branch]')
  }
  return false
}

/** Shared menu branch. A portal escapes the parent's clipping and backdrop filter. */
export function MenuBranch({ label, icon, disabled, title, act, children }: {
  label: string; icon?: React.ReactNode; disabled?: boolean; title?: string; act?: string; children: React.ReactNode
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusChild = useRef(false)
  const [pos, setPos] = useState<{ x: number; y: number; left?: boolean; stacked?: boolean; zIndex: number }>()
  const clear = () => clearTimeout(timer.current)
  const hide = (restore = false) => {
    clear()
    setPos(undefined)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  const open = (focus: boolean) => {
    clear()
    const button = trigger.current
    if (!button || disabled) return
    if (pane.current) {
      if (focus) pane.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      return
    }
    focusChild.current = focus
    button.focus({ preventScroll: true })
    const parent = button.closest<HTMLElement>('.ctx-menu') ?? button
    const r = parent.getBoundingClientRect()
    const zIndex = (Number(getComputedStyle(parent).zIndex) || 1100) + 1
    setPos({ x: r.right, y: button.getBoundingClientRect().top, zIndex })
  }
  useLayoutEffect(() => {
    const el = pane.current, button = trigger.current
    if (!el || !button || !pos) return
    const r = (button.closest('.ctx-menu') ?? button).getBoundingClientRect()
    const view = visibleMenuRect()
    const side = nestedPanelPlacement(r.left, r.right, el.offsetWidth, view.left, view.right, zoomOf(el), 0)
    setPos({ ...pos, x: side === 'right' ? r.right : r.left, left: side === 'left', stacked: side === 'stacked' })
    if (focusChild.current) el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [!!pos])
  useEffect(() => {
    if (!pos) return clear
    const away = (e: Event) => {
      if (e.target instanceof Node && (inMenu(pane.current, e.target) || trigger.current?.contains(e.target))) return
      hide()
    }
    const leave = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.ctx-menu button')) return
      away(e)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'ArrowLeft') {
        if (e.defaultPrevented || pane.current?.querySelector('button[aria-expanded=true]')) return
        e.preventDefault()
        e.stopPropagation()
        hide(true)
      }
    }
    window.addEventListener('keydown', key, true)
    document.addEventListener('focusin', away)
    document.addEventListener('pointermove', leave, true)
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', away)
    return () => {
      clear()
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('focusin', away)
      document.removeEventListener('pointermove', leave, true)
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', away)
    }
  }, [!!pos])
  return <>
    <button type="button" ref={trigger} className="ctx-item" data-act={act} role="menuitem" title={title}
      aria-haspopup="menu" aria-expanded={!!pos} aria-controls={pos ? id : undefined} disabled={disabled}
      onPointerEnter={e => { if (e.pointerType === 'mouse') { clear(); timer.current = setTimeout(() => open(false), 180) } }}
      onPointerLeave={clear} onClick={e => { e.stopPropagation(); open(true) }}
      onKeyDown={e => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); open(true) } }}>
      {icon}{label}<ChevronRight size={13} className="ctx-check" aria-hidden />
    </button>
    {pos && createPortal(<OverlayAt x={pos.x} y={pos.y} alignEnd={pos.left} flip={false}
      style={{ zIndex: pos.zIndex }} innerRef={el => { pane.current = el }} id={id} data-menu-branch=""
      role="menu" aria-label={label} data-kbd="" className={trigger.current?.closest('.rb-menu') ? 'ctx-menu rb-menu' : 'ctx-menu'} onPointerDown={e => e.stopPropagation()}
      onMouseMove={e => {
        e.stopPropagation()
        e.currentTarget.removeAttribute('data-kbd')
        const row = (e.target as Element).closest('button')
        if (row && !row.disabled && row !== document.activeElement) row.focus({ preventScroll: true })
      }} onClick={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key !== 'Tab') { moveMenuFocus(e); e.stopPropagation() } }}>
      {pos.stacked && <button type="button" role="menuitem" onClick={() => hide(true)}><ChevronLeft size={13} />{label}</button>}
      {children}
    </OverlayAt>, document.body)}
  </>
}

let owner: { close(): void } | undefined
export function claimMenuSession(close: () => void): () => void {
  const previous = owner
  const next = { close }
  owner = next
  try { previous?.close() } catch (error) { console.error('[menu] dismiss failed', error) }
  return () => { if (owner === next) owner = undefined }
}
export function useMenuSession(open: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useLayoutEffect(() => {
    if (open) return claimMenuSession(() => latest.current())
  }, [open])
}
