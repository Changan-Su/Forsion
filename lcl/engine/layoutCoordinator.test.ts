// @vitest-environment happy-dom
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDockview, type DockviewApi } from 'dockview-core'
import { LayoutCoordinator } from './layoutCoordinator'
import { useWorkspace, attachLayoutCoordinator, presentDockedExtension } from './dockviewStore'
import { loadLayout } from './layoutPersist'
import { registerView, unregisterView } from './viewRegistry'

let api: DockviewApi, c: LayoutCoordinator
const host = () => {
  const viewport = document.createElement('div'), canvas = document.createElement('div')
  viewport.append(canvas); document.body.append(viewport)
  let width = 1500
  Object.defineProperty(viewport, 'clientWidth', { get: () => width })
  Object.defineProperty(viewport, 'clientHeight', { value: 800 })
  api = createDockview(canvas, { defaultRenderer: 'always', disableAutoResizing: true, createComponent: () => ({ element: document.createElement('div'), init() {} }) })
  api.layout(1500, 800)
  useWorkspace.getState().setApi(api)
  useWorkspace.setState({ stash: { left: [], right: [], bottom: [] }, stashActive: { left: null, right: null, bottom: null }, sidebarDefaults: { left: [], right: [], bottom: [] }, pinned: {}, sideWidths: { left: 240, right: 260, bottom: 200 }, sideFree: { left: true, right: true } })
  for (const type of ['probe', 'other', 'third', 'sidebar-empty']) registerView({ type, displayName: type, factory: () => null })
  const a = api.addPanel({ id: 'a', component: 'probe', params: { __loc: 'main', __type: 'probe' } })
  const b = api.addPanel({ id: 'b', component: 'probe', params: { __loc: 'main', __type: 'probe' }, position: { referencePanel: 'a', direction: 'right' } })
  const l = api.addPanel({ id: 'l', component: 'probe', params: { __loc: 'left', __type: 'probe' }, position: { direction: 'left' } })
  c = attachLayoutCoordinator(api, viewport, canvas); c.initialize()
  return { a, b, l, viewport, resize: (w: number) => { width = w; c.refresh(false) } }
}
afterEach(() => { c?.dispose(); api?.dispose(); ['probe', 'other', 'third', 'sidebar-empty'].forEach(unregisterView); useWorkspace.setState({ api: null, sideProfileKey: null }); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe('LCL real Dockview coordination', () => {
  it('paperJoin: only the main overlay abutting the right pane joins, by right width / card inset (12-19 方案 B)', () => {
    host()
    const g = (loc: string) => ({ panels: [{ params: { __loc: loc } }] }) as never
    const ov = () => document.createElement('div')
    const [mainA, mainB, right, left] = [ov(), ov(), ov(), ov()]
    const slots = (rw: number, rightVisible = true) => [
      { overlay: left, group: g('left'), visible: true, bounds: { x: 0, y: 32, w: 240, h: 700 } },
      { overlay: mainA, group: g('main'), visible: true, bounds: { x: 240, y: 32, w: 500, h: 700 } },
      { overlay: mainB, group: g('main'), visible: true, bounds: { x: 740, y: 32, w: 1500 - 740 - rw, h: 700 } },
      { overlay: right, group: g('right'), visible: rightVisible, bounds: rightVisible ? { x: 1500 - rw, y: 32, w: rw, h: 700 } : undefined },
    ]
    const join = (rw: number, vis = true) => (c as unknown as { paperJoin(s: unknown): Map<HTMLElement, number> }).paperJoin(slots(rw, vis))
    expect([...join(300)]).toEqual([[mainB, 1]]) // 分屏只有最右那格接;左栏、右栏自己不写
    expect(join(4).get(mainB)).toBe(0.5) // 补间途中:右栏 4px 宽 = 内缩 8 的一半
    expect(join(0).size).toBe(0)
    expect(join(300, false).size).toBe(0) // 右栏收着 = 原样
    // 右栏只剩「侧栏是空的」占位:不接(12-19 实机:空右栏的纸盖到顶栏)
    const placeholder = { panels: [{ params: { __loc: 'right', __type: 'sidebar-empty' } }] } as never
    const withEmpty = slots(300).map(s => s.overlay === right ? { ...s, group: placeholder } : s)
    expect((c as unknown as { paperJoin(s: unknown): Map<HTMLElement, number> }).paperJoin(withEmpty).size).toBe(0)
  })
  it('sizes the actual native groups and scroll canvas without shrinking Views below their minima', () => {
    const { a, b, l, resize } = host()
    expect(l.group.api.width).toBeCloseTo(240, 0)
    expect(a.group.api.width + b.group.api.width).toBeCloseTo(1260, 0)
    const ratios = c.exportRatios()
    resize(700)
    expect(a.group.api.width).toBeGreaterThanOrEqual(320)
    expect(b.group.api.width).toBeGreaterThanOrEqual(320)
    expect(api.width).toBeCloseTo(880, 0)
    expect(c.exportRatios()).toEqual(ratios)
    resize(1500)
    expect(a.group.api.width + b.group.api.width).toBeCloseTo(1260, 0)
  })
  it('parks/reveals the same live side panel and reverses intent before completion', () => {
    const { l } = host()
    const panel = api.getPanel('l')
    useWorkspace.getState().toggleSidebar('left'); c.refresh(false)
    expect(l.group.api.isVisible).toBe(false)
    expect(api.getPanel('l')).toBe(panel)
    useWorkspace.getState().toggleSidebar('left'); c.refresh(false)
    expect(l.group.api.isVisible).toBe(true)
    expect(l.group.api.width).toBeCloseTo(240, 0)
    useWorkspace.getState().toggleSidebar('left')
    useWorkspace.getState().toggleSidebar('left'); c.refresh(false)
    expect(c.visible('left')).toBe(true)
    expect(api.getPanel('l')).toBe(panel)
  })
  it('routes new tabs to explicit origin, then focused main; invalid targets fall back safely', () => {
    const { a, b, l } = host()
    a.api.setActive()
    const opened = useWorkspace.getState().openView('probe', {}, 'main', { newTab: true, groupId: b.group.id })!
    expect(api.getPanel(opened.id)!.group).toBe(b.group)
    b.api.setActive(); useWorkspace.getState().refreshTabs(); l.api.setActive()
    const fallback = useWorkspace.getState().openView('probe', {}, 'main', { newTab: true, groupId: 'gone' })!
    expect(api.getPanel(fallback.id)!.group).toBe(b.group)
  })
  it('restores parked panels and unconstrained preferences from a saved layout', () => {
    const { resize } = host()
    const ws = useWorkspace.getState(), ratios = c.exportRatios()
    ws.toggleSidebar('left'); c.refresh(false); resize(680); ws.saveCurrent()
    const saved = loadLayout()!
    expect(saved.sidebars.left.visible).toBe(false)
    expect(saved.layoutRatios).toEqual(ratios)
    expect(ws.applyLayout(saved)).toBe(true); resize(1500)
    expect(c.visible('left')).toBe(false)
    expect(api.getPanel('l')).toBeDefined()
    ws.toggleSidebar('left'); c.refresh(false)
    expect(api.getPanel('l')!.group.api.width).toBeCloseTo(240, 0)
  })
  it('cleans temporary native Views through the coordinator and allows reopening their region', async () => {
    host()
    const extension = presentDockedExtension({ title: 'Detail', side: 'right' } as never, () => {})
    c.refresh(false)
    expect(api.panels.some(p => p.params?.__type === '__extend')).toBe(true)
    await extension.dispose()
    c.refresh(false)
    expect(api.panels.some(p => p.params?.__type === '__extend')).toBe(false)
    expect(c.visible('right')).toBe(false)
    useWorkspace.getState().toggleSidebar('right'); c.refresh(false)
    expect(c.visible('right')).toBe(true)
  })

  it('positions overlays once at the final size on every ribbon resize', () => {
    const { a, b, l, resize } = host()
    const overlays = vi.spyOn(c, 'updateOverlays')
    const layout = vi.spyOn(api, 'layout')
    for (const width of [1492, 1440, 1408, 1440, 1500]) {
      overlays.mockClear()
      layout.mockClear()
      resize(width)
      expect(overlays).toHaveBeenCalledTimes(1)
      expect(layout).toHaveBeenLastCalledWith(width, 800, true)
      expect(overlays.mock.invocationCallOrder[0]).toBeGreaterThan(layout.mock.invocationCallOrder.at(-1)!)
      expect(a.group.api.width + b.group.api.width + l.group.api.width).toBeCloseTo(width, 0)
      expect(l.group.api.width).toBe(240)
    }
  })

  it('skips the stable overlay when a new sidebar takes a scroll snapshot', () => {
    const { a, viewport } = host()
    const dock = viewport.firstElementChild!
    dock.classList.add('wb-dockview')
    const article = a.view.content.element.appendChild(document.createElement('div'))
    const other = dock.appendChild(document.createElement('div'))
    const stable = vi.spyOn(article, 'scrollTop', 'get')
    const ordinary = vi.spyOn(other, 'scrollTop', 'get')
    useWorkspace.getState().openView('other', {}, 'right')
    expect(ordinary).toHaveBeenCalled()
    expect(stable).not.toHaveBeenCalled()
    expect(article.isConnected).toBe(true)
  })

  it('positions active overlays before the first microtask on a restored grid', async () => {
    host()
    const snapshot = api.toJSON()
    const overlays = vi.spyOn(c, 'updateOverlays')
    api.fromJSON(snapshot)
    expect(overlays).toHaveBeenCalled()
    await Promise.resolve()
    for (const p of api.panels) {
      const view = p.view.content.element.closest<HTMLElement>('.dv-render-overlay')!
      expect(view.dataset.lclVisible).toBe(String(p.api.isVisible))
    }
  })

  it('keeps both main overlays at their starting widths while Dockview inserts the first right group', () => {
    const { a, b } = host()
    const tab = api.addPanel({ id: 'parked', component: 'probe', position: { referencePanel: b.id }, inactive: true })
    c.refresh(false)
    const parked = tab.view.content.element.closest<HTMLElement>('.dv-render-overlay')!
    let frame: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const main = [a, b].map(panel => {
      const content = panel.group.element.querySelector<HTMLElement>('.dv-content-container')!
      const overlay = panel.view.content.element.closest<HTMLElement>('.dv-render-overlay')!
      vi.spyOn(content, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, panel.group.api.width, 700))
      return { width: () => parseFloat(overlay.style.getPropertyValue('--lcl-panel-w')), start: panel.group.api.width }
    })
    c.updateOverlays()
    const measured: number[][] = []
    c.onWidthTransition(a.id, () => { measured.push(main.map(m => m.width())) })
    const side = api.addPanel({ id: 'new-right', component: 'probe', params: { __loc: 'right', __type: 'probe' }, position: { direction: 'right' } })
    expect(main.map(m => m.width())).toEqual(main.map(m => m.start))
    expect(parked.inert).toBe(true)
    tab.api.setActive()
    expect(parked.dataset.lclVisible).toBe('true')
    expect(parked.inert).toBe(false)
    expect(parseFloat(parked.style.getPropertyValue('--lcl-panel-w'))).toBe(main[1].start)
    b.api.setActive()
    a.api.setActive()
    c.refresh(true, { duration: 200, ease: x => x })
    expect(parked.inert).toBe(true)
    expect(measured).toEqual([main.map(m => m.start)])
    expect(side.api.isVisible).toBe(true)
    frame!(performance.now() + 220)
    expect(main.map(m => m.width())).toEqual([a.group.api.width, b.group.api.width])
    expect(main[0].width() + main[1].width()).toBeCloseTo(1000, 0)
  })
  it('lays out moving groups without recommitting every split until the final frame', () => {
    const { a, b, l, viewport } = host()
    let frame: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const commits = [a, b, l].map(p => vi.spyOn(p.group.api, 'setSize'))
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    useWorkspace.getState().toggleSidebar('left')
    c.refresh(true, { duration: 200, ease: x => x })
    const now = performance.now()
    for (const t of [50, 100, 150]) {
      frame!(now + t)
      expect(l.group.api.width).toBeGreaterThan(0)
      expect(l.group.api.width).toBeLessThan(240)
      expect(a.group.api.width + b.group.api.width + l.group.api.width).toBeCloseTo(1500, 0)
      for (const commit of commits) expect(commit).not.toHaveBeenCalled()
    }
    frame!(now + 220)
    for (const commit of commits) expect(commit).toHaveBeenCalledTimes(1)
    expect(viewport.dataset.layoutPhase).toBe('settled')
    api.layout(1500, 800, true)
    expect(l.group.api.isVisible).toBe(false)
    expect(a.group.api.width + b.group.api.width).toBeCloseTo(1500, 0)
  })
  it('reserves width only for the visible main View and skips parked overlays until the last frame', () => {
    const { a, l } = host()
    const tab = api.addPanel({ id: 'parked', component: 'probe', position: { referencePanel: a.id }, inactive: true })
    c.refresh(false)
    let frame: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    const parked = vi.spyOn(tab.view.content.element, 'closest')
    const release = vi.fn(), prepare = vi.fn(() => release), suppressed = vi.fn()
    const stop = c.onWidthTransition(a.id, prepare)
    c.onWidthTransition(tab.id, suppressed)
    c.onWidthTransition(l.id, suppressed)
    const toggle = () => {
      useWorkspace.getState().toggleSidebar('left')
      c.refresh(true, { duration: 200, ease: x => x })
    }
    toggle()
    expect(prepare).toHaveBeenCalledWith(120)
    parked.mockClear()
    frame!(1100)
    expect(parked).not.toHaveBeenCalledWith('.dv-render-overlay')
    expect(release).not.toHaveBeenCalled()
    toggle()
    expect(release).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenLastCalledWith(-60)
    frame!(1220)
    expect(parked).toHaveBeenCalledWith('.dv-render-overlay')
    expect(release).toHaveBeenCalledTimes(2)
    toggle()
    stop()
    frame!(1220)
    expect(release).toHaveBeenCalledTimes(3)
    expect(suppressed).not.toHaveBeenCalled()
  })
  it('keeps the bottom content at its settled height while the divider moves and reverses', () => {
    host()
    const panel = api.addPanel({ id: 'bottom', component: 'probe', params: { __loc: 'bottom', __type: 'probe' }, position: { direction: 'below' } })
    c.refresh(false)
    const content = panel.view.content.element
    const overlay = content.closest<HTMLElement>('.dv-render-overlay')!
    const header = panel.group.element.querySelector<HTMLElement>('.dv-tabs-and-actions-container')!
    const reference = panel.group.element.querySelector<HTMLElement>('.dv-content-container')!
    let headerHeight = 32
    Object.defineProperty(header, 'offsetHeight', { get: () => headerHeight })
    Object.defineProperty(reference, 'clientHeight', { get: () => Math.max(0, Math.round(panel.group.api.height - headerHeight)) })
    overlay.style.paddingBottom = '22px'
    let frame: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    const move = (visible: boolean) => {
      c.setVisible('bottom', visible)
      c.refresh(true, { duration: 200, ease: x => x })
    }
    move(false)
    for (const t of [50.25, 130.75, 190]) {
      frame!(1000 + t)
      expect(content.style.minHeight).toBe('146px')
    }
    move(true)
    frame!(1050)
    expect(content.style.minHeight).toBe('146px')
    headerHeight = 64
    overlay.style.paddingBottom = '4px'
    frame!(1100)
    expect(content.style.minHeight).toBe('132px')
    frame!(1220)
    expect(content.style.minHeight).toBe('')
    expect(panel.group.api.height).toBe(200)
  })
  it('finishes a cancelled transition after clicking a sash without saving its intermediate size', () => {
    const { l, viewport } = host()
    let frame: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frame = f; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    useWorkspace.getState().toggleSidebar('left'); c.refresh(true)
    frame!(performance.now() + 55)
    expect(l.group.api.width).toBeGreaterThan(0)
    expect(l.group.api.width).toBeLessThan(240)
    viewport.querySelector('.dv-sash')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointerup'))
    expect(viewport.dataset.layoutPhase).toBe('settled')
    expect(l.group.api.isVisible).toBe(false)
    expect(useWorkspace.getState().sideWidths.left).toBe(240)
    useWorkspace.getState().toggleSidebar('left'); c.refresh(false)
    expect(l.group.api.width).toBeCloseTo(240, 0)
  })
  it('adds pinned Views introduced while folded without replacing the retained live View', () => {
    const { l } = host(), ws = useWorkspace.getState()
    ws.toggleSidebar('left'); c.refresh(false)
    ws.setPinned({ left: [{ type: 'other', params: {} }] }); ws.ensurePinned()
    expect(c.visible('left')).toBe(false)
    ws.toggleSidebar('left'); c.refresh(false)
    expect(api.getPanel('l')).toBe(l)
    expect(api.panels.filter(p => p.params?.__loc === 'left').map(p => p.params?.__type).sort()).toEqual(['other', 'probe'])
  })
  it('does not resurrect explicitly closed companions on an unchanged right-rule group', () => {
    const { a } = host(), ws = useWorkspace.getState()
    ws.setSidebarDefaults({ left: [], right: [{ type: 'other', params: {} }, { type: 'third', params: {} }] })
    ws.toggleSidebar('right'); c.refresh(false)
    a.api.setActive(); ws.refreshTabs(); ws.applyRightRules(); c.refresh(false)
    ws.closeLeaf(api.panels.find(p => p.params?.__loc === 'right' && p.params?.__type === 'other')!.id)
    ws.toggleSidebar('right'); c.refresh(false)
    ws.toggleSidebar('right'); c.refresh(false); ws.applyRightRules()
    expect(api.panels.filter(p => p.params?.__loc === 'right').map(p => p.params?.__type)).toEqual(['third'])
  })
  it('honors explicit closes of parked Views and changed companion recipes', () => {
    const { l } = host(), ws = useWorkspace.getState()
    ws.toggleSidebar('left'); c.refresh(false); ws.closeLeaf(l.id)
    ws.toggleSidebar('left'); c.refresh(false)
    expect(api.panels.filter(p => p.params?.__loc === 'left').map(p => p.params?.__type)).toEqual(['sidebar-empty'])
    ws.toggleSidebar('right'); c.refresh(false); ws.toggleSidebar('right'); c.refresh(false)
    useWorkspace.setState(s => ({ stash: { ...s.stash, right: [{ type: 'other', params: {} }] } }))
    ws.toggleSidebar('right'); c.refresh(false)
    expect(api.panels.filter(p => p.params?.__loc === 'right').map(p => p.params?.__type)).toEqual(['other'])
  })
  it('transfers preferred main proportions when adding a sidebar in a constrained window', () => {
    const { a, b, resize } = host()
    const key = Object.keys(c.exportRatios()).find(k => k.startsWith('width(') && c.exportRatios()[k].length === 3)!
    c.restoreRatios({ [key]: [240, 350, 910] }); c.refresh(false)
    const preferred = a.group.api.width / b.group.api.width
    resize(640)
    useWorkspace.getState().openView('other', {}, 'right'); c.refresh(false)
    resize(2000)
    expect(a.group.api.width / b.group.api.width).toBeCloseTo(preferred, 2)
  })
  it('collapses a sole extension continuously and still records main sashes after its empty group remains', async () => {
    const { a, b, viewport, resize } = host()
    const extension = presentDockedExtension({ title: 'Detail', side: 'right' } as never, () => {})
    c.refresh(false)
    const panel = api.panels.find(p => p.params?.__type === '__extend')!
    let frame: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frame = f; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const closing = extension.dispose(); c.refresh(true)
    expect(api.getPanel(panel.id)).toBe(panel)
    frame!(performance.now() + 55)
    expect(panel.group.api.width).toBeGreaterThan(0)
    expect(panel.group.api.width).toBeLessThan(260)
    frame!(performance.now() + 250); await closing; c.refresh(false)
    expect(api.getPanel(panel.id)).toBeUndefined()
    const sash = [...viewport.querySelectorAll('.dv-sash')].filter(el => el.closest('.dv-split-view-container')?.classList.contains('dv-horizontal'))[1]
    sash.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    a.group.api.setSize({ width: 800 }); b.group.api.setSize({ width: 460 })
    window.dispatchEvent(new PointerEvent('pointerup'))
    const preferred = a.group.api.width / b.group.api.width
    expect(preferred).toBeGreaterThan(1.6)
    resize(1900)
    expect(a.group.api.width / b.group.api.width).toBeCloseTo(preferred, 2)
  })

  it('does not transfer a fixed sidebar-to-main ratio into a newly created main split', () => {
    const { a, b } = host()
    b.api.close(); c.refresh(false)
    const next = api.addPanel({ id: 'new-split', component: 'probe', params: { __loc: 'main', __type: 'probe' }, position: { referencePanel: a.id, direction: 'right' } })
    const initialProportion = a.group.api.width / next.group.api.width
    c.refresh(false)
    expect(a.group.api.width / next.group.api.width).toBeCloseTo(initialProportion, 2)
  })

  it('carries the latest user proportion when returning to an older branch structure', () => {
    const { a, b } = host(), ws = useWorkspace.getState()
    const right = ws.openView('other', {}, 'right')!; c.refresh(false)
    const ratios = c.exportRatios(), key = Object.keys(ratios).find(k => k.startsWith('width(') && ratios[k].length === 4)!
    c.restoreRatios({ ...ratios, [key]: [240, 600, 400, 260] }); c.refresh(false)
    const latest = a.group.api.width / b.group.api.width
    api.getPanel(right.id)!.api.close(); c.refresh(false)
    expect(a.group.api.width / b.group.api.width).toBeCloseTo(latest, 2)
  })
  it('reveals a View that was rebuilt under the same panel id before the first frame', async () => {
    // Dockview's always-renderer hides a new overlay until its next-frame placement. Rebuilding the panel
    // inside that frame leaves the pending placement bound to the removed element, so nothing reveals the new one.
    const { b } = host()
    const params = { __loc: 'main', __type: 'probe' }
    api.removePanel(b)
    const again = api.addPanel({ id: 'b', component: 'probe', params, position: { referencePanel: 'a', direction: 'right' } })
    const overlay = () => again.view.content.element.closest<HTMLElement>('.dv-render-overlay')!
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    c.refresh(false)
    expect(again.api.isVisible).toBe(true)
    expect(overlay().dataset.lclVisible).toBe('true')
    expect(overlay().style.visibility).toBe('')
    expect(overlay().style.pointerEvents).toBe('')
    // A panel that is not showing stays hidden: only the visible tab of a group is revealed.
    const tab = api.addPanel({ id: 'tab', component: 'probe', params, position: { referencePanel: 'b' }, inactive: true })
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    c.refresh(false)
    expect(tab.api.isVisible).toBe(false)
    expect(tab.view.content.element.closest<HTMLElement>('.dv-render-overlay')!.style.visibility).toBe('hidden')
    expect(overlay().style.visibility).toBe('')
  })

})

it('89c644cd3 • coalesces non-elastic divider moves per paint, flushing the held pointer before release', () => {
  // Left / right sidebars are always elastic (one layout per move keeps every fold threshold crossing);
  // the bottom divider is the ordinary drag whose moves share a frame.
  const { viewport } = host()
  useWorkspace.setState({ sideProfileKey: 'drag-coalescing' })
  const bottom = api.addPanel({ id: 'bt', component: 'probe', params: { __loc: 'bottom', __type: 'probe' }, position: { direction: 'below' } })
  c.refresh(false)
  const sash = [...viewport.querySelectorAll<HTMLElement>('.dv-split-view-container.dv-vertical > .dv-sash-container > .dv-sash')].at(-1)!
  const pending = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { pending.set(++id, fn); return id })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key))
  const paint = () => {
    const queue = [...pending.values()]
    pending.clear()
    for (const fn of queue) fn(performance.now())
  }
  const height = () => bottom.group.api.height
  const origin = 600
  // Dragging the divider up by n pixels grows the bottom panel by n.
  const pointer = (type: string, h: number, pointerId = 5) =>
    sash.dispatchEvent(new PointerEvent(type, { button: 0, bubbles: true, pointerId, clientY: origin - (h - start) }))
  let start = 0
  const layouts = vi.spyOn(api, 'layout')
  const commit = vi.spyOn(bottom.group.api, 'setSize')
  fc.assert(fc.property(fc.array(fc.integer({ min: 160, max: 300 }), { minLength: 2, maxLength: 15 }), fc.boolean(), fc.constantFrom('pointerup', 'pointercancel', 'lostpointercapture'), (moves, releaseEarly, end) => {
    const before = start = height()
    pointer('pointerdown', before)
    expect(sash.hasAttribute('data-lcl-dragging')).toBe(true)
    layouts.mockClear()
    commit.mockClear()
    moves.forEach(x => pointer('pointermove', x))
    pointer('pointermove', 400, 6)
    pointer('pointerup', 400, 6)
    expect(layouts).not.toHaveBeenCalled()
    const last = moves[moves.length - 1]
    if (!releaseEarly) {
      paint()
      expect(layouts).toHaveBeenCalledTimes(1)
      expect(commit).not.toHaveBeenCalled()
      expect(height()).toBeCloseTo(last, 0)
    }
    pointer(end, end === 'pointerup' ? last : 0)
    expect(sash.hasAttribute('data-lcl-dragging')).toBe(false)
    // The stored size ignores adjustments within the existing 2px tolerance.
    const remembered = Math.abs(last - before) <= 2 ? before : last
    expect(height()).toBeCloseTo(remembered, 0)
    expect(useWorkspace.getState().sideWidths.bottom).toBeCloseTo(remembered, 0)
    paint()
    expect(height()).toBeCloseTo(remembered, 0)
  }), { seed: 17112026, numRuns: 24 })
})

it('00a62b868 • unchanged frames do not publish new visibility records, including parked tabs', () => {
  const { b, resize } = host()
  const inactive = api.addPanel({ id: 'background', component: 'probe', params: { __loc: 'main', __type: 'probe' }, position: { referencePanel: b.id }, inactive: true })
  c.refresh(false)
  const overlay = (p: typeof b) => p.view.content.element.closest<HTMLElement>('.dv-render-overlay')!
  const observer = new MutationObserver(() => {})
  for (const panel of [b, inactive]) observer.observe(overlay(panel), { attributes: true, attributeFilter: ['data-lcl-visible', 'inert'] })
  try {
    const flags = vi.spyOn(overlay(inactive), 'toggleAttribute')
    const placement = vi.spyOn(overlay(b).style, 'setProperty')
    c.updateOverlays()
    expect(placement.mock.calls.filter(([k]) => k.startsWith('--lcl-panel-'))).toHaveLength(0)
    for (const w of [1200, 1201, 980, 1500]) resize(w)
    expect(flags).not.toHaveBeenCalled()
    expect(observer.takeRecords().map(r => r.attributeName)).toEqual([])
    inactive.api.setActive()
    c.refresh(false)
    expect(overlay(inactive).dataset.lclVisible).toBe('true')
    expect(overlay(inactive).inert).toBe(false)
    expect(overlay(b).dataset.lclVisible).toBe('false')
    expect(overlay(b).inert).toBe(true)
  } finally { observer.disconnect() }
})

it('ordinary tab subscriptions skip the full panel list and pinned tabs still guard the last copy', () => {
  const { a, b, l } = host()
  const ws = useWorkspace.getState()
  ws.setPinned({ left: [{ type: 'probe', params: {} }] })
  const reads = vi.spyOn(api, 'panels', 'get')
  try {
    for (const p of [a, b]) expect(ws.isPinnedLeaf(p.id)).toBe(false)
    expect(reads).not.toHaveBeenCalled()
    expect(ws.isPinnedLeaf(l.id)).toBe(true)
    ws.setPinned({ main: [{ type: 'probe', params: {} }] })
    expect(ws.isPinnedLeaf(a.id)).toBe(false)
    api.removePanel(b)
    expect(ws.isPinnedLeaf(a.id)).toBe(true)
  } finally { reads.mockRestore() }
})

describe('desktop side divider gestures', () => {
  afterEach(() => {
    useWorkspace.setState({ sideProfileKey: null })
    localStorage.removeItem('lcl.sideWidth2.gesture')
    delete document.documentElement.dataset.motionFade
  })
  function fixture(side: 'left' | 'right') {
    document.documentElement.dataset.motionFade = 'on'
    useWorkspace.setState({ sideProfileKey: 'gesture' })
    const { viewport, l, resize } = host()
    const panel = side === 'left' ? l : api.addPanel({ id: 'r', component: 'sidebar-empty',
      params: { __loc: 'right', __type: 'sidebar-empty' }, position: { direction: 'right' } })
    c.refresh(false)
    const sash = viewport.querySelector<HTMLElement>(`[data-lcl-elastic="${side}"]`)!
    const width = () => panel.group.api.width
    const saved = () => useWorkspace.getState().sideWidths[side]
    const start = width(), min = side === 'left' ? 220 : 240
    const pointer = (type: string, value: number, id = 7) => {
      const target = type === 'pointerdown' || type === 'lostpointercapture' ? sash : window
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, button: 0,
        clientX: 500 + (value - start) * (side === 'left' ? 1 : -1) }))
    }
    return { sash, width, saved, start, min, pointer, resize, panel }
  }
  it('skips parked tabs even in elastic previews and releases a live width reservation on cancel', () => {
    const { start, pointer } = fixture('left')
    const tab = api.addPanel({ id: 'parked', component: 'probe', position: { referencePanel: 'a' }, inactive: true })
    c.refresh(false)
    const parked = vi.spyOn(tab.view.content.element, 'closest')
    const release = vi.fn(), prepare = vi.fn(() => release)
    c.onWidthTransition('a', prepare)
    pointer('pointerdown', start)
    expect(prepare).toHaveBeenCalledWith(null)
    parked.mockClear()
    pointer('pointermove', 850)
    pointer('pointermove', 190)
    expect(parked).not.toHaveBeenCalledWith('.dv-render-overlay')
    pointer('pointercancel', 190)
    expect(release).toHaveBeenCalledTimes(1)
  })
  it.each([true, false])('keeps page-wide drag styles only without pointer capture (captured=%s)', captured => {
    const { sash, start, pointer } = fixture('left')
    Object.defineProperty(sash, 'setPointerCapture', { value: () => {} })
    Object.defineProperty(sash, 'hasPointerCapture', { value: () => captured })
    pointer('pointerdown', start)
    const data = document.documentElement.dataset
    expect(data.lclSashDrag).toBe('col')
    expect(data.lclSashFallback).toBe(captured ? undefined : 'col')
    pointer('pointercancel', start)
    expect(data.lclSashDrag).toBeUndefined()
    expect(data.lclSashFallback).toBeUndefined()
  })
  it('borrows the right sash at a fraction of Main + Right and restores the original preference', () => {
    const { width, saved, pointer, sash, resize } = fixture('right')
    const commit = vi.fn()
    const release = c.expandRight({ fraction: 0.46, resized: false, min: 0.25, max: 0.72, commit })
    c.refresh(false)
    expect(width()).toBeCloseTo(580, 0)
    pointer('pointerdown', 580)
    pointer('pointermove', 500)
    expect(width()).toBeCloseTo(500, 0)
    expect(commit).not.toHaveBeenCalled()
    pointer('pointerup', 500)
    expect(commit).toHaveBeenCalledWith(500 / 1260)
    sash.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }))
    expect(width()).toBeCloseTo(512, 0)
    expect(commit).toHaveBeenLastCalledWith(512 / 1260)
    resize(1100)
    expect(api.width).toBe(1140) // 240 + two main minima + the regular 260
    resize(1500)
    expect(width()).toBeCloseTo(512, 0)
    expect(saved()).toBe(260)
    expect(localStorage.getItem('lcl.sideWidth2.gesture')).toBeNull()
    release(); c.refresh(false)
    expect(width()).toBeCloseTo(260, 0)
  })
  it('uses the effective left width when a View outgrows the saved preference', () => {
    const { width, pointer } = fixture('right')
    registerView({ type: 'other', displayName: 'Wide left', factory: () => null, layout: { minWidth: 340 } })
    api.addPanel({ id: 'wide-left', component: 'other', params: { __loc: 'left', __type: 'other' }, position: { referencePanel: 'l' } })
    const commit = vi.fn()
    const release = c.expandRight({ fraction: 0.4, resized: false, min: 0.25, max: 0.72, commit })
    c.refresh(false)
    expect(width()).toBeCloseTo(464, 0)
    pointer('pointerdown', 464)
    pointer('pointerup', 420)
    expect(commit).toHaveBeenCalledWith(420 / 1160)
    release()
  })
  it('leaves a Space with a fixed right sidebar in charge of its width', () => {
    const { width, sash, saved } = fixture('right')
    useWorkspace.setState({ sideFree: { left: true, right: false } })
    c.refresh(false)
    const fixed = width(), commit = vi.fn()
    const release = c.expandRight({ fraction: 0.46, resized: false, min: 0.25, max: 0.72, commit })
    c.refresh(false)
    expect(width()).toBe(fixed)
    expect(sash.hasAttribute('data-lcl-elastic')).toBe(false)
    expect(commit).not.toHaveBeenCalled()
    expect(saved()).toBe(260)
    release()
  })
  it('keeps a wide regular sidebar and limits drag to the expanded range and available space', () => {
    const { width, pointer, saved, resize } = fixture('right')
    useWorkspace.setState(s => ({ sideWidths: { ...s.sideWidths, right: 560 } }))
    resize(1500)
    const commit = vi.fn()
    const release = c.expandRight({ fraction: 0.37, resized: false, min: 0.25, max: 0.72, commit })
    c.refresh(false)
    expect(width()).toBeCloseTo(560, 0)
    pointer('pointerdown', 560)
    pointer('pointerup', 780)
    expect(width()).toBeCloseTo(620, 0)
    expect(api.width).toBe(1500)
    pointer('pointerdown', 620)
    pointer('pointerup', 275)
    expect(Math.abs(width() - 315)).toBeLessThanOrEqual(1)
    expect(commit).toHaveBeenLastCalledWith(0.25)
    release(); c.refresh(false)
    expect(saved()).toBe(560)
    expect(width()).toBeCloseTo(560, 0)
  })
  it('an aside can replace a Desk during drag without committing a stale width', () => {
    const { width, pointer, saved, resize } = fixture('right')
    resize(2100)
    const commit = vi.fn()
    const desk = c.expandRight({ fraction: 0.62, resized: false, min: 0.25, max: 0.72, commit })
    c.refresh(false)
    expect(Math.abs(width() - 1153)).toBeLessThanOrEqual(1)
    pointer('pointerdown', 1153)
    pointer('pointermove', 870)
    const aside = c.expandRight({ fraction: 0.37, resized: false, min: 0.25, max: 0.72, commit })
    desk(); c.refresh(false)
    pointer('pointerup', 870)
    expect(Math.abs(width() - 688)).toBeLessThanOrEqual(1)
    expect(commit).not.toHaveBeenCalled()
    expect(saved()).toBe(260)
    aside(); c.refresh(false)
    expect(width()).toBeCloseTo(260, 0)
  })
  for (const side of ['left', 'right'] as const) {
    it(side + ': resists at both edges, commits only legal widths and never changes main ratios', () => {
      const { pointer, width, saved, start, min } = fixture(side)
      const ratios = c.exportRatios()
      pointer('pointerdown', start)
      pointer('pointermove', 310)
      expect(width()).toBeCloseTo(310, 0)
      pointer('pointermove', min - 60)
      expect(width()).toBeCloseTo(min - 16, 0)
      pointer('pointermove', min / 2)
      expect(width()).toBeCloseTo(min - 18, 0)
      expect(saved()).toBe(start)
      pointer('pointermove', 810)
      // Two main views need 640px. The right side also has a 240px left neighbour.
      const max = side === 'left' ? 680 : 620
      expect(width()).toBeCloseTo(max + 18, 0)
      expect(api.width).toBe(1500)
      pointer('pointerup', 810)
      expect(width()).toBeCloseTo(max, 0)
      expect(saved()).toBe(max)
      expect(c.exportRatios()).toEqual(ratios)
    })
    it(side + ': pushing against a viewport ceiling keeps the wider remembered width', () => {
      const { pointer, width, saved, resize } = fixture(side)
      const remembered = 600
      useWorkspace.setState(s => ({ sideWidths: { ...s.sideWidths, [side]: remembered } }))
      resize(800)
      c.refresh(false)
      const capped = width()
      expect(capped).toBeLessThan(remembered! - 2)
      pointer('pointerdown', capped)
      pointer('pointermove', capped + 120)
      pointer('pointerup', capped + 120)
      expect(saved()).toBe(remembered)
      expect(width()).toBeCloseTo(capped, 0)
    })
    it(side + ': fold is reversible while held, releasing closed preserves the previous width and view', () => {
      const { pointer, width, saved, start, min, panel } = fixture(side)
      pointer('pointerdown', start)
      pointer('pointermove', 365)
      pointer('pointermove', min / 2 - 1)
      expect(width()).toBeCloseTo(0, 0)
      expect(c.userResizing).toBe(true)
      pointer('pointerup', 0, 9)
      pointer('pointermove', min - 1)
      expect(width()).toBeCloseTo(0, 0)
      pointer('pointermove', min)
      expect(width()).toBeCloseTo(min, 0)
      pointer('pointerup', 0)
      expect(c.visible(side)).toBe(false)
      expect(saved()).toBe(start)
      useWorkspace.getState().toggleSidebar(side)
      c.refresh(false)
      expect(api.getPanel(panel.id)).toBe(panel)
      expect(width()).toBeCloseTo(start, 0)
    })
    it(side + ': arrow keys move the divider and Space uses the normal toggle', () => {
      const { sash, width, start, saved } = fixture(side)
      const press = (key: string) => sash.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
      press(side === 'left' ? 'ArrowRight' : 'ArrowLeft')
      expect(width()).toBeCloseTo(start + 12, 0)
      expect(saved()).toBe(start + 12)
      press(' ')
      expect(c.visible(side)).toBe(false)
    })
  }
  it.each(['Escape', 'blur', 'pointercancel', 'lostpointercapture'])('cancels on %s even after a fold', action => {
    const { pointer, width, saved, start } = fixture('left')
    pointer('pointerdown', start)
    pointer('pointermove', 55)
    expect(width()).toBeCloseTo(0, 0)
    if (action === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: action }))
    else if (action === 'blur') window.dispatchEvent(new Event('blur'))
    else pointer(action, 55)
    pointer('pointerup', 55)
    expect(c.userResizing).toBe(false)
    expect(c.visible('left')).toBe(true)
    expect(width()).toBeCloseTo(start, 0)
    expect(saved()).toBe(start)
    expect(localStorage.getItem('lcl.sideWidth2.gesture')).toBeNull()
  })
  it('discards a held preview if a neighbouring split closes', () => {
    const { pointer, width, saved, start } = fixture('left')
    pointer('pointerdown', start)
    pointer('pointermove', 65)
    api.getPanel('a')!.api.close()
    pointer('pointerup', 65)
    c.refresh(false)
    expect(c.userResizing).toBe(false)
    expect(c.visible('left')).toBe(true)
    expect(saved()).toBe(start)
    expect(width()).toBeCloseTo(start, 0)
  })
  it('ignores the animated overshoot when an arrow key nudges at the upper stop', () => {
    const { pointer, width, saved, start, sash } = fixture('right')
    delete document.documentElement.dataset.motionFade
    pointer('pointerdown', start)
    pointer('pointermove', 800)
    pointer('pointerup', 800)
    expect(width()).toBeGreaterThan(620)
    sash.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }))
    expect(saved()).toBe(620)
    sash.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }))
    expect(saved()).toBe(608)
  })
  it('settles from the visible width, re-grabs without compounding overshoot and restores the legal minimum', () => {
    const { pointer, width, saved, start, min } = fixture('left')
    delete document.documentElement.dataset.motionFade
    let frame: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frame = f; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    pointer('pointerdown', start)
    pointer('pointermove', min - 60)
    const pulled = width()
    pointer('pointerup', min - 60)
    expect(saved()).toBe(min)
    expect(width()).toBeCloseTo(pulled, 0)
    frame!(performance.now() + 50)
    const returning = width()
    expect(returning).toBeGreaterThan(pulled)
    expect(returning).toBeLessThan(min)
    pointer('pointerdown', start)
    pointer('pointermove', start - 1)
    expect(width()).toBeCloseTo(returning - 1, 0)
    pointer('pointermove', start - 85)
    expect(width()).toBeGreaterThanOrEqual(min - 18)
    pointer('pointerup', start - 85)
    frame!(performance.now() + 225)
    expect(width()).toBeCloseTo(min, 0)
    expect(saved()).toBe(min)
  })
})
