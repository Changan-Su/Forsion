import { create } from 'zustand'

/** held = 组织的 Unit 启动时在等商业版的 Space:工作区先不挂(Root 画骨架),免得先摆出主页再换掉。见 userSpaces.holdForBusiness。 */
export const useStartupHold = create<{ held: boolean }>(() => ({ held: false }))

/** 切 Space、开视图的外来动作(系统通知、别的窗口发来的)走这里:等着的时候工作区还没挂,落不下去,挂上再做。平时当场做。 */
export function afterStartupHold(run: () => void): void {
  if (!useStartupHold.getState().held) return run()
  void import('./deepLinkInstall').then((m) => m.whenWorkspaceReady()).then(run)
}
