/** 问卷编辑页的纯逻辑(FormEditor.tsx / FormQuestion.tsx)。
 *  改表的函数都是 `(表) => 表`,在存盘队列里重放也成立;没变化时原样返回同一个引用。 */
import { MANY_OPTIONS, type ConvertPreview } from '@amadeus-shared/db/convert'
import { keepQuestionLabels } from '@amadeus-shared/db/columnOps'
import { renameColumnAndFormulas } from '@amadeus-shared/db/formula'
import { addOptions } from '@amadeus-shared/db/options'
import { addFill, fillCols, fillsOf, formColumns, formFields, formLabel, idleFills, isFillable, pruneWhen, whenOf, withFields } from '@amadeus-shared/db/formView'
import { viewsOf, type DbColumn, type DbFile, type DbFormFill, type DbFormWhen, type DbView } from '@amadeus-shared/db/schema'

// ── 选项 ─────────────────────────────────────────────────────────────────────

/** 拖动选项时落在哪一项的前面还是后面。stacked = 竖着排,只看上下;横排时先找最近的一项,再看左右。 */
export function dropSpot(rects: { left: number; top: number; right: number; bottom: number }[], x: number, y: number, stacked: boolean): { index: number; after: boolean } | null {
  let best = -1, dist = Infinity
  rects.forEach((r, i) => {
    const dx = stacked ? 0 : Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom)
    const d = dx * dx + dy * dy
    if (d < dist) { dist = d; best = i }
  })
  if (best < 0) return null
  const r = rects[best]
  return { index: best, after: stacked ? y > (r.top + r.bottom) / 2 : x > (r.left + r.right) / 2 }
}

/** 粘贴的多行文字 → 一行一个选项。从表格里横着复制的一排格子用制表符隔开,也拆开。 */
export const pastedLabels = (text: string): string[] => [...new Set(text.split(/[\r\n\t\u2028]+/).map((s) => s.trim()).filter(Boolean))]

// ── 换题型的说明 ─────────────────────────────────────────────────────────────

/** 说明里要讲的几件事,按这个顺序写。first = 多选只留第一项;digits = 只留得下数字;none = 换不过去;many = 冒出太多选项。 */
export type ConvertNote = { kind: 'first' | 'digits' | 'none' | 'many'; n: number; filled: number }
export function convertNotes(p: ConvertPreview): ConvertNote[] {
  const part = p.affected.filter((c) => c.fit === 'part'), first = part.filter((c) => Array.isArray(c.from)).length
  const out: ConvertNote[] = [
    { kind: 'first', n: first, filled: p.filled },
    { kind: 'digits', n: part.length - first, filled: p.filled },
    { kind: 'none', n: p.none, filled: p.filled },
    { kind: 'many', n: p.newOptions.length > MANY_OPTIONS ? p.newOptions.length : 0, filled: p.filled },
  ]
  return out.filter((x) => x.n > 0)
}

// ── 列名和题目 ───────────────────────────────────────────────────────────────

/** 新题的列名:从「列数 + 1」数起,跳过已有的名字。 */
export function nextColumnName(columns: Pick<DbColumn, 'name'>[], make: (n: number) => string): string {
  const used = new Set(columns.map((c) => c.name))
  let n = columns.length + 1
  while (used.has(make(n))) n++
  return make(n)
}
/** 和别的列不重名:重了就在后面加数字。 */
export function freeName(columns: DbColumn[], want: string, self?: string): string {
  const used = new Set(columns.filter((c) => c.id !== self).map((c) => c.name))
  if (!used.has(want)) return want
  let n = 2
  while (used.has(`${want} ${n}`)) n++
  return `${want} ${n}`
}
const mapView = (d: DbFile, viewId: string, fn: (v: DbView) => DbView): DbFile => ({ ...d, views: viewsOf(d).map((v) => (v.id === viewId ? fn(v) : v)) })

/** 写题目,不动列名。adopt = 新题的默认列名:列还叫这个名字时,列名也取题目的字。 */
export function writeTitle(d: DbFile, viewId: string, colId: string, text: string, adopt?: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col) return d
  const next = mapView(d, viewId, (v) => ({ ...v, form: { ...v.form, labels: { ...v.form?.labels, [colId]: text } } }))
  return adopt !== undefined && col.name === adopt ? { ...next, columns: renameColumnAndFormulas(next.columns, colId, freeName(next.columns, text, colId)) } : next
}
/** 改列名,不动题目:题目一直取列名的问卷,先把原来的字写成题目。 */
export function renameKeepingTitles(d: DbFile, colId: string, name: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || !name || col.name === name) return d
  const kept = keepQuestionLabels(d, colId)
  return { ...kept, columns: renameColumnAndFormulas(kept.columns, colId, name) }
}

/** 复制一道题:新加一列(类型、选项一样,没有数据),排在原题后面,题目、设置和出现条件照抄。
 *  开着填空的选项各建一列新的补充列,编号从 newId 往下排;照抄列编号会让两道题写进同一列。
 *  选项的曾用名不带:那是给原来那一列晚到的回答对名字用的。 */
export function duplicateQuestion(d: DbFile, viewId: string, colId: string, newId: string, names: FillNames): DbFile {
  const col = d.columns.find((c) => c.id === colId), view = viewsOf(d).find((v) => v.id === viewId)
  if (!col || !view || d.columns.some((c) => c.id === newId)) return d
  const { optionWas: _was, ...bare } = structuredClone(col)
  const copy: DbColumn = { ...bare, id: newId, name: freeName(d.columns, col.name) }, columns = [...d.columns, copy]
  let next = mapView({ ...d, columns }, viewId, (v) => {
    const f = v.form ?? {}, fields = [...(f.fields ?? [])], at = fields.indexOf(colId)
    fields.splice(at < 0 ? fields.length : at + 1, 0, newId)
    const form = { ...f, labels: { ...f.labels, [newId]: formLabel(v, col) } }
    for (const k of ['desc', 'layout', 'defaults'] as const) {
      const map = f[k] as Record<string, unknown> | undefined
      if (map && Object.hasOwn(map, colId)) (form as Record<string, unknown>)[k] = { ...map, [newId]: structuredClone(map[colId]) }
    }
    if (f.required?.includes(colId)) form.required = [...f.required, newId]
    if (f.when && Object.hasOwn(f.when, colId)) form.when = { ...f.when, [newId]: structuredClone(f.when[colId]) }
    return withFields(columns, { ...v, form }, fields)
  })
  fillsOf(d.columns, view, col).forEach((f, i) => {
    next = addFill(next, viewId, newId, f.option, { id: `${newId}_${i + 1}`, name: newFillName(next, copy.name, f.option, names) })
    if (!f.required) next = requireFill(next, viewId, newId, f.option, false)
  })
  return next
}

/** 换一列来装这道题的答案:写过的题目、必填、说明和出现条件留着,默认值和选项摆法跟着旧列的类型,不带过去。
 *  看这道题的条件改成看新的那一列,新列没有的选项从条件里去掉;一项都对不上的原样搬过去,由 settleWhen 收拾。
 *  题已经移出问卷、新列没了或者已经在这份问卷里用着,就不动。 */
export function swapColumn(d: DbFile, viewId: string, from: string, to: string, label: string | undefined): DbFile {
  const view = viewsOf(d).find((v) => v.id === viewId), dest = formColumns(d).find((c) => c.id === to)
  if (!view?.form?.fields?.includes(from) || !dest || !isFillable(dest.type) || view.form.fields.includes(to) || fillCols(view).has(to)) return d
  return mapView(d, viewId, (v) => {
    const f = v.form ?? {}, next = withFields(d.columns, v, (f.fields ?? []).map((x) => (x === from ? to : x)))
    const move = <T,>(map: Record<string, T> | undefined, value: T | undefined): Record<string, T> | undefined => {
      const { [from]: _was, [to]: _had, ...rest } = map ?? {}
      return value === undefined ? (Object.keys(rest).length ? rest : undefined) : { ...rest, [to]: value }
    }
    const required = (f.required ?? []).filter((x) => x !== from && x !== to)
    const follow = (w: DbFormWhen): DbFormWhen => {
      if (w.col !== from) return w
      const picks = w.in.filter((o) => dest.options?.includes(o))
      return { col: to, in: picks.length ? picks : w.in }
    }
    const when = f.when && Object.fromEntries(Object.entries(move(f.when, f.when[from]) ?? {}).map(([id, w]) => [id, follow(w)]))
    return { ...next, form: { ...next.form, labels: move(f.labels, label), desc: move(f.desc, f.desc?.[from] ?? f.desc?.[to]), ...(when ? { when } : {}),
      required: f.required?.includes(from) ? [...required, to] : required } }
  })
}
/** 换列以后条件还在、但少了几个选项的题。界面据此提示。 */
export function trimmedWhen(before: DbFile, after: DbFile, viewId: string): string[] {
  const a = viewsOf(before).find((v) => v.id === viewId), b = viewsOf(after).find((v) => v.id === viewId)
  if (!a || !b) return []
  return Object.keys(a.form?.when ?? {}).filter((id) => {
    const was = whenOf(formColumns(before), a, id), now = whenOf(formColumns(after), b, id)
    return !!was && !!now && now.in.length < was.in.length
  })
}

// ── 选中后填空 ───────────────────────────────────────────────────────────────
// 关掉最后一个以后 fills 写成 {},不去掉键:问卷发布着时,键不在会被当成丢了,用服务端留的那份补回来。

/** 现成的「其他」。两种语言的都认,界面换过语言也不会再加一个。 */
const OTHER = /^(其他|其它|other)$/i
export const otherOption = (options: string[] | undefined): string | undefined => options?.find((o) => OTHER.test(o.trim()))

/** first / own = 「列名（补充）」「列名（选项名）」。 */
export interface FillNames { first: (column: string) => string; own: (column: string, option: string) => string }
/** 新的补充列叫什么:「列名（补充）」还空着就用它,不然用「列名（选项名）」,再撞就加序号。 */
const newFillName = (d: DbFile, column: string, option: string, names: FillNames): string => {
  const first = names.first(column)
  return d.columns.some((c) => c.name === first) ? freeName(d.columns, names.own(column, option)) : first
}
/** 给一个选项打开填空。选项已经不在了就不动。
 *  按名字找以前给这道题建过的补充列(带序号的也算),能还给这个选项的(idleFills)接着用,先挑有字的;没有就新建一列。 */
export function openFill(d: DbFile, viewId: string, colId: string, option: string, newId: string, names: FillNames): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col) return d
  const like = (base: string, name: string): boolean => name === base || (name.startsWith(`${base} `) && /^\d+$/.test(name.slice(base.length + 1)))
  const first = names.first(col.name), own = names.own(col.name, option)
  const rank = (x: { column: DbColumn; written: boolean }): number => (x.written ? 0 : 2) + (like(own, x.column.name) ? 0 : 1)
  const [old] = idleFills(d, colId, option).filter((x) => like(own, x.column.name) || like(first, x.column.name)).sort((a, b) => rank(a) - rank(b))
  return addFill(d, viewId, colId, option, { id: newId, name: old?.column.name ?? newFillName(d, col.name, option, names) })
}
/** 「添加『其他』」:选项还没有就先加上,再打开填空。 */
export const openOther = (d: DbFile, viewId: string, colId: string, label: string, newId: string, names: FillNames): DbFile =>
  openFill(addOptions(d, colId, [label]), viewId, colId, label, newId, names)
/** fill = undefined 是关掉。只动问卷里这一条,旁边那一列和里面的字留着。 */
const putFill = (d: DbFile, viewId: string, colId: string, option: string, change: (f: DbFormFill) => DbFormFill | undefined): DbFile => {
  const now = viewsOf(d).find((v) => v.id === viewId)?.form?.fills?.[colId]
  if (!now || !Object.hasOwn(now, option)) return d
  return mapView(d, viewId, (v) => {
    const { [option]: was, ...rest } = now, fill = change(was), mine = fill ? { ...now, [option]: fill } : rest
    const { [colId]: _mine, ...others } = v.form!.fills!
    return { ...v, form: { ...v.form, fills: Object.keys(mine).length ? { ...v.form!.fills, [colId]: mine } : others } }
  })
}
export const closeFill = (d: DbFile, viewId: string, colId: string, option: string): DbFile => putFill(d, viewId, colId, option, () => undefined)
export const requireFill = (d: DbFile, viewId: string, colId: string, option: string, on: boolean): DbFile =>
  putFill(d, viewId, colId, option, (f) => ({ col: f.col, ...(on ? {} : { optional: true }) }))

// ── 出现条件 ─────────────────────────────────────────────────────────────────

/** 设条件。null 或一项都没选 = 去掉,这题变成一直显示。 */
export function setWhen(d: DbFile, viewId: string, colId: string, when: DbFormWhen | null): DbFile {
  return mapView(d, viewId, (v) => {
    const { [colId]: _was, ...rest } = v.form?.when ?? {}
    return { ...v, form: { ...v.form, when: when?.in.length ? { ...rest, [colId]: when } : rest } }
  })
}
const whenNow = (d: DbFile, viewId: string, colId: string): DbFormWhen | undefined => viewsOf(d).find((v) => v.id === viewId)?.form?.when?.[colId]
/** 现在能不能拿 source 给 colId 设条件:排在它前面、有选项的单选或多选。返回那道题现在的选项。 */
function sourceOptions(d: DbFile, viewId: string, colId: string, source: string): string[] {
  const view = viewsOf(d).find((v) => v.id === viewId), list = view ? formFields(formColumns(d), view) : []
  const at = list.findIndex((c) => c.id === source), col = list[at]
  return col && at < list.findIndex((c) => c.id === colId) && ['select', 'multiselect'].includes(col.type) ? col.options ?? [] : []
}
/** 条件里加一项或去一项,都在最新的表上算。原来看的是别的题,加的时候换成看这道;去完最后一项,这题变成一直显示。 */
export function pickWhen(d: DbFile, viewId: string, colId: string, source: string, option: string, on: boolean): DbFile {
  const now = whenNow(d, viewId, colId), picked = now?.col === source ? now.in : []
  if (picked.includes(option) === on) return d
  if (!on) return setWhen(d, viewId, colId, { col: source, in: picked.filter((o) => o !== option) })
  const options = sourceOptions(d, viewId, colId, source), next = [...picked, option]
  return !options.includes(option) ? d : setWhen(d, viewId, colId, { col: source, in: [...options.filter((o) => next.includes(o)), ...picked.filter((o) => !options.includes(o))] })
}
/** 已经有条件的题换成看另一道:先选上那道题的第一项,条件不会悄悄没了。 */
export function lookWhen(d: DbFile, viewId: string, colId: string, source: string): DbFile {
  const now = whenNow(d, viewId, colId), [first] = sourceOptions(d, viewId, colId, source)
  return !now || now.col === source || first === undefined ? d : setWhen(d, viewId, colId, { col: source, in: [first] })
}
/** 选了这一项就追问:加一道文字题,条件带好。选项已经不在了就不动。排在这道题和已经跟着它的那几道后面。 */
export function addFollowUp(d: DbFile, viewId: string, colId: string, option: string, column: { id: string; name: string }): DbFile {
  const fields = viewsOf(d).find((v) => v.id === viewId)?.form?.fields ?? []
  if (d.columns.some((c) => c.id === column.id) || !fields.includes(colId) || !d.columns.find((c) => c.id === colId)?.options?.includes(option)) return d
  const columns: DbColumn[] = [...d.columns, { ...column, type: 'text' }]
  const next = mapView({ ...d, columns }, viewId, (v) => {
    let at = fields.indexOf(colId) + 1
    while (at < fields.length && whenOf(d.columns, v, fields[at])?.id === colId) at++
    return withFields(columns, v, [...fields.slice(0, at), column.id, ...fields.slice(at)])
  })
  return setWhen(next, viewId, column.id, { col: colId, in: [option] })
}
/** 一次改动弄坏了条件(看的题移走、排到后面、换了题型):只去掉这次弄坏的那几条,撤销时一起回来。
 *  lost = 因此变成一直显示、还在问卷里的题。改动之前就不成立的条件留着:多半是在表格里换过列类型,换回来还能用。 */
export function settleWhen(before: DbFile, after: DbFile, viewId: string): { db: DbFile; lost: string[] } {
  const a = viewsOf(before).find((v) => v.id === viewId), b = viewsOf(after).find((v) => v.id === viewId)
  const broken = !a || !b ? [] : Object.keys(a.form?.when ?? {}).filter((id) => whenOf(formColumns(before), a, id) && !whenOf(formColumns(after), b, id))
  if (!b || !broken.length) return { db: after, lost: [] }
  return { db: mapView(after, viewId, (v) => pruneWhen(formColumns(after), v, broken).view), lost: broken.filter((id) => b.form?.fields?.includes(id)) }
}
