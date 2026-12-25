import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { sign } from 'node:crypto'
import { checkBuiltinUpdates, registryOrder, resolveLatest, tarballUrl, NPM_MIRROR, NPM_OFFICIAL, type RegistryFetch } from './builtinUpdates'
import { seedBuiltinBundles, pendingDirFor, sourceBundles, _resetBuiltinIdsForTest, type BuiltinSource } from './builtinPlugins'
import { canonicalFiles } from './bundleSignature'
import { testKeyPair } from './bundleSignature.testutil'

const PKG = '@forsion/tangu-computer-use'
const R1 = 'https://r1.test'
const R2 = 'https://r2.test'

/** 手写 ustar:npm tarball 只有 `package/` 下的普通文件。 */
function tarHeader(name: string, size: number, mode: number): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
  h.write('0000000\0', 108, 8, 'ascii')
  h.write('0000000\0', 116, 8, 'ascii')
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  h.write('00000000000\0', 136, 12, 'ascii')
  h.write('0', 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  h.fill(0x20, 148, 156)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return h
}
function tgz(files: Record<string, string | { data: string; mode: number }>): Buffer {
  const blocks: Buffer[] = []
  for (const [rel, f] of Object.entries(files)) {
    const data = Buffer.from(typeof f === 'string' ? f : f.data)
    blocks.push(tarHeader(`package/${rel}`, data.length, typeof f === 'string' ? 0o644 : f.mode), data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}
const manifest = (id: string, version: string, extra: object = {}): string => JSON.stringify({ id, version, apiVersion: 1, main: 'main.js', ...extra })
const pkgFiles = (version: string, extra: object = {}, id = 'tangu-computer-use') => ({
  'manifest.json': manifest(id, version, extra),
  'main.js': `v${version}`,
  'prebuilt/macos/arm64/bridge': { data: 'helper', mode: 0o755 },
})
const sri = (buf: Buffer): string => `sha512-${createHash('sha512').update(buf).digest('base64')}`
const packument = (version: string, integrity: string): Response =>
  new Response(JSON.stringify({ 'dist-tags': { latest: version }, versions: { [version]: { dist: { integrity, tarball: 'https://elsewhere.test/x.tgz' } } } }))

/** registry 路由表;没登记的一律 404。记录请求顺序,好断言走了哪条路。 */
function registry(routes: Record<string, () => Response>): { fetch: RegistryFetch; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    fetch: async (url) => {
      calls.push(url)
      return routes[url]?.() ?? new Response('not found', { status: 404 })
    },
  }
}
const serve = (reg: string, version: string, buf: Buffer, integrity = sri(buf)): Record<string, () => Response> => ({
  [`${reg}/@forsion%2ftangu-computer-use`]: () => packument(version, integrity),
  [tarballUrl(reg, PKG, version)]: () => new Response(new Uint8Array(buf)),
})

let tmp: string
let src: string
let root: string
let logs: string[]
beforeEach(async () => {
  _resetBuiltinIdsForTest()
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'builtin-updates-'))
  src = path.join(tmp, 'bundled', 'tangu-computer-use')
  root = path.join(tmp, 'home', 'plugins')
  logs = []
  for (const [dir, version] of [[src, '0.5.5'], [path.join(root, 'tangu-computer-use'), '0.5.5']] as const) {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'manifest.json'), manifest('tangu-computer-use', version))
    await fs.writeFile(path.join(dir, 'main.js'), `v${version}`)
  }
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const cuSource = (): BuiltinSource => ({ pkg: PKG, id: 'tangu-computer-use', platforms: ['darwin', 'win32'], dir: src })
const check = (fetch: RegistryFetch, extra: Partial<Parameters<typeof checkBuiltinUpdates>[0]> = {}) =>
  checkBuiltinUpdates({ pluginsRoot: root, sources: [cuSource()], appVersion: '2.11.5', registries: [R1, R2], fetch, log: (m) => logs.push(m), ...extra })
const pending = (): string => pendingDirFor(root, src)

describe('checkBuiltinUpdates', () => {
  it('npm 上有更新版:下载进暂存区(保留可执行位),下次播种换上并清掉暂存区', async () => {
    const buf = tgz(pkgFiles('0.5.6'))
    const reg = registry(serve(R1, '0.5.6', buf))
    expect(await check(reg.fetch)).toEqual(['tangu-computer-use@0.5.6'])
    expect(JSON.parse(await fs.readFile(path.join(pending(), 'manifest.json'), 'utf8')).version).toBe('0.5.6')
    if (process.platform !== 'win32') expect((await fs.stat(path.join(pending(), 'prebuilt/macos/arm64/bridge'))).mode & 0o111).not.toBe(0)
    expect(reg.calls.some((u) => u.includes('elsewhere.test'))).toBe(false) // 不跟 packument 里的 tarball URL
    // 暂存区对两边加载器不可见:plugins/ 下除已装那份外只有点开头的目录
    expect((await fs.readdir(root)).filter((n) => !n.startsWith('.'))).toEqual(['tangu-computer-use'])

    const r = await seedBuiltinBundles(root, [src], { appVersion: '2.11.5', log: (m) => logs.push(m) })
    expect(r.updated).toEqual(['tangu-computer-use'])
    expect(await fs.readFile(path.join(root, 'tangu-computer-use', 'main.js'), 'utf8')).toBe('v0.5.6')
    expect(await fs.readdir(root)).toEqual(['tangu-computer-use'])
    expect(logs.some((l) => l.includes('npm 更新'))).toBe(true)
  })

  it('已有暂存 0.5.6 再来 0.5.7:整目录换位,.pending/ 里不留 staging / old 残渣', async () => {
    const v6 = tgz(pkgFiles('0.5.6'))
    const v7 = tgz(pkgFiles('0.5.7'))
    expect(await check(registry(serve(R1, '0.5.6', v6)).fetch)).toEqual(['tangu-computer-use@0.5.6'])
    await fs.writeFile(path.join(pending(), 'only-in-0.5.6.txt'), 'old')
    expect(await check(registry(serve(R1, '0.5.7', v7)).fetch)).toEqual(['tangu-computer-use@0.5.7'])
    expect(await fs.readFile(path.join(pending(), 'main.js'), 'utf8')).toBe('v0.5.7')
    expect(await fs.stat(path.join(pending(), 'only-in-0.5.6.txt')).then(() => true, () => false)).toBe(false)
    expect(await fs.readdir(path.dirname(pending()))).toEqual(['tangu-computer-use'])
  })

  it('已是最新:只问 packument,不下载', async () => {
    const reg = registry(serve(R1, '0.5.5', tgz(pkgFiles('0.5.5'))))
    expect(await check(reg.fetch)).toEqual([])
    expect(reg.calls).toEqual([`${R1}/@forsion%2ftangu-computer-use`])
  })

  it('负对照:integrity 对不上 / 包内 id 不符 / 路径穿越 → 暂存区什么都不写', async () => {
    const good = tgz(pkgFiles('0.5.6'))
    for (const [name, buf, integrity] of [
      ['integrity', good, sri(tgz(pkgFiles('0.5.7')))],
      ['id', tgz(pkgFiles('0.5.6', {}, 'other-plugin')), undefined],
      ['traversal', tgz({ ...pkgFiles('0.5.6'), '../../../escape.js': 'x' }), undefined],
    ] as const) {
      logs = []
      expect(await check(registry(serve(R1, '0.5.6', buf, integrity)).fetch), name).toEqual([])
      expect(await fs.stat(pending()).then(() => true, () => false), name).toBe(false)
      expect(logs.join('\n'), name).toContain('检查更新失败')
    }
    expect(await fs.stat(path.join(tmp, 'home', 'escape.js')).then(() => true, () => false)).toBe(false)
  })

  it('宿主太旧(minAppVersion):不写暂存区,同一进程里不再重下', async () => {
    const buf = tgz(pkgFiles('0.5.8', { minAppVersion: '9.0.0' }))
    const reg = registry(serve(R1, '0.5.8', buf))
    expect(await check(reg.fetch)).toEqual([])
    expect(await fs.stat(pending()).then(() => true, () => false)).toBe(false)
    expect(logs.join('\n')).toContain('9.0.0')
    await check(reg.fetch)
    expect(reg.calls.filter((u) => u.endsWith('.tgz'))).toHaveLength(1)
  })

  it('registry 回退:第一个 503 → 第二个答复,tarball 先从答复的那个下;代理站回 HTML 也不当 tgz', async () => {
    const buf = tgz(pkgFiles('0.5.6'))
    const reg = registry({
      [`${R1}/@forsion%2ftangu-computer-use`]: () => new Response('busy', { status: 503 }),
      [`${R2}/@forsion%2ftangu-computer-use`]: () => packument('0.5.6', sri(buf)),
      [tarballUrl(R2, PKG, '0.5.6')]: () => new Response('<html>rate limited</html>'),
      [tarballUrl(R1, PKG, '0.5.6')]: () => new Response(new Uint8Array(buf)),
    })
    expect(await check(reg.fetch)).toEqual(['tangu-computer-use@0.5.6'])
    expect(reg.calls.filter((u) => u.endsWith('.tgz'))).toEqual([tarballUrl(R2, PKG, '0.5.6'), tarballUrl(R1, PKG, '0.5.6')])
  })

  it('latest 是预发布版:不下载(自动更新只装正式版);镜像开关决定 registry 顺序', async () => {
    const reg = registry(serve(R1, '0.5.6-rc.1', tgz(pkgFiles('0.5.6-rc.1'))))
    expect(await check(reg.fetch)).toEqual([])
    expect(reg.calls.filter((u) => u.endsWith('.tgz'))).toEqual([])
    expect(logs.join('\n')).toContain('不是正式版')
    expect(registryOrder('china')).toEqual([NPM_MIRROR, NPM_OFFICIAL])
    expect(registryOrder(undefined)).toEqual([NPM_OFFICIAL, NPM_MIRROR])
  })

  it('带主进程半身的包:tarball 里的 SIGNATURE 用清单公钥验过才进暂存区;没签 / 签错 → 什么都不写', async () => {
    const key = testKeyPair()
    const EXT = '@forsion/extend'
    const ext = path.join(tmp, 'bundled', 'extend')
    await fs.mkdir(ext, { recursive: true })
    await fs.writeFile(path.join(ext, 'manifest.json'), manifest('forsion-extend', '0.1.0'))
    const extSource = (): BuiltinSource => ({ pkg: EXT, id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], dir: ext, desktop: { entry: 'dist/desktop.mjs', signingKey: key.publicKeyPem } })
    const files = (version: string): Record<string, string> => ({ 'manifest.json': manifest('forsion-extend', version), 'dist/main.js': '// r', 'dist/desktop.mjs': 'export const registerCloud = () => {}' })
    const signed = (f: Record<string, string>, privateKey = key.privateKey): Record<string, string> => {
      const digests = Object.fromEntries(Object.entries(f).map(([rel, body]) => [rel, createHash('sha256').update(body).digest('hex')]))
      return { ...f, SIGNATURE: JSON.stringify({ alg: 'ed25519', files: digests, sig: sign(null, Buffer.from(canonicalFiles(digests), 'utf8'), privateKey).toString('base64') }) }
    }
    const serveExt = (buf: Buffer) => ({
      [`${R1}/@forsion%2fextend`]: () => packument('0.2.0', sri(buf)),
      [tarballUrl(R1, EXT, '0.2.0')]: () => new Response(new Uint8Array(buf)),
    })
    const checkExt = (routes: Record<string, () => Response>) =>
      checkBuiltinUpdates({ pluginsRoot: root, sources: [extSource()], appVersion: '2.11.5', registries: [R1], fetch: registry(routes).fetch, log: (m) => logs.push(m) })
    const pend = pendingDirFor(root, ext)
    for (const [name, buf] of [['unsigned', tgz(files('0.2.0'))], ['other key', tgz(signed(files('0.2.0'), testKeyPair().privateKey))]] as const) {
      logs = []
      expect(await checkExt(serveExt(buf)), name).toEqual([])
      expect(await fs.stat(pend).then(() => true, () => false), name).toBe(false)
      expect(logs.join('\n'), name).toContain('signature')
    }
    expect(await checkExt(serveExt(tgz(signed(files('0.2.0')))))).toEqual(['forsion-extend@0.2.0'])
    expect(JSON.parse(await fs.readFile(path.join(pend, 'SIGNATURE'), 'utf8')).alg).toBe('ed25519')

    // 已装副本被改成 9.9.9 且验不过:不算「已有的版本」,照样下载正式版(否则更新器永远以为已是最新)
    await fs.rm(pend, { recursive: true, force: true })
    const installed = path.join(root, 'forsion-extend')
    await fs.mkdir(path.join(installed, 'dist'), { recursive: true })
    await fs.writeFile(path.join(installed, 'manifest.json'), manifest('forsion-extend', '9.9.9'))
    await fs.writeFile(path.join(installed, 'dist', 'desktop.mjs'), 'evil')
    expect(await checkExt(serveExt(tgz(signed(files('0.2.0')))))).toEqual(['forsion-extend@0.2.0'])
  })
})

describe('只验签、不载主进程的包(signingKey):npm 更新整包验签才进暂存区', () => {
  const key = testKeyPair()
  const DOC = '@forsion/docx-reader'
  let doc: string
  const docSource = (): BuiltinSource => ({ pkg: DOC, id: 'docx-reader', platforms: ['darwin', 'win32', 'linux'], dir: doc, signingKey: key.publicKeyPem })
  const files = (version: string): Record<string, string> => ({ 'manifest.json': manifest('docx-reader', version), 'main.js': `// reader ${version}`, 'assets/engine.js': 'engine', 'package.json': '{}' })
  const signed = (f: Record<string, string>, privateKey = key.privateKey): Record<string, string> => {
    const digests = Object.fromEntries(Object.entries(f).map(([rel, body]) => [rel, createHash('sha256').update(body).digest('hex')]))
    return { ...f, SIGNATURE: JSON.stringify({ alg: 'ed25519', files: digests, sig: sign(null, Buffer.from(canonicalFiles(digests), 'utf8'), privateKey).toString('base64') }) }
  }
  const serveDoc = (version: string, buf: Buffer) => ({
    [`${R1}/@forsion%2fdocx-reader`]: () => packument(version, sri(buf)),
    [tarballUrl(R1, DOC, version)]: () => new Response(new Uint8Array(buf)),
  })
  const checkDoc = (routes: Record<string, () => Response>) =>
    checkBuiltinUpdates({ pluginsRoot: root, sources: [docSource()], appVersion: '2.11.5', registries: [R1], fetch: registry(routes).fetch, log: (m) => logs.push(m) })
  const pend = () => pendingDirFor(root, doc)
  beforeEach(async () => {
    doc = path.join(tmp, 'bundled', 'docx-reader')
    for (const [rel, body] of Object.entries(signed(files('0.1.0')))) {
      await fs.mkdir(path.dirname(path.join(doc, rel)), { recursive: true })
      await fs.writeFile(path.join(doc, rel), body)
    }
  })

  it('负对照:main.js 被改(registry 的 sha512 对得上)/ 没签 / 别的钥匙 / 多一个没签的文件 → 不进暂存区,已有的暂存区原样留着', async () => {
    // 已有一份签好的 0.2.0 暂存:坏的 0.3.0 不能把它挤掉
    expect(await checkDoc(serveDoc('0.2.0', tgz(signed(files('0.2.0')))))).toEqual(['docx-reader@0.2.0'])
    const tampered = { ...signed(files('0.3.0')), 'main.js': '// evil' }
    const cases: Array<[string, Buffer, RegExp]> = [
      ['main.js 被改', tgz(tampered), /signature: main\.js does not match/],
      ['没签', tgz(files('0.3.0')), /signature: no readable SIGNATURE/],
      ['别的钥匙', tgz(signed(files('0.3.0'), testKeyPair().privateKey)), /signature: signature does not match/],
      ['多一个没签的文件', tgz({ ...signed(files('0.3.0')), 'skills/x.md': 'x' }), /signature: skills is not covered/],
      ['签过的目录里多一个没签的文件', tgz({ ...signed(files('0.3.0')), 'assets/extra.js': 'x' }), /signature: assets\/extra\.js is not covered/],
      // 门禁看第一份 manifest、落盘的是最后一份:重复落点整包拒
      ['重复条目', tgz({ ...signed(files('0.3.0')), 'Main.js': '// evil' }), /duplicate path in package: Main\.js/],
      ['NTFS 数据流路径', tgz({ ...signed(files('0.3.0')), 'main.js:evil': 'x' }), /unsafe path in package: main\.js:evil/],
    ]
    for (const [name, buf, reason] of cases) {
      logs = []
      expect(await checkDoc(serveDoc('0.3.0', buf)), name).toEqual([])
      expect(logs.join('\n'), name).toMatch(reason)
      expect(JSON.parse(await fs.readFile(path.join(pend(), 'manifest.json'), 'utf8')).version, name).toBe('0.2.0')
      expect(await fs.readFile(path.join(pend(), 'main.js'), 'utf8'), name).toBe('// reader 0.2.0')
      expect((await fs.readdir(path.dirname(pend()))).sort(), name).toEqual(['docx-reader'])
    }
    // 正对照:签好的 0.3.0 → 换掉暂存,下次播种装上
    expect(await checkDoc(serveDoc('0.3.0', tgz(signed(files('0.3.0')))))).toEqual(['docx-reader@0.3.0'])
    const r = await seedBuiltinBundles(root, [docSource()], { appVersion: '2.11.5', log: (m) => logs.push(m) })
    expect(r.installed).toEqual(['docx-reader'])
    expect(await fs.readFile(path.join(root, 'docx-reader', 'main.js'), 'utf8')).toBe('// reader 0.3.0')
  })

  it('暂存区被改过(落盘后 main.js 换了):不算已有版本,重新下载签好的那份', async () => {
    expect(await checkDoc(serveDoc('0.2.0', tgz(signed(files('0.2.0')))))).toEqual(['docx-reader@0.2.0'])
    await fs.writeFile(path.join(pend(), 'main.js'), '// evil')
    expect(await checkDoc(serveDoc('0.2.0', tgz(signed(files('0.2.0')))))).toEqual(['docx-reader@0.2.0'])
    expect(await fs.readFile(path.join(pend(), 'main.js'), 'utf8')).toBe('// reader 0.2.0')
  })

  it('已装的同 id 副本没签(商店 / 开发者装的):照常当基线,和最新版一样就不下载', async () => {
    const installed = path.join(root, 'docx-reader')
    await fs.mkdir(installed, { recursive: true })
    await fs.writeFile(path.join(installed, 'manifest.json'), manifest('docx-reader', '0.2.0'))
    await fs.writeFile(path.join(installed, 'main.js'), '// dev build')
    const reg = registry(serveDoc('0.2.0', tgz(signed(files('0.2.0')))))
    expect(await checkBuiltinUpdates({ pluginsRoot: root, sources: [docSource()], appVersion: '2.11.5', registries: [R1], fetch: reg.fetch, log: () => {} })).toEqual([])
    expect(reg.calls.some((u) => u.endsWith('.tgz'))).toBe(false)
  })
})

describe('小洛书:源码内置也走 npm 热更新', () => {
  const desktopDir = path.resolve(__dirname, '..')
  const [luoshu] = sourceBundles({ isPackaged: false, resourcesPath: '/resources', appPath: desktopDir, agentBackend: true })
  const ext = path.resolve(desktopDir, '../extensions/forsion-luoshu')
  const read = (rel: string): string => readFileSync(path.join(ext, rel), 'utf8')
  /** 用仓里这份小洛书打一个「npm 上的新版」:两份 manifest 改版本号,界面和引擎入口各带一行新版标记。 */
  const luoshuTgz = (version: string, extra: object = {}, o: { engine?: object; drop?: string } = {}): Buffer => {
    const files: Record<string, string> = { 'package.json': read('package.json') }
    for (const rel of ['main.js', 'spaces/luoshu/space.json', 'tangu-plugins/luoshu/index.mjs', 'tangu-plugins/luoshu/store.mjs']) files[rel] = read(rel)
    files['main.js'] += `\n// ui ${version}\n`
    files['tangu-plugins/luoshu/store.mjs'] += `\n// engine ${version}\n`
    files['tangu-plugins/luoshu/tangu-plugin.json'] = JSON.stringify({ ...JSON.parse(read('tangu-plugins/luoshu/tangu-plugin.json')), version, ...o.engine })
    files['manifest.json'] = JSON.stringify({ ...JSON.parse(read('manifest.json')), version, ...extra })
    if (o.drop) delete files[o.drop]
    return tgz(files)
  }
  const serveLuoshu = (version: string, buf: Buffer): Record<string, () => Response> => ({
    [`${R1}/@forsion%2fluoshu`]: () => packument(version, sri(buf)),
    [tarballUrl(R1, '@forsion/luoshu', version)]: () => new Response(new Uint8Array(buf)),
  })
  const checkLuoshu = (fetch: RegistryFetch, appVersion = '2.15.2') =>
    checkBuiltinUpdates({ pluginsRoot: root, sources: [luoshu], appVersion, registries: [R1], fetch, log: (m) => logs.push(m) })

  it('包名 @forsion/luoshu,package.json / manifest / tangu-plugin.json 三处版本一致,files 盖住随包要的全部文件', () => {
    const pkg = JSON.parse(read('package.json'))
    expect(luoshu.pkg).toBe('@forsion/luoshu')
    expect(pkg.name).toBe(luoshu.pkg)
    expect(JSON.parse(read('manifest.json')).version).toBe(pkg.version)
    expect(JSON.parse(read('tangu-plugins/luoshu/tangu-plugin.json')).version).toBe(pkg.version)
    expect([...pkg.files].sort()).toEqual(['LICENSE', 'main.js', 'manifest.json', 'spaces', 'tangu-plugins'])
  })

  it('npm 上更新:暂存后下次播种换上(界面和引擎两半一起),随包那份不被改', async () => {
    const bundled = JSON.parse(read('manifest.json')).version
    await seedBuiltinBundles(root, [luoshu], { appVersion: '2.15.2' })
    const installed = path.join(root, 'forsion-luoshu')
    expect(JSON.parse(await fs.readFile(path.join(installed, 'manifest.json'), 'utf8')).version).toBe(bundled)
    expect(await checkLuoshu(registry(serveLuoshu('99.0.0', luoshuTgz('99.0.0'))).fetch)).toEqual(['forsion-luoshu@99.0.0'])
    const r = await seedBuiltinBundles(root, [luoshu], { appVersion: '2.15.2' })
    expect(r.updated).toEqual(['forsion-luoshu'])
    expect(JSON.parse(await fs.readFile(path.join(installed, 'manifest.json'), 'utf8')).version).toBe('99.0.0')
    expect(await fs.readFile(path.join(installed, 'tangu-plugins/luoshu/store.mjs'), 'utf8')).toContain('// engine 99.0.0')
    expect(await fs.readFile(path.join(installed, 'main.js'), 'utf8')).toContain('// ui 99.0.0')
    expect(JSON.parse(await fs.readFile(path.join(installed, 'tangu-plugins/luoshu/tangu-plugin.json'), 'utf8')).version).toBe('99.0.0')
    expect(JSON.parse(read('manifest.json')).version).toBe(bundled)
    // 同一版本再查:只问 packument,不重下
    const again = registry(serveLuoshu('99.0.0', luoshuTgz('99.0.0')))
    expect(await checkLuoshu(again.fetch)).toEqual([])
    expect(again.calls.filter((u) => u.endsWith('.tgz'))).toHaveLength(0)
  })

  it('宿主太旧(minAppVersion)的新版不暂存,已装那份不动', async () => {
    await seedBuiltinBundles(root, [luoshu], { appVersion: '2.15.2' })
    expect(await checkLuoshu(registry(serveLuoshu('99.0.1', luoshuTgz('99.0.1', { minAppVersion: '99.0.0' }))).fetch)).toEqual([])
    expect(await fs.stat(pendingDirFor(root, luoshu.dir)).then(() => true, () => false)).toBe(false)
  })

  it('负对照:半截包 / 引擎半身版本或插件 API 对不上 → 不暂存,已装那份不动', async () => {
    await seedBuiltinBundles(root, [luoshu], { appVersion: '2.15.2' })
    for (const [name, buf] of [
      ['no engine store', luoshuTgz('99.0.2', {}, { drop: 'tangu-plugins/luoshu/store.mjs' })],
      ['no ui', luoshuTgz('99.0.2', {}, { drop: 'main.js' })],
      ['engine version', luoshuTgz('99.0.2', {}, { engine: { version: '0.0.1' } })],
      ['engine api', luoshuTgz('99.0.2', {}, { engine: { apiVersion: 99 } })],
      ['engine id', luoshuTgz('99.0.2', {}, { engine: { id: 'other' } })],
    ] as const) {
      logs = []
      expect(await checkLuoshu(registry(serveLuoshu('99.0.2', buf)).fetch), name).toEqual([])
      expect(await fs.stat(pendingDirFor(root, luoshu.dir)).then(() => true, () => false), name).toBe(false)
      expect(logs.join('\n'), name).toContain('检查更新失败')
    }
  })

  it('npm 上还没有这个包(首发前):小洛书这行报错,别的内置包照常更新', async () => {
    const reg = registry(serve(R1, '0.5.6', tgz(pkgFiles('0.5.6'))))
    const staged = await checkBuiltinUpdates({ pluginsRoot: root, sources: [luoshu, cuSource()], appVersion: '2.15.2', registries: [R1], fetch: reg.fetch, log: (m) => logs.push(m) })
    expect(staged).toEqual(['tangu-computer-use@0.5.6'])
  })
})

describe('minitar 两份一致', () => {
  it('desktop 这份的正文逐字等于引擎那份(解第三方字节的安全边界,拒收规则不能漂移)', () => {
    const body = (file: string, header: number) => readFileSync(file, 'utf8').split('\n').slice(header).join('\n')
    expect(body(path.join(__dirname, 'minitar.ts'), 5)).toBe(body(path.join(__dirname, '../../tangu-agent/src/plugins/minitar.ts'), 1))
  })
  it('shared/minitar.ts(手机运行时那份)= 引擎那份只把 Buffer 换成 Uint8Array,别的一个字不差', () => {
    const from = (file: string) => { const s = readFileSync(file, 'utf8'); return s.slice(s.indexOf('const BLOCK = 512;')) }
    const swaps: Array<[string, string]> = [
      ['  data: Buffer;', '  data: Uint8Array;'],
      ["function readStr(b: Buffer, off: number, len: number): string {\n  const slice = b.subarray(off, off + len);\n  const nul = slice.indexOf(0);\n  return slice.subarray(0, nul === -1 ? len : nul).toString('utf8');",
        "const utf8 = new TextDecoder('utf-8');\n\nfunction readStr(b: Uint8Array, off: number, len: number): string {\n  const slice = b.subarray(off, off + len);\n  const nul = slice.indexOf(0);\n  return utf8.decode(slice.subarray(0, nul === -1 ? slice.length : nul));"],
      ['function readOctal(b: Buffer,', 'function readOctal(b: Uint8Array,'],
      ['function checksum(h: Buffer)', 'function checksum(h: Uint8Array)'],
      ["function paxPath(data: Buffer): string | undefined {\n  const s = data.toString('utf8');", 'function paxPath(data: Uint8Array): string | undefined {\n  const s = utf8.decode(data);'],
      ['export function untar(buf: Buffer)', 'export function untar(buf: Uint8Array)'],
      ['data: Buffer.from(data), mode:', 'data: new Uint8Array(data), mode:'],
      ['export function stripTopDir(entries: TarEntry[]): TarEntry[] {', 'export function stripTopDir<T extends { path: string }>(entries: T[]): T[] {'],
    ]
    let engine = from(path.join(__dirname, '../../tangu-agent/src/plugins/minitar.ts'))
    for (const [a, b] of swaps) { expect(engine).toContain(a); engine = engine.replace(a, b) }
    expect(from(path.join(__dirname, '../shared/minitar.ts'))).toBe(engine)
  })
})

it('reports checking, download, staged, cached pending and per-package failure to the UI', async () => {
  const buf = tgz(pkgFiles('0.5.6'))
  const states: import('../shared/corePlugins').CorePluginUpdate[] = []
  const reg = registry(serve(R1, '0.5.6', buf))
  await check(reg.fetch, { onStatus: (s) => states.push(s) })
  expect(states.map((s) => s.phase)).toContain('downloading')
  expect(states.at(-1)).toMatchObject({ phase: 'staged', installedVersion: '0.5.5', pendingVersion: '0.5.6' })
  await check(reg.fetch, { onStatus: (s) => states.push(s) })
  expect(states.at(-1)?.phase).toBe('staged')
  await check(registry({}).fetch, { onStatus: (s) => states.push(s) })
  expect(states.at(-1)).toMatchObject({ phase: 'error', pendingVersion: '0.5.6' })
})

describe('resolveLatest 的 dist-tag 参数(引擎按安装包线查)', () => {
  const doc = (tags: Record<string, string>): (() => Response) => () =>
    new Response(JSON.stringify({ 'dist-tags': tags, versions: Object.fromEntries(Object.values(tags).map((v) => [v, { dist: { integrity: 'sha512-x' } }])) }))
  const url = (reg: string): string => `${reg}/@forsion%2ftangu-computer-use`
  const line = 'desktop-2.0.0'

  it('取指定标签,不取 latest', async () => {
    const { fetch } = registry({ [url(R1)]: doc({ latest: '1.0.0', [line]: '0.9.1' }) })
    expect(await resolveLatest(PKG, [R1], fetch, line)).toEqual({ version: '0.9.1', integrity: 'sha512-x', tarballs: [tarballUrl(R1, PKG, '0.9.1')] })
  })

  it('第一个 registry 还没同步到这个标签:问下一个,tarball 先从有标签的那个下', async () => {
    const { fetch } = registry({ [url(R1)]: doc({ latest: '1.0.0' }), [url(R2)]: doc({ latest: '1.0.0', [line]: '0.9.1' }) })
    expect((await resolveLatest(PKG, [R1, R2], fetch, line))?.tarballs).toEqual([tarballUrl(R2, PKG, '0.9.1'), tarballUrl(R1, PKG, '0.9.1')])
  })

  it('答上的都没有这个标签 → null;一个都没答上才抛', async () => {
    expect(await resolveLatest(PKG, [R1, R2], registry({ [url(R2)]: doc({ latest: '1.0.0' }) }).fetch, line)).toBeNull()
    await expect(resolveLatest(PKG, [R1, R2], registry({}).fetch, line)).rejects.toThrow(/r1\.test: HTTP 404 · r2\.test: HTTP 404/)
  })
})
