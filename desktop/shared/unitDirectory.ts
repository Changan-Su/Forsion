/**
 * The account's unit directory: own devices, organization Units and public Units in one list
 * (GET /api/units/directory, v1), plus the fallback that builds the same rows from the two older
 * replies ({ units, shared? } and { entries }). Shared by the desktop panel, the web shim and mobile.
 *
 * Trust nothing in the reply: a row that does not hold up is dropped, an unknown `via` drops that
 * way in, an unknown `kind` / `role` / `blocked` drops the row. Nothing here throws.
 *
 * Read failure is not empty: every source reports ok / unavailable / absent, and the cache keeps the
 * last rows of a source that is unavailable this time (marked stale) instead of treating them as gone.
 *
 * Pure functions, no Electron / DOM dependency.
 */
import type {
  DirectoryBlocked, DirectoryDevice, DirectoryEnter, DirectoryKind, DirectoryRole, DirectoryRow, DirectorySourceName,
  DirectorySources, DirectorySourceState, DirectoryStatus, UnitDirectory, UnitInfo, UnitSharedLabel,
} from '../../tangu-agent/src/contracts/clientTypes'
import { validEntryUrl } from './entryUrl'
import { GROUP_ID_RE, MANIFEST_ID_RE, UNIT_ID_RE, label, parseSharedUnits, type SharedUnit } from './sharedUnits'

export type {
  DirectoryBlocked, DirectoryDevice, DirectoryEnter, DirectoryKind, DirectoryRole, DirectoryRow, DirectorySourceName,
  DirectorySources, DirectorySourceState, DirectoryStatus, UnitDirectory,
}

/** A directory as the client keeps it: per source, whether the rows are only the last known ones. */
export interface CachedDirectory extends UnitDirectory {
  stale: Partial<Record<DirectorySourceName, true>>
}

const KINDS = new Set<DirectoryKind>(['device', 'personal-island', 'org-island', 'public-island'])
const ROLES = new Set<DirectoryRole>(['owner', 'admin', 'member', 'visitor'])
const STATUSES = new Set<DirectoryStatus>(['online', 'asleep', 'offline', 'unknown'])
const BLOCKED = new Set<DirectoryBlocked>(['frozen', 'expired', 'readonly', 'not-enabled', 'blocked'])
const SOURCE_STATES = new Set<DirectorySourceState>(['ok', 'unavailable', 'absent'])
export const DIRECTORY_SOURCES: readonly DirectorySourceName[] = ['devices', 'personal', 'orgs', 'public']
const ENTRY_ROW_ID_RE = /^entry:[0-9a-zA-Z_.:-]{1,64}$/
const LEGACY_ID_RE = /^[0-9a-zA-Z_-]{1,64}$/

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const optStr = (v: unknown): string | null | undefined => (typeof v === 'string' ? v : v === null ? null : undefined)

/** Row kinds by meaning, so panels never spell the protocol values. */
export const isDeviceRow = (r: Pick<DirectoryRow, 'kind'>): boolean => r.kind === 'device'
export const isOrgRow = (r: Pick<DirectoryRow, 'kind'>): boolean => r.kind === 'org-island'
export const isPublicRow = (r: Pick<DirectoryRow, 'kind'>): boolean => r.kind === 'public-island'
/** The account's own cloud Unit (at most one). */
export const isCloudUnitRow = (r: Pick<DirectoryRow, 'kind'>): boolean => r.kind === 'personal-island'
/** Where its page is; undefined = no way in now (paused, withdrawn). The main process checks the address again. */
export const cloudUnitUrl = (r: Pick<DirectoryRow, 'kind' | 'enter' | 'paused' | 'blocked'>): string | undefined =>
  isCloudUnitRow(r) && !r.paused && !r.blocked ? r.enter.find((e): e is Extract<DirectoryEnter, { via: 'frame' }> => e.via === 'frame')?.webUrl : undefined
/** Non-device rows that carry a device route (a public or organization Unit registered to this account). */
export const lanProbeTargets = (rows: readonly DirectoryRow[]): { id: string; lanUrl: string }[] =>
  rows.filter((r) => !isDeviceRow(r) && r.enter.some((e) => e.via === 'device') && r.device?.lanUrl)
    .map((r) => ({ id: r.id, lanUrl: r.device!.lanUrl! }))

/** Which source a row belongs to. */
export function sourceOf(kind: DirectoryKind): DirectorySourceName {
  return kind === 'device' ? 'devices' : kind === 'org-island' ? 'orgs' : kind === 'public-island' ? 'public' : 'personal'
}

/** The member page path of a Unit (the only `workspace` path accepted for that row). */
export const workspacePathFor = (id: string): string => '/units/' + id + '/open?member=1'

/** `accountHint`: the opaque account value the service sends (22 URL-safe characters); anything else = none. */
export function parseAccountHint(raw: unknown): string | null {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{22}$/.test(raw) ? raw : null
}

/**
 * The address of a `workspace` way in: the central API base plus the path, carrying the account the list was read as
 * (`as=`). The account site then does not continue with another account it may keep in this browser; without a hint
 * (an older service) the link is as before.
 */
export function workspaceHref(apiBase: string, path: string, hint: string | null | undefined): string {
  const h = parseAccountHint(hint)
  return apiBase.replace(/\/+$/, '') + path + (h ? '&as=' + h : '')
}

function parseEnter(raw: unknown, id: string): DirectoryEnter | null {
  const e = obj(raw)
  if (!e) return null
  switch (e.via) {
    case 'device': return UNIT_ID_RE.test(id) ? { via: 'device' } : null
    case 'workspace': return e.path === workspacePathFor(id) && UNIT_ID_RE.test(id) ? { via: 'workspace', path: e.path as string } : null
    case 'entry': return validEntryUrl(e.url) ? { via: 'entry', url: e.url } : null
    // Only kept as a string here; the main process validates it when binding (validateSharedWebUrl).
    case 'frame': return typeof e.webUrl === 'string' && e.webUrl ? { via: 'frame', webUrl: e.webUrl } : null
    case 'space': return typeof e.plugin === 'string' && MANIFEST_ID_RE.test(e.plugin) ? { via: 'space', plugin: e.plugin } : null
    default: return null
  }
}

function parseDevice(raw: unknown): DirectoryDevice | undefined {
  const d = obj(raw)
  if (!d) return undefined
  const out: DirectoryDevice = {}
  // Kept as sent (bounded): the older roster passed the hub's device kind through, and callers filter on it.
  if (typeof d.kind === 'string' && d.kind.length >= 1 && d.kind.length <= 32) out.kind = d.kind
  const caps = obj(d.caps)
  if (caps) out.caps = caps as UnitInfo['caps']
  else if (d.caps === null) out.caps = null
  for (const k of ['capsAt', 'lanUrl', 'alias', 'registeredName', 'lastSeenAt'] as const) {
    const v = optStr(d[k])
    if (v !== undefined) out[k] = v
  }
  if (typeof d.capsLive === 'boolean') out.capsLive = d.capsLive
  return out
}

/** One v1 row; null = drop it. */
export function parseDirectoryRow(raw: unknown): DirectoryRow | null {
  const r = obj(raw)
  if (!r) return null
  const kind = r.kind as DirectoryKind
  const role = r.role as DirectoryRole
  if (!KINDS.has(kind) || !ROLES.has(role)) return null
  const id = r.id
  if (typeof id !== 'string') return null
  if (!UNIT_ID_RE.test(id) && (kind === 'device' || !ENTRY_ROW_ID_RE.test(id))) return null
  // Public rows name themselves in both languages ({ zh, en }); a plain string is accepted there too.
  // Device and organization rows carry a string; an object there drops the row.
  let name: string | undefined
  let names: UnitSharedLabel | null = null
  if (kind === 'public-island' && obj(r.name)) {
    names = label(r.name, 200)
    name = names ? (names.zh || names.en) : undefined
  } else name = text(r.name, 200)
  if (!name) return null
  let blocked: DirectoryBlocked | undefined
  if (r.blocked !== undefined && r.blocked !== null) {
    if (!BLOCKED.has(r.blocked as DirectoryBlocked)) return null
    blocked = r.blocked as DirectoryBlocked
  }
  let group: DirectoryRow['group'] = null
  if (kind === 'org-island') {
    const g = obj(r.group)
    const title = label(g?.title, 120)
    if (typeof g?.id !== 'string' || !GROUP_ID_RE.test(g.id) || !title) return null
    group = { id: g.id, title }
  }
  let enter: DirectoryEnter[] = []
  for (const e of Array.isArray(r.enter) ? r.enter : []) {
    const ok = parseEnter(e, id)
    if (ok) enter.push(ok)
  }
  const access = kind === 'org-island' ? (r.access === 'write' || r.access === 'read' ? r.access : null) : 'write'
  // The device way in and the device object come as a pair (the row is registered to this account);
  // either one alone drops both, whatever the kind or role. The row itself stays.
  let device = parseDevice(r.device)
  const viaDevice = enter.some((e) => e.via === 'device')
  if (!device || !viaDevice) {
    device = undefined
    enter = enter.filter((e) => e.via !== 'device')
  }
  // place: public rows only ({ zh, en } or null)
  const place = kind === 'public-island' ? label(r.place, 60) : null
  if (!names) names = label(r.names, 200) // the client's own cache keeps both languages here
  return {
    id, kind, name,
    icon: typeof r.icon === 'string' && r.icon ? r.icon.slice(0, 8) : null,
    platform: typeof r.platform === 'string' ? r.platform : null,
    group, role,
    roleLabel: label(r.roleLabel, 60),
    access,
    status: STATUSES.has(r.status as DirectoryStatus) ? r.status as DirectoryStatus : 'unknown',
    enter,
    ...(blocked ? { blocked } : {}),
    ...(device ? { device } : {}),
    ...(place ? { place } : {}),
    ...(names ? { names } : {}),
    ...(kind === 'personal-island' && r.paused === true ? { paused: true as const } : {}),
  }
}

/**
 * `home.url`: https (http only for localhost / 127.0.0.1), no user or password, no query or fragment;
 * any path, with or without a trailing slash. Not the entry rule (that one wants a path segment).
 */
export function validHomeUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return false
  let u: URL
  try { u = new URL(raw) } catch { return false }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return false
  if (u.username || u.password || u.search || u.hash || raw.includes('?') || raw.includes('#')) return false
  return true
}

/**
 * `accountOrigin`: the `home.url` rule, and a bare origin (path `/`). A trailing slash on a bare origin is tidied
 * away (`https://x.example/` → `https://x.example`); anything with a path is not one. null = not valid.
 */
export function parseAccountOrigin(raw: unknown): string | null {
  if (!validHomeUrl(raw)) return null
  const u = new URL(raw)
  return u.pathname === '/' ? u.origin : null
}

function parseHome(raw: unknown): UnitDirectory['home'] {
  const h = obj(raw)
  return h && validHomeUrl(h.url) ? { url: h.url } : null
}

const KIND_SOURCE: Record<string, DirectorySourceName> = { device: 'devices', 'org-island': 'orgs', 'public-island': 'public', 'personal-island': 'personal' }

/**
 * A v1 reply, or null when the reply is not the new interface at all (the caller falls back to the
 * older replies). A v1 reply whose rows all fail to parse is a directory with no rows, not null.
 * A source missing from `sources` is unavailable (unknown), never empty.
 */
export function parseUnitDirectory(json: unknown): UnitDirectory | null {
  const j = obj(json)
  if (!j || j.v !== 1 || !Array.isArray(j.rows)) return null
  const s = obj(j.sources)
  const sources = {} as DirectorySources
  for (const k of DIRECTORY_SOURCES) {
    const v = s?.[k] as DirectorySourceState
    sources[k] = SOURCE_STATES.has(v) ? v : 'unavailable'
  }
  const rows: DirectoryRow[] = []
  const seen = new Set<string>()
  const incomplete: Partial<Record<DirectorySourceName, true>> = {}
  for (const raw of j.rows) {
    const row = parseDirectoryRow(raw)
    if (!row) {
      // a row that does not parse is not a row that is gone: its source is not the whole truth this time
      const src = KIND_SOURCE[String(obj(raw)?.kind)]
      if (src) incomplete[src] = true
      else for (const k of DIRECTORY_SOURCES) incomplete[k] = true
      continue
    }
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  return { home: parseHome(j.home), accountOrigin: parseAccountOrigin(j.accountOrigin), accountHint: parseAccountHint(j.accountHint), sources, rows, ...(Object.keys(incomplete).length ? { incomplete } : {}) }
}

// ── fallback: the older replies ─────────────────────────────────────────────────────────────

/** Role from an older organization row's label; anything not recognized is a member. */
export function roleFromLabel(l: UnitSharedLabel | null | undefined): DirectoryRole {
  const words = [l?.zh, l?.en].filter((x): x is string => !!x).map((x) => x.toLowerCase())
  if (words.some((w) => w.includes('owner') || w.includes('所有者') || w.includes('拥有者'))) return 'owner'
  if (words.some((w) => w.includes('admin') || w.includes('管理员'))) return 'admin'
  return 'member'
}

function rowFromLegacyUnit(raw: unknown): DirectoryRow | null {
  const u = obj(raw)
  // The older roster was used as is; keep its ids (any plain id), only refuse what could not be one
  if (!u || typeof u.id !== 'string' || !LEGACY_ID_RE.test(u.id)) return null
  const name = text(u.name, 200)
  if (!name) return null
  const device = parseDevice(u) ?? {}
  return {
    id: u.id, kind: 'device', name,
    icon: typeof u.icon === 'string' && u.icon ? u.icon.slice(0, 8) : null,
    platform: typeof u.platform === 'string' ? u.platform : null,
    group: null, role: 'owner', roleLabel: null, access: 'write',
    status: u.sleeping === true ? 'asleep' : u.online === true ? 'online' : 'offline',
    enter: [{ via: 'device' }],
    device,
  }
}

function rowFromShared(u: SharedUnit): DirectoryRow {
  const s = u.shared
  const enter: DirectoryEnter[] = []
  if (s.workspacePath) enter.push({ via: 'workspace', path: s.workspacePath })
  else if (s.enter === 'frame' && u.webUrl) enter.push({ via: 'frame', webUrl: u.webUrl })
  else if (s.open) enter.push({ via: 'space', plugin: s.open.plugin })
  return {
    id: u.id, kind: 'org-island', name: u.name, icon: u.icon, platform: u.platform,
    group: s.group, role: roleFromLabel(s.roleLabel), roleLabel: s.roleLabel,
    // The older reply cannot tell frozen from not-enabled: a row with no way in is not writable, no reason given.
    access: enter.length ? 'write' : null,
    // The older reply marks a sleeping Unit online and sleeping at once.
    status: u.sleeping ? 'asleep' : u.online ? 'online' : 'offline',
    enter,
  }
}

/**
 * The same directory from the older replies. A source an older reply cannot tell is unavailable
 * (unknown, the last rows stay), never empty or absent: the device roster has no public or personal source
 * (nor an organization one without the `shared` key), the entry roster has no device, organization or
 * personal source. Neither older reply has `home`: merge it with `keepHome`.
 */
export function directoryFromLegacy(input: { unitsJson?: unknown; webEntriesJson?: unknown }): UnitDirectory {
  const sources: DirectorySources = { devices: 'unavailable', orgs: 'unavailable', public: 'unavailable', personal: 'unavailable' }
  const rows: DirectoryRow[] = []
  const seen = new Set<string>()
  const push = (r: DirectoryRow | null) => { if (r && !seen.has(r.id)) { seen.add(r.id); rows.push(r) } }
  if (input.unitsJson !== undefined) {
    const j = obj(input.unitsJson)
    if (j && Array.isArray(j.units)) {
      sources.devices = 'ok'
      for (const u of j.units) push(rowFromLegacyUnit(u))
      if ('shared' in j) {
        const shared = parseSharedUnits(j)
        if (shared) { sources.orgs = 'ok'; for (const u of shared) push(rowFromShared(u)) }
      }
    }
  }
  if (input.webEntriesJson !== undefined) {
    const list = obj(input.webEntriesJson)?.entries
    if (Array.isArray(list)) {
      const before = rows.length
      for (const raw of list) {
        const e = obj(raw)
        if (!e || !validEntryUrl(e.url)) continue
        const id = text(e.id, 64)
        const name = label(e.name, 60)
        if (!id || !name || !ENTRY_ROW_ID_RE.test('entry:' + id)) continue
        if (rows.some((r) => r.enter.some((x) => x.via === 'entry' && x.url === e.url))) continue
        const status = STATUSES.has(e.status as DirectoryStatus) ? e.status as DirectoryStatus : 'unknown'
        push({
          id: 'entry:' + id, kind: 'public-island', name: name.zh || name.en || '', icon: null, platform: null,
          group: null, role: 'visitor', roleLabel: null, access: 'write', status,
          enter: [{ via: 'entry', url: e.url }],
          place: label(e.place, 60),
          names: name,
        })
      }
      // a list where nothing holds up is unreadable, as parseWebEntries has it; a list sent empty is ok
      if (!list.length || rows.length > before) sources.public = 'ok'
    }
  }
  return { home: null, accountOrigin: null, accountHint: null, sources, rows }
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────

export interface BridgeReply { status: number; json: unknown }
export type BridgeCall = () => Promise<BridgeReply | null | undefined>

export interface ReadDirectoryDeps {
  /** The new bridge (window.tangu.unitsDirectory); missing on an older Extend. */
  directory?: BridgeCall
  /** The older device roster (unitsList({ shared: true })). */
  legacyUnits?: BridgeCall
  /** The older public entry roster (unitWebEntries). */
  legacyWebEntries?: BridgeCall
}

export type ReadDirectoryResult =
  | { kind: 'ok'; directory: UnitDirectory; via: 'directory' | 'legacy' }
  /** 401: signed out. */
  | { kind: 'signedOut' }
  /** 5xx / network / timeout: keep what you had. */
  | { kind: 'unknown' }
  /** No directory bridge and no older one either. */
  | { kind: 'none' }

/** The bridge call failed because the channel does not exist (an older Extend: Electron's exact wording),
 *  not because of the network. Anything else is a failed read. */
export function isMissingChannelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  return /No handler registered for /.test(msg)
}

/**
 * New interface first. Falls back to the older replies only when: the new bridge is missing or its call
 * fails because the channel does not exist; the reply is 404; the reply is 200 with an object body that is
 * not v1-shaped. 401 is signed out; anything else (5xx, network, timeout, a 200 whose body could not be
 * read) is unknown and does not fall back.
 */
export async function readUnitDirectory(deps: ReadDirectoryDeps): Promise<ReadDirectoryResult> {
  if (deps.directory) {
    let reply: BridgeReply | null | undefined
    let fallback = false
    try { reply = await deps.directory() } catch (err) {
      if (!isMissingChannelError(err)) return { kind: 'unknown' }
      fallback = true
    }
    if (!fallback) {
      const status = reply?.status
      if (status === 401) return { kind: 'signedOut' }
      if (status === 200) {
        if (!obj(reply!.json)) return { kind: 'unknown' }
        const dir = parseUnitDirectory(reply!.json)
        if (dir) return { kind: 'ok', directory: dir, via: 'directory' }
      } else if (status !== 404) return { kind: 'unknown' }
    }
  }
  return readLegacy(deps)
}

async function readLegacy(deps: ReadDirectoryDeps): Promise<ReadDirectoryResult> {
  if (!deps.legacyUnits && !deps.legacyWebEntries) return { kind: 'none' }
  const input: { unitsJson?: unknown; webEntriesJson?: unknown } = {}
  for (const [call, key] of [[deps.legacyUnits, 'unitsJson'], [deps.legacyWebEntries, 'webEntriesJson']] as const) {
    if (!call) continue
    let reply: BridgeReply | null | undefined
    try { reply = await call() } catch { return { kind: 'unknown' } }
    if (reply?.status === 401) return { kind: 'signedOut' }
    if (reply?.status !== 200) return { kind: 'unknown' }
    input[key] = reply.json
  }
  return { kind: 'ok', directory: directoryFromLegacy(input), via: 'legacy' }
}

// ── per-source cache ────────────────────────────────────────────────────────────────────────

/**
 * Fold a fresh read into what the client had. Per source: ok replaces, absent clears, unavailable keeps
 * the previous rows of that source and marks them stale. `keepHome` (a read through the older replies,
 * which have no `home`): the previous home stays; otherwise the read's home is taken as is.
 */
export function mergeDirectory(prev: CachedDirectory | UnitDirectory | null, next: UnitDirectory, opts: { keepHome?: boolean } = {}): CachedDirectory {
  const stale: CachedDirectory['stale'] = {}
  const rows: DirectoryRow[] = []
  const seen = new Set<string>()
  const prevStale = (prev && 'stale' in prev ? prev.stale : {}) as CachedDirectory['stale']
  const fresh = new Set(next.rows.map((r) => r.id))
  for (const src of DIRECTORY_SOURCES) {
    const state = next.sources[src]
    // rows the reply actually brings are always taken (they win over a kept row of that id, whatever its kind)
    const from: DirectoryRow[] = next.rows.filter((r) => sourceOf(r.kind) === src)
    // Only a complete ok source may remove rows. Unavailable, or ok with rows that did not parse (incomplete):
    // the rest of the last rows stay, marked stale.
    if (state === 'unavailable' || (state === 'ok' && next.incomplete?.[src])) {
      const kept = prev ? prev.rows.filter((r) => sourceOf(r.kind) === src && !fresh.has(r.id)) : []
      from.push(...kept)
      if (kept.length || (state === 'unavailable' && prevStale[src])) stale[src] = true
    }
    for (const r of from) if (!seen.has(r.id)) { seen.add(r.id); rows.push(r) }
  }
  return {
    home: opts.keepHome ? prev?.home ?? null : next.home,
    accountOrigin: opts.keepHome ? prev?.accountOrigin ?? null : next.accountOrigin ?? null,
    accountHint: opts.keepHome ? prev?.accountHint ?? null : next.accountHint ?? null,
    sources: { ...next.sources }, rows, stale,
  }
}

// ── localStorage, keyed by account ──────────────────────────────────────────────────────────

const CACHE_PREFIX = 'forsion.unitDirectory:'
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { length?: number; key?: (i: number) => string | null }

export const directoryCacheKey = (accountId: string): string => CACHE_PREFIX + accountId

export function readDirectoryCache(store: KV | null, accountId: string | null | undefined): CachedDirectory | null {
  if (!store || !accountId) return null
  try {
    const raw = store.getItem(directoryCacheKey(accountId))
    if (!raw) return null
    const j = JSON.parse(raw) as { stale?: unknown }
    const dir = parseUnitDirectory(j)
    if (!dir) return null
    const st = obj(j.stale)
    const stale: CachedDirectory['stale'] = {}
    for (const k of DIRECTORY_SOURCES) if (st?.[k] === true) stale[k] = true
    return { ...dir, stale }
  } catch { return null }
}

export function writeDirectoryCache(store: KV | null, accountId: string | null | undefined, dir: CachedDirectory): void {
  if (!store || !accountId) return
  try { store.setItem(directoryCacheKey(accountId), JSON.stringify({ v: 1, home: dir.home, accountOrigin: dir.accountOrigin ?? null, accountHint: dir.accountHint ?? null, sources: dir.sources, rows: dir.rows, stale: dir.stale })) } catch { /* memory only */ }
}

/**
 * Cache id for an older web bridge that has no account id: its entry roster is the same for everyone, so it
 * may be kept under one shared key, public rows only (never organization or device rows).
 */
export const PUBLIC_CACHE_ID = '*public'

/** What may go under the shared key: the public rows, every other source unknown. */
export function publicOnlyDirectory(dir: CachedDirectory): CachedDirectory {
  return {
    home: null,
    accountOrigin: null,
    accountHint: null,
    sources: { devices: 'unavailable', orgs: 'unavailable', public: dir.sources.public, personal: 'unavailable' },
    rows: dir.rows.filter((r) => r.kind === 'public-island'),
    stale: dir.stale.public ? { public: true } : {},
  }
}

/** Sign-out / account switch: drop every account's cached directory (except `keepId`'s, when given). */
export function clearDirectoryCaches(store: KV | null, keepId?: string | null): void {
  if (!store) return
  try {
    const keys: string[] = []
    const keep = keepId ? directoryCacheKey(keepId) : null
    const n = typeof store.length === 'number' ? store.length : 0
    for (let i = 0; i < n; i++) { const k = store.key?.(i); if (k && k.startsWith(CACHE_PREFIX) && k !== keep) keys.push(k) }
    for (const k of keys) store.removeItem(k)
  } catch { /* nothing to clear */ }
}

// ── helpers for the panels ──────────────────────────────────────────────────────────────────

/** Labels: pick the UI language, falling back to the other one. */
export function pickLabel(l: UnitSharedLabel | null | undefined, lang: 'zh' | 'en'): string {
  if (!l) return ''
  return (lang === 'en' ? l.en || l.zh : l.zh || l.en) || ''
}

/** Own device rows as the older roster's UnitInfo (the desktop device rows keep their routing code). */
export function deviceUnitInfo(r: DirectoryRow): UnitInfo {
  const d = r.device ?? {}
  // no device way in after parsing: never routable (no online flag, no direct address to try)
  const routable = r.enter.some((e) => e.via === 'device')
  return {
    id: r.id, name: r.name, platform: r.platform, icon: r.icon,
    // Asleep keeps the older shape: online and sleeping (entering wakes it).
    online: routable && (r.status === 'online' || r.status === 'asleep'),
    ...(routable && r.status === 'asleep' ? { sleeping: true } : {}),
    ...(d.lastSeenAt !== undefined ? { lastSeenAt: d.lastSeenAt } : {}),
    ...(d.lanUrl !== undefined ? { lanUrl: d.lanUrl } : {}),
    ...(d.kind ? { kind: d.kind as UnitInfo['kind'] } : {}),
    ...(d.alias !== undefined ? { alias: d.alias } : {}),
    ...(d.registeredName !== undefined ? { registeredName: d.registeredName } : {}),
    ...(d.caps !== undefined ? { caps: d.caps } : {}),
    ...(d.capsAt !== undefined ? { capsAt: d.capsAt } : {}),
    ...(d.capsLive !== undefined ? { capsLive: d.capsLive } : {}),
  }
}

/**
 * The grey note a row needs on a client that can use only `usable` ways in:
 * its `blocked` reason first; otherwise, with none of its ways in usable here but a `device` or `space` one,
 * 'openOnDesktop'; otherwise nothing.
 */
export function rowHint(row: Pick<DirectoryRow, 'blocked' | 'enter'>, usable: readonly DirectoryEnter['via'][]): DirectoryBlocked | 'openOnDesktop' | null {
  if (row.blocked) return row.blocked
  if (row.enter.some((e) => usable.includes(e.via))) return null
  return row.enter.some((e) => e.via === 'device' || e.via === 'space') ? 'openOnDesktop' : null
}

/** Organization rows as the older roster's shared rows (the desktop panel's existing group).
 *  A row registered to this account (device way in) keeps its device details and is marked `device`. */
export function orgSharedUnit(r: DirectoryRow): SharedUnit | null {
  if (r.kind !== 'org-island' || !r.group) return null
  const ws = r.enter.find((e): e is Extract<DirectoryEnter, { via: 'workspace' }> => e.via === 'workspace')
  const frame = r.enter.find((e): e is Extract<DirectoryEnter, { via: 'frame' }> => e.via === 'frame')
  const space = r.enter.find((e): e is Extract<DirectoryEnter, { via: 'space' }> => e.via === 'space')
  const viaDevice = !!r.device && r.enter.some((e) => e.via === 'device')
  const base: UnitInfo = viaDevice ? deviceUnitInfo(r)
    : { id: r.id, name: r.name, platform: r.platform, icon: r.icon, online: r.status === 'online' || r.status === 'asleep', ...(r.status === 'asleep' ? { sleeping: true } : {}) }
  // no label from the service: say no role at all (the protocol value is not wording)
  const roleLabel = r.roleLabel ?? { zh: '', en: '' }
  const common = { group: r.group, roleLabel, ...(viaDevice ? { device: true } : {}), ...(r.blocked ? { blocked: r.blocked } : {}), ...(r.status === 'unknown' ? { statusUnknown: true } : {}) }
  if (ws) return { ...base, shared: { ...common, enter: 'none', workspacePath: ws.path } }
  if (frame) return { ...base, webUrl: frame.webUrl, shared: { ...common, enter: 'frame' } }
  return { ...base, shared: { ...common, enter: 'none', ...(space ? { open: { kind: 'space' as const, plugin: space.plugin } } : {}) } }
}
