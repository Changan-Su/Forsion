/** 双链文件引用的路径解析(渲染端 lib/vaultFiles 与主进程 / 移动端的 .db 改名引用重写共用这一份,别各抄一份)。
 *  不放 links.ts:那个文件被 server 逐字节 vendor。 */

const norm = (p: string): string => p.replace(/\\/g, '/')

/** name → 命中的 vault 相对文件路径(files 原样返回,大小写不敏感比较)或 null。
 *  带路径 → 按库根精确匹配;裸名 → 源笔记同目录优先,再全库字典序首个。 */
export function resolveVaultPath(name: string, files: readonly string[], sourcePath?: string): string | null {
  const want = norm(name).toLowerCase()
  const key = (p: string): string => norm(p).toLowerCase()
  if (want.includes('/')) return files.find((f) => key(f) === want) ?? null
  const cands = files.filter((f) => key(f).split('/').pop() === want).sort()
  if (cands.length > 1 && sourcePath) {
    const dir = norm(sourcePath).toLowerCase().split('/').slice(0, -1).join('/')
    const same = cands.find((f) => key(f).split('/').slice(0, -1).join('/') === dir)
    if (same) return same
  }
  return cands[0] ?? null
}
