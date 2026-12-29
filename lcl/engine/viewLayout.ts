/** Geometry notifications for expensive content (PDF, canvas, editors and plugin DOM).
 * Views may resize cheap chrome during a transition and refit expensive content once settled.
 * This is opt-in: the engine constrains and coordinates every View without registration changes. */
export interface ViewLayoutState {
  width: number
  height: number
  visible: boolean
  compact: boolean
  phase: 'transition' | 'settled'
}
export interface ViewLayoutHandle {
  getSnapshot(): Readonly<ViewLayoutState>
  subscribe(listener: (state: Readonly<ViewLayoutState>) => void): () => void
}
export function createViewLayout(): ViewLayoutHandle & { attach(el: HTMLElement): () => void } {
  let state: ViewLayoutState = { width: 0, height: 0, visible: false, compact: true, phase: 'settled' }
  const listeners = new Set<(state: Readonly<ViewLayoutState>) => void>()
  // A View may read snapshots without subscribing. Once requested, keep them current until detach.
  let requested = false
  let pending: (() => void) | undefined
  const getSnapshot = () => {
    requested = true
    pending?.()
    return state
  }
  return {
    getSnapshot,
    subscribe(listener) {
      const initial = getSnapshot()
      listeners.add(listener)
      listener(initial)
      return () => { listeners.delete(listener) }
    },
    attach(el) {
      let disconnect: (() => void) | undefined
      const observe = () => {
        pending = undefined
        const viewport = el.closest<HTMLElement>('.wb-workspace-viewport'), overlay = el.closest<HTMLElement>('.dv-render-overlay')
        const update = () => {
          const width = el.clientWidth, height = el.clientHeight
          const visible = overlay ? overlay.dataset.lclVisible === 'true' : (el.checkVisibility?.() ?? el.getClientRects().length > 0)
          const phase = viewport?.dataset.layoutPhase === 'transition' ? 'transition' : 'settled'
          if (state.width === width && state.height === height && state.visible === visible && state.phase === phase) return
          state = Object.freeze<ViewLayoutState>({ width, height, visible, compact: width < 480, phase })
          for (const listener of listeners) { try { listener(state) } catch (error) { console.error('[lcl] View layout listener', error) } }
        }
        const resize = new ResizeObserver(update); resize.observe(el)
        const attributes = new MutationObserver(update)
        if (viewport) attributes.observe(viewport, { attributes: true, attributeFilter: ['data-layout-phase'] })
        if (overlay) attributes.observe(overlay, { attributes: true, attributeFilter: ['data-lcl-visible'] })
        disconnect = () => { resize.disconnect(); attributes.disconnect() }
        update()
      }
      if (requested) observe()
      else pending = observe
      return () => {
        if (pending === observe) pending = undefined
        disconnect?.()
        listeners.clear()
      }
    },
  }
}
