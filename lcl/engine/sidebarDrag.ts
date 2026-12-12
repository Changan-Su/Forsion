import type { LayoutNode } from './layoutGeometry'

/** Match the pointer's velocity at the stop, then progressively resist it.
 * Grabbing an in-flight return only gets the travel that remains. */
function travel(distance: number, span: number, used = 0): number {
  const remaining = span - used
  const cap = Math.min(18 - used, remaining * 0.8)
  if (cap <= 0) return 0
  const d = Math.min(distance, remaining)
  const k = cap * remaining / (remaining - cap)
  return k * d / (k + d)
}

const foldDuration = 160
export const settleDuration = 220
export const settleEase = (t: number): number => (1 - (1 + 7 * t) * Math.exp(-7 * t)) / (1 - 8 * Math.exp(-7))

/** A held gesture has three distinct widths: pointer request, visible preview and legal preference.
 * Zero is a preview too. Leave the group mounted and captured until the user actually lets go. */
export class SidebarDrag {
  closed = false
  commit: number | undefined
  width: number
  private interrupted = true
  private transition?: { start: number; from: number }

  constructor(private start: number, readonly min: number) { this.width = start }

  get animating(): boolean { return !!this.transition }

  get remaining(): number {
    return this.transition ? Math.max(1, foldDuration - (performance.now() - this.transition.start)) : 0
  }

  move(raw: number, max: number, now: number, ease: (t: number) => number, instant: boolean): void {
    const { start, min } = this
    const span = min / 2
    if ((start >= min || raw >= min) && (start <= max || raw <= max)) this.interrupted = false
    const closing = this.closed ? raw < min : raw < span && (!this.interrupted || raw < start - 1)
    if (closing !== this.closed) {
      this.closed = closing
      this.interrupted = false
      this.transition = { start: now, from: this.width }
    }
    const legal = Math.max(min, Math.min(max, Math.round(raw)))
    this.commit = closing || (this.interrupted && start < min && raw >= start - 1) ? undefined : legal
    let target = legal
    if (closing) target = 0
    else if (this.interrupted && start < min) target = raw < start ? start - travel(start - raw, span, min - start) : raw
    else if (this.interrupted) target = raw > start ? start + travel(raw - start, span, start - max) : raw
    else if (raw < min) target = min - travel(min - raw, span)
    else if (raw > max) target = max + travel(raw - max, span)
    const animation = this.transition
    if (animation && !instant && now - animation.start < foldDuration) {
      this.width = animation.from + (target - animation.from) * ease((now - animation.start) / foldDuration)
    } else {
      this.transition = undefined
      this.width = target
    }
  }
}

/** Relax only the live preview. Preserve the real tree for limits, ratios and the next frame.
 * Wider overscroll takes a few pixels from Main instead of creating a horizontal scrollbar. */
export function previewTree(node: LayoutNode, side: string, width: number, min: number, max: number): LayoutNode {
  if (width >= min && width <= max) return node
  if (!('id' in node)) return { ...node, children: node.children.map(c => previewTree(c, side, width, min, max)) }
  const floor = node.min.width
  if (width < min && node.loc === side) return { ...node, min: { ...node.min, width: floor * width / min } }
  if (width > max && node.loc === 'main') return { ...node, min: { ...node.min, width: Math.max(1, floor - (width - max)) } }
  return node
}
