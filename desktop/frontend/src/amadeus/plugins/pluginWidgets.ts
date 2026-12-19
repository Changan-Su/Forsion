/**
 * 插件主页小组件的数据面(2026-11-07,方案 A):卡声明在插件 manifest `widgets`(这一版只开「列表」型,主进程读进来挂在插件元数据上),
 * 行由插件经只读的 `ctx.widgets.provide(id, fn)` 喂 —— 宿主在卡挂着的时候调 fn 拿行,照主页卡的样子画。不开 DOM 挂载。
 * 2026-12-19 起 fn 拿到 `{ size, surface }`(小 / 中 / 大三档,放在主页还是仪表盘),同一张卡不同档 / 位置各拿各的。
 *
 * 什么时候调:卡挂上、插件 `invalidate()`、窗口回到前台(距上次 ≥30 秒)。同一张卡同一时刻只有一次在飞,新的一次把旧的取消。
 * 插件停用 / 重载:`revokePluginWidgets` 撤掉它的全部 provider 与缓存的行,在飞的取消。
 * ⚠️读不到 ≠ 没有:fn 抛错 / 超时画「读不到」占位,不当成空列表。
 *
 * 2026-12-19 起同一套也给数据脸(ctx.registerWidget 的 `data`,widgetData.ts)用:取数时机、在飞去重、10 秒超时、失败保留上一份全一样;
 * 键里多了种类(p = manifest 卡的 provide,d = 组件的 data)和参数(paramsJson),surface 还可以是 chat / desk / cards / system。
 */
import { useEffect, useSyncExternalStore } from 'react'
import { subscribeLocale } from '../../i18n'
import type { WidgetTier } from '@amadeus-shared/ipc'
import { paramsJson } from '@amadeus-shared/componentRef'
import type { WidgetSurface } from './types'

/** 列表卡的一行。文字由插件按当前界面语言给好(宿主不翻译)。 */
export interface WidgetListRow {
  id: string
  title: string
  /** 左边那一列(如 `10:00`、`全天`)。 */
  time?: string
  /** 右边的小字(如 `还有 1 小时`、`逾期`)。 */
  meta?: string
  /** 右边小字的语气:accent 主题色 / warn 警示红 / muted 缺省灰。 */
  tone?: 'accent' | 'warn' | 'muted'
  /** 有这个字段 = 这一行画勾选框(只读,第一版不回写);true = 已勾、划线。 */
  done?: boolean
  /** 正在进行(实心点)。 */
  now?: boolean
  /** 分组名(如 `明天`):和上一行不同时在这行上面画一个小标题。 */
  group?: string
  /** 点这一行去哪(2026-12-19+,只收 forsion://);不给 = 卡的缺省去处。 */
  url?: string
}
export interface WidgetList { rows: WidgetListRow[]; footer?: string; empty?: string }
/** provide 的 fn 第一个参数(2026-12-19+):这张卡现在多大、放在哪。同一张卡在两处、两种大小 = 两份数据,各调各的。 */
export interface PluginWidgetParams { size: WidgetTier; surface: Extract<WidgetSurface, 'home' | 'dashboard'> }
export type PluginWidgetProvider = (params: PluginWidgetParams, opts: { signal: AbortSignal }) => unknown
/** 一份取数的状态;P 是拿到的东西(列表卡 = { list },数据脸 = { face })。loading / error 时带着上一份(有的话)。 */
export type WidgetFetch<P> =
  | { status: 'none' } // 插件还没 provide(还在装载)
  | ({ status: 'loading' } & Partial<P>)
  | ({ status: 'ok' } & P)
  | ({ status: 'error'; error: string } & Partial<P>)
export type PluginWidgetData = WidgetFetch<{ list: WidgetList }>

/** 一份取数的请求(内部):kind p = manifest 卡的 provide,d = 组件的 data。norm 把 fn 的返回收成存进缓存的那一份(抛错 = 读失败)。 */
export interface WidgetFetchRequest {
  kind: 'p' | 'd'
  size: WidgetTier
  surface: string
  /** 只有 d 有:组件实例的参数(交给 fn 前冻结拷贝)。 */
  params?: Readonly<Record<string, unknown>>
  /** 收法的标签(manifest 卡的版式):进键,版式换了 = 另一份,不拿旧的 norm 收新数据。 */
  tag?: string
  norm(raw: unknown): Record<string, unknown>
}

const ROWS_MAX = 50
const TIMEOUT_MS = 10_000
const FOCUS_STALE_MS = 30_000
const REMOUNT_STALE_MS = 5_000

/** provider 按「种类 + 卡」登记;数据按「卡 + 种类 + 档 + 位置 + 参数」各存一份。卡 id 不含 `#`,插件 id 不含 `/`,前缀不会串。 */
const key = (pluginId: string, widgetId: string): string => `${pluginId}/${widgetId}`
export const widgetFetchKey = (pluginId: string, widgetId: string, r: Pick<WidgetFetchRequest, 'kind' | 'size' | 'surface' | 'params' | 'tag'>): string =>
  `${key(pluginId, widgetId)}#${r.kind}${r.size}@${r.surface}${r.tag ? `~${r.tag}` : ''}${r.kind === 'd' ? `?${paramsJson(r.params ?? {}) ?? JSON.stringify(r.params ?? {})}` : ''}`
const baseOf = (k: string): string => k.slice(0, k.indexOf('#'))
const kindOf = (k: string): 'p' | 'd' => (k[k.indexOf('#') + 1] === 'd' ? 'd' : 'p')
const provKey = (kind: 'p' | 'd', base: string): string => `${kind}:${base}`
/** 每次 provide 一个新身份:同一个函数登记两次,旧的撤销句柄也撤不掉新的那次(评审 12-19)。 */
const providers = new Map<string, { fn: (p: never, opts: { signal: AbortSignal }) => unknown; token: object }>()
const hasProvider = (k: string): boolean => providers.has(provKey(kindOf(k), baseOf(k)))
const data = new Map<string, WidgetFetch<Record<string, unknown>>>()
const inflight = new Map<string, AbortController>()
const pending = new Map<string, Promise<void>>()
const lastRun = new Map<string, number>()
const watching = new Map<string, number>()
const paramsOf = new Map<string, WidgetFetchRequest>()
const subs = new Set<() => void>()
const emit = (): void => { for (const f of [...subs]) f() }
/** 账号 / 智库代际:换号、退出、换库时 +1。插件给的数据按人按库算,旧代际取到的一律不落缓存、不交给调用方。 */
let scopeEpoch = 0

const text = (v: unknown, cap: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, cap) : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined)
/** fn 的返回 → 列表:行的数组,或 `{ rows, footer?, empty? }`。没有 title 的行丢掉;最多 50 行。 */
export function normalizeWidgetList(raw: unknown): WidgetList {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const list = Array.isArray(raw) ? raw : Array.isArray(o?.rows) ? (o!.rows as unknown[]) : null
  if (!list) throw new Error('provider must return an array of rows or { rows }')
  const rows: WidgetListRow[] = []
  for (const [i, item] of list.entries()) {
    if (rows.length >= ROWS_MAX) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    const title = text(r.title, 200)
    if (!title) continue
    const tone = r.tone === 'accent' || r.tone === 'warn' || r.tone === 'muted' ? r.tone : undefined
    rows.push({
      id: text(r.id, 120) ?? String(i),
      title,
      ...(text(r.time, 24) ? { time: text(r.time, 24) } : {}),
      ...(text(r.meta, 40) ? { meta: text(r.meta, 40) } : {}),
      ...(tone ? { tone } : {}),
      ...(typeof r.done === 'boolean' ? { done: r.done } : {}),
      ...(r.now === true ? { now: true } : {}),
      ...(text(r.group, 40) ? { group: text(r.group, 40) } : {}),
      // 只收 forsion://(同 widgetData.widgetUrl)
      ...(typeof r.url === 'string' && /^forsion:\/\/\S+$/i.test(r.url.trim()) && r.url.trim().length <= 2048 ? { url: r.url.trim() } : {}),
    })
  }
  return { rows, ...(text(o?.footer, 80) ? { footer: text(o?.footer, 80) } : {}), ...(text(o?.empty, 80) ? { empty: text(o?.empty, 80) } : {}) }
}

/** 插件抛的东西 → 宿主能放心显示的一句(取 message / String 本身也可能抛)。 */
const errText = (e: unknown): string => {
  try { const s = e instanceof Error ? e.message : String(e); return typeof s === 'string' ? s.slice(0, 200) : 'error' } catch { return 'error' }
}
const listNorm = (raw: unknown): { list: WidgetList } => ({ list: normalizeWidgetList(raw) })
const freezeDeep = <T>(v: T): T => { if (v && typeof v === 'object') { for (const x of Object.values(v as object)) freezeDeep(x); Object.freeze(v) } return v }

function run(k: string): void {
  const fn = providers.get(provKey(kindOf(k), baseOf(k)))?.fn as ((p: unknown, opts: { signal: AbortSignal }) => unknown) | undefined
  const req = paramsOf.get(k)
  if (!fn || !req) return
  // 交给插件的那一份:p = { size, surface }(老口径),d = { params(冻结拷贝), size, surface }
  const arg = (): unknown => (req.kind === 'd'
    ? { params: freezeDeep(JSON.parse(JSON.stringify(req.params ?? {}))), size: req.size, surface: req.surface }
    : { size: req.size, surface: req.surface })
  // 先换上新的再取消旧的:旧请求的 abort 回调里同步再 invalidate,嵌套的那次不会被外层这次盖掉、漏掉没取消的请求
  const ctl = new AbortController()
  const old = inflight.get(k)
  inflight.set(k, ctl)
  old?.abort()
  if (inflight.get(k) !== ctl) return // abort 回调里已经起了更新的一次
  lastRun.set(k, Date.now())
  const epoch = scopeEpoch
  const prev = data.get(k)
  // 上一份(列表 / 数据脸):loading / error 时垫着
  const keep: Record<string, unknown> = {}
  if (prev && prev.status !== 'none') for (const [f, v] of Object.entries(prev)) if (f !== 'status' && f !== 'error') keep[f] = v
  data.set(k, { status: 'loading', ...keep })
  emit()
  // 超时自己结算:插件回一个永远不结束、也不理 signal 的 Promise 时,光 abort() 不会让下面的 catch 跑,卡会一直转
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('timed out')) }, TIMEOUT_MS) })
  // 排队到下一拍才调插件:这期间被撤销 / 顶掉的就不调了(停用之后不再跑插件代码)
  const done = Promise.race([Promise.resolve().then(() => { if (ctl.signal.aborted) throw new Error('aborted'); return fn(arg(), { signal: ctl.signal }) }), timeout])
    .then((raw) => {
      if (inflight.get(k) !== ctl || epoch !== scopeEpoch) return // 被更新的一次顶掉了 / 已撤销:迟到的结果不要
      data.set(k, { status: 'ok', ...req.norm(raw) })
    })
    .catch((e: unknown) => {
      if (inflight.get(k) !== ctl || epoch !== scopeEpoch) return // 被更新的一次顶掉了
      data.set(k, { status: 'error', error: errText(e), ...keep })
    })
    .finally(() => {
      clearTimeout(timer)
      if (pending.get(k) === done) pending.delete(k)
      if (inflight.get(k) === ctl) { inflight.delete(k); emit() }
    })
  pending.set(k, done)
}

/** 这张卡(全部档、全部位置)的数据键;widgetId 不给 = 这个插件的全部卡。 */
const keysOf = (pluginId: string, widgetId?: string): string[] => {
  const hit = (k: string): boolean => (widgetId ? baseOf(k) === key(pluginId, widgetId) : k.startsWith(`${pluginId}/`))
  // inflight 和 paramsOf 一样以数据键为键;fetchWidgetData 拿过但没挂着的也在 paramsOf 里
  return [...new Set([...data.keys(), ...watching.keys(), ...inflight.keys(), ...paramsOf.keys()])].filter(hit)
}
/** 丢掉一份:在飞的取消(迟到的结果也就落不回缓存);没挂着的连参数和时间戳一起清,不留在内存里。 */
const drop = (k: string): void => {
  const c = inflight.get(k)
  inflight.delete(k)
  c?.abort()
  data.delete(k)
  if (!watching.get(k)) { paramsOf.delete(k); lastRun.delete(k) }
}

/** ctx.widgets.provide 的宿主那半:同一张卡再 provide 一次 = 换成新的 fn。返回撤销。 */
export function providePluginWidget(pluginId: string, widgetId: string, fn: PluginWidgetProvider): () => void {
  return provideKind('p', pluginId, widgetId, fn)
}
/** 组件的数据脸(registerWidget 的 data)登记进同一套;返回撤销。 */
export function provideWidgetDataFn(pluginId: string, widgetId: string, fn: (p: never, opts: { signal: AbortSignal }) => unknown): () => void {
  return provideKind('d', pluginId, widgetId, fn)
}
function provideKind(kind: 'p' | 'd', pluginId: string, widgetId: string, fn: (p: never, opts: { signal: AbortSignal }) => unknown): () => void {
  const pk = provKey(kind, key(pluginId, widgetId))
  const token = {}
  providers.set(pk, { fn, token })
  const mine = (): string[] => keysOf(pluginId, widgetId).filter((k) => kindOf(k) === kind)
  for (const k of mine()) { if (watching.get(k)) run(k); else drop(k) }
  emit()
  return () => {
    if (providers.get(pk)?.token !== token) return
    providers.delete(pk)
    for (const k of mine()) drop(k)
    emit()
  }
}

const invalidateListeners = new Set<(pluginId: string, widgetId?: string) => void>()
/** 插件 invalidate 时通知(系统桌面小组件的发布器挂这里:没挂卡也知道数据变了)。返回取消。 */
export function onPluginWidgetInvalidate(fn: (pluginId: string, widgetId?: string) => void): () => void {
  invalidateListeners.add(fn)
  return () => { invalidateListeners.delete(fn) }
}

/** 插件说数据变了:正挂着的卡重拿,没挂着的丢掉缓存(下次挂上再拿)。不给 widgetId = 这个插件的全部卡。 */
export function invalidatePluginWidget(pluginId: string, widgetId?: string): void {
  for (const fn of invalidateListeners) { try { fn(pluginId, widgetId) } catch { /* 监听方的错不挡插件 */ } }
  for (const k of keysOf(pluginId, widgetId)) {
    if (!hasProvider(k)) continue
    if (watching.get(k)) run(k)
    else drop(k) // 连在飞的一起取消:否则旧请求晚到又把过期的行填回缓存
  }
  emit()
}

/** 停用 / 重载:这个插件的 provider、缓存的行、在飞的请求一并撤掉。 */
export function revokePluginWidgets(pluginId: string): void {
  for (const b of [...providers.keys()]) if (b.slice(2).startsWith(`${pluginId}/`)) providers.delete(b)
  for (const k of keysOf(pluginId)) drop(k)
  emit()
}

/** 换账号 / 退出登录 / 换智库:列表卡和数据脸的缓存全清,在飞的取消(迟到的也被代际号挡掉),正挂着的卡按新身份重拿。
 *  provider 不动(插件还在跑);没挂着的连参数一起丢。 */
export function resetWidgetScope(): void {
  scopeEpoch++
  for (const c of inflight.values()) c.abort()
  inflight.clear(); pending.clear(); data.clear(); lastRun.clear()
  for (const k of [...paramsOf.keys()]) if (!watching.get(k)) paramsOf.delete(k)
  for (const [k, n] of watching) if (n > 0 && hasProvider(k)) run(k)
  emit()
}

let wired = false
function wire(): void {
  if (wired || typeof window === 'undefined') return
  wired = true
  window.addEventListener('focus', () => {
    const now = Date.now()
    for (const [k, n] of watching) if (n > 0 && hasProvider(k) && now - (lastRun.get(k) ?? 0) >= FOCUS_STALE_MS) run(k)
  })
  // 行里的文字是插件按语言给好的:切语言就整份重拿(没挂着的丢缓存)
  subscribeLocale(() => {
    for (const k of [...new Set([...data.keys(), ...watching.keys()])]) {
      if (!hasProvider(k)) continue
      if (watching.get(k)) run(k); else drop(k)
    }
    emit()
  })
}

const NONE = { status: 'none' } as const
/** 一张插件卡的数据(主页、仪表盘):挂着就算在看(重拿只拿在看的)。size / surface 变了 = 换一份数据、另调一次 fn。 */
export function usePluginWidgetData(pluginId: string, widgetId: string, p: PluginWidgetParams): PluginWidgetData {
  return useWidgetFetch(pluginId, widgetId, { kind: 'p', size: p.size, surface: p.surface, norm: listNorm }) as PluginWidgetData
}

/** 通用的「挂着就在看」取数(列表卡与数据脸共用)。req.norm 换了不重拿:同一个键的 norm 应当是同一种。 */
export function useWidgetFetch(pluginId: string, widgetId: string, req: WidgetFetchRequest): WidgetFetch<Record<string, unknown>> {
  const k = widgetFetchKey(pluginId, widgetId, req)
  useEffect(() => {
    wire()
    paramsOf.set(k, req)
    const first = !watching.get(k)
    watching.set(k, (watching.get(k) ?? 0) + 1)
    // 卡挂上就重拿(浮卡收起再打开、离开主页再回来):缓存只在重拿期间先垫着;几秒内反复挂卸(换断点)不重复拿
    if (hasProvider(k) && (!data.has(k) || (first && Date.now() - (lastRun.get(k) ?? 0) >= REMOUNT_STALE_MS))) run(k)
    return () => {
      const n = (watching.get(k) ?? 1) - 1
      if (n > 0) watching.set(k, n)
      else { watching.delete(k); if (!hasProvider(k)) drop(k) }
    }
  }, [k]) // eslint-disable-line react-hooks/exhaustive-deps
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f) } },
    () => data.get(k) ?? NONE,
  )
}

/** 不挂卡、拿一次(系统桌面小组件用,widgetData.fetchWidgetData):同一键在飞就跟着那一次;缓存里有 30 秒内的成功值直接给。
 *  返回这一键此刻的状态(失败时带着上一份)。没有 provider = none。signal 只管这个调用方不再等,不取消共享的那一次。 */
export async function fetchWidgetOnce(pluginId: string, widgetId: string, req: WidgetFetchRequest, signal?: AbortSignal): Promise<WidgetFetch<Record<string, unknown>>> {
  const k = widgetFetchKey(pluginId, widgetId, req)
  if (!hasProvider(k)) return NONE
  wire()
  const epoch = scopeEpoch
  if (!paramsOf.has(k)) paramsOf.set(k, req)
  const cur = data.get(k)
  const fresh = cur?.status === 'ok' && Date.now() - (lastRun.get(k) ?? 0) < FOCUS_STALE_MS
  if (!fresh && !inflight.has(k)) run(k)
  const p = pending.get(k)
  if (p) {
    await new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve()
      signal?.addEventListener('abort', () => resolve(), { once: true })
      void p.finally(resolve)
    })
  }
  if (epoch !== scopeEpoch) return NONE // 等的时候换了账号 / 智库:这次调用方是替旧身份问的,什么都不给
  return data.get(k) ?? NONE
}

/** 按档摆出来的列表(插件没在 manifest 写 sizes 时宿主替它截):
 *  小 = 第一行放大 + 「还有 N 条」;中 = 前 4 行、不画分组,多出来的写「还有 N 条」;大 = 最多 12 行 + 分组 + 底栏。
 *  写了 sizes 的插件自己按 size 出行:原样画(分组照画、卡里内滚),只有小档照样放大第一行。 */
export interface TierList { rows: WidgetListRow[]; footer?: string; more: number; hero: boolean; groups: boolean }
export const TIER_ROWS: Record<WidgetTier, number> = { s: 1, m: 4, l: 12 }
export function tierList(list: WidgetList, tier: WidgetTier, declared: boolean): TierList {
  const hero = tier === 's'
  if (declared) return { rows: list.rows, footer: list.footer, more: 0, hero, groups: true }
  const rows = list.rows.slice(0, TIER_ROWS[tier])
  const more = list.rows.length - rows.length
  return { rows, footer: tier === 'l' ? list.footer : undefined, more, hero, groups: tier === 'l' }
}

/** 仪表盘的具名档 → 三档:sm = 小;md / wide / tall = 中;lg / full / workspace = 大;没有具名档(auto)按中。 */
export function tierOfSize(size: string | undefined): WidgetTier {
  if (size === 'sm') return 's'
  return size === 'lg' || size === 'full' || size === 'workspace' ? 'l' : 'm'
}
/** 三档 → 仪表盘上能停的具名档(卡片菜单与组件库里列的那几档)。 */
export const TIER_DASH_SIZES: Record<WidgetTier, readonly ('sm' | 'md' | 'wide' | 'lg' | 'full')[]> = { s: ['sm'], m: ['md', 'wide'], l: ['lg', 'full'] }
/** 卡只支持某几档时,把收到的档换成它支持的最近一档(画布仪表盘不给档、按中算;只声明了小 / 大的卡不该收到中)。 */
export function clampTier(tier: WidgetTier, tiers: readonly WidgetTier[]): WidgetTier {
  if (!tiers.length || tiers.includes(tier)) return tier
  const order: WidgetTier[] = ['s', 'm', 'l']
  const at = order.indexOf(tier)
  return [...tiers].sort((a, b) => Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at) || order.indexOf(b) - order.indexOf(a))[0]
}
export const TIER_DASH_DEFAULT: Record<WidgetTier, 'sm' | 'md' | 'lg'> = { s: 'sm', m: 'md', l: 'lg' }

/** 仪表盘上的引用键(pw:插件/卡,参数为空)指向哪张 manifest 列表卡。仪表盘上列表卡优先:同 id 的自绘组件(registerWidget)
 *  只在别处(卡片区、聊天)用这个键(评审 12-19:自绘组件可能要参数、可能不进组件库,不拿它顶掉列表卡)。插件没装 / 被拦 / 没声明 = undefined。 */
export function findListWidget<P extends { id: string; blocked?: unknown; widgets?: import('@amadeus-shared/ipc').PluginWidgetSpec[] }>(
  plugins: readonly P[], ref: { pluginId: string; widgetId: string; params: Readonly<Record<string, unknown>> } | null,
): { plugin: P; spec: import('@amadeus-shared/ipc').PluginWidgetSpec } | undefined {
  if (!ref || Object.keys(ref.params).length) return undefined
  const plugin = plugins.find((p) => p.id === ref.pluginId)
  const spec = plugin && !plugin.blocked ? plugin.widgets?.find((w) => w.id === ref.widgetId) : undefined
  return plugin && spec ? { plugin, spec } : undefined
}

/** 测试用:清空全部状态。 */
export function resetPluginWidgetsForTest(): void {
  scopeEpoch = 0
  for (const c of inflight.values()) c.abort()
  providers.clear(); data.clear(); inflight.clear(); pending.clear(); lastRun.clear(); watching.clear(); paramsOf.clear()
}
