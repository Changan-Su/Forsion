/** The notebook store over the real cloud bridge: a cloud vault has no local disk, so exclusive creates, compare-and-set and
 *  vault scoping all come from that bridge and the server's EXISTS / CONFLICT answers. The server here is a stand-in with
 *  the same answers (server microserver/amadeus/routes.ts: GET / PUT /vaults/:v/file). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readNotebook } from '@amadeus-shared/notebook'
import { createCloudAmadeusBridge } from '../../../../../web/src/amadeus/cloudBridge'

const PATH = '课/生物.notebook.md'
const DIR = '课/生物.notebook.fd'
const PAPER = { paper: 'A4', landscape: false, gridH: 32, gridV: 0, pattern: null } as const

const h = vi.hoisted(() => ({ state: { vaultRoot: '', files: [] as string[], refreshStructure: async () => {} }, trash: [] as string[] }))
vi.mock('./pageStore', () => ({
  onNotePathGone: () => () => {},
  usePageStore: { getState: () => h.state, subscribe: () => () => {} },
  trashVaultFiles: async (paths: string[]) => { for (const p of paths) { h.trash.push(p); server.delete(p) } },
}))

interface Row { id: string; content: string; seq: number; hash: string }
const server = new Map<string, Row>()
let onPut: ((path: string) => void) | null = null
const row = (id: string, content: string, seq: number): Row => ({ id, content, seq, hash: `h${seq}-${content.length}` })
const conflict = (code: string): Response => Response.json({ code, detail: code, error: code }, { status: 409 })

let store: typeof import('./notebookStore')
beforeEach(async () => {
  vi.resetModules()
  server.clear(); h.trash.length = 0; onPut = null
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  vi.stubGlobal('location', { origin: 'https://test' })
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/vaults')) return Response.json({ vaults: [{ id: 'v' }] })
    if (url.pathname.endsWith('/tree')) return Response.json({ pages: [...server.keys()].map((path) => ({ path })), files: [], folders: [], seq: 1 })
    if (!url.pathname.endsWith('/file')) return Response.json({})
    if (init?.method !== 'PUT') {
      const path = url.searchParams.get('path')!, now = server.get(path)
      return now ? Response.json({ path, kind: 'page', ...now }) : Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    }
    const body = JSON.parse(String(init.body)) as { path: string; content: string; baseSeq: number; expectedHash?: string; expectedFileId?: string }
    onPut?.(body.path)
    const now = server.get(body.path)
    if (!body.baseSeq && now) return conflict('EXISTS')
    if (body.baseSeq && (!now || now.seq !== body.baseSeq || (body.expectedHash && now.hash !== body.expectedHash) || (body.expectedFileId && now.id !== body.expectedFileId))) return conflict('CONFLICT')
    const next = row(now?.id ?? `f${server.size}`, body.content, (now?.seq ?? 0) + 1)
    server.set(body.path, next)
    return Response.json({ path: body.path, seq: next.seq, hash: next.hash })
  }))
  vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() })
  const bridge = createCloudAmadeusBridge({ apiBase: 'https://test/api', getToken: () => 'token', onAuthError: vi.fn() })
  h.state.vaultRoot = (await bridge.restoreVault())!.root
  vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn(), amadeus: bridge })
  store = await import('./notebookStore')
  expect(await store.createNotebookFiles(PATH, PAPER)).toBe('ok')
})
afterEach(() => { vi.unstubAllGlobals() })

const listed = (): string[] => readNotebook(server.get(PATH)!.content)!

it('creates, adds, moves, deletes and restores pages', async () => {
  const [one] = listed()
  const two = (await store.addPage(PATH, PAPER))!
  const three = (await store.addPage(PATH, PAPER, one))!
  expect(listed()).toEqual([one, three, two])
  expect([...server.keys()].sort()).toEqual([PATH, ...[one, two, three].map((f) => `${DIR}/${f}`)].sort())
  expect(await store.movePages(PATH, [two], null)).toBe(true)
  expect(listed()).toEqual([two, one, three])
  const undo = await store.removePages(PATH, [three])
  expect(listed()).toEqual([two, one])
  expect(h.trash).toEqual([`${DIR}/${three}`])
  expect(await undo!()).toBe(true)
  expect(listed()).toEqual([two, one, three])
  expect(server.has(`${DIR}/${three}`)).toBe(true)
})

it('a page another device lists between the read and the write stays', async () => {
  let once = true
  onPut = (path) => {
    if (path !== PATH || !once) return
    once = false
    const now = server.get(PATH)!
    server.set(PATH, row(now.id, now.content.trimEnd() + '\n![[theirs00.excalidraw.md]]\n', now.seq + 1))
  }
  const mine = await store.addPage(PATH, PAPER)
  expect(once).toBe(false)
  expect(listed()).toEqual([expect.any(String), 'theirs00.excalidraw.md', mine])
})

it('a name in use is never taken over, and another vault is never written to', async () => {
  const before = [...server.entries()]
  expect(await store.createNotebookFiles(PATH, PAPER)).toBe('exists')
  h.state.vaultRoot = `${h.state.vaultRoot}-other`
  expect(await store.addPage(PATH, PAPER)).toBeNull()
  expect(await store.createNotebookFiles('课/化学.notebook.md', PAPER)).toBe('failed')
  expect([...server.entries()]).toEqual(before)
})
