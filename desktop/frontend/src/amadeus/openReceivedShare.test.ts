// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { usePageStore } from './store/pageStore'
import { useMirrorRetirement } from '../sync/v2/mirrorRetirement'
import { receivedShareOnlineTarget } from './openReceivedShare'

const wait = vi.hoisted(() => vi.fn())
vi.mock('./desktopOnlineVault', () => ({ waitForDesktopOnlineMount: wait }))

const share = { vaultId: 'shared-notes', path: 'Notes/Review.md', localPath: 'Shared/Review.md' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  useMirrorRetirement.setState({ done: undefined })
})

it('B19 passes the shared vault ID to the online opener after retirement and keeps the old failure result', async () => {
  const invoke = vi.fn(async () => ({ ok: false, error: 'offline' }))
  vi.stubGlobal('tangu', { cloudInvoke: invoke })
  vi.stubGlobal('amadeusSync', {})
  useMirrorRetirement.setState({ done: true })
  expect(await receivedShareOnlineTarget(share)).toBe(false)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('vaultsync:openOnline', { libraryId: share.vaultId })
  expect(wait).not.toHaveBeenCalled()
})

it('B19 leaves the legacy mirror request to the caller until retirement is confirmed', async () => {
  const invoke = vi.fn()
  vi.stubGlobal('tangu', { cloudInvoke: invoke })
  vi.stubGlobal('amadeusSync', {})
  useMirrorRetirement.setState({ done: false })
  expect(await receivedShareOnlineTarget(share)).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
})

it('B19 gives callers only a note path present in the mounted target vault', async () => {
  const previous = usePageStore.getState()
  vi.stubGlobal('tangu', { cloudInvoke: vi.fn().mockResolvedValue({ ok: true }) })
  vi.stubGlobal('amadeusSync', {})
  useMirrorRetirement.setState({ done: true })
  wait.mockResolvedValue(true)
  try {
    const root = 'cloud://shared-notes'
    usePageStore.setState({
      vaultRoot: root, pages: [share.path], files: [],
      onlineVault: { kind: 'online', account: 'a'.repeat(64), vaultId: share.vaultId, libraryId: share.vaultId, prefix: 'Amadeus/', name: 'Work' },
    })
    expect(await receivedShareOnlineTarget(share)).toEqual({ root, path: share.path })
    expect(await receivedShareOnlineTarget({ ...share, path: 'Missing.md' })).toBe(false)
  } finally {
    usePageStore.setState(previous)
  }
})
