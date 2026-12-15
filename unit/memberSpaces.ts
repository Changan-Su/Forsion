import { canServeFeature, isNativeFeatureId, type UnitService } from '../desktop/shared/nativeFeatures'
import type { InstalledPackage } from './packages'

/** Supplied by the trusted host for this member on this device. Missing policy is not an empty workspace. */
export interface MemberSpacePolicy {
  packages: 'published' | ReadonlyArray<{ id: string; version: string; spaceIds: readonly string[]; entitlement?: string }>
  entitlements: readonly string[]
  /** Absent means never set. Null means the member cleared the preference. */
  preferredSpace?: string | null
  defaultSpace?: string
}
export type MemberSpaceProvider = (unitId: string, userId: string) => MemberSpacePolicy | null

/** Navigation metadata only. This result never authorizes a later plugin, storage or engine operation. */
export function memberSpaces(published: InstalledPackage[], policy: MemberSpacePolicy, requested?: string, services: readonly UnitService[] = []) {
  if ((policy.packages !== 'published' && !Array.isArray(policy.packages)) || !Array.isArray(policy.entitlements) ||
      policy.entitlements.some(value => typeof value !== 'string') ||
      (policy.preferredSpace != null && typeof policy.preferredSpace !== 'string') ||
      (policy.defaultSpace !== undefined && typeof policy.defaultSpace !== 'string')) {
    throw new Error('Invalid member space policy')
  }
  const approved = new Map<string, Exclude<MemberSpacePolicy['packages'], string>[number]>()
  for (const item of policy.packages === 'published' ? [] : policy.packages) {
    if (!item || typeof item.id !== 'string' || typeof item.version !== 'string' || approved.has(item.id) ||
        !Array.isArray(item.spaceIds) || item.spaceIds.some((id: unknown) => typeof id !== 'string') ||
        new Set(item.spaceIds).size !== item.spaceIds.length) {
      throw new Error('Invalid member package policy')
    }
    approved.set(item.id, item)
  }
  // Installers can replace a package without changing its version. Pin the approved Space set and entitlement too.
  const allowed = new Map(published.filter(p => {
    if (p.entitlement && !policy.entitlements.includes(p.entitlement)) return false
    // A plugin identifier alone cannot confer a native service. This applies to pins too.
    const features = p.manifest.frontend?.features
    if (isNativeFeatureId(p.manifest.id) || [...p.spaceIds].some(isNativeFeatureId) || features) {
      if (!features || features.length !== 1 || features[0] !== p.manifest.id ||
          p.spaceIds.size !== 1 || !p.spaceIds.has(features[0]) || !canServeFeature(features[0], services)) return false
    }
    if (policy.packages === 'published') {
      // External UI must also match a trusted bundle in the renderer.
      return !!features || !!p.entitlement
    }
    const grant = approved.get(p.manifest.id)
    return grant && grant.version === p.manifest.version && grant.entitlement === p.entitlement &&
      grant.spaceIds.length === p.spaceIds.size && grant.spaceIds.every(id => p.spaceIds.has(id))
  }).map(p => [p.manifest.id, p]))
  // Filter dependencies too, including transitive ones. Never revive a disabled or unpublished dependency.
  const selected = new Set<string>()
  const spaces: Array<{ id: string; plugin: string; version: string }> = []
  for (let previous = -1; selected.size !== previous;) {
    previous = selected.size
    for (const [id, p] of allowed) {
      if (selected.has(id) || (p.manifest.requires ?? []).some(dep => !selected.has(dep))) continue
      selected.add(id)
    }
  }
  for (const [plugin, p] of allowed) {
    if (!selected.has(plugin)) continue
    for (const id of p.spaceIds) spaces.push({ id, plugin, version: p.manifest.version })
  }
  const ids = new Set(spaces.map(space => space.id))
  // An inaccessible deep link must not expose metadata for the target.
  const fallback = policy.preferredSpace === undefined ? policy.defaultSpace : policy.preferredSpace
  const target = requested === undefined ? fallback : requested
  const activeSpace = target && ids.has(target) ? target : null
  return { spaces, activeSpace, unavailable: typeof target === 'string' && !ids.has(target) }
}
