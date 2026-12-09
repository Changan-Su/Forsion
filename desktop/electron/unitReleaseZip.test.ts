import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractPackageZip, PackageArchiveError } from './unitReleaseZip'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'unit-release-zip-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

type Entry = [name: string, content: string | Buffer, options?: JSZip.JSZipFileOptions]
const manifest: Entry = ['manifest.json', JSON.stringify({ id: 'sample', version: '1.0.0', apiVersion: 1, main: 'main.js' })]
async function zipOf(entries: Entry[], patch?: (bytes: Buffer) => Buffer): Promise<string> {
  const zip = new JSZip()
  for (const [name, content, options] of entries) zip.file(name, content, { createFolders: false, ...options })
  let bytes = await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX', compression: 'DEFLATE' })
  if (patch) bytes = patch(bytes)
  const file = join(root, `upload-${Math.random().toString(36).slice(2)}.zip`)
  await writeFile(file, bytes)
  return file
}
const unpack = (file: string, limits?: { bytes: number; entries: number }, out = join(root, 'out')) => extractPackageZip(file, out, limits)
const refused = async (file: string, message: RegExp, limits?: { bytes: number; entries: number }) => {
  const error = await unpack(file, limits, join(root, `out-${Math.random().toString(36).slice(2)}`)).then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(PackageArchiveError)
  expect((error as Error).message).toMatch(message)
}

describe('uploaded plugin package archives', () => {
  it('unpacks files and folders, keeps executable bits and nothing more', async () => {
    const file = await zipOf([manifest, ['main.js', 'ui'], ['bin/', '', { dir: true }], ['bin/tool', '#!/bin/sh', { unixPermissions: 0o104755 }],
      ['lib/deep/a.txt', 'a'], ['empty.txt', '']])
    expect(await unpack(file)).toBe(5)
    const out = join(root, 'out')
    expect(await readFile(join(out, 'lib/deep/a.txt'), 'utf8')).toBe('a')
    const tool = (await stat(join(out, 'bin/tool'))).mode
    expect(tool & 0o100).toBe(0o100)
    expect(tool & 0o7000).toBe(0) // never setuid / setgid / sticky
    expect((await stat(join(out, 'main.js'))).mode & 0o111).toBe(0)
    expect(await readFile(join(out, 'empty.txt'), 'utf8')).toBe('')
    expect((await readdir(out)).sort()).toEqual(['bin', 'empty.txt', 'lib', 'main.js', 'manifest.json'])
  })

  it('refuses paths that leave the folder or are not plain names, checked on the name as stored', async () => {
    await refused(await zipOf([manifest, ['../evil.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['/etc/evil.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['a/../../evil.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['a\\evil.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['C:evil.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['a//b.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['a/./b.js', 'x']]), /Unsafe path/)
    await refused(await zipOf([manifest, ['bad\u0001name', 'x']]), /Unsafe path/)
    expect(await readdir(root)).not.toContain('evil.js')
  })

  it('refuses links and special files', async () => {
    await refused(await zipOf([manifest, ['link', '/etc/passwd', { unixPermissions: 0o120777 }]]), /Links and special files/)
    await refused(await zipOf([manifest, ['fifo', '', { unixPermissions: 0o010644 }]]), /Links and special files/)
    await refused(await zipOf([manifest, ['dev', '', { unixPermissions: 0o060644 }]]), /Links and special files/)
  })

  it('refuses repeated entries, case or Unicode aliases, and a file where a folder is', async () => {
    // Two records with one name: jszip would silently keep the second.
    await refused(await zipOf([manifest, ['dup1.js', 'safe'], ['dup2.js', 'evil']], (bytes) => Buffer.from(bytes.toString('latin1').split('dup2.js').join('dup1.js'), 'latin1')), /repeats an entry/)
    await refused(await zipOf([manifest, ['Main.js', 'a'], ['main.js', 'b']]), /differ only in case/)
    await refused(await zipOf([manifest, ['Lib/a.js', 'a'], ['lib/b.js', 'b']]), /differ only in case/)
    await refused(await zipOf([manifest, ['café.js', 'a'], ['café.js', 'b']]), /differ only in case or form/)
    await refused(await zipOf([manifest, ['a', 'file'], ['a/b.js', 'b']]), /repeats a path/)
    await refused(await zipOf([manifest, ['a/b.js', 'b'], ['a', 'file']]), /repeats a path/)
    // A folder entry after files inside it is fine.
    expect(await unpack(await zipOf([manifest, ['a/b.js', 'b'], ['a/', '', { dir: true }]]))).toBe(2)
  })

  it('refuses archives that are not one plain ZIP, lack a root manifest, or exceed the limits', async () => {
    await refused(await zipOf([manifest], (bytes) => Buffer.concat([bytes, Buffer.from('trailing')])), /Not a ZIP archive/)
    const notZip = join(root, 'plain.zip'); await writeFile(notZip, 'hello')
    await refused(notZip, /Not a ZIP archive/)
    await refused(await zipOf([['pkg/manifest.json', manifest[1]]]), /manifest\.json must be at the root/)
    await refused(await zipOf([manifest, ['a.js', 'a'], ['b.js', 'b']]), /more than 2 entries/, { bytes: 1e9, entries: 2 })
    // Folders implied by the entries count too, and nesting is bounded.
    await refused(await zipOf([manifest, ['a/b/c/d/e/f.js', 'x']]), /more than 6 files and folders/, { bytes: 1e9, entries: 3 })
    await refused(await zipOf([manifest, [Array(129).fill('d').join('/') + '.js', 'x']]), /nested too deeply/)
    // A small archive that expands past the cap stops while unpacking.
    const bomb = await zipOf([manifest, ['zeros.bin', Buffer.alloc(4 * 1024 * 1024)]])
    expect((await stat(bomb)).size).toBeLessThan(64 * 1024)
    await refused(bomb, /expands to more than/, { bytes: 1024 * 1024, entries: 100 })
  })
})
