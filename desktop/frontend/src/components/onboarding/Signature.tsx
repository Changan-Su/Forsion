import { Fragment, memo, useId, useLayoutEffect, useRef } from 'react'
import { useReducedMotionPref } from '../../theme/motionTheme'

// Pressure curves in a 600 × 200 lettering grid. Cubics end in the nib width.
type Stroke = [number, number, number, ...Array<[number, number, number, number, number, number, number]>]
const curves: Stroke[] = [
  [48, 88, 1.5, [10, 106, 30, 33, 119, 31, 6], [166, 29, 204, 50, 241, 18, 1]],
  [148, 31, 2, [129, 38, 114, 95, 97, 130, 16], [83, 159, 62, 178, 37, 168, 3], [15, 159, 31, 136, 49, 143, 1.3]],
  [62, 112, 1, [78, 92, 121, 101, 151, 89, 3], [159, 86, 166, 82, 167, 76, 0.8]],
  [
    200,
    92,
    1,
    [197, 73, 169, 84, 156, 116, 14],
    [139, 157, 166, 152, 187, 126, 3],
    [206, 103, 207, 78, 195, 83, 5],
    [186, 87, 197, 117, 232, 90, 2.5],
  ],
  [
    225,
    95,
    1,
    [231, 86, 236, 76, 232, 74, 6],
    [226, 71, 218, 81, 236, 88, 7],
    [250, 93, 252, 85, 246, 96, 11],
    [230, 127, 225, 155, 254, 130, 2.4],
    [267, 119, 283, 99, 297, 80, 2],
  ],
  [
    298,
    79,
    2,
    [289, 78, 281, 86, 290, 104, 10],
    [300, 123, 289, 143, 268, 144, 9],
    [249, 145, 252, 128, 264, 130, 2],
    [283, 133, 294, 154, 335, 93, 1.8],
  ],
  [340, 82, 2, [333, 88, 326, 103, 319, 119, 14], [306, 151, 329, 159, 365, 103, 2]],
  [
    402,
    88,
    1,
    [395, 73, 370, 87, 360, 117, 15],
    [345, 160, 383, 147, 397, 113, 3],
    [406, 94, 406, 79, 397, 83, 6],
    [383, 89, 400, 117, 434, 90, 2],
  ],
  [
    441,
    83,
    1,
    [435, 89, 418, 132, 414, 143, 14],
    [422, 122, 458, 76, 472, 83, 3.5],
    [485, 90, 445, 138, 463, 143, 10],
    [488, 153, 516, 90, 572, 94, 1.1],
  ],
  [346, 56, 12, [345, 58, 343, 61, 342, 63, 12]],
]
function trace(list: Stroke[]) {
  const points: Array<{ x: number; y: number; w: number; len: number; start?: boolean }> = []
  let total = 0
  for (const [x, y, w, ...pieces] of list) {
    let a = x,
      b = y,
      p = w
    points.push({ x: a, y: b, w: p, len: total, start: true })
    for (const [cx, cy, dx, dy, ex, ey, v] of pieces) {
      for (let i = 1; i <= 80; i++) {
        const t = i / 80,
          r = 1 - t,
          X = a * r * r * r + 3 * cx * t * r * r + 3 * dx * r * t * t + ex * t * t * t,
          Y = b * r * r * r + 3 * cy * t * r * r + 3 * dy * r * t * t + ey * t * t * t,
          prev = points[points.length - 1]
        total += Math.hypot(X - prev.x, Y - prev.y)
        points.push({ x: X, y: Y, w: p + (v - p) * t * t * (3 - 2 * t), len: total })
      }
      a = ex
      b = ey
      p = v
    }
  }
  return { points, total }
}
const scriptPath = trace(curves)
function brush(
  ctx: CanvasRenderingContext2D,
  { points, total }: ReturnType<typeof trace>,
  from: number,
  to: number,
  ink: CanvasGradient,
) {
  ctx.beginPath()
  let prev = null
  // Overlap same-winding quads and end caps to avoid seams along fast strokes.
  for (const p of points) {
    if (p.len > total * to) break
    if (p.len < total * from) continue
    if (prev && !p.start) {
      const vx = p.x - prev.x,
        vy = p.y - prev.y,
        len = Math.hypot(vx, vy) || 1,
        nx = -vy / (2 * len),
        ny = vx / (2 * len)
      ctx.moveTo(prev.x + nx * prev.w, prev.y + ny * prev.w)
      ctx.lineTo(prev.x - nx * prev.w, prev.y - ny * prev.w)
      ctx.lineTo(p.x - nx * p.w, p.y - ny * p.w)
      ctx.lineTo(p.x + nx * p.w, p.y + ny * p.w)
      ctx.closePath()
    }
    ctx.moveTo(p.x + p.w / 2, p.y)
    ctx.arc(p.x, p.y, p.w / 2, 0, 2 * Math.PI)
    ctx.closePath()
    prev = p
  }
  ctx.fillStyle = ink
  ctx.fill()
}

export function Signature({ animate = false }: { animate?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const reduced = useReducedMotionPref()
  useLayoutEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    let frame = 0,
      start = 0
    function paint(time: number) {
      if (!ctx) return
      const splash = document.getElementById('tangu-splash')
      if (
        !start &&
        animate &&
        !reduced &&
        splash &&
        !splash.classList.contains('out') &&
        splash.getClientRects().length
      ) {
        frame = requestAnimationFrame(paint)
        return
      }
      start ||= time
      const progress = !animate || reduced ? 1 : Math.min(1, (time - start) / 1850)
      const style = getComputedStyle(node)
      ctx.setTransform(3, 0, 0, 3, 0, 0)
      ctx.clearRect(0, 0, 600, 200)
      const ink = ctx.createLinearGradient(62, 0, 550, 152)
      ink.addColorStop(0, style.color)
      ink.addColorStop(0.54, style.color)
      ink.addColorStop(1, style.borderTopColor)
      brush(ctx, scriptPath, 0, 1 - (1 - progress) ** 3, ink)
      if (progress < 1) frame = requestAnimationFrame(paint)
      else frame = 0
    }
    paint(performance.now())
    const obs = new MutationObserver(() => {
      if (start && !frame) paint(performance.now())
    })
    obs.observe(document.documentElement, { attributes: true })
    return () => {
      cancelAnimationFrame(frame)
      obs.disconnect()
    }
  }, [animate, reduced])
  return (
    <canvas ref={canvas} className="ob-signature" role="img" aria-label="Forsion" width={1800} height={600}>
      Forsion
    </canvas>
  )
}

// Layered washes use the same accent as the ink. Keep the paths stable across steps.
export const WelcomeWash = memo(function WelcomeWash() {
  const id = useId()
  return <svg className="ob-wash" aria-hidden="true" viewBox="0 0 1440 860" preserveAspectRatio="none" width="100%" height="100%">
    <defs>
      {[false, true].map((right, i) => <linearGradient key={i} id={id + i} x1={right ? 1 : 0} y1="0" x2={right ? .18 : .7} y2={right ? .93 : 1}>
        <stop stopColor="var(--signal)" stopOpacity={right ? .8 : .76}/>
        <stop offset=".62" stopColor="var(--signal)" stopOpacity=".28"/>
        <stop offset="1" stopColor="var(--signal)" stopOpacity="0"/>
      </linearGradient>)}
    </defs>
    {Array.from({ length: 28 }, (_, i) => {
      const u = i / 27
      return <Fragment key={i}>
        <path fill={'url(#' + id + '0)'} opacity=".019" d={['M-64', 246+310*u, 'C', 66+45*u, 740+60*u, 518, 700-215*u, '1110 960 L-64 990 Z'].join(' ')}/>
        <path fill={'url(#' + id + '1)'} opacity=".024" d={['M1500', 20+390*u, 'C', 1280+130*u, 822-200*u, 890, 745-115*u, '244 910 H1500 Z'].join(' ')}/>
      </Fragment>
    })}
    {[0, .5, 1].map(u => <path key={u} fill="none" stroke="var(--signal)" strokeOpacity={.16-u*.06} strokeWidth=".75"
      d={['M1490', 74+110*u, 'C1270', 850-110*u, '880 664 328 900 M-80', 183+184*u, 'C162', 910-240*u, '471 584 1090 950'].join(' ')}/>)}
  </svg>
})
