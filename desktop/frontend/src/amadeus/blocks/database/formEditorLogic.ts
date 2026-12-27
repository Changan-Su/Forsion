/** 问卷编辑页的纯逻辑(FormEditor.tsx / FormQuestion.tsx)。
 *  改表的函数都是 `(表) => 表`,在存盘队列里重放也成立;没变化时原样返回同一个引用。 */
import { MANY_OPTIONS, type ConvertPreview } from '@amadeus-shared/db/convert'
import { renameColumnAndFormulas } from '@amadeus-shared/db/formula'
import { formLabel, withFields } from '@amadeus-shared/db/formView'
import { viewsOf, type DbColumn, type DbFile, type DbView } from '@amadeus-shared/db/schema'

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

/** 复制一道题:新加一列(类型、选项一样,没有数据),排在原题后面,题目和设置照抄。 */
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
    return withFields(columns, { ...v, form }, fields)
  })
}
