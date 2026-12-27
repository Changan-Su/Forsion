// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { editAnswers } from '@amadeus-shared/db/formEdits'
import type { FormQuestion } from '@amadeus-shared/db/formView'
import { changesOf, distinct, editProblems, editQuestions, leftover, ownQuestions, saveProblem, touchedOf } from './ownResponse'

const QS: FormQuestion[] = [
  { id: 'freq', label: '频率', type: 'select', required: true, options: ['偶尔', '经常'] },
  { id: 'why', label: '原因', type: 'text', required: true, when: { id: 'freq', in: ['偶尔'] } },
  { id: 'from', label: '来源', type: 'multiselect', options: ['朋友', '其他'], layout: 'menu', fill: [{ option: '其他', id: 'f1', required: true }] },
  { id: 'n', label: '分数', type: 'number', desc: '1 到 5' },
]
const ids = (list: Array<{ q: FormQuestion }>) => list.map((x) => x.q.id)

it('只读:没出现的题不在,没答的标空,补充跟着选中的选项,删掉的选项照样在', () => {
  const list = ownQuestions(QS, { freq: '经常', from: ['其他', '旧选项'], f1: '活动' })
  expect(ids(list)).toEqual(['freq', 'from', 'n'])
  expect(list[1].q).toMatchObject({ options: ['其他', '旧选项'], layout: 'tiles', fill: [{ id: 'f1' }] })
  expect(list.map((x) => x.empty)).toEqual([false, false, true])
  expect(list[0].q.required).toBeUndefined()
})
it('条件看的选项被删了:答过的追问还在,没答的不显示;条件明确不成立的,答过也不显示', () => {
  expect(ids(ownQuestions(QS, { freq: '从不', why: '忙' }))).toContain('why')
  expect(ids(ownQuestions(QS, { freq: '从不' }))).not.toContain('why')
  expect(ids(ownQuestions(QS, { freq: '经常', why: '忙' }))).not.toContain('why')
})
it('修改:删掉的选项还在选项里;没改、改了又改回来,都不算改过', () => {
  const was = { freq: '从不', n: 5 }, qs = editQuestions(QS, was)
  expect(qs[0].options).toEqual(['偶尔', '经常', '从不'])
  expect(changesOf(qs, was, was)).toEqual({})
  expect(changesOf(qs, was, { ...was, n: '5' })).toEqual({})
  expect(changesOf(qs, was, { ...was, n: '4', from: [] })).toEqual({ n: 4 })
  expect(changesOf(qs, was, { ...was, n: null })).toEqual({ n: null })
})
it('收起来的题不交;动过的草稿里有', () => {
  const was = { freq: '偶尔', why: '忙' }, now = { freq: '经常', why: '很忙' }
  expect(changesOf(QS, was, now)).toEqual({ freq: '经常' })
  expect(touchedOf(QS, was, now)).toEqual({ freq: '经常', why: '很忙' })
})
it('必填只拦改过的和新出现的;改过的题里留着删掉的选项要重新选', () => {
  expect(editProblems(QS, { n: 1 }, { n: 2 })).toEqual({})
  expect(editProblems(QS, { freq: '经常' }, { freq: '偶尔' })).toEqual({ why: 'required' })
  expect(editProblems(QS, { freq: '经常' }, { freq: null })).toEqual({ freq: 'required' })
  expect(editProblems(QS, { from: ['朋友'] }, { from: ['其他'] })).toEqual({ f1: 'required' })
  const was = { from: ['旧选项'] }
  expect(editProblems(QS, was, { ...was, n: 'x' })).toEqual({ n: 'type' })
  expect(editProblems(QS, was, { from: ['旧选项', '朋友'] })).toEqual({ from: 'option' })
})
it('交上去的改动,服务端那套规则得出一样的结果', () => {
  const was = { freq: '偶尔', why: '忙', from: ['其他', '旧选项'], f1: '活动', n: 5 }
  const save = (now: Record<string, unknown>) => {
    const next = { ...was, ...now } as Parameters<typeof changesOf>[2], r = editAnswers([], QS, was, changesOf(editQuestions(QS, was), was, next))
    expect(editProblems(QS, was, next)).toEqual(r.ok ? {} : r.problems)
    return r.ok ? r.cells : r.problems
  }
  expect(save({ n: '4' })).toEqual({ ...was, n: 4 })
  expect(save({ f1: '展会' })).toEqual({ ...was, f1: '展会' })
  expect(save({ n: null, freq: '经常' })).toEqual({ freq: '经常', from: was.from, f1: '活动' })
  expect(save({ from: ['朋友'] })).toEqual({ freq: '偶尔', why: '忙', from: ['朋友'], n: 5 })
  expect(save({ f1: null })).toEqual({ f1: 'required' })
  expect(save({ from: ['其他', '旧选项', '朋友'] })).toEqual({ from: 'option' })
})
it('没存上的内容只列动过的题,没选中的选项后面写的字也在', () => {
  const list = leftover(QS, { freq: '偶尔', from: ['朋友'] }, { why: '忙', f1: '活动' })
  expect(list.map((x) => [x.q.id, x.q.label])).toEqual([['why', '原因'], ['f1', '来源 · 其他']])
})
it('错误码:先认 code,没有再看状态码', () => {
  expect([[409, 'STALE'], [409, 'LOCKED'], [409, 'CLOSED'], [409, 'FORM_CHANGED'], [410, 'EXPIRED'], [422, 'INVALID'], [401, undefined], [404, 'NOT_FOUND'], [404, 'UNAVAILABLE'], [413, 'TOO_LARGE'], [429, undefined], [500, undefined], [409, 'toString']]
    .map(([s, c]) => saveProblem(s as number, c as string))).toEqual(['stale', 'locked', 'closed', 'changed', 'expired', 'invalid', 'login', 'gone', 'gone', 'large', 'busy', 'offline', 'offline'])
})
it('同一分钟交的两份分得清', () => { expect(distinct(['a', 'b', 'a'])).toEqual(['a', 'b', 'a (2)']) })
it('多选只换了勾选顺序的不算改', () => {
  const qs: FormQuestion[] = [{ id: 'm', label: '渠道', type: 'multiselect', options: ['甲', '乙'] }]
  expect(touchedOf(qs, { m: ['甲', '乙'] }, { m: ['乙', '甲'] })).toEqual({})
  expect(touchedOf(qs, { m: ['甲', '乙'] }, { m: ['乙'] })).toEqual({ m: ['乙'] })
})
