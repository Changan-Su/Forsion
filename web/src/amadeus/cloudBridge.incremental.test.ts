import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge, type CloudBridgeCfg } from './cloudBridge'

type Row = { content: string; seq: number; kind: 'page' | 'binary' | 'db' }
type RequestLog = { method: string; path: string; body?: Record<string, unknown>; client?: string | null }

class FakeEventSource {
  static all: FakeEventSource[] = []
  private readonly listeners = new Map<string, (event: { data: string }) => void>()
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false

  constructor(readonly url: string) { FakeEventSource.all.push(this) }
  addEventListener(type: string, listener: (event: { data: string }) => void): void { this.listeners.set(type, listener) }
  close(): void { this.closed = true }
  emit(type: string, data: unknown): void { this.listeners.get(type)?.({ data: JSON.stringify(data) }) }
  drop(): void { this.closed = true; this.onerror?.() }
}

const json = (status: number, value: unknown): Response => Response.json(value, { status })

function fakeCloud() {
  const rows = new Map<string, Row>()
  const folders = new Set<string>()
  const requests: RequestLog[] = []
  let lastClient: string | null = null
  let vaultSeq = 0
  let omitMoveSeq = false
  let wrongMovePath = false
  let deferMoveEvents = false
  const deferredMoveEvents: Array<{ event: Record<string, unknown>; client: string | null }> = []
  const seed = (path: string, content: string, kind: Row['kind'] = 'page'): void => {
    rows.set(path, { content, kind, seq: 1 })
    const bits = path.split('/')
    for (let i = 1; i < bits.length; i++) folders.add(bits.slice(0, i).join('/'))
  }
  const movePrefix = (from: string, to: string): void => {
    for (const [path, row] of [...rows]) if (path === from || path.startsWith(`${from}/`)) {
      rows.delete(path)
      rows.set(`${to}${path.slice(from.length)}`, row)
    }
    for (const path of [...folders]) if (path === from || path.startsWith(`${from}/`)) {
      folders.delete(path)
      folders.add(`${to}${path.slice(from.length)}`)
    }
    const bits = to.split('/')
    for (let i = 1; i < bits.length; i++) folders.add(bits.slice(0, i).join('/'))
    folders.add(to)
  }
  const tree = () => {
    const pages = [...rows].filter(([path, row]) => row.kind === 'page' && !/\.excalidraw\.md$/i.test(path)).map(([path]) => path).sort()
    const files = [...rows].filter(([path, row]) => row.kind !== 'page' || /\.excalidraw\.md$/i.test(path)).map(([path, row]) => ({ path, size: row.content.length })).sort((a, b) => a.path.localeCompare(b.path))
    const entries = [...rows].map(([path, row]) => ({ path, kind: row.kind, seq: row.seq, hash: 'hash', size: row.content.length, updatedAt: '2026-12-27T00:00:00.000Z' })).sort((a, b) => a.path.localeCompare(b.path))
    return { pages, files, folders: [...folders].sort(), entries, seq: vaultSeq }
  }
  const dispatch = (event: Record<string, unknown>, client: string | null): void => {
    const withOrigin = { ...event, origin: { client } }
    for (const es of FakeEventSource.all.filter((item) => !item.closed)) es.emit('change', withOrigin)
  }
  const emit = (event: Record<string, unknown>): void => dispatch(event, lastClient)
  const emitExternal = (event: Record<string, unknown>): void => dispatch(event, 'remote')
  const emitMove = (event: Record<string, unknown>): void => {
    if (deferMoveEvents) deferredMoveEvents.push({ event, client: lastClient })
    else emit(event)
  }
  const request = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const route = url.pathname.replace(/^\/api\/amadeus\/vaults\/[^/]+/, '') || url.pathname.replace(/^\/api\/amadeus/, '')
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    lastClient = new Headers(init?.headers).get('X-Amadeus-Client')
    requests.push({ method, path: route, body, client: lastClient })
    if (url.pathname.endsWith('/libraries')) return json(404, {})
    if (url.pathname.endsWith('/vaults')) return json(200, { vaults: [{ id: 'vault', name: 'Vault' }] })
    if (route === '/tree') return json(200, tree())
    if (route === '/asset-token') return json(200, { token: 'token', ttlSec: 600 })
    if (route === '/page-props') return json(200, [])
    if (route === '/ref-candidates' || route === '/replace-candidates') return json(404, {})
    if (route === '/file' && method === 'GET') {
      const path = url.searchParams.get('path') ?? ''
      const row = rows.get(path)
      return row ? json(200, { path, kind: row.kind, content: row.content, seq: row.seq, hash: 'hash', updatedAt: '' }) : json(404, {})
    }
    if (route === '/file' && method === 'PUT') {
      const path = String(body?.path)
      const row = rows.get(path)
      const base = Number(body?.baseSeq)
      if (!body?.force && ((base === 0 && row) || (base > 0 && (!row || row.seq !== base)))) {
        return json(409, { code: base === 0 ? 'EXISTS' : 'CONFLICT', seq: row?.seq ?? 0, content: row?.content ?? '' })
      }
      const next = { content: String(body?.content), kind: 'page' as const, seq: (row?.seq ?? 0) + 1 }
      rows.set(path, next)
      vaultSeq++
      emit({ seq: vaultSeq, type: 'page', op: 'write', path, fileSeq: next.seq })
      return json(200, { seq: next.seq, hash: 'hash' })
    }
    if (route === '/move' && method === 'POST') {
      const from = String(body?.from), to = String(body?.to)
      const row = rows.get(from)
      if (!row) return json(404, {})
      if (rows.has(to) || folders.has(to)) return json(409, { code: 'EXISTS' })
      rows.delete(from)
      rows.set(to, row)
      vaultSeq++
      emitMove({ seq: vaultSeq, type: row.kind, op: 'move', path: from, newPath: to, fileSeq: row.seq })
      const responsePath = wrongMovePath ? `${to}.unexpected` : to
      return json(200, omitMoveSeq ? { path: responsePath } : { path: responsePath, seq: row.seq })
    }
    if (route === '/folders' && method === 'POST') {
      const path = [body?.parent, body?.name].filter(Boolean).join('/')
      if (folders.has(path)) return json(409, { code: 'EXISTS' })
      folders.add(path)
      vaultSeq++
      emit({ seq: vaultSeq, type: 'structure', op: 'mkdir', path })
      return json(200, { path })
    }
    if (route === '/folders/rename' && method === 'POST') {
      const from = String(body?.path)
      const to = [...from.split('/').slice(0, -1), String(body?.newName)].filter(Boolean).join('/')
      if (folders.has(to)) return json(409, { code: 'EXISTS' })
      movePrefix(from, to)
      vaultSeq++
      emit({ seq: vaultSeq, type: 'structure', op: 'rename-folder', path: from, newPath: to })
      return json(200, { path: to })
    }
    if (route === '/folders/move' && method === 'POST') {
      const from = String(body?.path)
      const name = from.split('/').pop()!
      const to = [body?.dest, name].filter(Boolean).join('/')
      if (folders.has(to)) return json(409, { code: 'EXISTS' })
      movePrefix(from, to)
      vaultSeq++
      emit({ seq: vaultSeq, type: 'structure', op: 'move-folder', path: from, newPath: to })
      return json(200, { path: to })
    }
    return json(404, {})
  }
  return {
    rows,
    folders,
    requests,
    seed,
    tree,
    request,
    emit,
    writeExternal: (path: string, content: string): void => {
      seed(path, content)
      vaultSeq++
      emitExternal({ seq: vaultSeq, type: 'page', op: 'write', path, fileSeq: 1 })
    },
    setDeferMoveEvents: (value: boolean) => { deferMoveEvents = value },
    flushMoveEvents: (): void => { for (const item of deferredMoveEvents.splice(0)) dispatch(item.event, item.client) },
    nextSeq: () => ++vaultSeq,
    setOmitMoveSeq: (value: boolean) => { omitMoveSeq = value },
    setWrongMovePath: (value: boolean) => { wrongMovePath = value },
  }
}

let cloud: ReturnType<typeof fakeCloud>
let storage: Record<string, string>

beforeEach(() => {
  cloud = fakeCloud()
  storage = {}
  FakeEventSource.all = []
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => { storage[key] = String(value) },
    removeItem: (key: string) => { delete storage[key] },
  })
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('location', { origin: 'https://cloud.test', href: 'https://cloud.test/' })
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', cloud.request)
})

afterEach(() => vi.unstubAllGlobals())

const boot = async () => {
  const controller = new AbortController()
  const cfg: CloudBridgeCfg = { apiBase: 'https://cloud.test/api', getToken: () => 'token', onAuthError: vi.fn(), signal: controller.signal }
  const bridge = createCloudAmadeusBridge(cfg)
  await bridge.restoreVault()
  return { bridge, stop: () => controller.abort(), events: () => FakeEventSource.all.at(-1)! }
}

const treeGets = () => cloud.requests.filter((request) => request.method === 'GET' && request.path === '/tree').length
const waitForStructure = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 350))
const expectMountedTree = async (bridge: ReturnType<typeof createCloudAmadeusBridge>): Promise<void> => {
  const expected = cloud.tree()
  expect(await bridge.listPages()).toEqual(expected.pages)
  expect(await bridge.listFiles()).toEqual(expected.files.map((file) => file.path))
  expect(await bridge.listFolders()).toEqual(expected.folders)
}

describe('cloud bridge incremental structure updates', () => {
  it('keeps rename, nested folder changes, and the local snapshot equal to a fresh tree', async () => {
    cloud.seed('Work/Note.md', 'note')
    cloud.seed('Work/Sub/Nested.md', 'nested')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()

    await bridge.renamePageFile('Work/Note.md', 'Renamed')
    await bridge.createFolder('Work', 'Empty')
    expect(treeGets()).toBe(initialGets)
    await bridge.renameFolder('Work/Sub', 'Nested')
    expect(treeGets()).toBe(initialGets + 1)
    await bridge.moveFolder('Work/Empty', 'Archive')

    expect(treeGets()).toBe(initialGets + 2)
    const fresh = cloud.tree()
    expect(await bridge.listPages()).toEqual(fresh.pages)
    expect(await bridge.listFolders()).toEqual(fresh.folders)
    const snapshot = Object.values(storage).map((value) => { try { return JSON.parse(value) } catch { return null } })
      .find((value) => value?.tree?.pages)
    expect({ ...snapshot?.tree, seq: fresh.seq }).toEqual(fresh)
    stop()
  })

  it('uses one move request and no tree request for a rename, while a 409 leaves the patched tree', async () => {
    cloud.seed('Notes.md', 'note')
    cloud.seed('Other.md', 'other')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()
    const beforeWrites = cloud.requests.length
    await bridge.renamePageFile('Notes.md', 'Moved')
    expect(cloud.requests.slice(beforeWrites).filter((request) => request.path === '/move')).toHaveLength(1)
    expect(treeGets()).toBe(initialGets)
    const second = bridge.renamePageFile('Other.md', 'Moved')
    await expect(second).rejects.toThrow()
    expect(await bridge.listPages()).toEqual(cloud.tree().pages)
    expect(treeGets()).toBe(initialGets)
    stop()
  })

  it.each([
    ['rename', async (bridge: ReturnType<typeof createCloudAmadeusBridge>) => bridge.renameFolder('Docs', 'Renamed'), 'Renamed'],
    ['move', async (bridge: ReturnType<typeof createCloudAmadeusBridge>) => bridge.moveFolder('Docs', 'Archive'), 'Archive/Docs'],
  ])('takes a fresh page list before a folder %s so links in a newly written page are rewritten', async (_label, run, target) => {
    cloud.seed('Docs/A.md', 'target')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()
    cloud.writeExternal('New.md', '[[Docs/A]]')

    await run(bridge)

    expect(cloud.rows.get('New.md')?.content).toBe(`[[${target}/A]]`)
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })

  it('keeps the mounted tree equal to the server after repeated moves whose echoes arrive later', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop } = await boot()
    cloud.setDeferMoveEvents(true)

    for (const [from, to] of [['A.md', 'B'], ['B.md', 'A'], ['A.md', 'B']] as const) {
      await bridge.renamePageFile(from, to)
      await expectMountedTree(bridge)
      cloud.flushMoveEvents()
    }

    await expectMountedTree(bridge)
    expect(await bridge.listPages()).toEqual(['B.md'])
    stop()
  })

  it('serializes concurrent renames and falls back when the move response lacks its sequence', async () => {
    cloud.seed('A.md', 'a')
    cloud.seed('B.md', 'b')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()
    const results = await Promise.allSettled([
      bridge.renamePageFile('A.md', 'Target'),
      bridge.renamePageFile('B.md', 'Target'),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(await bridge.listPages()).toEqual(cloud.tree().pages)
    expect(treeGets()).toBe(initialGets)

    cloud.setOmitMoveSeq(true)
    await bridge.renamePageFile('Target.md', 'Final')
    await bridge.listPages()
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })

  it('patches a path-bearing event and fetches after a sequence gap', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    cloud.rows.delete('A.md')
    cloud.rows.set('B.md', { content: 'a', kind: 'page', seq: 1 })
    const seq = cloud.nextSeq()
    events().emit('change', { seq, type: 'page', op: 'move', path: 'A.md', newPath: 'B.md', fileSeq: 1 })
    expect(await bridge.listPages()).toEqual(['B.md'])
    expect(treeGets()).toBe(initialGets)

    events().emit('change', { seq: seq + 2, type: 'page', op: 'create', path: 'C.md', fileSeq: 1 })
    cloud.seed('C.md', 'c')
    await bridge.listPages()
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })

  it('notifies once with replay-gap and reloads the whole tree after a sequence gap', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    const structure = vi.fn()
    const unsubscribe = bridge.onStructureChange(structure)
    events().emit('hello', { seq: 1 })
    cloud.seed('Gap.md', 'gap')
    events().emit('change', { seq: 3, type: 'page', op: 'write', path: 'A.md', fileSeq: 1 })

    await waitForStructure()
    expect(structure).toHaveBeenCalledTimes(1)
    expect(structure).toHaveBeenCalledWith('replay-gap')
    expect(await bridge.listPages()).toContain('Gap.md')
    expect(treeGets()).toBe(initialGets + 1)
    unsubscribe()
    stop()
  })

  it('notifies without a reason for an ordinary path-bearing event', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const structure = vi.fn()
    const unsubscribe = bridge.onStructureChange(structure)
    cloud.rows.delete('A.md')
    cloud.rows.set('B.md', { content: 'a', kind: 'page', seq: 1 })
    events().emit('change', { seq: 1, type: 'page', op: 'move', path: 'A.md', newPath: 'B.md', fileSeq: 1 })

    await waitForStructure()
    expect(structure).toHaveBeenCalledTimes(1)
    expect(structure).toHaveBeenCalledWith()
    unsubscribe()
    stop()
  })

  it('does not notify an inactive bridge after the library switches', async () => {
    cloud.seed('A.md', 'a')
    const first = await boot()
    const structure = vi.fn()
    const unsubscribe = first.bridge.onStructureChange(structure)
    const secondController = new AbortController()
    const second = createCloudAmadeusBridge({
      apiBase: 'https://cloud.test/api',
      getToken: () => 'token',
      onAuthError: vi.fn(),
      signal: secondController.signal,
      library: { vaultId: 'vault', libraryId: 'vault' },
    })
    second.activate()
    first.events().emit('change', { seq: 1, type: 'structure', op: 'mkdir', path: 'New' })

    await waitForStructure()
    expect(structure).not.toHaveBeenCalled()
    unsubscribe()
    first.stop()
    secondController.abort()
  })

  it('refreshes when a move response disagrees with the requested target', async () => {
    cloud.seed('A.md', 'a')
    const first = await boot()
    const initialGets = treeGets()
    cloud.setWrongMovePath(true)
    await first.bridge.renamePageFile('A.md', 'Renamed')
    await first.bridge.listPages()
    expect(treeGets()).toBe(initialGets + 1)
    first.stop()
  })

  it('refreshes when a move target needs parents missing from the mounted tree', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()
    await bridge.movePage('A.md', 'New/Sub')
    expect(await bridge.listPages()).toEqual(['New/Sub/A.md'])
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })

  it('keeps whiteboards and databases in files when a path event moves them', async () => {
    cloud.seed('Board.excalidraw.md', 'board', 'page')
    cloud.seed('Table.db', 'table', 'db')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    cloud.rows.delete('Board.excalidraw.md')
    cloud.rows.delete('Table.db')
    cloud.rows.set('Renamed.excalidraw.md', { content: 'board', kind: 'page', seq: 1 })
    cloud.rows.set('Renamed.db', { content: 'table', kind: 'db', seq: 1 })
    events().emit('change', { seq: 1, type: 'page', op: 'move', path: 'Board.excalidraw.md', newPath: 'Renamed.excalidraw.md', fileSeq: 1 })
    events().emit('change', { seq: 2, type: 'db', op: 'move', path: 'Table.db', newPath: 'Renamed.db', fileSeq: 1 })
    expect(await bridge.listPages()).toEqual([])
    expect(await bridge.listFiles()).toEqual(['Renamed.db', 'Renamed.excalidraw.md'])
    expect(treeGets()).toBe(initialGets)
    stop()
  })

  it('refreshes for incomplete and unknown structural events instead of guessing', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    cloud.seed('Created.md', 'created')
    events().emit('change', { seq: 1, type: 'page', op: 'create', path: 'Created.md', fileSeq: 1 })
    await bridge.listPages()
    expect(treeGets()).toBe(initialGets + 1)

    events().emit('change', { type: 'structure', op: 'mkdir', path: 'MissingSeq' })
    await bridge.listFolders()
    expect(treeGets()).toBe(initialGets + 2)

    events().emit('change', { seq: 3, type: 'unknown', op: 'mystery', path: 'A.md' })
    await bridge.listPages()
    expect(treeGets()).toBe(initialGets + 3)

    events().emit('change', { seq: 4, type: 'structure', op: 'mkdir', newPath: 'NoPath' })
    await bridge.listFolders()
    expect(treeGets()).toBe(initialGets + 4)
    stop()
  })

  it('refreshes after a dropped event stream reconnects', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    events().drop()
    cloud.seed('Offline.md', 'offline')
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const reconnected = FakeEventSource.all.at(-1)
    expect(reconnected).toBeDefined()
    await bridge.listPages()
    expect(await bridge.listPages()).toContain('Offline.md')
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })
})
