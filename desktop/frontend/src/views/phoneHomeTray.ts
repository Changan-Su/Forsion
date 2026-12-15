import { useLayoutEffect, useRef, useState } from 'react'
import { motion } from '../theme/motionTokens'

type Stop = 'closed' | 'mid' | 'high'
type Drag = { start: number; height: number; zoom: number; min: number; max: number; active: boolean }

/** A short deliberate swipe crosses one stop. A longer one can pass the middle stop. */
export function trayStop(from: Stop, travel: number, height: number, mid: number): Stop {
  if (Math.abs(travel) < 30) return from
  if (travel > 0) return from === 'closed' && height < mid + 44 ? 'mid' : 'high'
  return from === 'high' && height > mid - 44 ? 'mid' : 'closed'
}

/** Keep the input pinned. Measure once at pickup, never in the move loop. The sheet alone
 * changes height, the list scrolls natively until a new downward stroke starts at its top. */
export function usePhoneHomeTray(focused: boolean, hasRows: boolean, still: boolean, closeInput: () => void) {
  const tray = useRef<HTMLDivElement>(null)
  const [stop, setStop] = useState<Stop>('mid')
  const [moving, setMoving] = useState(false)
  const animation = useRef<Animation | null>(null)
  const blockClick = useRef(false)
  const cancelDrag = useRef<(() => void) | null>(null)
  const previous = useRef<number | null>(null)
  const middle = useRef(0)
  const full = hasRows && !focused && (moving || stop === 'high')
  const go = (next: Stop) => {
    if (stop !== next && tray.current && previous.current === null) {
      previous.current = tray.current.offsetHeight
      if (stop === 'mid') middle.current = previous.current
    }
    setStop(next)
  }

  useLayoutEffect(() => {
    const el = tray.current!
    const home = el.closest<HTMLElement>('.hp-root')!
    home.toggleAttribute('data-tray-open', full)
    if (!hasRows) setStop('mid')
    const before = previous.current
    previous.current = null
    animation.current?.cancel()
    if (!moving && before !== null && !still && el.animate) {
      const after = el.offsetHeight
      const distance = Math.min(1, Math.abs(after - before) / Math.max(1, middle.current))
      const min = motion.ms('instant')
      const duration = Math.round(min + (motion.ms('phone-tray') - min) * distance)
      if (before !== after) animation.current = el.animate(
        [{ height: before + 'px' }, { height: after + 'px' }],
        { duration, easing: motion.css('surface') },
      )
    }
    return () => { home.removeAttribute('data-tray-open') }
  }, [full, moving, stop, focused, still, hasRows])

  const close = useRef(closeInput)
  close.current = closeInput
  useLayoutEffect(() => {
    if (!focused && !moving && stop === 'mid') return
    const back = (event: Event) => {
      const el = tray.current
      if (event.defaultPrevented || !el?.getClientRects().length || el.closest('[inert], [aria-hidden="true"], .hp-layer-focused')) return
      if (document.querySelector('.dialog-overlay, .ctx-menu, dialog[open], .hp-wallpaper-sheet')) return
      event.preventDefault()
      if ((event as CustomEvent).detail?.probe) return
      cancelDrag.current?.()
      if (focused) close.current()
      else go('mid')
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) back(event) }
    window.addEventListener('forsion:mobile-back', back)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('forsion:mobile-back', back)
      window.removeEventListener('keydown', key)
    }
  }, [focused, moving, stop])

  useLayoutEffect(() => {
    if (!hasRows || focused) { setMoving(false); return }
    const el = tray.current!
    const grip = el.querySelector<HTMLButtonElement>('.hp-continue-title')!
    const list = el.querySelector<HTMLElement>('.hp-continue-list')!
    const stack = el.closest<HTMLElement>('.hp-stack')!
    let drag: Drag | undefined
    let pointer: number | undefined
    let frame = 0
    let height = 0
    const start = (y: number) => {
      // Freeze at the displayed height when a new stroke takes over a settling tray.
      if (animation.current?.playState === 'running' || animation.current?.pending) animation.current.pause()
      const zoom = stack.getBoundingClientRect().height / stack.offsetHeight || 1
      const min = el.offsetHeight - list.offsetHeight
      if (stop === 'mid' && !animation.current?.pending && animation.current?.playState !== 'running') middle.current = el.offsetHeight
      drag = { start: y, height: el.offsetHeight, zoom, min, max: stack.offsetHeight, active: false }
    }
    const move = (y: number) => {
      if (!drag) return
      const dy = drag.start - y
      if (!drag.active) {
        if (Math.abs(dy) < 5) return
        drag.active = true
        animation.current?.cancel()
        el.style.height = drag.height + 'px'
        setMoving(true)
      }
      height = Math.min(drag.max, Math.max(drag.min, drag.height + dy / drag.zoom))
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        el.style.height = height + 'px'
      })
    }
    const finish = (cancel: boolean) => {
      if (!drag) return
      if (!drag.active && animation.current?.playState === 'paused') animation.current.play()
      if (drag.active) {
        blockClick.current = pointer !== undefined
        cancelAnimationFrame(frame)
        frame = 0
        previous.current = height
        el.style.removeProperty('height')
        if (!cancel) setStop(trayStop(stop, (height - drag.height) * drag.zoom, height * drag.zoom, middle.current * drag.zoom))
        setMoving(false)
      }
      drag = undefined
      pointer = undefined
    }
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || drag) return
      blockClick.current = false
      pointer = e.pointerId
      grip.setPointerCapture(e.pointerId)
      start(e.clientY)
    }
    const slide = (e: PointerEvent) => { if (pointer === e.pointerId) move(e.clientY) }
    const up = (e: PointerEvent) => { if (pointer === e.pointerId) finish(e.type !== 'pointerup') }
    const click = (e: MouseEvent) => {
      if (drag) return
      if (blockClick.current && e.detail) { blockClick.current = false; return }
      go(stop === 'high' ? 'mid' : 'high')
    }
    const touch = (e: TouchEvent) => {
      if (pointer !== undefined) return
      if (e.touches.length !== 1 || list.scrollTop > 0) { finish(true); return }
      start(e.touches[0].clientY)
    }
    const pull = (e: TouchEvent) => {
      if (!drag || pointer !== undefined) return
      if (e.touches.length !== 1) return finish(true)
      const y = e.touches[0].clientY
      if (!e.cancelable || (!drag.active && (y < drag.start || list.scrollTop > 0))) { finish(true); return }
      e.preventDefault()
      move(y)
    }
    const lift = (e: TouchEvent) => { if (pointer === undefined) finish(e.type === 'touchcancel') }
    const cancel = () => finish(true)
    cancelDrag.current = cancel
    grip.addEventListener('pointerdown', down)
    grip.addEventListener('pointermove', slide)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
    grip.addEventListener('lostpointercapture', up)
    grip.addEventListener('click', click)
    list.addEventListener('touchstart', touch, { passive: true })
    list.addEventListener('touchmove', pull, { passive: false })
    list.addEventListener('touchend', lift)
    list.addEventListener('touchcancel', lift)
    window.addEventListener('resize', cancel)
    window.addEventListener('blur', cancel)
    return () => {
      cancelDrag.current = null
      window.removeEventListener('blur', cancel)
      cancelAnimationFrame(frame)
      el.style.removeProperty('height')
      grip.removeEventListener('pointerdown', down)
      grip.removeEventListener('pointermove', slide)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', up)
      grip.removeEventListener('lostpointercapture', up)
      grip.removeEventListener('click', click)
      list.removeEventListener('touchstart', touch)
      list.removeEventListener('touchmove', pull)
      list.removeEventListener('touchend', lift)
      list.removeEventListener('touchcancel', lift)
      window.removeEventListener('resize', cancel)
    }
  }, [hasRows, focused, stop])
  return { tray, full, stop, moving }
}
