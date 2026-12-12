/**
 * Store add-on subscriptions (plugin add-ons, phase 3 C2): "subscribe" = recorded on the Forsion account + installed
 * through the Store's normal install path; updates then come through the Store's existing update mechanism.
 *
 * Server (behind the `market_addons` switch, 404 when it is off):
 *   GET    /market/subscriptions            { limit, items: [{ itemId, subscribedAt, available, reason, item, install, digest, absorbedBy }] }
 *   PUT    /market/items/:id/subscription    idempotent; body { dataAccess?: { "<parent store id>": boolean } } replaces that whole cell
 *                                            (C3: the confirm card / the setting send every parent this device has a choice for;
 *                                            no body = left as it is; a content add-on never sends it)
 *   DELETE /market/items/:id/subscription    idempotent
 *
 * Restoring on another device (`startSubscriptionRestore`, main window only, wired in amadeusPlugins.ts behind
 * `addonsEnabled()`): after the plugins have loaded and after each sign-in, read this account's subscriptions once and
 * quietly install the available ones that are not here yet and whose base plugins are here. One summary per round.
 * Add-ons this device already had once and that are gone now were removed on purpose: they are not put back (the
 * "Subscribed add-ons" list offers "Install here"). A failed install is retried on the next round; after two in a row
 * it stops and the list shows why. Before installing, the account's data-access choice (C3) is written here for each original
 * plugin it names (a "yes" only where this device has no answer, read from the main process right then); one it does not
 * name keeps what this device has (with nothing here, nothing reads it until the user decides in Settings › Plugins: the
 * add-on's row there says "Your call").
 *
 * A data choice on its way to the account (a collection's add-on just subscribed, "Install here") is noted on this device
 * first, per account, and dropped once it landed: one that did not land is sent again at the next restore round and when
 * Store › Installed opens, only while the same account is signed in and still subscribes (`replayDataChoices`). A restore
 * round does not install an add-on whose choice is still noted after that (the account's cell for it is not that choice yet).
 */
import { compareAppVersions, marketplaceCompatibility } from '../../../shared/marketplace'
import { addonsEnabled } from '../amadeus/plugins/addons/flag'
import { addonDataChoicesOf, choicesStateOf, loadAddonDataChoices, setAddonDataChoices } from '../amadeus/plugins/addons/dataAccess'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { SEALED_BASES } from '../../../shared/addonDataAccess'
import { externalPluginsLoaded, usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { panelToast } from '../components/PanelNotice'
import { uninstallForsionPlugin } from '../components/pluginUninstall'
import { marketPlatform } from '../components/MarketRequirements'
import { currentLocale, registerMessages, translate } from '../i18n'
import { ipcErrorText } from '../ipcError'
import { afterMarketInstall } from '../marketPostInstall'
import { useApp } from '../stores/appStore'
import type { MarketCard } from '../types'
import { windowKind } from '../windowKind'
import { marketAddonsSupported } from './marketAddons'
import { getMarketDetail, installMarket, listInstalled, type InstalledItem } from './marketService'

registerMessages({
  'market.subs.restored': { zh: '装回了 {n} 个订阅的拓展。', en: 'Installed {n} subscribed add-ons on this device.' },
  'market.subs.restoredSome': { zh: '装回了 {n} 个订阅的拓展，{m} 个没装上，原因见商店 › 已安装。', en: 'Installed {n} subscribed add-ons on this device; {m} could not be installed (see Store › Installed).' },
  'market.subs.restoreFailed': { zh: '{m} 个订阅的拓展没装上，原因见商店 › 已安装。', en: '{m} subscribed add-ons could not be installed (see Store › Installed).' },
  'market.subs.requestFailed': { zh: '请求失败（{status}）。', en: 'The request failed ({status}).' },
  'market.subs.notRemoved': { zh: '已退订「{name}」，但没找到本机那份，没有移除；可以在设置 › 插件里卸载。', en: 'Unsubscribed from "{name}", but the copy here was not found and was not removed; you can uninstall it in Settings › Plugins.' },
})

export type SubscriptionReason = 'deleted' | 'unlisted' | 'not_addon' | 'parent_unavailable' | 'parent_closed'
export interface AddonParentRef { id: string; name: string | null; packageId: string; minVersion: string | null; placeholder?: boolean; addonsClosed?: boolean }
export interface Subscription {
  itemId: string
  subscribedAt: string | null
  available: boolean
  reason: SubscriptionReason | null
  /** The card while it is (or last was) public; null once the item is gone. */
  item: (MarketCard & { addon?: { kind?: string; parents?: AddonParentRef[] } }) | null
  /** What a new device installs (null when it cannot be installed now). */
  /** Original plugins whose current release says this add-on is built in (it still installs: "does not block"). */
  absorbed: Array<{ parentId: string; version: string | null }>
  install: { id: string; installSlug: string; type: string; version: string | null; minAppVersion?: string | null; maxAppVersion?: string | null; platforms?: string[]; tags?: string[] } | null
  /** The account's data-access choice per parent store id (C3): only parents it is still about (same package); a missing key = no answer. */
  dataAccess?: Record<string, boolean>
}
export interface SubscriptionList { limit: number; items: Subscription[] }

/** A server answer that is not 2xx, with the server's own wording in both languages when it gave them. */
export class SubscriptionError extends Error {
  constructor(public status: number, public code: string | null, message: string) { super(message) }
}

/** A signed-in Store request (no body unless given): a non-2xx answer throws `SubscriptionError` with the server's wording. */
export async function accountCall<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const fetch = window.tangu?.cloudFetch
  if (!fetch) throw new SubscriptionError(401, 'not_signed_in', translate('market.subs.requestFailed', { status: 401 }))
  const r = await fetch({ path, method, ...(body !== undefined ? { body } : {}) })
  if (r.status >= 200 && r.status < 300) return r.json as T
  const j = (r.json && typeof r.json === 'object' ? r.json : {}) as { detail?: unknown; detailEn?: unknown; error?: unknown }
  const en = currentLocale() !== 'zh'
  const text = (en ? j.detailEn ?? j.detail : j.detail ?? j.detailEn)
  throw new SubscriptionError(r.status, typeof j.error === 'string' ? j.error : (r.error ?? null),
    typeof text === 'string' && text ? text : translate('market.subs.requestFailed', { status: r.status }))
}

const call = accountCall
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
function parseList(json: unknown): SubscriptionList {
  if (!json || typeof json !== 'object' || !Array.isArray((json as { items?: unknown }).items)) throw new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  const body = json as { limit?: unknown; items: unknown[] }
  const items = body.items.flatMap((raw): Subscription[] => {
    if (!raw || typeof raw !== 'object') return []
    const r = raw as Record<string, unknown>
    const itemId = str(r.itemId)
    if (!itemId) return []
    const item = r.item && typeof r.item === 'object' && str((r.item as { id?: unknown }).id) ? r.item as Subscription['item'] : null
    const ins = r.install && typeof r.install === 'object' ? r.install as Record<string, unknown> : null
    return [{
      itemId,
      subscribedAt: str(r.subscribedAt) || null,
      available: r.available === true,
      reason: (str(r.reason) || null) as SubscriptionReason | null,
      item,
      absorbed: (Array.isArray(r.absorbedBy) ? r.absorbedBy : []).flatMap((a: unknown) => {
        const x = a && typeof a === 'object' ? a as Record<string, unknown> : null
        return x && str(x.parentId) ? [{ parentId: str(x.parentId), version: str(x.version) || null }] : []
      }),
      dataAccess: dataAccessOf(r.dataAccess),
      install: ins && str(ins.id) && str(ins.installSlug) ? {
        id: str(ins.id), installSlug: str(ins.installSlug), type: str(ins.type), version: str(ins.version) || null,
        minAppVersion: str(ins.minAppVersion) || null, maxAppVersion: str(ins.maxAppVersion) || null,
        platforms: Array.isArray(ins.platforms) ? ins.platforms.filter((x): x is string => typeof x === 'string') : [],
        tags: Array.isArray(ins.tags) ? ins.tags.filter((x): x is string => typeof x === 'string') : [],
      } : null,
    }]
  })
  return { limit: typeof body.limit === 'number' ? body.limit : 0, items }
}

/** The server's `dataAccess` cell (parent store id → boolean); anything else in it is ignored. */
function dataAccessOf(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (k && typeof v === 'boolean') out[k] = v
  return out
}

export const listSubscriptions = async (): Promise<SubscriptionList> => parseList(await call<unknown>('/market/subscriptions'))
/** Without `dataAccess` no body: the stored choice stays as it is. With it, that whole cell is replaced (C3: send every parent). */
export const subscribeAddon = (itemId: string, dataAccess?: Record<string, boolean>): Promise<unknown> =>
  call(`/market/items/${encodeURIComponent(itemId)}/subscription`, 'PUT', dataAccess ? { dataAccess } : undefined)

/** This device's choices for an add-on as the server's cell (parent store id → boolean): only parents with a choice here.
 *  null = this device's choices could not be read (send nothing: the server would replace the cell and wipe the other side). */
export function dataAccessForServer(addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[]): Record<string, boolean> | null {
  const local = addonDataChoicesOf(addonId)
  if (!local) return null
  return Object.fromEntries(parents.filter((p) => typeof local[p.packageId] === 'boolean').map((p) => [p.id, local[p.packageId]]))
}

/** After a change here (Settings, "Install here"): send this device's choices to the account, only while the account still
 *  subscribes to it (never subscribe again through this). The server replaces the whole cell: the originals just changed here
 *  (`changed`, package ids; absent = all) go as this device has them; the others keep the account's answer (read from
 *  "Subscribed add-ons"; another device may have changed it since), else this device's. An empty cell is never sent.
 *  'unknown' = this device's choices could not be read (nothing sent). */
export function pushDataAccess(itemId: string, addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], changed?: readonly string[]): Promise<'pushed' | 'not-subscribed' | 'unknown' | 'nothing'> {
  // one at a time per item: a push reads the account's cell after the previous PUT landed, so two quick changes (each side of
  // an adapter) never send a cell built from the account's answer as it was before the first one
  const run = (pushQueue.get(itemId) ?? Promise.resolve()).then(() => pushOnce(itemId, addonId, parents, changed))
  const tail = run.then(() => {}, () => {})
  pushQueue.set(itemId, tail)
  void tail.then(() => { if (pushQueue.get(itemId) === tail) pushQueue.delete(itemId) })
  return run
}
const pushQueue = new Map<string, Promise<void>>()
async function pushOnce(itemId: string, addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], changed?: readonly string[]): Promise<'pushed' | 'not-subscribed' | 'unknown' | 'nothing'> {
  await loadAddonDataChoices()
  const mine = dataAccessForServer(addonId, parents)
  if (!mine) return 'unknown'
  const sub = (await listSubscriptions()).items.find((x) => x.itemId === itemId)
  if (!sub) return 'not-subscribed'
  const theirs = sub.dataAccess ?? {}
  const body: Record<string, boolean> = {}
  for (const p of parents) {
    const order = !changed || changed.includes(p.packageId) ? [mine[p.id], theirs[p.id]] : [theirs[p.id], mine[p.id]]
    const v = order.find((x) => typeof x === 'boolean')
    if (typeof v === 'boolean') body[p.id] = v
  }
  if (!Object.keys(body).length) return 'nothing'
  await subscribeAddon(itemId, body)
  return 'pushed'
}

/** The account's answer → this device's choices for an add-on about to be installed here (restore): a parent with an answer
 *  gets it; one without (or for another package now) is left out, so this device keeps what it has there (a "no" set here
 *  is never deleted by an account that says nothing). Sealed ones: never true. */
export function dataAccessFromServer(parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], cell: Record<string, boolean>): Record<string, boolean> {
  return Object.fromEntries(parents.filter((p) => typeof cell[p.id] === 'boolean').map((p) => [p.packageId, cell[p.id] && !SEALED_BASES.has(p.packageId)]))
}

/** This device's choices for an add-on as the main process has them right now (not this window's copy, which follows its
 *  broadcasts a moment late); null = could not be read (or "Plugin add-ons" is off: never asked). */
export async function dataChoicesNow(addonId: string): Promise<Record<string, boolean> | null> {
  const b = addonsEnabled() ? window.tangu?.addonDataAccess : undefined
  if (!b) return null
  const st = choicesStateOf(await b.get().catch(() => null))
  return st.status === 'ok' ? { ...(st.choices[addonId] ?? {}) } : null
}

// ── Data choices on their way to the account (C3), per account: noted before the PUT, dropped once it landed ──
const PENDING_KEY = 'forsion.addonDataAccessPending.v1'
/** `want`: parent store id → the choice to send; `was`: what the account had for those parents when it was made (absent =
 *  no answer). Sent later only where the account still has `was` (one changed elsewhere since is newer: left alone). */
export interface PendingDataChoice { itemId: string; want: Record<string, boolean>; was: Record<string, boolean>; at: number }
function readPending(): Record<string, Record<string, PendingDataChoice>> {
  try { const all = JSON.parse(localStorage.getItem(PENDING_KEY) || '{}'); return all && typeof all === 'object' && !Array.isArray(all) ? all : {} } catch { return {} }
}
function writePending(account: string, fn: (r: Record<string, PendingDataChoice>) => void): void {
  try {
    const all = readPending()
    const mine = all[account] && typeof all[account] === 'object' ? all[account] : {}
    fn(mine)
    if (Object.keys(mine).length) all[account] = mine
    else delete all[account]
    if (Object.keys(all).length) localStorage.setItem(PENDING_KEY, JSON.stringify(all))
    else localStorage.removeItem(PENDING_KEY)
  } catch { /* private mode: nothing kept, nothing sent again */ }
}
const boolCell = (v: unknown): Record<string, boolean> => dataAccessOf(v)
export function pendingDataChoices(account: string): PendingDataChoice[] {
  const mine = readPending()[account]
  if (!mine || typeof mine !== 'object') return []
  return Object.values(mine).flatMap((r) => (r && typeof r === 'object' && typeof r.itemId === 'string' && r.itemId
    ? [{ itemId: r.itemId, want: boolCell(r.want), was: boolCell(r.was), at: typeof r.at === 'number' ? r.at : 0 }] : []))
}
export function notePendingDataChoice(account: string, itemId: string, want: Record<string, boolean>, was: Record<string, boolean> = {}): void {
  writePending(account, (r) => { r[itemId] = { itemId, want: { ...want }, was: { ...was }, at: Date.now() } })
}
export function clearPendingDataChoice(account: string, itemId: string, only?: PendingDataChoice): void {
  // a newer note for the same add-on (written while this one was on its way) stays
  writePending(account, (r) => { if (!only || r[itemId]?.at === only.at) delete r[itemId] })
}
/** A refusal that sending again will not change (the item is gone, the add-on's originals changed, a bad cell): the note is
 *  dropped. A 404 counts only when the Store says the item is gone (the switch off answers 404 too: that one waits). */
const definitive = (e: unknown): boolean => e instanceof SubscriptionError &&
  ([400, 403, 409, 410, 422].includes(e.status) || (e.status === 404 && e.code === 'market_not_found'))
/** Not about this item (offline, signed out, the Store busy or its add-on switch off): the round stops, every note kept. */
const notThisItem = (e: unknown): boolean => !(e instanceof SubscriptionError) || e.status === 0 || e.status === 401 ||
  e.status === 408 || e.status === 429 || e.status >= 500 || e.code === 'market_addon_disabled'
const sameCell = (a: Record<string, boolean>, b: Record<string, boolean>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v)

/**
 * A collection's add-on just subscribed by this run (its cell is new): note the card's choice, PUT it, drop the note once it
 * landed. Not landed = sent again later (`replayDataChoices`); a refusal that will not change = dropped. Never throws.
 */
export async function sendNewDataChoice(account: string, itemId: string, want: Record<string, boolean>): Promise<boolean> {
  if (!Object.keys(want).length) return true
  notePendingDataChoice(account, itemId, want, {})
  const note = pendingDataChoices(account).find((x) => x.itemId === itemId)
  try {
    await subscribeAddon(itemId, want)
    clearPendingDataChoice(account, itemId, note)
    return true
  } catch (e) {
    if (definitive(e)) clearPendingDataChoice(account, itemId, note)
    return false
  }
}

/**
 * Send the data choices still noted for this account (each restore round, Store › Installed; "Install here" right away):
 * only while it is still the signed-in account (asked before reading and again before each PUT), and only for add-ons it
 * still subscribes to (an unsubscribed one: the note is dropped, it never subscribes again through this). Each parent goes
 * as noted where the account still has what it had then; the rest of the cell stays the account's. Nothing noted (or
 * "Plugin add-ons" off) = no request and no IPC at all.
 */
export async function replayDataChoices(account: string, only?: readonly string[]): Promise<void> {
  if (!addonsEnabled()) return
  const notes = pendingDataChoices(account).filter((p) => !only || only.includes(p.itemId))
  for (const p of notes) {
    // one at a time per item (with Settings' pushes): each reads the account's cell after the previous PUT landed
    const run = (pushQueue.get(p.itemId) ?? Promise.resolve()).then(() => replayOne(account, p))
    const tail = run.then(() => {}, () => {})
    pushQueue.set(p.itemId, tail)
    void tail.then(() => { if (pushQueue.get(p.itemId) === tail) pushQueue.delete(p.itemId) })
    if ((await run.catch(() => 'stop')) === 'stop') return
  }
}
async function replayOne(account: string, p: PendingDataChoice): Promise<'ok' | 'stop'> {
  if ((await currentAccount()) !== account) return 'stop' // someone else signed in: kept for when this account is back
  let subs: Subscription[]
  try { subs = (await listSubscriptions()).items } catch { return 'stop' } // offline / switch off: next time
  const s = subs.find((x) => x.itemId === p.itemId)
  if (!s) { clearPendingDataChoice(account, p.itemId, p); return 'ok' }
  const theirs = s.dataAccess ?? {}
  const body: Record<string, boolean> = { ...theirs }
  for (const [k, v] of Object.entries(p.want)) if (theirs[k] === p.was[k]) body[k] = v
  if (!Object.keys(body).length || sameCell(body, theirs)) { clearPendingDataChoice(account, p.itemId, p); return 'ok' }
  if ((await currentAccount()) !== account) return 'stop'
  try {
    await subscribeAddon(p.itemId, body)
    clearPendingDataChoice(account, p.itemId, p)
  } catch (e) {
    if (definitive(e)) clearPendingDataChoice(account, p.itemId, p)
    else if (notThisItem(e)) return 'stop'
    // anything else about this one item: its note stays for next time, the notes after it still go
  }
  return 'ok'
}
export const unsubscribeAddon = (itemId: string): Promise<unknown> => call(`/market/items/${encodeURIComponent(itemId)}/subscription`, 'DELETE')

/** Which account a signed-in status belongs to (null = signed out): the key of this device's per-account record. */
export const accountKeyOf = (st: { loggedIn?: boolean; accountId?: string | null; username?: string | null } | null | undefined): string | null =>
  st?.loggedIn ? (st.accountId || st.username || null) : null
export const currentAccount = async (): Promise<string | null> => accountKeyOf(await window.tangu?.authStatus?.().catch(() => null))

/** Whether this account subscribes to an item, from the signed-in detail answer (the Store's own detail read is anonymous,
 *  so it never carries `subscribed`). null = could not tell. */
export async function subscribedTo(itemId: string): Promise<boolean | null> {
  try {
    const j = await call<{ subscribed?: unknown } | null>(`/market/items/${encodeURIComponent(itemId)}`)
    return typeof j?.subscribed === 'boolean' ? j.subscribed : null
  } catch { return null }
}

/** What GET /market/mine says besides the items: `collectionSubscriptions` (S9) = the one click takes a skip list and the
 *  account's subscribed collections are listed by the server. Only `true` counts; absent = an older server (or its
 *  switch is off). */
interface MineAnswer { ids: Set<string>; collectionSubscriptions: boolean }
const mineAnswerOf = (j: { items?: Array<{ id?: unknown }>; collectionSubscriptions?: unknown } | null): MineAnswer => ({
  ids: new Set((Array.isArray(j?.items) ? j.items : []).map((x) => str(x?.id)).filter(Boolean)),
  collectionSubscriptions: j?.collectionSubscriptions === true,
})
const readMine = () => call<{ items?: Array<{ id?: unknown }>; collectionSubscriptions?: unknown } | null>('/market/mine').then(mineAnswerOf)
let mine: { account: string; answer: Promise<MineAnswer | null> } | null = null
function mineKnown(account: string): Promise<MineAnswer | null> {
  if (mine?.account === account) return mine.answer
  const answer = readMine()
  const entry = { account, answer: answer.catch(() => null) }
  mine = entry
  answer.catch(() => { if (mine === entry) mine = null })
  return entry.answer
}
/** Store items this account submitted, or null when that could not be read (not known ≠ none). Read once per account. */
export const myItemIdsKnown = async (account: string): Promise<Set<string> | null> => (await mineKnown(account))?.ids ?? null
/** Does this server list subscribed collections and take a skip list (S9)? From the same read as `myItemIdsKnown`;
 *  null = could not be read (the caller keeps to the old way). */
export const collectionSubsKnown = async (account: string): Promise<boolean | null> => { const a = await mineKnown(account); return a ? a.collectionSubscriptions : null }
/** The same, read again now (not the remembered answer): right before the one click, so a skip list never goes to a
 *  server that stopped saying it takes one. null = could not be read: not known, which is not "no" (the old way would
 *  subscribe the skipped ones first; the caller keeps its card to try again instead). */
export const collectionSubsNow = (): Promise<boolean | null> => readMine().then((a) => a.collectionSubscriptions, () => null)
/** Store items this account submitted (its own add-ons need no subscription); empty on failure. */
export const myItemIds = async (account: string): Promise<Set<string>> => (await myItemIdsKnown(account)) ?? new Set<string>()
export function forgetMyItemIds(): void { mine = null }

// ── This device's memory, per account: which subscribed add-ons it has had, and failed installs ──
const DEVICE_KEY = 'forsion.addonSubscriptions.v1'
export const MAX_FAILS = 2
interface DeviceRecord { seen: string[]; failed: Record<string, { n: number; reason: string; at: number }> }
function readDevice(account: string): DeviceRecord {
  try {
    const all = JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}')
    const r = all && typeof all === 'object' ? all[account] : null
    return { seen: Array.isArray(r?.seen) ? r.seen.filter((x: unknown) => typeof x === 'string') : [], failed: r?.failed && typeof r.failed === 'object' ? r.failed : {} }
  } catch { return { seen: [], failed: {} } }
}
function writeDevice(account: string, fn: (r: DeviceRecord) => void): void {
  try {
    const all = JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}') || {}
    const r = readDevice(account)
    fn(r)
    all[account] = r
    localStorage.setItem(DEVICE_KEY, JSON.stringify(all))
  } catch { /* private mode: remembers nothing, restores again next time */ }
}
export const deviceRecord = (account: string): DeviceRecord => readDevice(account)
export function markInstalledHere(account: string, itemId: string): void {
  writeDevice(account, (r) => { if (!r.seen.includes(itemId)) r.seen.push(itemId); delete r.failed[itemId] })
}
export function forgetHere(account: string, itemId: string): void {
  writeDevice(account, (r) => { r.seen = r.seen.filter((x) => x !== itemId); delete r.failed[itemId] })
}
function noteFailure(account: string, itemId: string, reason: string): void {
  writeDevice(account, (r) => { const f = r.failed[itemId]; r.failed[itemId] = { n: (f?.n ?? 0) + 1, reason: reason.slice(0, 300), at: Date.now() } })
}

/** A content add-on (files handed to the original plugin, C7): never installed through the plugin install path. */
export const isContentAddon = (card: object | null | undefined): boolean => (card as { addon?: { kind?: unknown } } | null | undefined)?.addon?.kind === 'content'

// ── Local facts ──
/** The base plugin with this package id, as it runs here (a store install, a local one or a dev copy). */
export function localBase(packageId: string, plugins: readonly AmadeusPlugin[] = usePluginStore.getState().plugins): AmadeusPlugin | undefined {
  return plugins.find((p) => p.id === packageId || p.packageId === packageId)
}
/** Why a base is not ready here: 'missing' / 'old' (below the add-on's minVersion) / null = ready. */
export function baseState(parent: Pick<AddonParentRef, 'packageId' | 'minVersion'>, plugins?: readonly AmadeusPlugin[]): 'missing' | 'old' | null {
  const p = localBase(parent.packageId, plugins)
  if (!p) return 'missing'
  if (parent.minVersion && (compareAppVersions(p.version, parent.minVersion) ?? -1) < 0) return 'old' // cannot compare = cannot say it is new enough
  return null
}
/** Missing originals read from the Store before any is installed: all fine → their cards, in order; otherwise the first problem. */
export type MissingBases = { ok: true; cards: MarketCard[] } | { ok: false; problem: 'incompatible'; name: string } | { ok: false; problem: 'storeOld'; name: string; version: string; need: string }
/**
 * Read every missing original from the Store first: one that cannot be installed here, or whose Store version is below
 * what the add-on needs, stops the whole thing before anything is installed (an adapter must not end up with half its
 * originals). A Store version that cannot be compared (none given) is left to the re-check after installing.
 */
export async function readMissingBases(missing: ReadonlyArray<{ p: AddonParentRef; name: string }>, appVersion: string, detail: (id: string) => Promise<MarketCard> = getMarketDetail): Promise<MissingBases> {
  const cards: MarketCard[] = []
  for (const b of missing) {
    const r = await readMissingBase(b, appVersion, detail)
    if (!r.ok) return r
    cards.push(r.card)
  }
  return { ok: true, cards }
}
export type BaseRead = { ok: true; card: MarketCard } | Exclude<MissingBases, { ok: true }>
/** One missing original read from the Store: installable here and new enough (when the Store says its version)? */
export async function readMissingBase(b: { p: AddonParentRef; name: string }, appVersion: string, detail: (id: string) => Promise<MarketCard> = getMarketDetail): Promise<BaseRead> {
  const base = await detail(b.p.id)
  const fit = marketplaceCompatibility(base, appVersion, marketPlatform())
  if (fit === 'version' || fit === 'platform') return { ok: false, problem: 'incompatible', name: b.name }
  const cmp = b.p.minVersion && base.latestVersion ? compareAppVersions(base.latestVersion, b.p.minVersion) : null
  if (cmp !== null && cmp < 0) return { ok: false, problem: 'storeOld', name: b.name, version: base.latestVersion!, need: b.p.minVersion! }
  return { ok: true, card: base }
}
/** The local copy installed from the Store under this slug (the market install record). */
export const installedBySlug = (installed: Record<string, InstalledItem[]>, slug: string): InstalledItem | undefined =>
  (installed['amadeus-plugin'] || []).find((x) => x.slug === slug)
/** The running plugin for a Store install slug. */
export const pluginBySlug = (slug: string, plugins: readonly AmadeusPlugin[] = usePluginStore.getState().plugins): AmadeusPlugin | undefined =>
  plugins.find((p) => p.dir === slug || p.bundle?.dir === slug)

/**
 * Unsubscribe: off the account first, then this device's copy (the Store install under `slug`, looked up afresh — the
 * Store's list may be older than a restore that just ran) goes through the normal uninstall (to the trash, settings kept;
 * it says the result itself, with its undo or its error). `here` false = nothing was installed here; `removed` false with
 * `here` = the uninstall did not happen (already said).
 */
export async function unsubscribeAndRemove(account: string, itemId: string, slug: string, name: string): Promise<{ here: boolean; removed: boolean }> {
  await unsubscribeAddon(itemId)
  forgetHere(account, itemId)
  clearPendingDataChoice(account, itemId) // a choice still on its way belonged to that subscription
  // C3: the data choice made when subscribing goes with the subscription (subscribing again asks again)
  if (MARKET_ITEM_ID.test(slug) && addonsEnabled()) await setAddonDataChoices(slug, null).catch(() => {})
  // A Store window that opened a moment ago may not have read its plugins yet: wait for them rather than miss the copy.
  for (let i = 0; i < 25 && !externalPluginsLoaded(); i++) await new Promise((r) => setTimeout(r, 200))
  const p = pluginBySlug(slug)
  if (!p) {
    const record = installedBySlug(await listInstalled().catch(() => ({})), slug)
    if (!record) return { here: false, removed: false }
    panelToast(translate('market.subs.notRemoved', { name }), true)
    return { here: true, removed: false }
  }
  const removed = await uninstallForsionPlugin(p, name, { keepSettings: true, moveVault: false }, { engine: true, storeItemId: itemId })
  return { here: true, removed }
}

// ── Restore on this device ──
export interface RestoreEnv {
  /** The plugins have loaded here (before that every original plugin looks missing). */
  ready: () => boolean
  /** The server answers add-ons (its switch is on; signed in). */
  supported: () => Promise<boolean>
  account: () => Promise<string | null>
  list: () => Promise<SubscriptionList>
  installed: () => Promise<Record<string, InstalledItem[]>>
  plugins: () => readonly AmadeusPlugin[]
  /** The add-on fits this Forsion (app version / platform); an install that cannot fit is not tried (and not counted). */
  fits: (install: NonNullable<Subscription['install']>) => Promise<boolean>
  install: (itemId: string) => Promise<{ type: string; id?: string }>
  /** Write this device's data-access choices for an add-on before it is installed (C3; absent = not written). */
  setDataAccess?: (addonId: string, patch: Record<string, boolean | null>) => Promise<void>
  /** This device's choices for an add-on, read right before the write (null = could not be read). */
  localDataAccess?: (addonId: string) => Promise<Record<string, boolean> | null>
  /** Send the data choices still noted for this account, before its list is read (absent = none). */
  replayPending?: (account: string) => Promise<void>
  after: (res: { type: string; id?: string }) => Promise<void>
  say: (text: string, error?: boolean) => void
  /** Bumped when the account changes; a round stops as soon as it moves. */
  epoch: () => number
}
export interface RestoreResult { installed: string[]; failed: string[]; skipped: Record<string, string> }

export async function restoreSubscriptions(env: RestoreEnv): Promise<RestoreResult | null> {
  const started = env.epoch()
  const account = await env.account()
  if (!account) return null
  // a data choice that did not reach the account last time goes first: the list below then carries it (a "no" made on a
  // card whose save here failed is what this round writes here, or it skips the add-on)
  if (env.replayPending) await env.replayPending(account).catch(() => {})
  let list: SubscriptionList
  try { list = await env.list() } catch { return null } // signed out / switch off / offline: nothing to do this round
  // The list is whoever the token belonged to when it was asked: if the account moved meanwhile, it is not this account's.
  if (env.epoch() !== started || (await env.account()) !== account) return null
  // still noted after that = the account's cell for it is not the choice made here yet: not installed from it this round
  const held = new Set(env.replayPending ? pendingDataChoices(account).map((p) => p.itemId) : [])
  const out: RestoreResult = { installed: [], failed: [], skipped: {} }
  const device = readDevice(account)
  let installed = await env.installed()
  for (const s of list.items) {
    if (env.epoch() !== started) break // another account now: stop, install nothing more (asked again before each install)
    const item = s.item
    const skip = (why: string) => { out.skipped[s.itemId] = why }
    // only what this account subscribes to, listed in the Store now, and an add-on of the note-plugin kind
    if (!s.available || !s.install || !item || item.id !== s.itemId || item.type !== 'amadeus-plugin' || s.install.type !== 'amadeus-plugin' || s.install.id !== s.itemId || !item.addon?.parents?.length) { skip('unavailable'); continue }
    // a content add-on is files for the original plugin, not a plugin: the plugin install path never takes it (C7 does)
    if (isContentAddon(item)) { skip('content'); continue }
    if (installedBySlug(installed, s.install.installSlug)) { markInstalledHere(account, s.itemId); skip('here'); continue }
    if (held.has(s.itemId)) { skip('data-access'); continue }
    if (device.seen.includes(s.itemId)) { skip('removed-here'); continue }
    if ((device.failed[s.itemId]?.n ?? 0) >= MAX_FAILS) { skip('failed'); continue }
    if (item.addon.parents.some((p) => p.placeholder || baseState(p, env.plugins()) !== null)) { skip('base'); continue }
    if (!(await env.fits(s.install))) { skip('incompatible'); continue }
    // read again right before installing: another round (or window) may have installed it meanwhile
    installed = await env.installed()
    if (installedBySlug(installed, s.install.installSlug)) { markInstalledHere(account, s.itemId); skip('here'); continue }
    if (env.epoch() !== started || (await env.account()) !== account) break // the account moved while this was checked
    try {
      // the account's data-access choice first (C3): what it answered is used here; an original it says nothing about keeps
      // what this device has (nothing here = nobody reads it until the user decides). A "yes" goes only where this device
      // has no answer at all, as the main process has it right now (not an older copy: a "no" written meanwhile stays).
      // This device's choices unreadable = the write is refused and nothing reads it either: the add-on still installs.
      // Any other failed write: not installed this round.
      if (env.setDataAccess && MARKET_ITEM_ID.test(s.install.installSlug)) {
        const slug = s.install.installSlug
        const patch: Record<string, boolean | null> = dataAccessFromServer(item.addon.parents, s.dataAccess ?? {})
        const local = env.localDataAccess ? await env.localDataAccess(slug).catch(() => null) : null
        // this device's choices unknown (null): no "yes" is written either (it could widen a "no" this device has)
        for (const [base, v] of Object.entries(patch)) if (v === true && (local === null || local[base] !== undefined)) delete patch[base]
        const wrote = await env.setDataAccess(slug, patch).then(() => true, (e) => /could not be read/.test(ipcErrorText(e)))
        if (!wrote) { skip('data-access'); continue }
      }
      const res = await env.install(s.itemId)
      await env.after(res)
      markInstalledHere(account, s.itemId)
      out.installed.push(s.itemId)
    } catch (e) {
      noteFailure(account, s.itemId, ipcErrorText(e))
      out.failed.push(s.itemId)
    }
  }
  const n = out.installed.length, m = out.failed.length
  if ((n || m) && env.epoch() === started) env.say(n && m ? translate('market.subs.restoredSome', { n, m }) : n ? translate('market.subs.restored', { n }) : translate('market.subs.restoreFailed', { m }), !n)
  return out
}

/** The summary waits for the first-run guide to close: the main window shows no notices under it (Root.tsx), and an info
 *  notice that times out unseen would leave a fresh device's restore unexplained. */
export function sayAfterOnboarding(text: string, error?: boolean): void {
  if (!useApp.getState().onboarding) { panelToast(text, error); return }
  const off = useApp.subscribe((st) => { if (!st.onboarding) { off(); panelToast(text, error) } })
}

let running: Promise<unknown> | null = null
let again = false
let authEpoch = 0
let started = false

export function liveEnv(): RestoreEnv {
  return {
    ready: externalPluginsLoaded,
    supported: () => marketAddonsSupported(),
    account: currentAccount,
    list: listSubscriptions,
    installed: listInstalled,
    plugins: () => usePluginStore.getState().plugins,
    fits: async (install) => {
      const version = await window.tangu?.appVersion?.().catch(() => null)
      const state = marketplaceCompatibility(install, version || '', marketPlatform()) // the system is checked even without a version
      // a declared Forsion requirement that cannot be checked here: not a silent install (the Store page still offers it)
      return state !== 'version' && state !== 'platform' && !((install.minAppVersion || install.maxAppVersion) && !version)
    },
    install: (itemId) => installMarket(itemId),
    setDataAccess: (addonId, patch) => setAddonDataChoices(addonId, patch),
    localDataAccess: dataChoicesNow,
    replayPending: replayDataChoices,
    after: async (res) => { await afterMarketInstall(res.type, res, false, () => {}) },
    say: sayAfterOnboarding,
    epoch: () => authEpoch,
  }
}

/** One round at a time; a trigger during a round runs one more round after it. */
export function runRestore(env: RestoreEnv = liveEnv()): Promise<unknown> {
  if (running) { again = true; return running }
  running = (async () => {
    let done = -1 // the account generation a round already finished for: a trigger from that same sign-in is not a new round
    do {
      again = false
      const gen = env.epoch()
      if (gen === done) continue
      // the plugins must have loaded: otherwise every base looks missing (and nothing gets installed this round).
      // `continue` (not break): a sign-in that came in meanwhile still gets its round.
      if (!env.ready()) continue
      if (!(await env.supported())) continue
      const r = await restoreSubscriptions(env).catch((e) => { console.warn('[market] restoring subscribed add-ons failed', e); return null })
      if (r && env.epoch() === gen) done = gen
    } while (again)
  })().finally(() => { running = null })
  return running
}

/**
 * Wired in amadeusPlugins.ts after the plugins load, main window only and only when "Plugin add-ons" is on this launch
 * (otherwise this module is not even loaded: no request at startup). Phones and the web never get here (no add-ons
 * switch there), and this checks again.
 */
export function startSubscriptionRestore(): void {
  if (started || windowKind() !== 'main' || !addonsEnabled() || window.tangu?.mobile || window.tangu?.sandbox || !window.tangu?.cloudFetch || !window.tangu?.marketInstall) return
  started = true
  window.tangu.onAuthChanged?.((info) => {
    authEpoch++
    forgetMyItemIds()
    if (info?.loggedIn) void runRestore()
  })
  void runRestore()
}

/** Tests only. */
export function resetSubscriptionsForTest(): void { running = null; again = false; authEpoch = 0; started = false; mine = null }
