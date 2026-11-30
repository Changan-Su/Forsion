// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { usePageStore } from './store/pageStore'
import { refreshMirrorRetirement, useMirrorRetirement, watchMirrorRetirement } from '../sync/v2/mirrorRetirement'
import { receivedShareOnlineTarget } from './openReceivedShare'

const wait = vi.hoisted(() => vi.fn())
vi.mock('./desktopOnlineVault', () => ({ waitForDesktopOnlineMount: wait }))
vi.mock('../sync/vaultSyncStore', async (load) => ({
  ...await load<typeof import('../sync/vaultSyncStore')>(), ensureVaultSyncSubscribed: vi.fn(),
}))

const share = {
  shareId: 'received-review', vaultId: 'before-split', path: 'Work/Notes/Review.md', localPath: 'Shared/Review.md',
  title: 'Review', ownerName: 'Test owner', role: 'viewer',
}
const currentShare = { ...share, vaultId: 'shared-notes', path: 'Notes/Review.md' }
const retirement = () => useMirrorRetirement.getState()
const initialPage = usePageStore.getState()

function mount(item = currentShare, ready = true) {
  const root = `cloud://${item.vaultId}`
  usePageStore.setState({
    vaultRoot: root, pages: [], files: ready ? [item.path] : [], filesPendingFor: ready ? null : root,
    onlineVault: { kind: 'online', account: 'a'.repeat(64), vaultId: item.vaultId, libraryId: item.vaultId, prefix: 'Amadeus/', name: 'Work' },
  })
  return root
}

function fixture({ listed = [currentShare], error, done = true }: { listed?: typeof share[]; error?: string; done?: boolean } = {}) {
  const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
    if (channel === 'cloudvault:fetch') return { status: 200, accountGeneration: 'generation', json: { items: listed } }
    if (channel === 'vaultsync:get') return { ok: true, value: { mode: 'full', mirrorRetire: { phase: 'done' } } }
    if (channel === 'vaultsync:openOnline') return error ? { ok: false, error } : { ok: true }
    throw Error('unknown channel')
  })
  vi.stubGlobal('tangu', { cloudInvoke: invoke, onCloudVaultEvent: () => () => {} })
  vi.stubGlobal('amadeusSync', {})
  useMirrorRetirement.setState({ done, transitioning: false })
  return invoke
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  usePageStore.setState(initialPage)
  useMirrorRetirement.setState({ done: undefined, transitioning: false })
})

it('B19 passes the shared vault ID to the online opener after retirement and keeps the old failure result', async () => {
  const invoke = fixture({ error: 'offline' })
  expect(await receivedShareOnlineTarget(share)).toBe(false)
  expect(invoke.mock.calls).toEqual([
    ['cloudvault:fetch', 'GET', '/amadeus/shared-with-me', expect.anything()],
    ['vaultsync:openOnline', { libraryId: currentShare.vaultId }],
  ])
  expect(wait).not.toHaveBeenCalled()
})

it('B19 leaves the legacy mirror request to the caller before retirement', async () => {
  const invoke = fixture({ done: false })
  expect(await receivedShareOnlineTarget(share)).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
})

it('P1-3 hands a known local path to the strict compatibility route on a failed first read', async () => {
  const invoke = fixture()
  useMirrorRetirement.setState({ done: undefined })
  invoke.mockResolvedValue({ ok: false, error: 'failed' })
  expect(await receivedShareOnlineTarget(share)).toBeNull()
  expect(await receivedShareOnlineTarget({ shareId: share.shareId })).toBe(false)
  expect(invoke.mock.calls).toEqual([['vaultsync:get', undefined], ['vaultsync:get', undefined]])
})

it('P1-5 completes a shared open when the online mount removes the last observer', async () => {
  fixture()
  const stop = watchMirrorRetirement()
  await refreshMirrorRetirement()
  const before = retirement().accountEpoch
  const root = mount()
  wait.mockImplementation(async () => { stop(); return true })
  expect(await receivedShareOnlineTarget(share)).toMatchObject({ root, path: currentShare.path })
  expect(retirement().accountEpoch).toBe(before)
})

it('P1-6 opens a moved share by its share ID and checks the current vault and path', async () => {
  const invoke = fixture({ listed: [{ ...share, shareId: 'another-share' }, currentShare] })
  const root = mount()
  wait.mockResolvedValue(true)
  expect(await receivedShareOnlineTarget(share)).toMatchObject({ root, path: currentShare.path })
  expect(invoke).toHaveBeenLastCalledWith('vaultsync:openOnline', { libraryId: currentShare.vaultId })
  expect(wait).toHaveBeenCalledExactlyOnceWith({ vaultId: currentShare.vaultId, libraryId: currentShare.vaultId, prefix: 'Amadeus/' })
})

it('P1-6 treats a missing share ID as unknown and never opens the old vault', async () => {
  const invoke = fixture({ listed: [{ ...share, shareId: 'different' }] })
  expect(await receivedShareOnlineTarget(share)).toBe(false)
  expect(invoke.mock.calls).toEqual([['cloudvault:fetch', 'GET', '/amadeus/shared-with-me', expect.anything()]])
  expect(wait).not.toHaveBeenCalled()
})

it('P1-7 refreshes the pending file list before opening an existing shared file', async () => {
  const board = { ...currentShare, path: 'Board.excalidraw.md' }
  fixture({ listed: [board] })
  const root = mount(board, false)
  wait.mockResolvedValue(true)
  const refresh = vi.fn(async () => { usePageStore.setState({ files: [board.path], filesPendingFor: null }) })
  usePageStore.setState({ refreshStructure: refresh })
  const result = await receivedShareOnlineTarget(share)
  expect(result).toMatchObject({ root, path: board.path })
  expect(result && result.isCurrent()).toBe(true)
  expect(refresh).toHaveBeenCalledOnce()
  mount(board) // Same root and path, but a different mount.
  expect(result && result.isCurrent()).toBe(false)
})

it('P1-7 declines a ready file result after an account or mount change during the refresh', async () => {
  const board = { ...currentShare, path: 'Board.excalidraw.md' }
  fixture({ listed: [board] })
  mount(board, false)
  wait.mockResolvedValue(true)
  const refresh = vi.fn(async () => {
    useMirrorRetirement.setState({ accountEpoch: retirement().accountEpoch + 1 })
    mount(board)
  })
  usePageStore.setState({ refreshStructure: refresh })
  expect(await receivedShareOnlineTarget(share)).toBe(false)
  expect(refresh).toHaveBeenCalledOnce()
})

it('B19 refuses a path missing from an already loaded vault', async () => {
  fixture()
  mount({ ...currentShare, path: 'Different.md' })
  wait.mockResolvedValue(true)
  expect(await receivedShareOnlineTarget(share)).toBe(false)
})
