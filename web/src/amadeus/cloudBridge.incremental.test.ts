import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge, type CloudBridgeCfg } from './cloudBridge'

type Row = { content: string; seq: number; kind: 'page' | 'binary' }
type RequestLog = { method: string; path: string; body?: Record<string, unknown> }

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
  let vaultSeq = 0
  let omitMoveSeq = false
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
    folders.add(to)
  }
  const tree = () => {
    const pages = [...rows].filter(([, row]) => row.kind === 'page').map(([path]) => path).sort()
    const files = [...rows].filter(([, row]) => row.kind !== 'page').map(([path, row]) => ({ path, size: row.content.length })).sort((a, b) => a.path.localeCompare(b.path))
    const entries = [...rows].map(([path, row]) => ({ path, kind: row.kind, seq: row.seq })).sort((a, b) => a.path.localeCompare(b.path))
    return { pages, files, folders: [...folders].sort(), entries, seq: vaultSeq }
  }
  const emit = (event: unknown): void => { for (const es of FakeEventSource.all.filter((item) => !item.closed)) es.emit('change', event) }
  const request = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const route = url.pathname.replace(/^\/api\/amadeus\/vaults\/[^/]+/, '') || url.pathname.replace(/^\/api\/amadeus/, '')
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    requests.push({ method, path: route, body })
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
      emit({ seq: vaultSeq, op: 'write', path, fileSeq: next.seq, origin: { client: 'other' } })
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
      emit({ seq: vaultSeq, op: 'move', path: from, newPath: to, fileSeq: row.seq, origin: { client: 'other' } })
      return json(200, omitMoveSeq ? { path: to } : { path: to, seq: row.seq })
    }
    if (route === '/folders' && method === 'POST') {
      const path = [body?.parent, body?.name].filter(Boolean).join('/')
      if (folders.has(path)) return json(409, { code: 'EXISTS' })
      folders.add(path)
      vaultSeq++
      emit({ seq: vaultSeq, op: 'create', kind: 'folder', path, origin: { client: 'other' } })
      return json(200, { path })
    }
    if (route === '/folders/rename' && method === 'POST') {
      const from = String(body?.path)
      const to = [...from.split('/').slice(0, -1), String(body?.newName)].filter(Boolean).join('/')
      if (folders.has(to)) return json(409, { code: 'EXISTS' })
      movePrefix(from, to)
      vaultSeq++
      emit({ seq: vaultSeq, op: 'rename-folder', kind: 'folder', path: from, newPath: to, origin: { client: 'other' } })
      return json(200, { path: to })
    }
    if (route === '/folders/move' && method === 'POST') {
      const from = String(body?.path)
      const name = from.split('/').pop()!
      const to = [body?.dest, name].filter(Boolean).join('/')
      if (folders.has(to)) return json(409, { code: 'EXISTS' })
      movePrefix(from, to)
      vaultSeq++
      emit({ seq: vaultSeq, op: 'move-folder', kind: 'folder', path: from, newPath: to, origin: { client: 'other' } })
      return json(200, { path: to })
    }
    return json(404, {})
  }
  return { rows, folders, requests, seed, tree, request, emit, nextSeq: () => ++vaultSeq, setOmitMoveSeq: (value: boolean) => { omitMoveSeq = value } }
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

describe('cloud bridge incremental structure updates', () => {
  it('keeps rename, nested folder changes, and the local snapshot equal to a fresh tree', async () => {
    cloud.seed('Work/Note.md', 'note')
    cloud.seed('Work/Sub/Nested.md', 'nested')
    const { bridge, stop } = await boot()
    const initialGets = treeGets()

    await bridge.renamePageFile('Work/Note.md', 'Renamed')
    await bridge.createFolder('Work', 'Empty')
    await bridge.renameFolder('Work/Sub', 'Nested')
    await bridge.moveFolder('Work/Empty', 'Archive')

    expect(treeGets()).toBe(initialGets)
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
    cloud.seed('B.md', 'b')
    const seq = cloud.nextSeq()
    events().emit('change', { seq, op: 'create', kind: 'page', path: 'B.md', fileSeq: 1 })
    expect(await bridge.listPages()).toEqual(['A.md', 'B.md'])
    expect(treeGets()).toBe(initialGets)

    events().emit('change', { seq: seq + 2, op: 'create', kind: 'page', path: 'C.md', fileSeq: 1 })
    cloud.seed('C.md', 'c')
    await bridge.listPages()
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })

  it('refreshes after a dropped event stream reconnects with a reset', async () => {
    cloud.seed('A.md', 'a')
    const { bridge, stop, events } = await boot()
    const initialGets = treeGets()
    events().drop()
    cloud.seed('Offline.md', 'offline')
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const reconnected = FakeEventSource.all.at(-1)
    expect(reconnected).toBeDefined()
    reconnected!.emit('reset', {})
    await bridge.listPages()
    expect(await bridge.listPages()).toContain('Offline.md')
    expect(treeGets()).toBe(initialGets + 1)
    stop()
  })
})
