/** 问卷编辑页的纯逻辑(FormEditor.tsx / FormQuestion.tsx)。
 *  改表的函数都是 `(表) => 表`,在存盘队列里重放也成立;没变化时原样返回同一个引用。 */
import { MANY_OPTIONS, type ConvertPreview } from '@amadeus-shared/db/convert'
import { renameColumnAndFormulas } from '@amadeus-shared/db/formula'
import { addOptions } from '@amadeus-shared/db/options'
import { addFill, fillCols, fillsOf, formLabel, pruneWhen, submitterCols, whenOf, withFields } from '@amadeus-shared/db/formView'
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
/** 改列名,不动题目:放了这一列、题目一直取列名的问卷,先把原来的字写成题目。 */
export function renameKeepingTitles(d: DbFile, colId: string, name: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || !name || col.name === name) return d
  const views = viewsOf(d).map((v) => (v.type === 'form' && v.form?.fields?.includes(colId) && !Object.hasOwn(v.form.labels ?? {}, colId)
    ? { ...v, form: { ...v.form, labels: { ...v.form.labels, [colId]: col.name } } } : v))
  return { ...d, views, columns: renameColumnAndFormulas(d.columns, colId, name) }
}

/** 复制一道题:新加一列(类型、选项一样,没有数据),排在原题后面,题目、设置和出现条件照抄。
 *  选项后面的填空不带过去:填空记的是列编号,照抄会让两道题写进同一列。 */
export function duplicateQuestion(d: DbFile, viewId: string, colId: string, newId: string): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || d.columns.some((c) => c.id === newId)) return d
  const columns = [...d.columns, { ...structuredClone(col), id: newId, name: freeName(d.columns, col.name) }]
  return mapView({ ...d, columns }, viewId, (v) => {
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
}

/** 换一列来装这道题的答案:写过的题目、必填、说明和出现条件留着,默认值和选项摆法跟着旧列的类型,不带过去。
 *  看这道题的条件改成看新的那一列;选项对不上就不成立了,由 settleWhen 收拾。 */
export function swapColumn(d: DbFile, viewId: string, from: string, to: string, label: string | undefined): DbFile {
  return mapView(d, viewId, (v) => {
    const f = v.form ?? {}, next = withFields(d.columns, v, (f.fields ?? []).filter((x) => x !== to).map((x) => (x === from ? to : x)))
    const move = <T,>(map: Record<string, T> | undefined, value: T | undefined): Record<string, T> | undefined => {
      const { [from]: _was, [to]: _had, ...rest } = map ?? {}
      return value === undefined ? (Object.keys(rest).length ? rest : undefined) : { ...rest, [to]: value }
    }
    const required = (f.required ?? []).filter((x) => x !== from && x !== to)
    const when = Object.fromEntries(Object.entries(move(f.when, f.when?.[from]) ?? {}).map(([id, w]) => [id, w.col === from ? { ...w, col: to } : w]))
    return { ...next, form: { ...next.form, labels: move(f.labels, label), desc: move(f.desc, f.desc?.[from] ?? f.desc?.[to]), when,
      required: f.required?.includes(from) ? [...required, to] : required } }
  })
}

// ── 选中后填空 ───────────────────────────────────────────────────────────────
// 关掉以后 fills 写成 {},不去掉键:键不在 = 被老客户端丢了,会从服务端留的那份补回来。

/** 现成的「其他」。两种语言的都认,界面换过语言也不会再加一个。 */
const OTHER = /^(其他|其它|other)$/i
export const otherOption = (options: string[] | undefined): string | undefined => options?.find((o) => OTHER.test(o.trim()))

/** first / own = 「列名（补充）」「列名（选项名）」。 */
export interface FillNames { first: (column: string) => string; own: (column: string, option: string) => string }
/** 给一个选项打开填空,选项还没有就先加上。同一题里先开的那个用「列名（补充）」,再开的用「列名（选项名）」。 */
export function openFill(d: DbFile, viewId: string, colId: string, option: string, newId: string, names: FillNames): DbFile {
  const next = addOptions(d, colId, [option]), col = next.columns.find((c) => c.id === colId), view = viewsOf(next).find((v) => v.id === viewId)
  if (!col || !view) return d
  const open = fillsOf(next.columns, view, col)
  if (open.some((f) => f.option === option)) return next
  const used = new Set([...submitterCols(next), ...viewsOf(next).flatMap((v) => [...(v.form?.fields ?? []), ...fillCols(v)])])
  // 关掉过的那一列还在,addFill 按名字接着用
  const idle = (name: string): boolean => next.columns.some((c) => c.type === 'text' && c.name === name && !used.has(c.id))
  const first = names.first(col.name), own = names.own(col.name, option)
  const name = idle(own) || open.some((f) => next.columns.find((c) => c.id === f.id)?.name === first) ? own : first
  return addFill(next, viewId, colId, option, { id: newId, name: idle(name) ? name : freeName(next.columns, name) })
}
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
/** 选了这一项就追问:加一道文字题,条件带好。排在这道题和已经跟着它的那几道后面。 */
export function addFollowUp(d: DbFile, viewId: string, colId: string, option: string, column: { id: string; name: string }): DbFile {
  const fields = viewsOf(d).find((v) => v.id === viewId)?.form?.fields ?? []
  if (d.columns.some((c) => c.id === column.id) || !fields.includes(colId)) return d
  const columns: DbColumn[] = [...d.columns, { ...column, type: 'text' }]
  const next = mapView({ ...d, columns }, viewId, (v) => {
    let at = fields.indexOf(colId) + 1
    while (at < fields.length && whenOf(d.columns, v, fields[at])?.id === colId) at++
    return withFields(columns, v, [...fields.slice(0, at), column.id, ...fields.slice(at)])
  })
  return setWhen(next, viewId, column.id, { col: colId, in: [option] })
}
/** 一次改动弄坏了条件(看的题移走、排到后面、换了题型):一起收拾掉,撤销时一起回来。
 *  lost = 因此变成一直显示、还在问卷里的题。本来就不成立的条件不在这里清:在表格里换过列类型的,换回来还能用。 */
export function settleWhen(before: DbFile, after: DbFile, viewId: string): { db: DbFile; lost: string[] } {
  const a = viewsOf(before).find((v) => v.id === viewId), b = viewsOf(after).find((v) => v.id === viewId)
  const broken = !a || !b ? [] : Object.keys(a.form?.when ?? {}).filter((id) => whenOf(before.columns, a, id) && !whenOf(after.columns, b, id))
  if (!b || !broken.length) return { db: after, lost: [] }
  return { db: mapView(after, viewId, (v) => pruneWhen(after.columns, v).view), lost: broken.filter((id) => b.form?.fields?.includes(id)) }
}
