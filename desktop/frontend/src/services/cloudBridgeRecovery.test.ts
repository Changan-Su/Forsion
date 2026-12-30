import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import { serializeDb } from '@amadeus-shared/db/schema'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { refreshCachedFiles } from '../amadeus/store/fileIdentity'
import { startCloudEvents } from '../../../../web/src/amadeus/cloudEvents'

const db = 'work/calendar.db'
const board = 'work/board.excalidraw.md'
const scene = (...ids: string[]) => JSON.stringify({ elements: ids.map(id => ({ id, version: 1, versionNonce: 1 })), appState: {}, files: {} })
const table = (...ids: string[]) => serializeDb({ version: 2, tableId: 'calendar-id', name: 'Calendar', columns: [{ id: 'c', name: 'Name', type: 'text' }], rows: ids.map(id => ({ id, cells: { c: id } })) })

vi.mock('../activity/log', () => ({ actDebounced() {}, shortVal: String }))
vi.mock('../amadeus/store/humanCalendarIo', () => ({ HUMAN_CAL: 'human://CALENDAR.db' }))
vi.mock('../amadeusPlugins', () => ({ ensureAmadeusReady() {} }))
vi.mock('../amadeus/store/automationKick', () => ({ kickAutomation() {} }))
type Move = (from: string, kind: 'file', to: string) => void
const moves = new Set<Move>()
vi.mock('../amadeus/store/pageStore', () => ({
  onNotePathGone: (cb: Move) => { moves.add(cb); return () => moves.delete(cb) },
  usePageStore: { subscribe: () => () => {}, getState: () => ({ vaultRoot: 'cloud://v', files: [db], filesPendingFor: null, refreshStructure() {} }) },
}))

class Stream {
  static latest: Stream
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners = new Map<string, (event: MessageEvent) => void>()
  constructor(readonly url = '') { Stream.latest = this }
  close() {}
  addEventListener(type: string, fn: (event: MessageEvent) => void) { this.listeners.set(type, fn) }
  send(type: string, payload: unknown = {}) { this.listeners.get(type)?.(new MessageEvent(type, { data: JSON.stringify(payload) })) }
}

let controller: AbortController
let unwatch: (() => void) | undefined
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  controller = new AbortController()
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => items.set(k, v), removeItem: (k: string) => items.delete(k) })
  vi.stubGlobal('location', { origin: 'https://cloud.test' })
  vi.stubGlobal('window', { addEventListener() {} })
  vi.stubGlobal('EventSource', Stream)
})
afterEach(() => {
  controller.abort()
  unwatch?.()
  unwatch = undefined
  moves.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function boot() {
  const files = new Map([[db, table()], [board, blankDrawing(scene())]])
  const versions = new Map([[db, 1], [board, 2]])
  const reads: string[] = []
  const writes: string[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/vaults')) return Response.json({ vaults: [{ id: 'v' }] })
    if (url.pathname.endsWith('/tree')) return Response.json({ pages: [board], files: [{ path: db }, { path: 'unopened.db' }], folders: ['work'], seq: 2 })
    if (url.pathname.endsWith('/asset-token')) return Response.json({ token: 'asset', ttlSec: 600 })
    if (!url.pathname.endsWith('/file')) return Response.json({})
    if (init?.method === 'PUT') {
      const { path, baseSeq, content } = JSON.parse(String(init.body))
      writes.push(path)
      if (baseSeq !== versions.get(path)) return Response.json({ code: 'CONFLICT', seq: versions.get(path) }, { status: 409 })
      files.set(path, content)
      versions.set(path, baseSeq + 1)
      return Response.json({ seq: baseSeq + 1 })
    }
    const path = url.searchParams.get('path')!
    reads.push(path)
    if (!files.has(path)) return Response.json({}, { status: 404 })
    return Response.json({ path, content: files.get(path), seq: versions.get(path) })
  })
  const bridge = createCloudAmadeusBridge({ apiBase: 'https://cloud.test/api', getToken: () => 'test', onAuthError: vi.fn(), signal: controller.signal })
  window.amadeus = bridge
  await bridge.restoreVault()
  Stream.latest.onopen?.()
  Stream.latest.send('hello', { seq: 2 })
  const { useDbStore } = await import('../amadeus/store/dbStore')
  const { useDrawStore } = await import('../amadeus/store/drawingStore')
  const { watchAllDatabases } = await import('../amadeus/store/dbAggregateStore')
  const database = useDbStore.getState
  const drawing = useDrawStore.getState
  await database().load(db, db)
  await drawing().load(board, board)
  let aggregate: string[] = []
  unwatch = watchAllDatabases(dbs => { aggregate = dbs.flatMap(d => d.rows.map(r => r.rowId)) })
  expect(database().entries[db].status).toBe('ok')
  expect(drawing().entries[board].status).toBe('ok')
  reads.length = 0
  Stream.latest.onerror?.()
  await vi.advanceTimersByTimeAsync(1500)
  expect(new URL(Stream.latest.url).searchParams.get('since')).toBe('2')
  Stream.latest.onopen?.()
  files.set(db, table('remote-row'))
  files.set(board, blankDrawing(scene('remote-stroke')))
  versions.set(db, 3)
  versions.set(board, 4)
  return { database, drawing, files, reads, writes, aggregate: () => aggregate, stream: Stream.latest }
}

it.each(['reset', 'rollback'])('recovers cached tables, aggregates and boards once after %s', async (mode) => {
  const { database, drawing, aggregate, stream, reads, writes } = await boot()
  // An ordinary tree refresh can already be queued when the server reports the gap.
  stream.send('change', { op: 'mkdir', path: 'extra' })
  stream.send('hello', { seq: mode === 'reset' ? 4 : 1 })
  if (mode === 'reset') stream.send('reset')
  await vi.advanceTimersByTimeAsync(350)
  await database().load(db, db)
  await drawing().load(board, board)
  expect(aggregate()).toEqual(['remote-row'])
  expect(database().entries[db].data?.rows.map(row => row.id)).toEqual(['remote-row'])
  expect(drawing().seedFor(board)?.elements?.map(e => e.id)).toEqual(['remote-stroke'])
  expect(reads.sort()).toEqual([board, db])
  expect(writes).toEqual([])
}, 20_000)

it('retains pending rows and strokes through recovery and a strict flush', async () => {
  const { database, drawing, stream, files, writes, aggregate } = await boot()
  database().mutate(db, d => ({ ...d, rows: [...d.rows, { id: 'local-row', cells: {} }] }))
  drawing().save(board, scene('local-stroke'))
  stream.send('hello', { seq: 4 })
  stream.send('reset')
  await vi.advanceTimersByTimeAsync(350)
  expect(aggregate().sort()).toEqual(['local-row', 'remote-row'])
  expect(drawing().seedFor(board)?.elements?.map(e => e.id).sort()).toEqual(['local-stroke', 'remote-stroke'])
  expect(writes).toEqual([])
  await database().flushAll(true)
  await drawing().flushAll(true)
  expect(JSON.parse(files.get(db)!).rows.map((r: { id: string }) => r.id).sort()).toEqual(['local-row', 'remote-row'])
  expect(JSON.parse(parseDrawing(files.get(board)!)!.sceneJson).elements.map((e: { id: string }) => e.id).sort()).toEqual(['local-stroke', 'remote-stroke'])
})

it.each(['missing', 'corrupt', 'replaced'])('keeps unsaved rows when the remote table is %s during recovery', async (mode) => {
  const { database, stream, files, reads, writes } = await boot()
  database().mutate(db, d => ({ ...d, rows: [...d.rows, { id: 'local-row', cells: {} }] }))
  if (mode === 'missing') files.delete(db)
  else if (mode === 'corrupt') files.set(db, '{')
  else files.set(db, table('another-row').replace('calendar-id', 'different-id'))
  stream.send('reset')
  await vi.advanceTimersByTimeAsync(350)
  expect(reads).toContain(db)
  expect(database().entries[db]).toMatchObject({ status: 'ok', path: db, data: { rows: [{ id: 'local-row' }] } })
  await vi.advanceTimersByTimeAsync(600)
  await expect(database().flushAll(true)).rejects.toThrow('could not be saved')
  expect(writes).toEqual([])
  files.set(db, table('remote-row'))
  stream.send('reset')
  await vi.advanceTimersByTimeAsync(350)
  await database().flushAll(true)
  expect(JSON.parse(files.get(db)!).rows.map((r: { id: string }) => r.id).sort()).toEqual(['local-row', 'remote-row'])
})

it.each(['missing', 'ok'])('ignores a late %s result after the table moved', async status => {
  const { database } = await boot()
  const original = database().entries[db]
  const moved = 'next.db'
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(window.amadeus!, 'readDatabase').mockImplementationOnce(async () => {
    await gate
    return status === 'missing' ? { status } : { status: 'ok', path: db, data: original.data!, version: '3' }
  })
  const read = database().reloadByPath(db)
  for (const move of moves) move(db, 'file', moved)
  release()
  await read
  expect(database().entries[moved]).toMatchObject({ path: moved, identity: original.identity, status: 'ok' })
  expect(database().entries[db]).toBe(database().entries[moved])
})

it('bounds retries for damaged boards and ignores a repair that arrives after a move', async () => {
  const { drawing, files, stream } = await boot()
  const boards = Array.from({ length: 6 }, (_, i) => `work/damaged-${i}.excalidraw.md`)
  for (const path of boards) {
    files.set(path, 'invalid board')
    await drawing().load(path, path)
    expect(drawing().entries[path].status).toBe('corrupt')
  }
  const started: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(window.amadeus!, 'readDrawing').mockImplementation(async path => {
    started.push(path)
    await gate
    return { status: 'ok', path, source: blankDrawing(scene('repair')) }
  })
  stream.send('reset')
  await vi.advanceTimersByTimeAsync(350)
  const inFlight = started.length
  const old = boards[0], next = 'work/new.excalidraw.md'
  expect(started).toContain(old)
  for (const move of moves) move(old, 'file', next)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(drawing().entries[old]).toBe(drawing().entries[next])
  expect(drawing().entries[next].path).toBe(next)
  expect(inFlight).toBe(4)
  expect(started).toHaveLength(boards.length + 1)
  expect(drawing().entries[boards[5]].status).toBe('ok')
})

it('bounds recovery work and drops queued paths on a vault switch', async () => {
  const entries = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, { path: i + '.db' }]))
  let gen = 1
  const reads: string[] = []
  const work = refreshCachedFiles(() => ({ gen, entries }), async path => { reads.push(path) })
  expect(reads).toHaveLength(4)
  gen++
  await work
  expect(reads).toHaveLength(4)
})

it('skips ordinary tree events and drops a queued recovery after account teardown', async () => {
  const { stream, reads, writes } = await boot()
  stream.send('hello', { seq: 4 })
  stream.send('change', { op: 'mkdir', path: 'extra', seq: 3 })
  await vi.advanceTimersByTimeAsync(350)
  expect(reads).toEqual([])
  stream.send('reset')
  controller.abort()
  stream.send('reset')
  await vi.advanceTimersByTimeAsync(2000)
  expect(reads).toEqual([])
  expect(writes).toEqual([])
})

it('rechecks the desktop relay after reconnection, even when no events were replayed', async () => {
  const refreshed = vi.fn()
  const stop = startCloudEvents({
    url: () => '', relaySource: () => new Stream(), clientId: 'client', knownSeq: () => undefined,
    lastLoadedPage: () => null, onPageChange: vi.fn(), onDbChange: vi.fn(), onStructureChange: refreshed,
  })
  try {
    Stream.latest.onopen?.()
    Stream.latest.onerror?.()
    await vi.advanceTimersByTimeAsync(1500)
    refreshed.mockClear()
    Stream.latest.onopen?.()
    await vi.advanceTimersByTimeAsync(350)
    expect(refreshed).toHaveBeenCalledTimes(1)
  } finally { stop() }
})
