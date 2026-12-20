import { nanoid } from 'nanoid'
import { publicLocation, publicPluginVersion, publicPointName, publicViewId, type AddonPointReport } from '../../../../../../tangu-agent/src/contracts/addonPointSuggestion'
import { MARKET_ITEM_ID } from '../../../../../shared/products'
import { currentAccount, pointReportSupport, sendPointReport } from '../../../services/addonProposals'
import { currentPlatform } from '../../../services/platform'
import { windowKind } from '../../../windowKind'
import type { AmadeusPlugin } from '../types'
import type { AddonStoreHost } from './control'
import { baseSealed } from './data'
import { addonPointSuggestionsEnabled } from './flag'
import { addonHooks } from './hookTable'
import { actualAddonHits, hasAuthorMount, viewActionsPoint, type AddonHit } from './points'
import { marketItemOfBase } from './preswap'
import { pointViewOf, setAddonPassListener } from './view'
import { ANCHOR_ATTR } from './viewAnchors'

export interface PointOffer extends AddonPointReport { viewId: string }
type Spot = Pick<PointOffer, 'point' | 'viewId'>
interface Tally {
  offer: PointOffer
  addons: Set<string>
}

const prefix = 'forsion.addonPointSuggestion.v1:'
const keyOf = (o: PointOffer) => prefix + JSON.stringify([o.parentId, o.parentVersion, o.viewId, o.point.name])
const tallies = new Map<string, Tally>()
const answered = new Set<string>()
const checking = new Set<PointOffer>()
const listeners = new Set<() => void>()
let host: AddonStoreHost | undefined
let revision = 0
function changed(): void { revision++; for (const listener of listeners) listener() }
export const pointSuggestionRevision = () => revision
export function subscribePointSuggestions(listener: () => void) {
  if (!enabled()) return () => {}
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function enabled(): boolean {
  return addonPointSuggestionsEnabled() && currentPlatform() === 'desktop' && windowKind() === 'main' &&
    !window.tangu?.sandbox && !window.tangu?.unitPage
}

function listing(base: AmadeusPlugin) {
  if (base.dev || base.builtin || base.preinstalled || base.extends?.length || base.extensible === false ||
      base.blocked || base.extensionPointProblems?.length || !base.packageId || baseSealed(base) ||
      !MARKET_ITEM_ID.test(base.id) || !publicPluginVersion(base.version)) return
  const item = marketItemOfBase(base)
  if (!item || item.slug !== base.id || base.id !== 'market-' + item.id || !item.name?.trim() ||
      (item.installedVersion && item.installedVersion.replace(/^v/, '') !== base.version.replace(/^v/, ''))) return
  return item
}

function unique(root: HTMLElement, selector: string, target: Element): boolean {
  const nodes = Array.from(root.querySelectorAll(selector)).filter(el => !el.closest(`[${ANCHOR_ATTR}]`))
  return nodes.length === 1 && nodes[0] === target
}

/** Selectors are evidence, never labels. Only the host header, a fixed marker or a unique UI class can name a spot. */
function identify(hit: AddonHit): Spot | undefined {
  const { baseId, viewId, target } = hit
  if (!target || !publicViewId(viewId) || /^\d+$/.test(viewId)) return
  if (hit.source === 'point') {
    if (hit.name === viewActionsPoint(viewId) && publicPointName(hit.name)) return { viewId, point: { kind: 'mount', name: hit.name } }
    return
  }
  const view = pointViewOf(baseId, target)
  if (!view || view.viewId !== viewId || target.closest('input, textarea, [contenteditable], [role="textbox"]') ||
      !unique(view.root, hit.name, target)) return
  const marker = target.getAttribute('data-ext')
  const names = marker === null ? Array.from(target.classList).filter(publicLocation) : [marker]
  const [name] = names
  // A marker and a class on different nodes must not collapse into the same public name.
  // The server also reads old numbered hints. Never derive one from a device's DOM.
  if (names.length !== 1 || !publicLocation(name) || /\d/.test(name) ||
      !unique(view.root, `[data-ext="${name}"], .${name}`, target)) return
  return { viewId, point: { kind: marker === null ? 'selector' : 'mount', name } }
}

function scan(baseId: string): void {
  if (!host || !enabled()) return
  const { plugins, activeIds } = host.snapshot()
  const base = plugins.find(p => p.id === baseId)
  if (!base || !activeIds.includes(baseId)) return
  const item = listing(base)
  if (!item) return
  const ids = new Set(addonHooks.byBase(baseId).map(h => h.addonId))
  const live = new Map<string, Tally>()
  const declared = new Set<string>()
  for (const id of ids) {
    if (!activeIds.includes(id)) continue
    for (const hit of actualAddonHits(id)) {
      if (hit.baseId !== baseId || !hit.target || addonHooks.get(hit.hookId)?.kind === 'view-text') continue
      const spot = identify(hit)
      if (!spot || !base.declaredViewIds?.includes(spot.viewId)) continue
      const offer = { parentId: item.id, parentVersion: base.version, ...spot, count: 0 }
      const key = keyOf(offer)
      if (base.extensionPoints?.some(p => p.name === spot.point.name) || hasAuthorMount(baseId, spot.point.name, hit.target)) {
        declared.add(key)
        continue
      }
      const tally = live.get(key) ?? { offer, addons: new Set<string>() }
      if (answered.has(key) || tally.addons.has(id)) continue
      tally.addons.add(id)
      tally.offer.count = tally.addons.size
      live.set(key, tally)
    }
  }
  // Reuse the preview only while the same distinct add-ons still identify this exact spot.
  for (const key of declared) live.delete(key)
  let dirty = false
  for (const [key, previous] of tallies) {
    if (previous.offer.parentId !== item.id) continue
    const next = live.get(key)
    if (next && next.offer.point.kind === previous.offer.point.kind && next.addons.size === previous.addons.size &&
        [...next.addons].every(id => previous.addons.has(id))) {
      live.delete(key)
      continue
    }
    tallies.delete(key)
    dirty = true
  }
  for (const [key, tally] of live) { tallies.set(key, tally); dirty = true }
  if (dirty) changed()
}

// Anchor passes can run synchronously before registration finishes. Read once after the whole batch.
const pending = new Set<string>()
function schedule(baseId: string): void {
  if (pending.has(baseId) || !MARKET_ITEM_ID.test(baseId)) return
  pending.add(baseId)
  queueMicrotask(() => { if (pending.delete(baseId)) scan(baseId) })
}
export function refreshPointSuggestions(): void {
  if (!host) return
  for (const p of host.snapshot().plugins) if (MARKET_ITEM_ID.test(p.id)) schedule(p.id)
  changed()
}

export function startPointSuggestions(store: AddonStoreHost): () => void {
  if (!enabled()) return () => {}
  host = store
  setAddonPassListener(schedule)
  const clear = () => { pending.clear(); tallies.clear(); changed() }
  const stop = serveSettings(store)
  const off = window.tangu?.onAuthChanged?.(clear)
  return () => { stop(); off?.(); setAddonPassListener(); host = undefined; clear(); answered.clear() }
}

function decision(key: string) {
  try {
    const value = localStorage.getItem(key)
    if (value === null || value === 'asked' || value === 'declined' || value === 'sent') return value
  } catch { /* An unreadable key never grants consent or permits an overwrite. */ }
  return 'unknown'
}

export function nextPointOffer(base: AmadeusPlugin): PointOffer | undefined {
  if (!host || !enabled()) return
  const item = listing(base)
  if (!item) return
  for (const [key, { offer }] of tallies) {
    if (offer.parentId !== item.id || offer.parentVersion !== base.version || offer.count < 3 || offer.count > 99 ||
        !base.declaredViewIds?.includes(offer.viewId) ||
        base.extensionPoints?.some(p => p.name === offer.point.name) || hasAuthorMount(base.id, offer.point.name) || answered.has(key)) continue
    const prior = decision(key)
    if (prior === null || prior === 'unknown') return offer
  }
}

function stillMatches(baseId: string, offer: PointOffer): boolean {
  scan(baseId)
  const snapshot = host?.snapshot()
  const base = snapshot?.plugins.find(p => p.id === baseId)
  return !!base && !!snapshot?.activeIds.includes(baseId) && nextPointOffer(base) === offer
}

/** An answer consumes this exact preview once. Closing settings without answering consumes nothing. */
export async function answerPointOffer(baseId: string, offer: PointOffer, choice: 'send' | 'decline', account: string) {
  if (!host || !enabled() || !account) return
  let support: 'on' | 'off' | 'failed' = 'on'
  if (choice === 'send') {
    if (checking.has(offer)) return
    checking.add(offer)
    try {
      if ((await currentAccount())?.accountId !== account || !stillMatches(baseId, offer)) return
      support = await pointReportSupport(account)
    } finally { checking.delete(offer) }
  }
  // The view can close or become ambiguous while the capabilities request is pending.
  if (!stillMatches(baseId, offer)) return
  const key = keyOf(offer)
  answered.add(key)
  let saved = false
  try {
    if (decision(key) === null) {
      localStorage.setItem(key, choice === 'send' ? 'asked' : 'declined')
      saved = true
    }
  } catch { /* The in-memory answer still suppresses repeats. */ }
  changed()
  if (choice !== 'send') return
  if (support !== 'on') return support
  const result = await sendPointReport(offer, account)
  if (saved && result === 'sent') {
    try { if (decision(key) === 'asked') localStorage.setItem(key, 'sent') } catch { /* Already answered. */ }
  }
  return result
}

// Settings is normally a separate renderer. Only the main window holds evidence or submits a report.
const action = 'addon-point-suggestion'
function post(message: object) { window.tangu?.requestMainAction?.(action, JSON.stringify(message)) }
function receive(handler: (message: Record<string, unknown>) => void) {
  return window.tangu?.onMainAction?.((kind, payload) => {
    if (kind !== action || !payload) return
    let data
    try { data = JSON.parse(payload) } catch { return }
    if (data && typeof data === 'object') handler(data)
  })
}

function serveSettings(store: AddonStoreHost) {
  let panel: { request: string; baseId: string; nonce?: string; offer?: PointOffer } | undefined
  const publish = () => {
    if (!panel) return
    const { baseId } = panel
    const base = store.snapshot().plugins.find(p => p.id === baseId)
    const offer = base && nextPointOffer(base)
    if (panel.nonce && panel.offer === offer) return
    panel.offer = offer
    panel.nonce = nanoid()
    post({ op: 'preview', ...panel })
  }
  const unsubscribe = subscribePointSuggestions(publish)
  const off = receive(({ op, request, baseId, nonce, account }) => {
    if (typeof request !== 'string' || !request || request.length > 64) return
    if (op === 'watch' && typeof baseId === 'string' && MARKET_ITEM_ID.test(baseId)) {
      panel = { request, baseId }
      publish()
      return
    }
    if (panel?.request !== request) return
    if (op === 'close') { panel = undefined; return }
    if ((op !== 'send' && op !== 'decline') || !panel.offer || panel.nonce !== nonce || typeof account !== 'string') return
    // An answer cannot supply a count, selector or identifier for the outgoing report.
    void answerPointOffer(panel.baseId, panel.offer, op, account).then(result => {
      if (result === 'failed' && panel?.request === request) post({ op: 'failed', request })
    })
  })
  return () => { unsubscribe(); off?.() }
}

export interface SettingsPreview {
  offer: PointOffer
  answer(choice: 'send' | 'decline'): void
}
export function watchPointPreview(base: AmadeusPlugin, account: string, show: (value?: SettingsPreview) => void, failed: () => void) {
  const request = nanoid()
  const off = receive(message => {
    if (message.request !== request) return
    if (message.op === 'failed') { failed(); return }
    if (message.op !== 'preview' || message.baseId !== base.id) return
    const { nonce } = message
    const offer = message.offer as PointOffer | undefined
    if (!offer || typeof nonce !== 'string' || base.id !== 'market-' + offer.parentId || base.version !== offer.parentVersion ||
        !publicViewId(offer.viewId) || !publicPointName(offer.point?.name) || !Number.isInteger(offer.count) ||
        offer.count < 3 || offer.count > 99) return show()
    show({ offer, answer: op => post({ op, request, nonce, account }) })
  })
  post({ op: 'watch', request, baseId: base.id })
  return () => { off?.(); post({ op: 'close', request }) }
}
