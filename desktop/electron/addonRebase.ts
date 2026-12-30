/**
 * 「让 Tangu 适配」(插件拓展第 2 期第 6 步,代码里叫 rebase)的主进程这一半。作业的事实都在这里,不在渲染层:
 *
 *  - 开始(`start`):只收主窗、插件拓展开着。按来源认出**装着的那份**:开发副本 = 主进程自己核过授权的项目根
 *    (devRootOf);手动装的 = <home>/plugins/<目录>;商店来的 = <home>/plugins/market-<条目 id>。原插件按包名在
 *    <home>/plugins 里找装着的那份,版本要和渲染层看到的一致。记下摘要(装着的那份 + 每个原插件),摘要算不出来就不开工
 *    (没法证明「整个过程里没被动过」)。拷一份到 <home>/addon-rebase/<作业>/copy,这是 Tangu 会话的工作目录。
 *    同一个拓展同一时间只有一个没结束的作业。
 *  - 核对(`verify`):会话结束后渲染层请这里核。先比摘要:装着的那份或原插件变了 → 这次作废('void'),照实说哪个变了,
 *    不自动还原(可能是正常的商店更新)。再核副本的身份(id / version / extends 的原插件集合 / 最低版本只升不降)、
 *    不带引擎那一半、没变成内容拓展(没了代码入口)、过桌面的拓展闸。然后在样例沙箱那个实例里(和样例排同一个队)跑两次:
 *    装着的那份(拿挂接清单当基线)、副本(挂接清单 + 每个挂了界面锚点的视图都打开看一遍 + 样例)。样例先用**装着的那份**的,
 *    原样例因为命令改了名跑不了才用副本的,并数「样例也改了 N 条」。最后 compareAddonRebase 算少了 / 变可有可无 / 多了 /
 *    声明多了什么。都过 → 'ready'(卡上才有「换上」),否则 'failed'。副本此刻的摘要记下来:换上时要一字不差。
 *  - 换上(`swap`):只有卡上的按钮会调(主窗、作业 id),模型没有路能到这里。点的那一刻再核一遍:装着的那份和原插件
 *    同开始时、副本同核对时;身份和闸再验一遍。先留一份装着的那份(<作业>/backup),再换:
 *    手动装的 / 商店来的 = 副本先拷到插件目录旁边的点开头临时目录、核摘要,再两次同盘 rename(装着的 → backup、临时 → 原位);
 *    开发副本 = 项目根里还有 .git、node_modules 这些不进副本的东西,不能整目录换,改成逐文件写(先备份那组文件)。
 *    换上之后渲染层重载、再体检,没过调 `restore` 换回(只在当前那份还是副本时换,别的东西盖过就不动)。
 *  - 留底:<home>/addon-rebase/<作业>/backup,不用 .plugin-versions/<slug>/<版本>(商店自动换版会把适配的那份按同一个
 *    版本号存进去,两份互相盖)。每个拓展最多留最近 2 次换上的底;「退回适配前」用掉或作业被清时删。
 *  - 商店来源:换上时把原来的商店版本和包摘要(ft1)记在作业里(不写进包目录),`swapped` 给渲染层
 *    `addonStoreOrigin(addonId)` 和「本机适配过」标记用:标记只在当前文件夹就是换上的那份(摘要相同)时亮,回到原样 / 被商店新版换掉就没了;算不出来 = 保留。
 *  - 商店同版本重装(`storeReinstall`,商店那一侧第 1 件,2026-12-11):这个文件夹有换上过的作业(或作业记录读不全 = 不知道)时,
 *    商店那边不再原地解压:装着的那份先进留底槽(一条 origin = 'store-reinstall' 的作业,backup 是装着的那份,
 *    verify.copyDigest 是商店的包),再整目录换成商店的包(点开头的临时目录 + 同盘 rename,第一次 rename 前落 txn)。
 *    「每个拓展留最近 2 次」照算;「退回重装前」就是这条作业的 restore。它不亮「本机适配过」、不带 storeOrigin。
 *  - 插件目录旁的点开头暂存目录(商店重装 `.<文件夹>.reinstall-xxxxxxxx`、换上 / 换回 `.<文件夹>.rebase-xxxxxxxx`)建好就登记在
 *    <home>/addon-rebase/.stages/<目录名>(记下它是哪个目录:设备号 + inode),删掉之后撤登记;进程中途没了,下次载入只删登记过、
 *    而且还是当初建的那个目录的(同名位置换成了别的目录 —— 恢复的备份、换了插件根 —— 只撤登记,目录不碰),不按名字扫插件目录
 *    (用户手工留的同名备份不碰;开关关着、没有登记就什么都不扫;插件根暂时不在 = 不知道,登记留着。12-12 返修 E,R1 P0-3)。
 *  - 记号因摘要算不出而一直留着(后续小包 G ⑥,12-12):list / 广播的条目带 stuck: 'digest-unreadable'(只在内存,下次启动重新判);
 *    「就用现在这份」= releaseStuck:在文件夹锁里再收拾一次,算得出照常收尾,仍算不出就清记号、作业标 dismissed,留底按结束作业的
 *    7 天清扫期限走(不在这一刻删)。原位不在、唯一的那份在留底里读不全的不算(放了它留底会被清掉)。
 *  - 商店重装留底时要写回渲染层的记录(⑩):和重装作业同一份 job.json、与记号同一次写;pendingRecords 给、ackPendingRecords 清;
 *    列表 / 广播不带原文。
 *  - 写插件文件夹的路(换上 / 换回 / 收拾 / 商店安装、回退、卸载)按文件夹排同一个队(folderLock,键 `plugins/<文件夹>`;
 *    开发副本 `dev:<拓展>`)。顺序:先拿作业的 serial,再拿文件夹锁(只包住真动文件的那一段);拿着文件夹锁的
 *    (商店重装、载入时的收拾)从不再要作业锁,商店在拿锁之前先 ready()(载入时的收拾也拿文件夹锁),所以不会互等。
 */
import { randomBytes } from 'node:crypto'
import { cp, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  addonRebaseIdentity, compareAddonRebase, extendsEntries, samplesChangedCount,
  requiredHookBaseline, type AddonRebaseBaseline, type AddonRebaseChanges, type AddonRebaseHook,
} from '../../tangu-agent/src/contracts/addonRebase'
import { deepDeclarationJson, parseAddonDeep } from '../shared/addonDeep'
import { effectivePluginId } from '../shared/products'
import { parseAddonSamples, runAddonSampleCases } from '../shared/addonSamples'
import { addonEngineHalfProblem, declaresExtends, ENGINE_HALF_DIRS } from '../shared/amadeus/ipc'
import { engineHalfDirsIn, engineHalfIn, pluginEntryOptional, readPluginBundle } from './marketInstall'
import { addonFolderDigest, digestFiles, projectTreeDigest } from './addonDigest'
import type { AddonRebaseAckResult, AddonRebasePendingRecords, AddonRebaseReleaseResult, AddonRebaseStuck } from '../shared/addonRebaseIpc'
import { findSandboxBase, readSamplesFile, sandboxPaths, type PluginSandbox } from './pluginSandbox'

/** 开发副本的项目根里不进副本、不进摘要、换上时不碰的目录。 */
export const REBASE_DEV_SKIP = ['.git', 'node_modules', '.forsion'] as const
/** 每个拓展留几次换上的底。 */
export const REBASE_KEEP_SWAPS = 2
/** 结束了(没换上)的作业留多久(shared/addonRebaseIpc.ts REBASE_RELEASED_KEEP_DAYS 跟着它)。 */
export const REBASE_KEEP_DONE_MS = 7 * 24 * 3600_000
/** releaseStuck 等文件夹锁最多等多久(等不到 = busy)。 */
export const REBASE_RELEASE_WAIT_MS = 10_000
const MAX_FILES = 5000
const MAX_BYTES = 200 * 1024 * 1024
const PKG_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const JOB_ID = /^[a-f0-9]{16}$/
/** 插件目录旁的暂存目录名(点开头):商店重装 `.<文件夹>.reinstall-<8 位十六进制>`、换上 / 换回 `.<文件夹>.rebase-<8 位十六进制>`。
 *  载入时只认登记过的(.stages 里有它),这个写法只是再挡一道:登记里混进别的名字也不删。 */
const STAGE_NAME = /^\.[^./\\][^/\\]*\.(?:reinstall|rebase)-[0-9a-f]{8}$/
const SAFE_FOLDER = (name: string): boolean => !!name && name.length <= 200 && !name.startsWith('.') && !/[\\/\0]/.test(name)

export type RebaseSourceKind = 'dev' | 'plain' | 'market'
export type RebasePhase =
  | 'running' // 会话在跑
  | 'waiting-approval' // 会话停在一个审批上
  | 'verifying' // 会话结束,宿主在核
  | 'ready' // 核过了,卡上有「换上」
  | 'failed' // 没适配成(做不到 / 出错 / 核不过 / 超时)
  | 'interrupted' // 被重启打断
  | 'void' // 装着的那份或原插件中途被动过,这次作废
  | 'expired' // 点「换上」时发现开始后变了
  | 'swapped' // 已换上
  | 'restored' // 换上后没过、或用户「退回适配前」,换回去了
  | 'dismissed' // 用户点了「不要」

/** 渲染层能报的阶段(别的都由这里自己定)。 */
const RENDERER_PHASES: readonly RebasePhase[] = ['running', 'waiting-approval', 'failed', 'interrupted']
const ACTIVE: readonly RebasePhase[] = ['running', 'waiting-approval', 'verifying']

export interface RebaseHookCheck extends AddonRebaseHook { status: string }

export interface RebaseCopyCheck {
  /** 副本在沙箱里起来了没、整体状态。 */
  state: string
  setupError?: string | null
  hooks: RebaseHookCheck[]
  /** 打开看过的视图。 */
  views: string[]
}

export interface RebaseVerify {
  at: number
  copyDigest: string
  pass: boolean
  /** 没过的原因(给人看的英文短句;卡面按种类翻译)。 */
  problems: { key: string; detail: string }[]
  check: RebaseCopyCheck | null
  /** 'installed' = 用装着的那份的样例跑的副本;'copy' = 原样例跑不了(命令改名),用了副本的;'none' = 没带。 */
  samples: { source: 'installed' | 'copy' | 'none'; result: 'passed' | 'failed' | 'unrunnable' | 'none'; detail?: string; cases?: number }
  changes: AddonRebaseChanges
}

export interface RebaseJob {
  v: 1
  id: string
  addon: { id: string; packageId: string; name: string; version: string }
  source: { kind: RebaseSourceKind; dir: string; folder?: string }
  /** 副本在哪(Tangu 在这里改;提示里给它)。 */
  copyDir: string
  /** changelog = 原插件包里 CHANGELOG.md 的开头(≤ 16 KB;作者写的,给 Tangu 时标成材料;没有就不带)。 */
  bases: { id: string; version: string; dir: string; digest: string; changelog?: string; entryHash?: string }[]
  installedDigest: string
  reason: 'mismatch' | 'data-changed' | 'sample-failed' | 'partial' | 'confirm'
  createdAt: number
  updatedAt: number
  phase: RebasePhase
  sessionId?: string
  failure?: { code: string; detail?: string; tangu?: string }
  verify?: RebaseVerify
  /** backupPruned = 这次换上留的底已按「每个拓展留最近两次」清掉了(退不回去)。 */
  swap?: { at: number; storeOrigin?: { version: string; digest: string }; backupPruned?: boolean }
  /** 发过的收件箱信(卡按信 id 找作业;不在这里的 id 不给按钮)。 */
  inbox: string[]
  /** 最近一封信说的是哪一种结局(渲染层据此不重复发:'approval' / 'ready' / 'failed' / 'interrupted' / 'void' / 'restored')。 */
  noticed?: string
  /** 重启前已核过 / 在核:会话早结束了,渲染层直接请重核(不看会话、不算超时)。 */
  reverify?: true
  /** 换上 / 换回做到一半的记号(第一次动用户的文件之前落盘,做完清掉)。进程中途没了:下次载入先收拾(load → recover),
   *  收拾完之前不许「不要」、不许清留底。 */
  txn?: { op: 'swap' | 'restore'; at: number }
  /** 'store-reinstall' = 商店同版本重装时留的底(不是适配):backup = 重装前装着的那份,verify.copyDigest = 商店的包。 */
  origin?: 'store-reinstall'
  /** 商店重装时要写回渲染层的记录(⑩):records = 适配那次换上前的原文,since = 重装开始那一刻渲染层拍的。渲染层 ack 前一直留着。
   *  不进列表 / 广播(RebaseJobView 去掉它)。 */
  pendingRecords?: { records: RebaseRecords; since: RebaseRecords | null }
}

/** 按键排队(同一个键一个接一个,不同键不挡):插件文件夹的写。 */
export type FolderLock = <T>(key: string, fn: () => Promise<T>) => Promise<T>
export function createFolderLock(): FolderLock {
  const tails = new Map<string, Promise<unknown>>()
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const p = (tails.get(key) ?? Promise.resolve()).then(fn, fn)
    const tail = p.then(() => {}, () => {})
    tails.set(key, tail)
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
    return p
  }
}
/** 商店装的 Forsion 插件在锁里的键(和作业的键同一个写法)。 */
export const pluginFolderKey = (folder: string): string => `plugins/${folder}`

export interface StoreReinstallRequest {
  /** <home>/plugins 下的文件夹名(market-<条目 id>)。 */
  folder: string
  addonId: string
  packageId: string
  name: string
  version: string
  /** 把商店的包解进这个目录(还不存在;点开头,和插件文件夹同一个上级)。 */
  extract(dir: string): Promise<void>
  /** 渲染层此刻这个拓展的本机记录原文:留在这次的底旁边,「退回重装前」时交回去(同换上)。 */
  records?: RebaseRecords | null
}
/** 'adapted' = 这个文件夹此刻正是换上的副本;'yes' = 有换上过 / 重装留底的作业;'unknown' = 作业记录读不全。 */
export type StoreRecord = 'adapted' | 'yes' | 'no' | 'unknown'
export type StoreReinstallResult =
  | { kept: false }
  /** records = 换上之前的记录原文(只在重装前装着的正是那次换上的副本时给;渲染层写回去,同「退回适配前」)。
   *  adapted = 重装前装着的正是哪次换上的副本(提示照这个说「本机适配过的那份」还是「重装前那份」)。 */
  | { kept: true; jobId: string; records: RebaseRecords | null; adapted: boolean }

/** 换上前渲染层这一份的本机记录原文(key → 原文;null = 没有这条),换回时原样交回去写。只收这个拓展的那几种 key。 */
export type RebaseRecords = Record<string, string | null>
const RECORDS_MAX = 512 * 1024
const esc = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 这个拓展的那几种 key,逐字(别的拓展同前缀的 key 不收:foo 的不能带上 foobar 的)。适配拓展的数据确认按 <拓展>~<原插件运行身份> 记。 */
const recordKeyOf = (addonId: string): RegExp =>
  new RegExp(`^forsion\\.pluginAddons\\.(?:hold\\.${esc(addonId)}|samples\\.v1\\.${esc(addonId)}|samplesOk\\.v1\\.${esc(addonId)}|(?:dataOk|checked)\\.v1\\.${esc(addonId)}(?:~[^.~/\\\\]{1,120})?)$`)
export function sanitizeRebaseRecords(raw: unknown, addonId: string): RebaseRecords | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: RebaseRecords = {}
  const ok = recordKeyOf(addonId)
  let size = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ok.test(k)) continue
    if (v !== null && typeof v !== 'string') continue
    size += k.length + (v?.length ?? 0)
    if (size > RECORDS_MAX) return null
    out[k] = v
  }
  return out
}

export interface RebaseStartRequest {
  addonId: string
  packageId: string
  name: string
  version: string
  /** 'dev' = 开发副本(主进程自己找授权的项目根);'installed' = <home>/plugins/<folder>。 */
  source: 'dev' | 'installed'
  folder?: string
  bases: { id: string; version: string }[]
  reason: RebaseJob['reason']
}

export interface AddonRebaseDeps {
  forsionHome(): string
  addonsEnabled(): boolean
  /** 「拓展的工具和技能」本次启动开着吗(pluginAddonEngineEnabled;不给 = 关):开着时副本可以带 tangu-plugins/、skills/。 */
  addonEngineEnabled?(): boolean
  sandbox: Pick<PluginSandbox, 'startQuiet' | 'step' | 'wipe' | 'raw' | 'deepTrial'>
  /** 和样例运行器排同一个队(同一个沙箱实例)。 */
  enqueue<T>(fn: () => Promise<T>): Promise<T>
  /** 开发副本:主进程自己核过授权的项目根(插件运行身份 → 根的真实路径);不是授权的开发副本 = null。 */
  devRootOf(pluginId: string): Promise<string | null>
  /** 桌面的拓展闸(gateDesktopPlugin):过不了回原因。 */
  gate(manifest: Record<string, unknown>, folderId: string): string | null
  broadcast(jobs: RebaseJobView[]): void
  log(msg: string): void
  now?(): number
  /** 沙箱里打开一个视图、核挂接的那一步(测试换掉)。 */
  checkTimeoutMs?: number
  /** 和商店安装 / 回退 / 卸载共用的插件文件夹队(main.ts 给同一把;不给 = 自己一把,只排这里自己的)。 */
  folderLock?: FolderLock
  /** releaseStuck 等锁的上限(测试换短;缺省 REBASE_RELEASE_WAIT_MS)。 */
  lockWaitMs?: number
}

/** 发给渲染层的作业(不带本机路径以外的东西;路径只给主窗的卡上「看改了什么」和提示用)。
 *  stuck = 记号因摘要算不出而留着(⑥,只在内存);要写回的记录原文(pendingRecords)不随列表 / 广播走。 */
export type RebaseJobView = Omit<RebaseJob, 'pendingRecords'> & { stuck?: AddonRebaseStuck }

/** 每个拓展最近一次换上(或商店重装留底)的那条:reinstalled = 商店重装留的底(canRestore = 能「退回重装前」)。 */
export interface SwappedInfo { jobId: string; kind: RebaseSourceKind; at: number; adapted: boolean; canRestore: boolean; storeOrigin?: { version: string; digest: string }; reinstalled?: true }

class RebaseError extends Error { constructor(readonly code: string, msg: string) { super(msg) } }
const msgOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300)
const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false)
/** 刚解好的目录在 Windows 上常被杀毒软件占一下(EPERM / EBUSY):短暂重试几次再报错。 */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { await rename(from, to); return } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code ?? ''
      if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw e
      await new Promise((r) => setTimeout(r, 100 * (i + 1)))
    }
  }
}

/** 普通文件树拷贝:遇到链接 / 特殊文件就停(不跟出去);skip = 任一层的目录名。 */
export async function copyTreeStrict(src: string, dst: string, skip: readonly string[] = []): Promise<void> {
  const skipSet = new Set(skip)
  let files = 0
  let bytes = 0
  const walk = async (from: string, to: string): Promise<void> => {
    await mkdir(to, { recursive: true })
    for (const name of await readdir(from)) {
      const a = join(from, name)
      const st = await lstat(a)
      if (st.isSymbolicLink()) throw new RebaseError('link', `the add-on folder contains a link (${name}); links are not copied`)
      if (st.isDirectory()) { if (!skipSet.has(name)) await walk(a, join(to, name)); continue }
      if (!st.isFile()) throw new RebaseError('special', `the add-on folder contains a special file (${name})`)
      files++; bytes += st.size
      if (files > MAX_FILES || bytes > MAX_BYTES) throw new RebaseError('too-large', 'the add-on folder is too large')
      await cp(a, join(to, name), { errorOnExist: false, force: true, preserveTimestamps: true })
    }
  }
  await walk(src, dst)
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try { const v = JSON.parse(await readFile(file, 'utf8')) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null } catch { return null }
}

/** 代码入口在不在(内容拓展 = 包里没有代码):manifest.main 指的文件,或缺省 main.js。 */
async function hasCodeEntry(dir: string, m: Record<string, unknown>): Promise<boolean> {
  const main = typeof m.main === 'string' && m.main.trim() ? m.main.trim() : 'main.js'
  if (main.includes('..') || main.startsWith('/')) return false
  const st = await lstat(join(dir, main)).catch(() => null)
  return !!st && st.isFile() && st.size > 0
}

export function createAddonRebase(o: AddonRebaseDeps) {
  const now = (): number => (o.now ? o.now() : Date.now())
  const root = (): string => join(o.forsionHome(), 'addon-rebase')
  const jobDir = (id: string): string => join(root(), id)
  const jobs = new Map<string, RebaseJob>()
  /** 记号因摘要算不出而留着的作业(⑥;recover 每次重判,只在内存)。 */
  const stuck = new Map<string, AddonRebaseStuck>()
  const view = (j: RebaseJob): RebaseJobView => {
    const { pendingRecords: _p, ...rest } = j
    return j.txn && stuck.has(j.id) ? { ...rest, stuck: stuck.get(j.id)! } : rest
  }
  const views = (): RebaseJobView[] => [...jobs.values()].map(view)
  let loading: Promise<void> | null = null
  /** 载入时有作业记录读不全(根目录读不了 / job.json 读不了、解析不了):商店重装按「有记录」处理(读失败 ≠ 空)。 */
  let unreadable = false
  /** 同一个作业的写一个接一个(换上 / 换回 / 核对不叠)。 */
  const locks = new Map<string, Promise<unknown>>()
  const serial = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const prev = locks.get(id) ?? Promise.resolve()
    const p = prev.then(fn, fn)
    locks.set(id, p.catch(() => {}))
    return p
  }
  /** 动插件文件夹的(换上 / 换回 / 收拾)先拿作业的、再拿文件夹的:文件夹锁只在真动文件的那一段拿着
   *  (核对在作业锁里跑几分钟,不能让商店那边跟着等)。拿着文件夹锁的(商店重装、载入时收拾)从不再要作业锁,所以不会互等。 */
  const folderLock = o.folderLock ?? createFolderLock()
  const lockKey = (j: RebaseJob): string => (j.source.kind === 'dev' ? `dev:${j.addon.id}` : pluginFolderKey(j.source.folder ?? ''))
  const locked = <T>(j: RebaseJob, fn: () => Promise<T>): Promise<T> => folderLock(lockKey(j), fn)

  /** 暂存目录的登记(R1 P0-3):<home>/addon-rebase/.stages/<暂存目录名>,内容是建好的那个目录是谁(设备号 + inode)。
   *  暂存目录都在插件目录(realpath)旁边。删的时候只认这一个:同名位置换成了别的目录(从备份恢复的、整个插件根换了),名字一样也不是它。 */
  const stagesDir = (): string => join(root(), '.stages')
  /** 建暂存目录(必须原来没有)并登记它是谁;登记不上就删掉刚建的空目录、抛出去(调用方当「留不了」处理,装着的什么都还没动)。
   *  建好到登记写下之间进程没了 = 留下一个没登记的空目录(不删,和旧版本留下的一样)。 */
  async function registerStage(stage: string): Promise<void> {
    await mkdir(stagesDir(), { recursive: true })
    await mkdir(stage)
    try {
      const st = await lstat(stage, { bigint: true })
      await writeFile(join(stagesDir(), basename(stage)), JSON.stringify({ dev: String(st.dev), ino: String(st.ino) }))
    } catch (e) {
      await rmdir(stage).catch(() => {})
      throw e
    }
  }
  /** 删暂存目录,删掉了才撤登记(删不掉就留着登记,下次载入再删)。 */
  async function releaseStage(stage: string): Promise<void> {
    await rm(stage, { recursive: true, force: true }).then(() => rm(join(stagesDir(), basename(stage)), { force: true })).catch(() => {})
  }
  /** 登记里写的是哪个目录;读得到却认不出(空的、坏的)= null(证明不了是它)。 */
  const stageIdentity = (text: string): { dev: string; ino: string } | null => {
    try {
      const v = JSON.parse(text) as { dev?: unknown; ino?: unknown }
      return v && typeof v.dev === 'string' && /^\d+$/.test(v.dev) && typeof v.ino === 'string' && /^[1-9]\d*$/.test(v.ino) ? { dev: v.dev, ino: v.ino } : null
    } catch { return null }
  }
  /** 载入时:删登记过的暂存目录(上次进程解到一半 / 拷到一半没了留下的),撤登记。
   *  - 插件根读不出、暂时不在(外接卷没挂上)/ 登记读不出 / 那个位置 lstat 不了 = 不知道:登记留着,下次再判(返修 E 第 7 条);
   *  - 那个位置没有了 = 只撤登记;
   *  - 那个位置是个目录、正是登记的那一个(设备号 + inode 都对)= 删掉再撤登记;别的(换成了别的目录、认不出登记)只撤登记、目录不碰(第 1 条)。 */
  async function sweepStages(): Promise<void> {
    const names = await readdir(stagesDir()).catch(() => null)
    if (!names?.length) return
    const plugins = await realpath(join(o.forsionHome(), 'plugins')).catch(() => null)
    if (!plugins) return
    for (const n of names) {
      if (!STAGE_NAME.test(n)) continue
      const marker = join(stagesDir(), n)
      const text = await readFile(marker, 'utf8').catch(() => null)
      if (text === null) continue
      const at = join(plugins, n)
      const st = await lstat(at, { bigint: true }).catch((e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' ? null : undefined))
      if (st === undefined) continue
      const id = stageIdentity(text)
      if (st && id && st.isDirectory() && String(st.dev) === id.dev && String(st.ino) === id.ino) {
        const ok = await rm(at, { recursive: true, force: true }).then(() => true, () => false)
        if (!ok) continue
      }
      await rm(marker, { force: true }).catch(() => {})
    }
  }

  async function save(j: RebaseJob): Promise<void> {
    j.updatedAt = now()
    jobs.set(j.id, j)
    const file = join(jobDir(j.id), 'job.json')
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
    await mkdir(jobDir(j.id), { recursive: true })
    await writeFile(tmp, JSON.stringify(j, null, 2))
    await rename(tmp, file)
    o.broadcast(views())
  }

  /** 只载一次;同时来的都等同一趟(先来的还在收拾时,后来的不能当已经载完)。
   *  分两段:收拾(删登记过的暂存目录、读作业、把做到一半的换上 / 换回挪回原位)开关关着也做 —— 商店启动换版要求原位先归位;
   *  「核过了」降回重核和清留底 / 旧作业只在插件拓展开着时做(关着不写 job.json、不删底),开关后来才打开的,第一次载入时补上
   *  (main.ts 启动时第一次 ready() 在开关定下来之前,开着的在 initPluginAddons 之后再 ready() 一次补上)。
   *  两段都在任何读写作业的入口之前跑完(每个入口先 await load())。 */
  const load = async (): Promise<void> => {
    await (loading ??= loadOnce().catch((e) => { unreadable = true; o.log(`[addon-rebase] load failed: ${msgOf(e)}`) }).finally(() => { loadDone = true }))
    if (o.addonsEnabled()) await (settling ??= settleOnce().catch((e) => o.log(`[addon-rebase] settle failed: ${msgOf(e)}`)))
  }
  let loadDone = false
  let settling: Promise<void> | null = null
  /** 载入时(上次运行留下的)在核 / 核过了的作业:settleOnce 降回重核;这一趟里重新核过的(verify)不算。 */
  const staleVerified = new Set<string>()
  async function loadOnce(): Promise<void> {
    const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
    // 商店重装解到一半 / 换上换回拷到一半被杀留下的点开头暂存目录:只删登记过的,不按名字扫插件目录(R1 P0-3)
    await sweepStages().catch((e) => o.log(`[addon-rebase] staging cleanup failed: ${msgOf(e)}`))
    const names = await readdir(root()).catch((e) => { if (!isMissing(e)) unreadable = true; return [] as string[] })
    for (const n of names) {
      if (!JOB_ID.test(n)) continue
      // 没有 job.json(开始时拷到一半)= 不是作业;读得到却读不出 / 解析不了 = 不知道
      const text = await readFile(join(jobDir(n), 'job.json'), 'utf8').catch((e) => { if (!isMissing(e)) unreadable = true; return null })
      if (text === null) continue
      let j: RebaseJob | null = null
      try { j = JSON.parse(text) as RebaseJob } catch { /* 下面记成不知道 */ }
      if (j && typeof j === 'object' && j.v === 1 && j.id === n) jobs.set(n, j)
      else unreadable = true
    }
    // 换上 / 换回做到一半进程没了:先收拾(装着的那份可能正挪在留底里)。拿这个文件夹的锁,和商店那边不同时动
    for (const j of jobs.values()) if (j.txn) await locked(j, () => recover(j)).catch((e) => o.log(`[addon-rebase] job ${j.id}: recovery failed: ${msgOf(e)}`))
    for (const j of jobs.values()) if (j.phase === 'verifying' || j.phase === 'ready') staleVerified.add(j.id)
  }
  /** 载入的第二段(插件拓展开着时):上次退出时还在核对的:核对是这里做的,进程没了就没核完 → 交还渲染层重新核(当成会话已结束)。
   *  「核过了」也不跨重启算数:job.json 和副本挨着放,重启后重新核一遍再给「换上」(会话已结束,渲染层看到就会请核)。
   *  别的「在跑」由渲染层看会话决定(引擎可能自动续跑)。
   *  reverify:会话早结束了,渲染层见到就直接请核,不再看会话、也不按开始时间算超时。然后清留底 / 旧作业。 */
  async function settleOnce(): Promise<void> {
    for (const j of jobs.values()) {
      if (!staleVerified.has(j.id)) continue
      staleVerified.delete(j.id)
      // 还带着记号的(换上落地后进程没了、这次收拾延期了):不降、不抹 verify —— 下次收拾要拿 copyDigest 认换好的那份,
      // 抹了就认不出来,记号被清、留底随后能被关掉 / 清掉(12-12 返修 E 第二轮第 3 条)。收拾完了的那次载入再降
      if (j.txn) continue
      if (j.phase === 'verifying' || j.phase === 'ready') { j.phase = 'running'; j.reverify = true; delete j.verify; await save(j).catch(() => {}) }
    }
    // 按文件夹各清各的、拿那把锁:开关后来才打开时,关着那段里起的换回可能正读着某个底
    for (const key of new Set([...jobs.values()].map(lockKey))) await folderLock(key, () => prune(key)).catch(() => {})
  }

  /** 清:每个拓展只留最近 REBASE_KEEP_SWAPS 次换上的底;没换上且结束超过 7 天的作业整个删。
   *  onlyKey:只清这个文件夹的(调用方拿着这把文件夹锁时;别的文件夹的底可能正被换回读着)。 */
  async function prune(onlyKey?: string): Promise<void> {
    const byAddon = new Map<string, RebaseJob[]>()
    for (const j of jobs.values()) if (j.phase === 'swapped') byAddon.set(j.addon.id, [...(byAddon.get(j.addon.id) ?? []), j])
    for (const list of byAddon.values()) {
      list.sort((a, b) => (b.swap?.at ?? 0) - (a.swap?.at ?? 0))
      for (const j of list.slice(REBASE_KEEP_SWAPS)) {
        if (j.swap?.backupPruned || j.txn || (onlyKey !== undefined && lockKey(j) !== onlyKey)) continue
        await rm(join(jobDir(j.id), 'backup'), { recursive: true, force: true })
        j.swap = { ...j.swap!, backupPruned: true }
        await save(j)
      }
    }
    for (const j of [...jobs.values()]) {
      const done = !ACTIVE.includes(j.phase) && j.phase !== 'swapped' && j.phase !== 'ready' && !j.txn && (onlyKey === undefined || lockKey(j) === onlyKey)
      if (done && now() - j.updatedAt > REBASE_KEEP_DONE_MS) { await rm(jobDir(j.id), { recursive: true, force: true }); jobs.delete(j.id) }
    }
  }

  async function installedDigestOf(kind: RebaseSourceKind, dir: string): Promise<string | undefined> {
    return kind === 'dev' ? projectTreeDigest(dir, [...REBASE_DEV_SKIP]) : addonFolderDigest(dir)
  }

  /** 装着的那份在哪(按来源核真实路径)。 */
  async function resolveSource(req: RebaseStartRequest): Promise<{ kind: RebaseSourceKind; dir: string; folder?: string }> {
    if (req.source === 'dev') {
      const dir = await o.devRootOf(req.addonId)
      if (!dir) throw new RebaseError('source', 'not an authorised development copy')
      return { kind: 'dev', dir }
    }
    const folder = req.folder ?? ''
    if (!SAFE_FOLDER(folder)) throw new RebaseError('source', 'bad plugin folder')
    const plugins = join(o.forsionHome(), 'plugins')
    const st = await lstat(join(plugins, folder)).catch(() => null)
    if (!st || !st.isDirectory()) throw new RebaseError('source', 'the add-on folder is missing (or is a link)')
    const [pr, dir] = await Promise.all([realpath(plugins).catch(() => null), realpath(join(plugins, folder)).catch(() => null)])
    if (!pr || !dir || dir !== join(pr, folder)) throw new RebaseError('source', 'the add-on folder is missing (or is a link)')
    return { kind: /^market-/.test(folder) ? 'market' : 'plain', dir, folder }
  }

  async function start(req: RebaseStartRequest): Promise<{ ok: true; job: RebaseJob } | { ok: false; code: string; error: string }> {
    await load()
    if (!o.addonsEnabled()) return { ok: false, code: 'off', error: 'Plugin add-ons are switched off' }
    if (!PKG_ID.test(req.packageId) || !req.bases?.length || req.bases.length > 2 || req.bases.some((b) => !PKG_ID.test(b.id))) return { ok: false, code: 'bad-request', error: 'bad request' }
    const busy = [...jobs.values()].find((j) => j.addon.id === req.addonId && ACTIVE.includes(j.phase))
    if (busy) return { ok: false, code: 'busy', error: 'this add-on is already being adapted' }
    try {
      const src = await resolveSource(req)
      const m = await readJson(join(src.dir, 'manifest.json'))
      if (!m || m.version !== req.version || (src.kind !== 'dev' && effectivePluginId(src.folder!, m.id) !== req.addonId)) throw new RebaseError('source', 'the add-on on disk is not the version being adapted')
      const ext = extendsEntries(m).map((x) => x.id)
      if (ext.length !== req.bases.length || req.bases.some((b, i) => b.id !== ext[i])) throw new RebaseError('source', 'the base plugins do not match the add-on\'s "extends"')
      const bases: RebaseJob['bases'] = []
      for (const b of req.bases) {
        const f = await findSandboxBase(o.forsionHome(), b.id)
        if (!f) throw new RebaseError('base', `no installed copy of "${b.id}"`)
        if (f.version !== b.version) throw new RebaseError('base', `the installed "${b.id}" is ${f.version}, not ${b.version}`)
        const digest = await addonFolderDigest(f.dir)
        if (!digest) throw new RebaseError('digest', `the base "${b.id}" can't be fingerprinted (links or unreadable files)`)
        const changelog = await readFile(join(f.dir, 'CHANGELOG.md'), 'utf8').then((t) => t.slice(0, 16 * 1024), () => undefined)
        const rule = m.deep !== undefined ? parseAddonDeep(m) : null
        const entryHash = rule?.ok ? await (await import('./addonDeepTrial')).deepEntryHash(f.dir, rule.deep.target) : undefined
        bases.push({ id: b.id, version: f.version, dir: f.dir, digest, ...(entryHash && { entryHash }), ...(changelog ? { changelog } : {}) })
      }
      const installedDigest = await installedDigestOf(src.kind, src.dir)
      if (!installedDigest) throw new RebaseError('digest', 'the installed add-on can\'t be fingerprinted (links or unreadable files)')
      const id = randomBytes(8).toString('hex')
      const job: RebaseJob = {
        v: 1, id, addon: { id: req.addonId, packageId: req.packageId, name: String(req.name || req.packageId).slice(0, 120), version: req.version },
        source: src, copyDir: join(jobDir(id), 'copy'), bases, installedDigest, reason: req.reason, createdAt: now(), updatedAt: now(), phase: 'running', inbox: [],
      }
      await mkdir(jobDir(id), { recursive: true })
      await copyTreeStrict(src.dir, join(jobDir(id), 'copy'), src.kind === 'dev' ? REBASE_DEV_SKIP : [])
      await save(job)
      o.log(`[addon-rebase] ${req.addonId}@${req.version}: job ${id} started (${src.kind})`)
      return { ok: true, job }
    } catch (e) {
      return { ok: false, code: e instanceof RebaseError ? e.code : 'error', error: msgOf(e) }
    }
  }

  /** 装着的那份 / 原插件此刻和开始时比:变了的那几样(空 = 没变)。读不出来也算变了(不知道 ≠ 没变)。 */
  async function touched(j: RebaseJob, expectInstalled = j.installedDigest): Promise<string[]> {
    const out: string[] = []
    const d = await installedDigestOf(j.source.kind, j.source.dir)
    if (d !== expectInstalled) out.push('installed')
    for (const b of j.bases) {
      const f = await findSandboxBase(o.forsionHome(), b.id).catch(() => null)
      if (!f || f.version !== b.version || (await addonFolderDigest(f.dir)) !== b.digest) out.push(`base:${b.id}`)
    }
    return out
  }

  const copyDir = (j: RebaseJob): string => join(jobDir(j.id), 'copy')
  const copyDigestOf = (j: RebaseJob): Promise<string | undefined> => (j.source.kind === 'dev' ? projectTreeDigest(copyDir(j), [...REBASE_DEV_SKIP]) : addonFolderDigest(copyDir(j)))

  /** 副本的静态核对:身份、引擎那一半、内容拓展、拓展闸。 */
  async function staticProblems(j: RebaseJob): Promise<{ key: string; detail: string }[]> {
    // 只在换上之前调(核对、点「换上」那一刻):装着的那份还在原位
    const before = await readJson(join(j.source.dir, 'manifest.json'))
    const copy = await readJson(join(copyDir(j), 'manifest.json'))
    const out: { key: string; detail: string }[] = addonRebaseIdentity(before, copy).map((x) => ({ key: x.key, detail: x.detail }))
    if (before?.deep !== undefined || copy?.deep !== undefined || j.reason === 'confirm') {
      const old = parseAddonDeep(before), next = parseAddonDeep(copy)
      if (!old.ok || !next.ok) out.push({ key: 'deep', detail: 'the installed add-on and its copy must both declare a valid deep rule' })
      else if (deepDeclarationJson(old.deep.samples) !== deepDeclarationJson(next.deep.samples) ||
               deepDeclarationJson(old.deep.replace) !== deepDeclarationJson(next.deep.replace)) {
        out.push({ key: 'deep', detail: 'the deep calculation and its original samples must be preserved' })
      }
    }
    if (o.addonEngineEnabled?.()) {
      // 「拓展的工具和技能」开着(第 5 期第 6 步):副本可以带 tangu-plugins/、skills/,只拦 agents/(和装载器同一道闸,含 minAppVersion 门槛);
      // 顶层读不出来 = 不知道,照旧拒(读失败 ≠ 没带)。换上之后渲染层让引擎重扫一遍再点名(热换不了的引擎回报「要重启」)
      const why = addonEngineHalfProblem(copy ?? {}, await engineHalfDirsIn(copyDir(j)), true)
      if (why) out.push({ key: 'engine-half', detail: why })
    } else {
      const top = await readdir(copyDir(j)).catch(() => [] as string[])
      // 开关关着:和以前一样,副本带了引擎那一半就不换
      if (top.some((n) => ENGINE_HALF_DIRS.includes(n.toLowerCase()))) out.push({ key: 'engine-half', detail: 'the copy carries engine content (tangu-plugins/, skills/ or agents/)' })
    }
    if (copy && before && (await hasCodeEntry(j.source.dir, before)) && !(await hasCodeEntry(copyDir(j), copy))) out.push({ key: 'content', detail: 'the copy no longer has code (it would turn into a content add-on)' })
    if (copy) {
      const g = o.gate(copy, j.source.folder ?? j.addon.packageId)
      if (g) out.push({ key: 'gate', detail: g })
    }
    return out
  }

  /** 在样例沙箱实例里起一份(装着的 / 副本),核挂接(打开看过界面锚点的视图),可选再跑一份样例。 */
  async function sandboxRun(j: RebaseJob, dir: string, views: readonly string[], samplesText: string | null): Promise<{ check: RebaseCopyCheck | null; samples?: { result: 'passed' | 'failed' | 'unrunnable'; detail?: string; cases?: number; missingCommand?: boolean }; error?: string; staged?: string }> {
    return o.enqueue(async () => {
      const pkgId = j.addon.packageId
      if (!(await o.sandbox.wipe(pkgId))) return { check: null, error: 'the sandbox folder could not be cleared' }
      try {
        const stage = join(sandboxPaths(o.forsionHome(), pkgId, 'samples').root, 'pkg')
        // 上一份留下的不能混进来(装着的那份有文件 assets、副本里是文件夹 assets/ 时会撞)
        await rm(join(stage, pkgId), { recursive: true, force: true })
        await copyTreeStrict(dir, join(stage, pkgId), j.source.kind === 'dev' ? REBASE_DEV_SKIP : [])
        // 沙箱里跑的就是这一份:摘要带回去,和核对时记下的比(排队那几十秒里副本又被改过 = 核的不是记下的那份)
        const staged = await (j.source.kind === 'dev' ? projectTreeDigest(join(stage, pkgId), [...REBASE_DEV_SKIP]) : addonFolderDigest(join(stage, pkgId)))
        // 读数据:宿主核对里不给(沙箱里是空数据;给了也只读得到原插件在沙箱里自己写的),和样例运行器的缺省一样收窄
        const started = await o.sandbox.startQuiet(join(stage, pkgId), { baseData: false })
        if (!started.ok) return { check: null, error: started.error ?? 'the sandbox did not start', staged }
        const status = (() => { try { return JSON.parse(started.text ?? '') as { state?: string; setupError?: string | null } } catch { return null } })()
        const raw = await o.sandbox.raw('addonCheck', { views: views.slice(0, 8) }, o.checkTimeoutMs ?? 60_000).catch((e: unknown) => ({ error: msgOf(e) }) as Record<string, unknown>)
        const c = (raw as { check?: { state?: unknown; setupError?: unknown; hooks?: unknown; views?: unknown } }).check
        const hooks: RebaseHookCheck[] = Array.isArray(c?.hooks) ? (c!.hooks as unknown[]).flatMap((x) => {
          const h = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
          if (!h || typeof h.kind !== 'string' || typeof h.base !== 'string' || typeof h.target !== 'string') return []
          return [{ kind: h.kind, base: h.base, target: h.target, ...(typeof h.stableId === 'string' && { stableId: h.stableId }), ...(typeof h.selector === 'string' ? { selector: h.selector } : {}), optional: h.optional === true, status: typeof h.status === 'string' ? h.status : 'unknown' }]
        }) : []
        const check: RebaseCopyCheck | null = c ? {
          state: typeof c.state === 'string' ? c.state : status?.state ?? 'unknown',
          setupError: typeof c.setupError === 'string' ? c.setupError : status?.setupError ?? null,
          hooks, views: Array.isArray(c.views) ? (c.views as unknown[]).filter((v): v is string => typeof v === 'string') : [],
        } : null
        if (!samplesText) return { check, staged }
        const parsed = parseAddonSamples(samplesText)
        if (!parsed.ok) return { check, samples: { result: 'unrunnable', detail: parsed.error }, staged }
        const run = await runAddonSampleCases(parsed.samples, (st) => o.sandbox.step(st.command, st.args), { stopAtFirstFailure: true })
        if (run.infra) return { check, samples: { result: 'unrunnable', detail: run.infra.error }, staged }
        const bad = run.cases.find((x) => x.outcome !== 'passed')
        if (!bad) return { check, samples: { result: 'passed', cases: run.cases.length }, staged }
        const missingCommand = bad.outcome === 'error' && /^error: no command "/.test(bad.got ?? '')
        return { check, samples: { result: 'failed', detail: `case "${bad.name}": expected ${bad.expected ?? ''}, got ${bad.got ?? ''}`.slice(0, 400), missingCommand }, staged }
      } catch (e) {
        return { check: null, error: msgOf(e) }
      } finally {
        await o.sandbox.wipe(pkgId).catch(() => false)
      }
    })
  }

  /** 挂接过的视图(界面锚点的目标视图 id),两边并起来,沙箱里都打开看一遍。 */
  const viewsOf = (...lists: (readonly AddonRebaseHook[] | null | undefined)[]): string[] =>
    [...new Set(lists.flatMap(list => (list ?? []).flatMap(h => {
      if (h.kind.startsWith('view-')) return [h.target]
      const view = h.kind === 'point' && /^view\.(.+)\.actions$/.exec(h.target)
      return view ? [view[1]] : []
    })))]

  /** 「通过」的口径(换上前的核对、换上后的再体检同一条):副本起来了;每条必需的挂接 status === 'ok'
   *  (style 恒 'unchecked' 不挡);'waiting' / 'not-shown'(视图打开了还没找到)/ 'paused' / 'mismatch' 都不算过。 */
  function checkProblems(check: RebaseCopyCheck | null): { key: string; detail: string }[] {
    if (!check) return [{ key: 'sandbox', detail: 'the copy could not be checked in the sandbox' }]
    if (check.setupError) return [{ key: 'setup', detail: `the copy failed to start: ${check.setupError.slice(0, 200)}` }]
    const bad = check.hooks.filter((h) => !h.optional && h.kind !== 'style' && h.status !== 'ok')
    const out = bad.map((h) => ({ key: 'hook', detail: `${h.kind} → ${h.base} ${h.target}${h.selector ? ` ${h.selector}` : ''}: ${h.status}` }))
    if (!check.hooks.length && !['running', 'partial'].includes(check.state)) out.push({ key: 'state', detail: `the copy is ${check.state}` })
    return out
  }

  async function verify(jobId: string, evidence: AddonRebaseHook[] | AddonRebaseBaseline | null): Promise<RebaseJob | { error: string }> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { error: 'no such job' }
    return serial(jobId, async () => {
      if (!['running', 'waiting-approval', 'verifying', 'failed', 'interrupted'].includes(j.phase)) return j
      j.phase = 'verifying'
      staleVerified.delete(j.id) // 这一趟里核的:不再当上次留下的降回去
      delete j.reverify
      await save(j)
      const t = await touched(j)
      if (t.length) {
        j.phase = 'void'
        j.failure = { code: 'touched', detail: t.join(',') }
        await save(j)
        return j
      }
      const problems = await staticProblems(j)
      const copyDigest = await copyDigestOf(j)
      if (!copyDigest) problems.push({ key: 'digest', detail: 'the copy can\'t be fingerprinted (links or unreadable files)' })
      const installedManifest = await readJson(join(j.source.dir, 'manifest.json'))
      const copyManifest = await readJson(join(copyDir(j), 'manifest.json'))
      const installedSamples = installedManifest?.samples ? await readSamplesFile(j.source.dir).catch(() => null) : null
      const copySamples = copyManifest?.samples ? await readSamplesFile(copyDir(j)).catch(() => null) : null
      // 基线:装着的那份在同一个沙箱里对着新版原插件跑出来的挂接清单;沙箱里没起来时用主窗挂接表那份(渲染层带来);都没有 = 不知道
      const saved = requiredHookBaseline(evidence)
      const deep = copyManifest?.deep !== undefined
      const complete = saved && saved.digest === j.installedDigest && saved.hooks.every(h => h.base === j.bases[0]?.id)
      const installedHooks = deep ? complete ? saved.hooks : null : Array.isArray(evidence) ? evidence : null
      if (deep && !complete && !problems.length) {
        problems.push({ key: 'required-baseline', detail: 'Cannot verify the deep copy without a complete snapshot of required hooks for the installed add-on digest.' })
      }
      const views0 = viewsOf(installedHooks)
      const base = problems.some((p) => ['manifest', 'id', 'extends'].includes(p.key)) ? null : await sandboxRun(j, j.source.dir, views0, null)
      if (copyManifest?.deep !== undefined && base?.staged !== j.installedDigest) {
        problems.push({ key: 'deep', detail: 'the installed add-on changed during verification' })
      }
      const baseline: AddonRebaseHook[] | null = base?.check && !base.check.setupError && base.check.hooks.length
        ? base.check.hooks.map(({ status: _s, ...h }) => h) : installedHooks
      let check: RebaseCopyCheck | null = null
      let samples: RebaseVerify['samples'] = { source: 'none', result: 'none' }
      if (!problems.length) {
        const run = await sandboxRun(j, copyDir(j), viewsOf(baseline, installedHooks), installedSamples ?? copySamples)
        check = run.check
        if (run.error) problems.push({ key: 'sandbox', detail: run.error })
        if (run.staged !== copyDigest) problems.push({ key: 'copy-changed', detail: 'the copy changed while it was being checked' })
        if (run.samples) {
          samples = { source: installedSamples ? 'installed' : 'copy', ...run.samples }
          // 原样例因为原插件改了命令名跑不了:才换副本里的那份(卡面另写「样例也改了 N 条」)
          if (installedSamples && copySamples && run.samples.result === 'failed' && run.samples.missingCommand) {
            const again = await sandboxRun(j, copyDir(j), [], copySamples)
            if (again.samples) samples = { source: 'copy', ...again.samples }
            if (again.staged !== copyDigest) problems.push({ key: 'copy-changed', detail: 'the copy changed while it was being checked' })
          }
          delete (samples as { missingCommand?: boolean }).missingCommand
          if (samples.result === 'failed') problems.push({ key: 'samples', detail: samples.detail ?? 'a sample failed' })
          if (samples.result === 'unrunnable') problems.push({ key: 'samples-unrunnable', detail: samples.detail ?? 'the samples could not run' })
        }
        problems.push(...checkProblems(check))
        if (!problems.length && copyManifest?.deep !== undefined) {
          const trial = await o.enqueue(() => o.sandbox.deepTrial(copyDir(j))).catch(() => null)
          if (!trial?.ok || trial.blocked) problems.push({ key: 'deep', detail: trial?.blocked ?? (trial && !trial.ok ? trial.reason : 'deep trial unavailable') })
          if (await copyDigestOf(j) !== copyDigest) problems.push({ key: 'copy-changed', detail: 'the copy changed during the deep trial' })
        }
      }
      const changes = compareAddonRebase(
        { hooks: baseline, manifest: installedManifest, samplesText: installedSamples },
        { hooks: check ? check.hooks.map(({ status: _s, ...h }) => h) : null, manifest: copyManifest, samplesText: copySamples },
      )
      const liveChanges = installedHooks && installedHooks !== baseline && check ? compareAddonRebase(
        { hooks: installedHooks, manifest: installedManifest, samplesText: installedSamples },
        { hooks: check.hooks, manifest: copyManifest, samplesText: copySamples },
      ) : undefined
      if (changes.demoted.length || liveChanges?.demoted.length || changes.declarations.some(x => /^overlay\..+ optional$/.test(x))) {
        problems.push({ key: 'required', detail: 'the copy made a required hook optional' })
      }
      if (copyManifest?.deep !== undefined && (!base?.check || base.check.setupError || changes.lost.some(h => !h.optional) || liveChanges?.lost.some(h => !h.optional))) {
        problems.push({ key: 'required', detail: 'could not verify all required hooks of the installed deep add-on' })
      }
      if (samples.source === 'copy') changes.samplesChanged = Math.max(changes.samplesChanged, samplesChangedCount(installedSamples, copySamples))
      // 第 5 期第 6 步「多了什么」:开关开着时,副本比装着的那份多带的技能和引擎插件(两边的包都读得出来才算;读不出来 = 不写)
      if (o.addonEngineEnabled?.()) {
        const [was, now] = await Promise.all([readPluginBundle(j.source.dir, { strict: true }), readPluginBundle(copyDir(j), { strict: true })].map((p) => p.then((b) => b ?? null, () => undefined)))
        if (was !== undefined && now !== undefined) {
          const skills = (now?.skills ?? []).filter((x) => !(was?.skills ?? []).includes(x))
          const enginePlugins = (now?.enginePlugins ?? []).filter((x) => !(was?.enginePlugins ?? []).includes(x))
          if (skills.length || enginePlugins.length) changes.engine = { skills, enginePlugins }
        }
      }
      // 核对期间又被动过:作废(核对花了几十秒)
      const t2 = await touched(j)
      if (t2.length) { j.phase = 'void'; j.failure = { code: 'touched', detail: t2.join(',') }; await save(j); return j }
      j.verify = { at: now(), copyDigest: copyDigest ?? '', pass: !problems.length, problems, check, samples, changes }
      j.phase = problems.length ? 'failed' : 'ready'
      if (problems.length) j.failure = { ...(j.failure ?? {}), code: j.failure?.code === 'cannot' ? 'cannot' : 'checks', detail: problems[0].detail }
      await save(j)
      o.log(`[addon-rebase] job ${j.id}: ${j.phase}${problems.length ? ` (${problems.map((p) => p.key).join(',')})` : ''}`)
      return j
    })
  }

  /** 逐文件把 from 的那组文件写到 to(开发副本换上 / 换回):先删 to 里多出来的,再写(大小写不分的盘上「Foo.js → foo.js」
   *  先写后删会把新文件当旧名删掉;Codex 12-11 P1-6)。skip 里的目录两边都不碰。 */
  async function applyFiles(from: string, to: string, skip: readonly string[]): Promise<void> {
    const a = await digestFiles(from, skip)
    const b = await digestFiles(to, skip)
    if (!a || !b) throw new RebaseError('files', 'the files could not be listed')
    const want = new Map(a.map((f) => [f.path, f.bytes]))
    const current = new Map(b.map((f) => [f.path, f.bytes]))
    for (const f of b) if (!want.has(f.path)) await rm(join(to, ...f.path.split('/')), { force: true })
    // 目标里没有的文件夹(删空了的)也拿掉,深的先:文件夹换成同名文件、只改大小写的文件夹名(大小写不敏感的盘上
    // 不拿掉就还是旧的写法)都靠这一步。里面还有跳过的东西(.git、node_modules)就不空,rmdir 失败照旧留着
    const parentsOf = (list: Iterable<string>): Set<string> => {
      const out = new Set<string>()
      for (const p of list) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join('/')) }
      return out
    }
    const keepDirs = parentsOf(want.keys())
    const gone = [...parentsOf(b.map((f) => f.path))].filter((d) => !keepDirs.has(d)).sort((x, y) => y.split('/').length - x.split('/').length)
    for (const d of gone) await rmdir(join(to, ...d.split('/'))).catch(() => {})
    for (const [p, bytes] of want) {
      if (current.get(p)?.equals(bytes)) continue
      const out = join(to, ...p.split('/'))
      await mkdir(dirname(out), { recursive: true })
      // 原文件名可能已经达到单段长度上限，换回留底时也要能写临时文件。
      const tmp = join(dirname(out), `.rebase-${randomBytes(8).toString('hex')}.tmp`)
      const handle = await open(tmp, 'wx')
      try {
        await handle.writeFile(bytes).finally(() => handle.close())
        await rename(tmp, out)
      } catch (e) {
        await rm(tmp, { force: true }).catch((cleanupError) => o.log(`[addon-rebase] temporary file cleanup deferred: ${msgOf(cleanupError)}`))
        throw e
      }
    }
  }

  /** 整目录换(手动装的 / 商店来的):next 先拷到 dir 旁边的点开头临时目录、核摘要;挪之前最后再核一次 dir 还是 expectCur
   *  (拷的那一阵商店可能刚装了新版:那就不动它);再两次同盘 rename,旧的挪到 keep。 */
  async function replaceDir(dir: string, next: string, keep: string, expectNext: string, expectCur: string): Promise<void> {
    const stage = join(dirname(dir), `.${basename(dir)}.rebase-${randomBytes(4).toString('hex')}`)
    await registerStage(stage)
    try {
      await copyTreeStrict(next, stage)
      if ((await addonFolderDigest(stage)) !== expectNext) throw new RebaseError('stage', 'the staged copy does not match what was checked')
      await rm(keep, { recursive: true, force: true })
      if ((await addonFolderDigest(dir)) !== expectCur) throw new RebaseError('changed', 'the add-on folder changed just now; nothing was replaced')
      await rename(dir, keep)
      try { await rename(stage, dir) } catch (e) { await rename(keep, dir); throw e }
    } finally {
      await releaseStage(stage)
    }
  }

  /** 装着的那份还在开始时认出的那个位置(作业文件和副本挨着放:不信 job.json 里写的路径,每次动手前按来源重新认一遍)。 */
  async function sourceStillValid(j: RebaseJob): Promise<boolean> {
    if (j.source.kind === 'dev') {
      const root = await o.devRootOf(j.addon.id).catch(() => null)
      return !!root && root === j.source.dir
    }
    const folder = j.source.folder ?? ''
    if (!SAFE_FOLDER(folder) || (j.source.kind === 'market') !== /^market-/.test(folder)) return false
    const plugins = join(o.forsionHome(), 'plugins')
    const st = await lstat(join(plugins, folder)).catch(() => null)
    if (!st || !st.isDirectory()) return false
    const [pr, dir] = await Promise.all([realpath(plugins).catch(() => null), realpath(join(plugins, folder)).catch(() => null)])
    return !!pr && dir === join(pr, folder) && dir === j.source.dir
  }

  const devDigest = (dir: string): Promise<string | undefined> => projectTreeDigest(dir, [...REBASE_DEV_SKIP])

  /** 收拾时的落点核对(同 sourceStillValid,但装着的那份此刻可以不在:换到一半它正挪在留底里)。 */
  async function destinationValid(j: RebaseJob): Promise<boolean> {
    if (j.source.kind === 'dev') {
      const root = await o.devRootOf(j.addon.id).catch(() => null)
      return !!root && root === j.source.dir
    }
    const folder = j.source.folder ?? ''
    if (!SAFE_FOLDER(folder) || (j.source.kind === 'market') !== /^market-/.test(folder)) return false
    const pr = await realpath(join(o.forsionHome(), 'plugins')).catch(() => null)
    if (!pr || j.source.dir !== join(pr, folder)) return false
    const st = await lstat(j.source.dir).catch(() => null)
    return !st || st.isDirectory()
  }

  /** 换上 / 换回做到一半进程没了(load 时调;也在「不要」前调):把装着的那份收拾回一个完整的状态。
   *  整目录换:原位没了 → 从 backup(换上中断)/ swapped-out(换回中断)挪回去。开发副本:原位既不是副本也不是原样 → 用留底写回原样。 */
  async function recover(j: RebaseJob): Promise<AddonRebaseStuck | undefined> {
    const t = j.txn
    stuck.delete(j.id)
    if (!t) return undefined
    const backup = join(jobDir(j.id), 'backup')
    const out = join(jobDir(j.id), 'swapped-out')
    // 往哪儿写先核:开发副本 = 这个拓展此刻的开发目录;装着的 = plugins/<文件夹>(此刻可能正挪在留底里、不在);对不上就一个字节不动、记号留着
    if (!(await destinationValid(j))) { o.log(`[addon-rebase] job ${j.id}: recovery skipped: the add-on's place no longer matches the job`); return undefined }
    // 记号因摘要算不出而留着(⑥):只这三处 —— 项目 / 原位的那份 / 商店重装的留底读不全;原位不在、要挪回去的那份残了不算
    // (那时唯一的一份在留底里,放了记号它 7 天后会被清掉)
    const unreadable = (): AddonRebaseStuck => { stuck.set(j.id, 'digest-unreadable'); return 'digest-unreadable' }
    if (j.source.kind === 'dev') {
      const cur = await devDigest(j.source.dir)
      // 项目此刻的摘要算不出来 = 不知道它是什么样,不拿留底去盖(不知道 ≠ 不同):记号留着,下次再判
      if (cur === undefined) { o.log(`[addon-rebase] job ${j.id}: recovery deferred: the project can't be fingerprinted now`); return unreadable() }
      if (cur !== j.verify?.copyDigest && cur !== j.installedDigest && (await devDigest(backup)) === j.installedDigest) await applyFiles(backup, j.source.dir, REBASE_DEV_SKIP)
    } else if (!(await exists(j.source.dir))) {
      const from = t.op === 'swap' ? backup : out
      // 挪回去的那份也先核:换上途中断的 = 开始时装着的那份;换回途中断的 = 换上的副本。残了就不拿它当「装着的」
      const expect = t.op === 'swap' ? j.installedDigest : j.verify?.copyDigest
      if (await exists(from)) {
        if ((await addonFolderDigest(from)) !== expect) { o.log(`[addon-rebase] job ${j.id}: recovery skipped: the folder to move back is incomplete`); return undefined }
        await rename(from, j.source.dir)
      }
    }
    if (j.source.kind !== 'dev' && !(await exists(j.source.dir))) { o.log(`[addon-rebase] job ${j.id}: recovery left the add-on missing; keeping the journal`); return undefined }
    const now = await installedDigestOf(j.source.kind, j.source.dir)
    // 定终态要用的摘要算不出来 = 不知道(契约:算不出来 ≠ 不同):记号和留底都留着、阶段不动,下次载入再判。以前照样清掉记号,
    // 作业留在 dismissed,7 天后的清扫连唯一的留底一起删(12-12 返修 E,R1 P0-2)。prune 不碰带记号的作业
    const deferred = (what: string): AddonRebaseStuck => { o.log(`[addon-rebase] job ${j.id}: recovery deferred: ${what} can't be fingerprinted now; keeping the journal`); return unreadable() }
    if (now === undefined) return deferred('the add-on folder')
    if (j.source.kind === 'dev' && now !== j.installedDigest && now !== j.verify?.copyDigest) {
      // 可读但不完整的项目不能走「就用现在这份」，否则唯一完整的留底会被清扫。
      throw new RebaseError('apply', 'recovery left the project incomplete; keeping the journal')
    }
    if (t.op === 'swap') {
      // 商店重装留的底(origin)不是适配:不带 storeOrigin(installedDigest 是重装前那份,不是商店的包)
      if (now === j.verify?.copyDigest && now !== j.installedDigest) { j.phase = 'swapped'; j.swap = { at: t.at, ...(j.source.kind === 'market' && !j.origin ? { storeOrigin: { version: j.addon.version, digest: j.installedDigest } } : {}) } }
      // 商店重装留的底:原位后来又被别的换掉了(既不是重装前那份也不是商店的包),底就是重装前那份唯一的一份 → 照「留最近 2 次」留着,不当作废扫掉
      else if (j.origin && now !== j.installedDigest) {
        const kept = await addonFolderDigest(backup)
        if (kept === undefined && (await exists(backup))) return deferred('the kept copy')
        if (kept === j.installedDigest) { j.phase = 'swapped'; j.swap = { at: t.at } }
      }
    } else if (now === j.installedDigest) {
      j.phase = 'restored'
      j.failure = { code: 'user' }
    }
    delete j.txn
    // 商店重装没换成(原位还是重装前那份):没有要写回的记录
    if (j.phase !== 'swapped') delete j.pendingRecords
    await save(j)
    if (j.phase === 'restored') await cleanRestoredCopies(j)
    o.log(`[addon-rebase] job ${j.id}: recovered an interrupted ${t.op} (now ${j.phase})`)
    return undefined
  }

  /** 清理在退回记账之后进行；Windows 上仍打开的文件留给作业清扫。 */
  async function cleanRestoredCopies(j: RebaseJob): Promise<void> {
    const remove = (dir: string) => rm(dir, { recursive: true, force: true })
      .catch((e) => o.log(`[addon-rebase] job ${j.id}: restore cleanup deferred: ${msgOf(e)}`))
    await remove(join(jobDir(j.id), 'backup'))
    const out = join(jobDir(j.id), 'swapped-out')
    // 只删确认是刚挪出来的副本；要是有别的内容落在这里，就留着。
    const copyDigest = j.verify?.copyDigest
    if (j.source.kind !== 'dev' && copyDigest && (await addonFolderDigest(out)) === copyDigest) await remove(out)
  }

  async function swap(jobId: string, records?: RebaseRecords | null): Promise<{ ok: true; job: RebaseJob } | { ok: false; code: string; error: string; job?: RebaseJob }> {
    await load()
    if (!o.addonsEnabled()) return { ok: false, code: 'off', error: 'Plugin add-ons are switched off' }
    const j = jobs.get(jobId)
    if (!j) return { ok: false, code: 'missing', error: 'no such job' }
    return serial(jobId, () => locked(j, async () => {
      if (j.phase !== 'ready' || !j.verify?.pass || j.txn) return { ok: false, code: 'not-ready', error: 'this adaptation has not passed the checks', job: j }
      if (!(await sourceStillValid(j))) return { ok: false, code: 'source', error: 'the add-on is no longer where the adaptation started', job: j }
      // 点的那一刻再核一遍:装着的那份、原插件同开始时;副本同核对时
      const t = await touched(j)
      const cd = await copyDigestOf(j)
      if (t.length || cd !== j.verify.copyDigest) {
        j.phase = 'expired'
        j.failure = { code: 'expired', detail: [...t, ...(cd !== j.verify.copyDigest ? ['copy'] : [])].join(',') }
        await save(j)
        return { ok: false, code: 'expired', error: 'the add-on, its base plugin or the copy changed since the adaptation started', job: j }
      }
      const problems = await staticProblems(j)
      if (problems.length) {
        j.phase = 'failed'; j.failure = { code: 'checks', detail: problems[0].detail }; await save(j)
        return { ok: false, code: 'checks', error: problems.map((p) => p.detail).join('; '), job: j }
      }
      const backup = join(jobDir(j.id), 'backup')
      // 渲染层那份记录的原文:换回时交回去(放在作业目录,不在包目录)。存不下 = 不换(换回时就写不回去了)
      if (records) {
        try { await writeFile(join(jobDir(j.id), 'records.json'), JSON.stringify(records)) } catch (e) { return { ok: false, code: 'io', error: `the records could not be kept: ${msgOf(e)}`, job: j } }
      }
      try {
        if (j.source.kind === 'dev') {
          // 先把要写的那一份定下来(副本此刻可能还有人在改):拷到作业目录里、核摘要,再从它写
          const stage = join(jobDir(j.id), 'stage')
          await rm(stage, { recursive: true, force: true })
          await copyTreeStrict(copyDir(j), stage, REBASE_DEV_SKIP)
          if ((await devDigest(stage)) !== j.verify.copyDigest) { await rm(stage, { recursive: true, force: true }); throw new RebaseError('stage', 'the copy changed just now') }
          await rm(backup, { recursive: true, force: true })
          await copyTreeStrict(j.source.dir, backup, REBASE_DEV_SKIP)
          if ((await devDigest(backup)) !== j.installedDigest) throw new RebaseError('changed', 'the project changed just now; nothing was replaced')
          j.txn = { op: 'swap', at: now() }
          await save(j)
          try {
            await applyFiles(stage, j.source.dir, REBASE_DEV_SKIP)
            // 写完再核一遍:没落成核过的那一份(半新半旧)就当没换成,用留底写回去
            if ((await devDigest(j.source.dir)) !== j.verify.copyDigest) throw new RebaseError('apply', 'the project did not end up matching the checked copy')
          } catch (e) {
            await applyFiles(backup, j.source.dir, REBASE_DEV_SKIP).catch(() => {})
            throw e
          } finally {
            // 暂存文件被占用时仍要把换上结果交给渲染层，成功后它才会重载并复查。
            await rm(stage, { recursive: true, force: true, maxRetries: 3 })
              .catch((e) => o.log(`[addon-rebase] job ${j.id}: stage cleanup deferred: ${msgOf(e)}`))
          }
        } else {
          j.txn = { op: 'swap', at: now() }
          await save(j)
          await replaceDir(j.source.dir, copyDir(j), backup, j.verify.copyDigest, j.installedDigest)
        }
      } catch (e) {
        o.log(`[addon-rebase] job ${j.id}: swap failed: ${msgOf(e)}`)
        if (j.txn) await recover(j).catch(() => {})
        return { ok: false, code: e instanceof RebaseError ? e.code : 'io', error: msgOf(e), job: j }
      }
      delete j.txn
      j.phase = 'swapped'
      j.swap = { at: now(), ...(j.source.kind === 'market' ? { storeOrigin: { version: j.addon.version, digest: j.installedDigest } } : {}) }
      delete j.failure
      await save(j)
      await prune(lockKey(j)).catch(() => {}) // 只清自己这个文件夹的(拿着的是这一把锁)
      o.log(`[addon-rebase] job ${j.id}: swapped in`)
      return { ok: true, job: j }
    }))
  }

  /** 换回(换上后没过 / 用户「退回适配前」):只在当前那份还是副本时换;别的东西盖过(商店更新了)就不动。
   *  留底先核:必须就是开始时装着的那份(留底残了不拿它去盖)。 */
  async function restore(jobId: string, why: 'post-check' | 'user', detail?: string): Promise<{ ok: boolean; code?: string; error?: string; job?: RebaseJob; records?: RebaseRecords | null }> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { ok: false, code: 'missing', error: 'no such job' }
    return serial(jobId, () => locked(j, async () => {
      if (j.phase !== 'swapped' || !j.verify || j.txn) return { ok: false, code: 'not-swapped', error: 'nothing to restore', job: j }
      if (!(await sourceStillValid(j))) return { ok: false, code: 'source', error: 'the add-on is no longer where it was swapped in', job: j }
      const backup = join(jobDir(j.id), 'backup')
      if (!(await exists(backup)) || j.swap?.backupPruned) return { ok: false, code: 'no-backup', error: 'the copy kept before the swap is gone', job: j }
      const kept = await installedDigestOf(j.source.kind, backup)
      if (kept !== j.installedDigest) return { ok: false, code: 'no-backup', error: 'the copy kept before the swap is incomplete', job: j }
      const cur = await installedDigestOf(j.source.kind, j.source.dir)
      if (cur !== j.verify.copyDigest) return { ok: false, code: 'changed', error: 'the add-on changed since it was swapped in; not restoring over it', job: j }
      const out = join(jobDir(j.id), 'swapped-out')
      try {
        j.txn = { op: 'restore', at: now() }
        await save(j)
        if (j.source.kind === 'dev') {
          await applyFiles(backup, j.source.dir, REBASE_DEV_SKIP)
          if ((await devDigest(j.source.dir)) !== j.installedDigest) throw new RebaseError('apply', 'the project did not end up matching the copy kept before the swap')
        } else await replaceDir(j.source.dir, backup, out, j.installedDigest, j.verify.copyDigest)
      } catch (e) {
        await recover(j).catch(() => {})
        return { ok: false, code: e instanceof RebaseError ? e.code : 'io', error: msgOf(e), job: j }
      }
      delete j.txn
      // 记录原文留到作业被清时一起删:渲染层这次没写成,下次还能再要
      const records = sanitizeRebaseRecords(await readJson(join(jobDir(j.id), 'records.json')), j.addon.id)
      j.phase = 'restored'
      j.failure = { code: why === 'post-check' ? 'post-check' : 'user', ...(detail ? { detail: detail.slice(0, 400) } : {}) }
      delete j.pendingRecords // 「退回重装前」:重装前那份回来了,不再写回
      await save(j)
      await cleanRestoredCopies(j)
      o.log(`[addon-rebase] job ${j.id}: restored (${why})`)
      return { ok: true, job: j, records }
    }))
  }

  /** 渲染层报会话的进展(只收那几种;别的阶段由这里定)。 */
  async function report(jobId: string, patch: { phase?: RebasePhase; sessionId?: string; failure?: { code: string; detail?: string; tangu?: string }; inbox?: string; noticed?: string }): Promise<RebaseJob | null> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return null
    return serial(jobId, async () => {
      if (patch.sessionId && !j.sessionId && /^[A-Za-z0-9_-]{1,80}$/.test(patch.sessionId)) j.sessionId = patch.sessionId
      if (patch.inbox && /^[A-Za-z0-9_-]{1,80}$/.test(patch.inbox) && !j.inbox.includes(patch.inbox)) j.inbox = [...j.inbox, patch.inbox].slice(-20)
      if (patch.noticed && /^[a-z-]{1,24}$/.test(patch.noticed)) j.noticed = patch.noticed
      if (patch.phase && RENDERER_PHASES.includes(patch.phase) && (ACTIVE.includes(j.phase) || (patch.phase === 'failed' && j.phase === 'interrupted'))) {
        j.phase = patch.phase
        if (patch.failure) j.failure = { code: String(patch.failure.code).slice(0, 40), ...(patch.failure.detail ? { detail: String(patch.failure.detail).slice(0, 400) } : {}), ...(patch.failure.tangu ? { tangu: String(patch.failure.tangu).slice(0, 400) } : {}) }
      } else if (patch.failure?.tangu && ACTIVE.includes(j.phase)) {
        j.failure = { ...(j.failure ?? { code: 'note' }), tangu: String(patch.failure.tangu).slice(0, 400) }
      }
      await save(j)
      return j
    })
  }

  /** 「不要」:删副本、清记录。换上了的不走这里(要退回走 restore)。 */
  async function dismiss(jobId: string): Promise<{ ok: boolean; job?: RebaseJob }> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { ok: false }
    return serial(jobId, () => locked(j, async () => {
      if (j.txn) await recover(j)
      if (j.phase === 'swapped' || j.txn) return { ok: false, job: j }
      await rm(join(jobDir(j.id), 'copy'), { recursive: true, force: true })
      await rm(join(jobDir(j.id), 'backup'), { recursive: true, force: true })
      j.phase = 'dismissed'
      delete j.verify
      await save(j)
      return { ok: true, job: j }
    }))
  }

  /** 「看改了什么」:逐文件前后(装着的那份 —— 换上了就是留的底 ↔ 副本)。只给文本,单个 ≤ 256 KB,合计 ≤ 2 MB。 */
  async function diff(jobId: string): Promise<{ files: { path: string; status: 'added' | 'removed' | 'changed'; before?: string; after?: string; binary?: boolean }[] } | { error: string }> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { error: 'no such job' }
    const before = j.phase === 'swapped' || j.phase === 'restored' ? (await exists(join(jobDir(j.id), 'backup')) ? join(jobDir(j.id), 'backup') : j.source.dir) : j.source.dir
    const skip = j.source.kind === 'dev' ? [...REBASE_DEV_SKIP] : []
    const a = await digestFiles(before, skip)
    const b = await digestFiles(copyDir(j), skip)
    if (!a || !b) return { error: 'the files could not be read' }
    const A = new Map(a.map((f) => [f.path, f.bytes]))
    const B = new Map(b.map((f) => [f.path, f.bytes]))
    const text = (buf: Buffer | undefined): string | undefined => {
      if (!buf) return undefined
      if (buf.length > 256 * 1024 || buf.includes(0)) return undefined
      return buf.toString('utf8')
    }
    let budget = 2 * 1024 * 1024
    const files: { path: string; status: 'added' | 'removed' | 'changed'; before?: string; after?: string; binary?: boolean }[] = []
    for (const p of [...new Set([...A.keys(), ...B.keys()])].sort()) {
      const x = A.get(p)
      const y = B.get(p)
      if (x && y && x.equals(y)) continue
      const status = !x ? 'added' : !y ? 'removed' : 'changed'
      const bt = text(x)
      const at = text(y)
      const binary = (x && bt === undefined) || (y && at === undefined)
      const size = (bt?.length ?? 0) + (at?.length ?? 0)
      if (binary || size > budget) { files.push({ path: p, status, binary: true }); continue }
      budget -= size
      files.push({ path: p, status, ...(bt !== undefined ? { before: bt } : {}), ...(at !== undefined ? { after: at } : {}) })
    }
    return { files }
  }

  /** 换上过的拓展(每个拓展取最近一次换上):
   *  adapted = 当前文件夹就是换上的那份副本(摘要相同);回到原样 / 被别的(商店新版、手改)盖了 → false;摘要算不出 → 保留 true。
   *  canRestore = 还能「退回适配前」(adapted 且留的底还在)。storeOrigin = 商店来源换上前的商店版本和包摘要(C5 用)。 */
  async function swapped(): Promise<Record<string, SwappedInfo>> {
    await load()
    const byAddon = new Map<string, RebaseJob[]>()
    for (const j of jobs.values()) if (j.phase === 'swapped' && j.swap) byAddon.set(j.addon.id, [...(byAddon.get(j.addon.id) ?? []), j])
    const out: Record<string, SwappedInfo> = {}
    for (const [id, list] of byAddon) {
      // 最近一次换上(或商店重装留底)的那条;文件夹此刻正是更早那条换上的那份(回退到了适配的那版)时认那一条
      list.sort((a, b) => (b.swap!.at ?? 0) - (a.swap!.at ?? 0))
      const digests = new Map<string, string | undefined>()
      const digestOf = async (j: RebaseJob): Promise<string | undefined> => {
        const k = `${j.source.kind}:${j.source.dir}`
        if (!digests.has(k)) digests.set(k, await installedDigestOf(j.source.kind, j.source.dir))
        return digests.get(k)
      }
      let j = list[0]
      for (const x of list) { const d = await digestOf(x); if (d !== undefined && d === x.verify?.copyDigest) { j = x; break } }
      const cur = await digestOf(j)
      const kept = !j.swap!.backupPruned && (await exists(join(jobDir(j.id), 'backup')))
      // 商店重装留的底:文件夹是商店的包,不亮「本机适配过」;还是那份商店的包、底还在 → 能「退回重装前」
      if (j.origin === 'store-reinstall') { out[id] = { jobId: j.id, kind: j.source.kind, at: j.swap!.at, adapted: false, canRestore: kept && cur !== undefined && cur === j.verify?.copyDigest, reinstalled: true }; continue }
      const adapted = cur === undefined || cur === j.verify?.copyDigest
      const canRestore = adapted && cur !== undefined && kept
      out[id] = { jobId: j.id, kind: j.source.kind, at: j.swap!.at, adapted, canRestore, ...(j.swap!.storeOrigin ? { storeOrigin: { ...j.swap!.storeOrigin } } : {}) }
    }
    return out
  }

  /** 商店装这个文件夹之前问:有没有换上过的作业。'unknown' = 作业记录读不全(按有处理,宁可多留一份底)。
   *  先 ready()(别在文件夹锁里头一次载入:载入时的收拾要拿同一把锁)。 */
  async function storeRecord(folder: string): Promise<StoreRecord> {
    assertLoaded()
    const mine = [...jobs.values()].filter((j) => j.source.kind === 'market' && j.source.folder === folder)
    // 'adapted' = 文件夹此刻正是哪次换上的副本(商店出新版时它进旧版、可以换掉版本库里同版本号的那份)
    const adaptations = mine.filter((j) => j.phase === 'swapped' && !j.origin && j.verify?.copyDigest)
    if (adaptations.length) {
      const cur = await addonFolderDigest(join(o.forsionHome(), 'plugins', folder))
      if (cur && adaptations.some((j) => j.verify!.copyDigest === cur)) return 'adapted'
    }
    if (mine.some((j) => j.phase === 'swapped' || j.txn)) return 'yes'
    return unreadable ? 'unknown' : 'no'
  }
  /** 商店那边在文件夹锁里调:载入(载入时的收拾要拿同一把锁)必须已经在锁外做完。 */
  function assertLoaded(): void {
    if (!loadDone) throw new RebaseError('not-ready', 'add-on jobs are not loaded yet (call ready() before taking the folder lock)')
  }

  /** 商店同版本重装(调用方已经拿着这个文件夹的锁、已经 ready()):把商店的包解进旁边的点开头目录、核摘要;
   *  和装着的那份一样 → 什么都不动;否则落一条 origin = 'store-reinstall' 的作业(txn 先落盘),装着的 → 它的 backup、
   *  解好的 → 原位(同盘两次 rename)。中途失败:挪回去、不留作业;rename 之间被杀 → 下次载入时 recover。 */
  async function storeReinstall(req: StoreReinstallRequest): Promise<StoreReinstallResult> {
    assertLoaded()
    if (!SAFE_FOLDER(req.folder) || !/^market-/.test(req.folder) || !PKG_ID.test(req.packageId)) throw new RebaseError('source', 'not a Store add-on folder')
    const pr = await realpath(join(o.forsionHome(), 'plugins'))
    const dir = join(pr, req.folder)
    const st = await lstat(dir).catch(() => null)
    if (!st || !st.isDirectory()) throw new RebaseError('source', 'the add-on folder is missing (or is a link)')
    const stage = join(pr, `.${req.folder}.reinstall-${randomBytes(4).toString('hex')}`)
    // 登记不上 = 留底那一侧写不进(和下面留底槽写不进同源):报 'slot',什么都还没动
    try { await registerStage(stage) } catch (e) { throw new RebaseError('slot', `the copy that is installed can't be kept (the backup folder can't be written), so nothing was replaced: ${msgOf(e)}`) }
    try {
      await req.extract(stage)
      const storeDigest = await addonFolderDigest(stage)
      if (!storeDigest) throw new RebaseError('digest', 'the Store package can\'t be fingerprinted; nothing was replaced')
      const cur = await addonFolderDigest(dir)
      if (!cur) throw new RebaseError('digest', 'the installed add-on can\'t be fingerprinted (links or unreadable files); nothing was replaced')
      if (cur === storeDigest) return { kept: false }
      // 重装前装着的正是哪次换上的副本:换上之前的本机记录交回渲染层写回去(同「退回适配前」);别的情况不动记录
      const adaptation = [...jobs.values()].filter((j) => j.phase === 'swapped' && !j.origin && j.source.kind === 'market' && j.source.folder === req.folder && j.verify?.copyDigest === cur)
        .sort((a, b) => (b.swap?.at ?? 0) - (a.swap?.at ?? 0))[0]
      const records = adaptation ? sanitizeRebaseRecords(await readJson(join(jobDir(adaptation.id), 'records.json')), adaptation.addon.id) : null
      const id = randomBytes(8).toString('hex')
      const j: RebaseJob = {
        v: 1, id, addon: { id: req.addonId, packageId: req.packageId, name: String(req.name || req.packageId).slice(0, 120), version: req.version },
        source: { kind: 'market', dir, folder: req.folder }, copyDir: join(jobDir(id), 'copy'), bases: [], installedDigest: cur, reason: 'mismatch',
        createdAt: now(), updatedAt: now(), phase: 'dismissed', inbox: [], origin: 'store-reinstall',
        // ⑩ 要写回的记录和记号同一次落盘:窗口在写回前关了,下次启动 pendingRecords 还拿得到
        ...(records ? { pendingRecords: { records, since: req.records ?? null } } : {}),
        verify: { at: now(), copyDigest: storeDigest, pass: true, problems: [], check: null, samples: { source: 'none', result: 'none' }, changes: { baseline: 'unknown', lost: [], demoted: [], added: [], retargeted: [], declarations: [], samplesChanged: 0 } },
      }
      try {
        await mkdir(jobDir(id), { recursive: true })
        // 记录原文存不下 = 不重装(「退回重装前」时就交不回去了)
        if (req.records) await writeFile(join(jobDir(id), 'records.json'), JSON.stringify(req.records))
        j.txn = { op: 'swap', at: now() }
        await save(j)
      } catch (e) {
        jobs.delete(id)
        await rm(jobDir(id), { recursive: true, force: true }).catch(() => {})
        // 留底槽写不进(还没挪任何目录):报错、目录不动、这次不装。不报 'untouched' —— 商店那边「不知道」时会因它回落原地解压,
        // 而记录读不全往往和槽写不进同源(根目录读写不了),正是最可能藏着适配那份的时候
        throw new RebaseError('slot', `the copy that is installed can't be kept (the backup folder can't be written), so nothing was replaced: ${msgOf(e)}`)
      }
      const backup = join(jobDir(id), 'backup')
      try {
        await renameRetry(dir, backup)
        try { await renameRetry(stage, dir) } catch (e) { await renameRetry(backup, dir); throw e }
      } catch (e) {
        await recover(j).catch(() => {})
        // 挪回去了(装着的还是重装前那份、底不在)→ 这条作业不留
        if (!j.txn && (await addonFolderDigest(dir)) === cur && !(await exists(backup))) {
          await rm(jobDir(id), { recursive: true, force: true }); jobs.delete(id); o.broadcast(views())
          throw new RebaseError('untouched', msgOf(e)) // 挪回去了、作业也撤了:装着的那份原样
        }
        // 没挪回去:装着的那份正挪在这条作业的留底里(记号在盘上,下次载入的收拾挪回去)。按实际报,不让商店那边说成「什么都没换」(返修 E 第 8 条)
        throw new RebaseError('moved', `the installed copy was moved aside and could not be put back yet; it is kept in add-on job ${id} and the next start puts it back: ${msgOf(e)}`)
      }
      delete j.txn
      j.phase = 'swapped'
      j.swap = { at: now() }
      // 两次 rename 都成了:商店那份已经换上、装着的那份在留底里。记账写不进也按实际报 kept —— 盘上还是带记号的那份,
      // 下次载入的收拾认出换好的那份(摘要 = 商店的包)补成 swapped(返修 E 第 8 条)
      await save(j).catch((e) => {
        jobs.set(j.id, j)
        o.log(`[addon-rebase] job ${id}: the reinstall landed but its record could not be written (${msgOf(e)}); the next start settles it`)
        try { o.broadcast(views()) } catch { /* 只是通知 */ }
      })
      await prune(pluginFolderKey(req.folder)).catch(() => {})
      o.log(`[addon-rebase] ${req.addonId}@${req.version}: reinstalled from the Store; the copy that was there is kept in job ${id}`)
      return { kept: true, jobId: id, records, adapted: !!adaptation }
    } finally {
      await releaseStage(stage)
    }
  }

  async function list(): Promise<RebaseJobView[]> { await load(); return views() }

  /** ⑥ The folder in place loads: the desktop loader's whole gate on it, as for an installed plugin (manifest readable; `gateInstalledPlugin`'s
   *  two halves = the desktop gate (`o.gate`) + no engine half; its entry readable, or absent only where the loader allows it). */
  async function loadsInPlace(j: RebaseJob): Promise<boolean> {
    const dir = j.source.dir
    const st = await lstat(dir).catch(() => null)
    if (!st || !st.isDirectory()) return false
    const m = await readJson(join(dir, 'manifest.json'))
    if (!m || o.gate(m, j.source.folder ?? j.addon.packageId)) return false
    if (declaresExtends(m) && (o.addonEngineEnabled?.() ? !!addonEngineHalfProblem(m, await engineHalfDirsIn(dir), true) : await engineHalfIn(dir))) return false
    const main = typeof m.main === 'string' && m.main ? m.main : 'main.js'
    if (isAbsolute(main) || main.split(/[\\/]/).includes('..')) return false
    return readFile(join(dir, main)).then(() => true, async (e: NodeJS.ErrnoException) => {
      if (e?.code !== 'ENOENT' || !pluginEntryOptional(m, { bundle: !!(await readPluginBundle(dir)), missing: true })) return false
      // Only accept a missing default entry if the kept copy also lacks it. A read failure keeps the journal protected.
      return lstat(join(jobDir(j.id), 'backup', main)).then(() => false, (err: NodeJS.ErrnoException) => err?.code === 'ENOENT')
    })
  }

  /** ⑥「就用现在这份」:记号因摘要算不出而留着的作业。在这个文件夹的锁里再收拾一次:算得出 → 照常收尾(resolved);
   *  仍算不出 → 清记号、作业标 dismissed(released),留底不在这一刻删,按结束作业的清扫期限(REBASE_KEEP_DONE_MS)走。
   *  只有原位那份过装载器的整道门禁(loadsInPlace)才 released;原位是空目录 / 残包 → unknown,记号和留底都不动(Codex 第 1 轮)。
   *  锁等不到 = busy(排着的那一份轮到时什么都不做);没有记号 / 已不是因为摘要算不出而留着 = not-stuck;没有这个作业 / 出错 = unknown。 */
  async function releaseStuck(jobId: string): Promise<AddonRebaseReleaseResult> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { ok: false, reason: 'unknown' }
    if (!j.txn || stuck.get(j.id) !== 'digest-unreadable') return { ok: false, reason: 'not-stuck' }
    // 上限只管等锁:轮到了(started)就等它做完,不再报 busy(做完了却说「现在核对不了」不对)
    let gaveUp = false
    let started = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const work = serial(jobId, () => locked(j, async (): Promise<AddonRebaseReleaseResult> => {
      if (gaveUp) return { ok: false, reason: 'busy' }
      started = true
      if (!j.txn || stuck.get(j.id) !== 'digest-unreadable') return { ok: false, reason: 'not-stuck' }
      const why = await recover(j)
      if (!j.txn) return { ok: true, outcome: 'resolved' }
      if (why !== 'digest-unreadable') return { ok: false, reason: 'not-stuck' }
      // Released only when the folder in place loads (Codex round 1, P1): an empty folder or a cut-short package there would leave the
      // backup as the only complete copy, and a released job's backup goes with the clean-up → unknown; the journal and its backup stay
      if (!(await loadsInPlace(j))) { o.log(`[addon-rebase] job ${j.id}: not released: the add-on folder in place does not load as a complete package`); return { ok: false, reason: 'unknown' } }
      const was = { txn: j.txn, phase: j.phase }
      delete j.txn
      j.phase = 'dismissed'
      stuck.delete(j.id)
      try { await save(j) } catch (e) {
        Object.assign(j, was); stuck.set(j.id, 'digest-unreadable')
        throw e
      }
      o.log(`[addon-rebase] job ${j.id}: released by the user (its files could not be fingerprinted); the kept copy goes with the usual clean-up`)
      return { ok: true, outcome: 'released' }
    })).catch((e): AddonRebaseReleaseResult => { o.log(`[addon-rebase] job ${jobId}: release failed: ${msgOf(e)}`); return { ok: false, reason: 'unknown' } })
    const timeout = new Promise<AddonRebaseReleaseResult>((resolve) => { timer = setTimeout(() => { if (started) return; gaveUp = true; resolve({ ok: false, reason: 'busy' }) }, o.lockWaitMs ?? REBASE_RELEASE_WAIT_MS) })
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
  }

  /** ⑩ 商店重装留底时要写回渲染层的记录(这条作业还是 swapped、没有记号时才给)。 */
  async function pendingRecords(): Promise<AddonRebasePendingRecords[]> {
    await load()
    return [...jobs.values()].filter((j) => j.origin === 'store-reinstall' && j.phase === 'swapped' && !j.txn && j.pendingRecords)
      .map((j) => ({ jobId: j.id, addonId: j.addon.id, records: { ...j.pendingRecords!.records }, since: j.pendingRecords!.since ? { ...j.pendingRecords!.since } : null }))
  }
  /** ⑩ 渲染层写回了:清掉。 */
  async function ackPendingRecords(jobId: string): Promise<AddonRebaseAckResult> {
    await load()
    const j = jobs.get(jobId)
    if (!j) return { ok: false, reason: 'unknown' }
    return serial(jobId, async (): Promise<AddonRebaseAckResult> => {
      if (!j.pendingRecords) return { ok: false, reason: 'not-pending' }
      const was = j.pendingRecords
      delete j.pendingRecords
      try { await save(j) } catch (e) { j.pendingRecords = was; o.log(`[addon-rebase] job ${j.id}: ack failed: ${msgOf(e)}`); return { ok: false, reason: 'unknown' } }
      return { ok: true }
    })
  }

  return { start, verify, swap, restore, report, dismiss, diff, swapped, list, storeRecord, storeReinstall, releaseStuck, pendingRecords, ackPendingRecords, ready: load, copyDirOf: (id: string) => join(jobDir(id), 'copy'), rootDir: root }
}

export type AddonRebase = ReturnType<typeof createAddonRebase>
