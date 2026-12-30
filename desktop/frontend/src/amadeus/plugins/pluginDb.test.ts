import { beforeEach, describe, it, expect, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import type { PluginAppApi } from './types'
import { MUTATE_DB_RETRIES, mutateDbCas, type MutateDbApi } from './pluginDb'

const db = (rows: DbFile['rows']): DbFile => ({ version: 1, name: 'T', columns: [{ id: 'c1', name: '名称', type: 'text' }], rows })

/** 假桥:磁盘 + 版本票据;`interfere` 可在某次读之后偷偷改磁盘(模拟别人写入)。 */
function fakeApi(initial: DbFile, opts: { interfere?: (attempt: number, disk: DbFile) => DbFile | null; noCas?: boolean; corrupt?: boolean } = {}) {
  let disk = structuredClone(initial)
  let version = 'v0'
  let reads = 0
  const writes: DbFile[] = []
  const api: MutateDbApi = {
    readDatabase: vi.fn(async () => {
      if (opts.corrupt) return { status: 'corrupt' as const }
      const snap = { status: 'ok' as const, path: 'T.db', data: structuredClone(disk), version }
      const alt = opts.interfere?.(reads++, disk)
      if (alt) { disk = alt; version = `${version}+` } // 读完之后别人写了一版
      return snap
    }),
    ...(opts.noCas ? {} : {
      writeDatabaseCas: vi.fn(async (_p: string, data: DbFile, base: string) => {
        if (base !== version) return { ok: false, version }
        disk = structuredClone(data); version = `${version}w`
        writes.push(data)
        return { ok: true, version }
      }),
    }),
  }
  return { api, get disk() { return disk }, writes }
}
const addCol = (d: DbFile): DbFile => ({ ...d, columns: [...d.columns, { id: 'c2', name: '备注', type: 'text' }] })

describe('mutateDbCas', () => {
  it('暂时读不到时不报告文件缺失，也不调用修改函数', async () => {
    const f = fakeApi(db([]))
    f.api.readDatabase = async () => ({ status: 'missing', reason: 'unknown' })
    const fn = vi.fn(addCol)
    expect(await mutateDbCas(f.api, 'T.db', fn)).toEqual({ ok: false, error: 'could not read database file' })
    expect(fn).not.toHaveBeenCalled()
    expect(f.writes).toHaveLength(0)
  })

  it('正常路:读 → fn → CAS 写一次,rows 原样', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]))
    const r = await mutateDbCas(f.api, 'T.db', addCol)
    expect(r).toEqual({ ok: true })
    expect(f.writes).toHaveLength(1)
    expect(f.disk.columns.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(f.disk.rows).toEqual([{ id: 'r1', cells: { c1: '甲' } }])
  })

  it('tableId is host-owned: what is on disk is written back whatever fn returns', async () => {
    const f = fakeApi({ ...db([]), tableId: 'T1' })
    expect(await mutateDbCas(f.api, 'T.db', ({ tableId: _t, ...rest }) => addCol(rest as DbFile))).toEqual({ ok: true })
    expect(f.disk.tableId).toBe('T1')
    expect(await mutateDbCas(f.api, 'T.db', (d) => ({ ...d, tableId: 'T2' }))).toEqual({ ok: true })
    expect(f.disk.tableId).toBe('T1')
    const g = fakeApi(db([]))
    expect(await mutateDbCas(g.api, 'T.db', (d) => ({ ...d, tableId: 'forged' }))).toEqual({ ok: true })
    expect(g.disk).not.toHaveProperty('tableId')
  })

  it('读与写之间别人加了一行 → 第一次 CAS 撞版本 → 重读后重放 fn,那一行**不丢**', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]), {
      interfere: (attempt, disk) => (attempt === 0 ? { ...disk, rows: [...disk.rows, { id: 'r9', cells: { c1: '自动化加的' } }] } : null),
    })
    const r = await mutateDbCas(f.api, 'T.db', addCol)
    expect(r).toEqual({ ok: true })
    expect(f.api.readDatabase).toHaveBeenCalledTimes(2)
    expect(f.disk.rows.map((x) => x.id)).toEqual(['r1', 'r9']) // 整文件覆盖会把 r9 盖掉
    expect(f.disk.columns.map((c) => c.id)).toEqual(['c1', 'c2'])
  })

  it.each(['T2', undefined])('冲突重读时原表 T1 的 tableId 变为 %s，停止重放', async tableId => {
    const replacement = tableId ? { ...db([]), tableId } : db([])
    const f = fakeApi({ ...db([]), tableId: 'T1' }, { interfere: attempt => attempt === 0 ? replacement : null })
    const fn = vi.fn(addCol)
    const result = await mutateDbCas(f.api, 'T.db', fn)
    expect(f.api.readDatabase).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(f.api.writeDatabaseCas).toHaveBeenCalledTimes(1)
    expect(f.disk).toEqual(replacement)
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/table/i) })
  })

  it('首次读取没有 tableId，冲突后仍按路径重试并保留后来分配的标识', async () => {
    const f = fakeApi(db([]), { interfere: (attempt, disk) => attempt === 0 ? { ...disk, tableId: 'T1' } : null })
    const fn = vi.fn(addCol)
    expect(await mutateDbCas(f.api, 'T.db', fn)).toEqual({ ok: true })
    expect(fn).toHaveBeenCalledTimes(2)
    expect(f.disk.tableId).toBe('T1')
  })

  it('写入已落盘但回执抛错，返回失败且不重放追加操作', async () => {
    const f = fakeApi(db([]))
    const write = f.api.writeDatabaseCas!
    f.api.writeDatabaseCas = async (path, data, version) => {
      await write(path, data, version)
      throw new Error('write acknowledgement lost')
    }
    const fn = vi.fn((d: DbFile) => ({ ...d, rows: [...d.rows, { id: 'r1', cells: {} }] }))
    await expect(mutateDbCas(f.api, 'T.db', fn)).resolves.toEqual({ ok: false, error: 'write acknowledgement lost' })
    expect(fn).toHaveBeenCalledTimes(1)
    expect(f.api.readDatabase).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
    expect(f.disk.rows.map(r => r.id)).toEqual(['r1'])
  })

  it('重试耗尽仍撞 → conflict:true,最后磁盘是别人的版本、没有半截写入', async () => {
    const f = fakeApi(db([]), { interfere: () => ({ ...db([]), name: 'busy' }) })
    const fn = vi.fn(addCol)
    const r = await mutateDbCas(f.api, 'T.db', fn)
    expect(fn).toHaveBeenCalledTimes(4)
    expect(r.ok).toBe(false)
    expect(r.conflict).toBe(true)
    expect(f.writes).toHaveLength(0)
  })

  it('fn 返回 null → 不写(幂等升级「已是最新」)', async () => {
    const f = fakeApi(db([]))
    const r = await mutateDbCas(f.api, 'T.db', () => null)
    expect(r).toEqual({ ok: true })
    expect(f.writes).toHaveLength(0)
  })

  it('宿主认为 corrupt → fn 根本不被调用,corrupt:true', async () => {
    const f = fakeApi(db([]), { corrupt: true })
    const fn = vi.fn(addCol)
    const r = await mutateDbCas(f.api, 'T.db', fn)
    expect(r.ok).toBe(false)
    expect(r.corrupt).toBe(true)
    expect(fn).not.toHaveBeenCalled()
  })

  it('宿主没有 CAS 写口时拒绝，绝不退化成无票据覆盖', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: {} }]), { noCas: true })
    const r = await mutateDbCas(f.api, 'T.db', addCol)
    expect(r.ok).toBe(false)
    expect(f.disk.columns).toHaveLength(1)
  })

  it('非 .db 路径 / 桥缺席 → 拒绝', async () => {
    const f = fakeApi(db([]))
    expect((await mutateDbCas(f.api, 'a.md', addCol)).ok).toBe(false)
    expect((await mutateDbCas(undefined, 'T.db', addCol)).ok).toBe(false)
  })

  it('fn 拿到的是副本:改了入参对象也不影响磁盘(纯函数纪律)', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]))
    await mutateDbCas(f.api, 'T.db', (d) => { d.rows[0].cells.c1 = '改了'; return null })
    expect(f.disk.rows[0].cells.c1).toBe('甲')
  })
})

describe('mutateDbCas 的在途吊销闸(isLive)', () => {
  const REVOKED = { ok: false, error: 'plugin disabled mid-flight' }

  it('读之后被吊销(读盘是异步的)→ fn 根本不被调用,一字未写', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]))
    let live = true
    const fn = vi.fn(addCol)
    const api: MutateDbApi = { ...f.api, readDatabase: async (a, b) => { const r = await f.api.readDatabase(a, b); live = false; return r } }
    expect(await mutateDbCas(api, 'T.db', fn, MUTATE_DB_RETRIES, () => live)).toEqual(REVOKED)
    expect(fn).not.toHaveBeenCalled()
    expect(f.writes).toHaveLength(0)
  })

  it('fn 跑完、写之前被吊销 → 不发起写(禁用后的插件改不动用户文件)', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]))
    let live = true
    const r = await mutateDbCas(f.api, 'T.db', (d) => { live = false; return addCol(d) }, MUTATE_DB_RETRIES, () => live)
    expect(r).toEqual(REVOKED)
    expect(f.writes).toHaveLength(0)
    expect(f.disk.columns.map((c) => c.id)).toEqual(['c1'])
  })

  it('CAS 冲突重读那一圈里被吊销 → 停在重读处,不再重放 fn', async () => {
    let live = true
    const f = fakeApi(db([]), { interfere: (attempt, disk) => (attempt === 0 ? { ...disk, name: 'busy' } : null) })
    const read = f.api.readDatabase
    f.api.readDatabase = async (p, ref) => {
      const r = await read(p, ref)
      if (r.status === 'ok' && r.version !== 'v0') live = false
      return r
    }
    const fn = vi.fn(addCol)
    expect(await mutateDbCas(f.api, 'T.db', fn, MUTATE_DB_RETRIES, () => live)).toEqual(REVOKED)
    expect(read).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(f.writes).toHaveLength(0)
  })

  it('写已经提交之后才被吊销 → 仍 ok,落盘的那次**不回滚**(写后不许再补一次判活)', async () => {
    const f = fakeApi(db([{ id: 'r1', cells: { c1: '甲' } }]))
    let live = true
    const api: MutateDbApi = {
      ...f.api,
      writeDatabaseCas: async (path, data, base) => { const w = await f.api.writeDatabaseCas!(path, data, base); live = false; return w },
    }
    expect(await mutateDbCas(api, 'T.db', addCol, MUTATE_DB_RETRIES, () => live)).toEqual({ ok: true })
    expect(f.disk.columns.map((c) => c.id)).toEqual(['c1', 'c2'])
  })

  it('缺省(不传 isLive)恒活:非插件调用方 / 纯逻辑单测不受影响', async () => {
    const f = fakeApi(db([]))
    expect(await mutateDbCas(f.api, 'T.db', addCol)).toEqual({ ok: true })
    expect(f.writes).toHaveLength(1)
  })
})

const file = 'T.db'
const bridge = () => fakeApi(db([])).api
let current = bridge()
// 手机端的代理对象始终相同，每次取方法时才选择当前桥。
vi.mock('../api', () => ({ amadeus: new Proxy({}, { get: (_, key) => Reflect.get(current, key) }) }))
const { usePluginStore } = await import('./pluginStore')
const { usePageStore } = await import('../store/pageStore')

const online = (account: string): OnlineVaultRef => ({
  kind: 'online', account, vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'V',
})
const changed = { ok: false, error: expect.stringMatching(/vault/i) }
const edit = (db: DbFile) => ({ ...db, name: 'Edited' })

describe('pluginStore 里的 ctx.app.mutateDb', () => {
  let mutate: NonNullable<PluginAppApi['mutateDb']>
  beforeEach(() => {
    current = bridge()
    usePageStore.setState({ vaultRoot: '/vault', onlineVault: null })
    usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
    usePluginStore.getState().init([{
      id: 'db-test', name: 'db-test', version: '0',
      setup(ctx) { mutate = ctx.app.mutateDb! },
    }])
  })

  it.each(['cloud://v', null])('读盘期间库根变为 %s，不调用回调，不向任何库写入', async vaultRoot => {
    const first = current
    const fn = vi.fn(edit)
    const pending = mutate(file, fn)
    current = bridge()
    usePageStore.setState({ vaultRoot })
    const result = await pending
    expect(first.readDatabase).toHaveBeenCalledTimes(1)
    expect(fn).not.toHaveBeenCalled()
    expect(first.writeDatabaseCas).not.toHaveBeenCalled()
    expect(current.writeDatabaseCas).not.toHaveBeenCalled()
    expect(result).toEqual(changed)
  })

  it('回调期间在线库换账号但库根相同，写入前停止', async () => {
    usePageStore.setState({ vaultRoot: 'cloud://v', onlineVault: online('a') })
    const first = current
    const result = await mutate(file, db => {
      current = bridge()
      usePageStore.setState({ onlineVault: online('b') })
      return edit(db)
    })
    expect(first.writeDatabaseCas).not.toHaveBeenCalled()
    expect(current.writeDatabaseCas).not.toHaveBeenCalled()
    expect(result).toEqual(changed)
  })

  it('等待冲突回执时换库，不在新库重读或重放', async () => {
    const first = current
    vi.mocked(first.writeDatabaseCas!).mockImplementationOnce(async () => {
      current = bridge()
      usePageStore.setState({ vaultRoot: '/other' })
      return { ok: false, version: 'v1' }
    })
    const fn = vi.fn(edit)
    const result = await mutate(file, fn)
    expect(first.writeDatabaseCas).toHaveBeenCalledTimes(1)
    expect(current.readDatabase).not.toHaveBeenCalled()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(current.writeDatabaseCas).not.toHaveBeenCalled()
    expect(result).toEqual(changed)
  })

  it('调用时库根为 null，读盘期间首次挂载可以写入', async () => {
    usePageStore.setState({ vaultRoot: null })
    const pending = mutate(file, edit)
    usePageStore.setState({ vaultRoot: '/vault' })
    expect(await pending).toEqual({ ok: true })
    expect(current.writeDatabaseCas).toHaveBeenCalledTimes(1)
  })
})
