// 小组件(对话里做出来的卡)的宿主:对话卡头第二行(版本 · 归属 · 三个去处)+ 卡片区 / 仪表盘 / 主页按 id 画同一份原件。
// 网页型复用对话和笔记的隔离渲染器。对话以外不接续问。
// 网页卡的状态按 id 和网页内容共用。
// 原生界面状态(滑杆、勾选、按钮改过的值)按小组件 id 存本机一份,四处共用、换版本不清;形状变了的字段(数值↔选项、选项集、初值类型)按新版初值显示,不按名沿用(#1091)。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SketchCards } from './SketchCard'
import { reportSketchReceipt, sketchReceiptKey, watchSketchEdit } from './sketchReceipts'
import { currentPlatform } from '../services/platform'
import { Check, Ellipsis, House, LayoutDashboard, LayoutGrid, PanelRight } from 'lucide-react'
import { readUIDocument, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import type { SketchItem, ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { documentRecordFields } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { intelligentDocOf } from '../../../../tangu-agent/src/contracts/intelligentUiSurface'
import { parseWidgetCardLink, type WidgetTableLink } from '../../../../tangu-agent/src/contracts/widgetLink'
import type { WidgetTableProps, WidgetTableView } from './WidgetTable'
import { readTanguIntelligentUi } from '../amadeus/plugins/tanguSeam'
import { ContextMenu, type CtxMenu } from './RightPanel'
import { panelToast } from './PanelNotice'
import { registerMessages, useI18n } from '../i18n'
import { agentName } from '../agentName'
import { useApp } from '../stores/appStore'
import { useKnownWidgetRevision, isSettledWidget, projectOf, rememberWidgetProject, restoreWidget, savedChatWidget, savedWidgetOf, useWidget, viewKey, type SavedWidget, type WidgetOriginal, type WidgetRecordRow, type WidgetState } from '../services/widgetClient'
import { placeOnBoard, placeOnDashboard, removeFromBoard, setRailScope, useBoardWidgets } from '../services/widgetPlaces'
import { isOnHome, placeOnHome, readHomeLayout, removeFromHome, saveHomeLayout, useHomeLayout } from '../views/homeWidgets'
import { useHomePlace } from '../views/homeDestination'
import { useHomeAccount } from '../views/homeAccount'
import { setOnHomeFile, useHomeFileWidgets } from '../services/homePlaces'
import { usePageStore } from '../amadeus/store/pageStore'
import { isDashboardPath } from '@amadeus-shared/dashboard'
import { looksLikeComponentKey } from '@amadeus-shared/componentRef'
import { PluginWidgetFace, usePluginWidgetTitle } from './PluginWidgetFace'
import type { WidgetSurface } from '../amadeus/plugins/types'
import type { WidgetSize } from '../amadeus/plugins/widgetFaces'
import './WidgetHost.css'
import { sessionAgentSlug } from '../../../../tangu-agent/src/contracts/sessionAgent'

registerMessages({
  'widget.kind': { zh: '小组件', en: 'Widget' },
  'widget.toRail': { zh: '放进卡片区', en: 'Add to cards' },
  'widget.onRail': { zh: '已在卡片区', en: 'In cards' },
  'widget.toDash': { zh: '存到仪表盘', en: 'Save to dashboard' },
  'widget.onDash': { zh: '已在仪表盘', en: 'On dashboard' },
  'widget.toHome': { zh: '放到主页', en: 'Put on Home' },
  'widget.onHome': { zh: '已在主页', en: 'On Home' },
  'widget.tapRemove': { zh: '点一下拿掉', en: 'Click to remove' },
  'widget.more': { zh: '更多', en: 'More' },
  'widget.otherDash': { zh: '放到 {name}', en: 'Add to {name}' },
  'widget.noOtherDash': { zh: '还没有别的仪表盘', en: 'No other dashboards yet' },
  'widget.railAll': { zh: '卡片区：所有会话都显示', en: 'Cards: show in every chat' },
  'widget.homeFull': { zh: '下排和两栏都满了', en: 'The row and both side columns are full' },
  'widget.homeReadonly': { zh: '现在的主页是 Agent 的，放不进去；先换回自己的主页', en: "The current Home belongs to an agent and can't take widgets. Switch to your own Home first" },
  'widget.homePending': { zh: '主页还在准备，稍后再放', en: 'Home is still loading, try again shortly' },
  'widget.placeFailed': { zh: '没放成：{msg}', en: "Couldn't place it: {msg}" },
  'widget.err.vault': { zh: '智库没打开', en: 'No vault is open' },
  'widget.err.busy': { zh: '仪表盘一直在变，稍后再试', en: 'The dashboard keeps changing, try again later' },
  'widget.err.broken': { zh: '仪表盘里有这个版本读不懂的组件，先在仪表盘里处理它', en: 'The dashboard has a widget this version cannot read; fix it on the dashboard first' },
  'widget.err.newer': { zh: '仪表盘是更新的版本写的', en: 'The dashboard was written by a newer version' },
  'widget.err.layout': { zh: '仪表盘的布局和内容对不上，先打开它', en: "The dashboard layout doesn't match its cards; open it first" },
  'widget.err.yaml': { zh: '仪表盘开头的属性格式不对', en: 'The dashboard properties are not valid' },
  'widget.err.home': { zh: '读不到现在的主页，没有改动它', en: "Couldn't read the current Home. It was left unchanged" },
  'widget.err.account': { zh: '账号刚换过，没有写进主页', en: 'The account just changed. Home was left unchanged' },
  'widget.err.identity': { zh: '还在确认登录的账号，没有写进主页，稍后再试', en: 'Still confirming your account. Home was left unchanged, try again shortly' },
  'widget.err.moved': { zh: '主页刚换过（换了智库、引擎，或主页被重建），没有改动它', en: 'Home just changed (another vault or engine, or it was rebuilt). It was left unchanged' },
  'widget.err.unreadable': { zh: '主页文件的内容读不懂，没有改动它', en: "Couldn't understand the Home file. It was left unchanged" },
  'widget.err.otherVault': { zh: '这个主页属于另一个智库，没有改动它', en: 'This Home belongs to another vault. It was left unchanged' },
  'widget.err.gone': { zh: '主页文件已被删除，没有改动', en: 'The Home file was deleted. Nothing was changed' },
  'widget.err.save': { zh: '没能写进主页，请再试一次', en: "Couldn't save to Home. Try again" },
  'widget.err.switched': { zh: '中途换了智库，没有放上去', en: 'The vault changed partway. Nothing was placed' },
  'widget.owner.user': { zh: '所有 Agent', en: 'All agents' },
  'widget.owner.project': { zh: '这个项目', en: 'This project' },
  'widget.deleted.title': { zh: '这张卡已删除', en: 'This widget was deleted' },
  'widget.deleted.body': { zh: '30 天内能恢复，记录还在。', en: 'You can restore it within 30 days. Its records are kept.' },
  'widget.restore': { zh: '恢复', en: 'Restore' },
  'widget.removeHere': { zh: '从这里拿掉', en: 'Remove from here' },
  'widget.unreadable.title': { zh: '这台设备还读不到它', en: "This device can't read it yet" },
  'widget.unreadable.body': { zh: '可能还没同步到。不会当成删了，也不会清掉这里的摆放。', en: "It may not have synced yet. It isn't treated as deleted and stays where you put it." },
  'widget.recordsUnreadable': { zh: '记录读不到，先只显示卡面。', en: "Records couldn't be read. Showing the card only." },
  'widget.tableBroken': { zh: '「{name}」没能显示出来，重新打开应用再看', en: "{name} couldn't be shown. Reopen the app to try again" },
  'widget.old': { zh: '{title} 第 {rev} 版', en: '{title} v{rev}' },
  'widget.seeLatest': { zh: '看最新', en: 'See latest' },
})

export const widgetStateKey = (id: string): string => JSON.stringify(['widget', id, 1])

/** 「小组件 · v3 · Xyra」里的归属。 */
export function useWidgetOwner(w: Pick<WidgetOriginal, 'scope' | 'agentSlug'> | null | undefined, fallbackSlug?: string): string {
  const { t } = useI18n()
  const defs = useApp((s) => s.agentDefs)
  if (!w) return ''
  if (w.scope === 'user') return t('widget.owner.user')
  if (w.scope === 'project') return t('widget.owner.project')
  const slug = w.agentSlug || fallbackSlug
  return agentName(defs.find((a) => a.slug === slug)) || slug || ''
}

const rowsOf = (w: WidgetOriginal): WidgetRecordRow[] => (w.records.status === 'ok' ? w.records.rows : [])

function docOf(w: WidgetOriginal): UIDocument | null {
  try { return readUIDocument(JSON.parse(w.content)) } catch { return null }
}

// ── 连着多维表的小组件 ──
// 界面和读表都在 WidgetTable(只有连着表时才加载)。它是卡旁边的一个兄弟节点,把「连着…」、提示条、「记一笔」送进卡里留好的位置:
// 卡本身的树不换,生成中改过的值和焦点都在。
const SLOT_NONE: Omit<WidgetTableView, 'of'> = { records: [], table: { state: 'wait' } }
const UNREAD = { state: 'hide' as const }
function useWidgetTable({ id, title, link, widget, doc, inChat }: { id?: string; title: string; link: WidgetTableLink | null | undefined; widget?: WidgetOriginal; doc: UIDocument | null | undefined; inChat: boolean }) {
  const { t } = useI18n()
  const [Table, setTable] = useState<React.ComponentType<WidgetTableProps> | null>(null)
  const [broken, setBroken] = useState(false)
  const [view, setView] = useState<WidgetTableView | null>(null)
  const [chip, setChip] = useState<HTMLElement | null>(null)
  const [bars, setBars] = useState<HTMLElement | null>(null)
  const [foot, setFoot] = useState<HTMLElement | null>(null)
  const on = !!link && !!id
  useEffect(() => {
    if (!on || Table) return
    let live = true
    import('./WidgetTable').then((m) => { if (live) setTable(() => m.WidgetTable) }, () => { if (live) setBroken(true) })
    return () => { live = false }
  }, [on, Table])
  useEffect(() => { if (!on) setView(null) }, [on])
  const used = useMemo(() => (doc && on ? documentRecordFields(doc) : []), [doc, on])
  const onView = useCallback((v: WidgetTableView) => setView(v), [])
  if (!on) return null
  const now = view?.of === viewKey(id, link) ? view : SLOT_NONE // rows of another table never stand under this one's name
  return {
    records: now.records, table: broken ? UNREAD : now.table,
    chip: <span ref={setChip} className="wtable-slot" />,
    bars: <div ref={setBars} className="wtable-bars">{broken && t('widget.tableBroken', { name: link.name })}</div>,
    foot: <div ref={setFoot} className="wtable-foot" />,
    feed: Table && <Table id={id} title={title} link={link} widget={widget} used={used} slots={{ chip, bars, foot }} inChat={inChat} onView={onView} />,
  }
}

/** 问不到那台引擎的客户端(网页、手机):这张卡连着哪张表,看这一条回复里最后一次说到它的工具结果。 */
function linkInMessage(event: ToolEvent, messageEvents: readonly ToolEvent[] | undefined): { id: string; link: WidgetTableLink } | null {
  const id = savedWidgetOf(event.result)?.id
  if (!id) return null
  const last = [event, ...(messageEvents ?? [])].map((e) => parseWidgetCardLink(e.widgetLink)).filter((x) => x?.id === id).at(-1)
  return last?.link ? { id, link: last.link } : null
}

// ── 对话卡头第二行 ──
function MetaButton({ on, icon, label, disabled, onClick }: { on: boolean; icon: React.ReactNode; label: string; disabled?: boolean; onClick: (el: HTMLElement) => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <button type="button" className={`wgt-btn${on ? ' on' : ''}`} aria-pressed={on} aria-disabled={disabled || undefined} title={on ? t('widget.tapRemove') : undefined}
      onClick={(e) => { if (!disabled) onClick(e.currentTarget) }}>
      {on ? <Check size={13} /> : icon}{label}
    </button>
  )
}

export function WidgetMeta({ saved, deleted, sessionSlug, table }: { saved: SavedWidget; deleted: boolean; sessionSlug?: string; table?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n()
  const owner = useWidgetOwner(saved, sessionSlug)
  return (
    <div className="wgt-meta">
      <LayoutGrid size={12} /><span>{t('widget.kind')}</span><span className="wgt-dot">·</span><span>v{saved.rev}</span>
      {owner && <><span className="wgt-dot">·</span><span>{owner}</span></>}
      {table && <><span className="wgt-dot">·</span>{table}</>}
      <PlaceActions id={saved.id} disabled={deleted} railScope />
    </div>
  )
}

/** 摆放失败的已知原因(widgetBoard / widgetPlaces 抛的英文)→ 词条;别的原样显示。 */
const PLACE_ERRORS: Record<string, string> = {
  'vault is not open': 'widget.err.vault',
  'board changed too often, try again': 'widget.err.busy',
  'board has a widget this version cannot read': 'widget.err.broken',
  'board written by a newer format': 'widget.err.newer',
  'board layout does not match its blocks': 'widget.err.layout',
  'frontmatter is not valid YAML': 'widget.err.yaml',
  'home is not readable': 'widget.err.home',
  'account changed': 'widget.err.account',
  'home identity pending': 'widget.err.identity',
  'home changed': 'widget.err.moved',
  'home is not understood': 'widget.err.unreadable',
  'home belongs to another vault': 'widget.err.otherVault',
  'home is gone': 'widget.err.gone',
  'home save failed': 'widget.err.save',
  'vault switched': 'widget.err.switched',
}

/** 卡头那一排去处:放进卡片区 / 存到仪表盘 / 放到主页 / 更多。id = 小组件 id(w_…)或插件组件的引用键(pw:…);
 *  按 id 比「在不在」,所以同一组件不同参数是两张。railScope = 菜单里给「卡片区：所有会话都显示」(插件组件没有归属,本来就到处显示)。 */
export function PlaceActions({ id, disabled, railScope }: { id: string; disabled?: boolean; railScope?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const pages = usePageStore((s) => s.pages)
  const [menu, setMenu] = useState<CtxMenu>(null)
  const { acts, fail, rail, today, railItem } = usePlaces(id, { disabled })
  const off = !!disabled
  const boardPaths = new Set([rail, today].flatMap((s) => (s.status === 'ok' ? [s.path] : [])))
  const others = pages.filter((p) => isDashboardPath(p) && !boardPaths.has(p)).slice(0, 8)
  const root = useRef<HTMLSpanElement>(null)
  const inline = useActsFit(root, JSON.stringify(acts.map((a) => a.label)))
  return (
    <span className="wgt-acts" data-widget-place={id} data-folded={!inline || undefined} ref={root}>
      {inline && <PlaceActs acts={acts} />}
      <button type="button" className="wgt-btn wgt-more" aria-label={t('widget.more')} aria-disabled={off || undefined}
        onClick={(e) => {
          if (off) return
          const el = e.currentTarget
          const r = el.getBoundingClientRect()
          setMenu({
            x: r.right, y: r.bottom + 4, anchorTop: r.top,
            items: [
              ...(inline ? [] : acts.map((a) => ({ id: a.kind, label: a.label, icon: a.icon, checked: a.on, disabled: a.disabled, run: () => a.run(el) }))),
              ...(others.length
                ? others.map((p, i) => ({ separatorBefore: !inline && i === 0, label: t('widget.otherDash', { name: p.split('/').pop()!.replace(/\.dashboard\.md$/i, '') }), icon: <LayoutDashboard size={14} />, run: () => void placeOnDashboard(p, { id }).catch(fail) }))
                : [{ separatorBefore: !inline, label: t('widget.noOtherDash'), disabled: true, run: () => {} }]),
              ...(railScope ? [{ label: t('widget.railAll'), icon: <PanelRight size={14} />, separatorBefore: true, disabled: !railItem, checked: railItem?.ref.scope === 'all',
                run: () => void setRailScope(id, railItem?.ref.scope === 'all' ? undefined : 'all').catch(fail) }] : []),
            ],
          })
        }}><Ellipsis size={14} /></button>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </span>
  )
}

export type PlaceKind = 'rail' | 'dash' | 'home'
export interface PlaceAct { kind: PlaceKind; on: boolean; icon: React.ReactNode; label: string; disabled: boolean; run: (el?: HTMLElement) => void }

/** 三个去处的状态和动作。id = 要放的那份引用;null = 现在还没有能放的(没存的条件)。
 *  before:真要放之前先换出最终的 id(先存好视图、等它落盘),回 null = 不放。写入都走这里的同一条路。 */
export function usePlaces(id: string | null, { disabled, before }: { disabled?: boolean; before?: (kind: PlaceKind, el?: HTMLElement) => Promise<string | null> }) {
  const { t } = useI18n()
  const rail = useBoardWidgets('rail')
  const today = useBoardWidgets('today')
  const home = useHomeLayout()
  const place = useHomePlace()
  const homeFile = useHomeFileWidgets(place)
  const homeAccount = useHomeAccount().account
  const railItem = rail.status === 'ok' ? rail.items.find((w) => w.ref.id === id) : undefined
  const onDash = today.status === 'ok' && today.items.some((w) => w.ref.id === id)
  // 主页是哪份就看哪份:主页插件看本机摆放,仪表盘主页看那份文件里有没有这条引用(读不到 = 不亮)
  const onHome = !id ? false : place.kind === 'layout' ? isOnHome(home, id) : homeFile.status === 'ok' && homeFile.ids.includes(id)
  const off = !!disabled
  const fail = (e: unknown): void => {
    const raw = e instanceof Error ? e.message : String(e)
    const key = PLACE_ERRORS[raw]
    panelToast(t('widget.placeFailed', { msg: key ? t(key) : raw }), true)
  }
  const resolve = async (kind: PlaceKind, el?: HTMLElement): Promise<string | null> => {
    if (!before) return id
    // 起名、等落盘要一会儿,中间可能换了智库:后面的写入认的是当时打开的那个库,对不上就不放
    const scope = (): string => { const s = usePageStore.getState(); return JSON.stringify([s.vaultRoot, s.onlineVault?.vaultId ?? null]) }
    const from = scope()
    const target = await before(kind, el)
    if (target && scope() !== from) throw new Error('vault switched')
    return target
  }
  const toggleHome = async (el?: HTMLElement): Promise<void> => {
    if (place.kind === 'none') return
    if (place.kind === 'readonly' || place.kind === 'pending') { panelToast(t(place.kind === 'readonly' ? 'widget.homeReadonly' : 'widget.homePending'), true); return }
    // 先看放不放得下,再去换 id:换 id 可能要往用户的表里存一个视图,存完才说「满了」就晚了
    if (place.kind === 'layout' && !onHome && !placeOnHome(readHomeLayout(), id ?? 'pw:a/b~e30')) { panelToast(t('widget.homeFull'), true); return }
    const target = onHome ? id : await resolve('home', el)
    if (!target) return
    if (place.kind !== 'layout') { await setOnHomeFile(place, target, !onHome, homeAccount); return }
    const cur = readHomeLayout()
    if (isOnHome(cur, target)) { if (onHome) saveHomeLayout(removeFromHome(cur, target)); return }
    const next = placeOnHome(cur, target)
    if (!next) { panelToast(t('widget.homeFull'), true); return }
    saveHomeLayout(next)
  }
  const toggleBoard = async (kind: 'rail' | 'dash', on: boolean, el?: HTMLElement): Promise<void> => {
    const board = kind === 'rail' ? 'rail' : 'today'
    if (on) { if (id) await removeFromBoard(board, id); return }
    const target = await resolve(kind, el)
    if (target) await placeOnBoard(board, { id: target })
  }
  const act = (kind: PlaceKind, on: boolean, icon: React.ReactNode, offKey: string, onKey: string, go: (el?: HTMLElement) => Promise<void>): PlaceAct =>
    ({ kind, on, icon, label: t(on ? onKey : offKey), disabled: off, run: (el) => { if (!off) void go(el).catch(fail) } })
  const acts = [
    act('rail', !!railItem, <PanelRight size={13} />, 'widget.toRail', 'widget.onRail', (el) => toggleBoard('rail', !!railItem, el)),
    act('dash', onDash, <LayoutDashboard size={13} />, 'widget.toDash', 'widget.onDash', (el) => toggleBoard('dash', onDash, el)),
    ...(place.kind === 'none' ? [] : [act('home', onHome, <House size={13} />, 'widget.toHome', 'widget.onHome', toggleHome)]),
  ]
  return { acts, fail, rail, today, railItem }
}

/** Whether the three buttons fit on one line with the rest of the head; otherwise they go into the menu, as on table cards.
 *  They are measured while they are drawn, and that width is kept for when they are folded. */
function useActsFit(root: React.RefObject<HTMLSpanElement | null>, labels: string): boolean {
  const [seen, setSeen] = useState({ labels, fits: true })
  const inline = seen.labels !== labels || seen.fits // new labels: drawn once to be measured, before anything is painted
  const wide = useRef({ width: 0, font: '' })
  useLayoutEffect(() => {
    const el = root.current, head = el?.parentElement
    if (!el || !head) return
    // Layout widths, so a card that is just being scaled into place measures the same; margins count (the chip has negative ones).
    const width = (n: Element): number => { const s = getComputedStyle(n); return (n instanceof HTMLElement ? n.offsetWidth : n.getBoundingClientRect().width) + (parseFloat(s.marginLeft) || 0) + (parseFloat(s.marginRight) || 0) }
    const read = (): void => {
      if (!head.clientWidth) return // not shown: nothing to measure
      const style = getComputedStyle(head), gap = parseFloat(style.columnGap) || 0
      const flat = (n: Element): Element[] => (getComputedStyle(n).display === 'contents' ? [...n.children].flatMap(flat) : [n])
      const buttons = [...el.children]
      if (buttons.length > 1) wide.current = { width: buttons.reduce((w, n) => w + width(n) + 4, -4), font: style.fontSize }
      else if (wide.current.font !== style.fontSize) { setSeen({ labels, fits: true }); return } // other font size: draw them once to measure again
      const used = [...head.children].filter((n) => n !== el).flatMap(flat).reduce((w, n) => w + width(n) + gap, wide.current.width)
      const fits = used <= head.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1
      setSeen((was) => (was.labels === labels && was.fits === fits ? was : { labels, fits }))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const size = new ResizeObserver(read), text = new MutationObserver(read)
    size.observe(head)
    text.observe(head, { childList: true, subtree: true, characterData: true })
    return () => { size.disconnect(); text.disconnect() }
  }, [root, labels])
  return inline
}

function PlaceActs({ acts }: { acts: PlaceAct[] }): React.JSX.Element {
  return <>{acts.map((a) => <MetaButton key={a.kind} on={a.on} disabled={a.disabled} icon={a.icon} label={a.label} onClick={a.run} />)}</>
}
/** 三个去处的一排按钮,不带「更多」(自己画卡头的组件用)。 */
export const PlaceButtons = ({ acts }: { acts: PlaceAct[] }): React.JSX.Element => <span className="wgt-acts"><PlaceActs acts={acts} /></span>

/** 对话里的 intelligent_ui 调用:存成了小组件的,标题下多一行卡头;同一张改过几版,只有最新那次是活的,之前的压成一行。
 *  生成中与存好后是同一棵树(#1090 07a):结果回来才认出小组件,换一棵树会把生成中改过的值、焦点和选区都扔掉。 */
export function ChatIntelligentUi({ event, messageEvents, live, stateScope, onAsk, onCompose, sessionId, messageId }: { event: ToolEvent; messageEvents?: readonly ToolEvent[]; live: boolean; stateScope?: string; onAsk?: (text: string) => void; onCompose?: (text: string) => void; sessionId?: string; messageId?: string }): React.JSX.Element {
  const saved = savedChatWidget(event)
  if (!readTanguIntelligentUi()) return <></> // 只在 Tangu 的对话里用到,Tangu 激活时已交出渲染件
  return <ChatWidgetCall messageEvents={messageEvents} event={event} live={live} onAsk={onAsk} onCompose={onCompose} saved={saved} sessionId={sessionId} messageId={messageId} stateScope={stateScope} />
}

function useChatOriginal(saved: SavedWidget | null, sessionId?: string) {
  const project = useApp((s) => saved?.scope === 'project' && sessionId
    ? [...s.sessions, ...s.archivedSessions].find((x) => x.id === sessionId)?.project_path : undefined)
  const id = saved?.id
  useEffect(() => { if (id && project) rememberWidgetProject(id, project) }, [id, project])
  return useWidget(id, saved?.rev)
}

function OlderWidget({ saved, latest }: { saved: SavedWidget; latest: WidgetOriginal | null }) {
  const { t } = useI18n()
  const [peek, setPeek] = useState(false)
  const jump = (): void => {
    const live = [...document.querySelectorAll<HTMLElement>(`[data-widget-id="${saved.id}"][data-widget-live]`)].at(-1)
    if (live) live.scrollIntoView({ block: 'center', behavior: 'smooth' }); else setPeek((v) => !v)
  }
  return (
    <div className="wgt-old" data-widget-id={saved.id}>
      <div className="wgt-old-line"><LayoutGrid size={13} /><span>{t('widget.old', { title: latest?.title || saved.name, rev: saved.rev })}</span><span className="wgt-dot">·</span>
        <button type="button" className="wgt-link" onClick={jump}>{t('widget.seeLatest')}</button></div>
      {peek && <div className="wgt-peek"><WidgetHost id={saved.id} /></div>}
    </div>
  )
}

type ChatSketchProps = Omit<React.ComponentProps<typeof SketchCards>, 'items'> & {
  item: SketchItem
  event?: ToolEvent
  sessionId?: string
}

export function ChatSketch({ item, event, sessionId, ...props }: ChatSketchProps) {
  const saved = event && !item.draft ? savedChatWidget(event) : null
  const state = useChatOriginal(saved, sessionId)
  const knownRev = useKnownWidgetRevision(saved?.id, saved?.rev)
  const slug = useSessionAgentSlug(saved ? sessionId : undefined)
  const latest = state.status === 'ok' && state.widget.id === saved?.id ? state.widget : null
  const superseded = !!saved && Math.max(knownRev, latest?.rev ?? 0) > saved.rev
  const editKey = saved && !item.html && props.stateScope ? sketchReceiptKey(props.stateScope, item.callId) : null
  useEffect(() => editKey ? watchSketchEdit(editKey, superseded) : undefined, [editKey, superseded])
  useEffect(() => {
    if (!saved || knownRev > saved.rev || item.html || !props.stateScope || state.status === 'loading' || !isSettledWidget(saved.id, state)) return
    if (latest && (latest.rev > saved.rev || (latest.rev === saved.rev && !latest.deletedAt && latest.entry === 'widget.html' && latest.content?.trim()))) return
    reportSketchReceipt(sketchReceiptKey(props.stateScope, item.callId), 'error', {
      stage: 'unsupported', message: 'Could not load the saved widget revision.',
    })
  }, [saved, knownRev, state, latest, props.stateScope, item.callId, item.html])
  if (saved && superseded) return <OlderWidget saved={saved} latest={latest} />
  if (saved && latest?.deletedAt) return <WidgetPlaceholder id={saved.id} kind="deleted" />
  // Keep the streaming iframe mounted. Only edits lack an inline document.
  if (!item.html) {
    if (!saved) return null
    if (state.status === 'loading') return <div className="wgt-host wgt-loading" aria-busy="true" />
    if (!latest || latest.rev !== saved.rev || latest.entry !== 'widget.html' || !latest.content?.trim())
      return <WidgetPlaceholder id={saved.id} kind="unreadable" />
    item = { ...item, html: latest.content, title: latest.title || latest.name }
  }
  return (
    <div data-widget-id={saved?.id} data-widget-live={saved ? '' : undefined}>
      <SketchCards {...props} widgetId={saved?.id} items={[item]} head={saved && <WidgetMeta saved={saved} deleted={false} sessionSlug={slug} />} />
    </div>
  )
}

function ChatWidgetCall({ event, messageEvents, live, onAsk, onCompose, saved, sessionId, messageId, stateScope }: { event: ToolEvent; messageEvents?: readonly ToolEvent[]; live: boolean; onAsk?: (text: string) => void; onCompose?: (text: string) => void; saved: SavedWidget | null; sessionId?: string; messageId?: string; stateScope?: string }): React.JSX.Element {
  const { t } = useI18n()
  const st = useChatOriginal(saved, sessionId)
  const sessionSlug = useSessionAgentSlug(saved ? sessionId : undefined)
  const latest = st.status === 'ok' ? st.widget : null
  const current = saved && latest && latest.rev === saved.rev ? latest : null
  const away = !saved && event.done && !event.isError ? linkInMessage(event, messageEvents) : null
  const doc = useMemo(() => (current?.link ? docOf(current) : away ? intelligentDocOf(event) : null), [current, away?.id, event]) // eslint-disable-line react-hooks/exhaustive-deps
  const table = useWidgetTable({ id: saved?.id ?? away?.id, title: doc?.title ?? saved?.name ?? '', link: current ? (current.deletedAt ? null : current.link) : away?.link, widget: current ?? undefined, doc, inChat: true })
  if (saved && latest && latest.rev > saved.rev) return <OlderWidget saved={saved} latest={latest} />
  const records = current ? rowsOf(current) : undefined
  const unread = current?.records.status === 'error' // no total of a ledger that could not be read
  const IntelligentUi = readTanguIntelligentUi()?.IntelligentUi
  if (!IntelligentUi) return <></>
  // 存好后状态改存小组件自己的键(卡片区 / 仪表盘共用);生成中改过的那几项由 NativeDocument 交接过去。
  return (
    <div data-widget-id={saved?.id} data-widget-live={saved ? '' : undefined}>
      <IntelligentUi messageEvents={messageEvents} event={event} live={live} onAsk={onAsk} onCompose={onCompose} actionScope={sessionId} records={table ? table.records : records} table={table?.table ?? (unread ? UNREAD : undefined)} foot={table?.foot} stateScope={stateScope} stateKey={saved ? widgetStateKey(saved.id) : undefined} sessionId={sessionId} messageId={saved ? undefined : messageId}
        head={saved ? <><WidgetMeta saved={saved} deleted={!!latest?.deletedAt} sessionSlug={sessionSlug} table={table?.chip} />{table?.bars}{unread && <div className="wgt-note">{t('widget.recordsUnreadable')}</div>}</>
          : table ? <><div className="wgt-meta">{table.chip}</div>{table.bars}</> : undefined} />
      {table?.feed}
    </div>
  )
}

// ── 三处的卡身 ──
export function WidgetPlaceholder({ kind, id, onRemove }: { kind: 'deleted' | 'unreadable'; id: string; onRemove?: () => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="wgt-ph">
      <b>{t(`widget.${kind}.title`)}</b><span>{t(`widget.${kind}.body`)}</span>
      {kind === 'deleted' && (
        <span className="wgt-ph-acts">
          <button type="button" className="wgt-btn wgt-solid" onClick={() => void restoreWidget(id).catch((e) => panelToast(String(e), true))}>{t('widget.restore')}</button>
          {onRemove && <button type="button" className="wgt-btn wgt-solid" onClick={onRemove}>{t('widget.removeHere')}</button>}
        </span>
      )}
    </div>
  )
}

/** 卡片区 / 仪表盘 / 主页里的一张小组件:不画标题(各处卡头自己画),正文复用原生文档或隔离的网页卡。
 *  id 是插件组件的引用键(pw:…)时交给插件自己画(PluginWidgetFace);surface / size 只对它有用。 */
export function WidgetHost({ id, onRemove, titled, surface = 'dashboard', size }: { id: string; onRemove?: () => void; titled?: boolean; surface?: WidgetSurface; size?: WidgetSize | 'auto' }): React.JSX.Element {
  if (looksLikeComponentKey(id)) return <PluginWidgetFace id={id} surface={surface} size={size} onRemove={onRemove} />
  return <AgentWidgetHost id={id} onRemove={onRemove} titled={titled} />
}

function AgentWidgetHost({ id, onRemove, titled }: { id: string; onRemove?: () => void; titled?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const st = useWidget(id)
  const linked = st.status === 'ok' && st.widget.link && !st.widget.deletedAt && st.widget.entry === 'widget.json' ? st.widget : null
  const linkedDoc = useMemo(() => (linked ? docOf(linked) : null), [linked])
  const table = useWidgetTable({ id, title: linked?.title || linked?.name || '', link: linked?.link, widget: linked ?? undefined, doc: linkedDoc, inChat: false })
  if (st.status === 'loading') return <div className="wgt-host wgt-loading" aria-busy="true" />
  if (st.status !== 'ok') return <WidgetPlaceholder kind="unreadable" id={id} />
  const w = st.widget
  if (w.deletedAt) return <WidgetPlaceholder kind="deleted" id={id} onRemove={onRemove} />
  if (w.entry === 'widget.html' && currentPlatform() === 'desktop' && w.id === id && w.content?.trim()) {
    return <div className="wgt-host" data-widget-id={id}>
      <SketchCards key={w.rev} widgetId={id} items={[{ callId: id, html: w.content, title: titled ? w.title : undefined }]} />
    </div>
  }
  if (w.entry !== 'widget.json') return <WidgetPlaceholder kind="unreadable" id={id} />
  const doc = docOf(w)
  const NativeDocument = readTanguIntelligentUi()?.NativeDocument
  if (!doc || !NativeDocument) return <WidgetPlaceholder kind="unreadable" id={id} />
  return (
    <div className={`wgt-host${titled ? ' wgt-titled' : ''}`} data-widget-id={id}>
      <NativeDocument key={`${id}:${w.rev}`} doc={doc} complete live={false} stateKey={widgetStateKey(id)} contentRevision={w.rev} records={table ? table.records : rowsOf(w)} table={table?.table ?? (w.records.status === 'error' ? UNREAD : undefined)} foot={table?.foot}
        head={table && <><div className="wgt-meta">{table.chip}</div>{table.bars}</>} />
      {table?.feed}
      {w.records.status === 'error' && <div className="wgt-note">{t('widget.recordsUnreadable')}</div>}
    </div>
  )
}

/** 各处卡头用的标题与归属(读同一份缓存)。 */
export function useWidgetTitle(id: string): { title: string; owner: string; widget: WidgetOriginal | null } {
  const st = useWidget(id) // 插件组件键不问引擎(widgetClient.ensure 跳过)
  const widget = st.status === 'ok' ? st.widget : null
  const owner = useWidgetOwner(widget)
  const plugin = usePluginWidgetTitle(id)
  if (looksLikeComponentKey(id)) return { ...plugin, widget: null }
  return { title: widget ? widget.title || widget.name : '', owner, widget }
}

/** 会话的 Agent:会话配置里的,缺了是缺省 Agent(插件任务会话缺了是内置默认,见 sessionAgentSlug)。 */
export function useSessionAgentSlug(sessionId: string | null | undefined): string | undefined {
  return useApp((s) => {
    if (!sessionId) return undefined
    const cfg = s.configBySession[sessionId] || [...s.sessions, ...s.archivedSessions].find((x) => x.id === sessionId)?.agent_config
    return sessionAgentSlug(cfg, s.defaultAgentSlug) || undefined
  })
}

/** 卡片区显示范围:缺省只在归属者的会话(这个 Agent / 这个项目;用户级 = 所有 Agent 都算);`scope: all` 到处显示。
 *  还没读到的先不画;读不到的只在「所有会话」那几张上画占位(不知道是谁的,不往每个会话里塞)。 */
export function railShows(ref: { id?: string; scope?: 'all' }, st: WidgetState, sessionSlug: string | undefined, projectPath: string | null | undefined): boolean {
  // 插件自绘组件没有归属(不是哪个 Agent / 项目的):所有会话都显示
  if (looksLikeComponentKey(ref.id)) return true
  if (st.status === 'loading') return false
  if (st.status !== 'ok') return ref.scope === 'all'
  if (ref.scope === 'all' || st.widget.scope === 'user') return true
  if (st.widget.scope === 'agent') return !!sessionSlug && st.widget.agentSlug === sessionSlug
  return !!projectPath && projectOf(st.widget.id) === projectPath
}
