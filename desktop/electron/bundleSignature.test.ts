import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { verifyBundleSignature, SIGNATURE_FILE, canonicalFiles, isDeferredFile } from './bundleSignature'
import { normalizeAssetPath } from '../shared/pluginAssetPath'
import { signDir, testKeyPair } from './bundleSignature.testutil'

let dir: string
const key = testKeyPair()
const write = async (rel: string, body: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), body)
}
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-sig-'))
  await write('manifest.json', '{"id":"forsion-extend","version":"0.1.0"}')
  await write('dist/desktop.mjs', 'export const registerCloud = () => {}')
  await write('dist/main.js', '// renderer')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('verifyBundleSignature', () => {
  it('签过的目录:验过,files 列全;点名的入口在 files 里', async () => {
    await signDir(dir, key.privateKey)
    const v = await verifyBundleSignature(dir, key.publicKeyPem, ['dist/desktop.mjs'])
    expect(v).toMatchObject({ ok: true, files: ['dist/desktop.mjs', 'dist/main.js', 'manifest.json'] })
    if (v.ok) expect(v.digests['dist/desktop.mjs']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('canonical 形式与键的写入顺序无关(签名侧乱序写也能验过)', () => {
    expect(canonicalFiles({ b: '1', a: '2' })).toBe('{"a":"2","b":"1"}')
  })

  it('目录里多出来的文件不算错(宿主以后可能往插件目录写东西;入口是单文件不会 require 邻居)', async () => {
    await signDir(dir, key.privateKey)
    await write('data.json', '{}')
    expect((await verifyBundleSignature(dir, key.publicKeyPem)).ok).toBe(true)
  })

  it('负对照:改一个字节 / 删一个签过的文件 / 换公钥 / 点名未签文件 / 符号链接冒充 → 一律拒,原因可读', async () => {
    await signDir(dir, key.privateKey)
    const fail = async (name: string, mutate: () => Promise<void>, reason: string, require: string[] = []) => {
      await mutate()
      const v = await verifyBundleSignature(dir, key.publicKeyPem, require)
      expect(v.ok, name).toBe(false)
      if (!v.ok) expect(v.reason, name).toContain(reason)
    }
    const entry = await fs.readFile(path.join(dir, 'dist/desktop.mjs'), 'utf8')
    await fail('tamper', () => write('dist/desktop.mjs', entry + '//x'), 'does not match its signed hash')
    await write('dist/desktop.mjs', entry)
    expect((await verifyBundleSignature(dir, key.publicKeyPem)).ok).toBe(true) // 复原后再过,证明上面拒的是改动本身
    await fail('require', async () => {}, 'not covered', ['dist/other.mjs'])
    const other = await verifyBundleSignature(dir, testKeyPair().publicKeyPem)
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.reason).toContain('pinned public key')
    await fail('missing', () => fs.rm(path.join(dir, 'dist/main.js')), 'is missing')
    await write('dist/main.js', '// renderer')
    if (process.platform !== 'win32') {
      await fail('symlink', async () => {
        await fs.rm(path.join(dir, 'dist/main.js'))
        await fs.symlink(path.join(dir, 'manifest.json'), path.join(dir, 'dist/main.js'))
      }, 'not a regular file')
    }
  }, 20_000)

  it('负对照:没有 SIGNATURE / 格式坏 / 路径穿越条目 → 拒', async () => {
    expect((await verifyBundleSignature(dir, key.publicKeyPem)).ok).toBe(false)
    await write(SIGNATURE_FILE, '{"alg":"rsa","files":{},"sig":""}')
    expect((await verifyBundleSignature(dir, key.publicKeyPem)).ok).toBe(false)
    await write(SIGNATURE_FILE, JSON.stringify({ alg: 'ed25519', files: { '../escape': 'a'.repeat(64) }, sig: 'AA==' }))
    const v = await verifyBundleSignature(dir, key.publicKeyPem)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toContain('bad entry')
  })
})

describe('verifyBundleSignature 文件数上限', () => {
  it('缺省 5000(桌面端口径不变);调用方放宽后同一个包能验过', async () => {
    await Promise.all(Array.from({ length: 5001 }, (_, i) => write(`node_modules/dep/f${i}.js`, String(i))))
    await signDir(dir, key.privateKey)
    const capped = await verifyBundleSignature(dir, key.publicKeyPem, ['manifest.json'])
    expect(capped.ok).toBe(false)
    if (!capped.ok) expect(capped.reason).toContain('lists 5004 files')
    expect(await verifyBundleSignature(dir, key.publicKeyPem, ['manifest.json'], 10_000)).toMatchObject({ ok: true })
  })
})

describe('签名清单分两类:启动必验 / 延后验(deferAssets)', () => {
  it('延后验 = 资产协议能送出的路径(同一个判定);不规范的 assets 路径留在启动必验', () => {
    for (const rel of ['assets/engine.js', 'assets/fonts/a.woff2', 'Assets/x.js', 'assets/.hidden', 'assets', 'dist/assets/x.js', 'assets/../main.js', 'main.js', 'manifest.json']) {
      expect(isDeferredFile(rel), rel).toBe(normalizeAssetPath(rel) === rel)
    }
    expect(isDeferredFile('assets/engine.js')).toBe(true)
    expect(isDeferredFile('Assets/x.js')).toBe(false)
    expect(isDeferredFile('dist/assets/x.js')).toBe(false)
  })

  it('deferAssets:assets/ 下的分块改了一个字节仍验过(启动不读);缺省全量核照旧拒', async () => {
    await write('assets/engine.js', 'export const engine = 1')
    await signDir(dir, key.privateKey)
    await write('assets/engine.js', 'export const engine = 2')
    expect((await verifyBundleSignature(dir, key.publicKeyPem, ['dist/desktop.mjs', 'manifest.json'], { deferAssets: true })).ok).toBe(true)
    const full = await verifyBundleSignature(dir, key.publicKeyPem, ['dist/desktop.mjs', 'manifest.json'])
    expect(full).toMatchObject({ ok: false, reason: 'assets/engine.js does not match its signed hash' })
  })

  it('deferAssets:延后验的文件仍要在签过名的清单里(签名覆盖全部);缺了不在启动时报', async () => {
    await write('assets/engine.js', 'x')
    await signDir(dir, key.privateKey)
    await fs.rm(path.join(dir, 'assets/engine.js'))
    const v = await verifyBundleSignature(dir, key.publicKeyPem, ['manifest.json'], { deferAssets: true })
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.files).toContain('assets/engine.js')
  })

  it('deferAssets:启动必验的文件(入口、主进程半身、不规范的 Assets/)照样逐个核', async () => {
    await write('Assets/x.js', 'a')
    await signDir(dir, key.privateKey)
    await write('Assets/x.js', 'b')
    expect(await verifyBundleSignature(dir, key.publicKeyPem, [], { deferAssets: true })).toMatchObject({ ok: false, reason: 'Assets/x.js does not match its signed hash' })
    await signDir(dir, key.privateKey)
    await write('dist/desktop.mjs', 'export const registerCloud = () => { /* tampered */ }')
    expect(await verifyBundleSignature(dir, key.publicKeyPem, ['dist/desktop.mjs'], { deferAssets: true })).toMatchObject({ ok: false, reason: 'dist/desktop.mjs does not match its signed hash' })
  })

  it('主进程入口不许在 assets/ 下:点名的必验文件落在延后验 → 整包拒(哪怕字节没动)', async () => {
    await write('assets/desktop.mjs', 'export const registerCloud = () => {}')
    await signDir(dir, key.privateKey)
    const v = await verifyBundleSignature(dir, key.publicKeyPem, ['assets/desktop.mjs', 'manifest.json'], { deferAssets: true })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toContain('assets/desktop.mjs is under assets/')
  })

  it('旧写法第四个参数给数字 = maxFiles', async () => {
    await signDir(dir, key.privateKey)
    expect((await verifyBundleSignature(dir, key.publicKeyPem, [], 2)).ok).toBe(false)
    expect((await verifyBundleSignature(dir, key.publicKeyPem, [], { maxFiles: 2 })).ok).toBe(false)
  })
})

// 公钥换成另一对时上面的「换公钥」用例才有意义:这里确认两对不同
describe('testKeyPair', () => {
  it('每次生成不同的密钥', () => {
    expect(testKeyPair().publicKeyPem).not.toBe(key.publicKeyPem)
  })
})
