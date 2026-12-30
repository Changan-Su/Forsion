/**
 * 单列外壳:替换 desktop 的 engine/Shell(Dockview 三栏)为**单列**布局(2026-08-05 Obsidian 式改版)。
 * - 顶栏:极简 —— 左右抽屉开合钮 + 标签页切换钮(带 tab 计数) + 右上「⋯」;不再显示标题/Space 名。
 * - 主区:全屏渲染当前 active 主 leaf 的视图(getView(type).factory({leaf, params}))。
 * - 侧栏(loc:left/right):**push 连贯式**抽屉 —— 面板滑入的同时把 main 原尺寸推开(不是遮罩浮层),
 *   iOS 手感缓动;容器恒挂载(才有退场动画),内容首开后常驻(保树状态)。
 * - 左抽屉底部常驻:Space 切换条(原全局底栏移入)+ 账号卡 + 设置钮(读 ribbon 注册表,引擎不 import feature)。
 * - 「⋯」菜单:桌面 ribbon 底部功能的手机落点;账号/设置两项已迁去左抽屉底部,此处滤掉。
 *   手机(宿主画底部导航栏 × 竖屏,见 phoneNow)上它只装这一页自己的事:全局项各有去处(moreSheet.ts 的 MoreSeats),
 *   这一页没有自己的事就不画这颗钮;也不开新标签页、不画前进后退那一行(系统返回走同一份页内历史)。
 * - 系统返回(Android):MobileRoot 派发可取消的 `forsion:mobile-back`,本壳先接管 tab sheet/「⋯」的关闭。
 *   带 `detail.probe` 的那一种只是问「你接不接」:preventDefault 作答,**不许动手**(新加监听方照这个写)。
 * mobile 构建直接渲染它(MobileRoot);desktop/web 由 Shell 在 UI_MODE==='mobile' 时套「手机框」渲染。
 */
import { useAvailableViewport } from './availableViewport'
import { useFocusTrap } from './useFocusTrap'
import { isImeKeyEvent } from './ime'
import { WINDOW_SPACE_ID } from './uiMode'
import { Suspense, createElement, isValidElement, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { PanelLeft, PanelRight, X, MoreHorizontal, Plus, Zap, SlidersHorizontal } from 'lucide-react'
import { useSpaceStore, setActiveSpace, getActiveSpace, redirectOpenFromOnePage, landOnMainPage } from './spaceRegistry'
import { objectContextMenuHandler, openObjectMenu } from './objectMenu'
import { switchSpace } from './spaceTransition'
import { SpaceFloatLayer } from './SpaceFloatLayer'
import { useDotted, useRibbonStore } from './ribbonRegistry'
import { useCommandStore } from './commandRegistry'
import { accountMenuItems, allSheetItems, moreCommandGroups, moreCommandOn, moreCommandTitle, moreItems, moreRowLabel, phonePageItems, presentedCommand, type MoreCommandGroup, type MoreSeats } from './moreSheet'
import { PHONE_CHATS_SPACE, closePhonePage, openPhonePage, phoneDockCells, phonePageOfCell, phonePagesInstalled, subscribePhonePagesInstalled, usePhonePage, usePhonePagesRenderer, type PhoneDockNotices } from './phoneDock'
import { getView } from './viewRegistry'
import { label, identitySig, type RibbonItem, type SpaceIcon } from './types'
import { bindNativeSheetMark, nativeSheetPresenter, presentNativeChecklist, presentNativeMenu, type NativeMenuItem } from './nativeSheet'
import type { SheetMenuItem } from './nativeSheetMenu'
import { setNativeChromeShell, useNativeChromeInstalled, useNativeChromeSpaces, nativeChromeDrawsSpaces, nativeChromeExtras, subscribeNativeChromeExtras, type NativeChromePageAction, type NativeChromeShellLabels, type NativeChromeSpace } from './nativeChrome'
import { DOCK_CELLS, DOCK_PICKS, dockSpaceIds, setDockPicks, subscribeDockPicks } from './spaceDock'
import { followedLeft, listLevelNow, subscribePageSlide, usePageSlide, useShownLeft } from './pageSlide'
import { reducedMotion, SPRING_PAGE, springEasing } from './spring'
import { ExtendViewHost } from './ExtendViewHost'
import { presentInlineExtension } from './extendView'
import { NativeExtendView } from './nativeExtendView'
import { useWorkspace, restoreSingleColumnLayout, presentDrawerExtension, setAfterLayoutHook, setBeforeMainOpenHook, mainOpenCount, openDockedLeft } from './singleColumnStore'
import { listFirstNarrow, listFirstNow, singleColumnTabsAllowed } from './listFirst'
import { installListTrips, returnTripOrigin, endReturnTrip } from './listTrips'
import { onePageLanding } from './pinnedViews'
import { Skeleton, ViewErrorBoundary, skeletonVariantOf } from './Skeleton'
import './singleColumn.css'
import { useEngineI18n } from './i18nSeam'
import { UI_ZOOM_EVENT } from './menuAnchor'
import { ViewModeSwitch } from './viewModes'
import { ViewNavigationFallback } from './viewNavigation'
// ⚠️ 引擎 chrome 样式。移动端构建把 `Shell.tsx` 换成空壳(mobile/vite.config engineSwap),而
// `import './engine.css'` 原本挂在 Shell 上 —— 外壳一换,`.cmd-overlay/.cmd-panel` 这套命令浮层
// 样式在移动端就整个没了(CommandPalette 与 Amadeus 的 QuickSwitcher/TemplatePicker 三家共用)。
// 缺了它浮层不是不显示,而是**落进普通文档流**:没有 position:fixed / z-index,盖不住单列壳。
// 直接借整份而不是抽 .cmd-* 出来:engine.css 通篇是类选择器(.rb-/.dv-/.wb-/.cmd-),无 :root/html/body
// 全局规则,单列壳的 .mb-* 与之零交集 —— 不匹配的规则是惰性的,抽文件反而要动别的会话正在改的 engine.css。
import './engine.css'

/** 下滑收起浮动 chrome(顶部胶囊 + 编辑器底部悬浮条)、上滑立刻召回 —— 扩大阅读区,同时保证入口能快速找回。
 *  ⚠️ scroll 事件**不冒泡**,但捕获阶段照样经过祖先。所以一个挂在 .mb-main 上的捕获监听就吃下了全部子
 *  视图的滚动 —— 每个视图的滚动器都不一样(.t2-stream / .amx-editor / .newtab / 各种列表),逐视图接线
 *  既漏又要改二十几个文件。返回 true = 该收起;位移全在 CSS 的 [data-chrome='off'] 里。 */
function useChromeAutoHide(ref: React.RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [off, setOff] = useState(false)
  // 换视图 / 开抽屉 → 无条件召回:换了页面 chrome 还藏着,用户会以为按钮没了。
  const activeId = useWorkspace((s) => s.activeMainId)
  const anyDrawer = useWorkspace((s) => s.leftVisible || s.rightVisible)
  useEffect(() => { setOff(false) }, [activeId, anyDrawer, enabled])
  useEffect(() => {
    const root = ref.current
    if (!root || !enabled) return
    let src: HTMLElement | null = null
    let last = 0
    let acc = 0
    const onScroll = (e: Event): void => {
      const el = e.target as HTMLElement | null
      if (!el || !(el instanceof HTMLElement)) return
      // 换了滚动器(切视图/切面板/抽屉里的列表)→ 这一帧的 delta 是跨元素的垃圾值,只重置基线不判方向。
      if (el !== src) { src = el; last = el.scrollTop; acc = 0; return }
      const top = el.scrollTop
      const dy = top - last
      last = top
      if (Math.abs(dy) < 2) return // 惯性尾巴 / 亚像素抖动
      if (top < 56) { acc = 0; setOff(false); return } // 顶部一段恒显示
      acc = dy > 0 === acc > 0 ? acc + dy : dy // 同向累积,换向清零(免得惯性回弹来回抽搐)
      if (acc > 44) {
        // 正在打字不收:编辑器底栏是此刻唯一的操作入口,收了等于把工具抽走。键盘弹出本身也会让页面滚。
        const a = document.activeElement as HTMLElement | null
        if (a && (a.isContentEditable || /^(input|textarea)$/i.test(a.tagName))) return
        setOff(true)
      } else if (acc < -28) setOff(false)
    }
    // 一落焦到可编辑处就召回:收起态下点正文 → 键盘弹出,而工具条还被 translate 推在屏外,
    // 用户就得先滚回顶才拿得到「+」。focusin 会冒泡(focus 不会),挂根上一处即可。
    const onFocusIn = (ev: Event): void => {
      const t = ev.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(input|textarea)$/i.test(t.tagName))) { acc = 0; setOff(false) }
    }
    root.addEventListener('scroll', onScroll, true)
    root.addEventListener('focusin', onFocusIn)
    return () => {
      root.removeEventListener('scroll', onScroll, true)
      root.removeEventListener('focusin', onFocusIn)
    }
  }, [ref, enabled])
  return off
}

/** 主区那一格的视图晚一拍挂:只在它出生时人正停在两级导航的列表层上(主区整屏在屏外)才这样。
 *
 *  2026-10-13 用户实报「有点迟钝」,实测(降速 4 倍)底栏点 Tangu 要先卡 0.5~1.3 秒才开始切 —— 卡的是把列表后面那张
 *  看不见的对话页整个装一遍(渲染消息、代码高亮、排版),装完才轮到列表上屏。这里把顺序倒过来:列表先上屏,这一格
 *  随后作为一次可打断的后台渲染挂上(startTransition:分片做,人点了东西它让路)。人等不及先点了条目,主区带着空页
 *  先滑进来,内容挂好即现。
 *  ⚠️ 只管「出生在列表层」的那一次:不在列表层出生(主页、日历、宽屏、冷启动直接进主区)照旧同步挂;挂上之后一直留着。
 *  ⚠️ 「在不在列表层」只在出生时读一次、不订阅:订阅的话每次进出主区这一格连同整个视图都要重渲一遍。
 *  视图仍然不等人操作就会挂上(只是晚几百毫秒),所以靠主区视图起作用的东西(插件在主区里初始化的状态)不受影响。 */
function LateMount({ children }: { children: () => ReactNode }) {
  const [on, setOn] = useState(() => !(useWorkspace.getState().leftVisible && listFirstNow()))
  useEffect(() => { if (!on) startTransition(() => setOn(true)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return on ? children() : null
}

export function LeafHost({ extendable = true }: { extendable?: boolean } = {}) {
  const spaceId = useSpaceStore(s => s.activeSpaceId)
  // 订阅 active 的 id、type、以及 **params 的对象身份**。标题变化仍不重渲染宿主——视图渲染期
  // 调 leaf.setTitle 会触发宿主重渲染→再调 setTitle→无限循环(React #185)。
  // params 必须订阅:主区「就地导航」在同 id 同 type 时只换 params(amadeus-editor 换 notePath、
  // wsfile 换 path)——此前不订阅,LeafHost 不重渲、视图永远收不到新参数,移动端表现为
  // 「点了列表行没反应/编辑器还是旧笔记」(2026-08-05 用户实报,探针 note-open.e2e 复现)。
  // 不会回循环:setParams 有逐键相等守卫(没真变不 set),setTitle 不碰 params。
  const activeId = useWorkspace((s) => s.activeMainId)
  const activeType = useWorkspace((s) => s.mainLeaves.find((r) => r.id === s.activeMainId)?.type)
  const activeParams = useWorkspace((s) => s.mainLeaves.find((r) => r.id === s.activeMainId)?.params)
  // 手机上不画前进后退那一行:系统返回 / 胶囊上的返回键走的是同一份页内历史(mobile 的 planBack → useNav)。
  // 平板横屏、抽屉形态照旧(那里返回键先收左栏,够不着页内历史)。
  const drawsSpaces = useNativeChromeSpaces()
  const wideMode = useWorkspace((s) => s.wideMode)
  const navRow = !(drawsSpaces && !wideMode)
  if (!activeId || !activeType) return null
  const active = useWorkspace.getState().getActiveLeaf()
  const def = active ? getView(active.type) : null
  if (!active || !def) return null
  // 面板级兜底(与 desktop WorkspaceHost 同款):懒视图挂起 → 骨架屏;失败 → 本视图错误面可重试。
  // key 仍只含 id:type —— params 变化是「同面板换参数」(桌面 dockview 同语义),重渲不重挂,
  // 否则换一篇笔记就整棵编辑器树重建,滚动/光标/未存草稿全丢。
  return (
    // data-view:主区视图默认给浮动胶囊顶栏让出一条 --mb-top 的空位(见 singleColumn.css);
    // 自己想让内容从胶囊底下滚过去的视图(如 amadeus-editor)按 type 单独退订。
    // data-navrow:顶上有前进后退那一行(手机上没有)—— 给它让位的样式认这个属性(base.css 的主页 / 对话两条)。
    <div className="mb-view" data-view={active.type} data-navrow={navRow ? '' : undefined} key={`${spaceId}:${active.id}:${active.type}`}>
      {navRow && <ViewNavigationFallback leafId={active.id} />}
      <ViewErrorBoundary type={active.type}>
        <Suspense fallback={<Skeleton variant={skeletonVariantOf(active.type)} />}>
          <LateMount>
            {() => (extendable ? <ExtendViewHost present={presentDrawerExtension} ownerKey={identitySig(activeParams ?? active.params)}>
              {(extendView) => def.factory({ leaf: active, params: activeParams ?? active.params, extendView })}
            </ExtendViewHost> : def.factory({ leaf: active, params: activeParams ?? active.params }))}
          </LateMount>
        </Suspense>
      </ViewErrorBoundary>
    </div>
  )
}

/** 左抽屉底部常驻区(Space 切换条 + 账号 + 设置)有没有内容 —— 与 DrawerFoot 自己的早退条件同源。
 *  ⚠️ 它是移动端**唯一**的切 Space / 账号 / 设置入口(「⋯」菜单刻意滤掉了后两项),所以「左抽屉可不可达」
 *  不能只看侧栏视图:进了没有左栏配方的 Space(内置「发布」,或 layout.left 为空的用户 Space)后
 *  leftLeaves 与 sidebarDefaults.left 双双为空 → 左胶囊塌成幽灵、抽屉拿不到 .open,连切回别的 Space
 *  的路一起断掉,且 saveCurrent 把空布局存了回去 = 重启也出不来(2026-08-25 用户实报,2.8.1 可复现)。 */
const footAliveOf = (spaceCount: number, items: { id: string; mobileFoot?: boolean }[]): boolean =>
  spaceCount > 1 || items.some((i) => i.id === 'rb-account' || i.id === 'rb-settings' || i.mobileFoot)
function useFootAlive(): boolean {
  return footAliveOf(useSpaceStore((s) => s.spaces.length), useRibbonStore((s) => s.items))
}
const footAliveNow = (): boolean => footAliveOf(useSpaceStore.getState().spaces.length, useRibbonStore.getState().items)

/** 进出主区的滑动(--mb-dur = 0.34s)走完之后再过一点:不急的善后(告诉读屏哪块收起了)排到这之后,不压在动画上。 */
const PARK_SETTLE_MS = 450
/** 读屏(触摸浏览:TalkBack 这类)开没开。宿主写在 `<html data-reader>` 上(Android:原生外壳随 `layout` 报上来,
 *  见 mobile/src/nativeChrome.ts `applyChromeLayout`);没有宿主报的地方(浏览器、iOS 网页)恒为没开。 */
const readerOn = (): boolean => document.documentElement.hasAttribute('data-reader')
/** 并排左栏(宽屏 docked)右缘离壳(.mb-shell)左缘多少 dp,没有并排左栏 = 0。随原生顶栏状态推出去(`leftInset`):Android 外壳把
 *  标题胶囊摆在它右边,左栏顶上就不必给胶囊让位(2026-10-20 方案 A2)。视口 px = 屏幕 dp(WebView 自己不缩放,
 *  body 的 zoom 已在 getBoundingClientRect 里)。量到壳的左缘而不是页面左缘:Android 的壳就在页面左缘(竖条在 WebView 外),
 *  浏览器的竖条画在页面里、壳整个右移(mobile/src/browserChrome.tsx)—— 那一移只挪位置不改尺寸,ResizeObserver 不报,
 *  按页面左缘量会留着移之前的值。两个宿主都是「竖条 + leftInset」摆胶囊。 */
let sideInset = 0
const sideInsetSubs = new Set<() => void>()
const setSideInset = (v: number): void => { if (v !== sideInset) { sideInset = v; sideInsetSubs.forEach((fn) => fn()) } }
const subscribeSideInset = (fn: () => void): (() => void) => { sideInsetSubs.add(fn); return () => { sideInsetSubs.delete(fn) } }
const watchReader = (fn: () => void): (() => void) => {
  const mo = new MutationObserver(fn)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reader'] })
  return () => mo.disconnect()
}

function Drawer({ side, docked, showFoot, page }: { side: 'left' | 'right'; docked?: boolean; showFoot?: boolean; page?: boolean }) {
  const { t } = useEngineI18n()
  const shownLeft = useShownLeft()
  const rightOpen = useWorkspace((s) => s.rightVisible)
  const visible = side === 'left' ? shownLeft : rightOpen
  const footAlive = useFootAlive() // 无条件调用:hooks 不能进条件分支
  const nativeSpaces = useNativeChromeSpaces()
  // 原生宿主自己画底部导航栏时(Android)整排都不画:切 Space 走底栏,账号是顶栏右侧的头像(宿主画,
  // 见 mobile/src/nativeChrome.ts),设置与 mobileFoot 项进头像菜单(见 accountMenuRows)。
  const withFoot = side === 'left' && !!showFoot && footAlive && !nativeSpaces
  // 只订阅稳定量:该侧 leaf 的 id 签名(增删触发)+ active id(切换触发)。**不**订阅 title,
  // 否则视图渲染期调 leaf.setTitle → 宿主重渲染 → 再 setTitle 的无限循环(React #185)。
  const leavesSig = useWorkspace((s) => (side === 'left' ? s.leftLeaves : s.rightLeaves).map((r) => r.id).join(','))
  const activeId = useWorkspace((s) => (side === 'left' ? s.leftActiveId : s.rightActiveId))
  void leavesSig; void activeId // 仅用于订阅触发重渲染;真身走 getState() 读
  // push 形态容器**恒挂载**(mount 即 open 就没有滑入过渡了);内容首开才挂、之后常驻(保树状态+退场动画)。
  const [warm, setWarm] = useState(visible)
  if (visible && !warm) setWarm(true)
  // 两级导航的列表面板收起(= 人在主区)时照样渲染着:样式上不翻 visibility / pointer-events(都会继承,翻一次整个列表重算
  // 一遍样式,见 singleColumn.css 末尾)。它们原来管的三件事改由这里和那条样式分担:读屏跳过它(aria-hidden,开着读屏才挂)、
  // 键盘焦点不留在也不落进它里面(点条目的那一下焦点就在条目上)、滑出途中不吃点按(样式里的 ::after)。
  // 外接键盘按 Tab 会走进这些看不见的条目:焦点第一次落进来时才挂 inert,之后 Tab 直接跳过整块。不一上来就挂,
  // 是因为 inert 和那两个属性一样会让整棵子树重算一遍样式 —— 这笔只让真在用键盘走焦点的人付,只用触屏的人从不付。
  const panelRef = useRef<HTMLElement>(null)
  const parked = !!page && !visible
  useEffect(() => {
    const el = panelRef.current
    if (!parked || !el) return
    const drop = (): void => { const a = document.activeElement; if (a instanceof HTMLElement && el.contains(a)) a.blur() }
    const onFocusIn = (): void => { drop(); el.inert = true }
    drop()
    el.addEventListener('focusin', onFocusIn)
    return () => { el.removeEventListener('focusin', onFocusIn); el.inert = false }
  }, [parked])
  // aria-hidden 只在开着读屏时挂,而且滑完再挂 / 摘,所以不写在 JSX 里(那样它和 .open 是同一次提交)。
  // 挂 / 摘它,在开着无障碍服务的手机上(读屏、自动点击 / 跳过广告、密码填充都算)要把这块的无障碍树整个重建一遍 ——
  // 60 条会话 ≈ 1400 个节点。2026-10-13 追踪(降速 4 倍):落在滑动头一帧里时合成提交从个位数变成 110~160 ms;
  // 挪到滑完之后,返回那个方向还是有一笔 ~137 ms 压在滑动前后。提交期间两条线程都停着,动画的钟照走 = 开头被吃掉一截。
  // 需要这个标记的只有读屏(它按顺序把屏上的东西一个个念过去,会念进这块看不见的列表),所以只在读屏开着时付这笔。
  // ponytail: 只认触摸浏览。开关控制 / 语音控制这类不走触摸浏览的辅助服务看得到这块收起的列表(点按被 ::after 挡着、
  //           焦点落进来就 inert);真有人报,就让宿主把那类服务也算进 data-reader。
  // 仪器:mobile `MODE=trace npm run emu:perf` 每段末尾的「slide … commits」那一行(应该是 none 或个位数)。
  const reader = useSyncExternalStore(watchReader, readerOn)
  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    if (!page || !reader) { el.removeAttribute('aria-hidden'); return }
    const timer = window.setTimeout(() => { if (parked) el.setAttribute('aria-hidden', 'true'); else el.removeAttribute('aria-hidden') }, PARK_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [parked, page, reader])
  const leaves = side === 'left' ? useWorkspace.getState().leftLeaves : useWorkspace.getState().rightLeaves
  // 列表层只画头一个左栏视图的 Space(SpaceDefinition.soleList):不看激活的是哪一个,也不留切换下拉。头一个按 Space
  // 声明的类型认(桶里的先后是打开的先后,别处存下的布局未必还是声明的顺序),认不出就取桶里第一个。只换画谁,不动 store。
  const sole = !!page && side === 'left' && !!getActiveSpace()?.soleList
  const lead = sole ? leaves.find((r) => r.type === getActiveSpace()?.sidebarDefaults.left[0]?.type) ?? leaves[0] : undefined
  const active = lead ? useWorkspace.getState().leafById(lead.id) : useWorkspace.getState().getActiveSideLeaf(side)
  const def = active ? getView(active.type) : null
  const close = () => useWorkspace.getState().toggleSidebar(side)
  // 「这个抽屉有没有东西可给」:侧栏视图,或(仅左)底部常驻区。见 footAliveOf 上方的注释。
  const alive = leaves.length > 0 || withFoot
  const docking = !!docked && visible && alive
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!docking || !el) return
    const measure = () => setSideInset(Math.round(el.getBoundingClientRect().width))
    const ro = new ResizeObserver(measure)
    measure()
    ro.observe(el)
    return () => { ro.disconnect(); setSideInset(0) }
  }, [docking])
  const inner = !alive ? null : (
    <>
      {/* page = 两级导航的列表层(见 listFirstNow):标题已在原生顶栏上,这里只在该侧有多个视图时留下切换下拉
          (只画头一个的 Space 不留,见上面的 sole);也没有「关闭」—— 这一层是 Space 的首页,往下走靠点条目。 */}
      {!(page && (sole || leaves.length <= 1)) && <div className="mb-drawer-bar">
        {/* 该侧多个视图 → 下拉切换(原生 select,真机走系统选择器);单个则显示标题。 */}
        {leaves.length > 1 ? (
          <select
            className="mb-drawer-select"
            value={active?.id ?? ''}
            onChange={(e) => useWorkspace.getState().activateLeaf(e.target.value)}
          >
            {leaves.map((r) => {
              const d = getView(r.type)
              return <option key={r.id} value={r.id}>{r.type === '__extend' ? r.title : d ? label(d.displayName) : r.type}</option>
            })}
          </select>
        ) : (
          <div className="mb-drawer-title">{active?.type === '__extend' ? leaves.find((r) => r.id === active.id)?.title : def ? label(def.displayName) : ''}</div>
        )}
        {!page && <button className="mb-icon-btn" onClick={close} aria-label={t('lcl.mobile.closePanel')}><X size={20} /></button>}
      </div>}
      <div className="mb-drawer-body">
        {active?.type === '__extend' ? <NativeExtendView id={active.id} side={side} /> : def && active ? (
          <div className="mb-view" key={`${active.id}:${active.type}`}>
            <ViewErrorBoundary type={active.type}>
              <Suspense fallback={<Skeleton variant="list" />}>
                {/* 与桌面侧栏同一契约:临时 View 盖住本视图 + 返回。.mb-view 自己不滚,盖层住在里面即可。 */}
                <ExtendViewHost present={presentInlineExtension} ownerKey={identitySig(active.params)}>
                  {(extendView) => def.factory({ leaf: active, params: active.params, extendView })}
                </ExtendViewHost>
              </Suspense>
            </ViewErrorBoundary>
          </div>
        ) : null}
      </div>
      {/* 左栏底部常驻:Space 切换 + 账号卡 + 设置(用户拍板 2026-08-05;docked 宽屏形态同样带)。
          mini 变体不带(顶部 MiniRibbon 已是 Space 入口,mini 契约=无底部 Space 栏)。 */}
      {withFoot && <DrawerFoot />}
    </>
  )
  return (
    // Keep the same panel and scroll container when it changes between a drawer and a docked column.
    <aside ref={panelRef} hidden={!!docked && !docking} className={docked ? 'mb-sidecol' : `mb-drawer mb-drawer--${side}${visible && alive ? ' open' : ''}`}>
      {warm ? inner : null}
    </aside>
  )
}

/** 左右抽屉的**跟手**拖拽(2026-08-20 用户实报「左右面板不跟手、没有中间态」)。
 *
 *  改之前是三处各管一段的 fling 判定 —— main 上横滑呼出 / 抽屉内反向滑关 / dim 上滑关 ——
 *  三处都只看 touchstart→touchend 的净位移,中间一帧位移都不产生:面板要么在这头要么在那头。
 *  它们本来就是同一件事的三个入口,合成一个挂在 `.mb-body` 上的控制器才可能有中间态。
 *  touchmove 逐帧把进度 p(0=关 1=全开的**比例**)写成面板 / 主区 / 遮罩三个元素自己的内联
 *  transform / opacity,松手按位置 + 甩动速度吸附。
 *
 *  ⚠️ 进度**不许**写成 `.mb-body` 上的自定义属性(2026-10-11 之前是 `--mb-p`):自定义属性会继承,
 *     每写一次整棵子树(一段长对话 ≈ 4800 个元素)的样式全部重算 —— 实测每帧 15ms(这台 Mac)/
 *     降速 4 倍后拖动只剩 9 帧每秒。内联 transform 只重算被写的那个元素。仪器:mobile `npm run emu:perf`。
 *  ⚠️ 用比例不用像素:`.mb-drawer-body` 上挂着 `zoom: 1.15`,像素在视口坐标与局部坐标里对不上
 *     (栽过一次,见 desktop 的 zoomOf 补偿);比例是两个视口量相除,天生免疫。位移因此写成元素自身
 *     宽度的百分比(面板)或 `var(--mb-panelw)` 的倍数(主区),不拿量出来的像素去乘。
 *  ⚠️ 必须原生 addEventListener + `passive: false`:React 在根上是被动注册 touchmove 的,
 *     它的 onTouchMove 里 preventDefault() 不生效,横滑会被浏览器同时当成滚动。
 *  ⚠️ 方向锁定判在第一次 preventDefault **之前**:纵向滚动一帧都不能被影响。
 *  ⚠️ 松手顺序:`flushSync` 里先 toggleSidebar(React 当场把 .open/.push-* 打上),**下一帧**才摘
 *     data-drag。同帧摘 = 面板先跳回未拖前的位置再动画(经典 snap-back);flushSync 是为了让
 *     「React 已提交」这件事确定发生在 rAF 之前 —— 本控制器是原生监听,普通更新不保证这个先后。
 *     中间这一帧内联样式仍在(它压过 .open 与 push 那几条),所以看到的仍是手指停下的位置;
 *     摘 data-drag 的同时清掉内联样式,过渡从 .open 那条恢复,从当前位置接着补间。
 *
 *  系统返回手势也借这一套(`drawerPreview`,2026-10-13 用户实报「不跟手」):从屏幕边缘起手的返回归系统,页面只收到一个
 *  touchcancel,手指滑的过程里什么都不动,松手才跳。Android 14 起系统把手势走到哪告诉 App —— 宿主(mobile 的
 *  nativeBack)转给这里,画成和页内横滑同一个中间态。系统不报进度的版本没有 begin / move,松手那一下照旧走过渡动画。
 */
/** 系统返回手势的中间态:宿主先问清这一下返回会动哪一侧(`begin`),再逐帧报走了多远(`move`,0→1),最后 `end`。 */
export const drawerPreview = {
  /** 开始预览把 `side` 那一侧拉开 / 收起(看它现在开没开)。拿不到面板(宽屏并排、该侧没内容)或页内正在拖 → false,这一下不预览。 */
  begin: (side: 'left' | 'right'): boolean => previewImpl?.begin(side) ?? false,
  move: (t: number): void => previewImpl?.move(t),
  /** `commit` = 这一下返回成了(按预览的方向落定),否则弹回去。返回值:是不是由预览接下了这一下
   *  (没在预览,或预览期间这一侧已经被别的东西开 / 收过 → false,调用方照现在的状态自己做这一下返回)。 */
  end: (commit: boolean): boolean => previewImpl?.end(commit) ?? false,
}
let previewImpl: { begin(side: 'left' | 'right'): boolean; move(t: number): void; end(commit: boolean): boolean } | null = null

/** 导出只为单测(drawerPreview.test.ts 拿一个最小的 .mb-body 挂它);别处用 SingleColumnHost。 */
export function useDrawerDrag(
  bodyRef: RefObject<HTMLDivElement | null>,
  wide: boolean,
  hasLeft: boolean,
  hasRight: boolean,
  leftDocked = wide,
): void {
  const envRef = useRef({ hasLeft, hasRight })
  envRef.current = { hasLeft, hasRight }
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const LOCK = 10 // 方向锁定阈值(px)
    const FLING = 0.5 // px/ms:超过这个速度按甩动方向吸附,不看拖过没拖过一半
    type Drag = {
      x0: number; y0: number
      /** 起手点合不合格:白板/PDF/横向可滚动区里横滑是人家的手势,只让屏幕边缘起手抢 */
      ok: boolean
      side: 'left' | 'right' | null
      opening: boolean
      w: number
      /** 当前进度(0=关 1=全开)与被拖的三个元素;主区只在窄屏被推(宽屏右抽屉不推 main)。 */
      p: number
      panel: HTMLElement | null; main: HTMLElement | null; dim: HTMLElement | null
      /** 两级导航的整屏列表:主区平移自身整宽,且往回拖时不压暗(两页平级)。 */
      nav: boolean
      lastX: number; lastT: number; vx: number
      /** 最近 ~80ms 的 [时刻, clientX]:松手速度取这一段的平均(只看最后一次移动太抖,甩得够快也可能被判成没甩)。 */
      trail: Array<[number, number]>
      /** 进度速度(每毫秒,+ = 朝「开」):系统返回的预览只报进度,松手时的弹簧从这里取初速。 */
      vp: number
    }
    let d: Drag | null = null
    const clamp = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n)
    let painted: HTMLElement[] = []
    let clearAt = 0
    const clearDrag = (): void => {
      if (clearAt) { cancelAnimationFrame(clearAt); clearAt = 0 }
      body.removeAttribute('data-drag')
      for (const el of painted) { el.style.transform = ''; el.style.opacity = '' }
      painted = []
    }
    /** 松手后接着走的那一段不用固定 0.34s 的曲线,用一条带着手指速度的弹簧(2026-10-14 用户:「都是线性动画,
     *  要原生那种灵动感」—— 甩得快,它就接着快;慢慢放,它也不拖一条长尾)。做法:在三个元素上写一条内联 transition
     *  (压过 data-drag 的 none 与样式表里的那条),下一帧摘内联位移时过渡就按它走;走完摘掉,之后的开合照旧走样式表。
     *  `vp` = 松手时的进度速度(每毫秒,+ = 朝「开」)。不支持 linear() 的旧 WebView:沿用原曲线,时长按剩下的路程缩短。 */
    let springing: HTMLElement[] = []
    let springTimer = 0
    const unspring = (): void => {
      if (springTimer) { clearTimeout(springTimer); springTimer = 0 }
      for (const el of springing) el.style.transition = ''
      springing = []
    }
    const release = (dr: Drag, vp: number): void => {
      unspring()
      const ws = useWorkspace.getState()
      const target = (dr.side === 'left' ? ws.leftVisible : ws.rightVisible) ? 1 : 0
      const span = target - dr.p
      if (Math.abs(span) < 0.002) return
      const phone = !!body.closest('[data-mobile-root]')
      const spring = springEasing((vp * 1000) / span, phone ? { ...SPRING_PAGE, response: 0.32 } : SPRING_PAGE, { clamp: true })
      const ms = reducedMotion() ? 0 : spring?.ms ?? Math.round((phone ? 260 : 340) * Math.max(0.35, Math.abs(span)))
      const ease = spring?.easing ?? 'var(--mb-ease)'
      for (const el of painted) {
        const own = el === dr.dim ? `opacity ${ms}ms ${ease}` : `transform ${ms}ms ${ease}`
        el.style.transition = el === dr.panel ? `${own}, visibility 0s linear ${ms}ms` : own
      }
      springing = [...painted]
      springTimer = window.setTimeout(unspring, ms + 80)
    }
    /** 松手后的清理排到下一帧(见上面「松手顺序」)。⚠️ 排着的这一帧在下一次起手时必须取消(clearDrag 里):主线程一卡,
     *  一帧能有几百毫秒,够人再按一次返回 —— 不取消的话它会把**新这一次**的 painted / data-drag 清掉,之后画上去的
     *  transform 就没人收了,主区停在半路(Codex 评审,2026-10-13)。 */
    const clearNextFrame = (): void => {
      if (clearAt) cancelAnimationFrame(clearAt)
      clearAt = requestAnimationFrame(() => { clearAt = 0; clearDrag() })
    }
    /** 把进度画到三个元素上。与 singleColumn.css 里 .open / .push-* / .on 的终态是同一组算式的 p=0 / p=1。 */
    const paint = (dr: Drag): void => {
      const left = dr.side === 'left'
      const pct = (n: number): string => `${(n * 100).toFixed(2)}%`
      if (dr.panel) dr.panel.style.transform = `translateX(${pct(left ? dr.p - 1 : 1 - dr.p)})`
      if (dr.main) dr.main.style.transform = dr.nav && left ? `translateX(${pct(dr.p)})` : `translateX(calc(${(left ? dr.p : -dr.p).toFixed(4)} * var(--mb-panelw)))`
      if (dr.dim) dr.dim.style.opacity = dr.nav && left ? '0' : dr.p.toFixed(4)
    }

    /** 认下被拖的三个元素并进入拖拽态(`dr.side` 已定)。面板没挂上 → false。 */
    const arm = (dr: Drag): boolean => {
      const panel = body.querySelector<HTMLElement>(`.mb-drawer--${dr.side}`)
      dr.w = panel?.getBoundingClientRect().width ?? 0
      if (!dr.w) return false
      clearDrag() // 上一次松手留给下一帧清的内联样式:现在就清,别和这一次的叠在一起
      unspring() // 上一次松手的弹簧还在走:它的内联 transition 会压过 data-drag 的 none,让手指拖着一条过渡
      dr.panel = panel
      dr.main = wide ? null : body.querySelector<HTMLElement>(':scope > .mb-main')
      dr.dim = body.querySelector<HTMLElement>(':scope > .mb-push-dim')
      dr.nav = !!body.closest('.mb-shell')?.hasAttribute('data-list-first')
      painted = [dr.panel, dr.main, dr.dim].filter((el): el is HTMLElement => !!el)
      body.dataset.drag = dr.side as string
      return true
    }

    // An interrupted page drag never commits navigation. System Back owns its own preview.
    const cancelTouch = (): void => {
      const cur = d
      d = null
      if (!cur?.side) return
      release(cur, 0)
      clearDrag()
    }
    // A second finger can land on an overlay outside the drawer subtree.
    const checkTouches = (e: TouchEvent): void => { if (d && e.touches.length > 1) cancelTouch() }
    const onStart = (e: TouchEvent): void => {
      cancelTouch()
      if (sys) return
      const t = e.touches[0]
      if (!t || e.touches.length > 1) return
      const target = e.target as HTMLElement | null
      // 白板 / PDF / **画布**:整面都是「单指拖 = 平移」的手势面,横滑归它们。画布必须排掉
      // `.amx-stage-off`(文档模式那份 `display: contents` 的空壳仍在 DOM 里,认它 = 普通笔记也
      // 划不出抽屉)。屏幕边缘 24px 起手仍抢得回来,见下面的 edgeStart。
      // 列表的一行(.pl-swipe)也是:左滑出操作是它自己的手势(10-14 起它不再是横向滚动器,下面那条认不出它)。
      let exempt = !!target?.closest?.('.amx-draw, .pdfa-container, .amx-stage:not(.amx-stage-off), .pl-swipe, .ims-stage, .creation-markup')
      if (!exempt) {
        for (let el = target; el && el !== body; el = el.parentElement) {
          const cs = getComputedStyle(el)
          if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) { exempt = true; break }
        }
      }
      const EDGE = 24
      // 白板拿着画图工具时,贴边起笔也是在画(字常常从屏幕左缘写起):整面归画布。选择 / 抓手工具下照旧能从边缘拖出抽屉。
      const drawing = !!target?.closest?.('.amx-boardhost[data-draws]')
      const edgeStart = !drawing && (t.clientX < EDGE || t.clientX > window.innerWidth - EDGE)
      d = { x0: t.clientX, y0: t.clientY, ok: !exempt || edgeStart, side: null, opening: false, w: 0, p: 0, panel: null, main: null, dim: null, nav: false, lastX: t.clientX, lastT: e.timeStamp, vx: 0, vp: 0, trail: [[e.timeStamp, t.clientX]] }
    }

    const onMove = (e: TouchEvent): void => {
      if (!d || sys) return
      if (e.touches.length !== 1) return cancelTouch()
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - d.x0
      const dy = t.clientY - d.y0
      if (!d.side) {
        if (Math.abs(dx) < LOCK) return
        if (Math.abs(dx) < Math.abs(dy) || !d.ok) { d = null; return } // 纵向 / 豁免区:整段让出去
        const ws = useWorkspace.getState()
        const env = envRef.current
        // 开着的那侧优先接管(窄屏一次只开一侧;宽屏左栏是并排常驻的 sidecol,不参与拖拽)。
        // 两级导航的列表层不认「左滑收起」:那等于横着蹭一下列表就被送进主区(进主区只靠点条目)。
        if (ws.rightVisible && dx > 0) { d.side = 'right'; d.opening = false }
        else if (ws.leftVisible && !leftDocked && dx < 0 && !listFirstNow()) { d.side = 'left'; d.opening = false }
        else if (ws.leftVisible || ws.rightVisible) { d = null; return }
        // 从主页「继续」点进来的这一页:返回是回主页,不是这个 Space 的列表 —— 不跟手拖出列表(系统返回手势照旧,见 listTrips)。
        else if (dx > 0 && env.hasLeft && !leftDocked && !returnTripOrigin()) { d.side = 'left'; d.opening = true }
        else if (dx < 0 && env.hasRight) { d.side = 'right'; d.opening = true }
        else { d = null; return }
        if (!arm(d)) { d = null; return } // 面板还没挂上(该侧没有内容)→ 不拖
      }
      // 事件自己的时刻(不是处理器跑到的时刻):主线程晚一拍处理,速度和「停住了没有」都不该跟着变
      const now = e.timeStamp
      d.trail.push([now, t.clientX])
      while (d.trail.length > 2 && now - d.trail[0][0] > 80) d.trail.shift()
      const [t0, x0] = d.trail[0]
      if (now > t0) d.vx = (t.clientX - x0) / (now - t0)
      d.lastX = t.clientX
      d.lastT = now
      const sign = d.side === 'left' ? 1 : -1
      d.p = clamp((d.opening ? 0 : 1) + (sign * dx) / d.w)
      paint(d)
      e.preventDefault()
    }

    const onEnd = (e: TouchEvent): void => {
      if (e.touches.length) return cancelTouch()
      const cur = d
      d = null
      if (!cur || !cur.side) return
      const sign = cur.side === 'left' ? 1 : -1
      // WebView may coalesce the last moves. Only finish an already locked gesture.
      const end = e.changedTouches[0]
      const p = end ? clamp((cur.opening ? 0 : 1) + sign * (end.clientX - cur.x0) / cur.w) : cur.p
      // 正 = 朝「开」的方向甩;手指停住再抬起不算甩(vx 是最后一次移动时的速度)
      const v = e.timeStamp - cur.lastT > 100 ? 0 : sign * cur.vx
      const wantOpen = v > FLING ? true : v < -FLING ? false : p > 0.5
      const ws = useWorkspace.getState()
      const isOpen = cur.side === 'left' ? ws.leftVisible : ws.rightVisible
      // finally:开合会同步跑 workspace 的订阅(插件的返回回调也在里面),哪个抛了错,这一下的收尾也得做完 ——
      // 不然 data-drag 和内联位移留在 .mb-body 上,之后返回、切 Space 都挪不动它,只能重开 App(见 drawerPreview.end)
      try { if (wantOpen !== isOpen) flushSync(() => ws.toggleSidebar(cur.side as 'left' | 'right')) } finally {
        release(cur, v / cur.w)
        clearNextFrame()
      }
    }

    // 系统返回手势的预览(见上面 drawerPreview):同一个 paint / 同一个松手顺序,只是进度由宿主报。
    let sys: Drag | null = null
    const mine = previewImpl = {
      begin(side: 'left' | 'right'): boolean {
        if (d?.side || sys) return false // 页内正拖着,或上一个手势还没收尾
        const ws = useWorkspace.getState()
        if (side === 'left' && leftDocked) return false
        const open = side === 'left' ? ws.leftVisible : ws.rightVisible
        const dr: Drag = { x0: 0, y0: 0, ok: true, side, opening: !open, w: 0, p: open ? 1 : 0, panel: null, main: null, dim: null, nav: false, lastX: 0, lastT: 0, vx: 0, vp: 0, trail: [] }
        if (!arm(dr)) return false
        d = null
        sys = dr
        paint(dr)
        return true
      },
      move(t: number): void {
        if (!sys) return
        const p = clamp(sys.opening ? t : 1 - t)
        const now = performance.now()
        if (sys.lastT && now > sys.lastT) sys.vp = (p - sys.p) / (now - sys.lastT)
        sys.lastT = now
        sys.p = p
        paint(sys)
      },
      end(commit: boolean): boolean {
        const cur = sys
        sys = null
        if (!cur) return false
        const ws = useWorkspace.getState()
        // 预览期间这一侧被别的东西开 / 收过(现在已经是预览要去的样子)→ 不替它落定:再 toggle 一次就反了。
        // 交回调用方照现在的状态重新算这一下返回。
        const stale = (cur.side === 'left' ? ws.leftVisible : ws.rightVisible) === cur.opening
        // ⚠️ 收尾放 finally(2026-11-15 安卓真壳实测):toggleSidebar 同步跑 workspace 的订阅,其中一个抛错(当时是插件
        // claimHeader 的 toList 回调里 view.setParams 抛「View has been disposed」)会把下面两行跳过 —— sys 已经清空,
        // data-drag 和内联位移就永远留在 .mb-body 上:左栏停在屏外、主区停在 0,之后返回、切 Space 都回不来。
        // 错照样往上抛(调用方 / Capacitor 记日志),这里只保证收尾。仪器:lcl 的 drawerPreview 单测「订阅抛错」那条。
        try { if (commit && !stale) flushSync(() => ws.toggleSidebar(cur.side as 'left' | 'right')) } finally {
          release(cur, cur.vp)
          clearNextFrame()
        }
        return !(commit && stale)
      },
    }

    window.addEventListener('touchstart', checkTouches, { capture: true, passive: true })
    body.addEventListener('touchstart', onStart, { passive: true })
    body.addEventListener('touchmove', onMove, { passive: false })
    body.addEventListener('touchend', onEnd)
    body.addEventListener('touchcancel', cancelTouch)
    window.addEventListener('blur', cancelTouch)
    window.addEventListener('resize', cancelTouch)
    document.addEventListener('visibilitychange', cancelTouch)
    return () => {
      window.removeEventListener('touchstart', checkTouches, true)
      body.removeEventListener('touchstart', onStart)
      body.removeEventListener('touchmove', onMove)
      body.removeEventListener('touchend', onEnd)
      body.removeEventListener('touchcancel', cancelTouch)
      window.removeEventListener('blur', cancelTouch)
      window.removeEventListener('resize', cancelTouch)
      document.removeEventListener('visibilitychange', cancelTouch)
      if (previewImpl === mine) previewImpl = null
      clearDrag()
      unspring()
    }
  }, [bodyRef, wide, leftDocked])
}

/** 切 Space 但**留在左抽屉里**(用户拍板 2026-08-13:切完接着在面板里找东西,不要被甩回主区)。
 *  setActiveSpace 会走 applyNamed / resetLayout 整体重建布局,leftVisible 跟着复位 → 抽屉自动收回;
 *  它是同步的,所以重建之后再开一次即可。新 Space 压根没有左栏内容时不开(免得弹出个空抽屉)。 */
function switchSpaceKeepDrawer(id: string): void {
  // 点的就是当前这个:不换 Space(抽屉本来就开着),只让一页式 Space 落回它那一页(同 enterSpace)。
  // 同一个也经过 switchSpace:作废还在等下一帧的上一次切换(点了别的又点回来 = 留在这儿)
  if (id === useSpaceStore.getState().activeSpaceId) { switchSpace(id, landOnOnePage); return }
  // 换 + 重开抽屉一起交给过渡:新快照里抽屉已经是开着的那一份
  switchSpace(id, () => {
    setActiveSpace(id)
    const ws = useWorkspace.getState()
    if (ws.leftVisible) return
    if (ws.leftLeaves.length === 0 && ws.sidebarDefaults.left.length === 0 && !footAliveNow()) return
    ws.toggleSidebar('left')
  }, { axis: 'x' })
}

/** 原生底部导航栏的数据:与抽屉里 Web Space 条同一份列表、同一条「当前项」判据(活动 id 不在表里时落第一格)。
 *  手机有「应用」「我」两页时是固定的五格(phoneDock.ts);`notices` = 那两页里亮着红点的入口。 */
function nativeSpaceList(tr: Tr, notices: PhoneDockNotices = {}): NativeChromeSpace[] {
  const { spaces, activeSpaceId } = useSpaceStore.getState()
  if (phoneDockOn()) {
    return phoneDockCells(
      spaces.map((sp) => ({ id: sp.id, label: label(sp.name), iconRev: iconRev(sp.icon) })), activeSpaceId, usePhonePage.getState().page,
      { chats: tr('lcl.mobile.dock.chats'), apps: tr('lcl.mobile.dock.apps'), me: tr('lcl.mobile.dock.me') }, notices,
    )
  }
  const known = spaces.some((x) => x.id === activeSpaceId)
  const inDock = dockSpaceIds(spaces.map((x) => x.id))
  return spaces.map((sp, i) => ({
    id: sp.id, label: label(sp.name), active: known ? sp.id === activeSpaceId : i === 0, iconRev: iconRev(sp.icon),
    ...(inDock.has(sp.id) ? { pinned: true } : {}),
  }))
}
// 图标组件的身份号:Space 同 id 同名只换了图标(插件热重载)时,状态的 JSON 得跟着变,否则被接缝的去重吞掉、原生栏留着旧图标。
const iconRevs = new WeakMap<object, number>()
let iconRevSeq = 0
function iconRev(icon: object | undefined): number {
  if (!icon) return 0
  let rev = iconRevs.get(icon)
  if (!rev) { rev = ++iconRevSeq; iconRevs.set(icon, rev) }
  return rev
}
/** 落到列表层:冷启动 / 进 Space / 布局重置之后(不生效或已在列表层时是空操作)。 */
function landOnList(): void {
  if (listFirstNow() && !useWorkspace.getState().leftVisible) useWorkspace.getState().toggleSidebar('left')
}
/** 一页式 Space(types.ts 的 onePage,主页)的落点:它那一页到前台,多出来的标签和两边抽屉里的面板关掉(旧布局里
 *  留下的、认不出主人而开在这儿的、启动时跟着上一个 Space 的布局带进来的)。别的 Space 是空操作。 */
function landOnOnePage(): void {
  const sp = getActiveSpace()
  if (!sp?.onePage) return
  // 先补再落:存下来的布局里可能压根没有那一页(整份都是别的视图)。调用方随后也会补(spaceRegistry.setActiveSpace),
  // 但那时补回来的排在后台,前台还是别的视图。
  useWorkspace.getState().ensurePinned()
  const ws = useWorkspace.getState()
  const { activate, close } = onePageLanding(sp, ws.mainLeaves, ws.activeMainId, [...ws.leftLeaves, ...ws.rightLeaves])
  if (activate) ws.activateLeaf(activate)
  for (const id of close) ws.closeLeaf(id, true)
  // 面板关光了,抽屉也收起来(开着的空抽屉 = 一张白页盖在那一页上)
  for (const side of ['left', 'right'] as const) {
    const now = useWorkspace.getState()
    if (now[side === 'left' ? 'leftVisible' : 'rightVisible'] && !now[side === 'left' ? 'leftLeaves' : 'rightLeaves'].length) now.toggleSidebar(side)
  }
}
/** 进 Space(冷启动还原 / 切进来 / 布局重置)之后的落点。默认主页排在列表层之前:顶它上来会收起抽屉。 */
function landOnEntry(): void { landOnOnePage(); landOnMainPage(); landOnList() }
/** 底栏 / 「全部 Space」面板上点一个 Space。点的就是当前这个:setActiveSpace 同 id 即返回,这里只让一页式 Space(主页)
 *  落回它那一页 —— 人在主页里、前台却是别的东西时,点「主页」就该回到主页。 */
function enterSpace(id: string): void {
  // 手机的 Space 横排在底栏:横着推(10-16 起先不播,直接换;见 switchSpace)。同一个也经过 switchSpace(作废还在等下一帧的上一次切换)
  switchSpace(id, id === useSpaceStore.getState().activeSpaceId ? () => { landOnOnePage(); landOnMainPage() } : undefined, { axis: 'x' })
}
/** Dock 上点了一格:「应用」「我」开那一页;Space 先收掉开着的那一页再进。 */
function tapDockCell(id: string): void {
  const page = phonePageOfCell(id)
  if (page) { if (phoneDockOn()) openPhonePage(page); return }
  closePhonePage()
  enterSpace(id)
}
/** 从主页「继续」点进来的这一页返回:回到主页,不经这个 Space 的列表(listTrips.ts 的 return trip)。没有这一趟 = false。 */
export function returnFromTrip(): boolean {
  const origin = returnTripOrigin()
  if (!origin) return false
  endReturnTrip()
  enterSpace(origin)
  return true
}
/** Dock 上长按一个 Space:它的对象菜单(手机底栏那一处);「应用」「我」两格不是 Space,没有。 */
function spaceLongMenu(id: string): void {
  if (!phonePageOfCell(id)) openObjectMenu({ refs: [{ type: 'space', id }], place: { kind: 'phone-tabbar' }, x: window.innerWidth / 2, y: window.innerHeight * 0.6 })
}
/** 「应用」「我」那一页挂上时把焦点交给它(外接键盘 / 读屏从这一页开始;下面那层此时 inert),不滚动。 */
const focusPhonePage = (el: HTMLDivElement | null): void => { el?.focus({ preventScroll: true }) }
// 人在一页式 Space 里开别的 Space 的视图:先带到那个 Space 去(见 spaceRegistry.redirectOpenFromOnePage)。
setBeforeMainOpenHook(redirectOpenFromOnePage)
// 换了 Space、主区换了一页:盖在上面的「应用」「我」收起(从那两页点进去的东西得露出来)。
useSpaceStore.subscribe((s, p) => { if (s.activeSpaceId !== p.activeSpaceId) closePhonePage() })
useWorkspace.subscribe((s, p) => { if (s.activeMainId !== p.activeMainId) closePhonePage() })
/** 手机:宿主画底部导航栏 × 竖屏单列。平板横屏(并排左栏)、抽屉形态的网页 / 手机框都不算。 */
const phoneNow = (): boolean => nativeChromeDrawsSpaces() && !useWorkspace.getState().wideMode
/** 手机上 Dock 是固定五格(主页 · 对话 · 笔记 · 应用 · 我,phoneDock.ts):平台装了「应用」「我」两页才是。 */
const phoneDockOn = (): boolean => !WINDOW_SPACE_ID && phoneNow() && phonePagesInstalled()
/** 「应用」「我」那一页此刻盖在壳上(横过来时不画,不算)。系统返回(mobile 的 planBack)据此先收它。 */
export const phonePageShown = (): boolean => phoneDockOn() && !!usePhonePage.getState().page
/** 「⋯」里的全局项此刻各归哪里(moreSheet.ts 的 MoreSeats)。Dock 有没有「全部」那一格 = Space 比它的格数多(同 spaceDock / Kotlin 的 dock)。 */
const seatsOf = (phone: boolean, spaceCount: number): MoreSeats => ({ phone, allCell: spaceCount > DOCK_CELLS, pages: phone && phonePagesInstalled() })
const seatsNow = (): MoreSeats => seatsOf(phoneNow(), useSpaceStore.getState().spaces.length)
/** 这个 Space 里有没有「新建标签页」:一页式 Space 没有;手机上哪儿都没有(一页一件事,已有的多个标签照旧能切、能关,
 *  只是不再给新开的入口)。「⋯」、标签页面板两处的那一行都看它。 */
const tabsAllowed = (): boolean => singleColumnTabsAllowed(phoneNow())
/** 「⋯」此刻装的东西,原生半屏、网页版、「画不画这颗钮」三处同一份。
 *  page = 屏上那个视图自己声明的(useNativeChromeExtras 的 more),只有手机认;ribbon = 没别处可去的 ribbon 项;
 *  groups = 命令组(手机上只留这一页自己的,见 moreCommandGroups)。 */
interface MoreModel { page: NativeChromePageAction[]; ribbon: RibbonItem[]; groups: MoreCommandGroup[] }
function moreModel(): MoreModel {
  const seats = seatsNow()
  const where = listLevelNow() ? 'list' : 'main'
  return {
    page: seats.phone ? nativeChromeExtras(where)?.more ?? [] : [],
    ribbon: moreItems(useRibbonStore.getState().items, nativeChromeDrawsSpaces(), seats),
    groups: moreCommandGroups(useCommandStore.getState().commands, seats.phone),
  }
}
/** 手机上这一页有没有「⋯」:没有自己的事、也没有无处可去的项,就不画(别的形态恒画)。 */
const moreShown = (): boolean => {
  if (!phoneNow()) return true
  const m = moreModel()
  return m.page.length > 0 || m.ribbon.length > 0 || m.groups.length > 0
}
/** 页面自己的菜单项按 section 分节(同号相邻,号小在前;没写的算 0)。 */
function pageSections(page: readonly NativeChromePageAction[]): NativeChromePageAction[][] {
  const by = new Map<number, NativeChromePageAction[]>()
  for (const a of page) { const k = a.section ?? 0; by.set(k, [...(by.get(k) ?? []), a]) }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, rows]) => rows)
}
const PAGE_ROW = 'page:'
/** 页面菜单项的图标(网页版那张 sheet 用):元素 / 文字原样,组件按 20px 画。 */
const pageIcon = (icon: NativeChromePageAction['icon']): ReactNode =>
  icon == null || typeof icon !== 'function' && (typeof icon !== 'object' || isValidElement(icon) || Array.isArray(icon))
    ? (icon as ReactNode)
    : createElement(icon as React.ComponentType<{ size?: number }>, { size: 20 })
setAfterLayoutHook(landOnEntry)
// 两级导航里一趟的页内历史:从列表点进去的那一页是起点,返回 = 回列表(见 listTrips.ts)。
installListTrips()

/** 左抽屉底部常驻区:Space 切换条(原全局底栏移入)+ 账号卡与设置钮。
 *  账号/设置是 feature 层的 ribbon 注册项(rb-account / rb-settings),引擎按 id 取用不 import feature;
 *  同两项已从「⋯」菜单滤掉(不重复出现)。切 Space 会走 resetLayout → 抽屉自动收回。
 *  原生宿主画底部导航栏时不渲染(见 Drawer 的 withFoot)。 */
function DrawerFoot() {
  const alive = useFootAlive()
  const spaces = useSpaceStore((s) => s.spaces)
  const activeId = useSpaceStore((s) => s.activeSpaceId)
  const account = useRibbonStore((s) => s.items.find((i) => i.id === 'rb-account'))
  const settings = useRibbonStore((s) => s.items.find((i) => i.id === 'rb-settings'))
  // mobileFoot 注册项(如互联设备入口):常驻设置钮左侧,与「⋯」菜单互斥(那边按同标志滤掉)。
  const footExtras = useRibbonStore((s) => s.items).filter((i) => i.mobileFoot)
  const AccountC = account?.component
  const SettingsIcon = settings?.icon
  const barRef = useRef<HTMLElement>(null)
  // Space 多到要横滚时(见 .mb-spacebar),当前那格可能压根不在视野里 —— 看着像哪个都没选中。
  // 挂载与切 Space 后把它拨到中间;没溢出时 scrollIntoView 本身就是空操作,不用另外判。
  useEffect(() => {
    barRef.current?.querySelector('.mb-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [activeId])
  if (!alive) return null // 与 Drawer 的 withFoot 同源,免得两处判活漂移
  return (
    <div className="mb-drawer-foot" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {spaces.length > 1 && (
        <nav className="mb-spacebar" ref={barRef}>
          {spaces.map((sp) => {
            const Icon = sp.icon
            const on = sp.id === activeId || (!spaces.some((x) => x.id === activeId) && sp === spaces[0])
            return (
              <button
                key={sp.id}
                className={`mb-tab${on ? ' on' : ''}`}
                /* 台架按它选 Space,别按 mb-tab-label 的文案 —— 显示名会翻译、也改过名
                   (2026-09-06 Amadeus→Note),按文案找的仪器当天就红。 */
                data-space={sp.id}
                onClick={() => switchSpaceKeepDrawer(sp.id)}
                /* 长按 = Space 的对象菜单(安卓 WebView 的长按就是 contextmenu;和电脑上右键 Ribbon 同一份:
                   打开 / 添加到主屏幕 / 删除…)。一项都列不出时不拦,原生长按照旧。 */
                onContextMenu={objectContextMenuHandler(() => ({ refs: [{ type: 'space', id: sp.id }], place: { kind: 'phone-tabbar' } }))}
              >
                {Icon && <Icon size={20} />}
                <span className="mb-tab-label">{label(sp.name)}</span>
              </button>
            )
          })}
        </nav>
      )}
      {(AccountC || settings || footExtras.length > 0) && (
        <div className="mb-foot-row">
          <div className="mb-foot-account">{AccountC ? <AccountC expanded /> : null}</div>
          {footExtras.map((it) => {
            const Icon = it.icon
            return (
              <button key={it.id} className="mb-icon-btn" onClick={() => it.onClick?.()} aria-label={it.tooltip ? label(it.tooltip) : it.id}>
                {Icon ? <Icon size={20} /> : null}
              </button>
            )
          })}
          {settings && (
            <button className="mb-icon-btn" onClick={() => settings.onClick?.()} aria-label="settings">
              {SettingsIcon ? <SettingsIcon size={20} /> : null}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 头像菜单里替左栏底部那一排收下的行(设置、互联设备…);不是「原生底栏 × 有账号项」的宿主时为空。
 *  判据与「⋯」同一份(moreSheet.ts 的 accountMenuItems / moreItems):一项要么在这里、要么在「⋯」,不会两头都没有。
 *  feature 层的账号卡取用(引擎不 import feature);行 id = ribbon id,原生测试锚点 `nativeSheet.item.<id>` 不变。 */
export function accountMenuRows(): SheetMenuItem[] {
  return accountMenuItems(useRibbonStore.getState().items, nativeChromeDrawsSpaces(), phoneNow(), phonePagesInstalled()).map((it) => ({
    id: it.id,
    label: it.tooltip ? moreRowLabel(label(it.tooltip)) : it.id,
    ...(it.icon ? { icon: createElement(it.icon, { size: 14 }) } : {}),
    run: () => it.onClick?.(),
  }))
}

/** 「＋ 新建标签页」:desktop 同款 —— 当前 Space 有 newPage 则调,否则开 launcher 新标签。 */
function newMainTab(): void {
  const sp = getActiveSpace()
  if (sp?.newPage) sp.newPage()
  else useWorkspace.getState().openView('launcher', {}, 'main', { newTab: true })
}

type Tr = (key: string, vars?: Record<string, unknown>) => string

/** 标签页 sheet 的原生版(可选宿主,见 nativeSheet)。返回 false = 宿主不可用/失败 → 调用方开 Web sheet。
 *  原生答复是一次性的:× 关掉一个标签后,Web sheet 会留在原地,这里就按新列表重新弹一次。 */
async function presentNativeTabs(tr: Tr): Promise<boolean> {
  const tabs = useWorkspace.getState().mainTabs
  const items: NativeMenuItem[] = tabs.map((t) => {
    const def = getView(t.type)
    return {
      id: `tab:${t.id}`,
      label: t.title || (def ? label(def.displayName) : t.type),
      // 与 Web 版同一接缝:笔记 tab 的 TabIcon 显示用户设的 emoji(带 hook,所以交给 renderNativeIcons 真渲染)。
      icon: def?.TabIcon ? createElement(def.TabIcon, { params: { notePath: t.filePath }, size: 24 }) : def?.icon,
      ...(t.active ? { checked: true } : {}),
      ...(t.closable && tabs.length > 1 ? { trailing: { id: 'close', label: tr('lcl.mobile.closeTab'), icon: X } } : {}),
    }
  })
  const out = await presentNativeMenu({
    title: tr('lcl.mobile.tabs'),
    sections: [{ items }, ...(tabsAllowed() ? [{ items: [{ id: 'new', label: tr('lcl.tab.new'), icon: Plus }] }] : [])],
  })
  if (!out.handled) return false
  const v = out.value
  if (!v) return true
  if (v.id === 'new') { newMainTab(); return true }
  const id = v.id.slice('tab:'.length)
  if (v.trailing) {
    useWorkspace.getState().closeLeaf(id)
    if (useWorkspace.getState().mainTabs.length > 0) void presentNativeTabs(tr)
    return true
  }
  useWorkspace.getState().activateLeaf(id)
  return true
}

/** 「⋯」菜单的原生版。带 React `component` 的项没法交给原生层画 → 有这种项时整张留在 Web sheet。
 *  ribbon 底部项一节在前;其后每个声明了 `moreGroup` 的命令组一节(外置插件的命令,节标题 = 插件名),
 *  行 id 加 `cmd:` 前缀与 ribbon id 分开,选中走命令表 run(同命令面板),但只在注册表里那条仍是呈现时的对象时才跑。 */
/** 「⋯」里「新建标签页」那一行的 id(带冒号,撞不上 ribbon 项的 id)。 */
const NEW_TAB = 'tab:new'

/** Dock 放不下所有 Space 时,「全部」格点开的半屏:所有 Space 排成格子(在 Dock 里的一组、其余一组),点一个就去;
 *  末尾一行进「选哪几个固定在 Dock」。只有原生宿主画 Dock 时才有这个入口,所以没有 Web 版。 */
const spaceTileIcon = (sp: { icon?: SpaceIcon }): NativeMenuItem['icon'] =>
  (sp.icon?.imageUrl ? sp.icon.nativeFallback : sp.icon) // 图片图标半屏里画不了,退回它的线条图标
async function presentAllSpaces(tr: Tr): Promise<void> {
  const { spaces, activeSpaceId } = useSpaceStore.getState()
  const inDock = dockSpaceIds(spaces.map((x) => x.id))
  const tile = (sp: (typeof spaces)[number]): NativeMenuItem => ({
    id: `space:${sp.id}`, label: label(sp.name), icon: spaceTileIcon(sp), ...(sp.id === activeSpaceId ? { checked: true } : {}),
  })
  // 手机:原来「⋯」里的入口(商店、成就、反馈、首方的 Ribbon 入口…)在这里各出现一次,排在 Space 后面一组。
  // 亮着红点的那格带上红点的意思(detail):原生格子在图标角上画一个点、读屏时念出来;网页那张写成名字下面的一行。
  const launchers = allSheetItems(useRibbonStore.getState().items, seatsNow())
  const out = await presentNativeMenu({
    title: tr(launchers.length ? 'lcl.mobile.allSpaces' : 'lcl.mobile.allSpacesTitle'),
    sections: [
      { title: tr('lcl.mobile.dock.inDock'), grid: true, items: spaces.filter((x) => inDock.has(x.id)).map(tile) },
      { title: tr('lcl.mobile.dock.others'), grid: true, items: spaces.filter((x) => !inDock.has(x.id)).map(tile) },
      { title: tr('lcl.mobile.more'), grid: true, items: launchers.map((it): NativeMenuItem => ({
        id: `${LAUNCHER}${it.id}`, label: it.tooltip ? moreRowLabel(label(it.tooltip)) : it.id, icon: it.icon,
        ...(it.dot?.get() && it.dot.label ? { detail: it.dot.label() } : {}),
      })) },
      { items: [{ id: 'dock:edit', label: tr('lcl.mobile.dock.edit'), icon: SlidersHorizontal }] },
    ].filter((s) => s.items.length),
  })
  const id = out.handled ? out.value?.id : undefined
  if (!id) return
  if (id === 'dock:edit') { void presentDockPicks(tr); return }
  // 只跑呈现时的那一项:半屏开着期间同 id 被换成别的项(插件重载)→ 不执行(同 presentedCommand 的道理)。
  if (id.startsWith(LAUNCHER)) {
    const shown = launchers.find((it) => it.id === id.slice(LAUNCHER.length))
    if (shown && useRibbonStore.getState().items.includes(shown)) shown.onClick?.()
    return
  }
  enterSpace(id.slice('space:'.length))
}
/** 「全部」半屏里从「⋯」挪来的入口那一组的行 id 前缀(与 `space:` / `dock:` 分开)。 */
const LAUNCHER = 'go:'
/** 选哪几个 Space 固定在 Dock:原生勾选清单,勾的时候半屏不动,关上时(完成 / 下滑 / 返回都算)一起生效。
 *  (10-14 之前是每勾一下按新状态重弹一次,半屏落下再升起 = 用户说的「选一个闪一下」。) */
async function presentDockPicks(tr: Tr): Promise<void> {
  const spaces = useSpaceStore.getState().spaces
  const ids = spaces.map((x) => x.id)
  const inDock = dockSpaceIds(ids)
  const out = await presentNativeChecklist({
    title: tr('lcl.mobile.dock.editTitle'),
    items: spaces.slice(1).map((sp) => ({ id: `pick:${sp.id}`, label: label(sp.name), icon: spaceTileIcon(sp) })),
    checked: ids.slice(1).filter((x) => inDock.has(x)).map((x) => `pick:${x}`),
    footer: tr('lcl.mobile.dock.editHint', { first: label(spaces[0]?.name ?? ''), max: DOCK_PICKS }),
    done: tr('lcl.mobile.dock.done'),
    max: DOCK_PICKS,
  })
  if (out.handled && out.value) setDockPicks(ids, out.value.checked.map((x) => x.slice('pick:'.length)))
}

async function presentNativeMore(tr: Tr): Promise<boolean> {
  const { page, ribbon: items, groups } = moreModel()
  if (items.some((i) => i.component)) return false
  const out = await presentNativeMenu({
    // 这一页有自己的事 → 半屏的标题就是这一页(这条对话的名字);否则照旧叫「更多」。
    title: (page.length ? useWorkspace.getState().mainTabs.find((t) => t.active)?.title : '') || tr('lcl.mobile.more'),
    sections: [
      ...pageSections(page).map((rows) => ({
        items: rows.map((a): NativeMenuItem => ({
          id: `${PAGE_ROW}${a.id}`, label: a.label, ...(a.icon !== undefined ? { icon: a.icon } : {}), ...(a.detail ? { detail: a.detail } : {}),
          ...(a.on ? { checked: true } : {}), ...(a.danger ? { danger: true } : {}),
        })),
      })),
      // 「新建标签页」:原生顶栏在只有一个标签页时不画计数钮(它本是这个动作的入口),所以这里常驻一行。一页式 Space(主页)和手机没有。
      ...(tabsAllowed() ? [{ items: [{ id: NEW_TAB, label: tr('lcl.tab.new'), icon: Plus }] }] : []),
      // 原生半屏画不了红点:亮着的那行把红点的意思写成副标题(老版本 App 也认 detail,不用等出包)
      ...(items.length ? [{ items: items.map((it) => ({ id: it.id, label: it.tooltip ? moreRowLabel(label(it.tooltip)) : it.id, icon: it.icon, ...(it.dot?.get() && it.dot.label ? { detail: it.dot.label() } : {}) })) }] : []),
      ...groups.map((g) => ({
        ...(g.title ? { title: g.title } : {}),
        items: g.commands.map((c) => ({ id: `cmd:${c.id}`, label: moreCommandTitle(c), icon: c.icon ?? Zap, ...(moreCommandOn(c) ? { checked: true } : {}) })),
      })),
    ],
  })
  if (!out.handled) return false
  const id = out.value?.id
  if (!id) return true
  if (id === NEW_TAB) { newMainTab(); return true }
  // 页面自己的项:只跑呈现时的那一行(半屏开着期间人不会换页;视图重渲换了一份同 id 的行,呈现的这份仍是它当时的处理器)。
  // 找不到就往下走:没处去的 ribbon 项也在这张半屏里,它的 id 是注册方起的,可能恰好以同样的前缀开头。
  const row = id.startsWith(PAGE_ROW) ? page.find((a) => a.id === id.slice(PAGE_ROW.length)) : undefined
  if (row) {
    try { row.run() } catch (e) { console.error('[lcl] page action failed:', row.id, e) }
    return true
  }
  if (id.startsWith('cmd:')) {
    // 只执行呈现时的那条命令:半屏开着期间同 id 被重注册成别的处理器(插件重载)→ 不执行(见 presentedCommand)。
    const cmdId = id.slice('cmd:'.length)
    const store = useCommandStore.getState()
    if (presentedCommand(groups.flatMap((g) => g.commands), store.commands, cmdId)) store.run(cmdId)
    return true
  }
  items.find((i) => i.id === id)?.onClick?.()
  return true
}

function SheetFrame({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const scrim = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  useAvailableViewport(scrim)
  useFocusTrap(sheet)
  return <div ref={scrim} className="mb-sheet-scrim" data-viewport-layer="" onClick={onClose}>
    <div ref={sheet} className="mb-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
      onClick={e => e.stopPropagation()} onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || isImeKeyEvent(e)) return
        e.stopPropagation()
        onClose()
      }}>
      <div className="mb-sheet-grip" />
      {children}
    </div>
  </div>
}

/** 底部弹出的「⋯」菜单:渲染 ribbon 底部注册项(明暗/语言/命令/反馈…)+ 声明了 `moreGroup` 的命令组(插件命令)。
 *  账号(rb-account)与设置(rb-settings)住在左抽屉底部常驻(用户拍板 2026-08-05),此处滤掉防重复;
 *  原生宿主画底栏时它们跟着头像走(见 moreSheet.ts 的 moreItems)。 */
function MoreSheet({ onClose }: { onClose: () => void }) {
  const all = useRibbonStore((s) => s.items)
  const seats = seatsNow() // 宿主形态与宽窄在这张 sheet 开着时不会变,取一次即可
  const items = moreItems(all, nativeChromeDrawsSpaces(), seats)
  const dotted = useDotted(all)
  const groups = moreCommandGroups(useCommandStore((s) => s.commands), seats.phone)
  const page = moreModel().page // 手机:这一页自己的项排最前(原生半屏呈现不了才落到这张)
  const nativeChrome = useNativeChromeInstalled()
  const { t: tr } = useEngineI18n()
  return (
    <SheetFrame title={tr('lcl.mobile.more')} onClose={onClose}>
        {pageSections(page).map((rows, i) => (
          <div key={`page-${i}`} className="mb-sheet-group" data-more-page="">
            {rows.map((a) => (
              <button key={a.id} className={`mb-sheet-row${a.danger ? ' danger' : ''}`} data-page-action={a.id} aria-pressed={a.on === undefined ? undefined : a.on} onClick={() => { onClose(); a.run() }}>
                {pageIcon(a.icon)}
                <span>{a.label}</span>
              </button>
            ))}
          </div>
        ))}
        {/* 原生顶栏只有一个标签页时不画计数钮(它本是「新建标签页」的入口)。原生「⋯」呈现不了(有带 component 的项 /
            宿主失败)才落到这张 Web 版,所以这里同样要有这一行;Web 顶栏自己的计数钮常在,不重复给。 */}
        {nativeChrome && tabsAllowed() && (
          <button className="mb-sheet-row" data-act="new-tab" onClick={() => { onClose(); newMainTab() }}>
            <Plus size={20} />
            <span>{tr('lcl.tab.new')}</span>
          </button>
        )}
        {items.map((it) => {
          if (it.component) {
            const C = it.component
            return <div key={it.id} className="mb-sheet-card"><C expanded /></div>
          }
          const Icon = it.icon
          return (
            <button key={it.id} className="mb-sheet-row" data-ribbon-id={it.id} onClick={() => { it.onClick?.(); onClose() }}>
              {Icon && <Icon size={20} />}
              <span>{it.tooltip ? moreRowLabel(label(it.tooltip)) : it.id}</span>
              {dotted.has(it.id) && <span className="rb-badge rb-dot" role="img" aria-label={it.dot?.label?.()} />}
            </button>
          )
        })}
        {groups.map((g) => (
          <div key={g.id} className="mb-sheet-group" data-more-group={g.id}>
            {g.title && <div className="mb-sheet-head">{g.title}</div>}
            {g.commands.map((c) => {
              const Icon = c.icon ?? Zap
              const on = moreCommandOn(c)
              return (
                <button key={c.id} className="mb-sheet-row" data-command-id={c.id} aria-pressed={c.checked ? on : undefined} onClick={() => { onClose(); useCommandStore.getState().run(c.id) }}>
                  <Icon size={20} />
                  <span>{moreCommandTitle(c)}</span>
                </button>
              )
            })}
          </div>
        ))}
    </SheetFrame>
  )
}

/** 标签页切换 sheet(顶栏 tab 计数钮点开,替代旧的顶栏标题下拉):列出所有主 tab
 *  (视图图标 + 标题,点选 activateLeaf、× 关 closeLeaf)+ 底部「＋ 新建标签页」。
 *  新建走 desktop 同款逻辑:当前 Space 有 newPage 则调,否则 openView('launcher', newTab)。 */
function TabSheet({ onClose }: { onClose: () => void }) {
  const tabs = useWorkspace((s) => s.mainTabs)
  const { t: tr } = useEngineI18n()
  const newTab = () => {
    newMainTab()
    onClose()
  }
  return (
    <SheetFrame title={tr('lcl.mobile.tabs')} onClose={onClose}>
        {tabs.map((t) => {
          const tdef = getView(t.type)
          const Icon = tdef?.icon
          const TabIcon = tdef?.TabIcon // 与桌面 tab 同一接缝(笔记 tab 显示用户设的 emoji)
          return (
            <div key={t.id} className={`mb-sheet-row mb-tabrow${t.active ? ' on' : ''}`}>
              <button type="button" className="mb-tabrow-open" onClick={() => { useWorkspace.getState().activateLeaf(t.id); onClose() }}>
                {TabIcon
                  ? <TabIcon params={{ notePath: t.filePath }} size={18} />
                  : Icon ? <Icon size={18} /> : null}
                <span className="mb-tabrow-label" title={t.title}>{t.title}</span>
              </button>
              {t.closable && tabs.length > 1 ? (
                <button type="button"
                  className="mb-tabrow-x"
                  aria-label={tr('lcl.mobile.closeTab')}
                  onClick={e => { e.currentTarget.closest<HTMLElement>('.mb-sheet')?.focus({ preventScroll: true }); useWorkspace.getState().closeLeaf(t.id) }}
                >
                  <X size={17} />
                </button>
              ) : null}
            </div>
          )
        })}
        {tabsAllowed() && (
          <button className="mb-sheet-row mb-tabrow-new" onClick={newTab}>
            <Plus size={18} /> <span>{tr('lcl.tab.new')}</span>
          </button>
        )}
    </SheetFrame>
  )
}

/** Match NativeChromePlugin.wideWindow. The whole window chooses Space navigation, including narrow landscape splits. */
const WIDE_QUERY = '(min-aspect-ratio: 6/5) and (min-width: 520px)'
const LEFT_DOCK_MIN_WIDTH = 820 // Width after the Space rail, side insets and UI zoom.
const isEditable = (el: EventTarget | null): boolean => el instanceof HTMLElement && (el.isContentEditable || el.matches('textarea, input'))

/** Android reports the whole window's shape before subtracting the rail from the WebView. */
const wideNow = (): boolean => {
  const host = document.documentElement.dataset.nativeWide
  return host ? host === '1' : window.matchMedia(WIDE_QUERY).matches
}
function useWideAspect(enabled: boolean): boolean {
  const [wide, setWide] = useState(() => enabled && wideNow())
  useEffect(() => {
    if (!enabled) return
    const mq = window.matchMedia(WIDE_QUERY)
    const keyboard = (navigator as Navigator & { virtualKeyboard?: { boundingRect?: DOMRect } }).virtualKeyboard
    let lastWidth = window.innerWidth
    const on = (): void => {
      const width = window.innerWidth
      const heightOnly = width === lastWidth
      lastWidth = width
      // A focused editor may use a physical keyboard. Only ignore height changes while a soft keyboard is visible.
      const root = document.documentElement
      if (!root.dataset.nativeWide && heightOnly && (root.hasAttribute('data-ios-keyboard') || keyboard?.boundingRect?.height)) return
      setWide(wideNow())
    }
    setWide(wideNow())
    window.addEventListener('resize', on)
    mq.addEventListener('change', on)
    const mo = new MutationObserver(on)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-native-wide'] })
    return () => {
      window.removeEventListener('resize', on)
      mq.removeEventListener('change', on)
      mo.disconnect()
    }
  }, [enabled])
  return enabled && wide
}

/** React: the shell's wide layout (Space rail where supported). Shared views can opt out of
 *  watching layout changes when they are outside this shell. */
export function useWideLayout(enabled = true): boolean { return useWideAspect(enabled) }

export const SingleColumnHost: React.FC<{ dark?: boolean; soft?: boolean; buildDefault?: () => void }> = ({ buildDefault }) => {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [columnRoom, setColumnRoom] = useState<boolean | null>(null)
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => setColumnRoom(body.clientWidth >= LEFT_DOCK_MIN_WIDTH)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(body)
    window.addEventListener(UI_ZOOM_EVENT, measure)
    return () => { observer.disconnect(); window.removeEventListener(UI_ZOOM_EVENT, measure) }
  }, [])

  const mainRef = useRef<HTMLElement | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [tabsOpen, setTabsOpen] = useState(false)
  // 左抽屉恒可达:它兼着 Space 切换 / 账号 / 设置(见 footAliveOf)。只按侧栏视图判会把用户
  // 关死在没有左栏配方的 Space 里。右抽屉没有这层身份,照旧只看侧栏视图。
  const footAlive = useFootAlive() // 无条件调用:`x || useFootAlive()` 会被短路,hooks 不许时有时无
  // 原生底栏在场时那层身份由底栏与「⋯」接走,左抽屉只按侧栏视图判(不留空抽屉,见 Drawer 的 alive)。
  const nativeSpaces = useNativeChromeSpaces()
  const hasLeft = useWorkspace((s) => s.leftLeaves.length > 0 || s.sidebarDefaults.left.length > 0) || (footAlive && !nativeSpaces)
  const hasRight = useWorkspace((s) => s.rightLeaves.length > 0 || s.sidebarDefaults.right.length > 0)
  const leftVisible = useWorkspace((s) => s.leftVisible)
  const shownLeft = useShownLeft() // 画面认它,逻辑认 leftVisible(见 pageSlide.ts)
  const rightVisible = useWorkspace((s) => s.rightVisible)
  const tabCount = useWorkspace((s) => s.mainTabs.length)
  const activeMainId = useWorkspace((s) => s.activeMainId)
  // 「⋯」里有亮红点的项(成就可领…)→「⋯」本身挂红点,同桌面 Ribbon 收进「…」的那条。
  // 原生顶栏(Android)的「⋯」同一份判据:随 shell 状态推 moreDot,label 给读屏(NativeChromeBar 画点;老 App 不认这个字段,靠半屏里那行的副标题)
  const ribbonItems = useRibbonStore((s) => s.items)
  const dotted = useDotted(ribbonItems)
  const wide = useWideAspect(true)
  const leftDocked = wide && columnRoom === true
  // 手机上全局项不在「⋯」里了(见 moreSheet.ts 的 MoreSeats):挪去「全部」半屏的那些亮了红点,点挂在 Dock「全部」那一格上(allDot)。
  const seats = seatsOf(nativeSpaces && !wide, useSpaceStore((s) => s.spaces.length))
  const dotLabel = (it: RibbonItem | undefined): string | null => (it ? String(it.dot?.label?.() ?? '').slice(0, 120) : null) // Kotlin 拒收超过 128 的 label
  const moreDotItem = moreItems(ribbonItems, nativeSpaces, seats).find((i) => dotted.has(i.id))
  const moreDot = !!moreDotItem
  const moreDotLabel = dotLabel(moreDotItem)
  const allDotLabel = dotLabel(allSheetItems(ribbonItems, seats).find((i) => dotted.has(i.id)))
  // 手机五格 Dock:「应用」「我」两页里有亮着红点的入口 → 点挂在那一格上(收件箱这类 Space 的点由宿主按 Space 合上去)。
  const pageItems = phonePageItems(ribbonItems, seats)
  const appsNotice = dotLabel(pageItems.apps.find((i) => dotted.has(i.id)))
  const meNotice = dotLabel([...pageItems.me.settings, ...pageItems.me.launchers].find((i) => dotted.has(i.id)))
  const phonePage = usePhonePage((s) => s.page)
  const renderPhonePage = usePhonePagesRenderer()
  const activeSpaceId = useSpaceStore((s) => s.activeSpaceId) // 仪器锚点(data-space):原生底栏接管后 DOM 里没有 .mb-tab.on 可查

  const chromeOff = useChromeAutoHide(mainRef, true)
  // 两级导航:判据全在 listFirstNow()(非 React 的调用方也用它);这里只补一条它读而本组件没订阅的输入。
  useWorkspace((s) => s.wideMode)
  const listFirst = listFirstNow()
  // 回到列表层(返回钮、页内横滑、系统侧滑都到这):主区里还开着的输入跟着失焦,不然键盘留在列表上。
  useEffect(() => {
    const a = document.activeElement
    if (listFirst && leftVisible && a instanceof HTMLElement && mainRef.current?.contains(a)) a.blur()
  }, [listFirst, leftVisible])

  // 标签页 /「⋯」:装了原生半屏宿主(Android)就走原生菜单,宿主缺席或失败才开 Web sheet。
  const { t: tr } = useEngineI18n()
  const trRef = useRef<Tr>(tr)
  trRef.current = tr
  const openTabs = (): void => {
    if (!nativeSheetPresenter()) { setTabsOpen(true); return }
    void presentNativeTabs(trRef.current).then((ok) => { if (!ok) setTabsOpen(true) })
  }
  const openMore = (): void => {
    // 这一页没有东西可列(状态里是 more:false):新宿主不画这颗钮;不认这个字段的旧宿主照旧画着,点了不开一张空半屏。
    if (!moreShown()) return
    if (!nativeSheetPresenter()) { setMoreOpen(true); return }
    void presentNativeMore(trRef.current).then((ok) => { if (!ok) setMoreOpen(true) })
  }

  // 原生顶栏(可选宿主,见 nativeChrome):装了就不渲染 Web 胶囊顶栏,状态经 store 订阅推给宿主 ——
  // 不在渲染期订阅标题,否则视图渲染期 setTitle → 宿主重渲 → 再 setTitle 的循环(见 LeafHost 注释)。
  // 左钮可用性与 Web 版同一条式子(hasLeft):左抽屉是切 Space / 账号 / 设置的唯一入口。
  const nativeChrome = useNativeChromeInstalled()
  const chromeLabels: NativeChromeShellLabels = {
    left: tr('lcl.mobile.leftPanel'), right: tr('lcl.mobile.rightPanel'), tabs: tr('lcl.mobile.tabs'), more: tr('lcl.mobile.more'),
  }
  const chromeLabelsKey = JSON.stringify({ ...chromeLabels, back: tr('lcl.mobile.back') })
  const chromeActions = useRef({ tabs: openTabs, more: openMore })
  chromeActions.current = { tabs: openTabs, more: openMore }
  useEffect(() => {
    if (!nativeChrome) return
    const { back, ...labels } = JSON.parse(chromeLabelsKey) as NativeChromeShellLabels & { back: string }
    const push = (): void => {
      const ws = useWorkspace.getState()
      const drawsSpaces = nativeChromeDrawsSpaces()
      // 两级导航(见 listFirstNow):列表层 = 这个 Space 的首页(标题是 Space 名,没有左钮 / 右栏钮);
      // 进了主区,左钮是「返回列表」,标题才是当前标签页。
      const dock5 = phoneDockOn()
      const notices: PhoneDockNotices = { apps: appsNotice, me: meNotice }
      // 手机五格 Dock 的「应用」「我」:一级页,标题是这一页的名字,只有 Dock,没有左钮、右栏钮、「⋯」和搜索。
      const page = dock5 ? usePhonePage.getState().page : null
      if (page) {
        setNativeChromeShell({
          title: trRef.current(`lcl.mobile.dock.${page}`), left: false, right: false, tabCount: 1, labels, more: false,
          spaces: nativeSpaceList(trRef.current, notices), allLabel: trRef.current('lcl.mobile.allSpaces'),
        }, {
          spacesAll: () => openPhonePage('apps'), space: tapDockCell,
          spaceLong: spaceLongMenu,
        })
        return
      }
      const listFirst = listFirstNow()
      const atList = listFirst && (followedLeft() ?? ws.leftVisible)
      const toList = listFirst && !atList
      const extras = nativeChromeExtras(atList ? 'list' : 'main')
      const nestedList = atList ? extras?.nestedList : undefined
      const hasBack = toList || !!nestedList
      setNativeChromeShell({
        // 手机五格 Dock 上 Tangu 那格叫「对话」:它的列表层标题也跟着叫「对话」。
        title: atList ? nestedList?.title ?? (dock5 && getActiveSpace()?.id === PHONE_CHATS_SPACE ? trRef.current('lcl.mobile.dock.chats') : label(getActiveSpace()?.name ?? '')) : (extras?.contact?.name || ws.mainTabs.find((t) => t.active)?.title) ?? '', // 私聊:主标题是联系人名字,不是会话标题
        left: listFirst ? hasBack : ws.leftLeaves.length > 0 || ws.sidebarDefaults.left.length > 0 || (!drawsSpaces && footAliveNow()),
        ...(hasBack ? { leftBack: true } : {}),
        right: !atList && (ws.rightLeaves.length > 0 || ws.sidebarDefaults.right.length > 0),
        tabCount: ws.mainTabs.length || 1,
        labels: hasBack ? { ...labels, left: back } : labels,
        // 底栏只在每个 Space 的第一层:列表层,或没有列表层的 Space(主页 / 日历…)的主区。
        ...(drawsSpaces && !WINDOW_SPACE_ID && !hasBack ? { spaces: nativeSpaceList(trRef.current, notices), allLabel: trRef.current('lcl.mobile.allSpaces') } : {}),
        // 当前这一层的视图给顶栏加的东西(搜索钮、标题的第二段、左胶囊的宽度上限),见 useNativeChromeExtras。
        ...(extras?.search ? { search: extras.search.label } : {}),
        ...(extras?.title ? { titleSub: extras.title.sub, ...(extras.title.run ? { titleTap: true } : {}) } : {}),
        // 私聊(私聊聊天化方案 A):左胶囊里是联系人头像 + 名字,状态小字在名字下面;右胶囊头上一颗「话题 N」
        ...(extras?.contact ? { titleAvatar: { label: extras.contact.label, initial: extras.contact.initial, ...(extras.contact.src ? { src: extras.contact.src } : {}) }, titleStack: true } : {}),
        ...(extras?.chip ? { chip: { label: extras.chip.label, ...(extras.chip.dot ? { dot: true } : {}) } } : {}),
        ...(moreDotLabel !== null ? { moreDot: { label: moreDotLabel } } : {}),
        // 手机:这一页没有自己的事就没有「⋯」;「全部」半屏里有亮着红点的入口,点挂在 Dock「全部」那一格上(只在画 Dock 的那一层)。
        ...(moreShown() ? {} : { more: false as const }),
        ...(drawsSpaces && !hasBack && allDotLabel !== null ? { allDot: { label: allDotLabel } } : {}),
        ...(sideInset ? { leftInset: sideInset } : {}),
        ...(extras?.capLeftMax ? { capLeftMax: extras.capLeftMax } : {}),
      }, {
        // 从主页「继续」点进来的那一页:返回回主页(returnFromTrip);别的照旧回这个 Space 的列表。
        left: nestedList?.onBack ?? (() => {
          const ws = useWorkspace.getState()
          if (ws.wideMode || !returnFromTrip()) ws.toggleSidebar('left')
        }),
        right: () => useWorkspace.getState().toggleSidebar('right'),
        tabs: () => chromeActions.current.tabs(),
        more: () => chromeActions.current.more(),
        search: () => extras?.search?.run(),
        title: () => extras?.title?.run?.(),
        chip: () => extras?.chip?.run(),
        // 手机五格 Dock 没有「全部」格;万一收到(老宿主),开「应用」页。
        spacesAll: () => { if (phoneDockOn()) openPhonePage('apps'); else void presentAllSpaces(trRef.current) },
        // 点当前那格不换 Space,只落回它的固定主视图(见 enterSpace);换 Space 后的落点由 afterLayout 钩子负责。「应用」「我」开那一页。
        space: tapDockCell,
        // 原生底栏的长按:同一份 Space 对象菜单(原生 sheet 不看坐标;万一回落到网页菜单,放在屏幕中下方)。「应用」「我」不是 Space,没有。
        spaceLong: spaceLongMenu,
      })
    }
    push()
    // 命令表:手机上「⋯」画不画要看这一页有没有自己的命令组(插件启停、看法换了都会变)
    const offs = [useWorkspace.subscribe(push), useSpaceStore.subscribe(push), useRibbonStore.subscribe(push), useCommandStore.subscribe(push), subscribeNativeChromeExtras(push), subscribeDockPicks(push), subscribeSideInset(push), usePhonePage.subscribe(push), subscribePhonePagesInstalled(push), subscribePageSlide(push)]
    // 只退订,不清状态:换语言重跑本 effect 时若先清成 null,原生栏会先收起再弹出(WebView 高度跳两下)。
    return () => { offs.forEach((off) => off()) }
  }, [nativeChrome, chromeLabelsKey, moreDotLabel, allDotLabel, appsNotice, meNotice]) // 红点的 label:点亮 / 熄灭 / 换语言都重推一次
  useEffect(() => () => setNativeChromeShell(null), [])

  // Android 系统返回:MobileRoot 派发可取消的 forsion:mobile-back,壳先接管最上层的两个 sheet。
  const sheetsRef = useRef({ tabs: false, more: false })
  sheetsRef.current = { tabs: tabsOpen, more: moreOpen }
  useEffect(() => {
    const onBack = (e: Event): void => {
      // probe = 宿主只是问「这一下返回你接不接」(手势刚开始,人可能中途放弃):答了就行,不动手。见 mobile 的 planBack。
      const probe = (e as CustomEvent<{ probe?: boolean } | null>).detail?.probe
      if (sheetsRef.current.tabs) { if (!probe) setTabsOpen(false); e.preventDefault(); return }
      if (sheetsRef.current.more) { if (!probe) setMoreOpen(false); e.preventDefault() }
    }
    window.addEventListener('forsion:mobile-back', onBack)
    return () => window.removeEventListener('forsion:mobile-back', onBack)
  }, [])

  // 窄屏 push 形态一次只开一侧:两侧同开时收掉先开的那侧(宽屏 docked 左栏 + 右抽屉共存不受限)。
  const lastOpened = useRef<'left' | 'right'>('left')
  useEffect(() => { if (leftVisible) lastOpened.current = 'left' }, [leftVisible])
  useEffect(() => { if (rightVisible) lastOpened.current = 'right' }, [rightVisible])
  useEffect(() => {
    const ws = useWorkspace.getState()
    if (!ws.leftDocked && ws.leftVisible && ws.rightVisible) ws.toggleSidebar(lastOpened.current === 'left' ? 'right' : 'left')
  }, [leftVisible, rightVisible, leftDocked])
  // 进入宽屏布局:左栏默认并排展开(用户拍板);离开宽屏回抽屉形态(visible 状态原样保留)。
  // 手机横过来再转回去(两级导航,走查 2026-11-19 g;用户拍板):回到转之前那一层。并排停靠把左栏打开了,出宽屏后
  // 它还开着 = 列表层,以前一律落在列表。进宽屏时记下「左栏开没开、主区打开过几次」(停靠之前记);出宽屏时横着期间在
  // 主区点开过东西就落在它(详情层),否则回到进来时那一层。只管出宽屏后是两级导航的那一头(手机 / 竖屏平板),别的形态照旧。
  // ⚠️ 先摆左栏、再公布窄屏:公布的那一下左栏要是还开着,就是列表层 —— 列表行程(listTrips)当场把页内历史截成一页,
  //    回到详情后返回就跳过了这一趟里走过的页(Codex 评审)。
  const wideEntry = useRef<{ level: 'list' | 'detail' | 'space'; opens: number } | null>(null)
  const initialized = useRef(false)
  const keepDetail = (): void => { if (wideEntry.current) wideEntry.current.level = 'detail' }
  useLayoutEffect(() => {
    if (columnRoom === null) return
    const ws = useWorkspace.getState()
    const cold = !initialized.current
    if (wide) {
      const entering = !wideEntry.current
      if (entering) wideEntry.current = { level: cold ? 'space' : ws.leftVisible ? 'list' : 'detail', opens: mainOpenCount() }
      ws.setWideMode(true, leftDocked)
      if (!leftDocked && (entering || ws.leftDocked) && ws.leftVisible) ws.toggleSidebar('left')
      if (leftDocked && (entering || !ws.leftDocked) && !ws.leftVisible && hasLeft) ws.toggleSidebar('left')
    } else {
      const entry = wideEntry.current
      wideEntry.current = null
      let list: boolean | null = null
      if (entry && listFirstNarrow()) {
        const tab = ws.mainTabs.find((view) => view.active)
        const session = tab && ws.chatSurfaces[tab.id]?.closest('[data-session-id]')
        const hasDetail = !!(tab?.filePath || tab?.sessionId || session)
        list = mainOpenCount() === entry.opens && (entry.level === 'list' || (entry.level === 'space' && !hasDetail))
      }
      if (list === false && ws.leftVisible) ws.toggleSidebar('left')
      ws.setWideMode(false, false)
      if (list === true && !useWorkspace.getState().leftVisible) ws.toggleSidebar('left')
    }
    if (!cold) return
    // Restore only after the first measurement. Bootstrap may already have populated the workspace.
    initialized.current = true
    if (buildDefault) ws.setDefaultBuilder(buildDefault)
    if (!restoreSingleColumnLayout()) buildDefault?.()
    openDockedLeft()
    landOnEntry()
    ws.refreshTabs()
  }, [columnRoom, wide, leftDocked, hasLeft, buildDefault])
  // A cold start or a Space change in landscape has no previous portrait level. On rotation a blank main view falls
  // back to the list; a loaded conversation or file stays visible. The synchronous subscription counts a Home Continue
  // click's main open after the Space switch.
  useEffect(() => useSpaceStore.subscribe((s, p) => {
    if (s.activeSpaceId !== p.activeSpaceId && wideEntry.current) wideEntry.current = { level: 'space', opens: mainOpenCount() }
  }), [])

  // 关抽屉(dim 层点击):窄屏一次只开一侧,右优先(右开着必是最上)。横滑关闭走 useDrawerDrag。
  const closeDrawers = (): void => {
    const ws = useWorkspace.getState()
    if (ws.rightVisible) ws.toggleSidebar('right')
    else if (ws.leftVisible && !leftDocked) ws.toggleSidebar('left')
  }
  useDrawerDrag(bodyRef, wide, hasLeft, hasRight, leftDocked)
  usePageSlide(bodyRef)
  // data-native-sheet 由 nativeSheet.ts 直接写在壳上(不经 React 状态:开合一次半屏不重画整个壳);挂上就照当前状态写,卸下时撤掉
  const unbindSheetMark = useRef<(() => void) | null>(null)
  const shellRef = useCallback((el: HTMLDivElement | null) => {
    unbindSheetMark.current?.()
    unbindSheetMark.current = el ? bindNativeSheetMark(el) : null
  }, [])
  // 两级导航的列表层整屏盖住 main,没有「被推开的 main」可罩 —— 遮罩只跟右抽屉。
  const dimmed = rightVisible || (shownLeft && !listFirst && !leftDocked)
  const showPhonePage = !!phonePage && !!renderPhonePage && nativeSpaces && !wide

  {/* 按钮收成左右两组胶囊(Obsidian 式)。顺序不许动:mobile e2e(note-open)靠
      `.mb-topbar .mb-icon-btn` 的第一个拿左抽屉钮 —— 胶囊只是中间多包了一层 div,后代选择器照命中。 */}
  const topbar = (
    <header className="mb-topbar">
      <div className="mb-cap">
        {hasLeft ? (
          <button className="mb-icon-btn" onClick={() => useWorkspace.getState().toggleSidebar('left')} aria-label={tr('lcl.mobile.leftPanel')} aria-expanded={leftVisible}><PanelLeft size={20} /></button>
        ) : <span className="mb-icon-btn mb-icon-btn--ghost" />}
      </div>
      {/* 看法胶囊(viewModes):活动视图登记了就画在两颗胶囊中间,随顶栏一起藏;抽屉盖住主区时不画(那会儿看的是列表)。 */}
      <div className="mb-topbar-spacer">
        {!rightVisible && !(shownLeft && !wide) ? <ViewModeSwitch leafId={activeMainId} inTopbar /> : null}
      </div>
      <div className="mb-cap">
        {hasRight ? (
          <button className="mb-icon-btn" onClick={() => useWorkspace.getState().toggleSidebar('right')} aria-label="right panel"><PanelRight size={20} /></button>
        ) : null}
        <button className="mb-icon-btn mb-tabsbtn" onClick={openTabs} aria-label="tabs">
          <span className="mb-tabcount">{tabCount || 1}</span>
        </button>
        <button className={`mb-icon-btn${moreDot ? ' mb-has-dot' : ''}`} onClick={openMore} aria-label="more"><MoreHorizontal size={20} />{moreDot && <span className="rb-badge rb-dot" aria-hidden="true" />}</button>
      </div>
    </header>
  )

  return (
    // ⚠️ 顶部**不再**在壳上留安全区:内容要画到屏幕最顶端(封面图/网页/白板 edge-to-edge),
    //    躲刘海是浮动胶囊自己的事(.mb-topbar 的 top、抽屉的 padding-top,见 singleColumn.css)。
    //    底部仍留 —— 底部 chrome 分散在各视图里,没法逐个保证自理,收窄爆炸半径。
    // data-native-chrome:原生顶栏在 WebView 之外占位,视图不再给胶囊让 --mb-top(见 singleColumn.css 末尾)。
    // data-nav:两级导航生效时的当前层(list / detail),代码与仪器认它。
    // data-list-first:两级导航生效(不分哪一层)。**样式一律挂在它下面,别挂 [data-nav]**:浏览器按属性名失效,
    //   data-nav 的值每次进出主区都在变,挂在它下面的规则(哪怕只写 [data-nav] 不看值)每次都要重新匹配 ——
    //   其中带 `> :first-child` / `> svg` / `> button` 这类结尾的会把整页样式重算一遍(2026-10-11 实测 28–47ms,
    //   手机上再乘几倍)。只有真要看层级的规则才写 [data-nav='list']。仪器:mobile `npm run emu:perf`。
    // data-native-sheet="open":原生半屏(Compose 画在 WebView 上面,DOM 里看不到)正盖着页面,收起即去掉(shellRef →
    //   nativeSheet.ts bindNativeSheetMark)。和 data-nav 同一类宿主页面属性:判「用户正看着」的代码(插件自己的已读 / 不弹)
    //   遇到它一律算盖着。不是插件 API,也别往它下面挂样式。
    // data-phone-page:手机五格 Dock 的「应用」「我」那一页正盖在壳上(仪器认它;样式只藏浮层,见 singleColumn.css 末尾)。
    <div ref={shellRef} className="mb-shell" data-chrome={chromeOff ? 'off' : undefined} data-native-chrome={nativeChrome ? '' : undefined} data-space={activeSpaceId} data-nav={listFirst ? (shownLeft ? 'list' : 'detail') : undefined} data-list-first={listFirst ? '' : undefined} data-wide={wide ? '' : undefined} data-phone-page={showPhonePage ? phonePage : undefined} style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {/* push 连贯式:左右抽屉都是 .mb-body 内的绝对定位面板,开侧把 main **原尺寸**推向另一边
          (translate 同一宽度,main 不缩放);dim 层盖在被推开的 main 上,点击/反向横滑收回。
          宽屏:左栏 docked 并排(sidecol),右栏滑入但不推 main。 */}
      {/* 「应用」「我」盖着时下面这层既不给读屏、也不给外接键盘(inert),焦点交给那一页 */}
      <div ref={bodyRef} className={`mb-body${!wide && shownLeft ? ' push-left' : ''}${!wide && rightVisible ? ' push-right' : ''}`} aria-hidden={showPhonePage || undefined} inert={showPhonePage || undefined}>
        <Drawer side="left" docked={leftDocked} showFoot page={listFirst} />
        <main ref={mainRef} className="mb-main" onFocusCapture={(event) => { if (isEditable(event.target)) keepDetail() }} onInputCapture={keepDetail}>
          {/* ⚠️ 胶囊顶栏必须住在 .mb-main 里,不能挂在 .mb-shell 上:
              ① push 抽屉的 translate 只打在 .mb-main —— 挂外面胶囊就不跟着内容滑,视觉当场穿帮;
              ② 宽屏 docked 形态左栏(.mb-sidecol)与 main 并排,挂外面的 left:0 会盖到左栏头上。 */}
          {!nativeChrome && topbar}
          <LeafHost />
        </main>
        <div className={`mb-push-dim${dimmed ? ' on' : ''}`} onClick={closeDrawers} />
        <Drawer side="right" />
        {/* Space 作用域的浮层(floatLayer.ts):贴在内容区上,底部锚点让开原生外壳的底栏。 */}
        <SpaceFloatLayer />
      </div>

      {/* 「应用」「我」:盖在壳的第一层上的一整页,页面由平台画(phoneDock.ts 的 installPhonePages);Dock 和顶栏胶囊照旧在。 */}
      {showPhonePage && renderPhonePage && phonePage && <div ref={focusPhonePage} className="mb-phonepage" data-phone-page={phonePage} tabIndex={-1}>{renderPhonePage(phonePage)}</div>}
      {tabsOpen && <TabSheet onClose={() => setTabsOpen(false)} />}
      {moreOpen && <MoreSheet onClose={() => setMoreOpen(false)} />}
    </div>
  )
}
