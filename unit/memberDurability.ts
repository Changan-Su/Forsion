import { open, rename, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/** The guard runs after the flush so revocation during a slow write still blocks the rename.
 * Success means the rename completed. The caller handles directory sync and its failures.
 * On failure we only try to remove a temp file we created. */
export async function replaceWithSyncedFile(temp: string, file: string, data: string, guard?: () => Promise<void>) {
  const handle = await open(temp, 'wx', 0o600)
  try {
    try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
    if (guard) await guard()
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

// Persist file contents before the receipt, then persist each new directory entry.
// Node cannot open directory handles on Windows.
export async function syncMemberEntry(file: string, root: string, contents = false) {
  if (contents) {
    const handle = await open(file, 'r+')
    try { await handle.sync() } finally { await handle.close() }
  }
  if (process.platform === 'win32') return
  const stop = resolve(root)
  for (let parent = dirname(resolve(file)); ; parent = dirname(parent)) {
    const dir = await open(parent, 'r')
    try { await dir.sync() } finally { await dir.close() }
    if (parent === stop) break
    if (parent === dirname(parent)) throw Error('Unknown member storage root')
  }
}
