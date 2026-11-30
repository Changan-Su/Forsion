// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { usePageStore } from '../amadeus/store/pageStore'
import { useApp } from './appStore'
import { sharedEntryFor, useSharedVault } from './sharedVaultStore'

const initial = usePageStore.getState()
const share = {
  shareId: 'review', title: 'Review', role: 'viewer', ownerName: 'Test owner',
  vaultId: 'old', path: 'Work/Notes/Review.md', localPath: 'Shared/Owner/Review.md',
}
const moved = { ...share, vaultId: 'work', path: 'Notes/Review.md', items: ['Notes/Related.md'] }
const ref: OnlineVaultRef = {
  kind: 'online', account: 'a'.repeat(64), vaultId: 'work', libraryId: 'work', prefix: 'Amadeus/', name: 'Work',
}

afterEach(() => {
  usePageStore.setState(initial)
  useSharedVault.setState({ items: [], onlineReceived: null })
  vi.restoreAllMocks()
})

it('P1-8 uses the current online identity and wire paths, while legacy mirror links keep localPath', async () => {
  useSharedVault.setState({ items: [share], onlineReceived: { ref, items: [moved, share] } })
  const state = useSharedVault.getState()
  expect(sharedEntryFor(state, moved.path, ref)).toBe(moved)
  expect(sharedEntryFor(state, 'Notes/Related.fd/Child.md', ref)).toBe(moved)
  expect(sharedEntryFor(state, share.path, ref)).toBeNull()
  expect(sharedEntryFor(state, share.localPath, ref)).toBeNull()
  expect(sharedEntryFor(state, moved.path, { ...ref, account: 'b'.repeat(64) })).toBeNull()
  expect(sharedEntryFor(state, share.localPath)).toBe(share)
})

it('P1-8 keeps the outside-share toast instead of offering to create a note in the online vault', async () => {
  const toast = vi.fn()
  const previousToast = useApp.getState().toast
  useApp.setState({ toast })
  useSharedVault.setState({ items: [share], onlineReceived: { ref, items: [moved] } })
  usePageStore.setState({ vaultRoot: 'cloud://work', onlineVault: ref, pages: [moved.path], pendingWikiCreate: null })
  try {
    usePageStore.getState().openWikiLink('Private', moved.path)
    expect(usePageStore.getState().pendingWikiCreate).toBeNull()
    await vi.waitFor(() => expect(toast).toHaveBeenCalledExactlyOnceWith('Test owner 没有把这一页共享给你'))
  } finally {
    useApp.setState({ toast: previousToast })
  }
})
