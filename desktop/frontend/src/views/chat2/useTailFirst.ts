import { startTransition, useDeferredValue, useEffect, useMemo, useState } from 'react'

export const TAIL_FIRST = 12
const TAIL_STEP = 12
/** 长对话先挂最后 `TAIL_FIRST` 条,其余在浏览器空闲时一批批补到上面(手机 10-11 起;桌面 / 网页 10-16 起,
 *  长内容渲染方案 —— 那边 400 条一次挂完要卡半秒多)。
 *  一次挂完 60 条是一整段同步渲染(2026-10-11 实测:中端手机速度下卡住约 1 秒,期间页面不出帧也不响应);
 *  分批之后每批之间都让出帧。人落在对话底部,先看到的本来就是最后几条;补上面的那几批时,钉在底部的由吸底逻辑
 *  接着钉住,已经往上翻的由浏览器的滚动锚定保持不动。`enabled` 为假(正要跳到某条消息)时原样全挂。
 *  同一页补齐或跳转后始终整页显示，避免新消息到来时卸掉选区和已展开的内容。 */
export function useTailFirst<T>(items: T[], sessionId: string | null, enabled: boolean, deferFirstBatch: boolean): T[] {
  // A → B → A 会重新挂载正文。B 太短或还没来得及补页时，不能沿用上一次 A 的进度。
  const visit = useMemo(() => ({ sessionId, whole: false, synchronous: false }), [sessionId])
  const [shown, setShown] = useState({ visit, count: TAIL_FIRST })
  const count = shown.visit === visit ? shown.count : TAIL_FIRST
  const whole = !enabled || visit.whole || (items.length > 0 && count >= items.length)
  // 单列壳把首批长消息放进可让路的渲染，列表点按可以先提交滑页导航。
  // 只延期首批的会话标识。已经显示的消息、短会话和明确的跳转继续读取当前数据。
  const requestedTail = deferFirstBatch && visit.sessionId && !visit.synchronous && !whole && items.length > count ? visit : null
  const readyTail = useDeferredValue(requestedTail, null)
  const waitingForTail = requestedTail !== null && readyTail !== requestedTail
  useEffect(() => {
    if (whole) { visit.whole = true; return }
    if (!items.length || waitingForTail) return
    // 宽屏已经同步画出的首批，旋转到窄屏时继续显示。
    if (!deferFirstBatch) visit.synchronous = true
    const grow = (): void => startTransition(() => setShown({ visit, count: count + TAIL_STEP }))
    if (typeof requestIdleCallback !== 'function') { const timer = window.setTimeout(grow, 32); return () => window.clearTimeout(timer) }
    const idle = requestIdleCallback(grow, { timeout: 200 })
    return () => cancelIdleCallback(idle)
  }, [whole, count, visit, items.length, waitingForTail, deferFirstBatch])
  return waitingForTail ? [] : whole ? items : items.slice(items.length - count)
}
