import { create } from 'zustand'
import { UI_MODE, layoutCoordinator, useSpaceStore, useWorkspace } from '@lcl/engine'

/** 右栏「概览」视图(原对话右侧的卡片栈,2026-12-18 搬进原生右栏)。
 *  视图本身只画一个宿主节点登记在这里;主区前台那一格 ChatView 把 TaskSummary 用 portal 画进来
 *  (props / context / 按会话的开合都留在那一格,不重写取数)。 */
export const SUMMARY_VIEW = 'tangu-summary'
/** 概览注册与否、进不进 Tangu Space 右栏缺省,同一个谓词:手机 / 原生手机包不要(单列共用 rightRules,usable 把它滤掉)。 */
export const summaryAvailable = (): boolean => UI_MODE !== 'mobile' && !(typeof window !== 'undefined' && window.tangu?.mobile)

interface SummaryHostState {
  /** 视图挂着的宿主节点(没开概览 = null)。 */
  host: HTMLElement | null
  /** 一次性滚动令牌:点对话里的胶囊展开概览后,滚到哪张卡(data-card);视图挂好后消费掉。
   *  带发起的会话和时刻:宿主里画的不是这个会话(分屏另一格 / 切了会话)或过了 SCROLL_TTL 就丢掉,不留着下回乱滚。 */
  scroll: { card: string; n: number; sessionId: string | null; at: number } | null
}

export const useSummaryHost = create<SummaryHostState>(() => ({ host: null, scroll: null }))
const SCROLL_TTL = 4000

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
 *  `sessionId` = 发起胶囊所在的会话。老的补间收起(没挂布局协调器)期间 rightVisible 已 false、面板却还在 —— 等它收完再展开;
 *  协调器在时收起的面板只是停放,toggle 当场接回,不用等。收起态的视图在 stash 里,先 toggle 恢复那一份再 openView(直接 openView 会另开一份)。
 *  等待中途换了 Space 就作废(别在新 Space 里开概览)。 */
export function revealSummary(card?: string, sessionId: string | null = null): void {
  if (card) useSummaryHost.setState({ scroll: { card, n: ++seq, sessionId, at: Date.now() } })
  const space = useSpaceStore.getState().activeSpaceId
  const attempt = (retries: number): void => {
    if (useSpaceStore.getState().activeSpaceId !== space) return
    const ws = useWorkspace.getState()
    const closing = !ws.rightVisible && !layoutCoordinator(ws.api) && !!ws.api?.panels.some((p) => p.params?.__loc === 'right')
    if (closing && retries > 0) { setTimeout(() => attempt(retries - 1), 120); return }
    if (!ws.rightVisible) ws.toggleSidebar('right')
    useWorkspace.getState().openView(SUMMARY_VIEW, {}, 'right')
  }
  attempt(5)
}

/** 宿主里画的是不是发起的那个会话(.t2-rail 带 data-session)。分屏点了另一格的胶囊,主人换手前那一两帧画的还是旧格:不消费,等。 */
function tokenSessionShown(host: HTMLElement, tok: NonNullable<SummaryHostState['scroll']>): boolean {
  const shown = host.querySelector<HTMLElement>(':scope > .t2-rail')?.dataset.session ?? null
  return tok.sessionId === null || shown === tok.sessionId
}

/** 视图挂好、卡也画出来之后调:只滚 .t2-tsum 本身(scrollIntoView 会连带滚 overflow:hidden 的祖先)。 */
export function consumeSummaryScroll(host: HTMLElement): boolean {
  const tok = useSummaryHost.getState().scroll
  if (!tok) return true
  if (Date.now() - tok.at > SCROLL_TTL) { useSummaryHost.setState({ scroll: null }); return true } // 过期:丢掉
  if (!tokenSessionShown(host, tok)) return false
  const st = host.querySelector<HTMLElement>('.t2-tsum')
  const card = st?.querySelector<HTMLElement>(`:scope > [data-card="${CSS.escape(tok.card)}"]`)
  if (!st || !card || card.offsetParent === null) return false
  const top = card.getBoundingClientRect().top - st.getBoundingClientRect().top + st.scrollTop - 8
  st.scrollTo({ top: Math.max(0, top) })
  useSummaryHost.setState({ scroll: null })
  return true
}

/** 「概览搬到右栏了」一次性提示:本版第一次启动、布局落盘之前判一次有没有存过布局,结论记在这个键里。
 *  fresh = 新装(不提示,Tangu Space 右栏缺省展开停在概览);pending = 升级(提示一次);done = 点过 / 关掉 / 已经在看概览;
 *  unknown = 有布局键但一个都解析不了(读失败 ≠ 新装:不提示、不改开合)。 */
const SUMMARY_MOVED_KEY = 'forsion.summaryMoved.v1'
type Verdict = 'fresh' | 'pending' | 'done' | 'unknown'

export function readSummaryMoved(): Verdict | null {
  try { return (localStorage.getItem(SUMMARY_MOVED_KEY) as Verdict | null) } catch { return null }
}

/** 启动早期调一次(registerTanguViews 里,布局还原 / 落盘之前)。已有结论不重判;独立窗口不判(它们的布局键另算)。 */
export function decideSummaryMoved(): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (new URLSearchParams(location.search).get('window')) return
    if (localStorage.getItem(SUMMARY_MOVED_KEY)) return
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && (k.startsWith('tangu2_layout') || k.startsWith('tangu2_named_layouts'))) keys.push(k) // 带 :account: 后缀,按前缀认
    }
    let verdict: Verdict = 'fresh'
    if (keys.length) {
      const parsed = keys.some((k) => { try { return !!JSON.parse(localStorage.getItem(k) || 'null') } catch { return false } })
      verdict = parsed ? 'pending' : 'unknown'
    }
    localStorage.setItem(SUMMARY_MOVED_KEY, verdict)
  } catch { /* localStorage 读不了 = 不知道:什么都不记,也就不提示、不展开 */ }
}

/** 新装(从没存过布局):Tangu Space 右栏缺省展开、停在概览。结论留到用掉为止(第一次启动没进 Tangu 也不丢),
 *  用过一次就记成 done —— 日后布局读坏了重建缺省时不再替用户展开。 */
export const summaryFreshInstall = (): boolean => { decideSummaryMoved(); return readSummaryMoved() === 'fresh' } // 幂等:不依赖注册顺序
export function consumeSummaryFresh(): void {
  try { if (readSummaryMoved() === 'fresh') localStorage.setItem(SUMMARY_MOVED_KEY, 'done') } catch { /* 写不进:下回还按新装展开一次 */ }
}

export function markSummaryMovedSeen(): void {
  try { if (readSummaryMoved() === 'pending') localStorage.setItem(SUMMARY_MOVED_KEY, 'done') } catch { /* 写不进就下回再提示 */ }
}
