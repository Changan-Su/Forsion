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
import { createViewLayout } from './viewLayout'
import { navSpaceSwitching, recordNav, useNav } from './navStore'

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

describe('View layout notifications', () => {
  it.each(['snapshot', 'subscription'])('measures only from the first %s and follows visibility and layout phase', async first => {
    const viewport = document.createElement('div')
    viewport.className = 'wb-workspace-viewport'
    const overlay = viewport.appendChild(document.createElement('div'))
    overlay.className = 'dv-render-overlay'
    const el = overlay.appendChild(document.createElement('div'))
    const width = vi.spyOn(el, 'clientWidth', 'get').mockReturnValue(510)
    const resize = vi.spyOn(ResizeObserver.prototype, 'observe')
    const layout = createViewLayout()
    const detach = layout.attach(el)
    overlay.dataset.lclVisible = 'true'
    await frames(2)
    expect(width).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
    const onChange = vi.fn()
    if (first === 'snapshot') expect(layout.getSnapshot()).toMatchObject({ width: 510, visible: true, compact: false })
    const off = layout.subscribe(onChange)
    expect(onChange).toHaveBeenCalledExactlyOnceWith(layout.getSnapshot())
    expect(layout.getSnapshot()).toMatchObject({ width: 510, visible: true, compact: false })
    expect(resize).toHaveBeenCalledOnce()
    width.mockReturnValue(390)
    overlay.dataset.lclVisible = 'false'
    viewport.dataset.layoutPhase = 'transition'
    await frames(2)
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ width: 390, visible: false, compact: true, phase: 'transition' }))
    off()
    onChange.mockClear()
    viewport.dataset.layoutPhase = 'settled'
    await frames(2)
    expect(layout.getSnapshot().phase).toBe('settled')
    expect(onChange).not.toHaveBeenCalled()
    detach()
    width.mockClear()
    overlay.dataset.lclVisible = 'true'
    await frames(2)
    expect(width).not.toHaveBeenCalled()
  })

  it('drops unused hosts and delivers the first measurement to early subscribers', () => {
    const el = document.createElement('div')
    const width = vi.spyOn(el, 'clientWidth', 'get').mockReturnValue(630)
    const layout = createViewLayout()
    layout.attach(el)()
    const onChange = vi.fn()
    layout.subscribe(onChange)
    expect(width).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledExactlyOnceWith(layout.getSnapshot())
    const detach = layout.attach(el)
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ width: 630 }))
    detach()
  })
})

describe('WorkspaceHost 接线', () => {
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => root?.unmount()); root = undefined
    for (const id of ['one', 'two']) { unregisterSpace(id); unregisterView(`${id}-view`) }
    useWorkspace.setState({ api: null }); localStorage.clear(); vi.unstubAllGlobals()
  })

  it('renders stable tabs once and keeps titles changed before or after subscription', async () => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const icon = vi.fn(() => null)
    function Rename({ rename }: { rename: () => void }) {
      React.useLayoutEffect(rename, [])
      return null
    }
    registerView({ type: 'one-view', displayName: 'One', TabIcon: icon, factory: () => null })
    registerView({ type: 'two-view', displayName: 'Two', factory: ({ leaf }) => createElement(Rename, { rename: () => leaf.setTitle('Early') }) })
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const buildDefault = () => {
      const ws = useWorkspace.getState()
      ws.openView('one-view', {}, 'main')
      ws.openView('two-view', {}, 'main', { newTab: true })
    }
    await act(async () => root!.render(createElement(WorkspaceHost, { dark: false, soft: false, buildDefault })))
    const names = () => Array.from(host.querySelectorAll('.wb-tab-name'), el => el.textContent)
    expect(names()).toEqual(['One', 'Early'])
    const ws = useWorkspace.getState()
    const lookup = vi.spyOn(ws.api!, 'getPanel')
    await act(async () => useWorkspace.setState({}))
    expect(lookup).not.toHaveBeenCalled()
    expect(icon).toHaveBeenCalledTimes(1)
    await act(async () => ws.api!.panels[0].api.setTitle('Late'))
    expect(names()).toEqual(['Late', 'Early'])
    const closable = () => host.querySelectorAll('[data-view-type="one-view"] .wb-tab-close').length
    await act(async () => ws.setPinned({ main: [{ type: 'one-view', params: {} }] }))
    expect(closable()).toBe(0)
    await act(async () => { ws.openView('one-view', {}, 'main', { newTab: true }) })
    expect(closable()).toBe(2)
    await act(async () => ws.closeLeaf(ws.api!.activePanel!.id))
    expect(closable()).toBe(0)
    await act(async () => ws.setPinned(undefined))
    expect(closable()).toBe(1)
  })

  async function mountSpaces() {
    vi.stubGlobal('React', React) // 这里的 tsx 按经典 JSX 转译,要全局 React
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    for (const id of ['one', 'two']) {
      registerView({ type: `${id}-view`, displayName: id, factory: () => null })
      registerSpace({ id, name: id, sidebarDefaults: { left: [], right: [] }, build: () => { useWorkspace.getState().openView(`${id}-view`, {}, 'main') } })
    }
    setActiveSpaceCold('one')
    useWorkspace.getState().setSideProfile('one', {})
    const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    await act(async () => { root!.render(createElement(WorkspaceHost, { dark: false, soft: false, buildDefault: () => getActiveSpace()?.build() })) })
    return host
  }

  it('restores saved tabs without republishing the outgoing layout or seeding navigation twice', async () => {
    await mountSpaces()
    const leaf = useWorkspace.getState().mainTabs[0].id
    const open = (path: string) => { useWorkspace.getState().navigateLeaf(leaf, 'one-view', { path }) }
    const checkHistory = (idx: number, ...paths: string[]) => {
      const stack = useNav.getState().stacks[leaf]
      expect(stack?.entries.map(entry => entry.key)).toEqual(paths.map(path => `file:one-view:${path}`))
      expect(stack?.idx).toBe(idx)
      expect(useWorkspace.getState().leafById(leaf)?.params.path).toBe(paths[idx])
    }
    // 先保存没有历史的布局，首条记录只能来自恢复后的标签通知。
    await act(async () => open('a.md'))
    await act(async () => setActiveSpace('two'))
    await act(async () => useWorkspace.getState().setPinned({ main: [{ type: 'two-view', params: {} }] }))
    const updates: string[] = []
    const off = useWorkspace.subscribe((state, prev) => {
      if (state.mainTabs === prev.mainTabs || getActiveSpace()?.id !== 'one') return
      if (navSpaceSwitching()) {
        if (state.mainTabs.some(t => t.type === 'two-view')) updates.push('outgoing')
        if (!state.mainTabs.length && state.api?.getPanel(leaf)) updates.push('empty')
      }
      // 与 bootstrapEngine 的文件视图订阅一致，只给新增或身份、标题改变的标签记账。
      const tab = state.mainTabs.find(t => t.id === leaf)
      const old = prev.mainTabs.find(t => t.id === leaf)
      if (!tab || (old && old.type === tab.type && old.sig === tab.sig && old.title === tab.title)) return
      const path = state.leafById(leaf)?.params.path
      if (typeof path !== 'string') return
      if (!navSpaceSwitching() && !prev.mainTabs.length) updates.push(path)
      recordNav(leaf, `file:${tab.type}:${path}`, () => open(path), tab.title)
    })
    try {
      await act(async () => setActiveSpace('one'))
      checkHistory(0, 'a.md')
      expect(updates).toEqual(['a.md'])
      await act(async () => open('b.md'))
      checkHistory(1, 'a.md', 'b.md')
      await act(async () => useNav.getState().back(leaf))
      checkHistory(0, 'a.md', 'b.md')
      await act(async () => setActiveSpace('two'))
      await act(async () => setActiveSpace('one'))
      checkHistory(0, 'a.md', 'b.md')
      expect(updates).toEqual(['a.md', 'a.md'])
      await act(async () => useNav.getState().forward(leaf))
      checkHistory(1, 'a.md', 'b.md')
    } finally { off(); await act(async () => useNav.getState().reset()) }
  })

  it('切 Space 用的是同一个 api,缓存已是 WeakMap,换下来的分组脱离文档、新分组记进缓存', async () => {
    const host = await mountSpaces()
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
