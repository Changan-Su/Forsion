/** 真画布。这里是**唯一**碰白板引擎的地方,由 ExcalidrawEmbed 经 React.lazy 隔成独立 chunk ——
 *  不含画板的笔记一个字节都不加载。引擎本体走 forkRuntime(<script> 装自托管副本,连 CSS 一起,
 *  原因见那个文件);字体同样自托管(见 ExcalidrawEmbed)。
 *  远端合并(reconcile+restoreElements+updateScene)也必须留在本 chunk 内 —— drawingStore 在启动
 *  bundle 里,绝不能碰引擎;它只经 registerApplier 拿到一个闭包。 */
import { Excalidraw, MainMenu, Footer, serializeAsJSON, restoreElements, newElementWith, CaptureUpdateAction, getCommonBounds } from './forkRuntime'
import { getBoardUiMode, setBoardUiMode, subscribeBoardUiMode, type BoardUiMode } from './boardUiMode'
import { captureFileTools, changedFileTools, readToolSeed } from './fileTools'
import { newPenState, usePenRestore } from './PenRow'
import BoardToolbar, { LINE_MEMBERS, SHAPE_MEMBERS, activateTool, type LineMember, type ShapeMember, type ToolRefs } from './BoardToolbar'
import PanelExtras from './PanelExtras'
import { getToolbarLayout, isDefaultLayout, resetToolbarLayout, subscribeToolbarLayout } from './toolbarOrder'
import { newBoardUi, sameBoardUi, type BoardUi } from './boardUi'
import ViewIsland, { type ViewToggle } from './ViewIsland'
import { useBoardGrid } from './useBoardGrid'
import { installBoardRightPan } from './rightPan'
import { Eye, Grid3x3, Keyboard, Magnet } from 'lucide-react'
import { ShortcutsDialog } from './ShortcutsDialog'
import './viewIsland.css'
import './excalidrawTheme.css' // 引擎 token → LCL 契约(见该文件),随画布 chunk 一起加载
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { UI_ZOOM_EVENT, useNativeChromeExtras } from '@lcl/engine'
import type { ObsidianResetCustomPenState } from '@excalidraw/excalidraw/obsidianTypes'
import type { AppState, ExcalidrawInitialDataState, ExcalidrawImperativeAPI, BinaryFileData } from '@excalidraw/excalidraw/types'
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { reconcileElements, sameElements, type SceneElement, type SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { registerMessages, useI18n } from '../../../i18n'
import {
  clampViewport,
  elementBounds,
  pageRange,
  pageRect,
  paperSize,
  reflowPoint,
  PAPER_IDS,
  type BoardSettings,
  type Bounds,
} from '@amadeus-shared/excalidraw/board'
import { reducedMotion } from '@lcl/engine/spring'

registerMessages({
  'excalicanvas.addPage': { zh: '＋ 新建页面', en: '+ New page' },
  'excalicanvas.delBlankPage': { zh: '删掉这张空白页', en: 'Delete this blank page' },
  'excalicanvas.modeFull': { zh: '常规', en: 'Standard' },
  'excalicanvas.modeCompact': { zh: '紧凑', en: 'Compact' },
  'excalicanvas.paper': { zh: '纸张', en: 'Paper' },
  'excalicanvas.paperNone': { zh: '无限', en: 'Infinite' },
  'excalicanvas.portrait': { zh: '纵向', en: 'Portrait' },
  'excalicanvas.landscape': { zh: '横向', en: 'Landscape' },
  'excalicanvas.flow': { zh: '页面排布', en: 'Page layout' },
  'excalicanvas.flowV': { zh: '上下', en: 'Top to bottom' },
  'excalicanvas.flowH': { zh: '左右', en: 'Left to right' },
  'excalicanvas.uiMode': { zh: '属性面板', en: 'Properties panel' },
  'excalicanvas.allBoards': { zh: '所有白板', en: 'All boards' },
  'excalicanvas.toolbar': { zh: '工具栏', en: 'Toolbar' },
  'excalicanvas.resetOrder': { zh: '恢复默认顺序', en: 'Reset to default order' },
  // 引擎那句(hints.canvasPanning)教的是鼠标中键 / 空格拖动;触屏上换这句(见 data-touch-hint)
  'excalicanvas.panHintTouch': { zh: '双指拖动或捏合，移动和缩放画布', en: 'Drag or pinch with two fingers to move and zoom' },
})

/** 线距小于这个屏幕像素就不画:再密就是一片糊(excalidraw 自带网格同款下限)。 */
const MIN_VISIBLE_PX = 4
/** Android 宽屏:标题胶囊被封顶到比这还窄(dp,左钮 + 三四个字)就不封了,菜单钮与工具岛整排退到胶囊下面。 */
const CAP_FLOOR = 120
/** 胶囊宽度探针(见 fit):--nc-capl-w / --nc-capr-w 由 mobile/src/nativeChrome.ts 写在 [data-nc-caps] 上,别处为 0。 */
const CAP_PROBE: React.CSSProperties = {
  position: 'absolute', top: 0, left: 0, visibility: 'hidden', pointerEvents: 'none',
  width: 'calc(var(--nc-capl-w, 0) * 1px)', height: 'calc(var(--nc-capr-w, 0) * 1px)',
}
const V_GRAD = 'linear-gradient(90deg, var(--amx-grid-line) 0 1px, transparent 1px)'
const H_GRAD = 'linear-gradient(180deg, var(--amx-grid-line) 0 1px, transparent 1px)'

const clampNum = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)
const mod = (a: number, n: number): number => ((a % n) + n) % n

/** Esc 来自正在打字的地方(文字编辑框、数字框、可编辑区)= 结束编辑,不是退全屏。复选框 / 滑杆这类 input 不算。 */
const NON_TEXT_INPUT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image'])
function isTextEntry(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  if (t instanceof HTMLInputElement) return !NON_TEXT_INPUT.has(t.type)
  return t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable
}

/** 无限画布的「适配全图」。引擎的 zoomToFit 按整块画布算,内容会顶进浮动的工具岛 / 汉堡菜单 / 侧栏钮 / 底栏
 *  下面(走查 P2-4)—— 先扣掉这几条带再适配。放大上限 2,同引擎(zoomToFitMaxLevel)。 */
function fitInsets(a: ExcalidrawImperativeAPI, host: HTMLElement, st: AppState): void {
  // 用引擎自己的包围盒:elementBounds 只取 x + width,箭头 / 线的点往负方向走时会算错
  const [minX, minY, maxX, maxY] = getCommonBounds(a.getSceneElements())
  const hb = host.getBoundingClientRect()
  const k = hb.width ? st.width / hb.width : 1 // DOM 尺寸 → 画布 CSS px(宿主带 UI 缩放补偿时两者不同)
  const tops = [...host.querySelectorAll('.App-menu_top > *')].map((e) => e.getBoundingClientRect()).filter((r) => r.height)
  const foot = host.querySelector('.layer-ui__wrapper__footer-left')?.getBoundingClientRect()
  const GAP = 16
  const top = (tops.length ? Math.max(...tops.map((r) => r.bottom)) - hb.top : 64) * k + GAP
  const bottom = (foot?.height ? hb.bottom - foot.top : 56) * k + GAP
  const side = 24
  const w = st.width - 2 * side
  const h = st.height - top - bottom
  if (w <= 0 || h <= 0) return void a.zoomToFit()
  const zoom = clampNum(Math.min(w / Math.max(1, maxX - minX), h / Math.max(1, maxY - minY)), 0.1, 2)
  a.updateScene({
    appState: {
      scrollX: (side + w / 2) / zoom - (minX + maxX) / 2,
      scrollY: (top + h / 2) / zoom - (minY + maxY) / 2,
      zoom: { value: zoom as AppState['zoom']['value'] },
    },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
}

/** 往引擎自己的 DOM 里插一个挂点,并在引擎重挂那块 DOM 时**自动补回去**。
 *  ⚠️ 只插一次是不够的:属性面板每换一次工具就整块重建,工具栏在切换面板形态时也会重建 ——
 *     插一次的锚点第二次就不在了(症状:换个工具笔排就没了,再也回不来)。 */
function useEngineAnchor(root: Element | null, selector: string, cls: string): HTMLElement | null {
  const [node, setNode] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!root) return
    let cur: HTMLElement | null = null
    const ensure = (): void => {
      const host = root.querySelector(selector)
      if (!host) {
        if (cur) {
          cur.remove()
          cur = null
          setNode(null)
        }
        return
      }
      if (cur && cur.parentElement === host) return // 已经在位:零动作,免得自己触发自己
      cur?.remove()
      const el = document.createElement('div')
      el.className = cls
      host.insertBefore(el, host.firstChild)
      cur = el
      setNode(el)
    }
    ensure()
    const mo = new MutationObserver(ensure)
    mo.observe(root, { childList: true, subtree: true })
    return () => {
      mo.disconnect()
      cur?.remove()
      setNode(null)
    }
  }, [root, selector, cls])
  return node
}

/** 引擎的弹层(汉堡菜单 / ⋮ / 取色器 / 对话框)不在画布里 —— `useCreatePortalContainer` 不给
 *  `parentSelector` 就 `document.body.appendChild(<div class="excalidraw">)`。后果实测两条:
 *   ① 它在 `.tangu-lovable .amx-boardhost` 作用域外 → 主题桥够不着(字体/圆角/配色全是引擎原样);
 *   ② 它在画布的 zoom 反补偿外 → 端级界面缩放≠100% 时整体错位并被放大(实测 zoom=1.1 偏 27px)。
 *  这里给它打上标记类(供 excalidrawTheme.css 取色)并跟着做同一份 zoom 补偿。 */
function useBoardPortalRoots(zoom: string): void {
  useEffect(() => {
    // ⚠️ 引擎那个 hook 每次主题/形态变化都 `el.className = ""` 再重新加一遍类 —— 只打一次标记
    //    会被它抹掉(表现:切一次深浅色,弹层的皮就掉回引擎原样)。所以每个根还要单独盯 class。
    const watched = new Map<HTMLElement, MutationObserver>()
    const mark = (el: HTMLElement): void => {
      if (!el.classList.contains('amx-board-portal')) el.classList.add('amx-board-portal')
      if (el.style.zoom !== zoom) el.style.zoom = zoom
    }
    const tag = (n: Node): void => {
      if (!(n instanceof HTMLElement) || !n.classList.contains('excalidraw')) return
      if (n.closest('.amx-boardhost')) return // 画布本体,不是弹层
      mark(n)
      if (watched.has(n)) return
      const ob = new MutationObserver(() => mark(n))
      ob.observe(n, { attributes: true, attributeFilter: ['class', 'style'] })
      watched.set(n, ob)
    }
    for (const el of [...document.body.children]) tag(el)
    const mo = new MutationObserver((recs) => {
      for (const r of recs) {
        for (const n of r.addedNodes) tag(n)
        for (const n of r.removedNodes) {
          if (n instanceof HTMLElement && watched.has(n)) {
            watched.get(n)?.disconnect()
            watched.delete(n)
          }
        }
      }
    })
    mo.observe(document.body, { childList: true })
    return () => {
      mo.disconnect()
      for (const ob of watched.values()) ob.disconnect()
    }
  }, [zoom])
}

export default function ExcalidrawCanvas({
  initialData,
  initialTools,
  initialViewport,
  onViewportChange,
  theme,
  langCode,
  settings,
  onSettings,
  onSceneChange,
  registerApplier,
  viewMode = false,
  preview = false,
}: {
  initialData: ExcalidrawInitialDataState
  initialTools?: Record<string, unknown>
  initialViewport?: { x: number; y: number; z: number } | null
  onViewportChange?: (view: { x: number; y: number; z: number }) => void
  theme: 'light' | 'dark'
  langCode: string
  settings: BoardSettings
  /** 只传**改动的字段**:两次点击间设置还没落盘,传整份会把上一次改回去(见 drawingStore.setSettings)。 */
  onSettings: (patch: Partial<BoardSettings>) => void
  onSceneChange: (readScene: () => string, penDown: boolean) => void
  /** drawingStore 的远端应用器挂钩:外部变更(watcher/SSE)到达时把远端场景元素级合并进活画布。 */
  registerApplier?: (fn: (remote: SceneLike) => void) => () => void
  /** 只读(公开分享页):引擎的 viewModeEnabled —— 能平移缩放看,不能画;onSceneChange 也不会因用户操作而来。 */
  viewMode?: boolean
  /** Desk 磁贴的只读缩略:引擎界面全收(CSS 按 data-preview),尺寸 / 内容一变就重新适配全图。 */
  preview?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const gridRefs = useRef<(HTMLDivElement | null)[]>([])
  const matteRef = useRef<HTMLDivElement>(null)
  const addBeforeRef = useRef<HTMLDivElement>(null)
  const addAfterRef = useRef<HTMLDivElement>(null)
  const clamping = useRef(false)
  const [layerHost, setLayerHost] = useState<HTMLElement | null>(null)
  /** 内容包围盒 → 该渲染哪几页。**两头各多留一张空白页**,所以往上/往下都永远还有一张能接着画。 */
  const [bounds, setBounds] = useState<Bounds | null>(null)
  // memo 住:range 是 layout 的依赖,每次渲染换个新对象会让下面那条 effect 白跑一遍
  const range = useMemo(() => (paperSize(settings) ? pageRange(settings, bounds) : { min: 0, max: 0 }), [settings, bounds])
  const pages = useMemo(() => Array.from({ length: range.max - range.min + 1 }, (_, i) => range.min + i), [range])
  /** 内容 + 第 0 页决定的**页数下限**:删页按钮删到这儿就到底了,再删会把已画的东西甩到页外。 */
  const floor = useMemo(() => pageRange({ ...settings, pageFirst: 0, pageLast: 0 }, bounds), [settings, bounds])
  const uiMode = useSyncExternalStore(subscribeBoardUiMode, getBoardUiMode, getBoardUiMode)
  // 笔 / 合并按钮的「最近用过哪个成员」都归**画布**持有:工具栏与属性面板都是 portal 进引擎 DOM 的,
  // 引擎一重挂它们就卸载重建,ref 放在组件里必然归零(上一轮 Codex 抓到的就是这个 bug 类)。
  const [seed] = useState(() => readToolSeed(initialTools, initialData))
  const penState = useRef(newPenState(seed.pen, seed.parkedPen))
  const groupState = useRef(seed.group)
  const previousTools = useRef<Record<string, unknown> | null>(null)
  const toolRefs: ToolRefs = useMemo(() => ({ pen: penState, group: groupState }), [])
  // 我们自建的 UI 需要的那一小片 appState(为什么不是整份见 boardUi.ts)
  const [ui, setUi] = useState<BoardUi>(newBoardUi)
  // 最近一次按下的是不是鼠标(Pad 接了鼠标照旧给引擎原句)。还没按过 = 看设备的主指针。
  const [mouse, setMouse] = useState(() => !window.matchMedia('(pointer: coarse)').matches)
  const [hostZoom, setHostZoom] = useState('')
  const [root, setRoot] = useState<Element | null>(null)
  const toolbarAnchor = useEngineAnchor(root, '.App-toolbar', 'amx-toolbar-slot')
  // ⚠️ 必须限定 `.Island >`:外面还套着一层同名的 `section.selected-shape-actions`(它是**整列**的
  //    容器,包含常规档那张岛),而 querySelector 逗号选择器按**文档顺序**取,不按写的顺序 ——
  //    不限定就锚在外层 section 上,笔排会飘在面板岛外面、被岛盖住(实测)。
  //    手机档又不一样:类名落在 Island **自己**身上(`Island.compact-shape-actions.mobile-shape-actions`),
  //    没有 `.Island > .compact-shape-actions` 这层 —— 第三条选择器就是给它的。
  const panelAnchor = useEngineAnchor(
    root,
    '.Island > .selected-shape-actions, .Island > .compact-shape-actions, .Island.compact-shape-actions',
    'amx-panel-slot',
  )
  useBoardPortalRoots(hostZoom)
  usePenRestore(api, ui.tool, ui.snapshot, penState)
  const grid = useBoardGrid(api, ui, settings, onSettings, hostRef)

  /** 视图岛的四个开关。直接改 appState,**不传受控 prop**(传了引擎对应的快捷键 / 右键项就失效)。
   *  吸附至对象与引擎网格互斥 —— 照抄引擎 actionToggleObjectsSnapMode 的那条;纸张模式的覆盖层不吸附,不受影响。 */
  const toggleView = useCallback(
    (k: ViewToggle): void => {
      if (!api) return
      const st = api.getAppState()
      const appState: Partial<AppState> =
        k === 'snap'
          ? { objectsSnapModeEnabled: !st.objectsSnapModeEnabled, ...(st.objectsSnapModeEnabled ? {} : { gridModeEnabled: false }) }
          : k === 'view'
            ? { viewModeEnabled: !st.viewModeEnabled }
            : k === 'zen'
              ? { zenModeEnabled: !st.zenModeEnabled }
              : { penMode: !st.penMode }
      api.updateScene({ appState: appState as AppState, captureUpdate: CaptureUpdateAction.NEVER })
    },
    [api],
  )

  /** 全屏 = 窗口进系统全屏 + 白板盖住 App 外框。⚠️ 不能对白板元素本身 requestFullscreen:引擎的弹层
   *  (取色器、菜单)挂在 body 上,会被挡在全屏外面。浏览器会自己吃掉 Esc 退系统全屏(只能听 fullscreenchange);
   *  Electron 不一定,拿不到系统全屏时更没人管 —— 所以 Esc 也自己听一份。 */
  const [full, setFull] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  /** 进全屏那一下,白板铺满窗口、视图岛跟着左下角挪走,指针底下就没有按钮了 —— 在刚才那颗按钮的位置
   *  放一枚「退出全屏」胶囊(几秒后淡出),「点一下进、再点一下出」照样成立(走查 P2-3)。 */
  const [fullHint, setFullHint] = useState<{ x: number; y: number } | null>(null)
  // 「减少动态效果」下全局把动画压成 0.001ms,onAnimationEnd 会立刻卸掉胶囊 → 那档改用计时器,CSS 那边去掉动画
  useEffect(() => {
    if (!fullHint || !reducedMotion()) return
    const id = window.setTimeout(() => setFullHint(null), 3000)
    return () => window.clearTimeout(id)
  }, [fullHint])
  const fullRef = useRef(full)
  fullRef.current = full
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const toggleFull = useCallback((): void => {
    if (full) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      setFull(false)
      return
    }
    const r = hostRef.current?.querySelector('[data-view="full"]')?.getBoundingClientRect()
    setFullHint(r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight - 36 })
    setFull(true)
    // ponytail: 拿不到系统全屏(安卓 WebView / 权限)时退化成只盖住 App 外框,不报错。
    // 请求是异步的:落地前用户已经退出 / 关掉了白板,落地后马上退回去,别把窗口留在全屏里
    void document.documentElement.requestFullscreen?.()
      .then(() => {
        if (!alive.current || !fullRef.current) void document.exitFullscreen().catch(() => {})
      })
      .catch(() => {})
  }, [full])
  useEffect(() => {
    if (!full) return
    const onChange = (): void => {
      if (!document.fullscreenElement) setFull(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // 写字 / 填数字时的 Esc 是「结束编辑」,不是退全屏(走查 P2-2)
      if (isTextEntry(e.target)) return
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      setFull(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      window.removeEventListener('keydown', onKey)
    }
  }, [full])
  // 卸载(关标签 / 切 Space)时还在全屏 → 把窗口也放回来
  useEffect(() => () => {
    if (fullRef.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }, [])
  const phone = api?.getEditorInterface().formFactor === 'phone'

  // 合并按钮记住「最近用过的成员」。键盘直接按 r/d/o/a/l 也算 —— 所以只能盯 appState,不能只在点击时记。
  useEffect(() => {
    if ((SHAPE_MEMBERS as readonly string[]).includes(ui.tool)) groupState.current.shape = ui.tool as ShapeMember
    if ((LINE_MEMBERS as readonly string[]).includes(ui.tool)) groupState.current.line = ui.tool as LineMember
  }, [ui.tool])

  /** 数字键按**中段的当前顺序**重映射(拖动改顺序 = 改快捷键)。
   *  ⚠️ 必须 window 捕获阶段 + stopImmediatePropagation:引擎自己也绑了 1..0,不截住就两边都动。
   *  只在事件确实落在本画布内时接管,否则会把整个 App 的数字键都吃掉。 */
  useEffect(() => {
    if (!api) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || !/^[0-9]$/.test(e.key)) return
      const el = hostRef.current?.querySelector('.excalidraw')
      const tgt = e.target as HTMLElement | null
      if (!el || !tgt || !el.contains(tgt)) return
      if (tgt.isContentEditable || tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA') return // 正在打字
      const id = getToolbarLayout().mid[e.key === '0' ? 9 : Number(e.key) - 1]
      if (!id) return
      e.preventDefault()
      e.stopImmediatePropagation()
      activateTool(id, api, toolRefs)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [api, toolRefs])

  // 属性面板形态。引擎自己也会回调 host.getPreferredUIMode()(见 forkRuntime),但那只在它下次重排时读到;
  // 这里显式推一把,勾完立刻变形。
  useEffect(() => {
    api?.setDesktopUIMode(uiMode)
  }, [api, uiMode])

  useEffect(() => {
    if (!api || !registerApplier) return
    return registerApplier((remote) => {
      const live = api.getSceneElementsIncludingDeleted() as unknown as SceneElement[]
      const merged = reconcileElements(live, remote.elements ?? [])
      if (sameElements(merged, live)) return // 已收敛:零动作,斩断「合并→onChange→写盘→回声」链
      const restored: readonly OrderedExcalidrawElement[] = restoreElements(merged as unknown as OrderedExcalidrawElement[], null)
      // The pointer handler mutates the original freedraw until lift. Restoring
      // an unrelated remote edit must keep that same object in the live scene.
      const active = api.getAppState().newElement
      const keepActive = active?.type === 'freedraw' && merged.includes(active as unknown as SceneElement)
      api.updateScene({
        elements: keepActive ? restored.map(el => el.id === active.id ? active : el) : restored,
        captureUpdate: CaptureUpdateAction.NEVER, // 远端笔画不进本端 undo 栈
      })
      const files = Object.values(remote.files ?? {})
      if (files.length) api.addFiles(files as BinaryFileData[])
    })
  }, [api, registerApplier])

  // 纸张/网格两层 portal 进 <Excalidraw> 内部(见 amadeus-host.css 的长注释):
  // - 载体用 display:contents,**不能**是个带 z-index 的盒子 —— 那会新建层叠上下文,网格的
  //   mix-blend-mode 就只在容器内部混合,画布看不见,网格立刻退化成一层灰蒙。
  // - 插在最前:z-index 3 压过两张画布(1/2),而 DOM 靠前让位给 wysiwyg(3)与 UI(4)。
  // ⚠️ 必须挂在 [api] 上而不是 []:<Excalidraw> 首帧渲染的是 LoadingMessage(等语言包),
  //    `.excalidraw` 那一刻**还不在 DOM 里** —— mount 时查一次必然落空,两层从此永不出现。
  //    excalidrawAPI 回调是在真 App 挂载后才来的,拿它当「DOM 就绪」的信号。
  useEffect(() => {
    const el = api && hostRef.current?.querySelector('.excalidraw')
    if (!el) return
    const node = document.createElement('div')
    node.style.display = 'contents'
    el.insertBefore(node, el.firstChild)
    setLayerHost(node)
    setRoot(el)
    return () => {
      node.remove()
      setLayerHost(null)
      setRoot(null)
    }
  }, [api])

  const layout = useCallback(
    (st: Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>) => {
      const matte = matteRef.current
      const grids = gridRefs.current.filter((g): g is HTMLDivElement => !!g)
      if (!matte || !grids.length) return
      const z = st.zoom.value
      const paper = paperSize(settings)
      const vStep = settings.gridV * z
      const hStep = settings.gridH * z

      // 网格铺法:有纸张时每层就是一整页 → 页内从 0 起铺;无限画布时整屏铺、按滚动取模。
      const bg: string[] = []
      const bs: string[] = []
      const bp: string[] = []
      const ox = paper || vStep < MIN_VISIBLE_PX ? 0 : mod(st.scrollX * z, vStep)
      const oy = paper || hStep < MIN_VISIBLE_PX ? 0 : mod(st.scrollY * z, hStep)
      if (vStep >= MIN_VISIBLE_PX) {
        bg.push(V_GRAD)
        bs.push(`${vStep}px 100%`)
        bp.push(`${ox}px 0px`)
      }
      if (hStep >= MIN_VISIBLE_PX) {
        bg.push(H_GRAD)
        bs.push(`100% ${hStep}px`)
        bp.push(`0px ${oy}px`)
      }
      for (const g of grids) {
        g.style.backgroundImage = bg.join(', ')
        g.style.backgroundSize = bs.join(', ')
        g.style.backgroundPosition = bp.join(', ')
        // 淡化网格 = 直接调这层的 opacity(混合前先按 alpha 衰减,正好就是「线变淡」)。
        // 自身 opacity 不影响 mix-blend-mode —— 被禁的是拿**父容器**造层叠上下文。
        g.style.opacity = settings.gridOpacity >= 100 ? '' : String(settings.gridOpacity / 100)
        // 没网格但有纸张时也要留着:那圈 1px box-shadow 就是纸边。
        g.style.display = bg.length || paper ? '' : 'none'
      }

      if (!paper) {
        Object.assign(grids[0].style, { left: '0px', top: '0px', width: '100%', height: '100%' })
        matte.style.display = 'none'
        return
      }
      // 「新建页面」贴在页带两端外侧的余量里(钳制留了 6% 的余量,所以滚得到)
      const put = (el: HTMLDivElement | null, r: { x: number; y: number; w: number; h: number }, after: boolean): void => {
        if (!el) return
        const l = (r.x + st.scrollX) * z
        const ty = (r.y + st.scrollY) * z
        const pad = 22
        const ax = settings.flow === 'h' ? (after ? l + r.w * z + pad : l - pad) : l + (r.w * z) / 2
        const ay = settings.flow === 'h' ? ty + (r.h * z) / 2 : after ? ty + r.h * z + pad : ty - pad
        el.style.left = `${ax}px`
        el.style.top = `${ay}px`
      }
      // viewportX = (sceneX + scrollX) * zoom
      const holes: string[] = []
      for (let i = 0; i < grids.length; i++) {
        const r = pageRect(settings, range.min + i)
        if (!r) continue
        const l = (r.x + st.scrollX) * z
        const ty = (r.y + st.scrollY) * z
        const w = r.w * z
        const h = r.h * z
        Object.assign(grids[i].style, { left: `${l}px`, top: `${ty}px`, width: `${w}px`, height: `${h}px` })
        holes.push(`M${l.toFixed(1)} ${ty.toFixed(1)}H${(l + w).toFixed(1)}V${(ty + h).toFixed(1)}H${l.toFixed(1)}Z`)
      }
      const firstR = pageRect(settings, range.min)
      const lastR = pageRect(settings, range.max)
      if (firstR) put(addBeforeRef.current, firstR, false)
      if (lastR) put(addAfterRef.current, lastR, true)
      matte.style.display = ''
      // evenodd 挖洞:洞被裁掉 → 不参与命中测试,事件穿到画布;洞外保留 → 事件被本层吃掉 = 越界不可画。
      // ⚠️ 多页必须用 path() 而不是 polygon():polygon() 只有一条子路径,挖不出第二个洞。
      // ponytail: 拦的是**起手**。从纸内起手再拖出界,指针已被 excalidraw 捕获(它监听 window),
      //   那一笔仍会越过纸边(视觉上被遮罩盖住,数据里越界)。真要一刀切,得按纸张裁剪元素包围盒 ——
      //   那是在改用户内容,没做。
      matte.style.clipPath = `path(evenodd,"M0 0H${matte.offsetWidth}V${matte.offsetHeight}H0Z ${holes.join(' ')}")`
    },
    [settings, range],
  )

  /** 纸张硬边界:算在 board.clampViewport(纯函数,board.test.ts 钉死不动点),这里只负责下发。
   *  返回**钳制后**的视口(没越界就原样返回),调用方拿它去排层。
   *  ⚠️ 必须**同步**下发,不许等下一帧:等一帧 = 越界的那一帧真的画出去了,贴着纸边推的时候
   *     就是一路「推出去→弹回来」的闪烁拖影。同理层也得用钳制后的值排,否则层自己先漂出去。 */
  const clampView = useCallback(
    (view: { scrollX: number; scrollY: number; zoom: AppState['zoom'] }) => {
      if (!api || clamping.current) return view // 正在下发,别自激
      const st = api.getAppState()
      // ⚠️ 按着鼠标时绝不纠偏:excalidraw 是按**当下的** scrollX/zoom 把指针换算成场景坐标的,
      //    半途改视口 = 正在画的那一笔从光标底下滑开(表现就是「光标和实际作用位置偏移」)。
      //    松手后 cursorButton 翻回 up 会再来一次事件,那时补纠。
      if (st.cursorButton === 'down') return view
      const next = clampViewport(settings, { scrollX: view.scrollX, scrollY: view.scrollY, zoom: view.zoom.value, width: st.width, height: st.height }, bounds)
      if (!next) return view
      clamping.current = true
      try {
        api.updateScene({
          appState: { scrollX: next.scrollX, scrollY: next.scrollY, zoom: { value: next.zoom as AppState['zoom']['value'] } },
          captureUpdate: CaptureUpdateAction.NEVER, // 视口纠偏不进 undo 栈
        })
      } finally {
        clamping.current = false
      }
      return { scrollX: next.scrollX, scrollY: next.scrollY, zoom: { value: next.zoom } as AppState['zoom'] }
    },
    [api, settings, bounds],
  )

  /** 页数由内容自己长出来:内容占到哪,两头各留一张空白页(见 board.pageRange)。 */
  const syncRange = useCallback(
    (els: readonly { x: number; y: number; width?: number; height?: number; isDeleted?: boolean }[]) => {
      const b = elementBounds(els)
      setBounds((cur) =>
        cur && b && cur.minX === b.minX && cur.minY === b.minY && cur.maxX === b.maxX && cur.maxY === b.maxY ? cur : b,
      )
    },
    [],
  )

  /** Restore only after content and real host dimensions are ready. A Space switch remounts this
   * canvas; fitting on every mount discarded the user's camera. New boards use 100%, with distant
   * content centered so opening an imported drawing doesn't present an empty origin. */
  const fitState = useRef<'loading' | 'pending' | 'done'>('loading')
  const tryFit = useCallback(
    (a: ExcalidrawImperativeAPI) => {
      const host = hostRef.current
      if (fitState.current !== 'pending' || !host?.offsetWidth || !host.offsetHeight) return
      const st = a.getAppState()
      fitState.current = 'done'
      const els = a.getSceneElements()
      const b = elementBounds(els)
      const [minX, minY, maxX, maxY] = getCommonBounds(els)
      const page = pageRect(settings, pageRange(settings, b).min)
      // Desk 磁贴要整张(纸张模式也不止第一页),按全部内容适配。
      if (preview) {
        if (els.length) fitInsets(a, host, st)
        return
      }
      const imported = initialData.appState
      const importedZoom = imported?.zoom?.value
      const remembered = initialViewport ?? (importedZoom && Number.isFinite(importedZoom)
        ? { x: imported?.scrollX ?? 0, y: imported?.scrollY ?? 0, z: clampNum(importedZoom, 0.1, 30) } : null)
      const zoom = remembered?.z ?? 1
      const v = { scrollX: remembered?.x ?? (page ? (st.width - page.w) / 2 - page.x : b ? st.width / 2 - (minX + maxX) / 2 : 0),
        scrollY: remembered?.y ?? (page ? -page.y + 48 : b ? st.height / 2 - (minY + maxY) / 2 : 0), zoom, width: st.width, height: st.height }
      const c = clampViewport(settings, v, b) ?? v
      a.updateScene({
        appState: { scrollX: c.scrollX, scrollY: c.scrollY, zoom: { value: c.zoom as AppState['zoom']['value'] } },
        captureUpdate: CaptureUpdateAction.NEVER,
      })
    },
    [settings, initialViewport, initialData, preview],
  )

  // Desk 磁贴(preview):缩略图永远是整张 —— 磁贴尺寸变了、或者远端改动让内容范围变了,就重新适配一次。
  useEffect(() => {
    const host = hostRef.current
    if (!preview || !api || !host) return
    const refit = (): void => { fitState.current = 'pending'; requestAnimationFrame(() => tryFit(api)) }
    const ro = new ResizeObserver(refit)
    ro.observe(host)
    let last = ''
    const off = api.onChange((elements) => {
      const key = JSON.stringify(elementBounds(elements))
      if (key !== last) { last = key; refit() }
    })
    return () => { ro.disconnect(); off() }
  }, [preview, api, tryFit])

  /** 换排布方向 = **搬用户内容**:每个元素跟着它所在的那一页走,页内偏移不变。
   *  进 undo 栈(IMMEDIATELY),后悔了 ⌘Z 就能回去。首次挂载不跑 —— 只认真正的切换。 */
  const prevFlow = useRef(settings.flow)
  useEffect(() => {
    const from = prevFlow.current
    const to = settings.flow
    prevFlow.current = to
    if (from === to || !api || !settings.paper) return
    const els = api.getSceneElements()
    if (!els.length) return
    api.updateScene({
      elements: els.map((el) => {
        const p = reflowPoint(settings, from, to, el.x, el.y)
        return p.x === el.x && p.y === el.y ? el : newElementWith(el, { x: p.x, y: p.y })
      }),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
  }, [api, settings])

  // 改设置后画布本身没动,onChange/onScrollChange 都不会来 —— 主动重排一次(顺带算一遍页数)。
  useEffect(() => {
    if (!api || !layerHost) return
    syncRange(api.getSceneElements())
    layout(clampView(api.getAppState()))
  }, [api, layerHost, layout, clampView, syncRange])

  // ⚠️ 端级 UI 缩放(uiZoom 的 body `zoom`)会把 excalidraw 的指针换算整个带偏:它拿
  //    getBoundingClientRect() 的值当 CSS 像素用,而 rect 已经被 zoom 缩放过 →
  //    落点误差 = 位置 × (zoom-1)/zoom(实测 zoom=1.1 时 500px 处偏 45px,且离原点越远越大)。
  //    我们自己的层用的是**未缩放的局部 px**,是对的,于是层和内容也就对不上了。
  //    修:在画布容器上反向抵消祖先的 zoom,让 excalidraw 永远跑在 zoom=1 的坐标系里。
  //    代价:白板自带 UI 不跟随 App 的界面缩放 —— 它有自己的画布缩放,可接受。
  //
  //    ⚠️⚠️ 2026-08-14:光标偏移的真凶就在这条 effect 的**触发时机**。`Element.currentCSSZoom`
  //    规范规定「元素未参与渲染时返回 1」—— 白板挂在 Dockview 面板里,如果那一刻面板是隐藏的
  //    (后台 tab / 切换动画中),读到的就是 1,补偿被跳过;而唯一的重算信号 UI_ZOOM_EVENT 只在
  //    用户**改**缩放时才发,面板露出来时没人再算一遍 → 这块画布从此一直偏。
  //    修:ResizeObserver 也当信号(元素从隐藏变可见必然过一次 resize),并且只在值真变了才写
  //    style,避免自己触发自己。补偿值同时给弹层用(见 useBoardPortalRoots)。
  const syncZoom = useCallback((): void => {
    const el = hostRef.current
    if (!el) return
    const z = (el.parentElement as (HTMLElement & { currentCSSZoom?: number }) | null)?.currentCSSZoom ?? 1
    const next = Math.abs(z - 1) > 1e-6 ? String(1 / z) : ''
    if (el.style.zoom !== next) el.style.zoom = next
    setHostZoom((cur) => (cur === next ? cur : next))
  }, [])

  useEffect(() => {
    syncZoom()
    window.addEventListener(UI_ZOOM_EVENT, syncZoom)
    return () => window.removeEventListener(UI_ZOOM_EVENT, syncZoom)
  }, [syncZoom])

  // 画布尺寸变了(分栏拖动/窗口缩放),纸张的居中与钳制都得重算 —— 这条既不走 onChange 也不走 onScrollChange。
  useEffect(() => {
    const el = hostRef.current
    if (!el || !api || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      syncZoom() // 从隐藏变可见的那一下:currentCSSZoom 这才有真值(见上面那条 effect 的长注释)
      layout(clampView(api.getAppState()))
      // 引擎自己的 ResizeObserver 未必排在这条前面,等一帧它的 width/height 才是新的
      if (fitState.current === 'pending') requestAnimationFrame(() => tryFit(api))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [api, layout, clampView, syncZoom, tryFit])

  // Android 宽屏原生外壳下,菜单钮 + 工具岛挪进胶囊那一排(base.css ⑦,方案 A2)。三档全按几何算,不量溢出 ——
  // 标题胶囊的宽要原生走一趟才回来,量到的总是上一拍的:
  //   · capMax = 一排按最小间距排满时标题胶囊最多占多宽(12 + 胶囊 + 8 + 菜单钮 + 8 + 工具岛 + 8 + 右胶囊 + 12 = 白板宽),
  //     报给原生封顶、长标题省略号截断。算式里没有胶囊此刻的宽,一趟就收敛。
  //   · 'off':上限不到 CAP_FLOOR → 菜单钮与工具岛退回引擎自己那一排、挪到胶囊下面,不封顶。只看上限、不看胶囊报回来的宽:
  //     原生还没报(0)或报的是被我们封过的宽,拿它比都会把 30dp 这种上限放过去,胶囊从此窄过左钮(Codex 评审 P2)。
  //     ponytail: 标题本来就短于 CAP_FLOOR、上限又落在两者之间时也退到下面(放得下也退),这条窄带不值得多一层判断。
  //   · 'gap':工具岛放主区正中会碰到菜单钮(或右胶囊)→ 改在菜单钮右缘与右胶囊左缘之间的空当里居中,不一点点地让。
  //   · 都不是:主区正中。
  // 看白板根(旋转 / 开合左栏)、工具岛(工具栏改了顺序 / 增删)、两颗胶囊的宽(capProbeRef)。
  // 白板根里净缩放恒为 1(syncZoom 反向抵消了界面缩放):视口 px = 白板里的 px = dp。
  const [capMax, setCapMax] = useState(0)
  const capProbeRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = hostRef.current
    if (!el || !api || typeof ResizeObserver === 'undefined') return
    const fit = (): void => {
      el.removeAttribute('data-cap-row')
      const top = el.closest(".mb-shell[data-native-chrome][data-wide] .mb-main > .mb-view[data-view='amadeus-drawing']") && el.querySelector<HTMLElement>('.App-menu_top')
      const island = top && top.querySelector<HTMLElement>(':scope > .shapes-section')
      const menu = top && top.querySelector<HTMLElement>('.main-menu-trigger')
      const w = el.getBoundingClientRect().width
      if (!top || !island || !menu || !w) { setCapMax(0); return }
      const css = getComputedStyle(el)
      const capL = Number(css.getPropertyValue('--nc-capl-w')) || 0
      const capR = Number(css.getPropertyValue('--nc-capr-w')) || 0
      const iw = island.getBoundingClientRect().width
      const mw = menu.getBoundingClientRect().width
      const max = Math.floor(w - capR - iw - mw - 48)
      if (max < CAP_FLOOR) { el.dataset.capRow = 'off'; setCapMax(0); return }
      setCapMax(max)
      const menuEnd = 12 + Math.min(capL, max) + 8 + mw
      if (menuEnd + 8 > (w - iw) / 2 || (w + iw) / 2 > w - 12 - capR - 16) el.dataset.capRow = 'gap'
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    const island = el.querySelector('.App-menu_top > .shapes-section')
    if (island) ro.observe(island)
    if (capProbeRef.current) ro.observe(capProbeRef.current)
    return () => { ro.disconnect(); setCapMax(0) }
  }, [api])
  useNativeChromeExtras(capMax > 0 ? { where: 'main', capLeftMax: capMax } : null)

  // 空白处右键按住拖 = 平移、没拖松开才弹引擎的画布菜单(10-24 三张画布统一,做法与边界见 rightPan.ts)
  useEffect(() => {
    const el = hostRef.current
    if (!el || !api) return
    return installBoardRightPan(el, api)
  }, [api])

  return (
    // data-nc-caps:Android 原生外壳往这里写两颗顶部胶囊的宽(mobile/src/nativeChrome.ts),宽屏时白板顶上那一排要绕开它们(base.css)。
    // data-touch-hint:提示条此刻是「怎么平移画布」、而手上不是鼠标 → 换成触屏说法(amadeus-host.css)。
    <div
      className="amx-boardhost" ref={hostRef} data-full={full || undefined} data-preview={preview || undefined} data-nc-caps=""
      data-touch-hint={ui.idle && !mouse ? '' : undefined}
      style={{ '--amx-hint-pan': JSON.stringify(t('excalicanvas.panHintTouch')) } as React.CSSProperties}
      onPointerDownCapture={(e) => { const m = e.pointerType === 'mouse'; if (m !== mouse) setMouse(m) }}
    >
      <Excalidraw
        onExcalidrawAPI={setApi}
        initialData={seed.data}
        theme={theme}
        langCode={langCode}
        // ⚠️ 只在分享页传 true,其余传 undefined:prop 一旦有值(哪怕 false)就是受控,引擎的「查看模式」
        //    动作(Option+R / 右键菜单)predicate 要求 `typeof props.viewModeEnabled === 'undefined'`,整个失效。
        viewModeEnabled={viewMode || undefined}
        onInitialize={(a) => {
          // Excalidraw intentionally falls back to selection for an imported eraser.
          if (!viewMode && seed.tool === 'eraser') a.setActiveTool({ type: 'eraser', locked: seed.locked })
          fitState.current = 'pending'
          requestAnimationFrame(() => tryFit(a))
        }}
        // serializeAsJSON 出的正是 .excalidraw 的规范形状({type,version,source,elements,appState,files}),
        // 且自带 appState 裁剪(去掉 collaborators/选中态等瞬时字段)—— 别自己拼,拼不全也裁不干净。
        // 顺带一提:裁剪把 scrollX/zoom 也剪掉了,所以视口纠偏不会额外触发写盘。
        // ⚠️ onChange **只在场景(元素)变化时**来,平移/缩放一律不触发 —— 视口的活儿必须挂
        //    onScrollChange,否则一整趟平移里画布重画几十次而我们的层纹丝不动,内容就从纸和网格
        //    底下滑走(实测:25 次重画 / 0 次层更新)。这里保留一份是给 scrollToContent 之类
        //    「场景变了顺带动视口」的路径兜底,重复调用是幂等的。
        onScrollChange={(scrollX, scrollY, zoom) => {
          const v = clampView({ scrollX, scrollY, zoom })
          layout(v)
          if (fitState.current === 'done' && hostRef.current?.isConnected && hostRef.current.offsetWidth) onViewportChange?.({ x: v.scrollX, y: v.scrollY, z: v.zoom.value })
        }}
        onChange={(elements, appState, files) => {
          // 引擎自己的帮助框(? 键 / 欢迎页提示)一律改开应用画的快捷键表(7.4);它那份带上游外链,CSS 也藏着(excalidrawTheme.css)。
          if (appState.openDialog?.name === 'help') {
            api?.updateScene({ appState: { openDialog: null }, captureUpdate: CaptureUpdateAction.NEVER })
            setKeysOpen(true)
          }
          syncRange(elements)
          const v = clampView(appState)
          layout(v)
          if (fitState.current === 'done' && hostRef.current?.isConnected && hostRef.current.offsetWidth) onViewportChange?.({ x: v.scrollX, y: v.scrollY, z: v.zoom.value })
          // 自建工具栏/面板是 portal 出去的,拿不到引擎的 React 数据流 —— 这里回捞那一小片。
          // 只比对三个字段,画一笔的过程中不会有一次重渲(理由见 boardUi.ts)。
          const so = appState.currentStrokeOptions
          grid.onAppState(appState)
          const next: BoardUi = {
            tool: appState.activeTool.type,
            locked: !!appState.activeTool.locked,
            snapshot: (appState.resetCustomPen as ObsidianResetCustomPenState | null) ?? null,
            capRound: so ? !!so.options?.start?.cap : null,
            grid: appState.gridModeEnabled,
            gridSize: appState.gridSize,
            gridStep: appState.gridStep,
            snap: appState.objectsSnapModeEnabled,
            view: appState.viewModeEnabled,
            zen: appState.zenModeEnabled,
            pen: appState.penMode,
            penDetected: appState.penDetected,
            idle: appState.activeTool.type === 'selection' && !appState.selectionElement && !appState.editingTextElement
              && !appState.croppingElementId && !appState.searchMatches?.matches.length
              && !Object.values(appState.selectedElementIds).some(Boolean),
          }
          setUi((cur) => (sameBoardUi(cur, next) ? cur : next))
          if (!viewMode) {
            const nextTools = captureFileTools(appState, penState.current, groupState.current)
            if (previousTools.current) {
              const tools = changedFileTools(previousTools.current, nextTools)
              if (Object.keys(tools).length) onSettings({ tools })
            }
            previousTools.current = nextTools
            const penDown = appState.newElement?.type === 'freedraw' && appState.lastPointerDownWith === 'pen'
            onSceneChange(() => serializeAsJSON(elements, appState, files, 'local'), penDown)
          }
        }}
      >
        {/* 自带菜单从 0.18.1 的 DefaultMainMenu 删减:去掉 Socials 与帮助(上游外链);打开 / 保存到 / 重置画布也去掉 ——
            白板就是库里的一个文件,打开 / 另存 / 删除走 Forsion 的文件管理(走查续七 7.6;「保存到…」就是 Export 那项)。
            末尾接上本 App 的纸张/网格面板 —— 用户要它跟「画布背景」在同一处。 */}
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          {!phone && (
            <MainMenu.Item icon={<Keyboard size={16} />} shortcut="?" onSelect={() => setKeysOpen(true)} data-board-keys>
              {t('boardkeys.title')}
            </MainMenu.Item>
          )}
          <MainMenu.Separator />
          {/* 主题由 App 统一下发(theme prop),这里只要那颗切换按钮,不开 fork 的「跟随系统」档 */}
          {/* 手机档没有底部视图岛的位置(引擎的手机工具栏占着),三个开关进这里;禅模式引擎本就不给手机 */}
          {phone && !viewMode && (
            <>
              <MainMenu.Item icon={<Grid3x3 size={16} />} selected={grid.model.on} onSelect={() => grid.set({ on: !grid.model.on })}>
                {t('boardview.grid')}
              </MainMenu.Item>
              <MainMenu.Item icon={<Magnet size={16} />} selected={ui.snap} onSelect={() => toggleView('snap')}>
                {t('boardview.snap')}
              </MainMenu.Item>
              <MainMenu.Item icon={<Eye size={16} />} selected={ui.view} onSelect={() => toggleView('view')}>
                {t('boardview.view')}
              </MainMenu.Item>
              <MainMenu.Separator />
            </>
          )}
          <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.Separator />
          <MainMenu.ItemCustom>
              <BoardPanel settings={settings} onSettings={onSettings} uiMode={uiMode} onUiMode={setBoardUiMode} />
          </MainMenu.ItemCustom>
        </MainMenu>
        {!viewMode && !phone && (
          <Footer>
            <ViewIsland
              ui={ui}
              grid={grid}
              onToggle={toggleView}
              full={full}
              onFull={toggleFull}
            />
          </Footer>
        )}
      </Excalidraw>
      {keysOpen && <ShortcutsDialog onClose={() => setKeysOpen(false)} />}
      {/* 两颗胶囊的宽(宽 = 左、高 = 右)量成一个看不见的盒子,给下面 fit 的 ResizeObserver 盯:胶囊一变就重算(Codex 评审 P2) */}
      <i ref={capProbeRef} aria-hidden style={CAP_PROBE} />
      {/* 挂进引擎的 .excalidraw 根:胶囊的底色 / 外圈 / 投影都是引擎 token,只在那棵子树里有值 */}
      {full && fullHint && root &&
        createPortal(
          <button type="button" className="amx-fullhint" style={{ left: fullHint.x, top: fullHint.y }} onClick={toggleFull} onAnimationEnd={() => setFullHint(null)}>
            {t('boardview.exitFull')} <span className="amx-fullhint-kbd">Esc</span>
          </button>,
          root,
        )}
      {/* 自建工具胶囊。塞进引擎那张已经定好位的 Island(`.App-toolbar`)里,它自己的按钮用 CSS 藏掉 ——
          定位/圆角/投影/HintViewer 全部白捡。引擎的工具栏为什么不能直接改:见 BoardToolbar.tsx。 */}
      {toolbarAnchor && createPortal(<BoardToolbar api={api} ui={ui} refs={toolRefs} />, toolbarAnchor)}
      {/* 笔预设 / 形状 / 线的切换 —— 收在左侧属性面板里(用户口径的「二级菜单」)。 */}
      {panelAnchor && createPortal(<PanelExtras api={api} ui={ui} pen={penState} group={groupState} />, panelAnchor)}
      {layerHost &&
        createPortal(
          <>
            <div className="amx-matte" ref={matteRef} onWheel={forwardWheel} />
            {/* 一页一层。⚠️ 绝不能拿个带 z-index 的容器把它们包起来 —— mix-blend-mode 会被隔离。 */}
            {pages.map((idx, i) => (
              <div
                key={idx}
                className="amx-grid"
                data-page={idx}
                ref={(el) => {
                  gridRefs.current[i] = el
                }}
              />
            ))}
            {/* 页带两端的「新建页面」。放在页外那圈余量里 —— 遮罩吃指针事件,所以它必须画在遮罩之后。 */}
            {!!paperSize(settings) && (
              <>
                <div className="amx-pageadd" data-end="before" data-flow={settings.flow} ref={addBeforeRef}>
                  <button onClick={() => onSettings({ pageFirst: settings.pageFirst - 1 })}>{t('excalicanvas.addPage')}</button>
                  {settings.pageFirst < floor.min && (
                    <button className="amx-pageadd-del" title={t('excalicanvas.delBlankPage')} onClick={() => onSettings({ pageFirst: settings.pageFirst + 1 })}>
                      −
                    </button>
                  )}
                </div>
                <div className="amx-pageadd" data-end="after" data-flow={settings.flow} ref={addAfterRef}>
                  <button onClick={() => onSettings({ pageLast: settings.pageLast + 1 })}>{t('excalicanvas.addPage')}</button>
                  {settings.pageLast > floor.max && (
                    <button className="amx-pageadd-del" title={t('excalicanvas.delBlankPage')} onClick={() => onSettings({ pageLast: settings.pageLast - 1 })}>
                      −
                    </button>
                  )}
                </div>
              </>
            )}
          </>,
          layerHost,
        )}
    </div>
  )
}

/** 遮罩要吃掉指针事件才能「越界不可画」,但滚轮缩放不该跟着死 —— 原样转投给交互画布。
 *  ponytail: 只转滚轮。在遮罩上起手的中键/空格平移仍会被吞,而遮罩被视口钳制成薄薄一圈,不值当再接。 */
function forwardWheel(e: React.WheelEvent<HTMLDivElement>): void {
  const canvas = e.currentTarget.closest('.excalidraw')?.querySelector('canvas.excalidraw__canvas.interactive')
  if (!canvas) return
  e.preventDefault()
  canvas.dispatchEvent(
    new WheelEvent('wheel', {
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaMode: e.deltaMode,
      clientX: e.clientX,
      clientY: e.clientY,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      bubbles: true,
      cancelable: true,
    }),
  )
}

/** ⚠️ 存的是 i18n **键**不是文案:模块级常量在加载时就定死了,写死字面量会让切语言之后这两颗 chip
 *  永远停在旧语言上(hook 不能在模块作用域调,只能在渲染时 t(labelKey) 求值)。 */
const UI_MODES: { id: BoardUiMode; labelKey: string }[] = [
  { id: 'full', labelKey: 'excalicanvas.modeFull' },
  { id: 'compact', labelKey: 'excalicanvas.modeCompact' },
]

function BoardPanel({
  settings,
  onSettings,
  uiMode,
  onUiMode,
}: {
  settings: BoardSettings
  onSettings: (patch: Partial<BoardSettings>) => void
  uiMode: BoardUiMode
  onUiMode: (v: BoardUiMode) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const patch = onSettings
  return (
    <div className="amx-bs">
      <div className="amx-bs-h">{t('excalicanvas.paper')}</div>
      <div className="amx-bs-row">
        <button className="amx-bs-chip" data-on={!settings.paper || undefined} onClick={() => patch({ paper: null })}>
          {t('excalicanvas.paperNone')}
        </button>
        {PAPER_IDS.map((p) => (
          <button key={p} className="amx-bs-chip" data-on={settings.paper === p || undefined} onClick={() => patch({ paper: p })}>
            {p}
          </button>
        ))}
      </div>
      {settings.paper && (
        <>
          <div className="amx-bs-row">
            <button className="amx-bs-chip" data-on={!settings.landscape || undefined} onClick={() => patch({ landscape: false })}>
              {t('excalicanvas.portrait')}
            </button>
            <button className="amx-bs-chip" data-on={settings.landscape || undefined} onClick={() => patch({ landscape: true })}>
              {t('excalicanvas.landscape')}
            </button>
          </div>
          <div className="amx-bs-h">{t('excalicanvas.flow')}</div>
          <div className="amx-bs-row">
            <button className="amx-bs-chip" data-on={settings.flow === 'v' || undefined} onClick={() => patch({ flow: 'v' })}>
              {t('excalicanvas.flowV')}
            </button>
            <button className="amx-bs-chip" data-on={settings.flow === 'h' || undefined} onClick={() => patch({ flow: 'h' })}>
              {t('excalicanvas.flowH')}
            </button>
          </div>
        </>
      )}
      {/* 网格的设置 2026-10-17 搬去了底部视图岛的网格浮层(方案 A),这里只剩纸张与面板形态 */}
      <div className="amx-bs-h">{t('excalicanvas.uiMode')} <span className="amx-bs-note">{t('excalicanvas.allBoards')}</span></div>
      <div className="amx-bs-row">
        {UI_MODES.map((m) => (
          <button key={m.id} className="amx-bs-chip" data-on={uiMode === m.id || undefined} onClick={() => onUiMode(m.id)}>
            {t(m.labelKey)}
          </button>
        ))}
      </div>
      <ToolbarResetRow />
    </div>
  )
}

/** 工具栏顺序是拖出来的,总得有条路回去。默认顺序时不显示 —— 没得可恢复就别占一行。 */
function ToolbarResetRow(): React.JSX.Element | null {
  const { t } = useI18n()
  const layout = useSyncExternalStore(subscribeToolbarLayout, getToolbarLayout, getToolbarLayout)
  if (isDefaultLayout(layout)) return null
  return (
    <>
      <div className="amx-bs-h">{t('excalicanvas.toolbar')} <span className="amx-bs-note">{t('excalicanvas.allBoards')}</span></div>
      <div className="amx-bs-row">
        <button className="amx-bs-chip" onClick={() => resetToolbarLayout()}>
          {t('excalicanvas.resetOrder')}
        </button>
      </div>
    </>
  )
}
