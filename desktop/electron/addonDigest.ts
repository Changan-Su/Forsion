/**
 * 拓展包的规范摘要 `ft1`,对着**装好的文件夹**算(插件拓展第 2 期第 6 步,2026-12-09)。跨仓契约:
 * 方案目录 `contract-addon-digest.md` 与 `contract-addon-digest-vectors.json`(服务端对着安装包算,server
 * `microserver/market/services/addonDigest.ts`)。两边必须得到同一个值。第 3 期 C5「已并入原版按摘要认」复用这一份。
 *
 * 文件夹本身就是根:递归列出普通文件(遇到链接或其它特殊文件 = 认不准),去掉排除表里的名字(任一段不分大小写等于
 * `__MACOSX` / `.DS_Store` / `Thumbs.db` / `desktop.ini`,或文件名以 `._` 开头),路径按 `/` 拼、做 NFC;
 * 规整后两条相同或只差大小写 = 认不准;根上要有一份 manifest.json(不分大小写,只能一份)。
 * 按 UTF-8 字节序排序,SHA-256 依次喂 `ft1\n`、每个文件的 [路径字节数 u32be][路径][内容字节数 u64be][内容]。
 * 上限 5000 个文件、合计 200 MB,超了 = 认不准。
 *
 * **认不准一律回 undefined**:绝不回一个看着像摘要的值,调用方也不能把它当成「不一致」。
 *
 * `projectTreeDigest`:同一套算法,但跳过给定的目录名(开发副本的项目根里有 .git、node_modules —— 拷副本时本来就跳过它们,
 * 两边要按同一组文件算)。它的结果带另一个前缀 `pt1:`,不和 ft1 混用。
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const FT1_MAX_FILES = 5000
export const FT1_MAX_BYTES = 200 * 1024 * 1024
const EXCLUDED = new Set(['__macosx', '.ds_store', 'thumbs.db', 'desktop.ini'])

/** 一份规整好的文件(相对路径 NFC,内容原样)。 */
export interface Ft1File { path: string; bytes: Buffer }

class Unknown extends Error {}

const excluded = (seg: string, isFile: boolean): boolean => EXCLUDED.has(seg.toLowerCase()) || (isFile && seg.startsWith('._'))

/** 递归列文件(跳过排除表与 skip 里的目录名)。链接 / 特殊文件 / 超上限 → Unknown。 */
async function listTree(root: string, skip: ReadonlySet<string>, exact = false): Promise<Ft1File[]> {
  const out: Ft1File[] = []
  let total = 0
  const walk = async (dir: string, rel: string[]): Promise<void> => {
    let names: string[]
    try { names = await readdir(dir) } catch { throw new Unknown('unreadable directory') }
    for (const name of names) {
      const full = join(dir, name)
      let st
      try { st = await lstat(full) } catch { throw new Unknown('unreadable entry') }
      if (st.isSymbolicLink()) throw new Unknown('link')
      if (st.isDirectory()) {
        if ((!exact && excluded(name, false)) || skip.has(name)) continue
        await walk(full, [...rel, name])
        continue
      }
      if (!st.isFile()) throw new Unknown('special file')
      if (!exact && excluded(name, true)) continue
      if (out.length + 1 > FT1_MAX_FILES) throw new Unknown('too many files')
      total += st.size
      if (total > FT1_MAX_BYTES) throw new Unknown('too large')
      let bytes: Buffer
      try { bytes = await readFile(full) } catch { throw new Unknown('unreadable file') }
      out.push({ path: [...rel, name].join('/').normalize('NFC'), bytes })
    }
  }
  // 根本身是链接 = 认不准(readdir 会跟着走出去;Codex 12-11 中途评审 P1-7)
  let rootSt
  try { rootSt = await lstat(root) } catch { throw new Unknown('unreadable root') }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) throw new Unknown('root is not a plain folder')
  await walk(root, [])
  return out
}

/** 契约第 3–5 步(规整之后):重名 / 只差大小写 = 认不准;根上恰好一份 manifest.json;按 UTF-8 字节序;哈希。 */
export function ft1OfFiles(files: readonly Ft1File[], prefix = 'ft1'): string | undefined {
  const seen = new Set<string>()
  for (const f of files) {
    const k = f.path.toLowerCase()
    if (seen.has(k)) return undefined
    seen.add(k)
  }
  if (files.filter((f) => !f.path.includes('/') && f.path.toLowerCase() === 'manifest.json').length !== 1) return undefined
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')))
  const h = createHash('sha256')
  h.update(Buffer.from('ft1\n', 'utf8'))
  for (const f of sorted) {
    const p = Buffer.from(f.path, 'utf8')
    const pl = Buffer.alloc(4); pl.writeUInt32BE(p.length)
    const cl = Buffer.alloc(8); cl.writeBigUInt64BE(BigInt(f.bytes.length))
    h.update(pl); h.update(p); h.update(cl); h.update(f.bytes)
  }
  return `${prefix}:${h.digest('hex')}`
}

/** 装好的插件文件夹的 ft1。认不准(读失败、链接、重名、没有 / 不止一份 manifest.json、超上限)= undefined。 */
export async function addonFolderDigest(dir: string): Promise<string | undefined> {
  try { return ft1OfFiles(await listTree(dir, new Set())) } catch { return undefined }
}

/** 开发副本的项目根:同一套算法,跳过 skip 里的目录名(任一层),前缀 `pt1:`。认不准 = undefined。 */
export async function projectTreeDigest(dir: string, skip: readonly string[] = ['.git', 'node_modules']): Promise<string | undefined> {
  try { return ft1OfFiles(await listTree(dir, new Set(skip)), 'pt1') } catch { return undefined }
}

/** 列出参与摘要的那组文件(副本对比、逐文件前后用;和摘要同一套规则)。认不准 = undefined。 */
export async function digestFiles(dir: string, skip: readonly string[] = []): Promise<Ft1File[] | undefined> {
  try { return await listTree(dir, new Set(skip)) } catch { return undefined }
}

/** Local installation compares every file, including metadata names omitted by the FT1 contract. */
export async function exactPluginDigest(dir: string): Promise<string | undefined> {
  try { return ft1OfFiles(await listTree(dir, new Set(), true), 'local') } catch { return undefined }
}
