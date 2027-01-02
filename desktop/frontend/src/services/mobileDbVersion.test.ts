// 手机本机库的保存和冲突重放。只替换文件系统、页面上下文和自动化通知。
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import { textFingerprint } from '@amadeus-shared/writeConflict'

const file = 'T.db'
const abs = '/vault/T.db'
const files = new Map<string, string>()
const failures = { readFile: new Set<string>(), access: new Set<string>(), stat: new Set<string>() }
let directoryError = false
const ioError = () => Object.assign(new Error('The operation failed with an error.'), { code: 'OS-PLUG-FILE-0013' })
const contents = (p: string): string => {
  const text = files.get(p)
  if (text === undefined) throw Object.assign(new Error('Operation failed because file does not exist.'), { code: 'OS-PLUG-FILE-0008' })
  return text
}
const readFile = vi.fn(async (p: string) => {
  if (failures.readFile.has(p)) throw ioError()
  return contents(p)
})
const stat = vi.fn(async (p: string) => {
  if (failures.stat.has(p)) throw ioError()
  return { isDirectory: () => false, size: contents(p).length, mtimeMs: 1 }
})
const writeFile = vi.fn(async (p: string, text: string) => { files.set(p, text) })

vi.mock('path-browserify', async () => ({ default: (await import('node:path')).posix }))
vi.mock('../../../../mobile/src/amadeus/fsAdapter', () => ({
  fs: {
    readFile, writeFile, stat,
    async rename(from: string, to: string) {
      files.set(to, contents(from))
      files.delete(from)
    },
    async mkdir() {},
    async webUrl() { return '' },
    async access(p: string) {
      if (failures.access.has(p)) throw ioError()
      contents(p)
    },
    async readdir(dir: string, opts?: { withFileTypes: boolean }) {
      if (directoryError) throw ioError()
      const pre = dir + '/'
      const names = new Set([...files.keys()].filter(p => p.startsWith(pre)).map(p => p.slice(pre.length).split('/')[0]))
      return opts?.withFileTypes ? [...names].map(name => ({
        name, isFile: () => files.has(pre + name), isDirectory: () => !files.has(pre + name),
      })) : [...names]
    },
  },
}))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: () => {} }))
vi.mock('../amadeus/store/pageStore', async () => {
  const { createStore } = await import('zustand/vanilla')
  return { onNotePathGone: () => () => {}, usePageStore: createStore(() => ({ vaultRoot: '/vault', onlineVault: null })) }
})

// 变量路径让桌面的 tsc 无需加载手机专用依赖。amadeus/api 在导入时读取 window.amadeus。
const MOBILE_BRIDGE = '../../../../mobile/src/amadeus/mobileAmadeusBridge'
const { createMobileAmadeusBridge } = await import(/* @vite-ignore */ MOBILE_BRIDGE) as { createMobileAmadeusBridge(): AmadeusApi }
const bridge = createMobileAmadeusBridge()
vi.stubGlobal('window', { amadeus: bridge, addEventListener: vi.fn() })
const { useDbStore, pinnedWritesSupported, dbBusy } = await import('../amadeus/store/dbStore')
const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
afterAll(() => vi.unstubAllGlobals())
const state = useDbStore.getState
const row = (id: string) => ({ id, cells: { n: id } })
const table = (...ids: string[]): DbFile => ({
  version: 2, name: 'T', columns: [{ id: 'n', name: 'N', type: 'text' }], rows: ids.map(row),
})
const disk = (p = abs): DbFile => JSON.parse(files.get(p)!)
const values = (d: DbFile) => d.rows.map(r => [r.id, r.cells.n])
const ticket = () => textFingerprint(files.get(abs)!)
const append = (id: string) => (d: DbFile): DbFile => ({ ...d, rows: [...d.rows, row(id)] })
const edit = (d: DbFile): DbFile => ({
  ...d, rows: d.rows.map(r => r.id === 'r1' ? { ...r, cells: { ...r.cells, n: 'edited' } } : r),
})
const cas = (data: DbFile, base: string) => bridge.writeDatabaseCas!(file, data, base)

beforeEach(() => {
  files.clear()
  files.set(abs, JSON.stringify(table('r1')))
  for (const paths of Object.values(failures)) paths.clear()
  directoryError = false
  vi.clearAllMocks()
})
afterEach(() => {
  useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
})

it('打开后外部写入新增一行，用户改一格，文件和已打开的表各保留一次', async () => {
  await state().load(file, file)
  await bridge.writeTextFile(file, JSON.stringify(table('r1', 'elsewhere')))
  state().mutate(file, edit)
  await state().flushAll(true)
  const expected = [['r1', 'edited'], ['elsewhere', 'elsewhere']]
  expect(values(disk())).toEqual(expected)
  expect(values(state().entries[file].data!)).toEqual(expected)
  expect(state().entries[file].version).toBe(ticket())
})

it('连着两笔保存分别遇到外部改动，已提交的追加操作不重放', async () => {
  await state().load(file, file)
  for (const id of ['a', 'b']) {
    state().mutate(file, append(id))
    await bridge.writeTextFile(file, JSON.stringify(append('external-' + id)(disk())))
    await state().flushAll(true)
    expect(state().entries[file].version).toBe(ticket())
  }
  expect(disk().rows.map(r => r.id)).toEqual(['r1', 'external-a', 'a', 'external-b', 'b'])
})

// 卡在比对完、文件尚未落盘的时刻，让第二个写入者有机会进入。
function pauseWrite() {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => {
    writeFile.mockImplementationOnce(async (p, text) => {
      resolve()
      await gate
      files.set(p, text)
    })
  })
  return { started, release }
}
const nextTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0))

it('两座桥拿同一张票据并发调用 writeDatabaseCas，只有一笔成功', async () => {
  const other = createMobileAmadeusBridge()
  const base = ticket()
  for (const api of [bridge, other]) {
    expect(await api.readDatabase(file, file)).toMatchObject({ status: 'ok', version: base })
  }
  const first = table('first')
  const second = table('second')
  const results = await Promise.all([cas(first, base), other.writeDatabaseCas!(file, second, base)])
  expect(results.map(r => r.ok).sort()).toEqual([false, true])
  expect(writeFile).toHaveBeenCalledTimes(1)
  expect(disk()).toEqual(results[0].ok ? first : second)
  expect(results.map(r => r.version)).toEqual([ticket(), ticket()])
})

it.each(['writeDatabase', 'writeDatabaseCas'] as const)('%s 尚未落盘，另一座桥的另一种写法不能提前读取', async first => {
  const other = createMobileAmadeusBridge()
  await other.readDatabase(file, file)
  const base = ticket()
  const gate = pauseWrite()
  const plainFirst = first === 'writeDatabase'
  const saving = plainFirst ? bridge.writeDatabase(file, table('plain')) : cas(table('cas'), base)
  await gate.started
  readFile.mockClear()
  const queued = plainFirst ? other.writeDatabaseCas!(file, table('cas'), base) : other.writeDatabase(file, table('plain'))
  await nextTurn()
  const earlyReads = readFile.mock.calls.filter(([p]) => p === abs)
  const earlyWrites = writeFile.mock.calls.length
  gate.release()
  const [saved, result] = await Promise.all([saving, queued])
  expect(earlyReads).toHaveLength(0)
  expect(earlyWrites).toBe(1)
  if (plainFirst) {
    expect(result).toEqual({ ok: false, version: ticket() })
    expect(writeFile).toHaveBeenCalledTimes(1)
  } else {
    expect(saved).toMatchObject({ ok: true })
    expect(writeFile).toHaveBeenCalledTimes(2)
  }
  expect(disk()).toEqual(table('plain'))
})

it.each(['cas', 'plain'])('%s 写到一半，另一座桥的文本写须等锁再比对', async mode => {
  const other = createMobileAmadeusBridge()
  const base = ticket()
  const data = table('r1', 'mine')
  const gate = pauseWrite()
  const saving = mode === 'cas' ? cas(data, base) : bridge.writeDatabase(file, data)
  await gate.started
  const external = other.writeTextFile('./' + file, JSON.stringify(table('external')), { base })
  await nextTurn()
  gate.release()
  await saving
  expect(await external).toEqual({ ok: false, current: files.get(abs) })
  expect(writeFile).toHaveBeenCalledTimes(1)
  expect(disk()).toEqual(data)
})

it('保存中再编辑，另一笔写在两次保存之间提交', async () => {
  await state().load(file, file)
  state().mutate(file, append('first'))
  const gate = pauseWrite()
  const saving = state().flushAll()
  await gate.started
  state().mutate(file, append('second'))
  gate.release()
  await saving
  await bridge.writeTextFile(file, JSON.stringify(append('external')(disk())))
  await state().flushAll(true)
  expect(disk().rows.map(r => r.id)).toEqual(['r1', 'first', 'external', 'second'])
  expect(dbBusy(file)).toBe(false)
})

it('readFile 失败但 stat 成功，读取结果为 unknown，两种写法都不覆盖文件', async () => {
  const base = ticket()
  failures.readFile.add(abs)
  expect(await bridge.readDatabase(file, file)).toEqual({ status: 'missing', reason: 'unknown' })
  expect(stat).toHaveBeenCalledWith(abs)
  expect(await cas(table('replacement'), base)).toEqual({ ok: false, version: '' })
  await expect(bridge.writeDatabase(file, table('replacement'))).rejects.toMatchObject({ code: 'OS-PLUG-FILE-0013' })
  expect(writeFile).not.toHaveBeenCalled()
  expect(ticket()).toBe(base)
})

it('readFile 和 stat 都失败、父目录仍有文件，拒写且暂存编辑，恢复后重放', async () => {
  await state().load(file, file)
  const base = ticket()
  files.set(abs, JSON.stringify(table('r1', 'external')))
  failures.readFile.add(abs)
  failures.stat.add(abs)
  expect(await bridge.readDatabase(file, file)).toEqual({ status: 'missing', reason: 'unknown' })
  expect(await cas(table(), base)).toEqual({ ok: false, version: '' })
  await expect(bridge.writeDatabase(file, { ...table(), tableId: 'new' })).rejects.toThrow()
  state().mutate(file, append('mine'))
  await expect(state().flushAll(true)).rejects.toThrow()
  expect(dbBusy(file)).toBe(true)
  expect(state().entries[file].needsRefresh).toBeFalsy()
  expect(state().entries[file].data!.rows.map(r => r.id)).toEqual(['r1', 'mine'])
  expect(writeFile).not.toHaveBeenCalled()
  failures.readFile.clear()
  failures.stat.clear()
  await state().flushAll(true)
  expect(disk().rows.map(r => r.id)).toEqual(['r1', 'external', 'mine'])
  expect(dbBusy(file)).toBe(false)
})

it('文件和父目录都读不到，不能判为可新建', async () => {
  failures.readFile.add(abs)
  failures.stat.add(abs)
  directoryError = true
  expect(await bridge.readDatabase(file, file)).toEqual({ status: 'missing', reason: 'unknown' })
  expect(await cas(table(), '')).toEqual({ ok: false, version: '' })
  await expect(bridge.writeDatabase(file, table())).rejects.toThrow()
  expect(writeFile).not.toHaveBeenCalled()
})

it('按文件名查表时目录读失败，不能认定表不存在', async () => {
  directoryError = true
  expect(await bridge.readDatabase('Note.md', file)).toEqual({ status: 'missing', reason: 'unknown' })
})

it('页相对的表读不到，不能改用库根下的同名表', async () => {
  const inaccessible = '/vault/Notes/Data/T.db'
  failures.access.add(inaccessible)
  failures.stat.add(inaccessible)
  files.set(inaccessible, JSON.stringify(table('local')))
  files.set('/vault/Data/T.db', JSON.stringify(table('other')))
  expect(await bridge.readDatabase('Notes/Page.md', 'Data/T.db')).toEqual({ status: 'missing', reason: 'unknown' })
  files.delete(inaccessible)
  expect(await bridge.readDatabase('Notes/Page.md', 'Data/T.db')).toMatchObject({ status: 'ok', path: 'Data/T.db' })
})

it.each(['message', 'directory'])('确认缺失后可新建 (%s)', async proof => {
  const path = 'New.db'
  if (proof === 'directory') failures.stat.add('/vault/New.db')
  directoryError = proof === 'message'
  expect(await bridge.readDatabase(path, path)).toStrictEqual({ status: 'missing' })
  const result = await bridge.writeDatabaseCas!(path, table('new'), proof === 'message' ? 'old' : '')
  expect(result).toEqual({ ok: true, version: textFingerprint(files.get('/vault/New.db')!) })
  expect(disk('/vault/New.db')).toEqual(table('new'))
  await bridge.writeDatabase('Plain.db', table('plain'))
  expect(disk('/vault/Plain.db')).toEqual(table('plain'))
})

it('零字节可写，非空的损坏文件也要核对原文版本', async () => {
  files.set(abs, '{')
  expect(await cas(table(), 'old')).toEqual({ ok: false, version: ticket() })
  expect(files.get(abs)).toBe('{')
  files.set(abs, '')
  expect(await cas(table('new'), 'old')).toEqual({ ok: true, version: ticket() })
  expect(disk()).toEqual(table('new'))
})

it('票据取自原文，冲突返回当前票据，两种写法都保留没有随数据传入的 tableId', async () => {
  files.set(abs, JSON.stringify({ ...table(), tableId: 'original' }))
  const base = ticket()
  expect(await bridge.readDatabase(file, file)).toMatchObject({ status: 'ok', version: base })
  expect(await cas(table(), 'stale')).toEqual({ ok: false, version: base })
  expect(writeFile).not.toHaveBeenCalled()
  expect(await cas(table('a'), base)).toEqual({ ok: true, version: ticket() })
  expect(disk().tableId).toBe('original')
  await bridge.writeDatabase(file, table('b'))
  expect(disk().tableId).toBe('original')
  await bridge.writeDatabase(file, { ...table(), tableId: 'explicit' })
  expect(disk().tableId).toBe('explicit')
})

it('两种写法都在落盘前校验表结构', async () => {
  const invalid = { ...table(), version: 0 }
  await expect(cas(invalid, ticket())).rejects.toThrow()
  await expect(bridge.writeDatabase(file, invalid)).rejects.toThrow()
  expect(writeFile).not.toHaveBeenCalled()
})

it('不声明绑定能力，绑定写和认领都拒绝', async () => {
  expect(pinnedWritesSupported()).toBe(false)
  expect(bridge.findDatabaseByTableId).toBeUndefined()
  for (const claim of [false, true]) {
    const r = await bridge.writeDatabaseCas!(file, { ...table(), tableId: 'id' }, ticket(), { table: 'id', claim })
    expect(r.ok).toBe(false)
  }
  expect(writeFile).not.toHaveBeenCalled()
})

it('mutateDbCas 在手机本机库撞到新版本后重读重放', async () => {
  const change = vi.fn((d: DbFile) => append('plugin')(d))
  change.mockImplementationOnce(d => {
    files.set(abs, JSON.stringify(table('r1', 'external')))
    return append('plugin')(d)
  })
  expect(await mutateDbCas(bridge, file, change)).toEqual({ ok: true })
  expect(change).toHaveBeenCalledTimes(2)
  expect(disk().rows.map(r => r.id)).toEqual(['r1', 'external', 'plugin'])
})

it('写入中改名，移走的是新内容，旧票据不能重建旧路径', async () => {
  const gate = pauseWrite()
  const saving = cas(table('saved'), ticket())
  await gate.started
  const moving = createMobileAmadeusBridge().renameDbFile(file, 'Moved')
  await nextTurn()
  gate.release()
  const saved = await saving
  expect(saved.ok).toBe(true)
  await moving
  expect(disk('/vault/Moved.db').rows.map(r => r.id)).toEqual(['saved'])
  expect(await cas(table('late'), saved.version)).toEqual({ ok: false, version: '' })
  expect(files.has(abs)).toBe(false)
  expect(await cas(table('new'), '')).toEqual({ ok: true, version: ticket() })
  expect(disk()).toEqual(table('new'))
})

it('改名先入队，紧随的旧路径写入不能复活原文件', async () => {
  const base = ticket()
  const moving = bridge.renameDbFile(file, 'Moved')
  const saving = cas(table('stale'), base)
  await moving
  expect(await saving).toEqual({ ok: false, version: '' })
  expect(files.has(abs)).toBe(false)
  expect(disk('/vault/Moved.db').rows.map(r => r.id)).toEqual(['r1'])
})

it('存白板带原文指纹:盘上还是那一份才写,别的应用改过就不盖', async () => {
  const [board, at] = ['B.excalidraw.md', '/vault/B.excalidraw.md']
  files.set(at, 'one')
  expect(await bridge.writeDrawing(board, 'two', textFingerprint('one'))).toEqual({ ok: true })
  expect(files.get(at)).toBe('two')
  files.set(at, 'theirs')
  expect(await bridge.writeDrawing(board, 'three', textFingerprint('two'))).toEqual({ ok: false, current: 'theirs' })
  expect(files.get(at)).toBe('theirs')
  files.delete(at)
  expect(await bridge.writeDrawing(board, 'three', textFingerprint('theirs'))).toEqual({ ok: false, current: null })
  expect(files.has(at)).toBe(false)
})
