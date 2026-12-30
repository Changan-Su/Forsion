import { copiedParams, viewCopyable } from './viewCopy'
export { copyOfView, viewCopyable } from './viewCopy'
/**
 * Dockview 引导:把 viewRegistry 的视图编为 Dockview components(每个包一层 ViewHost,
 * 从 panel props 造 Leaf 再调 def.factory)。onReady 恢复上次布局,否则调 buildDefault;
 * 布局变更持久化。主题叠 dockview-theme-light|dark + .dockview-theme-lcl(--dv-* → LCL token)。
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type IDockviewPanelHeaderProps,
  type IDockviewHeaderActionsProps,
  type DockviewTheme,
} from 'dockview-react'
import { SpaceFloatLayer } from './SpaceFloatLayer'
import { releaseDockviewPositionCache } from './dockviewPositionCache'
import { X, Plus, Ellipsis, PanelLeft, PanelRight, PanelBottom, RotateCcwSquare, AppWindow, PictureInPicture2, Columns2, Rows2, ListX, ArrowRightToLine, CopyX, SquareArrowOutUpRight } from 'lucide-react'
import { createPortal } from 'react-dom'
import 'dockview-react/dist/styles/dockview.css'
import type { Leaf, ViewDefinition } from './types'
import { label, identitySig } from './types'
import { ExtendViewHost } from './ExtendViewHost'
import { presentInlineExtension, type ExtendViewController } from './extendView'
import { NativeExtendView } from './nativeExtendView'
import { allViews, getView, subscribeViews } from './viewRegistry'
import { useWorkspace, tryRestoreLayout, liveLayoutOwner, scheduleWorkspaceSave, activeMainPanel, captureSideWidths, presentDockedExtension, attachLayoutCoordinator, setPanelTitle, dropAllowed, keepMainOnly, withoutLeafClose, isApplyingWorkspaceLayout } from './dockviewStore'
import { layoutCoordinator } from './layoutCoordinator'
import { IS_VIEW_WINDOW } from './uiMode'
import { useNav } from './navStore'
import { isPinned } from './pinnedViews'
import type { SheetMenuItem } from './nativeSheetMenu'
import { MenuSurface } from './objectMenu'
import { useEdgeAccessory } from './edgeAccessory'
import { useCommandStore, commandHotkeyText } from './commandRegistry'
import { useEngineI18n } from './i18nSeam'
import { useShortcuts, formatHotkey, isMacPlatform } from './shortcutStore'
import { getActiveSpace, landOnMainPage, runRestoredHook } from './spaceRegistry'
import { computeDropTarget, locOf, type DropTarget } from './dropModel'
import { getDetachApi, type ViewRef } from './detachSeam'
import { OverlayAt, zoomOf } from './menuAnchor'
import { dropHide, dropRetarget } from './dropIndicator'
import { Skeleton, ViewErrorBoundary, ViewPlaceholder, skeletonVariantOf } from './Skeleton'
import { withComponentFallback } from './componentFallback'
import { cycleFocusedGroupTab, tabCycleDelta } from './tabCycle'
import { followActiveTab } from './tabReveal'
import { besideTarget, openMainBesideThisTask } from './openBeside'
import { keepScroll } from './keepScroll'
import { createViewLayout } from './viewLayout'
import { ViewNavigation } from './viewNavigation'

/** tooltip「名称(快捷键)」:快捷键取该命令**当前生效**的键、按平台格式化(改了键就跟着变,解绑就只剩名称)。 */
function withHotkey(t: (k: string, v?: Record<string, unknown>) => string, text: string, cmdId: string): string {
  const key = commandHotkeyText(cmdId)
  return key ? t('lcl.withHotkey', { label: text, key }) : text
}

/** 从 Dockview panel.params 造可跨窗重建的 ViewRef({type, 用户 params});剥引擎私有 __loc/__type。
 *  视图声明了 copyParams(跟随型视图:主区对话跟着当前会话走)就经它钉住此刻看着的东西,否则新窗口会跟随到别处。 */
function viewRefFromParams(params: Record<string, unknown> | undefined, component?: string): ViewRef | null {
  const raw = (params ?? {}) as Record<string, unknown>
  const { __loc, __type, ...userParams } = raw
  void __loc
  const type = (typeof __type === 'string' && __type) || component || ''
  return type && type !== '__extend' ? { type, params: copiedParams(type, userParams) ?? userParams } : null
}

/** 在某个主区标签所在的组旁边(右 / 下)拆出一组,开这个 View(Desk ⋯ 的「向右 / 向下拆分」)。参照组 = 那个标签的组,
 *  不是聚焦组;新组各半,同标签右键拆分。走法同跨窗落子(acceptCrossWindowDrop):先在那组开一个新标签,再落到它的右 / 下半边。
 *  拆完那组的前台还是原来那个标签(对话不被新标签盖住),焦点给新开的。开不出来 / 那个标签不在主区回 false。 */
export function openViewSplit(view: ViewRef, besideLeafId: string, dir: 'right' | 'down'): boolean {
  const ws = useWorkspace.getState()
  const group = ws.api?.getPanel(besideLeafId)?.group
  if (!group || locOf(group) !== 'main' || !viewCopyable(view.type).split) return false
  const leaf = ws.openView(view.type, view.params ?? {}, 'main', { newTab: true, groupId: group.id })
  if (!leaf) return false
  ws.dropView(leaf.id, { mode: 'split', group, dir: dir === 'right' ? 'right' : 'bottom', rect: { left: 0, top: 0, width: 0, height: 0 } })
  ws.activateLeaf(besideLeafId)
  ws.activateLeaf(leaf.id)
  return true
}

/** 落点即开的拖拽被里层落区接走了(停了冒泡,onListDrop 收不到):收尾,同 drop / dragend 里那一次。重复调用无害。 */
export function endOpenDrag(): void { clearDragState() }

/** 指针移到不归 LCL 管的落区(停了冒泡)时撤掉落点线 / 半屏高亮,不然上一处的提示会留在那里(Codex 评审)。 */
export function hideDropCue(): void { hideIndicator() }

/** 引擎占位视图:不是内容,不给右键菜单、不能拆分 / 搬走。 */
const PLACEHOLDER_TABS = new Set(['home', 'sidebar-empty'])
const tabTypeOf = (p: { params?: unknown; api: unknown }): string =>
  ((p.params ?? {}) as { __type?: string }).__type || (p.api as { component?: string }).component || ''

/** 把这个标签从本窗拿走(移到新窗口 / 拖进别的窗口之后)。固定 View 的「区内最后一个」不许空着:先强关,再按 Space 声明
 *  补一个新的同类 View 回原处(pinnedViews.ts 的不变量照旧成立)—— 2026-11-07 用户报「每个 Space 的第一个 View 拖不出去」。 */
function releaseLeaf(id: string): void {
  const ws = useWorkspace.getState()
  // 搬去别的窗不是「关掉」:不发 onLeafClose(Human Desk 据它判「你关掉了 = 做完了」)
  if (!ws.isPinnedLeaf(id)) { withoutLeafClose(() => ws.closeLeaf(id)); return }
  withoutLeafClose(() => ws.closeLeaf(id, true))
  ws.ensurePinned()
}

/** 同组里能关的标签(固定 View 的最后一个、占位、声明了不可关的都不算)。 */
function closableInGroup(panelId: string): { all: string[]; others: string[]; right: string[] } {
  const ws = useWorkspace.getState()
  const panels = (ws.api?.getPanel(panelId)?.group?.panels ?? []) as Array<{ id: string; params?: unknown; api: unknown }>
  const at = panels.findIndex((p) => p.id === panelId)
  const all: string[] = [], right: string[] = []
  panels.forEach((p, i) => {
    const type = tabTypeOf(p)
    if (PLACEHOLDER_TABS.has(type) || getView(type)?.closable === false || ws.isPinnedLeaf(p.id)) return
    all.push(p.id)
    if (i > at) right.push(p.id)
  })
  return { all, others: all.filter((id) => id !== panelId), right }
}

/** 从 Dockview panel props 造引擎 Leaf。 */
function leafFromProps(props: IDockviewPanelProps): Leaf {
  const raw = (props.params ?? {}) as Record<string, unknown>
  const { __loc, __type, ...userParams } = raw
  return {
    id: props.api.id,
    type: (typeof __type === 'string' && __type) || (props.api as { component?: string }).component || '',
    loc: (__loc === 'left' || __loc === 'right' || __loc === 'bottom') ? __loc : 'main',
    params: userParams,
    setTitle: (t) => setPanelTitle({ id: props.api.id, api: props.api }, (typeof __type === 'string' && __type) || (props.api as { component?: string }).component || '', t),
    // 走 store 那份 makeLeaf.setParams(读实时 panel.params + refreshTabs + 记账布局)。视图就地换文件
    // (编辑器认领笔记、阅读器换 PDF)走的是这里;此前只 updateParameters,mainTabs[].filePath 要等下一次
    // 结构事件才跟上 → 侧栏对话默认引用挂不上 / 挂旧的那篇(09-22 check:chatside 6/7)。
    setParams: (p) => useWorkspace.getState().leafById(props.api.id)?.setParams(p),
    close: () => { if (!useWorkspace.getState().isPinnedLeaf(props.api.id)) props.api.close() }, // 固定 View(区内最后一个)视图自己也关不掉
  }
}

/** 把一个 ViewDefinition 编成 Dockview 组件。 */
function makeComponent(def: ViewDefinition): React.FC<IDockviewPanelProps> {
  return function ViewHost(props) {
    const leaf = leafFromProps(props)
    const loc = ((props.params ?? {}) as { __loc?: string }).__loc ?? 'main'
    const ownerKey = `${leaf.id}:${leaf.type}:${identitySig(leaf.params)}`
    // 换标签再换回来:面板的 DOM 是摘下重挂的,里面的滚动位置全归零 —— 平时记着,重新可见时写回(见 keepScroll)。
    const viewRef = useRef<HTMLDivElement>(null)
    const layout = useMemo(() => createViewLayout(), [props.api])
    useEffect(() => viewRef.current ? layout.attach(viewRef.current) : undefined, [layout])
    useEffect(() => {
      const el = viewRef.current
      if (!el) return
      const keeper = keepScroll(el)
      const sub = props.api.onDidVisibilityChange((e) => { if (e.isVisible) keeper.restore() })
      return () => { sub.dispose(); keeper.dispose() }
    }, [props.api])
    // 面板级兜底:懒视图挂起 → 骨架屏(替代空白);渲染/chunk 失败 → 本面板错误面,不再冒到根边界。
    const view = (sideExtend?: ExtendViewController) => (
      <div
        ref={viewRef}
        className={`wb-view wb-view--${loc}`}
        data-leaf-id={leaf.id} // 宿主按标签找到它的内容(Human Desk 拿到主区的笔记在这里算「第几节」)
      >
        <ViewErrorBoundary type={def.type}>
          <Suspense fallback={<Skeleton variant={skeletonVariantOf(def.type, loc)} />}>
            {loc === 'main' ? <ExtendViewHost present={presentDockedExtension} owner={props.api} ownerKey={ownerKey}>
              {(extendView) => def.factory({ leaf, params: leaf.params, extendView, layout })}
            </ExtendViewHost> : def.factory({ leaf, params: leaf.params, extendView: sideExtend, layout })}
          </Suspense>
        </ViewErrorBoundary>
      </div>
    )
    // 侧栏 / 底部 View 的临时 View 只盖住自己(不占邻居),返回即回原处。宿主框在滚动容器 .wb-view **外面**:
    // 盖层若住在 .wb-view 里,会随它的滚动一起挪走。不传 owner:盖层就在本 View 的 DOM 里,隐藏时一起藏,
    // 不会像停靠式那样悬空,所以不必随可见性关闭。
    return loc === 'main' ? view() : <ExtendViewHost present={presentInlineExtension} ownerKey={ownerKey}>{view}</ExtendViewHost>
  }
}

/** 主区 frame 宿主:按 params.__type 动态派发到注册视图(包装组件按类型缓存)。
 *  就地切视图 = navigateLeaf 改 __type → key 换 → 内层 remount。布局变化由协调器驱动几何,不淡化内容。
 *  视图注册变化时整个 components map 重建,缓存随之作废。
 *  也是 components 表的兜底(withComponentFallback):布局里存着、此刻没注册的视图(侧栏 panel 的组件名就是视图类型)
 *  交给它 —— 先画占位,订阅注册表,注册上来就地换回真视图,不丢整份布局。 */
function makeFrameHost(cache: Map<string, React.FC<IDockviewPanelProps>>): React.FC<IDockviewPanelProps> {
  return function FrameHost(props) {
    const component = (props.api as { component?: string }).component
    const type = ((props.params ?? {}) as { __type?: string }).__type || (component !== '__frame' ? component : '') || ''
    const def = useSyncExternalStore(subscribeViews, () => getView(type))
    if (!type) return null
    if (!def) return <ViewPlaceholder />
    let Comp = cache.get(type)
    if (!Comp) { Comp = makeComponent(def); cache.set(type, Comp) }
    return <Comp key={type} {...props} />
  }
}

/** 侧栏标签只显示图标，名称放在提示里。主区标签同时显示图标和名称。 */
const WbTab: React.FC<IDockviewPanelHeaderProps> = ({ api, params, tabLocation }) => {
  // 标题可能在标签订阅前由内容视图改写，订阅后需核对快照。
  const subscribeTitle = useCallback((notify: () => void) => {
    const sub = api.onDidTitleChange(notify)
    return () => sub.dispose()
  }, [api])
  const title = useSyncExternalStore(subscribeTitle, () => api.title)
  const type = tabTypeOf({ params, api })
  const def = getView(type)
  const Icon = type === '__extend' ? AppWindow : def?.icon
  const TabIcon = def?.TabIcon // 有就压过静态 icon(如笔记 tab 显示用户设的 emoji);回退归它自己
  const loc = (params as { __loc?: string } | undefined)?.__loc
  // Dockview 按 id 查找会遍历所有面板。溢出菜单不跟随参数更新，始终查实时面板。
  const closable = useWorkspace((s) => def?.closable !== false && (
    (tabLocation === 'header' && !isPinned(s.pinned, loc ?? 'main', type)) || !s.isPinnedLeaf(api.id)
  ))
  const iconOnly = loc === 'left' || loc === 'right'
  const [menu, setMenu] = useState<{ x: number; y: number; closeAll: string[]; others: string[]; right: string[]; copy: Record<string, unknown> | null; extra: TabMenuItem[] } | null>(null)
  const { t } = useEngineI18n()
  // 右键菜单(2026-11-07 用户:「右键标签栏的 view 应该有一堆菜单选项」)。固定 View 也有菜单,只是没有「关闭」。
  const menuable = !PLACEHOLDER_TABS.has(type) && type !== '__extend'
  const openMenu = (e: React.MouseEvent): void => {
    e.preventDefault(); e.stopPropagation()
    const c = closableInGroup(api.id)
    const { __loc, __type, ...user } = (params ?? {}) as Record<string, unknown>
    void __loc; void __type
    // 副本参数在右键这一刻算:跟随型视图(主对话)钉的是此刻的会话;算不出(新对话还没会话)就不给拆分 / 在新窗口打开。
    // 宿主的项(放到 Human Desk 等)只给主区标签:侧栏标签是工具位,不是「你在做的那一样」
    const extra = loc === 'left' || loc === 'right' ? [] : extraTabItems({ id: api.id, type, params: user })
    setMenu({ x: e.clientX, y: e.clientY, closeAll: c.all, others: c.others, right: c.right, copy: copiedParams(type, user), extra })
  }
  const closeMany = (ids: string[]): void => { const ws = useWorkspace.getState(); for (const id of ids) ws.closeLeaf(id) }
  const split = (dir: 'right' | 'down', copy: Record<string, unknown>): void => {
    const ws = useWorkspace.getState()
    ws.activateLeaf(api.id) // splitActive 认活动面板 → 先把它设成活动
    ws.splitActive(dir, copy)
  }
  const toWindow = (move: boolean, copy: Record<string, unknown> | null): void => {
    const ref = viewRefFromParams(params as Record<string, unknown> | undefined, (api as { component?: string }).component)
    const d = getDetachApi()
    if (!ref || !d) return
    const handingOff = move && d.move?.(api.id, ref, false)
    if (handingOff) {
      const panel = useWorkspace.getState().api?.getPanel(api.id)
      void handingOff.then(ok => {
        if (ok && panel && useWorkspace.getState().api?.getPanel(api.id) === panel) releaseLeaf(api.id)
      }).catch(() => {})
      return
    }
    d.detach([copy && !move ? { type: ref.type, params: copy } : ref])
    if (move) releaseLeaf(api.id)
  }
  // 单例视图只有声明了 copyParams(知道怎样做出一份不同的副本,如对话钉住会话)才给拆分;否则拆出来的是第二个「唯一」实例。
  const can = viewCopyable(type)
  const canSplit = can.split
  const copy = menu?.copy ?? null
  const canWindow = can.window // 占位(视图没注册)不给:对面窗口开不出它、这边又先关了源面板,面板就没了(Codex 3a 评审)
  const tabRef = useRef<HTMLDivElement>(null)
  const tabRows = (items: Array<SheetMenuItem | false | null>) => ({
    items: items.filter((item): item is SheetMenuItem => !!item).map(item => ({ ...item, act: item.id })),
  })
  // 原生 dragstart(非 React prop):须先于祖先 .dv-tab 的 Dockview 监听截断,见 onTabDragStart 注释。
  useEffect(() => {
    const el = tabRef.current
    if (!el || type === '__extend') return // 临时 View 不可拖去别处:它归属主视图,搬进主区会让「独占组」判断失真(评审抓到)
    const onDragStart = (e: DragEvent): void => onTabDragStart(e, el, api.id)
    el.addEventListener('dragstart', onDragStart)
    return () => el.removeEventListener('dragstart', onDragStart)
  }, [api.id])
  return (
    <div
      ref={tabRef}
      tabIndex={-1}
      className={`wb-tab${iconOnly ? ' wb-tab--icon' : ''}${loc === 'left' ? ' wb-tab--left' : ''}${type === 'sidebar-empty' || type === 'home' ? ' wb-tab--empty' : ''}`}
      title={title}
      data-view-type={type} // 台架按类型认标签(标题会被视图自己改成会话名 / 笔记名)
      data-transient={type === '__extend' ? 'true' : undefined}
      draggable={type !== '__extend'}
      onContextMenu={menuable ? openMenu : undefined}
    >
      {TabIcon
        ? <TabIcon params={(params ?? {}) as Record<string, unknown>} size={iconOnly ? 15 : 13} />
        : Icon && <Icon size={iconOnly ? 15 : 13} className="wb-tab-ic" />}
      {!iconOnly && <span className="wb-tab-name">{title}</span>}
      {/* 命名(主区)tab 加浏览器式 × 关闭钮;图标(侧栏)tab 仍走右键关闭。
       *  mousedown 阻断冒泡,避免被 Dockview 当成 tab 激活/拖拽起点。 */}
      {!iconOnly && closable && (
        <button
          className="wb-tab-close"
          title={t('lcl.tab.close')}
          draggable={false}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => { e.stopPropagation(); e.preventDefault() }}
          onClick={(e) => { e.stopPropagation(); e.preventDefault(); useWorkspace.getState().closeLeaf(api.id) }}
        >
          <X size={12} />
        </button>
      )}
      {menu && createPortal(
        <MenuSurface x={menu.x} y={menu.y} returnFocus={tabRef.current} onClose={() => setMenu(null)}
          menu={{ sections: [
            tabRows(menu.extra.map(item => ({ ...item, id: 'host-' + item.id }))),
            tabRows([
              closable && { id: 'close', label: t('lcl.tab.close'), icon: <X size={13} />, run: () => useWorkspace.getState().closeLeaf(api.id) },
              menu.others.length > 0 && { id: 'close-others', label: t('lcl.tab.closeOthers'), icon: <ListX size={13} />, run: () => closeMany(menu.others) },
              menu.right.length > 0 && { id: 'close-right', label: t('lcl.tab.closeRight'), icon: <ArrowRightToLine size={13} />, run: () => closeMany(menu.right) },
              menu.closeAll.length > 1 && { id: 'close-all', label: t('lcl.tab.closeAll'), icon: <CopyX size={13} />, run: () => closeMany(menu.closeAll) },
            ]),
            tabRows([
              copy && canSplit && !iconOnly && { id: 'split-right', label: withHotkey(t, t('lcl.tab.splitRight'), 'split-right'), icon: <Columns2 size={13} />, run: () => split('right', copy) },
              copy && canSplit && { id: 'split-down', label: t('lcl.tab.splitDown'), icon: <Rows2 size={13} />, run: () => split('down', copy) },
            ]),
            tabRows([
              canWindow && copy && { id: 'open-window', label: t('lcl.tab.openInWindow'), icon: <SquareArrowOutUpRight size={13} />, run: () => toWindow(false, copy) },
              canWindow && { id: 'move-window', label: t('lcl.tab.moveToWindow'), icon: <AppWindow size={13} />, run: () => toWindow(true, copy) },
            ]),
          ] }} />,
        document.body,
      )}
    </div>
  )
}

function lclTheme(dark: boolean, soft: boolean): DockviewTheme {
  return {
    name: dark ? 'lcl-dark' : 'lcl-light',
    className: `dockview-theme-${dark ? 'dark' : 'light'} dockview-theme-lcl`,
    colorScheme: dark ? 'dark' : 'light',
    gap: soft ? 8 : 0, // soft 时各组拉开 → 配合卡片化成独立浮卡
    tabAnimation: 'smooth',
    dndOverlayMounting: 'relative',
  }
}

/** 仅主区组渲染(左/右侧栏组返回 null)。 */
function isMainGroup(panels: IDockviewHeaderActionsProps['panels']): boolean {
  return panels.some((p) => { const loc = (p.params as { __loc?: string } | undefined)?.__loc; return !loc || loc === 'main' })
}

/** 每个主区组的标签栏都有导航,目标是该组当前 View。 */
function PrefixActions({ panels, activePanel }: IDockviewHeaderActionsProps) {
  if (!isMainGroup(panels)) return null
  return <div className="dv-prefix"><ViewNavigation leafId={activePanel?.id} /></div>
}

/** 主区组标签栏「所有 tab 之后」的 ＋:打开空白启动器(launcher/NewTabView),选视图后空白页变成它。 */
function makeSuffixActions(): React.FC<IDockviewHeaderActionsProps> {
  return function SuffixActions({ panels, group }) {
    const { t } = useEngineI18n()
    if (!isMainGroup(panels)) return null
    return (
      <button className="dv-new-tab" title={t('lcl.tab.new')} onClick={() => {
        const groupId = group.id
        const open = (type: string, params: Record<string, unknown> = {}) => useWorkspace.getState().openView(type, params, 'main', { newTab: true, groupId })
        group.api.setActive()
        const sp = getActiveSpace()
        if (sp?.newPage) sp.newPage({ groupId, open }); else open('launcher')
      }}>
        <Plus size={15} />
      </button>
    )
  }
}

// ── 宿主往标签右键菜单里加的项(最前面一组,如 Human Desk 的「放到 Human Desk」)──
// 引擎不认识这些项:宿主按标签(类型 + 参数)决定给不给,文案也由宿主翻好。按当下能不能做逐项给,做不到的不给(同其余各项)。
export type TabMenuItem = SheetMenuItem
export type TabMenuProvider = (tab: { id: string; type: string; params: Record<string, unknown> }) => TabMenuItem[]
const tabMenuProviders = new Set<TabMenuProvider>()
/** 登记一组标签右键项;返回撤销。 */
export function registerTabMenuItems(p: TabMenuProvider): () => void {
  tabMenuProviders.add(p)
  return () => { tabMenuProviders.delete(p) }
}
function extraTabItems(tab: { id: string; type: string; params: Record<string, unknown> }): TabMenuItem[] {
  const out: TabMenuItem[] = []
  for (const p of tabMenuProviders) { try { out.push(...p(tab)) } catch { /* 宿主的项出错不拖垮整份菜单 */ } }
  return out
}

// ── 视图里「接标签」的落区(Human Desk:把标签拖到它上面 = 放到 Human Desk)──
// 标签拖拽是引擎自管的(捕获阶段算落点、画竖线 / 半屏高亮),里层元素自己挂 dragover 抢不到。登记过的落区:指针在它上面、
// 它也接这个视图时,引擎的那套提示让位(不画「把这一组拆开」),松手交给它;它自己画落点(用现成的淡染,不新造)。
export interface TabDropZone {
  accepts(view: ViewRef): boolean
  /** 标签拖到它上面 / 离开(画 / 撤落点提示)。 */
  hover?(on: boolean): void
  /** 松手:view = 被拖的标签的视图,leafId = 那个标签(要不要关掉它由落区定)。 */
  drop(view: ViewRef, leafId: string): void
}
const tabDropZones = new Map<HTMLElement, TabDropZone>()
/** 登记一个接标签的落区;返回撤销。 */
export function registerTabDropZone(el: HTMLElement, z: TabDropZone): () => void {
  tabDropZones.set(el, z)
  return () => { if (tabDropZones.get(el) === z) { if (hoverZone === z) setHoverZone(null); tabDropZones.delete(el) } }
}
let hoverZone: TabDropZone | null = null
function setHoverZone(z: TabDropZone | null): void {
  if (hoverZone === z) return
  hoverZone?.hover?.(false)
  hoverZone = z
  z?.hover?.(true)
}
/** 这一次确实是拖标签(带着标签的载荷、源面板还在):源被关掉、dragend 没到留下的 draggingId 残留,不能让下一次无关拖拽落进落区(Codex 评审)。 */
function isTabDrag(e: DragEvent): boolean {
  return !!draggingId && !!e.dataTransfer?.types?.includes('application/x-tangu-view') && !!useWorkspace.getState().api?.getPanel(draggingId)
}
/** 指针下接这个视图的落区(里层的优先:落区可以嵌套,取离指针最近的那个)。 */
function tabZoneAt(e: DragEvent, view: ViewRef | null): TabDropZone | null {
  if (!view || !tabDropZones.size) return null
  let el: Element | null = e.target instanceof Element ? e.target : null
  for (; el; el = el.parentElement) {
    const z = tabDropZones.get(el as HTMLElement)
    if (z && el.isConnected && z.accepts(view)) return z
  }
  return null
}

// ── 受控自定义拖放层(Dockview disableDnd,自管发起/提示/提交)──
// 唯一真源 computeDropTarget(dropModel.ts)同时驱动「提示」(竖线/半屏高亮)与「提交」(dropView 程序化 moveTo):
// 提示显示在哪就落在哪(根治提示≠落点)。固定 3 面板:tab 栏=并标签页;正文半边=面板内分屏(侧栏仅上下,主区四向);违规=null 弹回。
let draggingId: string | null = null
let draggingView: ViewRef | null = null // 跨窗撕拽:源视图的可重建描述({type,params})
// 「落点即开」:拖一个还没开的东西进 tab 栏 / 正文 → 在落点新开(而非搬已开面板)。两种来源:
//  · 新建标签页的视图卡片({type, params}):主区、侧栏都能落;
//  · 工作区列表里能开 View 的条目({open},2026-10-14 用户定):开法交给条目自己(会话 / 笔记 / Agent 各有路由),
//    只落主区。条目本来就是别的落区的拖源(拖进聊天 = 插引用、树里拖 = 移动、拖进编辑器 = 插文字),所以它走冒泡阶段,
//    里层落区接了(preventDefault)就让给它。
// 与 draggingId(搬面板)互斥;同一套 dragover 提示 + computeDropTarget 落点。
//  · 列表条目可以再带一份可重建的视图(view,目前只有 Desk 的名字胶囊):拖出窗外 = 在新窗口打开(或落进光标下的另一扇窗),同拖标签;
//    源不动(Desk 那格留着,11-23 用户定)。不带 view 的(文件面板、会话行)拖出窗外照旧什么都不发生。
//  · detached:带 view 的条目拖出窗外、对面真开出来之后回一声(Human Desk 拖出去是「拿走」,要等这一下才从它那边拿掉)。
type OpenDrag = { type: string; params?: Record<string, unknown> } | { open(): void; view?: ViewRef; detached?(): void }
let draggingOpen: OpenDrag | null = null
// 拖拽载荷里带上这个类型才认 draggingOpen:源元素拖到一半被卸掉(dragend 到不了 window)时,残留的 draggingOpen
// 不能被下一次无关的拖入(系统文件、别的 app 的文字)借走。
const OPEN_MIME = 'application/x-forsion-open'
const isListDrag = (e: DragEvent): boolean => !!draggingOpen && 'open' in draggingOpen && !!e.dataTransfer?.types.includes(OPEN_MIME)
// 里层落区接没接这一下:不能看 defaultPrevented —— Dockview 在 disableDnd 下照样对标签 / 标签栏 / 正文的 dragover、drop 调
// preventDefault(Codex 评审实测,真应用里拖进标签栏因此没有落点)。捕获阶段(window,最先跑)把这个事件的 preventDefault
// 包一层,记下调用那一刻的 currentTarget,只认业务落区。不算的:window / document 上的全局兜底(fileDropGuard)和 Dockview 自己 ——
// 它的根(整体落区挂在这,类名是我们传的 wb-dockview)、网格、组、标签条、内容容器、渲染层。算的:视图的内容,即 dockview-react
// 的 portal 容器 .dv-react-part 往里(React 的委托监听就挂在这层容器上,视图里的原生落区如编辑器块层也在里面),以及
// Dockview 外面的(React 根、悬停预览卡)。⚠️ 别按「类名带 dv-」判:.dv-react-part 也带(台架 I3 抓到过拖进聊天两边都执行)。
const claimed = new WeakSet<Event>()
function dockviewOwn(el: Element): boolean {
  return !el.closest('.dv-react-part') && !!el.closest('.wb-dockview, .dv-render-overlay')
}
function watchClaims(e: DragEvent): void {
  const orig = e.preventDefault
  e.preventDefault = function (): void {
    const at = e.currentTarget
    if (at instanceof Element && !dockviewOwn(at)) claimed.add(e)
    orig.call(e)
  }
}
let dropLineEl: HTMLDivElement | null = null
let dropZoneEl: HTMLDivElement | null = null

function indicatorEl(cls: 'wb-drop-line' | 'wb-drop-zone'): HTMLDivElement {
  const el = document.createElement('div')
  el.className = cls
  document.body.appendChild(el)
  return el
}

function hideIndicator(): void {
  dropHide(dropLineEl) // 落点线原地淡出(LCL 落点提示);分屏高亮照旧滑移,不走这套
  if (dropZoneEl) dropZoneEl.style.display = 'none'
}

function showTarget(t: DropTarget): void {
  // t 全是视口 px(rect/clientX 系);提示条是挂在 body 下的 fixed 元素,祖先 CSS zoom 会把
  // left/top/宽高再乘一遍 → 整体除掉自身累计缩放。见 menuAnchor.tsx,仪器 npm run check:overlay。
  // ⚠️ display 必须先置回 block 再读 zoomOf:`currentCSSZoom` 对**未被渲染**(display:none)的元素
  // 恒返回 1,上一轮 hideIndicator 藏起来之后直接读就会拿到 1 = 不补偿(实测坐实)。
  if (t.mode === 'tab') {
    if (dropZoneEl) dropZoneEl.style.display = 'none'
    const el = (dropLineEl ??= indicatorEl('wb-drop-line'))
    dropRetarget(el, `${Math.round(t.lineX)}:${Math.round(t.top)}`, { axis: 'v' }) // 换落点原地淡出淡入
    el.style.display = 'block'
    const z = zoomOf(el)
    el.style.left = `${Math.round(t.lineX) / z - 1}px`
    el.style.top = `${Math.round(t.top) / z}px`
    el.style.height = `${Math.round(t.height) / z}px`
  } else {
    dropHide(dropLineEl)
    const el = (dropZoneEl ??= indicatorEl('wb-drop-zone'))
    el.style.display = 'block'
    const z = zoomOf(el)
    el.style.left = `${Math.round(t.rect.left) / z}px`
    el.style.top = `${Math.round(t.rect.top) / z}px`
    el.style.width = `${Math.round(t.rect.width) / z}px`
    el.style.height = `${Math.round(t.rect.height) / z}px`
  }
}

// 收尾:清 draggingId/draggingOpen + data-dv-dragging(app-region 拖窗区复位)+ 撤源 tab 标记 + 撤提示。
function clearDragState(): void {
  if (draggingView) getDetachApi()?.trackDrag?.(null)
  draggingId = null
  draggingView = null
  draggingOpen = null
  if (document.documentElement.dataset.dvDragging) delete document.documentElement.dataset.dvDragging
  document.querySelector('.dv-tab.wb-tab-dragging')?.classList.remove('wb-tab-dragging')
  setHoverZone(null)
  hideIndicator()
}

/** 新建标签页视图卡片发起「落点即开」拖拽:记下要开的视图 + 抑制 tab 栏窗拖区(同 onTabDragStart,否则
 *  macOS 下 tab 栏吞掉 dragover/drop)。落点由全局 drop 监听经 computeDropTarget 决定(见 onDrop)。 */
export function startOpenDrag(dt: DataTransfer | null, spec: OpenDrag): void {
  if (draggingView) getDetachApi()?.trackDrag?.(null) // 上一次带视图的拖拽没收尾:主进程那边的跟踪也撤掉(Codex 评审)
  draggingId = null; draggingView = null // 上一次的 dragend 没到(源被卸掉)时的残留,不跟着这一次走
  draggingOpen = spec
  // 带了视图的列表条目:同 onTabDragStart,先让主进程跟上光标 —— window:dropView 只认 trackDrag 报过的那次拖拽
  if ('open' in spec && spec.view && getView(spec.view.type)) {
    draggingView = spec.view
    getDetachApi()?.trackDrag?.(spec.view.type)
  }
  if (dt) {
    if (!('open' in spec)) dt.effectAllowed = 'copy' // 列表条目的 effectAllowed 归它自己(树里拖要 move)
    try { dt.setData(OPEN_MIME, 'open' in spec ? 'item' : spec.type) } catch { /* ignore */ }
  }
  document.documentElement.dataset.dvDragging = '1'
}

/** 主区落点:先开(列表条目开在当前标签旁边、已开着就切过去,见 openBeside.ts;视图卡片开新标签),
 *  再把开出来的那个标签搬到落点(tab 栏 = 插在那个位置;正文 = 分屏)。开法是异步的(要先建会话之类)赶不上这一下 →
 *  活动标签没变,不搬,东西照常开在当前标签旁边。 */
function openAtMain(t: DropTarget, spec: OpenDrag): void {
  const ws = useWorkspace.getState()
  let id: string | null | undefined
  if ('open' in spec) { openMainBesideThisTask(); spec.open(); id = besideTarget() }
  else id = ws.openView(spec.type, spec.params ?? {}, 'main', { newTab: true })?.id
  if (id) ws.dropView(id, t) // 已经开着的(含正看着的那个)就是把它挪到落点
}

/** 落点即开:据目标组所在区打开新视图 —— 主区=落点处新标签 / 分屏;侧栏=该侧(收起先展开还原 stash,同 launcher 侧栏项)。 */
function openViewAtTarget(t: DropTarget, spec: { type: string; params?: Record<string, unknown> }): void {
  const loc = locOf(t.group)
  const ws = useWorkspace.getState()
  if (loc === 'main') { openAtMain(t, spec); return }
  const visible = loc === 'left' ? ws.leftVisible : loc === 'right' ? ws.rightVisible : ws.bottomVisible
  if (!visible) ws.toggleSidebar(loc) // 收起态直接 openView 会把 stash 覆盖成单视图 → 先展开还原
  ws.openView(spec.type, spec.params ?? {}, loc) // 该侧只剩 sidebar-empty 占位时,占位由 openView 退位
}

type CrossWindowPoint = { localX: number; localY: number; viewType: string }

function crossWindowTarget(at: CrossWindowPoint): DropTarget | null {
  const api = useWorkspace.getState().api
  if (!api || !getView(at.viewType)) return null
  const target = computeDropTarget(api, at.localX, at.localY)
  return target && locOf(target.group) === 'main' ? target : null
}

export function previewCrossWindowDrop(at: CrossWindowPoint | null): void {
  const target = at && crossWindowTarget(at)
  if (target) showTarget(target)
  else hideIndicator()
}

export function acceptCrossWindowDrop(view: ViewRef, at: CrossWindowPoint): boolean {
  const target = crossWindowTarget(at)
  if (!target) return false
  const ws = useWorkspace.getState()
  const first = target.group.panels[0]
  if (target.mode === 'tab' && target.group.panels.length === 1 && tabTypeOf(first) === 'home') {
    return !!ws.navigateLeaf(first.id, view.type, view.params ?? {})
  }
  const leaf = ws.openView(view.type, view.params ?? {}, 'main', { newTab: true, groupId: target.group.id })
  if (!leaf) return false
  ws.dropView(leaf.id, target)
  return true
}

// WbTab 拖拽发起:记源 panelId + 标记源 tab(供 computeDropTarget/让位排除)+ 打 data-dv-dragging
// (见 engine.css:拖拽期把 tab 栏 -webkit-app-region:drag 抑成 no-drag,否则 macOS 把窗拖区当非客户区吞掉 dragover/drop)。
// 【关键】必须原生监听在 .wb-tab 上并 stopPropagation:Dockview 的 Html5DragSource 在祖先 .dv-tab 上挂了 dragstart,
// disableDnd 时它会 event.preventDefault() 掐掉拖拽(backend.js)。原生冒泡 .wb-tab 先于 .dv-tab → 截断即可放行;
// React 的 onDragStart 委托在 root、晚于 .dv-tab 的原生监听,来不及(故不能用 React prop)。
function onTabDragStart(e: DragEvent, el: HTMLElement, panelId: string): void {
  e.stopPropagation()
  if (!e.dataTransfer) return
  draggingOpen = null // 同上:残留的「落点即开」会让捕获阶段的 dragover 早退,这一次拖标签就落不下
  draggingId = panelId
  // 记源视图描述(供跨窗重建):从 panel.params 剥引擎私有键。
  const panel = useWorkspace.getState().api?.getPanel(panelId)
  draggingView = viewRefFromParams(panel?.params as Record<string, unknown> | undefined, (panel as { component?: string } | undefined)?.component)
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('application/x-tangu-view', panelId)
  if (draggingView && getView(draggingView.type)) getDetachApi()?.trackDrag?.(draggingView.type)
  document.documentElement.dataset.dvDragging = '1'
  el.closest('.dv-tab')?.classList.add('wb-tab-dragging')
}

export const WorkspaceHost: React.FC<{
  dark: boolean
  soft: boolean
  buildDefault?: () => void
}> = ({ dark, soft, buildDefault }) => {
  // 底部面板展开态:用来标记菜单项(底部可能被拖得很矮,不像左右栏一眼看得出开合)。
  // ⚠️曾经还拿它给 dockview 根打 .wb-has-bottom,好把状态栏让位从主区移交给底部组(省掉主区
  // 那 18px 的 --sb-h 空当)。**已撤**:那个类是随 panel 增删翻转的**阶跃**,而收起是 200ms 补间 ——
  // 补间平滑走完之后类才掉,主区纸卡底边在收尾那一帧瞬跳 19px = 用户实报的「收起时还是会闪一下」。
  // 实测轨迹:187ms 时 padding 4px/纸卡底 895,209ms 变 22px/纸卡底 876。宁可让主区常留那 18px
  // (= 加底部面板之前主区一直就是这样),也不要一次阶跃。真要收掉那点空当,得让 padding 与补间
  // 同相位地一起动,不是翻一个类能了的。
  const bottomVisible = useWorkspace((s) => s.bottomVisible)
  const leftVisible = useWorkspace((s) => s.leftVisible)
  const rightVisible = useWorkspace((s) => s.rightVisible)
  const { t } = useEngineI18n()
  useShortcuts((s) => s.overrides) // 浮钮 tooltip 里的快捷键跟着设置走
  const [more, setMore] = useState<HTMLButtonElement | null>(null)
  const moreRect = more?.getBoundingClientRect()
  const edgeRef = useRef<HTMLDivElement>(null)
  const leftEdgeRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const coordinatorRef = useRef<ReturnType<typeof attachLayoutCoordinator> | null>(null)
  // 面板开合和分屏会换掉浮钮组下方的标签头。按实际位置让位，保留标签和导航按钮的点击区。
  useEffect(() => {
    const edge = edgeRef.current
    const leftEdge = leftEdgeRef.current
    const viewport = viewportRef.current
    const host = edge?.parentElement
    if (!edge || !host) return
    let raf = 0
    const mark = (): void => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        // offsetWidth 是布局 px(与 CSS 变量同坐标系,不受祖先 zoom 影响);+6 = 浮钮组的 right 偏移,+4 = 呼吸位
        const edgeWidth = `${edge.offsetWidth + 10}px`
        if (host.style.getPropertyValue('--dv-edge-actions-w') !== edgeWidth) host.style.setProperty('--dv-edge-actions-w', edgeWidth)
        const er = edge.getBoundingClientRect()
        if (leftEdge && document.documentElement.dataset.platform === 'mac') {
          const workLeft = `${host.getBoundingClientRect().left}px`
          if (leftEdge.style.getPropertyValue('--dv-work-left') !== workLeft) leftEdge.style.setProperty('--dv-work-left', workLeft)
        }
        const leftRect = leftEdge?.getBoundingClientRect()
        let stackingChanged = false
        const headers = [...host.querySelectorAll<HTMLElement>('.dv-tabs-and-actions-container')]
        // 拖动或开合侧栏时每帧只量一次组边界，排序和让位共用这批读数。
        const top = headers.map(el => ({ el, rect: el.parentElement!.getBoundingClientRect() }))
          .filter(({ rect }) => rect.width && rect.top < er.bottom && rect.bottom > er.top)
          .sort((a, b) => b.rect.left - a.rect.left)
        const side = top[0]?.el, main = top[1]?.el
        const nativeCaption = document.documentElement.hasAttribute('data-tab-titlebar')
        // 只有系统按钮或宿主附件占位时，标签头的第二行样式才生效。
        const canStack = nativeCaption || !!edge.querySelector(':scope > .dv-edge-accessory')
        // Measure the unchanged group boundaries, never the extended header.
        let borrow = 0
        let compact = false
        if (side && main && side.querySelector('.wb-tab--icon:not(.wb-tab--left)') && main.querySelector('.dv-new-tab')) {
          const sr = top[0].rect, mr = top[1].rect
          const z = zoomOf(side)
          const tabs = [...side.querySelectorAll<HTMLElement>('.dv-tab')]
          // Leave 4 px leading padding, 20 px before More and rounding room at fractional zoom.
          const needed = tabs.reduce((w, tab) => w + tab.offsetWidth, 0) + 24 + (nativeCaption ? 2 : 0)
          const free = (er.left - sr.left) / z
          const deficit = Math.ceil(needed - free)
          if (Math.abs(mr.right - sr.left) <= 8 * z + 1 && sr.right <= er.right + 6 * z + 1 && deficit > 0) {
            const used = [...main.children].reduce((w, node) => node.classList.contains('dv-void-container') ? w : w + node.scrollWidth, 0)
              + (parseFloat(getComputedStyle(main).paddingLeft) || 0)
            const room = mr.width / z - deficit - 12
            const dropdown = main.querySelector<HTMLElement>('.dv-tabs-overflow-dropdown-root')
            if (!dropdown && used <= room) borrow = deficit
            else if (nativeCaption) {
              // Let Dockview scroll crowded main tabs before adding a second Windows title row.
              // Budget for the overflow button even before it mounts so it cannot flip the layout back.
              const strip = main.querySelector<HTMLElement>(':scope > .dv-scrollable')
              const widest = Math.max(0, ...Array.from(main.querySelectorAll<HTMLElement>('.dv-tab'), tab => tab.offsetWidth))
              const fixed = used - (strip?.scrollWidth ?? 0) - (dropdown?.offsetWidth ?? 0)
              const overflowWidth = Math.max(48, dropdown?.offsetWidth ?? 0)
              if (strip && widest) {
                const available = Math.floor(mr.width / z - fixed - widest - overflowWidth - 12)
                if (available >= deficit) borrow = deficit
                else if (available > 0 && free + available >= 4 + tabs[0].offsetWidth + overflowWidth + 8 + 2) {
                  // Keep at least one icon and let the sidebar's own menu expose the rest.
                  borrow = available
                  compact = true
                }
              }
            }
          }
        }
        for (const el of headers) {
          const extend = borrow && el === side ? borrow : 0
          const reserve = borrow && el === main ? borrow + 10 : 0
          el.classList.toggle('dv-edge-extended', !!extend)
          el.style.marginLeft = extend ? `-${extend}px` : ''
          el.style.paddingRight = reserve ? `${reserve}px` : ''
          // 标签头自己也盯着:侧栏开合是补间出来的,store 变的那一帧量到的还是旧位置(实测:左栏展开后主区标签头仍带着让位)。
          if (!watched.has(el)) { watched.add(el); ro.observe(el) }
          // Dockview 在下一帧才加溢出菜单，标签头大小可能没变。
          const actions = el.querySelector('.dv-right-actions-container')
          if (actions && !watchedActions.has(actions)) {
            watchedActions.add(actions)
            mo.observe(actions, { childList: true })
          }
        }
        // 先应用相邻组之间的借位，再一起量标签头，避免逐个写入留白后强制布局。
        const placements = headers.map(el => {
          const r = el.getBoundingClientRect()
          const under = r.width > 0 && r.top < er.bottom && r.bottom > er.top && r.right > er.left && r.left < er.right
          const underLeft = leftRect && r.width > 0 && r.top < leftRect.bottom && r.bottom > leftRect.top
            && r.right > leftRect.left && r.left < leftRect.right
          // 26px 开关与首个 28px 侧栏标签留 3px，加上标签自己的 2px 内缩，图标中心距同为 32px。
          const leftInset = underLeft ? `${(leftRect.right - r.left) / zoomOf(el) + 3}px` : ''
          // 首次加 dv-under-edge 会改内边距，需要等类名生效后再量宽度。
          const width = under && el.classList.contains('dv-under-edge') ? el.offsetWidth : undefined
          return { el, r, under, width, leftInset }
        })
        for (const { el, r, under, width, leftInset } of placements) {
          el.classList.toggle('dv-under-edge', under)
          // 浮钮组左边剩下的宽度放不下这条标签头的内容(Windows 上浮钮组还带着系统按钮的让位,窄右栏只剩几十 px)
          // → 让标签落到第二行。留在一行时只让出被压住的尾部，两条标签头都有可能被同一个浮钮组压住。
          const wasStacked = el.classList.contains('dv-edge-stacked')
          let stacked = false
          const previousInset = el.style.getPropertyValue('--dv-header-edge-inset')
          if (under) {
            const extend = borrow && el === side
            const measuredWidth = width ?? el.offsetWidth
            const zoom = measuredWidth > 0 ? r.width / measuredWidth : 1
            // The compact menu has its own padding. Keep its hit target clear of the resize sash.
            const gap = el === side && el.querySelector('.wb-tab--icon') ? (compact ? 8 : 20) : 4
            const dropdown = el.querySelector<HTMLElement>('.dv-tabs-overflow-dropdown-root')
            // A transient overflow button must not keep the fully extended strip clipped.
            const overflowCredit = nativeCaption && extend && !compact ? dropdown?.offsetWidth ?? 0 : 0
            const rightInset = `${(r.right - er.left) / zoom + gap - overflowCredit}px`
            if (previousInset !== rightInset) el.style.setProperty('--dv-header-edge-inset', rightInset)
            if (canStack && !extend) {
              const need = [...el.children].reduce((w, c) => c.classList.contains('dv-void-container') ? w : w + c.scrollWidth, 0)
                + (parseFloat(getComputedStyle(el).paddingLeft) || 0) - (dropdown?.offsetWidth ?? 0)
              const available = (er.left - r.left) / zoom
              const forcedAt = Number(el.dataset.edgeForcedAt)
              // 一张标签都露不出来才强制换行。下拉随后消失时保留换行，直至多出 40px，避免两行来回跳。
              stacked = available < need + gap + 4 || (Number.isFinite(forcedAt) && available < forcedAt + 40)
              if (!stacked && !wasStacked && dropdown) {
                const tabs = el.querySelector<HTMLElement>('.dv-tabs-container')
                const firstTab = tabs?.querySelector<HTMLElement>('.dv-tab')
                if (tabs && firstTab && tabs.clientWidth < firstTab.offsetWidth) {
                  stacked = true
                  el.dataset.edgeForcedAt = String(available)
                }
              }
            }
          } else if (previousInset) el.style.removeProperty('--dv-header-edge-inset')
          if (!stacked) delete el.dataset.edgeForcedAt
          if (el.style.getPropertyValue('--dv-left-edge-inset') !== leftInset) {
            if (leftInset) el.style.setProperty('--dv-left-edge-inset', leftInset)
            else el.style.removeProperty('--dv-left-edge-inset')
          }
          if (wasStacked !== stacked) {
            el.classList.toggle('dv-edge-stacked', stacked)
            stackingChanged = true
          }
          // mac 独立窗 / Space 窗口没有 ribbon,交通灯直接落在左上角那条标签头上 → 同样按几何标出来让位(engine.css 末尾)。
          // 不按「左栏开没开」猜:没有左栏组的 Space(主页)主区标签头就在最左,而 leftVisible 照样是 true。
          // 70×28 = 交通灯占的原生区域,不随界面缩放;getBoundingClientRect 也是缩放后的读数,两边同一把尺。
          el.classList.toggle('dv-under-lights', r.width > 0 && r.left < 70 && r.top < 28)
        }
        // CSS can change a header's height without resizing the Dockview grid.
        // Move the stable content layer before it paints over the second row.
        if (stackingChanged) coordinatorRef.current?.updateOverlays()
      })
    }
    const watched = new WeakSet<Element>() // observe 同一个元素两次会重发首帧回调 → 记着,别重复挂
    const watchedActions = new WeakSet<Element>()
    const ro = new ResizeObserver(mark)
    const mo = new MutationObserver(mark)
    mark()
    ro.observe(host)
    ro.observe(edge)
    mo.observe(edge, { childList: true })
    if (leftEdge) ro.observe(leftEdge)
    viewport?.addEventListener('scroll', mark, { passive: true })
    const off = useWorkspace.subscribe(mark) // 组增删 / 侧栏开合 / 标签变化
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); viewport?.removeEventListener('scroll', mark); off() }
  }, [])
  // 小窗钮跟着宿主的 open-mini 命令走:只有桌面注册它(web 无 openMini)→ 引擎不碰 window.tangu。
  const miniCmd = useCommandStore((s) => s.commands.find((c) => c.id === 'open-mini'))
  const edgeAccessory = useEdgeAccessory((s) => s.node) // 宿主的窗口级附件(edgeAccessory.ts),排在浮钮组最前
  // 视图注册表 → Dockview components map(注册变化时重建,支持运行期注册)。
  const [version, setVersion] = useState(0)
  useEffect(() => subscribeViews(() => setVersion((v) => v + 1)), [])
  const components = useMemo(() => {
    const map: Record<string, React.FC<IDockviewPanelProps>> = {}
    for (const def of allViews()) map[def.type] = makeComponent(def)
    map['__extend'] = (props) => <NativeExtendView id={props.api.id} side={props.params.__loc} />
    const frame = makeFrameHost(new Map())
    map['__frame'] = frame // 主区统一宿主(见 makeFrameHost)
    return withComponentFallback(map, frame) // 没注册的组件名也交给它:占位 + 注册上来复活
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
  const suffixActions = useMemo(() => makeSuffixActions(), [])
  // Dockview compares themes by reference and lays out the entire grid on a change.
  const theme = useMemo(() => lclTheme(dark, soft), [dark, soft])

  // 受控拖放全局监听(捕获阶段,仅当 draggingId 存在 = 是我们发起的视图拖拽,故不干扰聊天框的文件拖入):
  //  dragover → computeDropTarget 算落点 + 画提示 + preventDefault 放行;drop → 同一结果 dropView 程序化落子;dragend → 收尾。
  //  提交走 moveTo(不受 app-region 影响);dragover/drop 命中 tab 栏需 data-dv-dragging 抑制窗拖区(onTabDragStart 已打)。
  //  收尾只认 dragend(HTML5 收尾信号:drop/取消/ESC 都 fire),drop 里也兜底清一次(源节点被 moveTo 移走时 dragend 可能不达 window)。
  useEffect(() => {
    // 提示和提交都跳过无法执行的移动。
    const dropTargetAt = (e: DragEvent): DropTarget | null => {
      const api = useWorkspace.getState().api
      const t = api ? computeDropTarget(api, e.clientX, e.clientY) : null
      return t && api && draggingId && !dropAllowed(api, draggingId, t) ? null : t
    }
    const onDragOver = (e: DragEvent): void => {
      if (!draggingId && !draggingOpen) return // 搬面板 或 落点即开,两者共用提示
      if (draggingOpen && 'open' in draggingOpen) { if (isListDrag(e)) watchClaims(e); return } // 列表条目:冒泡阶段再看(见 onListDragOver)
      // 标签拖到登记过的落区上(Human Desk):拆分那套提示让位,落点归它
      const zone = draggingId && isTabDrag(e) ? tabZoneAt(e, draggingView) : null
      setHoverZone(zone)
      if (zone) { e.preventDefault(); hideIndicator(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; return }
      const t = dropTargetAt(e)
      if (!t) { hideIndicator(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; return }
      e.preventDefault() // 有效落点才放行 drop
      if (e.dataTransfer) e.dataTransfer.dropEffect = draggingOpen ? 'copy' : 'move'
      showTarget(t)
    }
    const onDrop = (e: DragEvent): void => {
      const id = draggingId, open = draggingOpen
      if (!id && !open) return
      if (open && 'open' in open) { if (isListDrag(e)) watchClaims(e); return } // 列表条目:见 onListDrop
      e.preventDefault()
      const zone = id && isTabDrag(e) ? tabZoneAt(e, draggingView) : null
      if (zone && id && draggingView) {
        const view = draggingView
        clearDragState()
        zone.drop(view, id)
        return
      }
      const t = dropTargetAt(e)
      if (t) {
        if (open) openViewAtTarget(t, open)       // 落点即开(新视图,不搬面板)
        else if (id) useWorkspace.getState().dropView(id, t)
      }
      clearDragState()
    }
    // 列表条目(冒泡阶段):里层落区已经接了(聊天插引用 / 树里移动)或指针在可编辑区里(编辑器插文字)→ 让给它们;
    // 落点只认主区(侧栏不是开 View 的地方)。
    const listTargetAt = (e: DragEvent): DropTarget | null => {
      const el = e.target instanceof Element ? e.target : null
      if (claimed.has(e) || (el && ((el as HTMLElement).isContentEditable || el.closest('input, textarea')))) return null
      const t = dropTargetAt(e)
      return t && locOf(t.group) === 'main' ? t : null
    }
    const onListDragOver = (e: DragEvent): void => {
      if (!isListDrag(e)) return
      const t = listTargetAt(e)
      if (!t) { hideIndicator(); return }
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = e.dataTransfer.effectAllowed === 'move' ? 'move' : 'copy'
      showTarget(t)
    }
    const onListDrop = (e: DragEvent): void => {
      if (!isListDrag(e)) return
      const t = listTargetAt(e), open = draggingOpen
      clearDragState()
      if (!t || !open) return
      e.preventDefault()
      openAtMain(t, open)
    }
    // Chromium ends the native drag in the source renderer. Only an outside release goes to the desktop router.
    const onDragEnd = (e: DragEvent): void => {
      const id = draggingId, view = draggingView
      const d = getDetachApi()
      const outside = e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight
      if (id && view && d?.drop && outside && getView(view.type)) {
        const api = useWorkspace.getState().api
        const params = api?.getPanel(id)?.params
        void (d.move?.(id, view, true) ?? d.drop(view)).then((routed) => {
          if (routed && api?.getPanel(id)?.params === params) releaseLeaf(id)
        }).catch(() => {})
      }
      // 带视图的列表条目(Desk 名字胶囊)拖出窗外:开成新窗口 / 落进光标下的另一扇窗,源不关。dropEffect 不是 none =
      // 被别的程序接走了(它带着引用载荷,拖进 Finder、编辑器能被接住),那就不再开窗。窗里松手的早在 onListDrop 收尾、view 已清。
      // isListDrag:只认带着落点即开载荷的这一次 —— 源卸掉、dragend 没到留下的残留,不能被下一次无关拖拽带出窗外(Codex 评审)
      else if (!id && view && isListDrag(e) && d?.drop && outside && (e.dataTransfer?.dropEffect ?? 'none') === 'none' && getView(view.type)) {
        const spec = draggingOpen // clearDragState 马上清掉它:回调先拿在手里
        void d.drop(view).then((ok) => { if (ok && spec && 'open' in spec) spec.detached?.() }).catch(() => {})
      }
      clearDragState()
    }
    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('drop', onDrop, true)
    window.addEventListener('dragend', onDragEnd, true)
    window.addEventListener('pagehide', clearDragState)
    window.addEventListener('dragover', onListDragOver)
    window.addEventListener('drop', onListDrop)
    return () => {
      window.removeEventListener('dragover', onListDragOver)
      window.removeEventListener('drop', onListDrop)
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('dragend', onDragEnd, true)
      window.removeEventListener('pagehide', clearDragState)
      clearDragState()
    }
  }, [])

  // 工作区快捷键在捕获阶段先于视图内部键位:
  // · Ctrl/⌘+Tab(Shift 反向)只循环当前聚焦 group 的标签,不跨左右栏/底栏。
  // · ⌘/Ctrl+⌥+←/→作用于当前活动主 leaf 的前进/后退栈。
  // ⌘/Ctrl+⇧+[/] 走命令系统(nav-back/nav-forward,可重绑定),两组指向同一动作。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const delta = tabCycleDelta(e)
      if (delta) {
        const active = useWorkspace.getState().api?.activePanel
        if (cycleFocusedGroupTab(active, delta)) {
          e.preventDefault(); e.stopPropagation()
        }
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault(); e.stopPropagation()
        const api = useWorkspace.getState().api
        const id = api ? activeMainPanel(api)?.id : null
        if (!id) return
        if (e.key === 'ArrowLeft') useNav.getState().back(id); else useNav.getState().forward(id)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  useEffect(() => () => coordinatorRef.current?.dispose(), [])

  const onReady = (e: DockviewReadyEvent): void => {
    releaseDockviewPositionCache(e.api) // 放在摆布局之前:切 Space 换下来的面板才能被回收
    const ws = useWorkspace.getState()
    ws.setApi(e.api)
    const viewport = viewportRef.current!
    coordinatorRef.current?.dispose()
    const coordinator = attachLayoutCoordinator(e.api, viewport, viewport.querySelector<HTMLElement>('.wb-dockview')!)
    coordinatorRef.current = coordinator
    if (buildDefault) ws.setDefaultBuilder(buildDefault) // 供「恢复默认布局」复用
    const restored = tryRestoreLayout(e.api)
    if (!restored) {
      try {
        e.api.clear()
      } catch {
        /* ignore */
      }
      buildDefault?.()
    }
    if (IS_VIEW_WINDOW && keepMainOnly(e.api)) ws.syncPanelState() // 独立视图窗:老存档里带着的左右栏清掉(这种窗只装主区)
    // 还原的是哪个 Space 的布局,就调它的 restored 钩子;老存档没记归属 = 摆在当前 Space 上的那份
    if (restored && !IS_VIEW_WINDOW) runRestoredHook(liveLayoutOwner() ?? getActiveSpace()?.id)
    landOnMainPage() // 冷启动进的是有默认主页的 Space(主页):先看到那一页,不是上次退出时的前台
    // 布局变更:只同步侧栏可见态 + 存盘。跨组变形已由 dropView 显式写 __loc(不再位置反查 reconcile)。
    const syncLayout = (): void => {
      if (isApplyingWorkspaceLayout()) return
      // LayoutCoordinator owns the current geometry frame. Keep the lightweight undo
      // guard, then defer persistence and heavier React work until the frame settles.
      if (layoutCoordinator(e.api)?.busy) { ws.noteLayoutChange(); return }
      ws.syncPanelState()
      ws.noteLayoutChange() // 重置后第一次改布局结构 → 「撤销」作废(见 dockviewStore.noteLayoutChange)
      captureSideWidths(e.api) // 记住「可自由拖宽」侧栏(如 Coding 对话栏)被拖后的宽度 → 持久
      scheduleWorkspaceSave()
    }
    e.api.onDidLayoutChange(syncLayout)
    // 拖放全走受控自定义层(见上 useEffect + onTabDragStart);此处不再挂 Dockview 原生 onWillDrag*/onDidDrop。
    // refreshTabs:原生 tab 点击 / addPanel 自动激活 都只发 onDidActivePanelChange,不经 activateLeaf ——
    // 不刷则 mainTabs.active 失真(Amadeus 多标签页的 adopt/activate 依赖它)。refreshTabs 无变化时自 no-op。
    // followActiveTab:激活的标签滚进标签栏可见区(dockview 自带那份漏算间距、也不等标题到位,见 tabReveal.ts)。
    e.api.onDidActivePanelChange(({ panel }) => {
      if (isApplyingWorkspaceLayout()) return
      ws.setFocusedLeaf(panel)
      ws.refreshTabs()
      followActiveTab(panel?.group?.element)
    })
    const activeType = ((e.api.activePanel?.params ?? {}) as { __type?: string }).__type
    ws.setFocusedLeaf(activeType === 'chat' ? e.api.activePanel : e.api.panels.find((panel) => ((panel.params ?? {}) as { __type?: string }).__type === 'chat'))
    ws.refreshTabs() // 布局恢复/默认构建后 seed 一次初始 active 态
    coordinator.initialize()
  }

  return (
    <>
      <div className="wb-workspace-viewport" ref={viewportRef}>
        <DockviewReact
          disableAutoResizing
          defaultRenderer="always"
          className={`wb-dockview${soft ? ' wb-soft' : ''}`}
          theme={theme}
          defaultTabComponent={WbTab}
          prefixHeaderActionsComponent={PrefixActions}
          rightHeaderActionsComponent={suffixActions}
          components={components}
          disableDnd /* 关掉 Dockview 原生手势拖放:全部改走受控自定义层(WbTab draggable + 全局 dragover/drop + dropView 程序化 moveTo)。
                      * 程序化移动/分屏不受 disableDnd 影响,故落子照常;提示与落子同源 computeDropTarget → 天生一致。 */
          onReady={onReady}
        />
      </div>
      {/* Space 作用域的浮层(floatLayer.ts):盖在三栏之上、分隔条之上,切 Space 时按 id 藏。 */}
      <SpaceFloatLayer />
      {/* 浮钮在标签行之后渲染，让 Electron 的 no-drag 区能盖住标签行的 drag 区。 */}
      {!IS_VIEW_WINDOW && (
        <div className="dv-edge-actions-left" ref={leftEdgeRef}>
          <button
            className={`dv-edge-toggle dv-edge-left${leftVisible ? ' is-on' : ''}`}
            aria-pressed={leftVisible}
            title={withHotkey(t, t('lcl.edge.left'), 'toggle-left')}
            onClick={() => useWorkspace.getState().toggleSidebar('left')}
          >
            <PanelLeft size={15} />
          </button>
        </div>
      )}
      <div className="dv-edge-actions" ref={edgeRef}>
        {edgeAccessory && <div className="dv-edge-accessory">{edgeAccessory}</div>}
        <button
          type="button"
          className="dv-edge-toggle dv-edge-more"
          aria-haspopup="menu"
          aria-expanded={!!more}
          data-bottom-open={bottomVisible}
          title={t('lcl.edge.more')}
          onClick={(e) => setMore(more ? null : e.currentTarget)}
        >
          <Ellipsis size={15} />
        </button>
        {more && moreRect && createPortal(
          <MenuSurface
            className="dv-edge-menu"
            x={moreRect.right} y={moreRect.bottom + 4}
            trigger={more} returnFocus={more}
            onClose={() => { setMore(null); more.focus({ preventScroll: true }) }}
            menu={{ sections: [{ items: [
              { id: 'reset', act: 'edge-reset', label: t('lcl.edge.reset'), icon: <RotateCcwSquare size={13} />,
                run: () => useWorkspace.getState().resetLayout({ undoable: true }) },
              ...(miniCmd ? [{ id: 'mini', act: 'edge-mini', icon: <PictureInPicture2 size={13} />,
                label: t('lcl.withHotkey', { label: label(miniCmd.title), key: formatHotkey('mod+shift+m', isMacPlatform()) }),
                run: () => void miniCmd.run() }] : []),
              { id: 'bottom', act: 'edge-bottom', checked: bottomVisible, icon: <PanelBottom size={13} />,
                label: withHotkey(t, t('lcl.edge.bottom'), 'toggle-bottom'),
                run: () => useWorkspace.getState().toggleSidebar('bottom') },
            ] }] }}
          />, document.body
        )}
        {!IS_VIEW_WINDOW && (
          <button
            className={`dv-edge-toggle dv-edge-right${rightVisible ? ' is-on' : ''}`}
            aria-pressed={rightVisible}
            title={withHotkey(t, t('lcl.edge.right'), 'toggle-right')}
            onClick={() => useWorkspace.getState().toggleSidebar('right')}
          >
            <PanelRight size={15} />
          </button>
        )}
      </div>
    </>
  )
}

export { label }
