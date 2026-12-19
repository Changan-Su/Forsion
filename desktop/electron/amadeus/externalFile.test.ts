import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { externalSystemOpenPath, openCheckedWithSystem, readExternalOffice, vaultSystemOpenPath } from './externalFile'

const homes: string[] = []
afterEach(async () => { await Promise.all(homes.splice(0).map((p) => fs.rm(p, { recursive: true, force: true }))) })
async function home(): Promise<string> {
  const h = await fs.mkdtemp(path.join(os.tmpdir(), 'external-office-')); homes.push(h)
  return h
}

describe('external Office read bridge', () => {
  it('reads .docx / .xlsx / .pptx by absolute path without changing the folder', async () => {
    const h = await home()
    for (const name of ['Report.DOCX', 'Sheet.xlsx', 'Deck.pptx']) await fs.writeFile(path.join(h, name), `PK-${name}`)
    for (const name of ['Report.DOCX', 'Sheet.xlsx', 'Deck.pptx']) {
      expect(new TextDecoder().decode(await readExternalOffice(path.join(h, name)))).toBe(`PK-${name}`)
    }
    expect((await fs.readdir(h)).sort()).toEqual(['Deck.pptx', 'Report.DOCX', 'Sheet.xlsx'])
  })

  it('rejects relative paths, other suffixes, symlinks, directories and oversized files', async () => {
    const h = await home()
    const secret = path.join(h, 'secret.txt')
    await fs.writeFile(secret, 'secret')
    await fs.writeFile(path.join(h, 'macro.docm'), 'PK')
    await fs.writeFile(path.join(h, 'data.csv'), 'a,b')
    await fs.writeFile(path.join(h, 'big.xlsx'), new Uint8Array(32))
    await fs.symlink(secret, path.join(h, 'alias.docx'))
    await fs.mkdir(path.join(h, 'folder.pptx'))
    await expect(readExternalOffice('Report.docx')).rejects.toThrow('absolute')
    await expect(readExternalOffice(path.join(h, 'macro.docm'))).rejects.toThrow('absolute')
    await expect(readExternalOffice(path.join(h, 'data.csv'))).rejects.toThrow('absolute')
    await expect(readExternalOffice(secret)).rejects.toThrow('absolute')
    await expect(readExternalOffice(path.join(h, 'alias.docx'))).rejects.toThrow('regular')
    await expect(readExternalOffice(path.join(h, 'folder.pptx'))).rejects.toThrow('regular')
    await expect(readExternalOffice(path.join(h, 'big.xlsx'), 16)).rejects.toThrow('too large')
    expect((await readExternalOffice(path.join(h, 'big.xlsx'), 32)).byteLength).toBe(32)
    expect(await fs.readFile(secret, 'utf8')).toBe('secret')
  })

  it('system-open path: only the validated PDF / Office file itself', async () => {
    const h = await home()
    const secret = path.join(h, 'run.command')
    await fs.writeFile(secret, '#!/bin/sh')
    for (const name of ['a.pdf', 'b.docx', 'c.xlsx', 'd.pptx', 'macro.xlsm']) await fs.writeFile(path.join(h, name), 'x')
    await fs.symlink(secret, path.join(h, 'alias.pdf'))
    for (const name of ['a.pdf', 'b.docx', 'c.xlsx', 'd.pptx']) {
      expect(await externalSystemOpenPath(path.join(h, name))).toBe(path.join(await fs.realpath(h), name))
    }
    await expect(externalSystemOpenPath(secret)).rejects.toThrow('absolute')
    await expect(externalSystemOpenPath(path.join(h, 'macro.xlsm'))).rejects.toThrow('absolute')
    await expect(externalSystemOpenPath('b.docx')).rejects.toThrow('absolute')
    await expect(externalSystemOpenPath(path.join(h, 'alias.pdf'))).rejects.toThrow('regular')
  })

  it('system open: a rejected request never reaches the OS opener (shell.openPath stub); true only when the OS accepted', async () => {
    const h = await home()
    const root = path.join(h, 'vault'); const outside = path.join(h, 'outside')
    await fs.mkdir(path.join(root, 'Docs'), { recursive: true }); await fs.mkdir(outside)
    await fs.writeFile(path.join(root, 'Docs', 'Report.docx'), 'PK')
    await fs.writeFile(path.join(root, 'tool.exe'), 'MZ')
    await fs.writeFile(path.join(root, 'run.command'), '#!/bin/sh')
    await fs.writeFile(path.join(outside, 'Leak.docx'), 'PK')
    await fs.writeFile(path.join(h, 'ext.exe'), 'MZ')
    await fs.symlink(path.join(root, 'run.command'), path.join(root, 'fake.docx')) // in-vault link: final target is not Office
    await fs.symlink(path.join(outside, 'Leak.docx'), path.join(root, 'escape.docx')) // in-vault link pointing outside
    const shellOpenPath = vi.fn(async (_p: string) => '')
    const vaultOpen = (rel: string) => openCheckedWithSystem(() => vaultSystemOpenPath(root, path.join(root, rel)), shellOpenPath)
    const extOpen = (p: string) => openCheckedWithSystem(() => externalSystemOpenPath(p), shellOpenPath)

    await expect(vaultOpen('tool.exe')).rejects.toThrow('PDF or Office') // a plugin claiming .exe still cannot open it
    await expect(vaultOpen('run.command')).rejects.toThrow('PDF or Office')
    await expect(vaultOpen('fake.docx')).rejects.toThrow('PDF or Office')
    await expect(vaultOpen('escape.docx')).rejects.toThrow('outside the vault')
    await expect(vaultOpen('Docs')).rejects.toThrow('PDF or Office')
    await expect(openCheckedWithSystem(() => vaultSystemOpenPath(null, path.join(root, 'Docs', 'Report.docx')), shellOpenPath)).rejects.toThrow('No vault')
    await expect(extOpen(path.join(h, 'ext.exe'))).rejects.toThrow()
    await expect(extOpen(path.join(root, 'fake.docx'))).rejects.toThrow('regular')
    expect(shellOpenPath).not.toHaveBeenCalled()

    expect(await vaultOpen('Docs/Report.docx')).toBe(true)
    expect(shellOpenPath).toHaveBeenLastCalledWith(path.join(await fs.realpath(root), 'Docs', 'Report.docx'))
    expect(await extOpen(path.join(outside, 'Leak.docx'))).toBe(true)
    shellOpenPath.mockResolvedValueOnce('No application knows how to open it')
    expect(await vaultOpen('Docs/Report.docx')).toBe(false) // OS refused → false
    expect(shellOpenPath).toHaveBeenCalledTimes(3)
  })
})
