// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { currentLocale, HostLocaleProvider, setLocaleGlobal, translate, translateFor } from '../i18n'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import type { AuthStatusInfo } from '../types'
import type { BindingView, DownloadError, LibraryInfo, VaultSyncGet } from '../sync/v2/types'
import { DOWNLOAD_BLOCK_GROUP, verifyOnlineLanding } from '../sync/v2/download'

const fake = vi.hoisted(() => ({
  amadeus: {
    vaultCreate: vi.fn(), vaultDefaultParent: vi.fn(), vaultEnsureDefaultParent: vi.fn(), vaultRollback: vi.fn(), listVaultsForMenu: vi.fn(),
    listVaults: vi.fn(), forgetVault: vi.fn(), moveSyncVaultPin: vi.fn(), vaultSyncActions: vi.fn(),
  },
  get: vi.fn(), resolveName: vi.fn(), downloadCheck: vi.fn(), download: vi.fn(), create: vi.fn(), apply: vi.fn(), unbind: vi.fn(), libraries: vi.fn(), openOnline: vi.fn(),
  openSettings: vi.fn(), refresh: vi.fn(), preview: vi.fn(), scroll: vi.fn(), switchVault: vi.fn(), openRoot: '/workspace/Notes',
  hold: vi.fn(), release: vi.fn(), waitForOnline: vi.fn(), account: 'account', mode: 'full', menu: vi.fn(), toast: vi.fn(), penzorOpen: vi.fn(), penzorSource: true, penzorElsewhere: false, openObject: vi.fn(),
  online: null as OnlineVaultRef | null,
}))
vi.mock('@amadeus/api', () => ({ amadeus: fake.amadeus }))
vi.mock('@amadeus/desktopOnlineVault', () => ({ holdDesktopLocalVaultForStop: fake.hold, waitForDesktopOnlineMount: fake.waitForOnline }))
vi.mock('@amadeus/store/pageStore', () => {
  const getState = () => ({ vaultRoot: fake.openRoot, switchLocalVault: fake.switchVault, onlineVault: fake.online })
  return { usePageStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) }
})
vi.mock('@amadeus/components/DialogOverlay', () => ({ DialogOverlay: 'div' }))
vi.mock('@amadeus/components/Dialogs', () => ({ useEscape: () => {} }))
vi.mock('../sync/VaultSyncPanel', () => ({ bytesText: (n: number) => n + ' B' }))
vi.mock('../sync/vaultSyncStore', () => ({ refreshVaultSync: fake.refresh, ensureVaultSyncSubscribed: () => {}, useVaultSync: () => ({}), feedsOf: () => [], useVaultSyncRaw: Object.assign((sel: (s: { v2: null }) => unknown) => sel({ v2: null }), { getState: () => ({ v2: null }) }) }))
vi.mock('../sync/v2/client', () => ({ vaultSync: fake, deviceName: async () => null }))
vi.mock('../sync/v2/openSyncSettings', () => ({ openSyncSettings: fake.openSettings, downloadPreviewFocus: vi.fn() }))
vi.mock('../sync/v2/mode', () => ({ modeFrom: () => ({ mode: fake.mode }), setSyncMode: () => {}, isFullSync: () => fake.mode === 'full',
  isLegacySync: () => fake.mode === 'legacy', isDesktopExtendOff: () => false, useSyncMode: (sel: (s: { mode: string }) => unknown) => sel({ mode: fake.mode }) }))
vi.mock('../stores/appStore', () => ({ useApp: (sel: (s: unknown) => unknown) => sel({ authInfo: { loggedIn: !!fake.account, accountId: fake.account } }) }))

vi.mock('@lcl/engine', () => ({
  OverlayAt: () => null, openObject: fake.openObject, spaceOpensElsewhere: () => fake.penzorElsewhere,
  useSpaceStore: { getState: () => ({ activeSpaceId: 'forsion-penzor', spaces: [{ id: 'forsion-penzor' }] }) },
}))
vi.mock('@amadeus/plugins/pluginStore', () => {
  const item = { id: 'penzor-places', open: fake.penzorOpen }
  return { usePluginStore: { getState: () => ({
    activeIds: ['forsion-extend'], plugins: [{ id: 'forsion-extend', locked: true }],
    listSources: fake.penzorSource ? [{ pluginId: 'forsion-extend', item }] : [],
  }) } }
})
vi.mock('./SettingsPage', () => ({
  SettingsPage: ({ schema }: { schema: import('./SettingsPage').HostSettingsGroup[] | { groups?: import('./SettingsPage').HostSettingsGroup[] } }) => {
    const groups = Array.isArray(schema) ? schema : schema.groups ?? []
    const blocks = groups.filter((g) => ['ssync-vaults', 'ssync-cloud', 'ssync-drive'].includes(g.id))
      .flatMap((g) => g.items ?? [])
      .map((item) => item.type === 'block' ? React.createElement(React.Fragment, { key: item.id }, item.node) : null)
    return React.createElement('div', null, groups.find((g) => g.id === 'ssync-cloud')?.desc, blocks)
  },
}))
vi.mock('../services/syncSetup', () => ({ PENZOR_SPACE_ID: 'forsion-penzor', openPenzorSync: vi.fn(), penzorSyncReady: () => false }))
vi.mock('./SettingsPrimitives', () => ({ SettingsSwitch: () => null }))
vi.mock('./SyncSettingsParts', () => ({ RecordsBlock: () => null, RecoveryList: () => null, MirrorRetireNotice: () => null, SummaryCard: ({ preview, onApply }: { preview: unknown; onApply: (choice: 'hold') => void }) => preview
  ? React.createElement('button', { 'data-test-apply': true, onClick: () => onApply('hold') }, 'Apply') : null }))
vi.mock('../sync/SyncRecordList', () => ({ SyncRecordsDialogHost: () => null }))
vi.mock('../sync/VaultSyncChip', () => ({ Mark: () => null, VaultSyncChip: () => null }))

vi.mock('./RightPanel', () => ({ ContextMenu: ({ menu }: { menu: unknown }) => { fake.menu(menu); return null } }))
vi.mock('@amadeus/components/askString', () => ({ askString: vi.fn() }))
vi.mock('@amadeus/unified/writeSafety', () => ({ emitAmadeusToast: fake.toast }))

import { registerMessages } from '../i18n'
import { DownloadVaultDialog } from './DownloadVaultDialog'
import { NewVaultDialog } from './NewVaultDialog'
import { OnlineVaultNotice } from './OnlineVaultNotice'
import { StopDownloadCard } from './StopDownloadCard'
import { SyncFocusCapability } from '../sync/v2/SyncFocusCapability'
import { useOnlineLanding } from '../sync/v2/onlineLandingSwitch'
import { SyncSettings } from './SyncSettings'
import { LocalVaultButton } from '../amadeusVaultMenu'
import type { CtxItem } from './RightPanel'
import { cloudOnlyRows } from '../sync/v2/vaultSurfaces'

registerMessages({
  'amdlg.cancel': { zh: '取消', en: 'Cancel' },
  'vaultMenu.create': { zh: '新建', en: 'Create' },
  'vaultMenu.newTitle': { zh: '新建智库', en: 'New vault' },
})

const cloud: LibraryInfo = {
  id: 'work-library', vaultId: 'work-library', kind: 'own', prefix: 'Amadeus/', name: 'Work', nameKey: 'work', files: 3, bytes: 600, updatedAt: null, devices: [],
}
const workRoot = '/workspace/Vaults/Work'
const binding: BindingView = {
  root: workRoot, name: 'Work', id: 'binding', target: { kind: 'penzor', vaultId: cloud.id, vaultName: 'Work', prefix: 'Amadeus/', placement: 'own' },
  state: 'active', paused: false, enabled: true, role: 'primary', scope: { mode: 'all' },
  status: { phase: 'idle', lastSyncAt: null, pendingChanges: 2, deletesPending: 0, failures: 0, held: 1 },
}
const ok = (value: unknown) => ({ ok: true, value })
const fail = (error: string, detail?: unknown) => ({ ok: false, error, detail })
const get = (bindings: BindingView[] = []): VaultSyncGet => ({
  version: 2, mode: 'full', bindings, localVaults: [], cadence: { kind: 'manual' }, cloudVaults: null,
  serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0,
})
const dir = (root: string, extra = {}) => ({ root, name: root.split('/').at(-1), display: root, exists: true, pinned: false, current: false, ...extra })
const libraries = (list = [cloud], stale = false) => ok({ list: { libraries: list, generatedAt: '' }, stale, fetchedAt: 1 })
const ready = (state: 'new' | 'empty' | 'nonempty' = 'new') => ok({ ok: true, root: workRoot, name: 'Work', kind: 'own', files: 3, bytes: 600, freeBytes: 2000, state })
const close = vi.fn()
const preview = vi.fn()
const review = vi.fn()
const stopped = vi.fn()
const created = vi.fn()
let root: Root

const mount = async (el: React.ReactNode) => { await act(async () => root.render(el)) }
const text = () => document.querySelector('form[data-vault-landing]')?.textContent ?? ''
const button = (key: string) => [...document.querySelectorAll('form button')].find((b): b is HTMLButtonElement => b.textContent === translate(key))
const click = async (key: string) => { await act(async () => button(key)!.click()) }
const enterName = async (value: string) => {
  const input = document.querySelector('form input[type=text], form input.dialog-input') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const downloadDialog = (name = 'Work') => React.createElement(DownloadVaultDialog, { library: { ...cloud, name }, onClose: close, onPreview: preview })
const stop = (blocked = false) => React.createElement(StopDownloadCard, { binding, blocked, onClose: close, onReview: review, onStopped: stopped })
const newDialog = () => React.createElement(NewVaultDialog, {
  option: { available: true, defaultChecked: true, expectedAccountId: 'account' }, onClose: close, onCreated: created,
  onDownload: (library) => root.render(React.createElement(DownloadVaultDialog, { library, onClose: close, onPreview: preview })),
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', { cloudInvoke: vi.fn(), onCloudVaultEvent: () => () => {}, pickDirectory: vi.fn(), openFloatingPanel: vi.fn(), authStatus: async () => ({ loggedIn: !!fake.account, accountId: fake.account }) })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  fake.openRoot = '/workspace/Notes'; fake.account = 'account'; fake.mode = 'full'
  fake.online = null
  useOnlineLanding.setState({ progress: null })
  fake.amadeus.vaultDefaultParent.mockResolvedValue({ path: '/workspace/Vaults', exists: true, freeBytes: 2000 })
  fake.amadeus.vaultEnsureDefaultParent.mockResolvedValue('/workspace/Vaults')
  fake.amadeus.vaultCreate.mockResolvedValue({ root: workRoot, created: true, registered: true, operationId: 'op' })
  fake.amadeus.vaultRollback.mockResolvedValue('removed')
  fake.amadeus.vaultSyncActions.mockReturnValue({ download: true, create: true, unbind: true })
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot)])
  fake.amadeus.listVaultsForMenu.mockImplementation(async () => ({ rows: await fake.amadeus.listVaults(), degraded: false }))
  fake.amadeus.forgetVault.mockResolvedValue(true)
  fake.amadeus.moveSyncVaultPin.mockResolvedValue('moved')
  fake.get.mockResolvedValue(ok(get()))
  fake.hold.mockResolvedValue(fake.release)
  fake.switchVault.mockResolvedValue(undefined)
  fake.penzorSource = true; fake.penzorElsewhere = false
  fake.openObject.mockResolvedValue({ ok: true })
  fake.resolveName.mockResolvedValue(ok({ candidates: [] }))
  fake.downloadCheck.mockResolvedValue(ready())
  fake.download.mockResolvedValue(ok({ ok: true, bindingId: 'new-binding' }))
  fake.libraries.mockResolvedValue(libraries())
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([
  ['zh', ['.settings'], [], '另有 1 个以点开头的文件不同步', false],
  ['en', ['.settings'], [], '1 more file starting with a dot won’t sync.', false],
  ['en', ['.settings', '.cache/state'], ['Note.md'], '2 more files starting with a dot won’t sync.', true],
] as const)('shows dot-path counts and independent verification failures in %s (%j)', async (locale, hidden, uncertain, copy, unverified) => {
  const ref: OnlineVaultRef = { kind: 'online', account: 'account', libraryId: cloud.id, vaultId: cloud.vaultId, prefix: cloud.prefix, name: cloud.name }
  fake.online = ref
  const result = await verifyOnlineLanding(
    { lastRound: { startedAt: 2, endedAt: 3, completed: true, failures: 0, skipped: 0, held: 0 } },
    { id: 'seal', sealedAt: 1, receipts: [], hidden: [...hidden], uncertain: [...uncertain] },
    async () => null,
  )
  useOnlineLanding.setState({ progress: { ref, id: 'binding', root: workRoot, checking: false, result } })
  const previous = currentLocale()
  setLocaleGlobal(locale)
  try {
    await mount(React.createElement(HostLocaleProvider, null, React.createElement(OnlineVaultNotice)))
    const status = document.querySelector('[data-online-landing-result]')
    expect(status?.querySelector('.amx-online-hidden')?.textContent).toBe(copy)
    expect(status?.textContent?.includes(translate('landing.downloadUnverified'))).toBe(unverified)
    for (const path of hidden) expect(status?.textContent).not.toContain(path)
  } finally {
    await act(async () => setLocaleGlobal(previous))
  }
})

const downloadErrors: Array<[DownloadError | string, string]> = [
  ...Object.entries(DOWNLOAD_BLOCK_GROUP).filter(([code]) => code !== 'already_local') as Array<[DownloadError, string]>,
  ...['compat_mode', 'channel_missing', 'extend_unavailable', 'stale', 'state_unreadable', 'account_changed'].map((code): [string, string] => [code, 'unavailable']),
]
it.each(downloadErrors)('download guard %s presents its reason and the location or settings action', async (code, group) => {
  fake.downloadCheck.mockResolvedValue(fail(code, { bytes: 600, freeBytes: 1 }))
  await mount(downloadDialog())
  expect(text()).toContain(translate('landing.err.' + code, { name: 'Work' }))
  expect(!!button('landing.change')).toBe(['space', 'nested', 'legacy_sync', 'location'].includes(group))
  expect(button('landing.settings')?.disabled ?? true).toBe(group !== 'legacy_sync')
  expect(button('landing.start')?.disabled ?? true).toBe(true)
  expect(fake.amadeus.vaultCreate).not.toHaveBeenCalled()
})
// 12-08:旧内容同步还管着落盘位置(Windows 上整个工作区规则开着时的默认位置)以前落到「没能完成操作。」
it('content_sync_active explains why and offers another location instead of the generic failure, in both languages', async () => {
  fake.downloadCheck.mockResolvedValue(fail("Error invoking remote method 'vaultsync:downloadCheck': Error: content_sync_active"))
  await mount(downloadDialog())
  expect(text()).not.toContain(translate('landing.err.failed'))
  expect(text()).toContain(translate('landing.err.content_sync_active'))
  expect(!!button('landing.change')).toBe(true)
  expect(button('landing.settings')).toBeUndefined()
  expect(translateFor('en', 'landing.err.content_sync_active')).toMatch(/^The older sync .*another location\.$/)
  expect(translateFor('zh', 'landing.err.content_sync_active')).toContain('换个位置')
})
it('shows the known local root and routes to its sync row without creating a duplicate', async () => {
  fake.downloadCheck.mockResolvedValue(fail('already_local', { root: '/other/Work' }))
  await mount(downloadDialog())
  expect(text()).toContain('/other/Work')
  await click('landing.syncExisting')
  expect(fake.openSettings).toHaveBeenCalledWith({ root: '/other/Work', intent: 'start' })
  expect(fake.amadeus.vaultCreate).not.toHaveBeenCalled()
})
it('hands the nonempty folder to the existing preview and omits unknown free space', async () => {
  fake.downloadCheck.mockResolvedValue(ok({ ...ready('nonempty').value as object, freeBytes: null }))
  const args = { root: workRoot, target: { kind: 'penzor', candidate: { kind: 'own', name: 'Work', vaultId: cloud.id } }, scope: { mode: 'all' } }
  fake.download.mockResolvedValue(ok({ ok: true, next: 'preview', preview: args }))
  await mount(downloadDialog())
  expect(text()).not.toContain('这台还剩')
  await click('landing.compare')
  expect(preview).toHaveBeenCalledWith(args, 'Work')
})
it('blocks invalid host names before checking a download', async () => {
  await mount(downloadDialog('Work:2026'))
  expect(text()).toContain(translate('landing.invalidHostName'))
  expect(button('landing.start')?.disabled).toBe(true)
  expect(fake.downloadCheck).not.toHaveBeenCalled()
})

it('blocks invalid host names before resolving or creating a new vault', async () => {
  await mount(newDialog())
  await enterName('W'.repeat(81))
  expect(text()).toContain(translate('landing.invalidHostName'))
  expect(button('vaultMenu.create')?.disabled).toBe(true)
  await click('vaultMenu.create')
  expect(fake.resolveName).not.toHaveBeenCalled()
  expect(fake.amadeus.vaultCreate).not.toHaveBeenCalled()
})
it('debounces Extend name resolution and resolves again when submitting', async () => {
  vi.useFakeTimers()
  fake.create.mockResolvedValue(ok({ ok: true, bindingId: 'b' }))
  await mount(newDialog())
  await enterName('W')
  await enterName('Work')
  await act(async () => vi.advanceTimersByTimeAsync(299))
  expect(fake.resolveName).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(fake.resolveName.mock.calls).toEqual([['Work']])
  await click('vaultMenu.create')
  expect(fake.resolveName.mock.calls).toEqual([['Work'], ['Work']])
  expect(fake.create).toHaveBeenCalledWith({ root: workRoot, expectedAccountId: 'account' })
})
it('uses the server name_exists library id all the way through download', async () => {
  fake.resolveName.mockResolvedValue(fail('channel_missing'))
  fake.create.mockResolvedValue(fail('name_exists', { libraryId: cloud.id }))
  await mount(newDialog())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.amadeus.vaultRollback).toHaveBeenCalledWith('op')
  await click('landing.downloadExisting')
  expect(fake.downloadCheck).toHaveBeenCalledWith(cloud.id, '/workspace/Vaults')
  await click('landing.start')
  expect(fake.download).toHaveBeenCalledWith(cloud.id, workRoot)
  expect(fake.switchVault).not.toHaveBeenCalled()
})
it.each(['offline', 'server_unsupported'])('opens the local vault when cloud creation returns %s', async (error) => {
  fake.create.mockResolvedValue(fail(error))
  await mount(newDialog())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.switchVault).toHaveBeenCalledWith(workRoot)
  expect(created).toHaveBeenCalledWith(expect.objectContaining({ root: workRoot, upload: 'failed', reason: error }), 'Work')
  expect(fake.amadeus.vaultRollback).not.toHaveBeenCalled()
})
it('shows the reserved name reason and keeps the dialog open', async () => {
  fake.create.mockResolvedValue(fail('reserved'))
  await mount(newDialog())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(text()).toContain(translate('landing.err.reserved'))
  expect(button('vaultMenu.create')?.disabled).toBe(true)
  expect(close).not.toHaveBeenCalled()
})
it('pending does not remove the local entry or complete stop', async () => {
  fake.get.mockResolvedValue(ok(get([binding])))
  fake.unbind.mockResolvedValue(fail('pending', { pending: 3, held: 1, failures: 0 }))
  await mount(stop())
  await click('landing.syncFirst')
  expect(fake.unbind).toHaveBeenCalledWith({ bindingId: binding.id, syncFirst: true, expectedTarget: { vaultId: cloud.id, prefix: cloud.prefix } })
  expect(fake.unbind.mock.lastCall?.[0]).not.toHaveProperty('expectedGeneration')
  expect(text()).toContain(translate('landing.pending', { n: 3, m: 1 }))
  expect(button('landing.keepSyncing')).toBeDefined()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
  expect(stopped).not.toHaveBeenCalled()
  await click('landing.seeWhich')
  expect(review).toHaveBeenCalledOnce()
})
it('local_pending shows terminal copy without a file count or retry', async () => {
  fake.get.mockResolvedValue(ok(get([binding])))
  fake.unbind.mockResolvedValue(fail('local_pending', { pending: 17 }))
  await mount(stop())
  await click('landing.syncFirst')
  expect(text()).toContain(translate('landing.localPending', { name: 'Work' }))
  expect(text()).not.toContain('17')
  expect(button('landing.ok')).toBeDefined()
  expect(button('landing.stopNow')).toBeUndefined()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
})
it.each(['takeover_in_progress', 'move_in_progress', 'binding_not_running', 'binding_not_found', 'unbinding_in_progress'])('shows the stop explanation for %s', async (code) => {
  fake.get.mockResolvedValue(ok(get([binding])))
  fake.unbind.mockResolvedValue(fail(code))
  await mount(stop())
  await click('landing.syncFirst')
  expect(text()).toContain(translate('landing.err.' + code))
  expect(!!button('landing.stopNow')).toBe(code === 'binding_not_running')
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
})
it.each(['local-vault-unavailable', 'legacy-remotesync-not-paused'])('blocks %s before calling unbind', async (code) => {
  fake.get.mockResolvedValue(ok(get([binding])))
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { pinned: true })])
  fake.amadeus.moveSyncVaultPin.mockResolvedValue(code)
  await mount(stop())
  await click('landing.stopNow')
  expect(text()).toContain(translate('landing.err.' + code))
  expect(fake.unbind).not.toHaveBeenCalled()
})
it('only switches, moves the pin and forgets after a successful unbind', async () => {
  fake.openRoot = workRoot
  const other = '/workspace/Notes'
  const before = [dir(workRoot, { pinned: true, current: true }), dir(other)]
  fake.amadeus.listVaults.mockResolvedValueOnce(before).mockResolvedValueOnce(before)
  fake.amadeus.listVaults.mockResolvedValueOnce([dir(workRoot, { pinned: true }), dir(other, { current: true })])
  fake.switchVault.mockImplementation(async () => { fake.openRoot = other })
  fake.get.mockResolvedValueOnce(ok(get([binding]))).mockResolvedValueOnce(ok(get()))
  fake.unbind.mockResolvedValue(ok({ root: workRoot }))
  await mount(stop())
  await click('landing.stopNow')
  expect(fake.amadeus.moveSyncVaultPin.mock.calls).toEqual([[workRoot, { checkOnly: true, nextRoot: other }], [workRoot]])
  expect(fake.unbind).toHaveBeenCalledWith({ bindingId: binding.id, expectedTarget: { vaultId: cloud.id, prefix: cloud.prefix } })
  expect(fake.amadeus.forgetVault).toHaveBeenCalledWith(workRoot)
  expect(fake.unbind.mock.invocationCallOrder[0]).toBeLessThan(fake.switchVault.mock.invocationCallOrder[0]!)
  expect(fake.switchVault.mock.invocationCallOrder[0]).toBeLessThan(fake.amadeus.moveSyncVaultPin.mock.invocationCallOrder[1]!)
  expect(fake.amadeus.moveSyncVaultPin.mock.invocationCallOrder[1]).toBeLessThan(fake.amadeus.forgetVault.mock.invocationCallOrder[0]!)
})
it('asks again when unsynced changes appear after opening the stop card', async () => {
  const clean = { ...binding, status: { ...binding.status, held: 0, pendingChanges: 0 } }
  fake.get.mockResolvedValue(ok(get([binding])))
  await mount(React.createElement(StopDownloadCard, { binding: clean, onClose: close, onReview: review, onStopped: stopped }))
  await click('landing.stopConfirm')
  expect(fake.unbind).not.toHaveBeenCalled()
  expect(button('landing.syncFirst')).toBeDefined()
  expect(button('landing.stopNow')).toBeDefined()
})

it('never offers to stop the active vault without a local fallback', async () => {
  await mount(stop(true))
  expect(text()).toContain(translate('landing.err.local-vault-unavailable'))
  expect(button('landing.stopNow')).toBeUndefined()
  expect(fake.unbind).not.toHaveBeenCalled()
})
it('groups by explicit library id without collapsing legacy siblings or comparing names', () => {
  const legacy = { ...cloud, id: 'default:Amadeus/Work/', vaultId: 'default', prefix: 'Amadeus/Work/', kind: 'legacy' as const }
  const sibling = { ...legacy, id: 'default:Amadeus/Notes/', prefix: 'Amadeus/Notes/', name: 'Notes' }
  const existing = { ...get([{ ...binding, target: { kind: 'penzor' as const, vaultId: 'default', vaultName: null, placement: 'legacy-entry' as const, prefix: legacy.prefix } }]), localVaults: [{ root: '/other/Work', name: 'Work', libraryId: cloud.id }] }
  expect(cloudOnlyRows(existing, [cloud, legacy, sibling]).map((r) => r.id)).toEqual([sibling.id])
  expect(cloudOnlyRows({ ...existing, localVaults: [{ root: '/other/Work', name: 'Work' }] }, [cloud]).map((r) => r.id)).toEqual([cloud.id])
})
it('publishes SyncFocus only while a usable cloud-only row and download bridge exist', async () => {
  const global = globalThis as typeof globalThis & { __forsionSyncFocus?: number }
  fake.get.mockResolvedValue(ok(get([binding])))
  await mount(React.createElement(SyncFocusCapability))
  expect(global.__forsionSyncFocus).toBeUndefined()
  fake.get.mockResolvedValue(ok(get()))
  fake.libraries.mockResolvedValue(libraries([cloud], true))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(global.__forsionSyncFocus).toBeUndefined()
  fake.libraries.mockResolvedValue(libraries())
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(global.__forsionSyncFocus).toBe(1)
  fake.mode = 'legacy'
  await mount(React.createElement(SyncFocusCapability))
  expect(global.__forsionSyncFocus).toBeUndefined()
})

it('lands on the exact cloud library id and consumes a download focus only once', async () => {
  const other = { ...cloud, id: 'other', vaultId: 'other', name: 'Reading' }
  fake.libraries.mockResolvedValue(libraries([other, cloud]))
  const focus = { libraryId: cloud.id, intent: 'download' as const }
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(fake.scroll)
  try {
    await mount(React.createElement(SyncSettings, { focus, legacy: null }))
    expect(fake.downloadCheck.mock.calls).toEqual([[cloud.id, '/workspace/Vaults']])
    expect(scroll.mock.contexts.some((el) => (el as HTMLElement).dataset.ssyncLibrary === cloud.id)).toBe(true)
    await click('amdlg.cancel')
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(fake.downloadCheck).toHaveBeenCalledOnce()
    expect(document.querySelector('form[data-vault-landing]')).toBeNull()
  } finally { scroll.mockRestore() }
})

it('leaves the settings dialog closed for an absent id', async () => {
  await mount(React.createElement(SyncSettings, { focus: { libraryId: 'missing', intent: 'download' }, legacy: null }))
  expect(document.querySelector('[data-ssync-library="work-library"]')).not.toBeNull()
  expect(document.querySelector('form[data-vault-landing]')).toBeNull()
  expect(fake.downloadCheck).not.toHaveBeenCalled()
})

it.each([
  { locale: 'zh' as const, bindings: [], message: '这个智库的文件夹与另一个正在同步的文件夹有重叠，原来的网盘同步已暂停。' },
  { locale: 'en' as const, bindings: [{ ...binding, status: { ...binding.status, held: 0 } }], message: 'This vault folder overlaps another folder that is already syncing. Your earlier drive sync is paused.' },
])('shows the root_nested hold and opens the old settings in $locale', async ({ locale, bindings, message }) => {
  const previous = currentLocale()
  setLocaleGlobal(locale)
  try {
    fake.get.mockResolvedValue(ok({ ...get(bindings), takeover: [{ root: workRoot, source: 'remotesync', phase: 'detected', reason: 'root_nested' }] }))
    await mount(React.createElement(HostLocaleProvider, {
      children: React.createElement(SyncSettings, { legacy: React.createElement('div', { 'data-test-old-drive': '' }) }),
    }))
    const row = document.querySelector(`[data-ssync-root="${workRoot}"]`)
    const note = row?.querySelector('[data-ssync-dhold="root_nested"]')
    expect(row?.getAttribute('data-state')).toBe(bindings.length ? binding.state : 'none')
    expect(note?.textContent).toContain(message)
    const open = note?.querySelector<HTMLButtonElement>('[data-ssync-open-old]')
    expect(open?.textContent).toBe(translate('ssync.dhold.openOld'))
    expect(document.querySelector('[data-test-old-drive]')).toBeNull()
    await act(async () => open!.click())
    expect(document.querySelector('.ssync-drive [data-test-old-drive]')).not.toBeNull()
  } finally {
    await act(async () => setLocaleGlobal(previous))
  }
})

it('shows the nested hold alongside the cloud-deleted reason and its recovery actions', async () => {
  const current: BindingView = { ...binding, status: { ...binding.status, held: 0, phase: 'paused', reason: 'cloud_deleted' } }
  const takeover = [{ root: workRoot, source: 'remotesync', phase: 'detected', reason: 'root_nested' }]
  fake.get.mockResolvedValue(ok({ ...get([current]), takeover }))
  await mount(React.createElement(SyncSettings, { legacy: React.createElement('div') }))
  const row = document.querySelector(`[data-ssync-root="${workRoot}"]`)
  expect(row?.querySelector('[data-ssync-dhold="root_nested"] [data-ssync-open-old]')).not.toBeNull()
  const reason = row?.querySelector('[data-ssync-reason="cloud_deleted"]')
  expect(reason?.textContent).toContain(translate('ssync.reason.cloud_deleted.plain'))
  for (const action of ['open-penzor', 'retry-deleted', 'reupload']) {
    expect(reason?.querySelector(`button[data-ssync-${action}]`)).toBeInstanceOf(HTMLButtonElement)
  }
})

it.each([true, false])('deduplicates an occupied directory reason only when the holder matches (%s)', async (sameHolder) => {
  const oldHolder = { bindingId: 'reading', name: 'Reading' }
  const currentHolder = sameHolder ? oldHolder : { bindingId: 'archive', name: 'Archive' }
  const current: BindingView = { ...binding, status: { ...binding.status, held: 0, reason: 'remote_dir_in_use', inUseBy: currentHolder } }
  const takeover = [{ root: workRoot, source: 'remotesync', phase: 'detected', reason: 'remote_dir_in_use', inUseBy: oldHolder }]
  fake.get.mockResolvedValue(ok({ ...get([current]), takeover }))
  await mount(React.createElement(SyncSettings, { legacy: React.createElement('div') }))
  expect(document.querySelector('[data-ssync-dhold="remote_dir_in_use"]')).not.toBeNull()
  expect(document.querySelectorAll('[data-ssync-reason="remote_dir_in_use"]')).toHaveLength(sameHolder ? 0 : 1)
})

const opening = { x: 10, y: 20 }
const latestMenu = (): CtxItem[] => fake.menu.mock.lastCall?.[0].items ?? []
const openVaultMenu = async (online?: OnlineVaultRef) => {
  await mount(React.createElement(LocalVaultButton, { vaultRoot: online ? 'cloud://work-library' : '/workspace/Notes', online }))
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click())
}
it('splits a proven same-name local row and lets an online-only row open its download from the context menu', async () => {
  const match = { ...cloud, name: 'Reading', id: 'reading-library', vaultId: 'reading-library' }
  const local = '/workspace/Reading'
  fake.amadeus.listVaults.mockResolvedValue([dir('/workspace/Notes'), dir(local)])
  fake.get.mockResolvedValue(ok({ ...get(), localVaults: [{ root: local, name: 'Reading', libraryId: match.id }] }))
  fake.libraries.mockResolvedValue(libraries([cloud, match]))
  await openVaultMenu()
  const reading = latestMenu().find((i) => i.label === 'Reading')!
  expect(reading.detail).toBe(translate('landing.sameName'))
  expect(reading.title).toBe(local)
  reading.run()
  expect(fake.switchVault).toHaveBeenCalledWith(local)
  reading.action?.run()
  expect(fake.openSettings).toHaveBeenCalledWith({ root: local, intent: 'start' })
  const work = latestMenu().find((i) => i.label === 'Work')!
  expect(work.dimmed).toBe(true)
  expect(work.disabled).toBe(false)
  work.run()
  expect(fake.openOnline).not.toHaveBeenCalled()
  expect(fake.toast).not.toHaveBeenCalled()
  await act(async () => work.onSecondary?.(opening))
  expect(latestMenu().map((i) => i.label)).toEqual([translate('landing.download'), translate('landing.viewCloud')])
  await act(async () => latestMenu()[1]!.run())
  expect(fake.openObject).toHaveBeenCalledWith({ type: 'space', id: 'forsion-penzor' }, 'here', expect.anything())
  expect(fake.penzorOpen).toHaveBeenCalledWith({ key: 'lib:' + cloud.id, title: 'Work' }, { newTab: false })
  await act(async () => latestMenu()[0]!.run())
  expect(fake.downloadCheck).toHaveBeenCalledWith(cloud.id, '/workspace/Vaults')
})
it('opens a fresh cloud row when capable and returns to a local row through the same footer', async () => {
  fake.get.mockResolvedValue(ok({ ...get(), onlineCapable: true }))
  fake.amadeus.listVaults.mockResolvedValue([dir('/workspace/Notes')])
  fake.openOnline.mockResolvedValue(ok(undefined))
  await openVaultMenu()
  const work = latestMenu().find((row) => row.label === cloud.name)!
  expect(work).toMatchObject({ checked: false, dimmed: false, disabled: false })
  await act(async () => work.run())
  expect(fake.openOnline).toHaveBeenCalledWith(cloud.id)
  await openVaultMenu({ kind: 'online', account: 'a'.repeat(64), libraryId: cloud.id, vaultId: cloud.vaultId, prefix: cloud.prefix, name: cloud.name })
  expect(document.querySelector('.amx-online-status')?.textContent).toBe(translate('landing.onlineSaved'))
  expect(latestMenu().find((row) => row.label === cloud.name)?.checked).toBe(true)
  latestMenu().find((row) => row.label === 'Notes')?.run()
  expect(fake.switchVault).toHaveBeenCalledWith('/workspace/Notes')
})

it.each([
  ['account_changed', 'landing.toastOpenAccountChanged'],
  ['switch_timeout', 'landing.toastSwitchTimeout'],
])('reports an online opening failure for %s using the existing toast', async (code, key) => {
  fake.get.mockResolvedValue(ok({ ...get(), onlineCapable: true }))
  fake.amadeus.listVaults.mockResolvedValue([dir('/workspace/Notes')])
  fake.openOnline.mockResolvedValue(fail(code))
  await openVaultMenu()
  await act(async () => latestMenu().find((row) => row.label === cloud.name)?.run())
  expect(fake.toast).toHaveBeenCalledWith(expect.objectContaining({ text: translate(key, { name: cloud.name }) }))
})

it('draws an offline cached menu without active cloud operations, and shows a separate unreadable state', async () => {
  fake.libraries.mockResolvedValue(libraries([cloud], true))
  await openVaultMenu()
  const work = latestMenu().find((i) => i.label === 'Work' && i.checked === undefined)!
  expect(work.disabled).toBe(true)
  expect(work.onSecondary).toBeUndefined()
  expect(latestMenu().some((i) => i.kind === 'note' && i.label === translate('landing.err.offline'))).toBe(true)
  fake.libraries.mockResolvedValue(fail('libraries_cache_unreadable'))
  await openVaultMenu()
  expect(latestMenu().some((i) => i.label === translate('landing.cloudUnreadable'))).toBe(true)
})
it('leaves the cloud group and its write actions out when the installed channel is missing', async () => {
  fake.libraries.mockResolvedValue(fail('channel_missing'))
  await openVaultMenu()
  expect(latestMenu().some((i) => i.kind === 'head')).toBe(false)
})

it.each(['missing source', 'space in another window'])('keeps the cloud-page action disabled with %s', async (cause) => {
  fake.penzorSource = cause !== 'missing source'
  fake.penzorElsewhere = cause === 'space in another window'
  await openVaultMenu()
  await act(async () => latestMenu().find((item) => item.label === 'Work' && item.checked === undefined)?.onSecondary?.(opening))
  expect(latestMenu().find((item) => item.label === translate('landing.viewCloud'))?.disabled).toBe(true)
  expect(fake.penzorOpen).not.toHaveBeenCalled()
})
it('disables download for the default cloud vault while keeping its cloud page available', async () => {
  fake.libraries.mockResolvedValue(libraries([{ ...cloud, kind: 'default', name: 'My Vault' }]))
  await openVaultMenu()
  const defaultRow = latestMenu().find((item) => item.label === translate('amadeus.default.cloudNotes'))!
  await act(async () => defaultRow.onSecondary?.(opening))
  expect(latestMenu()[0]).toMatchObject({ disabled: true, detail: translate('landing.err.default_unsupported') })
  expect(latestMenu()[1]?.disabled).toBe(false)
})

it('adds the stop action for a cloud binding and the upload action for a local-only row', async () => {
  const other = '/workspace/Notes'
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot), dir(other, { current: true })])
  fake.get.mockResolvedValue(ok(get([binding])))
  await openVaultMenu()
  const rows = latestMenu()
  await act(async () => rows.find((item) => item.label === 'Notes')?.onSecondary?.(opening))
  latestMenu().find((item) => item.label === translate('landing.uploadMenu'))?.run()
  expect(fake.openSettings).toHaveBeenCalledWith({ root: other, intent: 'start' })
  await act(async () => rows.find((item) => item.label === 'Work')?.onSecondary?.(opening))
  await act(async () => latestMenu().find((item) => item.label === translate('landing.stop'))?.run())
  expect(text()).toContain(translate('landing.stopTitle', { name: 'Work' }))
})

it.each([
  [true, '照旧在；之后在菜单的「云端」一组里在线打开'],
  [false, '照旧在云端'],
  [undefined, '照旧在云端'],
])('shows the cloud copy’s destination when online capability is %s', async (onlineCapable, copy) => {
  fake.get.mockResolvedValue(ok({ ...get([binding]), onlineCapable }))
  await openVaultMenu()
  await act(async () => latestMenu().find((item) => item.label === 'Work')?.onSecondary?.(opening))
  await act(async () => latestMenu().find((item) => item.label === translate('landing.stop'))?.run())
  expect(document.querySelectorAll('.un-row small')[1]?.textContent).toBe(copy)
})

it('keeps an upload retry on the local menu row after offline cloud creation', async () => {
  fake.create.mockResolvedValue(fail('offline'))
  await openVaultMenu()
  await act(async () => latestMenu().find((item) => item.label === translate('vaultMenu.new'))?.run())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.toast).toHaveBeenCalledWith(expect.objectContaining({ text: translate('landing.uploadFailed', { name: 'Work', reason: translate('landing.err.offline') }) }))
  await openVaultMenu()
  const work = latestMenu().find((item) => item.label === 'Work' && item.checked !== undefined)!
  expect(work.status).toBe(translate('landing.localOnly'))
  expect(work.action?.label).toBe(translate('landing.uploadMenu'))
})
it('does not compare a folder the user rejected and checks again when the same parent is picked', async () => {
  vi.mocked(window.tangu!.pickDirectory!).mockResolvedValue('/workspace/Vaults')
  fake.downloadCheck.mockResolvedValueOnce(ready('nonempty')).mockResolvedValueOnce(ready('new'))
  await mount(downloadDialog())
  await click('landing.different')
  expect(text()).toContain(translate('landing.renameFirst'))
  expect(button('landing.start')?.disabled).toBe(true)
  await click('landing.change')
  expect(fake.downloadCheck).toHaveBeenCalledTimes(2)
  expect(button('landing.start')?.disabled).toBe(false)
})

const stopTarget = { kind: 'penzor' as const, vaultId: cloud.id, prefix: cloud.prefix, vaultName: null, placement: 'own' as const }

it.each(['preflight', 'unbind'])('refreshes a generation-only change found by %s and requires another click', async (stage) => {
  const initial = { ...binding, generation: 7, target: stopTarget }
  const latest = { ...initial, generation: 8, status: { ...initial.status, pendingChanges: 5 } }
  const pending = fail('pending', { pending: 1 })
  if (stage === 'unbind') {
    fake.get.mockResolvedValueOnce(ok(get([initial])))
    fake.unbind.mockResolvedValueOnce(fail('binding_changed'))
  }
  fake.get.mockResolvedValue(ok(get([latest])))
  fake.unbind.mockResolvedValue(pending)
  await mount(React.createElement(StopDownloadCard, { binding: initial, onClose: close, onReview: review, onStopped: stopped }))
  await click('landing.syncFirst')
  expect(fake.unbind.mock.calls).toEqual(stage === 'unbind'
    ? [[{ bindingId: initial.id, syncFirst: true, expectedTarget: { vaultId: cloud.id, prefix: cloud.prefix }, expectedGeneration: 7 }]] : [])
  expect(fake.get).toHaveBeenCalledTimes(stage === 'unbind' ? 2 : 1)
  expect(text()).toContain(translate('landing.err.binding_changed'))
  expect(text()).toContain(translate('landing.stopCloud', { name: 'Work' }))
  expect(text()).toContain(translate('landing.leftover', { n: 5, m: 1 }))
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(stopped).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  await click('landing.syncFirst')
  expect(fake.unbind).toHaveBeenLastCalledWith({ bindingId: initial.id, syncFirst: true, expectedTarget: { vaultId: cloud.id, prefix: cloud.prefix }, expectedGeneration: 8 })
})

it.each([
  { stage: 'preflight', field: 'vaultId', target: { ...stopTarget, vaultId: 'reading-library' } },
  { stage: 'unbind', field: 'vaultId', target: { ...stopTarget, vaultId: 'reading-library' } },
  { stage: 'unbind', field: 'prefix', target: { ...stopTarget, prefix: 'Amadeus/Reading/' } },
  { stage: 'unbind', field: 'scope', target: stopTarget, scope: { mode: 'some' as const, items: [{ kind: 'folder' as const, path: 'Notes' }] } },
])('only offers close when $stage finds a different $field', async ({ stage, target, scope }) => {
  const initial = { ...binding, generation: 7, target: stopTarget }
  const latest = { ...initial, generation: 8, target, scope: scope ?? initial.scope }
  if (stage === 'unbind') fake.get.mockResolvedValueOnce(ok(get([initial])))
  fake.get.mockResolvedValue(ok(get([latest])))
  fake.unbind.mockResolvedValue(fail('binding_changed'))
  await mount(React.createElement(StopDownloadCard, { binding: initial, onClose: close, onReview: review, onStopped: stopped }))
  await click('landing.syncFirst')
  expect(text()).toContain(translate('landing.err.stop-binding-changed'))
  expect(text()).toContain(translate('landing.stopCloud', { name: 'Work' }))
  expect(document.querySelectorAll('form button')).toHaveLength(1)
  await click('common.close')
  expect(close).toHaveBeenCalledOnce()
  expect(fake.unbind).toHaveBeenCalledTimes(stage === 'unbind' ? 1 : 0)
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
  expect(stopped).not.toHaveBeenCalled()
})

it('passes the empty cloud id, prefix and generation of a needs-card placeholder to unbind', async () => {
  const placeholder = { ...binding, state: 'needs-card' as const, generation: 3, target: { ...stopTarget, vaultId: '' } }
  fake.get.mockResolvedValue(ok(get([placeholder])))
  fake.unbind.mockResolvedValue(fail('pending', { pending: 1 }))
  await mount(React.createElement(StopDownloadCard, { binding: placeholder, onClose: close, onReview: review, onStopped: stopped }))
  await click('landing.stopNow')
  expect(fake.unbind).toHaveBeenCalledExactlyOnceWith({ bindingId: placeholder.id, expectedTarget: { vaultId: '', prefix: cloud.prefix }, expectedGeneration: 3 })
})

it.each([
  ['unreadable', fail('state_unreadable')],
  ['missing', ok(get())],
  ['moved', ok(get([{ ...binding, root: '/workspace/Other' }]))],
])('offers no stop action when the refreshed binding is %s', async (_label, refreshed) => {
  fake.get.mockResolvedValueOnce(ok(get([binding]))).mockResolvedValue(refreshed)
  fake.unbind.mockResolvedValue(fail('binding_changed'))
  await mount(stop())
  await click('landing.syncFirst')
  expect(fake.get).toHaveBeenCalledTimes(2)
  expect(text()).toContain(translate('landing.err.stop-binding-changed'))
  expect(button('landing.stopNow')).toBeUndefined()
  expect(button('landing.syncFirst')).toBeUndefined()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
  expect(stopped).not.toHaveBeenCalled()
})

it.each(['pending', 'move_in_progress'])('leaves a current pinned vault unchanged when unbind returns %s', async (code) => {
  fake.openRoot = workRoot
  const other = '/workspace/Notes'
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { current: true, pinned: true }), dir(other)])
  fake.get.mockResolvedValue(ok(get([binding])))
  fake.unbind.mockResolvedValue(fail(code, { pending: 1 }))
  await mount(stop())
  await click('landing.syncFirst')
  expect(fake.unbind).toHaveBeenCalledOnce()
  expect(fake.amadeus.moveSyncVaultPin.mock.calls).toEqual([[workRoot, { checkOnly: true, nextRoot: other }]])
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
})

it('reports the post-unbind pin blocker and keeps the registry entry', async () => {
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { pinned: true })])
  fake.amadeus.moveSyncVaultPin.mockResolvedValueOnce('moved').mockResolvedValueOnce('legacy-remotesync-not-paused')
  fake.get.mockResolvedValueOnce(ok(get([binding]))).mockResolvedValueOnce(ok(get()))
  fake.unbind.mockResolvedValue(ok({ root: workRoot }))
  await mount(stop())
  await click('landing.stopNow')
  expect(fake.unbind).toHaveBeenCalledOnce()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
  expect(stopped).toHaveBeenCalledWith(false, 'legacy-remotesync-not-paused')
})

it.each(['before', 'after'])('keeps the new local vault when the account switches %s the cloud create call', async (when) => {
  const made = { root: workRoot, created: true, registered: true, operationId: 'op' }
  fake.amadeus.vaultCreate.mockImplementation(async () => { if (when === 'before') fake.account = 'other'; return made })
  fake.create.mockImplementation(async () => { fake.account = 'other'; return ok({ bindingId: 'cloud-binding' }) })
  await mount(newDialog())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.create).toHaveBeenCalledTimes(when === 'before' ? 0 : 1)
  expect(fake.amadeus.vaultRollback).not.toHaveBeenCalled()
  expect(created).toHaveBeenCalledWith({ kind: 'created', root: workRoot, upload: 'failed', reason: 'account_changed', opened: false }, 'Work')
})

it('reports the cloud account guard through the vault menu and keeps the local vault', async () => {
  fake.create.mockResolvedValue(fail('account_changed'))
  await openVaultMenu()
  await act(async () => latestMenu().find((item) => item.label === translate('vaultMenu.new'))!.run())
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.create).toHaveBeenCalledWith({ root: workRoot, expectedAccountId: 'account' })
  expect(fake.amadeus.vaultCreate).toHaveBeenCalledOnce()
  expect(fake.amadeus.vaultRollback).not.toHaveBeenCalled()
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.toast.mock.calls).toEqual([[expect.objectContaining({
    text: translate('landing.uploadFailed', { name: 'Work', reason: translate('landing.err.account_changed') }),
  })]])
})

it('keeps the dialog account when the initial submit status request returns a different account', async () => {
  vi.useFakeTimers()
  let finishStatus!: (value: AuthStatusInfo) => void
  const status = (accountId: string): AuthStatusInfo => ({ loggedIn: true, accountId, cloudUrl: '', username: null, tokenSource: null })
  window.tangu!.authStatus = vi.fn(async () => status('other'))
    .mockResolvedValueOnce(status('account'))
    .mockImplementationOnce(() => new Promise<AuthStatusInfo>((resolve) => { finishStatus = resolve }))
  fake.create.mockResolvedValue(ok({ bindingId: 'other-binding' }))
  await openVaultMenu()
  await act(async () => latestMenu().find((item) => item.label === translate('vaultMenu.new'))!.run())
  expect(document.querySelector<HTMLInputElement>('form input[type=checkbox]')?.checked).toBe(true)
  await enterName('Work')
  await click('vaultMenu.create')
  expect(fake.amadeus.vaultCreate).not.toHaveBeenCalled()
  await act(async () => finishStatus(status('other')))
  expect(fake.amadeus.vaultCreate).toHaveBeenCalledOnce()
  expect(fake.resolveName).not.toHaveBeenCalled()
  expect(fake.create).not.toHaveBeenCalled()
  expect(fake.amadeus.vaultRollback).not.toHaveBeenCalled()
  expect(fake.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: translate('landing.uploadFailed', { name: 'Work', reason: translate('landing.err.account_changed') }),
  }))
})

it('clears a name collision shown for the dialog account when the account changes', async () => {
  vi.useFakeTimers()
  let authChanged!: (info: { loggedIn: boolean }) => void
  window.tangu!.onAuthChanged = (cb) => { authChanged = cb; return () => {} }
  fake.resolveName.mockResolvedValue(ok({ candidates: [{ kind: 'own', vaultId: cloud.id, name: 'Work' }] }))
  await mount(newDialog())
  await enterName('Work')
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(button('vaultMenu.create')?.disabled).toBe(true)
  fake.account = 'other'
  await act(async () => authChanged({ loggedIn: true }))
  expect(button('vaultMenu.create')?.disabled).toBe(false)
  await click('vaultMenu.create')
  expect(fake.resolveName).toHaveBeenCalledOnce()
  expect(fake.create).not.toHaveBeenCalled()
  expect(created).toHaveBeenCalledWith({ kind: 'created', root: workRoot, upload: 'failed', reason: 'account_changed', opened: false }, 'Work')
})

it('ignores a debounced name collision from a different account', async () => {
  vi.useFakeTimers()
  fake.account = 'other'
  fake.resolveName.mockResolvedValue(ok({ candidates: [{ kind: 'own', vaultId: cloud.id, name: 'Work' }] }))
  await mount(newDialog())
  await enterName('Work')
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(button('vaultMenu.create')?.disabled).toBe(false)
  expect(text()).not.toContain(translate('landing.nameExists', { name: 'Work' }))
})

it('shows local controls while the account and cloud list are still pending', async () => {
  let finishAccount!: (value: AuthStatusInfo) => void
  let finishList!: (value: unknown) => void
  window.tangu!.authStatus = vi.fn(() => new Promise<AuthStatusInfo>((resolve) => { finishAccount = resolve }))
  fake.libraries.mockImplementation(() => new Promise((resolve) => { finishList = resolve }))
  await openVaultMenu()
  expect(latestMenu().map((item) => item.label)).toEqual(expect.arrayContaining(['Work', translate('vaultMenu.new'), translate('vaultMenu.openFolder')]))
  await act(async () => finishAccount({ loggedIn: true, accountId: 'account', cloudUrl: '', username: null, tokenSource: null }))
  expect(latestMenu().some((item) => item.kind === 'head')).toBe(false)
  await act(async () => finishList(libraries()))
  expect(latestMenu().some((item) => item.label === translate('landing.inCloud'))).toBe(true)
})

it('shows valid local rows and a read error for a damaged registry', async () => {
  fake.amadeus.listVaultsForMenu.mockResolvedValue({ rows: [dir(workRoot)], degraded: true })
  fake.amadeus.listVaults.mockRejectedValue(new Error('amadeus-config-malformed'))
  await openVaultMenu()
  const item = latestMenu().find((row) => row.label === 'Work' && row.checked !== undefined)
  expect(item).toBeDefined()
  expect(latestMenu().some((row) => row.label === translate('landing.err.vault_list_unreadable'))).toBe(true)
  expect(latestMenu().some((row) => row.label === translate('vaultMenu.openFolder'))).toBe(true)
  await act(async () => item?.run())
  expect(fake.switchVault).not.toHaveBeenCalled()
})

it('creates the missing default parent only on confirmation and checks it before downloading', async () => {
  fake.amadeus.vaultDefaultParent.mockResolvedValue({ path: '/workspace/Vaults', exists: false, freeBytes: 2400 })
  await mount(downloadDialog())
  expect(text()).toContain(translate('landing.createDefaultParent'))
  expect(text()).toContain(translate('landing.free', { size: '2400 B' }))
  expect(fake.amadeus.vaultEnsureDefaultParent).not.toHaveBeenCalled()
  expect(fake.downloadCheck).not.toHaveBeenCalled()
  await click('landing.start')
  expect(fake.download).toHaveBeenCalledWith(cloud.id, workRoot)
  expect(fake.amadeus.vaultEnsureDefaultParent.mock.invocationCallOrder[0]).toBeLessThan(fake.downloadCheck.mock.invocationCallOrder[0]!)
  expect(fake.downloadCheck.mock.invocationCallOrder[0]).toBeLessThan(fake.amadeus.vaultCreate.mock.invocationCallOrder[0]!)
})

it('blocks both compare-card exits while its apply is in flight', async () => {
  const args = { root: workRoot, target: { kind: 'penzor', candidate: { kind: 'own', name: 'Work', vaultId: cloud.id } }, scope: { mode: 'all' } }
  fake.downloadCheck.mockResolvedValue(ready('nonempty'))
  fake.download.mockResolvedValue(ok({ ok: true, next: 'preview', preview: args }))
  fake.preview.mockResolvedValue(ok({ token: 'preview', generation: '7' }))
  let finish!: (value: unknown) => void
  fake.apply.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  await mount(React.createElement(SyncSettings, { focus: { libraryId: cloud.id, intent: 'download' }, legacy: null }))
  await click('landing.compare')
  const different = [...document.querySelectorAll<HTMLButtonElement>('.ssync-sum-dock button')].find((b) => b.textContent === translate('landing.different'))!
  const apply = document.querySelector<HTMLButtonElement>('[data-test-apply]')!
  // Both clicks can arrive before React paints the disabled state.
  await act(async () => { apply.click(); different.click() })
  expect(different.disabled).toBe(true)
  expect(document.querySelector('.ssync-sum-dock')).not.toBeNull()
  await act(async () => finish(ok({ bindingId: 'new-binding' })))
})

it('F7 hands the current root to the same online library before moving the pin and forgetting', async () => {
  fake.openRoot = workRoot
  const before = [dir(workRoot, { pinned: true, current: true })]
  fake.amadeus.listVaults.mockResolvedValueOnce(before).mockResolvedValueOnce(before).mockResolvedValue([dir(workRoot)])
  fake.get.mockResolvedValueOnce(ok({ ...get([binding]), onlineCapable: true })).mockResolvedValueOnce(ok(get()))
  fake.unbind.mockResolvedValue(ok({ root: workRoot }))
  fake.openOnline.mockResolvedValue(ok(undefined))
  fake.waitForOnline.mockImplementation(async () => { fake.openRoot = 'cloud://work-library'; return true })
  await mount(stop())
  await click('landing.stopNow')
  const target = { libraryId: cloud.id, vaultId: cloud.vaultId, prefix: cloud.prefix }
  expect(fake.amadeus.moveSyncVaultPin.mock.calls).toEqual([[workRoot, { checkOnly: true, online: target }], [workRoot, { checkOnly: false, online: target }]])
  expect(fake.openOnline).toHaveBeenCalledExactlyOnceWith(cloud.id)
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.hold).toHaveBeenCalledWith(workRoot)
  const order = [fake.hold, fake.unbind, fake.openOnline, fake.waitForOnline].map((fn) => fn.mock.invocationCallOrder[0])
  order.push(fake.amadeus.moveSyncVaultPin.mock.invocationCallOrder[1], fake.amadeus.forgetVault.mock.invocationCallOrder[0])
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(fake.amadeus.forgetVault).toHaveBeenCalledExactlyOnceWith(workRoot)
})

it('F7 blocks a current root with no online or registered local destination', async () => {
  fake.openRoot = workRoot
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { pinned: true, current: true })])
  fake.get.mockResolvedValue(ok(get([binding])))
  await mount(stop())
  await click('landing.stopNow')
  expect(text()).toContain(translate('landing.err.local-vault-unavailable'))
  expect(fake.unbind).not.toHaveBeenCalled()
})

it('F7 explains a blocked legacy pin before unbinding even with an online destination', async () => {
  fake.openRoot = workRoot
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { pinned: true, current: true })])
  fake.get.mockResolvedValue(ok({ ...get([binding]), onlineCapable: true }))
  fake.amadeus.moveSyncVaultPin.mockResolvedValue('legacy-remotesync-not-paused')
  await mount(stop())
  await click('landing.stopNow')
  expect(text()).toContain(translate('landing.err.legacy-remotesync-not-paused'))
  expect(fake.unbind).not.toHaveBeenCalled()
})

it('review 1 waits for the shared local hold and leaves the binding in place if a peer cannot flush', async () => {
  fake.get.mockResolvedValue(ok(get([binding])))
  let resolve!: (value: null) => void
  fake.hold.mockImplementation(() => new Promise((done) => { resolve = done }))
  await mount(stop())
  await click('landing.stopNow')
  expect(fake.hold).toHaveBeenCalledWith(workRoot)
  expect(fake.unbind).not.toHaveBeenCalled()
  await act(async () => resolve(null))
  expect(text()).toContain(translate('landing.err.vault-switch-failed'))
  expect(fake.unbind).not.toHaveBeenCalled()
  expect(fake.amadeus.forgetVault).not.toHaveBeenCalled()
})

it.each(['failed', 'stale'])('review 7 falls back to a registered local vault when the online list is %s', async (health) => {
  fake.openRoot = workRoot
  const other = '/workspace/Notes'
  const before = [dir(workRoot, { current: true, pinned: true }), dir(other)]
  fake.amadeus.listVaults.mockResolvedValueOnce(before).mockResolvedValueOnce(before)
  fake.amadeus.listVaults.mockResolvedValue([dir(workRoot, { pinned: true }), dir(other, { current: true })])
  fake.get.mockResolvedValueOnce(ok({ ...get([binding]), onlineCapable: true })).mockResolvedValueOnce(ok(get()))
  fake.libraries.mockResolvedValue(health === 'stale' ? libraries([cloud], true) : fail('offline'))
  fake.switchVault.mockImplementation(async () => { fake.openRoot = other })
  fake.unbind.mockResolvedValue(ok({ root: workRoot }))
  await mount(stop())
  await click('landing.stopNow')
  expect(fake.unbind).toHaveBeenCalledOnce()
  expect(fake.switchVault).toHaveBeenCalledExactlyOnceWith(other)
  expect(fake.openOnline).not.toHaveBeenCalled()
  expect(fake.amadeus.forgetVault).toHaveBeenCalledExactlyOnceWith(workRoot)
  expect(fake.release).toHaveBeenCalledOnce()
})

it.each(['done', 'blocked'] as const)('⑤A opens Cloud notes and Work online while keeping separate download actions (%s)', async (phase) => {
  const notes = { ...cloud, id: 'notes', vaultId: 'notes', name: 'Notes', kind: 'default' as const }
  fake.get.mockResolvedValue(ok({ ...get(), onlineCapable: true, mirrorRetire: { phase } }))
  fake.libraries.mockResolvedValue(libraries([notes, cloud]))
  fake.openOnline.mockResolvedValue(ok(undefined))
  await mount(React.createElement(SyncSettings, { legacy: React.createElement('div') }))

  const [notesRow, workRow] = [...document.querySelectorAll('.ssync-cloud-row')]
  const actions = (row: Element) => [...row.querySelectorAll('button')]
  expect(actions(notesRow!).map((button) => [button.textContent, button.disabled])).toEqual([['在线打开', false], ['落盘到这台…', true]])
  expect(actions(workRow!).map((button) => [button.textContent, button.disabled])).toEqual([['在线打开', false], ['落盘到这台…', false]])
  expect(document.body.textContent).toContain('这台可以在线打开，也可以落盘到这台。')
  await act(async () => actions(notesRow!)[0]!.click())
  await act(async () => actions(workRow!)[0]!.click())
  expect(fake.openOnline.mock.calls).toEqual([[notes.id], [cloud.id]])
  expect(fake.downloadCheck).not.toHaveBeenCalled()
  await act(async () => actions(workRow!)[1]!.click())
  expect(fake.downloadCheck).toHaveBeenCalledWith(cloud.id, '/workspace/Vaults')
})

it.each([
  ['not retired', 'full', false, true, true],
  ['legacy response', 'full', undefined, true, true],
  ['missing relay', 'full', true, false, true],
  ['compatibility', 'compat', true, true, false],
] as const)('⑤A hides online open when %s and keeps the available legacy controls', async (_name, mode, onlineCapable, relay, showDownload) => {
  fake.get.mockResolvedValue(ok({ ...get(), mode, onlineCapable, mirrorRetire: { phase: 'blocked' } }))
  if (!relay) delete window.tangu!.onCloudVaultEvent
  await mount(React.createElement(SyncSettings, { legacy: React.createElement('div', { 'data-legacy': true }) }))
  const actions = [...document.querySelectorAll('.ssync-cloud-row button')].map((button) => button.textContent)
  expect(actions).toEqual(showDownload ? ['落盘到这台…'] : [])
  if (!showDownload) expect(document.querySelector('[data-legacy]')).not.toBeNull()
  expect(fake.openOnline).not.toHaveBeenCalled()
})

it('⑤A ignores a click from the old account before React removes its cloud row', async () => {
  let authChanged!: (info: { loggedIn: boolean; committed?: boolean }) => void
  window.tangu!.onAuthChanged = (cb) => { authChanged = cb; return () => {} }
  fake.get.mockResolvedValue(ok({ ...get(), onlineCapable: true }))
  fake.openOnline.mockResolvedValue(ok(undefined))
  await mount(React.createElement(SyncSettings, { legacy: React.createElement('div') }))
  const oldButton = [...document.querySelectorAll<HTMLButtonElement>('.ssync-cloud-row button')]
    .find((button) => button.textContent === '在线打开')!
  expect(oldButton).toBeInstanceOf(HTMLButtonElement)
  await act(async () => {
    authChanged({ loggedIn: true, committed: true })
    oldButton.click()
  })
  expect(fake.openOnline).not.toHaveBeenCalled()
})
