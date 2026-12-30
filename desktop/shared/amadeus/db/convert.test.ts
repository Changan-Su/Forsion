import { describe, expect, it } from 'vitest'
import { convertColumn, leftover, needsLook, previewConvert, splitLabels, type ConvertTarget } from './convert'
import { coerceForDisplay } from './coerce'
import type { CellValue, DbFile } from './schema'

const T = (type: string, base = type): ConvertTarget => ({ type, base } as ConvertTarget)
const db = (type: string, values: Array<CellValue | undefined>, options?: string[]): DbFile => ({
  version: 2, name: 't', columns: [{ id: 'c', name: 'C', type, ...(options ? { options } : {}) }],
  rows: values.map((v, i) => ({ id: `${i}`, cells: (v === undefined ? {} : { c: v }) as Record<string, CellValue> })),
})
const look = (d: DbFile, to: ConvertTarget, opts = {}) => previewConvert(d.rows, d.columns[0], to, opts)
const values = (d: DbFile) => d.rows.map((r) => r.cells.c)

describe('换列类型', () => {
  it('文本 → 数字:数得出几格能换、几格只换一部分、几格换不了;格子不动', () => {
    const d = db('text', ['12', ' 3.5 ', '30 分钟', 'abc', '', undefined]), p = look(d, T('number'))
    expect([p.filled, p.part, p.none]).toEqual([4, 1, 1])
    expect(p.affected.map((c) => [c.from, c.to, c.fit])).toEqual([['30 分钟', 30, 'part'], ['abc', null, 'none']])
    expect(p.sample[0].from).toBe('30 分钟')
    expect(needsLook(p)).toBe(true)
    const n = convertColumn(d, 'c', T('number'))
    expect(n.rows).toBe(d.rows)
    expect(convertColumn(n, 'c', T('text'))).toEqual(d)
  })
  it('文本 → 单选:已有的值按出现先后变成选项,原来的选项在前面', () => {
    const d = convertColumn(db('text', ['乙', '甲', '乙'], ['旧']), 'c', T('select'))
    expect(d.columns[0].options).toEqual(['旧', '乙', '甲'])
    expect(needsLook(look(db('text', ['乙', '甲']), T('select')))).toBe(false)
    expect(needsLook(look(db('text', Array.from({ length: 51 }, (_, i) => `s${i}`)), T('select')))).toBe(true)
  })
  it('文本 → 多选:拆开才改格子,不拆只加选项', () => {
    const d = db('text', ['甲、乙', '乙,丙，甲', '、，'])
    expect(convertColumn(d, 'c', T('multiselect')).rows).toBe(d.rows)
    const s = convertColumn(d, 'c', T('multiselect'), { split: true })
    expect(values(s)).toEqual([['甲', '乙'], ['乙', '丙', '甲'], '、，'])
    expect(look(d, T('multiselect'), { split: true }).none).toBe(1)
    expect(s.columns[0].options).toEqual(['甲', '乙', '丙'])
    expect(splitLabels(' a , ,a、b，c d')).toEqual(['a', 'b', 'c d'])
  })
  it('多选 → 单选:选了多项的算受影响,换回来一项不少', () => {
    const d = db('multiselect', [['a', 'b'], ['a'], []], ['a', 'b']), p = look(d, T('select'))
    expect([p.filled, p.part, p.none]).toEqual([2, 1, 0])
    expect(convertColumn(convertColumn(d, 'c', T('select')), 'c', T('multiselect'))).toEqual(d)
  })
  it('数字 → 单选写成文字,换回数字还是原来的数', () => {
    const s = convertColumn(db('number', [3, 4.5]), 'c', T('select'))
    expect(values(s)).toEqual(['3', '4.5'])
    expect(values(s).map((v) => coerceForDisplay(v, 'number'))).toEqual([3, 4.5])
  })
  it('日期、勾选:换不了的都数得出来', () => {
    expect(look(db('text', ['2026-01-02', '明天']), T('date')).none).toBe(1)
    expect(look(db('text', ['2026-01-02', '明天']), T('calendarDate', 'text')).none).toBe(1)
    expect(look(db('select', ['a']), T('checkbox')).none).toBe(1)
    expect(look(db('checkbox', [true, false]), T('text')).filled).toBe(1)
  })
  it('换不了的格子能拿到原文', () => {
    expect(leftover('abc', T('number'))).toBe('abc')
    expect(leftover('30 分钟', T('number'))).toBeNull()
    expect(leftover(['a', 'b'], T('number'))).toBe('a, b')
    expect(leftover(undefined, T('number'))).toBeNull()
    expect(leftover('x', T('text'))).toBeNull()
  })
})
