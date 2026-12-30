/** Pure workspace geometry. User ratios are inputs; constrained output never writes them back. */
export type LayoutAxis = 'width' | 'height'
export interface LayoutBox { width: number; height: number }
export interface LayoutRect extends LayoutBox { x: number; y: number }
export type LayoutNode = { id: string; min: LayoutBox; visible: boolean; loc: string; size: LayoutBox }
  | { key: string; axis: LayoutAxis; children: LayoutNode[]; size: LayoutBox }
export type LayoutRatios = Record<string, number[]>
export const nodeKey = (n: LayoutNode): string => 'id' in n ? n.id : n.key
export const nodeLocation = (n: LayoutNode): string => {
  if ('id' in n) return n.loc
  const first = n.children.length ? nodeLocation(n.children[0]) : 'mixed'
  if (first === 'mixed') return first
  for (let i = 1; i < n.children.length; i++) if (first !== nodeLocation(n.children[i])) return 'mixed'
  return first
}
function sideSize(axis: LayoutAxis, child: LayoutNode, min: number, requests?: Record<string, number>): number | undefined {
  if (!requests || !min) return
  const loc = nodeLocation(child)
  const fixed = axis === 'width' ? loc === 'left' || loc === 'right' : loc === 'bottom'
  return fixed ? Math.max(min, requests[loc] || 0) : undefined
}
export function minimum(n: LayoutNode): LayoutBox { return requestedMinimum(n) }
/** Return a fresh box. Sidebar requests apply at the boundary with other regions, never inside a split sidebar. */
export function requestedMinimum(n: LayoutNode, sides?: Record<string, number>): LayoutBox {
  if ('id' in n) return n.visible ? { ...n.min } : { width: 0, height: 0 }
  const out = { width: 0, height: 0 }, other = n.axis === 'width' ? 'height' : 'width'
  const requests = sides && nodeLocation(n) === 'mixed' ? sides : undefined
  for (const c of n.children) {
    const child = requestedMinimum(c, sides)
    out[n.axis] += sideSize(n.axis, c, child[n.axis], requests) ?? child[n.axis]
    out[other] = Math.max(out[other], child[other])
  }
  return out
}
/** Water filling: pin undersized children at their minimum and redistribute the remainder. */
export function allocate(total: number, weights: number[], mins: number[]): number[] {
  if (mins.length === 1) return [Math.max(total, mins[0])]
  const out = mins.map(() => 0), pending = new Set(mins.map((_, i) => i))
  let remaining = Math.max(total, mins.reduce((a, b) => a + b, 0))
  while (pending.size) {
    const sum = [...pending].reduce((s, i) => s + Math.max(0, weights[i] || 0), 0)
    const value = (i: number) => remaining * (sum ? Math.max(0, weights[i] || 0) / sum : 1 / pending.size)
    const clamped = [...pending].filter(i => value(i) < mins[i])
    if (!clamped.length) { for (const i of pending) out[i] = value(i); break }
    for (const i of clamped) { out[i] = mins[i]; remaining -= mins[i]; pending.delete(i) }
  }
  return out
}
export function solveLayout(tree: LayoutNode, viewport: LayoutBox, ratios: LayoutRatios, sides: Record<string, number>): { size: LayoutBox; boxes: Map<string, LayoutRect> } {
  const min = requestedMinimum(tree, sides), size = { width: Math.max(viewport.width, min.width), height: Math.max(viewport.height, min.height) }
  const boxes = new Map<string, LayoutRect>()
  const walk = (n: LayoutNode, rect: LayoutRect): void => {
    if ('id' in n) { boxes.set(n.id, rect); return }
    const axis = n.axis, requests = nodeLocation(n) === 'mixed' ? sides : undefined
    const mins = n.children.map(c => minimum(c)[axis])
    const weights = n.children.map((c, i) => mins[i] ? (ratios[n.key]?.[i] ?? c.size[axis] ?? 1) : 0)
    const flex: number[] = []
    let sizes = n.children.map((c, i) => {
      const fixed = sideSize(axis, c, mins[i], requests)
      if (fixed == null && mins[i] > 0) flex.push(i)
      return fixed ?? 0
    })
    const used = sizes.reduce((a, b) => a + b, 0)
    if (flex.length) {
      const allocated = allocate(rect[axis] - used, flex.map(i => weights[i]), flex.map(i => mins[i]))
      flex.forEach((i, j) => { sizes[i] = allocated[j] })
    } else if (used > 0 && used < rect[axis]) sizes = allocate(rect[axis], weights, mins)
    let offset = 0
    n.children.forEach((c, i) => {
      walk(c, { x: rect.x + (axis === 'width' ? offset : 0), y: rect.y + (axis === 'height' ? offset : 0),
        width: axis === 'width' ? sizes[i] : rect.width, height: axis === 'height' ? sizes[i] : rect.height })
      offset += sizes[i]
    })
  }
  walk(tree, { x: 0, y: 0, ...size })
  return { size, boxes }
}
