/** Ribbon 竖条(≈ Obsidian ribbon):固定在 Dockview 之外的最左侧,订阅 ribbonRegistry。
 *  - 折叠(默认)= 纯图标;展开 = 图标 + 名称(宽条)。切换钮常驻顶部。
 *  - 上区 = Spaces,下区 = 命令(二级面板同属命令);区内可拖拽改序,跨区禁止(均持久化)。
 *  - 收纳夹:同区图标拖到夹上收入;悬停夹图标在右侧浮层展开(icon + 文字),浮层内可重排/拖出。
 *  - 区内放不下时尾部收进「+N」;点「+N」= 条右侧浮层列出藏着的(液滴从按钮里流出来,droplet.ts),再点 / 点别处 / Esc 缩回。
 *    两区高度弹性分配,都挤时各保一半。
 *  - 右键空白/两区 + 号 = 新建 Space / 添加命令(从命令面板选)/ 新建收纳夹;账号卡(pinned)钉死最底。
 *  - 左面板收起时,指针停在 Space 图标上 → 右侧浮出那个 Space 的左面板(SpacePeek),可直接操作;移开即收。 */
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronsRight, CircleMinus, Folder as FolderIcon, FolderMinus, FolderOutput, FolderPlus, LayoutGrid, Pencil, Plus, Shapes, Zap } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useRibbonStore, useDotted, rankIds, reorderBase, unionOrder, moveTo, slotIndexAt, ribbonActions, isRibbonAutoHome, recentRoom, pinFirst, pinnedAfterDrop, orderAfterUnpin, type RibbonZone, type RibbonFolder } from './ribbonRegistry'
import { ribbonCaps, ribbonSlots, cutZone, RIBBON_SEP_H, type ZoneCut } from './ribbonLayout'
import { RIBBON_ICON_NAMES, iconByName } from './ribbonIcons'
import { useCommandStore, openCommandPicker, addCommand, removeCommand, noteCommandUse } from './commandRegistry'
import { useSpaceStore } from './spaceRegistry'
import { setSpaceBarOrder, switchSpace } from './spaceTransition'
import { openMainBesideThisTask } from './openBeside'
import { getDetachApi } from './detachSeam'
import { beginRibbonPointerDrag } from './ribbonPointerDrag'
import { effectiveHotkey, formatHotkey, isMacPlatform, useShortcuts } from './shortcutStore'
import { engineTr, useEngineI18n } from './i18nSeam'
import { label } from './types'
import { moreRowLabel } from './moreSheet'
import type { Command, RibbonItem, RibbonMenuEntry } from './types'
import { OverlayAt, UI_ZOOM_EVENT, zoomOf } from './menuAnchor'
import { closeMenu, openMenu, openObjectMenu } from './objectMenu'
import type { SheetMenuItem, SheetMenuSection } from './nativeSheetMenu'
import { delegateTooltips, hideTooltip } from './hoverSurface'
import { useWorkspace } from './workspaceStore'
import { getView, subscribeViews } from './viewRegistry'
import { computeSideWidth } from './sideWidth'
import { SpacePeek } from './SpacePeek'
import { type Droplet } from './droplet'
import { openPanel } from './panelMotion'
import { PEEK_CLOSE_DELAY, PEEK_OPEN_DELAY, peekShouldClose, peekViews, type PeekZone } from './spacePeekRules'
import type { PersistedPanel } from './layoutPersist'

/** 宿主声明 Ribbon 只读(ribbonActions.editable === false):不出任何改配置的入口 —— ＋、区 / 空白右键、图标 / 收纳夹右键、拖拽。 */
const readOnly = (): boolean => ribbonActions.editable === false

type Entry =
  | { kind: 'item'; id: string; item: RibbonItem }
  | { kind: 'cmd'; id: string; cmd: Command } // id = 'cmd:<commandId>'
  | { kind: 'folder'; id: string; folder: RibbonFolder }

interface DragState { id: string; zone: RibbonZone; from: string | null } // from = 所在收纳夹 id
// 收纳夹浮层只存夹 id,内容每次 render 从 live store 派生(存快照会在拖出/重排后诈尸,见 codex#1)。
interface FlyState { key: string; zone: RibbonZone; folderId?: string; top: number }
/** opener = 发起这个菜单的那一格的 key(槽 = 条目 id,收纳夹浮层行 = 所在收纳夹 id,最近使用 = `recent:<id>`,＋ = `plus:<区>`);菜单开着时那一格挂
 *  data-menu-open(底色 --overlay-medium,同会话行右键时的样子),关了就掉。空白处 / 整条右键没有发起格。 */
interface MenuState { x: number; y: number; entries: RibbonMenuEntry[]; opener?: string }
/** 菜单本身由 LCL 共用渲染器画(objectMenu.openMenu,沿用 .rb-menu 这个 class);Ribbon 只记「开着 + 发起格」给高亮、拦悬停、Esc 用。 */
interface MenuOpen { opener?: string }
const toItems = (entries: RibbonMenuEntry[]): SheetMenuItem[] => entries.map((en, i) => ({
  id: `rb-${i}`,
  label: en.label,
  ...(en.icon ? { icon: <en.icon size={13} aria-hidden="true" /> } : {}),
  ...(en.danger ? { danger: true } : {}),
  run: en.onClick,
}))
/** 一个区切出来的样子:露出的一窗 + 其余(进「…」);fixed = 最前面不随滚轮平移的个数(上区的置顶),
 *  start = 非置顶那段的窗口起点,max = 滚轮最多挪几格。 */
type Part = ZoneCut<Entry>

const GAP = 4
/** 分隔线让线下各格多下移的 px:线 1px + 多出的一道组内间距(线上下各 4px,其中一道本来就是槽间距)。
 *  槽数预算按 RIBBON_SEP_H(9px,线连上下间距)扣,偏保守。 */
const SEP_SHIFT = RIBBON_SEP_H - GAP
/** 上区第 n 个槽(0 基)的快捷键显示文本;已解绑/超出前 9 个 → 空串(什么都不画)。 */
function slotHint(i: number): string {
  if (i >= 9) return ''
  const hk = effectiveHotkey({ id: `space-slot-${i + 1}`, hotkey: `mod+${i + 1}` })
  return hk ? formatHotkey(hk, isMacPlatform()) : ''
}

/** compact = 画在 Ribbon 条上的展开行:一行窄,剥掉名字末尾的快捷键括注。收纳夹 / 「+N」浮层里的行也带名字,但不剥(宽、且那是唯一看得到快捷键的地方)。 */
function RibbonItemView({ item, expanded, dot, compact }: { item: RibbonItem; expanded: boolean; dot?: boolean; compact?: boolean }) {
  if (item.component) {
    const C = item.component
    return <C expanded={expanded} />
  }
  const Icon = item.icon
  const name = item.tooltip ? label(item.tooltip) : ''
  // 收起态不用原生 title(会与 Ribbon 自绘浮签叠成两层提示):名字走 aria-label,浮签读 data-rb-tip。
  return (
    <button className="rb-btn" aria-label={name || undefined} data-rb-tip={expanded ? undefined : name || undefined} onClick={item.onClick}>
      {Icon && <Icon size={18} />}
      {dot && <span className="rb-badge rb-dot" aria-hidden="true" />}
      {/* 展开态一行放不下末尾的快捷键括注(「命令面板 (⌘K)」):条上的行剥掉,收起态的浮签照旧带着。 */}
      {/* 名字常驻(收起时由 CSS 淡掉、裁掉),开合只淡入淡出,不硬挂硬摘 */}
      <span className="rb-label">{compact ? moreRowLabel(name) : name}</span>
    </button>
  )
}

function CmdItemView({ cmd, expanded, overrideIcon, compact }: { cmd: Command; expanded: boolean; overrideIcon?: LucideIcon; compact?: boolean }) {
  // 开关类命令(声明了 checked):渲染期读状态。引擎不订阅宿主状态 → 点完、悬停进出时各重读一次。
  const [, recheck] = useReducer((n: number) => n + 1, 0)
  const Icon = overrideIcon ?? cmd.icon ?? Zap
  const name = label(cmd.title)
  let on: boolean | undefined
  if (cmd.checked) { try { on = !!cmd.checked() } catch { on = undefined } }
  return (
    <button
      className={`rb-btn${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-label={name}
      data-rb-tip={expanded ? undefined : name}
      onMouseEnter={cmd.checked ? recheck : undefined}
      onMouseLeave={cmd.checked ? recheck : undefined}
      onClick={() => {
        noteCommandUse(cmd.id, 'ribbon')
        const r = cmd.run()
        if (!cmd.checked) return
        recheck()
        if (r && typeof (r as Promise<void>).then === 'function') void (r as Promise<void>).then(recheck, recheck)
      }}
    >
      <Icon size={18} />
      <span className="rb-label">{compact ? moreRowLabel(name) : name}</span>
    </button>
  )
}

/** 把 Space 拖出 Ribbon 开窗:贴着条边这么宽以内不算(改序时手滑出去几像素,别给人开一扇窗)。 */
const TEAR_MARGIN = 24
/** Ribbon 条目 id → Space id(不是 Space 图标则 null)。 */
const spaceIdOf = (id: string): string | null => (id.startsWith('space:') ? id.slice('space:'.length) : null)

// 滚轮翻看后,点了别处 / 点开一个条目,隔这么久再滑回原位。ponytail: 凭手感估的,嫌快嫌慢调这个数。
const HOME_DELAY = 600

export function Ribbon() {
  const items = useRibbonStore((s) => s.items)
  const dotted = useDotted(items)
  const expanded = useRibbonStore((s) => s.expanded)
  const defaults = useRibbonStore(s => s.defaultTopOrder)
  const order = useRibbonStore((s) => s.order)
  const pinnedTop = useRibbonStore((s) => s.pinnedTop)
  const bottomOrder = useRibbonStore((s) => s.bottomOrder)
  const folders = useRibbonStore((s) => s.folders)
  const commandItems = useRibbonStore((s) => s.commandItems)
  const commandIcons = useRibbonStore((s) => s.commandIcons)
  const recentCount = useRibbonStore((s) => s.recentCount)
  const recentIds = useSpaceStore((s) => s.recent)
  const activeSpaceId = useSpaceStore((s) => s.activeSpaceId)
  const commands = useCommandStore((s) => s.commands)
  useShortcuts((s) => s.overrides) // 设置里改了键 → 槽位上的快捷键提示当场跟着变
  const { t } = useEngineI18n()
  const st = () => useRibbonStore.getState()

  const [drag, setDrag] = useState<DragState | null>(null)
  const pointerCancel = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => pointerCancel.current?.(), [])
  const [overId, setOverId] = useState<string | null>(null) // 浮层行插入线
  const [over, setOver] = useState<{ zone: RibbonZone; index: number } | null>(null) // 条上落点(槽下标),驱动让位预览
  const [overFolder, setOverFolder] = useState<string | null>(null) // 收纳夹/「…」高亮
  const [fly, setFly] = useState<FlyState | null>(null)
  const [menu, setMenuOpen] = useState<MenuOpen | null>(null)
  // 共用渲染器一次只开一个菜单:别处再开一个,Ribbon 这份的 onClose 先跑(untrack),所以 openTok 非空 = 开着的就是 Ribbon 自己的
  const openTok = useRef<MenuOpen | null>(null)
  const track = (tok: MenuOpen): void => { openTok.current = tok; setMenuOpen(tok) }
  const untrack = (tok: MenuOpen) => (): void => { if (openTok.current === tok) openTok.current = null; setMenuOpen((c) => (c === tok ? null : c)) }
  /** 开菜单,或关掉 Ribbon 自己开的那个(别处开着的对象菜单不归 Ribbon 管)。 */
  const setMenu = (m: (Omit<MenuState, 'entries'> & { entries?: RibbonMenuEntry[]; sections?: SheetMenuSection[] }) | null): void => {
    if (!m) { if (openTok.current) closeMenu(); return }
    const tok: MenuOpen = { opener: m.opener }
    openMenu({ x: m.x, y: m.y, className: 'rb-menu', menu: { sections: m.sections ?? [{ items: toItems(m.entries ?? []) }] }, onClose: untrack(tok) })
    track(tok)
  }
  // 图标选择器:current=当前图标名(高亮),apply(name)=选中回调(空串=清除回默认)。
  const [iconPick, setIconPick] = useState<{ x: number; y: number; current?: string; apply: (name: string) => void } | null>(null)
  const [availPx, setAvailPx] = useState(99 * 36) // 两区(含分隔线)可用的高度;槽数在渲染期按置顶状态再算(ribbonSlots)
  const rootRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const homeRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef<HTMLDivElement>(null)
  const flyRef = useRef<HTMLDivElement>(null)
  const flyTimer = useRef<number | null>(null)
  const homeTimer = useRef<number | undefined>(undefined) // 待归位的那一下(见下面「自动归位」)
  const geom = useRef<{ top: number; pitch: number; grabDy: number; sepAt?: number; sepPx?: number } | null>(null) // 落点几何(dragstart 拍一次)
  // 滚轮翻看(10-02 用户要求,类 Agent 选择条):各区露出的那一窗往后挪了几格。不持久化,越界在 cut() 里夹回。
  const [scrollOff, setScrollOff] = useState<Record<RibbonZone, number>>({ top: 0, bottom: 0 })
  // 「+N」溢出浮层(2026-10-30 用户定,取代 10-02 的「本区铺满整条」):条右侧列出藏着的那几项,条本身一格不动。
  // 开合走液滴(droplet.ts):开 = 从「+N」里流出来,收 = 倒放缩回;倒放到一半又点同一颗 = 从它重新流出来、停在打开
  // (DESIGN §3,同悬浮目录 / 悬停预览 / 账号卡 / Mini;11-06 动效第三轮补上,原来这一下点击被吞掉、照样收完)。
  const [moreFly, setMoreFly] = useState<RibbonZone | null>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const droplet = useRef<Droplet | null>(null)
  const moreClosing = useRef(false)
  // 滑动中(滚轮手势 + 吸附)的区:窗外格子临时画出图标(进场/离场看得见),吸附完清掉,DOM 回到「只有露出的那一窗」。
  const [live, setLive] = useState<Partial<Record<RibbonZone, boolean>>>({})
  // 手势进行中的连续位置(px,窗口起点 × 槽高)直写 .rb-strip-in 的 transform,不走 setState(每秒几十发,整条重渲太重)。
  const glide = useRef<Partial<Record<RibbonZone, { px: number; from: number; timer: number; at?: number }>>>({})
  const stripRefs = useRef<Partial<Record<RibbonZone, HTMLDivElement | null>>>({})
  useEffect(() => () => { for (const g of Object.values(glide.current)) window.clearTimeout(g?.timer) }, [])
  const closeMore = (): void => {
    if (moreClosing.current) return
    const d = droplet.current
    if (!d) { setMoreFly(null); return }
    moreClosing.current = true
    void d.retract().then(() => {
      if (droplet.current !== d) return // 倒放途中又点开了(同一颗重新流出来 / 换了一区 / 窗口变了直接撤):那边已接管
      moreClosing.current = false
      droplet.current = null
      setMoreFly(null)
    })
  }
  const toggleMore = (zone: RibbonZone): void => {
    if (moreFly === zone && !moreClosing.current) { closeMore(); return }
    // 倒放到一半又点同一区:从这一帧掉头、停在打开(不撤掉从一滴重来)
    if (moreFly === zone && droplet.current?.reopen?.()) { moreClosing.current = false; return }
    droplet.current?.cancel() // 开着另一区的:直接让位,不叠两滴;倒放到一半又点:撤掉在途那滴
    droplet.current = null
    moreClosing.current = false
    setFly(null)
    const btn = rootRef.current?.querySelector<HTMLElement>(`[data-rb-more="${zone}"]`), el = moreRef.current
    if (moreFly === zone && btn && el) { droplet.current = openPanel(btn, el); return }
    setMoreFly(zone)
  }

  // ---- 收起态浮签(取代原生 title):LCL 提示框(hoverSurface.ts)根上事件委托,认 [data-rb-tip];时序 / 接力同全应用。
  //      拖动、菜单、图标选择器、收纳夹浮层任一打开时不弹且立刻收;按下鼠标即收(点完别挂着)。贴着 Ribbon 外缘弹,不贴按钮。 ----
  const tipBlocked = useRef(false)
  const peekWillOpen = useRef<(spaceId: string) => boolean>(() => false)
  // ---- Space 左面板悬停预览(规则见 spacePeekRules.ts,卡片见 SpacePeek.tsx)。认的是 Space 按钮上的 data-space-id
  //      (宿主的 SpaceButton 写,同 data-rb-tip 的约定):条上、主位槽、「最近使用」三处一视同仁。
  //      views 在弹出那一刻定下:之后卡里一点击切了 Space,「当前 / 别的」的口径会变,列表跟着变就等于把正在用的 View 重挂。 ----
  const leftCollapsed = !useWorkspace((s) => s.leftVisible)
  const [peek, setPeek] = useState<{ spaceId: string; views: PersistedPanel[] } | null>(null)
  const peekSpace = useSpaceStore((s) => (peek ? s.spaces.find((x) => x.id === peek.spaceId) : undefined))
  const peekRef = useRef<HTMLDivElement>(null)
  const peekFor = useRef<string | null>(null) // 指针此刻停着的 Space(弹过 / 点过之后,移开再回来才重新计时)
  const peekOpenTimer = useRef<number | undefined>(undefined)
  const peekCloseTimer = useRef<number | undefined>(undefined)
  const peekCtx = useRef<Event | null>(null) // 从卡里(含它挂到 body 的菜单)冒上来的那次右键
  // 液滴(2026-11-05 水滴复用第一批,DESIGN §3):卡从停着的那颗图标里流出来,移开 / Esc / 点别处倒放缩回。
  // 已经弹着时换图标只换内容(外面那张卡不重挂),液滴换成「已接手」的新源 —— 之后收起缩回的是眼前这颗。
  const peekSrc = useRef<HTMLElement | null>(null) // 指针最后停着的 Space 图标(液滴的源)
  const peekDrop = useRef<Droplet | null>(null)
  const peekDropFor = useRef<string | null>(null)
  const peekClosing = useRef(false)
  // 没有自己菜单项的图标(内置命令、设置……)右键会冒到区 / 整条菜单:记下是哪一格、哪一次右键,让那一格照样亮(Codex 评审 P2)。
  const ctxOpener = useRef<{ ev: Event; key: string } | null>(null)
  const [, relayPeek] = useReducer((n: number) => n + 1, 0) // 窗口大小 / 缩放变了:重算卡片几何
  const cancelPeekClose = (): void => { window.clearTimeout(peekCloseTimer.current); peekCloseTimer.current = undefined }
  const closePeek = (): void => {
    window.clearTimeout(peekOpenTimer.current)
    cancelPeekClose()
    setPeek(null)
  }
  /** 倒放收起(移开、Esc、点应用别处);要立刻让位的(菜单 / 拖动挡住、点 Space 图标进去、View 被注销)仍走 closePeek。 */
  const retractPeek = (): void => {
    window.clearTimeout(peekOpenTimer.current)
    cancelPeekClose()
    const d = peekDrop.current
    if (!d) { setPeek(null); return }
    if (peekClosing.current) return
    peekClosing.current = true
    void d.retract().then(() => { if (peekDrop.current === d) setPeek(null) })
  }
  /** 从 Space 图标往卡里倒(撤掉在途那滴);settled = 直接停在接手后的样子。 */
  const pourPeek = (el: HTMLElement, id: string, settled: boolean): void => {
    peekDrop.current?.cancel(); peekDrop.current = null; peekClosing.current = false
    peekDropFor.current = id
    const own = peekSrc.current
    const src = own?.isConnected && own.dataset.spaceId === id ? own : rootRef.current?.querySelector<HTMLElement>(`[data-space-id="${CSS.escape(id)}"]`)
    // 按动效主题:液滴 / 拉伸 / 淡入微缩(材质在 ::before 上,颜色要传;settled = 换图标不重播)
    if (src) peekDrop.current = openPanel(src, el, { color: getComputedStyle(el, '::before').backgroundColor, settled })
  }
  const blockHard = !!drag || !!menu || !!iconPick || !!fly || !!moreFly
  // 左面板展开着也弹 —— 弹别的 Space 的(2026-10-14 用户定:悬停本来就是为了呼出别的侧边栏)。
  // 只有当前 Space 不弹:它的左栏就在眼前。
  const onScreen = (id: string): boolean => useWorkspace.getState().leftVisible && id === useSpaceStore.getState().activeSpaceId
  const peekOnScreen = useSpaceStore((s) => !!peek && s.activeSpaceId === peek.spaceId) && !leftCollapsed
  // 弹着的那个 Space 的左栏自己露出来了(展开了左面板 / 切到了它)→ 预览让位。卡里的点击不切 Space(见下面的
  // onBeforeClick),所以「点着点着卡被卸掉、这一下点击丢了」那条路已经没有了。
  useEffect(() => { if (blockHard || peekOnScreen) closePeek() }, [blockHard, peekOnScreen]) // eslint-disable-line react-hooks/exhaustive-deps
  // 卡里的 View 被注销了(插件停用):别留一个没人管的实例。
  useEffect(() => (peek ? subscribeViews(() => { if (peek.views.some((v) => !getView(v.type))) closePeek() }) : undefined), [peek]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { window.clearTimeout(peekOpenTimer.current); window.clearTimeout(peekCloseTimer.current) }, [])
  const peekViewsOf = (id: string): PersistedPanel[] => {
    const { spaces, activeSpaceId } = useSpaceStore.getState()
    const space = spaces.find((x) => x.id === id)
    const ws = useWorkspace.getState()
    const active = id === activeSpaceId
    return space ? peekViews({ active, stash: ws.stash.left, defaults: active ? ws.sidebarDefaults.left : space.sidebarDefaults.left, known: (type) => !!getView(type) }) : []
  }
  // 这枚 Space 图标停够会弹预览(卡头就是名字)→ 不再出名字浮签:两者同是 300ms,不让位就先闪一下浮签。
  peekWillOpen.current = (id) => !blockHard && !onScreen(id) && peekViewsOf(id).length > 0
  const openPeek = (id: string): void => {
    if (onScreen(id)) { closePeek(); return } // 弹着别的 Space 的卡时移到当前 Space 的图标上:收,露出真的那块左栏
    const views = peekViewsOf(id)
    cancelPeekClose()
    setPeek(views.length ? { spaceId: id, views } : null)
  }
  const onPeekOver = (e: React.MouseEvent): void => {
    const srcEl = (e.target as Element).closest('[data-space-id]') as HTMLElement | null
    const id = srcEl?.dataset.spaceId ?? null
    if (srcEl) peekSrc.current = srcEl
    if (id === peekFor.current) return
    window.clearTimeout(peekOpenTimer.current)
    peekFor.current = id
    if (!id) return
    if (blockHard) return
    if (peek?.spaceId === id) { // 从卡里回到它自己的图标;正倒放着收 = 从这一帧掉头(同悬浮目录),掉不了头再从这枚图标流出来
      cancelPeekClose()
      if (peekClosing.current && peekDropFor.current === id && peekDrop.current?.reopen?.()) peekClosing.current = false
      else if (peekClosing.current && peekRef.current) pourPeek(peekRef.current, id, false)
    }
    else if (peek) openPeek(id) // 已经弹着:换图标不再等
    else peekOpenTimer.current = window.setTimeout(() => { if (peekFor.current === id) openPeek(id) }, PEEK_OPEN_DELAY)
  }
  const peekOpen = !!peek
  useEffect(() => {
    if (!peekOpen) return
    const zoneOf = (target: EventTarget | null): PeekZone => {
      const el = target instanceof Element ? target : null
      if (!el) return 'overlay'
      if (peekRef.current?.contains(el)) return 'card'
      if (rootRef.current?.contains(el) && el.closest('[data-space-id]')) return 'trigger'
      return el.closest('.shell') ? 'shell' : 'overlay'
    }
    const typing = (): boolean => {
      const a = document.activeElement
      return !!a && !!peekRef.current?.contains(a) && a.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    }
    // mousemove 与 mouseover 都听,各管一头:
    //  · 只听 mouseover(换元素才发):指针停在一大块主区里时(卡里的输入框刚失焦)等不到下一发;
    //  · 只听 mousemove:指针进了主区里的 iframe / webview 之后事件到不了本窗口,而进去那一下的 mouseover 是打在
    //    iframe 元素上的;菜单在不动的指针底下弹出来时也只有 mouseover。
    // 已经在倒计时就不重置 —— 指针一直在动的话,每发都重置等于永远不收。
    let lastTarget: EventTarget | null = null
    const judge = (target: EventTarget | null, buttons: number): void => {
      const zone = zoneOf(target)
      if (!peekShouldClose({ zone, buttons, typing: zone === 'shell' && typing() })) cancelPeekClose()
      else if (peekCloseTimer.current === undefined) peekCloseTimer.current = window.setTimeout(retractPeek, PEEK_CLOSE_DELAY)
    }
    const onMove = (e: MouseEvent): void => { lastTarget = e.target; judge(e.target, e.buttons) }
    // 「不收」的两个理由消失时指针可能正停着不动(拖出去松了键 / 改名回车、输入框失焦):各补一次重判。
    const onFocusOut = (): void => { window.setTimeout(() => judge(lastTarget, 0), 0) }
    // 点应用界面别处 / 点 Space 图标(要进那个 Space 了)= 立刻收;点卡里弹出来的菜单不算。
    // 点别处倒放缩回;点 Space 图标是要进那个 Space 了,卡立刻让位
    const onDown = (e: MouseEvent): void => { const z = zoneOf(e.target); if (z === 'shell') retractPeek(); else if (z === 'trigger') closePeek() }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !typing()) retractPeek() } // 输入框里的 Esc 归输入框
    // 窗口 / 缩放变了:液滴的几何是旧的,撤掉(之后收起直接没,同「+N」)
    // 正在倒放收起时改了窗口:直接收完(撤掉液滴会把卡还原成可见、旧收尾又认不出这滴,卡就留在那了;Codex 评审 P2)
    const onRelayout = (): void => {
      if (peekClosing.current) { closePeek(); return }
      peekDrop.current?.cancel(); peekDrop.current = null; relayPeek()
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseover', onMove)
    document.addEventListener('mouseup', onMove)
    document.addEventListener('focusout', onFocusOut)
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onRelayout)
    window.addEventListener(UI_ZOOM_EVENT, onRelayout)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseover', onMove)
      document.removeEventListener('mouseup', onMove)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onRelayout)
      window.removeEventListener(UI_ZOOM_EVENT, onRelayout)
    }
  }, [peekOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  // 液滴:卡挂上(peekStyle 已在渲染时定好位)就从图标流出;换了 Space(卡没重挂)= 换源、不重播;卡卸了就清场。
  // 液体颜色读 ::before —— .rb-peek 自身不上色(见 engine.css)。
  useLayoutEffect(() => {
    const el = peekRef.current
    if (!peek || !el) { peekDrop.current?.cancel(); peekDrop.current = null; peekDropFor.current = null; peekClosing.current = false; return }
    if (peekDropFor.current === peek.spaceId) return
    // 开着换图标 = 换源不重播;倒放收到一半换了图标 = 重新流
    pourPeek(el, peek.spaceId, peekDropFor.current !== null && !peekClosing.current)
  }, [peek?.spaceId, peekSpace]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { peekDrop.current?.cancel() }, [])
  /** 预览从左栏折叠钮下方开始。左栏已展开时沿用它的位置和下沿，宽度仍取当前 Space 记住的值。 */
  const peekStyle = (): React.CSSProperties => {
    const root = rootRef.current
    const z = zoomOf(root)
    const rb = root?.getBoundingClientRect()
    const workEl = root?.parentElement?.querySelector('.shell-work')
    const work = workEl?.getBoundingClientRect()
    const toggle = workEl?.querySelector('.dv-edge-left')?.getBoundingClientRect()
    const top = (toggle?.bottom ?? work?.top ?? 0) + 4
    const bottom = (work?.bottom ?? window.innerHeight) - 8
    const ws = useWorkspace.getState()
    const width = computeSideWidth((work?.width ?? 1200) / z, 'left', { free: ws.sideFree.left, saved: ws.sideWidths.left, scale: ws.sideScale.left })
    const over = ws.leftVisible ? ws.api?.panels.find((x) => (x.params as { __loc?: string } | undefined)?.__loc === 'left')?.group.element.getBoundingClientRect() : undefined
    return {
      left: (over?.height ? over.left : (rb?.right ?? 44) + 4) / z,
      top: top / z,
      height: Math.max(160, (over?.height ? over.bottom : bottom) - top) / z,
      width,
    }
  }

  const blockTip = !!drag || !!menu || !!iconPick || !!fly || !!moreFly || !!peek
  tipBlocked.current = blockTip || expanded
  useEffect(() => { if (blockTip || expanded) hideTooltip() }, [blockTip, expanded])
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    return delegateTooltips(root, {
      selector: '[data-rb-tip]',
      className: 'rb-tip',
      side: 'right',
      text: (el) => (el.dataset.spaceId && peekWillOpen.current(el.dataset.spaceId) ? undefined : el.dataset.rbTip),
      enabled: () => !tipBlocked.current,
      rect: (el) => {
        const rb = root.getBoundingClientRect()
        const r = el.getBoundingClientRect()
        return { left: rb.left, right: rb.right - 2, top: r.top, bottom: r.bottom }
      },
    })
  }, [])

  // ---- 数据整形:两区各自的顶层条目(收纳夹成员从条上隐藏,byId 供浮层反查) ----
  const inFolder = new Set(folders.flatMap((f) => f.items))
  const byId = new Map<string, Entry>()
  const liveSpaces = useSpaceStore(s => s.spaces)
  const zoneList = (zone: RibbonZone): Entry[] => {
    const list: Entry[] = []
    for (const i of items) {
      if ((i.side ?? 'top') !== zone || i.pinned) continue
      if (zone === 'top' && i.defaultParentSpace && !order.includes(i.id) && !inFolder.has(i.id) &&
          liveSpaces.some(sp => sp.id === i.defaultParentSpace)) continue
      list.push({ kind: 'item', id: i.id, item: i })
    }
    if (zone === 'bottom') {
      for (const cid of commandItems) {
        const cmd = commands.find((c) => c.id === cid)
        if (cmd) list.push({ kind: 'cmd', id: `cmd:${cid}`, cmd })
      }
    }
    for (const f of folders) if (f.zone === zone) list.push({ kind: 'folder', id: f.id, folder: f })
    for (const e of list) byId.set(e.id, e)
    const ranked = rankIds(list.map((e) => e.id), zone === 'top' ? [...new Set([...order, ...defaults])] : bottomOrder).filter((id) => !inFolder.has(id))
    // 上区:置顶的按 pinnedTop 的顺序排最前(只在这里排一次 —— ⌘1…⌘9、快捷键提示、「+N」浮层、换 Space 的过渡方向都读 topE)
    return (zone === 'top' ? pinFirst(ranked, pinnedTop).ids : ranked).map((id) => byId.get(id)!)
  }
  const topE = zoneList('top')
  const botE = zoneList('bottom')
  /** 此刻在上区里的置顶个数(topE 最前面这几个);没装的、主位槽里的、收纳夹里的都不算。 */
  const pinN = pinFirst(topE.map((e) => e.id), pinnedTop).pins
  const pinIds = topE.slice(0, pinN).map((e) => e.id)
  /** 收纳夹成员表是持久化的,里面会留下**已解析不出来**的 id —— 图标退役(如 2026-08-31 撤下的
   *  rb-search/rb-locale;rb-feedback 09-17 已放回)、插件卸载、命令消失都会造成。计数与空态一律按能解析出来的
   *  成员算,否则用户看到「标着 (1) 的收纳夹打开却一片空白」,连「拖图标进来」的空态提示都不给。
   *  成员**行**照旧按原数组渲染(解析不出的渲染成 null):`flyRow` 拿的下标要与原数组对齐,
   *  过滤掉会让拖拽重排写回错位的顺序。 */
  const liveCount = (f: RibbonFolder): number => f.items.reduce((n, id) => n + (byId.has(id) ? 1 : 0), 0)
  const pinned = items.filter((i) => i.side === 'bottom' && i.pinned)
  // head 区:折叠钮下的固定件(zoneList 的 top/bottom 过滤天然排除它,不进拖拽/溢出/持久化)。
  const headItems = items.filter((i) => i.side === 'head')
  // home 区:Space 区的**第一格**(2026-08-28 用户要的「主位」槽;10-02 用户改判:从两区之间的正中挪到上区最前)。
  // 同 head,不进拖拽/溢出/持久化。
  const homeItems = items.filter((i) => i.side === 'home')
  // 换 Space 的过渡按条上的先后定方向(spaceTransition):主位 → 上区 → 下区,收纳夹按成员顺序展开
  useEffect(() => {
    const ids = [...homeItems.map((i) => i.id), ...[...topE, ...botE].flatMap((e) => e.kind === 'folder' ? e.folder.items : [e.id])]
    setSpaceBarOrder(ids.filter((id) => id.startsWith('space:')).map((id) => id.slice('space:'.length)))
  })

  // ---- 溢出测算:两区弹性分配,总量不够时各保一半;超配区尾部收进「…」 ----
  // 槽高不随展开变(2026-11-26,方案页 docs/ToBeImproved/胶囊收起与Ribbon过渡方案_2026-11-26/):原来展开 34、收起 32,
  // 一开一合整列图标上下挪(上区往下推、命令区往上顶、最近使用重新居中)。
  const slotH = 32 + GAP
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const recalc = (): void => {
      const cs = getComputedStyle(el)
      const fixed = (headRef.current?.offsetHeight ?? 0) + (pinnedRef.current?.offsetHeight ?? 0)
      // ponytail: 组间距/边角按 ~48px 粗扣(偏保守只会让「…」早一格出现,不会画半截图标)
      // 主位槽(若有)也占一格实高,不扣掉的话两区会算多一格、把「…」往后推一格才出现。
      const avail = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - fixed
        - (homeRef.current?.offsetHeight ?? 0) - 2 * slotH - 48
      setAvailPx(avail)
    }
    recalc()
    const ro = new ResizeObserver(recalc)
    ro.observe(el)
    // Conditional pinned controls (for example a ready update) change height without resizing the ribbon.
    if (pinnedRef.current) ro.observe(pinnedRef.current)
    return () => ro.disconnect()
  }, [expanded, slotH, items.length, folders.length, commandItems.length])
  // 两区按窗口高度扩展(12-18 方案 C,算法见 ribbonLayout.ts):起点 5 / 5,多出的格先给上区(≤9 含置顶)再给命令区(≤7),
  // 中间留 min(3, 最近使用) + 2 格。头像与其他 pinned 件不在 botE 里,不占名额。
  // ponytail: 用户钉进命令区的命令与收纳夹也占名额,钉多了会把明暗挤进「…」;要按项豁免再给 RibbonItem 加标记。
  // 分隔线 9px:置顶组和非置顶组都非空就扣(不看露不露得出来,否则和 slots 循环、临界高度来回跳)。
  const sepH = pinN > 0 && topE.length > pinN ? RIBBON_SEP_H : 0
  const slots = ribbonSlots(availPx, slotH, sepH)
  const recentAll = recentIds.filter((id) => items.some((i) => i.id === `space:${id}`))
  const { capT, capB, limT, limB } = ribbonCaps({ slots, lenT: topE.length, lenB: botE.length, pins: pinN, recent: Math.min(recentCount, recentAll.length) })
  /** 溢出从「…」那一端吃起(cutZone):上区「…」在下吃列表尾,命令区「…」在上吃列表头;上区的置顶不进「…」、不随滚轮平移。 */
  const cut = (list: Entry[], cap: number, fromFront: boolean, off: number, limit: number, pins = 0): Part => cutZone(list, cap, fromFront, off, limit, pins)
  const top = cut(topE, capT, false, scrollOff.top, limT, pinN)
  const bot = cut(botE, capB, true, scrollOff.bottom, limB)
  // ---- 中间那段空当:最近使用的 Space(10-05 用户要求),最近的在上。个数 = 设置的上限(缺省 3,最多 5)与中间还放得下的
  //      格数取小,窗口矮了就一个个减到没有。只是快捷入口:不进拖拽 / 溢出 / 快捷键编号,
  //      也不是 .rb-slot(拖拽量槽、台架数格子都按它)。
  //      照字面列(10-05 用户定):最近用过的都列,当前的、已经露在条上的也照列 —— 同一个 Space 的图标会在条上出现两处。
  const recentItems = recentAll
    .map((id) => items.find((i) => i.id === `space:${id}`)!)
    .slice(0, recentRoom(recentCount, slots, capT, capB, false))
  /** 滚轮在区上 = 平移露出的那一窗(DOM 不滚,拖拽落点、「…」、快捷键都照旧按条目算)。
   *  10-02 第二版「丝滑 + 吸附」:手势中按像素连续跟手(CSS 过渡把每发 delta 抹平),停手 120ms 后吸附到最近的整格,
   *  吸附完才把新窗口提交进 scrollOff。两区同一坐标:px = 窗口起点 × 槽高,往下滚 px 变大(内容跟着滚轮走:
   *  上区往下滚看后面的;命令区藏的在上面,往上滚露出来)。
   *  - 每发 delta 夹在 ±一格:鼠标滚轮一格 = 一个图标(Windows 一格 100–120px,不夹会一下滑 3 格,窗口才 5 格)。
   *  - 动过但四舍五入回原位 → 仍朝滚动方向挪一格(慢转的滚轮一格只有几 px,不然转了等于没转)。
   *  ponytail: 120ms 停顿 / 0.2s 过渡是凭手感估的参数,真机嫌黏嫌飘就调这两个数。 */
  const onZoneWheel = (zone: RibbonZone, part: Part) => (e: React.WheelEvent): void => {
    const el = stripRefs.current[zone]
    if (!part.max || drag || !e.deltaY || !el) return
    window.clearTimeout(homeTimer.current) // 又滚了 = 还在翻,待归位的那一下作废
    let g = glide.current[zone]
    if (!g) {
      g = glide.current[zone] = { px: part.start * slotH, from: part.start, timer: 0 }
      setLive((s) => ({ ...s, [zone]: true }))
    }
    window.clearTimeout(g.timer)
    const d = e.deltaMode ? Math.sign(e.deltaY) * slotH : Math.max(-slotH, Math.min(slotH, e.deltaY))
    g.px = Math.max(0, Math.min(part.max * slotH, g.px + d))
    el.style.transform = `translateY(${-g.px}px)`
    g.timer = window.setTimeout(() => snapZone(zone, part), 120)
  }
  const snapZone = (zone: RibbonZone, part: Part): void => {
    const g = glide.current[zone]
    const el = stripRefs.current[zone]
    if (!g || !el) return
    const origin = g.at ?? g.from // 上一次滑到的那一格(吸附 / 归位途中又滚,从那儿算起),没滑过就是手势起点
    const moved = g.px - origin * slotH
    let to = Math.round(g.px / slotH)
    if (to === origin && moved) to += Math.sign(moved)
    glideTo(zone, part, Math.max(0, Math.min(part.max, to)))
  }
  /** 把某区的窗口滑到第 to 格(吸附与自动归位共用):没在手势里就先起一段(窗外格子临时画出图标)。 */
  const glideTo = (zone: RibbonZone, part: Part, to: number): void => {
    const el = stripRefs.current[zone]
    if (!el) return
    let g = glide.current[zone]
    if (!g) {
      g = glide.current[zone] = { px: part.start * slotH, from: part.start, timer: 0 }
      setLive((s) => ({ ...s, [zone]: true }))
    }
    window.clearTimeout(g.timer)
    g.px = to * slotH
    g.at = to
    // 必须与渲染期 style 逐字相同(start=0 时 React 不写 transform):提交时 React 只比 props,不看 DOM,
    // 写成别的形状(如 translateY(0px))会留着这一笔、跟后续渲染对不上。
    el.style.transform = to ? `translateY(${-to * slotH}px)` : ''
    g.timer = window.setTimeout(() => { // 等 0.2s 过渡走完再换窗口,换窗口那一帧画面不动
      delete glide.current[zone]
      setLive((s) => ({ ...s, [zone]: false }))
      setScrollOff((s) => ({ ...s, [zone]: zone === 'top' ? to : part.max - to }))
    }, 240)
  }
  // 自动归位(10-04 用户要求,设置里可关):翻过以后,点了 Ribbon 以外的地方 / 点开条上的一个条目(跳转已发生),
  // 隔 HOME_DELAY 滑回原位;窗口失焦同理(点进 iframe / webview 时事件到不了本窗口)。「…」、＋、标签钮、
  // 右键菜单与图标选择器里的操作不算;用 click 而不是 pointerdown —— 拖动改序不产生 click。再滚一下就作废。
  useEffect(() => () => window.clearTimeout(homeTimer.current), [])
  const goHome = useRef<() => void>(() => {})
  goHome.current = () => { // 每次渲染刷新闭包,拿到最新的 top / bot
    if (drag) return
    for (const [zone, part] of [['top', top], ['bottom', bot]] as const) {
      if (!scrollOff[zone]) continue
      if (part.max && stripRefs.current[zone]) glideTo(zone, part, zone === 'top' ? 0 : part.max)
      else setScrollOff((s) => ({ ...s, [zone]: 0 })) // 条目少到不用翻了 / 该区被另一区的展开让出去了:没有画面可滑,直接清
    }
  }
  // 手势还没提交(吸附要 360ms)时点下去也要算 —— 滚一下马上点开翻出来的图标是最常见的用法。
  const scrolled = !!(scrollOff.top || scrollOff.bottom || live.top || live.bottom)
  useEffect(() => {
    if (!scrolled) return
    const arm = (): void => {
      if (!isRibbonAutoHome()) return
      window.clearTimeout(homeTimer.current)
      homeTimer.current = window.setTimeout(() => { if (isRibbonAutoHome()) goHome.current() }, HOME_DELAY)
    }
    const onClick = (e: MouseEvent): void => {
      const t = e.target as Element | null
      if (e.button !== 0 || t?.closest?.('.rb-menu, .rb-iconpick, [data-rb-overlay]')) return
      const own = !!t && (!!rootRef.current?.contains(t) || !!t.closest('.rb-fly'))
      // 条内只认「点了就走」的普通按钮;自带浮层的组件条目(设备互联胶囊)不是 .rb-btn,点它不归位。
      if (own && !t.closest('.rb-btn:not(.rb-more, .rb-plus, .rb-toggle, .rb-folder)')) return
      arm()
    }
    window.addEventListener('click', onClick, true)
    window.addEventListener('blur', arm)
    return () => {
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('blur', arm)
    }
  }, [scrolled])
  // 浮层内容一律从 live store 派生(FlyState 只存 id)——拖出/重排后自动跟随,不诈尸。
  const flyFolder = fly?.folderId ? folders.find((f) => f.id === fly.folderId) : undefined

  // ---- 收纳夹浮层:悬停开,离开双方 150ms 后关;拖动中保持 ----
  const cancelClose = (): void => { if (flyTimer.current) { window.clearTimeout(flyTimer.current); flyTimer.current = null } }
  const scheduleClose = (): void => {
    cancelClose()
    flyTimer.current = window.setTimeout(() => { if (!drag) setFly(null) }, 150)
  }
  const openFly = (key: string, zone: RibbonZone, anchor: HTMLElement, folderId?: string): void => {
    cancelClose()
    setFly({ key, zone, folderId, top: anchor.getBoundingClientRect().top })
  }
  useLayoutEffect(() => { // 底边越界回拉
    const el = flyRef.current
    if (!el || !fly) return
    const over = el.getBoundingClientRect().bottom - (window.innerHeight - 8)
    if (over > 0) setFly({ ...fly, top: Math.max(8, fly.top - over) })
  }, [fly?.key, flyFolder?.items.length]) // eslint-disable-line react-hooks/exhaustive-deps
  // 图标选择器:Esc 关。捕获阶段先接住并截停 —— 一次 Esc 只关最上面这层,不顺带收掉它底下的收纳夹浮层 /「…」展开
  // (那两层各自在冒泡阶段听 Esc)。右键 / ＋ 菜单的 Esc 归共用渲染器(objectMenu:同样截停,还把焦点还给发起处),
  // 这里别再抢 —— window 捕获先于它,抢了焦点就落回 body。
  const pickOpen = !!iconPick
  useEffect(() => {
    if (!pickOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setIconPick(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pickOpen])
  // 键盘开的浮层没有「鼠标移开」这条退路(scheduleClose 只挂在 mouseleave)→ 补 Esc / 点别处关。
  const flyOpen = !!fly
  useEffect(() => {
    if (!flyOpen) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setFly(null) }
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!flyRef.current?.contains(t) && !rootRef.current?.contains(t)) setFly(null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown) }
  }, [flyOpen])
  // 「+N」浮层:左键点浮层与「+N」以外的地方就缩回,Esc 也收;点进 iframe / webview 的视图时事件到不了本窗口 → 窗口 blur 兜。
  // 浮层里的条目自带浮层(设备互联胶囊的菜单挂在 body 上,带 data-rb-overlay)、右键菜单、图标选择器:点它们不收。右键不收。
  // 按在条上不收:那一下可能是要把条上的图标拖进浮层(11-19 用户报拖不进去 —— 按下就开始倒放,浮层没了)。
  // 条上改在 click 收(根节点的 onClickCapture):原生拖拽不产生 click;指针拖拽松手后合成的 click 在 window 捕获就被吞了,
  // 到不了 React 的根 —— 所以不能挂在 window 上(先注册的 window 监听会抢在吞之前跑,Codex 评审)。
  useEffect(() => {
    if (!moreFly) return
    const kept = (t: Element | null): boolean =>
      !!t?.closest?.('.rb-menu, .rb-iconpick, [data-rb-overlay], [data-rb-more]') || !!(t && moreRef.current?.contains(t))
    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0) return
      const t = e.target as Element | null
      if (kept(t) || (t && rootRef.current?.contains(t))) return
      closeMore()
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') closeMore() }
    // 窗口 / 缩放变了:按钮已挪走,浮层和液滴的几何都是旧的,倒放只会从旧位置飞一下 → 直接撤
    const onLayout = (): void => { droplet.current?.cancel(); droplet.current = null; moreClosing.current = false; setMoreFly(null) }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', closeMore)
    window.addEventListener('resize', onLayout)
    window.addEventListener(UI_ZOOM_EVENT, onLayout)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', closeMore)
      window.removeEventListener('resize', onLayout)
      window.removeEventListener(UI_ZOOM_EVENT, onLayout)
    }
  }, [moreFly]) // eslint-disable-line react-hooks/exhaustive-deps
  // 定位 + 开液滴:浮层挂上后量高度,上区顶对齐「+N」往下长(碰底往上推),命令区底对齐「+N」往上长。
  // left / top 直接写 DOM,不经 style 属性 —— 行数一变 React 重渲时不会把位置冲回去;行数变了重新对齐。
  const moreTail = moreFly ? (moreFly === 'top' ? top : bot).tail : []
  useLayoutEffect(() => {
    const el = moreRef.current
    const btn = moreFly ? rootRef.current?.querySelector<HTMLElement>(`[data-rb-more="${moreFly}"]`) : null
    if (!el || !btn || !moreFly) return
    const z = zoomOf(el)
    const b = btn.getBoundingClientRect(), h = el.getBoundingClientRect().height
    const y = moreFly === 'top' ? Math.max(8, Math.min(b.top - 6, window.innerHeight - h - 8)) : Math.max(8, b.bottom + 6 - h)
    el.style.left = `${((rootRef.current?.getBoundingClientRect().right ?? 44) + 4) / z}px`
    el.style.top = `${y / z}px`
    if (!droplet.current) droplet.current = openPanel(btn, el) // 按动效主题:液滴 / 拉伸 / 淡入微缩
  }, [moreFly, moreTail.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { droplet.current?.cancel(); droplet.current = null }, [])
  // 藏着的都被拖回条上了(或窗口变高全露出来了):浮层没东西可列,缩回
  useEffect(() => { if (moreFly && !moreTail.length) closeMore() }, [moreFly, moreTail.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Space 快捷键:mod+1..9 = 上区第 N 个条目,**纯按当前排序**(拖动改序,号跟着走)。
  //      收纳夹同样占一个号,按下 = 弹它的浮层;溢出进「…」的条目也按得到(没有按钮锚点就贴条顶)。 ----
  const folderBtns = useRef(new Map<string, HTMLElement>())
  const runSlot = useRef<(i: number) => void>(() => {})
  useEffect(() => { // 无 deps:每次渲染刷新闭包,拿到最新的 topE / openFly
    runSlot.current = (i) => {
      const e = topE[i]
      if (!e) return
      if (e.kind === 'folder') {
        const anchor = folderBtns.current.get(e.id) ?? rootRef.current
        if (anchor) openFly(e.id, 'top', anchor, e.id)
        return
      }
      setFly(null) // 上一次按开的收纳夹浮层
      if (e.kind === 'cmd') e.cmd.run() // 经 space-slot-N 命令进来的:那条命令已按它的来源记过一次,这里不再记
      else if (e.id.startsWith('space:')) switchSpace(e.id.slice('space:'.length))
      else e.item.onClick?.()
    }
  })
  const slotCount = Math.min(9, topE.length)
  useEffect(() => {
    for (let n = 1; n <= 9; n++) {
      if (n > slotCount) { removeCommand(`space-slot-${n}`); continue }
      addCommand({
        id: `space-slot-${n}`,
        title: () => engineTr('lcl.ribbon.switchSpace', { n }),
        keywords: `space switch ${n} 切换 空间`,
        hotkey: `mod+${n}`,
        run: () => runSlot.current(n - 1),
      })
    }
    return () => { for (let n = 1; n <= 9; n++) removeCommand(`space-slot-${n}`) }
  }, [slotCount])

  // ---- 拖拽:区内重排 / 拖入收纳夹 / 浮层内重排、拖出;跨区一律拒收 ----
  const startDrag = (e: React.DragEvent, id: string, zone: RibbonZone, from: string | null): void => {
    if (readOnly()) { e.preventDefault(); return }
    e.dataTransfer.effectAllowed = 'move'
    // 拖影对齐抓取点(与左栏分组拖动同款):默认幽灵图会带整槽留白偏移。
    const r = e.currentTarget.getBoundingClientRect()
    e.dataTransfer.setDragImage(e.currentTarget as Element, e.clientX - r.left, e.clientY - r.top)
    setDrag({ id, zone, from })
  }
  const endDrag = (): void => { geom.current = null; setDrag(null); setOverId(null); setOver(null); setOverFolder(null) }

  // ---- 把 Space 拖出 Ribbon = 在它自己的窗口里打开(10-05 用户要求;宿主能开窗才有)。
  //      条外不是任何人的落点,得自己在窗口级接:dragover 放行(不放行光标是禁止符,mac 上松手还要等拖影飞回去才收到
  //      dragend),drop 开窗。贴着条边 TEAR_MARGIN 以内照样放行但不开窗(= 取消)—— 于是本文档里松手必有 drop,
  //      「没有 drop 的 dragend」只剩两种:按 Esc 取消,或在本文档收不到事件的地方松的手(窗口外面、iframe / webview 上)。
  //      后者在 dragend 里补开:松手点在视口外,或者底下是 iframe / webview。
  //      ponytail: 指针停在窗口外 / iframe 上时按 Esc 也会开窗(那里分不出取消和松手);mac 的拖窗区(标题带)吞拖放事件,
  //      松在那儿当取消。要更准得让主进程按屏幕坐标判落点。
  const tearId = drag && getDetachApi()?.openSpace ? spaceIdOf(drag.id) : null
  const tear = useRef<{ dropped: boolean; gone: boolean }>({ dropped: false, gone: false })
  const nearBar = (x: number, y: number): boolean => {
    const r = rootRef.current?.getBoundingClientRect()
    if (!r) return true
    const inRect = (b: DOMRect): boolean => x >= b.left - TEAR_MARGIN && x <= b.right + TEAR_MARGIN && y >= b.top - TEAR_MARGIN && y <= b.bottom + TEAR_MARGIN
    const f = flyRef.current?.getBoundingClientRect()
    const m = moreRef.current?.getBoundingClientRect()
    return inRect(r) || (!!f && inRect(f)) || (!!m && inRect(m))
  }
  const onBar = (e: DragEvent): boolean => {
    const t = e.target as Node | null
    return !!t && (!!rootRef.current?.contains(t) || !!flyRef.current?.contains(t) || !!moreRef.current?.contains(t))
  }
  useLayoutEffect(() => { // layout:要赶在 dragstart 之后的第一发拖放事件之前挂上
    if (!tearId) return
    const st = { dropped: false, gone: false }
    tear.current = st
    const onOver = (e: DragEvent): void => {
      st.gone = false
      if (onBar(e)) return // 条上 / 收纳夹浮层里:照旧由它们自己接
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      setOver((o) => (o ? null : o)) // 出了条:让位预览收回去(图标回原位 = 「它要走了」)
      setOverFolder((o) => (o ? null : o))
      setOverId((o) => (o ? null : o))
    }
    const onDrop = (e: DragEvent): void => {
      st.dropped = true
      if (onBar(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (!nearBar(e.clientX, e.clientY)) getDetachApi()?.openSpace?.(tearId, { screenX: e.screenX, screenY: e.screenY })
    }
    // 从视口边上出去的 dragleave = 拖出了窗口(dragend 的坐标万一不可信,靠它兜);回来的第一发 dragover 复位。
    const onLeave = (e: DragEvent): void => {
      if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) st.gone = true
    }
    window.addEventListener('dragover', onOver, true)
    window.addEventListener('drop', onDrop, true)
    window.addEventListener('dragleave', onLeave, true)
    return () => {
      window.removeEventListener('dragover', onOver, true)
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('dragleave', onLeave, true)
    }
  }, [tearId]) // eslint-disable-line react-hooks/exhaustive-deps
  const finishDrag = (e: React.DragEvent): void => {
    const st = tear.current
    if (tearId && !st.dropped) {
      const { clientX: x, clientY: y } = e
      const outside = x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight
      const frame = !outside && /^(IFRAME|WEBVIEW)$/.test(document.elementFromPoint(x, y)?.tagName ?? '')
      // Windows can send a zero-coordinate dragleave before a quick native release.
      // Its stale `gone` flag must never override the final Ribbon cancellation zone.
      if (outside || (!nearBar(x, y) && (st.gone || frame))) getDetachApi()?.openSpace?.(tearId, e.screenX || e.screenY ? { screenX: e.screenX, screenY: e.screenY } : undefined)
    }
    endDrag()
  }
  const acceptOver = (e: React.DragEvent, ok: boolean, mark?: () => void): void => {
    if (!ok) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    mark?.()
  }
  /** 量一个区的槽间距。条上拖动一律用 dragstart 拍的快照:让位动画给槽加了 transform,
   *  边拖边量会自反馈成抖动;从浮层/收纳夹拖进来时条上没 transform,当场量(抓取点按光标居中算)。 */
  const measure = (group: HTMLElement, grabDy?: number): { top: number; pitch: number; grabDy: number; sepAt?: number; sepPx?: number } => {
    const els = [...group.querySelectorAll<HTMLElement>('.rb-slot')] // 窗外占位是 .rb-cell,不算槽
    const ys = els.map((el) => el.getBoundingClientRect().top)
    const top = ys[0] ?? 0
    // 槽距取同一容器里相邻两格(置顶组 / 滑动框各一个容器;跨分隔线那一对多了线高,不能拿来当槽距)
    let pitch = 0
    for (let k = 1; k < els.length && !pitch; k++) if (els[k].parentElement === els[k - 1].parentElement) pitch = ys[k] - ys[k - 1]
    // 分隔线(置顶组与其余之间):记下线下第一格的下标与线多占的视口 px,落点判定按它扣
    const sepAt = group.querySelector('.rb-sep') ? group.querySelectorAll('.rb-pins > .rb-slot').length : 0
    let sepPx = 0
    if (sepAt > 0 && sepAt < els.length) {
      const raw = ys[sepAt] - ys[sepAt - 1]
      if (!pitch) pitch = raw * slotH / (slotH + SEP_SHIFT) // 两组各只露一格:按布局比例拆
      sepPx = raw - pitch
    }
    if (!pitch && els.length > 1) pitch = ys[1] - top
    return { top, pitch, grabDy: grabDy ?? pitch / 2, ...(sepPx > 0 ? { sepAt, sepPx } : {}) }
  }
  const indexAt = (group: HTMLElement, clientY: number, count: number): number => {
    const ix = slotIndexAt(clientY, count, geom.current ?? measure(group))
    // 收纳夹不能置顶:拖收纳夹时落点不进置顶组(夹到线下第一格)
    return drag?.id.startsWith('folder:') && group.classList.contains('rb-top') ? Math.max(ix, top.fixed) : ix
  }
  const snapGeom = (slot: HTMLElement, clientY: number): void => {
    // 量整区(.rb-group):置顶组和滑动框是两个容器,中间隔一条分隔线,只量本容器会把另一段的格子漏掉
    const group = slot.closest<HTMLElement>('.rb-group') ?? slot.parentElement
    if (group) geom.current = measure(group, clientY - slot.getBoundingClientRect().top)
  }
  /** 顶层重排:把 drag 项挪到 targetId 当下占的槽位(顶掉它,其余让位;target 缺省 = 区末尾);
   *  从收纳夹拖出时顺带去 membership。
   *  基准序取「持久序 ∪ 可见项」,保住异步未加载的 Space(否则拖动会抹掉其存档位置,见 codex#2)。 */
  const dropOnBar = (zone: RibbonZone, targetId: string | null, current = drag): void => {
    const d = current
    endDrag()
    if (!d || d.zone !== zone || d.id === targetId) return
    const persisted = zone === 'top' ? st().order : st().bottomOrder
    const full = unionOrder(persisted, (zone === 'top' ? topE : botE).map((x) => x.id))
    if (zone === 'top') {
      // 拖过分隔线 = 置顶 / 取消置顶(落点即位置):目标是置顶格 → 进置顶组;否则在组外
      const pins = pinnedAfterDrop(st().pinnedTop, pinIds, d.id, targetId)
      if (!pins) return // 收纳夹不能置顶
      if (pins !== st().pinnedTop && st().pinReadFailed) return // 置顶键读失败:跨线(改置顶)的拖放整个不做,也不动顺序
      const wasPinned = pinIds.includes(d.id)
      if (d.from) st().moveOutOfFolder(d.id)
      if (pins !== st().pinnedTop) st().setPinnedTop(pins)
      if (pins.includes(d.id)) return // 置顶组内重排 / 新置顶:置顶组自有顺序,上区顺序不动
      if (wasPinned) { st().setZoneOrder(zone, orderAfterUnpin(full, d.id, targetId)); return }
    } else if (d.from) st().moveOutOfFolder(d.id)
    const ti = targetId ? full.indexOf(targetId) : -1
    st().setZoneOrder(zone, moveTo(full, d.id, ti >= 0 ? ti : full.length))
  }
  const dropIntoFolder = (f: RibbonFolder, at?: number, current = drag): void => {
    const d = current
    endDrag()
    if (!d || d.zone !== f.zone || d.id.startsWith('folder:') || pinIds.includes(d.id)) return // 置顶的不能进收纳夹
    if (d.from === f.id) { // 夹内重排
      st().setFolderItems(f.id, moveTo(f.items, d.id, at ?? f.items.length))
    } else {
      st().moveIntoFolder(f.id, d.id) // 跨夹去重 + 追加末尾
      if (!d.from) st().setZoneOrder(f.zone, reorderBase(f.zone === 'top' ? st().order : st().bottomOrder, (f.zone === 'top' ? topE : botE).map((x) => x.id), d.id)) // 从条上移入:退出区顺序(同样保未加载项)
      if (at !== undefined) { // 指定落点:按 at 在 live items(已含 d.id 于末尾)里重排
        const live = st().folders.find((x) => x.id === f.id)
        if (live) st().setFolderItems(f.id, moveTo(live.items, d.id, at))
      }
    }
  }

  /** 「+N」浮层里指针对着的顶层行:按 y 取最近的一行,行间缝、标题、底下的提示都有确定落点(同条上 slotIndexAt 的思路)。
   *  收纳夹标题 / 成员行有自己的落点,不归这里;浮层里一行顶层条目都没有时 = null(收进「+N」)。 */
  const moreRowAt = (clientY: number): string | null => {
    let best: string | null = null, dist = Infinity
    for (const el of moreRef.current?.querySelectorAll<HTMLElement>(':scope > .rb-fly-row[data-id]') ?? []) {
      const r = el.getBoundingClientRect()
      const d = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0
      if (d < dist) { dist = d; best = el.dataset.id ?? null }
    }
    return best
  }
  /** 落在「+N」浮层里(11-19:原来浮层的顶层行没有落点,拖进 / 拖动全是空操作)。
   *  - 本来就藏在浮层里:同条上「顶位」—— 挪到目标那一格(下移落在目标之下,线也画在下沿),直接走 dropOnBar。
   *  - 从条上 / 收纳夹进来:落在目标那一行之前(同收纳夹浮层从外面拖进来)。
   *  - targetId = null(浮层里没有顶层行):收进「+N」,同拖到「+N」钮上。 */
  /** 从条上 / 收纳夹拖进浮层,落在目标之前还是之后。缺省之前;但条上的格数是定的 —— 上区插到浮层**第一行**之前,
   *  被拖项正好补回条上空出的那格、第一行反被挤上条,等于没动(Codex 评审)。按这次的切分(cut)模拟一遍,之前进不了浮层、
   *  之后进得了就落在之后(线画下沿)。 */
  const intoMoreAfter = (zone: RibbonZone, d: DragState, targetId: string): boolean => {
    const moved = byId.get(d.id)
    if (!moved) return false
    const rest = (zone === 'top' ? topE : botE).filter((e) => e.id !== d.id)
    const lands = (after: boolean): boolean => {
      const list = [...rest]
      const ti = list.findIndex((e) => e.id === targetId)
      if (ti < 0) return false
      list.splice(ti + (after ? 1 : 0), 0, moved)
      // 落在浮层里的目标旁 = 落在置顶组外:置顶的拖进来就取消置顶,模拟时置顶数跟着减一
      const sim = zone === 'top' ? cut(list, capT, false, scrollOff.top, limT, pinN - (pinIds.includes(d.id) ? 1 : 0)) : cut(list, capB, true, scrollOff.bottom, limB)
      return sim.tail.some((e) => e.id === d.id)
    }
    return !lands(false) && lands(true)
  }
  const dropInMore = (zone: RibbonZone, targetId: string | null, current = drag): void => {
    const d = current
    const tail = (zone === 'top' ? top : bot).tail
    // 浮层已撤(缩放 / 窗口变了)或目标行已不在:旧落点作废(Windows 指针拖拽缓存着最后一发 move 的目标;Codex 评审)
    if (!d || d.zone !== zone || d.id === targetId || moreFly !== zone || (targetId && !tail.some((e) => e.id === targetId))) { endDrag(); return }
    const inTail = !d.from && tail.some((e) => e.id === d.id)
    if (!targetId) {
      if (inTail) endDrag()
      else dropOnBar(zone, zone === 'bottom' ? (botE[0]?.id ?? null) : null, d)
      return
    }
    if (inTail) { dropOnBar(zone, targetId, d); return }
    const after = intoMoreAfter(zone, d, targetId) // 按松手前这一帧的切分算,同落点线
    endDrag()
    if (zone === 'top' && pinIds.includes(d.id) && st().pinReadFailed) return // 置顶键读失败:取消不了置顶,不进「+N」
    if (d.from) st().moveOutOfFolder(d.id)
    if (zone === 'top' && pinIds.includes(d.id)) st().setPinnedTop(st().pinnedTop.filter((x) => x !== d.id)) // 置顶的不进「+N」:拖进来 = 取消置顶
    const base = reorderBase(zone === 'top' ? st().order : st().bottomOrder, (zone === 'top' ? topE : botE).map((x) => x.id), d.id)
    const ti = base.indexOf(targetId)
    base.splice(ti >= 0 ? ti + (after ? 1 : 0) : base.length, 0, d.id)
    st().setZoneOrder(zone, base)
  }
  /** 悬停在「+N」浮层上:标出落点行(或「+N」钮)。返回值同 dropInMore 的 targetId;不收(本来就在浮层里、又没对着行)= undefined。 */
  const markMore = (zone: RibbonZone, d: DragState, clientY: number): string | null | undefined => {
    const row = moreRowAt(clientY)
    setOver(null)
    if (row) { setOverFolder(null); setOverId(row); return row }
    setOverId(null)
    if (!d.from && (zone === 'top' ? top : bot).tail.some((e) => e.id === d.id)) { setOverFolder(null); return undefined }
    setOverFolder(`more:${zone}`)
    return null
  }

  type PointerTarget = { kind: 'bar'; zone: RibbonZone; id: string | null } | { kind: 'more'; zone: RibbonZone; id: string | null }
    | { kind: 'folder'; folder: RibbonFolder; at?: number } | { kind: 'tear' } | { kind: 'cancel' }
  const pointerActions = useRef<{
    target(e: PointerEvent, d: DragState): PointerTarget
    drop(e: PointerEvent, d: DragState, target: PointerTarget): void
  }>(null!)
  pointerActions.current = {
    target: (e, d) => {
      const hit = document.elementFromPoint(e.clientX, e.clientY)
      const own = !!hit && (!!rootRef.current?.contains(hit) || !!flyRef.current?.contains(hit) || !!moreRef.current?.contains(hit))
      if (own) {
        const folderId = hit.closest<HTMLElement>('[data-rb-folder]')?.dataset.rbFolder
        const folder = folders.find((f) => f.id === folderId)
        if (folder && folder.zone === d.zone && !pinIds.includes(d.id)) { // 置顶的不能进收纳夹(落到条上按位置算)
          const row = hit.closest<HTMLElement>('[data-rb-folder-index]')
          setOver(null); setOverFolder(folder.id); setOverId(row?.dataset.id ?? null)
          if (!row && !moreRef.current?.contains(hit)) openFly(folder.id, folder.zone, hit.closest<HTMLElement>('[data-rb-folder]')!, folder.id)
          return { kind: 'folder', folder, at: row ? Number(row.dataset.rbFolderIndex) : undefined }
        }
        if (moreRef.current?.contains(hit)) { // 「+N」浮层里(收纳夹标题 / 成员行上面已经接走)
          // 别区的浮层、收纳夹组里没接住的地方(整夹拖过成员行):不是落点,清掉旧预览
          if (moreFly !== d.zone || hit.closest('.rb-fly-group')) { setOver(null); setOverFolder(null); setOverId(null); return { kind: 'cancel' } }
          const id = markMore(d.zone, d, e.clientY)
          return id === undefined ? { kind: 'cancel' } : { kind: 'more', zone: d.zone, id }
        }
        const more = hit.closest<HTMLElement>('[data-rb-more]')?.dataset.rbMore
        if (more === d.zone) {
          setOver(null); setOverId(null); setOverFolder(`more:${more}`)
          return { kind: 'bar', zone: d.zone, id: d.zone === 'bottom' ? (botE[0]?.id ?? null) : null }
        }
        const group = hit.closest<HTMLElement>('.rb-top, .rb-bottom')
        if (group) {
          const zone = group.classList.contains('rb-top') ? 'top' : 'bottom'
          if (zone !== d.zone) return { kind: 'cancel' }
          const ids = (zone === 'top' ? top : bot).shown.map((entry) => entry.id)
          const ix = indexAt(group, e.clientY, ids.length)
          setOverFolder(null); setOverId(null)
          setOver((o) => o?.zone === zone && o.index === ix ? o : { zone, index: ix })
          return { kind: 'bar', zone, id: ids[ix] ?? null }
        }
      }
      setOver(null); setOverFolder(null); setOverId(null)
      const outside = e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight
      return { kind: outside || (!own && !nearBar(e.clientX, e.clientY)) ? 'tear' : 'cancel' }
    },
    drop: (e, d, target) => {
      if (target.kind === 'bar') dropOnBar(target.zone, target.id, d)
      else if (target.kind === 'more') dropInMore(target.zone, target.id, d)
      else if (target.kind === 'folder') dropIntoFolder(target.folder, target.at, d)
      else {
        endDrag()
        if (target.kind === 'tear') {
          const api = getDetachApi(), id = spaceIdOf(d.id)
          if (id) api?.openSpace?.(id, api.cursorScreenPoint?.() ?? { screenX: e.screenX, screenY: e.screenY })
        }
      }
    },
  }
  /** geo = false:从「+N」浮层拖出来的 —— 别拿浮层的行距当条上的槽距,落点几何到了条上当场量(measure)。 */
  const pointerDown = (e: React.PointerEvent, id: string, zone: RibbonZone, from: string | null, geo = true): void => {
    if (readOnly() || !getDetachApi()?.ribbonPointerDrag || !spaceIdOf(id) || e.button !== 0 || !e.isPrimary) return
    e.stopPropagation()
    pointerCancel.current?.()
    const source = e.currentTarget as HTMLElement, d = { id, zone, from }
    geom.current = null // 上次只是点了一下(没拖)留下的快照,别带到这次
    if (!from && geo) snapGeom(source, e.clientY)
    let target: PointerTarget = { kind: 'cancel' }
    pointerCancel.current = beginRibbonPointerDrag(e.nativeEvent, source, {
      start: () => { hideTooltip(); cancelClose(); setDrag(d) },
      move: (ev) => { target = pointerActions.current.target(ev, d) },
      drop: (ev) => { pointerActions.current.drop(ev, d, target) },
      cancel: endDrag,
    })
  }
  const nativeDraggable = (id: string): boolean => !readOnly() && !(getDetachApi()?.ribbonPointerDrag && spaceIdOf(id))

  // ---- 菜单(右键 / + 号共用) ----
  const ask = ribbonActions.prompt ?? ((t: string, i?: string) => Promise.resolve(window.prompt(t, i)))
  const createFolder = (zone: RibbonZone): void => {
    void ask(t('lcl.ribbon.newFolder'), t('lcl.ribbon.folderDefaultName')).then((v) => {
      const name = v?.trim()
      if (name) st().addFolder(zone, name)
    })
  }
  const zoneMenu = (zone: RibbonZone, withFolder = true): MenuState['entries'] => [
    ...(zone === 'top' && ribbonActions.newSpace ? [{ label: t('lcl.ribbon.newSpace'), icon: LayoutGrid, onClick: ribbonActions.newSpace }] : []),
    ...(zone === 'bottom' ? [{ label: t('lcl.ribbon.addCommand'), icon: Plus, onClick: () => openCommandPicker((id) => st().addCommandItem(id)) }] : []),
    // 不再写「(Space 区)/(命令区)」:点的是哪个区的 ＋ / 哪个区的空白,本来就知道(W-55)。
    ...(withFolder ? [{ label: t('lcl.ribbon.newFolder'), icon: FolderPlus, onClick: () => createFolder(zone) }] : []),
  ]
  const onZoneCtx = (zone: RibbonZone) => (e: React.MouseEvent): void => {
    if (e.defaultPrevented) return // 图标级菜单(用户 Space 删除/收纳夹/命令)优先
    e.preventDefault()
    if (readOnly()) return
    setMenu({ x: e.clientX, y: e.clientY, entries: zoneMenu(zone), opener: bubbledOpener(e) })
  }
  const bubbledOpener = (e: React.MouseEvent): string | undefined => {
    const o = ctxOpener.current
    ctxOpener.current = null
    return o && o.ev === e.nativeEvent ? o.key : undefined
  }
  const onRootCtx = (e: React.MouseEvent): void => {
    // 预览卡在 Ribbon 的 React 树里,卡里(含它挂到 body 的菜单)的右键会冒到这儿:那是 View 自己的事,不弹 Ribbon 的区菜单。
    if (e.defaultPrevented || e.nativeEvent === peekCtx.current) return
    e.preventDefault()
    if (readOnly()) return
    // 两区合起来的菜单里只留一个「新建收纳夹」(建在 Space 区):去掉限定词后两行会一模一样。命令区的收纳夹从命令区的 ＋ / 空白右键建。
    setMenu({ x: e.clientX, y: e.clientY, entries: [...zoneMenu('top'), ...zoneMenu('bottom', false)], opener: bubbledOpener(e) })
  }
  // 菜单项点开图标选择器:关掉菜单、在原位弹网格。current 高亮当前图标,apply 落库。
  const pickIcon = (x: number, y: number, current: string | undefined, apply: (name: string) => void): void => {
    setMenu(null)
    setIconPick({ x, y, current, apply })
  }
  const folderCtx = (f: RibbonFolder) => (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    if (readOnly()) return
    const x = e.clientX, y = e.clientY
    setMenu({
      x, y, opener: f.id, entries: [
        { label: t('lcl.ribbon.changeIcon'), icon: Shapes, onClick: () => pickIcon(x, y, f.icon, (name) => st().setFolderIcon(f.id, name)) },
        { label: t('lcl.ribbon.rename'), icon: Pencil, onClick: () => { void ask(t('lcl.ribbon.renameFolder'), f.name).then((v) => { const n = v?.trim(); if (n) st().renameFolder(f.id, n) }) } },
        { label: t('lcl.ribbon.dissolveFolder'), icon: FolderMinus, onClick: () => st().removeFolder(f.id) },
      ],
    })
  }
  /** 图标自己的右键菜单(条上的格子、收纳夹浮层的行、中间的最近使用共用)。Space 图标出 LCL 对象菜单(打开 / 在新窗口中打开 /
   *  添加到桌面 / 删除…,在哪儿右键 Space 都是这一份,见 objects.ts);条目自带的 RibbonItem.menu 和 `extra`(收纳夹里的「移出收纳夹」)
   *  作「本处」那一节。没有任何项 = 返回 false,不拦右键。 */
  const openItemMenu = (item: RibbonItem, x: number, y: number, opener: string, extra: RibbonMenuEntry[] = [], folderId?: string): boolean => {
    const own = [...(item.menu?.() ?? []), ...extra]
    const placeSections: SheetMenuSection[] = own.length ? [{ items: toItems(own) }] : []
    const sid = spaceIdOf(item.id)
    const tok: MenuOpen = { opener }
    const onClose = untrack(tok)
    let opened = false
    if (sid) opened = openObjectMenu({ refs: [{ type: 'space', id: sid }], place: { kind: 'ribbon', ...(folderId ? { container: folderId } : {}) }, placeSections, x, y, className: 'rb-menu', onClose })
    else if (placeSections.length) { openMenu({ x, y, className: 'rb-menu', menu: { sections: placeSections }, onClose }); opened = true }
    if (!opened) return false
    track(tok)
    return true
  }
  const itemCtx = (item: RibbonItem, opener: string = item.id) => (e: React.MouseEvent): void => {
    if (e.defaultPrevented) return // 组件自己接了右键(主位槽)
    if (readOnly()) { e.preventDefault(); e.stopPropagation(); return }
    if (!openItemMenu(item, e.clientX, e.clientY, opener)) { ctxOpener.current = { ev: e.nativeEvent, key: opener }; return } // 没有自己的项 → 放它冒泡到区菜单,发起格照记
    e.preventDefault()
    e.stopPropagation()
  }
  const cmdCtx = (cmdId: string, opener: string = `cmd:${cmdId}`) => (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    if (readOnly()) return
    const x = e.clientX, y = e.clientY
    setMenu({ x, y, opener, entries: [
      { label: t('lcl.ribbon.setIcon'), icon: Shapes, onClick: () => pickIcon(x, y, st().commandIcons[cmdId], (name) => st().setCommandIcon(cmdId, name)) },
      { label: t('lcl.ribbon.removeCommand'), icon: CircleMinus, onClick: () => st().removeCommandItem(cmdId) },
    ] })
  }

  const menuOpenFor = (e: Entry): '' | undefined => (menu?.opener === e.id ? '' : undefined)

  // ---- 渲染件(一律「渲染函数」而非组件:内部组件每次 setState 都是新引用 → React remount 整个子树,
  //      拖拽被打断、dragging/drag-over 的 CSS 过渡从头来 = 动画/落点预览「没了」。函数调用则内联进树按位置 diff。) ----
  const renderFolderBtn = (f: RibbonFolder): React.ReactNode => {
    const Icon = iconByName(f.icon) ?? FolderIcon // 自定义图标 → 回落文件夹
    return (
      <button
        // 记下按钮元素:mod+N 打开这个收纳夹时要拿它当浮层锚点(键盘路径没有 currentTarget)。
        ref={(el) => { el ? folderBtns.current.set(f.id, el) : folderBtns.current.delete(f.id) }}
        className={`rb-btn rb-folder${overFolder === f.id ? ' drag-into' : ''}`}
        data-rb-folder={f.id}
        aria-label={`${f.name} (${liveCount(f)})`} /* 悬停即弹浮层(浮层头就是名字)→ 不再挂浮签 */
        onMouseEnter={(e) => openFly(f.id, f.zone, e.currentTarget, f.id)}
        onMouseLeave={scheduleClose}
        onContextMenu={folderCtx(f)}
        onDragOver={(e) => acceptOver(e, !!drag && drag.zone === f.zone && !drag.id.startsWith('folder:') && !pinIds.includes(drag.id), () => { setOver(null); setOverFolder(f.id) })}
        onDragLeave={() => { if (overFolder === f.id) setOverFolder(null) }}
        /* 拖的是收纳夹本身 → 不认领,放它冒泡到组级走顶层重排。少了这个 return:dragover 已被拒
         * (走组级画了让位预览),drop 却被这里吃掉再被 dropIntoFolder 拒收 = 预览骗人、松手不动。 */
        onDrop={(e) => { if (!drag || drag.id.startsWith('folder:') || pinIds.includes(drag.id)) return; e.preventDefault(); e.stopPropagation(); dropIntoFolder(f) }}
      >
        <Icon size={18} />
        {f.items.some((id) => dotted.has(id)) && <span className="rb-badge rb-dot" aria-hidden="true" />}
        <span className="rb-label">{f.name}</span>
      </button>
    )
  }
  /** 「+N」= 这一区藏着几个(N 直接写在按钮上);点开 / 再点缩回(2026-10-30,取代「…」)。当前 Space 藏在里面时
   *  按钮带当前 Space 的强调底 —— 不然切过去之后条上找不到自己在哪。拖到它上面 = 收进去(挪到它吃的那一端)。 */
  const renderMoreBtn = (zone: RibbonZone): React.ReactNode => {
    const open = moreFly === zone
    const tail = (zone === 'top' ? top : bot).tail
    const name = t('lcl.ribbon.moreCount', { label: t(zone === 'top' ? 'lcl.ribbon.moreSpaces' : 'lcl.ribbon.moreCommands'), n: tail.length })
    const holdsActive = zone === 'top' && !!activeSpaceId && tail.some((e) => e.id === `space:${activeSpaceId}` || (e.kind === 'folder' && e.folder.items.includes(`space:${activeSpaceId}`)))
    return (
      <button
        className={`rb-btn rb-more${open ? ' is-open' : ''}${holdsActive ? ' is-current' : ''}${overFolder === `more:${zone}` ? ' drag-into' : ''}`}
        data-rb-more={zone}
        aria-label={name}
        aria-expanded={open}
        aria-haspopup="true"
        data-rb-tip={expanded || open ? undefined : name}
        onClick={() => toggleMore(zone)}
        onDragOver={(e) => acceptOver(e, !!drag && drag.zone === zone, () => { setOver(null); setOverId(null); setOverFolder(`more:${zone}`) })}
        onDragLeave={() => { if (overFolder === `more:${zone}`) setOverFolder(null) }}
        // 收进「+N」= 挪到它吃的那一端:上区 = 区末尾,命令区 = 区开头。
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOnBar(zone, zone === 'bottom' ? (botE[0]?.id ?? null) : null) }}
      >
        <span className="rb-more-n" aria-hidden="true">+{tail.length}</span>
        {tail.some((e) => e.kind === 'item' ? dotted.has(e.id) : e.kind === 'folder' && e.folder.items.some((id) => dotted.has(id))) && <span className="rb-badge rb-dot" aria-hidden="true" />}
        <span className="rb-label">{t(zone === 'top' ? 'lcl.ribbon.moreSpaces' : 'lcl.ribbon.moreCommands')}</span>
      </button>
    )
  }
  const renderEntry = (e: Entry, forceExpanded?: boolean): React.ReactNode => {
    const ex = forceExpanded ?? expanded
    const compact = !forceExpanded && expanded
    if (e.kind === 'item') return <RibbonItemView item={e.item} expanded={ex} dot={dotted.has(e.id)} compact={compact} />
    if (e.kind === 'cmd') return <CmdItemView cmd={e.cmd} expanded={ex} overrideIcon={iconByName(commandIcons[e.cmd.id])} compact={compact} />
    return renderFolderBtn(e.folder)
  }
  /** i = 当前槽下标,preview = 落点预览后的 id 序;两者之差 = 让位位移(手机桌面那种排斥占位)。
   *  位移用布局 px(slotH)不是 rect 的视口 px —— transform 走的是未缩放坐标系。
   *  line = 被拖项不在本条上(从收纳夹/「…」浮层拖回来)时改画插入线:让位会把末槽压到「…」钮上。 */
  const renderSlot = (e: Entry, zone: RibbonZone, i: number, preview: string[] | null, line: boolean, at: number, shift?: (i: number, to: number) => number): React.ReactNode => {
    const to = preview ? preview.indexOf(e.id) : i
    const dy = shift ? shift(i, to) : (to - i) * slotH
    return (
      <div
        key={e.id}
        data-id={e.id} /* 落点 e2e 用(scripts/ribbon-dnd.e2e.cjs) */
        className={`rb-slot${drag?.id === e.id ? ' dragging' : ''}${line ? ' drag-over' : ''}`}
        data-menu-open={menuOpenFor(e)}
        style={dy ? { transform: `translateY(${dy}px)` } : undefined}
        draggable={nativeDraggable(e.id)}
        onPointerDown={(ev) => pointerDown(ev, e.id, zone, null)}
        onDragStart={(ev) => { snapGeom(ev.currentTarget, ev.clientY); startDrag(ev, e.id, zone, null) }}
        onDragEnd={finishDrag}
        onContextMenu={e.kind === 'cmd' ? cmdCtx(e.cmd.id) : e.kind === 'item' ? itemCtx(e.item) : undefined}
      >
        {renderEntry(e)}
        {/* 快捷键提示:只在展开态(收起态 32px 塞不下)、只给上区前 9 个。绝对定位 = 不进流,
            槽高常量 slotH 与拖拽落点几何一点不受影响。 */}
        {zone === 'top' && expanded && slotHint(at) && <span className="rb-key">{slotHint(at)}</span>}
      </div>
    )
  }
  // 两个 ＋ 各说各的:上区 = 新建 Space / 收纳夹,命令区 = 添加命令(原来都叫「添加」,分不清)。
  const plusName = (zone: RibbonZone): string => t(zone === 'top' ? 'lcl.ribbon.addSpaceOrFolder' : 'lcl.ribbon.addCommand')
  const renderPlusBtn = (zone: RibbonZone): React.ReactNode => readOnly() ? null : (
    <button
      className="rb-btn rb-plus"
      data-menu-open={menu?.opener === `plus:${zone}` ? '' : undefined}
      aria-label={plusName(zone)}
      data-rb-tip={expanded ? undefined : plusName(zone)}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        setMenu({ x: r.right + 6, y: r.top, entries: zoneMenu(zone), opener: `plus:${zone}` })
      }}
    >
      <Plus size={16} />
      <span className="rb-label">{plusName(zone)}</span>
    </button>
  )
  // 命令区靠下贴账号卡,整组 = Spaces 区的镜像:[＋ / 「…」/ 图标…] ↔ [图标… / 「…」/ ＋],
  // 两个 ＋ 都贴着中间空隙,两个「…」都紧挨各自的图标列。
  // 拖放收在组这一层(不再逐槽挂):同一个 indexAt 既画让位预览又定提交落点 —— 提示在哪就落在哪。
  const renderZone = (zone: RibbonZone, part: Part): React.ReactNode => {
    const ids = part.shown.map((e) => e.id)
    const preview = drag && over?.zone === zone && ids.includes(drag.id) ? moveTo(ids, drag.id, over.index) : null
    // 置顶组(上区最前 fixed 格):不进滑动框,滚轮不动;和其余之间一条分隔线(两组都有露出的才画)。
    // 让位预览跨线:落点在置顶格 = 进组、否则在组外(同 dropOnBar),线跟着挪一格,线两侧的格子各差一条线高。
    const fixed = zone === 'top' ? part.fixed : 0
    const sepOn = fixed > 0 && part.shown.length > fixed
    const fixedP = preview && drag && over && sepOn
      ? fixed + (pinIds.includes(drag.id) ? (over.index < fixed ? 0 : -1) : (over.index < fixed ? 1 : 0)) : fixed
    const sepOnP = sepOn && fixedP > 0 && part.shown.length > fixedP
    const yOf = (k: number, f: number, on: boolean): number => k * slotH + (on && k >= f ? SEP_SHIFT : 0)
    const shift = sepOn ? (i: number, to: number): number => yOf(to, fixedP, sepOnP) - yOf(i, fixed, sepOn) : undefined
    const stripSrc = zone === 'top' ? topE.slice(pinN) : botE
    return (
      <div
        className={`rb-group rb-${zone}`}
        data-guide-anchor={zone === 'top' ? 'ribbon-spaces' : undefined}
        onContextMenu={onZoneCtx(zone)}
        onWheel={onZoneWheel(zone, part)}
        /* 下标没变就还回原对象:dragover 每秒几十发,不这么挡会整条 ribbon 每帧重渲一次。 */
        onDragOver={(e) => {
          const ix = indexAt(e.currentTarget, e.clientY, ids.length)
          acceptOver(e, !!drag && drag.zone === zone, () => { setOverFolder(null); setOverId(null); setOver((o) => (o?.zone === zone && o.index === ix ? o : { zone, index: ix })) })
        }}
        /* 刻意用 over 而不是在 drop 里拿 e.clientY 重算:over 也是让位预览的输入,
         * 「已画出来的那一帧」和提交必然一致。重算能贴指针贴得更紧,但会在最后一发 dragover
         * 还没 render 就松手时让提示≠落点 —— 那正是本次要根治的病。 */
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOnBar(zone, (over?.zone === zone ? ids[over.index] : null) ?? null) }}
      >
        {zone === 'bottom' && <>{renderPlusBtn(zone)}{(part.tail.length > 0 || moreFly === zone) && renderMoreBtn(zone)}</>}
        {/* 滑动框(滚轮翻看的平滑动画):整区条目排成一列,框只露 n 格高,列按窗口起点 translateY,过渡 0.2s。
            窗外的是等高空占位 .rb-cell(不是 .rb-slot:拖拽量槽、台架按 .rb-slot 认「露出的格子」都不受影响),
            只在滑动中(手势 + 吸附)临时画出图标(inert:滑动中也别让 Tab 落进去,Codex 评审)。 */}
        {fixed > 0 && (
          <div className="rb-pins">
            {part.shown.slice(0, fixed).map((en, i) => renderSlot(en, zone, i, preview, !preview && over?.zone === zone && over.index === i, i, shift))}
          </div>
        )}
        {sepOn && <div className="rb-sep" aria-hidden style={{ ...(fixedP !== fixed ? { transform: `translateY(${(fixedP - fixed) * slotH}px)` } : {}), ...(sepOnP ? {} : { opacity: 0 }) }} />}
        {/* 拖动中让位预览会把线下的格子挪进置顶组那一段(或反过来):滑动框临时不裁切,窗外占位是空的,不会露出别的图标 */}
        <div className={`rb-strip${sepOn && preview ? ' rb-strip-open' : ''}`} style={{ height: Math.max(0, (part.shown.length - fixed) * slotH - GAP) }}>
          <div ref={(el) => { stripRefs.current[zone] = el }} className="rb-strip-in" style={part.start ? { transform: `translateY(${-part.start * slotH}px)` } : undefined}>
            {stripSrc.map((en, k) => {
              const i = fixed + k - part.start // 在 shown 里的下标
              if (i >= fixed && i < part.shown.length) return renderSlot(en, zone, i, preview, !preview && over?.zone === zone && over.index === i, (zone === 'top' ? pinN : 0) + k, shift)
              return <div key={en.id} className="rb-cell" aria-hidden inert style={{ height: slotH - GAP }}>{live[zone] && renderEntry(en)}</div>
            })}
          </div>
        </div>
        {zone === 'top' && <>{(part.tail.length > 0 || moreFly === zone) && renderMoreBtn(zone)}{renderPlusBtn(zone)}</>}
      </div>
    )
  }

  // ---- 浮层内容:收纳夹成员 ----
  //  list = 本行所在的 id 序;下移时落点在该行「之下」,插入线跟着画到下沿(否则线在骗人)。
  const claims = (id: string, folder: RibbonFolder): boolean => !!drag && drag.zone === folder.zone && drag.id !== id && !drag.id.startsWith('folder:') && !pinIds.includes(drag.id)
  const flyRow = (e: Entry, folder: RibbonFolder, at: number, list: string[]): React.ReactNode => (
    <div
      key={e.id}
      data-id={e.id} /* 同条上格子的 data-id:台架按稳定 id 定位溢出行(未读角标会改可访问名;Codex 第三轮 H2-2) */
      className={`rb-fly-row${drag?.id === e.id ? ' dragging' : ''}${overId === e.id && drag?.id !== e.id ? ` drag-over${drag && list.indexOf(drag.id) >= 0 && list.indexOf(drag.id) < at ? ' below' : ''}` : ''}`}
      data-rb-folder={folder.id}
      data-rb-folder-index={at}
      draggable={nativeDraggable(e.id)}
      onPointerDown={(ev) => pointerDown(ev, e.id, folder.zone, folder.id)}
      onDragStart={(ev) => { ev.stopPropagation(); startDrag(ev, e.id, folder.zone, folder.id) }}
      onDragOver={(ev) => acceptOver(ev, claims(e.id, folder), () => { setOverId(e.id); setOverFolder((o) => (o?.startsWith('more:') ? null : o)) })}
      onDragLeave={() => { if (overId === e.id) setOverId(null) }}
      // 认领条件同 dragover:拒了的放它冒泡(不然 dragover 被拒、外层画了预览,drop 却在这儿被吃掉再拒收 = 预览骗人)
      onDrop={(ev) => { if (!claims(e.id, folder)) return; ev.preventDefault(); ev.stopPropagation(); dropIntoFolder(folder, at) }}
      onDragEnd={finishDrag}
      // 发起格记成收纳夹本身:菜单的遮罩一盖上,指针离开浮层,浮层 150ms 后就收了,留在条上的只有夹图标。
      onContextMenu={e.kind === 'cmd' ? cmdCtx(e.cmd.id, folder.id) : (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        const moveOut: RibbonMenuEntry = { label: t('lcl.ribbon.moveOut'), icon: FolderOutput, onClick: () => { st().moveOutOfFolder(e.id); const persisted = folder.zone === 'top' ? st().order : st().bottomOrder; st().setZoneOrder(folder.zone, [...reorderBase(persisted, (folder.zone === 'top' ? topE : botE).map((x) => x.id), e.id), e.id]) } }
        if (e.kind === 'item') openItemMenu(e.item, ev.clientX, ev.clientY, folder.id, [moveOut], folder.id)
        else setMenu({ x: ev.clientX, y: ev.clientY, opener: folder.id, entries: [moveOut] })
      }}
    >
      {renderEntry(e, true)}
    </div>
  )

  // ---- 「+N」浮层的行:条上那一格原样搬进来(同一个按钮,带名字)。拖回条上 = 常驻;右键菜单同条上;点开一项即缩回。
  //      收纳夹在这里摊开成标题 + 成员行(flyRow 同收纳夹浮层);标题就是条上那颗夹按钮的替身:
  //      右键、整夹拖回条上、拖入(空夹没有成员行,只能拖到这里)都认它。 ----
  const moreRow = (e: Entry, zone: RibbonZone): React.ReactNode => {
    if (e.kind === 'folder') return (
      <div key={e.id} className="rb-fly-group">
        <div
          data-id={e.id}
          data-rb-folder={e.folder.id}
          className={`rb-fly-sub rb-fly-folderhead${drag?.id === e.id ? ' dragging' : ''}${overFolder === e.folder.id ? ' drag-into' : ''}`}
          draggable={!readOnly()}
          onDragStart={(ev) => { ev.stopPropagation(); startDrag(ev, e.id, zone, null) }}
          onDragEnd={finishDrag}
          onContextMenu={folderCtx(e.folder)}
          onDragOver={(ev) => acceptOver(ev, !!drag && drag.zone === zone && !drag.id.startsWith('folder:') && !pinIds.includes(drag.id), () => { setOver(null); setOverId(null); setOverFolder(e.folder.id) })}
          onDragLeave={() => { if (overFolder === e.folder.id) setOverFolder(null) }}
          onDrop={(ev) => { if (!drag || drag.id.startsWith('folder:') || pinIds.includes(drag.id)) return; ev.preventDefault(); ev.stopPropagation(); dropIntoFolder(e.folder) }}
        >{e.folder.name}</div>
        {e.folder.items.map((id, i) => { const m = byId.get(id); return m ? flyRow(m, e.folder, i, e.folder.items) : null })}
      </div>
    )
    const at = zone === 'top' ? topE.indexOf(e) : -1
    const hint = at >= 0 ? slotHint(at) : ''
    // 落点线:同收纳夹浮层的行 —— 浮层里往下挪 = 顶掉目标、落在它之下,线画下沿;从外面进来 = 落在它之前
    const list = moreTail.map((x) => x.id)
    const lineHere = !!drag && overId === e.id && drag.id !== e.id
    const inTailDrag = lineHere && !drag.from && list.indexOf(drag.id) >= 0
    const below = lineHere && (inTailDrag ? list.indexOf(drag.id) < list.indexOf(e.id) : intoMoreAfter(zone, drag, e.id))
    return (
      <div
        key={e.id}
        data-id={e.id}
        // 也挂 rb-slot:各台架按 `.rb-slot[data-id=…]` 找格子,藏进 +N 的照样找得到(组内量槽只认 .rb-group 里的)
        className={`rb-slot rb-fly-row${drag?.id === e.id ? ' dragging' : ''}${lineHere ? ` drag-over${below ? ' below' : ''}` : ''}`}
        data-menu-open={menuOpenFor(e)}
        draggable={nativeDraggable(e.id)}
        onPointerDown={(ev) => pointerDown(ev, e.id, zone, null, false)}
        onDragStart={(ev) => { ev.stopPropagation(); startDrag(ev, e.id, zone, null) }}
        onDragEnd={finishDrag}
        onContextMenu={e.kind === 'cmd' ? cmdCtx(e.cmd.id) : itemCtx(e.item)}
      >
        {renderEntry(e, true)}
        {hint && <span className="rb-key">{hint}</span>}
      </div>
    )
  }

  return (
    // rb-dragging 只在拖动中挂:让位动画的 transition 也只在这期间生效。松手时 DOM 顺序变了、
    // transform 归零,若还带着 transition 就会从错误的偏移飞回来(旧位移是相对旧布局的)。
    <div
      ref={rootRef}
      // rb-open-<zone> 只是标记(无样式):老台架以它判「已展开」、点 `.rb-open-top .rb-more` 收起
      className={`rb${expanded ? ' rb-expanded' : ''}${drag ? ' rb-dragging' : ''}${moreFly ? ` rb-open-${moreFly}` : ''}`}
      onContextMenu={onRootCtx}
      onClickCapture={(e) => {
        const t = e.target as Element
        if (moreFly && e.button === 0 && !t.closest('.rb-menu, .rb-menu-backdrop, .rb-iconpick, [data-rb-overlay], [data-rb-more]') && !moreRef.current?.contains(t)) closeMore()
      }}
      onMouseOver={onPeekOver}
      onMouseLeave={() => { window.clearTimeout(peekOpenTimer.current); peekFor.current = null }}
      onMouseDownCapture={() => {
        // 浮签的「点下即收、点完停在原处不再弹」由 delegateTooltips 管;预览同理:还没弹就点了 = 要进这个 Space,别再弹。
        window.clearTimeout(peekOpenTimer.current)
      }}
      /* 兜底:两区之间的空隙、head、边距……凡是没被组接住的地方也放行 drop,一律落到**当前预览**
       * 那格。少了这层,松手差几像素落在组外就静默弹回 = 用户报的「显示了落点却没落过去」。 */
      onDragOver={(e) => acceptOver(e, !!drag)}
      onDrop={(e) => {
        if (!drag) return
        e.preventDefault()
        const z = drag.zone
        const target = over?.zone === z ? (z === 'top' ? top : bot).shown[over.index]?.id : undefined
        if (target === undefined) { endDrag(); return } // 压根没画出落点 → 老实弹回,别静默滑到区末尾
        dropOnBar(z, target)
      }}
    >
      <div ref={headRef} className="rb-head">
        {/* 切的是 Ribbon 自己「带不带名称」,不是侧栏:文案说动作结果,图标用 Chevrons(PanelLeft* 与标签条的左栏钮撞脸)。 */}
        <button
          className="rb-btn rb-toggle"
          aria-label={t(expanded ? 'lcl.ribbon.iconsOnly' : 'lcl.ribbon.showLabels')}
          aria-expanded={expanded}
          data-rb-tip={expanded ? undefined : t('lcl.ribbon.showLabels')}
          onClick={() => st().toggleExpanded()}
        >
          {/* 一枚 »,展开时 CSS 转 180° 成 «(两枚换着画是一帧跳) */}
          <ChevronsRight size={18} className="rb-toggle-ic" />
          <span className="rb-label">{t('lcl.ribbon.iconsOnly')}</span>
        </button>
        {headItems.map((i) => <RibbonItemView key={i.id} item={i} expanded={expanded} />)}
      </div>
      {/* 主位槽:**恒渲染**(空着也留),排在 Space 区最前。没有 home 件的宿主(如 Tangu Web)高度为 0。 */}
      <div ref={homeRef} className="rb-group rb-home">
        {homeItems.map((i) => <RibbonItemView key={i.id} item={i} expanded={expanded} />)}
      </div>
      {renderZone('top', top)}
      {recentItems.length > 0 && (
        <div className="rb-group rb-recent" role="group" aria-label={t('lcl.ribbon.recentSpaces')}>
          {recentItems.map((i) => (
            <div key={i.id} className="rb-recent-slot" data-recent-id={i.id} /* 不叫 data-id:台架按它认上区的格子 */ data-menu-open={menu?.opener === `recent:${i.id}` ? '' : undefined} onContextMenu={itemCtx(i, `recent:${i.id}`)}>
              <RibbonItemView item={i} expanded={expanded} />
            </div>
          ))}
        </div>
      )}
      {renderZone('bottom', bot)}
      <div ref={pinnedRef} className="rb-group rb-pinned">
        {pinned.map((i) => <RibbonItemView key={i.id} item={i} expanded={expanded} />)}
      </div>

      {fly && flyFolder && (
        <div
          ref={flyRef}
          className="rb-fly"
          data-rb-folder={flyFolder.id}
          /* rect/fly.top 是视口 px,fixed 的 left/top 会被祖先 zoom 再乘一遍 → 先除掉(见 menuAnchor.tsx)。 */
          style={(() => { const z = zoomOf(rootRef.current); return { left: ((rootRef.current?.getBoundingClientRect().right ?? 44) + 4) / z, top: fly.top / z } })()}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onDragOver={(e) => acceptOver(e, !!drag && drag.zone === fly.zone && !drag.id.startsWith('folder:') && e.target === e.currentTarget)}
          onDrop={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); dropIntoFolder(flyFolder) } }}
        >
          <div className="rb-fly-head">{flyFolder.name}</div>
          {liveCount(flyFolder) === 0 && <div className="rb-fly-empty">{t('lcl.ribbon.folderEmpty')}</div>}
          {flyFolder.items.map((id, i) => { const e = byId.get(id); return e ? flyRow(e, flyFolder, i, flyFolder.items) : null })}
        </div>
      )}

      {moreFly && (
        <div
          ref={moreRef}
          className="rb-fly rb-more-fly"
          data-rb-more-fly={moreFly}
          // 点开一项(普通按钮)就缩回;自带浮层的组件条目(设备互联胶囊)不是 .rb-btn,点它不收。
          onClick={(e) => { if (!drag && (e.target as Element).closest('.rb-btn')) closeMore() }}
          // 收纳夹标题 / 成员行接得住的已在它们那层截停;到这里的按 y 落到最近的顶层行(markMore)。
          // dragover 与 drop 用同一份状态:drop 只认已经画出来的那条线 / 亮着的「+N」。
          onDragOver={(e) => {
            if (!drag) return
            // 别区的东西 / 收纳夹组里成员行没接住的(整夹拖过成员行):截停、不放行 —— 不让根兜底拿残留的 over 提交(Codex 评审)
            if (drag.zone !== moreFly || (e.target as Element).closest('.rb-fly-group')) {
              e.stopPropagation()
              setOver(null); setOverFolder(null); setOverId(null)
              return
            }
            acceptOver(e, markMore(moreFly, drag, e.clientY) !== undefined)
          }}
          onDrop={(e) => {
            if (!drag) return
            e.stopPropagation()
            if (drag.zone !== moreFly) { e.preventDefault(); endDrag(); return }
            e.preventDefault()
            e.stopPropagation()
            const row = overId && moreTail.some((x) => x.id === overId) ? overId : undefined
            if (row) dropInMore(moreFly, row)
            else if (overFolder === `more:${moreFly}`) dropInMore(moreFly, null)
            else endDrag()
          }}
        >
          <div className="rb-fly-head">{t('lcl.ribbon.moreCount', { label: t(moreFly === 'top' ? 'lcl.ribbon.moreSpaces' : 'lcl.ribbon.moreCommands'), n: moreTail.length })}</div>
          {moreTail.map((e) => moreRow(e, moreFly))}
          <div className="rb-fly-empty rb-fly-hint">{t('lcl.ribbon.dragToPin')}</div>
        </div>
      )}

      {/* 挂到 Ribbon 的父容器而不是条里:条上原有的「点在 Ribbon 之内 / 之外」判定(翻看后归位、「…」点别处收回)
          都按 DOM 归属算,卡片得算「之外」。祖先链不变(主题、.am-app 这类按祖先生效的样式照旧)。 */}
      {peek && peekSpace && rootRef.current?.parentElement && createPortal(
        <SpacePeek
          ref={peekRef}
          space={peekSpace}
          views={peek.views}
          style={peekStyle()}
          onContextMenuCapture={(e) => { peekCtx.current = e.nativeEvent }}
          // 操作别的 Space 的左面板不切 Space(2026-10-14 用户定):只在左栏里起作用的(展开文件夹、切页签、搜索、改名)
          // 原样生效;要往主区开东西的,开在当前 Space 当前标签旁边的新标签里(已经开着就切过去)。挂在 click 的捕获阶段,
          // 条目自己的 onClick 随后照常触发,期间引擎按 openBeside.ts 改道。当前 Space 自己的卡照常(= 点真左栏)。
          // ponytail: 只认 click(含键盘回车触发的 click),靠 mousedown 起作用的操作照常就地开。
          onBeforeClick={() => { if (peek.spaceId !== useSpaceStore.getState().activeSpaceId) openMainBesideThisTask() }}
          onEnter={peek.spaceId === useSpaceStore.getState().activeSpaceId ? undefined : () => { closePeek(); switchSpace(peek.spaceId) }}
        />,
        rootRef.current.parentElement,
      )}

      {iconPick && (
        <div className="rb-menu-backdrop" onMouseDown={() => setIconPick(null)} onContextMenu={(e) => { e.preventDefault(); setIconPick(null) }}>
          <OverlayAt className="rb-iconpick" x={iconPick.x} y={iconPick.y} onMouseDown={(e) => e.stopPropagation()}>
            {/* 「默认」= 清除覆盖,回落各自默认图标 */}
            <button className="rb-iconpick-reset" onClick={() => { const a = iconPick.apply; setIconPick(null); a('') }}>{t('lcl.ribbon.defaultIcon')}</button>
            <div className="rb-iconpick-grid">
              {RIBBON_ICON_NAMES.map((name) => {
                const I = iconByName(name)!
                return (
                  <button
                    key={name}
                    className={`rb-iconpick-btn${iconPick.current === name ? ' on' : ''}`}
                    title={name}
                    onClick={() => { const a = iconPick.apply; setIconPick(null); a(name) }}
                  >
                    <I size={17} />
                  </button>
                )
              })}
            </div>
          </OverlayAt>
        </div>
      )}
    </div>
  )
}
