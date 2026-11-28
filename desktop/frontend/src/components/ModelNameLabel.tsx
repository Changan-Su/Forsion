import { useEffect, useRef } from 'react'
import { reducedMotion } from '@lcl/engine'
import { tooltipSurface } from '@lcl/engine/hoverSurface'
import { subscribeMotionTheme } from '../theme/motionTheme'

const READ_DELAY_MS = 350
const MIN_SCROLL_MS = 450
const SCROLL_MS_PER_PX = 26
type LabelReveal = { start: () => void; stop: () => void }
let pointerLabel: LabelReveal | undefined
let keyboardLabel: LabelReveal | undefined
let activeLabel: LabelReveal | undefined

function setActiveLabel(next: LabelReveal | undefined) {
  if (next === activeLabel) return
  activeLabel?.stop()
  activeLabel = next
  next?.start()
}

/** A fixed-width label inside a model button. Hover and keyboard focus belong to the entire button. */
export function ModelNameLabel({ text, className = '', detail }: { text: string; className?: string; detail?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const label = ref.current
    const inner = label?.firstElementChild
    const trigger = label?.closest<HTMLElement>('button, .composer-chip--readonly')
    if (!label || !inner || !trigger) return

    let timer: number | undefined
    let animation: Animation | undefined
    let progress: number | null = null
    let width = 0
    let nativeTitle: string | null = null
    let unsubscribeMotion: (() => void) | undefined
    // Read only after interaction. Measuring on mount forced the entire chat to lay out.
    const overflow = () => label.clientWidth && getComputedStyle(label).whiteSpace === 'nowrap'
      ? label.scrollWidth - label.clientWidth : 0
    const clearScroll = () => {
      window.clearTimeout(timer)
      animation?.cancel()
      animation = undefined
      label.classList.remove('is-scrolling')
    }
    const animate = (distance: number, at = 0) => {
      const offset = getComputedStyle(label).direction === 'rtl' ? distance : -distance
      const duration = Math.max(MIN_SCROLL_MS, distance * SCROLL_MS_PER_PX)
      label.classList.add('is-scrolling')
      animation = inner.animate(
        [{ transform: 'translateX(0)' }, { transform: `translateX(${offset}px)` }],
        { duration, fill: 'forwards' },
      )
      animation.currentTime = duration * at
      progress = at
    }
    const restoreTitle = () => {
      if (nativeTitle !== null && trigger.getAttribute('title') === '') trigger.setAttribute('title', nativeTitle)
      nativeTitle = null
    }
    const restart = () => {
      clearScroll()
      progress = null
      if (reducedMotion()) {
        if (trigger.getAttribute('title')) {
          nativeTitle = trigger.getAttribute('title')
          trigger.setAttribute('title', '')
        }
        const spec = {
          className: 'model-name-tip',
          fill: (tip: HTMLDivElement) => {
            if (overflow() <= 1) return false
            tip.textContent = text
            if (detail) {
              const note = document.createElement('div')
              note.textContent = detail
              tip.append(note)
            }
            return true
          },
        }
        if (keyboardLabel === reveal) tooltipSurface.focus(trigger, spec)
        else tooltipSurface.enter(trigger, spec)
      } else {
        restoreTitle()
        tooltipSurface.drop(trigger)
        timer = window.setTimeout(() => {
          const distance = overflow()
          if (distance <= 1 || reducedMotion()) return
          animate(distance)
        }, READ_DELAY_MS)
      }
    }
    const observer = new ResizeObserver(() => {
      if (activeLabel !== reveal) return
      if (width === label.clientWidth) return
      width = label.clientWidth
      if (progress === null) return
      progress = animation?.effect?.getComputedTiming().progress ?? progress
      clearScroll()
      const distance = overflow()
      if (distance > 1) animate(distance, progress)
    })
    const reveal: LabelReveal = {
      start() {
        width = label.clientWidth
        observer.observe(label)
        let reduce = reducedMotion()
        unsubscribeMotion = subscribeMotionTheme(() => {
          const next = reducedMotion()
          if (next === reduce) return
          reduce = next
          restart()
        })
        restart()
      },
      stop() {
        unsubscribeMotion?.()
        observer.disconnect()
        clearScroll()
        restoreTitle()
        tooltipSurface.drop(trigger)
      },
    }
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || trigger.matches(':disabled') || overflow() <= 1) return
      pointerLabel = reveal
      setActiveLabel(reveal)
    }
    const leave = () => {
      if (pointerLabel !== reveal) return
      pointerLabel = undefined
      if (activeLabel === reveal) setActiveLabel(keyboardLabel)
    }
    const focus = () => {
      if (!trigger.matches(':focus-visible') || overflow() <= 1) return
      keyboardLabel = reveal
      setActiveLabel(reveal)
    }
    const blur = () => {
      if (keyboardLabel !== reveal) return
      keyboardLabel = undefined
      if (activeLabel === reveal) setActiveLabel(pointerLabel)
    }
    const press = () => tooltipSurface.drop(trigger)

    trigger.addEventListener('pointerenter', enter)
    trigger.addEventListener('pointerleave', leave)
    trigger.addEventListener('click', press)
    trigger.addEventListener('focus', focus)
    trigger.addEventListener('blur', blur)
    focus()
    return () => {
      if (pointerLabel === reveal) pointerLabel = undefined
      if (keyboardLabel === reveal) keyboardLabel = undefined
      if (activeLabel === reveal) setActiveLabel(pointerLabel ?? keyboardLabel)
      trigger.removeEventListener('pointerenter', enter)
      trigger.removeEventListener('pointerleave', leave)
      trigger.removeEventListener('click', press)
      trigger.removeEventListener('focus', focus)
      trigger.removeEventListener('blur', blur)
    }
  }, [text, detail])
  return <span ref={ref} className={`model-name ${className}`}><span className="model-name-text">{text}</span></span>
}
