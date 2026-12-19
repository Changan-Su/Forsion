// Office documents (.docx / .xlsx / .pptx) changed by another program reach ctx.app.watchFile (2026-12-19), with the real
// chokidar: in-place writes and Word / Excel style "temp file + rename over" saves are both reported, without the host reading
// the file. Add / unlink of those suffixes also reach the document-id hook (Finder renames).
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { VaultManager } from './vaultManager'
import { VaultWatcher } from './watcher'

let watcher: VaultWatcher | null = null
afterEach(async () => { await watcher?.close(); watcher = null })

const until = async (cond: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for watcher event')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('watcher: Office documents', () => {
  it('reports in-place and rename-over saves, and add / unlink for renames', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'amx-office-watch-')))
    await fs.writeFile(path.join(root, 'a.docx'), 'v1')
    const vault = new VaultManager()
    vault.setRoot(root)
    const changed: string[] = []
    const entries: string[] = []
    watcher = new VaultWatcher(vault, () => {}, () => {}, undefined, (p) => changed.push(p), undefined, (p, kind) => entries.push(`${kind}:${p}`))
    watcher.start(root)
    await watcher.ready()

    await fs.writeFile(path.join(root, 'a.docx'), 'v2')
    await until(() => changed.length >= 1)
    expect(changed).toContain('a.docx')

    changed.length = 0
    await fs.writeFile(path.join(root, '~WRL0001.tmp'), 'v3')
    await fs.rename(path.join(root, '~WRL0001.tmp'), path.join(root, 'a.docx'))
    await until(() => changed.includes('a.docx'))

    await fs.rename(path.join(root, 'a.docx'), path.join(root, 'b.docx'))
    await until(() => entries.includes('add:b.docx') && entries.includes('unlink:a.docx'))
  })
})
