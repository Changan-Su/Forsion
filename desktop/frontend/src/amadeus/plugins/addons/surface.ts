/**
 * 原插件「拓展面」按版本落盘的快照,和每个拓展「上次体检」的记录(插件拓展第 2 期第 1 步「地基」,2026-12-08)。
 * 后面几步用它:判「原插件换了版本」并合成一条通知(第 2 步)、退回旧版自动恢复(第 2 步)、把新旧两版的差别交给 Tangu(第 6 步)。
 *
 * 拓展面 = 原插件这一版登记过 / 声明过的**名字**:命令 id、视图 id(它自己的短名,运行中登记进 store 的)、manifest `events`
 * 声明的活动名、本机见这一版真记成功过却没声明的活动名(第 1 期体检收的证据,`forsion.pluginAddons.events` 的 logged 里
 * 版本对得上的那几个)。只记名字:不记代码、不记用户数据、不记界面结构(界面结构摘要是第 6 步的事)。成就 id 不记:它只在
 * 有拓展在听时才经过宿主,而且常常是按卡片 / 卡组现拼的(可能带用户的内容)。
 *
 * 存哪:localStorage(各窗口同源共用),一把 key 一个原插件 / 一个拓展(坏了一把不连累别的):
 *   `forsion.pluginAddons.surface.v1.<原插件运行身份>`  AddonSurfaceRecord:最近见过的 3 个版本各一份
 *   `forsion.pluginAddons.checked.v1.<拓展运行身份>`    AddonCheckupRecord:上次体检时原插件是哪一版、拓展当时的整体状态
 * 记的时机(control.ts 体检里):
 *   · 快照:只给**装着拓展**的原插件记(按插件表里叠在它上面的拓展算,含被宿主停住的、挡下的;拓展那一层要起着 —— 它是开关开着、
 *     有拓展想跑时才起的,拓展全都被用户关掉时不记:拓展没在这些版本上跑过,用不着);原插件这一版在跑、setup 落定之后
 *     才记(落定之前登记还没齐,记了就是半份)。同一版本内只增不减(运行中才登记的后出现,取并集);每类名字满
 *     ADDON_SURFACE_NAME_CAP 个不再加并记下「满了」(满了的那一类「消失」判不了);每个原插件留最近 ADDON_SURFACE_VERSIONS 个版本,
 *     超了丢**最久没见过的**那个(这个窗口见它换到某一版时把那一版挪到最新;只在换版那一刻挪,别的窗口写了不跟着挪 ——
 *     两个窗口一时各跑一版时不会你挪我挪地来回写)。只在内容真变了才写(别的窗口收到 storage 事件会重新体检)。
 *   · 上次体检:只主窗写(各窗口算出来的状态可能不同,比如设置浮窗不开视图);拓展在跑、原插件在跑且落定时才写,结果
 *     (原插件版本 / 拓展版本 / 状态)变了才写。拓展或原插件这次没列出来、没在跑:不写也不删。
 * 开发副本(原插件是开发中的副本:版本号不变、内容在变):快照和上次体检都**不记**(读的时候也当没记过):开发副本和同 id 同版本的
 *   安装版混在一份里,作者删掉的命令会一直留在并集里,换回安装版又像「换了版本」,都是误报。
 * 沙箱(插件沙箱 / 演示舞台那份 Forsion,`window.tangu.sandbox.self` 在):两份记录都只记在内存里,不写存储。沙箱本来就用自己的
 *   --user-data-dir,写的也不是用户那份;这里再明确一层,单测钉得住。
 *
 * 读失败 = 「不知道」(⚠️ 不是「没有」):
 *   · key 不存在 = 还没记过('none');存在但解析不了 / 不是这个形状(哪一条不对就整份不认)/ 存储用不了 = 'unknown'。
 *   · 'unknown' 时不写、不覆盖原值(留着),另报一条开发日志(同一份原文只报一次)。比较函数遇到它返回「不知道」,调用方不能把它
 *     当成「没有这个命令」。
 *
 * 测试:surface.test.ts(并集、上限、坏数据不覆盖、不知道的传播、沙箱隔离、开发副本)。
 */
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

/** 原插件某一版的拓展面(只有名字)。 */
export interface AddonSurfaceSnapshot {
  /** 原插件的版本(manifest version)。 */
  version: string
  /** 它登记过的命令 id(它自己的短名)。各类名字都按字典序存。 */
  commands: string[]
  /** 它登记过的视图 id。 */
  views: string[]
  /** 它 manifest `events` 声明的活动名。 */
  events: string[]
  /** 本机见这一版真记成功过、却没声明的活动名(体检的证据)。 */
  logged: string[]
  /** 哪几类满了 ADDON_SURFACE_NAME_CAP 个没再加(那一类「消失」判不了)。 */
  truncated: AddonSurfaceKind[]
  /** 第一次记下这一版的时间(毫秒)。 */
  first: number
  /** 最近一次有窗口见它换到这一版的时间(毫秒;淘汰按它)。 */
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
/** undefined = 存储用不了。 */
function getRaw(key: string): string | null | undefined {
  if (inSandbox()) return memory.has(key) ? memory.get(key)! : null
  try { return localStorage.getItem(key) } catch { return undefined }
}
function setRaw(key: string, value: string): boolean {
  if (inSandbox()) { memory.set(key, value); return true }
  try { localStorage.setItem(key, value); return true } catch (e) {
    console.warn(`[amadeus] ${key} not saved`, e)
    return false
  }
}

/** 读不出来的原文报过一次就不再报(key → 原文)。 */
const warned = new Map<string, string>()
function warnUnreadable(key: string, raw: string): void {
  if (warned.get(key) === raw) return
  warned.set(key, raw)
  console.warn(`[amadeus] ${key} is unreadable; treated as unknown and left as it is`)
}

function read<T>(key: string, parse: (v: unknown) => T | null): AddonRecordRead<T> {
  const raw = getRaw(key)
  if (raw === undefined) return { kind: 'unknown' }
  if (raw === null) return { kind: 'none' }
  let value: T | null = null
  try { value = parse(JSON.parse(raw)) } catch { value = null }
  if (value === null) { warnUnreadable(key, raw); return { kind: 'unknown' } }
  return { kind: 'ok', value }
}

// ── 形状 ───────────────────────────────────────────────────────────────────────

const isStr = (x: unknown): x is string => typeof x === 'string'
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const strArray = (x: unknown): x is string[] => Array.isArray(x) && x.every(isStr)
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** 只认整份都对得上形状的;哪一条不对就整份当读不出来(不悄悄丢掉其中一条)。 */
function parseSurface(v: unknown): AddonSurfaceRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.packageId) || !Array.isArray(v.versions) || v.versions.length > ADDON_SURFACE_VERSIONS) return null
  const versions: AddonSurfaceSnapshot[] = []
  const seen = new Set<string>()
  for (const x of v.versions) {
    if (!isObj(x) || !isStr(x.version) || !x.version || seen.has(x.version) || !isTime(x.first) || !isTime(x.seen)) return null
    if (!KINDS.every((k) => strArray(x[k]) && (x[k] as string[]).length <= ADDON_SURFACE_NAME_CAP)) return null
    if (!strArray(x.truncated) || !x.truncated.every((k) => (KINDS as readonly string[]).includes(k))) return null
    seen.add(x.version)
    versions.push({
      version: x.version,
      commands: [...x.commands as string[]], views: [...x.views as string[]], events: [...x.events as string[]], logged: [...x.logged as string[]],
      truncated: [...x.truncated] as AddonSurfaceKind[],
      first: x.first, seen: x.seen,
    })
  }
  return { v: 1, packageId: v.packageId, versions }
}

function parseCheckup(v: unknown): AddonCheckupRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isStr(v.baseVersion) || !isStr(v.addonVersion) || !isTime(v.at)) return null
  if (!isStr(v.state) || !(ADDON_STATES as readonly string[]).includes(v.state)) return null
  return { v: 1, base: v.base, baseVersion: v.baseVersion, addonVersion: v.addonVersion, state: v.state as AddonState, at: v.at }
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
 * 把这一刻的拓展面并进记录。`transition` = 这个窗口刚见原插件换到这一版(或第一次见它):把这一版挪到最新(淘汰按它)。
 * 同一版本只增不减;每类满 ADDON_SURFACE_NAME_CAP 个不再加、记下满了;超过 ADDON_SURFACE_VERSIONS 个版本丢最久没见过的那个
 * (此刻这一版刚挪到最新,不会被丢)。内容没变 → 'same'(不写)。原值读不出来 → 'unknown'(不写、不覆盖)。开发副本 → 'same'(不记)。
 */
export function noteAddonSurface(o: AddonSurfaceObservation, opts: { transition: boolean; now?: number }): AddonRecordWrite {
  if (o.dev || !o.version) return 'same'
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
    snap = { version: o.version, commands: [], views: [], events: [], logged: [], truncated: [], first: now, seen: newest() }
    rec.versions.push(snap)
    changed = true
  } else if (opts.transition && rec.versions[rec.versions.length - 1] !== snap) {
    snap.seen = newest()
    changed = true
  }
  for (const kind of KINDS) {
    const list = snap[kind]
    const have = new Set(list)
    for (const name of o[kind]) {
      if (!isStr(name) || !name || have.has(name)) continue
      if (list.length >= ADDON_SURFACE_NAME_CAP) {
        if (!snap.truncated.includes(kind)) { snap.truncated.push(kind); changed = true }
        break
      }
      list.push(name)
      have.add(name)
      changed = true
    }
  }
  if (!changed) return 'same'
  for (const kind of KINDS) snap[kind].sort()
  rec.versions.sort((a, b) => a.seen - b.seen)
  while (rec.versions.length > ADDON_SURFACE_VERSIONS) {
    const drop = rec.versions.findIndex((x) => x !== snap) // 最久没见过的(此刻这一版除外)
    rec.versions.splice(drop, 1)
  }
  return setRaw(key, JSON.stringify(rec)) ? 'wrote' : 'unsaved'
}

/** 一类名字在两版之间的差别。`unknown`:判不了的(那一类满了没记全,或只是「本机见它记过」、新版还没见到)。 */
export interface AddonNameDiff {
  added: string[]
  removed: string[]
  unknown: string[]
}

export interface AddonSurfaceDiff {
  from: string
  to: string
  commands: AddonNameDiff
  views: AddonNameDiff
  /** 活动名:声明的 ∪ 本机见它记过的。旧版声明过、新版没声明也没见记过 → removed;旧版只是见它记过、新版还没见 → unknown。 */
  events: AddonNameDiff
}

/** 比较的结果:比得出来 / 不知道(哪一版还没记过、记录读不出来、开发副本)。⚠️ 不知道 ≠ 没有这个命令。 */
export type AddonSurfaceComparison = ({ known: true } & AddonSurfaceDiff) | { known: false; reason: 'unreadable' | 'not-recorded' }

function diffNames(a: readonly string[], b: readonly string[], aFull: boolean, bFull: boolean): AddonNameDiff {
  const A = new Set(a), B = new Set(b)
  const added = b.filter((x) => !A.has(x))
  const removed = a.filter((x) => !B.has(x))
  return {
    added: aFull ? added : [],
    removed: bFull ? removed : [],
    unknown: [...(aFull ? [] : added), ...(bFull ? [] : removed)],
  }
}

/** 两份快照的差别(纯函数)。 */
export function diffAddonSurface(a: AddonSurfaceSnapshot, b: AddonSurfaceSnapshot): AddonSurfaceDiff {
  const full = (s: AddonSurfaceSnapshot, k: AddonSurfaceKind): boolean => !s.truncated.includes(k)
  const eventsFull = (s: AddonSurfaceSnapshot): boolean => full(s, 'events') && full(s, 'logged')
  const names = (s: AddonSurfaceSnapshot): string[] => [...new Set([...s.events, ...s.logged])]
  const ev = diffNames(names(a), names(b), eventsFull(a), eventsFull(b))
  // 旧版只是「见它记过」(没声明)的名字,新版没见到:新版可能还没记,判不了
  const declaredA = new Set(a.events)
  const vague = ev.removed.filter((x) => !declaredA.has(x))
  return {
    from: a.version,
    to: b.version,
    commands: diffNames(a.commands, b.commands, full(a, 'commands'), full(b, 'commands')),
    views: diffNames(a.views, b.views, full(a, 'views'), full(b, 'views')),
    events: { added: ev.added, removed: ev.removed.filter((x) => declaredA.has(x)), unknown: [...ev.unknown, ...vague] },
  }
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

/** 一个拓展上次体检的记录。 */
export function addonLastCheckup(addonId: string): AddonRecordRead<AddonCheckupRecord> {
  return read(`${ADDON_CHECKED_PREFIX}${addonId}`, parseCheckup)
}

/** 记下这一次体检的结果(只主窗调)。原插件版本 / 拓展版本 / 状态都没变 → 'same';原值读不出来 → 'unknown'(不写)。
 *  `previous` 是写之前读到的那份(第 2 步判「版本变了」就看它)。 */
export function noteAddonCheckup(addonId: string, next: Omit<AddonCheckupRecord, 'v' | 'at'>, now = Date.now()): { result: AddonRecordWrite; previous: AddonRecordRead<AddonCheckupRecord> } {
  const key = `${ADDON_CHECKED_PREFIX}${addonId}`
  const previous = read(key, parseCheckup)
  if (previous.kind === 'unknown') return { result: 'unknown', previous }
  if (previous.kind === 'ok') {
    const p = previous.value
    if (p.base === next.base && p.baseVersion === next.baseVersion && p.addonVersion === next.addonVersion && p.state === next.state) return { result: 'same', previous }
  }
  const rec: AddonCheckupRecord = { v: 1, base: next.base, baseVersion: next.baseVersion, addonVersion: next.addonVersion, state: next.state, at: now }
  return { result: setRaw(key, JSON.stringify(rec)) ? 'wrote' : 'unsaved', previous }
}

/** 只给测试用:清掉内存里那份(沙箱)和「报过」的记号。 */
export function resetAddonSurfaceForTest(): void {
  memory.clear()
  warned.clear()
}
