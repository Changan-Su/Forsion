/** A backend is an optional capability of the existing Forsion plugin package. */
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import { isSafePluginExt } from '../desktop/shared/amadeus/pluginFiles'
import { parseManifestRequires } from '../desktop/shared/amadeus/manifestRequires'
import { isNativeFeatureId, nativeFeatureSpaceIds, type NativeFeatureId } from '../desktop/shared/nativeFeatures'
import { CORE_BUNDLE_IDS } from '../desktop/shared/corePlugins'
import bundles from '../desktop/electron/builtinBundles.json'
import { verifyBundleSignature } from '../desktop/electron/bundleSignature'
import { readSmallFile } from '../desktop/electron/pluginIcon'
import { spaceIconDataUrl, spaceIconFileOf } from '../desktop/electron/spaceIcon'
import { spaceIconMaxBytes } from '../desktop/shared/spaceIcon'
import { createHash } from 'node:crypto'
import { cmpVersion } from '../tangu-agent/src/contracts/lenientVersion'

export interface CloudServices {
  amadeus?: { adapter: 'forsion-cloud-v1'; apiBase: string; collaboration?: boolean }
  tangu?: { adapter: 'forsion-cloud-v1'; apiBase: string; execution: 'fleet' }
}

export interface PluginManifest {
  id: string
  version: string
  apiVersion: number
  name?: string
  nameEn?: string
  description?: string
  descriptionEn?: string
  minAppVersion?: string
  main?: string
  onboarding?: unknown
  fileExtensions?: string[]
  runtime?: { apiVersion: 1; main: string; dependencies?: NonNullable<PluginManifest['backend']>['dependencies'] }
  requires?: string[]
  frontend?: { features: NativeFeatureId[]; services?: CloudServices }
  backend?: {
    apiVersion: number
    main: string
    dependencies?: { mode: 'bundled' | 'npm-ci'; platform?: string; arch?: string; nodeAbi?: string; libc?: 'glibc' | 'musl' }
  }
}
export interface InstalledPackage {
  root: string
  manifest: PluginManifest
  backendEntry?: string
  runtimeEntry?: string
  entitlement?: string
  ui?: Record<string, unknown>
  spaces: Array<{ slug: string; json: string; plugin: string; iconUrl?: string }>
  spaceIds: Set<string>
}
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id)
/** 版本序与桌面插件门禁同一份(contracts/lenientVersion.ts):预发布排在正式版之前,2.13.8-beta.3 不满足 2.13.8;+build.N 有序。
 *  写法仍要是完整的三段(可带前导 v、预发布号、构建号),否则抛错。以前只比前三个数字,beta 版宿主照样放行要正式版的插件。 */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const valid = (v: string) => typeof v === 'string' && /^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)
  if (!valid(actual) || !valid(minimum)) throw new Error('Invalid semantic version')
  return cmpVersion(actual, minimum) >= 0
}
export async function packagePath(root: string, relative: string): Promise<string> {
  if (typeof relative !== 'string' || !relative || isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('Plugin file escapes its package')
  const file = await realpath(resolve(root, relative))
  if (!file.startsWith(root + sep)) throw new Error('Plugin file escapes its package')
  if (!(await stat(file)).isFile()) throw new Error('Plugin entry must be a regular file')
  return file
}

async function packageSpaceIcon(root: string, slug: string, json: string, signed?: Record<string, string>): Promise<string | undefined> {
  const name = spaceIconFileOf(json)
  if (!name) return undefined
  for (const relative of [`spaces/${slug}/${name}`, name]) {
    if (signed && !(relative in signed)) continue
    try {
      const bytes = await readSmallFile(await packagePath(root, relative), spaceIconMaxBytes(name))
      if (!bytes || (signed && createHash('sha256').update(bytes).digest('hex') !== signed[relative])) continue
      const url = spaceIconDataUrl(name, bytes)
      if (url) return url
    } catch { /* Missing or unreadable icon: try the package root, then fall back to the built-in glyph. */ }
  }
}
export async function readPackage(dir: string, appVersion?: string): Promise<InstalledPackage> {
  const root = await realpath(dir)
  const manifestText = await readFile(await packagePath(root, 'manifest.json'), 'utf8')
  const manifest: PluginManifest = JSON.parse(manifestText)
  if (!validId(manifest.id) || manifest.apiVersion !== 1) throw new Error('Invalid plugin identity or unsupported plugin API')
  versionAtLeast(manifest.version, '0.0.0')
  if (manifest.minAppVersion && appVersion && !versionAtLeast(appVersion, manifest.minAppVersion)) throw new Error(`Plugin ${manifest.id} requires Unit ${manifest.minAppVersion}`)
  // `requires` may be an array or { plugins?, entitlement? }. Normalized here so every later reader sees string[].
  const declared = manifest.requires ? parseManifestRequires(manifest.requires) : { plugins: [] }
  if (!declared || !declared.plugins.every(validId)) throw new Error('Invalid plugin dependencies')
  if (manifest.requires) manifest.requires = declared.plugins as string[]
  const pinned = bundles.find((b) => b.id === manifest.id)?.desktop?.signingKey
  let signed: Record<string, string> | undefined
  if (pinned) {
    const verdict = await verifyBundleSignature(root, pinned, ['manifest.json', ...(manifest.main ? [manifest.main] : [])])
    if (!verdict.ok) throw new Error(`Untrusted official plugin ${manifest.id}: ${verdict.reason}`)
    signed = verdict.digests
    if (createHash('sha256').update(manifestText).digest('hex') !== signed['manifest.json']) throw new Error('Plugin manifest changed during verification')
  }
  const result: InstalledPackage = { root, manifest, spaces: [], spaceIds: new Set() }
  if (declared.entitlement) result.entitlement = declared.entitlement
  if (manifest.frontend) {
    const { features, services = {} } = manifest.frontend
    if (!Array.isArray(features) || !features.length || !features.every(isNativeFeatureId)
      || new Set(features).size !== features.length) throw new Error('Invalid native frontend features')
    for (const [id, service] of Object.entries(services)) {
      if (!['amadeus', 'tangu'].includes(id) || !features.includes(id as NativeFeatureId)
        || !service || service.adapter !== 'forsion-cloud-v1'
        || typeof service.apiBase !== 'string' || !/^\/(?:[A-Za-z0-9_-]+\/?)+$/.test(service.apiBase)
        || (id === 'tangu' && service.execution !== 'fleet')
        || (id === 'amadeus' && service.collaboration !== undefined && typeof service.collaboration !== 'boolean')) {
        throw new Error('Invalid frontend cloud service')
      }
    }
    for (const id of nativeFeatureSpaceIds(features)) result.spaceIds.add(id)
  }

  if (manifest.main) {
    const code = await readFile(await packagePath(root, manifest.main), 'utf8')
    if (signed && createHash('sha256').update(code).digest('hex') !== signed[manifest.main]) throw new Error('Plugin code changed during verification')
    // Only UI fields enter the public projection. Backend entries/config are private.
    result.ui = { id: manifest.id, name: manifest.name, nameEn: manifest.nameEn, version: manifest.version,
      apiVersion: manifest.apiVersion, minAppVersion: manifest.minAppVersion,
      ...(declared.entitlement ? { entitlement: declared.entitlement } : {}),
      description: manifest.description, descriptionEn: manifest.descriptionEn, onboarding: manifest.onboarding, fileExtensions: Array.isArray(manifest.fileExtensions) ? manifest.fileExtensions.filter(isSafePluginExt).map((v) => v.trim().toLowerCase()).slice(0, 8) : [], code,
      // 首方核心包(Forsion Extend):页面据 locked 才放出它的商店页、「Forsion 云端」子页与首方接缝(同桌面内置包)。
      // Official signed bundles must pass the host's pinned key above before receiving locked privileges.
      ...(CORE_BUNDLE_IDS.includes(manifest.id) ? { locked: true } : {}) }
  }
  if (manifest.runtime) {
    if (manifest.runtime.apiVersion !== 1) throw new Error('Unsupported local runtime API')
    if (manifest.runtime.dependencies?.mode === 'npm-ci') throw new Error('Local runtime dependencies must be bundled')
    result.runtimeEntry = await packagePath(root, manifest.runtime.main)
  }
  if (manifest.backend) {
    if (manifest.backend.apiVersion !== 1) throw new Error('Unsupported backend plugin API')
    result.backendEntry = await packagePath(root, manifest.backend.main)

  }
  for (const deps of [manifest.backend?.dependencies, manifest.runtime?.dependencies]) {
    if (deps && !['bundled', 'npm-ci'].includes(deps.mode)) throw new Error('Unsupported dependency mode')
    const libc = process.platform === 'linux' ? ((process.report?.getReport() as { header?: { glibcVersionRuntime?: string } })?.header?.glibcVersionRuntime ? 'glibc' : 'musl') : undefined
    if (deps?.mode === 'bundled' && ((deps.platform && deps.platform !== process.platform)
      || (deps.libc && deps.libc !== libc) || (deps.arch && deps.arch !== process.arch) || (deps.nodeAbi && deps.nodeAbi !== process.versions.modules))) {
      throw new Error('Plugin dependencies were built for a different OS, architecture, Node ABI, or libc')
    }
  }
  if (!result.ui && !result.backendEntry && !result.runtimeEntry && !manifest.frontend) throw new Error('Plugin has no UI or backend entry')
  const entries = await readdir(resolve(root, 'spaces'), { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const relative = `spaces/${entry.name}/space.json`
    if (signed && !(relative in signed)) continue
    const json = await readFile(await packagePath(root, relative), 'utf8')
    if (signed && createHash('sha256').update(json).digest('hex') !== signed[relative]) throw new Error('Plugin Space changed during verification')
    const spec = JSON.parse(json)
    if (!validId(spec.id) || result.spaceIds.has(spec.id)) throw new Error('Invalid or duplicate Space id')
    result.spaceIds.add(spec.id)
    const iconUrl = await packageSpaceIcon(root, entry.name, json, signed)
    result.spaces.push({ slug: entry.name, json, plugin: manifest.id, ...(iconUrl ? { iconUrl } : {}) })
  }
  return result
}

export async function loadPackages(dirs: string[]) {
  const packages = await Promise.all(dirs.map((dir) => readPackage(dir)))
  const ids = new Set<string>(), spaceIds = new Set<string>()
  for (const p of packages) {
    if (ids.has(p.manifest.id)) throw new Error('Duplicate plugin id')
    ids.add(p.manifest.id)
    for (const id of p.spaceIds) {
      if (spaceIds.has(id)) throw new Error('Duplicate Space id')
      spaceIds.add(id)
    }
  }
  return { plugins: packages.flatMap((p) => p.ui ? [p.ui] : []), spaces: packages.flatMap((p) => p.spaces), spaceIds }
}
