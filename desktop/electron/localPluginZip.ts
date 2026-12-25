import { modeChanges, type ModeNotice } from './modeDisclosure'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import JSZip from 'jszip'
import { declaresExtends } from '../shared/amadeus/ipc'
import type { LocalZipInstall } from '../shared/localPluginZip'
import { isSafeSlug, planZipFiles, safeEntryPath } from '../shared/marketPackage'
import { assertMarketplaceRequirements } from '../shared/marketplace'
import { exactPluginDigest, FT1_MAX_BYTES, FT1_MAX_FILES } from './addonDigest'
import type { FolderLock } from './addonRebase'
import { checkHealthStoreDirectory, gateInstalledPlugin, pluginEntryOptional, readPluginBundle } from './marketInstall'
import { publishNewDirectory } from './nativeFiles'
import { readSandboxManifest } from './pluginSandbox'
import { writePluginInstallRecord } from './pluginInstallRecord'

interface Options {
  signal: AbortSignal
  home: string
  appVersion: string
  platform: string
  builtinRoot?: string
  protectedIds: ReadonlySet<string>
  exclusive<T>(fn: () => Promise<T>): Promise<T>
  lock: FolderLock
  available(): Promise<boolean>
  confirm(details: { file: string; id: string; version: string; network: string[]; engines: string[]; reused: boolean; modes?: ModeNotice[] }): Promise<boolean>
}

const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const unsafe = (segment: string) => reserved.test(segment) || /[:\x00-\x1f<>?"|*]|[. ]$/.test(segment)
const missing = (e: unknown) => { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e; return undefined }

// A private staging directory outside plugins/ keeps incomplete and declined packages invisible
// to both scanners. Limit actual decompressed bytes, including when ZIP headers are inaccurate.
async function unpack(file: string, stage: string) {
  if (!(await lstat(file)).isFile()) throw new Error('not a file')
  const handle = await open(file, 'r')
  let zip: JSZip
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > FT1_MAX_BYTES) throw new Error('invalid ZIP')
    zip = await JSZip.loadAsync(await handle.readFile())
  } finally { await handle.close() }
  const plan = planZipFiles(Object.values(zip.files), ['manifest.json'])
  if (plan.length > FT1_MAX_FILES || !plan.some(f => f.rel === 'manifest.json')) throw new Error('invalid package')
  const seen = new Set<string>()
  let left = FT1_MAX_BYTES
  for (const { name, rel } of plan) {
    const key = rel.normalize('NFC').toLowerCase()
    if (seen.has(key) || rel.split('/').some(unsafe)) throw new Error('invalid file name')
    seen.add(key)
    const entry = zip.files[name]
    if (typeof entry.unixPermissions === 'number' && (entry.unixPermissions & 0o170000) === 0o120000) throw new Error('link')
    const chunks: Buffer[] = []
    let size = 0
    await pipeline(entry.nodeStream(), new Writable({
      write(chunk: Buffer, _encoding, done) {
        size += chunk.length
        left -= chunk.length
        if (left < 0 || (rel === 'manifest.json' && size > 1024 * 1024)) return done(new Error('too large'))
        chunks.push(chunk)
        done()
      },
    }))
    const dest = join(stage, rel)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, Buffer.concat(chunks), { flag: 'wx' })
  }
}

async function readObject(file: string) {
  const text = await readFile(file, 'utf8').catch(missing)
  if (text === undefined) return
  const value = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('unreadable inventory')
  return value
}

// The engine discovers folders in its own order and reads the manifest id (not the folder name).
// Never add another owner of an existing id, even when this desktop id is unused.
async function engineIds(root: string, validateEntries = false): Promise<string[]> {
  const result = []
  for (const name of await readdir(root).catch(missing) ?? []) {
    if (name.startsWith('.')) continue
    const dir = join(root, name)
    if (!(await lstat(dir)).isDirectory()) continue
    const manifest = await readObject(join(dir, 'tangu-plugin.json'))
    if (!manifest) continue
    if (validateEntries) {
      const { entry } = manifest
      const rel = typeof entry === 'string' && safeEntryPath(entry, '')
      if (!isSafeSlug(manifest.id) || manifest.apiVersion !== 1 || !rel || entry.split(/[\\/]/).includes('..')
        || rel.split('/').some(unsafe) || !(await lstat(join(dir, rel))).isFile()) throw new Error('invalid engine plugin')
    }
    result.push(manifest.id)
  }
  return result
}

async function enginesAvailable(home: string, engines: string[], builtinRoot?: string) {
  if (!engines.length) return true
  for (const root of [builtinRoot, join(home, 'tangu', 'plugins')]) {
    if (root && (await engineIds(root)).some(id => engines.includes(id))) return false
  }
  // settingsStore uses the legacy file only when this id has no shared settings.
  const global = (await readObject(join(home, 'config.json')))?.plugins?.global
  for (const id of engines) {
    const saved = global?.[id] ?? await readObject(join(home, 'tangu', 'plugins-config', id, 'settings.json'))
    if (saved !== undefined && (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || ('__enabled' in saved && saved.__enabled !== true))) return false
  }
  return true
}

async function inspect(stage: string, opts: Options) {
  const manifest = JSON.parse(await readFile(join(stage, 'manifest.json'), 'utf8'))
  const { id, version } = manifest
  if (!isSafeSlug(id) || reserved.test(id) || id.startsWith('market-') || opts.protectedIds.has(id)
    || declaresExtends(manifest) || typeof version !== 'string' || !/^[a-zA-Z0-9.+_-]{1,64}$/.test(version)) throw new Error('invalid plugin')
  assertMarketplaceRequirements(manifest, opts.appVersion, opts.platform)
  if ((await gateInstalledPlugin(stage, manifest, opts.appVersion, { addons: false, strict: true })).blocked) throw new Error('incompatible')
  await checkHealthStoreDirectory(id, stage)
  const bundle = await readPluginBundle(stage, { strict: true })
  const entry = manifest.main ?? 'main.js'
  if (typeof entry !== 'string' || safeEntryPath(entry, '') !== entry || entry.split('/').some(unsafe)) throw new Error('invalid main')
  const main = await lstat(join(stage, entry)).catch(missing)
  if (!main?.isFile() && !pluginEntryOptional(manifest, { bundle: !!bundle, missing: !main })) throw new Error('missing main')
  const engines = (await engineIds(join(stage, 'tangu-plugins'), true)).sort()
  if (engines.length > 32 || !engines.every(isSafeSlug) || new Set(engines).size !== engines.length) throw new Error('invalid engine ids')
  const { network = [] } = await readSandboxManifest(stage)
  const digest = await exactPluginDigest(stage)
  if (!digest) throw new Error('unreadable')
  return { id, version, engines, network, digest, hasAgents: !!bundle?.agents.length }
}

// Check both the folder and manifest id, including Store copies whose folder name is a UUID.
// An unreadable inventory cannot authorize a write. A different copy is never updated here.
async function installed(opts: Options, id: string, digest: string, engines: string[]) {
  if (!await enginesAvailable(opts.home, engines, opts.builtinRoot)) return 'conflict'
  const root = join(opts.home, 'plugins')
  const dir = await lstat(root).catch(missing)
  if (!dir) return 'absent'
  if (!dir.isDirectory()) return 'conflict'
  let same = false
  for (const row of await readdir(root, { withFileTypes: true })) {
    if (row.name.startsWith('.')) continue
    const folder = join(root, row.name)
    if (row.name.toLowerCase() === id) {
      if (row.name !== id || !row.isDirectory() || await exactPluginDigest(folder) !== digest) return 'conflict'
      same = true
    } else if (row.isDirectory() || row.isSymbolicLink()) {
      const other = await readObject(join(folder, 'manifest.json'))
      if (other?.id === id || (other && engines.length && (await engineIds(join(folder, 'tangu-plugins'))).some(e => engines.includes(e)))) return 'conflict'
    }
  }
  return same ? 'same' : 'absent'
}

export async function installLocalPluginZip(file: string, deadline: number, opts: Options): Promise<LocalZipInstall> {
  if (typeof file !== 'string' || !isAbsolute(file) || !/\.zip$/i.test(file) || /^[\\/]{2}|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(file)) return { ok: false, code: 'invalid_package' }
  const expired = () => opts.signal.aborted || !Number.isFinite(deadline) || Date.now() >= deadline
  if (expired() || !await opts.available()) return { ok: false, code: 'unsupported' }
  const root = join(opts.home, 'plugins')
  const stage = await mkdtemp(join(opts.home, '.local-plugin-'))
  try {
    const pkg = await unpack(file, stage).then(() => inspect(stage, opts)).catch(() => undefined)
    if (!pkg) return { ok: false, code: 'invalid_package' }
    const { id, version, digest, network, engines, hasAgents } = pkg
    const before = await installed(opts, id, digest, engines)
    if (before === 'conflict') return { ok: false, code: 'conflict' }
    const reused = before === 'same'
    if (expired()) return { ok: false, code: 'expired' }
    const modes = await modeChanges(stage, join(root, id), true)
    const accepted = await opts.confirm({ file, id, version, network, engines, reused, ...(modes.length ? { modes } : {}) })
    if (expired()) return { ok: false, code: 'expired' }
    if (!accepted) return { ok: false, code: 'declined' }
    // Don't hold the updater or per-folder lock while waiting on the user.
    return await opts.exclusive(() => opts.lock<LocalZipInstall>('plugins/' + id, async () => {
      if (await exactPluginDigest(stage) !== digest || await installed(opts, id, digest, engines) !== before) return { ok: false, code: 'conflict' }
      if (!await opts.available() || expired()) return { ok: false, code: 'expired' }
      if (!reused) {
        await mkdir(root, { recursive: true })
        if (!publishNewDirectory(stage, join(root, id), () => !expired())) return { ok: false, code: expired() ? 'expired' : 'conflict' }
        // 安装记录(pluginInstallRecord.ts):手动装的只记来源,加载时不核(改它的 id 等同放一个新插件);写不成不影响安装
        await writePluginInstallRecord(opts.home, { dir: id, id, source: 'manual' }).catch(() => {})
      }
      return { ok: true, id, version, digest, reused, enginePlugins: engines, hasAgents }
    }))
  } finally { await rm(stage, { recursive: true, force: true }).catch(() => {}) }
}

export async function matchesLocalZip(home: string, id: string, digest: string): Promise<boolean> {
  if (!isSafeSlug(id) || !/^local:[a-f0-9]{64}$/.test(digest)) return false
  const root = join(home, 'plugins')
  return !!(await lstat(root).catch(missing))?.isDirectory() && await exactPluginDigest(join(root, id)) === digest
}
