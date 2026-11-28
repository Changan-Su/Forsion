import { useEffect, useRef } from 'react'
import { reducedMotion } from '@lcl/engine'
import { tooltipSurface } from '@lcl/engine/hoverSurface'

const READ_DELAY_MS = 350
const MIN_SCROLL_MS = 450
const SCROLL_MS_PER_PX = 26
let stopActiveLabel: (() => void) | undefined

/** A fixed-width label inside a model button. Hover and keyboard focus belong to the entire button. */
export function ModelNameLabel({ text, className = '' }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const label = ref.current
    const inner = label?.firstElementChild
    const trigger = label?.closest<HTMLElement>('button, .composer-chip--readonly')
    if (!label || !inner || !trigger) return

    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let hovered = false
    let timer: number | undefined
    let animation: Animation | undefined
    let width = 0
    const focused = () => trigger.matches(':focus-visible')
    // Read only after interaction. Measuring on mount forced the entire chat to lay out.
    const overflow = () => label.clientWidth && getComputedStyle(label).whiteSpace === 'nowrap'
      ? label.scrollWidth - label.clientWidth : 0
    const clearScroll = () => {
      window.clearTimeout(timer)
      animation?.cancel()
      animation = undefined
      label.classList.remove('is-scrolling')
    }
    const restart = () => {
      clearScroll()
      if (reducedMotion()) {
        const spec = {
          className: 'model-name-tip',
          fill: (tip: HTMLDivElement) => {
            if (overflow() <= 1) return false
            tip.textContent = text
            return true
          },
        }
        if (focused()) tooltipSurface.focus(trigger, spec)
        else tooltipSurface.enter(trigger, spec)
      } else {
        tooltipSurface.drop(trigger)
        timer = window.setTimeout(() => {
          const distance = overflow()
          if (distance <= 1 || reducedMotion()) return
          const offset = getComputedStyle(label).direction === 'rtl' ? distance : -distance
          label.classList.add('is-scrolling')
          animation = inner.animate(
            [{ transform: 'translateX(0)' }, { transform: `translateX(${offset}px)` }],
            { duration: Math.max(MIN_SCROLL_MS, distance * SCROLL_MS_PER_PX), fill: 'forwards' },
          )
        }, READ_DELAY_MS)
      }
    }
    const observer = new ResizeObserver(() => {
      if (width === label.clientWidth) return
      width = label.clientWidth
      restart()
    })
    const stop = () => {
      if (stopActiveLabel !== stop) return
      stopActiveLabel = undefined
      observer.disconnect()
      clearScroll()
      tooltipSurface.drop(trigger)
    }
    const start = () => {
      if (trigger.matches(':disabled') || stopActiveLabel === stop) return
      stopActiveLabel?.()
      stopActiveLabel = stop
      width = label.clientWidth
      observer.observe(label)
      restart()
    }
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      hovered = true
      start()
    }
    const leave = () => { hovered = false; if (!focused()) stop() }
    const focus = () => { if (focused()) start() }
    const blur = () => { if (!hovered) stop() }
    const onPreferenceChange = () => { if (stopActiveLabel === stop) restart() }

    trigger.addEventListener('pointerenter', enter)
    trigger.addEventListener('pointerleave', leave)
    trigger.addEventListener('focus', focus)
    trigger.addEventListener('blur', blur)
    preference.addEventListener('change', onPreferenceChange)
    focus()
    return () => {
      stop()
      trigger.removeEventListener('pointerenter', enter)
      trigger.removeEventListener('pointerleave', leave)
      trigger.removeEventListener('focus', focus)
      trigger.removeEventListener('blur', blur)
      preference.removeEventListener('change', onPreferenceChange)
    }
  }, [text])
  return <span ref={ref} className={`model-name ${className}`}><span className="model-name-text">{text}</span></span>
}
