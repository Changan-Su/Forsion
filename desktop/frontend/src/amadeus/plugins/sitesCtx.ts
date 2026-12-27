/** `ctx.sites` (renderer half). Permission, pages and reads live in the main process: electron/pluginSites/. */
import type { FoundVideo, PluginSitesCall, SiteRecord, SitesFailure, SitesReply } from '../../../../shared/pluginSites'
import type { PluginSitesApi } from './types'

export function sitesError(r: SitesFailure): Error {
  return Object.assign(new Error(r.message || r.code), { name: 'PluginSitesError', code: r.code }, r.hosts ? { hosts: r.hosts } : {}, r.status != null ? { status: r.status } : {})
}

export function createSitesApi(d: {
  call: PluginSitesCall
  alive(): boolean
  own(kind: 'subscription' | 'request', off: () => void): (() => void) & { forget?(): void }
  /** Called when the user's answers for this plugin change, in this window or another. */
  watch(cb: () => void): () => void
}): PluginSitesApi {
  const dead = (): Error => sitesError({ ok: false, code: 'sites_failed', message: 'plugin disabled' })
  const ask = async <T>(op: Parameters<PluginSitesCall>[0], ...args: unknown[]): Promise<T> => {
    if (!d.alive()) throw dead()
    const r = await d.call(op, ...args).catch(() => { throw dead() }) as SitesReply<T>
    if (!d.alive()) throw dead()
    if (!r.ok) throw sitesError(r)
    return r.value
  }
  return {
    request: (sites, opts) => ask('request', [...sites].map((s) => (typeof s === 'string' ? { host: s } : { host: s?.host, reason: s?.reason })), opts?.videosFrom ? { videosFrom: opts.videosFrom } : undefined),
    list: () => ask<SiteRecord[]>('list'),
    forget: async (hosts) => { await ask('forget', [...hosts]) },
    subscribe: (cb) => {
      if (!d.alive() || typeof cb !== 'function') return () => {}
      return d.own('subscription', d.watch(() => { if (d.alive()) try { cb() } catch (e) { console.error('[amadeus] ctx.sites subscriber threw', e) } }))
    },
    findVideo: async (page, opts) => {
      const signal = opts?.signal
      const stopped = (): Error => new DOMException('The search was cancelled', 'AbortError')
      if (signal?.aborted) throw stopped()
      const id = crypto.randomUUID()
      const stop = (): void => { void d.call('stopFind', id).catch(() => {}) }
      signal?.addEventListener('abort', stop, { once: true })
      try {
        return await ask<FoundVideo[]>('findVideo', id, page, opts?.timeoutMs == null ? undefined : { timeoutMs: opts.timeoutMs })
      } catch (e) { throw signal?.aborted ? stopped() : e } finally { signal?.removeEventListener('abort', stop) }
    },
    openCheck: async (page) => { await ask('check', page) },
  }
}
