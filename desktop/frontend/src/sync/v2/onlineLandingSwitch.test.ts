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
vi.mock('./client', () => ({ vaultSync: { get: fake.get, runForOnlineLanding: fake.run } }))

const ref: OnlineVaultRef = { kind: 'online', account: 'fixture', vaultId: 'notes', libraryId: 'notes', name: 'Notes', prefix: 'Amadeus/' }
const root = '/workspace/Notes'
const hash = 'a'.repeat(64)
const differentHash = 'b'.repeat(64)
const base = {
  id: 'binding', generation: 7, root, name: 'Notes', target: { kind: 'penzor', vaultId: 'notes', vaultName: 'Notes', prefix: 'Amadeus/', placement: 'own' },
  state: 'active', enabled: true, paused: false, role: 'primary', scope: { mode: 'all' },
  status: { phase: 'idle', lastSyncAt: null, held: 0, failures: 0, pendingChanges: 0, deletesPending: 0 },
} as const
const completed = { ...base, lastRound: { startedAt: 102, endedAt: 103, completed: true, failures: 0, skipped: 0, held: 0 } }
const beforeSeal = { ...completed, lastRound: { ...completed.lastRound, startedAt: 90, endedAt: 95 } }
const status = (binding: import('./types').BindingView) => ({ mode: 'full' as const, bindings: [binding] })
const completedReply = { ok: true, value: status(completed) }
const sealReceipt = { id: 'seal', sealedAt: 100, receipts: [{ path: 'Note.md', fileId: 'file', seq: 1, hash }], hidden: [], uncertain: [] }

function mockExtendRun(engine = { resolving: false, closed: false, paused: false }) {
  vi.useFakeTimers()
  vi.setSystemTime(100)
  let lastRound = beforeSeal.lastRound
  let running: Promise<void> | undefined
  function startRound(startedAt: number) {
    running = new Promise<void>((done) => setTimeout(() => {
      lastRound = { ...completed.lastRound, startedAt, endedAt: Date.now() }
      running = undefined
      done()
    }, 3_000))
    return running
  }
  async function runNow() {
    await new Promise<void>((done) => setTimeout(done, 100)) // index.ts:848–853, refresh before the run
    // contentSync.ts:1381–1387 and index.ts:735–737, an early return can still join an in-flight run.
    if (!running && !engine.resolving && !engine.closed && !engine.paused) await startRound(Date.now())
    await running
  }
  fake.run.mockImplementation(async () => {
    void runNow() // ipc.ts:226–231, the IPC acknowledges before runNow completes.
    return { ok: true }
  })
  fake.get.mockImplementation(async () => ({ ok: true, value: status({
    ...base, lastRound, status: { ...base.status, phase: running || engine.resolving ? 'checking' : 'idle' },
  }) }))
  fake.hash.mockResolvedValue([hash])
  fake.switchVault.mockResolvedValue({ root })
  fake.switchFromOnline.mockImplementation(async (action) => {
    const info = await action(local)
    fake.page.setState({ onlineVault: null })
    return info.root
  })
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(beforeSeal) })
  return { startRound }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('window', {})
  fake.page.setState({ onlineVault: null })
  fake.raw.setState({ v2: null })
  useOnlineLanding.setState({ progress: null })
  fake.get.mockResolvedValue(completedReply)
  fake.run.mockResolvedValue({ ok: true })
  fake.wait.mockImplementation(() => new Promise<void>(() => {}))
  fake.seal.mockResolvedValue(sealReceipt)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('F5 waits for the post-seal round after Extend acknowledges the request', async () => {
  mockExtendRun()
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(500)
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.release).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(4_000)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.hash).toHaveBeenCalledExactlyOnceWith(root, ['Note.md'])
  expect(fake.switchVault).toHaveBeenCalledExactlyOnceWith(root, {
    id: 'seal', ref, binding: { id: base.id, root, generation: base.generation }, round: { startedAt: 200, endedAt: 3_200 },
  })
  expect(fake.toast).toHaveBeenCalledOnce()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
})

it('F5 lets the in-flight pre-seal round finish and requests a new round', async () => {
  const engine = mockExtendRun()
  void engine.startRound(99)
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.release).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(5_500)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.switchVault).toHaveBeenCalledOnce()
  expect(fake.toast).toHaveBeenCalledOnce()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
})

it('F5 retries an acknowledged request that reached Extend while it was resolving', async () => {
  const engine = { resolving: false, closed: false, paused: false }
  mockExtendRun(engine)
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(50)
  engine.resolving = true
  await vi.advanceTimersByTimeAsync(2_000)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.release).not.toHaveBeenCalled()

  engine.resolving = false
  await vi.advanceTimersByTimeAsync(5_000)
  expect(fake.run.mock.calls).toEqual([[base.id, 'seal'], [base.id, 'seal']])
  expect(fake.switchVault).toHaveBeenCalledOnce()
  expect(fake.toast).toHaveBeenCalledOnce()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
})

it('F5 declines a retry before sealing when the local root has disappeared', async () => {
  mockExtendRun()
  fake.get.mockResolvedValue({ ok: true, value: status({
    ...base, lastRound: null, status: { ...base.status, phase: 'error', reason: 'root_missing' },
  }) })
  useOnlineLanding.setState({ progress: { ref, id: base.id, root, checking: false,
    result: { ready: false, unverified: false, mismatches: ['Note.md'], hidden: [] },
  } })

  retryOnlineLanding()
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.seal).not.toHaveBeenCalled()
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true, mismatches: [], hidden: [] } })
})

it.each([
  ['error', 'root_missing'],
  ['error', 'root_renamed'],
  ['error', 'double_engine'],
  ['error', 'vault_moved_duplicate'],
  ['checking', 'vault_moving'],
  ['checking', 'move_in_progress'],
  ['paused', 'cloud_deleted'],
])('F5 releases immediately when a sealed binding reports %s / %s', async (phase, reason) => {
  mockExtendRun()
  fake.get.mockResolvedValueOnce({ ok: true, value: status(beforeSeal) }).mockResolvedValue({ ok: true, value: {
    mode: 'full', bindings: [{ ...base, lastRound: null, status: { ...base.status, phase, reason } }],
  } })

  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true, mismatches: [], hidden: [] } })
})

it.each(['fetch failed', 'default_scope_unavailable'] as const)('F5 still requests a round after a recoverable engine error (%s)', async (error) => {
  mockExtendRun()
  fake.get.mockResolvedValueOnce({ ok: true, value: status(beforeSeal) }).mockResolvedValueOnce({ ok: true, value: {
    mode: 'full', bindings: [{ ...beforeSeal, status: { ...base.status, phase: 'error', error,
      ...(error === 'default_scope_unavailable' ? { reason: error } : {}),
    } }],
  } })

  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(4_500)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.switchVault).toHaveBeenCalledOnce()
})

it.each([
  { title: 'uncertain writes', hidden: [] },
  { title: 'uncertain writes and dot paths', hidden: ['.cache/state'] },
])('F5 releases immediately when the seal reports $title', async ({ hidden }) => {
  mockExtendRun()
  fake.seal.mockResolvedValue({ id: 'seal', sealedAt: 100, receipts: [], hidden, uncertain: ['Note.md'] })

  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.get).toHaveBeenCalledOnce()
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true, mismatches: [], hidden } })
})

it.each(['closed', 'paused'] as const)('F5 releases the seal without cutting over if Extend stays %s', async (state) => {
  mockExtendRun({ resolving: false, closed: false, paused: false, [state]: true })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)
  expect(fake.release).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(115_000)
  expect(fake.run.mock.calls).toEqual([[base.id, 'seal'], [base.id, 'seal']])
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.toast).not.toHaveBeenCalled()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, mismatches: [], hidden: [] } })
})

it.each([
  { ok: false, error: 'state_unreadable' },
  { ok: true, value: status({ ...beforeSeal, generation: base.generation + 1 }) },
])('F5 stops polling when it loses proof of the binding (%j)', async (reply) => {
  mockExtendRun()
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(500)
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)

  fake.get.mockResolvedValue(reply)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it('F5 releases on timeout and ignores a late binding read', async () => {
  mockExtendRun()
  let reply!: (value: unknown) => void
  fake.get.mockResolvedValueOnce({ ok: true, value: status(beforeSeal) })
    .mockImplementationOnce(() => new Promise((resolve) => { reply = resolve }))
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, hidden: [] } })

  reply({ ok: true, value: status(beforeSeal) })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it.each(['first get', 'flush', 'drain', 'seal', 'hash', 'final get', 'queued switch'] as const)(
  'P1 deadline releases on time and ignores late %s',
  async (stage) => {
    mockExtendRun()
    fake.raw.setState({ v2: status(completed) })
    let finish!: (value: unknown) => void
    const stall = () => new Promise((resolve) => { finish = resolve })
    fake.get.mockResolvedValue(completedReply)
    // Later stages only get the 30 seconds remaining after the first read.
    if (stage !== 'first get') {
      fake.get.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(completedReply), 90_000)))
    }
    switch (stage) {
      case 'first get': fake.get.mockImplementationOnce(stall); break
      case 'flush': fake.flush.mockImplementationOnce(stall); break
      case 'drain': fake.drain.mockImplementationOnce(stall); break
      case 'seal': fake.seal.mockImplementationOnce(stall); break
      case 'hash':
        fake.seal.mockResolvedValueOnce({ ...sealReceipt, receipts: [...sealReceipt.receipts, { path: 'Other.md', fileId: 'other', seq: 1, hash }] })
        fake.hash.mockImplementationOnce(stall)
        break
      case 'final get': fake.get.mockResolvedValueOnce(completedReply).mockImplementationOnce(stall); break
      case 'queued switch': fake.switchFromOnline.mockImplementationOnce(async (action) => {
        await stall()
        return (await action(local))?.root ?? null
      }); break
    }

    trackOnlineDownload(ref, base.id, root)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(finish).toBeTypeOf('function')
    expect(useOnlineLanding.getState().progress?.checking).toBe(true)
    expect(fake.release).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(fake.unlock).toHaveBeenCalledOnce()
    expect(useOnlineLanding.getState().progress).toMatchObject({
      checking: false, result: { ready: false, unverified: true, mismatches: [] },
    })
    const sealed = stage === 'hash' || stage === 'final get' || stage === 'queued switch'
    expect(fake.release.mock.calls).toEqual(sealed ? [['seal']] : [])
    const getsAtTimeout = fake.get.mock.calls.length
    finish(stage === 'seal' ? sealReceipt : stage === 'hash' ? [hash] : completedReply)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fake.get).toHaveBeenCalledTimes(getsAtTimeout)
    expect(fake.seal.mock.calls).toEqual(sealed || stage === 'seal' ? [[ref, { bindingId: base.id, root, deadlineAt: 120_100 }]] : [])
    expect(fake.release.mock.calls).toEqual(sealed || stage === 'seal' ? [['seal']] : [])
    if (stage === 'hash') expect(fake.hash).toHaveBeenCalledExactlyOnceWith(root, ['Note.md'])
    expect(fake.run).not.toHaveBeenCalled()
    expect(fake.switchVault).not.toHaveBeenCalled()
    expect(fake.toast).not.toHaveBeenCalled()
    expect(fake.page.getState().onlineVault).toBe(ref)
  },
)

it.each([
  'root_missing', 'root_renamed', 'double_engine', 'vault_moving',
  'vault_moved_duplicate', 'move_in_progress', 'cloud_deleted',
] as const)('P1 stops during a hash when the monitor sees %s', async (reason) => {
  mockExtendRun()
  startOnlineLandingMonitor()
  fake.raw.setState({ v2: status(completed) })
  fake.get.mockResolvedValue(completedReply)
  let finishHash!: (value: string[]) => void
  fake.hash.mockImplementationOnce(() => new Promise((resolve) => { finishHash = resolve }))

  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.hash).toHaveBeenCalledOnce()
  expect(fake.raw.getState().v2?.bindings[0].status.reason).toBeUndefined()
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)

  fake.raw.setState({ v2: status({ ...completed, status: { ...base.status, reason } }) })
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(useOnlineLanding.getState().progress).toMatchObject({
    checking: false, result: { ready: false, unverified: true, mismatches: [] },
  })

  finishHash([hash])
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.get).toHaveBeenCalledTimes(2)
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.release).toHaveBeenCalledOnce()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it('P1 stops a dispatched commit when the monitor sees a blocker before the host accepts it', async () => {
  mockExtendRun()
  startOnlineLandingMonitor()
  fake.raw.setState({ v2: status(completed) })
  fake.get.mockResolvedValue(completedReply)
  let rejectSwitch!: (error: Error) => void
  fake.switchVault.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSwitch = reject }))
  fake.release.mockImplementationOnce(async () => rejectSwitch(new Error('vault-scope-changed')))
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.switchVault).toHaveBeenCalledOnce()
  expect(fake.release).not.toHaveBeenCalled()

  fake.raw.setState({ v2: status({ ...completed, status: { ...base.status, reason: 'double_engine' } }) })
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.toast).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true } })
})

it('P1 host release drops the queued G4 switch before the queue advances', async () => {
  mockExtendRun()
  fake.raw.setState({ v2: status(completed) })
  fake.get.mockResolvedValue(completedReply)
  let releaseFromMain!: () => void
  let leaveQueue!: () => void
  fake.wait.mockReturnValueOnce(new Promise<void>((resolve) => { releaseFromMain = resolve }))
  fake.switchFromOnline.mockImplementationOnce(async (action) => {
    await new Promise<void>((resolve) => { leaveQueue = resolve })
    return (await action(local))?.root ?? null
  })
  // A second release IPC reply must not be needed to unlock after the wait has resolved.
  fake.release.mockReturnValueOnce(new Promise<void>(() => {}))
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.switchFromOnline).toHaveBeenCalledOnce()
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)
  expect(fake.unlock).not.toHaveBeenCalled()

  releaseFromMain()
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true } })
  expect(fake.switchFromOnline.mock.calls[0][2]).toMatchObject({ aborted: true })
  leaveQueue()
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.toast).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it('P1 a sealed run rejected by main stops the check before its release notification', async () => {
  mockExtendRun()
  fake.get.mockResolvedValue({ ok: true, value: status(beforeSeal) })
  fake.run.mockResolvedValueOnce({ ok: false, error: 'vault-scope-changed' })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, unverified: true } })
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchVault).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it('P1 rejects a changed round end time after hashing', async () => {
  mockExtendRun()
  fake.raw.setState({ v2: status(completed) })
  fake.get.mockResolvedValueOnce(completedReply).mockResolvedValueOnce(completedReply).mockResolvedValueOnce({
    ok: true, value: status({ ...completed, lastRound: { ...completed.lastRound, endedAt: 104 } }),
  })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.hash).toHaveBeenCalledOnce()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(useOnlineLanding.getState().progress?.result).toMatchObject({ ready: false, unverified: true })
})

it('P1 releases the seal and stays online when the host rejects the queued commit', async () => {
  mockExtendRun()
  fake.raw.setState({ v2: status(completed) })
  fake.get.mockResolvedValue(completedReply)
  fake.switchVault.mockRejectedValue(new Error('vault-scope-changed'))
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.switchVault).toHaveBeenCalledOnce()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.toast).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress?.result).toMatchObject({ ready: false, unverified: true })
})

it.each([
  { title: 'requests a round when Extend reports no completed round', lastRound: null, requests: 1 },
  { title: 'keeps the library online when Extend does not expose round evidence', lastRound: undefined, requests: 0 },
])('F5 $title', async ({ lastRound, requests }) => {
  mockExtendRun()
  fake.get.mockResolvedValueOnce({ ok: true, value: status(beforeSeal) })
    .mockResolvedValueOnce({ ok: true, value: status({ ...base, lastRound }) })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(4_500)
  expect(fake.run).toHaveBeenCalledTimes(requests)
  expect(fake.switchVault).toHaveBeenCalledTimes(requests)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
})

it('F5 monitors only the paired library, releases after mismatch, and retries through G4', async () => {
  vi.useFakeTimers()
  startOnlineLandingMonitor()
  const wrong = { ...base, target: { ...base.target, vaultId: 'other' }, firstRound: 'pair' as const }
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(wrong) })
  expect(useOnlineLanding.getState().progress).toBeNull()
  fake.raw.setState({ v2: status({ ...base, firstRound: 'pair' }) })
  expect(useOnlineLanding.getState().progress).toBeNull()
  trackOnlineDownload(ref, base.id, root)
  expect(fake.seal).not.toHaveBeenCalled()
  fake.hash.mockResolvedValueOnce([differentHash]).mockResolvedValue([hash])
  fake.get.mockResolvedValue({ ok: true, value: status(beforeSeal) })
  fake.run.mockImplementation(async () => {
    fake.get.mockResolvedValue({ ok: true, value: status(completed) })
    return { ok: true }
  })
  fake.switchVault.mockResolvedValue({ root })
  fake.switchFromOnline.mockImplementation(async (action) => {
    const info = await action(local)
    fake.page.setState({ onlineVault: null })
    return info.root
  })
  fake.raw.setState({ v2: status(completed) })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md'])
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.release).toHaveBeenCalledWith('seal')
  fake.get.mockResolvedValue({ ok: true, value: status(beforeSeal) })
  retryOnlineLanding()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fake.run).toHaveBeenCalledTimes(2)
  expect(fake.toast).toHaveBeenCalledOnce()
  expect(fake.switchVault).toHaveBeenCalledExactlyOnceWith(root, {
    id: 'seal', ref, binding: { id: base.id, root, generation: base.generation }, round: { startedAt: 102, endedAt: 103 },
  })
  const order = [fake.flush, fake.seal, fake.run, fake.hash, fake.release].map((fn) => fn.mock.invocationCallOrder[0])
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(fake.release).toHaveBeenCalledTimes(2)
  expect(useOnlineLanding.getState().progress).toBeNull()
})

it('review 8 drops a failed check only when a valid full status confirms the binding was removed', async () => {
  startOnlineLandingMonitor()
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(completed) })
  fake.hash.mockResolvedValue([differentHash])
  trackOnlineDownload(ref, base.id, root)
  await vi.waitFor(() => expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md']))
  fake.raw.setState({ v2: null })
  expect(useOnlineLanding.getState().progress?.result?.mismatches).toEqual(['Note.md'])
  fake.raw.setState({ v2: { mode: 'full', bindings: [] } })
  expect(useOnlineLanding.getState().progress).toBeNull()
  retryOnlineLanding()
  expect(fake.seal).toHaveBeenCalledOnce()
})

it('F5 releases immediately with only dot paths and reports no other verification failure', async () => {
  mockExtendRun()
  fake.seal.mockResolvedValue({ id: 'seal', sealedAt: 100, receipts: [], hidden: ['.settings'], uncertain: [] })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(fake.get).toHaveBeenCalledOnce()
  expect(fake.run).not.toHaveBeenCalled()
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
  expect(useOnlineLanding.getState().progress).toMatchObject({
    checking: false, result: { ready: false, unverified: false, mismatches: [], hidden: ['.settings'] },
  })
})

it('F5 reports an unverified result when the round request fails without dot paths', async () => {
  mockExtendRun()
  fake.run.mockResolvedValue({ ok: false, error: 'failed' })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(useOnlineLanding.getState().progress).toMatchObject({
    checking: false, result: { ready: false, unverified: true, mismatches: [], hidden: [] },
  })
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it.each(['during a run request', 'between polls', 'during a binding read'] as const)('F5 stops waiting for a sync round when main releases the seal %s', async (when) => {
  vi.useFakeTimers()
  let releaseSeal!: () => void
  let finishWork: (() => void) | undefined
  fake.wait.mockReturnValue(new Promise<void>((resolve) => { releaseSeal = resolve }))
  const preSealReply = { ok: true, value: status(beforeSeal) }
  fake.get.mockResolvedValue(preSealReply)
  if (when === 'during a run request') {
    fake.run.mockImplementationOnce(() => new Promise((resolve) => { finishWork = () => resolve({ ok: true }) }))
  }
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(completed) })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')

  if (when === 'during a binding read') {
    fake.get.mockImplementationOnce(() => new Promise((resolve) => { finishWork = () => resolve(preSealReply) }))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(finishWork).toBeDefined()
  } else {
    await vi.advanceTimersByTimeAsync(500)
  }
  expect(useOnlineLanding.getState().progress?.checking).toBe(true)
  const reads = fake.get.mock.calls.length
  releaseSeal()
  await vi.advanceTimersByTimeAsync(0)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, mismatches: [] } })
  expect(fake.wait).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  expect(fake.unlock).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)

  finishWork?.()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(fake.get).toHaveBeenCalledTimes(reads)
  expect(fake.run).toHaveBeenCalledExactlyOnceWith(base.id, 'seal')
  expect(fake.hash).not.toHaveBeenCalled()
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})

it('F5 stops checking receipts when main releases the seal during hashing', async () => {
  vi.useFakeTimers()
  let releaseSeal!: () => void
  let finishHash!: (hashes: string[]) => void
  fake.wait.mockReturnValue(new Promise<void>((resolve) => { releaseSeal = resolve }))
  fake.hash.mockReturnValueOnce(new Promise<string[]>((resolve) => { finishHash = resolve })).mockResolvedValue([hash])
  fake.seal.mockResolvedValue({
    id: 'seal', sealedAt: 100,
    receipts: [{ path: 'Note.md', fileId: 'file', seq: 1, hash }, { path: 'Other.md', fileId: 'other', seq: 2, hash }],
    hidden: [], uncertain: [],
  })
  fake.page.setState({ onlineVault: ref })
  fake.raw.setState({ v2: status(completed) })
  trackOnlineDownload(ref, base.id, root)
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.hash).toHaveBeenCalledExactlyOnceWith(root, ['Note.md'])

  releaseSeal()
  await vi.advanceTimersByTimeAsync(0)
  expect(useOnlineLanding.getState().progress).toMatchObject({ checking: false, result: { ready: false, mismatches: [] } })
  expect(fake.release).toHaveBeenCalledExactlyOnceWith('seal')
  finishHash([hash])
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.hash).toHaveBeenCalledExactlyOnceWith(root, ['Note.md'])
  expect(fake.switchFromOnline).not.toHaveBeenCalled()
  expect(fake.page.getState().onlineVault).toBe(ref)
})
