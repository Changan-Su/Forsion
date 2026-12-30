import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudTable, CloudTableRef } from '../../types'
import { formColumnNames, intakeTable, pullForms } from './formIntake'

const app = vi.hoisted(() => ({ authInfo: null as { accountId?: string; cloudUrl?: string; username?: string } | null }))
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => app } }))

const T = { vaultId: 'v', path: '活动/报名.db' }
const table = () => ({ version: 4, name: '报名', columns: [{ id: 'name', name: '姓名', type: 'text' }], rows: [{ id: 'old', cells: { name: '在' } }],
  views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'f', name: '问卷', type: 'form', form: { fields: ['name'] } }] })
const toast = vi.fn()
let content = '', seq = 1
const pending = vi.fn(), claim = vi.fn(), ack = vi.fn(), read = vi.fn(), write = vi.fn()
const claimed = (...ns: number[]) => ({ fileId: 'file', responses: ns.map(answer), hideIn: [], resets: {} })
const answer = (n: number) => ({ id: `a${n}`, token: 't', viewId: 'f', seq: n, cells: { name: `第${n}份` }, submittedAt: '2026-12-25T08:00:00.000Z' })
const now = () => JSON.parse(content)
const names = () => now().rows.map((r: { cells: { name: string } }) => r.cells.name)
const save = (d: unknown): void => { content = JSON.stringify(d); seq++ }

beforeEach(() => {
  for (const f of [toast, pending, claim, ack, read, write]) f.mockReset()
  content = JSON.stringify(table()); seq = 1
  read.mockImplementation(async () => ({ id: 'file', seq, hash: `h${seq}`, content }))
  write.mockImplementation(async (_t: CloudTableRef, next: string, base: CloudTable) => { if (base.seq !== seq || base.hash !== `h${seq}` || base.id !== 'file') return false; content = next; seq++; return true })
  pending.mockResolvedValue({ live: true, pending: [{ ...T, count: 2 }] })
  claim.mockResolvedValue(claimed(1, 2))
  ack.mockResolvedValue({ merged: 2 })
  vi.stubGlobal('window', { dispatchEvent: toast, amadeusCollab: { pendingResponses: pending, claimResponses: claim, ackResponses: ack, readCloudTable: read, writeCloudTable: write } })
  vi.stubGlobal('localStorage', { getItem: () => 'device-1', setItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

it('写进云端那份以后才说已并入', async () => {
  let atAck: unknown
  ack.mockImplementation(async () => { atAck = now().intake; return { merged: 2 } })
  await pullForms()
  expect(atAck).toEqual({ t: 2 })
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
it('写成功了但回执丢了:下一轮不再写,只补确认', async () => {
  write.mockImplementationOnce(async (_t: CloudTableRef, next: string) => { content = next; seq++; throw new Error('timeout') })
  await pullForms()
  expect(ack).not.toHaveBeenCalled()
  await pullForms()
  expect(names()).toEqual(['在', '第1份', '第2份']); expect(write).toHaveBeenCalledTimes(1); expect(ack).toHaveBeenCalledTimes(1)
})
it('连着三次都被别处抢先:这一轮放弃,不确认', async () => {
  write.mockResolvedValue(false)
  expect(await intakeTable(T)).toBe(0)
  expect(write).toHaveBeenCalledTimes(3); expect(ack).not.toHaveBeenCalled()
})
it('路径上换成了别的表:不写也不确认', async () => {
  read.mockResolvedValue({ id: 'other', seq, hash: 'h1', content })
  expect(await intakeTable(T)).toBe(0)
  expect(write).not.toHaveBeenCalled(); expect(ack).not.toHaveBeenCalled()
})
const small = (max: number) => write.mockImplementation(async (_t: CloudTableRef, next: string) => {
  if (JSON.parse(next).rows.length > max) throw Object.assign(new Error('[TOO_LARGE] text file exceeds'), {})
  content = next; seq++; return true
})
it('表放不下整批:先放得下的那几份,从最早的开始', async () => {
  claim.mockResolvedValue(claimed(1, 2, 3, 4)); small(3)
  await intakeTable(T)
  expect(names()).toEqual(['在', '第1份', '第2份']); expect(now().intake).toEqual({ t: 2 })
  expect(ack).toHaveBeenCalledWith(['a1', 'a2']); expect(toast).not.toHaveBeenCalled()
})
it('一份也放不下:说一次,不确认', async () => {
  small(1)
  await intakeTable(T); await intakeTable(T)
  expect(toast).toHaveBeenCalledTimes(1); expect(ack).not.toHaveBeenCalled()
})
it('表里的进度被改成比发出去的还大:照样并进来', async () => {
  save({ ...table(), intake: { t: 1e9 } })
  claim.mockResolvedValue({ ...claimed(1, 2), resets: { t: { from: 1e9, to: 0 } } })
  await intakeTable(T)
  expect(names()).toEqual(['在', '第1份', '第2份']); expect(now().intake).toEqual({ t: 2 })
})
it('拿着旧的一批醒来,别的设备已经并得更远:什么都不改,删掉的行不回来', async () => {
  claim.mockResolvedValue({ ...claimed(1, 2, 3), resets: { t: { from: 1e9, to: 0 } } })
  save({ ...table(), intake: { t: 7 } })
  await intakeTable(T)
  expect(names()).toEqual(['在']); expect(now().intake).toEqual({ t: 7 }); expect(write).not.toHaveBeenCalled()
})
it('两个视图编号重复:原来藏着的列不会露出来', async () => {
  const d: any = table()
  d.views[0].hidden = ['name']; d.views.splice(1, 0, { id: 'all', name: '又一个', type: 'table' })
  save(d)
  claim.mockResolvedValue({ ...claimed(1), hideIn: ['all'] })
  await intakeTable(T)
  expect(now().views.map((v: any) => v.hidden)).toEqual([['name', 'form_time'], ['form_time'], ['form_time']])
})
it('这个版本不认识的字段原样留着', async () => {
  const d: any = table()
  d.future = { a: 1 }; d.rows[0].later = 'x'; d.columns[0].later = 'x'; d.views[0].later = 'x'; d.views[1].form.later = 'x'
  save(d)
  claim.mockResolvedValue({ ...claimed(1), responses: [{ ...answer(1), submitter: '周见' }] })
  await intakeTable(T)
  const out = now()
  expect([out.future, out.rows[0].later, out.columns[0].later, out.views[0].later, out.views[1].form.later]).toEqual([{ a: 1 }, 'x', 'x', 'x', 'x'])
  expect(out.views[1].form.submitterCol).toBe('form_user'); expect(out.views[1].hidden).toContain('form_user')
})
it('一张表没并成不影响下一张', async () => {
  pending.mockResolvedValue({ live: true, pending: [{ vaultId: 'v', path: '坏.db', count: 1 }, { ...T, count: 2 }] })
  claim.mockImplementation(async (t: CloudTableRef) => { if (t.path === '坏.db') throw new Error('x'); return claimed(1, 2) })
  await pullForms()
  expect(names()).toHaveLength(3)
})

const login = (accountId: string | null): void => { app.authInfo = accountId ? { accountId } : null }
it('服务端没有时区和列名就送一次;旧服务端不送;这台设备的语言没变就不再送', async () => {
  login('https://a::u1')
  const send = vi.fn().mockResolvedValue(undefined), kept: Record<string, string> = {}
  Object.assign(window.amadeusCollab!, { setFormWriter: send })
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v } })
  const round = async (r: object): Promise<number> => { pending.mockResolvedValue({ live: true, pending: [], ...r }); await pullForms(); await Promise.resolve(); return send.mock.calls.length }
  expect(await round({})).toBe(0)
  expect(await round({ writer: false, live: false })).toBe(0) // 名下没有问卷
  expect(await round({ writer: true })).toBe(0) // 别的设备送过
  expect(await round({ writer: false })).toBe(1)
  expect(send).toHaveBeenCalledWith({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...formColumnNames() })
  expect(await round({ writer: true })).toBe(1)
  kept['forsion.form.writer:https://a::u1'] = '{"zone":"Asia/Tokyo"}'
  expect(await round({ writer: true })).toBe(2)
  expect(await round({ writer: true })).toBe(2)
  // 换了账号或服务端:别人送过什么不算数
  kept['forsion.form.writer:https://a::u1'] = '{"zone":"Asia/Tokyo"}'
  login('https://b::u1')
  expect(await round({ writer: true })).toBe(2)
  // 手机端没有账号编号:按地址加用户名记
  app.authInfo = { cloudUrl: 'https://a', username: 'u2' }
  expect(await round({ writer: true })).toBe(2)
  expect(Object.keys(kept)).toContain('forsion.form.writer:https://a::u2')
  // 不知道是哪个账号:服务端没有才送,本机不记
  const before = Object.keys(kept).length
  login(null)
  expect(await round({ writer: true })).toBe(2)
  expect(await round({ writer: false })).toBe(3)
  expect(Object.keys(kept)).toHaveLength(before)
})
it('上一次还没送完不送第二次;送完发现值变了再送一次', async () => {
  login('https://a::u1')
  const done: Array<() => void> = [], send = vi.fn(() => new Promise<void>((ok) => { done.push(ok) }))
  Object.assign(window.amadeusCollab!, { setFormWriter: send })
  pending.mockResolvedValue({ live: true, writer: false, pending: [] })
  const zone = (timeZone: string) => vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions)
  try {
    zone('Asia/Shanghai')
    await pullForms(); await pullForms()
    expect(send).toHaveBeenCalledTimes(1)
    zone('Asia/Tokyo')
    await pullForms()
    expect(send).toHaveBeenCalledTimes(1)
    done[0]()
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send).toHaveBeenLastCalledWith({ zone: 'Asia/Tokyo', ...formColumnNames() })
    done[1]()
    await new Promise((ok) => setTimeout(ok))
    expect(send).toHaveBeenCalledTimes(2)
  } finally { vi.restoreAllMocks() }
})
it('送不成:照样并表,下一轮再送', async () => {
  const send = vi.fn().mockRejectedValue(new Error('404'))
  Object.assign(window.amadeusCollab!, { setFormWriter: send })
  pending.mockResolvedValue({ live: true, writer: false, pending: [{ ...T, count: 2 }] })
  await pullForms()
  expect(names()).toEqual(['在', '第1份', '第2份'])
  await pullForms()
  expect(send).toHaveBeenCalledTimes(2)
})
