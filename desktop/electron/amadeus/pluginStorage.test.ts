/**
 * 插件数据文件夹的主进程半(ctx.storage,2026-11-26):真临时目录 + 真 fs。
 * 钉住:路径钳在插件文件夹里(`..` / 绝对路径 / 软链出逃都拒)、读失败 ≠ 没有、两层互不相见、
 * 清缓存只清 cache/、从库复制进来只做一次且不覆盖不同内容、库换了就拒。
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORAGE_IMPORT_NEEDS_LOCAL, storageVaultKey } from '@amadeus-shared/pluginStorage'
import { createPluginStorageHost, insideResolvedWindowsAddonData, resolvePluginDataAsset } from './pluginStorage'
import { expectSingleWindowsRename, watchTempSync } from './fs/tempSync.fixture'

let tmp = '', base = '', vault = ''
let current: string | null = null
let opened: string[] = []
const host = () => createPluginStorageHost({ base: () => base, vaultRoot: () => current, openFolder: (abs) => { opened.push(abs) } })

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-storage-')))
  base = path.join(tmp, 'plugin-data')
  vault = path.join(tmp, 'vault')
  await fs.mkdir(vault, { recursive: true })
  current = vault
  opened = []
})
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

const td = new TextDecoder()

describe('delegated Windows storage containment', () => {
  const folder = 'X:\\Synthetic\\Data'
  const alternateSpelling = 'x:\\Synthetic\\Data'
  const id = { dev: 1, ino: '9007199254740992', birth: 42 }
  const denied = 'addon-data-denied: app-layer-only'

  it('only looks up directory identity for ambiguous ancestry', async () => {
    const identity = vi.fn().mockResolvedValue(id)
    await expect(insideResolvedWindowsAddonData(folder, folder, identity)).resolves.toBe(true)
    await expect(insideResolvedWindowsAddonData(folder + '\\nested\\notes.txt', folder, identity)).resolves.toBe(true)
    await expect(insideResolvedWindowsAddonData('Y:\\Other', folder, identity)).resolves.toBe(false)
    expect(identity).not.toHaveBeenCalled()

    await expect(insideResolvedWindowsAddonData(alternateSpelling + '\\nested\\notes.txt', folder, identity)).resolves.toBe(true)
    expect(identity.mock.calls).toEqual([[folder], [alternateSpelling]])
  })

  it('distinguishes adjacent large directory identifiers', async () => {
    const identity = vi.fn().mockResolvedValueOnce(id).mockResolvedValueOnce({ ...id, ino: '9007199254740993' })
    await expect(insideResolvedWindowsAddonData(alternateSpelling, folder, identity)).resolves.toBe(false)
  })

  it('denies an ambiguous result if directory identity cannot be determined', async () => {
    const missing = vi.fn().mockResolvedValueOnce(id).mockResolvedValueOnce(null)
    await expect(insideResolvedWindowsAddonData(alternateSpelling, folder, missing)).rejects.toThrow(denied)
    const unavailable = vi.fn().mockResolvedValueOnce(id).mockRejectedValueOnce(new Error('stat unavailable'))
    await expect(insideResolvedWindowsAddonData(alternateSpelling, folder, unavailable)).rejects.toThrow(denied)
  })

  it('reads and lists normally and treats missing app data as empty', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'drafts/notes.txt', data: 'isolated' })
    await expect(h.readForAddon('demo', 'readText', 'drafts/notes.txt')).resolves.toBe('isolated')
    await expect(h.readForAddon('demo', 'list', 'drafts')).resolves.toMatchObject([{ name: 'notes.txt' }])
    await expect(h.readForAddon('demo', 'readText', 'drafts/missing.txt')).resolves.toBeNull()
    await expect(h.readForAddon('demo', 'list', 'drafts/missing')).resolves.toEqual([])
  })

  it.skipIf(process.platform !== 'win32' || !/^[a-z]:[\\/]/i.test(os.tmpdir()))(
    'keeps a valid drive-letter alias usable and denies unverifiable identity before opening or listing',
    async () => {
      const h = host()
      await h.handle({ id: 'demo', op: 'write', path: 'drafts/notes.txt', data: 'isolated' })
      const root = await fs.realpath(h.pluginRoot('demo'))
      const drive = root[0]
      const alias = drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()
      const backingDir = path.join(root, 'drafts')
      const backingFile = path.join(backingDir, 'notes.txt')
      const actualRealpath = fs.realpath
      const realpath = vi.spyOn(fs, 'realpath').mockImplementation(async (file, options) => {
        const resolved = await actualRealpath(file, options)
        if (typeof resolved !== 'string' || (resolved.toLowerCase() !== backingDir.toLowerCase() &&
            resolved.toLowerCase() !== backingFile.toLowerCase())) return resolved
        return alias + resolved.slice(1)
      })
      const stat = vi.spyOn(fs, 'stat')
      const open = vi.spyOn(fs, 'open')
      const readdir = vi.spyOn(fs, 'readdir')
      try {
        await expect(h.readForAddon('demo', 'readText', 'drafts/notes.txt')).resolves.toBe('isolated')
        await expect(h.readForAddon('demo', 'list', 'drafts')).resolves.toMatchObject([{ name: 'notes.txt' }])
        expect(stat).toHaveBeenCalledWith(root, { bigint: true })
        expect(stat).toHaveBeenCalledWith(alias + root.slice(1), { bigint: true })

        const unidentified = await fs.stat(root, { bigint: true })
        unidentified.ino = 0n
        open.mockClear()
        readdir.mockClear()
        stat.mockResolvedValueOnce(unidentified)
        await expect(h.readForAddon('demo', 'readText', 'drafts/notes.txt')).rejects.toThrow(denied)
        stat.mockRejectedValueOnce(new Error('stat unavailable'))
        await expect(h.readForAddon('demo', 'list', 'drafts')).rejects.toThrow(denied)
        expect(open).not.toHaveBeenCalled()
        expect(readdir).not.toHaveBeenCalled()
      } finally {
        realpath.mockRestore()
        stat.mockRestore()
        open.mockRestore()
        readdir.mockRestore()
      }
    },
  )
})

describe('read / write', () => {
  it('flushes all bytes, closes the file and only then publishes it', async () => {
    const h = host()
    const order: string[] = []
    const synced = watchTempSync(order)
    const rename = fs.rename
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (...args) => {
      order.push('rename')
      return rename(...args)
    })
    const data = new Uint8Array([0, 255, 42, 1])
    try {
      await h.handle({ id: 'demo', op: 'write', path: 'notes.bin', data })
      expect(synced).toHaveBeenCalledWith(expect.any(String), Buffer.from(data))
      expect(order).toEqual(['write', 'sync', 'close', 'rename'])
    } finally { spy.mockRestore() }
  })

  it('propagates the first busy rename on Windows and leaves an external update intact', async () => {
    const h = host()
    await expectSingleWindowsRename(path.join(h.pluginRoot('demo'), 'notes.json'),
      () => h.handle({ id: 'demo', op: 'write', path: 'notes.json', data: '{}' }))
    expect(await fs.readdir(h.pluginRoot('demo'))).toEqual(['notes.json'])
  })

  it('keeps the original bytes on sync failure and accepts the next queued write', async () => {
    const h = host()
    const write = (data: Uint8Array) => h.handle({ id: 'demo', op: 'write', path: 'notes.bin', data })
    const original = new Uint8Array([0, 255, 1])
    await write(original)
    const realpath = vi.spyOn(fs, 'realpath')
    let queued: Promise<unknown> | undefined
    let earlyChecks: number | undefined
    const synced = watchTempSync().mockImplementationOnce(async () => {
      realpath.mockClear()
      queued = write(new Uint8Array([2]))
      await new Promise<void>(resolve => setImmediate(resolve))
      earlyChecks = realpath.mock.calls.length
      throw new Error('fsync failed')
    }).mockImplementationOnce(async () => {
      expect(await fs.readFile(path.join(h.pluginRoot('demo'), 'notes.bin'))).toEqual(Buffer.from(original))
    })
    try {
      await expect(write(new Uint8Array([42]))).rejects.toThrow('fsync failed')
      await queued
      expect(earlyChecks).toBe(0)
      expect(realpath).toHaveBeenCalled()
      expect(synced.mock.calls.map(([, bytes]) => [...bytes])).toEqual([[42], [2]])
    } finally { realpath.mockRestore() }
    expect(await fs.readdir(h.pluginRoot('demo'))).toEqual(['notes.bin'])
    expect(await h.handle({ id: 'demo', op: 'readBytes', path: 'notes.bin' })).toEqual(new Uint8Array([2]))
  })

  it('round-trips text and bytes, creating folders on demand', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'drafts/a.json', data: '{"x":1}' })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'drafts/a.json' })).toBe('{"x":1}')
    await h.handle({ id: 'demo', op: 'write', path: 'cache/shot.png', data: new Uint8Array([1, 2, 3]) })
    const b = await h.handle({ id: 'demo', op: 'readBytes', path: 'cache/shot.png' }) as Uint8Array
    expect([...b]).toEqual([1, 2, 3])
    expect(await fs.readFile(path.join(base, 'demo', 'drafts', 'a.json'), 'utf8')).toBe('{"x":1}')
  })

  it('appends, and concurrent writes to one file all land in order', async () => {
    const h = host()
    await Promise.all([1, 2, 3, 4].map((n) => h.handle({ id: 'demo', op: 'append', path: 'log.txt', data: `${n}\n` })))
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'log.txt' })).toBe('1\n2\n3\n4\n')
    await Promise.all(['a', 'b', 'c'].map((x) => h.handle({ id: 'demo', op: 'write', path: 'w.txt', data: x })))
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'w.txt' })).toBe('c')
    expect((await fs.readdir(path.join(base, 'demo'))).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('missing → null; any other read error is thrown, not treated as empty', async () => {
    const h = host()
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'nope.txt' })).toBeNull()
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'nope.txt' })).toBeNull()
    await h.handle({ id: 'demo', op: 'write', path: 'dir/x.txt', data: 'x' })
    await expect(h.handle({ id: 'demo', op: 'readText', path: 'dir' })).rejects.toThrow() // EISDIR ≠ 没有
  })

  it('rejects paths that leave the folder, bad ids and the reserved vaults/ folder', async () => {
    const h = host()
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', '/a', '\\a', 'C:/x', 'c:\\x', '\\\\srv\\x', '//srv/x', 'a//b', './a', '', 'vaults/x']) {
      await expect(h.handle({ id: 'demo', op: 'write', path: bad, data: 'x' }), bad).rejects.toThrow()
    }
    await expect(h.handle({ id: '../demo', op: 'readText', path: 'a' })).rejects.toThrow('Invalid plugin id')
    await expect(h.handle({ id: 'Demo', op: 'readText', path: 'a' })).rejects.toThrow('Invalid plugin id')
    await expect(h.handle({ id: 'demo', op: 'remove', path: '' })).rejects.toThrow()
    expect(await h.handle({ id: 'demo', op: 'list', path: 'missing/' })).toEqual([]) // 末尾斜杠照收
  })

  it('refuses to follow a symlink planted inside the folder that points outside', async () => {
    const h = host()
    const outside = path.join(tmp, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'secret.txt'), 'S')
    await fs.mkdir(path.join(base, 'demo'), { recursive: true })
    await fs.symlink(outside, path.join(base, 'demo', 'link'))
    await expect(h.handle({ id: 'demo', op: 'readText', path: 'link/secret.txt' })).rejects.toThrow('leaves its folder')
    await expect(h.handle({ id: 'demo', op: 'write', path: 'link/new.txt', data: 'x' })).rejects.toThrow('leaves its folder')
    await expect(fs.access(path.join(outside, 'new.txt'))).rejects.toThrow()
    expect(await h.handle({ id: 'demo', op: 'list' })).toEqual([]) // 软链不列
  })
})

describe('list / stat / move / remove', () => {
  it('lists one level, sorted, hiding temp files and the vault partition', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'b.txt', data: 'bb' })
    await h.handle({ id: 'demo', op: 'write', path: 'a/inner.txt', data: 'x' })
    await h.handle({ id: 'demo', vault, op: 'write', path: 'v.txt', data: 'v' })
    await fs.writeFile(path.join(base, 'demo', 'c.txt.tmp-1-2'), 'half')
    const top = await h.handle({ id: 'demo', op: 'list' }) as Array<{ name: string; kind: string; size: number; path: string }>
    expect(top.map((e) => [e.name, e.kind, e.size])).toEqual([['a', 'folder', 0], ['b.txt', 'file', 2]])
    const inner = await h.handle({ id: 'demo', op: 'list', path: 'a' }) as Array<{ path: string }>
    expect(inner.map((e) => e.path)).toEqual(['a/inner.txt'])
    expect(await h.handle({ id: 'demo', op: 'list', path: 'missing' })).toEqual([])
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'a' })).toMatchObject({ kind: 'folder', size: 0 })
  })

  it('moves without overwriting, refuses a folder into itself, removes recursively', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'a/x.txt', data: 'x' })
    await h.handle({ id: 'demo', op: 'write', path: 'b.txt', data: 'b' })
    await expect(h.handle({ id: 'demo', op: 'move', path: 'a/x.txt', to: 'b.txt' })).rejects.toThrow('already exists')
    await expect(h.handle({ id: 'demo', op: 'move', path: 'a', to: 'a/sub' })).rejects.toThrow('into itself')
    await h.handle({ id: 'demo', op: 'move', path: 'a', to: 'z/a2' })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'z/a2/x.txt' })).toBe('x')
    await h.handle({ id: 'demo', op: 'remove', path: 'z' })
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'z' })).toBeNull()
    await h.handle({ id: 'demo', op: 'remove', path: 'never-existed' }) // 不存在照样成功
  })
})

describe('review fixes (2026-11-26 Codex)', () => {
  it('reserved names are case-insensitive; the vault layer reserves .forsion-imports', async () => {
    const h = host()
    await expect(h.handle({ id: 'demo', op: 'write', path: 'Vaults/x/state.json', data: 'x' })).rejects.toThrow(TypeError)
    await expect(h.handle({ id: 'demo', vault, op: 'write', path: '.forsion-imports/m.json', data: '{}' })).rejects.toThrow(TypeError)
    await expect(h.handle({ id: 'demo', vault, op: 'remove', path: '.Forsion-Imports' })).rejects.toThrow(TypeError)
    await h.handle({ id: 'demo', op: 'write', path: '.forsion-imports/ok.json', data: '1' }) // 跟应用那层不保留它
  })

  it('a file whose name starts with ".." is a normal file, not an escape', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: '..drafts', data: 'd' })
    expect(await h.handle({ id: 'demo', op: 'readText', path: '..drafts' })).toBe('d')
    await h.handle({ id: 'demo', op: 'remove', path: '..drafts' })
    expect(resolvePluginDataAsset(base, '/demo/..drafts')).toBe(path.join(base, 'demo', '..drafts'))
  })

  it('concurrent moves to the same target: exactly one wins, nothing is overwritten', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'a', data: 'A' })
    await h.handle({ id: 'demo', op: 'write', path: 'b', data: 'B' })
    const r = await Promise.allSettled([h.handle({ id: 'demo', op: 'move', path: 'a', to: 'out' }), h.handle({ id: 'demo', op: 'move', path: 'b', to: 'out' })])
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected'])
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'out' })).toBe('A')
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'b' })).toBe('B')
  })

  it('write then append under a different letter case keep their order (one queue per plugin)', async () => {
    const h = host()
    await Promise.all([
      h.handle({ id: 'demo', op: 'write', path: 'log.txt', data: 'base\n' }),
      h.handle({ id: 'demo', op: 'append', path: 'log.txt', data: 'tail\n' }),
    ])
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'log.txt' })).toBe('base\ntail\n')
  })

  it('clear cache leaves a regular file named cache alone and does not follow a vaults symlink', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'cache', data: 'KEEP' })
    const outside = path.join(tmp, 'elsewhere')
    await fs.mkdir(path.join(outside, 'proj', 'cache'), { recursive: true })
    await fs.writeFile(path.join(outside, 'proj', 'cache', 'x'), 'X')
    await fs.symlink(outside, path.join(base, 'demo', 'vaults'))
    expect(await h.handle({ id: 'demo', op: 'usage' })).toMatchObject({ cacheBytes: 0 })
    await h.handle({ id: 'demo', op: 'clearCache' })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'cache' })).toBe('KEEP')
    expect(await fs.readFile(path.join(outside, 'proj', 'cache', 'x'), 'utf8')).toBe('X')
  })

  it('two imports of the same migration run one after the other: the second is already-done', async () => {
    const h = host()
    await fs.mkdir(path.join(vault, 'Plugins', 'demo', 'd'), { recursive: true })
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'd', 'a'), 'A')
    const req = (to: string) => ({ id: 'demo', op: 'import' as const, vault, from: 'Plugins/demo/d', to, migration: 'same', allowed: ['Plugins/demo'], into: 'app' as const })
    const [a, b] = await Promise.all([h.handle(req('one')), h.handle(req('two'))]) as Array<{ status: string }>
    expect([a.status, b.status]).toEqual(['complete', 'already-done'])
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'two' })).toBeNull()
  })

  it('an unrecognised record or a non-folder .forsion-imports rejects instead of re-running', async () => {
    const h = host()
    await fs.mkdir(path.join(vault, 'Plugins', 'demo'), { recursive: true })
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'a'), 'A')
    const layer = path.join(base, 'demo', 'vaults', storageVaultKey(vault))
    const req = (migration: string) => ({ id: 'demo', op: 'import' as const, vault, from: 'Plugins/demo/a', to: 'a', migration, allowed: ['Plugins/demo'], into: 'app' as const })
    await fs.mkdir(path.join(layer, '.forsion-imports'), { recursive: true })
    await fs.writeFile(path.join(layer, '.forsion-imports', 'm1.json'), '{}')
    await expect(h.handle(req('m1'))).rejects.toThrow('Unrecognised import record')
    await fs.rm(path.join(layer, '.forsion-imports'), { recursive: true })
    await fs.writeFile(path.join(layer, '.forsion-imports'), 'not a folder')
    await expect(h.handle(req('m2'))).rejects.toThrow()
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'a' })).toBeNull() // 什么都没复制
  })
})

describe('hostPath (absolute path for the Agent)', () => {
  it('returns the absolute path in either layer without creating anything; escapes and symlinks still reject', async () => {
    const h = host()
    expect(await h.handle({ id: 'demo', op: 'hostPath' })).toBe(path.join(base, 'demo'))
    expect(await h.handle({ id: 'demo', op: 'hostPath', path: 'tools/run.sh' })).toBe(path.join(base, 'demo', 'tools', 'run.sh'))
    expect(await h.handle({ id: 'demo', vault, op: 'hostPath', path: 'jobs' })).toBe(path.join(base, 'demo', 'vaults', storageVaultKey(vault), 'jobs'))
    await expect(fs.access(path.join(base, 'demo'))).rejects.toThrow() // 只算路径,不建文件夹
    await expect(h.handle({ id: 'demo', op: 'hostPath', path: '../x' })).rejects.toThrow(TypeError)
    await expect(h.handle({ id: 'demo', op: 'hostPath', path: 'Vaults/x' })).rejects.toThrow(TypeError)
    const outside = path.join(tmp, 'outside')
    await fs.mkdir(outside)
    await fs.mkdir(path.join(base, 'demo'), { recursive: true })
    await fs.symlink(outside, path.join(base, 'demo', 'link'))
    await expect(h.handle({ id: 'demo', op: 'hostPath', path: 'link/x' })).rejects.toThrow('leaves its folder')
  })

  it('answers an absolute path even when the data home is given as a relative path', async () => {
    const rel = path.relative(process.cwd(), base)
    expect(path.isAbsolute(rel)).toBe(false)
    const h = createPluginStorageHost({ base: () => rel, vaultRoot: () => current, openFolder: () => {} })
    expect(await h.handle({ id: 'demo', op: 'hostPath', path: 'tools' })).toBe(path.join(base, 'demo', 'tools'))
    await expect(h.handle({ id: 'demo', op: 'hostPath', path: null as unknown as string })).rejects.toThrow(TypeError) // null 不当根
  })
})

describe('vault layer', () => {
  it('lives under vaults/<key>/, is invisible from the app layer, and refuses once the vault changed', async () => {
    const h = host()
    await h.handle({ id: 'demo', vault, op: 'write', path: 'state.json', data: '1' })
    expect(await fs.readFile(path.join(base, 'demo', 'vaults', storageVaultKey(vault), 'state.json'), 'utf8')).toBe('1')
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'state.json' })).toBeNull()
    current = path.join(tmp, 'other')
    await expect(h.handle({ id: 'demo', vault, op: 'readText', path: 'state.json' })).rejects.toThrow('Vault changed')
    current = null
    await expect(h.handle({ id: 'demo', vault, op: 'write', path: 'x', data: '1' })).rejects.toThrow('Vault changed')
  })
})

describe('usage / clearCache / reveal', () => {
  it('counts both layers and clears only cache/ folders', async () => {
    const h = host()
    expect(await h.handle({ id: 'demo', op: 'usage' })).toEqual({ bytes: 0, cacheBytes: 0 })
    await h.handle({ id: 'demo', op: 'write', path: 'keep.txt', data: '12345' })
    await h.handle({ id: 'demo', op: 'write', path: 'cache/a.bin', data: new Uint8Array(10) })
    await h.handle({ id: 'demo', vault, op: 'write', path: 'cache/b.bin', data: new Uint8Array(7) })
    await h.handle({ id: 'demo', vault, op: 'write', path: 'v.txt', data: 'abc' })
    expect(await h.handle({ id: 'demo', op: 'usage' })).toEqual({ bytes: 25, cacheBytes: 17 })
    expect(await h.handle({ id: 'demo', op: 'clearCache' })).toEqual({ bytes: 8, cacheBytes: 0 })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'keep.txt' })).toBe('12345')
    expect(await h.handle({ id: 'demo', vault, op: 'readText', path: 'v.txt' })).toBe('abc')
  })

  it('reveal opens the folder only when it exists', async () => {
    const h = host()
    expect(await h.handle({ id: 'demo', op: 'reveal' })).toBe(false)
    await h.handle({ id: 'demo', op: 'write', path: 'a', data: '1' })
    expect(await h.handle({ id: 'demo', op: 'reveal' })).toBe(true)
    expect(opened).toEqual([path.join(base, 'demo')])
  })
})

describe('importFromVault', () => {
  const imp = (over: Record<string, unknown> = {}) => ({
    id: 'demo', op: 'import' as const, vault, from: 'Plugins/demo/drafts', to: 'drafts', migration: 'drafts-v1',
    allowed: ['Plugins/demo'], into: 'app' as const, ...over,
  })

  beforeEach(async () => {
    await fs.mkdir(path.join(vault, 'Plugins', 'demo', 'drafts', 'sub'), { recursive: true })
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'drafts', 'a.json'), 'A')
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'drafts', 'sub', 'b.png'), 'B')
  })

  it('imports read-only and writable files on Windows without reopening a copy for writing', async () => {
    const h = host()
    const from = 'Plugins/demo/Notes'
    const dir = path.join(vault, from)
    const a = path.join(dir, 'a.json')
    const b = path.join(dir, 'b.json')
    await fs.mkdir(dir)
    await fs.writeFile(a, '{"a":1}')
    await fs.chmod(a, 0o444)
    await fs.writeFile(b, '{"b":2}')
    const modes = async () => Promise.all([a, b].map(async file => (await fs.stat(file)).mode))
    const before = await modes()
    expect(before[0] & 0o222).toBe(0)
    expect(before[1] & 0o200).toBeTruthy()

    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const open = fs.open
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      if (path.basename(String(args[0])).startsWith('a.json.tmp-') && args[1] === 'r+') {
        throw Object.assign(new Error('Read-only copy'), { code: 'EACCES' })
      }
      return open(...args)
    })
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      expect(await h.handle(imp({ from }))).toEqual({ status: 'complete', copied: 2, skipped: [] })
      expect(await h.handle(imp({ from }))).toEqual({ status: 'already-done', copied: 2, skipped: [] })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      spy.mockRestore()
    }
    expect(await modes()).toEqual(before)
    for (const [file, text] of [[a, '{"a":1}'], [b, '{"b":2}']]) {
      expect(await fs.readFile(file, 'utf8')).toBe(text)
      expect(await fs.readFile(path.join(h.pluginRoot('demo'), 'drafts', path.basename(file)), 'utf8')).toBe(text)
    }
    const log = path.join(h.pluginRoot('demo'), 'vaults', storageVaultKey(vault), '.forsion-imports', 'drafts-v1.json')
    expect(JSON.parse(await fs.readFile(log, 'utf8'))).toMatchObject({ status: 'complete', from, copied: 2 })
  })

  it('does not publish a copy or record completion if syncing the creating handle fails', async () => {
    const h = host()
    const source = 'Plugins/demo/drafts/a.json'
    const request = imp({ from: source, to: 'notes.json' })
    const error = Object.assign(new Error('fsync failed'), { code: 'EIO' })
    const open = fs.open
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[1] === 'wx' && path.basename(String(args[0])).startsWith('notes.json.tmp-')) {
        handle.sync = async () => {
          expect(await fs.readFile(args[0], 'utf8')).toBe('A')
          throw error
        }
      }
      return handle
    })
    try {
      await expect(h.handle(request)).rejects.toBe(error)
    } finally { spy.mockRestore() }
    expect(await fs.readdir(h.pluginRoot('demo'))).toEqual([])
    expect(await fs.readFile(path.join(vault, source), 'utf8')).toBe('A')
    expect(await h.handle(request)).toEqual({ status: 'complete', copied: 1, skipped: [] })
    expect(await fs.readFile(path.join(h.pluginRoot('demo'), 'notes.json'), 'utf8')).toBe('A')
    expect(await h.handle(request)).toMatchObject({ status: 'already-done' })
  })

  it('retries an import when syncing its completion record fails', async () => {
    const h = host()
    const synced = watchTempSync().mockImplementation((file) => {
      if (path.basename(file).startsWith('drafts-v1.json.tmp-')) throw new Error('fsync failed')
    })
    await expect(h.handle(imp())).rejects.toThrow('fsync failed')
    expect(synced.mock.calls.slice(0, 2).map(([, bytes]) => bytes.toString()).sort()).toEqual(['A', 'B'])
    expect(await fs.readdir(path.dirname(synced.mock.calls[2][0]))).toEqual([])
    synced.mockImplementation(() => {})
    expect(await h.handle(imp())).toEqual({ status: 'complete', copied: 2, skipped: [] })
    expect(await h.handle(imp())).toMatchObject({ status: 'already-done' })
    expect(synced).toHaveBeenCalledTimes(4)
  })

  it('copies once, keeps the originals, and reports already-done afterwards', async () => {
    const h = host()
    expect(await h.handle(imp())).toEqual({ status: 'complete', copied: 2, skipped: [] })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'drafts/sub/b.png' })).toBe('B')
    expect(await fs.readFile(path.join(vault, 'Plugins', 'demo', 'drafts', 'a.json'), 'utf8')).toBe('A') // 原件留着
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'drafts', 'c.json'), 'C')
    expect(await h.handle(imp())).toEqual({ status: 'already-done', copied: 2, skipped: [] })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'drafts/c.json' })).toBeNull()
    const log = JSON.parse(await fs.readFile(path.join(base, 'demo', 'vaults', storageVaultKey(vault), '.forsion-imports', 'drafts-v1.json'), 'utf8'))
    expect(log).toMatchObject({ status: 'complete', copied: 2, from: 'Plugins/demo/drafts', to: 'drafts' })
    // 完成记录不出现在库那一层的列表里
    expect(await h.handle({ id: 'demo', vault, op: 'list' })).toEqual([])
  })

  it('never overwrites a target with different content; same content counts as copied', async () => {
    const h = host()
    await h.handle({ id: 'demo', op: 'write', path: 'drafts/a.json', data: 'MINE' })
    await h.handle({ id: 'demo', op: 'write', path: 'drafts/sub/b.png', data: 'B' })
    expect(await h.handle(imp())).toEqual({ status: 'complete', copied: 1, skipped: ['drafts/a.json'] })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'drafts/a.json' })).toBe('MINE')
  })

  it('missing source → missing, nothing recorded (a later run still imports)', async () => {
    const h = host()
    expect(await h.handle(imp({ from: 'Plugins/demo/none' }))).toEqual({ status: 'missing', copied: 0, skipped: [] })
    expect(await h.handle(imp({ from: 'Plugins/demo/none', migration: 'drafts-v1' }))).toMatchObject({ status: 'missing' })
    expect(await h.handle(imp())).toMatchObject({ status: 'complete', copied: 2 })
  })

  it('an unreadable completion record is an error, not "never done"', async () => {
    const h = host()
    const logDir = path.join(base, 'demo', 'vaults', storageVaultKey(vault), '.forsion-imports')
    await fs.mkdir(logDir, { recursive: true })
    await fs.writeFile(path.join(logDir, 'drafts-v1.json'), '') // 零字节(断电)
    await expect(h.handle(imp())).rejects.toThrow()
    expect(await h.handle({ id: 'demo', op: 'stat', path: 'drafts' })).toBeNull()
  })

  it('only reads from this plugin\'s own folders, validates the id, and checks the vault', async () => {
    const h = host()
    await fs.mkdir(path.join(vault, 'Notes'), { recursive: true })
    await expect(h.handle(imp({ from: 'Notes' }))).rejects.toThrow('working folder')
    await expect(h.handle(imp({ from: 'Plugins/demo-evil' }))).rejects.toThrow('working folder')
    await expect(h.handle(imp({ from: 'Plugins/demo/../../x' }))).rejects.toThrow()
    await expect(h.handle(imp({ migration: '../x' }))).rejects.toThrow('Invalid migration id')
    await expect(h.handle(imp({ vault: path.join(tmp, 'other') }))).rejects.toThrow('Vault changed')
  })

  it('imports a single file to a file path, and into the vault layer', async () => {
    const h = host()
    expect(await h.handle(imp({ from: 'Plugins/demo/drafts/a.json', to: 'one.json', migration: 'one' }))).toMatchObject({ status: 'complete', copied: 1 })
    expect(await h.handle({ id: 'demo', op: 'readText', path: 'one.json' })).toBe('A')
    await expect(h.handle(imp({ from: 'Plugins/demo/drafts/a.json', to: '', migration: 'two' }))).rejects.toThrow('target file path')
    expect(await h.handle(imp({ into: 'vault', to: '', migration: 'v' }))).toMatchObject({ status: 'complete', copied: 2 })
    expect(await h.handle({ id: 'demo', vault, op: 'readText', path: 'a.json' })).toBe('A')
  })

  it('does not write into reserved folders (vaults/ on the app layer)', async () => {
    const h = host()
    await fs.mkdir(path.join(vault, 'Plugins', 'demo', 'vaults'), { recursive: true })
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'vaults', 'x.txt'), 'X')
    const r = await h.handle(imp({ from: 'Plugins/demo', to: '', migration: 'all' })) as { skipped: string[] }
    expect(r.skipped).toContain('vaults/x.txt')
    await expect(fs.access(path.join(base, 'demo', 'vaults', 'x.txt'))).rejects.toThrow()
  })
})

describe('online library (deps.onlineRoot, vault sync step 3)', () => {
  const CLOUD = 'cloud://vault-1/lib-1'
  let online: string | null = null
  const onlineHost = () => createPluginStorageHost({ base: () => base, vaultRoot: () => current, onlineRoot: () => online })
  beforeEach(() => { online = null })

  it('onlineRoot null (or not given) = the local vault, exactly as before', async () => {
    const h = onlineHost()
    await h.handle({ id: 'demo', vault, op: 'write', path: 'a.txt', data: 'x' })
    expect(await h.handle({ id: 'demo', vault, op: 'hostPath', path: 'a.txt' })).toBe(path.join(base, 'demo', 'vaults', storageVaultKey(vault), 'a.txt'))
    await expect(h.handle({ id: 'demo', vault: CLOUD, op: 'readText', path: 'a.txt' })).rejects.toThrow('Vault changed')
  })

  it('online: the vault layer only takes the online root and lives in local plugin data; the local root is refused', async () => {
    online = CLOUD
    const h = onlineHost()
    await expect(h.handle({ id: 'demo', vault, op: 'write', path: 'a.txt', data: 'x' })).rejects.toThrow('Vault changed')
    await h.handle({ id: 'demo', vault: CLOUD, op: 'write', path: 'a.txt', data: 'online' })
    expect(await h.handle({ id: 'demo', vault: CLOUD, op: 'readText', path: 'a.txt' })).toBe('online')
    expect(await fs.readFile(path.join(base, 'demo', 'vaults', storageVaultKey(CLOUD), 'a.txt'), 'utf8')).toBe('online')
    expect(await h.handle({ id: 'demo', vault: CLOUD, op: 'list' })).toMatchObject([{ name: 'a.txt' }])
  })

  it('online: hostPath is null for the vault layer (still gated), the app layer keeps its path', async () => {
    online = CLOUD
    const h = onlineHost()
    expect(await h.handle({ id: 'demo', vault: CLOUD, op: 'hostPath' })).toBeNull()
    expect(await h.handle({ id: 'demo', vault: CLOUD, op: 'hostPath', path: 'x/y.txt' })).toBeNull()
    await expect(h.handle({ id: 'demo', vault, op: 'hostPath' })).rejects.toThrow('Vault changed') // 闸照过
    await expect(h.handle({ id: 'demo', vault: CLOUD, op: 'hostPath', path: '../x' })).rejects.toThrow()
    await expect(h.handle({ id: 'Bad', vault: CLOUD, op: 'hostPath' })).rejects.toThrow('Invalid plugin id')
    expect(await h.handle({ id: 'demo', op: 'hostPath', path: 'x.txt' })).toBe(path.join(base, 'demo', 'x.txt'))
    await expect(fs.stat(path.join(base, 'demo'))).rejects.toThrow() // 只算路径,不建文件夹
  })

  it('online: import rejects with the fixed error (never "missing"), whatever vault it names; nothing is recorded', async () => {
    await fs.mkdir(path.join(vault, 'Plugins', 'demo'), { recursive: true })
    await fs.writeFile(path.join(vault, 'Plugins', 'demo', 'a.json'), 'a')
    online = CLOUD
    const h = onlineHost()
    for (const v of [CLOUD, vault]) for (const from of ['Plugins/demo', 'Plugins/nothing-here']) {
      await expect(h.handle({ id: 'demo', op: 'import', vault: v, from, to: '', migration: 'm1', allowed: ['Plugins'], into: 'vault' })).rejects.toThrow(STORAGE_IMPORT_NEEDS_LOCAL)
    }
    await expect(fs.stat(path.join(base, 'demo'))).rejects.toThrow()
    online = null
    expect(await h.handle({ id: 'demo', op: 'import', vault, from: 'Plugins/demo', to: '', migration: 'm1', allowed: ['Plugins'], into: 'vault' })).toMatchObject({ status: 'complete', copied: 1 })
  })
})

describe('resolvePluginDataAsset', () => {
  it('maps <id>/<path> into the folder and rejects escapes', () => {
    expect(resolvePluginDataAsset(base, '/demo/cache/a.png')).toBe(path.join(base, 'demo', 'cache', 'a.png'))
    expect(resolvePluginDataAsset(base, `/demo/vaults/${storageVaultKey(vault)}/x.png`)).toBe(path.join(base, 'demo', 'vaults', storageVaultKey(vault), 'x.png'))
    for (const bad of ['/demo', '/demo/', '/../x', '/demo/../other/x', '/Demo/x', '/demo/a//b']) expect(resolvePluginDataAsset(base, bad), bad).toBeNull()
  })
})

it('waits for a queued vault record write before reading it from another window', async () => {
  const h = host()
  const target = { id: 'demo', vault, path: 'review/d.json' }
  const write = h.handle({ ...target, op: 'write', data: 'saved' })
  const read = h.handle({ ...target, op: 'readText' })
  await write
  expect(await read).toBe('saved')
})

it('rejects a record read when the vault changes during resolution', async () => {
  const h = host()
  const target = { id: 'demo', vault, path: 'review/d.json' }
  await h.handle({ ...target, op: 'write', data: 'saved' })
  const pending = h.handle({ ...target, op: 'readText' })
  current = path.join(tmp, 'other')
  await expect(pending).rejects.toThrow(/Vault changed/)
})
