/**
 * 过程行「正在做什么」的换字节奏。一步往往不到 1 秒,两步之间要等模型 2 秒左右:跟着事件逐个换字,
 * 人只看得到它在动作、汇总之间来回跳。这里决定一句话留多久:
 * - 说得出目的的话(命令说明、思考小标题)留得久,后面一闪而过的文件操作不顶掉它;
 * - 某个文件操作自己跑了一阵,或那句话已经挂了很久,才换成文件操作;
 * - 空档里接着显示上一句,空得久了才写「思考中」。
 */
import { useEffect, useRef, useState } from 'react'

/** intent = 说得出目的的话;step = 动作 + 文件名 / 命令;idle = 两步之间,没有正在跑的。 */
export type LineCandidate = { key: string; kind: 'intent' | 'step' | 'idle'; /** 要人处理的,立刻显示。 */ urgent?: boolean }

/** 目的句和文件操作至少留这么久;要人处理的、和目的句顶掉文件操作时不受这条限制。 */
export const LINE_MIN_MS = 1500
/** 文件操作要顶掉目的句、「思考中」要顶掉文件操作,得先持续这么久。 */
export const LINE_SETTLE_MS = 3000
/** 目的句从出现算起,最多挡这么久。 */
export const LINE_INTENT_MAX_MS = 10_000

export interface CalmState { shown: LineCandidate; shownAt: number; next: LineCandidate; nextAt: number }

/** 下一句什么时候可以换上来(毫秒时刻)。 */
function dueAt({ shown, shownAt, next, nextAt }: CalmState): number {
  if (next.urgent || shown.kind === 'idle') return nextAt
  const min = shownAt + LINE_MIN_MS
  if (next.kind === 'intent') return shown.kind === 'intent' ? min : nextAt
  if (shown.kind === 'intent') {
    const cap = shownAt + LINE_INTENT_MAX_MS
    return Math.max(min, next.kind === 'idle' ? cap : Math.min(nextAt + LINE_SETTLE_MS, cap))
  }
  return next.kind === 'idle' ? Math.max(min, nextAt + LINE_SETTLE_MS) : min
}

/** 走一步。wait = 还要等多久才换;没有就是已经显示着最新的一句。 */
export function stepCalm(prev: CalmState | null, latest: LineCandidate, now: number): { state: CalmState; wait?: number } {
  // 还在排队的目的句,自己那一步先做完了也照样要显示出来,不被空档冲掉
  const queued = prev && prev.next.kind === 'intent' && prev.next.key !== prev.shown.key
  const cand = queued && latest.kind === 'idle' ? prev.next : latest
  const show = (): { state: CalmState } => ({ state: { shown: cand, shownAt: now, next: cand, nextAt: now } })
  if (!prev) return show()
  // 同一步补出了说明:原地更新,不重新计时
  if (cand.key === prev.shown.key) return { state: { shown: cand, shownAt: prev.shownAt, next: cand, nextAt: now } }
  const state = { ...prev, next: cand, nextAt: cand.key === prev.next.key ? prev.nextAt : now }
  const wait = dueAt(state) - now
  return wait > 0 ? { state, wait } : show()
}

/** 传 null = 不接管(这一组不是正在写的最后一块),状态清掉。 */
export function useCalmLine(cand: LineCandidate | null, o: { initial?: LineCandidate; stale: (shown: LineCandidate) => boolean }): LineCandidate | null {
  const ref = useRef<CalmState | null>(null)
  const mounted = useRef(false)
  const [, tick] = useState(0)
  const now = Date.now()
  if (!mounted.current && cand && o.initial) ref.current = { shown: o.initial, shownAt: now, next: o.initial, nextAt: now }
  mounted.current = true
  if (ref.current && o.stale(ref.current.shown)) ref.current = null
  const out = cand ? stepCalm(ref.current, cand, now) : null
  ref.current = out?.state ?? null
  const due = out?.wait === undefined ? undefined : now + out.wait
  useEffect(() => {
    if (due === undefined) return
    const id = setTimeout(() => tick((n) => n + 1), Math.max(0, due - Date.now()))
    return () => clearTimeout(id)
  }, [due])
  return out?.state.shown ?? null
}
