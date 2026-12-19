import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { signDir, testKeyPair } from './bundleSignature.testutil'
import { pluginAssetUrl } from '../shared/pluginAssetPath'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() }, app: { getPath: () => os.tmpdir() } }))
const { servePluginAsset, pluginAssetInfo, trustedKeysFor, mimeOf, resolvePluginMain, PLUGIN_MAIN_OUTSIDE,
  appendAssetTrace, readRegularFile, TEST_TRACE_ENV, TRACE_FILE } = await import('./pluginAssetProtocol')

const ID = 'asset-fixture'
const key = testKeyPair()
let root: string
let dir: string
let keys: string[]
const dirs = new Map<string, string>()
const dirFor = (id: string) => dirs.get(id)
const keysFor = (id: string) => (id === ID ? keys : [])
const write = async (rel: string, body: string | Uint8Array): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), body)
}
const get = (url: string, method = 'GET') => servePluginAsset(url, method, dirFor, keysFor)
const manifestBytes = () => fs.readFile(path.join(dir, 'manifest.json'))
const entryBytes = () => fs.readFile(path.join(dir, 'main.js'))
const quiet = (): void => {}
const info = async () => pluginAssetInfo(ID, dir, await manifestBytes(), await entryBytes(), keysFor, quiet)
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
const U = (rel: string, v = '1.0.0') => `forsion-plugin://${ID}/${v}/${rel}`

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-asset-'))
  dir = path.join(root, 'plugins', ID)
  await write('manifest.json', JSON.stringify({ id: ID, version: '1.0.0' }))
  await write('main.js', 'export default {}')
  await write('dist/outside-assets.js', 'export const no = 1')
  await write('assets/chunk.js', 'export const only = 42')
  await write('assets/core.wasm', WASM)
  await write('assets/fonts/a.woff2', 'font')
  await signDir(dir, key.privateKey)
  dirs.clear()
  dirs.set(ID, dir)
  keys = [key.publicKeyPem]
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('servePluginAsset', () => {
  it('正常取到,MIME 对(js / wasm / 字体),字节原样', async () => {
    const js = await get(U('assets/chunk.js'))
    expect(js.status).toBe(200)
    expect(js.type).toBe('text/javascript')
    expect(Buffer.from(js.body!).toString()).toBe('export const only = 42')
    const wasm = await get(U('assets/core.wasm'))
    expect(wasm).toMatchObject({ status: 200, type: 'application/wasm' })
    expect([...wasm.body!]).toEqual([...WASM])
    expect((await get(U('assets/fonts/a.woff2'))).type).toBe('font/woff2')
  })

  it('MIME 按 basename 的扩展名查自有键', () => {
    expect(mimeOf('assets/x.css')).toBe('text/css')
    expect(mimeOf('assets/x.html')).toBe('application/octet-stream')
    expect(mimeOf('assets/js')).toBe('application/octet-stream')
    expect(mimeOf('assets/a.js/b')).toBe('application/octet-stream')
    expect(mimeOf('assets/x.constructor')).toBe('application/octet-stream')
    expect(mimeOf('assets/x.__proto__')).toBe('application/octet-stream')
  })

  it('assets/ 之外的已签文件(main.js、manifest、SIGNATURE、别的目录)一律 404', async () => {
    for (const rel of ['main.js', 'manifest.json', 'SIGNATURE', 'dist/outside-assets.js', 'assets']) {
      expect((await get(U(rel))).status, rel).toBe(404)
    }
    // 入口放在 assets/ 下也不给
    await write('manifest.json', JSON.stringify({ id: ID, version: '1.0.0', main: './assets/chunk.js' }))
    await signDir(dir, key.privateKey)
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    // 入口落在延后验那一类(assets/ 下)→ 整个资产根都不给(12-19 起;以前是只把入口从 files 里去掉)
    expect(await info()).toBeNull()
  })

  it('越界路径一律 404', async () => {
    await fs.writeFile(path.join(root, 'plugins', 'outside.js'), 'x')
    for (const rel of ['../outside.js', '%2e%2e/outside.js', 'assets/..%2F..%2Foutside.js', 'assets%2F..%2F..%2Foutside.js', '/etc/passwd', 'assets/.hidden']) {
      expect((await get(U(rel))).status, rel).toBe(404)
    }
    expect((await get(U('assets/chunk.js') + '?x=1')).status).toBe(404)
  })

  it('符号链接(文件或目录)一律 404,哪怕内容与签名一致', async () => {
    const outside = path.join(root, 'same.js')
    await fs.writeFile(outside, 'export const only = 42')
    await fs.rm(path.join(dir, 'assets/chunk.js'))
    await fs.symlink(outside, path.join(dir, 'assets/chunk.js'))
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    const outDir = path.join(root, 'outassets')
    await fs.mkdir(outDir)
    await fs.writeFile(path.join(outDir, 'core.wasm'), WASM)
    await fs.rm(path.join(dir, 'assets'), { recursive: true })
    await fs.symlink(outDir, path.join(dir, 'assets'))
    expect((await get(U('assets/core.wasm'))).status).toBe(404)
  })

  it('命名管道换掉已签文件:不卡住,404', async () => {
    await fs.rm(path.join(dir, 'assets/chunk.js'))
    execFileSync('mkfifo', [path.join(dir, 'assets/chunk.js')])
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
  })

  it('版本不符 404;manifest 被改了版本(没重签)也 404;非字符串版本 404', async () => {
    expect((await get(U('assets/chunk.js', '0.9.0'))).status).toBe(404)
    await write('manifest.json', JSON.stringify({ id: ID, version: '2.0.0' }))
    expect((await get(U('assets/chunk.js', '2.0.0'))).status).toBe(404)
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    await write('manifest.json', JSON.stringify({ id: ID, version: 1 }))
    await signDir(dir, key.privateKey)
    expect((await get(U('assets/chunk.js', '1'))).status).toBe(404)
    expect(await info()).toBeNull()
  })

  it('未签名 / 别的公钥签的 / 宿主没登记的插件一律 404', async () => {
    await fs.rm(path.join(dir, 'SIGNATURE'))
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    await signDir(dir, testKeyPair().privateKey)
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    await signDir(dir, key.privateKey)
    expect((await get(U('assets/chunk.js'))).status).toBe(200)
    dirs.clear()
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
  })

  it('清单外的文件 404(签名之后才放进目录的)', async () => {
    await write('assets/extra.js', 'export const evil = 1')
    expect((await get(U('assets/extra.js'))).status).toBe(404)
  })

  it('sha 不符 404 并记日志', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await get(U('assets/chunk.js'))).status).toBe(200)
    await write('assets/chunk.js', 'export const only = 666')
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('does not match its signed hash'))
    warn.mockRestore()
  })

  it('字节变了但 mtime / size / inode 都没变:仍 404(缓存不代替校验)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = path.join(dir, 'assets/chunk.js')
    expect((await get(U('assets/chunk.js'))).status).toBe(200)
    const st = await fs.stat(file)
    await fs.writeFile(file, 'export const only = 66') // 同长度
    await fs.utimes(file, st.atimeMs / 1000, st.mtimeMs / 1000)
    const after = await fs.stat(file)
    expect([after.size, after.ino]).toEqual([st.size, st.ino])
    expect(Math.abs(after.mtimeMs - st.mtimeMs)).toBeLessThan(0.01)
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
    warn.mockRestore()
  })

  it('SIGNATURE 换成别的公钥签的、mtime 拨回原样:按字节重验,404', async () => {
    const sig = path.join(dir, 'SIGNATURE')
    expect((await get(U('assets/chunk.js'))).status).toBe(200)
    const st = await fs.stat(sig)
    await signDir(dir, testKeyPair().privateKey)
    await fs.utimes(sig, st.atime, st.mtime)
    expect((await fs.stat(sig)).size).toBe(st.size)
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
  })

  it('只认 GET', async () => {
    expect((await get(U('assets/chunk.js'), 'POST')).status).toBe(405)
    expect((await get(U('assets/chunk.js'), 'PUT')).status).toBe(405)
  })
})

describe('trustedKeysFor:只认随包清单 / 钉公钥表里钉死的公钥', () => {
  it('夹具 id 没有钉公钥:带着原来的测试环境变量也拿不到根、协议 404', async () => {
    const old = process.env.FORSION_TEST_PLUGIN_ASSET_KEY
    process.env.FORSION_TEST_PLUGIN_ASSET_KEY = key.publicKeyPem
    try {
      expect(trustedKeysFor(ID)).toEqual([])
      expect((await servePluginAsset(U('assets/chunk.js'), 'GET', dirFor)).status).toBe(404)
      expect(await pluginAssetInfo(ID, dir, await manifestBytes(), await entryBytes(), undefined, quiet)).toBeNull()
    } finally {
      if (old === undefined) delete process.env.FORSION_TEST_PLUGIN_ASSET_KEY
      else process.env.FORSION_TEST_PLUGIN_ASSET_KEY = old
    }
  })
  it('随包清单里的 id 只认钉死的公钥;没钉的随包 id 为空', () => {
    expect(trustedKeysFor('forsion-extend')).toHaveLength(1)
    expect(trustedKeysFor('tangu-computer-use')).toEqual([])
    expect(trustedKeysFor('x', [{ id: 'x', desktop: { signingKey: 'K' } }])).toEqual(['K'])
    // 只验签的随包项(顶层 signingKey)单独也算数
    expect(trustedKeysFor('x', [{ id: 'x', signingKey: 'S' }], [])).toEqual(['S'])
    expect(trustedKeysFor('x', [{ id: 'x', signingKey: 'S' }], [{ id: 'x', signingKey: 'S' }])).toEqual(['S'])
  })
  it('钉公钥表(pinnedPluginKeys.json)与随包清单取并集、去重;三个文档插件用的是随包官方包那一把', () => {
    const official = trustedKeysFor('forsion-extend')[0]
    for (const id of ['docx-reader', 'xlsx-reader', 'pptx-reader']) expect(trustedKeysFor(id)).toEqual([official])
    expect(trustedKeysFor('x', [], [{ id: 'x', signingKey: 'P' }])).toEqual(['P'])
    expect(trustedKeysFor('x', [{ id: 'x', desktop: { signingKey: 'K' } }], [{ id: 'x', signingKey: 'P' }, { id: 'y', signingKey: 'Q' }])).toEqual(['K', 'P'])
    expect(trustedKeysFor('x', [{ id: 'x', desktop: { signingKey: 'K' } }], [{ id: 'x', signingKey: 'K' }])).toEqual(['K'])
  })
})

describe('pluginAssetInfo / pluginAssetUrl', () => {
  it('签过名才给根;files 只含 assets/ 下的;url 只拼清单里的合规路径', async () => {
    const got = await info()
    expect(got?.base).toBe(`forsion-plugin://${ID}/1.0.0/`)
    expect(got?.files.sort()).toEqual(['assets/chunk.js', 'assets/core.wasm', 'assets/fonts/a.woff2'])
    const src = { assetBase: got!.base, assetFiles: got!.files }
    expect(pluginAssetUrl(src, 'assets/chunk.js')).toBe(U('assets/chunk.js'))
    expect(pluginAssetUrl(src, 'chunk.js')).toBeNull()
    expect(pluginAssetUrl(src, 'assets/missing.js')).toBeNull()
    expect(pluginAssetUrl(src, '../x.js')).toBeNull()
    expect(pluginAssetUrl(src, 'manifest.json')).toBeNull()
    expect(pluginAssetUrl(undefined, 'assets/chunk.js')).toBeNull()
    expect(pluginAssetUrl({}, 'assets/chunk.js')).toBeNull()
    expect(pluginAssetUrl(src, 42 as unknown as string)).toBeNull()
  })
  it('assets/ 下的分块改了:下发资产根时不读它,照样给根;送出时按哈希拒', async () => {
    await write('assets/chunk.js', 'export const only = 43')
    expect((await info())?.files).toContain('assets/chunk.js')
    expect((await get(U('assets/chunk.js'))).status).toBe(404)
  })
  it('入口用调用方交给渲染层的那份字节核:两次读之间入口被换 → 不给根(不另读一遍)', async () => {
    const handedOut = await entryBytes() // listPlugins 读到、交给渲染层的那份
    await write('main.js', 'export default { swapped: true }') // 之后磁盘上被换了(没重签)
    // 交出去的字节和签名对得上 → 给;交出去的是被换后的字节 → 不给
    expect(await pluginAssetInfo(ID, dir, await manifestBytes(), handedOut, keysFor, quiet)).not.toBeNull()
    const logs: string[] = []
    expect(await pluginAssetInfo(ID, dir, await manifestBytes(), await entryBytes(), keysFor, (m) => logs.push(m))).toBeNull()
    expect(logs.join('\n')).toContain('entry main.js does not match its signed hash')
    // 入口没读到(null)也不给
    expect(await pluginAssetInfo(ID, dir, await manifestBytes(), null, keysFor, quiet)).toBeNull()
  })
  it('assets/ 外的其他已签文件(README 之类)启动时不核:没了也照给', async () => {
    await fs.rm(path.join(dir, 'dist/outside-assets.js'))
    expect(await info()).not.toBeNull()
  })
  it('入口不许在 assets/ 下:manifest main 指到 assets/ → 不给根', async () => {
    await write('manifest.json', JSON.stringify({ id: ID, version: '1.0.0', main: 'assets/chunk.js' }))
    await signDir(dir, key.privateKey)
    expect(await pluginAssetInfo(ID, dir, await manifestBytes(), await fs.readFile(path.join(dir, 'assets/chunk.js')), keysFor, quiet)).toBeNull()
  })
  it('只有入口这一个资产(入口在 assets/ 下):先判入口不合法,不登记空根', async () => {
    await fs.rm(path.join(dir, 'assets'), { recursive: true })
    await write('assets/main.js', 'export default {}')
    await write('manifest.json', JSON.stringify({ id: ID, version: '1.0.0', main: 'assets/main.js' }))
    await fs.rm(path.join(dir, 'main.js'))
    await signDir(dir, key.privateKey)
    const logs: string[] = []
    expect(await pluginAssetInfo(ID, dir, await manifestBytes(), await fs.readFile(path.join(dir, 'assets/main.js')), keysFor, (m) => logs.push(m))).toBeNull()
    expect(logs.join('\n')).toContain('is under assets/')
  })
  it('没有可给的资产(包里没有 assets/):不给根', async () => {
    await fs.rm(path.join(dir, 'assets'), { recursive: true })
    await signDir(dir, key.privateKey)
    expect(await info()).toBeNull()
  })
  it('商店装的目录身份:运行 id = market-<UUID>,签过名的包 id 查钉公钥;URL 用运行 id,协议按登记的包 id 核', async () => {
    const runtime = 'market-8d6fac48-fb63-483a-a8cb-5603a8ca1c8a'
    const got = await pluginAssetInfo(runtime, dir, await manifestBytes(), await entryBytes(), keysFor, quiet)
    expect(got).toMatchObject({ base: `forsion-plugin://${runtime}/1.0.0/`, signedId: ID })
    const roots = new Map([[runtime, { dir, signedId: got!.signedId }]])
    const r = await servePluginAsset(`forsion-plugin://${runtime}/1.0.0/assets/chunk.js`, 'GET', (id) => roots.get(id), keysFor)
    expect(r.status).toBe(200)
    expect(Buffer.from(r.body!).toString()).toBe('export const only = 42')
    // 登记时绑的包 id 换成别的(公钥查不到)→ 404;运行 id 本身不当包 id 用
    const wrong = new Map([[runtime, { dir, signedId: 'other-plugin' }]])
    expect((await servePluginAsset(`forsion-plugin://${runtime}/1.0.0/assets/chunk.js`, 'GET', (id) => wrong.get(id), keysFor)).status).toBe(404)
    // 别人签的包冒充钉了公钥的包 id:验签不过,不给
    await signDir(dir, testKeyPair().privateKey)
    expect(await pluginAssetInfo(runtime, dir, await manifestBytes(), await entryBytes(), keysFor, quiet)).toBeNull()
  })
  it('用调用方给的 manifest 字节核摘要:字节和签名清单对不上就不下发', async () => {
    const forged = Buffer.from(JSON.stringify({ id: ID, version: '9.9.9' }))
    expect(await pluginAssetInfo(ID, dir, forged, await entryBytes(), keysFor, quiet)).toBeNull()
  })
})

describe('readRegularFile / appendAssetTrace', () => {
  it('超上限 → null', async () => {
    expect(await readRegularFile(path.join(dir, 'assets/chunk.js'), 3)).toBeNull()
    expect((await readRegularFile(path.join(dir, 'assets/chunk.js'), 1024))?.toString()).toBe('export const only = 42')
  })
  it('只在开关 = 1 时写固定文件;不跟链接;不是普通文件不写', async () => {
    const at = () => root
    const file = path.join(root, TRACE_FILE)
    await appendAssetTrace({ kind: 'x' }, {}, at)
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await appendAssetTrace({ kind: 'x' }, { [TEST_TRACE_ENV]: '/tmp/elsewhere.jsonl' }, at)
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await appendAssetTrace({ kind: 'x' }, { [TEST_TRACE_ENV]: '1' }, at)
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toMatchObject({ kind: 'x' })
    await fs.rm(file)
    const target = path.join(root, 'target.txt')
    await fs.writeFile(target, '')
    await fs.symlink(target, file)
    await appendAssetTrace({ kind: 'x' }, { [TEST_TRACE_ENV]: '1' }, at)
    expect(await fs.readFile(target, 'utf8')).toBe('')
    await fs.rm(file)
    execFileSync('mkfifo', [file])
    await appendAssetTrace({ kind: 'x' }, { [TEST_TRACE_ENV]: '1' }, at) // 不卡住
  })
})

describe('resolvePluginMain:装载时 main 的越界校验', () => {
  it('缺省 / main.js / ./main.js / dist/main.js 照收', async () => {
    await write('dist/main.js', '//')
    const real = await fs.realpath(dir)
    expect(await resolvePluginMain(dir, undefined)).toBe(path.join(real, 'main.js'))
    expect(await resolvePluginMain(dir, './main.js')).toBe(path.join(real, 'main.js'))
    expect(await resolvePluginMain(dir, 'dist/main.js')).toBe(path.join(real, 'dist/main.js'))
  })
  it('../ / 绝对路径 / 指向外面的符号链接 → 拒;不存在 → ENOENT 原样抛', async () => {
    await fs.writeFile(path.join(root, 'evil.js'), '//')
    await expect(resolvePluginMain(dir, '../evil.js')).rejects.toThrow(PLUGIN_MAIN_OUTSIDE)
    await expect(resolvePluginMain(dir, path.join(root, 'evil.js'))).rejects.toThrow(PLUGIN_MAIN_OUTSIDE)
    await expect(resolvePluginMain(dir, 42)).rejects.toThrow(PLUGIN_MAIN_OUTSIDE)
    await fs.symlink(path.join(root, 'evil.js'), path.join(dir, 'link.js'))
    await expect(resolvePluginMain(dir, 'link.js')).rejects.toThrow(PLUGIN_MAIN_OUTSIDE)
    await expect(resolvePluginMain(dir, 'gone.js')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
