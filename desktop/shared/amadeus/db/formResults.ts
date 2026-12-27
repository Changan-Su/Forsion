/** 问卷「结果」页的统计:从表里的行直接算,不另存。纯逻辑,不碰存储和界面。 */
import { isRealDate, parseCalDate, splitSide } from './calDate'
import { coerceForDisplay } from './coerce'
import { leftover, type ConvertTarget } from './convert'
import { fillsOf, formFields, formLabel, questionType, responseRowId, shownIds, whenOf, type QuestionType } from './formView'
import type { CellValue, DbColumn, DbRow, DbView } from './schema'

/** forms = 只算公开问卷提交的行(行编号 fr_ 开头);all = 表里所有行。应用里「填写」加的行不带 fr_,归在其他行。 */
export type ResultSource = 'forms' | 'all'
/** 一条写出来的回答。at = 这一行的创建时间,没有就不写。 */
export interface ResultText { text: string; at?: string }
/** 一条横条:rows 是算进它的那几行的编号,点开的表格就列这几行。 */
export interface ResultShare { rows: string[]; /** 0–1 */ share: number }
export interface ResultOption extends ResultShare { value: string; label: string; /** 列的选项里没有它。 */ unknown?: true; /** 选中后填的字;没有 = 这个选项不用填。 */ words?: ResultText[] }
export interface ResultBar { from: string; to: string; rows: string[] }
export type ResultBody =
  | { kind: 'choice'; multi: boolean; options: ResultOption[] }
  | { kind: 'check'; yes: ResultShare; no: ResultShare }
  | { kind: 'number'; mean: number; median: number; min: number; max: number; bars: ResultBar[] }
  | { kind: 'date'; first: string; last: string; unit: 'day' | 'month' | 'year'; bars: ResultBar[] }
  | { kind: 'list'; items: ResultText[] }
  /** 关联、人员、附件这类只在应用里填的列:只数份数。 */
  | { kind: 'other' }
export interface QuestionResult {
  id: string
  label: string
  /** 按现在的条件会显示这道题的份数,加上条件外已经有回答的。没有条件的题就是全部。 */
  seen: number
  answered: number
  /** 占比的分母:有条件的题是 seen,别的题是 answered。 */
  base: number
  /** 在现在的题型下读不出来的格子(换过类型留下的),没有算进去。 */
  bad: number
  badAs?: QuestionType
  when?: { label: string; options: string[] }
  body: ResultBody
}
export interface FormResults { source: ResultSource; total: number; received: number; manual: number; latest?: string; questions: QuestionResult[] }

const isResponse = (r: DbRow): boolean => r.id.startsWith(responseRowId(''))
/** 不同的数不超过这么多个就逐个画,再多就分段。 */
export const NUMBER_BARS = 12
const MAX_DAYS = 31, MAX_MONTHS = 24, DAY_MS = 86_400_000

/** 空白的成员去掉,重复的只留一个。什么都不剩就是没填。留下的不去首尾空格:「 A 」和「A」是两个值。 */
const tidy = (v: CellValue | undefined): CellValue | undefined => {
  if (Array.isArray(v)) { const list = [...new Set(v.filter((x) => String(x).trim()))]; return list.length ? list : undefined }
  return v == null || v === false || (typeof v === 'string' && !v.trim()) ? undefined : v
}
const labelOf = (col: DbColumn, o: string): string => (col.optionLabels && Object.hasOwn(col.optionLabels, o) ? col.optionLabels[o] : o)
const picked = (v: CellValue, type: string): string[] => {
  const list = Array.isArray(v) ? v : [String(v)]
  return type === 'select' ? list.slice(0, 1) : list
}

/** 数字的分布,sorted 从小到大。都是整数、跨度又不大时,中间没人选的数也占一格,看得出断在哪。
 *  分段时每段含起点、不含终点。 */
export function numberBars(sorted: Array<{ n: number; row: string }>): ResultBar[] {
  const min = sorted[0].n, max = sorted[sorted.length - 1].n, whole = sorted.every((x) => Number.isSafeInteger(x.n))
  const by = new Map<number, string[]>()
  for (const { n, row } of sorted) { const l = by.get(n); if (l) l.push(row); else by.set(n, [row]) }
  const one = (n: number): ResultBar => ({ from: String(n), to: String(n), rows: by.get(n) ?? [] })
  if (whole && max - min < NUMBER_BARS) return Array.from({ length: max - min + 1 }, (_, i) => one(min + i))
  if (by.size <= NUMBER_BARS) return [...by.keys()].map(one)
  const edges = segmentEdges(min, max, whole)
  if (!edges) return [{ from: String(min), to: String(max), rows: sorted.map((x) => x.row) }]
  const bars = edges.slice(0, -1).map((from, i): ResultBar => ({ from: String(from), to: String(whole ? edges[i + 1] - 1 : edges[i + 1]), rows: [] }))
  let at = 0
  for (const { n, row } of sorted) { while (n >= edges[at + 1]) at++; bars[at].rows.push(row) }
  return bars
}
/** 每段的起点,最后多一个终点。步长取 1、2、5 乘十的几次方。
 *  边界 = 整数 × 10 的几次方,从十进制文字读出来,才和用户写的 0.6 是同一个数。
 *  太大太密、双精度分不出相邻边界时回 null,调用方合成一段。 */
function segmentEdges(min: number, max: number, whole: boolean): number[] | null {
  const raw = max / 8 - min / 8, exp = Math.floor(Math.log10(raw)), pow = Number(`1e${exp}`)
  const k = [1, 2, 5, 10].find((x) => x * pow >= raw) ?? 10
  const edge = (i: number): number => Number(`${i * k}e${exp}`)
  let i = Math.floor(min / (k * pow))
  if (!Number.isSafeInteger(i * k)) return null
  while (edge(i) > min) i--
  while (edge(i + 1) <= min) i++
  const edges = [edge(i)]
  while (edges[edges.length - 1] <= max) {
    const next = edge(++i)
    if (!Number.isSafeInteger(i * k) || !Number.isFinite(next) || !(next > edges[edges.length - 1]) || (whole && !Number.isSafeInteger(next))) return null
    edges.push(next)
  }
  return edges
}

/** 日期的分布:一个月内按天,两年内按月,再长按年。按天、按月时中间空着的也占一格。 */
export function dateBars(sorted: Array<{ day: string; row: string }>): { unit: 'day' | 'month' | 'year'; bars: ResultBar[] } {
  const first = sorted[0].day, last = sorted[sorted.length - 1].day
  const month = (d: string): number => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1
  const days = Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1, months = month(last) - month(first) + 1
  const unit = days <= MAX_DAYS ? 'day' : months <= MAX_MONTHS ? 'month' : 'year'
  const by = new Map<string, string[]>()
  for (const { day, row } of sorted) { const k = day.slice(0, unit === 'day' ? 10 : unit === 'month' ? 7 : 4), l = by.get(k); if (l) l.push(row); else by.set(k, [row]) }
  const keys = unit === 'day' ? Array.from({ length: days }, (_, i) => new Date(Date.parse(first) + i * DAY_MS).toISOString().slice(0, 10))
    : unit === 'month' ? Array.from({ length: months }, (_, i) => { const m = month(first) + i; return `${String(Math.floor(m / 12)).padStart(4, '0')}-${String((m % 12) + 1).padStart(2, '0')}` })
      : [...by.keys()]
  return { unit, bars: keys.map((k) => ({ from: k, to: k, rows: by.get(k) ?? [] })) }
}

const STAMP = /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d|$)/
const share = (rows: string[], of: number): ResultShare => ({ rows, share: of ? rows.length / of : 0 })
const text = (v: CellValue | undefined): string => String(coerceForDisplay(tidy(v), 'text') ?? '').trim()

/** rows 单独传:行来自笔记的表,行不在 .db 里;那时 ofNotes = true,行编号是路径,不看 fr_,全部都算。
 *  没有公开问卷提交的行时,source 一律按 all 算。 */
export function formResults(columns: DbColumn[], view: DbView, rows: DbRow[], want: ResultSource, ofNotes = false): FormResults {
  const received = ofNotes ? [] : rows.filter(isResponse), source: ResultSource = want === 'forms' && received.length ? 'forms' : 'all'
  const stamps = columns.filter((c) => c.id === 'form_time' || c.type === 'created').sort((a, b) => Number(b.id === 'form_time') - Number(a.id === 'form_time'))
  // 读不出的时间当作没有,换下一列
  const timeOf = (r: DbRow): string | undefined => stamps.map((c) => r.cells[c.id]).find((v): v is string => typeof v === 'string' && STAMP.test(v) && isRealDate(v))
  // 新的在前;没有时间的排在后面,之间按表里的顺序倒着来
  const list = [...(source === 'forms' ? received : rows)].reverse().map((row) => ({ row, at: timeOf(row) })).sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : (a.at ?? '') > (b.at ?? '') ? -1 : 0))

  const fields = formFields(columns, view), rules = fields.map((c) => ({ id: c.id, when: whenOf(columns, view, c.id) }))
  const shown = rules.some((r) => r.when) ? list.map((x) => shownIds(rules, x.row.cells)) : null

  const questions = fields.map((col, qi): QuestionResult => {
    const type = questionType(col.type), when = rules[qi].when, to: ConvertTarget | null = type && { type: col.type, base: type }
    let seen = 0, bad = 0
    const got: Array<{ v: CellValue; row: DbRow; at?: string }> = [], empty: string[] = []
    list.forEach((x, i) => {
      const v = tidy(x.row.cells[col.id])
      // 条件是后来才加的:已经答过的也算会显示
      if (when && v === undefined && !shown![i].has(col.id)) return
      seen++
      if (v === undefined) empty.push(x.row.id)
      else if (to && leftover(v, to) !== null) bad++
      else got.push({ v, row: x.row, at: x.at })
    })
    const by = when && columns.find((c) => c.id === when.id)
    const answered = type === 'checkbox' ? got.length + empty.length : got.length, base = when ? seen : answered
    const head = { id: col.id, label: formLabel(view, col), seen, answered, base, bad, ...(bad && type ? { badAs: type } : {}), ...(when && by ? { when: { label: formLabel(view, by), options: when.in.map((o) => labelOf(by, o)) } } : {}) }
    switch (type) {
      case null: return { ...head, body: { kind: 'other' } }
      case 'select': case 'multiselect': {
        const options = new Map<string, string[]>((col.options ?? []).map((o) => [o, []])), known = new Set(options.keys())
        const fills = new Map(fillsOf(columns, view, col).map((f) => [f.option, { id: f.id, words: [] as ResultText[] }]))
        for (const g of got) for (const o of picked(g.v, type)) {
          const hit = options.get(o), f = fills.get(o), t = f ? text(g.row.cells[f.id]) : ''
          if (hit) hit.push(g.row.id); else options.set(o, [g.row.id])
          if (f && t) f.words.push({ text: t, at: g.at })
        }
        return { ...head, body: { kind: 'choice', multi: type === 'multiselect', options: [...options].map(([value, ids]) => {
          const words = fills.get(value)?.words
          return { value, label: labelOf(col, value), ...share(ids, base), ...(known.has(value) ? {} : { unknown: true as const }), ...(words ? { words } : {}) }
        }) } }
      }
      case 'checkbox': return { ...head, body: { kind: 'check', yes: share(got.map((g) => g.row.id), base), no: share(empty, base) } }
      case 'number': {
        const ns = got.map((g) => ({ n: coerceForDisplay(g.v, 'number') as number, row: g.row.id })).sort((a, b) => a.n - b.n), mid = ns.length >> 1
        if (!ns.length) return { ...head, body: { kind: 'list', items: [] } }
        // 先除再加:很大的数先求和会溢出成 Infinity
        const mean = ns.reduce((m, x, i) => m + (x.n / (i + 1) - m / (i + 1)), 0)
        return { ...head, body: { kind: 'number', mean, median: ns.length % 2 ? ns[mid].n : ns[mid - 1].n / 2 + ns[mid].n / 2, min: ns[0].n, max: ns[ns.length - 1].n, bars: numberBars(ns) } }
      }
      case 'date': {
        const ds = got.map((g) => ({ day: splitSide(parseCalDate(String(g.v))?.start ?? '').date, row: g.row.id })).filter((d) => d.day && isRealDate(d.day)).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
        const lost = got.length - ds.length, h = lost ? { ...head, answered: ds.length, base: when ? seen : ds.length, bad: bad + lost, badAs: type } : head
        return { ...h, body: ds.length ? { kind: 'date', first: ds[0].day, last: ds[ds.length - 1].day, ...dateBars(ds) } : { kind: 'list', items: [] } }
      }
      default: return { ...head, body: { kind: 'list', items: got.map((g) => ({ text: text(g.v), at: g.at })) } }
    }
  })
  return { source, total: list.length, received: received.length, manual: rows.length - received.length, latest: list[0]?.at, questions }
}
