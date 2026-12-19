/** Document identity and pre-write backups for files plugins write back in place (Office documents, 2026-12-19).
 *
 *  Both live **outside the vault** under `<root>/<vault key>/` (root = `tanguDataDir()/doc-store`), so the vault itself never gains
 *  hidden files and nothing here syncs to other devices. Vault key = hash of the vault root's absolute path, same as pageHistory.
 *
 *  ## Identity (`ids.json`)
 *  A document id is a random opaque string bound to a vault-relative path in a host-side table. It is NOT the inode (the host's
 *  own atomic save and Word's safe-save both replace the inode on every save) and it is NOT written into the file (a copy would
 *  inherit it). The table follows:
 *   - every in-app rename / move (VaultManager move listener, files and whole folders);
 *   - external renames (Finder, scripts) only on an unambiguous content match: the added file's sha256 equals exactly one known
 *     document whose recorded path no longer exists on disk. Anything ambiguous gets a fresh id; we never guess.
 *  Copies don't inherit (the original path still exists). A different file later created under the same name doesn't inherit
 *  either when the app saw the delete (the entry is marked gone; a gone entry is revived for the same path only on a content match
 *  or when the path reappears within REVIVE_MS, which is how a delete-and-rename save looks).
 *  Known limit: changes made while the app is closed are invisible; on next launch a path keeps the id it had.
 *
 *  ## Versions (`versions/<doc id>/`)
 *  Before the host overwrites a document through the conditional write it stores the bytes being replaced. Policy (decided here,
 *  conservative): newest VERSIONS_MAX_PER_DOC per document, plus a per-document byte budget of VERSIONS_MAX_BYTES_PER_DOC that never
 *  removes the newest VERSIONS_MIN_KEEP; no time-based expiry; a version identical to the newest stored one is not stored twice.
 *  Versions are keyed by document id, so they follow renames. A failed backup makes the write fail (the caller aborts).
 *  On-disk order is an invariant: add = version file first, then index; prune = index first, then delete files.
 *
 *  Read failure ≠ empty: an unreadable table rejects (callers fail closed). A table that reads but does not parse is moved aside
 *  (`ids.json.corrupt-<ms>`, kept, never overwritten) and a new one starts; ids issued before are lost, document bytes are not. */
import { createReadStream, promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import type { DocVersionEntry } from '@amadeus-shared/ipc'
import { writeFileDurable } from './renameAtomic'

export const VERSIONS_MAX_PER_DOC = 20
export const VERSIONS_MAX_BYTES_PER_DOC = 1024 * 1024 * 1024
export const VERSIONS_MIN_KEEP = 3
/** Gone entries older than this are forgotten (long enough to cover the trash and a later restore). */
export const GONE_TTL_MS = 90 * 24 * 3600_000
/** A path deleted and re-created within this window is treated as one document (delete-then-rename saves). */
export const REVIVE_MS = 3_000

/** A stored backup; same shape as the IPC type. */
export type DocVersion = DocVersionEntry

interface IdEntry { id: string; path: string; sha?: string; goneAt?: number }
interface IdTable { v: 1; docs: IdEntry[] }
interface VersionIndex { v: 1; entries: DocVersion[] }

export interface DocStoreOptions {
  /** Store root; a function because tanguDataDir() must be evaluated after dev mode is set. */
  root: () => string
  now?: () => number
  log?: (msg: string) => void
  platform?: NodeJS.Platform
  maxPerDoc?: number
  maxBytesPerDoc?: number
  /** Whether a vault-relative path exists right now (external-rename matching). */
  exists: (vaultRoot: string, rel: string) => Promise<boolean>
}

export interface DocStore {
  /** The id of the document at `rel`; `create` issues one when there is none. `sha` (if known) is recorded for rename matching. */
  idFor(vaultRoot: string, rel: string, opts?: { create?: boolean; sha?: string }): Promise<string | null>
  /** Record the content hash after a committed write (so a later external rename can be matched). */
  noteContent(vaultRoot: string, rel: string, sha: string): Promise<void>
  /** In-app move of a file or folder. */
  moved(vaultRoot: string, from: string, to: string): Promise<void>
  /** A path disappeared (external or in-app delete, trash). */
  removed(vaultRoot: string, rel: string): Promise<void>
  /** A path appeared outside our writes; `sha` = its content hash. Rebinds an id only on an unambiguous match. */
  added(vaultRoot: string, rel: string, sha: string): Promise<void>
  /** Store the bytes about to be overwritten. Rejects on failure: the caller must not overwrite. */
  saveVersion(vaultRoot: string, docId: string, rel: string, bytes: Uint8Array, sha: string): Promise<void>
  /** Newest first. */
  listVersions(vaultRoot: string, docId: string): Promise<DocVersion[]>
  readVersion(vaultRoot: string, docId: string, versionId: string): Promise<Uint8Array | null>
  /** Cheap pre-check before hashing a file: `live` = the path has an id, `none` = the table is empty (nothing to match),
   *  `other` = ids exist, none on this path. */
  status(vaultRoot: string, rel: string): Promise<'live' | 'none' | 'other'>
  /** Wait for queued table writes (tests). */
  settle(): Promise<void>
}

const hash = (s: string | Uint8Array, algo = 'sha256'): string => createHash(algo).update(s).digest('hex')
export const sha256 = (bytes: Uint8Array): string => hash(bytes)
/** Streamed sha256 of a file (large documents stay out of memory). */
export function sha256File(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(abs).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')))
  })
}
const isDocId = (s: unknown): s is string => typeof s === 'string' && /^d-[0-9a-f-]{36}$/.test(s)
const isVersionId = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-z]+-[0-9a-f]{12}$/.test(s)

async function blobMatches(file: string, sha: string): Promise<boolean> {
  try { return sha256(await fs.readFile(file)) === sha } catch { return false }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await writeFileDurable(file, `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, JSON.stringify(value))
}

export function createDocStore(opts: DocStoreOptions): DocStore {
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((m: string) => console.warn(`[amadeus] doc-store: ${m}`))
  const win = (opts.platform ?? process.platform) === 'win32'
  const maxPerDoc = Math.max(1, opts.maxPerDoc ?? VERSIONS_MAX_PER_DOC)
  const maxBytes = opts.maxBytesPerDoc ?? VERSIONS_MAX_BYTES_PER_DOC
  /** Path key: `/` separators on Windows only (on POSIX `\` is a legal file-name character), NFC (macOS may hand back NFD). */
  const key = (rel: string): string => (win ? rel.replace(/\\/g, '/') : rel).replace(/^\/+/, '').normalize('NFC')
  const vaultDir = (vaultRoot: string): string => path.join(opts.root(), hash(path.resolve(vaultRoot), 'sha1').slice(0, 16))
  const tableFile = (vaultRoot: string): string => path.join(vaultDir(vaultRoot), 'ids.json')
  const versionDir = (vaultRoot: string, docId: string): string => {
    if (!isDocId(docId)) throw new Error('Invalid document id')
    return path.join(vaultDir(vaultRoot), 'versions', docId)
  }

  // One queue for every mutation of the store (tables and version indexes): no interleaving read-modify-write.
  let chain: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  async function readTable(vaultRoot: string): Promise<IdTable> {
    const file = tableFile(vaultRoot)
    let raw: string
    try { raw = await fs.readFile(file, 'utf8') }
    catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { v: 1, docs: [] }
      throw e // unreadable ≠ empty
    }
    try {
      const j = JSON.parse(raw) as Partial<IdTable>
      if (!Array.isArray(j.docs)) throw new Error('bad shape')
      const docs = j.docs.filter((d): d is IdEntry => !!d && isDocId(d.id) && typeof d.path === 'string'
        && (d.sha === undefined || typeof d.sha === 'string') && (d.goneAt === undefined || Number.isFinite(d.goneAt)))
      return { v: 1, docs }
    } catch (e) {
      const aside = `${file}.corrupt-${now()}`
      await fs.rename(file, aside) // if this fails we reject: never overwrite a table we could not parse
      log(`ids.json did not parse (${(e as Error)?.message}); kept as ${path.basename(aside)}, starting a new table`)
      return { v: 1, docs: [] }
    }
  }
  const writeTable = (vaultRoot: string, t: IdTable): Promise<void> => {
    const cutoff = now() - GONE_TTL_MS
    return writeJson(tableFile(vaultRoot), { v: 1, docs: t.docs.filter((d) => d.goneAt === undefined || d.goneAt > cutoff) })
  }
  const live = (t: IdTable, k: string): IdEntry | undefined => t.docs.find((d) => d.goneAt === undefined && key(d.path) === k)

  async function readVersions(dir: string): Promise<VersionIndex> {
    let raw: string
    try { raw = await fs.readFile(path.join(dir, 'index.json'), 'utf8') }
    catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { v: 1, entries: [] }
      throw e
    }
    const j = JSON.parse(raw) as Partial<VersionIndex> // a corrupt index rejects: saveVersion then fails and the write is refused
    if (!Array.isArray(j.entries)) throw new Error('Version index has a bad shape')
    return { v: 1, entries: j.entries.filter((x) => !!x && isVersionId(x.id) && Number.isFinite(x.at) && Number.isFinite(x.size)) }
  }

  return {
    idFor: (vaultRoot, rel, o) => enqueue(async () => {
      const k = key(rel)
      const t = await readTable(vaultRoot)
      const hit = live(t, k)
      if (hit) {
        if (o?.sha && hit.sha !== o.sha) { hit.sha = o.sha; await writeTable(vaultRoot, t) }
        return hit.id
      }
      if (!o?.create) return null
      const entry: IdEntry = { id: `d-${randomUUID()}`, path: k, ...(o.sha ? { sha: o.sha } : {}) }
      t.docs.push(entry)
      await writeTable(vaultRoot, t)
      return entry.id
    }),

    noteContent: (vaultRoot, rel, sha) => enqueue(async () => {
      const t = await readTable(vaultRoot)
      const hit = live(t, key(rel))
      if (hit && hit.sha !== sha) { hit.sha = sha; await writeTable(vaultRoot, t) }
    }),

    moved: (vaultRoot, from, to) => enqueue(async () => {
      const f = key(from), dst = key(to)
      const t = await readTable(vaultRoot)
      let changed = false
      for (const d of t.docs) {
        // Only live ids move. A deleted document under a moved folder stays gone (a new file at its new path is not it).
        if (d.goneAt !== undefined) continue
        const p = key(d.path)
        const next = p === f ? dst : p.startsWith(`${f}/`) ? `${dst}${p.slice(f.length)}` : null
        if (next === null) continue
        // A stale live entry already sitting on the target loses its binding (the move refuses real collisions).
        for (const other of t.docs) if (other !== d && other.goneAt === undefined && key(other.path) === next) other.goneAt = now()
        d.path = next
        changed = true
      }
      if (changed) await writeTable(vaultRoot, t)
    }),

    removed: (vaultRoot, rel) => enqueue(async () => {
      const k = key(rel)
      const t = await readTable(vaultRoot)
      let changed = false
      for (const d of t.docs) {
        const p = key(d.path)
        if (d.goneAt === undefined && (p === k || p.startsWith(`${k}/`))) { d.goneAt = now(); changed = true }
      }
      if (changed) await writeTable(vaultRoot, t)
    }),

    added: (vaultRoot, rel, sha) => enqueue(async () => {
      const k = key(rel)
      const t = await readTable(vaultRoot)
      if (live(t, k)) return
      // Same path back within REVIVE_MS, or same path with the same content: the same document.
      const samePath = t.docs.filter((d) => d.goneAt !== undefined && key(d.path) === k)
        .sort((a, b) => (b.goneAt ?? 0) - (a.goneAt ?? 0))[0]
      if (samePath && (now() - (samePath.goneAt ?? 0) <= REVIVE_MS || samePath.sha === sha)) {
        delete samePath.goneAt
        samePath.sha = sha
        await writeTable(vaultRoot, t)
        return
      }
      // External rename: exactly one known document with this content whose recorded path is gone from disk.
      const candidates: IdEntry[] = []
      for (const d of t.docs) {
        if (d.sha !== sha || key(d.path) === k) continue
        if (d.goneAt !== undefined || !(await opts.exists(vaultRoot, d.path))) candidates.push(d)
      }
      if (candidates.length !== 1) return
      const d = candidates[0]
      d.path = k
      delete d.goneAt
      await writeTable(vaultRoot, t)
    }),

    saveVersion: (vaultRoot, docId, rel, bytes, sha) => enqueue(async () => {
      const dir = versionDir(vaultRoot, docId)
      const idx = await readVersions(dir)
      // Identical bytes already kept — only if the stored blob is really there and intact (an index row is not a backup).
      const sorted = [...idx.entries].sort((a, b) => b.at - a.at)
      if (sorted[0]?.version === sha && await blobMatches(path.join(dir, `${sorted[0].id}.bin`), sha)) return
      const at = Math.max(now(), (sorted[0]?.at ?? 0) + 1) // the new backup is always the newest, whatever the clock says
      let id = `${at.toString(36)}-${sha.slice(0, 12)}`
      for (let n = 1; idx.entries.some((e) => e.id === id); n++) id = `${(at + n).toString(36)}-${sha.slice(0, 12)}`
      await fs.mkdir(dir, { recursive: true })
      const file = path.join(dir, `${id}.bin`)
      await writeFileDurable(file, `${file}.tmp-${process.pid}-${Date.now()}`, bytes)
      const fresh: DocVersion = { id, version: sha, size: bytes.byteLength, at, path: key(rel) }
      const entries = [fresh, ...sorted]
      // Keep the new one always; then the newest up to maxPerDoc; drop the oldest beyond the byte budget, never below
      // VERSIONS_MIN_KEEP.
      const keep: DocVersion[] = []
      let total = 0
      for (const e of entries) {
        if (keep.length >= maxPerDoc) break
        if (keep.length >= VERSIONS_MIN_KEEP && total + e.size > maxBytes) break
        keep.push(e)
        total += e.size
      }
      await writeJson(path.join(dir, 'index.json'), { v: 1, entries: keep })
      const kept = new Set(keep.map((e) => e.id))
      for (const e of entries) {
        if (!kept.has(e.id)) await fs.unlink(path.join(dir, `${e.id}.bin`)).catch((err) => log(`could not remove pruned version ${e.id}: ${err?.message}`))
      }
    }),

    listVersions: async (vaultRoot, docId) => {
      await chain
      return (await readVersions(versionDir(vaultRoot, docId))).entries.sort((a, b) => b.at - a.at)
    },

    readVersion: async (vaultRoot, docId, versionId) => {
      if (!isVersionId(versionId)) return null
      await chain
      const dir = versionDir(vaultRoot, docId)
      const idx = await readVersions(dir)
      const entry = idx.entries.find((e) => e.id === versionId)
      if (!entry) return null
      let bytes: Buffer
      try { bytes = await fs.readFile(path.join(dir, `${versionId}.bin`)) }
      catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw e
      }
      // Damaged backups are not handed out as if they were the document.
      if (entry.version && sha256(bytes) !== entry.version) throw new Error('This backup is damaged')
      return bytes
    },

    status: (vaultRoot, rel) => enqueue(async () => {
      const t = await readTable(vaultRoot)
      return live(t, key(rel)) ? 'live' : t.docs.length ? 'other' : 'none'
    }),

    settle: async () => { await chain },
  }
}
