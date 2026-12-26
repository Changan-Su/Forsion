// 手机本地库:独立视图和重读传 pagePath = ref = 已解析的路径,只认这一个文件,不被别处的同名文件顶替(与桌面 vaultManager、云桥同一条规矩)。
// fsAdapter 换成内存替身。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import { conflictCopyPath, conflictCopyVariant, textFingerprint } from '@amadeus-shared/writeConflict'

const files = new Map<string, string>()
function readText(path: string): string {
  const raw = files.get(path)
  if (raw === undefined) throw new Error('File does not exist')
  return raw
}
const readFile = vi.fn(async (path: string) => readText(path))
const writeFile = vi.fn(async (path: string, text: string) => { files.set(path, text) })
const inspectFile = async (path: string) => {
  const directory = [...files.keys()].some(p => p.startsWith(path + '/'))
  if (!directory && !files.has(path)) throw new Error('File does not exist')
  return { isDirectory: () => directory, size: files.get(path)?.length ?? 0, mtimeMs: 1 }
}
const stat = vi.fn(inspectFile)
const moveFile = async (from: string, to: string) => {
  if (![...files.keys()].some(p => p === from || p.startsWith(from + '/'))) throw new Error('File does not exist')
  for (const [p, text] of [...files]) {
    if (p !== from && !p.startsWith(from + '/')) continue
    files.delete(p)
    files.set(to + p.slice(from.length), text)
  }
}
const rename = vi.fn(moveFile)
const listDirectory = async (abs: string, opts?: { withFileTypes: boolean }) => {
  const pre = `${abs}/`
  const names = new Set([...files.keys()].filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('/')[0]))
  if (!opts?.withFileTypes) return [...names]
  return [...names].map((name) => ({ name, isFile: () => files.has(pre + name), isDirectory: () => !files.has(pre + name) }))
}
const readdir = vi.fn(listDirectory)

vi.mock('path-browserify', async () => {
  const p = await import('node:path')
  return { default: p.posix }
})
vi.mock('../../../../mobile/src/amadeus/fsAdapter', () => ({
  fs: {
    readFile, writeFile, stat, rename, readdir,
    async mkdir() {},
    async webUrl() { return '' },
    async rm(path: string) { files.delete(path) },
    async unlink(path: string) { files.delete(path) },
    async access(path: string) { await stat(path) },
  },
}))

// 经变量路径动态引:不把手机端源码(path-browserify 无类型声明)拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as {
  VaultManager: new () => { setRoot(p: string): void; resolveAttachment(page: string, ref: string): Promise<string | null> }
}
const MOBILE_BRIDGE = '../../../../mobile/src/amadeus/mobileAmadeusBridge'
const { createMobileAmadeusBridge } = (await import(/* @vite-ignore */ MOBILE_BRIDGE)) as {
  createMobileAmadeusBridge(cfg?: { activeRoot(): string | null }): AmadeusApi
}

const abs = (rel: string): string => `/vault/${rel}`
const put = (rel: string, text = ''): void => { files.set(abs(rel), text) }
const open = (): InstanceType<typeof VaultManager> => { const v = new VaultManager(); v.setRoot('/vault'); return v }

beforeEach(() => {
  files.clear()
  readFile.mockReset()
  writeFile.mockReset()
  stat.mockReset()
  rename.mockReset()
  readdir.mockReset()
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), addEventListener: vi.fn() })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each([
  ['A/data.db', 'A/A/data.db'],
  ['A/board.excalidraw.md', 'A/A/board.excalidraw.md'],
  ['data.db', 'A/data.db'],
  ['A/50%25.db', 'A/50%.db'],
])('%s 与 %s 并存时读到自己', async (exact, other) => {
  put(other)
  put(exact)
  expect(await open().resolveAttachment(exact, exact)).toBe(abs(exact))
})

it.each(['data.db', 'A/data.db'])('%s 不在时不落到别处的同名文件', async (p) => {
  put('A/A/data.db')
  expect(await open().resolveAttachment(p, p)).toBe(abs(p))
})

it('越界的路径仍被拒绝', async () => {
  expect(await open().resolveAttachment('../data.db', '../data.db')).toBeNull()
})

it('笔记里的引用照旧:带目录的先找页面旁边,裸文件名全库找', async () => {
  put('A/data.db')
  put('A/A/data.db')
  put('B/only.db')
  expect(await open().resolveAttachment('A/note.md', 'A/data.db')).toBe(abs('A/A/data.db'))
  expect(await open().resolveAttachment('note.md', 'only.db')).toBe(abs('B/only.db'))
})

const db = 'Notes/Work.db'
const board = 'Notes/Board.excalidraw.md'
const table = (name = 'Work'): DbFile => ({ version: 1, name, columns: [], rows: [] })
const taggedTable = (name = 'Work'): DbFile => ({ ...table(name), tableId: 'work' })
const appendLocal = (data: DbFile): DbFile => ({ ...data, rows: [...data.rows, { id: 'local', cells: {} }] })

it('数据库以所读原文为版本，两个桥从同一版本保存只有一个成功', async () => {
  const raw = JSON.stringify(taggedTable())
  put(db, raw)
  put('Notes/' + db, 'other')
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  const read = await a.readDatabase(db, db)
  expect(read).toEqual({ status: 'ok', data: taggedTable(), path: db, version: textFingerprint(raw) })
  if (read.status !== 'ok') throw new Error('Missing data')
  const next = serializeDb(taggedTable('First'))
  const version = textFingerprint(next)
  expect(await Promise.all([
    a.writeDatabaseCas!(db, taggedTable('First'), read.version!),
    b.writeDatabaseCas!('./' + db, taggedTable('Second'), read.version!),
  ])).toEqual([{ ok: true, version }, { ok: false, version }])
  expect(writeFile).toHaveBeenCalledTimes(1)
  expect(files.get(abs(db))).toBe(next)
  expect(files.get(abs('Notes/' + db))).toBe('other')
  expect(await b.readDatabase(db, db)).toMatchObject({ version })
})

it('数据库只有空版本能新建，旧版本不能重建已删除的文件', async () => {
  const bridge = createMobileAmadeusBridge()
  const first = await bridge.writeDatabaseCas!(db, table(), '')
  expect(first).toEqual({ ok: true, version: textFingerprint(serializeDb(table())) })
  expect(await bridge.writeDatabaseCas!(db, table('Other'), '')).toEqual({ ok: false, version: first.version })
  await bridge.deletePage(db)
  await expect(bridge.writeDatabaseCas!(db, table(), first.version)).rejects.toThrow()
  expect(await bridge.readDatabase(db, db)).toEqual({ status: 'missing' })
  expect(files.size).toBe(0)
  expect(writeFile).toHaveBeenCalledTimes(1)
})

it('数据库写入保留表标识，指定表标识时拒绝写入同一路径的另一张表', async () => {
  const bridge = createMobileAmadeusBridge()
  const tagged = { ...table(), tableId: 'one' }
  await bridge.writeDatabase(db, tagged)
  const base = textFingerprint(files.get(abs(db))!)
  const other = { ...table(), tableId: 'two' }
  expect(await bridge.writeDatabaseCas!(db, other, base, { table: 'two', claim: true })).toMatchObject({ ok: false, table: 'mismatch' })
  expect(await bridge.writeDatabaseCas!(db, table('Edited'), base)).toMatchObject({ ok: true })
  expect(await bridge.readDatabase(db, db)).toMatchObject({ data: { name: 'Edited', tableId: 'one' } })
  await bridge.writeDatabase(db, table())
  expect(files.get(abs(db))).toBe(serializeDb(tagged))
})

it.each(['', '{', '{"version":1}'])('损坏的数据库不会被写成空表，原文 %j', async raw => {
  const bridge = createMobileAmadeusBridge()
  put(db, raw)
  expect(await bridge.readDatabase(db, db)).toMatchObject({ status: 'corrupt' })
  expect(await bridge.writeDatabaseCas!(db, table(), textFingerprint(raw))).toMatchObject({ ok: false })
  await expect(bridge.writeDatabaseCas!(db, taggedTable(), textFingerprint(serializeDb(taggedTable())))).rejects.toThrow()
  await expect(bridge.writeDatabase(db, table())).rejects.toThrow()
  expect(files.get(abs(db))).toBe(raw)
  expect(writeFile).not.toHaveBeenCalled()
})

it('数据库拒绝写入不符合格式的数据', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  await expect(bridge.writeDatabaseCas!(db, { ...table(), version: 0 }, textFingerprint(raw))).rejects.toThrow()
  expect(writeFile).not.toHaveBeenCalled()
})

it('插件不能把可读的 v4 表写成 v5，拒写后仍能读取并保存 v4', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const bridge = createMobileAmadeusBridge()
  const data = { ...taggedTable(), version: 4 }
  const raw = JSON.stringify(data)
  put(db, raw)
  await expect(mutateDbCas(bridge, db, d => ({ ...d, version: 5 }))).rejects.toThrow()
  expect([...files]).toEqual([[abs(db), raw]])
  expect(writeFile).not.toHaveBeenCalled()
  expect(await bridge.readDatabase(db, db)).toMatchObject({ status: 'ok', data })
  expect(await mutateDbCas(bridge, db, appendLocal)).toEqual({ ok: true })
  expect(await bridge.readDatabase(db, db)).toMatchObject({ status: 'ok', data: appendLocal(data) })
  expect(writeFile).toHaveBeenCalledTimes(1)
})

it('画板冲突返回最新原文，文件被移走后返回 null，旧路径不补建', async () => {
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  await a.writeDrawing(board, 'base')
  const base = textFingerprint('base')
  expect(await Promise.all([
    a.writeDrawing(board, 'first', base),
    b.writeDrawing(board, 'second', base),
  ])).toEqual([{ ok: true }, { ok: false, current: 'first' }])
  await b.movePage(board, 'Work')
  expect(await a.writeDrawing(board, 'late', textFingerprint('first'))).toEqual({ ok: false, current: null })
  expect([...files]).toEqual([[abs('Work/Board.excalidraw.md'), 'first']])
  expect(writeFile).toHaveBeenCalledTimes(2)
})

it('冲突画板的场景无法解析时只返回原文，不按空画板保存', async () => {
  const bridge = createMobileAmadeusBridge()
  const current = blankDrawing('{"elements":}')
  put(board, current)
  const next = blankDrawing('{"elements":[]}')
  expect(await bridge.writeDrawing(board, next, textFingerprint(next))).toEqual({ ok: false, current })
  expect([...files]).toEqual([[abs(board), current]])
  expect(writeFile).not.toHaveBeenCalled()
})

it('文件仍在却读不到时拒绝读写，读取失败不会变成新建许可', async () => {
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put(board, 'base')
  readFile.mockRejectedValue(new Error('Read failed'))
  await expect(bridge.readDatabase(db, db)).rejects.toThrow('Read failed')
  await expect(bridge.writeDatabaseCas!(db, table(), '')).rejects.toThrow('Read failed')
  await expect(bridge.writeDatabase(db, table())).rejects.toThrow('Read failed')
  await expect(bridge.readDrawing(board, board)).rejects.toThrow('Read failed')
  await expect(bridge.writeDrawing(board, 'next', textFingerprint('base'))).rejects.toThrow('Read failed')
  await expect(bridge.writeDrawing(board, 'next')).rejects.toThrow('Read failed')
  expect(writeFile).not.toHaveBeenCalled()
})

it.each([db, board])('%s 页相对路径无法确认时拒绝回退到根目录同名文件', async path => {
  const bridge = createMobileAmadeusBridge()
  const name = path.split('/')[1]
  put(path, serializeDb(table()))
  put(name, serializeDb(table('Other')))
  await bridge.openVault()
  stat.mockImplementation(p => p === abs(path) ? Promise.reject(new Error('Access denied')) : inspectFile(p))
  const read = path === db ? bridge.readDatabase : bridge.readDrawing
  await expect(read('Notes/Page.md', './' + name)).rejects.toThrow('Access denied')
  expect(readFile).not.toHaveBeenCalledWith(abs(name), 'utf8')
  files.delete(abs(path))
  stat.mockReset()
  expect(await read('Notes/Page.md', './' + name)).toMatchObject({ status: 'ok', path: name })
})

it('目录无法枚举时，裸名不落到另一个文件夹的同名表', async () => {
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put('Other/Work.db', serializeDb(table('Other')))
  await bridge.openVault()
  readdir.mockImplementation((p, opts) => p === abs('Notes') ? Promise.reject(new Error('Access denied')) : listDirectory(p, opts))
  await expect(bridge.readDatabase('Page.md', 'Work.db')).rejects.toThrow('Access denied')
  expect(readFile).not.toHaveBeenCalled()
})

it('插件从云端读取后切到本地库，不会把云端序号当成本地冲突重试', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  const read = vi.fn(bridge.readDatabase).mockResolvedValueOnce({ status: 'ok', path: db, data: table(), version: '42' })
  const edit = vi.fn(() => table('Other'))
  await expect(mutateDbCas({ readDatabase: read, writeDatabaseCas: bridge.writeDatabaseCas }, db, edit)).rejects.toThrow()
  expect(read).toHaveBeenCalledTimes(1)
  expect(edit).toHaveBeenCalledTimes(1)
  expect(files.get(abs(db))).toBe(raw)
  expect(writeFile).not.toHaveBeenCalled()
})

it('无活动库时不执行插件改表回调，暂存期间切库也不能提交', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  let root: string | null = null
  const bridge = createMobileAmadeusBridge({ activeRoot: () => root })
  const raw = serializeDb(table())
  put(db, raw)
  const edit = vi.fn(() => table('Other'))
  expect(await mutateDbCas(bridge, db, edit)).toMatchObject({ ok: false })
  expect(edit).not.toHaveBeenCalled()
  root = '/vault'
  writeFile.mockImplementationOnce(async (p, text) => {
    files.set(p, text)
    root = null
  })
  await expect(mutateDbCas(bridge, db, edit)).rejects.toThrow()
  expect(edit).toHaveBeenCalledTimes(1)
  expect([...files]).toEqual([[abs(db), raw]])
})

it('数据库写到一半失败后原文完整，释放锁后重试仍比对盘上的版本', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  const base = textFingerprint(raw)
  put(db, raw)
  writeFile.mockImplementationOnce(async (path, text) => {
    files.set(path, text.slice(0, 5))
    throw new Error('Write failed')
  })
  await expect(bridge.writeDatabaseCas!(db, table('First'), base)).rejects.toThrow('Write failed')
  expect([...files]).toEqual([[abs(db), raw]])
  expect(await bridge.writeDatabaseCas!(db, table('Retry'), base)).toMatchObject({ ok: true })
  expect(files.get(abs(db))).toBe(serializeDb(table('Retry')))
})

it('画板临时写入被截断时保留原文，重开仍能读取', async () => {
  const bridge = createMobileAmadeusBridge()
  put(board, 'base')
  writeFile.mockImplementationOnce(async (path, text) => { files.set(path, text.slice(0, 1)) })
  await expect(bridge.writeDrawing(board, 'edited', textFingerprint('base'))).rejects.toThrow()
  expect(await createMobileAmadeusBridge().readDrawing(board, board)).toMatchObject({ source: 'base' })
  expect([...files]).toEqual([[abs(board), 'base']])
})

it.each([false, true])('落位失败时能从原位或保留的副本读回旧表，回滚失败 %s', async failRollback => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  let failed = false
  rename.mockImplementation(async (from, to) => {
    if (to === abs(db) && (!failed || failRollback)) {
      failed = true
      throw new Error('Rename failed')
    }
    await moveFile(from, to)
  })
  await expect(bridge.writeDatabaseCas!(db, table('Edited'), textFingerprint(raw))).rejects.toThrow('Rename failed')
  const reopened = createMobileAmadeusBridge()
  const paths = await reopened.listFiles()
  const previous = failRollback ? paths.find(p => p.includes('(conflict '))! : db
  expect(paths).toContain(previous)
  expect(await reopened.readDatabase(previous, previous)).toMatchObject({ status: 'ok', data: table() })
  if (failRollback) expect([...files.values()]).toContain(serializeDb(table('Edited')))
})

it('落位后备份已变化时不清理它', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  let saved = ''
  rename.mockImplementation(async (from, to) => {
    await moveFile(from, to)
    if (from === abs(db)) saved = to
    if (to === abs(db)) files.set(saved, 'Edited copy')
  })
  expect(await bridge.writeDatabaseCas!(db, table('Edited'), textFingerprint(raw))).toMatchObject({ ok: true })
  expect(files.get(saved)).toBe('Edited copy')
  expect(files.get(abs(db))).toBe(serializeDb(table('Edited')))
})

it.each(['loadPage', 'readPage', 'reconcilePage', 'renamePage'] as const)('%s 读不到已删除的页面时不补建，显式新建仍能打开', async method => {
  const bridge = createMobileAmadeusBridge()
  const path = 'Notes/Page.md'
  const { manifest } = await bridge.newPage(path)
  expect((await bridge.loadPage(path)).manifest.id).toBe(manifest.id)
  await bridge.deletePage(path)
  vi.mocked(localStorage.setItem).mockClear()
  writeFile.mockClear()
  const read = method === 'loadPage' ? bridge.loadPage(path)
    : method === 'readPage' ? bridge.readPage(path)
    : method === 'reconcilePage' ? bridge.reconcilePage(path, manifest, {})
    : bridge.renamePage(path, 'Page', manifest, {})
  await expect(read).rejects.toThrow(/note not found/i)
  expect(writeFile).not.toHaveBeenCalled()
  expect(localStorage.setItem).not.toHaveBeenCalled()
  expect(files.size).toBe(0)
  const created = await bridge.newPage(path)
  expect((await bridge.readPage(path)).manifest.id).toBe(created.manifest.id)
})

// 暂停在比对结束、写入尚未完成时，给另一个桥一次完整的事件循环执行改名或删除。
async function overlapWrite(write: () => Promise<unknown>, other: () => Promise<unknown>, whileHeld?: () => void) {
  let start!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  writeFile.mockImplementationOnce(async (path, text) => { start(); await gate; files.set(path, text) })
  const first = write()
  await started
  let second: Promise<unknown>
  try {
    second = other()
    await new Promise<void>(resolve => setImmediate(resolve))
    whileHeld?.()
  } finally { release() }
  return Promise.all([first, second])
}

// 同名共享锁可以并行，独占锁要等前面所有持有者释放。两个桥只共用这一个调度器。
function installWebLocks() {
  type Run = () => Promise<unknown>
  type Request = { name: string; mode: LockMode; done: Promise<void> }
  const pending = new Set<Request>()
  const held = new Set<Request>()
  const request = vi.fn(async (name: string, opts: LockOptions | Run, fn?: Run) => {
    const mode = typeof opts === 'function' ? 'exclusive' : opts.mode ?? 'exclusive'
    const before = [...pending].filter(r => r.name === name && (r.mode === 'exclusive' || mode === 'exclusive'))
    let release!: () => void
    const item: Request = { name, mode, done: new Promise<void>(resolve => { release = resolve }) }
    pending.add(item)
    await Promise.all(before.map(r => r.done))
    held.add(item)
    try { return await (typeof opts === 'function' ? opts : fn!)() }
    finally { held.delete(item); pending.delete(item); release() }
  })
  vi.stubGlobal('navigator', { locks: { request } })
  return { request, held, pending }
}

for (const web of [false, true]) {
  it.each([db, board])('保存 %s 时另一个桥必须等到首个写入完成，Web Locks ' + web, async path => {
    const locks = web ? installWebLocks() : undefined
    const a = createMobileAmadeusBridge()
    const b = createMobileAmadeusBridge()
    const raw = serializeDb(taggedTable())
    const base = textFingerprint(raw)
    put(path, raw)
    await Promise.all([a.openVault(), b.openVault()])
    const save = (api: AmadeusApi, p: string, name: string) => path === db
      ? api.writeDatabaseCas!(p, taggedTable(name), base) : api.writeDrawing(p, name, base)
    let reads = 0
    const [first, second] = await overlapWrite(
      () => save(a, path, 'First'),
      () => { reads = readFile.mock.calls.length; return save(b, './' + path, 'Second') },
      () => {
        expect(readFile).toHaveBeenCalledTimes(reads)
        expect(writeFile).toHaveBeenCalledTimes(1)
        if (locks) {
          expect([...locks.held].filter(r => r.mode === 'shared')).toHaveLength(2)
          expect([...locks.pending].filter(r => !locks.held.has(r))).toHaveLength(1)
        }
      },
    )
    expect(first).toMatchObject({ ok: true })
    expect(second).toMatchObject({ ok: false })
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(files.get(abs(path))).toBe(path === db ? serializeDb(taggedTable('First')) : 'First')
  })

  it.each(['text', 'bytes'])('插件写入 %s 时，另一桥的删除或父目录改名必须等待，Web Locks ' + web, async kind => {
    if (web) installWebLocks()
    const a = createMobileAmadeusBridge()
    const b = createMobileAmadeusBridge()
    const raw = serializeDb(table())
    const path = kind === 'text' ? db : board
    put(path, raw)
    let beforeRelease: string | undefined
    const bytes = new Uint8Array([1, 2])
    await overlapWrite(
      () => kind === 'text' ? a.writeTextFile(path, serializeDb(table('Edit')), { base: textFingerprint(raw) }) : a.saveVaultBytes(path, bytes),
      () => kind === 'text' ? b.deletePage(path) : b.renameFolder('Notes', 'Work'),
      () => { beforeRelease = files.get(abs(path)) },
    )
    expect(beforeRelease).toBe(raw)
    expect(files.has(abs(path))).toBe(false)
    if (kind === 'bytes') expect(files.get(abs('Work/Board.excalidraw.md'))).toEqual(bytes)
  })
}

it('严格文本保存由结构队列持锁，不会重复取锁', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  const opts = { base: textFingerprint(raw), expectedRoot: '/vault', strictExisting: true }
  expect(await bridge.writeTextFile(db, serializeDb(table('Edit')), opts)).toEqual({ ok: true })
})

it('换名落位之间，精确读取、引用解析和列文件看不到短暂空位或备份', async () => {
  installWebLocks()
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put('Work.db', serializeDb(table('Other')))
  await b.openVault()
  let release!: () => void, pause!: () => void
  const gap = new Promise<void>(resolve => { pause = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  rename.mockImplementation(async (from, to) => {
    await moveFile(from, to)
    if (from === abs(db)) { pause(); await gate }
  })
  const save = a.writeDatabase(db, table('Saved'))
  await Promise.race([gap, save])
  const exact = b.readDatabase(db, db)
  const embed = b.readDatabase('Notes/Page.md', './Work.db')
  const listing = b.listFiles()
  const text = b.readTextFile(db)
  const info = b.statPath!(db)
  const added = b.saveAttachment('Notes/Page.md', 'Work.db', new Uint8Array([1]), { mode: 'same', folder: '' })
  await new Promise<void>(resolve => setImmediate(resolve))
  release()
  await save
  for (const read of [exact, embed]) expect(await read).toMatchObject({ path: db, data: table('Saved') })
  expect(await listing).toEqual([db, 'Work.db'])
  expect(await text).toBe(serializeDb(table('Saved')))
  expect(await info).toMatchObject({ kind: 'file' })
  expect(await added).toMatchObject({ base: 'Work-1.db' })
  expect(files.get(abs(db))).toBe(serializeDb(table('Saved')))
})

it('一个桥保存表时，另一个桥改父目录名会等保存完成', async () => {
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  put(db, raw)
  const [saved] = await overlapWrite(
    () => a.writeDatabaseCas!(db, table('Saved'), textFingerprint(raw)),
    () => b.renameFolder('Notes', 'Work'),
  )
  expect(saved).toMatchObject({ ok: true })
  expect([...files]).toEqual([[abs('Work/Work.db'), serializeDb(table('Saved'))]])
})

it('删除与画板写入串行，较早发出的保存不能让已删除的画板重现', async () => {
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  put(board, 'base')
  await overlapWrite(
    () => a.writeDrawing(board, 'edited', textFingerprint('base')),
    () => b.deletePage(board),
  )
  expect(files.size).toBe(0)
})

it.each([db, board])('%s 与同一路径的文本保存共用锁', async path => {
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  const raw = serializeDb(taggedTable())
  const next = serializeDb(taggedTable('Saved'))
  put(path, raw)
  const [first, second] = await overlapWrite(
    () => a.writeTextFile('./' + path, next, { base: textFingerprint(raw) }),
    () => path === db ? b.writeDatabaseCas!(path, taggedTable('Late'), textFingerprint(raw))
      : b.writeDrawing(path, 'late', textFingerprint(raw)),
  )
  expect(first).toEqual({ ok: true })
  expect(second).toMatchObject({ ok: false })
  expect(writeFile).toHaveBeenCalledTimes(1)
  expect(files.get(abs(path))).toBe(next)
})

it('同源窗口申请锁失败时不降级为无锁写入', async () => {
  const bridge = createMobileAmadeusBridge()
  vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new Error('Lock failed')) } })
  await expect(bridge.writeDrawing(board, 'new')).rejects.toThrow('Lock failed')
  expect(writeFile).not.toHaveBeenCalled()
})

it('同源窗口的写在共享结构锁内独占同一路径，删除独占结构锁', async () => {
  const { held, request } = installWebLocks()
  const bridge = createMobileAmadeusBridge()
  await bridge.openVault()
  const seen: [string, LockMode][][] = []
  writeFile.mockImplementation(async (path, text) => {
    seen.push([...held].map(r => [r.name, r.mode]))
    files.set(path, text)
  })
  await bridge.writeDatabase(db, table())
  await bridge.writeDatabaseCas!('./' + db, table('Edited'), textFingerprint(serializeDb(table())))
  await bridge.writeDrawing(board, 'base')
  await bridge.writeDrawing(board, 'next', textFingerprint('base'))
  expect(seen).toHaveLength(4)
  expect(seen[0].map(([, mode]) => mode)).toEqual(['shared', 'exclusive'])
  expect(seen[1]).toEqual([...seen[0], [expect.stringContaining('(conflict '), 'exclusive']])
  expect(seen[3]).toEqual([...seen[2], [expect.stringContaining('(conflict '), 'exclusive']])
  expect(seen[0][1]).not.toEqual(seen[2][1])
  await bridge.deletePage(db)
  expect(request).toHaveBeenCalledWith(seen[0][0][0], { mode: 'exclusive' }, expect.any(Function))
  expect(held.size).toBe(0)
})

it('数据库改名只更新读到的引用，保留并发添加的同名引用并通知打开的页面', async () => {
  const note = 'Notes/Page.md'
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put(note, '![[Work.db]]\n')
  await bridge.openVault()
  const updated = vi.fn()
  bridge.onExternalChange(updated)
  let changed = false
  readFile.mockImplementation(async path => {
    const raw = readText(path)
    if (path === abs(note) && !changed) { changed = true; put(note, raw + '[[Work.db]]\n') }
    return raw
  })
  const result = await bridge.renameDbFile(db, 'Plan')
  expect(result).toEqual({ newPath: 'Notes/Plan.db', rewrittenPages: [note] })
  expect(files.get(abs(note))).toBe('![[Plan.db]]\n[[Work.db]]\n')
  expect(updated).toHaveBeenCalledExactlyOnceWith(note)
  expect(files.get(abs('Notes/Plan.db'))).toBe(serializeDb(table('Plan')))
  await expect(bridge.writeDatabaseCas!(db, table('Late'), textFingerprint(serializeDb(table())))).rejects.toThrow()
  expect(files.has(abs(db))).toBe(false)
})

const related = 'Notes/Related.db'
const relatedText = (ref: string) => JSON.stringify({
  ...table('Related'),
  columns: [{ id: 'link', name: 'Link', type: 'rowlink', refDb: ref }],
  views: [{
    id: 'combined', type: 'combined', name: 'All',
    combined: { sources: ['db:' + ref], mappings: [{ source: 'db:' + ref }], left: 'table', linked: true },
  }],
  extra: 'Notes/Work.db',
})

it('改名只改关联列和组合视图的来源，成功后通知打开的表', async () => {
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put(related, relatedText(db))
  put('Other.db', serializeDb(table('Other')))
  const changed = vi.fn()
  const unsubscribe = bridge.onDbExternalChange(changed)
  await bridge.renameDbFile(db, 'Plan')
  expect(files.get(abs(related))).toBe(relatedText('Notes/Plan.db'))
  expect(changed).toHaveBeenCalledWith(related)
  expect(changed).not.toHaveBeenCalledWith('Other.db')
  unsubscribe()
  changed.mockClear()
  await bridge.renameDbFile('Notes/Plan.db', 'Draft')
  expect(files.get(abs(related))).toBe(relatedText('Notes/Draft.db'))
  expect(changed).not.toHaveBeenCalled()
})

it('改名期间关联表被别人修改，保留现文并提示失败路径', async () => {
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put(related, relatedText(db))
  const latest = relatedText(db).replace('Related', 'Edited')
  const changed = vi.fn()
  bridge.onDbExternalChange(changed)
  readFile.mockImplementation(async p => {
    const raw = readText(p)
    if (p === abs(related)) put(related, latest)
    return raw
  })
  await bridge.renameDbFile(db, 'Plan')
  expect(files.get(abs(related))).toBe(latest)
  expect(changed).not.toHaveBeenCalledWith(related)
  expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.objectContaining({ level: 'error', text: expect.stringContaining(related) }),
  }))
})

it.each(['lock', 'write'])('表已改名但标题更新失败时返回新路径、提示并继续改笔记，失败位置 %s', async failure => {
  const bridge = createMobileAmadeusBridge()
  const target = 'Notes/Plan.db'
  put(db, serializeDb(table()))
  put('Page.md', '![[Work.db]]')
  if (failure === 'lock') {
    const { request } = installWebLocks()
    const run = request.getMockImplementation()!
    request.mockImplementation((name, opts, fn) => name.endsWith(target) ? Promise.reject(new Error('Lock failed')) : run(name, opts, fn))
  } else {
    writeFile.mockRejectedValueOnce(new Error('Write failed'))
  }
  expect(await bridge.renameDbFile(db, 'Plan')).toEqual({ newPath: target, rewrittenPages: ['Page.md'] })
  expect(files.get(abs(target))).toBe(serializeDb(table()))
  expect(files.get(abs('Page.md'))).toBe('![[Plan.db]]')
  expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.objectContaining({ level: 'error', text: expect.stringContaining(target) }),
  }))
})

it.each(['before', 'after'])('改名时目录无法枚举，移动前停止，移动后返回新路径并提示，失败位置 %s', async when => {
  const bridge = createMobileAmadeusBridge()
  const target = 'Notes/Plan.db'
  put(db, serializeDb(table()))
  put('Page.md', '![[Work.db]]')
  await bridge.openVault()
  readdir.mockImplementation((p, opts) => {
    if (p === '/vault' && (when === 'before' || files.has(abs(target)))) throw new Error('Access denied')
    return listDirectory(p, opts)
  })
  if (when === 'before') {
    await expect(bridge.renameDbFile(db, 'Plan')).rejects.toThrow('Access denied')
    expect(rename).not.toHaveBeenCalled()
    expect(files.get(abs(db))).toBe(serializeDb(table()))
  } else {
    expect(await bridge.renameDbFile(db, 'Plan')).toEqual({ newPath: target, rewrittenPages: [] })
    expect(files.get(abs(target))).toBe(serializeDb(table('Plan')))
    expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.objectContaining({ level: 'error', text: expect.stringContaining(target) }),
    }))
  }
  expect(files.get(abs('Page.md'))).toBe('![[Work.db]]')
})

it('改名时引用所在的行被改过，保留现文并提示更新失败', async () => {
  const bridge = createMobileAmadeusBridge()
  put(db, serializeDb(table()))
  put('Page.md', '[[Work.db]]')
  await bridge.openVault()
  readFile.mockImplementation(async path => {
    const raw = readText(path)
    if (path === abs('Page.md')) put('Page.md', 'Edited [[Work.db]]')
    return raw
  })
  expect(await bridge.renameDbFile(db, 'Plan')).toEqual({ newPath: 'Notes/Plan.db', rewrittenPages: [] })
  expect(files.get(abs('Page.md'))).toBe('Edited [[Work.db]]')
  expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'amadeus:toast', detail: expect.objectContaining({ level: 'error' }),
  }))
})

const resetDocs = vi.fn()
vi.mock('../amadeus/store/pageStore', () => ({
  onNotePathGone: () => () => {},
  usePageStore: {
    getState: () => ({ vaultRoot: '/vault', restoreVault: vi.fn() }),
    setState: vi.fn(), subscribe: () => () => {},
  },
  resetAllScopeDocs: resetDocs,
  flushAllScopes: async (strict: boolean) => {
    await (await import('../amadeus/store/dbStore')).useDbStore.getState().flushAll(strict)
    await (await import('../amadeus/store/drawingStore')).useDrawStore.getState().flushAll(strict)
  },
}))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: () => {} }))
vi.mock('../amadeus/api', () => ({ get amadeus() { return window.amadeus } }))

it.each([true, false])('同路径换表时不重放旧表的新增行，原表回来后仍能保存，有标识 %s', async tagged => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = tagged ? 'Notes/Tagged.db' : 'Notes/Plain.db'
  const data = tagged ? taggedTable() : table()
  const first = serializeDb(data)
  const other = JSON.stringify(tagged ? { ...table(), tableId: 'other' } : table('Other'))
  put(path, first)
  await useDbStore.getState().load(path, path)
  useDbStore.getState().mutate(path, appendLocal)
  put(path, other)
  try {
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(dbBusy(path)).toBe(true)
    expect(useDbStore.getState().entries[path].data).toEqual(appendLocal(data))
    expect(files.get(abs(path))).toBe(other)
    expect(writeFile).not.toHaveBeenCalled()
    put(path, first)
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(files.get(abs(path))!)).toEqual(appendLocal(data))
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})

const concurrent = serializeDb({ ...taggedTable(), rows: [{ id: 'other', cells: {} }] })

it('有待写行时，按路径刷新不能把它重放进同名新表', async () => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Reload.db'
  const first = serializeDb(taggedTable())
  const other = serializeDb({ ...table(), tableId: 'other' })
  put(path, first)
  await useDbStore.getState().load(path, path)
  const edit = vi.fn(appendLocal)
  useDbStore.getState().mutate(path, edit)
  put(path, other)
  try {
    await useDbStore.getState().reloadByPath(path)
    expect(edit).toHaveBeenCalledTimes(1)
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(files.get(abs(path))).toBe(other)
    expect(dbBusy(path)).toBe(true)
    put(path, first)
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(readText(abs(path)))).toEqual(appendLocal(taggedTable()))
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})

it('插件和编辑器共用手机桥，各新增一行时均只保存一次', async () => {
  const api = window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const path = 'Notes/Shared.db'
  put(path, JSON.stringify(taggedTable()))
  await useDbStore.getState().load(path, path)
  useDbStore.getState().mutate(path, appendLocal)
  try {
    expect(await mutateDbCas(api, path, d => ({ ...d, rows: [...d.rows, { id: 'other', cells: {} }] }))).toEqual({ ok: true })
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(readText(abs(path)))).toEqual(appendLocal(JSON.parse(concurrent)))
    expect(writeFile).toHaveBeenCalledTimes(2)
    expect(dbBusy(path)).toBe(false)
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})

it('两个插件共用手机桥，从同一版本新增的行各保存一次', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const api = createMobileAmadeusBridge()
  put(db, JSON.stringify(taggedTable()))
  const write = api.writeDatabaseCas!
  api.writeDatabaseCas = vi.fn(write).mockImplementationOnce(async (...args) => {
    await mutateDbCas(api, db, d => ({ ...d, rows: [...d.rows, { id: 'other', cells: {} }] }))
    return write(...args)
  })
  expect(await mutateDbCas(api, db, appendLocal)).toEqual({ ok: true })
  expect(JSON.parse(readText(abs(db)))).toEqual(appendLocal(JSON.parse(concurrent)))
  expect(writeFile).toHaveBeenCalledTimes(2)
})

it('同一张表的两端各新增一行，重读后只重放一次本地新增行', async () => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  put(db, serializeDb(taggedTable()))
  await useDbStore.getState().load(db, db)
  useDbStore.getState().mutate(db, appendLocal)
  put(db, concurrent)
  try {
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(files.get(abs(db))!).rows.map((r: { id: string }) => r.id)).toEqual(['other', 'local'])
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(dbBusy(db)).toBe(false)
  } finally {
    useDbStore.getState().dropByPath(db)
  }
})

it.each(['replace', 'move'])('同表冲突后重读前文件变化，原表恢复后两行各保存一次，变化 %s', async change => {
  const api = window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Retry.db'
  const other = JSON.stringify({ ...table(), tableId: 'other' })
  put(path, serializeDb(taggedTable()))
  await useDbStore.getState().load(path, path)
  const edit = vi.fn(appendLocal)
  useDbStore.getState().mutate(path, edit)
  put(path, concurrent)
  const write = api.writeDatabaseCas!
  const save = api.writeDatabaseCas = vi.fn(write).mockImplementationOnce(async (...args) => {
    const result = await write(...args)
    if (!result.ok) {
      if (change === 'move') files.delete(abs(path))
      else put(path, other)
    }
    return result
  })
  try {
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(save).toHaveBeenCalledTimes(1)
    expect(files.get(abs(path))).toBe(change === 'move' ? undefined : other)
    expect(writeFile).not.toHaveBeenCalled()
    expect(edit).toHaveBeenCalledTimes(1)
    expect(dbBusy(path)).toBe(true)
    expect(useDbStore.getState().entries[path]).toMatchObject({ path, data: appendLocal(taggedTable()) })
    put(path, concurrent)
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(readText(abs(path)))).toEqual(appendLocal(JSON.parse(concurrent)))
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(dbBusy(path)).toBe(false)
  } finally {
    useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
  }
})

it('插件遇到同表冲突后换表，不能对新表调用回调或写入', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const bridge = createMobileAmadeusBridge()
  const other = JSON.stringify({ ...table(), tableId: 'other' })
  put(db, serializeDb(taggedTable()))
  const write = bridge.writeDatabaseCas!
  bridge.writeDatabaseCas = vi.fn(write).mockImplementationOnce(async (...args) => {
    put(db, concurrent)
    const result = await write(...args)
    if (!result.ok) put(db, other)
    return result
  })
  const edit = vi.fn(appendLocal)
  expect(await mutateDbCas(bridge, db, edit)).toMatchObject({ ok: false })
  expect(edit).toHaveBeenCalledTimes(1)
  expect(files.get(abs(db))).toBe(other)
  expect(writeFile).not.toHaveBeenCalled()
  expect(await bridge.readDatabase(db, db)).toMatchObject({ status: 'ok', data: { tableId: 'other' } })
})

it('两张表都没有标识时，插件不能把新增行重放到同名新表', async () => {
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const bridge = createMobileAmadeusBridge()
  const other = JSON.stringify(table('Other'))
  put(db, serializeDb(table()))
  const edit = vi.fn((data: DbFile) => { put(db, other); return appendLocal(data) })
  await expect(mutateDbCas(bridge, db, edit)).rejects.toThrow()
  expect(edit).toHaveBeenCalledTimes(1)
  expect(files.get(abs(db))).toBe(other)
  expect(writeFile).not.toHaveBeenCalled()
})

const cell = (value: string): DbFile => ({ ...taggedTable(), rows: [{ id: 'row', cells: { text: value } }] })
const editCell = (data: DbFile): DbFile => ({
  ...data, rows: data.rows.map(r => r.id === 'row' ? { ...r, cells: { text: 'local' } } : r),
})

it.each([false, true])('编辑的行已被删除，保留待写内容且不恢复该行，副本写失败 %s', async failCopy => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Row.db'
  const initial = serializeDb(cell('base'))
  const removed = JSON.stringify(taggedTable())
  put(path, initial)
  await useDbStore.getState().load(path, path)
  useDbStore.getState().mutate(path, editCell)
  put(path, removed)
  if (failCopy) writeFile.mockRejectedValueOnce(new Error('Write failed'))
  try {
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(files.get(abs(path))).toBe(removed)
    expect(writeFile).toHaveBeenCalledTimes(1)
    const copies = [...files].filter(([p]) => p.includes('(conflict ')).map(([, text]) => JSON.parse(text))
    expect(copies).toEqual(failCopy ? [] : [cell('local')])
    expect(dbBusy(path)).toBe(true)
    expect(useDbStore.getState().entries[path].data).toEqual(cell('local'))
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(writeFile).toHaveBeenCalledTimes(failCopy ? 2 : 1)
    expect([...files.values()]).toContain(serializeDb(cell('local')))
    expect(files.get(abs(path))).toBe(removed)
    put(path, initial)
    await useDbStore.getState().flushAll(true)
    expect(JSON.parse(readText(abs(path)))).toEqual(cell('local'))
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})

it('冲突返回时又编辑了对方刚删的行，重读不能丢掉后来的修改', async () => {
  const api = window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Pending.db'
  put(path, serializeDb(cell('base')))
  await useDbStore.getState().load(path, path)
  useDbStore.getState().mutate(path, appendLocal)
  put(path, concurrent)
  const write = api.writeDatabaseCas!
  api.writeDatabaseCas = vi.fn(write).mockImplementationOnce(async (...args) => {
    const result = await write(...args)
    if (!result.ok) useDbStore.getState().mutate(path, editCell)
    return result
  })
  try {
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    expect(readText(abs(path))).toBe(concurrent)
    expect(dbBusy(path)).toBe(true)
    expect(useDbStore.getState().entries[path].data).toEqual(appendLocal(cell('local')))
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})

it('同一单元格冲突，重放前保留对方原文，撞名换号，同内容只留一份', async () => {
  vi.useFakeTimers()
  const now = new Date(2026, 0, 2, 3, 4)
  vi.setSystemTime(now)
  const api = window.amadeus = createMobileAmadeusBridge()
  const { useDbStore } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Cells.db'
  const first = conflictCopyPath(path, now)
  const initial = serializeDb(cell('base'))
  const current = JSON.stringify(cell('other'))
  put(first, 'occupied')
  put(path, initial)
  await useDbStore.getState().load(path, path)
  useDbStore.getState().mutate(path, () => cell('local'))
  put(path, current)
  const result = await api.writeDatabaseCas!(path, cell('local'), textFingerprint(initial))
  expect(result).toMatchObject({ ok: false })
  expect(files.get(abs(path))).toBe(current)
  await useDbStore.getState().flushAll(true)
  expect(JSON.parse(files.get(abs(path))!)).toEqual(cell('local'))
  expect(files.get(abs(first))).toBe('occupied')
  expect(files.get(abs(conflictCopyVariant(first, 2)))).toBe(current)
  expect(files.size).toBe(3)
  expect(writeFile).toHaveBeenCalledTimes(2)
})

it('冲突副本写失败时拒绝重放，不能覆盖原表', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(cell('other'))
  put(db, raw)
  writeFile.mockRejectedValueOnce(new Error('Write failed'))
  await expect(bridge.writeDatabaseCas!(db, cell('local'), textFingerprint(serializeDb(cell('base'))))).rejects.toThrow('Write failed')
  expect([...files]).toEqual([[abs(db), raw]])
})

it.each([1, 3])('同一图形冲突，另存合并会舍弃的图形版本，保留画板扩展名，本地版本 %i', async version => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDrawStore } = await import('../amadeus/store/drawingStore')
  const path = 'Notes/Shape.excalidraw.md'
  const scene = (v: number) => JSON.stringify({ elements: [{ id: 'shape', version: v, versionNonce: v, x: v }] })
  const base = blankDrawing(scene(0))
  const other = blankDrawing(scene(2))
  put(path, base)
  await useDrawStore.getState().reload(path, path)
  useDrawStore.getState().save(path, scene(version))
  readFile.mockImplementationOnce(async () => { put(path, other); return base })
  await useDrawStore.getState().flushAll(true)
  const copy = [...files.keys()].find(p => p.includes('(conflict '))
  expect(copy).toMatch(/\.excalidraw\.md$/)
  expect(parseDrawing(files.get(copy!)!)!.sceneJson).toBe(scene(Math.min(version, 2)))
  expect(JSON.parse(parseDrawing(files.get(abs(path))!)!.sceneJson)).toEqual({
    ...JSON.parse(scene(Math.max(version, 2))), appState: {}, files: {},
  })
  expect(files.size).toBe(2)
})

it('画板在读写之间新增的笔画与本地笔画一起保存', async () => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDrawStore } = await import('../amadeus/store/drawingStore')
  const scene = (id: string) => JSON.stringify({ elements: [{ id, version: 1, versionNonce: 1 }] })
  const base = blankDrawing('{"elements":[]}')
  put(board, base)
  await useDrawStore.getState().load(board, board)
  useDrawStore.getState().save(board, scene('local'))
  readFile.mockImplementationOnce(async () => { put(board, blankDrawing(scene('other'))); return base })
  await useDrawStore.getState().flushAll(true)
  const saved = JSON.parse(parseDrawing(files.get(abs(board))!)!.sceneJson)
  expect(saved.elements.map((el: { id: string }) => el.id).sort()).toEqual(['local', 'other'])
  expect(writeFile).toHaveBeenCalledTimes(1)
})

// 只装手机的库桥代理，隔离原生服务、网络和渲染入口。
vi.mock('../../../../mobile/src/mobileShim', () => ({ installMobileShim: async () => true }))
vi.mock('../../../../mobile/src/mobileEntry', () => ({}))
vi.mock('../../../../mobile/src/plugins/installMobilePlugins', () => ({
  installMobilePlugins: () => ({ host: { fileExtensions: async () => [] } }),
}))
vi.mock('../../../../mobile/src/plugins/capacitorPluginFs', () => ({
  capacitorPluginStorageFs: () => ({}), pluginStorageBaseUrl: async () => null,
}))
vi.mock('../../../../mobile/src/plugins/pluginStorageHost', () => ({ createMobilePluginStorage: () => ({}) }))
vi.mock('@/services/engine/cloudBase', () => ({ cloudApiBaseOf: () => '' }))
vi.mock('@/stores/appStore', () => ({ useApp: {} }))
vi.mock('@webamadeus/cloudCollab', () => ({ installCloudCollab: vi.fn() }))
const bridgeReady = vi.fn()
const cloudWrite = vi.fn<NonNullable<AmadeusApi['writeDatabaseCas']>>()
const stopCloudChanges = vi.fn()
vi.mock('@webamadeus/cloudBridge', () => ({
  createCloudAmadeusBridge: () => ({
    readDatabase: async () => ({ status: 'ok', path: db, data: table(), version: '42' }),
    writeDatabaseCas: cloudWrite,
    onDbExternalChange: () => stopCloudChanges,
  }),
  setCloudNotify: bridgeReady,
}))

async function openPhoneProxy(side: 'local' | 'cloud') {
  vi.resetModules()
  resetDocs.mockClear()
  bridgeReady.mockClear()
  cloudWrite.mockReset()
  stopCloudChanges.mockClear()
  vi.stubGlobal('navigator', { language: 'zh-CN' })
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'amadeus_vault_mode' ? side : null, setItem: vi.fn() })
  vi.stubGlobal('window', { tangu: { getConfig: async () => ({}) }, addEventListener: vi.fn(), dispatchEvent: vi.fn() })
  const main = '../../../../mobile/src/main'
  await import(/* @vite-ignore */ main)
  const host = window as unknown as { amadeusVaultMode: { side: string; switch(side: 'cloud' | 'local'): Promise<void> } }
  await vi.waitFor(() => expect(bridgeReady).toHaveBeenCalled())
  return host
}

it('手机切库后原桥才返回冲突，插件不能在新库重读和重放', async () => {
  const host = await openPhoneProxy('cloud')
  const { mutateDbCas } = await import('../amadeus/plugins/pluginDb')
  const raw = serializeDb(table())
  put(db, raw)
  cloudWrite.mockImplementationOnce(async () => {
    await host.amadeusVaultMode.switch('local')
    return { ok: false, version: '42' }
  })
  const edit = vi.fn(() => table('Other'))
  await expect(mutateDbCas(window.amadeus, db, edit)).rejects.toThrow()
  expect(host.amadeusVaultMode.side).toBe('local')
  expect(edit).toHaveBeenCalledTimes(1)
  expect(writeFile).not.toHaveBeenCalled()
  expect(files.get(abs(db))).toBe(raw)
})

it('手机切回本地库，表的改名通知跟随新桥，取消订阅后不再通知', async () => {
  const host = await openPhoneProxy('cloud')
  const api = window.amadeus!
  const changed = vi.fn()
  const unsubscribe = api.onDbExternalChange(changed)
  await host.amadeusVaultMode.switch('local')
  expect(stopCloudChanges).toHaveBeenCalled()
  put(db, serializeDb(table()))
  put(related, relatedText(db))
  await api.renameDbFile(db, 'Plan')
  expect(changed).toHaveBeenCalledWith(related)
  unsubscribe()
  changed.mockClear()
  await api.renameDbFile('Notes/Plan.db', 'Work')
  expect(changed).not.toHaveBeenCalled()
})

it('另一窗口移走画板后拒绝切库，原文件恢复后仍能保存待写笔画', async () => {
  const host = await openPhoneProxy('local')
  const { useDrawStore } = await import('../amadeus/store/drawingStore')
  const original = blankDrawing('{"elements":[]}')
  const scene = JSON.stringify({ elements: [{ id: 'line', version: 1, versionNonce: 1 }] })
  put(board, original)
  await useDrawStore.getState().load(board, board)
  useDrawStore.getState().save(board, scene)
  files.delete(abs(board))
  await expect(host.amadeusVaultMode.switch('cloud')).rejects.toThrow('仍在当前智库')
  expect(host.amadeusVaultMode.side).toBe('local')
  expect(resetDocs).not.toHaveBeenCalled()
  expect(files.has(abs(board))).toBe(false)
  put(board, original)
  await host.amadeusVaultMode.switch('cloud')
  expect(host.amadeusVaultMode.side).toBe('cloud')
  expect(parseDrawing(files.get(abs(board))!)?.sceneJson).toBe(scene)
})

it('移走多维表后严格保存和切库都拒绝，恢复原文后只写入一次再切库', async () => {
  const host = await openPhoneProxy('local')
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  const path = 'Notes/Move.db'
  const initial = serializeDb(taggedTable())
  put(path, initial)
  await useDbStore.getState().load(path, path)
  const edit = vi.fn(appendLocal)
  useDbStore.getState().mutate(path, edit)
  const pending = useDbStore.getState().entries[path]
  files.delete(abs(path))
  try {
    await expect(useDbStore.getState().flushAll(true)).rejects.toThrow('could not be saved')
    await expect(host.amadeusVaultMode.switch('cloud')).rejects.toThrow('仍在当前智库')
    expect(host.amadeusVaultMode.side).toBe('local')
    expect(resetDocs).not.toHaveBeenCalled()
    expect(files.has(abs(path))).toBe(false)
    expect(writeFile).not.toHaveBeenCalled()
    expect(dbBusy(path)).toBe(true)
    expect(useDbStore.getState().entries[path]).toBe(pending)
    put(path, initial)
    await useDbStore.getState().flushAll(true)
    expect(dbBusy(path)).toBe(false)
    await host.amadeusVaultMode.switch('cloud')
    expect(host.amadeusVaultMode.side).toBe('cloud')
    expect(edit).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readText(abs(path)))).toEqual(appendLocal(taggedTable()))
  } finally {
    useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
  }
})

it('手机切库时未写入的表仍在原库，保存成功后才能换桥', async () => {
  const host = await openPhoneProxy('local')
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  expect(host.amadeusVaultMode.side).toBe('local')
  const localWrite = window.amadeus!.writeDatabaseCas!
  const path = 'Notes/Switch.db'
  put(path, serializeDb(table()))
  await useDbStore.getState().load(path, path)
  expect(useDbStore.getState().entries[path].status).toBe('ok')
  useDbStore.getState().mutate(path, () => cell('local'))
  expect(dbBusy(path)).toBe(true)
  writeFile.mockRejectedValueOnce(new Error('Write failed'))
  try {
    await expect(host.amadeusVaultMode.switch('cloud')).rejects.toThrow('仍在当前智库')
    expect(host.amadeusVaultMode.side).toBe('local')
    expect(resetDocs).not.toHaveBeenCalled()
    expect(dbBusy(path)).toBe(true)
    await host.amadeusVaultMode.switch('cloud')
    expect(host.amadeusVaultMode.side).toBe('cloud')
    expect(resetDocs).toHaveBeenCalledTimes(1)
    expect(files.get(abs(path))).toBe(serializeDb(cell('local')))
    await expect(localWrite(path, table(), textFingerprint(serializeDb(cell('local'))))).rejects.toThrow()
    expect(files.get(abs(path))).toBe(serializeDb(cell('local')))
  } finally {
    useDbStore.getState().dropByPath(path)
  }
})
