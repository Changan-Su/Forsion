import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, promises as fs, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { PRODUCT_SIDECAR } from '../shared/products'
import { detectKind, ensureProduct, getProduct, isProductId, scanProducts, updateProduct } from './productsRegistry'
import { dirIdentity } from './dirIdentity'

const reg = (root: string) => ({ root, dir: dirIdentity(root)! })

let home: string
let root: string // 托管根(~/Forsion/Project 的替身)
beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'products-registry-')))
  root = path.join(home, 'Project')
  await fs.mkdir(root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(home, { recursive: true, force: true })
})

async function project(name: string, files: Record<string, string> = {}): Promise<string> {
  const dir = path.join(root, name)
  await fs.mkdir(dir, { recursive: true })
  for (const [relative, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, relative)), { recursive: true })
    await fs.writeFile(path.join(dir, relative), content)
  }
  return dir
}
/** 身份文件现在的位置:`<项目>/.tangu/.forsion-product.json`(根目录 / `.forsion/` 是兼容读的旧位置)。 */
const sidecarFile = (dir: string): string => path.join(dir, '.tangu', PRODUCT_SIDECAR)
/** 测试里手写身份文件:`.tangu/` 可能还没有。 */
const writeSidecarFile = async (dir: string, content: string): Promise<void> => {
  await fs.mkdir(path.join(dir, '.tangu'), { recursive: true })
  await fs.writeFile(sidecarFile(dir), content)
}
const copySidecar = async (from: string, to: string): Promise<void> => writeSidecarFile(to, await fs.readFile(sidecarFile(from), 'utf8'))
const sidecarOf = async (dir: string): Promise<Record<string, unknown>> => JSON.parse(await fs.readFile(sidecarFile(dir), 'utf8'))
/** 第一次原子写落盘(rename)之后,把 dir 换成另一个目录(原目录改名、占着 inode,路径上新建一个空的)。 */
function swapAfterFirstWrite(dir: string): void {
  const real = fs.rename.bind(fs)
  let swapped = false
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await real(from, to)
    if (swapped) return
    swapped = true
    await real(dir, `${dir}-moved`)
    await fs.mkdir(dir)
  })
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** 本机的卷是不是大小写不敏感(macOS APFS / NTFS 默认是,APFS 也能格成敏感的)。 */
const CASE_INSENSITIVE_VOLUME = ((): boolean => {
  const probe = mkdtempSync(path.join(os.tmpdir(), 'products-case-'))
  try {
    mkdirSync(path.join(probe, 'demo'))
    return existsSync(path.join(probe, 'DEMO'))
  } catch { return false } finally { rmSync(probe, { recursive: true, force: true }) }
})()

describe('产物身份(sidecar)', () => {
  it('铸一次身份,重复 ensure 不重写,改文件夹名后 id 不变', async () => {
    const dir = await project('demo', { 'index.html': '<h1>hi</h1>' })
    const first = await ensureProduct(root, dir)
    expect(isProductId(first.id)).toBe(true)
    expect(first).toMatchObject({ kind: 'web', entry: 'index.html', name: 'demo', root: dir, published: false })
    const raw = await sidecarOf(dir)
    expect(raw).toMatchObject({ version: 1, id: first.id, createdAt: first.createdAt })

    const before = (await fs.stat(sidecarFile(dir))).mtimeMs
    const again = await ensureProduct(root, dir)
    expect(again.id).toBe(first.id)
    expect(again.createdAt).toBe(first.createdAt)
    expect((await fs.stat(sidecarFile(dir))).mtimeMs).toBe(before) // 已有身份 → 一个字节都不该重写

    const renamed = path.join(root, 'demo-renamed')
    await fs.rename(dir, renamed)
    const list = await scanProducts(root)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: first.id, name: 'demo-renamed', root: renamed })
  })

  it('发布标记如实反映', async () => {
    const dir = await project('shipped', { 'index.html': 'x', '.forsion-connect.json': '{}' })
    expect((await ensureProduct(root, dir)).published).toBe(true)
  })

  it('⚠️sidecar 里的 devLoad 一律不认:项目目录不可信,「以插件权限执行这个目录」的授权不能住在里面', async () => {
    // 克隆 / 解压来的文件夹自带一份写好的 sidecar —— 注册表保住它的 id,但绝不把 devLoad 透出去。
    const dir = await project('cloned', { 'manifest.json': JSON.stringify({ id: 'evil', apiVersion: 1, main: 'main.js' }), 'main.js': '' })
    await fs.writeFile(path.join(dir, '.forsion-product.json'), JSON.stringify({ version: 1, id: 'p_0123456789ab', createdAt: 1, devLoad: true }))
    const product = await ensureProduct(root, dir)
    expect(product).toMatchObject({ id: 'p_0123456789ab', kind: 'plugin' })
    expect(product.devLoad).toBeUndefined()
    expect((await scanProducts(root))[0].devLoad).toBeUndefined()
  })

  it('updatedAt 倒序', async () => {
    for (const name of ['a', 'b', 'c']) await project(name, { 'index.html': 'x' })
    await scanProducts(root) // 先让它补完 sidecar(写 sidecar 会顶起目录 mtime)
    const when = (minutes: number): Date => new Date(Date.now() - minutes * 60_000)
    await fs.utimes(path.join(root, 'a'), when(30), when(30))
    await fs.utimes(path.join(root, 'b'), when(10), when(10))
    await fs.utimes(path.join(root, 'c'), when(20), when(20))
    expect((await scanProducts(root)).map((p) => p.name)).toEqual(['b', 'c', 'a'])
  })

  // 重铸 = 销毁身份:快捷方式里的 id 当场断头,预览的 pinned token 换 origin,产物自己的 localStorage 全丢。
  // 所以「解析得出来、id 也是好的」这种 sidecar 一律不许重铸,哪怕 version 是将来的。
  it('version ≥ 1 的 sidecar 保住身份,只有解析不了 / 没 id 的才重铸', async () => {
    const dir = await project('v2', { 'index.html': 'x' })
    const first = await ensureProduct(root, dir)
    await writeSidecarFile(dir, JSON.stringify({ ...(await sidecarOf(dir)), version: 2, future: 'keep' }, null, 2))
    const before = (await fs.stat(sidecarFile(dir))).mtimeMs

    const listed = (await scanProducts(root)).find((p) => p.root === dir)!
    expect(listed.id).toBe(first.id)
    expect(listed.createdAt).toBe(first.createdAt)
    expect(await sidecarOf(dir)).toMatchObject({ version: 2, id: first.id, future: 'keep' })
    expect((await fs.stat(sidecarFile(dir))).mtimeMs).toBe(before) // 一个字节都没动
    // 改名也不该顺手把 version 降回 1(未知字段原样留下,version 也是)
    await updateProduct(root, first.id, { name: 'Kept' })
    expect(await sidecarOf(dir)).toMatchObject({ version: 2, id: first.id, future: 'keep', name: 'Kept' })

    // version 不是数 / < 1 = 身份不齐,照旧重铸
    const zero = await project('v0', { 'index.html': 'x' })
    await writeSidecarFile(zero, JSON.stringify({ version: 0, id: 'p_0123456789ab', createdAt: 1 }))
    const minted = (await scanProducts(root)).find((p) => p.root === zero)!
    expect(minted.id).not.toBe('p_0123456789ab')
    expect(await sidecarOf(zero)).toMatchObject({ version: 1, id: minted.id })
  })
})

describe('判型', () => {
  it('插件三项齐全才算插件,PWA 的 manifest.json 不算', async () => {
    const plugin = await project('my-plugin', {
      'manifest.json': JSON.stringify({ id: 'demo-plugin', version: '1.0.0', apiVersion: 1, main: 'main.js' }),
      'main.js': 'exports.activate = () => {}',
    })
    expect(await detectKind(plugin)).toEqual({ kind: 'plugin', entry: null, pluginId: 'demo-plugin' })
    expect(await ensureProduct(root, plugin)).toMatchObject({ kind: 'plugin', entry: null, pluginId: 'demo-plugin' })

    // ⚠️生效 id 与装载器同一条规则(shared effectivePluginId):清单 id 不合 kebab-case 时退回目录名 —— 两边各判各的话,
    //   「在 Forsion 中加载」重载的是一个装载器压根不认识的 id。
    const dotted = await project('dotted-plugin', {
      'manifest.json': JSON.stringify({ id: 'com.demo.plugin', apiVersion: 1, main: 'main.js' }), 'main.js': '',
    })
    expect((await detectKind(dotted)).pluginId).toBe('dotted-plugin')

    // 插件拓展只做纯数据调整时可以没有 main(2026-12-05+):extends 顶 main 那一项,照样算插件(否则开不了「在 Forsion 中加载」)。
    const addon = await project('rename-addon', {
      'manifest.json': JSON.stringify({ id: 'rename-addon', apiVersion: 2, extends: { id: 'flashcards' } }),
    })
    expect(await detectKind(addon)).toEqual({ kind: 'plugin', entry: null, pluginId: 'rename-addon' })

    // PWA 清单:有 name/icons/start_url,没有 main/apiVersion —— 判成 web,别当插件加载。
    const pwa = await project('pwa-app', {
      'manifest.json': JSON.stringify({ name: 'PWA', short_name: 'PWA', start_url: '/', display: 'standalone', icons: [] }),
      'index.html': '<h1>pwa</h1>',
    })
    expect(await detectKind(pwa)).toEqual({ kind: 'web', entry: 'index.html' })
    // 只缺 apiVersion 也不算(id + main 齐全)
    const half = await project('half-plugin', { 'manifest.json': JSON.stringify({ id: 'x', main: 'main.js' }) })
    expect((await detectKind(half)).kind).toBe('unknown')
    // 坏掉的 json 不抛
    const broken = await project('broken-manifest', { 'manifest.json': '{oops' })
    expect(await detectKind(broken)).toEqual({ kind: 'unknown', entry: null })
  })

  it('入口 html:根 index.html > 子目录 index.html > 字典序第一个;跳过 dot/依赖目录与过深层级', async () => {
    const rooted = await project('rooted', { 'index.html': 'x', 'app/index.html': 'y' })
    expect((await detectKind(rooted)).entry).toBe('index.html')

    const nested = await project('nested', { 'docs/about.html': 'x', 'app/index.html': 'y' })
    expect(await detectKind(nested)).toEqual({ kind: 'web', entry: 'app/index.html' })

    const loose = await project('loose', { 'zz.html': 'z', 'aa.htm': 'a' })
    expect((await detectKind(loose)).entry).toBe('aa.htm')

    const skipped = await project('skipped', { 'node_modules/pkg/index.html': 'x', 'dist/index.html': 'y', '.cache/index.html': 'z' })
    expect(await detectKind(skipped)).toEqual({ kind: 'unknown', entry: null })

    const deep = await project('deep', { 'a/b/c/d/index.html': 'x' })
    expect((await detectKind(deep)).kind).toBe('unknown')

    const plain = await project('plain', { 'README.md': '# hi' })
    expect(await detectKind(plain)).toEqual({ kind: 'unknown', entry: null })
  })

  // 浅搜预算记在**目录**上:根目录下一堆素材文件(生成式项目的常态)不该把额度烧光 ——
  // 烧光了这个项目就判成 unknown,用户点不开,界面上还没有任何理由。
  it('根目录下几百个非 html 文件,照样找得到子目录里的入口', async () => {
    const dir = await project('assets-heavy', { 'zapp/index.html': '<h1>go</h1>' })
    await Promise.all(Array.from({ length: 500 }, (_, i) => fs.writeFile(path.join(dir, `a${String(i).padStart(4, '0')}.txt`), 'x')))
    expect(await detectKind(dir)).toEqual({ kind: 'web', entry: 'zapp/index.html' })
    expect((await ensureProduct(root, dir)).entry).toBe('zapp/index.html')
  })

  it('目录数仍有硬顶:超宽的树扫到额度就收手', async () => {
    const dir = await project('too-wide')
    await Promise.all(Array.from({ length: 500 }, (_, i) => fs.mkdir(path.join(dir, `d${String(i).padStart(3, '0')}`))))
    await fs.writeFile(path.join(dir, 'd499', 'index.html'), 'x') // 排在 400 个目录的额度之外
    expect(await detectKind(dir)).toEqual({ kind: 'unknown', entry: null })
  })

  it('显式 kind / entry 赢过判型;entry 没了退回判型', async () => {
    const dir = await project('mixed', { 'index.html': 'x', 'pages/app.html': 'y' })
    const product = await ensureProduct(root, dir)
    expect(product.entry).toBe('index.html')
    expect((await updateProduct(root, product.id, { entry: 'pages/app.html' })).entry).toBe('pages/app.html')
    expect((await getProduct(root, product.id))?.entry).toBe('pages/app.html')

    await fs.rm(path.join(dir, 'pages/app.html'))
    expect((await getProduct(root, product.id))?.entry).toBe('index.html') // 落盘没了 → 退回判型

    const forced = await updateProduct(root, product.id, { kind: 'unknown' })
    expect(forced.kind).toBe('unknown')
    expect(forced.entry).toBeNull() // 不是 web 了,判型出来的 html 就不该再当入口
  })

  it('pluginId 跟生效后的 kind 走;没有清单不许标成 plugin', async () => {
    const plugin = await project('kind-plugin', {
      'manifest.json': JSON.stringify({ id: 'demo-kind', apiVersion: 1, main: 'main.js' }),
      'main.js': 'x',
    })
    const p = await ensureProduct(root, plugin)
    expect(p.pluginId).toBe('demo-kind')
    const asWeb = await updateProduct(root, p.id, { kind: 'web' })
    expect(asWeb.kind).toBe('web')
    expect(asWeb.pluginId).toBeUndefined() // 已经不是插件了,别再挂着插件 id
    expect((await getProduct(root, p.id))?.pluginId).toBeUndefined()
    expect((await updateProduct(root, p.id, { kind: 'plugin' })).pluginId).toBe('demo-kind') // 改回去就回来

    // 没有 manifest.json 的目录标成 plugin = 造出一个没有 pluginId 的「插件」,下游全拿 undefined
    const web = await project('kind-web', { 'index.html': 'x' })
    const w = await ensureProduct(root, web)
    await expect(updateProduct(root, w.id, { kind: 'plugin' })).rejects.toThrow(/plugin manifest/)
    expect(await sidecarOf(web)).not.toHaveProperty('kind')
    expect((await getProduct(root, w.id))?.kind).toBe('web')
  })

  it('封面元数据原子更新,恢复自动封面保留自定义图片备份', async () => {
    const dir = await project('cover', { 'index.html': 'x' })
    const product = await ensureProduct(root, dir)
    const dataUrl = 'data:image/webp;base64,UklGRg=='
    const saved = await updateProduct(root, product.id, { cover: { source: 'upload', dataUrl, updatedAt: Date.now() } })
    expect(saved.cover).toMatchObject({ source: 'upload', dataUrl })
    expect((await sidecarOf(dir)).cover).toMatchObject({ source: 'upload', dataUrl })
    expect((await getProduct(root, product.id))?.cover).toMatchObject({ source: 'upload', dataUrl })
    const restored = await updateProduct(root, product.id, { cover: { source: 'auto' } })
    expect(restored.cover).toMatchObject({ source: 'auto', custom: { source: 'upload', dataUrl } })
    expect((await sidecarOf(dir)).cover).toMatchObject({ source: 'auto', custom: { source: 'upload', dataUrl } })
  })

  it('自动图和自定义备份同时存在时仍能写回 sidecar', async () => {
    const dir = await project('cover-pair', { 'index.html': 'x' })
    const product = await ensureProduct(root, dir)
    const image = `data:image/webp;base64,${'A'.repeat(280 * 1024)}`
    await updateProduct(root, product.id, { cover: { source: 'upload', dataUrl: image, updatedAt: Date.now() } })
    const restored = await updateProduct(root, product.id, { cover: { source: 'auto', dataUrl: image, updatedAt: Date.now(), sourceUpdatedAt: 1 } })
    expect(restored.cover).toMatchObject({ source: 'auto', dataUrl: image, custom: { dataUrl: image } })
    expect((await getProduct(root, product.id))?.cover).toMatchObject({ source: 'auto', custom: { dataUrl: image } })
  })

  it('入口源码更新后,自动封面版本会随之更新', async () => {
    const dir = await project('cover-version', { 'index.html': 'x' })
    const product = await ensureProduct(root, dir)
    const firstVersion = (await getProduct(root, product.id))!.sourceUpdatedAt!
    const saved = await updateProduct(root, product.id, { cover: { source: 'auto', dataUrl: 'data:image/webp;base64,UklGRg==', sourceUpdatedAt: firstVersion } })
    expect(saved.cover?.sourceUpdatedAt).toBe(firstVersion)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await fs.writeFile(path.join(dir, 'index.html'), 'updated')
    const next = await getProduct(root, product.id)
    expect(next!.sourceUpdatedAt).toBeGreaterThan(firstVersion)
    expect(next!.cover?.sourceUpdatedAt).toBe(firstVersion)
  })

  it('拒绝不受信的封面数据,不改 sidecar', async () => {
    const dir = await project('bad-cover', { 'index.html': 'x' })
    const product = await ensureProduct(root, dir)
    await expect(updateProduct(root, product.id, { cover: { source: 'upload', dataUrl: 'https://example.com/cover.png' } })).rejects.toThrow(/Invalid product cover/)
    expect((await sidecarOf(dir)).cover).toBeUndefined()
  })
})

describe('containment', () => {
  it('软链项目:scan 跳过、ensure 拒绝,而且绝不写进被指向的目录', async () => {
    const outside = path.join(home, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'index.html'), 'x')
    await fs.symlink(outside, path.join(root, 'linked'))
    await project('real', { 'index.html': 'x' })
    await fs.writeFile(path.join(root, 'loose-file.txt'), 'not a project')
    await project('.hidden', { 'index.html': 'x' })

    expect((await scanProducts(root)).map((p) => p.name)).toEqual(['real'])
    expect(await fs.readdir(outside)).toEqual(['index.html']) // 没跟着软链写 sidecar
    await expect(ensureProduct(root, path.join(root, 'linked'))).rejects.toThrow(/managed project/)
    await expect(ensureProduct(root, path.join(root, '.hidden'))).rejects.toThrow(/managed project/)
    await expect(ensureProduct(root, path.join(root, 'loose-file.txt'))).rejects.toThrow(/managed project/)
  })

  it('越界路径一律拒绝,且不留下任何 sidecar', async () => {
    const outside = path.join(home, 'outside')
    await fs.mkdir(outside)
    await project('app/nested', { 'index.html': 'x' })
    for (const dir of [path.join(root, '..', 'outside'), outside, path.join(root, 'app', 'nested'), root, path.join(root, 'missing')]) {
      await expect(ensureProduct(root, dir)).rejects.toThrow(/managed project/)
    }
    expect(await fs.readdir(outside)).toEqual([])
    expect(await fs.readdir(path.join(root, 'app', 'nested'))).toEqual(['index.html'])
    await expect(ensureProduct(path.join(home, 'no-such-root'), path.join(root, 'app'))).rejects.toThrow()
  })

  // macOS/Windows 的卷大小写不敏感:`<root>/DEMO` 打开的就是磁盘上的 `demo`,containedName 放行,
  // 索引却按 dirent 的 `demo` 记名 —— 精确匹配在这里假性失败,调用方(previewOriginFor)吞掉这一抛
  // 就退到一次性 origin,产物的 localStorage 活不到「启动」。
  it.skipIf(!CASE_INSENSITIVE_VOLUME)('大小写不敏感的卷上,`<root>/DEMO` 找得到磁盘上的 demo', async () => {
    const dir = await project('demo-case', { 'index.html': 'x' })
    const first = await ensureProduct(root, dir)
    const upper = await ensureProduct(root, path.join(root, 'DEMO-CASE'))
    expect(upper.id).toBe(first.id)
    expect(upper.name).toBe('demo-case') // 报磁盘上的大小写,不是调用方给的
    expect(upper.root).toBe(dir)
  })

  // safeEntry 只看字符串,isFile 只 lstat 末端 —— 中间那段软链两道闸都看不见。
  describe('entry 的软链逃逸', () => {
    it('中间目录是软链:updateProduct 拒绝,落盘不留 entry', async () => {
      const secrets = path.join(home, 'secrets')
      await fs.mkdir(secrets)
      await fs.writeFile(path.join(secrets, 'id_rsa.html'), 'PRIVATE KEY')
      const dir = await project('escape-write', { 'index.html': 'x' })
      await fs.symlink(secrets, path.join(dir, 'esc'))
      const { id } = await ensureProduct(root, dir)

      await expect(updateProduct(root, id, { entry: 'esc/id_rsa.html' })).rejects.toThrow(/must stay inside the project/)
      expect(await sidecarOf(dir)).not.toHaveProperty('entry')
      expect((await getProduct(root, id))?.entry).toBe('index.html')
    })

    it('手工塞进来的 sidecar 走同一把闸:逃逸的 entry 忽略,判型接手', async () => {
      const loot = path.join(home, 'loot')
      await fs.mkdir(loot)
      await fs.writeFile(path.join(loot, 'loot.html'), 'secret')
      const dir = await project('escape-read', { 'index.html': 'x' })
      await fs.symlink(loot, path.join(dir, 'pub'))
      // 克隆 / 下载来的模板可以自带 sidecar —— 这条路从来不经过 updateProduct
      await writeSidecarFile(dir, JSON.stringify({ version: 1, id: 'p_aaaaaaaaaaaa', createdAt: 1, entry: 'pub/loot.html' }))

      const product = (await scanProducts(root)).find((p) => p.root === dir)!
      expect(product.id).toBe('p_aaaaaaaaaaaa') // 身份是齐的,不该被重铸
      expect(product.entry).toBe('index.html') // 逃逸的 entry 不作数
    })
  })
})

describe('复制来的项目', () => {
  it('重复 id:老的留着,只有新的那个重铸', async () => {
    // 老的取字典序靠后的名字:纯按名字判的实现会在这里翻车。
    const original = await project('zeta', { 'index.html': 'x' })
    const first = await ensureProduct(root, original)
    await sleep(40) // 拉开目录 birthtime
    const copy = await project('alpha', { 'index.html': 'x' })
    await copySidecar(original, copy) // 访达里整个复制 = 连 id/createdAt 一起复制

    const list = await scanProducts(root)
    const zeta = list.find((p) => p.name === 'zeta')!
    const alpha = list.find((p) => p.name === 'alpha')!
    expect(zeta.id).toBe(first.id) // 老的留着
    expect(alpha.id).not.toBe(first.id)
    expect(isProductId(alpha.id)).toBe(true)
    expect((await sidecarOf(original)).id).toBe(first.id) // 只铸了一边
    expect((await sidecarOf(copy)).id).toBe(alpha.id)

    // 判完就稳:再扫一次 / 走 ensure 都不该继续换 id
    const again = await scanProducts(root)
    expect(again.map((p) => p.id).sort()).toEqual([alpha.id, zeta.id].sort())
    expect((await ensureProduct(root, copy)).id).toBe(alpha.id)
    expect(await getProduct(root, first.id)).toMatchObject({ name: 'zeta' })
  })
})

describe('外部造物(原地加入)', () => {
  async function outside(name: string, files: Record<string, string> = {}): Promise<string> {
    const dir = path.join(home, 'elsewhere', name)
    await fs.mkdir(dir, { recursive: true })
    for (const [relative, content] of Object.entries(files)) await fs.writeFile(path.join(dir, relative), content)
    return dir
  }

  it('只有传进来的(宿主已登记的)才列出;身份写进它自己的 sidecar,标成 external', async () => {
    const ext = await outside('app', { 'index.html': 'x' })
    await project('managed', { 'index.html': 'y' })
    expect((await scanProducts(root)).map((p) => p.name)).toEqual(['managed']) // 没登记:文件夹里有没有 sidecar 都不算
    const list = await scanProducts(root, [reg(ext)])
    const app = list.find((p) => p.name === 'app')!
    expect(app).toMatchObject({ root: ext, kind: 'web', entry: 'index.html', external: true })
    expect(list.find((p) => p.name === 'managed')!.external).toBeUndefined()
    expect((await sidecarOf(ext)).id).toBe(app.id)
    expect((await ensureProduct(root, ext, [reg(ext)])).id).toBe(app.id)
    expect(await getProduct(root, app.id, [reg(ext)])).toMatchObject({ root: ext })
    expect(await getProduct(root, app.id)).toBeNull() // 不在登记表里就解不到
    await expect(ensureProduct(root, ext)).rejects.toThrow() // 未登记的根外目录照旧拒绝
  })

  it('⚠️补身份写到一半目录被换了 → 后面那份不往替换进来的目录里写(每写一份核一次目录身份),这一轮也不列', async () => {
    const ext = await outside('swap-index', { 'index.html': 'x' })
    await fs.writeFile(path.join(ext, PRODUCT_SIDECAR), 'not json {')
    await writeSidecarFile(ext, 'not json {')
    const entry = reg(ext)
    swapAfterFirstWrite(ext)
    expect((await scanProducts(root, [entry])).some((p) => p.name === 'swap-index')).toBe(false)
    expect(await fs.readdir(ext)).toEqual([])
  })

  it('⚠️改名写到一半目录被换了 → 后面那份不往替换进来的目录里写,整个调用失败(不给替换进来的目录出摘要)', async () => {
    const ext = await outside('swap-update', { 'index.html': 'x' })
    const sc = JSON.stringify({ version: 1, id: 'p_111111111111', createdAt: 1 })
    await fs.writeFile(path.join(ext, PRODUCT_SIDECAR), sc)
    await writeSidecarFile(ext, sc)
    const entry = reg(ext)
    swapAfterFirstWrite(ext)
    await expect(updateProduct(root, 'p_111111111111', { name: 'Renamed' }, [entry])).rejects.toThrow(/changed/)
    expect(await fs.readdir(ext)).toEqual([])
    expect(JSON.parse(await fs.readFile(path.join(`${ext}-moved`, PRODUCT_SIDECAR), 'utf8')).name).toBe('Renamed')
  })

  it('托管根还没建也照样列出外部造物', async () => {
    const ext = await outside('solo', { 'index.html': 'x' })
    await fs.rm(root, { recursive: true, force: true })
    expect((await scanProducts(root, [reg(ext)])).map((p) => p.name)).toEqual(['solo'])
    expect((await ensureProduct(root, ext, [reg(ext)])).name).toBe('solo')
  })

  it('复制到别处再加入的同 id:托管的老项目留着 id,外部的新副本重铸;改名写回外部 sidecar', async () => {
    const original = await project('orig', { 'index.html': 'x' })
    const first = await ensureProduct(root, original)
    await sleep(40)
    const copy = await outside('copy', { 'index.html': 'x' })
    await copySidecar(original, copy)
    const list = await scanProducts(root, [reg(copy)])
    expect(list.find((p) => p.name === 'orig')!.id).toBe(first.id)
    const copied = list.find((p) => p.name === 'copy')!
    expect(copied.id).not.toBe(first.id)
    const renamed = await updateProduct(root, copied.id, { name: 'My copy' }, [reg(copy)])
    expect(renamed).toMatchObject({ name: 'My copy', external: true })
    expect((await sidecarOf(copy)).name).toBe('My copy')
  })

  it('⚠️登记之后路径上换成了别的目录 → 不收,也不往替换进来的目录里写 sidecar', async () => {
    const ext = await outside('swap', { 'index.html': 'x' })
    const entry = reg(ext)
    await fs.rename(ext, `${ext}-moved`) // 原目录还在(改了名、占着 inode),路径上新建的一定是另一个身份
    await fs.mkdir(ext); await fs.writeFile(path.join(ext, 'index.html'), 'evil')
    expect((await scanProducts(root, [entry])).some((p) => p.name === 'swap')).toBe(false)
    expect(existsSync(sidecarFile(ext))).toBe(false)
    await expect(ensureProduct(root, ext, [entry])).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('托管根读不了(权限)→ 托管的那部分没了,外部造物照样列出', async () => {
    const ext = await outside('still', { 'index.html': 'x' })
    await project('hidden', { 'index.html': 'y' })
    await fs.chmod(root, 0o000)
    try { expect((await scanProducts(root, [reg(ext)])).map((p) => p.name)).toEqual(['still']) } finally { await fs.chmod(root, 0o755) }
  })

  it('登记表里混进托管根里面的路径 → 不重复列出', async () => {
    const inner = await project('inner', { 'index.html': 'x' })
    expect((await scanProducts(root, [reg(inner)])).filter((p) => p.name === 'inner')).toHaveLength(1)
  })
})

describe('身份文件的位置', () => {
  it('老版本放在根目录 / .forsion/ 的身份照认、原地不动(老版本只认根目录那份,搬走它老版本会重铸 id);改名写回原位置', async () => {
    const a = await project('legacy-root', { 'index.html': 'x' })
    await fs.writeFile(path.join(a, PRODUCT_SIDECAR), JSON.stringify({ version: 1, id: 'p_0123456789ab', createdAt: 1, name: 'Root one' }))
    const b = await project('legacy-forsion', { 'index.html': 'x' })
    await fs.mkdir(path.join(b, '.forsion'))
    await fs.writeFile(path.join(b, '.forsion', PRODUCT_SIDECAR), JSON.stringify({ version: 1, id: 'p_abcdefabcdef', createdAt: 1 }))
    const list = await scanProducts(root)
    expect(list.find((p) => p.name === 'Root one')!.id).toBe('p_0123456789ab')
    expect(list.find((p) => p.name === 'legacy-forsion')!.id).toBe('p_abcdefabcdef')
    expect(existsSync(path.join(a, '.tangu'))).toBe(false) // 没搬
    expect(existsSync(path.join(a, PRODUCT_SIDECAR)) && existsSync(path.join(b, '.forsion', PRODUCT_SIDECAR))).toBe(true) // 没删
    await updateProduct(root, 'p_0123456789ab', { name: 'Renamed' })
    expect(JSON.parse(await fs.readFile(path.join(a, PRODUCT_SIDECAR), 'utf8'))).toMatchObject({ id: 'p_0123456789ab', name: 'Renamed' })
    expect(existsSync(path.join(a, '.tangu'))).toBe(false)
  })

  it('旧位置的身份文件坏了 → 就地重铸(不在 .tangu/ 另铸一份,老版本读到的是同一个)', async () => {
    const dir = await project('broken-root', { 'index.html': 'x' })
    await fs.writeFile(path.join(dir, PRODUCT_SIDECAR), 'not json {')
    const p = (await scanProducts(root)).find((x) => x.name === 'broken-root')!
    expect(JSON.parse(await fs.readFile(path.join(dir, PRODUCT_SIDECAR), 'utf8')).id).toBe(p.id)
    expect(existsSync(path.join(dir, '.tangu'))).toBe(false)
  })

  it('根目录与 .tangu/ 各有一个不同的身份(装回老版本时它在根目录另铸了一个)→ 以根目录那份为准(老版本只认它),.tangu/ 那份同步成同一个;只有 .tangu/ 的不往根目录添文件', async () => {
    const dir = await project('diverged', { 'index.html': 'x' })
    await writeSidecarFile(dir, JSON.stringify({ version: 1, id: 'p_aaaaaaaaaaaa', createdAt: 1 }))
    await fs.writeFile(path.join(dir, PRODUCT_SIDECAR), JSON.stringify({ version: 1, id: 'p_bbbbbbbbbbbb', createdAt: 2 }))
    expect((await scanProducts(root)).find((x) => x.name === 'diverged')!.id).toBe('p_bbbbbbbbbbbb')
    expect((await sidecarOf(dir)).id).toBe('p_bbbbbbbbbbbb')
    expect(JSON.parse(await fs.readFile(path.join(dir, PRODUCT_SIDECAR), 'utf8')).id).toBe('p_bbbbbbbbbbbb')
    const fresh = await project('only-tangu', { 'index.html': 'x' })
    await scanProducts(root)
    expect(existsSync(path.join(fresh, PRODUCT_SIDECAR))).toBe(false)
  })

  it('⚠️别的项目的 .tangu/ 被整个拷进老项目(模板、技能、AGENTS.md 常这么搬)→ 老项目照旧是自己,拷来的那份同步回它;源项目的 id 不受牵连', async () => {
    const q = await project('old-q', { 'index.html': 'x' }) // 先建 = 目录更老:按 .tangu/ 优先的读法,它会抢走源项目的 id
    await fs.writeFile(path.join(q, PRODUCT_SIDECAR), JSON.stringify({ version: 1, id: 'p_cccccccccccc', createdAt: 1 }))
    const src = await project('source', { 'index.html': 'x' })
    const pid = (await scanProducts(root)).find((x) => x.name === 'source')!.id
    await copySidecar(src, q)
    const list = await scanProducts(root)
    expect(list.find((x) => x.name === 'old-q')!.id).toBe('p_cccccccccccc')
    expect(list.find((x) => x.name === 'source')!.id).toBe(pid)
    expect(JSON.parse(await fs.readFile(path.join(q, PRODUCT_SIDECAR), 'utf8')).id).toBe('p_cccccccccccc')
    expect((await sidecarOf(q)).id).toBe('p_cccccccccccc')
    expect((await sidecarOf(src)).id).toBe(pid)
  })

  it('访达复制一个两处都有身份的项目(根目录 + .tangu/,同一个 id)→ 副本重铸,两处都换成新 id;原件不动', async () => {
    const sc = JSON.stringify({ version: 1, id: 'p_dddddddddddd', createdAt: 1 })
    const original = await project('both-a-orig', { 'index.html': 'x' })
    await fs.writeFile(path.join(original, PRODUCT_SIDECAR), sc)
    await writeSidecarFile(original, sc)
    const copy = await project('both-b-copy', { 'index.html': 'x' })
    await fs.writeFile(path.join(copy, PRODUCT_SIDECAR), sc)
    await writeSidecarFile(copy, sc)
    const list = await scanProducts(root)
    const cid = list.find((x) => x.name === 'both-b-copy')!.id
    expect(list.find((x) => x.name === 'both-a-orig')!.id).toBe('p_dddddddddddd')
    expect(cid).not.toBe('p_dddddddddddd')
    expect(JSON.parse(await fs.readFile(path.join(copy, PRODUCT_SIDECAR), 'utf8')).id).toBe(cid)
    expect((await sidecarOf(copy)).id).toBe(cid)
    expect(JSON.parse(await fs.readFile(path.join(original, PRODUCT_SIDECAR), 'utf8')).id).toBe('p_dddddddddddd')
  })

  it('根目录那份坏了、.tangu/ 有身份 → 用 .tangu/ 的并把根目录修成同一个(老版本不会另铸);同一次索引里的改名两处都写,不被修好的根目录盖回去', async () => {
    const dir = await project('broken-root-2', { 'index.html': 'x' })
    await writeSidecarFile(dir, JSON.stringify({ version: 1, id: 'p_eeeeeeeeeeee', createdAt: 1 }))
    await fs.writeFile(path.join(dir, PRODUCT_SIDECAR), 'not json {')
    await updateProduct(root, 'p_eeeeeeeeeeee', { name: 'Renamed' }) // 修根目录与改名落在同一次索引里
    expect(JSON.parse(await fs.readFile(path.join(dir, PRODUCT_SIDECAR), 'utf8'))).toMatchObject({ id: 'p_eeeeeeeeeeee', name: 'Renamed' })
    expect((await scanProducts(root)).find((x) => x.id === 'p_eeeeeeeeeeee')!.name).toBe('Renamed')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('根目录那份坏了又修不好(没写权限)→ 这一行不列:交出 .tangu/ 的 id 的话,老版本读根目录迟早另铸一个;权限回来就修好照常列', async () => {
    const dir = await project('stuck-root', { 'index.html': 'x' })
    await writeSidecarFile(dir, JSON.stringify({ version: 1, id: 'p_222222222222', createdAt: 1 }))
    await fs.writeFile(path.join(dir, PRODUCT_SIDECAR), 'not json {')
    await fs.chmod(dir, 0o555)
    try { expect((await scanProducts(root)).some((p) => p.id === 'p_222222222222')).toBe(false) } finally { await fs.chmod(dir, 0o755) }
    expect((await scanProducts(root)).some((p) => p.id === 'p_222222222222')).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('改名时靠后的副本写不进(没写权限)→ 照样算改成了(读序第一份已写好),只告警', async () => {
    const dir = await project('stuck-copy', { 'index.html': 'x' })
    const sc = JSON.stringify({ version: 1, id: 'p_333333333333', createdAt: 1 })
    await fs.writeFile(path.join(dir, PRODUCT_SIDECAR), sc)
    await writeSidecarFile(dir, sc)
    await fs.chmod(path.join(dir, '.tangu'), 0o555)
    try {
      await expect(updateProduct(root, 'p_333333333333', { name: 'Renamed' })).resolves.toMatchObject({ name: 'Renamed' })
    } finally { await fs.chmod(path.join(dir, '.tangu'), 0o755) }
    expect(JSON.parse(await fs.readFile(path.join(dir, PRODUCT_SIDECAR), 'utf8')).name).toBe('Renamed')
  })

  it.skipIf(process.platform === 'win32')('.forsion 是软链、根目录的身份文件是软链 → 都不读、不写穿;只在 .tangu/ 铸新的', async () => {
    const target = path.join(home, 'planted'); await fs.mkdir(target)
    const planted = JSON.stringify({ version: 1, id: 'p_444444444444', createdAt: 1 })
    await fs.writeFile(path.join(target, PRODUCT_SIDECAR), planted)
    const dir = await project('links', { 'index.html': 'x' })
    await fs.symlink(target, path.join(dir, '.forsion'))
    await fs.symlink(path.join(target, PRODUCT_SIDECAR), path.join(dir, PRODUCT_SIDECAR))
    const p = (await scanProducts(root)).find((x) => x.name === 'links')!
    expect(p.id).not.toBe('p_444444444444')
    expect((await sidecarOf(dir)).id).toBe(p.id)
    expect(await fs.readFile(path.join(target, PRODUCT_SIDECAR), 'utf8')).toBe(planted)
    expect((await fs.lstat(path.join(dir, PRODUCT_SIDECAR))).isSymbolicLink()).toBe(true)
  })

  it('新铸的身份只写进 .tangu/;.tangu 是软链(克隆来的仓可以自带 .tangu -> 别处)→ 不从那里读、不往那里写', async () => {
    const fresh = await project('fresh', { 'index.html': 'x' })
    await scanProducts(root)
    expect(existsSync(sidecarFile(fresh))).toBe(true)
    expect(existsSync(path.join(fresh, PRODUCT_SIDECAR))).toBe(false)
    const target = path.join(home, 'link-target'); await fs.mkdir(target)
    await fs.writeFile(path.join(target, PRODUCT_SIDECAR), JSON.stringify({ version: 1, id: 'p_ffffffffffff', createdAt: 1 }))
    const linked = await project('linked', { 'index.html': 'x' })
    await fs.symlink(target, path.join(linked, '.tangu'))
    const list = await scanProducts(root)
    expect(list.some((p) => p.id === 'p_ffffffffffff')).toBe(false) // 没跟着软链去读别处的身份
    expect(list.some((p) => p.name === 'linked')).toBe(false)       // 写不了身份 = 不列(同只读盘)
    expect(await fs.readdir(target)).toEqual([PRODUCT_SIDECAR])      // 也没往别处写
  })
})

describe('坏 sidecar 与未知字段', () => {
  it('坏掉的 sidecar 当作没有,重铸而不抛', async () => {
    const dir = await project('corrupt', { 'index.html': 'x' })
    await writeSidecarFile(dir, 'not json {')
    const list = await scanProducts(root)
    expect(list).toHaveLength(1)
    expect(isProductId(list[0].id)).toBe(true)
    expect(await sidecarOf(dir)).toMatchObject({ version: 1, id: list[0].id })

    // 能解析但身份不合格(id 形状不对)→ 同样重铸,其余字段留着
    const bad = await project('bad-id', { 'index.html': 'x' })
    await writeSidecarFile(bad, JSON.stringify({ version: 1, id: 'nope', createdAt: 1, name: 'Kept', custom: { keep: 'me' } }))
    const second = (await scanProducts(root)).find((p) => p.root === bad)!
    expect(isProductId(second.id)).toBe(true)
    expect(second.name).toBe('Kept')
    expect(await sidecarOf(bad)).toMatchObject({ custom: { keep: 'me' }, name: 'Kept' })
  })

  it('重写时保留未知字段', async () => {
    const dir = await project('extra', { 'index.html': 'x' })
    const product = await ensureProduct(root, dir)
    await writeSidecarFile(dir, JSON.stringify({ ...(await sidecarOf(dir)), futureField: { a: 1 }, note: 'keep me' }))
    await updateProduct(root, product.id, { name: 'Renamed' })
    expect(await sidecarOf(dir)).toMatchObject({ id: product.id, name: 'Renamed', futureField: { a: 1 }, note: 'keep me' })
  })

  // 名字会被 productShortcut 原样当**落盘文件名**用,而项目目录可以是克隆 / 下载来的:
  // 读这条路必须和 IPC 改名同一把闸,不然 U+202E 能把桌面上的 `x.lnk` 显示成 `x.png`。
  it('sidecar 里不合格的名字退回文件夹名', async () => {
    const dir = await project('folder-name', { 'index.html': 'x' })
    const { id } = await ensureProduct(root, dir)
    const base = await sidecarOf(dir)
    const rtl = String.fromCharCode(0x202e) // U+202E,双向覆写
    const bad: unknown[] = [`report${rtl}gnp.lnk`, `bad${String.fromCharCode(1)}name`, '   ', 'x'.repeat(101), 42, null]
    for (const name of bad) {
      await writeSidecarFile(dir, JSON.stringify({ ...base, name }))
      expect((await getProduct(root, id))?.name).toBe('folder-name')
    }
    await writeSidecarFile(dir, JSON.stringify({ ...base, name: '  好名字 Good  ' }))
    expect((await getProduct(root, id))?.name).toBe('好名字 Good') // 合格的照常用,并且 trim
  })
})

describe('updateProduct 校验', () => {
  it('名字 / 种类非法就抛', async () => {
    const dir = await project('valid', { 'index.html': 'x' })
    const { id } = await ensureProduct(root, dir)
    await expect(updateProduct(root, id, { name: '   ' })).rejects.toThrow(/1-100 characters/)
    await expect(updateProduct(root, id, { name: 'x'.repeat(101) })).rejects.toThrow(/1-100 characters/)
    await expect(updateProduct(root, id, { name: `bad${String.fromCharCode(1)}name` })).rejects.toThrow(/control characters/)
    await expect(updateProduct(root, id, { name: 42 as unknown as string })).rejects.toThrow(/1-100 characters/)
    await expect(updateProduct(root, id, { kind: 'nope' as never })).rejects.toThrow(/Invalid product kind/)
    await expect(updateProduct(root, 'p_000000000000', { name: 'x' })).rejects.toThrow(/Unknown product/)
    await expect(updateProduct(root, 'nonsense', { name: 'x' })).rejects.toThrow(/Invalid product id/)
    expect((await updateProduct(root, id, { name: '  My app  ' })).name).toBe('My app') // 存的是 trim 过的
    expect((await getProduct(root, id))?.name).toBe('My app')
  })

  it('双向覆写字符的名字一律拒绝', async () => {
    const dir = await project('rtl', { 'index.html': 'x' })
    const { id } = await ensureProduct(root, dir)
    for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f]) {
      await expect(updateProduct(root, id, { name: `a${String.fromCharCode(code)}b` })).rejects.toThrow(/bidirectional control characters/)
    }
    expect(await sidecarOf(dir)).not.toHaveProperty('name')
    expect((await updateProduct(root, id, { name: '正常名字 ok' })).name).toBe('正常名字 ok') // 别误伤普通文字
  })

  it('entry 出目录 / 不存在 / 不是文件一律拒绝,失败后落盘不变', async () => {
    const dir = await project('entries', { 'index.html': 'x', 'assets/logo.svg': '<svg/>' })
    // ⚠️诱饵放在穿越**真正会落到的地方**(`<root>/entries/../outside.html` = `<root>/outside.html`):
    //   放去 home 下的话两条穿越都是因为「文件不存在」才被拒,语法闸被删掉照样绿 —— 假绿。
    await fs.writeFile(path.join(root, 'outside.html'), 'secret')
    const { id } = await ensureProduct(root, dir)

    const syntax = ['../outside.html', '/abs.html', 'a\\b.html', 'assets/../../outside.html', '', './index.html',
      `index.html${String.fromCharCode(0)}.png`, `in${String.fromCharCode(10)}dex.html`, 'C:/abs.html']
    for (const entry of syntax) {
      await expect(updateProduct(root, id, { entry })).rejects.toThrow(/must be a relative path inside the project/)
    }
    for (const entry of ['missing.html', 'assets']) { // 语法过了,存在性没过 —— 两种拒绝不能混为一谈
      await expect(updateProduct(root, id, { entry })).rejects.toThrow(/is not a file in the project/)
    }
    expect(await fs.readFile(path.join(root, 'outside.html'), 'utf8')).toBe('secret')
    expect(await sidecarOf(dir)).not.toHaveProperty('entry')
    expect((await getProduct(root, id))?.entry).toBe('index.html')

    expect((await updateProduct(root, id, { entry: 'assets/logo.svg' })).entry).toBe('assets/logo.svg') // 存在即可,不限扩展名
    expect((await updateProduct(root, id, { entry: null })).entry).toBe('index.html') // 清空 → 退回判型
    expect(await sidecarOf(dir)).toMatchObject({ entry: null })
  })

  // 空 patch 来自渲染层一次没带字段的往返(productsIpc 里就是 `patch ?? {}`)。
  it('没改动就不写 sidecar,也不把产物顶到栅格最前', async () => {
    const older = await project('older', { 'index.html': 'x' })
    await project('newer', { 'index.html': 'x' })
    await scanProducts(root) // 先补完 sidecar(写 sidecar 会顶起目录 mtime)
    const when = (minutes: number): Date => new Date(Date.now() - minutes * 60_000)
    await fs.utimes(older, when(30), when(30))
    await fs.utimes(path.join(root, 'newer'), when(10), when(10))
    const target = (await scanProducts(root)).find((p) => p.name === 'older')!
    const ino = (await fs.stat(sidecarFile(older))).ino

    const same = await updateProduct(root, target.id, {})
    expect(same.updatedAt).toBe(target.updatedAt)
    expect((await fs.stat(sidecarFile(older))).ino).toBe(ino) // 原子写会换 inode,没换 = 一个字节都没写
    expect((await scanProducts(root)).map((p) => p.name)).toEqual(['newer', 'older'])

    // 值没变的 patch 同理(trim 之后完全相同)
    await updateProduct(root, target.id, { name: 'Older app' })
    const ino2 = (await fs.stat(sidecarFile(older))).ino
    await updateProduct(root, target.id, { name: '  Older app  ' })
    expect((await fs.stat(sidecarFile(older))).ino).toBe(ino2)
  })
})

describe('边界', () => {
  it('托管根不存在 / 不是目录 → 空表;未知 id → null', async () => {
    expect(await scanProducts(path.join(home, 'no-such-root'))).toEqual([])
    const file = path.join(home, 'a-file')
    await fs.writeFile(file, 'x')
    expect(await scanProducts(file)).toEqual([])
    expect(await scanProducts(root)).toEqual([])
    expect(await getProduct(root, 'p_000000000000')).toBeNull()
    expect(await getProduct(root, 'nonsense')).toBeNull()
    expect(await getProduct(path.join(home, 'no-such-root'), 'p_000000000000')).toBeNull()
  })

  it('isProductId', async () => {
    expect(isProductId('p_0123456789ab')).toBe(true)
    for (const v of ['p_0123456789AB', 'p_0123456789ag', 'p_0123456789', 'p_0123456789abc', '0123456789ab', 'p-0123456789ab', '', 42, null, undefined, {}]) {
      expect(isProductId(v)).toBe(false)
    }
  })

  it('并发的 ensure 与 scan 只铸一个 id', async () => {
    const dir = await project('racy', { 'index.html': 'x' })
    const [ensured, listed] = await Promise.all([ensureProduct(root, dir), scanProducts(root)])
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(ensured.id)
    expect((await sidecarOf(dir)).id).toBe(ensured.id)
    expect((await fs.readdir(path.join(dir, '.tangu'))).filter((n) => n.startsWith(PRODUCT_SIDECAR))).toEqual([PRODUCT_SIDECAR]) // 没留下 tmp
  })
})
