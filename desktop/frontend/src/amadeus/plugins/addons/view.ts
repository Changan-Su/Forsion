/**
 * `ctx.base.view(id)` 界面锚点与 `ctx.base.style`(方案 4.2 第二圈;第 1 期第 4 步,草稿 PR #1034 的原型转正)。
 *
 * 宿主替拓展做四件事:圈在原插件的视图里;原插件重画后重新挂上,同一个锚点只挂一次;回调出错记到拓展头上;停用时摘干净。
 * DOM 那一层(重新挂、只听不拦、硬闸)在 viewAnchors.ts;这里管登记、挂接表、状态和跨打开次数的记账。
 *
 * 定下来的(别改回):
 *  - 视图没开着时登记照样成立,开了就挂;第 1 期只认原插件自己的视图(`registerView` 那些),宿主不给整个窗口级的锚点。
 *  - 「没对上」按**打开次数**算(12-05 用户定):连着 ANCHOR_MISS_LIMIT(3)次打开这个视图都没见到被指的那一块、
 *    而且当前原插件版本下从没见到过,才标 'mismatch'。记录存在本窗口的 localStorage(ANCHOR_HISTORY_KEY,各窗口同源共用),
 *    读不出来 = 不知道:这次启动只记在内存里、不写回(不拿空账覆盖)。原插件什么都没画出来的那次(挂载失败、立刻关掉)不算一次打开。
 *  - 指到多处只挂第一处,`viewHookInfo()` 写明匹配到几处。能听不能拦:`on()` 在视图根上捕获阶段委托,
 *    `stopPropagation` / `preventDefault` 对它不起作用(只记一行警告,不算拓展出错,不进熔断)。
 *  - 同一个视图在一个窗口里开着两份时:`insert` 的节点只放在先开的那一份里(一个节点只能在一处),那份关了挪到下一份;
 *    别的几份 watch 着照样数「见没见到」;`on()` 和样式两份都生效;`text()` 读先开的那一份里找得到的。
 *  - `insert` 只收拓展自己的新元素(已经在页面上的不许拿来挪)、里面不许有 <style> / <link> / <script>(样式走 style())。
 *    这是防误用,不是沙箱:拓展和原插件同一个 JS 环境。
 *  - 那次装载已经关了的迟到调用(重载后的续体)什么都不做,不会顶掉新那次装载里同 id 的登记。
 *  - 回调都经 attribution.ts 的 `callAddonStep`(出错记到拓展与那一条头上,迟到的作废);选择器写错、跟原插件打起来
 *    (硬闸)记一次错并把那一条标 'faulted',这次装载里不再挂(拓展重新登记一条才再试)。
 *  - 挂接表是唯一的账:撤销 = 表里那条被删(拓展停用时宿主关账也走这里),DOM 和样式跟着表的 'remove' 摘,两边不会对不上。
 *  - 别处(第 5 步的体检 / 熔断)把一条标成 'paused' = 这一条不生效:摘掉节点、不听、样式失效(留在原位,次序不变)、
 *    text() 读不到;这里不改它的状态(不拿自己算的 ok 顶掉),标回别的状态时重新挂上(排回原来的位置)并重算。
 *    状态通知里**不当场动 DOM**,只排一次微任务按表里此刻的状态对齐:别处的订阅会在通知当中同步改状态,当场挂 / 摘会重入。
 *    回调在调用那一刻再看一眼状态。'mismatch' 不摘:没对上的锚点还得接着找。
 *  - 样式只认 `@media` / `@supports` / `@container` 和普通规则,不许反斜杠转义(字符串里可以)、不许引外部资源
 *    (只有 `url(data:…)`);交给浏览器解析后用它序列化出来的规则包进 `@scope (原插件的视图根)`,不用拓展原样的那段字。
 *
 * 调用点(host.ts 经开关转到这里):`pluginViews.tsx` 里插件视图要画之前(`viewMounted`,返回卸下时调的函数)。
 */
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import type { AmadeusPlugin } from '../types'
import { PLUGIN_VIEW_HOST_ATTR } from '../pluginViewModes'
import { addonHooks } from './hookTable'
import { addonPointsEnabled } from './flag'
import { callAddonStep, recordAddonFault, type AddonStepRef } from './attribution'
import { ANCHOR_ATTR, createViewAnchors, type AnchorError, type AnchorHistory, type AnchorHistoryRecord, type AnchorHookStatus, type AnchorScope, type AnchorState, type ViewAnchors } from './viewAnchors'
import type { AddonFacadeEnv, AddonHookKind, AddonHookRecord, AddonHookStatus, AddonPresence } from './types'

export type AddonAnchorPosition = 'start' | 'end' | 'before' | 'after'

export interface AddonViewAnchor {
  /** 在 `selector`(`:scope` = 视图根)指到的第一块旁边放 `el`。宿主给它包一层带记号的容器(`display: contents`);
   *  原插件重画后放回去。同一个 `id` 再登记一次 = 换掉旧的。返回撤销函数。 */
  insert(selector: string, el: Element, opts: { id: string; position?: AddonAnchorPosition; optional?: boolean }): () => void
  /** 听 `selector` 那一块的事件(视图根上捕获阶段委托;只听不拦)。返回撤销函数。 */
  on(selector: string, event: string, listener: (e: Event, match: Element) => void, opts?: { id?: string; optional?: boolean }): () => void
  /** 读那一块此刻显示的字(拓展自己加进去的不算);视图没开着或没有那一块 → null。 */
  text(selector: string): string | null
}

export interface AddonViewMembers {
  /** 原插件登记的视图 `viewId`(它自己的短名)上的锚点。视图没开着时登记照样成立,开了就挂。 */
  view(viewId: string): AddonViewAnchor
  /** 加一段圈在原插件视图里的样式(不许引外部资源)。写法不合规矩当场抛 `addon-style-rejected`。返回撤销函数。 */
  style(css: string): () => void
}

/** 连着几次打开都没见到才算「没对上」。 */
export const ANCHOR_MISS_LIMIT = 3
/** 跨打开次数的记账存在 localStorage 的哪个键。 */
export const ANCHOR_HISTORY_KEY = 'forsion.addonAnchors.v1'
const HISTORY_CAP = 400

const NOOP = (): void => {}
const POSITIONS: readonly AddonAnchorPosition[] = ['start', 'end', 'before', 'after']

// ───────────────────────────── 跨打开次数的记账 ─────────────────────────────

interface StoredHistory { v: 1; entries: Record<string, AnchorHistoryRecord & { at: number }> }

/** localStorage 那一份。读不出来(坏了 / 不是这个形状)= 不知道:之后只记内存、不写回。 */
function createHistoryStore(): AnchorHistory & { reset(): void } {
  let memory: Map<string, AnchorHistoryRecord> | null = null
  const storage = (): Storage | null => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }
  const read = (): StoredHistory | null => {
    const ls = storage()
    if (!ls) return null
    const raw = ls.getItem(ANCHOR_HISTORY_KEY)
    if (raw == null) return { v: 1, entries: {} }
    const parsed = JSON.parse(raw) as StoredHistory
    if (!parsed || parsed.v !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null || Array.isArray(parsed.entries)) throw new Error('unexpected shape')
    // 整份都要是这个形状:有一条坏的就当整份读不出来(不拿它当空账、不覆盖它)
    for (const e of Object.values(parsed.entries)) {
      if (!e || typeof e !== 'object' || !Number.isInteger(e.streak) || e.streak < 0 || !Array.isArray(e.confirmed)
        || !e.confirmed.every((v) => typeof v === 'string') || typeof e.at !== 'number') throw new Error('unexpected entry')
    }
    return parsed
  }
  const fallback = (): Map<string, AnchorHistoryRecord> => {
    if (!memory) {
      memory = new Map()
      console.warn('[amadeus] add-on anchor history unreadable; counting opens in memory only this session')
    }
    return memory
  }
  return {
    get(key) {
      if (memory) return memory.get(key)
      try {
        const e = read()?.entries[key]
        return e ? { streak: e.streak, confirmed: [...e.confirmed] } : undefined
      } catch { return fallback().get(key) }
    },
    set(key, rec) {
      if (memory) { memory.set(key, rec); return }
      let data: StoredHistory | null
      try { data = read() } catch { fallback().set(key, rec); return }
      if (!data) return
      data.entries[key] = { streak: rec.streak, confirmed: rec.confirmed.slice(-8), at: Date.now() }
      const keys = Object.keys(data.entries)
      if (keys.length > HISTORY_CAP) {
        keys.sort((a, b) => data!.entries[a].at - data!.entries[b].at)
        for (const k of keys.slice(0, keys.length - HISTORY_CAP)) delete data.entries[k]
      }
      try { storage()?.setItem(ANCHOR_HISTORY_KEY, JSON.stringify(data)) } catch (e) { console.warn('[amadeus] add-on anchor history not saved', e) }
    },
    reset() { memory = null },
  }
}

const history = createHistoryStore()

// ───────────────────────────── 登记与挂上 ─────────────────────────────

interface AnchorReg {
  hookId: string
  addonId: string
  baseId: string
  viewId: string
  kind: 'insert' | 'on'
  /** 拓展给的 id(insert 的 opts.id;on 的 opts.id 或自动生成) */
  id: string
  /** 引擎里的挂件 id:insert 用原样的 id,on 前面加一段,同一个 id 的 insert 和 on 不会互相顶掉 */
  engineId: string
  selector: string
  el?: Element
  position?: AddonAnchorPosition
  event?: string
  listener?: (e: Event, match: Element) => void
  version: string
  /** 登记先后:同一拓展同一位置上几个 insert 的次序,撤下再挂回去也排回原位 */
  order: number
  /** 出过不可恢复的错(选择器写错 / 跟原插件打转):这次装载里不再挂 */
  faulted: boolean
  warnedBlocked: boolean
}

interface Attachment { undo: () => void; mode: 'insert' | 'watch' | 'on' }

interface Mount {
  seq: number
  pluginId: string
  viewId: string
  root: HTMLElement
  va: ViewAnchors | null
  scopes: Map<string, AnchorScope>
  /** 挂在这一份上的登记(hookId → 引擎里的撤销函数 + 怎么挂的:insert 只在一份里,别的几份 watch 着数「见没见到」) */
  attached: Map<string, Attachment>
  closed: boolean
}

/** 本窗口所有的锚点登记(按 hookId)。 */
const regs = new Map<string, AnchorReg>()
/** 读字那一种:同一(拓展, 视图, 选择器)只记一条。 */
const textTargets = new WeakMap<AddonHookRecord, WeakRef<Element>>()
const textRegs = new Map<string, { hookId: string; addonId: string; baseId: string; viewId: string; selector: string; version: string }>()
/** 样式(按 hookId):撤销时摘掉的那个 <style>。 */
const styles = new Map<string, HTMLStyleElement>()
/** 开着的视图,按挂上的先后。 */
const mounts: Mount[] = []

/** Include surfaces outside the workspace panels, such as a floating plugin view. */
export const mountedPluginViews = (id: string) => mounts.filter(m => !m.closed && m.pluginId === id).map(({ viewId, seq }) => ({ viewId, seq }))
/** 同一位置上几个拓展的先后:按挂接表 `byBase` 的先后(第 5 步设了详情页里的用户排序就跟着它),
 *  在视图这一次打开、这个拓展第一次挂上时定下,不随重画变;改了顺序下次打开生效。 */
const rankOf = (baseId: string, addonId: string): number | undefined => {
  const i = addonHooks.byBase(baseId).findIndex((h) => h.addonId === addonId)
  return i < 0 ? undefined : i
}
let mountSeq = 0
let subscribed = false
/** 上一次看到是 'paused' 的挂接:只在跨过这道线时排对齐(自己改状态也会经同一个订阅回来)。 */
const pausedIds = new Set<string>()
/** 登记先后(insert 撤下再挂回去时排回原位)。 */
let regSeq = 0
let reconcileQueued = false

const isPaused = (hookId: string): boolean => addonHooks.get(hookId)?.status === 'paused'
/** 这里改状态都走它:停着的那条不动(停 / 复原归标它的那一步)。 */
const writeStatus = (hookId: string, status: AddonHookStatus): void => {
  if (!isPaused(hookId)) addonHooks.setStatus(hookId, status)
}

const regKey = (addonId: string, viewId: string, kind: string, id: string): string => `${addonId}\u0000${viewId}\u0000${kind}\u0000${id}`
const engineIdOf = (kind: 'insert' | 'on', id: string): string => (kind === 'on' ? `\u0000on\u0000${id}` : id)
const historyKeyOf = (baseId: string, viewId: string): ((k: string) => string) => (k) => `${baseId}\u0000${viewId}\u0000${k}`

/** 某个(原插件, 视图)的历史账,键前面加上原插件和视图,同一拓展在两个视图里用同一个挂件 id 也不串。 */
const scopedHistory = (baseId: string, viewId: string): AnchorHistory => {
  const key = historyKeyOf(baseId, viewId)
  return { get: (k) => history.get(key(k)), set: (k, v) => history.set(key(k), v) }
}

const liveMounts = (baseId: string, viewId: string): Mount[] => mounts.filter((m) => !m.closed && m.pluginId === baseId && m.viewId === viewId)

/** 挂接表删了一条(拓展撤销、停用时关账)→ DOM 和样式跟着摘。 */
function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  addonHooks.subscribe((change) => {
    if (change.type === 'status') { onStatusChange(change.hook); return }
    // (remove 照旧当场摘:撤销只会让东西变少,不会在通知当中再挂上什么)
    if (change.type !== 'remove') return
    const id = change.hook.id
    pausedIds.delete(id)
    revokers.delete(id)
    const reg = regs.get(id)
    if (reg) { regs.delete(id); detachEverywhere(reg); return }
    const st = styles.get(id)
    if (st) { styles.delete(id); st.remove(); return }
    for (const [k, t] of textRegs) if (t.hookId === id) textRegs.delete(k)
  })
}

/** 状态通知:跨进 / 跨出 'paused' 时排一次对齐(微任务,几次通知合成一次)。 */
function onStatusChange(hook: AddonHookRecord): void {
  const paused = hook.status === 'paused'
  if (paused === pausedIds.has(hook.id)) return
  if (paused) pausedIds.add(hook.id)
  else pausedIds.delete(hook.id)
  if (reconcileQueued) return
  reconcileQueued = true
  queueMicrotask(() => { reconcileQueued = false; reconcilePaused() })
}

/** 按表里此刻的状态对齐:停住的摘掉,没停住的(没出过错的)挂上,样式切到对应的生效与否;再重算动过的视图的状态。
 *  做几次结果都一样;中途又有通知会再排一次。 */
function reconcilePaused(): void {
  const views = new Map<string, { baseId: string; viewId: string }>()
  for (const reg of [...regs.values()]) {
    if (regs.get(reg.hookId) !== reg || !addonHooks.get(reg.hookId)) continue
    const live = liveMounts(reg.baseId, reg.viewId)
    if (!live.length) continue
    if (isPaused(reg.hookId)) {
      if (live.some((m) => m.attached.has(reg.hookId))) detachEverywhere(reg)
    } else if (!reg.faulted) attachEverywhere(reg)
    views.set(`${reg.baseId}\u0000${reg.viewId}`, { baseId: reg.baseId, viewId: reg.viewId })
  }
  for (const [id, el] of styles) applyStyleState(id, el)
  for (const v of views.values()) refreshStatuses(v.baseId, v.viewId)
}

/** 停住的样式留在原位、只是不生效(media 设成 not all),标回来去掉 —— 不拔出来再插回去,几段样式的先后不变。 */
function applyStyleState(hookId: string, el: HTMLStyleElement): void {
  if (isPaused(hookId)) { if (el.getAttribute('media') !== 'not all') el.setAttribute('media', 'not all') }
  else if (el.hasAttribute('media')) el.removeAttribute('media')
}

const stepRef = (reg: { addonId: string; hookId: string }): AddonStepRef => ({
  addonId: reg.addonId,
  hookId: reg.hookId,
  alive: () => addonHooks.get(reg.hookId) !== undefined,
})

// A redraw can change the actual target without changing the hook's status.
let afterPass: ((baseId: string) => void) | undefined
export function setAddonPassListener(fn?: typeof afterPass): void { afterPass = fn }
export function addonPassFinished(baseId: string): void { afterPass?.(baseId) }

function engineOf(m: Mount): ViewAnchors {
  if (m.va) return m.va
  m.va = createViewAnchors(m.root, {
    history: scopedHistory(m.pluginId, m.viewId),
    missLimit: ANCHOR_MISS_LIMIT,
    onError: (e) => onEngineError(m, e),
    onPass: () => { refreshStatuses(m.pluginId, m.viewId); addonPassFinished(m.pluginId) },
  })
  return m.va
}

function scopeOf(m: Mount, reg: AnchorReg): AnchorScope {
  let s = m.scopes.get(reg.addonId)
  if (!s) {
    s = engineOf(m).scope(reg.addonId, { order: rankOf(m.pluginId, reg.addonId), version: reg.version })
    m.scopes.set(reg.addonId, s)
  }
  return s
}

/** 引擎报错带的是(拓展, 挂件 id):对回登记。不只查已挂上的 —— 第一轮处理就在 insert / on 里,那时还没记进 attached。 */
const regOfEngineHook = (m: Mount, owner: string, id: string): AnchorReg | undefined => {
  for (const r of regs.values()) if (r.addonId === owner && r.engineId === id && r.baseId === m.pluginId && r.viewId === m.viewId) return r
  return undefined
}

export function onPointError(e: AnchorError): void {
  const hook = addonHooks.get(e.id)
  if (hook?.kind !== 'point' || hook.addonId !== e.owner) return
  recordAddonFault({ addonId: e.owner, hookId: e.id }, e.error)
  addonHooks.setStatus(e.id, 'faulted')
}

function onEngineError(m: Mount, e: AnchorError): void {
  if (e.point) return onPointError(e)
  const reg = regOfEngineHook(m, e.owner, e.id)
  if (!reg) return
  if (e.kind === 'blocked') {
    // 能听不能拦:拓展调了 stopPropagation / preventDefault —— 没起作用,也不算它出错
    if (!reg.warnedBlocked) { reg.warnedBlocked = true; console.warn(`[amadeus] add-on "${reg.addonId}" (${reg.id}): add-ons only listen; ${String((e.error as Error | null)?.message ?? '')}`) }
    return
  }
  recordAddonFault({ addonId: reg.addonId, hookId: reg.hookId }, e.error)
  if (e.kind === 'selector' || e.kind === 'loop') {
    reg.faulted = true
    detachEverywhere(reg)
    writeStatus(reg.hookId, 'faulted')
  }
}

/** insert 的元素只能在一处:放进先开的那一份(已经放在某一份里就留在那),别的几份 watch 着数「见没见到」;on 每一份都挂。 */
function attachEverywhere(reg: AnchorReg): void {
  if (reg.faulted) return
  const live = liveMounts(reg.baseId, reg.viewId)
  if (reg.kind === 'on') { for (const m of live) attach(m, reg, 'on'); return }
  const home = live.find((m) => m.attached.get(reg.hookId)?.mode === 'insert') ?? live[0]
  for (const m of live) attach(m, reg, m === home ? 'insert' : 'watch')
}

function attach(m: Mount, reg: AnchorReg, mode: Attachment['mode']): void {
  if (m.closed || reg.faulted || isPaused(reg.hookId)) return
  const cur = m.attached.get(reg.hookId)
  if (cur?.mode === mode) return
  if (cur) { m.attached.delete(reg.hookId); cur.undo() }
  const s = scopeOf(m, reg)
  let undo: () => void
  try {
    undo = mode === 'insert' ? s.insert(reg.selector, reg.el!, { id: reg.engineId, position: reg.position, sortKey: reg.order })
      : mode === 'watch' ? s.watch(reg.selector, { id: reg.engineId })
        : s.on(reg.selector, reg.event!, reg.listener!, { id: reg.engineId })
  } catch (e) {
    recordAddonFault({ addonId: reg.addonId, hookId: reg.hookId }, e)
    reg.faulted = true
    writeStatus(reg.hookId, 'faulted')
    return
  }
  // 引擎当场处理了一轮:可能因选择器错把它停了;也可能放进去那一刻(自定义元素的 connectedCallback)拓展就撤了这一条 ——
  // 表里已经没有它了,当场撤掉,别留下没人管的节点
  if (reg.faulted || regs.get(reg.hookId) !== reg || m.closed || isPaused(reg.hookId)) { undo(); return }
  m.attached.set(reg.hookId, { undo, mode })
  refreshStatuses(reg.baseId, reg.viewId)
}

function detachEverywhere(reg: AnchorReg): void {
  for (const m of mounts) {
    const a = m.attached.get(reg.hookId)
    if (!a) continue
    m.attached.delete(reg.hookId)
    a.undo()
  }
}

// ───────────────────────────── 状态 ─────────────────────────────

const STATE_TO_STATUS: Record<AnchorState, AddonHookStatus> = { attached: 'ok', pending: 'not-shown', unmatched: 'mismatch', stopped: 'faulted' }
const RANK: Record<AddonHookStatus, number> = { faulted: 5, ok: 4, mismatch: 3, 'not-shown': 2, waiting: 1, unchecked: 1, 'data-changed': 1, paused: 0 }

/** 视图没开着时的状态:按历史账。当前版本下见过 = 'ok';连着 3 次打开没见到 = 'mismatch';其余 'not-shown'。 */
function statusFromHistory(baseId: string, viewId: string, addonId: string, id: string, selector: string, version: string): AddonHookStatus {
  const rec = scopedHistory(baseId, viewId).get(`${addonId}\u0000${id}\u0000${selector}`)
  if (!rec) return 'not-shown'
  if (rec.confirmed.includes(version)) return 'ok'
  return rec.streak >= ANCHOR_MISS_LIMIT ? 'mismatch' : 'not-shown'
}

/** 引擎里这条挂件在各份里的状态,合成一个(挂上了任何一份 = 'ok')。没挂在任何一份上 → null。
 *  `cache`:一轮里多条一起算时每份视图只问引擎一次。 */
function engineStatus(reg: AnchorReg, cache?: Map<Mount, AnchorHookStatus[]>): { status: AddonHookStatus; info: AnchorHookStatus } | null {
  let best: { status: AddonHookStatus; info: AnchorHookStatus } | null = null
  for (const m of mounts) {
    if (m.closed || !m.attached.has(reg.hookId) || !m.va) continue
    let list = cache?.get(m)
    if (!list) { list = m.va.hooks(); cache?.set(m, list) }
    const info = list.find((h) => h.owner === reg.addonId && h.id === reg.engineId)
    if (!info) continue
    const status = STATE_TO_STATUS[info.state]
    if (!best || RANK[status] > RANK[best.status]) best = { status, info }
  }
  return best
}

function statusOf(reg: AnchorReg, cache?: Map<Mount, AnchorHookStatus[]>): AddonHookStatus {
  if (reg.faulted) return 'faulted'
  return engineStatus(reg, cache)?.status ?? statusFromHistory(reg.baseId, reg.viewId, reg.addonId, reg.engineId, reg.selector, reg.version)
}

/** 只在变化时改表(setStatus 没变不通知)。每轮处理完、挂上 / 摘下、视图开关时调。 */
function refreshStatuses(baseId: string, viewId: string): void {
  const cache = new Map<Mount, AnchorHookStatus[]>()
  for (const reg of [...regs.values()]) {
    if (reg.baseId !== baseId || reg.viewId !== viewId || !addonHooks.get(reg.hookId)) continue
    writeStatus(reg.hookId, statusOf(reg, cache))
  }
}

/** 给设置页(第 5 步)看的细节:匹配到几处、放回过几次、在几份开着的视图里。 */
export interface AddonViewHookInfo {
  status: AddonHookStatus
  /** 视图开着时引擎的判断;没开着 = 'closed' */
  state: AnchorState | 'closed'
  /** 视图里现在匹配到几处(insert 只挂第一处) */
  matches: number
  /** insert:宿主把它放进去的次数(含第一次) */
  placements: number
  /** 这个视图此刻开着几份 */
  openViews: number
}

export function viewHookInfo(hookId: string): AddonViewHookInfo | undefined {
  const reg = regs.get(hookId)
  if (!reg) return undefined
  const e = engineStatus(reg)
  const home = mounts.find((m) => !m.closed && m.attached.get(hookId)?.mode === 'insert')
  const placed = home?.va?.hooks().find((h) => h.owner === reg.addonId && h.id === reg.engineId)
  return {
    status: statusOf(reg),
    state: e ? e.info.state : 'closed',
    matches: e?.info.matches ?? 0,
    placements: placed?.placements ?? 0,
    openViews: liveMounts(reg.baseId, reg.viewId).length,
  }
}

// ───────────────────────────── ctx.base.view / style ─────────────────────────────

const assertSelector = (selector: unknown): string => {
  if (typeof selector !== 'string' || !selector.trim()) throw new TypeError('ctx.base.view(): selector must be a non-empty string')
  // 写错的选择器当场告诉拓展(而不是等视图开了才记一次错)
  if (typeof document !== 'undefined') document.createDocumentFragment().querySelector(selector)
  return selector
}

export function checkInsertElement(el: Element, api: string, fresh = false): void {
  // 只收拓展自己的东西:已经在页面上的元素(原插件的、别的视图的)不许拿来挪,拓展自己挂过的除外
  const used = fresh ? el.isConnected || !!el.parentNode : el.isConnected && !el.parentElement?.closest(`[${ANCHOR_ATTR}]`)
  if (used) throw new TypeError(`${api}: el must be a new element (not one already on the page)`)
  // 样式走 ctx.base.style(圈在原插件视图里);<style> / <link> 塞进界面会作用到整个窗口
  if (el.matches('style, link, script') || el.querySelector('style, link, script')) throw new TypeError(`${api}: no <style>, <link> or <script> inside el; use ctx.base.style() for CSS`)
}

/** The registered root establishes ownership even when two copies of the same view are open. */
export function pointViewOf(baseId: string, element: Element) {
  const m = mounts.find((v) => !v.closed && v.pluginId === baseId && v.root.contains(element))
  if (!m || element.closest(`[${ANCHOR_ATTR}]`)) return undefined
  return { root: m.root, viewId: m.viewId, engine: () => engineOf(m) }
}

/** Only successful placements and live listeners count. An insert watched in a second view has no node there. */
export function liveAnchorTargets(hook: AddonHookRecord): Element[] {
  const reg = regs.get(hook.id)
  if (reg) return liveMounts(reg.baseId, reg.viewId).flatMap((m) => {
    if (!m.attached.has(hook.id)) return []
    const hit = m.va?.hit(reg.addonId, reg.engineId)
    return hit ? [hit] : []
  })
  const target = textTargets.get(hook)?.deref()
  if (target && liveMounts(hook.baseId, hook.target.name).some(m => m.root.contains(target))) return [target]
  return []
}

export function createViewMembers(env: AddonFacadeEnv): AddonViewMembers {
  const { addonId, base, scope } = env

  /** 落一条挂接;那次装载已经关了(过期续体)就什么都不登记,返回 null。 */
  const register = (kind: AddonHookKind, viewId: string, selector: string | undefined, label: string | undefined, optional?: boolean): AddonHookRecord | null => {
    ensureSubscribed()
    const { hook, revoke } = addonHooks.register({
      addonId, baseId: base.id, kind,
      target: selector === undefined ? { name: viewId } : { name: viewId, selector },
      ...(label ? { label } : {}),
      ...(optional ? { optional: true } : {}),
    }, scope)
    if (addonHooks.get(hook.id) !== hook) return null
    revokers.set(hook.id, revoke)
    return hook
  }

  /** 同一个(拓展, 视图, 种类, id)再登记一次 = 换掉旧的。 */
  const replaceOld = (viewId: string, kind: 'insert' | 'on', id: string): void => {
    const key = regKey(addonId, viewId, kind, id)
    for (const r of [...regs.values()]) if (regKey(r.addonId, r.viewId, r.kind, r.id) === key) revokeHook(r.hookId)
  }

  const add = (reg: AnchorReg): () => void => {
    regs.set(reg.hookId, reg)
    writeStatus(reg.hookId, statusFromHistory(reg.baseId, reg.viewId, reg.addonId, reg.engineId, reg.selector, reg.version))
    attachEverywhere(reg)
    return () => revokeHook(reg.hookId)
  }

  return {
    view(viewId) {
      if (typeof viewId !== 'string' || !viewId) throw new TypeError('ctx.base.view(viewId): viewId must be the base plugin\'s view id')
      return {
        insert(selector, el, opts) {
          // 那次装载已经关了(重载后迟到的续体):什么都不做 —— 尤其不能先把新那次装载同 id 的登记换掉
          if (!scope.alive()) return NOOP
          assertSelector(selector)
          const id = opts?.id
          if (typeof id !== 'string' || !id) throw new TypeError('ctx.base.view().insert(): opts.id is required')
          const position = opts.position ?? 'end'
          if (!POSITIONS.includes(position)) throw new TypeError(`ctx.base.view().insert(): unknown position "${String(position)}"`)
          if (!el || (el as Node).nodeType !== 1) throw new TypeError('ctx.base.view().insert(): el must be an element')
          checkInsertElement(el, 'ctx.base.view().insert()')
          replaceOld(viewId, 'insert', id)
          const hook = register('view-insert', viewId, selector, id, opts.optional)
          if (!hook) return NOOP
          return add({ hookId: hook.id, addonId, baseId: base.id, viewId, kind: 'insert', id, engineId: engineIdOf('insert', id), selector, el, position, version: base.version, order: ++regSeq, faulted: false, warnedBlocked: false })
        },
        on(selector, event, listener, opts = {}) {
          if (!scope.alive()) return NOOP
          assertSelector(selector)
          if (typeof event !== 'string' || !event) throw new TypeError('ctx.base.view().on(): event must be a non-empty string')
          if (typeof listener !== 'function') throw new TypeError('ctx.base.view().on(): listener must be a function')
          const id = opts.id ?? `on:${event}:${selector}`
          replaceOld(viewId, 'on', id)
          const hook = register('view-on', viewId, selector, opts.id, opts.optional)
          if (!hook) return NOOP
          const ref = stepRef({ addonId, hookId: hook.id })
          // 经 callAddonStep 调:出错记到这一条头上;回给引擎的是 undefined,同一个错不会两层各记一次
          // 停住的那一刻到对齐摘掉之间(同一个任务里)不调拓展
          const wrapped = (e: Event, match: Element): void => { if (!isPaused(hook.id)) callAddonStep(ref, () => listener(e, match)) }
          return add({ hookId: hook.id, addonId, baseId: base.id, viewId, kind: 'on', id, engineId: engineIdOf('on', id), selector, event, listener: wrapped, version: base.version, order: ++regSeq, faulted: false, warnedBlocked: false })
        },
        text(selector) {
          assertSelector(selector)
          if (!scope.alive()) return null
          const key = `${addonId}\u0000${viewId}\u0000${selector}`
          let t = textRegs.get(key)
          if (!t || !addonHooks.get(t.hookId)) {
            const hook = register('view-text', viewId, selector, undefined)
            if (!hook) return null
            t = { hookId: hook.id, addonId, baseId: base.id, viewId, selector, version: base.version }
            textRegs.set(key, t)
          }
          if (isPaused(t.hookId)) return null
          const textHook = addonPointsEnabled() ? addonHooks.get(t.hookId) : undefined
          if (textHook) textTargets.delete(textHook)
          const live = liveMounts(base.id, viewId)
          for (const m of live) {
            const s = m.scopes.get(addonId) ?? engineOf(m).scope(addonId, { order: rankOf(base.id, addonId), version: base.version })
            m.scopes.set(addonId, s)
            const v = s.text(selector, textHook ? target => textTargets.set(textHook, new WeakRef(target)) : undefined)
            if (v !== null) {
              writeStatus(t.hookId, 'ok')
              return isPaused(t.hookId) ? null : v // 改状态的通知里可能被别处当场停住
            }
          }
          if (live.length) writeStatus(t.hookId, 'not-shown')
          return null
        },
      }
    },
    style(css) {
      if (!scope.alive()) return NOOP
      const rules = scopedStyleRules(css)
      const hook = register('style', `style:${styles.size + 1}`, undefined, undefined)
      if (!hook) return NOOP
      if (typeof document !== 'undefined') {
        const el = document.createElement('style')
        el.setAttribute('data-forsion-addon-style', addonId)
        el.textContent = `@scope (${baseRootSelector(base.id)}) {\n${rules}\n}`
        applyStyleState(hook.id, el)
        document.head.append(el)
        styles.set(hook.id, el)
      }
      return () => revokeHook(hook.id)
    },
  }
}

/** 挂接表登记时给的撤销句柄(按 hookId):拓展手里的撤销函数、同 id 再登记换掉旧的,都走它。 */
const revokers = new Map<string, () => void>()

/** 撤销一条 = 从挂接表删掉(订阅者跟着摘 DOM / 样式)。早就撤过的什么都不做。 */
function revokeHook(hookId: string): void {
  const fn = revokers.get(hookId)
  if (fn) { revokers.delete(hookId); fn() }
}

// ───────────────────────────── 样式 ─────────────────────────────

/** 原插件视图根的选择器(样式圈在这里面)。 */
export function baseRootSelector(baseId: string): string {
  const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(baseId) : baseId.replace(/["\\]/g, '\\$&')
  return `[${PLUGIN_VIEW_HOST_ATTR}][data-guide-owner="${esc}"]`
}

export class AddonStyleError extends Error {
  readonly code = 'addon-style-rejected'
  constructor(reason: string) {
    super(`ctx.base.style(): ${reason}`)
    this.name = 'AddonStyleError'
  }
}

const ALLOWED_AT_RULES = new Set(['media', 'supports', 'container'])
/** 能引外部资源的函数。`url()` 只放 data:。 */
const RESOURCE_FN = /(^|[^\w-])(url|src|image|image-set|-webkit-image-set|cross-fade|-webkit-cross-fade|element)\s*\(/gi

/** 一遍扫原文(跳过注释和字符串):反斜杠只许出现在字符串里;at-rule 只认白名单里的;能引资源的函数只放 url(data:…)。
 *  字符串在扫描稿里换成 `""`(以 data: 开头的换成 `"D"`),这样 `url("data:…")` 和 `url(data:…)` 都认得出。 */
export function checkAddonCss(css: string): void {
  let outside = ''
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) throw new AddonStyleError('unterminated comment')
      i = end + 1
      outside += ' '
      continue
    }
    if (c === '"' || c === '\'') {
      let j = i + 1
      for (; j < css.length && css[j] !== c; j++) {
        if (css[j] === '\\') j++
        else if (css[j] === '\n') throw new AddonStyleError('unterminated string')
      }
      if (j >= css.length) throw new AddonStyleError('unterminated string')
      outside += /^\s*data:/i.test(css.slice(i + 1, j)) ? '"D"' : '""'
      i = j
      continue
    }
    if (c === '\\') throw new AddonStyleError('backslash escapes are only allowed inside strings')
    outside += c
  }
  for (const m of outside.matchAll(/@([a-zA-Z-]+)/g)) {
    if (!ALLOWED_AT_RULES.has(m[1].toLowerCase())) throw new AddonStyleError(`@${m[1]} is not allowed (only @media, @supports, @container)`)
  }
  for (const m of outside.matchAll(RESOURCE_FN)) {
    const rest = outside.slice((m.index ?? 0) + m[0].length)
    if (m[2].toLowerCase() === 'url' && /^\s*(data:|"D")/i.test(rest)) continue
    throw new AddonStyleError(`${m[2]}() can load outside resources; only url(data:…) is allowed`)
  }
}

const ALLOWED_RULES = ['CSSStyleRule', 'CSSMediaRule', 'CSSSupportsRule', 'CSSContainerRule', 'CSSNestedDeclarations']

function ruleAllowed(rule: CSSRule): boolean {
  const name = rule.constructor?.name ?? ''
  if (!ALLOWED_RULES.includes(name)) return false
  const children = (rule as CSSGroupingRule).cssRules
  if (children) for (const r of Array.from(children)) if (!ruleAllowed(r)) return false
  return true
}

/** 校验后交给浏览器解析,取它序列化出来的规则(不用拓展原样的那段字:括号、转义都由浏览器定)。 */
export function scopedStyleRules(css: unknown): string {
  if (typeof css !== 'string') throw new AddonStyleError('css must be a string')
  if (css.length > 64_000) throw new AddonStyleError('css is too long (64 KB max)')
  checkAddonCss(css)
  if (typeof CSSStyleSheet === 'undefined') return ''
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  const out: string[] = []
  for (const rule of Array.from(sheet.cssRules)) {
    if (!ruleAllowed(rule)) throw new AddonStyleError(`${rule.constructor?.name ?? 'rule'} is not allowed`)
    const text = rule.cssText
    // 浏览器序列化之后再看一遍(自定义属性的值原样保留):防漏网的资源函数
    for (const m of text.matchAll(RESOURCE_FN)) {
      const rest = text.slice((m.index ?? 0) + m[0].length)
      if (m[2].toLowerCase() === 'url' && /^\s*["']?data:/i.test(rest)) continue
      throw new AddonStyleError(`${m[2]}() can load outside resources; only url(data:…) is allowed`)
    }
    out.push(text)
  }
  return out.join('\n')
}

// ───────────────────────────── 视图挂上 / 卸下 ─────────────────────────────

/** 视图根里有没有原插件自己画的东西(拓展的容器不算)。 */
const painted = (root: Element): boolean => {
  for (let n = root.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && !(n as Element).hasAttribute(ANCHOR_ATTR)) return true
    if (n.nodeType === 3 && (n as Text).data.trim()) return true
  }
  return false
}

/** 插件视图要画之前那一处:把挂在这个视图上的锚点接上;返回视图卸下时调的函数。 */
export function viewMounted(pluginId: string, viewId: string, root: HTMLElement): () => void {
  const m: Mount = { seq: ++mountSeq, pluginId, viewId, root, va: null, scopes: new Map(), attached: new Map(), closed: false }
  mounts.push(m)
  for (const reg of [...regs.values()]) {
    if (reg.baseId !== pluginId || reg.viewId !== viewId || reg.faulted) continue
    // insert 的元素只在先开的那一份里:已经放在别的开着的那份上,这一份只 watch(照样数「见没见到」)
    const elsewhere = reg.kind === 'insert' && mounts.some((x) => x !== m && !x.closed && x.attached.get(reg.hookId)?.mode === 'insert')
    attach(m, reg, reg.kind === 'on' ? 'on' : elsewhere ? 'watch' : 'insert')
  }
  return () => {
    if (m.closed) return
    // 原插件什么都没画出来(挂载失败被宿主清空、立刻关掉)不算一次打开
    const countOpen = painted(m.root)
    m.closed = true
    const moved = [...m.attached].filter(([, a]) => a.mode === 'insert').map(([id]) => regs.get(id)).filter((r): r is AnchorReg => !!r)
    m.attached.clear()
    try { m.va?.close({ countOpen }) } catch (e) { console.error('[amadeus] add-on anchors close failed', e) }
    const at = mounts.indexOf(m)
    if (at >= 0) mounts.splice(at, 1)
    // 先开的那份关了:它上面的 insert 挪到下一份开着的
    for (const reg of moved) attachEverywhere(reg)
    refreshStatuses(pluginId, viewId)
  }
}

/** 「锚点还在不在」:视图开着就看此刻;没开着按打开次数的账(连着 3 次没见到 = absent),否则判不了。 */
export function checkViewTarget(hook: AddonHookRecord): AddonPresence {
  const reg = regs.get(hook.id)
  if (reg) {
    if (reg.faulted) return 'unknown'
    const e = engineStatus(reg)
    if (e) return e.info.state === 'attached' ? 'present' : e.info.state === 'unmatched' ? 'absent' : 'not-yet'
    return statusFromHistory(reg.baseId, reg.viewId, reg.addonId, reg.engineId, reg.selector, reg.version) === 'mismatch' ? 'absent' : 'unknown'
  }
  if (hook.kind === 'view-text') {
    for (const t of textRegs.values()) {
      if (t.hookId !== hook.id) continue
      for (const m of liveMounts(t.baseId, t.viewId)) {
        const sc = m.scopes.get(t.addonId) ?? engineOf(m).scope(t.addonId, { order: rankOf(t.baseId, t.addonId), version: t.version })
        m.scopes.set(t.addonId, sc)
        if (sc.text(t.selector) != null) return 'present'
      }
      return liveMounts(t.baseId, t.viewId).length ? 'not-yet' : 'unknown'
    }
  }
  return 'unknown'
}

/** 新建标签页把插件视图按插件归到 Space 格子里:拓展(带 extends、没被挡下)自己加的视图归到原插件名下。
 *  适配拓展(叠在两个插件上)一个格子只能归一处:归到 extends 里第一个装着的原插件。 */
export function viewGroupOf(plugins: readonly AmadeusPlugin[]): (pluginId: string) => string {
  const index = pluginDependencyIndex(plugins)
  const map = new Map<string, string>()
  for (const p of plugins) {
    if (!p.extends?.length || p.blocked) continue
    const base = p.extends.map((ext) => index.get(ext.id)).find((b) => !!b && b.id !== p.id)
    if (base) map.set(p.id, base.id)
  }
  return (pluginId) => map.get(pluginId) ?? pluginId
}

/** 只给测试用:清掉本窗口的登记、开着的视图、记账缓存。 */
export function resetViewAddonsForTest(): void {
  for (const m of [...mounts]) { m.closed = true; m.attached.clear(); try { m.va?.close({ countOpen: false }) } catch { /* ignore */ } }
  mounts.length = 0
  regs.clear()
  textRegs.clear()
  pausedIds.clear()
  for (const el of styles.values()) el.remove()
  styles.clear()
  revokers.clear()
  history.reset()
}
