/**
 * 小组件数据脸(小组件进聊天方案 C 第二步):插件交一份 JSON(版式 + 字段),宿主画(components/WidgetDataFace.tsx)。这里三件事:
 *  - normalizeWidgetData:收紧插件的返回(字段长度、url 只收 forsion://、缩略图只收插件包内相对路径或 ≤64 KB 的 data:image);
 *    不认识的版式 / 更高的 layoutVersion = unsupported(画「更新 Forsion 后显示」),`{ deleted: true }` = deleted;不合格抛错(= 读失败)。
 *  - 取数复用 pluginWidgets.ts 那一套(在飞去重、10 秒超时、失败保留上一份、invalidate、回前台重拿),键里加参数与 surface。
 *    fetchWidgetData 给系统桌面小组件用:不挂卡也能拿一份。
 *  - pickWidgetFace:哪个地方先用哪张脸(自绘 / 数据)。
 */
import { fetchWidgetOnce, normalizeWidgetList, useWidgetFetch, type WidgetFetch, type WidgetFetchRequest, type WidgetList } from './pluginWidgets'
import type { WidgetSurface } from './types'
import type { PluginWidgetLayout, WidgetTier } from '@amadeus-shared/ipc'
import { normalizeAssetPath } from '../../../../shared/pluginAssetPath'

/** 宿主认得的各版式版本:插件给的 layoutVersion 比这高 = 画「更新 Forsion 后显示」。只加不改。 */
export const WIDGET_LAYOUT_VERSIONS: Readonly<Record<PluginWidgetLayout, number>> = { list: 1, stat: 1, progress: 1, item: 1 }
export const THUMB_MAX_BYTES = 64 * 1024

interface Common { url?: string }
export type NormalizedWidgetData =
  | ({ layout: 'list'; list: WidgetList } & Common)
  | ({ layout: 'stat'; value: string; unit?: string; label: string; delta?: string; tone?: 'accent' | 'warn' | 'muted' } & Common)
  | ({ layout: 'progress'; done: number; total: number; label: string; meta?: string } & Common)
  | ({ layout: 'item'; title: string; text?: string; source?: string; time?: string; thumb?: WidgetThumb } & Common)
  | { layout: 'unsupported' }
  | { layout: 'deleted' }
/** 缩略图:data = 现成的 data:image URL;asset = 插件包内的相对路径(画的时候经 pluginAssetUrl 换成 forsion-plugin: 地址,换不了就不画)。 */
export type WidgetThumb = { data: string } | { asset: string }

const str = (v: unknown, cap: number): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, cap)
  if (typeof v !== 'string') return undefined
  const s = v.replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, cap) : undefined
}
const longText = (v: unknown, cap: number): string | undefined => {
  if (typeof v !== 'string') return undefined
  const s = v.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return s ? s.slice(0, cap) : undefined
}
/** 只收 forsion://(别的协议、javascript: 一律丢):点开走现有 deep link 那条路。 */
export function widgetUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return /^forsion:\/\/\S+$/i.test(s) && s.length <= 2048 ? s : undefined
}
/** 缩略图:≤64 KB 的 data:image/png|jpeg|webp(base64),或插件包 `assets/` 下的相对路径(同 ctx.assets.url 的口径,含 `assets/` 前缀)。
 *  外链一律丢(防追踪)。 */
export function widgetThumb(v: unknown): WidgetThumb | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(s)
  if (m) {
    const b64 = m[2]
    if (b64.length % 4) return undefined
    const bytes = (b64.length / 4) * 3 - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
    return bytes <= THUMB_MAX_BYTES ? { data: s } : undefined
  }
  const rel = normalizeAssetPath(s)
  return rel && /\.(png|jpe?g|webp)$/i.test(rel) ? { asset: rel } : undefined
}
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const withUrl = (o: Record<string, unknown>): Common => { const url = widgetUrl(o.url); return url ? { url } : {} }

/** 插件的返回 → 宿主画的那一份。expectedLayout = manifest 卡写的版式(对不上 = 读失败);组件的 data 不给。不合格抛错。 */
export function normalizeWidgetData(raw: unknown, expectedLayout?: PluginWidgetLayout): NormalizedWidgetData {
  if (!raw || typeof raw !== 'object') throw new Error('widget data must be an object with a layout')
  // manifest 列表卡照旧可以只交行的数组;组件的 data 要写 layout
  if (Array.isArray(raw)) {
    if (expectedLayout !== 'list') throw new Error(expectedLayout ? `expected layout "${expectedLayout}"` : 'widget data needs a layout')
    return { layout: 'list', list: normalizeWidgetList(raw) }
  }
  const o = raw as Record<string, unknown>
  if (o.deleted === true) return { layout: 'deleted' }
  const layout = o.layout === undefined && expectedLayout === 'list' ? 'list' : o.layout
  if (typeof layout !== 'string' || !layout) throw new Error('widget data needs a layout')
  if (!Object.prototype.hasOwnProperty.call(WIDGET_LAYOUT_VERSIONS, layout)) return { layout: 'unsupported' }
  const known = layout as PluginWidgetLayout
  if (expectedLayout && expectedLayout !== known) throw new Error(`expected layout "${expectedLayout}", got "${known}"`)
  if (o.layoutVersion !== undefined && !(Number.isInteger(o.layoutVersion) && (o.layoutVersion as number) >= 1)) throw new Error('layoutVersion must be an integer >= 1')
  if (typeof o.layoutVersion === 'number' && o.layoutVersion > WIDGET_LAYOUT_VERSIONS[known]) return { layout: 'unsupported' }
  switch (known) {
    case 'list':
      return { layout: 'list', list: normalizeWidgetList(o), ...withUrl(o) }
    case 'stat': {
      const value = str(o.value, 24)
      const label = str(o.label, 80)
      if (!value || !label) throw new Error('stat needs value and label')
      const tone = o.tone === 'accent' || o.tone === 'warn' || o.tone === 'muted' ? o.tone : undefined
      const unit = str(o.unit, 12)
      const delta = str(o.delta, 40)
      return { layout: 'stat', value, label, ...(unit ? { unit } : {}), ...(delta ? { delta } : {}), ...(tone ? { tone } : {}), ...withUrl(o) }
    }
    case 'progress': {
      const done = num(o.done)
      const total = num(o.total)
      const label = str(o.label, 80)
      if (done === undefined || total === undefined || done < 0 || total < 0 || !label) throw new Error('progress needs done, total (numbers >= 0) and label')
      const meta = str(o.meta, 80)
      return { layout: 'progress', done, total, label, ...(meta ? { meta } : {}), ...withUrl(o) }
    }
    case 'item': {
      const title = str(o.title, 200)
      if (!title) throw new Error('item needs a title')
      const text = longText(o.text, 600)
      const source = str(o.source, 60)
      const time = str(o.time, 40)
      const thumb = widgetThumb(o.thumb)
      return { layout: 'item', title, ...(text ? { text } : {}), ...(source ? { source } : {}), ...(time ? { time } : {}), ...(thumb ? { thumb } : {}), ...withUrl(o) }
    }
  }
}

/** 进度的比例(0–1):total 为 0 时算 0,超出夹住。 */
export const progressRatio = (done: number, total: number): number => (total > 0 ? Math.max(0, Math.min(1, done / total)) : 0)

// ── 选哪张脸 ──
export type WidgetFace = 'mount' | 'data' | 'none'
/** 「哪张脸去哪」:聊天 / Desk / 卡片区 自绘 > 数据;仪表盘 / 主页的 sm、手机上的仪表盘 / 主页 数据 > 自绘;
 *  其余档 自绘 > 数据;系统桌面只有数据脸。都没有 = none(调用方画占位 / 通用记录)。这一轮不给用户切换。 */
export function pickWidgetFace(o: { hasMount: boolean; hasData: boolean; surface: WidgetSurface | 'system'; size?: string; phone?: boolean }): WidgetFace {
  const { hasMount, hasData } = o
  if (o.surface === 'system') return hasData ? 'data' : 'none'
  const dataFirst = (o.surface === 'dashboard' || o.surface === 'home') && (!!o.phone || o.size === 'sm')
  if (dataFirst) return hasData ? 'data' : hasMount ? 'mount' : 'none'
  return hasMount ? 'mount' : hasData ? 'data' : 'none'
}
/** 手机 App(Capacitor 包着同一份前端)。 */
export const isPhoneHost = (): boolean => typeof window !== 'undefined' && !!(window as { tangu?: { mobile?: unknown } }).tangu?.mobile

// ── 取数 ──
export type WidgetDataState = WidgetFetch<{ face: NormalizedWidgetData }>
export interface WidgetDataQuery { params: Readonly<Record<string, unknown>>; size: WidgetTier; surface: WidgetSurface | 'system' }

type FaceNorm = (raw: unknown) => { face: NormalizedWidgetData }
const faceNorm = (expected?: PluginWidgetLayout): FaceNorm => (raw) => ({ face: normalizeWidgetData(raw, expected) })
const dataNorm = faceNorm()
const manifestNorms = new Map<PluginWidgetLayout, FaceNorm>()
const manifestNorm = (layout: PluginWidgetLayout): FaceNorm => {
  let n = manifestNorms.get(layout)
  if (!n) { n = faceNorm(layout); manifestNorms.set(layout, n) }
  return n
}
const dataReq = (q: WidgetDataQuery): WidgetFetchRequest => ({ kind: 'd', size: q.size, surface: q.surface, params: q.params, norm: dataNorm })

/** 组件数据脸(registerWidget 的 data)的数据:挂着就在看。 */
export function useWidgetData(pluginId: string, widgetId: string, q: WidgetDataQuery): WidgetDataState {
  return useWidgetFetch(pluginId, widgetId, dataReq(q)) as WidgetDataState
}
/** manifest 卡(layout 不是 list)的数据:同一份 provide,按版式收紧。 */
export function useManifestWidgetData(pluginId: string, widgetId: string, layout: PluginWidgetLayout, p: { size: WidgetTier; surface: 'home' | 'dashboard' }): WidgetDataState {
  return useWidgetFetch(pluginId, widgetId, { kind: 'p', size: p.size, surface: p.surface, tag: layout, norm: manifestNorm(layout) }) as WidgetDataState
}

/**
 * 不挂卡取一份数据脸(系统桌面小组件用;surface 可为 'system')。同一实例在飞就跟着那一次,30 秒内的成功值直接给;10 秒超时。
 * 读失败返回上一份成功值(没有 = null),不当成空;组件没注册 data / 插件没在运行 = null。
 * 返回的 layout 可能是 'deleted'(原对象没了)或 'unsupported'(插件用了这版宿主不认识的版式)。
 */
export async function fetchWidgetData(
  pluginId: string, widgetId: string, q: WidgetDataQuery, signal?: AbortSignal,
): Promise<NormalizedWidgetData | null> {
  const st = (await fetchWidgetOnce(pluginId, widgetId, dataReq(q), signal)) as WidgetDataState
  if (signal?.aborted) return null
  return st.status === 'none' ? null : st.face ?? null
}

/** 不挂卡取一份 manifest 卡的数据(系统桌面小组件用):provide 只认 home / dashboard,系统桌面按 home 取。其余同 fetchWidgetData。 */
export async function fetchManifestWidgetData(
  pluginId: string, widgetId: string, layout: PluginWidgetLayout, size: WidgetTier, signal?: AbortSignal,
): Promise<NormalizedWidgetData | null> {
  const st = (await fetchWidgetOnce(pluginId, widgetId, { kind: 'p', size, surface: 'home', tag: layout, norm: manifestNorm(layout) }, signal)) as WidgetDataState
  if (signal?.aborted) return null
  return st.status === 'none' ? null : st.face ?? null
}
