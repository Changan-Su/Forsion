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
 *
 * 存在 localStorage(各窗口共用,storage 事件跟上),设置浮窗看得到主窗里熔断的结果。分三处存,谁写谁的,互不覆盖
 * (Codex 评审 12-05:合成一份时,设置里拖一下排序和主窗熔断同时写,后写的会把停住记录盖掉):
 *    `forsion.pluginAddons.v1`              只跑原版、排序(用户在设置里改)
 *    `forsion.pluginAddons.hold.<拓展 id>`  熔断停住(一个拓展一条:写 / 删都不用先读整份)
 *    `forsion.pluginAddons.notified`        体检发过信的记号(只主窗写)
 * 体检结果每个窗口自己算(各窗口有各自的插件实例和挂接表)。
 *
 * 读失败:某一份读不出来时当「不知道」—— 不停住任何拓展(停住是宿主替用户做的临时决定,不是用户的数据),也不拿空的覆盖:
 * 要写之前先把读不出来的原文原样另存到 `<key>.unreadable.<时间>`,另存不成就不写。停住记录写不进去(存储满)时,
 * 这个窗口照样停住它(只记在内存,别的窗口看不到)。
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
import { addonHooks } from './hookTable'
import { checkHookTarget, type AddonPresenceEnv } from './presence'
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

/** pluginStore 交来的那一面:读快照、对齐、发通知。这里不 import store(store 经 host.ts import 这里,别成环)。 */
export interface AddonStoreHost {
  snapshot(): {
    plugins: readonly AmadeusPlugin[]
    activeIds: readonly string[]
    commands: readonly { pluginId: string; item: { id: string } }[]
  }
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

/** 读新的、改、写回一份 JSON。读不出来的原文先原样另存到 `<key>.unreadable.<时间>`,另存不成就不写(返回 false)。 */
function updateJson<T>(key: string, parse: (raw: string) => T | null, empty: () => T, mutate: (v: T) => void): boolean {
  let raw: string | null
  try { raw = localStorage.getItem(key) } catch { return false }
  const cur = raw == null ? empty() : parse(raw)
  if (cur == null) {
    try {
      localStorage.setItem(`${key}.unreadable.${Date.now()}`, raw!)
    } catch (e) {
      console.warn(`[amadeus] ${key} is unreadable and could not be backed up; left as it is`, e)
      return false
    }
  }
  const next = cur ?? empty()
  mutate(next)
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
/**
 * 信号挂接(`ctx.base.on`)体检不下结论:`ctx.activity.log` 不查 manifest `events`,没声明的活动名照样记、照样送到听的拓展
 * (signals.ts 发信只看挂接状态和名字),所以 presence 按声明答的「没了」在这里不算确定 —— 按它停住会让一个正常收信的
 * 拓展哑掉,还连带停住它的其余挂接。代价:原插件换版删掉一个声明过的事件,暂时查不出来(12-05 合入第 3 步时定,见日志)。
 */
const decisive = (h: AddonHookRecord, p: AddonPresence): AddonPresence => (h.kind === 'signal' ? 'unknown' : p)
let checker: Checker = checkHookTarget
/** 这里设过的状态(只复原自己设的,别的步设的不碰)。 */
let mine = new WeakMap<AddonHookRecord, AddonHookStatus>()
let queued = false
/** 这个窗口这次运行里发过 / 正在发的信(发失败的这次运行不再重试,免得每次对齐都去敲一遍不在的后端)。 */
const inboxTried = new Set<string>()

const claim = (h: AddonHookRecord, status: AddonHookStatus): void => { mine.set(h, status); addonHooks.setStatus(h.id, status) }
const release = (h: AddonHookRecord): void => { mine.delete(h); addonHooks.setStatus(h.id, 'ok') }

/** 挂接没对上、拓展因此停住的那几条(给设置页和信)。 */
export function addonMismatches(addonId: string): { required: AddonHookRecord[]; optional: AddonHookRecord[] } {
  const hooks = addonHooks.byAddon(addonId).filter((h) => h.status === 'mismatch')
  return { required: hooks.filter((h) => !h.optional), optional: hooks.filter((h) => h.optional) }
}

function scheduleCheckup(): void {
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    try { runAddonCheckup() } catch (e) { console.error('[amadeus] add-on checkup failed', e) }
  })
}

/** 逐条核对一遍(见文件头「最小体检」)。幂等:结果没变就什么都不改、不通知。 */
export function runAddonCheckup(): void {
  if (!host) return
  const snap = host.snapshot()
  // 这次起来已经落定的原插件:第 2 步的命令核对据此把「没登记」从「还没出现」改判成「没了」(AddonPresenceEnv.settledBases)。
  const settledBases = snap.plugins.filter((p) => snap.activeIds.includes(p.id) && host!.settled(p.id)).map((p) => p.id)
  for (const base of snap.plugins) {
    const hooks = addonHooks.byBase(base.id)
    if (!hooks.length) continue
    const env: AddonPresenceEnv & { settledBases: readonly string[] } = { commands: snap.commands, events: base.events, settledBases }
    for (const h of hooks) {
      const presence = decisive(h, checker(h, env))
      if (presence === 'present') {
        if (mine.get(h) === 'mismatch' && h.status === 'mismatch') release(h)
      } else if (presence === 'absent') {
        if (h.status === 'ok' || (mine.has(h) && mine.get(h) === h.status)) claim(h, 'mismatch')
      }
      // 'not-yet' / 'unknown':不知道,不动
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
}

/** 主窗:这个原插件上有拓展没对上 → 收件箱一封信。同一原插件版本、同一结果只发一次;发成功了才记下。 */
function notifyCheckup(base: AmadeusPlugin, byAddon: Map<string, AddonHookRecord[]>, plugins: readonly AmadeusPlugin[]): void {
  const locale = currentLocale()
  const items: string[] = []
  const keys: string[] = []
  for (const [addonId, list] of byAddon) {
    const addon = plugins.find((p) => p.id === addonId)
    const name = addon ? pluginDisplayName(addon, locale) : addonId
    if (list.some((h) => h.status === 'mismatch' && !h.optional)) {
      items.push(translate('settings.amadeusPlugins.addons.notice.itemMismatch', { name }))
      keys.push(`${addonId}:mismatch`)
    } else if (list.some((h) => h.status === 'mismatch')) {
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
  const prev = addonControlState()
  changed()
  const next = addonControlState()
  for (const id of Object.keys(prev.holds)) if (!next.holds[id]) forgetFaults(id) // 别的窗口点了「重新启用」
  host?.reconcile()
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
  ]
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
  inboxTried.clear()
  mine = new WeakMap()
  queued = false
  reconcileQueued = false
  checker = opts?.check ?? checkHookTarget
}

/** 只给测试用:此刻有没有挂上订阅。 */
export function addonControlStartedForTest(): boolean {
  return started
}
