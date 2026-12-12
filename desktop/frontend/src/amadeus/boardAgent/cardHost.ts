/**
 * Host half of the chat's whiteboard card. views/chat2/BoardCards.tsx is Tangu UI, whose set of host modules may only
 * grow with a reason (check:tanguboundary); this module is its one dependency for everything board-side: the board as it
 * is now (drawingStore), its thumbnail (Xuan, loaded lazily), the undo journal and the theme.
 */
import { useEffect, useMemo } from 'react'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { boardRevision } from '../../../../../tangu-agent/src/contracts/board'
import { useDrawStore } from '../store/drawingStore'
import { useVisualTheme } from '../../stores/themeStore'
import { turnSceneAt } from './turnScenes'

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

/** Which picture a card shows: `turn` = the board as this card's turn left it (the board is still at that revision, or
 *  this session remembered the scene: turnScenes.ts); `now` = the board as it is now, which differs (or may differ)
 *  from that turn: after a reload, or a board_create-only card (no revision to compare). */
export type CardSceneState = 'turn' | 'now'

/** The scene for a card whose last write produced `revision` (undefined: board_create only). */
export function useCardScene(path: string, revision: string | undefined, visible: boolean): { scene: BoardScene | null; state: CardSceneState; gone: boolean } {
  const { scene: live, gone } = useBoardScene(path, visible)
  return useMemo(() => {
    if (!revision) return { scene: live, state: 'now' as const, gone }
    if (live && boardRevision(live.elements) === revision) return { scene: live, state: 'turn' as const, gone }
    const then = turnSceneAt(path, revision)
    return then ? { scene: then, state: 'turn' as const, gone } : { scene: live, state: 'now' as const, gone }
  }, [live, gone, path, revision])
}

export interface BoardThumb {
  url: string
  /** Pixel size of the picture (its aspect ratio sizes the card's thumbnail box). */
  width: number
  height: number
  /** The picture's background (its top-left pixel), painted behind it where the box is wider / taller than the picture. */
  paper?: string
}

/** Paper colour of a rendered thumbnail: its top-left pixel (Xuan exports with a background and padding). */
async function paperOf(url: string): Promise<string | undefined> {
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement('canvas')
    c.width = c.height = 1
    const g = c.getContext('2d', { willReadFrequently: true })
    if (!g) return undefined
    g.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1)
    const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data
    return a ? `rgb(${r} ${gr} ${b})` : undefined
  } catch {
    return undefined
  }
}

/** Picture of a scene whose longest side is at most `maxSize` device px (size it from the box × devicePixelRatio).
 *  Xuan's agent core renders a PNG; builds without it (npm 0.1.0) draw an SVG. Loads the engine. */
export async function renderBoardThumb(scene: BoardScene, theme: 'light' | 'dark', maxSize = 960): Promise<BoardThumb | null> {
  const { loadXuan } = await import('../blocks/excalidraw/xuanRuntime')
  const r = await loadXuan()
  if (r.agent?.version === 1) {
    const out = await r.agent.render(scene, { maxSize, theme })
    return out ? { url: out.dataUrl, width: out.width, height: out.height, paper: await paperOf(out.dataUrl) } : null
  }
  const out = await r.pluginBoardToSvg({ elements: (scene.elements ?? []).filter((e) => !e.isDeleted), files: (scene.files ?? {}) as Record<string, unknown> }, { theme, padding: 16 })
  if (!out) return null
  const box = out.svg.viewBox?.baseVal
  return {
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(out.svg))}`,
    width: box?.width || 4,
    height: box?.height || 3,
  }
}
