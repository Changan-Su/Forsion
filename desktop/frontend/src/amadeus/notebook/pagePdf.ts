/** 笔记本导出 PDF:一页对一页,纸多大 PDF 那一页就多大(场景像素按 96 dpi 折成点)。
 *
 *  笔迹、形状、箭头和纸纹是矢量:引擎把一页导成 SVG,这里把 SVG 的路径写成 PDF 的路径。只认引擎会写的那些标签,别的报错。
 *  贴进来的图片照原图放进去;文字画成位图(TEXT_SCALE 倍,约 380 dpi)—— 引擎的字体是切碎的 woff2,PDF 不能直接用。
 *  总是浅色。读不出的页、有东西却什么都画不出的页报错。图片的数据不在文件里时画布上也只有占位框,PDF 里就没有它。 */
import type { PDFImage } from 'pdf-lib'
import { CORNELL, paperSize, type BoardSettings } from '@forsion/xuan/geometry'
import { parseDrawing } from '@amadeus-shared/excalidraw/format'
import { readBoard } from '@amadeus-shared/excalidraw/board'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import type { PluginBoardScene, PluginBoardSvg } from '../plugins/types'
import type { XuanPages } from '../blocks/excalidraw/xuanRuntime'

/** 场景像素 → PDF 点。 */
const PT = 72 / 96
const TEXT_SCALE = 4
const MAX_BITMAP = 8192

const num = (n: number): string => String(Math.round(n * 1000) / 1000)
const rounded = (n: number): string => String(Math.round(n * 1e6) / 1e6)

/** SVG 的路径 → PDF 的路径。引擎只写 M L H V C S Q T Z(大小写都认);弧线它不写,写了就报错。 */
export function pathOps(d: string): string {
  const parts = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
  const out: string[] = []
  let i = 0
  let cmd = ''
  let [x, y, sx, sy, cx, cy] = [0, 0, 0, 0, 0, 0]
  let last = ''
  const read = (): number => {
    const v = Number(parts[i++])
    if (!Number.isFinite(v)) throw new Error(`Unreadable path near "${d.slice(0, 40)}"`)
    return v
  }
  const curve = (x1: number, y1: number, x2: number, y2: number, tx: number, ty: number): void => {
    out.push(`${num(x1)} ${num(y1)} ${num(x2)} ${num(y2)} ${num(tx)} ${num(ty)} c`)
    x = tx
    y = ty
  }
  const quad = (qx: number, qy: number, tx: number, ty: number): void => {
    cx = qx
    cy = qy
    curve(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), tx + (2 / 3) * (qx - tx), ty + (2 / 3) * (qy - ty), tx, ty)
  }
  while (i < parts.length) {
    if (/^[a-zA-Z]$/.test(parts[i])) cmd = parts[i++]
    else if (!cmd || /[zZ]/.test(cmd)) throw new Error('Unreadable path')
    const rel = cmd === cmd.toLowerCase()
    const [ox, oy] = rel ? [x, y] : [0, 0]
    const up = cmd.toUpperCase()
    switch (up) {
      case 'M': x = ox + read(); y = oy + read(); sx = x; sy = y; out.push(`${num(x)} ${num(y)} m`); cmd = rel ? 'l' : 'L'; break
      case 'L': x = ox + read(); y = oy + read(); out.push(`${num(x)} ${num(y)} l`); break
      case 'H': x = ox + read(); out.push(`${num(x)} ${num(y)} l`); break
      case 'V': y = oy + read(); out.push(`${num(x)} ${num(y)} l`); break
      case 'C': {
        const [x1, y1, x2, y2] = [ox + read(), oy + read(), ox + read(), oy + read()]
        cx = x2
        cy = y2
        curve(x1, y1, x2, y2, ox + read(), oy + read())
        break
      }
      case 'S': {
        const [x1, y1] = /[CS]/.test(last) ? [2 * x - cx, 2 * y - cy] : [x, y]
        const [x2, y2] = [ox + read(), oy + read()]
        cx = x2
        cy = y2
        curve(x1, y1, x2, y2, ox + read(), oy + read())
        break
      }
      case 'Q': { const [qx, qy] = [ox + read(), oy + read()]; quad(qx, qy, ox + read(), oy + read()); break }
      case 'T': { const [qx, qy] = /[QT]/.test(last) ? [2 * x - cx, 2 * y - cy] : [x, y]; quad(qx, qy, ox + read(), oy + read()); break }
      case 'Z': x = sx; y = sy; out.push('h'); break
      default: throw new Error(`Path command ${cmd} is not supported`)
    }
    last = up
  }
  return out.join('\n')
}

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]
/** 先做 b,再做 a。 */
const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
]

export function matrixOf(transform: string | null): Matrix {
  let m = IDENTITY
  for (const [, name, args] of (transform ?? '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = args.trim().split(/[\s,]+/).map(parseFloat)
    if (name === 'translate') m = times(m, [1, 0, 0, 1, v[0], v[1] || 0])
    else if (name === 'scale') m = times(m, [v[0], 0, 0, v[1] ?? v[0], 0, 0])
    else if (name === 'matrix') m = times(m, v as Matrix)
    else if (name === 'rotate') {
      const a = (v[0] * Math.PI) / 180
      const [c, s, px, py] = [Math.cos(a), Math.sin(a), v[1] || 0, v[2] || 0]
      m = times(m, [c, s, -s, c, px - c * px + s * py, py - s * px - c * py])
    } else throw new Error(`Transform ${name} is not supported`)
  }
  return m
}
const cm = (m: Matrix): string => `${m.map(rounded).join(' ')} cm`

/** 路径里的点按 m 挪过去。一条路径中间不能换坐标系,所以剪裁的几个矩形要先各自算好。 */
export const moved = (path: string, m: Matrix): string => path.split('\n').map((line) => {
  const words = line.split(' ')
  const op = words.pop()!
  const v = words.map(Number)
  const at: string[] = []
  for (let i = 0; i < v.length; i += 2) at.push(num(m[0] * v[i] + m[2] * v[i + 1] + m[4]), num(m[1] * v[i] + m[3] * v[i + 1] + m[5]))
  return [...at, op].join(' ')
}).join('\n')

const rectOps = (x: number, y: number, w: number, h: number, r = 0): string => {
  if (!r) return `${num(x)} ${num(y)} m\n${num(x + w)} ${num(y)} l\n${num(x + w)} ${num(y + h)} l\n${num(x)} ${num(y + h)} l\nh`
  const k = Math.min(r, w / 2, h / 2)
  return pathOps(`M${x + k} ${y}H${x + w - k}Q${x + w} ${y} ${x + w} ${y + k}V${y + h - k}Q${x + w} ${y + h} ${x + w - k} ${y + h}H${x + k}Q${x} ${y + h} ${x} ${y + h - k}V${y + k}Q${x} ${y} ${x + k} ${y}Z`)
}

interface Color { r: number; g: number; b: number; a: number }
/** 引擎写的是 #rgb、#rrggbb、#rrggbbaa 和 rgb();别的写法(颜色名)交给 `named` 换成前几种。 */
export function colorOf(text: string | null, named?: (t: string) => string): Color | null {
  const t = (text ?? '').trim().toLowerCase()
  if (!t || t === 'none' || t === 'transparent') return null
  const hex = /^#([0-9a-f]{3,8})$/.exec(t)?.[1]
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
    const at = (i: number): number => parseInt(full.slice(i, i + 2), 16) / 255
    return { r: at(0), g: at(2), b: at(4), a: full.length === 8 ? at(6) : 1 }
  }
  const v = /^rgba?\(([^)]*)\)$/.exec(t)?.[1].split(/[\s,/]+/).filter(Boolean).map((p, i) => (p.endsWith('%') ? parseFloat(p) / 100 * (i < 3 ? 255 : 1) : parseFloat(p)))
  if (v && v.length >= 3 && v.every(Number.isFinite)) return { r: v[0] / 255, g: v[1] / 255, b: v[2] / 255, a: v[3] ?? 1 }
  const other = named?.(t)
  if (other && other !== t) return colorOf(other)
  throw new Error(`Colour ${t} is not supported`)
}
const rgb = (c: Color): string => `${rounded(c.r)} ${rounded(c.g)} ${rounded(c.b)}`

/** 一页的内容流要用到的东西:透明度、混合方式、图片。返回资源的名字。 */
export interface Resources {
  state(fill: number, stroke: number, multiply?: boolean): string
  /** 图片放进文档,返回名字。 */
  image(bytes: Uint8Array, type: 'png' | 'jpg'): Promise<string>
}

/** 纸上印的线、点和康奈尔分栏。位置和颜色与 Xuan 画的整页图(paperInk.ts 的 drawPaper)一致。 */
export function paperOps(s: BoardSettings, res: Pick<Resources, 'state'>): string {
  const page = paperSize(s)
  if (!page) return ''
  const { w, h } = page
  const [LINE, RULE, DOT] = ['#d3d3d9', '#b9b9c4', '#b4b4be'].map((c) => rgb(colorOf(c)!))
  const out: string[] = []
  const box = (x: number, y: number, lw: number, lh: number, c: string): void => void out.push(`${c} rg ${num(x)} ${num(y)} ${num(lw)} ${num(lh)} re f`)
  if (s.pattern === 'cornell') {
    const [cue, head, foot] = [w * CORNELL.cue, h * CORNELL.head, h * CORNELL.foot]
    if (s.gridH >= 2) for (let y = head + s.gridH; y < foot; y += s.gridH) box(cue, y, w - cue, 1, LINE)
    box(0, head, w, 1.5, RULE)
    box(0, foot, w, 1.5, RULE)
    box(cue, head, 1.5, foot - head, RULE)
  } else if (s.pattern === 'dots' && s.gridV && s.gridH) {
    // 零长度、圆头的线就是一个圆点
    out.push(`${DOT} RG 1 J 2.2 w`)
    if (Math.min(s.gridV, s.gridH) >= 3) {
      for (let y = s.gridH; y < h; y += s.gridH) for (let x = s.gridV; x < w; x += s.gridV) out.push(`${num(x)} ${num(y)} m ${num(x)} ${num(y)} l`)
      out.push('S')
    }
  } else {
    if (s.gridV >= 2) for (let x = s.gridV; x < w; x += s.gridV) box(x, 0, 1, h, LINE)
    if (s.gridH >= 2) for (let y = s.gridH; y < h; y += s.gridH) box(0, y, w, 1, LINE)
  }
  if (!out.length) return ''
  const a = Math.min(1, s.gridOpacity / 100)
  return `q /${res.state(a, a, true)} gs\n${out.join('\n')}\nQ`
}

interface Style { fill: string; stroke: string; width: number; cap: string; join: string; dash: string; rule: string; fillA: number; strokeA: number }
const START: Style = { fill: '#000', stroke: 'none', width: 1, cap: 'butt', join: 'miter', dash: '', rule: 'nonzero', fillA: 1, strokeA: 1 }
const part = (v: string | null): number => { const n = parseFloat(v ?? ''); return Number.isFinite(n) ? n : 1 }

function styleOf(el: Element, up: Style): Style {
  const get = (name: string, was: string): string => el.getAttribute(name) ?? was
  const width = parseFloat(get('stroke-width', String(up.width)))
  const all = part(el.getAttribute('opacity'))
  return {
    fill: get('fill', up.fill), stroke: get('stroke', up.stroke), width: Number.isFinite(width) ? width : 1,
    cap: get('stroke-linecap', up.cap), join: get('stroke-linejoin', up.join), dash: get('stroke-dasharray', up.dash), rule: get('fill-rule', up.rule),
    fillA: (el.hasAttribute('fill-opacity') ? part(el.getAttribute('fill-opacity')) : up.fillA) * all,
    strokeA: (el.hasAttribute('stroke-opacity') ? part(el.getAttribute('stroke-opacity')) : up.strokeA) * all,
  }
}

const canvasOf = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(w))
  canvas.height = Math.max(1, Math.ceil(h))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  return [canvas, ctx]
}
const encoded = (canvas: HTMLCanvasElement, type = 'image/png'): Promise<Uint8Array> => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => { if (blob) blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject); else reject(new Error('Canvas could not be encoded')) }, type, 0.92)
})
let probe: CanvasRenderingContext2D | null = null
const named = (t: string): string => {
  probe ??= canvasOf(1, 1)[1]
  probe.fillStyle = '#010203'
  probe.fillStyle = t
  return probe.fillStyle === '#010203' ? t : probe.fillStyle
}

/** 不用 fetch:网页端的安全策略不许它读 data: 地址。 */
function bytesOf(href: string): Uint8Array {
  const at = href.indexOf(',')
  const body = href.slice(at + 1)
  if (!/;base64$/i.test(href.slice(0, at))) return new TextEncoder().encode(decodeURIComponent(body))
  const text = atob(body)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}
/** 照片自带的方向(EXIF 0x0112);1 = 不用转。PDF 阅读器不看它,浏览器看。 */
export function turnOf(jpg: Uint8Array): number {
  const v = new DataView(jpg.buffer, jpg.byteOffset, jpg.byteLength)
  try {
    for (let p = 2; v.getUint8(p) === 0xff && v.getUint8(p + 1) !== 0xda; p += 2 + v.getUint16(p + 2)) {
      if (v.getUint8(p + 1) !== 0xe1 || v.getUint32(p + 4) !== 0x45786966) continue
      const t = p + 10
      const le = v.getUint16(t) === 0x4949
      const dir = t + v.getUint32(t + 4, le)
      for (let i = 0; i < v.getUint16(dir, le); i++) if (v.getUint16(dir + 2 + i * 12, le) === 0x0112) return v.getUint16(dir + 10 + i * 12, le)
    }
  } catch { /* 读出界:没写方向 */ }
  return 1
}

/** 图片:PNG 和不用转的 JPEG 照原样放,别的先画出来。 */
async function pictureOf(href: string, w: number, h: number): Promise<{ bytes: Uint8Array; type: 'png' | 'jpg' }> {
  if (!/^data:/i.test(href)) throw new Error('Picture is not stored in the page')
  const raw = bytesOf(href)
  if (raw[0] === 0x89 && raw[1] === 0x50) return { bytes: raw, type: 'png' }
  const photo = raw[0] === 0xff && raw[1] === 0xd8
  if (photo && turnOf(raw) === 1) return { bytes: raw, type: 'jpg' }
  const img = new Image()
  img.src = href
  await img.decode()
  const natural = Math.max(img.naturalWidth, img.naturalHeight)
  const vector = /^data:image\/svg/i.test(href)
  const scale = Math.min(MAX_BITMAP / Math.max(w, h), vector || !natural ? TEXT_SCALE : Math.max(1, natural / Math.max(w, h)))
  const [canvas, ctx] = canvasOf(w * scale, h * scale)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return photo ? { bytes: await encoded(canvas, 'image/jpeg'), type: 'jpg' } : { bytes: await encoded(canvas), type: 'png' }
}

/** 引擎导出的 SVG → PDF 的内容流。坐标还是 SVG 的;调用方先摆好页面的坐标系。 */
export async function svgOps(svg: Element, res: Resources): Promise<string> {
  const byId = new Map([...svg.querySelectorAll('[id]')].map((el) => [el.id, el]))
  const linked = (value: string | null): Element | null => {
    const id = /#([^)"']+)/.exec(value ?? '')?.[1]
    return id ? byId.get(id) ?? null : null
  }
  const out: string[] = []
  const paint = (path: string, s: Style): void => {
    const [fill, stroke] = [colorOf(s.fill, named), s.width > 0 ? colorOf(s.stroke, named) : null]
    if (!path || (!fill && !stroke)) return
    const [fa, sa] = [(fill?.a ?? 1) * s.fillA, (stroke?.a ?? 1) * s.strokeA]
    if (fa < 1 || sa < 1) out.push(`/${res.state(fa, sa)} gs`)
    if (fill) out.push(`${rgb(fill)} rg`)
    if (stroke) {
      const dash = s.dash.split(/[\s,]+/).map(parseFloat).filter(Number.isFinite)
      out.push(`${rgb(stroke)} RG ${num(s.width)} w ${{ round: 1, square: 2 }[s.cap] ?? 0} J ${{ round: 1, bevel: 2 }[s.join] ?? 0} j [${dash.some((n) => n > 0) ? dash.map(num).join(' ') : ''}] 0 d`)
    }
    const odd = s.rule === 'evenodd' ? '*' : ''
    out.push(path, fill && stroke ? `B${odd}` : fill ? `f${odd}` : 'S')
  }
  const attr = (el: Element, name: string): number => parseFloat(el.getAttribute(name) ?? '') || 0
  const boxPath = (el: Element): string => rectOps(attr(el, 'x'), attr(el, 'y'), attr(el, 'width'), attr(el, 'height'), attr(el, 'rx'))
  /** 剪裁和遮罩里只有矩形:白的留下,黑的(箭头上的字)挖掉。 */
  const clip = (holder: Element): void => {
    const shapes = [...holder.children]
    for (const shape of shapes) {
      if (shape.tagName !== 'rect') throw new Error(`Clip with ${shape.tagName} is not supported`)
      out.push(moved(boxPath(shape), matrixOf(shape.getAttribute('transform'))))
    }
    if (shapes.length) out.push('W* n')
  }
  const walk = async (el: Element, up: Style): Promise<void> => {
    const tag = el.tagName
    if (['defs', 'metadata', 'mask', 'clipPath', 'symbol', 'style', 'title', 'desc'].includes(tag)) return
    const s = styleOf(el, up)
    out.push('q')
    const transform = el.getAttribute('transform')
    if (transform) out.push(cm(matrixOf(transform)))
    // 裁过又带圆角的图片两样都有
    for (const name of ['clip-path', 'mask']) {
      const cut = linked(el.getAttribute(name))
      if (cut) clip(cut)
    }
    if (tag === 'g' || tag === 'a' || tag === 'svg') for (const child of el.children) await walk(child, s)
    else if (tag === 'path') paint(pathOps(el.getAttribute('d') ?? ''), s)
    else if (tag === 'rect') paint(boxPath(el), s)
    else if (tag === 'use' || tag === 'image') {
      const source = tag === 'use' ? linked(el.getAttribute('href'))?.querySelector('image') ?? null : el
      const href = source?.getAttribute('href')
      if (!href) throw new Error('Picture is missing')
      const [x, y, ...size] = ['x', 'y', 'width', 'height'].map((k) => attr(el, k))
      // 裁过的图片:里面那张写着整张的大小,外面这层只到裁剪框的右下角
      const [w, h] = ['width', 'height'].map((k, i) => (source && source !== el && !source.getAttribute(k)?.endsWith('%') && attr(source, k)) || size[i])
      if (w > 0 && h > 0) {
        const { bytes, type } = await pictureOf(href, w, h)
        const name = await res.image(bytes, type)
        if (s.fillA < 1) out.push(`/${res.state(s.fillA, s.fillA)} gs`)
        out.push(`${cm([w, 0, 0, -h, x, y + h])} /${name} Do`)
      }
    } else if (tag === 'text') await words(el, s)
    else throw new Error(`Element ${tag} is not supported`)
    out.push('Q')
  }
  const words = async (el: Element, s: Style): Promise<void> => {
    const text = el.textContent ?? ''
    const color = colorOf(s.fill, named)
    if (!text.trim() || !color) return
    const size = parseFloat(el.getAttribute('font-size') ?? '') || 20
    const font = `${size}px ${el.getAttribute('font-family') ?? 'sans-serif'}`
    const wide = canvasOf(1, 1)[1]
    wide.font = font
    const width = wide.measureText(text).width
    const [pad, above, below] = [size * 0.5, size * 1.2, size * 0.6]
    const [w, h] = [width + 2 * pad, above + below]
    const k = Math.min(TEXT_SCALE, MAX_BITMAP / Math.max(w, h))
    const [canvas, ctx] = canvasOf(w * k, h * k)
    ctx.scale(k, k)
    ctx.font = font
    ctx.direction = el.getAttribute('direction') === 'rtl' ? 'rtl' : 'ltr'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = `rgb(${color.r * 255} ${color.g * 255} ${color.b * 255})`
    ctx.fillText(text, pad, above)
    const from = { middle: 0.5, end: 1 }[el.getAttribute('text-anchor') ?? ''] ?? 0
    const [x, y] = [attr(el, 'x') - width * from - pad, attr(el, 'y') - above]
    const name = await res.image(await encoded(canvas), 'png')
    if (s.fillA * color.a < 1) out.push(`/${res.state(s.fillA * color.a, 1)} gs`)
    out.push(`${cm([canvas.width / k, 0, 0, -canvas.height / k, x, y + canvas.height / k])} /${name} Do`)
  }
  await walk(svg, START)
  return out.join('\n')
}

export interface PdfEngine {
  svg(scene: PluginBoardScene, options: { theme: 'light'; padding: number }): Promise<PluginBoardSvg | null>
  image: XuanPages['image']
}

interface Spread { x?: number; y?: number; width?: number; height?: number }
/** 一个看不见的大方块,套住这一页所有的东西。引擎报的图形原点只算元素,图里实际的原点还算上框的名字、不算框里的东西;
 *  有它在最外面,两个原点就是同一个。 */
function around(els: readonly Spread[]): object {
  let [x1, y1, x2, y2] = [0, 0, 0, 0]
  for (const e of els) {
    // 转过的东西伸得最远也不过宽加高
    const reach = Math.abs(e.width ?? 0) + Math.abs(e.height ?? 0) + 1000
    x1 = Math.min(x1, (e.x ?? 0) - reach); y1 = Math.min(y1, (e.y ?? 0) - reach)
    x2 = Math.max(x2, (e.x ?? 0) + reach); y2 = Math.max(y2, (e.y ?? 0) + reach)
  }
  return {
    id: 'pdf-around', type: 'rectangle', x: x1, y: y1, width: x2 - x1, height: y2 - y1, angle: 0, strokeColor: 'transparent', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid',
    roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  }
}
const digest = (bytes: Uint8Array): number => { let h = 0x811c9dc5; for (const b of bytes) h = Math.imul(h ^ b, 0x01000193); return h >>> 0 }

/** 哪一页没成(从 1 数)。 */
export class PageError extends Error {
  constructor(readonly page: number, readonly reason: 'unreadable' | 'undrawable', detail = '') { super(`Page ${page}: ${reason} ${detail}`) }
}

/** `texts` = 每页的白板文件原文,按页序;`numbers` = 它们在本子里是第几页(报错用)。 */
export async function buildPdf(texts: AsyncIterable<string | null>, numbers: readonly number[], engine: PdfEngine, opts: {
  lines: boolean
  title: string
  onPage?: (done: number) => void
  signal?: AbortSignal
}): Promise<Blob> {
  const { PDFDocument, PDFName } = await import('pdf-lib')
  const doc = await PDFDocument.create()
  doc.setTitle(opts.title)
  doc.setProducer('Forsion')
  doc.setCreator('Forsion')
  const pictures = new Map<string, PDFImage>()
  let i = 0
  for await (const text of texts) {
    opts.signal?.throwIfAborted()
    const number = numbers[i]
    const parsed = text === null ? null : parseDrawing(text)
    if (text === null || !parsed) throw new PageError(number, 'unreadable')
    let scene: SceneLike
    try { scene = JSON.parse(parsed.sceneJson) as SceneLike } catch { throw new PageError(number, 'unreadable') }
    if (!scene || !Array.isArray(scene.elements)) throw new PageError(number, 'unreadable')
    // 没写纸的页在本子里按 A4 打开,导出也一样
    const own = readBoard(text)
    const settings: BoardSettings = own.paper ? own : { ...own, paper: 'A4' }
    const size = paperSize(settings)!
    try {
      const page = doc.addPage([size.w * PT, size.h * PT])
      const states = new Map<string, string>()
      const images = new Map<string, string>()
      const res: Resources = {
        state(fill, stroke, multiply = false) {
          const key = `${fill}|${stroke}|${multiply}`
          const have = states.get(key)
          if (have) return have
          const ref = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: fill, CA: stroke, ...(multiply ? { BM: 'Multiply' } : {}) }))
          const name = page.node.newExtGState('G', ref).asString().slice(1)
          states.set(key, name)
          return name
        },
        async image(bytes, type) {
          // 复制出来的页用的是同一张照片:整份 PDF 里只放一次
          const key = `${type}:${bytes.length}:${digest(bytes)}`
          let picture = pictures.get(key)
          if (!picture) {
            picture = await (type === 'png' ? doc.embedPng(bytes) : doc.embedJpg(bytes))
            await picture.embed()
            pictures.set(key, picture)
          }
          const have = images.get(picture.ref.toString())
          if (have) return have
          const name = page.node.newXObject('I', picture.ref).asString().slice(1)
          images.set(picture.ref.toString(), name)
          return name
        },
      }
      const out = [`q ${cm([PT, 0, 0, -PT, 0, size.h * PT])}`]
      const back = colorOf((scene as { appState?: { viewBackgroundColor?: string } }).appState?.viewBackgroundColor ?? null, named)
      if (back) out.push(`q ${back.a < 1 ? `/${res.state(back.a, 1)} gs ` : ''}${rgb(back)} rg ${rectOps(0, 0, size.w, size.h)} f Q`)
      const live = (scene.elements as (Spread & { type?: string; isDeleted?: boolean })[]).filter((e) => !e.isDeleted)
      // 先让引擎画一张小图:它会把这一页的文字要用的字体装好,下面画文字才不会落到系统字体上
      if (live.some((e) => e.type === 'text')) await engine.image(scene, settings, { width: 16 })
      const drawn = live.length ? await engine.svg({ elements: [...live, around(live)], files: (scene as { files?: Record<string, unknown> }).files ?? {} }, { theme: 'light', padding: 0 }) : null
      if (live.length && !drawn) throw new Error('Nothing was drawn')
      if (drawn) out.push(`q ${cm([1, 0, 0, 1, drawn.x, drawn.y])}`, await svgOps(drawn.svg, res), 'Q')
      // 线压在笔迹上面、正片叠底:和画布里看到的一样
      if (opts.lines) out.push(paperOps(settings, res))
      out.push('Q')
      page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(out.join('\n'))))
    } catch (error) {
      if (opts.signal?.aborted) throw error
      throw new PageError(number, 'undrawable', String(error))
    }
    opts.onPage?.(++i)
    await new Promise((resolve) => setTimeout(resolve)) // 让出主线程:进度要画出来,取消要收得到
  }
  opts.signal?.throwIfAborted()
  return new Blob([await doc.save() as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
}
