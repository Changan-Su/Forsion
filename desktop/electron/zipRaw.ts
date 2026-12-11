/**
 * 内容拓展(插件拓展 C7):直接读 zip 的中央目录(不解压),拿每条记录的文件名。和 server
 * `microserver/market/services/zipRaw.ts` 是同一份读法(两边一起改);用例照搬在 addonContent.test.ts。
 *
 * 为什么要它:JSZip 对同名的几条记录只留最后一条,别的解压库可能留第一条 —— 同一份包在两边是两样东西。
 * 桌面装内容拓展之前先用这里核一遍:有同名记录 = 重名;目录读不通 = 核不了(整包不装)。
 *
 * 约定:这里回了名字清单,JSZip 3.10 从同一份字节读到的就是同样这些记录(同样的条数、顺序、名字);
 * 可能对不上的一律回 null(调用方当「核不了」,绝不当成「没有同名」)。读法从严:
 *  - 目录尾记录(EOCD)从文件末尾往前找(和 JSZip 一样从倒数第 4 个字节起):找到的那条要放得下 22 字节、注释长度正好到文件末尾;
 *    注释里另有一条也对得上的(两条都像真的)= null;
 *  - zip64(条数 / 大小 / 偏移是 0xFFFF / 0xFFFFFFFF,或目录尾前面有 zip64 定位记录)、分卷 = null;
 *  - 目录必须紧挨着目录尾(起点 + 大小 = 目录尾的位置);
 *  - 中央目录照 JSZip 的读法按签名一条条往下读,读到的条数、读完停下的位置都必须和目录尾写的一致;每条不许越过目录尾;
 *  - 每条:不加密;本地头要在、名字要和中央目录逐字节相同;名字要是合法 UTF-8;没标 UTF-8 时带 Unicode Path 附加字段的 = null;
 *    带「目录」属性却不以 / 结尾的 = null;名字为空或超过 NAME_MAX 字节 = null。
 * 判重按 JSZip 收进 files 的键:它会把路径里的 `.` / `..` / 空段规整掉,规整后撞上的也算同名。
 * 只读 Buffer,不抛错(抛了也在这里接住回 null)。
 */
const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const EOCD_SIZE = 22
const CEN_SIZE = 46
const LOC_SIZE = 30
const UNICODE_PATH_EXTRA = 0x7075
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800
const ATTR_DIRECTORY = 0x0010
/** 名字的字节上限。 */
export const NAME_MAX = 4096
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function rawZipNames(buf: Buffer): string[] | null {
  try { return readNames(buf) } catch { return null }
}

/** 附加字段里有没有这一种:照 JSZip 的走法一段段跳(它停在「剩下不到 5 字节」,这里多看一段,只会多判「有」)。 */
function hasExtra(buf: Buffer, from: number, len: number, id: number): boolean {
  const end = from + len
  for (let p = from; p + 4 <= end; p += 4 + buf.readUInt16LE(p + 2)) {
    if (buf.readUInt16LE(p) === id) return true
  }
  return false
}

function readNames(buf: Buffer): string[] | null {
  if (!Buffer.isBuffer(buf) || buf.length < EOCD_SIZE) return null
  const min = Math.max(0, buf.length - EOCD_SIZE - 0xffff)
  // 从后往前:第一条签名就是 JSZip 会用的那条;放不下一条目录尾 = JSZip 读它会出错,这里不收
  let eocd = -1
  for (let i = buf.length - 4; i >= min; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue
    if (eocd < 0) {
      if (i + EOCD_SIZE > buf.length) return null
      if (i + EOCD_SIZE + buf.readUInt16LE(i + 20) !== buf.length) return null
      eocd = i
    } else if (i + EOCD_SIZE + buf.readUInt16LE(i + 20) === buf.length) {
      return null // 前面还有一条也像真的:别的解压库可能用那条
    }
  }
  if (eocd < 0) return null
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG) return null
  const disk = buf.readUInt16LE(eocd + 4), cdDisk = buf.readUInt16LE(eocd + 6)
  const onDisk = buf.readUInt16LE(eocd + 8), count = buf.readUInt16LE(eocd + 10)
  const size = buf.readUInt32LE(eocd + 12), start = buf.readUInt32LE(eocd + 16)
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) return null // 分卷包不收
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) return null
  // 目录紧挨着目录尾:有空隙时 JSZip 从「目录尾 − 大小」读起,不是从这里写的起点
  if (start + size !== eocd) return null
  const names: string[] = []
  let off = start
  while (off + CEN_SIZE <= eocd && buf.readUInt32LE(off) === CEN_SIG) {
    const flags = buf.readUInt16LE(off + 8)
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32)
    const attrs = buf.readUInt32LE(off + 38), local = buf.readUInt32LE(off + 42)
    const next = off + CEN_SIZE + nameLen + extraLen + commentLen
    if (next > eocd || nameLen === 0 || nameLen > NAME_MAX || (flags & FLAG_ENCRYPTED)) return null
    const raw = buf.subarray(off + CEN_SIZE, off + CEN_SIZE + nameLen)
    if (!(flags & FLAG_UTF8) && hasExtra(buf, off + CEN_SIZE + nameLen, extraLen, UNICODE_PATH_EXTRA)) return null
    // JSZip 拿本地头里的名字:本地头要在目录前面、签名对、名字和这里逐字节一样
    if (local + LOC_SIZE + nameLen > start || buf.readUInt32LE(local) !== LOC_SIG || buf.readUInt16LE(local + 26) !== nameLen
      || !buf.subarray(local + LOC_SIZE, local + LOC_SIZE + nameLen).equals(raw)) return null
    let name: string
    try { name = UTF8.decode(raw) } catch { return null }
    if ((attrs & ATTR_DIRECTORY) && !name.endsWith('/')) return null
    names.push(name)
    off = next
    if (names.length > count) return null
  }
  return names.length === count && off === eocd ? names : null
}

/** JSZip 收进 files 用的键(照它的 utils.resolve:去掉 `.` 段和中间的空段,`..` 退一级)。 */
function jszipKey(name: string): string {
  const parts = name.split('/')
  const out: string[] = []
  parts.forEach((part, i) => {
    if (part === '.' || (part === '' && i !== 0 && i !== parts.length - 1)) return
    if (part === '..') out.pop()
    else out.push(part)
  })
  return out.join('/')
}

/** 中央目录里有没有同名的两条记录:'duplicate' = 有(哪几个名字在 `names`);'ok' = 没有;'unreadable' = 目录读不通(见上)。 */
export function zipRecordsCheck(buf: Buffer): { state: 'ok' } | { state: 'duplicate'; names: string[] } | { state: 'unreadable' } {
  const raw = rawZipNames(buf)
  if (!raw) return { state: 'unreadable' }
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const n of raw) { const k = jszipKey(n); if (seen.has(k)) dup.add(n); else seen.add(k) }
  return dup.size ? { state: 'duplicate', names: [...dup] } : { state: 'ok' }
}
