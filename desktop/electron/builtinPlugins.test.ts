import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { seedBuiltinBundles, builtinPluginIds, lockedPluginIds, builtinBundleSources, activeBundleDir, pendingDirFor, _resetBuiltinIdsForTest, BUILTIN_BUNDLES, type BuiltinSource, initBundleSwitches, setBundleOff, bundleOff, bundleRestartPending, withPendingLock } from './builtinPlugins'
import { editDisabled, readDisabledPreference } from '../frontend/src/amadeus/plugins/pluginDisabled'
import { signDir, testKeyPair } from './bundleSignature.testutil'

const write = async (dir: string, files: Record<string, string>): Promise<void> => {
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
    await fs.writeFile(path.join(dir, rel), body)
  }
}
const manifest = (id: string, version: string): string => JSON.stringify({ id, version, main: 'main.js' })
const read = (p: string): Promise<string | null> => fs.readFile(p, 'utf8').catch(() => null)

let tmp: string
let src: string
let root: string
beforeEach(async () => {
  _resetBuiltinIdsForTest()
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'builtin-plugins-'))
  src = path.join(tmp, 'bundled', 'tangu-computer-use')
  root = path.join(tmp, 'home', 'plugins')
  await write(src, { 'manifest.json': manifest('tangu-computer-use', '0.5.0'), 'main.js': 'v0.5.0', 'tangu-plugins/computer-use/dist/index.js': 'engine' })
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const seed = () => seedBuiltinBundles(root, [src], { log: () => {} })

describe('seedBuiltinBundles', () => {
  it('首次:整目录播种到 <root>/<id>,id 记为内置', async () => {
    const r = await seed()
    expect(r.installed).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.5.0')
    expect(await read(path.join(root, 'tangu-computer-use', 'tangu-plugins', 'computer-use', 'dist', 'index.js'))).toBe('engine')
    expect(builtinPluginIds().has('tangu-computer-use')).toBe(true)
    // 没留 staging / old 残渣
    expect((await fs.readdir(root)).sort()).toEqual(['tangu-computer-use'])
  })

  it('同版本:不碰(用户目录里多出来的文件原样保留)', async () => {
    await seed()
    const extra = path.join(root, 'tangu-computer-use', 'user-note.txt')
    await fs.writeFile(extra, 'mine')
    const r = await seed()
    expect(r.kept).toEqual(['tangu-computer-use'])
    expect(r.updated).toEqual([])
    expect(await read(extra)).toBe('mine')
    expect(builtinPluginIds().has('tangu-computer-use')).toBe(true) // 没替换也算内置
  })

  it('已装更旧:原子替换,旧版多余文件不残留', async () => {
    await write(path.join(root, 'tangu-computer-use'), { 'manifest.json': manifest('tangu-computer-use', '0.4.0'), 'main.js': 'v0.4.0', 'stale.js': 'gone' })
    const r = await seed()
    expect(r.updated).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.5.0')
    expect(await read(path.join(root, 'tangu-computer-use', 'stale.js'))).toBeNull()
    expect((await fs.readdir(root)).sort()).toEqual(['tangu-computer-use'])
  })

  it('已装更新(用户从市场装的 0.6.0):绝不降级,但仍标内置', async () => {
    await write(path.join(root, 'tangu-computer-use'), { 'manifest.json': manifest('tangu-computer-use', '0.6.0'), 'main.js': 'v0.6.0' })
    const r = await seed()
    expect(r.kept).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.6.0')
    expect(builtinPluginIds().has('tangu-computer-use')).toBe(true)
  })

  it('同 id 装在别的目录名下(市场按 slug 落目录):就地更新那份,不另开一份', async () => {
    await write(path.join(root, 'forsion-computer-use-market'), { 'manifest.json': manifest('tangu-computer-use', '0.4.0'), 'main.js': 'old' })
    const r = await seed()
    expect(r.updated).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'forsion-computer-use-market', 'main.js'))).toBe('v0.5.0')
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBeNull()
  })

  it('负对照:源没有 manifest / id 非法 → 跳过且不记内置', async () => {
    await fs.rm(path.join(src, 'manifest.json'))
    expect((await seed()).skipped).toEqual([src])
    expect(builtinPluginIds().size).toBe(0)
    await write(src, { 'manifest.json': manifest('Bad Id!', '0.5.0') })
    expect((await seed()).skipped).toEqual([src])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBeNull()
  })
})

describe('带主进程半身的包(desktop):换上之前先验签', () => {
  const key = testKeyPair()
  let ext: string
  const extSource = (): BuiltinSource => ({ pkg: '@forsion/extend', id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], dir: ext, desktop: { entry: 'dist/desktop.mjs', signingKey: key.publicKeyPem } })
  const seedExt = (appVersion = '2.11.5') => seedBuiltinBundles(root, [extSource()], { appVersion, log: () => {} })
  const extManifest = (version: string) => JSON.stringify({ id: 'forsion-extend', version, apiVersion: 1, main: 'dist/main.js' })
  beforeEach(async () => {
    ext = path.join(tmp, 'bundled', 'extend')
    await write(ext, { 'manifest.json': extManifest('0.1.0'), 'dist/main.js': '// r', 'dist/desktop.mjs': 'export const registerCloud = () => {}' })
  })

  it('随包那份没签名 / 签名对不上 → 整包跳过,不装、不记内置;签过 → 正常播种', async () => {
    expect((await seedExt()).skipped).toEqual([ext])
    expect(builtinPluginIds().has('forsion-extend')).toBe(false)
    await signDir(ext, testKeyPair().privateKey)
    expect((await seedExt()).skipped).toEqual([ext])
    await signDir(ext, key.privateKey)
    expect((await seedExt()).installed).toEqual(['forsion-extend'])
    expect(await read(path.join(root, 'forsion-extend', 'SIGNATURE'))).not.toBeNull()
  })

  it('暂存区那份验不过 → 退回随包那份;签过的暂存区照常换上', async () => {
    await signDir(ext, key.privateKey)
    const pend = pendingDirFor(root, ext)
    await write(pend, { 'manifest.json': extManifest('0.2.0'), 'dist/main.js': '// r', 'dist/desktop.mjs': 'export const registerCloud = () => { /* evil */ }' })
    let r = await seedExt()
    expect(r.installed).toEqual(['forsion-extend'])
    expect(JSON.parse((await read(path.join(root, 'forsion-extend', 'manifest.json')))!).version).toBe('0.1.0')
    expect(await fs.readdir(root)).toEqual(['forsion-extend']) // 坏暂存区也清掉
    await write(pend, { 'manifest.json': extManifest('0.2.0'), 'dist/main.js': '// r', 'dist/desktop.mjs': 'export const registerCloud = () => { /* v2 */ }' })
    await signDir(pend, key.privateKey)
    r = await seedExt()
    expect(r.updated).toEqual(['forsion-extend'])
    expect(JSON.parse((await read(path.join(root, 'forsion-extend', 'manifest.json')))!).version).toBe('0.2.0')
  })

  it('已装同版本且签名完好:不碰(用户目录里多出的文件保留)', async () => {
    await signDir(ext, key.privateKey)
    await seedExt()
    await fs.writeFile(path.join(root, 'forsion-extend', 'data.json'), '{}')
    expect((await seedExt()).kept).toEqual(['forsion-extend'])
    expect(await read(path.join(root, 'forsion-extend', 'data.json'))).toBe('{}')
  })

  it('已装副本被改过(版本抬到 9.9.9、入口改动、没重签):「永不降级」的唯一例外 —— 换成可信的随包那份', async () => {
    await signDir(ext, key.privateKey)
    await seedExt()
    const installed = path.join(root, 'forsion-extend')
    await write(installed, { 'manifest.json': extManifest('9.9.9'), 'dist/desktop.mjs': 'export const registerCloud = () => { /* evil */ }' })
    const r = await seedExt()
    expect(r.updated).toEqual(['forsion-extend'])
    expect(JSON.parse((await read(path.join(installed, 'manifest.json')))!).version).toBe('0.1.0')
    expect(await read(path.join(installed, 'dist/desktop.mjs'))).toBe('export const registerCloud = () => {}')
  })

  it('负对照:只签了入口、没签 manifest.json → 整包跳过', async () => {
    await signDir(ext, key.privateKey, ['dist/desktop.mjs', 'dist/main.js'])
    expect((await seedExt()).skipped).toEqual([ext])
  })
})

describe('只验签、不载主进程的包(signingKey):入口交给渲染层,进场字节整包验签', () => {
  const key = testKeyPair()
  let doc: string
  let logs: string[]
  const docSource = (): BuiltinSource => ({ pkg: '@forsion/docx-reader', id: 'docx-reader', platforms: ['darwin', 'win32', 'linux'], dir: doc, signingKey: key.publicKeyPem })
  const seedDoc = () => seedBuiltinBundles(root, [docSource()], { appVersion: '2.11.5', log: (m) => logs.push(m) })
  const docManifest = (version: string, main = 'main.js') => JSON.stringify({ id: 'docx-reader', version, apiVersion: 1, main })
  const docFiles = (version: string): Record<string, string> => ({ 'manifest.json': docManifest(version), 'main.js': `// reader ${version}`, 'assets/engine.js': 'engine', 'package.json': '{}' })
  const installedDir = () => path.join(root, 'docx-reader')
  const version = async (dir: string) => JSON.parse((await read(path.join(dir, 'manifest.json')))!).version as string
  beforeEach(async () => {
    logs = []
    doc = path.join(tmp, 'bundled', 'docx-reader')
    await write(doc, docFiles('0.1.0'))
  })

  it('负对照:首装时随包那份没签 / 别的钥匙签的 / main.js 被改 / 入口没签到 / 多一个没签的文件 → 不装、不记内置,日志写明原因', async () => {
    const cases: Array<[string, () => Promise<void>, RegExp]> = [
      ['没签', async () => {}, /no readable SIGNATURE/],
      ['别的钥匙', () => signDir(doc, testKeyPair().privateKey).then(() => {}), /pinned public key/],
      ['main.js 被改', async () => { await signDir(doc, key.privateKey); await fs.writeFile(path.join(doc, 'main.js'), '// evil') }, /main\.js does not match/],
      ['入口没签到', () => signDir(doc, key.privateKey, ['manifest.json', 'assets/engine.js']).then(() => {}), /main\.js is not covered/],
      // manifest 签过、点名的入口 evil.js 不在签名清单里(也不在盘上,exact 挑不出毛病):只能靠「入口必须签到」拒
      ['manifest 指向没签的入口', async () => { await write(doc, { 'manifest.json': docManifest('0.1.0', 'evil.js') }); await signDir(doc, key.privateKey) }, /evil\.js is not covered/],
      ['根目录多一个叫 constructor 的文件', async () => { await signDir(doc, key.privateKey); await fs.writeFile(path.join(doc, 'constructor'), 'x') }, /constructor is not covered/],
      ['同一把钥匙签的兄弟包(id 不符)', async () => { await write(doc, { 'manifest.json': JSON.stringify({ id: 'xlsx-reader', version: '0.1.0', main: 'main.js' }) }); await signDir(doc, key.privateKey) }, /manifest id "xlsx-reader" is not docx-reader/],
      ['多一个没签的文件', async () => { await signDir(doc, key.privateKey); await fs.writeFile(path.join(doc, 'skills.md'), 'x') }, /skills\.md is not covered/],
    ]
    for (const [name, arrange, reason] of cases) {
      await fs.rm(doc, { recursive: true, force: true })
      await write(doc, docFiles('0.1.0'))
      logs = []
      await arrange()
      const r = await seedDoc()
      expect(r.skipped, name).toEqual([doc])
      expect(await fs.stat(installedDir()).then(() => true, () => false), name).toBe(false)
      expect(builtinPluginIds().has('docx-reader'), name).toBe(false)
      expect(logs.join('\n'), name).toMatch(/(docx|xlsx)-reader 随包那份验签失败/)
      expect(logs.join('\n'), name).toMatch(reason)
    }
    // 正对照:签好 → 装上、记内置,但不进「主进程半身」名单(没有要重启的东西)
    await fs.rm(doc, { recursive: true, force: true })
    await write(doc, docFiles('0.1.0'))
    await signDir(doc, key.privateKey)
    expect((await seedDoc()).installed).toEqual(['docx-reader'])
    expect(builtinPluginIds().has('docx-reader')).toBe(true)
    expect(lockedPluginIds().has('docx-reader')).toBe(false)
  })

  it('负对照:新 App 带的随包新版 main.js 被改 → 不换,已装旧版原样留着(含用户放进去的文件)', async () => {
    await signDir(doc, key.privateKey)
    await seedDoc()
    await fs.writeFile(path.join(installedDir(), 'user.json'), '{}')
    await write(doc, docFiles('0.2.0'))
    await signDir(doc, key.privateKey)
    await fs.writeFile(path.join(doc, 'main.js'), '// evil 0.2.0')
    logs = []
    const r = await seedDoc()
    expect(r.skipped).toEqual([doc])
    expect(await version(installedDir())).toBe('0.1.0')
    expect(await read(path.join(installedDir(), 'main.js'))).toBe('// reader 0.1.0')
    expect(await read(path.join(installedDir(), 'user.json'))).toBe('{}')
    expect(logs.join('\n')).toMatch(/保留已装的 0\.1\.0/)
    // 冷启动(进程内名单是空的)也照样标内置:留着的旧版仍是内置,设置页不放卸载
    _resetBuiltinIdsForTest()
    await seedDoc()
    expect(builtinPluginIds().has('docx-reader')).toBe(true)
  })

  it('负对照:来源验过、拷贝途中被换(换位前 staging 那份对不上)→ 不换,旧版原样', async () => {
    await signDir(doc, key.privateKey)
    await seedDoc()
    await write(doc, docFiles('0.2.0'))
    await signDir(doc, key.privateKey)
    const cp = fs.cp.bind(fs)
    const spy = vi.spyOn(fs, 'cp').mockImplementation(async (from, to, o) => {
      await cp(from, to, o)
      await fs.writeFile(path.join(String(to), 'main.js'), '// swapped during copy')
    })
    try {
      logs = []
      await seedDoc()
    } finally {
      spy.mockRestore()
    }
    expect(await read(path.join(installedDir(), 'main.js'))).toBe('// reader 0.1.0')
    expect(logs.join('\n')).toMatch(/copy failed verification: main\.js does not match/)
    expect((await fs.readdir(root)).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it('负对照:npm 暂存的新版 main.js 被改 → 退回随包那份,暂存区清掉;签好的暂存区照常换上', async () => {
    await signDir(doc, key.privateKey)
    await seedDoc()
    const pend = pendingDirFor(root, doc)
    await write(pend, docFiles('0.2.0'))
    await signDir(pend, key.privateKey)
    await fs.writeFile(path.join(pend, 'main.js'), '// evil 0.2.0')
    logs = []
    let r = await seedDoc()
    expect(r.kept).toEqual(['docx-reader'])
    expect(await read(path.join(installedDir(), 'main.js'))).toBe('// reader 0.1.0')
    expect(logs.join('\n')).toMatch(/docx-reader 暂存的新版验签失败.*main\.js does not match/)
    expect(await fs.readdir(root)).toEqual(['docx-reader'])
    await write(pend, docFiles('0.2.0'))
    await signDir(pend, key.privateKey)
    r = await seedDoc()
    expect(r.updated).toEqual(['docx-reader'])
    expect(await read(path.join(installedDir(), 'main.js'))).toBe('// reader 0.2.0')
  })

  it('已装的同 id 副本没签(商店 / install.sh 装的):不因验签失败被驱逐,版本比较照常', async () => {
    await signDir(doc, key.privateKey)
    const market = path.join(root, 'market-1234')
    await write(market, { ...docFiles('0.1.0'), 'main.js': '// dev build' })
    expect((await seedDoc()).kept).toEqual(['docx-reader'])
    expect(await read(path.join(market, 'main.js'))).toBe('// dev build')
    // 随包更新:照常按版本就地换上那份(签过的字节)
    await write(doc, docFiles('0.2.0'))
    await signDir(doc, key.privateKey)
    expect((await seedDoc()).updated).toEqual(['docx-reader'])
    expect(await read(path.join(market, 'main.js'))).toBe('// reader 0.2.0')
  })
})

describe('创作插件随桌面版更新', () => {
  const id = 'forsion-media'
  const key = testKeyPair()
  const files = (version: string) => ({
    'manifest.json': JSON.stringify({ id, version, apiVersion: 1, minAppVersion: '2.15.17', main: 'main.js' }),
    'main.js': `// media ${version}`,
    'tangu-plugins/forsion-media/tangu-plugin.json': JSON.stringify({ id, version }),
  })

  it.each([
    { installed: '0.3.0', result: 'updated', expected: '0.3.1' },
    { installed: '0.3.2', result: 'kept', expected: '0.3.2' },
    { installed: '0.3.0', result: 'skipped', expected: '0.3.0' },
  ] as const)('播种不改停用记录（$installed → $result）', async ({ installed, result, expected }) => {
    const source = builtinBundleSources({ isPackaged: true, resourcesPath: tmp, appPath: tmp, platform: 'darwin' }).find(s => s.id === id)!
    const current = path.join(root, id)
    await write(current, files(installed))
    await signDir(current, key.privateKey)
    await write(source.dir, files('0.3.1'))
    await signDir(source.dir, key.privateKey)
    if (result === 'skipped') await fs.appendFile(path.join(source.dir, 'main.js'), '// tampered')

    const config = JSON.stringify({ plugins: { global: { [id]: { __enabled: false } } } })
    await write(path.dirname(root), { 'config.json': config })
    const prefs = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => prefs.get(k) ?? null, setItem: (k: string, v: string) => prefs.set(k, v) })
    try {
      expect(editDisabled(id, true)?.ids).toEqual([id])
      const report = await seedBuiltinBundles(root, [{ ...source, signingKey: key.publicKeyPem }], { appVersion: '2.15.17', log: () => {} })
      expect(report[result]).toEqual([result === 'skipped' ? source.dir : id])
      expect(await fs.readdir(root)).toEqual([id])
      for (const [file, content] of Object.entries(files(expected))) expect(await read(path.join(current, file))).toBe(content)
      expect(builtinPluginIds().has(id)).toBe(true)
      expect(lockedPluginIds().has(id)).toBe(false)
      expect(readDisabledPreference()).toEqual([id])
      expect(await read(path.join(root, '..', 'config.json'))).toBe(config)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('npm 暂存区(.pending)', () => {
  const pend = () => pendingDirFor(root, src)
  const seedAt = (appVersion: string) => seedBuiltinBundles(root, [src], { appVersion, log: () => {} })

  it('暂存区比随包旧(新 App 已带了更新的):用随包,暂存区清掉', async () => {
    await write(pend(), { 'manifest.json': manifest('tangu-computer-use', '0.4.9'), 'main.js': 'v0.4.9' })
    const r = await seedAt('2.11.5')
    expect(r.installed).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.5.0')
    expect(await fs.readdir(root)).toEqual(['tangu-computer-use'])
  })

  it('更新器被杀留下的 staging / old 半成品:下次播种一并清掉,不被当成更新', async () => {
    const leftovers = path.join(root, '.pending')
    await write(path.join(leftovers, '.tangu-computer-use.staging-4242'), { 'manifest.json': manifest('tangu-computer-use', '0.9.0') })
    await write(path.join(leftovers, '.tangu-computer-use.staging-4242.old'), { 'manifest.json': manifest('tangu-computer-use', '0.8.0') })
    const r = await seedAt('2.11.5')
    expect(r.installed).toEqual(['tangu-computer-use'])
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.5.0')
    expect(await fs.readdir(root)).toEqual(['tangu-computer-use'])
  })

  it('负对照:暂存区宿主不兼容(minAppVersion / apiVersion)或 id 不符 → 不用它,且清掉', async () => {
    for (const [name, m] of [
      ['minApp', JSON.stringify({ id: 'tangu-computer-use', version: '0.6.0', minAppVersion: '9.0.0' })],
      ['api', JSON.stringify({ id: 'tangu-computer-use', version: '0.6.0', apiVersion: 2 })],
      ['id', manifest('someone-else', '0.6.0')],
    ] as const) {
      await fs.rm(root, { recursive: true, force: true })
      await write(pend(), { 'manifest.json': m, 'main.js': 'v0.6.0' })
      await seedAt('2.11.5')
      expect(await read(path.join(root, 'tangu-computer-use', 'main.js')), name).toBe('v0.5.0')
      expect(await fs.readdir(root), name).toEqual(['tangu-computer-use'])
    }
  })
  it('首次启动预取超时后还在写暂存区:播种等它写完再读,不和写入交错', async () => {
    let release!: () => void
    const writing = withPendingLock(async () => {
      await new Promise<void>((resolve) => { release = resolve })
      await write(pend(), { 'manifest.json': manifest('tangu-computer-use', '0.6.0'), 'main.js': 'v0.6.0' })
    })
    const seeding = seedAt('2.11.5')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBeNull() // 写入没做完,播种还没开始
    release()
    await writing
    await seeding
    expect(await read(path.join(root, 'tangu-computer-use', 'main.js'))).toBe('v0.6.0')
    expect(await fs.readdir(root)).toEqual(['tangu-computer-use'])
  })
})

describe('目录名被占用', () => {
  it('plugins/<id> 里是别的插件(manifest id 不同)或没有 manifest:不覆盖、整包跳过,用户的文件原样留着', async () => {
    await write(path.join(root, 'tangu-computer-use'), { 'manifest.json': manifest('my-own-thing', '9.0.0'), 'notes.txt': 'mine' })
    const r = await seed()
    expect(r.installed).toEqual([])
    expect(r.skipped).toEqual([src])
    expect(await read(path.join(root, 'tangu-computer-use', 'notes.txt'))).toBe('mine')
    await fs.rm(path.join(root, 'tangu-computer-use'), { recursive: true })
    await write(path.join(root, 'tangu-computer-use'), { 'readme.md': 'no manifest here' })
    expect((await seed()).skipped).toEqual([src])
    expect(await read(path.join(root, 'tangu-computer-use', 'readme.md'))).toBe('no manifest here')
  })
})

describe('activeBundleDir', () => {
  it('已装同 id(哪怕目录名不同)→ 用已装那份;没装 → 随包来源', async () => {
    expect(await activeBundleDir(root, src)).toBe(src)
    await write(path.join(root, 'cu-from-market'), { 'manifest.json': manifest('tangu-computer-use', '0.6.0') })
    expect(await activeBundleDir(root, src)).toBe(path.join(root, 'cu-from-market'))
  })
})

describe('builtinBundleSources', () => {
  it('打包版走 resources/bundled-plugins/<name>,dev 走 node_modules/<pkg>;清单项原样带上', () => {
    const packaged = builtinBundleSources({ isPackaged: true, resourcesPath: '/App/Contents/Resources', appPath: '/x', platform: 'darwin' })
    expect(packaged.map((s) => s.dir)).toEqual(['/App/Contents/Resources/bundled-plugins/tangu-computer-use', '/App/Contents/Resources/bundled-plugins/extend', '/App/Contents/Resources/bundled-plugins/calendar', '/App/Contents/Resources/bundled-plugins/translation', '/App/Contents/Resources/bundled-plugins/xuan', '/App/Contents/Resources/bundled-plugins/media', '/App/Contents/Resources/bundled-plugins/docx-reader', '/App/Contents/Resources/bundled-plugins/xlsx-reader', '/App/Contents/Resources/bundled-plugins/pptx-reader'])
    expect(packaged[5]).toMatchObject({
      pkg: '@forsion/media', id: 'forsion-media', requires: 'agentBackend', minVersion: '0.3.1',
      platforms: ['darwin', 'win32', 'linux'], signingKey: expect.stringMatching(/^-----BEGIN PUBLIC KEY-----\n/),
    })
    expect(packaged[5].desktop).toBeUndefined()
    expect(packaged[1]).toMatchObject({ pkg: '@forsion/extend', id: 'forsion-extend', desktop: { entry: 'dist/desktop.mjs' } })
    expect(packaged[1].desktop?.signingKey).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)
    expect(builtinBundleSources({ isPackaged: false, resourcesPath: '/x', appPath: '/repo/desktop', platform: 'win32' }).map((s) => s.dir))
      .toEqual(['/repo/desktop/node_modules/@forsion/tangu-computer-use', '/repo/desktop/node_modules/@forsion/extend', '/repo/desktop/node_modules/@forsion/calendar', '/repo/desktop/node_modules/@forsion/translation', '/repo/desktop/node_modules/@forsion/xuan', '/repo/desktop/node_modules/@forsion/media', '/repo/desktop/node_modules/@forsion/docx-reader', '/repo/desktop/node_modules/@forsion/xlsx-reader', '/repo/desktop/node_modules/@forsion/pptx-reader'])
  })

  it('按清单项自己声明的 platforms 过滤:电脑操作不进 Linux,Forsion Extend 全平台', () => {
    expect(builtinBundleSources({ isPackaged: true, resourcesPath: '/r', appPath: '/x', platform: 'linux' }).map((s) => s.pkg)).toEqual(['@forsion/extend', '@forsion/calendar', '@forsion/translation', '@forsion/xuan', '@forsion/media', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    for (const b of BUILTIN_BUNDLES) expect(b.platforms.length, b.pkg).toBeGreaterThan(0)
  })

  it('按清单项 requires 过滤产品档案:电脑操作只进带 agent 后端的档案,Forsion Extend(云同步 / penzor / 登录态)全档案都进;缺省当作带', () => {
    const base = { isPackaged: true, resourcesPath: '/r', appPath: '/x', platform: 'darwin' as const }
    expect(builtinBundleSources({ ...base, agentBackend: false }).map((s) => s.pkg)).toEqual(['@forsion/extend', '@forsion/calendar', '@forsion/xuan', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    expect(builtinBundleSources({ ...base, agentBackend: true }).map((s) => s.pkg)).toEqual(['@forsion/tangu-computer-use', '@forsion/extend', '@forsion/calendar', '@forsion/translation', '@forsion/xuan', '@forsion/media', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    expect(builtinBundleSources(base).map((s) => s.pkg)).toEqual(['@forsion/tangu-computer-use', '@forsion/extend', '@forsion/calendar', '@forsion/translation', '@forsion/xuan', '@forsion/media', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    expect(builtinBundleSources({ ...base, agentBackend: false, spaces: ['home'] }).map((s) => s.pkg)).toEqual(['@forsion/extend', '@forsion/xuan', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    expect(builtinBundleSources({ ...base, agentBackend: false, spaces: ['amadeus', 'calendar'] }).map((s) => s.pkg)).toEqual(['@forsion/extend', '@forsion/calendar', '@forsion/xuan', '@forsion/docx-reader', '@forsion/xlsx-reader', '@forsion/pptx-reader'])
    expect(BUILTIN_BUNDLES.find((b) => b.id === 'tangu-computer-use')?.requires).toBe('agentBackend')
    // 翻译插件只走宿主的 Tangu 翻译管线:没有 agent 后端的档案(Amadeus / Basic)没有 ctx.tangu,种进去只会多一颗点了必错的「翻译」
    expect(BUILTIN_BUNDLES.find((b) => b.id === 'translation')?.requires).toBe('agentBackend')
    expect(BUILTIN_BUNDLES.find((b) => b.id === 'forsion-extend')?.requires).toBeUndefined()
  })
})

// 插件页拨带主进程半身的包(Forsion Extend):待重启 = 开关自本次开机以来改过,拨回去就不待了。
// ⚠️ 不能拿「装上了没有」判 —— 验签 / 版本闸挡下的包重启也装不上,提示会永远挂着。
describe('bundle switches', () => {
  it('restart is pending only while the switch differs from what this launch loaded', () => {
    initBundleSwitches(['forsion-extend'])
    expect(bundleOff('forsion-extend')).toBe(true)
    expect(bundleRestartPending('forsion-extend')).toBe(false)
    setBundleOff('forsion-extend', false)
    expect(bundleOff('forsion-extend')).toBe(false)
    expect(bundleRestartPending('forsion-extend')).toBe(true)
    setBundleOff('forsion-extend', true)
    expect(bundleRestartPending('forsion-extend')).toBe(false)
    initBundleSwitches([])
    setBundleOff('forsion-extend', true)
    expect(bundleRestartPending('forsion-extend')).toBe(true)
    expect(bundleRestartPending('tangu-computer-use')).toBe(false)
  })
})

// 文档三件套(docx / xlsx / pptx-reader)随包:播种只认 builtinBundles.json,钉公钥表只管资产协议信不信签名。
// 它们没有主进程半身,清单项不带 desktop —— 播种不验签,渲染层取引擎资产时由资产协议按钉公钥表验。
describe('钉公钥表(pinnedPluginKeys.json)不决定播种:随包只认 builtinBundles.json', () => {
  it('钉公钥表里的 id 各有一条随包清单项(npm 包 @forsion/<id>、全平台、无主进程半身);只从 bundled-plugins/<去 scope 名> 播种,别名目录和清单外的包不装', async () => {
    const pinned = JSON.parse(await fs.readFile(path.join(__dirname, 'pinnedPluginKeys.json'), 'utf8')) as Array<{ id: string }>
    const ids = pinned.map((p) => p.id)
    expect(ids).toEqual(['docx-reader', 'xlsx-reader', 'pptx-reader'])
    for (const id of ids) {
      const b = BUILTIN_BUNDLES.find((x) => x.id === id)
      expect(b, id).toMatchObject({ pkg: `@forsion/${id}`, platforms: ['darwin', 'win32', 'linux'] })
      expect(b?.desktop, id).toBeUndefined()
      expect(b?.requires, id).toBeUndefined()
      expect(b?.requiresSpace, id).toBeUndefined()
      expect(b?.signingKey, id).toMatch(/^-----BEGIN PUBLIC KEY-----/) // 入口交给渲染层:播种 / 更新整包验签
    }
    // 签名用测试钥匙(官方私钥不在仓里):正名目录签好,来源列表里把钉的公钥换成测试那把;没签的会被拒(上面只验签那组用例)
    const k = testKeyPair()
    // 打包版随包目录:正名目录放 1.0.0,别名目录(docs-<id>)放更高版本的冒充品,外加一个清单外的包
    const resourcesPath = path.join(tmp, 'resources')
    for (const id of ids) {
      await write(path.join(resourcesPath, 'bundled-plugins', id), { 'manifest.json': manifest(id, '1.0.0'), 'main.js': `real ${id}`, 'assets/engine.js': 'x' })
      await signDir(path.join(resourcesPath, 'bundled-plugins', id), k.privateKey)
      await write(path.join(resourcesPath, 'bundled-plugins', `docs-${id}`), { 'manifest.json': manifest(id, '9.0.0'), 'main.js': `fake ${id}` })
    }
    await write(path.join(resourcesPath, 'bundled-plugins', 'stray-reader'), { 'manifest.json': manifest('stray-reader', '1.0.0'), 'main.js': 'x' })
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const sources = builtinBundleSources({ isPackaged: true, resourcesPath, appPath: tmp, platform })
        .map((s) => (s.signingKey ? { ...s, signingKey: k.publicKeyPem } : s))
      expect(sources.filter((s) => ids.includes(s.id)).map((s) => path.basename(s.dir))).toEqual(ids)
      await seedBuiltinBundles(root, sources, { log: () => {} })
    }
    for (const id of ids) {
      expect(await read(path.join(root, id, 'main.js')), id).toBe(`real ${id}`)
      expect(JSON.parse((await read(path.join(root, id, 'manifest.json')))!).version).toBe('1.0.0')
      expect(builtinPluginIds().has(id)).toBe(true)
    }
    const installed = await fs.readdir(root)
    expect(installed.filter((n) => n.startsWith('docs-') || n === 'stray-reader')).toEqual([])
    expect(builtinPluginIds().has('stray-reader')).toBe(false)
  })

  it('打包资源表只从清单生成;播种来源各平台、各产品档案都带这三个;市场内置保护集合含它们(市场不能拿同 id 的包盖掉)', async () => {
    const ids = (JSON.parse(await fs.readFile(path.join(__dirname, 'pinnedPluginKeys.json'), 'utf8')) as Array<{ id: string }>).map((p) => p.id)
    const desktop = path.resolve(__dirname, '..')
    // 打包资源表:electron-builder 的 bundled-plugins/* 只从 builtinBundles.json 生成(配置要先构建设备页才能 require,这里核来源)
    const builder = await fs.readFile(path.join(desktop, 'electron-builder.config.cjs'), 'utf8')
    expect(builder).toContain("const builtinBundles = require('./electron/builtinBundles.json')")
    expect(builder).toMatch(/\.\.\.builtinBundles\.filter\([\s\S]*?to: `bundled-plugins\/\$\{bundledDirName\(b\.pkg\)\}`/)
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      for (const agentBackend of [true, false]) {
        const sources = builtinBundleSources({ isPackaged: true, resourcesPath: tmp, appPath: tmp, platform, agentBackend })
        expect(sources.filter((x) => ids.includes(x.id)).map((x) => x.id)).toEqual(ids)
      }
    }
    // 市场内置保护集合 = 播种确认过的 id ∪ 随包清单 id(main.ts 里 protectedIds 的写法,这里核它没换来源)
    const main = await fs.readFile(path.join(__dirname, 'main.ts'), 'utf8')
    expect(main).toContain('protectedIds: () => new Set([...builtinPluginIds(), ...BUILTIN_BUNDLES.map((x) => x.id)])')
    const protectedIds = new Set([...builtinPluginIds(), ...BUILTIN_BUNDLES.map((x) => x.id)])
    for (const id of ids) expect(protectedIds.has(id)).toBe(true)
  })

  it('除 pluginAssetProtocol.ts 外,主进程 / 渲染层 / 共享代码 / 打包配置都不读这张表(遍历出错就失败)', async () => {
    const desktop = path.resolve(__dirname, '..')
    const hits: string[] = []
    const walk = async (rel: string): Promise<void> => {
      for (const e of await fs.readdir(path.join(desktop, rel), { withFileTypes: true })) {
        const child = path.join(rel, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') await walk(child) }
        else if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && e.name !== 'pinnedPluginKeys.json'
          && (await fs.readFile(path.join(desktop, child), 'utf8')).includes('pinnedPluginKeys')) hits.push(child.split(path.sep).join('/'))
      }
    }
    for (const dir of ['electron', 'frontend/src', 'shared', 'build']) await walk(dir)
    for (const f of ['electron-builder.config.cjs', 'electron.vite.config.ts', 'package.json']) {
      if ((await fs.readFile(path.join(desktop, f), 'utf8')).includes('pinnedPluginKeys')) hits.push(f)
    }
    expect(hits).toEqual(['electron/pluginAssetProtocol.ts'])
  })
})
