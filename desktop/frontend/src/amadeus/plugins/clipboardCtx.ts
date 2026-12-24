/** `ctx.clipboard` (renderer half). Rules and permission live in the main process: electron/clipboard/service.ts. */
import type { PluginClipboardApi } from './types'
import type { ClipboardEvent } from '../../../../shared/pluginClipboard'

export function createClipboardApi(d: {
  pluginId: string
  capabilities: readonly string[]
  alive(): boolean
  /** Ties a cleanup to the plugin's lifetime; returns the function that runs it early. */
  own(off: () => void): () => void
}): PluginClipboardApi | undefined {
  const bridge = window.tangu?.pluginClipboard
  if (!bridge) return undefined
  const { pluginId, alive } = d
  const dead = (): Error => new Error('plugin disabled')
  const listeners = new Set<(e: ClipboardEvent) => void>()
  let release: (() => void) | null = null
  const stopAll = (): void => { release?.(); release = null }
  const canPaste = d.capabilities.includes('pasteToApp')
  return {
    status: async () => { if (!alive()) throw dead(); return bridge.status(pluginId) },
    watch: async (cb, opts) => {
      if (!alive()) throw dead()
      if (typeof cb !== 'function') throw new TypeError('ctx.clipboard.watch: the first argument must be a function')
      const r = await bridge.watch(pluginId, { ask: opts?.ask === true, exclude: opts?.excludeApps })
      if (!r.ok) return r
      if (!alive()) { bridge.unwatch(pluginId); return { ok: false, reason: 'needs-permission' } }
      listeners.add(cb)
      release ??= d.own((() => {
        const off = bridge.onEvent((id, event) => {
          if (id !== pluginId || !alive()) return
          for (const fn of [...listeners]) try { fn(event) } catch (e) { console.error(`[amadeus] plugin ${pluginId}: clipboard listener threw`, e) }
        })
        return () => { off(); listeners.clear(); bridge.unwatch(pluginId) }
      })())
      return { ok: true, stop: () => { listeners.delete(cb); if (!listeners.size) stopAll() } }
    },
    setExcludedApps: async (apps) => { if (!alive()) throw dead(); return bridge.exclude(pluginId, apps) },
    write: async (item) => { if (!alive()) throw dead(); return bridge.write(pluginId, item) },
    ...(canPaste ? {
      pasteToLastApp: async (item) => { if (!alive()) throw dead(); return bridge.paste(pluginId, item) },
      requestPastePermission: () => { if (alive()) bridge.allowPaste() },
    } satisfies Partial<PluginClipboardApi> : {}),
  }
}
