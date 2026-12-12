/** Host-drawn whiteboard shell (plan B + D). The published Xuan 0.1.0 types do not have these props yet, so the host keeps
 *  its own copy of the contract. An older Xuan ignores both props: no handle arrives, the host draws no head row, and the
 *  canvas keeps its own menu button (that is the negative control). */
import { useSyncExternalStore } from 'react'
import { activeMainPanel, useWorkspace } from '@lcl/engine'
import type { CanvasProps } from '@forsion/xuan/canvas'

export interface BoardShell {
  /** Open / close the canvas main menu under `anchor` (the head row's More button). */
  toggleMenu(anchor: HTMLElement): void
  /** Container for the full property panel in the right panel; null = folded away. */
  setPropsHost(el: HTMLElement | null): void
  /** Mount this canvas's library into `el` (the right panel tab). Returns the unmount. */
  mountLibrary(el: HTMLElement): () => void
}

export interface ShellProps {
  /** Given: the canvas hides its own menu and library buttons and registers a handle. Returns the unregister. */
  registerShell?: (shell: BoardShell) => () => void
  /** The selection bar's More: ask the host to open the full properties in the right panel. */
  onRequestProps?: () => void
}

export type ShellCanvasProps = CanvasProps & ShellProps

// ── Which whiteboard the right panel's Library tab follows ──
// leafId → shell. Ordered by last focus / registration: the newest entry wins when the workspace cannot say which main tab is in front
// (harness, a detached window, the moment between two tabs).
type Entry = { leafId: string; shell: BoardShell; at: number }
let entries: Entry[] = []
let tick = 0
const listeners = new Set<() => void>()
const emit = (): void => { for (const fn of listeners) fn() }

export function registerBoardShell(leafId: string, shell: BoardShell): () => void {
  const entry: Entry = { leafId, shell, at: ++tick }
  entries = [...entries.filter((e) => e.leafId !== leafId), entry]
  emit()
  return () => {
    if (!entries.includes(entry)) return
    entries = entries.filter((e) => e !== entry)
    emit()
  }
}

/** The person worked in this whiteboard (pointer down / focus): it becomes the newest. */
export function touchBoardShell(leafId: string): void {
  const hit = entries.find((e) => e.leafId === leafId)
  if (!hit || hit.at === tick) return
  hit.at = ++tick
  entries = [...entries]
  emit()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** The shell of the whiteboard in front of the main area; else the most recently used one; else null. */
export function frontBoardShell(): { leafId: string; shell: BoardShell } | null {
  if (!entries.length) return null
  const api = useWorkspace.getState().api
  const main = api ? activeMainPanel(api) : null
  const front = main ? entries.find((e) => e.leafId === main.id) : undefined
  if (front) return front
  // A main area that shows something else (a note in front): no whiteboard is in front.
  if (main && api) return null
  return entries.reduce((a, b) => (b.at > a.at ? b : a))
}

export function useFrontBoardShell(): { leafId: string; shell: BoardShell } | null {
  useWorkspace((s) => s.mainTabs) // the front main tab changed → recompute
  useSyncExternalStore(subscribe, () => entries)
  return frontBoardShell()
}
