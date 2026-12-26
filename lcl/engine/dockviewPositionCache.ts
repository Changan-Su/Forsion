import type { DockviewApi } from 'dockview-react'

type PositionCache = { cache?: unknown }
type DockviewInternals = { component?: { overlayRenderContainer?: { positionCache?: PositionCache } } }

/** swapped = 换过了;already-weak = 依赖自己就是 WeakMap;missing = 路径变了或拿不到。 */
export type PositionCacheRelease = 'swapped' | 'already-weak' | 'missing'

/**
 * 让 dockview 的位置缓存不再留住旧面板。
 *
 * dockview 7.0.2 的 PositionCache 用普通 Map 按元素记位置,只写不删。切 Space 在同一个 dockview 里重建布局,
 * 旧分组的元素被这个 Map 一直连着,整块面板和上面的事件监听都放不掉,切得越多占得越多。
 * 缓存是私有字段,没有公开的清理入口,只能从 api 往里找;它只用 get / set,键都是元素,换成 WeakMap 行为不变。
 *
 * dockview 8.11.1 已经自己用 WeakMap。升到那一版或更新,就删掉这个文件、它的测试和 WorkspaceHost.onReady 里的调用。
 * 弹出窗口组(addPopoutGroup)各有一份自己的缓存,这里没管:仓里没用到它,要用时一并处理。
 */
export function releaseDockviewPositionCache(api: DockviewApi): PositionCacheRelease {
  try {
    const positions = (api as unknown as DockviewInternals).component?.overlayRenderContainer?.positionCache
    if (positions?.cache instanceof WeakMap) return 'already-weak'
    if (!positions || !(positions.cache instanceof Map)) return 'missing'
    positions.cache = new WeakMap(positions.cache as Map<Element, unknown>)
    return 'swapped'
  } catch {
    return 'missing' // 只是省内存,不能挡住布局打开
  }
}
