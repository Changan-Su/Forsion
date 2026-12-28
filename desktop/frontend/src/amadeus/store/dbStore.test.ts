/**
 * 阶段二前置的仪器:`.db` 写入的比对交换 + 冲突重放。
 *
 * 盯的是那条真实竞态 —— 渲染端握着 500ms 防抖窗口里的旧快照落盘,而这期间引擎的自动化动作
 * 往同一张表加了一行。不做 CAS 的话结果是双向丢数据:要么把自动化加的行抹掉,要么反过来。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { DbReadResult, OnlineVaultRef } from '@amadeus-shared/ipc'
import { fileReferenceKey } from './fileIdentity'
import { saveOpenMdEditors } from '../../views/openMdEditors'

/** 假磁盘:一份 DbFile + 一个随内容变的票据。 */
let disk: DbFile
let version = 'v0'
const bump = (): void => { version = `v${Number(version.slice(1)) + 1}` }

const readDatabase = vi.fn(async (_page: string, _ref: string): Promise<DbReadResult> => ({ status: 'ok', path: 'T.db', data: structuredClone(disk), version }))
const writeDatabase = vi.fn(async (_p: string, d: DbFile) => { disk = structuredClone(d); bump() })
const writeDatabaseCas = vi.fn(async (_p: string, d: DbFile, base: string) => {
  if (base !== version) return { ok: false, version }
  disk = structuredClone(d)
  bump()
  return { ok: true, version }
})

vi.mock('../api', () => ({
  amadeus: {
    get readDatabase() { return readDatabase },
    get writeDatabase() { return writeDatabase },
    get writeDatabaseCas() { return writeDatabaseCas },
    findDatabaseByTableId: vi.fn(),
    onDbExternalChange: undefined,
  },
}))
vi.mock('./automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
const onPathGone = vi.hoisted(() => vi.fn<typeof import('./pageStore').onNotePathGone>())
vi.mock('./pageStore', async () => {
  const { createStore } = await import('zustand/vanilla')
  return { onNotePathGone: onPathGone, usePageStore: createStore(() => ({ vaultRoot: null as string | null, onlineVault: null as OnlineVaultRef | null })) }
})

const { useDbStore, writePinnedDb } = await import('./dbStore')
const pathGone = onPathGone.mock.calls[0][0]

const row = (id: string, v: string): DbFile['rows'][number] => ({ id, cells: { c1: v } })
const base = (): DbFile => ({ version: 1, name: 'T', columns: [{ id: 'c1', name: '名称', type: 'text' }], rows: [row('r1', '甲')] })

describe('dbStore 退出保存', () => {
  const report = vi.fn()
  const edit = (name: string, path = 'T.db') => useDbStore.getState().mutate(path, d => ({ ...d, name }))

  beforeEach(async () => {
    vi.useFakeTimers()
    disk = base()
    version = 'v0'
    useDbStore.setState({ entries: {} })
    vi.clearAllMocks()
    vi.stubGlobal('window', { tangu: { reportOpenEditors: report } })
    await useDbStore.getState().load('T.db', 'T.db')
    expect(report).not.toHaveBeenCalled()
    expect(saveOpenMdEditors()).toBeNull()
  })
  afterEach(() => {
    useDbStore.setState({ entries: {} })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('首改同步登记,写入期间的下一次编辑也落盘才报零', async () => {
    let finish!: () => void
    writeDatabaseCas.mockImplementationOnce(async (_path, data) => {
      await new Promise<void>(resolve => { finish = resolve })
      disk = data
      bump()
      return { ok: true, version }
    })
    edit('first')
    expect(report.mock.calls).toEqual([[1]])
    const saving = saveOpenMdEditors()
    expect(writeDatabaseCas).toHaveBeenCalledOnce()
    edit('last')
    expect(report.mock.calls).toEqual([[1]])
    finish()
    await saving
    expect(writeDatabaseCas.mock.calls.map(([, d]) => d.name)).toEqual(['first', 'last'])
    expect(disk.name).toBe('last')
    expect(report.mock.calls).toEqual([[1], [0]])
    expect(saveOpenMdEditors()).toBeNull()
  })

  it('所有 ref 都清掉才报零,挪走跟随新路径,删除撤销待写', async () => {
    readDatabase.mockResolvedValueOnce({ status: 'ok', path: 'B.db', data: base(), version })
    await useDbStore.getState().load('B.db', 'B.db')
    edit('one')
    edit('two', 'B.db')
    useDbStore.getState().dropByPath('T.db')
    pathGone('B.db', 'file', 'C.db')
    expect(report.mock.calls).toEqual([[1]])
    pathGone('C.db', 'file', null)
    expect(report.mock.calls).toEqual([[1], [0]])
    expect(saveOpenMdEditors()).toBeNull()
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })

  it.each(['换库', '清缓存', 'dropByPath'])('%s 后撤销登记', async (how) => {
    const { usePageStore } = await import('./pageStore')
    edit('pending')
    if (how === '换库') usePageStore.setState({ vaultRoot: '/other' })
    else if (how === '清缓存') useDbStore.setState({ entries: {} })
    else useDbStore.getState().dropByPath('T.db')
    expect(report.mock.calls).toEqual([[1], [0]])
    expect(saveOpenMdEditors()).toBeNull()
  })

  it('删除时已发出的写等到回包,失败也不重新登记已删除的表', async () => {
    let fail!: () => void
    writeDatabaseCas.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('gone')) }))
    edit('pending')
    const saving = useDbStore.getState().flushAll()
    pathGone('T.db', 'file', null)
    expect(report.mock.calls).toEqual([[1]])
    fail()
    await saving
    expect(report.mock.calls).toEqual([[1], [0]])
    expect(saveOpenMdEditors()).toBeNull()
  })

  it('绑定表的写只占用 inFlight,退出也要等它', async () => {
    let finish!: () => void
    writeDatabaseCas.mockImplementationOnce(async (_path, data) => {
      await new Promise<void>(resolve => { finish = resolve })
      disk = data
      bump()
      return { ok: true, version }
    })
    const writing = writePinnedDb('T.db', d => ({ table: 'table', claim: true, next: { ...d, name: 'pinned' } }), Date.now() + 5000)
    expect(report.mock.calls).toEqual([[1]])
    const saving = saveOpenMdEditors()
    expect(saving).not.toBeNull()
    await vi.waitFor(() => expect(writeDatabaseCas).toHaveBeenCalledOnce())
    expect(report.mock.calls).toEqual([[1]])
    finish()
    await Promise.all([writing, saving])
    expect(disk.name).toBe('pinned')
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('绑定写入途中才打开表,退出回执仍要等按路径登记的写入', async () => {
    useDbStore.setState({ entries: {} })
    const order: string[] = []
    let finish!: () => void
    writeDatabaseCas.mockImplementationOnce(async (_path, data) => {
      await new Promise<void>(resolve => { finish = resolve })
      disk = data
      bump()
      order.push('write')
      return { ok: true, version }
    })
    const writing = writePinnedDb('T.db', d => ({ table: 'table', claim: true, next: { ...d, name: 'pinned' } }), Date.now() + 5000)
    await vi.advanceTimersByTimeAsync(0)
    expect(writeDatabaseCas).toHaveBeenCalledOnce()
    await useDbStore.getState().load('T.db', 'T.db')
    expect(useDbStore.getState().entries['T.db'].identity).toBeTruthy()
    const saving = saveOpenMdEditors()!.then(() => order.push('ack'))
    await vi.advanceTimersByTimeAsync(0)
    finish()
    await Promise.all([writing, saving])
    expect(order).toEqual(['write', 'ack'])
    expect(saveOpenMdEditors()).toBeNull()
  })

  it('写失败保留改动和登记,能写时再存', async () => {
    edit('pending')
    for (let i = 0; i < 3; i++) writeDatabaseCas.mockRejectedValueOnce(new Error('disk full'))
    await saveOpenMdEditors()
    expect(writeDatabaseCas).toHaveBeenCalledTimes(3)
    expect(report.mock.calls).toEqual([[1]])
    expect(disk.name).toBe('T')
    await saveOpenMdEditors()
    expect(disk.name).toBe('pending')
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('版本冲突耗尽重试后保持登记,自动重排写完才报零', async () => {
    edit('pending')
    for (let i = 0; i < 4; i++) writeDatabaseCas.mockResolvedValueOnce({ ok: false, version })
    await useDbStore.getState().flushAll()
    expect(report.mock.calls).toEqual([[1]])
    expect(disk.name).toBe('T')
    await vi.runAllTimersAsync()
    expect(disk.name).toBe('pending')
    expect(report.mock.calls).toEqual([[1], [0]])
  })
})

describe('dbStore 写回', () => {
  beforeEach(async () => {
    disk = base()
    version = 'v0'
    vi.clearAllMocks()
    useDbStore.setState({ entries: {} })
    await useDbStore.getState().reload('T.db', 'T.db')
  })

  it('无冲突:CAS 写通过,票据前进', async () => {
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r2', '乙')] }))
    await useDbStore.getState().flushAll()
    expect(disk.rows.map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(useDbStore.getState().entries['T.db'].version).toBe(version)
  })

  it('冲突:重读磁盘 + 重放本地改动 —— 两边的行都在,谁也没被抹掉', async () => {
    // 用户在防抖窗口里改了一格
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r2', '用户加的')] }))
    // 与此同时引擎的自动化往同一张表加了一行(直接改「磁盘」,票据前进)
    disk = { ...disk, rows: [...disk.rows, row('r9', '自动化加的')] }
    bump()
    await useDbStore.getState().flushAll()
    const ids = disk.rows.map((r) => r.id)
    expect(ids).toContain('r9') // 自动化的行没被旧快照盖掉 ← 修的就是这条
    expect(ids).toContain('r2') // 用户的改动也没丢
    expect(writeDatabaseCas).toHaveBeenCalledTimes(2) // 第一次撞、重放后第二次成功
  })

  it('宿主没有 CAS(云端/移动端桥)→ 退回无条件写,行为与从前一致', async () => {
    const real = writeDatabaseCas.getMockImplementation()
    const api = (await import('../api')).amadeus as any
    Object.defineProperty(api, 'writeDatabaseCas', { get: () => undefined, configurable: true })
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r3', '丙')] }))
    await useDbStore.getState().flushAll()
    expect(writeDatabase).toHaveBeenCalledTimes(1)
    Object.defineProperty(api, 'writeDatabaseCas', { get: () => writeDatabaseCas, configurable: true })
    expect(real).toBeTruthy()
  })

  it('CAS 在飞的时候用户又改了 → 那条改动不能被一起 ack 掉(整队列 delete 会丢它)', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    writeDatabaseCas.mockImplementationOnce(async (_p, d: DbFile, base: string) => {
      await gate // 卡住第一次提交,模拟 IPC 往返期间用户继续打字
      if (base !== version) return { ok: false, version }
      disk = structuredClone(d)
      bump()
      return { ok: true, version }
    })
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r2', '第一批')] }))
    const flying = useDbStore.getState().flushAll()
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r3', '飞行中加的')] }))
    release()
    await flying
    await useDbStore.getState().flushAll()
    expect(disk.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']) // 两批都落盘,r3 没被 ack 吞掉
  })

  it('外部改动热重载时,防抖窗口里未落盘的本地改动要被重放回去', async () => {
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('r2', '正在敲')] }))
    disk = { ...disk, rows: [...disk.rows, row('r9', '外部')] }
    bump()
    await useDbStore.getState().reloadByPath('T.db')
    const ids = useDbStore.getState().entries['T.db'].data!.rows.map((r) => r.id)
    expect(ids).toContain('r9')
    expect(ids).toContain('r2') // 重读没把用户此刻的输入冲掉
  })
})

// ── updated(修改时间)盖章点 = mutate(2026-09-02)。
// 负对照(已实跑红):pendingOps 推裸 fn 而非包了章的 op → 「CAS 冲突重放后章还在」红;
// stampUpdatedRows 改成一律盖 → 「没动的行不盖」红。
describe('dbStore.mutate 对 updated 列盖章', () => {
  const NOW = new Date(2026, 8, 2, 9, 5)
  const withUpdated = (): DbFile => ({
    version: 1, name: 'T',
    columns: [{ id: 'c1', name: '名称', type: 'text' }, { id: 'u', name: '修改时间', type: 'updated' }],
    rows: [{ id: 'r1', cells: { c1: '甲', u: '2026-01-01T00:00' } }, { id: 'r2', cells: { c1: '乙', u: '2026-01-01T00:00' } }],
  })
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    disk = withUpdated()
    version = 'v0'
    vi.clearAllMocks()
    useDbStore.setState({ entries: {} })
    await useDbStore.getState().reload('T.db', 'T.db')
  })
  afterEach(() => { vi.useRealTimers() })

  it('改了一格 → 该行 updated = 当前时刻;没动的行不盖;落盘的也是盖过章的', async () => {
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: d.rows.map((r) => (r.id === 'r1' ? { ...r, cells: { ...r.cells, c1: '甲2' } } : r)) }))
    const mem = useDbStore.getState().entries['T.db'].data!
    expect(mem.rows[0].cells).toEqual({ c1: '甲2', u: '2026-09-02T09:05' })
    expect(mem.rows[1].cells.u).toBe('2026-01-01T00:00')
    await useDbStore.getState().flushAll()
    expect(disk.rows[0].cells.u).toBe('2026-09-02T09:05')
    expect(disk.rows[1].cells.u).toBe('2026-01-01T00:00')
  })

  it('CAS 冲突重放:重读磁盘后重放的 op 仍带章(裸 fn 重放会把章丢掉)', async () => {
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: d.rows.map((r) => (r.id === 'r1' ? { ...r, cells: { ...r.cells, c1: '用户改的' } } : r)) }))
    disk = { ...disk, rows: [...disk.rows, { id: 'r9', cells: { c1: '自动化加的' } }] }
    bump()
    await useDbStore.getState().flushAll()
    expect(writeDatabaseCas).toHaveBeenCalledTimes(2)
    expect(disk.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r9'])
    expect(disk.rows[0].cells).toEqual({ c1: '用户改的', u: '2026-09-02T09:05' })
    expect(disk.rows[1].cells.u).toBe('2026-01-01T00:00')
  })

  it('表里没有 updated 列 → mutate 结果就是 fn 的返回(引用相同)', async () => {
    disk = base()
    version = 'v0'
    useDbStore.setState({ entries: {} })
    await useDbStore.getState().reload('T.db', 'T.db')
    let ret: DbFile | null = null
    useDbStore.getState().mutate('T.db', (d) => (ret = { ...d, rows: [...d.rows, row('r2', '乙')] }))
    expect(useDbStore.getState().entries['T.db'].data).toBe(ret)
  })
})

describe('dbStore account transition barrier', () => {
  beforeEach(async () => {
    disk = base(); version = 'v0'
    useDbStore.setState({ entries: {} })
    await useDbStore.getState().reload('T.db', 'T.db')
  })
  afterEach(async () => { await useDbStore.getState().flushAll() })

  it('strict flush rejects failed persistence and retains edits for a successful retry', async () => {
    writeDatabaseCas.mockRejectedValueOnce(new Error('Disk full'))
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('pending', 'must survive')] }))
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow()
    expect(useDbStore.getState().entries['T.db'].data!.rows.some((r) => r.id === 'pending')).toBe(true)
    expect(disk.rows.some((r) => r.id === 'pending')).toBe(false)
    await useDbStore.getState().flushAll(true)
    expect(disk.rows.some((r) => r.id === 'pending')).toBe(true)
  })

  it('strict flush waits for the already running write whose debounce timer has fired', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    writeDatabaseCas.mockImplementationOnce(async (_p, data) => { await gate; disk = structuredClone(data); bump(); return { ok: true, version } })
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('inflight', 'must finish')] }))
    const running = useDbStore.getState().flushAll()
    let done = false
    const barrier = useDbStore.getState().flushAll(true).then(() => { done = true })
    await new Promise((r) => setTimeout(r, 15))
    const early = done
    release()
    await Promise.all([running, barrier])
    expect(early).toBe(false)
    expect(disk.rows.some((r) => r.id === 'inflight')).toBe(true)
  })

  it.each(['resolve', 'reject'] as const)('ignores a previous vault read that arrives late (%s)', async (outcome) => {
    const { usePageStore } = await import('./pageStore')
    usePageStore.setState({ vaultRoot: '/account-A' })
    let resolve!: (value: Awaited<ReturnType<typeof readDatabase>>) => void
    let reject!: (reason: Error) => void
    readDatabase.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no }))
    const oldRead = useDbStore.getState().reload('T.db', 'T.db')
    usePageStore.setState({ vaultRoot: '/account-B' })
    disk = { ...base(), name: 'B private table' }
    await useDbStore.getState().reload('T.db', 'T.db')
    if (outcome === 'resolve') resolve({ status: 'ok', path: 'T.db', data: { ...base(), name: 'A private table' }, version: 'a1' })
    else reject(new Error('Old account disconnected'))
    await oldRead
    expect(useDbStore.getState().entries['T.db'].data!.name).toBe('B private table')
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('B', 'B edit')] }))
    await useDbStore.getState().flushAll(true)
    expect(disk.name).toBe('B private table')
  })
})

describe('保存还没确认时外部重读(追加类改动只能应用一次)', () => {
  const append = (id: string): void => useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row(id, id)] }))
  const shown = (): string[] => useDbStore.getState().entries['T.db'].data!.rows.map((r) => r.id)
  const stored = (): string[] => disk.rows.map((r) => r.id)
  /** 下一次保存照常落盘,但应答扣住,直到 answer()。 */
  const holdAck = (): { committed: Promise<void>; answer: () => void } => {
    let answer!: () => void
    let landed!: () => void
    const gate = new Promise<void>((r) => { answer = r })
    const committed = new Promise<void>((r) => { landed = r })
    writeDatabaseCas.mockImplementationOnce(async (_p, d, from) => {
      if (from !== version) { landed(); await gate; return { ok: false, version } }
      disk = structuredClone(d); bump()
      const mine = version
      landed(); await gate
      return { ok: true, version: mine }
    })
    return { committed, answer }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

  beforeEach(async () => {
    disk = base(); version = 'v0'
    useDbStore.setState({ entries: {} })
    await useDbStore.getState().reload('T.db', 'T.db')
  })
  afterEach(async () => { await useDbStore.getState().flushAll() })

  it('已落盘未确认时重读:不重复;等待期间的第二次编辑也在', async () => {
    const save = holdAck()
    append('local')
    const flushing = useDbStore.getState().flushAll()
    await save.committed
    const reading = useDbStore.getState().reloadByPath('T.db')
    await settle()
    append('second')
    save.answer()
    await Promise.all([flushing, reading])
    expect(shown()).toEqual(['r1', 'local', 'second'])
    await useDbStore.getState().flushAll(true)
    expect(stored()).toEqual(['r1', 'local', 'second'])
  })

  it('重读先发出、保存后开始:读到的已含这批改动,不重复', async () => {
    let deliver!: () => void
    readDatabase.mockImplementationOnce(async () => {
      await new Promise<void>((r) => { deliver = r })
      return { status: 'ok' as const, path: 'T.db', data: structuredClone(disk), version }
    })
    append('local')
    const reading = useDbStore.getState().reloadByPath('T.db')
    const save = holdAck()
    const flushing = useDbStore.getState().flushAll()
    await save.committed
    deliver()
    await settle()
    save.answer()
    await Promise.all([flushing, reading])
    expect(shown()).toEqual(['r1', 'local'])
    await useDbStore.getState().flushAll(true)
    expect(stored()).toEqual(['r1', 'local'])
  })

  it('两次外部重读同时回来:没落盘的改动只重放一次', async () => {
    append('local')
    await Promise.all([useDbStore.getState().reloadByPath('T.db'), useDbStore.getState().reloadByPath('T.db')])
    expect(shown()).toEqual(['r1', 'local'])
  })

  it('直接重读(「重试」按钮)也留着没落盘的改动,之后照样落盘', async () => {
    append('local')
    await useDbStore.getState().reload('T.db', 'T.db')
    expect(shown()).toEqual(['r1', 'local'])
    await useDbStore.getState().flushAll(true)
    expect(stored()).toEqual(['r1', 'local'])
  })

  it('保存失败:等着的重读能结束,改动留着,重试后落盘一次', async () => {
    let fail!: () => void
    writeDatabaseCas.mockImplementationOnce(() => new Promise((_, no) => { fail = () => no(new Error('Disk full')) }))
    append('local')
    const flushing = useDbStore.getState().flushAll()
    const reading = useDbStore.getState().reloadByPath('T.db')
    await settle()
    fail()
    await Promise.all([flushing, reading])
    expect(shown()).toEqual(['r1', 'local'])
    await useDbStore.getState().flushAll(true)
    expect(stored()).toEqual(['r1', 'local'])
  })

  it('保存撞上别人的写入、同时有外部重读:都能结束,两边的行各一份', async () => {
    append('local')
    disk = { ...disk, rows: [...disk.rows, row('remote', 'remote')] }; bump()
    const save = holdAck()
    const flushing = useDbStore.getState().flushAll()
    await save.committed
    const reading = useDbStore.getState().reloadByPath('T.db')
    await settle()
    save.answer()
    await Promise.all([flushing, reading])
    expect(shown()).toEqual(['r1', 'remote', 'local'])
    expect(stored()).toEqual(['r1', 'remote', 'local'])
  })

  it('等保存期间条目被清场(改名):不再去旧路径读', async () => {
    const save = holdAck()
    append('local')
    const flushing = useDbStore.getState().flushAll()
    await save.committed
    const reading = useDbStore.getState().reloadByPath('T.db')
    await settle()
    useDbStore.getState().dropByPath('T.db')
    const reads = readDatabase.mock.calls.length
    save.answer()
    await Promise.all([flushing, reading])
    expect(readDatabase.mock.calls.length).toBe(reads)
    expect(useDbStore.getState().entries['T.db'].status).toBe('missing')
  })

  it('切库后:旧库没应答的保存不拖住新库的重读,也不改新库的内容', async () => {
    const { usePageStore } = await import('./pageStore')
    usePageStore.setState({ vaultRoot: '/A' })
    await useDbStore.getState().reload('T.db', 'T.db')
    const save = holdAck()
    append('local')
    const flushing = useDbStore.getState().flushAll()
    await save.committed
    const oldReading = useDbStore.getState().reloadByPath('T.db')
    await settle()
    usePageStore.setState({ vaultRoot: '/B' })
    disk = { ...base(), name: 'B' }; bump()
    await useDbStore.getState().reload('T.db', 'T.db')
    await useDbStore.getState().reloadByPath('T.db') // 旧保存还挂着,这里不能等它
    append('B')
    save.answer()
    await Promise.all([flushing, oldReading])
    expect(shown()).toEqual(['r1', 'B'])
    await useDbStore.getState().flushAll(true)
    expect(disk.name).toBe('B')
    expect(stored()).toEqual(['r1', 'B'])
    usePageStore.setState({ vaultRoot: null })
  })
})

it('parks expired-account database edits and replays them only for the same account and root', async () => {
  const { usePageStore } = await import('./pageStore')
  const ref: OnlineVaultRef = { kind: 'online', account: 'A', vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'Notes' }
  const records = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() { return records.size }, key: (i: number) => [...records.keys()][i],
    getItem: (k: string) => records.get(k) ?? null, setItem: (k: string, v: string) => records.set(k, v),
    removeItem: (k: string) => records.delete(k),
  })
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    disk = base()
    usePageStore.setState({ vaultRoot: 'cloud://v', onlineVault: ref })
    await useDbStore.getState().reload('T.db', 'T.db')
    useDbStore.getState().mutate('T.db', (d) => ({ ...d, rows: [...d.rows, row('pending', 'offline edit')] }))
    writeDatabaseCas.mockRejectedValueOnce(new Error('account_changed'))
    await expect(useDbStore.getState().flushAll(true, true)).resolves.toBeUndefined()
    usePageStore.setState({ vaultRoot: '/Notes', onlineVault: null })
    expect(warning).toHaveBeenCalledOnce()
    for (const [account, root] of [['B', 'cloud://v'], ['A', 'cloud://other']]) {
      usePageStore.setState({ vaultRoot: root, onlineVault: { ...ref, account } })
      await useDbStore.getState().reload('T.db', 'T.db')
      await useDbStore.getState().flushAll(true)
      expect(disk.rows.map((r) => r.id)).toEqual(['r1'])
    }
    disk.rows.push(row('external', 'edit while unplugged'))
    bump()
    usePageStore.setState({ vaultRoot: 'cloud://v', onlineVault: ref })
    await vi.waitFor(() => expect(useDbStore.getState().entries['T.db']?.data?.rows.map((r) => r.id)).toEqual(['r1', 'external', 'pending']))
    await useDbStore.getState().flushAll(true)
    expect(disk.rows.map((r) => r.id)).toEqual(['r1', 'external', 'pending'])
  } finally {
    usePageStore.setState({ vaultRoot: null, onlineVault: null })
    warning.mockRestore()
    vi.unstubAllGlobals()
  }
})

describe('dbStore late reads and invalidation', () => {
  const get = useDbStore.getState
  const path = 'tables/T.db', page = 'notes/n.md', bare = 'T.db', relative = fileReferenceKey(page, path)
  const moved = 'archive/M.db'
  const original = { ...base(), tableId: 'original' }
  const other = { ...base(), name: 'Other', tableId: 'other' }
  const files = new Map<string, DbFile>()
  const edit = (name: string) => (data: DbFile) => ({ ...data, name })

  function gate() {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    return { wait, release }
  }

  // No version ticket on local reads, so a misdirected write would recreate or overwrite the file.
  function read(from: string, ref: string): DbReadResult {
    const p = from === page && files.has('notes/' + ref) ? 'notes/' + ref : ref === bare ? path : ref
    const data = files.get(p)
    return data ? { status: 'ok', path: p, data: structuredClone(data) } : { status: 'missing' }
  }

  function delayRead(result?: DbReadResult) {
    const g = gate()
    readDatabase.mockImplementationOnce(async (from, ref) => {
      const reply = result ?? read(from, ref)
      await g.wait
      return reply
    })
    return g.release
  }

  function move() {
    files.set(moved, files.get(path)!)
    files.delete(path)
    pathGone(path, 'file', moved)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    useDbStore.setState({ entries: {} })
    vi.clearAllMocks()
    files.clear()
    files.set(path, original)
    readDatabase.mockImplementation(async (from, ref) => read(from, ref))
    writeDatabase.mockImplementation(async (p, data) => { files.set(p, structuredClone(data)) })
  })
  afterEach(() => {
    useDbStore.setState({ entries: {} })
    readDatabase.mockReset()
    writeDatabase.mockReset()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps a page reference bound to the edited table when a different table answers late', async () => {
    await get().load(page, path)
    await get().load(page, bare)
    files.set('notes/' + path, other)
    const release = delayRead()
    const reading = get().reload(page, path)
    files.delete('notes/' + path)
    get().mutate(bare, edit('first'))
    release()
    expect.soft(await reading).toBe(false)
    expect.soft(get().entries[relative]).toMatchObject({ path, needsRefresh: true, data: edit('first')(original) })
    get().mutate(relative, edit('last'))
    await get().flushAll(true)
    const mine = edit('last')(original)
    expect.soft(writeDatabase.mock.calls).toEqual([[path, mine]])
    expect.soft([...files]).toEqual([[path, mine]])
    expect(get().entries[relative]).toBe(get().entries[bare])
    expect(get().entries[relative]).toMatchObject({ status: 'ok', path, data: mine })
  })

  it('checks the table ID before reusing a newly loaded entry at the same path', async () => {
    files.set(path, other)
    const release = delayRead()
    const loading = get().load(path, path)
    files.set(path, original)
    await get().load(page, bare)
    get().mutate(bare, edit('mine'))
    files.set(path, other)
    release()
    await loading
    const saved = await get().flushAll(true).then(() => true, () => false)
    expect.soft(saved).toBe(false)
    expect.soft(writeDatabase).not.toHaveBeenCalled()
    expect.soft(files.get(path)).toEqual(other)
    expect(get().entries[path]).toMatchObject({ status: 'ok', path, data: edit('mine')(original), needsRefresh: true })
    expect(get().entries[bare]).toBe(get().entries[path])
  })

  it('limits a late missing result to the requesting key after a path is reused', async () => {
    await get().load(path, path)
    get().dropByPath(path)
    files.delete(path)
    const release = delayRead()
    const reading = get().reload(path, path)
    files.set(path, other)
    await get().load(page, bare)
    await get().load(page, path)
    const fresh = get().entries[bare]
    release()
    expect(await reading).toBe(false)
    expect(get().entries[path].status).toBe('missing')
    expect(files.get(path)).toEqual(other)
    expect(writeDatabase).not.toHaveBeenCalled()
    for (const key of [bare, relative, fresh.identity!]) expect(get().entries[key]).toBe(fresh)
    expect(fresh).toMatchObject({ status: 'ok', path, data: other })
  })

  it('reuses a healthy table when a new reference returns corrupt late', async () => {
    const release = delayRead({ status: 'corrupt', path, message: 'invalid' })
    const reading = get().reload(page, path, true)
    await get().load(path, path)
    const healthy = get().entries[path]
    release()
    expect(await reading).toBe(false)
    expect(files.get(path)).toEqual(original)
    expect(writeDatabase).not.toHaveBeenCalled()
    expect(get().entries[relative]).toBe(healthy)
    expect(get().entries[path]).toBe(healthy)
    expect(healthy).toMatchObject({ status: 'ok', path, data: original })
  })

  it('keeps a moved table when the old basename is missing during a save', async () => {
    await get().load(page, bare)
    const g = gate()
    writeDatabase.mockImplementationOnce(async (p, data) => { files.set(p, data); await g.wait })
    get().mutate(bare, edit('mine'))
    const saving = get().flushAll(true)
    move()
    const reading = get().reload(page, bare)
    await vi.advanceTimersByTimeAsync(0)
    const pending = get().entries[moved]
    g.release()
    await saving
    expect(await reading).toBe(false)
    const mine = edit('mine')(original)
    expect([...files]).toEqual([[moved, mine]])
    expect(writeDatabase.mock.calls).toEqual([[path, mine]])
    expect.soft(get().entries[moved]).toMatchObject({ status: 'ok', path: moved, data: mine })
    expect(get().entries[bare]).toBe(get().entries[moved])
    expect(pending.needsRefresh).toBe(true)
    expect(readDatabase).toHaveBeenCalledTimes(2)
  })

  it('returns a failed calendar read before the outstanding save answers', async () => {
    const io = await import('./humanCalendarIo'), cal = io.HUMAN_CAL, g = gate()
    const readCal = vi.spyOn(io, 'readHumanCal').mockResolvedValue({ status: 'missing', reason: 'absent' })
      .mockResolvedValueOnce({ status: 'ok', path: cal, data: base(), version: 'v1' })
    const writeCal = vi.spyOn(io, 'writeHumanCalCas').mockImplementation(async data => {
      files.set(cal, data)
      await g.wait
      return { ok: true, version: 'v2' }
    })
    await get().load(cal, cal)
    get().mutate(cal, edit('mine'))
    const saving = get().flushAll(true)
    const done = vi.fn()
    const reading = get().reload(cal, cal).then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(done).toHaveBeenCalledWith(false)
    g.release()
    await Promise.all([saving, reading])
    const mine = edit('mine')(base())
    expect(files.get(cal)).toEqual(mine)
    expect(writeCal.mock.calls).toEqual([[mine, 'v1']])
    expect.soft(readCal).toHaveBeenCalledTimes(2)
    expect(get().entries[cal]).toMatchObject({ status: 'ok', data: mine, version: 'v2' })
  })

  it('skips publishing when dropping a path with no remaining entries', async () => {
    await get().load(path, path)
    move()
    const entries = get().entries, changed = vi.fn()
    const unsubscribe = useDbStore.subscribe(changed)
    get().dropByPath(path)
    unsubscribe()
    expect([...files]).toEqual([[moved, original]])
    expect(writeDatabase).not.toHaveBeenCalled()
    expect(get().entries[moved]).toMatchObject({ status: 'ok', path: moved, data: original })
    expect.soft(changed).not.toHaveBeenCalled()
    expect(get().entries).toBe(entries)
  })

  it('keeps pending calendar edits across account changes without a vault root', async () => {
    const { usePageStore } = await import('./pageStore')
    const io = await import('./humanCalendarIo'), cal = io.HUMAN_CAL
    const vault: OnlineVaultRef = { kind: 'online', account: 'A', vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'Notes' }
    vi.spyOn(io, 'readHumanCal').mockResolvedValue({ status: 'ok', path: cal, data: base(), version: 'v1' })
    const writeCal = vi.spyOn(io, 'writeHumanCalCas').mockImplementation(async data => {
      files.set(cal, data)
      return { ok: true, version: 'v2' }
    })
    usePageStore.setState({ vaultRoot: null, onlineVault: vault })
    try {
      await get().load(cal, cal)
      const gen = get().gen
      get().mutate(cal, edit('mine'))
      usePageStore.setState({ onlineVault: { ...vault, account: 'B' } })
      await get().flushAll(true)
      const mine = edit('mine')(base())
      expect.soft(get().gen).toBe(gen)
      expect.soft(writeCal.mock.calls).toEqual([[mine, 'v1']])
      expect.soft(files.get(cal)).toEqual(mine)
      expect(get().entries[cal]).toMatchObject({ status: 'ok', data: mine, version: 'v2' })
    } finally {
      usePageStore.setState({ onlineVault: null })
    }
  })
})
