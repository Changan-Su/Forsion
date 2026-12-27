import { describe, expect, it } from 'vitest'
import { applyAnswerEdits, editText, optionNow } from './formEdits'
import { mergeResponses } from './formView'
import { removeOption, renameOption } from './options'
import type { CellValue, DbFile } from './schema'

const NAMES = { time: '提交时间', submitter: '提交人' }
const table = (): DbFile => ({
  version: 2, name: '反馈',
  columns: [
    { id: 'name', name: '姓名', type: 'text' }, { id: 'from', name: '来源', type: 'select', options: ['朋友', '网上', '其他'] },
    { id: 'feat', name: '功能', type: 'multiselect', options: ['笔记', '日历', '画布'] }, { id: 'age', name: '年龄', type: 'number' }, { id: 'ok', name: '同意', type: 'checkbox' },
  ],
  rows: [{ id: 'mine', cells: { name: '主人的行' } }],
  views: [{ id: 'f', name: '问卷', type: 'form', form: { fields: ['name', 'from', 'feat', 'age', 'ok'], fills: {}, when: {} } }],
})
const col = (d: DbFile, id: string) => d.columns.find((c) => c.id === id)!
/** 把一份答案并进表,回那一行。 */
const merge = (d: DbFile, cells: Record<string, CellValue>): DbFile =>
  mergeResponses(d, [{ id: 'a', token: 't', viewId: 'f', seq: 1, cells, submittedAt: '2026-12-27T00:00:00Z' }], NAMES)
const row = (d: DbFile) => d.rows.find((r) => r.id === 'fr_a')?.cells

describe('选项现在叫什么', () => {
  it('和并表时换名字的口径一样:改名、改两次、并成一项、旧名字又加回来、删掉', () => {
    const once = renameOption(table(), 'from', '朋友', '熟人')
    const cases = [
      table(), once, renameOption(once, 'from', '熟人', '亲友'), renameOption(table(), 'feat', '笔记', '日历'), removeOption(table(), 'from', '朋友'),
      { ...once, columns: once.columns.map((c) => (c.id === 'from' ? { ...c, options: [...c.options!, '朋友'] } : c)) },
    ]
    for (const d of cases) {
      const cells = { name: '朋友', from: '朋友', feat: ['笔记', '日历'] }
      const { name, from, feat } = row(merge(d, cells))!
      expect({ name: optionNow(col(d, 'name'), cells.name), from: optionNow(col(d, 'from'), cells.from), feat: optionNow(col(d, 'feat'), cells.feat) }).toEqual({ name, from, feat })
    }
    expect(optionNow(col(cases[2], 'from'), '朋友')).toBe('亲友')
  })
})

describe('把改过的答案写回那一行', () => {
  const was = { name: '甲', from: '朋友', feat: ['笔记'], age: 3, ok: true }
  const start = (): DbFile => merge(table(), was)
  const own = (d: DbFile, cells: Record<string, CellValue>): DbFile => ({ ...d, rows: d.rows.map((r) => (r.id === 'fr_a' ? { ...r, cells: { ...r.cells, ...cells } } : r)) })
  const apply = (d: DbFile, now: Record<string, CellValue>, w: Record<string, CellValue> = was) => applyAnswerEdits(d, [{ id: 'a', was: w, now }])
  /** 只看问卷里的那几格。 */
  const cells = (d: DbFile) => { const { form_time: _t, ...rest } = row(d)!; return rest }

  it('只改这一行,没变的格子不碰;改成空的清空', () => {
    const now = { name: '乙', from: '其他', feat: ['日历', '画布'], age: 0 }
    const { db, done } = apply(start(), now)
    expect(cells(db)).toEqual(now)
    expect(done).toEqual([{ id: 'a', cells: now, kept: 0 }])
    expect(db.rows).toHaveLength(2)
    expect(db.rows[0]).toEqual({ id: 'mine', cells: { name: '主人的行' } })
    const again = apply(db, now, now)
    expect(again.db).toBe(db)
  })
  it('主人改过的格子不动、记进 kept,别的照改;记下的内容里那一格还是旧值', () => {
    const { db, done } = apply(own(start(), { name: '主人改的' }), { ...was, name: '乙', age: 4 })
    expect(cells(db)).toEqual({ ...was, name: '主人改的', age: 4 })
    expect(done).toEqual([{ id: 'a', cells: { ...was, age: 4 }, kept: 1 }])
    // 主人清空的也是改过;他没改的题,主人改过也不算
    expect(apply(own(start(), { name: '' }), { ...was, name: '乙' }).done[0].kept).toBe(1)
    expect(apply(own(start(), { name: '主人改的' }), { ...was, age: 4 }).done[0].kept).toBe(0)
    // 主人刚好写成一样的,不算这份答案写进去的,下次还是不动
    expect(apply(own(start(), { name: '乙' }), { ...was, name: '乙' }).done[0]).toEqual({ id: 'a', cells: was, kept: 0 })
  })
  it('原来空着的:表里还空着就写,主人填过就不动', () => {
    const d = merge(table(), { name: '甲' })
    expect(cells(apply(own(d, { ok: false }), { name: '甲', ok: true, age: 1 }, { name: '甲' }).db)).toEqual({ name: '甲', ok: true, age: 1 })
    expect(cells(apply(own(d, { age: 9 }), { name: '甲', age: 1 }, { name: '甲' }).db).age).toBe(9)
  })
  it('选项改过名不算主人改过;主人换成别的选项算', () => {
    const d = renameOption(renameOption(start(), 'from', '朋友', '熟人'), 'feat', '笔记', '随手记')
    expect(cells(d)).toMatchObject({ from: '熟人', feat: ['随手记'] })
    expect(cells(apply(d, { ...was, from: '其他', feat: ['笔记', '日历'] }).db)).toMatchObject({ from: '其他', feat: ['随手记', '日历'] })
    expect(apply(d, { ...was, from: '熟人' }).db).toBe(d) // 旧名新名是同一个选项,没有改
    expect(apply(own(d, { from: '网上' }), { ...was, from: '其他' }).done[0].kept).toBe(1)
  })
  it('列删了、列换过类型放不下、选项删了、成了提交人列:不写', () => {
    const d = start(), now = { ...was, name: '乙', from: '其他' }
    expect(cells(apply({ ...d, columns: d.columns.filter((c) => c.id !== 'name') }, now).db)).toMatchObject({ name: '甲', from: '其他' })
    const typed = (type: string): DbFile => ({ ...d, columns: d.columns.map((c) => (c.id === 'name' ? { ...c, type } : c)) })
    for (const type of ['number', 'formula', 'person']) expect(cells(apply(typed(type), now).db)).toMatchObject({ name: '甲', from: '其他' })
    expect(cells(apply(removeOption(d, 'from', '其他'), now).db)).toMatchObject({ name: '乙', from: '朋友' })
    const user = { ...d, views: [{ ...d.views![0], form: { ...d.views![0].form, submitterCol: 'name' } }] }
    expect(cells(apply(user, now).db)).toMatchObject({ name: '甲', from: '其他' })
  })
  it('行被删了不加回来,结果里没有这一份;修改时间只在行真的变了时写', () => {
    const gone = { ...start(), rows: [] }
    expect(apply(gone, { name: '乙' })).toEqual({ db: gone, done: [] })
    const stamp = () => ({ up: 'now' })
    expect(row(applyAnswerEdits(start(), [{ id: 'a', was, now: { ...was, name: '乙' } }], { stamp }).db)!.up).toBe('now')
    expect(row(applyAnswerEdits(own(start(), { name: '主人改的' }), [{ id: 'a', was, now: { ...was, name: '乙' } }], { stamp }).db)!.up).toBeUndefined()
  })
  it('写回原文:只动那几格,不认识的字段都在', () => {
    const before = start(), { db } = apply(before, { name: '乙', from: '朋友', feat: ['笔记'], ok: true })
    const raw = { ...before, future: 1, rows: before.rows.map((r) => ({ ...r, futureRow: 2 })) }
    const out = JSON.parse(editText(JSON.stringify(raw), before, db))
    expect(out).toEqual({ ...raw, rows: [raw.rows[0], { ...raw.rows[1], cells: row(db) }] })
    expect(row(db)).not.toHaveProperty('age')
    expect(editText('原文', before, before)).toBe('原文')
  })
})
