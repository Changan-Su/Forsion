import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { ActiveVaultRead, AmadeusApi, OnlineVaultRef, VaultInfo } from '@amadeus-shared/ipc'

const test = vi.hoisted(() => ({
  kind: 'main',
  state: { vaultRoot: null as string | null },
  flush: vi.fn(async () => {}),
  toast: vi.fn(),
  localRestore: vi.fn(async () => {}),
  mount: vi.fn(async (_info: VaultInfo, _side: string, _ref: OnlineVaultRef) => {}),
  bridge: {
    restoreVault: vi.fn(async () => ({ root: 'cloud://v', pages: ['a.md'] })),
    activate: vi.fn(),
    listPages: vi.fn(async () => ['a.md']),
  },
}))
vi.mock('../windowKind', () => ({ windowKind: () => test.kind }))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ toast: test.toast }) } }))
vi.mock('./unified/lifecycle', () => ({ retireAllUnifiedScopes: vi.fn() }))
vi.mock('./store/pageStore', () => ({
  flushAllScopes: test.flush,
  resetAllScopeDocs: vi.fn(),
  invalidateVaultRestore: vi.fn(),
  usePageStore: { getState: () => ({ ...test.state, restoreVault: test.localRestore, mountVault: test.mount }) },
}))
vi.mock('../../../../web/src/amadeus/cloudBridge', () => ({ createCloudAmadeusBridge: () => test.bridge }))

const ref: OnlineVaultRef = { kind: 'online', account: 'a'.repeat(64), vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'Notes' }

async function setup({ relay = true, mode = 'full', saved = { ref: null, fallback: null } as ActiveVaultRead, unreadable = false } = {}) {
  const cfgGet = vi.fn(async () => {
    if (unreadable) throw new Error('amadeus-config-unreadable')
    return saved
  })
  const opened = vi.fn(async (_ref: OnlineVaultRef | null) => {})
  const set = vi.fn(async (_ref: OnlineVaultRef, _request?: string) => {})
  const migrate = vi.fn(async (): Promise<OnlineVaultRef | null> => null)
  const capable = vi.fn()
  const failed = vi.fn()
  let open: (payload: { ref: OnlineVaultRef; requestId: string }) => void = () => {}
  let changed: (payload: { ref: OnlineVaultRef | null }) => void = () => {}
  const local = {
    activeVaultGet: cfgGet,
    onlineOpened: opened,
    activeVaultSet: set,
    activeVaultMigrate: migrate,
    onlineCapable: capable,
    openOnlineResult: failed,
    onOpenOnline: (cb: typeof open) => { open = cb; return () => {} },
    onActiveVaultChanged: (cb: typeof changed) => { changed = cb; return () => {} },
    restoreVault: vi.fn(async () => ({ root: '/Notes', pages: [] })),
    listPages: vi.fn(async () => ['local.md']),
  } as unknown as AmadeusApi
  const invoke = vi.fn(async (channel: string) => channel === 'vaultsync:get' ? { ok: true, value: { mode, ...(mode === 'full' ? { onlineCapable: true } : {}) } } : ({
    status: 200, headers: {}, json: { libraries: [{ id: 'v', kind: 'own', vaultId: 'v', prefix: 'Amadeus/', name: 'Notes' }] }, accountGeneration: 'host.1',
  }))
  vi.stubGlobal('document', { body: { inert: false } })
  vi.stubGlobal('window', { amadeusLocal: local, tangu: relay ? { cloudInvoke: invoke, onCloudVaultEvent: () => () => {} } : {} })
  const runtime = await import('./desktopOnlineVault')
  return {
    ...runtime, cfgGet, opened, set, migrate, capable, failed, invoke, local,
    ask: (requestId?: string) => open({ ref, requestId: requestId ?? 'request1' }),
    change: (next: OnlineVaultRef | null) => changed({ ref: next }),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  test.kind = 'main'
  test.state.vaultRoot = '/Notes'
  test.bridge.restoreVault.mockResolvedValue({ root: 'cloud://v', pages: ['a.md'] })
})
afterEach(() => vi.unstubAllGlobals())

describe('desktop online vault lifecycle', () => {
  it('registers no online capability or migration without the relay', async () => {
    const rt = await setup({ relay: false })
    await rt.startDesktopOnlineVault()
    expect(rt.capable).not.toHaveBeenCalled()
    expect(rt.migrate).not.toHaveBeenCalled()
    expect(rt.opened).toHaveBeenCalledWith(null)
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('migrates on demand only when the full mode advertises online opening', async () => {
    const rt = await setup({ mode: 'compat' })
    await rt.startDesktopOnlineVault()
    expect(rt.capable).toHaveBeenCalledOnce()
    expect(rt.migrate).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
  })

  it('keeps a failed strict config read unknown and defers to the local restore path', async () => {
    const rt = await setup({ unreadable: true })
    await rt.startDesktopOnlineVault()
    expect(rt.migrate).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
    expect(rt.opened).toHaveBeenCalledWith(null)
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('falls back on account mismatch with no active vault write and no migration', async () => {
    const rt = await setup({ saved: { ref: null, fallback: { reason: 'account', name: 'Work' } } })
    await rt.startDesktopOnlineVault()
    expect(rt.opened).toHaveBeenCalledWith(null)
    expect(rt.migrate).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.localRestore).toHaveBeenCalledWith({ attachOnly: false })
    expect(test.toast).toHaveBeenCalledTimes(1)
  })

  it('prepares and flushes before rebinding, then waits for the host report before handing off', async () => {
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    const shell = window.amadeus
    let finishReport!: () => void
    const pendingReport = new Promise<void>((resolve) => { finishReport = resolve })
    rt.opened.mockImplementationOnce(() => pendingReport)
    rt.ask()
    await vi.waitFor(() => expect(rt.opened).toHaveBeenLastCalledWith(ref))
    expect(test.flush).toHaveBeenCalledWith(true)
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    finishReport()
    await vi.waitFor(() => expect(test.mount).toHaveBeenCalledWith({ root: 'cloud://v', pages: ['a.md'] }, 'cloud', ref))
    expect(rt.set).toHaveBeenCalledWith(ref, 'request1')
    expect(window.amadeus).toBe(shell)
    expect(await window.amadeus!.listPages()).toEqual(['a.md'])
    await rt.switchFromOnline((local) => local.restoreVault(true))
    expect(rt.opened).toHaveBeenLastCalledWith(null)
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('keeps the current bridge if the online tree cannot be loaded or if flushing the old vault fails', async () => {
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    test.bridge.restoreVault.mockRejectedValueOnce(new Error('offline'))
    rt.ask('offline')
    await vi.waitFor(() => expect(rt.failed).toHaveBeenCalledWith({ requestId: 'offline', ok: false, code: 'switch_failed' }))
    test.flush.mockRejectedValueOnce(new Error('save failed'))
    rt.ask('dirty')
    await vi.waitFor(() => expect(rt.failed).toHaveBeenCalledWith({ requestId: 'dirty', ok: false, code: 'switch_failed' }))
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('does not mount a stale satellite open when a newer broadcast arrives during the live tree read', async () => {
    test.kind = 'detached'
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    let finishTree!: (value: Awaited<ReturnType<typeof test.bridge.restoreVault>>) => void
    const pendingTree = new Promise<Awaited<ReturnType<typeof test.bridge.restoreVault>>>((resolve) => { finishTree = resolve })
    test.bridge.restoreVault.mockImplementationOnce(() => pendingTree)
    rt.change(ref)
    await vi.waitFor(() => expect(test.bridge.restoreVault).toHaveBeenCalledOnce())
    rt.change(null)
    finishTree({ root: 'cloud://v', pages: ['a.md'] })
    await rt.restoreDesktopOnlineAfterAccountChange() // Wait for both queued broadcasts to settle.
    expect(test.mount).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('opens a saved ref in a satellite and rebinds on change without writing or reporting main state', async () => {
    test.kind = 'detached'
    const rt = await setup({ saved: { ref, fallback: null } })
    await rt.startDesktopOnlineVault()
    expect(await window.amadeus!.listPages()).toEqual(['a.md'])
    expect(rt.capable).not.toHaveBeenCalled()
    expect(rt.opened).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
    rt.change(null)
    await vi.waitFor(async () => expect(await window.amadeus!.listPages()).toEqual(['local.md']))
  })
})
