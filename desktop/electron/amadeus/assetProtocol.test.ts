/**
 * 桌面的资源协议处理器对「笔记里的图片引用」到底取哪个文件(2026-10-10)。
 * 真处理器(registerAssetProtocol 交给 protocol.handle 的那个函数)+ 临时目录里的真文件;
 * 地址由共享接缝现拼(toDisplayMarkdown),和编辑器里 <img> 的 src 是同一个。
 *
 * 钉住三件事:
 *   · 带路径的地址只做**精确**匹配 —— 没有「页目录找不到就退回库根」这一步(那是 ipc 侧 resolveAttachment 的行为,
 *     <img> 不走它);全库按文件名找只对不带 `/` 的裸文件名生效。
 *   · 地址里的 `..` 按词法折叠(`notes/../attachments/x.png` = 库根的 `attachments/x.png`),折叠后逃出库根 = 403。
 *   · 所以落盘写法必须自己指得准:页目录之外的引用存成 `../…`(shared/amadeus/assets.ts 的 relFrom),
 *     重开后才取得到同一个文件。
 */
import { promises as fs, type BigIntStats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import chokidar from 'chokidar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ handler: null as null | ((req: Request) => Promise<Response>) }))
vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: (_scheme: string, fn: (req: Request) => Promise<Response>) => { env.handler = fn },
  },
}))

import { ONLINE_ASSET_PLACEHOLDER, videoClipUrl, toAssetUrl, toDisplayMarkdown, toStoredMarkdown } from '@amadeus-shared/assets'
import { registerAssetProtocol } from './assetProtocol'
import { VaultManager } from './fs/vaultManager'
import { VaultWatcher } from './fs/watcher'

let root = ''
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-asset-proto-'))
  await fs.mkdir(path.join(root, 'attachments'), { recursive: true })
  await fs.mkdir(path.join(root, 'notes'), { recursive: true })
  await fs.writeFile(path.join(root, 'attachments', 'x.png'), 'ROOT')
  await fs.writeFile(path.join(root, 'notes', 'note.md'), '# note\n')
  registerAssetProtocol(() => root)
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

/** 一行落盘的 markdown 在 `pageDir` 这篇笔记里显示时,<img> 去取的结果。 */
async function load(stored: string, pageDir: string): Promise<{ status: number; body: string }> {
  const src = /\]\(([^)\s]+)/.exec(toDisplayMarkdown(stored, pageDir))?.[1] ?? ''
  expect(src.startsWith('amadeus-asset://v/')).toBe(true) // 防空过:确实换成了协议地址
  const res = await env.handler!(new Request(src))
  return { status: res.status, body: res.ok ? await res.text() : '' }
}

describe('asset protocol: which file a note image resolves to', () => {
  it('页目录之下的引用:精确取到', async () => {
    await fs.mkdir(path.join(root, 'notes', '.amadeus'))
    await fs.writeFile(path.join(root, 'notes', '.amadeus', 'p.png'), 'PAGE')
    expect(await load('![](.amadeus/p.png)', 'notes')).toEqual({ status: 200, body: 'PAGE' })
  })

  it('`../` 引用:按词法折叠,取到页目录之外的那个文件;逃出库根 = 403', async () => {
    expect(await load('![](../attachments/x.png)', 'notes')).toEqual({ status: 200, body: 'ROOT' })
    expect((await load('![](../../secret.png)', 'notes')).status).toBe(403)
  })

  it('带路径的引用没有「退回库根」这一步:子文件夹笔记里的库内路径写法取不到库根的文件', async () => {
    // 盘上 `![](attachments/x.png)`、笔记在 notes/ —— 地址拼成 notes/attachments/x.png,那里没有文件。
    expect((await load('![](attachments/x.png)', 'notes')).status).toBe(404)
    // 那个位置恰好有同路径的另一个文件 → 显示的是它,不是库根那张。
    await fs.mkdir(path.join(root, 'notes', 'attachments'))
    await fs.writeFile(path.join(root, 'notes', 'attachments', 'x.png'), 'SHADOW')
    expect(await load('![](attachments/x.png)', 'notes')).toEqual({ status: 200, body: 'SHADOW' })
  })

  it('裸文件名才全库按名找(Obsidian 式的 ![[pic.png]])', async () => {
    const res = await env.handler!(new Request(toAssetUrl('x.png')))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('ROOT')
  })

  it('reuses a bare lookup but still serves a direct root path first', async () => {
    const get = async () => (await env.handler!(new Request(toAssetUrl('x.png')))).text()
    const reads = vi.spyOn(fs, 'readdir')
    expect(await get()).toBe('ROOT')
    const initial = reads.mock.calls.length
    expect(initial).toBeGreaterThan(0)
    expect(await get()).toBe('ROOT')
    await fs.writeFile(path.join(root, 'x.png'), 'DIRECT')
    expect(await get()).toBe('DIRECT')
    expect(reads).toHaveBeenCalledTimes(initial)
    await fs.unlink(path.join(root, 'x.png'))
    await fs.unlink(path.join(root, 'attachments', 'x.png'))
    expect((await env.handler!(new Request(toAssetUrl('x.png')))).status).toBe(404)
  })

  it('reuses the vault walk and follows a newly imported earlier match, moves and removals', async () => {
    const vault = new VaultManager()
    vault.setRoot(root)
    registerAssetProtocol(() => vault.getRoot(), undefined, undefined, vault.bareAttachments)
    const get = async () => (await env.handler!(new Request(toAssetUrl('photo.png')))).text()
    const [first, last] = await fs.readdir(root)
    await fs.writeFile(path.join(root, last, 'photo.png'), 'LATER')
    const reads = vi.spyOn(fs, 'readdir')
    expect(await get()).toBe('LATER')
    expect(await get()).toBe('LATER')
    expect(reads).toHaveBeenCalledTimes(3)
    await vault.writeAttachment('Page.md', 'Photo.PNG', Buffer.from('FIRST'), { mode: 'vault', folder: first })
    expect(await get()).toBe('FIRST')
    expect(await get()).toBe('FIRST')
    expect(reads).toHaveBeenCalledTimes(6)
    await vault.moveEntry(`${first}/Photo.PNG`, `${first}/other.png`)
    expect(await get()).toBe('LATER')
    await vault.removeEntry(last)
    expect((await env.handler!(new Request(toAssetUrl('photo.png')))).status).toBe(404)
  })

  it('rebuilds the index on a structure event even with unchanged directory metadata', async () => {
    const vault = new VaultManager()
    vault.setRoot(root)
    registerAssetProtocol(() => vault.getRoot(), undefined, undefined, vault.bareAttachments)
    const changes = new chokidar.FSWatcher()
    vi.spyOn(chokidar, 'watch').mockReturnValue(changes)
    const watcher = new VaultWatcher(vault, () => {}, () => {})
    watcher.start(root)
    try {
      const [first, last] = await fs.readdir(root)
      const dir = path.join(root, first)
      const earlier = path.join(dir, 'picture.png')
      const later = path.join(root, last, 'picture.png')
      await fs.writeFile(later, 'later')
      const lstat = fs.lstat.bind(fs)
      const frozen = await lstat(dir, { bigint: true })
      vi.spyOn(fs, 'lstat').mockImplementation(((file: string, opts?: { bigint: true }) =>
        file === dir && opts?.bigint ? Promise.resolve(frozen) : lstat(file, opts)) as never)
      const image = async () => (await env.handler!(new Request(toAssetUrl('picture.png')))).text()
      const reads = vi.spyOn(fs, 'readdir')
      expect(await image()).toBe('later')
      await fs.writeFile(earlier, 'earlier')
      changes.emit('add', earlier)
      expect(await image()).toBe('earlier')
      expect(reads).toHaveBeenCalledTimes(6)
    } finally {
      await watcher.close()
    }
  })

  it('does not follow a cached folder replaced by a link outside the vault', async () => {
    const dir = path.join(root, 'attachments')
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-outside-'))
    try {
      const stat = fs.stat.bind(fs)
      const before = await stat(root, { bigint: true })
      vi.spyOn(fs, 'stat').mockImplementation(((file: string, opts?: { bigint: true }) =>
        opts?.bigint && file === root ? Promise.resolve(before) : stat(file, opts)) as never)
      const lstat = fs.lstat.bind(fs)
      const frozen = await lstat(dir, { bigint: true })
      vi.spyOn(fs, 'lstat').mockImplementation(((file: string, opts?: { bigint: true }) =>
        file === dir && opts?.bigint ? Promise.resolve(frozen) : lstat(file, opts)) as never)
      const image = () => env.handler!(new Request(toAssetUrl('x.png')))
      expect(await (await image()).text()).toBe('ROOT')
      const moved = path.join(outside, 'Media')
      await fs.rename(dir, moved)
      await fs.symlink(moved, dir, 'junction')
      expect((await image()).status).toBe(404)
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects and closes a different file opened after a bare match was checked', async () => {
    const image = () => env.handler!(new Request(toAssetUrl('x.png')))
    expect(await (await image()).text()).toBe('ROOT')
    const other = await fs.open(path.join(root, 'notes', 'note.md'), 'r')
    try {
      vi.spyOn(fs, 'open').mockResolvedValueOnce(other)
      expect((await image()).status).toBe(404)
      expect(other.fd).toBe(-1)
    } finally {
      await other.close()
    }
  })

  it('streams a range from the checked handle and closes it when no body is served', async () => {
    const open = fs.open.bind(fs)
    const streams = vi.fn()
    const handles: fs.FileHandle[] = []
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await open(...args)
      const stream = file.createReadStream.bind(file)
      vi.spyOn(file, 'createReadStream').mockImplementation(options => {
        streams()
        return stream(options)
      })
      handles.push(file)
      return file
    })
    const image = (range: string) => env.handler!(new Request(toAssetUrl('x.png'), { headers: { range } }))
    const res = await image('bytes=1-2')
    expect(res.status).toBe(206)
    expect(await res.text()).toBe('OO')
    expect(streams).toHaveBeenCalledTimes(1)
    expect((await image('bytes=8-')).status).toBe(416)
    await fs.writeFile(path.join(root, 'attachments', 'x.png'), '')
    expect(await (await image('')).text()).toBe('')
    await vi.waitFor(() => expect(handles.map(file => file.fd)).toEqual([-1, -1, -1]))
  })

  it('⚠️存盘 → 重开取到的还是同一个文件:从别的文件夹贴进来的图(显示地址指着库根的 attachments/x.png)', async () => {
    // 编辑器里这张图的 src 就是它在原处的显示地址;存进 notes/ 下的笔记,再按落盘的那一行重开。
    const stored = toStoredMarkdown(`![](${toAssetUrl('attachments/x.png')})`, 'notes')
    expect(await load(stored, 'notes'), `落盘写成了 ${stored}`).toEqual({ status: 200, body: 'ROOT' })
    // 新位置恰好有同路径的另一个文件,也不许显示成它。
    await fs.mkdir(path.join(root, 'notes', 'attachments'))
    await fs.writeFile(path.join(root, 'notes', 'attachments', 'x.png'), 'SHADOW')
    expect(await load(stored, 'notes'), `落盘写成了 ${stored}`).toEqual({ status: 200, body: 'ROOT' })
  })

  describe('共享镜像里走出页面目录的相对路径', () => {
    const pageDir = '与我共享/页-1'
    const mapTo = (target: string | null) => registerAssetProtocol(() => root, (rel) => (rel.startsWith(`${pageDir}/`) ? target : null))

    beforeEach(async () => {
      await fs.mkdir(path.join(root, '与我共享', 'x-2'), { recursive: true })
      await fs.writeFile(path.join(root, '与我共享', 'x-2', 'x.png'), 'SHARED')
    })

    it('按绑定换到文件在镜像里的位置,存回去的引用一字不变', async () => {
      mapTo('与我共享/x-2/x.png')
      expect(await load('![](../资料/x.png)', pageDir)).toEqual({ status: 200, body: 'SHARED' })
      expect(toStoredMarkdown(toDisplayMarkdown('![](../资料/x.png)', pageDir), pageDir)).toBe('![](../资料/x.png)')
    })

    it('按镜像折叠会越出库根、或落到自己库的同路径文件时,仍按绑定取', async () => {
      mapTo('与我共享/x-2/x.png')
      expect(await load('![](../../../资料/x.png)', pageDir)).toEqual({ status: 200, body: 'SHARED' })
      expect(await load('![](../../attachments/x.png)', pageDir)).toEqual({ status: 200, body: 'SHARED' })
    })

    it('没有绑定覆盖 = 照原路径取;没装解析器的老 Extend 同样', async () => {
      mapTo(null)
      expect((await load('![](../资料/x.png)', pageDir)).status).toBe(404)
      await fs.mkdir(path.join(root, pageDir), { recursive: true })
      await fs.writeFile(path.join(root, pageDir, 'near.png'), 'NEAR')
      expect(await load('![](near.png)', pageDir)).toEqual({ status: 200, body: 'NEAR' })
      registerAssetProtocol(() => root)
      expect((await load('![](../资料/x.png)', pageDir)).status).toBe(404)
    })

    it('解析结果越出库根 = 403,指向目录 = 404', async () => {
      mapTo('../secret.png')
      expect((await load('![](../资料/x.png)', pageDir)).status).toBe(403)
      mapTo('与我共享/x-2')
      expect((await load('![](../资料/x.png)', pageDir)).status).toBe(404)
    })
  })
})

describe('asset protocol: plugin data folder (ctx.storage.url, 2026-11-26)', () => {
  const get = async (url: string, init?: RequestInit) => {
    const res = await env.handler!(new Request(url, init))
    return { status: res.status, body: res.ok ? await res.text() : '' }
  }
  let base = ''
  beforeEach(async () => {
    base = path.join(root, '..', `${path.basename(root)}-plugin-data`)
    await fs.mkdir(path.join(base, 'demo', 'cache'), { recursive: true })
    await fs.writeFile(path.join(base, 'demo', 'cache', 'shot 1.png'), 'SHOT')
    await fs.mkdir(path.join(base, 'other'), { recursive: true })
    await fs.writeFile(path.join(base, 'other', 'x.png'), 'OTHER')
    registerAssetProtocol(() => root, undefined, () => base)
  })
  afterEach(async () => { await fs.rm(base, { recursive: true, force: true }) })

  it('serves a file inside the plugin folder, with Range', async () => {
    expect(await get('amadeus-asset://plugin-data/demo/cache/shot%201.png')).toEqual({ status: 200, body: 'SHOT' })
    const res = await env.handler!(new Request('amadeus-asset://plugin-data/demo/cache/shot%201.png', { headers: { Range: 'bytes=1-2' } }))
    expect(res.status).toBe(206)
    expect(await res.text()).toBe('HO')
  })

  it('stays inside that plugin\'s folder: encoded ../, bad ids, folders and missing files', async () => {
    expect((await get('amadeus-asset://plugin-data/demo/%2E%2E%2Fother%2Fx.png')).status).toBe(403)
    expect((await get('amadeus-asset://plugin-data/demo/..%2F..%2Fsecret')).status).toBe(403)
    expect((await get('amadeus-asset://plugin-data/Demo/cache/shot%201.png')).status).toBe(403)
    expect((await get('amadeus-asset://plugin-data/demo/cache')).status).toBe(404)
    expect((await get('amadeus-asset://plugin-data/demo/nope.png')).status).toBe(404)
  })

  it('a symlink planted in the folder pointing outside is refused', async () => {
    await fs.writeFile(path.join(root, 'secret.txt'), 'SECRET')
    await fs.symlink(path.join(root, 'secret.txt'), path.join(base, 'demo', 'leak.txt'))
    expect((await get('amadeus-asset://plugin-data/demo/leak.txt')).status).toBe(403)
  })

  it('without a plugin data base (older wiring) the host is 404', async () => {
    registerAssetProtocol(() => root)
    expect((await get('amadeus-asset://plugin-data/demo/cache/shot%201.png')).status).toBe(404)
  })
})

it('never resolves an online asset placeholder against the parked local vault', async () => {
  const res = await env.handler!(new Request(`${ONLINE_ASSET_PLACEHOLDER}${encodeURIComponent('attachments/x.png')}`))
  expect(res.status).toBe(404)
})

describe('asset protocol: bare names share one walk of the vault', () => {
  const image = (name: string) => env.handler!(new Request(toAssetUrl(name)))
  const text = async (name: string) => (await image(name)).text()
  const status = async (name: string) => (await image(name)).status
  /** The two folders in the order a walk visits them. */
  const folders = async () => (await fs.readdir(root)).map(name => path.join(root, name))
  /** Every bigint lstat of `dir` returns what `change` makes of its current metadata. */
  async function freeze(dir: string, change: (s: BigIntStats) => void = () => {}) {
    const lstat = fs.lstat.bind(fs)
    const frozen = await lstat(dir, { bigint: true })
    change(frozen)
    vi.spyOn(fs, 'lstat').mockImplementation(((file: string, opts?: { bigint: true }) =>
      file === dir && opts?.bigint ? Promise.resolve(frozen) : lstat(file, opts)) as never)
  }

  it('for different names, spellings and names that do not exist', async () => {
    await fs.writeFile(path.join(root, 'notes', 'Photo.PNG'), 'PHOTO')
    for (const hidden of ['.hidden', 'node_modules']) {
      await fs.mkdir(path.join(root, hidden))
      await fs.writeFile(path.join(root, hidden, 'secret.png'), 'HIDDEN')
    }
    const reads = vi.spyOn(fs, 'readdir')
    expect(await Promise.all(['x.png', 'photo.png', 'X.PNG'].map(text))).toEqual(['ROOT', 'PHOTO', 'ROOT'])
    expect(await text('PHOTO.png')).toBe('PHOTO')
    expect(await Promise.all(['secret.png', 'missing.png', 'missing.png'].map(status))).toEqual([404, 404, 404])
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('and pick the same duplicate as an attachment lookup across folder moves, trash and restore', async () => {
    const vault = new VaultManager()
    vault.setRoot(root)
    registerAssetProtocol(() => vault.getRoot(), undefined, undefined, vault.bareAttachments)
    await fs.mkdir(path.join(root, 'notes', 'media'))
    await fs.writeFile(path.join(root, 'attachments', 'photo.png'), 'ATTACHMENTS')
    await fs.writeFile(path.join(root, 'notes', 'media', 'Photo.png'), 'MEDIA')
    const same = async () => {
      const abs = await vault.resolveAttachment('Page.md', 'photo.png')
      expect(await text('photo.png')).toBe(await fs.readFile(abs!, 'utf8'))
      return abs!
    }
    const first = await same()
    await vault.trashEntry(path.relative(root, first))
    expect(await same()).not.toBe(first)
    await vault.restoreTrash((await vault.listTrash())[0].name)
    expect(await same()).toBe(first)
    await vault.moveEntry('attachments', 'zz')
    await same()
  })

  it('and rebuild it once when an earlier duplicate appears without a watcher event', async () => {
    const [first, last] = await folders()
    await fs.writeFile(path.join(last, 'photo.png'), 'LATER')
    expect(await text('photo.png')).toBe('LATER')
    await fs.writeFile(path.join(first, 'photo.png'), 'EARLIER')
    const reads = vi.spyOn(fs, 'readdir')
    expect(await Promise.all(Array.from({ length: 5 }, () => text('photo.png')))).toEqual(Array(5).fill('EARLIER'))
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('and notice a duplicate added while the cached file is being checked', async () => {
    const [first, last] = await folders()
    const later = path.join(last, 'photo.png')
    await fs.writeFile(later, 'LATER')
    expect(await text('photo.png')).toBe('LATER')
    const lstat = fs.lstat.bind(fs)
    let added = false
    vi.spyOn(fs, 'lstat').mockImplementation((async (file: string, opts?: { bigint: true }) => {
      const stat = await lstat(file, opts)
      if (file === later && !added) {
        added = true
        await fs.writeFile(path.join(first, 'photo.png'), 'EARLIER')
      }
      return stat
    }) as never)
    expect(await text('photo.png')).toBe('EARLIER')
  })

  it('but walk again when a folder only reports whole seconds', async () => {
    const [first, last] = await folders()
    await fs.writeFile(path.join(last, 'photo.png'), 'LATER')
    await freeze(first, s => { s.ctimeNs = s.mtimeNs = 1_000_000_000n })
    expect(await text('photo.png')).toBe('LATER')
    await fs.writeFile(path.join(first, 'photo.png'), 'EARLIER')
    expect(await text('photo.png')).toBe('EARLIER')
  })

  it('and keep matches found before an unreadable folder', async () => {
    const [first, last] = await folders()
    await fs.writeFile(path.join(first, 'photo.png'), 'FIRST')
    await fs.writeFile(path.join(last, 'other.png'), 'OTHER')
    const readdir = fs.readdir.bind(fs)
    const reads = vi.spyOn(fs, 'readdir').mockImplementation((async (dir: string, opts: { withFileTypes: true }) => {
      if (dir === last) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return readdir(dir, opts)
    }) as never)
    expect(await text('photo.png')).toBe('FIRST')
    expect(await text('photo.png')).toBe('FIRST')
    expect(reads).toHaveBeenCalledTimes(3)
    expect(await status('other.png')).toBe(404)
    reads.mockRestore()
    expect(await text('other.png')).toBe('OTHER')
  })

  it('and keep it when only hidden image folders are written, which sync still hears about', async () => {
    const vault = new VaultManager()
    vault.setRoot(root)
    registerAssetProtocol(() => vault.getRoot(), undefined, undefined, vault.bareAttachments)
    await fs.mkdir(path.join(root, 'notes', '.amadeus'))
    const notify = vi.fn()
    vault.setMutationHooks(notify, () => {})
    const reads = vi.spyOn(fs, 'readdir')
    for (let i = 0; i < 3; i++) {
      await vault.writeAsset('notes/note.md', 'image.png', Buffer.from('new'))
      expect(await text('x.png')).toBe('ROOT')
    }
    expect(notify).toHaveBeenCalledTimes(3)
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('and drop a walk still running when the vault is switched', async () => {
    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-other-'))
    try {
      await fs.mkdir(path.join(other, 'work'))
      await fs.writeFile(path.join(other, 'work', 'x.png'), 'OTHER')
      const vault = new VaultManager()
      vault.setRoot(root)
      registerAssetProtocol(() => vault.getRoot(), undefined, undefined, vault.bareAttachments)
      const readdir = fs.readdir.bind(fs)
      vi.spyOn(fs, 'readdir').mockImplementationOnce((async (dir: string, opts: { withFileTypes: true }) => {
        const entries = await readdir(dir, opts)
        vault.setRoot(other)
        return entries
      }) as never)
      expect(await status('x.png')).toBe(404)
      expect(await text('x.png')).toBe('OTHER')
    } finally {
      await fs.rm(other, { recursive: true, force: true })
    }
  })
})

describe('asset protocol: a clip of a video ticket', () => {
  const T = 'vt_0123456789abcdef0123'
  const engine = async () => ({ url: 'http://127.0.0.1:9', token: 'k' })
  afterEach(() => vi.unstubAllGlobals())
  it('passes the asked range on to the engine with the login, and the part back', async () => {
    const asked = vi.fn(async (_url: string, _init: RequestInit) => new Response('bc', { status: 206, headers: { 'content-range': 'bytes 1-2/9', 'content-length': '2', 'set-cookie': 'no' } }))
    vi.stubGlobal('fetch', asked)
    registerAssetProtocol(() => null, undefined, undefined, undefined, engine)
    const got = await env.handler!(new Request(videoClipUrl(T, 3), { headers: { Range: 'bytes=1-2' } }))
    expect(got.status).toBe(206)
    expect(await got.text()).toBe('bc')
    expect(Object.fromEntries(got.headers)).toMatchObject({ 'content-range': 'bytes 1-2/9', 'content-type': 'video/mp4', 'access-control-allow-origin': '*' })
    expect(got.headers.get('set-cookie')).toBeNull()
    expect(asked.mock.calls[0][0]).toBe(`http://127.0.0.1:9/agent/video-tickets/${T}/clips/3`)
    expect(asked.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer k', Range: 'bytes=1-2' })
  })
  it('asks for nothing but one clip of one ticket, and tells gone from unreachable', async () => {
    const asked = vi.fn(async () => new Response('', { status: 404 }))
    vi.stubGlobal('fetch', asked)
    registerAssetProtocol(() => null, undefined, undefined, undefined, engine)
    for (const path of [`${T}/x`, `${T}/1/2`, `${T}/..%2f..%2fshoot`, 'vt_1/0', `${T}/1000`, `${T}`]) expect((await env.handler!(new Request(`amadeus-asset://video-clip/${path}`))).status).toBe(400)
    expect(asked).not.toHaveBeenCalled()
    expect((await env.handler!(new Request(videoClipUrl(T, 0)))).status).toBe(404)
    asked.mockResolvedValueOnce(new Response('', { status: 416, headers: { 'Content-Range': 'bytes */10' } }))
    const past = await env.handler!(new Request(videoClipUrl(T, 0), { headers: { range: 'bytes=99-' } }))
    expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */10'])
    asked.mockRejectedValue(new Error('refused'))
    expect((await env.handler!(new Request(videoClipUrl(T, 0)))).status).toBe(502)
    registerAssetProtocol(() => null, undefined, undefined, undefined, async () => null)
    expect((await env.handler!(new Request(videoClipUrl(T, 0)))).status).toBe(503)
  })
})
