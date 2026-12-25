/** `ctx.files` (renderer half): files dropped on a plugin's view, and dragging real files out of it. Local desktop only. */
import type { PluginFilesApi } from './types'

export function createFilesApi(alive: () => boolean): PluginFilesApi | undefined {
  const t = window.tangu
  const bridge = t?.pluginFiles
  if (!t?.getPathForFile || !bridge) return undefined
  const dead = (): Error => new Error('plugin disabled')
  return {
    pathOf: (file) => { if (!alive() || !(file instanceof File)) return null; try { return t.getPathForFile!(file) || null } catch { return null } },
    stat: async (paths) => { if (!alive()) throw dead(); return bridge.stat([...paths]) },
    thumbnail: async (path, size) => { if (!alive()) throw dead(); return bridge.thumbnail(path, size) },
    startDrag: async (what) => { if (!alive()) throw dead(); return bridge.startDrag('paths' in what ? { paths: [...what.paths] } : { data: what.data.map((x) => ({ name: x.name, bytes: x.bytes })) }) },
    reveal: async (path) => { if (!alive()) throw dead(); return !!(await t.revealHostPath?.(path))?.ok },
  }
}
