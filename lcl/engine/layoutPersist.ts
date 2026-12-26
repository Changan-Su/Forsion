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
  const graph = v.dockview as { panels?: unknown; grid?: unknown } | null
  const record = (x: unknown): boolean => !!x && typeof x === 'object' && !Array.isArray(x)
  return v.version === 4 && !!v.sidebars && record(graph) && (v.space === undefined || typeof v.space === 'string')
    && (graph?.panels === undefined || (record(graph.panels) && Object.values(graph.panels as object).every(record)))
    && (graph?.grid === undefined || record(graph.grid))
    && typeof v.sidebars.left?.visible === 'boolean'
    && typeof v.sidebars.right?.visible === 'boolean'
    && isPanelList(v.sidebars.left?.stash)
    && isPanelList(v.sidebars.right?.stash)
    // bottom 可选:没有 = 底部面板收起(老布局);有就必须成形。
    && (v.sidebars.bottom === undefined
      || (typeof v.sidebars.bottom?.visible === 'boolean' && isPanelList(v.sidebars.bottom.stash)))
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

/** null 表示缺键，undefined 表示读不到或无法解码。只有缺键才允许按首次使用处理。 */
export function readStoredLayout<T>(key: string, decode: (value: unknown) => T | null, kv?: KV): T | null | undefined {
  const store = safeKV(kv)
  if (!store) return undefined
  let raw: string | null
  try { raw = store.getItem(key) } catch { return undefined }
  if (raw === null) return null
  try {
    const value = decode(JSON.parse(raw))
    if (value !== null) return value
  } catch { /* 保留无法解码的原文。 */ }
  backUpLayoutTable(store, key, raw)
  return undefined
}

export function readLayout(kv?: KV, migrate = false): LayoutBlob | null | undefined {
  const current = readStoredLayout(LAYOUT_KEY, value => isLayoutEnvelopeV4(value) ? value : null, kv)
  if (current !== null) return current
  const legacy = readStoredLayout(LEGACY_LAYOUT_KEY, migrateLegacyLayout, kv)
  if (legacy && migrate) saveLayout(legacy, kv)
  return legacy
}

/** 仅用于展示。交接和迁移须用 readLayout 区分缺键和读取失败。 */
export function loadLayout(kv?: KV): LayoutBlob | null {
  return readLayout(kv, true) ?? null
}

export function saveLayout(blob: LayoutBlob, kv?: KV): boolean {
  const store = safeKV(kv)
  if (!store || readLayout(store) === undefined) return false
  try {
    const value = JSON.stringify(blob)
    store.setItem(LAYOUT_KEY, value)
    return store.getItem(LAYOUT_KEY) === value
  } catch { return false }
}

export function clearLayout(kv?: KV): boolean {
  const store = safeKV(kv)
  if (!store || readLayout(store) === undefined) return false
  try {
    store.removeItem(LEGACY_LAYOUT_KEY)
    if (store.getItem(LEGACY_LAYOUT_KEY) !== null) return false
    store.removeItem(LAYOUT_KEY)
    return store.getItem(LAYOUT_KEY) === null
  } catch { return false }
}

function backUpLayoutTable(store: KV, key: string, raw: string): void {
  const write = () => {
    // 排队期间如果源键已被清理，不能把旧账号的内容写回去。
    if (store.getItem(key) === null) return
    const base = `lcl_layout_backup:${key}`
    for (let i = 0; ; i++) {
      const backup = i ? `${base}:${i}` : base
      const previous = store.getItem(backup)
      if (previous === raw) return
      if (previous === null) { store.setItem(backup, raw); return }
    }
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      void navigator.locks.request(key, write).catch(() => {})
    } else write()
  } catch { /* 备份失败也保留原键。 */ }
}

/** 只有键不存在才从空表开始。读出的原表用于局部更新，解码只用于还原和判断目标是否可写。 */
export function createNamedLayoutStore<T extends { space?: string }>(
  key: string, decode: (value: unknown) => T | null,
  current: { read(): T | null | undefined; replace(value: T | null): boolean },
  onWriteError?: (error: unknown) => void,
) {
  function read(kv?: KV, source = key) {
    const store = safeKV(kv)
    if (!store) return null
    let raw: string | null
    try { raw = store.getItem(source) } catch { return null }
    let parsed: unknown
    try { parsed = raw === null ? {} : JSON.parse(raw) } catch { /* 留存原文。 */ }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (raw !== null) backUpLayoutTable(store, source, raw)
      return null
    }
    const entries = parsed as Record<string, unknown>
    return {
      entries,
      // null 表示当前表中无此项，undefined 表示有此项但无法解码。
      get(name: string): T | null | undefined {
        if (!Object.hasOwn(entries, name)) return null
        const value = decode(entries[name])
        if (!value && raw !== null) backUpLayoutTable(store, source, raw)
        return value ?? undefined
      },
      write(next: Record<string, unknown>): boolean {
        try {
          const value = JSON.stringify(next)
          if (store.getItem(source) !== raw) return false
          store.setItem(source, value)
          // 存储可能静默忽略写入，读回旧槽不能算本次归档成功。
          return store.getItem(source) === value
        } catch (error) { onWriteError?.(error); return false }
      },
    }
  }

  function save(name: string, blob: T, kv?: KV): boolean {
    const table = read(kv)
    return !!table && table.get(name) !== undefined && !!decode(blob)
      && table.write({ ...table.entries, [name]: blob })
  }

  // 只有实际换布局才能改变写保护。切换失败时，屏上的默认布局与当前键的主人已经不同。
  let temporary = false
  let pending: { name: string | null; blob: T | null; before?: unknown } | undefined
  let deferredOwner: { key: string; id: string } | undefined

  function rememberActive(activeKey: string, id: string): void {
    deferredOwner = { key: activeKey, id }
    if (temporary) return
    const disk = current.read()
    if (disk !== null && disk?.space !== id) return
    try { localStorage.setItem(activeKey, id); deferredOwner = undefined } catch { /* 下次存盘重试。 */ }
  }

  function saveCurrent(blob: T): void {
    if (temporary || !current.replace(blob)) return
    if (deferredOwner && blob.space === deferredOwner.id) rememberActive(deferredOwner.key, deferredOwner.id)
  }

  /** 跳过启动交接的宿主也可能有一份尚未归档的当前布局。只保留原件，不存过滤后的画面。 */
  function protectCurrent(): void {
    if (temporary) return
    temporary = true
    pending = { name: null, blob: null }
  }

  function same(a: unknown, b: unknown): boolean {
    try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
  }

  // 后台卡片从已落盘的快照更新成功，也能证明该快照已归档。
  function confirmArchive(name: string, source: T): void {
    if (pending?.name === name && same(pending.blob, source)) pending = undefined
  }

  function archive(disk: T | null | undefined, fallback: string | null, live: T | null, cold = false): boolean {
    const blob = live ?? disk
    if (blob === null) return true
    const name = blob?.space ? `space:${blob.space}` : fallback
    const table = name && disk !== undefined ? read() : null
    const before = name ? table?.entries[name] : undefined
    if (name && table && blob && table.get(name) !== undefined && decode(blob)) {
      if (cold && name !== fallback && before !== undefined) return true
      // 写后读回可能失败。原槽变过时不能重放快照，只有缺槽或确认原值未变才补写。
      if (pending) {
        if (same(before, blob)) return true
        if (!same(before, pending.before)) return false
      }
      if (table.write({ ...table.entries, [name]: blob })) return true
    }
    pending ??= { name, blob: blob ?? null, before }
    temporary = true
    return false
  }

  function retryArchive(): boolean {
    if (pending && !archive(current.read(), pending.name, pending.blob)) return false
    pending = undefined
    return true
  }

  /** 只在切走时调用。尚未挂载时从当前键取原件，挂载后保留尚未写入的最新快照。 */
  function leave(name: string | null, live: T | null): boolean {
    return temporary ? retryArchive() : archive(current.read(), name, live)
  }

  function beginRestore(name: string): T | null | undefined {
    if (pending) return undefined
    const value = read()?.get(name)
    temporary = value === undefined
    return value
  }

  /** 启动时没有可用的屏幕快照。归属不一致且原主人已有存档时，保留它，避免把回落布局存进去。 */
  function adopt(from: string, to: string, active: string): boolean {
    temporary = true
    deferredOwner = undefined
    pending = undefined
    const blob = current.read()
    const owner = blob?.space || from
    if (!archive(blob, `space:${from}`, null, true)) return false
    const keep = owner === to || (owner !== from && owner === active)
    const next = read()?.get(`space:${keep ? owner : to}`)
    if (next === undefined || (!keep && !current.replace(next && { ...next, space: to }))) return false
    temporary = false
    return true
  }

  /** 用户只重置屏上这个 Space，不能借此清空整张表或覆盖尚未归档的其他布局。 */
  function reset(space: string | null): void {
    if (!retryArchive()) return
    const table = read()
    temporary = !table || (!!space && table.get(`space:${space}`) === undefined) || current.read() === undefined
  }

  function names(): string[] | null {
    const table = read()
    return table ? Object.keys(table.entries).filter(name => table.get(name)) : null
  }

  return { read, save, names, leave, beginRestore, adopt, reset, rememberActive, saveCurrent, protectCurrent, confirmArchive,
    pause() { temporary = true }, get temporary() { return temporary } }
}

export const desktopLayouts = createNamedLayoutStore(NAMED_LAYOUTS_KEY, (value) =>
  isLayoutEnvelopeV4(value) ? value : migrateLegacyLayout(value),
  { read: readLayout, replace: value => value ? saveLayout(value) : clearLayout() })

/** 只列出可显示的布局，不能把这个列表用作写回的底稿。 */
export function listNamedLayouts(kv?: KV): Record<string, LayoutBlob> {
  const table = desktopLayouts.read(kv)
  const valid: Record<string, LayoutBlob> = {}
  if (table) for (const name of Object.keys(table.entries)) {
    const layout = table.get(name)
    if (layout) valid[name] = layout
  }
  return valid
}

export function saveNamedLayout(name: string, blob: LayoutBlob, kv?: KV): boolean {
  return desktopLayouts.save(name, blob, kv)
}

/** 仅用于展示，缺项和读取失败都返回 null。需要区分时用 desktopLayouts.read()?.get(name)。 */
export function loadNamedLayout(name: string, kv?: KV): LayoutBlob | null {
  return desktopLayouts.read(kv)?.get(name) ?? null
}

/** 目标不存在也算成功。读写失败或目标无法解码时返回 false，调用方应保留当前布局和升级标记。 */
export function deleteNamedLayout(name: string, kv?: KV): boolean {
  const table = desktopLayouts.read(kv)
  const value = table?.get(name)
  if (!table || value === undefined) return false
  if (value === null) return true
  delete table.entries[name]
  return table.write(table.entries)
}
