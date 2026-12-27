import { land } from '@lcl/engine'

const DRAG_START_PX = 4
/** 起拖到松手的那一套(超过 4px 才抬起、跟手、Esc 取消、放不下 land 回原处)。Muse Space 简报的格子用它(views/museBrief)。 */
export function trackDrag(e: React.PointerEvent, el: HTMLElement, onMove: (ev: PointerEvent) => void, onDrop: () => boolean, cleanup: () => void): void {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
  e.preventDefault()
  const z = (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
  const x0 = e.clientX, y0 = e.clientY
  let lifted = false
  const move = (ev: PointerEvent): void => {
    if (!lifted) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START_PX) return
      lifted = true
      el.classList.add('hp-lifted')
    }
    el.style.translate = `${(ev.clientX - x0) / z}px ${(ev.clientY - y0) / z}px`
    onMove(ev)
  }
  const end = (commit: boolean): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', esc, true)
    const r = el.getBoundingClientRect()
    el.classList.remove('hp-lifted')
    el.style.translate = ''
    cleanup()
    if (!lifted || !commit || !onDrop()) land(el, { x: r.left, y: r.top })
  }
  const up = (): void => end(true)
  const cancel = (): void => end(false)
  const esc = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false) } }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', esc, true)
}
