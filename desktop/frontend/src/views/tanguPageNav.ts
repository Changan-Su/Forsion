/** 自动化 / 造物并入 Tangu(12-12):各处跳转都走这里,进 Tangu 在主区开对应的页。
 *  闸不通(这台装的 Unit 没有 Tangu、只有自动化)时退回原来的独立 Space。 */
import { mainOpensBeside, setActiveSpace, useWorkspace } from '@lcl/engine'
import { resolveSpaceLanding, type TanguPage } from '../spaceLanding'
// Tangu 界面(OrbitsView 的入口行)只经这一个宿主模块拿闸和跳转,不再直连 spaceLanding(tangu-boundary 接缝面)。
export { artificialHostAvailable, automationInTangu } from '../spaceLanding'
import { useAutomation, type AutomationSel } from '../stores/automationStore'
import { openAgentsSpace } from './agentProfileNav'

/** 单例默认就地导航,会顶掉前台的对话标签。第一次开时显式新建,之后聚焦已有的那个(同 agentProfileNav.openProfile)。 */
function openInTangu(type: string): void {
  setActiveSpace('tangu')
  const ws = useWorkspace.getState()
  if (!mainOpensBeside() && !ws.mainTabs.some((tab) => tab.type === type)) ws.openView(type, {}, 'main', { newTab: true })
  else ws.openView(type, {}, 'main')
}

export function openAutomationPage(): void {
  if (resolveSpaceLanding('automation').page) openInTangu('automation-detail')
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
  if (resolveSpaceLanding('artificial').page) openInTangu('artificial')
  else setActiveSpace('artificial')
}

export function openTanguPage(page: TanguPage): void {
  if (page === 'agents') openAgentsSpace()
  else if (page === 'automation') openAutomationPage()
  else openCreationsPage()
}
