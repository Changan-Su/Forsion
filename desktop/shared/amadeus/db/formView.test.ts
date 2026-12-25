import { describe, expect, it } from 'vitest'
import { parseDb, serializeDb, type DbFile, type DbView } from './schema'
import { checkAnswer, checkAnswers, ensureFormColumns, formFields, keepNewColumnsOut, mergeResponses, pinFields, publicForm, withKeep, type FormResponse } from './formView'
import { viewGuard } from './publishView'
import { isStamped } from '../../../frontend/src/amadeus/blocks/database/propertyTypes'
import { isFillable } from './formView'

const names = { time: '提交时间', submitter: '提交人' }
const base = (form?: DbView['form'], view: Partial<DbView> = {}): DbFile => ({
  version: 4, name: '报名',
  columns: [
    { id: 'name', name: '姓名', type: 'text' }, { id: 'slot', name: '场次', type: 'select', options: ['上午', '下午'] },
    { id: 'n', name: '人数', type: 'number' }, { id: 'note', name: 'SECRET_NOTE', type: 'select', options: ['SECRET_OPTION'] },
    { id: 'link', name: 'SECRET_LINK', type: 'rowlink', refDb: 'SECRET.db' }, { id: 'no', name: '编号', type: 'autonumber' },
  ],
  rows: [{ id: 'r', cells: { name: 'SECRET_ROW' } }],
  views: [{ id: 'f', name: '问卷', type: 'form', hidden: ['note'], form, ...view }, { id: 'all', name: '全部', type: 'table' }],
})
const form = (d: DbFile): DbView => d.views![0]
const answer = (seq: number, over: Partial<FormResponse> = {}): FormResponse => ({ id: `a${seq}`, token: 't', viewId: 'f', seq, cells: { name: `第${seq}份` }, submittedAt: '2026-01-02T03:04:00Z', ...over })

describe('题目清单', () => {
  it('老表单题目不变:列序减去隐藏的,程序写的列不算', () => {
    const d = base()
    expect(formFields(d.columns, form(d)).map((c) => c.id)).toEqual(['name', 'slot', 'n', 'link'])
  })
  it('写过清单以后,新加的列不会自己进来;隐藏列跟着清单走', () => {
    const d = base(), v = pinFields(d.columns, form(d))
    const more = [...d.columns, { id: 'new', name: '新列', type: 'text' as const }]
    expect(formFields(more, v).map((c) => c.id)).toEqual(['name', 'slot', 'n', 'link'])
    expect(v.hidden).toEqual(['note'])
  })
  it('清单被老客户端丢掉:用留下的那份,不按隐藏列推', () => {
    const d = base({ fields: ['name'] }), lost = { ...form(d), form: {} }
    expect(formFields(d.columns, withKeep(lost, { fields: ['name'], labels: { name: '怎么称呼' } })).map((c) => c.id)).toEqual(['name'])
  })
  it('程序写的列两边口径一致', () => {
    for (const t of ['autonumber', 'created', 'updated']) { expect(isFillable(t)).toBe(false); expect(isStamped(t)).toBe(true) }
  })
})

it('公开的问卷:没放进来的列、已有的行、关联列都不出去', () => {
  const d = base({ required: ['name', 'note'], labels: { slot: '想参加哪一场?' }, defaults: { note: 'SECRET_OPTION', slot: '下午', n: 'bad' } })
  const p = publicForm(d, form(d))
  expect(JSON.stringify(p)).not.toMatch(/SECRET/)
  expect(p.questions).toEqual([
    { id: 'name', label: '姓名', type: 'text', required: true },
    { id: 'slot', label: '想参加哪一场?', type: 'select', options: ['上午', '下午'], layout: 'tiles', value: '下午' },
    { id: 'n', label: '人数', type: 'number' },
  ])
})

describe('新加的列', () => {
  it('不自动进任何一张表单,老表单也一样;放进清单的照旧', () => {
    const old = { ...base(), views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'old', name: '老表单', type: 'form' }, { id: 'f', name: '问卷', type: 'form', form: { fields: ['name', 'new2'] } }] } as DbFile
    const next = keepNewColumnsOut(old, { ...old, columns: [...old.columns, { id: 'new1', name: '新', type: 'text' }, { id: 'new2', name: '新题', type: 'text' }] })
    expect(next.views!.map((v) => v.hidden ?? [])).toEqual([[], ['new1', 'new2'], ['new1']])
    expect(keepNewColumnsOut(old, { ...old, name: '改名' }).views).toBe(old.views)
  })
  it('发布问卷的指纹只看题目:补了提交时间列不算变', () => {
    const d = base(), v = pinFields(d.columns, form(d))
    const more = ensureFormColumns({ ...d, views: d.views!.map((x) => (x.id === 'f' ? v : x)) }, 'f', names)
    expect(viewGuard(more, more.views!.find((x) => x.id === 'f')!)).toBe(viewGuard(d, v))
  })
})
describe('答案校验', () => {
  it('类型、选项、长度、网址协议', () => {
    expect(checkAnswer({ type: 'select', options: ['上午'] }, '晚上')).toEqual({ problem: 'option' })
    expect(checkAnswer({ type: 'multiselect', options: ['a', 'b'] }, ['a', 'a'])).toEqual({ value: ['a'] })
    expect(checkAnswer({ type: 'number' }, '3')).toEqual({ problem: 'type' })
    expect(checkAnswer({ type: 'date' }, '2026-02-30')).toEqual({ problem: 'type' })
    expect(checkAnswer({ type: 'date' }, '2026-02-28')).toEqual({ value: '2026-02-28' })
    expect(checkAnswer({ type: 'text' }, 'x'.repeat(5001))).toEqual({ problem: 'long' })
    expect(checkAnswer({ type: 'url' }, 'example.com/a')).toEqual({ value: 'https://example.com/a' })
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc', '不是网址']) expect(checkAnswer({ type: 'url' }, bad)).toEqual({ problem: 'type' })
  })
  it('别的键丢掉;必填没填回题目编号;0 不算没填', () => {
    const d = base({ required: ['name', 'n'] }), q = publicForm(d, form(d)).questions
    expect(checkAnswers(q, { n: 0, note: 'x', __proto__: 1 })).toEqual({ ok: false, problems: { name: 'required' } })
    expect(checkAnswers(q, { name: ' 陈可 ', n: 0, note: 'x' })).toEqual({ ok: true, cells: { name: '陈可', n: 0 } })
  })
})

describe('并入', () => {
  it('每份一行,重放不重复,删掉的行不回来', () => {
    const once = mergeResponses(base(), [answer(2), answer(1)], names)
    expect(once.rows.map((r) => r.id)).toEqual(['r', 'fr_a1', 'fr_a2'])
    expect(once.intake).toEqual({ t: 2 })
    expect(mergeResponses(once, [answer(1), answer(2)], names)).toBe(once)
    const deleted = { ...once, rows: once.rows.slice(0, 1) }
    expect(mergeResponses(deleted, [answer(1), answer(2), answer(3)], names).rows.map((r) => r.id)).toEqual(['r', 'fr_a3'])
    const back = parseDb(serializeDb(once))
    expect(back.ok && back.data.intake).toEqual({ t: 2 })
  })
  it('进度被老客户端丢掉、行还在:按行编号认出来', () => {
    const once = mergeResponses(base(), [answer(1)], names)
    const again = mergeResponses({ ...once, intake: undefined }, [answer(1)], names)
    expect(again.rows).toHaveLength(2)
    expect(again.intake).toEqual({ t: 1 })
  })
  it('补「提交时间」「提交人」,在问卷和公开的视图里藏起来;已有创建时间列就用它', () => {
    const out = mergeResponses(base(), [answer(1, { submitter: '周见' })], names, { hideIn: ['all'] })
    const row = out.rows.at(-1)!
    expect(row.cells.form_user).toBe('周见'); expect(row.cells.form_time).toMatch(/^2026-01-0/)
    expect(out.views![1].hidden).toEqual(['form_time', 'form_user']); expect(form(out).form?.submitterCol).toBe('form_user')
    expect(formFields(out.columns, form(out)).map((c) => c.id)).toEqual(['name', 'slot', 'n', 'link'])
    const has = base(); has.columns.push({ id: 'made', name: '创建', type: 'created' })
    expect(ensureFormColumns(has, 'f', names)).toBe(has)
    expect(mergeResponses(has, [answer(1)], names).rows.at(-1)!.cells.made).toBeTruthy()
  })
  it('列已经删了的答案不写孤儿格', () => {
    const d = base(); d.columns = d.columns.filter((c) => c.id !== 'n')
    expect(mergeResponses(d, [answer(1, { cells: { name: '甲', n: 3 } })], names).rows.at(-1)!.cells).not.toHaveProperty('n')
  })
})
