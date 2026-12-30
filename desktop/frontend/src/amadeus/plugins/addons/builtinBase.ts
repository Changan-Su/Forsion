import { gatePluginManifest, type ExternalPluginSource } from '@amadeus-shared/ipc'
import { FORSION_BASE_ID, forsionAddonProblem, isForsionAddon } from '../../../../../shared/builtinAddon'
import { parseReleaseVersion } from '../../../../../shared/releaseVersion.mjs'
import { MARKET_INSTALL_DIR } from '../../../../../shared/pluginAliases'
import type { AmadeusPlugin } from '../types'
import { addonsEnabled } from './flag'

/** The app is already running. Its entry exists only for dependency checks and add-on management. */
async function forsionBase(plugins: readonly AmadeusPlugin[]): Promise<AmadeusPlugin | undefined> {
  if (!addonsEnabled() || typeof window === 'undefined' || !window.tangu?.appVersion ||
      window.tangu.unitPage || window.tangu.sandbox?.self || '__FORSION_UNIT_PAGE__' in window) return
  const base = plugins.find(p => p.builtin && p.id === FORSION_BASE_ID)
  if (base) return base
  try {
    const version = parseReleaseVersion(await window.tangu.appVersion())?.version
    if (!version) return
    return {
      id: FORSION_BASE_ID, packageId: FORSION_BASE_ID, name: 'Forsion 本体', nameEn: 'Forsion',
      version, builtin: true, setup() {},
    }
  } catch { return }
}

export function hasReservedIdentity(p: { id: string; packageId?: string }): boolean {
  return p.id === FORSION_BASE_ID || p.packageId === FORSION_BASE_ID
}

/** Keep untrusted aliases out of the dependency index, including when no host node is available. */
export async function guardBuiltinAddons(entries: ExternalPluginSource[], plugins: readonly AmadeusPlugin[]) {
  const visible = entries.filter(p => !hasReservedIdentity(p))
  if (!visible.some(isForsionAddon)) return { sources: visible }
  const base = await forsionBase(plugins)
  const sources = visible.map((p): ExternalPluginSource => {
    if (p.blocked || !isForsionAddon(p)) return p
    const local = Array.isArray(p.extends) && p.extends[0]?.id === FORSION_BASE_ID &&
      (p.dev === true || !!p.dir) && !p.agent && !p.preinstalled && !p.locked && !p.installedFrom &&
      !MARKET_INSTALL_DIR.test(p.id) && !MARKET_INSTALL_DIR.test(p.dir ?? '') && !('packagedSetup' in p)
    const reason = forsionAddonProblem(p, { local, appVersion: base?.version ?? null, engineHalf: !!(p.addonEngineHalf || p.addonEngineHalfUnknown) })
    const gate = base ? gatePluginManifest(p, base.version, { addons: true }) : 'api'
    if (gate || reason) return { ...p, code: '', blocked: gate ?? 'invalid', blockedReason: reason }
    return p
  })
  return { sources, base }
}
