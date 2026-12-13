import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContentSyncHost } from './createContentSyncHost'
import { tanguEngineCaller } from './contentSyncHost'
import { createLegacyHumanGate } from './legacyHumanGate'

const home = mkdtempSync(join(tmpdir(), 'legacy-cutover-reg-'))

function engineHost(state = 'ready') {
  return {
    accountId: () => 'http://127.0.0.1:9/api::a',
    ensureBackend: vi.fn(async () => {}),
    backendStatus: () => ({ state, url: state === 'ready' ? 'http://127.0.0.1:9/' : null }),
    engineToken: () => 'local-fixture',
    loadConfig: async () => ({ mode: 'managed' }),
    dataDir: () => home,
    stopSync: async () => {},
    restartSync: async () => {},
  }
}

afterEach(() => vi.unstubAllGlobals())
process.on('exit', () => rmSync(home, { recursive: true, force: true }))

describe('contentSync.legacyCutover registration', () => {
  it('exposes protocol 1, no new transactions, and the eight cutover methods', () => {
    const sync = createContentSyncHost({
      ...engineHost(), gate: createLegacyHumanGate(() => home), workspaceDir: () => home, trash: async () => {},
    })
    const lc = sync.legacyCutover
    expect(lc.protocol).toBe(1)
    expect(lc.allowNewTransactions).toBe(false)
    for (const m of ['reserve', 'begin', 'pending', 'drain', 'commit', 'read', 'exitProof', 'revision'] as const) {
      expect(typeof lc[m]).toBe('function')
    }
    expect(lc.revision()).toBe(0)
  })

  it('tanguEngineCaller sends method / path / body to the ready engine and returns status and JSON body verbatim', async () => {
    const fetchFixture = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, state: 'drained' }), { status: 409 }))
    vi.stubGlobal('fetch', fetchFixture)
    const host = engineHost()
    const call = tanguEngineCaller(host)
    const res = await call({ method: 'POST', path: '/agent/sync/legacy-cutover/drain', body: { txId: 't' }, timeoutMs: 5000 })
    expect(res).toEqual({ status: 409, body: { ok: true, state: 'drained' } })
    expect(host.ensureBackend).not.toHaveBeenCalled()
    const [url, init] = fetchFixture.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:9/agent/sync/legacy-cutover/drain')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({ txId: 't' }))
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer local-fixture')
    expect(init?.signal).toBeInstanceOf(AbortSignal)

    fetchFixture.mockResolvedValueOnce(new Response('not json', { status: 500 }))
    expect(await call({ method: 'GET', path: '/x' })).toEqual({ status: 500, body: null })

    const down = engineHost('stopped')
    await expect(tanguEngineCaller(down)({ method: 'GET', path: '/x' })).rejects.toThrow('Local engine unavailable')
    expect(down.ensureBackend).toHaveBeenCalledTimes(1)
  })
})
