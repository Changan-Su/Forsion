import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { signDir, testKeyPair } from './bundleSignature.testutil'
import { pluginAssetUrl } from '../shared/pluginAssetPath'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))
const { servePluginAsset, pluginAssetInfo, trustedKeysFor, TEST_KEY_ENV, mimeOf, resolvePluginMain, PLUGIN_MAIN_OUTSIDE } = await import('./pluginAssetProtocol')

const ID = 'asset-fixture'
const key = testKeyPair()
let root: string
let dir: string
let env: NodeJS.ProcessEnv
const dirs = new Map<string, string>()
const dirFor = (id: string) => dirs.get(id)
const write = async (rel: string, body: string | Uint8Array): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), body)
}
const get = (url: string, method = 'GET') => servePluginAsset(url, method, env, dirFor)
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-asset-'))
  dir = path.join(root, 'plugins', ID)
  await write('manifest.json', JSON.stringify({ id: ID, version: '1.0.0' }))
  await write('main.js', 'export default {}')
  await write('dist/chunk.js', 'export const only = 42')
  await write('dist/core.wasm', WASM)
  await write('fonts/a.woff2', 'font')
  await signDir(dir, key.privateKey)
  dirs.clear()
  dirs.set(ID, dir)
  env = { [TEST_KEY_ENV]: key.publicKeyPem }
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('servePluginAsset', () => {
  it('正常取到,MIME 对(js / wasm / 字体),字节原样', async () => {
    const js = await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)
    expect(js.status).toBe(200)
    expect(js.type).toBe('text/javascript')
    expect(Buffer.from(js.body!).toString()).toBe('export const only = 42')
    const wasm = await get(`forsion-plugin://${ID}/1.0.0/dist/core.wasm`)
    expect(wasm).toMatchObject({ status: 200, type: 'application/wasm' })
    expect([...wasm.body!]).toEqual([...WASM])
    expect((await get(`forsion-plugin://${ID}/1.0.0/fonts/a.woff2`)).type).toBe('font/woff2')
    expect(mimeOf('x.css')).toBe('text/css')
    expect(mimeOf('x.html')).toBe('application/octet-stream')
  })

  it('越界路径一律 404', async () => {
    await fs.writeFile(path.join(root, 'plugins', 'outside.js'), 'x')
    for (const rel of ['../outside.js', '%2e%2e/outside.js', 'dist/..%2F..%2Foutside.js', 'dist%2F..%2F..%2Foutside.js', '/etc/passwd', '.hidden', 'SIGNATURE', 'manifest.json']) {
      expect((await get(`forsion-plugin://${ID}/1.0.0/${rel}`)).status, rel).toBe(404)
    }
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js?x=1`)).status).toBe(404)
  })

  it('符号链接(文件或目录)一律 404,哪怕内容与签名一致', async () => {
    const outside = path.join(root, 'same.js')
    await fs.writeFile(outside, 'export const only = 42')
    await fs.rm(path.join(dir, 'dist/chunk.js'))
    await fs.symlink(outside, path.join(dir, 'dist/chunk.js'))
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
    // 整个 dist 换成指向外面的目录链接
    const outDir = path.join(root, 'outdist')
    await fs.mkdir(outDir)
    await fs.writeFile(path.join(outDir, 'core.wasm'), WASM)
    await fs.rm(path.join(dir, 'dist'), { recursive: true })
    await fs.symlink(outDir, path.join(dir, 'dist'))
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/core.wasm`)).status).toBe(404)
  })

  it('版本不符 404;manifest 被改了版本(没重签)也 404', async () => {
    expect((await get(`forsion-plugin://${ID}/0.9.0/dist/chunk.js`)).status).toBe(404)
    await write('manifest.json', JSON.stringify({ id: ID, version: '2.0.0' }))
    expect((await get(`forsion-plugin://${ID}/2.0.0/dist/chunk.js`)).status).toBe(404)
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
  })

  it('未签名 / 别的公钥签的 / 宿主没登记的插件一律 404', async () => {
    await fs.rm(path.join(dir, 'SIGNATURE'))
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
    await signDir(dir, testKeyPair().privateKey)
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
    await signDir(dir, key.privateKey)
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(200)
    dirs.clear()
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
  })

  it('清单外的文件 404(签名之后才放进目录的)', async () => {
    await write('dist/extra.js', 'export const evil = 1')
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/extra.js`)).status).toBe(404)
  })

  it('sha 不符 404 并记日志;缓存按 mtime + size 失效', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(200)
    await write('dist/chunk.js', 'export const only = 666')
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('does not match its signed hash'))
    warn.mockRestore()
  })

  it('只认 GET', async () => {
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`, 'POST')).status).toBe(405)
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`, 'PUT')).status).toBe(405)
  })
})

describe('trustedKeysFor:测试公钥口', () => {
  it('没设环境变量时不认测试公钥', async () => {
    env = {}
    expect(trustedKeysFor(ID, env)).toEqual([])
    expect((await get(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)).status).toBe(404)
    expect(await pluginAssetInfo(ID, '1.0.0', dir, env)).toBeNull()
  })
  it('设了也只认夹具 id;随包清单里的 id 只认钉死的公钥', () => {
    const e = { [TEST_KEY_ENV]: key.publicKeyPem }
    expect(trustedKeysFor('some-plugin', e)).toEqual([])
    const extend = trustedKeysFor('forsion-extend', e)
    expect(extend).toHaveLength(1)
    expect(extend[0]).not.toContain(key.publicKeyPem.split('\n')[1])
    expect(trustedKeysFor('tangu-computer-use', e)).toEqual([])
    expect(trustedKeysFor('asset-fixture-eager', e)).toHaveLength(1)
  })
})

describe('pluginAssetInfo / pluginAssetUrl', () => {
  it('签过名才给根;files 不含 manifest.json;url 只拼清单里的合规路径', async () => {
    const info = await pluginAssetInfo(ID, '1.0.0', dir, env)
    expect(info?.base).toBe(`forsion-plugin://${ID}/1.0.0/`)
    expect(info?.files.sort()).toEqual(['dist/chunk.js', 'dist/core.wasm', 'fonts/a.woff2', 'main.js'])
    const src = { assetBase: info!.base, assetFiles: info!.files }
    expect(pluginAssetUrl(src, 'dist/chunk.js')).toBe(`forsion-plugin://${ID}/1.0.0/dist/chunk.js`)
    expect(pluginAssetUrl(src, 'dist/missing.js')).toBeNull()
    expect(pluginAssetUrl(src, '../x.js')).toBeNull()
    expect(pluginAssetUrl(src, 'manifest.json')).toBeNull()
    expect(pluginAssetUrl(undefined, 'dist/chunk.js')).toBeNull()
    expect(pluginAssetUrl({}, 'dist/chunk.js')).toBeNull()
    expect(pluginAssetUrl(src, 42 as unknown as string)).toBeNull()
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
