/**
 * The operator's public Unit directory, as the account panel on a public web entry shows it:
 * other web entries of the same operator (another Unit, another domain) a signed-in visitor can switch to.
 *
 * The list comes from the operator's account service (window.tangu.unitWebEntries, installed by the web
 * shim on public entries only). Switching is a plain top-level navigation: the receiving entry signs the
 * visitor in on its own (its loginVia / handoff), nothing is handed over from here.
 *
 * Read failure is not an empty list: a failed refresh keeps the last list it had (memory, then this
 * origin's localStorage); with nothing ever read, the section is not drawn.
 */
import { create } from 'zustand'
import { insideEntry, validEntryUrl } from '../../../shared/entryUrl'

export type WebEntryStatus = 'online' | 'asleep' | 'offline' | 'unknown'

/** One entry as the account service sends it (unit-hub GET /units/web-entries). */
export interface WebEntry {
  id: string
  url: string
  name: { zh: string; en: string }
  place: { zh: string; en: string } | null
  /** null = not linked to a Unit, no status shown. */
  status: WebEntryStatus | null
}

export interface WebEntryRow {
  id: string
  url: string
  name: string
  place: string | null
  status: WebEntryStatus | null
  /** This page is inside this entry. */
  current: boolean
}

const STATUSES = new Set<WebEntryStatus>(['online', 'asleep', 'offline', 'unknown'])
const text = (v: unknown, max = 60): string | null => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null)
const pair = (v: unknown): { zh: string; en: string } | null => {
  if (!v || typeof v !== 'object') return null
  const o = v as { zh?: unknown; en?: unknown }
  const zh = text(o.zh), en = text(o.en)
  return zh && en ? { zh, en } : zh || en ? { zh: (zh || en)!, en: (en || zh)! } : null
}

/** The reply's entries, or null when the reply is not a directory at all (wrong shape = unknown, not empty).
 *  Rows that do not hold up (bad URL, no name, duplicate URL) are dropped one by one; a list where none holds up
 *  is unreadable too (only a list sent empty clears the directory). */
export function parseWebEntries(json: unknown): WebEntry[] | null {
  const list = (json as { entries?: unknown } | null)?.entries
  if (!Array.isArray(list)) return null
  const seen = new Set<string>()
  const out: WebEntry[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const id = text(r.id, 64)
    const name = pair(r.name)
    if (!id || !name || !validEntryUrl(r.url) || seen.has(r.url)) continue
    seen.add(r.url)
    const status = r.status === null || r.status === undefined ? null : STATUSES.has(r.status as WebEntryStatus) ? r.status as WebEntryStatus : 'unknown'
    out.push({ id, url: r.url, name, place: pair(r.place), status })
  }
  return list.length && !out.length ? null : out
}

/** Rows for the panel. `here` = this page's address. At most one row is current: when listed entries nest
 *  (/web/ and /web/beta/ on one origin), the page belongs to the deepest one it is inside. */
export function webEntryRows(entries: readonly WebEntry[], here: string, lang: 'zh' | 'en'): WebEntryRow[] {
  const current = entries.filter((e) => insideEntry(here, e.url)).sort((a, b) => b.url.length - a.url.length)[0]
  return entries.map((e) => ({
    id: e.id, url: e.url, name: e.name[lang], place: e.place ? e.place[lang] : null, status: e.status,
    current: e === current,
  }))
}

/** Draw the section only when there is somewhere else to go and this page is one of the listed entries:
 *  other projections of the same Unit (admin, someone's device page) and unlisted entries never show it. */
export function webEntriesShown(rows: readonly WebEntryRow[]): boolean {
  return rows.length >= 2 && rows.some((r) => r.current)
}

/** Navigating there is refused for an entry known to be down; unknown and unlinked entries stay clickable. */
export function webEntryBlocked(row: Pick<WebEntryRow, 'status'>): 'asleep' | 'offline' | null {
  return row.status === 'asleep' || row.status === 'offline' ? row.status : null
}

const CACHE_KEY = 'forsion.unitWebEntries'
function readCache(): WebEntry[] | null {
  try { const raw = localStorage.getItem(CACHE_KEY); return raw ? parseWebEntries(JSON.parse(raw)) : null } catch { return null }
}
function writeCache(entries: WebEntry[]): void {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ entries })) } catch { /* storage full or denied: memory only */ }
}

export function webEntriesAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.tangu?.unitWebEntries === 'function'
}

interface WebEntriesState {
  /** null = never read (nothing cached either). */
  entries: WebEntry[] | null
  /** The list (and its statuses) came from the service during this page, not only from the cache. */
  fresh: boolean
  refresh(): Promise<void>
}

let inflight: Promise<void> | null = null
export const useWebEntries = create<WebEntriesState>((set) => ({
  entries: null,
  fresh: false,
  refresh: () => {
    const read = window.tangu?.unitWebEntries
    if (!read) return Promise.resolve()
    if (inflight) return inflight
    inflight = (async () => {
      try {
        const r = await read()
        const entries = r && r.status === 200 ? parseWebEntries(r.json) : null
        // 404 / 5xx / wrong shape: keep what we had (read failure ≠ empty)
        if (entries) { set({ entries, fresh: true }); writeCache(entries) }
      } catch { /* network: keep what we had */ }
      finally { inflight = null }
    })()
    return inflight
  },
}))

/** Paint the cached list before the first refresh lands. */
export function primeWebEntries(): void {
  if (useWebEntries.getState().entries) return
  const cached = readCache()
  if (cached) useWebEntries.setState({ entries: cached })
}
