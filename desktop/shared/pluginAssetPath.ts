/**
 * 插件包内资产的相对路径口径(主进程 electron/pluginAssetProtocol.ts 与渲染层 ctx.assets.url 共用,改一处两边一起变)。
 * 规范形:posix、无空段、无 . / ..、每段以字母数字或下划线开头(不给点开头的隐藏文件)、字符白名单、≤16 段 ≤512 字。
 * 包根的 SIGNATURE / manifest.json 是宿主的,不经资产协议给出去。不合规返回 null。
 */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.@+-]*$/

export function normalizeAssetPath(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel || rel.length > 512) return null
  const parts = rel.split('/')
  if (parts.length > 16 || parts.some((p) => !SEGMENT.test(p) || p === '..' || p === '.')) return null
  if (parts.length === 1 && (parts[0] === 'SIGNATURE' || parts[0] === 'manifest.json')) return null
  return parts.join('/')
}

/** 渲染层拼地址:资产根是主进程下发的(带 id 与当前版本),rel 必须合规且在签名清单里,否则 null(插件据此降级)。 */
export function pluginAssetUrl(src: { assetBase?: string; assetFiles?: readonly string[] } | undefined, rel: unknown): string | null {
  if (!src?.assetBase || !src.assetFiles) return null
  const norm = normalizeAssetPath(rel)
  if (!norm || norm !== rel || !src.assetFiles.includes(norm)) return null
  return src.assetBase + norm.split('/').map(encodeURIComponent).join('/')
}
