/** 选区自己的小状态:放在组件树外面,选区变化时只有选区层、行首勾选和底部浮条重画,格子不动。 */
import { useCallback, useSyncExternalStore } from 'react'
import type { GridSel } from './gridSelection'
import { NOTHING, type Painted } from './gridPaint'

export interface GridState { sel: GridSel | null; checked: ReadonlySet<string>; painted: Painted }
export interface GridStore {
  get(): GridState
  select(sel: GridSel | null): void
  paint(p: Painted): void
  subscribe(l: () => void): () => void
  /** 只在这一行勾上、取消时叫:行有几千个,拖选的每一帧不该把它们都叫一遍。 */
  subscribeRow(key: string, l: () => void): () => void
}

const NONE: ReadonlySet<string> = new Set()
export function createGridStore(): GridStore {
  let state: GridState = { sel: null, checked: NONE, painted: NOTHING }
  const listeners = new Set<() => void>(), rows = new Map<string, Set<() => void>>()
  const set = (next: GridState): void => {
    const was = state.checked
    state = next
    listeners.forEach((l) => l())
    if (was === next.checked) return
    for (const key of was) if (!next.checked.has(key)) rows.get(key)?.forEach((l) => l())
    for (const key of next.checked) if (!was.has(key)) rows.get(key)?.forEach((l) => l())
  }
  return {
    get: () => state,
    select: (sel) => { if (sel !== state.sel) set({ ...state, sel, checked: sel?.kind === 'rows' ? new Set(sel.keys) : NONE }) },
    paint: (painted) => { if (JSON.stringify(painted) !== JSON.stringify(state.painted)) set({ ...state, painted }) },
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    subscribeRow: (key, l) => {
      const at = rows.get(key) ?? new Set()
      rows.set(key, at); at.add(l)
      return () => { at.delete(l); if (!at.size && rows.get(key) === at) rows.delete(key) }
    },
  }
}
export const useGrid = <T,>(store: GridStore, pick: (s: GridState) => T): T => useSyncExternalStore(store.subscribe, () => pick(store.get()))
export const useChecked = (store: GridStore, key: string): boolean =>
  useSyncExternalStore(useCallback((l) => store.subscribeRow(key, l), [store, key]), () => store.get().checked.has(key))
