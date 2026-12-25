/**
 * HTML 卡渲染回执的客户端一侧(#1089)。SketchCard 只管把卡里报来的 visible / ready / error / cancelled 交到这里;
 * 发不发、发给哪条 run 由这里定 —— SketchCard 因此不 import store / service(笔记里的交互块也用它,那个包不该拖进会话层)。
 *
 * - 只有**本窗口直播中**的卡才回报:tanguSlice 在 tool_result 到达、确认这条 run 归本窗口时 markLiveSketch。
 *   历史回放、笔记、别的窗口发起的 run、重新加载(rev > 0,SketchCard 那边就不交过来)一律不发。
 * - 每张卡每个 phase 只发一次;终态(ready / error / cancelled)只发一个,之后的一概丢掉。
 * - first-visible 可能先于 tool_result(草稿卡边流式边画):先记下(有界,50 条),markLiveSketch 时带 beforeAccept 补发。
 * - cancelled(卡还没出结果就卸载了)晚一点才发:同一张卡紧接着又挂上来(父层重排)报出 ready / error 的,以那个为准。
 * - 真正的发送(POST /inquiries/rr_<callId>)由 tanguSlice 装的 sink 做;没装 sink(笔记包、测试)= 什么都不发。
 */

export type SketchReceiptPhase = 'first-visible' | 'ready' | 'error' | 'cancelled'

export interface SketchReceiptDetails {
  stage?: string
  message?: string
  count?: number
  rev?: number
  blank?: boolean
}

export interface SketchReceiptBody extends SketchReceiptDetails {
  phase: SketchReceiptPhase
  beforeAccept?: boolean
}

export interface LiveSketchRun {
  runId: string
  sessionId: string
  /** 引擎那头的工具调用 id(回执 URL 用它)。本模块的表另按 sketchReceiptKey 记,见下。 */
  callId: string
}

/** 表的键 = 卡所在的「会话:消息」+ 调用 id。不能只用调用 id:没给 id 的 provider 每条 run 第一张卡都叫 call_0,
 *  同会话里的历史卡会把自己的 first-visible / 报错 / cancelled 记到直播那张头上(评审 12-11 P3)。 */
export const sketchReceiptKey = (scope: string, callId: string): string => `${scope}\u0000${callId}`

export type SketchReceiptSink = (run: LiveSketchRun, callId: string, body: SketchReceiptBody) => void

const TERMINAL: ReadonlySet<SketchReceiptPhase> = new Set(['ready', 'error', 'cancelled'])
const EARLY_MAX = 50
// 要比卡内运行时最晚的结论(空白宽限:初始化后 2s 再加一拍)更晚:卸了马上又挂上的新实例报的 blank 得赶在旧实例的 cancelled 之前(评审 12-11)
export const CANCEL_DELAY_MS = 2500

let sink: SketchReceiptSink | null = null
/** 键(sketchReceiptKey;下面各表同)→ 它所属的直播 run。参数名沿用 callId,传的都是键。 */
const live = new Map<string, LiveSketchRun>()
/** callId → 已发过的 phase。 */
const sent = new Map<string, Set<SketchReceiptPhase>>()
/** 还没 markLiveSketch 就先看得见的卡:callId → 那次 visible 的细节(有界)。 */
const early = new Map<string, SketchReceiptDetails>()
/** 还没发出去的 cancelled:callId → 定时器。 */
const cancels = new Map<string, ReturnType<typeof setTimeout>>()
// An edit can be waiting for its HTML before any iframe exists. Two panels may show the same call.
const editViews = new Map<string, Set<symbol>>()
const dropCancel = (callId: string): void => {
  const t = cancels.get(callId)
  if (t !== undefined) { clearTimeout(t); cancels.delete(callId) }
}

export function setSketchReceiptSink(fn: SketchReceiptSink | null): void {
  sink = fn
}

/** 只留认识的字段、限长:真正的消毒在引擎(routes/approvals.ts rr_ 分支),这里只是别把大块东西往外送。 */
function pick(d: SketchReceiptDetails): SketchReceiptDetails {
  const out: SketchReceiptDetails = {}
  if (typeof d.stage === 'string' && d.stage) out.stage = d.stage.slice(0, 16)
  if (typeof d.message === 'string' && d.message) out.message = d.message.slice(0, 300)
  if (typeof d.count === 'number' && Number.isFinite(d.count)) out.count = Math.max(0, Math.min(99, Math.trunc(d.count)))
  if (typeof d.rev === 'number' && Number.isFinite(d.rev)) out.rev = Math.max(0, Math.trunc(d.rev))
  if (d.blank === true) out.blank = true
  return out
}

function emit(run: LiveSketchRun, callId: string, phase: SketchReceiptPhase, details: SketchReceiptDetails, beforeAccept = false): void {
  let done = sent.get(callId)
  if (!done) { done = new Set(); sent.set(callId, done) }
  if (done.has(phase) || [...done].some((p) => TERMINAL.has(p))) return
  done.add(phase)
  try {
    sink?.(run, run.callId, { phase, ...pick(details), ...(beforeAccept ? { beforeAccept: true } : {}) })
  } catch { /* 回执是附加能力,发送失败不影响卡 */ }
}

/** tool_result 到达、这条 run 归本窗口:这张卡从此回报。 */
export function markLiveSketch(callId: string, run: LiveSketchRun, savedEdit = false): void {
  if (!callId || !run.runId || live.has(callId)) return
  live.set(callId, run)
  // The user may have left before the tool result arrived. A mounted view takes over this pending receipt.
  if (savedEdit && !editViews.has(callId)) reportSketchReceipt(callId, 'cancelled')
  const visible = early.get(callId)
  if (visible) {
    early.delete(callId)
    emit(run, callId, 'first-visible', visible, true)
  }
}

/** Track the whole edit, including the read before SketchFrame mounts. */
export function watchSketchEdit(key: string, superseded: boolean): (() => void) | undefined {
  if (settled(key)) return
  if (superseded) { cancelIfGone(key); return }
  // Subscribing can precede markLiveSketch when React flushes the store change synchronously.
  const views = editViews.get(key) ?? new Set<symbol>()
  const view = Symbol()
  views.add(view)
  editViews.set(key, views)
  dropCancel(key)
  return () => {
    if (!views.delete(view) || views.size || editViews.get(key) !== views) return
    editViews.delete(key)
    cancelIfGone(key)
  }
}

function cancelIfGone(key: string): void {
  const run = live.get(key)
  if (!run || settled(key)) return
  // React can replace a view within one commit, including during Strict Mode's effect replay.
  queueMicrotask(() => {
    if (live.get(key) !== run || editViews.has(key) || settled(key)) return
    dropCancel(key)
    emit(run, key, 'cancelled', {})
  })
}

function settled(key: string): boolean {
  const phases = sent.get(key)
  return !!phases && [...phases].some(phase => TERMINAL.has(phase))
}

/** run 收尾:它名下的卡不再回报(引擎那头也已经关了,再发只会拿 410)。 */
export function forgetSketchRun(runId: string): void {
  for (const [callId, run] of live) {
    if (run.runId !== runId) continue
    live.delete(callId)
    sent.delete(callId)
    editViews.delete(callId)
    dropCancel(callId)
  }
}

/** SketchCard 报来的一次状态。不是直播中的卡:first-visible 先记着,其余直接丢。 */
export function reportSketchReceipt(callId: string, phase: SketchReceiptPhase, details: SketchReceiptDetails = {}): void {
  if (!callId) return // 卡没有所属消息(笔记里的块、没给 stateScope):不是对话里的直播卡
  const run = live.get(callId)
  if (run && phase === 'cancelled') {
    if (editViews.has(callId) || settled(callId)) return
    if (!cancels.has(callId)) cancels.set(callId, setTimeout(() => { cancels.delete(callId); const r = live.get(callId); if (r) emit(r, callId, 'cancelled', details) }, CANCEL_DELAY_MS))
    return
  }
  if (run) { if (TERMINAL.has(phase)) dropCancel(callId); emit(run, callId, phase, details); return }
  if (phase !== 'first-visible' || early.has(callId)) return
  if (early.size >= EARLY_MAX) {
    const oldest = early.keys().next().value
    if (oldest !== undefined) early.delete(oldest)
  }
  early.set(callId, details)
}

export function resetSketchReceiptsForTest(): void {
  sink = null
  for (const t of cancels.values()) clearTimeout(t)
  cancels.clear()
  editViews.clear()
  live.clear()
  sent.clear()
  early.clear()
}
