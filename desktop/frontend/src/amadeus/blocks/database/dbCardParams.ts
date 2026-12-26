/** 聊天表格卡(core-database-views 的 `table` 组件)的参数和它推出来的东西:没存的视图、条件的说法、露哪几列、页签怎么排。
 *  参数只放定位和条件,不放行的内容;表名、行数、合计都由卡片自己从表里读。纯逻辑,不碰 store。 */
import type { ColumnType, DbColumn, DbFile, DbView, DbViewFilter } from '@amadeus-shared/db/schema'
import { sortsOf } from '@amadeus-shared/db/schema'
import { FILTER_OPS, UNARY_OPS, resolveDateBound } from '@amadeus-shared/db/viewQuery'
import { DRAFT_VIEW_ID } from './draftViews'
import { registerMessages, translate } from '../../../i18n'

export const DB_CARD_PLUGIN = 'core-database-views'
export const DB_CARD_WIDGET = 'table'

/** 查询工具的结果和这张卡之间的约定:工具把它原样放进结果元数据。t 只由固定到卡片区 / 仪表盘 / 主页的引用带。 */
export interface DbCardParams {
  v: 1
  db: string
  vault?: string
  view?: string
  f?: { c: string; o: string; v?: string | number | boolean | string[] }[]
  m?: 'and' | 'or'
  s?: { c: string; d: 'asc' | 'desc' }[]
  as?: 'table' | 'chart' | 'calendar' | 'board'
  by?: string
  sum?: string
  was?: { n: number; sum?: number }
  /** 表自己的编号(DbFile.tableId):表改名、挪位置之后还认得它。 */
  t?: string
}
/** 「打开原表」带过去的那部分:没存的条件。 */
export type DbCardDraft = Pick<DbCardParams, 'f' | 'm' | 's' | 'as' | 'by' | 'sum'>

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const scalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
/** 库内相对路径:不许绝对路径、盘符、`..`。 */
const relDb = (p: unknown): p is string => str(p) && /\.db$/i.test(p) && !/^([\\/]|[a-z]:)/i.test(p) && !p.split(/[\\/]/).includes('..')

const KEYS = new Set(['v', 'db', 'vault', 'view', 'f', 'm', 's', 'as', 'by', 'sum', 'was', 't'])
const blank = (v: unknown): boolean => v === undefined || v === '' || (Array.isArray(v) && !v.length)
/** 参数可能来自同步过来的仪表盘文件:一项不认得就整份不认,绝不猜 —— 丢掉一条读不懂的条件会让卡显示成「全部行」。 */
export function readDbCardParams(raw: unknown): DbCardParams | null {
  if (!isObj(raw) || raw.v !== 1 || !relDb(raw.db) || Object.keys(raw).some((k) => !KEYS.has(k))) return null
  if (raw.view !== undefined && (raw.f !== undefined || raw.m !== undefined || raw.s !== undefined)) return null // 停在存好的视图就不带条件;两样都有,不知道该听谁的
  const p: DbCardParams = { v: 1, db: raw.db.replace(/\\/g, '/') }
  for (const k of ['vault', 'view', 'by', 'sum', 't'] as const) {
    if (raw[k] === undefined) continue
    if (!str(raw[k])) return null
    p[k] = raw[k] as string
  }
  if (raw.f !== undefined) {
    if (!Array.isArray(raw.f)) return null
    p.f = []
    for (const x of raw.f) {
      if (!isObj(x) || !str(x.c) || !str(x.o) || (x.v !== undefined && !scalar(x.v)) || (!UNARY_OPS.has(x.o) && blank(x.v))) return null // 缺值的条件会放行全部行
      p.f.push({ c: x.c, o: x.o, ...(x.v === undefined ? {} : { v: x.v as string }) })
    }
  }
  if (raw.s !== undefined) {
    if (!Array.isArray(raw.s)) return null
    p.s = []
    for (const x of raw.s) {
      if (!isObj(x) || !str(x.c) || (x.d !== 'asc' && x.d !== 'desc')) return null
      p.s.push({ c: x.c, d: x.d })
    }
  }
  if (raw.m !== undefined) { if (raw.m !== 'and' && raw.m !== 'or') return null; p.m = raw.m }
  if (raw.as !== undefined) { if (!['table', 'chart', 'calendar', 'board'].includes(raw.as as string)) return null; p.as = raw.as as DbCardParams['as'] }
  if (raw.was !== undefined) {
    const w = raw.was
    if (!isObj(w) || typeof w.n !== 'number' || (w.sum !== undefined && typeof w.sum !== 'number')) return null
    p.was = { n: w.n, ...(w.sum === undefined ? {} : { sum: w.sum as number }) }
  }
  return p
}

/** 标签参数里的 draft(只有条件那几项)→ 收紧过的条件;不认得 = null。 */
export const readDraft = (raw: unknown): DbCardDraft | null => (isObj(raw) ? readDbCardParams({ ...raw, v: 1, db: 'x.db' }) : null)
export const draftOf = (p: DbCardParams): DbCardDraft => ({
  ...(p.f ? { f: p.f } : {}), ...(p.m ? { m: p.m } : {}), ...(p.s ? { s: p.s } : {}), ...(p.as ? { as: p.as } : {}), ...(p.by ? { by: p.by } : {}), ...(p.sum ? { sum: p.sum } : {}),
})

const TYPE = { table: 'table', chart: 'chart', calendar: 'calendar', board: 'kanban' } as const

/** 条件 → 一份没存的视图。name / id 由调用方给:显示时是「这次查的」,存下来时是用户起的名字和新 id。 */
export function draftViewOf(d: DbCardDraft, name: string, id: string = DRAFT_VIEW_ID): DbView {
  const filters: DbViewFilter[] = (d.f ?? []).map((x) => ({ colId: x.c, op: x.o, ...(x.v === undefined ? {} : { value: x.v }) }))
  const sorts = (d.s ?? []).map((x) => ({ colId: x.c, dir: x.d }))
  const type = TYPE[d.as ?? 'table']
  return {
    id, name, type,
    ...(filters.length ? { filters } : {}),
    ...(d.m === 'or' && filters.length > 1 ? { filterMode: 'or' } : {}),
    ...(sorts.length ? { sorts, sort: sorts[0] } : {}),
    ...(d.by && (type === 'chart' || type === 'kanban') ? { groupBy: d.by } : {}),
    ...(d.by && type === 'calendar' ? { dateCol: d.by } : {}),
    ...(type === 'chart' && d.sum ? { agg: 'sum', valueCol: d.sum } : {}),
    ...(type !== 'chart' && d.sum ? { stats: { [d.sum]: 'sum' } } : {}),
  }
}

const filterKey = (f: DbViewFilter): string => JSON.stringify([f.colId, f.op, UNARY_OPS.has(f.op) ? null : f.value ?? null])
const viewKey = (v: DbView): string => JSON.stringify([
  v.type, (v.filters ?? []).map(filterKey).sort(), (v.filters?.length ?? 0) > 1 && v.filterMode === 'or',
  sortsOf(v).map((s) => [s.colId, s.dir]),
  v.type === 'chart' ? [v.groupBy ?? null, v.agg ?? 'count', v.agg && v.agg !== 'count' ? v.valueCol ?? null : null] : v.type === 'kanban' ? v.groupBy ?? null : v.type === 'calendar' ? v.dateCol ?? null : null,
])
/** 条件正好等于某个存好的视图 → 那个视图。样子、条件、排序、按哪列分都要一样;隐藏列、列宽这些不算。 */
export const sameView = (draft: DbView, views: readonly DbView[]): DbView | undefined => {
  const k = viewKey(draft)
  return views.find((v) => viewKey(v) === k)
}

/** 出页签的视图:表单是用来填的、组合视图要接别的来源,都不在卡里出。 */
export const cardViews = (views: readonly DbView[]): DbView[] => views.filter((v) => v.type !== 'form' && v.type !== 'combined')

/** 这些条件现在还用得了吗。列没了、或列改了类型让条件失效时,applyFilters 会把那条条件丢掉 = 显示全部行,所以要先拦。
 *  回:column = 列没了;condition = 列在,条件不适用;null = 都好。 */
export function staleCondition(view: DbView, db: DbFile, kindOf: (id: string) => ColumnType | null): { kind: 'column' } | { kind: 'condition'; name: string } | null {
  const has = (id: string | undefined): boolean => !id || db.columns.some((c) => c.id === id)
  if (!(view.filters ?? []).every((f) => has(f.colId)) || !sortsOf(view).every((s) => has(s.colId)) || !has(view.groupBy) || !has(view.dateCol)) return { kind: 'column' }
  for (const f of view.filters ?? []) {
    const kind = kindOf(f.colId)
    if (!kind || !FILTER_OPS[kind].includes(f.op)) return { kind: 'condition', name: db.columns.find((c) => c.id === f.colId)!.name }
  }
  return null
}

registerMessages({
  'dbcard.day': { zh: '{m} 月 {d} 日', en: '{mon} {d}' },
  'dbcard.dayYear': { zh: '{y} 年 {m} 月 {d} 日', en: '{mon} {d}, {y}' },
  'dbcard.span': { zh: '{a} – {b}', en: '{a} – {b}' },
  'dbcard.spanMonth': { zh: '{a} – {d} 日', en: '{a} – {d}' },
  'dbcard.or': { zh: ' 或 ', en: ' or ' },
  'dbcard.op.contains': { zh: '{c}含「{v}」', en: '{c} contains {v}' },
  'dbcard.op.notcontains': { zh: '{c}不含「{v}」', en: "{c} doesn't contain {v}" },
  'dbcard.op.eq': { zh: '{c}是{v}', en: '{c} is {v}' },
  'dbcard.op.ne': { zh: '{c}不是{v}', en: '{c} is not {v}' },
  'dbcard.op.gt': { zh: '{c}大于 {v}', en: '{c} over {v}' },
  'dbcard.op.lt': { zh: '{c}小于 {v}', en: '{c} under {v}' },
  'dbcard.op.gte': { zh: '{c}至少 {v}', en: '{c} at least {v}' },
  'dbcard.op.lte': { zh: '{c}至多 {v}', en: '{c} at most {v}' },
  'dbcard.op.between': { zh: '{c} {v}', en: '{c} {v}' },
  'dbcard.op.has': { zh: '{c}含{v}', en: '{c} includes {v}' },
  'dbcard.op.nothas': { zh: '{c}不含{v}', en: "{c} doesn't include {v}" },
  'dbcard.op.empty': { zh: '{c}为空', en: '{c} is empty' },
  'dbcard.op.notempty': { zh: '{c}不为空', en: '{c} is not empty' },
  'dbcard.op.checked': { zh: '{c}已勾选', en: '{c} is checked' },
  'dbcard.op.unchecked': { zh: '{c}未勾选', en: '{c} is not checked' },
  'dbcard.date.on': { zh: '{v}', en: 'On {v}' },
  'dbcard.date.before': { zh: '{v}之前', en: 'Before {v}' },
  'dbcard.date.after': { zh: '{v}之后', en: 'After {v}' },
  'dbcard.date.gte': { zh: '{v}起', en: 'From {v}' },
  'dbcard.date.lte': { zh: '到 {v}', en: 'Until {v}' },
  'dbcard.date.between': { zh: '{v}', en: '{v}' },
})

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** `2026-12-24` → 「12 月 24 日」/ `Dec 24`;不是今年才带年份。不是日期原样回。 */
export function cardDay(ymd: string, now: Date = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd)
  if (!m || !MONTHS[+m[2] - 1]) return ymd
  return translate(+m[1] === now.getFullYear() ? 'dbcard.day' : 'dbcard.dayYear', { y: m[1], m: +m[2], d: +m[3], mon: MONTHS[+m[2] - 1] })
}
/** 起止两天;同一个月时后面只写日。 */
export function cardSpan(a: string, b: string, now: Date = new Date()): string {
  return a.slice(0, 7) === b.slice(0, 7) && +a.slice(0, 4) === now.getFullYear()
    ? translate('dbcard.spanMonth', { a: cardDay(a, now), d: +b.slice(8, 10) })
    : translate('dbcard.span', { a: cardDay(a, now), b: cardDay(b, now) })
}

/** 一条条件的说法。日期直接说日子(「12 月 1 日起」),别的带列名(「分类是餐饮」)。列名和值是表里的字,只当纯文字用。 */
function conditionText(f: DbViewFilter, db: DbFile, kindOf: (id: string) => ColumnType | null, now: Date): string {
  const col = db.columns.find((c) => c.id === f.colId)
  if (!col) return ''
  const isDate = kindOf(f.colId) === 'date'
  const one = (x: unknown): string => (isDate ? cardDay(resolveDateBound(x as string, now) || String(x), now) : col.optionLabels?.[String(x)] ?? String(x))
  const pair = f.op === 'between' ? (Array.isArray(f.value) ? f.value : String(f.value ?? '').split('..')) : null
  const v = pair ? (isDate && pair.length === 2 ? cardSpan(resolveDateBound(pair[0], now) || pair[0], resolveDateBound(pair[1], now) || pair[1], now) : pair.map(one).join(' – '))
    : Array.isArray(f.value) ? f.value.map(one).join('、') : one(f.value ?? '')
  const key = isDate && !UNARY_OPS.has(f.op) ? `dbcard.date.${f.op}` : `dbcard.op.${f.op}`
  const text = translate(key, { c: col.name, v })
  return text === key ? `${col.name} ${f.op} ${v}` : text
}
export const conditionsText = (view: DbView, db: DbFile, kindOf: (id: string) => ColumnType | null, now: Date = new Date()): string =>
  (view.filters ?? []).map((f) => conditionText(f, db, kindOf, now)).filter(Boolean).join(view.filterMode === 'or' ? translate('dbcard.or') : ' · ')

/** 存成视图时预填的名字:只取值,不带列名(「餐饮 · 12 月 1 日起」);和已有的重名就加序号。 */
export function suggestName(view: DbView, db: DbFile, kindOf: (id: string) => ColumnType | null, fallback: string, now: Date = new Date()): string {
  const parts = (view.filters ?? []).map((f) => (f.op === 'eq' && kindOf(f.colId) !== 'date' && !Array.isArray(f.value) && str(f.value) ? f.value : conditionText(f, db, kindOf, now))).filter(Boolean)
  const base = (parts.join(' · ') || fallback).replace(/[|\][\r\n]/g, ' ').trim().slice(0, 40)
  const taken = new Set((db.views ?? []).map((v) => v.name))
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`
  return name
}

export const CARD_COLS = 4
/** 没存的条件露哪几列:第一列一定在,然后是条件、排序、合计用到的列,再是金额和日期,凑够 4 列;画的时候金额放最后。 */
export function queryColumns(view: DbView, db: DbFile, sumCol: string | undefined, kindOf: (id: string) => ColumnType | null): DbColumn[] {
  const [first, ...rest] = db.columns
  if (!first) return []
  const used = new Set([...(view.filters ?? []).map((f) => f.colId), ...sortsOf(view).map((s) => s.colId), ...(sumCol ? [sumCol] : [])])
  const money = rest.find((c) => kindOf(c.id) === 'number')
  const day = rest.find((c) => kindOf(c.id) === 'date')
  const order = [...rest.filter((c) => used.has(c.id)), ...(money ? [money] : []), ...(day ? [day] : []), ...rest]
  const chosen = [...new Set(order.map((c) => c.id))].slice(0, CARD_COLS - 1)
  const cols = rest.filter((c) => chosen.includes(c.id))
  return [first, ...cols.filter((c) => kindOf(c.id) !== 'number'), ...cols.filter((c) => kindOf(c.id) === 'number')]
}

export interface TabPlan { shown: number[]; hidden: number[]; more: boolean; actsInline: boolean }
/** 页签那一行怎么排。先保住前 4 格(含当前格):它们和三个去处放不进一行,就把去处收进「⋯」,绝不折成两行。
 *  当前格被挤掉时换到露出来的最后一格。 */
export function planTabs(o: { widths: number[]; more: number; acts: number; avail: number; active: number; gap?: number }): TabPlan {
  const { widths, more, acts, avail, active } = o
  const gap = o.gap ?? 2
  const n = widths.length
  const all = widths.map((_, i) => i)
  const sum = (ix: number[]): number => ix.reduce((a, i) => a + widths[i] + gap, 0)
  const pick = (room: number, needMore: boolean): { shown: number[]; hidden: number[] } => {
    if (!needMore && sum(all) <= room) return { shown: all, hidden: [] }
    for (let k = n - 1; k >= 1; k--) {
      const shown = active >= k ? [...all.slice(0, k - 1), active] : all.slice(0, k)
      if (sum(shown) + more <= room || k === 1) return { shown, hidden: all.filter((i) => !shown.includes(i)) }
    }
    return { shown: all, hidden: [] }
  }
  const room = acts ? avail - acts - 16 : avail
  const inline = pick(room, false)
  if (!acts || (sum(inline.shown) + (inline.hidden.length ? more : 0) <= room && inline.shown.length >= Math.min(4, n))) {
    return { ...inline, more: inline.hidden.length > 0, actsInline: true }
  }
  if (sum(all) + more <= avail) return { shown: all, hidden: [], more: true, actsInline: false }
  return { ...pick(avail, true), more: true, actsInline: false }
}
