/** 笔记里白板卡片的缺省高度(卡片视图方案 A,2026-12-11):按白板内容的比例算,不等引擎挂上再量
 *  —— 挂上再量,笔记会在加载后跳一下。只用 drawingStore 里已有的场景(entry.scene)。 */

export const CARD_MIN_H = 240
export const CARD_MAX_H = 640
/** 空白板(没有元素):给一块能下笔的中等高度。 */
export const CARD_EMPTY_H = 320
/** 拖把手的可调范围(拖动不受缺省上限 640 约束,给大白板留余地)。 */
export const CARD_DRAG_MAX_H = 1200

// ⚠️ 与 Xuan `fitInsets`(ExcalidrawCanvas.tsx)耦合:预览档引擎界面全藏时它仍留上 64+16、下 56+16、左右各 24,
// 缩放封顶 2。高度照这套留白算,内容才刚好铺满卡宽;Xuan 改了这组常量,这里跟着改。
const FIT_TOP = 80
const FIT_BOTTOM = 72
const FIT_SIDE = 24
const FIT_MAX_ZOOM = 2

export interface ElementLike {
  x?: number
  y?: number
  width?: number
  height?: number
  angle?: number
  isDeleted?: boolean
  points?: ReadonlyArray<readonly [number, number] | number[]>
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

/** 场景元素的包围盒(跳过已删除;线 / 箭头 / 手绘按 points 算 —— 点可以往负方向走;带旋转的按转过的四角算)。 */
export function sceneBounds(elements: ReadonlyArray<ElementLike> | null | undefined): Bounds | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const add = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  for (const el of elements ?? []) {
    if (!el || el.isDeleted) continue
    const x = el.x ?? 0
    const y = el.y ?? 0
    let corners: Array<[number, number]>
    if (Array.isArray(el.points) && el.points.length) {
      let lx = Infinity
      let ly = Infinity
      let hx = -Infinity
      let hy = -Infinity
      for (const p of el.points) {
        const px = Number(p[0])
        const py = Number(p[1])
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue
        lx = Math.min(lx, px); ly = Math.min(ly, py); hx = Math.max(hx, px); hy = Math.max(hy, py)
      }
      if (!Number.isFinite(lx)) continue
      corners = [[x + lx, y + ly], [x + hx, y + ly], [x + hx, y + hy], [x + lx, y + hy]]
    } else {
      const w = el.width ?? 0
      const h = el.height ?? 0
      corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    }
    const a = el.angle ?? 0
    if (a) {
      // 引擎绕元素自身(未旋转包围盒的)中心旋转
      const cx = (corners[0][0] + corners[2][0]) / 2
      const cy = (corners[0][1] + corners[2][1]) / 2
      const cos = Math.cos(a)
      const sin = Math.sin(a)
      for (const [px, py] of corners) add(cx + (px - cx) * cos - (py - cy) * sin, cy + (px - cx) * sin + (py - cy) * cos)
    } else {
      for (const [px, py] of corners) add(px, py)
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

/** 卡宽 width(CSS px)下的缺省卡高:内容按预览的适配方式铺满卡宽,夹到 [240, 640]。 */
export function autoCardHeight(elements: ReadonlyArray<ElementLike> | null | undefined, width: number): number {
  const b = sceneBounds(elements)
  if (!b || !(width > 0)) return CARD_EMPTY_H
  const bw = Math.max(1, b.maxX - b.minX)
  const bh = Math.max(1, b.maxY - b.minY)
  const zoom = Math.min(FIT_MAX_ZOOM, Math.max(0.1, (width - 2 * FIT_SIDE) / bw))
  return clampCardHeight(FIT_TOP + FIT_BOTTOM + zoom * bh)
}

export function clampCardHeight(h: number, max = CARD_MAX_H): number {
  return Math.round(Math.min(max, Math.max(CARD_MIN_H, h)))
}
