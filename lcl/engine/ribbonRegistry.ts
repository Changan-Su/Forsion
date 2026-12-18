/** Ribbon 注册表(≈ Obsidian addRibbonIcon)。zustand store,Ribbon 组件订阅。
 *  另承载 ribbon 自身的展开态 + 两区(上=Spaces / 下=命令)用户自定义顺序 + 收纳夹 +
 *  用户钉进命令区的命令(均持久化 localStorage)。 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import type { RibbonItem } from './types'

const EXPANDED_KEY = 'forsion_tangu_ribbon_expanded'
const ORDER_KEY = 'forsion_tangu_ribbon_order' // 上区(Spaces)顺序,沿用旧键(老用户排序不丢)
const V2_KEY = 'forsion_tangu_ribbon_v2' // 下区顺序 + 收纳夹 + 钉进命令区的命令
const AUTO_HOME_KEY = 'forsion_ribbon_auto_home'

/** 滚轮翻看后自动归位(10-04 用户要求,缺省开;只有显式存 '0' 才关 = 停在翻到的位置)。
 *  用时才读 localStorage:设置窗口改完,主窗口下一次触发就生效,不用跨窗口同步。 */
export const isRibbonAutoHome = (): boolean => { try { return localStorage.getItem(AUTO_HOME_KEY) !== '0' } catch { return true } }
export const setRibbonAutoHome = (on: boolean): void => { try { localStorage.setItem(AUTO_HOME_KEY, on ? '1' : '0') } catch { /* private mode */ } }

/** Ribbon 中间那段空当里露几个「最近使用的 Space」(10-05 用户要求):缺省 3,设置里可调 0–5(0 = 不显示)。
 *  这是上限 —— 中间放不下时 Ribbon 自己再往下减,直到一个不露(见 recentRoom)。 */
const RECENT_COUNT_KEY = 'forsion_ribbon_recent_spaces'
export const RIBBON_RECENT_MAX = 5
const RECENT_DEFAULT = 3
function loadRecentCount(): number {
  try {
    const raw = localStorage.getItem(RECENT_COUNT_KEY)
    const n = raw === null ? RECENT_DEFAULT : Number(raw)
    return Number.isInteger(n) ? Math.max(0, Math.min(RIBBON_RECENT_MAX, n)) : RECENT_DEFAULT
  } catch { return RECENT_DEFAULT }
}
/** 中间还能放几个:两区合计的槽数减去两区各自占掉的,再被设置的上限封顶;有一区展开(铺满整条)时一个不放。 */
export function recentRoom(want: number, slots: number, capT: number, capB: number, zoneOpen: boolean): number {
  return zoneOpen ? 0 : Math.max(0, Math.min(want, slots - capT - capB))
}

export type RibbonZone = 'top' | 'bottom'

/** 收纳夹:同区图标的折叠容器(悬停在右侧浮层展开)。自身占一个槽位并可拖动改序;成员从条上隐藏。 */
export interface RibbonFolder {
  id: string // 'folder:' 前缀,与图标 id 同一命名空间(进同一份顺序数组)
  name: string
  zone: RibbonZone
  items: string[] // 成员 id(ribbon 图标 id 或 'cmd:<commandId>');顺序 = 浮层显示顺序
  icon?: string // 自定义图标名(RIBBON_ICONS 的键);缺省 = 文件夹图标
}

interface V2 {
  bottomOrder: string[]
  folders: RibbonFolder[]
  /** 用户从命令面板钉进命令区的命令 id(ribbon 槽位 id = 'cmd:<id>')。 */
  commandItems: string[]
  /** 用户为命令项覆盖的图标名(键 = 原始命令 id,非 cmd: 前缀);缺省 = 命令自带图标 / Zap 兜底。 */
  commandIcons: Record<string, string>
}

/** 上区置顶组(12-18 方案 C):item id,按条上显示序。照 ORDER_KEY 只存本地(不进云同步,切账号时保留)。
 *  与 RibbonItem.pinned(账号卡钉在最底)无关。 */
const PIN_TOP_KEY = 'forsion_tangu_ribbon_pinned_top'
/** 缺省置顶的四个 Space,与 desktop homeSlot.tsx 的 defaultTopOrder 前四个一致。 */
export const PIN_TOP_DEFAULTS: readonly string[] = ['space:tangu', 'space:amadeus', 'space:calendar', 'space:luoshu']

/** 读一个 id 数组键的三态:数组 = 读到;null = 键不存在;undefined = 读失败 / 解析失败 / 不是字符串数组(= 不知道)。
 *  「读失败 ≠ 空」:undefined 不许当 [] 往下走,更不许据此写回。 */
export type IdListRead = string[] | null | undefined
export function readIdList(key: string): IdListRead {
  let raw: string | null
  try { raw = localStorage.getItem(key) } catch { return undefined }
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined
  } catch { return undefined }
}

/** 缺省置顶的播种结果(纯函数);undefined = 这次不播种、也不写盘。
 *  - pinned 键已存在(含用户全取消后的 [])或读失败 → 不播种。
 *  - order 读失败 → 不知道用户怎么排的,不播种。
 *  - order 为空(没拖过)→ 四个全置顶,装没装都算(没装的留在列表里,装回来就进置顶组)。
 *  - order 非空 → 只看**持久化数据**(order 按 rankIds 同一规则并上 defaults),取从头起连续落在四个缺省 id 里的那段。
 *    不看此刻注册了谁:Space / 插件图标异步注册,按「此刻的条」算会在小洛书没到时只置顶到日历、或在用户排第一的
 *    插件 Space 没到时把 Tangu 误判成第一格;按持久数据算,早调晚调结果一样,晚注册也改不了。
 *    order 里排在前面的 id 此刻没装(或是插件没到),一律当「占着一格的别的东西」:前缀到它为止。宁可少置顶,
 *    也不让任何一格挪位。收纳夹成员不在条上,跳过不算格,也绝不进结果。
 *    defaults 还没设(宿主没注入)时等一等:返回 undefined,下次再算。
 *    skip = 此刻在主位槽里的那个(items 里 side === 'home'):它不在上区、不占格,前缀判定跳过它、也不进结果。 */
export function seedPinnedTop(input: { pinned: IdListRead; order: IdListRead; defaults: readonly string[]; folderMembers: Iterable<string>; skip?: Iterable<string> }): string[] | undefined {
  const { pinned, order, defaults } = input
  if (pinned !== null || order === undefined) return undefined
  const inFolder = new Set(input.folderMembers)
  if (!order || order.length === 0) return PIN_TOP_DEFAULTS.filter((id) => !inFolder.has(id))
  if (!defaults.length) return undefined
  const skip = new Set(input.skip ?? [])
  const out: string[] = []
  for (const id of new Set([...order, ...defaults])) {
    if (inFolder.has(id) || skip.has(id)) continue
    if (!PIN_TOP_DEFAULTS.includes(id)) break
    out.push(id)
  }
  return out
}

/** 从 V2 存档原文取收纳夹成员(播种用)。null = 没有存档(没有收纳夹);undefined = 读不出 / 结构不对
 *  (不是对象、folders 不是数组、某个夹的 items 不是字符串数组)= 不知道谁在夹里,不播种。 */
export function folderMembersOfV2(raw: string | null): string[] | undefined {
  if (raw === null) return []
  let v: unknown
  try { v = JSON.parse(raw) } catch { return undefined }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const folders = (v as { folders?: unknown }).folders
  if (!Array.isArray(folders)) return undefined
  const out: string[] = []
  for (const f of folders) {
    const items = f && typeof f === 'object' ? (f as { items?: unknown }).items : undefined
    if (!Array.isArray(items) || !items.every((x) => typeof x === 'string')) return undefined
    out.push(...(items as string[]))
  }
  return out
}

function loadPinnedTop(): string[] {
  return readIdList(PIN_TOP_KEY) ?? [] // 读失败 / 不存在:本次按「无置顶」显示,不写盘
}

function loadExpanded(): boolean {
  try { return localStorage.getItem(EXPANDED_KEY) === '1' } catch { return false }
}
function loadOrder(): string[] {
  try { const v = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] }
}
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
/** 过滤成 Record<string,string>(值非字符串的丢弃)。 */
const strMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (v && typeof v === 'object') for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === 'string') out[k] = val
  return out
}
function loadV2(): V2 {
  try {
    const v = JSON.parse(localStorage.getItem(V2_KEY) || '{}') as Partial<V2>
    return {
      bottomOrder: strs(v.bottomOrder),
      commandItems: strs(v.commandItems),
      commandIcons: strMap(v.commandIcons),
      folders: (Array.isArray(v.folders) ? v.folders : [])
        .filter((f): f is RibbonFolder => !!f && typeof f.id === 'string')
        .map((f) => ({ id: f.id, name: typeof f.name === 'string' ? f.name : '', zone: f.zone === 'bottom' ? 'bottom' : 'top', items: strs(f.items), ...(typeof f.icon === 'string' ? { icon: f.icon } : {}) })),
    }
  } catch { return { bottomOrder: [], folders: [], commandItems: [], commandIcons: {} } }
}

interface RibbonState extends V2 {
  items: RibbonItem[]
  /** 展开 = 图标 + 名称(宽条);折叠 = 纯图标(默认)。 */
  expanded: boolean
  /** 上区图标的用户自定义顺序(item id);未列出的新图标按注册序追加在后。 */
  defaultTopOrder: string[]
  order: string[]
  /** 上区置顶组(item id,按显示序;可含没装的,装回来就进置顶组)。置顶的排在上区最前、不进「+N」、滚轮不动。 */
  pinnedTop: string[]
  /** 置顶键读失败(存档坏了 / 读不出):这次运行里改置顶的入口一律不写盘(setPinnedTop 直接返回),右键不给置顶项。
   *  之后再读到合法数组(别的窗口写了 / 播种时现读)就清掉。 */
  pinReadFailed: boolean
  /** 整组重写置顶(拖拽跨分隔线 / 组内重排)。pinReadFailed 时什么都不做。 */
  setPinnedTop(ids: string[]): void
  /** 右键「置顶」:追加到置顶组末尾。 */
  pinTop(id: string): void
  /** 右键「取消置顶」:出组,排到非置顶组第一格(紧挨分隔线下面,不远跳)。 */
  unpinTop(id: string): void
  /** 中间最多露几个最近使用的 Space(0–5)。 */
  recentCount: number
  setRecentCount(n: number): void
  addRibbonIcon(item: RibbonItem): void
  removeRibbonIcon(id: string): void
  toggleExpanded(): void
  /** 区内顺序整体重写(id 含收纳夹/命令槽位;不含收纳夹成员)。 */
  setZoneOrder(zone: RibbonZone, ids: string[]): void
  addFolder(zone: RibbonZone, name: string): void
  renameFolder(id: string, name: string): void
  /** 更换收纳夹图标(空串 = 回落默认文件夹图标)。 */
  setFolderIcon(id: string, icon: string): void
  /** 覆盖命令项图标(键 = 原始命令 id;空串 = 回落命令自带图标 / Zap)。 */
  setCommandIcon(cmdId: string, icon: string): void
  /** 解散:成员回到收纳夹在顺序数组里的原槽位,收纳夹消失。 */
  removeFolder(id: string): void
  /** 浮层内重排(拖动改成员顺序)。 */
  setFolderItems(id: string, items: string[]): void
  /** 从条上(或另一收纳夹)移入,追加到末尾;调用方保证同区。 */
  moveIntoFolder(folderId: string, itemId: string): void
  /** 仅去 membership;落点位置由随后的 setZoneOrder 决定。 */
  moveOutOfFolder(itemId: string): void
  addCommandItem(cmdId: string): void
  removeCommandItem(cmdId: string): void
}

type Setter = (fn: (s: RibbonState) => Partial<RibbonState>) => void
const persistV2 = (s: Pick<RibbonState, 'bottomOrder' | 'folders' | 'commandItems' | 'commandIcons'>): void => {
  try { localStorage.setItem(V2_KEY, JSON.stringify({ bottomOrder: s.bottomOrder, folders: s.folders, commandItems: s.commandItems, commandIcons: s.commandIcons })) } catch { /* ignore */ }
}
/** set + 持久化 v2 段(所有触碰 bottomOrder/folders/commandItems/commandIcons 的 action 走这里)。 */
const setV2 = (set: Setter) => (fn: (s: RibbonState) => Partial<RibbonState>): void =>
  set((s) => { const patch = fn(s); persistV2({ ...s, ...patch }); return patch })

/** 没摆过顺序时注册序就是显示序:把 item 排到 anchor 后面;anchor 还没注册 → 末尾。 */
function placeAfter(items: RibbonItem[], item: RibbonItem, anchor: string): RibbonItem[] {
  const rest = items.filter((i) => i.id !== item.id)
  const at = rest.findIndex((i) => i.id === anchor)
  return at < 0 ? [...rest, item] : [...rest.slice(0, at + 1), item, ...rest.slice(at + 1)]
}

export const useRibbonStore = create<RibbonState>((set) => {
  const setp = setV2(set)
  return {
    items: [],
    expanded: loadExpanded(),
    defaultTopOrder: [],
    order: loadOrder(),
    pinnedTop: loadPinnedTop(),
    pinReadFailed: readIdList(PIN_TOP_KEY) === undefined,
    setPinnedTop: (ids) => {
      if (useRibbonStore.getState().pinReadFailed) return // 读失败 ≠ 空:不知道盘上有什么,不拿内存里的覆盖它
      const pinnedTop = [...new Set(ids)]
      try { localStorage.setItem(PIN_TOP_KEY, JSON.stringify(pinnedTop)) } catch { /* ignore */ }
      set({ pinnedTop })
    },
    pinTop: (id) => {
      const s = useRibbonStore.getState()
      // 收纳夹不能置顶,夹里的成员也不置顶(不在条上;要置顶先移出收纳夹)
      if (s.pinnedTop.includes(id) || id.startsWith('folder:') || s.folders.some((f) => f.items.includes(id))) return
      s.setPinnedTop([...s.pinnedTop, id])
    },
    unpinTop: (id) => {
      const s = useRibbonStore.getState()
      if (s.pinReadFailed || !s.pinnedTop.includes(id)) return
      const pinnedTop = s.pinnedTop.filter((x) => x !== id)
      // 排到非置顶组的第一格:order 里挪到第一个非置顶 id 之前(置顶的在 order 里的位置不影响显示)。
      // order 为空(没拖过)时只写 [id]:其余照旧按 defaults / 注册序排。
      // 顺序键读失败:内存里那份是当空读进来的,据此写回会覆盖用户的排序 → 只改置顶,不写 order。
      if (readIdList(ORDER_KEY) !== undefined) {
        const base = s.order.filter((x) => x !== id)
        const at = base.findIndex((x) => !pinnedTop.includes(x))
        const order = at < 0 ? [...base, id] : [...base.slice(0, at), id, ...base.slice(at)]
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)) } catch { /* ignore */ }
        set({ order })
      }
      s.setPinnedTop(pinnedTop)
    },
    recentCount: loadRecentCount(),
    setRecentCount: (n) => {
      try { localStorage.setItem(RECENT_COUNT_KEY, String(n)) } catch { /* private mode */ }
      set({ recentCount: loadRecentCount() }) // 读回来 = 夹过边界的值;存不进去(隐私模式)就留着原样
    },
    ...loadV2(),
    addRibbonIcon: (item) =>
      set((s) => {
        if (!item.after) return { items: [...s.items.filter((i) => i.id !== item.id), item] }
        const items = placeAfter(s.items, item, item.after)
        // 上区用户拖过(order 非空)时,新图标排位看 order:没收过它、也不在收纳夹里才插进去。其余顺序一字不动。
        const known = s.order.includes(item.id) || s.folders.some((f) => f.items.includes(item.id))
        const at = s.order.indexOf(item.after)
        if (item.side === 'bottom' || known || at < 0) return { items }
        const order = [...s.order.slice(0, at + 1), item.id, ...s.order.slice(at + 1)]
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)) } catch { /* ignore */ }
        return { items, order }
      }),
    // 删除图标(如删用户 Space):同时清持久顺序 + 收纳夹成员,否则留幽灵(夹计数虚高、同 id 重建会诈尸回夹)。
    removeRibbonIcon: (id) => setp((s) => {
      const order = s.order.filter((x) => x !== id)
      try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)) } catch { /* ignore */ }
      return {
        items: s.items.filter((i) => i.id !== id),
        order,
        bottomOrder: s.bottomOrder.filter((x) => x !== id),
        folders: s.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== id) })),
      }
    }),
    toggleExpanded: () => set((s) => {
      const expanded = !s.expanded
      try { localStorage.setItem(EXPANDED_KEY, expanded ? '1' : '0') } catch { /* ignore */ }
      return { expanded }
    }),
    setZoneOrder: (zone, ids) => {
      if (zone === 'top') {
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)) } catch { /* ignore */ }
        set({ order: ids })
      } else setp(() => ({ bottomOrder: ids }))
    },
    addFolder: (zone, name) => setp((s) => {
      const id = `folder:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
      const folders = [...s.folders, { id, name, zone, items: [] }]
      // 收纳夹也要进顺序数组(否则永远追加在未列出项之后);上区顺序另存旧键
      const ids = [...(zone === 'top' ? s.order : s.bottomOrder), id]
      if (zone === 'top') { try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)) } catch { /* ignore */ } }
      return zone === 'top' ? { folders, order: ids } : { folders, bottomOrder: ids }
    }),
    renameFolder: (id, name) => setp((s) => ({ folders: s.folders.map((f) => (f.id === id ? { ...f, name } : f)) })),
    setFolderIcon: (id, icon) => setp((s) => ({ folders: s.folders.map((f) => (f.id === id ? { ...f, icon: icon || undefined } : f)) })),
    setCommandIcon: (cmdId, icon) => setp((s) => {
      const commandIcons = { ...s.commandIcons }
      if (icon) commandIcons[cmdId] = icon
      else delete commandIcons[cmdId]
      return { commandIcons }
    }),
    removeFolder: (id) => setp((s) => {
      const f = s.folders.find((x) => x.id === id)
      if (!f) return {}
      const cur = f.zone === 'top' ? s.order : s.bottomOrder
      const at = cur.indexOf(id)
      const ids = at >= 0 ? [...cur.slice(0, at), ...f.items, ...cur.slice(at + 1)] : [...cur, ...f.items]
      if (f.zone === 'top') { try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)) } catch { /* ignore */ } }
      const folders = s.folders.filter((x) => x.id !== id)
      return f.zone === 'top' ? { folders, order: ids } : { folders, bottomOrder: ids }
    }),
    setFolderItems: (id, items) => setp((s) => ({ folders: s.folders.map((f) => (f.id === id ? { ...f, items } : f)) })),
    moveIntoFolder: (folderId, itemId) => {
      // 不变量:收纳夹成员不置顶。界面上置顶的拖不进收纳夹;万一进了(别的入口),这里先把它摘出置顶组
      const { pinnedTop: pins, pinReadFailed } = useRibbonStore.getState()
      if (pins.includes(itemId)) {
        if (pinReadFailed) return // 置顶键读失败:摘不了置顶(不写盘),也就不收进夹,免得破不变量
        useRibbonStore.getState().setPinnedTop(pins.filter((x) => x !== itemId))
      }
      setp((s) => ({
        folders: s.folders.map((f) =>
          f.id === folderId ? { ...f, items: [...f.items.filter((x) => x !== itemId), itemId] } : { ...f, items: f.items.filter((x) => x !== itemId) }),
      }))
    },
    moveOutOfFolder: (itemId) => setp((s) => ({ folders: s.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== itemId) })) })),
    addCommandItem: (cmdId) => setp((s) => (s.commandItems.includes(cmdId) ? {} : {
      commandItems: [...s.commandItems, cmdId],
      bottomOrder: [...s.bottomOrder, `cmd:${cmdId}`],
    })),
    removeCommandItem: (cmdId) => setp((s) => {
      const commandIcons = { ...s.commandIcons }
      delete commandIcons[cmdId] // 移除命令项 → 一并清其图标覆盖(否则留孤儿键)
      return {
        commandItems: s.commandItems.filter((x) => x !== cmdId),
        commandIcons,
        bottomOrder: s.bottomOrder.filter((x) => x !== `cmd:${cmdId}`),
        folders: s.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== `cmd:${cmdId}`) })),
      }
    }),
  }
})

// 设置开在另一扇窗(设置浮窗)里:那边改了个数,这边靠 storage 事件跟上(同一扇窗里改的走 setRecentCount)。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => { if (e.key === RECENT_COUNT_KEY) useRibbonStore.setState({ recentCount: loadRecentCount() }) })
  // 置顶在别的窗口改了(或播种了):读到合法数组就跟上;读失败 = 不知道,置标记,本窗口不再写它。键被删(null)不动。
  window.addEventListener('storage', (e) => { if (e.key === PIN_TOP_KEY) syncPinnedTopFromDisk() })
}

/** 现读置顶键同步进内存:数组 → 收下并清读失败标记;读失败 → 置标记;键不存在 → 不动。 */
export function syncPinnedTopFromDisk(): void {
  const v = readIdList(PIN_TOP_KEY)
  if (v === undefined) useRibbonStore.setState({ pinReadFailed: true })
  else if (v) useRibbonStore.setState({ pinnedTop: v, pinReadFailed: false })
}

/** 缺省置顶只播种一次(见 seedPinnedTop)。每次都现读盘:别的窗口先播种 / 用户已改过的,这里读到键就收下、不再种。
 *  Ribbon 与手机「应用」页都调;算法只看持久数据,谁先调、调几次结果都一样。 */
export function ensurePinnedTopSeed(): void {
  const s = useRibbonStore.getState()
  const pinned = readIdList(PIN_TOP_KEY)
  if (pinned) { if (pinned.join('\n') !== s.pinnedTop.join('\n') || s.pinReadFailed) useRibbonStore.setState({ pinnedTop: pinned, pinReadFailed: false }); return }
  if (pinned === undefined) { if (!s.pinReadFailed) useRibbonStore.setState({ pinReadFailed: true }); return }
  // 收纳夹成员从刚读的存档原文取(不用内存:loadV2 把坏存档当空);读不出 / 结构不对 = 不知道谁在夹里,这次不播种
  let v2: string | null
  try { v2 = localStorage.getItem(V2_KEY) } catch { return }
  const folderMembers = folderMembersOfV2(v2)
  if (!folderMembers) return
  const skip = s.items.filter((i) => i.side === 'home').map((i) => i.id) // 主位槽里那个不在上区、不占格
  const ids = seedPinnedTop({ pinned, order: readIdList(ORDER_KEY), defaults: s.defaultTopOrder, folderMembers, skip })
  if (ids) s.setPinnedTop(ids)
}

export const addRibbonIcon = (item: RibbonItem): void => useRibbonStore.getState().addRibbonIcon(item)
export const removeRibbonIcon = (id: string): void => useRibbonStore.getState().removeRibbonIcon(id)

/** 带 dot 的那几项里此刻亮着的 id(一处订阅;桌面 Ribbon 的图标 /「…」/ 收纳夹,手机单列壳的「⋯」与其中的行共用)。 */
export function useDotted(items: readonly RibbonItem[]): Set<string> {
  // 按 items 本身重订阅:同 id 的项换了 dot 来源(重注册)也要跟着换,别只看 id 序列(Codex 评审)
  const withDot = useMemo(() => items.filter((i) => i.dot), [items])
  const subscribe = useCallback((cb: () => void) => { const offs = withDot.map((i) => i.dot!.subscribe(cb)); return () => { for (const off of offs) off() } }, [withDot])
  const key = useSyncExternalStore(subscribe, () => withDot.filter((i) => i.dot!.get()).map((i) => i.id).join('\n'))
  return useMemo(() => new Set(key ? key.split('\n') : []), [key])
}

/** 按用户保存的顺序排 id;未列出的按出现序追加在末尾。 */
export function rankIds(ids: string[], order: string[]): string[] {
  const rank = new Map(order.map((id, i) => [id, i] as const))
  return ids
    .map((id, i) => ({ id, k: rank.has(id) ? rank.get(id)! : order.length + i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.id)
}

/** 区内重排的基准序:持久顺序 ∪ 可见项(持久优先)。
 *  关键:保留持久序里「当前不可见」的 id —— 用户 Space 异步注册,拖动早发生时不能把它们从存档里抹掉(否则位置丢失)。 */
export function unionOrder(persisted: string[], visible: string[]): string[] {
  const base = [...persisted]
  for (const id of visible) if (!base.includes(id)) base.push(id)
  return base
}
/** unionOrder 再摘掉 movedId(「先摘再插」的调用方用)。 */
export function reorderBase(persisted: string[], visible: string[], movedId: string): string[] {
  return unionOrder(persisted, visible).filter((id) => id !== movedId)
}

/** 上区:置顶的按 pinnedTop 的顺序排最前,其余保持 ranked 的次序。pins = 排在最前的置顶个数(只算此刻在列表里的;
 *  没装的、主位槽里的、收纳夹本身都不算)。⌘1…⌘9、条上的快捷键提示、「+N」浮层都按这同一份顺序。 */
export function pinFirst(ranked: string[], pinnedTop: readonly string[]): { ids: string[]; pins: number } {
  const have = new Set(ranked)
  const pins = [...new Set(pinnedTop)].filter((id) => have.has(id) && !id.startsWith('folder:'))
  const set = new Set(pins)
  return { ids: [...pins, ...ranked.filter((id) => !set.has(id))], pins: pins.length }
}

/** 上区拖拽落点对置顶组的影响(拖过分隔线 = 置顶 / 取消置顶,落在哪就是哪)。
 *  落点规则同条上的 moveTo:顶掉 targetId 当下占的那格。target 是置顶的 = 落进置顶组(组内重排 / 新置顶);
 *  target 不是置顶的或为 null(区末尾 /「+N」)= 落在置顶组外(原本置顶的就取消)。
 *  返回新的 pinnedTop;null = 拒收(收纳夹不能置顶)。pinnedTop 里没装的 id 原样留着、相对次序不变。 */
export function pinnedAfterDrop(pinnedTop: string[], visiblePins: readonly string[], movedId: string, targetId: string | null): string[] | null {
  if (targetId !== null && visiblePins.includes(targetId)) {
    if (movedId.startsWith('folder:')) return null
    return moveTo(pinnedTop, movedId, pinnedTop.indexOf(targetId))
  }
  return pinnedTop.includes(movedId) ? pinnedTop.filter((x) => x !== movedId) : pinnedTop
}
/** 置顶的拖到线下:它在条上本在所有非置顶项之上,往下拖 = 落在目标之下(同 moveTo 下移的语义);target null = 区末尾。
 *  不能直接 moveTo(full, …):它在持久顺序里的旧位置可能排在目标后面,那样会落到目标之上,和让位预览对不上。 */
export function orderAfterUnpin(full: string[], movedId: string, targetId: string | null): string[] {
  const base = full.filter((x) => x !== movedId)
  const ti = targetId === null ? -1 : base.indexOf(targetId)
  base.splice(ti < 0 ? base.length : ti + 1, 0, movedId)
  return base
}

/** 竖排等高槽位的落点判定:指针 y → 槽下标。
 *  几何全是视口 px(rect 系,与 clientY 同坐标系;offsetTop 那套是未缩放局部 px,body zoom 下会算歪)。
 *  grabDy = 抓取点到被拖项顶边的距离 → 拿「被拖项自己的虚拟顶边」四舍五入到最近的槽:上下对称、
 *  过半槽才换位,且槽间隙里照样有确定落点(旧的「命中哪个子元素」判法在 4px 间隙里直接丢落点)。 */
export function slotIndexAt(clientY: number, count: number, g: { top: number; pitch: number; grabDy: number; sepAt?: number; sepPx?: number }): number {
  if (count < 2 || !g.pitch) return 0
  const y = clientY - g.grabDy - g.top
  // 置顶组与其余之间有一条分隔线(sepAt = 线下第一格的下标,sepPx = 线多占的视口 px):过了两格中点才算到线下,再扣掉线高
  if (g.sepAt && g.sepPx) {
    if (y > (g.sepAt - 0.5) * g.pitch + g.sepPx / 2) return Math.max(0, Math.min(count - 1, Math.max(g.sepAt, Math.round((y - g.sepPx) / g.pitch))))
    return Math.max(0, Math.min(count - 1, g.sepAt - 1, Math.round(y / g.pitch)))
  }
  return Math.max(0, Math.min(count - 1, Math.round(y / g.pitch)))
}

/** 拖拽重排:把 movedId 挪到下标 to —— 即「顶掉」原本占着 to 的那个,其余顺次让位(iOS 桌面图标那套)。
 *  to 是 list(含 movedId)里的下标;movedId 不在 list 时退化成「插到 to 之前」。越界自动夹取。
 *  注意别写成「插到目标之前」:下移一格会变成空操作 = 用户报的「落点显示了但松手没动」。 */
export function moveTo(list: string[], movedId: string, to: number): string[] {
  const out = list.filter((x) => x !== movedId)
  out.splice(Math.max(0, Math.min(to, out.length)), 0, movedId)
  return out
}

/** feature 层注入的 ribbon 动作(引擎不 import feature 代码):
 *  - newSpace: 「新建 Space」入口(缺省 = 菜单不显示该项;Tangu Web 无落盘能力不注入)。
 *  - prompt: 文本输入(桌面注入 askString;缺省回落 window.prompt,Electron 下 prompt 是坏的)。
 *  - notify: 一次性提示 + 可选动作钮(桌面注入右上角通知)。
 *  - editable: false = 不给增改入口(两个 ＋ 与区 / 空白右键菜单都不出);缺省可编辑。 */
export interface RibbonActions {
  editable?: boolean
  newSpace?: () => void
  prompt?: (title: string, initial?: string) => Promise<string | null>
  /** 引擎的一次性提示(可带一个动作钮),如「已恢复本 Space 默认布局 · 撤销」。缺省 = 不提示
   *  (动作照样生效,只是没有撤销入口)。桌面注入宿主通知系统。
   *  可返回一个收回函数:动作失效时(如撤销快照已作废)引擎用它把提示连同按钮撤掉。 */
  notify?: (text: string, action?: { label: string; run(): void }) => (() => void) | void
}
export const ribbonActions: RibbonActions = {}
/** 宿主是否给了增改入口(editable: false = 只读条,如委托管理员)。对象菜单里改 Ribbon 的项(置顶…)也看它。 */
export const isRibbonEditable = (): boolean => ribbonActions.editable !== false
export const setRibbonActions = (a: RibbonActions): void => { Object.assign(ribbonActions, a) }
