/**
 * Unpacks a plugin package ZIP uploaded to a Unit's management API (POST /api/admin/unit/releases) into an empty folder,
 * which is then staged like a package registered from the command line. Lives beside the other ZIP readers so the Unit
 * build bundles jszip from the desktop dependencies.
 *
 * Refused, before or while writing: anything but a single-disk, non-ZIP64 archive whose end record is really at its end;
 * duplicate entries (jszip would keep only one of them) and names that differ only in case or Unicode form; absolute,
 * `..`, empty or otherwise unusual path segments (checked on the name as stored, not jszip's cleaned-up one); links and
 * other special files; more entries or more expanded bytes than the limits. manifest.json must be at the root.
 */
import JSZip from 'jszip'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export class PackageArchiveError extends Error {}
export interface PackageArchiveLimits { bytes: number; entries: number }
export const PACKAGE_ARCHIVE_LIMITS: PackageArchiveLimits = { bytes: 1024 ** 3, entries: 60_000 }

const EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06])
const FILE_TYPE = 0o170000, REGULAR = 0o100000, DIRECTORY = 0o040000
// Plain names only: no control characters, separators of another platform, drive or stream markers, or wildcards.
const SEGMENT = /^[^\u0000-\u001f\u007f\\/:*?"<>|]+$/

/** Deeper than any real package; bounds the work a crafted archive can ask for per entry. */
const MAX_DEPTH = 128

function checkedPath(name: string): string[] {
  const path = name.endsWith('/') ? name.slice(0, -1) : name
  if (!path || path.length > 1024 || path.startsWith('/')) throw new PackageArchiveError(`Unsafe path in archive: ${JSON.stringify(name.slice(0, 200))}`)
  const segments = path.split('/')
  if (segments.length > MAX_DEPTH) throw new PackageArchiveError(`Path is nested too deeply: ${JSON.stringify(name.slice(0, 200))}`)
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !SEGMENT.test(segment) || Buffer.byteLength(segment) > 255) {
      throw new PackageArchiveError(`Unsafe path in archive: ${JSON.stringify(name.slice(0, 200))}`)
    }
  }
  return segments
}

/** Extracts `file` into `destination`, which must not exist yet or be empty. Returns the number of files written. */
export async function extractPackageZip(file: string, destination: string, limits: PackageArchiveLimits = PACKAGE_ARCHIVE_LIMITS): Promise<number> {
  const source = await readFile(file)
  // The end record must close the archive (its comment runs to the last byte); jszip itself tolerates trailing data.
  const end = source.lastIndexOf(EOCD)
  if (end < 0 || end + 22 > source.length || end + 22 + source.readUInt16LE(end + 20) !== source.length) throw new PackageArchiveError('Not a ZIP archive')
  if (source.readUInt16LE(end + 4) || source.readUInt16LE(end + 6)) throw new PackageArchiveError('Multi-part archives are not supported')
  const count = source.readUInt16LE(end + 10)
  if (count === 0xffff || source.readUInt32LE(end + 12) === 0xffffffff || source.readUInt32LE(end + 16) === 0xffffffff) {
    throw new PackageArchiveError('ZIP64 archives are not supported')
  }
  if (count !== source.readUInt16LE(end + 8)) throw new PackageArchiveError('Invalid archive entry count')
  if (!count) throw new PackageArchiveError('The archive is empty')
  if (count > limits.entries) throw new PackageArchiveError(`The archive has more than ${limits.entries} entries`)
  let zip: JSZip
  try { zip = await JSZip.loadAsync(source, { createFolders: false }) } catch { throw new PackageArchiveError('The archive could not be read') }
  const entries = Object.values(zip.files)
  // jszip keeps one entry per name: fewer entries than records means a name was repeated.
  if (entries.length !== count) throw new PackageArchiveError('The archive repeats an entry')
  // Every path, and every folder on the way to it, has one spelling and one kind, or a case-insensitive disk would merge them.
  // Kept as a tree of segments (no per-prefix strings); folders implied by entries count against the cap with the entries.
  type PathNode = { spelled: string; file: boolean; children: Map<string, PathNode> }
  const tree: PathNode = { spelled: '', file: false, children: new Map() }
  let nodes = 0
  const plan: Array<{ entry: JSZip.JSZipObject; path: string; executable: boolean }> = []
  let manifest = false
  for (const entry of entries) {
    const stored = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name
    if (stored !== entry.name) throw new PackageArchiveError(`Unsafe path in archive: ${JSON.stringify(stored.slice(0, 200))}`)
    const segments = checkedPath(entry.name)
    const mode = Number(entry.unixPermissions || 0), type = mode & FILE_TYPE
    if (type && type !== (entry.dir ? DIRECTORY : REGULAR)) throw new PackageArchiveError(`Links and special files are not allowed: ${JSON.stringify(entry.name.slice(0, 200))}`)
    let node = tree
    for (let i = 0; i < segments.length; i++) {
      const spelled = segments[i], folded = spelled.normalize('NFC').toLowerCase()
      const file = i === segments.length - 1 && !entry.dir
      const known = node.children.get(folded)
      if (!known) {
        if (++nodes > limits.entries * 2) throw new PackageArchiveError(`The archive has more than ${limits.entries * 2} files and folders`)
        const created: PathNode = { spelled, file, children: new Map() }
        node.children.set(folded, created); node = created; continue
      }
      if (known.spelled !== spelled) throw new PackageArchiveError(`The archive has names that differ only in case or form: ${JSON.stringify(entry.name.slice(0, 200))}`)
      if (known.file || file) throw new PackageArchiveError(`The archive repeats a path: ${JSON.stringify(entry.name.slice(0, 200))}`)
      node = known
    }
    const path = segments.join('/')
    if (path === 'manifest.json' && !entry.dir) manifest = true
    if (!entry.dir) plan.push({ entry, path, executable: (mode & 0o111) !== 0 })
  }
  if (!manifest) throw new PackageArchiveError('manifest.json must be at the root of the archive')
  await mkdir(destination, { recursive: true, mode: 0o700 })
  for (const entry of entries) if (entry.dir) await mkdir(join(destination, ...checkedPath(entry.name)), { recursive: true, mode: 0o755 })
  let total = 0
  for (const { entry, path, executable } of plan) {
    const target = join(destination, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true, mode: 0o755 })
    try {
      await writeEntry(entry, target, executable ? 0o755 : 0o644, (bytes) => {
        total += bytes
        if (total > limits.bytes) throw new PackageArchiveError(`The archive expands to more than ${limits.bytes} bytes`)
      })
    } catch (error) {
      if (error instanceof PackageArchiveError) throw error
      throw new PackageArchiveError(`The archive could not be unpacked: ${JSON.stringify(path.slice(0, 200))}`)
    }
  }
  return plan.length
}

/** Inflates one entry chunk by chunk into a new file, so a small archive cannot expand in memory. jszip's own stream helper,
 *  not nodeStream(): that one needs `require('readable-stream')`, which an ESM bundle (the Unit) cannot load. */
function writeEntry(entry: JSZip.JSZipObject, target: string, mode: number, count: (bytes: number) => void): Promise<void> {
  const out = createWriteStream(target, { flags: 'wx', mode })
  const chunks = (entry as unknown as { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array')
  return new Promise<void>((resolve, reject) => {
    let failed = false
    const fail = (error: unknown) => {
      if (failed) return
      failed = true
      chunks.pause(); out.destroy(); reject(error)
    }
    out.on('error', fail)
    chunks.on('data', (chunk) => {
      if (failed) return
      try { count(chunk.length) } catch (error) { fail(error); return }
      if (!out.write(chunk)) { chunks.pause(); out.once('drain', () => { if (!failed) chunks.resume() }) }
    })
    chunks.on('error', fail)
    chunks.on('end', () => {
      if (failed) return
      out.once('close', () => { if (!failed) resolve() })
      out.end()
    })
    chunks.resume()
  })
}
