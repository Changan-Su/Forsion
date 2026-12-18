import { create } from 'zustand'
import { UI_MODE, useWorkspace } from '@lcl/engine'

/** 右栏「概览」视图(原对话右侧的卡片栈,2026-12-18 搬进原生右栏)。
 *  视图本身只画一个宿主节点登记在这里;主区前台那一格 ChatView 把 TaskSummary 用 portal 画进来
 *  (props / context / 按会话的开合都留在那一格,不重写取数)。 */
export const SUMMARY_VIEW = 'tangu-summary'
/** 概览注册与否、进不进 Tangu Space 右栏缺省,同一个谓词:手机 / 原生手机包不要(单列共用 rightRules,usable 把它滤掉)。 */
export const summaryAvailable = (): boolean => UI_MODE !== 'mobile' && !(typeof window !== 'undefined' && window.tangu?.mobile)

interface SummaryHostState {
  /** 视图挂着的宿主节点(没开概览 = null)。 */
  host: HTMLElement | null
  /** 一次性滚动令牌:点对话里的胶囊展开概览后,滚到哪张卡(data-card);视图挂好后消费掉。 */
  scroll: { card: string; n: number } | null
}

export const useSummaryHost = create<SummaryHostState>(() => ({ host: null, scroll: null }))

export function setSummaryHost(el: HTMLElement | null): void {
  if (useSummaryHost.getState().host !== el) useSummaryHost.setState({ host: el })
}

type Side = { rightVisible: boolean; rightTabs: ReadonlyArray<{ type: string; active: boolean }> }
/** 概览在前台 = 右栏展开着、右栏那组的前台是概览。从 workspace 推,不看宿主挂没挂
 *  (dockview 不在前台的面板可能卸载也可能只是藏着;收起补间那 ~200ms rightVisible 已 false,面板还在)。 */
export const summaryInFront = (s: Side): boolean => s.rightVisible && s.rightTabs.some((t) => t.type === SUMMARY_VIEW && t.active)
export function useSummaryInFront(): boolean { return useWorkspace((s) => summaryInFront(s as unknown as Side)) }

let seq = 0
/** 用户点了对话里的胶囊:展开右栏 + 概览顶到前台 + 滚到 `card`。只给用户操作调,Agent 侧事件永不调。
 *  同 detailsSubject.revealRight:收起补间期间 rightVisible 已是 false、面板却还在 —— 等它收完再展开;
 *  收起态的视图在 stash 里,先 toggle 恢复那一份再 openView(直接 openView 会另开一份)。 */
export function revealSummary(card?: string, retries = 5): void {
  if (card) useSummaryHost.setState({ scroll: { card, n: ++seq } })
  const ws = useWorkspace.getState()
  const closing = !ws.rightVisible && !!ws.api?.panels.some((p) => p.params?.__loc === 'right')
  if (closing && retries > 0) { setTimeout(() => revealSummary(undefined, retries - 1), 120); return }
  if (!ws.rightVisible) ws.toggleSidebar('right')
  useWorkspace.getState().openView(SUMMARY_VIEW, {}, 'right')
}

/** 视图挂好、卡也画出来之后调:只滚 .t2-tsum 本身(scrollIntoView 会连带滚 overflow:hidden 的祖先)。 */
export function consumeSummaryScroll(host: HTMLElement): boolean {
  const tok = useSummaryHost.getState().scroll
  if (!tok) return true
  const st = host.querySelector<HTMLElement>('.t2-tsum')
  const card = st?.querySelector<HTMLElement>(`:scope > [data-card="${CSS.escape(tok.card)}"]`)
  if (!st || !card || card.offsetParent === null) return false
  const top = card.getBoundingClientRect().top - st.getBoundingClientRect().top + st.scrollTop - 8
  st.scrollTo({ top: Math.max(0, top) })
  useSummaryHost.setState({ scroll: null })
  return true
}
