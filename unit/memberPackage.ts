import { digestFiles, ft1OfFiles } from '../desktop/electron/addonDigest'
import { SIGNATURE_FILE } from '../desktop/electron/bundleSignature'
import { memberCores } from '../desktop/shared/memberCores'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { CORE_BUNDLE_IDS, HOST_VIEW_CLAIMS } from '../desktop/shared/corePlugins'
import { isNativeFeatureId } from '../desktop/shared/nativeFeatures'
import { validId, type InstalledPackage } from './packages'

export type MemberProfile = { api: 2; spaces: string[]; workFolder: boolean }
export function externalId(id: unknown): id is string {
  return validId(id) && id.length <= 64 && !isNativeFeatureId(id) && id !== 'home' &&
    !memberCores.some(core => core.spaces.includes(id)) && !CORE_BUNDLE_IDS.includes(id) && !Object.values(HOST_VIEW_CLAIMS).some(c => c.pluginId === id)
}
export function memberId(id: string): boolean {
  return externalId(id) || memberCores.some(c => c.plugin === id)
}
export function validProfile(p: MemberProfile, owner?: string): boolean {
  return p?.api === 2 && typeof p.workFolder === 'boolean' && Array.isArray(p.spaces) &&
    p.spaces.length <= 32 && p.spaces.every(id => externalId(id) || (memberCores.some(c => c.plugin === owner && c.spaces.includes(id)))) && new Set(p.spaces).size === p.spaces.length
}

// Shared by the offline publisher and the Unit. Check syntax without running package code.
// Only the renderer invokes the original function body, after verifying the module's integrity.
export function packageMemberUi(pack: InstalledPackage, workFolder = false) {
  const { manifest, ui } = pack
  const profile: MemberProfile = { api: 2, spaces: [...pack.spaceIds].sort(), workFolder }
  const core = memberCores.find(c => c.plugin === manifest.id && c.version === manifest.version)
  const caps = (manifest as { capabilities?: unknown[] }).capabilities
  if (!memberId(manifest.id) || !validProfile(profile, manifest.id) || !ui || typeof ui.code !== 'string' ||
      !ui.code.trim() || manifest.backend || manifest.runtime || manifest.frontend || manifest.requires?.length ||
      pack.entitlement || (core ? (!ui.locked || workFolder || JSON.stringify(caps) !== JSON.stringify(core.capabilities))
        : (ui.locked || !externalId(manifest.id) || caps?.length)))
    throw Error('Unsupported member package')
  const { code, ...meta } = ui
  if (core) {
    delete meta.locked
    meta.preinstalled = true
    meta.capabilities = core.capabilities
  }
  const spaces = [...pack.spaces].sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
  const header = JSON.stringify({ profile, meta, spaces })
  const source = 'document.currentScript.registerPackage(' + header + ',function(ctx){\n' + code + '\n});\n'
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) throw Error('Member module too large')
  new Script(source)
  const webDigest = createHash('sha256').update(source).digest('hex')
  if (core && core.webDigest !== webDigest) throw Error('Unapproved built-in module')
  return { source, profile, webDigest }
}

// The store archive may already carry SIGNATURE or acquire it during staging.
// Both variants still require an independent pin of the complete signed Unit release.
export async function memberPackageDigests(dir: string): Promise<string[]> {
  const files = await digestFiles(dir)
  if (!files) return []
  const tree = ft1OfFiles(files.filter(file => file.path !== SIGNATURE_FILE))
  const signed = ft1OfFiles(files)
  return tree && signed ? [...new Set([tree, signed])] : []
}
