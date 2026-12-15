/**
 * 防绕圈(插件拓展第 2 期第 5 步,2026-12-09;方案 11.3 末尾):适配拓展叠在两个插件上,一边的事让它去动另一边,
 * 另一边的事又让它回头动这一边,就会绕起来(闪卡记一笔 → 拓展在日历里记一笔 → 日历变了 → 拓展回头动闪卡 → …)。
 *
 * 宿主给每件事记上「这次是谁引起的」(`AddonSignalEvent.cause`:一串拓展的运行身份,最早的在前),投递时:
 *   ① 适配拓展自己引起的(它在链上)不再报回给它自己;
 *   ② 链长到 ADDON_CAUSE_DEPTH(4)不再投给任何适配拓展 —— 兜住两个不同的适配拓展互相绕(X:闪卡 → 日历,Y:日历 → 闪卡:
 *      X 引起的日历那件事链上是 [X],投给 Y;Y 引起的闪卡那件事链上是 [X, Y],X、Y 都在链上,谁也不投),
 *      和更长的一圈(三四个拓展串起来);
 *   ③ 兜底的阈值:同一个适配拓展被它两个原插件「轮流、紧挨着」叫醒 —— 每次叫醒都离它上一次回调结束不到 ADDON_LOOP_GAP_MS、
 *      中间没断过,连着换边(这一次来自另一边)满 ADDON_LOOP_LIMIT 次 → 这一阵不再投给它,开发日志说一句。同一边连着来
 *      ADDON_LOOP_SAME_SIDE_RESET 次以上就从头数(一边一直在报的事,比如每秒存一次的计时器,中间另一边偶尔来一下,攒不够);
 *      一圈里一边来两三次的照样数。压着的时候只有还在换边的事续上这一阵,离最后一次换边静下来 ADDON_LOOP_GAP_MS 之后恢复。
 *      ①② 认不出的那种绕法(原插件在拓展的回调结束很久之后才反应,链断了)靠它停下来。时长按墙钟算,钟往回拨时宁可放开。
 *
 * 「谁引起的」怎么算(在原插件**发起**那次宿主调用的那一刻取,只在有人听的那条路上取 —— signals.ts 的包装里,
 * 没人听时还是原样调、原样回):
 *   · 同步:宿主替拓展调它挂上去的那一步(attribution.ts 的 callAddonStep / runAddonStep,所有挂接都经这里)时压一帧;
 *     原插件在这一帧里同步做成的事,链 = 外面那一帧的链(拓展 X 的回调里同步触发了拓展 Y 的界面回调,X 不能丢)+ 这一步带进来的链
 *     + 这个拓展(单原插件的拓展也压帧:链照样往下传,但它自己的投递一点不变)。
 *   · 异步(只对适配拓展,而且只对**投给它的信号**,即 `on()` 的回调):回调返回原生 promise 时,它落定之前(最多 ADDON_CAUSE_MAX_MS)
 *     和落定 / 同步返回之后 ADDON_CAUSE_TAIL_MS 内,它**另一边**原插件(不是叫醒它的那一边)做成的事也算它引起的。叫醒它的那一边照旧
 *     只认同步那一帧 —— 用户在那一边接着操作的事不算它的。命令前后那一步、界面锚点的回调、菜单项只压帧、不开窗口:它们由用户 / Agent
 *     触发,绕圈每一圈都要经过一次投给它的信号,在那里拦;给它们也开窗口,会把用户紧接着在另一边做的事误吞掉(check:addons AD1 钉着)。
 *     自定义 thenable 不等(不替拓展多调一次 then),按同步返回算。
 * 只对适配拓展拦(①②③);单原插件拓展的投递和以前一样,只是事件上多一个 `cause`(有链才带)。
 *
 * 已知不覆盖(写进回报):原插件在回调结束 ADDON_CAUSE_TAIL_MS 之后才反应(比如经文件监视、隔了一次 IPC 的),链断了,只靠 ③ 的阈值;
 * 异步窗口里用户恰好在另一边做的事会被当成拓展引起的(不报给它);几个适配拓展的窗口同时盖着一个原插件时,那一刻的事链上会并进它们全部,
 * 凑满 ADDON_CAUSE_DEPTH 时第五个也收不到(要四个以上的适配拓展同一刻都在处理同一边的事);用户在两边飞快地轮流操作(连着换边 8 次、
 * 每次离上次回调结束不到 1.5 秒)会被 ③ 当成绕圈压一阵;信号回调里同步触发了另一边界面锚点的回调、那个回调再异步引起这一边的事,
 * 链会断(每圈都从同一边叫醒它,③ 也不数),要靠拓展自己别这么写。
 */
import type { EffectScope } from '../effectScope'
import { addonHooks } from './hookTable'

/** 链长到这么多就不再投给适配拓展。 */
export const ADDON_CAUSE_DEPTH = 4
/** 适配拓展的回调结束之后,另一边做成的事还算它引起的那一小段。 */
export const ADDON_CAUSE_TAIL_MS = 300
/** 回调的 promise 一直不落定时,最多算它这么久。 */
export const ADDON_CAUSE_MAX_MS = 10_000
/** 兜底阈值:两次叫醒隔得比这近、又来自不同的两边,算「轮流、紧挨着」。 */
export const ADDON_LOOP_GAP_MS = 1_500
/** 兜底阈值:连着这么多次「轮流、紧挨着」就先不投了。 */
export const ADDON_LOOP_LIMIT = 8

/** 适配拓展 → 它两个原插件的运行身份(context.ts 装 ctx.bases 时登记;那一次装载撤了就删)。 */
const adapterBases = new Map<string, AdapterEntry>()

export function noteAdapterBases(addonId: string, baseIds: readonly string[], scope: EffectScope): void {
  const entry = { bases: [...baseIds], scope }
  adapterBases.set(addonId, entry)
  scope.ownOnce(`addon-adapter-bases:${addonId}`, () => { if (adapterBases.get(addonId) === entry) adapterBases.delete(addonId) })
}

/** 这个拓展是适配拓展(此刻在跑、叠在两个插件上)吗。 */
export function isRunningAdapter(addonId: string): boolean {
  return adapterBases.has(addonId)
}

interface Frame { addonId: string; chain: readonly string[] }
type AdapterEntry = { bases: readonly string[]; scope: EffectScope }
/** 一段异步窗口。entry = 开窗口那一刻的那次装载(拓展停用 / 重载后旧窗口作废);deadline = 回调一直不落定时最晚到哪。 */
interface Window { addonId: string; entry: AdapterEntry; chain: readonly string[]; from: string | undefined; bases: readonly string[]; until: number; deadline: number }

const stack: Frame[] = []
const windows = new Set<Window>()

/** 两条链并起来(去重,先出现的在前)。 */
function merge(a: readonly string[] | undefined, b: readonly string[]): string[] {
  const out = [...(a ?? [])]
  for (const x of b) if (!out.includes(x)) out.push(x)
  return out
}

/** 原插件 `baseId` 此刻做成的事是谁引起的(没有 = undefined)。只在有人听的那条路上调(signals.ts)。 */
export function addonCauseNow(baseId: string): string[] | undefined {
  const top = stack[stack.length - 1]
  let out: string[] | undefined = top ? merge(top.chain, [top.addonId]) : undefined
  if (!windows.size) return out
  const now = Date.now()
  for (const w of windows) {
    if (stale(w, now)) { windows.delete(w); continue } // 过期 / 那次装载已经撤了 / 钟往回拨了
    if (w.from === baseId || !w.bases.includes(baseId)) continue
    out = merge(out, merge(w.chain, [w.addonId]))
  }
  return out
}

/** 过期的窗口顺手清掉(开新窗口时调;没人查的时候也不会一直攒着)。 */
function pruneWindows(now: number): void {
  for (const w of windows) if (stale(w, now)) windows.delete(w)
}
/** 窗口作废:到期了、那次装载撤了,或者系统钟往回拨过(剩下的比它能有的最长一段还长)。 */
const stale = (w: Window, now: number): boolean =>
  w.until < now || adapterBases.get(w.addonId) !== w.entry || w.until - now > ADDON_CAUSE_MAX_MS + ADDON_CAUSE_TAIL_MS

/** 宿主替拓展调它挂上去的那一步时包一层(attribution.ts):压一帧;投给适配拓展的信号(`signal`,signals.ts)再开一段异步窗口。
 *  `cause` = 叫醒它的那件事的链;`hookId` = 哪一条挂接(据此知道是哪一边叫醒的它,**调之前**取:回调里撤了自己的订阅也照样认得)。
 *  返回值、抛错原样。 */
export function withAddonCause<T>(ref: { addonId: string; hookId?: string; cause?: readonly string[]; signal?: boolean }, fn: () => T): T {
  const outer = stack[stack.length - 1]
  const chain = merge(outer ? merge(outer.chain, [outer.addonId]) : [], ref.cause ?? [])
  const entry = ref.signal ? adapterBases.get(ref.addonId) : undefined
  const from = entry && ref.hookId ? addonHooks.get(ref.hookId)?.baseId : undefined
  stack.push({ addonId: ref.addonId, chain })
  let out: T
  try {
    out = fn()
  } finally {
    stack.pop()
  }
  if (entry) {
    const start = Date.now()
    pruneWindows(start)
    const w: Window = { addonId: ref.addonId, entry, chain, from, bases: entry.bases, until: start + ADDON_CAUSE_MAX_MS, deadline: start + ADDON_CAUSE_MAX_MS }
    windows.add(w)
    // 落定之后再算 TAIL 那一小段;过了 deadline 才落定的不再续(窗口已经到期)
    const settle = (): void => { const now = Date.now(); w.until = now <= w.deadline ? now + ADDON_CAUSE_TAIL_MS : w.deadline }
    // 只等原生 promise:自定义 thenable 不替拓展多调一次 then(它两次可以给不同的结果),按同步返回算
    if (out instanceof Promise) out.then(settle, settle)
    else settle()
  }
  return out
}

// ── 投递那一刻(signals.ts flush) ───────────────────────────────────────────────

/** 兜底阈值的账(按那次装载记:拓展停用 / 重载后从头数)。switches = 连着换了几次边;run = 这一边连着来了几次;
 *  lastSwitch = 压着时最后一次换边。 */
interface LoopState { entry: AdapterEntry; side: string; end: number; switches: number; run: number; tripped: boolean; lastSwitch: number; warned: boolean }
/** 同一边连着来这么多次,就不算在绕(比如每秒存一次的计时器,中间偶尔另一边来一下):换边的次数从头数。 */
export const ADDON_LOOP_SAME_SIDE_RESET = 4
const loops = new Map<string, LoopState>()

/** 要不要把原插件 `fromBase` 的这件事投给拓展 `addonId`。单原插件的拓展恒为 true(一点不变)。
 *  适配拓展:自己在链上 / 链太长 → 不投;被两边轮流紧挨着叫醒太多次 → 这一阵不投。投了的话记下这一次(兜底阈值要数)。 */
export function addonDeliveryAllowed(addonId: string, fromBase: string, cause: readonly string[] | undefined): boolean {
  const entry = adapterBases.get(addonId)
  if (!entry) return true
  if (cause?.includes(addonId)) return false
  if ((cause?.length ?? 0) >= ADDON_CAUSE_DEPTH) return false
  const now = Date.now()
  const s = loops.get(addonId)
  if (!s || s.entry !== entry) { loops.set(addonId, { entry, side: fromBase, end: now, switches: 0, run: 1, tripped: false, lastSwitch: 0, warned: false }); return true }
  const switched = s.side !== fromBase
  if (s.tripped) {
    // 压着的这一阵:离最后一次换边不到 GAP 的都不投;只有还在换边的事把这一阵续上,一边一直在报的事不续(钟往回拨了也放开)
    if (now - s.lastSwitch <= ADDON_LOOP_GAP_MS && now >= s.lastSwitch) {
      if (switched) { s.side = fromBase; s.lastSwitch = now }
      return false
    }
    s.tripped = false
    s.switches = 0
    s.run = 1
    s.warned = false
  }
  if (now - s.end > ADDON_LOOP_GAP_MS || now < s.end) { s.switches = 0; s.run = 1 } // 断过一次就从头数
  else if (switched) {
    // 换边之前那一边连着来了好几次 = 不是一来一回的绕法,从头数;一圈里一边来两三次的照样数
    s.switches = s.run >= ADDON_LOOP_SAME_SIDE_RESET ? 1 : s.switches + 1
    s.run = 1
  } else s.run++
  s.side = fromBase
  s.end = now
  if (s.switches >= ADDON_LOOP_LIMIT) {
    s.tripped = true
    s.lastSwitch = now
    if (!s.warned) {
      s.warned = true
      console.warn(`[amadeus] add-on "${addonId}" was woken by its two plugins in turn ${ADDON_LOOP_LIMIT} times, each within ${ADDON_LOOP_GAP_MS} ms: probably a loop, so its signals are held until things go quiet`)
    }
    return false
  }
  return true
}

/** 适配拓展这一次回调结束了(兜底阈值从这一刻起数「紧挨着」)。 */
export function addonDeliveryEnded(addonId: string): void {
  const s = loops.get(addonId)
  if (s && !s.tripped && s.entry === adapterBases.get(addonId)) s.end = Date.now()
}

/** 只给测试用。 */
export function resetAddonCauseForTest(): void {
  stack.length = 0
  windows.clear()
  loops.clear()
  adapterBases.clear()
}

/** 只给测试用:此刻的帧数和窗口数。 */
export function addonCauseStateForTest(): { frames: number; windows: number } {
  return { frames: stack.length, windows: windows.size }
}
