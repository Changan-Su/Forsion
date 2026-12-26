import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { ActiveVaultRead, ActiveVaultSelection, AmadeusApi, OnlineVaultRef, VaultInfo } from '@amadeus-shared/ipc'
import type { CloudLibraryState } from '../../../../web/src/amadeus/cloudScope'

const test = vi.hoisted(() => ({
  kind: 'main',
  state: { vaultRoot: null as string | null, vaultLoading: false, onlineVaultOpening: undefined as Promise<void> | undefined },
  flush: vi.fn(async () => {}),
  toast: vi.fn(),
  localRestore: vi.fn(async () => {}),
  mount: vi.fn(async (_info: VaultInfo, _side: string, _ref: OnlineVaultRef) => {}),
  refresh: vi.fn(async () => {}),
  createBridge: vi.fn(),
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
  usePageStore: {
    getState: () => ({ ...test.state, restoreVault: test.localRestore, mountVault: test.mount, refreshStructure: test.refresh }),
    setState: (patch: Partial<typeof test.state>) => Object.assign(test.state, patch),
  },
}))
vi.mock('../../../../web/src/amadeus/cloudBridge', () => ({ createCloudAmadeusBridge: (config: unknown) => { test.createBridge(config); return test.bridge } }))

const ref: OnlineVaultRef = { kind: 'online', account: 'a'.repeat(64), vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'Notes' }
const ownLibrary = { id: ref.libraryId, kind: 'own', vaultId: ref.vaultId, prefix: ref.prefix, name: ref.name }

async function setup({
  relay = true, mode = 'full', saved = { ref: null, fallback: null } as ActiveVaultRead,
  unreadable = false, received = [] as string[], libraries = [ownLibrary],
} = {}) {
  const cfgGet = vi.fn(async () => {
    if (unreadable) throw new Error('amadeus-config-unreadable')
    return saved
  })
  const opened = vi.fn(async (_ref: OnlineVaultRef | null, _version?: number) => {})
  const set = vi.fn(async (_ref: OnlineVaultRef, _request?: string) => {})
  const migrate = vi.fn(async (): Promise<ActiveVaultSelection | null> => null)
  const capable = vi.fn()
  const failed = vi.fn()
  let open: (payload: { ref: OnlineVaultRef; requestId: string }) => void = () => {}
  let changed: (payload: { ref: OnlineVaultRef | null; legacyMirrorRoot?: string }) => void = () => {}
  let changeExts: (exts: string[]) => void = () => {}
  const pluginFileExtensions = vi.fn(async () => ['.mindmap.md'])
  const switchLegacyMirror = vi.fn(async () => ({ root: '/Mirror', pages: ['a.md'] }))
  const restoreLocal = vi.fn(async () => ({ root: '/Notes', pages: [] as string[] }))
  const local = {
    activeVaultGet: cfgGet,
    onlineOpened: opened,
    activeVaultSet: set,
    activeVaultMigrate: migrate,
    onlineCapable: capable,
    openOnlineResult: failed,
    onOpenOnline: (cb: typeof open) => { open = cb; return () => {} },
    onActiveVaultChanged: (cb: typeof changed) => { changed = cb; return () => {} },
    restoreVault: restoreLocal,
    listPages: vi.fn(async () => ['local.md']),
    listVaults: vi.fn(async () => []),
    listPlugins: vi.fn(async () => []),
    writeTextFile: vi.fn(async () => {}),
    vaultSyncActions: () => ({ download: true, create: true, unbind: true }),
    pluginFileExtensions,
    onPluginFileExtensionsChanged: (cb: typeof changeExts) => { changeExts = cb; return () => {} },
    switchLegacyMirror,
  } as unknown as AmadeusApi
  let currentMode = mode
  const invoke = vi.fn(async (channel: string, ...args: unknown[]): Promise<unknown> => {
    if (channel === 'vaultsync:get') return currentMode === 'unknown'
      ? { ok: false, error: 'unavailable' }
      : { ok: true, value: { mode: currentMode, ...(currentMode === 'full' ? { onlineCapable: true } : {}), ...(currentMode === 'retired' ? { mode: 'full', mirrorRetire: { phase: 'done' } } : {}) } }
    if (args[1] === '/amadeus/shared-with-me') {
      return { status: 200, headers: {}, json: { items: received.map((vaultId) => ({
        vaultId, shareId: 'received-note', path: 'a.md', title: 'Notes', role: 'viewer', ownerName: 'Test owner',
      })) }, accountGeneration: 'host.1' }
    }
    const client = (args[2] as { client?: unknown } | undefined)?.client
    // Extend main src/desktop/cloudVault/relay.ts: clientOf.
    if (client !== undefined && (typeof client !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(client) || /^desk-/i.test(client) || client.toLowerCase() === 'agent')) {
      return { status: 0, json: null, headers: {}, accountGeneration: 'host.1', error: 'bad_client' }
    }
    return { status: 200, headers: {}, json: { libraries }, accountGeneration: 'host.1' }
  })
  vi.stubGlobal('document', { body: { inert: false } })
  vi.stubGlobal('window', { amadeusLocal: local, tangu: relay ? { cloudInvoke: invoke, onCloudVaultEvent: () => () => {} } : {} })
  const runtime = await import('./desktopOnlineVault')
  // resetModules also resets the locale singleton after the global setup.
  const { setLocaleGlobal } = await import('../i18n')
  setLocaleGlobal('zh')
  return {
    ...runtime, cfgGet, opened, set, migrate, capable, failed, invoke, local, restoreLocal, switchLegacyMirror, pluginFileExtensions,
    setMode: (mode: string) => { currentMode = mode },
    extensionsChanged: (exts: string[]) => changeExts(exts),
    ask: (requestId?: string, target = ref) => open({ ref: target, requestId: requestId ?? 'request1' }),
    change: (next: OnlineVaultRef | null, legacyMirrorRoot?: string) => changed({ ref: next, legacyMirrorRoot }),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  test.kind = 'main'
  test.state.vaultRoot = '/Notes'
  test.state.vaultLoading = false
  test.state.onlineVaultOpening = undefined
  test.localRestore.mockReset().mockResolvedValue(undefined)
  test.bridge.restoreVault.mockReset().mockResolvedValue({ root: 'cloud://v', pages: ['a.md'] })
})
afterEach(() => vi.unstubAllGlobals())

describe('main window online startup', () => {
  it.each(['owned', 'shared'])('renders before the %s library list and tree, then starts plugins on the mounted bridge', async (kind) => {
    test.state.vaultRoot = null
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 }, received: [ref.vaultId] })
    const render = vi.fn()
    let list!: () => void
    let tree!: () => void
    rt.invoke.mockResolvedValueOnce({ ok: true, value: { mode: 'full' } }).mockImplementationOnce(() => new Promise(resolve => {
      list = () => resolve({ status: 200, headers: {}, json: { libraries: kind === 'owned' ? [ownLibrary] : [] }, accountGeneration: 'host.1' })
    }))
    test.bridge.restoreVault.mockImplementationOnce(() => new Promise(resolve => {
      tree = () => resolve({ root: 'cloud://v', pages: ['a.md'] })
    }))
    const starting = rt.startDesktopOnlineVault(render)
    await vi.waitFor(() => expect(rt.invoke).toHaveBeenCalledTimes(2))
    expect(render).toHaveBeenCalledOnce()
    expect(test.state).toMatchObject({ vaultLoading: true, vaultRoot: null })
    expect(test.state.onlineVaultOpening).toBeInstanceOf(Promise)
    expect(document.body.inert).toBe(false)
    expect(window.amadeus!.vaultSyncActions!().download).toBe(true)
    const plugin = window.amadeus!.listPlugins().then(() => window.amadeus!.listPages())
    const registry = window.amadeus!.listVaults!()
    expect(() => window.amadeus!.listPages()).toThrow('vault-scope-changed')
    expect(() => Object.getOwnPropertyDescriptor(window.amadeus, 'listPages')!.value()).toThrow('vault-scope-changed')
    expect(() => window.amadeus!.writeTextFile('Work.md', '')).toThrow('vault-scope-changed')
    expect(test.bridge.restoreVault).not.toHaveBeenCalled()
    list()
    await vi.waitFor(() => expect(test.bridge.restoreVault).toHaveBeenCalledOnce())
    expect(test.state.vaultLoading).toBe(true)
    expect(rt.restoreLocal).not.toHaveBeenCalled()
    expect(test.localRestore).not.toHaveBeenCalled()
    expect(rt.local.listVaults).not.toHaveBeenCalled()
    expect(rt.local.listPlugins).not.toHaveBeenCalled()
    expect(rt.local.listPages).not.toHaveBeenCalled()
    expect(rt.local.writeTextFile).not.toHaveBeenCalled()
    expect(rt.opened).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    tree()
    await starting
    await registry
    expect(rt.local.listVaults).toHaveBeenCalledOnce()
    await expect(plugin).resolves.toEqual(['a.md'])
    expect(rt.invoke.mock.calls.filter(([, , path]) => path === '/amadeus/libraries')).toHaveLength(1)
    expect(rt.invoke.mock.calls.filter(([, , path]) => path === '/amadeus/shared-with-me')).toHaveLength(kind === 'owned' ? 0 : 1)
    expect(test.bridge.restoreVault).toHaveBeenCalledOnce()
    expect(test.flush).toHaveBeenCalledExactlyOnceWith(true)
    expect(rt.restoreLocal).toHaveBeenCalledExactlyOnceWith(true)
    expect(rt.opened).toHaveBeenCalledExactlyOnceWith(ref, 3)
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).toHaveBeenCalledExactlyOnceWith({ root: 'cloud://v', pages: ['a.md'] }, 'cloud', ref)
    expect(rt.local.listPlugins).toHaveBeenCalledOnce()
    expect(test.mount).toHaveBeenCalledBefore(vi.mocked(rt.local.listPlugins))
    expect(test.state.vaultLoading).toBe(false)
    expect(test.state.onlineVaultOpening).toBeUndefined()
    expect(render).toHaveBeenCalledOnce()
  })

  it('drains earlier writes before changing the bridge without waiting for plugin discovery', async () => {
    test.state.vaultRoot = null
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 1 } })
    const { getBridgeShell } = await import('./bridgeShell')
    const shell = getBridgeShell(window)!
    let finish!: () => void
    const write = shell.runLocal(() => new Promise<void>(resolve => { finish = resolve }))
    const starting = rt.startDesktopOnlineVault()
    await vi.waitFor(() => expect(test.flush).toHaveBeenCalledOnce())
    expect(document.body.inert).toBe(false)
    const inventory = window.amadeus!.listPlugins()
    expect(() => shell.runLocal(() => rt.local.writeTextFile('Work.md', ''))).toThrow('vault-scope-changed')
    expect(rt.local.writeTextFile).not.toHaveBeenCalled()
    expect(rt.opened).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    finish()
    await Promise.all([starting, write, inventory])
    expect(rt.opened).toHaveBeenCalledExactlyOnceWith(ref, 1)
    expect(test.mount).toHaveBeenCalledBefore(vi.mocked(rt.local.listPlugins))
  })

  it('drops a queued explicit online selection superseded by another window', async () => {
    test.state.vaultRoot = null
    const next = { ...ref, libraryId: 'work', vaultId: 'work', name: 'Work' }
    const rt = await setup({
      saved: { ref, fallback: null, selectionVersion: 1 },
      libraries: [ownLibrary, { ...ownLibrary, id: next.libraryId, vaultId: next.vaultId }],
    })
    let finish!: () => void
    test.bridge.restoreVault.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ root: 'cloud://v', pages: [] })
    })).mockResolvedValueOnce({ root: 'cloud://work', pages: [] })
    const starting = rt.startDesktopOnlineVault()
    await vi.waitFor(() => expect(test.bridge.restoreVault).toHaveBeenCalledOnce())
    rt.ask('next', next)
    rt.change(null)
    finish()
    await starting
    expect(rt.set).not.toHaveBeenCalled()
    expect(rt.failed).toHaveBeenCalledExactlyOnceWith({ requestId: 'next', ok: false, code: 'switch_failed' })
    expect(test.bridge.restoreVault).toHaveBeenCalledOnce()
    expect(test.mount).not.toHaveBeenCalled()
    expect(test.localRestore).toHaveBeenCalledOnce()
  })

  it('rolls back a candidate superseded while confirming the online mount', async () => {
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    rt.opened.mockImplementationOnce(async () => { rt.change(null) })
    rt.ask()
    await vi.waitFor(() => expect(rt.failed).toHaveBeenCalledOnce())
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    expect(test.createBridge.mock.calls[0][0].signal.aborted).toBe(true)
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('keeps plugins waiting for a newer local selection and discards the old tree', async () => {
    test.state.vaultRoot = null
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 1 } })
    let tree!: () => void
    let attach!: () => void
    test.bridge.restoreVault.mockImplementationOnce(() => new Promise(resolve => {
      tree = () => resolve({ root: 'cloud://v', pages: ['a.md'] })
    }))
    test.localRestore.mockImplementationOnce(() => new Promise<void>(resolve => {
      attach = () => { test.state.vaultRoot = '/Work'; resolve() }
    }))
    const starting = rt.startDesktopOnlineVault()
    await vi.waitFor(() => expect(test.bridge.restoreVault).toHaveBeenCalledOnce())
    rt.change(null)
    tree()
    await vi.waitFor(() => expect(test.localRestore).toHaveBeenCalledOnce())
    expect(test.localRestore.mock.calls[0]).toContainEqual({ attachOnly: true })
    const plugin = window.amadeus!.listPlugins().then(() => window.amadeus!.listPages())
    expect(test.state.vaultLoading).toBe(true)
    expect(rt.local.listPlugins).not.toHaveBeenCalled()
    expect(rt.restoreLocal).not.toHaveBeenCalled()
    expect(() => window.amadeus!.listPages()).toThrow('vault-scope-changed')
    expect(() => window.amadeus!.writeTextFile('Work.md', '')).toThrow('vault-scope-changed')
    attach()
    await starting
    await expect(plugin).resolves.toEqual(['local.md'])
    expect(test.state.vaultRoot).toBe('/Work')
    expect(test.state.onlineVaultOpening).toBeUndefined()
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    expect(test.toast).not.toHaveBeenCalled()
  })

  it.each(['list', 'tree'])('keeps the selected vault and the existing local fallback message on %s failure', async (stage) => {
    test.state.vaultRoot = null
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    if (stage === 'list') rt.invoke.mockResolvedValueOnce({ ok: true, value: { mode: 'full' } }).mockResolvedValueOnce({ status: 503 })
    else test.bridge.restoreVault.mockRejectedValueOnce(new Error('offline'))
    test.localRestore.mockImplementationOnce(async () => { test.state.vaultRoot = '/Work' })
    const render = vi.fn()
    await rt.startDesktopOnlineVault(render)
    expect(render).toHaveBeenCalledOnce()
    expect(test.mount).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
    expect(rt.opened).toHaveBeenCalledExactlyOnceWith(null)
    expect(test.localRestore).toHaveBeenCalledOnce()
    expect(test.localRestore.mock.calls[0]).toContainEqual({ attachOnly: false })
    expect(test.toast).toHaveBeenCalledExactlyOnceWith('现在连不上蓬洲云，「Notes」打不开，先打开了这台的「Work」。')
    expect(test.state.onlineVaultOpening).toBeUndefined()
    expect(test.state.vaultLoading).toBe(false)
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('does not start a background open or fetch a tree without a saved or migrated vault', async () => {
    const rt = await setup()
    const render = vi.fn()
    await rt.startDesktopOnlineVault(render)
    expect(render).not.toHaveBeenCalled()
    expect(rt.invoke).toHaveBeenCalledExactlyOnceWith('vaultsync:get', undefined)
    expect(test.bridge.restoreVault).not.toHaveBeenCalled()
    expect(test.localRestore).not.toHaveBeenCalled()
    expect(test.state.onlineVaultOpening).toBeUndefined()
  })
})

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

  it('B19 prepares a shared reference only when the pinned relay confirms it', async () => {
    const shared = { ...ref, name: 'Work', libraryId: 'shared-notes', vaultId: 'shared-notes' }
    const root = 'cloud://shared-notes'
    const rt = await setup({ received: [shared.vaultId] })
    await rt.startDesktopOnlineVault()
    test.bridge.restoreVault.mockResolvedValueOnce({ root, pages: ['a.md'] })
    rt.ask('accepted', shared)
    await vi.waitFor(() => expect(test.mount).toHaveBeenCalledWith({ root, pages: ['a.md'] }, 'cloud', shared))
    const { useSharedVault } = await import('../stores/sharedVaultStore')
    expect(useSharedVault.getState().onlineReceived).toMatchObject({ ref: shared, items: [{ vaultId: shared.vaultId, path: 'a.md' }] })
    expect(rt.invoke).toHaveBeenCalledWith('cloudvault:fetch', 'GET', '/amadeus/shared-with-me',
      expect.objectContaining({ accountGeneration: 'host.1' }))
    rt.ask('denied', { ...shared, libraryId: 'another', vaultId: 'another' })
    await vi.waitFor(() => expect(rt.failed).toHaveBeenCalledWith({ requestId: 'denied', ok: false, code: 'switch_failed' }))
    expect(test.mount).toHaveBeenCalledOnce()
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

  it.each(['queued', 'flushing'] as const)('P1 G4 cancels a %s switch without calling its action', async (stage) => {
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    rt.ask()
    await rt.waitForDesktopOnlineMount(ref)
    test.flush.mockClear()
    let resume!: () => void
    const stalled = new Promise<void>((resolve) => { resume = resolve })
    const heldQueue = stage === 'queued'
      ? rt.switchFromOnline(async () => { await stalled; return null }, ref)
      : undefined
    if (stage === 'flushing') test.flush.mockReturnValueOnce(stalled)
    const controller = new AbortController()
    const action = vi.fn(async () => null)
    const switching = rt.switchFromOnline(action, ref, controller.signal)
    try {
      await vi.waitFor(() => expect(test.flush).toHaveBeenCalledOnce())
      expect(document.body.inert).toBe(true)
      controller.abort()
      if (heldQueue) {
        resume()
        await heldQueue
      }
      await expect(switching).resolves.toBeNull()
      expect(document.body.inert).toBe(false)
      expect(action).not.toHaveBeenCalled()
      expect(test.flush).toHaveBeenCalledOnce()
      expect(await window.amadeus!.listPages()).toEqual(['a.md'])
    } finally { resume() }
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

  it('names the online target when a satellite cannot follow a vault change', async () => {
    test.kind = 'detached'
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    test.bridge.restoreVault.mockRejectedValueOnce(new Error('open failed'))
    rt.change(ref)
    await vi.waitFor(() => expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能在线打开「Notes」，再试一次。'))
  })

  it('keeps the generic failure when returning to the local vault', async () => {
    test.kind = 'detached'
    const rt = await setup({ saved: { ref, fallback: null } })
    await rt.startDesktopOnlineVault()
    rt.restoreLocal.mockRejectedValueOnce(new Error('local restore failed'))
    rt.change(null)
    await vi.waitFor(() => expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能切换智库，请重试。'))
  })

  it('uses the localized default library name when its online open fails', async () => {
    const rt = await setup()
    rt.invoke
      .mockResolvedValueOnce({ ok: true, value: { mode: 'full', onlineCapable: true } })
      .mockResolvedValueOnce({ ok: true, value: { stale: false, list: { libraries: [{ id: 'default', kind: 'default', name: 'My Vault' }] } } })
      .mockResolvedValueOnce({ ok: false, error: 'switch_failed' })
    expect(await rt.openDefaultOnlineVault()).toBe(true)
    expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能在线打开「云端笔记」，再试一次。')
  })

  it('names the moved online target from the list already read for the open vault', async () => {
    const rt = await setup({
      saved: { ref, fallback: null, selectionVersion: 3 },
      libraries: [ownLibrary, { id: 'work', vaultId: 'work', kind: 'own', prefix: 'Amadeus/', name: 'Work' }],
    })
    await rt.startDesktopOnlineVault()
    rt.invoke.mockClear().mockResolvedValueOnce({ ok: false, error: 'switch_failed' })
    const [config] = test.createBridge.mock.lastCall!
    const { onLibraryState } = config as { onLibraryState: (state: CloudLibraryState) => void }
    onLibraryState({ kind: 'moved', from: ref, to: { libraryId: 'work', vaultId: 'work' }, prefix: 'Amadeus/', reopen: true })
    await vi.waitFor(() => expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能在线打开「Work」，再试一次。'))
    expect(rt.invoke).toHaveBeenCalledExactlyOnceWith('vaultsync:openOnline', { libraryId: 'work' })
  })

  it('shows the generic move failure without waiting for an unavailable library list', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    rt.invoke.mockClear().mockImplementation(async (channel) => {
      if (channel === 'vaultsync:libraries') return new Promise(() => {})
      return { ok: false, error: 'switch_failed' }
    })
    const [config] = test.createBridge.mock.lastCall!
    const { onLibraryState } = config as { onLibraryState: (state: CloudLibraryState) => void }
    onLibraryState({ kind: 'moved', from: ref, to: { libraryId: 'work', vaultId: 'work' }, prefix: 'Amadeus/', reopen: true })
    await vi.waitFor(() => expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能切换智库，请重试。'))
    expect(rt.invoke).toHaveBeenCalledExactlyOnceWith('vaultsync:openOnline', { libraryId: 'work' })
  })

  it('names the default destination when reopening after a deletion fails', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    rt.invoke
      .mockResolvedValueOnce({ ok: true, value: { stale: false, list: { libraries: [{ id: 'default', kind: 'default', name: 'My Vault' }] } } })
      .mockResolvedValueOnce({ ok: false, error: 'switch_failed' })
    const [config] = test.createBridge.mock.lastCall!
    const { onLibraryState } = config as { onLibraryState: (state: CloudLibraryState) => void }
    onLibraryState({ kind: 'deleted', vaultId: ref.vaultId, libraryId: ref.libraryId, purgeAt: null })
    await vi.waitFor(() => expect(test.toast).toHaveBeenCalledExactlyOnceWith('没能在线打开「云端笔记」，再试一次。'))
  })
})

describe('G4 review: desktop mount entry points', () => {
  it('opens the menu selection through the actual Extend client validator', async () => {
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    rt.ask()
    await vi.waitFor(() => expect(rt.set).toHaveBeenCalledWith(ref, 'request1'))
    expect(rt.invoke.mock.calls.find(([channel]) => channel === 'cloudvault:fetch')?.[3]).not.toHaveProperty('client')
  })

  it('restores a saved selection through the actual Extend client validator', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    expect(await window.amadeus!.listPages()).toEqual(['a.md'])
    expect(rt.opened).toHaveBeenCalledWith(ref, 3)
    expect(rt.set).not.toHaveBeenCalled()
  })

  it('discards a migrated startup mount after a newer local selection without a second set', async () => {
    const rt = await setup()
    rt.migrate.mockResolvedValueOnce({ ref, selectionVersion: 4 })
    let finish!: (value: { root: string; pages: string[] }) => void
    test.bridge.restoreVault.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const starting = rt.startDesktopOnlineVault()
    await vi.waitFor(() => expect(test.bridge.restoreVault).toHaveBeenCalledOnce())
    rt.change(null)
    finish({ root: 'cloud://v', pages: ['a.md'] })
    await starting
    expect(rt.set).not.toHaveBeenCalled()
    expect(test.mount).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('announces a successful migrated startup selection without writing the ref a second time', async () => {
    const rt = await setup()
    rt.migrate.mockResolvedValueOnce({ ref, selectionVersion: 4 })
    await rt.startDesktopOnlineVault()
    expect(rt.opened).toHaveBeenCalledWith(ref, 4)
    expect(rt.set).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['a.md'])
  })

  it.each(['compat', 'unknown'])('keeps the saved ref while startup mode is %s', async (mode) => {
    const rt = await setup({ mode, saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    expect(rt.invoke).toHaveBeenCalledWith('vaultsync:get', undefined)
    expect(test.bridge.restoreVault).not.toHaveBeenCalled()
    expect(rt.set).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it.each(['compat', 'unknown'])('ignores an online broadcast while current mode is %s', async (mode) => {
    test.kind = 'detached'
    const rt = await setup()
    await rt.startDesktopOnlineVault()
    rt.setMode(mode)
    rt.change(ref)
    await rt.restoreDesktopOnlineAfterAccountChange()
    expect(test.mount).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('attempts a strict flush on credential expiry without a window save acknowledgement', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    test.flush.mockClear()
    await rt.restoreDesktopOnlineAfterAccountChange()
    expect(test.flush).toHaveBeenCalledWith(true, { retainOnlineDb: true })
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('skips the extra flush only for the same vault acknowledged by this window', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    test.flush.mockClear()
    await rt.restoreDesktopOnlineAfterAccountChange({ saved: ref })
    expect(test.flush).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('switches the actual online bridge to an existing legacy mirror and rejects a retired one', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    rt.setMode('retired')
    expect(await rt.switchToLegacyMirror()).toBeNull()
    expect(rt.switchLegacyMirror).not.toHaveBeenCalled()
    expect(await window.amadeus!.listPages()).toEqual(['a.md'])
    rt.setMode('full')
    expect(await rt.switchToLegacyMirror()).toBe('/Mirror')
    expect(test.mount).toHaveBeenLastCalledWith({ root: '/Mirror', pages: ['a.md'] }, 'cloud')
    expect(await window.amadeus!.listPages()).toEqual(['local.md'])
  })

  it('follows a legacy mirror broadcast with the actual mirror side', async () => {
    test.kind = 'detached'
    const rt = await setup({ saved: { ref, fallback: null } })
    await rt.startDesktopOnlineVault()
    rt.restoreLocal.mockResolvedValueOnce({ root: '/Mirror', pages: ['Shared.md'] })
    rt.change(null, '/Mirror')
    await vi.waitFor(() => expect(test.mount).toHaveBeenLastCalledWith({ root: '/Mirror', pages: ['Shared.md'] }, 'cloud'))
    expect(rt.opened).not.toHaveBeenCalled()
  })

  it('feeds the host extension registry and its live updates into a mounted online bridge', async () => {
    const rt = await setup({ saved: { ref, fallback: null, selectionVersion: 3 } })
    await rt.startDesktopOnlineVault()
    const config = test.createBridge.mock.lastCall?.[0] as { pluginExts(): string[] }
    expect(config.pluginExts()).toEqual(['.mindmap.md'])
    rt.extensionsChanged(['.mindmap.md', '.draw.md'])
    expect(config.pluginExts()).toEqual(['.mindmap.md', '.draw.md'])
    await vi.waitFor(() => expect(test.refresh).toHaveBeenCalledOnce())
  })
})

it.each(['online', 'local'])('review 4 waits at View startup and rereads the %s selection after the seal releases', async (selection) => {
  test.kind = 'detached'
  const rt = await setup({ saved: { ref, fallback: null } })
  let unseal!: () => void
  rt.local.onlineLandingMounted = vi.fn().mockResolvedValueOnce({ state: 'waiting', id: 'seal' }).mockResolvedValue(undefined)
  rt.local.onlineLandingWait = vi.fn(() => new Promise<void>((resolve) => { unseal = resolve }))
  const starting = rt.startDesktopOnlineVault()
  await vi.waitFor(() => expect(rt.local.onlineLandingWait).toHaveBeenCalledExactlyOnceWith('seal'))
  expect(test.localRestore).not.toHaveBeenCalled()
  expect(test.mount).not.toHaveBeenCalled()
  if (selection === 'local') rt.cfgGet.mockResolvedValue({ ref: null, fallback: null })
  unseal()
  await starting
  expect(rt.cfgGet).toHaveBeenCalledTimes(2)
  if (selection === 'online') {
    expect(rt.local.onlineLandingMounted).toHaveBeenCalledTimes(2)
    expect(test.localRestore).not.toHaveBeenCalled()
    expect(test.mount).toHaveBeenCalledExactlyOnceWith({ root: 'cloud://v', pages: ['a.md'] }, 'cloud', ref)
  } else {
    expect(test.mount).not.toHaveBeenCalled()
    expect(test.localRestore).toHaveBeenCalledExactlyOnceWith({ attachOnly: true })
  }
})

it('review 1 a local View acknowledges only after its strict flush completes', async () => {
  test.kind = 'detached'
  const rt = await setup()
  let prepare!: Parameters<NonNullable<AmadeusApi['onOnlineLandingPrepare']>>[0]
  rt.local.onOnlineLandingPrepare = (cb) => { prepare = cb; return () => {} }
  rt.local.onlineLandingPrepared = vi.fn(async () => {})
  await rt.startDesktopOnlineVault()
  let saved!: () => void
  test.flush.mockImplementationOnce(() => new Promise<void>((resolve) => { saved = resolve }))
  prepare({ id: 'stop', kind: 'local', root: '/Notes' })
  expect(test.flush).toHaveBeenCalledExactlyOnceWith(true)
  expect(rt.local.onlineLandingPrepared).not.toHaveBeenCalled()
  saved()
  await vi.waitFor(() => expect(rt.local.onlineLandingPrepared).toHaveBeenCalledExactlyOnceWith('stop', true))
})
