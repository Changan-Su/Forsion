/**
 * 插件自绘组件(ctx.registerWidget,小组件进聊天方案 C 第一步,docs/ToBeImproved/小组件进聊天方案_2026-12-18/):
 * 注册形状的收紧、工具调用 → 组件的认领、一条回复里的去重与折叠、「已删除」的内存表。
 * 画在 components/PluginToolCard.tsx(聊天 / Desk)与 components/PluginWidgetFace.tsx(卡片区 / 仪表盘 / 主页)。
 *
 * 认领同结果卡片(toolResultCards.ts):只认本插件捆绑包引擎半身此刻名下的工具,名单没拉到一律不认。组件先于旧的结果卡片认领;
 * 旧的 registerToolResultRenderer 照旧,视作「只有自绘脸、只去聊天」的组件(没有参数,不去重、不折叠、不能固定)。
 */
export { motionSurface } from './pluginMotion' // 挂载前标成插件界面;Tangu 界面只经这里拿
import { DB_CARD_PLUGIN, DB_CARD_WIDGET, readDbCardParams } from '../blocks/database/dbCardParams'
import { lazy } from 'react'
import { create } from 'zustand'
import { componentKey, parseComponentKey, paramsJson, readParamsJson, COMPONENT_ID_RE, type ComponentParams } from '@amadeus-shared/componentRef'
import { currentLocale } from '../../i18n'
import type { ToolResultCall, ToolResultRendererContribution, WidgetContribution, WidgetMountContext, WidgetSurface, WidgetToolBinding, WidgetToolCall } from './types'

const SIZES = ['sm', 'md', 'wide', 'lg', 'full'] as const
export type WidgetSize = (typeof SIZES)[number]
export const DEFAULT_WIDGET_SIZES: readonly WidgetSize[] = ['md', 'wide', 'lg', 'full']
/** 一条回复里最多直接画几张组件,多的折叠成「还有 N 张」。 */
export const WIDGETS_PER_REPLY = 5

/** 注册时收紧:id 合规、mount / data 至少一个(2026-12-19 起 mount 可选)、有名字;sizes / tools / library 不合规的那一项丢掉,不连坐整个组件。 */
export function normalizeWidget(def: unknown): WidgetContribution | null {
  if (!def || typeof def !== 'object') return null
  const d = def as Partial<WidgetContribution>
  const id = typeof d.id === 'string' ? d.id.trim() : ''
  const hasMount = typeof d.mount === 'function'
  const hasData = typeof d.data === 'function'
  if (!COMPONENT_ID_RE.test(id) || (!hasMount && !hasData)) return null
  const t = d.title
  const titleOk = (typeof t === 'string' && t.trim()) || typeof t === 'function' || (t && typeof t === 'object' && typeof (t as { zh?: unknown }).zh === 'string')
  if (!titleOk) return null
  const sizes = Array.isArray(d.sizes) ? SIZES.filter((s) => (d.sizes as readonly string[]).includes(s)) : []
  const tools: WidgetToolBinding[] = []
  for (const b of Array.isArray(d.tools) ? d.tools : []) {
    const tool = typeof b?.tool === 'string' ? b.tool.trim() : ''
    if (tool && typeof b.params === 'function') tools.push({ tool, params: b.params, ...(typeof b.match === 'function' ? { match: b.match } : {}) })
  }
  const libParams = d.library && typeof d.library === 'object' ? readParamsJson(paramsJson(d.library.params ?? {}) ?? '') : null
  return {
    id, title: d.title as WidgetContribution['title'],
    ...(hasMount ? { mount: d.mount } : {}),
    ...(hasData ? { data: d.data } : {}),
    ...(d.private === true ? { private: true } : {}),
    sizes: sizes.length ? sizes : DEFAULT_WIDGET_SIZES,
    tools,
    ...(libParams ? { library: { params: libParams } } : {}),
  }
}

/** 自己画整张卡头(标题、去处)的宿主组件:聊天里宿主不再画标题和「组件 · 去处」那一行,否则有两套,
 *  而且宿主那套会把聊天里带临时条件的参数固定出去。只给宿主自带的用,不进公开的 WidgetContribution。 */
const OWN_HEAD = new Set(['core-database-views/table'])
export const drawsOwnHead = (pluginId: string, widgetId: string): boolean => OWN_HEAD.has(`${pluginId}/${widgetId}`)

/** 组件名:函数按当前语言现求(宿主自带的组件还会拿到这一张的参数,按它报名字),{ zh, en } 按语言取;抛错 / 空 → 组件 id。 */
export function widgetTitle(item: Pick<WidgetContribution, 'id' | 'title'>, locale: 'zh' | 'en', params?: ComponentParams): string {
  try {
    const t = item.title
    const s = typeof t === 'function' ? params ? (t as (p?: ComponentParams) => string)(params) : t() : typeof t === 'string' ? t : locale === 'en' && t.en ? t.en : t.zh
    return (typeof s === 'string' && s.trim()) || item.id
  } catch { return item.id }
}

export interface OwnedWidget { pluginId: string; item: WidgetContribution }
export interface WidgetClaim { pluginId: string; item: WidgetContribution; key: string; params: ComponentParams }

/** 一次调用归哪个组件:注册序先到先得;工具要是这个插件引擎半身名下的(owns 由调用方按名单判)。params 不合规 = 不认。 */
export function claimWidget(
  widgets: readonly OwnedWidget[],
  owns: (pluginId: string, tool: string) => boolean,
  call: WidgetToolCall,
): WidgetClaim | undefined {
  for (const w of widgets) {
    for (const b of w.item.tools ?? []) {
      if (b.tool !== call.tool || !owns(w.pluginId, call.tool)) continue
      try {
        if (typeof b.match === 'function' && b.match(call) !== true) continue
        const params = b.params(call)
        const key = params ? componentKey(w.pluginId, w.item.id, params) : null
        if (!key) continue
        return { pluginId: w.pluginId, item: w.item, key, params: parseComponentKey(key)!.params }
      } catch (e) {
        console.warn(`[plugin:${w.pluginId}] 组件 ${w.item.id} 的 tools 声明抛错(${call.tool})`, e)
      }
    }
  }
  return undefined
}

/** 按 pluginId / 组件 id 找注册(主页、仪表盘画固定的那张时用)。 */
export const findWidget = (widgets: readonly OwnedWidget[], pluginId: string, widgetId: string): OwnedWidget | undefined =>
  widgets.find((w) => w.pluginId === pluginId && w.item.id === widgetId)

/** 查询多维表的结果元数据 → 宿主自带的表格卡。不合约定、组件没在运行 = undefined(过程行照留)。 */
export function claimTableCard(widgets: readonly OwnedWidget[], raw: unknown): WidgetClaim | undefined {
  const own = findWidget(widgets, DB_CARD_PLUGIN, DB_CARD_WIDGET)
  const params = own && readDbCardParams(raw)
  const key = params ? componentKey(DB_CARD_PLUGIN, DB_CARD_WIDGET, params) : null
  return own && key ? { pluginId: own.pluginId, item: own.item, key, params: parseComponentKey(key)!.params } : undefined
}

// ── 「已删除」:插件自己读到原对象没了才报(markDeleted);记的是哪一份注册报的 —— 插件重载换了注册就不算数,
//    新的那份重读再报。只在内存,重启后由插件重读再报 ──
export const useWidgetDeleted = create<{ keys: Record<string, WidgetContribution> }>(() => ({ keys: {} }))
export function markWidgetDeleted(key: string, item: WidgetContribution): void {
  if (useWidgetDeleted.getState().keys[key] === item) return
  useWidgetDeleted.setState((s) => ({ keys: { ...s.keys, [key]: item } }))
}

export function clearWidgetDeleted(key: string): void {
  if (!(key in useWidgetDeleted.getState().keys)) return
  useWidgetDeleted.setState((s) => { const keys = { ...s.keys }; delete keys[key]; return { keys } })
}

// 固定处(非聊天)的视图状态:按 键 + 去处 存,挪位置 / 重挂交还;只在内存。
const pinnedStates = new Map<string, unknown>()
export function pinnedStateHandle(key: string, surface: WidgetSurface): { get(): unknown; set(value: unknown): void } {
  const k = `${surface}\u0000${key}`
  return { get: () => pinnedStates.get(k), set: (v) => { pinnedStates.set(k, v) } }
}

/** 一次挂载的上下文;dispose 之后(这次挂载卸了)迟到的 markDeleted 不算。 */
export function mountContext(o: { key: string; item: WidgetContribution; params: ComponentParams; surface: WidgetSurface; size?: WidgetMountContext['size']; call?: ToolResultCall; state: WidgetMountContext['state'] }): { ctx: WidgetMountContext; dispose(): void } {
  let alive = true
  const ctx: WidgetMountContext = Object.freeze({
    params: deepFreeze(structuredCloneJson(o.params)),
    surface: o.surface,
    size: o.size ?? 'auto',
    ...(o.call ? { call: o.call } : {}),
    state: o.state,
    markDeleted: () => { if (alive) markWidgetDeleted(o.key, o.item) },
  })
  return { ctx, dispose: () => { alive = false } }
}
const structuredCloneJson = (p: ComponentParams): ComponentParams => JSON.parse(JSON.stringify(p)) as ComponentParams
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') { for (const x of Object.values(v as object)) deepFreeze(x); Object.freeze(v) }
  return v
}

/** 聊天 / Desk 里沿用结果卡片的画法(CardMount):把组件包成一个结果卡片渲染器。同一组件 + 同一键给同一个对象 ——
 *  CardMount 按渲染器身份决定要不要重挂。 */
const adapters = new WeakMap<WidgetContribution, Map<string, ToolResultRendererContribution>>()
export function widgetAsRenderer(claim: WidgetClaim, tool: string): ToolResultRendererContribution {
  let byKey = adapters.get(claim.item)
  if (!byKey) { byKey = new Map(); adapters.set(claim.item, byKey) }
  const hit = byKey.get(`${tool}\u0000${claim.key}`)
  if (hit) return hit
  const item = claim.item
  const adapter: ToolResultRendererContribution = {
    tool,
    title: () => widgetTitle(item, currentLocale() === 'en' ? 'en' : 'zh'),
    mount: (el, call) => {
      const mc = mountContext({ key: claim.key, item, params: claim.params, surface: call.surface === 'desk' ? 'desk' : 'chat', call, state: call.state })
      let off: (() => void) | void
      // 只有数据脸的组件在聊天里不走这里(CardMount 直接画数据脸);万一走到,抛错 = 退回通用记录
      try { if (!item.mount) throw new Error('widget has no mount'); off = item.mount(el, mc.ctx) } catch (e) { mc.dispose(); throw e }
      return () => { mc.dispose(); off?.() }
    },
  }
  byKey.set(`${tool}\u0000${claim.key}`, adapter)
  return adapter
}

/** 一条回复里的组件怎么摆:同一键只留最后一次调用(前面的退回通用记录);直接画的超过 WIDGETS_PER_REPLY 张,
 *  从第 6 张起收进「还有 N 张」(按钮在第 6 张的位置)。只看组件;旧的结果卡片不在这里算。
 *  返回:drop = 退回通用记录的调用;hidden = 收起的调用;fold = 第 6 张的调用 id → N。expanded 时不收。 */
export function planWidgetCards(callIds: readonly string[], keyOf: (callId: string) => string | undefined, expanded = false): { drop: Set<string>; hidden: Set<string>; fold: Map<string, number> } {
  const last = new Map<string, string>()
  for (const id of callIds) { const k = keyOf(id); if (k) last.set(k, id) }
  const drop = new Set<string>()
  const kept: string[] = []
  for (const id of callIds) {
    const k = keyOf(id)
    if (!k) continue
    if (last.get(k) !== id) drop.add(id)
    else kept.push(id)
  }
  const hidden = new Set<string>()
  const fold = new Map<string, number>()
  if (!expanded && kept.length > WIDGETS_PER_REPLY) {
    const rest = kept.slice(WIDGETS_PER_REPLY)
    fold.set(rest[0], rest.length)
    for (const id of rest) hidden.add(id)
  }
  return { drop, hidden, fold }
}

// 数据脸(2026-12-19+)经这里交给聊天:PluginToolCard 算 Tangu 文件,只认这一个宿主模块(tangu-boundary 不加新依赖)。
export { pickWidgetFace, isPhoneHost } from './widgetData'
/** 聊天 / Desk 里画数据脸的组件,按需加载(components/WidgetDataFace.tsx)。 */
export const LazyWidgetDataFace = lazy(() => import('../../components/WidgetDataFace').then((m) => ({ default: m.WidgetDataFace })))
