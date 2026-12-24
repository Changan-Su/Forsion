/** `ctx.files` (renderer half): files dropped on a plugin's view, and dragging real files out of it. Local desktop only. */
import type { DragReply, DragRequest } from '../../../../shared/pluginFiles'
import type { PluginFilesApi } from './types'

/** Is the mouse button down in this window? Watched all the time: plugins may call startDrag a moment after `dragstart`. */
let held = false
let watching = false
function watchButton(): void {
  if (watching) return
  watching = true
  window.addEventListener('mousedown', (e) => { if (e.button === 0) held = true }, true)
  // After an ordinary HTML drag the page gets `dragend` and no `mouseup`.
  for (const t of ['mouseup', 'dragend'] as const) window.addEventListener(t, () => { held = false }, true)
}
async function drag(bridge: NonNullable<NonNullable<typeof window.tangu>['pluginFiles']>, what: DragRequest): Promise<DragReply> {
  if (!held) return { started: 0, missing: [], released: true }
  const { ready, missing } = await bridge.dragPrepare(what)
  if (ready === null) return { started: 0, missing }
  if (!held) return { started: 0, missing, released: true }
  const reply = await bridge.dragBegin(ready)
  if (reply.started) held = false // the system keeps the release for itself; the page never sees it
  return reply
}

export function createFilesApi(alive: () => boolean): PluginFilesApi | undefined {
  const t = window.tangu
  const bridge = t?.pluginFiles
  if (!t?.getPathForFile || !bridge) return undefined
  watchButton()
  const dead = (): Error => new Error('plugin disabled')
  return {
    pathOf: (file) => { if (!alive() || !(file instanceof File)) return null; try { return t.getPathForFile!(file) || null } catch { return null } },
    stat: async (paths) => { if (!alive()) throw dead(); return bridge.stat([...paths]) },
    thumbnail: async (path, size) => { if (!alive()) throw dead(); return bridge.thumbnail(path, size) },
    startDrag: async (what) => { if (!alive()) throw dead(); return drag(bridge, 'paths' in what ? { paths: [...what.paths] } : { data: what.data.map((x) => ({ name: x.name, bytes: x.bytes })) }) },
    reveal: async (path) => { if (!alive()) throw dead(); return !!(await t.revealHostPath?.(path))?.ok },
  }
}
