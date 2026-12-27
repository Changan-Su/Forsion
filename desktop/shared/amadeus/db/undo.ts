/** 多维表的撤销:一次改动 → 它动过的那几处(前后两个值)。撤销 = 在**最新的表**上把那几处改回去。
 *
 *  不能还原整份快照:存盘队列会在冲突后把改动重放到重读的表上,后台还会并入问卷答案、别的设备也在写,
 *  快照一盖这些就没了。所以每一处都先核对「现在还是我改成的那个值」,已经被别处改掉的跳过,不覆盖。
 *  `intake`(问卷并到第几份)、`tableId`、版本号不在这里:它们不是用户的编辑。纯逻辑,不碰存储。 */
import { UPDATED_TYPE } from './stamp'
import type { CellValue, DbColumn, DbFile, DbRow, DbView } from './schema'

type Place = { prev: string | null; next: string | null }
export type UndoStep =
  | { t: 'cell'; row: string; col: string; was: CellValue | undefined; now: CellValue | undefined }
  | { t: 'body'; row: string; was: string | undefined; now: string | undefined }
  /** on = 改动之后在不在。at = 在的时候挨着谁。 */
  | { t: 'row'; row: DbRow; at: Place; on: boolean }
  | { t: 'col'; column: DbColumn; at: Place; on: boolean }
  | { t: 'view'; view: DbView; at: Place; on: boolean }
  | { t: 'colKey'; col: string; key: string; was: unknown; now: unknown }
  /** key 可以是 'form.fields' 这样的两层:问卷设置都在 form 里,整块比会把别处刚改的另一项一起盖掉。 */
  | { t: 'viewKey'; view: string; key: string; was: unknown; now: unknown }
  | { t: 'order'; of: 'rows' | 'columns'; was: string[]; now: string[] }
export type UndoPatch = UndoStep[]

const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  const keys = Object.keys(x).filter((k) => x[k] !== undefined)
  return keys.length === Object.keys(y).filter((k) => y[k] !== undefined).length && keys.every((k) => same(x[k], y[k]))
}
/** 键集合的并集里值不同的那些。 */
const changedKeys = (a: object, b: object, skip: string[] = []): string[] => {
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !skip.includes(k) && !same(x[k], y[k]))
}
/** 这两项空着时写 {}、不去掉键(schema.ts 的 DbViewForm):撤销回到没有,也写成 {}。 */
const blank = (key: string): object | undefined => (key === 'fills' || key === 'when' ? {} : undefined)
const get = (o: object | undefined, k: string): unknown => (o as Record<string, unknown> | undefined)?.[k]

function listSteps<T extends { id: string }>(before: T[], after: T[], step: (item: T, at: Place, on: boolean) => void, pair: (a: T, b: T) => void): void {
  const was = new Map(before.map((x) => [x.id, x])), now = new Map(after.map((x) => [x.id, x]))
  const place = (list: T[], i: number): Place => ({ prev: list[i - 1]?.id ?? null, next: list[i + 1]?.id ?? null })
  before.forEach((x, i) => { if (!now.has(x.id)) step(x, place(before, i), false) })
  after.forEach((x, i) => { if (!was.has(x.id)) step(x, place(after, i), true); else if (was.get(x.id) !== x) pair(was.get(x.id)!, x) })
}
const movedOrder = (before: { id: string }[], after: { id: string }[]): { was: string[]; now: string[] } | null => {
  const now = new Set(after.map((x) => x.id)), was = new Set(before.map((x) => x.id))
  const a = before.filter((x) => now.has(x.id)).map((x) => x.id), b = after.filter((x) => was.has(x.id)).map((x) => x.id)
  return a.every((id, i) => id === b[i]) ? null : { was: a, now: b }
}

/** 一次改动动过哪几处。before、after 是同一个改动函数的入参和结果(没变的行、列引用相同,大表也只看变了的)。 */
export function diffDb(before: DbFile, after: DbFile): UndoPatch {
  const out: UndoPatch = []
  // 编号重复的表(手改过文件)认不出改的是哪一行,整次不记
  const unique = (list: { id: string }[] = []): boolean => new Set(list.map((x) => x.id)).size === list.length
  if (![before, after].every((d) => unique(d.rows) && unique(d.columns) && unique(d.views))) return out
  if (before.rows !== after.rows) {
    const auto = new Set(after.columns.filter((c) => c.type === UPDATED_TYPE).map((c) => c.id))
    listSteps(before.rows, after.rows, (row, at, on) => { out.push({ t: 'row', row, at, on }) }, (a, b) => {
      if (a.cells !== b.cells) for (const col of changedKeys(a.cells, b.cells)) if (!auto.has(col)) out.push({ t: 'cell', row: a.id, col, was: a.cells[col], now: b.cells[col] })
      if (a.body !== b.body) out.push({ t: 'body', row: a.id, was: a.body, now: b.body })
    })
    const moved = movedOrder(before.rows, after.rows)
    if (moved) out.push({ t: 'order', of: 'rows', ...moved })
  }
  if (before.columns !== after.columns) {
    listSteps(before.columns, after.columns, (column, at, on) => { out.push({ t: 'col', column, at, on }) }, (a, b) => {
      for (const key of changedKeys(a, b, ['id'])) out.push({ t: 'colKey', col: a.id, key, was: get(a, key), now: get(b, key) })
    })
    const moved = movedOrder(before.columns, after.columns)
    if (moved) out.push({ t: 'order', of: 'columns', ...moved })
  }
  // 旧文件没有 views,第一次改视图时才写出来:那一次不当成「新建视图」
  if (before.views && after.views && before.views !== after.views) {
    listSteps(before.views, after.views, (view, at, on) => { out.push({ t: 'view', view, at, on }) }, (a, b) => {
      for (const key of changedKeys(a, b, ['id', 'form'])) out.push({ t: 'viewKey', view: a.id, key, was: get(a, key), now: get(b, key) })
      for (const key of changedKeys(a.form ?? {}, b.form ?? {})) {
        const was = get(a.form, key) ?? blank(key), now = get(b.form, key) ?? blank(key)
        if (!same(was, now)) out.push({ t: 'viewKey', view: a.id, key: `form.${key}`, was, now })
      }
    })
  }
  return out
}

/** 值得记进撤销的改动:动了行、列、问卷的题目或设置,或者删了视图。
 *  单独改列宽、排序、筛选、换列显隐不记:按 ⌘Z 的人要的是把内容改回来,不是把看法改回来。 */
export const isUndoable = (patch: UndoPatch): boolean => patch.some((s) =>
  s.t === 'colKey' ? s.key !== 'width' : s.t === 'viewKey' ? s.key.startsWith('form.') : s.t === 'view' ? !s.on : true)

/** 放回列表:先认前一个邻居,再认后一个,都不在就放最后。 */
function insertAt<T extends { id: string }>(list: T[], item: T, at: Place): T[] {
  const prev = at.prev === null ? -1 : list.findIndex((x) => x.id === at.prev)
  const next = at.next === null ? -1 : list.findIndex((x) => x.id === at.next)
  const i = prev >= 0 ? prev + 1 : at.prev === null ? 0 : next >= 0 ? next : list.length
  return [...list.slice(0, i), item, ...list.slice(i)]
}
/** 只在现在的先后还是 from 时改成 to;别处新加的跟着它前面那一个走。 */
function reorder<T extends { id: string }>(list: T[], from: string[], to: string[]): T[] | null {
  const known = new Set(from), here = new Map(list.map((x) => [x.id, x]))
  const cur = list.filter((x) => known.has(x.id)).map((x) => x.id), expect = from.filter((id) => here.has(id))
  if (cur.length !== expect.length || cur.some((id, i) => id !== expect[i])) return null
  const follow = new Map<string | null, T[]>()
  let last: string | null = null
  for (const x of list) if (known.has(x.id)) last = x.id; else follow.set(last, [...(follow.get(last) ?? []), x])
  return [...(follow.get(null) ?? []), ...to.flatMap((id) => (here.has(id) ? [here.get(id)!, ...(follow.get(id) ?? [])] : []))]
}
const put = <T extends object>(o: T, key: string, value: unknown): T => {
  const next = { ...o } as Record<string, unknown>
  if (value === undefined) delete next[key]; else next[key] = value
  return next as T
}

export interface UndoResult { db: DbFile; /** 真改回去的处数。 */ done: number; /** 已经被别处改掉、没动的处数。 */ skipped: number }

/** 把一次改动撤销(undo)或重做(redo),套在当前的表上。纯函数:存盘冲突后重放到更新的表上也成立。 */
export function applyUndo(d: DbFile, patch: UndoPatch, dir: 'undo' | 'redo'): UndoResult {
  let rows = d.rows, columns = d.columns, views = d.views, done = 0, skipped = 0
  const back = dir === 'undo'
  const hit = (ok: boolean): boolean => { if (ok) done++; else skipped++; return ok }
  const auto = new Set(columns.filter((c) => c.type === UPDATED_TYPE).map((c) => c.id))
  const plain = (r: DbRow): object => ({ body: r.body, cells: Object.fromEntries(Object.entries(r.cells).filter(([k, v]) => !auto.has(k) && v != null)) })
  // 格子按行收在一起改,删几千行、改一整列时才不会每格都拷一遍行数组
  const cells = new Map<string, Array<Extract<UndoStep, { t: 'cell' | 'body' }>>>()
  const add: Array<Extract<UndoStep, { t: 'row' }>> = [], drop = new Map<string, DbRow>()
  // 撤销时倒着走:后做的先退
  for (const s of back ? [...patch].reverse() : patch) {
    if (s.t === 'cell' || s.t === 'body') { cells.set(s.row, [...(cells.get(s.row) ?? []), s]); continue }
    if (s.t === 'row') { if (s.on === back) drop.set(s.row.id, s.row); else add.push(s); continue }
    const from = 'was' in s ? (back ? s.now : s.was) : undefined, to = 'was' in s ? (back ? s.was : s.now) : undefined
    if (s.t === 'colKey') {
      const c = columns.find((x) => x.id === s.col)
      if (hit(!!c && same(get(c, s.key), from))) columns = columns.map((x) => (x.id === s.col ? put(x, s.key, to) : x))
    } else if (s.t === 'viewKey') {
      const v = views?.find((x) => x.id === s.view), inner = s.key.startsWith('form.') ? s.key.slice(5) : null
      if (!hit(!!v && same(inner ? get(v.form, inner) ?? blank(inner) : get(v, s.key), from))) continue
      views = views!.map((x) => (x.id !== s.view ? x : inner ? { ...x, form: put(x.form ?? {}, inner, to) } : put(x, s.key, to)))
    } else if (s.t === 'col') {
      const has = columns.some((c) => c.id === s.column.id)
      if (s.on === back) { if (hit(has)) columns = columns.filter((c) => c.id !== s.column.id) }
      else if (hit(!has)) columns = insertAt(columns, s.column, s.at)
    } else if (s.t === 'view') {
      const has = !!views?.some((v) => v.id === s.view.id)
      // 最后一张视图不删:没有视图的表打不开
      if (s.on === back) { if (hit(has && views!.length > 1)) views = views!.filter((v) => v.id !== s.view.id) }
      else if (hit(!has)) views = insertAt(views ?? [], s.view, s.at)
    } else if (s.t === 'order') {
      const next = s.of === 'rows' ? reorder(rows, from as string[], to as string[]) : reorder(columns, from as string[], to as string[])
      if (hit(!!next)) { if (s.of === 'rows') rows = next as DbRow[]; else columns = next as DbColumn[] }
    }
  }
  if (drop.size) {
    // 新加的行后来又被别处改过,就留着
    const here = new Map(rows.filter((r) => drop.has(r.id)).map((r) => [r.id, r]))
    const gone = new Set([...drop].filter(([id, r]) => hit(here.has(id) && same(plain(here.get(id)!), plain(r)))).map(([id]) => id))
    if (gone.size) rows = rows.filter((r) => !gone.has(r.id))
  }
  if (add.length) {
    const have = new Set(rows.map((r) => r.id)), list = [...rows]
    // 删除时是按表里的先后记的,正着放回去,连着删的几行才各归各位
    const at = new Map(list.map((r, i) => [r.id, i]))
    for (const s of back ? add.reverse() : add) {
      if (!hit(!have.has(s.row.id))) continue
      const p = s.at.prev === null ? -1 : at.get(s.at.prev) ?? -2, n = s.at.next === null ? -2 : at.get(s.at.next) ?? -2
      const i = p === -2 ? (n === -2 ? list.length : n) : p + 1
      list.splice(i, 0, s.row)
      have.add(s.row.id)
      for (let k = i; k < list.length; k++) at.set(list[k].id, k)
    }
    rows = list
  }
  if (cells.size) {
    const seen = new Set<string>()
    rows = rows.map((r) => {
      const steps = cells.get(r.id)
      if (!steps) return r
      seen.add(r.id)
      let next = r
      for (const s of steps) {
        const from = back ? s.now : s.was, to = back ? s.was : s.now
        if (s.t === 'body') { if (hit(same(next.body, from))) next = put(next, 'body', to) }
        else if (hit(same(next.cells[s.col], from))) next = { ...next, cells: put(next.cells, s.col, to) }
      }
      return next
    })
    for (const [id, steps] of cells) if (!seen.has(id)) skipped += steps.length
  }
  return { db: done ? { ...d, rows, columns, ...(views ? { views } : {}) } : d, done, skipped }
}
