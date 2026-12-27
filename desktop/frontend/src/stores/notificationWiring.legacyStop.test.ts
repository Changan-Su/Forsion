// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import { useSyncMode } from '../sync/v2/mode'
import { notifyApp } from './notificationStore'
import { installNotificationWiring } from './notificationWiring'

vi.mock('./notificationStore', () => ({ notifyApp: vi.fn() }))
vi.mock('../amadeus/store/mdMarkStore', () => ({
  useMdMarkStore: { getState: () => ({ marks: [], load: async () => {} }), subscribe: () => () => {} },
}))
vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})

const flush = () => new Promise((r) => setTimeout(r, 0))

it('full mode (new sync in charge) neither claims nor delivers the legacy stop notice; leaving full does', async () => {
  const cloudInvoke = vi.fn(async (channel: string) => (channel === 'penzor:sync:legacyStopSeen' ? { ok: true, value: true } : { ok: false, error: 'x' }))
  window.tangu = { cloudInvoke } as unknown as Window['tangu']
  useSyncMode.setState({ mode: 'full' })
  installNotificationWiring()
  useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n1', delivered: false } })
  await flush()
  useVaultSyncRaw.setState({ now: Date.now() + 30_000 })
  await flush()
  const seen = () => cloudInvoke.mock.calls.filter(([c]) => c === 'penzor:sync:legacyStopSeen')
  expect(seen()).toHaveLength(0)
  expect(vi.mocked(notifyApp).mock.calls.some(([n]) => String(n.dedupeKey).startsWith('sync.legacyStop:'))).toBe(false)

  // 正对照:模式退回 legacy 后,下一次状态变化照常认领、投递一次
  useSyncMode.setState({ mode: 'legacy' })
  useVaultSyncRaw.setState({ now: Date.now() + 60_000 })
  await flush()
  expect(seen()).toHaveLength(1)
  expect(vi.mocked(notifyApp).mock.calls.filter(([n]) => n.dedupeKey === 'sync.legacyStop:n1')).toHaveLength(1)
  delete window.tangu
})
