// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import type { DbFile, DbView } from '@amadeus-shared/db/schema'
import { FILTER_OPS } from '@amadeus-shared/db/viewQuery'
import { componentKey, parseComponentKey } from '@amadeus-shared/componentRef'
import { computeChartSlices } from '@amadeus-shared/dashboardData'
import { setLocaleGlobal } from '../../../i18n'
import { cardViews, conditionsText, draftOf, draftViewOf, planTabs, queryColumns, readDbCardParams, readDraft, sameView, staleCondition, suggestName, type DbCardParams } from './dbCardParams'
import { kindOfIn } from './DatabaseEmbed'
import { calendarStart } from './DbCompact'
import { lineAxis } from './ChartBody'

const db: DbFile = {
  version: 2, name: '账单',
  columns: [{ id: 'c1', name: '项目', type: 'text' }, { id: 'c2', name: '金额', type: 'number' }, { id: 'c3', name: '分类', type: 'select', options: ['餐饮'] }, { id: 'c4', name: '日期', type: 'date' }, { id: 'c5', name: '备注', type: 'text' }],
  rows: [], views: [{ id: 'v1', name: '全部', type: 'table' }, { id: 'f', name: '填', type: 'form' }],
}
const kindOf = kindOfIn(db.columns)
const base: DbCardParams = { v: 1, db: '账单.db', f: [{ c: 'c3', o: 'eq', v: '餐饮' }, { c: 'c4', o: 'gte', v: '2026-12-01' }], s: [{ c: 'c4', d: 'desc' }], sum: 'c2', was: { n: 11, sum: 749 } }
const now = new Date(2026, 11, 26)
beforeAll(() => setLocaleGlobal('zh'))

describe('参数', () => {
  it('认得约定里的每一项,经引用来回一遍不变', () => {
    expect(readDbCardParams(base)).toEqual(base)
    expect(readDbCardParams(parseComponentKey(componentKey('core-database-views', 'table', base)!)?.params)).toEqual(base)
  })
  it('有一项不认得就整份不认,不丢掉那一条条件接着画', () => {
    for (const bad of [null, { ...base, v: 2 }, { ...base, db: '../a.db' }, { ...base, db: '/a.db' }, { ...base, db: 'C:\\a.db' }, { ...base, db: 'a.md' }, { ...base, f: [{ c: 'c3', o: 'eq', v: { x: 1 } }] }, { ...base, f: [{ o: 'eq' }] }, { ...base, f: 'x' }, { ...base, view: 'v1' }, { ...base, extra: 1 }, { ...base, f: [{ c: 'c1', o: 'contains' }] }, { ...base, f: [{ c: 'c1', o: 'contains', v: '' }] }, { ...base, m: 'xor' }, { ...base, as: 'gantt' }, { ...base, was: { n: '1' } }]) expect(readDbCardParams(bad), JSON.stringify(bad)).toBeNull()
  })
  it('每一种列的每一个条件都有写法:要值的带值能过、不带值不过,不要值的不带也能过', () => {
    const unary = ['empty', 'notempty', 'checked', 'unchecked']
    for (const o of new Set(Object.values(FILTER_OPS).flat())) {
      expect(!!readDbCardParams({ v: 1, db: 'a.db', f: [{ c: 'c', o, v: o === 'between' ? ['1', '2'] : 1 }] }), o).toBe(true)
      expect(!!readDbCardParams({ v: 1, db: 'a.db', f: [{ c: 'c', o }] }), o).toBe(unary.includes(o))
    }
  })
  it('标签参数里的 draft 同样收紧', () => {
    expect(readDraft(draftOf(base))).toMatchObject(draftOf(base))
    expect(readDraft({ f: [{ c: 1 }] })).toBeNull()
  })
})

describe('没存的视图', () => {
  it('条件、排序、合计都带上;一条条件时不写 or', () => {
    expect(draftViewOf(base, '名', 'x')).toEqual({ id: 'x', name: '名', type: 'table', filters: [{ colId: 'c3', op: 'eq', value: '餐饮' }, { colId: 'c4', op: 'gte', value: '2026-12-01' }], sorts: [{ colId: 'c4', dir: 'desc' }], sort: { colId: 'c4', dir: 'desc' }, stats: { c2: 'sum' } })
    expect(draftViewOf({ f: [base.f![0]], m: 'or' }, '名').filterMode).toBeUndefined()
    expect(draftViewOf({ as: 'board', by: 'c3' }, '名')).toMatchObject({ type: 'kanban', groupBy: 'c3' })
  })
  it('正好等于存好的视图:条件换个次序也算,排序、样子或条件不同就不算', () => {
    const d = draftViewOf(base, '这次查的')
    const saved: DbView = { ...d, id: 's', name: '存过的', filters: [...d.filters!].reverse(), hidden: ['c5'] } as DbView
    expect(sameView(d, [saved])).toBe(saved)
    expect(sameView(d, [{ ...saved, type: 'kanban' }])).toBeUndefined()
    expect(sameView(d, [{ ...saved, sorts: [{ colId: 'c4', dir: 'asc' }] }])).toBeUndefined()
    expect(sameView(d, [{ ...saved, filters: [d.filters![0]] }])).toBeUndefined()
    expect(sameView(d, [{ ...saved, filterMode: 'or' }])).toBeUndefined()
    expect(sameView(d, [{ ...saved, groupBy: 'c1' }])).toBeUndefined() // 分了组的表格可以把一组藏起来,行数就不是这次查的
  })
  it('按天的折线:没存的视图是折线,不当成同条件的柱状图', () => {
    const d = draftViewOf({ as: 'line', by: 'c4', sum: 'c2' }, '名')
    expect(d).toMatchObject({ type: 'chart', chartKind: 'line', groupBy: 'c4', agg: 'sum', valueCol: 'c2' })
    expect(sameView(d, [{ ...d, id: 'bar', chartKind: 'bar' }])).toBeUndefined()
    expect(sameView(d, [{ ...d, id: 'l' }])?.id).toBe('l')
    const bar = { ...d, chartKind: undefined }
    expect(sameView(bar, [{ ...bar, id: 'donut', chartKind: 'donut' }])).toBeUndefined()
    expect(sameView(bar, [{ ...bar, id: 'b', chartKind: 'bar' }])?.id).toBe('b')
  })
  it('表单出页签,组合视图不出', () => expect(cardViews([...db.views!, { id: 'c', name: '合', type: 'combined' }]).map((v) => v.id)).toEqual(['v1', 'f']))
  it('没存的条件不会认成表单,没指定视图的查询停在表格', () => {
    for (const as of [undefined, 'table', 'chart', 'line', 'calendar', 'board'] as const) expect(sameView(draftViewOf(as ? { as } : {}, '名'), db.views!)?.type).not.toBe('form')
    expect(sameView(draftViewOf({}, '名'), db.views!)?.id).toBe('v1')
    expect(sameView(draftViewOf({}, '名'), [db.views![1]])).toBeUndefined()
  })
  it('问卷不受视图里留着的条件影响:那一列没了也照样画', () => expect(staleCondition({ id: 'f', name: '填', type: 'form', filters: [{ colId: 'gone', op: 'eq', value: 'x' }] }, db, kindOf)).toBeNull())
  it('列没了、或条件不适合这一列:先拦下,不当成没有条件', () => {
    const v = (f: DbView['filters']): DbView => ({ id: 'x', name: 'x', type: 'table', filters: f })
    expect(staleCondition(v([{ colId: 'no', op: 'eq', value: 1 }]), db, kindOf)).toEqual({ kind: 'column' })
    expect(staleCondition(v([{ colId: 'c2', op: 'contains', value: 'a' }]), db, kindOf)).toEqual({ kind: 'condition', name: '金额' })
    expect(staleCondition(draftViewOf(base, 'x'), db, kindOf)).toBeNull()
    expect(staleCondition({ id: 'k', name: 'k', type: 'kanban', groupBy: 'no' }, db, kindOf)).toEqual({ kind: 'column' })
  })
  it('条件的说法、预填的名字、露哪几列', () => {
    const v = draftViewOf(base, 'x')
    expect(conditionsText(v, db, kindOf, now)).toBe('分类是餐饮 · 12 月 1 日起')
    expect(suggestName(v, db, kindOf, '这次查的', now)).toBe('餐饮 · 12 月 1 日起')
    expect(suggestName(v, { ...db, views: [{ id: 'a', name: '餐饮 · 12 月 1 日起', type: 'table' }] }, kindOf, '', now)).toBe('餐饮 · 12 月 1 日起 2')
    expect(suggestName({ ...v, filters: [{ colId: 'c1', op: 'eq', value: 'a|b]' }] }, db, kindOf, '', now)).not.toMatch(/[|\]]/)
    expect(queryColumns(v, db, 'c2', kindOf).map((c) => c.id)).toEqual(['c1', 'c3', 'c4', 'c2'])
  })
})

it('平均值并进「其他」时按条数重算,不把几个平均加起来', () => {
  const rows = ['a', 'b', 'c', 'c'].map((k, i) => ({ id: String(i), cells: { g: k, n: [30, 10, 4, 1][i] } }))
  expect(computeChartSlices(rows, 'g', 'n', 'avg', { max: 2, rest: () => 'rest' })).toEqual([{ key: 'a', value: 30 }, { key: 'rest', value: 5 }])
})

describe('页签排一行', () => {
  const w = [82, 58, 70, 70, 58, 58, 58]
  const used = (p: ReturnType<typeof planTabs>, more: number, acts: number): number => p.shown.reduce((a, i) => a + w[i] + 2, 0) + (p.more ? more : 0) + (p.actsInline && acts ? acts + 16 : 0)
  it('任何宽度都放得进一行,当前格一定露着', () => {
    for (let avail = 200; avail <= 900; avail += 7) for (const active of [0, 3, 6]) for (const acts of [0, 260]) {
      const p = planTabs({ widths: w, more: 30, acts, avail, active })
      expect(used(p, 30, acts), `${avail}/${active}/${acts}`).toBeLessThanOrEqual(avail)
      expect(p.shown).toContain(active)
      expect([...p.shown, ...p.hidden].sort()).toEqual(w.map((_, i) => i))
    }
  })
  it('宽时去处露在外面,窄时收进「⋯」', () => {
    expect(planTabs({ widths: w, more: 30, acts: 260, avail: 700, active: 0 }).actsInline).toBe(true)
    expect(planTabs({ widths: w, more: 30, acts: 260, avail: 420, active: 0 })).toMatchObject({ actsInline: false, more: true })
  })
})

describe('折线日期和两周日历', () => {
  const days = (n: number, y = 2026): string[] => Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, 11, 1 + i)).toISOString().slice(0, 10))
  it('写成月/日,头尾都在,中间隔得一样远', () => {
    const a = lineAxis(days(31), 320)
    expect([a[0].text, a.at(-1)!.text]).toEqual(['12/1', '12/31'])
    const gaps = a.slice(1).map((x, i) => x.i - a[i].i)
    expect(new Set(gaps.slice(0, -1)).size).toBeLessThanOrEqual(1)
    expect(gaps.at(-1)!).toBeGreaterThanOrEqual(gaps[0])
  })
  it('跨年时每年第一个带年份;不是日期的照原样写', () => {
    expect(lineAxis(['2025-12-31', '2026-01-01', '2026-01-02'], 600).map((x) => x.text)).toEqual(['2025/12/31', '2026/1/1', '1/2'])
    expect(lineAxis(['甲', '乙'], 600).map((x) => x.text)).toEqual(['甲', '乙'])
    expect(lineAxis(['2026-12-24T09:00', '2026-12-24T18:00'], 600).map((x) => x.text)).toEqual(['2026-12-24T09:00', '2026-12-24T18:00'])
    expect(lineAxis([], 600)).toEqual([])
    expect(lineAxis(['2026-12-01'], 600)).toEqual([{ i: 0, text: '12/1' }])
  })
  it('缺省露上周和这周;都不在里面就停在最近有内容的那两周', () => {
    const at = (s: string): string => { const d = calendarStart([{ s, e: s }], now); return `${d.getMonth() + 1}/${d.getDate()}` }
    expect(at('2026-12-24')).toBe('12/14')
    expect(at('2026-11-10')).toBe('11/2')
    expect(at('2027-02-03')).toBe('2/1')
  })
})
