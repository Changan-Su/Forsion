import { moveMediaWindow } from './media/windowMove'
import { windowKind } from './windowKind'
import { useApp } from './stores/appStore'
import { addSpaceToDesktop } from './spaceShortcut'
import { readTangu } from './amadeus/plugins/tanguSeam'
import { acceptCrossWindowDrop, previewCrossWindowDrop } from '@lcl/engine/WorkspaceHost'
/** 桌面多窗接线:把引擎的 detach 缝(detachSeam)接到 window.tangu 多窗 IPC;订阅跨窗拖入(accept-view)
 *  与实时落点预览(drag-preview)。非桌面(web/移动)window.tangu.openDetached 缺省 → 整体 no-op。
 *  三种窗口(主/独立/mini)都调:mini 不是 dockview 落点(主进程 windowAtPoint 已排除),订阅空转无害。 */
import { setDetachApi, UI_MODE, useWorkspace, useSpaceStore, setActiveSpace, getView, subscribeViews, liveLayoutOwner, spaceLayoutName } from '@lcl/engine'

export function installMultiWindow(): void {
  const t = window.tangu
  if (!t?.openDetached) return // 非桌面 → 无 OS 窗口,跳过
  if (windowKind() === 'main' || windowKind() === 'detached') {
    t.onComputerUseReturn?.(sessionId => { void import('./sessionNav').then(({ openSessionHome }) => openSessionHome(sessionId)) })
  }
  if (windowKind() === 'main') {
    // Keep the OS process informed even before a Mini window has ever existed.
    let lastSession = ''
    const reportSession = (): void => {
      const state = useApp.getState()
      const sessionId = state.activeId
      const context = { sessionId, runId: sessionId ? state.runningBySession[sessionId] ?? null : null }
      const key = JSON.stringify(context)
      if (key === lastSession) return
      lastSession = key
      t.reportMiniSession?.(context)
    }
    useApp.subscribe(reportSession)
    reportSession()

    // Wait for Dockview before acknowledging, including a main window recreated from Mini.
    let pending: import('../../shared/miniPanel').MainPanelTarget | null = null
    const apply = (): void => {
      const ws = useWorkspace.getState()
      if (!ws.api || !pending || !getView(pending.type)) return
      const target = pending
      pending = null
      if (target.spaceId) setActiveSpace(target.spaceId)
      const leaf = useWorkspace.getState().openView(target.type, target.params ?? {}, 'main')
      if (leaf && target.params) leaf.setParams({ ...leaf.params, ...target.params })
    }
    t.onMainPanelTarget?.((target) => { pending = target; apply() })
    // 小窗交来的对话草稿:和插件在主窗里调 ctx.tangu.startChat 走同一个函数
    t.onChatHandoff?.(({ files, thinkingLevel, ...draft }) => { void readTangu()?.startChat?.({ ...draft, images: files, thinkingLevel: thinkingLevel as never }) })
    subscribeViews(apply)
    let announced = false
    let waitingForSingleColumn = UI_MODE === 'mobile'
    useWorkspace.subscribe((s) => {
      // 单列宿主挂载后登记布局构造函数，没有 Dockview API。这个通知只用于启动计时。
      if (waitingForSingleColumn && s.defaultBuilder) {
        waitingForSingleColumn = false
        document.dispatchEvent(new Event('forsion:single-column-ready'))
      }
      if (!s.api) return
      if (!announced) { announced = true; t.mainPanelReady?.() }
      apply()
    })
  }
  setDetachApi({
    ribbonPointerDrag: t.platform === 'win32',
    cursorScreenPoint: t.cursorScreenPoint,
    openWindow: async (view) => !!(await t.openDetached?.([view]))?.id,
    move: (id, view, drop) => moveMediaWindow(id, view, async target => drop
      ? (await t.dropView?.(target))?.routed ?? false
      : !!(await t.openDetached?.([target]))?.id),
    detach: (views, at) => { void t.openDetached?.(views, at) },
    // 整个 Space 开到它自己的窗口(Ribbon:右键 / ⌘·Ctrl 点击 / 拖出条外)。那扇窗第一次打开照这个 Space 存着的布局摆
    // (seedSpaceWindowLayout);它此刻正开在本窗的话,现场只在本窗的布局键里(平时切走才存进槽)→ 先存一份,新窗才是眼前这个样子。
    // 只在**确知**屏上这份布局归它时才存:归属不明(启动还原出一份没记归属的老存档,而它真正的主人 —— 异步就位的 Space ——
    // 还没注册,内存里的活动 id 只是回落值)时不存,否则是拿别人的现场盖掉这个 Space 的槽(Codex 评审)。新窗就照槽里原有的摆。
    openSpace: (id, at) => {
      if (windowKind() === 'main' && liveLayoutOwner() === id && useSpaceStore.getState().activeSpaceId === id) useWorkspace.getState().saveNamed(spaceLayoutName(id))
      void t.openDetached?.([], at, { space: id })
    },
    // 「添加到桌面」:快捷方式双击 = 这个 Space 开在自己的窗口里(spaceShortcut.ts)。宿主没有这条 IPC(旧 preload)就不给菜单项。
    ...(t.addSpaceToDesktop ? { addSpaceToDesktop: (id: string) => { void addSpaceToDesktop(id) } } : {}),
    trackDrag: (type) => t.trackViewDrag?.(type),
    drop: async (view) => (await t.dropView?.(view))?.routed ?? false,
  })
  t.onAcceptView?.(acceptCrossWindowDrop)
  t.onDragPreview?.(previewCrossWindowDrop)
}
