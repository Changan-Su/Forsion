import { syncIntelligentSources } from './services/intelligentCardCatalog'
import { windowKind } from './windowKind'
import { amadeusAvailable } from './features/runtime'
/**
 * 插件视图桥:pluginStore.views(平台中立的 DOM-mount 契约)→ LCL 视图注册表。
 * 桌面差异全部收在这里(与 amadeusPlugins.ts 同款纪律,vendored pluginStore 不 import @lcl):
 *  - 注册名统一命名空间 `plugin:<pluginId>:<viewId>`(Space 的 requires.views 用同名声明);
 *  - 插件禁用 → 先关掉该类型的所有开着的 leaf(主区按 mainTabs,侧栏两侧 closeSideView),再反注册
 *    ——Dockview 的 components map 收缩时不能留活面板;
 *  - ctx.openView 经 pluginStore.viewOpener 钩子指到 workspace.openView(主区 / 侧栏 / 底部面板;移动端无底部)。
 */
import React, { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { Puzzle, RotateCw, TriangleAlert, type LucideIcon } from 'lucide-react'
import { activeMainPanel, registerView, unregisterView, useWorkspace, getActiveSpace, getView, showInMainPanel, createViewLayout, useViewModes, ViewHead, setLayoutViewAlias, type ViewForms, type ViewProps, type ViewModeOption } from '@lcl/engine'
import { pluginViewAlias } from '../../shared/pluginAliases'
import { notePluginGesture, onPluginSetupSettled, pluginSetupSettled, usePluginStore } from '@amadeus/plugins/pluginStore'
import { recordDevMountError } from '@amadeus/plugins/devRecords'
import { setDevViewBridge } from '@amadeus/plugins/devSandbox'
import type { PluginText, ViewContribution } from '@amadeus/plugins/types'
import { claimedHostView, isClaimingHostView } from '../../shared/corePlugins'
import { PLUGIN_ICONS } from '@amadeus/components/icons'
import { registerMessages, useI18n } from './i18n'
import { PLUGIN_VIEW_HOST_ATTR, clearPluginViewModes, pluginViewHeadOf, pluginViewModesOf, subscribePluginViewModes } from '@amadeus/plugins/pluginViewModes'
import { markPluginSurface, partsInside } from '@amadeus/plugins/pluginSurfaces'
import { isPluginText, pluginText } from '@amadeus/plugins/pluginText'
import { pruneStalePluginCompanions, setPluginCompanions } from './pluginCompanions'
import { EmptyState } from './components/EmptyState'
import { noteViewOpen } from '@amadeus/plugins/guideTips'
import { openDockedView } from './workspaceOpenHost'
import { dockTrace } from '@lcl/engine/dockviewStore'
import { addonViewMounted } from '@amadeus/plugins/addons/host'

registerMessages({
  'pluginview.mountFailed': { zh: '插件视图加载失败', en: 'Plugin view failed to load' },
  'pluginview.retry': { zh: '重试', en: 'Retry' },
})

/** Let Chromium skip paint/layout for off-screen Calendar day bodies without changing the scroll track. */
function installCalendarGridWindow(host: HTMLElement): () => void {
  const className = 'forsion-calendar-grid-window'
  host.classList.add(className)
  return () => { host.classList.remove(className) }
}

/** Keep Calendar shortcuts reachable from its companion mini-calendar and Todo view. */
function installCalendarShortcutBridge(): () => void {
  const visible = (element: Element): element is HTMLElement => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const eventTarget = event.target instanceof Element ? event.target : null
    const activeTarget = document.activeElement instanceof Element ? document.activeElement : null
    const key = event.key.toLowerCase()
    const miniTarget = eventTarget?.closest('.amx-mini') || activeTarget?.closest('.amx-mini')
    const calendarTarget = eventTarget?.closest('.amx-cal') || activeTarget?.closest('.amx-cal')
    const textEditingTarget = [eventTarget, activeTarget].find((element) => element?.closest('input, textarea, select, [contenteditable]'))
    const overlayTarget = [eventTarget, activeTarget].find((element) => element?.closest('[role="menu"], [popover], [role="dialog"]'))
    if ((!eventTarget && !activeTarget) || textEditingTarget || (overlayTarget && !miniTarget)) return
    if (key === 'n' && (calendarTarget || miniTarget)) {
      const input = [...document.querySelectorAll<HTMLElement>(
        '.amx-calside2 .amx-todo-addinput, ' +
        '.amx-calside2 [contenteditable][aria-label="添加待办"], ' +
        '.amx-calside2 [contenteditable][aria-label="Add a task"]',
      )].find(visible)
      if (!input) return
      event.preventDefault(); event.stopImmediatePropagation(); input.focus({ preventScroll: true }); return
    }
    if (key === 't' && miniTarget) {
      const today = [...document.querySelectorAll<HTMLElement>('.fc-root .fc-btn, .amx-cal .fc-btn, .amx-cal button, .amx-cal [role="button"]')].find((element) => {
        const label = (element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '').trim()
        return (label === '今天' || label === 'Today') && visible(element)
      })
      if (!today) return
      event.preventDefault(); event.stopImmediatePropagation(); today.click()
    }
  }
  document.addEventListener('keydown', onKeyDown, true)
  return () => document.removeEventListener('keydown', onKeyDown, true)
}

/** 单列壳只画当前那个标签:切走时视图卸载、标签还在,名字留着给标签列表看,切回来重新挂载时再定。Dockview 切标签不卸载视图。 */
const tabInBackground = (id: string): boolean => {
  const ws = useWorkspace.getState() as { api?: unknown; activeMainId?: string | null; leftActiveId?: string | null; rightActiveId?: string | null; leafById(id: string): unknown }
  return !ws.api && !!ws.leafById(id) && ![ws.activeMainId, ws.leftActiveId, ws.rightActiveId].includes(id)
}

/** DOM-mount 宿主:div 交给插件的 mount(),卸载时跑其返回的清理函数。
 *  导出给 builtins/muse 的主槽复用:Muse Space 主区渲染 agent-muse 插件的 home 视图时走的就是这份契约。
 *  `pluginId` 只在经插件命名空间注册时有(见下方 factory);带上它,挂载失败才能按插件记账 —— 控制台里
 *  那行 `[plugin-view] mount failed` 谁都看得见,但开发者看不见「是我的插件炸的」。
 *  `onMountError`:挂载抛错时额外通知调用方(Muse Space 主槽拿它回写给 Muse);走 ref,换了回调身份不重挂。 */
export const PluginViewHost: React.FC<ViewProps & { def: ViewContribution; pluginId?: string; onMountError?: (e: unknown) => void }> = ({ def, pluginId, onMountError, extendView, leaf, params, surface, layout }) => {
  const ref = useRef<HTMLDivElement>(null)
  // ctx.ui.setViewModes:插件报的看法 → 头行(胶囊在左、插件的按钮在右)+ 同原生视图的 ⌥⌘V / 命令面板 / 手机顶栏
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null)
  const hostRef = useCallback((el: HTMLDivElement | null) => { ref.current = el; setHostEl(el) }, [])
  // 快照取 spec(插件 set / update 都换新对象),登记那份本身换人时也跟着变
  useSyncExternalStore(subscribePluginViewModes, () => pluginViewModesOf(hostEl)?.spec ?? null)
  const modes = pluginViewModesOf(hostEl)
  useSyncExternalStore(subscribePluginViewModes, () => pluginViewHeadOf(hostEl))
  const head = pluginViewHeadOf(hostEl)
  const headTitle = head?.title != null ? pluginText(head.title) : ''
  const { locale, t } = useI18n()
  // 挂载失败 → 失败卡(报错首行 +「重试」);重试只重跑这一个视图的 mount,插件本身不重载,同插件别的视图 / 面板不受影响。
  // 卡只属于出错的那一次挂载:点了重试(attempt 变)或插件换了新代码(def 换人),同一次渲染里它就作废、挂载点不再 hidden ——
  // 在 effect 里再收就晚了:新的 mount 量到的是 hidden 容器的 0×0(Codex 评审)
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  const [failure, setFailure] = useState<{ def: ViewContribution; attempt: number; line: string } | null>(null)
  const failed = failure && failure.def === def && failure.attempt === attempt ? failure.line : null
  useViewModes(leaf.id, modes ? {
    modes: modes.spec.modes.map((m): ViewModeOption => ({ value: m.id, label: locale === 'en' && m.labelEn ? m.labelEn : m.label, icon: modeIcon(m.icon) })),
    value: modes.spec.value,
    onChange: (v) => modes.select(v),
  } : null)
  const onError = useRef(onMountError)
  onError.current = onMountError
  const disposeBeforePaint = useRef<(() => void) | null>(null)
  const current = useRef({ leaf, params, layout })
  current.current = { leaf, params, layout }
  // workspace.open 浮在窗口里的那一份(引擎 FloatViews 给):按样子报 surface,「在主面板显示」走它给的。走 ref,每次渲染换对象不重挂
  const floatSurface = useRef(surface)
  floatSurface.current = surface
  const listeners = useRef(new Set<(params: Readonly<Record<string, unknown>>) => void>())
  useLayoutEffect(() => { for (const notify of listeners.current) notify(params) }, [params])
  // view.setTitle:插件给自己的标签页改的名字。没改过(undefined)就不碰标签;切语言重算函数 / { zh, en }
  const tabTitle = useRef<PluginText | null | undefined>(undefined)
  const applyTitle = (): void => {
    if (tabTitle.current === undefined) return
    current.current.leaf.setTitle(pluginText(tabTitle.current).trim() || null)
  }
  const dropTitle = (): void => {
    if (tabTitle.current === undefined) return
    tabTitle.current = undefined
    if (!tabInBackground(current.current.leaf.id)) current.current.leaf.setTitle(null)
  }
  useEffect(() => { applyTitle() }, [locale]) // eslint-disable-line react-hooks/exhaustive-deps
  // 插件视图读写库内路径(ctx.app.readFile / listFiles…),而库是惰性恢复的:只有左栏工作区、聊天、Agent Desk 这些
  // 宿主会唤醒它。用户直接停在插件 Space(启动即在、刷新、从主页点进来)时谁都不唤醒 → 插件读到空、写被拒
  // 「No vault is open」(2026-10-02 视频工作室 0.8 × 主页启动缺省,真 Electron 抓到)。与 WorkspaceView 同一处方;
  // 动态 import:amadeusPlugins 静态引了本文件(syncPluginViews)。
  useEffect(() => { if (amadeusAvailable()) void import('./amadeusPlugins').then((m) => m.ensureAmadeusReady()) }, [])
  // 上手提示 manifest `when.open`:这个插件的这个 View 打开过几次(没声明提示的插件不记)
  useEffect(() => { if (pluginId) noteViewOpen(pluginId, def.id) }, [pluginId, def.id])
  // Plugin views may own Electron webviews/canvases. Passive effect cleanup can run
  // after the first paint of the next Space, leaving the old surface visible briefly.
  // Keep mounting passive, but dispose the live surface during React's unmount commit.
  useLayoutEffect(() => () => { disposeBeforePaint.current?.() }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let cleanup: (() => void) | void
    let disposeCalendarGridWindow: (() => void) | null = null
    let disposeCalendarShortcutBridge: (() => void) | null = null
    let alive = true
    // 单列壳把标题一起存盘,还原出来的可能是上次改过的名字:先回到注册名,要改由这次挂载自己改
    const ws = useWorkspace.getState()
    if (!ws.api && ws.leafById(current.current.leaf.id)) current.current.leaf.setTitle(null)
    const fallbackLayout = current.current.layout ? null : createViewLayout()
    const detachLayout = fallbackLayout?.attach(el)
    const geometry = current.current.layout ?? fallbackLayout!
    const layoutSubscriptions = new Set<() => void>()
    const check = (): void => { if (!alive) throw new Error('View has been disposed') }
    const kind = windowKind()
    const floated = floatSurface.current
    const liveParams = (): Record<string, unknown> => {
      const { leaf, params } = current.current
      return leaf.preview ? leaf.params : useWorkspace.getState().leafById(leaf.id)?.params ?? params
    }
    const isMini = kind === 'mini' || floated?.form === 'mini'
    const isFloating = !isMini && (kind === 'floating' || !!el.closest('.floating-panel-window') || !!floated)
    // 记下「用户刚在这个插件的视图里点过 / 按过键」(捕获阶段、只认 isTrusted):ctx.agent.updateTodo 的手势闸只认它
    const gestureEvents = ['pointerdown', 'click', 'keydown'] as const
    const onGesture = (e: Event): void => { if (e.isTrusted && pluginId) notePluginGesture(pluginId) }
    for (const t of gestureEvents) el.addEventListener(t, onGesture, true)
    // 视图容器记作本插件的表面:ctx.ui.capture / record 只认登记册里的(不认 data-guide-owner,那个谁都能写)
    const unmarkSurface = pluginId ? markPluginSurface(el, pluginId) : null
    const fail = (e: unknown): void => {
      console.error(`[plugin-view] mount "${def.id}" failed`, e)
      if (pluginId) recordDevMountError(pluginId, def.id, e)
      onError.current?.(e)
      partsInside(el)()
      dropTitle()
      el.replaceChildren()
      setFailure({ def, attempt, line: errorLine(e) })
    }
    const runCleanup = (fn: () => void): void => {
      // 也派给窗口 error:agent 自建 Space 的清理抛错由 builtins/agentSpaceSync 按栈帧认领、回写给 agent(别的插件只多一行日志)
      try { fn() } catch (e) { console.error(`[plugin-view] cleanup "${def.id}" failed`, e); globalThis.reportError?.(e) }
    }
    // Companion tabs this view no longer declares (dropped by a newer plugin version) are closed by the host —
    // only after the mount succeeded and the plugin's setup settled (every view registered; a plugin still loading
    // or one that failed never prunes). Deferred a tick: closing panels mid-mount re-enters Dockview.
    let offSettled: (() => void) | null = null
    const pruneCompanions = (): void => {
      if (!pluginId || kind !== 'main' || isFloating) return
      const run = (): void => {
        const st = usePluginStore.getState()
        if (!alive || !pluginSetupSettled(pluginId) || !st.activeIds.includes(pluginId) || st.lastSetupError[pluginId]) return
        pruneStalePluginCompanions(pluginId, current.current.leaf.id, def, {
          views: st.views.filter((v) => v.pluginId === pluginId).map((v) => v.item),
          knownPluginIds: st.plugins.map((p) => p.id),
        })
      }
      if (pluginSetupSettled(pluginId)) { queueMicrotask(run); return }
      offSettled = onPluginSetupSettled((id) => {
        if (id !== pluginId) return
        offSettled?.(); offSettled = null
        queueMicrotask(run)
      })
    }
    const detachAddons = addonViewMounted(pluginId, def.id, el) // 插件拓展的界面锚点:插件画之前接上,重画后重新挂(addons/,关着空操作)
    try {
      if (pluginId === 'forsion-calendar' && def.id === 'calendar') {
        disposeCalendarGridWindow = installCalendarGridWindow(el)
        disposeCalendarShortcutBridge = installCalendarShortcutBridge()
      }
      const mounted = def.mount(el, {
        getLayout: () => { check(); return geometry.getSnapshot() },
        onLayout: (listener) => { check(); const off = geometry.subscribe(value => { if (alive) listener(value) }); layoutSubscriptions.add(off); return () => { off(); layoutSubscriptions.delete(off) } },
        // pip(Computer Use 悬浮小画面)排第一:那扇窗也算卫星窗,但视图要画紧凑卡
        extendView, surface: kind === 'pip' ? 'pip' : isMini ? 'mini' : isFloating ? 'floating' : 'main',
        getParams: () => { check(); return { ...liveParams() } },
        setParams: (patch) => { check(); current.current.leaf.setParams({ ...liveParams(), ...patch }) },
        setCompanionsVisible: (visible) => { check(); if (kind === 'main' && !isFloating && !isMini) setPluginCompanions(pluginId, current.current.leaf.id, def, visible) },
        setTitle: (title) => {
          check()
          if (title != null && !isPluginText(title)) throw new TypeError('view.setTitle needs a string, a function, { zh, en } or null')
          tabTitle.current = title
          applyTitle()
        },
        close: () => { check(); current.current.leaf.close() },
        onParamsChanged: (listener) => { check(); listeners.current.add(listener); return () => { listeners.current.delete(listener) } },
        showInMainPanel: floated ? (floated.showInMain ? () => { check(); floatSurface.current?.showInMain?.() } : undefined) : isMini ? () => {
          check()
          const space = getActiveSpace()
          if (space?.mini) showInMainPanel({ spaceId: space.id, type: space.mini.mainView.type,
            params: { ...space.mini.mainView.params, ...(useWorkspace.getState().leafById(current.current.leaf.id)?.params ?? current.current.params) } })
        } : isFloating ? () => {
          check()
          const params = { ...(useWorkspace.getState().leafById(current.current.leaf.id)?.params ?? current.current.params) }
          if (window.tangu?.showMainPanel) window.tangu.showMainPanel({ type: current.current.leaf.type, params })
          else useWorkspace.getState().openView(current.current.leaf.type, params, 'main')
        } : undefined,
      })
      // async mount(`async mount(el) { await load(); …; return () => … }`,agent 自建 Space 常这么写):Promise 不是函数,
      // 从前被当成「没有清理」—— 每次切回视图订阅 / 监听多挂一份,异步里抛的错也只剩控制台一行、不回写。
      // 现在:resolve 出的函数就是清理(视图已卸载就当场调用);reject 与同步抛错同一条失败路径(已卸载的不报)。
      if (mounted && typeof (mounted as PromiseLike<unknown>).then === 'function') {
        (mounted as PromiseLike<unknown>).then(
          (d) => { if (alive) pruneCompanions(); if (typeof d !== 'function') return; if (alive) cleanup = d as () => void; else runCleanup(d as () => void) },
          (e) => { if (alive) fail(e) },
        )
      } else { cleanup = mounted as (() => void) | void; pruneCompanions() }
    } catch (e) {
      fail(e)
    }
    let disposed = false
    const dispose = (): void => {
      if (disposed) return
      disposed = true
      alive = false
      offSettled?.(); offSettled = null
      listeners.current.clear()
      layoutSubscriptions.forEach(off => off()); layoutSubscriptions.clear(); detachLayout?.()
      for (const t of gestureEvents) el.removeEventListener(t, onGesture, true)
      unmarkSurface?.()
      detachAddons()
      const disposeParts = partsInside(el)
      disposeCalendarGridWindow?.(); disposeCalendarGridWindow = null
      disposeCalendarShortcutBridge?.(); disposeCalendarShortcutBridge = null
      if (typeof cleanup === 'function') runCleanup(cleanup)
      disposeParts()
      dropTitle()
      el.replaceChildren()
    }
    disposeBeforePaint.current = dispose
    return () => { dispose(); clearPluginViewModes(el); if (disposeBeforePaint.current === dispose) disposeBeforePaint.current = null }
  }, [def, pluginId, extendView, attempt])
  return (
    <>
      {/* 有头行时挂载点要 position: relative:插件根常是 absolute inset:0(谛听),不然会盖到头行上 */}
      {(modes || head) && <ViewHead leafId={leaf.id} title={headTitle}>{modes && <HostSlot el={modes.actions} />}{head && <HostSlot el={head.actions} />}</ViewHead>}
      <div ref={hostRef} {...{ [PLUGIN_VIEW_HOST_ATTR]: '' }} data-guide-owner={pluginId} hidden={failed != null} style={modes || head ? { height: 'calc(100% - 32px)', overflow: 'auto', position: 'relative' } : { height: '100%', overflow: 'auto' }} />
      {failed != null && <div data-plugin-view-failed="" style={{ height: modes || head ? 'calc(100% - 32px)' : '100%', display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
        <EmptyState icon={TriangleAlert} title={t('pluginview.mountFailed')} line={failed || undefined}
          action={{ label: t('pluginview.retry'), icon: RotateCw, action: 'plugin-view-retry', onClick: retry }} />
      </div>}
    </>
  )
}

/** 失败卡上那一行:报错的首行(`Error: ` 前缀去掉,别的类型名留着),过长截断;完整的在控制台。 */
export function errorLine(e: unknown): string {
  const text = e instanceof Error ? (e.name === 'Error' ? e.message : `${e.name}: ${e.message}`) : String(e ?? '')
  const line = text.split('\n', 1)[0].trim()
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

/** 把宿主建的那块 DOM(插件往里放按钮)挂进头行右边。 */
function HostSlot({ el }: { el: HTMLElement }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { ref.current?.appendChild(el); return () => { el.remove() } }, [el])
  return <div ref={ref} className="plugin-viewhead-slot" style={{ display: 'contents' }} />
}

/** 看法胶囊的图标:同标签图标的词表;认不得就不给(窄时退成只留图标要每种都有)。 */
function modeIcon(name: string | undefined): ViewModeOption['icon'] {
  const Glyph = name ? PLUGIN_ICONS[name] : undefined
  return Glyph ? ({ size, className }) => <Glyph width={size} height={size} className={className} /> : undefined
}

/** 关闭工作台里该类型的全部实例,为反注册清场。
 *  ⚠️改用引擎的 closeViewsOfType(以 api.panels 为准):原来手写 `mainTabs + left + right` 三处枚举,
 *  加了底部面板之后会漏掉停在 bottom 的实例 —— 插件被禁用后它的 cleanup 不跑、UI 继续活着,而且这个
 *  已反注册的类型留在持久化布局里,下次启动 layoutViewsAllRegistered 判定失败 → **整份布局丢回默认**。 */
/** 当前 workspace store 有底部面板(Dockview 壳)。单列 store 没有 bottomVisible 这一位 —— 移动构建把整个选择器
 *  换成单列 store,所以只能运行时实判,不能 import 一个常量(换掉的模块里没有它)。 */
export const hasBottomPanel = (): boolean => 'bottomVisible' in useWorkspace.getState()

/** 插件视图的标签图标:图标词表里的名字(ViewContribution.icon)按 Lucide 的调用形(size / className)包一层;
 *  没写、或词表里没有 → 通用拼图。⚠️侧栏的标签只有图标没有名字,不给图标就是一个看不见、点不到的空标签 ——
 *  固定 View 让插件视图在侧栏分标签(导航 + 素材区)之后才暴露出来,2026-10-03 Video Studio 真机截图抓到。 */
function viewIcon(name: string | undefined): LucideIcon {
  const Glyph = name ? PLUGIN_ICONS[name] : undefined
  if (!Glyph) return Puzzle
  return (({ size, className }: { size?: number; className?: string }) => <Glyph width={size} height={size} className={className} />) as unknown as LucideIcon
}

/** 插件声明的样子(ViewContribution.forms)→ 引擎的 ViewForms:紧凑视图是本插件的相对 id,前缀由宿主拼(只能指自己的)。
 *  形状不对的项当没写(不支持);整个不是对象 = 没声明(全都行)。 */
export function pluginForms(pid: string, raw: unknown): ViewForms | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const f = raw as Record<string, unknown>
  const m = f.mini
  const mini = m === true ? true
    : m && typeof m === 'object' && typeof (m as { view?: unknown }).view === 'string' && (m as { view: string }).view.trim()
      ? { view: { type: `plugin:${pid}:${(m as { view: string }).view.trim()}`, params: plainParams((m as { params?: unknown }).params) } }
      : undefined
  return { main: f.main === true, side: f.side === true, bottom: f.bottom === true, ...(mini ? { mini } : {}), ...(f.bare === true ? { bare: true } : {}) }
}
const plainParams = (p: unknown): Record<string, unknown> | undefined => (p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, unknown> : undefined)

function closeLeafsOfType(type: string): void {
  useWorkspace.getState().closeViewsOfType(type, true) // 反注册清场:固定 View 也得关(类型都没了)
}

let installed = false

/** 装一次:接 viewOpener + 把 views 切片持续同步进 LCL 注册表。 */
export function syncPluginViews(): void {
  if (installed) return
  installed = true

  // 底部面板只有主窗的 Dockview 壳有:按 store 实判,别看 UI_MODE —— 安卓原生构建经 vite engineSwap 换上单列 store,
  // UI_MODE 却可能仍是 desktop;Mini / 浮窗 / 拖出的独立窗也没有。没有时 bottom 回落右抽屉(同 Extend View 的约定),
  // 也不对插件宣称有 bottom;卫星窗只宣称主区。
  const main = windowKind() === 'main'
  const hasBottom = main && hasBottomPanel()
  // Hide only a redundant, single calendar companion while the planner list is in front.
  // Never collapse custom panels or reopen a right rail that the user had already hidden.
  if (hasBottom) {
    let lastFront: string | undefined
    useWorkspace.subscribe((state, prev) => {
      if (state.mainTabs === prev.mainTabs) return
      if (!state.api || getActiveSpace()?.id !== 'calendar') { lastFront = undefined; return }
      const id = activeMainPanel(state.api)?.id
      if (!id || id === lastFront) return
      lastFront = id
      const items = state.mainTabs.some(t => t.id === id && t.type === 'todo-list') && state.leafById(id)?.params?.plannerNavigation === true
      if (items && state.rightVisible && state.rightTabs.length === 1 && state.rightTabs[0].type === 'calendar-side') {
        state.toggleSidebar('right')
        // Tag this fold in the layout itself. A manual fold builds a fresh stash without
        // the tag, while a Space round-trip retains it. Never pass it to the plugin.
        const { stash, rightVisible } = useWorkspace.getState()
        if (!rightVisible && stash.right.length === 1 && stash.right[0].type === 'calendar-side') {
          const folded = { ...stash.right[0], plannerFold: true }
          useWorkspace.setState({ stash: { ...stash, right: [folded] } })
        }
      } else if (!items && !state.rightVisible && state.stash.right.length === 1) {
        const panel = state.stash.right[0]
        if (panel.type === 'calendar-side' && 'plannerFold' in panel && panel.plannerFold === true) state.toggleSidebar('right')
      }
    })
  }
  // 哪一侧本来收着、是为了哪个视图才展开的:closeView(collapse) 时照样收回去。用户自己收过一次就不算了。
  const unfoldedFor = new Map<'left' | 'right', string>()
  const isOpen = (side: 'left' | 'right'): boolean => { const s = useWorkspace.getState(); return side === 'left' ? s.leftVisible : s.rightVisible }
  usePluginStore.getState().setViewOpener((type, loc, params) => {
    // P2:放开停靠位(此前写死 'main',插件 view 进侧栏只能靠 space.json 声明)。2026-10-02 起含底部面板。
    const at = loc === 'left' || loc === 'right' ? loc : loc === 'bottom' ? (hasBottom ? 'bottom' : 'right') : 'main'
    // Only the core Calendar rail opts into reusing these two main tabs.
    // A filtered task list, a dashboard instance or a third-party alias must stay independent.
    if (at === 'main' && params?.plannerNavigation === true && getActiveSpace()?.id === 'calendar') {
      const native = type === 'plugin:forsion-calendar:calendar' ? 'calendar'
        : type === 'plugin:forsion-calendar:todo' ? 'todo-list' : null
      if (native && claimedHostView(usePluginStore.getState(), native)) {
        const ws = useWorkspace.getState()
        const tab = ws.mainTabs.find(t => t.type === native && (native === 'calendar' || ws.leafById(t.id)?.params?.plannerNavigation === true))
        if (tab) ws.activateLeaf(tab.id)
        else ws.openView(native, { plannerNavigation: true }, 'main', { newTab: true })
        return
      }
    }
    const folded = (at === 'left' || at === 'right') && !isOpen(at) ? at : null
    openDockedView(type, at, params) // 第三期:经 workspace.open(View 声明了 forms 时按回落规则换位置)
    if (folded) { // 打开是异步的:等那一侧真的展开了再记,两秒还没展开就算没打开
      let seen = isOpen(folded)
      if (seen) unfoldedFor.set(folded, type)
      const off = useWorkspace.subscribe(() => {
        if (isOpen(folded)) { if (!seen) { seen = true; unfoldedFor.set(folded, type) } } else if (seen) { unfoldedFor.delete(folded); off() }
      })
      setTimeout(() => { if (!seen) off() }, 2000)
    }
  }, !main ? ['main'] : hasBottom ? ['main', 'left', 'right', 'bottom'] : ['main', 'left', 'right'])
  // 关 / 换自己的视图(ctx.closeView / ctx.replaceView):两种 store 都有这两个方法,卫星窗只有一个主区,同样照办。
  usePluginStore.getState().setViewControls({
    close: (type, opts) => {
      const ws = useWorkspace.getState()
      // collapse:整侧只剩这一个视图 → 收起该侧(视图进 stash,展开时回来),不留空占位。侧栏里还有别的视图就照常关;
      // 那一侧本来收着、是为它才展开的,而且现在看的还是它,关掉以后把那一侧也收回去。
      const refold = opts?.collapse && ws.api ? (['left', 'right'] as const).find((s) => unfoldedFor.get(s) === type && isOpen(s)
        && (s === 'left' ? ws.leftTabs : ws.rightTabs).some((t) => t.type === type && t.active)) : undefined
      const side = opts?.collapse ? (['left', 'right'] as const).find((s) => {
        const tabs = s === 'left' ? ws.leftTabs : ws.rightTabs
        return (s === 'left' ? ws.leftVisible : ws.rightVisible) && tabs.length > 0 && tabs.every((t) => t.type === type)
      }) : undefined
      dockTrace('closeView', { type, collapse: !!opts?.collapse, side: side ?? null, leftVisible: ws.leftVisible, rightVisible: ws.rightVisible,
        rightTabs: ws.rightTabs.map((t) => t.type), live: (ws.api?.panels ?? []).map((p) => `${((p.params ?? {}) as { __loc?: string }).__loc ?? 'main'}:${((p.params ?? {}) as { __type?: string }).__type ?? ''}`) })
      if (!side && (!opts?.collapse || !ws.api)) { ws.closeViewsOfType(type); return } // 单列 store 没有 Dockview api:照旧
      // 收起已经在途的那一侧(toggleSidebar 先把 visible 置假,panel 留到 200ms 补间结束才关):它的 panel 归补间收尾,
      // 这里不再 closeLeaf —— 否则「侧栏最后一个」补出空占位,收起变成一个开着的空侧栏。蓬洲云进 Space 时 closeView(collapse)
      // 连着来两次(视图挂载一次、落到概览再一次),第二次晚 ~90ms 落在补间里就中招:2.13.8-beta.4 打包验收 mac / Windows /
      // Ubuntu 间歇红,dockTrace 时间线实证(收起 → 92ms 后第二次 → closeViewsOfType → 补占位)。
      const collapsing = (loc: string | undefined): boolean =>
        !!opts?.collapse && (loc === 'left' ? !ws.leftVisible : loc === 'right' ? !ws.rightVisible : false)
      // 别处的同类实例(主区标签、另一侧 / 底部)照常关,只有这一侧收起(Codex 评审 #4)
      for (const p of [...(ws.api?.panels ?? [])]) { // 先拍下名单:closeLeaf 会就地改 api.panels
        const m = (p.params ?? {}) as { __type?: string; __loc?: string }
        if ((m.__type || (p as { component?: string }).component) === type && m.__loc !== side && !collapsing(m.__loc)) ws.closeLeaf(p.id)
      }
      if (side) ws.toggleSidebar(side)
      else { ws.refreshTabs(); if (refold && isOpen(refold)) ws.toggleSidebar(refold) }
    },
    replace: (from, to, params) => useWorkspace.getState().replaceViewsOfType(from, to, params),
  })

  // Forsion Sandbox 的热重载接缝:插件宿主(平台中立)不 import @lcl,工作台的读写由桌面壳在这里注入。
  // 枚举走 remapLeaves —— 它是**唯一**同时覆盖活 leaf 与收起侧栏 stash 的跨 store 接口(全返回 undefined
  // = 一个 leaf 都不动,纯只读);停靠位从两侧的 tab 类型反查(remapLeaves 会把 __loc 摘掉)。
  setDevViewBridge({
    snapshot: (prefix) => {
      const ws = useWorkspace.getState()
      const side = new Map<string, 'left' | 'right' | 'bottom'>()
      for (const t of ws.leftTabs) side.set(t.type, 'left')
      for (const t of ws.rightTabs) side.set(t.type, 'right')
      // 底部面板没有 tab 投影:展开着的按 __loc 认,收起的在 stash 里(漏掉 = 热重载把底部视图开进主区)
      for (const p of ws.api?.panels ?? []) {
        const q = (p.params ?? {}) as Record<string, unknown>
        if (q.__loc === 'bottom' && typeof q.__type === 'string') side.set(q.__type, 'bottom')
      }
      for (const t of ws.stash.bottom) side.set(t.type, 'bottom')
      const out: Array<{ type: string; params: Record<string, unknown>; loc: 'main' | 'left' | 'right' | 'bottom' }> = []
      ws.remapLeaves((type, params) => {
        if (type.startsWith(prefix)) out.push({ type, params: { ...params }, loc: side.get(type) ?? 'main' })
        return undefined
      })
      return out
    },
    isRegistered: (type) => !!getView(type),
    open: (type, params, loc) => {
      // ⚠️主区必须显式 newTab:openView 的主区默认是**就地导航**(替换当前活动 leaf)。teardown 刚把插件
      // 自己那个 leaf 关掉,活动 leaf 于是变成了开发者的 Studio / 代码标签页 —— 不带 newTab,一次热重载
      // 就把 Studio 原地换成了预览(而且两个主区视图时,第二个还会把第一个顶掉)。侧栏那条按同侧同类型
      // 复用,不受这条默认影响。
      useWorkspace.getState().openView(type, params, loc, loc === 'main' ? { newTab: true } : undefined)
    },
    // 恢复焦点:重开的 leaf 会自动前置,于是每次(尤其是自动)热重载都把开发者从 Studio 抢到预览上。
    // 原本就停在预览上的情况天然正确 —— 那个 leaf 已被关掉,leafById 找不到,不恢复。
    captureFocus: () => {
      const id = useWorkspace.getState().mainTabs.find((t) => t.front)?.id
      if (!id) return null
      return () => {
        const ws = useWorkspace.getState()
        if (ws.leafById(id)) ws.activateLeaf(id)
      }
    },
  })

  // 布局里记着插件旧身份的视图(同一个包从普通安装换成商店安装:`plugin:<包 id>:x` → `plugin:market-<UUID>:x`):
  // 存档载入时 LCL 按这条规则改名,已摆在屏上的在新视图注册后接过去。口径 = pluginDependencyIndex:旧身份还被列着(哪怕停用)就不动,
  // 包 id 只对上一个插件才认。三端同一份(手机 / 网页也经 installAmadeusPlugins 走到这里)。
  setLayoutViewAlias((type) => pluginViewAlias(type, usePluginStore.getState().plugins))
  let adoptQueued = false
  const adoptRenamed = (): void => {
    if (adoptQueued) return
    adoptQueued = true
    // 排到这一拍之后:sync 跑在插件 store 的订阅回调里,别在别人的 set() 当中整份换布局
    queueMicrotask(() => { adoptQueued = false; useWorkspace.getState().adoptViewAliases() })
  }

  const registered = new Map<string, ViewContribution>()
  const sync = (): void => {
    let added = false
    const next = new Map<string, ViewContribution>()
    const st = usePluginStore.getState()
    for (const o of st.views) {
      // 接管宿主视图芯的那一项(主页插件的 home)只经宿主那张 `homepage` 画,不另外注册:否则能开出第二份主页
      if (isClaimingHostView(st, o)) continue
      next.set(`plugin:${o.pluginId}:${o.item.id}`, o.item)
    }
    for (const [type] of registered) {
      if (!next.has(type)) {
        closeLeafsOfType(type)
        unregisterView(type)
        registered.delete(type)
      }
    }
    for (const [type, def] of next) {
      if (registered.has(type)) continue
      registered.set(type, def)
      registerView({
        type,
        kind: 'page', // 插件 view 无宿主可信的身份/文件声明,一律 page;embeddable 恒缺省 false(宿主白名单语义)
        displayName: () => pluginText(def.title),
        icon: viewIcon(def.icon),
        factory: (props) => <PluginViewHost def={def} pluginId={type.split(':')[1]} {...props} />,
        singleton: def.singleton !== false,
        closable: true,
        // P2 联动声明:插件内相对 id → 补全命名空间(type 形如 plugin:<pid>:<vid>,pid 取中段;
        // 只能指本插件自己的源 —— 前缀由宿主拼,插件写不了别家的)。
        workspaceSource: def.workspaceSource ? `plugin:${type.split(':')[1]}:${def.workspaceSource}` : undefined,
        // 主视图规则的右栏组(lcl rightRules.ts):类型写全名,同 space.json;主区实体与没注册的由引擎在用的时候滤掉
        rightCompanions: Array.isArray(def.rightCompanions)
          ? def.rightCompanions.filter((t): t is string => typeof t === 'string' && !!t).map((t) => ({ type: t, params: {} }))
          : undefined,
        layout: def.layout,
        forms: pluginForms(type.split(':')[1], def.forms),
      })
      adoptRenamed()
      added = true
    }
    // 视图比布局还原来得晚:标题还是存盘那一刻的(可能是上次 view.setTitle 改过的),按注册名重取
    if (added) useWorkspace.getState().retitleDefaults?.()
  }
  sync()
  syncIntelligentSources(usePluginStore.getState().listSources)
  usePluginStore.subscribe((s, p) => {
    if (s.views !== p.views) sync()
    if (s.listSources !== p.listSources) syncIntelligentSources(s.listSources)
  })
}
