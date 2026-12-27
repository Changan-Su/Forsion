import basic from '../products/basic.json'
import { resolveProduct } from './product'
import { canServeFeature, seatServices, nativeFeatureSpaceIds, type NativeFeatureId } from './nativeFeatures'

export interface UnitContribution {
  ids: readonly string[]
  features?: readonly NativeFeatureId[]
  locked?: boolean
}

/** Both the regular Unit and a seat projection use the installed contributions to build the renderer profile. */
export function unitProduct(packages: UnitContribution[], preferred?: string | null) {
  const ids = packages.flatMap(row => row.ids)
  const nativeFeatures = packages.flatMap(row => row.features || [])
  return resolveProduct(undefined, {
    ...basic, onboarding: false,
    spaces: ids.length && preferred !== null ? [] : ['home'], nativeFeatures, agentBackend: nativeFeatures.includes('tangu'),
    defaultSpace: preferred === null ? 'home' : preferred && ids.includes(preferred) ? preferred : ids[0] || 'home',
    market: packages.some(row => row.locked === true),
  })
}

type Row = { id: string; plugin: string; version: string }
type Recipe = { slug: string; json: string; plugin: string }
export interface PackagedUI {
  plugin: { id: string; version: string; packagedSetup: unknown }
  spaces: Recipe[]
}

/** The remote host can select identifiers only. Code and layouts must come from this Web build. */
export function projectWebCatalog(catalog: { spaces: Row[]; activeSpace: string | null; memberUi?: Array<{ plugin: string; version?: string; profile?: { spaces: string[] } }>; unavailable?: boolean; memberEngine?: boolean; memberNotes?: boolean; memberScheduler?: boolean }, bundled: PackagedUI[], requested?: string, servicesAvailable?: { market?: boolean; quota?: boolean }) {
  if (!Array.isArray(catalog.spaces) || (requested && (catalog.unavailable || requested !== catalog.activeSpace))) throw Error('Unavailable Unit catalog')
  const packages: UnitContribution[] = []
  const plugins: PackagedUI['plugin'][] = []
  const spaces: Recipe[] = []
  const grants = new Set<string>()
  const services = seatServices(catalog.memberNotes === true, catalog.memberEngine === true, catalog.memberScheduler === true)
  for (const row of catalog.spaces) {
    if (!row || typeof row.id !== 'string' || typeof row.version !== 'string' || grants.has(row.id)) throw Error('Invalid Unit catalog')
    grants.add(row.id)
    const feature = row.plugin
    if (canServeFeature(feature, services) && nativeFeatureSpaceIds([feature]).includes(row.id)) {
      packages.push({ ids: [row.id], features: [feature] })
    }
  }
  for (const entry of bundled) {
    const { id, version } = entry.plugin
    const rows = catalog.spaces.filter(row => row.plugin === id)
    const approved = catalog.memberUi?.find(row => row.plugin === id && row.version === version)
    if ((!rows.length && approved?.profile?.spaces.length !== 0) || rows.length !== entry.spaces.length) continue
    const ids = new Set(entry.spaces.map(space => JSON.parse(space.json).id))
    if (ids.size !== rows.length || entry.spaces.some(space => space.plugin !== id) ||
        rows.some(row => row.version !== version || !ids.has(row.id))) continue
    plugins.push(entry.plugin)
    spaces.push(...entry.spaces)
    packages.push({ ids: rows.map(row => row.id) })
  }
  const market = servicesAvailable?.market === true
  // A service-only page may show Home, but cannot resolve a deep link or activate a plugin.
  if (!packages.length && !market && servicesAvailable?.quota !== true) throw Error('No compatible Unit packages')
  const active = catalog.activeSpace
  const compatible = active && packages.some(pack => pack.ids.includes(active))
  if (requested && !compatible) throw Error('Unavailable Unit Space')
  const product = unitProduct(packages, compatible ? active : null)
  if (market) product.market = true
  return { product, plugins, spaces }
}
