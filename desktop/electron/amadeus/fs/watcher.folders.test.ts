// Folders inside a watched vault, with the real chokidar. On Windows a watcher that holds a handle on every folder blocks renaming
// a folder that has subfolders (EPERM), so the rename itself is part of what this checks.
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { VaultManager } from './vaultManager'
import { VaultWatcher } from './watcher'

let watcher: VaultWatcher | null = null
let root = ''
afterEach(async () => {
  await watcher?.close()
  watcher = null
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

async function watch(files: string[]): Promise<Set<string>> {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'amx-folder-watch-')))
  for (const f of files) {
    await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true })
    await fs.writeFile(path.join(root, f), 'v1')
  }
  const vault = new VaultManager()
  vault.setRoot(root)
  const seen = new Set<string>()
  watcher = new VaultWatcher(vault, () => {}, () => {}, undefined, (p) => seen.add(p), undefined, (p, kind) => seen.add(`${kind}:${p}`))
  watcher.start(root)
  await watcher.ready()
  return seen
}

describe('watcher: folders', () => {
  it('a folder with subfolders can be renamed and removed while it is watched', async () => {
    const seen = await watch(['A/B/C/n.docx'])
    await fs.rename(path.join(root, 'A/B'), path.join(root, 'A/B2'))
    await expect.poll(() => [...seen], { timeout: 4000 }).toEqual(expect.arrayContaining(['add:A/B2/C/n.docx', 'unlink:A/B/C/n.docx']))
    await fs.rm(path.join(root, 'A'), { recursive: true })
    await expect.poll(() => [...seen], { timeout: 4000 }).toContain('unlink:A/B2/C/n.docx')
    expect(await fs.readdir(root)).toEqual([])

    seen.clear()
    await fs.mkdir(path.join(root, 'A/B2/C'), { recursive: true })
    const recreated = path.join(root, 'A/B2/C/n.docx')
    await fs.writeFile(recreated, 'new')
    await expect.poll(() => [...seen], { timeout: 4000 }).toContain('add:A/B2/C/n.docx')

    seen.clear()
    await fs.writeFile(recreated, 'edited')
    await expect.poll(() => [...seen], { timeout: 4000 }).toContain('A/B2/C/n.docx')
  })

  it('reports files up to 12 folders deep', async () => {
    const at = (n: number) => `${Array.from({ length: n }, (_, i) => `d${i}`).join('/')}/x.json`
    const seen = await watch([at(12), at(13)])
    await fs.writeFile(path.join(root, at(13)), 'v2')
    await fs.writeFile(path.join(root, at(12)), 'v2')
    await expect.poll(() => [...seen], { timeout: 4000 }).toContain(at(12))
    expect([...seen]).not.toContain(at(13))
  })
})
