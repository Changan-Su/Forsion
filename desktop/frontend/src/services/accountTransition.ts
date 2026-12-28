import { vaultKindOf } from '@amadeus/store/vaultKind'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { holdInteraction } from './interactionLock'

const willChange = new Set<() => void>()
/** Runs as a switch starts. Use this, not a second `onAuthWillChange`: the host takes the first ack as final. */
export function onAccountWillChange(cb: () => void): () => void {
  willChange.add(cb)
  return () => { willChange.delete(cb) }
}

/** The host waits for every window before changing credentials or the cloud vault. */
export function installAccountTransition(): () => void {
  if (!window.tangu?.onAuthWillChange) return () => {}
  let prepared: { cloud: boolean; online: OnlineVaultRef | null } | undefined
  let unlock: (() => void) | undefined
  let version = 0
  let restoring: Promise<void> = Promise.resolve()
  let disposed = false
  const release = (): void => { unlock?.(); unlock = undefined }
  const offPrepare = window.tangu.onAuthWillChange(async () => {
    willChange.forEach((cb) => { try { cb() } catch { /* one listener cannot stop the switch */ } })
    const request = ++version
    prepared = undefined
    unlock ??= holdInteraction()
    try {
      await restoring
      if (request !== version || disposed || !window.amadeus) return
      const { flushAllScopes, usePageStore } = await import('../amadeus/store/pageStore')
      const previous = usePageStore.getState()
      if (vaultKindOf(previous) === 'online') await flushAllScopes(true, { retainOnlineDb: true })
      else await flushAllScopes(true)
      if (request !== version || disposed) return
      const current = usePageStore.getState()
      if (current.vaultRoot !== previous.vaultRoot || current.onlineVault !== previous.onlineVault) throw new Error('vault-scope-changed')
      prepared = { cloud: vaultKindOf(current) !== 'local', online: current.onlineVault ?? null }
    } catch (error) {
      if (request === version) release()
      throw error
    }
  })
  const offChanged = window.tangu.onAuthChanged?.((info) => {
    const request = ++version
    const saved = prepared
    prepared = undefined
    if (info.committed === false || (!saved?.cloud && info.committed !== true)) {
      void restoring.finally(() => { if (request === version) release() })
      return
    }
    restoring = restoring.then(async () => {
      const { usePageStore, resetAllScopeDocs, invalidateVaultRestore } = await import('../amadeus/store/pageStore')
      if (disposed || request !== version) return
      const online = usePageStore.getState().onlineVault
      if (online) {
        const { restoreDesktopOnlineAfterAccountChange } = await import('../amadeus/desktopOnlineVault')
        await restoreDesktopOnlineAfterAccountChange({ saved: saved?.online ?? undefined })
      } else if (saved?.cloud) {
        const { retireAllUnifiedScopes } = await import('../amadeus/unified/lifecycle')
        retireAllUnifiedScopes()
        resetAllScopeDocs()
        invalidateVaultRestore()
        usePageStore.setState({ vaultRoot: null, pages: [], folders: [], files: [], icons: {} })
        await usePageStore.getState().restoreVault()
      } else return
      await usePageStore.getState().initVaultSide()
    }).catch((error) => console.error('[auth] Cannot restore vault after account change:', error))
      .finally(() => { if (request === version) release() })
  })
  return () => { disposed = true; ++version; offPrepare(); offChanged?.(); release() }
}
