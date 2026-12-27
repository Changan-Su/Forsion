/** External PDF access for file views. The source is read-only; writes can only
 * create its hidden annotation sidecar (or a timestamped recovery copy). */
import { constants, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { checkedExternalPath } from './externalFile'

async function paths(pdf: string): Promise<{ pdf: string; sidecar: string }> {
  const p = await checkedExternalPath(pdf, ['.pdf'], 'PDF')
  return { pdf: p.real, sidecar: path.join(p.dir, `.${path.basename(pdf)}.annot.json`) }
}

export async function readExternalPdf(pdf: string, annotations = false): Promise<Uint8Array | null> {
  const p = await paths(pdf)
  const target = annotations ? p.sidecar : p.pdf
  let f: FileHandle | undefined
  try {
    // Windows has no O_NOFOLLOW: refuse a symlinked sidecar by lstat, then make sure the handle we opened is that same
    // file (BigInt ids: 64-bit file ids don't fit a number). An annotation save renames a new file over the sidecar, so a
    // mismatch is retried a couple of times before it counts as an error.
    for (let attempt = 0; ; attempt++) {
      const link = constants.O_NOFOLLOW === undefined ? await fs.lstat(target, { bigint: true }) : null
      if (link && (link.isSymbolicLink() || !link.isFile())) throw new Error('Expected a regular file')
      f = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const st = await f.stat({ bigint: true })
      if (!st.isFile()) throw new Error('Expected a regular file')
      if (!link || (st.dev === link.dev && st.ino === link.ino)) break
      await f.close(); f = undefined
      if (attempt >= 2) throw new Error('File changed while opening')
    }
    if (!f) throw new Error('Expected a regular file')
    return new Uint8Array(await f.readFile())
  } catch (e) {
    if (annotations && (e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  } finally { await f?.close() }
}

export async function writeExternalPdfAnnotations(pdf: string, bytes: Uint8Array, backup?: number): Promise<void> {
  const p = await paths(pdf)
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected bytes')
  if (backup !== undefined && (!Number.isSafeInteger(backup) || backup <= 0)) throw new Error('Invalid recovery timestamp')
  const dest = backup === undefined ? p.sidecar : `${p.sidecar}.broken-${backup}`
  const st = await fs.lstat(dest).catch((e) => { if (e.code !== 'ENOENT') throw e; return null })
  if (st && (!st.isFile() || st.isSymbolicLink())) throw new Error('Expected a regular sidecar')
  const tmp = `${dest}.tmp-${randomUUID()}`
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx' })
    await fs.rename(tmp, dest)
  } finally { await fs.unlink(tmp).catch(() => {}) }
}

/** Destination is chosen in the native save dialog. The original remains read-only. */
export async function exportExternalPdfCopy(pdf: string, dest: string, bytes: Uint8Array): Promise<void> {
  const source = await paths(pdf)
  const target = await fs.realpath(dest).catch((e) => { if (e.code !== 'ENOENT') throw e; return path.resolve(dest) })
  const original = await fs.stat(source.pdf)
  const existing = await fs.stat(target).catch((e) => { if (e.code !== 'ENOENT') throw e; return null })
  if (target === source.pdf || (existing && existing.dev === original.dev && existing.ino === original.ino)) throw new Error('Cannot overwrite the source PDF')
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected bytes')
  const tmp = `${dest}.tmp-${randomUUID()}`
  try { await fs.writeFile(tmp, bytes, { flag: 'wx' }); await fs.rename(tmp, dest) }
  finally { await fs.unlink(tmp).catch(() => {}) }
}
