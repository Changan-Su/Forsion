// @vitest-environment happy-dom
/**
 * Intelligent UI domain command todo.add (#1086 03b): saves checklist items as to-dos where the To-do list's quick add writes,
 * idempotent by deterministic row ids (double clicks, retries after a timeout, CAS replays, a second device), and reports
 * success only once the write is confirmed. Mocked at the same IO boundary as humanCalendar.test / pluginCalendar.test:
 * the engine's human/CALENDAR.db (humanCalendarIo) and the vault bridge (amadeus api); dbStore and the calendar stores are real.
 * Negative controls (run 12-11, one change at a time): the "already there" check inside the mutate function removed → the
 * repeat, superset repeat, double click, CAS replay and both retry tests go red (the counts taken outside are a report, not a
 * guard); addTodos answering success without waiting for the write → every test that reads the engine after success goes red.
 * Desktop pin (run 12-12): saving the pin only after the rows are confirmed (instead of before writing them) → "an unconfirmed
 * first write keeps the pin" goes red (the retry follows the new star); writing a pinned vault table through the ordinary
 * mutate queue instead of the bound write → the rename, delete, unconfirmed-first-write and nothing-handed-over tests go red.
 * Review fixes (run 12-12): scope never re-checked after the card lock → the vault-switch test goes red (vault B's table tagged
 * and written, its id saved under vault A's key); adopting a "human" table id → that test goes red (rows land in My calendar);
 * the bound write's fresh read not bounded by the deadline → the stalled-read test goes red (a later edit never reaches disk);
 * no column check inside the append → the replaced-date-column test goes red (a row written under the old column, "success").
 * The api mock's bound CAS follows the main process contract (ipc.dbTableIdentity.test covers the real one).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { validateUIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { intelligentDocumentOf, uiActionIdentity } from './intelligentUiStream'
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
type CasOpts = { table?: string; claim?: boolean }
type CasOut = { ok: boolean; version: string; table?: 'missing' | 'mismatch' | 'unreadable' }
/** Same contract as the main process (vaultHandlers boundDbWriteCas): a bound write checks the file is there and is that table
 *  (claim: or untagged), then the version; it never creates a file. An ordinary CAS creates a missing file, as before. */
const casDisk = (p: string, data: DbFile, version: string, opts?: CasOpts): CasOut => {
  const cur = disk[p]
  if (opts?.table) {
    if (data.tableId !== opts.table) return { ok: false, version: '', table: 'mismatch' }
    if (!cur) return { ok: false, version: '', table: 'missing' }
    const id = cur.data.tableId
    if (opts.claim ? id !== undefined && id !== opts.table : id !== opts.table) return { ok: false, version: `v${cur.version}`, table: 'mismatch' }
  }
  if (cur && `v${cur.version}` !== version) return { ok: false, version: `v${cur.version}` }
  disk[p] = { data: structuredClone(data), version: (cur?.version ?? 0) + 1 }
  return { ok: true, version: `v${disk[p].version}` }
}
let casImpl: ((p: string, data: DbFile, version: string, opts?: CasOpts) => Promise<CasOut>) | null = null
const writeDatabaseCas = vi.fn(async (p: string, data: DbFile, version: string, opts?: CasOpts) => (casImpl ? casImpl(p, data, version, opts) : casDisk(p, data, version, opts)))
let findImpl: ((id: string, hint?: string) => Promise<unknown>) | null = null
const findDatabaseByTableId = vi.fn(async (id: string, hint?: string) => {
  if (findImpl) return findImpl(id, hint)
  const hits = Object.keys(disk).filter((p) => disk[p].data.tableId === id)
  if (hint && hits.includes(hint)) return { status: 'found', path: hint }
  return hits.length === 1 ? { status: 'found', path: hits[0] } : hits.length ? { status: 'ambiguous' } : { status: 'none' }
})
/** false = an online-vault style bridge: three-argument CAS, no lookup by table id. */
let boundWrites = true
vi.mock('../amadeus/api', () => ({
  amadeus: {
    readDatabase: (p: string) => readDatabase(p),
    writeDatabaseCas: (p: string, d: DbFile, v: string, o?: CasOpts) => writeDatabaseCas(p, d, v, boundWrites ? o : undefined),
    get findDatabaseByTableId() { return boundWrites ? (id: string, hint?: string) => findDatabaseByTableId(id, hint) : undefined },
    writeDatabase: async () => { throw new Error('unconditional write not expected') },
    onDbExternalChange: undefined,
  },
}))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { useDbStore } = await import('../amadeus/store/dbStore')
const { usePageStore, remapScopePaths } = await import('../amadeus/store/pageStore')
const { useCalendarConfig } = await import('../amadeus/store/calendarConfigStore')
const { fmtStamp, startOfDay } = await import('../views/calendar/dateUtils')
const { addTodos, probeTodos, todoRowId, todoCommandAvailable } = await import('./intelligentUiCommands')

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
  human = calendar(); humanVersion = 'h1'; humanMissing = null; humanWriteImpl = null
  casImpl = null; findImpl = null; boundWrites = true
  localStorage.clear() // every test uses the same card identity and vault: pins must not leak between tests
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
  it('keeps the original to-do row when retrying a pre-input card after an upgrade', async () => {
    const raw = { version: 1, id: 'plan', title: 'Plan', inputs: [],
      resources: [{ id: 'ref', kind: 'source', url: 'https://example.org/plan', title: 'Page', sourceRef: 'search' }],
      blocks: [{ id: 'tasks', kind: 'checklist', items: [{ id: 'a', label: 'Read' }] },
        { id: 'next', kind: 'actions', items: [{ id: 'save', kind: 'command', command: 'todo.add', label: 'Save', checklist: 'tasks' }] }] }
    const ev = { id: 'call', name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(raw) }), done: true, result: 'OK' }
    const old = validateUIDocument(raw, { actions: true, data: true })
    const oldIdentity = JSON.stringify(['session', ev.id, old.id, JSON.stringify(old)])
    const save = (card: string) => addTodos({ identity: JSON.stringify([card, 'tasks']), items: [{ id: JSON.stringify(['tasks', 'a', null]), label: 'Read' }] })
    expect(await save(oldIdentity)).toMatchObject({ added: 1 })
    const current = intelligentDocumentOf(ev, false).doc!
    expect(current.resources[0]).toHaveProperty('sourceRef', 'search')
    expect(await save(uiActionIdentity('session', ev, current)!)).toMatchObject({ added: 0, kept: 1 })
    expect(human.rows).toHaveLength(1)
  })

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

  it('carries an inbox reference into the task body once without accepting arbitrary markdown', async () => {
    const sourceLink = '[View original letter](forsion://open?view=activity&letter=one)'
    const input = { identity: 'inbox/one', items: [{ id:'one', label:'Mail', sourceLink }, { id:'two', label:'Bad', sourceLink:'![embed](url)' }] }
    await addTodos(input)
    await addTodos(input)
    expect(human.rows.map(r => r.body)).toEqual([sourceLink, undefined])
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

  it('without a pin, answers unknown, not none, about a calendar the default does not point at; a pinned card answers about its pin', async () => {
    // A card never pressed on this build: the path it kept from an earlier write is not the default → unknown.
    expect(await probeTodos({ identity: `${ID}-old`, itemIds: ITEMS.map((i) => i.id), path: 'Other.db' })).toEqual({ status: 'unknown' })
    const r = await addTodos({ identity: ID, items: ITEMS })
    expect(r.status).toBe('success')
    expect(await probeTodos({ identity: ID, itemIds: ITEMS.map((i) => i.id), path: H })).toMatchObject({ status: 'found', found: 3 })
    // Pressed here: the pin decides, the kept path is moot.
    expect(await probeTodos({ identity: ID, itemIds: ITEMS.map((i) => i.id), path: 'Other.db' })).toMatchObject({ status: 'found', found: 3, target: { path: H } })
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
    expect(disk['Work.db'].data.tableId).toMatch(/\S/) // tagged before the rows went in
    expect(humanWrite).not.toHaveBeenCalled()
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toMatchObject({ status: 'found', found: 3, target: { path: 'Work.db' } })
  })
})

describe('addTodos keeps to one calendar (Codex review)', () => {
  const todoTable = (): DbFile => table('Todo', [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }])
  it('a pressed card keeps writing to My calendar after the star moves to a vault table', async () => {
    const input = { identity: ID, items: ITEMS }
    expect(await addTodos(input)).toMatchObject({ status: 'success', target: { path: H } })
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: {} } } })
    expect(await addTodos(input)).toMatchObject({ status: 'success', added: 0, kept: 3, target: { path: H } })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(human.rows).toHaveLength(3)
  })
  it('a first press on a vault table replays its CAS conflicts: tag, then rows, and keeps what another writer changed', async () => {
    disk['Work.db'] = { data: todoTable(), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: {} } } })
    await useDbStore.getState().load('Work.db', 'Work.db')
    // Another writer gets in before each of our writes (the tag and the rows): both go back, re-read, replay.
    let raced = 0
    casImpl = async (p, data, version, opts) => {
      if (raced < 2) { raced++; disk[p].data.rows[0].cells.n = `Edited ${raced}`; disk[p].version++ }
      return casDisk(p, data, version, opts)
    }
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, target: { path: 'Work.db' } })
    expect(writeDatabaseCas).toHaveBeenCalledTimes(4) // claim: conflict + ok; rows: conflict + ok
    expect(Object.keys(localStorage).filter((k) => k.startsWith('forsion_iui_todo_pin:'))).toHaveLength(1) // the pin stays
    expect(disk['Work.db'].data.rows[0].cells.n).toBe('Edited 2')
    expect(ids(disk['Work.db'].data.rows).slice(1)).toEqual(await Promise.all(ITEMS.map((it) => todoRowId(ID, it.id))))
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

describe('the desktop pin: a card keeps to the calendar of its first press', () => {
  const cols: DbFile['columns'] = [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }]
  const star = (path: string): void => useCalendarConfig.setState({ byVault: { '/V': { colors: {}, hidden: [], defaultDbPath: path, members: {} } } })
  const pinKeys = (): string[] => Object.keys(localStorage).filter((k) => k.startsWith('forsion_iui_todo_pin:'))
  const rowIds = (): Promise<string[]> => Promise.all(ITEMS.map((it) => todoRowId(ID, it.id)))
  /** Work.db starred and pressed once: it now carries an id and the card is pinned to it. */
  const pressWork = async (): Promise<string> => {
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    disk['Home.db'] = { data: table('Home', cols), version: 1 }
    usePageStore.setState({ files: ['Home.db', 'Work.db'] })
    star('Work.db')
    expect(await addTodos({ identity: ID, items: ITEMS.slice(0, 2) })).toMatchObject({ status: 'success', added: 2, target: { path: 'Work.db' } })
    const id = disk['Work.db'].data.tableId!
    expect(id).toBeTruthy()
    expect(pinKeys()).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(pinKeys()[0])!)).toEqual({ v: 1, table: id, path: 'Work.db' })
    return id
  }
  const forget = (): void => useDbStore.setState((s) => ({ entries: {}, gen: s.gen + 1 })) // a reload: nothing in memory

  it('after a reload and with the star moved, the next press still writes to the first table', async () => {
    await pressWork()
    forget()
    star('Home.db')
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 1, kept: 2, target: { path: 'Work.db' } })
    expect(ids(disk['Work.db'].data.rows).slice(1)).toEqual(await rowIds())
    expect(disk['Home.db'].data.rows).toHaveLength(1)
    expect(humanWrite).not.toHaveBeenCalled()
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toMatchObject({ status: 'found', found: 3, target: { path: 'Work.db' } })
  })

  it('after a rename the press writes to the new path, never recreating the old one, and the pin follows', async () => {
    const id = await pressWork()
    // Renamed elsewhere (another window, the engine): this window still holds the old entry.
    disk['Job.db'] = disk['Work.db']
    delete disk['Work.db']
    usePageStore.setState({ files: ['Home.db', 'Job.db'] })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 1, kept: 2, target: { path: 'Job.db' } })
    expect(disk['Work.db']).toBeUndefined()
    expect(ids(disk['Job.db'].data.rows).slice(1)).toEqual(await rowIds())
    expect(JSON.parse(localStorage.getItem(pinKeys()[0])!)).toEqual({ v: 1, table: id, path: 'Job.db' })
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b', 'c'] })).toMatchObject({ status: 'found', found: 3, target: { path: 'Job.db' } })
  })

  it('after a rename this window has followed, locating the pin leaves the moved entry and its queued edit alone', async () => {
    const id = await pressWork()
    disk['Job.db'] = disk['Work.db']
    delete disk['Work.db']
    usePageStore.setState({ files: ['Home.db', 'Job.db'] })
    remapScopePaths('Work.db', 'Job.db', 'file') // the rename broadcast every window runs
    expect(useDbStore.getState().entries['Work.db']).toMatchObject({ status: 'ok', path: 'Job.db' })
    useDbStore.getState().mutate('Work.db', (d) => ({ ...d, name: 'Job (edited)' })) // an open table still being edited
    expect(await probeTodos({ identity: ID, itemIds: ['a', 'b'] })).toMatchObject({ status: 'found', found: 2, target: { path: 'Job.db' } })
    expect(useDbStore.getState().entries['Work.db']).toMatchObject({ status: 'ok', path: 'Job.db' })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 1, kept: 2, target: { path: 'Job.db' } })
    await useDbStore.getState().flushAll()
    expect(useDbStore.getState().entries['Work.db']).toMatchObject({ status: 'ok', path: 'Job.db' })
    expect(disk['Job.db'].data.name).toBe('Job (edited)')
    expect(disk['Job.db'].data.tableId).toBe(id)
    expect(ids(disk['Job.db'].data.rows).slice(1)).toEqual(await rowIds())
    expect(disk['Work.db']).toBeUndefined()
  })

  it('deleted: gone, nothing written anywhere; a new table under the same name is not it; back from the trash it works again', async () => {
    const id = await pressWork()
    const saved = disk['Work.db']
    delete disk['Work.db']
    usePageStore.setState({ files: ['Home.db'] })
    writeDatabaseCas.mockClear()
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'gone' }) // this window still held it
    forget() // once this window has let go of it (the delete broadcast, a reload), a check says so too
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'gone' })
    // Same name, new table (no id): still gone, and that table is left alone.
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    usePageStore.setState({ files: ['Home.db', 'Work.db'] })
    forget()
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'gone' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(humanWrite).not.toHaveBeenCalled()
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(disk['Home.db'].data.rows).toHaveLength(1)
    expect(pinKeys()).toHaveLength(1) // no tombstone, and the pin is not dropped
    // Restored from the trash next to the new one.
    disk['Work 2.db'] = saved
    usePageStore.setState({ files: ['Home.db', 'Work 2.db', 'Work.db'] })
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 1, target: { path: 'Work 2.db' } })
    expect(disk['Work 2.db'].data.tableId).toBe(id)
    expect(disk['Work.db'].data.rows).toHaveLength(1)
  })

  it('the table could not be looked up (unreadable / ambiguous): unavailable, never written elsewhere', async () => {
    await pressWork()
    delete disk['Work.db']
    forget()
    findImpl = async () => ({ status: 'unknown' })
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'unavailable' })
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'unknown' })
    findImpl = async () => ({ status: 'ambiguous' })
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'unavailable' })
    expect(disk['Home.db'].data.rows).toHaveLength(1)
    expect(humanWrite).not.toHaveBeenCalled()
  })

  it('an unconfirmed first write keeps the pin: the retry goes to the same table after the star moved', async () => {
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    disk['Home.db'] = { data: table('Home', cols), version: 1 }
    usePageStore.setState({ files: ['Home.db', 'Work.db'] })
    star('Work.db')
    // The tag goes in; the rows write is lost on the way back (the engine of the main process died, a timeout).
    casImpl = async (p, data, version, opts) => {
      if (!opts?.claim) throw new Error('IPC reply lost')
      return casDisk(p, data, version, opts)
    }
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'unknown', target: { path: 'Work.db' } })
    expect(pinKeys()).toHaveLength(1)
    casImpl = null
    star('Home.db')
    forget()
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, target: { path: 'Work.db' } })
    expect(disk['Home.db'].data.rows).toHaveLength(1)
  })

  it('a first press that handed nothing over leaves no pin: the next press picks the default again', async () => {
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    disk['Home.db'] = { data: table('Home', cols), version: 1 }
    usePageStore.setState({ files: ['Home.db', 'Work.db'] })
    star('Work.db')
    casImpl = async (p, data, version, opts) => opts?.claim ? casDisk(p, data, version, opts) : { ok: false, version: '', table: 'unreadable' }
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'error', reason: 'unavailable' })
    expect(pinKeys()).toEqual([])
    casImpl = null
    star('Home.db')
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, target: { path: 'Home.db' } })
  })

  it('an unreadable pin record: unavailable on press and check, nothing written, the record left as it was', async () => {
    await pressWork()
    for (const bad of ['{ not json', JSON.stringify({ v: 2, table: 'x', path: 'Work.db' })]) {
      localStorage.setItem(pinKeys()[0], bad)
      writeDatabaseCas.mockClear()
      expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'unavailable' })
      expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'error', reason: 'unavailable' })
      expect(localStorage.getItem(pinKeys()[0])).toBe(bad)
      expect(writeDatabaseCas).not.toHaveBeenCalled()
      expect(humanWrite).not.toHaveBeenCalled()
    }
  })

  it('a check never tags a table or pins it', async () => {
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    star('Work.db')
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'none', target: { path: 'Work.db', name: 'Work' } })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(disk['Work.db'].data.tableId).toBeUndefined()
    expect(pinKeys()).toEqual([])
  })

  it('My calendar is pinned as "human": absent on this host is gone, not answering is unavailable', async () => {
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', target: { path: H } })
    expect(JSON.parse(localStorage.getItem(pinKeys()[0])!)).toEqual({ v: 1, table: 'human', path: H })
    humanMissing = 'unknown'
    forget()
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'unavailable' })
    humanMissing = 'absent'
    forget()
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    expect(await addTodos({ identity: ID, items: ITEMS })).toEqual({ status: 'error', reason: 'gone' })
    expect(await probeTodos({ identity: ID, itemIds: ['a'] })).toEqual({ status: 'gone' })
    expect(writeDatabaseCas).not.toHaveBeenCalled()
  })

  it('a press that waited for the card lock while the vault switched writes nothing and saves no pin (review P1-1)', async () => {
    // Vault A is still listing its files, so the first press waits inside the card lock; a second press queues behind it.
    usePageStore.setState({ filesPendingFor: '/V' })
    const first = addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 3000 })
    const second = addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 3000 })
    await new Promise((r) => setTimeout(r, 60))
    // Switched to vault B, whose starred calendar is Work.db.
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    useCalendarConfig.setState({ byVault: { '/W': { colors: {}, hidden: [], defaultDbPath: 'Work.db', members: {} } } })
    usePageStore.setState({ vaultRoot: '/W', files: ['Work.db'], filesPendingFor: null })
    expect(await first).toEqual({ status: 'error', reason: 'unavailable' })
    expect(await second).toEqual({ status: 'error', reason: 'unavailable' })
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(disk['Work.db'].data.tableId).toBeUndefined()
    expect(pinKeys()).toEqual([]) // nothing of vault B saved under vault A's key
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(humanWrite).not.toHaveBeenCalled()
  })

  it('a vault table carrying the id "human" is never adopted: nothing goes to My calendar or to that table (review P2-2)', async () => {
    disk['Work.db'] = { data: { ...table('Work', cols), tableId: 'human' }, version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    star('Work.db')
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'error', reason: 'unavailable' })
    expect(human.rows).toHaveLength(0)
    expect(humanWrite).not.toHaveBeenCalled()
    expect(disk['Work.db'].data.rows).toHaveLength(1)
    expect(pinKeys()).toEqual([])
  })

  it('a read that never answers does not hold the table: an edit made after the press still reaches the disk (review P2-4)', async () => {
    await pressWork()
    readDatabase.mockImplementationOnce(() => new Promise(() => {})) // the bound write's fresh read hangs
    expect(await addTodos({ identity: ID, items: ITEMS }, { timeoutMs: 300 })).toMatchObject({ status: 'error', reason: 'unavailable' })
    useDbStore.getState().mutate('Work.db', (d) => ({ ...d, name: 'Edited' }))
    await vi.waitFor(() => expect(disk['Work.db'].data.name).toBe('Edited'), { timeout: 3000 })
  })

  it('a replay after the date column was replaced writes no row under the old column: not confirmed (review P2-5)', async () => {
    await pressWork()
    let swapped = false
    casImpl = async (p, data, version, opts) => {
      if (!swapped && !opts?.claim) { // another window replaces the date column just before this write lands
        swapped = true
        const cur = disk[p].data
        disk[p] = { data: { ...cur, columns: cur.columns.map((c) => c.id === 'd' ? { id: 'd2', name: 'When', type: 'date' } : c) }, version: disk[p].version + 1 }
      }
      return casDisk(p, data, version, opts)
    }
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'unknown', target: { path: 'Work.db' } })
    expect(ids(disk['Work.db'].data.rows)).not.toContain(await todoRowId(ID, 'c'))
    expect(disk['Work.db'].data.rows).toHaveLength(3) // the original row and the two from the first press
    expect(pinKeys()).toHaveLength(1) // unknown keeps the pin
  })

  it('on a bridge without bound writes (online vault) a vault table is written as before, unpinned', async () => {
    boundWrites = false
    disk['Work.db'] = { data: table('Work', cols), version: 1 }
    usePageStore.setState({ files: ['Work.db'] })
    star('Work.db')
    expect(await addTodos({ identity: ID, items: ITEMS })).toMatchObject({ status: 'success', added: 3, target: { path: 'Work.db' } })
    expect(disk['Work.db'].data.tableId).toBeUndefined()
    expect(pinKeys()).toEqual([])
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
