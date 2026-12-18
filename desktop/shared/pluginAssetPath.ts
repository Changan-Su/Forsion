/**
 * 插件包内资产的路径 / 版本口径(主进程 electron/pluginAssetProtocol.ts 与渲染层 ctx.assets.url 共用,改一处两边一起变)。
 * 只给包里 `assets/` 目录之下的文件(和 Xuan 的约定一致):manifest.json、SIGNATURE、入口 main.js、主进程半身都在外面,取不到。
 * 相对路径写包里的完整相对路径,含 `assets/` 前缀(ctx.assets.url('assets/engine.js'))。
 * 规范形:posix、无空段、无 . / ..、每段以字母数字或下划线开头(不给点开头的隐藏文件)、字符白名单、≤16 段 ≤512 字。不合规返回 null。
 */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.@+-]*$/
export const ASSET_DIR = 'assets'

export function normalizeAssetPath(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel || rel.length > 512) return null
  const parts = rel.split('/')
  if (parts.length < 2 || parts.length > 16 || parts[0] !== ASSET_DIR) return null
  if (parts.some((p) => !SEGMENT.test(p) || p === '..' || p === '.')) return null
  return parts.join('/')
}

/** URL 里的版本段:生成(主进程下发资产根)与服务(协议核对)用同一个判定。只收字符串。 */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/
export function isAssetVersion(v: unknown): v is string {
  return typeof v === 'string' && VERSION.test(v)
}

/** 渲染层拼地址:资产根是主进程下发的(带 id 与当前版本),rel 必须合规且在签名清单里,否则 null(插件据此降级)。 */
export function pluginAssetUrl(src: { assetBase?: string; assetFiles?: readonly string[] } | undefined, rel: unknown): string | null {
  if (!src?.assetBase || !src.assetFiles) return null
  const norm = normalizeAssetPath(rel)
  if (!norm || norm !== rel || !src.assetFiles.includes(norm)) return null
  return src.assetBase + norm.split('/').map(encodeURIComponent).join('/')
}
