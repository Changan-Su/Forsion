import { expect, it } from 'vitest'
import { previousRows, retained, settle } from './settle'

const note = { kind: 'failed', key: 'failed:1', at: 10, why: 'quota', error: '' } as const
const failed = { key: 'task', priority: 2, date: 10, note }
const chat = { key: 'chat', priority: 2, date: 9 }
const mail = { key: 'mail', priority: 1, date: 8 }
const seen = settle([mail, chat, failed], new Map()).next

it('读过仍保留原位和末次提醒，重复计算不改旧记录', () => {
  const read = [{ ...chat, priority: 0, date: 12 }, mail, { ...failed, priority: 0, note: retained(seen, 'task')?.note }]
  const first = settle(read, seen)
  expect(first.sorted.map(r => r.key)).toEqual(['task', 'chat', 'mail'])
  expect(first.next.get('task')?.note).toEqual(note)
  expect(settle(read, first.next)).toEqual(first)
  expect([...seen.keys()]).toEqual(['task', 'chat', 'mail'])
})

it('同档时间不倒退，再失败能往上升', () => {
  const newer = { ...chat, date: 12 }
  const next = settle([newer, { ...failed, date: 4 }], seen).next
  expect([...next.keys()]).toEqual(['chat', 'task'])
  expect(next.get('task')?.date).toBe(10)
  const again = { ...failed, date: 14, note: { ...note, at: 14, key: 'failed:2' } }
  const result = settle([newer, again], next)
  expect(result.sorted[0]).toBe(again)
  expect(result.next.get('task')?.note?.key).toBe('failed:2')
})

it('失败变待批后清掉原位置和提醒，解除时不再保留', () => {
  const pending = settle([{ key: 'task', date: 1, priority: 3 }, chat], seen).next
  expect(retained(pending, 'task')).toBeUndefined()
  expect(settle([chat, { key: 'task', priority: 0, date: 4 }], pending).sorted[1].date).toBe(4)
  expect(settle([chat], pending).next.has('task')).toBe(false)
})

it('换范围或换讨论源立即失效，归档或删除的行不留', () => {
  const stay = { scope: 'unread', source: {}, seen }
  expect(previousRows(stay, 'unread', stay.source)).toBe(seen)
  expect(previousRows(stay, 'all', stay.source).size).toBe(0)
  expect(previousRows(stay, 'unread', {}).size).toBe(0)
  expect(previousRows(null, 'unread', stay.source).size).toBe(0)
  expect([...settle([chat], seen).next.keys()]).toEqual(['chat'])
})

it('同档同时间刷新不交换顺序', () => {
  const a = { ...mail, key: 'a' }, b = { ...mail, key: 'b' }
  const first = settle([b, a], new Map()).next
  expect(settle([a, b], first).sorted).toEqual([b, a])
})
