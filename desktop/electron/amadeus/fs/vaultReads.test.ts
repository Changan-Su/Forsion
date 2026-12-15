import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { VaultIndex } from './vaultIndex'
import { VaultManager } from './vaultManager'
import { vaultRel } from './vaultRel'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

async function fixture(files: Record<string, string>) {
  const root = await fs.mkdtemp(join(tmpdir(), 'vault-reads-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    await fs.mkdir(dirname(join(root, path)), { recursive: true })
    await fs.writeFile(join(root, path), text)
  }
  const vault = new VaultManager()
  vault.setRoot(root)
  return { root, vault, index: new VaultIndex(vault) }
}

it('tree listing reads each directory once and partitions plugin files, drawings and empty folders', async () => {
  const { root, vault, index } = await fixture({
    'Root.md': 'root', 'Root.fd/子/Note.md': '[[Root]]', 'Root.fd/test.mindmap.md': 'data',
    'x.excalidraw.md': 'drawing', 'node_modules/hidden.md': '', '.trash/old.md': '', 'photo.png': '',
  })
  await fs.mkdir(join(root, '空'))
  vault.setPluginFileExtensions(['.mindmap.md'])
  const reads = vi.spyOn(fs, 'readdir')
  const tree = await vault.listPageTree()
  expect(reads).toHaveBeenCalledTimes(4)
  expect(tree).toEqual({ pages: ['Root.fd/子/Note.md', 'Root.md'], folders: ['Root.fd', 'Root.fd/子', '空'] })
  await index.build()
  expect(index.backlinks('Root.md').map(b => b.path)).toEqual(['Root.fd/子/Note.md'])
  expect(await vault.listFiles()).toEqual(['Root.fd/test.mindmap.md', 'photo.png', 'x.excalidraw.md'])
  expect(await vault.listPages()).toEqual(tree.pages)
  expect(await vault.listFolders()).toEqual(tree.folders)
  reads.mockRejectedValueOnce(new Error('unreadable'))
  await expect(vault.listFiles(true)).rejects.toThrow('unreadable')
})

it('rechecks deep attachments, unchanged notes and metadata removed from an otherwise identical body', async () => {
  const { root, vault, index } = await fixture({
    'one.md': '---\nicon: 🌱\nrelated: "[[two]]"\n---\n![[pic.png]]',
    'two.md': 'two', 'pic.png': '',
  })
  await index.build()
  expect(index.backlinks('two.md')).toHaveLength(1)
  expect(await index.exclusiveAssets('one.md')).toEqual(['pic.png'])
  await vault.listPageTree()
  const dir = join(root, 'd/'.repeat(14))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(join(dir, 'new.md'), '![[pic.png]]')
  await fs.writeFile(join(root, 'one.md'), '![[pic.png]]')
  await index.build()
  expect(index.pageIcons()).toEqual({})
  expect(index.backlinks('two.md')).toEqual([])
  expect(await index.exclusiveAssets('one.md')).toEqual([])
  expect(index.search('two')[0].path).toBe('two.md')
})

it('a single sync preview walks bare names once in DFS order, then rechecks the next preview', async () => {
  const { root, vault, index } = await fixture({
    'seed.md': '![[P.png]] ![[q.png]] ![[missing.png]] ![[./z/p.png]] ![](x/q.png)',
    'a/deep/p.png': '', 'z/p.png': '', 'x/q.png': '', '.hidden/q.png': '', 'node_modules/p.png': '',
  })
  await index.build()
  const first = await vault.resolveAttachment('seed.md', 'p.png')
  expect(first).not.toBeNull()
  const reads = vi.spyOn(fs, 'readdir')
  const result = await index.relatedClosure('seed.md', 'page')
  expect(reads).toHaveBeenCalledTimes(5)
  const picked = vaultRel(relative(root, first!))
  expect(result.files).toEqual([...new Set([picked, 'x/q.png', 'z/p.png'])].sort())
  await fs.rm(first!)
  await fs.writeFile(join(root, 'missing.png'), '')
  const next = await index.relatedClosure('seed.md', 'page')
  expect(next.files).toContain('missing.png')
  expect(next.files).not.toContain(picked)
})

it('backlinks keep source order, deduplicate spellings and read current excerpts after an edit', async () => {
  const { root, index } = await fixture({
    'a/Host.md': 'first [[T]] [[/T.md]]', 'b/Host.md': 'second [[T]]', 'T.md': '', 'Other.md': '',
  })
  await index.build()
  expect(index.backlinks('T.md').map(b => b.path)).toEqual(['a/Host.md', 'b/Host.md'])
  await fs.writeFile(join(root, 'a/Host.md'), 'changed [[T]] [[/T.md]]')
  await index.update('a/Host.md')
  expect(index.backlinks('T.md')[0].snippet).toContain('changed')
  await fs.writeFile(join(root, 'a/Host.md'), 'now [[Other]]')
  await index.update('a/Host.md')
  expect(index.backlinks('T.md').map(b => b.path)).toEqual(['b/Host.md'])
  expect(index.backlinks('Other.md').map(b => b.path)).toEqual(['a/Host.md'])
  await fs.writeFile(join(root, 'b/T.md'), '')
  await index.update('b/T.md')
  expect(index.backlinks('T.md')).toEqual([])
  expect(index.backlinks('b/T.md').map(b => b.path)).toEqual(['b/Host.md'])
  index.remove('b/T.md')
  expect(index.backlinks('T.md').map(b => b.path)).toEqual(['b/Host.md'])
})

it('retries only missing bare matches if the first duplicate disappears during the preview', async () => {
  const { root, vault, index } = await fixture({ 'seed.md': '![[p.png]] ![[q.png]]', 'a/p.png': '', 'b/p.png': '', 'q.png': '' })
  await index.build()
  const original = vault.resolveBareAttachments.bind(vault)
  const lookups = vi.spyOn(vault, 'resolveBareAttachments').mockImplementationOnce(async keys => {
    const found = await original(keys)
    await fs.rm(found.find(p => p.endsWith('p.png'))!)
    return found
  })
  const preview = await index.relatedClosure('seed.md', 'page')
  expect(lookups).toHaveBeenCalledTimes(2)
  expect(lookups.mock.calls[1][0]).toEqual(new Set(['p.png']))
  expect(preview.files).toEqual([vaultRel(relative(root, (await vault.resolveAttachment('', 'p.png'))!)), 'q.png'].sort())
})
