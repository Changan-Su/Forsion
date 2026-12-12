/**
 * Host half of the chat's whiteboard card. views/chat2/BoardCards.tsx is Tangu UI, whose set of host modules may only
 * grow with a reason (check:tanguboundary); this module is its one dependency for everything board-side: the board as it
 * is now (drawingStore), its thumbnail (Xuan, loaded lazily), the undo journal and the theme.
 */
import { useEffect } from 'react'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { useDrawStore } from '../store/drawingStore'
import { useVisualTheme } from '../../stores/themeStore'

export { findBoardJournal, journalVersion, subscribeJournal, undoAgentRun } from './journal'
export type { BoardJournal, UndoOutcome, UndoResult } from './journal'

export type BoardScene = SceneLike

/** The board as it is now (follows every save / agent write / external change). Loads it into drawingStore once
 *  `visible`; `gone` = no such board in this vault. */
export function useBoardScene(path: string, visible: boolean): { scene: BoardScene | null; gone: boolean } {
  const entry = useDrawStore((s) => s.entries[path])
  useEffect(() => {
    if (visible) void useDrawStore.getState().load(path, path)
  }, [visible, path])
  return { scene: entry?.status === 'ok' ? entry.scene : null, gone: entry?.status === 'missing' }
}

export const useBoardTheme = (): 'light' | 'dark' => (useVisualTheme((s) => s.mode) === 'dark' ? 'dark' : 'light')

/** Small picture of a scene: Xuan's agent core renders a PNG; builds without it (npm 0.1.0) draw an SVG. Loads the engine. */
export async function renderBoardThumb(scene: BoardScene, theme: 'light' | 'dark'): Promise<string | null> {
  const { loadXuan } = await import('../blocks/excalidraw/xuanRuntime')
  const r = await loadXuan()
  if (r.agent?.version === 1) return (await r.agent.render(scene, { maxSize: 480, theme }))?.dataUrl ?? null
  const out = await r.pluginBoardToSvg({ elements: (scene.elements ?? []).filter((e) => !e.isDeleted), files: (scene.files ?? {}) as Record<string, unknown> }, { theme, padding: 16 })
  return out ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(out.svg))}` : null
}
