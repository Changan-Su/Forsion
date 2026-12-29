/** 列的插入、复制和改名。都是 `(表) => 表` 的纯函数,在存盘队列里重放也成立;新列的编号由调用方在外面取好。 */
import { orderColumns } from './viewCols.js'
import { formFields } from './formView.js'
import { renameColumnAndFormulas } from './formula.js'
import type { DbColumn, DbFile, DbView, DbViewForm } from './types.js'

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
/** 改列名,不动题目:题目一直取列名的问卷,先把原来的字写成题目。 */
export function renameKeepingTitles(d: DbFile, colId: string, name: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || !name || col.name === name) return d
  const kept = keepQuestionLabels(d, colId)
  return { ...kept, columns: renameColumnAndFormulas(kept.columns, colId, name) }
}

/** 关联列失效(**只有**换 refDb / 删列两种)→ 沿它取值的正向 lookup 配置作废:lookupRel 与 lookupCol 一起清
 *  (lookupCol 是旧目标表的列 id,留着也是悬空),列本身保留,ColMenu 显示「待重新配置」。
 *  ⚠️ 关联列改成别的类型**不调这里**:那是可逆的休眠(lookup.ts 只沿 rowlink 列取值,期间为空;改回即恢复),
 *  清了就不可逆 —— 调用点见 DatabaseEmbed.patchCol / delCol。 */
export function detachLookups(columns: DbColumn[], relColId: string): DbColumn[] {
  if (!columns.some((c) => c.type === 'lookup' && c.lookupRel === relColId)) return columns
  return columns.map((c) => (c.type === 'lookup' && c.lookupRel === relColId ? { ...c, lookupRel: undefined, lookupCol: undefined } : c))
}
/** 删一列:列、每行的那一格都去掉,沿它取值的引用列作废。视图和问卷里记着这一列的地方不清理,读的时候会跳过;
 *  所以撤销把列放回来,那些地方自己就接上了。第一列是每行的标题,由调用方先挡。 */
export const deleteColumn = (d: DbFile, colId: string): DbFile => ({
  ...d,
  columns: detachLookups(d.columns.filter((c) => c.id !== colId), colId),
  rows: d.rows.map((r) => {
    if (!(colId in r.cells)) return r
    const cells = { ...r.cells }
    delete cells[colId]
    return { ...r, cells }
  }),
})

// ── 挪位置 ───────────────────────────────────────────────────────────────────

export interface HasId { id: string }

/**
 * 把 dragId 那一行移到 targetId 之前/之后。任一 id 不存在、或拖到自己身上 → 原样返回**同一个数组引用**
 * (调用方据此跳过写盘,不产生一次无意义的保存 + 撤销点)。
 */
export function moveRow<T extends HasId>(rows: T[], dragId: string, targetId: string, after: boolean): T[] {
  if (dragId === targetId) return rows
  const from = rows.findIndex((r) => r.id === dragId)
  const to = rows.findIndex((r) => r.id === targetId)
  if (from < 0 || to < 0) return rows
  const out = rows.slice()
  const [moved] = out.splice(from, 1)
  // 摘掉 from 之后,target 在新数组里的下标可能左移一位 —— 必须重新定位,不能拿旧的 to 算。
  const at = out.findIndex((r) => r.id === targetId)
  out.splice(after ? at + 1 : at, 0, moved)
  return out
}

/**
 * 列重排的**权威**落点计算(多维表列序 = columns 数组序)。
 *
 * ⚠️ 首列是标题列:`dbRowTitle` 恒取 `columns[0]`,看板/日历/画廊的卡片标题、以及**别的表 rowlink
 * 芯片上显示的文字**都从它来。所以它既不能被拖走、别的列也不能插到它前面 —— 否则拖一下列顺序,
 * 全库的关联芯片会集体改名。
 *
 * 闸**必须按传入的这个数组算**,不能由调用方在外面用渲染期快照先判好再传进来:dbStore 的 mutate
 * 回调会被排进 pendingOps,并在 CAS 冲突 / 外部热重载后**重放到重读出来的新数据上**;那份数据的
 * 首列可能已被外部改掉,拿旧首列判 = 闸在重放那一刻失效(Codex 评审抓的 high)。写成纯函数是为了
 * 让这条性质结构性成立 —— 谁调用它,判据都来自它当时看到的 columns。
 */
export function moveColumn<T extends HasId>(columns: T[], dragId: string, targetId: string, after: boolean): T[] {
  const id0 = columns[0]?.id
  if (!id0 || dragId === id0) return columns
  return moveRow(columns, dragId, targetId, targetId === id0 ? true : after)
}
