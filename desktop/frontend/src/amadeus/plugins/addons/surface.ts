/**
 * 原插件「拓展面」按版本落盘的快照,和每个拓展「上次体检」的记录(插件拓展第 2 期第 1 步「地基」,2026-12-08)。
 * 后面几步用它:判「原插件换了版本」并合成一条通知(第 2 步)、退回旧版自动恢复(第 2 步)、把新旧两版的差别交给 Tangu(第 6 步)。
 *
 * 拓展面 = 原插件这一版登记过 / 声明过的**名字**:命令 id、视图 id(它自己的短名,运行中登记进 store 的)、manifest `events`
 * 声明的活动名、本机见这一版真记成功过却没声明的活动名(第 1 期体检收的证据,`forsion.pluginAddons.events` 的 logged 里
 * 版本对得上的那几个;那份记录原样留着,体检判点名的活动信号照旧读它)。只记名字:不记代码、不记用户数据、不记界面结构
 * (界面结构摘要是第 6 步的事)。成就 id 不记:它只在有拓展在听时才经过宿主,而且常常是按卡片 / 卡组现拼的(可能带用户的内容)。
 *
 * 存哪:localStorage,一把 key 一个原插件 / 一个拓展(坏了一把不连累别的),**只主窗写**(唯一的写者:不会两个窗口读改写互相盖掉、
 * 也不会几个窗口各跑一版时你淘汰我、我淘汰你地来回写;设置浮窗、独立窗的登记和主窗是同一份插件代码,不另记):
 *   `forsion.pluginAddons.surface.v1.<原插件运行身份>`  AddonSurfaceRecord:最近见过的 3 个版本各一份
 *   `forsion.pluginAddons.checked.v1.<拓展运行身份>`    AddonCheckupRecord:上次体检时原插件是哪一版、拓展当时的整体状态
 * 记的时机(control.ts 体检里):
 *   · 快照:只给**装着拓展**的原插件记(按插件表里叠在它上面的拓展算,含被宿主停住的、挡下的;拓展那一层要起着 —— 它是开关开着、
 *     有拓展想跑时才起的,拓展全都被用户关掉时不记:拓展没在这些版本上跑过,用不着);原插件这一版在跑、setup 落定之后
 *     才记(落定之前登记还没齐,记了就是半份)。命令、视图和活动在同一版本内只增不减(运行中才登记的后出现,取并集,另记在 `late` 里);
 *     每类名字满 ADDON_SURFACE_NAME_CAP 个不再加;每个原插件留最近 ADDON_SURFACE_VERSIONS 个版本,超了丢**最久没见过的**那个
 *     (主窗每次见它换到某一版 —— 含起动后第一次见 —— 把那一版挪到最新;此刻这一版不会被丢)。只在内容真变了才写。
 *   · 上次体检:拓展在跑(整体状态是在跑的那几种或「没对上」)、它自己和原插件都落定、原插件不是开发副本时才写,
 *     结果(原插件版本 / 拓展版本 / 状态)变了才写。拓展停下(熔断 —— 含熔断已立、还没拆掉的那一瞬 / 关掉 / 加载失败)
 *     或这次没列出来:不写也不删 —— 这份说的是它上一次真在跑时的样子(这样拓展关着的时候
 *     原插件换了版,下次打开时第 2 步还看得出「换过」)。
 * 「不完整」要记下来(`incomplete`):那一类满了没记全,或那一刻读不出体检的证据(活动名)。比较时不完整的那一类「消失 / 新增」都判不了。
 * 开发副本(原插件是开发中的副本:版本号不变、内容在变):快照和上次体检都**不记**(读的时候也当没记过):开发副本和同 id 同版本的
 *   安装版混在一份里,作者删掉的命令会一直留在并集里,换回安装版又像「换了版本」,都是误报。拓展是开发副本、又遮住同一身份的
 *   安装版时,它的上次体检不记(不盖掉安装版那份);没遮住的(本机做的拓展)照记 —— 第 2 期第 2 步起它也进换版汇总信。
 * 已知的边界(留给第 2 步):`late` 按「主窗这次见这一版、记成之前有没有」判 —— 第一次写不进去(存储满了)之后才登记的命令,
 *   重试时会被当成落定时就有的;`stillLogged.kept` 只是正面证据:体检只对有挂接的原插件收活动证据,不在 kept 里 ≠ 新版不记它了。
 * 沙箱(插件沙箱 / 演示舞台那份 Forsion,`window.tangu.sandbox.self` 在):两份记录都只记在内存里,不写存储。沙箱本来就用自己的
 *   --user-data-dir,写的也不是用户那份;这里再明确一层,单测钉得住。
 * 往后加字段:v1 里认不得的字段读的时候原样留着、写回时带上(新版本加的字段不会被旧版本抹掉);改变判断含义的改动升 v2。
 *
 * 读失败 = 「不知道」(⚠️ 不是「没有」):
 *   · key 不存在 = 还没记过('none');存在但解析不了 / 不是这个形状(哪一条不对就整份不认)/ 存储用不了 = 'unknown'。
 *   · 'unknown' 时不写、不覆盖原值(留着),另报一条开发日志(同一份原文只报一次)。比较函数遇到它返回「不知道」,调用方不能把它
 *     当成「没有这个命令」。
 *
 * 测试:surface.test.ts(并集、上限、坏数据不覆盖、不知道的传播、沙箱隔离、开发副本、只主窗写)。
 */
import { isExtensionPointName, sanitizeExtensionPoints, type PluginExtensionPoint } from '@amadeus-shared/ipc'
import { requiredHookBaseline, type AddonRebaseBaseline } from '../../../../../../tangu-agent/src/contracts/addonRebase'
import { addonPointsEnabled } from './flag'
import { ADDON_STATES } from './state'
import type { AddonState } from './types'

/** 拓展面快照的 key 前缀(后接原插件的运行身份)。 */
export const ADDON_SURFACE_PREFIX = 'forsion.pluginAddons.surface.v1.'
/** 上次体检记录的 key 前缀(后接拓展的运行身份)。 */
export const ADDON_CHECKED_PREFIX = 'forsion.pluginAddons.checked.v1.'
/** 每个原插件留几个版本。 */
export const ADDON_SURFACE_VERSIONS = 3
/** 每个版本每类名字最多记几个。 */
export const ADDON_SURFACE_NAME_CAP = 500

export type AddonSurfaceKind = 'commands' | 'views' | 'events' | 'logged'
const KINDS: readonly AddonSurfaceKind[] = ['commands', 'views', 'events', 'logged']

/** 原插件某一版的拓展面(只有名字;各类名字都按字典序存)。 */
export interface AddonSurfaceSnapshot {
  /** 原插件的版本(manifest version)。 */
  version: string
  /** 它登记过的命令 id(它自己的短名)。 */
  commands: string[]
  /** 它登记过的视图 id。 */
  views: string[]
  /** 它 manifest `events` 声明的活动名(清单里写的,是全的)。 */
  events: string[]
  /** 本机见这一版真记成功过、却没声明的活动名(体检的证据;运行中才见得到,从来不算全)。 */
  logged: string[]
  /** 运行中才出现的命令 / 视图(这一版第一次落定时还没登记、后来才登记的):新版里没见到只算「不知道」。 */
  late: { commands: string[]; views: string[] }
  /** 哪几类可能没记全:满了 ADDON_SURFACE_NAME_CAP 个,或记的那一刻读不出体检的证据(logged)。那一类的「消失 / 新增」判不了。 */
  incomplete: AddonSurfaceKind[]
  /** Missing or truncated declarations cannot prove removal. Runtime observations never extend the declaration. */
  points?: PluginExtensionPoint[]
  incompletePoints?: boolean
  runtimePoints?: RuntimePoint[]
  /** 原插件这一版的引擎工具名 / 技能名(第 5 期第 6 步,只在「拓展的工具和技能」开着时记)。⚠️ 可选:没有这个字段 = 这一版没记过
   *  (老记录、开关关着、引擎没答 / 原插件引擎那一半没在跑),判不了,不是「没有工具」。工具名照引擎回报原样记(商店装的是引擎起的别名);
   *  技能名是包里 skills/ 下的目录名(主进程读的包清单)。同一版本内只增不减,满上限不再加并记进 incompleteEngine。 */
  tools?: string[]
  skills?: string[]
  /** 工具 / 技能名哪一类没记全(满上限)。 */
  incompleteEngine?: ('tools' | 'skills')[]
  /** 第一次记下这一版的时间(毫秒)。 */
  first: number
  /** 最近一次见它换到这一版的时间(毫秒;淘汰按它)。 */
  seen: number
}

/** `forsion.pluginAddons.surface.v1.<原插件运行身份>` 的整份。 */
export interface AddonSurfaceRecord {
  v: 1
  /** 原插件的包名(manifest id;给人看、给 Tangu)。 */
  packageId: string
  /** 按 seen 从旧到新,最多 ADDON_SURFACE_VERSIONS 份,版本不重复。 */
  versions: AddonSurfaceSnapshot[]
}

/** `forsion.pluginAddons.checked.v1.<拓展运行身份>` 的整份。 */
export interface AddonCheckupRecord {
  v: 1
  /** 原插件的运行身份。 */
  base: string
  /** 那次体检时原插件的版本。 */
  baseVersion: string
  /** 那次体检时拓展自己的版本。 */
  addonVersion: string
  /** 那次体检后拓展的整体状态(state.ts)。 */
  state: AddonState
  /** Last compatible declarations used on this side, retained across a same-version replacement. */
  points?: PluginExtensionPoint[]
  pointDigest?: string
  /** Complete required hooks of the last running, confirmed deep add-on. */
  requiredHooks?: AddonRebaseBaseline
  /** 记下的时间(结果变了才更新,毫秒)。 */
  at: number
}

/** 读的结果:'ok' / 'none'(还没记过)/ 'unknown'(记录在、读不出来,或存储用不了:不知道)。 */
export type AddonRecordRead<T> = { kind: 'ok'; value: T } | { kind: 'none' } | { kind: 'unknown' }

/** 写的结果:'wrote' 写了 / 'same' 没变不用写 / 'unknown' 原值读不出来、没写 / 'unsaved' 写不进去(存储满 / 用不了)。 */
export type AddonRecordWrite = 'wrote' | 'same' | 'unknown' | 'unsaved'

// ── 存储:沙箱里只记内存 ─────────────────────────────────────────────────────────

const memory = new Map<string, string>()
const inSandbox = (): boolean => {
  try { return typeof window !== 'undefined' && !!window.tangu?.sandbox?.self } catch { return false }
}
/** 读不出来 / 用不了的,同一份原文(或同一种错)报过一次就不再报(key → 原文)。 */
const warned = new Map<string, string>()
function warnOnce(key: string, what: string, why: string): void {
  if (warned.get(key) === what) return
  warned.set(key, what)
  console.warn(`[amadeus] ${key} ${why}; treated as unknown and left as it is`)
}
/** undefined = 存储用不了。第 2 期第 2 步的数据核对记录(dataCheck.ts)也走这一对(沙箱里同样只记内存)。 */
export function getRaw(key: string): string | null | undefined {
  if (inSandbox()) return memory.has(key) ? memory.get(key)! : null
  try { return localStorage.getItem(key) } catch (e) {
    warnOnce(key, `\u0000${String(e)}`, 'cannot be read (storage unavailable)')
    return undefined
  }
}
export function setRaw(key: string, value: string): boolean {
  if (inSandbox()) { memory.set(key, value); return true }
  try { localStorage.setItem(key, value); return true } catch (e) {
    console.warn(`[amadeus] ${key} not saved`, e)
    return false
  }
}
/** 删一把 key(第 2 期第 3 步:换版前核对的结论,换上 / 作废后删)。 */
export function removeRaw(key: string): boolean {
  if (inSandbox()) { memory.delete(key); return true }
  try { localStorage.removeItem(key); return true } catch { return false }
}

export function readAddonRecord<T>(key: string, parse: (v: unknown) => T | null): AddonRecordRead<T> {
  return read(key, parse)
}

function read<T>(key: string, parse: (v: unknown) => T | null): AddonRecordRead<T> {
  const raw = getRaw(key)
  if (raw === undefined) return { kind: 'unknown' }
  if (raw === null) return { kind: 'none' }
  let value: T | null = null
  try { value = parse(JSON.parse(raw)) } catch { value = null }
  if (value === null) { warnOnce(key, raw, 'is unreadable'); return { kind: 'unknown' } }
  return { kind: 'ok', value }
}

// ── 形状 ───────────────────────────────────────────────────────────────────────

const isStr = (x: unknown): x is string => typeof x === 'string'
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const names = (x: unknown): x is string[] => Array.isArray(x) && x.length <= ADDON_SURFACE_NAME_CAP && x.every(isStr)

export type RuntimePoint = Pick<PluginExtensionPoint, 'name' | 'kind'>

function validPoints(x: unknown, runtime = false): boolean {
  if (!Array.isArray(x) || x.length > ADDON_SURFACE_NAME_CAP || sanitizeExtensionPoints(x).extensionPointProblems) return false
  return x.every(p => Object.keys(p).length === (!runtime && p.kind === 'data' ? 3 : 2)
    && (runtime || p.kind !== 'data' || Number.isSafeInteger(p.version)))
}

/** Reject the entire record if any snapshot is malformed. Preserve unknown fields. */
function parseSurface(v: unknown): AddonSurfaceRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.packageId) || !Array.isArray(v.versions) || v.versions.length > ADDON_SURFACE_VERSIONS) return null
  const versions: AddonSurfaceSnapshot[] = []
  const seen = new Set<string>()
  for (const x of v.versions) {
    if (!isObj(x) || !isStr(x.version) || !x.version || seen.has(x.version) || !isTime(x.first) || !isTime(x.seen)) return null
    if (!KINDS.every((k) => names(x[k]))) return null
    if (!isObj(x.late) || !names(x.late.commands) || !names(x.late.views)) return null
    // late 是同一类名单里的一部分(运行中才登记的那几个):不是 → 整份不认(否则下一次并进去会越过上限,写成整份读不出来)
    if (!(x.late.commands as string[]).every((n) => (x.commands as string[]).includes(n)) || !(x.late.views as string[]).every((n) => (x.views as string[]).includes(n))) return null
    if (!Array.isArray(x.incomplete) || !x.incomplete.every((k) => (KINDS as readonly unknown[]).includes(k))) return null
    // 第 6 步的可选字段:在就得对得上形状(不在 = 没记过,照常读)
    if ((x.tools !== undefined && !names(x.tools)) || (x.skills !== undefined && !names(x.skills))) return null
    if (x.incompleteEngine !== undefined && (!Array.isArray(x.incompleteEngine) || !x.incompleteEngine.every((k) => k === 'tools' || k === 'skills'))) return null
    if (addonPointsEnabled()) {
      if (x.points !== undefined && !validPoints(x.points)) return null
      if (x.runtimePoints !== undefined && !validPoints(x.runtimePoints, true)) return null
      if (x.incompletePoints !== undefined && typeof x.incompletePoints !== 'boolean') return null
    }
    seen.add(x.version)
    versions.push({
      ...x,
      version: x.version,
      commands: [...x.commands as string[]], views: [...x.views as string[]], events: [...x.events as string[]], logged: [...x.logged as string[]],
      late: { ...x.late, commands: [...x.late.commands as string[]], views: [...x.late.views as string[]] },
      incomplete: [...x.incomplete] as AddonSurfaceKind[],
      ...(x.tools !== undefined ? { tools: [...x.tools as string[]] } : {}),
      ...(x.skills !== undefined ? { skills: [...x.skills as string[]] } : {}),
      ...(x.incompleteEngine !== undefined ? { incompleteEngine: [...x.incompleteEngine as ('tools' | 'skills')[]] } : {}),
      first: x.first, seen: x.seen,
    })
  }
  return { ...v, v: 1, packageId: v.packageId, versions }
}

export const isAddonDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^(ft1|pt1):[a-f0-9]{64}$/.test(value)

function parseCheckup(v: unknown): AddonCheckupRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isStr(v.baseVersion) || !isStr(v.addonVersion) || !isTime(v.at)) return null
  if (addonPointsEnabled()) {
    if (v.points !== undefined && !validPoints(v.points)) return null
    if (v.pointDigest !== undefined && !isAddonDigest(v.pointDigest)) return null
  }
  if (v.requiredHooks !== undefined && !requiredHookBaseline(v.requiredHooks)) return null
  if (!isStr(v.state) || !(ADDON_STATES as readonly string[]).includes(v.state)) return null
  return { ...v, v: 1, base: v.base, baseVersion: v.baseVersion, addonVersion: v.addonVersion, state: v.state as AddonState, at: v.at }
}

// ── 拓展面快照 ──────────────────────────────────────────────────────────────────

/** 原插件这一刻的拓展面(体检时从 store 和 manifest 收)。 */
export interface AddonSurfaceObservation {
  /** 原插件的运行身份。 */
  baseId: string
  /** 原插件的包名(manifest id)。 */
  packageId: string
  version: string
  /** 开发副本:不记(见文件头)。 */
  dev?: boolean
  commands: readonly string[]
  views: readonly string[]
  events: readonly string[]
  logged: readonly string[]
  /** 这一刻体检的证据读不出来(`forsion.pluginAddons.events` 坏了 / 存储用不了):`logged` 不全,记成不完整。 */
  loggedUnknown?: boolean
  points?: readonly PluginExtensionPoint[]
  runtimePoints?: readonly RuntimePoint[]
  pointsUnreadable?: boolean
  /** 原插件这一版的引擎工具名 / 技能名(第 5 期第 6 步)。不给 / null = 这一刻不知道:不记,也不动已记的。 */
  tools?: readonly string[] | null
  skills?: readonly string[] | null
}

/** 整份记录(给第 2、6 步列出有哪几个版本)。 */
export function addonSurfaceRecord(baseId: string): AddonRecordRead<AddonSurfaceRecord> {
  return read(`${ADDON_SURFACE_PREFIX}${baseId}`, parseSurface)
}

/** 原插件某一版的快照。`dev`:开发副本一律当没记过('none')。 */
export function addonSurface(baseId: string, version: string, opts?: { dev?: boolean }): AddonRecordRead<AddonSurfaceSnapshot> {
  if (opts?.dev) return { kind: 'none' }
  const r = addonSurfaceRecord(baseId)
  if (r.kind !== 'ok') return r
  const snap = r.value.versions.find((x) => x.version === version)
  return snap ? { kind: 'ok', value: snap } : { kind: 'none' }
}

/**
 * 把这一刻的拓展面并进记录(只主窗调)。`transition` = 主窗刚见原插件换到这一版(或起动后第一次见它):把这一版挪到最新,
 * 这一次的名字算「落定时就有的」;不是 transition 时新出现的命令 / 视图另记进 `late`(运行中才登记的)。
 * 运行时发现的名字在同一版本只增不减，稳定位置按当前包替换。每类满 ADDON_SURFACE_NAME_CAP 个不再加、记下不完整;超过 ADDON_SURFACE_VERSIONS 个版本丢最久没见过的那个
 * (此刻这一版刚挪到最新,不会被丢)。内容没变 → 'same'(不写)。原值读不出来 → 'unknown'(不写、不覆盖)。开发副本 → 'same'(不记)。
 */
export function noteAddonSurface(o: AddonSurfaceObservation, opts: { transition: boolean; now?: number }): AddonRecordWrite {
  if (o.dev || !o.version) return 'same'
  const pointsOn = addonPointsEnabled()
  const declaration = pointsOn ? sanitizeExtensionPoints(o.points) : undefined
  if (pointsOn && (o.pointsUnreadable || declaration?.extensionPointProblems)) return 'unknown'
  const key = `${ADDON_SURFACE_PREFIX}${o.baseId}`
  const cur = read(key, parseSurface)
  if (cur.kind === 'unknown') return 'unknown'
  const now = opts.now ?? Date.now()
  const rec: AddonSurfaceRecord = cur.kind === 'ok' ? cur.value : { v: 1, packageId: o.packageId, versions: [] }
  let changed = cur.kind === 'none'
  if (rec.packageId !== o.packageId) { rec.packageId = o.packageId; changed = true }
  const newest = (): number => Math.max(now, ...rec.versions.map((x) => x.seen + 1)) // 严格比别的都新:排序后一定在最后
  let snap = rec.versions.find((x) => x.version === o.version)
  if (!snap) {
    snap = { version: o.version, commands: [], views: [], events: [], logged: [], late: { commands: [], views: [] }, incomplete: [], first: now, seen: newest() }
    rec.versions.push(snap)
    changed = true
  } else if (opts.transition && rec.versions[rec.versions.length - 1] !== snap) {
    snap.seen = newest()
    changed = true
  }
  const incomplete = (kind: AddonSurfaceKind): void => { if (!snap!.incomplete.includes(kind)) { snap!.incomplete.push(kind); changed = true } }
  for (const kind of KINDS) {
    const list = snap[kind]
    const have = new Set(list)
    for (const name of o[kind]) {
      if (!isStr(name) || !name || have.has(name)) continue
      if (list.length >= ADDON_SURFACE_NAME_CAP) { incomplete(kind); break }
      list.push(name)
      have.add(name)
      if (!opts.transition && (kind === 'commands' || kind === 'views')) snap.late[kind].push(name)
      changed = true
    }
  }
  if (o.loggedUnknown) incomplete('logged')
  if (declaration) {
    // A version string can refer to a different package after a manual reinstall.
    const byName = (a: RuntimePoint, b: RuntimePoint) => a.name < b.name ? -1 : Number(a.name > b.name)
    const points = declaration.extensionPoints?.sort(byName).slice(0, ADDON_SURFACE_NAME_CAP)
    const incompletePoints = (o.points?.length ?? 0) > ADDON_SURFACE_NAME_CAP || undefined
    const declared = new Set(o.points?.map(p => p.name))
    const runtimePoints = o.runtimePoints?.filter(p => isExtensionPointName(p.name) && !declared.has(p.name))
      .map(({ name, kind }) => ({ name, kind })).sort(byName).slice(0, ADDON_SURFACE_NAME_CAP)
    if (runtimePoints && !validPoints(runtimePoints, true)) return 'unknown'
    if (JSON.stringify([snap.points, snap.incompletePoints, snap.runtimePoints]) !== JSON.stringify([points, incompletePoints, runtimePoints])) {
      Object.assign(snap, { points, incompletePoints, runtimePoints })
      changed = true
    }
  }
  for (const kind of ['tools', 'skills'] as const) {
    const seenNow = o[kind]
    if (!seenNow) continue
    if (!snap[kind]) { snap[kind] = []; changed = true }
    const list = snap[kind]!
    const have = new Set(list)
    for (const name of seenNow) {
      if (!isStr(name) || !name || have.has(name)) continue
      if (list.length >= ADDON_SURFACE_NAME_CAP) {
        if (!snap.incompleteEngine?.includes(kind)) { (snap.incompleteEngine ??= []).push(kind); changed = true }
        break
      }
      list.push(name)
      have.add(name)
      changed = true
    }
  }
  if (!changed) return 'same'
  snap.tools?.sort()
  snap.skills?.sort()
  for (const kind of KINDS) snap[kind].sort()
  snap.late.commands.sort()
  snap.late.views.sort()
  rec.versions.sort((a, b) => a.seen - b.seen)
  while (rec.versions.length > ADDON_SURFACE_VERSIONS) {
    const drop = rec.versions.findIndex((x) => x !== snap) // 最久没见过的(此刻这一版除外)
    rec.versions.splice(drop, 1)
  }
  return setRaw(key, JSON.stringify(rec)) ? 'wrote' : 'unsaved'
}

/** 一类名字在两版之间的差别。`unknown`:判不了的(那一类没记全、运行中才登记的、或只是「本机见它记过」而新版还没见到)。 */
export interface AddonNameDiff {
  added: string[]
  removed: string[]
  unknown: string[]
}

export type PointChange = 'point-gone' | 'point-kind' | 'point-version'
export function pointChange(before: PluginExtensionPoint, after?: PluginExtensionPoint): PointChange | undefined {
  if (!after) return 'point-gone'
  if (before.kind !== after.kind) return 'point-kind'
  if (before.kind === 'data' && after.kind === 'data' && before.version !== after.version) return 'point-version'
}

export function diffPoints(a: Pick<AddonSurfaceSnapshot, 'points' | 'incompletePoints'>, b: Pick<AddonSurfaceSnapshot, 'points' | 'incompletePoints'>) {
  if (!a.points || !b.points || a.incompletePoints || b.incompletePoints) return undefined
  const old = new Map(a.points.map(p => [p.name, p]))
  const next = new Map(b.points.map(p => [p.name, p]))
  const added = b.points.filter(p => !old.has(p.name))
  const removed = a.points.filter(p => !next.has(p.name))
  const changed = a.points.flatMap(from => {
    const to = next.get(from.name)
    return to && pointChange(from, to) ? [{ from, to }] : []
  })
  return { added, removed, changed }
}

export interface AddonSurfaceDiff {
  points?: ReturnType<typeof diffPoints>
  from: string
  to: string
  commands: AddonNameDiff
  views: AddonNameDiff
  /** 声明的活动名(清单里的,两版都是全的)。 */
  events: AddonNameDiff
  /** 声明过、新版没声明的那几个,新版里有没有见它照样记(第 1 期体检的判法:见它记过就还在)。`kept` = 见它记过(正面证据);
   *  `unknown` = 新版证据读不出来时那几个。⚠️ 两边都不在 ≠ 新版不记它了:体检只对有挂接的原插件收证据,也可能只是还没赶上它记。 */
  stillLogged: { kept: string[]; unknown: string[] }
  /** 原插件的引擎工具 / 技能名(第 5 期第 6 步):两版都记过才有;没有 = 判不了。 */
  tools?: AddonNameDiff
  skills?: AddonNameDiff
}

/** 比较的结果:比得出来 / 不知道(哪一版还没记过、记录读不出来、开发副本)。⚠️ 不知道 ≠ 没有这个命令。 */
export type AddonSurfaceComparison = ({ known: true } & AddonSurfaceDiff) | { known: false; reason: 'unreadable' | 'not-recorded' }

function diffNames(a: readonly string[], b: readonly string[], aFull: boolean, bFull: boolean, vagueInA: ReadonlySet<string> = new Set()): AddonNameDiff {
  const A = new Set(a), B = new Set(b)
  const added = b.filter((x) => !A.has(x))
  const removed = a.filter((x) => !B.has(x))
  return {
    added: aFull ? added : [],
    removed: bFull ? removed.filter((x) => !vagueInA.has(x)) : [],
    unknown: [...(aFull ? [] : added), ...(bFull ? removed.filter((x) => vagueInA.has(x)) : removed)],
  }
}

/** 两份快照的差别(纯函数)。 */
export function diffAddonSurface(a: AddonSurfaceSnapshot, b: AddonSurfaceSnapshot): AddonSurfaceDiff {
  const full = (s: AddonSurfaceSnapshot, k: AddonSurfaceKind): boolean => !s.incomplete.includes(k)
  const events = diffNames(a.events, b.events, full(a, 'events'), full(b, 'events'))
  // 旧版声明过、新版不声明的:新版见它记过 = 照旧在记;没见过时 logged 不全(读不出证据)就判不了,全的话 = 还没见到(体检判没对上的同一口径)
  const kept = events.removed.filter((x) => b.logged.includes(x))
  return {
    from: a.version,
    to: b.version,
    commands: diffNames(a.commands, b.commands, full(a, 'commands'), full(b, 'commands'), new Set(a.late.commands)),
    views: diffNames(a.views, b.views, full(a, 'views'), full(b, 'views'), new Set(a.late.views)),
    events,
    stillLogged: { kept, unknown: full(b, 'logged') ? [] : events.removed.filter((x) => !kept.includes(x)) },
    ...(addonPointsEnabled() && { points: diffPoints(a, b) }),
    ...engineDiff(a, b, 'tools'),
    ...engineDiff(a, b, 'skills'),
  }
}

function engineDiff(a: AddonSurfaceSnapshot, b: AddonSurfaceSnapshot, kind: 'tools' | 'skills'): Partial<Record<'tools' | 'skills', AddonNameDiff>> {
  const x = a[kind], y = b[kind]
  if (!x || !y) return {}
  return { [kind]: diffNames(x, y, !a.incompleteEngine?.includes(kind), !b.incompleteEngine?.includes(kind)) }
}

/** 原插件两个版本的拓展面比一比(第 2、6 步用)。哪一版没记过 / 记录读不出来 → { known: false }。 */
export function compareAddonSurface(baseId: string, from: string, to: string, opts?: { dev?: boolean }): AddonSurfaceComparison {
  if (opts?.dev) return { known: false, reason: 'not-recorded' }
  const r = addonSurfaceRecord(baseId)
  if (r.kind === 'unknown') return { known: false, reason: 'unreadable' }
  if (r.kind === 'none') return { known: false, reason: 'not-recorded' }
  const a = r.value.versions.find((x) => x.version === from)
  const b = r.value.versions.find((x) => x.version === to)
  if (!a || !b) return { known: false, reason: 'not-recorded' }
  return { known: true, ...diffAddonSurface(a, b) }
}

// ── 上次体检 ────────────────────────────────────────────────────────────────────

export function priorPoints(key: string, base: string, addonVersion: string, digest?: string | null): PluginExtensionPoint[] | undefined {
  if (!addonPointsEnabled()) return
  const last = addonLastCheckup(key)
  if (last.kind !== 'ok' || last.value.base !== base || last.value.addonVersion !== addonVersion) return
  if (last.value.pointDigest && digest !== last.value.pointDigest) return
  return last.value.points
}

/** 一个拓展上次体检的记录。 */
export function addonLastCheckup(addonId: string): AddonRecordRead<AddonCheckupRecord> {
  return read(`${ADDON_CHECKED_PREFIX}${addonId}`, parseCheckup)
}

/**
 * 记下这一次体检的结果(只主窗调)。原插件版本 / 拓展版本 / 状态都没变 → 'same';原值读不出来 → 'unknown'(不写)。
 * `previous` 是写之前读到的那份。⚠️ 写成之后旧的那份就没了:第 2 期第 2 步(control.ts noteCheckups)在调这里**之前**先把
 * 「从哪版到哪版」记进 `forsion.pluginAddons.upgrades.v1`,记不进去就不调(旧的那份留着,下次体检再试)。
 */
export function noteAddonCheckup(addonId: string, next: Omit<AddonCheckupRecord, 'v' | 'at'>, now = Date.now()): { result: AddonRecordWrite; previous: AddonRecordRead<AddonCheckupRecord> } {
  const key = `${ADDON_CHECKED_PREFIX}${addonId}`
  const previous = read(key, parseCheckup)
  if (previous.kind === 'unknown') return { result: 'unknown', previous }
  const rec: AddonCheckupRecord = {
    ...(previous.kind === 'ok' ? previous.value : {}),
    v: 1, base: next.base, baseVersion: next.baseVersion, addonVersion: next.addonVersion, state: next.state, at: now,
    ...(addonPointsEnabled() && 'points' in next && { points: next.points, pointDigest: next.pointDigest }),
    ...('requiredHooks' in next && { requiredHooks: next.requiredHooks }),
  }
  if (previous.kind === 'ok' && JSON.stringify({ ...previous.value, at: now }) === JSON.stringify(rec)) {
    return { result: 'same', previous }
  }
  return { result: setRaw(key, JSON.stringify(rec)) ? 'wrote' : 'unsaved', previous }
}

/** 只给测试用:清掉内存里那份(沙箱)和「报过」的记号。 */
export function resetAddonSurfaceForTest(): void {
  memory.clear()
  warned.clear()
}
