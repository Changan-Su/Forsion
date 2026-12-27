// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { setLocaleGlobal, translate } from '../i18n'
import type { StatusBindingExtras } from '../sync/v2/feed'
import type { BindingStatusView, VaultSyncStatus } from '../sync/v2/types'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import { notifyApp, useNotifications } from './notificationStore'
import { installNotificationWiring } from './notificationWiring'

vi.mock('./notificationStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./notificationStore')>()
  return { ...actual, notifyApp: vi.fn(actual.notifyApp) }
})
vi.mock('../amadeus/store/mdMarkStore', () => ({
  useMdMarkStore: { getState: () => ({ marks: [], load: async () => {} }), subscribe: () => () => {} },
}))

const update = (status: Partial<BindingStatusView>, extras: StatusBindingExtras = {}, id = 'b1') => {
  const v2: VaultSyncStatus = { mode: 'full', bindings: [{
    id, root: '/v/Notes', name: 'Notes', state: 'active', scope: { mode: 'all' },
    target: { kind: 'penzor', vaultId: 'v1', vaultName: 'Notes', placement: 'own', prefix: '' },
    status: { phase: 'idle', lastSyncAt: 1, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0, ...status },
    ...extras,
  }] }
  useVaultSyncRaw.setState({ v2 })
}

afterEach(() => setLocaleGlobal('zh'))

it('keeps review and completion on the original subscription even with intervening v2 polls', () => {
  installNotificationWiring()
  const regularPoll = () => useVaultSyncRaw.setState({ legacy: {} })
  update({})
  regularPoll()
  vi.mocked(notifyApp).mockClear()
  update({ phase: 'checking' })
  update({ held: 1 })
  expect(notifyApp).not.toHaveBeenCalled()
  regularPoll()
  expect(notifyApp).toHaveBeenCalledTimes(1)
  expect(notifyApp).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: 'sync.review:vault:b1' }))

  update({ phase: 'transferring' })
  regularPoll()
  update({})
  expect(notifyApp).toHaveBeenCalledTimes(1)
  regularPoll()
  expect(notifyApp).toHaveBeenCalledTimes(2)
  expect(notifyApp).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'sync.doneOnline' }))
})

it('delivers v2-only retries once with the localized round explanation and keeps IPC fallbacks', () => {
  installNotificationWiring()
  update({})
  vi.mocked(notifyApp).mockClear()
  const quota = { path: 'b.md', reason: 'failed' as const, code: 'QUOTA' }
  const file = { path: 'a.md', reason: 'failed' as const, code: 'timeout' }
  update({ failures: 2 }, { failures: [{ ...file, quiet: true }, quota] })
  expect(notifyApp).toHaveBeenCalledTimes(1)
  expect(notifyApp).toHaveBeenLastCalledWith(expect.objectContaining({
    text: translate('vsync.ntf.failed', { path: quota.path, reason: translate('vsync.code.quota') }),
  }))
  update({ failures: 2 }, { failures: [file, quota] })
  expect(notifyApp).toHaveBeenCalledTimes(2)
  expect(notifyApp).toHaveBeenLastCalledWith(expect.objectContaining({
    text: translate('vsync.ntf.failed', { path: file.path, reason: translate('vsync.code.timeout') }),
  }))
  update({})
  for (const locale of ['zh', 'en'] as const) {
    setLocaleGlobal(locale)
    for (const [error, key, metadata] of [
      ['content_http_503', 'vsync.code.server', {}], ['timeout', 'vsync.code.timeout', {}],
      ["EBUSY: resource busy or locked, open 'a.md'", 'vsync.code.fileBusy', {}], ['STORAGE_BUSY', 'vsync.code.cloudBusy', {}],
      ['storage is busy', 'vsync.code.cloudBusy', { errorCode: 'STORAGE_BUSY', errorClass: 'server' }],
      ['The operation was aborted due to timeout', 'vsync.code.timeout', { errorClass: 'timeout' }],
      ['Temporarily unavailable', 'vsync.code.server', { errorClass: 'server' }],
      ['Text file busy', 'vsync.code.fileBusy', { errorCode: 'ETXTBSY' }],
    ] as const) {
      vi.mocked(notifyApp).mockClear()
      const round = { phase: 'error', error, errorScope: 'round', ...metadata } as const
      update({ ...round, errorQuiet: true })
      expect(notifyApp).not.toHaveBeenCalled()
      update(round)
      update({ ...round, pendingChanges: 2 })
      expect(notifyApp).toHaveBeenCalledTimes(1)
      expect(notifyApp).toHaveBeenCalledWith(expect.objectContaining({
        event: 'sync.error', text: translate('vsync.ntf.error', { name: 'Notes', e: translate(key) }),
      }))
      update({})
    }
  }
  update({ phase: 'error', error: 'vault-missing: Notes' })
  expect(notifyApp).toHaveBeenLastCalledWith(expect.objectContaining({
    text: translate('vsync.ntf.error', { name: 'Notes', e: translate('ipcerr.vaultMissing', { detail: 'Notes' }) }),
  }))
})


it('clears visible and queued errors only after a new clean sync for their own binding', () => {
  installNotificationWiring()
  const store = useNotifications.getState()
  store.dismissAll()
  const cards = () => [...useNotifications.getState().items, ...useNotifications.getState().queue].map(n => n.dedupeKey)
  update({}, {}, 'b2')
  update({ phase: 'error', error: 'other' }, {}, 'b2')
  update({})
  useVaultSyncRaw.setState({ legacy: {} })
  const round = { phase: 'error', error: 'No active plugin route', errorClass: 'server' } as const
  for (let attempt = 0; attempt < 3; attempt++) {
    update({ phase: 'checking' })
    update({ ...round, errorQuiet: true })
  }
  expect(cards()).toEqual(['sync.error:vault:b2'])
  update(round)
  update({ held: 1, ...round })
  useVaultSyncRaw.setState({ legacy: {} })
  expect(cards()).toContain('sync.review:vault:b1')
  for (let i = 0; i < 5; i++) store.notify({ level: 'error', text: 'unrelated', dedupeKey: 'other' + i })
  update({ ...round, failures: 1 }, { failures: [{ path: 'f.md', reason: 'failed' }] })
  expect(useNotifications.getState().queue.some(n => n.dedupeKey === 'sync.failed:vault:b1')).toBe(true)
  for (const partial of [{ phase: 'checking' }, { phase: 'paused' }, { phase: 'idle' }, { lastSyncAt: 2, failures: 1 }, { lastSyncAt: 2, pendingChanges: 1 }] as const) {
    update(partial)
    expect(cards()).toEqual(expect.arrayContaining(['sync.error:vault:b1', 'sync.failed:vault:b1']))
  }
  update({ lastSyncAt: 2 })
  expect(cards()).not.toContain('sync.error:vault:b1')
  expect(cards()).not.toContain('sync.failed:vault:b1')
  expect(cards()).toEqual(expect.arrayContaining(['sync.error:vault:b2', 'sync.review:vault:b1', 'other0']))
  update({ lastSyncAt: 3 }, {}, 'b2')
  expect(cards()).not.toContain('sync.error:vault:b2')
  store.dismissAll()
})

it('clears recovered non-note failures independently of remaining note failures', () => {
  installNotificationWiring()
  const store = useNotifications.getState()
  store.dismissAll()
  const poll = (paths: string[], lastSyncAt: number) => useVaultSyncRaw.setState({
    content: { enabled: true, session: true, running: false, paused: false, phase: 'idle', lastSyncAt,
      failures: paths.map(path => ({ path, reason: 'busy', target: 'default', count: 4, retryAt: 100 })) },
  })
  const keys = () => [...useNotifications.getState().items, ...useNotifications.getState().queue].map(n => n.dedupeKey)
  poll(['Plugins/one'], 1)
  poll(['Plugins/one', 'Plugins/two', 'Amadeus/notes.md'], 1)
  expect(keys()).toContain('sync.failed:content:other')
  poll(['Amadeus/notes.md'], 2)
  expect(keys()).not.toContain('sync.failed:content:other')
  expect(keys()).toContain('sync.failed:content')
  poll([], 3)
  expect(keys()).not.toContain('sync.failed:content')
  store.dismissAll()
})
