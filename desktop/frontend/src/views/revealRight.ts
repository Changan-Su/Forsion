import { useWorkspace } from '@lcl/engine'

/** 展开右栏并激活其中一个视图。收起的动画没走完时(约 200 毫秒)`rightVisible` 已经是 false、面板却还在,这时开合会被当成再收一次,
 *  所以等它收完。收起时那个视图存在别处,要先展开、恢复那一份再激活,直接 openView 会另开一份。 */
export function revealRightView(type: string, retries = 5): void {
  const ws = useWorkspace.getState()
  const closing = !ws.rightVisible && !!ws.api?.panels.some((p) => p.params?.__loc === 'right')
  if (closing && retries > 0) { setTimeout(() => revealRightView(type, retries - 1), 120); return }
  if (!ws.rightVisible) ws.toggleSidebar('right')
  useWorkspace.getState().openView(type, {}, 'right')
}
