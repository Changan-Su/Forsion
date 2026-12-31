/**
 * ctx.net.download 的主进程半边:真文件系统 + 假传输(最后一组换成真 TLS 服务)。
 *  ① 成功:内容一致、建缺的目录、进度、返回值,临时文件不留;
 *  ② 不覆盖:下载前就有、下载途中冒出来、不支持硬链接的卷,原文件都一个字节不动;
 *  ③ 不留半截:取消、断网、少字节、超限、空闲超时、磁盘写满、换库、窗口没了,每一种之后智库和开始前一模一样;
 *  ④ 路径:跑出智库、经符号链接跑出去、下载途中目录被换成链接、智库根不在了;
 *  ⑤ 联网检查和 ctx.net.request 同一套(未声明的域名、重定向到未声明的域名、解析到内网);
 *  ⑥ 并发上限、别的窗口停不了、sweep 只删没人要的临时文件。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import zlib from 'node:zlib'
import { createHttpsTransport, type NetHop, type NetTransport } from './pluginNet'
import { resolvesInside } from './amadeus/fs/docCommit'
import { createPluginDownloads, DOWNLOAD_MAX_BYTES, DOWNLOAD_STALE_MS, DOWNLOADS_PER_PLUGIN, DOWNLOADS_TOTAL, type DownloadDeps } from './pluginNetDownload'

const URL_ = 'https://files.example.com/a.bin'
let dir = '', root = '', active: string | null = ''
let committed: Array<[string, number]> = []
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'net-download-')))
  active = root = path.join(dir, 'vault')
  mkdirSync(root)
  writeFileSync(path.join(root, 'note.md'), 'mine')
  committed = []
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** 智库里的全部东西(含点开头的):路径 → 内容,目录记成 null。 */
function snapshot(at = root): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const e of readdirSync(at, { recursive: true, withFileTypes: true })) {
    const abs = path.join(e.parentPath, e.name)
    out[path.relative(at, abs).split(path.sep).join('/')] = e.isDirectory() ? null : e.isSymbolicLink() ? 'link' : readFileSync(abs, 'latin1')
  }
  return out
}
type Reply = { status?: number; headers?: Record<string, string>; body?: AsyncIterable<Uint8Array> | Uint8Array[] }
const fake = (route: (hop: NetHop) => Reply): NetTransport => async (hop) => {
  await new Promise<void>((resolve, reject) => { hop.lookup(hop.url.hostname, { all: true }, (e) => (e ? reject(e) : resolve())) })
  const r = route(hop)
  const body = Array.isArray(r.body) || !r.body ? (async function* () { for (const c of (r.body as Uint8Array[] | undefined) ?? []) yield c })() : r.body
  return { status: r.status ?? 200, headers: r.headers ?? {}, body, discard: () => {} }
}
/** 先给一段,然后等 gate:让测试在「下到一半」的时候动手。 */
function halfway(rest?: Uint8Array): { body: AsyncIterable<Uint8Array>; reached: Promise<void>; go: () => void } {
  let reach!: () => void, go!: () => void
  const reached = new Promise<void>((r) => { reach = r }), gate = new Promise<void>((r) => { go = r })
  return { reached, go, body: (async function* () { yield Buffer.from('first half,'); reach(); await gate; if (rest) yield rest })() }
}
function setup(transport: NetTransport, over: Partial<DownloadDeps> = {}) {
  const downloads = createPluginDownloads({
    patternsFor: async () => ['files.example.com', 'cdn.example.com', 'inside.example.com'],
    resolve: async (h) => [{ address: h === 'inside.example.com' ? '192.168.1.4' : '93.184.216.34', family: 4 }],
    transport,
    vault: {
      root: () => active,
      resolve: (rel) => {
        const abs = path.resolve(root, rel), r = path.relative(root, abs)
        if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('escapes')
        return { abs, rel: r.split(path.sep).join('/') }
      },
      resolvesInside,
      publish: async (_owner, at, _rel, fn) => { if (active !== at) throw new Error('vault changed'); await fn() },
      committed: (rel, bytes) => { committed.push([rel, bytes]) },
    },
    ...over,
  })
  let n = 0
  const get = (rel: unknown = 'Files/a.bin', o: { url?: string; init?: unknown; owner?: number; id?: string; plugin?: string; onProgress?: (p: { bytes: number; total: number | null }) => void } = {}) =>
    downloads.run(o.owner ?? 1, o.id ?? `d${n++}`, o.plugin ?? 'my-plugin', o.url ?? URL_, rel, o.init ?? {}, o.onProgress ?? (() => {}))
  return { downloads, get }
}

describe('① a finished download', () => {
  it('streams into place, creates missing folders and reports progress', async () => {
    const parts = [Buffer.from('ab'), Buffer.from([0, 255]), Buffer.from('cd')]
    const hops: NetHop[] = []
    const { get } = setup(fake((hop) => { hops.push(hop); return { headers: { 'content-length': '6', 'content-type': 'image/png' }, body: parts } }))
    const seen: unknown[] = []
    expect(await get('./Assets//deep/a.png', { onProgress: (p) => seen.push(p) })).toEqual({ ok: true, path: 'Assets/deep/a.png', bytes: 6, contentType: 'image/png' })
    expect(snapshot()).toEqual({ 'note.md': 'mine', Assets: null, 'Assets/deep': null, 'Assets/deep/a.png': Buffer.concat(parts).toString('latin1') })
    expect(seen[0]).toEqual({ bytes: 2, total: 6 })
    expect(seen.at(-1)).toEqual({ bytes: 6, total: 6 })
    expect(committed).toEqual([['Assets/deep/a.png', 6]])
    expect(hops[0]).toMatchObject({ method: 'GET', wholeFile: true, body: null })
  })

  it('lets go of each piece once it is written', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const pieces: WeakRef<Uint8Array>[] = []
    let held = -1
    const { get } = setup(fake(() => ({ body: (async function* () {
      for (let i = 0; i < 40; i++) {
        const piece = new Uint8Array(256 * 1024)
        pieces.push(new WeakRef(piece))
        yield piece
      }
      await new Promise((r) => setTimeout(r, 20))
      gc()
      held = pieces.filter((r) => r.deref()).length
    })() })))
    expect(await get()).toMatchObject({ ok: true, bytes: 40 * 256 * 1024 })
    expect(held).toBeLessThan(5)
  })

  it('saves an empty file and one of unknown length', async () => {
    const { get } = setup(fake((hop) => (hop.url.pathname === '/empty' ? { headers: { 'content-length': '0' } } : { body: [Buffer.from('xyz')] })))
    const totals: Array<number | null> = []
    expect(await get('empty.bin', { url: 'https://files.example.com/empty' })).toEqual({ ok: true, path: 'empty.bin', bytes: 0, contentType: null })
    expect(await get('x.bin', { onProgress: (p) => totals.push(p.total) })).toMatchObject({ ok: true, bytes: 3 })
    expect(new Set(totals)).toEqual(new Set([null]))
    expect(snapshot()).toEqual({ 'note.md': 'mine', 'empty.bin': '', 'x.bin': 'xyz' })
  })
})

describe('② never overwrites', () => {
  it('refuses an existing file, folder or dangling link before connecting', async () => {
    const transport = vi.fn(fake(() => ({ body: [Buffer.from('new')] })))
    const { get } = setup(transport)
    mkdirSync(path.join(root, 'Folder'))
    symlinkSync(path.join(root, 'nowhere'), path.join(root, 'dangling'), process.platform === 'win32' ? 'junction' : 'file')
    for (const p of ['note.md', 'Folder', 'dangling']) expect(await get(p), p).toMatchObject({ ok: false, code: 'net_exists' })
    expect(transport).not.toHaveBeenCalled()
    expect(snapshot()['note.md']).toBe('mine')
  })

  const noLinks = { link: async () => { throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' }) } } as unknown as DownloadDeps['io']
  it.each([['with hard links', undefined], ['without hard links', noLinks]])('keeps a file that appeared meanwhile (%s)', async (_name, io) => {
    const half = halfway()
    const { get } = setup(fake(() => ({ body: half.body })), { io })
    const run = get('Files/a.bin')
    await half.reached
    mkdirSync(path.join(root, 'Files'))
    writeFileSync(path.join(root, 'Files/a.bin'), 'theirs')
    half.go()
    expect(await run).toMatchObject({ ok: false, code: 'net_exists' })
    expect(snapshot()).toEqual({ 'note.md': 'mine', Files: null, 'Files/a.bin': 'theirs' })
    expect(committed).toEqual([])
  })

  it('works on a volume without hard links, and takes its placeholder back when the move fails', async () => {
    const body = () => ({ body: [Buffer.from('data')] })
    expect(await setup(fake(body), { io: noLinks }).get('a.bin')).toMatchObject({ ok: true, bytes: 4 })
    const stuck = { ...noLinks, rename: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) } } as unknown as DownloadDeps['io']
    expect(await setup(fake(body), { io: stuck }).get('New/b.bin')).toMatchObject({ ok: false, code: 'net_write_failed' })
    expect(snapshot()).toEqual({ 'note.md': 'mine', 'a.bin': 'data' })
  })

  it('retries a brief Windows file lock without downloading twice', async () => {
    const transport = vi.fn(fake(() => ({ body: [Buffer.from('data')] })))
    const rename = vi.fn(fs.rename).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const { get } = setup(transport, { platform: 'win32', io: { ...noLinks, rename } })
    expect(await get('New/data.zip')).toMatchObject({ ok: true, bytes: 4 })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledTimes(2)
    expect(snapshot()).toEqual({ 'note.md': 'mine', New: null, 'New/data.zip': 'data' })
    expect(committed).toEqual([['New/data.zip', 4]])
  })

  it('never replaces a file written by another program during a Windows lock', async () => {
    const rename = vi.fn(fs.rename).mockImplementationOnce(async (_from, to) => {
      await fs.writeFile(to, 'theirs')
      throw Object.assign(new Error('sharing violation'), { code: 'EPERM' })
    })
    const { get } = setup(fake(() => ({ body: [Buffer.from('data')] })), { platform: 'win32', io: { ...noLinks, rename } })
    expect(await get('New/data.zip')).toMatchObject({ ok: false, code: 'net_exists' })
    expect(rename).toHaveBeenCalledTimes(1)
    expect(snapshot()).toEqual({ 'note.md': 'mine', New: null, 'New/data.zip': 'theirs' })
    expect(committed).toEqual([])
  })

  it('honours cancellation before retrying a blocked Windows move', async () => {
    const rename = vi.fn(fs.rename)
    const { downloads, get } = setup(fake(() => ({ body: [Buffer.from('data')] })), { platform: 'win32', io: { ...noLinks, rename } })
    rename.mockImplementationOnce(async () => {
      downloads.cancel(1, 'x')
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    })
    expect(await get('New/data.zip', { id: 'x' })).toMatchObject({ ok: false, aborted: true })
    expect(rename).toHaveBeenCalledTimes(1)
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
    expect(committed).toEqual([])
  })

  it('publishes a long Windows path without hard links and refuses a second download', async () => {
    const transport = vi.fn(fake(() => ({ body: [Buffer.from('first')] })))
    const { get } = setup(transport, { platform: 'win32', io: noLinks })
    const name = `Files/${'a'.repeat(140)}/${'b'.repeat(120)}/data.zip`
    expect(await get(name)).toMatchObject({ ok: true, path: name, bytes: 5 })
    const saved = snapshot()
    expect(saved[name]).toBe('first')
    expect(readdirSync(root).sort()).toEqual(['Files', 'note.md'])
    expect(await get(name)).toMatchObject({ ok: false, code: 'net_exists' })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(snapshot()).toEqual(saved)
    expect(committed).toEqual([[name, 5]])
  })
})

describe('③ leaves nothing behind', () => {
  const clean = { 'note.md': 'mine' }
  afterEach(() => { expect(committed).toEqual([]) })

  it.each([
    ['cancelled', (d: ReturnType<typeof setup>['downloads']) => d.cancel(1, 'x'), { ok: false, code: 'net_failed', aborted: true }],
    ['window gone', (d: ReturnType<typeof setup>['downloads']) => d.cancelOwner(1), { ok: false, aborted: true }],
    ['vault switched', (d: ReturnType<typeof setup>['downloads']) => { active = path.join(dir, 'other'); d.vaultChanged(active) }, { ok: false, code: 'net_write_failed' }],
    ['vault switching in the renderer', (d: ReturnType<typeof setup>['downloads']) => d.cancel(1, 'x', 'vault'), { ok: false, code: 'net_write_failed' }],
  ])('%s while the server is silent', async (_name, act, want) => {
    const half = halfway()
    let signal: AbortSignal | undefined
    const { downloads, get } = setup(fake((hop) => { signal = hop.signal; return { body: half.body } }))
    const run = get('Files/a.bin', { id: 'x' })
    await half.reached
    expect(Object.keys(snapshot())).toHaveLength(2) // 临时文件此刻确实在
    act(downloads)
    const r = await run
    expect(r).toMatchObject(want)
    if (!('aborted' in want)) expect(r).not.toHaveProperty('aborted')
    expect(signal!.aborted).toBe(true)
    expect(snapshot()).toEqual(clean)
  })

  it('does not publish when the vault was switched right after the last byte', async () => {
    const { get } = setup(fake(() => ({ body: (async function* () { yield Buffer.from('all'); active = null })() })))
    expect(await get()).toMatchObject({ ok: false, code: 'net_write_failed' })
    expect(snapshot()).toEqual(clean)
  })

  it('cancelled before the server answers', async () => {
    const { downloads, get } = setup(() => new Promise(() => {}))
    const run = get('a.bin', { id: 'x' })
    await new Promise((r) => setTimeout(r, 20))
    downloads.cancel(1, 'x')
    expect(await run).toMatchObject({ ok: false, aborted: true })
    expect(snapshot()).toEqual(clean)
  })

  it('connection lost, body shorter than announced', async () => {
    const lost = setup(fake(() => ({ body: (async function* () { yield Buffer.from('part'); throw new Error('socket hang up') })() })))
    expect(await lost.get()).toMatchObject({ ok: false, code: 'net_failed', message: 'socket hang up' })
    const short = setup(fake(() => ({ headers: { 'content-length': '10' }, body: [Buffer.from('part')] })))
    expect(await short.get()).toMatchObject({ ok: false, code: 'net_failed' })
    expect(snapshot()).toEqual(clean)
  })

  it('too large, announced or not', async () => {
    const announced = vi.fn(async function* () { yield Buffer.from('12345') })
    expect(await setup(fake(() => ({ headers: { 'content-length': '5' }, body: announced() }))).get('a', { init: { maxBytes: 4 } })).toMatchObject({ ok: false, code: 'net_too_large' })
    expect(await setup(fake(() => ({ body: [Buffer.from('123'), Buffer.from('45')] }))).get('a', { init: { maxBytes: 4 } })).toMatchObject({ ok: false, code: 'net_too_large' })
    expect(await setup(fake(() => ({ headers: { 'content-length': String(DOWNLOAD_MAX_BYTES + 1) } }))).get('a', { init: { maxBytes: 1e15 } })).toMatchObject({ ok: false, code: 'net_too_large' })
    expect(snapshot()).toEqual(clean)
    expect(await setup(fake(() => ({ headers: { 'content-length': '4' }, body: [Buffer.from('1234')] }))).get('a', { init: { maxBytes: 4 } })).toMatchObject({ ok: true })
    rmSync(path.join(root, 'a'))
    committed = []
  })

  it('no new data for a while, counted from the last chunk and not from the start', async () => {
    const slow = setup(fake(() => ({ body: (async function* () { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 60)); yield Buffer.from('x') } })() })), { idleMs: 200 })
    expect(await slow.get('slow.bin')).toMatchObject({ ok: true, bytes: 5 }) // 总共 300 ms
    rmSync(path.join(root, 'slow.bin'))
    committed = []
    const half = halfway()
    expect(await setup(fake(() => ({ body: half.body })), { idleMs: 60 }).get()).toMatchObject({ ok: false, code: 'net_timeout' })
    expect(await setup(() => new Promise(() => {}), { idleMs: 60 }).get()).toMatchObject({ ok: false, code: 'net_timeout' })
    expect(snapshot()).toEqual(clean)
  })

  it('disk full', async () => {
    const io = { open: async (...a: Parameters<typeof fs.open>) => {
      const h = await fs.open(...a)
      let n = 0
      const write = h.writeFile.bind(h)
      h.writeFile = (async (d: Uint8Array) => { if (n++) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }); await write(d) }) as typeof h.writeFile
      return h
    } } as unknown as DownloadDeps['io']
    expect(await setup(fake(() => ({ body: [Buffer.from('a'), Buffer.from('b')] })), { io }).get()).toEqual({ ok: false, code: 'net_write_failed', message: 'the disk is full' })
    expect(snapshot()).toEqual(clean)
  })

  it.each([403, 500, 204, 206, 304])('HTTP %i is not a file', async (status) => {
    expect(await setup(fake(() => ({ status, body: [Buffer.from('<Error/>')] }))).get()).toMatchObject({ ok: false, code: 'net_failed', status })
    expect(snapshot()).toEqual(clean)
  })
})

describe('④ stays inside the vault', () => {
  it('refuses bad paths and options before connecting', async () => {
    const transport = vi.fn(fake(() => ({})))
    const { get } = setup(transport)
    const outside = path.join(dir, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, path.join(root, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const p of ['', '.', '../x', '/etc/x', 'a/', 'a\0b', 'out/x', 'out/new/x', 5, null]) expect(await get(p), String(p)).toMatchObject({ ok: false, code: 'net_bad_request' })
    for (const maxBytes of [0, -1, NaN, 'big']) expect(await get('a', { init: { maxBytes } }), String(maxBytes)).toMatchObject({ ok: false, code: 'net_bad_request' })
    expect(await get('a', { plugin: '../x' })).toMatchObject({ ok: false, code: 'net_bad_request' })
    expect(transport).not.toHaveBeenCalled()
    expect(readdirSync(outside)).toEqual([])
  })

  it('a path that cannot hold a file is about that file only, not the disk', async () => {
    const transport = vi.fn(fake(() => ({})))
    const { get } = setup(transport)
    for (const p of ['note.md/x', 'note.md/new/x', 'x'.repeat(300)]) expect(await get(p), p).toMatchObject({ ok: false, code: 'net_bad_request' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('rejects a file in the Windows parent chain even when the leaf lookup reports ENOENT', async () => {
    const transport = vi.fn(fake(() => ({})))
    const { get } = setup(transport, { platform: 'win32' })
    const lookup = vi.spyOn(fs, 'lstat').mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    try {
      expect(await get('note.md/new/x')).toMatchObject({ ok: false, code: 'net_bad_request' })
    } finally { lookup.mockRestore() }
    expect(transport).not.toHaveBeenCalled()
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
  })

  it('rejects invalid Windows file and folder names before connecting or creating folders', async () => {
    const transport = vi.fn(fake(() => ({})))
    const { get } = setup(transport, { platform: 'win32' })
    for (const p of [
      'what?.png', 'note.md:hidden', 'a/b|c', 'New/CON.txt', 'New/aux .zip', 'conIn$/x', 'New/lPt¹.bin',
      'New/Nul/archive.zip', 'New/file.', 'New/file ', 'New./file', 'New /file', 'New/' + 'x'.repeat(256) + '/file',
    ]) expect(await get(p), p).toMatchObject({ ok: false, code: 'net_bad_request' })
    expect(transport).not.toHaveBeenCalled()
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
    expect(committed).toEqual([])
  })

  it('keeps valid Windows names and returns the canonical relative path', async () => {
    const { get } = setup(fake(() => ({ body: [Buffer.from('data')] })), { platform: 'win32' })
    const name = 'Console/COM10/第 1 版.png'
    expect(await get('./Console//COM10/第 1 版.png')).toMatchObject({ ok: true, path: name })
    expect(snapshot()[name]).toBe('data')
    expect(committed).toEqual([[name, 4]])
  })

  it.skipIf(process.platform === 'win32')('keeps names that are legal on POSIX', async () => {
    const { get } = setup(fake(() => ({})))
    for (const p of ['what? (第 1 版).png', 'CON.txt', 'file.', 'file ']) expect(await get(p), p).toMatchObject({ ok: true, path: p })
  })

  it('a folder replaced by a link to the outside during the download', async () => {
    const outside = path.join(dir, 'outside')
    mkdirSync(outside)
    const half = halfway()
    const { get } = setup(fake(() => ({ body: half.body })))
    const run = get('Files/new/a.bin')
    await half.reached
    symlinkSync(outside, path.join(root, 'Files'), process.platform === 'win32' ? 'junction' : 'dir')
    half.go()
    expect(await run).toMatchObject({ ok: false, code: 'net_bad_request' })
    expect(readdirSync(outside)).toEqual([])
    expect(snapshot()).toEqual({ 'note.md': 'mine', Files: 'link' })
  })

  it('does not recreate a vault that is gone', async () => {
    const { get } = setup(fake(() => ({ body: [Buffer.from('x')] })))
    rmSync(root, { recursive: true })
    expect(await get('Files/a.bin')).toMatchObject({ ok: false, code: 'net_write_failed' })
    expect(existsSync(root)).toBe(false)
    active = null
    expect(await get('Files/a.bin')).toMatchObject({ ok: false, code: 'net_write_failed' })
  })
})

describe('⑤ same network rules as ctx.net.request', () => {
  it('undeclared host, redirect to an undeclared host, host that resolves to a private address', async () => {
    const { get } = setup(fake((hop) => (hop.url.pathname === '/away' ? { status: 302, headers: { location: 'https://evil.example.net/x' } }
      : hop.url.pathname === '/cdn' ? { status: 302, headers: { location: 'https://cdn.example.com/real' } } : { body: [Buffer.from('real')] })))
    expect(await get('a', { url: 'https://other.example.org/x' })).toMatchObject({ ok: false, code: 'net_domain_not_declared' })
    expect(await get('a', { url: 'https://files.example.com/away' })).toMatchObject({ ok: false, code: 'net_domain_not_declared' })
    expect(await get('a', { url: 'https://inside.example.com/x' })).toMatchObject({ ok: false, code: 'net_blocked_address' })
    expect(await get('a', { url: 'http://files.example.com/x' })).toMatchObject({ ok: false, code: 'net_bad_url' })
    expect(await get('a', { url: 7 as unknown as string })).toMatchObject({ ok: false, code: 'net_bad_url' })
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
    expect(await get('a', { url: 'https://files.example.com/cdn' })).toMatchObject({ ok: true, bytes: 4 })
  })

  it('an unreadable manifest declares nothing', async () => {
    const transport = vi.fn(fake(() => ({})))
    expect(await setup(transport, { patternsFor: async () => { throw new Error('EIO') } }).get()).toMatchObject({ ok: false, code: 'net_domain_not_declared' })
    expect(transport).not.toHaveBeenCalled()
  })
})

describe('⑥ concurrency and leftovers', () => {
  it('limits downloads per plugin and overall, and frees the slot', async () => {
    const { downloads, get } = setup(() => new Promise(() => {}))
    const runs = Array.from({ length: DOWNLOADS_PER_PLUGIN }, (_, i) => get(`a${i}`, { plugin: 'one' }))
    expect(await get('b', { plugin: 'one' })).toMatchObject({ ok: false, code: 'net_failed' })
    for (let i = DOWNLOADS_PER_PLUGIN; i < DOWNLOADS_TOTAL; i++) runs.push(get(`c${i}`, { plugin: 'two', owner: 2 }))
    expect(await get('d', { plugin: 'three' })).toMatchObject({ ok: false, code: 'net_failed' })
    downloads.cancelOwner(1); downloads.cancelOwner(2)
    await Promise.all(runs)
    const again = get('b', { plugin: 'one', id: 'again' })
    downloads.cancel(2, 'again') // 别的窗口停不了它
    await new Promise((r) => setTimeout(r, 20))
    downloads.cancel(1, 'again')
    expect(await again).toMatchObject({ aborted: true })
  })

  it('two downloads into the same new folder do not disturb each other', async () => {
    const half = halfway(Buffer.from('second'))
    const { get } = setup(fake((hop) => (hop.url.pathname === '/bad' ? { headers: { 'content-length': '9' }, body: [Buffer.from('x')] } : { body: half.body })))
    const good = get('New/good.bin')
    await half.reached
    expect(await get('New/bad.bin', { url: 'https://files.example.com/bad' })).toMatchObject({ ok: false })
    half.go()
    expect(await good).toMatchObject({ ok: true })
    expect(snapshot()).toEqual({ 'note.md': 'mine', New: null, 'New/good.bin': 'first half,second' })
  })

  it('one that fails while being put in place does not take the folder from under another', async () => {
    let link!: () => void
    const gate = new Promise<void>((r) => { link = r })
    const io = { link: async (from: string, to: string) => {
      if (!to.endsWith('one')) return fs.link(from, to)
      await gate
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }, open: async (p: string, flags: string) => { if (p.endsWith('one')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.open(p, flags) } } as unknown as DownloadDeps['io']
    const { get } = setup(fake(() => ({ body: [Buffer.from('x')] })), { io })
    const runs = [get('New/one')]
    await vi.waitFor(() => expect(existsSync(path.join(root, 'New'))).toBe(true))
    runs.push(get('New/two'))
    await new Promise((r) => setTimeout(r, 30))
    link()
    expect((await Promise.all(runs)).map((r) => r.ok)).toEqual([false, true])
    expect(snapshot()).toEqual({ 'note.md': 'mine', New: null, 'New/two': 'x' })
  })

  it('a cancel is honoured up to the last step, and reported as saved after it', async () => {
    const late: { act: () => void } = { act: () => {} }
    const io = { link: async (from: string, to: string) => { late.act(); return fs.link(from, to) } } as unknown as DownloadDeps['io']
    const { downloads, get } = setup(fake(() => ({ body: [Buffer.from('x')] })), { io, vault: {
      root: () => root, resolve: (rel) => ({ rel, abs: path.join(root, rel) }), resolvesInside, committed: () => {},
      publish: async (_o, _r, rel, fn) => { if (rel === 'New/early') downloads.cancel(1, 'e'); await fn() },
    } })
    expect(await get('New/early', { id: 'e' })).toMatchObject({ ok: false, aborted: true })
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
    late.act = () => downloads.cancel(1, 'l')
    expect(await get('late', { id: 'l' })).toMatchObject({ ok: true })
    expect(snapshot()).toEqual({ 'note.md': 'mine', late: 'x' })
  })

  it('quitting stops every download and waits until nothing is left', async () => {
    const halves = [halfway(), halfway()]
    let n = 0
    const { downloads, get } = setup(fake(() => ({ body: halves[n++].body })))
    expect(downloads.stopAll()).toBeNull()
    const runs = [get('New/a', { owner: 1 }), get('New/b', { owner: 2 })]
    await Promise.all(halves.map((h) => h.reached))
    expect(readdirSync(root)).toHaveLength(3)
    await downloads.stopAll()
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
    for (const r of await Promise.all(runs)) expect(r).toMatchObject({ ok: false, aborted: true })
    expect(downloads.stopAll()).toBeNull()
  })

  it('quitting does not wait for ever for a file that cannot be removed', async () => {
    const half = halfway()
    const { downloads, get } = setup(fake(() => ({ body: half.body })))
    const run = get('a')
    await half.reached
    let release!: () => void
    const remove = vi.spyOn(fs, 'rm').mockReturnValueOnce(new Promise<void>((r) => { release = r }))
    try { await downloads.stopAll(20) } finally { remove.mockRestore() }
    expect(readdirSync(root)).toHaveLength(2)
    release()
    expect(await run).toMatchObject({ ok: false, aborted: true })
  })

  it('continues sweeping when one stale download is locked', async () => {
    const old = new Date(Date.now() - DOWNLOAD_STALE_MS - 1000)
    for (const n of [1, 2]) {
      const file = path.join(root, `.forsion-download.tmp-1-2-${n}`)
      writeFileSync(file, 'partial')
      utimesSync(file, old, old)
    }
    const warn = vi.fn()
    const { downloads } = setup(fake(() => ({})), { platform: 'win32', warn })
    const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    try {
      await downloads.sweep(root)
      expect(remove).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(readdirSync(root)).toHaveLength(2)
    } finally { remove.mockRestore() }
    await downloads.sweep(root)
    expect(snapshot()).toEqual({ 'note.md': 'mine' })
  })

  it('sweeps only abandoned temporary files', async () => {
    const old = new Date(Date.now() - DOWNLOAD_STALE_MS - 1000)
    const put = (name: string, at?: Date) => { writeFileSync(path.join(root, name), 'x'); if (at) utimesSync(path.join(root, name), at, at) }
    put('.forsion-download.tmp-1-2-3', old)
    put('.forsion-download.tmp-1-2-4') // 刚写过:可能是另一台电脑正在下的
    put('report.tmp-1-2-3', old)
    put('.other.tmp-1-2-3', old)
    const half = halfway()
    const { downloads, get } = setup(fake(() => ({ body: half.body })))
    const run = get('a.bin')
    await half.reached
    const mine = readdirSync(root).find((n) => n.startsWith('.forsion-download.') && !n.includes('tmp-1-2-'))!
    utimesSync(path.join(root, mine), old, old) // 电脑睡过一觉:正在下的那个也显得很旧
    await downloads.sweep(root)
    expect(readdirSync(root).sort()).toEqual(['.forsion-download.tmp-1-2-4', mine, '.other.tmp-1-2-3', 'note.md', 'report.tmp-1-2-3'].sort())
    half.go()
    expect(await run).toMatchObject({ ok: true })
  })
})

// 真传输 + 本机自签证书的 TLS 服务:压缩过的正文、断在半路的连接、取消后服务器那头真的断开。
describe('over a real connection', () => {
  let hasOpenssl = true
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }) } catch { hasOpenssl = false }
  it.skipIf(!hasOpenssl)('decodes, detects a cut connection, and really disconnects on cancel', async () => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=files.example.com', '-addext', 'subjectAltName=DNS:files.example.com'], { stdio: 'ignore' })
    const big = Buffer.alloc(3 * 1024 * 1024, 7)
    const zipped = zlib.gzipSync(Buffer.from('hello '.repeat(1000)))
    const asked: Array<string | undefined> = []
    let closed!: () => void
    const disconnected = new Promise<void>((r) => { closed = r })
    const server = https.createServer({ key: readFileSync(path.join(dir, 'k.pem')), cert: readFileSync(path.join(dir, 'c.pem')) }, (rq, rs) => {
      asked.push(rq.headers['accept-encoding'] as string | undefined)
      if (rq.url === '/big') { rs.setHeader('content-length', big.length); rs.end(big) }
      else if (rq.url === '/gzip') { rs.setHeader('content-encoding', 'gzip'); rs.end(zipped) }
      else if (rq.url === '/gzip-cut') { rs.writeHead(200, { 'content-encoding': 'gzip', connection: 'close' }); rs.end(zipped.subarray(0, zipped.length - 6)) }
      else if (rq.url === '/cut') { rs.setHeader('content-length', big.length); rs.write(big.subarray(0, 100_000)); setTimeout(() => rs.destroy(), 30) }
      else { rs.write('start'); rs.on('close', closed) }
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      const transport = createHttpsTransport({ ca: readFileSync(path.join(dir, 'c.pem'), 'utf8'), port: (server.address() as AddressInfo).port })
      const { downloads, get } = setup(transport, { resolve: async () => [{ address: '127.0.0.1', family: 4 }], isBlockedIp: () => false })
      expect(await get('big.bin', { url: 'https://files.example.com/big' })).toMatchObject({ ok: true, bytes: big.length })
      expect(readFileSync(path.join(root, 'big.bin')).equals(big)).toBe(true)
      expect(await get('t.txt', { url: 'https://files.example.com/gzip' })).toMatchObject({ ok: true, bytes: 6000 })
      expect(await get('cut1', { url: 'https://files.example.com/gzip-cut' })).toMatchObject({ ok: false, code: 'net_failed' })
      expect(await get('cut2', { url: 'https://files.example.com/cut' })).toMatchObject({ ok: false, code: 'net_failed' })
      let started!: () => void
      const start = new Promise<void>((r) => { started = r })
      const run = get('hang', { url: 'https://files.example.com/hang', id: 'x', onProgress: () => started() })
      await start
      downloads.cancel(1, 'x')
      expect(await run).toMatchObject({ aborted: true })
      await disconnected
      expect(new Set(asked)).toEqual(new Set(['identity']))
      expect(Object.keys(snapshot()).sort()).toEqual(['big.bin', 'note.md', 't.txt'])
    } finally { server.closeAllConnections(); server.close() }
  }, 20_000)
})
