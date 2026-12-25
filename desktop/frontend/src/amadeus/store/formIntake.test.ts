import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudTable, CloudTableRef } from '../../types'
import { intakeTable, pullForms } from './formIntake'

const T = { vaultId: 'v', path: '活动/报名.db' }
const table = () => ({ version: 4, name: '报名', columns: [{ id: 'name', name: '姓名', type: 'text' }], rows: [{ id: 'old', cells: { name: '在' } }],
  views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'f', name: '问卷', type: 'form', form: { fields: ['name'] } }] })
let content = '', seq = 1
const pending = vi.fn(), claim = vi.fn(), ack = vi.fn(), read = vi.fn(), write = vi.fn()
const answer = (n: number) => ({ id: `a${n}`, token: 't', viewId: 'f', seq: n, cells: { name: `第${n}份` }, submittedAt: '2026-12-25T08:00:00.000Z' })
const now = () => JSON.parse(content)
const names = () => now().rows.map((r: { cells: { name: string } }) => r.cells.name)
const save = (d: unknown): void => { content = JSON.stringify(d); seq++ }

beforeEach(() => {
  for (const f of [pending, claim, ack, read, write]) f.mockReset()
  content = JSON.stringify(table()); seq = 1
  read.mockImplementation(async () => ({ id: 'file', seq, hash: `h${seq}`, content }))
  write.mockImplementation(async (_t: CloudTableRef, next: string, base: CloudTable) => { if (base.seq !== seq || base.hash !== `h${seq}` || base.id !== 'file') return false; content = next; seq++; return true })
  pending.mockResolvedValue({ live: true, pending: [{ ...T, count: 2 }] })
  claim.mockResolvedValue({ responses: [answer(1), answer(2)], hideIn: [] })
  ack.mockResolvedValue({ merged: 2 })
  vi.stubGlobal('window', { amadeusCollab: { pendingResponses: pending, claimResponses: claim, ackResponses: ack, readCloudTable: read, writeCloudTable: write } })
  vi.stubGlobal('localStorage', { getItem: () => 'device-1', setItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

it('写进云端那份以后才说已并入', async () => {
  ack.mockImplementation(async () => { expect(now().intake).toEqual({ t: 2 }) })
  await pullForms()
  expect(names()).toEqual(['在', '第1份', '第2份'])
  expect(claim).toHaveBeenCalledWith(T, 'device-1')
  expect(ack).toHaveBeenCalledWith(['a1', 'a2'])
})
it('确认丢了又交来一遍:不写第二次,删掉的行不回来,仍确认', async () => {
  await intakeTable(T)
  save({ ...now(), rows: now().rows.filter((r: { id: string }) => r.id !== 'fr_a1') })
  expect(await intakeTable(T)).toBe(2)
  expect(names()).toEqual(['在', '第2份'])
  expect(write).toHaveBeenCalledTimes(1)
})
it('读和写之间别处改了表:重读再并,两边的改动都在', async () => {
  read.mockImplementationOnce(async () => { const old = { id: 'file', seq, hash: `h${seq}`, content }; const d = now(); d.rows[0].cells.name = '别处改的'; save(d); return old })
  expect(await intakeTable(T)).toBe(2)
  expect(names()).toEqual(['别处改的', '第1份', '第2份'])
})
it.each([
  ['读不出', () => read.mockRejectedValue(new Error('network'))],
  ['内容是空的', () => { content = '' }],
  ['不是表', () => { content = '# 笔记' }],
  ['版本太新', () => { content = JSON.stringify({ ...table(), version: 99 }) }],
])('表%s:不写也不确认', async (_n, broken) => {
  broken()
  await pullForms()
  expect(write).not.toHaveBeenCalled(); expect(ack).not.toHaveBeenCalled()
})
it('没写成:不确认', async () => {
  write.mockRejectedValueOnce(new Error('offline'))
  await pullForms()
  write.mockResolvedValue(false)
  await pullForms()
  expect(ack).not.toHaveBeenCalled()
})
it('一张表没并成不影响下一张', async () => {
  pending.mockResolvedValue({ live: true, pending: [{ vaultId: 'v', path: '坏.db', count: 1 }, { ...T, count: 2 }] })
  claim.mockImplementation(async (t: CloudTableRef) => { if (t.path === '坏.db') throw new Error('x'); return { responses: [answer(1), answer(2)], hideIn: [] } })
  await pullForms()
  expect(names()).toHaveLength(3)
})
