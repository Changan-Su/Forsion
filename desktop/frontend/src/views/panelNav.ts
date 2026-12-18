import { createContext, useContext } from 'react'
import type { MainAction } from '../../../shared/floatingPanel'

/** 资料浮动面板(agent-peek)里「跳去别处」的统一出口,做法同设置面板的 viaMain(SettingsModal):
 *  - 桌面:面板是卫星窗,openAgentProfile / setActiveSpace 只会改它自己的 workspace(还会写共享的 active-space 键),
 *    所以请主窗代办(requestMainAction 白名单里的动作);主窗没有对应动作的去处在面板里不出。
 *  - 网页:面板是页内浮层,和工作台同一个 workspace,直接跳。
 *  两种都在跳完后关面板。不在面板里(Agents 整页、右栏、设置)没有 Provider,照旧就地跳。 */
export interface NavOut { action: MainAction; payload?: string }
export interface PanelNav {
  close(): void
  /** 面板里改了名:面板换成新 slug,不去动主窗。 */
  retarget(slug: string): void
}

const PanelNavContext = createContext<PanelNav | null>(null)
export const PanelNavProvider = PanelNavContext.Provider

const satelliteWindow = (): boolean => !!window.tangu?.requestMainAction

export function useNavOut(): {
  inPanel: boolean
  /** 这个去处在当前位置到得了吗:卫星窗里只认主窗有对应动作的。 */
  can: (main?: NavOut) => boolean
  go: (here: () => void, main?: NavOut) => void
  retarget?: (slug: string) => void
} {
  const panel = useContext(PanelNavContext)
  if (!panel) return { inPanel: false, can: () => true, go: (here) => here() }
  return {
    inPanel: true,
    can: (main) => !satelliteWindow() || !!main,
    go: (here, main) => {
      if (satelliteWindow()) {
        if (!main) return
        window.tangu!.requestMainAction!(main.action, main.payload)
      } else here()
      panel.close()
    },
    retarget: panel.retarget,
  }
}
