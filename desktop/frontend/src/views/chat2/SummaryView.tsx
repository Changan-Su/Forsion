import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { activeMainPanel, useWorkspace } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { consumeSummaryScroll, setSummaryHost, useSummaryHost, useSummaryInFront } from '../../stores/summaryHost'

registerMessages({
  'tsum.view': { zh: '概览', en: 'Summary' },
  'tsum.empty': { zh: '这次对话的进度、产物和 Desk 会出现在这里', en: 'Progress, outputs and the Desk for this chat will show up here' },
  'tsum.moved': { zh: '概览搬到右栏了', en: 'Summary moved to the right panel' },
  'tsum.movedDismiss': { zh: '不再提示', en: 'Dismiss' },
})

/** 右栏「概览」视图:只画宿主节点 + 空态。卡片栈由主区前台那一格 ChatView 用 portal 画进宿主(SummaryPortal)。
 *  空态靠 CSS 判(宿主里没有在场的卡就露出来),主人不在 / 新对话一张卡都没有都是这一行。 */
export function SummaryView() {
  const { t } = useI18n()
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const ref = useCallback((node: HTMLDivElement | null) => setEl(node), [])
  useEffect(() => { setSummaryHost(el); return () => { if (useSummaryHost.getState().host === el) setSummaryHost(null) } }, [el])
  const front = useSummaryInFront()
  const scroll = useSummaryHost((s) => s.scroll)
  // 一次性滚动令牌:视图挂好、卡画出来之后消费;等不到(卡没了)几帧后丢掉,别留着下回乱滚
  useEffect(() => {
    if (!scroll || !el || !front) return
    let n = 0, raf = 0
    const tick = (): void => {
      if (consumeSummaryScroll(el)) return
      if (++n > 30) { useSummaryHost.setState({ scroll: null }); return }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [scroll, el, front])
  return (
    <div className="t2-summary-pane" data-testid="summary-view">
      <div ref={ref} className="t2-summary-host" />
      <div className="t2-summary-empty">{t('tsum.empty')}</div>
    </div>
  )
}

/** 这一格 ChatView 是不是概览的主人:主区前台那一格(钉住的会话、分屏都跟主区当前那格,口径同 detailsSubject.mainSessionIdNow)。
 *  子会话面板、mini、侧栏对话(chat-panel)永不当主人 —— 调用方先滤掉。 */
export function useSummaryOwner(leafId: string, eligible: boolean): boolean {
  return useWorkspace((s) => eligible && !!s.api && activeMainPanel(s.api)?.id === leafId)
}

/** 把卡片栈画进右栏宿主。portal 里的合成事件会沿 React 树冒泡回 ChatView 根:那边的引用落区处理按 DOM 判
 *  (inChat),这里**不** stopPropagation(会连原生冒泡一起停,document 上的文件拖放守卫就接不到)。
 *  外层保留 .t2-rail:TaskSummary 的 fitCards / summaryMotion 量的是栈的父节点。 */
export function SummaryPortal({ sessionId, children, panel }: { panel?: React.ReactNode; sessionId: string | null; children: React.ReactNode }) {
  const host = useSummaryHost((s) => s.host)
  if (!host) return null
  return createPortal(
    <><div className="t2-rail" data-session={sessionId ?? undefined}>{children}</div>{panel}</>,
    host,
  )
}

/** 卡片栈落在哪:有右栏「概览」的环境 portal 进右栏宿主;没注册概览的环境(单列 / 平板 / 手机)照搬家前的样子
 *  内联在对话列里(.t2-rail--inline:≥760 才出来、正文让位;`off` = 画布 / 审阅开着,卡片收起)。 */
export function SummarySlot({ inline, off, sessionId, children, panel }: { panel?: React.ReactNode; inline: boolean; off: boolean; sessionId: string | null; children: React.ReactNode }) {
  if (inline) return <div className="t2-rail t2-rail--inline" data-off={off ? '' : undefined}>{children}</div>
  return <SummaryPortal sessionId={sessionId} panel={panel}>{children}</SummaryPortal>
}
