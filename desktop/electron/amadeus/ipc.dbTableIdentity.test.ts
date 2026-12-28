/**
 * Table-bound `db:write-cas` and `db:find-by-table-id` (#1086 desktop to-do target). Real registerIpc with electron stubbed
 * (same setup as ipc.unitEvents.test), invoked through the registered (wrapped) handlers and the Unit dispatcher, never the
 * bare functions: the structure queue is part of what is tested.
 * Negative controls (run 12-12, one change at a time): the identity check removed from the bound CAS → the recreated-table,
 * stripped-id and claim tests go red; the bound CAS taken out of the structure queue → all three rename-race tests go red
 * (renderer and Unit dispatch, and the write-first one: the write lands on the old path after the move); the lookup listing
 * folders non-strictly → the unlistable-folder test goes red (it answers none); an ordinary CAS / plain write not keeping the
 * on-disk id → the "payload has no tableId" test goes red.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'

const env = vi.hoisted(() => {
  const sent: Array<{ win: number; channel: string; payload: unknown }> = []
  const win = (id: number) => ({ isDestroyed: () => false, webContents: { id, send: (channel: string, payload: unknown) => sent.push({ win: id, channel, payload }) } })
  return { root: '', handlers: new Map<string, (...args: any[]) => any>(), sent, wins: [win(1), win(2)] }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => env.wins }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  tanguDataDir: () => path.join(env.root, 'tangu-data'),
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: env.wins[0].webContents }, ...args)
let runtime: Awaited<ReturnType<typeof import('./ipc')['registerIpc']>>
let local: string
let IPC: typeof import('@amadeus-shared/ipc')['IPC']
let remote: Array<{ channel: string; payload: unknown }>

const table = (name: string, tableId?: string, rows: DbFile['rows'] = []): DbFile => ({
  version: 2, name, columns: [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }], rows, ...(tableId ? { tableId } : {}),
})
const put = async (rel: string, db: DbFile | string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(local, rel)), { recursive: true })
  await fs.writeFile(path.join(local, rel), typeof db === 'string' ? db : `${JSON.stringify(db, null, 2)}\n`)
}
const disk = async (rel: string): Promise<DbFile | null> => {
  try { return JSON.parse(await fs.readFile(path.join(local, rel), 'utf8')) } catch (e: any) { if (e.code === 'ENOENT') return null; throw e }
}
const read = async (rel: string) => await invoke(IPC.dbRead, '', rel) as { status: 'ok'; data: DbFile; version: string }
const withRow = (d: DbFile, id: string): DbFile => ({ ...d, rows: [...d.rows, { id, cells: { n: id, d: '2026-12-12' } }] })

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-table-id-'))
  env.handlers.clear()
  env.sent.length = 0
  local = path.join(env.root, 'notes')
  await fs.mkdir(local, { recursive: true })
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
  const { registerIpc } = await import('./ipc')
  IPC = (await import('@amadeus-shared/ipc')).IPC
  runtime = registerIpc(() => true, () => null)
  await invoke(IPC.restoreVault)
  remote = []
  runtime.vaultFace.onEvent((channel, payload) => { remote.push({ channel, payload }) })
  env.sent.length = 0
})
afterEach(async () => {
  await runtime?.stopSync()
  vi.restoreAllMocks()
  await fs.chmod(path.join(local, 'Locked'), 0o755).catch(() => {})
  await fs.rm(env.root, { recursive: true, force: true })
})

// Fail only the next read of the table. A second read must see the real bytes.
function failRead(code: string) {
  const original = fs.readFile
  const spy = vi.spyOn(fs, 'readFile').mockImplementation(async (file, options) => {
    if (file === path.join(local, 'Work.db')) {
      spy.mockRestore()
      throw Object.assign(new Error(code), { code })
    }
    return original(file, options)
  })
}

it.each(['EIO', 'EACCES', 'EBUSY'])('ordinary CAS refuses %s under the lock without writing or notifying', async code => {
  await put('Work.db', table('Work'))
  const before = await read('Work.db')
  await put('Work.db', withRow(before.data, 'external'))
  const external = await read('Work.db')
  const file = path.join(local, 'Work.db')
  const bytes = await fs.readFile(file)
  const save = () => invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'local'), before.version)
  failRead(code)
  expect.soft(await save()).toEqual({ ok: false, version: '' })
  expect.soft(await fs.readFile(file)).toEqual(bytes)
  expect.soft(env.sent).toEqual([])
  expect.soft(remote).toEqual([])
  expect(await save()).toEqual({ ok: false, version: external.version })
  expect(await fs.readFile(file)).toEqual(bytes)
})

it.each(['missing', 'empty'])('ordinary CAS can write a %s file without a matching ticket', async state => {
  if (state === 'empty') await put('Work.db', '')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', table('Work'), 'old')).toMatchObject({ ok: true })
  expect((await disk('Work.db'))?.name).toBe('Work')
})

it('ordinary CAS compares even malformed nonempty text by version', async () => {
  await put('Work.db', '{')
  const conflict = await invoke(IPC.dbWriteCas, 'Work.db', table('Work'), 'old')
  expect(conflict).toEqual({ ok: false, version: expect.stringMatching(/.+/) })
  expect(await fs.readFile(path.join(local, 'Work.db'), 'utf8')).toBe('{')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', table('Work'), conflict.version)).toMatchObject({ ok: true })
})

it.each([undefined, 'T2'])('plain write with tableId=%s rejects a failed read without writing or notifying', async tableId => {
  await put('Work.db', table('Work', 'T1'))
  const file = path.join(local, 'Work.db')
  const bytes = await fs.readFile(file)
  failRead('EACCES')
  await expect(invoke(IPC.dbWrite, 'Work.db', table('Edited', tableId))).rejects.toMatchObject({ code: 'EACCES' })
  expect(await fs.readFile(file)).toEqual(bytes)
  expect(env.sent).toEqual([])
  expect(remote).toEqual([])
})

it('a read distinguishes an I/O error from ENOENT after resolving the same reference', async () => {
  await put('Work.db', table('Work'))
  failRead('EIO')
  expect(await invoke(IPC.dbRead, '', 'Work.db')).toEqual({ status: 'missing', reason: 'unknown' })
  failRead('ENOENT')
  expect(await invoke(IPC.dbRead, '', 'Work.db')).toStrictEqual({ status: 'missing' })
})

it('bound CAS refuses an unreadable table even with matching id and version', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  failRead('EBUSY')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'local'), before.version, { table: 'T1' }))
    .toEqual({ ok: false, version: '', table: 'unreadable' })
  expect((await disk('Work.db'))?.rows).toEqual([])
  expect(remote).toEqual([])
  expect(env.sent).toEqual([])
})

it('a bound CAS sent right after a rename waits for it and finds no file at the old path: missing, nothing recreated', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  const renamed = invoke(IPC.renameDbFile, 'Work.db', 'Job')
  const wrote = invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' })
  expect(await wrote).toEqual({ ok: false, version: '', table: 'missing' })
  expect((await renamed).newPath).toBe('Job.db')
  expect(await disk('Work.db')).toBeNull()
  expect((await disk('Job.db'))?.rows).toEqual([])
  expect((await disk('Job.db'))?.tableId).toBe('T1') // the rename carries the identity with the content
})

it('the same race through the Unit dispatcher (vaultFace.call) is queued the same way', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  const renamed = runtime.vaultFace.call(IPC.renameDbFile, ['Work.db', 'Job'], 'phone-1')
  const wrote = runtime.vaultFace.call(IPC.dbWriteCas, ['Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' }], 'phone-1')
  expect(await wrote).toMatchObject({ ok: false, table: 'missing' })
  await renamed
  expect(await disk('Work.db')).toBeNull()
})

it('a bound CAS sent before a rename commits first; the rename then moves the rows along', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  const wrote = invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' })
  const renamed = invoke(IPC.renameDbFile, 'Work.db', 'Job')
  expect(await wrote).toMatchObject({ ok: true })
  await renamed
  expect(await disk('Work.db')).toBeNull()
  expect((await disk('Job.db'))?.rows.map((r) => r.id)).toEqual(['r1'])
})

it('a table deleted and recreated under the same name is another table: mismatch, not written', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  await invoke(IPC.trashEntry, 'Work.db')
  await put('Work.db', table('Work')) // the new table has no id
  remote.length = 0
  env.sent.length = 0
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'mismatch' })
  await put('Work.db', table('Work', 'T2')) // or another one
  const fresh = await read('Work.db')
  // Even with a matching version ticket the identity decides.
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow({ ...fresh.data, tableId: 'T1' }, 'r1'), fresh.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'mismatch' })
  expect((await disk('Work.db'))?.rows).toEqual([])
  expect(remote).toEqual([]) // refused writes are not echoed
  expect(env.sent).toEqual([])
})

it('no file at the path: missing, and the file is not created', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  await fs.unlink(path.join(local, 'Work.db'))
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' })).toEqual({ ok: false, version: '', table: 'missing' })
  expect(await disk('Work.db')).toBeNull()
})

it('a file that cannot be parsed is unreadable, not missing, and is left alone', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  await put('Work.db', '{ not json')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(before.data, 'r1'), before.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'unreadable' })
  expect(await fs.readFile(path.join(local, 'Work.db'), 'utf8')).toBe('{ not json')
})

it('claim: tags an untagged table; another id is a mismatch; a stale version is an ordinary conflict', async () => {
  await put('Work.db', table('Work'))
  const untagged = await read('Work.db')
  // Not a claim: an untagged table is not this table.
  expect(await invoke(IPC.dbWriteCas, 'Work.db', { ...untagged.data, tableId: 'T1' }, untagged.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'mismatch' })
  // A stale version: the plain conflict channel (no table field), nothing written.
  const stale = await invoke(IPC.dbWriteCas, 'Work.db', { ...untagged.data, tableId: 'T1' }, 'stale', { table: 'T1', claim: true })
  expect(stale).toEqual({ ok: false, version: untagged.version })
  expect((await disk('Work.db'))?.tableId).toBeUndefined()
  // The claim itself.
  const claimed = await invoke(IPC.dbWriteCas, 'Work.db', { ...untagged.data, tableId: 'T1' }, untagged.version, { table: 'T1', claim: true })
  expect(claimed).toMatchObject({ ok: true })
  expect((await disk('Work.db'))?.tableId).toBe('T1')
  expect((await read('Work.db')).data.tableId).toBe('T1') // the schema keeps it on read
  // A second claim with another id loses: the table already is T1.
  const now = await read('Work.db')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', { ...now.data, tableId: 'T2' }, now.version, { table: 'T2', claim: true })).toMatchObject({ ok: false, table: 'mismatch' })
  // Re-claiming one's own id is fine.
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(now.data, 'r1'), now.version, { table: 'T1', claim: true })).toMatchObject({ ok: true })
  expect((await disk('Work.db'))?.tableId).toBe('T1')
})

it('data that does not carry the bound id is refused before anything is read or written', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  const { tableId: _drop, ...bare } = before.data
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(bare, 'r1'), before.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'mismatch' })
  expect((await disk('Work.db'))?.rows).toEqual([])
})

it('another writer stripped the id: a bound (non-claim) write is refused; an ordinary CAS is unchanged', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  await put('Work.db', table('Work')) // a writer outside the host (Finder, a script) rebuilt the table without the id
  const stripped = await read('Work.db')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow({ ...stripped.data, tableId: 'T1' }, 'r1'), stripped.version, { table: 'T1' })).toMatchObject({ ok: false, table: 'mismatch' })
  expect(before.data.tableId).toBe('T1')
  // Ordinary CAS: no identity, creates a missing file as before (the old contract, untouched).
  expect(await invoke(IPC.dbWriteCas, 'New.db', table('New'), '')).toMatchObject({ ok: true })
  expect(await disk('New.db')).not.toBeNull()
})

it('an ordinary CAS or plain write whose payload has no tableId keeps the one on disk; a payload that sets one keeps its own', async () => {
  await put('Work.db', table('Work', 'T1'))
  const before = await read('Work.db')
  const { tableId: _drop, ...rebuilt } = withRow(before.data, 'r1') // a caller rebuilding the table from its own fields
  const cas = await invoke(IPC.dbWriteCas, 'Work.db', rebuilt, before.version) as { ok: boolean; version: string }
  expect(cas.ok).toBe(true)
  expect(await disk('Work.db')).toMatchObject({ tableId: 'T1', rows: [{ id: 'r1' }] })
  const after = await read('Work.db')
  expect(after.version).toBe(cas.version) // the ticket handed back is the file as written, id included
  await invoke(IPC.dbWrite, 'Work.db', table('Work')) // the unconditional write too
  expect((await disk('Work.db'))?.tableId).toBe('T1')
  // The bound write still finds its table.
  const now = await read('Work.db')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', withRow(now.data, 'r2'), now.version, { table: 'T1' })).toMatchObject({ ok: true })
  // Not a guard against setting an id: a payload with its own keeps it (only omission is covered).
  const tagged = await read('Work.db')
  expect(await invoke(IPC.dbWriteCas, 'Work.db', { ...tagged.data, tableId: 'T9' }, tagged.version)).toMatchObject({ ok: true })
  expect((await disk('Work.db'))?.tableId).toBe('T9')
})

it('find by table id: follows a rename; none only when every table was read; unknown when one could not be', async () => {
  await put('Work.db', table('Work', 'T1'))
  await put('Other.db', table('Other', 'T9'))
  expect(await invoke(IPC.dbFindByTableId, 'T1')).toEqual({ status: 'found', path: 'Work.db' })
  await invoke(IPC.renameDbFile, 'Work.db', 'Job')
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Work.db')).toEqual({ status: 'found', path: 'Job.db' })
  await invoke(IPC.movePage, 'Job.db', 'Archive') // a move through the tree
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Job.db')).toEqual({ status: 'found', path: 'Archive/Job.db' })
  await invoke(IPC.trashEntry, 'Archive/Job.db')
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Archive/Job.db')).toEqual({ status: 'none' }) // the trash is not the vault
  remote.length = 0
  env.sent.length = 0
  await put('Broken.db', '{ not json')
  expect(await invoke(IPC.dbFindByTableId, 'T1')).toEqual({ status: 'unknown' }) // Broken.db could be it
  await fs.unlink(path.join(local, 'Broken.db'))
  expect(await invoke(IPC.dbFindByTableId, 'T1')).toEqual({ status: 'none' })
  expect(await invoke(IPC.dbFindByTableId, '')).toEqual({ status: 'unknown' })
  expect(remote).toEqual([]) // read only: no events
  expect(env.sent).toEqual([])
})

it('find by table id: a folder that cannot be listed is unknown, not none', async () => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return // chmod does not lock a folder there
  await put('Locked/Work.db', table('Work', 'T1'))
  await fs.chmod(path.join(local, 'Locked'), 0o000)
  expect(await invoke(IPC.dbFindByTableId, 'T1')).toEqual({ status: 'unknown' })
})

it('find by table id: a copy carrying the same id: the hinted path wins, otherwise ambiguous', async () => {
  await put('Work.db', table('Work', 'T1'))
  await put('Work copy.db', table('Work', 'T1'))
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Work.db')).toEqual({ status: 'found', path: 'Work.db' })
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Work copy.db')).toEqual({ status: 'found', path: 'Work copy.db' })
  expect(await invoke(IPC.dbFindByTableId, 'T1')).toEqual({ status: 'ambiguous' })
  expect(await invoke(IPC.dbFindByTableId, 'T1', 'Gone.db')).toEqual({ status: 'ambiguous' })
})
