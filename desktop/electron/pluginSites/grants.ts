/**
 * The user's answers to "may this plugin reach this website". Exact host names only.
 * A file that cannot be read or parsed means "nothing is allowed" and is never written over.
 */
import fs from 'node:fs'
import path from 'node:path'
import { MAX_SITES_PER_PLUGIN, normalizeSiteHost, type SiteRecord } from '../../shared/pluginSites'

export const SITE_GRANTS_FILE = 'plugin-site-grants.json'
interface Answer { state: 'allow' | 'refuse'; videos?: true }
type Book = Record<string, Record<string, Answer>>

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export type SiteGrants = ReturnType<typeof createSiteGrants>
export function createSiteGrants(d: { userDataDir: string; log?(m: string): void }) {
  const file = path.join(d.userDataDir, SITE_GRANTS_FILE)
  const listeners = new Set<(pluginId: string) => void>()

  const read = (): Book | null => {
    let raw: string
    try { raw = fs.readFileSync(file, 'utf8') } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? {} : null }
    try {
      const v = JSON.parse(raw) as unknown
      return isObj(v) && v.version === 1 && isObj(v.plugins) ? v.plugins as Book : null
    } catch { return null }
  }
  const own = (book: Book | null, pluginId: string): Record<string, Answer> => {
    const sites = book && Object.hasOwn(book, pluginId) ? book[pluginId] : null
    return isObj(sites) ? sites as Record<string, Answer> : {}
  }
  const answer = (book: Book | null, pluginId: string, host: string): Answer | null => {
    const sites = own(book, pluginId)
    const a = Object.hasOwn(sites, host) ? sites[host] : null
    return isObj(a) && (a.state === 'allow' || a.state === 'refuse') ? a as Answer : null
  }
  /** False = nothing was saved, and nothing changed. */
  const change = (pluginId: string, edit: (sites: Record<string, Answer>) => Record<string, Answer> | null): boolean => {
    const book = read()
    if (!book) { d.log?.('[plugin-sites] grants file unreadable; leaving it as it is'); return false }
    const next = edit({ ...own(book, pluginId) })
    if (!next) return true
    if (Object.keys(next).length > MAX_SITES_PER_PLUGIN) return false
    const plugins: Book = { ...book }
    if (Object.keys(next).length) plugins[pluginId] = next
    else delete plugins[pluginId]
    const tmp = `${file}.${process.pid}.tmp`
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const fd = fs.openSync(tmp, 'w', 0o600)
      try { fs.writeSync(fd, JSON.stringify({ version: 1, plugins }, null, 2)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      fs.renameSync(tmp, file)
    } catch (e) { d.log?.(`[plugin-sites] could not save grants: ${e}`); return false }
    for (const cb of [...listeners]) try { cb(pluginId) } catch { /* one listener must not stop the others */ }
    return true
  }

  return {
    /** Everything is read from disk each time: an answer taken back stops the very next request. */
    allowed: (pluginId: string, host: string): boolean => answer(read(), pluginId, host)?.state === 'allow',
    /** "Allow this site's later video addresses too" was ticked, and `host` itself was not refused. */
    followsVideos: (pluginId: string, site: string, host: string): boolean => {
      const book = read(), a = answer(book, pluginId, site)
      return a?.state === 'allow' && a.videos === true && answer(book, pluginId, host)?.state !== 'refuse'
    },
    /** null = the file cannot be read. */
    list: (pluginId: string): SiteRecord[] | null => {
      const book = read()
      if (!book) return null
      return Object.keys(own(book, pluginId)).filter((h) => normalizeSiteHost(h) === h).sort().flatMap((host) => {
        const a = answer(book, pluginId, host)
        return a ? [{ host, state: a.state === 'allow' ? 'allowed' as const : 'refused' as const, videos: a.state === 'allow' && a.videos === true }] : []
      })
    },
    save: (pluginId: string, o: { allow?: readonly string[]; refuse?: readonly string[]; videosFrom?: string }): boolean => change(pluginId, (sites) => {
      for (const h of o.allow ?? []) sites[h] = { ...(sites[h]?.state === 'allow' ? sites[h] : {}), state: 'allow' }
      for (const h of o.refuse ?? []) sites[h] = { state: 'refuse' }
      if (o.videosFrom && sites[o.videosFrom]?.state === 'allow') sites[o.videosFrom] = { state: 'allow', videos: true }
      return sites
    }),
    forget: (pluginId: string, hosts: readonly string[]): boolean => change(pluginId, (sites) => {
      const gone = hosts.filter((h) => Object.hasOwn(sites, h))
      for (const h of gone) delete sites[h]
      return gone.length ? sites : null
    }),
    removePlugin: (pluginId: string): boolean => change(pluginId, (sites) => (Object.keys(sites).length ? {} : null)),
    onChange: (cb: (pluginId: string) => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb) } },
  }
}
