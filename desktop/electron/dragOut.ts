/**
 * Dragging real files out to other apps, the window's half, used by `startHostDrag` and `ctx.files.startDrag`.
 * The listeners are installed in the preload, before the page can be pressed. A release before the drag begins cancels it.
 * The main process half is `createDrags` in pluginFiles.ts; DragPrepared (shared/pluginFiles.ts) says why there are two steps.
 */
import type { DragPrepared, DragReply, DragRequest } from '../shared/pluginFiles'

export interface DragOutSteps { prepare(what: DragRequest): Promise<DragPrepared>; begin(ready: number): Promise<DragReply> }

/** The returned function belongs in a `dragstart`. `what` may still be on its way (files being copied first); null = nothing to drag after all. */
export function createDragOut(steps: DragOutSteps): (what: DragRequest | Promise<DragRequest | null>) => Promise<DragReply> {
  // The press that is down in this window, 0 = none. Numbered, so that the next press cannot carry on a drag the last one asked for.
  let press = 0
  let last = 0
  window.addEventListener('mousedown', (e) => { if (e.button === 0) press = ++last }, true)
  // After an ordinary HTML drag the page gets `dragend` and no `mouseup`.
  for (const t of ['mouseup', 'dragend'] as const) window.addEventListener(t, () => { press = 0 }, true)
  return async (what) => {
    const mine = press
    if (!mine) return { started: 0, missing: [], released: true }
    const request = await what
    if (press !== mine) return { started: 0, missing: [], released: true }
    if (!request) return { started: 0, missing: [] }
    const { ready, missing } = await steps.prepare(request)
    if (ready === null) return { started: 0, missing }
    if (press !== mine) return { started: 0, missing, released: true }
    const reply = await steps.begin(ready)
    if (reply.started && press === mine) press = 0 // the system keeps the release for itself; the page never sees it
    return reply
  }
}
