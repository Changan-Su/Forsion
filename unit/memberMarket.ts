import { listReleases, resolveRelease, releaseSignature, validReleaseId } from './releases'
import type { ManagementCommand } from './management'
import { compareMarketVersions } from '../desktop/shared/marketPluginUpdates'

type Selection = { item: string; plugin: string; version: string }
type Options = {
  dataDir: string; version: string; keys: readonly string[]
  // Operators must explicitly delegate each market item and its exact package identity.
  items: Record<string, { plugin: string; digests: Record<string, string> }>
  installed: (id: string) => string | undefined
  available: (id: string) => boolean
  authorize: (proof: string, user: string, signal: AbortSignal, selection?: Selection) => Promise<boolean>
  execute: (command: ManagementCommand, authorize: () => Promise<void>) => Promise<unknown>
}
export function memberMarket(o: Options) {
  let busy = false
  return async (channel: string, args: unknown[], user: string, ticket: string, commit: string | undefined, signal: AbortSignal) => {
    const list = channel === 'market.releases'
    const [item, plugin, version, releaseId, previous] = args
    if (!list && (channel !== 'market.apply' || typeof item !== 'string' || typeof plugin !== 'string' ||
        typeof version !== 'string' || !validReleaseId(releaseId) || !commit)) throw Error('Invalid release selection')
    const selection = list ? undefined : { item: String(item), plugin: String(plugin), version: String(version) }
    if (!await o.authorize(ticket, user, signal, selection)) throw Error('No release permission')
    const candidate = async (id: string, slug: string, release: string) => {
      if (!Object.hasOwn(o.items, id) || o.items[id]?.plugin !== slug || !o.available(slug)) return
      const installed = o.installed(slug)
      const r = await resolveRelease(o.dataDir, release, slug, o.version)
      if (o.items[id].digests?.[r.item.version] !== r.item.sha256) return
      if ((installed !== undefined && compareMarketVersions(r.item.version, installed) !== 1) ||
          await releaseSignature(r.path, o.keys) !== 'trusted') return
      return { r, installed }
    }
    if (!selection) {
      const results = []
      for (const r of await listReleases(o.dataDir)) {
        const entry = Object.entries(o.items).find(([, grant]) => grant.plugin === r.pluginId)
        if (!entry) continue
        const found = await candidate(entry[0], r.pluginId, r.releaseId).catch(() => undefined)
        if (found) results.push({ item: entry[0], plugin: r.pluginId, version: r.version, releaseId: r.releaseId, previous: found.installed ?? null })
      }
      return results
    }
    if (busy) throw Error('Operation pending')
    busy = true
    try {
      const { item, plugin, version } = selection
      const match = await candidate(item, plugin, String(releaseId))
      if (!match || match.r.item.version !== version || (match.installed ?? null) !== previous) throw Error('Stale release')
      await o.execute({ action: match.installed === undefined ? 'install' : 'update', id: plugin,
        path: match.r.path, releaseDigest: match.r.item.sha256 }, async () => {
        if (!await o.authorize(commit!, user, signal, selection) || !o.available(plugin) || o.installed(plugin) !== match.installed)
          throw Error('Release permission changed')
        signal.throwIfAborted()
      })
      return { ok: true }
    } finally { busy = false }
  }
}
