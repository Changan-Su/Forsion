import type { DockviewApi } from 'dockview-react'

type PositionCache = { cache?: unknown }
type DockviewInternals = { component?: { overlayRenderContainer?: { positionCache?: PositionCache } } }

/** swapped = 换过了;already-weak = 依赖自己就是 WeakMap;
 *  missing = 没换成:路径不在、cache 不是 Map,或读字段、搬条目、写回时抛错。缓存留在原样,布局照常打开。 */
export type PositionCacheRelease = 'swapped' | 'already-weak' | 'missing'

/**
 * 把主容器的位置缓存换成 WeakMap,不让它留住已移除的分组内容元素。要在 setApi 和恢复布局之前调用,这时缓存还是空的。
 *
 * dockview 7.0.2 的 PositionCache 用普通 Map 按元素记位置,只写不删。切 Space 在同一个 dockview 里重建布局,
 * 换下来的分组内容元素(.dv-content-container)一直在这个 Map 里,越切越多,页面的事件监听数也跟着涨。
 * 缓存是私有字段,没有公开的清理入口,只能从 api 往里找;它只用 get / set,键都是元素,换成 WeakMap 读写结果不变。
 *
 * 弹出窗口组各有一份自己的缓存,这里不管。仓里没有调用 addPopoutGroup,但 fromJSON 能恢复带 popoutGroups 的布局:
 * 布局里一旦会出现它,就要一并处理。
 *
 * dockview 8.11.1 已经自己用 WeakMap。各端都升到那一版或更新后,删掉这个文件、它的测试和 WorkspaceHost.onReady 里的调用。
 */
export function releaseDockviewPositionCache(api: DockviewApi): PositionCacheRelease {
  try {
    const positions = (api as unknown as DockviewInternals).component?.overlayRenderContainer?.positionCache
    if (positions?.cache instanceof WeakMap) return 'already-weak'
    if (!positions || !(positions.cache instanceof Map)) return 'missing'
    positions.cache = new WeakMap(positions.cache as Map<Element, unknown>)
    return 'swapped'
  } catch {
    return 'missing' // 只影响内存,不能挡住布局打开
  }
}
