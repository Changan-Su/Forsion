import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { BlockMap } from 'builder-util-runtime/out/blockMapApi.js'
import { computeOperations, OperationKind } from 'electron-updater/out/differentialDownloader/downloadPlanBuilder.js'
import { findFile } from 'electron-updater/out/providers/Provider.js'
import type { ResolvedUpdateFileInfo, UpdateInfo } from 'electron-updater/out/types.js'
import { blockmapCoveredSize, differentialOldFile } from './differentialCache'

/**
 * 更新卡片上「约 163 MB」那个数:差量真下的话要从网上取多少字节。
 *
 * 和 electron-updater 6.8.9 下载时走同一份计划(`AppUpdater.differentialDownloadInstaller` → `computeOperations`):
 * 新版 blockmap = 下载地址 + `.blockmap`;旧版 blockmap 先读更新缓存里的 `current.blockmap`,读不到才按地址取;
 * 对照的旧文件是缓存里的 `update.zip`(mac)/ `installer.exe`(Windows)。计划里 DOWNLOAD 段的总长就是要下的量。
 *
 * 估不出来(没有旧文件 = 这台第一次应用内更新、blockmap 取不到、旧 blockmap 和旧文件对不上、关着差量、源只能多段取)一律返回 null,
 * 卡片照旧显示整包大小 —— 那几种情况 electron-updater 本来也会下整包。只读文件、取两份约 0.5 MB 的 blockmap,不写任何东西。
 */

function planBytes(oldMap: BlockMap, newMap: BlockMap): { download: number; copy: number } {
  const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  let download = 0
  let copy = 0
  for (const op of computeOperations(oldMap, newMap, silent)) {
    if (op.kind === OperationKind.DOWNLOAD) download += op.end - op.start
    else copy += op.end - op.start
  }
  return { download, copy }
}

/** 计划里要从网上取的字节数(只算 DOWNLOAD 段,COPY 段从旧文件拷)。 */
export function differentialBytes(oldMap: BlockMap, newMap: BlockMap): number {
  return planBytes(oldMap, newMap).download
}

type Fetcher = (url: URL) => Promise<Buffer>

const BLOCKMAP_TIMEOUT_MS = 20_000

async function fetchBuffer(url: URL): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(BLOCKMAP_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`blockmap ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

function parseBlockmap(buf: Buffer): BlockMap {
  return JSON.parse(gunzipSync(buf).toString('utf8')) as BlockMap
}

/** electron-updater 这几格是私有的(和 differentialCache.ts 取缓存目录同一个做法),按形状读,对不上就当估不出。 */
interface UpdaterInternals {
  disableDifferentialDownload?: boolean
  previousBlockmapBaseUrlOverride?: string | null
  getOrCreateDownloadHelper?: () => Promise<{ cacheDir?: string }>
  updateInfoAndProvider?: {
    info: UpdateInfo
    provider: {
      isUseMultipleRangeRequest?: boolean
      resolveFiles(info: UpdateInfo): ResolvedUpdateFileInfo[]
      getBlockMapFiles(baseUrl: URL, oldVersion: string, newVersion: string, oldBlockMapFileBaseUrl?: string | null): URL[] | Promise<URL[]>
    }
  }
}

export async function estimateDifferentialDownload(
  updater: unknown,
  platform: string,
  currentVersion: string,
  fetcher: Fetcher = fetchBuffer,
): Promise<{ download: number; total: number } | null> {
  const u = updater as UpdaterInternals
  const oldName = differentialOldFile(platform)
  if (!oldName || u.disableDifferentialDownload) return null
  try {
    const cacheDir = (await u.getOrCreateDownloadHelper?.())?.cacheDir
    const uip = u.updateInfoAndProvider
    if (!cacheDir || !uip) return null
    // 用多段 Range 取差量的源(GitHub 走 generic 源时 electron-updater 缺省开着):GitHub 的资产地址对多段请求回 501,
    // 真下的时候差量失败、退回整包,估出来的数是假的。只估一段一段取的源(官网 WebsiteUpdateProvider 关了多段)。
    if (uip.provider.isUseMultipleRangeRequest !== false) return null
    const oldSize = (await stat(join(cacheDir, oldName))).size
    const files = uip.provider.resolveFiles(uip.info)
    const file = platform === 'darwin' ? findFile(files, 'zip', ['pkg', 'dmg']) : findFile(files, 'exe')
    if (!file) return null
    const [oldUrl, newUrl] = await uip.provider.getBlockMapFiles(file.url, currentVersion, uip.info.version, u.previousBlockmapBaseUrlOverride)
    const newMap = parseBlockmap(await fetcher(newUrl))
    let oldBuf: Buffer | null = null
    try {
      const cached = await readFile(join(cacheDir, 'current.blockmap'))
      if (blockmapCoveredSize(cached) === oldSize) oldBuf = cached
    } catch { /* 没有缓存的 blockmap:按地址取 */ }
    oldBuf ??= await fetcher(oldUrl)
    // 旧 blockmap 描述的不是缓存里那个旧文件:真下的时候拼出来的包 sha512 过不了、退回整包,估了也不准
    if (blockmapCoveredSize(oldBuf) !== oldSize) return null
    const oldMap = parseBlockmap(oldBuf)
    // 下面两条和 DifferentialDownloader 自己的核对一样:对不上它就整包下,这里也不估
    if (oldMap.version !== newMap.version) return null
    const { download, copy } = planBytes(oldMap, newMap)
    const total = file.info.size ?? download + copy
    if (!total || download + copy !== total) return null
    return { download, total }
  } catch {
    return null
  }
}
