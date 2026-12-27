import { expect, it } from 'vitest'
import { dateBars, filterFor, formResults, numberBars, type ResultSource } from './formResults'
import type { CellValue, DbColumn, DbRow, DbView } from './schema'

const C = (id: string, type: string, x: Partial<DbColumn> = {}): DbColumn => ({ id, name: id, type, ...x }) as DbColumn
const columns = [
  C('freq', 'select', { options: ['偶尔', '经常', '从不'] }), C('why', 'text'), C('from', 'multiselect', { options: ['朋友', '搜索', '其他'] }), C('from_x', 'text'),
  C('score', 'number'), C('day', 'date'), C('ok', 'checkbox'), C('who', 'person'), C('at', 'created'),
]
const view = (form: DbView['form'] = {}): DbView => ({ id: 'f', name: '问卷', type: 'form', form: { fields: ['freq', 'why', 'from', 'score', 'day', 'ok', 'who'], ...form } }) as DbView
const R = (id: string, cells: Record<string, CellValue>): DbRow => ({ id, cells })
const run = (rows: DbRow[], form?: DbView['form'], source: ResultSource = 'forms', cols = columns) => {
  const r = formResults(cols, view(form), rows, source)
  return { ...r, q: (id: string) => r.questions.find((q) => q.id === id)! }
}
const counts = (q: { body: unknown }) => (q.body as { options: Array<{ value: string; count: number; share: number }> }).options.map((o) => [o.value, o.count, Math.round(o.share * 100)])

it('单选:没人选的也列出来,是 0;不在选项里的单列', () => {
  const q = run([R('fr_1', { freq: '偶尔' }), R('fr_2', { freq: '偶尔' }), R('fr_3', { freq: '天天' }), R('fr_4', {})]).q('freq')
  expect(counts(q)).toEqual([['偶尔', 2, 67], ['经常', 0, 0], ['从不', 0, 0], ['天天', 1, 33]])
  expect(q.body).toMatchObject({ options: [{}, {}, {}, { unknown: true }] })
  expect([q.seen, q.answered]).toEqual([4, 3])
})
it('多选的占比按回答人数算,加起来可以超过 100%;同一格写重了只算一次', () => {
  const q = run([R('fr_1', { from: ['朋友', '搜索', '搜索'] }), R('fr_2', { from: ['朋友'] }), R('fr_3', {})]).q('from')
  expect(counts(q)).toEqual([['朋友', 2, 100], ['搜索', 1, 50], ['其他', 0, 0]])
})
it('填空:只收选了那一项的人写的,新的在前', () => {
  const rows = [R('fr_1', { from: ['其他'], from_x: '播客', at: '2026-12-20T08:00' }), R('fr_2', { from: ['朋友'], from_x: '改选以后留下的' }), R('fr_3', { from: ['其他'], from_x: '线下', at: '2026-12-22T08:00' })]
  const o = (run(rows, { fills: { from: { 其他: { col: 'from_x' } } } }).q('from').body as { options: Array<{ words?: unknown }> }).options
  expect(o[2].words).toEqual([{ text: '线下', at: '2026-12-22T08:00' }, { text: '播客', at: '2026-12-20T08:00' }])
  expect(o[0].words).toBeUndefined()
})
it('有条件的题按看到的人算;条件是后加的,早先答过的人也算看到', () => {
  const when = { from: { col: 'freq', in: ['偶尔'] } }
  const rows = [R('fr_1', { freq: '偶尔', from: ['朋友'] }), R('fr_2', { freq: '偶尔' }), R('fr_3', { freq: '经常' }), R('fr_4', { freq: '经常', from: ['搜索'] })]
  const r = run(rows, { when }), q = r.q('from')
  expect([r.total, q.seen, q.answered]).toEqual([4, 3, 2])
  expect(q.when).toEqual({ label: 'freq', options: ['偶尔'] })
  expect(counts(q)).toEqual([['朋友', 1, 33], ['搜索', 1, 33], ['其他', 0, 0]])
})
it('换不过去的值不算进去,只报几格', () => {
  const q = run([R('fr_1', { score: 'abc' }), R('fr_2', { score: '30 分钟' }), R('fr_3', { score: 10 }), R('fr_4', { score: '很多' })]).q('score')
  expect(q).toMatchObject({ bad: 2, badAs: 'number', answered: 2, body: { kind: 'number', mean: 20, median: 20, min: 10, max: 30 } })
  expect(run([R('fr_1', { day: '下周' }), R('fr_2', { day: '2026-12-01' })]).q('day')).toMatchObject({ bad: 1, answered: 1, body: { first: '2026-12-01', last: '2026-12-01' } })
})
it('勾选题没勾的算否', () => {
  expect(run([R('fr_1', { ok: true }), R('fr_2', {}), R('fr_3', { ok: false }), R('fr_4', {})]).q('ok')).toMatchObject({ answered: 4, body: { yes: 1, no: 3, yesShare: 0.25 } })
})
it('只算问卷收来的,可以切成全部;只有手工加的行就直接算全部', () => {
  const mine = R('r1', { freq: '从不', at: '2026-12-30T08:00' }), got = R('fr_1', { freq: '偶尔', at: '2026-12-20T08:00' })
  expect(run([mine, got])).toMatchObject({ source: 'forms', total: 1, received: 1, manual: 1, latest: '2026-12-20T08:00' })
  expect(run([mine, got], {}, 'all')).toMatchObject({ source: 'all', total: 2, latest: '2026-12-30T08:00' })
  expect(run([mine])).toMatchObject({ source: 'all', total: 1, received: 0 })
})
it('空表:每道题都在,没有 NaN', () => {
  const r = run([])
  expect(r.questions).toHaveLength(7)
  expect(r.questions.every((q) => q.answered === 0 && q.seen === 0)).toBe(true)
  expect(r.latest).toBeUndefined()
  expect(JSON.stringify(r)).not.toMatch(/null/) // NaN 会写成 null
})
it('只在应用里填的列只数份数', () => { expect(run([R('fr_1', { who: ['a'] })]).q('who')).toMatchObject({ answered: 1, body: { kind: 'other' } }) })
it('数字分布:整数补上中间的空档,不同的值多了分段,总数对得上', () => {
  expect(numberBars([4, 4, 7]).map((b) => [b.from, b.count])).toEqual([['4', 2], ['5', 0], ['6', 0], ['7', 1]])
  expect(numberBars([1, 500, 90000]).map((b) => b.from)).toEqual(['1', '500', '90000'])
  const many = Array.from({ length: 100 }, (_, i) => i + 1), bars = numberBars(many)
  expect(bars[0]).toMatchObject({ from: '0', to: '19' })
  expect(bars.reduce((a, b) => a + b.count, 0)).toBe(100)
  for (const ns of [Array.from({ length: 40 }, (_, i) => i * 0.1 - 2), Array.from({ length: 20 }, (_, i) => (i - 10) * 1e307)]) {
    const b = numberBars(ns)
    expect(b.length).toBeLessThanOrEqual(NUMBER_MAX)
    expect(b.reduce((a, x) => a + x.count, 0)).toBe(ns.length)
  }
})
const NUMBER_MAX = 12
it('日期分布:一个月内按天,长了按月,再长按年', () => {
  expect(dateBars(['2026-12-30', '2027-01-01'])).toEqual({ unit: 'day', bars: [['2026-12-30', 1], ['2026-12-31', 0], ['2027-01-01', 1]].map(([k, count]) => ({ from: k, to: k, count })) })
  expect(dateBars(['2026-11-01', '2027-01-31'])).toMatchObject({ unit: 'month', bars: [{ from: '2026-11' }, { from: '2026-12', count: 0 }, { from: '2027-01' }] })
  expect(dateBars(['1990-01-01', '2026-01-01'])).toMatchObject({ unit: 'year', bars: [{ from: '1990' }, { from: '2026' }] })
})
it('横条对应的筛选', () => {
  expect(filterFor(columns[0], '偶尔')).toEqual({ colId: 'freq', op: 'eq', value: '偶尔' })
  expect(filterFor(columns[2], '朋友')).toEqual({ colId: 'from', op: 'has', value: '朋友' })
  expect(filterFor(columns[6], false)).toEqual({ colId: 'ok', op: 'unchecked' })
})
