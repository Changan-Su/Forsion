import { describe, expect, it } from 'vitest'
import { addOptions, mergeOption, moveOption, optionUsage, removeOption, renameOption } from './options'
import { groupValueKey } from './groupRows'
import type { DbFile } from './schema'

const db = (): DbFile => ({
  version: 2, name: 't',
  columns: [{ id: 's', name: 'S', type: 'select', options: ['x', 'y', 'z'], optionColors: { x: 'red' }, optionLabels: { x: 'X 名' } }, { id: 'm', name: 'M', type: 'multiselect', options: ['x', 'y'] }],
  rows: [{ id: '1', cells: { s: 'x', m: ['x', 'y'] } }, { id: '2', cells: { s: 'y', m: ['y'] } }, { id: '3', cells: {} }, { id: '4', cells: { s: '野值' } }],
  views: [
    { id: 'k', name: 'K', type: 'kanban', groupBy: 's', groupOrder: [groupValueKey('y'), groupValueKey('x')], groupHidden: [groupValueKey('x')], filters: [{ colId: 's', op: 'is', value: 'x' }, { colId: 'm', op: 'has', value: 'x' }] },
    { id: 'f', name: 'F', type: 'form', form: { defaults: { s: 'x', m: ['x'] } } },
  ],
})
const col = (d: DbFile, id = 's') => d.columns.find((c) => c.id === id)!

describe('选项', () => {
  it('改名:格子、颜色、筛选、分组、问卷默认值跟着改,别的列不动', () => {
    const d = renameOption(db(), 's', 'x', ' 新 ')
    expect(col(d)).toMatchObject({ options: ['新', 'y', 'z'], optionColors: { 新: 'red' } })
    expect(col(d).optionLabels).toBeUndefined()
    expect(d.rows.map((r) => r.cells.s)).toEqual(['新', 'y', undefined, '野值'])
    expect(d.rows[0].cells.m).toEqual(['x', 'y'])
    expect(d.views![0]).toMatchObject({ groupOrder: [groupValueKey('y'), groupValueKey('新')], groupHidden: [groupValueKey('新')], filters: [{ value: '新' }, { value: 'x' }] })
    expect(d.views![1].form!.defaults).toEqual({ s: '新', m: ['x'] })
  })
  it('改成已有的名字 = 合并,多选里不会出现两个一样的', () => {
    const d = mergeOption(db(), 'm', 'x', 'y')
    expect(col(d, 'm').options).toEqual(['y'])
    expect(d.rows[0].cells.m).toEqual(['y'])
    expect(renameOption(db(), 's', 'x', 'y').rows.map((r) => r.cells.s)).toEqual(['y', 'y', undefined, '野值'])
    expect(mergeOption(db(), 's', 'x', '没有的')).toEqual(db())
  })
  it('合并时颜色、分组的位置和隐藏都用已有的那项', () => {
    const d = mergeOption(db(), 's', 'x', 'y')
    expect(col(d).optionColors).toBeUndefined()
    expect(d.views![0]).toMatchObject({ groupOrder: [groupValueKey('y')], groupHidden: [] })
  })
  it('这一项已经被别处改掉、列已经不是选择题:不动', () => {
    const d = db(), text = { ...d, columns: d.columns.map((c) => ({ ...c, type: 'text' })) }
    expect(renameOption(d, 's', '早就没有的', '新')).toBe(d)
    expect(renameOption(text, 's', 'x', '新')).toBe(text)
  })
  it('不在列表里的值也能改名,改完进列表', () => {
    const d = renameOption(db(), 's', '野值', '正式')
    expect(col(d).options).toEqual(['x', 'y', 'z', '正式'])
    expect(d.rows[3].cells.s).toBe('正式')
  })
  it('删除只动列表,格子里的字留着', () => {
    const d = removeOption(db(), 's', 'x')
    expect(col(d)).toEqual({ id: 's', name: 'S', type: 'select', options: ['y', 'z'] })
    expect(d.rows[0].cells.s).toBe('x')
    expect(d.views![1].form!.defaults).toEqual({ m: ['x'] })
    expect(removeOption(db(), 'm', 'x').views![1].form!.defaults).toEqual({ s: 'x' })
  })
  it('排序、加一批、数用了几格', () => {
    expect(col(moveOption(db(), 's', 'z', 'x', false)).options).toEqual(['z', 'x', 'y'])
    expect(col(moveOption(db(), 's', 'x', 'z', true)).options).toEqual(['y', 'z', 'x'])
    expect(col(addOptions(db(), 's', ['y', ' a ', '', 'a', 'b'])).options).toEqual(['x', 'y', 'z', 'a', 'b'])
    expect([...optionUsage(db(), 'm')]).toEqual([['x', 1], ['y', 2]])
  })
  it('没变化就是同一个引用,不多存一次', () => {
    const d = db()
    for (const next of [renameOption(d, 's', 'x', 'x'), renameOption(d, 's', 'x', ' '), removeOption(d, 's', '没有'), moveOption(d, 's', 'x', 'y', false), addOptions(d, 's', ['x'])]) expect(next).toBe(d)
  })
})
