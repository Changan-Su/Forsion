// Serves vault asset files (images / pdf / audio / video) to the renderer over a custom,
// vault-clamped protocol:
//   amadeus-asset://v/<encoded vault-relative path>

import { constants, createReadStream, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'node:path'
import { protocol } from 'electron'
import { ASSET_SCHEME, ONLINE_ASSET_PLACEHOLDER, VIDEO_CLIP_HOST } from '@amadeus-shared/assets'
import { BareAttachmentIndex } from './fs/bareAttachmentIndex'
import { insidePluginData, resolvePluginDataAsset } from './pluginStorage'

/** 插件数据文件夹的地址前缀:amadeus-asset://plugin-data/<id>/<路径>(渲染层 ctx.storage.url 拼同一个)。 */
export const PLUGIN_DATA_HOST = 'plugin-data'

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  // 内联预览:PDF 必须给真 MIME(octet-stream 会触发下载而非 Chromium 内置阅读器)。
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  // 3D 模型:插件(检视台之类)经 fetch 拿 ArrayBuffer 自己解析,MIME 只求诚实。
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
}

/** Must run BEFORE app 'ready'. */
export function registerAssetSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ASSET_SCHEME,
      // ⚠️ `corsEnabled` 不是可有可无:少了它,即使响应带 `Access-Control-Allow-Origin: *`,
      // Chromium 也**不把这个 scheme 当成能参与 CORS 的**——于是 `<video crossOrigin="anonymous">`
      // 直接加载失败(真 Electron 实测 `readyState=0`),而画进 canvas 的图一律污染画布、
      // `toDataURL()` 抛 SecurityError(截帧的失败形态)。台架(普通 Chromium + data: URL)
      // 结构性照不到这一条,只有 e2e:mediaembed 的 E1v/E3 能钉住。
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
    // Intelligent UI 卡的随包库(../iuiLibProtocol.ts)。registerSchemesAsPrivileged 只认一次调用,只好并在这里;
    // corsEnabled:卡是无源沙箱 iframe,里面的 module 脚本按 CORS 取。
    { scheme: 'forsion-xuan', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: 'forsion-iui', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    // 插件包内资产(../pluginAssetProtocol.ts):import() 的模块脚本、fetch、wasm 流式编译都按 CORS 取 → corsEnabled;
    // 几 MB 的分块 → stream。
    { scheme: 'forsion-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    // 插件播放器的视频(../pluginSites/media.ts):HLS 按 CORS fetch,单文件视频由 <video> 按区间流式读。
    { scheme: 'forsion-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ])
}

/** Find the first file with `basename` anywhere in the vault (for Obsidian-style `![[pic.png]]`). */
async function findByBasename(root: string, basename: string): Promise<string | null> {
  const target = basename.toLowerCase()
  const walk = async (dir: string): Promise<string | null> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        const hit = await walk(abs)
        if (hit) return hit
      } else if (e.isFile() && e.name.toLowerCase() === target) {
        return abs
      }
    }
    return null
  }
  return walk(root)
}

/** Must run AFTER app 'ready'. */
export function registerAssetProtocol(
  getVaultRoot: () => string | null,
  resolveShared?: (vaultRel: string) => string | null,
  pluginDataBase?: () => string,
  bareAttachments = new BareAttachmentIndex(),
  engine?: () => Promise<{ url: string; token: string } | null>,
): void {
  protocol.handle(ASSET_SCHEME, async (request) => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('bad url', { status: 400 })
    }
    // 插件数据文件夹(ctx.storage.url,2026-11-26):amadeus-asset://plugin-data/<id>/<路径>。不需要打开的库;
    // 钳在 <plugin-data>/<id>/ 里,再按真实路径核一遍(插件引擎半身可能在里面放软链)。
    if (url.host === PLUGIN_DATA_HOST) {
      if (!pluginDataBase) return new Response('not found', { status: 404 })
      let pathname: string
      try { pathname = decodeURIComponent(url.pathname) } catch { return new Response('bad url', { status: 400 }) }
      const hit = resolvePluginDataAsset(pluginDataBase(), pathname)
      if (!hit) return new Response('forbidden', { status: 403 })
      try {
        const [real, realRoot] = await Promise.all([fs.realpath(hit), fs.realpath(path.join(pluginDataBase(), pathname.replace(/^\/+/, '').split('/')[0]))])
        if (!insidePluginData(real, realRoot)) return new Response('forbidden', { status: 403 })
        const st = await fs.stat(real)
        if (!st.isFile()) return new Response('not found', { status: 404 })
        return serveFile(request, real, st.size)
      } catch {
        return new Response('not found', { status: 404 })
      }
    }

    if (url.host === VIDEO_CLIP_HOST) return serveClip(request, url.pathname, engine)

    if (request.url.startsWith(ONLINE_ASSET_PLACEHOLDER)) return new Response('not found', { status: 404 })

    const root = getVaultRoot()
    if (!root) return new Response('no vault', { status: 404 })

    let vaultRel: string
    try {
      vaultRel = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    } catch {
      return new Response('bad url', { status: 400 })
    }

    // 共享镜像里页面的相对引用按服务端目录写,文件可能绑定在别的目录,先按绑定换成它在镜像里的位置(Extend 的 sharedLocalPathFor)。
    // 只在这里换,显示地址不动:它会被存盘算成相对路径写回所有者的页面。
    const abs = path.resolve(root, resolveShared?.(vaultRel) ?? vaultRel)
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return new Response('forbidden', { status: 403 })
    }

    // 先 stat 定身份与大小 —— **绝不再整文件 readFile**。旧实现把整个文件读进内存再切片,
    // 一小时 4K 录屏(GB 级)会:① 每次拖进度条 = 一次整片读盘 + 2× 内存峰值;
    // ② 超过 Node Buffer 上限时 readFile 抛 ERR_FS_FILE_TOO_LARGE,被 catch 吞掉 → 走 basename
    // 兜底 → 404 → 嵌入变裂块,**无任何报错**。视频时间戳锚点把 seek 变成了主动线用法,这条从
    // 「够用」变成了必修。
    let st: import('node:fs').Stats
    try {
      st = await fs.stat(abs)
      if (!st.isFile()) throw new Error('not a file')
    } catch {
      // Bare basename (e.g. `![[pic.png]]`) → locate it anywhere in the vault.
      if (vaultRel.includes('/') || getVaultRoot() !== root) return new Response('not found', { status: 404 })
      const basename = path.basename(vaultRel)
      const hit = await bareAttachments.find(root, basename.toLowerCase())
      if (hit === null || getVaultRoot() !== root) return new Response('not found', { status: 404 })
      const found = hit?.abs ?? await findByBasename(root, basename)
      if (!found) return new Response('not found', { status: 404 })
      let file: FileHandle | undefined
      try {
        // A bare lookup skips symlinks. A parent can be replaced between the
        // directory walk and open, so bind the stream to the verified handle.
        const [base, real, expected] = await Promise.all([
          fs.realpath(root), fs.realpath(found), hit?.stat ?? fs.lstat(found, { bigint: true }),
        ])
        if (!expected.isFile() || path.relative(base, real) !== path.relative(root, found)) {
          return new Response('not found', { status: 404 })
        }
        file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        const actual = await file.stat({ bigint: true })
        if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino ||
            await fs.realpath(found) !== real || getVaultRoot() !== root) {
          return new Response('not found', { status: 404 })
        }
        const response = serveFile(request, real, Number(actual.size), file)
        if (actual.size > 0n && response.body) file = undefined // The stream owns the handle.
        return response
      } catch {
        return new Response('not found', { status: 404 })
      } finally {
        await file?.close()
      }
    }
    return serveFile(request, abs, st.size)
  })
}

/** 视频单子的成片:`<video>` 带不了引擎的登录头,由主进程带上、按区间一段段转过来。只有这一条读的路,地址里只认单号和第几条。
 *  单号里有 20 个随机的十六进制字符,知道它才取得到;引擎照样核这张单子是不是这个账号的。 */
async function serveClip(request: Request, pathname: string, engine?: () => Promise<{ url: string; token: string } | null>): Promise<Response> {
  const cors = { 'Access-Control-Allow-Origin': '*' }
  const m = /^\/(vt_[0-9a-f]{20})\/(\d{1,3})$/.exec(pathname)
  if (!m || request.method !== 'GET') return new Response('bad url', { status: 400, headers: cors })
  try {
    const at = await engine?.()
    if (!at) return new Response('engine not ready', { status: 503, headers: cors })
    const range = request.headers.get('range')
    const got = await fetch(`${at.url}/agent/video-tickets/${m[1]}/clips/${m[2]}`, {
      headers: { Authorization: `Bearer ${at.token}`, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) }, signal: request.signal, redirect: 'error',
    })
    const size = got.headers.get('content-range')
    if (!got.ok) { void got.body?.cancel().catch(() => {}); return new Response('unavailable', { status: got.status, headers: { ...cors, ...(size ? { 'Content-Range': size } : {}) } }) }
    const headers = new Headers({ ...cors, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' })
    const length = got.headers.get('content-length')
    if (length) headers.set('Content-Length', length)
    if (size) headers.set('Content-Range', size)
    return new Response(got.body, { status: got.status, headers })
  } catch {
    return new Response('engine unreachable', { status: 502, headers: cors })
  }
}

/** 已核过身份的文件按 Range 流式回给渲染层(库资源与插件数据共用)。 */
function serveFile(request: Request, abs: string, size: number, file?: FileHandle): Response {
  const ext = path.extname(abs).slice(1).toLowerCase()
  const mime = MIME[ext] ?? 'application/octet-stream'
  // 截帧要把 <video> 画进 canvas —— 自定义 scheme 与渲染器不同源,没有这个头 canvas 会被污染,
  // toBlob 直接抛 SecurityError。协议本身已 vault 夹紧(上面的 `..` 闸),放开读取无新增暴露面。
  const cors = { 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' }
  const body = (start: number, end: number): ReadableStream =>
    Readable.toWeb(file ? file.createReadStream({ start, end }) : createReadStream(abs, { start, end })) as ReadableStream

  // 音视频拖进度条 / PDF 阅读器分页都靠 Range;Chromium 只发单区间,支持 bytes=a-b / a- / -n 三形。
  const range = request.headers.get('range')
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
  if (m && (m[1] !== '' || m[2] !== '')) {
    let start = m[1] === '' ? size - Number(m[2]) : Number(m[1])
    const end = Math.min(m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1, size - 1)
    start = Math.max(0, start)
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } })
    }
    return new Response(body(start, end), {
      status: 206,
      headers: {
        ...cors,
        'Content-Type': mime,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
      },
    })
  }
  if (size === 0) return new Response(new Uint8Array(0), { headers: { ...cors, 'Content-Type': mime } })
  return new Response(body(0, size - 1), {
    headers: { ...cors, 'Content-Type': mime, 'Content-Length': String(size) },
  })
}
