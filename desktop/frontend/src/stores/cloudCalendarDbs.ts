import { onlineVaultRoot } from '@amadeus-shared/ipc'
import { httpPrefix, underPrefix } from '../../../../web/src/amadeus/cloudScope'
import { isSafeVaultPath } from '../deepLinkPlan'
import { createDesktopCloudTransport } from '../amadeus/desktopCloudTransport'
import { translate } from '../i18n'
import type { LibraryInfo } from '../sync/v2/types'
import type { AmadeusOtherSideDbs } from '../types'

type Entry = { path: string; seq: number; hash: string | null }
type CachedFile = { seq: number; hash: string; source: string }
type CalendarCache = Map<string, Map<string, CachedFile>>
const MAX_DATABASES = 500 // The same bound as the legacy calendar scan.

export async function readCloudCalendarDbs(signal: AbortSignal, cache: CalendarCache): Promise<AmadeusOtherSideDbs> {
  const port = window.tangu
  if (!port?.cloudInvoke || !port.onCloudVaultEvent) throw new Error('cloud_relay_unavailable')
  const transport = createDesktopCloudTransport({ cloudInvoke: port.cloudInvoke, onCloudVaultEvent: port.onCloudVaultEvent }, signal, () => {})
  const get = async <T>(path: string, query?: Record<string, string>): Promise<T> => {
    const reply = await transport.fetch('GET', path, { query })
    if (reply.status !== 200 || !reply.json) throw new Error('cloud_calendar_unreadable')
    return reply.json as T
  }
  const { libraries } = await get<{ libraries: LibraryInfo[] }>('/amadeus/libraries')
  const defaults = libraries.filter((lib) => lib.kind === 'default' && !lib.deleted)
  const [library] = defaults
  if (defaults.length !== 1 || !library?.vaultId || library.id !== library.vaultId || library.prefix !== 'Amadeus/') {
    throw new Error('cloud_calendar_library_unknown')
  }
  const { vaultId } = library
  const excluded = libraries
    .filter((lib) => lib.kind === 'legacy' && !lib.deleted && lib.vaultId === vaultId)
    .map((lib) => httpPrefix(lib.prefix))
    .filter((prefix): prefix is string => !!prefix)
  const base = `/amadeus/vaults/${encodeURIComponent(vaultId)}`
  const { entries } = await get<{ entries: Entry[] }>(`${base}/tree`)
  const paths = entries.filter(({ path }) => typeof path === 'string'
    && /\.db$/i.test(path) && isSafeVaultPath(path) && !path.split('/').some((part) => part.startsWith('.'))
    && !excluded.some((prefix) => underPrefix(path, prefix))).slice(0, MAX_DATABASES)

  const old = cache.get(vaultId)
  const next = new Map<string, CachedFile>()
  const dbs: AmadeusOtherSideDbs['dbs'] = []
  for (const entry of paths) {
    const saved = old?.get(entry.path)
    if (saved && entry.hash && saved.seq === entry.seq && saved.hash === entry.hash) {
      next.set(entry.path, saved)
      dbs.push({ rel: entry.path, source: saved.source })
      continue
    }
    const reply = await transport.fetch('GET', `${base}/file`, { query: { path: entry.path } })
    if (reply.status === 404) {
      const latest = await get<{ entries: Entry[] }>(`${base}/tree`)
      if (!latest.entries.some(({ path }) => path === entry.path)) continue
    }
    if (reply.status !== 200 || !reply.json) throw new Error('cloud_calendar_unreadable')
    const file = reply.json as { path: string; content: string; seq: number; hash: string | null }
    if (file.path !== entry.path || typeof file.content !== 'string') throw new Error('cloud_calendar_file_unknown')
    if (file.hash && Number.isSafeInteger(file.seq)) next.set(entry.path, { seq: file.seq, hash: file.hash, source: file.content })
    dbs.push({ rel: entry.path, source: file.content })
  }

  if (signal.aborted) throw new Error('cloud_calendar_cancelled')
  cache.set(vaultId, next)
  return { root: onlineVaultRoot({ vaultId, libraryId: library.id }), vaultName: translate('amadeus.default.cloudNotes'), dbs }
}
