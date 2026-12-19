import { create } from 'zustand'
import { UI_MODE, getView, layoutCoordinator, useSpaceStore, useWorkspace } from '@lcl/engine'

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
 *  fresh = 新装(不提示,Tangu Space 右栏缺省展开停在概览);pending = 升级(提示一次);done = 点过 / 关掉 / 已经在看概览 / 已替他展开过;
 *  unknown = 有布局键但一个都解析不了(读失败 ≠ 新装:不提示、不改开合)。 */
const SUMMARY_MOVED_KEY = 'forsion.summaryMoved.v1'
/** 升级用户补展开一次(12-19 用户点头的「默认值不覆盖用户设过的值」例外):本版第一次判,有能解析的存档布局 = pending,
 *  第一次把 Tangu 的已存布局还原上来时消费掉(右栏收着就展开停在概览;开着就不动),之后记 done、用户再收就记住。
 *  没存过布局 = done(新建布局本来就展开,不能等用户收了再替他展开);存档解析不了 = unknown;localStorage 读写不了 = 什么都不做。 */
const SUMMARY_OPENED_KEY = 'forsion.summaryOpened.v1'
type Verdict = 'fresh' | 'pending' | 'done' | 'unknown'
type OpenedVerdict = 'pending' | 'done' | 'unknown'

export function readSummaryMoved(): Verdict | null {
  try { return (localStorage.getItem(SUMMARY_MOVED_KEY) as Verdict | null) } catch { return null }
}
export function readSummaryOpened(): OpenedVerdict | null {
  try { return (localStorage.getItem(SUMMARY_OPENED_KEY) as OpenedVerdict | null) } catch { return null }
}

const detachedWindow = (): boolean => { try { return !!new URLSearchParams(location.search).get('window') } catch { return true } }

/** 存过布局没有:none = 一个布局键都没有;parsed = 至少一份能解析;broken = 有键但都解析不了。读不了 localStorage 就抛。 */
function savedLayouts(): 'none' | 'parsed' | 'broken' {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k && (k.startsWith('tangu2_layout') || k.startsWith('tangu2_named_layouts'))) keys.push(k) // 带 :account: 后缀,按前缀认
  }
  if (!keys.length) return 'none'
  // getItem 抛了 = 读不了,往外抛(调用方什么都不记);只有 JSON 解析失败才算「这份坏了」
  const raws = keys.map((k) => localStorage.getItem(k) || 'null')
  return raws.some((raw) => { try { return !!JSON.parse(raw) } catch { return false } }) ? 'parsed' : 'broken'
}

/** 启动早期调一次(registerTanguViews 里,布局还原 / 落盘之前)。已有结论不重判;独立窗口不判(它们的布局键另算)。 */
export function decideSummaryMoved(): void {
  try {
    if (typeof localStorage === 'undefined' || detachedWindow()) return
    const moved = localStorage.getItem(SUMMARY_MOVED_KEY), opened = localStorage.getItem(SUMMARY_OPENED_KEY)
    if (moved && opened) return
    const saved = savedLayouts()
    if (!moved) localStorage.setItem(SUMMARY_MOVED_KEY, saved === 'none' ? 'fresh' : saved === 'parsed' ? 'pending' : 'unknown')
    if (!opened) localStorage.setItem(SUMMARY_OPENED_KEY, saved === 'none' ? 'done' : saved === 'parsed' ? 'pending' : 'unknown')
  } catch { /* localStorage 读不了 = 不知道:什么都不记,也就不提示、不展开 */ }
}

/** Tangu 新建布局(含重置)右栏展开停在概览之后调:新装那份「不提示」的结论用掉,记成 done;
 *  主窗里升级补展开也算做过了(这份新布局已经是展开的,之后用户收了要记住,不能等下次还原再替他展开)。 */
export function consumeSummaryFresh(): void {
  try { if (readSummaryMoved() === 'fresh') localStorage.setItem(SUMMARY_MOVED_KEY, 'done') } catch { /* 写不进:无碍,fresh 本来就不提示 */ }
  if (detachedWindow()) return
  try { if (localStorage.getItem(SUMMARY_OPENED_KEY) === 'pending') localStorage.setItem(SUMMARY_OPENED_KEY, 'done') } catch { /* 写不进:下次还原时再判 */ }
}

export function markSummaryMovedSeen(): void {
  try { if (readSummaryMoved() === 'pending') localStorage.setItem(SUMMARY_MOVED_KEY, 'done') } catch { /* 写不进就下回再提示 */ }
}

/** Tangu Space 的 restored 钩子(已存布局刚还原上来)。升级补展开只做一次:先把 done 写进去,写不进就不展开(免得每次启动都展开)。
 *  右栏开着 = 不动(哪个标签在前台照旧);收着 = 展开、概览顶到前台(老存档的右栏 stash 里没有概览,showSideView 会补开),
 *  顺带把「概览搬到右栏了」提示记成看过。独立窗口 / 手机 / 概览没注册时不判也不消费。 */
export function backfillSummaryOpen(): void {
  if (!summaryAvailable() || detachedWindow()) return
  decideSummaryMoved() // 幂等;正常已在启动早期判过,不依赖注册顺序
  // 推到下一个宏任务:还原后右栏规则的对账(queueRightRules,微任务)先跑完 —— 它会把老存档里没有的概览补进暂存组首,
  // 之后再展开才和点胶囊(revealSummary)一样落在组首、停在概览;抢在它前面展开,概览会被追加到末尾、前台还是旧标签。
  const space = useSpaceStore.getState().activeSpaceId
  setTimeout(() => { if (useSpaceStore.getState().activeSpaceId === space) runBackfill() }, 0)
}
function runBackfill(): void {
  const ws = useWorkspace.getState()
  const api = ws.api
  if (!api || !getView(SUMMARY_VIEW)) return
  try { if (localStorage.getItem(SUMMARY_OPENED_KEY) !== 'pending') return } catch { return }
  // 右栏暂存里有还没注册的视图(插件还没就位):展开会把它连同位置丢掉,这回不动、也不消费,等下次还原再判
  // (收着的右栏面板有的停放在 Dockview 里、有的在暂存里,两处都看)
  const typeOf = (p: { params?: unknown }): { __type?: string; __loc?: string } => (p.params ?? {}) as { __type?: string; __loc?: string }
  if (!ws.rightVisible && (ws.stash.right.some((v) => !getView(v.type)) || api.panels.some((p) => typeOf(p).__loc === 'right' && !!typeOf(p).__type && !getView(typeOf(p).__type!)))) return
  try { localStorage.setItem(SUMMARY_OPENED_KEY, 'done') } catch { return } // 写不进就不展开,免得每次启动都展开
  if (ws.rightVisible) return // 还原时按存档同步写好的;存档的 visible 又是按真实面板记的
  // 用户把概览挪去了别处(主区 / 左栏):不去那边抢前台,右栏也不另开一份
  // (收着的右栏面板只是停放着,也在 api.panels 里,带 __loc=right,不算)
  if (api.panels.some((p) => typeOf(p).__type === SUMMARY_VIEW && typeOf(p).__loc !== 'right')) return
  markSummaryMovedSeen()
  // 展开右栏会把焦点组换成右栏;焦点原本在主区 / 左栏就放回去,免得对话焦点 / 组内 ⌃Tab 跟着跑到右栏。
  // 原本在右栏(停放着的旧前台,如大纲)的不还:还了会把它顶回右栏前台、盖掉概览(check:rightrules 9 抓到)
  const focused = api.activePanel
  const giveBack = focused && typeOf(focused).__loc !== 'right' ? focused : null
  ws.showSideView('right', SUMMARY_VIEW)
  if (giveBack && api.getPanel(giveBack.id) && api.activePanel !== giveBack) giveBack.api.setActive()
}
