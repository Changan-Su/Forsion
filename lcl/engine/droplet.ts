/** 液滴和拉伸都在面板的兄弟层上画底色与投影，用同一轮廓裁切真面板。
 *  滤镜不能包住面板，否则里面的 fixed 菜单会偏移。融球滤镜用 sRGB，避免暗色面板接手时变色。 */
import { UI_ZOOM_EVENT, zoomOf } from './menuAnchor'
import { reducedMotion } from './spring'
import { dropletFilter, FILTER_ID } from './dropletFilter'

export interface DropletOptions {
  /** 默认读面板底色。透明面板要传入绘制底色的伪元素（例如 ::before）的 background-color。 */
  color?: string
  /** 跳过流出,直接是接手后的样子(只为之后能倒放缩回这个源)。 */
  settled?: boolean
}

export interface Droplet {
  /** 倒放收回;resolve 时面板已缩成一滴、不可见,由调用方卸载。重复调用返回同一个 Promise。 */
  retract(): Promise<void>
  /** 立刻清场(不放动画):组件卸载、被别的面板顶掉时用。 */
  cancel(): void
  /** 倒放途中掉头成功返回 true，此时旧的 retract() 不再完成。 */
  reopen?(): boolean
}

const POURING = 'lcl-droplet-pouring'
const PAD = 24 // 液体层比源 + 面板的外接框大一圈:模糊和鼓起都不被裁

function ensureFilter(): void {
  if (document.getElementById(FILTER_ID)) return
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.position = 'absolute'
  svg.innerHTML = dropletFilter
  document.body.appendChild(svg)
}

// token 从 :root 读(base.css 一份),读不到用同值兜底 —— 引擎不依赖宿主的 motionTokens.ts。
const root = (): CSSStyleDeclaration => getComputedStyle(document.documentElement)
export function ms(name: string, fallback: number): number {
  const m = /^(-?[\d.]+)(ms|s)$/.exec(root().getPropertyValue(name).trim())
  return m ? parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1) : fallback
}
export const curve = (name: string, fallback: string): string => root().getPropertyValue(name).trim() || fallback

type Box = { x: number; y: number; w: number; h: number; r: number }
/** 「rgba(r, g, b, a)」→ 不透明色 + 透明度;认不出的格式原样、当不透明。 */
export function splitAlpha(color: string): { rgb: string; alpha: number } {
  const m = /^rgba?\(([^)]+)\)$/.exec(color.trim())
  if (!m) return { rgb: color, alpha: 1 }
  const p = m[1].split(/[\s,/]+/).filter(Boolean)
  if (p.length < 4) return { rgb: color, alpha: 1 }
  const a = p[3].endsWith('%') ? parseFloat(p[3]) / 100 : parseFloat(p[3])
  return Number.isFinite(a) && a < 1 ? { rgb: `rgb(${p[0]}, ${p[1]}, ${p[2]})`, alpha: Math.max(0, a) } : { rgb: color, alpha: 1 }
}

/** 圆角:百分比(头像 50%)按短边折成 px。 */
function radiusOf(el: HTMLElement, w: number, h: number): number {
  const v = getComputedStyle(el).borderTopLeftRadius.trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return 0
  return v.endsWith('%') ? (n / 100) * Math.min(w, h) : n
}

/** 液体层上按源的轮廓挖洞(局部 px):整层矩形 + 圆角矩形,evenodd 填充 = 中间透明。 */
function holeMask(W: number, H: number, b: Box): string {
  const { x, y, w, h } = b, r = Math.min(b.r, w / 2, h / 2)
  const rr = `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${W}' height='${H}'><path fill-rule='evenodd' d='M0 0H${W}V${H}H0Z${rr}'/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

const inset = (b: Box, p: Box, z: number): string =>
  `inset(${(b.y - p.y) / z}px ${(p.x + p.w - b.x - b.w) / z}px ${(p.y + p.h - b.y - b.h) / z}px ${(b.x - p.x) / z}px round ${b.r / z}px)`

/** cubic-bezier(x1, y1, x2, y2) → 进度函数;认不出(steps、linear(…)、关键字)返回 null。 */
export function bezierProgress(css: string): ((x: number) => number) | null {
  const m = /^cubic-bezier\(([^)]+)\)$/.exec(css.trim())
  if (!m) return null
  const [x1, y1, x2, y2] = m[1].split(',').map(Number)
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null
  const at = (a: number, b: number, t: number): number => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
  return (x) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0, hi = 1
    for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (at(x1, x2, mid) < x) lo = mid; else hi = mid }
    return at(y1, y2, (lo + hi) / 2)
  }
}

/** 同一段关键帧(offset 0.05 → 1)换曲线时的播放头换算:找新曲线上「长到同样几成」的那一刻,换完那一帧形状不变。
 *  0.05 之前是停在一滴的那段,原样;曲线认不出就不换算。 */
export function remapPlayhead(t: number, D: number, from: string, to: string): number {
  const f = bezierProgress(from), g = bezierProgress(to)
  const u = (t / D - 0.05) / 0.95
  if (!f || !g || !(u > 0)) return t
  if (u >= 1) return t
  const p = f(u)
  let lo = 0, hi = 1
  for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (g(mid) < p) lo = mid; else hi = mid }
  return D * (0.05 + 0.95 * (lo + hi) / 2)
}

export function motionRectChanged(a: DOMRect, b: DOMRect): boolean {
  return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)) > 0.5
}

export function observePanelGeometry(source: HTMLElement, panel: HTMLElement, sync: () => void): () => void {
  const observer = new ResizeObserver(sync)
  observer.observe(panel, { box: 'border-box' })
  observer.observe(source, { box: 'border-box' })
  window.addEventListener('resize', sync)
  window.addEventListener(UI_ZOOM_EVENT, sync)
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', sync)
    window.removeEventListener(UI_ZOOM_EVENT, sync)
  }
}

export function positionMotionLayer(layer: HTMLElement, x: number, y: number, width: number, height: number): number {
  const z = zoomOf(layer)
  Object.assign(layer.style, { left: `${x / z}px`, top: `${y / z}px`, width: `${width / z}px`, height: `${height / z}px` })
  // A transformed ancestor can establish a containing block even for fixed-position layers.
  const rect = layer.getBoundingClientRect()
  if (Math.abs(rect.left - x) > 0.5 || Math.abs(rect.top - y) > 0.5) {
    layer.style.left = `${(2 * x - rect.left) / z}px`
    layer.style.top = `${(2 * y - rect.top) / z}px`
  }
  return z
}

/** display: contents 没有可动画的盒子。一次遍历收齐可见层的元素和样式，写动画前先读完整批。 */
function panelContent(panel: Element) {
  const rows: { el: HTMLElement; style: CSSStyleDeclaration }[] = []
  function visit(parent: Element) {
    for (const el of Array.from(parent.children) as HTMLElement[]) {
      const style = getComputedStyle(el)
      if (style.display === 'contents') visit(el)
      else rows.push({ el, style })
    }
  }
  visit(panel)
  return rows
}

function driftToward(s: DOMRect, p: DOMRect): { x: number; y: number } {
  const y = s.top >= p.bottom - 1 ? 4 : s.bottom <= p.top + 1 ? -4 : 0
  const x = y ? 0 : s.left >= p.right - 1 ? 4 : s.right <= p.left + 1 ? -4 : 0
  return { x, y }
}

/** 液滴收起的前 30% 内文字向源移动 4px 并淡出。拉伸只淡出，持续 65%。 */
export function fadePanelContentOut(children: HTMLElement[], opacity: number[], time: number, duration: number, drift: { x: number; y: number } = { x: 0, y: 0 }, ratio = 0.65): Animation[] {
  // 方向反转可能发生在延迟内，关键帧的 offset 必须始终在 [0, 1]。
  const k = ratio * time / duration
  const offset = Number.isFinite(k) ? Math.min(1, Math.max(0, k)) : 0
  const moves = drift.x !== 0 || drift.y !== 0
  const away = moves ? { translate: `${drift.x}px ${drift.y}px`, scale: '0.98' } : {}
  const home = moves ? { translate: '0 0', scale: '1' } : {}
  // 无 DOM(单测)读不到 :root 的 token,用同值兜底
  const ease = typeof getComputedStyle === 'function' ? curve('--ease-exit', 'cubic-bezier(0.4, 0, 1, 1)') : 'cubic-bezier(0.4, 0, 1, 1)'
  return children.map((child, i) => child.animate(
    [{ opacity: opacity[i], ...home, ...(moves ? { easing: ease } : {}) }, { opacity: 0, offset, ...away }, { opacity: 0, ...away }],
    { duration: duration * 0.7 },
  ))
}

/** 只有平移主题传入源按钮。减少动态效果时只改变透明度，保留面板自己的缩放。 */
export function fadePanel(panel: HTMLElement, settled = false, source?: HTMLElement): Droplet {
  panel.style.visibility = ''
  if (typeof panel.animate !== 'function') return {
    async retract() { panel.style.visibility = 'hidden' },
    cancel() { panel.style.visibility = '' },
  }
  const origin = panel.style.transformOrigin
  if (source) {
    const s = source.getBoundingClientRect(), p = panel.getBoundingClientRect()
    const x = p.left >= s.right - 1 ? 'left' : p.right <= s.left + 1 ? 'right' : 'center'
    const y = p.top >= s.bottom - 1 ? 'top' : p.bottom <= s.top + 1 ? 'bottom' : 'center'
    panel.style.transformOrigin = `${x} ${y}`
  }
  const frame = (opacity: number, scale: string): Keyframe => source ? { opacity, scale } : { opacity }
  const current = (): Keyframe => {
    const style = getComputedStyle(panel)
    return frame(+style.opacity, style.scale === 'none' ? '1' : style.scale)
  }
  const enter = (from: Keyframe) => panel.animate([from, frame(1, '1')], source
    ? { duration: ms('--menu-enter-duration', 180), easing: curve('--menu-enter-ease', 'cubic-bezier(0.2, 0, 0.2, 1)') }
    : { duration: ms('--duration-fast', 150), easing: curve('--ease-calm', 'ease') })
  let motion = settled ? null : enter(frame(0, '0.985'))
  let closing: Promise<void> | null = null
  let dead = false
  return {
    retract() {
      if (closing) return closing
      if (dead) return Promise.resolve()
      const from = current()
      motion?.cancel()
      const exit = motion = panel.animate([from, frame(0, '0.99')], {
        duration: ms('--menu-exit-duration', 80),
        easing: source ? curve('--ease-exit', 'cubic-bezier(0.4, 0, 1, 1)') : curve('--ease-calm', 'ease'),
      })
      return closing = new Promise<void>((resolve) => {
        const done = (hide: boolean) => {
          if (exit !== motion) return // 掉头后旧的关闭请求不能卸载新面板。
          if (!dead && hide) panel.style.visibility = 'hidden'
          if (!dead && source) panel.style.transformOrigin = origin
          resolve()
        }
        exit.finished.then(() => done(true), () => done(false))
      })
    },
    cancel() {
      if (dead) return
      dead = true
      motion?.cancel()
      panel.style.visibility = ''
      if (source) panel.style.transformOrigin = origin
    },
    reopen() {
      if (dead || !closing || motion?.playState !== 'running') return false
      const from = current()
      closing = null
      motion.cancel()
      motion = enter(from)
      return true
    },
  }
}

/** 挂载并定位面板后调用。源与面板间距不超过 12px，液滴才能相连。
 *  等 retract() 完成再卸载。如果要复用隐藏的面板，先调 cancel() 恢复可见性。 */
export function emergeDroplet(source: HTMLElement, panel: HTMLElement, opts: DropletOptions = {}): Droplet {
  if (reducedMotion() || typeof panel.animate !== 'function' || !panel.parentElement) return fadePanel(panel, opts.settled)
  ensureFilter()
  return animatePanel(source, panel, opts)
}

type StretchFrames = (source: DOMRect, panel: DOMRect, panelZoom: number, zoom: number, radius: number) => Keyframe[]

export function animatePanel(source: HTMLElement, panel: HTMLElement, opts: DropletOptions, stretch?: StretchFrames): Droplet {
  panel.style.visibility = ''
  const D = stretch ? ms('--stretch-open-duration', 380) : ms('--droplet-duration', 420)
  const delay = D * (stretch ? 0.3 : 0.22)
  const surface = curve('--ease-surface', 'cubic-bezier(0.22, 1, 0.36, 1)')
  const calm = curve('--ease-calm', 'cubic-bezier(0.33, 1, 0.68, 1)')
  const exit = curve('--ease-exit', 'cubic-bezier(0.4, 0, 1, 1)')
  const back = curve('--droplet-retract-ease', 'cubic-bezier(0.65, 0, 0.35, 1)')
  let ease = surface
  let s = source.getBoundingClientRect()
  let pr = panel.getBoundingClientRect()
  const pcs = getComputedStyle(panel)
  const fill = splitAlpha(opts.color ?? pcs.backgroundColor)
  const radius = parseFloat(pcs.borderTopLeftRadius) || 12
  let pz = zoomOf(panel)
  const panelZ = parseInt(pcs.zIndex, 10) || 1
  const staticSource = !stretch && getComputedStyle(source).position === 'static'
  const layer = document.createElement('div')
  layer.className = stretch ? 'lcl-stretch' : 'lcl-droplet'
  layer.setAttribute('aria-hidden', 'true')
  layer.style.zIndex = String(panelZ - 1)
  if (fill.alpha < 1) layer.style.opacity = String(fill.alpha)
  panel.before(layer)
  const blob = (): HTMLElement => {
    const el = document.createElement('i')
    el.style.background = fill.rgb
    layer.appendChild(el)
    return el
  }
  const srcBlob = stretch ? null : blob()
  const body = blob()
  const srcWas = { position: source.style.position, zIndex: source.style.zIndex }
  if (staticSource) source.style.position = 'relative'
  if (srcBlob) source.style.zIndex = String(panelZ + 1)

  // 固定层的实际 zoom 可能和面板不同。两者相同时只生成一份裁切关键帧。
  const frames = (z: number): Keyframe[] => {
    if (stretch) return stretch(s, pr, pz, z, radius)
    const p: Box = { x: pr.left, y: pr.top, w: pr.width, h: pr.height, r: radius * pz }
    // 出口是源朝向面板的那条边的中点。
    const d = 18 * pz
    const right = pr.left >= s.right - 1, left = pr.right <= s.left + 1
    const ex = right ? s.right : left ? s.left : s.left + s.width / 2
    const ey = right || left ? s.top + s.height / 2 : pr.top >= s.bottom - 1 ? s.bottom : s.top
    const start = inset({ x: ex - d / 2, y: ey - d / 2, w: d, h: d, r: d / 2 }, p, z)
    return [{ clipPath: start, offset: 0 }, { clipPath: start, offset: 0.05, easing: ease }, { clipPath: inset(p, p, z), offset: 1 }]
  }
  let layerFrames: Keyframe[] = [], panelFrames: Keyframe[] = [], layerZoom = 1
  const setFrames = () => {
    layerFrames = frames(layerZoom)
    panelFrames = layerZoom === pz ? layerFrames : frames(pz)
  }
  const placeSurface = (initial = false) => {
    const a = srcBlob ? s : pr
    const x = Math.min(a.left, pr.left) - PAD, y = Math.min(a.top, pr.top) - PAD
    const width = Math.max(a.right, pr.right) + PAD - x, height = Math.max(a.bottom, pr.bottom) + PAD - y
    const z = layerZoom = positionMotionLayer(layer, x, y, width, height)
    const place = (el: HTMLElement, rect: DOMRect, r: number): void => {
      Object.assign(el.style, { left: `${(rect.left - x) / z}px`, top: `${(rect.top - y) / z}px`, width: `${rect.width / z}px`, height: `${rect.height / z}px`, borderRadius: `${r / z}px` })
    }
    place(body, pr, 0)
    if (srcBlob) {
      const srcR = (radiusOf(source, source.offsetWidth, source.offsetHeight) || 8) * zoomOf(source)
      place(srcBlob, s, srcR)
      // 源按钮在更低的层叠上下文里时，按按钮轮廓挖洞，让图标留在液体上方。
      if (initial) {
        layer.style.pointerEvents = 'auto'
        const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)
        layer.style.pointerEvents = ''
        if (hit && layer.contains(hit)) {
          Object.assign(layer.style, { maskSize: '100% 100%', maskRepeat: 'no-repeat' })
          layer.dataset.hole = ''
        }
      }
      if ('hole' in layer.dataset) {
        layer.style.maskImage = holeMask(width / z, height / z, { x: (s.left - x) / z, y: (s.top - y) / z, w: s.width / z, h: s.height / z, r: srcR / z })
      }
    }
    setFrames()
  }
  placeSurface(true)
  const swell = srcBlob?.animate(
    [{ transform: 'scale(0.7)', offset: 0, easing: calm }, { transform: 'scale(1.14)', offset: 0.14, easing: calm }, { transform: 'scale(1)', offset: 0.3, easing: exit }, { transform: 'scale(0)', offset: 0.6 }, { transform: 'scale(0)', offset: 1 }],
    { duration: D, fill: 'both' },
  )
  const timing: KeyframeAnimationOptions = { duration: D, fill: 'both' }
  const grow = body.animate(layerFrames, timing)
  let clip: Animation | null = null
  let content: Animation[] = []
  let handoff: Animation | undefined
  let edge: Animation | undefined
  let closing: Promise<void> | null = null
  let generation = 0
  let landed = false
  let dead = false

  const updateFrames = () => {
    ;(grow.effect as KeyframeEffect).setKeyframes(layerFrames)
    if (clip) (clip.effect as KeyframeEffect).setKeyframes(panelFrames)
  }
  const syncGeometry = () => {
    const nextPanel = panel.getBoundingClientRect(), nextSource = source.getBoundingClientRect(), nextZoom = zoomOf(panel)
    if (!motionRectChanged(pr, nextPanel) && !motionRectChanged(s, nextSource)
        && pz === nextZoom && layerZoom === zoomOf(layer)) return
    pr = nextPanel
    s = nextSource
    pz = nextZoom
    placeSurface()
    updateFrames()
  }
  const stopObserving = observePanelGeometry(source, panel, () => { if (!landed && !dead) syncGeometry() })
  const land = (showEdge: boolean) => {
    landed = true
    panel.classList.remove(POURING)
    clip?.cancel()
    clip = null
    layer.style.display = 'none'
    edge?.cancel()
    if (showEdge) edge = panel.animate([{ borderColor: 'transparent' }, {}], { duration: ms('--duration-fast', 150), easing: calm })
  }
  // 拉伸在终点交给真面板。液滴在 90% 时已经长满，不能等源按钮的动画结束。
  const handoffAt = (time: number) => {
    if (!stretch) {
      handoff = layer.animate([{ opacity: fill.alpha }, { opacity: fill.alpha }], { duration: D * 0.9 })
      handoff.currentTime = Math.min(time, D * 0.9)
    }
    const id = generation
    ;(handoff ?? grow).finished.then(() => {
      if (id === generation && !dead && !closing) land(true)
    }, () => {})
  }
  const reveal = (items: { el: HTMLElement; from: Keyframe }[], time: number, resume = false) => {
    const to = resume && !stretch ? { opacity: 1, translate: '0px 0px', scale: '1' } : { opacity: 1 }
    content = items.map(({ el, from }) => el.animate([from, to],
      { delay: Math.max(0, delay - time), duration: D * 0.3, easing: surface, fill: 'backwards' }))
  }
  if (opts.settled) {
    // 换源时面板已可见，保留倒放所需的两条动画即可。
    grow.finish()
    swell?.finish()
    land(false)
  } else {
    panel.classList.add(POURING)
    clip = panel.animate(panelFrames, timing)
    reveal(panelContent(panel).map(({ el }) => ({ el, from: { opacity: 0 } })), 0)
    handoffAt(0)
  }
  // 按当前轮廓换算播放头。源按钮保留自己的进度，调整速率以便和液体同时结束。
  const turn = (rate: number) => {
    const t = Math.min(D, Number(grow.currentTime ?? D))
    if (!swell) return t
    const next = rate < 0 ? back : surface
    const t2 = next === ease ? t : remapPlayhead(t, D, ease, next)
    if (next !== ease) {
      ease = next
      setFrames()
      updateFrames()
      grow.currentTime = t2
      if (clip) clip.currentTime = t2
    }
    const ts = Math.min(D, Math.max(0, Number(swell.currentTime ?? t)))
    // 液体还要走多久 = 剩下的路 / |rate|;鼓起按同样的时长走完自己剩下的路
    const liquidLeft = rate < 0 ? t2 : D - t2, swellLeft = rate < 0 ? ts : D - ts
    swell.playbackRate = liquidLeft > 1 && swellLeft > 0 ? rate * (swellLeft / liquidLeft) : rate
    return t2
  }
  let released = false
  const release = () => {
    if (released) return
    released = true
    stopObserving()
    if (srcBlob) {
      source.style.position = srcWas.position
      source.style.zIndex = srcWas.zIndex
    }
    layer.remove()
    clip?.cancel()
    clip = null
    panel.classList.remove(POURING)
  }
  return {
    cancel() {
      if (dead) return
      dead = true
      // 子菜单、视频和插件可以在同一棵树上播放自己的动画。
      for (const a of [grow, swell, edge, handoff, ...content]) a?.cancel()
      release()
      panel.style.visibility = ''
    },
    retract() {
      if (closing) return closing
      if (dead) return Promise.resolve()
      const rows = panelContent(panel)
      const opacity = rows.map(({ style }) => +style.opacity)
      layer.style.display = ''
      syncGeometry()
      handoff?.cancel()
      content.forEach(a => a.cancel())
      landed = false
      const time = Math.min(D, Number(grow.currentTime ?? D))
      const rate = -1 / 0.7
      panel.classList.add(POURING)
      // 展开途中收回时，裁切动画仍在原面板上，直接反向播放。
      const start = turn(rate)
      clip ??= panel.animate(panelFrames, timing)
      clip.currentTime = start
      if (stretch) grow.currentTime = start
      content = fadePanelContentOut(rows.map(({ el }) => el), opacity, time, D,
        stretch ? undefined : driftToward(s, pr), stretch ? 0.65 : 0.3)
      // 液滴换曲线时速率必须在同一帧改变，异步更新会沿原方向多走一帧。
      for (const a of [grow, clip]) {
        if (stretch) a.updatePlaybackRate(rate)
        else a.playbackRate = rate
        a.play()
      }
      swell?.play()
      const id = ++generation
      return closing = new Promise<void>((resolve) => {
        const done = (hide: boolean) => {
          if (id !== generation) return
          if (!dead) {
            if (hide) panel.style.visibility = 'hidden'
            release()
          }
          resolve()
        }
        grow.finished.then(() => done(true), () => done(false))
      })
    },
    reopen() {
      if (dead || !closing || !clip || grow.playState !== 'running') return false
      generation++
      closing = null
      const rows = panelContent(panel).map(({ el, style }) => ({
        el, from: stretch ? { opacity: +style.opacity } : {
          opacity: +style.opacity, translate: style.translate === 'none' ? '0px 0px' : style.translate,
          scale: style.scale === 'none' ? '1' : style.scale,
        },
      }))
      const time = turn(1)
      content.forEach(a => a.cancel())
      reveal(rows, time, true)
      // 同帧反向时播放头可能仍在终点，此时 play() 会从零重播。
      for (const a of [grow, clip]) {
        if (stretch) a.updatePlaybackRate(1)
        else a.playbackRate = 1
        if (a.playState === 'paused') a.play()
      }
      if (swell?.playState === 'paused') swell.play()
      handoffAt(time)
      return true
    },
  }
}
