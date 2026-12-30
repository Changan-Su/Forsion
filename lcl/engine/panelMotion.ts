/** 动效主题只决定面板轮廓和时序。展开、收回和中途换向共用同一个控制器。 */
import { animatePanel, bezierProgress, curve, emergeDroplet, fadePanel, type Droplet, type DropletOptions } from './droplet'
import { zoomOf } from './menuAnchor'
import { reducedMotion } from './spring'

export type MotionThemeId = 'genesis' | 'droplet' | 'stretch' | 'glide'
export const MOTION_THEME_IDS: readonly MotionThemeId[] = ['genesis', 'droplet', 'stretch', 'glide']

/** 当前动效主题(宿主写在 <html data-motion-theme>;没写 = Genesis)。 */
export function motionTheme(): MotionThemeId {
  const v = typeof document === 'undefined' ? '' : document.documentElement.dataset.motionTheme ?? ''
  return (MOTION_THEME_IDS as readonly string[]).includes(v) ? (v as MotionThemeId) : 'genesis'
}

export function fadeScaleOpen(source: HTMLElement, panel: HTMLElement, opts: DropletOptions = {}): Droplet {
  return fadePanel(panel, opts.settled, reducedMotion() ? undefined : source)
}

type Box = { x: number; y: number; w: number; h: number }
const surface = 'cubic-bezier(0.22, 1, 0.36, 1)'
export function easeOf(css: string): (x: number) => number {
  return bezierProgress(css) ?? bezierProgress(surface)!
}

// 每个采样点的进度只和曲线有关。缩放、换源或面板尺寸改变时只重算几何。
let cached: { css: string; steps: { offset: number; far: number; sides: number }[] } | undefined
function stretchSteps(css: string) {
  if (cached?.css === css) return cached.steps
  const ease = easeOf(css)
  const steps = Array.from({ length: 33 }, (_, i) => {
    const offset = i / 32
    return { offset, far: ease(offset / 0.78), sides: ease((offset - 0.2) / 0.8) }
  })
  cached = { css, steps }
  return steps
}

/** 拉伸的远端先走，侧边从源与面板重叠的那一段撑到全宽。 */
export function stretchOpen(source: HTMLElement, panel: HTMLElement, opts: DropletOptions = {}): Droplet {
  if (reducedMotion() || typeof panel.animate !== 'function' || !panel.parentElement) return fadePanel(panel, opts.settled)
  const steps = stretchSteps(curve('--ease-surface', surface))
  const sourceRadius = parseFloat(getComputedStyle(source).borderTopLeftRadius) || 8
  return animatePanel(source, panel, opts, (s, pr, pz, z, panelRadius) => {
    const p: Box = { x: pr.left, y: pr.top, w: pr.width, h: pr.height }
    const radius = panelRadius * pz, r0 = Math.min(radius, sourceRadius * zoomOf(source))
    const dir = pr.left >= s.right - 1 ? 'r' : pr.right <= s.left + 1 ? 'l' : pr.top >= s.bottom - 1 ? 'd' : 'u'
    const horiz = dir === 'r' || dir === 'l'
    const lo = horiz ? p.y : p.x, hi = horiz ? p.y + p.h : p.x + p.w
    const slo = horiz ? s.top : s.left, shi = horiz ? s.bottom : s.right
    let a0 = Math.max(lo, slo), b0 = Math.min(hi, shi)
    const min = 8 * pz
    if (b0 - a0 < min) { const c = Math.min(hi - min / 2, Math.max(lo + min / 2, (slo + shi) / 2)); a0 = c - min / 2; b0 = c + min / 2 }
    const thick0 = Math.min(10 * pz, horiz ? p.w : p.h)
    const boxAt = (f: number, v: number): Box & { r: number } => {
      const a = a0 + (lo - a0) * v, b = b0 + (hi - b0) * v
      const len = thick0 + ((horiz ? p.w : p.h) - thick0) * f
      const r = Math.min(r0 + (radius - r0) * v, (b - a) / 2, len / 2)
      if (dir === 'r') return { x: p.x, y: a, w: len, h: b - a, r }
      if (dir === 'l') return { x: p.x + p.w - len, y: a, w: len, h: b - a, r }
      if (dir === 'd') return { x: a, y: p.y, w: b - a, h: len, r }
      return { x: a, y: p.y + p.h - len, w: b - a, h: len, r }
    }
    return steps.map(({ offset, far, sides }) => {
      const b = boxAt(far, sides)
      const top = (b.y - p.y) / z, left = (b.x - p.x) / z
      const right = (p.x + p.w - b.x - b.w) / z, bottom = (p.y + p.h - b.y - b.h) / z
      return { offset, clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round ${b.r / z}px)` }
    })
  })
}

/** 按当前动效主题展开面板。用法同 emergeDroplet:面板挂上、定好位之后调,收时 `await d.retract()` 再卸载,卸载时 `d.cancel()`。 */
export function openPanel(source: HTMLElement, panel: HTMLElement, opts: DropletOptions = {}): Droplet {
  const theme = motionTheme()
  if (theme === 'stretch') return stretchOpen(source, panel, opts)
  if (theme === 'glide') return fadeScaleOpen(source, panel, opts)
  return emergeDroplet(source, panel, opts)
}
