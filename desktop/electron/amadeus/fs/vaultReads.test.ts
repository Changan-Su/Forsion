import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '@amadeus-shared/ipc'
import { registerVaultHandlers } from './vaultHandlers'
import { VaultIndex } from './vaultIndex'
import { VaultManager } from './vaultManager'
import { vaultRel } from './vaultRel'
import { VaultWatcher } from './watcher'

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

function handlers(vault: VaultManager, index: VaultIndex) {
  const calls = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  registerVaultHandlers({
    vault, index, handle: (key, fn) => { calls.set(key, fn) },
    rememberPage: async () => {}, notifyAll: () => {},
  })
  return (key: string, ...args: unknown[]) => calls.get(key)!(null, ...args)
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

it('concurrent and sequential bare refs share one walk, including different names and spellings', async () => {
  const { root, vault } = await fixture({
    'Notes/Media/Photo.PNG': '', 'Notes/Work.db': '', '.hidden/Photo.PNG': '', 'node_modules/Work.db': '',
  })
  const reads = vi.spyOn(fs, 'readdir')
  const stats = vi.spyOn(fs, 'stat')
  const lstats = vi.spyOn(fs, 'lstat')
  const photo = join(root, 'Notes/Media/Photo.PNG')
  const table = join(root, 'Notes/Work.db')
  const directoryChecks = () => stats.mock.calls.length + lstats.mock.calls.filter(([p]) => p !== photo && p !== table).length
  expect(await Promise.all([
    vault.resolveAttachment('Page.md', '<photo.png>'),
    vault.resolveAttachment('Notes/Page.md', 'WORK.db'),
  ])).toEqual([photo, table])
  expect(directoryChecks()).toBe(6)
  expect(await vault.resolveAttachment('', 'Photo.PNG')).toBe(photo)
  expect(await vault.resolveAttachment('', 'Work.db')).toBe(table)
  expect(reads).toHaveBeenCalledTimes(3)
  expect(directoryChecks()).toBeLessThanOrEqual(12)
})

it('preserves DFS order for bare names and the exact path for standalone reads', async () => {
  const { vault } = await fixture({ 'Notes.db': '', 'Notes/Notes.db': '' })
  const [first] = await vault.resolveBareAttachments(new Set(['notes.db']))
  expect(await vault.resolveAttachment('Page.md', 'Notes.db')).toBe(first)
  expect(await vault.resolveAttachment('Notes.db', 'Notes.db')).toBe(vault.absPath('Notes.db'))
})

it('notices earlier duplicates, renames and removals even without a watcher', async () => {
  const { root, vault } = await fixture({ 'Notes/one.md': '', 'Work/two.md': '' })
  const [first, last] = await fs.readdir(root)
  const earlier = join(root, first, 'Photo.PNG')
  const later = join(root, last, 'photo.png')
  const resolve = () => vault.resolveAttachment('Page.md', 'photo.png')
  expect(await resolve()).toBeNull()
  await fs.writeFile(later, '')
  const reads = vi.spyOn(fs, 'readdir')
  expect(await resolve()).toBe(later)
  expect(await resolve()).toBe(later)
  expect(reads).toHaveBeenCalledTimes(3)
  await fs.writeFile(earlier, '')
  expect(await resolve()).toBe(earlier)
  await fs.rename(earlier, join(root, first, 'copy.png'))
  expect(await resolve()).toBe(later)
  await fs.unlink(later)
  expect(await resolve()).toBeNull()
  expect(await vault.resolveAttachment('', 'copy.png')).toBe(join(root, first, 'copy.png'))
})

it('shares a verified miss and a single rebuild after an earlier duplicate appears', async () => {
  const { root, vault } = await fixture({ 'Notes/a.md': '', 'Work/b.md': '' })
  const [first, last] = await fs.readdir(root)
  await fs.writeFile(join(root, last, 'photo.png'), '')
  const reads = vi.spyOn(fs, 'readdir')
  const batch = (key: string) => Promise.all(Array.from({ length: 5 }, () => vault.resolveAttachment('', key)))
  expect(await batch('missing.png')).toEqual(Array(5).fill(null))
  expect(await batch('missing.png')).toEqual(Array(5).fill(null))
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(join(root, last, 'photo.png'))
  expect.soft(reads).toHaveBeenCalledTimes(3)
  reads.mockClear()
  const earlier = join(root, first, 'photo.png')
  await fs.writeFile(earlier, '')
  expect(await batch('photo.png')).toEqual(Array(5).fill(earlier))
  expect(reads).toHaveBeenCalledTimes(3)
})

it('checks directory changes that happen while the cached file is being checked', async () => {
  const { root, vault } = await fixture({ 'Notes/a.md': '', 'Work/b.md': '' })
  const [first, last] = await fs.readdir(root)
  const earlier = join(root, first, 'photo.png')
  const later = join(root, last, 'photo.png')
  await fs.writeFile(later, '')
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(later)
  const lstat = fs.lstat.bind(fs)
  vi.spyOn(fs, 'lstat').mockImplementationOnce((async (file: string, options: { bigint: true }) => {
    expect(file).toBe(later)
    const result = await lstat(file, options)
    await fs.writeFile(earlier, '')
    return result
  }) as never)
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(earlier)
})

it('uses live matches for a rename and cleanup even when directory metadata is unchanged', async () => {
  const { root, vault, index } = await fixture({
    'Notes/a.md': '', 'Work/b.md': '', 'Page.md': '![[data.db]]\n![[photo.png]]\n',
  })
  const [first, last] = (await fs.readdir(root)).filter(name => name !== 'Page.md')
  const db = JSON.stringify({ version: 1, name: 'Data', columns: [], rows: [] })
  await fs.writeFile(join(root, last, 'data.db'), db)
  await fs.writeFile(join(root, last, 'photo.png'), '')
  await index.build()
  const call = handlers(vault, index)
  const earlier = join(root, first)
  const lstat = fs.lstat.bind(fs)
  const frozen = await lstat(earlier, { bigint: true })
  vi.spyOn(fs, 'lstat').mockImplementation(((file: string, options?: { bigint: true }) =>
    file === earlier && options?.bigint ? Promise.resolve(frozen) : lstat(file, options)) as never)
  expect(await vault.resolveAttachment('', 'data.db')).toBe(join(root, last, 'data.db'))
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(join(root, last, 'photo.png'))
  await fs.writeFile(join(earlier, 'data.db'), db)
  await fs.writeFile(join(earlier, 'photo.png'), '')
  expect(await vault.withMigrationGuard(() => vault.resolveAttachment('', 'photo.png'))).toBe(join(earlier, 'photo.png'))
  expect.soft(await index.exclusiveAssets('Page.md')).toEqual([`${first}/data.db`, `${first}/photo.png`])
  await call(IPC.renameDbFile, `${last}/data.db`, 'Report')
  expect(await fs.readFile(join(root, 'Page.md'), 'utf8')).toBe('![[data.db]]\n![[photo.png]]\n')
})

it('falls back to a live search when the directory only reports whole seconds', async () => {
  const { root, vault } = await fixture({ 'Notes/a.md': '', 'Work/b.md': '' })
  const [first, last] = await fs.readdir(root)
  const earlier = join(root, first)
  const later = join(root, last, 'photo.png')
  await fs.writeFile(later, '')
  const lstat = fs.lstat.bind(fs)
  const frozen = await lstat(earlier, { bigint: true })
  frozen.ctimeNs = frozen.mtimeNs = 1_000_000_000n
  vi.spyOn(fs, 'lstat').mockImplementation(((file: string, options?: { bigint: true }) =>
    file === earlier && options?.bigint ? Promise.resolve(frozen) : lstat(file, options)) as never)
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(later)
  await fs.writeFile(join(earlier, 'photo.png'), '')
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(join(earlier, 'photo.png'))
})

it('retains verified matches preceding an unreadable subtree and retries beyond it', async () => {
  const { root, vault } = await fixture({ 'Notes/a.md': '', 'Work/b.md': '' })
  const [first, last] = await fs.readdir(root)
  const photo = join(root, first, 'photo.png')
  await fs.writeFile(photo, '')
  const readdir = fs.readdir.bind(fs)
  const reads = vi.spyOn(fs, 'readdir').mockImplementation((async (dir: string, opts: { withFileTypes: true }) => {
    if (dir === join(root, last)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    return readdir(dir, opts)
  }) as never)
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(photo)
  expect(await vault.resolveAttachment('', 'photo.png')).toBe(photo)
  expect(reads).toHaveBeenCalledTimes(3)
  expect(await vault.resolveAttachment('', 'other.png')).toBeNull()
  expect(reads).toHaveBeenCalledTimes(6)
  reads.mockRestore()
  await fs.writeFile(join(root, last, 'other.png'), '')
  expect(await vault.resolveAttachment('', 'other.png')).toBe(join(root, last, 'other.png'))
})

it('keeps hidden image writes out of the index while still notifying sync', async () => {
  const { root, vault } = await fixture({ 'Notes/photo.png': '', 'Notes/.amadeus/one.png': '' })
  const notify = vi.fn()
  vault.setMutationHooks(notify, () => {})
  const reads = vi.spyOn(fs, 'readdir')
  for (let i = 0; i < 5; i++) {
    await vault.writeAsset('Notes/Page.md', 'image.png', Buffer.from('new'))
    expect(await vault.resolveAttachment('', 'photo.png')).toBe(join(root, 'Notes/photo.png'))
  }
  expect(notify).toHaveBeenCalledTimes(5)
  expect(reads).toHaveBeenCalledTimes(2)
})

it('picks up an earlier duplicate from another writer while the old path still exists', async () => {
  const { root, vault } = await fixture({ 'Notes/a.md': '', 'Work/b.md': '' })
  const [first, last] = await fs.readdir(root)
  const resolve = () => vault.resolveAttachment('Page.md', 'data.db')
  const watcher = new VaultWatcher(vault, () => {}, () => {})
  await fs.writeFile(join(root, last, 'data.db'), '')
  watcher.start(root)
  try {
    await watcher.ready()
    expect(await resolve()).toBe(join(root, last, 'data.db'))
    await fs.writeFile(join(root, first, 'Data.db'), '')
    expect(await resolve()).toBe(join(root, first, 'Data.db'))
  } finally {
    await watcher.close()
  }
})

it('keeps the first DFS match across folder moves, trash and restore', async () => {
  const { root, vault } = await fixture({ 'Notes/Media/Photo.png': '', 'Work/photo.png': '' })
  const expected = async () => (await vault.resolveBareAttachments(new Set(['photo.png'])))[0] ?? null
  const resolve = () => vault.resolveAttachment('Page.md', 'PHOTO.PNG')
  const first = await expected()
  expect(await resolve()).toBe(first)
  await vault.trashEntry(relative(root, first!))
  expect(await resolve()).toBe(await expected())
  await vault.restoreTrash((await vault.listTrash())[0].name)
  expect(await resolve()).toBe(first)
  await vault.moveEntry('Notes', 'Archive')
  expect(await resolve()).toBe(await expected())
})

it('does not keep an incomplete scan and retries a failed hit check with the live walk', async () => {
  const { root, vault } = await fixture({ 'Notes/photo.png': '' })
  const reads = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(new Error('unreadable'))
  const resolve = () => vault.resolveAttachment('', 'photo.png')
  expect(await resolve()).toBe(join(root, 'Notes/photo.png'))
  reads.mockClear()
  expect(await resolve()).toBe(join(root, 'Notes/photo.png'))
  expect(reads).toHaveBeenCalledTimes(2)
  vi.spyOn(fs, 'lstat').mockRejectedValueOnce(new Error('unavailable'))
  expect(await resolve()).toBe(join(root, 'Notes/photo.png'))
  expect(reads).toHaveBeenCalledTimes(4)
})

it('discards an in-flight scan on a vault switch and never reuses it in the new vault', async () => {
  const { vault } = await fixture({ 'Notes/file.pdf': '' })
  const other = await fixture({ 'Work/file.pdf': '' })
  const first = vault.resolveAttachment('', 'file.pdf')
  vault.setRoot(other.root)
  expect(await first).toBeNull()
  expect(await vault.resolveAttachment('', 'file.pdf')).toBe(join(other.root, 'Work/file.pdf'))
})

it('never retries an old drawing in another vault or returns data after switching back', async () => {
  const { root, vault, index } = await fixture({ 'Notes/board.excalidraw': 'original' })
  const other = await fixture({ 'Work/board.excalidraw.md': 'other' })
  const call = handlers(vault, index)
  const read = () => call(IPC.drawingRead, 'Page.md', 'board.excalidraw')
  const pending = read()
  vault.setRoot(other.root)
  expect(await pending).toEqual({ status: 'missing' })
  expect(await read()).toEqual({ status: 'ok', path: 'Work/board.excalidraw.md', source: 'other' })
  const readFile = fs.readFile.bind(fs)
  vi.spyOn(fs, 'readFile').mockImplementationOnce((async (file: string) => {
    const source = await readFile(file, 'utf8')
    vault.setRoot(root)
    vault.setRoot(other.root)
    return source
  }) as never)
  expect(await read()).toEqual({ status: 'missing' })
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
