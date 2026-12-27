import { beforeEach, expect, it } from 'vitest'
import type { FormQuestion } from '@amadeus-shared/db/formView'
import { draftStore, editDraftKey, hiddenOf, labelsOf, newDraftKey, settle, type Draft } from './formDrafts'

const QS: FormQuestion[] = [
  { id: 'freq', label: '频率', type: 'select', options: ['偶尔', '经常'] },
  { id: 'why', label: '原因', type: 'text', when: { id: 'freq', in: ['偶尔'] } },
  { id: 'from', label: '来源', type: 'multiselect', options: ['朋友', '其他'], fill: [{ option: '其他', id: 'f1', required: false }] },
  { id: 'note', label: '备注', type: 'text' },
]
const BASE = { freq: '偶尔', why: '原来的原因', from: ['朋友', '其他'], note: '原来的' }
const names = labelsOf(QS)
const draft = (answers: Draft['answers'], over: Partial<Draft> = {}): Draft => ({ key: 'k', answers, labels: Object.fromEntries(Object.keys(answers).map((id) => [id, names[id] ?? '旧题'])), ...over })
const without = (id: string) => QS.filter((q) => q.id !== id)

let data: Map<string, string>
let full = false
const storage = (): Storage => ({
  getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => { data.delete(k) },
  setItem: (k: string, v: string) => { if (full) throw new Error('quota'); data.set(k, v) },
}) as unknown as Storage
beforeEach(() => { data = new Map(); full = false })

it('草稿键:两个账号互不相同,不要求登录的和原来一样', () => {
  expect(newDraftKey('t')).toBe('forsion.form.draft:t')
  expect(new Set([newDraftKey('t'), newDraftKey('t', 'a'), newDraftKey('t', 'b'), editDraftKey('t', 'a', '1'), editDraftKey('t', 'b', '1'), editDraftKey('t', 'a', '2'), editDraftKey('u', 'a', '1')]).size).toBe(7)
})
it('只删自己写的那份:别的标签页后来写的留着', () => {
  const a = draftStore(storage), b = draftStore(storage)
  a.read('x'); b.read('x')
  a.write('x', draft({ note: '甲页' }))
  b.drop('x')
  expect(b.mine('x')).toBe(false); expect(a.read('x')!.answers).toEqual({ note: '甲页' })
  b.write('x', draft({ note: '乙页' }))
  a.drop('x')
  expect(JSON.parse(data.get('x')!).answers).toEqual({ note: '乙页' })
  b.drop('x')
  expect(data.size).toBe(0)
})
it('浏览器不让存时留在页面里,删了就没了', () => {
  const s = draftStore(storage)
  s.read('x'); full = true
  s.write('x', draft({ note: '写了' }))
  expect(s.read('x')!.answers).toEqual({ note: '写了' })
  s.drop('x')
  expect(s.read('x')).toBeNull()
})
it('存着的读不懂:当没有,不报错', () => {
  data.set('x', '{半截'); expect(draftStore(storage).read('x')).toBeNull()
  data.set('x', '{"key":1}'); expect(draftStore(storage).read('x')).toBeNull()
})

it('题目没了、换了类型:写的字和题名留下', () => {
  const d = draft({ note: '写了很久', from: ['朋友'] })
  expect(settle(without('note'), {}, d)).toMatchObject({ answers: { from: ['朋友'] }, left: [{ label: '备注', text: '写了很久' }] })
  expect(settle([{ id: 'note', label: '备注', type: 'checkbox' }], {}, d).left).toEqual([{ label: '备注', text: '写了很久' }, { label: '来源', text: '朋友' }])
  expect(settle([], BASE, d, 2).left).toHaveLength(2)
})
it('选项没了:剩下的还选着,没了的那个记下来', () => {
  const qs = QS.map((q) => (q.id === 'from' ? { ...q, options: ['朋友'], fill: undefined } : q))
  expect(settle(qs, {}, draft({ from: ['朋友', '其他'], f1: '活动' }))).toMatchObject({ answers: { from: ['朋友'] }, left: [{ label: '来源', text: '其他' }, { label: '来源 · 其他', text: '活动' }] })
})
it('没动过的缺省值不算他写的;以前留下的接着留', () => {
  const d = draft({ note: '缺省', from: ['朋友'] }, { labels: { from: '来源' }, left: [{ label: '旧题', text: '旧字' }] })
  expect(settle([], {}, d).left).toEqual([{ label: '旧题', text: '旧字' }, { label: '来源', text: '朋友' }])
})
it('旧版页面存的没有题名:放不下的也留着', () => {
  expect(settle(without('note'), {}, { key: 'k', answers: { note: '写了' } }).left).toEqual([{ label: '', text: '写了' }])
})
it('追问:自己换选项收起来的不算放不下,别处改了选项而收起来的算', () => {
  const own = { freq: '经常', why: '写的原因' }
  expect(hiddenOf(QS, own, ['freq', 'why'])).toEqual(['why'])
  expect(settle(QS, {}, draft(own, { hid: ['why'] }))).toMatchObject({ answers: own, left: [] })
  expect(settle(QS, { ...BASE, freq: '经常' }, draft({ why: '写的原因' }), 2)).toMatchObject({ answers: {}, left: [{ label: '原因', text: '写的原因' }] })
})

it('同一格在别处也改成了别的:要确认', () => {
  const d = draft({ note: '我改的' }, { rev: 1, was: { note: '原来的' } })
  expect(settle(QS, { ...BASE, note: '别处改的' }, d, 2)).toMatchObject({ answers: { note: '我改的' }, clash: true })
  expect(settle(QS, { ...BASE, freq: '经常' }, d, 2).clash).toBe(false) // 改的是别的格子
  expect(settle(QS, BASE, d, 1).clash).toBe(false)
})
it('存上了没收到回执:和现在的一样,什么都不剩', () => {
  const d = draft({ note: '我改的', from: ['其他', '朋友'] }, { rev: 1, was: { note: '原来的', from: ['朋友'] } })
  expect(settle(QS, { ...BASE, note: '我改的' }, d, 2)).toEqual({ answers: {}, left: [], clash: false })
})
it('主动清空的留着空', () => {
  expect(settle(QS, BASE, draft({ note: null }, { rev: 1, was: { note: '原来的' } }), 1)).toMatchObject({ answers: { note: null }, left: [], clash: false })
})
