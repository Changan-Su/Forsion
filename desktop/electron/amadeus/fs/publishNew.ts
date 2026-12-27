import { constants, promises as fs } from 'node:fs'

/** What `link` reports on a volume without hard links (exFAT / FAT32, some network shares). Windows turns the refusal of
 *  exFAT into EISDIR; the source is always a file we just wrote, so that code cannot mean a real directory here. */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EISDIR'])
export const hardLinksUnsupported = (error: unknown): boolean => NO_HARD_LINKS.has((error as NodeJS.ErrnoException)?.code ?? '')

/** Give a finished temporary file its final name, never over an existing file: that throws EEXIST and leaves the file as it is.
 *  Returns false when the volume has no hard links and the content was copied, so the new file has an identity of its own.
 *  The copy is exclusive too, but not atomic: a crash in the middle can leave a partial new file. The caller removes `tmp`. */
export async function publishNew(tmp: string, dest: string): Promise<boolean> {
  try { await fs.link(tmp, dest); return true }
  catch (error) { if (!hardLinksUnsupported(error)) throw error }
  await fs.copyFile(tmp, dest, constants.COPYFILE_EXCL)
  const handle = await fs.open(dest, 'r+')
  try { await handle.sync() } finally { await handle.close() }
  return false
}
