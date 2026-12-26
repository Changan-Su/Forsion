/**
 * 任务概览 = 对话右侧的摘要栏:把「状态 / 需要你处理 / 计划 / 后台 / 产物 / 来源 / 工作范围」这几件已有事实并到一处,
 * 免得用户回滚聊天记录去找。数据来自 taskFacts.ts 的确定性投影 + processStore(后台进程)。
 *
 * 2026-10-25 用户改为多卡片栈(方案 A,仓根 docs/ToBeImproved/后台任务与服务面板方案_2026-10-24/round2.html):
 * 每段一张卡,Agent Desk 也是栈里的一张(ChatView 经 `desk` 递进来);没内容的卡不画,
 * 插件经 ctx.summary.registerCard 加卡(amadeus/plugins/summaryCards.ts)。
 * 10-29 第三轮(round3.html,用户选 A + 限长 2 + 补齐过渡 + 把手 3):
 * - 开合跟着内容走(summaryOpen.ts):有新东西就开、安静了就收,手动的只管到这一轮结束,不再按种类全局记住;
 *   车道放不下时收掉最久没来新内容的那张(fitCards,在下面的 useLayoutEffect 里量 DOM)。
 * - 卡头:标题 → 紧挨着的折叠箭头 …… 右边计数;鼠标停在卡头上时计数那一格换成拖动把手,整张卡头按住移动 4px 起拖。
 * - 卡片 / 行的出现与离开、松手后其他卡让位都有过渡(summaryMotion.ts)。
 * 顺序照旧全局记住(右键卡头有「移到最上 / 最下 / 恢复默认」)。
 * 出现/收起仍是纯 CSS(容器查询 + 过渡,见 chat2.css `.t2-tsum`);窄了整栈收掉,后台进程退到输入框上方那一行。
 */
import { motionSurface } from '@amadeus/plugins/pluginMotion'
import { Fragment, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDownToLine, ArrowUpToLine, CheckCircle2, ChevronRight, CirclePause, CircleStop, FileText, FolderOpen, Globe, GripVertical, LayoutGrid, MinusCircle, Pencil, Plus, RotateCcw, Search, StepForward, X, XCircle } from 'lucide-react'
import { createDropIndicator, land, landWhenMoved } from '@lcl/engine'
import { describeTool, toolVerb, usePluginToolName } from '../../components/ToolGroup'
import { useToolLabelOf } from '../../amadeus/plugins/toolResultCards'
import { ContextMenu, type CtxMenu } from '../../components/RightPanel'
import { humanizeRunError, ReloginChip } from './EditorialMessage'
import { useDmTopics, type DmTopic } from './dm'
import { DmTopicRows, jumpToTopic, useTopicsOpener } from './DmParts'
import { registerMessages, useI18n } from '../../i18n'
import type { DisplayFile, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { findLiveEdit } from '../../stores/deskPlan'
import { hasFacts, summarizeTask, type TaskSourceResult } from './taskFacts'
import { enterCite, leaveCite, useCiteHover } from './citeHover'
import { ChatWebLink } from '../../components/ChatWikiLink'
import { fullOrder, moveCard, orderCards, setCardOrder, useSummaryElevation, useSummaryPrefs, withHumanDeskSlot } from './summaryPrefs'
import { deskPairTight, fitCards, setUserOpen, squeezedDeskCard, stepOpen, syncOpen, useDeskTouch, useSummaryOpen, type CardSig, type FitCard } from './summaryOpen'
import { flipSiblings, watchStackMotion } from './summaryMotion'
import { useSummaryCards, type SummaryCardEntry } from '../../amadeus/plugins/summaryCards'
import { railPluginCards, useHeldModeCards, useKnownModeRenders, useSessionModeId } from './useModeRender'
import { useProcessFeed, useSessionProcesses } from './processStore'
import { WidgetHost, railShows, useSessionAgentSlug, useWidgetTitle } from '../../components/WidgetHost'
import { useWidgets } from '../../services/widgetClient'
import { moveOnBoard, removeFromBoard, setRailScope, useBoardWidgets } from '../../services/widgetPlaces'
import { currentPlatform } from '../../services/platform'
import { tableQuestion } from '../../components/ApprovalCard'
import { BgRow, PROCESS_CAP } from './BackgroundProcs'
import { useChangesCard } from './changeTrail'
import { ChangeScopeSeg, ChangesCardBody } from './ChangesCard'
import { SandboxRailCard, useSandboxRail } from './SandboxRailCard'
import '../../tangu/messages'

registerMessages({
  'tsum.title': { zh: '任务概览', en: 'Task overview' },
  'tsum.progress': { zh: '进度', en: 'Progress' },
  'tsum.state.running': { zh: '正在运行', en: 'Running' },
  'tsum.state.attention': { zh: '等待你处理', en: 'Waiting for you' },
  'tsum.state.error': { zh: '已失败', en: 'Failed' },
  'tsum.state.stopped': { zh: '已停止', en: 'Stopped' },
  'tsum.state.interrupted': { zh: '被打断', en: 'Interrupted' },
  'tsum.state.done': { zh: '已完成', en: 'Done' },
  'tsum.elapsed': { zh: '已运行 {t}', en: 'Running {t}' },
  'tsum.attention.approval': { zh: '需要批准：{name}', en: 'Approval needed: {name}' },
  'tsum.attention.inquiry': { zh: '需要你回答', en: 'Needs your answer' },
  'tsum.scope': { zh: '工作范围', en: 'Scope' },
  'tsum.scope.default': { zh: '默认目录', en: 'Default folder' },
  'tsum.scope.add': { zh: '添加工作文件夹', en: 'Add working folder' },
  'tsum.scope.remove': { zh: '移出工作范围', en: 'Remove from scope' },
  'tsum.scope.hint': {
    zh: '加进来的文件夹 Agent 可直接读写、不再逐次弹审批；相对路径仍只相对默认目录解析。',
    en: 'Added folders are readable/writable without per-call approval; relative paths still resolve against the default folder.',
  },
  'tsum.sources': { zh: '来源', en: 'Sources' },
  'tsum.outputs': { zh: '产物', en: 'Outputs' },
  'tsum.bg': { zh: '后台', en: 'Background' },
  'tsum.bg.cap': { zh: '后台进程已满 {n} 个，新的会被拒绝', en: '{n} of {n} background processes running; new ones will be refused' },
  'tsum.openFile': { zh: '打开', en: 'Open' },
  'tsum.openWeb': { zh: '在浏览器中打开', en: 'Open in browser' },
  'tsum.read': { zh: '读过', en: 'Read' },
  'tsum.editing': { zh: '正在编辑', en: 'Editing' },
  'tsum.editingTip': { zh: '在 Agent Desk 中查看', en: 'Show in Agent Desk' },
  'tsum.card.drag': { zh: '拖动调整顺序', en: 'Drag to reorder' },
  'tsum.card.top': { zh: '移到最上', en: 'Move to top' },
  'tsum.card.bottom': { zh: '移到最下', en: 'Move to bottom' },
  'tsum.card.reset': { zh: '恢复默认顺序', en: 'Reset order' },
})

/** dockview 搬完主区 DOM 后多久才放开摘要栏的进出场:盖住新分栏 setSize + 右栏补间(200 ms)。 */
const MOVE_HOLD_MS = 600

/** 列表卡正文的封顶高度,和 chat2.css `.t2-card-body` 的 max-height 同值(限长量高度用)。 */
const BODY_MAX = 240
const RAIL_WIDGETS_MAX = 3

/** 来源图标按类别分:文件 / 目录 / 网页 / 搜索。 */
const SRC_ICON = { file: FileText, dir: FolderOpen, web: Globe, search: Search } as const

/** 「来源」卡里一条可点的网页行,带悬停联动:悬停这行 → 正文里出自它的链接垫底色;悬停正文编号 → 这行垫底色。 */
function CiteRailLink({ hoverKey, href, title, sub, children }: { hoverKey: string; href: string; title: string; sub?: boolean; children: React.ReactNode }) {
  const hot = useCiteHover((s) => s.key === hoverKey)
  return (
    <ChatWebLink className={`t2-tsum-row act${sub ? ' t2-tsum-sub' : ''}`} href={href} quote="" title={title}
      data-cite-hot={hot || undefined} onMouseEnter={() => enterCite(hoverKey, 'rail')} onMouseLeave={() => leaveCite(hoverKey)}>
      {children}
    </ChatWebLink>
  )
}

/** 搜索词下面的一条结果:编号(正文引用过才有)· 站点 · 标题,后来又读过的标「读过」。 */
function SourceResultRow({ r }: { r: TaskSourceResult }) {
  const { t } = useI18n()
  return (
    <CiteRailLink hoverKey={r.hoverKey} href={r.url} title={`${t('tsum.openWeb')}:${r.url}`} sub>
      {r.n != null ? <span className="t2-tsum-n">{r.n}</span> : <Globe size={14} />}
      <span className="t2-tsum-row-tx">{r.label}</span>
      {r.read && <span className="t2-tsum-hits">{t('tsum.read')}</span>}
    </CiteRailLink>
  )
}

/** 栈里的卡片(含 Desk)向栈要的两样:拖动块按下、卡头右键菜单。 */
interface RailApi { grip(id: string, e: React.PointerEvent): void; menu(id: string, e: React.MouseEvent): void }
const RailCtx = createContext<RailApi | null>(null)
/** 两张 Desk 卡一起开着放不下时被收成卡头的那张('desk' / 'humandesk' / null),见 summaryOpen.squeezedDeskCard。 */
export const DeskSqueezeContext = createContext<string | null>(null)
/** 两张 Desk 卡(Human Desk、Agent Desk):卡片自己管开合,栈只量高度、判两张一起开放不放得下。 */
const isDeskCard = (id: string): boolean => id === 'desk' || id === 'humandesk'
/** 收着、还没开过的 Desk 卡正文按这么高估(Agent Desk 卡展开固定 380 + 上边距;Human Desk 卡多一行「你在第几节」)。 */
const DESK_BODY_GUESS = 400

/** 一张卡:原生 <details>(折叠语义、键盘可达、读屏全白拿)。点卡头折叠;卡头里的按钮自己拦住事件,不顺带折叠。
 *  卡头(10-29 用户定):标题 → 紧挨着的折叠箭头;动作 + 计数收在卡头末尾的 .t2-card-end(只有它带 margin-left:auto ——
 *  两个 auto 会平分剩余空间把计数推到中间,第二轮被用户点名「太丑」)。计数和拖动把手叠在同一格(.t2-card-slot):
 *  鼠标停在卡头上时计数淡出、把手淡入;整张卡头都能拖(按住移动 4px 才起拖,没动就是开合)。
 *  ⚠️ 别改回「箭头在右、把手贴卡片左缘」—— 那版压着圆角描边,用户嫌丑。 */
export function SummaryCard({ id, head, count, countTitle, actions, open, onToggle, bodyCap, squeezed, className = '', bodyClassName = '', bodyProps, rootProps, children }: {
  id: string
  head: React.ReactNode
  count?: React.ReactNode
  countTitle?: string
  actions?: React.ReactNode
  open: boolean
  onToggle: (open: boolean) => void
  /** 车道放不下、只剩这一张开着时,正文封顶从 240 缩到这么高(fitCards)。 */
  bodyCap?: number
  /** 被限长收起(不是用户收的):data-squeezed,排查和台架用。 */
  squeezed?: boolean
  className?: string
  bodyClassName?: string
  bodyProps?: React.HTMLAttributes<HTMLDivElement>
  rootProps?: React.HTMLAttributes<HTMLElement> & Record<string, unknown>
  children?: React.ReactNode
}) {
  const { t } = useI18n()
  const rail = useContext(RailCtx)
  return (
    <details
      {...rootProps}
      className={`t2-card ${className}`}
      data-card={id}
      data-squeezed={squeezed || undefined}
      open={open}
      onToggle={(e) => { const now = (e.currentTarget as HTMLDetailsElement).open; if (now !== open) onToggle(now) }}
    >
      <summary className="t2-card-head" onContextMenu={rail ? (e) => rail.menu(id, e) : undefined}
        onPointerDown={rail ? (e) => rail.grip(id, e) : undefined}>
        <span className="t2-card-title">{head}<ChevronRight size={12} className="t2-tsum-chev" /></span>
        <span className="t2-card-end">
          {actions}
          <span className="t2-card-slot">
            {/* key = 值:数字一变就重挂,统一入场那一档淡入换上(栈 data-still 时不播) */}
            {count !== undefined && count !== null && <span key={String(count)} className="t2-tsum-count" title={countTitle} data-motion="enter">{count}</span>}
            {rail && <span className="t2-card-grip" aria-hidden title={t('tsum.card.drag')}><GripVertical size={13} /></span>}
          </span>
        </span>
      </summary>
      <div {...bodyProps} className={`t2-card-body ${bodyClassName}`} style={bodyCap ? { ...bodyProps?.style, maxHeight: bodyCap } : bodyProps?.style}>{children}</div>
    </details>
  )
}

/** 私聊的话题卡(私聊聊天化方案 A):最多 6 行,等你回复的排最前;卡头数字是总数,点卡头的「话题」出全部(和联系人条「话题 N」同一份列表)。
 *  点一行 = 对话跳到那一段,不切标签、不动右栏。第一步只读:没有铅笔。 */
function DmTopicsCard({ sessionId, topics, open, onToggle }: { sessionId: string; topics: DmTopic[]; open: boolean; onToggle: (open: boolean) => void }) {
  const { t } = useI18n()
  const { open: openAll, pop } = useTopicsOpener(sessionId, topics)
  return (
    <SummaryCard id="topics" className="t2-dm-topics-card" open={open} onToggle={onToggle} count={topics.length}
      head={<span className="t2-dm-topics-head" role="button" tabIndex={0} aria-haspopup="dialog" data-dm-topics-head=""
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); openAll(e.currentTarget) }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openAll(e.currentTarget) } }}>{t('dm.topics')}</span>}>
      <DmTopicRows topics={topics} limit={6} onPick={(x) => jumpToTopic(sessionId, x, t, document.activeElement)} />
      {pop}
    </SummaryCard>
  )
}

/** 卡头里的小按钮(「＋ 添加工作文件夹」、Desk 的清空 / 放大):在 summary 里,不拦事件会顺带折叠。 */
export function CardAction({ icon, label, run, className = 't2-tsum-secact' }: { icon: React.ReactNode; label: string; run: () => void; className?: string }) {
  return (
    <button type="button" className={className} title={label} aria-label={label}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); run() }}>
      {icon}
    </button>
  )
}

/** 按住卡头移动这么多(视口 px)才算拖;没动就是普通的点一下(开合)。 */
const DRAG_START_PX = 4

/** 拖卡片换位:整张卡头都能按住拖(移动 4px 起拖)。真卡跟着指针走(独立 translate 属性,不碰布局),
 *  落点线走 LCL createDropIndicator(--signal-line,换落点原地淡入淡出 —— DESIGN §6 拖入提示那条)。线挂在车道上,不挂在会滚动的栈里。
 *  松手落位走 LCL land:卡从松手处滑进新位置(换了位置等重排后再落),其他卡同一条曲线让位(flipSiblings);
 *  原地放下 / 取消也从松手处滑回去,不硬跳。拖过之后吃掉紧跟的那次 click,不顺带开合。
 *  ponytail: 栈超出车道时拖到边上不自动滚;真有人卡在这再加。 */
function dragCard(stack: HTMLElement | null, id: string, e: React.PointerEvent, drop: (before: string | null) => void): (() => void) | undefined {
  if (!stack || e.button !== 0) return
  // 卡头里的按钮(＋ / 清空 / 放大)自己处理,不起拖
  if ((e.target as HTMLElement).closest('button, a, input, [role="button"]')) return
  const card = [...stack.children].find((c) => (c as HTMLElement).dataset.card === id) as HTMLElement | undefined
  if (!card) return
  const shown = [...stack.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !!c.dataset.card && c.offsetParent !== null)
  const others = shown.filter((c) => c !== card)
  const after = shown[shown.indexOf(card) + 1]?.dataset.card ?? null // 原地 = 落在自己后面那张前面
  const z = (card as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
  const y0 = e.clientY
  let ind: ReturnType<typeof createDropIndicator> | null = null
  let before: string | null | undefined
  const move = (ev: PointerEvent): void => {
    if (!ind) {
      if (Math.abs(ev.clientY - y0) < DRAG_START_PX) return
      ind = createDropIndicator({ host: stack.parentElement ?? undefined })
      card.classList.add('t2-card-lifted')
    }
    window.getSelection()?.removeAllRanges() // pointerdown 不再 preventDefault(要留给 <summary> 开合),拖过正文时别顺带选中文字
    card.style.translate = `0 ${(ev.clientY - y0) / z}px`
    const next = others.find((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 })
    before = next ? next.dataset.card! : null
    if (before === after) { ind.hide(); return }
    const s = stack.getBoundingClientRect()
    const y = next ? next.getBoundingClientRect().top - 6 * z : others[others.length - 1].getBoundingClientRect().bottom + 4 * z
    ind.line({ x: s.left + 10 * z, y, w: s.width - 20 * z }, { key: String(before) })
  }
  let done = false
  const end = (commit: boolean, held = false): void => {
    if (done) return
    done = true
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', esc, true)
    window.removeEventListener('blur', cancel)
    if (!ind) return // 没拖起来:就是一次点击,交给 <summary> 开合
    // 拖过了:松手后紧跟的那次 click 落在卡头上会顺带开合,吃掉它(松手在卡外就没有 click,下一拍撤掉)。
    // Esc 取消时指针还按着(held):等这次松手之后再撤,不然松手那下照样开合
    const eat = (ce: MouseEvent): void => { ce.preventDefault(); ce.stopPropagation() }
    window.addEventListener('click', eat, { capture: true, once: true })
    const unEat = (): void => { window.setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 0) }
    if (held) window.addEventListener('pointerup', unEat, { capture: true, once: true })
    else unEat()
    card.classList.remove('t2-card-lifted')
    // 真卡就是拖影:撤掉拿起时的 scale、还带着拖动位移时的左上角 = 落位起点(带 scale 量会横向偏 2px)
    const r = card.getBoundingClientRect()
    const from = { x: r.left, y: r.top }
    card.style.translate = ''
    ind.destroy()
    if (commit && before !== undefined && before !== after) {
      // 在重排提交之前布置:等这张卡换了前一个兄弟再落,新位置一帧都不先画出来;其他卡从原位滑到新位置
      landWhenMoved(() => [...stack.children].find((c) => (c as HTMLElement).dataset.card === id) as HTMLElement | undefined, from, { timeout: 400 })
      flipSiblings(stack, others)
      drop(before)
    } else land(card, from)
  }
  const up = (): void => end(true)
  const cancel = (): void => end(false)
  const esc = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') { ev.preventDefault(); end(false, true) } }
  if (!others.length) return
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', esc, true)
  // 松手在窗口外 / 切走窗口:pointerup 到不了,按取消收
  window.addEventListener('blur', cancel)
  return cancel
}

/** 插件卡:换会话 = 卸载重挂(mount 拿到的 sessionId 恒定)。update({count, hidden}) 只改这一份,状态由栈托管
 *  (栈要知道它藏没藏,才判得出「还有没有卡在场」)。 */
function PluginCard({ entry, sessionId, cwd, state, setState, open, onToggle, bodyCap, squeezed }: {
  entry: SummaryCardEntry
  open: boolean
  onToggle: (open: boolean) => void
  bodyCap?: number
  squeezed?: boolean
  sessionId: string
  cwd: string | null
  state: { count?: number | null; hidden?: boolean } | undefined
  setState: (key: string, patch: { count?: number | null; hidden?: boolean }) => void
}) {
  const { locale } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let alive = true
    let off: void | (() => void)
    try {
      motionSurface(el)
      off = entry.mount(el, {
        sessionId,
        cwd,
        update: (p) => {
          if (!alive || !p || typeof p !== 'object') return
          const patch: { count?: number | null; hidden?: boolean } = {}
          if ('count' in p) patch.count = typeof p.count === 'number' && Number.isFinite(p.count) ? p.count : null
          if ('hidden' in p) patch.hidden = !!p.hidden
          setState(entry.key, patch)
        },
      })
    } catch (err) { console.warn(`[summary] 插件卡 ${entry.key} mount 抛错`, err) }
    return () => {
      alive = false
      try { if (typeof off === 'function') off() } catch (err) { console.warn(`[summary] 插件卡 ${entry.key} 卸载抛错`, err) }
      el.replaceChildren()
      setState(entry.key, { count: null, hidden: false })
    }
  }, [entry, sessionId, cwd, setState])
  const title = typeof entry.title === 'string' ? entry.title : locale === 'en' ? entry.title.en : entry.title.zh
  return (
    <SummaryCard id={entry.key} head={<span>{title}</span>} count={state?.count ?? undefined} open={open}
      onToggle={onToggle} bodyCap={bodyCap} squeezed={squeezed} bodyClassName="t2-card-plugin"
      rootProps={state?.hidden ? { hidden: true } : undefined}>
      <div ref={ref} className="t2-card-plugin-root" />
    </SummaryCard>
  )
}

/** m:ss(逐秒走);30 秒内整行不显示,见原型 §10.2。 */
const fmtDur = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const baseName = (p: string): string => p.split(/[/\\]/).filter(Boolean).pop() || p
/** 内置卡的默认顺序;插件卡按注册顺序插在 Desk 前面(用户定)。 */
const BUILTIN = ['progress', 'sandbox', 'bg', 'changes', 'outputs', 'sources', 'scope'] as const

/** 卡片区里的一张小组件:卡头 = 名字 + 归属,正文 = 原生文档(240 封顶内滚,开合同别的卡)。 */
function RailWidgetCard({ id, open, onToggle, bodyCap, squeezed }: { id: string; open: boolean; onToggle: (o: boolean) => void; bodyCap?: number; squeezed?: boolean }) {
  const { t } = useI18n()
  const { title, owner } = useWidgetTitle(id)
  return (
    <SummaryCard id={`widget:${id}`} open={open} onToggle={onToggle} bodyCap={bodyCap} squeezed={squeezed} bodyClassName="wgt-rail-body"
      head={<><LayoutGrid size={13} /><span>{title || t('widget.kind')}</span>{owner && <span className="t2-card-hint">{owner}</span>}</>}>
      <WidgetHost id={id} surface="cards" onRemove={() => void removeFromBoard('rail', id).catch(() => {})} />
    </SummaryCard>
  )
}

export function TaskSummary({ sessionId, desk, humanDesk, dmTopics = false, messages, running, cwd, hostCwd, onJumpToAttention, onShowEditing, onOpenFile, extraRoots = [], lockedRoots = [], onAddRoot, onRemoveRoot, modelId, teamStatus, onRetry, onContinue }: {
  /** 失败卡的「重试」(同 /retry);只读视图不传。 */
  onRetry?: () => void
  /** 失败卡的「继续生成」(store.continueRun);这一轮有产出才传,传了「重试」就改叫「重新生成」退居次位。 */
  onContinue?: () => void
  /** 当前会话;新对话草稿 = null(没有后台进程,也不挂插件卡)。 */
  sessionId?: string | null
  /** Agent Desk 卡(DeskCard);栈里的一张,和别的卡一起排序。 */
  desk?: React.ReactNode
  /** Human Desk 卡(HumanDeskCard);缺省排在 Agent Desk 卡上面。 */
  humanDesk?: React.ReactNode
  /** Agent 私聊:概览里加一张话题卡(卡 id topics,顶替私聊 Desk 首页「委托与自主任务」,缺省排在 Agent Desk 卡的位置)。 */
  dmTopics?: boolean
  teamStatus?: React.ReactNode
  messages: UiMessage[]
  running: boolean
  cwd?: string
  /** 本会话实际用的模型(仅用于认出订阅直连过期 → 给重登按钮;缺省=不给)。 */
  modelId?: string
  /** 仅 host 会话给的 cwd:让工具参数里的相对路径拼成绝对路径,和 display_file 归并成一行。 */
  hostCwd?: string
  /** 点「需要你处理」时把对话滚到底(审批/询问卡就在那儿)。 */
  onJumpToAttention: () => void
  /** 点「正在编辑 <文件>」→ 在 Agent Desk 展开该文件;缺省(实验开关关)=不显示该行。 */
  onShowEditing?: (path: string) => void
  /** 点来源/产物里的文件行:按设置在新标签页或 Agent Desk 打开。 */
  onOpenFile?: (f: DisplayFile) => void
  /** 额外工作文件夹(绝对路径):并入引擎可写根 + 写进系统提示。cwd 仍是默认目录。 */
  extraRoots?: string[]
  /** 产品系统注入的工作根(如活动 Amadeus Vault):照常展示,但不能当成用户临时根删除。 */
  lockedRoots?: string[]
  /** 缺省(非 host 会话)=不显示添加/移除入口 —— 沙箱会话没有本机目录可言。 */
  onAddRoot?: () => void
  onRemoveRoot?: (path: string) => void
}) {
  const { t, locale } = useI18n()
  const toolOwnerName = usePluginToolName()
  const toolLabelFor = useToolLabelOf(locale)
  const f0 = useMemo(() => summarizeTask(messages, running, hostCwd), [messages, running, hostCwd])
  // 「改动」卡(方案 C):引擎给得出真改动时,写盘工具改的文件归它(带增减、能撤销),「产物」只留展示出来的文件和图
  const changes = useChangesCard(sessionId)
  const displayed = useMemo(() => new Set(messages.flatMap((m) => (m.displayFiles || []).map((d) => d.path || d.name))), [messages])
  const f = useMemo(() => (changes.show && !changes.failed ? { ...f0, outputs: f0.outputs.filter((o) => displayed.has(o.path || o.name)) } : f0), [f0, changes.show, changes.failed, displayed])
  // 「正在编辑」事实:进行中的编辑类工具调用的目标文件(参数还在流式时也尽力提取)。
  const editing = useMemo(() => (running && onShowEditing ? findLiveEdit(messages, cwd) : null), [messages, running, cwd, onShowEditing])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    // 1s 一跳:m:ss 的秒位必须逐秒走,5s 一档会跳着数。运行中 messages 本就在流式重渲,这点开销可忽略。
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [running])
  useProcessFeed(messages) // 轮询 + 起 / 停进程后立刻刷(和输入卡上方的后台胶囊共用一份)
  const procs = useSessionProcesses(sessionId)
  // 插件卡按会话的模式筛:内置模式只拿掉被点名为课题条 / 空会话卡的,插件模式按它的声明筛;声明点名、模式还没登记上(闸关着或还在问引擎)的卡不出(规则见 useModeRender.railPluginCards)
  const allPlugins = useSummaryCards()
  const railModeId = useSessionModeId(sessionId)
  const knownModes = useKnownModeRenders(railModeId)
  const heldCards = useHeldModeCards()
  const plugins = useMemo(() => railPluginCards(allPlugins, railModeId, knownModes, heldCards), [allPlugins, railModeId, knownModes, heldCards])
  const [pluginState, setPluginState] = useState<Record<string, { count?: number | null; hidden?: boolean }>>({})
  const patchPlugin = useMemo(() => (key: string, patch: { count?: number | null; hidden?: boolean }) =>
    setPluginState((s) => ({ ...s, [key]: { ...s[key], ...patch } })), [])
  const prefs = useSummaryPrefs()
  const sessKey = sessionId ?? ''
  const sbx = useSandboxRail(sessionId) // 这个对话起的插件沙箱(别的对话看不到)
  // 钉在卡片区的小组件(Dashboards/卡片区.dashboard.md):按显示范围筛,最多 3 张,顺序 = 板上的顺序。手机不画。
  const railBoard = useBoardWidgets('rail')
  const railRefs = railBoard.status === 'ok' && currentPlatform() === 'desktop' ? railBoard.items.map((w) => w.ref) : []
  const railStates = useWidgets(railRefs.map((r) => r.id))
  const sessionSlug = useSessionAgentSlug(sessionId)
  const railWidgets = railRefs.flatMap((r, i) => (railShows(r, railStates[i], sessionSlug, cwd) ? [{ ref: r, st: railStates[i] }] : [])).slice(0, RAIL_WIDGETS_MAX)

  const elapsed = running && f.startedAt ? now - f.startedAt : 0
  const done = f.todos.filter((x) => x.status === 'completed').length
  // 「正在做」那一行跟过程行同一套写法:插件给了整句就用整句(earlier 取它所在那条回答里更早的调用)
  const act = f.action ? describeTool(f.action, toolOwnerName, (ev) => toolLabelFor(ev, 'running', messages.find((m) => m.toolEvents?.some((x) => x.id === ev.id))?.toolEvents)) : null
  const StateIcon = f.state === 'attention' ? AlertTriangle
    : f.state === 'error' ? XCircle
    : f.state === 'stopped' ? CircleStop
    : f.state === 'interrupted' ? CirclePause
    : f.state === 'running' ? null
    : CheckCircle2
  // 助手一句都没回过的会话不报「已完成」:空会话是 idle、只有用户消息的是 done,原先都显示「已完成」(W-03 / Codex r3a-3)
  const showState = !((f.state === 'idle' || f.state === 'done') && !messages.some((m) => m.role === 'assistant'))
  const runningProcs = procs.filter((p) => p.status === 'running').length

  // 开合(summaryOpen.ts):每张在场的卡报一次「现在有几条」,变多了就开;在渲染里按存着的上一份推一步,提交后写回
  const sigs: CardSig[] = []
  if (hasFacts(f) || teamStatus) sigs.push({ id: 'progress', count: f.todos.length + f.attention.length, dflt: true })
  if (sbx) sigs.push({ id: 'sandbox', count: 1, dflt: true })
  if (sessionId && procs.length) sigs.push({ id: 'bg', count: procs.length, live: runningProcs > 0, dflt: runningProcs > 0 })
  if (sessionId && changes.show) sigs.push({ id: 'changes', count: changes.files.length, dflt: true })
  if (f.outputs.length > 0) sigs.push({ id: 'outputs', count: f.outputs.length, dflt: true })
  // 卡上的数字把搜索词下面挂的结果也算进去(搜索来源编号)
  const sourceRows = f.sources.reduce((n, sc) => n + 1 + (sc.results?.length ?? 0), 0)
  if (f.sources.length > 0) sigs.push({ id: 'sources', count: sourceRows, dflt: false })
  // 只数用户自己加的:笔记库根是系统并进来的(异步加载完才到),不算「来了新东西」
  if (cwd) sigs.push({ id: 'scope', count: 1 + extraRoots.filter((r) => !lockedRoots.includes(r)).length, dflt: false })
  const topics = useDmTopics(dmTopics ? sessionId : null)
  if (topics.length) sigs.push({ id: 'topics', count: topics.length, dflt: true })
  if (sessionId) for (const p of plugins) if (!pluginState[p.key]?.hidden) sigs.push({ id: p.key, count: pluginState[p.key]?.count ?? 0, dflt: !p.defaultCollapsed })
  // 记一笔多一行 = 计数变多 → 收着的卡自己打开(同其它卡的规则)
  for (const w of railWidgets) sigs.push({ id: `widget:${w.ref.id}`, count: w.st.status === 'ok' && w.st.widget.records.status === 'ok' ? w.st.widget.records.rows.length : 0, dflt: true })
  const stored = useSummaryOpen((st) => st.by[sessKey])
  const sess = stepOpen(stored, sigs, running)
  useLayoutEffect(() => syncOpen(sessKey, sigs, running))
  // 指针停着的那张:开着就先别自动收(读到一半被收走),指针离开再按规则来
  // 带上会话:换会话时指针没动,上一个会话停着的那张不能把新会话的同名卡撑开
  const [hoverAt, setHover] = useState<{ k: string; id: string } | null>(null)
  const hover = hoverAt?.k === sessKey ? hoverAt.id : null
  const shownOpen = useRef<Record<string, boolean>>({})
  const [fit, setFit] = useState<{ squeezed: string[]; cap: Record<string, number>; pairTight?: boolean }>({ squeezed: [], cap: {} })
  const deskTouched = useDeskTouch((st) => st.by[sessKey])
  const isOpen = (id: string, dflt: boolean): boolean =>
    sess.user[id] ?? ((hover === id && !!shownOpen.current[id]) || ((sess.auto[id] ?? dflt) && !fit.squeezed.includes(id)))
  const toggle = (id: string) => (o: boolean) => setUserOpen(sessKey, id, o)

  const cards: Record<string, React.ReactNode> = {}
  if (hasFacts(f) || teamStatus) {
    cards.progress = (
      <SummaryCard key="progress" id="progress" className="t2-tsum-in" bodyCap={fit.cap.progress} squeezed={fit.squeezed.includes('progress')} open={isOpen('progress', true)} onToggle={toggle('progress')}
        head={showState ? (
          <span className={`t2-tsum-state ${f.state}`} role="status" aria-live="polite">
            {StateIcon && <StateIcon size={14} />}
            <span className={`t2-tsum-state-tx${f.state === 'running' ? ' chat-run-shimmer-text' : ''}`}>{t(`tsum.state.${f.state === 'idle' ? 'done' : f.state}`)}</span>
          </span>
        ) : <span>{t('tsum.progress')}</span>}
        count={f.todos.length > 0 ? `${done}/${f.todos.length}` : undefined}
      >
        {teamStatus}
        {elapsed >= 30_000 && <div className="t2-tsum-sub">{t('tsum.elapsed', { t: fmtDur(elapsed) })}</div>}
        {act && <div className="t2-tsum-sub" title={act.sentence ? toolVerb(act, f.action!, t) : act.target}>{act.note || `${toolVerb(act, f.action!, t)}${act.sentence ? '' : ` ${act.target}`}`}</div>}
        {editing && onShowEditing && (
          <button className="t2-tsum-edit" title={`${t('tsum.editingTip')}:${editing.path}`} onClick={() => onShowEditing(editing.path)}>
            <Pencil size={11} />
            <span className="t2-tsum-edit-tx">{t('tsum.editing')} {editing.name}</span>
          </button>
        )}
        {f.state === 'error' && f.error && <div className="t2-tsum-sub err" title={f.error}>{humanizeRunError(f.error, t)}</div>}
        {f.state === 'error' && <ReloginChip error={f.error ?? undefined} modelId={modelId} />}
        {f.state === 'error' && !running && onRetry && (
          <div className="t2-retry-row t2-tsum-retry">
            {onContinue && <button type="button" className="t2-retry-btn lead" data-testid="tsum-continue" title={t('chat.continueTip')} onClick={onContinue}><StepForward size={13} />{t('chat.continue')}</button>}
            <button type="button" className={onContinue ? 't2-retry-btn' : 't2-retry-btn lead'} data-testid="tsum-retry" title={onContinue ? t('chat.regenerateTip') : undefined} onClick={onRetry}><RotateCcw size={13} />{t(onContinue ? 'chat.action.regenerate' : 'chat.retry')}</button>
          </div>
        )}
        {f.attention.length > 0 && (
          <button className="t2-tsum-attn" onClick={onJumpToAttention}>
            {f.attention[0].kind === 'approval'
              ? t('tsum.attention.approval', { name: f.attention[0].table ? tableQuestion(f.attention[0].table, t as (k: string, v?: Record<string, unknown>) => string, false) : f.attention[0].text })
              : t('tsum.attention.inquiry')}
            {f.attention.length > 1 && <span className="t2-tsum-count">+{f.attention.length - 1}</span>}
          </button>
        )}
        {f.todos.map((td, i) => (
          <div key={i} className={`t2-tsum-todo ${td.status}`}>
            <span key={td.status} className="t2-tsum-todo-mark">{td.status === 'completed' ? '✓' : td.status === 'in_progress' ? '●' : '○'}</span>
            <span className="t2-tsum-todo-tx" title={td.content}>{td.content}</span>
          </div>
        ))}
      </SummaryCard>
    )
  }

  if (sessionId && procs.length) {
    const full = runningProcs >= PROCESS_CAP
    cards.bg = (
      // 有在跑的才默认展开(用户点过就按用户的);满 10 个时计数换成 10/10,提示新的会被拒
      <SummaryCard key="bg" id="bg" bodyCap={fit.cap.bg} squeezed={fit.squeezed.includes('bg')} open={isOpen('bg', runningProcs > 0)} onToggle={toggle('bg')} head={<span>{t('tsum.bg')}</span>}
        count={full ? `${runningProcs}/${PROCESS_CAP}` : procs.length} countTitle={full ? t('tsum.bg.cap', { n: PROCESS_CAP }) : undefined}>
        {procs.map((p) => <BgRow key={p.id} p={p} sessionId={sessionId} />)}
      </SummaryCard>
    )
  }

  if (sessionId && changes.show) {
    cards.changes = (
      <SummaryCard key="changes" id="changes" bodyCap={fit.cap.changes} squeezed={fit.squeezed.includes('changes')} open={isOpen('changes', true)} onToggle={toggle('changes')}
        head={<span>{t('changes.title')}</span>} actions={<ChangeScopeSeg scope={changes.scope} />} count={changes.files.length || undefined}>
        <ChangesCardBody sessionId={sessionId} scope={changes.scope} win={changes.win} files={changes.files} loading={changes.loading} failed={changes.failed} cwd={cwd} />
      </SummaryCard>
    )
  }

  if (f.outputs.length > 0) {
    cards.outputs = (
      <SummaryCard key="outputs" id="outputs" bodyCap={fit.cap.outputs} squeezed={fit.squeezed.includes('outputs')} open={isOpen('outputs', true)} onToggle={toggle('outputs')} head={<span>{t('tsum.outputs')}</span>} count={f.outputs.length}>
        {f.outputs.map((o) => {
          const label = baseName(o.name || o.path || '')
          const body = <><FileText size={14} /><span className="t2-tsum-row-tx">{label}</span></>
          // 可点的行必须是 <button>:<div onClick> 键盘 Tab 不到、读屏也不认。
          return onOpenFile ? (
            <button key={o.path || o.name} type="button" className="t2-tsum-row act" title={o.path || o.name}
              aria-label={`${t('tsum.openFile')}:${label}`}
              onClick={() => onOpenFile(o)}>{body}</button>
          ) : (
            <div key={o.path || o.name} className="t2-tsum-row" title={o.path || o.name}>{body}</div>
          )
        })}
      </SummaryCard>
    )
  }

  if (f.sources.length > 0) {
    cards.sources = (
      <SummaryCard key="sources" id="sources" bodyCap={fit.cap.sources} squeezed={fit.squeezed.includes('sources')} open={isOpen('sources', false)} onToggle={toggle('sources')} head={<span>{t('tsum.sources')}</span>} count={sourceRows}>
        {f.sources.map((sc) => {
          const Icon = SRC_ICON[sc.kind]
          const key = `${sc.kind}:${sc.id}`
          const body = (
            <>
              {sc.n != null ? <span className="t2-tsum-n">{sc.n}</span> : <Icon size={14} />}<span className="t2-tsum-row-tx">{sc.label}</span>
              {sc.hits > 1 && <span className="t2-tsum-hits">×{sc.hits}</span>}
            </>
          )
          // 搜索词下面挂这次搜到的结果,编号与正文一致(citeSources);读过的那页并在结果这一行
          if (sc.kind === 'search' && sc.results?.length) {
            return (
              <Fragment key={key}>
                <div className="t2-tsum-row" title={sc.id}>{body}</div>
                {sc.results.map((r) => <SourceResultRow key={r.key} r={r} />)}
              </Fragment>
            )
          }
          // 网页来源与聊天正文里的网页引用**同一条路**:「应用内链接」开关勾着且 Desk 能显示就在 Desk 里开,
          // 否则退回原出口(主区标签 / 系统浏览器,按同一个开关;缺省交给系统浏览器)。
          // ⚠️ 早先这里是 `<a target="_blank">` 直接交给主进程转外链 —— 于是同一张卡里文件来源进
          //    Desk、网页来源开新标签,用户实报「有时候 Desk 有时候新标签」。别改回去。
          // quote 给空串:来源行的标签是**主机名 + ×N 命中数**,拿它当引语搜索纯属噪音。
          if (sc.kind === 'web') {
            return sc.hoverKey
              ? <CiteRailLink key={key} hoverKey={sc.hoverKey} href={sc.id} title={`${t('tsum.openWeb')}:${sc.id}`}>{body}</CiteRailLink>
              : <ChatWebLink key={key} className="t2-tsum-row act" href={sc.id} quote=""
                title={`${t('tsum.openWeb')}:${sc.id}`}>{body}</ChatWebLink>
          }
          // 目录/搜索没有「打开」的对应物,保持纯展示。
          if (sc.kind !== 'file' || !onOpenFile) return <div key={key} className="t2-tsum-row" title={sc.id}>{body}</div>
          return (
            <button key={key} type="button" className="t2-tsum-row act" title={sc.id}
              aria-label={`${t('tsum.openFile')}:${sc.label}`}
              onClick={() => onOpenFile({ name: sc.label, path: sc.id })}>{body}</button>
          )
        })}
      </SummaryCard>
    )
  }

  if (cwd) {
    cards.scope = (
      <SummaryCard key="scope" id="scope" bodyCap={fit.cap.scope} squeezed={fit.squeezed.includes('scope')} open={isOpen('scope', false)} onToggle={toggle('scope')} head={<span>{t('tsum.scope')}</span>}
        count={1 + extraRoots.length}
        actions={onAddRoot ? <CardAction icon={<Plus size={13} />} label={`${t('tsum.scope.add')} — ${t('tsum.scope.hint')}`} run={onAddRoot} /> : undefined}>
        {/* 默认目录永远排头 —— 它是相对路径的解析基准,不是可有可无的一行。 */}
        <div className="t2-tsum-row" title={`${t('tsum.scope.default')}:${cwd}`}>
          <FolderOpen size={14} /><span className="t2-tsum-row-tx">{baseName(cwd)}</span>
          <span className="t2-tsum-hits">{t('tsum.scope.default')}</span>
        </div>
        {extraRoots.map((r) => (
          <div key={r} className="t2-tsum-row t2-tsum-root" title={r}>
            <FolderOpen size={14} /><span className="t2-tsum-row-tx">{baseName(r)}</span>
            {onRemoveRoot && !lockedRoots.includes(r) && (
              <button type="button" className="t2-tsum-x" title={t('tsum.scope.remove')}
                aria-label={`${t('tsum.scope.remove')}:${baseName(r)}`} onClick={() => onRemoveRoot(r)}>
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </SummaryCard>
    )
  }

  if (sbx && sessionId) {
    cards.sandbox = <SandboxRailCard key="sandbox" live={sbx} sessionId={sessionId} open={isOpen('sandbox', true)} onToggle={toggle('sandbox')} bodyCap={fit.cap.sandbox} squeezed={fit.squeezed.includes('sandbox')} />
  }
  if (sessionId) {
    for (const p of plugins) {
      cards[p.key] = <PluginCard key={`${p.key}:${sessionId}`} entry={p} sessionId={sessionId} cwd={cwd ?? null} state={pluginState[p.key]} setState={patchPlugin}
        open={isOpen(p.key, !p.defaultCollapsed)} onToggle={toggle(p.key)} bodyCap={fit.cap[p.key]} squeezed={fit.squeezed.includes(p.key)} />
    }
  }
  for (const { ref } of railWidgets) {
    const k = `widget:${ref.id}`
    cards[k] = <RailWidgetCard key={k} id={ref.id} open={isOpen(k, true)} onToggle={toggle(k)} bodyCap={fit.cap[k]} squeezed={fit.squeezed.includes(k)} />
  }
  if (humanDesk) cards.humandesk = humanDesk
  if (sessionId && topics.length) cards.topics = <DmTopicsCard key="topics" sessionId={sessionId} topics={topics} open={isOpen('topics', true)} onToggle={toggle('topics')} />
  if (desk) cards.desk = desk

  const widgetKeys = railWidgets.map((w) => `widget:${w.ref.id}`)
  const first = knownModes.find(m => m.id === railModeId)?.surround?.rail?.cards?.[0]
  const lead = sessionId && plugins.find(p => p.key === first)
  const defaults = [...(lead ? [lead.key] : []), ...BUILTIN, ...(sessionId ? plugins.filter(p => p !== lead).map((p) => p.key) : []), ...widgetKeys, 'humandesk', 'topics', 'desk']
  // 小组件之间的先后只认板上的顺序(拖动写回板),和别的卡的相对位置照旧记在本机
  let wi = 0
  const ordered = orderCards(Object.keys(cards), defaults, withHumanDeskSlot(prefs.order)).map((k) => (k.startsWith('widget:') ? widgetKeys[wi++] : k))
  // .show = 有 Desk 之外的卡在场(藏起来的插件卡不算);Desk 自己在不在场由 CSS 的 :has(.agent-desk-card:not(.gone)) 判
  const show = ordered.some((k) => !isDeskCard(k) && !pluginState[k]?.hidden)

  const stackRef = useRef<HTMLElement>(null)
  const elevation = useSummaryElevation((st) => st.elevation)
  // 8.9(DESIGN §3 动效规矩 6):挂上 / 换会话之后、用户还没动过之前,栈与 Desk 卡直接到位 ——
  // ⌘J 开底栏会把聊天视图整个重挂一次,不能让摘要栏「又进场一遍」。用户在这个会话里点过 / 按过键之后,
  // 因内容出现的栈、新到的卡才进场。草稿发出第一条变成会话不算换会话。
  const [movedIn, setMovedIn] = useState<string | null>(null)
  if (movedIn === '' && sessKey) setMovedIn(sessKey)
  const still = movedIn !== sessKey
  useEffect(() => {
    if (!still) return
    const on = (): void => setMovedIn(sessKey)
    window.addEventListener('pointerdown', on, true)
    window.addEventListener('keydown', on, true)
    return () => { window.removeEventListener('pointerdown', on, true); window.removeEventListener('keydown', on, true) }
  }, [still, sessKey])
  // 第一次 ⌘J 开底栏:dockview 把主区 DOM 整个搬进新分栏(React 实例不换,上面的 still 拦不住),新分栏先按旧尺寸挂、
  // 随后才 setSize,容器查询跨 760 来回一次,栈按 @starting-style 又进场一遍(实测在搬家后 2 帧之外)。
  // 在 MutationObserver 回调里(渲染之前)挂 data-moved 压掉,搬家停下 MOVE_HOLD_MS 后摘掉。
  // ponytail: 盯整个 body 的子树增删,每批只对新增节点做一次 contains;真成了热点再收窄到 dockview 根
  useEffect(() => {
    const stack = stackRef.current
    if (!stack) return
    let t = 0
    const mo = new MutationObserver((recs) => {
      if (!recs.some((r) => Array.prototype.some.call(r.addedNodes, (n: Node) => n.contains(stack)))) return
      stack.setAttribute('data-moved', '')
      window.clearTimeout(t)
      t = window.setTimeout(() => stack.removeAttribute('data-moved'), MOVE_HOLD_MS)
    })
    mo.observe(document.body, { childList: true, subtree: true })
    return () => { mo.disconnect(); window.clearTimeout(t) }
  }, [])
  // 卡片 / 行的长出与缩回(summaryMotion.ts;栈 data-still / data-moved 时不播)
  useLayoutEffect(() => { const st = stackRef.current; return st ? watchStackMotion(st) : undefined }, [])
  // 限长(第三轮第 3 节的 2):整栈不超出车道。量每张卡收着的高度和开着时多出来的高度,放不下就收掉最久没来新东西的那张,
  // 只剩一张还放不下就缩它的正文封顶。收着的卡量不到正文(内容区跳过排版),用它上次开着时的高度,没开过按行数估。
  const bodyH = useRef<Record<string, number>>({})
  const live = useRef({ sess, hover, fit })
  live.current = { sess, hover, fit }
  const measure = useRef<() => void>(() => {})
  measure.current = () => {
    const st = stackRef.current
    const rail = st?.parentElement
    if (!st || !rail || st.offsetParent === null) return
    const { sess: s, hover: hv, fit: cur } = live.current
    const px = (v: string): number => parseFloat(v) || 0
    const rcs = getComputedStyle(rail), scs = getComputedStyle(st)
    const avail = rail.clientHeight - px(rcs.paddingTop) - px(rcs.paddingBottom) - px(scs.paddingTop) - px(scs.paddingBottom)
    const list: FitCard[] = []
    const mts: Record<string, number> = {}
    for (const el of st.children) {
      if (!(el instanceof HTMLDetailsElement) || !el.dataset.card || el.offsetParent === null) continue
      const id = el.dataset.card
      shownOpen.current[id] = el.open
      const head = el.querySelector<HTMLElement>(':scope > summary')
      const body = el.querySelector<HTMLElement>(':scope > .t2-card-body')
      const cs = getComputedStyle(el)
      const headH = (head?.offsetHeight ?? 0) + px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth)
      let extra = 0
      if (body && getComputedStyle(body).display !== 'none') {
        const mt = mts[id] = px(getComputedStyle(body).marginTop)
        if (el.open) bodyH.current[id] = extra = mt + (isDeskCard(id) ? body.offsetHeight : Math.min(body.scrollHeight, BODY_MAX))
        else extra = bodyH.current[id] ?? mt + (isDeskCard(id) ? DESK_BODY_GUESS : Math.min(BODY_MAX, body.childElementCount * 30))
      } else if (isDeskCard(id)) extra = bodyH.current[id] ?? DESK_BODY_GUESS
      // Desk 卡:想不想开看卡片自己报的 data-want(被两卡互斥收起时 DOM 是收着的,不能拿它当「不想开」,否则来回翻)
      const want = isDeskCard(id) ? el.dataset.want === '1' : (s.user[id] ?? ((hv === id && el.open) || (s.auto[id] ?? el.open)))
      list.push({ id, open: want, squeezable: id !== 'progress' && !isDeskCard(id) && s.user[id] === undefined && hv !== id, last: s.last[id] ?? 0, head: headH, body: extra })
    }
    const gap = px(scs.rowGap)
    // 两张 Desk 卡都想开:先照旧收别的卡;还放不下 → 收掉没碰过的那张 Desk 卡(squeezedDeskCard),别的卡按腾出来的地方再排一次
    const fitted = fitCards(list, avail, gap, cur.squeezed)
    const desks = list.filter((c) => isDeskCard(c.id) && c.open)
    const rest = list.reduce((t, c) => t + c.head + (!isDeskCard(c.id) && c.open && !fitted.squeezed.includes(c.id) ? c.body : 0), 0) + gap * Math.max(0, list.length - 1)
    const pairTight = desks.length === 2 && deskPairTight(rest, desks[0].body + desks[1].body, avail, !!cur.pairTight)
    const shut = squeezedDeskCard(pairTight, useDeskTouch.getState().by[sessKey])
    const next = { ...(shut ? fitCards(list.map((c) => (c.id === shut ? { ...c, open: false } : c)), avail, gap, cur.squeezed) : fitted), ...(pairTight ? { pairTight: true } : {}) }
    for (const id in next.cap) next.cap[id] -= mts[id] ?? 0 // fitCards 按「开着多出来的高度」(含正文上边距)算,封顶写在正文自己的 max-height 上
    if (JSON.stringify(next) !== JSON.stringify(cur)) setFit(next)
  }
  // Let the parent finish positioning the long chat before reading rail geometry.
  // ResizeObserver covers actual size changes; this also covers user/hover priorities
  // that can change without resizing a card. Coalesce commits within the same frame.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => measure.current())
    return () => cancelAnimationFrame(frame)
  })
  const ro = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const st = stackRef.current
    if (!st) return
    // 车道变高变矮(窗口、底栏)、卡片自己变高(插件卡正文、行增删)都重量一次
    ro.current = new ResizeObserver(() => measure.current())
    if (st.parentElement) ro.current.observe(st.parentElement)
    return () => { ro.current?.disconnect(); ro.current = null }
  }, [])
  useLayoutEffect(() => { for (const c of stackRef.current?.children ?? []) if ((c as HTMLElement).dataset.card) ro.current?.observe(c) })
  const defaultsRef = useRef(defaults)
  defaultsRef.current = defaults
  const [menu, setMenu] = useState<CtxMenu>(null)
  // 拖到一半摘要栏没了(关对话 / 切画布 / 插件卡被撤):收掉窗口上的监听,别留着拖一张已脱离的卡
  const dragOff = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => dragOff.current?.(), [])
  const orderedRef = useRef(ordered)
  orderedRef.current = ordered
  const railScopeRef = useRef<Record<string, 'all' | undefined>>({})
  railScopeRef.current = Object.fromEntries(railWidgets.map((w) => [`widget:${w.ref.id}`, w.ref.scope]))
  const api = useMemo<RailApi>(() => {
    const seq = (): string[] => fullOrder(defaultsRef.current, withHumanDeskSlot(useSummaryPrefs.getState().order))
    return {
      grip: (id, e) => {
        dragOff.current?.()
        dragOff.current = dragCard(stackRef.current, id, e, (before) => {
          setCardOrder(moveCard(seq(), id, before))
          if (!id.startsWith('widget:')) return
          const vis = moveCard(orderedRef.current, id, before).filter((k) => k.startsWith('widget:'))
          const next = vis[vis.indexOf(id) + 1]
          void moveOnBoard('rail', id.slice(7), next ? next.slice(7) : null).catch(() => {})
        })
      },
      menu: (id, e) => {
        e.preventDefault(); e.stopPropagation()
        const vis = orderedRef.current
        // 键盘弹出的 contextmenu 没有指针坐标:贴卡头左下角
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left + 12, y: r.bottom }
        setMenu({ ...at, items: [
          { label: t('tsum.card.top'), icon: <ArrowUpToLine size={13} />, disabled: vis[0] === id,
            run: () => { const s = seq(); setCardOrder(moveCard(s, id, s.find((k) => k !== id) ?? null)) } },
          { label: t('tsum.card.bottom'), icon: <ArrowDownToLine size={13} />, disabled: vis[vis.length - 1] === id,
            run: () => setCardOrder(moveCard(seq(), id, null)) },
          { label: t('tsum.card.reset'), icon: <RotateCcw size={13} />, separatorBefore: true, disabled: !useSummaryPrefs.getState().order,
            run: () => setCardOrder(undefined) },
          ...(id.startsWith('widget:') ? [
            // 插件组件(pw:…)本来就到处显示,没有「所有会话都显示」这一项
            ...(id.startsWith('widget:pw:') ? [] : [{ label: t('widget.railAll'), icon: <LayoutGrid size={13} />, separatorBefore: true, checked: railScopeRef.current[id] === 'all',
              run: () => void setRailScope(id.slice(7), railScopeRef.current[id] === 'all' ? undefined : 'all').catch(() => {}) }]),
            { label: t('widget.removeHere'), icon: <MinusCircle size={13} />, run: () => void removeFromBoard('rail', id.slice(7)).catch(() => {}) },
          ] : []),
        ] })
      },
    }
  }, [t])

  return (
    <RailCtx.Provider value={api}>
      <aside ref={stackRef} className={`t2-tsum${show ? ' show' : ''}`}
        onPointerOver={(e) => { const id = (e.target as Element).closest<HTMLElement>('[data-card]')?.dataset.card ?? null; if (id !== hover) setHover(id ? { k: sessKey, id } : null) }}
        onPointerLeave={() => setHover(null)}
        data-elev={elevation} data-still={still || undefined} aria-hidden={!show && !desk && !humanDesk} aria-busy={f.state === 'running'} aria-label={t('tsum.title')}>
        <DeskSqueezeContext.Provider value={squeezedDeskCard(!!fit.pairTight, deskTouched)}>
          {ordered.map((k) => cards[k])}
        </DeskSqueezeContext.Provider>
      </aside>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} autoFocus />}
    </RailCtx.Provider>
  )
}

