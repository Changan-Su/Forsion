/**
 * 布局持久化(纯函数,无 DOM)。Dockview 的 api.toJSON()/fromJSON() 产/吃的是 JSON blob;
 * 这里只负责把 blob 存取到 Storage,并管理「命名布局」(≈ Obsidian Workspaces 核心插件)。
 * 纯函数 + 注入 Storage → 可在 node 环境 vitest 里做 save↔load 往返断言。
 */

/** 侧栏收起时必须一并持久化的可重建 panel。 */
import { windowLayoutKey } from './windowSpace'
import { contentStorageKey } from './contentStorageScope'

export interface PersistedPanel {
  type: string
  params: Record<string, unknown>
}

export interface PersistedSidebar {
  visible: boolean
  stash: PersistedPanel[]
  /** 只在右栏:存这份布局时右栏对账到的那组(rightRules 的 key)。还原后同组就不再对账,用户关掉的缺省视图不会被补回来;
   *  老布局没有它 = 还原后对一次账。可选、不升版本(老代码读到只多一个被忽略的键)。 */
  rule?: string
}

/** 这个 Space 里 workspace.open 开着的浮层卡(§7「Space 作用域的锚点和拖过的位置跟 Space 布局一起记」)。
 *  type = 调用方要开的视图(卡的身份按它 + key);view = 卡里渲染的那个(紧凑视图或它本身)和它当前的参数;
 *  mainView =「在主面板显示」去哪;title 只记调用方给的(没给 = 还原时按当前语言取视图名)。 */
export interface PersistedFloat {
  type: string
  form: 'mini' | 'main'
  view: PersistedPanel
  mainView: PersistedPanel
  key?: string
  title?: string
  anchor: string
}

/** 读信封里的 floats:不成形的条目逐条丢掉,不连累整份布局(老代码读到这个键也只是忽略)。 */
export function readPersistedFloats(value: unknown): PersistedFloat[] {
  if (!Array.isArray(value)) return []
  const panel = (v: unknown): v is PersistedPanel => !!v && typeof v === 'object' && typeof (v as PersistedPanel).type === 'string' && !!(v as PersistedPanel).type
    && (!(v as PersistedPanel).params || (typeof (v as PersistedPanel).params === 'object' && !Array.isArray((v as PersistedPanel).params)))
  const out: PersistedFloat[] = []
  for (const f of value as Partial<PersistedFloat>[]) {
    if (!f || typeof f !== 'object' || typeof f.type !== 'string' || !f.type || (f.form !== 'mini' && f.form !== 'main')) continue
    if (!panel(f.view) || !panel(f.mainView) || typeof f.anchor !== 'string') continue
    if (f.key != null && typeof f.key !== 'string') continue
    if (f.title != null && typeof f.title !== 'string') continue
    out.push({
      type: f.type, form: f.form, anchor: f.anchor,
      view: { type: f.view.type, params: { ...(f.view.params ?? {}) } },
      mainView: { type: f.mainView.type, params: { ...(f.mainView.params ?? {}) } },
      ...(f.key ? { key: f.key } : {}), ...(f.title ? { title: f.title } : {}),
    })
  }
  return out
}

/** v4 布局信封：Dockview 图 + 引擎自己的侧栏状态。
 *  bottom(底部面板)**刻意做成可选、不升版本号**:老 blob 没有它 = 底部收起,新 blob 被老代码读到也只是
 *  多一个被忽略的键 —— 升 v5 会让所有人的布局重建一次,为一个新增区付这个代价不值。
 *  space(这份布局是给哪个 Space 摆的)同理可选:它和布局**同一次写盘**,冷启动归档按它认主,不再只信
 *  「上次退出在哪」那个单独的键(两把键不同步时,回落 Space 的布局会被归档到别人名下)。老 blob 没有它 = 照旧信那个键。
 *  floats(这个 Space 开着的浮层卡,2026-11-08)同理可选:只在有 space 时写(归属不明就不记,不替它推定一个);
 *  不成形的条目读时逐条丢(readPersistedFloats),isLayoutEnvelopeV4 不因它拒收整份布局。 */
export interface LayoutEnvelopeV4 {
  version: 4
  space?: string
  floats?: PersistedFloat[]
  /** User split preferences, independent of constrained viewport geometry. Optional for old layouts. */
  layoutRatios?: Record<string, number[]>
  dockview: unknown
  sidebars: {
    left: PersistedSidebar
    right: PersistedSidebar
    bottom?: PersistedSidebar
  }
}

export type LayoutBlob = LayoutEnvelopeV4

/** 一个视图都没有的布局:Dockview 图里没有面板,三侧的收起栈也是空的。它不是谁的现场 —— 纯插件产品(Unit)启动时
 *  还原落空剩下的就是这个样子,曾被存进 `space:<上次那个 Space>`,之后再进那个 Space 就是一片空白(2026-10-13 实报)。 */
export function layoutIsBlank(blob: LayoutBlob): boolean {
  const panels = (blob.dockview as { panels?: Record<string, unknown> } | null)?.panels
  const { left, right, bottom } = blob.sidebars
  return !Object.keys(panels ?? {}).length && !left.stash.length && !right.stash.length && !(bottom?.stash.length)
}

/** 最小存储接口(默认 localStorage;测试可注入内存 stub)。 */
export interface KV {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

// 旧 desktop 的 forsion_tangu_layout 与新注册表布局不兼容 → 用新 key,不迁移旧 blob。
// v2: Phase 1 早期「会话+对话挤同组」坏布局;v3: 旧 blob 无 params.__type(toggle 会读不到类型)→ 提版本重建。
// 独立窗口(?window=detached&id=X)按 id 命名空间隔离布局键,免与主窗互相覆盖;每窗独立 realm、id 固定,
// 故模块初始化时算一次即可。node 测试无 location → 回退主键(现状零变)。
function computeLayoutKey(): string {
  try {
    const p = new URLSearchParams(location.search)
    if (p.get('window') === 'detached') return `tangu2_layout_detached_${p.get('id') || 'default'}`
  } catch { /* 无 location(node/测试)*/ }
  return 'tangu2_layout_v4'
}
export const LAYOUT_KEY = contentStorageKey(windowLayoutKey(computeLayoutKey()))
export const LEGACY_LAYOUT_KEY = contentStorageKey('tangu2_layout_v3')
export const NAMED_LAYOUTS_KEY = contentStorageKey('tangu2_named_layouts')

function isPanelList(value: unknown): value is PersistedPanel[] {
  return Array.isArray(value) && value.every((p) => !!p && typeof p === 'object' && typeof (p as PersistedPanel).type === 'string')
}

export function isLayoutEnvelopeV4(value: unknown): value is LayoutEnvelopeV4 {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<LayoutEnvelopeV4>
  return v.version === 4 && !!v.sidebars
    && typeof v.sidebars.left?.visible === 'boolean'
    && typeof v.sidebars.right?.visible === 'boolean'
    && isPanelList(v.sidebars.left?.stash)
    && isPanelList(v.sidebars.right?.stash)
    // bottom 可选:没有 = 底部面板收起(老布局);有就必须成形。
    && (v.sidebars.bottom === undefined
      || (typeof v.sidebars.bottom.visible === 'boolean' && isPanelList(v.sidebars.bottom.stash)))
}

/** v3 只有 Dockview JSON；仅左右栏都在时可无损迁移，否则重建默认布局。 */
export function migrateLegacyLayout(value: unknown): LayoutEnvelopeV4 | null {
  if (!value || typeof value !== 'object') return null
  const panels = (value as { panels?: Record<string, { params?: { __loc?: string } }> }).panels
  if (!panels || typeof panels !== 'object') return null
  const locs = new Set(Object.values(panels).map((p) => p?.params?.__loc).filter(Boolean))
  if (!locs.has('left') || !locs.has('right')) return null
  return {
    version: 4,
    dockview: value,
    sidebars: {
      left: { visible: true, stash: [] },
      right: { visible: true, stash: [] },
    },
  }
}

function safeKV(kv?: KV): KV | null {
  if (kv) return kv
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null // private mode
  }
}

/** 存当前布局。 */
export function saveLayout(blob: LayoutBlob, kv?: KV): void {
  const store = safeKV(kv)
  if (!store) return
  try {
    store.setItem(LAYOUT_KEY, JSON.stringify(blob))
  } catch {
    /* 配额/私密模式 */
  }
}

/** 取当前布局(无/损坏 → null)。 */
export function loadLayout(kv?: KV): LayoutBlob | null {
  const store = safeKV(kv)
  if (!store) return null
  try {
    const raw = store.getItem(LAYOUT_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      return isLayoutEnvelopeV4(parsed) ? parsed : null
    }
    const legacyRaw = store.getItem(LEGACY_LAYOUT_KEY)
    if (!legacyRaw) return null
    const migrated = migrateLegacyLayout(JSON.parse(legacyRaw) as unknown)
    if (migrated) store.setItem(LAYOUT_KEY, JSON.stringify(migrated))
    return migrated
  } catch {
    return null
  }
}

export function clearLayout(kv?: KV): void {
  const store = safeKV(kv)
  store?.removeItem(LAYOUT_KEY)
  store?.removeItem(LEGACY_LAYOUT_KEY)
}

/** 改命名布局表时的底稿 = 盘上那张表的原样,认不出的条目也在里面。键不存在 = 空表。
 *  null = 表在但读不出来(读取抛错 / 坏 JSON / 不是普通对象):调用方不许写回,否则其他 Space 的布局就没了。
 *  读到的原文留底到 `lcl_layout_backup:<原键>`,那里已有内容就不动。桌面与单列两张表共用。 */
export function namedTableForWrite(key: string, kv?: KV): Record<string, unknown> | null {
  const store = safeKV(kv)
  if (!store) return null
  let raw: string | null
  try { raw = store.getItem(key) } catch { return null }
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* 坏 JSON,往下留底 */ }
  const backup = `lcl_layout_backup:${key}`
  try { if (!store.getItem(backup)) store.setItem(backup, raw) } catch { /* 配额/私密模式:原键仍原样留着 */ }
  return null
}

/** 命名布局表里能还原的条目。读不出来时是空的,只供显示与还原;要写回用 namedTableForWrite。 */
export function listNamedLayouts(kv?: KV): Record<string, LayoutBlob> {
  const store = safeKV(kv)
  if (!store) return {}
  try {
    const raw = store.getItem(NAMED_LAYOUTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const valid: Record<string, LayoutBlob> = {}
    for (const [name, value] of Object.entries(parsed)) {
      const layout = isLayoutEnvelopeV4(value) ? value : migrateLegacyLayout(value)
      if (layout) valid[name] = layout
    }
    return valid
  } catch {
    return {}
  }
}

export function saveNamedLayout(name: string, blob: LayoutBlob, kv?: KV): void {
  const store = safeKV(kv)
  if (!store) return
  const all = namedTableForWrite(NAMED_LAYOUTS_KEY, store)
  if (!all) return
  all[name] = blob
  try {
    store.setItem(NAMED_LAYOUTS_KEY, JSON.stringify(all))
  } catch {
    /* ignore */
  }
}

export function loadNamedLayout(name: string, kv?: KV): LayoutBlob | null {
  const all = listNamedLayouts(kv)
  return name in all ? all[name] : null
}

export function deleteNamedLayout(name: string, kv?: KV): void {
  const store = safeKV(kv)
  if (!store) return
  const all = namedTableForWrite(NAMED_LAYOUTS_KEY, store)
  if (all && name in all) {
    delete all[name]
    try {
      store.setItem(NAMED_LAYOUTS_KEY, JSON.stringify(all))
    } catch {
      /* ignore */
    }
  }
}
