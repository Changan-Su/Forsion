/** 表格选区的纯逻辑。选区只记行编号和列编号,用到时再对着当前显示的行列算出下标:
 *  筛选、排序、折叠之后还认得出是哪几格,中间的行没画出来也能复制、清空、填充。 */

/** 显示出来的一处行。同一行会同时出现在几个组里,key 把它们分开;普通表的 key 就是行编号。 */
export interface GridSlot { key: string; rowId: string; group?: string }
export interface GridPoint extends GridSlot { col: string }
export type GridSel =
  /** active:全选之后打字、按方向键仍然认原来那一格;不给就是 anchor。 */
  | { kind: 'cells'; anchor: GridPoint; focus: GridPoint; active?: GridPoint }
  | { kind: 'cols'; anchor: string; focus: string }
  /** 勾选的整行,记的是 slot 的 key。last = 最后点的那一行,按着 Shift 再点就从它算起。 */
  | { kind: 'rows'; keys: string[]; last: string }
export interface GridShape {
  slots: readonly GridSlot[]
  cols: readonly string[]
  /** 哪张表的哪个视图。 */
  scope?: string
  /** 折叠着的组。里面的行没显示,不等于行换了组。 */
  folded?: readonly string[]
}
export interface GridRect { r0: number; r1: number; c0: number; c1: number }
export type GridStep = 'left' | 'right' | 'up' | 'down' | 'next' | 'previous' | 'home' | 'end' | 'top' | 'bottom' | 'first' | 'last'

export const slotOf = (rowId: string, group?: string): GridSlot => (group === undefined ? { key: rowId, rowId } : { key: JSON.stringify([group, rowId]), rowId, group })
export const single = (p: GridPoint): GridSel => ({ kind: 'cells', anchor: p, focus: p })

/** 每一处行排第几。拖选时每一帧都要查,几千行的表按数组找太慢;一份行序只建一次。 */
const indexes = new WeakMap<readonly GridSlot[], Map<string, number>>()
export function rowIndexOf(slots: readonly GridSlot[], at: { key: string }): number {
  let index = indexes.get(slots)
  if (!index) { index = new Map(); for (let i = slots.length - 1; i >= 0; i--) index.set(slots[i].key, i); indexes.set(slots, index) }
  return index.get(at.key) ?? -1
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

/** 选中的行和列,都按显示顺序。同一行在几个组里各出现一次时只算一次:复制、粘贴、清空、填充都从这里取,
 *  复制出去的第几行和贴回来的第几行才是同一行。 */
export function targetsOf(sel: GridSel | null, g: GridShape): { slots: GridSlot[]; cols: string[] } | null {
  if (sel?.kind === 'rows') {
    const want = new Set(sel.keys), slots = uniqueRows(g.slots.filter((s) => want.has(s.key)))
    return slots.length ? { slots, cols: [...g.cols] } : null
  }
  const r = rectOf(sel, g)
  return r && r.r1 >= r.r0 ? { slots: uniqueRows(g.slots.slice(r.r0, r.r1 + 1)), cols: g.cols.slice(r.c0, r.c1 + 1) } : null
}
export function uniqueRows(slots: readonly GridSlot[]): GridSlot[] {
  const seen = new Set<string>()
  return slots.filter((s) => !seen.has(s.rowId) && !!seen.add(s.rowId))
}

// —— 表变了以后选区还作不作数 ——

/** 选中那一刻盖住的行和列。 */
export interface GridSeen { scope?: string; rows: readonly string[]; cols: readonly string[] }
export function seenOf(sel: GridSel | null, g: GridShape): GridSeen | null {
  const r = rectOf(sel, g)
  return r && { scope: g.scope, rows: g.slots.slice(r.r0, r.r1 + 1).map((s) => s.key), cols: g.cols.slice(r.c0, r.c1 + 1) }
}
const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false
  if (a.every((x, i) => x === b[i])) return true
  const has = new Set(a)
  return b.every((x) => has.has(x))
}
/** 那一处不在了:改了分组的值,行会跳到别的组,只剩一处就跟过去。组只是折叠起来的不跟。 */
function follow(g: GridShape, at: GridSlot): GridSlot | null {
  const exact = g.slots.find((s) => s.key === at.key)
  if (exact) return exact
  if (at.group === undefined || g.folded?.includes(at.group)) return null
  const moved = g.slots.filter((s) => s.rowId === at.rowId)
  return moved.length === 1 ? moved[0] : null
}
/** 重画之后核对:选区只作用在用户选过的格子上。盖住的行列多了、少了、换了,就退成起点那一格;起点也不在了就取消。
 *  只是换了先后、或者中间的行没画出来,选区照旧。 */
export function settle(sel: GridSel | null, seen: GridSeen | null, g: GridShape): GridSel | null {
  if (!sel) return null
  if (sel.kind === 'rows') {
    if (seen && seen.scope !== g.scope) return null
    const byKey = new Map(g.slots.map((s) => [s.key, s]))
    if (sel.keys.every((k) => byKey.has(k))) return sel
    const keys = sel.keys.flatMap((k) => (byKey.has(k) ? [k] : follow(g, slotFromKey(k))?.key ?? []))
    return keys.length ? { kind: 'rows', keys: [...new Set(keys)], last: keys.includes(sel.last) ? sel.last : keys[keys.length - 1] } : null
  }
  const now = seenOf(sel, g)
  if (seen && now && seen.scope === now.scope && sameSet(seen.rows, now.rows) && sameSet(seen.cols, now.cols)) return sel
  if (sel.kind === 'cols') return g.slots.length && g.cols.includes(sel.anchor) ? single({ ...g.slots[0], col: sel.anchor }) : null
  const from = sel.active ?? sel.anchor, slot = follow(g, from)
  return slot && g.cols.includes(from.col) ? single({ ...slot, col: from.col }) : null
}
function slotFromKey(key: string): GridSlot {
  try {
    const at = JSON.parse(key) as unknown
    if (Array.isArray(at) && typeof at[0] === 'string' && typeof at[1] === 'string') return slotOf(at[1], at[0])
  } catch { /* 不分组的表,key 就是行编号 */ }
  return slotOf(key)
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
/** 方向键走一步;extend(按着 Shift)只挪动选区的另一头。整列、整行先回到格子上:整列回第一行,整行回最后点的那一行。 */
export function stepSel(sel: GridSel | null, g: GridShape, step: GridStep, extend: boolean): GridSel | null {
  if (!sel) return sel
  if (sel.kind === 'cols') {
    if (extend && (step === 'left' || step === 'right')) {
      const to = g.cols[g.cols.indexOf(sel.focus) + (step === 'left' ? -1 : 1)]
      return to === undefined ? sel : { ...sel, focus: to }
    }
    if (!g.slots.length || !g.cols.includes(sel.focus)) return sel
    const top = single({ ...g.slots[0], col: sel.focus })
    return step === 'down' || step === 'up' ? top : stepSel(top, g, step, false)
  }
  if (sel.kind === 'rows') {
    const slot = g.slots.find((s) => s.key === sel.last) ?? g.slots.find((s) => sel.keys.includes(s.key))
    if (!slot || !g.cols.length) return sel
    const first = single({ ...slot, col: g.cols[0] })
    return step === 'up' || step === 'down' ? stepSel(first, g, step, false) : first
  }
  const next = stepPoint(g, extend ? sel.focus : sel.active ?? sel.anchor, step)
  if (!next) return sel
  return extend ? { kind: 'cells', anchor: sel.anchor, focus: next } : single(next)
}
export const extendTo = (sel: GridSel | null, p: GridPoint): GridSel => (sel?.kind === 'cells' ? { kind: 'cells', anchor: sel.anchor, focus: p } : single(p))
export const selectAll = (g: GridShape, from: GridSel | null = null): GridSel | null => {
  if (!g.slots.length || !g.cols.length) return null
  const active = from?.kind === 'cells' ? from.active ?? from.anchor : undefined
  return { kind: 'cells', anchor: pointAt(g, 0, 0), focus: pointAt(g, g.slots.length - 1, g.cols.length - 1), ...(active ? { active } : {}) }
}

/** 勾一行 / 取消一行;range = 按着 Shift,从最后点的那一行勾到这行。 */
export function toggleRow(sel: GridSel | null, slots: readonly GridSlot[], key: string, range = false): GridSel | null {
  const keys = sel?.kind === 'rows' ? sel.keys : []
  if (range && sel?.kind === 'rows') {
    const from = slots.findIndex((s) => s.key === sel.last), to = slots.findIndex((s) => s.key === key)
    if (from >= 0 && to >= 0) {
      const [a, b] = span(from, to), added = slots.slice(a, b + 1).map((s) => s.key)
      return { kind: 'rows', keys: [...new Set([...keys, ...added])], last: key }
    }
  }
  const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
  return next.length ? { kind: 'rows', keys: next, last: key } : null
}
/** 显示中的哪些行勾着;被筛掉的不算,批量操作只动看得见的行。 */
export const checkedSlots = (sel: GridSel | null, slots: readonly GridSlot[]): GridSlot[] => {
  if (sel?.kind !== 'rows') return []
  const want = new Set(sel.keys)
  return slots.filter((s) => want.has(s.key))
}
