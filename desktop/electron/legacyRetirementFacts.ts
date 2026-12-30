/**
 * Facts for Extend's W03 classification (legacy cutover, `RetirementFacts` in Extend src/desktop/sync/cutoverDecision.ts).
 * `contentSync.roots()` does not carry them, so the host reads them from its own raw state:
 *
 * - raw: lastVault / localVault / syncVault exactly as stored (readConfigStrict), before normalizeLocal can promote a
 *   lastVault into localVault. The workspace is the one contentSyncRoots() mounts.
 * - workspaceSkipped: the root list the old engine really gets (roots() is built from the loose readConfig cache) mounts
 *   Amadeus at the same place as the raw config, so the workspace scan skips that subtree.
 * - workspaceDetached: no writer, entry sync row or registered vault sits at the workspace or above it.
 * - protectedRoots: writers outside the binding books: other transactions' Q rows, unfenced entry sync rows, old
 *   device sync (local root and folder backend) while v2 does not hold it, folder targets and cloud mirror directories.
 *   The current transaction's own Q rows, and entry sync rows they fence, are not writers of this cutover.
 *
 * Anything unreadable throws a fixed code (no paths, no config bytes). Never "no facts" = "no writers".
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readConfig, readConfigStrict, readEntrySyncSnapshotStrict, looseConfigReadFailed } from './amadeus/settings'
import { legacyCloudVaultDir, unscopedCloudVaultDir } from './amadeus/cloudPaths'
import { syncVaultRoot } from './amadeus/vaultList'
import { forsionHomeDir } from './forsionHome'
import { hasUnlocatedReservation, readLegacyCutoverRoots, validLegacyCutoverTxId, type DirectoryIdentity } from './legacyCutoverRoots'
import { syncRootRevision } from './syncRootAdmission'
import { isDeepStrictEqual } from 'node:util'
import { pathRelation, reservedDirectoryMatch } from './pathOverlap'
import { validateSyncTargets } from './syncTargetsStore'

export const RETIREMENT_FACTS_UNREADABLE = 'legacy-retirement-facts-unreadable'

/** Same shape as Extend notesMigrationPlan NotesRootFacts. */
export interface NotesRootFacts { root: string; rootIdentity: DirectoryIdentity; ancestorIdentities: DirectoryIdentity[] }
export interface LegacyRootConfig { workspace: string; syncVault: string | null; localVault: string | null; lastVault: string | null }
export interface RetirementFacts {
  raw: LegacyRootConfig
  workspaceSkipped: boolean
  workspaceDetached: boolean
  protectedRoots: NotesRootFacts[]
}
export interface LegacyRetirementFactsInput {
  /** The transaction asking. Its own Q rows must exist and belong to accountId. */
  txId: string
  accountId: string
  /** Same workspace as createContentSyncHost's host.workspaceDir. */
  workspaceDir(): string
  /** remotesyncIpc.syncConfigPaths: old device sync config and sync targets. */
  configPaths(): { legacy: string; targets: string }
}

function fail(): never { throw new Error(RETIREMENT_FACTS_UNREADABLE) }
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const absolute = (v: unknown): v is string => typeof v === 'string' && path.isAbsolute(v) && !v.includes('\0')
async function identityOf(dir: string): Promise<DirectoryIdentity> {
  const st = await fs.stat(dir)
  if (!st.isDirectory() || !st.ino) fail()
  // Same fields as Extend readDirectoryIdentity, without the volume probe: within one OS session dev + ino decide.
  return { dev: st.dev, ino: st.ino, ...((process.platform === 'darwin' || process.platform === 'win32') && st.birthtimeMs > 0 ? { birthtimeMs: st.birthtimeMs } : {}) }
}

/** Physical facts for an existing root, or null when nothing is there (ENOENT). Any other failure throws. */
async function inspect(root: string): Promise<NotesRootFacts | null> {
  let real: string
  try { real = await fs.realpath(root) } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      // A dangling link is an entry, not "nothing there".
      if (await fs.lstat(root).then(() => true, (l) => { if (l?.code === 'ENOENT' || l?.code === 'ENOTDIR') return false; throw l })) fail()
      return null
    }
    throw e
  }
  const rootIdentity = await identityOf(real)
  const ancestorIdentities: DirectoryIdentity[] = []
  for (let p = real; p !== path.dirname(p); p = path.dirname(p)) ancestorIdentities.push(await identityOf(path.dirname(p)))
  const again = await identityOf(real)
  if (again.dev !== rootIdentity.dev || again.ino !== rootIdentity.ino || await fs.realpath(root) !== real) fail()
  return { root: real, rootIdentity, ancestorIdentities }
}

/** Missing file = undefined. Unreadable, not JSON or not an object = throws. */
async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  let raw: string
  try { raw = await fs.readFile(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      try { await fs.lstat(file) } catch (entryError) {
        if ((entryError as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
      }
    }
    fail()
  }
  let v: unknown
  try { v = JSON.parse(raw) } catch { fail() }
  if (!isRecord(v)) fail()
  return v
}

async function mirrorDirs(): Promise<string[]> {
  const out = [legacyCloudVaultDir(), unscopedCloudVaultDir()]
  const accounts = path.join(forsionHomeDir(), 'Amadeus Accounts')
  let names: string[] = []
  try { names = await fs.readdir(accounts) } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e }
  for (const name of names.sort()) out.push(path.join(accounts, name, 'Cloud'))
  return out
}

export async function readLegacyRetirementFacts(input: LegacyRetirementFactsInput): Promise<RetirementFacts> {
  try {
    return await collect(input)
  } catch { throw new Error(RETIREMENT_FACTS_UNREADABLE) } // Never expose config bytes or paths.
}

async function collect({ txId, accountId, workspaceDir, configPaths }: LegacyRetirementFactsInput): Promise<RetirementFacts> {
  const revision = syncRootRevision()
  const workspace = workspaceDir()
  if (!absolute(workspace) || !validLegacyCutoverTxId(txId) || typeof accountId !== 'string' || !accountId) fail()
  const cfg = await readConfigStrict(accountId)
  const raw: LegacyRootConfig = { workspace, syncVault: cfg.syncVault ?? null, localVault: cfg.localVault ?? null, lastVault: cfg.lastVault ?? null }
  const notes = raw.syncVault ?? raw.localVault ?? path.join(workspace, 'Amadeus')

  const q = readLegacyCutoverRoots()
  if (!q || hasUnlocatedReservation(q.roots)) fail()
  const own = q.roots.filter((r) => r.txId === txId)
  if (!own.length || own.some((r) => r.account !== accountId)) fail()
  const ownRoots = own.map((r) => r.root)

  const writers: string[] = []
  for (const r of q.roots) if (r.txId !== txId) writers.push(r.root)
  // Same rule as the old engine mask (contentSyncHost dropReservedRoots): rows overlapping a Q root no longer run.
  const { allEntrySync } = await readEntrySyncSnapshotStrict(accountId)
  const entryRoots = allEntrySync.map((v) => v.vaultRoot)
  if (!entryRoots.every(absolute)) fail()
  for (const root of entryRoots) {
    const relations = ownRoots.map((reserved) => pathRelation(root, reserved))
    if (relations.some((r) => r !== 'none' && r !== 'unknown')) continue
    // The mask may drop a row it cannot place; here that would hide a writer from protectedRoots.
    const match = reservedDirectoryMatch(root, own)
    if (relations.includes('unknown') || match === 'unknown') fail()
    if (match === 'none') writers.push(root)
  }

  const { legacy, targets } = configPaths()
  const stored = await readJson(targets)
  const targetFile = stored ? validateSyncTargets(stored) : null
  for (const t of Object.values(targetFile?.targets ?? {})) {
    if (t.kind !== 'folder') continue
    if (!isRecord(t.section) || typeof t.section.path !== 'string') fail()
    writers.push(t.section.path.trim())
  }
  const old = await readJson(legacy)
  const backends = ['off', 'folder', 'webdav', 's3', 'dropbox', 'penzor', 'gdrive']
  if (old?.backend !== undefined && (typeof old.backend !== 'string' || !backends.includes(old.backend))) fail()
  const holder = targetFile?.legacy?.holder
  // Old device sync runs on syncVault ?? localVault ?? lastVault until v2 holds it (remotesyncIpc resolveLocalSyncRoot).
  if (old && old.backend !== undefined && old.backend !== 'off' && holder !== 'v2') {
    const local = syncVaultRoot(cfg) ?? cfg.lastVault
    if (local) writers.push(local)
    if (old.backend === 'folder') {
      if (!isRecord(old.folder) || typeof old.folder.path !== 'string') fail()
      writers.push(old.folder.path.trim())
    }
  }
  writers.push(...await mirrorDirs())

  const protectedRoots: NotesRootFacts[] = []
  for (const root of [...new Set(writers)].sort()) {
    if (!absolute(root)) fail()
    const facts = await inspect(root)
    if (facts) {
      if (!protectedRoots.some((p) => p.root === facts.root)) protectedRoots.push(facts)
    } else if (pathRelation(root, notes) !== 'none') fail() // An absent writer inside the notes tree may still create it.
  }

  // roots() is built from the loose cache. If that cache failed or disagrees, the old engine mounts something else.
  const loose = await readConfig(accountId)
  const mounted = syncVaultRoot(loose), wanted = syncVaultRoot(cfg)
  const sameMount = mounted === wanted || (!!mounted && !!wanted && path.resolve(mounted) === path.resolve(wanted))
  // The scanner skips the Amadeus prefix inside the workspace mount. A notes root at or above the workspace is not a subtree.
  const layout = pathRelation(workspace, notes)
  const workspaceSkipped = !looseConfigReadFailed() && sameMount && (layout === 'contains' || layout === 'none')

  const obligations = [...writers, ...(cfg.vaults ?? []).map((v) => v.root), cfg.lastVault, cfg.localVault, cfg.syncVault]
    .filter((r): r is string => typeof r === 'string')
  if (!await inspect(workspace)) fail()
  const workspaceDetached = [...obligations, ...protectedRoots.map((r) => r.root)].every((r) => {
    const relation = pathRelation(workspace, r)
    return relation === 'none' || relation === 'contains'
  })

  if (workspaceDir() !== workspace || syncRootRevision() !== revision || !isDeepStrictEqual(readLegacyCutoverRoots(), q)) fail()
  return { raw, workspaceSkipped, workspaceDetached, protectedRoots }
}
