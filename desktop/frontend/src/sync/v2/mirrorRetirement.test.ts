// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { refreshMirrorRetirement, useMirrorRetirement, watchMirrorRetirement } from './mirrorRetirement'

const auth = vi.hoisted(() => ({ willChange: undefined as (() => void) | undefined }))
vi.mock('../../services/accountTransition', () => ({
  onAccountWillChange: (cb: () => void) => { auth.willChange = cb; return () => { auth.willChange = undefined } },
}))
vi.mock('../vaultSyncStore', async (load) => ({
  ...await load<typeof import('../vaultSyncStore')>(), ensureVaultSyncSubscribed: vi.fn(),
}))

function fixture() {
  let accountId: string | null = 'account-a'
  const invoke = vi.fn(async () => ({ ok: true, value: { mode: 'full', mirrorRetire: { phase: 'done' } } }) as unknown)
  let changed!: (change: { committed: boolean; loggedIn: boolean }) => void
  vi.stubGlobal('amadeusSync', {})
  vi.stubGlobal('tangu', {
    cloudInvoke: invoke,
    authStatus: async () => ({ loggedIn: !!accountId, accountId }),
    onAuthChanged: (cb: typeof changed) => { changed = cb; return () => {} },
  })
  return {
    invoke,
    commit: (id: string | null) => { accountId = id; changed({ committed: true, loggedIn: !!id }) },
    cancel: () => changed({ committed: false, loggedIn: true }),
    stop: watchMirrorRetirement(),
  }
}

afterEach(() => vi.unstubAllGlobals())

it.each(['ledger_unreadable', 'config_unreadable'])('P1-4 keeps confirmed done through %s but accepts real unpushed state', async (reason) => {
  const { invoke, stop } = fixture()
  try {
    await refreshMirrorRetirement()
    expect(useMirrorRetirement.getState().done).toBe(true)
    invoke.mockResolvedValueOnce({ ok: true, value: { mode: 'full', mirrorRetire: { phase: 'blocked', reason } } })
    await refreshMirrorRetirement()
    expect(useMirrorRetirement.getState()).toMatchObject({ done: true, failed: true })
    invoke.mockResolvedValueOnce({ ok: true, value: { mode: 'full', mirrorRetire: { phase: 'blocked', reason: 'unpushed' } } })
    await refreshMirrorRetirement()
    expect(useMirrorRetirement.getState()).toMatchObject({ done: false, failed: false })
  } finally { stop() }
})

it('P1-5 advances only for confirmed account changes and observes sign-out after the last view unmounts', async () => {
  const { stop, commit, cancel } = fixture()
  await refreshMirrorRetirement()
  const initial = useMirrorRetirement.getState().accountEpoch
  auth.willChange!()
  expect(useMirrorRetirement.getState()).toMatchObject({ accountEpoch: initial, transitioning: true })
  cancel()
  await refreshMirrorRetirement()
  expect(useMirrorRetirement.getState()).toMatchObject({ accountEpoch: initial, accountId: 'account-a', transitioning: false })
  stop()
  expect(useMirrorRetirement.getState().accountEpoch).toBe(initial)
  commit(null)
  await vi.waitFor(() => expect(useMirrorRetirement.getState()).toMatchObject({ accountId: null, accountEpoch: initial + 1 }))
  commit('account-b')
  await vi.waitFor(() => expect(useMirrorRetirement.getState()).toMatchObject({ accountId: 'account-b', accountEpoch: initial + 2 }))
})
