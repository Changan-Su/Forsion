/** 桌面主页的组件摆放(主页第四轮,11-02 定):左栏 / 中间 / 下排 / 右栏,只存摆放,记在本机 —— 和近况卡一样桌面手机各摆各的,
 *  手机这轮不做。中间是主页组件(时钟、输入框、下排、Space 坞)的上下顺序:时钟和坞能拿掉(回收纳的「主页组件」),输入框只能挪。
 *  下排 4 格,一张卡占 1 或 2 格;近况卡是内置的一张,占满 4 格 —— 老用户什么都不改看到的就是今天的主页。
 *  左右栏各最多 3 张。存的是 id:`builtin:status`(近况卡)、`builtin:<种类>`(宿主内置卡)、`plugin:<插件 id>/<卡 id>`(插件卡)
 *  或 Agent 做的小组件 id(w_…),或插件组件的引用键(pw:…,组件 id + 参数,见 shared/amadeus/componentRef.ts);对不上的画的时候跳过,不替用户补位。
 *  从没存过的(新装 / 没动过主页的老用户)= 方案 A(11-07 定):右栏 今天 / 待办 / 卜算子·建议;用户动过一次就照存的来。 */
import { useSyncExternalStore } from 'react'
import { registerMessages } from '../i18n'
import { countTelemetry } from '../telemetrySend'
import { isComponentKey } from '@amadeus-shared/componentRef'

// 命令「编辑主页」的标题在启动时就要(bootstrapEngine 注册),所以登记在这里而不是 HomeWidgetParts.tsx
registerMessages({ 'home.edit': { zh: '编辑主页', en: 'Edit Home' } })

export const HOME_WIDGETS_KEY = 'forsion.homepage.widgets.desktop.v1'
export type HomePart = 'clock' | 'composer' | 'row' | 'dock'
export const HOME_PARTS: readonly HomePart[] = ['clock', 'composer', 'row', 'dock']
export const REMOVABLE_PARTS: readonly HomePart[] = ['clock', 'dock']
export const STATUS_CARD = 'builtin:status'
/** 宿主内置的(数据就在宿主里):卜算子·建议 / 收件箱 / 最近笔记 / 最近对话,
 *  以及 Muse Space 简报格子里的待你看的 / 在跟的(11-08 方案 D:同一份数据也能放到主页)。 */
export const BUILTIN_WIDGETS = ['builtin:muse', 'builtin:inbox', 'builtin:notes', 'builtin:sessions', 'builtin:museTodos', 'builtin:museTracking'] as const
export type BuiltinWidget = (typeof BUILTIN_WIDGETS)[number]
/** 内置卡对应的 Space(卡头标题点一下打开它)。主页卡头和 ctx.home 的 canOpen 共用这一份。 */
export const BUILTIN_WIDGET_SPACE: Partial<Record<BuiltinWidget, string>> = { 'builtin:inbox': 'inbox', 'builtin:notes': 'amadeus', 'builtin:sessions': 'tangu', 'builtin:museTodos': 'muse', 'builtin:museTracking': 'muse' }
export const MUSE_CARD: BuiltinWidget = 'builtin:muse'
export const SESSIONS_CARD: BuiltinWidget = 'builtin:sessions'
/** 插件卡的 id:`plugin:<插件 id>/<卡 id>`(卡 id 是插件 manifest `widgets` 里那一张自己的 id)。 */
const PLUGIN_ID = /^plugin:([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,47})$/
export const pluginWidgetId = (pluginId: string, widgetId: string): string => `plugin:${pluginId}/${widgetId}`
export function parsePluginWidgetId(id: string): { pluginId: string; widgetId: string } | null {
  const m = PLUGIN_ID.exec(id)
  return m ? { pluginId: m[1], widgetId: m[2] } : null
}
export const isBuiltinWidget = (id: string): id is BuiltinWidget => (BUILTIN_WIDGETS as readonly string[]).includes(id)
export const ROW_CELLS = 4
export const RAIL_MAX = 3
export interface RowCell { id: string; w: 1 | 2 | 4 }
export interface HomeLayout { left: string[]; center: HomePart[]; row: RowCell[]; right: string[] }
/** 日历插件(随 App 带的核心插件)给的两张。没装 / 旧版没声明 → 画的时候跳过,右栏只剩卜算子·建议。 */
export const CALENDAR_TODAY = pluginWidgetId('forsion-calendar', 'today')
export const CALENDAR_TODO = pluginWidgetId('forsion-calendar', 'todo')
export const DEFAULT_HOME_LAYOUT: HomeLayout = { left: [], center: [...HOME_PARTS], row: [{ id: STATUS_CARD, w: 4 }], right: [CALENDAR_TODAY, CALENDAR_TODO, MUSE_CARD] }

const isId = (x: unknown): x is string => typeof x === 'string' && (x === STATUS_CARD || isBuiltinWidget(x) || PLUGIN_ID.test(x) || /^w_[A-Za-z0-9_-]{1,64}$/.test(x) || isComponentKey(x))

/** 存的那份 → 合法的一份:去重、限量、composer 必在。读不懂 = 缺省(ponytail: 本机摆放坏了没法救,缺省就是今天的主页)。 */
export function sanitizeHomeLayout(raw: unknown): HomeLayout {
  if (!raw || typeof raw !== 'object') return DEFAULT_HOME_LAYOUT
  const o = raw as Partial<Record<keyof HomeLayout, unknown>>
  const seen = new Set<string>()
  const take = (x: unknown): x is string => isId(x) && !seen.has(x) && (seen.add(x), true)
  const center = (Array.isArray(o.center) ? o.center : HOME_PARTS).filter((p, i, a): p is HomePart => HOME_PARTS.includes(p as HomePart) && a.indexOf(p) === i)
  if (!center.includes('composer')) center.splice(Math.min(1, center.length), 0, 'composer')
  if (!center.includes('row')) center.splice(center.indexOf('composer') + 1, 0, 'row')
  const row: RowCell[] = []
  let used = 0
  for (const c of Array.isArray(o.row) ? o.row : []) {
    const cell = c as Partial<RowCell>
    const w = cell?.w === 4 && cell.id === STATUS_CARD ? 4 : cell?.w === 2 ? 2 : 1
    if (!take(cell?.id) || used + w > ROW_CELLS) continue
    row.push({ id: cell.id as string, w })
    used += w
  }
  const rail = (x: unknown): string[] => (Array.isArray(x) ? x : []).filter(take).filter((id) => id !== STATUS_CARD).slice(0, RAIL_MAX)
  return { center, row, left: rail(o.left), right: rail(o.right) }
}

let cached: HomeLayout | null = null
/** cached 解析自哪份存储原文;undefined = 不是存储里的(读不到时在内存里改出来的)。插件读法拿它核对别的窗口是不是已经存过新的。 */
let cachedRaw: string | null | undefined
/** 读不到(存储被拒)≠ 没摆过:这时只在内存里改、不写回,免得缺省盖掉真摆放。读不懂的那份先备份到 `.corrupt` 再当缺省。 */
let readFailed = false
const subs = new Set<() => void>()
const notify = (): void => { for (const f of subs) f() }
export function readHomeLayout(): HomeLayout {
  if (cached) return cached
  let raw: string | null
  try { raw = localStorage.getItem(HOME_WIDGETS_KEY); readFailed = false } catch { readFailed = true; return DEFAULT_HOME_LAYOUT }
  cachedRaw = raw
  try { cached = sanitizeHomeLayout(JSON.parse(raw ?? 'null')) } catch {
    try { localStorage.setItem(`${HOME_WIDGETS_KEY}.corrupt`, raw ?? '') } catch { readFailed = true }
    cached = DEFAULT_HOME_LAYOUT
  }
  return cached
}
/** 一份摆放里有哪些东西(中间那几块 + 各处的组件):匿名遥测只拿它数增 / 删 / 挪了几次,组件 id 不报。 */
const placed = (l: HomeLayout): string[] => [...l.center.map((p) => `part:${p}`), ...l.row.map((c) => c.id), ...l.left, ...l.right]
function countLayoutChange(prev: HomeLayout, next: HomeLayout): void {
  const before = placed(prev), after = placed(next)
  const added = after.filter((x) => !before.includes(x)).length
  const removed = before.filter((x) => !after.includes(x)).length
  if (added) countTelemetry('homeWidgetAdd', added)
  if (removed) countTelemetry('homeWidgetRemove', removed)
  if (!added && !removed && JSON.stringify(prev) !== JSON.stringify(next)) countTelemetry('homeWidgetMove') // 换位置 / 改宽度
}
export function saveHomeLayout(next: HomeLayout): void {
  const failedBefore = readFailed
  const prev = readHomeLayout()
  // 刚才还读不到、这一下又读得到了:next 是在缺省上改出来的,不拿它盖存储里的真摆放 —— 丢掉,大家回到存着的那份
  if (failedBefore && !readFailed) { notify(); return }
  cached = sanitizeHomeLayout(next)
  cachedRaw = undefined
  try { countLayoutChange(prev, cached) } catch { /* 遥测不影响摆放 */ }
  if (!readFailed) {
    try {
      const raw = JSON.stringify(cached)
      localStorage.setItem(HOME_WIDGETS_KEY, raw)
      cachedRaw = raw
    } catch { /* 存不下:这次会话里照样生效 */ }
  }
  notify()
}
export const notifyHomeLayout = notify
/** 一份摆放的深拷贝:交给插件的都是拷贝,插件改它碰不到宿主的缓存。 */
export const cloneHomeLayout = (l: HomeLayout): HomeLayout => ({ left: [...l.left], center: [...l.center], row: l.row.map((c) => ({ ...c })), right: [...l.right] })
// 别的窗口改了摆放:丢掉缓存重读,免得这边拿旧布局整份写回
globalThis.addEventListener?.('storage', (e) => {
  if (e.key === HOME_WIDGETS_KEY || e.key === null) { cached = null; notify() }
})
/** 摆放变了(本窗口保存、别的窗口改了)就回调。返回退订。 */
export function subscribeHomeLayout(f: () => void): () => void {
  subs.add(f)
  return () => { subs.delete(f) }
}
export const useHomeLayout = (): HomeLayout => useSyncExternalStore(subscribeHomeLayout, readHomeLayout)
/** 存过的那份摆放(插件读法,ctx.home.layout.read):每次都核对存储原文 —— 别的窗口刚存过、storage 事件还没到时缓存是旧的,
 *  插件拿旧的整份写回会盖掉别人的改动。从没存过 = `layout: null`(缺省摆法交给接管主页的插件定,别写回);
 *  这台设备此刻读不了存储 = `failed: true`(也给 null,宿主随后的保存只在内存里生效)。给出去的是拷贝。 */
export function readStoredHomeLayoutState(): { layout: HomeLayout | null; failed: boolean } {
  let raw: string | null
  // 读不到只告诉插件,不动宿主的 readFailed:宿主手里那份是之前从存储读出来的,照常存
  try { raw = localStorage.getItem(HOME_WIDGETS_KEY) } catch { return { layout: null, failed: true } }
  let stale = false
  // 存储里的和缓存的不是同一份(别的窗口存过、事件还没到,或缓存是读不到时的内存改动):以存储为准,宿主主页也跟着重画
  if (raw !== cachedRaw && cached) { cached = null; stale = true }
  const l = readHomeLayout()
  if (stale) queueMicrotask(notify)
  if (readFailed) return { layout: null, failed: true }
  return { layout: raw === null ? null : cloneHomeLayout(l), failed: false }
}
export const readStoredHomeLayout = (): HomeLayout | null => readStoredHomeLayoutState().layout

const rowUsed = (l: HomeLayout): number => l.row.reduce((s, c) => s + c.w, 0)
export const isOnHome = (l: HomeLayout, id: string): boolean => l.row.some((c) => c.id === id) || l.left.includes(id) || l.right.includes(id)

/** 放到第一个空位:先下排(放得下 2 格就占 2 格),再右栏,再左栏(缺省右栏已摆满)。都满了回 null。 */
export function placeOnHome(l: HomeLayout, id: string): HomeLayout | null {
  if (isOnHome(l, id)) return l
  const free = ROW_CELLS - rowUsed(l)
  if (free > 0) return { ...l, row: [...l.row, { id, w: free >= 2 ? 2 : 1 }] }
  if (l.right.length < RAIL_MAX) return { ...l, right: [...l.right, id] }
  if (l.left.length < RAIL_MAX) return { ...l, left: [...l.left, id] }
  return null
}
export function removeFromHome(l: HomeLayout, id: string): HomeLayout {
  return { ...l, row: l.row.filter((c) => c.id !== id), left: l.left.filter((x) => x !== id), right: l.right.filter((x) => x !== id) }
}

export type HomeSlot = { area: 'left' | 'right' | 'row'; index: number }
/** 拖动松手:把 id 从原处拿出来插到 slot。放不下(栏满 / 下排格子不够)回 null,卡回原处。
 *  `w` = 新进下排的卡占几格(从收纳拖进来时按「点一下」的规矩给:空 2 格就占 2 格);已在下排的卡保留原宽。 */
export function moveOnHome(l: HomeLayout, id: string, to: HomeSlot, newW?: 1 | 2 | 4): HomeLayout | null {
  const cell = l.row.find((c) => c.id === id)
  const rest = removeFromHome(l, id)
  if (to.area === 'row') {
    const w = id === STATUS_CARD ? 4 : cell?.w ?? (newW === 2 ? 2 : 1)
    if (rowUsed(rest) + w > ROW_CELLS) return null
    const row = [...rest.row]
    row.splice(Math.min(to.index, row.length), 0, { id, w })
    return { ...rest, row }
  }
  if (id === STATUS_CARD || rest[to.area].length >= RAIL_MAX) return null
  const list = [...rest[to.area]]
  list.splice(Math.min(to.index, list.length), 0, id)
  return { ...rest, [to.area]: list }
}

export function moveCenterPart(l: HomeLayout, part: HomePart, before: HomePart | null): HomeLayout {
  const center = l.center.filter((p) => p !== part)
  const at = before ? center.indexOf(before) : -1
  center.splice(at < 0 ? center.length : at, 0, part)
  return { ...l, center }
}
export const removeCenterPart = (l: HomeLayout, part: HomePart): HomeLayout =>
  REMOVABLE_PARTS.includes(part) ? { ...l, center: l.center.filter((p) => p !== part) } : l
export const addCenterPart = (l: HomeLayout, part: HomePart): HomeLayout =>
  l.center.includes(part) ? l : { ...l, center: part === 'clock' ? [part, ...l.center] : [...l.center, part] }
/** 下排一张卡在 1 格 / 2 格之间切换(近况卡固定 4 格)。 */
export function resizeRowCell(l: HomeLayout, id: string): HomeLayout {
  const row = l.row.map((c) => (c.id === id && c.id !== STATUS_CARD ? { ...c, w: (c.w === 2 ? 1 : 2) as 1 | 2 } : c))
  return rowUsed({ ...l, row }) > ROW_CELLS ? l : { ...l, row }
}

// 命令「编辑主页」:主页挂着就直接进;还没挂上(人在别的 Space,命令先切回主页)就等它挂上时接手这一下。
let editHandler: (() => void) | null = null
let editPending = false
export function setHomeEditHandler(fn: () => void): () => void {
  editHandler = fn
  if (editPending) { editPending = false; fn() }
  return () => { if (editHandler === fn) editHandler = null }
}
export function requestHomeEdit(): void {
  if (editHandler) editHandler()
  else editPending = true
}
