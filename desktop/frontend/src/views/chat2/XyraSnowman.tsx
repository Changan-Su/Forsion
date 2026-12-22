import React, { useLayoutEffect, useRef } from 'react'
import { reducedMotion } from './freshLayout'
import { ART, FRAME_MS, nextClock, paint, type Clock } from './xyraSnowmanClock'

/** 站在输入卡上沿堆雪人的 Xyra。放进 Composer2 的 perch 插槽；纯装饰，不接指针、不进无障碍树。
 *  随空状态一起淡出（EmptyState2 的 fadeTargets），样式在 chat2.css。 */
export const XyraSnowman: React.FC = () => {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => { // 首帧上屏前就画好
    const canvas = ref.current
    const g = canvas?.getContext('2d')
    if (!canvas || !g) return
    const img = g.createImageData(ART.W, ART.H)
    const card = canvas.closest('.t2c-card')
    let clock: Clock = { frame: 0, snow: 0 }
    let still: boolean | null = null // 上一次画的是不是静止帧
    let timer: ReturnType<typeof setInterval> | undefined
    let inView = true

    const draw = (): void => {
      const now = reducedMotion()
      if (now && still) return
      still = now
      paint(img.data, clock, now)
      g.putImageData(img, 0, 0)
    }
    const tick = (): void => {
      if (!reducedMotion()) clock = nextClock(clock, !!card?.querySelector<HTMLTextAreaElement>('.t2c-ta')?.value)
      draw()
    }
    // 窗口藏起来或这个 View 不在屏上时停表；回来从停下的那一帧接着走
    const sync = (): void => {
      const run = inView && !document.hidden
      if (run && timer === undefined) timer = setInterval(tick, FRAME_MS)
      else if (!run && timer !== undefined) { clearInterval(timer); timer = undefined }
    }
    draw()
    sync()
    document.addEventListener('visibilitychange', sync)
    const io = typeof IntersectionObserver === 'undefined' ? null
      : new IntersectionObserver((es) => { inView = es[es.length - 1].isIntersecting; sync() })
    io?.observe(canvas)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      io?.disconnect()
      if (timer !== undefined) clearInterval(timer)
    }
  }, [])
  return <canvas ref={ref} className="t2-xyra-snowman" width={ART.W} height={ART.H} aria-hidden="true" />
}
