import { describe, expect, it } from 'vitest'
import { copyColumn, insertColumn, keepQuestionLabels, renameColumnId } from './columnOps'
import { formLabel, publicForm } from './formView'
import { orderColumns } from './viewCols'
import type { DbFile } from './schema'

const db = (over: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: 'T',
  columns: [{ id: 'a', name: '标题', type: 'text' }, { id: 'b', name: '标签', type: 'multiselect', options: ['红'], width: 200 }, { id: 'c', name: '数', type: 'number' }],
  rows: [{ id: 'r1', cells: { a: '一', b: ['红'] } }, { id: 'r2', cells: { a: '二' } }],
  views: [{ id: 'v', name: '表', type: 'table' }], ...over,
} as DbFile)
const fresh = { id: 'n', name: '新', type: 'text' }
const ids = (d: DbFile): string => d.columns.map((c) => c.id).join('')

describe('插入列', () => {
  it('左边、右边;标题列左边插不进去;锚点没了放最后', () => {
    expect(ids(insertColumn(db(), 'v', fresh, 'b', 'left'))).toBe('anbc')
    expect(ids(insertColumn(db(), 'v', fresh, 'b', 'right'))).toBe('abnc')
    expect(ids(insertColumn(db(), 'v', fresh, 'a', 'left'))).toBe('anbc')
    expect(ids(insertColumn(db(), 'v', fresh, '没了', 'left'))).toBe('abcn')
  })
  it('视图自己排了列序:新列挨着看到的那一列,别的视图不动', () => {
    const d = db({ views: [{ id: 'v', name: '表', type: 'table', order: ['a', 'c', 'b'] }, { id: 'w', name: '二', type: 'table', order: ['a', 'c', 'b'] }] } as never)
    const next = insertColumn(d, 'v', fresh, 'c', 'left')
    expect(orderColumns(next.columns, next.views![0].order).map((c) => c.id).join('')).toBe('ancb')
    expect(next.views![1]).toBe(d.views![1])
  })
  it('重放时已经有这一列就不再加', () => {
    const once = insertColumn(db(), 'v', fresh, 'b', 'left')
    expect(insertColumn(once, 'v', fresh, 'b', 'left')).toBe(once)
  })
})

describe('复制列', () => {
  it('配置和格子都抄过来,互不相干;重名往后编号', () => {
    const d = db({ columns: [...db().columns, { id: 'x', name: '标签 副本', type: 'text' }] } as never)
    const next = copyColumn(d, 'v', 'b', 'n', '标签 副本')
    expect(ids(next)).toBe('abncx')
    expect(next.columns[2]).toEqual({ id: 'n', name: '标签 副本 2', type: 'multiselect', options: ['红'], width: 200 })
    expect(next.rows.map((r) => r.cells.n)).toEqual([['红'], undefined])
    expect(next.rows[0].cells.n).not.toBe(next.rows[0].cells.b)
    expect('n' in next.rows[1].cells).toBe(false)
    expect(copyColumn(d, 'v', '没了', 'n', 'x')).toBe(d)
  })
})

describe('改列名保住题目', () => {
  const form = (over: object): DbFile => db({ views: [{ id: 'f', name: '问卷', type: 'form', ...over }] } as never)
  const renamed = (d: DbFile): DbFile => { const k = keepQuestionLabels(d, 'c'); return { ...k, columns: k.columns.map((c) => (c.id === 'c' ? { ...c, name: '改了' } : c)) } }
  it('含这一列、没写过题目的问卷写下原名,发出去的题目一字不变', () => {
    const d = form({}), next = renamed(d)
    expect(next.views![0].form).toEqual({ labels: { c: '数' } })
    expect(publicForm(next, next.views![0])).toEqual(publicForm(d, d.views![0]))
  })
  it('写过题目的、不含这一列的、别的视图都不动', () => {
    const own = form({ form: { labels: { c: '几个？' } } })
    expect(keepQuestionLabels(own, 'c')).toBe(own)
    expect(formLabel(renamed(own).views![0], own.columns[2])).toBe('几个？')
    for (const d of [form({ hidden: ['c'] }), form({ form: { fields: ['a'] } }), db()]) expect(keepQuestionLabels(d, 'c')).toBe(d)
  })
})

describe('笔记视图改属性名', () => {
  it('各视图按编号记着这一列的地方一起换,没有的键不冒出来', () => {
    const views = (id: string): unknown => [{ id: 'v', name: 'V', type: 'table', groupBy: id, order: ['a', id, 'c'], hidden: [id], freezeCol: id, widths: { [id]: 90, c: 50 },
      filters: [{ colId: id, op: 'is', value: 'b' }], sorts: [{ colId: id, dir: 'asc' }], sort: { colId: id, dir: 'asc' } },
    { id: 'f', name: 'F', type: 'form', form: { fields: [id], required: [id], labels: { [id]: '几个?' } } }]
    const next = renameColumnId(db({ views: views('b') } as never), 'b', '新名')
    expect(next.columns.map((c) => c.id)).toEqual(['a', '新名', 'c'])
    expect(next.views).toEqual(views('新名'))
    expect(Object.keys(next.views![1].form!)).toEqual(['fields', 'required', 'labels'])
  })
  it('问卷的填空和条件里记的列名也换', () => {
    const form = (id: string) => ({ fills: { [id]: { 红: { col: 'c' } }, a: { 甲: { col: id } } }, when: { c: { col: id, in: ['红'] }, [id]: { col: 'a', in: ['甲'] } } })
    const at = (id: string) => [{ id: 'f', name: 'F', type: 'form', form: form(id) }]
    expect(renameColumnId(db({ views: at('b') } as never), 'b', '新名').views).toEqual(at('新名'))
  })
  it('原来的没了、新名字已经有了:不动', () => {
    const d = db()
    expect([renameColumnId(d, '没了', 'x'), renameColumnId(d, 'b', 'c')].every((x) => x === d)).toBe(true)
  })
})
