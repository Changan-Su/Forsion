/** The `board` client surface: capability gating (synchronous, no engine load at startup) and the claim → result handshake. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const xuan = vi.hoisted(() => ({ version: '0.1.0', loaded: undefined as unknown, agent: null as unknown }))
const posts = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('../blocks/excalidraw/xuanSource', () => ({ currentXuanSource: () => ({ version: xuan.version, base: 'x' }) }))
vi.mock('../blocks/excalidraw/xuanRuntime', () => ({ loadedXuanAgent: () => xuan.loaded, loadXuanAgent: async () => xuan.agent }))
vi.mock('../../services/agentRunService', () => ({
  postClientAction: async (_t: unknown, _run: string, _ack: string, body: Record<string, unknown>) => {
    posts.push(body)
    return body.phase === 'claim' ? { nonce: 'n-1', execMs: 30_000 } : {}
  },
}))
vi.mock('../../services/engine/targets', () => ({ targetForSession: () => ({ kind: 'home' }) }))
vi.mock('../store/pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} } }))

let surface: typeof import('./surface')
const core = { version: 1, edit: async () => ({}), check: () => [], render: async () => null }

beforeEach(async () => {
  vi.resetModules()
  xuan.version = '0.1.0'
  xuan.loaded = undefined
  xuan.agent = null
  posts.length = 0
  vi.stubGlobal('window', { amadeus: { readDrawing: async () => ({ status: 'missing' }), onExternalChange: () => () => {} }, addEventListener: () => {} })
  surface = await import('./surface')
})
afterEach(() => vi.unstubAllGlobals())

describe('board surface capabilities', () => {
  it('compares versions numerically', () => {
    expect(surface.versionAtLeast('0.2.0', '0.2.0')).toBe(true)
    expect(surface.versionAtLeast('0.10.0', '0.2.0')).toBe(true)
    expect(surface.versionAtLeast('1.0.0', '0.2.0')).toBe(true)
    expect(surface.versionAtLeast('0.1.9', '0.2.0')).toBe(false)
    expect(surface.versionAtLeast('0.2.0-beta.1', '0.2.0')).toBe(true)
  })

  it('npm Xuan 0.1.0 (no agent) declares nothing; an installed ≥ 0.2.0 declares board.agent at once, without loading the engine', () => {
    expect(surface.boardAgentCapabilities()).toEqual([])
    xuan.version = '0.2.0' // plugin discovery found / updated the installed build: the very next run sees it (no refresh lag)
    expect(surface.boardAgentCapabilities()).toEqual(['board.agent'])
    xuan.version = '0.1.5'
    expect(surface.boardAgentCapabilities()).toEqual([])
  })

  it('a renderer already loaded in this window is the truth, both ways', () => {
    xuan.version = '0.2.0'
    xuan.loaded = null // the packaged 0.1.0 renderer is what this window actually runs
    expect(surface.boardAgentCapabilities()).toEqual([])
    xuan.version = '0.1.0'
    xuan.loaded = core
    expect(surface.boardAgentCapabilities()).toEqual(['board.agent'])
  })

  it('no vault bridge, no capability', async () => {
    vi.resetModules()
    vi.stubGlobal('window', { addEventListener: () => {} })
    const bare = await import('./surface')
    xuan.version = '0.2.0'
    expect(bare.boardAgentCapabilities()).toEqual([])
  })
})

describe('board surface exec', () => {
  const body = (op: string, args: Record<string, unknown> = {}) => JSON.stringify({ v: 1, runId: 'run-1', sessionId: 's1', ackId: 'ack-1', ns: 'board', op, args })

  it('claims with digest + claimant, then answers unsupported when the loaded Xuan has no agent core', async () => {
    await surface.execBoardCommand({ runId: 'run-1', ackId: 'ack-1', body: body('edit', { path: 'B.excalidraw.md', expectedRevision: 'r1', runId: 'run-1', ops: [{ op: 'delete', ids: ['a'] }] }) })
    expect(posts[0]).toMatchObject({ phase: 'claim' })
    expect(posts[0].digest).toMatch(/^[0-9a-f]{64}$/)
    expect(posts[0].claimant).toMatch(/^[0-9a-f]{32}$/)
    expect(posts[1]).toMatchObject({ phase: 'result', nonce: 'n-1', ok: false, code: 'unsupported' })
  })

  it('unknown ops are refused after the claim; bodies for another run are not claimed at all', async () => {
    await surface.execBoardCommand({ runId: 'run-1', ackId: 'ack-1', body: body('erase') })
    expect(posts[1]).toMatchObject({ phase: 'result', ok: false, code: 'unsupported' })
    posts.length = 0
    await surface.execBoardCommand({ runId: 'run-2', ackId: 'ack-1', body: body('edit') })
    expect(posts).toEqual([])
  })

  it('a command for another vault is refused after the claim, before Xuan is even asked', async () => {
    xuan.agent = core
    await surface.execBoardCommand({ runId: 'run-1', ackId: 'ack-1', body: body('edit', { path: 'B.excalidraw.md', vault: '/other', expectedRevision: 'r1', runId: 'run-1', ops: [{ op: 'delete', ids: ['a'] }] }) })
    expect(posts[1]).toMatchObject({ phase: 'result', nonce: 'n-1', ok: false, code: 'wrong_vault' })
  })

  it('a look on a board that is not there answers missing', async () => {
    xuan.agent = core
    await surface.execBoardCommand({ runId: 'run-1', ackId: 'ack-1', body: body('look', { path: 'Gone.excalidraw.md' }) })
    expect(posts[1]).toMatchObject({ phase: 'result', ok: true })
    expect(JSON.parse(String(posts[1].text))).toEqual({ status: 'missing' })
  })
})
