import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { addonFolderDigest, projectTreeDigest } from './addonDigest'
import { extractZipToDir, MARKET_MANIFEST } from './marketInstall'

// 契约向量的逐字副本(方案目录 contract-addon-digest-vectors.json;server 仓 addonDigest.vectors.json 同一份)。
const VECTORS = join(__dirname, 'addonDigest.vectors.json')
const VECTORS_SHA256 = '1c1b64358e960cd262a081eea6517f1ad15b95706d195a677e98e2f61c2e6af2'

type Entry = { path: string; utf8?: string; base64?: string }
type Vector = { name: string; entries: Entry[]; tree: Entry[] | null; digest: string | null }
const bytesOf = (e: Entry): Buffer => (e.base64 !== undefined ? Buffer.from(e.base64, 'base64') : Buffer.from(e.utf8 ?? '', 'utf8'))

const tmp: string[] = []
const fresh = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'ft1-')); tmp.push(d); return d }
afterEach(async () => { await Promise.all(tmp.splice(0).map((d) => rm(d, { recursive: true, force: true }))) })

async function writeTree(root: string, files: Entry[]): Promise<void> {
  for (const f of files) {
    const out = join(root, ...f.path.split('/'))
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, bytesOf(f))
  }
}

async function vectors(): Promise<Vector[]> {
  const raw = await readFile(VECTORS)
  expect(createHash('sha256').update(raw).digest('hex')).toBe(VECTORS_SHA256)
  return (JSON.parse(raw.toString('utf8')) as { vectors: Vector[] }).vectors
}

describe('ft1 对着文件夹算(addonFolderDigest)', () => {
  it('契约里每一组非 null 的 tree:建出文件夹,算出来等于期望值', async () => {
    const vs = (await vectors()).filter((v) => v.tree && v.digest)
    expect(vs.length).toBe(11)
    for (const v of vs) {
      const root = await fresh()
      await writeTree(root, v.tree!)
      expect(await addonFolderDigest(root), v.name).toBe(v.digest)
    }
  })

  it('认不准回 undefined,不回一个看着像摘要的值:链接、没有 manifest.json、只差大小写、读不到的目录', async () => {
    const root = await fresh()
    await writeTree(root, [{ path: 'manifest.json', utf8: '{}' }, { path: 'main.js', utf8: 'x' }])
    expect(await addonFolderDigest(root)).toMatch(/^ft1:[0-9a-f]{64}$/)
    await symlink(join(root, 'main.js'), join(root, 'link.js'))
    expect(await addonFolderDigest(root)).toBeUndefined()

    const none = await fresh()
    await writeTree(none, [{ path: 'main.js', utf8: 'x' }])
    expect(await addonFolderDigest(none)).toBeUndefined()

    expect(await addonFolderDigest(join(none, 'missing'))).toBeUndefined()

    const nested = await fresh()
    await writeTree(nested, [{ path: 'pkg/manifest.json', utf8: '{}' }])
    expect(await addonFolderDigest(nested)).toBeUndefined() // 文件夹本身就是根:manifest 不在根上 = 不是插件包
  })

  it('排除表与 ._ 文件不进摘要;只差一个字节就不同', async () => {
    const a = await fresh()
    await writeTree(a, [{ path: 'manifest.json', utf8: '{"id":"x"}' }, { path: 'main.js', utf8: 'abc' }])
    const b = await fresh()
    await writeTree(b, [{ path: 'manifest.json', utf8: '{"id":"x"}' }, { path: 'main.js', utf8: 'abc' }, { path: '.DS_Store', utf8: 'junk' }, { path: '__MACOSX/main.js', utf8: 'j' }, { path: 'sub/._main.js', utf8: 'j' }])
    expect(await addonFolderDigest(b)).toBe(await addonFolderDigest(a))
    await writeFile(join(b, 'main.js'), 'abd')
    expect(await addonFolderDigest(b)).not.toBe(await addonFolderDigest(a))
  })

  it('projectTreeDigest 跳过 .git / node_modules,前缀 pt1(不和 ft1 混用)', async () => {
    const a = await fresh()
    await writeTree(a, [{ path: 'manifest.json', utf8: '{}' }, { path: 'main.js', utf8: 'x' }])
    const b = await fresh()
    await writeTree(b, [{ path: 'manifest.json', utf8: '{}' }, { path: 'main.js', utf8: 'x' }, { path: '.git/HEAD', utf8: 'ref' }, { path: 'node_modules/a/index.js', utf8: 'y' }])
    const pa = await projectTreeDigest(a)
    expect(pa).toMatch(/^pt1:/)
    expect(await projectTreeDigest(b)).toBe(pa)
    expect(pa!.slice(4)).toBe((await addonFolderDigest(a))!.slice(4))
  })
})

describe('商店解压出来的文件夹 = 对着原包算的摘要(C5 认得上的前提)', () => {
  // 掌舵 12-09:真走一遍商店的解压函数(只读调用 marketInstall.extractZipToDir,装到 plugins/market-<id>),
  // 文件夹摘要要等于契约里对着安装包算的那个值。对不上说明宿主解压时多写 / 漏掉了文件,C5 就永远认不上。
  it('每一组非 null 的向量:按条目顺序打成 zip → extractZipToDir → addonFolderDigest = 期望值', async () => {
    const vs = (await vectors()).filter((v) => v.digest)
    const off: string[] = []
    for (const v of vs) {
      const zip = new JSZip()
      for (const e of v.entries) zip.file(e.path, bytesOf(e), { createFolders: false })
      const buf = await zip.generateAsync({ type: 'nodebuffer' })
      const home = await fresh()
      const dest = join(home, 'plugins', `market-${v.name}`)
      await extractZipToDir(buf, dest, MARKET_MANIFEST['amadeus-plugin'] || [])
      const got = await addonFolderDigest(dest)
      if (got !== v.digest) off.push(`${v.name}: ${got ?? 'undefined'} ≠ ${v.digest}`)
    }
    expect(off).toEqual([])
  })
})
