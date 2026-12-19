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
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowDown, ChevronDown, ChevronLeft, ChevronRight, ShieldQuestion } from 'lucide-react'
import type { ApprovalRequest, TodoItem } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { ApprovalCard } from '../../components/ApprovalCard'
import { InquiryCard, PlanDecision } from '../../components/InquiryCard'
import { registerMessages, useI18n } from '../../i18n'
import type { TrayItem } from './approvalQueue'
import type { PendingCreation, PendingHuman, PendingTask } from './pendingTasks'
import { HumanUpdateCard } from '../../components/HumanUpdateCard'
import { CreationCardView } from './CreationCards'
import { useApp } from '../../stores/appStore'
import { TaskCards } from './TaskCards'
import type { MessageHandlers } from './EditorialMessage'
import { ApprovalCard as MuseApprovalCard } from '../inbox/InboxBody'
import { MuseTodoCards, museApprovalSettled, type MuseApprovalItem } from './MuseDm'
import { MuseDeckCard, type MuseCardItem } from './MuseCards'
import '../../tangu/messages'
import { useEnterMotion } from '../../components/AnimatedUI'
import { engineSessionActions, pluginText } from '../../amadeus/plugins/tanguSeam'
import type { EngineNoticeUi } from '../../tangu/store/tanguSlice'

registerMessages({
  'approval.tray.title': { zh: '等你批准 · {n}', en: 'Waiting for your approval · {n}' },
  'approval.tray.titleAny': { zh: '等你处理 · {n}', en: 'Waiting for you · {n}' },
  'approval.tray.label': { zh: '等你处理的事项', en: 'Items waiting for you' },
  // 只在种类混着时出现(走查续六 6.6):只有一种时表头的「· n」已经说全了
  'approval.tray.more': { zh: '还有 {list}', en: '{list}' },
  'approval.tray.kApproval': { zh: '{n} 个审批', en: '{n} more approval(s)' },
  'approval.tray.kInquiry': { zh: '{n} 个提问', en: '{n} more question(s)' },
  'approval.tray.kPlan': { zh: '{n} 个计划', en: '{n} more plan(s)' },
  'approval.tray.kTask': { zh: '{n} 张任务卡', en: '{n} more task card(s)' },
  'approval.tray.kHuman': { zh: '{n} 个协作请求', en: '{n} more request(s)' },
  'approval.tray.kCreation': { zh: '{n} 张作品卡', en: '{n} more creation card(s)' },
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

/** 卡片堆里的一项:挡着 agent 的(审批 / 提问 / 计划,Muse 的后台审批)在前;不挡的(任务卡、协作请求、作品卡)垫底。 */
export type DeckItem = TrayItem | MuseApprovalItem | PendingTask | PendingHuman | PendingCreation | MuseCardItem | EngineNoticeItem | ChildApprovalItem

/** 头行计数:Muse 的后台审批、别处等着的审批都算审批。 */
const countKind = (i: DeckItem): 'approval' | 'inquiry' | 'plan' | 'task' | 'human' | 'creation' => (i.kind === 'muse-approval' || i.kind === 'notice' || i.kind === 'child-approval' ? 'approval' : i.kind === 'muse-card' ? 'task' : i.kind)
/** 挡着 agent(或 Muse)往下走的:来了就顶到最上面、收着时展开一次。 */
const blocks = (i: DeckItem): boolean => i.kind !== 'task' && i.kind !== 'human' && i.kind !== 'creation' && i.kind !== 'muse-card'

const ARM_MS = 350

const sentBySession = new Map<string, Set<string>>()
function sentLocks(sessionId?: string): Set<string> {
  const k = sessionId ?? ''
  let hit = sentBySession.get(k)
  if (!hit) { hit = new Set(); sentBySession.set(k, hit) }
  return hit
}

type Sent = void | boolean | Promise<boolean | void>

export function ApprovalTray({ items, onDecide, onDecideIn, onAnswer, onTask, sessionId }: {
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
}) {
  const { t } = useI18n()
  const [openId, setOpenId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  // 任务卡不挡 agent:停在任务卡上时来了审批 / 提问 / 计划(排在前面),换到它(任务卡里没有会丢的草稿)
  const picked = items.find((i) => i.id === openId)
  const cfg = useApp((st) => st.cfg)
  const cur = (picked && !(!blocks(picked) && blocks(items[0])) ? picked : undefined) ?? items[0]
  const curId = cur?.id
  // 钉住展开项:缺省那项一显示就钉住 —— 之后插到它前面的新条目(并行团队里排在前面的成员晚来的审批 / 提问)
  // 只垫到后面,不把正在看的这项顶掉(草稿会丢,冷却过后还会点到顶上来的那张)。它离开列表才回落到最早那项。
  useEffect(() => { if (curId && curId !== openId) setOpenId(curId) }, [curId, openId])
  // 换卡冷却:批完一项,下一项原地顶上来 —— 连点两下不能把没看过的下一项也批了 / 答了。
  // 展开项一换(含新出现),按钮先不接收点击,ARM_MS 后才生效。
  // 收着时来了新的审批 / 提问 / 计划:展开一次(来了任务卡不展开)
  const blocking = items.filter(blocks).map((i) => i.id).join(' ')
  const seenBlocking = useRef(new Set<string>())
  useEffect(() => {
    const ids = blocking ? blocking.split(' ') : []
    if (ids.some((id) => !seenBlocking.current.has(id))) setCollapsed(false)
    seenBlocking.current = new Set(ids)
  }, [blocking])
  const [armedId, setArmedId] = useState<string | undefined>(undefined)
  useEffect(() => {
    const timer = setTimeout(() => setArmedId(curId), ARM_MS)
    return () => clearTimeout(timer)
  }, [curId])
  // 已送出、还等回执的项:锁在托盘层(卡片切走再切回、收起再展开都不丢),同一项绝不送第二次 ——
  // 第二次必然 410,从前还会把已送达的回答改判成「已过期」。没送达(返回 false / 抛错)才解锁重试。
  // 锁按会话放在模块里:画布模式切换会把托盘在流尾与输入框上方之间挪(= 重挂),组件里的 ref 会跟着丢(Codex 10-23)
  const sent = sentLocks(sessionId)
  const [, rerender] = useState(0)
  const [motion, touch] = useEnterMotion() // 托盘一出现时整张一起进;之后展开、翻页、答完换上来的那张,卡体单独淡入上来
  // 答完的那张离开、下一张顶上来也算刚发生。layout effect:下一张第一帧就带着入场;别在 submit 里给 ——
  // 那时正在答的那张还在(同一个 key),补上属性会当场重放它的入场(10-25 评审)。
  const prevCur = useRef(curId)
  useLayoutEffect(() => {
    if (prevCur.current && curId && prevCur.current !== curId && !items.some((i) => i.id === prevCur.current)) touch()
    prevCur.current = curId
  }, [curId])
  // 兑现离开托盘的不再占着。放在提交后的 effect 里,不在 render 里改 ref:并发渲染可能丢弃一次 render,
  // 那次若先把锁删了,屏幕上仍在的旧项就又能送一次(Codex 09-27 第三轮)。
  useEffect(() => {
    for (const id of sent) if (!items.some((i) => i.id === id)) sent.delete(id)
  }, [items])
  const submit = (id: string, send: () => Sent): void => {
    // 冷却期内一律不送:CSS 的 pointer-events 只挡鼠标,这里连键盘(回车提交)一起挡,也让冷却可测
    if (armedId !== id || sent.has(id)) return
    sent.add(id)
    rerender((n) => n + 1)
    const unlock = (): void => { sent.delete(id); rerender((n) => n + 1) }
    void Promise.resolve().then(send).then((ok) => { if (ok === false) unlock() }, unlock)
  }
  if (!cur) return null
  const busy = sent.has(cur.id)
  const title = items.every((i) => countKind(i) === 'approval') ? 'approval.tray.title' : 'approval.tray.titleAny'
  const idx = items.indexOf(cur)
  const go = (d: number): void => { touch(); setOpenId(items[(idx + d + items.length) % items.length].id) }
  const rest = items.filter((i) => i !== cur)
  // 「还有」只报和眼前这件不同种的:同种的件数表头和「1 / 3」已经说了
  const more = (['approval', 'inquiry', 'plan', 'task', 'human', 'creation'] as const)
    .filter((k) => k !== countKind(cur))
    .map((k) => [k, rest.filter((i) => countKind(i) === k).length] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => t(`approval.tray.k${k[0].toUpperCase()}${k.slice(1)}`, { n }))
    .join(' · ')
  return (
    <div className="t2c-apv" role="region" aria-label={t('approval.tray.label')} data-approval-tray={items.length} data-tray-msgs={items.map((i) => i.messageId).join(' ')} data-peek={Math.min(rest.length, 2) || undefined}>
      <div className="t2c-apv-top">
        <button type="button" className="t2c-apv-head" aria-expanded={!collapsed} onClick={() => { touch(); setCollapsed((c) => !c) }}>
          <ShieldQuestion size={13} className="t2c-apv-ic" />
          <span className="t2c-apv-title">{t(title, { n: items.length })}</span>
          {more && <span className="t2c-apv-more">{t('approval.tray.more', { list: more })}</span>}
          <ChevronDown size={13} className={`t2c-apv-chev${collapsed ? ' is-collapsed' : ''}`} />
        </button>
        {!collapsed && items.length > 1 && <>
          <span className="t2c-apv-n">{idx + 1} / {items.length}</span>
          <button type="button" className="t2c-apv-nav" data-dir="prev" title={t('approval.tray.prev')} aria-label={t('approval.tray.prev')} onClick={() => go(-1)}><ChevronLeft size={14} /></button>
          <button type="button" className="t2c-apv-nav" data-dir="next" title={t('approval.tray.next')} aria-label={t('approval.tray.next')} onClick={() => go(1)}><ChevronRight size={14} /></button>
        </>}
      </div>
      {!collapsed && (
        <div
          key={cur.id}
          data-motion={motion}
          className={`t2c-apv-body${armedId === curId ? '' : ' is-arming'}${busy ? ' is-sent' : ''}`}
          data-tray-kind={cur.kind}
          data-tray-msg={cur.messageId}
        >
          {(cur.kind === 'approval' || cur.kind === 'inquiry' || cur.kind === 'plan') && cur.agentName && <div className="t2c-apv-from">{cur.agentName}</div>}
          {cur.kind === 'notice' ? (
            <EngineNoticeCard key={cur.id} item={cur} sessionId={sessionId} />
          ) : cur.kind === 'muse-card' ? (
            <MuseDeckCard key={cur.id} card={cur.card} sessionId={sessionId} />
          ) : cur.kind === 'human' ? (
            // 「知道了」/ 撤销之后它离开卡片堆,流里那行收成「已知道 / 已撤销」
            <HumanUpdateCard key={cur.id} changes={cur.changes} cfg={cfg} sessionId={sessionId || ''} agentName={cur.agentName} inDeck />
          ) : cur.kind === 'creation' ? (
            <div className="t2-tasks"><CreationCardView key={cur.id} card={cur.card} sessionId={sessionId} /></div>
          ) : cur.kind === 'task' ? (
            // 落点与锁都在 TaskCards 里(按会话 + 内容记处理过没);处理完它离开卡片堆,写卡那条回答下面留一行结局。
            // Muse 提的待办按引擎里的真状态给按钮(MuseTodoCards,同流里与收件箱)
            cur.card.todo
              ? <MuseTodoCards key={cur.id} tasks={[cur.card]} ownerId={cur.messageId} sessionId={sessionId} createdAt={cur.createdAt} onTask={onTask} />
              : <TaskCards key={cur.id} tasks={[cur.card]} ownerId={cur.messageId} sessionId={sessionId} createdAt={cur.createdAt} onTask={onTask} />
          ) : cur.kind === 'child-approval' ? (
            <>
              <div className="t2c-apv-from" data-child-approval={cur.childId}>{t('approval.tray.fromChild', { title: cur.childTitle })}</div>
              {onDecideIn && <ApprovalCard key={cur.id} req={cur.req} sessionId={cur.childId} onDecide={(action, args) => submit(cur.id, () => onDecideIn(cur.childId, cur.messageId, cur.id, action, args))} />}
            </>
          ) : cur.kind === 'muse-approval' ? (
            // 按 id 读 pending_approvals、直接调引擎裁决(收件箱那张);批完重拉,它离开卡片堆
            <MuseApprovalCard key={cur.id} id={cur.info.id} onSettled={museApprovalSettled} />
          ) : cur.kind === 'approval' ? (
            <ApprovalCard key={cur.id} req={cur.req} sessionId={sessionId} onDecide={(action, args) => submit(cur.id, () => onDecide(cur.messageId, cur.id, action, args))} />
          ) : cur.kind === 'plan' ? (
            <PlanDecision key={cur.id} plan={cur.plan} req={cur.req} busy={busy} onAnswer={(a) => submit(cur.id, () => onAnswer(cur.messageId, cur.id, a))} />
          ) : (
            <InquiryCard key={cur.id} req={cur.req} onAnswer={(a) => submit(cur.id, () => onAnswer(cur.messageId, cur.id, a))} />
          )}
        </div>
      )}
    </div>
  )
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
