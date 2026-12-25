/**
 * The account's unit directory as the web account panel shows it (public entries and member pages alike):
 * "My Forsion" (the directory's home), then each organization's Units, then the public Units.
 * Own devices are not listed on the web: there is no device bridge to enter them with.
 *
 * The list comes from window.tangu.unitsDirectory (shared/unitDirectory.ts), falling back to the older public entry
 * roster (window.tangu.unitWebEntries) on a service that does not know the directory yet. Both are installed by the
 * web shim. Switching is a plain top-level navigation: the receiving page signs the visitor in on its own, nothing is
 * handed over from here.
 *
 * Read failure is not an empty list: a failed refresh keeps the last directory it had (memory, then this origin's
 * localStorage, keyed by account); a source the service could not read keeps its last rows, marked stale.
 * With nothing ever read, the section is not drawn.
 */
import { create } from 'zustand'
import { insideEntry } from '../../../shared/entryUrl'
import {
  clearDirectoryCaches, mergeDirectory, pickLabel, workspaceHref, publicOnlyDirectory, readDirectoryCache, readUnitDirectory, sourceOf, writeDirectoryCache,
  PUBLIC_CACHE_ID,
  isOrgRow, isPublicRow, rowHint, type CachedDirectory, type DirectoryBlocked, type DirectoryRow, type UnitDirectory,
} from '../../../shared/unitDirectory'

export type WebEntryStatus = 'online' | 'asleep' | 'offline' | 'unknown'

export interface WebEntryRow {
  id: string
  /** home = "My Forsion" (name filled in by the panel); org = an organization's Unit; public = a public Unit. */
  kind: 'home' | 'org' | 'public'
  /** Where a click goes; null = this row has no way in on the web (drawn grey, with `blocked` as the reason). */
  url: string | null
  name: string
  /** Grey text: the place (public) or the role (organization). */
  place: string | null
  /** null = no status shown (home; status unknown). */
  status: WebEntryStatus | null
  /** Organization rows: their group (organization) id and title. */
  group: { id: string; title: string } | null
  blocked: DirectoryBlocked | null
  /** Grey note (shared rowHint): the blocked reason, or 'openOnDesktop' for a row only the desktop can enter. */
  hint: DirectoryBlocked | 'openOnDesktop' | null
  /** This page is inside this row. */
  current: boolean
}

/** What the panel needs to know about this page. */
export interface WebEntryPlace {
  /** This page's address. */
  here: string
  /** The page's own base for directory `workspace` paths (member pages); the reply's accountOrigin wins over it. */
  apiBase: string | null
  /** This is an organization member page (current = the Unit in this page's path), not a public entry. */
  member: boolean
}

const MEMBER_UNIT_RE = /\/units\/([0-9a-zA-Z-]{8,64})\//

/** The absolute address of a directory row on the web; null = no way in here (`device` / `space` / `frame` are not for the web). */
/** Base for `workspace` paths: the reply's accountOrigin + /api first, else the page's own (member pages), else none. */
export function workspaceBase(dir: Pick<UnitDirectory, 'accountOrigin'>, pageApiBase: string | null): string | null {
  return dir.accountOrigin ? dir.accountOrigin + '/api' : pageApiBase
}

/** `hint`: the directory's accountHint, carried on member page links (`as=`) so the account site does not continue with
 *  another account it may keep in this browser. */
export function webRowUrl(r: DirectoryRow, apiBase: string | null, hint?: string | null): string | null {
  for (const e of r.enter) {
    if (e.via === 'entry') return e.url
    if (e.via === 'workspace' && apiBase) {
      try { return new URL(workspaceHref(apiBase, e.path, hint)).href } catch { /* next */ }
    }
  }
  return null
}

/** Rows for the panel, in group order: home, organizations (by first appearance), public. */
export function webEntryRows(dir: UnitDirectory, place: WebEntryPlace, lang: 'zh' | 'en'): WebEntryRow[] {
  const orgs: WebEntryRow[] = []
  const pub: WebEntryRow[] = []
  const base = workspaceBase(dir, place.apiBase)
  for (const r of dir.rows) {
    if (!isOrgRow(r) && !isPublicRow(r)) continue
    const url = webRowUrl(r, base, dir.accountHint)
    const status = r.status === 'unknown' ? null : r.status
    const hint = rowHint(r, base ? ['entry', 'workspace'] : ['entry'])
    if (isOrgRow(r)) {
      orgs.push({ id: r.id, kind: 'org', url, name: r.name, place: pickLabel(r.roleLabel, lang) || null, status,
        group: r.group ? { id: r.group.id, title: pickLabel(r.group.title, lang) } : null, blocked: r.blocked ?? null, hint, current: false })
    } else {
      pub.push({ id: r.id, kind: 'public', url, name: r.names ? pickLabel(r.names, lang) || r.name : r.name,
        place: pickLabel(r.place, lang) || null, status, group: null, blocked: r.blocked ?? null, hint, current: false })
    }
  }
  // organizations grouped together, groups in order of first appearance
  const order: string[] = []
  for (const r of orgs) { const g = r.group?.id ?? ''; if (!order.includes(g)) order.push(g) }
  orgs.sort((a, b) => order.indexOf(a.group?.id ?? '') - order.indexOf(b.group?.id ?? ''))
  const rows: WebEntryRow[] = [
    ...(dir.home ? [{ id: 'home', kind: 'home' as const, url: dir.home.url, name: '', place: null, status: null, group: null, blocked: null, hint: null, current: false }] : []),
    ...orgs, ...pub,
  ]
  // At most one row is current
  let current: WebEntryRow | undefined
  if (place.member) {
    const id = MEMBER_UNIT_RE.exec(safePath(place.here))?.[1]
    current = id ? rows.find((r) => r.id === id) : undefined
  } else {
    // nested entries on one origin (/web/ and /web/beta/): the page belongs to the deepest one it is inside
    current = rows.filter((r) => r.url && r.kind !== 'home' && insideEntry(place.here, r.url)).sort((a, b) => b.url!.length - a.url!.length)[0]
      ?? rows.find((r) => r.kind === 'home' && insideEntry(place.here, r.url!))
  }
  if (current) current.current = true
  return rows
}

function safePath(href: string): string {
  try { return new URL(href).pathname } catch { return '' }
}

/** Draw the section when the list has a row besides this page; "My Forsion" alone is not worth a section. */
export function webEntriesShown(rows: readonly WebEntryRow[]): boolean {
  return rows.some((r) => r.kind !== 'home') && rows.some((r) => !r.current)
}

/** Navigating there is refused for a row known to be unreachable, or one with no way in on the web.
 *  Asleep rows are entered: the page waits for the Unit to wake up. */
export function webEntryBlocked(row: Pick<WebEntryRow, 'status' | 'url'>): 'offline' | 'unavailable' | null {
  if (!row.url) return 'unavailable'
  return row.status === 'offline' ? 'offline' : null
}

type Info = { apiBase: string | null; accountId: string | null; member: boolean }
/** This page's directory context, from the web shim (null outside a web page with a directory). */
export function webDirectoryInfo(): Info | null {
  try { return window.tangu?.unitDirectoryInfo?.() ?? null } catch { return null }
}

const store = (): Storage | null => { try { return window.localStorage } catch { return null } }

/**
 * Whose directory this page shows: the shim's account id; an older bridge with only the entry roster (no
 * directory, no account id) shares one public key; a directory bridge without an account id caches nothing.
 */
export function webEntriesCacheId(): string | null {
  const t = typeof window !== 'undefined' ? window.tangu : undefined
  const info = webDirectoryInfo()
  if (info) return info.accountId
  return !t?.unitsDirectory && t?.unitWebEntries ? PUBLIC_CACHE_ID : null
}

function persist(id: string | null, dir: CachedDirectory): void {
  const s = store()
  clearDirectoryCaches(s, id) // a key that is not this account's does not stay on disk
  writeDirectoryCache(s, id, id === PUBLIC_CACHE_ID ? publicOnlyDirectory(dir) : dir)
}

/** The row with this id was read from the service during this page (its source not only kept from before). */
export function webRowFresh(id: string): boolean {
  const s = useWebEntries.getState()
  if (!s.fresh || !s.directory || s.accountId !== webEntriesCacheId()) return false
  const r = s.directory.rows.find((x) => x.id === id)
  return !!r && !s.directory.stale[sourceOf(r.kind)]
}

export function webEntriesAvailable(): boolean {
  return typeof window !== 'undefined' && (typeof window.tangu?.unitsDirectory === 'function' || typeof window.tangu?.unitWebEntries === 'function')
}

interface WebEntriesState {
  /** null = never read (nothing cached either). */
  directory: CachedDirectory | null
  /** The account the directory belongs to. */
  accountId: string | null
  /** The list (and its statuses) came from the service during this page, not only from the cache. */
  fresh: boolean
  refresh(): Promise<void>
}

let inflight: { id: string | null; gen: number; p: Promise<void> } | null = null
/** Bumped on sign-out / account change: a read started before it is dropped when it lands. */
let gen = 0
export const useWebEntries = create<WebEntriesState>((set, get) => ({
  directory: null,
  accountId: null,
  fresh: false,
  refresh: () => {
    const t = window.tangu
    if (!t?.unitsDirectory && !t?.unitWebEntries) return Promise.resolve()
    const accountId = webEntriesCacheId()
    // another account's read still in flight is not reused
    if (inflight && inflight.id === accountId && inflight.gen === gen) return inflight.p
    const myGen = gen
    // eslint-disable-next-line prefer-const -- read inside its own body (finally)
    let p!: Promise<void>
    p = (async () => {
      try {
        const res = await readUnitDirectory({
          directory: t.unitsDirectory ? () => t.unitsDirectory!() : undefined,
          legacyWebEntries: t.unitWebEntries ? () => t.unitWebEntries!() : undefined,
        })
        // the account changed while this was out: it says nothing about the one signed in now
        if (myGen !== gen || webEntriesCacheId() !== accountId) return
        if (res.kind === 'ok') {
          const prev = get().accountId === accountId ? get().directory : null
          const directory = mergeDirectory(prev, res.directory, { keepHome: res.via === 'legacy' })
          set({ directory, accountId, fresh: true })
          persist(accountId, directory)
        } else if (res.kind === 'signedOut') {
          gen++
          clearDirectoryCaches(store())
          set({ directory: null, accountId: null, fresh: false })
        }
        // unknown (5xx / network / timeout) / none: keep what we had (read failure ≠ empty)
      } finally { if (inflight?.p === p) inflight = null }
    })()
    inflight = { id: accountId, gen: myGen, p }
    return p
  },
}))

/** Paint this account's cached directory before the first refresh lands. */
export function primeWebEntries(): void {
  const accountId = webEntriesCacheId()
  const s = useWebEntries.getState()
  if (s.directory && s.accountId === accountId) return
  if (s.accountId !== accountId) gen++
  clearDirectoryCaches(store(), accountId) // another account's key (left by a change this page did not see) goes
  const cached = readDirectoryCache(store(), accountId)
  useWebEntries.setState({ directory: cached, accountId, fresh: false })
}

/** The directory to draw: only when it belongs to whoever this page is signed in as now. */
export function currentWebDirectory(s: Pick<WebEntriesState, 'directory' | 'accountId'>): CachedDirectory | null {
  return s.directory && s.accountId === webEntriesCacheId() ? s.directory : null
}

/** Sign-out / account switch on the page: forget every account's directory. */
export function clearWebEntries(): void {
  gen++
  clearDirectoryCaches(store())
  useWebEntries.setState({ directory: null, accountId: null, fresh: false })
}
