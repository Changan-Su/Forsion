/**
 * 防绕圈(插件拓展第 2 期第 5 步,2026-12-09;方案 11.3 末尾):适配拓展叠在两个插件上,一边的事让它去动另一边,
 * 另一边的事又让它回头动这一边,就会绕起来(闪卡记一笔 → 拓展在日历里记一笔 → 日历变了 → 拓展回头动闪卡 → …)。
 *
 * 宿主给每件事记上「这次是谁引起的」(`AddonSignalEvent.cause`:一串拓展的运行身份,最早的在前),投递时:
 *   ① 适配拓展自己引起的(它在链上)不再报回给它自己;
 *   ② 链长到 ADDON_CAUSE_DEPTH(4)不再投给任何适配拓展 —— 兜住两个不同的适配拓展互相绕(X:闪卡 → 日历,Y:日历 → 闪卡:
 *      X 引起的日历那件事链上是 [X],投给 Y;Y 引起的闪卡那件事链上是 [X, Y],X、Y 都在链上,谁也不投),
 *      和更长的一圈(三四个拓展串起来);
 *   ③ 兜底的阈值:同一个适配拓展被它两个原插件「轮流、紧挨着」叫醒(这一次的事来自另一边、离它上一次回调结束不到
 *      ADDON_LOOP_GAP_MS)连着 ADDON_LOOP_LIMIT 次 → 这一阵不再投给它(静下来 ADDON_LOOP_GAP_MS 之后恢复),开发日志说一句。
 *      ①② 认不出的那种绕法(原插件在拓展的回调结束很久之后才反应,链断了)靠它停下来。
 *
 * 「谁引起的」怎么算(在原插件**发起**那次宿主调用的那一刻取,只在有人听的那条路上取 —— signals.ts 的包装里,
 * 没人听时还是原样调、原样回):
 *   · 同步:宿主替拓展调它挂上去的那一步(attribution.ts 的 callAddonStep / runAddonStep,所有挂接都经这里)时压一帧;
 *     原插件在这一帧里同步做成的事,链 = 这一帧带进来的链 + 这个拓展(单原插件的拓展也压帧:链照样往下传,但它自己的投递一点不变)。
 *   · 异步(只对适配拓展):回调返回 promise 时,它落定之前(最多 ADDON_CAUSE_MAX_MS)和落定 / 同步返回之后 ADDON_CAUSE_TAIL_MS 内,
 *     它**另一边**原插件(不是叫醒它的那一边)做成的事也算它引起的。叫醒它的那一边照旧只认同步那一帧 —— 用户在那一边接着操作的事不算它的。
 * 只对适配拓展拦(①②③);单原插件拓展的投递和以前一样,只是事件上多一个 `cause`(有链才带)。
 *
 * 已知不覆盖(写进回报):原插件在回调结束 ADDON_CAUSE_TAIL_MS 之后才反应(比如经文件监视、隔了一次 IPC 的),链断了,只靠 ③ 的阈值;
 * 异步窗口里用户恰好在另一边做的事会被当成拓展引起的(不报给它);命令前后那一步、界面锚点、菜单项只压帧不拦(它们由用户 / Agent 触发)。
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
const adapterBases = new Map<string, { bases: readonly string[]; scope: EffectScope }>()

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
interface Window { addonId: string; chain: readonly string[]; from: string | undefined; bases: readonly string[]; until: number }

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
    if (w.until < now) { windows.delete(w); continue }
    if (w.from === baseId || !w.bases.includes(baseId)) continue
    out = merge(out, merge(w.chain, [w.addonId]))
  }
  return out
}

const thenable = (v: unknown): v is PromiseLike<unknown> =>
  !!v && (typeof v === 'object' || typeof v === 'function') && typeof (v as { then?: unknown }).then === 'function'

/** 宿主替拓展调它挂上去的那一步时包一层(attribution.ts):压一帧;适配拓展再开一段异步窗口。`cause` = 叫醒它的那件事的链;
 *  `hookId` = 哪一条挂接(据此知道是哪一边叫醒的它)。返回值、抛错原样。 */
export function withAddonCause<T>(ref: { addonId: string; hookId?: string; cause?: readonly string[] }, fn: () => T): T {
  const chain = ref.cause ?? []
  stack.push({ addonId: ref.addonId, chain })
  let out: T
  try {
    out = fn()
  } finally {
    stack.pop()
  }
  const adapter = adapterBases.get(ref.addonId)
  if (adapter) {
    const start = Date.now()
    const from = ref.hookId ? addonHooks.get(ref.hookId)?.baseId : undefined
    const w: Window = { addonId: ref.addonId, chain, from, bases: adapter.bases, until: start + ADDON_CAUSE_MAX_MS }
    windows.add(w)
    const settle = (): void => { w.until = Math.min(start + ADDON_CAUSE_MAX_MS, Date.now() + ADDON_CAUSE_TAIL_MS) }
    if (thenable(out)) {
      try { Promise.resolve(out).then(settle, settle) } catch { settle() }
    } else settle()
  }
  return out
}

// ── 投递那一刻(signals.ts flush) ───────────────────────────────────────────────

interface LoopState { side: string; end: number; alternations: number; tripped: boolean; warned: boolean }
const loops = new Map<string, LoopState>()

/** 要不要把原插件 `fromBase` 的这件事投给拓展 `addonId`。单原插件的拓展恒为 true(一点不变)。
 *  适配拓展:自己在链上 / 链太长 → 不投;被两边轮流紧挨着叫醒太多次 → 这一阵不投。投了的话记下这一次(兜底阈值要数)。 */
export function addonDeliveryAllowed(addonId: string, fromBase: string, cause: readonly string[] | undefined): boolean {
  if (!adapterBases.has(addonId)) return true
  if (cause?.includes(addonId)) return false
  if ((cause?.length ?? 0) >= ADDON_CAUSE_DEPTH) return false
  const now = Date.now()
  const s = loops.get(addonId)
  if (!s) { loops.set(addonId, { side: fromBase, end: now, alternations: 0, tripped: false, warned: false }); return true }
  const close = now - s.end <= ADDON_LOOP_GAP_MS
  if (s.tripped) {
    if (close) { s.end = now; return false } // 还在绕:接着不投,从这一刻再数安静的那一段
    s.tripped = false
    s.alternations = 0
    s.warned = false
  }
  if (!close) s.alternations = 0
  else if (s.side !== fromBase) s.alternations++
  s.side = fromBase
  s.end = now
  if (s.alternations >= ADDON_LOOP_LIMIT) {
    s.tripped = true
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
  if (s && !s.tripped) s.end = Date.now()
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
