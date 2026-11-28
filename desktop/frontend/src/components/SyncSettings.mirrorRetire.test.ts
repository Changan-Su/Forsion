// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { MirrorRetireView, VaultSyncGet } from '../sync/v2/types'
import { SettingsModal } from './SettingsModal'
import { SyncSettings } from './SyncSettings'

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
let data: VaultSyncGet
let host: HTMLDivElement
let root: Root
let authChanged: (() => void) | undefined
const writeLegacy = vi.fn()
const invoke = vi.fn(async (channel: string, ..._args: unknown[]): Promise<unknown> => {
  if (channel === 'vaultsync:get') return { ok: true, value: data }
  if (channel === 'vaultsync:run') return { ok: true }
  if (channel === 'vaultsync:recovery:list') return { ok: true, value: [] }
  throw new Error('Fixture channel not available')
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  vi.clearAllMocks()
  useVaultSyncRaw.setState({ v2: null })
  setLocaleGlobal('zh')
  data = snap()
  authChanged = undefined
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.amadeusSync = {
    get: vi.fn().mockResolvedValue({ enabled: false, state: 'idle', pending: 0 }),
    onStatus: () => () => {},
    setEnabled: writeLegacy,
  } as unknown as Window['amadeusSync']
  window.tangu = {
    backendStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    getConfig: vi.fn().mockResolvedValue({}),
    forsionLogin: vi.fn(),
    cloudInvoke: invoke,
    onAuthChanged: (listener: () => void) => {
      authChanged = listener
      return () => { authChanged = undefined }
    },
  } as unknown as Window['tangu']
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.amadeusSync
  delete window.tangu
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
const notice = () => host.querySelector<HTMLElement>('[data-ssync-mirror-retire]')
const cloudNotesRow = () => host.querySelector('.ssync-cloud-row')
const focusWindow = () => act(async () => { window.dispatchEvent(new Event('focus')) })

describe('D4 Forsion Cloud', () => {
  it('hides the legacy switch and slider explanation after retirement in full mode', async () => {
    data = snap(archived)
    await renderCloud()
    expect(invoke).toHaveBeenCalledWith('vaultsync:get', undefined)
    expect(legacySwitch()).toBeUndefined()
    expect(host.textContent).not.toContain(translate('settings.notes.cloudSyncHint'))
    expect(writeLegacy).not.toHaveBeenCalled()
  })

  it.each([
    ['still blocked', snap(blocked)],
    ['compatibility mode', snap(archived, 'compat')],
    ['older Extend without the ledger', snap()],
  ])('keeps the original control and explanation for %s', async (_case, fixture) => {
    data = fixture
    await renderCloud()
    expect(legacySwitch()).toBeDefined()
    expect(host.textContent).toContain(translate('settings.notes.cloudSyncHint'))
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

  it('waits for the retirement check before exposing the old setting', async () => {
    let finishRead!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishRead = () => resolve({ ok: false, error: 'failed' })
    }))
    await renderCloud()
    expect(legacySwitch()).toBeUndefined()
    await act(async () => finishRead())
    expect(legacySwitch()).toBeUndefined()
    expect(writeLegacy).not.toHaveBeenCalled()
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

  it('shows the known archive byte total in place in English', async () => {
    setLocaleGlobal('en')
    data = snap(archived)
    await renderSync()
    expect(cloudNotesRow()?.textContent).toContain('Cloud notes')
    expect(cloudNotesRow()?.nextElementSibling).toBe(notice())
    expect(notice()?.textContent).toContain('2048 B')
    expect(notice()?.textContent).toContain('without automatic cleanup')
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

  it('removes stale retry details if reading the ledger fails', async () => {
    data = snap(blocked)
    await renderSync()
    expect(notice()).not.toBeNull()
    invoke.mockResolvedValueOnce({ ok: false, error: 'failed' })
    await focusWindow()
    expect(notice()).toBeNull()
    expect(cloudNotesRow()?.textContent).toContain('云端笔记')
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

  it('drops the previous account’s notice when the next account has no ledger', async () => {
    data = snap(blocked)
    await renderSync()
    expect(notice()).not.toBeNull()
    data = snap()
    await act(async () => authChanged?.())
    expect(notice()).toBeNull()
  })
})
