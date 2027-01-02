import type { DockviewApi } from 'dockview-react'
import type { DockSide } from './types'
import { getView, subscribeViews } from './viewRegistry'
import { engineTr } from './i18nSeam'
import { SidebarDrag, previewTree, settleDuration, settleEase } from './sidebarDrag'
import { reducedMotion } from './spring'
import { RESIZABLE_MIN } from './sideWidth'
import { minimum, nodeKey, nodeLocation, requestedMinimum, solveLayout, type LayoutBox, type LayoutNode, type LayoutRatios, type LayoutRect } from './layoutGeometry'

export interface ViewLayoutHints { minWidth?: number; minHeight?: number; preferredWidth?: number; preferredHeight?: number }
export const layoutHints = (value: ViewLayoutHints | undefined, loc = 'main'): Required<ViewLayoutHints> => {
  const valid = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(n, 4096) : fallback
  const minWidth = valid(value?.minWidth, loc === 'main' ? 320 : loc === 'left' ? 220 : 240)
  const minHeight = valid(value?.minHeight, loc === 'bottom' ? 140 : 180)
  return { minWidth, minHeight, preferredWidth: Math.max(minWidth, valid(value?.preferredWidth, minWidth)), preferredHeight: Math.max(minHeight, valid(value?.preferredHeight, minHeight)) }
}
const coordinators = new WeakMap<DockviewApi, LayoutCoordinator>()
export const layoutCoordinator = (api: DockviewApi | null | undefined): LayoutCoordinator | undefined => api ? coordinators.get(api) : undefined
const foldEase = bezier([0.32, 0.72, 0, 1])
const sides: DockSide[] = ['left', 'right', 'bottom']
type LayoutGroup = NonNullable<ReturnType<DockviewApi['getGroup']>>
interface WidthObserver {
  panel: string
  prepare(delta: number | null): void | (() => void)
  release?: () => void
}
const location = (g: LayoutGroup): string => g.panels[0]?.params?.__loc ?? 'main'
/** 侧栏只剩「侧栏是空的」占位:标签条隐藏、内容区顶到窗口顶,不铺纸也不接主区的纸(12-19 实机:空右栏的纸盖到了顶栏)。 */
const isPlaceholderSide = (g: LayoutGroup): boolean => g.panels.length > 0 && g.panels.every(p => p.params?.__type === 'sidebar-empty')
const box = (g: LayoutGroup): LayoutRect => ({ x: 0, y: 0, width: g.api.width, height: g.api.height })
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
interface RightExpansion {
  fraction: number
  resized: boolean
  min: number
  max: number
  commit(fraction: number): void
}
type LayoutBranch = Exclude<LayoutNode, { id: string }>
const leafIds = (n: LayoutNode): string[] => 'id' in n ? [n.id] : n.children.flatMap(leafIds)

/** One clock for the entire workspace. Dockview remains the geometry/hit-testing authority:
 * every frame sizes its real grid, with exact frame constraints, then releases them for sash input.
 * No screenshot layers, transforms, DOM reparenting or content remounts. */
export class LayoutCoordinator {
  private expandedRight?: RightExpansion
  private ratios: LayoutRatios = {}
  private ratioBranches = new Map<string, { axis: string; children: string[] }>()
  private activeRatioKeys = new Set<string>()
  private intent = new Map<DockSide, boolean>()
  private rendered = new Map<string, LayoutRect>()
  private frame = 0
  private generation = 0
  private queued = false
  private ready = false
  private applying = false
  private suspension = 0
  private suspendedRequest = false
  private dragging = false
  private disposed = false
  private observer: ResizeObserver
  private panelSubscriptions = new Map<string, { dispose(): void }>()
  private subscriptions: Array<{ dispose(): void }> = []
  private completions = new Map<DockSide, () => void>()
  private widthObservers = new Set<WidthObserver>()
  private skipMotion = false
  private dragSide: DockSide | null = null
  private dragKey: string | null = null
  private dragStart = new Map<string, LayoutRect>()
  /** A sidebar sash drag owned here: ordinary moves share a frame, elastic folds track every threshold crossing. Only release can commit a preference. */
  private sideDrag: { side: DockSide; axis: 'width' | 'height'; sign: 1 | -1; origin: number; pos: number; start: number; min: number; zoom: number
    tree: LayoutNode; branch: LayoutBranch; sash: HTMLElement; pointerId: number; elastic?: SidebarDrag; interrupted: boolean } | null = null
  private dragFrame: number | null = null
  private overlayFrame = 0
  private reassertFrame = 0
  private targetSignature = ''
  private clippedContent = new Map<string, Partial<LayoutBox>>()
  private extent: LayoutBox = { width: 0, height: 0 }
  /** Keep transition constraints between frames to avoid repeating identical Dockview layout work. */
  private frameConstraints = new Map<string, { width: number; height: number }>()
  constructor(readonly api: DockviewApi, private viewport: HTMLElement, private canvas: HTMLElement,
    private options: { sideSize(side: DockSide, viewport: LayoutBox, requested?: number): number; elastic(side: DockSide): boolean; toggle(side: DockSide): void
      didResize(side: DockSide | null, width?: number): void; settled(): void }) {
    coordinators.set(api, this)
    this.observer = new ResizeObserver(() => {
      if (this.sideDrag) this.dragTo(this.sideDrag.pos) // A held sidebar keeps its requested size in the new window.
      else if (this.suspension) this.suspendedRequest = true
      else if (this.ready && !this.applying) this.refresh(false)
      // Dockview 7's shell re-lays the grid at the shell's own (window) size on the next frame. When the requested
      // layout is wider than the window that squeezes every region to its minimum under our content layer. This
      // observer is created after the shell's, so the frame requested here runs right after that re-layout.
      cancelAnimationFrame(this.reassertFrame); this.reassertFrame = requestAnimationFrame(this.reassert)
    })
    this.observer.observe(viewport)
    this.subscriptions.push(api.onWillMutateLayout(e => {
      if (this.applying) return
      // Structural changes can detach a captured sash without delivering lostpointercapture
      // to it. Discard the stale tree before Dockview changes its groups.
      if (this.sideDrag?.elastic) this.resetDrag()
      if (e.kind === 'clear' || e.kind === 'load') {
        this.cancel(); this.skipMotion = true; this.ratios = {}; this.ratioBranches.clear(); this.activeRatioKeys.clear(); this.intent.clear(); this.rendered.clear()
      }
    }), api.onDidMutateLayout(() => this.request()), api.onDidActivePanelChange(() => { if (!this.suspension && !this.applying) this.updateOverlays(); this.request() }),
      // Our own layout pass positions the Views after all groups have their final size.
      api.onDidLayoutChange(() => { if (!this.suspension && !this.applying) this.updateOverlays() }))
    const watch = (panel: DockviewApi['panels'][number]) => {
      this.panelSubscriptions.get(panel.id)?.dispose()
      this.panelSubscriptions.set(panel.id, panel.api.onDidParametersChange(() => this.request()))
    }
    api.panels.forEach(watch)
    this.subscriptions.push(api.onDidAddPanel(watch), api.onDidRemovePanel(panel => { this.panelSubscriptions.get(panel.id)?.dispose(); this.panelSubscriptions.delete(panel.id) }),
      { dispose: subscribeViews(() => this.request()) })
    viewport.addEventListener('pointerdown', this.pointerDown, true)
    window.addEventListener('keydown', this.onKey, true)
    window.addEventListener('blur', this.onBlur)
    window.addEventListener('pointerup', this.pointerUp, true)
    window.addEventListener('pointercancel', this.pointerUp, true)
  }
  get busy(): boolean { return this.applying || !!this.frame || this.queued }
  get userResizing(): boolean { return this.dragging }
  /** Expensive surfaces can reserve space once while their frame continues to resize.
   * Delta is in logical pixels. A live sidebar drag has no known destination. */
  onWidthTransition(panel: string, prepare: WidthObserver['prepare']): () => void {
    const entry: WidthObserver = { panel, prepare }
    this.widthObservers.add(entry)
    return () => { if (this.widthObservers.delete(entry)) entry.release?.() }
  }
  private prepareWidths(from: Map<string, LayoutRect>, to?: Map<string, LayoutRect>): void {
    if (!this.widthObservers.size) return
    const visible = new Map(this.api.groups.map(group => [group.activePanel?.id, group]))
    for (const view of this.widthObservers) {
      const group = visible.get(view.panel)
      if (!group?.activePanel?.api.isVisible || location(group) !== 'main') continue
      const start = from.get(group.id), end = to?.get(group.id)
      if (!start?.width || (to && (!end?.width || Math.abs(start.width - end.width) < 1))) continue
      view.release = view.prepare(end ? end.width - start.width : null) || undefined
    }
  }
  private releaseWidths(): void {
    for (const view of this.widthObservers) {
      view.release?.()
      view.release = undefined
    }
  }
  /** Batch a structural Dockview mutation so intermediate clear/load/add events do not each start a layout pass. */
  suspend(): void {
    this.suspension++
    if (this.suspension === 1) {
      this.cancel()
      this.suspendedRequest = false
      this.skipMotion = true
    }
  }
  resume(animate = false): void {
    if (!this.suspension) return
    if (--this.suspension) return
    this.suspendedRequest = false
    if (this.ready && !this.disposed) this.refresh(animate)
  }
  visible(side: DockSide): boolean {
    const intended = this.intent.get(side)
    return intended !== false && this.api.groups.some(g => location(g) === side && g.panels.length && (intended === true || g.api.isVisible))
  }
  initialize(): void { this.ready = true; this.refresh(false) }
  /** Commit the last rendered frame before cancelling an interrupted transition. */
  private commitRenderedGeometry(): void {
    if (!this.rendered.size || !this.extent.width || !this.extent.height) return
    const wasApplying = this.applying
    this.applying = true
    try {
      this.api.layout(this.extent.width, this.extent.height, true)
      for (const [id, r] of this.rendered) this.api.getGroup(id)?.api.setSize({ width: r.width, height: r.height })
    } finally { this.applying = wasApplying }
  }
  private releaseFrameConstraints(): void {
    if (!this.frameConstraints.size) return
    for (const id of this.frameConstraints.keys()) {
      try { this.api.getGroup(id)?.api.setConstraints({ minimumWidth: 0, minimumHeight: 0, maximumWidth: Number.MAX_SAFE_INTEGER, maximumHeight: Number.MAX_SAFE_INTEGER }) } catch { /* disposed group */ }
    }
    this.frameConstraints.clear()
  }
  private cancel(clearTarget = true): void {
    ++this.generation
    this.releaseWidths()
    if (this.frame) {
      cancelAnimationFrame(this.frame)
      this.frame = 0
      this.releaseFrameConstraints()
      this.commitRenderedGeometry()
    }
    if (clearTarget) this.targetSignature = ''
  }
  /** The active view can borrow the right sash. Its width is relative to Main + Right.
   * Switches and cancellations must never save this width as the regular sidebar preference. */
  expandRight(expansion: RightExpansion): () => void {
    if (this.sideDrag?.side === 'right') this.resetDrag()
    const owner = { ...expansion }
    this.expandedRight = owner
    this.request()
    return () => {
      if (owner !== this.expandedRight) return
      if (this.sideDrag?.side === 'right') this.resetDrag()
      this.expandedRight = undefined
      this.request()
    }
  }
  private get rightOwner(): RightExpansion | undefined {
    return this.options.elastic('right') ? this.expandedRight : undefined
  }
  private rightSpan(viewport: LayoutBox, tree: LayoutNode): number {
    if (!this.visible('left')) return Math.max(1, viewport.width)
    // The left group can be wider than its saved preference, including stacked Views.
    const leftMinimum = (n: LayoutNode): number => nodeLocation(n) === 'left' ? minimum(n).width
      : 'id' in n ? 0 : Math.max(0, ...n.children.map(leftMinimum))
    const left = Math.max(this.options.sideSize('left', viewport), leftMinimum(tree))
    return Math.max(1, viewport.width - left)
  }
  private dragFloor(side: DockSide, min: number, tree: LayoutNode): number {
    if (side !== 'right' || !this.rightOwner) return min
    const viewport = { width: this.viewport.clientWidth, height: this.viewport.clientHeight }
    const floor = Math.round(this.rightSpan(viewport, tree) * this.rightOwner.min)
    return Math.max(min, Math.min(this.sideTarget(side, viewport, tree), floor))
  }
  private sideTarget(side: DockSide, viewport: LayoutBox, tree: LayoutNode): number {
    const regular = this.options.sideSize(side, viewport)
    const owner = this.rightOwner
    if (side !== 'right' || !owner || !this.visible(side)) return regular
    const span = this.rightSpan(viewport, tree)
    const target = Math.round(span * Math.min(owner.max, Math.max(owner.min, owner.fraction)))
    // Leave the minimum width of every main split intact, even when the window shrinks.
    const needed = requestedMinimum(tree, { left: viewport.width - span, right: regular }).width
    const room = regular + Math.max(0, viewport.width - needed)
    return Math.min(room, Math.max(owner.resized ? RESIZABLE_MIN : regular, target))
  }
  private commitSide(side: DockSide, width: number, tree: LayoutNode): void {
    const owner = this.rightOwner
    if (side !== 'right' || !owner) return this.options.didResize(side, width)
    const span = this.rightSpan({ width: this.viewport.clientWidth, height: this.viewport.clientHeight }, tree)
    owner.fraction = Math.max(owner.min, Math.min(owner.max, width / span))
    owner.resized = true
    owner.commit(owner.fraction)
  }
  private divider(sash: HTMLElement, tree: LayoutNode | null) {
    const split = sash.closest('.dv-split-view-container')
    const ids = this.api.groups.filter(g => g.panels.length && split?.contains(g.element)).map(g => g.id).sort().join(',')
    const axis = split?.classList.contains('dv-horizontal') ? 'width' : 'height'
    const find = (n: LayoutNode): LayoutBranch | null => 'id' in n ? null : n.axis === axis && leafIds(n).sort().join(',') === ids ? n : n.children.map(find).find(Boolean) ?? null
    const branch = tree ? find(tree) : null
    const index = [...sash.parentElement!.children].indexOf(sash)
    const adjacent = branch?.children.slice(index, index + 2) ?? []
    const side = sides.find(side => adjacent.some(c => nodeLocation(c) === side) && branch && nodeLocation(branch) !== side && (side === 'bottom' ? axis === 'height' : axis === 'width')) ?? null
    const node = side ? adjacent.find(c => nodeLocation(c) === side) : undefined
    const sign = node && adjacent.indexOf(node) === 0 ? 1 : -1
    return { branch, side, node, axis, sign } as const
  }
  private syncDividers(tree: LayoutNode): void {
    const enabled = this.options.elastic('left') || this.options.elastic('right')
    for (const sash of this.viewport.querySelectorAll<HTMLElement>(enabled ? '.dv-sash' : '[data-lcl-elastic]')) {
      const { side, node } = this.divider(sash, tree)
      if (!side || !node || !this.options.elastic(side) || !this.visible(side)) {
        if (sash.dataset.lclElastic) {
          delete sash.dataset.lclElastic
          for (const attr of ['tabindex', 'role', 'aria-label', 'aria-orientation', 'aria-valuenow']) sash.removeAttribute(attr)
        }
        continue
      }
      sash.dataset.lclElastic = side
      sash.tabIndex = 0
      sash.setAttribute('role', 'separator')
      sash.setAttribute('aria-orientation', 'vertical')
      sash.setAttribute('aria-label', engineTr(side === 'left' ? 'lcl.mobile.leftPanel' : 'lcl.mobile.rightPanel'))
      const rects = leafIds(node).map(id => this.rendered.get(id)!)
      const width = Math.max(...rects.map(r => r.x + r.width)) - Math.min(...rects.map(r => r.x))
      sash.setAttribute('aria-valuenow', String(Math.round(100 * width / this.extent.width)))
    }
  }
  private onKey = (e: KeyboardEvent): void => {
    if (this.sideDrag?.elastic && e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation(); this.abortSideDrag(); return
    }
    if (this.dragging || e.altKey || e.metaKey || e.ctrlKey || !(e.target instanceof HTMLElement) ||
        !e.target.dataset.lclElastic || !this.viewport.contains(e.target)) return
    const tree = this.readTree()
    const { side, node, sign, branch } = this.divider(e.target, tree)
    if (!tree || !side || !node || !branch || !this.options.elastic(side) || !this.visible(side)) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); e.stopPropagation(); if (!e.repeat) this.options.toggle(side)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); e.stopPropagation()
      const min = this.dragFloor(side, minimum(node).width, tree)
      // During a return the rendered width can still be outside either stop.
      const start = this.frame ? this.sideTarget(side, { width: this.viewport.clientWidth, height: this.viewport.clientHeight }, tree) : node.size.width
      const { max } = this.dragBounds({ tree, branch, side, min, axis: 'width', start })
      const width = Math.min(max, Math.max(min, start + sign * (e.key === 'ArrowRight' ? 12 : -12)))
      if (width !== start) this.commitSide(side, width, tree)
      this.refresh(false)
    }
  }
  private pointerDown = (e: PointerEvent): void => {
    if (!(e.target instanceof Element) || !e.target.closest('.dv-sash') || e.button !== 0) return
    if (this.sideDrag) {
      // One sidebar gesture at a time: a second finger never takes over (or orphans) the held sash.
      if (e.pointerId !== this.sideDrag.pointerId) { e.stopPropagation(); return }
      this.abortSideDrag() // Same pointer pressing again: the earlier gesture lost its release.
    }
    const interrupted = !!this.frame
    this.cancel(); this.dragging = true
    this.clippedContent.clear() // An interrupted open/close no longer owns any content size.
    this.dragStart = new Map(this.api.groups.map(g => [g.id, box(g)]))
    const sash = e.target.closest<HTMLElement>('.dv-sash')!
    const tree = this.readTree()
    const { branch, side, node, axis, sign } = this.divider(sash, tree)
    this.dragKey = branch?.key ?? null
    this.dragSide = side
    this.viewport.dataset.layoutPhase = 'transition' // Expensive Views refit once the drag settles (viewLayout contract).
    if (tree && branch && node && this.dragSide && this.visible(this.dragSide)) {
      if (axis === 'width') this.prepareWidths(this.dragStart)
      // A sidebar sash requests that sidebar's size; it is not a trade with one neighbour. Dockview would hand the whole
      // delta to the adjacent Main View and release would then re-split Main, so the gesture stays here and each frame is final.
      e.stopPropagation()
      // Settled sizing never goes below RESIZABLE_MIN, so the gesture must not preview or commit narrower legal widths.
      const floor = this.dragFloor(this.dragSide, Math.max(minimum(node).width, RESIZABLE_MIN), tree)
      const elastic = this.options.elastic(this.dragSide) ? new SidebarDrag(node.size.width, floor) : undefined
      if (elastic) e.preventDefault() // Suppress native mouse/drag events over draggable rows.
      const rect = this.viewport.getBoundingClientRect()
      const origin = axis === 'width' ? e.clientX : e.clientY
      this.sideDrag = { side: this.dragSide, axis, sign, origin, pos: origin, elastic, interrupted: !!elastic && interrupted,
        start: node.size[axis], min: elastic ? floor : minimum(node)[axis], zoom: (this.viewport.offsetWidth && rect.width / this.viewport.offsetWidth) || 1, tree, branch, sash, pointerId: e.pointerId }
      let captured = false
      try { sash.setPointerCapture(e.pointerId); captured = sash.hasPointerCapture(e.pointerId) } catch { /* synthetic pointer */ }
      sash.dataset.lclDragging = ''
      const data = document.documentElement.dataset
      data.lclSashDrag = axis === 'width' ? 'col' : 'row'
      if (!captured) data.lclSashFallback = data.lclSashDrag
      window.addEventListener('pointermove', this.sideMove, true)
      sash.addEventListener('lostpointercapture', this.pointerUp)
      return
    }
    // Splits inside one region keep Dockview's native drag; content follows its groups every frame.
    cancelAnimationFrame(this.overlayFrame)
    const follow = (): void => { if (!this.dragging || this.disposed) { this.overlayFrame = 0; return } this.updateOverlays(); this.overlayFrame = requestAnimationFrame(follow) }
    this.overlayFrame = requestAnimationFrame(follow)
  }
  private sideMove = (e: PointerEvent): void => {
    const d = this.sideDrag
    if (!d || e.pointerId !== d.pointerId) return
    const pos = d.axis === 'width' ? e.clientX : e.clientY
    // Crossing the fold threshold and coming partway back in the same frame
    // must preserve the closed state until the full reopen threshold is reached.
    if (d.elastic) { this.dragTo(pos); return }
    d.pos = pos
    if (this.dragFrame === null) this.dragFrame = requestAnimationFrame(() => {
      this.dragFrame = null
      if (this.sideDrag === d) this.dragTo(d.pos)
    })
  }
  private dragBounds(d: { tree: LayoutNode; branch: LayoutBranch; side: DockSide; axis: 'width' | 'height'; min: number; start: number; interrupted?: boolean }) {
    const viewport = { width: this.viewport.clientWidth, height: this.viewport.clientHeight }
    const others = Object.fromEntries(sides.map(s => [s, s === d.side ? 0 : this.sideTarget(s, viewport, d.tree)]))
    // Room inside the branch holding this sash once its other regions keep their minimums and the other sidebars their
    // sizes; parallel branches (a stacked sidebar beside a bottom panel) don't count. A canvas that already scrolls keeps
    // the current size reachable instead of jumping to the floor on the first move.
    const minima = { ...others, [d.side]: d.min }
    const floor = solveLayout(d.tree, viewport, this.ratios, minima)
    const spans = leafIds(d.branch).map(id => floor.boxes.get(id)).filter((r): r is LayoutRect => !!r)
    const lo = Math.min(...spans.map(r => d.axis === 'width' ? r.x : r.y)), hi = Math.max(...spans.map(r => d.axis === 'width' ? r.x + r.width : r.y + r.height))
    // Grabbing during the return must not turn overshoot into permanent room.
    const prior = d.interrupted ? this.sideTarget(d.side, viewport, d.tree) : d.start
    const ceiling = Math.max(prior, d.min + hi - lo - requestedMinimum(d.branch, minima)[d.axis])
    const max = Math.max(d.min, d.side === 'right' && this.rightOwner
      ? Math.min(Math.round(ceiling), Math.round(this.rightSpan(viewport, d.tree) * this.rightOwner.max))
      : this.options.sideSize(d.side, viewport, Math.round(ceiling)))
    return { viewport, others, max, ceiling }
  }
  private dragTo(pos: number): void {
    const d = this.sideDrag
    if (!d) return
    d.pos = pos
    if (!this.viewport.clientWidth || !this.viewport.clientHeight) return
    const { elastic } = d
    const { viewport, others, max, ceiling } = this.dragBounds(d)
    const raw = d.start + (pos - d.origin) * d.sign / d.zoom
    let tree = d.tree, width: number
    if (elastic) {
      elastic.move(raw, max, performance.now(), foldEase, reducedMotion())
      width = elastic.width
      tree = previewTree(tree, d.side, width, d.min, max)
      for (const group of this.api.groups) if (location(group) === d.side) {
        if (width < d.min) this.clippedContent.set(group.id, { width: d.min })
        else this.clippedContent.delete(group.id)
      }
      if (elastic.animating && !this.frame) this.frame = requestAnimationFrame(() => {
        this.frame = 0
        if (this.sideDrag === d) this.dragTo(d.pos)
      })
    } else {
      const requested = Math.round(Math.min(ceiling, Math.max(d.min, raw)))
      width = this.options.sideSize(d.side, viewport, requested)
    }
    const target = solveLayout(tree, viewport, this.ratios, { ...others, [d.side]: width })
    // Keep the full commit when the shell resizes or the elastic preview exceeds its limits.
    const stable = target.size.width === this.extent.width && target.size.height === this.extent.height
      && (!elastic || (width >= d.min && width <= max))
    this.apply(tree, target.boxes, target.size, stable ? 'frame' : 'direct')
  }
  private onBlur = (): void => {
    if (this.sideDrag?.elastic) this.abortSideDrag()
  }
  private abortSideDrag = (): void => {
    if (!this.sideDrag) return
    this.resetDrag()
    this.refresh(true)
  }
  private resetDrag(): void {
    this.dragging = false
    this.dragKey = null; this.dragSide = null
    this.dragStart.clear()
    this.endSideDrag()
    cancelAnimationFrame(this.overlayFrame); this.overlayFrame = 0
  }
  private endSideDrag(): void {
    this.releaseWidths()
    const d = this.sideDrag
    if (!d) return
    if (this.dragFrame !== null) cancelAnimationFrame(this.dragFrame)
    this.dragFrame = null
    if (d.elastic) this.cancel()
    this.sideDrag = null
    window.removeEventListener('pointermove', this.sideMove, true)
    d.sash.removeEventListener('lostpointercapture', this.pointerUp)
    try { if (d.sash.hasPointerCapture(d.pointerId)) d.sash.releasePointerCapture(d.pointerId) } catch { /* already released */ }
    delete d.sash.dataset.lclDragging
    delete document.documentElement.dataset.lclSashDrag
    delete document.documentElement.dataset.lclSashFallback
  }
  private pointerUp = (e?: Event): void => {
    if (!this.dragging) return
    if (this.sideDrag && e instanceof PointerEvent && e.pointerId !== this.sideDrag.pointerId) return // another finger lifted
    const d = this.sideDrag
    if (d?.elastic) {
      if (!(e instanceof PointerEvent) || e.type !== 'pointerup' || !this.viewport.contains(d.sash)) { this.abortSideDrag(); return }
      if (e.clientX !== d.pos) this.dragTo(e.clientX)
      const { closed, commit, animating, width } = d.elastic
      const moved = d.pos !== d.origin || closed || animating
      this.resetDrag()
      if (closed && this.visible(d.side)) this.options.toggle(d.side)
      // Pushing against a viewport ceiling that already caps the shown width is not a new preference:
      // saving it would overwrite a wider remembered width that returns once the window grows.
      else if (moved && commit !== undefined && Math.abs(commit - d.start) > 2) this.commitSide(d.side, commit, d.tree)
      const settling = !closed && (commit === undefined || Math.abs(width - commit) > 0.5)
      this.refresh(animating || settling, animating
        ? { duration: d.elastic.remaining, ease: foldEase }
        : { duration: settleDuration, ease: settleEase })
      return
    }
    // A release can precede the scheduled paint. Persist the last move, never a
    // synthetic pointercancel/lostpointercapture event's default coordinates.
    if (d && this.dragFrame !== null) this.dragTo(d.pos)
    this.dragging = false
    this.endSideDrag()
    cancelAnimationFrame(this.overlayFrame); this.overlayFrame = 0
    const moved = this.api.groups.some(g => { const before = this.dragStart.get(g.id); return before && (Math.abs(before.width - g.api.width) > 0.5 || Math.abs(before.height - g.api.height) > 0.5) })
    this.dragStart.clear()
    const saved = this.ratios
    this.ratios = {}; this.readTree(true)
    const changed = this.dragKey ? this.ratios[this.dragKey] : undefined
    this.ratios = saved
    if (moved && this.dragKey && changed && !this.dragSide) this.ratios[this.dragKey] = changed
    this.dragKey = null // Only the branch whose sash was dragged replaces the person's ratios.
    this.rendered = new Map(this.api.groups.map(g => [g.id, box(g)]))
    if (moved) this.options.didResize(this.dragSide)
    this.dragSide = null
    this.refresh(false)
  }
  private reassert = (): void => {
    this.reassertFrame = 0
    if (this.sideDrag) { this.dragTo(this.sideDrag.pos); return } // The shell's squeeze must never reach release as a user size.
    if (!this.ready || this.disposed || this.applying || this.dragging || this.frame || !this.rendered.size) return
    if (Math.abs(this.api.width - this.extent.width) < 0.5 && Math.abs(this.api.height - this.extent.height) < 0.5) return
    const tree = this.readTree()
    if (tree) this.apply(tree, new Map(this.rendered), this.extent)
  }
  /** Queue synchronous compound changes once, before the next paint. */
  request(): void {
    if (this.suspension) { this.suspendedRequest = true; return }
    if (!this.ready || this.applying || this.dragging || this.queued || this.disposed) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      if (this.suspension) { this.suspendedRequest = true; return }
      if (!this.disposed) this.refresh(true)
    })
  }
  setVisible(side: DockSide, visible: boolean, done?: () => void): void {
    if (this.sideDrag?.elastic) this.resetDrag()
    this.intent.set(side, visible)
    if (done) this.completions.set(side, done)
    if (visible) for (const g of this.api.groups) if (location(g) === side && !g.api.isVisible) g.api.setVisible(true)
    this.request()
  }
  /** Explicit opens in a parked group reveal it, using the same transaction as the +/toggle path. */
  reveal(side: DockSide): void { if (!this.visible(side)) this.setVisible(side, true) }
  exportRatios(): LayoutRatios { return structuredClone(this.ratios) }
  restoreRatios(value: unknown, sidebars?: Partial<Record<DockSide, { visible: boolean }>>): void {
    if (sidebars) for (const side of sides) {
      const visible = sidebars[side]?.visible ?? false
      this.intent.set(side, visible)
      for (const g of this.api.groups) if (location(g) === side) g.api.setVisible(visible)
    }
    this.ratios = {}
    if (value && typeof value === 'object' && !Array.isArray(value)) for (const [key, weights] of Object.entries(value)) {
      if (Array.isArray(weights) && weights.length <= 100 && weights.every(w => typeof w === 'number' && Number.isFinite(w) && w >= 0) && weights.some(w => w > 0)) this.ratios[key] = weights
    }
    this.request()
  }
  private readTree(capture = false): LayoutNode | null {
    const grid = this.api.toJSON().grid
    if (!grid?.root) return null
    const nextKeys = new Set<string>()
    const walk = (n: typeof grid.root, axis: 'width' | 'height'): LayoutNode | null => {
      if (Array.isArray(n.data)) {
        const children = n.data.map(c => walk(c, axis === 'width' ? 'height' : 'width')).filter((c): c is LayoutNode => !!c)
        if (!children.length) return null
        const key = `${axis}(${children.map(nodeKey).join(',')})`
        const size = { width: axis === 'width' ? children.reduce((s, c) => s + c.size.width, 0) : Math.max(...children.map(c => c.size.width)),
          height: axis === 'height' ? children.reduce((s, c) => s + c.size.height, 0) : Math.max(...children.map(c => c.size.height)) }
        nextKeys.add(key)
        if (capture || !this.ratios[key] || this.ratios[key].length !== children.length || (this.rendered.size && !this.skipMotion && !this.activeRatioKeys.has(key))) {
          const childKeys = children.map(nodeKey), weights = children.map(c => Math.max(1, c.size[axis]))
          const flexibleKeys = children.filter(c => { const loc = nodeLocation(c); return !(axis === 'width' ? loc === 'left' || loc === 'right' : loc === 'bottom') }).map(nodeKey)
          // A sidebar insertion/removal can change a branch key while its Main children survive.
          // Transfer their remembered proportions, never seed them from a clamped viewport.
          const candidates = capture ? [] : [...this.ratioBranches].filter(([old, b]) => b.axis === axis && this.ratios[old] && this.activeRatioKeys.has(old))
            .map(([old, b]) => ({ old, children: b.children, shared: flexibleKeys.filter(k => b.children.includes(k)) }))
            .filter(b => b.shared.length >= 2 && b.shared.length === flexibleKeys.length).sort((a, b) => b.shared.length - a.shared.length)
          const prior = candidates[0]
          if (prior) {
            const priorTotal = prior.shared.reduce((sum, k) => sum + this.ratios[prior.old][prior.children.indexOf(k)], 0)
            const currentTotal = prior.shared.reduce((sum, k) => sum + weights[childKeys.indexOf(k)], 0)
            if (priorTotal > 0) for (const k of prior.shared) weights[childKeys.indexOf(k)] = currentTotal * this.ratios[prior.old][prior.children.indexOf(k)] / priorTotal
          }
          this.ratios[key] = weights
        }
        this.ratioBranches.set(key, { axis, children: children.map(nodeKey) })
        return { key, axis, children, size }
      }
      const g = this.api.getGroup(n.data.id)
      if (!g || !g.panels.length) return null
      const loc = location(g), hints = g.panels.map(p => layoutHints(getView(p.params?.__type)?.layout, loc))
      const size = box(g)
      if (this.ready && !this.skipMotion && !this.rendered.has(g.id)) {
        const declarations = g.panels.map(p => getView(p.params?.__type)?.layout)
        if (declarations.some(h => h?.preferredWidth)) size.width = Math.max(...hints.map(h => h.preferredWidth))
        if (declarations.some(h => h?.preferredHeight)) size.height = Math.max(...hints.map(h => h.preferredHeight))
      }
      return { id: g.id, loc, visible: loc === 'main' ? g.api.isVisible : this.visible(loc as DockSide), size,
        min: { width: Math.max(...hints.map(v => v.minWidth)), height: Math.max(...hints.map(v => v.minHeight)) } }
    }
    const tree = walk(grid.root, grid.orientation === 'HORIZONTAL' ? 'width' : 'height')
    this.activeRatioKeys = nextKeys
    return tree
  }
  refresh(animate = true, motion?: { duration: number; ease(t: number): number }): void {
    if (!this.ready || this.disposed || this.dragging || this.applying || this.suspension) return
    animate = animate && !this.skipMotion
    const tree = this.readTree()
    this.skipMotion = false
    if (!tree) return
    // client sizes are logical CSS pixels, including under application zoom.
    const viewport = { width: this.viewport.clientWidth, height: this.viewport.clientHeight }
    if (!viewport.width || !viewport.height) return
    const target = solveLayout(tree, viewport, this.ratios, Object.fromEntries(sides.map(s => [s, this.sideTarget(s, viewport, tree)])))
    const signature = JSON.stringify([...target.boxes]) + JSON.stringify(target.size)
    if (signature === this.targetSignature && this.rendered.size && !this.completions.size) { this.updateOverlays(); return }
    this.targetSignature = signature
    this.cancel(false); const generation = this.generation
    const finish = (): void => {
      this.frame = 0
      this.releaseWidths()
      this.apply(tree, target.boxes, target.size, 'final')
      this.syncDividers(tree)
      this.viewport.dataset.layoutPhase = 'settled'
      const callbacks = [...this.completions.values()]; this.completions.clear(); callbacks.forEach(f => f())
      this.options.settled()
    }
    // 功能栏和窗口缩放已有自己的进度，这里直接跟随它们的实际宽度。
    if (!animate || reducedMotion()) return finish()
    const start = this.rendered, startExtent = this.extent.width ? this.extent : target.size
    const from = new Map<string, LayoutRect>()
    for (const [id, rect] of target.boxes) {
      const prior = start.get(id)
      if (prior || !start.size) { from.set(id, prior ?? rect); continue }
      const g = this.api.getGroup(id)!, loc = location(g)
      // A new split grows on its own split axis; a new side grows from the corresponding edge.
      const current = box(g)
      const parentAxis = (n: LayoutNode): string | undefined => 'id' in n ? undefined : n.children.some(c => 'id' in c && c.id === id) ? n.axis : n.children.map(parentAxis).find(Boolean)
      const collapsed = { ...current, ...(loc === 'bottom' || (loc === 'main' && parentAxis(tree) === 'height') ? { height: 0 } : { width: 0 }) }
      from.set(id, collapsed)
    }
    // Entering/leaving content keeps its readable dimensions behind the moving boundary.
    // Existing neighbours really reflow; there is no scaled or crossfaded content layer.
    this.clippedContent = new Map([...target.boxes].map(([id, b]) => {
      const a = from.get(id)!, prior = this.clippedContent.get(id)
      return [id, { ...(!a.width || !b.width || prior?.width ? { width: Math.max(a.width, b.width, prior?.width ?? 0) } : {}), ...(!a.height || !b.height || prior?.height ? { height: Math.max(a.height, b.height, prior?.height ?? 0) } : {}) }]
    }))
    const different = [...target.boxes].some(([id, r]) => Math.abs(r.width - from.get(id)!.width) > 0.5 || Math.abs(r.height - from.get(id)!.height) > 0.5)
    if (!different) return finish()
    const style = getComputedStyle(this.viewport)
    const token = style.getPropertyValue('--collapse-duration').trim()
    const duration = motion?.duration ?? (Math.max(0, parseFloat(token) * (token.endsWith('ms') ? 1 : 1000)) || 200)
    const curve = style.getPropertyValue('--collapse-ease').match(/cubic-bezier\(([^)]+)\)/)?.[1].split(',').map(Number) ?? [0.32, 0.72, 0, 1]
    const ease = motion?.ease ?? bezier(curve)
    this.prepareWidths(from, target.boxes)
    this.viewport.dataset.layoutPhase = 'transition'
    const started = performance.now()
    const tick = (now: number): void => {
      if (generation !== this.generation || this.disposed) return
      if (!(duration > 0) || now - started >= duration) return finish()
      const k = ease(Math.max(0, (now - started) / duration))
      const boxes = new Map([...target.boxes].map(([id, b]) => { const a = from.get(id)!; return [id, { x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), width: mix(a.width, b.width, k), height: mix(a.height, b.height, k) }] }))
      this.apply(tree, boxes, { width: mix(startExtent.width, target.size.width, k), height: mix(startExtent.height, target.size.height, k) }, 'frame', true)
      this.frame = requestAnimationFrame(tick)
    }
    tick(started)
  }
  private apply(tree: LayoutNode, boxes: Map<string, LayoutRect>, size: LayoutBox, phase: 'frame' | 'final' | 'direct' = 'direct', holdConstraints = false): void {
    this.applying = true
    try {
      // The first and final pass, activation and structural changes reconcile every parked tab.
      // In between, only the active panel in each group can acquire new bounds.
      const moving = !!this.sideDrag || (phase === 'frame' && this.frameConstraints.size > 0)
      this.canvas.style.width = `${size.width}px`; this.canvas.style.height = `${size.height}px`
      for (const [id, r] of boxes) {
        const group = this.api.getGroup(id)
        if (!group) continue
        const previous = this.frameConstraints.get(id)
        const constraints: { minimumWidth?: number; maximumWidth?: number; minimumHeight?: number; maximumHeight?: number } = {}
        if (!previous || Math.abs(previous.width - r.width) > 0.25) {
          constraints.minimumWidth = r.width; constraints.maximumWidth = r.width
        }
        if (!previous || Math.abs(previous.height - r.height) > 0.25) {
          constraints.minimumHeight = r.height; constraints.maximumHeight = r.height
        }
        if (Object.keys(constraints).length) {
          group.api.setConstraints(constraints)
          this.frameConstraints.set(id, { width: r.width, height: r.height })
        }
      }
      this.api.layout(size.width, size.height, true)
      // Dockview's setSize triggers another layout of every sibling, even for
      // the same size. Intermediate frames only need corrections. Always commit
      // final proportions on release.
      for (const [id, r] of boxes) {
        const group = this.api.getGroup(id)?.api
        if (group && phase !== 'frame') {
          group.setSize({ width: r.width, height: r.height })
        }
      }
      if (!holdConstraints) {
        const release = (n: LayoutNode): void => {
          if ('id' in n) this.api.getGroup(n.id)?.api.setConstraints({ minimumWidth: n.visible ? n.min.width : 0, minimumHeight: n.visible ? n.min.height : 0, maximumWidth: Number.MAX_SAFE_INTEGER, maximumHeight: Number.MAX_SAFE_INTEGER })
          else n.children.forEach(release)
        }
        release(tree)
        this.frameConstraints.clear()
      }
      this.rendered = boxes; this.extent = size
      if (phase === 'final') {
        for (const g of this.api.groups) {
          const loc = location(g)
          if (loc !== 'main' && !this.visible(loc as DockSide)) g.api.setVisible(false)
        }
        // 解除临时尺寸约束后分隔条才恢复可拖动，此时再一次性对齐内容。
        this.api.layout(size.width, size.height, true)
        this.clippedContent.clear()
      }
      this.updateOverlays(moving)
    } finally { this.applying = false }
  }
  /** Dockview 7 always-renderer positions in physical pixels on a later RAF. Keep its stable
   * containers, but own their logical-pixel geometry in the same frame as their native groups.
   * CSS properties are non-inheriting: heavy View subtrees are not restyled by every frame. */
  updateOverlays(moving = false): void {
    // Read all native group geometry before writing any overlay styles. Updating
    // data-lcl-visible also wakes each View's layout observer, even for equal values.
    // A new sidebar briefly divides the grid into equal columns. Keep the last
    // horizontal bounds until the first layout frame, but sync tab focus immediately.
    const insertingSide = !this.applying && !this.dragging && this.rendered.size > 0 && this.api.groups.some(group => {
      if (this.rendered.has(group.id) || group.api.location.type !== 'grid') return false
      const loc = location(group)
      return loc === 'left' || loc === 'right'
    })
    const roots = new Map<HTMLElement, { rect: DOMRect; zoom: number }>()
    const slots: Array<{
      overlay: HTMLElement; group: LayoutGroup; groupEl: HTMLElement; visible: boolean; active: boolean
      minWidth?: number; minHeight?: number; bounds?: { x: number; y: number; w: number; h: number }
    }> = []
    const panels = moving ? this.api.groups.map(g => g.activePanel) : this.api.panels
    for (const panel of panels) {
      if (!panel) continue
      const overlay = panel.view.content.element.closest<HTMLElement>('.dv-render-overlay')
      if (!overlay) continue
      const group = panel.group
      const visible = panel.api.isVisible
      // A parked tab owns no geometry. Reconcile it on first hide, group moves and activation.
      if (!visible && overlay.dataset.lclVisible === 'false' && overlay.inert &&
        overlay.dataset.lclGroup === group.id && overlay.dataset.lclLoc === location(group)) continue
      const clipped = visible ? this.clippedContent.get(group.id) : undefined
      const reference = visible ? group.element.querySelector<HTMLElement>('.dv-content-container') : null
      let bounds, minHeight
      if (reference && overlay.parentElement) {
        const parent = overlay.parentElement
        let root = roots.get(parent)
        if (!root) {
          const rect = parent.getBoundingClientRect(), width = parent.offsetWidth
          root = { rect, zoom: (width && rect.width / width) || 1 }
          roots.set(parent, root)
        }
        const r = reference.getBoundingClientRect()
        bounds = { x: (r.left - root.rect.left) / root.zoom, y: (r.top - root.rect.top) / root.zoom, w: r.width / root.zoom, h: r.height / root.zoom }
        const prior = insertingSide && this.rendered.get(group.id)
        if (prior) {
          // Preserve fractional pixels under UI zoom. A newly activated tab has
          // no current bounds of its own, so use the group's last layout.
          const painted = overlay.dataset.lclVisible === 'true' && overlay.dataset.lclGroup === group.id
          bounds.x = prior.x
          bounds.w = (painted && parseFloat(overlay.style.getPropertyValue('--lcl-panel-w'))) || prior.width
        }
        if (clipped?.height) {
          // A fractional group height minus rounded clientHeight makes the terminal refit on every frame.
          const header = group.element.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)')
          const css = getComputedStyle(overlay)
          minHeight = Math.max(0, clipped.height - (header?.offsetHeight ?? 0) - (parseFloat(css.paddingTop) || 0) - (parseFloat(css.paddingBottom) || 0))
        }
      }
      slots.push({ overlay, group, groupEl: group.element, visible, active: visible && this.api.activePanel === panel, minWidth: clipped?.width, minHeight, bounds })
    }
    const join = this.paperJoin(slots)
    for (const { overlay, group, groupEl, visible, active, minWidth, minHeight, bounds } of slots) {
      const content = overlay.firstElementChild as HTMLElement | null
      const j = join.get(overlay) ?? 0
      if (overlay.style.getPropertyValue('--lcl-join') !== String(j)) {
        overlay.style.setProperty('--lcl-join', String(j)); content?.style.setProperty('--lcl-join', String(j))
        overlay.toggleAttribute('data-lcl-join', j > 0)
      }
      if (content) {
        content.style.minWidth = minWidth ? `${minWidth}px` : ''
        content.style.minHeight = minHeight == null ? '' : `${minHeight}px`
      }
      const data = overlay.dataset, loc = location(group)
      // The stable overlay lives outside the native group. Clip it too, or a zero-width
      // sidebar can still paint its entire readable child across the document.
      const preview = this.sideDrag?.side === loc ? this.sideDrag.elastic : null
      const clip = !!minWidth && (loc === 'left' || loc === 'right') && this.options.elastic(loc)
      overlay.toggleAttribute('data-lcl-clip', clip)
      const folding = preview?.closed ?? (clip && overlay.hasAttribute('data-lcl-folding') && !this.visible(loc as DockSide))
      overlay.toggleAttribute('data-lcl-folding', folding)
      if (data.lclGroup !== group.id) data.lclGroup = group.id
      if (data.lclLoc !== loc) data.lclLoc = loc
      if (groupEl.dataset.lclLoc !== loc) groupEl.dataset.lclLoc = loc // sashAffordance 按它认右栏也是纸
      if (data.lclVisible !== String(visible)) data.lclVisible = String(visible)
      if (data.lclActive !== String(active)) data.lclActive = String(active)
      const inert = !visible || folding
      if (overlay.inert !== inert) overlay.inert = inert
      if (!bounds) continue
      for (const [name, value] of Object.entries(bounds)) {
        const key = `--lcl-panel-${name}`, next = `${value}px`
        if (overlay.style.getPropertyValue(key) !== next) overlay.style.setProperty(key, next)
      }
      // Dockview hides a new overlay until its own next-frame placement. A panel rebuilt under the same id inside
      // that frame never gets one: the pending placement stays bound to the removed element and blocks a new
      // request, so the View stays blank until the next resize. Geometry is already owned here; reveal it.
      if (overlay.style.visibility === 'hidden') { overlay.style.visibility = ''; overlay.style.pointerEvents = '' }
    }
  }
  /** 右栏并进主区的纸(12-19 用户定方案 B,DESIGN §6):主区格的右缘贴着右栏左缘(竖向有重叠)时,按右栏此刻的宽度
   *  收掉主区纸右侧的内缩和圆角:join = 右栏宽 ÷ 主区卡内缩量,钳到 0..1。开合补间、弹性折叠每帧都经这里,
   *  纸的右外缘在任何一帧都落在「右栏右缘 − 内缩」上,不跳。右栏收起(不可见)= 0 = 现状。分屏只有最右那格接。 */
  private paperJoin(slots: Array<{ overlay: HTMLElement; group: LayoutGroup; visible: boolean; bounds?: { x: number; y: number; w: number; h: number } }>): Map<HTMLElement, number> {
    const out = new Map<HTMLElement, number>()
    // 弹性折叠预览(data-lcl-folding)里右栏纸正在淡出:主区纸先回原样,不留一条没有纸接着的方角
    const rights = slots.filter(s => s.visible && s.bounds && s.bounds.w > 0 && location(s.group) === 'right' && !s.overlay.hasAttribute('data-lcl-folding') && !isPlaceholderSide(s.group)).map(s => s.bounds!)
    if (!rights.length) return out
    const raw = parseFloat(getComputedStyle(this.viewport).getPropertyValue('--lcl-card-inset'))
    const inset = Number.isFinite(raw) && raw >= 0 ? raw : 8
    for (const { overlay, group, visible, bounds: m } of slots) {
      if (!visible || !m || location(group) !== 'main') continue
      const r = rights.find(b => Math.abs(m.x + m.w - b.x) <= 2 && m.y < b.y + b.h && b.y < m.y + m.h)
      if (r) out.set(overlay, inset > 0 ? Math.round(Math.min(1, r.w / inset) * 1000) / 1000 : 1)
    }
    return out
  }
  dispose(): void {
    this.disposed = true; this.cancel(); this.endSideDrag(); cancelAnimationFrame(this.overlayFrame); cancelAnimationFrame(this.reassertFrame); this.observer.disconnect(); this.subscriptions.forEach(s => s.dispose())
    this.viewport.removeEventListener('pointerdown', this.pointerDown, true)
    window.removeEventListener('keydown', this.onKey, true)
    window.removeEventListener('blur', this.onBlur)
    window.removeEventListener('pointerup', this.pointerUp, true); window.removeEventListener('pointercancel', this.pointerUp, true)
    this.panelSubscriptions.forEach(s => s.dispose()); this.panelSubscriptions.clear()
    const completions = [...this.completions.values()]; this.completions.clear(); completions.forEach(done => done())
    coordinators.delete(this.api)
  }
}
/** CSS cubic-bezier evaluated by x, not by its parameter. */
export function bezier(points: number[]): (x: number) => number {
  const [x1, y1, x2, y2] = points.length === 4 && points.every(Number.isFinite) ? points : [0.32, 0.72, 0, 1]
  const curve = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3
  return x => { let lo = 0, hi = 1; for (let i = 0; i < 16; i++) { const t = (lo + hi) / 2; if (curve(t, x1, x2) < x) lo = t; else hi = t } return curve((lo + hi) / 2, y1, y2) }
}
