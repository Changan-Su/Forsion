import { activeMainPanel, useWorkspace } from '@lcl/engine'

/** 当前活动主 leaf 的视图类型(订阅 mainTabs 驱动重算;焦点在侧栏时 activeMainPanel 有组内回退)。
 *  WorkspaceView 的档位和 Tangu 左栏「造物」行的选中态都读它。 */
export function useActiveMainType(includeSingleColumn = false): string | null {
  const tabs = useWorkspace((s) => s.mainTabs)
  const api = useWorkspace.getState().api
  if (!api) return includeSingleColumn ? tabs.find((tab) => tab.active)?.type ?? null : null
  const am = activeMainPanel(api)
  return am ? (((am.params ?? {}) as { __type?: string }).__type ?? null) : null
}
