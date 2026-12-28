import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectHostEntry, transferHostEntry } from './hostClipboard'

let root: string, source: string, dest: string
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'host-clipboard-'))
  source = join(root, 'a.txt')
  dest = join(root, 'to')
  await fs.mkdir(dest)
  await fs.writeFile(source, 'a')
})
afterEach(() => fs.rm(root, { recursive: true, force: true }))
const request = async (path = source) => ({
  source: await inspectHostEntry(path, null), dest: await inspectHostEntry(dest, null, true),
})
it('keeps collisions and consumes only the original cut item', async () => {
  const args = await request()
  const a = await transferHostEntry({ ...args, mode: 'copy' }, () => null)
  const b = await transferHostEntry({ ...args, mode: 'cut' }, () => null)
  expect(a.target).not.toBe(b.target)
  expect(await fs.readFile(a.target, 'utf8')).toBe('a')
  expect(await fs.readFile(b.target, 'utf8')).toBe('a')
  await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('refuses a replacement, a vault destination, and a stale destination', async () => {
  const args = await request()
  await expect(transferHostEntry({ ...args, mode: 'cut' }, () => dest)).rejects.toThrow()
  await fs.rename(source, source + '.old')
  await fs.writeFile(source, 'replacement')
  await expect(transferHostEntry({ ...args, mode: 'cut' }, () => null)).rejects.toThrow()
  const fresh = await request()
  await fs.rename(dest, dest + '.old')
  await fs.mkdir(dest)
  await expect(transferHostEntry({ ...fresh, mode: 'copy' }, () => null)).rejects.toThrow()
  expect(await fs.readdir(dest)).toEqual([])
})
it('copies a directory without recursing into its own output', async () => {
  const args = await request(root)
  await expect(transferHostEntry({ ...args, mode: 'copy' }, () => null)).rejects.toThrow()
  const folder = join(root, 'folder')
  await fs.mkdir(folder)
  await fs.writeFile(join(folder, 'nested'), 'contents')
  const copy = await transferHostEntry({ ...await request(folder), mode: 'copy' }, () => null)
  expect(await fs.readFile(join(copy.target, 'nested'), 'utf8')).toBe('contents')
})
it('leaves a replaced reservation untouched when a directory cut fails', async () => {
  const src = join(root, 'dir'), target = join(dest, 'dir')
  await fs.mkdir(src)
  const args = await request(src)
  const rename = fs.rename.bind(fs)
  const replace = vi.spyOn(fs, 'rename').mockImplementation(async () => {
    await rename(target, target + '-old')
    await fs.mkdir(target)
    throw Error('conflict')
  })
  try { await expect(transferHostEntry({ ...args, mode: 'cut' }, () => null)).rejects.toThrow('conflict') }
  finally { replace.mockRestore() }
  expect(await fs.readdir(target)).toEqual([])
  expect(await fs.readdir(src)).toEqual([])
})
