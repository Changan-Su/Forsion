// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { LibrariesValue, MirrorRetireView, VaultSyncGet } from '../sync/v2/types'
import type { AmadeusSyncStatus } from '../types'
import { SettingsModal } from './SettingsModal'
import { SyncSettings } from './SyncSettings'
import { UnitSettings, UnitSwitcher, useUnitRemote } from './UnitSwitcher'
import { useApp } from '../stores/appStore'
import { usePageStore } from '@amadeus/store/pageStore'

vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})
vi.mock('../services/backendService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const isolated = Object.fromEntries(Object.entries(actual).map(([key, value]) =>
    [key, typeof value === 'function' ? vi.fn().mockRejectedValue(new Error('Backend disabled in fixture')) : value]))
  return { ...isolated, listModels: vi.fn().mockResolvedValue({ models: [], directProviders: [] }) }
})

const defaultVault = { id: 'cloud-notes', name: 'Notes', kind: 'default', devices: 0 } as const
const otherVault = { id: 'work', name: 'Work', kind: 'own', devices: 0 } as const
const snap = (mirrorRetire?: MirrorRetireView, mode: VaultSyncGet['mode'] = 'full'): VaultSyncGet => ({
  version: 2,
  mode,
  ...(mirrorRetire ? { mirrorRetire } : {}),
  cadence: { kind: 'manual' },
  device: { id: 'test-device', name: 'Test device' },
  bindings: [],
  localVaults: [],
  cloudVaults: [defaultVault, otherVault],
  serverCaps: { vaults: true, realMove: false },
  sealed: { agents: true, plugins: true },
  takeover: [],
  recoveryCount: 0,
})
const blocked = { phase: 'blocked', reason: 'unpushed', pending: 3 } as const
const archived = { phase: 'done', unconfirmedBytes: 2048 } as const
const legacyStatus = (overrides: Partial<AmadeusSyncStatus> = {}): AmadeusSyncStatus => ({
  enabled: false, state: 'idle', lastSyncAt: null, pending: 0, conflicts: 0, skipped: [], error: null, ...overrides,
})
let data: VaultSyncGet
let host: HTMLDivElement
let root: Root
const authListeners = new Set<() => void>()
const emitAuthChanged = () => authListeners.forEach((listener) => listener())
const writeLegacy = vi.fn()
const confirmDeletions = vi.fn().mockResolvedValue(legacyStatus())
const resolveHeld = vi.fn().mockResolvedValue(legacyStatus())
const invokeByChannel = async (channel: string, ..._args: unknown[]): Promise<unknown> => {
  if (channel === 'vaultsync:get') return { ok: true, value: data }
  if (channel === 'vaultsync:run') return { ok: true }
  if (channel === 'vaultsync:recovery:list') return { ok: true, value: [] }
  throw new Error('Fixture channel not available')
}
const invoke = vi.fn(invokeByChannel)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  vi.clearAllMocks()
  invoke.mockReset().mockImplementation(invokeByChannel)
  useVaultSyncRaw.setState({ v2: null, legacy: {} })
  setLocaleGlobal('zh')
  data = snap()
  authListeners.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.amadeusSync = {
    get: vi.fn().mockResolvedValue(legacyStatus()),
    onStatus: () => () => {},
    setEnabled: writeLegacy,
    confirmDeletions,
    resolveHeld,
  } as unknown as Window['amadeusSync']
  window.tangu = {
    backendStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    getConfig: vi.fn().mockResolvedValue({}),
    forsionLogin: vi.fn(),
    cloudInvoke: invoke,
    onAuthChanged: (listener: () => void) => {
      authListeners.add(listener)
      return () => { authListeners.delete(listener) }
    },
  } as unknown as Window['tangu']
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.amadeusSync
  delete window.tangu
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = (view: React.ReactElement) => act(async () => root.render(React.createElement(LocaleProvider, { children: view })))
const renderCloud = () => render(React.createElement(SettingsModal, {
  open: true, initialTab: 'forsion/f-sync',
  cfg: { backendUrl: 'http://localhost.invalid', token: '', modelId: '' },
  themeLang: 'lovable', themeSkin: 'cream', themeMode: 'light', themeModePref: 'light',
  themeSeed: '', glassOn: false, flatOn: false,
  onClose: vi.fn(), onConfigChange: vi.fn(), onThemeChange: vi.fn(), onGlassChange: vi.fn(),
  onFlatChange: vi.fn(), onSeedChange: vi.fn(), onReconnect: vi.fn(),
}))
const renderSync = () => render(React.createElement(SyncSettings, { legacy: React.createElement('div', { 'data-legacy': true }) }))
const legacySwitch = () => [...host.querySelectorAll('[role="switch"]')].find((row) => row.getAttribute('aria-label') === translate('settings.forsionCloud.noteSyncOn'))
const legacyCard = () => [...host.querySelectorAll('.settings-panel')].find((panel) =>
  panel.querySelector('.settings-panel-head strong')?.textContent === translate('settings.notes.cloudSyncLabel'))
const notice = () => host.querySelector<HTMLElement>('[data-ssync-mirror-retire]')
const cloudNotesRow = () => host.querySelector('.ssync-cloud-row')
const focusWindow = () => act(async () => { window.dispatchEvent(new Event('focus')) })
const button = (label: string) => [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)
const wasRun = () => invoke.mock.calls.some(([channel]) => channel === 'vaultsync:run')

describe('D4 Forsion Cloud', () => {
  it('hides the legacy switch and slider explanation after retirement in full mode', async () => {
    data = snap(archived)
    await renderCloud()
    expect(invoke).toHaveBeenCalledWith('vaultsync:get', undefined)
    expect(legacySwitch()).toBeUndefined()
    expect(host.textContent).not.toContain(translate('settings.notes.cloudSyncHint'))
    expect(writeLegacy).not.toHaveBeenCalled()
  })

  it('hides the whole retired mirror card when enabled is still true and there is no entry review', async () => {
    data = snap(archived)
    vi.mocked(window.amadeusSync!.get).mockResolvedValue(legacyStatus({ enabled: true, lastSyncAt: 1 }))
    await renderCloud()
    expect(legacyCard()).toBeUndefined()
    expect(host.querySelector('[data-setting-anchor="memory-sync"]')).not.toBeNull()
  })

  it.each([
    ['still blocked', snap(blocked)],
    ['compatibility mode', snap(archived, 'compat')],
    ['older Extend without the ledger', snap()],
  ])('keeps the original control, state and explanation for %s', async (_case, fixture) => {
    data = fixture
    vi.mocked(window.amadeusSync!.get).mockResolvedValue(legacyStatus({ enabled: true }))
    await renderCloud()
    expect(legacySwitch()).toBeDefined()
    expect(host.textContent).toContain(translate('settings.notes.cloudSyncHint'))
    expect(legacyCard()?.textContent).toContain(translate('settings.notes.cloudSyncState.idle'))
    expect(legacyCard()?.textContent).toContain(translate('settings.notes.cloudSyncNow'))
  })

  it('checks the ledger again after the synced status advances', async () => {
    data = snap(blocked)
    await renderCloud()
    expect(legacySwitch()).toBeDefined()
    data = snap(archived)
    await act(async () => useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], mirrorRetire: archived } }))
    expect(legacySwitch()).toBeUndefined()
    expect(host.textContent).not.toContain(translate('settings.notes.cloudSyncHint'))
  })

  it('keeps the old setting when Extend does not have the channel', async () => {
    invoke.mockRejectedValueOnce(new Error('not a Forsion Extend channel: vaultsync:get'))
    await renderCloud()
    expect(legacySwitch()).toBeDefined()
    expect(host.textContent).toContain(translate('settings.notes.cloudSyncHint'))
  })

  it('preserves the old row and offers a read retry on first failure', async () => {
    vi.mocked(window.amadeusSync!.get).mockResolvedValue(legacyStatus({ enabled: true }))
    let finishRead!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishRead = () => resolve({ ok: false, error: 'failed' })
    }))
    await renderCloud()
    expect(legacySwitch()).toBeDefined()
    await act(async () => finishRead())
    expect(legacySwitch()).toBeDefined()
    expect(button('立即同步')).toBeDefined()
    expect(host.textContent).toContain('暂时无法读取镜像退役状态')
    data = snap(archived)
    await act(async () => button('重试')?.click())
    expect(legacySwitch()).toBeUndefined()
    expect(button('重试')).toBeUndefined()
    expect(writeLegacy).not.toHaveBeenCalled()
  })

  it.each([
    { phase: blocked, show: true },
    { phase: archived, show: false },
  ])('keeps the last confirmed $phase.phase visibility when a refresh fails', async ({ phase, show }) => {
    data = snap(phase)
    await renderCloud()
    expect(!!legacySwitch()).toBe(show)
    invoke.mockResolvedValueOnce({ ok: false, error: 'failed' })
    await focusWindow()
    expect(!!legacySwitch()).toBe(show)
  })

  it('isolates the checked retirement state by account and restores it on returning', async () => {
    let accountId = 'account-a'
    window.tangu!.authStatus = vi.fn(async () => ({
      accountId, loggedIn: true, username: null, cloudUrl: '', tokenSource: null,
    }))
    data = snap(archived)
    await renderCloud()
    expect(legacySwitch()).toBeUndefined()
    invoke.mockImplementation((channel) => channel === 'vaultsync:get'
      ? Promise.resolve({ ok: false, error: 'failed' })
      : invokeByChannel(channel))

    accountId = 'account-b'
    await act(async () => emitAuthChanged())
    expect(legacySwitch()).toBeDefined()
    expect(button('重试')).toBeDefined()
    accountId = 'account-a'
    await act(async () => emitAuthChanged())
    expect(legacySwitch()).toBeUndefined()
  })

  it('keeps active entry deletion and conflict actions after the mirror is retired', async () => {
    data = snap(archived)
    const held = [{
      path: 'Notes/a.md', local: 'a.md', localHash: 'local', localSize: 1, localMtimeMs: 1,
      remoteHash: 'remote', remoteSeq: 1, remoteUpdatedAt: null, since: 1,
    }]
    const active = legacyStatus({ binding: '/vault/Notes', enabled: true, pendingDeletions: 19, ownPendingDeletions: 3, held })
    useVaultSyncRaw.setState({ legacy: {
      active,
      disabled: legacyStatus({ binding: '/vault/Work', ownPendingDeletions: 7, held }),
      mirror: legacyStatus({ enabled: true, ownPendingDeletions: 9, held }),
    } })
    await renderCloud()
    expect(legacySwitch()).toBeUndefined()
    expect(host.textContent).not.toContain(translate('settings.notes.cloudSyncHint'))
    expect(host.textContent).toContain('3 项批量删除')
    expect(host.querySelectorAll('.amx-held')).toHaveLength(1)
    const confirm = button(translate('settings.notes.cloudSyncConfirmDel'))
    expect(confirm?.disabled).toBe(false)
    await act(async () => confirm?.click())
    expect(confirmDeletions).toHaveBeenCalledOnce()
    await act(async () => button(translate('csd.held.review'))?.click())
    await act(async () => button(translate('csd.held.useLocal'))?.click())
    expect(resolveHeld).toHaveBeenCalledWith({ binding: '/vault/Notes', paths: ['Notes/a.md'], choice: 'local' })
  })

  it('shows only entry deletion confirmation in the retired card when only deletions are pending', async () => {
    data = snap(archived)
    vi.mocked(window.amadeusSync!.get).mockResolvedValue(legacyStatus({
      enabled: true, lastSyncAt: 1, error: 'Mirror error', skipped: [{ path: 'Notes/skipped.md', reason: 'TOO_LARGE' }],
      pendingDeletions: 9,
    }))
    useVaultSyncRaw.setState({ legacy: {
      entry: legacyStatus({ binding: '/vault/Notes', enabled: true, ownPendingDeletions: 3 }),
    } })
    await renderCloud()
    const card = legacyCard()
    expect(card).toBeDefined()
    expect(card?.querySelector('.settings-control-list')?.textContent).toBe(
      `${translate('settings.notes.cloudSyncPendingDel', { n: '3' })} ${translate('settings.notes.cloudSyncConfirmDel')}`,
    )
    expect(card?.querySelector('.settings-panel-head p')).toBeNull()
  })
})

describe('D5 Sync', () => {
  it('puts the known pending count right below Cloud notes, with the retry button', async () => {
    data = snap(blocked)
    await renderSync()
    expect(cloudNotesRow()?.textContent).toContain('云端笔记')
    expect(cloudNotesRow()?.nextElementSibling).toBe(notice())
    expect(notice()?.nextElementSibling?.textContent).toContain('Work')
    expect(notice()?.textContent).toContain('云端那一侧还有 3 个改动没传上去')
    expect(notice()?.querySelector('button')?.textContent).toContain('再同步一次')
    expect(invoke.mock.calls.some(([channel]) => channel === 'vaultsync:run')).toBe(false)
  })

  it('queues a global manual sync, then reads the asynchronous retirement result', async () => {
    data = snap(blocked)
    await renderSync()
    await act(async () => notice()?.querySelector('button')?.click())
    expect(invoke.mock.calls.filter(([channel]) => channel === 'vaultsync:run')).toEqual([['vaultsync:run', {}]])
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('pending')
    data = snap(archived)
    await act(async () => useVaultSyncRaw.setState({ v2: { mode: 'full', bindings: [], mirrorRetire: archived } }))
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('archived')
    expect(notice()?.querySelector('button')).toBeNull()
  })

  it('switches to the archive notice on focus after the asynchronous run has finished', async () => {
    data = snap(blocked)
    await renderSync()
    await act(async () => notice()?.querySelector('button')?.click())
    expect(wasRun()).toBe(true)
    await focusWindow()
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('pending')
    data = snap(archived)
    await focusWindow()
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('archived')
  })

  it('shows the known archive byte total in place in English', async () => {
    setLocaleGlobal('en')
    data = snap(archived)
    await renderSync()
    expect(cloudNotesRow()?.textContent).toContain('Cloud notes')
    expect(cloudNotesRow()?.nextElementSibling).toBe(notice())
    expect(notice()?.textContent).toContain('2 KB')
    expect(notice()?.textContent).toContain('without automatic cleanup')
    expect(notice()?.querySelector('button')).toBeNull()
  })

  it.each([
    ['zh', '仍在原镜像目录', '留在档案里'],
    ['en', 'stays in the original mirror folder', 'stays in the archive'],
  ] as const)('names the original mirror directory for cross-volume retirement in %s', async (lang, location, archive) => {
    setLocaleGlobal(lang)
    data = snap({ ...archived, dirRetiredInPlace: true })
    await renderSync()
    expect(notice()?.textContent).toContain(location)
    expect(notice()?.textContent).not.toContain(archive)
    expect(notice()?.querySelector('button')).toBeNull()
  })

  it('shows a known pending change during unseal without reporting an archive', async () => {
    setLocaleGlobal('en')
    data = snap({ phase: 'sealed', reason: 'unseal_unconfirmed', pending: 1 })
    await renderSync()
    expect(notice()?.textContent).toContain('1 change to upload')
    expect(notice()?.querySelector('button')?.textContent).toContain('Sync again')
  })

  it.each([
    ['older Extend', snap()],
    ['blocked with unknown count', snap({ phase: 'blocked', reason: 'ledger_unreadable' })],
    ['done with unknown bytes', snap({ phase: 'done' })],
    ['done with zero bytes', snap({ phase: 'done', unconfirmedBytes: 0 })],
    ['compatibility mode', snap(blocked, 'compat')],
    ['missing default cloud row', { ...snap(blocked), cloudVaults: [otherVault] }],
  ])('omits the new notice for %s', async (_case, fixture) => {
    data = fixture
    await renderSync()
    expect(notice()).toBeNull()
  })

  it('keeps the last confirmed snapshot on a same-account read failure', async () => {
    data = snap(blocked)
    await renderSync()
    expect(notice()).not.toBeNull()
    invoke.mockResolvedValueOnce({ ok: false, error: 'failed' })
    await focusWindow()
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('pending')
    expect(cloudNotesRow()?.textContent).toContain('云端笔记')
  })

  it.each([true, false])('uses the earlier successful read if the newer read fails (earlier completes first: %s)', async (earlierFirst) => {
    data = snap(blocked)
    let finishEarlier!: () => void
    let failLater!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishEarlier = () => resolve({ ok: true, value: data })
    }))
    await renderSync()
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      failLater = () => resolve({ ok: false, error: 'failed' })
    }))
    await focusWindow()
    if (earlierFirst) {
      await act(async () => finishEarlier())
      await act(async () => failLater())
    } else {
      await act(async () => failLater())
      expect(host.textContent).not.toContain(translate('ssync.loadFailed'))
      await act(async () => finishEarlier())
    }
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('pending')
    expect(host.textContent).not.toContain(translate('ssync.loadFailed'))
  })

  it('does not let a late pending reply replace a newer archive reply', async () => {
    data = snap(blocked)
    await renderSync()
    let finishOldRead!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishOldRead = () => resolve({ ok: true, value: snap(blocked) })
    }))
    await focusWindow()
    data = snap(archived)
    await focusWindow()
    await act(async () => finishOldRead())
    expect(notice()?.dataset.ssyncMirrorRetire).toBe('archived')
  })

  it('withdraws the old account’s retry while the next account snapshot is pending', async () => {
    data = snap(blocked)
    await renderSync()
    const oldRetry = notice()?.querySelector('button')
    expect(oldRetry).toBeDefined()
    let finishNewAccount!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishNewAccount = () => resolve({ ok: true, value: snap() })
    }))
    await act(async () => { emitAuthChanged(); oldRetry?.click() })
    expect(wasRun()).toBe(false)
    expect(notice()).toBeNull()
    await act(async () => finishNewAccount())
    expect(notice()).toBeNull()
  })

  it('ignores the previous account’s late reply after switching accounts', async () => {
    data = snap(blocked)
    await renderSync()
    let finishOldAccount!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishOldAccount = () => resolve({ ok: true, value: snap(blocked) })
    }))
    await focusWindow()
    data = snap()
    await act(async () => emitAuthChanged())
    await act(async () => finishOldAccount())
    expect(notice()).toBeNull()
  })
})

describe('Sync settings cloud library reads', () => {
  const libraryReply = (files: number): { ok: true; value: LibrariesValue } => ({
    ok: true,
    value: {
      list: { generatedAt: '', libraries: [{
        ...otherVault, vaultId: otherVault.id, prefix: 'Amadeus/', nameKey: 'work', files, bytes: 600, updatedAt: null, devices: [],
      }] },
      fetchedAt: 1,
      stale: false,
    },
  })
  const libraryReads = () => invoke.mock.calls.filter(([channel]) => channel === 'vaultsync:libraries')
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('rereads the shared list at 30 seconds and updates the visible file count', async () => {
    vi.useFakeTimers()
    let files = 4
    invoke.mockImplementation(async (channel) => channel === 'vaultsync:libraries' ? libraryReply(files) : invokeByChannel(channel))
    await renderSync()
    expect(libraryReads()).toEqual([['vaultsync:libraries', {}]])
    expect(cloudNotesRow()?.textContent).toContain(translate('ssync.cloudFiles', { n: 4 }))

    files = 5
    await tick(29_999)
    expect(libraryReads()).toHaveLength(1)
    await tick(1)
    expect(libraryReads()).toEqual([['vaultsync:libraries', {}], ['vaultsync:libraries', {}]])
    expect(cloudNotesRow()?.textContent).toContain(translate('ssync.cloudFiles', { n: 5 }))
  })

  it('stops when hidden or removed and resumes when visible', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const visibilityChanged = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    try {
      await renderSync()
      await tick(30_000)
      expect(libraryReads()).toHaveLength(2)

      hidden.mockReturnValue(true)
      await visibilityChanged()
      await tick(60_000)
      expect(libraryReads()).toHaveLength(2)

      hidden.mockReturnValue(false)
      await visibilityChanged()
      expect(libraryReads()).toHaveLength(3)
      await act(async () => root.render(null))
      await visibilityChanged()
      await tick(60_000)
      expect(libraryReads()).toHaveLength(3)
    } finally {
      hidden.mockRestore()
    }
  })

  it('forces a fresh library read on Sync now and ignores the older poll response', async () => {
    vi.useFakeTimers()
    data = { ...snap(), bindings: [{
      id: 'notes-binding', root: '/vault/Notes', name: 'Notes',
      target: { kind: 'penzor', vaultId: 'notes', vaultName: 'Notes', placement: 'own', prefix: 'Amadeus/' },
      role: 'primary', state: 'active', enabled: true, paused: false, scope: { mode: 'all' },
      status: { phase: 'idle', lastSyncAt: null, held: 0, failures: 0, pendingChanges: 0, deletesPending: 0 },
    }] }
    let finishPoll!: (reply: ReturnType<typeof libraryReply>) => void
    invoke.mockImplementation(async (channel, args) => {
      if (channel !== 'vaultsync:libraries') return invokeByChannel(channel, args)
      if (libraryReads().length === 1) return libraryReply(4)
      if ((args as { refresh?: boolean }).refresh) return libraryReply(6)
      return new Promise<ReturnType<typeof libraryReply>>((resolve) => { finishPoll = resolve })
    })
    await renderSync()
    await tick(30_000)
    expect(libraryReads()).toHaveLength(2)
    await act(async () => button(translate('ssync.syncNow'))!.click())
    expect(wasRun()).toBe(true)
    expect(libraryReads().at(-1)).toEqual(['vaultsync:libraries', { refresh: true }])
    expect(cloudNotesRow()?.textContent).toContain(translate('ssync.cloudFiles', { n: 6 }))

    await act(async () => finishPoll(libraryReply(5)))
    expect(cloudNotesRow()?.textContent).toContain(translate('ssync.cloudFiles', { n: 6 }))
  })
})

describe('Vault sync exclusion rules', () => {
  const withBinding = (capable: boolean): VaultSyncGet => ({
    ...snap(), ...(capable ? { scopeIgnorePaths: true } : {}),
    bindings: [{
      id: 'notes-binding', root: '/vault/Notes', name: 'Notes',
      target: { kind: 'penzor', vaultId: 'notes', vaultName: 'Notes', placement: 'own', prefix: 'Amadeus/' },
      role: 'primary', state: 'active', enabled: true, paused: false, scope: { mode: 'all', ignore: ['.obsidian'] },
      status: { phase: 'idle', lastSyncAt: null, held: 0, failures: 0, pendingChanges: 0, deletesPending: 0 },
    }],
  })

  it('edits relative paths on a whole-vault binding and saves them through setScope', async () => {
    data = withBinding(true)
    invoke.mockImplementation(async (channel, args) => {
      if (channel === 'vaultsync:setScope') {
        data = { ...data, bindings: data.bindings.map(binding => ({
          ...binding, scope: (args as { scope: typeof binding.scope }).scope,
        })) }
        return { ok: true }
      }
      return invokeByChannel(channel, args)
    })
    await renderSync()
    await act(async () => host.querySelector<HTMLButtonElement>('.ssync-scope-btn')!.click())
    const editor = host.querySelector<HTMLTextAreaElement>('.ssync-ignore textarea')!
    expect(editor.value).toBe('.obsidian')
    const enter = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, value)
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await enter('../outside')
    await act(async () => button(translate('ssync.scope.ignoreSave'))!.click())
    expect(editor.getAttribute('aria-invalid')).toBe('true')
    expect(invoke.mock.calls.some(([channel]) => channel === 'vaultsync:setScope')).toBe(false)
    await enter('.obsidian/\nPrivate/draft.md')
    await act(async () => button(translate('ssync.scope.ignoreSave'))!.click())
    expect(invoke).toHaveBeenCalledWith('vaultsync:setScope', {
      bindingId: 'notes-binding', scope: { mode: 'all', ignore: ['.obsidian', 'Private/draft.md'] },
    })
    expect(host.querySelector<HTMLTextAreaElement>('.ssync-ignore textarea')?.value).toBe('.obsidian\nPrivate/draft.md')
  })

  it('hides the rule editor when Extend does not support it', async () => {
    data = withBinding(false)
    await renderSync()
    await act(async () => host.querySelector<HTMLButtonElement>('.ssync-scope-btn')!.click())
    expect(host.querySelector('.ssync-ignore')).toBeNull()
  })
})

describe('⑥A Devices and Ribbon', () => {
  const units = () => render(React.createElement(React.Fragment, null,
    React.createElement(UnitSettings), React.createElement(UnitSwitcher, { expanded: true })))
  const title = () => [...host.querySelectorAll('[data-setting-anchor="units-switch"] .unitsw-title')]
    .map((el) => el.textContent)
  const pill = () => host.querySelector('.unitsw-pill .unitsw-name')?.textContent

  it('labels an online library as this computer and keeps it open when returning from a remote device', async () => {
    data = snap(archived)
    const before = usePageStore.getState()
    const online = { kind: 'online' as const, vaultId: 'work', libraryId: 'work', account: 'a'.repeat(64), prefix: 'Amadeus/', name: 'Work' }
    const switchVaultSide = vi.fn()
    const closeSettings = useApp.getState().closeSettings
    useApp.setState({ closeSettings: vi.fn() })
    try {
      usePageStore.setState({ vaultSide: 'cloud', onlineVault: online, switchVaultSide })
      await units()
      expect(title()).toEqual(['这台电脑', '通过地址连接…'])
      expect(host.textContent).toContain('Test device · 本机引擎')
      expect(host.textContent).toContain('在这台电脑和你的其他设备之间切换。')
      expect(pill()).toBe('这台电脑')
      await act(async () => useUnitRemote.getState().open({ key: 'remote', name: 'Test remote', url: 'http://example.invalid/' }))
      expect(pill()).toBe('Test remote')
      await act(async () => host.querySelector<HTMLButtonElement>('[data-setting-anchor="units-switch"] .unitsw-row')!.click())
      expect(useUnitRemote.getState().active).toBe(false)
      expect(pill()).toBe('这台电脑')
      expect(switchVaultSide).not.toHaveBeenCalled()
      expect(usePageStore.getState().onlineVault).toBe(online)
    } finally {
      await act(async () => { useUnitRemote.setState({ active: false, target: null }); usePageStore.setState(before); useApp.setState({ closeSettings }) })
    }
  })

  it.each([
    ['blocked', blocked, 'full'],
    ['compatibility', archived, 'compat'],
  ] as const)('keeps the cloud row and pill in %s', async (_name, phase, mode) => {
    data = snap(phase, mode)
    const before = usePageStore.getState()
    try {
      usePageStore.setState({ vaultSide: 'cloud', onlineVault: null })
      await units()
      expect(title()).toEqual(['本地', '云端', '通过地址连接…'])
      expect(host.textContent).toContain('本机引擎与本地智库')
      expect(pill()).toBe('云端')
    } finally {
      await act(async () => usePageStore.setState(before))
    }
  })
})
