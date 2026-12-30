import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: {}, ipcMain: {}, nativeImage: { createEmpty: () => ({}) } }))
const { clearStaleDragFiles, createDrags, splitDragPaths, statHostFiles, writeDragFiles } = await import('./pluginFiles')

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
  it('keeps Windows device names and trailing dots from redirecting a drop', async () => {
    const names = ['note.txt', 'Note.txt. ', 'nUl.txt', 'COM¹ .png', 'conin$', 'Console.md', 'LPT10.txt']
    const { paths } = await writeDragFiles(names.map((name, i) => ({ name, bytes: Uint8Array.of(i) })), dir)
    expect(paths.map((p) => path.basename(p))).toEqual(['note.txt', 'Note 2.txt', '_nUl.txt', '_COM¹ .png', '_conin$', 'Console.md', 'LPT10.txt'])
    expect(paths.map((p) => fs.readFileSync(p)[0])).toEqual(names.map((_, i) => i))
  })
  it('keeps both payloads when shortening names across different surrogate pairs', async () => {
    const prefix = 'a'.repeat(119)
    const { paths } = await writeDragFiles(['😀', '𠀀'].map((end, i) => ({ name: prefix + end + '.bin', bytes: Uint8Array.of(i) })), dir)
    expect(paths.map((p) => fs.readFileSync(p)[0])).toEqual([0, 1])
    expect(paths.map((p) => path.extname(p))).toEqual(['.bin', '.bin'])
  })
  it.each(['报告📁'.repeat(50), 'COM1.' + '报'.repeat(82), 'NUL.' + 'a'.repeat(200), 'NUL' + ' '.repeat(200) + 'x'])('keeps the extension and room for a suffix on long names %#', async (stem) => {
    const name = stem + '.txt'
    const { paths } = await writeDragFiles([1, 2].map((i) => ({ name, bytes: Uint8Array.of(i) })), dir)
    for (const p of paths) {
      const leaf = path.basename(p)
      expect(Buffer.byteLength(leaf)).toBeLessThanOrEqual(255)
      expect(leaf.length).toBeLessThanOrEqual(120)
      expect(leaf).not.toMatch(/[\uD800-\uDFFF]/u)
      expect(path.extname(p)).toBe('.txt')
    }
    expect(paths[1]).toMatch(/ 2\.txt$/)
    expect(paths.map((p) => fs.readFileSync(p)[0])).toEqual([1, 2])
  })
  it('does not overwrite a file when the volume considers two names equal', async () => {
    const write = fs.promises.writeFile.bind(fs.promises)
    const spy = vi.spyOn(fs.promises, 'writeFile')
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(Object.assign(new Error('same file'), { code: 'EEXIST' }))
    try {
      const { paths } = await writeDragFiles(['first.txt', 'second.txt'].map((name, i) => ({ name, bytes: Uint8Array.of(i) })), dir)
      expect(spy.mock.calls[1][2]).toMatchObject({ flag: 'wx' })
      expect(path.basename(paths[1])).toBe('second 2.txt')
      expect(paths.map((p) => fs.readFileSync(p)[0])).toEqual([0, 1])
    } finally { spy.mockRestore() }
  })
  it('removes only the unfinished batch if a write fails', async () => {
    const item = { name: 'a.txt', bytes: Uint8Array.of(7) }
    const first = await writeDragFiles([item], dir)
    const write = fs.promises.writeFile.bind(fs.promises)
    const spy = vi.spyOn(fs.promises, 'writeFile').mockImplementationOnce(write).mockRejectedValueOnce(new Error('disk full'))
    try {
      await expect(writeDragFiles([item, item], dir)).rejects.toThrow('disk full')
      expect(fs.readdirSync(dir)).toEqual([path.basename(first.dir)])
      expect(fs.readFileSync(first.paths[0])[0]).toBe(7)
    } finally { spy.mockRestore() }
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

describe('dragging out', () => {
  const window_ = () => Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, startDrag: vi.fn() })
  const release = (w: EventEmitter): void => { w.emit('input-event', {}, { type: 'mouseUp' }) }
  const setup = (icon: () => Promise<unknown> = async () => ({})) => {
    const there = new Set(['/a', '/b'])
    return { there, w: window_(), drags: createDrags({ icon: icon as never, exists: (p) => there.has(p) }) }
  }
  it('starts one drag with every file that is there', async () => {
    const { w, drags, there } = setup()
    const { ready, missing } = await drags.prepare(w as never, { paths: ['/a', '/b', '/gone'] })
    expect(missing).toEqual(['/gone'])
    expect(drags.begin(w as never, ready)).toEqual({ started: 2, missing: ['/gone'] })
    expect(w.startDrag).toHaveBeenCalledWith(expect.objectContaining({ files: ['/a', '/b'] }))
    const again = await drags.prepare(w as never, { paths: ['/a', '/b'] })
    there.delete('/b')
    expect(drags.begin(w as never, again.ready)).toEqual({ started: 1, missing: ['/b'] })
    expect(w.listenerCount('input-event')).toBe(0)
  })
  it('never starts once the button is up: the system would wait for a release that already happened', async () => {
    let done!: (v: unknown) => void
    const { w, drags } = setup(() => new Promise((r) => { done = r }))
    const slow = drags.prepare(w as never, { paths: ['/a'] })
    release(w)
    done({})
    const { ready } = await slow
    expect(drags.begin(w as never, ready)).toEqual({ started: 0, missing: [], released: true })
    expect(w.startDrag).not.toHaveBeenCalled()
  })
  it('a drag cannot be started twice, by another window, or after a newer one', async () => {
    const { w, drags } = setup()
    const first = await drags.prepare(w as never, { paths: ['/a'] }), second = await drags.prepare(w as never, { paths: ['/b'] })
    expect(drags.begin({ ...window_(), id: 2 } as never, second.ready)).toMatchObject({ started: 0 })
    expect(drags.begin(w as never, first.ready)).toMatchObject({ started: 0, released: true })
    expect(drags.begin(w as never, second.ready)).toMatchObject({ started: 1 })
    expect(drags.begin(w as never, second.ready)).toMatchObject({ started: 0 })
    expect(w.startDrag).toHaveBeenCalledTimes(1)
  })
  it("Forsion's own rows ask for the file type's icon, plugins get a picture of the contents", async () => {
    const icon = vi.fn(async () => ({}))
    const { w, drags } = setup(icon)
    await drags.prepare(w as never, { paths: ['/a'], icon: 'type' })
    expect(icon).toHaveBeenLastCalledWith('/a', true)
    await drags.prepare(w as never, { paths: ['/a'] })
    expect(icon).toHaveBeenLastCalledWith('/a', false)
  })
  it('says so when nothing is left to drag', async () => {
    const { w, drags } = setup()
    expect(await drags.prepare(w as never, { paths: ['/gone', 'rel'] })).toEqual({ ready: null, missing: ['/gone', 'rel'] })
    expect(w.listenerCount('input-event')).toBe(0)
  })
})
