/**
 * 换版前先查一遍(插件拓展第 2 期第 3 步,2026-12-09;方案 4.5 时间线「换版前查一遍」、7.2「12-08 第二次摸底」、第六节第 5 件)。
 *
 * 商店的自动更新先把新版下到暂存区(`<home>/.market-updates/<type>/<slug>`,state.json 里 `pendingVersion`),下次启动、
 * 窗口起来之前换上。暂存好之后、换上之前,主窗对**装着拓展**的那个原插件做一次静态核对 —— 只断言清单里写明的,不运行暂存包的代码、
 * 不扫它的源码(主进程 `market:stagedPlugin` 只读交来那一个包的清单(装好的插件同一套 sanitize)和 CHANGELOG.md 开头一段):
 *
 *   肯定对不上(会停):
 *     · 两份完整声明中，稳定位置被撤掉、换种类或数据版本不兼容。
 *     · 拓展点名听的活动(挂接表里 `activity:<名字>` 那一路)在此刻装着那一版的清单 `events` 里有、在暂存的新版清单里没了。
 *       必需的那条 → 这个拓展换上后会停;标了可有可无的 → 会少一处(不算「会停」,信里另说一句)。
 *     · 新版过不了这台应用的门禁(`apiVersion` / `minAppVersion` / 商店的平台要求):原插件换上后自己都起不来,上面的拓展全停。
 *       (商店更新器暂存前已经拿同一道门禁拒过,正常走到这里的暂存包都过得了;换了应用版本之类才会撞上。)
 *     · 暂存的是退回(`pendingRollback`),目标版本低于拓展 `extends.minVersion` → 这个拓展会因「原插件版本太低」停。
 *   换上后才知道:其余挂接(命令前后 / 改样子、视图、界面锚点、菜单、样式、读数据、别的几路信号、清单里没声明过的活动)只数条数。
 *   不知道(不算肯定对不上):读不到暂存包的清单(隔 30 秒再读,这次运行最多再读 3 次)、读不到此刻那一版的清单、
 *   拓展这次没在跑(挂接表里拿不到它点名的事件)。门禁 / 版本那两条照判。
 *
 * 结论落盘(`forsion.pluginAddons.preswap.v1.<原插件运行身份>`,只主窗写;读不出来 = 不知道:不当成「没有」,要写前先另存原文):
 * 设置页「拓展」一节顶上那行提示读它(设置浮窗是另一个窗口);同一轮暂存的同一结论只发一次(`notified`)。换上了 / 暂存的版本变了 → 删。
 *
 * 告诉用户:只有存在「会停」时才发一封收件箱信、设置页那行提示才出现(没有就不打扰)。
 *
 * 「有拓展对不上时先别更新」(按插件,存在 state.json 那一项的 `holdOnAddonMismatch`,缺省关):开着、且有「会停」→ 主窗请主进程把
 * 「这个暂存版本先别换」记进 state.json(`addonHold`:哪个版本、哪几个拓展、为什么);换版发生在界面起来之前,下次启动 `init()`
 * 只认这条落盘的、只对记下的那个 `pendingVersion` 有效。之后每次运行、拓展被关 / 卸 / 更新、挂接表变化时重新核对:不再有「会停」
 * 就请主进程放行。⚠️ 「不知道」不放行:上次记下会停的拓展这次没在跑(还没起来、加载失败、原插件被关),照旧算它会停 —— 起动时
 * 拓展比原插件晚起,不这样就会在拓展起来之前把用户要的「先别更新」放掉。用户点「仍然更新」(`addonHoldWaived`)之后这个版本不再挡。
 * 退回从不挡(用户自己点的回退)。手动从商店点「更新」原地覆盖、不经暂存区,不受这个开关管,只有换上后的体检(第 2 步)。
 *
 * 换上之后的实际结果照旧由第 2 步的汇总信说;这里的信只在换上之前发,换上之后不再发(结论随之删掉)。
 *
 * ⚠️ 开关(插件拓展)关着:control.ts 不起,这里一个 key 不写、一个监听不挂、不请主进程挡任何版本。
 * 测试:preswap.test.ts。
 */
import { nanoid } from 'nanoid'
import { cmpVersion, isExtensionPointName, type PluginExtensionPoint } from '@amadeus-shared/ipc'
import { marketItemAddonHeld, type MarketAddonHold, type MarketAddonHoldReason, type MarketPluginUpdate, type MarketPluginUpdates, type StagedPluginInfo } from '../../../../../shared/marketPluginUpdates'
import { currentLocale, translate } from '../../../i18n'
import { pluginDisplayName } from '../display'
import type { AmadeusPlugin } from '../types'
import { getRaw, pointChange, removeRaw, setRaw, type PointChange } from './surface'
import type { AddonHookKind } from './types'
import { addonPointsEnabled } from './flag'
import './messages'

/** 换版前核对结论的 key 前缀(后接原插件的运行身份)。 */
export const ADDON_PRESWAP_PREFIX = 'forsion.pluginAddons.preswap.v1.'
/** 信和提示里每一类最多点几个名字。 */
export const ADDON_PRESWAP_NAMES = 3
/** 更新说明最多带多少字。 */
export const ADDON_PRESWAP_CHANGELOG_MAX = 300
/** 暂存包读不到:隔多久再读一次、这次运行最多再读几次(刚暂存完、文件还在落盘之类)。 */
export const ADDON_PRESWAP_RETRY_MS = 30_000
export const ADDON_PRESWAP_RETRIES = 3

// ── 核对(纯函数) ──────────────────────────────────────────────────────────────

/** 一个拓展换上后会停 / 少一处的原因。 */
export type AddonPreswapReason =
  | { kind: PointChange; point: string }
  | { kind: 'event-gone'; event: string }
  | { kind: 'base-gate'; gate: 'api' | 'minApp' | 'requirements' }
  | { kind: 'too-old'; minVersion: string }

export interface AddonPreswapHook { kind: AddonHookKind; target: { name: string; pointKind?: PluginExtensionPoint['kind'] }; optional?: boolean }

export interface AddonPreswapAddonInput {
  id: string
  name: string
  /** extends 里写的原插件最低版本。 */
  minVersion?: string
  /** 这次在跑(挂接表里有它的挂接)。没在跑 = 它点名了什么拿不到,只能判门禁 / 版本那两条。 */
  running: boolean
  hooks: readonly AddonPreswapHook[]
  /** 适配拓展(第 2 期第 5 步):它在另一个原插件上还有在跑的挂接。这时这一边必需的那条对不上只停这一边,
   *  不算「会停」,算「少一处」(哪边没对上只停哪几条,一条都不剩才整个暂停)。门禁 / 版本那两条照旧算会停(这一边起不来,两边都要的它也起不来)。 */
  otherSideRunning?: boolean
}

export interface AddonPreswapInput {
  /** 暂存的那一版。 */
  version: string
  rollback: boolean
  /** 暂存包的清单(门禁结论 + 声明的活动名);null = 读不到。 */
  staged: { gate: StagedPluginInfo['gate']; events: readonly string[]; points?: readonly PluginExtensionPoint[] } | null
  oldPoints?: readonly PluginExtensionPoint[]
  /** 此刻装着那一版清单里声明的活动名;null = 拿不到。 */
  oldEvents: readonly string[] | null
  /** 用户开着、没被挡下的拓展(关着的、挡下的换不换版都不跑,不算)。 */
  addons: readonly AddonPreswapAddonInput[]
}

export interface AddonPreswapAddon { id: string; name: string; reasons: AddonPreswapReason[] }

export interface AddonPreswapResult {
  version: string
  rollback: boolean
  /** 换上后会停的。 */
  stop: AddonPreswapAddon[]
  /** 换上后少一处的(可有可无的那条肯定对不上;不算「会停」)。 */
  partial: AddonPreswapAddon[]
  /** 换上后才知道的挂接条数(在跑、不会停的拓展上)。 */
  later: number
  /** 这次没在跑、判不了的拓展(不算「会停」,也不算「不会停」)。 */
  unknown: string[]
}

/** 一条挂接点名的活动在新版里怎样:true = 肯定没了;false = 新版清单里还在;null = 换上后才知道。 */
function activityGone(h: AddonPreswapHook, i: AddonPreswapInput): { event: string; gone: boolean } | null {
  if (h.kind !== 'signal') return null
  const [route, event] = h.target.name.split(/:(.*)/s)
  if (route !== 'activity' || !event) return null
  if (!i.staged || !i.oldEvents) return null // 两份清单缺一份:不知道(judgeAddonPreswap 在这之前已经把它算进 unknown)
  if (i.staged.events.includes(event)) return { event, gone: false }
  // 旧版声明过、新版没了才算;旧版也没声明(只是记过)的,新版记不记要换上后才看得到
  return i.oldEvents.includes(event) ? { event, gone: true } : null
}

const sameReason = (a: AddonPreswapReason, b: AddonPreswapReason): boolean => JSON.stringify(a) === JSON.stringify(b)
const pushReason = (list: AddonPreswapReason[], r: AddonPreswapReason): void => { if (!list.some((x) => sameReason(x, r))) list.push(r) }

export function judgeAddonPreswap(i: AddonPreswapInput): AddonPreswapResult {
  const out: AddonPreswapResult = { version: i.version, rollback: i.rollback, stop: [], partial: [], later: 0, unknown: [] }
  for (const a of i.addons) {
    const stop: AddonPreswapReason[] = []
    if (i.staged?.gate) pushReason(stop, { kind: 'base-gate', gate: i.staged.gate })
    if (i.rollback && a.minVersion && cmpVersion(i.version, a.minVersion) < 0) pushReason(stop, { kind: 'too-old', minVersion: a.minVersion })
    if (stop.length) { out.stop.push({ id: a.id, name: a.name, reasons: stop }); continue }
    // 没在跑,或两份清单缺一份(读不到暂存包的 / 此刻那一版的):它点名的活动在不在判不了 → 不知道(不当成「不会停」)
    if (!a.running || !i.staged || !i.oldEvents) { out.unknown.push(a.id); continue }
    const optional: AddonPreswapReason[] = []
    let later = 0
    for (const h of a.hooks) {
      if (h.kind === 'point') {
        const point = h.target.name
        const before = i.oldPoints?.find(p => p.name === point)
        if (!before || !i.staged.points || (h.target.pointKind && h.target.pointKind !== before.kind)) { later++; continue }
        const kind = pointChange(before, i.staged.points.find(p => p.name === point))
        if (kind) pushReason(h.optional || a.otherSideRunning ? optional : stop, { kind, point })
        continue
      }
      const r = activityGone(h, i)
      if (!r) { later++; continue }
      if (r.gone) pushReason(h.optional || a.otherSideRunning ? optional : stop, { kind: 'event-gone', event: r.event })
    }
    if (stop.length) { out.stop.push({ id: a.id, name: a.name, reasons: stop }); continue }
    if (optional.length) out.partial.push({ id: a.id, name: a.name, reasons: optional })
    out.later += later
  }
  return out
}

/** CHANGELOG.md 里这一版那一段(标题行里有这个版本号的那一节,到下一个同级或更高的标题为止),压成一行、截短。没有 → undefined。 */
export function changelogSection(text: string | undefined, version: string, max = ADDON_PRESWAP_CHANGELOG_MAX): string | undefined {
  if (!text || !version) return undefined
  const lines = text.split(/\r?\n/)
  const esc = version.replace(/^v/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hit = new RegExp(`(^|[^0-9A-Za-z.])v?${esc}(?![0-9A-Za-z]|\\.[0-9])`)
  let start = -1, level = 0
  for (let n = 0; n < lines.length; n++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[n])
    if (m && hit.test(m[2])) { start = n + 1; level = m[1].length; break }
  }
  if (start < 0) return undefined
  const body: string[] = []
  for (let n = start; n < lines.length; n++) {
    const m = /^(#{1,6})\s/.exec(lines[n])
    if (m && m[1].length <= level) break
    const line = lines[n].replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').replace(/^#{1,6}\s+/, '').trim()
    if (line) body.push(line)
  }
  const flat = body.join(' ').replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

// ── 落盘的结论 ──────────────────────────────────────────────────────────────────

interface PreswapLetter { scope: string; idempotencyKey: string; notified?: boolean }

export interface AddonPreswapRecord {
  v: 1
  /** 商店条目 id(state.json 那一项)。 */
  item: string
  version: string
  rollback: boolean
  at: number
  stop: AddonPreswapAddon[]
  partial: AddonPreswapAddon[]
  later: number
  /** 当前结论的回执和键。 */
  notified?: boolean
  idempotencyKey?: string
  /** 同一轮暂存的结论可能来回变化，临时关闭拓展也保留原信。 */
  letters?: PreswapLetter[]
}

// 只认核对结论和实际挡放状态，挂接顺序、显示语言和核对时间不参与。
function preswapScope(rec: AddonPreswapRecord, held: boolean): string {
  const group = (addons: AddonPreswapAddon[]) => addons.map((a) =>
    JSON.stringify([a.id, a.reasons.map((r) => JSON.stringify(r)).sort()])).sort()
  return JSON.stringify([rec.rollback, held, group(rec.stop), group(rec.partial), rec.later])
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isStr = (x: unknown): x is string => typeof x === 'string'
const isPreswapKey = (x: unknown): x is string => isStr(x) && /^addon\.preswap\.[A-Za-z0-9_-]{21}$/.test(x)
function parseReason(x: unknown): AddonPreswapReason | null {
  if (!isObj(x)) return null
  if ((x.kind === 'point-gone' || x.kind === 'point-kind' || x.kind === 'point-version') && isExtensionPointName(x.point)) return { kind: x.kind, point: x.point }
  if (x.kind === 'event-gone' && isStr(x.event)) return { kind: 'event-gone', event: x.event }
  if (x.kind === 'base-gate' && (x.gate === 'api' || x.gate === 'minApp' || x.gate === 'requirements')) return { kind: 'base-gate', gate: x.gate }
  if (x.kind === 'too-old' && isStr(x.minVersion)) return { kind: 'too-old', minVersion: x.minVersion }
  return null
}
function parseAddons(x: unknown): AddonPreswapAddon[] | null {
  if (!Array.isArray(x) || x.length > 200) return null
  const out: AddonPreswapAddon[] = []
  for (const a of x) {
    if (!isObj(a) || !isStr(a.id) || !isStr(a.name) || !Array.isArray(a.reasons) || !a.reasons.length) return null
    const reasons = a.reasons.map(parseReason)
    if (reasons.some((r) => !r)) return null
    out.push({ id: a.id, name: a.name, reasons: reasons as AddonPreswapReason[] })
  }
  return out
}
/** 整份对得上才认(哪一条不对就整份当读不出来)。 */
export function parseAddonPreswapRecord(v: unknown): AddonPreswapRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.item) || !isStr(v.version) || typeof v.rollback !== 'boolean' || typeof v.at !== 'number'
    || typeof v.later !== 'number' || !Number.isFinite(v.later) || (v.notified !== undefined && typeof v.notified !== 'boolean')) return null
  const stop = parseAddons(v.stop), partial = parseAddons(v.partial)
  if (!stop || !partial) return null
  const key = v.idempotencyKey
  if (key !== undefined && !isPreswapKey(key)) return null
  const letters: PreswapLetter[] = []
  if (v.letters !== undefined) {
    if (!Array.isArray(v.letters)) return null
    for (const l of v.letters) {
      if (!isObj(l) || !isStr(l.scope) || !isPreswapKey(l.idempotencyKey) || (l.notified !== undefined && typeof l.notified !== 'boolean')) return null
      letters.push({ scope: l.scope, idempotencyKey: l.idempotencyKey, ...(l.notified ? { notified: true } : {}) })
    }
  }
  return { v: 1, item: v.item, version: v.version, rollback: v.rollback, at: v.at, stop, partial, later: v.later,
    ...(v.notified ? { notified: true } : {}), ...(key ? { idempotencyKey: key } : {}), ...(letters.length ? { letters } : {}) }
}

export type AddonPreswapRead = { kind: 'ok'; value: AddonPreswapRecord } | { kind: 'none' } | { kind: 'unknown'; raw?: string }
export function readAddonPreswap(baseId: string): AddonPreswapRead {
  const raw = getRaw(`${ADDON_PRESWAP_PREFIX}${baseId}`)
  if (raw === undefined) return { kind: 'unknown' }
  if (raw === null) return { kind: 'none' }
  let value: AddonPreswapRecord | null = null
  try { value = parseAddonPreswapRecord(JSON.parse(raw)) } catch { value = null }
  return value ? { kind: 'ok', value } : { kind: 'unknown', raw }
}
/** 写一份(只主窗)。原来那份读不出来:先原样另存到 `<key>.unreadable.<时间>`,另存不成就不写。写成了回 true。 */
function writeAddonPreswap(baseId: string, rec: AddonPreswapRecord, prev: AddonPreswapRead): boolean {
  const key = `${ADDON_PRESWAP_PREFIX}${baseId}`
  if (prev.kind === 'unknown') {
    if (prev.raw === undefined || !setRaw(`${key}.unreadable.${Date.now()}`, prev.raw)) return false
  }
  if (!setRaw(key, JSON.stringify(rec))) return false
  bump()
  return true
}
function dropAddonPreswap(baseId: string, prev: AddonPreswapRead): void {
  if (prev.kind !== 'ok') return // 读不出来的不删(留给人看);没有的不用删
  if (removeRaw(`${ADDON_PRESWAP_PREFIX}${baseId}`)) bump()
}

// ── 文案 ──────────────────────────────────────────────────────────────────────

function reasonText(r: AddonPreswapReason, baseName: string): string {
  switch (r.kind) {
    case 'point-gone': return translate('pluginhost.addonPreswap.reason.pointGone', { point: r.point })
    case 'point-kind': return translate('pluginhost.addonPreswap.reason.pointKind', { point: r.point })
    case 'point-version': return translate('pluginhost.addonPreswap.reason.pointVersion', { point: r.point })
    case 'event-gone': return translate('pluginhost.addonPreswap.reason.eventGone', { event: r.event })
    case 'base-gate': return translate('pluginhost.addonPreswap.reason.baseGate', { base: baseName })
    case 'too-old': return translate('pluginhost.addonPreswap.reason.tooOld', { base: baseName, minVersion: r.minVersion })
  }
}
function addonList(list: readonly AddonPreswapAddon[], baseName: string, nameOf: (a: AddonPreswapAddon) => string): string {
  const sep = translate('common.listSep')
  const shown = list.slice(0, ADDON_PRESWAP_NAMES).map((a) => translate('pluginhost.addonPreswap.item', {
    name: nameOf(a), reason: a.reasons.map((r) => reasonText(r, baseName)).join(sep),
  })).join(translate('pluginhost.addonSummary.sep'))
  return list.length > ADDON_PRESWAP_NAMES ? translate('pluginhost.addonPreswap.more', { list: shown, n: list.length - ADDON_PRESWAP_NAMES }) : shown
}

/** 信 / 设置页那行提示的正文(不含更新说明)。`held` = 这个版本被「先别更新」挡着;`how` = 挡着时说去哪点「仍然更新」
 *  (信里说;设置页那行提示不说,按钮就在旁边)。 */
export function composeAddonPreswapText(rec: Pick<AddonPreswapRecord, 'version' | 'stop' | 'partial' | 'later'>, baseName: string, held: boolean, nameOf: (a: AddonPreswapAddon) => string = (a) => a.name, how = true): { title: string; body: string } {
  const n = rec.stop.length
  const vars = { base: baseName, version: rec.version, n, list: addonList(rec.stop, baseName, nameOf) }
  const head = held
    ? translate(n === 1 ? 'pluginhost.addonPreswap.heldOne' : 'pluginhost.addonPreswap.held', vars)
    : translate(n === 1 ? 'pluginhost.addonPreswap.stopOne' : 'pluginhost.addonPreswap.stop', vars)
  const parts = [head]
  if (rec.partial.length) parts.push(translate('pluginhost.addonPreswap.partial', { n: rec.partial.length, list: addonList(rec.partial, baseName, nameOf) }))
  if (rec.later > 0) parts.push(translate('pluginhost.addonPreswap.later', { n: rec.later }))
  if (held && how) parts.push(translate('pluginhost.addonPreswap.heldHow', { base: baseName }))
  return {
    title: translate(held ? 'pluginhost.addonPreswap.titleHeld' : 'pluginhost.addonPreswap.title', { base: baseName, version: rec.version }),
    body: parts.join(''),
  }
}

// ── 主窗:核对、落盘、发信、请主进程挡 / 放 ────────────────────────────────────

let market: MarketPluginUpdates | null = null
/** 商店更新器的新快照:这一项挡 / 放相关的字段变了 → 忘掉请过的(见 holdAsked)。 */
const itemSig = (x: MarketPluginUpdate): string => JSON.stringify([x.pendingVersion, x.pendingRollback, x.holdOnAddonMismatch, x.addonHold, x.addonHoldWaived])
function takeMarket(next: MarketPluginUpdates | null): void {
  const before = new Map((market?.items ?? []).map((x) => [x.id, itemSig(x)]))
  for (const x of next?.items ?? []) if (before.get(x.id) !== itemSig(x)) holdAsked.delete(x.id)
  // A discarded package may be staged again with different contents at the same version.
  for (const old of market?.items ?? []) {
    if (!old.pendingVersion) continue
    const current = next?.items.find(x => x.id === old.id)
    if (current?.pendingVersion === old.pendingVersion && current.pendingRollback === old.pendingRollback
      && !(old.phase === 'downloading' && current.phase === 'staged')) continue
    const key = `${old.id}@${old.pendingVersion}`
    staged.delete(key)
    reading.delete(key)
    retried.delete(key)
    holdAsked.delete(old.id)
  }
  market = next
}
let offMarket: (() => void) | null = null
let onChange: (() => void) | null = null
/** 暂存包读回来的(`商店条目@版本` → 结果;null = 读不到)。 */
const staged = new Map<string, StagedPluginInfo | null>()
const reading = new Map<string, object>()
/** 读不到暂存包的再读几次(`商店条目@版本` → 已再读的次数)、等着再读的计时器。 */
const retried = new Map<string, number>()
const retryTimers = new Set<ReturnType<typeof setTimeout>>()
/** 这次运行里请主进程挡 / 放过的(商店条目 → 请的那一份的签名):主进程那边这一项没变,同一份不再请(被拒了也不来回请);
 *  那一项变了(用户拨了开关、点了「仍然更新」、暂存了新版本 …,每变一次主进程都广播一份)→ 忘掉,照样再请。 */
const holdAsked = new Map<string, string>()
const holdBusy = new Set<string>()
/** 这次运行试过的预告信幂等键:在路上的、发成了的不再发;发不出去的进 failedLetters,宿主到点补发时删掉记号再发。 */
const tried = new Set<string>()
/** 发不出去、等补发的预告信幂等键(G-ui 12,同第 1 期那封 / 汇总信,#1242):宿主按退避到点(或引擎连上)调 retryAddonPreswapLetters。 */
const failedLetters = new Set<string>()

/** 宿主补发(control.ts retryInbox):发不出去的那几封删掉「试过」的记号,下一次体检照那一刻的结论再发。 */
export function retryAddonPreswapLetters(): void {
  for (const k of failedLetters) tried.delete(k)
  failedLetters.clear()
}
/** 主窗最近一次写下的(原插件 → 签名):一样就不读不写。 */
const wroteSig = new Map<string, string>()

let rev = 0
const listeners = new Set<() => void>()
function bump(): void { rev++; for (const l of listeners) l() }
/** 设置页订阅:结论变了(这个窗口写的 / 别的窗口写的)。 */
export function subscribeAddonPreswap(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent): void => { if (e.key === null || e.key.startsWith(ADDON_PRESWAP_PREFIX)) bump() }
  if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  const off = (): void => { listeners.delete(listener); if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', onStorage) }
  return off
}
export function addonPreswapRevision(): number {
  return rev
}

/** 原插件在商店更新器里的那一项(Forsion 插件目录里、按安装目录认;开发副本 / 拓展没有)。 */
export function marketItemOfBase(base: AmadeusPlugin, state: MarketPluginUpdates | null = market): MarketPluginUpdate | undefined {
  if (!state || base.dev || base.extends?.length) return undefined
  const dir = base.dir || base.id
  return state.items.find((x) => x.type === 'amadeus-plugin' && x.slug === dir)
}

/** 这个暂存版本此刻被「先别更新」挡着吗(主进程下次启动只认这一条)。 */
export function addonPreswapHeld(item: MarketPluginUpdate | undefined, version: string): boolean {
  return !!item && item.pendingVersion === version && marketItemAddonHeld(item, true) // 走到这里「插件拓展」一定开着
}

/** 设置页那行提示要说的(没有「会停」/ 暂存的版本对不上 → null)。 */
export function addonPreswapNotice(base: AmadeusPlugin, item: MarketPluginUpdate | undefined): { record: AddonPreswapRecord; held: boolean } | null {
  if (!item?.pendingVersion) return null
  const version = item.pendingVersion
  const r = readAddonPreswap(base.id)
  if (r.kind === 'ok' && r.value.item === item.id && r.value.version === version && r.value.stop.length) return { record: r.value, held: addonPreswapHeld(item, version) }
  // 这个窗口读不到结论(存储坏了 / 主窗还没写)但主进程记着挡下:照 state.json 里那条说,不让「仍然更新」消失
  if (!addonPreswapHeld(item, version) || !item.addonHold) return null
  const hold = item.addonHold
  return { record: { v: 1, item: item.id, version, rollback: false, at: hold.at, stop: hold.addons.map(fromHoldEntry), partial: [], later: 0 }, held: true }
}

export interface AddonPreswapEnv {
  plugins: readonly AmadeusPlugin[]
  activeIds: readonly string[]
  addonsOf(baseId: string): AmadeusPlugin[]
  wanted(p: AmadeusPlugin): boolean
  settled(id: string): boolean
  hooksOf(addonId: string, baseId: string): readonly AddonPreswapHook[]
  /** 适配拓展在 `baseId` 以外的那个原插件上还有在跑的挂接吗(第 2 期第 5 步;单原插件的拓展恒为 false)。 */
  otherSideRunning?(addonId: string, baseId: string): boolean
  /** 拓展的 extends 里对到 `baseId` 的那一项的最低版本(适配拓展两项各有各的)。 */
  minVersionOn?(addon: AmadeusPlugin, baseId: string): string | undefined
  /** 发一封收件箱信。宿主带期限(control.ts sendInbox):回包挂住过了期限只记一笔、不补发(引擎可能已经写进去了)。 */
  inbox(senderPluginId: string | null, title: string, body: string, idempotencyKey: string): Promise<boolean>
  /** 这封信最后发不出去:宿主排一次补发(按退避;到点调 retryAddonPreswapLetters)。没有 = 这次运行不再试,下次启动再试。 */
  failed?(): void
}

const holdSig = (h: Pick<MarketAddonHold, 'version' | 'addons'> | null | undefined): string => h ? `${h.version}|${JSON.stringify(h.addons.map(a => [a.id, a.reason, a.detail]))}` : ''
const GATES = ['api', 'minApp', 'requirements'] as const
/** 结论里的一个拓展 → 记进 state.json 的那一条(只带第一条原因;detail = 活动名 / 最低版本 / 门禁种类)。 */
function toHoldEntry(a: AddonPreswapAddon): MarketAddonHold['addons'][number] {
  const r = a.reasons[0]
  const detail = 'point' in r ? r.point : r.kind === 'event-gone' ? r.event : r.kind === 'too-old' ? r.minVersion : r.gate
  return { id: a.id.slice(0, 128), name: a.name.slice(0, 120) || a.id.slice(0, 120), reason: r.kind as MarketAddonHoldReason, ...(detail ? { detail: detail.slice(0, 120) } : {}) }
}
function fromHoldEntry(x: MarketAddonHold['addons'][number]): AddonPreswapAddon {
  const reason: AddonPreswapReason = x.reason === 'event-gone' ? { kind: 'event-gone', event: x.detail ?? '' }
    : x.reason === 'point-gone' || x.reason === 'point-kind' || x.reason === 'point-version' ? { kind: x.reason, point: x.detail ?? '' }
    : x.reason === 'too-old' ? { kind: 'too-old', minVersion: x.detail ?? '' }
    : { kind: 'base-gate', gate: (GATES as readonly string[]).includes(x.detail ?? '') ? x.detail as typeof GATES[number] : 'api' }
  return { id: x.id, name: x.name, reasons: [reason] }
}

function readStaged(item: MarketPluginUpdate): void {
  const key = `${item.id}@${item.pendingVersion}`
  if (staged.has(key) || reading.has(key)) return
  const get = typeof window !== 'undefined' ? window.tangu?.marketStagedPlugin : undefined
  if (!get) { staged.set(key, null); return }
  const token = {}
  reading.set(key, token)
  void get(item.id).catch(() => null).then(info => {
    if (reading.get(key) !== token) return
    staged.set(key, info && info.version === item.pendingVersion ? info : null)
    reading.delete(key)
    // 读不到:「不知道」先记着(不放行),过一会儿再读,这次运行最多再读几次
    const n = retried.get(key) ?? 0
    if (staged.get(key) === null && n < ADDON_PRESWAP_RETRIES) {
      retried.set(key, n + 1)
      const t = setTimeout(() => {
        retryTimers.delete(t)
        if (staged.get(key) !== null) return
        staged.delete(key)
        onChange?.()
      }, ADDON_PRESWAP_RETRY_MS)
      retryTimers.add(t)
    }
    onChange?.()
  })
}

/** 主窗每次体检之后跑一遍(control.ts runAddonCheckup)。只读快照、写自己那几把 key、经 IPC 请主进程挡 / 放。 */
export function runAddonPreswap(env: AddonPreswapEnv): void {
  if (!market) return
  const pointsOn = addonPointsEnabled()
  const locale = currentLocale()
  for (const base of env.plugins) {
    if (base.extends?.length || base.dev || (pointsOn && (base.manifestUnreadable || base.extensionPointProblems?.length))) continue
    const item = marketItemOfBase(base)
    const addons = env.addonsOf(base.id)
    const prev = readAddonPreswap(base.id)
    if (!item?.pendingVersion || !addons.length) {
      // 换上了 / 暂存的没了 / 上面没有拓展了:结论删掉,挡着的放掉
      if (prev.kind === 'ok') { dropAddonPreswap(base.id, prev); wroteSig.delete(base.id) }
      if (item?.addonHold) askHold(item, null)
      continue
    }
    const version = item.pendingVersion
    const obsolete = prev.kind === 'ok' && (prev.value.item !== item.id || prev.value.version !== version)
    if (!pointsOn && obsolete) { dropAddonPreswap(base.id, prev); wroteSig.delete(base.id) }
    // 这一轮还没落定(原插件 / 在跑的拓展 setup 没回来,挂接表还会变):先不判
    if (env.activeIds.includes(base.id) && !env.settled(base.id)) continue
    const wanted = addons.filter((a) => env.wanted(a) && !a.blocked)
    if (wanted.some((a) => env.activeIds.includes(a.id) && !env.settled(a.id))) continue
    const key = `${item.id}@${version}`
    if (!staged.has(key)) { readStaged(item); continue }
    const info = staged.get(key) ?? null
    if (pointsOn && (!info || info.manifest.extensionPointProblems?.length || addons.some(a => a.manifestUnreadable))) continue
    if (pointsOn && obsolete) { dropAddonPreswap(base.id, prev); wroteSig.delete(base.id) }
    const result = judgeAddonPreswap({
      version, rollback: item.pendingRollback === true,
      staged: info ? { gate: info.gate, events: (info.manifest.events ?? []).map((e) => e.name),
        ...(pointsOn && { points: info.manifest.extensionPoints }) } : null,
      oldPoints: pointsOn && base.version === item.installedVersion ? base.extensionPoints : undefined,
      // 此刻装着那一版声明的活动:装着的就是更新器认的那一版、清单读得出来才算
      oldEvents: !base.manifestUnreadable && base.version === item.installedVersion ? (base.events ?? []).map((e) => e.name) : null,
      addons: wanted.map((a) => ({
        id: a.id, name: pluginDisplayName(a, locale), minVersion: env.minVersionOn ? env.minVersionOn(a, base.id) : a.extends?.[0]?.minVersion,
        running: env.activeIds.includes(a.id), hooks: env.hooksOf(a.id, base.id),
        ...(env.otherSideRunning?.(a.id, base.id) ? { otherSideRunning: true } : {}),
      })),
    })
    // 「不知道」不当成「不会停」:上次记下会停、这次没在跑的拓展,照旧算会停(见文件头)
    const was = readAddonPreswap(base.id)
    const carried = [
      ...(was.kind === 'ok' && was.value.version === version && was.value.item === item.id ? was.value.stop : []),
      ...(item.addonHold?.version === version ? item.addonHold.addons.map(fromHoldEntry) : []),
    ].filter((x, i, all) => result.unknown.includes(x.id) && all.findIndex((y) => y.id === x.id) === i)
    const stop = [...result.stop, ...carried]
    const previous = was.kind === 'ok' && was.value.version === version && was.value.item === item.id ? was.value : null
    const rec: AddonPreswapRecord = {
      v: 1, item: item.id, version, rollback: result.rollback, at: Date.now(), stop, partial: result.partial, later: result.later,
    }
    const held = addonPreswapHeld(item, version)
    const letters = previous?.letters ?? []
    // 旧版会覆盖结论却沿用旧键和回执，无法还原发信时的结论。空 scope 留存旧键，不匹配任何新结论。
    if (!letters.length && previous?.idempotencyKey) {
      letters.push({ scope: '', idempotencyKey: previous.idempotencyKey, notified: previous.notified })
    }
    if (stop.length) {
      const scope = preswapScope(rec, held)
      // A hold preference changes the live notice, not the compatibility verdict.
      // Keep both forms readable for receipts written before this distinction.
      const alternate = preswapScope(rec, !held)
      const matches = letters.filter((l) => l.scope === scope || l.scope === alternate)
      let letter = matches.find((l) => l.notified) ?? matches[0]
      // 沿用上次的「会停」或暂存包读不到时，partial / later 可能暂时缺失。即使能独立判定退回版本太低，也不为残缺结论另发一封。
      if (!letter && (!previous || (info && result.stop.length))) {
        letter = { scope, idempotencyKey: `addon.preswap.${nanoid()}` }
        letters.push(letter)
      }
      if (letter) rec.idempotencyKey = letter.idempotencyKey
      if (letter?.notified) rec.notified = true
    }
    if (letters.length) rec.letters = letters
    const sig = JSON.stringify({ ...rec, at: 0 })
    let saved = !rec.idempotencyKey || previous?.idempotencyKey === rec.idempotencyKey
    if (wroteSig.get(base.id) !== sig || was.kind !== 'ok') {
      if (!stop.length && !letters.length) { if (was.kind === 'ok') dropAddonPreswap(base.id, was); wroteSig.set(base.id, sig) }
      else if (writeAddonPreswap(base.id, rec, was)) { wroteSig.set(base.id, sig); saved = true }
    }
    // 「有拓展对不上时先别更新」:开着、不是退回、没点过「仍然更新」、有会停的 → 挡;否则放
    const want = item.holdOnAddonMismatch === true && !item.pendingRollback && item.addonHoldWaived !== version && stop.length > 0
    const hold: MarketAddonHold | null = want ? { version, at: Date.now(), addons: stop.slice(0, 20).map(toHoldEntry) } : null
    // 和此刻记着的不一样就请主进程改;请了在路上 → 信等结果出来再写(挡住了写「先没换上」)。同一份请过被拒(比如刚换了暂存版本)→ 照没挡写信
    if (holdSig(hold) !== holdSig(item.addonHold?.version === version ? item.addonHold : null) && askHold(item, hold)) continue
    if (holdBusy.has(item.id)) continue
    if (saved) notify(base, item, rec, env)
    else env.failed?.()
  }
}

/** 请主进程挡 / 放。请出去了(或上一次还在路上)回 true;同一份这次运行请过了 / 没有这条 IPC 回 false。 */
function askHold(item: MarketPluginUpdate, hold: MarketAddonHold | null): boolean {
  const sig = holdSig(hold)
  if (holdBusy.has(item.id)) return true
  if (holdAsked.get(item.id) === sig) return false
  const set = typeof window !== 'undefined' ? window.tangu?.marketSetAddonHold : undefined
  if (!set) return false
  holdAsked.set(item.id, sig)
  holdBusy.add(item.id)
  void set(item.id, hold).then((s) => { if (s) takeMarket(s) }, (e) => console.warn('[amadeus] add-on hold not saved', e))
    .finally(() => { holdBusy.delete(item.id); onChange?.() })
  return true
}

function notify(base: AmadeusPlugin, item: MarketPluginUpdate, rec: AddonPreswapRecord, env: AddonPreswapEnv): void {
  if (!rec.stop.length || rec.notified || !rec.idempotencyKey) return
  const key = rec.idempotencyKey
  if (tried.has(key)) return
  tried.add(key)
  const locale = currentLocale()
  const baseName = pluginDisplayName(base, locale)
  const nameOf = (a: AddonPreswapAddon): string => { const p = env.plugins.find((x) => x.id === a.id); return p ? pluginDisplayName(p, locale) : a.name }
  const { title, body } = composeAddonPreswapText(rec, baseName, addonPreswapHeld(item, rec.version), nameOf)
  const info = staged.get(`${item.id}@${rec.version}`)
  const log = changelogSection(info?.changelog, rec.version)
  const text = log ? `${body}\n\n${translate('pluginhost.addonPreswap.changelog', { text: log })}` : body
  const failed = (): void => { failedLetters.add(key); env.failed?.() }
  void env.inbox(base.id, title, text, key).then((ok) => {
    if (!ok) { failed(); return } // 发不出去:宿主按退避补发(没有宿主补发 = 下次启动再试)
    const cur = readAddonPreswap(base.id)
    if (cur.kind !== 'ok' || cur.value.version !== rec.version || cur.value.item !== rec.item) return
    const sent = cur.value.letters?.find((l) => l.idempotencyKey === key)
    if (!sent) return
    sent.notified = true
    if (cur.value.idempotencyKey === key) cur.value.notified = true
    writeAddonPreswap(base.id, cur.value, cur)
    wroteSig.delete(base.id)
  }, failed)
}

/** control.ts 起来时挂上(开关开着才会走到):订阅商店更新器的状态,变了就再体检一次。 */
export function startAddonPreswap(changed: () => void): () => void {
  onChange = changed
  const sub = typeof window !== 'undefined' ? window.tangu?.onMarketUpdateStatus : undefined
  offMarket = sub ? sub((s) => { takeMarket(s); changed() }) : null
  return () => { offMarket?.(); offMarket = null; onChange = null; for (const t of retryTimers) clearTimeout(t); retryTimers.clear() }
}

/** 只给测试用。 */
export function resetAddonPreswapForTest(state: MarketPluginUpdates | null = null): void {
  offMarket?.()
  offMarket = null
  onChange = null
  market = state
  staged.clear()
  reading.clear()
  retried.clear()
  for (const t of retryTimers) clearTimeout(t)
  retryTimers.clear()
  holdAsked.clear()
  holdBusy.clear()
  tried.clear()
  failedLetters.clear()
  wroteSig.clear()
}
/** 只给测试用:换掉商店更新器的状态(同主进程广播一份新快照)。 */
export function setAddonPreswapMarketForTest(state: MarketPluginUpdates | null): void {
  takeMarket(state)
}
