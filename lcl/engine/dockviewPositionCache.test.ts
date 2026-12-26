// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDockview, type DockviewApi } from 'dockview-core'
import { releaseDockviewPositionCache } from './dockviewPositionCache'

const REMOVE = 'dockview 的位置缓存变了(多半是升级)。它自己已是 WeakMap 时,删掉 lcl/engine/dockviewPositionCache.ts、本测试和 WorkspaceHost.onReady 里的调用;只是字段挪了位置且仍是 Map 时,改 dockviewPositionCache.ts 里的路径,否则切 Space 会重新留住旧面板。'

type Cache = { cache: unknown; getPosition(el: Element): { left: number; top: number; width: number; height: number }; invalidate(): void }
let api: DockviewApi | undefined
const mount = (): DockviewApi => {
  const canvas = document.createElement('div'); document.body.append(canvas)
  api = createDockview(canvas, { defaultRenderer: 'always', disableAutoResizing: true, createComponent: () => ({ element: document.createElement('div'), init() {} }) })
  api.layout(1500, 800)
  return api
}
const positionsOf = (a: DockviewApi): Cache | undefined => (a as unknown as { component?: { overlayRenderContainer?: { positionCache?: Cache } } }).component?.overlayRenderContainer?.positionCache
const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) }
/** 给元素一个可改的矩形(happy-dom 不排版)。 */
const box = (el: Element, r: { left: number; top: number; width: number; height: number }): void => {
  el.getBoundingClientRect = () => ({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r }) as DOMRect
}

afterEach(() => { api?.dispose(); api = undefined; document.body.replaceChildren(); vi.restoreAllMocks() })

describe('releaseDockviewPositionCache', () => {
  it('装着的 dockview 仍需要这段:缓存在原来的路径上、仍是 Map', () => {
    expect(positionsOf(mount())?.cache, REMOVE).toBeInstanceOf(Map)
  })

  it('换成 WeakMap,已有条目带过去,第二次调用不再动它', () => {
    const a = mount(), positions = positionsOf(a)!, el = document.createElement('div')
    box(el, { left: 10, top: 20, width: 300, height: 200 })
    const before = positions.getPosition(el)
    expect(releaseDockviewPositionCache(a), REMOVE).toBe('swapped')
    expect(positions.cache).toBeInstanceOf(WeakMap)
    expect(positions.getPosition(el)).toBe(before) // 同一帧内读到的是带过来的那一条
    const cache = positions.cache
    expect(releaseDockviewPositionCache(a)).toBe('already-weak')
    expect(positions.cache).toBe(cache)
  })

  it('换完位置读取仍正确:作废后重新量,面板覆盖层照新矩形摆', async () => {
    const a = mount()
    releaseDockviewPositionCache(a)
    const panel = a.addPanel({ id: 'a', component: 'probe' })
    const content = panel.group.element.querySelector('.dv-content-container')!
    const overlay = (panel.view.content.element.closest('.dv-render-overlay') as HTMLElement)
    const placed = (): string[] => [overlay.style.left, overlay.style.top, overlay.style.width, overlay.style.height]
    const internals = (a as unknown as { component: { overlayRenderContainer: { updateAllPositions(): void } } }).component.overlayRenderContainer
    box(content, { left: 40, top: 32, width: 900, height: 700 }); internals.updateAllPositions(); await frames(2)
    expect(placed()).toEqual(['40px', '32px', '900px', '700px'])
    box(content, { left: 240, top: 32, width: 640, height: 500 }); internals.updateAllPositions(); await frames(2)
    expect(placed()).toEqual(['240px', '32px', '640px', '500px'])
  })

  it('路径不存在、读字段抛错时什么都不做,不抛', () => {
    const fake = (v: unknown): DockviewApi => v as DockviewApi
    expect(releaseDockviewPositionCache(fake({}))).toBe('missing')
    expect(releaseDockviewPositionCache(fake({ component: { overlayRenderContainer: { positionCache: { cache: {} } } } }))).toBe('missing')
    expect(releaseDockviewPositionCache(fake({ get component() { throw new Error('gone') } }))).toBe('missing')
  })
})
