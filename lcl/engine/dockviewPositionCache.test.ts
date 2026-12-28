// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createDockview, type DockviewApi } from 'dockview-react'
import { releaseDockviewPositionCache } from './dockviewPositionCache'
import { useWorkspace } from './dockviewStore'
import { getActiveSpace, registerSpace, setActiveSpace, setActiveSpaceCold, unregisterSpace } from './spaceRegistry'
import { registerView, unregisterView } from './viewRegistry'
import { WorkspaceHost } from './WorkspaceHost'

const REMOVE = [
  'dockview 的位置缓存和 7.0.2 不一样了(多半是升级)。先核对 desktop、web、mobile 各自装的版本,再看它怎么存:',
  '· 自己已经不留住移除的元素(如 8.11.1 的 WeakMap),且各端都是这样 → 删掉 lcl/engine/dockviewPositionCache.ts、本测试、critical-contracts.cjs 里的登记和 WorkspaceHost.onReady 里的调用。',
  '· 字段挪了位置、仍是只写不删的 Map → dockviewPositionCache.ts 里的路径和本测试的 overlaysOf / positionsOf 都要改,否则切 Space 会重新留住旧分组。',
].join('\n')

type Cache = { cache: unknown; getPosition(el: Element): { left: number; top: number; width: number; height: number }; invalidate(): void }
let api: DockviewApi | undefined
const mount = (): DockviewApi => {
  const canvas = document.createElement('div'); document.body.append(canvas)
  api = createDockview(canvas, { defaultRenderer: 'always', disableAutoResizing: true, createComponent: () => ({ element: document.createElement('div'), init() {} }) })
  api.layout(1500, 800)
  return api
}
type Overlays = { positionCache?: Cache; updateAllPositions(): void }
const overlaysOf = (a: DockviewApi): Overlays | undefined => (a as unknown as { component?: { overlayRenderContainer?: Overlays } }).component?.overlayRenderContainer
const positionsOf = (a: DockviewApi): Cache | undefined => overlaysOf(a)?.positionCache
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

  it('换完位置读取仍正确:同一帧内作废前读旧值、作废后立即重量', () => {
    const a = mount(), positions = positionsOf(a)!, el = document.createElement('div')
    expect(releaseDockviewPositionCache(a), REMOVE).toBe('swapped')
    box(el, { left: 10, top: 20, width: 300, height: 200 })
    expect(positions.getPosition(el)).toMatchObject({ left: 10, top: 20, width: 300, height: 200 })
    box(el, { left: 50, top: 60, width: 700, height: 400 })
    expect(positions.getPosition(el)).toMatchObject({ left: 10, top: 20, width: 300, height: 200 })
    positions.invalidate()
    expect(positions.getPosition(el)).toMatchObject({ left: 50, top: 60, width: 700, height: 400 })
  })

  it('换完面板覆盖层照新矩形摆', async () => {
    const a = mount()
    expect(releaseDockviewPositionCache(a), REMOVE).toBe('swapped')
    const panel = a.addPanel({ id: 'a', component: 'probe' })
    const content = panel.group.element.querySelector('.dv-content-container')!
    const overlay = (panel.view.content.element.closest('.dv-render-overlay') as HTMLElement)
    const placed = (): string[] => [overlay.style.left, overlay.style.top, overlay.style.width, overlay.style.height]
    box(content, { left: 40, top: 32, width: 900, height: 700 }); overlaysOf(a)!.updateAllPositions(); await frames(2)
    expect(placed()).toEqual(['40px', '32px', '900px', '700px'])
    box(content, { left: 240, top: 32, width: 640, height: 500 }); overlaysOf(a)!.updateAllPositions(); await frames(2)
    expect(placed()).toEqual(['240px', '32px', '640px', '500px'])
  })

  it('路径不存在、读字段抛错时什么都不做,不抛', () => {
    const fake = (v: unknown): DockviewApi => v as DockviewApi
    expect(releaseDockviewPositionCache(fake({}))).toBe('missing')
    expect(releaseDockviewPositionCache(fake({ component: { overlayRenderContainer: { positionCache: { cache: {} } } } }))).toBe('missing')
    expect(releaseDockviewPositionCache(fake({ get component() { throw new Error('gone') } }))).toBe('missing')
  })
})

describe('WorkspaceHost 接线', () => {
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => root?.unmount()); root = undefined
    for (const id of ['one', 'two']) { unregisterSpace(id); unregisterView(`${id}-view`) }
    useWorkspace.setState({ api: null }); localStorage.clear(); vi.unstubAllGlobals()
  })

  it('切 Space 用的是同一个 api,缓存已是 WeakMap,换下来的分组脱离文档、新分组记进缓存', async () => {
    vi.stubGlobal('React', React) // 这里的 tsx 按经典 JSX 转译,要全局 React
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    for (const id of ['one', 'two']) {
      registerView({ type: `${id}-view`, displayName: id, factory: () => null })
      registerSpace({ id, name: id, sidebarDefaults: { left: [], right: [] }, build: () => { useWorkspace.getState().openView(`${id}-view`, {}, 'main') } })
    }
    setActiveSpaceCold('one')
    const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => { root!.render(createElement(WorkspaceHost, { dark: false, soft: false, buildDefault: () => getActiveSpace()?.build() })) })
    const live = useWorkspace.getState().api!
    const contents = (): Element[] => [...host.querySelectorAll('.dv-content-container')]
    const types = (): unknown[] => live.panels.map((p) => (p.params as { __type?: string }).__type)
    expect(types()).toEqual(['one-view'])
    // 第一次进 two 走默认重建,回 one 走命名布局恢复
    for (const id of ['two', 'one']) {
      const old = contents()
      expect(old.length).toBeGreaterThan(0)
      await act(async () => { setActiveSpace(id); await frames(3) })
      expect(types()).toEqual([`${id}-view`])
      expect(useWorkspace.getState().api).toBe(live)
      expect(old.filter((el) => el.isConnected)).toEqual([])
      const cache = positionsOf(live)?.cache
      expect(cache, 'WorkspaceHost.onReady 没有换掉位置缓存:先看那行 releaseDockviewPositionCache(e.api) 还在不在;上面的用例也红,就照它们的提示处理。').toBeInstanceOf(WeakMap)
      expect(contents().some((el) => (cache as WeakMap<Element, unknown>).has(el))).toBe(true)
    }
  })
})
