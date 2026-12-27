// Volumes without hard links (exFAT / FAT32). On Windows link() fails there with EISDIR, on macOS with ENOTSUP.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ dialog: {} }))
const { VaultManager } = await import('./vaultManager')
const { publishNew } = await import('./publishNew')
const { withTrashLock } = await import('./trashLock')

let root = ''
beforeEach(async () => { root = await fs.mkdtemp(path.join(tmpdir(), 'publish-new-')) })
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })
const noLinks = (code: string) => vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error(code), { code }))
const at = (name: string) => path.join(root, name)

describe.each(['EISDIR', 'ENOTSUP'])('a volume whose link() fails with %s', (code) => {
  it('new vault files are created, an existing file is kept, no temporary file stays', async () => {
    noLinks(code)
    const vault = new VaultManager(); vault.setRoot(root)
    expect(await vault.createVaultBytes('a.docx', new TextEncoder().encode('one'))).toBe(true)
    expect(await vault.createVaultBytes('a.docx', new TextEncoder().encode('two'))).toBe(false)
    expect(await fs.readFile(at('a.docx'), 'utf8')).toBe('one')
    expect(await fs.readdir(root)).toEqual(['a.docx'])
  })
  it('entries can be moved to the trash, and the lock is removed', async () => {
    noLinks(code)
    await fs.writeFile(at('note.md'), 'text')
    const vault = new VaultManager(); vault.setRoot(root)
    await vault.trashEntry('note.md')
    expect((await fs.readdir(root)).filter((n) => n !== '.trash')).toEqual([])
  })
  it('two trash transactions still run one after the other', async () => {
    noLinks(code)
    const order: string[] = []
    const run = (n: string) => withTrashLock(root, async () => { order.push(`${n}+`); await new Promise((r) => setTimeout(r, 60)); order.push(`${n}-`) })
    await Promise.all([run('a'), run('b')])
    expect(order).toEqual(order[0] === 'a+' ? ['a+', 'a-', 'b+', 'b-'] : ['b+', 'b-', 'a+', 'a-'])
  })
  it('the lock of a process that is gone is taken over', async () => {
    noLinks(code)
    await fs.writeFile(at('.trash-transaction.lock'), JSON.stringify({ pid: 2 ** 30, token: '3f6c1a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b' }))
    expect(await withTrashLock(root, async () => 'ran')).toBe('ran')
    expect(await fs.readdir(root)).toEqual([])
  })
})

it('any other error is passed on and nothing is copied', async () => {
  noLinks('EIO')
  await fs.writeFile(at('t'), 'x')
  await expect(publishNew(at('t'), at('new'))).rejects.toMatchObject({ code: 'EIO' })
  expect(await fs.readdir(root)).toEqual(['t'])
})
