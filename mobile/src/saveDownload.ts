/**
 * P1-DL:window.tangu.saveDownload 的移动端实现 —— 把一个 Blob 分块递给原生插件 `ForsionDownloads`:
 * 安卓(android …/DownloadsPlugin.java)写进系统公共「下载」(MediaStore.Downloads);
 * iOS(ios …/Native/DownloadsPlugin.swift)没有公共「下载」,`finish` 弹系统面板让用户选位置,用户可以取消。
 *
 * 纯逻辑、**不 import capacitor**(同 unitBridge.ts):原生插件由 mobileShim 用 registerPlugin 造好注入,
 * 这样 scripts/save-download.test.cjs 能直接在 node 里跑(分块顺序 / 出错必 abort / 上限)。
 *
 * 为什么分块:Capacitor 桥把一次调用整个当一条 JSON 字符串递进 Java 堆、再解析、再解 base64 —— 单发 50 MB 在手机上
 * 峰值几百 MB 必 OOM。每块 {@link DL_CHUNK_BYTES}(3 的倍数,base64 不带中途填充),Java 那侧只占 O(块)。
 * 上限在这里再卡一道(调用方 services/nativeDownload.ts 已按 Content-Length / blob.size 卡过;直接调的也绕不过去)。
 * maxBytes 由 mobileShim 传 NATIVE_DOWNLOAD_MAX_BYTES —— 这里不 import 它,免得 node 台架把 i18n / store 整串打包进来。
 */
/** `to` / `cancelled` 只有 iOS 回:存到了哪(文件 / 相册 / 交给了别的 App 或拷贝)、用户没存就关了面板。 */
export interface SavedDownload { name: string; to?: 'files' | 'photos' | 'shared'; cancelled?: boolean }

/** 原生插件 `ForsionDownloads` 的 JS 形状(两端方法名一致)。 */
export interface ForsionDownloadsPlugin {
  begin(o: { name: string; mime: string; size: number }): Promise<{ id: string }>
  append(o: { id: string; data: string }): Promise<{ written: number }>
  finish(o: { id: string }): Promise<SavedDownload & { size?: number }>
  abort(o: { id: string }): Promise<{ ok: boolean }>
}

/** 1.5 MB 原始字节 → 2 MB base64 一块。 */
export const DL_CHUNK_BYTES = 1536 * 1024

/** 字节 → base64。按 32 KB 小段拼 binary string(apply 一次塞太多参数会爆栈)。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[])
  }
  return btoa(bin)
}

const NAME_FALLBACK = 'download'
/** 文件系统上限 255 字节,留出系统给重名追加的「 2」。 */
const NAME_MAX_BYTES = 200
/** 相册按扩展名认文件;名字没带的,按 MIME 补上。 */
const PHOTO_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
  'video/mp4': 'mp4', 'video/quicktime': 'mov',
}

/**
 * iOS 用的文件名规整,规则同安卓的 DownloadNames.java:只取最后一段路径,丢控制符、方向覆盖之类的格式符和孤立代理项,
 * `"*:<>?|` 换成 `_`,去掉首尾的点和空白,按 UTF-8 截到 200 字节并保住扩展名。
 * 多一条:留着表情里的连接符(U+200D)和旗帜标签符,否则一家三口会散成三个人。
 */
export function iosFileName(raw: string, mime = ''): string {
  const trim = (s: string): string => s.replace(/^[ .]+|[ .\u200d]+$/g, '')
  const segment = raw.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? ''
  const name = trim(segment
    .replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
    .replace(/(?![\u200d\u{e0020}-\u{e007f}])\p{Cf}/gu, '')
    .replace(/["*:<>?|]/g, '_')
    .replace(/\s/g, ' ')) || NAME_FALLBACK
  const own = /^.+(\.[^\s.]{1,16})$/su.exec(name)?.[1]
  const byMime = PHOTO_EXT[mime.split(';')[0].trim().toLowerCase()]
  const ext = own ?? (byMime ? `.${byMime}` : '')
  const size = (s: string): number => new TextEncoder().encode(s).length
  const base = own ? name.slice(0, -own.length) : name
  if (size(base + ext) <= NAME_MAX_BYTES) return base + ext
  let cut = ''
  let left = NAME_MAX_BYTES - size(ext)
  for (const ch of base) { left -= size(ch); if (left < 0) break; cut += ch }
  return (trim(cut) || NAME_FALLBACK) + ext
}

export function createSaveDownload(
  plugin: ForsionDownloadsPlugin,
  opts: { maxBytes: number; chunkBytes?: number; fileName?: (name: string, mime: string) => string },
): (name: string, mime: string, data: Blob) => Promise<SavedDownload> {
  const max = opts.maxBytes
  const chunk = opts.chunkBytes ?? DL_CHUNK_BYTES
  return async (name, mime, data) => {
    if (data.size > max) throw Object.assign(new Error(`File exceeds ${max} bytes`), { code: 'too_large' })
    const { id } = await plugin.begin({ name: opts.fileName?.(name, mime || '') ?? name, mime: mime || '', size: data.size })
    try {
      for (let off = 0; off < data.size; off += chunk) {
        const buf = new Uint8Array(await data.slice(off, off + chunk).arrayBuffer())
        await plugin.append({ id, data: bytesToBase64(buf) })
      }
      const done = await plugin.finish({ id })
      return { name: done.name || name, ...(done.to ? { to: done.to } : {}), ...(done.cancelled ? { cancelled: true } : {}) }
    } catch (err) {
      // 原生那侧多半已经删了待定行(append / finish 失败都会);再 abort 一次是幂等的兜底
      await plugin.abort({ id }).catch(() => undefined)
      throw err
    }
  }
}

/**
 * iOS 上存完后给插件的 `account.saveDownload` 的结果。没存下来都回 `download_failed`:Extend 认这个码,显示「文件未保存」,
 * 不认的码它一律说成「网络断了」。取消另带 `cancelled`,插件据此可以什么都不显示。
 */
export async function savedToAccount(saving: Promise<SavedDownload>): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  try {
    const done = await saving
    return done.cancelled ? { ok: false, cancelled: true, error: 'download_failed' } : { ok: true }
  } catch (e) {
    return { ok: false, error: (e as { code?: unknown } | null)?.code === 'too_large' ? 'too_large' : 'download_failed' }
  }
}
