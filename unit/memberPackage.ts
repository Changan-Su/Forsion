import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { CORE_BUNDLE_IDS, HOST_VIEW_CLAIMS } from '../desktop/shared/corePlugins'
import { isNativeFeatureId } from '../desktop/shared/nativeFeatures'
import { validId, type InstalledPackage } from './packages'

export type MemberProfile = { api: 2; spaces: string[]; workFolder: boolean }
export function externalId(id: unknown): id is string {
  return validId(id) && id.length <= 64 && !isNativeFeatureId(id) && id !== 'home' &&
    !CORE_BUNDLE_IDS.includes(id) && !Object.values(HOST_VIEW_CLAIMS).some(c => c.pluginId === id)
}
export function validProfile(p: MemberProfile): boolean {
  return p?.api === 2 && typeof p.workFolder === 'boolean' && Array.isArray(p.spaces) &&
    p.spaces.length <= 32 && p.spaces.every(externalId) && new Set(p.spaces).size === p.spaces.length
}

// Shared by the offline publisher and the Unit. Check syntax without running package code.
// Only the renderer invokes the original function body, after verifying the module's integrity.
export function packageMemberUi(pack: InstalledPackage, workFolder = false) {
  const { manifest, ui } = pack
  const profile: MemberProfile = { api: 2, spaces: [...pack.spaceIds].sort(), workFolder }
  if (!externalId(manifest.id) || !validProfile(profile) || !ui || typeof ui.code !== 'string' ||
      !ui.code.trim() || manifest.backend || manifest.runtime || manifest.frontend || manifest.requires?.length ||
      pack.entitlement || ui.locked || (manifest as { capabilities?: unknown[] }).capabilities?.length)
    throw Error('Unsupported member package')
  const { code, ...meta } = ui
  const spaces = [...pack.spaces].sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
  const header = JSON.stringify({ profile, meta, spaces })
  const source = 'document.currentScript.registerPackage(' + header + ',function(ctx){\n' + code + '\n});\n'
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) throw Error('Member module too large')
  new Script(source)
  return { source, profile, webDigest: createHash('sha256').update(source).digest('hex') }
}
