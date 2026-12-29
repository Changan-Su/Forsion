/** 单选 / 多选列的选项:改名、排序、合并、删除。表格的选项菜单和问卷编辑页共用。
 *  都是 `(表) => 表` 的纯函数,在存盘队列里重放也成立;没变化时原样返回同一个引用。 */
import { groupValueKey } from './groupRows.js'
import type { CellValue, DbColumn, DbFile, DbView, DbViewForm } from './types.js'

/** 每个选项有几行在用。没写进选项列表、但格子里有的值也算在内。 */
export function optionUsage(d: DbFile, colId: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of d.rows) for (const v of new Set(labelsIn(r.cells[colId]))) out.set(v, (out.get(v) ?? 0) + 1)
  return out
}
const labelsIn = (v: CellValue | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : typeof v === 'number' ? [String(v)] : [])

const swap = (v: CellValue | undefined, from: string, to: string): CellValue | undefined =>
  Array.isArray(v) ? (v.includes(from) ? [...new Set(v.map((x) => (x === from ? to : x)))] : v)
    : v === from || (typeof v === 'number' && String(v) === from) ? to : v

/** merge = 并进已有的那项:用那项自己的颜色,没选过也不拿 from 的。 */
const rekey = (map: Record<string, string>, from: string, to: string, merge: boolean): Record<string, string> => {
  if (!Object.hasOwn(map, from)) return map
  const { [from]: value, ...rest } = map
  return merge ? rest : { ...rest, [to]: value }
}
/** 改过两次名的,旧名字直接指到最后那个。 */
const renamedTo = (was: Record<string, string> | undefined, from: string, to: string): Record<string, string> =>
  Object.fromEntries([...Object.entries(was ?? {}).map(([k, v]) => [k, v === from ? to : v]), [from, to]].filter(([k, v]) => k !== v))
/** 这些类型的列没有选项。列换过类型以后 options 还留着(换回来要用),这时改选项名会改到格子里的普通文字。 */
const NO_OPTIONS = new Set(['text', 'number', 'checkbox', 'date', 'url', 'page', 'todo', 'calendarDate', 'rowlink', 'lookup', 'formula', 'file', 'person', 'relation', 'autonumber', 'created', 'updated'])
const strip = (c: DbColumn): DbColumn => {
  const next = { ...c }
  for (const k of ['optionColors', 'optionLabels'] as const) if (next[k] && !Object.keys(next[k]!).length) delete next[k]
  return next
}

/** 问卷里按选项名记着的两处:选中后填空、出现条件。to = null 是选项没了。 */
function swapInForm(f: DbViewForm, colId: string, from: string, to: string | null): DbViewForm {
  let next = f
  const mine = f.fills?.[colId]
  if (mine && Object.hasOwn(mine, from)) {
    const { [from]: fill, ...rest } = mine, { [colId]: _mine, ...others } = f.fills!
    const left = to === null || Object.hasOwn(rest, to) ? rest : { ...rest, [to]: fill }
    next = { ...next, fills: Object.keys(left).length ? { ...f.fills, [colId]: left } : others }
  }
  if (Object.values(f.when ?? {}).some((w) => w.col === colId && w.in.includes(from))) {
    next = { ...next, when: Object.fromEntries(Object.entries(f.when!).flatMap(([id, w]) => {
      if (w.col !== colId || !w.in.includes(from)) return [[id, w]]
      const picks = [...new Set(w.in.flatMap((o) => (o !== from ? [o] : to === null ? [] : [to])))]
      return picks.length ? [[id, { ...w, in: picks }]] : [] // 一项都不剩:条件去掉,这题变成一直显示
    })) }
  }
  return next
}
const inForms = (d: DbFile, colId: string, from: string, to: string | null): Pick<DbFile, 'views'> => {
  const views = d.views?.map((v) => { const form = v.form && swapInForm(v.form, colId, from, to); return form === v.form ? v : { ...v, form } })
  return views?.some((v, i) => v !== d.views![i]) ? { views } : {}
}

/** 视图里按选项名记着的那几处:筛选条件、分组的先后和隐藏、问卷的默认值。 */
function swapInView(v: DbView, colId: string, from: string, to: string, merge: boolean): DbView {
  let next = v
  if (v.filters?.some((f) => f.colId === colId && swap(f.value, from, to) !== f.value)) {
    next = { ...next, filters: v.filters.map((f) => (f.colId === colId ? { ...f, value: swap(f.value, from, to) } : f)) }
  }
  if (v.groupBy === colId) {
    const a = groupValueKey(from), b = groupValueKey(to)
    for (const k of ['groupOrder', 'groupHidden'] as const) {
      const list = v[k]
      // 合并时那一组的位置和隐藏都照已有的那项
      if (list?.includes(a)) next = { ...next, [k]: merge ? list.filter((x) => x !== a) : list.map((x) => (x === a ? b : x)) }
    }
  }
  const def = v.form?.defaults?.[colId]
  if (def !== undefined && swap(def, from, to) !== def) next = { ...next, form: { ...next.form, defaults: { ...v.form!.defaults, [colId]: swap(def, from, to)! } } }
  return next
}

/** 改名。已经填过的格子、筛选、分组和问卷默认值跟着改。新名字已经有了 = 两项并成一项,位置和颜色用已有的那项。 */
export function renameOption(d: DbFile, colId: string, from: string, to: string): DbFile {
  const name = to.trim(), col = d.columns.find((c) => c.id === colId)
  if (!col || !name || name === from || NO_OPTIONS.has(col.type)) return d
  const options = col.options ?? []
  const listed = options.includes(from), clash = options.includes(name)
  // 重放时这一项已经被别处改名或删掉了:没有东西可改,别凭空加一个新选项
  if (!listed && !d.rows.some((r) => swap(r.cells[colId], from, name) !== r.cells[colId])) return d
  const columns = d.columns.map((c) => (c.id !== colId ? c : strip({
    ...c,
    options: clash ? options.filter((o) => o !== from) : listed ? options.map((o) => (o === from ? name : o)) : [...options, name],
    ...(c.optionColors ? { optionColors: rekey(c.optionColors, from, name, clash) } : {}),
    // 显示名是插件给旧值配的翻译,改过名就不该再盖住新名字
    ...(c.optionLabels ? { optionLabels: Object.fromEntries(Object.entries(c.optionLabels).filter(([k]) => k !== from)) } : {}),
    ...(d.views?.some((v) => v.type === 'form') ? { optionWas: renamedTo(c.optionWas, from, name) } : {}),
  })))
  let touched = false
  const rows = d.rows.map((r) => {
    const v = swap(r.cells[colId], from, name)
    if (v === r.cells[colId]) return r
    touched = true
    return { ...r, cells: { ...r.cells, [colId]: v! } }
  })
  const views = d.views?.map((v) => swapInView(v, colId, from, name, clash))
  const next = { ...d, columns, rows: touched ? rows : d.rows, ...(views && views.some((v, i) => v !== d.views![i]) ? { views } : {}) }
  return { ...next, ...inForms(next, colId, from, name) }
}

/** 把 from 并进 into:用 from 的格子都改成 into,from 从列表里去掉。 */
export const mergeOption = (d: DbFile, colId: string, from: string, into: string): DbFile =>
  d.columns.find((c) => c.id === colId)?.options?.includes(into) ? renameOption(d, colId, from, into) : d

/** 从选项列表里删掉。格子里已经选了它的字留着,再加同名选项还能对上;问卷默认值里的去掉,不然新填的行还会带着它。 */
export function removeOption(d: DbFile, colId: string, label: string): DbFile {
  if (!d.columns.find((c) => c.id === colId)?.options?.includes(label)) return d
  const without = (m: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(m).filter(([k]) => k !== label))
  const views = d.views?.map((v) => {
    const def = v.form?.defaults?.[colId]
    if (def === undefined || !labelsIn(def).includes(label)) return v
    const { [colId]: _gone, ...rest } = v.form!.defaults!, left = Array.isArray(def) ? def.filter((x) => x !== label) : []
    return { ...v, form: { ...v.form, defaults: left.length ? { ...rest, [colId]: left } : rest } }
  })
  const next = views?.some((v, i) => v !== d.views![i]) ? { ...d, views } : d
  return { ...next, ...inForms(next, colId, label, null), columns: d.columns.map((c) => (c.id !== colId ? c : strip({
    ...c, options: c.options!.filter((o) => o !== label), ...(c.optionColors ? { optionColors: without(c.optionColors) } : {}), ...(c.optionLabels ? { optionLabels: without(c.optionLabels) } : {}),
  }))) }
}

/** 拖到 target 的前面或后面。没自选颜色的选项按位置取色,换了位置颜色跟着换。 */
export function moveOption(d: DbFile, colId: string, label: string, target: string, after: boolean): DbFile {
  const options = d.columns.find((c) => c.id === colId)?.options
  if (!options?.includes(label) || !options.includes(target) || label === target) return d
  const rest = options.filter((o) => o !== label), i = rest.indexOf(target) + (after ? 1 : 0)
  const next = [...rest.slice(0, i), label, ...rest.slice(i)]
  return next.every((o, k) => o === options[k]) ? d : { ...d, columns: d.columns.map((c) => (c.id === colId ? { ...c, options: next } : c)) }
}

/** 加一批选项:去空、去重,已有的跳过。粘贴多行文字也走这里。 */
export function addOptions(d: DbFile, colId: string, labels: string[]): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  const fresh = [...new Set(labels.map((s) => s.trim()).filter(Boolean))].filter((s) => !col?.options?.includes(s))
  return !col || !fresh.length ? d : { ...d, columns: d.columns.map((c) => (c.id === colId ? { ...c, options: [...(c.options ?? []), ...fresh] } : c)) }
}
