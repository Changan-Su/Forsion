/** 列的插入、复制和改名。都是 `(表) => 表` 的纯函数,在存盘队列里重放也成立;新列的编号由调用方在外面取好。 */
import { orderColumns } from './viewCols'
import { formFields } from './formView'
import type { DbColumn, DbFile } from './schema'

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
