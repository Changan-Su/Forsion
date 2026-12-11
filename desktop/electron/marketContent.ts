/**
 * 内容拓展放进智库 / 从智库退掉(插件拓展第 3 期 C7)。文件只在用户在这台、这个智库里点了才动:
 *  - 放进去:整包成功或什么都没发生。先写进目标旁边的暂存目录,写完一次改名成目标;中途失败把暂存目录删干净。
 *    目标已经在了绝不覆盖(拒),每个文件也是「只建新的」(wx)。
 *    暂存目录的名字两头都躲开:点开头(宿主的文件树、插件的 listFiles 不列),`.tmp-<数>-<数>-<数>` 结尾(Extend 智库同步的
 *    isIgnoredName 认这个尾巴,半截的包不会被同步上传)。
 *  - 退掉:按装的时候记下的每个文件的摘要比,没改过的一个个进这个智库的回收站(可恢复,不硬删;核对和挪走在同一把路径写锁里),
 *    改过的、读不出的、路上有链接的留下;没有安装记录 = 一个文件都不动。不整文件夹挪(核完到挪之间放进来的文件不会被一起带走)。
 *  - 记录先写(放之前,预写),改名失败再撤;同一个文件夹(或它里面)的旧记录在放的时候作废:那里刚才还是空的,旧记录说的早不在了。
 * 安装记录在本机(不进智库、不跟同步走):`<Forsion home>/.market-content/installs.json`,按「智库(realpath)+ 商店条目」记
 * 哪个文件夹、哪一版、装时每个文件的 sha256 与大小;另记「这一版不再提示」。记录读不出 = 不知道:不写回、不删任何文件。
 * 纯 fs + 注入的回收站,不 import electron,便于单测。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomInt } from 'node:crypto'
import { foldCase, targetProblems, type ContentFile, type ContentProblem } from './addonContent'
import { renameAtomic } from './amadeus/fs/renameAtomic'
import { createSerialQueue, writePrivateJson } from './configWrite'

export interface ContentRecordFile { path: string; sha256: string; bytes: number }
export interface ContentRecord {
  /** 智库根(realpath)。 */
  vault: string
  itemId: string
  /** 放在智库里的哪个文件夹(相对智库根,`/` 分隔)。 */
  folder: string
  version: string | null
  installedAt: number
  files: ContentRecordFile[]
  /** 预写的记录:改名成功前一直带着。带着它的记录不算放过(崩在改名前后都不会把别处来的一份当成自己放的去删)。 */
  pending?: true
}
interface LedgerData { v: 1; records: unknown[]; dismissed: unknown[] }

/** 暂存目录的名字:点开头 + Extend 同步跳过的 `.tmp-<数>-<数>-<数>` 尾巴。 */
export const stagingName = (target: string): string => `.${path.basename(target)}.tmp-${process.pid}-${Date.now()}-${randomInt(1_000_000_000)}`
/** Extend 智库同步跳过的临时名(Forsion-Extend src/core/amadeus/syncPaths.ts isIgnoredName 的那一条)。 */
export const SYNC_IGNORED_TMP = /\.tmp-\d+-\d+-\d+$/
/** 暂存目录最长的样子(拷之前按它判路径长度:暂存路径比目标长)。 */
const STAGING_EXTRA = '.'.length + '.tmp-'.length + 10 + 1 + 13 + 1 + 9

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
/** 记录里的相对路径:没有空段、`.`、`..`、反斜杠、绝对路径、NUL。 */
const safeRel = (p: unknown): boolean => typeof p === 'string' && !!p && !p.includes('\\') && !p.includes('\0') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p)
  && p.split('/').every((x) => x && x !== '.' && x !== '..')
const isRecord = (x: unknown): x is ContentRecord => {
  const r = x as ContentRecord
  return !!r && typeof r === 'object' && typeof r.vault === 'string' && typeof r.itemId === 'string' && typeof r.folder === 'string' && safeFolder(r.folder) === r.folder
    && (r.version === null || typeof r.version === 'string') && typeof r.installedAt === 'number' && Array.isArray(r.files) && r.files.length > 0
    && (r.pending === undefined || r.pending === true)
    && r.files.every((f) => f && safeRel(f.path) && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes >= 0)
}
/** 记录里说的是这个智库、这个条目,但别的说不清:这个条目在这个智库里当「不知道」(不放、不删)。 */
const claimsItem = (x: unknown, vault: string): string | null => {
  const r = x as { vault?: unknown; itemId?: unknown }
  return !!r && typeof r === 'object' && r.vault === vault && typeof r.itemId === 'string' && !isRecord(x) ? r.itemId : null
}
/** 记录与记录同一份:智库、条目、文件夹、装的时刻都一样。 */
export const sameRecord = (x: unknown, r: ContentRecord): boolean => { const y = x as ContentRecord; return !!y && y.vault === r.vault && y.itemId === r.itemId && y.folder === r.folder && y.installedAt === r.installedAt }
/** `folder` 就是 `target`,或在它里面。 */
export const folderWithin = (folder: string, target: string): boolean => folder === target || folder.startsWith(`${target}/`)
/**
 * 要往 `target` 里放新的一份了(那里刚才还是空的):这个智库里说那儿有东西的旧记录都作废 —— 记录的文件夹就是它或在它里面的,
 * 整条作废;文件夹在它外面一层层包着它的,只摘掉落在它里面的那些文件(那些文件早不在了,不能让旧记录去认新放的这一份)。
 */
export function voidUnder(records: readonly unknown[], vault: string, target: string): unknown[] {
  const out: unknown[] = []
  for (const x of records) {
    const r = x as ContentRecord
    if (!isRecord(x) || r.vault !== vault) { out.push(x); continue }
    // 按折叠大小写比:只差大小写的两种写法在多数系统上是同一个文件夹(多作废只会少删)
    const t = foldCase(target), folder = foldCase(r.folder)
    if (folderWithin(folder, t)) continue
    if (!folderWithin(t, folder)) { out.push(x); continue }
    const files = r.files.filter((f) => !folderWithin(foldCase(`${r.folder}/${f.path}`), t))
    if (files.length) out.push({ ...r, files })
  }
  return out
}
const isDismissed = (x: unknown): x is { vault: string; itemId: string; version: string } => {
  const d = x as { vault?: unknown; itemId?: unknown; version?: unknown }
  return !!d && typeof d.vault === 'string' && typeof d.itemId === 'string' && typeof d.version === 'string'
}

/** 智库里的一个文件夹(相对路径):不许空段、`.`、`..`、点开头的段(那是隐藏 / 回收站)、反斜杠、绝对路径;最长 200。 */
export function safeFolder(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().replace(/^\/+|\/+$/g, '')
  if (!s || s.length > 200 || s.includes('\\') || s.includes('\0') || /^[A-Za-z]:/.test(s)) return null
  const segs = s.split('/')
  return segs.every((x) => x && x === x.trim() && !x.startsWith('.') && !/[<>:"|?*\u0000-\u001f]/.test(x) && !/[ .]$/.test(x)) ? segs.join('/') : null
}

export class ContentError extends Error {
  constructor(readonly code: 'no-vault' | 'bad-folder' | 'exists' | 'outside' | 'invalid' | 'ledger-unreadable' | 'unreadable' | 'vault-changed', readonly problems: ContentProblem[] = []) { super(`content: ${code}`) }
}

/** 本机的安装记录(一个文件,串行读改写)。读不出(不是「不存在」)= 不知道:读的人当不知道,写的人不写。 */
export function createContentLedger(file: string) {
  const queue = createSerialQueue()
  async function load(): Promise<{ ok: true; data: LedgerData } | { ok: false }> {
    let text: string
    try { text = await fs.readFile(file, 'utf8') } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? { ok: true, data: { v: 1, records: [], dismissed: [] } } : { ok: false }
    }
    try {
      const j = JSON.parse(text) as Partial<LedgerData>
      if (!j || typeof j !== 'object' || j.v !== 1 || !Array.isArray(j.records) || !Array.isArray(j.dismissed)) return { ok: false }
      return { ok: true, data: { v: 1, records: j.records, dismissed: j.dismissed } }
    } catch { return { ok: false } }
  }
  return {
    /** 这个智库里的记录;null = 记录读不出(不知道)。`unclear` = 这个智库里记录坏了的条目(当不知道)。 */
    async read(vault: string): Promise<{ records: ContentRecord[]; dismissed: Array<{ itemId: string; version: string }>; unclear: Set<string> } | null> {
      const r = await load()
      if (!r.ok) return null
      return {
        records: r.data.records.filter(isRecord).filter((x) => x.vault === vault && !x.pending),
        dismissed: r.data.dismissed.filter(isDismissed).filter((x) => x.vault === vault).map(({ itemId, version }) => ({ itemId, version })),
        unclear: new Set(r.data.records.map((x) => claimsItem(x, vault)).filter((x): x is string => !!x)),
      }
    },
    /** 读改写一次(串行)。读不出就抛,绝不拿空的写回去;认不出的条目原样留着。 */
    update(fn: (data: { records: unknown[]; dismissed: unknown[] }) => void): Promise<void> {
      return queue(async () => {
        const r = await load()
        if (!r.ok) throw new ContentError('ledger-unreadable')
        fn(r.data)
        await writePrivateJson(file, r.data)
      })
    },
    /** 记录在不在、读不读得出(放进去之前先确认,读不出就不放:放了也记不下,以后退不掉)。 */
    async readable(): Promise<boolean> { return (await load()).ok },
  }
}
export type ContentLedger = ReturnType<typeof createContentLedger>

/** 智库根的 realpath;读不出 = 没有可用的智库。 */
export async function vaultRealRoot(root: string | null): Promise<string | null> {
  if (!root) return null
  try { return await fs.realpath(root) } catch { return null }
}

const inside = (root: string, p: string): boolean => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
/** 文件夹在智库里的绝对路径;已经在的那几层父目录 realpath 之后也必须还在智库里(不跟着链接写到库外)。 */
async function resolveInVault(root: string, folder: string): Promise<string> {
  const abs = path.join(root, ...folder.split('/'))
  if (!inside(root, abs) || abs === root) throw new ContentError('outside')
  let probe = path.dirname(abs)
  for (;;) {
    const real = await fs.realpath(probe).catch((e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' ? null : Promise.reject(new ContentError('unreadable'))))
    // 已经在的那一层必须就是它自己:路上有链接(哪怕指回智库里)就不放 —— 记下的路径以后退订时也会因为对不上而退不掉
    if (real !== null) { if (real !== probe) throw new ContentError(inside(root, real) ? 'bad-folder' : 'outside'); break }
    const up = path.dirname(probe)
    if (up === probe) throw new ContentError('outside')
    probe = up
  }
  return abs
}

/** 文件夹在不在:'present'(是个文件夹)/ 'absent' / 'unknown'(读不出,或那里是个文件、链接之类的别的东西)。 */
export async function folderState(root: string, folder: string): Promise<'present' | 'absent' | 'unknown'> {
  try { return (await fs.lstat(path.join(root, ...folder.split('/')))).isDirectory() ? 'present' : 'unknown' } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'unknown' }
}

/** 拷之前另判(Windows 保留名:文件和目标文件夹的每一段;路径长度,含暂存目录比目标长出来的那一截)。 */
export function placeProblems(root: string, folder: string, rels: readonly string[], platform: NodeJS.Platform = process.platform): ContentProblem[] {
  return targetProblems(rels, { vaultRoot: root, folder, platform, leafExtra: STAGING_EXTRA })
}

export interface PlaceIo {
  /** 每写一个文件之前调一次(第几个,从 0 数);抛错 = 中途失败(单测与台架用)。 */
  beforeWrite?: (i: number) => void
  /** 暂存目录建好后告诉调用方它叫什么(台架核名字)。 */
  onStaging?: (dir: string) => void
  /** 改名之前:先把安装记录写下(预写)。抛错 = 不放。 */
  commit?: () => Promise<void>
  /** 记录已写、改名失败:把记录撤掉。 */
  rollback?: () => Promise<void>
}

/**
 * 把检查过的文件放进 `<root>/<folder>/`:整份成功或什么都没发生。目标已经在了 = 'exists',一个字节不写。
 * 返回写下的文件数。`root` 必须是 realpath。
 */
export async function placeContent(root: string, folder: string, files: readonly ContentFile[], io: PlaceIo = {}): Promise<number> {
  const target = await resolveInVault(root, folder)
  const problems = placeProblems(root, folder, files.map((f) => f.rel))
  if (problems.length) throw new ContentError('invalid', problems)
  const before = await folderState(root, folder)
  if (before !== 'absent') throw new ContentError(before === 'present' ? 'exists' : 'unreadable')
  const parent = path.dirname(target)
  // 这次新建的上级目录(`Plugins/` 之类):失败时只收这几层,而且只收空的
  const firstMade = await fs.mkdir(parent, { recursive: true })
  const undoParents = async (): Promise<void> => {
    if (!firstMade) return
    for (let d = parent; inside(firstMade, d); d = path.dirname(d)) { if (await fs.rmdir(d).then(() => false, () => true)) break }
  }
  if ((await fs.realpath(parent).catch(() => '')) !== parent) { await undoParents(); throw new ContentError('outside') }
  const staging = path.join(parent, stagingName(target))
  try { await fs.mkdir(staging) } catch (e) { await undoParents(); throw e }
  io.onStaging?.(staging)
  let committed = false
  try {
    for (const [i, f] of files.entries()) {
      io.beforeWrite?.(i)
      const out = path.join(staging, ...f.rel.split('/'))
      if (!inside(staging, out) || out === staging) throw new ContentError('outside')
      await fs.mkdir(path.dirname(out), { recursive: true })
      await fs.writeFile(out, f.bytes, { flag: 'wx' })
    }
    // 改名前再看一眼:这段时间里有人(同步、用户)建了同名的文件夹,就不放
    if ((await folderState(root, folder)) !== 'absent') throw new ContentError('exists')
    await io.commit?.()
    committed = true
    await renameAtomic(staging, target)
    return files.length
  } catch (e) {
    if (committed) await io.rollback?.().catch(() => {})
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    await undoParents()
    throw e
  }
}

export interface RemovalPlan {
  folder: string
  /** 装的时候放进去、现在还一模一样的(要进回收站的)。 */
  unchanged: string[]
  /** 改过的(内容变了,或者换成了别的东西):留下。 */
  modified: string[]
  /** 已经不在了的。 */
  missing: string[]
  /** 读不出的:当改过的留下。 */
  unknown: string[]
  /** 文件夹里装的时候没有的文件个数;-1 = 数不清(那就不整文件夹挪走)。 */
  extra: number
}

/** 退之前看一眼:按记录逐个核摘要。只读。`root` 必须是 realpath。路上有链接(文件夹本身、它里面哪一层、文件)= 读不出,留下。 */
export async function planRemoval(root: string, record: ContentRecord): Promise<RemovalPlan> {
  const plan: RemovalPlan = { folder: record.folder, unchanged: [], modified: [], missing: [], unknown: [], extra: 0 }
  const base = path.join(root, ...record.folder.split('/'))
  const known = new Set<string>(record.files.map((f) => f.path))
  // 文件夹走到的地方必须就是它自己(哪一层被换成链接 = 不跟着去别处挪东西)
  const real = await fs.realpath(base).catch((e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' ? 'gone' as const : null))
  if (real === 'gone') { plan.missing.push(...known); return plan }
  if (real !== base) { plan.unknown.push(...known); plan.extra = -1; return plan }
  for (const f of record.files) {
    const abs = path.join(base, ...f.path.split('/'))
    if (!inside(base, abs) || abs === base) { plan.unknown.push(f.path); continue }
    let st
    try { st = await fs.lstat(abs) } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') plan.missing.push(f.path); else plan.unknown.push(f.path)
      continue
    }
    if (!st.isFile()) { plan.modified.push(f.path); continue }
    if ((await fs.realpath(abs).catch(() => null)) !== abs) { plan.unknown.push(f.path); continue }
    try { (sha256(await fs.readFile(abs)) === f.sha256 ? plan.unchanged : plan.modified).push(f.path) } catch { plan.unknown.push(f.path) }
  }
  // 装的时候没有的(用户自己放进去的、原插件写的):数一数,有就不整文件夹挪走
  try {
    const walk = async (dir: string, rel: string): Promise<void> => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) await walk(path.join(dir, e.name), r)
        else if (!known.has(r)) plan.extra++
      }
    }
    await walk(base, '')
  } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') plan.extra = -1 }
  return plan
}

/** 有条件地进回收站:每个文件还是这个摘要才挪(核对和挪走由实现放在同一把路径写锁里);回每个挪没挪。 */
export type TrashIfSame = (items: Array<{ rel: string; sha256: string }>) => Promise<boolean[]>

/**
 * 退掉一份:动手前再核一遍(确认框之后文件可能又变了),没改过的一个个进回收站(挪的那一刻再核一次),挪完把装的时候
 * 建的、现在空了的文件夹收掉(只 rmdir,不空就留着)。`trash` = 智库回收站。
 */
export async function removeContent(root: string, record: ContentRecord, trash: TrashIfSame): Promise<{ trashed: number; kept: number; missing: number }> {
  const plan = await planRemoval(root, record)
  const want = new Map(record.files.map((f) => [f.path, f.sha256]))
  const moved = plan.unchanged.length ? await trash(plan.unchanged.map((p) => ({ rel: `${record.folder}/${p}`, sha256: want.get(p)! }))) : []
  const trashed = moved.filter(Boolean).length
  const kept = plan.modified.length + plan.unknown.length + (plan.unchanged.length - trashed)
  // 装的时候建的文件夹(记录里文件的各层,加上文件夹本身),从最深的往上;链接不碰(rmdir 不跟链接)
  const dirs = new Set<string>()
  for (const p of record.files.map((f) => f.path)) { const segs = p.split('/'); for (let i = segs.length - 1; i > 0; i--) dirs.add(segs.slice(0, i).join('/')) }
  const base = path.join(root, ...record.folder.split('/'))
  const rmdirOwn = async (abs: string): Promise<void> => { if ((await fs.realpath(abs).catch(() => null)) === abs) await fs.rmdir(abs).catch(() => {}) }
  if (plan.extra !== -1) {
    for (const d of [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)) await rmdirOwn(path.join(base, ...d.split('/')))
    await rmdirOwn(base)
  }
  return { trashed, kept, missing: plan.missing.length }
}

/** 另存新版的文件夹:`<原文件夹> (v<版本>)`,占了就再加序号。版本号不像版本号时用日期。 */
export async function copyFolderFor(root: string, folder: string, version: string | null): Promise<string> {
  const tag = version && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(version) ? `v${version}` : new Date().toISOString().slice(0, 10)
  for (let n = 1; n < 10; n++) {
    const candidate = `${folder} (${tag})${n > 1 ? ` ${n}` : ''}`
    if (safeFolder(candidate) !== candidate) throw new ContentError('bad-folder') // 长出来的名字记录里认不了(太长):不放,免得放了退不掉
    if ((await folderState(root, candidate)) === 'absent') return candidate
  }
  throw new ContentError('exists')
}

/** 装时的文件清单(写进记录)。 */
export const recordFiles = (files: readonly ContentFile[]): ContentRecordFile[] => files.map((f) => ({ path: f.rel, sha256: f.sha256, bytes: f.bytes.length }))
