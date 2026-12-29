/** 多维表的撤销:一次改动 → 它动过的那几处(前后两个值)。撤销 = 在**最新的表**上把那几处改回去。
 *
 *  不能还原整份快照:存盘队列会在冲突后把改动重放到重读的表上,后台还会并入问卷答案、别的设备也在写,
 *  快照一盖这些就没了。所以每一处都先核对「现在还是我改成的那个值」,已经被别处改掉的跳过,不覆盖。
 *  问卷的一类设置(题目文字、必填、默认值……)整类比:别处改过同一类里的另一道题,这一类就不退。
 *  `intake`(问卷并到第几份)、`tableId`、版本号不在这里:它们不是用户的编辑。纯逻辑,不碰存储。 */
import { UPDATED_TYPE } from './stamp.js'
import type { CellValue, DbColumn, DbFile, DbRow, DbView } from './types.js'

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
  /** 每一项前后最近的、另一边也有的那个:连着删几行时,邻居本身也没了,认它没用。 */
  const places = (list: T[], other: Map<string, T>): Place[] => {
    const out: Place[] = list.map(() => ({ prev: null, next: null }))
    let near: string | null = null
    list.forEach((x, i) => { out[i].prev = near; if (other.has(x.id)) near = x.id })
    near = null
    for (let i = list.length - 1; i >= 0; i--) { out[i].next = near; if (other.has(list[i].id)) near = list[i].id }
    return out
  }
  if (before.some((x) => !now.has(x.id))) { const at = places(before, now); before.forEach((x, i) => { if (!now.has(x.id)) step(x, at[i], false) }) }
  const at = after.some((x) => !was.has(x.id)) ? places(after, was) : []
  after.forEach((x, i) => { if (!was.has(x.id)) step(x, at[i], true); else if (was.get(x.id) !== x) pair(was.get(x.id)!, x) })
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

/** 一批放回列表。先认前面那个邻居,再认后面那个,都不在就放最后;落在同一处的几个保持原来的先后。
 *  items 按原来的先后给;已经在列表里的不再放(别处先加回来了),同一处排在它后面的就跟着它走。 */
function insertAll<T extends { id: string }>(list: T[], items: Array<{ item: T; at: Place }>): T[] {
  if (!items.length) return list
  let here: { at: Place; id: string } | null = null
  const index = new Map(list.map((x, i) => [x.id, i])), slots = new Map<number, T[]>()
  for (const { item, at } of items) {
    if (index.has(item.id)) { here = { at, id: item.id }; continue }
    const after = here && here.at.prev === at.prev && here.at.next === at.next ? here.id : at.prev
    const prev = after === null ? undefined : index.get(after), next = at.next === null ? undefined : index.get(at.next)
    const i = prev !== undefined ? prev + 1 : next !== undefined ? next : at.prev === null ? 0 : list.length
    const slot = slots.get(i)
    if (slot) slot.push(item); else slots.set(i, [item])
  }
  const out: T[] = []
  for (let i = 0; i <= list.length; i++) { out.push(...(slots.get(i) ?? [])); if (i < list.length) out.push(list[i]) }
  return out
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

export interface UndoResult {
  db: DbFile
  /** 真改回去的处数。 */
  done: number
  /** 已经被别处改掉、没动的处数。 */
  skipped: number
  /** 真改回去的那几处。反方向再走一次时只走它们:跳过的那些现在是别人的内容。 */
  applied: UndoPatch
}

/** 建行时程序写的列:自动编号在冲突重放时会重算,创建 / 修改时间差一分钟,都不算被人改过。 */
const STAMPED = new Set([UPDATED_TYPE, 'autonumber', 'created'])
const unique = (list: { id: string }[] = []): boolean => new Set(list.map((x) => x.id)).size === list.length

/** 把一次改动撤销(undo)或重做(redo),套在当前的表上。纯函数:存盘冲突后重放到更新的表上也成立。 */
export function applyUndo(d: DbFile, patch: UndoPatch, dir: 'undo' | 'redo'): UndoResult {
  // 编号重复的表认不出该改哪一个
  if (![d.rows, d.columns, d.views].every((l) => unique(l))) return { db: d, done: 0, skipped: patch.length, applied: [] }
  let rows = d.rows, columns = d.columns, views = d.views, skipped = 0
  const back = dir === 'undo', applied = new Set<UndoStep>()
  const hit = (s: UndoStep, ok: boolean): boolean => { if (ok) applied.add(s); else skipped++; return ok }
  const auto = new Set(columns.filter((c) => STAMPED.has(c.type)).map((c) => c.id))
  const plain = (r: DbRow): object => ({ body: r.body, cells: Object.fromEntries(Object.entries(r.cells).filter(([k, v]) => !auto.has(k) && v != null)) })
  type Of<T extends UndoStep['t']> = Extract<UndoStep, { t: T }>
  // 格子按行收在一起改,改一整列时才不会每格都拷一遍行数组
  const cells = new Map<string, Array<Of<'cell' | 'body'>>>()
  const addRows: Of<'row'>[] = [], dropRows = new Map<string, Of<'row'>>(), addCols: Of<'col'>[] = [], dropCols: Of<'col'>[] = [], addViews: Of<'view'>[] = []
  const rowIds = new Set(rows.map((r) => r.id))
  for (const s of patch) {
    if (s.t === 'cell' || s.t === 'body') { const l = cells.get(s.row); if (l) l.push(s); else cells.set(s.row, [s]) }
    else if (s.t === 'row') { if (s.on === back) dropRows.set(s.row.id, s); else { addRows.push(s); hit(s, !rowIds.has(s.row.id)) } }
    else if (s.t === 'col') { if (s.on === back) dropCols.push(s); else { addCols.push(s); hit(s, !columns.some((c) => c.id === s.column.id)) } }
    else if (s.t === 'view') {
      const cur = views?.find((v) => v.id === s.view.id)
      // 后来又被改过的视图留着;最后一张也不删,没有视图的表打不开
      if (s.on === back) { if (hit(s, !!cur && same(cur, s.view) && views!.length > 1)) views = views!.filter((v) => v.id !== s.view.id) }
      else if (hit(s, !cur)) addViews.push(s)
    } else if (s.t === 'colKey') {
      const c = columns.find((x) => x.id === s.col)
      if (hit(s, !!c && same(get(c, s.key), back ? s.now : s.was))) columns = columns.map((x) => (x.id === s.col ? put(x, s.key, back ? s.was : s.now) : x))
    } else if (s.t === 'viewKey') {
      const v = views?.find((x) => x.id === s.view), inner = s.key.startsWith('form.') ? s.key.slice(5) : null
      if (!hit(s, !!v && same(inner ? get(v.form, inner) ?? blank(inner) : get(v, s.key), back ? s.now : s.was))) continue
      const to = back ? s.was : s.now
      views = views!.map((x) => (x.id !== s.view ? x : inner ? { ...x, form: put(x.form ?? {}, inner, to) } : put(x, s.key, to)))
    } else {
      const from = back ? s.now : s.was, to = back ? s.was : s.now
      const next = s.of === 'rows' ? reorder(rows, from, to) : reorder(columns, from, to)
      if (hit(s, !!next)) { if (s.of === 'rows') rows = next as DbRow[]; else columns = next as DbColumn[] }
    }
  }
  columns = insertAll(columns, addCols.map((s) => ({ item: s.column, at: s.at })))
  if (addViews.length) views = insertAll(views ?? [], addViews.map((s) => ({ item: s.view, at: s.at })))
  if (dropRows.size) {
    // 新加的行后来又被别处改过,就留着
    const here = new Map(rows.filter((r) => dropRows.has(r.id)).map((r) => [r.id, r]))
    const gone = new Set([...dropRows].filter(([id, s]) => hit(s, here.has(id) && same(plain(here.get(id)!), plain(s.row)))).map(([id]) => id))
    if (gone.size) rows = rows.filter((r) => !gone.has(r.id))
  }
  rows = insertAll(rows, addRows.map((s) => ({ item: s.row, at: s.at })))
  if (cells.size) {
    const seen = new Set<string>(), has = new Set(columns.map((c) => c.id))
    rows = rows.map((r) => {
      const steps = cells.get(r.id)
      if (!steps) return r
      seen.add(r.id)
      let next = r
      for (const s of steps) {
        const from = back ? s.now : s.was, to = back ? s.was : s.now
        if (s.t === 'body') { if (hit(s, same(next.body, from))) next = put(next, 'body', to) }
        // 那一列已经被删了就不往回写:写了也没有地方看
        else if (hit(s, same(next.cells[s.col], from) && (to === undefined || has.has(s.col)))) next = { ...next, cells: put(next.cells, s.col, to) }
      }
      return next
    })
    for (const [id, steps] of cells) if (!seen.has(id)) skipped += steps.length
  }
  // 新加的列最后才去掉:列改过,里面又填了东西(自己那一步填的上面已经退掉),或者问卷还在用它,就留着。
  // 重做「删除列」不看问卷用不用:用户当时就是在用着的时候删的
  const inUse = (id: string): boolean => !!views?.some(({ form: f }) => f && (f.fields?.includes(id) || Object.values(f.when ?? {}).some((w) => w.col === id)
    || Object.entries(f.fills ?? {}).some(([q, m]) => (q === id && Object.keys(m).length > 0) || Object.values(m).some((x) => x.col === id))))
  for (const s of dropCols) {
    const c = columns.find((x) => x.id === s.column.id)
    if (hit(s, !!c && !(back && inUse(c.id)) && same({ ...c, width: 0 }, { ...s.column, width: 0 }) && !rows.some((r) => r.cells[c.id] != null && r.cells[c.id] !== ''))) columns = columns.filter((x) => x.id !== s.column.id)
  }
  const done = applied.size
  return { db: done ? { ...d, rows, columns, ...(views ? { views } : {}) } : d, done, skipped, applied: patch.filter((s) => applied.has(s)) }
}
