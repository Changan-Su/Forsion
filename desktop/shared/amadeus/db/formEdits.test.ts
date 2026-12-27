import { describe, expect, it } from 'vitest'
import { applyAnswerEdits, editAnswers, editText, same, writtenCells } from './formEdits'
import { mergeResponses, nowNamed, publicForm } from './formView'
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
/** 把一份答案并进表,回整张表。 */
const merge = (d: DbFile, cells: Record<string, CellValue>): DbFile =>
  mergeResponses(d, [{ id: 'a', token: 't', viewId: 'f', seq: 1, cells, submittedAt: '2026-12-27T00:00:00Z' }], NAMES)
const row = (d: DbFile) => d.rows.find((r) => r.id === 'fr_a')?.cells

describe('比对和校验', () => {
  it('多选只是先后不同算没改,原来的顺序留着,删掉的选项也不挡', () => {
    expect([same(['a', 'b'], ['b', 'a']), same(['a', 'b'], ['a']), same(['a', 'a', 'b'], ['a', 'b', 'b'])]).toEqual([true, false, false])
    const q = { id: 'feat', label: '', type: 'multiselect' as const, options: ['笔记', '日历'] }
    expect(editAnswers([], [q], { feat: ['笔记', '日历'] }, { feat: ['日历', '笔记'] })).toEqual({ ok: true, cells: { feat: ['笔记', '日历'] } })
  })
  it('新出现的题原值放不下:选填的清掉,必填的报必填;选项删掉的仍报选项', () => {
    const on = { id: 'from', label: '', type: 'select' as const, options: ['朋友', '网上'] }, when = { id: 'from', in: ['网上'] }
    const go = (q: object, old: CellValue) => editAnswers([], [on, { id: 'x', label: '', type: 'number', when, ...q } as never], { from: '朋友', x: old }, { from: '网上' })
    expect(go({}, '十岁')).toEqual({ ok: true, cells: { from: '网上' } })
    expect(go({ required: true }, '十岁')).toEqual({ ok: false, problems: { x: 'required' } })
    expect(go({ required: true }, 10)).toEqual({ ok: true, cells: { from: '网上', x: 10 } })
    expect(go({ type: 'select', options: ['甲'] }, '乙')).toEqual({ ok: false, problems: { x: 'option' } })
  })
})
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
      expect({ name: nowNamed(col(d, 'name'), cells.name), from: nowNamed(col(d, 'from'), cells.from), feat: nowNamed(col(d, 'feat'), cells.feat) }).toEqual({ name, from, feat })
    }
    expect(nowNamed(col(cases[2], 'from'), '朋友')).toBe('亲友')
    const odd = [['笔记']] as unknown as CellValue // 不是文字的原样留给校验去拒
    expect(nowNamed(col(cases[3], 'feat'), odd)).toBe(odd)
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
  it('只和按现在的名字换算过的旧值比:主人把格子写回旧名字算他改过', () => {
    const d = own(renameOption(start(), 'from', '朋友', '熟人'), { from: '朋友' })
    expect(apply(d, { ...was, from: '其他' }).done[0]).toEqual({ id: 'a', cells: was, kept: 1 })
  })
  it('同一个行编号出现两次:这一份不写,改别的行时那两行原样', () => {
    const two = mergeResponses(start(), [{ id: 'b', token: 't', viewId: 'f', seq: 2, cells: { name: '丙' }, submittedAt: '2026-12-27T00:00:00Z' }], NAMES)
    const d = { ...two, rows: [...two.rows, { id: 'fr_a', cells: { name: '另一行', age: 7 } }] }
    const { db, done } = applyAnswerEdits(d, [{ id: 'a', was, now: { ...was, name: '乙' } }, { id: 'b', was: { name: '丙' }, now: { name: '丁' } }])
    expect(done.map((x) => x.id)).toEqual(['b'])
    const out = JSON.parse(editText(JSON.stringify(d), d, db))
    expect(out.rows.map((r: { cells: { name: string } }) => r.cells.name)).toEqual(['主人的行', '甲', '丁', '另一行'])
    expect([out.rows[1], out.rows[3]]).toEqual([d.rows[1], d.rows[3]])
  })
  it('刚建的行实际写进去的:选项是新名字,没有的列不在里面', () => {
    const d = renameOption(table(), 'from', '朋友', '熟人')
    expect(writtenCells(merge(d, { ...was, 没有这列: 1 }), 'a', { ...was, 没有这列: 1 })).toEqual({ ...was, from: '熟人' })
    expect(writtenCells(d, 'a', was)).toBeNull()
  })
  it('列删了、列换过类型放不下、选项删了、成了提交人列:不写;换了类型、选项删了的计入 kept', () => {
    const d = start(), now = { ...was, name: '乙', from: '其他' }
    expect(cells(apply({ ...d, columns: d.columns.filter((c) => c.id !== 'name') }, now).db)).toMatchObject({ name: '甲', from: '其他' })
    const typed = (type: string): DbFile => ({ ...d, columns: d.columns.map((c) => (c.id === 'name' ? { ...c, type } : c)) })
    for (const type of ['number', 'formula', 'person']) {
      const out = apply(typed(type), now)
      expect(cells(out.db)).toMatchObject({ name: '甲', from: '其他' })
      expect(out.done[0].kept).toBe(1)
    }
    const less = apply(removeOption(d, 'from', '其他'), now)
    expect(cells(less.db)).toMatchObject({ name: '乙', from: '朋友' })
    expect(less.done[0].kept).toBe(1)
    const user = { ...d, views: [{ ...d.views![0], form: { ...d.views![0].form, submitterCol: 'name' } }] }
    expect(cells(apply(user, now).db)).toMatchObject({ name: '甲', from: '其他' })
    expect(apply(user, now).done[0].kept).toBe(0)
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

describe('只交改过的题,套到存着的那份上', () => {
  const stored: Record<string, CellValue> = { name: '甲', from: '朋友', feat: ['笔记'], age: 3, note: '说明' }
  /** name、from、feat、age 四道题;feat 选「画布」要填 note。 */
  const base = (): DbFile => {
    const t = table()
    return { ...t, columns: [...t.columns, { id: 'note', name: '补充', type: 'text' }], views: [{ id: 'f', name: '问卷', type: 'form', form: { fields: ['name', 'from', 'feat', 'age'], fills: { feat: { 画布: { col: 'note' } } } } }] }
  }
  const form = (d: DbFile, patch: object): DbFile => ({ ...d, views: [{ ...d.views![0], form: { ...d.views![0].form, ...patch } }] })
  const edit = (d: DbFile, changes: Record<string, unknown>, from = stored) => editAnswers(d.columns, publicForm(d, d.views![0]).questions, from, changes)
  const kept = { ...stored, name: '乙' }

  it('主人换题型、删选项、拿走题目以后,他只改别的题,原值都在', () => {
    const typed = { ...base(), columns: base().columns.map((c) => (c.id === 'age' ? { ...c, type: 'date' } : c)) }
    for (const d of [base(), typed, removeOption(base(), 'from', '朋友'), form(base(), { fields: ['name'] })]) expect(edit(d, { name: '乙' })).toEqual({ ok: true, cells: kept })
  })
  it('主人后来加的条件让题藏起来:原值照留;他自己换了选项,后面的题照清', () => {
    const d = form(base(), { when: { feat: { col: 'from', in: ['网上'] }, age: { col: 'from', in: ['朋友'] } } })
    expect(edit(d, { name: '乙' })).toEqual({ ok: true, cells: kept })
    const { age: _a, ...rest } = stored
    expect(edit(d, { from: '其他' })).toEqual({ ok: true, cells: { ...rest, from: '其他' } }) // feat 本来就看不见
  })
  it('补充跟着选项走:取消选中就清掉,新选中的必填才拦', () => {
    const on = { ...stored, feat: ['画布'] }
    expect(edit(base(), { feat: ['笔记'] }, on)).toEqual({ ok: true, cells: { name: '甲', from: '朋友', feat: ['笔记'], age: 3 } })
    expect(edit(base(), { note: '改了' }, on)).toEqual({ ok: true, cells: { ...on, note: '改了' } })
    expect(edit(base(), { feat: ['画布'] }, { name: '甲' })).toEqual({ ok: false, problems: { note: 'required' } })
  })
  it('校验只管改过的和新出现的题', () => {
    const d = form(base(), { required: ['name', 'age'], when: { age: { col: 'from', in: ['网上'] } } })
    expect(edit(d, { feat: ['日历'] }, { from: '朋友' })).toEqual({ ok: true, cells: { from: '朋友', feat: ['日历'] } }) // name 必填、空着,这次没碰
    expect(edit(d, { from: '网上' }, { from: '朋友' })).toEqual({ ok: false, problems: { age: 'required' } })
    expect(edit(d, { name: null })).toEqual({ ok: false, problems: { name: 'required' } })
    expect(edit(d, { from: '没有的' })).toEqual({ ok: false, problems: { from: 'option' } })
    expect(edit(d, { feat: null, 不认识: 1 }, { name: '甲', feat: ['笔记'] })).toEqual({ ok: true, cells: { name: '甲' } })
  })
  it('改成一样的不算改;选项改过名时旧名字新名字是同一个', () => {
    const d = renameOption(base(), 'from', '朋友', '熟人')
    expect(edit(d, { from: '熟人', name: ' 甲 ' })).toEqual({ ok: true, cells: stored })
    expect(edit(d, { from: '朋友' })).toEqual({ ok: true, cells: stored })
    expect(edit(d, { from: '其他' })).toEqual({ ok: true, cells: { ...stored, from: '其他' } })
  })
})
