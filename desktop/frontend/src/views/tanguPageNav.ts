/** 自动化 / 造物并入 Tangu(12-12):各处跳转都走这里,进 Tangu 在主区开对应的页。
 *  闸不通(这台装的 Unit 没有 Tangu、只有自动化)时退回原来的独立 Space。 */
import { getView, useSpaceStore, getDetachApi, mainOpensBeside, setActiveSpace, useWorkspace, WINDOW_SPACE_ID } from '@lcl/engine'
import { resolveSpaceLanding, type LandingPage, type TanguPage } from '../spaceLanding'
// Tangu 界面(OrbitsView 的入口行)只经这一个宿主模块拿闸和跳转,不再直连 spaceLanding(tangu-boundary 接缝面)。
export { artificialHostAvailable, automationInTangu } from '../spaceLanding'
import { useAutomation, type AutomationSel } from '../stores/automationStore'
import { useCodeStudio } from '../stores/codeStudioStore'
import { openAgentsSpace } from './agentProfileNav'

/** 单例默认就地导航,会顶掉前台的对话标签。第一次开时显式新建,之后聚焦已有的那个(同 agentProfileNav.openProfile)。 */
function openInTangu(type: string, requested: TanguPage): void {
  // 锁在别的 Space 上的窗口切不过去:开到旧 Space 的窗口(它落在 Tangu 并打开这一页),不在本窗口里硬开
  if (WINDOW_SPACE_ID && WINDOW_SPACE_ID !== 'tangu') { void getDetachApi()?.openSpace?.(requested); return }
  setActiveSpace('tangu')
  const ws = useWorkspace.getState()
  if (!mainOpensBeside() && !ws.mainTabs.some((tab) => tab.type === type)) ws.openView(type, {}, 'main', { newTab: true })
  else ws.openView(type, {}, 'main')
}

export function openAutomationPage(): void {
  if (resolveSpaceLanding('automation').page) openInTangu('automation-detail', 'automation')
  else setActiveSpace('automation')
}

/** 带规则 id 的跳转:先把页开出来,再让自动化选中那一条(左栏跟着下钻)。 */
export function openAutomationRule(id: string): void {
  openAutomationPage()
  void useAutomation.getState().openRule(id)
}

export function openAutomationSelection(sel: AutomationSel): void {
  openAutomationPage()
  useAutomation.getState().setSel(sel)
}

export function openCreationsPage(): void {
  if (resolveSpaceLanding('artificial').page) openInTangu('artificial', 'artificial')
  else setActiveSpace('artificial')
}

export function openLandingPage(page: LandingPage): void {
  if (page !== 'public' && page !== 'forsion-todo') return openTanguPage(page)
  const id = resolveSpaceLanding(page).id
  const type = page === 'public' ? 'public-view' : 'todo-list'
  if (!useSpaceStore.getState().spaces.some(s => s.id === id) || !getView(type)) return
  setActiveSpace(id)
  const ws = useWorkspace.getState()
  const params = page === 'public' ? {} : { filter: 'all', legacyTasks: true }
  const existing = ws.mainTabs.find(tab => tab.type === type &&
    (page === 'public' || ws.leafById(tab.id)?.params.legacyTasks === true))
  if (existing) ws.activateLeaf(existing.id)
  else ws.openView(type, params, 'main', { newTab: true })
}

export function openTanguPage(page: TanguPage): void {
  if (page === 'agents') openAgentsSpace()
  else if (page === 'automation') openAutomationPage()
  else if (page === 'coding') openInTangu('code-studio', 'coding')
  else if (page === 'image-studio') openInTangu('image-studio', 'image-studio')
  else openCreationsPage()
}

export function openCodeProject(path: string, name: string): void {
  if (!resolveSpaceLanding('coding').page) {
    setActiveSpace('coding')
    requestAnimationFrame(() => useCodeStudio.getState().openProject(path, name))
    return
  }
  if (WINDOW_SPACE_ID && WINDOW_SPACE_ID !== 'tangu') {
    // Only pass registry identities to another renderer, never a filesystem path.
    const host = window.tangu
    if (!host?.productsList || !host.requestMainAction) { void studioUnavailable(); return }
    void host.productsList().then(rows => {
      const product = rows.find(p => p.root === path)
      if (!product) throw Error()
      host.requestMainAction?.('open-studio-item', 'code:' + product.id)
    }).catch(studioUnavailable)
    return
  }
  openTanguPage('coding')
  // Defer session binding until the studio tab owns focus.
  useCodeStudio.getState().openProject(path, name, true)
}

async function studioUnavailable(): Promise<void> {
  const { useApp } = await import('../stores/appStore')
  const app = useApp.getState()
  app.toast(app.tr('artificial.product.failed'), true)
}

export async function openStudioItem(payload: string): Promise<void> {
  try {
    if (payload.startsWith('code:') && resolveSpaceLanding('coding').page && window.tangu?.productsList) {
      const product = (await window.tangu.productsList()).find(p => p.id === payload.slice(5))
      if (product) return openCodeProject(product.root, product.name)
    }
    if (payload.startsWith('image:') && resolveSpaceLanding('image-studio').page) {
      const { useImageStudio } = await import('../stores/imageStudioStore')
      const id = payload.slice(6)
      if (await useImageStudio.getState().refresh() && Object.hasOwn(useImageStudio.getState().boards, id)) {
        useImageStudio.getState().open(id)
        return openTanguPage('image-studio')
      }
    }
  } catch { /* The destination may no longer have this project. */ }
  await studioUnavailable()
}
