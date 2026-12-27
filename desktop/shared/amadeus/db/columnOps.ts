/** 列的插入、复制和改名。都是 `(表) => 表` 的纯函数,在存盘队列里重放也成立;新列的编号由调用方在外面取好。 */
import { orderColumns } from './viewCols'
import { formFields } from './formView'
import { renameColumnAndFormulas } from './formula'
import type { DbColumn, DbFile, DbView, DbViewForm } from './schema'

/** 插到 anchor 的左边或右边。首列是标题列,谁也不能插到它前面。
 *  正在看的视图自己排了列序的,新列也插进那份列序;不插的话它会跑到最后。 */
export function insertColumn(d: DbFile, viewId: string, col: DbColumn, anchorId: string, side: 'left' | 'right'): DbFile {
  if (d.columns.some((c) => c.id === col.id)) return d
  const put = <T,>(list: T[], at: number, item: T): T[] => [...list.slice(0, at), item, ...list.slice(at)]
  const place = (ids: string[]): number => {
    const i = ids.indexOf(anchorId)
    return i < 0 ? ids.length : Math.max(ids.length ? 1 : 0, i + (side === 'right' ? 1 : 0))
  }
  const columns = put(d.columns, place(d.columns.map((c) => c.id)), col)
  const view = d.views?.find((v) => v.id === viewId)
  if (!view?.order) return { ...d, columns }
  const shown = orderColumns(d.columns, view.order).map((c) => c.id)
  return { ...d, columns, views: d.views!.map((v) => (v.id === viewId ? { ...v, order: put(shown, place(shown), col.id) } : v)) }
}

/** 连数据复制一列,放在原列右边。自动编号、创建时间这些也照抄已有的值,之后各自往下走;
 *  公式、引用的值是算出来的,抄配置就够,盘上本来也没有它们的格子。 */
export function copyColumn(d: DbFile, viewId: string, colId: string, newId: string, baseName: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col) return d
  // 按列名写入时先认编号再认名字,两样都避开
  const names = new Set(d.columns.flatMap((c) => [c.name.trim().toLowerCase(), c.id.toLowerCase()]))
  let name = baseName
  for (let i = 2; names.has(name.trim().toLowerCase()); i++) name = `${baseName} ${i}`
  const next = insertColumn(d, viewId, { ...structuredClone(col), id: newId, name }, colId, 'right')
  return next === d ? d : { ...next, rows: next.rows.map((r) => (colId in r.cells ? { ...r, cells: { ...r.cells, [newId]: structuredClone(r.cells[colId]) } } : r)) }
}

/** 笔记视图改属性名:列的编号就是属性名,所以各视图里按编号记着这一列的地方一起换。 */
export function renameColumnId(d: DbFile, from: string, to: string): DbFile {
  if (from === to || !d.columns.some((c) => c.id === from) || d.columns.some((c) => c.id === to)) return d
  const id = <T,>(v: T): T => (v === from ? to as T : v)
  const ids = <T,>(list: T[] | undefined): T[] | undefined => list?.map(id)
  const keys = <T,>(map: Record<string, T> | undefined): Record<string, T> | undefined => map && Object.fromEntries(Object.entries(map).map(([k, v]) => [id(k), v]))
  /** 只换这一视图本来就有的键:凭空多出 undefined 的键会被写盘校验拒掉。 */
  const swap = <T extends object>(o: T, how: { [K in keyof T]?: (v: T[K]) => T[K] }): T => {
    const next = { ...o }
    for (const k of Object.keys(how) as (keyof T)[]) if (next[k] !== undefined) next[k] = how[k]!(next[k])
    return next
  }
  const sorted = <T extends { colId: string }>(s: T): T => ({ ...s, colId: id(s.colId) })
  const views = d.views?.map((v) => swap<DbView>(v, {
    groupBy: id, treeCol: id, valueCol: id, dateCol: id, freezeCol: id, hidden: ids, order: ids, widths: keys, stats: keys,
    filters: (list) => list?.map(sorted), sorts: (list) => list?.map(sorted), sort: (s) => s && sorted(s),
    fold: (f) => f && swap(f, { by: ids, timeCol: id }), gantt: (g) => g && swap(g, { startCol: id, endCol: id }),
    form: (f) => f && swap<DbViewForm>(f, { fields: ids, required: ids, labels: keys, desc: keys, layout: keys, defaults: keys, submitterCol: id,
      fills: (all) => keys(all && Object.fromEntries(Object.entries(all).map(([q, m]) => [q, Object.fromEntries(Object.entries(m).map(([o, x]) => [o, { ...x, col: id(x.col) }]))]))),
      when: (all) => keys(all && Object.fromEntries(Object.entries(all).map(([q, w]) => [q, { ...w, col: id(w.col) }]))),
    }),
  }))
  return { ...d, columns: renameColumnAndFormulas(d.columns, from, to, to), ...(views ? { views } : {}) }
}

/** 改列名之前,把还在用列名当题目的问卷各写一份原来的名字:在表里改列名,发出去的题目不跟着变。 */
export function keepQuestionLabels(d: DbFile, colId: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || !d.views) return d
  let touched = false
  const views = d.views.map((v) => {
    if (v.type !== 'form' || Object.hasOwn(v.form?.labels ?? {}, colId) || !formFields(d.columns, v).some((c) => c.id === colId)) return v
    touched = true
    return { ...v, form: { ...v.form, labels: { ...v.form?.labels, [colId]: col.name } } }
  })
  return touched ? { ...d, views } : d
}
