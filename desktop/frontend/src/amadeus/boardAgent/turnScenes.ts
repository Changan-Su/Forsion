/**
 * The board as each agent write left it, by (vault, path, revision): the chat card's thumbnail shows that turn's
 * drawing, not whatever the board has become since (an undo, a later turn, the user's own edits).
 * Recorded by exec.ts after a confirmed board_edit write. Memory only, newest TURN_SCENES_MAX entries within a size
 * budget: after a reload the card falls back to the board as it is now, marked as such (cardHost.useCardScene).
 * Kept as a scene, not a picture, so a theme switch can redraw it.
 */
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { usePageStore } from '../store/pageStore'

export const TURN_SCENES_MAX = 24
/** Rough chars (elements JSON-ish + image data URLs) kept for all entries together. */
export const TURN_SCENES_BUDGET = 24_000_000

const scenes = new Map<string, { scene: SceneLike; size: number }>()
let total = 0

const keyOf = (path: string, revision: string): string => `${usePageStore.getState().vaultRoot ?? ''}\n${path}\n${revision}`

function sizeOf(scene: SceneLike): number {
  let n = (scene.elements?.length ?? 0) * 600
  for (const f of Object.values(scene.files ?? {})) {
    const url = (f as { dataURL?: unknown } | null)?.dataURL
    n += typeof url === 'string' ? url.length : 0
  }
  return n
}

export function rememberTurnScene(path: string, revision: string, scene: SceneLike): void {
  const key = keyOf(path, revision)
  const size = sizeOf(scene)
  const old = scenes.get(key)
  if (old) { scenes.delete(key); total -= old.size }
  if (size > TURN_SCENES_BUDGET) return
  scenes.set(key, { scene, size })
  total += size
  for (const [k, v] of scenes) {
    if (scenes.size <= TURN_SCENES_MAX && total <= TURN_SCENES_BUDGET) break
    scenes.delete(k)
    total -= v.size
  }
}

export function turnSceneAt(path: string, revision: string): SceneLike | null {
  return scenes.get(keyOf(path, revision))?.scene ?? null
}

/** Tests only. */
export function clearTurnScenes(): void {
  scenes.clear()
  total = 0
}
