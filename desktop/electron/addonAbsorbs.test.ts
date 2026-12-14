import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAddonAbsorbed, checkAddonAbsorbedShared, judgeAbsorbs, parseManifestAbsorbs, safeFolder } from './addonAbsorbs'
import { addonFolderDigest } from './addonDigest'
import { createFolderLock, pluginFolderKey, type FolderLock } from './addonRebase'

const tmp: string[] = []
const fresh = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'absorbs-')); tmp.push(d); return d }
afterEach(async () => { await Promise.all(tmp.splice(0).map((d) => rm(d, { recursive: true, force: true }))) })

const D = (c: string): string => `ft1:${c.repeat(64)}`

async function plugin(root: string, folder: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<string> {
  const dir = join(root, folder)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [k, v] of Object.entries(files)) await writeFile(join(dir, k), v)
  return dir
}

describe('parseManifestAbsorbs(照 server parseAbsorbs 的形状)', () => {
  it('没写 / null / 空数组 = null;对的形状去掉完全相同的重复', () => {
    expect(parseManifestAbsorbs({})).toBeNull()
    expect(parseManifestAbsorbs({ absorbs: null })).toBeNull()
    expect(parseManifestAbsorbs({ absorbs: [] })).toBeNull()
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: D('1') }, { addon: 'a', digest: D('1') }, { addon: 'b', digest: D('2') }] }))
      .toEqual([{ addon: 'a', digest: D('1') }, { addon: 'b', digest: D('2') }])
  })
  it('形状不对一律 invalid:不是数组、超过 32 项、多了键、包名不对、摘要不是文字 / 空 / 超长 / 带控制字符', () => {
    expect(parseManifestAbsorbs({ absorbs: { addon: 'a', digest: D('1') } })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: Array.from({ length: 33 }, (_, i) => ({ addon: `a${i}`, digest: D('1') })) })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: D('1'), hooks: ['x'] }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'A', digest: D('1') }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: 1 }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: '  ' }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: 'x'.repeat(201) }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: [{ addon: 'a', digest: 'ft1:\n' }] })).toBe('invalid')
    expect(parseManifestAbsorbs({ absorbs: ['a'] })).toBe('invalid')
  })
})

describe('judgeAbsorbs:算不出来 / 前缀不认识 = 不知道,绝不当「不同」', () => {
  const entries = [{ addon: 'anki', digest: D('a') }]
  it('相同 / 不同 / 没写这个拓展', () => {
    expect(judgeAbsorbs(entries, 'anki', D('a'))).toEqual({ kind: 'same', declared: D('a'), local: D('a') })
    expect(judgeAbsorbs(entries, 'anki', D('b'))).toEqual({ kind: 'different', declared: D('a'), local: D('b') })
    expect(judgeAbsorbs(entries, 'other', D('a'))).toEqual({ kind: 'none' })
    expect(judgeAbsorbs(null, 'anki', D('a'))).toEqual({ kind: 'none' })
  })
  it('本机摘要算不出来、形状不对、前缀不认识(哪怕另一条能比出不同)→ unknown', () => {
    expect(judgeAbsorbs(entries, 'anki', undefined).kind).toBe('unknown')
    expect(judgeAbsorbs('invalid', 'anki', D('a')).kind).toBe('unknown')
    expect(judgeAbsorbs([{ addon: 'anki', digest: 'ft2:' + 'a'.repeat(64) }], 'anki', D('a')).kind).toBe('unknown')
    expect(judgeAbsorbs([{ addon: 'anki', digest: D('b') }, { addon: 'anki', digest: 'sha256:x' }], 'anki', D('a')).kind).toBe('unknown')
    expect(judgeAbsorbs([{ addon: 'anki', digest: D('A') }], 'anki', D('a')).kind).toBe('unknown') // 大写十六进制不是 ft1
  })
  it('声明里有两条,其中一条等于本机 = same', () => {
    expect(judgeAbsorbs([{ addon: 'anki', digest: D('b') }, { addon: 'anki', digest: D('a') }], 'anki', D('a')).kind).toBe('same')
  })
})

describe('safeFolder', () => {
  it('只收一段目录名', () => {
    expect(safeFolder('market-123')).toBe('market-123')
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\u0000', 'x'.repeat(201), 7, null]) expect(safeFolder(bad)).toBeNull()
  })
})

describe('checkAddonAbsorbed(真文件夹)', () => {
  it('没改过 = same;改一个字节 = different;原插件没写 = none;原插件清单读不到 = unknown', async () => {
    const root = await fresh()
    const addonDir = await plugin(root, 'anki', { id: 'anki', version: '0.1.0', extends: { id: 'flashcards' } }, { 'main.js': 'ctx.base;\n' })
    const digest = await addonFolderDigest(addonDir)
    expect(digest).toMatch(/^ft1:[0-9a-f]{64}$/)
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'anki', digest }] })
    expect(await checkAddonAbsorbed(root, 'flashcards', 'anki')).toEqual({ baseVersion: '2.0.0', addonVersion: '0.1.0', addonPackage: 'anki', verdict: { kind: 'same', declared: digest, local: digest } })
    await writeFile(join(addonDir, 'main.js'), 'ctx.base; \n')
    const changed = await checkAddonAbsorbed(root, 'flashcards', 'anki')
    expect(changed.verdict.kind).toBe('different')
    await plugin(root, 'flashcards', { id: 'flashcards', version: '1.0.0' })
    expect((await checkAddonAbsorbed(root, 'flashcards', 'anki')).verdict).toEqual({ kind: 'none' })
    await writeFile(join(root, 'flashcards', 'manifest.json'), '{ broken')
    expect((await checkAddonAbsorbed(root, 'flashcards', 'anki')).verdict.kind).toBe('unknown')
  })
  it('拓展文件夹里有链接(摘要认不准)= unknown,不是 different', async () => {
    const root = await fresh()
    const addonDir = await plugin(root, 'anki', { id: 'anki', version: '0.1.0', extends: { id: 'flashcards' } }, { 'main.js': 'x' })
    const digest = await addonFolderDigest(addonDir)
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'anki', digest }] })
    await symlink(join(addonDir, 'main.js'), join(addonDir, 'link.js'))
    expect((await checkAddonAbsorbed(root, 'flashcards', 'anki')).verdict.kind).toBe('unknown')
  })
  it('按拓展自己清单里的包名认(不是目录名),目录名不对 / 同一个目录 = unknown', async () => {
    const root = await fresh()
    const addonDir = await plugin(root, 'market-0000', { id: 'anki', version: '0.1.0', extends: [{ id: 'flashcards' }] }, { 'main.js': 'x' })
    const digest = await addonFolderDigest(addonDir)
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'anki', digest }] })
    expect((await checkAddonAbsorbed(root, 'flashcards', 'market-0000')).verdict.kind).toBe('same')
    expect((await checkAddonAbsorbed(root, 'flashcards', '../x')).verdict.kind).toBe('unknown')
    expect((await checkAddonAbsorbed(root, 'flashcards', 'flashcards')).verdict.kind).toBe('unknown')
  })
  it('拓展的 extends 里没有这个原插件(包名、安装目录名都对不上)= none,不算摘要;写安装目录名的认', async () => {
    const root = await fresh()
    const addonDir = await plugin(root, 'anki', { id: 'anki', version: '0.1.0', extends: { id: 'reading-log' } }, { 'main.js': 'x' })
    const digest = await addonFolderDigest(addonDir)
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'anki', digest }] })
    expect((await checkAddonAbsorbed(root, 'flashcards', 'anki')).verdict.kind).toBe('none')
    const byDir = await plugin(root, 'anki2', { id: 'anki', version: '0.1.0', extends: { id: 'market-1111' } }, { 'main.js': 'x' })
    await plugin(root, 'market-1111', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'anki', digest: await addonFolderDigest(byDir) }] })
    expect((await checkAddonAbsorbed(root, 'market-1111', 'anki2')).verdict.kind).toBe('same')
  })
  it('同一对正在算的不另算一遍', async () => {
    const root = await fresh()
    await plugin(root, 'anki', { id: 'anki', version: '0.1.0', extends: { id: 'flashcards' } }, { 'main.js': 'x' })
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0' })
    const p1 = checkAddonAbsorbedShared(root, 'flashcards', 'anki')
    const p2 = checkAddonAbsorbedShared(root, 'flashcards', 'anki')
    expect(p1).toBe(p2)
    expect((await p1).verdict.kind).toBe('none')
    expect(checkAddonAbsorbedShared(root, 'flashcards', 'anki')).not.toBe(p1)
  })
})


// 返修 E(12-12,C5 复核余下 P1-3):主进程读原插件清单、算拓展摘要,和换上 / 换回 / 商店重装、原地解压排同一把文件夹锁(addonRebase.ts
// folderLock,键 plugins/<文件夹>),读不到换到一半的目录;等不到锁 = 不知道(不是「不同」)。
describe('与换目录串行(C5 复核 P1-3)', () => {
  /** 拓展正被原地解压:清单已是新的,main.js 还是旧的(写到一半),写完 = 原插件声明的那份。 */
  async function halfWritten(root: string) {
    const dir = await plugin(root, 'review-boost', { id: 'review-boost', version: '1.1.0', extends: { id: 'flashcards' } }, { 'main.js': 'v2 code' })
    const declared = await addonFolderDigest(dir)
    await plugin(root, 'flashcards', { id: 'flashcards', version: '2.0.0', absorbs: [{ addon: 'review-boost', digest: declared }] })
    await writeFile(join(dir, 'main.js'), 'v1 code')
    return dir
  }
  // 负对照写在同一条里:不排队的锁(= 改前不拿锁)当场算,读到写到一半的那份 → different(错的结论)
  it('拓展写到一半时排在写的后面:读到写完的那份(same);负对照:不排队就当场算成 different', async () => {
    for (const queued of [true, false]) {
      const root = await fresh()
      const dir = await halfWritten(root)
      const shared = createFolderLock()
      const lock: FolderLock = queued ? shared : (_key, fn) => fn()
      let open: () => void = () => {}
      const gate = new Promise<void>((r) => { open = r })
      const writing = shared(pluginFolderKey('review-boost'), async () => { await gate; await writeFile(join(dir, 'main.js'), 'v2 code') })
      const check = checkAddonAbsorbedShared(root, 'flashcards', 'review-boost', { lock })
      if (queued) {
        const early = await Promise.race([check.then(() => 'answered'), new Promise((r) => setTimeout(() => r('waiting'), 150))])
        expect(early).toBe('waiting')
        open(); await writing
        expect((await check).verdict.kind).toBe('same')
      } else {
        expect((await check).verdict.kind).toBe('different')
        open(); await writing
      }
    }
  })
  it('等不到原插件或拓展的锁 = 不知道(folder busy),不当「不同」;锁放开后照常', async () => {
    for (const busy of ['flashcards', 'review-boost']) {
      const root = await fresh()
      await halfWritten(root)
      const lock = createFolderLock()
      let open: () => void = () => {}
      const held = lock(pluginFolderKey(busy), () => new Promise<void>((r) => { open = r }))
      const r = await checkAddonAbsorbed(root, 'flashcards', 'review-boost', { lock, waitMs: 40 })
      expect({ busy, verdict: r.verdict }).toEqual({ busy, verdict: { kind: 'unknown', reason: 'folder busy' } })
      open(); await held
      // The short budget above forces the held-lock path. After release this assertion also reads and hashes files.
      expect((await checkAddonAbsorbed(root, 'flashcards', 'review-boost', { lock })).verdict.kind).toBe('different')
    }
  })
})
