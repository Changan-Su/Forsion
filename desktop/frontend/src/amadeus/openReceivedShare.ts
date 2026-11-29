import { onlineVaultRoot } from '@amadeus-shared/ipc'
import { usePageStore } from './store/pageStore'
import { waitForDesktopOnlineMount } from './desktopOnlineVault'
import { vaultSync } from '../sync/v2/client'
import { refreshMirrorRetirement, useMirrorRetirement } from '../sync/v2/mirrorRetirement'
import type { AmadeusSharedItem } from '../types'

type SharedTarget = { root: string; path: string }

/** null means use the compatibility route, false means the online route failed. */
export async function receivedShareOnlineTarget({ vaultId, path }: Pick<AmadeusSharedItem, 'vaultId' | 'path'>): Promise<SharedTarget | false | null> {
  if (!window.amadeusSync) return null
  const { accountEpoch, done } = useMirrorRetirement.getState()
  if (done === undefined) await refreshMirrorRetirement()
  const retirement = useMirrorRetirement.getState()
  if (retirement.accountEpoch !== accountEpoch) return false
  if (retirement.done === false) return null
  if (retirement.done !== true) return false

  const result = await vaultSync.openOnline(vaultId)
  if (!result.ok || !(await waitForDesktopOnlineMount({ vaultId, libraryId: vaultId, prefix: 'Amadeus/' }))) return false
  const state = usePageStore.getState()
  if (useMirrorRetirement.getState().accountEpoch !== accountEpoch || !state.vaultRoot
      || state.onlineVault?.vaultId !== vaultId || state.onlineVault.libraryId !== vaultId
      || state.vaultRoot !== onlineVaultRoot(state.onlineVault)
      || (!state.pages.includes(path) && !state.files.includes(path))) return false
  return { root: state.vaultRoot, path }
}
