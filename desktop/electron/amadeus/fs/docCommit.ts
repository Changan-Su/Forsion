/** Conditional write of a document's bytes (2026-12-19, document plugins phase 2 precondition).
 *
 *  The one channel through which a plugin overwrites an original document. Inside the same per-path write lock that cloud sync
 *  downloads take (withTextWriteLock via withPathLock), in this order:
 *    1. the vault is still the one the caller saw;
 *    2. read the file (missing = null; any other read error rejects — unreadable is never "empty");
 *    3. sha256 must equal `expected` (null = the caller expects no file: exclusive create). Mismatch → `{ ok:false, current }`,
 *       nothing written;
 *    4. an Office lock file of another program (`~$name`, `.~lock.name#`) next to it → `{ ok:false, reason:'open-elsewhere' }`;
 *    5. back up the bytes being replaced (docStore.saveVersion). Backup failure rejects, nothing written;
 *    6. atomic write (temp + fsync + rename; a new file is created exclusively), then read back and compare sha256. A
 *       mismatch reports `verify-failed` with what is on disk now; the host never writes the old bytes back (that would be a
 *       blind write over whoever got in), the replaced version is in the backups.
 *  Programs that don't take our lock (Word, scripts, the Tangu engine's shell) can still slip in between step 3 and the rename;
 *  no host can close that window. Step 4 and the external-change notification are the mitigations.
 *
 *  `commitDocBytes` is exported so other main-process writers (Tangu's document route) can use the same path. */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { IPC, type DocCommitOptions, type DocCommitResult, type DocReadResult } from '@amadeus-shared/ipc'
import type { VaultManager } from './vaultManager'
import { sha256, type DocStore, type DocVersion } from './docStore'

const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

/** Another program holds the document open: Word / Excel / PowerPoint `~$` owner files (Word drops the first one or two
 *  characters of long names), LibreOffice `.~lock.<name>#`. Directory listing failure = unknown → treated as locked (fail closed). */
export async function officeLockHolder(abs: string): Promise<string | null> {
  const dir = path.dirname(abs)
  const name = path.basename(abs).normalize('NFC')
  let names: string[]
  try { names = await fs.readdir(dir) }
  catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    return '(unreadable folder)'
  }
  const lower = name.toLowerCase()
  for (const raw of names) {
    const n = raw.normalize('NFC')
    if (n.startsWith('~$')) {
      const rest = n.slice(2).toLowerCase()
      // Word keeps the name up to 6 characters before the extension, drops 1 at 7 and 2 from 8 on; Excel / PowerPoint keep it.
      const ext = path.extname(lower)
      if (rest.length > ext.length && rest.length >= lower.length - 2 && lower.endsWith(rest)) return raw
    } else if (n.toLowerCase() === `.~lock.${lower}#`) return raw
  }
  return null
}

async function readOrNull(abs: string): Promise<Buffer | null> {
  try { return await fs.readFile(abs) }
  catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw e
  }
}

export interface DocCommitDeps {
  vault: VaultManager
  store: DocStore
  withPathLock: <T>(rel: string, fn: () => Promise<T>) => Promise<T>
  /** Test seam: called after the expected-version check passed, still inside the lock. */
  afterCheck?: () => Promise<void>
  /** Test seam: called after the write, before the read-back. */
  afterWrite?: () => Promise<void>
}

export async function commitDocBytes(deps: DocCommitDeps, rel: string, bytes: Uint8Array, options: DocCommitOptions): Promise<DocCommitResult> {
  const { vault, store } = deps
  if (typeof rel !== 'string' || !rel) throw new TypeError('commitBytes needs a vault-relative path')
  if (!(bytes instanceof Uint8Array)) throw new TypeError('commitBytes expects bytes')
  const expected = options?.expected
  if (expected !== null && !isSha(expected)) throw new TypeError('commitBytes needs expected: the sha256 you read, or null for a new file')
  const root = vault.getRoot()
  if (!root) throw new Error('No vault is open')
  if (options.root !== undefined && options.root !== root) return { ok: false, reason: 'vault-changed', current: null }
  const abs = vault.absPath(rel) // escaping the vault throws
  return deps.withPathLock(rel, async () => {
    if (vault.getRoot() !== root) return { ok: false, reason: 'vault-changed', current: null }
    const before = await readOrNull(abs)
    const current = before ? sha256(before) : null
    if (current !== expected) return { ok: false, reason: 'version-mismatch', current }
    const holder = await officeLockHolder(abs)
    if (holder) return { ok: false, reason: 'open-elsewhere', current, lockFile: holder }
    await deps.afterCheck?.()
    const next = sha256(bytes)
    const docId = await store.idFor(root, rel, { create: true, ...(current ? { sha: current } : {}) })
    if (!docId) throw new Error('Could not assign a document id')
    if (current === next) return { ok: true, version: next, docId, unchanged: true }
    if (before) {
      await store.saveVersion(root, docId, rel, before, current!) // rejects → nothing written
      await vault.writeVaultBytes(rel, bytes)
    } else {
      // Exclusive create: never replaces a file that appeared after the check (EEXIST → mismatch, nothing written).
      const created = await vault.createVaultBytes(rel, bytes)
      if (!created) {
        const now = await readOrNull(abs)
        return { ok: false, reason: 'version-mismatch', current: now ? sha256(now) : null }
      }
    }
    // Read back. A failed read rejects (unknown, not "wrong"); a different result means another writer got in after our
    // rename. Never put bytes back here: that would be a blind write over theirs. The replaced version is in the backups.
    await deps.afterWrite?.()
    const after = await readOrNull(abs)
    const got = after ? sha256(after) : null
    if (got !== next) return { ok: false, reason: 'verify-failed', current: got }
    await store.noteContent(root, rel, next)
    return { ok: true, version: next, docId }
  })
}

export async function readDocBytes(vault: VaultManager, rel: string): Promise<DocReadResult> {
  if (!vault.getRoot()) return { ok: false, reason: 'no-vault' }
  let abs: string
  try { abs = vault.absPath(rel) } catch { return { ok: false, reason: 'unreadable', error: 'Path is outside the vault' } }
  try {
    const bytes = await readOrNull(abs)
    if (!bytes) return { ok: false, reason: 'missing' }
    return { ok: true, bytes, version: sha256(bytes) }
  } catch (e) {
    return { ok: false, reason: 'unreadable', error: (e as Error)?.message ?? String(e) }
  }
}

export interface DocHandlerDeps extends DocCommitDeps {
  handle: (channel: string, fn: (event: unknown, ...args: any[]) => unknown) => void
}

export function registerDocHandlers(deps: DocHandlerDeps): void {
  const { vault, store, handle } = deps
  handle(IPC.docCommit, (_e, rel: string, bytes: Uint8Array, options: DocCommitOptions) =>
    commitDocBytes(deps, rel, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBufferLike), options))
  handle(IPC.docRead, (_e, rel: string) => readDocBytes(vault, rel))
  handle(IPC.docId, async (_e, rel: string): Promise<string | null> => {
    const root = vault.getRoot()
    if (!root) return null
    const r = await readDocBytes(vault, rel)
    if (!r.ok) {
      if (r.reason === 'unreadable') throw new Error(r.error)
      return null
    }
    return store.idFor(root, rel, { create: true, sha: r.version })
  })
  handle(IPC.docVersions, async (_e, rel: string): Promise<DocVersion[]> => {
    const root = vault.getRoot()
    if (!root) return []
    vault.absPath(rel)
    const id = await store.idFor(root, rel)
    return id ? store.listVersions(root, id) : []
  })
  handle(IPC.docReadVersion, async (_e, rel: string, versionId: string): Promise<Uint8Array | null> => {
    const root = vault.getRoot()
    if (!root) return null
    vault.absPath(rel)
    const id = await store.idFor(root, rel)
    return id ? store.readVersion(root, id, versionId) : null
  })
}
