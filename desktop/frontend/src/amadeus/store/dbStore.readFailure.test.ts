import { afterEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { DbReadResult } from '@amadeus-shared/ipc'
const onPathGone = vi.hoisted(() => vi.fn<typeof import('./pageStore').onNotePathGone>())
vi.mock('./pageStore', async () => {
  const { createStore } = await import('zustand/vanilla')
  return { onNotePathGone: onPathGone, usePageStore: createStore(() => ({ vaultRoot: '/vault' })) }
})
vi.mock('./automationKick', () => ({ kickAutomation: () => {} }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
it('does not replay pending append onto an already edited entry after failed external reload', async () => {
  vi.useFakeTimers(); vi.resetModules()
  const base = { version: 1, name: 'db', columns: [], rows: [] as Array<{ id: string; cells: {} }> }
  let reads = 0
  let committed: any
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    readDatabase: async () => { if (++reads > 1) throw new Error('temporary read failure'); return { status: 'ok', path: 'data.db', data: structuredClone(base), version: 'base-v1' } },
    writeDatabaseCas: async (_path: string, data: any) => { committed = structuredClone(data); return { ok: true, version: 'v2' } },
  } })
  const { useDbStore } = await import('./dbStore')
  await useDbStore.getState().load('data.db', 'data.db')
  useDbStore.getState().mutate('data.db', d => ({ ...d, rows: [...d.rows, { id: 'one-user-append', cells: {} }] }))
  await useDbStore.getState().reloadByPath('data.db')
  await useDbStore.getState().flushAll(true)
  expect(committed.rows.map((r: any) => r.id)).toEqual(['one-user-append'])
})
it('重读发出以后本机写成功了一次:晚到的旧内容不盖住界面', async () => {
  vi.useFakeTimers(); vi.resetModules()
  let disk: any = { version: 1, name: 'db', columns: [], rows: [] }, version = 1
  let release: (() => void) | null = null, hold = false
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    readDatabase: async () => {
      const r = { status: 'ok', path: 'data.db', data: structuredClone(disk), version: `v${version}` }
      if (hold) { hold = false; await new Promise<void>((done) => { release = done }) }
      return r
    },
    writeDatabaseCas: async (_path: string, data: any) => { disk = structuredClone(data); return { ok: true, version: `v${++version}` } },
  } })
  const { useDbStore } = await import('./dbStore')
  const rows = () => useDbStore.getState().entries['data.db'].data!.rows.length
  await useDbStore.getState().load('data.db', 'data.db')
  hold = true
  const late = useDbStore.getState().reloadByPath('data.db')
  useDbStore.getState().mutate('data.db', (d) => ({ ...d, rows: [...d.rows, { id: 'one', cells: {} }] }))
  await useDbStore.getState().flushAll(true)
  release!(); await late
  expect(rows()).toBe(1)
  expect(useDbStore.getState().entries['data.db'].version).toBe('v2')
})

const file = 'data.db'
const row = (id: string) => ({ id, cells: {} })
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function fixture(plain = false) {
  vi.useFakeTimers()
  vi.resetModules()
  const disk = new Map<string, DbFile>()
  const versions = new Map<string, string>()
  const failures = new Map<string, 'unknown' | 'missing' | 'corrupt' | 'mismatch' | 'throw' | 'write' | 'conflict' | 'lockReadOnce'>()
  const readDatabase = vi.fn(async (path: string): Promise<DbReadResult> => {
    switch (failures.get(path)) {
      case 'unknown': return { status: 'missing', reason: 'unknown' }
      case 'missing': return { status: 'missing' }
      case 'mismatch': return { status: 'ok', path, data: { ...disk.get(path)!, tableId: 'other' }, version: 'other' }
      case 'corrupt': return { status: 'corrupt', path, message: 'invalid JSON' }
      case 'throw': throw new Error('read failed')
    }
    return { status: 'ok', path, data: structuredClone(disk.get(path)!), version: versions.get(path) }
  })
  const writeDatabase = vi.fn(async (path: string, data: DbFile) => { disk.set(path, structuredClone(data)) })
  const writeDatabaseCas = vi.fn(async (path: string, data: DbFile, base: string) => {
    const failure = failures.get(path)
    if (failure === 'write') throw new Error('write failed')
    if (failure === 'lockReadOnce') failures.delete(path)
    if (failure === 'lockReadOnce' || failure === 'unknown' || failure === 'throw') return { ok: false, version: '' }
    if (failure === 'conflict') versions.set(path, versions.get(path)! + '+')
    if (base !== versions.get(path)) return { ok: false, version: versions.get(path)! }
    disk.set(path, structuredClone(data))
    versions.set(path, base + '+')
    return { ok: true, version: base + '+' }
  })
  let quit!: () => Promise<void>
  const report = vi.fn()
  vi.stubGlobal('window', {
    addEventListener: () => {},
    amadeus: { readDatabase, writeDatabase, ...(!plain && { writeDatabaseCas, findDatabaseByTableId: vi.fn() }) },
    tangu: { onQuitSave: (cb: typeof quit) => { quit = cb }, reportOpenEditors: report },
  })
  const { setLocaleGlobal } = await import('../../i18n')
  setLocaleGlobal('zh')
  const { useDbStore, dbBusy, writePinnedDb } = await import('./dbStore')
  const { useNotifications } = await import('../../stores/notificationStore')
  const { usePageStore } = await import('./pageStore')
  usePageStore.setState({ vaultRoot: '/vault' })
  const get = useDbStore.getState
  const entry = (path = file) => get().entries[path]
  const edit = (id: string, path = file) => get().mutate(path, d => ({ ...d, rows: [...d.rows, row(id)] }))
  const open = async (path = file) => {
    disk.set(path, { version: 2, name: path, tableId: 't1', columns: [], rows: [] })
    versions.set(path, 'v1')
    await get().load(path, path)
    disk.set(path, { ...disk.get(path)!, rows: [row('external')] })
    versions.set(path, 'v2')
  }
  return {
    get, entry, edit, open, failures, readDatabase, writeDatabase, writeDatabaseCas, writePinnedDb, dbBusy, quit, report,
    move: (to: string) => {
      disk.set(to, disk.get(file)!)
      versions.set(to, versions.get(file)!)
      disk.delete(file)
      versions.delete(file)
      onPathGone.mock.calls.at(-1)![0](file, 'file', to)
    },
    stored: (path = file) => disk.get(path)!.rows.map(r => r.id),
    notices: () => useNotifications.getState().items,
    activate: useNotifications.getState().activate,
    remove: () => onPathGone.mock.calls.at(-1)![0](file, 'file', null),
    clear: () => useDbStore.setState({ entries: {} }),
    switchVault: () => usePageStore.setState({ vaultRoot: '/other' }),
  }
}

it.each(['absent', 'corrupt', 'unknown'] as const)('默认日历重读为 %s，待写内容、身份和提示保留到写入成功', async state => {
  const f = await fixture()
  const calendar = await import('./humanCalendarIo')
  const path = calendar.HUMAN_CAL
  const data: DbFile = { version: 2, name: 'Calendar', columns: [], rows: [] }
  const read = vi.spyOn(calendar, 'readHumanCal').mockResolvedValue({ status: 'ok', path, data, version: 'h1' })
  const write = vi.spyOn(calendar, 'writeHumanCalCas').mockRejectedValue(new Error('offline'))
  await f.get().load(path, path)
  f.edit('local', path)
  await tick(3500)
  const pending = f.entry(path)
  expect(pending.saveFailed).toBe(true)
  expect(f.notices()).toHaveLength(1)
  read.mockResolvedValue(state === 'corrupt' ? { status: 'corrupt', path, message: 'invalid' } : { status: 'missing', reason: state })
  expect(await f.get().reload(path, path)).toBe(false)
  expect(f.entry(path)).toBe(pending)
  write.mockResolvedValueOnce({ ok: false })
  await tick(3000)
  expect(f.entry(path)).toBe(pending)
  expect(f.notices()).toHaveLength(1)
  write.mockResolvedValue({ ok: true, version: 'h2' })
  await tick(3000)
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ rows: [row('local')] }), 'h1')
  expect(f.entry(path)).toMatchObject({ identity: pending.identity, version: 'h2', saveFailed: false })
  expect(f.dbBusy(path)).toBe(false)
  expect(f.notices()).toEqual([])
  await f.get().reload(path, path)
  expect(f.entry(path).status).toBe(state === 'absent' ? 'missing' : state === 'corrupt' ? 'corrupt' : 'ok')
})

it.each([['锁内读失败', ''], ['版本冲突', 'v2']])('%s后重读成功，外部行和本地追加各写一次', async (_, version) => {
  const f = await fixture()
  await f.open()
  if (!version) f.failures.set(file, 'lockReadOnce')
  f.edit('local')
  await tick(500)
  expect(await f.writeDatabaseCas.mock.results[0].value).toEqual({ ok: false, version })
  expect(f.readDatabase).toHaveBeenCalledTimes(2)
  expect(f.writeDatabaseCas.mock.calls.map(([, , version]) => version)).toEqual(['v1', 'v2'])
  expect(f.stored()).toEqual(['external', 'local'])
  expect(f.entry().data!.rows.map(r => r.id)).toEqual(['external', 'local'])
  expect(f.dbBusy(file)).toBe(false)
})

it.each([200, 600])('无 CAS 的写入期间又改一笔，等待 %i ms 后首笔完成，保留或补回防抖', async elapsed => {
  const f = await fixture(true)
  await f.open()
  await f.get().reload(file, file)
  let finish!: () => void
  f.writeDatabase.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  f.edit('first')
  await tick(500)
  f.edit('second')
  await tick(elapsed)
  expect(f.writeDatabase).toHaveBeenCalledOnce()
  finish()
  await tick((elapsed < 500 ? 500 - elapsed : 500) - 1)
  expect(f.writeDatabase).toHaveBeenCalledOnce()
  await tick(1)
  expect(f.writeDatabase).toHaveBeenCalledTimes(2)
  expect(f.stored()).toEqual(['external', 'first', 'second'])
  expect(f.dbBusy(file)).toBe(false)
})

it('CAS 写入回包不推迟新编辑已经排好的防抖', async () => {
  const f = await fixture()
  await f.open()
  await f.get().reload(file, file)
  const write = f.writeDatabaseCas.getMockImplementation()!
  let finish!: () => void
  f.writeDatabaseCas.mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => { finish = resolve })
    return write(...args)
  })
  f.edit('first')
  await tick(500)
  f.edit('second')
  await tick(200)
  finish()
  await tick(299)
  expect(f.stored()).toEqual(['external', 'first'])
  await tick(1)
  expect(f.stored()).toEqual(['external', 'first', 'second'])
})

it('确认落点时表移走，旧路径的迟到结果不能阻止按新路径确认再写', async () => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, 'missing')
  await f.get().reload(file, file)
  let finish!: (result: DbReadResult) => void
  f.readDatabase.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await tick(500)
  const moved = 'folder/moved.db'
  f.move(moved)
  finish({ status: 'missing' })
  await tick(499)
  expect(f.entry(moved).needsRefresh).toBe(true)
  expect(f.writeDatabaseCas).not.toHaveBeenCalled()
  await tick(1)
  expect(f.readDatabase).toHaveBeenLastCalledWith(moved, moved)
  expect(f.writeDatabaseCas.mock.calls.map(([path]) => path)).toEqual([moved])
  expect(f.stored(moved)).toEqual(['external', 'local'])
  expect(f.dbBusy(moved)).toBe(false)
})

it.each(['remove', 'switchVault'] as const)('写入中 %s，迟到的失败不再安排保存或提示', async action => {
  const f = await fixture()
  await f.open()
  let fail!: (error: Error) => void
  f.writeDatabaseCas.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  f.edit('local')
  await tick(500)
  f[action]()
  fail(new Error('write failed'))
  await tick(0)
  expect(vi.getTimerCount()).toBe(0)
  expect(f.notices()).toEqual([])
  expect(f.dbBusy(file)).toBe(false)
})

it('保存提示随落点确认状态原位换文案，状态不变的重试不重发', async () => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, 'write')
  await tick(3500)
  const [{ id, dedupeKey }] = f.notices()
  expect(f.notices()).toMatchObject([{ text: expect.stringContaining('正在重试') }])
  f.failures.set(file, 'missing')
  await f.get().reload(file, file)
  expect(f.notices()).toMatchObject([{ id, dedupeKey, count: 1, text: expect.stringContaining('请重试') }])
  const paused = f.notices()[0]
  await tick(3000)
  expect(f.notices()[0]).toBe(paused)
  f.failures.set(file, 'write')
  await f.get().reload(file, file)
  expect(f.notices()).toMatchObject([{ id, dedupeKey, count: 1, text: expect.stringContaining('正在重试') }])
  const retrying = f.notices()[0]
  await tick(3500)
  expect(f.notices()[0]).toBe(retrying)
  f.failures.clear()
  await tick(3000)
  expect(f.notices()).toEqual([])
})

it('冲突后暂时读不到，保留条目和票据，短暂失败自动恢复且只重放一次', async () => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  const before = f.entry()
  f.failures.set(file, 'unknown')
  await tick(1500)
  expect(f.entry()).toBe(before)
  expect(f.entry().needsRefresh).toBeFalsy()
  expect(f.entry().version).toBe('v1')
  expect(f.entry().data!.rows.map(r => r.id)).toEqual(['local'])
  expect(f.writeDatabaseCas).toHaveBeenCalledTimes(3)
  expect(f.dbBusy(file)).toBe(true)
  expect(f.stored()).toEqual(['external'])
  f.failures.clear()
  await tick(500)
  expect(f.stored()).toEqual(['external', 'local'])
  expect(f.dbBusy(file)).toBe(false)
  await tick(4000)
  expect(f.entry().saveFailed).toBeFalsy()
  expect(f.notices()).toEqual([])
})

it.each(['unknown', 'throw'] as const)('确认落点时遇到 %s，会定时再读，确认后才写', async failure => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, 'missing')
  await f.get().reloadByPath(file)
  expect(f.entry().needsRefresh).toBe(true)
  f.failures.set(file, failure)
  await tick(500)
  expect(f.writeDatabaseCas).not.toHaveBeenCalled()
  f.failures.clear()
  await tick(500)
  expect(f.stored()).toEqual(['external', 'local'])
  expect(f.writeDatabaseCas).toHaveBeenCalledOnce()
})

it.each(['missing', 'corrupt', 'mismatch'] as const)('按当前路径确认 %s，暂停定时读取，不写入', async state => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, state)
  await f.get().reloadByPath(file)
  await tick(4000)
  expect(f.readDatabase).toHaveBeenCalledTimes(3)
  expect(f.writeDatabaseCas).not.toHaveBeenCalled()
  expect(f.entry().needsRefresh).toBe(true)
  expect(f.notices()).toMatchObject([{ text: expect.stringContaining('请重试') }])
})

it.each(['unknown', 'write', 'conflict'] as const)('%s 从首次失败起三秒才提示一次，放慢重试，成功后收起', async failure => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, failure)
  await tick(3499)
  expect(f.notices()).toEqual([])
  expect(f.entry().saveFailed).toBeFalsy()
  await tick(1)
  expect(f.entry().saveFailed).toBe(true)
  expect(f.notices()).toMatchObject([{ sticky: true, level: 'warning', count: 1, dedupeKey: expect.any(String),
    text: expect.stringContaining(file), action: { label: '重试' } }])
  const writes = f.writeDatabaseCas.mock.calls.length
  await tick(2999)
  expect(f.writeDatabaseCas).toHaveBeenCalledTimes(writes)
  await tick(1)
  expect(f.writeDatabaseCas.mock.calls.length).toBeGreaterThan(writes)
  expect(f.notices()).toMatchObject([{ count: 1 }])
  expect(f.entry().saveFailed).toBe(true)
  f.failures.clear()
  await tick(3000)
  expect(f.stored()).toEqual(['external', 'local'])
  expect(f.entry().saveFailed).toBeFalsy()
  expect(f.notices()).toEqual([])
})

it('两张表各有一条提示，按钮立即重试本表，新编辑仍按 500ms 保存', async () => {
  const f = await fixture()
  const other = 'other.db'
  for (const path of [file, other]) {
    await f.open(path)
    f.edit('local', path)
    f.failures.set(path, 'write')
  }
  await tick(3500)
  expect(new Set(f.notices().map(n => n.dedupeKey)).size).toBe(2)
  const notice = f.notices().find(n => n.text.includes(file))!
  f.writeDatabaseCas.mockClear()
  f.activate(notice.id)
  await tick(0)
  expect(f.writeDatabaseCas.mock.calls.map(([path]) => path)).toEqual([file])
  expect(f.notices()).toHaveLength(2)
  f.failures.clear()
  f.activate(notice.id)
  await tick(0)
  expect(f.notices()).toMatchObject([{ text: expect.stringContaining(other) }])
  expect(f.stored()).toEqual(['external', 'local'])
  f.edit('second', other)
  await tick(499)
  expect(f.stored(other)).toEqual(['external'])
  await tick(1)
  expect(f.stored(other)).toEqual(['external', 'local', 'second'])
  expect(f.notices()).toEqual([])
})

it.each(['remove', 'clear', 'switchVault', 'drop'] as const)('%s 撤销未保存提示和重试', async action => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, 'write')
  await tick(3500)
  expect(f.notices()).toHaveLength(1)
  if (action === 'drop') f.get().dropByPath(file)
  else f[action]()
  expect(f.notices()).toEqual([])
  f.writeDatabaseCas.mockClear()
  await tick(6000)
  expect(f.notices()).toEqual([])
  expect(f.writeDatabaseCas).not.toHaveBeenCalled()
})

it('退出问询不用推进时钟，仍报未保存，严格冲刷拦住切库，恢复后改动仍在', async () => {
  const f = await fixture()
  await f.open()
  f.edit('local')
  f.failures.set(file, 'unknown')
  const acknowledged = vi.fn()
  void f.quit().then(acknowledged)
  await tick(0)
  expect(acknowledged).toHaveBeenCalledOnce()
  expect(f.report.mock.calls).toEqual([[1]])
  expect(f.dbBusy(file)).toBe(true)
  await expect(f.get().flushAll(true)).rejects.toThrow(/could not be saved/)
  expect(f.entry().needsRefresh).toBeFalsy()
  expect(f.stored()).toEqual(['external'])
  f.failures.clear()
  await tick(500)
  expect(f.stored()).toEqual(['external', 'local'])
  expect(f.report.mock.calls).toEqual([[1], [0]])
})

it('未打开的绑定表读不到，返回 failed，既不计划也不写入', async () => {
  const f = await fixture()
  f.failures.set(file, 'unknown')
  const plan = vi.fn(() => null)
  expect(await f.writePinnedDb(file, plan, Date.now() + 1000)).toEqual({ status: 'failed' })
  expect(plan).not.toHaveBeenCalled()
  expect(f.writeDatabaseCas).not.toHaveBeenCalled()
})
