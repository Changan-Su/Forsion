/**
 * `ctx.base.view(id)` 界面锚点与 `ctx.base.style`(方案 4.2 第二圈)。第 4 步实现(草稿 PR #1034 的 viewAnchors.ts 在那一步转正);
 * 第 1 步只定形状与调用点。
 *
 * 宿主替拓展做四件事:圈在原插件的视图里;原插件重画后重新挂上,同一个锚点只挂一次;回调出错记到拓展头上;停用时摘干净。
 * 「没对上」按**打开次数**算(连着 3 次打开都没见到被指的那一块,12-05 定),指到多处只挂第一处,能听不能拦。
 *
 * 调用点(host.ts 经开关转到这里):`pluginViews.tsx` 里插件视图要画之前(`viewMounted`,返回卸下时调的函数)。
 * 第 1 期只认原插件自己的视图;宿主不给整个窗口级的锚点。
 */
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPresence } from './types'

export type AddonAnchorPosition = 'start' | 'end' | 'before' | 'after'

export interface AddonViewAnchor {
  /** 在 `selector`(`:scope` = 视图根)指到的那一块旁边放 `el`。宿主给它包一层带记号的容器;原插件重画后放回去。 */
  insert(selector: string, el: Element, opts: { id: string; position?: AddonAnchorPosition; optional?: boolean }): () => void
  /** 听 `selector` 那一块的事件(视图根上捕获阶段委托;只听不拦)。 */
  on(selector: string, event: string, listener: (e: Event, match: Element) => void, opts?: { id?: string; optional?: boolean }): () => void
  /** 读那一块此刻显示的字(拓展自己加进去的不算);没有 → null。 */
  text(selector: string): string | null
}

export interface AddonViewMembers {
  /** 原插件登记的视图 `viewId`(它自己的短名)上的锚点。视图没开着时登记照样成立,开了就挂。 */
  view(viewId: string): AddonViewAnchor
  /** 加一段圈在原插件视图里的样式(不许引外部资源)。返回撤销函数。 */
  style(css: string): () => void
}

export function createViewMembers(_env: AddonFacadeEnv): AddonViewMembers {
  return {
    view: () => { throw new AddonNotImplementedError('view') },
    style: () => { throw new AddonNotImplementedError('style') },
  }
}

const NOOP = (): void => {}

/** 插件视图要画之前那一处:把挂在这个视图上的锚点接上;返回视图卸下时调的函数(第 4 步实现)。现在什么都不做。 */
export function viewMounted(_pluginId: string, _viewId: string, _root: HTMLElement): () => void {
  return NOOP
}

/** 「锚点还在不在」:要等视图真的画出来才知道,这一刻判不了(第 4 步按打开次数记)。 */
export function checkViewTarget(_hook: AddonHookRecord): AddonPresence {
  return 'unknown'
}
