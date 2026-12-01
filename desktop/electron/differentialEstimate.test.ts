import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { differentialBytes, estimateDifferentialDownload } from './differentialEstimate'

// 一个文件切成几块:checksum 相同 = 内容相同(electron-builder 的 blockmap 就是这样对照的)
const map = (chunks: Array<[string, number]>) => ({
  version: '2',
  files: [{ name: 'file', offset: 0, checksums: chunks.map(([c]) => c), sizes: chunks.map(([, n]) => n) }],
})
const gz = (m: unknown) => gzipSync(Buffer.from(JSON.stringify(m)))

const OLD = map([['a', 10], ['b', 20], ['c', 30]]) // 60 字节
const NEW = map([['a', 10], ['x', 25], ['c', 30]]) // 65 字节,只有中间那块变了

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'forsion-delta-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const NEW_URL = 'https://forsion.net/api/website/download/macos-update/2.0.1/Forsion-2.0.1-arm64.zip'
const fakeUpdater = (over: Record<string, unknown> = {}) => ({
  disableDifferentialDownload: false,
  getOrCreateDownloadHelper: async () => ({ cacheDir: dir }),
  updateInfoAndProvider: {
    info: { version: '2.0.1', files: [], path: '', sha512: '', releaseDate: '' },
    provider: {
      isUseMultipleRangeRequest: false, // 和官网 WebsiteUpdateProvider 一样一段一段取
      resolveFiles: () => [
        { url: new URL(NEW_URL.replace('.zip', '.dmg')), info: { url: 'x.dmg', size: 70, sha512: '' } },
        { url: new URL(NEW_URL), info: { url: 'x.zip', size: 65, sha512: '' } },
      ],
      // 和 electron-updater 6.8.9 的缺省实现一样:旧版 = 把地址里的新版本号全部换成旧版本号(同步返回)
      getBlockMapFiles: (u: URL, oldV: string, newV: string) => [new URL(`${u.href.split(newV).join(oldV)}.blockmap`), new URL(`${u.href}.blockmap`)],
    },
  },
  ...over,
})

it('counts only the bytes the download plan fetches', () => {
  expect(differentialBytes(OLD as any, NEW as any)).toBe(25)
  expect(differentialBytes(OLD as any, OLD as any)).toBe(0)
})

it('estimates against the cached update.zip and its cached blockmap', async () => {
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(OLD))
  const fetched: string[] = []
  const fetcher = vi.fn(async (u: URL) => { fetched.push(u.href); return gz(NEW) })
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', fetcher)).toEqual({ download: 25, total: 65 })
  expect(fetched).toEqual([`${NEW_URL}.blockmap`]) // 旧 blockmap 用缓存里那份,picked the zip not the dmg
})

it('fetches the old blockmap when the cached one describes a different file', async () => {
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(map([['q', 50]]))) // 更早那一版留下的
  const fetcher = vi.fn(async (u: URL) => gz(u.href.includes('/2.0.0/') ? OLD : NEW))
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', fetcher)).toEqual({ download: 25, total: 65 })
  expect(fetcher).toHaveBeenCalledWith(new URL(`${NEW_URL.split('2.0.1').join('2.0.0')}.blockmap`))
})

it('gives up (null) whenever electron-updater would download the whole package', async () => {
  const fetcher = vi.fn(async () => gz(NEW))
  // 第一次应用内更新:缓存里没有旧文件
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', fetcher)).toBeNull()
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(OLD))
  // 关着差量(官网记录没有 blockmap)
  expect(await estimateDifferentialDownload(fakeUpdater({ disableDifferentialDownload: true }), 'darwin', '2.0.0', fetcher)).toBeNull()
  // 新版 blockmap 取不到
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', async () => { throw new Error('404') })).toBeNull()
  // 不做差量的平台
  expect(await estimateDifferentialDownload(fakeUpdater(), 'linux', '2.0.0', fetcher)).toBeNull()
  // 还没钉源(没有 updateInfoAndProvider)
  expect(await estimateDifferentialDownload(fakeUpdater({ updateInfoAndProvider: undefined }), 'darwin', '2.0.0', fetcher)).toBeNull()
})

it('gives up for a source that fetches the changed parts with multi-range requests (GitHub answers those with 501)', async () => {
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(OLD))
  const fetcher = vi.fn(async () => gz(NEW))
  const updater = fakeUpdater()
  ;(updater.updateInfoAndProvider as any).provider.isUseMultipleRangeRequest = true
  expect(await estimateDifferentialDownload(updater, 'darwin', '2.0.0', fetcher)).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

it('gives up where electron-updater itself would refuse the plan: blockmap versions differ, or the plan does not add up to the package', async () => {
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(OLD))
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', async () => gz({ ...NEW, version: '1' }))).toBeNull()
  const updater = fakeUpdater()
  ;(updater.updateInfoAndProvider as any).provider.resolveFiles = () => [{ url: new URL(NEW_URL), info: { url: 'x.zip', size: 66, sha512: '' } }]
  expect(await estimateDifferentialDownload(updater, 'darwin', '2.0.0', async () => gz(NEW))).toBeNull()
})

it('gives up when even the fetched old blockmap does not describe the cached file', async () => {
  await writeFile(join(dir, 'update.zip'), Buffer.alloc(61))
  const fetcher = vi.fn(async (u: URL) => gz(u.href.includes('/2.0.0/') ? OLD : NEW))
  expect(await estimateDifferentialDownload(fakeUpdater(), 'darwin', '2.0.0', fetcher)).toBeNull()
})

it('uses installer.exe and the exe on Windows', async () => {
  await writeFile(join(dir, 'installer.exe'), Buffer.alloc(60))
  await writeFile(join(dir, 'current.blockmap'), gz(OLD))
  const exe = 'https://github.com/Changan-Su/Forsion/releases/download/v2.0.1/Forsion-2.0.1-x64.exe'
  const updater = fakeUpdater()
  ;(updater.updateInfoAndProvider as any).provider.resolveFiles = () => [{ url: new URL(exe), info: { url: 'x.exe', size: 65, sha512: '' } }]
  const fetcher = vi.fn(async () => gz(NEW))
  expect(await estimateDifferentialDownload(updater, 'win32', '2.0.0', fetcher)).toEqual({ download: 25, total: 65 })
  expect(fetcher).toHaveBeenCalledWith(new URL(`${exe}.blockmap`))
})
