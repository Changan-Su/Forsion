import { lazy, Suspense } from 'react'
import { FolderOpen, Share2 } from 'lucide-react'
import { Rocket, Workflow, ListTree } from 'lucide-react'
import { registerView } from '@lcl/engine'
import { useApp } from '../stores/appStore'
import { PublicView } from '../views/PublicView'
import { AutomationListView } from '../views/automation/AutomationListView'
import { AutomationDetailView } from '../views/automation/AutomationDetailView'
import { AutomationRunsView } from '../views/automation/AutomationRunsView'
import { AUTOMATION_WORKSPACE_MODE, registerAutomationListSource } from '../views/automation/automationListSource'
import { hasNativeFeature } from './runtime'
import { useAutomation } from '../stores/automationStore'
const WorkFiles = lazy(() => import('../views/WorkFiles').then(m => ({ default: m.WorkFiles })))
const app = () => useApp.getState()

export function registerOperationsViews(): void {
  if (hasNativeFeature('amadeus')) {
    if (hasNativeFeature('tangu')) registerView({ type: 'library-work', kind: 'page', displayName: () => app().tr('library.work'), icon: FolderOpen, factory: props => <Suspense fallback={null}><WorkFiles {...props}/></Suspense>, singleton: true })
    if (hasNativeFeature('public')) registerView({ type: 'library-shared', kind: 'page', displayName: () => app().tr('library.share'), icon: Share2, factory: props => <PublicView {...props} library/>, singleton: true })
  }
  // Public Space:管理已发布网站(Forsion Connect)+ 已公开发布/协作共享的笔记。档案点名 public 时注册;
  // 入口(Space 图标)在 spaces.tsx 按 connectPublish || amadeusCollab 门控 —— 视图注册本身不看桥,已有布局 / 深链还原时视图要在。
  if (hasNativeFeature('public')) registerView({ type: 'public-view', kind: 'page', displayName: () => app().tr('view.publicHub'), icon: Rocket, factory: (props) => <PublicView {...props} />, singleton: true })
  // Automation 主区接原生工作区数据源；旧列表/运行 View ID 保留给用户已有布局;仅档案点名 automation 时注册。
  if (hasNativeFeature('automation')) {
    registerAutomationListSource()
    registerView({ type: 'automation-list', kind: 'collection', embeddable: true, displayName: () => app().tr('view.automationList'), icon: Workflow, factory: (props) => <AutomationListView {...props} />, singleton: true })
    // 并进 Tangu 后这一页能关(原来是独立 Space 的固定 View):画布有没保存的修改时关标签先问(同离开画布那道闸)。
    registerView({ type: 'automation-detail', kind: 'page', workspaceSource: AUTOMATION_WORKSPACE_MODE, closeGuard: () => useAutomation.getState().leaveGuard?.() !== false, displayName: () => app().tr('view.automationDetail'), icon: Workflow, factory: (props) => <AutomationDetailView {...props} />, singleton: true })
    registerView({ type: 'automation-runs', kind: 'aux', displayName: () => app().tr('view.automationRuns'), icon: ListTree, factory: () => <AutomationRunsView />, singleton: true })
  }
}
