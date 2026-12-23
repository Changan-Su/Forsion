import { open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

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
