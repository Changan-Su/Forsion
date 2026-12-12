// @vitest-environment happy-dom
/**
 * Intelligent UI domain command todo.add (#1086 03b): saves checklist items as to-dos where the To-do list's quick add writes,
 * idempotent by deterministic row ids (double clicks, retries after a timeout, CAS replays, a second device), and reports
 * success only once the write is confirmed. Mocked at the same IO boundary as humanCalendar.test / pluginCalendar.test:
 * the engine's human/CALENDAR.db (humanCalendarIo) and the vault bridge (amadeus api); dbStore and the calendar stores are real.
 * Negative controls (run 12-11, one change at a time): the "already there" check inside the mutate function removed → the
 * repeat, superset repeat, double click, CAS replay and both retry tests go red (the counts taken outside are a report, not a
 * guard); addTodos answering success without waiting for the write → every test that reads the engine after success goes red.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { DbFile } from '@amadeus-shared/db/schema'

const H = 'human://CALENDAR.db'
type CasResult = { ok: true; version: string } | { ok: false }

let human: DbFile
let humanVersion = 'h1'
let humanMissing: 'absent' | 'unknown' | null = null
let humanWriteImpl: ((data: DbFile, version: string) => Promise<CasResult>) | null = null
const bump = (): void => { humanVersion = `h${Number(humanVersion.slice(1)) + 1}` }
const casHuman = (data: DbFile, version: string): CasResult => {
  if (version !== humanVersion) return { ok: false }
  human = structuredClone(data); bump()
  return { ok: true, version: humanVersion }
}
const humanRead = vi.fn(async () => humanMissing
  ? { status: 'missing' as const, reason: humanMissing }
  : { status: 'ok' as const, path: H, data: structuredClone(human), version: humanVersion })
const humanWrite = vi.fn(async (data: DbFile, version: string) => (humanWriteImpl ? humanWriteImpl(data, version) : casHuman(data, version)))
vi.mock('../amadeus/store/humanCalendarIo', () => ({
  HUMAN_CAL: 'human://CALENDAR.db',
  humanCalLegacy: () => null,
  readHumanCal: () => humanRead(),
  writeHumanCalCas: (d: DbFile, v: string) => humanWrite(d, v),
}))
const disk: Record<string, { data: DbFile; version: number }> = {}
const readDatabase = vi.fn(async (p: string) => (disk[p]
  ? { status: 'ok' as const, path: p, data: structuredClone(disk[p].data), version: `v${disk[p].version}` }
  : { status: 'missing' as const }))
const writeDatabaseCas = vi.fn(async (p: string, data: DbFile, version: string, existingOnly?: boolean) => {
  const cur = disk[p]
  if (existingOnly && !cur) return { ok: false, version: '' }
  if (cur && `v${cur.version}` !== version) return { ok: false, version: `v${cur.version}` }
  disk[p] = { data: structuredClone(data), version: (cur?.version ?? 0) + 1 }
  return { ok: true, version: `v${disk[p].version}` }
})
vi.mock('../amadeus/api', () => ({
  amadeus: {
    readDatabase: (p: string) => readDatabase(p),
    writeDatabaseCas: (p: string, d: DbFile, v: string, existingOnly?: boolean) => writeDatabaseCas(p, d, v, existingOnly),
    writeDatabase: async () => { throw new Error('unconditional write not expected') },
    onDbExternalChange: undefined,
    deletePage: async (path: string) => { delete disk[path] },
    renameDbFile: async (path: string, name: string) => {
      const newPath = name + '.db'
      disk[newPath] = disk[path]
      delete disk[path]
      return { newPath, rewrittenPages: [] }
    },
  },
}))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { useDbStore } = await import('../amadeus/store/dbStore')
const { usePageStore, trashVaultFiles } = await import('../amadeus/store/pageStore')
const targets = await import('../services/engine/targets')
const { renameDb } = await import('../amadeus/lib/dbFileOps')
const { useCalendarConfig, calendarMirrorKey } = await import('../amadeus/store/calendarConfigStore')
const { fmtStamp, startOfDay } = await import('../views/calendar/dateUtils')
const { addTodos, probeTodos, todoRowId, todoCommandAvailable } = await import('./intelligentUiCommands')
const { todoPinKey } = await import('./todoCommandState')

const calendar = (rows: DbFile['rows'] = []): DbFile => ({
  version: 2, name: 'My calendar',
  columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'date', name: 'Date', type: 'calendarDate' }, { id: 'done', name: 'Done', type: 'checkbox' }],
  rows,
})
const table = (name: string, columns: DbFile['columns']): DbFile => ({ version: 1, name, columns, rows: [{ id: 'r1', cells: { n: 'Old', d: '2026-12-01' } }] })
const ITEMS = [{ id: 'a', label: 'Buy milk' }, { id: 'b', label: '  Call \n  mom ' }, { id: 'c', label: 'Book flights' }]
const ID = 'session-1\u0000call-1\u0000doc-1\u0000save'
const ids = (rows: DbFile['rows']): string[] => rows.map((r) => r.id)
const unique = (rows: DbFile['rows']): boolean => new Set(ids(rows)).size === rows.length
const expectedId = (identity: string, item: string): string => `iui-${createHash('sha256').update(`${identity}\u0000${item}`).digest('hex').slice(0, 20)}`

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  human = calendar(); humanVersion = 'h1'; humanMissing = null; humanWriteImpl = null
  for (const k of Object.keys(disk)) delete disk[k]
  // A gen bump also retires queued writes, save timers and in-flight writes left by the previous test.
  useDbStore.setState((s) => ({ entries: {}, gen: s.gen + 1 }))
  usePageStore.setState({ vaultRoot: '/V', vaultSide: 'local', files: [], filesPendingFor: null })
  useCalendarConfig.setState({ byVault: {} })
})

describe('todoRowId', () => {
  it('is deterministic per (identity, item) and differs by identity and by item id', async () => {
    const a = await todoRowId(ID, 'a')
    expect(a).toMatch(/^iui-[0-9a-f]{20}$/)
    expect(a).toBe(expectedId(ID, 'a'))
    expect(await todoRowId(ID, 'a')).toBe(a)
    expect(await todoRowId(ID, 'b')).not.toBe(a)
    expect(await todoRowId(`${ID}2`, 'a')).not.toBe(a)
    expect(await todoRowId('ab', 'c')).not.toBe(await todoRowId('a', 'bc')) // the separator keeps the two parts apart
  })
})

describe('addTodos', () => {
  it('writes the items into the default calendar the way the quick add does, and confirms the write', async () => {
    const r = await addTodos({ identity: ID, items: ITEMS })
    expect(r).toEqual({ status: 'success', added: 3, kept: 0, target: { path: H, name: 'My calendar' } })
    const today = fmtStamp(startOfDay(new Date()), true)
    expect(human.rows.map((x) => [x.id, x.cells.name, x.cells.date])).toEqual([
      [expectedId(ID, 'a'), 'Buy milk', today], [expectedId(ID, 'b'), 'Call mom', today], [expectedId(ID, 'c'), 'Book flights', today],
    ])
    expect(readDatabase).not.toHaveBeenCalled() // the vault has no tables; nothing else was read or written
  })

  it('uses the given day, skips empty labels and repeated item ids, caps labels at 200 characters', async () => {
    const long = 'x'.repeat(250)
    const r = await addTodos({ identity: ID, date: '2026-12-24', items: [{ id: 'a', label: long }, { id: 'a', label: 'again' }, { id: 'e', label: ' \n ' }, { id: 'b', label: 'Wrap gifts' }] })
    expect(r).toMatchObject({ status: 'success', added: 2, kept: 0 })
    expect(human.rows.map((x) => [x.cells.name, x.cells.date])).toEqual([['x'.repeat(200), '2026-12-24'], ['Wrap gifts', '2026-12-24']])
  })

  it('no items: success with nothing added and no write', async () => {
    expect(await addTodos({ identity: ID, items: [{ id: 'a', label: '   ' }] })).toEqual({ status: 'success', added: 0, kept: 0, target: { path: H, name: 'My calendar' } })
    expect(humanWrite).not.toHaveBeenCalled()
  })

  it('the same action twice: the second keeps every row and adds none', async () => {
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, kept: 0 })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 0, kept: 3 })
    expect(human.rows).toHaveLength(3)
    expect(unique(human.rows)).toBe(true)
  })

  it('a later run with one more item adds only that one', async () => {
    await addTodos({ identity: ID, items: ITEMS })
    expect(await addTodos({ identity: ID, items: [...ITEMS, { id: 'd', label: 'Pack' }] })).toMatchObject({ status: 'success', added: 1, kept: 3 })
    expect(human.rows).toHaveLength(4)
    expect(unique(human.rows)).toBe(true)
  })

  it('two concurrent runs of the same action (double click) leave one row per item', async () => {
    const [x, y] = await Promise.all([addTodos({ identity: ID, items: ITEMS }), addTodos({ identity: ID, items: ITEMS })])
    expect(x.status).toBe('success')
    expect(y.status).toBe('success')
    expect(human.rows).toHaveLength(3)
    expect(unique(human.rows)).toBe(true)
  })

  it('a CAS conflict (another device already wrote the same rows) replays without duplicating them', async () => {
    await useDbStore.getState().load(H, H) // this window read the calendar before the other device's copy synced in
    human = calendar([
      { id: 'theirs', cells: { name: 'Their row', date: '2026-12-01' } },
      ...await Promise.all(ITEMS.map(async (it) => ({ id: await todoRowId(ID, it.id), cells: { name: it.label.trim(), date: '2026-12-01' } }))),
    ])
    bump()
    const r = await addTodos({ identity: ID, items: ITEMS })
    expect(r.status).toBe('success')
    expect(humanWrite.mock.results.length).toBeGreaterThanOrEqual(2) // the first write hit the conflict, the replay went through
    expect(human.rows).toHaveLength(4)
    expect(unique(human.rows)).toBe(true)
    expect(human.rows[0].id).toBe('theirs')
    expect(r).toMatchObject({ added: 0, kept: 3 }) // counted on the replay that reached the disk, not on this window's stale copy
  })

  it('answers unknown, not none, when asked about a calendar the default no longer points at', async () => {
    const r = await addTodos({ identity: ID, items: ITEMS })
    expect(r.status).toBe('success')
    expect(await probeTodos({ identity: ID, itemIds: ITEMS.map((i) => i.id), path: H })).toMatchObject({ status: 'found', found: 3 })
    expect(await probeTodos({ identity: ID, itemIds: ITEMS.map((i) => i.id), path: 'Other.db' })).toEqual({ status: 'unknown' })
  })

  it('strips control, zero-width and bidi characters from model-written labels', async () => {
    const r = await addTodos({ identity: ID, items: [{ id: 'x', label: 'Pay\u202Erent\u200B\u0007 now' }] })
    expect(r.status).toBe('success')
    expect(human.rows.map((row) => row.cells.name)).toEqual(['Pay rent now'])
  })

  it('a write that keeps failing is unknown, not an error; retrying the same action later adds nothing twice', async () => {
    humanWriteImpl = async () => { throw new Error('human calendar write failed: HTTP 503') }
    const r = await addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 300 })
    expect(r).toEqual({ status: 'unknown', target: { path: H, name: 'My calendar' } })
    expect(human.rows).toHaveLength(0)
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] }).then((p) => p.status)).toBe('unknown') // still queued: not "found"
    humanWriteImpl = null // the engine is back
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success' })
    expect(human.rows).toHaveLength(3)
    expect(unique(human.rows)).toBe(true)
  }, 15_000) // the probe waits up to 2 s for the queued write to settle

  it('a write still in flight at the deadline is unknown; once it lands the probe finds it and a retry adds nothing', async () => {
    let land!: () => void
    humanWriteImpl = (d, v) => new Promise((res) => { land = () => res(casHuman(d, v)) })
    expect(await addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 200 })).toMatchObject({ status: 'unknown' })
    land()
    humanWriteImpl = null
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toEqual({ status: 'found', found: 3, target: { path: H, name: 'My calendar' } })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 0, kept: 3 })
    expect(human.rows).toHaveLength(3)
    expect(unique(human.rows)).toBe(true)
  })

  it('no writable to-do calendar: error no-target, and the probe says unknown (not none)', async () => {
    humanMissing = 'absent' // this engine has no human/ calendar
    disk['Events.db'] = { data: table('Events', [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }]), version: 1 } // calendar without a done column
    usePageStore.setState({ files: ['Events.db'] })
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'no-target' })
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })

  it('the calendar could not be read (engine not answering): unavailable, nothing written to another table instead', async () => {
    humanMissing = 'unknown'
    disk['Todo.db'] = { data: table('Todo', [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }]), version: 1 }
    usePageStore.setState({ files: ['Todo.db'] })
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'unavailable' })
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(humanWrite).not.toHaveBeenCalled()
  })

  it('the starred default calendar in the vault wins over My calendar, as in the To-do list', async () => {
    disk['Work.db'] = { data: table('Work', [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }]), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: { 'Work.db': { dateCol: 'd', checkboxCol: 'k' } }, migrated: true } } })
    const r = await addTodos({ identity: ID, items: ITEMS, date: '2026-12-20' })
    expect(r).toEqual({ status: 'success', added: 3, kept: 0, target: { path: 'Work.db', name: 'Work' } })
    expect(disk['Work.db'].data.rows.map((x) => [x.cells.n, x.cells.d])).toEqual([['Old', '2026-12-01'], ['Buy milk', '2026-12-20'], ['Call mom', '2026-12-20'], ['Book flights', '2026-12-20']])
    expect(humanWrite).not.toHaveBeenCalled()
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toMatchObject({ status: 'found', found: 3, target: { path: 'Work.db' } })
  })
})

describe('addTodos keeps to one calendar (Codex review)', () => {
  const todoTable = (): DbFile => table('Todo', [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }])
  const work = { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: { 'Work.db': { dateCol: 'd', checkboxCol: 'k' } }, migrated: true }
  const press = () => addTodos({ identity: ID, items: ITEMS })
  async function pinWork() {
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    useCalendarConfig.setState({ byVault: { '/V': work } })
    expect(await press()).toMatchObject({ status: 'success', target: { path: 'Work.db' } })
    writeDatabaseCas.mockClear()
  }
  it('follows a database rename even when a new table takes the old name', async () => {
    await pinWork()
    const refresh = usePageStore.getState().refreshStructure
    usePageStore.setState({ refreshStructure: async () => { usePageStore.setState({ files: Object.keys(disk) }) } })
    try { await renameDb('Work.db', 'Team') } finally { usePageStore.setState({ refreshStructure: refresh }) }
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: Object.keys(disk) })
    useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
    expect(await addTodos({ identity: ID, items: [...ITEMS, { id: 'd', label: 'Pack' }] }))
      .toMatchObject({ status: 'success', target: { path: 'Team.db' }, added: 1, kept: 3 })
    expect(writeDatabaseCas.mock.calls.map(([path]) => path)).toEqual(['Team.db'])
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(humanWrite).not.toHaveBeenCalled()
  })
  it.each(['cached', 'reloaded', 'deleted'] as const)('rejects same-name replacements (%s)', async mode => {
    await pinWork()
    const copy = structuredClone(disk['Work.db'])
    if (mode === 'deleted') await trashVaultFiles(['Work.db'])
    if (mode === 'reloaded') useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
    disk['Work.db'] = mode === 'deleted' ? copy : { data: todoTable(), version: 2 }
    expect(await press()).toMatchObject({ status: 'error', reason: 'lost' })
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(humanWrite).not.toHaveBeenCalled()
  })
  it('keeps a file rename waiting for the in-flight existing-only write', async () => {
    await pinWork()
    let finish!: () => void
    writeDatabaseCas.mockImplementationOnce((path, data) => new Promise(resolve => {
      finish = () => {
        disk[path] = { data, version: 3 }
        resolve({ ok: true, version: 'v3' })
      }
    }))
    const write = addTodos({ identity: ID, items: [{ id: 'd', label: 'Pack' }] })
    await vi.waitFor(() => expect(finish).toBeDefined())
    let flushed = false
    const flush = useDbStore.getState().flushAll(true).then(() => { flushed = true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(flushed).toBe(false)
    finish()
    expect(await write).toMatchObject({ status: 'success', added: 1 })
    await flush
    expect(flushed).toBe(true)
  })
  it('never replays a rejected calendar CAS into a replacement', async () => {
    await pinWork()
    writeDatabaseCas.mockImplementationOnce(async () => {
      disk['Work.db'] = { data: todoTable(), version: 3 }
      return { ok: false, version: 'v3' }
    })
    expect(await addTodos({ identity: ID, items: [{ id: 'd', label: 'Pack' }] })).toMatchObject({ status: 'unknown' })
    await useDbStore.getState().flushAll()
    expect(writeDatabaseCas).toHaveBeenCalledTimes(1)
    expect(writeDatabaseCas.mock.calls[0][3]).toBe(true)
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(await press()).toMatchObject({ reason: 'lost' })
  })
  it('keeps path-only legacy pins closed without proof of table identity', async () => {
    const key = await todoPinKey(ID)
    const old = JSON.stringify({ v: 1, root: '/V', side: 'local', path: 'Work.db' })
    localStorage.setItem(key, old)
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    expect(await press()).toMatchObject({ status: 'error', reason: 'lost' })
    expect(localStorage.getItem(key)).toBe(old)
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })
  it('does not recreate a missing pinned database with a stale file list', async () => {
    await pinWork()
    delete disk['Work.db']
    expect(await press()).toMatchObject({ status: 'error', reason: 'lost' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })
  it.each([null, '{', '{}'] as const)('waits for a readable desktop account mirror (%j) before selecting or pinning', async raw => {
    const spy = vi.spyOn(targets, 'accountStorageId').mockReturnValue('account')
    try {
      const owner = createHash('sha256').update('account').digest('hex').slice(0, 32)
      const key = calendarMirrorKey(owner, '/V')
      if (raw !== null) localStorage.setItem(key, raw)
      disk['Work.db'] = { data: todoTable(), version: 1 }
      usePageStore.setState({ files: ['Work.db'] })
      expect(await press()).toMatchObject({ status: 'error', reason: 'unavailable' })
      expect(localStorage.getItem(await todoPinKey(ID))).toBeNull()
      expect(localStorage.getItem(key)).toBe(raw)
      expect(humanWrite).not.toHaveBeenCalled()
      expect(writeDatabaseCas).not.toHaveBeenCalled()
      localStorage.setItem(key, JSON.stringify({ '/V': { ...work, owner } }))
      expect(await press()).toMatchObject({ status: 'success', target: { path: 'Work.db' } })
      expect(humanWrite).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
  })
  it('does not fall back when the confirmed star is not a writable member', async () => {
    useCalendarConfig.setState({ byVault: { '/V': work } })
    expect(await press()).toMatchObject({ status: 'error', reason: 'no-target' })
    expect(localStorage.getItem(await todoPinKey(ID))).toBeNull()
    expect(humanWrite).not.toHaveBeenCalled()
  })
  it('refuses incomplete or contradictory star settings even with an empty in-memory default', async () => {
    useCalendarConfig.setState({ byVault: { '/V': { ...work, defaultDbPath: null } } })
    for (const value of [{}, work]) {
      localStorage.setItem('amadeus.calendar.cfg', JSON.stringify({ '/V': value }))
      expect(await press()).toMatchObject({ status: 'error', reason: 'unavailable' })
    }
    expect(humanWrite).not.toHaveBeenCalled()
    expect(localStorage.getItem(await todoPinKey(ID))).toBeNull()
  })
  it('remembers the first vault and table across reloads, changed stars and other lists on the card', async () => {
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    const source = { cardIdentity: 'card', sessionId: 's', callId: 'call', documentId: 'doc', checklistId: 'tasks' }
    const input = { identity: ID, source, items: ITEMS }
    useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: {} } } })
    expect(await addTodos(input)).toMatchObject({ status: 'success', target: { path: 'Work.db' } })
    const key = await todoPinKey('card')
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ root: '/V', path: 'Work.db', side: 'local' })
    useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
    useCalendarConfig.setState({ byVault: {} })
    expect(await probeTodos({ identity: ID, source, itemIds: ['a'] })).toMatchObject({ status: 'found', target: { path: 'Work.db' } })
    expect(await addTodos(input)).toMatchObject({ status: 'success', added: 0, kept: 3 })
    expect(await addTodos({ ...input, source: { ...source, checklistId: 'more' }, identity: 'more' }))
      .toMatchObject({ status: 'success', added: 3, target: { path: 'Work.db' } })
    const writes = writeDatabaseCas.mock.calls.length
    usePageStore.setState({ vaultRoot: '/Notes' })
    expect(await probeTodos({ identity: ID, source, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    expect(await addTodos(input)).toMatchObject({ status: 'error', reason: 'lost' })
    usePageStore.setState({ vaultRoot: '/V', files: [] })
    expect(await addTodos(input)).toMatchObject({ status: 'error', reason: 'lost' })
    expect(humanWrite).not.toHaveBeenCalled()
    expect(writeDatabaseCas).toHaveBeenCalledTimes(writes)
  })
  it.each(['', '{', 'null', '{"v":2}', '{"v":1,"root":"/V","path":"Work.db"}'])('leaves unreadable or unsupported pin %j untouched', async raw => {
    const key = await todoPinKey(ID)
    localStorage.setItem(key, raw)
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'error', reason: 'unavailable' })
    expect(localStorage.getItem(key)).toBe(raw)
    expect(humanWrite).not.toHaveBeenCalled()
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })
  it.each(['getItem', 'setItem'] as const)('stops before mutation when localStorage.%s throws', async method => {
    const storage = localStorage
    vi.stubGlobal('localStorage', {
      getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage),
      [method]: () => { throw new Error('Storage unavailable') },
    })
    try {
      expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'error', reason: 'unavailable' })
      expect(humanWrite).not.toHaveBeenCalled()
      expect(writeDatabaseCas).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })
  it('keeps a pin when a queued write times out and another calendar becomes the default', async () => {
    humanWriteImpl = async () => { throw new Error('Busy') }
    expect(await addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 150 })).toMatchObject({ status: 'unknown' })
    useDbStore.setState(s => ({ entries: {}, gen: s.gen + 1 }))
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: {} } } })
    humanWriteImpl = null
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', target: { path: H } })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })
  it('a retry pinned to the calendar of an unconfirmed write goes there or nowhere, never to a newly resolved default', async () => {
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    // The first write went to Work.db; the default now resolves to My calendar.
    expect(await addTodos({ identity: ID, items: ITEMS, path: 'Work.db' })).toEqual({ status: 'unknown' })
    expect(humanWrite).not.toHaveBeenCalled()
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(await addTodos({ identity: ID, items: ITEMS, path: H })).toMatchObject({ status: 'success', added: 3 })
  })
  it('waits for the re-read of a calendar last seen missing instead of deciding on the stale entry', async () => {
    disk['Todo.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Todo.db'] })
    // My calendar was missing last time; this time it answers, a little later.
    useDbStore.setState((s) => ({ entries: { ...s.entries, [H]: { status: 'missing', path: null, data: null, reason: 'absent' } } }))
    humanRead.mockImplementationOnce(() => new Promise((res) => setTimeout(() => res({ status: 'ok' as const, path: H, data: structuredClone(human), version: humanVersion }), 60)))
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, target: { path: H } })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(human.rows).toHaveLength(3)
  })
})

describe('probeTodos', () => {
  it('after a successful add finds every row; fresh ids find none; a mix counts only the ones there', async () => {
    await addTodos({ identity: ID, items: ITEMS })
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toEqual({ status: 'found', found: 3, target: { path: H, name: 'My calendar' } })
    expect(await probeTodos({ identity: `${ID}-other`, itemIds: ['a', 'b', 'c'] })).toEqual({ status: 'none', target: { path: H, name: 'My calendar' } })
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'z'] })).toMatchObject({ status: 'found', found: 1 })
    const writes = humanWrite.mock.calls.length
    await probeTodos({ identity: ID, itemIds: ['a'] })
    expect(humanWrite.mock.calls.length).toBe(writes) // reads only
  })
})

describe('todoCommandAvailable', () => {
  it('needs the desktop app with a vault open', () => {
    expect(todoCommandAvailable()).toBe(true)
    usePageStore.setState({ vaultRoot: null })
    expect(todoCommandAvailable()).toBe(false)
    usePageStore.setState({ vaultRoot: '/V' })
    const w = window as unknown as { tangu?: unknown }
    w.tangu = { mobile: true }
    try { expect(todoCommandAvailable()).toBe(false) } finally { delete w.tangu }
  })
})
