import { expect, it } from 'vitest'
import { dateBars, formResults, numberBars, type ResultSource } from './formResults'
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
const nums = (ns: number[]) => numberBars([...ns].sort((a, b) => a - b).map((n, i) => ({ n, row: `r${i}` })))
const days = (ds: string[]) => dateBars(ds.map((day, i) => ({ day, row: `r${i}` })))
const counts = (q: { body: unknown }) => (q.body as { options: Array<{ value: string; rows: string[]; share: number }> }).options.map((o) => [o.value, o.rows.length, Math.round(o.share * 100)])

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
it('有条件的题按会显示的份数算;条件是后加的,早先答过的也算会显示', () => {
  const when = { from: { col: 'freq', in: ['偶尔'] } }
  const rows = [R('fr_1', { freq: '偶尔', from: ['朋友'] }), R('fr_2', { freq: '偶尔' }), R('fr_3', { freq: '经常' }), R('fr_4', { freq: '经常', from: ['搜索'] })]
  const r = run(rows, { when }), q = r.q('from')
  expect([r.total, q.seen, q.answered, q.base]).toEqual([4, 3, 2, 3])
  expect(q.when).toEqual({ label: 'freq', options: ['偶尔'] })
  expect(counts(q)).toEqual([['朋友', 1, 33], ['搜索', 1, 33], ['其他', 0, 0]])
})
it('换不过去的值不算进去,只报几格', () => {
  const q = run([R('fr_1', { score: 'abc' }), R('fr_2', { score: '30 分钟' }), R('fr_3', { score: 10 }), R('fr_4', { score: '很多' })]).q('score')
  expect(q).toMatchObject({ bad: 2, badAs: 'number', answered: 2, body: { kind: 'number', mean: 20, median: 20, min: 10, max: 30 } })
  expect(run([R('fr_1', { day: '下周' }), R('fr_2', { day: '2026-12-01' })]).q('day')).toMatchObject({ bad: 1, answered: 1, body: { first: '2026-12-01', last: '2026-12-01' } })
})
it('勾选题没填和没勾算在一起', () => {
  expect(run([R('fr_1', { ok: true }), R('fr_2', {}), R('fr_3', { ok: false }), R('fr_4', {})]).q('ok')).toMatchObject({ answered: 4, body: { yes: { rows: ['fr_1'], share: 0.25 }, no: { rows: ['fr_4', 'fr_3', 'fr_2'], share: 0.75 } } })
})
it('只算公开问卷提交的,可以切成全部;没有公开提交就直接算全部', () => {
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
  expect(nums([4, 4, 7]).map((b) => [b.from, b.rows.length])).toEqual([['4', 2], ['5', 0], ['6', 0], ['7', 1]])
  expect(nums([1, 500, 90000]).map((b) => b.from)).toEqual(['1', '500', '90000'])
  const many = Array.from({ length: 100 }, (_, i) => i + 1), bars = nums(many)
  expect(bars[0]).toMatchObject({ from: '0', to: '19' })
  expect(bars.reduce((a, b) => a + b.rows.length, 0)).toBe(100)
  for (const ns of [Array.from({ length: 40 }, (_, i) => i * 0.1 - 2), Array.from({ length: 20 }, (_, i) => (i - 10) * 1e307)]) {
    const b = nums(ns)
    expect(b.length).toBeLessThanOrEqual(NUMBER_MAX)
    expect(b.reduce((a, x) => a + x.rows.length, 0)).toBe(ns.length)
  }
})
const NUMBER_MAX = 12
it('日期分布:一个月内按天,长了按月,再长按年', () => {
  expect(days(['2026-12-30', '2027-01-01'])).toEqual({ unit: 'day', bars: [['2026-12-30', ['r0']], ['2026-12-31', []], ['2027-01-01', ['r1']]].map(([k, rows]) => ({ from: k, to: k, rows })) })
  expect(days(['2026-11-01', '2027-01-31'])).toMatchObject({ unit: 'month', bars: [{ from: '2026-11' }, { from: '2026-12', rows: [] }, { from: '2027-01' }] })
  expect(days(['1990-01-01', '2026-01-01'])).toMatchObject({ unit: 'year', bars: [{ from: '1990' }, { from: '2026' }] })
})
const optionRows = (q: { body: unknown }, value: string) => (q.body as { options: Array<{ value: string; rows: string[] }> }).options.find((o) => o.value === value)?.rows
it('每条横条记着算进它的是哪几行', () => {
  // 只差大小写的旧值单独一条,两条的行不混
  const old = run([R('fr_1', { freq: 'Yes' }), R('fr_2', { freq: 'yes' }), R('fr_3', { freq: 'Yes' })], undefined, 'forms', [C('freq', 'select', { options: ['Yes'] }), ...columns.slice(1)]).q('freq')
  expect([optionRows(old, 'Yes'), optionRows(old, 'yes')]).toEqual([['fr_3', 'fr_1'], ['fr_2']])
  // 有条件的勾选题:没显示过这道题的行不在「没勾」里
  const ok = run([R('fr_1', { freq: '偶尔', ok: true }), R('fr_2', { freq: '偶尔' }), R('fr_3', { freq: '经常' })], { when: { ok: { col: 'freq', in: ['偶尔'] } } }).q('ok')
  expect(ok).toMatchObject({ seen: 2, base: 2, body: { yes: { rows: ['fr_1'] }, no: { rows: ['fr_2'] } } })
  // 只算公开提交的:其他行选了同一项也不在里面
  const rows = [R('fr_1', { from: ['朋友'], score: 3, day: '2026-12-01' }), R('r1', { from: ['朋友'], score: 3, day: '2026-12-01' })]
  const forms = run(rows)
  expect(optionRows(forms.q('from'), '朋友')).toEqual(['fr_1'])
  for (const id of ['score', 'day']) expect(forms.q(id).body).toMatchObject({ bars: [{ rows: ['fr_1'] }] })
  expect(optionRows(run(rows, {}, 'all').q('from'), '朋友')).toEqual(['r1', 'fr_1'])
})
it('行来自笔记的表全部都算,编号像不像公开提交都一样', () => {
  const r = formResults(columns, view(), [R('fr_/a.md', { ok: true }), R('b.md', {})], 'forms', true)
  expect(r).toMatchObject({ source: 'all', total: 2, received: 0 })
})
it('空白的成员不算填了,重复的只算一次', () => {
  const r = run([R('fr_1', { from: [' '] }), R('fr_2', { from: ['朋友', ' ', '朋友'] }), R('fr_3', { from: [' 朋友'] })]), q = r.q('from')
  expect(q).toMatchObject({ answered: 2, bad: 0 })
  expect(counts(q)).toEqual([['朋友', 1, 50], ['搜索', 0, 0], ['其他', 0, 0], [' 朋友', 1, 50]])
})
it('分段的边界和写出来的小数是同一个数', () => {
  const by = Object.fromEntries(nums(['0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1', '1.1', '1.2'].map(Number)).map((b) => [`${b.from}–${b.to}`, b.rows]))
  expect(by).toEqual({ '0–0.2': ['r0', 'r1'], '0.2–0.4': ['r2', 'r3'], '0.4–0.6': ['r4', 'r5'], '0.6–0.8': ['r6', 'r7'], '0.8–1': ['r8', 'r9'], '1–1.2': ['r10', 'r11'], '1.2–1.4': ['r12'] })
})
it('很大的数:段不重叠,平均数和中位数不溢出', () => {
  const big = nums(Array.from({ length: 13 }, (_, i) => 1e15 + i))
  expect(big.flatMap((b) => b.rows)).toHaveLength(13)
  expect(new Set(big.map((b) => b.from)).size).toBe(big.length)
  for (const b of big) expect(Number(b.to) - Number(b.from) + 1).toBe(2)
  expect(run([R('fr_1', { score: 1e308 }), R('fr_2', { score: 1e308 })]).q('score').body).toMatchObject({ mean: 1e308, median: 1e308 })
  expect(Number.isFinite((run([-1e16, 1, 1e16].map((score, i) => R(`fr_${i}`, { score }))).q('score').body as { mean: number }).mean)).toBe(true)
  // 相邻的双精度数:分不出边界,合成一段
  const close = Array.from({ length: 13 }, (_, i) => 1e16 + i * 2)
  expect(nums(close)).toEqual([{ from: String(1e16), to: String(1e16 + 24), rows: close.map((_, i) => `r${i}`) }])
})
it('不存在的日期算读不出;最近一份跳过读不出的时间', () => {
  expect(run([R('fr_1', { day: '2026-02-29' }), R('fr_2', { day: '2026-02-28' })]).q('day')).toMatchObject({ bad: 1, badAs: 'date', answered: 1, body: { first: '2026-02-28', last: '2026-02-28' } })
  const at = (...ts: string[]) => run(ts.map((t, i) => R(`fr_${i}`, { at: t }))).latest
  expect(at('不知道', '2026-12-20T08:00', '2026-13-40T99:99')).toBe('2026-12-20T08:00')
  expect(at('不知道', '2026-02-29')).toBeUndefined()
})
