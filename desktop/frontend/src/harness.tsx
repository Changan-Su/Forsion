// Dev-only 编辑器 harness(npm run web → http://localhost:5173/harness.html):
// 真浏览器裸挂 MarkdownBlock,给 Playwright 自动化实测 slash / markdown 触发层用。
// window.__harness 暴露块状态供断言;不进产物(electron-vite build 只打 index.html)。
import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { setAssetUrlBuilder } from '@amadeus-shared/assets'
import './harnessBridge' // ⚠️须早于任何拉到 amadeus/api 的 import(见该文件)
import './styles/base.css'
import './amadeus-host.css' // 编辑器块样式经它的 @import 进来(同生产 main.tsx);别再单独 import styles.css —— 级联会反过来(评审 P-14 / §5)
import { ReadingModeButton, type ReadingModeControl } from './amadeus/unified/ReadingSurface'
import { MarkdownBlock } from './amadeus/blocks/markdown/MarkdownBlock'
import { FindBar, openFindBar } from './findInPage'
import { AskStringHost } from './amadeus/components/askString'
import { DeleteAssetsHost } from './amadeus/components/askDeleteAssets'
import { WikiLinkMenuHost } from './amadeusLinkMenu'
import type { FocusPlace } from './amadeus/blocks/registry'
import { PageView } from './amadeus/components/PageView'
import { useBlockSelection } from './amadeus/store/blockSelection'
import { AmadeusPluginFileView } from './views/AmadeusPluginFileView'
import { DashboardCanvasView } from './views/DashboardCanvasView'
import { DashboardGridView } from './views/DashboardGridView'
import { AmadeusDbView } from './views/AmadeusDbView'
import { ExcalidrawEmbed } from './amadeus/blocks/excalidraw/ExcalidrawEmbed'
import { blankDrawing, BLANK_SCENE_JSON } from '@amadeus-shared/excalidraw/format'
import { DatabaseEmbed } from './amadeus/blocks/database/DatabaseEmbed'
import { useDbStore } from '@amadeus/store/dbStore'
import type { DbFile } from '@amadeus-shared/db/schema'
import { usePluginStore } from './amadeus/plugins/pluginStore'
import { idleAgentStatus, setTanguProbe, type TanguAgentPhase, type TanguAgentStatus, type TanguStartChatOptions } from '@amadeus/plugins/tanguSeam'
import { activeDeskCompanion, useDeskCompanion, type DeskCompanionEntry, type DeskCompanionSurface } from '@amadeus/plugins/deskCompanion'
import { DeskCompanionHost } from './views/chat2/DeskCompanionHost'
import { applyTheme as applyRealTheme } from './theme/loader'
import { useTheme } from './stores/themeStore'
import { resolveInitialLang, resolveInitialSkin, resolveInitialBg } from './theme/registry'
import { HostLocaleProvider, LocaleProvider, setLocaleGlobal, translate, useI18n } from './i18n'
import { Square } from 'lucide-react'
import './i18n.generated'
import { ModelPill } from './components/ModelPill'
import './views/chat2/composer2.css'
import { Ribbon } from '@lcl/engine/Ribbon'
import { WorkspaceHost } from '@lcl/engine/WorkspaceHost'
import { presentDockedExtension } from '@lcl/engine/dockviewStore'
import { addCommand, addRibbonIcon, getActiveSpace, installHotkeys, recordNav, registerSpace, registerView, setActiveSpaceCold, startOpenDrag, unregisterView, useNav, useRibbonStore, useSpaceStore, useWorkspace, ViewHead, ViewModeSwitch, useViewModes } from '@lcl/engine'
import type { SpaceDefinition, ViewProps } from '@lcl/engine/types'
import '@lcl/engine/engine.css'
import { usePageStore, pageStoreFor, remapScopePaths, PageScopeCtx, onNotePathGone } from './amadeus/store/pageStore'
import { onNoteLockChange, readNoteLocked } from './amadeus/unified/viewMemory'
import { switchNoteLock } from './amadeus/unified/noteLock'
import { PageStyleMenuItems, pageStyleAttrs, pageStyleEntries, setNotePageStyle, useNotePageStyle } from './amadeus/unified/pageStyle'
import { PageHistoryHost } from './amadeus/unified/pageHistory'
import { canPageHistory } from './amadeus/lib/hostCaps'
import { OverlayAt, setDetachApi, setEngineI18n } from '@lcl/engine'
import { NoteFloatingToc } from './amadeus/unified/NoteFloatingToc'
import { AmxMobileBar, NoteTabIcon, pageStyleSheetActions } from './amadeusViews'
import { OutlineView, PluginListBody } from './views/WorkspaceView'
import type { ListItem, TableSpec } from '@amadeus/plugins/types'
import { SidebarRow } from './components/SidebarRow'
import { FileText as FileTextIcon, Copy as CopyIcon } from 'lucide-react'
import { noteMarkdownBody } from './amadeus/unified/copyMarkdown'
import { QuickFind, useQuickFind } from './quickFind'
import { treeRefBlocks } from './amadeus/unified/treeRefDrop'
import { VIEW_FILE_MATCH } from './viewFileMatch'
import { PAGE_SCHEMA } from '@amadeus-shared/compiler/types'
import { compileDashboardRecipe } from '@amadeus-shared/dashboardRecipe'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import { linkTarget, parseTags, resolvePageName, stripForIndex } from '@amadeus-shared/links'
import { hasTagFilter, parseSearchQuery, tagCounts, tagDocFromRaw, tagSearch, type TagSearchDoc } from '@amadeus-shared/tagQuery'
import type { SearchHit } from '@amadeus-shared/ipc'
import { noteFmMeta } from '@amadeus-shared/linkIndex'
import { setRecentsProvider } from './amadeus/lib/recents'
import { parseBody } from '@amadeus-shared/compiler/markers'
import { extractFrontmatterExtra, parseFrontmatter, stripFrontmatter } from '@amadeus-shared/compiler/split'
import { parseLayout } from '@amadeus-shared/compiler/manifest'
import ExcalidrawCanvas from './amadeus/blocks/excalidraw/ExcalidrawCanvas'
import { DEFAULT_BOARD, type BoardSettings } from '@amadeus-shared/excalidraw/board'
import { UnifiedSpikeHarness } from './amadeus/unified/UnifiedSpike'
import { routeNote } from './amadeus/unified/router'
import { SEG_SLOT } from './amadeus/unified/CanvasModeSeg'
import { useUiOverlay } from './amadeusOverlayStore'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身(界面热更新 3c);排在最后,别早于上面那些打桩的 import
import { installObjectLayer } from './objects/install'

// LCL 对象层的宿主装配(能力、确认框、失败提示):生产里在 installEngine 里调,harness 不走 installEngine,自己调同一个 ——
// 不装的话对象菜单拿到的是「什么能力都没有」的缺省宿主,「在文件管理器中显示」这类按能力列的项全缺。
installObjectLayer()

// ExcalidrawEmbed 平时干这件事;harness 直挂画布,得自己设(否则字体去 CDN 拉,CSP 拦)。
;(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL('excalidraw/', document.baseURI).href

type B = { id: string; content: string }
let nextId = 1

// harness 调试/断言用:暴露 store,供 Playwright 注入任意 manifest(如两栏布局)验证块间方向键落点。
;(window as unknown as { __pageStore: typeof usePageStore }).__pageStore = usePageStore
;(window as unknown as { __dbStore: typeof useDbStore }).__dbStore = useDbStore
// 媒体嵌入仪器口:台架跑在普通 Chromium 里,没有 amadeus-asset:// 协议 —— 视频永远 load 不了,
// 于是「起播落在 95 秒」这类断言只能量字符串。开这个口子让 check 脚本把资源 URL 换成一段真的
// data: 媒体,`currentTime` 就能量出真值(量 currentTime 而不是量 src,是本仪器的全部意义)。
;(window as unknown as { __assets: { setUrlBuilder: typeof setAssetUrlBuilder } }).__assets = { setUrlBuilder: setAssetUrlBuilder }

/** 插件注入口 `window.__ep`:默认壳(v3 编辑器)与 `?upage`(v4 统一编辑器)两处都要 ——
 *  块表面仪器要在**真 v4 笔记**上验插件看到的东西,而那只有 ?upage 里有。走的是真 setup 路径
 *  `new Function('ctx', code)`,与生产的外置插件同一条。见 scripts/plugin-blocksurface.check.cjs。 */
function installPluginInjector(): void {
  ;(window as unknown as { __ep: Record<string, unknown> }).__ep = {
    loadPlugin(code: string, meta?: { id?: string; name?: string }) {
      usePluginStore.getState().init([
        {
          id: meta?.id || 'harness-plugin',
          name: meta?.name || meta?.id || 'harness-plugin',
          version: 'harness',
          setup: (ctx) => {
            const fn = new Function('ctx', code) as (c: unknown) => unknown
            const d = fn(ctx)
            return typeof d === 'function' ? (d as () => void) : undefined
          },
        },
      ])
    },
    /** 台架用的 `ctx.tangu` 假探针。**必须在 loadPlugin 之前调**(与生产同序:探针早于建 context)。
     *  传 null 模拟非 Tangu 宿主 —— 插件在那种宿主上必须优雅降级而不是抛。 */
    setTangu(
      model: { id: string; name: string } | null,
      space: string | null,
      session?: { contextWindow?: number; contextTokens?: number; sessionTokens?: number; effort?: string | null },
    ) {
      setTanguProbe(
        model || space
          ? {
              activeModel: () => model,
              models: () => model ? [model] : [],
              activeSpace: () => space,
              // session 省略 = 模拟**旧宿主**:探针上整条方法不存在 → 插件那边 `session?.()` 拿到 undefined。
              ...(session
                ? {
                    session: () => ({
                      contextWindow: session.contextWindow ?? 0,
                      contextTokens: session.contextTokens ?? 0,
                      sessionTokens: session.sessionTokens ?? 0,
                      effort: session.effort ?? null,
                    }),
                  }
                : {}),
              subscribe: () => () => {},
            }
          : null,
      )
    },
    active: () => usePluginStore.getState().activeIds.slice(),
    /** 插件自绘的设置面板(ctx.registerSettingsView)。台架没有插件详情页,e2e 自己挂一次 ——
     *  面板里嵌的是真 CodeMirror,那半只有真 DOM 验得了(check.mjs 里是拿不到的)。 */
    settingsViews: () => usePluginStore.getState().settingsViews.map((o) => o.item),
  }
}

function Harness() {
  // ?seed=<md> 种入首块内容,供 Playwright 验证「加载既有 markdown 的解析/往返」(如自定义 HTML 标记)。
  const seed = new URLSearchParams(location.search).get('seed') ?? ''
  // ?anchor=<文本>:模拟「从源码模式切回来」带过来的光标锚点,验证落点(见 amadeus/lib/modeCursor)。
  const anchor = new URLSearchParams(location.search).get('anchor') ?? undefined
  const [blocks, setBlocks] = useState<B[]>([{ id: 'b0', content: seed }])
  const [focus, setFocus] = useState<{ id: string; place: FocusPlace; anchor?: string } | null>({ id: 'b0', place: 'end' })
  ;(window as unknown as { __harness: { blocks: B[] } }).__harness = { blocks }

  const patch = (id: string, content: string): void =>
    setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)))
  const insertAfter = (id: string, content = ''): void => {
    const nb = { id: `b${nextId++}`, content }
    setBlocks((bs) => {
      const i = bs.findIndex((b) => b.id === id)
      const c = bs.slice()
      c.splice(i + 1, 0, nb)
      return c
    })
    setFocus({ id: nb.id, place: 'end' })
  }
  const remove = (id: string): void => setBlocks((bs) => (bs.length > 1 ? bs.filter((b) => b.id !== id) : bs))
  // 与 pageStore.mergeWithPrev 同形:内容并进前一块(相邻两行)、删掉自己、焦点落前一块末尾。
  // 丝滑光标的「合并后光标留在原地」实报只能在这条路径上量到(scripts/caret-merge.check.cjs)。
  const mergePrev = (id: string): void =>
    setBlocks((bs) => {
      const i = bs.findIndex((b) => b.id === id)
      if (i <= 0) return bs
      const prev = bs[i - 1]
      const merged = prev.content && bs[i].content ? `${prev.content}\n${bs[i].content}` : prev.content + bs[i].content
      // 与 store 同形:落在接缝处(前块原内容之后),不是合并后整块末尾。
      if (prev.content && bs[i].content) setFocus({ id: prev.id, place: 'start', anchor: prev.content.slice(-40) })
      else setFocus({ id: prev.id, place: 'end' })
      return bs.map((b) => (b.id === prev.id ? { ...b, content: merged } : b)).filter((b) => b.id !== id)
    })

  return (
    /* am-app 是 Amadeus 视图根:少了它 `.am-app .slash-menu` 那套作用域样式(含 position:fixed)
       全都不生效,浮层定位类断言会假绿。见 scripts/overlay-zoom.check.cjs。 */
    <div className="amadeus-root am-app" style={{ maxWidth: 720, margin: '40px auto', padding: 16 }}>
      {blocks.map((b) => (
        <MarkdownBlock
          key={b.id}
          blockId={b.id}
          content={b.content}
          pagePath="Harness.md"
          onChange={(md) => patch(b.id, md)}
          onInsertAfter={(md) => insertAfter(b.id, md ?? '')}
          onDeleteEmpty={() => remove(b.id)}
          onMergePrev={() => mergePrev(b.id)}
          onArrowOut={() => {}}
          onMoveDir={() => {}}
          // 带 anchor 时 place 固定 'start' —— 与生产的 requestFocusAt 一致(锚点找不到就停在块首)
          focusPlace={focus?.id === b.id ? (anchor || focus.anchor ? 'start' : focus.place) : null}
          focusAnchor={focus?.id === b.id ? (focus.anchor ?? anchor) : undefined}
          onFocused={() => setFocus(null)}
          requestSelfFocus={(place) => setFocus({ id: b.id, place })}
          onOpenWiki={() => {}}
          getPageNames={() => ['笔记一.md']} // 给 @ 提及一个真候选(空候选池下面板永不显示,T43 会假绿)
        />
      ))}
      <pre data-harness-dump style={{ fontSize: 11, opacity: 0.6, whiteSpace: 'pre-wrap' }}>
        {JSON.stringify(blocks, null, 1)}
      </pre>
      {/* 行内工具栏的「链接」按钮要弹 askString 输入框,宿主没挂这个 Host 就永远看不到弹窗。 */}
      <AskStringHost />
    </div>
  )
}

// ── ?dnd 模式:真 PageView + 真 pageStore,种 3 个全宽 text 块(单行单列 = 真实页面形态),
//    供 Playwright 驱动真拖拽验证「块级左右分栏」落点判定(scripts/block-dnd.e2e.cjs)。
//    web 无 window.amadeus:save() 内部 throw 被 catch,只置 error,不影响布局断言。
function DndHarness() {
  const manifest = usePageStore((s) => s.manifest)
  ;(window as unknown as { __dndRoot: unknown }).__dndRoot = manifest?.root
  ;(window as unknown as { __dndSelect: (ids: string[]) => void }).__dndSelect =
    (ids) => useBlockSelection.getState().setMany(ids)
  return (
    <div className="amadeus-root am-app" style={{ maxWidth: 720, margin: '40px auto', padding: 16 }}>
      <PageView bare />
    </div>
  )
}

// ── ?mindmap 模式:真 pageStore + 真插件宿主 + **外置思维导图插件的真产物**,种 3 个真块 + 关系图。
//    2026-07-26 起思维导图是外置捆绑包,不再是宿主代码 —— 所以这里验的是**整条接缝**:插件经
//    new Function 装载 → registerFileType → 通用插件文件视图挂载 → 插件用 ctx.app.mountBlocks 让
//    宿主把真 <BlockHost> 渲进它的卡片。插件产物由 e2e 脚本注入(见 __mm.loadPlugin),harness 本身
//    不与插件仓库有任何构建期耦合。无需 electron/IPC。见 scripts/mindmap.e2e.cjs。
const MM_FILE = 'Harness.mindmap.md'

function MindmapHarness() {
  const loaded = usePluginStore((s) => s.activeIds.length > 0)
  const leaf = { id: 'mm-harness', params: { filePath: MM_FILE }, setTitle: () => {} }
  return (
    <div className="amadeus-root am-app tangu-lovable" data-mode="light" style={{ position: 'fixed', inset: 0 }}>
      {loaded ? <AmadeusPluginFileView {...({ leaf, params: leaf.params } as unknown as ViewProps)} /> : <div>等待注入插件产物…</div>}
    </div>
  )
}

// ── ?canvasplug 模式:与 ?mindmap 同构,验外置**画布**插件(forsion-plugin-canvas)的整条接缝:
//    new Function 装载 → registerFileType('.canvas.md') → 插件文件视图 → ctx.app.mountBlocks 真块卡片。
//    种 3 个真块(b1/b2 已放置、b3 未放置)+ 1 条连线 + 1 个矩形。见 scripts/canvas.e2e.cjs。
const CV_FILE = 'Harness.canvas.md'

function CanvasPlugHarness() {
  const loaded = usePluginStore((s) => s.activeIds.length > 0)
  const leaf = { id: 'cv-harness', params: { filePath: CV_FILE }, setTitle: () => {}, setParams: () => {} }
  return (
    <div className="amadeus-root am-app tangu-lovable" data-mode="light" style={{ position: 'fixed', inset: 0 }}>
      {loaded ? <AmadeusPluginFileView {...({ leaf, params: leaf.params } as unknown as ViewProps)} /> : <div>等待注入插件产物…</div>}
    </div>
  )
}

// ── ?plugview 模式:通用外置插件视图台架。真插件宿主(new Function('ctx', code))+ 真 ctx +
//    真 UI 壳(.amadeus-root.am-app + 真 theme/loader.applyTheme,深浅可切),把插件 registerView 注册的视图挂进来。
//    ⚠️容器**不带 .tangu-lovable**:那是旧 LCL 词表层(选择子 [data-skin='lovable'|'echo'…] 在现行
//    registry 里永不命中),挂上它等于把一整套**浅色** token 钉死在容器上 —— 深色档量到的低对比是假的。
//    与 ?mindmap 的区别:那个专验块表面 seam,这个不认识任何具体插件 —— 任意插件的 main.js 注进来
//    就能截图/点按/切语言,是「插件也要过真机 UIUX」这条纪律的仪器。见 scripts/plugin-view.e2e.cjs。
/** plugview 伴随面挂载点的尺寸:卡片正文(车道 296 − 16 右内边距 − 2 描边,列高 900 时半格去头行)
 *  与展开侧板(列宽 1400 × 0.46 左右)。卡片态照真卡片 pointer-events:none。 */
const PV_COMPANION_BOX: Record<DeskCompanionSurface, { width: number; height: number }> = {
  'desk-card': { width: 278, height: 394 },
  'desk-panel': { width: 640, height: 820 },
}
let pvCompanionMounts = 0

function PlugViewHarness() {
  const views = usePluginStore((s) => s.views)
  const [mode, setMode] = useState<'light' | 'dark'>('light')
  const [viewId, setViewId] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const hostRef = useRef<HTMLDivElement | null>(null)
  // 伴随面(ctx.desk.registerCompanion):经真 DeskCompanionHost 挂进一个卡片/侧板尺寸的盒子。
  // mount 包一层计数(按 key+mount 记忆,不因 mode 变而换引用),e2e 用它断言「切会话不重挂」。
  const comp = useDeskCompanion()
  const [compAt, setCompAt] = useState<{ surface: DeskCompanionSurface; sessionId: string | null } | null>(null)
  const counted = useMemo<DeskCompanionEntry | null>(
    () => comp && { ...comp, mount: (el, host) => { pvCompanionMounts++; return comp.mount(el, host) } },
    [comp?.key, comp?.mount], // eslint-disable-line react-hooks/exhaustive-deps
  )

  useEffect(() => {
    applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), 'light')
    const w = window as unknown as { __pv: Record<string, unknown> }
    w.__pv = {
      ...(w.__pv ?? {}),
      // 明暗/配色必须走真 applyTheme:token 的选择子是 <html> 上的 [data-theme]×[data-skin]×.dark,
      // 只给容器加 data-mode 只能拿到半套变量(= 假的低对比告警)。
      setMode: (m: 'light' | 'dark') => { applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), m); setMode(m) },
      setSkin: (skin: string, m?: 'light' | 'dark') => { applyRealTheme(resolveInitialLang(), skin, skin, m ?? mode); setNonce((n) => n + 1) },
      /** 切语言:走真广播(ctx.subscribeLocale)。**刻意不重挂视图** —— 界面要跟着变,
       *  靠的必须是插件自己订了语言变更,而不是台架替它重建 DOM。 */
      setLocale: (l: 'zh' | 'en') => setLocaleGlobal(l),
      open: (id: string) => { setViewId(id); setNonce((n) => n + 1) },
      remount: () => setNonce((n) => n + 1),
      /** 插件到底贡献了什么(断言「SPEC 点名的贡献点齐全」用)。 */
      contributions: () => {
        const s = usePluginStore.getState()
        return {
          views: s.views.map((o) => ({ pluginId: o.pluginId, id: o.item.id, title: o.item.title })),
          commands: s.commands.map((o) => ({ id: o.item.id, title: o.item.title })),
          slashItems: s.slashItems.map((o) => ({ id: o.item.id, label: typeof o.item.label === 'function' ? o.item.label() : o.item.label })),
          settings: s.settings.map((o) => ({ key: o.item.key, label: o.item.label, type: o.item.type })),
          statusItems: s.statusItems.map((o) => ({ id: o.item.id, text: o.item.text })),
          fileTypes: s.fileTypes.map((o) => ({ id: o.item.id, extensions: o.item.extensions })),
          fileCreators: s.fileCreators.map((o) => ({ id: o.item.id, label: o.item.label })),
        }
      },
      run: (commandId: string) => {
        const c = usePluginStore.getState().commands.find((o) => o.item.id === commandId)
        if (!c) throw new Error(`no such command: ${commandId}`)
        c.item.run()
      },
      /** 当前生效的伴随面(栈顶);没有 → null。 */
      companion: () => {
        const c = activeDeskCompanion()
        return c ? { key: c.key, mode: c.mode } : null
      },
      /** 把生效的伴随面挂进卡片/侧板尺寸的盒子。sessionId 缺省 'pv-session';null = 新对话草稿。
       *  同一 surface 再调只换会话(不重挂),换 surface = 换挂载点(真宿主里卡片↔侧板也是两次 mount)。 */
      mountCompanion: (surface: DeskCompanionSurface = 'desk-card', sessionId?: string | null) =>
        setCompAt({ surface, sessionId: sessionId === undefined ? 'pv-session' : sessionId }),
      unmountCompanion: () => setCompAt(null),
      companionMounts: () => pvCompanionMounts,
    }
  }, [])

  // 插件注进来后自动开第一个视图(单视图插件的常见情况,e2e 不必先问 id)
  useEffect(() => {
    if (!viewId && views.length) setViewId(views[0].item.id)
  }, [views, viewId])

  useEffect(() => {
    const el = hostRef.current
    const v = views.find((o) => o.item.id === viewId)
    if (!el || !v) return
    el.textContent = ''
    let cleanup: (() => void) | void
    let live = true
    try {
      const r = v.item.mount(el)
      // async mount 与真宿主(pluginViews.tsx)同口径:resolve 出的是清理(已卸载就当场调用),reject 记进 __pvError
      if (r && typeof (r as PromiseLike<unknown>).then === 'function') {
        (r as PromiseLike<unknown>).then(
          (d) => { if (typeof d !== 'function') return; if (live) cleanup = d as () => void; else try { (d as () => void)() } catch (e) { console.error('[plugview] cleanup failed', e) } },
          (e) => { if (live) (window as unknown as { __pvError?: string }).__pvError = String(e) }, // 已卸载的迟到 reject 不记(同真宿主)
        )
      } else cleanup = r as (() => void) | void
    } catch (e) {
      ;(window as unknown as { __pvError?: string }).__pvError = String(e)
      throw e
    }
    return () => {
      live = false
      try { cleanup?.() } catch (e) { console.error('[plugview] cleanup failed', e) }
    }
  }, [views, viewId, nonce])

  return (
    <div
      className="amadeus-root am-app"
      data-mode={mode}
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}
    >
      <div ref={hostRef} data-tag="pv-host" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} />
      {compAt && counted && (
        <div
          data-tag="pv-companion"
          data-surface={compAt.surface}
          style={{
            position: 'fixed', left: 16, top: 16, zIndex: 50, display: 'flex', flexDirection: 'column',
            ...PV_COMPANION_BOX[compAt.surface], overflow: 'hidden', background: 'var(--bg-card, var(--bg))',
            borderRadius: compAt.surface === 'desk-card' ? 20 : 0,
            pointerEvents: compAt.surface === 'desk-card' ? 'none' : undefined,
          }}
        >
          <DeskCompanionHost key={`${counted.key}|${compAt.surface}`} entry={counted} surface={compAt.surface} sessionId={compAt.sessionId} />
        </div>
      )}
      <AskStringHost />
    </div>
  )
}

// ── ?dashboard 模式:真 DashboardCanvasView(画布版)+ 真 pageStore + 真 BlockHost,种一张 4 卡片的仪表盘。
//    纯逻辑(几何 / frontmatter 编解码 / 迁移)已由 shared/amadeus/dashboard.test.ts + dashboard2.test.ts
//    钉死;这里钉的是**单测看不见的那一层**:px 矩形在真 DOM 上落到哪、指针位移 ÷ zoom 对不对、
//    吸附/多选/视口在真浏览器里成不成立、锁定态到底锁没锁住编辑。见 scripts/dashboard.check.cjs。
const DASH_FILE = 'Harness.dashboard.md'

/** ?dashboard 里那张 view 卡片装的东西:一个真·注册视图。露出拿到的 leaf.params,并提供一个
 *  会调 leaf.setParams 的按钮 —— 仪器据此验「视图改了 params 会不会写回卡片源码」。 */
function DashViewProbe({ leaf }: ViewProps) {
  const n = Number(leaf.params.n ?? 0)
  const [hits, setHits] = useState(0)
  return (
    <div data-tag="dashv" data-params={JSON.stringify(leaf.params)} data-leaf={leaf.id}>
      {/* 真嵌卡的视图(amadeus-editor / db / drawing…)自带一条 `.amx-toolbar`;台架照抄一条,
          D25 才有东西可量 —— 「嵌卡时顶栏只在指针进卡时露出」是 CSS 契约,组件里看不到。
          ⚠️ 按钮里必须是 **14px 的图标盒**(生产是 lucide svg),不能拿字符凑:`.amx-mode-btn` 高度
          随内容走,用文字会撑到 29px,整条顶栏 37px ≠ 生产的 32px —— 那样 D25 量的就是台架自己。 */}
      <div className="amx-toolbar">
        <span className="amx-crumbs">卡内笔记</span>
        <button className="amx-mode-btn"><svg width={14} height={14} /></button>
      </div>
      {/* 顶栏是悬浮盖层(负边距抵平),盖住的是卡内最上面那 32px。生产里那截是笔记的封面/标题条,
          不是操作面 —— 台架照此摆一条惰性占位,可点的东西一律排在它下面。 */}
      <div data-act="cover" style={{ height: 32 }} />
      <button data-act="bump" onClick={() => leaf.setParams({ ...leaf.params, n: n + 1 })} style={{ marginLeft: 12 }}>bump {n}</button>
      {/* **不是** CARD_CTL 的可点面(裸 div)。用来钉「单击不穿透」:没进卡片时点它一下都不该记数,
          而卡里的按钮(上面那颗)按画布规则是放行的 —— 两者的差别正是要测的东西。 */}
      <div data-act="hit" data-hits={hits} onClick={() => setHits((v) => v + 1)} style={{ height: 40, margin: '8px 12px 12px', background: 'rgba(127,127,127,.12)' }}>hit {hits}</div>
    </div>
  )
}

/** 需要「先挑一个文件」的那一档嵌卡(档 1:编辑器/多维表/白板/PDF/图片同族)。
 *  台架给一个假的:声明 idParam + fileMatch,加卡菜单就该先开快速查找的选取面板。 */
function DashFileProbe({ leaf }: ViewProps) {
  return <div data-tag="dashfile" data-src={String(leaf.params.probePath ?? '')} style={{ padding: 12 }}>file: {String(leaf.params.probePath ?? '(none)')}</div>
}

function DashCompactProbe({ leaf, size }: ViewProps & { size: string }) {
  const [hits, setHits] = useState(0)
  return (
    <div className="dash-compact dash-compact-list" data-tag="dashcompact" data-size={size}>
      <div className="dash-compact-kpi"><strong>6</strong><span>项正在推进</span></div>
      <div className="dash-compact-rows">
        {['整理 Dashboard 契约', '验证深色主题', '补齐响应式台架', '更新开发日志'].map((label, index) => (
          <div className="dash-compact-row" key={label}><span>{label}</span><em>{index < 2 ? '今天' : '本周'}</em></div>
        ))}
        <button className="dash-compact-row" data-act="hit" data-hits={hits} onClick={() => setHits((value) => value + 1)}><span>交互探针</span><em>{hits}</em></button>
      </div>
    </div>
  )
}

/** ?dashinteractive:模拟原生笔记编辑器的 Dashboard 全尺寸工厂。它刻意放 textarea 与按钮，
 *  让仪器验证排版解锁后焦点、键入、点击都不会再被透明拖拽层吞掉。 */
function DashEditorProbe({ leaf }: ViewProps) {
  const [text, setText] = useState('Dashboard 内可编辑')
  const [saved, setSaved] = useState(0)
  return (
    <div data-tag="dash-editor" data-leaf={leaf.id} style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', padding: 12, gap: 8 }}>
      <textarea
        data-act="editor-input"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        style={{ minHeight: 0, flex: 1, resize: 'none' }}
      />
      <button data-act="editor-save" data-saved={saved} onClick={() => setSaved((value) => value + 1)}>保存 {saved}</button>
    </div>
  )
}

/** ?dashgrid:真 DashboardGridView(结构化网格版)。钉的是单测看不见的那一层 ——
 *  CSS Grid 的实际列数随宿主宽度怎么变、跨度比例守不守得住、外壳在两态里是不是同一张脸、
 *  拖拽重排有没有真写进 frontmatter。见 scripts/dashgrid.check.cjs。 */
function DashGridHarness() {
  const [params, setParams] = useState<Record<string, unknown>>({ dashPath: DASH_FILE, locked: true })
  const leaf = { id: 'main', params, setTitle: () => {}, setParams: (p: Record<string, unknown>) => setParams(p) }
  // `?dashgrid&dark`:暗色也要能截图自查(观感契约两档都算数,DESIGN.md §8)。
  // ⚠️ 必须走**真** applyTheme:卡片吃的 `--bg` / `--border` 的选择子在 <html> 的
  //    [data-theme]×[data-skin]×.dark 上,只给容器写 data-mode 只能拿到半套变量(假绿)。
  const dark = new URLSearchParams(location.search).has('dark')
  useEffect(() => {
    applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  }, [dark])
  return (
    <div className="amadeus-root am-app tangu-lovable" data-mode={dark ? 'dark' : 'light'} style={{ position: 'fixed', inset: 0 }}>
      <DashboardGridView {...({ leaf, params } as unknown as ViewProps)} />
      <QuickFind />
    </div>
  )
}

function DashHarness() {
  // leaf.id 必须是 MAIN_SCOPE('main'):视图子树经 PageScopeCtx 取自己那份 store,给别的 id
  // 会拿到一个**空的新 store**,harness 种下去的 manifest 根本不在里面。
  const [params, setParams] = useState<Record<string, unknown>>({ dashPath: DASH_FILE, locked: true })
  const leaf = { id: 'main', params, setTitle: () => {}, setParams: (p: Record<string, unknown>) => setParams(p) }
  return (
    <div className="amadeus-root am-app tangu-lovable" data-mode="light" style={{ position: 'fixed', inset: 0 }}>
      <DashboardCanvasView {...({ leaf, params } as unknown as ViewProps)} />
      <QuickFind />
    </div>
  )
}

// ── ?board 模式:真 <Excalidraw> + 真的纸张/网格层。合成页复刻不出的三件事只有这里量得到:
//    ① 两层到底有没有挂进 .excalidraw(它首帧渲染的是 LoadingMessage,挂载时机是个真坑);
//    ② 指针落点与场景坐标对不对得上(光标偏移);③ 纸张钳制在真视口上的行为。
//    纯逻辑归 shared/amadeus/excalidraw/board.test.ts,CSS 契约归 scripts/board-paper.check.cjs。
function BoardHarness() {
  const [settings, setSettings] = useState<BoardSettings>({ ...DEFAULT_BOARD })
  // 深色档要能切:网格层在深色下换的是 mix-blend-mode(multiply → screen),而混合的结果只有截图看得见。
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  // 真 App 里写设置是异步的(drawingStore 先 flush、预读盘面再写):lag > 0 模拟那段「props 还是旧值」的窗口
  const viewport = useRef({ x: 0, y: 0, z: 1 })
  const remoteApplier = useRef<((remote: import('@amadeus-shared/excalidraw/reconcile').SceneLike) => void) | null>(null)
  const lag = useRef(0)
  const patches = useRef<Partial<BoardSettings>[]>([])
  const cur = useRef(settings)
  cur.current = settings
  useEffect(() => {
    // 合并式:仪器只传改动的字段,别因为漏写新字段把设置打成 undefined
    ;(window as unknown as { __board: unknown }).__board = {
      setSettings: (patch: Partial<BoardSettings>) => setSettings((s) => ({ ...s, ...patch })),
      setTheme,
      setLag: (ms: number) => { lag.current = ms },
      patches: patches.current,
      get: () => cur.current,
      getViewport: () => viewport.current,
      applyRemote: (scene: import('@amadeus-shared/excalidraw/reconcile').SceneLike) => remoteApplier.current?.(scene),
    }
  }, [])
  return (
    <div className="am-app tangu-lovable amx-pane amx-drawview" data-mode={theme} data-flat="0" style={{ position: 'fixed', inset: 0 }}>
      <div className="amx-draw">
        <ExcalidrawCanvas
          initialData={{ elements: [], appState: { viewBackgroundColor: '#ffffff' } }}
          theme={theme}
          langCode="en"
          settings={settings}
          onSettings={(patch) => {
            patches.current.push(patch)
            const apply = (): void => setSettings((s) => ({ ...s, ...patch }))
            if (lag.current) setTimeout(apply, lag.current)
            else apply()
          }}
          onViewportChange={(next) => { viewport.current = next }}
          registerApplier={(fn) => { remoteApplier.current = fn; return () => { remoteApplier.current = null } }}
          onSceneChange={(readScene) => {
            ;(window as unknown as { __scene: unknown }).__scene = JSON.parse(readScene())
          }}
        />
      </div>
    </div>
  )
}

// ── ?ribbon 模式:真 Ribbon + 真 ribbonRegistry,上下两区各种几个图标,供 Playwright 驱动真 HTML5
//    拖拽验证落点(scripts/ribbon-dnd.e2e.cjs)。落点数学是纯函数(lcl slotIndexAt,单测已钉),
//    这里钉的是**DOM 接线**:组级 dragover 算出的下标 → 让位预览 → drop 提交,三者是不是同一个。
function RibbonHarness() {
  return (
    <div className="am-app tangu-lovable" data-mode="light" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
      <Ribbon />
    </div>
  )
}

// ── ?dock 模式:真 WorkspaceHost + 真 Dockview + 真 dockviewStore.toggleSidebar。
//    验的是「展侧栏时主区到底发生了什么」——纯函数单测看不见的 DOM 接线层:主区面板有没有被
//    Dockview 摘下来重挂(= 用户报的「像重新加载闪一遍」)、主区宽度有没有在一帧里暴缩再弹回。
//    window.__dock.mounts 计主区视图的挂载次数;__dock.mainW() 读主区组当前宽。见 scripts/main-remount.check.cjs。
function DockHarness() {
  // ⚠️必须把 --sb-h 也立起来(产品里由 DesktopStatusBar mount 时设)。engine.css 里「状态栏让位」那套
  //   padding 全挂在这个变量上 —— 台架不设它就恒为 0,那套 CSS 在仪器里**整片不生效**:
  //   2026-08-29 用户实报「收起时还是会闪一下」,而 check:bottompanel 当时 9/9 全绿,漏就漏在这里。
  useEffect(() => { document.documentElement.style.setProperty('--sb-h', '18px') }, [])
  return (
    <div className="am-app tangu-lovable" data-mode="light" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
      <WorkspaceHost dark={false} soft={false} buildDefault={() => useWorkspace.getState().openView('mainv', {}, 'main')} />
    </div>
  )
}

// ?caret:装真的丝滑光标覆盖层(默认不装 —— 别的断言不需要它,装了徒增噪音)。
// 产品默认已翻成「关」,故仪器必须**显式开**,否则 check:caretmerge 量不到覆盖层。
if (new URLSearchParams(location.search).has('caret')) {
  void import('./smoothCaret').then((m) => { m.installSmoothCaret(); m.setSmoothCaretEnabled(true) })
}

if (new URLSearchParams(location.search).has('dock')) {
  // ⚠️必须按 tag 分开计:两个视图共用一个 Body 时,展侧栏本身就会 +1,主区「重挂」就成了假阳性。
  const probe = {
    mounts: {} as Record<string, number>,
    mainW: () => 0,
    toggle: (side: 'left' | 'right' | 'bottom') => useWorkspace.getState().toggleSidebar(side),
    // 底部横跨哪几列(SpaceDefinition.bottomSpan 落到 store 的那一份),bottom-panel.check 的拓扑段用
    span: (bottomSpan: 'right' | 'left' | 'full' | 'main') => useWorkspace.setState({ bottomSpan }),
    // 立起活动 Space 的画像:captureSideWidths 只在画像在场时才记宽高(bottom-panel.check 的「直接开在底部」段用)
    profile: (key: string, bottomSpan?: 'right' | 'left' | 'full' | 'main') => useWorkspace.getState().setSideProfile(key, {}, {}, bottomSpan),
    realign: () => useWorkspace.getState().realignRegions(),
    extend: (side: 'right' | 'bottom') => presentDockedExtension({ id: 'region-probe', title: 'Region probe', side, mount() {} }, () => {}),
    // 底部面板(scripts/bottom-panel.check.cjs):量的是**高**,且要能读到「主区那一列」的宽 ——
    // 底部只该落在主区下方,不能横跨左右栏,这条只有真 Dockview 的几何能证。
    bottomH: (): number => {
      const p = useWorkspace.getState().api?.panels.find((x) => ((x.params ?? {}) as { __loc?: string }).__loc === 'bottom')
      return (p as unknown as { group?: { api?: { height?: number } } } | undefined)?.group?.api?.height ?? 0
    },
    rectOf: (loc: string): { x: number; y: number; w: number; h: number } | null => {
      const p = useWorkspace.getState().api?.panels.find((x) => ((x.params ?? {}) as { __loc?: string }).__loc === loc)
      const el = (p as unknown as { group?: { element?: HTMLElement } } | undefined)?.group?.element
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    },
    // 开合状态自证:panel 实况 vs store 意图态是否一致(折叠钮亮不亮看的是后者)。
    vis: (): { bottomVisible: boolean; bottomPanels: number } => ({
      bottomVisible: useWorkspace.getState().bottomVisible,
      bottomPanels: (useWorkspace.getState().api?.panels ?? []).filter((p) => ((p.params ?? {}) as { __loc?: string }).__loc === 'bottom').length,
    }),
    // 主区纸卡的底边 + 其外框的 padding-bottom:「状态栏让位」那套 CSS 的观测点。
    // 收起是 200ms 补间,而让位是随 panel 增删翻转的**阶跃** —— 两者不同相位就会在收尾那一帧跳一下。
    cardBottom: (): number => {
      const g = [...document.querySelectorAll('.dv-groupview')].find((x) => x.querySelector('.wb-view--main'))
      const c = document.querySelector('.dv-render-overlay[data-lcl-loc="main"][data-lcl-visible="true"] > .dv-react-part') ?? g?.querySelector('.dv-content-container > .dv-react-part')
      return c ? Math.round(c.getBoundingClientRect().bottom) : 0
    },
    mainPadBottom: (): string => {
      const g = [...document.querySelectorAll('.dv-groupview')].find((x) => x.querySelector('.wb-view--main'))
      const cc = document.querySelector('.dv-render-overlay[data-lcl-loc="main"][data-lcl-visible="true"]') ?? g?.querySelector('.dv-content-container')
      return cc ? getComputedStyle(cc).paddingBottom : '?'
    },
    locs: (): string[] => (useWorkspace.getState().api?.panels ?? []).map((p) => String(((p.params ?? {}) as { __loc?: string }).__loc ?? 'main')),
    // 多标签契约(scripts/chat-multitab.check.cjs):singleton 视图碰上显式 newTab 必须让路。
    // 用 singlev 这个只在仪器里注册的单例视图验引擎本身,不必拖上真 chat 的后端依赖。
    open: (type: string, params: Record<string, unknown> = {}, newTab = false, loc: 'main' | 'left' | 'right' | 'bottom' = 'main'): string | null =>
      useWorkspace.getState().openView(type, params, loc, newTab ? { newTab: true } : undefined)?.id ?? null,
    // 「开在旁边那半屏」(scripts/open-beside.check.cjs):openView 的 split 落点,加每个主区 panel 所在的组。
    openBeside: (type: string, params: Record<string, unknown> = {}): string | null =>
      useWorkspace.getState().openView(type, params, 'main', { split: true })?.id ?? null,
    mainGroups: (): Array<{ id: string; group: string; left: number }> =>
      (useWorkspace.getState().api?.panels ?? [])
        .filter((p) => (((p.params ?? {}) as { __loc?: string }).__loc ?? 'main') === 'main')
        .map((p) => ({ id: p.id, group: p.group.id, left: Math.round(p.group.element.getBoundingClientRect().left) })),
    panels: (): Array<{ id: string; type?: string; params: Record<string, unknown> }> =>
      (useWorkspace.getState().api?.panels ?? []).map((p) => {
        const params = (p.params ?? {}) as Record<string, unknown>
        return { id: p.id, type: params.__type as string | undefined, params }
      }),
    // per-tab 导航史(scripts/nav-history.check.cjs)。navv 视图的 label 参数当「页面」,restore 只碰
    // 自己那个 leaf —— 真 chat/笔记要后端和库,进不了这个仪器,但引擎那层(每 tab 一份栈、箭头打谁、
    // 异步 restore 期间的重记闸)与产品完全同一份代码。restore 故意异步:真 restore 是 loadPage。
    nav: {
      visit: (leafId: string, label: string): void => {
        const put = (): Promise<void> => {
          useWorkspace.getState().leafById(leafId)?.setParams({ label })
          return new Promise((r) => setTimeout(r, 40))
        }
        void put()
        recordNav(leafId, `p:${label}`, put)
      },
      split: (): string | null => useWorkspace.getState().splitActive('right')?.id ?? null,
      activate: (leafId: string): void => useWorkspace.getState().activateLeaf(leafId),
      /** 把 leafId 所在的组整组挪到 toId 那组的右边(真实拖组走的同一个 moveTo)。 */
      moveGroupRightOf: (leafId: string, toId: string): void => {
        const api = useWorkspace.getState().api
        const to = api?.getPanel(toId)?.group
        if (to) api?.getPanel(leafId)?.group.api.moveTo({ group: to, position: 'right' })
      },
      stack: (leafId: string): { keys: string[]; idx: number } => {
        const st = useNav.getState().stacks[leafId]
        return { keys: st?.entries.map((e) => e.key) ?? [], idx: st?.idx ?? -1 }
      },
      labels: (): Record<string, string> => Object.fromEntries(
        (useWorkspace.getState().api?.panels ?? []).map((p) => [p.id, String((p.params as { label?: unknown } | undefined)?.label ?? '')]),
      ),
      /** 「同一个 View 里就地换文件」= 只改身份参数。导航历史/最近使用两条订阅都挂在 mainTabs 的
       *  引用变化上,所以这一步必须惊动 mainTabs(2026-08-20 用户实报:此前整片看不见)。 */
      setParams: (leafId: string, p: Record<string, unknown>): void => {
        useWorkspace.getState().leafById(leafId)?.setParams(p)
      },
      onTabs: (cb: () => void): (() => void) =>
        useWorkspace.subscribe((s, prev) => { if (s.mainTabs !== prev.mainTabs) cb() }),
    },
    /** 全库页面图标表(产品里由主进程索引灌进来;仪器直接摆值,见 scripts/tab-icon.check.cjs)。 */
    setIcons: (icons: Record<string, string>): void => usePageStore.setState({ icons }),
  }
  ;(window as unknown as { __dock: typeof probe }).__dock = probe
  // 内容量必须真实:空 div 重排不要钱,量不出「展侧栏时主区卡一下」。主区喂长文(每段长度不同,
  // 才会真的逐帧重新折行),侧栏喂一坨行(模拟文件树/会话列表那种不便宜的挂载)。
  const lines = (n: number, seed: number): string[] =>
    Array.from({ length: n }, (_, i) => '词'.repeat(20 + ((i * seed) % 60)) + ` #${i}`)
  const Body: React.FC<{ tag: string; rows: string[] }> = ({ tag, rows }) => {
    // 计数放 effect 而非渲染期:StrictMode 双渲染不会虚计,真挂载才 +1。
    useEffect(() => { probe.mounts[tag] = (probe.mounts[tag] ?? 0) + 1 }, [tag])
    return (
      <div className="dockh-body" data-tag={tag} style={{ padding: 12, overflow: 'auto', height: '100%' }}>
        {rows.map((s, i) => <p key={i} style={{ margin: '0 0 10px' }}>{s}</p>)}
      </div>
    )
  }
  for (const [type, name, n, seed] of [['mainv', 'main', 400, 7], ['sidev', 'side', 200, 3]] as const) {
    const rows = lines(n, seed)
    registerView({ type, displayName: name, icon: Square, factory: () => <Body tag={name} rows={rows} /> })
  }
  // 单例视图替身(真 chat 要后端才有会话,进不了这个仪器)——验的是 openView 里 singleton × newTab 那条闸。
  registerView({ type: 'singlev', displayName: 'single', icon: Square, singleton: true, factory: () => <Body tag="single" rows={lines(10, 5)} /> })
  // 空占位替身:产品里由 bootstrapEngine 注册,仪器不跑那条引导 —— 但 toggleSidebar 的展开路径在
  // stash/defaults 都空时必开 'sidebar-empty'(否则 toggle 成死键),没注册就当场抛「Only React.memo…」。
  // 底部面板默认就是空的,这条是它的必经之路。
  registerView({ type: 'sidebar-empty', displayName: 'empty', icon: Square, closable: false, factory: () => <Body tag="empty" rows={[]} /> })
  // 笔记 tab 的图标替身(scripts/tab-icon.check.cjs):**真的** TabIcon 组件 + 真 WbTab 渲染路径,
  // 只把「视图内容」换成占位。验的是「用户设的 emoji 上不上 tab、改了跟不跟」。
  registerView({ type: 'notev', displayName: 'note', icon: Square, TabIcon: NoteTabIcon, factory: ({ params }) => (
    <div className="notev" style={{ padding: 12 }}>{String(params.notePath ?? '')}</div>
  ) })
  // 导航史用的「页面」替身:参数 label 即当前页,后退/前进改的就是它(断言直接读 DOM,不信 store 自证)。
  registerView({ type: 'navv', displayName: 'nav', icon: Square, factory: ({ params }) => (
    <div className="navv" data-label={String(params.label ?? '')} style={{ padding: 12 }}>{String(params.label ?? '')}</div>
  ) })
  const HeadedNav = ({ leaf, params }: ViewProps) => {
    useViewModes(leaf.id, { modes: [{ value: 'one', label: 'Document' }, { value: 'two', label: 'Canvas' }], value: 'one', onChange: () => {} })
    return <>{params.custom ? <div className="lcl-viewhead"><ViewModeSwitch leafId={leaf.id} /></div> : <ViewHead leafId={leaf.id} title="Navigation" />}<div className="navv" data-label={String(params.label ?? '')}>{String(params.label ?? '')}</div></>
  }
  registerView({ type: 'nav-empty-head', displayName: 'Empty head', icon: Square, factory: ({ leaf }) => <div className="nav-empty-head"><ViewHead leafId={leaf.id} /><p>Content</p></div> })
  registerView({ type: 'nav-headed', displayName: 'Headed navigation', icon: Square, factory: props => <HeadedNav {...props} /> })
  useWorkspace.setState({ sidebarDefaults: { left: [{ type: 'sidev', params: {} }], right: [{ type: 'sidev', params: {} }], bottom: [] } })
  probe.mainW = () => {
    const p = useWorkspace.getState().api?.panels.find((x) => ((x.params ?? {}) as { __loc?: string }).__loc === 'main')
    return (p as unknown as { group?: { api?: { width?: number } } } | undefined)?.group?.api?.width ?? 0
  }
  createRoot(document.getElementById('root')!).render(<DockHarness />)
} else if (new URLSearchParams(location.search).has('commandpalette')) {
  // Real Shell plus a command registry large enough to exercise scrolling and Ribbon pinning.
  const params = new URLSearchParams(location.search)
  const dark = params.has('dark')
  setLocaleGlobal(navigator.language.startsWith('zh') ? 'zh' : 'en')
  setEngineI18n(useI18n, translate)
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  void Promise.all([import('@lcl/engine/Shell'), import('@lcl/engine/ribbonRegistry')]).then(([{ Shell }, { setRibbonActions }]) => {
    if (params.has('readonly')) setRibbonActions({ editable: false })
    const root = document.getElementById('root')!
    for (let i = 1; i <= 55; i++) {
      addCommand({
        id: `fixture-${i}`,
        title: i === 55 ? 'Open test console' : `Test command ${i}`,
        keywords: 'fixture',
        hotkey: i === 55 ? 'mod+shift+o' : i === 1 ? 'enter' : undefined,
        run: () => { root.dataset.lastCommand = `fixture-${i}` },
      })
    }
    createRoot(root).render(<HostLocaleProvider><Shell dark={dark} soft={false} noRibbon={params.has('noribbon')} /></HostLocaleProvider>)
  })
} else if (new URLSearchParams(location.search).has('qf')) {
  // ⌘P 快切面板裸挂:分类条(全部/笔记/文件/会话)与 ←/→ 切换的真键盘路径 + 一张真截图。
  // 库内容用内存表顶替(pageStore 是同一个 store,setState 即生效);会话表走 appStore。
  const qfDark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), qfDark ? 'dark' : 'light')
  usePageStore.setState({
    pages: ['月度计划.md', '子夹/会议纪要.md', 'MOC-Forsion.md'],
    files: ['报告.pdf', '图/照片.png', '库.db', '画板.excalidraw.md'],
  })
  useQuickFind.getState().openPalette()
  createRoot(document.getElementById('root')!).render(<QuickFind />)
  // 从外部进入编辑器的几个输入框(评审 G4-02 IME 守卫 / G4-11 快切合并)同台:命令面板 + Amadeus 浮层(模板选择器)
  // 另挂一个根,store 露到 `window.__qf` 由仪器开关。动态 import:别的台架模式不求值这些模块。见 scripts/quickfind-entry.check.cjs。
  void Promise.all([import('@lcl/engine/CommandPalette'), import('@lcl/engine/commandRegistry'), import('./amadeusOverlays'), import('./amadeusOverlayStore')])
    .then(([{ CommandPalette }, { useCommandStore }, { AmadeusOverlays }, { useUiOverlay }]) => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      createRoot(host).render(<div className="am-app"><CommandPalette /><AmadeusOverlays /></div>)
      ;(window as unknown as { __qf: unknown }).__qf = { useQuickFind, useCommandStore, useUiOverlay, usePageStore, useWorkspace }
    })
} else if (new URLSearchParams(location.search).has('segs')) {
  // 分段胶囊滑块「拉伸」逐帧仪器(scripts/seg-stretch.check.cjs,水滴复用方案第 4 条):真 LCL 看法胶囊(插件拿到的就是这一颗)
  // 四格、两格各一颗,切格走真 onClick → 真 useSegDir 写 data-dir。⌘P 那颗 .t2s-vaultseg 走 ?qf。`&dark` 走真主题。
  const segsDark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), segsDark ? 'dark' : 'light')
  void import('@lcl/engine').then(({ ViewModeSwitch }) => {
    function Seg({ id, labels }: { id: string; labels: string[] }): React.ReactElement {
      const [v, setV] = useState(labels[0])
      return <ViewModeSwitch testId={id} spec={{ value: v, onChange: setV, modes: labels.map((l) => ({ value: l, label: l })) }} />
    }
    createRoot(document.getElementById('root')!).render(
      <div className="am-app tangu-lovable" style={{ position: 'fixed', inset: 0, padding: 32, background: 'var(--bg)', display: 'flex', flexDirection: 'column', gap: 24, alignItems: 'flex-start' }}>
        <Seg id="seg4" labels={['日', '周', '月', '年']} />
        <Seg id="seg2" labels={['文档', '画布']} />
      </div>,
    )
  })
} else if (new URLSearchParams(location.search).has('motionthemes')) {
  // 动效主题台架(scripts/motion-themes.check.cjs,方案 A2 2026-11-06):真 LCL 看法胶囊、真 SettingsSwitch、按钮 + 真 openPanel
  // 长出的面板、设置里真的「动效主题」一节。偏好走真 theme/motionTheme.tsx(写 <html data-motion-theme / data-motion-fade>),
  // 台架经 window.__mt 切。`&dark` 走真主题。
  const mtDark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), mtDark ? 'dark' : 'light')
  void Promise.all([import('@lcl/engine'), import('./components/SettingsPrimitives'), import('./theme/motionTheme'), import('./components/MotionThemeSection')])
    .then(([lcl, { SettingsSwitch }, mt, { MotionThemeSection, MotionFadeRow }]) => {
      // openPanel:M5 在页内直接拿同一块面板「收到一半 cancel 再开」(台架那个按钮收完才卸载,造不出这一步)
      ;(window as unknown as { __mt: unknown }).__mt = { setMotionTheme: mt.setMotionTheme, setFadeOnly: mt.setFadeOnly, openPanel: lcl.openPanel }
      function Seg(): React.ReactElement {
        const [v, setV] = useState('日')
        return <lcl.ViewModeSwitch testId="mt-seg" spec={{ value: v, onChange: setV, modes: ['日', '周', '月', '年'].map((l) => ({ value: l, label: l })) }} />
      }
      function Sw(): React.ReactElement {
        const [on, setOn] = useState(false)
        return <SettingsSwitch data-testid="mt-switch" checked={on} label="switch" onChange={setOn} />
      }
      function Panel(): React.ReactElement {
        const btn = useRef<HTMLButtonElement>(null)
        const panel = useRef<HTMLDivElement>(null)
        const drop = useRef<{ retract(): Promise<void>; cancel(): void } | null>(null)
        const [open, setOpen] = useState(false)
        useLayoutEffect(() => { if (open && btn.current && panel.current) drop.current = lcl.openPanel(btn.current, panel.current) }, [open])
        return (
          <div style={{ position: 'relative' }}>
            <button ref={btn} type="button" className="btn" data-testid="mt-btn"
              onClick={() => { if (!open) setOpen(true); else void drop.current?.retract().then(() => { drop.current = null; setOpen(false) }) }}>Open</button>
            {open && <div ref={panel} data-testid="mt-panel" style={{ position: 'absolute', left: 0, top: 'calc(100% + 6px)', width: 220, height: 140, padding: 12, borderRadius: 12, background: 'var(--bg-card)', boxShadow: 'var(--card-shadow)' }}>panel</div>}
          </div>
        )
      }
      createRoot(document.getElementById('root')!).render(
        <div style={{ position: 'fixed', inset: 0, padding: 32, background: 'var(--bg)', display: 'flex', gap: 48, overflow: 'auto' }}>
          <div className="am-app tangu-lovable" style={{ display: 'flex', flexDirection: 'column', gap: 28, alignItems: 'flex-start', width: 280 }}>
            <Seg />
            <Sw />
            <Panel />
          </div>
          {/* 设置窗里没有 .am-app 祖先(Amadeus 的旧规则会把 .theme-grid 改成 flex),这一块单放 */}
          <div style={{ width: 720 }}>
            <MotionThemeSection anchor="motion-theme"><MotionFadeRow anchor="motion-fade" /></MotionThemeSection>
          </div>
        </div>,
      )
    })
} else if (new URLSearchParams(location.search).has('peek')) {
  // Space 左面板悬停预览(scripts/space-peek.check.cjs):真 Shell(Ribbon + Dockview)+ 真 SpaceButton + 三个替身 Space。
  // a / b 各有左栏(b 两个 View → 卡片头部出页签),c 没有左栏(悬停不弹)。左栏替身里摆齐预览要扛住的几样东西:
  // 可点的行(记下点击那一刻的活动 Space,并往主区开一个 doc=<tag>:<行> 的视图;也能拖进标签栏 / 正文)、只在左栏里
  // 起作用的开合钮、输入框、右键弹出的挂到 body 的菜单、一个按视口坐标定位的 fixed 标记。
  // 主区里另有一块自己接拖放的落区(替身「拖进聊天插引用」)和一个文本框(替身编辑器)。
  void Promise.all([import('@lcl/engine/Shell'), import('./components/SpaceButton'), import('react-dom')]).then(([{ Shell }, { SpaceButton }, { createPortal }]) => {
    const probe = { hits: [] as string[], mounts: {} as Record<string, number>, useWorkspace, useSpaceStore, unregisterView }
    ;(window as unknown as { __peek: typeof probe }).__peek = probe
    const PeekList: React.FC<{ tag: string }> = ({ tag }) => {
      const [menu, setMenu] = useState(false)
      const [open, setOpen] = useState(false)
      useEffect(() => { probe.mounts[tag] = (probe.mounts[tag] ?? 0) + 1 }, [tag])
      const openDoc = (i: number): void => { useWorkspace.getState().openView('mainv', { doc: `${tag}:${i}` }, 'main') }
      return (
        <div className="pk-list" data-tag={tag} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 8 }}>
          <input className="pk-input" placeholder={tag} />
          <button className="pk-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'open' : 'closed'}</button>
          {[1, 2, 3].map((i) => (
            <button key={i} className="pk-row" data-row={i} style={{ textAlign: 'left', height: 30 }} draggable
              onDragStart={(e) => startOpenDrag(e.dataTransfer, { open: () => openDoc(i) })}
              onClick={() => { probe.hits.push(`${tag}:${i}@${useSpaceStore.getState().activeSpaceId}`); openDoc(i) }}
              onContextMenu={(e) => { e.preventDefault(); setMenu(true) }}>{tag} row {i}</button>
          ))}
          <div className="pk-blank" style={{ height: 80 }} />
          <span className="pk-fixed" style={{ position: 'fixed', left: 640, top: 420 }}>fixed</span>
          {menu && createPortal(
            <div className="pk-menu" style={{ position: 'fixed', left: 700, top: 300, width: 160, padding: 8, zIndex: 2000, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <button className="pk-menu-item" onClick={() => { probe.hits.push(`menu:${tag}`); setMenu(false) }}>menu item</button>
            </div>, document.body)}
        </div>
      )
    }
    // 主区里放一个 iframe:指针进去之后事件到不了本窗口(真应用里的浏览器 / 插件视图就是这样),预览也得收。
    registerView({ type: 'mainv', displayName: 'main', icon: Square, factory: () => (
      <div className="pk-main" style={{ position: 'relative', height: '100%', padding: 16 }}>
        main
        {/* 靠右摆:左边会被收起态的预览卡片盖住 */}
        <div className="pk-zone" style={{ position: 'absolute', right: 40, top: 60, width: 160, height: 60, border: '1px solid var(--border)' }}
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); probe.hits.push('zone') }}>zone</div>
        <textarea className="pk-ta" style={{ position: 'absolute', right: 40, top: 140, width: 160, height: 60 }} />
        {/* webhost-ok: 台架页里的固定占位帧(一行静态 HTML),只为验证「指针进了 iframe」;不承载用户 / agent 的内容 */}
        <iframe className="pk-frame" title="frame" srcDoc="<p>frame</p>" style={{ position: 'absolute', right: 40, bottom: 40, width: 300, height: 200, border: '1px solid var(--border)' }} />
      </div>
    ) })
    registerView({ type: 'sidebar-empty', displayName: 'empty', icon: Square, closable: false, factory: () => <div /> })
    for (const tag of ['a', 'b', 'b2']) registerView({ type: `pk-${tag}`, displayName: `list ${tag}`, icon: Square, factory: () => <PeekList tag={tag} /> })
    const mk = (id: string, left: string[]): SpaceDefinition => {
      const sides = { left: left.map((type) => ({ type, params: {} })), right: [], bottom: [] }
      return {
        id, name: `Space ${id.toUpperCase()}`, icon: Square, sidebarDefaults: sides,
        build() {
          const w = useWorkspace.getState()
          w.setSidebarDefaults(sides)
          w.openView('mainv', {}, 'main')
          for (const v of sides.left) w.openView(v.type, v.params, 'left')
        },
      }
    }
    for (const sp of [mk('a', ['pk-a']), mk('b', ['pk-b', 'pk-b2']), mk('c', [])]) {
      registerSpace(sp)
      addRibbonIcon({ id: `space:${sp.id}`, side: 'top', component: ({ expanded }) => <SpaceButton space={sp} expanded={expanded} /> })
    }
    setActiveSpaceCold('a')
    useWorkspace.getState().setSidebarDefaults(getActiveSpace()!.sidebarDefaults)
    applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), new URLSearchParams(location.search).has('dark') ? 'dark' : 'light')
    createRoot(document.getElementById('root')!).render(
      <div className="am-app tangu-lovable" style={{ position: 'fixed', inset: 0, display: 'flex' }}>
        <Shell dark={false} soft={false} buildDefault={() => getActiveSpace()?.build()} />
      </div>,
    )
  })
} else if (new URLSearchParams(location.search).has('ach')) {
  // 成就面板(云端 + 本机两组):localStorage 里的计数 / 云端缓存和 window.tangu.cloudFetch 由仪器在加载前预置,
  // 见 scripts/achievements-cloud.check.cjs。
  void import('./achievements/AchievementsModal').then(({ AchievementsModal }) => {
    applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), new URLSearchParams(location.search).has('dark') ? 'dark' : 'light')
    createRoot(document.getElementById('root')!).render(
      <LocaleProvider><div className="am-app tangu-lovable" style={{ position: 'fixed', inset: 0 }}><AchievementsModal onClose={() => {}} /></div></LocaleProvider>,
    )
  })
} else if (new URLSearchParams(location.search).has('terms')) {
  // 协议更新提示 + 弹窗排队(TermsUpdateDialog / stores/popupQueue):window.tangu(cloudFetch / forsionLogout)由仪器预置,
  // 登录 / 打开 What's new 经 window.__signIn / __openWhatsNew 触发。见 scripts/terms-update.check.cjs。
  void Promise.all([import('./components/TermsUpdateDialog'), import('./components/WhatsNewDialog'), import('./stores/appStore')]).then(([{ TermsUpdateHost }, { WhatsNewHost, openWhatsNew }, { useApp }]) => {
    applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), new URLSearchParams(location.search).has('dark') ? 'dark' : 'light')
    const w = window as unknown as { __openWhatsNew: () => void; __signIn: () => void; __signOut: () => void }
    w.__openWhatsNew = openWhatsNew
    w.__signIn = () => useApp.setState({ authInfo: { loggedIn: true, accountId: 'u1', cloudUrl: '', username: 'alice', tokenSource: null } })
    w.__signOut = () => useApp.setState({ authInfo: null })
    createRoot(document.getElementById('root')!).render(
      <LocaleProvider>
        <div className="am-app tangu-lovable" style={{ position: 'fixed', inset: 0, padding: '40px 56px', color: 'var(--text)', background: 'var(--bg)', fontFamily: 'var(--font-body)' }}>
          <h1 style={{ fontSize: 28, margin: '0 0 12px' }}>周会记录</h1>
          {['讨论了下个版本的发布节奏，先把网页版的移动布局合进去。', '设计侧确认了色彩体系的第二轮调整，悬停一律用中性色。', '待办：整理 Android 外壳的返回链路，补一份真机录屏。'].map((l) => <p key={l} style={{ fontSize: 15, lineHeight: 1.8, margin: '0 0 8px' }}>{l}</p>)}
        </div>
        <WhatsNewHost />
        <TermsUpdateHost />
      </LocaleProvider>,
    )
  })
} else if (new URLSearchParams(location.search).has('ribbon')) {
  // 点击记账:mod+1..9 的 slot 分发靠它断言(见 ribbon-dnd.e2e.cjs 的 L 组)。
  const hits: string[] = []
  ;(window as unknown as { __rbHits: string[] }).__rbHits = hits
  const mk = (id: string, side: 'top' | 'bottom', name: string): void =>
    addRibbonIcon({ id, side, icon: Square, tooltip: () => name, onClick: () => hits.push(id) })
  for (const n of ['A', 'B', 'C', 'D']) mk(`t${n}`, 'top', `Top ${n}`)
  for (const n of ['A', 'B', 'C']) mk(`b${n}`, 'bottom', `Bot ${n}`)
  useRibbonStore.setState({ order: ['tA', 'tB', 'tC', 'tD'], bottomOrder: ['bA', 'bB', 'bC'] })
  // &pointer:Windows 那条指针拖拽(ribbonPointerDrag,只给 space: 条目)。上区换成 9 个 Space,撕出开窗记进 __rbTorn
  // (scripts/ribbon-overflow-drag.e2e.cjs 的指针一组)。
  if (new URLSearchParams(location.search).has('pointer')) {
    const torn: string[] = []
    ;(window as unknown as { __rbTorn: string[] }).__rbTorn = torn
    setDetachApi({ detach: () => {}, ribbonPointerDrag: true, openSpace: (id) => { torn.push(id) } })
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'].map((n) => `space:${n}`)
    for (const id of ids) mk(id, 'top', id.slice(6).toUpperCase())
    useRibbonStore.setState({ order: ids })
  }
  // 开关类命令(Command.checked):钉进命令区后按钮要带 aria-pressed / .is-on(ribbon-dnd.e2e 的 O 组)。
  const toggle = { on: false }
  ;(window as unknown as { __rbToggle: typeof toggle }).__rbToggle = toggle
  addCommand({ id: 'h-toggle', title: 'Harness toggle', checked: () => toggle.on, run: () => { toggle.on = !toggle.on } })
  // &unit:Unit 切换器(命令区那枚,同生产 side:'bottom')上架。stub 最小 host 面(getConfig/setConfig/名册/配对/
  // openExternal 记账)+ amadeusSync 布尔门 —— 这支仪器验切换器的 DOM/开合/两态几何与「设备行 =
  // 打开对方页面」的 URL 组装,不验真隧道/真配对(那半在 server relay.test.ts 与 electron/unitWeb.test.ts)。
  // 见 scripts/unit-switcher.check.cjs。
  if (new URLSearchParams(location.search).has('unit')) {
    const cfg: Record<string, unknown> = { mode: 'managed', unitHostEnabled: false, backendUrl: 'http://localhost:0', token: 't', modelId: '', cloudUrl: 'https://cloud.test' }
    const units = [
      { id: 'u-mba', name: 'MacBook Air', platform: 'darwin', icon: '🦊', online: true, lanUrl: 'http://192.168.1.20:8791' },
      { id: 'u-pc', name: '书房 PC', platform: 'win32', icon: null, online: false, lanUrl: null },
      // 隧道不在、局域网探得通(如对方没登录):能点 → 算在线,不进「离线设备」折叠(unit-switcher.check 判据)
      { id: 'u-mini', name: '客厅 mini', platform: 'darwin', icon: null, online: false, lanUrl: 'http://192.168.1.30:8791' },
      // P1-K1:手机是调用方、不开设备通道 → 切换器不列它(unit-switcher.check 判据)
      { id: 'u-phone', name: '口袋 Pixel', platform: 'android', icon: null, online: false, lanUrl: null, kind: 'phone' },
    ]
    const opened: string[] = []
    ;(window as unknown as { __unitOpened: string[] }).__unitOpened = opened
    const w = window as unknown as { tangu?: Record<string, unknown>; amadeusSync?: unknown }
    w.tangu = {
      ...(w.tangu ?? {}),
      getConfig: async () => ({ ...cfg }),
      // 父开关变了:真主进程经 refreshUnitHost → remoteSessions.notifyChanged 广播,桩在这里补同一拍(P1-K4)
      setConfig: async (patch: Record<string, unknown>) => { const next = Object.assign(cfg, patch); (window as unknown as { __rsPush?: () => unknown }).__rsPush?.(); return next },
      openExternal: async (url: string) => { opened.push(url) }, // openBrowser 在无浏览器视图时的回落口
      // 每次新数组(同真 IPC):名册刷新才看得出变化。&shared:带 { shared: true } 时多回一组「别人共享给当前账号的 Unit」(window.__sharedUnits 可改)
      unitsList: async (opts?: { shared?: boolean }) => ({ status: 200, json: { units: [...units], ...(opts?.shared === true && (window as unknown as { __sharedUnits?: unknown[] }).__sharedUnits ? { shared: [...(window as unknown as { __sharedUnits: unknown[] }).__sharedUnits] } : {}) } }),
      unitsUpdate: async () => ({ status: 200, json: { ok: true } }),
      unitsRemove: async () => ({ status: 200, json: { ok: true } }),
      unitHostStatus: async () => ({ running: cfg.unitHostEnabled as boolean, connected: false, unitId: null, lastError: null, webPort: 8791, lanUrl: 'http://192.168.1.5:8791' }),
      unitsPairedList: async () => (cfg.unitHostEnabled ? [{ id: 'p1', name: '客厅 iPad', createdAt: 1 }] : []),
      unitsPairedRemove: async () => ({ ok: true }),
      // P1-K5 &secrets=plaintext|locked|restart:设备凭据降级 / 锁定 / 要重启态(SecretStorageNotice 截图用);缺省 = 正常(不渲染)。
      // 重试 / 重新登记 / 重启 → 恢复正常。restart = macOS 钥匙串被拒绝(这次运行拿不到系统加密)。
      ...(() => {
        const mode = new URLSearchParams(location.search).get('secrets')
        let st = mode === 'plaintext'
          ? { level: 'plaintext', backend: 'basic_text', locked: [], restartRequired: false, lastError: null }
          : mode === 'locked'
            ? { level: 'os', backend: 'keychain', locked: ['unitPairing'], restartRequired: false, lastError: 'decrypt-failed' }
            : mode === 'restart'
              ? { level: 'unavailable', backend: 'keychain', locked: ['unitPairing'], restartRequired: true, lastError: 'os-crypto-unavailable' }
              : { level: 'os', backend: 'keychain', locked: [], restartRequired: false, lastError: null }
        const ok = { level: 'os', backend: 'keychain', locked: [], restartRequired: false, lastError: null }
        return {
          secretStorageStatus: async () => st,
          secretStorageRetry: async () => (st = ok),
          secretStorageResetUnitPairing: async () => (st = ok),
          secretStorageRelaunch: async () => (st = ok),
        }
      })(),
      // P1-K4:「允许远程会话」子开关桩(父开关跟 cfg.unitHostEnabled;&secrets=plaintext|locked|restart 时设备凭据不允许 → 置灰)。
      remoteSessions: (() => {
        const secretsMode = new URLSearchParams(location.search).get('secrets')
        let enabled = true
        const listeners = new Set<(v: unknown) => void>()
        // 同真主进程:父开关关着不问 K5(permitted=null = 未知)
        const view = () => ({ hostEnabled: cfg.unitHostEnabled === true, enabled, permitted: cfg.unitHostEnabled === true ? !secretsMode : null, maxApprovalMode: 'auto-edit', trusted: [], pending: [], accountEntry: 'none' })
        const push = () => { const v = view(); for (const cb of listeners) cb(v); return v }
        ;(window as unknown as { __rsPush: () => unknown }).__rsPush = push
        const w2 = window as unknown as { __rsGets: number }
        w2.__rsGets = 0 // unit-switcher.check:互联关着时切换器不许主动取视图(取 = 主进程问 K5 = 可能碰钥匙串)
        return {
          get: async () => { w2.__rsGets++; return view() },
          setEnabled: async (on: boolean) => {
            if (on && secretsMode) throw new Error("Error invoking remote method 'remoteSessions:setEnabled': Error: secret-store-insecure")
            enabled = on
            return push()
          },
          setMaxApprovalMode: async () => view(),
          revoke: async () => view(),
          allowAccount: async () => view(),
          onChanged: (cb: (v: unknown) => void) => { listeners.add(cb); return () => { listeners.delete(cb) } },
        }
      })(),
      // LAN 探针桩:MacBook Air 与客厅 mini 的直连地址可达,别的一律探不通。
      unitsProbeLan: async (lanUrl: string) =>
        lanUrl === 'http://192.168.1.20:8791' ? { instanceId: 'inst-mba', name: 'MacBook Air' }
          : lanUrl === 'http://192.168.1.30:8791' ? { instanceId: 'inst-mini', name: '客厅 mini' } : null,
      // P2P 桩:第一次打洞失败(考「出声回落中转」),之后成功回本机代理地址。
      unitsP2pOpen: (() => {
        let calls = 0
        return async (_id: string) => {
          calls += 1
          if (calls === 1) throw new Error('打洞超时(桩)')
          return { url: 'http://127.0.0.1:47123/' }
        }
      })(),
    }
    w.amadeusSync = { get: async () => ({ state: 'idle', side: 'local' }), onStatus: () => () => {} }
    // &unitpanel:再挂账号卡(头像面板上半的 Unit 段,AccountUnitSection;scripts/unit-panel.check.cjs)。
    // 账号是假的(authStatus 桩,不碰真登录);&many 多塞 18 台在线设备(考「只滚 Unit 段」);
    // &web = 网页主入口的桥(没有 unitsList / unitHostStatus,带 unitPublicEntry)→ 面板里不许出现 Unit 段;
    // &dark / &skin=<配色> / &lang=en 拍截图。
    const panelQ = new URLSearchParams(location.search)
    const unitPanel = panelQ.has('unitpanel')
    // &surface=part:远程面按旧形态(盖 .shell-work、Ribbon 留着)跑,验 UNIT_SURFACE_WHOLE=false 那一支(check:unitswitcher 用)
    if (panelQ.get('surface') === 'part') (window as unknown as { __forsionUnitSurfacePart?: boolean }).__forsionUnitSurfacePart = true
    if (unitPanel) {
      if (panelQ.has('many')) {
        for (let i = 1; i <= 18; i++) units.push({ id: `u-extra-${i}`, name: `Studio ${i}`, platform: i % 2 ? 'linux' : 'darwin', icon: null, online: true, lanUrl: null })
      }
      const calls: Array<[string, unknown]> = []
      ;(window as unknown as { __unitUpdates: typeof calls }).__unitUpdates = calls
      Object.assign(w.tangu!, {
        authStatus: async () => ({ loggedIn: true, tokenValid: true, cloudUrl: 'https://cloud.test', tokenSource: 'tangu-login', username: 'Lin', nickname: '林一' }),
        authAccounts: async () => [{ id: 'lin', cloudUrl: 'https://cloud.test', username: 'Lin', active: true }],
        forsionLogin: async () => { throw new Error('harness') },
        forsionLogout: async () => ({ ok: true }),
        accountQuota: async () => ({ status: 200, json: { dailyPercent: 28, weeklyPercent: 28, dailyLimit: 100, weeklyLimit: 500, weeklyResetAt: '2026-11-16' } }),
        unitsUpdate: async (id: string, patch: unknown) => { calls.push([id, patch]); return { status: 200, json: { ok: true } } },
        // 第二包:「在新窗口打开」「添加到桌面」只记下调用(主进程那半由 e2e:unitwindow 真跑)
        unitsOpenWindow: async (id: string) => { winCalls.push(['window', id]); return { ok: true } },
        unitsAddToDesktop: async (input: { id: string; fallbackName?: string; iconPng?: string }) => {
          winCalls.push(['desktop', input.id, Object.keys(input).sort().join(','), typeof input.iconPng === 'string' && input.iconPng.startsWith('data:image/png') ? 'png' : 'no-icon'])
          return { ok: false, code: 'unpackaged' }
        },
      })
      const winCalls: unknown[][] = []
      ;(window as unknown as { __unitWinCalls: typeof winCalls }).__unitWinCalls = winCalls
      // &shared:别人共享给当前账号的 Unit(一组三行:能进且睡着、不能进但要开的插件没装、不能进也没给 open;另一组一行只有英文标题)
      if (panelQ.has('shared')) {
        const g = { id: 'group-1', title: { zh: '星河工作室', en: 'Galaxy Studio' } }
        const role = { zh: '管理员', en: 'Admin' }
        ;(window as unknown as { __sharedUnits: unknown[] }).__sharedUnits = [
          { id: 's-studio-0001', name: '工作室 Unit', platform: 'linux', icon: null, online: true, sleeping: true, shared: { group: g, roleLabel: role, enter: 'frame' }, webUrl: 'https://s-studio-0001.units.cloud.test/api/units/s-studio-0001/proxy/web/' },
          { id: 's-biz-00002', name: '插件那台', platform: 'linux', icon: null, online: true, shared: { group: g, roleLabel: role, enter: 'none', open: { kind: 'space', plugin: 'not-installed' } } },
          { id: 's-plain-0003', name: '只读那台', platform: 'linux', icon: null, online: false, shared: { group: g, roleLabel: { zh: '成员', en: 'Member' }, enter: 'none' } },
          { id: 's-other-0004', name: 'Lab box', platform: 'linux', icon: null, online: true, shared: { group: { id: 'group-2', title: { en: 'Lab' } }, roleLabel: { en: 'Admin' }, enter: 'frame' }, webUrl: 'https://s-other-0004.units.cloud.test/api/units/s-other-0004/proxy/web/' },
          { id: 'bad', name: 'broken row', shared: { enter: 'frame' } }, // 坏行:丢
        ]
      }
      // &directory[=stale|404|gone]:账号的 Unit 目录桥(window.tangu.unitsDirectory,v1 回包;桩只在台架里)。
      // 一行组织 Unit(成员网页)、一行冻结的组织 Unit(只能开本机插件,插件没装)、一行公共 Unit(入口)、一行自己开的公共 Unit(设备通路 + 入口)。
      // stale = 第一次之后公共来源报 unavailable(留上次的行、组标题旁「可能不是最新」);404 = 老服务端;gone = 老 Extend 没有这个桥。
      // 两种退回都走 unitsList(没有公共组)。调用次数记在 window.__dirCalls。
      const dirQ = panelQ.get('directory')
      if (dirQ !== null) {
        const dw = window as unknown as { __dirCalls: number }
        dw.__dirCalls = 0
        const g = { id: 'org-h1', title: { zh: '示例组织', en: 'Example org' } }
        const role = { zh: '成员', en: 'Member' }
        const pubRows = [
          { id: 'd-pub-00003', kind: 'public-island', name: { zh: '公共示例', en: 'Public sample' }, icon: null, platform: null, group: null, role: 'visitor', roleLabel: { zh: '访客', en: 'Visitor' }, access: 'write', status: 'asleep',
            enter: [{ via: 'entry', url: 'https://pub.example.com/web/' }], place: { zh: '上海', en: 'Shanghai' } },
          { id: 'd-own-00004', kind: 'public-island', name: { zh: '我开的公共 Unit', en: 'My public Unit' }, icon: null, platform: null, group: null, role: 'owner', roleLabel: null, access: 'write', status: 'online',
            enter: [{ via: 'device' }, { via: 'entry', url: 'https://own.example.com/web/' }], device: { kind: 'server', lanUrl: null }, place: { zh: '北京', en: 'Beijing' } },
          { id: 'entry:site', kind: 'public-island', name: { zh: '名册入口', en: 'Listed entry' }, icon: null, platform: null, group: null, role: 'visitor', roleLabel: { zh: '访客', en: 'Visitor' }, access: 'write', status: 'unknown',
            enter: [{ via: 'entry', url: 'https://site.example.com/web/' }], place: null },
        ]
        if (dirQ !== 'gone') w.tangu!.unitsDirectory = async () => {
          dw.__dirCalls++
          if (dirQ === '404') return { status: 404, json: { error: 'not found' } }
          const stale = dirQ === 'stale' && dw.__dirCalls > 1
          return { status: 200, json: { v: 1, home: { url: null },
            sources: { devices: 'ok', orgs: 'ok', public: stale ? 'unavailable' : 'ok', personal: 'absent' },
            rows: [
              // 名册桩的 id 太短,过不了目录的 id 规则:补成合格的(只这条路径用)
              ...units.map((u) => ({ id: u.id.length >= 8 ? u.id : u.id + '-0000', kind: 'device', name: u.name, icon: u.icon, platform: u.platform, group: null, role: 'owner', roleLabel: null,
                access: 'write', status: u.online ? 'online' : 'offline', enter: [{ via: 'device' }], device: { lanUrl: u.lanUrl, ...((u as { kind?: string }).kind ? { kind: (u as { kind?: string }).kind } : {}) } })),
              { id: 'd-org-00001', kind: 'org-island', name: '团队 Unit', icon: null, platform: 'linux', group: g, role: 'member', roleLabel: role, access: 'write', status: 'online',
                enter: [{ via: 'workspace', path: '/units/d-org-00001/open?member=1' }] },
              { id: 'd-frz-00002', kind: 'org-island', name: '冻结那台', icon: null, platform: 'linux', group: g, role: 'member', roleLabel: role, access: null, status: 'unknown',
                enter: [{ via: 'space', plugin: 'not-installed' }], blocked: 'frozen' },
              ...(stale ? [] : pubRows),
            ] } }
        }
      }
      // &self:名册里有本机自己(互联关着,unitId 为 null、selfUnitId 认得出)→ 面板和设置页都不许列它
      if (panelQ.has('self')) {
        units.push({ id: 'u-self', name: '本机自己', platform: 'darwin', icon: null, online: true, lanUrl: null })
        const status = w.tangu!.unitHostStatus as () => Promise<Record<string, unknown>>
        w.tangu!.unitHostStatus = (async () => ({ ...(await status()), unitId: null, selfUnitId: 'u-self' })) as never
      }
      if (panelQ.has('web')) {
        delete w.tangu!.unitsList
        delete w.tangu!.unitHostStatus
        w.tangu!.unitPublicEntry = true
        // &entries[=asleep|offline|unlisted|one|fail]:运营方的公共 Unit 名册(window.tangu.unitWebEntries,AccountWebEntrySection)。
        // 本页假装在第一个入口里(__unitEntryHere:harness.html 不在任何入口路径下);unlisted = 本页不在名册里;one = 只有一个入口;
        // fail = 名册接口回 500(从没读到过 → 不画)。调用次数记在 window.__entryCalls。
        const entriesQ = panelQ.get('entries')
        if (entriesQ !== null) {
          const home = 'https://app.example.com/web/', other = 'https://other.example.com/web/'
          const ew = window as unknown as { __unitEntryHere?: string; __entryCalls: number }
          ew.__unitEntryHere = entriesQ === 'unlisted' ? 'https://elsewhere.example.com/web/' : `${home}deep/link`
          ew.__entryCalls = 0
          const rows = [
            { id: 'home', url: home, name: { zh: '默认', en: 'Default' }, place: { zh: '主站', en: 'Main' }, status: null },
            { id: 'other', url: other, name: { zh: '另一个入口', en: 'Other entry' }, place: { zh: '远方', en: 'Far' },
              status: entriesQ === 'asleep' || entriesQ === 'offline' ? entriesQ : 'online' },
          ]
          w.tangu!.unitWebEntries = async () => {
            ew.__entryCalls++
            if (entriesQ === 'fail') return { status: 500, json: null }
            return { status: 200, json: { entries: entriesQ === 'one' ? rows.slice(0, 1) : rows } }
          }
        }
        // &webdir[=member|stale]:网页上账号的 Unit 目录(unitsDirectory + unitDirectoryInfo 桩)。本页假装在 app.example.com/web/ 这个公共入口里;
        // member = 假装是组织成员页(当前 = 路径里的那台);stale = 第一次之后公共来源报 unavailable。
        const webDirQ = panelQ.get('webdir')
        if (webDirQ !== null) {
          const ew = window as unknown as { __unitEntryHere?: string; __dirCalls: number }
          const member = webDirQ === 'member'
          ew.__unitEntryHere = member ? 'https://team.example.com/api/units/d-org-00001/workspace/' : 'https://app.example.com/web/deep/link'
          ew.__dirCalls = 0
          const g = { id: 'org-h1', title: { zh: '示例组织', en: 'Example org' } }
          const role = { zh: '成员', en: 'Member' }
          w.tangu!.unitDirectoryInfo = () => ({ apiBase: member ? 'https://site.example.com/api' : 'https://api.example.com/api', accountId: 'acct-harness', member })
          w.tangu!.unitsDirectory = async () => {
            ew.__dirCalls++
            const stale = webDirQ === 'stale' && ew.__dirCalls > 1
            return { status: 200, json: { v: 1, home: { url: 'https://home.example.com/app/' },
              sources: { devices: 'ok', orgs: 'ok', public: stale ? 'unavailable' : 'ok', personal: 'absent' },
              rows: [
                { id: 'd-dev-00009', kind: 'device', name: '我的电脑', role: 'owner', status: 'online', enter: [{ via: 'device' }] },
                { id: 'd-org-00001', kind: 'org-island', name: '团队 Unit', group: g, role: 'member', roleLabel: role, access: 'write', status: 'online',
                  enter: [{ via: 'workspace', path: '/units/d-org-00001/open?member=1' }] },
                { id: 'd-frz-00002', kind: 'org-island', name: '冻结那台', group: g, role: 'member', roleLabel: role, access: null, status: 'unknown',
                  enter: [{ via: 'space', plugin: 'forsion-business' }], blocked: 'frozen' },
                ...(stale ? [] : [
                  { id: 'd-app-00005', kind: 'public-island', name: { zh: '本站', en: 'This site' }, role: 'visitor', status: 'online', enter: [{ via: 'entry', url: 'https://app.example.com/web/' }], place: { zh: '主站', en: 'Main' } },
                  { id: 'd-pub-00003', kind: 'public-island', name: { zh: '公共示例', en: 'Public sample' }, role: 'visitor', status: 'asleep', enter: [{ via: 'entry', url: 'https://other.example.com/web/' }], place: { zh: '上海', en: 'Shanghai' } },
                ]),
              ] } }
          }
        }
      }
      // &local[=self|unreadable|failed]:本机多 Unit 的桥桩(window.tangu.localUnits;主进程那半由 e2e:localunits 真跑)。
      // 名册四行:跑着的、没跑的(路径很长,考省略)、找不到的、对不上的。self = 当前进程就是第一行那台文件夹 Unit;
      // unreadable = 名册读不出;failed = list() 抛错。调用记在 window.__localCalls;window.__localExisting 控制「打开已有的」回什么码
      // (缺省 duplicate_id;'ok' = 加进来);window.__localOpenFail = open 回的错误码。
      // &noext:没有 Extend(名册 / 账号 / 额度的键都删掉,设备桥也没有)→ 只剩 localUnits,面板照样出来、头像点了开面板。
      const localQ = panelQ.get('local')
      if (localQ !== null) {
        const en = panelQ.get('lang') === 'en'
        const self = localQ === 'self'
        const rows = [
          { id: 'lu-lab', name: en ? 'Experiments' : '实验用', icon: '', path: `/Users/lin/Forsion Units/${en ? 'Experiments' : '实验用'}`, displayPath: `~/Forsion Units/${en ? 'Experiments' : '实验用'}`, state: 'running', current: self },
          { id: 'lu-demo', name: en ? 'Client demo' : '客户演示', icon: '🎬', path: '/Users/lin/Documents/Clients/2026 Spring Showcase/Forsion Units/demo', displayPath: '~/Documents/Clients/2026 Spring Showcase/Forsion Units/demo', state: 'stopped', current: false },
          { id: 'lu-old', name: en ? 'Old backup' : '旧备份', icon: '', path: '/Volumes/Backup/Forsion Units/old', displayPath: '/Volumes/Backup/Forsion Units/old', state: 'missing', current: false },
          { id: 'lu-copy', name: en ? 'Copied over' : '拷来的', icon: '', path: '/Users/lin/Desktop/copied', displayPath: '~/Desktop/copied', state: 'mismatch', current: false },
        ]
        const calls: unknown[][] = []
        const listeners = new Set<() => void>()
        const emit = (): void => { for (const cb of listeners) cb() }
        let n = 0
        const lw = window as unknown as { __localCalls: unknown[][]; __localExisting?: string; __localOpenFail?: string; __localEmit: () => void }
        lw.__localCalls = calls
        lw.__localEmit = emit
        w.tangu!.platform = 'darwin'
        w.tangu!.localUnits = {
          list: async () => {
            calls.push(['list'])
            if (localQ === 'failed') throw new Error("No handler registered for 'localUnits:list'")
            return {
              self: self ? { kind: 'folder', id: rows[0].id, name: rows[0].name, icon: rows[0].icon, path: rows[0].path, displayPath: rows[0].displayPath } : { kind: 'default' },
              units: localQ === 'unreadable' ? [] : rows.map((r) => ({ ...r })),
              registry: localQ === 'unreadable' ? 'unreadable' : 'ok',
              defaultParent: '/Users/lin/Forsion Units', defaultParentDisplay: '~/Forsion Units',
            }
          },
          create: async (input: { name: string; icon: string; parentDir?: string }) => {
            calls.push(['create', input])
            if (localQ === 'unreadable') return { ok: false, code: 'registry_unreadable' }
            if (rows.some((r) => r.name === input.name.trim())) return { ok: false, code: 'path_exists' }
            const parent = input.parentDir ? input.parentDir.replace('/Users/lin', '~') : '~/Forsion Units'
            const row = { id: `lu-new-${++n}`, name: input.name.trim(), icon: input.icon, path: `${input.parentDir ?? '/Users/lin/Forsion Units'}/${input.name.trim()}`, displayPath: `${parent}/${input.name.trim()}`, state: 'stopped', current: false }
            rows.push(row)
            emit()
            return { ok: true, unit: { ...row } }
          },
          chooseParent: async () => { calls.push(['chooseParent']); return { path: '/Users/lin/Desktop', display: '~/Desktop' } },
          addExisting: async () => {
            calls.push(['addExisting'])
            const code = lw.__localExisting ?? 'duplicate_id'
            if (code !== 'ok') return { ok: false, code }
            const row = { id: `lu-found-${++n}`, name: en ? 'Moved in' : '搬来的', icon: '', path: '/Users/lin/Moved', displayPath: '~/Moved', state: 'stopped', current: false }
            rows.push(row)
            emit()
            return { ok: true, unit: { ...row } }
          },
          open: async (id: string) => { calls.push(['open', id]); return lw.__localOpenFail ? { ok: false, code: lw.__localOpenFail } : { ok: true } },
          rename: async (id: string, patch: { name?: string; icon?: string }) => {
            calls.push(['rename', id, patch])
            const r = rows.find((x) => x.id === id)
            if (!r) return { ok: false, code: 'not_found' }
            Object.assign(r, patch)
            emit()
            return { ok: true, unit: { ...r } }
          },
          reveal: async (id: string) => { calls.push(['reveal', id]); return { ok: true } },
          remove: async (id: string) => {
            calls.push(['remove', id])
            const i = rows.findIndex((x) => x.id === id)
            if (i < 0) return { ok: false, code: 'not_found' }
            if (rows[i].current) return { ok: false, code: 'is_self' }
            rows.splice(i, 1)
            emit()
            return { ok: true }
          },
          // 图标在渲染层画好(1024px PNG data URL)跟着 id 一起交;只记有没有、是不是 PNG
          addToDesktop: async (id: string, opts?: { iconPng?: string; fallbackName?: string }) => { calls.push(['addToDesktop', id, typeof opts?.iconPng === 'string' && opts.iconPng.startsWith('data:image/png') ? 'png' : 'no-icon', opts?.fallbackName ?? null]); return { ok: true } },
          onChanged: (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } },
        }
      }
      if (panelQ.has('noext')) {
        for (const k of ['unitsList', 'unitsUpdate', 'unitsRemove', 'unitHostStatus', 'authStatus', 'authAccounts', 'forsionLogin', 'forsionLogout', 'accountQuota', 'unitsOpenWindow', 'unitsAddToDesktop', 'unitsP2pOpen', 'unitsProbeLan']) delete w.tangu![k]
      }
      applyRealTheme(resolveInitialLang(), panelQ.get('skin') || resolveInitialSkin(), panelQ.get('skin') || resolveInitialBg(), panelQ.has('dark') ? 'dark' : 'light')
      if (panelQ.get('lang') === 'en') setLocaleGlobal('en')
    }
    // &unitbind:中转设备页的绑定桩(真主进程那半由 e2e:unitwindow 跑)。裸 Chromium 的 <webview> 是未知元素:
    // 给它补一个按元素递增的 getWebContentsId;unitsBindFrame 记下调用那一刻那张 webview 的 src,晚一点回 ok。
    if (panelQ.has('unitbind')) {
      const ids = new WeakMap<Element, number>()
      let next = 100
      Object.defineProperty(HTMLElement.prototype, 'getWebContentsId', {
        configurable: true,
        value(this: HTMLElement) { if (this.tagName !== 'WEBVIEW') throw new Error('not a webview'); if (!ids.has(this)) ids.set(this, next++); return ids.get(this) },
      })
      const binds: Array<{ webContentsId: number; unitId: string; srcAtCall: string | null }> = []
      ;(window as unknown as { __unitBinds: typeof binds }).__unitBinds = binds
      w.tangu!.unitsBindFrame = (async (input: { webContentsId: number; unitId: string }) => {
        const el = Array.from(document.querySelectorAll('webview')).find((x) => ids.get(x) === input.webContentsId)
        binds.push({ ...input, srcAtCall: el?.getAttribute('src') ?? null })
        await new Promise((r) => setTimeout(r, 150))
        return { ok: true }
      }) as never
    }
    void Promise.all([import('./components/UnitSwitcher'), import('./stores/appStore'), import('./components/AccountCard'), import('./components/unitRoster'), import('./stores/popupQueue')]).then(([{ UnitSwitcher, UnitRemoteSurface, UnitSettings, useUnitRemote, runUnitRoute }, { useApp }, { AccountCard, accountCardWanted }, { useUnitRoster }, { usePopupQueue }]) => {
      useApp.setState({ desktopConfig: { ...cfg } as never })
      if (panelQ.has('unitbind')) Object.assign(window as unknown as Record<string, unknown>, { __unitRemote: useUnitRemote })
      addRibbonIcon({ id: 'rb-unit', side: 'bottom', component: UnitSwitcher })
      if (unitPanel) {
        const toasts: string[] = []
        Object.assign(window as unknown as Record<string, unknown>, { __unitRemote: useUnitRemote, __runUnitRoute: runUnitRoute, __roster: useUnitRoster, __units: units, __toasts: toasts, __popupQueue: usePopupQueue })
        // 挂不挂账号卡跟产品同一个判别式(bootstrapEngine 用的 accountCardWanted):&noext 没 Extend 时只靠本机多 Unit 挂上
        if (accountCardWanted(false)) addRibbonIcon({ id: 'rb-account', side: 'bottom', pinned: true, component: ({ expanded }: { expanded: boolean }) => <AccountCard compact={!expanded} onToast={(text) => { toasts.push(text) }} /> })
      }
      // 远程面(设备行「整个主区切过去」)也挂上:裸 harness 无 .shell-work → 组件原地渲染,CSS 退化 fixed 覆盖
      const rsHost = document.createElement('div')
      // 同产品的 Shell 封箱(.shell-host { isolation: isolate }):远程面 z 400 关在箱里,body 一层的账号面板稳压其上
      rsHost.style.isolation = 'isolate'
      document.body.appendChild(rsHost)
      // 设置 › 设备:胶囊点开走 openSettings('units')(harness 无浮窗 = 窗内设置),这里只挂那一页(真 SettingsModal 太重)。
      const UnitSettingsHost = (): React.ReactElement | null => {
        const open = useApp((s) => s.settingsOpen && s.settingsTab === 'units')
        return open ? <div className="unitset-harness" style={{ position: 'fixed', left: 260, top: 24, width: 560, maxHeight: 'calc(100vh - 48px)', overflow: 'auto', zIndex: 500 }}><UnitSettings /></div> : null
      }
      createRoot(rsHost).render(<><UnitRemoteSurface /><UnitSettingsHost />{unitPanel && <AskStringHost />}</>)
    })
  }
  installHotkeys() // 裸挂 Ribbon 没有 Shell,热键分发得自己装
  // 快捷键提示的符号按 data-platform 走(宿主启动时写);仪器钉死 mac 一路,断言才不看 CI 跑在什么系统上。
  document.documentElement.dataset.platform = 'mac'
  ;(window as unknown as { __rb: typeof useRibbonStore }).__rb = useRibbonStore
  // &unit 挂真 LocaleProvider(P1-K5:SecretStorageNotice 要拍 zh / en 两种真实截图;没有 Provider 时 useI18n 恒回中文)。
  // 只包 &unit:别的 ribbon 台架按中文文案选元素,换成跟随页面语言会假红。
  const unitLocale = new URLSearchParams(location.search).has('unit')
  createRoot(document.getElementById('root')!).render(unitLocale ? <LocaleProvider><RibbonHarness /></LocaleProvider> : <RibbonHarness />)
} else if (new URLSearchParams(location.search).has('modelpill')) {
  // 模型 / Effort 菜单:真组件裸挂,肉眼/截图核对三行结构与 Max 特效(几何契约由 scripts/model-menu.check.cjs 钉)。
  const modelPillParams = new URLSearchParams(location.search)
  const modelPillMode = modelPillParams.has('dark') ? 'dark' : 'light'
  if (modelPillParams.has('glass')) applyRealTheme('genesis-2', resolveInitialSkin(), resolveInitialBg(), modelPillMode)
  else if (modelPillMode === 'dark') {
    document.documentElement.dataset.mode = 'dark'
    document.documentElement.classList.add('dark')
  }
  const GROUPS = [
    { label: 'zhipu', options: [{ id: 'glm-4.7', name: 'GLM-4.7' }, { id: 'glm-4.6', name: 'GLM-4.6' }, { id: 'glm-air', name: 'GLM-4.5-Air' }] },
    { label: 'deepseek', options: [{ id: 'ds-v32', name: 'DeepSeek-V3.2-Exp' }, { id: 'ds-r1', name: 'DeepSeek-R1' }] },
  ]
  // ?tierlock[=<上限>]:Forsion 云端组带倍率,额度视图下发 modelMultiplierCap(缺省 2.5)→ 倍率更高的变淡带锁;
  // ?tierlock&current 起步就选着一个用不了的(老会话 / 换了档位),看药丸上的锁
  const tierLock = modelPillParams.has('tierlock')
  if (tierLock) {
    const cap = Number(modelPillParams.get('tierlock') || 2.5)
    GROUPS.unshift({ label: 'Forsion', source: 'forsion', options: [
      { id: 'f-luna', name: 'GPT-6 Luna', source: 'forsion', multiplier: 1 },
      { id: 'f-sol', name: 'GPT-6 Sol', source: 'forsion', multiplier: 2.5 },
      { id: 'f-opus', name: 'Claude Opus', source: 'forsion', multiplier: 5, ...(modelPillParams.has('trial') ? { tags: [{ text: '限时 Trial', color: 'amber', kind: 'trial' }, { text: 'new', color: 'green' }] } : {}) },
      { id: 'f-ultra', name: 'Gemini Ultra', source: 'forsion', multiplier: 8 },
    ] } as never)
    // ?tierlock&trial[=<剩几小时>]:Claude Opus 限时开放中(缺省还剩 15 天;=3 看最后 24 小时的「今天 HH:mm」),
    // 带着服务端给旧版补的「限时 Trial」标签(新版不显示它)
    const trialHours = Number(modelPillParams.get('trial') || 15 * 24)
    const modelTrials = modelPillParams.has('trial') ? [{ modelId: 'f-opus', endsAt: new Date(Date.now() + trialHours * 3_600_000).toISOString() }] : undefined
    window.tangu = {
      ...(window.tangu || {}),
      accountQuota: async () => ({ status: 200, json: { dailyLimit: 100, weeklyLimit: 100, modelMultiplierCap: cap, ...(modelTrials ? { modelTrials } : {}) } }),
      // 公开方案的各档上限(同生产形状):锁住的模型写「X 起可用」;?tierlock&nooffer 扮旧服务端 / 拿不到,回落「升级后可用」
      ...(modelPillParams.has('nooffer') ? {} : { membershipOfferings: async () => ({ status: 200, json: { packages: [], membershipPlans: [
        { tier: 'plus', name: 'Plus', perks: { modelMultiplierCap: 2.5 } },
        { tier: 'pro', name: 'Pro', perks: { modelMultiplierCap: 5 } },
        { tier: 'max', name: 'Max', perks: { modelMultiplierCap: -1 } },
        { tier: 'ultra', name: 'Ultra', perks: { modelMultiplierCap: -1 } },
      ] } }) }),
      openPayCenter: async () => { (window as unknown as { __payOpened?: number }).__payOpened = ((window as unknown as { __payOpened?: number }).__payOpened || 0) + 1; return { ok: true } },
    } as never
  }
  const PillHarness = (): React.ReactElement => {
    const [id, setId] = useState(tierLock && modelPillParams.has('current') ? 'f-opus' : 'glm-4.7')
    const [lv, setLv] = useState<'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'>(modelPillParams.has('max') || modelPillParams.has('ultra') ? 'max' : 'high')
    // ?ultra 起步就在 Ultra 档;?allowultra 起步在「深」但滑杆带 Ultra 格(拍切进 Ultra 那一下的冲击波)
    const allowUltra = modelPillParams.has('ultra') || modelPillParams.has('allowultra')
    const [ultra, setUltra] = useState(modelPillParams.has('ultra'))
    // ?running 起步就在跑;右下角「运行」按钮来回切,看流星渐快 / 渐慢
    const [running, setRunning] = useState(modelPillParams.has('running'))
    const [defaults, setDefaults] = useState({ backgroundModelId: '', imageModelId: '', visionModelId: '' })
    // ?fast[=<目录说明>] 露出 Fast 行(缺省扮「2x speed, increased usage」那一类),?fast&faston 起步就开着;?ultrafast[=<说明>] 再露极速行(缺省「6x price」)
    const [fast, setFast] = useState<boolean | 'ultra'>(modelPillParams.has('faston'))
    const fastProps = modelPillParams.has('fast') ? { fast, fastTier: modelPillParams.get('fast') || '2x speed, increased usage', ...(modelPillParams.has('ultrafast') ? { ultrafastTier: modelPillParams.get('ultrafast') || '6x price' } : {}), onFastChange: setFast } : {}
    // 「上下文上限」行:GLM-4.7 扮 1M 模型(缺省封在 272k);选「最大」= 本机覆盖成 1M(与真 store 同形)
    const [ctxOverride, setCtxOverride] = useState<number | null>(new URLSearchParams(location.search).has('ctxmax') ? 1_000_000 : null)
    const modelsResponse = {
      models: [
        { id: 'glm-4.7', name: 'GLM-4.7', provider: 'zhipu', source: 'direct' as const, modelType: 'llm' as const, supportsVision: true, contextWindow: ctxOverride ?? 272_000, contextWindowSource: ctxOverride ? 'override' as const : 'family' as const, maxContextWindow: 1_000_000 },
        { id: 'glm-4.6', name: 'GLM-4.6', provider: 'zhipu', source: 'direct' as const, modelType: 'llm' as const, supportsVision: false },
        { id: 'ds-v32', name: 'DeepSeek-V3.2-Exp', provider: 'deepseek', source: 'forsion' as const, modelType: 'llm' as const },
        { id: 'gpt-image-1', name: 'GPT Image 1', provider: 'openai', source: 'forsion' as const, modelType: 'image_gen' as const },
      ],
      directProviders: [], defaultModelId: 'glm-4.7', backgroundModelId: 'ds-v32', imageModelId: 'gpt-image-1', visionModelId: 'glm-4.7', contextWindowCap: 272_000, modelOverridesWritable: true, ultraUncapped: true,
    }
    return (
      // t2-chat-view = 子面板落位的边界(nestedPanelPlacement / useEdgeNudge 都认它);缺了子面板一律压在菜单上
      <div className="am-app tangu-lovable t2-chat-view" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end', padding: 24 }}>
        <div className="t2c-row" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="t2c-pill" data-harness-running={running ? '1' : '0'} onClick={() => setRunning((r) => !r)}>{running ? '运行中' : '空闲'}</button>
          <ModelPill
            modelId={id}
            groups={GROUPS}
            onSelect={setId}
            thinkingLevel={lv}
            onThinkingChange={(l, u) => { setLv(l); if (u !== undefined) setUltra(u) }}
            allowUltra={allowUltra}
            ultra={ultra}
            running={running}
            modelsResponse={modelsResponse}
            defaultModelIds={defaults}
            onDefaultModelChange={(slot, modelId) => setDefaults((d) => ({ ...d, [slot]: modelId }))}
            onContextWindowChange={(_id, tokens) => setCtxOverride(tokens)}
            {...fastProps}
          />
        </div>
      </div>
    )
  }
  // &lang=en:挂真 LocaleProvider 拍英文(不挂时 useI18n 恒回中文,其余用法照旧)
  if (modelPillParams.get('lang') === 'en') setLocaleGlobal('en')
  createRoot(document.getElementById('root')!).render(modelPillParams.get('lang') === 'en' ? <LocaleProvider><PillHarness /></LocaleProvider> : <PillHarness />)
} else if (new URLSearchParams(location.search).has('dashinteractive')) {
  const iso = new Date().toISOString()
  registerView({
    type: 'amadeus-editor', kind: 'entity', embeddable: true, idParam: 'notePath', fileMatch: VIEW_FILE_MATCH['amadeus-editor'],
    displayName: '笔记编辑器', icon: Square, factory: (props) => <DashEditorProbe {...props} />,
    dashboard: { sizes: ['lg', 'full', 'workspace'], defaultSize: 'workspace', surface: 'workspace' },
  })
  usePageStore.setState({
    activePage: DASH_FILE, vaultRoot: '/harness', status: 'ready', pages: [DASH_FILE, '笔记甲.md'], files: [],
    manifest: {
      schema: PAGE_SCHEMA, id: 'harness-dashinteractive', title: 'Dash Interactive Harness', createdAt: iso, updatedAt: iso,
      compiler: { version: 'harness' },
      root: { type: 'stack', children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: '1' }] }] }] },
      blocks: { 1: { type: 'markdown' } },
      fmExtra: ['dashboard3:', '  "1": [0, 12, 8]'].join('\n'),
    },
    blocks: { 1: { id: '1', type: 'markdown', content: '```view\ntype: amadeus-editor\nnotePath: 笔记甲.md\n```' } },
  })
  createRoot(document.getElementById('root')!).render(<DashGridHarness />)
} else if (new URLSearchParams(location.search).has('dashdata')) {
  const iso = new Date().toISOString()
  const DB = '台账.db'
  // 真 amadeus-db 视图:图表升格为 db 视图类型后,数据面的正路是「db 卡 + 卡内 chart 视图」,
  // 台架必须用生产视图活化(仪器 G20 系:视图体 / 页面级筛选跟随 / 切视图写回围栏 / 快捷加卡)。
  registerView({
    type: 'amadeus-db', kind: 'entity', embeddable: true, idParam: 'dbPath', fileMatch: VIEW_FILE_MATCH['amadeus-db'],
    displayName: '多维表', icon: Square, factory: (p) => <AmadeusDbView {...p} />,
    dashboard: { sizes: ['lg', 'full', 'workspace'], defaultSize: 'workspace', surface: 'workspace' },
  })
  const dataIds = ['1', '2', '3', '4']
  usePageStore.setState({
    activePage: DASH_FILE, vaultRoot: '/harness', status: 'ready', pages: [DASH_FILE], files: [DB],
    manifest: {
      schema: PAGE_SCHEMA, id: 'harness-dashdata', title: 'Dash Data Harness', createdAt: iso, updatedAt: iso,
      compiler: { version: 'harness' },
      root: { type: 'stack', children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: dataIds.map((ref) => ({ ref })) }] }] },
      blocks: Object.fromEntries(dataIds.map((id) => [id, { type: 'markdown' }])),
      fmExtra: ['dashboard3:', '  "1": [0, 3, 2]', '  "2": [1, 3, 2]', '  "3": [2, 6, 3]', '  "4": [3, 6, 5]'].join('\n'),
    },
    blocks: {
      1: { id: '1', type: 'markdown', content: '```stat\nsource: 台账.db\nlabel: 总行数\n```' },
      2: { id: '2', type: 'markdown', content: '```stat\nsource: 台账.db\ncol: 金额\nstat: sum\nlabel: 金额合计\n```' },
      3: { id: '3', type: 'markdown', content: '```chart\nsource: 台账.db\ngroup: 状态\nkind: bar\n```' },
      4: { id: '4', type: 'markdown', content: '```view\ntype: amadeus-db\ndbPath: 台账.db\nview: 图表\n```' },
    },
  })
  useDbStore.setState({
    entries: {
      [DB]: {
        status: 'ok', path: DB,
        data: {
          version: 1, name: '台账',
          columns: [
            { id: 'c1', name: '状态', type: 'select', options: ['进行中', '已完成'] },
            { id: 'c2', name: '金额', type: 'number' },
          ],
          rows: [
            { id: 'r1', cells: { c1: '进行中', c2: 100 } },
            { id: 'r2', cells: { c1: '进行中', c2: 200 } },
            { id: 'r3', cells: { c1: '已完成', c2: 50 } },
            { id: 'r4', cells: { c1: '已完成', c2: null } },
          ],
          views: [
            { id: 'v1', name: '表格', type: 'table' },
            { id: 'v2', name: '图表', type: 'chart', groupBy: 'c1' },
          ],
        },
      },
    },
  })
  createRoot(document.getElementById('root')!).render(<DashGridHarness />)
} else if (new URLSearchParams(location.search).has('dbdemo')) {
  // ?dbdemo:裸挂 DatabaseEmbed,种一张用满 2.8 新面(公式/关联表/引用/附件/表格分组/多列排序)的表
  // + 一张被关联的目标表。观感自查与 db 新特性仪器的底座(&dark 走暗色)。
  const dark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  // 台架没有 amadeus-asset:// 协议:附件缩略图一律回一张 2x2 PNG,让 <img> 真的能画出来。
  setAssetUrlBuilder(() =>
    `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#c86458"/><circle cx="56" cy="18" r="10" fill="#f2d16b"/></svg>')}`)
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready', pages: [], files: ['任务.db', '项目.db'] })
  useDbStore.setState({
    entries: {
      '项目.db': {
        status: 'ok', path: '项目.db',
        data: {
          version: 1, name: '项目',
          columns: [
            { id: 'pn', name: '名称', type: 'text' },
            { id: 'st', name: '状态', type: 'select', options: ['进行中', '已完成'] },
            { id: 'bu', name: '预算', type: 'number' },
            // 反向引用(rollup):扫 任务.db 的 r1 列,含本行 id 的任务标题拼接
            { id: 'bk', name: '任务', type: 'lookup', refDb: '任务.db', lookupBackCol: 'r1', lookupCol: 'c1', lookupAgg: 'join' },
          ],
          rows: [
            { id: 'p1', cells: { pn: '网站改版', st: '进行中', bu: 12000 } },
            { id: 'p2', cells: { pn: '内部工具', st: '已完成', bu: 3000 } },
          ],
        },
      },
      '任务.db': {
        status: 'ok', path: '任务.db',
        data: {
          version: 1, name: '任务',
          columns: [
            { id: 'c1', name: '任务', type: 'text' },
            { id: 'c2', name: '状态', type: 'select', options: ['待办', '进行中', '完成'] },
            { id: 'c3', name: '工时', type: 'number' },
            { id: 'c4', name: '单价', type: 'number' },
            { id: 'f1', name: '小计', type: 'formula', formula: '{工时}*{单价}' },
            { id: 'r1', name: '项目', type: 'rowlink', refDb: '项目.db', multiple: true },
            { id: 'k1', name: '项目状态', type: 'lookup', lookupRel: 'r1', lookupCol: 'st', lookupAgg: 'join' },
            { id: 'a1', name: '附件', type: 'file' },
            // 2026-09-02 追加(只追加、不改既有列名:db-colorder.check 按表头名找列):自动编号(带前缀)+ 创建时间
            { id: 'n1', name: '编号', type: 'autonumber', prefix: 'T-' },
            { id: 'd1', name: '创建时间', type: 'created' },
          ],
          rows: [
            { id: 't1', cells: { c1: '首页视觉稿', c2: '进行中', c3: 8, c4: 200, r1: ['p1', 'p2'], a1: 'img/首页.png', n1: 1, d1: '2026-09-01T09:30' } },
            { id: 't2', cells: { c1: '接口联调', c2: '待办', c3: 5, c4: 300, r1: 'p1', n1: 2, d1: '2026-09-01T10:00' } },
            { id: 't3', cells: { c1: '数据迁移脚本', c2: '完成', c3: 3, c4: 300, r1: 'p2', a1: 'doc/迁移说明.pdf', n1: 3, d1: '2026-09-01T11:15' } },
            { id: 't4', cells: { c1: '周报整理', c2: '待办', c3: 1, c4: 100, n1: 4, d1: '2026-09-02T08:00' } },
            { id: 't5', cells: { c1: '发布检查单', c2: '进行中', c3: 2, c4: 150, r1: 'p2', a1: 'img/清单.png', n1: 5, d1: '2026-09-02T08:45' } },
          ],
          views: [
            { id: 'v1', name: '表格', type: 'table', groupBy: 'c2', sorts: [{ colId: 'f1', dir: 'desc' }, { colId: 'c1', dir: 'asc' }], sort: { colId: 'f1', dir: 'desc' } },
            { id: 'v2', name: '画廊', type: 'gallery' },
            { id: 'v3', name: '筛选', type: 'table', filterMode: 'or', filters: [{ colId: 'c2', op: 'eq', value: '进行中' }, { colId: 'c3', op: 'gt', value: 4 }] },
          ],
        },
      },
    },
  })
  createRoot(document.getElementById('root')!).render(
    <div className="amadeus-root am-app tangu-lovable" data-mode={dark ? 'dark' : 'light'} style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 24, background: 'var(--bg)' }}>
      <DatabaseEmbed target="任务.db" pagePath="demo.md" />
    </div>,
  )
} else if (new URLSearchParams(location.search).has('erp')) {
  // ?erp:电脑销售ERP 捆绑包(Forsion-Instrumentality-Project/pc-erp)的渲染面仪器(scripts/erp.check.cjs)。
  // 台架开不了 bundle Space(没有 window.tangu.spacesList),所以这里只挂 DatabaseEmbed:内联一份**形状忠实**的
  // 迷你夹具(库存 / 出库 / 订单三张,裸名路径;含多值关联、反向引用、autonumber、created、format 公式、看板),
  // 外层类名照 AmadeusDbView 摆(像生产 tab)。`&db=<路径>` 选表、`&view=<视图中文名>` 选视图、`&dark` 走真主题。
  // 注入口 window.__erp.load(entries) 整份换表并重挂(检查脚本的负对照 / 将来读真种子用)。
  // ⚠️ 夹具字段名跟 shared/amadeus/db/schema.ts:13 的 DbColumn 走(multiple / lookupBackCol / prefix);
  //    refDb 必须逐字等于 entries 的键;反向 join 分隔符是顿号 `、`。
  //    不打 readDatabase/writeDatabase 桩会进 dbStore 的 500ms 重试环(看板拖卡就触发),照 ?upage 打内存桩。
  const erpQs = new URLSearchParams(location.search)
  const dark = erpQs.has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  const g = window as unknown as { amadeus?: Record<string, unknown>; __erp?: unknown }
  const mem = new Map<string, string>()
  Object.assign(g.amadeus ?? (g.amadeus = {}), {
    readDatabase: (_page: string, ref: string) => {
      const raw = mem.get(ref)
      return Promise.resolve(raw ? { status: 'ok', path: ref, data: JSON.parse(raw) } : { status: 'missing' })
    },
    writeDatabase: (p: string, data: unknown) => { mem.set(p, JSON.stringify(data)); return Promise.resolve() },
  })
  const STOCK = '库存表.db', OUT = '出库记录.db', ORDER = '订单总表.db', TASK = '任务表.db'
  // 任务表的日期相对今天算:甘特轴恒含今天,写死 2026-03 会让轴拉到半年宽、今日线在屏外
  const erpDay = (n: number): string => {
    const t = new Date()
    const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + n)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const ERP_FIXTURE: Record<string, DbFile> = {
    [STOCK]: {
      version: 1, name: '库存表',
      columns: [
        { id: 's_name', name: '货物名称', type: 'text' },
        { id: 's_sku', name: '唯一编号', type: 'autonumber', prefix: 'SKU-' },
        { id: 's_type', name: '硬件类型', type: 'select', options: ['cpu', '显卡', '内存', '硬盘'] },
        { id: 's_price', name: '单价/JPY', type: 'number' },
        { id: 's_qty', name: '数量', type: 'number' },
        { id: 's_locked', name: '锁单数量', type: 'number' },
        { id: 's_out', name: '出库行', type: 'lookup', refDb: OUT, lookupBackCol: 'x_part', lookupCol: 'x_title', lookupAgg: 'join' },
        // 可编辑投影列(W2-A,erp.check L3/L4):出库记录里 x_part 指回本行的行,渲 chip、picker 改**出库记录**的 x_part;本表磁盘无 cell
        { id: 's_links', name: '出库(投影)', type: 'lookup', refDb: OUT, lookupBackCol: 'x_part', lookupKind: 'links' },
      ],
      rows: [
        { id: 's01', cells: { s_name: 'Intel i5-12400F', s_sku: 1, s_type: 'cpu', s_price: 22000, s_qty: 5, s_locked: 1 } },
        { id: 's02', cells: { s_name: 'RTX 4060 8G', s_sku: 2, s_type: '显卡', s_price: 48000, s_qty: 4, s_locked: 1 } },
        { id: 's03', cells: { s_name: 'DDR5 32G', s_sku: 3, s_type: '内存', s_price: 15000, s_qty: 6, s_locked: 0 } },
        { id: 's04', cells: { s_name: '1T SSD', s_sku: 4, s_type: '硬盘', s_price: 9000, s_qty: 8, s_locked: 0 } },
      ],
      views: [{ id: 'v1', name: '表格', type: 'table' }, { id: 'v2', name: '按类型', type: 'table', groupBy: 's_type' }],
    },
    [OUT]: {
      version: 1, name: '出库记录',
      columns: [
        { id: 'x_title', name: '备注', type: 'text' },
        { id: 'x_part', name: '配件', type: 'rowlink', refDb: STOCK },
        // 芯片显示列(L1):订单总表首列是「客户」,芯片要显示订单号 ORD-x 而不是客户名
        { id: 'x_order', name: '订单总表', type: 'rowlink', refDb: ORDER, titleCol: 'o_no' },
        { id: 'x_qty', name: '出库数量', type: 'number' },
        { id: 'x_status', name: '订单状态', type: 'select', options: ['未确认', '已确认', '已取消', '已完成'] },
        { id: 'x_time', name: '时间', type: 'created' },
        { id: 'x_price', name: '单价/JPY', type: 'lookup', lookupRel: 'x_part', lookupCol: 's_price' },
      ],
      rows: [
        { id: 'x1', cells: { x_title: '张三-CPU', x_part: 's01', x_order: 'o1', x_qty: 1, x_status: '未确认', x_time: '2026-03-15T09:31' } },
        { id: 'x2', cells: { x_title: '张三-显卡', x_part: 's02', x_order: 'o1', x_qty: 1, x_status: '未确认', x_time: '2026-03-15T09:31' } },
        { id: 'x3', cells: { x_title: '李四-内存', x_part: 's03', x_order: 'o2', x_qty: 1, x_status: '已确认', x_time: '2026-03-20T10:01' } },
        // 刻意长的备注(19 字;单独一行,别动 x1-x3 的文案:别的断言按 x_title 取键):订单总表 李四「出库行」= x3、x4
        // 顿号拼接共 25 字,以 nowrap 显示,外层 grid 会把全表列宽拉到它 —— erp.check E9c/E9d 钉宽度上界用;出库记录看板因此是 4 卡
        { id: 'x4', cells: { x_title: 'DDR5 32G 6000MHz 套条', x_part: 's03', x_order: 'o2', x_qty: 1, x_status: '已确认', x_time: '2026-03-20T10:02' } },
      ],
      views: [{ id: 'v1', name: '表格', type: 'table' }, { id: 'v2', name: '看板', type: 'kanban', groupBy: 'x_status' }],
    },
    [ORDER]: {
      version: 1, name: '订单总表',
      columns: [
        { id: 'o_customer', name: '客户', type: 'text' },
        { id: 'o_no', name: '订单号', type: 'autonumber', prefix: 'ORD-' },
        { id: 'o_status', name: '订单状态', type: 'select', options: ['未确认', '已确认', '已完成', '已取消'] },
        { id: 'o_created', name: '创建日期', type: 'created' },
        { id: 'o_ship', name: '运费', type: 'number' },
        // 候选限定(L2):三个硬件槽位各只列对应「硬件类型」的 SKU(飞书那侧的 filterInfo)
        { id: 'o_cpu', name: 'CPU', type: 'rowlink', refDb: STOCK, refFilter: [{ colId: 's_type', op: 'eq', value: 'cpu' }] },
        { id: 'o_gpu', name: '显卡', type: 'rowlink', refDb: STOCK, refFilter: [{ colId: 's_type', op: 'eq', value: '显卡' }] },
        { id: 'o_ssd1', name: '硬盘1', type: 'rowlink', refDb: STOCK, refFilter: [{ colId: 's_type', op: 'eq', value: '硬盘' }] },
        { id: 'o_ssd1n', name: '硬盘1/数量', type: 'number' },
        // 多值关联(D1):一格挂多枚 chip;正向多值 lookup sum(D1)
        { id: 'o_extra', name: '配件(多选)', type: 'rowlink', refDb: STOCK, multiple: true },
        { id: 'o_p_cpu', name: 'CPU单价/JPY', type: 'lookup', lookupRel: 'o_cpu', lookupCol: 's_price' },
        { id: 'o_p_gpu', name: '显卡单价/JPY', type: 'lookup', lookupRel: 'o_gpu', lookupCol: 's_price' },
        { id: 'o_p_ssd1', name: '硬盘1单价/JPY', type: 'lookup', lookupRel: 'o_ssd1', lookupCol: 's_price' },
        { id: 'o_p_extra', name: '配件总价/JPY', type: 'lookup', lookupRel: 'o_extra', lookupCol: 's_price', lookupAgg: 'sum' },
        { id: 'o_hw', name: '硬件总额/JPY', type: 'formula', formula: '{CPU单价/JPY}+{显卡单价/JPY}+{硬盘1单价/JPY}*max({硬盘1/数量},1)+{配件总价/JPY}' },
        { id: 'o_fee', name: '服务费/JPY', type: 'formula', formula: '8000+{硬件总额/JPY}*0.03*1.1' },
        { id: 'o_total', name: '总计/JPY', type: 'formula', formula: '{运费}+{硬件总额/JPY}+{服务费/JPY}' },
        { id: 'o_deposit', name: '定金/JPY', type: 'formula', formula: 'round({总计/JPY}*0.2)' },
        // format 公式(D3):created 串取前 10 位;日期写死,别依赖 today()
        { id: 'o_month', name: '月份', type: 'formula', formula: 'if({创建日期}=="","",format({创建日期},"YYYY-MM"))' },
        // 反向引用(D2):出库记录里 x_order 指回本行的备注,顿号拼接
        { id: 'o_lines', name: '出库行', type: 'lookup', refDb: OUT, lookupBackCol: 'x_order', lookupCol: 'x_title', lookupAgg: 'join' },
      ],
      rows: [
        // 硬件 22000+48000+9000*2+(15000+9000)=112000;服务费 11696;总计 125196;定金 25039
        { id: 'o1', cells: { o_customer: '张三', o_no: 1, o_status: '未确认', o_created: '2026-03-15T09:30', o_ship: 1500, o_cpu: 's01', o_gpu: 's02', o_ssd1: 's04', o_ssd1n: 2, o_extra: ['s03', 's04'] } },
        { id: 'o2', cells: { o_customer: '李四', o_no: 2, o_status: '已确认', o_created: '2026-03-20T10:00', o_cpu: 's01' } },
        { id: 'o3', cells: { o_customer: '王五', o_no: 3, o_status: '已完成', o_created: '2026-04-01T08:00' } },
      ],
      views: [
        { id: 'v1', name: '订单总表', type: 'table' },
        { id: 'v2', name: '看板', type: 'kanban', groupBy: 'o_status' },
        // 表单视图(F1-F3):必填客户,默认状态未确认;字段集由渲染端按列类型算(计算列/盖章列不进)
        { id: 'v3', name: '下单表单', type: 'form', form: { required: ['o_customer'], defaults: { o_status: '未确认' }, desc: { o_customer: '客户姓名' }, submitText: '提交订单' } },
      ],
    },
    // 任务表(形状照 pc-erp seed 的 TASK 缩):甘特视图仪器(erp.check G 系列)+ 层级树 / 日期分组仪器(T 系列)。
    // 5 行 = 区间(已过)/ 今天单日 / 带时刻单日 / 区间(将来)/ 无日期;
    // 「甘特」只设 startCol(区间写在同一格,endCol 缺 = 同列);「甘特(截止)」走独立结束列 t_due + 周档。
    // t_parent = **自指**关联列(refDb 就是本表):k1 ← k2 ← k3 一条三级链,k4/k5 各自为根 —— 层级树(T1/T2)靠它。
    // ⚠️ 四个日期恰好落在四个不同的日子(−3 / 0 / +2 / +5),日档分组恒为 4 组 + 未设置,T4 的组数才是个定数。
    [TASK]: {
      version: 1, name: '任务表',
      columns: [
        { id: 't_title', name: '文本', type: 'text' },
        { id: 't_type', name: '任务类型', type: 'multiselect', options: ['装机', '送货', '维修', '采购'] },
        { id: 't_status', name: '任务状态', type: 'select', options: ['待执行', '已完成'] },
        { id: 't_date', name: '日期', type: 'calendarDate' },
        { id: 't_due', name: '截止', type: 'calendarDate' },
        { id: 't_staff', name: '工作人员', type: 'text' },
        { id: 't_parent', name: '父任务', type: 'rowlink', refDb: TASK },
      ],
      rows: [
        { id: 'k1', cells: { t_title: '装机任务-张三', t_type: ['装机'], t_status: '已完成', t_date: `${erpDay(-3)}/${erpDay(-1)}`, t_staff: '阿强' } },
        { id: 'k2', cells: { t_title: '送货-张三', t_type: ['送货'], t_status: '待执行', t_date: erpDay(0), t_staff: '阿强', t_parent: 'k1' } },
        { id: 'k3', cells: { t_title: '维修-李四', t_type: ['维修'], t_status: '待执行', t_date: `${erpDay(2)}T10:00/${erpDay(2)}T11:30`, t_parent: 'k2' } },
        { id: 'k4', cells: { t_title: '采购-配件', t_type: ['采购'], t_status: '待执行', t_date: `${erpDay(5)}/${erpDay(9)}`, t_due: erpDay(12) } },
        { id: 'k5', cells: { t_title: '待排期-王五', t_type: ['装机'], t_status: '待执行' } },
      ],
      views: [
        { id: 'v1', name: '表格', type: 'table' },
        { id: 'v2', name: '甘特', type: 'gantt', gantt: { startCol: 't_date' } },
        { id: 'v3', name: '甘特(截止)', type: 'gantt', gantt: { startCol: 't_date', endCol: 't_due', scale: 'week' } },
        { id: 'v4', name: '层级', type: 'table', treeCol: 't_parent' },
        { id: 'v5', name: '按日', type: 'table', groupBy: 't_date' }, // groupUnit 缺 = 日档(读端 dateGroupUnitOf)
        { id: 'v6', name: '按月', type: 'table', groupBy: 't_date', groupUnit: 'month' },
      ],
    },
  }
  const loadErp = (entries: Record<string, DbFile>) => {
    mem.clear()
    for (const [k, v] of Object.entries(entries)) mem.set(k, JSON.stringify(v))
    usePageStore.setState({ vaultRoot: '/harness', status: 'ready', pages: [], files: Object.keys(entries) })
    useDbStore.setState({ entries: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { status: 'ok' as const, path: k, data: v }])) })
  }
  const erpTarget = erpQs.get('db') ?? ORDER
  const erpView = erpQs.get('view')
  function ErpHarness() {
    const [gen, setGen] = useState(0)
    useEffect(() => {
      g.__erp = {
        load: (entries: Record<string, DbFile>) => { loadErp(entries); setGen((x) => x + 1) },
        fixture: () => JSON.parse(JSON.stringify(ERP_FIXTURE)) as Record<string, DbFile>,
        dbs: () => Object.keys(useDbStore.getState().entries),
        current: () => erpTarget,
      }
    }, [])
    return (
      <div className="am-app tangu-lovable amx-pane amx-dbview" data-mode={dark ? 'dark' : 'light'} data-flat="0" style={{ position: 'fixed', inset: 0, overflow: 'auto' }}>
        <DatabaseEmbed key={gen} target={erpTarget} pagePath={erpTarget} initialView={erpView} />
      </div>
    )
  }
  loadErp(ERP_FIXTURE)
  createRoot(document.getElementById('root')!).render(<ErpHarness />)
} else if (new URLSearchParams(location.search).has('dashmount')) {
  // ?dashmount:**插件仪表盘挂载接缝的真渲染面**(mountPluginDashboard,不依赖笔记库)。
  // 钉:① vaultRoot 恒 null 也能把真 GridView 挂进裸 div;② 手排(setFmExtra)经内存 sink 回到
  // onLayout(而不是写库);③ 卸载后再挂,layoutText 传回 → 手排存活。见 scripts/dashmount.check.cjs。
  const dark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  const kpi = (id: string, label: string, value: string) => ({ kind: 'stat' as const, id, label, value, w: 4, h: 2 })
  const recipe = {
    cards: [
      { kind: 'section' as const, id: 'sec-kpi', label: '服务器状态 · mount-host' },
      kpi('kpi-users', '总用户数', '14'), kpi('kpi-req', 'API 请求(30天)', '244'), kpi('kpi-tok', 'Token 总量(30天)', '585.8 万'),
      kpi('kpi-ok', '成功调用(30天)', '244'), kpi('kpi-rate', '成功率(30天)', '100%'), kpi('kpi-pts', '积分消耗(30天)', '5,859.39'),
      { kind: 'text' as const, id: 'tbl-models', w: 6, h: 5, md: '### 模型 TOP 5\n\n| # | 模型 | 调用 | Token |\n|--:|------|----:|------:|\n| 1 | DeepSeek-V4-Pro | 244 | 585.8 万 |' },
    ],
  }
  const host = document.getElementById('root')!
  host.style.cssText = 'position:fixed;inset:0;overflow:auto' // 模拟 PluginViewHost 的 overflow:auto 容器
  const layouts: string[] = []
  let current: { dispose: () => void; scope: string } | null = null
  const w = window as unknown as { __dashMount: unknown; __layouts: string[] }
  w.__layouts = layouts
  const mount = (layoutText?: string | null): void => {
    void import('./amadeus/plugins/dashboardSurface').then((m) => {
      current = m.mountPluginDashboard('harness-plugin', host, { recipe, layoutText, onLayout: (t) => { layouts.push(t) } })
      ;(w.__dashMount as { scope: string }).scope = current.scope
    })
  }
  w.__dashMount = {
    scope: '',
    remountWithLastLayout: () => { current?.dispose(); current = null; mount(layouts[layouts.length - 1] ?? null) },
    dispose: () => { current?.dispose(); current = null },
    // 仪器用:直接对内存作用域 store 写 fmExtra(模拟排版台的一次手排),不经 UI 拖拽
    setFmExtra: (text: string) => pageStoreFor((w.__dashMount as { scope: string }).scope).getState().setFmExtra(text),
    fmExtra: () => pageStoreFor((w.__dashMount as { scope: string }).scope).getState().manifest?.fmExtra ?? '',
  }
  mount(null)
} else if (new URLSearchParams(location.search).has('tablemount')) {
  // ?tablemount:**插件原生表接缝的真渲染面**(ctx.table.mount → mountPluginTable,只读 + 内存行)。
  // 挂载点故意套一层复刻插件皮肤 `.fsa-adm` 的盒子(`container-type: inline-size` + `overflow: auto`)——
  // 那两条正是把 `position:fixed` 弹层锚歪并裁掉的元凶,不套上就恒绿。见 scripts/tablemount.check.cjs。
  const dark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  useTheme.setState({ mode: dark ? 'dark' : 'light', modePref: dark ? 'dark' : 'light' }) // 表面读的是 store 的 mode,不是文档属性
  const rootEl = document.getElementById('root')!
  rootEl.style.cssText = 'position:fixed;inset:0;overflow:auto;padding:32px 24px'
  const skin = document.createElement('div')
  skin.setAttribute('data-hook', 'plug-skin')
  skin.style.cssText = 'container-type:inline-size;overflow:auto;max-height:340px;border:1px solid rgba(127,127,127,.35);border-radius:8px'
  const host = document.createElement('div')
  skin.appendChild(host)
  rootEl.appendChild(skin)
  const ROWS: TableSpec['rows'] = [
    { id: 'm1', cells: { name: { text: 'DeepSeek-V4-Pro', sub: 'deepseek/v4-pro · intentionally very long secondary description that must not size the column', avatar: { letter: 'D', attrs: { 'data-hook': 'fb-avatar' } } }, calls: { text: '58.5 万', sortValue: 585000 }, day: '2026-09-05', state: 'on', pub: true, site: { text: 'deepseek.com', href: 'https://deepseek.com' } } },
    { id: 'm2', cells: { name: { text: 'Qwen3-Max', sub: 'qwen/qwen3-max', dot: 'green' }, calls: { text: '9', sortValue: 9 }, day: '2026-09-01', state: 'off', pub: false, site: null } },
    { id: 'm3', cells: { name: { text: 'moon/shot 1', mono: true, title: '带斜杠的 id' }, calls: { text: '1.2 万', sortValue: 12000 }, day: '2026-08-20', state: 'on', pub: true, site: null } },
    { id: 'm4', cells: { name: 'Claude-Fable', calls: { text: '77', sortValue: 77 }, day: '2026-08-11', state: { value: 'off' }, pub: false, site: null } },
    { id: 'm5', cells: { name: { text: 'Aeon-mini', tone: 'muted' }, calls: { text: '3', sortValue: 3 }, day: '2026-07-30', state: 'on', pub: true, site: null } },
  ]
  const w = window as unknown as {
    __tableMount: { opened: string[]; rendered: number; renderedRows: number[]; sorts: Array<{ key: string; dir: string } | null>; acts: string[]; mounted: boolean; update(n: number): void; dispose(): void }
  }
  w.__tableMount = { opened: [], rendered: 0, renderedRows: [], sorts: [], acts: [], mounted: false, update: () => {}, dispose: () => {} }
  // 面板既有的**委托点击**必须照样收得到原生操作按钮(整个接缝的兼容承诺)。
  document.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null
    if (el) w.__tableMount.acts.push(el.getAttribute('data-act') || '')
  })
  const specOf = (n: number): TableSpec => ({
    id: 'models',
    ...(new URLSearchParams(location.search).has('tablegroup') ? { groupBy: { key: 'state', sort: 'manual' as const, order: ['off', 'on'], hideEmpty: true } } : {}),
    columns: [
      { key: 'name', label: '模型', kind: 'text', width: 200 },
      { key: 'calls', label: '调用', kind: 'number' },
      { key: 'day', label: '日期', kind: 'date', format: 'day' },
      { key: 'state', label: '状态', kind: 'select', options: [{ value: 'on', label: '启用', color: 'green' }, { value: 'off', label: '停用', color: 'gray' }] },
      { key: 'pub', label: '公开', kind: 'check' },
      { key: 'site', label: '主页', kind: 'url' },
    ],
    rows: ROWS.slice(0, n),
    actionsLabel: '操作',
    actions: (row) => [{ act: 'm-edit', label: '编辑', attrs: { 'data-id': row.id } }],
    rowAttrs: (row) => ({ 'data-act': 'm-row', 'data-id': row.id }),
    selectedId: 'm2',
    empty: '没有模型',
    onRowOpen: (row) => { w.__tableMount.opened.push(row.id) },
    onSort: (s) => { w.__tableMount.sorts.push(s) },
    // ⚠️提交后取行数:H1 若把 db→local 的同步放进 useEffect,这一发就会读到**上一批**行,
    //   下面 T9 的 renderedRows 断言正是为了抓这种「onRender 早于数据落地」的静默错位。
    onRender: (el) => { w.__tableMount.rendered += 1; w.__tableMount.renderedRows.push(el.querySelectorAll('.amx-db-row:not(.amx-db-hrow):not(.amx-db-statsrow)').length) },
  })
  // ?tablemount&tablefold:规则行折叠(TableSpec.fold)—— 形状照 API 用量表:每个用户每 30 分钟一条汇总行。
  // 时刻按**本地时钟**造再转 ISO(带 Z),跑在哪个时区窗口都对齐到 :00 / :30。
  const at = (h: number, m: number): string => new Date(2026, 8, 21, h, m).toISOString()
  const USAGE: Array<[string, string, string, string, number, number, boolean]> = [
    ['u1', at(14, 27), 'alice', 'gpt-5', 1200, 0.82, true],
    ['u2', at(14, 10), 'alice', 'claude-fable', 800, 1.5, true],
    ['u3', at(14, 3), 'alice', 'gpt-5', 500, 0.3, false],
    ['u4', at(14, 5), 'bob', 'gpt-5', 90, 0.05, true],
    ['u5', at(15, 2), 'alice', 'gpt-5', 60, 0.04, true],
    ['u6', at(15, 1), 'alice', 'gpt-5', 40, 0.02, true],
    ['u7', at(14, 59), 'carol', 'qwen3-max', 7000, 3.1, true],
    ['u8', at(14, 40), 'carol', 'deepseek-v4', 9000, 4.2, true],
  ]
  const foldSpecOf = (minutes: number): TableSpec => ({
    id: 'usage',
    partial: true,
    fold: {
      by: ['user'], time: 'at', minutes,
      // 只接管积分列(负号 + 两位小数 + 琥珀色,与成员行同款);其余列走通用汇总
      summary: (rows) => ({ cost: { text: '-' + rows.reduce((a, r) => a + Number((r.cells.cost as { sortValue: number }).sortValue), 0).toFixed(2), tone: 'amber' } }),
    },
    columns: [
      { key: 'at', label: '时间', kind: 'date' },
      { key: 'user', label: '用户', kind: 'text' },
      { key: 'model', label: '模型', kind: 'text' },
      { key: 'tokens', label: 'Tokens', kind: 'number' },
      { key: 'cost', label: '积分', kind: 'text' },
      { key: 'ok', label: '状态', kind: 'select', options: [{ value: 'ok', label: '成功', color: 'green' }, { value: 'fail', label: '失败', color: 'red' }] },
    ],
    rows: USAGE.map(([id, t, user, model, tokens, cost, ok]) => ({
      id, cells: { at: t, user, model, tokens, cost: { text: '-' + cost.toFixed(2), tone: 'amber', sortValue: cost }, ok: ok ? 'ok' : 'fail' },
    })),
    rowAttrs: (row) => ({ 'data-act': 'u-row', 'data-id': row.id }),
    onSort: (sv) => { w.__tableMount.sorts.push(sv) },
  })
  const foldMode = new URLSearchParams(location.search).has('tablefold')
  // ?tablemount&tablewidth:自适应列宽对着真字体复核 —— 主内容就是 autoColumnWidth.test.ts 里那份实测样本
  // (数字多 / 全大写 / 全角标点 / m、w 多),第一格带头像。加 &sysfont 把界面字体换成系统字体
  // (-apple-system / system-ui,macOS 上是 SF)。两套字体下都不许有主内容被截。
  // ⚠️ 一个样本一列:列宽取同列各行的最大值,样本竖着排在一列里,最长的那条会把别的全盖住 ——
  //    负对照实跑过,估算退回旧版照样全绿。
  const widthMode = new URLSearchParams(location.search).has('tablewidth')
  const WIDTH_SAMPLES = ['phone_13900000001_1791006181995', 'xuanxichen636@gmail.com', 'FORSION_OFFICIAL_ACCOUNT', '2026-10-10 14:03',
    '4000 8888 2345 6789', 'Research database interactions · 交互调研', '项目记录（第二版），已完成', 'www.communications-management.com',
    'Windows Media Manager', 'suspended', '11111111111']
  const widthSpec: TableSpec = {
    id: 'widths',
    columns: WIDTH_SAMPLES.map((_, i) => ({ key: `s${i}`, label: `S${i + 1}`, kind: 'text' as const })),
    rows: [{ id: 'w', cells: Object.fromEntries(WIDTH_SAMPLES.map((text, i) => [`s${i}`, i === 0 ? { text, sub: 'avatar + sub', avatar: { letter: 'P' } } : text])) }],
  }
  if (widthMode) {
    skin.style.maxHeight = 'none'
    if (new URLSearchParams(location.search).has('sysfont')) document.documentElement.style.setProperty('--font-ui', '-apple-system, BlinkMacSystemFont, system-ui')
  }
  void import('./amadeus/plugins/tableSurface').then((m) => {
    const handle = m.mountPluginTable('harness-plugin', host, widthMode ? widthSpec : foldMode ? foldSpecOf(30) : specOf(5))
    ;(w.__tableMount as unknown as { fold(minutes: number): void }).fold = (minutes) => handle.update(foldSpecOf(minutes))
    w.__tableMount.update = (n) => handle.update(specOf(n))
    w.__tableMount.dispose = () => handle.dispose()
    w.__tableMount.mounted = true
  })
} else if (new URLSearchParams(location.search).has('dashrecipe')) {
  // ?dashrecipe:**配方编译器的真渲染面**——compileDashboardRecipe 的字节经真解码器
  // (parseBody/parseFrontmatter/parseLayout)进 pageStore,再由真 DashboardGridView 渲染。
  // 钉「编译出的文件在真 Dashboard 里长对样」:literal stat 卡有值、section 键名对
  // (title: 不是 label:,发错=恒「未命名分区」)。夹具形状=server-admin 插件的总览配方。
  const iso = new Date().toISOString()
  // 与 server-admin 插件的总览配方同形:KPI 六卡 w4(三列两整行)+ 排行两张表格文本卡并排 + 页脚。
  // 排行表 2026-09-21 起是五列(名称 / 积分 ↓ / 调用 / Token,缺省按积分排)—— 半宽卡里放不放得下要靠这里的真渲染截图看
  const table = (title: string, nameCol: string, rows: Array<[string, string, string, string]>) =>
    `### ${title}\n\n| # | ${nameCol} | 积分 ↓ | 调用 | Token |\n|--:|------|----:|----:|------:|\n` +
    rows.map((r, i) => `| ${i + 1} | ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} |`).join('\n')
  const kpi = (id: string, label: string, value: string) => ({ kind: 'stat' as const, id, label, value, w: 4, h: 2 })
  const compiled = compileDashboardRecipe({
    cards: [
      { kind: 'section', id: 'sec-kpi', label: '服务器状态 · demo-host' },
      kpi('kpi-users', '总用户数', '1,234'),
      kpi('kpi-req', 'API 请求(30天)', '5.7 万'),
      kpi('kpi-tok', 'Token 总量(30天)', '1.23 亿'),
      kpi('kpi-ok', '成功调用(30天)', '5.6 万'),
      kpi('kpi-rate', '成功率(30天)', '98.6%'),
      kpi('kpi-pts', '积分消耗(30天)', '321.5'),
      { kind: 'section', id: 'sec-rank', label: '用量排行(30天)' },
      { kind: 'text', id: 'tbl-models', w: 6, h: 5, md: table('模型 TOP 5', '模型', [['deepseek-v4-pro-thinking', '1,281.71', '500', '620 万'], ['claude-y', '840.25', '2,000', '3,100 万'], ['gpt-x', '101.5', '3,000', '8,520 万'], ['qwen-w', '12.08', '120', '88 万'], ['glm-v', '0.45', '45', '12 万']]) },
      { kind: 'text', id: 'tbl-users', w: 6, h: 5, md: table('用户 TOP 5', '用户', [['bob', '1,100.06', '1,600', '2,900 万'], ['alice', '923.4', '4,000', '9,000 万'], ['carol', '88', '900', '400 万'], ['dave', '7.7', '77', '30 万'], ['eve', '0.12', '12', '2 万']]) },
      { kind: 'text', id: 'meta', w: 12, h: 1, md: '数字取自打开一刻;再点一次「总览」即刷新,手动排过的布局会保留。' },
    ],
  }, { pageId: 'harness-dashrecipe', now: iso })
  if (!compiled.ok) {
    document.body.textContent = 'RECIPE-FAIL:' + compiled.error
  } else {
    const text = compiled.text
    ;(window as unknown as { __recipeBytes: string }).__recipeBytes = text
    const fm = parseFrontmatter(text)
    const parsed = parseBody(stripFrontmatter(text))
    const ids: string[] = []
    const blocks: Record<string, { id: string; type: string; content: string }> = {}
    for (const b of parsed) if (b.id) { ids.push(b.id); blocks[b.id] = { id: b.id, type: 'markdown', content: b.content } }
    usePageStore.setState({
      activePage: DASH_FILE, vaultRoot: '/harness', status: 'ready', pages: [DASH_FILE], files: [],
      manifest: {
        schema: PAGE_SCHEMA, id: fm.amadeus_page || 'harness-dashrecipe', title: 'Recipe', createdAt: iso, updatedAt: iso,
        compiler: { version: 'harness' },
        root: parseLayout(fm.amadeus_layout),
        blocks: Object.fromEntries(ids.map((id) => [id, { type: 'markdown' }])),
        fmExtra: extractFrontmatterExtra(text),
      },
      blocks,
    })
    createRoot(document.getElementById('root')!).render(<DashGridHarness />)
  }
} else if (new URLSearchParams(location.search).has('dashgrid')) {
  const iso = new Date().toISOString()
  registerView({
    type: 'dashv', kind: 'aux', embeddable: true, displayName: 'Dash Probe', icon: Square,
    factory: (p) => <DashViewProbe {...p} />,
    dashboard: { sizes: ['wide', 'lg', 'full'], defaultSize: 'wide', surface: 'summary', factory: (p, ctx) => <DashCompactProbe {...p} size={ctx.size} /> },
  })
  for (const [type, name] of [['todo-list', '待办'], ['calendar', '日历']] as const) {
    registerView({
      type, kind: 'collection', embeddable: true, displayName: name, icon: Square,
      factory: (p) => <DashViewProbe {...p} />,
      dashboard: { sizes: ['wide', 'lg', 'full'], defaultSize: 'lg', surface: 'summary', factory: (p, ctx) => <DashCompactProbe {...p} size={ctx.size} /> },
    })
  }
  registerView({ type: 'amadeus-pdf', kind: 'entity', embeddable: true, idParam: 'probePath', fileMatch: VIEW_FILE_MATCH['amadeus-pdf'], displayName: 'File Probe', icon: Square, factory: (p) => <DashFileProbe {...p} /> })
  // `&cards=4x3,6x5`:换成这组尺寸的文本卡,给探针复现具体几何。
  const sized = new URLSearchParams(location.search).get('cards')?.split(',').map((s) => s.split('x').map(Number))
  const gridIds = sized ? sized.map((_, i) => String(i + 1)) : ['1', '2', '3', '4', '5', '6', '7']
  usePageStore.setState({
    activePage: DASH_FILE, vaultRoot: '/harness', status: 'ready', pages: [DASH_FILE, '笔记甲.md'], files: ['手册.pdf', '图.png'],
    manifest: {
      schema: PAGE_SCHEMA, id: 'harness-dashgrid', title: 'Dash Grid Harness', createdAt: iso, updatedAt: iso,
      compiler: { version: 'harness' },
      root: { type: 'stack', children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: gridIds.map((ref) => ({ ref })) }] }] },
      blocks: Object.fromEntries(gridIds.map((id) => [id, { type: 'markdown' }])),
      // 刻意混三种来源:clock 停在默认档(sm,从没动过 → DP 可自动拼行换挡)、text 是「手调过的
      // 旧小尺寸」(3×2 ≠ text 默认 wide → 尺寸是铁的,只被夹到每轴下界 4×3)、view 手调到 lg。
      // 钉「手调=硬值 / 未动=可弹」的分界(2026-08-31 打回后收窄)。
      fmExtra: [
        'tags: [harness]', 'dashboard3:',
        ...(sized ? sized.map(([w, h], i) => `  "${i + 1}": [${i}, ${w}, ${h}]`) : [
          '  "1": [0, 12, 1]', '  "2": [1, 3, 2]', '  "3": [2, 3, 2]', '  "4": [3, 6, 5]',
          '  "5": [4, 12, 1]', '  "6": [5, 6, 3]', '  "7": [6, 6, 3]',
        ]),
      ].join('\n'),
    },
    blocks: sized ? Object.fromEntries(gridIds.map((id) => [id, { id, type: 'markdown', content: `卡片 ${id}` }])) : {
      1: { id: '1', type: 'markdown', content: '```section\ntitle: 今天\n```' },
      2: { id: '2', type: 'markdown', content: '```clock\ntz: Asia/Shanghai\n```' },
      3: { id: '3', type: 'markdown', content: '随手记：把常看的东西摆成一页。' },
      4: { id: '4', type: 'markdown', content: '```view\ntype: dashv\nn: 1\n```' },
      5: { id: '5', type: 'markdown', content: '```section\ntitle: 最近\n```' },
      6: { id: '6', type: 'markdown', content: '这是一段普通文本块，在网格里和别的卡片一样有外壳。' },
      7: { id: '7', type: 'markdown', content: '```view\ntype: dashv\nn: 2\n```' },
    },
  })
  createRoot(document.getElementById('root')!).render(<DashGridHarness />)
} else if (new URLSearchParams(location.search).has('dashboard')) {
  const iso = new Date().toISOString()
  // ⚠️ 必须 `embeddable`:渲染入口按白名单复查(卡片源码是 md 文本,谁都能往里写注册键)。
  //    不加的话卡片只会渲染成「视图 dashv 不支持嵌入卡片」—— D7 整格测的就成了那句提示。
  registerView({ type: 'dashv', kind: 'aux', embeddable: true, displayName: 'Dash Probe', icon: Square, factory: (p) => <DashViewProbe {...p} /> })
  // 档 1 同款声明(idParam + fileMatch)→ 加卡菜单该给它挂「…」并走选取面板。后缀借 .pdf:
  // `pickSpecOf` 的候选判据是 `fileMatchViewType(path) === type`,台架不另造一张后缀表。
  registerView({ type: 'amadeus-pdf', kind: 'entity', embeddable: true, idParam: 'probePath', fileMatch: VIEW_FILE_MATCH['amadeus-pdf'], displayName: 'File Probe', icon: Square, factory: (p) => <DashFileProbe {...p} /> })
  // ⚠️ 这里注册的是**生产那一个** `OutlineView`(不是替身)。作用域隔离这条不变式必须由真组件
  //    走一遍:自实现一个带 Provider 的探针只能证明「这个探针写对了」,而真正会切走仪表盘 store 的
  //    风险在 `ScopedPageOutline` 身上(Codex 2026-08-25 评审)。
  registerView({ type: 'outline', kind: 'aux', embeddable: true, displayName: 'Outline', icon: Square, factory: (p) => <OutlineView {...p} /> })
  usePageStore.setState({
    activePage: DASH_FILE,
    vaultRoot: '/harness',
    status: 'ready',
    pages: [DASH_FILE, '笔记甲.md'],
    files: ['手册.pdf', '图.png'],
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-dash',
      title: 'Dash Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: '1' }, { ref: '2' }, { ref: '3' }, { ref: '4' }] }] }],
      },
      blocks: { 1: { type: 'markdown' }, 2: { type: 'markdown' }, 3: { type: 'markdown' }, 4: { type: 'markdown' } },
      // 天气卡片要联网,harness 里不放(网络断言不是这支仪器的活儿)。
      // 卡片4(view)刻意摆在最右下角:D4/D6 会把卡片2/3 挪来挪去,压上就成了「回弹」而不是被测行为。
      // 画布版布局键(px 自由矩形)。**别退回旧 `dashboard:` 网格键** —— 那会让视图判成「可迁移」,
      // 出转换横幅、一张卡都不摆(2026-08-25 实证:`check:dashboard` 就是这么死了整整一轮)。
      // 卡片刻意拉开距离:S2 的松手排斥有 18px 空气层,挨太近的两张会在拖拽断言里互相推开。
      fmExtra: ['tags: [harness]', 'dashboard2:', '  "1": [0, 0, 300, 180]', '  "2": [360, 0, 260, 150]', '  "3": [0, 240, 300, 180]', '  "4": [700, 320, 300, 200]'].join('\n'),
    },
    blocks: {
      1: { id: '1', type: 'markdown', content: '第一张卡片' },
      2: { id: '2', type: 'markdown', content: '```clock\ntz: Asia/Shanghai\n```' },
      3: { id: '3', type: 'markdown', content: '第三张卡片' },
      4: { id: '4', type: 'markdown', content: '```view\ntype: dashv\nn: 1\n```' },
    },
  })
  // 仪器要按 scope 取「卡片自己那份 store」,验作用域隔离(生产代码不需要这个口子)。
  ;(window as unknown as { __pageStoreFor?: typeof pageStoreFor }).__pageStoreFor = pageStoreFor
  createRoot(document.getElementById('root')!).render(<DashHarness />)
} else if (new URLSearchParams(location.search).has('board-writing')) {
  const path = 'Tablet.excalidraw.md'
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready' })
  window.amadeus!.readDrawing = async () => ({ status: 'ok', path, source: sessionStorage.getItem(path) ?? blankDrawing(BLANK_SCENE_JSON) })
  window.amadeus!.writeDrawing = async (_, source) => { sessionStorage.setItem(path, source) }
  const root = createRoot(document.getElementById('root')!)
  const mount = () => root.render(<LocaleProvider><div className="am-app amx-pane amx-drawview" style={{ position: 'fixed', inset: 0 }}>
    <ExcalidrawEmbed target={path} pagePath={path} />
  </div></LocaleProvider>)
  Object.assign(window, { closeBoard: () => root.render(null) })
  mount()
} else if (new URLSearchParams(location.search).has('notebook')) {
  // 笔记本(.notebook.md):真 AmadeusNotebookView + 内存里的库。见 harness/notebook.tsx。
  void import('./harness/notebook').then(({ installNotebookHarness, NotebookHarness }) => {
    installNotebookHarness()
    createRoot(document.getElementById('root')!).render(<LocaleProvider><NotebookHarness /></LocaleProvider>)
  })
} else if (new URLSearchParams(location.search).has('board-shell')) {
  // 白板文件视图那条路(外壳 B + D 的宿主那半);?board 走的是不传 registerShell 的无外壳路径。见 harness/boardShell.tsx。
  void import('./harness/boardShell').then(({ installBoardShellHarness, BoardShellHarness }) => {
    installBoardShellHarness()
    createRoot(document.getElementById('root')!).render(<LocaleProvider><BoardShellHarness /></LocaleProvider>)
  })
} else if (new URLSearchParams(location.search).has('board')) {
  // 真 LocaleProvider:没有它 useI18n 恒回中文,英文界面的排版量不到(check:boardlive L31)
  createRoot(document.getElementById('root')!).render(<LocaleProvider><BoardHarness /></LocaleProvider>)
} else if (new URLSearchParams(location.search).has('mindmap')) {
  const iso = new Date().toISOString()
  const mm = JSON.stringify({ b2: { p: 'b1' }, b3: { p: 'b1' } }) // b2/b3 是 b1 的子节点
  // 2026-08-14 seam scope 化:真宿主(AmadeusPluginFileView)会给插件发绑定 `plug:<leaf.id>` 作用域的
  // per-view surface —— 台架必须把状态种进**那个 scope 的 store**,种门面等于种给别人(插件读不到)。
  const mmStore = pageStoreFor('plug:mm-harness')
  mmStore.setState({
    activePage: 'Harness.mindmap.md',
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-mm',
      title: 'MM Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: [
          { type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: 'b1' }, { ref: 'b2' }, { ref: 'b3' }] }] },
        ],
      },
      blocks: { b1: { type: 'markdown' }, b2: { type: 'markdown' }, b3: { type: 'markdown' } },
      fmExtra: `mindmap: '${mm}'`,
    },
    blocks: {
      b1: { id: 'b1', type: 'markdown', content: '中心节点' },
      b2: { id: 'b2', type: 'markdown', content: '子节点甲' },
      b3: { id: 'b3', type: 'markdown', content: '子节点乙' },
    },
  })
  ;(window as unknown as { __mm: unknown }).__mm = {
    store: mmStore,
    /** e2e 注入外置插件的构建产物(main.js 原文)。走的是真 setup 路径:new Function('ctx', code)。 */
    loadPlugin(code: string) {
      usePluginStore.getState().init([
        {
          id: 'mindmap',
          name: '思维导图',
          version: 'harness',
          setup: (ctx) => {
            const fn = new Function('ctx', code) as (c: unknown) => unknown
            const d = fn(ctx)
            return typeof d === 'function' ? (d as () => void) : undefined
          },
        },
      ])
    },
  }
  createRoot(document.getElementById('root')!).render(<MindmapHarness />)
} else if (new URLSearchParams(location.search).has('canvasplug')) {
  const iso = new Date().toISOString()
  // 同 ?mindmap:状态种进 per-view scope(plug:cv-harness),走真宿主发的 surface。
  const cvStore = pageStoreFor('plug:cv-harness')
  const cvfm = JSON.stringify({
    v: 1,
    n: { b1: { x: 40, y: 40 }, b2: { x: 420, y: 60, w: 340 } }, // b3 刻意不放置(验「未放置列」)
    e: [{ a: 'b1', b: 'b2', label: '关联' }],
    s: [{ id: 's1', t: 'rect', x: 40, y: 300, w: 200, h: 100 }],
  })
  cvStore.setState({
    activePage: CV_FILE,
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-cv',
      // 复现真实管线形态:导入的插件文件 title 就是带复合段的 'Harness.canvas' ——
      // NoteTitle 若被 manifest.title 短路,e2e 的「标题无后缀残段」断言才抓得到(评审 P1 假绿教训)。
      title: 'Harness.canvas',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: [
          { type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: 'b1' }, { ref: 'b2' }, { ref: 'b3' }] }] },
        ],
      },
      blocks: { b1: { type: 'markdown' }, b2: { type: 'markdown' }, b3: { type: 'markdown' } },
      // 哨兵键:fmExtra 是公共空间,画布的每次外科写都不许动别人的键(用户手写的 + 其它插件的)。
      // e2e 尾部逐字断言这两行幸存 —— 没有哨兵,整对象重写类回归会假绿(Codex P2)。
      fmExtra: `custom_note: 用户手写的键要幸存\nother_plugin: '{"keep":1}'\ncanvas: '${cvfm}'`,
    },
    blocks: {
      b1: { id: 'b1', type: 'markdown', content: '中心卡片' },
      b2: { id: 'b2', type: 'markdown', content: '第二卡片' },
      b3: { id: 'b3', type: 'markdown', content: '游离卡片' },
    },
  })
  ;(window as unknown as { __cv: unknown }).__cv = {
    store: cvStore,
    /** e2e 注入外置插件的构建产物(main.js 原文)。走的是真 setup 路径:new Function('ctx', code)。 */
    loadPlugin(code: string) {
      usePluginStore.getState().init([
        {
          id: 'canvas',
          name: '画布',
          version: 'harness',
          setup: (ctx) => {
            const fn = new Function('ctx', code) as (c: unknown) => unknown
            const d = fn(ctx)
            return typeof d === 'function' ? (d as () => void) : undefined
          },
        },
      ])
    },
  }
  createRoot(document.getElementById('root')!).render(<CanvasPlugHarness />)
} else if (new URLSearchParams(location.search).has('tagpanels')) {
  // 标签树 + tag: 搜索的真面板(scripts/tag-tree.check.cjs):内存库走与主进程同一份 tagCounts / tagSearch,界面是生产组件。
  const g = window as unknown as { amadeus: Record<string, unknown>; __vault: Map<string, string> }
  const seed: Record<string, string> = {
    'Plan.md': '---\ntags: [产品/路线图]\n---\n这一季先做 #产品/路线图 里的三件事\n',
    '2026-10.md': '# 2026-10\n\n### 2026-10-29T22:05:00\n\nMini 窗只放输入框 #产品/路线图\n\n### 2026-10-24T07:45:00\n\n回顾卡可以像抽牌 #产品/路线图 #设计\n\n### 2026-10-19T19:12:00\n\n别的事 #产品/用户\n',
    'Design.md': '暗色下卡片只比主区亮一档 #设计\n\n好的动效是看不见的 #设计\n',
    'Forsion.md': '更新日志 #Forsion/发版\n\n标签重命名 #Forsion/闪念盒\n\n`#代码` 里的不算\n',
    'Read.md': '第三章 #读书\n',
  }
  for (const [p, text] of Object.entries(seed)) g.__vault.set(p, text)
  const docs = (): TagSearchDoc[] => [...g.__vault].filter(([p]) => p.endsWith('.md')).map(([p, text]) => tagDocFromRaw(p, text))
  Object.assign(g.amadeus, {
    listTags: () => Promise.resolve(tagCounts(docs())),
    search: (query: string) => {
      const parsed = parseSearchQuery(query)
      const text = hasTagFilter(parsed) ? parsed.text.toLowerCase() : query.trim().toLowerCase()
      const textHit = (d: TagSearchDoc): SearchHit | null => (d.plain.toLowerCase().includes(text) ? { path: d.path, title: d.title, snippet: d.plain.slice(0, 80), line: 1, score: 1 } : null)
      if (hasTagFilter(parsed)) return Promise.resolve(tagSearch(docs(), parsed, textHit, text ? [text] : []))
      return Promise.resolve(docs().flatMap((d) => textHit(d) ?? []))
    },
  })
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready' })
  const dark = new URLSearchParams(location.search).has('dark')
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), dark ? 'dark' : 'light')
  void import('./amadeusPanels').then(({ AmadeusSearchView, AmadeusTagsView }) => {
    createRoot(document.getElementById('root')!).render(
      <HostLocaleProvider>
        <div className="amadeus-root am-app tangu-lovable" data-mode={dark ? 'dark' : 'light'} style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'row', gap: 12, padding: 12, background: 'var(--sidebar-bg)' }}>
          <div data-panel="tags" style={{ width: 280, height: '100%' }}><AmadeusTagsView /></div>
          <div data-panel="search" style={{ width: 300, height: '100%' }}><AmadeusSearchView /></div>
        </div>
      </HostLocaleProvider>,
    )
  })
} else if (new URLSearchParams(location.search).has('plugview')) {
  // 种一页真块:插件若用块表面(getPage/mountBlocks/insertBlockAfter)在台架里也成立。
  const iso = new Date().toISOString()
  usePageStore.setState({
    activePage: 'Harness.md',
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-pv',
      title: 'PlugView Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: { type: 'stack', children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: 'b1' }] }] }] },
      blocks: { b1: { type: 'markdown' } },
      fmExtra: '',
    },
    blocks: { b1: { id: 'b1', type: 'markdown', content: '台架页首块' } },
  })
  // 假 Tangu 探针(opt-in,默认不装 → 既有插件基线里 ctx.tangu 仍不存在):`?plugview&tangu`,或在
  // loadPlugin **之前**调 `__pv.fakeTangu()`(ctx.tangu 的有无在建 context 那一刻定,同生产)。
  // agentStatus 不分会话:`__pv.setAgentStatus(phase, extra?)` 改的是全局那一份,并推给所有订阅者
  // (真探针才做变更过滤;台架由 e2e 自己驱动,每调一次推一次)。startChat 只记账不开聊天。
  const pvModel = { id: 'harness-model', name: 'Harness Model' }
  let pvStatus: TanguAgentStatus = idleAgentStatus('pv-session')
  const pvStatusSubs = new Set<(s: TanguAgentStatus) => void>()
  const pvChats: TanguStartChatOptions[] = []
  const withSid = (s: TanguAgentStatus, sid: unknown): TanguAgentStatus =>
    (sid === undefined || (sid !== null && typeof sid !== 'string') ? s : { ...s, sessionId: sid as string | null })
  const installPvTangu = (): void => setTanguProbe({
    activeModel: () => pvModel,
    models: () => [pvModel],
    activeSpace: () => 'tangu',
    subscribe: () => () => {},
    agentStatus: (sid) => withSid(pvStatus, sid),
    subscribeAgentStatus: (cb, sid) => {
      const f = (s: TanguAgentStatus): void => cb(withSid(s, sid))
      pvStatusSubs.add(f)
      return () => { pvStatusSubs.delete(f) }
    },
    startChat: (o) => {
      pvChats.push(o)
      return Promise.resolve({ ok: true })
    },
  })
  if (new URLSearchParams(location.search).has('tangu')) installPvTangu()
  ;(window as unknown as { __pv: Record<string, unknown> }).__pv = {
    fakeTangu: installPvTangu,
    /** 驱动假探针的 agent 状态(phase + 可选 tool/waitingFor/textChars…),立刻推给订阅者。 */
    setAgentStatus(phase: TanguAgentPhase, extra?: Partial<TanguAgentStatus>) {
      pvStatus = { ...idleAgentStatus(pvStatus.sessionId), phase, since: Date.now(), ...extra }
      for (const cb of [...pvStatusSubs]) cb(pvStatus)
    },
    /** 插件经 ctx.tangu.startChat 发起过的对话(台架不真开聊天)。 */
    startChatCalls: () => pvChats.slice(),
    /** e2e 注入外置插件的构建产物(main.js 原文)。走的是真 setup 路径:new Function('ctx', code)。
     *  一次页面加载只装一个插件(pluginStore.init 有 initialized 闸)—— e2e 每个插件开一页。 */
    loadPlugin(code: string, meta?: { id?: string; name?: string }) {
      usePluginStore.getState().init([
        {
          id: meta?.id || 'harness-plugin',
          name: meta?.name || meta?.id || 'harness-plugin',
          version: 'harness',
          setup: (ctx) => {
            const fn = new Function('ctx', code) as (c: unknown) => unknown
            const d = fn(ctx)
            return typeof d === 'function' ? (d as () => void) : undefined
          },
        },
      ])
    },
  }
  createRoot(document.getElementById('root')!).render(<PlugViewHarness />)
} else if (new URLSearchParams(location.search).has('embed')) {
  // ── ?embed 模式:真 PageView + 真 BlockHost,种几个嵌入块(图片 / PDF / 未知文件)。
  //    验的是块级「查看源码」`</>`:悬停浮现 → 点击进 EmbedSourceLine → 失焦复渲染。
  //    行内那半(公式 / 行内图片)在默认 harness 里验。见 scripts/source-toggle.check.cjs。
  const iso = new Date().toISOString()
  usePageStore.setState({
    activePage: 'Harness.md',
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-embed',
      title: 'Embed Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: [
          { type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: 'e1' }, { ref: 'e2' }, { ref: 'e3' }] }] },
        ],
      },
      blocks: { e1: { type: 'markdown' }, e2: { type: 'markdown' }, e3: { type: 'markdown' } },
    },
    blocks: {
      e1: { id: 'e1', type: 'markdown', content: '![[pic.png]]' },
      e2: { id: 'e2', type: 'markdown', content: '![[report.pdf]]' },
      e3: { id: 'e3', type: 'markdown', content: '普通文字块(不该有 </> 按钮)' },
    },
  })
  createRoot(document.getElementById('root')!).render(<DndHarness />)
} else if (new URLSearchParams(location.search).has('fold')) {
  // ── ?fold 模式:真 PageView,种「H1 / 正文 / H2 / 正文 / H1」五块。
  //    ⚠️ 每块**各自一行** —— 标题折叠是**行级**的(PageView 按 root.children 逐行判定,
  //    取每行首块的标题级别),全塞进一行只会得到一行、零个折叠箭头。
  //    验的是:标题行才有箭头;折 H1 吃到下一个 H1 前;折 H2 只吃它自己那段;状态落 localStorage。
  //    见 scripts/editor-triggers.e2e.cjs 的 T37。
  const iso = new Date().toISOString()
  const refs = ['f1', 'f2', 'f3', 'f4', 'f5']
  usePageStore.setState({
    activePage: 'Harness.md',
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness-fold',
      title: 'Fold Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: refs.map((ref, i) => ({
          type: 'row' as const,
          id: `r${i + 1}`,
          columns: [{ id: `c${i + 1}`, width: 1, children: [{ ref }] }],
        })),
      },
      blocks: Object.fromEntries(refs.map((r) => [r, { type: 'markdown' as const }])),
    },
    blocks: {
      f1: { id: 'f1', type: 'markdown', content: '# 一级标题' },
      f2: { id: 'f2', type: 'markdown', content: '一级下的正文' },
      f3: { id: 'f3', type: 'markdown', content: '## 二级标题' },
      f4: { id: 'f4', type: 'markdown', content: '二级下的正文' },
      f5: { id: 'f5', type: 'markdown', content: '# 另一个一级标题' },
    },
  })
  createRoot(document.getElementById('root')!).render(<DndHarness />)
} else if (new URLSearchParams(location.search).has('upage')) {
  // ── ?upage 模式:UnifiedPage 生产组件全链(读 → 编辑 → 防抖落盘 → 外部回灌事务)。
  //    window.amadeus 的四个面用内存 vault 顶替 —— harnessBridge 的对象是可变的,api.ts
  //    抓的是同一引用。见 scripts/unified-page.check.cjs。
  const g = window as unknown as { amadeus?: Record<string, unknown> }
  /** 被嵌入那篇的正文。两段 —— 只有一段的话「嵌入体被当成主卡」那条几何断言分不出来。 */
  const EMBED_MD = '被嵌入的第一段。\n\n被嵌入的第二段。\n'
  const vault = new Map<string, string>()
  const seedMd = new URLSearchParams(location.search).get('useed') ?? '# 外来标题\n\n第一段。\n\n第二段。\n'
  vault.set('Unified.md', seedMd)
  vault.set('Embedded.md', EMBED_MD)
  const writes: Array<{ path: string; text: string }> = []
  /** 被 CAS 拒掉的写(评审 G1-01 仪器):{path, text(想写的), current(盘上的)} —— 没落盘,不进 writes。 */
  const casRejects: Array<{ path: string; text: string; current: string | null }> = []
  const listeners = new Set<(p: string) => void>()
  let switchUPage: ((path: string) => void) | null = null
  // `&uhist`:页面版本历史(评审 C-20)的内存版桥,口径同主进程 fs/pageHistory:CAS 写用盘上旧文留快照、时间窗内最多一份、
  // 与最近一份相同不存;恢复 = 比对 base → 强制补快照 → 写回。`__upage.historyWindowMs` 调时间窗(缺省 5 分钟),
  // `__upage.history`(路径 → 旧→新数组)可直接塞快照。没开 = 桥上没有这组成员 → ⋯ 里不出「版本历史」(门控同 web / 移动端)。
  // 仪器:scripts/page-history.check.cjs。
  const uhist = new URLSearchParams(location.search).has('uhist')
  const history = new Map<string, Array<{ id: string; at: number; size: number; text: string }>>()
  let histSeq = 0
  const snapshotH = (p: string, text: string, force = false): void => {
    const list = history.get(p) ?? []
    const last = list[list.length - 1]
    const at = Date.now()
    const win = (window as unknown as { __upage?: { historyWindowMs?: number } }).__upage?.historyWindowMs ?? 5 * 60_000
    if (last && last.text === text) return
    if (!force && last && at - last.at < win) return
    list.push({ id: `${at.toString(36)}-${(++histSeq).toString(16).padStart(8, '0')}`, at, size: new TextEncoder().encode(text).length, text })
    history.set(p, list)
  }
  Object.assign(g.amadeus ?? (g.amadeus = {}), {
    readTextFile: (p: string) => Promise.resolve(vault.get(p) ?? null),
    // 标签 / 别名面(评审 L-14 `#` 补全、L-13 `[[` 别名候选):用与主进程索引同一份解析(正文 #标签 + fm tags / aliases),
    // 由内存 vault 现算 —— 仪器往 `__upage.vault` 塞一篇带标签的笔记即可喂出候选。见 scripts/wiki-suggest.check.cjs。
    listTags: () => Promise.resolve(tagCounts([...vault].filter(([p]) => p.endsWith('.md')).map(([p, text]) => tagDocFromRaw(p, text)))),
    pageAliases: () => {
      const out: Record<string, string[]> = {}
      for (const [p, text] of vault) if (p.endsWith('.md')) { const a = noteFmMeta(text).aliases; if (a.length) out[p] = a }
      return Promise.resolve(out)
    },
    // 与桌面主进程同一份契约(fs/vaultHandlers 的 writeTextFile):带 base 且盘上指纹不符 → 不写、回现文;
    // 文件不在 = 无冲突;不带 base 回 undefined。写失败注入:`__upage.failWrites = n`(接下来 n 次写抛错,
    // Infinity = 一直失败)—— 早先这里静默吞掉第三个参数,CAS 与写失败两条路在台架里根本造不出来。
    // 带 base 而文件已不在 → 拒写、current:null(同主进程,Codex 复核 inst P0-2:不重建被删的旧路径)。
    // `__upage.casDelayMs = n`:写到达「主进程」前先在路上走 n ms(已发出的 IPC)—— 仪器在这段里删文件,造「在途写 × 别处删除」。
    writeTextFile: async (p: string, text: string, opts?: { base?: string; create?: boolean }) => {
      const api = (window as unknown as { __upage?: { failWrites?: number; casDelayMs?: number } }).__upage
      if (api && (api.failWrites ?? 0) > 0) {
        api.failWrites = (api.failWrites ?? 0) - 1
        return Promise.reject(new Error('EACCES: permission denied (harness)'))
      }
      if ((api?.casDelayMs ?? 0) > 0) await new Promise((r) => setTimeout(r, api!.casDelayMs))
      const cur = vault.get(p)
      // create = 原子的仅新建(同主进程,Codex 复核返修 P1-1;优先于 base):已存在 → 不写、交回现文。
      if (opts?.create) {
        if (cur != null) return { ok: false as const, current: cur }
        vault.set(p, text)
        writes.push({ path: p, text })
        return { ok: true as const }
      }
      if (typeof opts?.base === 'string' && cur == null) {
        casRejects.push({ path: p, text, current: null })
        return { ok: false as const, current: null }
      }
      if (typeof opts?.base === 'string' && cur != null && textFingerprint(cur) !== opts.base) {
        casRejects.push({ path: p, text, current: cur })
        return Promise.resolve({ ok: false, current: cur })
      }
      if (uhist && typeof opts?.base === 'string' && cur != null && cur !== text && p.endsWith('.md')) snapshotH(p, cur)
      vault.set(p, text)
      writes.push({ path: p, text })
      // `__upage.writeLagMs = n`:盘先落、ack 晚 n ms 才回(web PUT / 网络盘的形态)—— 回灌在这段里读到的是
      // 自己刚写出去的那版(评审 D-03 返修:check:unifiedcas D8)。
      const lag = (window as unknown as { __upage?: { writeLagMs?: number } }).__upage?.writeLagMs ?? 0
      const ack = typeof opts?.base === 'string' ? { ok: true as const } : undefined
      return lag > 0 ? new Promise((r) => setTimeout(() => r(ack), lag)) : Promise.resolve(ack)
    },
    onExternalChange: (cb: (p: string) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    saveAttachment: () => Promise.reject(new Error('harness: no attachments')),
    // 跨笔记嵌入:只认 `Embedded` 这一篇(嵌入体里会长出**第二个** Milkdown 实例 —— 画布模式
    // 的主卡样式泄漏就是被它接住的,见 unified-canvas C71)。其余目标一律「未解析」,
    // unified-page 的「嵌入丢失」壳靠的正是这条,别改成无条件返回内容。
    resolveEmbed: (target: string) =>
      Promise.resolve(
        target.trim() === 'Embedded'
          ? { owner: 'Embedded.md', content: EMBED_MD, type: 'markdown' }
          : null,
      ),
    // 多维表嵌入(`![[x.db]]`)也要能在本模式里活起来:dbStore 走的是专用面 readDatabase,
    // 不是 readTextFile —— 同一个内存 vault 顶替(JSON 存在 vault 里)。见 scripts/db-embed-keys.check.cjs。
    readDatabase: (_page: string, ref: string) => {
      const raw = vault.get(ref)
      return Promise.resolve(raw ? { status: 'ok', path: ref, data: JSON.parse(raw) } : { status: 'missing' })
    },
    writeDatabase: (p: string, data: unknown) => {
      vault.set(p, JSON.stringify(data))
      return Promise.resolve()
    },
    // 外科写 frontmatter(桌面主进程 setPageFrontmatter 同语义:读 → 补丁 → 原子写,**本窗零通知**(自写账本压掉回声))。
    // 评审 G1-05 仪器(check:unifiedsync 的 F 组):笔记开着时 store 本该走实例写口,根本不走到这里。
    setPageFrontmatter: (p: string, patch: Record<string, unknown>) => {
      const cur = vault.get(p)
      if (cur == null) return Promise.resolve()
      const next = setFmExtraOnSource(cur, patch)
      if (next !== cur) {
        vault.set(p, next)
        writes.push({ path: p, text: next })
      }
      return Promise.resolve()
    },
    ...(uhist ? {
      listPageHistory: (p: string) => Promise.resolve([...(history.get(p) ?? [])].reverse().map(({ id, at, size }) => ({ id, at, size }))),
      readPageHistory: (p: string, id: string) => Promise.resolve(history.get(p)?.find((e) => e.id === id)?.text ?? null),
      restorePageHistory: async (p: string, id: string, base: string) => {
        const cur = vault.get(p)
        if (cur == null) return { ok: false as const, current: null }
        if (textFingerprint(cur) !== base) return { ok: false as const, current: cur }
        const v = history.get(p)?.find((e) => e.id === id)
        if (!v) throw new Error('This version is no longer available')
        if (v.text === cur) return { ok: true as const }
        snapshotH(p, cur, true)
        vault.set(p, v.text)
        writes.push({ path: p, text: v.text })
        return { ok: true as const }
      },
    } : {}),
    renamePageFile: (p: string, next: string) => {
      const dir = p.split('/').slice(0, -1).join('/')
      const np = (dir ? dir + '/' : '') + next + '.md'
      if (np !== p) {
        vault.set(np, vault.get(p) ?? '')
        vault.delete(p)
      }
      return Promise.resolve(np)
    },
  })
  // `&utp`:块转页面台架(scripts/turnpage.check.cjs)要的结构面 —— 页表 / 文件夹 / 反链 / 回收站都由同一个内存 vault
  // 背书(子页面建在 `Unified.fd/` 里、别处链接按反链改写、撤销进回收站)。不默认开:别的 ?upage 仪器里页表是空的,
  // 双链一律画成未解析,那是它们的基线。`&useed2=<md>` 另放一篇 Other.md(装指向 Unified 的链接)。
  const utpTrashed: string[] = []
  if (new URLSearchParams(location.search).has('utp')) {
    const isNote = (p: string): boolean => p.toLowerCase().endsWith('.md') && !/\.[a-z0-9-]+\.md$/i.test(p)
    const notes = (): string[] => [...vault.keys()].filter(isNote).sort()
    const drop = (p: string): void => {
      utpTrashed.push(p)
      for (const k of [...vault.keys()]) if (k === p || k.startsWith(`${p}/`)) vault.delete(k)
    }
    const other = new URLSearchParams(location.search).get('useed2')
    if (other != null) vault.set('Other.md', other)
    Object.assign(g.amadeus!, {
      listPages: () => Promise.resolve(notes()),
      listFiles: () => Promise.resolve([...vault.keys()].filter((p) => !isNote(p))),
      listFolders: () => {
        const dirs = new Set<string>()
        for (const k of vault.keys()) {
          const parts = k.split('/')
          for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
        }
        return Promise.resolve([...dirs].sort())
      },
      pageIcons: () => Promise.resolve({}),
      backlinks: (page: string) => {
        const all = notes()
        const out: Array<{ path: string; title: string; snippet: string }> = []
        for (const [p, text] of vault) {
          if (!isNote(p) || p === page) continue
          const hit = [...text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)].find((m) => resolvePageName(linkTarget(m[1]), all, p) === page)
          if (hit) out.push({ path: p, title: p, snippet: hit[0] })
        }
        return Promise.resolve(out)
      },
      trashEntry: (p: string) => { drop(p); return Promise.resolve() },
      deletePage: (p: string) => { drop(p); return Promise.resolve() },
    })
    void usePageStore.getState().refreshStructure()
  }
  // `&udraw[=<JSON>]`:笔记里的白板卡片要的画板面(scripts/board-embed-card.check.cjs)。内存里的 `.excalidraw.md`:
  // 不带值 = 一块 `Board.excalidraw.md`(两个框 + 一个椭圆);带值 = `{ "<路径>": <场景对象> }`。`![[x.excalidraw]]` 照 Obsidian
  // 惯例补 `.md` 解析。写回进 `__upage.drawWrites`({path, source, at})并更新内存文件。
  // ⚠️ 只在这个开关下设 vaultRoot:别的 ?upage 仪器依赖它为空(双链一律未解析是它们的基线)。
  const drawings = new Map<string, string>()
  const drawWrites: Array<{ path: string; source: string; at: number }> = []
  const udraw = new URLSearchParams(location.search).get('udraw')
  if (udraw != null) {
    const el = (id: string, o: Record<string, unknown>): Record<string, unknown> => ({
      id, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1,
      opacity: 100, groupIds: [], frameId: null, seed: id.length * 97, version: 1, versionNonce: 1, isDeleted: false, boundElements: null,
      updated: 1, link: null, locked: false, roundness: null, ...o,
    })
    const sample = { type: 'excalidraw', version: 2, source: 'harness', appState: { viewBackgroundColor: '#ffffff' }, elements: [
      el('box-a', { type: 'rectangle', x: 0, y: 0, width: 260, height: 140, backgroundColor: '#a5d8ff' }),
      el('box-b', { type: 'rectangle', x: 380, y: 40, width: 220, height: 120, backgroundColor: '#b2f2bb' }),
      el('oval-c', { type: 'ellipse', x: 160, y: 220, width: 300, height: 120, backgroundColor: '#ffec99' }),
    ] }
    const seeded = udraw ? (JSON.parse(udraw) as Record<string, unknown>) : { 'Board.excalidraw.md': sample }
    for (const [p, sc] of Object.entries(seeded)) drawings.set(p, blankDrawing(JSON.stringify(sc)))
    const resolve = (ref: string): string | null => (drawings.has(ref) ? ref : drawings.has(`${ref}.md`) ? `${ref}.md` : null)
    Object.assign(window.amadeus!, {
      readDrawing: async (_page: string, ref: string) => {
        const p = resolve(ref)
        return p ? { status: 'ok', path: p, source: drawings.get(p)! } : { status: 'missing' }
      },
      writeDrawing: async (p: string, source: string) => {
        drawings.set(p, source)
        drawWrites.push({ path: p, source, at: Date.now() })
      },
    })
    usePageStore.setState({ vaultRoot: '/harness', status: 'ready' })
  }
  // 生产里 activeNotePath 由编辑器 leaf 写(v4 不设 activePage,只读面板与插件块表面全靠它取路径)。
  // 台架站它的位 —— 不写的话块表面在 ?upage 下恒报「没打开笔记」,仪器验的就成了另一回事。
  usePageStore.getState().setActiveNotePath('Unified.md')
  installPluginInjector()
  const upageProbe: Record<string, unknown> = {}
  /** `&udual` 的第二个同路径实例(B)的探针(同窗双标签 / 分屏的形态,评审 G1-01)。 */
  const upageProbe2: Record<string, unknown> = {}
  let unmountB: (() => void) | null = null
  ;(window as unknown as { __upage: unknown }).__upage = {
    vault,
    writes,
    /** `&udraw`:内存画板文件与写回记录。 */
    drawings,
    drawWrites,
    casRejects,
    history,
    /** `&utp`:进了回收站的路径(按顺序)。 */
    trashed: utpTrashed,
    failWrites: 0,
    casDelayMs: 0,
    writeLagMs: 0,
    probe: upageProbe,
    probe2: upageProbe2,
    /** `&udual`:卸载第二个实例(= 关掉那个标签;走真卸载冲洗)。 */
    unmountB() { unmountB?.(); unmountB = null },
    /** 生产 lifecycle 模块(按路径路由的 insertMarkdown / flush 等,仪器直调;与 UnifiedPage 同一模块实例)。 */
    lifecycle: null as unknown,
    /** `&ulock`:锁 / 解锁主实例那篇(与生产 ⋯ 菜单同一个动作 switchNoteLock:先严格落盘 + 重读,失败不切,C-07)。 */
    setLocked(on: boolean, path = 'Unified.md') { return switchNoteLock(null, path, on) },
    /** 生产 pageStore(仪器直调它的 fm 写口:setPageIcon / syncFdChildren,评审 G1-05)。 */
    pageStore: usePageStore,
    /** 生产的改名 / 挪走收尾(pageStore.onPathGone 收到别处改名时调的就是它;评审 G2-03 仪器)。标签改指由仪器接着
     *  调 switchFile 模拟(生产里是 amadeusViews 听 onNotePathGone 改 leaf 参数)。 */
    remapScopePaths,
    switchFile(path: string, text?: string) {
      if (typeof text === 'string') vault.set(path, text)
      switchUPage?.(path)
    },
    fire(path: string, text: string) {
      vault.set(path, text)
      for (const cb of listeners) cb(path)
    },
    /** 切界面语言(走真广播;`?upage` 的根包了 HostLocaleProvider,useI18n 与 translate 两路一起跟,评审 R-15 / C-14)。 */
    setLocale: (l: 'zh' | 'en') => setLocaleGlobal(l),
    /** 把一个侧栏视图挂在页面右侧(台架没有 dockview 侧栏;反链面板等观感自查用)。mod = '/src/…' 模块路径。 */
    async mountSide(mod: string, name: string) {
      const m = (await import(/* @vite-ignore */ mod)) as Record<string, () => React.ReactElement>
      const el = document.createElement('div')
      el.className = 'harness-side'
      el.style.cssText = 'position:fixed;right:0;top:0;bottom:0;width:320px;border-left:1px solid var(--border,#ddd);background:var(--sidebar-bg,var(--bg,#fff));z-index:40'
      document.body.appendChild(el)
      const C = m[name]
      createRoot(el).render(<C />)
    },
    /** 「最近打开」注入(生产由 amadeusPrefs 提供;`[[` / `@` 空查询按它排序,评审 L-13)。 */
    setRecents(paths: string[]) {
      setRecentsProvider(() => paths)
    },
    // 源码/可视模式开关(P16 源码 textarea 撑高仪器):生产里在 uiOverlayStore,这里透传。按 leaf 记(评审 C-08):
    // 缺省切主实例('main' = 没挂 PageScopeCtx 的主实例跟随的活动面板),`&udual` 的第二实例传 'harness-B'。
    setEditorMode(m: 'wysiwyg' | 'source', scope = 'main') {
      void import('./amadeusOverlayStore').then(({ useUiOverlay }) => useUiOverlay.getState().setEditorMode(scope, m))
    },
  }
  void import('./amadeus/unified/lifecycle').then((m) => { (window as unknown as { __upage: { lifecycle: unknown } }).__upage.lifecycle = m })
  // `&ucmds`:折叠三条命令(B-13)按生产装进引擎命令集并挂全局热键分发(amadeusCommands 在台架里不跑);
  // 命令对象同时放到 `__upage.foldCommands`,仪器直调 run() 走「命令面板」那条路。见 unified-keys.check 的 B13。
  if (new URLSearchParams(location.search).has('ucmds')) {
    void import('./amadeus/unified/foldCommands').then(({ FOLD_COMMANDS }) => {
      for (const c of FOLD_COMMANDS) addCommand(c)
      installHotkeys()
      ;(window as unknown as { __upage: { foldCommands: unknown } }).__upage.foldCommands = FOLD_COMMANDS
    })
  }
  void import('./amadeus/unified/UnifiedPage').then(({ UnifiedPage }) => {
    // 改名重挂载宿主壳:镜像 amadeusViews 的 leaf 行为(onRenamed → 换参数,实例随 key 重建)。
    // ⚠️ 顶栏胶囊必须拿**宿主自己的笔记路径**喂 CanvasModeSeg —— 生产传的是 `barPath`,组件内
    //    要拿它跟 store 自报的 path 比对。第一版图省事把 store 的 path 又喂回去,那道闸就恒真:
    //    「切到另一篇却显示上一篇的模式」「路径对不上导致胶囊不显示」两类真 bug 一个都测不到。
    // `&uroute` = 走生产的路由判定(routeNote,升级开关开)再挂载:initial = 升级后的 v4 源、diskRaw = 盘上原字节
    //    (N-1 CRLF v3 仪器,见 scripts/unified-page.check.cjs 的 P-CRLF)。判 block → 只渲一个 data-uroute 标记。
    const uroute = new URLSearchParams(location.search).has('uroute')
    const routeOf = (path: string, raw: string): { path: string; initial: string; diskRaw?: string; block?: true } => {
      if (!uroute) return { path, initial: raw }
      const d = routeNote(path, raw, true, new Date().toISOString())
      return d.editor === 'unified' ? { path, initial: d.initial, diskRaw: d.diskRaw } : { path, initial: raw, block: true }
    }
    function UPageHost({ file, probe = upageProbe, onPath, onReading }: { file?: string; probe?: Record<string, unknown>; onPath?: (path: string) => void; onReading?: (reading: boolean) => void }): React.ReactElement {
      const [st, setSt] = useState<{ path: string; initial: string; diskRaw?: string; block?: true }>(() => routeOf(file ?? 'Unified.md', vault.get(file ?? 'Unified.md') ?? seedMd))
      // 页面排版选项(评审 C-21)的菜单一半,镜像 amadeusViews:顶栏 ⋯ 开的是生产同一个 PageStyleMenuItems(入口集合 pageStyleEntries);
      // 属性一半在 UPane(= 生产 EditorScope)上。库根 null(台架无库)。仪器:scripts/page-style.check.cjs。
      useEffect(() => { onPath?.(st.path) }, [st.path]) // eslint-disable-line react-hooks/exhaustive-deps
      const pageStyle = useNotePageStyle(null, st.path)
      const [styleMenu, setStyleMenu] = useState<{ x: number; y: number } | null>(null)
      const [historyOpen, setHistoryOpen] = useState(false)
      const [readingMode, setReadingMode] = useState<ReadingModeControl | null>(null)
      const { t: histT } = useI18n()
      useEffect(() => {
        if (!styleMenu) return
        const close = (): void => setStyleMenu(null)
        window.addEventListener('click', close)
        return () => window.removeEventListener('click', close)
      }, [styleMenu])
      useEffect(() => {
        // `&udual` 的第二实例不接 switchFile(那条只驱动主实例);它照生产 amadeusViews 的样子听「路径没了」广播改指
        // (别处改名 / 本端另一个标签行内改名 → remapScopePaths → onNotePathGone,评审 G1-02 仪器)。
        if (probe !== upageProbe) {
          return onNotePathGone((from, kind, to) => {
            if (kind === 'file' && to) setSt((cur) => (cur.path === from ? { path: to, initial: vault.get(to) ?? '' } : cur))
          })
        }
        switchUPage = (next) => {
          usePageStore.getState().setActiveNotePath(next)
          setSt({ path: next, initial: vault.get(next) ?? '' })
        }
        return () => { switchUPage = null }
      }, [])
      // `&udrop`:宿主级 OS 文件拖入(镜像 amadeusViews EditorScope 的 onDrop):文件递给**本宿主**的实例写口(filesRef),
      // 不按路径找实例(评审 G1-02)。opt-in:别的仪器里合成的文件拖放不该突然开始插上传占位。
      const filesRef = useRef<((files: File[]) => boolean) | null>(null)
      // 同一开关下的侧栏树行拖入(评审 G4-05):映射走生产的 treeRefBlocks,插入走本宿主实例的 mdRef(镜像 amadeusViews)。
      const mdRef = useRef<((md: string) => boolean) | null>(null)
      const hostDrop = new URLSearchParams(location.search).has('udrop')
      // `&ulock`:锁定页面(评审 C-07)的宿主一半,镜像 amadeusViews:锁定态存本机、进 key 触发重挂,换实例时按盘上
      // 现文重挂(生产先 flush 再重读路由;台架的写是同步落 vault 的,直接重读)。仪器:unified-readonly 的 K 组。
      const ulock = new URLSearchParams(location.search).has('ulock')
      const [, bumpLock] = useState(0)
      useEffect(() => {
        if (!ulock) return
        return onNoteLockChange(() => {
          setSt((cur) => ({ path: cur.path, initial: vault.get(cur.path) ?? '' }))
          bumpLock((n) => n + 1)
        })
      }, [ulock])
      const locked = ulock && readNoteLocked(null, st.path)
      // ⚠️ `&udelay` = **顶栏晚于编辑器到场**的时序(用户 2026-08-18 实报:开机还原到一篇 md 笔记时
      //    胶囊必不显示,点过别的笔记才出来)。生产里顶栏整块挂在 `barPath` 这道门后面,而 barPath
      //    要等一次异步分类才落定 —— 也就是说**插槽可能比 UnifiedPage 晚出现**。默认壳是两者同时到,
      //    这一档专门把插槽推后,钉 CanvasSegPortal 的 MutationObserver 那条路(不然它就是死代码)。
      const [barReady, setBarReady] = useState(!new URLSearchParams(location.search).has('udelay'))
      useEffect(() => {
        if (barReady) return
        const t = setTimeout(() => setBarReady(true), 120)
        return () => clearTimeout(t)
      }, [barReady])
      return (
        <>
          {barReady && (
            <div className="amx-toolbar">
              <span className={SEG_SLOT} />
              {readingMode && <ReadingModeButton control={readingMode} />}
              <button className="amx-mode-btn amx-more-btn" type="button" onClick={(e) => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                setStyleMenu((cur) => (cur ? null : { x: Math.max(8, Math.min(r.right - 180, window.innerWidth - 196)), y: r.bottom + 4 }))
              }}>⋯</button>
            </div>
          )}
          {styleMenu && (
            <OverlayAt className="ctx-menu" x={styleMenu.x} y={styleMenu.y} onClick={(e) => e.stopPropagation()}>
              <PageStyleMenuItems entries={pageStyleEntries(pageStyle, (patch) => setNotePageStyle(null, st.path, patch))} />
              {/* 版本历史(C-20):门控与锁定口径镜像 amadeusViews(canPageHistory;锁定 = 能看不能恢复)。 */}
              {!st.block && canPageHistory() && <button type="button" data-page-history onClick={() => { setStyleMenu(null); setHistoryOpen(true) }}>{histT('pghist.menu')}</button>}
              {/* 「复制为 Markdown」(C-24),镜像 amadeusViews 的 ⋯:生产同一个 noteMarkdownBody(仪器 page-style 的 C24)。 */}
              <div className="ctx-separator" />
              <button data-copymd onClick={() => { setStyleMenu(null); void noteMarkdownBody(st.path).then((md) => (md == null ? undefined : navigator.clipboard.writeText(md))) }}>
                <CopyIcon size={13} /> {translate('amxv.menu.copyMd')}
              </button>
            </OverlayAt>
          )}
          {historyOpen && <PageHistoryHost path={st.path} locked={locked} onClose={() => setHistoryOpen(false)} />}
          {st.block ? <div data-uroute="block" /> : <div
            style={{ display: 'contents' }}
            onDragOver={hostDrop ? (e) => { const ty = Array.from(e.dataTransfer?.types ?? []); if (ty.includes('Files') || ty.includes('application/x-forsion-chatref')) e.preventDefault() } : undefined}
            onDrop={hostDrop ? (e) => {
              const refs = treeRefBlocks(e.dataTransfer)
              if (refs.length) { e.preventDefault(); mdRef.current?.(refs.join('\n\n')); return }
              const files = Array.from(e.dataTransfer?.files ?? [])
              if (!files.length) return
              e.preventDefault()
              filesRef.current?.(files)
            } : undefined}
          ><UnifiedPage
            key={`${st.path}${locked ? ':locked' : ''}`}
            path={st.path}
            initial={st.initial}
            onExitCenterLine={pageStyle.centerLine ? () => setNotePageStyle(null, st.path, { centerLine: false }) : undefined}
            diskRaw={st.diskRaw}
            probe={probe}
            filesRef={filesRef}
            mdRef={mdRef}
            // `&uro` = 只读实例(公开分享页的形态):仪器 scripts/unified-readonly.check.cjs 验「零写盘 + 舞台只能平移」。
            readOnly={new URLSearchParams(location.search).has('uro') || locked}
            onUnlock={locked ? () => { void switchNoteLock(null, st.path, false) } : undefined}
            onRenamed={(np) => setSt({ path: np, initial: vault.get(np) ?? '' })}
            // 生产由 amadeusViews 收(⋯ 菜单 / 移动端胶囊);台架挂在探针上,仪器经它调「导出 JSON Canvas」(V-19,C107)。
            onReadingMode={setReadingMode}
            onReadingChange={onReading}
            onCanvasMode={(s) => { if (probe) probe.canvasSeg = s }}
          /></div>}
          <AskStringHost />{/* 画布元素文字编辑走 askString(双击形状/连线标签);不挂它,仪器测不到弹窗 */}
          <DeleteAssetsHost />{/* 删文件引用块时的「磁盘文件也删吗」;生产由 AmadeusOverlays 挂 */}
          <WikiLinkMenuHost />{/* 双链右键菜单;生产由 AmadeusOverlays 挂(scripts/link-menu.check.cjs) */}
        </>
      )
    }
    // ── ?uscale=<k>[&ucards=2]:PM-under-transform Spike(Canvas 双模式方案 §7 go/no-go)。
    //    把生产 UnifiedPage 放进「画布卡片」的**稳态**形态:绝对定位 + 每卡自身 transform: scale(k)
    //    (§5 两段式在手势结束后就是这个样子)。验的是 scale 底下 posAtCoords / 把手定位 / 拖拽落点
    //    /IME 落字还成不成立 —— 现行补偿走 zoomOf(=currentCSSZoom),transform 不进那个量。
    //    见 scripts/unified-scale.check.cjs。
    const scale = Number(new URLSearchParams(location.search).get('uscale') ?? '')
    const cards = Number(new URLSearchParams(location.search).get('ucards') ?? '1') || 1
    if (scale > 0) {
      vault.set('Unified2.md', '# 二号卡\n\n卡二段一。\n\n卡二段二。\n')
      createRoot(document.getElementById('root')!).render(
        <div data-tag="stage" style={{ position: 'relative', width: '100%', height: '100vh', overflow: 'hidden' }}>
          {Array.from({ length: cards }, (_, i) => (
            // 后一张 DOM 序在后 = 压在前一张上(重叠命中用);位移刻意让两卡有交叠区。
            <div
              key={i}
              data-tag="card"
              data-card={i}
              className="amadeus-root am-app"
              style={{
                position: 'absolute',
                // 位移刻意小:两卡要在**正文区**真交叠(仪器 S5 先证采样点同时落在两张卡里,
                // 位移大了就变成「相邻不重叠」,命中断言当场变假绿)。
                left: 40 + i * 60,
                top: 40 + i * 40,
                width: 640,
                padding: 16,
                background: 'var(--bg-0, #fff)',
                border: '1px solid #8884',
                transform: `scale(${scale})`,
                transformOrigin: '0 0',
              }}
            >
              <UPageHost file={i ? 'Unified2.md' : 'Unified.md'} />
            </div>
          ))}
        </div>,
      )
      return
    }
    // ── &upane:**生产壳镜像**(2026-08-17)。默认那个 720px 居中盒子测不了画布满铺 ——
    //    满铺要脱出纸面铺满滚动容器 `.amx-pane`,而顶栏 `.amx-toolbar` 是 sticky 且必须**继续可点**
    //    (满铺层不许盖住它)。类名与 amadeusViews 的 EditorScope 一致。
    //    做成 opt-in 而不是改默认壳:`unified-page` / `unified-columns` 两套仪器也吃 ?upage,
    //    换掉默认纸面宽度会连带动它们的几何。
    const upane = new URLSearchParams(location.search).has('upane')
    // `&udark`(配 &upane):真 applyTheme 切暗色(token 选择子在 <html> 上,只给壳写 data-mode 只拿到半套变量)。截图自查用。
    if (upane && new URLSearchParams(location.search).has('udark')) {
      applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), 'dark')
      useTheme.setState({ mode: 'dark', modePref: 'dark' }) // 视觉层按 modePref 合成(Space 外观),只写 mode 会被回刷成亮色
    }
    // 页内查找:生产里浮条挂 Root、由 `find-in-page` 命令(mod+f)开;台架没有 Shell 也没有
    // installEngine,所以这里手动挂条 + 把开条函数露出来给仪器直接调 —— 仪器验的是**查找引擎**
    // (扫描/计数/步进/定位/收尾),热键与命令注册那半在真 Electron 里人工过(见 DESIGN.md §8)。
    ;(window as unknown as { __openFind?: () => void }).__openFind = openFindBar
    // `&udual`:同一篇再挂第二个生产实例(同窗双标签 / 分屏 / Mini 的形态,评审 G1-01)。独立 React 根,
    // 能单独卸载(`__upage.unmountB()` = 关掉那个标签,走真卸载冲洗)。探针在 `__upage.probe2`。
    if (new URLSearchParams(location.search).has('udual')) {
      const hostB = document.createElement('div')
      hostB.className = 'amadeus-root am-app'
      hostB.dataset.instance = 'B'
      hostB.style.cssText = 'max-width:720px;margin:40px auto;padding:16px;border-top:2px solid #8884'
      document.body.appendChild(hostB)
      const rootB = createRoot(hostB)
      // B 挂在自己的面板作用域里(生产里每个标签一个 leaf):同篇多开的实例身份(草稿槽位 / 改名聚焦认领)靠它区分,评审 G1-02。
      rootB.render(<HostLocaleProvider><PageScopeCtx.Provider value="harness-B"><UPageHost probe={upageProbe2} /></PageScopeCtx.Provider></HostLocaleProvider>)
      unmountB = () => rootB.unmount()
    }
    // `&utoc`(配 &upane):挂生产的笔记浮动目录(与 amadeusViews 同一个 NoteFloatingToc,根 = 滚动的 .amx-pane),评审 C-04。
    function UPane(): React.ReactElement {
      const paneRef = useRef<HTMLDivElement | null>(null)
      const [reading, setReading] = useState(false)
      // 页面排版选项(C-21)挂壳上,同生产 EditorScope。`&udark` = 暗色壳(截图自查用)。
      const [path, setPath] = useState('Unified.md')
      const pageStyle = useNotePageStyle(null, path)
      // `&uwb`:外面再套生产的 View 容器(真类名 `.wb-view`,吃 engine.css 的真规则),错开一个侧栏 + 标签条。
      //   编辑器的浮层要按祖先判断 fixed 包含块;没有这层祖先,`.wb-view` 的 CSS 一变(10-31 加 container-type),
      //   落点线整条偏出一个 View 左上角,而台架全绿(11-02)。仪器 unified-page D3。
      const wb = new URLSearchParams(location.search).has('uwb')
      const pane = (
        <>
          <div ref={paneRef} className="am-app tangu-lovable amx-pane amx-editor" data-mode={new URLSearchParams(location.search).has('udark') ? 'dark' : 'light'} data-flat="0" {...pageStyleAttrs(pageStyle)} style={{ position: wb ? 'absolute' : 'fixed', inset: 0 }}>
            {new URLSearchParams(location.search).has('utoc') && <NoteFloatingToc host={paneRef} label="toc" scanTrigger={reading} />}
            <UPageHost onPath={setPath} onReading={setReading} />
          </div>
          {/* `&umbar`:移动端底栏胶囊 + ⋯ sheet(生产同一个 AmxMobileBar),sheet 里只放页面排版那几行(C-21)。 */}
          {new URLSearchParams(location.search).has('umbar') && (
            <AmxMobileBar
              actions={pageStyleSheetActions(pageStyleEntries(pageStyle, (patch) => setNotePageStyle(null, path, patch)))}
              onUpload={() => {}}
              undo={() => {}}
              redo={() => {}}
              indent={null}
              sourceMode={false}
              onNeedFocus={() => {}}
              canvas={null}
            />
          )}
        </>
      )
      return wb ? <div className="wb-view wb-view--main" style={{ position: 'fixed', left: 300, top: 40, width: 'calc(100% - 300px)', height: 'calc(100% - 40px)' }}>{pane}</div> : pane
    }
    // 生产的编辑器挂在 LocaleProvider 之下(useI18n 跟界面语言);台架原来没包,useI18n 一律回落中文,英文界面的
    // 断言写不了(评审 §0 台架边界)。包 HostLocaleProvider(不接管 setter、不探 IP),仪器用 `__upage.setLocale` 切。
    createRoot(document.getElementById('root')!).render(
      <HostLocaleProvider>
        <FindBar />
        {upane ? (
          <UPane />
        ) : (
          <div className="amadeus-root am-app" style={{ maxWidth: 720, margin: '40px auto', padding: 16 }}>
            <UPageHost />
          </div>
        )}
      </HostLocaleProvider>,
    )
  })
} else if (new URLSearchParams(location.search).has('unified')) {
  // ── ?unified 模式:v4 统一实例 spike(整篇一个 Milkdown 实例,spec §9 step 1)。
  //    验三关:回灌=事务不重挂 / callout 整只带入+光标离开收回 / PM 原生 Enter=Notion 语义。
  //    种子经 ?useed=<md> 注入(别占 ?seed —— 默认 harness 用它)。见 scripts/unified-spike.check.cjs。
  createRoot(document.getElementById('root')!).render(<UnifiedSpikeHarness />)
} else if (new URLSearchParams(location.search).has('dnd')) {
  const iso = new Date().toISOString()
  usePageStore.setState({
    activePage: 'Harness.md',
    vaultRoot: '/harness',
    status: 'ready',
    manifest: {
      schema: PAGE_SCHEMA,
      id: 'harness',
      title: 'DnD Harness',
      createdAt: iso,
      updatedAt: iso,
      compiler: { version: 'harness' },
      root: {
        type: 'stack',
        children: [
          {
            type: 'row',
            id: 'r1',
            columns: [{ id: 'c1', width: 1, children: [{ ref: 'b1' }, { ref: 'b2' }, { ref: 'b3' }] }],
          },
        ],
      },
      blocks: { b1: { type: 'markdown' }, b2: { type: 'markdown' }, b3: { type: 'markdown' } },
    },
    blocks: {
      b1: { id: 'b1', type: 'markdown', content: 'Alpha 第一段文本块' },
      b2: { id: 'b2', type: 'markdown', content: 'Beta 第二段文本块' },
      b3: { id: 'b3', type: 'markdown', content: 'Gamma 第三段文本块' },
    },
  })
  createRoot(document.getElementById('root')!).render(<DndHarness />)
} else if (new URLSearchParams(location.search).has('listsrc')) {
  // ── ?listsrc 模式:插件列表源(ctx.registerListSource)在**真侧栏 CSS 下**的行首图标。
  //    单测量不到的那半:`.t2s-lead` 一族的尺寸规则全挂在 `.t2s-side` 下,而列表源的容器是
  //    `.t2sw-plug` —— 忘了套 `.t2s-side` 的话,favicon <img> 会按 ico 的原始尺寸(32/48px)撑爆行,
  //    lucide 也会退回自带的 24px。这里照生产的 `.t2s-side > .t2sw > .t2sw-body` 层级摆,
  //    一并验 iconUrl 取不到时退回词表图标。见 scripts/plugin-listsrc.check.cjs。
  // 32px 的红方块 —— 几何断言拿它量:**不依赖网络**,且原始尺寸远大于槽位,CSS 没兜住就一眼看出。
  applyRealTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), new URLSearchParams(location.search).has('dark') ? 'dark' : 'light')
  const BIG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#e74c3c"/></svg>')
  const ITEMS: ListItem[] = [
    { key: 'a', title: '32px 图标(几何基准)', hint: '08-28', icon: 'link', iconUrl: BIG },
    { key: 'b', title: 'Bilibili 视频总结', hint: '08-27', icon: 'link', iconUrl: 'https://www.bilibili.com/favicon.ico' },
    { key: 'c', title: 'YouTube 视频总结', hint: '08-27', icon: 'link', iconUrl: 'https://www.youtube.com/favicon.ico' },
    { key: 'd', title: '取不到图标 → 退词表', hint: '08-26', icon: 'bookmark', iconUrl: 'https://127.0.0.1:9/nope.ico' },
    { key: 'e', title: '压根没给 iconUrl', hint: '08-25', icon: 'image' },
    // 宿主还不认识的**键名**(插件比宿主新 / 键名拼错):必须退兜底图标,不许把键名当文案画出来。
    { key: 'f', title: '词表里没有的键名', hint: '08-24', icon: 'some-future-key' },
  ]
  const SRC = {
    id: 'harness-list', title: '台架列表源', search: true,
    items: (f?: { query?: string }) => ITEMS.filter((i) => !f?.query || i.title.includes(f.query)),
    activeKey: () => 'a',
    open: () => {},
    subscribe: () => () => {},
  } as unknown as import("@amadeus/plugins/pluginText").HostListSource
  // Optional shared-toolbar probe: old plugin actions and drag contracts still work without a new API.
  if (new URLSearchParams(location.search).has('controls')) {
    const listeners = new Set<() => void>()
    let active = 'a', groupKeys = ['first', 'second']
    const probe = { opened: [] as string[], actions: [] as string[], drops: [] as unknown[],
      removeGroups() { groupKeys = []; listeners.forEach((fn) => fn()) },
    }
    ;(window as any).__listProbe = probe
    SRC.subscribe = (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } }
    SRC.activeKey = () => active
    SRC.open = (item) => { active = item.key; probe.opened.push(item.key); listeners.forEach((fn) => fn()) }
    SRC.items = (f) => ITEMS.filter((item, index) => (!f?.query || item.title.includes(f.query)) && (!f?.group || (f.group === 'first' ? index < 3 : index >= 3)))
    SRC.groups = () => groupKeys.map((key, i) => ({ key, title: i ? '第二组' : '第一组', count: 3 }))
    SRC.actions = ['新建条目', '导出列表'].map((label) => ({ id: label, label, run: () => { probe.actions.push(label) } }))
    SRC.groupActions = [{ id: 'folder', label: '新建分类', run: () => { probe.actions.push('folder') } }]
    SRC.itemMenu = (item) => [{ id: 'inspect', label: '查看属性', run: () => { probe.actions.push(item.key) } }]
    SRC.drop = { accepts: ['paths'], onDrop: (payload, target) => { probe.drops.push({ payload, target }) } }
  }
  // 层级 / 开合记忆 / 行在列表里拖动 / 就地改名(2026-10-10):文件夹行与笔记树同一套画法;
  // 落点与新名字只回报给插件,移动与改名由插件自己做(这里的替身只改名,不挪行)。
  if (new URLSearchParams(location.search).has('tree')) {
    const listeners = new Set<() => void>()
    const emit = (): void => listeners.forEach((fn) => fn())
    const page = { icon: 'page', draggable: true, renamable: true }
    let rows: ListItem[] = [
      { key: 'top', title: '不在分组里的行', icon: 'page' },
      { key: 'home', title: '首页', icon: 'page', group: '文档', hint: '首页' },
      { key: 'fa', title: '入门', kind: 'folder', group: '文档', draggable: true, renamable: true },
      { key: 'a1', title: '快速上手', parent: 'fa', ...page },
      { key: 'a2', title: '核心概念', parent: 'fa', ...page },
      { key: 'fb', title: '对话', kind: 'folder', group: '文档', draggable: true, renamable: true },
      { key: 'b1', title: '对话基础', parent: 'fb', ...page },
      { key: 'loose', title: '未进目录', kind: 'folder', group: '文档' },
      { key: 'r1', title: '版本 2.12', icon: 'bookmark', group: '更新动态' },
    ]
    // 当前行藏在收起的文件夹里:宿主要自己把它上面的文件夹展开
    let active = 'a1'
    const probe = { opened: [] as string[], drops: [] as unknown[], renames: [] as unknown[], adds: [] as string[], refuse: '', reorder: false }
    ;(window as any).__treeProbe = probe
    SRC.subscribe = (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } }
    SRC.items = (f) => rows.filter((item) => !f?.query || item.title.includes(f.query))
    SRC.activeKey = () => active
    SRC.open = (item) => { active = item.key; probe.opened.push(item.key); emit() }
    SRC.itemMenu = (item) => item.kind === 'folder' && item.key !== 'loose'
      ? [{ id: 'add', label: '在这里新建', primary: true, run: () => { probe.adds.push(item.key) } }, { id: 'del', label: '删除文件夹', danger: true, run: () => {} }]
      : []
    SRC.rename = (item, title) => { probe.renames.push({ key: item.key, title }); rows = rows.map((r) => (r.key === item.key ? { ...r, title } : r)); emit() }
    SRC.drop = {
      accepts: ['items'],
      // 文件夹不能放进文件夹(宿主被拒后改问「排在前 / 后」);probe.refuse 那一行什么都不收
      canDrop: (payload, target) => !(rows.find((r) => r.key === payload.items[0])?.kind === 'folder' && target.position === 'into') && target.item?.key !== probe.refuse,
      onDrop: (payload, target) => {
        probe.drops.push({ items: payload.items, to: target.item?.key, position: target.position })
        // reorder 开着时真的挪(像真插件那样写完再重渲,晚 60ms):松手落位(LCL land)要等这一行换了地方才落
        if (!probe.reorder || !target.item || !payload.items?.length) return
        const key = payload.items?.[0], to = target.item
        window.setTimeout(() => {
          const moving = rows.find((r) => r.key === key)
          if (!moving) return
          const rest = rows.filter((r) => r.key !== key)
          const at = rest.findIndex((r) => r.key === to.key)
          const moved = { ...moving, parent: target.position === 'into' ? to.key : to.parent, group: to.group }
          rest.splice(target.position === 'after' ? at + 1 : target.position === 'into' ? at + 1 : at, 0, moved)
          rows = rest
          emit()
        }, 60)
      },
    }
  }
  // 组头(folderStyle: 'group')、行尾的悬停图标钮、「查看更多」(2026-10-14):收件箱按发信人的那一种列表。
  // 四个发信人各一种前导:只有名字(画首字)、词表图标(方块)、图片(圆头像)、七封信的一组(验「查看更多」)。
  if (new URLSearchParams(location.search).has('groups')) {
    const listeners = new Set<() => void>()
    const emit = (): void => listeners.forEach((fn) => fn())
    const SENDERS: Record<string, Partial<ListItem>> = { muse: { title: 'Muse' }, forsion: { title: 'Forsion', icon: 'cloud' }, auto: { title: '自动化', icon: 'workflow' }, pic: { title: '带头像的', iconUrl: BIG } }
    let mails = [
      { key: 'm1', from: 'muse', title: '请审批：写待办文件', unread: true }, { key: 'm2', from: 'muse', title: '本周的记忆整理好了', unread: false },
      { key: 'f1', from: 'forsion', title: '一封标题很长很长很长很长很长很长很长很长很长的更新奖励', unread: true }, { key: 'f2', from: 'forsion', title: '会员即将到期', unread: false },
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ key: `a${n}`, from: 'auto', title: `每日汇总 ${n}`, unread: false })),
      { key: 'p1', from: 'pic', title: '周报草稿写好了', unread: false },
    ]
    let active: string | null = null
    const probe = {
      opened: [] as string[], ran: [] as string[],
      arrive(from: string) { mails = [{ key: `new${mails.length}`, from, title: '新来的一封', unread: true }, ...mails]; emit() },
    }
    ;(window as any).__groupProbe = probe
    SRC.subscribe = (cb) => { listeners.add(cb); return () => { listeners.delete(cb) } }
    SRC.items = (f) => {
      const hit = mails.filter((m) => !f?.query || m.title.includes(f.query))
      const row = (m: (typeof mails)[number]): ListItem => ({ key: m.key, title: m.title, subtitle: `${m.title}的第一句话`, hint: '10:02', icon: 'page', ...(m.unread ? { unread: true } : {}) })
      if (f?.query) return hit.map(row)
      return [...new Set(hit.map((m) => m.from))].flatMap((from) => {
        const own = hit.filter((m) => m.from === from), unread = own.filter((m) => m.unread).length
        return [{ key: `s:${from}`, kind: 'folder', folderStyle: 'group', ...SENDERS[from], ...(unread ? { hint: String(unread), defaultOpen: true } : {}) } as ListItem,
          ...own.map((m) => ({ ...row(m), parent: `s:${from}` }))]
      })
    }
    SRC.activeKey = () => active
    SRC.open = (item) => { active = item.key; probe.opened.push(item.key); emit() }
    SRC.itemMenu = (item) => {
      const m = mails.find((x) => x.key === item.key)
      if (!m) return []
      const act = (id: string, change: () => void) => () => { probe.ran.push(`${id}:${m.key}`); change(); emit() }
      return [
        { id: 'read', icon: m.unread ? 'mail-open' : 'mail', label: m.unread ? '标为已读' : '标为未读', run: act('read', () => { m.unread = !m.unread }) },
        { id: 'archive', icon: 'archive', label: '归档', run: act('archive', () => { mails = mails.filter((x) => x !== m) }) },
        { id: 'delete', icon: 'trash', label: '删除', danger: true, run: act('delete', () => { mails = mails.filter((x) => x !== m) }) },
        { id: 'props', label: '查看属性', run: act('props', () => {}) }, // 没有图标:只在「更多」里
      ]
    }
  }
  createRoot(document.getElementById('root')!).render(
    <div className="amadeus-root am-app" style={{ position: 'fixed', inset: 0, background: 'var(--bg)', display: 'flex' }}>
      {/* ⚠️ 层级照生产**逐层**摆:WorkspaceView 是 dockview 面板,**外面没有 `.t2s-side`**
          —— 套上它这支仪器就恒绿(量的是台架自己)。左边再摆一条真 `.t2s-side` 里的行做基准。 */}
      <div style={{ width: 260, flex: '0 0 auto', display: 'flex', flexDirection: 'column' }}>
        <div className="t2sw">
          <div className="t2sw-body"><PluginListBody src={SRC} /></div>
        </div>
      </div>
      {/* 基准行照生产嵌 `.t2sw > .t2s-side`(SessionsView/笔记面就长在这儿),量的才是真会话行。 */}
      <div className="t2sw" style={{ width: 220, flex: '0 0 auto' }}>
      <aside className="t2s-side" data-tag="ref-side">
        <SidebarRow lead={<FileTextIcon className="t2s-lead-icon t2s-dim" />} trailing={<span className="t2s-count">08-28</span>}>
          <span className="t2s-srow-title">基准:会话/笔记行</span>
        </SidebarRow>
      </aside>
      </div>
    </div>,
  )
} else {
  // 默认 harness = 真编辑器。顺带开一个插件注入口:**编辑器扩展类**插件(ctx.registerEditorExtension)
  // 没有 registerView,`?plugview` 那套挂不了它 —— 它要验的东西全在编辑器里(打字展开、按键接管、
  // 装饰渲染)。同 `?plugview`,走的是真 setup 路径 new Function('ctx', code)。
  // e2e 是页面加载完才注入的,那时编辑器已经建好 —— 靠的正是「扩展注册表代次变了就重建编辑器」
  // 这条机制(useEditor 的 deps 挂着代次)。所以注入后要等一拍再断言,别读到重建中途态。
  // 见 scripts/latex-suite.e2e.cjs。
  installPluginInjector()
  createRoot(document.getElementById('root')!).render(<Harness />)
}
