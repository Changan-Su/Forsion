import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} } }))
vi.mock('./automationKick', () => ({ kickAutomation: () => {} }))
vi.mock('../../stores/sharePath', () => ({ localOfShared: (p: string) => (p.startsWith('库/') ? p.slice(2) : null) }))
vi.mock('../api', () => ({ amadeus: { readDatabase: (...a: unknown[]) => read(...a), writeDatabaseCas: (...a: unknown[]) => write(...a) } }))

const table = () => ({ version: 4, name: '报名', columns: [{ id: 'name', name: '姓名', type: 'text' }], rows: [{ id: 'old', cells: { name: '在' } }],
  views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'f', name: '问卷', type: 'form', form: { fields: ['name'] } }] })
let disk: any, version = 1
const read = vi.fn(), write = vi.fn(), pending = vi.fn(), claim = vi.fn(), ack = vi.fn()
const answer = (seq: number) => ({ id: `a${seq}`, token: 't', viewId: 'f', seq, cells: { name: `第${seq}份` }, submittedAt: '2026-12-25T08:00:00.000Z' })
const names = () => disk.rows.map((r: any) => r.cells.name)

let intake: typeof import('./formIntake'), store: typeof import('./dbStore')
beforeEach(async () => {
  vi.resetModules(); for (const f of [read, write, pending, claim, ack]) f.mockReset()
  disk = table(); version = 1
  read.mockImplementation(async (path: string) => ({ status: 'ok', path, data: structuredClone(disk), version: `v${version}` }))
  write.mockImplementation(async (_p: string, data: any) => { disk = structuredClone(data); return { ok: true, version: `v${++version}` } })
  pending.mockResolvedValue({ live: true, pending: [{ path: '库/报名.db', count: 2 }, { path: '别的库/x.db', count: 1 }] })
  claim.mockResolvedValue({ responses: [answer(1), answer(2)], hideIn: [] })
  ack.mockResolvedValue({ merged: 2 })
  vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout, amadeusCollab: { pendingResponses: pending, claimResponses: claim, ackResponses: ack } })
  vi.stubGlobal('localStorage', { getItem: () => 'dev-1', setItem: () => {} })
  intake = await import('./formIntake'); store = await import('./dbStore')
})
afterEach(() => vi.unstubAllGlobals())

it('只收当前库里的表;落盘以后才说已并入', async () => {
  ack.mockImplementation(async () => { expect(disk.intake).toEqual({ t: 2 }) })
  await intake.pullForms()
  expect(names()).toEqual(['在', '第1份', '第2份'])
  expect(claim.mock.calls).toEqual([['库/报名.db', 'dev-1']])
  expect(ack).toHaveBeenCalledWith(['a1', 'a2'])
})
it('收过的再交来一遍:不多出行,仍确认掉;删掉的行不回来', async () => {
  await intake.pullForms()
  disk = { ...disk, rows: disk.rows.filter((r: any) => r.id !== 'fr_a1') }; version++
  await store.useDbStore.getState().reload('报名.db', '报名.db')
  await intake.pullForms()
  expect(names()).toEqual(['在', '第2份'])
  expect(ack).toHaveBeenCalledTimes(2)
})
it.each([['读不出', async () => { throw new Error('EIO') }], ['坏了', async () => ({ status: 'corrupt', path: '报名.db' })], ['不在', async () => ({ status: 'missing' })]])('表%s:不领也不写', async (_n, bad) => {
  read.mockImplementation(bad as never)
  await intake.pullForms()
  expect(claim).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled(); expect(ack).not.toHaveBeenCalled()
})
it('没写进盘:不确认,答案留在服务端', async () => {
  write.mockRejectedValue(new Error('disk full'))
  await intake.pullForms()
  expect(claim).toHaveBeenCalled(); expect(ack).not.toHaveBeenCalled()
})
it('写进去以后盘上那份又不是它(被别处盖掉):不确认', async () => {
  write.mockImplementation(async () => ({ ok: true, version: `v${++version}` }))
  await intake.pullForms()
  expect(ack).not.toHaveBeenCalled()
})
