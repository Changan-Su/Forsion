/** 选区在表里的位置:把行列下标量成滚动容器里的像素框。冻住的列不跟着横向滚,选区滚到它们底下的部分要剪掉。 */
import { isSingle, rectOf, rowIndexOf, type GridSel, type GridShape } from './gridSelection'

export interface Box { x: number; y: number; w: number; h: number }
export interface Painted {
  /** cut = 左边滚进了冻住的列底下,这一侧不画边。 */
  frames: (Box & { cut?: boolean })[]
  fills: { box: Box; /** 起点那格不铺底。 */ hole?: Box }[]
  handle?: { x: number; y: number }
  /** 选区起点那格;看不见的输入框放在这里,输入法的候选窗才挨着它。 */
  origin?: Box
}
export const NOTHING: Painted = { frames: [], fills: [] }

const mounted = new WeakMap<HTMLElement, Map<string, HTMLElement>>()
/** 画出来的每一处行。拖选时每一帧要查好几次,记到下一次重画(forgetRows)为止。 */
export function rowEls(host: HTMLElement): Map<string, HTMLElement> {
  let rows = mounted.get(host)
  if (!rows) mounted.set(host, rows = new Map([...host.querySelectorAll<HTMLElement>('.amx-db-row[data-slot]')].map((el) => [el.dataset.slot!, el])))
  return rows
}
export const forgetRows = (host: HTMLElement): void => { mounted.delete(host) }
export const cellIn = (row: HTMLElement | undefined, col: string): HTMLElement | null =>
  (row ? ([...row.children] as HTMLElement[]).find((c) => c.dataset.gcol === col) : null) ?? null
const isFrozen = (cell: HTMLElement): boolean => getComputedStyle(cell).position === 'sticky'
/** 冻住的那几列最右边到哪里(视口坐标);没冻就是 null。 */
export function frozenEdge(host: HTMLElement, row: HTMLElement): number | null {
  if (host.dataset.freeze === undefined) return null
  const frozen = ([...row.children] as HTMLElement[]).filter(isFrozen)
  return frozen.length ? frozen[frozen.length - 1].getBoundingClientRect().right : null
}

export function paint(host: HTMLElement, sel: GridSel | null, g: GridShape, opts: { fillTo?: number; handle: boolean }): Painted {
  const rect = rectOf(sel, g)
  if (!sel || !rect || rect.r1 < rect.r0) return NOTHING
  const rows = rowEls(host), base = host.getBoundingClientRect(), k = base.width / host.offsetWidth || 1 // 界面缩放下 rect 和样式里的像素不是一回事
  const px = (l: number, t: number, r: number, b: number): Box => ({ x: (l - base.left) / k + host.scrollLeft - host.clientLeft, y: (t - base.top) / k + host.scrollTop - host.clientTop, w: (r - l) / k, h: (b - t) / k })
  /** 从第 c0 列到第 c1 列看得见的那一段。cut = 起点滚进了冻住的列底下;end = 终点那一列还露着。 */
  const across = (row: HTMLElement, c0: number, c1: number): { l: number; r: number; cut: boolean; end: boolean } | null => {
    const a = cellIn(row, g.cols[c0]), b = cellIn(row, g.cols[c1])
    if (!a || !b) return null
    const l = a.getBoundingClientRect().left, r = b.getBoundingClientRect().right, edge = frozenEdge(host, row)
    if (edge === null || isFrozen(b)) return { l, r, cut: false, end: true }
    const end = r > edge + 0.5
    if (!isFrozen(a)) return end ? { l: Math.max(l, edge), r, cut: l < edge - 0.5, end } : null
    let last = a
    if (!end) for (let c = c0; c <= c1; c++) { const cell = cellIn(row, g.cols[c]); if (cell && isFrozen(cell)) last = cell; else break }
    return { l, r: end ? r : last.getBoundingClientRect().right, cut: false, end }
  }
  const out: Painted = { frames: [], fills: [] }
  const last = Math.min(g.slots.length - 1, Math.max(rect.r1, opts.fillTo ?? -1)), origin = sel.kind === 'cells' ? sel.active ?? sel.anchor : null, anchorAt = origin ? rowIndexOf(g.slots, origin) : -1
  for (let from = rect.r0; from <= last;) {
    let to = from
    while (to < last && (sel.kind === 'cols' || g.slots[to + 1].group === g.slots[from].group)) to++
    // 中间的行可以没画出来,两头取画出来的最外面那行
    let a = from, b = to
    while (a < to && !rows.has(g.slots[a].key)) a++
    while (b > a && !rows.has(g.slots[b].key)) b--
    const top = rows.get(g.slots[a].key), bottom = rows.get(g.slots[b].key), x = top && across(top, rect.c0, rect.c1)
    if (top && bottom && x) {
      const head = sel.kind === 'cols' ? host.querySelector<HTMLElement>(':scope > .amx-db-hrow') : null
      const box = px(x.l, (head ?? top).getBoundingClientRect().top, x.r, bottom.getBoundingClientRect().bottom)
      out.frames.push(x.cut ? { ...box, cut: true } : box)
      let hole: Box | undefined
      if (origin && anchorAt >= from && anchorAt <= to) {
        const c = g.cols.indexOf(origin.col), row = rows.get(g.slots[anchorAt].key), ax = row && across(row, c, c)
        if (row && ax) { const r = row.getBoundingClientRect(); hole = px(ax.l, r.top, ax.r, r.bottom); out.origin = hole }
      }
      if (!isSingle(rect)) out.fills.push({ box, ...(hole ? { hole } : {}) })
      if (to === last && opts.handle && sel.kind === 'cells' && x.end && !x.cut) out.handle = { x: box.x + box.w, y: box.y + box.h }
    }
    from = to + 1
  }
  return out
}
