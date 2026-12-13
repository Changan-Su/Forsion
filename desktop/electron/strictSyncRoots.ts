// Export is allowed only outside every sync root. Keep configured spellings
// (even two aliases of the same folder) for Extend's final overlap check.
import { createHash } from 'node:crypto'
import { lstatSync, promises as fs, type BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { amadeusConfigPath, recoveryVaultRoots } from './amadeus/settings'
import { legacyCloudVaultDir, unscopedCloudVaultDir } from './amadeus/cloudPaths'
import { defaultWorkspaceDir, forsionHomeDir, tanguDataDir } from './forsionHome'
import { validateSyncTargets } from './syncTargetsStore'
import { admitSyncRootSnapshot, syncRootRevision } from './syncRootAdmission'
import { registeredHumanRoots } from './registeredHumanRoots'
import { legacyCutoverRootsPath, readLegacyCutoverRoots } from './legacyCutoverRoots'

type ConfigPaths = () => { legacy: string; targets: string }
const identity = (s: BigIntStats) => {
  if (!s.ino) throw Error('state_unreadable')
  return [s.dev, s.ino, s.birthtimeNs].join(':')
}
const stamp = (s: BigIntStats) => [identity(s), s.ctimeNs, s.mtimeNs, s.size].join(':')
async function optionalStat(file: string) {
  try { return await fs.lstat(file, { bigint: true }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

async function collect(paths: ConfigPaths) {
  const revision = createHash('sha256')
  const roots = new Set<string>()
  const reservedSettings = new Set<string>()
  const sources = new Map<string, string | undefined>()
  async function observe(path: string) {
    const st = await optionalStat(path)
    sources.set(path, st && stamp(st))
    return st
  }
  function add(root: unknown) {
    if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) throw Error('state_unreadable')
    roots.add(root)
  }
  // Even an atomic replacement with the same contents changes the stamp.
  async function read(file: string, required = false) {
    const before = await observe(file)
    revision.update(JSON.stringify([file, before && stamp(before)]))
    if (!before && !required) return undefined
    if (!before?.isFile()) throw Error('state_unreadable')
    const bytes = await fs.readFile(file)
    if (stamp(before) !== stamp(await fs.lstat(file, { bigint: true }))) throw Error('state_unreadable')
    revision.update(bytes)
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!object(value)) throw Error('state_unreadable')
    return value
  }
  const { legacy, targets } = paths()
  const registry = amadeusConfigPath(), raw = await read(registry)
  if (!raw) {
    await observe(dirname(registry))
    if ((await fs.readdir(dirname(registry))).some(n => n.startsWith(basename(registry) + '.corrupt-'))) throw Error('state_unreadable')
  }
  const vaults = recoveryVaultRoots(raw ?? {})
  vaults.roots.forEach(add)
  const workspace = defaultWorkspaceDir(), data = tanguDataDir(), home = forsionHomeDir()
  add(workspace)
  add(join(data, 'human'))
  add(join(data, 'agents'))
  add(vaults.contentVault ?? join(workspace, 'Amadeus'))

  // Never-created implicit mirrors have no registration. An existing alias,
  // including a dangling one, must pass the same identity check as a vault.
  const accounts = join(home, 'Amadeus Accounts')
  for (const dir of [legacyCloudVaultDir(), unscopedCloudVaultDir(), join(workspace, 'human')]) {
    if (await observe(dir)) add(dir)
  }
  if (await observe(accounts)) {
    add(accounts)
    for (const name of (await fs.readdir(accounts)).sort()) {
      const dir = join(accounts, name)
      const st = await fs.lstat(dir)
      if (!st.isDirectory() && !st.isSymbolicLink()) continue
      add(dir)
      const mirror = join(dir, 'Cloud')
      if (await observe(mirror)) add(mirror)
    }
  }

  const old = await read(legacy)
  if (old?.backend !== undefined && (typeof old.backend !== 'string'
    || !['off', 'folder', 'webdav', 's3', 'dropbox', 'penzor', 'gdrive'].includes(old.backend))) throw Error('state_unreadable')
  if (old && (old.backend === 'folder' || old.folder !== undefined)) {
    if (!object(old.folder) || typeof old.folder.path !== 'string') throw Error('state_unreadable')
    add(old.folder.path.trim())
  }
  const stored = await read(targets)
  const folders = new Map<string, string>()
  const targetMap = stored ? validateSyncTargets(stored).targets : {}
  for (const [id, t] of Object.entries(targetMap)) {
    if (t.kind !== 'folder') continue
    if (typeof t.section.path !== 'string') throw Error('state_unreadable')
    const path = t.section.path.trim()
    add(path)
    folders.set(id, path)
  }

  // A binding survives removal from the vault menu. Only project the paths
  // from the on-disk books, without selecting an account or filtering by state.
  const books = join(home, 'vault-sync')
  async function bindings(file: string, side = false) {
    const book = await read(file, !side)
    if (!book) return
    if (typeof book.version !== 'number' || !(side ? [1, 2] : [2, 3]).includes(book.version) || !Array.isArray(book.bindings)) throw Error('state_unreadable')
    for (const b of book.bindings) {
      if (!object(b) || !object(b.target) || (b.target.kind !== 'remote' && b.target.kind !== 'penzor')) throw Error('state_unreadable')
      add(b.root)
      if (b.target.kind === 'remote') {
        const { targetId, dir } = b.target
        if (typeof targetId !== 'string' || !Object.hasOwn(targetMap, targetId) || typeof dir !== 'string' || isAbsolute(dir) || dir.split(/[\\/]/).includes('..')) throw Error('state_unreadable')
        const folder = folders.get(targetId)
        if (folder && dir) add(join(folder, dir))
      }
    }
  }
  const bookDir = await observe(books)
  if (bookDir) {
    if (!bookDir.isDirectory()) throw Error('state_unreadable')
    revision.update(stamp(bookDir))
    for (const name of (await fs.readdir(books)).sort()) {
      const file = join(books, name)
      if (/^([a-f0-9]{64}|device)\.json$/.test(name)) await bindings(file)
      if (/^[a-f0-9]{64}$/.test(name)) {
        if (!(await fs.lstat(file)).isDirectory()) throw Error('state_unreadable')
        await bindings(join(file, 'bindings.default.json'), true)
        const kinds = await read(join(file, 'kinds.json'))
        if (kinds) for (const row of registeredHumanRoots(kinds, name)) {
          if (row.reservedSettings) reservedSettings.add(row.path)
          else add(row.path)
        }
      }
      if (name === 'roots.json') {
        const owners = await read(file, true)
        if (owners?.version !== 1 || !Array.isArray(owners.roots)) throw Error('state_unreadable')
        for (const row of owners.roots) {
          if (!object(row)) throw Error('state_unreadable')
          add(row.root)
        }
      }
    }
  }
  // Q: roots reserved by a legacy cutover (all accounts). They may be gone on disk.
  // Only a present Q enters the digest, so devices without one keep their version.
  const cutoverRoots = legacyCutoverRootsPath()
  if (await observe(cutoverRoots)) {
    await read(cutoverRoots, true)
    const q = readLegacyCutoverRoots(cutoverRoots)
    if (!q) throw Error('state_unreadable')
    for (const row of q.roots) reservedSettings.add(row.root)
  }
  // A required registration always wins, even across books. Recheck absence at admission.
  const sorted = [...new Set([...roots, ...reservedSettings])].sort()
  for (const root of sorted) {
    const link = roots.has(root) ? await fs.lstat(root, { bigint: true }) : await observe(root)
    if (!link) {
      revision.update(JSON.stringify([root, null]))
      continue
    }
    const real = await fs.realpath(root)
    const mounted = await fs.lstat(real, { bigint: true })
    if (!mounted.isDirectory() || (!link.isDirectory() && !link.isSymbolicLink())) throw Error('state_unreadable')
    revision.update(JSON.stringify([root, real, identity(link), identity(mounted)]))
  }
  return { version: revision.digest('hex'), roots: sorted, sources }
}

export async function strictSyncRoots(paths: ConfigPaths): Promise<{ version: string; roots: string[] }> {
  try {
    const start = syncRootRevision()
    const first = await collect(paths)
    const { version, roots, sources } = await collect(paths)
    if (version !== first.version) throw Error('state_unreadable')
    // A source (even a previously absent book) may have changed while we
    // awaited a different root in the last pass. No await through admission.
    for (const [file, expected] of sources) {
      const current = lstatSync(file, { bigint: true, throwIfNoEntry: false })
      if ((current && stamp(current)) !== expected) throw Error('state_unreadable')
    }
    admitSyncRootSnapshot(start)
    return { version, roots }
  } catch { throw Error('state_unreadable') } // Never expose config bytes or paths.
}
