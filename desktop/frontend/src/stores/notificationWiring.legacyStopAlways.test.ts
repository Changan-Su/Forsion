// @vitest-environment happy-dom
// 「旧同步已停」总是弹一次(12-13 用户定):用户关了同步通知(sync.error 这一类)也照样在认领成功后弹,一个 noticeId 一次。
import { expect, it, vi } from 'vitest'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import { useSyncMode } from '../sync/v2/mode'
import { useNotifications } from './notificationStore'
import { installNotificationWiring } from './notificationWiring'

vi.mock('../amadeus/store/mdMarkStore', () => ({
  useMdMarkStore: { getState: () => ({ marks: [], load: async () => {} }), subscribe: () => () => {} },
}))
vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})

const flush = () => new Promise((r) => setTimeout(r, 0))

it('with sync notifications turned off, a claimed legacy stop notice still shows exactly once', async () => {
  const cloudInvoke = vi.fn(async (channel: string) => (channel === 'penzor:sync:legacyStopSeen' ? { ok: true, value: true } : { ok: false, error: 'x' }))
  window.tangu = { cloudInvoke } as unknown as Window['tangu']
  useSyncMode.setState({ mode: 'legacy' })
  useNotifications.getState().setEventOn('sync.error', false)
  const shown = () => [...useNotifications.getState().items, ...useNotifications.getState().queue].filter((n) => n.dedupeKey === 'sync.legacyStop:n1')
  installNotificationWiring()
  useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n1', delivered: false } })
  await flush()
  expect(shown()).toHaveLength(1)
  // 再来一次状态变化:同一个 noticeId 不再弹第二次
  useVaultSyncRaw.setState({ now: Date.now() + 30_000 })
  await flush()
  expect(shown()).toHaveLength(1)
  expect(shown()[0].count ?? 1).toBe(1)
  // 开关本身没被改:别的同步通知照旧被它挡住
  expect(useNotifications.getState().notify({ event: 'sync.error', level: 'warning', text: 'other' })).toBeNull()
  delete window.tangu
})
