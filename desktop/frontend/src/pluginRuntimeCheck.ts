import { homeTarget, hostDesktopMode } from './services/engine/targets'

// Broadcast invalidation only. Receivers must re-read their own host evidence.
export function announcePluginRuntimeChanged(): void {
  if (typeof window === 'undefined' || window.tangu?.mobile || window.tangu?.unitPage) return
  window.dispatchEvent?.(new Event('forsion:plugin-runtime-changed'))
  window.tangu?.requestMainAction?.('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] }))
}

export interface EnginePluginRuntime {
  id: string
  source: 'plugin' | 'bundle'
  slug: string
  state: 'active' | 'pending' | 'inactive' | 'failed'
  comparison: 'same' | 'manifest' | 'different' | 'unknown'
  loadedVersion?: string
  diskVersion?: string
  needsRestart: boolean
}

/** Local inspection only. A 401 must not trigger authFetch's account check or engine restart. */
export async function readPluginRuntime(id: string, slug: string, source: EnginePluginRuntime['source'], signal: AbortSignal) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || window.tangu?.mobile || window.tangu?.unitPage || '__FORSION_UNIT_PAGE__' in window) return
  try {
    const target = homeTarget()
    if (hostDesktopMode() !== 'managed' || target.via !== 'local') return
    const base = target.base
    const url = new URL(base)
    if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.protocol !== 'http:' || url.username || url.password) return
    const headers = await target.headers(false)
    if (signal.aborted || base !== target.base) return
    const response = await fetch(`${base}/agent/plugins/${id}/runtime`, { headers, signal, redirect: 'error', cache: 'no-store' })
    if (!response.ok) return
    const { runtime: r } = await response.json() as { runtime?: EnginePluginRuntime }
    if (signal.aborted || base !== target.base || hostDesktopMode() !== 'managed' || target.via !== 'local'
      || r?.id !== id || r.slug !== slug || r.source !== source || typeof r.needsRestart !== 'boolean'
      || !['active', 'pending', 'inactive', 'failed'].includes(r.state)
      || !['same', 'manifest', 'different', 'unknown'].includes(r.comparison)
      || (r.diskVersion !== undefined && typeof r.diskVersion !== 'string')
      || (r.loadedVersion !== undefined && typeof r.loadedVersion !== 'string')) return
    return r
  } catch { return undefined }
}
