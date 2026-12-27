/**
 * The Store's "Add-ons" tab on a plugin's detail page (plugin add-ons, read only): the add-ons other people built on
 * this plugin. Reads GET /api/market/items/:id/addons (public; the server only answers while its market_addons switch
 * is on) through the signed-in cloud fetch, like the discussion tab's account requests.
 *
 * Whether the tab exists at all comes from GET /api/features (`market_addons === true`), read once per app session:
 * an older server or a switched-off one keeps the detail page exactly as before, and opening a detail page never adds
 * a request that is bound to fail. Signed out, the cloud fetch answers 401 without going to the network, so the tab
 * simply stays away until the next detail page after signing in.
 */
import { isSourceCardId } from '../../../shared/storeSources'
import { marketAccountRequest } from './marketDiscussion'
import { accountSyncDisabled } from './accountSyncOff'
import type { MarketCard } from '../types'

export type AddonKind = 'content' | 'feature' | 'adapter'
/** Tab order on the page: content, feature, adapter. Anything else the server sends goes under "Other". */
export const ADDON_KINDS: readonly AddonKind[] = ['content', 'feature', 'adapter']
export const ADDON_SORTS = ['default', 'new', 'subscribers', 'updated'] as const
export type AddonSort = typeof ADDON_SORTS[number]
export const ADDON_PAGE_SIZE = 20

export interface AddonAbsorbed {
  /** Version of the original plugin that says it has this add-on built in (null = it did not say which). */
  version: string | null
  /** same = this very release is built in; other = another release of it is; unknown = cannot tell which. */
  match: 'same' | 'other' | 'unknown'
}
/**
 * What an add-on changes on its original plugin, as the server read it from the package it approved (S7b).
 * `code: true` = it also hooks in from its code, which no list can show: never draw that as "changes nothing".
 * null = the server does not know (approved before the switch, or the package changed since).
 */
export interface AddonTouches { code: boolean; commands: { count: number; names: string[] } | null }
/** A content add-on's files (what it hands over; the server checked it has no code). */
export interface AddonContentFacts { files: number; bytes: number }
export interface MarketAddon {
  id: string
  name: string
  summary: string
  author: string
  latestVersion: string | null
  /** Kind as the server sent it; `isKnownKind` tells whether it is one of ours. */
  kind: string
  subscribers: number
  pinned: boolean
  recommended: boolean
  byAuthor: boolean
  absorbed: AddonAbsorbed | null
  /** Not for content add-ons; null = not known (nothing to draw). */
  touches: AddonTouches | null
  /** Content add-ons only. */
  content: AddonContentFacts | null
  /** The card as the server sent it: opening its own detail page goes through the store's usual path. */
  card: MarketCard
  /** Store review mark and whether the package has runnable code; absent when the server didn't say. */
  reviewed?: boolean
  hasCode?: boolean
}
export interface MarketAddonsPage {
  closed: boolean
  /** all + per kind (as the server counts; hidden add-ons are not counted). */
  counts: Record<string, number>
  items: MarketAddon[]
  /** Paged answers carry these; an unpaged one is the whole list. */
  total: number
  page: number
  pageSize: number
}
export interface AddonQuery { kind?: AddonKind | null; sort?: AddonSort; page?: number; pageSize?: number }

export const isKnownKind = (kind: string): kind is AddonKind => (ADDON_KINDS as readonly string[]).includes(kind)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** `touches` as the server sends it; anything else = not known. Names: short command ids, at most 16 (the server's cap). */
export function touchesOf(raw: unknown): AddonTouches | null {
  if (!raw || typeof raw !== 'object' || typeof (raw as { code?: unknown }).code !== 'boolean') return null
  const r = raw as { code: boolean; commands?: unknown }
  const c = r.commands && typeof r.commands === 'object' ? r.commands as { count?: unknown; names?: unknown } : null
  const names = Array.isArray(c?.names) ? c!.names.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 16) : []
  const count = typeof c?.count === 'number' && Number.isFinite(c.count) && c.count > 0 ? Math.floor(c.count) : names.length
  return { code: r.code, commands: count > 0 ? { count, names } : null }
}
export function contentFactsOf(raw: unknown): AddonContentFacts | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { files?: unknown; bytes?: unknown }
  return typeof r.files === 'number' && typeof r.bytes === 'number' && r.files >= 0 && r.bytes >= 0 ? { files: Math.floor(r.files), bytes: Math.floor(r.bytes) } : null
}

function absorbedOf(raw: unknown, parentId: string): AddonAbsorbed | null {
  if (!Array.isArray(raw)) return null
  const hit = raw.find((x) => x && typeof x === 'object' && (x as { parentId?: unknown }).parentId === parentId) as { version?: unknown; match?: unknown } | undefined
  if (!hit) return null
  const match = hit.match === 'same' || hit.match === 'other' ? hit.match : 'unknown'
  return { version: typeof hit.version === 'string' && hit.version ? hit.version : null, match }
}

/** One add-on card as the server sent it (the add-ons list, a collection's entries); null = not a card. */
export function addonOfCard(raw: unknown, parentId: string): MarketAddon | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = str(r.id)
  if (!id) return null
  const addon = r.addon && typeof r.addon === 'object' ? (r.addon as { kind?: unknown }) : {}
  const kind = str(addon.kind)
  return {
    id,
    name: str(r.name) || id,
    summary: str(r.summary),
    author: str(r.author),
    latestVersion: str(r.latestVersion) || null,
    kind,
    subscribers: num(r.subscribers),
    pinned: r.pinned === true,
    recommended: r.recommended === true,
    byAuthor: r.byAuthor === true,
    absorbed: absorbedOf(r.absorbedBy, parentId),
    touches: kind === 'content' ? null : touchesOf(r.touches),
    content: kind === 'content' ? contentFactsOf(r.content) : null,
    card: raw as MarketCard,
    ...(typeof r.reviewed === 'boolean' ? { reviewed: r.reviewed } : {}),
    ...(typeof r.hasCode === 'boolean' ? { hasCode: r.hasCode } : {}),
  }
}

/** Parse one answer defensively: anything that is not the shape we know reads as a failed load, never as half a list. */
export function parseAddonsPage(json: unknown, parentId: string, asked: { page: number; pageSize: number }): MarketAddonsPage {
  if (!json || typeof json !== 'object' || !Array.isArray((json as { items?: unknown }).items)) throw new Error('Unexpected add-ons answer')
  const body = json as { closed?: unknown; counts?: unknown; items: unknown[]; total?: unknown; page?: unknown; pageSize?: unknown }
  const counts: Record<string, number> = {}
  if (body.counts && typeof body.counts === 'object') for (const [k, v] of Object.entries(body.counts as Record<string, unknown>)) counts[k] = num(v)
  const items = body.items.flatMap((raw): MarketAddon[] => { const x = addonOfCard(raw, parentId); return x ? [x] : [] })
  const total = typeof body.total === 'number' ? num(body.total) : items.length
  return { closed: body.closed === true, counts, items, total, page: num(body.page) || asked.page, pageSize: num(body.pageSize) || asked.pageSize }
}

export function addonsPath(itemId: string, q: AddonQuery = {}): string {
  const params = new URLSearchParams()
  if (q.kind) params.set('kind', q.kind)
  params.set('sort', q.sort ?? 'default')
  params.set('page', String(q.page ?? 1))
  params.set('pageSize', String(q.pageSize ?? ADDON_PAGE_SIZE))
  return `/market/items/${encodeURIComponent(itemId)}/addons?${params.toString()}`
}

/** One page of a plugin's add-ons. `kind` null = all kinds. */
export async function listMarketAddons(itemId: string, q: AddonQuery = {}): Promise<MarketAddonsPage> {
  const page = q.page ?? 1
  const pageSize = q.pageSize ?? ADDON_PAGE_SIZE
  return parseAddonsPage(await marketAccountRequest<unknown>(addonsPath(itemId, { ...q, page, pageSize })), itemId, { page, pageSize })
}

/** The whole list (no paging), for the "Other" tab whose kinds the server cannot filter by. */
export async function listAllMarketAddons(itemId: string, sort: AddonSort): Promise<MarketAddonsPage> {
  const json = await marketAccountRequest<unknown>(`/market/items/${encodeURIComponent(itemId)}/addons?sort=${encodeURIComponent(sort)}`)
  return parseAddonsPage(json, itemId, { page: 1, pageSize: 0 })
}

const SUPPORT_KEEP_MS = 10 * 60_000
const SUPPORT_RETRY_MS = 60_000
let support: { at: number; keep: number; pending: boolean; value: Promise<boolean> } | null = null
/**
 * Does this server show add-ons? Read from /features through the account bridge: 200 → `market_addons === true`,
 * 404 (a server older than /features) → no; both kept for 10 minutes, so a switch flipped on the server shows up
 * without a restart. Signed out (the bridge answers 401 without a request) is asked again on the next detail page;
 * offline / 5xx count as "no" for a minute, so a broken network does not cost a failing request per detail page.
 * Subscribed add-ons live in the account, so an organization's Unit (no account sync) has none: always no, no request.
 * Never rejects.
 */
export function marketAddonsSupported(now = Date.now()): Promise<boolean> {
  if (accountSyncDisabled()) return Promise.resolve(false)
  if (support && (support.pending || now - support.at < support.keep)) return support.value
  const entry = { at: now, keep: 0, pending: true, value: Promise.resolve(false) }
  entry.value = (async () => {
    const fetch = window.tangu?.cloudFetch
    if (!fetch) return false
    try {
      const r = await fetch({ path: '/features' })
      if (r.status === 200 || r.status === 404) { entry.keep = SUPPORT_KEEP_MS; return r.status === 200 && r.json?.market_addons === true }
      if (r.status !== 401) entry.keep = SUPPORT_RETRY_MS
    } catch {
      entry.keep = SUPPORT_RETRY_MS
    }
    return false
  })().finally(() => { entry.pending = false })
  support = entry
  return entry.value
}
/** The list said the switch is off or the user is signed out: ask /features again on the next detail page. */
export function forgetMarketAddonsSupport(): void { support = null }
/** Tests only. */
export const resetMarketAddonsSupport = forgetMarketAddonsSupport

/** A Store plugin that can have add-ons: a Forsion note plugin from the Store, not a store-source card, not an add-on itself. */
export function canHaveAddons(item: { id: string; type?: string; addon?: unknown } | null | undefined): boolean {
  return !!item && item.type === 'amadeus-plugin' && !isSourceCardId(item.id) && !item.addon
}

