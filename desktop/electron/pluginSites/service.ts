/**
 * `ctx.sites`, main-process half: what a running plugin may ask for, and in whose name.
 *
 *  - The caller is the activation its signed bridge belongs to (pluginHostIdentity.pluginOnly). No operation takes a plugin
 *    id, so one plugin cannot ask, read or play with another one's permission. A disabled or reloaded plugin is refused.
 *  - The manifest on disk must say `userSites: true`, checked on every call.
 *  - Asking opens one dialog at a time for the whole app. A site the user refused is not asked about again; closing the
 *    dialog without answering holds until the plugin restarts. After three dialogs in a row without a yes, a plugin gets
 *    no more until it restarts, so it cannot wear the user down with ever new names.
 */
import type { Activation } from '../pluginHostIdentity'
import { NetError, pluginNetRequest, type PluginNetDeps, type PluginNetResult } from '../pluginNet'
import { hostMatchesNetworkPatterns, sanitizeNetworkPatterns } from '../../shared/pluginNetwork'
import {
  MAX_SITES_PER_REQUEST, normalizeSiteHost, siteReason,
  type SiteRecord, type SitesFailure, type SitesReply,
} from '../../shared/pluginSites'
import type { SitesAnswer, SitesQuestion } from './dialog'
import type { SiteGrants } from './grants'
import type { SitePages } from './pages'
import { PAGE_MAX_TIMEOUT_MS, PAGE_TIMEOUT_MS } from './limits'
import type { SiteMedia } from './media'

const MAX_UNANSWERED = 3

export interface SitesServiceDeps {
  manifest(pluginId: string): Promise<Record<string, unknown> | null>
  nameOf(manifest: Record<string, unknown>, pluginId: string): string
  grants: SiteGrants
  pages: Pick<SitePages, 'find' | 'check' | 'cookieFor' | 'agentFor' | 'foundOn' | 'forgetSightings'>
  media: Pick<SiteMedia, 'open' | 'canCapture' | 'failure' | 'close' | 'wanted'>
  ask(who: Activation, q: SitesQuestion): Promise<SitesAnswer>
  net: Pick<PluginNetDeps, 'resolve' | 'transport' | 'isBlockedIp' | 'userAgent'>
}

interface PerActivation { closed: Set<string>; unanswered: number; finds: Map<string, AbortController> }

export function createSitesService(d: SitesServiceDeps) {
  const runs = new Map<string, PerActivation>()
  /** Dialogs of all plugins, one after another. */
  let line: Promise<unknown> = Promise.resolve()

  const fail = (code: SitesFailure['code'], message: string, more: Partial<SitesFailure> = {}): SitesFailure => ({ ok: false, code, message, ...more })
  const runOf = (who: Activation): PerActivation => {
    let r = runs.get(who.stamp)
    if (!r) {
      r = { closed: new Set(), unanswered: 0, finds: new Map() }
      runs.set(who.stamp, r)
      who.signal.addEventListener('abort', () => { runs.delete(who.stamp); d.pages.forgetSightings(who) }, { once: true })
    }
    return r
  }
  const pageUrl = (raw: unknown): URL | null => {
    if (typeof raw !== 'string' || raw.length > 8192) return null
    try {
      const u = new URL(raw)
      return u.protocol === 'https:' && !u.port && !u.username && !u.password && normalizeSiteHost(u.hostname) === u.hostname ? u : null
    } catch { return null }
  }

  async function request(who: Activation, manifest: Record<string, unknown>, rawSites: unknown, rawOpts: unknown): Promise<SitesReply<{ allowed: string[]; refused: string[] }>> {
    if (!Array.isArray(rawSites) || !rawSites.length || rawSites.length > MAX_SITES_PER_REQUEST) return fail('sites_bad_request', `pass 1 to ${MAX_SITES_PER_REQUEST} sites`)
    const sites = new Map<string, string>()
    for (const raw of rawSites) {
      const s = (raw && typeof raw === 'object' ? raw : { host: raw }) as { host?: unknown; reason?: unknown }
      const host = normalizeSiteHost(s.host)
      if (!host) return fail('sites_bad_request', `not a website host name: ${String(typeof s.host === 'string' ? s.host : typeof s.host).slice(0, 80)}`)
      if (!sites.has(host)) sites.set(host, siteReason(s.reason))
    }
    const from = rawOpts && typeof rawOpts === 'object' ? (rawOpts as { videosFrom?: unknown }).videosFrom : undefined
    const videosFrom = from == null ? null : normalizeSiteHost(from)
    if (from != null && (!videosFrom || !d.grants.allowed(who.pluginId, videosFrom))) return fail('sites_bad_request', 'videosFrom must be a site the user already allowed')
    // The dialog says these hosts hold the site's videos, so that has to be something we saw, not something the plugin says.
    const stray = videosFrom && [...sites.keys()].find((h) => !d.pages.foundOn(who, videosFrom, h) && !d.media.wanted(who, videosFrom, h))
    if (stray) return fail('sites_bad_request', `no video found on ${videosFrom} led to ${stray}; ask for it without videosFrom`)

    const run = runOf(who)
    const turn = line.then(async (): Promise<SitesReply<{ allowed: string[]; refused: string[] }>> => {
      if (who.signal.aborted) return fail('sites_failed', 'plugin disabled')
      // Looked up only now: an earlier dialog in the line may have answered some of these.
      const known = d.grants.list(who.pluginId)
      if (!known) return fail('sites_unreadable', 'the saved website permissions cannot be read, so nothing is allowed and nothing was changed')
      const declared = sanitizeNetworkPatterns(manifest.network).patterns
      const state = (h: string): SiteRecord['state'] | undefined => (hostMatchesNetworkPatterns(h, declared) ? 'allowed' : known.find((k) => k.host === h)?.state)
      const open = [...sites.keys()].filter((h) => !state(h) && !run.closed.has(h))
      if (open.length && run.unanswered < MAX_UNANSWERED) {
        const answer = await d.ask(who, { name: d.nameOf(manifest, who.pluginId), sites: open.map((host) => ({ host, reason: sites.get(host)! })), ...(videosFrom ? { videosFrom } : {}) })
        if (who.signal.aborted) return fail('sites_failed', 'plugin disabled')
        run.unanswered = answer?.allowed.length ? 0 : run.unanswered + 1
        if (!answer) for (const h of open) run.closed.add(h)
        else if (!d.grants.save(who.pluginId, { allow: answer.allowed, refuse: open.filter((h) => !answer.allowed.includes(h)), ...(answer.follow && videosFrom ? { videosFrom } : {}) })) {
          return fail('sites_unreadable', 'the answer could not be saved, so nothing was allowed')
        }
      }
      const now = d.grants.list(who.pluginId)
      if (!now) return fail('sites_unreadable', 'the saved website permissions cannot be read')
      const allowed = [...sites.keys()].filter((h) => hostMatchesNetworkPatterns(h, declared) || now.some((k) => k.host === h && k.state === 'allowed'))
      return { ok: true, value: { allowed, refused: [...sites.keys()].filter((h) => !allowed.includes(h)) } }
    })
    line = turn.catch(() => {})
    return turn
  }

  const forget = (pluginId: string, hosts: string[]): SitesReply<null> =>
    d.grants.forget(pluginId, hosts) ? { ok: true, value: null } : fail('sites_unreadable', 'the change could not be saved')

  async function net(who: Activation, manifest: Record<string, unknown>, url: unknown, init: unknown): Promise<PluginNetResult> {
    const declared = sanitizeNetworkPatterns(manifest.network).patterns
    let agent: string | undefined
    const target = pageUrl(url)
    if (target) agent = await d.pages.agentFor(who, target)
    return pluginNetRequest(who.pluginId, url, init, {
      ...d.net, ...(agent ? { userAgent: agent } : {}),
      patternsFor: async () => (host) => hostMatchesNetworkPatterns(host, declared) || (!who.signal.aborted && d.grants.allowed(who.pluginId, host)),
      cookieFor: (u) => d.pages.cookieFor(who, u),
      signal: who.signal,
    })
  }

  return {
    async call(who: Activation, op: unknown, ...a: unknown[]): Promise<unknown> {
      const manifest = await d.manifest(who.pluginId)
      if (who.signal.aborted) return fail('sites_failed', 'plugin disabled')
      if (manifest?.userSites !== true) {
        const message = 'the manifest does not say "userSites": true'
        return op === 'net' ? { ok: false, code: 'net_domain_not_declared', message } : fail('sites_not_allowed', message)
      }
      switch (op) {
        case 'request': return request(who, manifest, a[0], a[1])
        case 'list': {
          const list = d.grants.list(who.pluginId)
          return list ? { ok: true, value: list } : fail('sites_unreadable', 'the saved website permissions cannot be read')
        }
        case 'forget': {
          const hosts = Array.isArray(a[0]) ? a[0].map(normalizeSiteHost) : []
          return hosts.length && hosts.every((h): h is string => !!h)
            // Refused answers stay: dropping them would let the plugin ask again and again.
            ? forget(who.pluginId, hosts.filter((h) => d.grants.allowed(who.pluginId, h)))
            : fail('sites_bad_request', 'pass a list of host names')
        }
        case 'net': return net(who, manifest, a[0], a[1])
        case 'findVideo': {
          const [id, raw, rawOpts] = a, url = pageUrl(raw)
          if (typeof id !== 'string' || !id || !url) return fail('sites_bad_request', 'the page must be an https address on the default port')
          if (!d.grants.allowed(who.pluginId, url.hostname)) return fail('sites_not_allowed', `${url.hostname} has not been allowed for this plugin`, { hosts: [url.hostname] })
          const wanted = Number((rawOpts as { timeoutMs?: unknown } | undefined)?.timeoutMs ?? PAGE_TIMEOUT_MS)
          const ms = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, PAGE_MAX_TIMEOUT_MS) : PAGE_TIMEOUT_MS
          const run = runOf(who), stop = new AbortController()
          run.finds.set(id, stop)
          try { return await d.pages.find(who, url, ms, AbortSignal.any([stop.signal, who.signal])) } finally { run.finds.delete(id) }
        }
        case 'stopFind': runs.get(who.stamp)?.finds.get(String(a[0]))?.abort(); return null
        case 'check': {
          const url = pageUrl(a[0])
          if (!url) return fail('sites_bad_request', 'the page must be an https address on the default port')
          if (!d.grants.allowed(who.pluginId, url.hostname)) return fail('sites_not_allowed', `${url.hostname} has not been allowed for this plugin`, { hosts: [url.hostname] })
          return d.pages.check(who, url, d.nameOf(manifest, who.pluginId))
        }
        case 'openVideo': return d.media.open(who, a[0])
        case 'canCaptureVideo': return d.grants.list(who.pluginId) !== null && d.media.canCapture(who, a[0])
        case 'videoFailure': return d.media.failure(who, a[0])
        case 'closeVideo': d.media.close(who, a[0]); return null
        default: throw new NetError('net_bad_request', 'unknown operation')
      }
    },
    /** Settings. Forsion's own code only. */
    async admin(op: unknown, pluginId: unknown, rawHost: unknown): Promise<SitesReply<unknown>> {
      if (typeof pluginId !== 'string') return fail('sites_bad_request', 'plugin id')
      if (op === 'list') {
        const list = d.grants.list(pluginId)
        return list ? { ok: true, value: list } : fail('sites_unreadable', 'the saved website permissions cannot be read')
      }
      const host = normalizeSiteHost(rawHost)
      if (!host) return fail('sites_bad_request', 'host')
      if (op === 'forget') return forget(pluginId, [host])
      if (op !== 'revoke') return fail('sites_bad_request', 'unknown operation')
      if (!d.grants.save(pluginId, { refuse: [host] })) return fail('sites_unreadable', 'the change could not be saved')
      return { ok: true, value: null }
    },
  }
}
export type SitesService = ReturnType<typeof createSitesService>
