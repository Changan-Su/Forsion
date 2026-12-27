/** 表格选区的纯逻辑。选区只记行编号和列编号,用到时再对着当前显示的行列算出下标:
 *  筛选、排序、折叠之后还认得出是哪几格,中间的行没画出来也能复制、清空、填充。 */

/** 显示出来的一处行。同一行会同时出现在几个组里,key 把它们分开;普通表的 key 就是行编号。 */
export interface GridSlot { key: string; rowId: string; group?: string }
export interface GridPoint extends GridSlot { col: string }
export type GridSel =
  | { kind: 'cells'; anchor: GridPoint; focus: GridPoint }
  | { kind: 'cols'; anchor: string; focus: string }
  /** 勾选的整行,记的是 slot 的 key。 */
  | { kind: 'rows'; keys: string[] }
export interface GridShape { slots: readonly GridSlot[]; cols: readonly string[] }
export interface GridRect { r0: number; r1: number; c0: number; c1: number }
export type GridStep = 'left' | 'right' | 'up' | 'down' | 'next' | 'previous' | 'home' | 'end' | 'top' | 'bottom' | 'first' | 'last'

export const slotOf = (rowId: string, group?: string): GridSlot => (group === undefined ? { key: rowId, rowId } : { key: JSON.stringify([group, rowId]), rowId, group })
export const single = (p: GridPoint): GridSel => ({ kind: 'cells', anchor: p, focus: p })

/** 这一处还在就用它;改了分组的值,行会跳到别的组里,这时跟着行走。 */
export function rowIndexOf(slots: readonly GridSlot[], at: GridSlot): number {
  const exact = slots.findIndex((s) => s.key === at.key)
  return exact >= 0 ? exact : slots.findIndex((s) => s.rowId === at.rowId)
}
const pointIndex = (g: GridShape, p: GridPoint): { r: number; c: number } | null => {
  const r = rowIndexOf(g.slots, p), c = g.cols.indexOf(p.col)
  return r < 0 || c < 0 ? null : { r, c }
}
const pointAt = (g: GridShape, r: number, c: number): GridPoint => ({ ...g.slots[r], col: g.cols[c] })
const span = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a])

/** 选区盖住的下标范围。端点的行或列已经不在(被筛掉、删掉、隐藏)就是 null。勾选的整行可以不连续,不归这里。 */
export function rectOf(sel: GridSel | null, g: GridShape): GridRect | null {
  if (!sel || sel.kind === 'rows') return null
  if (sel.kind === 'cols') {
    const a = g.cols.indexOf(sel.anchor), b = g.cols.indexOf(sel.focus)
    if (a < 0 || b < 0) return null
    const [c0, c1] = span(a, b)
    return { r0: 0, r1: g.slots.length - 1, c0, c1 }
  }
  const a = pointIndex(g, sel.anchor), b = pointIndex(g, sel.focus)
  if (!a || !b) return null
  const [r0, r1] = span(a.r, b.r), [c0, c1] = span(a.c, b.c)
  return { r0, r1, c0, c1 }
}
export const isSingle = (r: GridRect): boolean => r.r0 === r.r1 && r.c0 === r.c1

/** 选中的行(一行出现几处只算一次)和列,都按显示顺序。复制、清空、批量改都从这里取。 */
export function targetsOf(sel: GridSel | null, g: GridShape): { slots: GridSlot[]; cols: string[] } | null {
  if (sel?.kind === 'rows') {
    const want = new Set(sel.keys), slots = uniqueRows(g.slots.filter((s) => want.has(s.key)))
    return slots.length ? { slots, cols: [...g.cols] } : null
  }
  const r = rectOf(sel, g)
  return r && r.r1 >= r.r0 ? { slots: g.slots.slice(r.r0, r.r1 + 1), cols: g.cols.slice(r.c0, r.c1 + 1) } : null
}
export function uniqueRows(slots: readonly GridSlot[]): GridSlot[] {
  const seen = new Set<string>()
  return slots.filter((s) => !seen.has(s.rowId) && !!seen.add(s.rowId))
}

/** 方向键左右停在本行两头;Tab 走到行尾换到下一行。走不动就留在原地。 */
export function stepPoint(g: GridShape, from: GridPoint, step: GridStep): GridPoint | null {
  const at = pointIndex(g, from)
  if (!at) return null
  let { r, c } = at
  const w = g.cols.length, last = g.slots.length - 1
  if (step === 'left') c = Math.max(0, c - 1)
  else if (step === 'right') c = Math.min(w - 1, c + 1)
  else if (step === 'up') r = Math.max(0, r - 1)
  else if (step === 'down') r = Math.min(last, r + 1)
  else if (step === 'home') c = 0
  else if (step === 'end') c = w - 1
  else if (step === 'top') r = 0
  else if (step === 'bottom') r = last
  else if (step === 'first') { r = 0; c = 0 }
  else if (step === 'last') { r = last; c = w - 1 }
  else {
    const n = r * w + c + (step === 'next' ? 1 : -1)
    if (n >= 0 && n < w * g.slots.length) { r = Math.floor(n / w); c = n % w }
  }
  return pointAt(g, r, c)
}
/** 方向键走一步;extend(按着 Shift)只挪动选区的另一头。 */
export function stepSel(sel: GridSel | null, g: GridShape, step: GridStep, extend: boolean): GridSel | null {
  if (sel?.kind === 'cols') return g.slots.length ? stepSel(single({ ...g.slots[0], col: sel.focus }), g, step === 'down' ? 'home' : step, false) : sel
  if (sel?.kind !== 'cells') return sel
  const next = stepPoint(g, extend ? sel.focus : sel.anchor, step)
  if (!next) return sel
  return extend ? { ...sel, focus: next } : single(next)
}
export const extendTo = (sel: GridSel | null, p: GridPoint): GridSel => (sel?.kind === 'cells' ? { ...sel, focus: p } : single(p))
export const selectAll = (g: GridShape): GridSel | null =>
  g.slots.length && g.cols.length ? { kind: 'cells', anchor: pointAt(g, 0, 0), focus: pointAt(g, g.slots.length - 1, g.cols.length - 1) } : null

/** 勾一行 / 取消一行;range = 按着 Shift,从上次勾的那行一路勾到这行。 */
export function toggleRow(sel: GridSel | null, slots: readonly GridSlot[], key: string, range = false): GridSel | null {
  const keys = sel?.kind === 'rows' ? sel.keys : []
  if (range && keys.length) {
    const from = slots.findIndex((s) => s.key === keys[keys.length - 1]), to = slots.findIndex((s) => s.key === key)
    if (from >= 0 && to >= 0) {
      const [a, b] = span(from, to), added = slots.slice(a, b + 1).map((s) => s.key)
      return { kind: 'rows', keys: [...new Set([...keys, ...added])] }
    }
  }
  const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
  return next.length ? { kind: 'rows', keys: next } : null
}
/** 显示中的哪些行勾着;被筛掉的不算,批量操作只动看得见的行。 */
export const checkedSlots = (sel: GridSel | null, slots: readonly GridSlot[]): GridSlot[] => {
  if (sel?.kind !== 'rows') return []
  const want = new Set(sel.keys)
  return slots.filter((s) => want.has(s.key))
}
