import { cmpVersion } from '../../tangu-agent/src/contracts/lenientVersion'
import { compareAppVersions } from './marketplace'

export const FORSION_BASE_ID = 'forsion'
export const FORSION_ADDON_MIN_APP_VERSION = '2.15.19'

export const FORSION_ADDON_PROBLEMS = {
  reserved: 'The plugin ID "forsion" is reserved for the app.',
  local: 'Forsion UI add-ons can only be loaded from a local plugin folder or a development project.',
  shape: 'A Forsion UI add-on must extend only "forsion" without "market" or "uses".',
  scope: 'Forsion UI add-ons cannot declare deep changes, command overlays, samples, or bundled tools, skills or agents.',
  minApp: `Forsion UI add-ons must declare "minAppVersion" of at least ${FORSION_ADDON_MIN_APP_VERSION}.`,
  minBase: 'Set "extends.minVersion" to a release version such as "2.15.19".',
  maxApp: 'Set "maxAppVersion" to a release version greater than "minAppVersion".',
  outdated: 'This version of Forsion is outside the range supported by the UI add-on.',
  unknown: 'Could not verify the version of Forsion.',
  rescue: 'Forsion UI add-ons are paused for this launch by FORSION_DISABLE_BUILTIN_ADDONS=1.',
} as const

export interface ForsionAddonManifest {
  id?: unknown
  packageId?: unknown
  apiVersion?: unknown
  minAppVersion?: unknown
  maxAppVersion?: unknown
  extends?: unknown
  deep?: unknown
  deepProblem?: unknown
  overlay?: unknown
  samples?: unknown
}

/** Check both the raw manifest and the normalized list, including a second base. */
export function isForsionAddon(p: { extends?: unknown } | null | undefined): boolean {
  const entries = Array.isArray(p?.extends) ? p.extends : [p?.extends]
  return entries.some(base => typeof base?.id === 'string' && base.id.trim() === FORSION_BASE_ID)
}

/** Only a desktop loader can attest to a local source. Never infer it from a manifest field. */
export function forsionAddonProblem(m: ForsionAddonManifest,
  opts: { local?: boolean; engineHalf?: boolean; appVersion?: string | null; rescue?: boolean } = {},
): string | undefined {
  const problems = FORSION_ADDON_PROBLEMS
  if (m.id === FORSION_BASE_ID || m.packageId === FORSION_BASE_ID) return problems.reserved
  if (!isForsionAddon(m)) return
  if (opts.rescue) return problems.rescue
  if (!opts.local) return problems.local
  const entries = Array.isArray(m.extends) ? m.extends : [m.extends]
  const base = entries[0]
  if (entries.length !== 1 || base.market !== undefined || base.uses !== undefined) return problems.shape
  if (m.deep !== undefined || m.deepProblem !== undefined || m.overlay !== undefined || m.samples !== undefined || opts.engineHalf) return problems.scope
  const min = m.minAppVersion
  if (typeof min !== 'string' || min.trim().length > 40 || (compareAppVersions(min, FORSION_ADDON_MIN_APP_VERSION) ?? -1) < 0) return problems.minApp
  const required = base.minVersion
  // Reject versions that sanitizeExtends would truncate or silently discard.
  if (required !== undefined && (typeof required !== 'string' || required.trim().length > 32 ||
      required.trim().startsWith('V') || compareAppVersions(required, min) === null)) return problems.minBase
  const version = opts.appVersion
  if (!version || compareAppVersions(version, min) === null) return problems.unknown
  const max = m.maxAppVersion
  if (max != null) {
    // The marketplace validates the syntax. Dependency order also distinguishes +build.N.
    if (typeof max !== 'string' || compareAppVersions(max, min) === null || cmpVersion(max, min) <= 0) return problems.maxApp
    if (cmpVersion(version, max) >= 0) return problems.outdated
  }
}
