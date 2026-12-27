/** 选区自己的小状态:放在组件树外面,选区变化时只有选区层、行首勾选和底部浮条重画,格子不动。 */
import { useSyncExternalStore } from 'react'
import type { GridSel } from './gridSelection'
import { NOTHING, type Painted } from './gridPaint'

export interface GridState { sel: GridSel | null; checked: ReadonlySet<string>; painted: Painted }
export interface GridStore { get(): GridState; select(sel: GridSel | null): void; paint(p: Painted): void; subscribe(l: () => void): () => void }

const NONE: ReadonlySet<string> = new Set()
export function createGridStore(): GridStore {
  let state: GridState = { sel: null, checked: NONE, painted: NOTHING }
  const listeners = new Set<() => void>()
  const set = (next: GridState): void => { state = next; listeners.forEach((l) => l()) }
  return {
    get: () => state,
    select: (sel) => { if (sel !== state.sel) set({ ...state, sel, checked: sel?.kind === 'rows' ? new Set(sel.keys) : NONE }) },
    paint: (painted) => { if (JSON.stringify(painted) !== JSON.stringify(state.painted)) set({ ...state, painted }) },
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
  }
}
export const useGrid = <T,>(store: GridStore, pick: (s: GridState) => T): T => useSyncExternalStore(store.subscribe, () => pick(store.get()))
