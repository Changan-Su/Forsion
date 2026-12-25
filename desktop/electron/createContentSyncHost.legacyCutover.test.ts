import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContentSyncHost } from './createContentSyncHost'
import { tanguEngineCaller } from './contentSyncHost'
import { createLegacyHumanGate } from './legacyHumanGate'
import { readLegacyRetirementFacts, RETIREMENT_FACTS_UNREADABLE } from './legacyRetirementFacts'

vi.mock('./legacyRetirementFacts', async (original) => ({
  ...(await original<typeof import('./legacyRetirementFacts')>()),
  readLegacyRetirementFacts: vi.fn(),
}))

const home = mkdtempSync(join(tmpdir(), 'legacy-cutover-reg-'))

function engineHost(state = 'ready') {
  return {
    accountId: () => 'http://127.0.0.1:9/api::a',
    ensureBackend: vi.fn(async () => {}),
    backendStatus: () => ({ state, url: state === 'ready' ? 'http://127.0.0.1:9/' : null }),
    engineToken: () => 'local-fixture',
    loadConfig: async () => ({ mode: 'managed' }),
    cutoverEngine: () => 'local' as const,
    dataDir: () => home,
    stopSync: async () => {},
    restartSync: async () => {},
  }
}

afterEach(() => vi.unstubAllGlobals())
process.on('exit', () => rmSync(home, { recursive: true, force: true }))

describe('contentSync.legacyCutover registration', () => {
  it('exposes protocol 1, no new transactions, and the cutover methods', () => {
    const sync = createContentSyncHost({
      ...engineHost(), gate: createLegacyHumanGate(() => home), workspaceDir: () => home, trash: async () => {},
    })
    const lc = sync.legacyCutover
    expect(lc.protocol).toBe(1)
    expect(lc.allowNewTransactions).toBe(false)
    for (const m of ['reserve', 'begin', 'pending', 'drain', 'commit', 'release', 'read', 'exitProof', 'revision'] as const) {
      expect(typeof lc[m]).toBe('function')
    }
    expect(lc.revision()).toBe(0)
  })

  it('exposes the engine shape immediately and tracks mode changes', () => {
    let mode: 'local' | 'external' = 'local'
    const { legacyCutover } = createContentSyncHost({
      ...engineHost(), cutoverEngine: () => mode, gate: createLegacyHumanGate(() => home), workspaceDir: () => home, trash: async () => {},
    })
    expect(legacyCutover.engine).toBe('local')
    mode = 'external'
    expect(legacyCutover.engine).toBe('external')
  })

  it('passes W03 facts through the host seam and refuses a changed account', async () => {
    const txId = '3f6c1a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b'
    let account = 'A'
    const configPaths = () => ({ legacy: join(home, 'old.json'), targets: join(home, 'targets.json') })
    const { legacyCutover } = createContentSyncHost({
      ...engineHost(), accountId: () => account, gate: createLegacyHumanGate(() => home), workspaceDir: () => home,
      cutoverConfigPaths: configPaths, trash: async () => {},
    })
    const facts = { raw: { workspace: home, syncVault: null, localVault: null, lastVault: null }, workspaceSkipped: true, workspaceDetached: true, protectedRoots: [] }
    const collect = vi.mocked(readLegacyRetirementFacts)
    await expect(legacyCutover.retirementFacts!('../wrong', 'A')).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    await expect(legacyCutover.retirementFacts!(txId, {} as string)).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    collect.mockResolvedValueOnce(facts)
    await expect(legacyCutover.retirementFacts!(txId, 'A')).resolves.toEqual(facts)
    const input = collect.mock.calls[0][0]
    expect(input).toMatchObject({ txId, accountId: 'A' })
    expect(input.workspaceDir()).toBe(home)
    expect(input.configPaths()).toEqual(configPaths())

    collect.mockImplementationOnce(async () => { account = 'B'; return facts })
    await expect(legacyCutover.retirementFacts!(txId, 'A')).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    await expect(legacyCutover.retirementFacts!(txId, 'A')).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    expect(collect).toHaveBeenCalledTimes(2)
  })

  it('does not send an engine call if the mode switches during startup', async () => {
    let local = true
    const fetchFixture = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchFixture)
    const host = { ...engineHost('stopped'), ensureBackend: async () => { local = false } }
    await expect(tanguEngineCaller(host, () => local)({ method: 'POST', path: '/agent/sync/human-handover' }))
      .rejects.toThrow('legacy-cutover-engine-external')
    expect(fetchFixture).not.toHaveBeenCalled()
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
