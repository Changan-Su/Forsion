/** 把一块纸张白板按页切成笔记本的页。纯字符串进出;原文件由调用方保证不动。
 *
 *  - 按白板现在显示的页切,中间和两头的空白页都保留。
 *  - 一笔(手绘、线、箭头)归到起笔的那一页;别的元素看左上角。
 *  - 成组的、框里的、容器和它的文字是一件,整件归到左上角所在的那一页。
 *  - 一件跨过页缝时不剪断:留在新页上,越出纸边的部分照样在文件里。
 *  - 图片的内容跟着用到它的页走;箭头连着的东西去了别的页,就只断开连接,箭头还在原位。 */
import { readBoard, writeBoard, pageIndexAt, pageRange, pageRect, type BoardSettings } from './excalidraw/board'
import { blankDrawing, parseDrawing } from './excalidraw/format'

interface El {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  angle?: number
  isDeleted?: boolean
  points?: readonly (readonly number[])[]
  groupIds?: readonly string[]
  containerId?: string | null
  frameId?: string | null
  fileId?: string | null
  startBinding?: { elementId: string } | null
  endBinding?: { elementId: string } | null
  boundElements?: readonly { id: string }[] | null
}

interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** 元素占的框:手绘和线的点可以在 x / y 的左上方。转过的按转完的四角算。 */
function boxOf(e: El): Box {
  const xs = e.points?.length ? e.points.map((p) => p[0]) : [0, e.width]
  const ys = e.points?.length ? e.points.map((p) => p[1]) : [0, e.height]
  const [x1, x2] = [e.x + min(xs), e.x + max(xs)]
  const [y1, y2] = [e.y + min(ys), e.y + max(ys)]
  if (!e.angle) return { minX: x1, minY: y1, maxX: x2, maxY: y2 }
  const [cos, sin] = [Math.abs(Math.cos(e.angle)), Math.abs(Math.sin(e.angle))]
  const [hw, hh] = [((x2 - x1) * cos + (y2 - y1) * sin) / 2, ((x2 - x1) * sin + (y2 - y1) * cos) / 2]
  const [cx, cy] = [(x1 + x2) / 2, (y1 + y2) / 2]
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh }
}
// 不用 Math.min(...):一笔可以有几万个点
const min = (v: readonly number[]): number => v.reduce((a, b) => (b < a ? b : a), Infinity)
const max = (v: readonly number[]): number => v.reduce((a, b) => (b > a ? b : a), -Infinity)

/** 哪些元素是一件(组里套组也算):id → 这一件的代号。 */
function unitsOf(els: readonly El[]): (e: El) => string {
  const up = new Map<string, string>()
  const root = (k: string): string => {
    let r = k
    for (let p = up.get(r); p !== undefined && p !== r; p = up.get(r)) r = p
    up.set(k, r)
    return r
  }
  const ids = new Set(els.map((e) => e.id))
  for (const e of els) {
    const ties = [...(e.groupIds ?? []).map((g) => `g:${g}`), ...[e.containerId, e.frameId].filter((id) => id && ids.has(id)).map((id) => `e:${id}`)]
    for (const tie of ties) up.set(root(tie), root(`e:${e.id}`))
  }
  return (e) => root(`e:${e.id}`)
}

/** 每个元素去第几页。 */
function assign(s: BoardSettings, els: readonly El[]): Map<string, number> {
  const unit = unitsOf(els)
  const groups = new Map<string, El[]>()
  for (const e of els) {
    const k = unit(e)
    const list = groups.get(k)
    if (list) list.push(e)
    else groups.set(k, [e])
  }
  const out = new Map<string, number>()
  for (const list of groups.values()) {
    let [x, y] = [Infinity, Infinity]
    const [only] = list
    if (list.length === 1 && only.points?.length) {
      x = only.x + only.points[0][0]
      y = only.y + only.points[0][1]
    } else {
      for (const e of list) {
        const b = boxOf(e)
        x = Math.min(x, b.minX)
        y = Math.min(y, b.minY)
      }
    }
    const page = pageIndexAt(s, x, y)
    for (const e of list) out.set(e.id, page)
  }
  return out
}

/** Obsidian 插件把图片的出处写在这一段(`编号: [[文件]]`),场景里只有编号。这一页用到的几行要跟过去。 */
function embeddedFor(source: string, files: ReadonlySet<string>): string {
  const block = /\n## Embedded Files\n([\s\S]*?)(?=\n#{1,2} |\n%%|$)/.exec(source)?.[1] ?? ''
  const rows = block.split('\n').filter((row) => files.has(row.split(':')[0].trim()))
  return rows.length ? `\n# Excalidraw Data\n\n## Embedded Files\n${rows.join('\n')}\n\n` : ''
}

/** 白板文件 → 每页一份白板文件,按页序。读不出、或者是无限画布 → null。 */
export function splitBoard(source: string): string[] | null {
  const settings = readBoard(source)
  const parsed = parseDrawing(source)
  if (!settings.paper || !parsed) return null
  let scene: { elements?: El[]; files?: Record<string, unknown> } & Record<string, unknown>
  try {
    scene = JSON.parse(parsed.sceneJson)
  } catch {
    return null
  }
  if (!scene || typeof scene !== 'object' || (scene.elements !== undefined && !Array.isArray(scene.elements))) return null
  const els = (scene.elements ?? []).filter((e) => !e.isDeleted)
  const pageOf = assign(settings, els)
  const shown = pageRange(settings, els.length ? els.map(boxOf).reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) })) : null)
  const first = Math.min(shown.min, min([...pageOf.values()]))
  const last = Math.max(shown.max, max([...pageOf.values()]))
  const paper: BoardSettings = { ...settings, flow: 'v', pageFirst: 0, pageLast: 0 }
  const out: string[] = []
  for (let i = first; i <= last; i++) {
    const at = pageRect(settings, i)!
    const mine = els.filter((e) => pageOf.get(e.id) === i)
    const here = new Set(mine.map((e) => e.id))
    const bound = (b: El['startBinding']): El['startBinding'] => (b && here.has(b.elementId) ? b : null)
    const elements = mine.map((e) => ({
      ...e,
      x: e.x - at.x,
      y: e.y - at.y,
      ...(e.startBinding ? { startBinding: bound(e.startBinding) } : {}),
      ...(e.endBinding ? { endBinding: bound(e.endBinding) } : {}),
      ...(e.boundElements ? { boundElements: e.boundElements.filter((b) => here.has(b.id)) } : {}),
    }))
    const used = new Set(mine.flatMap((e) => (e.fileId ? [e.fileId] : [])))
    const files = Object.fromEntries(Object.entries(scene.files ?? {}).filter(([id]) => used.has(id)))
    const page = blankDrawing(JSON.stringify({ ...scene, elements, files }))
    const extra = embeddedFor(source, used)
    out.push(writeBoard(extra ? page.replace('\n## Drawing\n', () => `${extra}%%\n## Drawing\n`) : page, paper))
  }
  return out
}
