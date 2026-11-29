import { onlineVaultRoot } from '@amadeus-shared/ipc'
import { usePageStore } from './store/pageStore'
import { waitForDesktopOnlineMount } from './desktopOnlineVault'
import { createDesktopCloudTransport } from './desktopCloudTransport'
import { readDesktopReceivedShares } from './desktopReceivedShares'
import { vaultSync } from '../sync/v2/client'
import { refreshMirrorRetirement, useMirrorRetirement } from '../sync/v2/mirrorRetirement'
import type { AmadeusSharedItem } from '../types'

type SharedTarget = { root: string; path: string; isCurrent(): boolean }

/** null means use the compatibility route, false means the online route failed. */
export async function receivedShareOnlineTarget(share: Pick<AmadeusSharedItem, 'shareId' | 'localPath'>): Promise<SharedTarget | false | null> {
  if (!window.amadeusSync) return null
  const { accountEpoch, done } = useMirrorRetirement.getState()
  const sameAccount = (): boolean => {
    const now = useMirrorRetirement.getState()
    return now.accountEpoch === accountEpoch && !now.transitioning
  }
  if (done === undefined) await refreshMirrorRetirement()
  if (!sameAccount()) return false
  const retirement = useMirrorRetirement.getState()
  if (retirement.done === false) return null
  if (retirement.done === undefined) return share.localPath ? null : false

  const port = window.tangu
  if (!share.shareId || !port?.cloudInvoke || !port.onCloudVaultEvent) return false
  const signal = new AbortController().signal
  const transport = createDesktopCloudTransport({ cloudInvoke: port.cloudInvoke, onCloudVaultEvent: port.onCloudVaultEvent }, signal, () => {})
  try {
    const matches = (await readDesktopReceivedShares(transport)).filter((item) => item.shareId === share.shareId)
    if (!sameAccount() || useMirrorRetirement.getState().done !== true || matches.length !== 1) return false
    const { vaultId, path } = matches[0]!
    const target = { vaultId, libraryId: vaultId, prefix: 'Amadeus/' }
    const result = await vaultSync.openOnline(vaultId)
    if (!result.ok || !(await waitForDesktopOnlineMount(target))) return false

    const root = onlineVaultRoot(target)
    const state = usePageStore.getState()
    const matchesMount = () => {
      const current = usePageStore.getState()
      return sameAccount() && current.vaultRoot === root && current.onlineVault === state.onlineVault
        && current.onlineVault?.vaultId === vaultId && current.onlineVault.libraryId === vaultId
        && current.onlineVault.prefix === target.prefix
    }
    if (!matchesMount()) return false
    if (state.filesPendingFor === root && !state.pages.includes(path) && !state.files.includes(path)) {
      await state.refreshStructure().catch(() => {})
    }
    const isCurrent = (): boolean => {
      if (!matchesMount()) return false
      const current = usePageStore.getState()
      return current.pages.includes(path) || current.files.includes(path)
    }
    return isCurrent() ? { root, path, isCurrent } : false
  } catch {
    return false
  }
}
