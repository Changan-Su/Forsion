/** 问卷「结果」页的统计:从表里的行直接算,不另存。纯逻辑,不碰存储和界面。 */
import { parseCalDate, splitSide } from './calDate'
import { coerceForDisplay } from './coerce'
import { leftover, type ConvertTarget } from './convert'
import { fillsOf, formFields, formLabel, questionType, responseRowId, shownIds, whenOf, type QuestionType } from './formView'
import type { CellValue, ColumnType, DbColumn, DbFile, DbRow, DbView, DbViewFilter } from './schema'

/** forms = 只算问卷收来的行;all = 表里所有行。 */
export type ResultSource = 'forms' | 'all'
/** 一条写出来的回答。at = 这一行的创建时间,没有就不写。 */
export interface ResultText { text: string; at?: string }
export interface ResultOption { value: string; label: string; count: number; /** 0–1 */ share: number; /** 列的选项里没有它。 */ unknown?: true; /** 选中后填的字;没有 = 这个选项不用填。 */ words?: ResultText[] }
export interface ResultBar { from: string; to: string; count: number }
export type ResultBody =
  | { kind: 'choice'; multi: boolean; options: ResultOption[] }
  | { kind: 'check'; yes: number; no: number; yesShare: number; noShare: number }
  | { kind: 'number'; mean: number; median: number; min: number; max: number; bars: ResultBar[] }
  | { kind: 'date'; first: string; last: string; unit: 'day' | 'month' | 'year'; bars: ResultBar[] }
  | { kind: 'list'; items: ResultText[] }
  /** 关联、人员、附件这类只在应用里填的列:只数份数。 */
  | { kind: 'other' }
export interface QuestionResult {
  id: string
  label: string
  /** 看到这道题的人数。没有条件的题就是全部。 */
  seen: number
  answered: number
  /** 在现在的题型下读不出来的格子(换过类型留下的),没有算进去。 */
  bad: number
  badAs?: QuestionType
  when?: { label: string; options: string[] }
  body: ResultBody
}
export interface FormResults { source: ResultSource; total: number; received: number; manual: number; latest?: string; questions: QuestionResult[] }

const isResponse = (r: DbRow): boolean => r.id.startsWith(responseRowId(''))
export const hasResponses = (rows: DbRow[]): boolean => rows.some(isResponse)
/** 不同的数不超过这么多个就逐个画,再多就分段。 */
export const NUMBER_BARS = 12
const MAX_DAYS = 31, MAX_MONTHS = 24, DAY_MS = 86_400_000

const BASE: Record<QuestionType, ColumnType> = { text: 'text', number: 'number', checkbox: 'checkbox', date: 'date', select: 'select', multiselect: 'multiselect', url: 'url' }
const blank = (v: CellValue | undefined): boolean => v == null || v === false || (Array.isArray(v) ? !v.length : typeof v === 'string' && !v.trim())
const share = (n: number, of: number): number => (of ? n / of : 0)
const labelOf = (col: DbColumn, o: string): string => (col.optionLabels && Object.hasOwn(col.optionLabels, o) ? col.optionLabels[o] : o)
const picked = (v: CellValue, type: string): string[] => {
  const list = Array.isArray(v) ? v : [String(v)]
  return type === 'select' ? list.slice(0, 1) : [...new Set(list)]
}

/** 数字的分布。都是整数、跨度又不大时,中间没人选的数也占一格,看得出断在哪。 */
export function numberBars(sorted: number[]): ResultBar[] {
  const min = sorted[0], max = sorted[sorted.length - 1], whole = sorted.every(Number.isInteger)
  const count = new Map<number, number>()
  for (const n of sorted) count.set(n, (count.get(n) ?? 0) + 1)
  const one = (n: number): ResultBar => ({ from: String(n), to: String(n), count: count.get(n) ?? 0 })
  if (whole && max - min < NUMBER_BARS) return Array.from({ length: max - min + 1 }, (_, i) => one(min + i))
  if (count.size <= NUMBER_BARS) return [...count.keys()].map(one)
  // 步长取 1、2、5 乘十的几次方,段的两头才是好读的数
  const raw = (max - min) / 8, pow = 10 ** Math.floor(Math.log10(raw)), step = Math.max(whole ? 1 : 0, ([1, 2, 5, 10].find((k) => k * pow >= raw) ?? 10) * pow)
  if (!Number.isFinite(step) || !(step > 0)) return [{ from: String(min), to: String(max), count: sorted.length }]
  const first = Math.floor(min / step), bins = new Array<number>(Math.floor(max / step) - first + 1).fill(0)
  for (const n of sorted) bins[Math.floor(n / step) - first]++
  const edge = (i: number): number => Number(((first + i) * step).toPrecision(12))
  return bins.map((n, i) => ({ from: String(edge(i)), to: String(whole ? edge(i + 1) - 1 : edge(i + 1)), count: n }))
}

/** 日期的分布:一个月内按天,两年内按月,再长按年。按天、按月时中间空着的也占一格。 */
export function dateBars(sorted: string[]): { unit: 'day' | 'month' | 'year'; bars: ResultBar[] } {
  const first = sorted[0], last = sorted[sorted.length - 1]
  const month = (d: string): number => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1
  const days = Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1, months = month(last) - month(first) + 1
  const unit = days <= MAX_DAYS ? 'day' : months <= MAX_MONTHS ? 'month' : 'year'
  const count = new Map<string, number>()
  for (const d of sorted) { const k = d.slice(0, unit === 'day' ? 10 : unit === 'month' ? 7 : 4); count.set(k, (count.get(k) ?? 0) + 1) }
  const keys = unit === 'day' ? Array.from({ length: days }, (_, i) => new Date(Date.parse(first) + i * DAY_MS).toISOString().slice(0, 10))
    : unit === 'month' ? Array.from({ length: months }, (_, i) => { const m = month(first) + i; return `${String(Math.floor(m / 12)).padStart(4, '0')}-${String((m % 12) + 1).padStart(2, '0')}` })
      : [...count.keys()]
  return { unit, bars: keys.map((k) => ({ from: k, to: k, count: count.get(k) ?? 0 })) }
}

/** rows 单独传:笔记视图的行不在 .db 里。没有问卷收来的行时,source 一律按 all 算。 */
export function formResults(columns: DbColumn[], view: DbView, rows: DbRow[], want: ResultSource): FormResults {
  const received = rows.filter(isResponse), source: ResultSource = want === 'forms' && received.length ? 'forms' : 'all'
  const at = columns.find((c) => c.id === 'form_time' && c.type === 'created') ?? columns.find((c) => c.type === 'created')
  const timeOf = (r: DbRow): string | undefined => { const v = at && r.cells[at.id]; return typeof v === 'string' && v ? v : undefined }
  // 新的在前;没有时间的排在后面,之间按表里的顺序倒着来
  const list = [...(source === 'forms' ? received : rows)].reverse().map((row) => ({ row, at: timeOf(row) })).sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : (a.at ?? '') > (b.at ?? '') ? -1 : 0))

  const fields = formFields(columns, view), rules = fields.map((c) => ({ id: c.id, when: whenOf(columns, view, c.id) }))
  const shown = rules.some((r) => r.when) ? list.map((x) => shownIds(rules, x.row.cells)) : null

  const questions = fields.map((col, qi): QuestionResult => {
    const type = questionType(col.type), when = rules[qi].when, to: ConvertTarget | null = type && { type: col.type, base: BASE[type] }
    let seen = 0, bad = 0
    const got: Array<{ v: CellValue; row: DbRow; at?: string }> = []
    list.forEach((x, i) => {
      const v = x.row.cells[col.id], empty = blank(v)
      // 条件是后来才加的:已经答过的人当时看到了这道题
      if (when && empty && !shown![i].has(col.id)) return
      seen++
      if (empty) return
      if (to && leftover(v, to) !== null) bad++
      else got.push({ v: v!, row: x.row, at: x.at })
    })
    const by = when && columns.find((c) => c.id === when.id)
    const head = { id: col.id, label: formLabel(view, col), seen, answered: got.length, bad, ...(bad && type ? { badAs: type } : {}), ...(when && by ? { when: { label: formLabel(view, by), options: when.in.map((o) => labelOf(by, o)) } } : {}) }
    const text = (v: CellValue | undefined): string => String(coerceForDisplay(v, 'text') ?? '').trim()
    switch (type) {
      case null: return { ...head, body: { kind: 'other' } }
      case 'select': case 'multiselect': {
        const base = when ? seen - bad : got.length, count = new Map<string, number>((col.options ?? []).map((o) => [o, 0])), known = new Set(count.keys())
        const fills = new Map(fillsOf(columns, view, col).map((f) => [f.option, { id: f.id, words: [] as ResultText[] }]))
        for (const g of got) for (const o of picked(g.v, type)) {
          count.set(o, (count.get(o) ?? 0) + 1)
          const f = fills.get(o), t = f ? text(g.row.cells[f.id]) : ''
          if (t) f!.words.push({ text: t, at: g.at })
        }
        return { ...head, body: { kind: 'choice', multi: type === 'multiselect', options: [...count].map(([value, n]) => ({
          value, label: labelOf(col, value), count: n, share: share(n, base), ...(known.has(value) ? {} : { unknown: true as const }), ...(fills.has(value) ? { words: fills.get(value)!.words } : {}),
        })) } }
      }
      case 'checkbox': {
        const yes = got.length, no = seen - bad - yes
        return { ...head, answered: yes + no, body: { kind: 'check', yes, no, yesShare: share(yes, yes + no), noShare: share(no, yes + no) } }
      }
      case 'number': {
        const ns = got.map((g) => coerceForDisplay(g.v, 'number') as number).sort((a, b) => a - b), mid = ns.length >> 1
        if (!ns.length) return { ...head, body: { kind: 'list', items: [] } }
        return { ...head, body: { kind: 'number', mean: ns.reduce((a, n) => a + n, 0) / ns.length, median: ns.length % 2 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2, min: ns[0], max: ns[ns.length - 1], bars: numberBars(ns) } }
      }
      case 'date': {
        const ds = got.map((g) => splitSide(parseCalDate(String(g.v))?.start ?? '').date).filter((d) => !Number.isNaN(Date.parse(d))).sort()
        const lost = got.length - ds.length, h = lost ? { ...head, answered: ds.length, bad: bad + lost, badAs: type } : head
        return { ...h, body: ds.length ? { kind: 'date', first: ds[0], last: ds[ds.length - 1], ...dateBars(ds) } : { kind: 'list', items: [] } }
      }
      default: return { ...head, body: { kind: 'list', items: got.map((g) => ({ text: text(g.v), at: g.at })) } }
    }
  })
  return { source, total: list.length, received: received.length, manual: rows.length - received.length, latest: list[0]?.at, questions }
}

/** 点了一条横条,表格该按什么筛。勾选题 value 传 true / false。 */
export function filterFor(col: DbColumn, value: string | boolean): DbViewFilter {
  if (typeof value === 'boolean') return { colId: col.id, op: value ? 'checked' : 'unchecked' }
  return { colId: col.id, op: col.type === 'multiselect' ? 'has' : 'eq', value }
}
