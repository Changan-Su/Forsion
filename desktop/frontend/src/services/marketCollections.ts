/**
 * Store collections (plugin add-ons, phase 3 C6): a list of add-ons on one plugin that someone put together, kept under
 * that plugin. Only references: an entry whose add-on was taken down stays in the list, greyed. Reviewed before it is
 * public; until then only its owner sees it (and can still subscribe to it). Everything is behind the server's
 * `market_addons` switch (404 when it is off), so it only shows inside the plugin's "Add-ons" tab.
 *
 * Server:
 *   GET    /market/items/:parentId/collections          { closed, items: [{ id, name, summary, owner, items, available, subscribers }] }
 *   GET    /market/collections/:id                       { id, parent, owner, name, summary, description, subscribers, items: [{ addonId, note, available, reason, item }], mine?, status?, reviewNote?, rev?, textReview?, visibility? }
 *   GET    /market/mine/collections                      { limit, itemsMax, items: [summary + parent + status …] }
 *   POST   /market/collections                           { parentId, name, summary, description, items } → the owner's view (pending)
 *   PATCH  /market/collections/:id                       { name?, summary?, description?, rev } (an approved one keeps its old text public until reviewed)
 *   PUT    /market/collections/:id/items                 { items: [{ addonId }], rev } (takes effect at once, no review)
 *   DELETE /market/collections/:id
 *   POST   /market/collections/:id/subscribe             one click: subscribes every entry available now, records the collection
 *                                                        S9: body { skip: [ids] } = not these (never sent unless the server says it takes it)
 *   POST   /market/mine/:parentId/collections/:id/report the original plugin's author only
 *   S9, only once GET /market/mine says `collectionSubscriptions: true`:
 *   GET    /market/subscriptions/collections             { items: [{ collectionId, available, reason, collection, seen, items, newItems }] }
 *   PUT    /market/collections/:id/seen                  { seen: [ids] } replaces the whole list (only ids still in the collection)
 *   DELETE /market/collections/:id/subscription          the collection only; its add-ons stay subscribed
 *
 * Subscribing to a collection (`runCollectionPlan`): the plan says per entry what happens on this device (installs,
 * already here, or skipped and why: taken down, your own, does not fit here, its original cannot be installed; a content
 * add-on with no local vault open or an unreadable placement record). Missing originals are installed first; then the
 * one-click call records the collection and subscribes. A server that takes a skip list (S9, asked right before the call)
 * gets the entries this device skips and never subscribes them; an older one subscribes them too, and they are taken off
 * the account again (never ones that were subscribed before; anything the server subscribed that the card did not show
 * is taken off on either kind). When that question cannot be answered right then, nothing is subscribed and the card stays
 * to try again. Then each entry installs through the Store, one by one, the account checked before each
 * (a content add-on: its files go into the vault the card showed, C7; one already in this vault is only subscribed). A
 * failed entry does not undo the others.
 *
 * "N new" on a subscribed collection: an S9 server lists the account's subscribed collections with their new entries
 * (the same on every device) and keeps what was seen (`seen`, replaced whole). An older one does not, so this device
 * remembers, per account, which entries each collection had when it was subscribed (still written on S9, never read
 * there). New entries are offered, never installed quietly; subscribing to them goes entry by entry (another one-click
 * call would subscribe again what the user dropped since). The restore never reads collections.
 */
import { compareAppVersions, marketplaceCompatibility } from '../../../shared/marketplace'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import type { MarketCard } from '../types'
import type { ContentHere } from './marketContent'
import {
  accountCall, SubscriptionError, baseState, isContentAddon, readMissingBase, subscribeAddon, unsubscribeAddon,
  type AddonParentRef, type BaseRead,
} from './marketSubscriptions'

export type CollectionStatus = 'pending' | 'approved' | 'rejected'
/** A card in an entry: the add-on as listed now, or its last public snapshot (no `addon`) once it was taken down. */
export type CollectionCard = MarketCard & { digest?: string | null; addon?: { kind?: string; parents?: AddonParentRef[] }; subscribed?: boolean; absorbedBy?: unknown }
export interface CollectionSummary { id: string; name: string; summary: string; owner: string; items: number; available: number; subscribers: number }
export interface CollectionEntry {
  addonId: string; note: string | null; available: boolean; reason: string | null; item: CollectionCard | null
  /** S9: what the server read for the add-on row (`absorbedBy`, `touches`), beside the card; absent on older servers. */
  facts?: { absorbedBy?: unknown; touches?: unknown }
}
export interface CollectionParent { id: string; name: string; installSlug: string | null; packageId: string | null }
export interface CollectionReview {
  status: CollectionStatus
  reviewNote: string | null
  rev: number
  /** An approved collection's text change: waiting for review, or refused (with the reason). */
  textReview: { pending?: boolean; rejected?: boolean; note?: string } | null
  /** Why it is not listed under its plugin (null = listed). */
  hiddenBecause: string | null
}
export interface CollectionDetail extends Omit<CollectionSummary, 'items' | 'available'> {
  parent: CollectionParent | null
  description: string
  items: CollectionEntry[]
  /** The owner's view: its review state. */
  mine: (CollectionReview) | null
}
export interface MyCollection extends CollectionSummary, CollectionReview { parent: CollectionParent | null }
/** `skipped` only comes back when a skip list was sent (S9). */
export type OneClickResult = 'subscribed' | 'already' | 'unavailable' | 'limit' | 'skipped'
export interface OneClickAnswer {
  items: Array<{ addonId: string; result: OneClickResult; reason: string | null }>
  /** Only when the server took a skip list: how many it skipped, and the skipped ids no longer in the collection. */
  skipped?: number
  skipIgnored?: string[]
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)
const bad = (): Error => Object.assign(new Error('Unexpected collections answer'), { status: 0 })

function parentOf(raw: unknown): CollectionParent | null {
  const p = obj(raw)
  return p && str(p.id) ? { id: str(p.id), name: str(p.name), installSlug: str(p.installSlug) || null, packageId: str(p.packageId) || null } : null
}
function summaryOf(r: Record<string, unknown>): CollectionSummary {
  return { id: str(r.id), name: str(r.name) || str(r.id), summary: str(r.summary), owner: str(r.owner), items: num(r.items), available: num(r.available), subscribers: num(r.subscribers) }
}
function reviewOf(r: Record<string, unknown>): CollectionReview {
  const tr = obj(r.textReview)
  const vis = obj(r.visibility)
  const status = r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending'
  return {
    status, reviewNote: str(r.reviewNote) || null, rev: num(r.rev),
    textReview: tr ? { pending: tr.pending === true, rejected: tr.rejected === true, note: str(tr.note) } : null,
    hiddenBecause: vis && vis.listed === false ? str(vis.reason) || 'unknown' : null,
  }
}
export function parseCollectionList(json: unknown): { closed: boolean; items: CollectionSummary[] } {
  const j = obj(json)
  if (!j || !Array.isArray(j.items)) throw bad()
  return { closed: j.closed === true, items: j.items.flatMap((x) => { const r = obj(x); return r && str(r.id) ? [summaryOf(r)] : [] }) }
}
export function parseCollectionDetail(json: unknown): CollectionDetail {
  const j = obj(json)
  if (!j || !str(j.id) || !Array.isArray(j.items)) throw bad()
  return {
    id: str(j.id), name: str(j.name) || str(j.id), summary: str(j.summary), owner: str(j.owner), subscribers: num(j.subscribers),
    parent: parentOf(j.parent), description: str(j.description),
    items: j.items.flatMap((x): CollectionEntry[] => {
      const r = obj(x)
      if (!r || !str(r.addonId)) return []
      const raw = obj(r.item) && str((r.item as { id?: unknown }).id) ? r.item as CollectionCard : null
      // Store review mark and code flag: read off the card, or off the entry row when the card leaves them out.
      const item = raw && ((typeof raw.reviewed !== 'boolean' && typeof r.reviewed === 'boolean') || (typeof raw.hasCode !== 'boolean' && typeof r.hasCode === 'boolean'))
        ? { ...raw, ...(typeof raw.reviewed !== 'boolean' && typeof r.reviewed === 'boolean' ? { reviewed: r.reviewed } : {}), ...(typeof raw.hasCode !== 'boolean' && typeof r.hasCode === 'boolean' ? { hasCode: r.hasCode } : {}) }
        : raw
      const facts = Object.hasOwn(r, 'absorbedBy') || Object.hasOwn(r, 'touches')
        ? { ...(Object.hasOwn(r, 'absorbedBy') ? { absorbedBy: r.absorbedBy } : {}), ...(Object.hasOwn(r, 'touches') ? { touches: r.touches } : {}) } : null
      return [{ addonId: str(r.addonId), note: str(r.note) || null, available: r.available === true, reason: str(r.reason) || null, item, ...(facts ? { facts } : {}) }]
    }),
    mine: j.mine === true ? reviewOf(j) : null,
  }
}
export function parseMyCollections(json: unknown): { limit: number; itemsMax: number; items: MyCollection[] } {
  const j = obj(json)
  if (!j || !Array.isArray(j.items)) throw bad()
  return {
    limit: num(j.limit), itemsMax: num(j.itemsMax),
    items: j.items.flatMap((x) => { const r = obj(x); return r && str(r.id) ? [{ ...summaryOf(r), ...reviewOf(r), parent: parentOf(r.parent) }] : [] }),
  }
}
const ONE_CLICK: readonly string[] = ['subscribed', 'already', 'unavailable', 'limit', 'skipped']
export function parseOneClick(json: unknown): OneClickAnswer {
  const j = obj(json)
  if (!j || !Array.isArray(j.items)) throw bad()
  return {
    items: j.items.flatMap((x) => {
      const r = obj(x)
      const result = r?.result
      if (!r || !str(r.addonId) || typeof result !== 'string' || !ONE_CLICK.includes(result)) return []
      return [{ addonId: str(r.addonId), result: result as OneClickResult, reason: str(r.reason) || null }]
    }),
    ...(typeof j.skipped === 'number' ? { skipped: num(j.skipped) } : {}),
    ...(Array.isArray(j.skipIgnored) ? { skipIgnored: j.skipIgnored.filter((x): x is string => typeof x === 'string' && !!x) } : {}),
  }
}

const enc = encodeURIComponent
export const listCollections = async (parentId: string) => parseCollectionList(await accountCall<unknown>(`/market/items/${enc(parentId)}/collections`))
export const getCollection = async (id: string) => parseCollectionDetail(await accountCall<unknown>(`/market/collections/${enc(id)}`))
export const myCollections = async () => parseMyCollections(await accountCall<unknown>('/market/mine/collections'))
export interface CollectionText { name: string; summary: string; description: string }
export const createCollection = async (parentId: string, text: CollectionText, items: string[], account?: string) =>
  parseCollectionDetail(await accountCall<unknown>('/market/collections', 'POST', { parentId, ...text, items: items.map((addonId) => ({ addonId })) }, account))
/** Only the fields given (an empty change is refused by the server, so the caller sends none then). */
export const editCollectionText = async (id: string, text: Partial<CollectionText>, rev: number, account?: string) =>
  parseCollectionDetail(await accountCall<unknown>(`/market/collections/${enc(id)}`, 'PATCH', { ...text, rev }, account))
/** Notes are not sent: the server keeps an entry's note when the entry stays. */
export const replaceCollectionItems = async (id: string, items: string[], rev: number, account?: string) =>
  parseCollectionDetail(await accountCall<unknown>(`/market/collections/${enc(id)}/items`, 'PUT', { items: items.map((addonId) => ({ addonId })), rev }, account))
export const deleteCollection = (id: string, account?: string) => accountCall<unknown>(`/market/collections/${enc(id)}`, 'DELETE', undefined, account)
/** `skip` (S9) only when the server said it takes one (`collectionSubsNow`): an older server ignores it and subscribes them too. */
export const subscribeCollection = async (id: string, skip?: readonly string[] | null, account?: string) => {
  const path = `/market/collections/${enc(id)}/subscribe`
  return parseOneClick(await accountCall<unknown>(path, 'POST', skip ? { skip: [...skip] } : undefined, account))
}
/** The same reasons as reporting an add-on (server ADDON_REPORT_REASONS). */
export const REPORT_REASONS = ['spam', 'malicious', 'broken', 'misleading', 'infringement', 'other'] as const
export const REPORT_DETAIL_MAX = 2000
export const reportCollection = (parentId: string, id: string, reason: typeof REPORT_REASONS[number], detail: string, account?: string) =>
  accountCall<{ duplicate?: boolean }>(`/market/mine/${enc(parentId)}/collections/${enc(id)}/report`, 'POST', { reason, ...(detail.trim() ? { detail: detail.trim() } : {}) }, account)

// ── The account's subscribed collections (S9) ──
/** Why a subscribed collection cannot be used now (server `followReason`). */
export const SUBSCRIBED_GONE = ['deleted', 'parent_gone', 'parent_unavailable', 'parent_closed', 'unlisted', 'rejected'] as const
export interface SubscribedCollection {
  caps?: string[]
  id: string
  subscribedAt: string
  available: boolean
  reason: string | null
  /** The name / summary / owner as now; for one that cannot be used, as when it was last subscribed. */
  name: string
  summary: string
  owner: string
  parentId: string | null
  parent: CollectionParent | null
  seen: string[]
  /** Its entries now; null = it cannot be used (not known, which is not "none"). */
  items: string[] | null
  newItems: string[]
}
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])
export function parseSubscribedCollections(json: unknown): SubscribedCollection[] {
  const j = obj(json)
  if (!j || !Array.isArray(j.items)) throw bad()
  return j.items.flatMap((x): SubscribedCollection[] => {
    const r = obj(x)
    const id = str(r?.collectionId)
    if (!r || !id) return []
    const c = obj(r.collection) ?? {}
    const available = r.available === true
    const items = available && Array.isArray(r.items) ? ids(r.items) : null
    return [{
      id, subscribedAt: str(r.subscribedAt), available, reason: available ? null : str(r.reason) || 'unknown',
      name: str(c.name) || id, summary: str(c.summary), owner: str(c.owner), parentId: str(c.parentId) || null, parent: parentOf(c.parent),
      seen: ids(r.seen), items, newItems: items ? ids(r.newItems).filter((n) => items.includes(n)) : [],
    }]
  })
}
// Keep capabilities with the list that supplied them, including an empty list.
// Opening a detail or confirming a card must not trigger a discovery GET.
let loaded: { account: string; caps: string[] } | undefined
export const collectionCaps = (account: string) => loaded?.account === account ? loaded.caps : []
export const listSubscribedCollections = async (account?: string) => {
  loaded = undefined
  const raw = await accountCall<unknown>('/market/subscriptions/collections')
  const list = parseSubscribedCollections(raw)
  const caps = ids(obj(raw)?.caps)
  if (account) loaded = { account, caps }
  return caps.length ? list.map((s) => ({ ...s, caps })) : list
}
export const setCollectionSeen = (id: string, seen: readonly string[], account?: string, action: 'seen' | 'add' | 'remove' = 'seen') =>
  accountCall<unknown>(`/market/collections/${enc(id)}/seen`, 'PUT', { [action]: [...new Set(seen)] }, account)

export function seenRemovals(answer: OneClickAnswer, results: RunResult[]): string[] {
  const temporary = new Set(results.filter((r) => r.skip === 'baseUnreadable' || r.skip === 'contentUnknown').map((r) => r.addonId))
  return answer.items.filter((r) => r.result === 'skipped' && temporary.has(r.addonId)).map((r) => r.addonId)
}
/** The collection only: the add-ons in it stay subscribed. */
export const unsubscribeCollection = (id: string, account?: string) => accountCall<unknown>(`/market/collections/${enc(id)}/subscription`, 'DELETE', undefined, account)
/** "Not now" on a collection's new entries: everything in it now is seen. */
export const seenAll = (s: SubscribedCollection): string[] => [...(s.items ?? [])]
/** After subscribing to its new entries one by one: what was seen before plus the ones handled now (not those left to
 *  try again), in the collection's order, only ids in it now (`current`). Anything else stays new. */
export const seenAfterEach = (s: SubscribedCollection, current: readonly string[], handled: ReadonlySet<string>): string[] =>
  current.filter((id) => s.seen.includes(id) || handled.has(id))
/**
 * After the one click with a skip list: the server counted every entry it has now as seen. Entries left to try again, and
 * any the card did not show (added meanwhile), are not seen yet: the whole list without them, or null when nothing
 * differs (no request).
 */
export function seenAfterOneClick(answer: OneClickAnswer, shown: ReadonlySet<string>, again: ReadonlySet<string>): string[] | null {
  const all = answer.items.map((x) => x.addonId)
  const seen = all.filter((id) => shown.has(id) && !again.has(id))
  return seen.length === all.length ? null : seen
}

// ── This device's record of subscribed collections, per account ──
const KEY = 'forsion.addonCollections.v1'
export interface CollectionRecord { id: string; parentId: string | null; name: string; known: string[]; at: number }
function readAll(): Record<string, Record<string, CollectionRecord>> {
  try { const all = JSON.parse(localStorage.getItem(KEY) || '{}'); return all && typeof all === 'object' ? all : {} } catch { return {} }
}
function writeAccount(account: string, fn: (r: Record<string, CollectionRecord>) => void): void {
  try {
    const all = readAll()
    const mine = all[account] && typeof all[account] === 'object' ? all[account] : {}
    fn(mine)
    all[account] = mine
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch { /* private mode: nothing remembered, no "new" hints */ }
}
export function collectionRecords(account: string): CollectionRecord[] {
  const mine = readAll()[account]
  return mine && typeof mine === 'object' ? Object.values(mine).filter((r) => r && typeof r.id === 'string' && Array.isArray(r.known)) : []
}
/** Remember a subscribed collection with every entry it has now (taken down and skipped ones too: only later ones are "new"). */
export function rememberCollection(account: string, c: { id: string; parentId: string | null; name: string }, entries: readonly string[]): void {
  writeAccount(account, (r) => {
    const old = r[c.id]
    r[c.id] = { id: c.id, parentId: c.parentId, name: c.name, known: [...new Set([...(old?.known ?? []), ...entries])], at: Date.now() }
  })
}
export function forgetCollection(account: string, id: string): void { writeAccount(account, (r) => { delete r[id] }) }
/** Results that leave an entry to try again (not counted as seen): not subscribed for a reason that may pass, or skipped
 *  because an original could not be read. */
export const retryLater = (r: { outcome: string; skip: PlanSkip | null }): boolean =>
  r.outcome === 'failed' || r.outcome === 'limit' || r.outcome === 'baseFailed' || r.outcome === 'movedBefore' || r.skip === 'baseUnreadable'
/** Entries of a subscribed collection this device has not offered yet. */
export const newEntries = (rec: CollectionRecord, detail: CollectionDetail): CollectionEntry[] => detail.items.filter((e) => !rec.known.includes(e.addonId))

// ── What subscribing does on this device ──
export type PlanSkip =
  | 'unavailable' // taken down / deleted / no longer on this plugin (server reason in `reason`)
  | 'content' // a content add-on where content cannot be placed (no `ctx.content`: phones, the web)
  | 'noVault' // a content add-on, and no local vault is open (or an online one is)
  | 'contentUnknown' // a content add-on, and whether it is in this vault cannot be told (the placement record is unreadable)
  | 'mine' // the user made it
  | 'version' | 'platform' // this Forsion / this system does not fit
  | 'noBase' | 'baseOld' | 'basePlaceholder' | 'baseClosed' // an original plugin: none named, too old here, not installable, add-ons closed
  | 'baseUnavailable' // a missing original cannot be installed from the Store (does not fit here / could not be read)
  | 'baseStoreOld' // a missing original's Store version is below what this entry needs (`storeOld`)
  | 'baseUnreadable' // a missing original's details could not be read now: try again later (never counted as seen)
export interface PlanEntry {
  addonId: string
  card: CollectionCard | null
  /** install = subscribe + install here (a content add-on: place its files in this vault); here = subscribe, already
   *  installed here (content: already in this vault); skip = neither. */
  action: 'install' | 'here' | 'skip'
  skip: PlanSkip | null
  /** The server's reason (unavailable) or the original plugin in question (its name). */
  detail: string | null
  /** Missing originals this entry waits for (their package ids). */
  needs: string[]
  /** baseStoreOld: the Store's version of the original and what this entry needs. */
  storeOld?: { version: string; need: string }
}
/** How a missing original reads from the Store; `unreadable` = its details could not be read (404, offline, timeout):
 *  not known, which is not "does not fit" — the entries needing it are left to try again later. */
export type PlanBaseRead = BaseRead | { ok: false; problem: 'unreadable'; name: string }
export interface PlanBase { p: AddonParentRef; name: string; read: PlanBaseRead | null }
export interface CollectionPlan { entries: PlanEntry[]; bases: PlanBase[] }
export interface PlanContext {
  mine: ReadonlySet<string>
  plugins: readonly AmadeusPlugin[]
  installed: (slug: string) => boolean
  appVersion: string
  platform: string
  /** How each missing original reads in the Store (by package id); absent = not read yet. */
  baseReads?: ReadonlyMap<string, PlanBaseRead>
  baseName?: (p: AddonParentRef) => string
  /** How a content add-on stands in the vault open now (C7); absent = content cannot be placed here (skipped). */
  content?: (addonId: string) => ContentHere | 'asking'
}

export function planCollection(entries: readonly CollectionEntry[], ctx: PlanContext): CollectionPlan {
  const bases = new Map<string, PlanBase>()
  const out = entries.map((e): PlanEntry => {
    const card = e.item
    const skip = (why: PlanSkip, detail: string | null = null): PlanEntry => ({ addonId: e.addonId, card, action: 'skip', skip: why, detail, needs: [] })
    if (!e.available || !card || !card.addon) return skip('unavailable', e.reason)
    const content = isContentAddon(card)
    if (content && !ctx.content) return skip('content')
    if (ctx.mine.has(e.addonId)) return skip('mine')
    if (content) {
      // files in this vault, never a plugin: already there (placed from here, or a folder of the same name) = only subscribed
      const here = ctx.content!(e.addonId)
      if (here === 'noVault') return skip('noVault')
      if (here === 'unknown' || here === 'asking') return skip('contentUnknown')
      if (here === 'placed' || here === 'there') return { addonId: e.addonId, card, action: 'here', skip: null, detail: null, needs: [] }
    } else if (card.installSlug && ctx.installed(card.installSlug)) return { addonId: e.addonId, card, action: 'here', skip: null, detail: null, needs: [] }
    const fit = marketplaceCompatibility(card, ctx.appVersion, ctx.platform)
    if (fit === 'version' || fit === 'platform') return skip(fit)
    const parents = Array.isArray(card.addon.parents) ? card.addon.parents : []
    if (!parents.length) return skip('noBase')
    const needs: string[] = []
    for (const p of parents) {
      const name = ctx.baseName?.(p) ?? (p.name || p.packageId)
      if (p.placeholder) return skip('basePlaceholder', name)
      if (p.addonsClosed) return skip('baseClosed', name)
      const st = baseState(p, ctx.plugins)
      if (st === 'old') return skip('baseOld', name)
      if (st === 'missing') {
        const read = ctx.baseReads?.get(p.packageId) ?? null
        if (read && !read.ok) return skip(read.problem === 'unreadable' ? 'baseUnreadable' : 'baseUnavailable', name)
        // the Store's version against this entry's own need (another entry needing a newer one does not rule this one out)
        const latest = read?.ok ? read.card.latestVersion : null
        if (latest && p.minVersion && (compareAppVersions(latest, p.minVersion) ?? 0) < 0) return { ...skip('baseStoreOld', name), storeOld: { version: latest, need: p.minVersion } }
        // shown once: the strictest need of the entries that take it
        const prev = bases.get(p.packageId)
        if (!prev || (p.minVersion && (!prev.p.minVersion || (compareAppVersions(p.minVersion, prev.p.minVersion) ?? 0) > 0))) bases.set(p.packageId, { p, name, read })
        needs.push(p.packageId)
      }
    }
    return { addonId: e.addonId, card, action: 'install', skip: null, detail: null, needs }
  })
  // an original only some entries need, but which one entry already ruled out: still installed for the others
  const used = new Set(out.flatMap((x) => x.needs))
  return { entries: out, bases: [...bases.values()].filter((b) => used.has(b.p.packageId)).map((b) => {
    // the strictest need among the entries that still take it (one ruled out by its own need no longer counts)
    let p = b.p
    for (const x of out) for (const q of x.needs.includes(b.p.packageId) ? x.card?.addon?.parents ?? [] : []) {
      if (q.packageId === b.p.packageId && q.minVersion && (!p.minVersion || (compareAppVersions(q.minVersion, p.minVersion) ?? 0) > 0)) p = q
    }
    return p === b.p ? b : { ...b, p }
  }) }
}

/**
 * Read the missing originals of a plan from the Store (each once), so the card can say which can be installed. Whether
 * the Store's version is new enough is judged per entry (`planCollection`); one original that cannot be read only rules
 * out the entries that need it.
 */
export async function readPlanBases(plan: CollectionPlan, appVersion: string, detail?: (id: string) => Promise<MarketCard>): Promise<Map<string, PlanBaseRead>> {
  const out = new Map<string, PlanBaseRead>()
  for (const b of plan.bases) {
    out.set(b.p.packageId, await readMissingBase({ p: { ...b.p, minVersion: null }, name: b.name }, appVersion, detail)
      .catch((): PlanBaseRead => ({ ok: false, problem: 'unreadable', name: b.name })))
  }
  return out
}

export type RunOutcome =
  | 'installed' // subscribed and installed here now
  | 'here' // subscribed; it was already installed here
  | 'notInstalled' // subscribed; installing it here did not work (the Store said why)
  | 'failed' // not subscribed: the request failed (entry by entry only)
  | 'baseFailed' // not subscribed: an original it needs did not install
  | 'limit' // not subscribed: the account is at its subscription limit
  | 'unavailable' // not subscribed: the server found it unavailable now
  | 'accountMoved' // subscribed, but the signed-in account changed before installing it here
  | 'movedBefore' // not subscribed: the signed-in account changed before its turn (entry by entry, or a limit retry)
  | 'dataNotSaved' // subscribed, but the card's "no" (read the original's data) could not be kept here: not installed
  | 'skipped' // the plan skipped it
export interface RunResult {
  addonId: string; outcome: RunOutcome; skip: PlanSkip | null; error?: string
  /** A skipped entry the server no longer has in the collection (its `skipIgnored`). */
  notInCollection?: true
}
export interface RunEnv {
  account: string
  currentAccount: () => Promise<string | null>
  /** Install a missing original through the Store (it says a failure itself). */
  installBase: (card: MarketCard) => Promise<{ ok: boolean }>
  /** The originals as they run here now (after installing missing ones). */
  plugins: () => readonly AmadeusPlugin[]
  /** all = the one-click call (records the collection); each = entry by entry (new entries of a subscribed collection). */
  mode: 'all' | 'each'
  /** S9: does the server take a skip list? Asked once, right before the one click; absent = no (the old way). null = could
   *  not be told: nothing is subscribed (`SkipUnknownError`), the card stays to try again. */
  takesSkip?: () => Promise<boolean | null>
  /** `skip` = the entries this device skips; null = none sent. */
  subscribeAll: (skip: string[] | null) => Promise<OneClickAnswer>
  subscribeOne: (addonId: string) => Promise<unknown>
  unsubscribe: (addonId: string) => Promise<unknown>
  install: (card: MarketCard) => Promise<{ ok: boolean }>
  installed: (slug: string) => boolean
  markHere: (addonId: string) => void
  /** Place a content add-on's files in the vault the card showed (C7); absent = content is never placed. */
  placeContent?: (card: MarketCard) => Promise<{ ok: boolean; error?: string }>
  /** C3: keep the card's data choice for a code add-on this run just subscribed (on this device + on the account), before it
   *  is installed. Not for entries the account already had (their choice stays as it was). Absent = nothing written. Throws
   *  `DataChoiceNotSavedError` when a "no" could not be kept here: that entry is not installed (any other failure: it is). */
  saveDataAccess?: (card: CollectionCard) => Promise<void>
}
export class AccountMovedError extends Error { constructor() { super('account moved') } }
/** Whether the server takes a skip list could not be told right before the one click: nothing was subscribed. */
export class SkipUnknownError extends Error { constructor() { super('skip list support unknown') } }
/** A "no" on the card (read the original's data) could not be kept on this device, where a "yes" may still be kept. */
export class DataChoiceNotSavedError extends Error { constructor() { super('data choice not saved') } }

/**
 * Carry out a plan (see the header). Throws before anything is subscribed when the account moved or the one-click call
 * failed; otherwise every entry gets a result. `undoFailed` = entries the server subscribed that this device skips but
 * could not take off the account again (or the account changed before it could). `recorded` = the server recorded the
 * collection on the account (an older server records it only when it subscribed something or found it subscribed; one
 * that took the skip list always does). `answer` = the one click's answer; `skipSent` = it carried a skip list.
 *
 * The account is checked again right before each later write (each take-off, each entry-by-entry subscribe, each
 * install): the Store's requests go out as whoever is signed in at that moment, so a run stops writing once it changed.
 */
export async function runCollectionPlan(plan: CollectionPlan, env: RunEnv): Promise<{ results: RunResult[]; undoFailed: string[]; recorded: boolean; answer: OneClickAnswer | null; skipSent: boolean }> {
  const same = async (): Promise<boolean> => (await env.currentAccount()) === env.account
  if (!(await same())) throw new AccountMovedError()
  const failedBases = new Set<string>()
  for (const b of plan.bases) {
    if (!b.read || !b.read.ok) { failedBases.add(b.p.packageId); continue } // not read or not installable: the card said so
    if (!(await env.installBase(b.read.card)).ok) failedBases.add(b.p.packageId)
  }
  const now = env.plugins()
  const notReady = (e: PlanEntry, plugins: readonly AmadeusPlugin[]) => (e.card?.addon?.parents ?? []).some((p) => baseState(p, plugins) !== null)
  // an entry whose originals are still not ready here is not subscribed (as for one add-on)
  const blocked = (e: PlanEntry) => e.action === 'install' && (e.needs.some((n) => failedBases.has(n)) || notReady(e, now))
  const take = plan.entries.filter((e) => e.action !== 'skip' && !blocked(e))
  const wanted = new Set(take.map((e) => e.addonId))
  // S9: the skip list only to a server that says it takes one (an older one would subscribe them all the same). Not known
  // (the read failed) is not "no": the old way would subscribe the skipped ones first, so nothing is subscribed now.
  let skip: string[] | null = null
  if (env.mode === 'all' && env.takesSkip) {
    const takes = await env.takesSkip()
    if (takes === null) throw new SkipUnknownError()
    if (takes) skip = plan.entries.filter((e) => !wanted.has(e.addonId)).map((e) => e.addonId)
  }
  if (!(await same())) throw new AccountMovedError()

  const server = new Map<string, { result: OneClickResult | 'error' | 'moved'; error?: string }>()
  const undoFailed: string[] = []
  let recorded = true
  let moved = false
  let answer: OneClickAnswer | null = null
  const putEach = async (list: readonly PlanEntry[]): Promise<void> => {
    for (const e of list) {
      if (moved || !(await same())) { moved = true; server.set(e.addonId, { result: 'moved' }); continue }
      // the server says whether this PUT made the subscription (`created`): one the account already had is not "subscribed by this run"
      try { const made = await env.subscribeOne(e.addonId); server.set(e.addonId, { result: (made as { created?: unknown } | null)?.created === false ? 'already' : 'subscribed' }) } catch (err) {
        if (err instanceof SubscriptionError && err.code === 'account_changed') throw new AccountMovedError()
        server.set(e.addonId, { result: 'error', error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  if (env.mode === 'all') {
    answer = await env.subscribeAll(skip)
    const receipt = answer.items
    for (const x of receipt) server.set(x.addonId, { result: x.result })
    recorded = !!skip || receipt.some((x) => x.result === 'subscribed' || x.result === 'already')
    // skipped here but just subscribed by the one click: off the account again (never what was subscribed before). With
    // a skip list taken nothing is left to take off, unless the collection gained an entry after the card was drawn.
    let freed = 0
    for (const [id, r] of server) {
      if (r.result !== 'subscribed' || wanted.has(id)) continue
      if (moved || !(await same())) { moved = true; undoFailed.push(id); continue }
      try { await env.unsubscribe(id); freed++ } catch (err) {
        if (err instanceof SubscriptionError && err.code === 'account_changed') throw new AccountMovedError()
        undoFailed.push(id)
      }
    }
    // a skipped entry earlier in the list may have taken the place a wanted one needed: now freed, try those in order
    if (freed > 0) await putEach(take.filter((e) => server.get(e.addonId)?.result === 'limit'))
  } else {
    await putEach(take)
  }

  const results: RunResult[] = []
  const ignored = new Set(answer?.skipIgnored ?? [])
  for (const e of plan.entries) {
    if (e.action === 'skip') {
      results.push({ addonId: e.addonId, outcome: 'skipped', skip: e.skip, ...(ignored.has(e.addonId) ? { notInCollection: true as const } : {}) })
      continue
    }
    if (blocked(e)) { results.push({ addonId: e.addonId, outcome: 'baseFailed', skip: null }); continue }
    const r = server.get(e.addonId)
    if (!r || r.result === 'unavailable') { results.push({ addonId: e.addonId, outcome: 'unavailable', skip: null }); continue }
    if (r.result === 'limit') { results.push({ addonId: e.addonId, outcome: 'limit', skip: null }); continue }
    if (r.result === 'moved') { results.push({ addonId: e.addonId, outcome: 'movedBefore', skip: null }); continue }
    if (r.result === 'error') { results.push({ addonId: e.addonId, outcome: 'failed', skip: null, error: r.error }); continue }
    if (isContentAddon(e.card)) {
      // a content add-on: its files into this vault (never the plugin install); already there = nothing copied
      if (e.action === 'here') { results.push({ addonId: e.addonId, outcome: 'here', skip: null }); continue }
      if (notReady(e, env.plugins()) || !env.placeContent) { results.push({ addonId: e.addonId, outcome: 'notInstalled', skip: null }); continue }
      if (moved || !(await same())) { moved = true; results.push({ addonId: e.addonId, outcome: 'accountMoved', skip: null }); continue }
      const placed = await env.placeContent(e.card!).catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
      results.push({ addonId: e.addonId, outcome: placed.ok ? 'installed' : 'notInstalled', skip: null, ...(placed.error ? { error: placed.error } : {}) })
      continue
    }
    const slug = e.card?.installSlug || `market-${e.addonId}`
    // just subscribed by this run (not one the account had): the card's data choice goes with it, before it installs; a "no"
    // that could not be kept here stops this one (a "yes" kept here from before would let it read)
    if (env.saveDataAccess && e.card && r.result === 'subscribed' && !moved && (await same())) {
      const blocked = await env.saveDataAccess(e.card).then(() => false, (err: unknown) => {
        if (err instanceof SubscriptionError && err.code === 'account_changed') throw new AccountMovedError()
        return err instanceof DataChoiceNotSavedError
      })
      if (blocked) { results.push({ addonId: e.addonId, outcome: 'dataNotSaved', skip: null }); continue }
    }
    if (env.installed(slug)) { env.markHere(e.addonId); results.push({ addonId: e.addonId, outcome: 'here', skip: null }); continue }
    // the card said "already here" (its copy went meanwhile), or an original went meanwhile: not installed without asking again
    if (e.action === 'here' || notReady(e, env.plugins())) { results.push({ addonId: e.addonId, outcome: 'notInstalled', skip: null }); continue }
    if (moved || !(await same())) { moved = true; results.push({ addonId: e.addonId, outcome: 'accountMoved', skip: null }); continue }
    const ok = !!e.card && (await env.install(e.card)).ok
    if (ok) env.markHere(e.addonId)
    results.push({ addonId: e.addonId, outcome: ok ? 'installed' : 'notInstalled', skip: null })
  }
  return { results, undoFailed, recorded, answer, skipSent: !!skip }
}

/** The live pieces for a run from the Store. */
export function liveRunEnv(o: Pick<RunEnv, 'account' | 'currentAccount' | 'installBase' | 'plugins' | 'install' | 'installed' | 'markHere' | 'mode' | 'placeContent' | 'saveDataAccess' | 'takesSkip'> & { collectionId: string }): RunEnv {
  return { ...o, subscribeAll: (skip) => subscribeCollection(o.collectionId, skip, o.account), subscribeOne: (id) => subscribeAddon(id, undefined, o.account), unsubscribe: (id) => unsubscribeAddon(id, o.account) }
}
