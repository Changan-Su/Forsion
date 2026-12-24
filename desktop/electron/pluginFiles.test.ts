import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: {}, ipcMain: {}, nativeImage: {} }))
const { clearStaleDragFiles, splitDragPaths, statHostFiles, writeDragFiles } = await import('./pluginFiles')

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-files-')) })

describe('ctx.files', () => {
  it('describes files and folders, says when one is gone, ignores what is not an absolute path', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'abc')
    const r = await statHostFiles([path.join(dir, 'a.txt'), dir, path.join(dir, 'gone'), 'rel', 3])
    expect(r).toMatchObject([{ state: 'ok', kind: 'file', size: 3 }, { state: 'ok', kind: 'folder' }, { state: 'missing' }])
    expect(r).toHaveLength(3)
    expect(await statHostFiles('nope')).toEqual([])
  })
  // Windows and root ignore the mode bits, so there is nothing to observe there.
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('a file it may not look at is "unknown", not "missing"', async () => {
    const locked = path.join(dir, 'locked')
    fs.mkdirSync(locked); fs.writeFileSync(path.join(locked, 'x'), ''); fs.chmodSync(locked, 0o000)
    try { expect(await statHostFiles([path.join(locked, 'x')])).toMatchObject([{ state: 'unknown' }]) } finally { fs.chmodSync(locked, 0o700) }
  })
  it('accounts for every path it was asked to drag', () => {
    const here = path.join(dir, 'a.txt'), gone = path.join(dir, 'gone')
    fs.writeFileSync(here, '')
    expect(splitDragPaths([here, gone, 'rel', here, '', 3])).toEqual({ paths: [here], missing: [gone, 'rel', ''] })
  })
  it('names drag files safely and keeps them apart', async () => {
    const b = new Uint8Array([1, 2])
    const { dir: made, paths } = await writeDragFiles([{ name: '../../湖边.png', bytes: b }, { name: 'a.png', bytes: b }, { name: 'A.png', bytes: b }, { name: '', bytes: b }], dir)
    expect(paths.map((p) => path.basename(p))).toEqual(['湖边.png', 'a.png', 'A 2.png', 'file'])
    expect(paths.every((p) => path.dirname(p) === made && fs.statSync(p).size === 2)).toBe(true)
  })
  it('clears old drag folders only', async () => {
    const { dir: made } = await writeDragFiles([{ name: 'a', bytes: new Uint8Array([1]) }], dir)
    fs.mkdirSync(path.join(dir, 'other'))
    await clearStaleDragFiles(dir, 60_000)
    expect(fs.existsSync(made)).toBe(true)
    await clearStaleDragFiles(dir, 60_000, Date.now() + 61_000)
    expect(fs.readdirSync(dir)).toEqual(['other'])
  })
})
