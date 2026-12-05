/**
 * 拓展的宿主控制(插件拓展第 1 期第 5 步,2026-12-05):设置 › 插件 › 详情页「拓展」一节背后的四件事。
 *
 *  · 熔断:一个拓展 60 秒内明确算到它头上的错(attribution.ts 记的账)满 3 次 → 宿主**停住**这个拓展(不拨用户的开关,
 *    设置里写「已暂停 · 连续出错」),发一条通知;「重新启用」解开。停住按拓展版本记:拓展换了版本自动解开。
 *    开发副本照 `ctx.internals` 的口径**不熔断**(作者正对着它调,调到一半被宿主停掉反而碍事),只在控制台说一句。
 *    原插件自己的错不经 attribution,不会算到拓展头上;拓展自己起的定时器里的错归属说不清,也不计数(4.4)。
 *  · 「只跑原版」:按原插件记。打开 = 宿主停住它上面的全部拓展;关掉 = 各自回到原来的开关状态(开关一个没动过)。
 *  · 排序:按原插件记拓展的先后。挂接表的 byBase 按它排(派发、听事、详情页都读 byBase),改了顺序不用重起谁。
 *  · 最小体检:任何会改变核对结果的时刻(挂接表变了、原插件起停 / 换版 / setup 落定、命令表变了)逐条按 presence.ts 核对。
 *    只认确定的结果:'present' / 'absent';'not-yet'、'unknown' 一律不动(读不到 ≠ 没有)。没对上的那条记 'mismatch';
 *    它是必需的那条(没标 optional)→ 这个拓展的其余挂接记 'paused'(只停它对原插件的挂接,不拆它)。只改自己设过的状态,
 *    别的步设的('waiting' / 'not-shown' / 'faulted' …)不碰。结果**不落盘**:对上了自动复原,退回旧版自然恢复。
 *    主窗发一封收件箱信(同一原插件版本、同一结果只发一次)。
 *
 * 停住 / 只跑原版 / 排序 / 发过信的记号存在 localStorage(各窗口共用,storage 事件跟上),设置浮窗看得到主窗里熔断的结果。
 * 体检结果每个窗口自己算(各窗口有各自的插件实例和挂接表)。
 *
 * 读失败:那份记录读不出来时当「不知道」—— 不停住任何拓展(停住是宿主替用户做的临时决定,不是用户的数据),
 * 也不拿空的去覆盖:下次要写之前先把读不出来的原文另存到 `<key>.unreadable`。
 *
 * ⚠️ 开关关着:这里一个 key 不写、一个监听不挂。pluginStore 只在创建时 `attachAddonStoreHost` 存一个引用,
 * 真正订阅要等开关开着时第一次走到 host.ts 的入口(`startAddonControl`)。
 */
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import { currentLocale, translate } from '../../../i18n'
import { pluginDisplayName } from '../display'
import type { AmadeusPlugin } from '../types'
import { addonFaults, clearAddonFaults, onAddonFault, type AddonFault } from './attribution'
import { addonHooks } from './hookTable'
import { checkHookTarget, type AddonPresenceEnv } from './presence'
import type { AddonHookRecord, AddonHookStatus, AddonPresence } from './types'
import './messages'

export const ADDON_FAULT_WINDOW_MS = 60_000
export const ADDON_FAULT_LIMIT = 3
export const ADDON_CONTROL_KEY = 'forsion.pluginAddons.v1'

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
  /** 体检发过信的记号:原插件(运行身份)→ 「版本|结果」。 */
  notified: Record<string, string>
}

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
  inbox(senderPluginId: string, title: string, body: string): void
}

const isStr = (x: unknown): x is string => typeof x === 'string'
const strList = (x: unknown): string[] => (Array.isArray(x) ? x.filter(isStr) : [])
const record = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {})
const emptyState = (): AddonControlState => ({ originalOnly: [], holds: {}, order: {}, notified: {} })

/** 解析存着的那份;null = 读不出来(不是「没有」)。没存过 = 空。 */
function parseState(raw: string | null): AddonControlState | null {
  if (raw == null) return emptyState()
  let v: unknown
  try { v = JSON.parse(raw) } catch { return null }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const holds: Record<string, AddonHold> = {}
  for (const [id, h] of Object.entries(record(o.holds))) {
    const r = record(h)
    if (r.reason === 'faulted' && isStr(r.version)) holds[id] = { reason: 'faulted', version: r.version, at: typeof r.at === 'number' ? r.at : 0, errors: strList(r.errors).slice(-ADDON_FAULT_LIMIT) }
  }
  const order: Record<string, string[]> = {}
  for (const [id, list] of Object.entries(record(o.order))) order[id] = strList(list)
  const notified: Record<string, string> = {}
  for (const [id, key] of Object.entries(record(o.notified))) if (isStr(key)) notified[id] = key
  return { originalOnly: strList(o.originalOnly), holds, order, notified }
}

let cache: AddonControlState | null = null
let rev = 0
const viewListeners = new Set<() => void>()

function readStored(): { raw: string | null; state: AddonControlState | null } | null {
  try {
    const raw = localStorage.getItem(ADDON_CONTROL_KEY)
    return { raw, state: parseState(raw) }
  } catch {
    return null // 存储本身用不了
  }
}

/** 此刻的记录(读不出来时是空的那份,见文件头「读失败」)。 */
export function addonControlState(): AddonControlState {
  if (!cache) cache = readStored()?.state ?? emptyState()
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
  rev++
  addonHooks.orderChanged()
  for (const l of [...viewListeners]) {
    try { l() } catch (e) { console.error('[amadeus] add-on control listener failed', e) }
  }
}

/** 读新的、改、写回(别的窗口刚写过的照样保留)。读不出来的原文先另存一份再写,不拿空的盖掉。 */
function update(mutate: (s: AddonControlState) => void): void {
  const stored = readStored()
  if (!stored) return
  const next = stored.state ?? emptyState()
  if (!stored.state && stored.raw != null) {
    try {
      if (localStorage.getItem(`${ADDON_CONTROL_KEY}.unreadable`) == null) localStorage.setItem(`${ADDON_CONTROL_KEY}.unreadable`, stored.raw)
    } catch { /* 备份不了也照写:读不出来的那份本来就没在起作用 */ }
  }
  mutate(next)
  try {
    localStorage.setItem(ADDON_CONTROL_KEY, JSON.stringify(next))
  } catch (e) {
    console.warn('[amadeus] add-on control state not saved', e)
  }
  cache = next
  changed()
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

/** 宿主此刻为什么停住这个拓展:'original-only'(原插件开着只跑原版)/ 'faulted'(熔断)/ null(没停住)。 */
export function addonHoldReason(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): 'original-only' | 'faulted' | null {
  if (!p.extends?.length) return null
  const st = addonControlState()
  const base = baseOfAddon(p, plugins)
  if (base && st.originalOnly.includes(base.id)) return 'original-only'
  const hold = st.holds[p.id]
  return hold && hold.version === p.version ? 'faulted' : null
}

/** 熔断那条记录(只认这一版的)。 */
export function addonHold(p: AmadeusPlugin): AddonHold | undefined {
  const hold = addonControlState().holds[p.id]
  return hold && hold.version === p.version ? hold : undefined
}

export function originalOnly(baseId: string): boolean {
  return addonControlState().originalOnly.includes(baseId)
}

// ── 用户在设置里做的 ───────────────────────────────────────────────────────────

/** 「只跑原版」:开 = 停住 `baseId` 上的全部拓展;关 = 各自回到原来的开关状态。 */
export function setOriginalOnly(baseId: string, on: boolean): void {
  update((s) => {
    s.originalOnly = s.originalOnly.filter((x) => x !== baseId)
    if (on) s.originalOnly.push(baseId)
  })
  host?.reconcile()
}

/** 「重新启用」:解开熔断,清掉它的错账(这个窗口的;别的窗口经 storage 事件各自清)。 */
export function reenableAddon(addonId: string): void {
  if (addonControlState().holds[addonId]) update((s) => { delete s.holds[addonId] })
  forgetFaults(addonId)
  host?.reconcile()
}

/** 拖动排序之后:`ids` 是 `baseId` 上拓展的新先后。 */
export function setAddonOrder(baseId: string, ids: readonly string[]): void {
  update((s) => { s.order[baseId] = [...ids] })
}

// ── 熔断 ──────────────────────────────────────────────────────────────────────

const strikes = new Map<string, number[]>()

function forgetFaults(addonId: string): void {
  strikes.delete(addonId)
  clearAddonFaults(addonId)
}

function onFault(fault: AddonFault): void {
  if (!host) return
  const snap = host.snapshot()
  const p = snap.plugins.find((x) => x.id === fault.addonId)
  if (!p?.extends?.length || !snap.activeIds.includes(p.id)) return // 已经停了的迟到账不算
  const recent = (strikes.get(p.id) ?? []).filter((t) => fault.at - t < ADDON_FAULT_WINDOW_MS)
  recent.push(fault.at)
  if (recent.length < ADDON_FAULT_LIMIT) { strikes.set(p.id, recent); return }
  strikes.delete(p.id)
  if (p.dev) {
    console.warn(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; development copies are not paused automatically`)
    return
  }
  const errors = addonFaults(p.id).slice(-ADDON_FAULT_LIMIT).map((f) => f.message)
  update((s) => { s.holds[p.id] = { reason: 'faulted', version: p.version, at: fault.at, errors } })
  console.error(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; paused`)
  host.reconcile()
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
      const presence = checker(h, env)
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

/** 主窗:这个原插件上有拓展没对上 → 收件箱一封信。同一原插件版本、同一结果只发一次。 */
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
  const key = `${base.version}|${keys.sort().join(',')}`
  if (addonControlState().notified[base.id] === key) return
  update((s) => { s.notified[base.id] = key })
  const baseName = pluginDisplayName(base, locale)
  const list = items.join(translate('common.listSep'))
  host?.inbox(base.id,
    translate('pluginhost.addonCheckup.title', { base: baseName }),
    translate('pluginhost.addonCheckup.body', { base: baseName, version: base.version, list }))
}

// ── 接上 / 起动 ────────────────────────────────────────────────────────────────

let host: AddonStoreHost | null = null
let started = false
let offs: (() => void)[] = []

function onStorage(e: StorageEvent): void {
  if (e.key !== null && e.key !== ADDON_CONTROL_KEY) return
  const prev = addonControlState()
  cache = readStored()?.state ?? emptyState()
  for (const id of Object.keys(prev.holds)) if (!cache.holds[id]) forgetFaults(id) // 别的窗口点了「重新启用」
  changed()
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
  scheduleCheckup()
}

/** 只给测试用:撤掉订阅、清空缓存和计数;`check` 换掉核对函数(四种结果都能喂)。宿主引用保留(store 是单例)。 */
export function resetAddonControlForTest(opts?: { check?: Checker }): void {
  for (const off of offs) off()
  offs = []
  started = false
  cache = null
  strikes.clear()
  mine = new WeakMap()
  queued = false
  checker = opts?.check ?? checkHookTarget
}

/** 只给测试用:此刻有没有挂上订阅。 */
export function addonControlStartedForTest(): boolean {
  return started
}
