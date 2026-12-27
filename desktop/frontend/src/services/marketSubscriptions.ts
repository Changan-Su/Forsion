/**
 * Store add-on subscriptions (plugin add-ons, phase 3 C2): "subscribe" = recorded on the Forsion account + installed
 * through the Store's normal install path; updates then come through the Store's existing update mechanism.
 *
 * Server (behind the `market_addons` switch, 404 when it is off):
 *   GET    /market/subscriptions            { limit, items: [{ itemId, subscribedAt, available, reason, item, install, digest, absorbedBy }] }
 *   PUT    /market/items/:id/subscription    idempotent; body { dataAccess? } replaces the cell. With grant-patch, guard one parent at a time.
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
 * The main process commits local choices and per-account delivery records together.
 * Only explicit confirmation advances a generation. Replay uses the signing account's
 * original baseline, and automatic restore waits for that account's records to clear.
 * A refusal or a decision awaiting review masks a local grant in the same generation.
 */
import { accountSyncDisabled } from './accountSyncOff'
import { accountKeyOf } from './addonAccount'
export { accountKeyOf } from './addonAccount'
import { compareAppVersions, marketplaceCompatibility } from '../../../shared/marketplace'
import { addonsEnabled } from '../amadeus/plugins/addons/flag'
import { addonDataChoicesOf, grantBridge, readGrants, writeGrants } from '../amadeus/plugins/addons/dataAccess'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { SEALED_BASES, UNBOUND_LEGACY_REFUSAL, grantGeneration, isLegacyGrantNote, legacyGrantKey, validBasePackage, type GrantState, type GrantDecision, type GrantRecord, type GrantReason, type LegacyGrantNote } from '../../../shared/addonDataAccess'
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
import { addonEngineOf } from './addonEngineFacts'
import { getMarketDetail, installMarket, listInstalled, type InstalledItem } from './marketService'

registerMessages({
  'market.subs.decisionChanged': { zh: '选择已变，请重新确认。', en: 'Your choices changed. Please confirm them again.' },
  'market.subs.clearFailed': { zh: '已退订，但没能清除这台设备上的读取权限。', en: 'Unsubscribed, but the read permissions could not be cleared on this device.' },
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
  subscriptionId?: string | null
  digest?: string | null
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
export interface SubscriptionList { caps?: string[]; limit: number; items: Subscription[] }

/** A server answer that is not 2xx, with the server's own wording in both languages when it gave them. */
export class SubscriptionError extends Error {
  constructor(public status: number, public code: string | null, message: string, public reason?: string,
    public values?: { dataAccess?: Record<string, unknown>; digest?: unknown },
    private readonly wording?: { detail?: string; detailEn?: string }) { super(message) }

  // Keep Error.message as received for existing consumers. Open dialogs can
  // re-render server-provided translations or the local HTTP fallback.
  get localizedMessage(): string {
    if (!this.wording) return this.message
    const { detail, detailEn } = this.wording
    return (currentLocale() === 'zh' ? detail || detailEn : detailEn || detail)
      || translate('market.subs.requestFailed', { status: this.status })
  }
}

// A dispatch-time rejection can precede the normal auth broadcast. Discard cards for the previous account now.
export const STORE_ACCOUNT_CHANGED = 'forsion:store-account-changed'
function accountChanged(account?: string): never {
  forgetMyItemIds()
  window.dispatchEvent(new CustomEvent(STORE_ACCOUNT_CHANGED, { detail: account }))
  throw new SubscriptionError(0, 'account_changed', translate('market.subs.changed'))
}
const accountUnverified = () =>
  new SubscriptionError(0, 'account_unverified', translate('market.subs.requestFailed', { status: 0 }))

/** A signed-in Store request (no body unless given): a non-2xx answer throws `SubscriptionError` with the server's wording. */
export async function accountCall<T>(path: string, method = 'GET', body?: unknown, account?: string): Promise<T> {
  if (account && await currentAccount() !== account) accountChanged(account)
  return dispatch<T>(path, method, body, account)
}

// No await between a replay's final generation check and dispatch.
async function dispatch<T>(path: string, method: string, body?: unknown, account?: string, requireAccountProof = false): Promise<T> {
  const fetch = window.tangu?.cloudFetch
  if (!fetch) throw new SubscriptionError(401, 'not_signed_in', translate('market.subs.requestFailed', { status: 401 }))
  const bind = !!account && currentPlatform() === 'desktop'
  if (requireAccountProof && !bind) throw accountUnverified()
  const r = await fetch({ path, method, ...(body !== undefined ? { body } : {}), ...(bind ? { expectAccountId: account } : {}) }).catch((error) => {
    if (requireAccountProof) throw accountUnverified()
    throw error
  })
  // An older Extend has no dispatch check. Do not settle a pending choice against another session.
  if (r.error === 'account_changed' || r.json?.error === 'account_changed') accountChanged(account)
  const checked = bind && r.accountChecked === true
  if (requireAccountProof && !checked) throw accountUnverified()
  // A verified disabled answer only retires an existing generation. It is
  // still authoritative if the deciding account signed out after dispatch.
  const disabled = checked && method === 'GET' && path === '/market/subscriptions' &&
    r.status === 404 && r.json?.error === 'market_addon_disabled'
  if (account && (requireAccountProof || !checked)) {
    const now = await window.tangu?.authStatus?.().catch(() => null)
    if (!disabled && (!now?.loggedIn || (bind ? now.accountId : accountKeyOf(now)) !== account)) accountChanged(account)
  }
  if (r.status >= 200 && r.status < 300) return r.json as T
  const j = (r.json && typeof r.json === 'object' ? r.json : {}) as { detail?: unknown; detailEn?: unknown; error?: unknown }
  const en = currentLocale() !== 'zh'
  const text = (en ? j.detailEn ?? j.detail : j.detail ?? j.detailEn)
  throw new SubscriptionError(r.status, typeof j.error === 'string' ? j.error : (r.error ?? null),
    typeof text === 'string' && text ? text : translate('market.subs.requestFailed', { status: r.status }), r.json?.reason, r.json?.values,
    { detail: typeof j.detail === 'string' ? j.detail : undefined, detailEn: typeof j.detailEn === 'string' ? j.detailEn : undefined })
}

const call = accountCall
const subscriptionPath = (id: string) => `/market/items/${encodeURIComponent(id)}/subscription`
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
function parseList(json: unknown): SubscriptionList {
  if (!json || typeof json !== 'object' || !Array.isArray((json as { items?: unknown }).items)) throw new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  const body = json as { caps?: unknown; limit?: unknown; items: unknown[] }
  const items = body.items.flatMap((raw): Subscription[] => {
    if (!raw || typeof raw !== 'object') return []
    const r = raw as Record<string, unknown>
    const itemId = str(r.itemId)
    if (!itemId) return []
    const card = r.item && typeof r.item === 'object' && str((r.item as { id?: unknown }).id) ? r.item as NonNullable<Subscription['item']> : null
    // The Store sends the add-on's package facts (`touches`) beside the card: keep them on it, so the install-here card
    // and the restore below see what the add-on brings to Tangu (the card's own copy, if any, wins).
    const item = card && r.touches && typeof r.touches === 'object' && !('touches' in card) ? { ...card, touches: r.touches } as typeof card : card
    const ins = r.install && typeof r.install === 'object' ? r.install as Record<string, unknown> : null
    return [{
      itemId,
      subscriptionId: str(r.subscriptionId) || null, digest: str(r.digest) || null,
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
  return { ...(Array.isArray(body.caps) ? { caps: body.caps } : {}), limit: typeof body.limit === 'number' ? body.limit : 0, items }
}

/** The server's `dataAccess` cell (parent store id → boolean); anything else in it is ignored. */
function dataAccessOf(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (k && typeof v === 'boolean') out[k] = v
  return out
}

export const listSubscriptions = async (account?: string): Promise<SubscriptionList> =>
  parseList(await call<unknown>('/market/subscriptions', 'GET', undefined, account))
async function listForGrants(account: string): Promise<SubscriptionList> {
  const status = await window.tangu?.authStatus?.().catch(() => null)
  if (!status) throw accountUnverified()
  if (accountKeyOf(status) !== account) {
    accountChanged(account)
  }
  const raw = await dispatch<unknown>('/market/subscriptions', 'GET', undefined, account, true)
  const list = parseList(raw)
  // Display can skip broken rows. A missing row here retires an outstanding
  // decision, so require a complete, unambiguous answer before applying it.
  const invalid = () => new SubscriptionError(0, 'bad_answer', translate('market.subs.requestFailed', { status: 0 }))
  if (!object(raw) || !Array.isArray(raw.items) ||
      (raw.caps !== undefined && (!Array.isArray(raw.caps) || raw.caps.some(v => typeof v !== 'string')))) throw invalid()
  const ids = new Set<string>()
  for (const row of raw.items) {
    if (!object(row) || !str(row.itemId) || ids.has(str(row.itemId)) || !object(row.dataAccess) ||
        (hasPatch(list.caps) && !str(row.subscriptionId)) ||
        Object.entries(row.dataAccess).some(([id, value]) => !id || typeof value !== 'boolean')) throw invalid()
    ids.add(str(row.itemId))
    const addon = object(row.item) ? row.item.addon : undefined
    if (addon == null) continue // Delisted items can lack add-on details.
    if (!object(addon) || !Array.isArray(addon.parents) || !addon.parents.length) throw invalid()
    const parents = new Set<string>(), packages = new Set<string>()
    for (const p of addon.parents) {
      if (!object(p) || !str(p.id) || !validBasePackage(p.packageId) ||
          parents.has(str(p.id)) || packages.has(p.packageId)) throw invalid()
      parents.add(str(p.id))
      packages.add(p.packageId)
    }
  }
  return list
}
/** Without `dataAccess` no body: the stored choice stays as it is. With it, that whole cell is replaced (C3: send every parent). */
export const subscribeAddon = (itemId: string, dataAccess?: Record<string, boolean>, account?: string): Promise<unknown> =>
  call(subscriptionPath(itemId), 'PUT', dataAccess ? { dataAccess } : undefined, account)

/** This device's choices for an add-on as the server's cell (parent store id → boolean): only parents with a choice here.
 *  null = this device's choices could not be read (send nothing: the server would replace the cell and wipe the other side). */
export function dataAccessForServer(addonId: string, parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[]): Record<string, boolean> | null {
  const local = addonDataChoicesOf(addonId)
  if (!local) return null
  return Object.fromEntries(parents.filter((p) => typeof local[p.packageId] === 'boolean').map((p) => [p.id, local[p.packageId]]))
}

export function dataAccessFromServer(parents: readonly Pick<AddonParentRef, 'id' | 'packageId'>[], cell: Record<string, boolean>): Record<string, boolean> {
  return Object.fromEntries(parents.filter((p) => typeof cell[p.id] === 'boolean').map((p) => [p.packageId, cell[p.id] && !SEALED_BASES.has(p.packageId)]))
}

// A mark per add-on, changed by every writer of its account cell on this device (and by unsubscribing) before it writes,
// shared by this device's windows: a replay that read the cell before a change sends nothing then (next time it reads again).
const CELL_GEN_KEY = 'forsion.addonDataAccessCellGen.v1'
function cellGen(itemId: string): string {
  try { const all: unknown = JSON.parse(localStorage.getItem(CELL_GEN_KEY) || '{}'); return object(all) && typeof all[itemId] === 'string' ? all[itemId] as string : '' } catch { return '?' }
}
function bumpCellGen(itemId: string): void {
  try {
    let all: Record<string, unknown> = {}
    try { const x: unknown = JSON.parse(localStorage.getItem(CELL_GEN_KEY) || '{}'); if (object(x)) all = x } catch { /* starts again */ }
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

// The only v1 reader. A failed import leaves the source intact. After the marker even
// an interrupted backup/removal must not re-import a decision already delivered.
const V1 = 'forsion.addonDataAccessPending.v1'
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// A damaged sibling must not discard a valid refusal. Keep the original
// bytes in quarantine. Never reconstruct a positive grant from partial data.
function recoverRefusals(note: unknown): LegacyGrantNote[] {
  if (!object(note) || !object(note.want)) return []
  const single = (v: unknown, id: string) => object(v) && Object.hasOwn(v, id) ? { [id]: v[id] } : {}
  const recovered: LegacyGrantNote[] = []
  for (const [id, want] of Object.entries(note.want)) {
    if (want !== false || !legacyGrantKey(id)) continue
    const part = { ...note, want: { [id]: false }, pkg: single(note.pkg, id),
      was: single(note.was, id), here: note.here === null ? null : single(note.here, id),
      parts: single(note.parts, id) }
    if (isLegacyGrantNote(part)) recovered.push(part)
  }
  return recovered
}

export async function migrateGrantNotes(): Promise<void> {
  if (!globalThis.localStorage || localStorage.getItem(V1) === null) return
  const migrate = async () => {
    const raw = localStorage.getItem(V1)
    if (raw === null) return
    if (!localStorage.getItem(V1 + '.imported')) {
      // A read error must never be mistaken for malformed text. Only remove
      // a known bad value after saving its exact bytes under a fresh key.
      let all: unknown
      try { all = JSON.parse(raw) } catch { all = null }
      if (!object(all)) {
        localStorage.setItem(V1 + '.unreadable.' + crypto.randomUUID(), raw)
        localStorage.removeItem(V1)
        throw new Error('Invalid saved choices')
      }
      const imports = new Map<string, LegacyGrantNote[]>()
      const isolated: Array<[string, unknown]> = []
      for (const [account, notes] of Object.entries(all)) {
        if (!legacyGrantKey(account) || !object(notes)) {
          isolated.push([account, notes])
          continue
        }
        const valid: LegacyGrantNote[] = []
        const bad: Array<[string, unknown]> = []
        for (const [id, note] of Object.entries(notes)) {
          if (isLegacyGrantNote(note)) valid.push(note)
          else {
            bad.push([id, note])
            valid.push(...recoverRefusals(note))
          }
        }
        if (valid.length) imports.set(account, valid)
        if (bad.length) isolated.push([account, Object.fromEntries(bad)])
      }
      if (isolated.length) localStorage.setItem(V1 + '.unreadable.' + crypto.randomUUID(), JSON.stringify(Object.fromEntries(isolated)))
      for (const [account, notes] of imports) await writeGrants(grantBridge().importLegacy(account, notes))
      localStorage.setItem(V1 + '.imported', '1')
    }
    localStorage.setItem(V1 + '.backup', raw)
    localStorage.removeItem(V1)
  }
  if (navigator.locks) await navigator.locks.request(V1, migrate)
  else await migrate()
}

// During the first lookup a setting still has no instance. A collection also has
// one opportunity to send before replay must ask again. Shared Web Locks cover
// other windows and disappear on process exit. They never delay another decision.
const bindingKey = (itemId: string) => 'addon-grant-binding:' + itemId
const localBindings = new Map<string, number>()
export async function whileBindingGrant<T>(itemId: string, work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(bindingKey(itemId), { mode: 'shared' }, work)
  // Single-window hosts without Web Locks.
  localBindings.set(itemId, (localBindings.get(itemId) ?? 0) + 1)
  try { return await work() } finally {
    const n = localBindings.get(itemId)! - 1
    if (n) localBindings.set(itemId, n)
    else localBindings.delete(itemId)
  }
}
const bindingInProgress = (itemId: string) => navigator.locks
  ? navigator.locks.request(bindingKey(itemId), { ifAvailable: true }, (lock) => !lock)
  : localBindings.has(itemId)

// Serialize the full read/compare/send transaction across windows. In
// particular a refusal that already matches the server cannot be overtaken
// by an earlier allow. Never wait for network I/O to revoke local access.
async function withDelivery<T>(itemId: string, work: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('addon-grant-delivery:' + itemId, work) : work()
}

const pushQueue = new Map<string, Promise<void>>()
function queue<T>(itemId: string, work: () => Promise<T>): Promise<T> {
  const run = (pushQueue.get(itemId) ?? Promise.resolve()).then(() => withDelivery(itemId, work))
  const tail = run.then(() => {}, () => {})
  pushQueue.set(itemId, tail)
  void tail.then(() => { if (pushQueue.get(itemId) === tail) pushQueue.delete(itemId) })
  return run
}

type Parent = Pick<AddonParentRef, 'id' | 'packageId'>
type Cell = Record<string, boolean>
type Entry = { account: string; slug: string; base: string; record: GrantRecord; currentSetting?: true }
function entries(s: GrantState, account: string, slug: string): Entry[] {
  return Object.entries(s.records[account]?.[slug] ?? {}).map(([base, record]) => ({ account, slug, base, record }))
}
const ref = (e: Entry) => [e.account, e.slug, e.base, e.record.gen] as const
const settle = (e: Entry, reason?: GrantReason) => writeGrants(grantBridge().settle(...ref(e), reason ? { review: reason } : 'done'))
const retire = (e: Entry) => writeGrants(grantBridge().retire(...ref(e)))
const hasPatch = (caps?: string[]) => Array.isArray(caps) && caps.includes('grant-patch')
const patchOnly = (r: GrantRecord) => r.proto === 'patch' || !!r.snap?.subscriptionId || r.verifyDigest === true
const snap = (s: Subscription, id: string) => ({
  subscriptionId: s.subscriptionId ?? null, digest: s.digest ?? null, expect: s.dataAccess?.[id] ?? null,
})

interface Confirmation {
  seen?: Record<string, number>
  epoch?: number
  account: string | null
  itemId: string
  slug: string
  parents: readonly Parent[]
  data: Cell
  mode: 'settings' | 'install' | 'subscribe' | 'collection' | 'removedParent'
  subscription?: Subscription
  initialData?: Cell | null
  caps?: string[]
  digest?: string | null
}
export async function confirmGrant(c: Confirmation): Promise<GrantState> {
  if (c.mode !== 'settings') {
    try { await migrateGrantNotes() } catch (e) {
      // Never strand an existing local grant behind damaged v1 storage. Leave
      // refusals in the file so import cannot resurrect the superseded notes.
      if (Object.values(c.data).some(Boolean)) throw e
    }
  }
  const patch: Record<string, GrantDecision> = {}
  // A settings refusal is durable before looking up the parent. It cannot
  // be sent until the lookup and account checks succeed.
  const record = c.mode === 'install' || c.mode === 'collection'
  const modern = record && hasPatch(c.caps)
  for (const { id, packageId: base } of c.parents) {
    if (!Object.hasOwn(c.data, base)) continue
    patch[base] = {
      ...(c.seen ? { expectedGen: Object.hasOwn(c.seen, base) ? c.seen[base] : 0 } : {}),
      want: c.data[base], itemId: c.itemId, parentId: id,
      ...(modern ? { proto: 'patch' as const } : {}),
      snap: !modern ? null : c.subscription ? snap(c.subscription, id)
        : { subscriptionId: null, digest: c.digest ?? null, expect: null },
      legacy: { was: c.initialData?.[id] ?? null, wasUnknown: c.mode === 'settings' },
    }
  }
  // A removed original has no subscription key that can receive a choice.
  // Only an explicit device revocation may replace its review without a PUT.
  if (c.mode === 'removedParent') {
    const current = c.subscription?.item?.addon?.parents
    if (!c.subscription?.available || !current?.length ||
      Object.entries(patch).some(([base, d]) => d.want || current.some((p) => p.packageId === base))) {
      throw new Error(translate('market.subs.decisionChanged'))
    }
  }
  return writeGrants(grantBridge().confirm(c.account, c.slug, patch, c.mode === 'settings' ? 'setting' : record, c.epoch))
}

function staleAllow(state: GrantState, { slug, base, record }: Entry) {
  return record.want && (state.choices[slug]?.[base] !== true ||
    grantGeneration(state.gens, slug, base) !== record.gen)
}

async function stillSending(batch: Entry[]): Promise<GrantState | null> {
  const account = batch[0].account
  const status = await window.tangu?.authStatus?.().catch(() => null)
  if (!status) throw accountUnverified()
  if (accountKeyOf(status) !== account) {
    accountChanged(account)
  }
  const state = await readGrants()
  for (const e of batch) {
    if (staleAllow(state, e)) { await retire(e); return null }
  }
  return batch.every(({ slug, base, record, currentSetting }) => {
    const now = state.records[account]?.[slug]?.[base]
    return now?.gen === record.gen && now.state === 'send' &&
      (!currentSetting || state.gens[slug]?.[base] === record.gen)
  }) ? state : null
}

// Only the transition for this account and generation can commit. A late response
// never rewrites the local choice, including when the account has since changed.
async function sendPatch(e: Entry, afterPost = false): Promise<void> {
  const { record: r } = e
  const id = r.parentId
  const instance = r.snap?.subscriptionId
  const digest = r.snap?.digest
  if (!instance && !afterPost) { await settle(e, 'no-instance'); return }
  // The immediate collection write is part of the explicit subscription.
  // The collection detail and receipt can both lack a digest and instance.
  if (!afterPost && !digest && r.want) { await settle(e, 'no-digest'); return }
  if (r.verifyDigest) {
    if (!digest || digest !== await grantBridge().digest(e.slug).catch(() => null)) {
      await settle(e, 'no-digest')
      return
    }
    const checked = await writeGrants(grantBridge().annotate(...ref(e), {
      proto: 'patch', parentId: id, was: r.legacy.was, snap: r.snap,
      ...(e.currentSetting ? { requireCurrentGen: true as const } : {}),
    }))
    const current = checked.records[e.account]?.[e.slug]?.[e.base]
    if (current?.gen !== r.gen || current.state !== 'send' || current.verifyDigest) return
  }
  const body = {
    ifSubscribed: true, dataAccessPatch: { [id]: r.want },
    expect: { ...(instance ? { subscriptionId: instance } : {}), dataAccess: { [id]: r.snap?.expect ?? null }, ...(digest ? { digest } : {}) },
  }
  if (!(await stillSending([e]))) return
  try {
    await dispatch(subscriptionPath(r.itemId), 'PUT', body, e.account, r.fromSettings)
  } catch (error) {
    if (!(error instanceof SubscriptionError) || notThisItem(error)) throw error
    if (!definitive(error)) return
    const { reason, values } = error
    if (error.status === 409 && reason === 'not_subscribed') {
      if (r.want) await settle(e, 'no-instance')
      else await retire(e)
      return
    }
    if (error.status === 409 && (reason === 'changed' || reason === 'replaced')) {
      const done = values?.dataAccess?.[id] === r.want && values?.digest === digest
      await settle(e, done ? undefined : reason)
    } else await settle(e, 'invalid')
    return
  }
  await settle(e)
}

async function sendWhole(batch: Entry[], cell: Cell | ((now: GrantState) => Cell), mark?: string): Promise<void> {
  if (!batch.length) return
  const now = await stillSending(batch)
  if (!now) return
  const body = typeof cell === 'function' ? cell(now) : cell
  const { record: { itemId }, account } = batch[0]
  if (mark !== undefined && cellGen(itemId) !== mark) return
  bumpCellGen(itemId)
  try { await dispatch(subscriptionPath(itemId), 'PUT', { dataAccess: body }, account, batch.some((e) => e.record.fromSettings)) }
  catch (error) {
    if (notThisItem(error)) throw error
    if (definitive(error)) for (const e of batch) await settle(e, 'legacy')
    return
  }
  for (const e of batch) await settle(e)
}

// The detail lookup has established that this setting has a Store parent.
// An older lookup may not enqueue work for a subsequent local decision.
export async function queueSetting(account: string, slug: string, base: string, saved: GrantState, parentId: string, want: boolean) {
  const gen = saved.gens[slug][base]
  const epoch = saved.epochs?.[slug] ?? 0
  const queued = await writeGrants(grantBridge().queueSetting(account, slug, base, gen, parentId, want, epoch))
  return (queued.epochs?.[slug] ?? 0) === epoch && queued.records[account]?.[slug]?.[base]?.gen === gen ? queued : null
}

// Persist the GET before computing ft1. After an exit, replay must finish
// verification against that same snapshot and may never use the old protocol.
export function pushDataAccess(account: string, slug: string, base: string, saved: GrantState, parents: readonly Parent[]) {
  const r = saved.records[account]?.[slug]?.[base]
  if (!r) return Promise.resolve()
  return queue(r.itemId, async () => {
    const entry: Entry = { account, slug, base, record: r, currentSetting: true }
    await migrateGrantNotes()
    if (!(await stillSending([entry]))) return
    const list = await listForGrants(account).catch(async (error) => {
      if (error instanceof SubscriptionError) {
        if (error.status === 404 && error.code === 'market_addon_disabled') {
          await retire(entry)
          throw error
        }
        if (error.code === 'account_unverified' || error.code === 'account_changed' || error.code === 'bad_answer') throw error
      }
      // A failed lookup has no protocol to bind. Persist that distinct outcome
      // so an old server can still replay against an unanswered cell.
      if (r.verifyDigest && !r.snap) await writeGrants(grantBridge().annotate(...ref(entry), {
        parentId: r.parentId, was: null, wasUnknown: true, snap: null, requireCurrentGen: true,
      }))
      throw error
    })
    const sub = list.items.find((s) => s.itemId === r.itemId)
    if (!sub) { await retire(entry); return }
    const patch = hasPatch(list.caps)
    const parent = (patch ? sub.item?.addon?.parents : parents)?.find((p) => p.packageId === base)
    if (!parent) { await settle(entry, patch ? 'invalid' : 'legacy'); return }
    const id = parent.id
    const theirs = sub.dataAccess ?? {}
    const info = {
      parentId: id, was: theirs[id] ?? null, snap: patch ? snap(sub, id) : null,
      requireCurrentGen: true as const,
      ...(patch ? { proto: 'patch' as const } : {}),
      ...(patch && r.want ? { verifyDigest: true as const } : {}),
    }
    const bound = await writeGrants(grantBridge().annotate(...ref(entry), info))
    const updated = bound.records[account]?.[slug]?.[base]
    if (bound.gens[slug]?.[base] !== r.gen || updated?.gen !== r.gen || updated.state !== 'send') return
    entry.record = updated
    if (patch) return sendPatch(entry)
    await sendWhole([entry], (now) => {
      const body: Cell = {}
      for (const p of parents) {
        const pkg = p.packageId
        const other = now.records[account]?.[slug]?.[pkg]
        // Never use the click-time copy of a sibling: it may since have been
        // revoked, masked by another account, or bound to a newer service.
        const hidden = (other && patchOnly(other)) || other?.state === 'review' ||
          (now.choices[slug]?.[pkg] === true && now.masked[slug]?.[pkg] !== true)
        const v = pkg === base ? r.want : theirs[p.id] ?? (hidden ? undefined : now.choices[slug]?.[pkg])
        if (typeof v === 'boolean') body[p.id] = v
      }
      return body
    })
  })
}

/** Fresh subscription uses the original full cell and has no send record. */
export async function subscribeConfirmed(account: string, itemId: string, cell?: Cell, local?: { slug: string; saved: GrantState }) {
  const send = async (choice?: Cell) => {
    if (local) {
      const { slug, saved } = local
      if (await currentAccount() !== account) accountChanged(account)
      const now = await readGrants()
      for (const [base, gen] of Object.entries(saved.gens[slug] ?? {})) {
        if (now.gens[slug]?.[base] !== gen || now.choices[slug]?.[base] !== saved.choices[slug]?.[base]) throw new Error(translate('market.subs.decisionChanged'))
      }
      return dispatch(subscriptionPath(itemId), 'PUT', choice ? { dataAccess: choice } : undefined, account)
    }
    return subscribeAddon(itemId, choice, account)
  }
  const attempt = async () => {
    try { await send(cell) } catch (e) {
      if (cell && e instanceof SubscriptionError && e.code === 'market_subscription_choice_invalid') await send()
      else throw e
    }
  }
  return local ? withDelivery(itemId, attempt) : attempt()
}

export async function sendConfirmed(c: Confirmation & { account: string }, saved: GrantState): Promise<void> {
  await migrateGrantNotes()
  const batch = entries(saved, c.account, c.slug).filter((e) => Object.hasOwn(c.data, e.base) && e.record.state === 'send')
  if (!batch.length) return Promise.resolve()
  if (c.mode === 'install' && !hasPatch(c.caps)) return replayDataChoices(c.account, [c.itemId])
  return queue(c.itemId, async () => {
    if (hasPatch(c.caps)) {
      for (const e of batch) await sendPatch(e, c.mode === 'collection')
    } else {
      const body = Object.fromEntries(c.parents.filter((p) => Object.hasOwn(c.data, p.packageId)).map((p) => [p.id, c.data[p.packageId]]))
      await sendWhole(batch, body)
    }
  })
}

async function legacyReplay(batch: Entry[], s: Subscription, mark: string) {
  // Even without an instance, a patch must never be downgraded on rollback.
  const eligible = batch.filter((e) => !patchOnly(e.record))
  if (!eligible.length) return
  const state = await readGrants()
  const parents = s.item?.addon?.parents
  if (!parents?.length) return // No mapping is not proof that a parent moved.
  const theirs = s.dataAccess ?? {}
  const body = { ...theirs }
  const sending: Entry[] = []
  for (const e of eligible) {
    const { base, record: r } = e
    const { legacy, parentId: k, want } = r
    if (r.fromSettings && k === '@' + base) { await settle(e, 'no-instance'); continue }
    const id = k === '@' + base ? parents.find((x) => x.packageId === base)?.id : k
    const current = state.choices[e.slug]?.[base]
    const then = legacy.parts ? legacy.here ?? undefined : want
    const unreadable = legacy.parts?.unreadable
    const moved = !parents.some((x) => x.id === id && x.packageId === base)
    const changed = want === false ? !legacy.unresolvedRefusal && !unreadable && current === true && then !== true
      : !unreadable ? current !== then : current === false
    if (!id || moved || (legacy.parts && changed) || theirs[id] !== (legacy.wasUnknown ? undefined : legacy.was ?? undefined)) {
      if (legacy.parts || (id && theirs[id] === want && !moved)) await retire(e)
      else await settle(e, 'legacy')
      continue
    }
    body[id] = want
    sending.push(e)
  }
  if (sameCell(body, theirs)) { for (const e of sending) await settle(e); return }
  await sendWhole(sending, body, mark)
}

export async function replayDataChoices(account: string, only?: readonly string[]): Promise<void> {
  if (!addonsEnabled() || !window.tangu?.addonDataAccess) return
  await migrateGrantNotes()
  const state = await readGrants()
  for (const slug of Object.keys(state.records[account] ?? {})) {
    const batch: Entry[] = []
    for (const e of entries(state, account, slug)) {
      if (only && !only.includes(e.record.itemId)) continue
      if (staleAllow(state, e)) { await retire(e); continue }
      if (e.record.state === 'send') batch.push(e)
      else {
        // Another account may already have narrowed this imported refusal.
        // A missed CAS never masks a newer choice, but still needs a decision
        // on the original account when it could not be delivered.
        const unresolved = !e.record.want && ((e.record.gen === -1 && e.record.legacy.here === true) ||
          (e.record.fromSettings && e.record.reason === 'no-instance'))
        const gen = grantGeneration(state.gens, slug, e.base)
        if (!unresolved && e.record.gen !== gen) await retire(e)
      }
    }
    if (!batch.length) continue
    const itemId = batch[0].record.itemId
    if (batch.some((e) => !e.record.snap?.subscriptionId) && await bindingInProgress(itemId)) continue
    await queue(itemId, async () => {
      const mark = cellGen(itemId)
      if (await currentAccount() !== account) accountChanged(account)
      if (batch.some((e) => e.record.snap?.subscriptionId) && !(await stillSending(batch))) return
      const list = await listForGrants(account)
      // annotate can bind the same generation while this replay waits in the queue.
      const latest = await readGrants()
      const current = entries(latest, account, slug).filter((x) => x.record.state === 'send' &&
        batch.some((e) => e.base === x.base && e.record.gen === x.record.gen))
      const sub = list.items.find((x) => x.itemId === itemId)
      if (!sub) {
        for (const e of current) {
          if (hasPatch(list.caps) && e.record.want && patchOnly(e.record)) await settle(e, 'no-instance')
          else if (hasPatch(list.caps) || !patchOnly(e.record)) await retire(e)
        }
      } else if (hasPatch(list.caps)) {
        for (const e of current) {
          const instance = e.record.snap?.subscriptionId
          if (instance && instance !== sub.subscriptionId) {
            if (e.record.want) await settle(e, 'no-instance')
            else await retire(e)
          } else await sendPatch(e)
        }
      } else {
        for (const e of current) {
          if (patchOnly(e.record) && !e.record.snap?.subscriptionId) await settle(e, 'no-instance')
        }
        await legacyReplay(current, sub, mark)
      }
    })
  }
}

export const unsubscribeAddon = (itemId: string, account?: string): Promise<unknown> =>
  addonsEnabled() ? call(subscriptionPath(itemId), 'DELETE', undefined, account) : call(subscriptionPath(itemId), 'DELETE')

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
// Device choices are shared by all accounts. If cleanup fails, no account
// may automatically reinstall against the stale file until cleanup succeeds.
const unclearedKey = (itemId: string) => 'forsion.addon.uncleared.' + itemId
// A collection subscribes before it can persist its data choices. Reserve
// denied rows before the POST so a crash or a failed rename cannot let a
// later automatic restore use the old allow. This marker never grants access.
const manualKey = (account: string, itemId: string) =>
  'forsion.addon.manual-install.' + JSON.stringify([account, itemId])
export function requireManualInstall(account: string, itemId: string) {
  localStorage.setItem(manualKey(account, itemId), '1')
}
function needsManualInstall(account: string, itemId: string) {
  try { return localStorage.getItem(unclearedKey(itemId)) !== null || localStorage.getItem(manualKey(account, itemId)) !== null }
  catch { return true }
}
export function markInstalledHere(account: string, itemId: string): void {
  try { localStorage.removeItem(manualKey(account, itemId)) } catch { /* keep the conservative marker */ }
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
export async function unsubscribeAndRemove(account: string, itemId: string, slug: string, name: string): Promise<{ here: boolean; removed: boolean; cleared: boolean }> {
  const needsClear = MARKET_ITEM_ID.test(slug) && addonsEnabled()
  // A broken v1 source must survive for recovery, but cannot prevent revocation
  // in a readable device file.
  if (needsClear) await migrateGrantNotes().catch(() => {})
  // Retry a transient read before DELETE. With a baseline a confirmation made during the request survives;
  // without one every allow is revoked and only refusals stay.
  const before = needsClear ? await readGrants().catch(() => readGrants()).catch(() => null) : null
  if (addonsEnabled()) bumpCellGen(itemId)
  let cleared = !needsClear
  await withDelivery(itemId, async () => {
    await unsubscribeAddon(itemId, account)
    forgetHere(account, itemId)
    if (needsClear) {
      try {
        await writeGrants(grantBridge().unsubscribed(account, slug, before ? before.gens[slug] ?? {} : null))
        cleared = true
      } catch { /* Report cleanup separately and still try uninstall. */ }
    }
    if (needsClear) {
      try {
        if (cleared) localStorage.removeItem(unclearedKey(itemId))
        else localStorage.setItem(unclearedKey(itemId), '1')
      } catch { /* Cleanup failure still reaches the caller if storage is unavailable. */ }
    }
  })
  for (let i = 0; i < 25 && !externalPluginsLoaded(); i++) await new Promise((r) => setTimeout(r, 200))
  const p = pluginBySlug(slug)
  if (!p) {
    const record = installedBySlug(await listInstalled().catch(() => ({})), slug)
    if (!record) return { here: false, removed: false, cleared }
    panelToast(translate('market.subs.notRemoved', { name }), true)
    return { here: true, removed: false, cleared }
  }
  const removed = await uninstallForsionPlugin(p, name, { keepSettings: true, moveVault: false }, { engine: true, storeItemId: itemId })
  return { here: true, removed, cleared }
}

// ── Restore on this device ──
export interface RestoreEnv {
  /** The plugins have loaded here (before that every original plugin looks missing). */
  ready: () => boolean
  /** The server answers add-ons (its switch is on; signed in). */
  supported: () => Promise<boolean>
  account: () => Promise<string | null>
  list: (account: string) => Promise<SubscriptionList>
  installed: () => Promise<Record<string, InstalledItem[]>>
  plugins: () => readonly AmadeusPlugin[]
  /** The add-on fits this Forsion (app version / platform); an install that cannot fit is not tried (and not counted). */
  fits: (install: NonNullable<Subscription['install']>) => Promise<boolean>
  install: (itemId: string) => Promise<{ type: string; id?: string }>
  /** Write this device's data-access choices for an add-on before it is installed (C3; absent = not written). */
  readGrants?: () => Promise<GrantState>
  fill?: (slug: string, patch: Cell, seen: Record<string, number>, account: string, epoch: number) => Promise<GrantState>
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
  // Replay first. Snapshot before the list GET so a newer confirmation remains
  // protected even if it settles before the response.
  if (env.replayPending) {
    try { await env.replayPending(account) } catch (err) {
      if (!(err instanceof SubscriptionError) || err.code === 'account_changed') return null
    }
  }
  const before = await env.readGrants?.().catch(() => null)
  if (before === null) return null
  let list: SubscriptionList
  try { list = await env.list(account) } catch { return null } // signed out / switch off / offline: nothing to do this round
  // The list is whoever the token belonged to when it was asked: if the account moved meanwhile, it is not this account's.
  if (env.epoch() !== started || (await env.account()) !== account) return null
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
    const originals = item.addon.parents
    const epoch: number = before?.epochs?.[slug] ?? 0
    const pending = (state?: GrantState) => (state?.epochs?.[slug] ?? 0) !== epoch || Object.keys(state?.records[account]?.[slug] ?? {}).some((base) =>
      base !== UNBOUND_LEGACY_REFUSAL || originals.some((p) => grantGeneration(state?.gens, slug, p.packageId) === 0))
    if (needsManualInstall(account, s.itemId) || pending(before)) { skip('data-access'); continue }
    if (device.seen.includes(s.itemId)) { skip('removed-here'); continue }
    if ((device.failed[s.itemId]?.n ?? 0) >= MAX_FAILS) { skip('failed'); continue }
    if (item.addon.parents.some((p) => p.placeholder || baseState(p, env.plugins()) !== null)) { skip('base'); continue }
    if (!(await env.fits(s.install))) { skip('incompatible'); continue }
    // It brings tools or skills to Tangu: never installed in the background; "Install here" shows its card first (the line
    // that the data choices don't cover that code). Also not counted as a failure while this computer has it switched off.
    if (addonEngineOf(item)) { skip('engine'); continue }
    // read again right before installing: another round (or window) may have installed it meanwhile
    installed = await env.installed()
    if (installedBySlug(installed, s.install.installSlug)) { markInstalledHere(account, s.itemId); skip('here'); continue }
    if (env.epoch() !== started || (await env.account()) !== account) break // the account moved while this was checked
    // A revocation may arrive during compatibility checks, the local read, or the write itself.
    if (env.readGrants) {
      try {
        const latest = MARKET_ITEM_ID.test(slug) && env.fill
          ? await env.fill(slug, dataAccessFromServer(item.addon.parents, s.dataAccess ?? {}), before?.gens[slug] ?? {}, account, epoch)
          : await env.readGrants()
        if (pending(latest)) { skip('data-access'); continue }
      } catch { skip('data-access'); continue }
      if (env.epoch() !== started || (await env.account()) !== account) break
      const final = await env.readGrants().catch(() => null)
      if (!final || pending(final) || needsManualInstall(account, s.itemId)) { skip('data-access'); continue }
      if (env.epoch() !== started) break
    }
    try {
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
    list: listForGrants,
    installed: listInstalled,
    plugins: () => usePluginStore.getState().plugins,
    fits: async (install) => {
      const version = await window.tangu?.appVersion?.().catch(() => null)
      const state = marketplaceCompatibility(install, version || '', marketPlatform()) // the system is checked even without a version
      // a declared Forsion requirement that cannot be checked here: not a silent install (the Store page still offers it)
      return state !== 'version' && state !== 'platform' && !((install.minAppVersion || install.maxAppVersion) && !version)
    },
    install: (itemId) => installMarket(itemId),
    readGrants,
    fill: (slug, patch, seen, account, epoch) => writeGrants(grantBridge().fill(slug, patch, seen, account, epoch)),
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
  if (started || accountSyncDisabled() || windowKind() !== 'main' || !addonsEnabled() || window.tangu?.mobile || window.tangu?.sandbox || !window.tangu?.cloudFetch || !window.tangu?.marketInstall) return
  started = true
  window.tangu.onAuthChanged?.((info) => {
    authEpoch++
    forgetMyItemIds()
    if (info?.loggedIn) void runRestore()
  })
  void runRestore()
}

/** Tests only. */
export function resetSubscriptionsForTest(): void { pushQueue.clear(); running = null; again = false; authEpoch = 0; started = false; mine = null }
