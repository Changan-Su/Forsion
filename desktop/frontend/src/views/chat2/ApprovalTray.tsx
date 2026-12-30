/**
 * 输入框上方的托盘:等你拍板的东西都攒在这里(借 Claude Code / Codex),不再插在聊天流里打断阅读 ——
 * 权限审批、Agent 的提问(ask_user)、计划审阅的拍板区(计划正文仍在流里的计划卡上)。
 * 状态不搬家 —— 它们仍挂在各自的消息上(持久化回放 / 兑现 / turn_boundary 的 keep 都钉在那),
 * 托盘只是「本会话所有 pending」的另一个视图:选中的一项(缺省最早那项)展开,其余缩成一行,点哪行展开哪行。
 * 10-23 起(方案「待确认卡片」B)它是一叠卡:聊天里跟在最新内容后面(画布模式 / 预览仍在输入框上方),只露最上面一张,
 * 后面几张露出卡沿;头行写「还有 审批 1 · 提问 1」,‹ › 换卡。任务卡(```forsion-task)作为第四类垫在最后。
 * 交互卡片(要你点 / 答的)一律进这里,内容卡片(Intelligent UI、白板、清单、插件结果卡)留在产出它的那条消息上;
 * Muse 私聊里它后台排队的审批与它提的待办也在这里(10-23)。
 */
import { reducedMotion } from '@lcl/engine'
import { SPOOF_RE } from '../../components/approvalText'
import { Component, createRef, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowDown, ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react'
import type { TodoItem } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { ApprovalRequest } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { ApprovalCard, approvalHead, tableQuestion } from '../../components/ApprovalCard'
import { InquiryCard, PlanDecision, PLAN_REJECT, PLAN_REVISION_MARK, isPlanApproveHead } from '../../components/InquiryCard'
import { CardTop, ChoiceDeck, type ChoiceDeckState } from '../../components/ChoiceRows'
import { motion } from '../../theme/motionTokens'
import { registerMessages, useI18n } from '../../i18n'
import type { TrayItem } from './approvalQueue'
import { INQUIRY_SKIPPED_ANSWER } from '../../../../../tangu-agent/src/contracts/approvalQueue'
import { sendInquiryAnswer } from './inquiryDrafts'
import type { PendingCreation, PendingHuman, PendingTask } from './pendingTasks'
import { useFocusedTicket, type PendingVideo } from './videoTickets'
import { VideoTicketCard, videoWhy } from './VideoCards'
import { HumanUpdateCard } from '../../components/HumanUpdateCard'
import { CreationCardView } from './CreationCards'
import { useApp } from '../../stores/appStore'
import { TaskCards, doneTextOf, taskCardWhy } from './TaskCards'
import type { MessageHandlers } from './EditorialMessage'
import { ApprovalCard as MuseApprovalCard } from '../inbox/InboxBody'
import { MuseTodoCards, museApprovalSettled, type MuseApprovalItem } from './MuseDm'
import { MuseDeckCard, type MuseCardItem } from './MuseCards'
import '../../tangu/messages'
import { engineSessionActions, pluginText } from '../../amadeus/plugins/tanguSeam'
import type { EngineNoticeUi } from '../../tangu/store/tanguSlice'

registerMessages({
  'approval.tray.label': { zh: '等你处理的事项', en: 'Items waiting for you' },
  'approval.tray.prev': { zh: '上一件', en: 'Previous' },
  'approval.tray.next': { zh: '下一件', en: 'Next' },
  'approval.pill': { zh: '{n} 件等你', en: '{n} waiting for you' },
  'approval.tray.fromChild': { zh: '「{title}」要你批准', en: '“{title}” needs your approval' },
})

/** 外部引擎在别处等你批准(融合插件:DSH 的审批在工作台里等着):一句话 + 插件登记的对话菜单项当按钮(「打开工作台」)。 */
export interface EngineNoticeItem { kind: 'notice'; id: string; messageId: string; notice: EngineNoticeUi; engineId?: string; agentSlug?: string }

/** Agent 私聊里分出去的子会话在等你批准(私聊聊天化第二步,12-19 用户选 B:审批卡直接出在私聊里,权限不放宽)。
 *  审批仍挂在子会话自己的消息上、按子会话的 run 兑现;私聊只是多了一个看得见、点得着的地方。 */
export interface ChildApprovalItem { kind: 'child-approval'; id: string; messageId: string; childId: string; childTitle: string; req: ApprovalRequest }

/** 卡片堆里的一项:挡着 agent 的(审批 / 提问 / 计划,Muse 的后台审批)在前;不挡的(任务卡、协作请求、作品卡、视频卡)垫底。 */
export type DeckItem = TrayItem | MuseApprovalItem | PendingTask | PendingHuman | PendingCreation | PendingVideo | MuseCardItem | EngineNoticeItem | ChildApprovalItem

/** 挡着 agent(或 Muse)往下走的:来了就顶到最上面。 */
const blocks = (i: DeckItem): boolean => i.kind !== 'task' && i.kind !== 'human' && i.kind !== 'creation' && i.kind !== 'video' && i.kind !== 'muse-card'

const ARM_MS = 350

const sentBySession = new Map<string, Set<string>>()
function sentLocks(sessionId?: string): Set<string> {
  const k = sessionId ?? ''
  let hit = sentBySession.get(k)
  if (!hit) { hit = new Set(); sentBySession.set(k, hit) }
  return hit
}

/** 已送出那一项选的是哪一行(编号行留下那一行):跟 sentLocks 一起按会话放在模块里,重挂不丢;没送达解锁时清掉。 */
const chosenBySession = new Map<string, Map<string, string>>()
function chosenLocks(sessionId?: string): Map<string, string> {
  const k = sessionId ?? ''
  let hit = chosenBySession.get(k)
  if (!hit) { hit = new Map(); chosenBySession.set(k, hit) }
  return hit
}

type Sent = void | boolean | 'gone' | Promise<boolean | 'gone' | void>

/** 卡片堆在不在场(ChatView 用):同一个会话里从空到有 = 刚来的(fresh,卡位高度从 0 补上来);从有到空 = 正在离开
 *  (leaving,再留 LEAVE_MS 放完退场)。换会话、恢复的不算 —— 动效规矩 6「新建、恢复都不做入场,只有刚刚发生的才动」,
 *  也免得上一个会话的卡片堆在下一个会话里退一遍场。 */
export function useDeckPresence<T>(items: T[], sessionKey: string): { items: T[]; leaving: boolean; fresh: boolean } {
  const st = useRef<{ key: string; last: T[]; had: boolean; freshAt: number; leaveAt: number }>({ key: sessionKey, last: items, had: items.length > 0, freshAt: 0, leaveAt: 0 })
  const [, tick] = useState(0)
  const s = st.current
  if (s.key !== sessionKey) { s.key = sessionKey; s.last = items; s.had = items.length > 0; s.freshAt = 0; s.leaveAt = 0 }
  if (items.length) {
    if (!s.had) s.freshAt = Date.now()
    s.had = true; s.last = items; s.leaveAt = 0
  } else if (s.had) { s.had = false; s.freshAt = 0; s.leaveAt = Date.now() }
  const leaving = !items.length && !!s.leaveAt && Date.now() - s.leaveAt < LEAVE_MS
  useEffect(() => {
    if (!leaving) return
    const h = setTimeout(() => tick((n) => n + 1), LEAVE_MS + 20)
    return () => clearTimeout(h)
  }, [leaving])
  // fresh 只管刚出现那一下(之后画布切换把卡片堆挪个地方重挂,不再从 0 长一遍)
  return { items: leaving ? s.last : items, leaving, fresh: !!s.freshAt && Date.now() - s.freshAt < 1000 }
}
const LEAVE_MS = 240

/** el.animate 的兜底:没有 Web Animations(单测环境)就当没有动画,调用方直接落到终态。 */
const play = (el: Element | null | undefined, kf: Keyframe[], opts: KeyframeAnimationOptions): Animation | null =>
  el && typeof (el as HTMLElement).animate === 'function' ? (el as HTMLElement).animate(kf, opts) : null
const done = (a: Animation | null, then: () => void): void => { if (a) a.finished.then(then, () => {}); else then() }

// 走应用自己的动效设置(含「仅淡入淡出」),不直读系统 prefers-reduced-motion
const reduced = (): boolean => reducedMotion()

/**
 * 换卡(12-19 用户定的动效,试玩页 docs/ToBeImproved/审批与选择卡观感方案_2026-12-19/play.html 第 2、3 条):
 * 旧卡留一份 inert 替身往上 4px(答完)/ 往反方向 12px(翻页)淡出,--menu-exit-duration × --ease-exit;新卡从下 4px / 从去向 12px
 * 进来,--menu-enter-duration × --ease-surface;卡高不同时高度补间 --duration-base × --ease-drawer(卡片堆的高度补间是用户点名的例外,
 * DESIGN「动效」规矩 7 记着)。打断(连点翻页、换卡途中又答)从当前几何接着走。减少动态效果:不位移、不补高,新卡只淡入。
 * 用类组件是为了 getSnapshotBeforeUpdate:React 换掉旧卡体之前,先量高度、克隆一份当替身。
 */
class SwapClip extends Component<{ swapKey: string; dir: number; children: ReactNode }> {
  el = createRef<HTMLDivElement>()
  heightAnim: Animation | null = null
  getSnapshotBeforeUpdate(prev: Readonly<{ swapKey: string }>): { h0: number; ghost: HTMLElement | null; hadFocus: boolean } | null {
    const el = this.el.current
    if (!el || prev.swapKey === this.props.swapKey) return null
    const old = el.querySelector<HTMLElement>(':scope > .t2c-apv-body')
    let ghost: HTMLElement | null = null
    if (old && !reduced()) {
      ghost = old.cloneNode(true) as HTMLElement
      const src = old.querySelectorAll('input, textarea')
      ghost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((g, i) => { g.value = (src[i] as HTMLInputElement | undefined)?.value ?? g.value })
      ghost.scrollTop = old.scrollTop
    }
    return { h0: el.getBoundingClientRect().height, ghost, hadFocus: el.contains(document.activeElement) }
  }
  componentDidUpdate(_p: unknown, _s: unknown, snap: { h0: number; ghost: HTMLElement | null; hadFocus: boolean } | null): void {
    const el = this.el.current
    if (!el || !snap) return
    const body = el.querySelector<HTMLElement>(':scope > .t2c-apv-body')
    // 键盘在旧卡里(刚按数字答完 / 按 Esc 先放着):交给新卡那排行,不选中任何一行(不预选;冷却照旧挡着)。
    // 不这样做焦点会跟着旧卡一起没掉,用键盘的人得再点一下才能接着答。
    if (snap.hadFocus && !el.contains(document.activeElement)) body?.querySelector<HTMLElement>('.cr')?.focus({ preventScroll: true })
    if (reduced()) {
      play(body, [{ opacity: 0 }, { opacity: 1 }], { duration: motion.ms('fast'), easing: motion.css('calm'), fill: 'backwards' })
      return
    }
    const dir = this.props.dir
    const { ghost } = snap
    if (ghost) {
      ghost.removeAttribute('id'); ghost.removeAttribute('data-tray-msg'); ghost.removeAttribute('data-tray-kind')
      ghost.setAttribute('aria-hidden', 'true'); ghost.setAttribute('data-lcl-exit', ''); ghost.inert = true
      ghost.classList.add('t2c-apv-ghost')
      el.insertBefore(ghost, el.firstChild)
      const a = play(ghost, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: dir ? `${-dir * 12}px 0` : '0 -4px' }], { duration: motion.ms('menu-exit'), easing: motion.css('exit'), fill: 'forwards' })
      if (a) a.finished.then(() => ghost.remove(), () => ghost.remove()); else ghost.remove()
    }
    play(body, [{ opacity: 0, translate: dir ? `${dir * 12}px 0` : '0 4px' }, { opacity: 1, translate: '0 0' }], { duration: motion.ms('menu-enter'), easing: motion.css('surface'), fill: 'backwards' })
    this.heightAnim?.cancel()
    const h1 = el.getBoundingClientRect().height
    if (Math.abs(h1 - snap.h0) < 0.5) return
    const a = (this.heightAnim = play(el, [{ height: `${snap.h0}px` }, { height: `${h1}px` }], { duration: motion.ms('base'), easing: motion.css('drawer') }))
    if (!a) return
    el.classList.add('is-tweening')
    a.finished.then(() => { if (this.heightAnim === a) { this.heightAnim = null; el.classList.remove('is-tweening') } }, () => {})
  }
  componentWillUnmount(): void { this.heightAnim?.cancel() }
  render(): ReactNode { return <div className="t2c-apv-clip" ref={this.el}>{this.props.children}</div> }
}

/** 答完换卡时顶上那一行回执「✓ 已批准 · …」:1.6 秒后淡出(--duration-fast),再把这一行的高度收掉(--duration-base × --ease-drawer),
 *  不留成一次跳变。减少动态效果:只淡出、不收高,留白到下次换卡。 */
function DeckReceipt({ text, onDone }: { text: string; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let alive = true
    const h = setTimeout(() => {
      done(play(el, [{ opacity: 1 }, { opacity: 0 }], { duration: motion.ms('fast'), easing: motion.css('calm'), fill: 'forwards' }), () => {
        if (!alive) return
        if (reduced()) { el.style.visibility = 'hidden'; return }
        const cs = getComputedStyle(el)
        el.style.overflow = 'hidden'
        done(play(el,
          [{ height: `${el.getBoundingClientRect().height}px`, marginBottom: cs.marginBottom, paddingBottom: cs.paddingBottom, borderBottomWidth: cs.borderBottomWidth },
            { height: '0px', marginBottom: '0px', paddingBottom: '0px', borderBottomWidth: '0px' }],
          { duration: motion.ms('base'), easing: motion.css('drawer'), fill: 'forwards' },
        ), () => { if (alive) onDone() })
      })
    }, RECEIPT_MS)
    return () => { alive = false; clearTimeout(h) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <div ref={ref} className="t2c-apv-receipt" data-deck-receipt=""><CircleCheck size={14} aria-hidden="true" /><span>{text}</span></div>
}
const RECEIPT_MS = 1600

// 回执只是摘要:看不见的控制 / 方向字符换成 ·,别让刚审过的命令在回执里被重排(Codex 12-19);送给引擎的不受影响
const SPOOF_G = new RegExp(SPOOF_RE.source, 'g')
const oneLine = (s: string, max = 60): string => { const x = s.replace(SPOOF_G, '·').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max - 1)}…` : x }

export function ApprovalTray({ items, onDecide, onDecideIn, onAnswer, onTask, sessionId, fresh = false, leaving = false }: {
  items: DeckItem[]
  /** P1-K6:托盘所属会话(审批卡按会话所在的目标判远端只读,INTEGRATION R-31)。 */
  sessionId?: string
  /** 返回 false = 没送达,托盘解锁这一项让用户重试。 */
  onDecide: (messageId: string, approvalId: string, action: 'approve' | 'approve_always' | 'approve_site' | 'reject', argsOverride?: Record<string, any>) => Sent
  /** 别的会话的审批(私聊里子会话的那张):按那个会话兑现。没给 = 这类卡不出按钮。 */
  onDecideIn?: (sessionId: string, messageId: string, approvalId: string, action: 'approve' | 'approve_always' | 'approve_site' | 'reject', argsOverride?: Record<string, any>) => Sent
  /** 询问 / 计划的回答;返回 false = 没送达。 */
  onAnswer: (messageId: string, inquiryId: string, answer: string) => Sent
  /** 任务卡的落点(同流里任务卡的 onTask)。 */
  onTask?: MessageHandlers['onTask']
  /** 同一个会话里从没有到有(useDeckPresence):卡位高度从 0 补上来。 */
  fresh?: boolean
  /** 最后一张刚走(useDeckPresence):放退场 —— 缩到 .99 + 淡出,卡位收到 0。 */
  leaving?: boolean
}) {
  const { t } = useI18n()
  const [openId, setOpenId] = useState<string | null>(null)
  // 任务卡不挡 agent:停在任务卡上时来了审批 / 提问 / 计划(排在前面),换到它(任务卡里没有会丢的草稿)
  const picked = items.find((i) => i.id === openId)
  const cfg = useApp((st) => st.cfg)
  const cur = (picked && !(!blocks(picked) && blocks(items[0])) ? picked : undefined) ?? items[0]
  const curId = cur?.id
  // 钉住展开项:缺省那项一显示就钉住 —— 之后插到它前面的新条目(并行团队里排在前面的成员晚来的审批 / 提问)
  // 只垫到后面,不把正在看的这项顶掉(草稿会丢,冷却过后还会点到顶上来的那张)。它离开列表才回落到最早那项。
  useEffect(() => { if (curId && curId !== openId) setOpenId(curId) }, [curId, openId])
  // 「再来一条」「放回来」出的视频卡:直接翻到它
  const focused = useFocusedTicket()
  const focusId = focused && items.some((i) => i.id === `video:${focused}`) ? `video:${focused}` : null
  useEffect(() => { if (focusId) setOpenId(focusId) }, [focusId])
  // 换卡冷却:批完一项,下一项原地顶上来 —— 连点两下不能把没看过的下一项也批了 / 答了。
  // 展开项一换(含新出现),编号行先不接收点击和按键(ChoiceRows 读 ChoiceDeck.armed),ARM_MS 后才生效。
  // 每次换上都重新冷却:A → B → 冷却没过又翻回 A,armedId 还是 A 的话 A 会立刻能批(Codex 12-19)。布局期先撤,绘制前就锁上
  const [armedId, setArmedId] = useState<string | undefined>(undefined)
  useLayoutEffect(() => {
    setArmedId(undefined)
    const timer = setTimeout(() => setArmedId(curId), ARM_MS)
    return () => clearTimeout(timer)
  }, [curId])
  // 已送出、还等回执的项:锁在托盘层(卡片切走再切回都不丢),同一项绝不送第二次 ——
  // 第二次必然 410,从前还会把已送达的回答改判成「已过期」。没送达(返回 false / 抛错)才解锁重试。
  // 锁按会话放在模块里:画布模式切换会把托盘在流尾与输入框上方之间挪(= 重挂),组件里的 ref 会跟着丢(Codex 10-23)
  const sent = sentLocks(sessionId)
  const chosen = chosenLocks(sessionId)
  const [, rerender] = useState(0)
  // 回执:只在本端送达成功后写(被别的设备答掉、过期离开的不写「已批准」)
  const receipts = useRef(new Map<string, { text: string; ok: boolean }>())
  const [receipt, setReceipt] = useState<{ id: string; text: string } | null>(null)
  // 换卡方向:翻页 ±1,其余(答完、新来的挡路项顶上来)0
  const navDir = useRef(0)
  const prevCur = useRef(curId)
  useLayoutEffect(() => {
    const prev = prevCur.current
    prevCur.current = curId
    navDir.current = 0
    if (!prev || prev === curId || items.some((i) => i.id === prev)) { if (prev !== curId) setReceipt(null); return }
    const r = receipts.current.get(prev)
    setReceipt(r?.ok ? { id: prev, text: r.text } : null)
    if (r && !r.ok) awaitingReceipt.current = prev
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId])
  const awaitingReceipt = useRef<string | null>(null)
  // 兑现离开托盘的不再占着。放在提交后的 effect 里,不在 render 里改 ref:并发渲染可能丢弃一次 render,
  // 那次若先把锁删了,屏幕上仍在的旧项就又能送一次(Codex 09-27 第三轮)。
  useEffect(() => {
    for (const id of sent) if (!items.some((i) => i.id === id)) { sent.delete(id); chosen.delete(id) }
  }, [items])
  const submit = (id: string, receiptText: string, send: () => Sent): void => {
    // 冷却期内一律不送:CSS 的 pointer-events 只挡鼠标,这里连键盘(回车提交)一起挡,也让冷却可测
    if (armedId !== id || sent.has(id)) return
    sent.add(id)
    receipts.current.set(id, { text: receiptText, ok: false })
    rerender((n) => n + 1)
    const unlock = (): void => { sent.delete(id); chosen.delete(id); receipts.current.delete(id); rerender((n) => n + 1) }
    void Promise.resolve().then(send).then((ok) => {
      if (ok === false) { unlock(); return }
      // 410:别处先答了 / 过期了 —— 卡会离开,但这一端的决定没被接受,不写回执(锁留着,同一项不再送)
      if (ok === 'gone') { receipts.current.delete(id); if (awaitingReceipt.current === id) awaitingReceipt.current = null; return }
      receipts.current.set(id, { text: receiptText, ok: true })
      // 回执比「离开卡片堆」晚到:刚换上来的那张顶上补出回执
      if (awaitingReceipt.current === id) { awaitingReceipt.current = null; setReceipt({ id, text: receiptText }) }
    }, unlock)
  }
  // 卡位:刚来的从 0 补到卡高;离开时缩到 .99 + 淡出、卡位收到 0(减少动态效果:直接出现 / 消失)
  const slotRef = useRef<HTMLDivElement>(null)
  const [corner, setCorner] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = slotRef.current
    if (!el || !fresh || reduced()) return
    const h = el.getBoundingClientRect().height
    const a = play(el, [{ height: '0px' }, { height: `${h}px` }], { duration: motion.ms('base'), easing: motion.css('drawer') })
    if (a) { el.classList.add('is-tweening'); done(a, () => el.classList.remove('is-tweening')) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useLayoutEffect(() => {
    const el = slotRef.current
    if (!el) return
    if (!leaving) {
      // 退场途中又来了一张(React 复用了这个卡位):撤掉退场留下的 inert / 隐藏 / forwards 填充,否则新卡点不了也看不见(Codex 12-19)
      if (!el.inert && !el.style.visibility) return
      el.inert = false
      el.style.visibility = ''
      for (const a of [...(el.getAnimations?.() ?? []), ...(el.querySelector(':scope > .t2c-apv')?.getAnimations?.() ?? [])]) a.cancel()
      el.classList.remove('is-tweening')
      return
    }
    const tray = el.querySelector<HTMLElement>(':scope > .t2c-apv')
    el.inert = true
    if (reduced()) { el.style.visibility = 'hidden'; return }
    play(tray, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.99 }], { duration: motion.ms('menu-exit'), easing: motion.css('exit'), fill: 'forwards' })
    const cs = getComputedStyle(el)
    el.classList.add('is-tweening')
    play(el, [{ height: `${el.getBoundingClientRect().height}px`, marginTop: cs.marginTop }, { height: '0px', marginTop: '0px' }], { duration: motion.ms('base'), easing: motion.css('drawer'), fill: 'forwards' })
  }, [leaving])
  // 后面又来了一张:卡沿从卡后面探出来(只给刚发生的,恢复 / 换会话不放)
  const peek = Math.min(items.length - 1, 2)
  const prevPeek = useRef(peek)
  const [peekIn, setPeekIn] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (peek > prevPeek.current && !leaving) setPeekIn(peek)
    prevPeek.current = peek
  }, [peek, leaving])
  if (!cur) return null
  const busy = sent.has(cur.id)
  const idx = items.indexOf(cur)
  const go = (d: number): void => { navDir.current = d; setOpenId(items[(idx + d + items.length) % items.length].id) }
  const dir = curId !== prevCur.current ? navDir.current : 0
  const head = deckHead(cur, t as Tr)
  const deck: ChoiceDeckState = {
    inDeck: true,
    armed: armedId === curId,
    busy,
    chosen: chosen.get(cur.id),
    onChosen: (choice) => { chosen.set(cur.id, choice) },
    onLater: items.length > 1 ? () => go(1) : undefined,
    corner,
  }
  return (
    <div className={`t2c-apv-slot${peek ? ' has-peek' : ''}`} ref={slotRef} data-deck-leaving={leaving || undefined}>
      <div
        className="t2c-apv" role="region" aria-label={t('approval.tray.label')}
        data-approval-tray={items.length} data-tray-msgs={items.map((i) => i.messageId).join(' ')}
        data-peek={peek || undefined} data-peek-in={peekIn} onAnimationEnd={(e) => { if (e.pseudoElement) setPeekIn(undefined) }}
      >
        {receipt && <DeckReceipt key={receipt.id} text={receipt.text} onDone={() => setReceipt((r) => (r?.id === receipt.id ? null : r))} />}
        <div className="t2c-apv-top">
          <CardTop kind={head.kind} why={head.why} whyAttrs={head.whyAttrs} />
          {(items.length > 1 || cur.kind === 'task') && (
            <span className="t2c-apv-pager">
              {items.length > 1 && <>
              <span className="t2c-apv-n">{idx + 1} / {items.length}</span>
              <button type="button" className="t2c-apv-nav" data-dir="prev" title={t('approval.tray.prev')} aria-label={t('approval.tray.prev')} onClick={() => go(-1)}><ChevronLeft size={14} /></button>
              <button type="button" className="t2c-apv-nav" data-dir="next" title={t('approval.tray.next')} aria-label={t('approval.tray.next')} onClick={() => go(1)}><ChevronRight size={14} /></button>
              </>}
              {/* 任务卡的 ✕(忽略)画在这里;锁和「处理过没」都在 TaskCards,不在托盘里另写一份 */}
              <span className="t2c-apv-corner" ref={setCorner} />
            </span>
          )}
        </div>
        <ChoiceDeck.Provider value={deck}>
          <SwapClip swapKey={cur.id} dir={dir}>
            <div
              key={cur.id}
              className={`t2c-apv-body${armedId === curId ? '' : ' is-arming'}${busy ? ' is-sent' : ''}`}
              data-tray-kind={cur.kind}
              data-tray-msg={cur.messageId}
            >
              {cur.kind === 'notice' ? (
                <EngineNoticeCard key={cur.id} item={cur} sessionId={sessionId} />
              ) : cur.kind === 'muse-card' ? (
                <MuseDeckCard key={cur.id} card={cur.card} sessionId={sessionId} />
              ) : cur.kind === 'human' ? (
                // 「知道了」/ 撤销之后它离开卡片堆,流里那行收成「已知道 / 已撤销」
                <HumanUpdateCard key={cur.id} changes={cur.changes} cfg={cfg} sessionId={sessionId || ''} agentName={cur.agentName} inDeck />
              ) : cur.kind === 'creation' ? (
                <div className="t2-tasks"><CreationCardView key={cur.id} card={cur.card} sessionId={sessionId} /></div>
              ) : cur.kind === 'video' ? (
                // 冷却由卡自己接(ChoiceDeck.armed);开拍 / 不拍了之后单子换状态,它离开卡片堆
                sessionId ? <VideoTicketCard key={cur.id} ticket={cur.ticket} sessionId={sessionId} /> : null
              ) : cur.kind === 'task' ? (
                // 落点与锁都在 TaskCards 里(按会话 + 内容记处理过没);处理完它离开卡片堆,写卡那条回答下面留一行结局。
                // Muse 提的待办按引擎里的真状态给按钮(MuseTodoCards,同流里与收件箱)
                cur.card.todo
                  ? <MuseTodoCards key={cur.id} tasks={[cur.card]} ownerId={cur.messageId} sessionId={sessionId} createdAt={cur.createdAt} onTask={taskWithReceipt(cur.id)} />
                  : <TaskCards key={cur.id} tasks={[cur.card]} ownerId={cur.messageId} sessionId={sessionId} createdAt={cur.createdAt} onTask={taskWithReceipt(cur.id)} />
              ) : cur.kind === 'child-approval' ? (
                // 私聊里子会话的审批(12-19 用户选 B):按子会话兑现;是哪个话题在等写在顶行(deckHead)
                onDecideIn ? <ApprovalCard key={cur.id} req={cur.req} sessionId={cur.childId} onDecide={(action, args) => submit(cur.id, approvalReceipt(cur.req, action, t as Tr, args), () => onDecideIn(cur.childId, cur.messageId, cur.id, action, args))} /> : null
              ) : cur.kind === 'muse-approval' ? (
                // 按 id 读 pending_approvals、直接调引擎裁决(收件箱那张);批完重拉,它离开卡片堆
                <MuseApprovalCard key={cur.id} id={cur.info.id} onSettled={museApprovalSettled} />
              ) : cur.kind === 'approval' ? (
                <ApprovalCard key={cur.id} req={cur.req} sessionId={sessionId} onDecide={(action, args) => submit(cur.id, approvalReceipt(cur.req, action, t as Tr, args), () => onDecide(cur.messageId, cur.id, action, args))} />
              ) : cur.kind === 'plan' ? (
                <PlanDecision key={cur.id} plan={cur.plan} req={cur.req} busy={busy} onAnswer={(a) => submit(cur.id, planReceipt(a, t as Tr), () => onAnswer(cur.messageId, cur.id, a))} />
              ) : (
                <InquiryCard key={cur.id} req={cur.req} sessionId={sessionId} onAnswer={(a) => a === INQUIRY_SKIPPED_ANSWER
                  // 不经 sendInquiryAnswer:输入行里打了一半的字没有发出去,提问结束后要接到草稿末尾
                  ? submit(cur.id, t('inquiry.skipped'), () => onAnswer(cur.messageId, cur.id, a))
                  : submit(cur.id, `${t('deck.receipt.answered')} · ${oneLine(a)}`, () => sendInquiryAnswer(cur.id, a, () => onAnswer(cur.messageId, cur.id, a)))} />
              )}
            </div>
          </SwapClip>
        </ChoiceDeck.Provider>
      </div>
    </div>
  )

  // 任务卡不走 submit(锁在 TaskCards 里):做成了(返回值不是 false)才记回执
  function taskWithReceipt(id: string): MessageHandlers['onTask'] {
    if (!onTask) return undefined
    return async (card, landing) => {
      const r = await onTask(card, landing)
      if (r !== false) {
        receipts.current.set(id, { text: t('chat.task.traceDone', { title: oneLine(card.title, 40), state: t(doneTextOf(landing, card)) }), ok: true })
        if (awaitingReceipt.current === id) { awaitingReceipt.current = null; setReceipt({ id, text: receipts.current.get(id)!.text }) }
      }
      return r
    }
  }
}

type Tr = (k: string, v?: Record<string, unknown>) => string

/** 卡片堆顶行「事由 · 为什么问你」:审批的由审批卡给(approvalHead),其余按种类;团队成员发来的写「来自 X」。 */
function deckHead(cur: DeckItem, t: Tr): { kind: string; why: string; whyAttrs?: Record<string, string> } {
  const from = 'agentName' in cur && cur.agentName && (cur.kind === 'approval' || cur.kind === 'inquiry' || cur.kind === 'plan') ? t('deck.from', { name: cur.agentName }) : ''
  const join = (...xs: string[]): string => xs.filter(Boolean).join(' · ')
  if (cur.kind === 'approval') { const h = approvalHead(cur.req, t); return { kind: h.kind, why: join(from, h.why), whyAttrs: h.whyAttrs } }
  if (cur.kind === 'child-approval') {
    const h = approvalHead(cur.req, t)
    return { kind: h.kind, why: join(t('approval.tray.fromChild', { title: cur.childTitle }), h.why), whyAttrs: { ...h.whyAttrs, 'data-child-approval': cur.childId } }
  }
  if (cur.kind === 'inquiry') return { kind: t('deck.kind.inquiry'), why: from }
  if (cur.kind === 'plan') return { kind: t('deck.kind.plan'), why: join(from, t('plan.why')) }
  if (cur.kind === 'task') return { kind: t('deck.kind.task'), why: taskCardWhy(cur.card, cur.createdAt, t) }
  if (cur.kind === 'muse-card') return { kind: t('deck.kind.task'), why: '' }
  if (cur.kind === 'muse-approval') return { kind: t('deck.kind.muse'), why: '' }
  if (cur.kind === 'notice') return { kind: t('deck.kind.notice'), why: '' }
  if (cur.kind === 'video') {
    const { from } = cur.ticket
    return { kind: t('video.kind'), why: join(from ? (from.title ? t('video.fromChild', { title: from.title }) : t('video.fromChildUntitled')) : '', videoWhy(cur.ticket, t)) }
  }
  if (cur.kind === 'human') return { kind: t('deck.kind.human'), why: cur.agentName ? t('deck.from', { name: cur.agentName }) : '' }
  return { kind: t('deck.kind.creation'), why: '' }
}

function approvalReceipt(req: ApprovalRequest, action: 'approve' | 'approve_always' | 'approve_site' | 'reject', t: Tr, args?: Record<string, any>): string {
  const verb = t(action === 'reject' ? 'deck.receipt.rejected' : action === 'approve_always' ? 'deck.receipt.always' : action === 'approve_site' ? 'deck.receipt.site' : 'deck.receipt.approved')
  const head = approvalHead(req, t)
  let what = head.kind
  if (req.name === 'run_bash') {
    let cmd = typeof args?.command === 'string' ? args.command : ''
    if (!cmd) try { cmd = String(JSON.parse(req.arguments || '{}').command ?? '') } catch { cmd = '' }
    if (cmd) what = `${head.kind} ${oneLine(cmd)}`
  } else if (req.table) what = tableQuestion(req.table, t, false)
  return `${verb} · ${what}`
}

function planReceipt(answer: string, t: Tr): string {
  const headLine = answer.split(PLAN_REVISION_MARK)[0].trim()
  return headLine === PLAN_REJECT ? t('deck.receipt.planRejected') : isPlanApproveHead(headLine) ? t('deck.receipt.planApproved') : `${t('deck.receipt.planBack')} · ${oneLine(headLine)}`
}

/** 别处等你批准的那件(引擎给的话 + 插件登记的对话菜单项当按钮)。找不到那一项(插件停用了、网页 / 手机没有插件)就只写那句话。 */
function EngineNoticeCard({ item, sessionId }: { item: EngineNoticeItem; sessionId?: string }) {
  const { locale } = useI18n()
  const { notice } = item
  const say = (v: { zh?: string; en?: string }): string => (locale === 'en' ? v.en || v.zh : v.zh || v.en) || ''
  const hit = notice.action && item.engineId ? engineSessionActions(item.engineId).find((x) => x.action.id === notice.action!.id) : undefined
  return (
    <div className="approval-card t2c-notice" data-engine-notice={notice.id}>
      <div className="approval-title">{say(notice.text)}</div>
      {hit && sessionId && (
        <div className="approval-actions">
          <button
            type="button" className="btn primary sm" data-engine-notice-action={notice.action!.id}
            onClick={() => { try { hit.action.run({ sessionId, ...(item.agentSlug ? { agentSlug: item.agentSlug } : {}) }) } catch (e) { console.error(`[amadeus] plugin "${hit.owner}" session action threw`, e) } }}
          >{say(notice.action!.label) || pluginText(hit.action.label, hit.action.id)}</button>
        </div>
      )}
    </div>
  )
}

/** 卡片堆滚出视野时(往上翻历史)输入框上方一枚药丸:「↓ N 件等你 · 任务清单 x/y」,点了回到对话末尾。
 *  卡片堆跟着内容走,新来一张不把人拽下去(在底部时照旧吸底),所以要这枚药丸告诉你底下有事。
 *  卡片和悬浮输入区用同一套视口坐标,避免固定的 rootMargin 沿用旧草稿高度,也兼容界面缩放。 */
export function DeckPill({ rootRef, composerRef, count, todos, onClick }: {
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<HTMLElement | null>
  count: number
  todos?: TodoItem[]
  onClick: () => void
}) {
  const { t } = useI18n()
  const [away, setAway] = useState(false)
  useEffect(() => {
    const root = rootRef.current
    const composer = composerRef.current
    const deck = root?.querySelector('[data-pending-deck] .t2c-apv')
    if (!root || !composer || !deck) { setAway(false); return }
    const row = composer.querySelector('.t2-deckpill-row')
    const check = (): void => {
      const view = root.getBoundingClientRect()
      const card = deck.getBoundingClientRect()
      // 先还原没有提示行时的输入区上沿。量到下一项为止,包含行间距和折行,保留草稿和排队消息的遮挡。
      const pills = row?.getBoundingClientRect()
      const extra = pills?.height && row?.nextElementSibling
        ? row.nextElementSibling.getBoundingClientRect().top - pills.top : 0
      const bottom = Math.min(view.bottom, composer.getBoundingClientRect().top + extra)
      setAway(card.height > 0 && view.height > 0 && (card.top >= bottom || card.bottom <= view.top))
    }
    // 草稿、附件、提示行会改变遮挡高度。上方的消息排版也能推走卡片,即使没有发生滚动。
    const ro = new ResizeObserver(check)
    ro.observe(composer)
    ro.observe(root)
    ro.observe(deck)
    if (row) ro.observe(row)
    const content = root.querySelector('.t2-stream-inner')
    if (content) ro.observe(content)
    root.addEventListener('scroll', check, { passive: true })
    deck.addEventListener('animationend', check) // 入场的 translate 不改变尺寸
    check()
    return () => {
      ro.disconnect()
      root.removeEventListener('scroll', check)
      deck.removeEventListener('animationend', check)
    }
  }, [rootRef, composerRef, count])
  if (!away) return null
  const done = todos?.filter((x) => x.status === 'completed').length ?? 0
  // 外面那一排 .t2-deckpill-row 由 ChatView 包(和子会话药丸同排)
  return (
    <button type="button" className="t2-deckpill" data-deck-pill={count} onClick={onClick}>
      <ArrowDown size={13} />
      <span>{t('approval.pill', { n: count })}</span>
      {!!todos?.length && <><span className="t2-deckpill-sep">·</span><span>{t('inquiry.todoList')} {done}/{todos.length}</span></>}
    </button>
  )
}
