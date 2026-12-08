/**
 * 拓展的宿主控制(插件拓展第 1 期第 5 步,2026-12-05):设置 › 插件 › 详情页「拓展」一节背后的四件事。
 *
 *  · 熔断:一个拓展(这一版)60 秒内明确算到它头上的错(attribution.ts 记的账)满 3 次 → 宿主**停住**这个拓展(不拨用户的开关,
 *    设置里写「已暂停 · 连续出错」),发一条通知;「重新启用」或用户亲手把它打开(flipPlugin)解开。停住按拓展版本记:
 *    拓展换了版本自动解开,错账也按版本数。开发副本照 `ctx.internals` 的口径**不熔断**(作者正对着它调,调到一半被宿主停掉
 *    反而碍事),只在控制台说一句;同 id 同版本的安装版留下的停住记录也不作用于开发副本。
 *    原插件自己的错不经 attribution,不会算到拓展头上;拓展自己起的定时器里的错归属说不清,也不计数(4.4)。
 *  · 「只跑原版」:按原插件记。打开 = 宿主停住它上面的全部拓展;关掉 = 各自回到原来的开关状态(开关一个没动过)。
 *  · 排序:按原插件记拓展的先后。挂接表的 byBase 按它排(派发、听事、详情页都读 byBase),改了顺序不用重起谁。
 *  · 最小体检:任何会改变核对结果的时刻(挂接表变了、原插件起停 / 换版 / setup 落定、命令表变了)逐条按 presence.ts 核对。
 *    只认确定的结果:'present' / 'absent';'not-yet'、'unknown' 一律不动(读不到 ≠ 没有)。没对上的那条记 'mismatch';
 *    它是必需的那条(没标 optional)→ 这个拓展的其余挂接记 'paused'(只停它对原插件的挂接,不拆它)。只改自己设过的状态,
 *    别的步设的('waiting' / 'not-shown' / 'faulted' …)不碰。结果**不落盘**:对上了自动复原,退回旧版自然恢复。
 *    主窗发一封收件箱信(同一原插件版本、同一结果只发一次;发成功了才记下)。
 *    点名的活动信号(`ctx.base.on('activity:<名字>')`)的判法见 signals.ts checkSignalTarget:`ctx.activity.log` 不查声明,
 *    所以只有「这一版没声明、本机也没见这一版记过、以前却见它声明过」才算没了;要用的两样本机记录(以前声明过的名字、
 *    这一版记过的名字)由这里在体检时传进去。核对前先把原插件这一版声明的名字并进记录。
 *    证据只为「判得出结论的名字」收,由这里说了算(signals.ts 的探针 AddonActivityProbe):「待证实」= 记录里以前见它声明过、
 *    这一版没声明、这一版也还没见它记过。原插件记一条待证实的名字(原函数没同步抛错就算,不看 detail)→ 同步记下「这一版记过」
 *    (内存 + 本机记录)、排一次体检,被判没对上的挂接在发信(宏任务)前复原;别的名字一概不记,原插件记活动照旧走原样那条路。
 *    待证实按此刻装着的版本现算(记录在内存里留一份,体检、storage 事件、起动时刷新),所以原插件换版后在 setup 里记的、
 *    拓展的挂接还没登记时记的也算。信号挂接没对上之后记录读不出来 / 被清掉(核对变成 'unknown')→ 放开这一条(只信号这一类)。
 *
 * 存在 localStorage(各窗口共用,storage 事件跟上),设置浮窗看得到主窗里熔断的结果。分四处存,谁写谁的,互不覆盖
 * (Codex 评审 12-05:合成一份时,设置里拖一下排序和主窗熔断同时写,后写的会把停住记录盖掉):
 *    `forsion.pluginAddons.v1`              只跑原版、排序(用户在设置里改)
 *    `forsion.pluginAddons.hold.<拓展 id>`  熔断停住(一个拓展一条:写 / 删都不用先读整份)
 *    `forsion.pluginAddons.notified`        体检发过信的记号(只主窗写)
 *    `forsion.pluginAddons.events`          见过的活动名:原插件(运行身份)→ `{ declared: 见它声明过的名字(只增不删,
 *                                           满 200 个不再加), logged: { 名字: 最近一次记成功时的原插件版本 } }`
 *                                           (体检和原插件记待证实的名字时写,只在集合长了 / 某个名字的版本变了才写:
 *                                           别的窗口收到 storage 事件会重新体检,无条件写就是跨窗口死循环;
 *                                           读不出来的同一份原文只另存一次)
 *    `forsion.pluginAddons.surface.v1.<原插件>`  原插件「拓展面」按版本的快照(第 2 期第 1 步,surface.ts;体检核对前并,只增不减)
 *    `forsion.pluginAddons.checked.v1.<拓展>`    拓展上次体检时原插件的版本和整体状态(第 2 期第 1 步,surface.ts;只主窗写)
 *                                           这两份读不出来 = 不知道:不写、不覆盖,只报一条开发日志(不另存原文)。
 * 体检结果每个窗口自己算(各窗口有各自的插件实例和挂接表)。整体状态(拓展照常 / 少一处 / 没对上 / 停住 …)由 `addonStatus`
 * 按 state.ts 的优先级表推,设置页、提示、信、上次体检的记录都读它。
 *
 * 读失败:某一份读不出来时当「不知道」—— 不停住任何拓展(停住是宿主替用户做的临时决定,不是用户的数据),也不拿空的覆盖:
 * 要写之前先把读不出来的原文原样另存到 `<key>.unreadable.<时间>`,另存不成就不写。停住记录写不进去(存储满)时,
 * 这个窗口照样停住它(只记在内存,别的窗口看不到)。见过的活动名读不出来 = 没见过(没声明的活动名一律判不了,照常送达);
 * 「这一版记过」写不进去时这个窗口照样认(内存里一份)。
 *
 * ⚠️ 开关关着:这里一个 key 不写、一个监听不挂。pluginStore 只在创建时 `attachAddonStoreHost` 存一个引用,
 * 真正订阅要等开关开着时第一次走到 host.ts 的入口(`startAddonControl`);设置页的组件开关关着时不挂载订阅的那一层。
 */
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import { currentLocale, translate } from '../../../i18n'
import { pluginDisplayName } from '../display'
import type { AmadeusPlugin } from '../types'
import { addonFaults, clearAddonFaults, onAddonFault, type AddonFault } from './attribution'
import { addonsEnabled } from './flag'
import { checkCommandTarget } from './commands'
import { addonHooks } from './hookTable'
import { checkHookTarget, type AddonPresenceEnv } from './presence'
import { setActivityProbe } from './signals'
import { ADDON_RUNNING_STATES, deriveAddonState, splitMismatches, type AddonStateResult } from './state'
import { ADDON_CHECKED_PREFIX, ADDON_SURFACE_PREFIX, noteAddonCheckup, noteAddonSurface, resetAddonSurfaceForTest } from './surface'
import type { AddonHookRecord, AddonHookStatus, AddonPresence } from './types'
import './messages'

export const ADDON_FAULT_WINDOW_MS = 60_000
export const ADDON_FAULT_LIMIT = 3
const PREFIX = 'forsion.pluginAddons.'
/** 只跑原版、排序。 */
export const ADDON_CONTROL_KEY = `${PREFIX}v1`
/** 一个拓展一条的熔断停住记录。 */
export const ADDON_HOLD_PREFIX = `${PREFIX}hold.`
const NOTIFIED_KEY = `${PREFIX}notified`
/** 见过的活动名(体检判点名的活动信号用,见文件头)。 */
export const ADDON_EVENTS_KEY = `${PREFIX}events`
/** 每个原插件最多记这么多个声明过的名字 / 记过的名字(满了不再加:只增不删,几个窗口来回并也不会翻来覆去)。 */
export const ADDON_EVENTS_CAP = 200

/** 熔断停住的记录。 */
export interface AddonHold {
  reason: 'faulted'
  /** 停住时拓展的版本:换了版本这条不再生效。 */
  version: string
  at: number
  /** 最近几次的报错(只给「看报错」)。 */
  errors: string[]
}

export interface AddonControlState {
  /** 开着「只跑原版」的原插件(运行身份)。 */
  originalOnly: string[]
  /** 被熔断停住的拓展(运行身份 → 记录)。 */
  holds: Record<string, AddonHold>
  /** 原插件(运行身份)→ 拓展的先后(运行身份)。 */
  order: Record<string, string[]>
}

/** 体检发过信的记号:原插件(运行身份)→ 这一版发过的那几种结果。 */
type Notified = Record<string, { version: string; sent: string[] }>

/** 见过的活动名:原插件(运行身份)→ 见它声明过的名字、每个名字最近一次记成功时的原插件版本。 */
type SeenEvents = Record<string, { declared: string[]; logged: Record<string, string> }>

/** pluginStore 交来的那一面:读快照、对齐、发通知。这里不 import store(store 经 host.ts import 这里,别成环)。 */
export interface AddonStoreHost {
  snapshot(): {
    plugins: readonly AmadeusPlugin[]
    activeIds: readonly string[]
    commands: readonly { pluginId: string; item: { id: string } }[]
    /** 第 2 期第 1 步加:拓展面快照记原插件登记的视图。 */
    views: readonly { pluginId: string; item: { id: string } }[]
    /** 第 2 期第 1 步加:整体状态的「加载失败」。 */
    lastSetupError: Readonly<Record<string, string | undefined>>
  }
  /** 用户的开关开着吗(pluginWanted;第 2 期第 1 步加)。 */
  wanted(p: AmadeusPlugin): boolean
  /** 还差哪些前置(unmetPluginDeps;第 2 期第 1 步加)。 */
  unmet(p: AmadeusPlugin): readonly { reason: string }[]
  /** 重新对齐「哪些插件该跑」(desiredIds 会经 host.ts 的 addonHeld 问这里)。 */
  reconcile(): void
  /** 插件表 / 在跑的 / 命令表变了。返回退订。 */
  subscribe(listener: () => void): () => void
  /** 某个插件这一代的 setup 落定了。返回退订。 */
  onSettled(listener: (id: string) => void): () => void
  settled(id: string): boolean
  /** 主窗(收件箱信只主窗发)。 */
  isMain(): boolean
  toast(input: { title: string; text: string; event: string; dedupeKey: string }): void
  /** 发一封收件箱信;发成功了才 resolve true。 */
  inbox(senderPluginId: string, title: string, body: string): Promise<boolean>
}

const isStr = (x: unknown): x is string => typeof x === 'string'
const strList = (x: unknown): string[] => (Array.isArray(x) ? x.filter(isStr) : [])
const record = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {})
const parseJson = (raw: string): unknown => { try { return JSON.parse(raw) } catch { return undefined } }

type Prefs = Pick<AddonControlState, 'originalOnly' | 'order'>
const emptyPrefs = (): Prefs => ({ originalOnly: [], order: {} })
/** null = 读不出来(不是「没有」)。 */
function parsePrefs(raw: string): Prefs | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const order: Record<string, string[]> = {}
  for (const [id, list] of Object.entries(record(o.order))) order[id] = strList(list)
  return { originalOnly: strList(o.originalOnly), order }
}
function parseHold(raw: string): AddonHold | null {
  const r = record(parseJson(raw))
  return r.reason === 'faulted' && isStr(r.version)
    ? { reason: 'faulted', version: r.version, at: typeof r.at === 'number' ? r.at : 0, errors: strList(r.errors).slice(-ADDON_FAULT_LIMIT) }
    : null
}
function parseNotified(raw: string): Notified | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: Notified = {}
  for (const [id, x] of Object.entries(v as Record<string, unknown>)) {
    const r = record(x)
    if (isStr(r.version)) out[id] = { version: r.version, sent: strList(r.sent) }
  }
  return out
}
/** 只认整份都对得上形状的(哪一条不对就整份当读不出来:写之前另存原文,不悄悄丢掉其中一条)。 */
function parseSeenEvents(raw: string): SeenEvents | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: SeenEvents = {}
  for (const [id, x] of Object.entries(v as Record<string, unknown>)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null
    const { declared, logged } = x as Record<string, unknown>
    if (!Array.isArray(declared) || !declared.every(isStr)) return null
    if (!logged || typeof logged !== 'object' || Array.isArray(logged) || !Object.values(logged).every(isStr)) return null
    out[id] = { declared: [...declared], logged: { ...(logged as Record<string, string>) } }
  }
  return out
}

let cache: AddonControlState | null = null
let rev = 0
/** 这个窗口停住了、但没能写进存储的(存储满 / 用不了):照样停住,只在这个窗口。重新启用时一并清。 */
const memHolds = new Map<string, AddonHold>()
const viewListeners = new Set<() => void>()

/** 从存储读一遍(读不出来的那份当没有:不停住任何拓展)。存储本身用不了 = 全空。 */
function readAll(): AddonControlState {
  const out: AddonControlState = { ...emptyPrefs(), holds: {} }
  try {
    const raw = localStorage.getItem(ADDON_CONTROL_KEY)
    const prefs = raw == null ? null : parsePrefs(raw)
    if (prefs) Object.assign(out, prefs)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(ADDON_HOLD_PREFIX)) continue
      const hold = parseHold(localStorage.getItem(key) ?? '')
      if (hold) out.holds[key.slice(ADDON_HOLD_PREFIX.length)] = hold
    }
  } catch { /* 存储用不了:只认这个窗口自己记下的 */ }
  for (const [id, hold] of memHolds) out.holds[id] ??= hold
  return out
}

/** 此刻的记录。 */
export function addonControlState(): AddonControlState {
  if (!cache) cache = readAll()
  return cache
}

/** 记录每变一次加一(设置页用 useSyncExternalStore 订阅)。 */
export function addonControlRevision(): number {
  return rev
}

export function subscribeAddonControl(listener: () => void): () => void {
  viewListeners.add(listener)
  return () => { viewListeners.delete(listener) }
}

function changed(): void {
  cache = null
  rev++
  addonHooks.orderChanged()
  for (const l of [...viewListeners]) {
    try { l() } catch (e) { console.error('[amadeus] add-on control listener failed', e) }
  }
}

/** `backupOnce` 时记下的「这份原文已经另存成功过」(key → 原文)。 */
const backedUp = new Map<string, string>()

/** 读新的、改、写回一份 JSON。读不出来的原文先原样另存到 `<key>.unreadable.<时间>`,另存不成就不写(返回 false)。
 *  `mutate` 回 false = 没改:什么都不写(不另存、不写回;读不出来的原文也原样留着),返回 true。
 *  `backupOnce`:同一份读不出来的原文另存成功过一次就不再另存(主记录一直写不进去时,不是每次都多存一份),照样试着写回。 */
function updateJson<T>(key: string, parse: (raw: string) => T | null, empty: () => T, mutate: (v: T) => void | boolean, opts?: { backupOnce?: boolean }): boolean {
  let raw: string | null
  try { raw = localStorage.getItem(key) } catch { return false }
  const cur = raw == null ? empty() : parse(raw)
  const next = cur ?? empty()
  if (mutate(next) === false) return true
  if (cur == null && !(opts?.backupOnce && backedUp.get(key) === raw)) {
    try {
      localStorage.setItem(`${key}.unreadable.${Date.now()}`, raw!)
      if (opts?.backupOnce) backedUp.set(key, raw!)
    } catch (e) {
      console.warn(`[amadeus] ${key} is unreadable and could not be backed up; left as it is`, e)
      return false
    }
  }
  try {
    localStorage.setItem(key, JSON.stringify(next))
    return true
  } catch (e) {
    console.warn(`[amadeus] ${key} not saved`, e)
    return false
  }
}

/** 写 / 删一条停住记录。原来那条读不出来时先原样另存(同 updateJson),另存不成就不动它。写成了回 true。 */
function setHold(addonId: string, hold: AddonHold | null): boolean {
  const key = `${ADDON_HOLD_PREFIX}${addonId}`
  try {
    const raw = localStorage.getItem(key)
    if (raw != null && !parseHold(raw)) localStorage.setItem(`${key}.unreadable.${Date.now()}`, raw)
    if (hold) localStorage.setItem(key, JSON.stringify(hold))
    else localStorage.removeItem(key)
    return true
  } catch (e) {
    console.warn('[amadeus] add-on hold not saved', e)
    return false
  }
}

// ── 谁是谁的拓展 ───────────────────────────────────────────────────────────────

/** 拓展叠在哪个插件上(按别名表对到运行身份;原插件没装 = undefined)。不是拓展 = undefined。 */
export function baseOfAddon(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AmadeusPlugin | undefined {
  const ext = p.extends?.[0]
  if (!ext) return undefined
  const base = pluginDependencyIndex(plugins).get(ext.id)
  return base && base.id !== p.id ? base : undefined
}

/** 按用户排的先后排(没排过的跟在后面,保持原来的先后)。 */
export function sortByAddonOrder<T>(list: readonly T[], order: readonly string[] | undefined, idOf: (x: T) => string): T[] {
  if (!order?.length || list.length < 2) return [...list]
  const at = (x: T): number => { const i = order.indexOf(idOf(x)); return i < 0 ? order.length : i }
  return list.map((x, i) => [x, i] as const).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([x]) => x)
}

/** 叠在 `baseId` 上的拓展(含被门禁挡下的),按用户排的先后。 */
export function addonsOf(baseId: string, plugins: readonly AmadeusPlugin[]): AmadeusPlugin[] {
  const index = pluginDependencyIndex(plugins)
  const list = plugins.filter((p) => {
    const ext = p.extends?.[0]
    return !!ext && p.id !== baseId && index.get(ext.id)?.id === baseId
  })
  return sortByAddonOrder(list, addonControlState().order[baseId], (p) => p.id)
}

/** 熔断那条记录(只认这一版的;开发副本不熔断,同 id 同版本的安装版留下的记录也不算)。 */
export function addonHold(p: AmadeusPlugin): AddonHold | undefined {
  if (p.dev) return undefined
  const hold = addonControlState().holds[p.id]
  return hold && hold.version === p.version ? hold : undefined
}

/** 宿主此刻为什么停住这个拓展:'original-only'(原插件开着只跑原版)/ 'faulted'(熔断)/ null(没停住)。 */
export function addonHoldReason(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): 'original-only' | 'faulted' | null {
  if (!p.extends?.length) return null
  const base = baseOfAddon(p, plugins)
  if (base && addonControlState().originalOnly.includes(base.id)) return 'original-only'
  return addonHold(p) ? 'faulted' : null
}

export function originalOnly(baseId: string): boolean {
  return addonControlState().originalOnly.includes(baseId)
}

// ── 用户在设置里做的 ───────────────────────────────────────────────────────────

/** 「只跑原版」:开 = 停住 `baseId` 上的全部拓展;关 = 各自回到原来的开关状态。 */
export function setOriginalOnly(baseId: string, on: boolean): void {
  updateJson(ADDON_CONTROL_KEY, parsePrefs, emptyPrefs, (s) => {
    s.originalOnly = s.originalOnly.filter((x) => x !== baseId)
    if (on) s.originalOnly.push(baseId)
  })
  changed()
  host?.reconcile()
}

/** 「重新启用」:解开熔断,清掉它的错账(这个窗口的;别的窗口经 storage 事件各自清)。 */
export function reenableAddon(addonId: string): void {
  if (addonControlState().holds[addonId]) {
    memHolds.delete(addonId)
    setHold(addonId, null)
    changed()
  }
  forgetFaults(addonId)
  host?.reconcile()
}

/** 用户亲手打开一个插件(插件卡、详情页、「拓展」一节的开关都走 flipPlugin):是被熔断停住的拓展就一并解开。
 *  开关关着 / 不是拓展:什么都不做(不读不写存储)。 */
export function addonUserEnabled(p: AmadeusPlugin): void {
  if (!addonsEnabled() || !p.extends?.length) return
  forgetFaults(p.id)
  if (p.dev) return // 开发副本本来就不吃停住记录;别替它把同 id 安装版的那条解了
  cache = null // 别的窗口可能刚写下停住、storage 事件还没到:重读一遍再判
  if (addonControlState().holds[p.id]) reenableAddon(p.id)
}

/** 拖动排序之后:`ids` 是 `baseId` 上拓展的新先后。 */
export function setAddonOrder(baseId: string, ids: readonly string[]): void {
  updateJson(ADDON_CONTROL_KEY, parsePrefs, emptyPrefs, (s) => { s.order[baseId] = [...ids] })
  changed()
}

// ── 熔断 ──────────────────────────────────────────────────────────────────────

/** 错账按拓展的这一版数:换了版本、开发副本和安装版互换,都从头数。 */
const strikes = new Map<string, { tag: string; times: number[] }>()
const strikeTag = (p: AmadeusPlugin): string => `${p.version}${p.dev ? '+dev' : ''}`
let reconcileQueued = false

function forgetFaults(addonId: string): void {
  strikes.delete(addonId)
  clearAddonFaults(addonId)
}

/** 熔断后的对齐推到这一轮之后:错可能是在插件起停当中(比如 disposer 里)记下的,当场对齐会重入。 */
function reconcileSoon(): void {
  if (reconcileQueued) return
  reconcileQueued = true
  queueMicrotask(() => { reconcileQueued = false; host?.reconcile() })
}

function onFault(fault: AddonFault): void {
  if (!host) return
  const snap = host.snapshot()
  const p = snap.plugins.find((x) => x.id === fault.addonId)
  if (!p?.extends?.length || !snap.activeIds.includes(p.id)) return // 已经停了的迟到账不算
  const prev = strikes.get(p.id)
  const tag = strikeTag(p)
  const recent = (prev && prev.tag === tag ? prev.times : []).filter((t) => fault.at - t < ADDON_FAULT_WINDOW_MS)
  recent.push(fault.at)
  if (recent.length < ADDON_FAULT_LIMIT) { strikes.set(p.id, { tag, times: recent }); return }
  strikes.delete(p.id)
  if (p.dev) {
    console.warn(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; development copies are not paused automatically`)
    return
  }
  const errors = addonFaults(p.id).slice(-ADDON_FAULT_LIMIT).map((f) => f.message)
  const hold: AddonHold = { reason: 'faulted', version: p.version, at: fault.at, errors }
  if (!setHold(p.id, hold)) memHolds.set(p.id, hold) // 存不下:这个窗口照样停住它
  changed()
  console.error(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; paused`)
  reconcileSoon()
  const locale = currentLocale()
  const base = baseOfAddon(p, snap.plugins)
  const baseName = base ? pluginDisplayName(base, locale) : p.extends[0].id
  host.toast({
    title: translate('pluginhost.addonFaulted.title', { name: pluginDisplayName(p, locale) }),
    text: translate('pluginhost.addonFaulted', { count: ADDON_FAULT_LIMIT, base: baseName }),
    event: `plugin:${base?.id ?? p.id}`,
    dedupeKey: `addon-fault:${p.id}`,
  })
}

// ── 体检 ──────────────────────────────────────────────────────────────────────

type Checker = (hook: AddonHookRecord, env: AddonPresenceEnv) => AddonPresence
let checker: Checker = checkHookTarget
/** 这里设过的状态(只复原自己设的,别的步设的不碰)。 */
let mine = new WeakMap<AddonHookRecord, AddonHookStatus>()
let queued = false
/** 这个窗口这次运行里发过 / 正在发的信(发失败的这次运行不再重试,免得每次对齐都去敲一遍不在的后端)。 */
const inboxTried = new Set<string>()

const claim = (h: AddonHookRecord, status: AddonHookStatus): void => { mine.set(h, status); addonHooks.setStatus(h.id, status) }
const release = (h: AddonHookRecord): void => { mine.delete(h); addonHooks.setStatus(h.id, 'ok') }

/** 挂接没对上的那几条,按必需 / 可有可无分开(同 `addonStatus().mismatched`,只看挂接表)。 */
export function addonMismatches(addonId: string): { required: AddonHookRecord[]; optional: AddonHookRecord[] } {
  return splitMismatches(addonHooks.byAddon(addonId))
}

// ── 整体状态(第 2 期第 1 步:设置页、提示、信、上次体检的记录都读这一处) ─────────────

/** 推导时交给 state.ts 的一条挂接:有效状态 + 挂接表里那一条。 */
interface StatusHook { status: AddonHookStatus; optional?: boolean; record: AddonHookRecord }

/** 一个拓展此刻的整体状态,连同推出它的事实。 */
export interface AddonStatus extends AddonStateResult<AddonHookRecord> {
  /** 宿主为什么停住它(addonHoldReason 的结论:只跑原版先于熔断)。不看用户的开关。 */
  holdReason: 'original-only' | 'faulted' | null
  /** 熔断那条记录(看报错用)。 */
  hold?: AddonHold
  /** 加载失败的报错。 */
  setupError?: string
}

/** 挂接表里状态是 'ok' 的那几条再细分:命令这次还没登记(原插件还没落定)= 'waiting',样式 = 'unchecked'。
 *  只在这里推,不写进挂接表(signals / 体检 / view.ts 都按 status === 'ok' 判,写了就是行为变更)。 */
function effectiveStatus(h: AddonHookRecord, commands: readonly { pluginId: string; item: { id: string } }[]): AddonHookStatus {
  if (h.status !== 'ok') return h.status
  if (h.kind === 'style') return 'unchecked'
  if (h.kind.startsWith('command-') && checkCommandTarget(h, commands, !!host?.settled(h.baseId)) === 'not-yet') return 'waiting'
  return 'ok'
}

/** 一个拓展此刻的整体状态(state.ts 的优先级表)。宿主还没接上 = 读不到。 */
export function addonStatus(a: AmadeusPlugin): AddonStatus {
  if (!host) return { state: 'unreadable', hooks: [], mismatched: { required: [], optional: [] }, counts: {}, holdReason: null }
  const snap = host.snapshot()
  const holdReason = addonHoldReason(a, snap.plugins)
  const hold = addonHold(a)
  const setupError = snap.lastSetupError[a.id] || undefined
  const unmet = host.unmet(a)
  const hooks: StatusHook[] = addonHooks.byAddon(a.id).map((h) => ({ status: effectiveStatus(h, snap.commands), optional: h.optional, record: h }))
  const r = deriveAddonState<StatusHook>({
    blocked: !!a.blocked,
    enabled: host.wanted(a),
    originalOnly: holdReason === 'original-only',
    faulted: holdReason === 'faulted',
    setupFailed: !!setupError,
    active: snap.activeIds.includes(a.id),
    deps: unmet.some((u) => u.reason === 'version') ? 'too-old' : unmet.some((u) => u.reason === 'missing') ? 'missing' : unmet.length ? 'off' : undefined,
    hooks,
  })
  const rec = (list: StatusHook[]): AddonHookRecord[] => list.map((h) => h.record)
  return {
    state: r.state,
    hooks: rec(r.hooks),
    mismatched: { required: rec(r.mismatched.required), optional: rec(r.mismatched.optional) },
    counts: r.counts,
    holdReason,
    ...(hold ? { hold } : {}),
    ...(setupError ? { setupError } : {}),
  }
}

function scheduleCheckup(): void {
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    try { runAddonCheckup() } catch (e) { console.error('[amadeus] add-on checkup failed', e) }
  })
}

// ── 见过的活动名(点名的活动信号的判法要用,见文件头) ─────────────────────────────

/** 这个窗口这次运行里见原插件哪一版记成功过哪个名字(原插件 → 名字 → 版本)。本机记录写不进去时照样认。 */
const memLogged = new Map<string, Map<string, string>>()
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
const declaredNames = (p: AmadeusPlugin): string[] => (p.events ?? []).map((e) => e?.name).filter(isStr)

/** 本机记录在内存里的一份,给探针现算「待证实」:起动时(只读)、每次体检并完声明后、storage 事件时刷新,记证据时跟着改。
 *  null = 没有记录可用(读不出来 / 存储用不了):什么都不待证实。 */
let seenCache: SeenEvents | null = null

/** 只读地读一遍本机记录:没有 = 空的;读不出来 / 存储用不了 = null。 */
function readSeenEvents(): SeenEvents | null {
  try {
    const raw = localStorage.getItem(ADDON_EVENTS_KEY)
    return raw == null ? {} : parseSeenEvents(raw)
  } catch {
    return null
  }
}

/** 体检核对前:把这几个原插件这一版声明的活动名并进本机记录(只增;满了不再加;集合长了才写)。
 *  回并好的那份;存储用不了 = null。读不出来的那份按空的并(写之前 updateJson 先另存原文,同一份原文只另存一次),
 *  结果和「不知道」一样:里面只有这一版声明的名字,没声明的一个都判不成没了;这时也什么都不待证实。 */
function noteDeclaredEvents(bases: readonly AmadeusPlugin[]): SeenEvents | null {
  let seen: SeenEvents | null = null
  let readable = true
  const parse = (raw: string): SeenEvents | null => { const v = parseSeenEvents(raw); readable = v !== null; return v }
  updateJson<SeenEvents>(ADDON_EVENTS_KEY, parse, () => ({}), (rec) => {
    seen = rec
    let grew = false
    for (const base of bases) {
      const entry = hasOwn(rec, base.id) ? rec[base.id] : { declared: [], logged: {} }
      let added = false
      for (const name of declaredNames(base)) {
        if (entry.declared.length >= ADDON_EVENTS_CAP) break
        if (!entry.declared.includes(name)) { entry.declared.push(name); added = true }
      }
      if (added) { rec[base.id] = entry; grew = true }
    }
    return grew
  }, { backupOnce: true })
  seenCache = readable ? seen : null
  return seen
}

/** 原插件这一版(`base.version`)记成功过的名字:本机记录里的 ∪ 这个窗口内存里的。 */
function loggedThisVersion(base: AmadeusPlugin, seen: SeenEvents | null): string[] {
  const out = new Set<string>()
  const stored = seen && hasOwn(seen, base.id) ? seen[base.id].logged : {}
  for (const [name, version] of Object.entries(stored)) if (version === base.version) out.add(name)
  for (const [name, version] of memLogged.get(base.id) ?? []) if (version === base.version) out.add(name)
  return [...out]
}

/** 探针(signals.ts AddonActivityProbe.pending):这个名字待证实吗 —— 记录里以前见它声明过、此刻装着的这一版没声明、
 *  这一版也还没见它记过。按此刻装着的版本现算(原插件换版后在 setup 里记的也对得上;不要求此刻有挂接)。 */
function pendingEvidence(baseId: string, name: string): boolean {
  const entry = seenCache && hasOwn(seenCache, baseId) ? seenCache[baseId] : undefined
  if (!entry || !entry.declared.includes(name) || !host) return false
  const base = host.snapshot().plugins.find((p) => p.id === baseId)
  if (!base || declaredNames(base).includes(name)) return false
  if (hasOwn(entry.logged, name) && entry.logged[name] === base.version) return false
  return memLogged.get(baseId)?.get(name) !== base.version
}

/** 探针(AddonActivityProbe.logged):原插件记成了一个待证实的名字 → 记下「这一版记过」(内存一份、本机记录一份,变了才写),
 *  排一次体检(微任务:被判没对上的挂接在发信的宏任务之前复原,这一次的事件也送得到)。别的名字一概不记。 */
function onActivityLogged(baseId: string, name: string): void {
  if (!pendingEvidence(baseId, name)) return
  const base = host!.snapshot().plugins.find((p) => p.id === baseId)!
  const mem = memLogged.get(baseId) ?? new Map<string, string>()
  mem.set(name, base.version)
  memLogged.set(baseId, mem)
  if (seenCache && hasOwn(seenCache, baseId)) seenCache[baseId].logged[name] = base.version
  updateJson<SeenEvents>(ADDON_EVENTS_KEY, parseSeenEvents, () => ({}), (rec) => {
    const entry = hasOwn(rec, baseId) ? rec[baseId] : { declared: [], logged: {} }
    if (hasOwn(entry.logged, name) && entry.logged[name] === base.version) return false
    entry.logged[name] = base.version
    rec[baseId] = entry
  }, { backupOnce: true })
  scheduleCheckup()
}

/** 逐条核对一遍(见文件头「最小体检」)。幂等:结果没变就什么都不改、不通知(见过的活动名也只在集合长了才写)。 */
export function runAddonCheckup(): void {
  if (!host) return
  const snap = host.snapshot()
  // 这次起来已经落定的原插件:第 2 步的命令核对据此把「没登记」从「还没出现」改判成「没了」(AddonPresenceEnv.settledBases)。
  const settledBases = snap.plugins.filter((p) => snap.activeIds.includes(p.id) && host!.settled(p.id)).map((p) => p.id)
  const seen = noteDeclaredEvents(snap.plugins.filter((p) => addonHooks.byBase(p.id).length))
  // 记录这一步出什么错(插件登记了坏条目之类)都不能拦下后面第 1 期的核对和发信
  if (host.isMain()) { try { noteSurfaces(snap, settledBases, seen) } catch (e) { console.warn('[amadeus] add-on surface snapshot skipped', e) } }
  for (const base of snap.plugins) {
    const hooks = addonHooks.byBase(base.id)
    if (!hooks.length) continue
    const env: AddonPresenceEnv & { settledBases: readonly string[] } = {
      commands: snap.commands,
      events: base.events,
      settledBases,
      declaredBefore: seen && hasOwn(seen, base.id) ? seen[base.id].declared : undefined,
      loggedThisVersion: loggedThisVersion(base, seen),
    }
    for (const h of hooks) {
      const presence = checker(h, env)
      if (presence === 'present') {
        if (mine.get(h) === 'mismatch' && h.status === 'mismatch') release(h)
      } else if (presence === 'absent') {
        if (h.status === 'ok' || (mine.has(h) && mine.get(h) === h.status)) claim(h, 'mismatch')
      } else if (presence === 'unknown' && h.kind === 'signal') {
        // 信号:没对上之后本机记录读不出来 / 被清掉,不再判得出「没了」→ 放开体检自己设的那条(照常送达)
        if (mine.get(h) === 'mismatch' && h.status === 'mismatch') release(h)
      }
      // 其余('not-yet' / 别的种类的 'unknown'):不知道,不动
    }
    const byAddon = new Map<string, AddonHookRecord[]>()
    for (const h of hooks) byAddon.set(h.addonId, [...(byAddon.get(h.addonId) ?? []), h])
    for (const list of byAddon.values()) {
      const broken = list.some((h) => h.status === 'mismatch' && !h.optional)
      for (const h of list) {
        if (broken && h.status === 'ok') claim(h, 'paused')
        else if (!broken && mine.get(h) === 'paused' && h.status === 'paused') release(h)
      }
    }
    if (host.isMain()) notifyCheckup(base, byAddon, snap.plugins)
  }
  if (host.isMain()) { try { noteCheckups(snap, settledBases) } catch (e) { console.warn('[amadeus] add-on checkup record skipped', e) } }
}

// ── 按版本落盘的记录(第 2 期第 1 步,surface.ts) ────────────────────────────────

/** 主窗最近一次记成的那一版(原插件 → 版本):变了 = 主窗见它换版(含起动后第一次见),快照里把这一版挪到最新、
 *  这一次的名字算「落定时就有的」。只在记成(写了 / 没变)之后才更新:没记成的下次体检照样当换版再试。 */
const surfaceVersion = new Map<string, string>()
/** 主窗最近一次并进去的那份(原插件 → 签名):一样就不读不写。快照那把 key 被外面改了 / 整个存储被清 → 清掉,下次体检重新并。 */
const surfaceSig = new Map<string, string>()
/** 主窗最近一次记下的上次体检(拓展 → 签名)。 */
const checkedSig = new Map<string, string>()

/** 这个插件登记的命令 / 视图的 id(去重、排序);没有字符串 id 的坏条目跳过(没名字可记,也不该拦下体检)。 */
function idsOf(list: readonly { pluginId: string; item: unknown }[], pluginId: string): string[] {
  const out = new Set<string>()
  for (const x of list) {
    if (x?.pluginId !== pluginId) continue
    const id = (x.item as { id?: unknown } | null | undefined)?.id
    if (isStr(id) && id) out.add(id)
  }
  return [...out].sort()
}

/** 主窗,体检核对前:装着拓展的原插件(在跑、这一版落定了、不是开发副本)把此刻的拓展面并进按版本的快照(只增不减,变了才写)。
 *  只主窗写(surface.ts 文件头:唯一的写者,不会跨窗口互相盖掉、来回淘汰)。 */
function noteSurfaces(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[], seen: SeenEvents | null): void {
  const loggedUnknown = seenCache === null // 体检的证据(见过的活动名)这一刻读不出来:这一次的 logged 不全
  for (const base of snap.plugins) {
    if (base.extends?.length || base.dev || !base.version || !settledBases.includes(base.id)) continue
    if (!addonsOf(base.id, snap.plugins).length) continue
    const declared = declaredNames(base)
    const obs = {
      baseId: base.id,
      packageId: base.packageId ?? base.id,
      version: base.version,
      commands: idsOf(snap.commands, base.id),
      views: idsOf(snap.views, base.id),
      events: [...new Set(declared)].sort(),
      logged: loggedThisVersion(base, seen).filter((n) => !declared.includes(n)).sort(),
      loggedUnknown,
    }
    const sig = JSON.stringify([obs.packageId, obs.version, obs.commands, obs.views, obs.events, obs.logged, loggedUnknown])
    const transition = surfaceVersion.get(base.id) !== base.version
    if (!transition && surfaceSig.get(base.id) === sig) continue
    const r = noteAddonSurface(obs, { transition })
    if (r === 'wrote' || r === 'same') { surfaceVersion.set(base.id, base.version); surfaceSig.set(base.id, sig) }
    else surfaceSig.delete(base.id) // 读不出来 / 写不进去:下次体检再试(读不出来的那份不覆盖,只报一次)
  }
}

/** 主窗,体检之后:在跑的拓展记下「上次体检时原插件是哪一版、当时的整体状态」(拓展和原插件都落定、两边都不是开发副本;
 *  结果变了才写)。拓展自己也要落定:async setup 还在等时记下「照常」,随后失败就没机会改了。
 *  只记在跑(含挂接没对上、整个拓展暂停的「没对上」)的状态:熔断立了记录、还没真拆掉的那一瞬(体检微任务排在拆卸前面),
 *  整体状态已是「出错被停」—— 这时不写,留着上一次真在跑时的那份(surface.ts 文件头)。
 *  开发副本的拓展遮住同一身份的安装版时也不写,免得盖掉安装版那份。 */
function noteCheckups(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[]): void {
  for (const a of snap.plugins) {
    if (!a.extends?.length || a.dev || !settledBases.includes(a.id)) continue
    const base = baseOfAddon(a, snap.plugins)
    if (!base || base.dev || !base.version || !settledBases.includes(base.id)) continue
    const { state } = addonStatus(a)
    if (!ADDON_RUNNING_STATES.has(state) && state !== 'mismatch') continue
    const next = { base: base.id, baseVersion: base.version, addonVersion: a.version, state }
    const sig = JSON.stringify(next)
    if (checkedSig.get(a.id) === sig) continue
    const { result } = noteAddonCheckup(a.id, next)
    if (result === 'wrote' || result === 'same') checkedSig.set(a.id, sig)
  }
}

/** 主窗:这个原插件上有拓展没对上 → 收件箱一封信。同一原插件版本、同一结果只发一次;发成功了才记下。
 *  「没对上 / 少一处」按这一次核对的挂接判(state.ts 的 splitMismatches,和整体状态推「没对上 / 少一处」是同一个函数),
 *  文案和触发条件同第 1 期 —— 不让「已停住」之类的整体状态盖过去(熔断后到真拆掉之间那一瞬也照发)。 */
function notifyCheckup(base: AmadeusPlugin, byAddon: Map<string, AddonHookRecord[]>, plugins: readonly AmadeusPlugin[]): void {
  const locale = currentLocale()
  const items: string[] = []
  const keys: string[] = []
  for (const [addonId, list] of byAddon) {
    const addon = plugins.find((p) => p.id === addonId)
    const name = addon ? pluginDisplayName(addon, locale) : addonId
    const m = splitMismatches(list) // 这一次核对的、挂在这个原插件上的那几条(state.ts 推「没对上 / 少一处」用的同一个函数)
    const state = m.required.length ? 'mismatch' : m.optional.length ? 'partial' : null
    if (state === 'mismatch') {
      items.push(translate('settings.amadeusPlugins.addons.notice.itemMismatch', { name }))
      keys.push(`${addonId}:mismatch`)
    } else if (state === 'partial') {
      items.push(translate('settings.amadeusPlugins.addons.notice.itemPartial', { name }))
      keys.push(`${addonId}:partial`)
    }
  }
  if (!items.length) return
  const result = keys.sort().join(',')
  const tried = `${base.id}@${base.version}|${result}`
  if (inboxTried.has(tried)) return
  let stored: Notified = {}
  try { stored = parseNotified(localStorage.getItem(NOTIFIED_KEY) ?? '{}') ?? {} } catch { /* 读不出来:当没发过 */ }
  const mark = stored[base.id]
  if (mark?.version === base.version && mark.sent.includes(result)) return
  inboxTried.add(tried)
  const baseName = pluginDisplayName(base, locale)
  const list = items.join(translate('common.listSep'))
  void host!.inbox(base.id,
    translate('pluginhost.addonCheckup.title', { base: baseName }),
    translate('pluginhost.addonCheckup.body', { base: baseName, version: base.version, list }))
    .then((ok) => {
      if (!ok) return
      updateJson<Notified>(NOTIFIED_KEY, parseNotified, () => ({}), (n) => {
        const cur = n[base.id]?.version === base.version ? n[base.id] : { version: base.version, sent: [] }
        if (!cur.sent.includes(result)) cur.sent = [...cur.sent, result].slice(-20)
        n[base.id] = cur
      })
    }, () => { /* 发不出去:这次运行不再试 */ })
}

// ── 接上 / 起动 ────────────────────────────────────────────────────────────────

let host: AddonStoreHost | null = null
let started = false
let offs: (() => void)[] = []

function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(PREFIX)) return
  if (e.key === NOTIFIED_KEY) return
  // 见过的活动名:别的窗口记下了声明 / 「这一版记过」→ 重新体检一次(体检只在集合长了才写,不会两个窗口来回写)
  if (e.key === ADDON_EVENTS_KEY) { seenCache = readSeenEvents(); scheduleCheckup(); return }
  if (e.key?.startsWith(`${ADDON_EVENTS_KEY}.`)) return // 另存的原文:什么都不触发
  // 拓展面快照:只主窗写;被外面改了(开发者工具、旧版本的主窗)→ 重新体检时再并一次(内容没长就不写)
  if (e.key?.startsWith(ADDON_SURFACE_PREFIX)) { // 非主窗不记快照:什么都不触发(不多跑一次体检)
    if (host?.isMain()) { surfaceSig.delete(e.key.slice(ADDON_SURFACE_PREFIX.length)); scheduleCheckup() }
    return
  }
  if (e.key?.startsWith(ADDON_CHECKED_PREFIX)) { checkedSig.delete(e.key.slice(ADDON_CHECKED_PREFIX.length)); return } // 上次体检:只主窗写;被外面改了下次重新核一遍
  const prev = addonControlState()
  changed()
  const next = addonControlState()
  for (const id of Object.keys(prev.holds)) if (!next.holds[id]) forgetFaults(id) // 别的窗口点了「重新启用」
  host?.reconcile()
  if (e.key === null) { // 整个存储被清了:见过的活动名、拓展面快照、上次体检也在里面
    seenCache = readSeenEvents()
    surfaceSig.clear()
    checkedSig.clear()
    scheduleCheckup()
  }
}

/** pluginStore 创建时交来那一面。只存引用,不订阅、不读写存储。 */
export function attachAddonStoreHost(h: AddonStoreHost): void {
  host = h
}

/** 开关开着时第一次走到入口:挂上熔断、体检、跨窗口同步、挂接表的排序。重复调用无事。 */
export function startAddonControl(): void {
  if (started || !host) return
  started = true
  addonHooks.setOrder((baseId) => addonControlState().order[baseId])
  offs = [
    onAddonFault(onFault),
    addonHooks.subscribe(() => scheduleCheckup()),
    host.subscribe(() => scheduleCheckup()),
    host.onSettled(() => scheduleCheckup()),
    () => addonHooks.setOrder(null),
    () => setActivityProbe(null),
  ]
  // 待证实的名字:在原插件 setup 之前就要问得到(desiredIds 先于起插件走到这里),所以这里先只读地读一遍记录
  seenCache = readSeenEvents()
  setActivityProbe({ pending: pendingEvidence, logged: onActivityLogged })
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
    offs.push(() => window.removeEventListener('storage', onStorage))
  }
  // 挂上监听之前读到的那份可能已经旧了(设置页的卡片先读过,别的窗口随后熔断):挂上之后重读,再回答 desiredIds
  cache = null
  scheduleCheckup()
}

/** 只给测试用:撤掉订阅、清空缓存和计数;`check` 换掉核对函数(四种结果都能喂)。宿主引用保留(store 是单例)。 */
export function resetAddonControlForTest(opts?: { check?: Checker }): void {
  for (const off of offs) off()
  offs = []
  started = false
  cache = null
  strikes.clear()
  memHolds.clear()
  memLogged.clear()
  seenCache = null
  backedUp.clear()
  inboxTried.clear()
  resetAddonSurfaceForTest()
  surfaceVersion.clear()
  surfaceSig.clear()
  checkedSig.clear()
  mine = new WeakMap()
  queued = false
  reconcileQueued = false
  checker = opts?.check ?? checkHookTarget
}

/** 只给测试用:此刻有没有挂上订阅。 */
export function addonControlStartedForTest(): boolean {
  return started
}
