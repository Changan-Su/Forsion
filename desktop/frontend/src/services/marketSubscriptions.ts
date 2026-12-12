/**
 * Store add-on subscriptions (plugin add-ons, phase 3 C2): "subscribe" = recorded on the Forsion account + installed
 * through the Store's normal install path; updates then come through the Store's existing update mechanism.
 *
 * Server (behind the `market_addons` switch, 404 when it is off):
 *   GET    /market/subscriptions            { limit, items: [{ itemId, subscribedAt, available, reason, item, install, digest, absorbedBy }] }
 *   PUT    /market/items/:id/subscription    grant-patch: compare the reviewed package and affected parents only. Legacy: replace the cell.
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
 * Store › Installed opens, only while the same account is signed in and still subscribes, only for the package each
 * original was when it was made, and only while this device still has what it had then (`replayDataChoices`). A restore
 * round does not install an add-on whose choice is still noted after that (the account's cell for it is not that choice
 * yet), nor any while the notes can't be read.
 */
import { compareAppVersions, marketplaceCompatibility } from '../../../shared/marketplace'
import { addonsEnabled } from '../amadeus/plugins/addons/flag'
import { addonDataChoicesOf, choicesStateOf, loadAddonDataChoices, setAddonDataChoices, unsetStaleGrant } from '../amadeus/plugins/addons/dataAccess'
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
import { currentPlatform } from './platform'
import { marketAddonsSupported } from './marketAddons'
import { getMarketDetail, installMarket, listInstalled, type InstalledItem } from './marketService'

registerMessages({
  'market.subs.not_subscribed': { zh: '这个拓展已退订。保留了本机的选择。', en: 'You’re no longer subscribed to this add-on. Your choice on this device is unchanged.' },
  'market.subs.replaced': { zh: '拓展包已更换。请重新打开，查看新包后再决定是否允许读取数据。', en: 'The add-on package has changed. Reopen it and review the new package before deciding about data access.' },
  'market.subs.grantAllowed': { zh: '另一台设备已允许读取数据。请重新确认你的选择。', en: 'Another device allowed data access. Please review your choice.' },
  'market.subs.grantDenied': { zh: '另一台设备已拒绝读取数据。请重新确认你的选择。', en: 'Another device denied data access. Please review your choice.' },
  'market.subs.grantUnset': { zh: '另一台设备已清除读取权限的选择。请重新决定。', en: 'Another device cleared the data access choice. Please decide again.' },
  'market.subs.grantChanged': { zh: '另一台设备改了读取权限。请重新确认你的选择。', en: 'Data access changed on another device. Please review your choice.' },
  'market.subs.changed': { zh: '登录的账号换了，正在重新读取。', en: 'The signed-in account changed. Reloading.' },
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
  subscriptionId?: string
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
  digest?: string | null
  dataAccess?: Record<string, boolean>
}
export interface SubscriptionList { limit: number; items: Subscription[]; grantPatch?: true }

/** A server answer that is not 2xx, with the server's own wording in both languages when it gave them. */
export class SubscriptionError extends Error {
  constructor(public status: number, public code: string | null, message: string) { super(message) }
}

type GrantReason = 'changed' | 'replaced' | 'not_subscribed'
export class GrantConflict extends SubscriptionError {
  constructor(public reason: GrantReason, public current: Record<string, boolean> = {}) {
    super(409, 'market_stale', translate(reason === 'changed' ? 'market.subs.grantChanged' : `market.subs.${reason}`))
  }
}

// A dispatch-time rejection can precede the normal auth broadcast. Discard cards for the previous account now.
export const STORE_ACCOUNT_CHANGED = 'forsion:store-account-changed'
function accountChanged(account?: string): never {
  forgetMyItemIds()
  window.dispatchEvent(new CustomEvent(STORE_ACCOUNT_CHANGED, { detail: account }))
  throw new SubscriptionError(0, 'account_changed', translate('market.subs.changed'))
}

/** A signed-in Store request (no body unless given): a non-2xx answer throws `SubscriptionError` with the server's wording. */
export async function accountCall<T>(path: string, method = 'GET', body?: unknown, account?: string): Promise<T> {
  if (account && await currentAccount() !== account) accountChanged(account)
  return dispatch<T>(path, method, body, account)
}

// No await between a replay's final generation check and dispatch.
async function dispatch<T>(path: string, method: string, body?: unknown, account?: string): Promise<T> {
  const fetch = window.tangu?.cloudFetch
  if (!fetch) throw new SubscriptionError(401, 'not_signed_in', translate('market.subs.requestFailed', { status: 401 }))
  const bind = !!account && currentPlatform() === 'desktop'
  const r = await fetch({ path, method, ...(body !== undefined ? { body } : {}), ...(bind ? { expectAccountId: account } : {}) })
  // An older Extend has no dispatch check. Do not settle a pending choice against another session.
  if (r.error === 'account_changed' || r.json?.error === 'account_changed') accountChanged(account)
  if (account && !(bind && r.accountChecked === true)) {
    const now = await window.tangu?.authStatus?.().catch(() => null)
    if (!now?.loggedIn || (bind ? now.accountId : accountKeyOf(now)) !== account) accountChanged(account)
  }
  if (r.status >= 200 && r.status < 300) return r.json as T
  const j = (r.json && typeof r.json === 'object' ? r.json : {}) as { detail?: unknown; detailEn?: unknown; error?: unknown }
  if (r.status === 409 && j.error === 'market_stale') {
    const { reason, values } = j as { reason?: unknown; values?: { dataAccess?: unknown } }
    if (reason === 'not_subscribed' || reason === 'changed' || reason === 'replaced') throw new GrantConflict(reason, dataAccessOf(values?.dataAccess))
  }
  const en = currentLocale() !== 'zh'
  const text = (en ? j.detailEn ?? j.detail : j.detail ?? j.detailEn)
  throw new SubscriptionError(r.status, typeof j.error === 'string' ? j.error : (r.error ?? null),
    typeof text === 'string' && text ? text : translate('market.subs.requestFailed', { status: r.status }))
}

const call = accountCall
const subscriptionPath = (id: string) => `/market/items/${encodeURIComponent(id)}/subscription`
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
function parseList(json: unknown, bits: readonly string[]): SubscriptionList {
  if (!json || typeof json !== 'object' || !Array.isArray((json as { items?: unknown }).items)) throw new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  const body = json as { limit?: unknown; items: unknown[] }
  const grantPatch = bits.includes('grant-patch')
  const items = body.items.flatMap((raw): Subscription[] => {
    if (!raw || typeof raw !== 'object') return []
    const r = raw as Record<string, unknown>
    const itemId = str(r.itemId)
    if (!itemId) return []
    const item = r.item && typeof r.item === 'object' && str((r.item as { id?: unknown }).id) ? r.item as Subscription['item'] : null
    const ins = r.install && typeof r.install === 'object' ? r.install as Record<string, unknown> : null
    return [{
      itemId,
      ...(grantPatch && str(r.subscriptionId) && { subscriptionId: str(r.subscriptionId) }),
      subscribedAt: str(r.subscribedAt) || null,
      available: r.available === true,
      reason: (str(r.reason) || null) as SubscriptionReason | null,
      item,
      absorbed: (Array.isArray(r.absorbedBy) ? r.absorbedBy : []).flatMap((a: unknown) => {
        const x = a && typeof a === 'object' ? a as Record<string, unknown> : null
        return x && str(x.parentId) ? [{ parentId: str(x.parentId), version: str(x.version) || null }] : []
      }),
      digest: str(r.digest) || null,
      dataAccess: dataAccessOf(r.dataAccess),
      install: ins && str(ins.id) && str(ins.installSlug) ? {
        id: str(ins.id), installSlug: str(ins.installSlug), type: str(ins.type), version: str(ins.version) || null,
        minAppVersion: str(ins.minAppVersion) || null, maxAppVersion: str(ins.maxAppVersion) || null,
        platforms: Array.isArray(ins.platforms) ? ins.platforms.filter((x): x is string => typeof x === 'string') : [],
        tags: Array.isArray(ins.tags) ? ins.tags.filter((x): x is string => typeof x === 'string') : [],
      } : null,
    }]
  })
  return { limit: typeof body.limit === 'number' ? body.limit : 0, items, ...(grantPatch && { grantPatch: true }) }
}

/** The server's `dataAccess` cell (parent store id → boolean); anything else in it is ignored. */
function dataAccessOf(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (k && typeof v === 'boolean') out[k] = v
  return out
}

// Negotiate on the GET that immediately precedes a write. No capability outlives its
// response, even on a rollback at the same address. Missing caps on a valid list means
// legacy. A failed or malformed read is unknown and must never select the legacy body.
export async function readSubscriptionList<T>(path: string, parse: (json: unknown, bits: readonly string[]) => T): Promise<T> {
  if (!addonsEnabled()) return parse(await call(path), [])
  const before = await window.tangu?.authStatus?.().catch(() => null)
  const account = accountKeyOf(before)
  const json = await call<{ caps?: unknown }>(path)
  const bits = json?.caps === undefined ? [] : json.caps
  if (!Array.isArray(bits) || !bits.every((v) => typeof v === 'string')) {
    throw new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  }
  const result = parse(json, bits)
  const after = await window.tangu?.authStatus?.().catch(() => null)
  if (accountKeyOf(after) !== account || before?.cloudUrl !== after?.cloudUrl) accountChanged(account ?? undefined)
  return result
}
export const listSubscriptions = (): Promise<SubscriptionList> => readSubscriptionList('/market/subscriptions', parseList)

/** A card may open in a separate renderer. Never borrow a previous card's capabilities. */
export async function prepareMarketCaps(account: string): Promise<boolean | undefined> {
  if (await currentAccount() !== account) return undefined
  return listSubscriptions().then((list) => !!list.grantPatch, () => undefined)
}

type Cell = Record<string, boolean>
function grantBody(patch: Cell, was: Cell, digest: string | null | undefined, subscriptionId: string | null | undefined) {
  // Only a deliberate null can create. Missing instance metadata must never turn an update into a subscription.
  if (subscriptionId !== null && !subscriptionId) throw new GrantConflict('changed', was)
  const dataAccess = Object.fromEntries(Object.keys(patch).map((id) => [id, was[id] ?? null]))
  return { ...(subscriptionId && { ifSubscribed: true }), dataAccessPatch: patch, expect: { ...(subscriptionId && { subscriptionId }), dataAccess, ...(digest && { digest }) } }
}

/** Only an explicit subscription can create. No decision (including content) still means no body. */
export async function subscribeAddon(itemId: string, dataAccess?: Cell, account?: string, digest?: string | null): Promise<unknown> {
  if (account && await currentAccount() !== account) accountChanged(account)
  // A previous answer can be stale even at the same address. A failed probe aborts the write.
  const patch = dataAccess && (await listSubscriptions()).grantPatch
  if (dataAccess && patch && !digest && Object.values(dataAccess).includes(true)) throw new GrantConflict('replaced')
  const body = !dataAccess ? undefined : patch
    ? grantBody(dataAccess, {}, digest, null) : { dataAccess }
  try {
    return await call(subscriptionPath(itemId), 'PUT', body, account)
  } catch (e) {
    // Legacy explicit subscriptions may continue without an invalid choice. A patch never falls back.
    if (account && dataAccess && !patch && e instanceof SubscriptionError && e.code === 'market_subscription_choice_invalid') {
      return call(subscriptionPath(itemId), 'PUT', undefined, account)
    }
    throw e
  }
}

/** This device's choices for an add-on as the server's cell (parent store id → boolean): only parents with a choice here.
 *  null = this device's choices could not be read (send nothing: the server would replace the cell and wipe the other side). */
export function dataAccessForServer(addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[]): Record<string, boolean> | null {
  const local = addonDataChoicesOf(addonId)
  if (!local) return null
  return Object.fromEntries(parents.filter((p) => typeof local[p.packageId] === 'boolean').map((p) => [p.id, local[p.packageId]]))
}

export interface SettingsGrant {
  sub?: Subscription
  installedDigest?: string
  revision?: string
  value: boolean
}

/** After a change here (Settings, "Install here"): send this device's choices to the account, only while the account still
 *  subscribes to it. With grant-patch only the originals just changed here are sent. For a legacy server that
 *  replaces the whole cell, originals just changed here
 *  (`changed`, package ids; absent = all) go as this device has them; the others keep the account's answer (read from
 *  "Subscribed add-ons"; another device may have changed it since), else this device's. An empty cell is never sent.
 *  'unknown' = this device's choices could not be read (nothing sent).
 *  `noteAs` (an account key, `accountKeyOf`): what was changed here is noted for that account before the PUT and dropped once it
 *  landed, so one that did not land (offline, the Store busy) is sent again later (`replayDataChoices`, G-ui ⑯). The account's
 *  cell could not even be read: noted all the same, with what the account had then not known. */
export function pushDataAccess(itemId: string, addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], changed?: readonly string[], noteAs?: string, reviewed?: SettingsGrant): Promise<'pushed' | 'not-subscribed' | 'unknown' | 'nothing'> {
  // one at a time per item: a push reads the account's cell after the previous PUT landed, so two quick changes (each side of
  // an adapter) never send a cell built from the account's answer as it was before the first one
  const run = (pushQueue.get(itemId) ?? Promise.resolve()).then(() => pushOnce(itemId, addonId, parents, changed, noteAs, reviewed))
  const tail = run.then(() => {}, () => {})
  pushQueue.set(itemId, tail)
  void tail.then(() => { if (pushQueue.get(itemId) === tail) pushQueue.delete(itemId) })
  return run
}
const pushQueue = new Map<string, Promise<void>>()
async function pushOnce(itemId: string, addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], changed?: readonly string[], noteAs?: string, reviewed?: SettingsGrant): Promise<'pushed' | 'not-subscribed' | 'unknown' | 'nothing'> {
  await loadAddonDataChoices()
  const mine = dataAccessForServer(addonId, parents)
  if (!mine) return 'unknown'
  const isChanged = (p: Pick<AddonParentRef, 'packageId'>): boolean => !changed || changed.includes(p.packageId)
  const here = addonDataChoicesOf(addonId)
  const want = Object.fromEntries(parents.filter((p) => isChanged(p) && typeof mine[p.id] === 'boolean').map((p) => [p.id, mine[p.id]]))
  if (reviewed && Object.values(want).some((v) => v !== reviewed.value)) return 'nothing'
  const original = reviewed?.sub
  const matches = !!original?.subscriptionId && original.itemId === itemId && !!original.digest && original.digest === reviewed?.installedDigest
    && parents.filter(isChanged).every((p) => original.item?.addon?.parents?.some((x) => x.id === p.id && x.packageId === p.packageId))
  const note = (was?: Cell, digest: string | null = null, subscriptionId?: string, disposition?: Disposition) => {
    if (!noteAs) return
    return notePendingDataChoice(noteAs, itemId, want, { parents, slug: addonId, here, was, digest, subscriptionId, revision: reviewed?.revision, disposition }, was ? undefined : { wasUnknown: true })
  }
  const keepForReview = (active = true) => {
    note(original?.dataAccess, reviewed?.installedDigest, original?.subscriptionId, 'review')
    if (active) for (const p of parents.filter(isChanged)) markReview(addonId, p.packageId)
  }
  const defer = (active: boolean) => {
    if (matches) note(original?.dataAccess ?? {}, original?.digest, original?.subscriptionId)
    else if (reviewed) keepForReview(active)
    else note()
  }
  let subs: SubscriptionList
  try { subs = await listSubscriptions() } catch (e) {
    if (!(e instanceof SubscriptionError && e.code === 'market_addon_disabled')) defer(!noteAs || await currentAccount() === noteAs)
    throw e
  }
  if (noteAs && await currentAccount() !== noteAs) { defer(false); accountChanged(noteAs) }
  const sub = subs.items.find((x) => x.itemId === itemId)
  if (subs.grantPatch || original?.subscriptionId) {
    if (!matches || !subs.grantPatch || !sub || sub.subscriptionId !== original?.subscriptionId || sub.digest !== original?.digest) {
      keepForReview()
      return 'unknown'
    }
  }
  if (!sub) return 'not-subscribed'
  const theirs = sub.dataAccess ?? {}
  const body: Record<string, boolean> = {}
  for (const p of parents) {
    const order = isChanged(p) ? [mine[p.id], theirs[p.id]] : [theirs[p.id], mine[p.id]]
    const v = order.find((x) => typeof x === 'boolean')
    if (typeof v === 'boolean') body[p.id] = v
  }
  if (!Object.keys(body).length) return 'nothing'
  const patch = subs.grantPatch
  if (patch && !Object.keys(want).length) return 'nothing'
  const baseline = original?.dataAccess ?? {}
  const noted = patch ? note(baseline, original?.digest, original?.subscriptionId) : note(Object.fromEntries(parents.filter((p) => typeof theirs[p.id] === 'boolean').map((p) => [p.id, theirs[p.id]])), sub.digest, sub.subscriptionId)
  bumpCellGen(itemId) // a replay that read the cell before this sends nothing (it reads it again next time)
  try {
    if (patch && !sub.digest && Object.values(want).includes(true)) throw new GrantConflict('replaced')
    await dispatch(subscriptionPath(itemId), 'PUT', patch ? grantBody(want, baseline, original?.digest, original?.subscriptionId) : { dataAccess: body }, noteAs)
  } catch (e) {
    if (e instanceof GrantConflict && noteAs && noted) {
      if (await settleConflict(e, noteAs, noted)) return 'pushed'
      throw e
    }
    if (noteAs && noted && definitive(e)) await dropRefused(noteAs, noted)
    throw e
  }
  if (noteAs && noted) clearPendingDataChoice(noteAs, itemId, noted)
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
/**
 * A choice on its way to the account. `want`: parent store id → the choice to send. `was`: what the account had for those
 * parents when it was made (absent = no answer); sent later only where the account still has it (another device's newer
 * answer stays). `pkg`: the package each parent was then (the server keeps a grant for that package only): one the add-on
 * no longer sits on is never sent. `here`: this device's choice for those parents right after it was made, as the main
 * process had it (absent = no answer; null = could not be read); one changed here since is not sent (this device's choice
 * now stands). `slug`: the add-on's folder, where this device's choices are read.
 */
type Disposition = 'local' | 'review'
interface GrantReceipt {
  revision?: string
  disposition?: Disposition
}
export interface PendingDataChoice extends GrantReceipt {
  itemId: string; slug: string; want: Record<string, boolean>; was: Record<string, boolean>; pkg: Record<string, string>
  here: Record<string, boolean> | null; at: number
  /** Unknown baseline: only fill an unanswered cell. Legacy v1 notes can mark the whole row this way. */
  wasUnknown?: true
  digest?: string | null
  subscriptionId?: string
  /** A merged row keeps each original's generation and unknown flags for independent settlement. */
  parts?: Record<string, GrantReceipt & { at: number; unknown?: true; unreadable?: true; digest?: string | null; subscriptionId?: string }>
  /** Restore rounds this "yes"-only note has held the add-on back (G-ui 11: bounded, see HOLD_YES_ROUNDS). */
  holds?: number
}
/** What a note is made from: the add-on's originals as the card had them, its folder here, this device's choices for it
 *  right after the choice was made (by package id; null = could not be read) and the account's answer then. */
export interface PendingNoteContext extends GrantReceipt {
  parents: ReadonlyArray<Pick<AddonParentRef, 'id' | 'packageId'>>
  slug: string
  here: Record<string, boolean> | null
  digest?: string | null
  subscriptionId?: string
  was?: Record<string, boolean>
}
type PendingStore = Record<string, Record<string, unknown>>
const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** The whole store; null = it is there but can't be read (not known, which is never taken as "nothing noted"): its text
 *  does not parse, or reading it throws (G-ui ⑯: a read that throws is not "nothing noted" either). */
function readPending(): PendingStore | null {
  let store: Storage | undefined
  try { store = globalThis.localStorage } catch { return null }
  if (!store) return {} // no storage here at all: nothing can be kept either
  let raw: string | null
  try { raw = store.getItem(PENDING_KEY) } catch { return null }
  if (raw === null) return {}
  try {
    const all: unknown = JSON.parse(raw)
    return plainObject(all) && Object.values(all).every(plainObject) ? all as PendingStore : null
  } catch { return null }
}
/** The store's text is there and does not parse (read again: a read that throws is not this — then it is not known what it
 *  holds, and nothing is set aside or written over). */
function pendingUnparseable(): boolean {
  let raw: string | null
  try { raw = localStorage.getItem(PENDING_KEY) } catch { return false }
  if (raw === null) return false
  try { const all: unknown = JSON.parse(raw); return !(plainObject(all) && Object.values(all).every(plainObject)) } catch { return true }
}
/** A store that can't be read: its text is copied under another key (never overwritten), then it starts again. Throws
 *  when the copy can't be made (then nothing is removed). */
function setPendingAside(): void {
  localStorage.setItem(`${PENDING_KEY}.unreadable.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`, localStorage.getItem(PENDING_KEY) ?? '')
  localStorage.removeItem(PENDING_KEY)
}
/** `unreadable`: what a store that can't be read gets. 'keep' = left exactly as it is (nothing written); 'setAside' = set
 *  aside first (`setPendingAside`), so a new note is not lost to records nobody can read (they could not be sent either way). */
function writePending(account: string, fn: (r: Record<string, unknown>) => void, unreadable: 'keep' | 'setAside'): void {
  try {
    let all = readPending()
    if (!all) {
      // only a store whose text does not parse is set aside; one that could not be read (threw) is left as it is
      if (unreadable === 'keep' || !pendingUnparseable()) return
      setPendingAside()
      all = {}
    }
    const mine = all[account] ?? {}
    fn(mine)
    if (Object.keys(mine).length) all[account] = mine
    else delete all[account]
    if (Object.keys(all).length) localStorage.setItem(PENDING_KEY, JSON.stringify(all))
    else localStorage.removeItem(PENDING_KEY)
  } catch { /* private mode / full: nothing kept, nothing sent again */ }
}
const boolCell = (v: unknown): Record<string, boolean> => dataAccessOf(v)
function noteOf(raw: unknown): PendingDataChoice | null {
  if (!plainObject(raw) || typeof raw.itemId !== 'string' || !raw.itemId) return null
  const pkg = plainObject(raw.pkg) ? Object.fromEntries(Object.entries(raw.pkg).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1])) : {}
  return {
    itemId: raw.itemId, slug: str(raw.slug), want: boolCell(raw.want), was: boolCell(raw.was), pkg, here: plainObject(raw.here) ? boolCell(raw.here) : null, at: typeof raw.at === 'number' ? raw.at : 0,
    ...(plainObject(raw.parts) ? { parts: Object.fromEntries(Object.entries(raw.parts).filter(([, v]) => plainObject(v) && typeof v.at === 'number')) as PendingDataChoice['parts'] } : {}),
    ...(str(raw.revision) && { revision: str(raw.revision) }),
    ...(raw.disposition === 'review' || raw.disposition === 'local' ? { disposition: raw.disposition } : {}),
    ...(str(raw.subscriptionId) && { subscriptionId: str(raw.subscriptionId) }),
    ...(raw.digest !== undefined && { digest: str(raw.digest) || null }),
    ...(raw.wasUnknown === true ? { wasUnknown: true as const } : {}),
    ...(typeof raw.holds === 'number' && Number.isFinite(raw.holds) && raw.holds > 0 ? { holds: Math.floor(raw.holds) } : {}),
  }
}
/** This account's notes; null = the store can't be read (not known). */
export function pendingDataChoicesKnown(account: string): PendingDataChoice[] | null {
  const all = readPending()
  if (!all) return null
  return Object.values(all[account] ?? {}).flatMap((r) => { const n = noteOf(r); return n ? [n] : [] })
}
/** This account's notes (none when the store can't be read). */
export const pendingDataChoices = (account: string): PendingDataChoice[] => pendingDataChoicesKnown(account) ?? []
const partOf = (p: PendingDataChoice, k: string) => p.parts?.[k] ?? {
  at: p.at, revision: p.revision, disposition: p.disposition, digest: p.digest, subscriptionId: p.subscriptionId, ...(p.wasUnknown ? { unknown: true as const } : {}), ...(p.here === null ? { unreadable: true as const } : {}),
}

const samePart = (a: ReturnType<typeof partOf>, b: ReturnType<typeof partOf>) =>
  a.at === b.at && a.revision === b.revision && a.disposition === b.disposition && a.subscriptionId === b.subscriptionId && a.digest === b.digest

/** Keep only these parent choices, including their individual baselines and generations. */
function subset(p: PendingDataChoice, keys: string[]): PendingDataChoice {
  const pick = <T>(v: Record<string, T>) => Object.fromEntries(keys.filter((k) => Object.hasOwn(v, k)).map((k) => [k, v[k]]))
  const first = partOf(p, keys[0])
  const single = keys.every((k) => samePart(partOf(p, k), first))
  return {
    itemId: p.itemId, slug: p.slug, want: pick(p.want), was: pick(p.was), pkg: pick(p.pkg),
    here: single && first.unreadable ? null : pick(p.here ?? {}),
    at: single ? first.at : p.at,
    ...(single && first.revision && { revision: first.revision }),
    ...(single && first.disposition && { disposition: first.disposition }),
    ...(single && first.subscriptionId && { subscriptionId: first.subscriptionId }),
    ...(single && first.digest !== undefined && { digest: first.digest }),
    ...(single && first.unknown ? { wasUnknown: true } : {}),
    ...(!single && p.parts ? { parts: pick(p.parts) } : {}),
  }
}

/** Merge inside the synchronous store update, never from a snapshot taken before the subscription GET.
 *  Return only the new part: its completion cannot clear another parent's or a later choice. */
export function notePendingDataChoice(account: string, itemId: string, want: Record<string, boolean>, ctx: PendingNoteContext, extra?: { wasUnknown?: true }): PendingDataChoice | undefined {
  const pkg = Object.fromEntries(ctx.parents.filter((p) => typeof want[p.id] === 'boolean').map((p) => [p.id, p.packageId]))
  const keys = Object.keys(pkg)
  if (!keys.length) return
  const next = subset({
    itemId, slug: ctx.slug, revision: ctx.revision, disposition: ctx.disposition, digest: ctx.digest, subscriptionId: ctx.subscriptionId, want, was: ctx.was ?? {}, pkg, at: Date.now() + Math.random(),
    here: ctx.here ? Object.fromEntries(keys.map((k) => [k, ctx.here![pkg[k]]])) : null,
    ...extra,
  }, keys)
  writePending(account, (r) => {
    const old = noteOf(r[itemId])
    const keep = old && Object.keys(old.want).filter((k) => !keys.includes(k) && !Object.values(pkg).includes(old.pkg[k]))
    if (!old || !keep?.length) { r[itemId] = next; return }
    const prev = subset(old, keep)
    r[itemId] = {
      itemId, slug: next.slug, at: next.at,
      want: { ...prev.want, ...next.want }, was: { ...prev.was, ...next.was }, pkg: { ...prev.pkg, ...next.pkg },
      here: { ...prev.here, ...next.here },
      parts: Object.fromEntries([...keep.map((k) => [k, partOf(prev, k)]), ...keys.map((k) => [k, partOf(next, k)])]),
    }
  }, 'setAside')
  return next
}

export function clearPendingDataChoice(account: string, itemId: string, only?: PendingDataChoice): void {
  writePending(account, (r) => {
    const cur = noteOf(r[itemId])
    if (!only || !cur) { delete r[itemId]; return }
    const keep = Object.keys(cur.want).filter((k) => !Object.hasOwn(only.want, k) || !samePart(partOf(cur, k), partOf(only, k)))
    if (!keep.length) delete r[itemId]
    else if (keep.length !== Object.keys(cur.want).length) r[itemId] = subset(cur, keep)
  }, 'keep')
}
const stillNoted = (account: string, p: PendingDataChoice): boolean => {
  const cur = noteOf(readPending()?.[account]?.[p.itemId])
  return !!cur && Object.keys(p.want).every((k) => Object.hasOwn(cur.want, k) && samePart(partOf(cur, k), partOf(p, k)))
}

// Retire only the affected generation, before any local I/O. A sibling can still go online.
function retire(account: string, p: PendingDataChoice, disposition: Disposition): PendingDataChoice | undefined {
  let retired: PendingDataChoice | undefined
  writePending(account, (r) => {
    const cur = noteOf(r[p.itemId])
    if (!cur) return
    const keys = Object.keys(cur.want)
    const selected = keys.filter((k) => Object.hasOwn(p.want, k) && samePart(partOf(cur, k), partOf(p, k)))
    if (!selected.length) return
    cur.parts = Object.fromEntries(keys.map((k) => [k, selected.includes(k) ? { ...partOf(cur, k), disposition } : partOf(cur, k)]))
    r[p.itemId] = subset(cur, keys)
    retired = subset(cur, selected)
  }, 'keep')
  return retired
}

// A mark per add-on, changed by every writer of its account cell on this device (and by unsubscribing) before it writes,
// shared by this device's windows: a replay that read the cell before a change sends nothing then (next time it reads again).
const CELL_GEN_KEY = 'forsion.addonDataAccessCellGen.v1'
function cellGen(itemId: string): string {
  try { const all: unknown = JSON.parse(localStorage.getItem(CELL_GEN_KEY) || '{}'); return plainObject(all) && typeof all[itemId] === 'string' ? all[itemId] as string : '' } catch { return '?' }
}
function bumpCellGen(itemId: string): void {
  try {
    let all: Record<string, unknown> = {}
    try { const x: unknown = JSON.parse(localStorage.getItem(CELL_GEN_KEY) || '{}'); if (plainObject(x)) all = x } catch { /* starts again */ }
    all[itemId] = `${Date.now()}.${Math.random().toString(36).slice(2)}`
    localStorage.setItem(CELL_GEN_KEY, JSON.stringify(all))
  } catch { /* no storage: nothing to tell */ }
}

/** Refusals about one item that can change back (its original's author closed add-ons for now; an original is off the
 *  Store for now): its note stays, the others still go. */
const LATER = new Set(['market_subscription_parent_closed', 'market_subscription_unavailable'])
/** A refusal that sending again will not change: the item is gone (404 market_not_found), a server that does not keep the
 *  choice on the account (a 404 of its own, no such route), the add-on's originals changed, a bad cell. Not the Store's
 *  add-on switch being off (also a 404: that one waits). */
const definitive = (e: unknown): boolean => e instanceof SubscriptionError && !LATER.has(e.code ?? '') &&
  ([400, 403, 409, 410, 422].includes(e.status) || (e.status === 404 && e.code !== 'market_addon_disabled'))
/** Not about this item (offline, signed out, the Store busy or its add-on switch off): the round stops, every note kept. */
const notThisItem = (e: unknown): boolean => !(e instanceof SubscriptionError) || e.status === 0 || e.status === 401 ||
  e.status === 408 || e.status === 429 || e.status >= 500 || e.code === 'market_addon_disabled'
const sameCell = (a: Record<string, boolean>, b: Record<string, boolean>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v)
/**
 * The account will not take this note: it goes, except a "no" this device has not taken — its choices still say "yes"
 * there exactly as when the note was made (the save having failed): that one is kept here now, and the note stays until
 * it is (a restore round holds the add-on back while it does). Only those: a choice changed here since (a "yes" given in
 * Settings) is left as it is. Still "yes" where what it was then is not known, or this device's choices can't be read
 * now: nothing is written and the note stays.
 */
async function dropRefused(account: string, p: PendingDataChoice): Promise<void> {
  const local = retire(account, p, 'local')
  if (!local) return
  const refusals = Object.keys(local.want).filter((k) => local.want[k] === false)
  const grants = Object.keys(local.want).filter((k) => local.want[k] === true)
  if (grants.length) clearPendingDataChoice(account, p.itemId, subset(local, grants))
  if (!refusals.length) return
  await settleLocalRefusals(account, subset(local, refusals))
}

async function settleLocalRefusals(account: string, p: PendingDataChoice): Promise<void> {
  const now = await dataChoicesNow(p.slug)
  if (!now || await currentAccount() !== account || !stillNoted(account, p)) return
  const fix: Record<string, boolean> = {}
  const unsettled = new Set<string>()
  for (const [k, v] of Object.entries(p.want)) {
    const pkg = p.pkg[k]
    if (v !== false || !pkg || now[pkg] === false) continue
    // Still unset on a later retry after a lost CAS: releasing the note would restore the account's old grant.
    if (now[pkg] === undefined) {
      if (p.here?.[k] === true) unsettled.add(k)
      continue
    }
    if (!p.here || partOf(p, k).unreadable) {
      markReview(p.slug, pkg)
      unsettled.add(k)
      continue
    }
    if (p.here[k] === true) fix[pkg] = false
  }
  if (Object.keys(fix).length) {
    const b = window.tangu?.addonDataAccess
    if (!b || !stillNoted(account, p)) return
    const expect = Object.fromEntries(Object.keys(fix).map((pkg) => [pkg, true]))
    const result = await b.set(p.slug, fix, expect).catch(() => null)
    if (!result || (!result.ok && result.reason !== 'changed')) return
    // The whole patch was rejected. Only an explicit "no" settles a revocation. An unset choice is still pending.
    if (!result.ok) {
      const denied = Object.keys(p.want).filter((k) => Object.hasOwn(fix, p.pkg[k]) && result.current[p.pkg[k]] === false)
      if (denied.length) clearPendingDataChoice(account, p.itemId, subset(p, denied))
      return
    }
  }
  const settled = Object.keys(p.want).filter((k) => !unsettled.has(k))
  if (settled.length) clearPendingDataChoice(account, p.itemId, subset(p, settled))
}

// The local gate is per installed add-on and package. Remember an unresolved decision separately from
// the retry queue so reopening a card (default yes) or automatic restore cannot silently answer it.
const REVIEW_PREFIX = 'forsion.addonGrantReview.v1.'
const reviewKey = (slug: string, pkg: string) => REVIEW_PREFIX + JSON.stringify([slug, pkg])
export function needsGrantReview(slug: string, pkg: string): boolean {
  try { return localStorage.getItem(reviewKey(slug, pkg)) !== null } catch { return true }
}
export function confirmGrant(slug: string, pkg: string): void {
  try { localStorage.removeItem(reviewKey(slug, pkg)) } catch { /* keep asking */ }
}

function markReview(slug: string, pkg: string): void {
  try { if (!closingGrant(slug, pkg)) localStorage.setItem(reviewKey(slug, pkg), 'review') } catch { /* keep the pending choice */ }
}

// Retry only the original account's exact write. A value-only legacy marker cannot prove ownership.
async function closeGrant(account: string, slug: string, pkg: string, revision: string): Promise<void> {
  const key = reviewKey(slug, pkg)
  const marker = JSON.stringify({ account, revision })
  const result = await unsetStaleGrant(slug, pkg, revision).catch(() => 'retry')
  try {
    if (result === 'retry' || localStorage.getItem(key) !== marker) return
    if (result === 'newer') localStorage.removeItem(key)
    else localStorage.setItem(key, 'review')
  } catch { /* retry */ }
}
async function retryLocalClosures(account: string): Promise<void> {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(REVIEW_PREFIX)) continue
      const raw = localStorage.getItem(key)
      if (!raw?.startsWith('{')) continue
      const marker = JSON.parse(raw)
      if (marker.account !== account || !str(marker.revision) || await currentAccount() !== account) continue
      const pair = JSON.parse(key.slice(REVIEW_PREFIX.length))
      if (Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === 'string') && localStorage.getItem(key) === raw) {
        await closeGrant(account, pair[0], pair[1], marker.revision)
      }
    }
  } catch { /* leave unreadable records alone */ }
}
export function closingGrant(slug: string, pkg: string): boolean {
  try {
    const marker = localStorage.getItem(reviewKey(slug, pkg))
    return marker === 'closing' || marker?.startsWith('{') === true
  } catch { return true }
}

/** Only the named keys are in a 409. Never use them as a replacement cell. */
export async function reviewConflict(e: GrantConflict, account: string, slug: string, parents: PendingNoteContext['parents'], want: Cell, receipt?: string | PendingDataChoice): Promise<boolean> {
  if (e.reason === 'not_subscribed' || await currentAccount() !== account) return false
  const unresolved = parents.filter(({ id }) => Object.hasOwn(want, id) && (e.reason === 'replaced' || e.current[id] !== want[id]))
  if (e.reason === 'changed' && unresolved.length === 1) {
    const value = e.current[unresolved[0].id]
    e.message = translate(value === true ? 'market.subs.grantAllowed' : value === false ? 'market.subs.grantDenied' : 'market.subs.grantUnset')
  }
  for (const { id, packageId } of unresolved) {
    if (await currentAccount() !== account) break
    const revision = typeof receipt === 'string' ? receipt : receipt && partOf(receipt, id).revision
    if (!want[id] || !revision) { markReview(slug, packageId); continue }
    try { localStorage.setItem(reviewKey(slug, packageId), JSON.stringify({ account, revision })) } catch { /* still try the CAS */ }
    await closeGrant(account, slug, packageId, revision)
  }
  return !unresolved.length
}

async function settleConflict(e: GrantConflict, account: string, p: PendingDataChoice): Promise<boolean> {
  if (!stillNoted(account, p)) return false
  const parents = Object.entries(p.pkg).map(([id, packageId]) => ({ id, packageId }))
  clearPendingDataChoice(account, p.itemId, p)
  return reviewConflict(e, account, p.slug, parents, p.want, p)
}

/**
 * A collection's add-on just subscribed by this run (its cell is new): note the card's choice, PUT it, drop the note once it
 * landed. Not landed = sent again later (`replayDataChoices`); a refusal that will not change = dropped (see `dropRefused`).
 * A dispatch rejection stops the whole collection. Other failures return false.
 */
export async function sendNewDataChoice(account: string, itemId: string, want: Record<string, boolean>, ctx: Omit<PendingNoteContext, 'was'>, readNew?: () => Promise<SubscriptionList>): Promise<boolean> {
  if (!Object.keys(want).length) return true
  if (await currentAccount() !== account) accountChanged(account)
  // The one-click receipt lacks instance IDs. Probe after the POST, before this item's write.
  const list = await (readNew ?? listSubscriptions)().catch(() => null)
  const patch = list?.grantPatch
  if (await currentAccount() !== account) accountChanged(account)
  const sub = list?.items.find((s) => s.itemId === itemId)
  const unbound = !list || (patch && sub && !sub.subscriptionId)
  const note = notePendingDataChoice(account, itemId, want, { ...ctx, was: {}, subscriptionId: sub?.subscriptionId, disposition: unbound ? 'review' : undefined })
  if (unbound) {
    for (const p of ctx.parents) if (Object.hasOwn(want, p.id)) markReview(ctx.slug, p.packageId)
    return false
  }
  bumpCellGen(itemId)
  try {
    if (patch) {
      if (!sub) throw new GrantConflict('not_subscribed')
      if (sub.digest !== ctx.digest || (!ctx.digest && Object.values(want).includes(true))) throw new GrantConflict('replaced')
      if (!sub.subscriptionId || Object.keys(want).some((k) => sub.dataAccess?.[k] !== undefined)) throw new GrantConflict('changed', sub.dataAccess)
    }
    await dispatch(subscriptionPath(itemId), 'PUT', patch ? grantBody(want, {}, ctx.digest, sub?.subscriptionId) : { dataAccess: want }, account)
    if (note) clearPendingDataChoice(account, itemId, note)
    return true
  } catch (e) {
    if (e instanceof SubscriptionError && e.code === 'account_changed') throw e
    if (e instanceof GrantConflict && note) {
      if (await settleConflict(e, account, note)) return true
      throw e
    }
    if (note && definitive(e)) await dropRefused(account, note)
    return false
  }
}

/**
 * Send the data choices still noted for this account (each restore round, Store › Installed; "Install here" right away):
 * only while it is still the signed-in account (asked before reading and again before each PUT), and only for add-ons it
 * still subscribes to (an unsubscribed one: the note is dropped, it never subscribes again through this). Each parent goes
 * as noted where the add-on still sits on the package it was made for, this device still has what it had then (read from
 * the main process; can't be read = nothing sent), and the account still has what it had then; the rest of the cell stays
 * the account's. Nothing noted (or "Plugin add-ons" off, or the notes can't be read) = no request and no IPC at all.
 */
export async function replayDataChoices(account: string, only?: readonly string[], onConflict?: (e: GrantConflict) => void): Promise<void> {
  if (!addonsEnabled()) return
  await retryLocalClosures(account)
  const notes = (pendingDataChoicesKnown(account) ?? []).filter((p) => !only || only.includes(p.itemId))
  for (const p of notes) {
    // one at a time per item (with Settings' pushes): each reads the account's cell after the previous PUT landed
    const run = (pushQueue.get(p.itemId) ?? Promise.resolve()).then(() => replayOne(account, p, onConflict))
    const tail = run.then(() => {}, () => {})
    pushQueue.set(p.itemId, tail)
    void tail.then(() => { if (pushQueue.get(p.itemId) === tail) pushQueue.delete(p.itemId) })
    if ((await run.catch(() => 'stop')) === 'stop') return
  }
}
async function replayOne(account: string, p: PendingDataChoice, onConflict?: (e: GrantConflict) => void): Promise<'ok' | 'stop'> {
  const gen = cellGen(p.itemId) // before the cell is read: a write of it here after this point wins
  if ((await currentAccount()) !== account) return 'stop' // someone else signed in: kept for when this account is back
  const keys = Object.keys(p.want)
  // A note queued after an account switch must surface only when its owner returns.
  for (const k of keys) if (partOf(p, k).disposition === 'review' && stillNoted(account, subset(p, [k]))) markReview(p.slug, p.pkg[k])
  const local = keys.filter((k) => partOf(p, k).disposition === 'local')
  if (local.length) await settleLocalRefusals(account, subset(p, local))
  const online = keys.filter((k) => !partOf(p, k).disposition)
  if (!online.length) return 'ok'
  if (online.length !== keys.length) p = subset(p, online)
  let subs: SubscriptionList
  try { subs = await listSubscriptions() } catch { return 'stop' } // offline / switch off: next time
  if (await currentAccount() !== account) return 'stop'
  if (subs.grantPatch) {
    const unbound = online.filter((k) => !partOf(p, k).subscriptionId)
    if (unbound.length) {
      const waiting = retire(account, subset(p, unbound), 'review')
      if (waiting) for (const pkg of Object.values(waiting.pkg)) markReview(p.slug, pkg)
      onConflict?.(new GrantConflict('changed'))
      const bound = online.filter((k) => partOf(p, k).subscriptionId)
      if (!bound.length) return 'ok'
      p = subset(p, bound)
    }
  }
  const s = subs.items.find((x) => x.itemId === p.itemId)
  if (!s) {
    clearPendingDataChoice(account, p.itemId, p)
    if (subs.grantPatch) onConflict?.(new GrantConflict('not_subscribed'))
    return 'ok'
  }
  // this device's choices now, as the gate reads them; not known = nothing sent, kept for next time
  const now = await dataChoicesNow(p.slug)
  if (!now) return 'ok'
  const parents = s.item?.addon?.parents ?? []
  const theirs = s.dataAccess ?? {}
  const patch = subs.grantPatch
  // Keep a previously guarded note pending on rollback. Legacy notes still use the original request body.
  if (!patch && Object.keys(p.want).some((k) => partOf(p, k).subscriptionId)) return 'ok'
  const body: Cell = patch ? {} : { ...theirs }
  // Never attach an earlier decision to a fresh subscription, even if its timestamp and digest match.
  if (patch && !s.subscriptionId) { onConflict?.(new GrantConflict('changed', theirs)); return 'stop' }
  const ended: string[] = [], replaced: string[] = [], changed: string[] = []
  const sent = new Set<string>()
  for (const [k, v] of Object.entries(p.want)) {
    const pkg = p.pkg[k]
    const part = partOf(p, k)
    if (patch && part.subscriptionId && part.subscriptionId !== s.subscriptionId) { ended.push(k); continue }
    // the add-on sits on another package there now: the choice was for the old one, never this one (the account asks again)
    // Settings may have been offline before it could even read the store id. Resolve by the exact package then.
    const id = k === `@${pkg}` ? parents.find((x) => x.packageId === pkg)?.id : k
    if (!pkg || !id || !parents.some((x) => x.id === id && x.packageId === pkg)) continue
    // changed here since it was made (Settings): this device's choice now stands. A "no" still goes while this device says
    // "yes" as it did then, or can't tell what it said then (its save failed: the "no" is what the user chose); it is
    // held back only by a "yes" given here since. A "yes" goes only while this device has what it had then (not known
    // then: unless this device says "no" now).
    const cur = now[pkg], then = p.here?.[k]
    if (v === false ? !part.unreadable && cur === true && then !== true : !part.unreadable ? cur !== then : cur === false) continue
    if (patch && ((v && !part.digest) || (part.digest && part.digest !== s.digest))) { replaced.push(k); continue }
    if (theirs[id] === (part.unknown ? undefined : p.was[k])) {
      if (!patch || theirs[id] !== v) { body[id] = v; sent.add(k) }
    } else if (patch && theirs[id] !== v) changed.push(k)
  }
  if (await currentAccount() !== account) return 'stop'
  if (ended.length || replaced.length || changed.length) {
    if (cellGen(p.itemId) !== gen || !stillNoted(account, p)) return 'ok'
    for (const [reason, keys] of [['not_subscribed', ended], ['replaced', replaced], ['changed', changed]] as const) {
      if (!keys.length) continue
      const conflict = new GrantConflict(reason, theirs)
      await settleConflict(conflict, account, subset(p, keys))
      onConflict?.(conflict)
    }
    const keep = Object.keys(p.want).filter((k) => !ended.includes(k) && !replaced.includes(k) && !changed.includes(k))
    if (!keep.length) return 'ok'
    p = subset(p, keep)
    if (await currentAccount() !== account) return 'stop'
  }
  if (!Object.keys(body).length || (!patch && sameCell(body, theirs))) { clearPendingDataChoice(account, p.itemId, p); return 'ok' }
  // the last moment: unsubscribed here meanwhile (the note is gone), or the cell written here since it was read → not now
  if (cellGen(p.itemId) !== gen || !stillNoted(account, p)) return 'ok'
  bumpCellGen(p.itemId)
  try {
    await dispatch(subscriptionPath(p.itemId), 'PUT', patch ? grantBody(body, theirs, s.digest, s.subscriptionId) : { dataAccess: body }, account)
  } catch (e) {
    if (e instanceof GrantConflict) {
      // A conflict reply names only the keys in expect, not already-settled siblings.
      const skipped = Object.keys(p.want).filter((k) => !sent.has(k))
      if (skipped.length) clearPendingDataChoice(account, p.itemId, subset(p, skipped))
      if (!sent.size) return 'ok'
      const part = subset(p, [...sent])
      if (!await settleConflict(e, account, part)) onConflict?.(e)
      return 'ok'
    }
    if (definitive(e)) await dropRefused(account, p)
    else if (notThisItem(e)) return 'stop'
    // anything else about this one item: its note stays for next time, the notes after it still go
    return 'ok'
  }
  clearPendingDataChoice(account, p.itemId, p)
  return 'ok'
}
export const unsubscribeAddon = (itemId: string, account?: string): Promise<unknown> =>
  addonsEnabled() ? call(subscriptionPath(itemId), 'DELETE', undefined, account) : call(subscriptionPath(itemId), 'DELETE')

/** Which account a signed-in status belongs to (null = signed out): the key of this device's per-account record. */
export const accountKeyOf = (st: { loggedIn?: boolean; accountId?: string | null; username?: string | null } | null | undefined): string | null =>
  st?.loggedIn ? (st.accountId || st.username || null) : null
export async function currentAccount(): Promise<string | null> {
  const auth = await window.tangu?.authStatus?.().catch(() => null)
  return accountKeyOf(auth)
}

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
const mineAnswerOf = (j: { items?: Array<{ id?: unknown }>; collectionSubscriptions?: unknown }): MineAnswer => ({
  ids: new Set((Array.isArray(j.items) ? j.items : []).map((x) => str(x?.id)).filter(Boolean)),
  collectionSubscriptions: j.collectionSubscriptions === true,
})
// an answer that is not an object (a body that could not be read) is not known: never "none" and never "no skip list"
const readMine = () => call<unknown>('/market/mine').then((j) => {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  return mineAnswerOf(j as { items?: Array<{ id?: unknown }>; collectionSubscriptions?: unknown })
})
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
  if (addonsEnabled()) bumpCellGen(itemId) // before it leaves: a replay of a noted choice that already read the cell sends nothing now
  await unsubscribeAddon(itemId, account)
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

/** How many restore rounds a "yes"-only note this device can't settle holds its add-on back (G-ui 11). */
export const HOLD_YES_ROUNDS = 3
const yesOnly = (p: PendingDataChoice): boolean => { const v = Object.values(p.want); return v.length > 0 && v.every((x) => x === true) }
/** One more round held back by this note (only the same note: a newer one starts again). Can't be written = not counted. */
function countHold(account: string, p: PendingDataChoice): void {
  writePending(account, (r) => {
    const cur = noteOf(r[p.itemId])
    if (cur && JSON.stringify(cur) === JSON.stringify(p)) r[p.itemId] = { ...(r[p.itemId] as Record<string, unknown>), holds: (cur.holds ?? 0) + 1 }
  }, 'keep')
}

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
  // still noted after that = the account's cell for it is not the choice made here yet: not installed from it this round.
  // The notes can't be read = which ones is not known: none of them this round, and the notes are set aside (kept under
  // another key) so the next round goes ahead; what they held is installed from the account's answer from then on.
  // Read failed (threw, G-ui ⑯) = not known either: none of them this round, and nothing is set aside or cleared.
  const notes = env.replayPending ? pendingDataChoicesKnown(account) : []
  if (!notes && pendingUnparseable()) { try { setPendingAside() } catch { /* can't be copied: left as it is (held again next round) */ } }
  // A "yes"-only note this device can't settle (its choices stay unreadable, so the replay never tells) holds its add-on back a
  // few rounds only (G-ui 11), then the add-on installs with nothing written here for those originals (no "yes" this device has
  // not got; Settings shows "Your call"). A note with a "no" in it always holds: its save here may have failed.
  const released = new Map((notes ?? []).filter((p) => yesOnly(p) && (p.holds ?? 0) >= HOLD_YES_ROUNDS).map((p) => [p.itemId, p]))
  const held = notes ? new Set(notes.filter((p) => !released.has(p.itemId)).map((p) => p.itemId)) : null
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
    const slug = s.install.installSlug
    if (item.addon.parents.some((p) => closingGrant(slug, p.packageId))) { skip('data-access'); continue }
    if (!held || held.has(s.itemId)) {
      const n = notes?.find((p) => p.itemId === s.itemId)
      if (n && yesOnly(n) && env.localDataAccess && await env.localDataAccess(n.slug).catch(() => null) === null) countHold(account, n)
      skip('data-access'); continue
    }
    if (device.seen.includes(s.itemId)) { skip('removed-here'); continue }
    if ((device.failed[s.itemId]?.n ?? 0) >= MAX_FAILS) { skip('failed'); continue }
    if (item.addon.parents.some((p) => p.placeholder || baseState(p, env.plugins()) !== null)) { skip('base'); continue }
    if (!(await env.fits(s.install))) { skip('incompatible'); continue }
    // read again right before installing: another round (or window) may have installed it meanwhile
    installed = await env.installed()
    if (installedBySlug(installed, s.install.installSlug)) { markInstalledHere(account, s.itemId); skip('here'); continue }
    if (env.epoch() !== started || (await env.account()) !== account) break // the account moved while this was checked
    // A revocation may arrive during compatibility checks, the local read, or the write itself.
    const unchanged = (): boolean => {
      if (!env.replayPending) return true
      const current = pendingDataChoicesKnown(account)
      return !!current && JSON.stringify(current.find((p) => p.itemId === s.itemId)) === JSON.stringify(released.get(s.itemId))
    }
    try {
      // the account's data-access choice first (C3): what it answered is used here; an original it says nothing about keeps
      // what this device has (nothing here = nobody reads it until the user decides). A "yes" goes only where this device
      // has no answer at all, as the main process has it right now (not an older copy: a "no" written meanwhile stays).
      // This device's choices unreadable = the write is refused and nothing reads it either: the add-on still installs.
      // Any other failed write: not installed this round.
      if (env.setDataAccess && MARKET_ITEM_ID.test(s.install.installSlug)) {
        const patch: Record<string, boolean | null> = dataAccessFromServer(item.addon.parents, s.dataAccess ?? {})
        for (const pkg of Object.keys(patch)) if (needsGrantReview(slug, pkg)) delete patch[pkg]
        // a released "yes" note (G-ui 11): nothing written here for the originals it was about
        const letGo = released.get(s.itemId)
        if (letGo) for (const k of Object.keys(letGo.want)) { const pkg = letGo.pkg[k]; if (pkg) delete patch[pkg] }
        const local = env.localDataAccess ? await env.localDataAccess(slug).catch(() => null) : null
        // this device's choices unknown (null): no "yes" is written either (it could widen a "no" this device has)
        for (const [base, v] of Object.entries(patch)) if (v === true && (local === null || local[base] !== undefined)) delete patch[base]
        if (!unchanged()) { skip('data-access'); continue }
        const wrote = await env.setDataAccess(slug, patch).then(() => true, (e) => /could not be read/.test(ipcErrorText(e)))
        if (!wrote) { skip('data-access'); continue }
      }
      if (!unchanged()) { skip('data-access'); continue }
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
    setDataAccess: async (addonId, patch) => { await setAddonDataChoices(addonId, patch) },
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
export function resetSubscriptionsForTest(): void { running = null; again = false; authEpoch = 0; started = false; forgetMyItemIds() }
