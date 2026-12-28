import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { DbReadResult, TextWriteOptions } from '@amadeus-shared/ipc'
import type { DbDraft } from './dbDrafts'

const path = 'tables/T.db', other = '项目:甲/U.db', root = 'cloud://v', api = 'https://example.invalid/api'
const account = api + '::A'
const row = (id: string, value = id) => ({ id, cells: { c: value } })
const table = (name = 'First title'): DbFile => ({
  version: 1, name, columns: [{ id: 'c', name: 'Text', type: 'text' }], rows: [row('one')],
})
const append = (id: string) => (d: DbFile): DbFile => ({ ...d, rows: [...d.rows, row(id)] })
const edit = (value: string) => (d: DbFile): DbFile => ({ ...d, rows: d.rows.map(r => r.id === 'one' ? row('one', value) : r) })
const files = new Map<string, { data: DbFile; version: number }>()
const put = (data: DbFile, p = path) => {
  const version = (files.get(p)?.version ?? 0) + 1
  files.set(p, { data: structuredClone(data), version })
  return String(version)
}
const disk = (p = path) => files.get(p)!.data
const storage = new Map<string, string>()
const copies = new Map<string, string>()
const getItem = vi.fn((k: string) => storage.get(k) ?? null)
const setItem = vi.fn((k: string, v: string) => { storage.set(k, v) })
const removeItem = vi.fn((k: string) => { storage.delete(k) })
const keys = () => [...storage.keys()].filter(k => k.startsWith('amadeus.dbDraft:account:'))
const draft = (key = keys()[0]): DbDraft => JSON.parse(storage.get(key)!)
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const fail = () => { throw new Error('offline') }
function gate() {
  let release!: () => void
  const wait = new Promise<void>(done => { release = done })
  return { wait, release }
}
function seed(mine = append('R')(disk()), p = path, owner = 'closed', at = Date.now()) {
  const key = 'amadeus.dbDraft:account:' + [account, root, p, owner, 1].map(encodeURIComponent).join(':')
  const base = disk(p)
  storage.set(key, JSON.stringify({ v: 1, at, account, root, path: p, name: mine.name, base, mine, tableId: base.tableId }))
  return key
}

let fault: '' | 'offline' | 'lost'
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  files.clear()
  storage.clear()
  copies.clear()
  put(table())
  put(table('Second title'), other)
  fault = ''
  vi.stubGlobal('localStorage', {
    get length() { return storage.size },
    key: (i: number) => [...storage.keys()][i] ?? null, getItem, setItem, removeItem,
  })
  vi.stubGlobal('navigator', {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

// Reloading the modules gives each window its own queue and quit handler. Only the cloud and storage survive.
async function boot(user = 'A', origin = api) {
  vi.resetModules()
  const usePageStore = createStore(() => ({
    vaultRoot: null as string | null, onlineVault: null as { account: string } | null,
  }))
  vi.doMock('./pageStore', () => ({
    usePageStore, onNotePathGone: (cb: typeof moved) => { moved = cb; return () => {} },
    flushAllScopes: (strict: boolean, opts?: { retainOnlineDb?: boolean }) => get().flushAll(strict, opts?.retainOnlineDb),
  }))
  vi.doMock('../../services/interactionLock', () => ({ holdInteraction: () => () => {} }))
  vi.doMock('./automationKick', () => ({ kickAutomation: vi.fn() }))
  const read = vi.fn(async (_page: string, ref: string): Promise<DbReadResult> => {
    const p = ref === 'T.db' ? path : ref
    const file = files.get(p)
    return file ? { status: 'ok', path: p, data: structuredClone(file.data), version: String(file.version) } : { status: 'missing' }
  })
  const write = vi.fn(async (p: string, data: DbFile, base: string) => {
    const version = String(files.get(p)?.version ?? 0)
    if (base !== version) return { ok: false, version }
    if (fault === 'offline') fail()
    const saved = put(data, p)
    if (fault === 'lost') fail()
    return { ok: true, version: saved }
  })
  const readCopy = vi.fn(async (p: string) => copies.get(p) ?? null)
  const copy = vi.fn(async (p: string, content: string, _opts: TextWriteOptions) => {
    if (copies.has(p)) return { ok: false, current: copies.get(p) }
    copies.set(p, content)
    return { ok: true }
  })
  const openDb = vi.fn()
  vi.doMock('../../amadeusNav', () => ({ openDb }))
  let issued = 0
  let moved!: (from: string, kind: 'file' | 'folder', to: string | null) => void
  const events = new EventTarget()
  const report = vi.fn()
  let quit!: () => Promise<void>
  let prepare!: () => Promise<void>
  vi.stubGlobal('window', {
    localStorage, navigator, addEventListener: events.addEventListener.bind(events),
    amadeus: { readDatabase: read, writeDatabaseCas: write, readTextFile: readCopy, writeTextFile: copy },
    tangu: { cloudWeb: true, onAuthWillChange: (cb: typeof prepare) => { prepare = cb; return () => {} }, onQuitSave: (cb: typeof quit) => { quit = cb }, reportOpenEditors: report },
  })
  const { setLocaleGlobal } = await import('../../i18n')
  setLocaleGlobal('zh')
  const targets = await import('../../services/engine/targets')
  targets.installEngineHost({
    cfg: () => ({ token: user ? 'test.' + btoa(JSON.stringify({ sub: user, iat: issued })) + '.test' : '', backendUrl: '', modelId: '' }),
    desktopConfig: () => origin ? { cloudApiBase: origin } : null,
  })
  const { useDbStore } = await import('./dbStore')
  const { useNotifications } = await import('../../stores/notificationStore')
  const get = useDbStore.getState
  const { installAccountTransition } = await import('../../services/accountTransition')
  installAccountTransition()
  const mount = (vaultRoot: string | null = root, desktop = true) => usePageStore.setState({
    vaultRoot, onlineVault: desktop && vaultRoot ? { account: targets.accountStorageId()! } : null,
  })
  return {
    get, read, write, readCopy, copy, quit, mount, openDb, prepare,
    dirty: () => report.mock.calls.at(-1)?.[0] ?? 0,
    notices: () => useNotifications.getState().items.map(n => n.text),
    open: () => useNotifications.getState().items.find(n => n.action?.label === '打开副本')!.action!.run(),
    signIn: (next: string) => { user = next; issued++; targets.notifyAccountStorageChanged() },
    configure: () => { origin = api; targets.notifyAccountStorageChanged() },
    move: (to: string) => { files.set(to, files.get(path)!); files.delete(path); moved(path, 'file', to) },
    leave: () => mount(null), unload: () => events.dispatchEvent(new Event('beforeunload')),
    changed: (key: string) => events.dispatchEvent(Object.assign(new Event('storage'), { key })),
    async start(desktop = true) { mount(root, desktop); await get().load(path, path) },
    change: (fn = append('mine')) => get().mutate(path, fn),
  }
}

async function reopen() {
  vi.clearAllTimers()
  fault = ''
  const f = await boot()
  f.mount()
  await tick(1100)
  return f
}

it.each([false, true])('keeps an undo after a lost reply with a concurrent remote append = %s', async remote => {
  const f = await boot()
  await f.start()
  fault = 'lost'
  f.change(edit('A'))
  await f.get().flushAll()
  expect(disk()).toEqual(edit('A')(table()))
  f.change(edit('one'))
  f.leave()
  if (remote) put(append('remote')(disk()))
  await reopen()
  expect(disk()).toEqual(remote ? append('remote')(table()) : table())
  expect(keys()).toEqual([])
})

it.each([true, false])('saves an unconfirmed edit to the moved table when the old path is reused = %s', async reused => {
  const f = await boot()
  await f.start()
  fault = 'lost'
  f.change()
  await f.get().flushAll()
  f.move('moved/T.db')
  const stranger = { ...table('Stranger'), tableId: 'stranger' }
  if (reused) put(stranger)
  await f.get().reload(path, path)
  fault = ''
  await tick(4100)
  expect(disk('moved/T.db')).toEqual(append('mine')(table()))
  expect(files.get(path)?.data).toEqual(reused ? stranger : undefined)
  expect(copies.size).toBe(0)
  expect(keys()).toEqual([])
})

it('recognizes a column deletion that landed without a reply on a table with no id', async () => {
  const two = { ...table(), columns: [...table().columns, { id: 'd', name: 'Extra', type: 'text' as const }] }
  put(two)
  const f = await boot()
  await f.start()
  fault = 'lost'
  f.change(() => table())
  await f.get().flushAll()
  f.leave()
  await reopen()
  expect(disk()).toEqual(table())
  expect(copies.size).toBe(0)
  expect(keys()).toEqual([])
})

it('keeps an append and a later cell edit across a lost reply and quit', async () => {
  const f = await boot()
  await f.start()
  fault = 'lost'
  f.change()
  await f.get().flushAll()
  const follow = vi.fn(edit('last'))
  f.change(append('more'))
  f.change(follow)
  put(append('remote')(disk()))
  fault = ''
  await f.quit()
  expect(disk().rows).toEqual([row('one', 'last'), row('mine'), row('remote'), row('more')])
  expect(follow).toHaveBeenCalledOnce()
  expect(keys()).toEqual([])
})

it('settles a recovered append and another append together when the reply is lost', async () => {
  seed()
  const f = await boot()
  f.mount()
  await tick()
  f.change(append('F'))
  fault = 'lost'
  await f.get().flushAll()
  fault = ''
  await tick(1000)
  expect(disk().rows).toEqual([row('one'), row('R'), row('F')])
  expect(keys()).toEqual([])
})

it.each(['row', 'id', 'columns', 'missing', 'cell'])('protects edits made after recovery when another writer changes %s', async kind => {
  const base = table()
  if (kind === 'columns') base.columns.push({ id: 'b', name: 'B', type: 'text' })
  else base.tableId = 'original'
  put(base)
  seed()
  const f = await boot()
  f.mount()
  await tick()
  f.change(edit('local'))
  const mine = edit('local')(append('R')(base))
  const remote = kind === 'row' ? { ...base, rows: [] } : kind === 'cell' ? edit('remote')(base)
    : kind === 'columns' ? table('New table') : { ...base, tableId: 'replacement' }
  if (kind === 'missing') files.delete(path)
  else put(remote)
  await tick(1100)
  if (kind === 'row') expect(disk()).toEqual(mine)
  else {
    if (kind === 'missing') expect(files.has(path)).toBe(false)
    else expect(disk()).toEqual(kind === 'cell' ? append('R')(remote) : remote)
    expect([...copies.values()].map(v => JSON.parse(v))).toEqual([{ ...mine, tableId: undefined }])
    expect(f.notices()).toEqual([expect.stringMatching(kind === 'cell' ? /同一.*格.*整张表/ : /原表.*整张表/)])
  }
  expect(keys()).toEqual([])
  await f.get().flushAll(true)
})

it.each(['rows', 'columns', 'views'] as const)('keeps %s order and widths despite different JSON key order', async key => {
  const base = append('two')(table())
  base.columns.push({ id: 'b', name: 'B', type: 'text' })
  base.views = ['a', 'b'].map(id => ({ id, name: id, type: 'table' }))
  put(base)
  const mine = { ...base, [key]: [...base[key]!].reverse() }
  if (key === 'columns') mine.columns = mine.columns.map(c => ({ ...c, width: 195 }))
  seed(mine)
  put({ name: base.name, version: 1, views: base.views, rows: base.rows, columns: base.columns })
  await reopen()
  expect(disk()).toEqual(mine)
  expect(copies.size).toBe(0)
})

it('copies a local reorder lost during merge with another edit', async () => {
  const base = append('two')(table())
  put(base)
  const mine = { ...base, rows: [...base.rows].reverse() }
  seed(mine)
  put(edit('remote')(base))
  await reopen()
  expect(disk()).toEqual(edit('remote')(base))
  expect(JSON.parse([...copies.values()][0])).toEqual(mine)
})

it.each([false, true])('recovers after a one-second in-flight write without unload, already saved = %s', async landed => {
  const f = await boot()
  await f.start()
  f.write.mockImplementationOnce(async (p, data) => {
    if (landed) put(data, p)
    return new Promise<never>(() => {})
  })
  f.change()
  await tick(1499)
  expect(keys()).toEqual([])
  f.change(edit('last'))
  await tick(1)
  expect(draft()).toMatchObject({ base: table(), sent: append('mine')(table()), mine: edit('last')(append('mine')(table())) })
  await reopen()
  expect(disk()).toEqual(edit('last')(append('mine')(table())))
  expect(keys()).toEqual([])
})

it('refreshes the backup if editing continues while the server is unresponsive', async () => {
  const f = await boot()
  await f.start()
  f.write.mockImplementation(() => new Promise(() => {}))
  f.change()
  await tick(1600)
  f.change(append('late'))
  await tick(500)
  await reopen()
  expect(disk().rows).toEqual([row('one'), row('mine'), row('late')])
})

it('unload saves the latest edit synchronously while a request is pending, then keeps only the suffix', async () => {
  const f = await boot()
  await f.start()
  const g = gate(), write = f.write.getMockImplementation()!
  f.write.mockImplementationOnce(async (...args) => { await g.wait; return write(...args) })
  f.change()
  const first = f.get().flushAll()
  f.change(append('last'))
  f.unload()
  expect(draft().mine.rows).toEqual([row('one'), row('mine'), row('last')])
  g.release()
  await first
  expect(draft().base).toEqual(disk())
  expect(draft().sent).toBeUndefined()
  put(table())
  await reopen()
  expect(disk()).toEqual(append('last')(table()))
})

it('does not replay a rejected edit when the replacement has the same columns but no table ID', async () => {
  const original = { ...table(), tableId: 'original' }
  const version = put(original)
  const f = await boot()
  f.mount()
  await f.get().load('notes/n.md', 'T.db')
  f.get().mutate('T.db', append('mine'))
  const replacement = table('Replacement')
  put(replacement)
  const saved = await f.get().flushAll(true).then(() => true, () => false)
  const mine = append('mine')(original)
  expect.soft(saved).toBe(false)
  expect.soft(disk()).toEqual(replacement)
  expect.soft(f.write.mock.calls).toEqual([[path, mine, version]])
  expect.soft(f.get().entries[path]).toMatchObject({ status: 'ok', path, data: mine, base: original, version, needsRefresh: true })
  expect(f.get().entries['T.db']).toBe(f.get().entries[path])
  expect(f.copy).not.toHaveBeenCalled()
  expect(f.dirty()).toBe(1)
})

it('does not settle a snapshot from a read issued before the write lost its reply', async () => {
  const f = await boot(), g = gate()
  await f.start()
  const read = f.read.getMockImplementation()!
  f.read.mockImplementationOnce(async (...args) => {
    const result = await read(...args)
    await g.wait
    return result
  })
  const late = f.get().reload(path, path)
  f.change()
  fault = 'lost'
  await f.get().flushAll()
  const pending = f.get().entries[path]
  g.release()
  await late
  expect(f.get().entries[path]).toBe(pending)
  expect(draft().mine).toEqual(disk())
  expect(f.dirty()).toBe(1)
  await f.get().flushAll(true)
  expect(keys()).toEqual([])
  expect(disk()).toEqual(append('mine')(table()))
  expect(f.write).toHaveBeenCalledOnce()
  expect(f.copy).not.toHaveBeenCalled()
})

it('only an exact path can retire a snapshot when the remote table loses its ID', async () => {
  const original = { ...table(), tableId: 'original' }
  put(original)
  const f = await boot()
  await f.start()
  await f.get().load('notes/n.md', 'T.db')
  f.change()
  fault = 'offline'
  await f.get().flushAll()
  const replacement = table('Replacement')
  put(replacement)
  expect(await f.get().reload('notes/n.md', 'T.db')).toBe(false)
  expect(f.copy).not.toHaveBeenCalled()
  expect(f.get().entries[path]).toMatchObject({ path, needsRefresh: true, data: append('mine')(original) })
  expect(draft().mine).toEqual(append('mine')(original))
  await f.get().flushAll(true)
  expect([...copies.values()].map(v => JSON.parse(v))).toEqual([append('mine')(table())])
  expect(f.get().entries[path]).toMatchObject({ status: 'ok', path, data: replacement })
  expect(disk()).toEqual(replacement)
  expect(f.write).toHaveBeenCalledOnce()
  expect(keys()).toEqual([])
})

it('replays functions on an ordinary version refusal and cancels the backup timer on success', async () => {
  const f = await boot()
  await f.start()
  const op = vi.fn(append('local'))
  f.change(op)
  put(append('remote')(disk()))
  await tick(2000)
  expect(disk().rows).toEqual([row('one'), row('remote'), row('local')])
  expect(op).toHaveBeenCalledTimes(2)
  expect(keys()).toEqual([])
  expect(setItem.mock.calls.filter(([k]) => k.startsWith('amadeus.dbDraft:'))).toEqual([])
})

it.each(['', 'https://default.invalid/api'])('rekeys pending changes and restores other records when config arrives from "%s"', async origin => {
  seed(append('restored')(disk(other)), other)
  const f = await boot('A', origin)
  await f.start(false)
  fault = 'offline'
  f.change()
  await f.get().flushAll()
  f.write.mockClear()
  f.configure()
  expect(keys().map(k => draft(k).account)).toEqual([account, account])
  fault = ''
  await tick(4100)
  expect(disk()).toEqual(append('mine')(table()))
  expect(disk(other)).toEqual(append('restored')(table('Second title')))
  expect(keys()).toEqual([])
  expect(f.dirty()).toBe(0)
  expect(f.write.mock.calls.map(([p]) => p).sort()).toEqual([other, path].sort())
})

it.each(['B', ''])('stops a cloud mount on token change to "%s" before unmount', async user => {
  const f = await boot()
  await f.start(false)
  f.change()
  f.signIn(user)
  await tick(6100)
  expect(f.write).not.toHaveBeenCalled()
  expect(draft().account).toBe(account)
  expect(f.dirty()).toBe(0)
  await f.get().flushAll(true)
  expect(JSON.stringify(f.notices())).not.toContain('First title')
  f.leave()
  expect(f.notices()).toEqual([expect.stringContaining(user ? '另一个账号' : '重新登录')])
  await reopen()
  expect(disk()).toEqual(append('mine')(table()))
})

it('keeps saving when the same user signs in again without a remount', async () => {
  const f = await boot()
  await f.start(false)
  f.change()
  f.signIn('A')
  await tick(1000)
  expect(disk()).toEqual(append('mine')(table()))
  f.signIn('')
  f.change(append('late'))
  await tick(1000)
  expect(disk()).toEqual(append('mine')(table()))
  f.signIn('A')
  await tick(4100)
  expect(disk().rows.map(r => r.id)).toEqual(['one', 'mine', 'late'])
  expect(keys()).toEqual([])
  expect(f.dirty()).toBe(0)
})

it('does not read, name or report a different account or vault as dirty', async () => {
  const key = seed()
  const f = await boot('B')
  f.mount()
  await f.get().load(other, other)
  expect(f.get().entries[other].data!.name).toBe('Second title')
  await tick(3500)
  expect(f.notices()).toEqual([expect.stringContaining('另一个账号')])
  expect(JSON.stringify(f.notices())).not.toContain('First title')
  expect(f.dirty()).toBe(0)
  f.signIn('A')
  f.mount('cloud://other')
  await tick(3500)
  expect(getItem).not.toHaveBeenCalledWith(key)
  expect(f.read.mock.calls).toEqual([[other, other]])
  expect(f.dirty()).toBe(0)
})

it('uses the desktop account namespace for a closed vault', async () => {
  const { createHash } = await import('node:crypto')
  const key = seed()
  const hash = createHash('sha256').update(account).digest('hex')
  storage.set(key.replace(encodeURIComponent(account), hash), JSON.stringify({ ...draft(), account: hash }))
  storage.delete(key)
  const f = await boot()
  expect(f.notices()).toEqual([expect.stringContaining('打开原来的在线库后会接着存')])
  f.signIn('B')
  expect(f.notices()).toEqual([expect.stringContaining('另一个账号')])
  f.signIn('A')
  expect(f.notices()).toEqual([expect.stringContaining('1 张')])
})

function locks() {
  const held = new Set<string>()
  const request = vi.fn(async (key: string, options: unknown, cb?: (lock: object | null) => Promise<void>) => {
    const run = cb ?? options as (lock: object | null) => Promise<void>
    if (held.has(key)) return run(null)
    held.add(key)
    try { await run({}) } finally { held.delete(key) }
  })
  vi.stubGlobal('navigator', { locks: { request } })
  return { held, request }
}

it('takes over after a storage event and lock release without remounting or reading a live owner', async () => {
  const { held } = locks()
  const f = await boot()
  f.mount()
  const lock = 'amadeus.dbDraft:closed'
  held.add(lock)
  const key = seed()
  f.changed(key)
  await tick(3100)
  expect(getItem).not.toHaveBeenCalledWith(key)
  expect(f.dirty()).toBe(0)
  await f.get().flushAll(true)
  held.delete(lock)
  await tick(3600)
  expect(disk()).toEqual(append('R')(table()))
  expect(keys()).toEqual([])
  f.leave()
  await tick()
  expect(held.has(lock)).toBe(false)
})

it('shares an owner lock across independent tables even when the first read hangs', async () => {
  const { request } = locks()
  seed()
  seed(append('U')(disk(other)), other)
  const f = await boot()
  const g = gate(), read = f.read.getMockImplementation()!
  f.read.mockImplementation(async (page, p) => { if (p === path) await g.wait; return read(page, p) })
  f.mount()
  await tick(1000)
  expect(request.mock.calls.filter(([key]) => key.endsWith(':closed'))).toHaveLength(1)
  expect(disk(other)).toEqual(append('U')(table('Second title')))
  expect(disk()).toEqual(table())
  g.release()
  await tick(1000)
  expect(disk()).toEqual(append('R')(table()))
  expect(keys()).toEqual([])
})

it('does not remove newer source bytes without Web Locks and saves its own copy before retiring the source', async () => {
  const key = seed(), next = JSON.stringify({ ...draft(), mine: append('new')(draft().mine) })
  const f = await boot()
  const g = gate(), read = f.read.getMockImplementation()!
  f.read.mockImplementationOnce(async (...args) => { await g.wait; return read(...args) })
  f.mount()
  await tick()
  storage.set(key, next)
  g.release()
  await tick(700)
  expect(disk()).toEqual(append('R')(table()))
  expect(storage.get(key)).toBe(next)
  f.changed(key)
  await tick(4000)
  expect(disk().rows).toEqual([row('one'), row('R'), row('new')])
  expect(keys()).toEqual([])
})

it('keeps a single combined record if a recovery write loses its reply and the window leaves', async () => {
  const source = seed()
  const f = await boot()
  f.mount()
  await tick()
  f.change(append('F'))
  fault = 'lost'
  await f.get().flushAll()
  f.leave()
  expect(keys()).toHaveLength(1)
  expect(keys()[0]).not.toBe(source)
  const wrote = setItem.mock.calls.findIndex(([k]) => k === keys()[0])
  expect(setItem.mock.invocationCallOrder[wrote]).toBeLessThan(removeItem.mock.invocationCallOrder[0])
  expect(draft().sent).toEqual(disk())
  await reopen()
  expect(disk().rows).toEqual([row('one'), row('R'), row('F')])
  expect(keys()).toEqual([])
})

it('blocks strict flush on storage read failure and processes the oldest record first across retries', async () => {
  seed(append('last')(table()), path, 'later', 2)
  const first = seed(append('first')(table()), path, 'earlier', 1)
  const get = getItem.getMockImplementation()!
  getItem.mockImplementation(k => k === first ? fail() : get(k))
  const f = await boot()
  f.mount()
  expect(f.dirty()).toBe(1)
  await tick(600)
  await expect(f.get().flushAll(true)).rejects.toThrow()
  expect(disk()).toEqual(table())
  getItem.mockImplementation(get)
  f.read.mockRejectedValueOnce(new Error('offline'))
  await tick(3100)
  expect(disk()).toEqual(table())
  await tick(8000)
  expect(disk().rows).toEqual([row('one'), row('first'), row('last')])
  expect(keys()).toEqual([])
  await f.get().flushAll(true)
})

it('groups retries by table and withdraws the notice when another window clears the records', async () => {
  seed()
  seed(append('new')(table()), path, 'second')
  const f = await boot()
  f.read.mockRejectedValue(new Error('offline'))
  f.mount()
  await tick(3100)
  expect(f.notices()).toHaveLength(1)
  for (const k of keys()) { storage.delete(k); f.changed(k) }
  await tick()
  expect(f.notices()).toEqual([])
  expect(f.dirty()).toBe(0)
})

it('never copies after the mount changes during the search for a free name', async () => {
  seed()
  files.delete(path)
  const f = await boot(), g = gate()
  f.readCopy.mockImplementationOnce(async () => { await g.wait; return null })
  f.mount()
  await tick()
  expect(f.readCopy).toHaveBeenCalledOnce()
  f.mount('cloud://next')
  const flushed = vi.fn()
  void f.get().flushAll(true).then(flushed)
  await tick()
  expect(flushed).toHaveBeenCalledOnce()
  g.release()
  await tick(700)
  expect(f.copy).not.toHaveBeenCalled()
  expect(keys()).toHaveLength(1)
})

it('repeats the whole copy when the user edits during creation', async () => {
  seed()
  const f = await boot(), g = gate(), copy = f.copy.getMockImplementation()!
  f.copy.mockImplementationOnce(async (...args) => { await g.wait; return copy(...args) })
  f.mount()
  await tick()
  files.delete(path)
  await tick(600)
  expect(f.copy).toHaveBeenCalledOnce()
  f.change(append('late'))
  g.release()
  await tick(4000)
  expect([...copies.values()].map(v => JSON.parse(v))).toContainEqual(append('late')(append('R')(table())))
  expect(files.has(path)).toBe(false)
  expect(keys()).toEqual([])
})

it('keeps the whole conflict copy before merging safe cells, retries failed creation and opens the copy', async () => {
  const mine = append('safe')(edit('mine')(table()))
  seed(mine)
  put(edit('theirs')(table()))
  const f = await boot()
  f.copy.mockRejectedValueOnce(new Error('offline'))
  f.mount()
  await tick(300)
  expect(keys()).toHaveLength(1)
  expect(disk()).toEqual(edit('theirs')(table()))
  await tick(4000)
  expect(disk()).toEqual(append('safe')(edit('theirs')(table())))
  const [[file, content]] = [...copies]
  expect(f.copy).toHaveBeenCalledWith(file, content, { create: true, expectedRoot: root })
  expect(JSON.parse(content)).toEqual(mine)
  f.open()
  await vi.dynamicImportSettled()
  expect(f.openDb).toHaveBeenCalledWith(file)
  expect(keys()).toEqual([])
})

it.each(['duplicate', 'dropped'])('keeps a full copy for an unusable merge (%s)', async kind => {
  put({ ...table(), tableId: 'id' })
  seed()
  const remote = kind === 'duplicate' ? append('one')(disk()) : { ...disk(), columns: [], rows: [] }
  put(remote)
  await reopen()
  expect(disk()).toEqual(remote)
  expect(JSON.parse([...copies.values()][0])).toEqual(append('R')(table()))
  expect(keys()).toEqual([])
})

it('ignores malformed, mismatched and duplicate identifiers without touching their bytes', async () => {
  for (const [i, patch] of [null, { account: 'B' }, { mine: {} }, { mine: append('one')(table()) }, { sent: {} }].entries()) {
    const key = seed(table(), path, String(i))
    storage.set(key, patch ? JSON.stringify({ ...draft(key), ...patch }) : '{')
  }
  const before = keys().map(k => [k, storage.get(k)]), f = await reopen()
  expect(keys().map(k => [k, storage.get(k)])).toEqual(before)
  expect(f.dirty()).toBe(0)
  expect(f.write).not.toHaveBeenCalled()
  expect(copies.size).toBe(0)
})

it('rechecks a missing recovery read when a new reference has since loaded the table', async () => {
  seed()
  const f = await boot(), g = gate()
  f.read.mockImplementationOnce(async () => { await g.wait; return { status: 'missing' } })
  f.mount()
  await tick()
  await f.get().load('notes/n.md', 'T.db')
  const id = f.get().entries['T.db'].identity
  g.release()
  await tick(1100)
  expect(f.copy).not.toHaveBeenCalled()
  expect(f.write.mock.calls).toEqual([[path, append('R')(table()), '1']])
  expect(disk()).toEqual(append('R')(table()))
  expect(f.get().entries['T.db']).toMatchObject({ status: 'ok', path, identity: id, data: disk() })
  expect(keys()).toEqual([])
})

it('uses only the last valid exact read after a concurrent save', async () => {
  seed()
  const f = await boot(), g = gate()
  f.read.mockImplementationOnce(async () => { await g.wait; return { status: 'missing' } })
  f.mount()
  await tick()
  await f.get().load('tables/n.md', 'T.db')
  f.get().mutate('T.db', append('new'))
  await f.get().flushAll()
  f.read.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'corrupt', path, message: 'newer' })
  g.release()
  await tick(3200)
  expect(copies.size).toBe(0)
  expect(keys()).toHaveLength(1)
  await tick(7000)
  expect(disk().rows).toEqual([row('one'), row('new'), row('R')])
  expect(f.get().entries['T.db'].data).toEqual(disk())
  expect(keys()).toEqual([])
})

it('parks the latest edit on drop and gives a reused path a fresh key', async () => {
  const f = await boot()
  await f.start()
  fault = 'offline'
  f.change()
  await f.get().flushAll()
  const first = keys()[0]
  f.change(append('last'))
  f.get().dropByPath(path)
  put(table('Replacement'))
  await f.get().load(path, path)
  f.change(append('new'))
  await f.get().flushAll()
  expect(keys()).toHaveLength(2)
  expect(draft(first).mine).toEqual(append('last')(append('mine')(table())))
  expect(draft(keys().find(k => k !== first)).mine).toEqual(append('new')(table('Replacement')))
})

it('retries only removal if local cleanup throws after confirmation', async () => {
  const f = await boot()
  await f.start()
  fault = 'offline'
  f.change()
  await f.get().flushAll()
  removeItem.mockImplementationOnce(fail)
  fault = ''
  await f.get().flushAll()
  expect(keys()).toHaveLength(1)
  put(table())
  await tick(3500)
  expect(keys()).toEqual([])
  expect(disk()).toEqual(table())
})

it('keeps the latest version in memory if storage is full and blocks a strict switch', async () => {
  const f = await boot()
  await f.start()
  fault = 'offline'
  f.change()
  await f.get().flushAll(true, true)
  const write = setItem.getMockImplementation()!
  setItem.mockImplementation(fail)
  f.change(append('new'))
  await expect(f.prepare()).rejects.toThrow()
  f.leave()
  expect(f.dirty()).toBe(1)
  expect(f.notices()).toEqual(['多维表的改动只在当前窗口里。请先别关，等保存成功。'])
  setItem.mockImplementation(write)
  fault = ''
  f.mount()
  await tick(1200)
  expect(disk().rows).toEqual([row('one'), row('mine'), row('new')])
  expect(keys()).toEqual([])
  expect(f.dirty()).toBe(0)
})

it('keeps one warning for a mounted failure and clears the quit registration when parked', async () => {
  const f = await boot()
  await f.start()
  fault = 'offline'
  f.change()
  await expect(f.get().flushAll(true)).rejects.toThrow()
  await f.prepare()
  await tick(3800)
  expect(f.notices()).toEqual([expect.stringContaining('正在重试')])
  await f.quit()
  expect(f.dirty()).toBe(1)
  f.leave()
  expect(f.dirty()).toBe(0)
  expect(f.notices()).toEqual([expect.stringContaining('打开原来的在线库后会接着存')])
  expect(keys()).toHaveLength(1)
  await reopen()
  expect(disk()).toEqual(append('mine')(table()))
})

it('does not rewrite unchanged large drafts on retries, quit or parking', async () => {
  put({ ...table(), rows: Array.from({ length: 1500 }, (_, i) => row(String(i))) })
  const f = await boot()
  await f.start()
  fault = 'offline'
  f.change(d => ({ ...d, name: 'New title', views: [{ id: 'v1', type: 'table', name: 'First' }] }))
  await tick(1500)
  await f.quit()
  f.leave()
  expect(setItem.mock.calls.filter(([k]) => k === keys()[0])).toHaveLength(1)
  await reopen()
  expect(disk().name).toBe('New title')
  expect(disk().views?.[0].id).toBe('v1')
})

it('answers quit for an unresponsive cloud write and waits for the default calendar separately', async () => {
  const f = await boot(), io = await import('./humanCalendarIo'), g = gate()
  vi.spyOn(io, 'readHumanCal').mockResolvedValue({ status: 'ok', path: io.HUMAN_CAL, data: table(), version: 'v1' })
  const calendar = vi.spyOn(io, 'writeHumanCalCas').mockImplementation(async () => { await g.wait; return { ok: true, version: 'v2' } })
  await f.start()
  await f.get().load(io.HUMAN_CAL, io.HUMAN_CAL)
  f.get().mutate(io.HUMAN_CAL, append('calendar'))
  f.change()
  f.write.mockImplementation(() => new Promise(() => {}))
  const done = vi.fn()
  void f.quit().then(done)
  await tick(1700)
  expect(done).not.toHaveBeenCalled()
  g.release()
  await tick(2000)
  expect(done).toHaveBeenCalledOnce()
  expect(calendar).toHaveBeenCalledWith(append('calendar')(table()), 'v1')
  expect(keys()).toHaveLength(1)
  expect(draft().path).toBe(path)
})

it('never retires a source on quota failure until its contents have a durable home', async () => {
  const source = seed(), original = storage.get(source)
  const f = await boot(), write = setItem.getMockImplementation()!
  fault = 'offline'
  setItem.mockImplementation(fail)
  f.mount()
  await tick(900)
  expect(storage.get(source)).toBe(original)
  expect(f.dirty()).toBe(1)
  setItem.mockImplementation(write)
  f.change(append('late'))
  await tick(600)
  expect(storage.has(source)).toBe(false)
  expect(keys()).toHaveLength(1)
  await reopen()
  expect(disk().rows).toEqual([row('one'), row('R'), row('late')])
})

it('reuses a complete copy after a lost create reply', async () => {
  seed()
  files.delete(path)
  const f = await boot(), copy = f.copy.getMockImplementation()!
  f.copy.mockImplementationOnce(async (...args) => { await copy(...args); return fail() })
  f.mount()
  await tick(500)
  expect(keys()).toHaveLength(1)
  await tick(3000)
  expect(copies.size).toBe(1)
  expect(f.copy).toHaveBeenCalledOnce()
  expect(JSON.parse([...copies.values()][0])).toEqual(append('R')(table()))
  expect(keys()).toEqual([])
})

it('keeps local edits on the ordinary write path without drafting them', async () => {
  const f = await boot()
  f.mount('local', false)
  await f.get().load(path, path)
  f.change()
  fault = 'offline'
  await expect(f.get().flushAll(true, true)).rejects.toThrow()
  expect(keys()).toEqual([])
  expect(f.dirty()).toBe(1)
  fault = ''
  await f.quit()
  expect(disk()).toEqual(append('mine')(table()))
  expect(f.dirty()).toBe(0)
})

it('parks the previous login without waiting for its outstanding write', async () => {
  const f = await boot(), g = gate()
  await f.start(false)
  f.write.mockImplementationOnce(async () => { await g.wait; throw new Error('offline') })
  f.change()
  await tick(500)
  expect(f.write).toHaveBeenCalledOnce()
  f.signIn('B')
  const flushed = vi.fn()
  void f.get().flushAll(true).then(flushed, () => {})
  await tick()
  expect([f.dirty(), flushed.mock.calls.length]).toEqual([0, 1])
  g.release()
  await tick(3100)
  expect(f.write).toHaveBeenCalledOnce()
  expect(draft()).toMatchObject({ account, mine: append('mine')(table()), sent: append('mine')(table()) })
  expect(f.dirty()).toBe(0)
  await reopen()
  expect(disk()).toEqual(append('mine')(table()))
})
