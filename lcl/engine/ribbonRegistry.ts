/** Ribbon 注册表(≈ Obsidian addRibbonIcon)。zustand store,Ribbon 组件订阅。
 *  另承载 ribbon 自身的展开态 + 两区(上=Spaces / 下=命令)用户自定义顺序 + 收纳夹 +
 *  用户钉进命令区的命令(均持久化 localStorage)。 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import type { RibbonItem } from './types'

const EXPANDED_KEY = 'forsion_tangu_ribbon_expanded'
const ORDER_KEY = 'forsion_tangu_ribbon_order' // 迁移前的上区顺序,只作输入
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
// 升级后只读写这一份快照。旧窗口迟到的 V2 或置顶写入不再影响它。
const SNAPSHOT_KEY = 'forsion_tangu_ribbon_v3'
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

/** 迁移时把四个默认 Space 统一排在前面,原有额外置顶项保留相对顺序。 */
export function seedPinnedTop(pinned: readonly string[]): string[] {
  return [...new Set([...PIN_TOP_DEFAULTS, ...pinned])]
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
/** 置顶数组是 Space 归属的依据。跨窗口旧 V2 即使暂时含同一个 id,也不能让它从置顶组消失。 */
function withoutPinnedMembers(folders: RibbonFolder[], pinned: readonly string[]): RibbonFolder[] {
  const pins = new Set(pinned)
  return folders.map((folder) => {
    const items = folder.items.filter((id) => !pins.has(id))
    return items.length === folder.items.length ? folder : { ...folder, items }
  })
}

type Snapshot = V2 & { pinnedTop: string[]; seeded: boolean; order?: string[]; orderPending?: boolean }
type PendingDelete = { id: string; slug: string }
type Disk = { raw: string | null; seq: number; data: Snapshot; legacy: boolean; pending?: PendingDelete }

function withoutSpace(data: Snapshot, id: string): Snapshot {
  return {
    ...data,
    pinnedTop: data.pinnedTop.filter((x) => x !== id),
    ...(data.order ? { order: data.order.filter((x) => x !== id) } : {}),
    bottomOrder: data.bottomOrder.filter((x) => x !== id),
    folders: data.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== id) })),
  }
}

function readRibbon(): Disk | undefined {
  try {
    const current = localStorage.getItem(SNAPSHOT_KEY)
    const legacy = current === null
    const raw = current ?? localStorage.getItem(V2_KEY)
    if (folderMembersOfV2(raw) === undefined) return undefined
    const v = JSON.parse(raw ?? '{"folders":[]}') as Snapshot
    const value = (v as Snapshot & { ribbonWriteSeq?: number }).ribbonWriteSeq
    const seq = legacy || value === undefined ? 0 : value
    if (!Number.isSafeInteger(seq) || seq < 0) return undefined
    const pending = legacy ? undefined : (v as Snapshot & { pendingDelete?: PendingDelete }).pendingDelete
    if (pending !== undefined && (!pending || typeof pending.id !== 'string' || !pending.id.startsWith('space:') ||
      typeof pending.slug !== 'string' || !pending.slug)) return undefined
    const pins = legacy ? readIdList(PIN_TOP_KEY) : v.pinnedTop
    if (pins === undefined || (!legacy && (typeof v.seeded !== 'boolean' || pins === null))) return undefined
    const pinnedTop = pins ?? []
    if (!Array.isArray(pinnedTop) || pinnedTop.some((id) => typeof id !== 'string')) return undefined
    if (v.folders.some((f) => typeof f.id !== 'string' ||
      ((!legacy || f.name !== undefined) && typeof f.name !== 'string') ||
      ((!legacy || f.zone !== undefined) && f.zone !== 'top' && f.zone !== 'bottom') ||
      (f.icon !== undefined && typeof f.icon !== 'string'))) return undefined
    if (!legacy && v.orderPending !== undefined && typeof v.orderPending !== 'boolean') return undefined
    const order = legacy ? readIdList(ORDER_KEY) : v.orderPending ? undefined : v.order ?? []
    const orderPending = order === undefined
    if (!legacy && v.order !== undefined && !Array.isArray(v.order)) return undefined
    for (const list of [order ?? undefined, v.bottomOrder, v.commandItems]) {
      if (list !== undefined && (!Array.isArray(list) || list.some((id) => typeof id !== 'string'))) return undefined
    }
    if (v.commandIcons !== undefined && (!v.commandIcons || typeof v.commandIcons !== 'object' ||
      Array.isArray(v.commandIcons) || Object.values(v.commandIcons).some((icon) => typeof icon !== 'string'))) return undefined
    return { raw, seq, legacy, pending, data: {
      pinnedTop, seeded: !legacy && v.seeded, ...(orderPending ? { orderPending: true } : order ? { order } : {}),
      bottomOrder: strs(v.bottomOrder),
      commandItems: strs(v.commandItems),
      commandIcons: strMap(v.commandIcons),
      folders: withoutPinnedMembers(v.folders.map((f) => ({
        ...f, name: typeof f.name === 'string' ? f.name : '', zone: f.zone === 'bottom' ? 'bottom' : 'top',
      })), pinnedTop),
    } }
  } catch { return undefined }
}

/** 上下区排序、置顶、收纳夹和完成状态一次提交。写入失败不发布新状态。 */
function commitRibbon(disk: Disk, data: Snapshot, pendingDelete?: PendingDelete): boolean {
  try {
    if (disk.seq >= Number.MAX_SAFE_INTEGER || localStorage.getItem(SNAPSHOT_KEY) !== (disk.legacy ? null : disk.raw)) return false
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...JSON.parse(disk.raw ?? '{}'), ...data, orderPending: data.orderPending, pendingDelete, ribbonWriteSeq: disk.seq + 1 }))
    return true
  } catch { return false }
}

interface RibbonState extends V2 {
  items: RibbonItem[]
  /** 展开 = 图标 + 名称(宽条);折叠 = 纯图标(默认)。 */
  expanded: boolean
  /** 上区图标的用户自定义顺序(item id);未列出的新图标按注册序追加在后。 */
  defaultTopOrder: string[]
  order: string[]
  /** 上区置顶组(item id,按显示序;可含没装的,装回来就进置顶组)。置顶的排在上区最前,整区一起滚动。 */
  pinnedTop: string[]
  /** 读档、申请写锁或迁移失败后暂停编辑。同步有效配置或成功迁移后恢复,待迁移时必须先完成迁移。 */
  pinReadFailed: boolean
  migrationPending: boolean
  /** 整组重写置顶(拖拽跨分隔线 / 组内重排)。pinReadFailed 时什么都不做。 */
  setPinnedTop(ids: string[], order?: string[]): void
  /** 右键「置顶」:追加到置顶组末尾。 */
  pinTop(id: string): void
  /** 右键「取消置顶」:出组,排到非置顶组第一格(紧挨分隔线下面,不远跳)。 */
  unpinTop(id: string): void
  /** 先记录删除意图和完整原档。记录失败不删目录,未完成的记录由桌面启动时核对。 */
  deleteWithRibbonCleanup(id: string, slug: string, remove: () => Promise<void>): Promise<boolean>
  /** 中间最多露几个最近使用的 Space(0–5)。 */
  recentCount: number
  setRecentCount(n: number): void
  addRibbonIcon(item: RibbonItem): void
  removeRibbonIcon(id: string): void
  toggleExpanded(): void
  /** 区内顺序整体重写(id 含收纳夹/命令槽位;不含收纳夹成员)。 */
  setZoneOrder(zone: RibbonZone, ids: string[], moved?: string): void
  addFolder(zone: RibbonZone, name: string): void
  renameFolder(id: string, name: string): void
  /** 更换收纳夹图标(空串 = 回落默认文件夹图标)。 */
  setFolderIcon(id: string, icon: string): void
  /** 覆盖命令项图标(键 = 原始命令 id;空串 = 回落命令自带图标 / Zap)。 */
  setCommandIcon(cmdId: string, icon: string): void
  /** 解散:成员回到收纳夹在顺序数组里的原槽位,收纳夹消失。 */
  removeFolder(id: string): void
  /** 夹内拖动只提交被拖项和目标位置,锁内按最新成员重排。 */
  reorderFolderItem(folderId: string, itemId: string, at?: number): void
  /** 替换完整成员表。夹内拖动使用 reorderFolderItem。 */
  setFolderItems(id: string, items: string[]): void
  /** 同区移入,默认追加到末尾。可传移入后的区顺序和夹内落点。 */
  moveIntoFolder(folderId: string, itemId: string, order?: string[], at?: number): void
  /** 移出收纳夹。传入落点顺序时,成员变更提交成功后才更新上区顺序。 */
  moveOutOfFolder(itemId: string, order?: string[]): void
  addCommandItem(cmdId: string): void
  removeCommandItem(cmdId: string): void
}

type Setter = (fn: (s: RibbonState) => Partial<RibbonState>) => void

// Chromium 先交接 Web Lock,另一窗口的 localStorage 缓存可能还没收到刚才的写入。
// 临时锁只公布序号。通知用来唤醒等待者,是否可写以本窗口重新读到的快照为准。
const RECEIPT = SNAPSHOT_KEY + ':written:'
class RibbonUnavailable extends Error {}
class RibbonNotVisible extends RibbonUnavailable {}
// 写窗口退出时锁也随之消失。本窗口已经见过的序号仍约束重试,直到读到它或用户清空、还原旧档。
const waitingFor = new WeakMap<LockManager, { expected: number; seen: number; legacy: boolean }>()

async function visibleSequence(locks: LockManager): Promise<number> {
  let expected = 0
  const { held } = await locks.query().catch(() => { throw new RibbonUnavailable() })
  for (const { name } of held ?? []) {
    if (!name?.startsWith(RECEIPT)) continue
    const seq = Number(name.slice(RECEIPT.length))
    if (Number.isSafeInteger(seq)) expected = Math.max(expected, seq)
  }
  return new Promise((resolve, reject) => {
    const finish = (result: number | Error): void => {
      window.removeEventListener('storage', check)
      clearTimeout(timeout)
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    const check = (): void => {
      const disk = readRibbon()
      if (!disk) { finish(new RibbonUnavailable()); return }
      const prior = waitingFor.get(locks)
      if (prior && disk.seq >= prior.seen && (!disk.legacy || prior.legacy)) expected = Math.max(expected, prior.expected)
      if (disk.seq < expected) {
        waitingFor.set(locks, { expected, seen: disk.seq, legacy: disk.legacy })
        return
      }
      waitingFor.delete(locks)
      finish(disk.seq)
    }
    const timeout = setTimeout(() => finish(new RibbonNotVisible()), 2000)
    window.addEventListener('storage', check)
    check()
  })
}

type ReleaseReceipt = () => Promise<void>
let releasePrevious: ReleaseReceipt | undefined

function reserveReceipt(locks: LockManager, seq: number): Promise<ReleaseReceipt> {
  return new Promise((resolve, reject) => {
    const held: Promise<void> = locks.request(RECEIPT + seq, { ifAvailable: true }, (lock) => {
      if (!lock) throw new RibbonNotVisible()
      return new Promise<void>((release) => resolve(() => { release(); return held }))
    }).catch(error => reject(error instanceof RibbonNotVisible ? error : new RibbonUnavailable()))
  })
}

type RibbonWrite<T> = (commit: typeof commitRibbon) => T | Promise<T>

/** 同一把主锁覆盖读取、修改和写入。删目录要先存意图再存结果,迁移还可能补一次排序。
 * 在任何写入之前预留相应的序号,失败时不碰原档。只保留最后成功提交的短期标记。 */
async function withRibbonLock<T>(write: RibbonWrite<T>, capacity = 1): Promise<T> {
  const locks = typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.locks
  if (!locks) return write(commitRibbon)
  return locks.request(SNAPSHOT_KEY, async () => {
    const start = await visibleSequence(locks)
    if (!Number.isSafeInteger(start + capacity)) throw new RibbonUnavailable()
    const releases: ReleaseReceipt[] = []
    let written = 0
    try {
      for (let i = 1; i <= capacity; i++) releases.push(await reserveReceipt(locks, start + i))
      return await write((disk, data, pendingDelete) => {
        if (written >= capacity || disk.seq !== start + written || !commitRibbon(disk, data, pendingDelete)) return false
        written++
        return true
      })
    } finally {
      if (written) {
        if (releasePrevious) void releasePrevious()
        releasePrevious = releases.splice(written - 1, 1)[0]
        setTimeout(releasePrevious, 5000)
      }
      await Promise.all(releases.map((release) => release()))
    }
  })
}

async function writeLocked(write: RibbonWrite<void>, migration = false): Promise<void> {
  try {
    await withRibbonLock(write, migration ? 3 : 1)
  } catch (error) {
    if (error instanceof RibbonNotVisible && !migration) return
    useRibbonStore.setState({ pinReadFailed: true, ...(migration ? { migrationPending: true } : {}) })
  }
}

function zonePatch(zone: RibbonZone, ids?: string[]): Partial<RibbonState> {
  if (!ids) return {}
  return zone === 'top' ? { order: ids } : { bottomOrder: ids }
}

/** 另一窗口在排队期间改过顺序时,只把本次移动的项放到目标附近。
 * 其他项按锁内读到的次序保留,不写回旧列表里已移走的项。 */
function movedOrder(latest: string[], previous: string[], requested: string[], moved: string): string[] {
  if (JSON.stringify(latest) === JSON.stringify(previous)) return requested
  const rest = latest.filter((id) => id !== moved)
  const at = requested.indexOf(moved)
  if (at < 0) return rest
  const after = requested.slice(at + 1).find((id) => rest.includes(id))
  return moveTo(rest, moved, after === undefined ? rest.length : rest.indexOf(after))
}

const zoneOrder = (s: RibbonState, zone: RibbonZone): string[] => zone === 'top' ? s.order : s.bottomOrder

const editRibbon = (set: Setter) => (fn: (s: RibbonState) => Partial<RibbonState>): Promise<void> =>
  writeLocked((commit) => set((s) => {
    if (typeof window === 'undefined') return fn(s)
    const disk = readRibbon()
    if (!disk || disk.pending || s.pinReadFailed) return { pinReadFailed: true }
    const base = { ...s, ...(disk.legacy && disk.raw === null && readIdList(PIN_TOP_KEY) === null ? {} : disk.data),
      order: disk.data.order ?? s.order }
    const patch = fn(base)
    if (!Object.keys(patch).length) return base
    // 旧排序不可读时仍可调整置顶,但不能用暂时显示的空顺序替代它。
    if (patch.order && disk.data.orderPending) {
      if (!patch.pinnedTop || patch.folders) return base
      delete patch.order
    }
    const next = { ...base, ...patch }
    // 旧菜单或拖动闭包可能把刚收进夹的另一项当作顶层槽位。
    const members = new Set(next.folders.flatMap((f) => f.items))
    const order = patch.order ? patch.order.filter((id) => !members.has(id))
      : disk.data.orderPending ? undefined : base.order
    const data: Snapshot = {
      seeded: disk.data.seeded, orderPending: disk.data.orderPending, pinnedTop: next.pinnedTop, ...(order ? { order } : {}),
      bottomOrder: patch.bottomOrder ? patch.bottomOrder.filter((id) => !members.has(id)) : next.bottomOrder, folders: withoutPinnedMembers(next.folders, next.pinnedTop),
      commandItems: next.commandItems, commandIcons: next.commandIcons,
    }
    if (!commit(disk, data)) return readRibbon()?.data ?? { pinReadFailed: true }
    return { ...base, ...patch, ...data, order: data.order ?? base.order }
  }))

/** 没摆过顺序时注册序就是显示序:把 item 排到 anchor 后面;anchor 还没注册 → 末尾。 */
function placeAfter(items: RibbonItem[], item: RibbonItem, anchor: string): RibbonItem[] {
  const rest = items.filter((i) => i.id !== item.id)
  const at = rest.findIndex((i) => i.id === anchor)
  return at < 0 ? [...rest, item] : [...rest.slice(0, at + 1), item, ...rest.slice(at + 1)]
}

export const useRibbonStore = create<RibbonState>((set) => {
  const setp = editRibbon(set)
  const initial = readRibbon()
  return {
    items: [],
    expanded: loadExpanded(),
    defaultTopOrder: [],
    order: initial?.legacy ? loadOrder() : [],
    bottomOrder: [], folders: [], commandItems: [], commandIcons: {}, pinnedTop: [],
    ...initial?.data,
    migrationPending: false,
    pinReadFailed: !!initial?.pending || (!initial && typeof window !== 'undefined'),
    setPinnedTop: (ids, order) => {
      const previous = useRibbonStore.getState()
      return setp((s) => {
        if (JSON.stringify(s.pinnedTop) !== JSON.stringify(previous.pinnedTop)) return {}
        const moved = previous.pinnedTop.find((id) => !ids.includes(id))
        return { pinnedTop: [...new Set(ids)], ...(order && moved ? { order: movedOrder(s.order, previous.order, order, moved) } : {}) }
      })
    },
    pinTop: (id) => setp((s) => {
      if (s.pinnedTop.includes(id) || id.startsWith('folder:') || s.folders.some((f) => f.items.includes(id))) return {}
      return { pinnedTop: [...s.pinnedTop, id] }
    }),
    deleteWithRibbonCleanup: (id, slug, remove) => withRibbonLock(async (commit) => {
      const disk = readRibbon()
      const state = useRibbonStore.getState()
      if (!disk || disk.seq > Number.MAX_SAFE_INTEGER - 2 || disk.pending || disk.data.orderPending || state.migrationPending) return false
      const original = disk.legacy && readIdList(PIN_TOP_KEY) === null ? { ...disk.data, pinnedTop: state.pinnedTop } : disk.data
      // 写入意图时保留原始排序、置顶与成员。目录操作或其后保存中断都能按目录是否存在恢复。
      if (!commit(disk, original, { id, slug })) return false
      const staged = readRibbon()
      if (staged?.pending?.id !== id || staged.pending.slug !== slug) return false
      let removed = false
      try {
        await remove()
        removed = true
      } finally {
        const data = removed ? withoutSpace(original, id) : original
        const committed = commit(staged, data)
        set({ ...(committed ? data : original), pinReadFailed: !committed })
        if (!committed && checkSpaceDirectory) void ensurePinnedTopSeed()
      }
      return true
    }, 2).catch(error => {
      if (error instanceof RibbonUnavailable) return false
      throw error
    }),
    unpinTop: (id) => setp((s) => {
      if (!s.pinnedTop.includes(id)) return {}
      const pinnedTop = s.pinnedTop.filter((x) => x !== id)
      const base = s.order.filter((x) => x !== id)
      const at = base.findIndex((x) => !pinnedTop.includes(x))
      const order = at < 0 ? [...base, id] : [...base.slice(0, at), id, ...base.slice(at)]
      return { pinnedTop, order }
    }),
    recentCount: loadRecentCount(),
    setRecentCount: (n) => {
      try { localStorage.setItem(RECENT_COUNT_KEY, String(n)) } catch { /* private mode */ }
      set({ recentCount: loadRecentCount() }) // 读回来 = 夹过边界的值;存不进去(隐私模式)就留着原样
    },
    addRibbonIcon: (item) => {
      const anchor = item.after
      set((s) => ({ items: anchor ? placeAfter(s.items, item, anchor) : [...s.items.filter((i) => i.id !== item.id), item] }))
      if (!anchor || item.side === 'bottom') return
      // 排位在锁内现读,避免插件延迟注册把刚提交的用户排序覆盖掉。
      void setp((s) => {
        const at = s.order.indexOf(anchor)
        if (at < 0 || s.order.includes(item.id) || s.folders.some((f) => f.items.includes(item.id))) return {}
        return { order: [...s.order.slice(0, at + 1), item.id, ...s.order.slice(at + 1)] }
      })
    },
    // 删除图标(如删用户 Space):同时清持久顺序 + 收纳夹成员,否则留幽灵(夹计数虚高、同 id 重建会诈尸回夹)。
    removeRibbonIcon: (id) => {
      // 即使存档不可写,卸载的图标也必须从当前窗口注销。
      set((s) => ({ items: s.items.filter((i) => i.id !== id) }))
      setp((s) => {
        const order = s.order.filter((x) => x !== id)
        return {
          order,
          bottomOrder: s.bottomOrder.filter((x) => x !== id),
          folders: s.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== id) })),
        }
      })
    },
    toggleExpanded: () => set((s) => {
      const expanded = !s.expanded
      try { localStorage.setItem(EXPANDED_KEY, expanded ? '1' : '0') } catch { /* ignore */ }
      return { expanded }
    }),
    setZoneOrder: (zone, ids, moved) => {
      const previous = zoneOrder(useRibbonStore.getState(), zone)
      return setp((s) => {
        const latest = zoneOrder(s, zone)
        if (moved) return zonePatch(zone, movedOrder(latest, previous, ids, moved))
        if (JSON.stringify(previous) !== JSON.stringify(latest)) return {}
        return zonePatch(zone, ids)
      })
    },
    addFolder: (zone, name) => setp((s) => {
      const id = `folder:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
      const folders = [...s.folders, { id, name, zone, items: [] }]
      // 收纳夹也要进顺序数组,否则永远追加在未列出项之后。
      const ids = [...(zone === 'top' ? s.order : s.bottomOrder), id]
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
      const folders = s.folders.filter((x) => x.id !== id)
      return f.zone === 'top' ? { folders, order: ids } : { folders, bottomOrder: ids }
    }),
    reorderFolderItem: (folderId, itemId, at) => setp((s) => {
      const folder = s.folders.find((f) => f.id === folderId)
      if (!folder?.items.includes(itemId)) return {}
      const items = moveTo(folder.items, itemId, at ?? folder.items.length)
      return { folders: s.folders.map((f) => f === folder ? { ...f, items } : f) }
    }),
    setFolderItems: (id, items) => {
      const previous = useRibbonStore.getState().folders.find((f) => f.id === id)?.items
      return setp((s) => {
        const current = s.folders.find((f) => f.id === id)
        if (!current || JSON.stringify(current.items) !== JSON.stringify(previous)) return {}
        return { folders: s.folders.map((f) => f.id === id ? { ...f, items } : f) }
      })
    },
    moveIntoFolder: (folderId, itemId, order, at) => {
      const previous = useRibbonStore.getState()
      const wasPinned = previous.pinnedTop.includes(itemId)
      const source = previous.folders.find((f) => f.items.includes(itemId))?.id
      return setp((s) => {
        const target = s.folders.find((f) => f.id === folderId)
        if (!target || wasPinned !== s.pinnedTop.includes(itemId)) return {}
        if (source !== s.folders.find((f) => f.items.includes(itemId))?.id) return {}
        return {
          ...zonePatch(target.zone, order && movedOrder(zoneOrder(s, target.zone), zoneOrder(previous, target.zone), order, itemId)),
          pinnedTop: s.pinnedTop.filter((x) => x !== itemId),
          folders: s.folders.map((f) => ({ ...f, items: f.id === folderId
            ? moveTo(f.items, itemId, at ?? f.items.length)
            : f.items.filter((x) => x !== itemId) })),
        }
      })
    },
    moveOutOfFolder: (itemId, order) => {
      const previous = useRibbonStore.getState()
      const source = previous.folders.find((f) => f.items.includes(itemId))
      return setp((s) => {
        const folder = s.folders.find((f) => f.items.includes(itemId))
        if (!folder || folder.id !== source?.id) return {}
        return {
          ...zonePatch(folder.zone, order && movedOrder(zoneOrder(s, folder.zone), zoneOrder(previous, folder.zone), order, itemId)),
          folders: s.folders.map((f) => ({ ...f, items: f.items.filter((x) => x !== itemId) })),
        }
      })
    },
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
  window.addEventListener('storage', (e) => {
    if (e.key === SNAPSHOT_KEY || e.key === PIN_TOP_KEY || e.key === V2_KEY || e.key === ORDER_KEY) syncPinnedTopFromDisk()
  })
}

export function syncPinnedTopFromDisk(): void {
  const disk = readRibbon()
  if (!disk) { useRibbonStore.setState({ pinReadFailed: true }); return }
  if (disk.pending || (!disk.legacy && disk.data.orderPending) || useRibbonStore.getState().migrationPending) { ensurePinnedTopSeed(); return }
  if (disk.legacy && readIdList(PIN_TOP_KEY) === null) return
  useRibbonStore.setState({ ...disk.data, pinReadFailed: false })
}

let checkSpaceDirectory: ((slug: string) => Promise<boolean>) | undefined

/** 桌面启动时迁移一次,与插件注册顺序无关。失败时保留原档并暂停编辑,收到有效存档通知或下次启动时重试。 */
export function ensurePinnedTopSeed(exists?: (slug: string) => Promise<boolean>): Promise<void> {
  if (exists) checkSpaceDirectory = exists
  return writeLocked(async (commit) => {
    const disk = readRibbon()
    if (!disk) {
      useRibbonStore.setState({ pinReadFailed: true, migrationPending: true })
      return
    }
    if (disk.pending) {
      const { id, slug } = disk.pending
      const present = await checkSpaceDirectory?.(slug)
      if (typeof present !== 'boolean' || !commit(disk, present ? disk.data : withoutSpace(disk.data, id))) {
        useRibbonStore.setState({ pinReadFailed: true, migrationPending: true })
        return
      }
    }
    migrateRibbon(disk.pending ? readRibbon() : disk, commit)
  }, true)
}

function migrateRibbon(disk: Disk | undefined, commit: typeof commitRibbon): void {
  if (!disk) { useRibbonStore.setState({ pinReadFailed: true, migrationPending: true }); return }
  // 旧排序首次可读时先在锁内固化。保存失败保留待恢复标记,不向界面发布临时值。
  if (!disk.legacy && disk.data.orderPending) {
    const recovered = readIdList(ORDER_KEY)
    if (recovered !== undefined) {
      const data = { ...disk.data, order: recovered ?? [], orderPending: undefined }
      if (!commit(disk, data)) {
        useRibbonStore.setState({ pinReadFailed: true, migrationPending: true })
        return
      }
      migrateRibbon(readRibbon(), commit)
      return
    }
  }
  if (disk.data.seeded) {
    useRibbonStore.setState({ ...disk.data, pinReadFailed: false, migrationPending: false })
    return
  }
  const pinnedTop = seedPinnedTop(disk.data.pinnedTop)
  const data = { ...disk.data, ...(disk.data.orderPending ? {} : { order: disk.data.order ?? [] }), pinnedTop, seeded: true, folders: withoutPinnedMembers(disk.data.folders, pinnedTop) }
  if (commit(disk, data)) useRibbonStore.setState({ ...data, pinReadFailed: false, migrationPending: false })
  else {
    const latest = readRibbon()
    if (latest?.data.seeded && !latest.pending) useRibbonStore.setState({ ...latest.data, pinReadFailed: false, migrationPending: false })
    else useRibbonStore.setState({ pinReadFailed: true, migrationPending: true })
  }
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
