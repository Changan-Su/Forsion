/**
 * 内容拓展(插件拓展第 3 期 C7):桌面放进智库之前,把契约的整包检查在本机完整再做一遍。检查和拷贝读的是同一份:
 * 这里一次读包、一份条目清单,数字节时把要交给用户的那些文件的字节留下,拷贝只写这些字节。
 *
 * 契约正典:仓根 docs/ToBeImproved/插件二次拓展方案_2026-11-27/contract-addon-content.md;机读版副本在同目录
 * addonContent.contract.json(逐字相同,测试核它的 SHA-256,并核这里的常量和它一致)。服务端那份实现:server
 * microserver/market/services/addonContent.ts。这里比服务端从严的几处(都只会多拒,不会多收):
 *  - 桌面只认「过了」这一种结果。带代码、叠了两个、核不了、清单里根本没写 content、没过,一律整包不装。
 *  - 目录名只差大小写的(content/Deck/a.md 和 content/deck/b.md 在 macOS、Windows 上会并成一个文件夹,在 Linux 上是两个),
 *    同名的一个文件和一个文件夹,也算重名。
 *  - 落进这个智库会出问题的(Windows 保留名、整条路径太长)在拷之前另判(targetProblems)。
 * 只读 Buffer;解析的是不可信的包,哪里抛了都当核不了。
 */
import JSZip from 'jszip'
import { createHash } from 'crypto'
import { join } from 'path'
import { ENGINE_HALF_DIRS } from '../shared/amadeus/ipc'
import { rawZipNames, zipRecordsCheck } from './zipRaw'

/** 契约版本(机读版 `version`)。 */
export const CONTENT_CONTRACT_VERSION = 1
export const CONTENT_ROOT_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/
export const CONTENT_ROOT_MAX = 120
export const CONTENT_CODE_FIELDS = ['main', 'overlay', 'samples'] as const
export const CONTENT_CODE_FILE_NAMES = ['tangu-plugin.json'] as const
export const CONTENT_CODE_DIR_NAMES = ['tangu-plugins'] as const
/** 引擎半身的顶层目录 = Genesis 的引擎半身判定那一份(shared/amadeus/ipc.ts),契约跟随它。 */
export const CONTENT_ENGINE_HALF_DIRS: readonly string[] = ENGINE_HALF_DIRS
export const CONTENT_ALLOWED_EXTENSIONS = {
  text: ['md', 'markdown', 'txt', 'json', 'csv', 'tsv', 'yaml', 'yml', 'ics'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp'],
  audio: ['mp3', 'm4a', 'ogg', 'oga', 'wav', 'flac'],
} as const
export const CONTENT_ALLOWED_BARE_NAMES = ['license', 'copying', 'notice'] as const
export const CONTENT_JUNK_NAMES = ['.ds_store', 'thumbs.db', 'desktop.ini'] as const
export const CONTENT_JUNK_PREFIX = '._'
export const CONTENT_FORBIDDEN_SEGMENT_CHARS = '<>:"|?*'
export const CONTENT_LIMITS = {
  files: 500,
  fileBytes: 10 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
  pathLength: 200,
  depth: 8,
  listedProblems: 20,
} as const
/** 读包里清单的上限(同 checkMarketPackage)。 */
const MANIFEST_MAX = 1024 * 1024

const ALLOWED_EXT = new Set<string>(Object.values(CONTENT_ALLOWED_EXTENSIONS).flat())
const ALLOWED_BARE = new Set<string>(CONTENT_ALLOWED_BARE_NAMES)
const JUNK = new Set<string>(CONTENT_JUNK_NAMES)
const CODE_FILES = new Set<string>(CONTENT_CODE_FILE_NAMES)
const CODE_DIRS = new Set<string>(CONTENT_CODE_DIR_NAMES)
const ENGINE_DIRS = new Set<string>(CONTENT_ENGINE_HALF_DIRS)

/** 契约的 reason,外加桌面落盘前另判的两条:reserved = Windows 保留名;too_long_here = 放进这个智库后路径太长。 */
export type ContentReason = 'type' | 'path' | 'hidden' | 'link' | 'duplicate' | 'file_too_large' | 'root_invalid' | 'root_missing'
  | 'too_many_files' | 'too_large' | 'reserved' | 'too_long_here'
export interface ContentProblem { path: string; reason: ContentReason }
/** 交给用户的一个文件:`rel` = 去掉包根和 content.root 之后的路径(NFC、`/` 分隔);`bytes` = 检查时读到的那份字节。 */
export interface ContentFile { rel: string; bytes: Buffer; sha256: string }
/** 拒装的原因:code = 带代码(清单写了 main / overlay / samples,或包里有引擎那一半);two_bases = 叠了两个;
 *  not_content = 清单没写 content(或不是拓展、清单读不出);unverified = 核不了;invalid = 整包检查没过(见 problems)。 */
export type ContentRefusal = 'code' | 'two_bases' | 'not_content' | 'unverified' | 'invalid'
export type ContentPackage =
  | { ok: true; manifest: Record<string, unknown>; root: string; files: ContentFile[]; bytes: number }
  | { ok: false; refused: ContentRefusal; problems: ContentProblem[]; more: number }

/** 清单里的 `content`:没写(或 null)= 没声明;写了但 root 不合格 = root null。 */
export function contentDeclOf(manifest: unknown): { declared: false } | { declared: true; root: string | null } {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !Object.hasOwn(manifest, 'content')) return { declared: false }
  const c = (manifest as { content?: unknown }).content
  if (c === null || c === undefined) return { declared: false }
  const raw = c && typeof c === 'object' && !Array.isArray(c) ? (c as { root?: unknown }).root : undefined
  const root = typeof raw === 'string' ? raw : null
  return { declared: true, root: root && root.length <= CONTENT_ROOT_MAX && CONTENT_ROOT_PATTERN.test(root) ? root : null }
}
/** 清单 `extends` 写了几项(一个对象 = 1;数组 = 长度;别的 = 0)。 */
export function extendsCount(manifest: unknown): number {
  const e = (manifest as { extends?: unknown } | null)?.extends
  return Array.isArray(e) ? e.length : e && typeof e === 'object' ? 1 : 0
}
/** 清单层面「带代码」:写了 main / overlay / samples(值不是 null)。 */
export function manifestDeclaresCode(manifest: unknown): boolean {
  if (!manifest || typeof manifest !== 'object') return false
  const m = manifest as Record<string, unknown>
  return CONTENT_CODE_FIELDS.some((k) => Object.hasOwn(m, k) && m[k] !== null && m[k] !== undefined)
}
/** 只看清单能定的那部分(同服务端 contentIntent):不是写了 content 的拓展 = null。 */
export function contentIntent(manifest: unknown): { kind: 'ignored'; reason: 'code' | 'two_bases' } | { kind: 'invalid' } | { kind: 'candidate'; root: string } | null {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null
  const e = (manifest as { extends?: unknown }).extends
  if (e === undefined || e === null) return null
  const decl = contentDeclOf(manifest)
  if (!decl.declared) return null
  if (extendsCount(manifest) >= 2) return { kind: 'ignored', reason: 'two_bases' }
  if (manifestDeclaresCode(manifest)) return { kind: 'ignored', reason: 'code' }
  if (!decl.root) return { kind: 'invalid' }
  return { kind: 'candidate', root: decl.root }
}

const lowerBase = (segs: readonly string[]): string => segs[segs.length - 1].toLowerCase()
const isJunk = (segs: readonly string[]): boolean => { const b = lowerBase(segs); return JUNK.has(b) || b.startsWith(CONTENT_JUNK_PREFIX) }
/** 扩展名(最后一个 `.` 之后,小写);没有扩展名 = ''。 */
const extOf = (name: string): string => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : '' }
const typeAllowed = (name: string): boolean => { const ext = extOf(name); return ext ? ALLOWED_EXT.has(ext) : ALLOWED_BARE.has(name.toLowerCase()) }
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export interface ContentEntry<T> { name: string; original?: string; link?: boolean; ref: T }
export interface CheckedEntries<T> {
  problems: ContentProblem[]
  files: Array<{ segs: string[]; path: string; ref: T }>
  /** `files` 里落在 content.root 下面的那些(下标)。 */
  content: Set<number>
  /** 包根(最浅的 manifest.json 所在目录,NFC 的段)。 */
  rootDir: string[]
}

/**
 * 折叠大小写:NFC,小写、大写、再小写 —— ς / σ、ß / ẞ / ss 这类只小写或只大写认不出的也并到一起(只会多拒,不会多收)。
 */
export const foldCase = (raw: string): string => raw.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC')

/**
 * 整包的名字 / 类型 / 路径 / 链接 / 个数检查(不解压),同服务端 checkEntries,另加(本机从严):
 *  - 同一层目录的两种写法(只差大小写,或只差 Unicode 的组合方式)= 重名:拷出来是一个文件夹还是两个,看落到哪个文件系统;
 *  - 显式的目录条目(`dirNames`,zip 里以 `/` 结尾的那些)也过路径检查,也进撞名表:`a.md` 和 `a.md/` 同时在 = 重名。
 * 回 null = 认不准包根(没有 / 不止一份最浅的 manifest.json):调用方当核不了。
 */
export function checkEntries<T>(entries: ReadonlyArray<ContentEntry<T>>, root: string, dirNames: readonly string[] = []): CheckedEntries<T> | null {
  const problems: ContentProblem[] = []
  const files: Array<{ segs: string[]; path: string; ref: T }> = []
  const seen = new Set<string>()
  const folded = new Set<string>() // 收下的文件,折叠大小写后的全路径
  const dirs = new Map<string, string>() // 每一层目录:折叠大小写后 → 第一次见到的原样(不 NFC)
  const dirKey = foldCase
  const dirFits = (raw: string): boolean => { const had = dirs.get(dirKey(raw)); return had === undefined || had === raw }
  const prefixesOf = (segs: readonly string[]): string[] => segs.map((_, i) => segs.slice(0, i + 1).join('/'))
  for (const d of dirNames) {
    const raw = d.replace(/\\/g, '/')
    const shown = d.slice(0, 300)
    if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) { problems.push({ path: shown, reason: 'path' }); continue }
    const segs = raw.split('/').filter((s) => s && s !== '.')
    if (!segs.length || segs.includes('..')) { problems.push({ path: shown, reason: 'path' }); continue }
    const prefixes = prefixesOf(segs)
    if (prefixes.some((p) => !dirFits(p))) { problems.push({ path: shown, reason: 'duplicate' }); continue }
    for (const p of prefixes) if (!dirs.has(dirKey(p))) dirs.set(dirKey(p), p)
  }
  for (const e of entries) {
    const raw = (e.original ?? e.name).replace(/\\/g, '/')
    const shown = (e.original ?? e.name).slice(0, 300)
    if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) { problems.push({ path: shown, reason: 'path' }); continue }
    const rawSegs = raw.split('/').filter((s) => s && s !== '.')
    if (!rawSegs.length || rawSegs.includes('..')) { problems.push({ path: shown, reason: 'path' }); continue }
    const segs = e.name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.')
    if (!segs.length || segs.includes('..')) { problems.push({ path: shown, reason: 'path' }); continue }
    const path = segs.join('/').normalize('NFC')
    // 链接先查(杂项名字的链接也拒),杂项再跳过
    if (e.link) { problems.push({ path, reason: 'link' }); continue }
    if (isJunk(segs)) continue
    if (segs.some((s) => s.startsWith('.'))) { problems.push({ path, reason: 'hidden' }); continue }
    if (segs.some((s) => CONTROL.test(s) || [...CONTENT_FORBIDDEN_SEGMENT_CHARS].some((ch) => s.includes(ch)) || /[ .]$/.test(s))
      || path.length > CONTENT_LIMITS.pathLength || segs.length > CONTENT_LIMITS.depth) { problems.push({ path, reason: 'path' }); continue }
    if (!typeAllowed(segs[segs.length - 1])) { problems.push({ path, reason: 'type' }); continue }
    const lower = dirKey(path)
    const nsegs = path.split('/')
    const prefixes = prefixesOf(segs.slice(0, -1)) // 原样(不 NFC):写法不同的同一层目录要认出来
    // 重名:同一个路径(NFC);只差大小写;它所在的哪一层目录和已有的写法不同;一个文件和一个文件夹同名(两个方向)
    const clash = seen.has(path) || folded.has(lower) || dirs.has(lower)
      || prefixes.some((p) => !dirFits(p) || folded.has(dirKey(p)))
    if (clash) { problems.push({ path, reason: 'duplicate' }); continue }
    seen.add(path); folded.add(lower)
    for (const p of prefixes) if (!dirs.has(dirKey(p))) dirs.set(dirKey(p), p)
    files.push({ segs: nsegs, path, ref: e.ref })
  }
  if (files.length > CONTENT_LIMITS.files) problems.push({ path: '', reason: 'too_many_files' })
  // 包根 = 最浅的 manifest.json 所在目录(同摘要契约);认不准就查不了
  let depth = Infinity
  let roots: string[][] = []
  for (const f of files) {
    if (lowerBase(f.segs) !== 'manifest.json') continue
    if (f.segs.length < depth) { depth = f.segs.length; roots = [f.segs.slice(0, -1)] } else if (f.segs.length === depth) roots.push(f.segs.slice(0, -1))
  }
  if (roots.length !== 1) return problems.length ? { problems, files, content: new Set(), rootDir: [] } : null
  const dir = [...roots[0], ...root.split('/')]
  const content = new Set<number>()
  files.forEach((f, i) => { if (f.segs.length > dir.length && dir.every((s, j) => f.segs[j] === s)) content.add(i) })
  if (!content.size) problems.push({ path: root, reason: 'root_missing' })
  return { problems, files, content, rootDir: roots[0] }
}

/**
 * 包里有没有引擎那一半(同服务端 packageHasEngineHalf,两条任一条成立就算):
 *  ① Genesis 的口径:包根下第一层是 tangu-plugins / skills / agents(不分大小写)—— 下面有文件、有这个目录条目,
 *     或者就是一个这样命名的文件。包根从严地都算一遍:每个放着 manifest.json 的目录、zip 的顶层,以及没有 manifest.json
 *     时唯一的那个顶层目录。
 *  ② 从严的老规矩:任何一层名为 tangu-plugins 的目录、任何名为 tangu-plugin.json 的文件。
 */
export function packageHasEngineHalf(names: Iterable<string>, dirs: Iterable<string> = []): boolean {
  const split = (n: string): string[] => n.replace(/\\/g, '/').split('/').filter(Boolean)
  const fileSegs = [...names].map(split).filter((s) => s.length)
  const dirSegs = [...dirs].map(split).filter((s) => s.length)
  for (const segs of fileSegs) {
    if (CODE_FILES.has(segs[segs.length - 1].toLowerCase()) || segs.slice(0, -1).some((x) => CODE_DIRS.has(x.toLowerCase()))) return true
  }
  for (const segs of dirSegs) if (segs.some((x) => CODE_DIRS.has(x.toLowerCase()))) return true
  const norm = (segs: string[]): string[] => segs.filter((s) => s !== '.')
  const files = fileSegs.map(norm).filter((s) => s.length)
  const folders = dirSegs.map(norm).filter((s) => s.length)
  const roots: string[][] = [[]]
  for (const segs of files) if (segs[segs.length - 1].toLowerCase() === 'manifest.json') roots.push(segs.slice(0, -1))
  if (roots.length === 1 && files.length && files.every((s) => s.length > 1) && new Set(files.map((s) => s[0])).size === 1) roots.push([files[0][0]])
  const under = (segs: string[], r: string[]): boolean => segs.length > r.length && r.every((s, i) => segs[i] === s)
    && ENGINE_DIRS.has(segs[r.length].toLowerCase())
  return roots.some((r) => files.some((segs) => under(segs, r)) || folders.some((segs) => under(segs, r)))
}

/**
 * 一个 zip 条目边解压边数字节,超过 `limit` 就停;`keep` = 把字节留下(要交给用户的文件)。回 { n, bytes } / 'over' / null(读不出)。
 * 只用 jszip 公开的 ZipObject#internalStream(同服务端 streamCount)。
 */
interface ZipStream { on(ev: string, fn: (x: Uint8Array) => void): unknown; pause(): unknown; resume(): unknown }
function streamRead(file: JSZip.JSZipObject, limit: number, keep: boolean): Promise<{ n: number; bytes: Buffer | null } | 'over' | null> {
  return new Promise((resolve) => {
    let n = 0
    let done = false
    const chunks: Buffer[] = []
    const finish = (v: { n: number; bytes: Buffer | null } | 'over' | null): void => { if (!done) { done = true; resolve(v) } }
    const open = (file as unknown as { internalStream?: (t: string) => unknown })?.internalStream
    if (typeof open !== 'function') { finish(null); return }
    let raw: unknown
    try { raw = open.call(file, 'uint8array') } catch { finish(null); return }
    const stream = raw as ZipStream | null
    if (!stream || typeof stream.on !== 'function' || typeof stream.resume !== 'function' || typeof stream.pause !== 'function') { finish(null); return }
    stream.on('data', (chunk: Uint8Array) => {
      if (done) return
      n += chunk.length
      if (n > limit) { stream.pause(); finish('over'); return }
      if (keep) chunks.push(Buffer.from(chunk))
    })
    stream.on('error', () => finish(null))
    stream.on('end', () => finish({ n, bytes: keep ? Buffer.concat(chunks) : null }))
    stream.resume()
  })
}

const refuse = (refused: ContentRefusal, problems: ContentProblem[] = []): ContentPackage => ({
  ok: false, refused, problems: problems.slice(0, CONTENT_LIMITS.listedProblems), more: Math.max(problems.length - CONTENT_LIMITS.listedProblems, 0),
})

/** 读一份内容拓展的包:过了 = 要交给用户的文件(连同检查时读到的字节);其余一律拒装,说清是哪一种。 */
export async function readContentPackage(buf: Buffer): Promise<ContentPackage> {
  try { return await readPackage(buf) } catch { return refuse('unverified') }
}

async function readPackage(buf: Buffer): Promise<ContentPackage> {
  let zip: JSZip
  try { zip = await JSZip.loadAsync(buf) } catch { return refuse('unverified') }
  const entries: Array<ContentEntry<JSZip.JSZipObject>> = []
  const dirs: string[] = []
  zip.forEach((name: string, file: JSZip.JSZipObject) => {
    const mode = typeof file.unixPermissions === 'number' ? file.unixPermissions : 0
    const link = (mode & 0o170000) === 0o120000
    if (file.dir && !link) { dirs.push(name); return }
    entries.push({ name, original: (file as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? name, link, ref: file })
  })
  // 清单:最浅的那份 manifest.json(和下面认包根同一条规则);不止一份 = 认不准
  const segsOf = (n: string): string[] => n.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.')
  const manifests = entries.filter((e) => !e.link && segsOf(e.name).length && lowerBase(segsOf(e.name)) === 'manifest.json')
  const shallow = Math.min(...manifests.map((e) => segsOf(e.name).length))
  const top = manifests.filter((e) => segsOf(e.name).length === shallow)
  if (top.length !== 1) return refuse(manifests.length ? 'unverified' : 'not_content')
  const read = await streamRead(top[0].ref, MANIFEST_MAX, true)
  if (!read || read === 'over' || !read.bytes) return refuse('unverified')
  let manifest: unknown
  try { manifest = JSON.parse(read.bytes.toString('utf8')) } catch { return refuse('not_content') }
  const intent = contentIntent(manifest)
  if (!intent) return refuse('not_content')
  if (intent.kind === 'ignored') return refuse(intent.reason)
  if (packageHasEngineHalf(entries.map((e) => e.name), dirs)) return refuse('code')
  if (intent.kind === 'invalid') return refuse('invalid', [{ path: '', reason: 'root_invalid' }])
  // JSZip 对同名的几条记录只留最后一条:先数中央目录里的原始记录,同名的照「重名」拒;目录读不通 = 核不了
  const records = zipRecordsCheck(buf)
  if (records.state === 'unreadable') return refuse('unverified')
  if (records.state === 'duplicate') return refuse('invalid', records.names.map((n) => ({ path: n.slice(0, 300), reason: 'duplicate' as const })))
  // 目录条目照中央目录里的原名查(JSZip 给目录条目的键已经把 `..` 退掉了,也不留原名)
  const rawDirs = (rawZipNames(buf) ?? []).filter((n) => n.endsWith('/'))
  const checked = checkEntries(entries, intent.root, rawDirs)
  if (!checked) return refuse('unverified')
  if (checked.problems.length) return refuse('invalid', checked.problems)
  // 读的那份清单要正好在检查认的包根上(否则说的不是同一个包)
  if (checked.rootDir.join('/') !== segsOf(top[0].name).slice(0, -1).join('/').normalize('NFC')) return refuse('unverified')
  // 名字都过了才解压数字节:每个文件最多 fileBytes,累计超过 totalBytes 就停;要交给用户的文件留下字节
  const strip = checked.rootDir.length + intent.root.split('/').length
  const files: ContentFile[] = []
  const problems: ContentProblem[] = []
  let total = 0
  let given = 0
  for (const [i, f] of checked.files.entries()) {
    const keep = checked.content.has(i)
    const r = await streamRead(f.ref, CONTENT_LIMITS.fileBytes, keep)
    if (r === null) return refuse('unverified')
    if (r === 'over') { problems.push({ path: f.path, reason: 'file_too_large' }); total += CONTENT_LIMITS.fileBytes } else {
      total += r.n
      if (keep && r.bytes) { files.push({ rel: f.segs.slice(strip).join('/'), bytes: r.bytes, sha256: createHash('sha256').update(r.bytes).digest('hex') }); given += r.n }
    }
    if (total > CONTENT_LIMITS.totalBytes) { problems.push({ path: '', reason: 'too_large' }); break }
  }
  if (problems.length) return refuse('invalid', problems)
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return { ok: true, manifest: manifest as Record<string, unknown>, root: intent.root, files, bytes: given }
}

/** Windows 的保留设备名(不分大小写,带不带扩展名都算):放进智库后在 Windows 上建不出来,同步过去也落不了盘。 */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i
/** 一段名字的字节上限(各家文件系统都是 255)。 */
const SEGMENT_BYTES = 255

/**
 * 拷之前另判:这些文件放进 `<vault>/<folder>/` 以后会不会出问题。Windows 保留名一律拒(智库会同步到别的设备);
 * 路径长度按这台的系统判(Windows:整条路径 259 个字符;别的:1023 字节),每一段不超过 255 字节。
 */
export function targetProblems(rels: readonly string[], target: { vaultRoot: string; folder: string; platform?: NodeJS.Platform; leafExtra?: number }): ContentProblem[] {
  const platform = target.platform ?? process.platform
  const out: ContentProblem[] = []
  const folderSegs = target.folder.split('/').filter(Boolean)
  // 目标文件夹自己的每一段也不许是保留名(自定义的工作文件夹可以是任何名字)
  if (folderSegs.some((s) => RESERVED.test(s))) return [{ path: target.folder, reason: 'reserved' }]
  // 长度按最长的那条算:`leafExtra` = 暂存目录比目标的最后一段长出来的字数(先写进暂存目录,再改名)
  const lenSegs = target.leafExtra && folderSegs.length ? [...folderSegs.slice(0, -1), `${folderSegs[folderSegs.length - 1]}${'x'.repeat(target.leafExtra)}`] : folderSegs
  for (const rel of rels) {
    const segs = rel.split('/')
    if (segs.some((s) => RESERVED.test(s))) { out.push({ path: rel, reason: 'reserved' }); continue }
    const abs = join(target.vaultRoot, ...lenSegs, ...segs)
    const tooLong = platform === 'win32' ? abs.length > 259 : Buffer.byteLength(abs) > 1023
    if (tooLong || [...lenSegs, ...segs].some((s) => Buffer.byteLength(s) > SEGMENT_BYTES)) out.push({ path: rel, reason: 'too_long_here' })
  }
  return out
}
