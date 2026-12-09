// 左栏笔记树的定位(跨视图):编辑器面包屑、双链右键「在左栏中定位」→ 树展开祖先、滚到、闪一下 —— 不打开、不改选中。
// 信号原是 amadeusViews 的私有 store;12-04 双链菜单也要用,挪到这里(菜单不反向依赖 amadeusViews 那一大份)。
import { create } from 'zustand'
import { getActiveSpace, useWorkspace } from '@lcl/engine'

/** 最后处理过的请求序号(全局一份:同一次请求只落一次,不管哪个树实例接的)。 */
export const handledLocate = { n: 0 }

/** n 自增以重触发同一路径。树(AmadeusPagesView)挂载时会处理还没处理过的那一次:左栏收着时点的,展开后照样落到位;
 *  处理过的不再重放(此前树每次重新挂载都会把最后一次定位再闪一遍)。 */
export const useTreeLocate = create<{ locate: { path: string; n: number } | null; requestLocate: (p: string) => void }>((set) => ({
  locate: null,
  requestLocate: (path) => set((s) => ({ locate: { path, n: (s.locate?.n ?? 0) + 1 } })),
}))

/** 当前 Space 的左栏钉着笔记树(Amadeus)。左栏档位由 Space 写死(WorkspaceView 头注,10-03 用户定),这里不替用户切档:
 *  别的 Space 左栏是会话 / 文件,给了「定位」也只会无声无效 —— 不给。 */
export function sidebarHasNoteTree(): boolean {
  const left = getActiveSpace()?.pinned?.left ?? []
  return left.some((p) => p.type === 'workspace' && (p.params as { mode?: unknown } | undefined)?.mode === 'notes')
}

/** 左栏里笔记那一档的 workspace 面板(老布局没写 mode 的也算:Amadeus 的自动档落笔记)。别的档(会话 / 轨道…)的 workspace 不算。 */
function isNoteTreePanel(p: { params?: unknown }): boolean {
  const meta = p.params as { __loc?: string; __type?: string; mode?: unknown } | undefined
  return meta?.__loc === 'left' && meta.__type === 'workspace' && (meta.mode === 'notes' || meta.mode == null)
}

/** 左栏收着就展开、笔记树页签切到前面(同组还有搜索 / 标签),再请求树定位。
 *  ⚠️ 不拿 showSideView 当「打开」用:桌面那份对「已显示该视图」是开合切换,一调反而把左栏收起来;而且它按类型找第一个
 *     workspace,左栏里另有一个别的档的 workspace 时会切到那个。桌面上直接认笔记那一档的面板;手机单列壳没有 api,
 *     它的 showSideView 只开不收,照旧用。 */
export function locateInSidebar(path: string): void {
  const ws = useWorkspace.getState()
  if (ws.api) {
    if (!ws.leftVisible) ws.toggleSidebar('left') // 展开会同步把收起时存下的面板还原回来
    const tree = useWorkspace.getState().api?.panels.find(isNoteTreePanel)
    if (tree) { if (tree.group?.activePanel?.id !== tree.id) tree.api.setActive(); useWorkspace.getState().refreshTabs() }
    else useWorkspace.getState().showSideView('left', 'workspace')
  } else ws.showSideView('left', 'workspace')
  useTreeLocate.getState().requestLocate(path)
}
