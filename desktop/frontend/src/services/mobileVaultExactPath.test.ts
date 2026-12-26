// 手机本地库:独立视图和重读传 pagePath = ref = 已解析的路径,只认这一个文件,不被别处的同名文件顶替(与桌面 vaultManager、云桥同一条规矩)。
// fsAdapter 换成内存替身。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import { textFingerprint } from '@amadeus-shared/writeConflict'

const files = new Map<string, string>()
function readText(path: string): string {
  const raw = files.get(path)
  if (raw === undefined) throw new Error('File does not exist')
  return raw
}
const readFile = vi.fn(async (path: string) => readText(path))
const writeFile = vi.fn(async (path: string, text: string) => { files.set(path, text) })

vi.mock('path-browserify', async () => {
  const p = await import('node:path')
  return { default: p.posix }
})
vi.mock('../../../../mobile/src/amadeus/fsAdapter', () => ({
  fs: {
    readFile, writeFile,
    async mkdir() {},
    async webUrl() { return '' },
    async stat(path: string) {
      if (!files.has(path)) throw new Error('File does not exist')
      return { isDirectory: () => false, size: files.get(path)!.length, mtimeMs: 1 }
    },
    async rm(path: string) { files.delete(path) },
    async rename(from: string, to: string) {
      for (const [p, text] of [...files]) {
        if (p !== from && !p.startsWith(from + '/')) continue
        files.delete(p)
        files.set(to + p.slice(from.length), text)
      }
    },
    async access(abs: string) { if (!files.has(abs)) throw new Error('File does not exist') },
    async readdir(abs: string, opts?: { withFileTypes: boolean }) {
      const pre = `${abs}/`
      const names = new Set([...files.keys()].filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('/')[0]))
      if (!opts?.withFileTypes) return [...names]
      return [...names].map((name) => ({ name, isFile: () => files.has(pre + name), isDirectory: () => !files.has(pre + name) }))
    },
  },
}))

// 经变量路径动态引:不把手机端源码(path-browserify 无类型声明)拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as {
  VaultManager: new () => { setRoot(p: string): void; resolveAttachment(page: string, ref: string): Promise<string | null> }
}
const MOBILE_BRIDGE = '../../../../mobile/src/amadeus/mobileAmadeusBridge'
const { createMobileAmadeusBridge } = (await import(/* @vite-ignore */ MOBILE_BRIDGE)) as { createMobileAmadeusBridge(): AmadeusApi }

const abs = (rel: string): string => `/vault/${rel}`
const put = (rel: string, text = ''): void => { files.set(abs(rel), text) }
const open = (): InstanceType<typeof VaultManager> => { const v = new VaultManager(); v.setRoot('/vault'); return v }

beforeEach(() => {
  files.clear()
  readFile.mockReset()
  writeFile.mockReset()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), addEventListener: vi.fn() })
})
afterEach(() => vi.unstubAllGlobals())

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

it('数据库以所读原文为版本，两个桥从同一版本保存只有一个成功', async () => {
  const raw = JSON.stringify(table())
  put(db, raw)
  put('Notes/' + db, 'other')
  const a = createMobileAmadeusBridge()
  const b = createMobileAmadeusBridge()
  const read = await a.readDatabase(db, db)
  expect(read).toEqual({ status: 'ok', data: table(), path: db, version: textFingerprint(raw) })
  if (read.status !== 'ok') throw new Error('Missing data')
  const next = serializeDb(table('First'))
  const version = textFingerprint(next)
  expect(await Promise.all([
    a.writeDatabaseCas!(db, table('First'), read.version!),
    b.writeDatabaseCas!('./' + db, table('Second'), read.version!),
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
  expect(await bridge.writeDatabaseCas!(db, table(), first.version)).toEqual({ ok: false, version: '' })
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

it('写入失败后释放锁，重试仍比对盘上的版本', async () => {
  const bridge = createMobileAmadeusBridge()
  const raw = serializeDb(table())
  const base = textFingerprint(raw)
  put(db, raw)
  writeFile.mockRejectedValueOnce(new Error('Write failed'))
  await expect(bridge.writeDatabaseCas!(db, table('First'), base)).rejects.toThrow('Write failed')
  expect(files.get(abs(db))).toBe(raw)
  expect(await bridge.writeDatabaseCas!(db, table('Retry'), base)).toMatchObject({ ok: true })
  expect(files.get(abs(db))).toBe(serializeDb(table('Retry')))
})

it.each(['loadPage', 'reconcilePage', 'renamePage'] as const)('%s 读不到已删除的页面时不补建，显式新建仍能打开', async method => {
  const bridge = createMobileAmadeusBridge()
  const path = 'Notes/Page.md'
  const { manifest } = await bridge.newPage(path)
  expect((await bridge.loadPage(path)).manifest.id).toBe(manifest.id)
  await bridge.deletePage(path)
  vi.mocked(localStorage.setItem).mockClear()
  writeFile.mockClear()
  const read = method === 'loadPage' ? bridge.loadPage(path)
    : method === 'reconcilePage' ? bridge.reconcilePage(path, manifest, {})
    : bridge.renamePage(path, 'Page', manifest, {})
  await expect(read).rejects.toThrow('Note not found')
  expect(writeFile).not.toHaveBeenCalled()
  expect(localStorage.setItem).not.toHaveBeenCalled()
  expect(files.size).toBe(0)
})

// 暂停在比对结束、写入尚未完成时，给另一个桥一次完整的事件循环执行改名或删除。
async function overlapWrite(write: () => Promise<unknown>, other: () => Promise<unknown>) {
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
  } finally { release() }
  return Promise.all([first, second])
}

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
  const raw = serializeDb(table())
  const next = serializeDb(table('Saved'))
  put(path, raw)
  const [first, second] = await overlapWrite(
    () => a.writeTextFile('./' + path, next, { base: textFingerprint(raw) }),
    () => path === db ? b.writeDatabaseCas!(path, table('Late'), textFingerprint(raw))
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
  type Run = () => Promise<unknown>
  const held: [string, LockMode][] = []
  const request = async (name: string, opts: LockOptions | Run, fn?: Run) => {
    const mode = typeof opts === 'function' ? 'exclusive' : opts.mode!
    held.push([name, mode])
    try { return await (typeof opts === 'function' ? opts : fn!)() }
    finally { held.pop() }
  }
  vi.stubGlobal('navigator', { locks: { request } })
  const bridge = createMobileAmadeusBridge()
  await bridge.openVault()
  const seen: typeof held[] = []
  writeFile.mockImplementation(async (path, text) => { seen.push([...held]); files.set(path, text) })
  await bridge.writeDatabase(db, table())
  await bridge.writeDatabaseCas!('./' + db, table('Edited'), textFingerprint(serializeDb(table())))
  await bridge.writeDrawing(board, 'base')
  await bridge.writeDrawing(board, 'next', textFingerprint('base'))
  expect(seen).toHaveLength(4)
  expect(seen[0].map(([, mode]) => mode)).toEqual(['shared', 'exclusive'])
  expect(seen[0]).toEqual(seen[1])
  expect(seen[2]).toEqual(seen[3])
  expect(seen[0][1]).not.toEqual(seen[2][1])
  const remove = vi.fn(request)
  vi.stubGlobal('navigator', { locks: { request: remove } })
  await bridge.deletePage(db)
  expect(remove).toHaveBeenCalledWith(seen[0][0][0], { mode: 'exclusive' }, expect.any(Function))
  expect(held).toEqual([])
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
  expect(await bridge.writeDatabaseCas!(db, table('Late'), textFingerprint(serializeDb(table())))).toMatchObject({ ok: false })
  expect(files.has(abs(db))).toBe(false)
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

vi.mock('../amadeus/store/pageStore', () => ({
  onNotePathGone: () => () => {},
  usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} },
}))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: () => {} }))
vi.mock('../amadeus/api', () => ({ get amadeus() { return window.amadeus } }))

it('多维表保存遇到新版本时，重读后只重放一次本地新增行', async () => {
  window.amadeus = createMobileAmadeusBridge()
  const { useDbStore, dbBusy } = await import('../amadeus/store/dbStore')
  put(db, serializeDb(table()))
  await useDbStore.getState().load(db, db)
  useDbStore.getState().mutate(db, data => ({ ...data, rows: [...data.rows, { id: 'local', cells: {} }] }))
  put(db, serializeDb({ ...table(), rows: [{ id: 'other', cells: {} }] }))
  await useDbStore.getState().flushAll(true)
  expect(JSON.parse(files.get(abs(db))!).rows.map((r: { id: string }) => r.id)).toEqual(['other', 'local'])
  expect(writeFile).toHaveBeenCalledTimes(1)
  expect(dbBusy(db)).toBe(false)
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
