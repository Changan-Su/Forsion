export type MarketPluginType = 'plugin' | 'amadeus-plugin'
/** A package copy kept under ~/.forsion/.plugin-versions/<type>/<slug>/<version>/, most recently kept first. */
export interface KeptPluginVersion { version: string; compatible: boolean; keptAt?: number }
export interface MarketPluginUpdate {
  id: string
  name: string
  type: MarketPluginType
  slug: string
  /** Effective: not pinned and (the plugin's own choice, else the global switch). */
  autoUpdate: boolean
  /** The user's explicit per-plugin choice; undefined follows the global switch. */
  autoUpdateChoice?: boolean
  /** Set by a rollback or by installing an older store version; auto-update stays off until cleared. */
  pinnedVersion?: string
  phase: 'idle' | 'checking' | 'downloading' | 'staged' | 'current' | 'error'
  installedVersion?: string
  pendingVersion?: string
  /** The staged package is an older version (a rollback that could not swap while files were in use). */
  pendingRollback?: boolean
  keptVersions?: KeptPluginVersion[]
  error?: string
  /** The user's per-plugin choice "Hold updates when an add-on won't match" (plugin add-ons phase 2 step 3, 2026-12-09).
   *  Absent = off (the default: updates go ahead, add-ons that no longer match pause). Only `true` turns it on. */
  holdOnAddonMismatch?: boolean
  /** The renderer's pre-swap check found add-ons that will stop on the staged version, and the switch above is on:
   *  don't swap that version in at the next launch. Written by the main window, honoured by `init()` only while
   *  `version` is still the staged `pendingVersion` (a newer staged version voids it). Never set for a rollback. */
  addonHold?: MarketAddonHold
  /** The user clicked "Update anyway" for this staged version: no hold for it any more; it swaps in at the next launch. */
  addonHoldWaived?: string
}

/** Is this item's staged version held by "Hold updates when an add-on won't match"? (`init()` and the store's restart buttons agree.)
 *  `addonsOn` = the "Plugin add-ons" switch of this launch: with add-ons off nothing is held (no add-on runs, the user can't see why). */
export function marketItemAddonHeld(x: Pick<MarketPluginUpdate, 'holdOnAddonMismatch' | 'pendingVersion' | 'pendingRollback' | 'addonHold' | 'addonHoldWaived'>, addonsOn: boolean): boolean {
  return addonsOn && x.holdOnAddonMismatch === true && !!x.pendingVersion && !x.pendingRollback && x.addonHold?.version === x.pendingVersion && x.addonHoldWaived !== x.pendingVersion
}

/** Why an add-on will stop once the staged version swaps in (the only conclusions a manifest can support before the swap). */
export type MarketAddonHoldReason = 'event-gone' | 'point-gone' | 'point-kind' | 'point-version' | 'base-gate' | 'too-old'
export interface MarketAddonHoldEntry { id: string; name: string; reason: MarketAddonHoldReason; detail?: string }
export interface MarketAddonHold { version: string; at: number; addons: MarketAddonHoldEntry[] }
export const MARKET_ADDON_HOLD_MAX = 20
const HOLD_REASONS: readonly MarketAddonHoldReason[] = ['event-gone', 'point-gone', 'point-kind', 'point-version', 'base-gate', 'too-old']
const holdText = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v && v.length <= max ? v : undefined)
/** A hold as stored / sent over IPC; anything malformed is "no hold" (old builds ignore the field entirely). */
export function parseMarketAddonHold(raw: unknown): MarketAddonHold | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const version = holdText(r.version, 64)
  if (!version || compareMarketVersions(version, version) !== 0 || typeof r.at !== 'number' || !Number.isFinite(r.at) || !Array.isArray(r.addons)) return undefined
  const addons: MarketAddonHoldEntry[] = []
  for (const a of r.addons.slice(0, MARKET_ADDON_HOLD_MAX)) {
    const o = a && typeof a === 'object' ? a as Record<string, unknown> : {}
    const id = holdText(o.id, 128), name = holdText(o.name, 120)
    if (!id || !name || !HOLD_REASONS.includes(o.reason as MarketAddonHoldReason)) return undefined
    const detail = holdText(o.detail, 120)
    addons.push({ id, name, reason: o.reason as MarketAddonHoldReason, ...(detail ? { detail } : {}) })
  }
  return addons.length ? { version, at: r.at, addons } : undefined
}

/** What `market:stagedPlugin` hands the renderer about a staged Forsion plugin: its manifest through the same sanitizer as
 *  installed plugins (only the fields that can be judged before the swap), the app gate on this machine, and the head of
 *  the package's CHANGELOG.md. Read-only; only the one package staged for this store item. */
export interface StagedPluginInfo {
  id: string
  slug: string
  version: string
  rollback: boolean
  /** The manifest's own id (may differ from the install folder, e.g. `market-<uuid>`). */
  manifestId?: string
  /** Would this machine refuse to load it (`gatePluginManifest` / marketplace requirements)? null = loads. */
  gate: 'api' | 'minApp' | 'requirements' | null
  manifest: import('./amadeus/ipc').PluginExtensionFields & Pick<import('./amadeus/ipc').ExternalPluginSource, 'apiVersion' | 'minAppVersion' | 'requiresPlugins' | 'events' | 'fileExtensions' | 'capabilities'>
  changelog?: string
}
/** A plugin folder that is not a marketplace install (copied in by hand). Old versions are kept, never updated. */
export interface LocalPluginVersions { type: MarketPluginType; slug: string; id: string; version: string; keptVersions: KeptPluginVersion[]; pendingVersion?: string }
export interface MarketPluginUpdates { checking: boolean; autoUpdateAll: boolean; items: MarketPluginUpdate[]; local: LocalPluginVersions[] }
export interface PluginRollbackResult { ok: true; type: MarketPluginType; slug: string; version: string; deferred?: boolean }

/** Unknown/malformed versions never authorize an unattended replacement. */
export function compareMarketVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const parse = (v: string | null | undefined) => /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v?.trim() || '')
  const x = parse(a), y = parse(b)
  if (!x || !y) return null
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i] || 0) - Number(y[i] || 0)
    if (d) return Math.sign(d)
  }
  if (!x[4] || !y[4]) return x[4] === y[4] ? 0 : x[4] ? -1 : 1
  const px = x[4].split('.'), py = y[4].split('.')
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    if (px[i] === undefined || py[i] === undefined) return px[i] === py[i] ? 0 : px[i] === undefined ? -1 : 1
    if (px[i] === py[i]) continue
    const nx = /^\d+$/.test(px[i]), ny = /^\d+$/.test(py[i])
    if (nx && ny) return Math.sign(Number(px[i]) - Number(py[i]))
    if (nx !== ny) return nx ? -1 : 1
    return px[i] < py[i] ? -1 : 1
  }
  return 0
}
