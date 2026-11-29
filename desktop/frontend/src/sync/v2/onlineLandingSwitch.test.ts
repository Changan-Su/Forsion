import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { retryOnlineLanding, startOnlineLandingMonitor, trackOnlineDownload, useOnlineLanding } from './onlineLandingSwitch'

const fake = vi.hoisted(() => ({
  page: undefined as unknown as StoreApi<{ onlineVault: OnlineVaultRef | null }>,
  raw: undefined as unknown as StoreApi<{ v2: import('./types').VaultSyncStatus | null }>,
  flush: vi.fn(), drain: vi.fn(), get: vi.fn(), run: vi.fn(), seal: vi.fn(), release: vi.fn(), hash: vi.fn(),
  switchVault: vi.fn(), switchFromOnline: vi.fn(), toast: vi.fn(), unlock: vi.fn(), wait: vi.fn(),
}))
vi.mock('@amadeus/store/pageStore', async () => {
  const { create } = await import('zustand')
  fake.page = create<{ onlineVault: OnlineVaultRef | null }>(() => ({ onlineVault: null }))
  return { flushAllScopes: fake.flush, usePageStore: fake.page }
})
vi.mock('../vaultSyncStore', async () => {
  const { create } = await import('zustand')
  fake.raw = create<{ v2: import('./types').VaultSyncStatus | null }>(() => ({ v2: null }))
  return { useVaultSyncRaw: fake.raw, ensureVaultSyncSubscribed: vi.fn() }
})
const local = { onlineLandingSeal: fake.seal, onlineLandingRelease: fake.release, onlineLandingWait: fake.wait, vaultFileHashes: fake.hash, switchVault: fake.switchVault }
vi.mock('@amadeus/bridgeShell', () => ({ getBridgeShell: () => ({ local, drain: fake.drain }) }))
vi.mock('@amadeus/desktopOnlineVault', () => ({ switchFromOnline: fake.switchFromOnline }))
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => ({ toast: fake.toast }) } }))
vi.mock('../../services/interactionLock', () => ({ holdInteraction: () => fake.unlock }))
vi.mock('../../windowKind', () => ({ windowKind: () => 'main' }))
vi.mock('./client', () => ({ vaultSync: { get: fake.get, run: fake.run } }))

const ref: OnlineVaultRef = { kind: 'online', account: 'fixture', vaultId: 'notes', libraryId: 'notes', name: 'Notes', prefix: 'Amadeus/' }
const root = '/workspace/Notes'
const hash = 'a'.repeat(64)
const base = {
  id: 'binding', generation: 7, root, name: 'Notes', target: { kind: 'penzor', vaultId: 'notes', vaultName: 'Notes', prefix: 'Amadeus/', placement: 'own' },
  state: 'active', enabled: true, paused: false, role: 'primary', scope: { mode: 'all' },
  status: { phase: 'idle', lastSyncAt: null, held: 0, failures: 0, pendingChanges: 0, deletesPending: 0 },
} as const
const completed = { ...base, lastRound: { startedAt: 102, endedAt: 103, completed: true, failures: 0, skipped: 0, held: 0 } }
const status = (binding: import('./types').BindingView) => ({ mode: 'full' as const, bindings: [binding] })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('window', {})
  fake.page.setState({ onlineVault: null })
  fake.raw.setState({ v2: null })
  useOnlineLanding.setState({ progress: null })
  fake.get.mockResolvedValue({ ok: true, value: status(completed) })
  fake.run.mockResolvedValue({ ok: true })
  fake.wait.mockImplementation(() => new Promise<void>(() => {}))
  fake.seal.mockResolvedValue({ id: 'seal', sealedAt: 100, receipts: [{ path: 'Note.md', fileId: 'file', seq: 1, hash }], hidden: [], uncertain: [] })
})
afterEach(() => vi.unstubAllGlobals())

it('F5 monitors only the paired library, releases after mismatch, and retries through G4', async () => {
  startOnlineLandingMonitor()
  const wrong = { ...base, target: { ...base.target, vaultId: 'other' }, firstRound: 'pair' as const }
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(wrong) })
  expect(useOnlineLanding.getState().progress).toBeNull()
  fake.raw.setState({ v2: status({ ...base, firstRound: 'pair' }) })
  expect(useOnlineLanding.getState().progress).toBeNull()
  trackOnlineDownload(ref, base.id, root)
  expect(fake.seal).not.toHaveBeenCalled()
  fake.hash.mockResolvedValueOnce(['different']).mockResolvedValue([hash])
  fake.get.mockResolvedValueOnce({ ok: true, value: status(completed) })
    .mockResolvedValueOnce({ ok: true, value: status({ ...completed, lastRound: { ...completed.lastRound, startedAt: 99 } }) })
  fake.switchVault.mockResolvedValue({ root })
  fake.switchFromOnline.mockImplementation(async (action) => {
    const info = await action(local)
    fake.page.setState({ onlineVault: null })
    return info.root
  })
  fake.raw.setState({ v2: status(completed) })
  await vi.waitFor(() => expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md']))
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.run).toHaveBeenCalledTimes(2)
  expect(fake.release).toHaveBeenCalledWith('seal')
  retryOnlineLanding()
  await vi.waitFor(() => expect(fake.toast).toHaveBeenCalledOnce())
  expect(fake.switchVault).toHaveBeenCalledExactlyOnceWith(root, { id: 'seal', ref, binding: { id: base.id, root, generation: base.generation } })
  const order = [fake.flush, fake.seal, fake.run, fake.hash, fake.release].map((fn) => fn.mock.invocationCallOrder[0])
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(fake.release).toHaveBeenCalledTimes(2)
  expect(useOnlineLanding.getState().progress).toBeNull()
})

it('review 8 drops a failed check only when a valid full status confirms the binding was removed', async () => {
  startOnlineLandingMonitor()
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(completed) })
  fake.hash.mockResolvedValue(['different'])
  trackOnlineDownload(ref, base.id, root)
  await vi.waitFor(() => expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md']))
  fake.raw.setState({ v2: null })
  expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md'])
  fake.raw.setState({ v2: { mode: 'full', bindings: [] } })
  expect(useOnlineLanding.getState().progress).toBeNull()
  retryOnlineLanding()
  expect(fake.seal).toHaveBeenCalledOnce()
})

it('F5 stops waiting for a sync round when main releases the seal', async () => {
  let finish!: (value: unknown) => void
  const round = new Promise(resolve => { finish = resolve })
  let expire!: () => void
  const lease = new Promise<void>(resolve => { expire = resolve })
  fake.run.mockReturnValue(round)
  fake.wait.mockReturnValue(lease)
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(completed) })
  trackOnlineDownload(ref, base.id, root)
  await vi.waitFor(() => expect(fake.run).toHaveBeenCalledOnce())
  expire()
  await vi.waitFor(() => expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false } }))
  finish({ ok: true })
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(fake.unlock).toHaveBeenCalledOnce()
})
