import { sameOnlineLibrary } from '@amadeus-shared/onlineLanding'
import { resetAssetUrlBuilder } from '@amadeus-shared/assets'
import { onlineVaultRoot, type AmadeusApi, type OnlineVaultRef, type VaultInfo } from '@amadeus-shared/ipc'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import type { CloudLibraryState } from '../../../../web/src/amadeus/cloudScope'
import { holdInteraction } from '../services/interactionLock'
import { registerMessages, translate } from '../i18n'
import '../components/vaultLandingMessages'
import { useApp } from '../stores/appStore'
import { useSharedVault } from '../stores/sharedVaultStore'
import type { AmadeusSharedItem } from '../types'
import { readDesktopReceivedShares } from './desktopReceivedShares'
import { vaultSync } from '../sync/v2/client'
import type { LibraryInfo } from '../sync/v2/types'
import { windowKind } from '../windowKind'
import { getBridgeShell } from './bridgeShell'
import { createDesktopCloudTransport } from './desktopCloudTransport'
import { flushAllScopes, invalidateVaultRestore, resetAllScopeDocs, usePageStore } from './store/pageStore'
import { retireAllUnifiedScopes } from './unified/lifecycle'

registerMessages({
  'onlineVault.switchFailed': { zh: '没能切换智库，请重试。', en: 'Couldn’t switch vaults. Try again.' },
})

type Candidate = {
  ref: OnlineVaultRef
  ctrl: AbortController
  bridge: ReturnType<typeof createCloudAmadeusBridge>
  info: VaultInfo
  sharedItems: AmadeusSharedItem[]
}

let current: Candidate | null = null
let queue: Promise<unknown> = Promise.resolve()
let installed = false
let changeGeneration = 0
let pluginExtensions: string[] = []
let pluginExtensionsVersion = 0

async function readPluginExtensions(local: AmadeusApi): Promise<void> {
  const version = pluginExtensionsVersion
  const extensions = await local.pluginFileExtensions?.()
  if (extensions && version === pluginExtensionsVersion) pluginExtensions = extensions
}
const store = () => usePageStore.getState()
const main = () => windowKind() === 'main'

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const work = queue.then(run)
  queue = work.catch(() => {})
  return work
}

async function defaultLibrary(): Promise<LibraryInfo | undefined> {
  const result = await vaultSync.libraries()
  if (result.ok && !result.value.stale) return result.value.list.libraries.find((l) => l.kind === 'default' && !l.deleted)
}

const displayLibrary = (library: LibraryInfo) => library.kind === 'default' ? translate('amadeus.default.cloudNotes') : library.name

function switchFailed(name?: string): void {
  useApp.getState().toast(name ? translate('landing.toastSwitchFailed', { name }) : translate('onlineVault.switchFailed'))
}

export async function openDefaultOnlineVault(): Promise<boolean> {
  const status = await vaultSync.get()
  if (!status.ok || status.value.mode !== 'full' || status.value.onlineCapable !== true) return false
  const library = await defaultLibrary()
  const opened = library && await vaultSync.openOnline(library.id)
  if (!opened?.ok) switchFailed(library && displayLibrary(library))
  return true
}

function displayRef(ref: OnlineVaultRef): string {
  return ref.name === 'My Vault' && ref.libraryId === ref.vaultId ? translate('amadeus.default.cloudNotes') : ref.name
}

function fallbackToast(name: string, root: string | null, account: boolean): void {
  if (main() && root) useApp.getState().toast(translate(account ? 'landing.toastAccount' : 'landing.toastOffline', { name, local: root.split(/[\\/]/).pop() ?? root }))
}

function onLibraryState(state: CloudLibraryState, ref: OnlineVaultRef, libraries: readonly LibraryInfo[]): void {
  if (!main() || current?.ref !== ref) return
  if (state.kind === 'moved' && state.reopen) {
    void vaultSync.openOnline(state.to.libraryId).then((r) => {
      if (r.ok) useApp.getState().toast(translate('landing.toastMoved', { name: displayRef(ref) }))
      else if (current?.ref === ref) {
        const target = libraries.find((library) => library.id === state.to.libraryId && library.vaultId === state.to.vaultId && !library.deleted)
        switchFailed(target && displayLibrary(target))
      }
    })
  } else if (state.kind === 'deleted') {
    void defaultLibrary().then(async (lib) => {
      if (current?.ref !== ref) return
      const target = lib?.id === ref.libraryId ? undefined : lib
      const result = target && await vaultSync.openOnline(target.id)
      if (result && result.ok) useApp.getState().toast(translate('landing.toastDeleted', { name: displayRef(ref) }))
      else switchFailed(target && displayLibrary(target))
    })
  }
}

async function prepare(ref: OnlineVaultRef): Promise<Candidate> {
  const port = window.tangu
  if (!port?.cloudInvoke || !port.onCloudVaultEvent) throw new Error('renderer_unsupported')
  const ctrl = new AbortController()
  const transport = createDesktopCloudTransport({ cloudInvoke: port.cloudInvoke, onCloudVaultEvent: port.onCloudVaultEvent }, ctrl.signal, () => {
    if (current?.ctrl === ctrl) void restoreDesktopOnlineAfterAccountChange({ expected: ctrl })
  })
  try {
    const response = await transport.fetch('GET', '/amadeus/libraries', {})
    const list = (response.json as { libraries?: LibraryInfo[] } | null)?.libraries
    if (response.status !== 200 || !Array.isArray(list)) throw new Error('switch_failed')
    const library = list.find((l) => l.id === ref.libraryId && l.vaultId === ref.vaultId && l.prefix === ref.prefix && !l.deleted)
    let sharedItems: AmadeusSharedItem[] = []
    if (!library) {
      // The library list only contains owned vaults. Shared vaults must be verified on the pinned relay.
      if (ref.libraryId !== ref.vaultId || ref.prefix !== 'Amadeus/') throw new Error('library_not_found')
      sharedItems = (await readDesktopReceivedShares(transport)).filter((item) => item.vaultId === ref.vaultId)
      if (!sharedItems.length) throw new Error('library_not_found')
    }
    await readPluginExtensions(getBridgeShell(window)!.local)
    const bridge = createCloudAmadeusBridge({
      apiBase: '', accountScope: ref.account, transport, signal: ctrl.signal, onAuthError: () => {},
      library: ref, rootPrefix: ref.prefix, pluginExts: () => pluginExtensions,
      excludePrefixes: library?.kind === 'default' ? list.filter((l) => l.kind === 'legacy' && !l.deleted && l.vaultId === ref.vaultId).map((l) => l.prefix) : [],
      onLibraryState: (state) => onLibraryState(state, ref, list),
    })
    const info = await bridge.restoreVault()
    if (!info || info.root !== onlineVaultRoot(ref)) throw new Error('switch_failed')
    return { ref, ctrl, bridge, info, sharedItems }
  } catch (e) {
    ctrl.abort()
    throw e
  }
}

function refreshDocuments(): void {
  retireAllUnifiedScopes()
  resetAllScopeDocs()
  invalidateVaultRestore()
}

async function installOnline(ref: OnlineVaultRef, opts: { requestId?: string; version?: number; isLatest?: () => boolean } = {}): Promise<'mounted' | 'retry'> {
  const shell = getBridgeShell(window)!
  const local = shell.local
  const candidate = await prepare(ref)
  const previous = current
  const startup = main() && opts.version !== undefined
  const unlock = startup ? undefined : holdInteraction()
  let release: (() => void) | undefined
  let replaced = false
  let registered = false
  try {
    await flushAllScopes(true)
    release = shell.hold()
    await shell.drain()
    if (opts.isLatest?.() === false) throw new Error('vault-scope-changed')
    // Restoring the parked root can create a default vault. Wait for a verified online tree first.
    if (startup) {
      await local.restoreVault(true).catch(() => null)
      if (opts.isLatest?.() === false) throw new Error('vault-scope-changed')
    }
    const mount = await local.onlineLandingMounted?.(ref)
    if (mount?.state === 'waiting') {
      if (!local.onlineLandingWait) throw new Error('vault-scope-changed')
      candidate.ctrl.abort()
      await local.onlineLandingWait(mount.id)
      return 'retry'
    }
    registered = true
    shell.replace(candidate.bridge)
    replaced = true
    if (main()) {
      if (opts.version === undefined) await local.onlineOpened!(ref)
      else await local.onlineOpened!(ref, opts.version)
      if (opts.requestId) {
        if (opts.isLatest?.() === false) throw new Error('vault-scope-changed')
        await local.activeVaultSet!(ref, opts.requestId)
      }
    }
    if (opts.isLatest?.() === false) throw new Error('vault-scope-changed')
    refreshDocuments()
    current = candidate
    previous?.ctrl.abort()
    candidate.bridge.activate()
    release()
    release = undefined
    useSharedVault.setState({ onlineReceived: candidate.sharedItems.length ? { ref, items: candidate.sharedItems } : null })
    await store().mountVault(candidate.info, 'cloud', ref)
    return 'mounted'
  } catch (error) {
    if (current !== candidate) {
      candidate.ctrl.abort()
      if (registered) await local.onlineLandingMounted?.(previous?.ref ?? null).catch(() => {})
      if (replaced) {
        shell.replace(previous?.bridge ?? local)
        if (main()) await local.onlineOpened?.(previous?.ref ?? null).catch(() => {})
      }
    }
    throw error
  } finally {
    release?.()
    unlock?.()
  }
}

type LocalAction = (api: AmadeusApi) => Promise<VaultInfo | null>
async function installLocal(action: LocalAction, flush: 'strict' | 'saved' | 'expired' = 'strict', mirror?: true | string, expected?: OnlineVaultRef, signal?: AbortSignal): Promise<string | null> {
  const canStart = () => !signal?.aborted && (!expected || current?.ref === expected)
  if (!canStart()) return null
  const shell = getBridgeShell(window)!
  const local = shell.local
  const unlock = holdInteraction()
  let release: (() => void) | undefined
  let abort!: () => void
  const cancelled = signal && new Promise<void>((resolve) => { abort = resolve })
  signal?.addEventListener('abort', abort, { once: true })
  const beforeDispatch = (work: Promise<void>) => cancelled ? Promise.race([work, cancelled]) : work
  try {
    if (flush === 'expired') await beforeDispatch(flushAllScopes(true, { retainOnlineDb: true }))
    else if (flush === 'strict') await beforeDispatch(flushAllScopes(true))
    if (!canStart()) return null
    release = shell.hold()
    await beforeDispatch(shell.drain())
    if (!canStart()) return null
    const info = await action(local)
    if (!info) return null
    refreshDocuments()
    shell.replace(local)
    const previous = current
    current = null
    previous?.ctrl.abort()
    await local.onlineLandingMounted?.(null).catch(() => {})
    resetAssetUrlBuilder()
    if (main()) await local.onlineOpened?.(null)
    release()
    release = undefined
    useSharedVault.setState({ onlineReceived: null })
    await store().mountVault(info, mirror === true || mirror === info.root ? 'cloud' : 'local')
    return info.root
  } finally {
    signal?.removeEventListener('abort', abort)
    release?.()
    unlock()
  }
}

export function switchFromOnline(action: LocalAction, expected?: OnlineVaultRef, signal?: AbortSignal): Promise<string | null> {
  return enqueue(() => installLocal(action, 'strict', undefined, expected, signal))
}

/** openOnline acknowledges persistence before the renderer finishes mounting the new tree. */
export async function waitForDesktopOnlineMount(target: Pick<OnlineVaultRef, 'vaultId' | 'libraryId' | 'prefix'>): Promise<boolean> {
  await queue
  const ref = store().onlineVault
  return ref?.libraryId === target.libraryId && ref.vaultId === target.vaultId && ref.prefix === target.prefix
}

export async function holdDesktopLocalVaultForStop(root: string): Promise<(() => Promise<void>) | null> {
  const shell = getBridgeShell(window)
  const local = shell?.local
  if (!shell || !local?.holdLocalVaultForStop || !local.onlineLandingRelease) return null
  const unlock = holdInteraction()
  let held = false
  try {
    // The shared coordinator includes this window when it is actually mounted on the source root.
    const id = await local.holdLocalVaultForStop(root)
    if (!id) return null
    held = true
    return async () => {
      try { await local.onlineLandingRelease!(id) } finally { unlock() }
    }
  } finally {
    if (!held) unlock()
  }
}

export function switchToLegacyMirror(): Promise<string | null> {
  return enqueue(async () => {
    const status = await vaultSync.get()
    const phase = status.ok && status.value.mode === 'full' ? status.value.mirrorRetire?.phase : undefined
    if (phase === 'sealed' || phase === 'archived' || phase === 'done') return null
    return installLocal((local) => local.switchLegacyMirror?.() ?? Promise.resolve(null), 'strict', true)
  })
}

export async function returnToLocalVault(): Promise<void> {
  const shell = getBridgeShell(window)
  try {
    const rows = await shell?.local.listVaults?.()
    const parked = rows?.find((row) => row.current && row.exists)
    if (!parked) throw new Error('vault-missing')
    await switchFromOnline((local) => local.switchVault!(parked.root))
  }
  catch { switchFailed() }
}

export function restoreDesktopOnlineAfterAccountChange({ expected, saved }: { expected?: AbortController; saved?: OnlineVaultRef } = {}): Promise<void> {
  return enqueue(async () => {
    const previous = current
    if (!previous || (expected && previous.ctrl !== expected)) return
    // Use the save barrier only if this window confirmed it for this exact mount.
    try {
      const root = await installLocal((local) => local.restoreVault(true), saved === previous.ref ? 'saved' : 'expired')
      fallbackToast(displayRef(previous.ref), root, true)
    } catch {
      switchFailed()
    }
  })
}

/**
 * Only the main window with a confirmed online reference calls onOpening, before remote reads.
 * Without one, callers wait for the normal startup path. A failed online open falls back locally.
 * The promise settles after restoration and any switches queued during the background open.
 */
export async function startDesktopOnlineVault(onOpening?: () => void): Promise<void> {
  const shell = getBridgeShell(window)
  if (installed || !shell?.local.activeVaultGet) return
  installed = true
  const local = shell.local
  let releaseStartup: (() => void) | undefined
  const restoreLocal = (attachOnly: boolean, generation: number) => {
    if (!releaseStartup) return store().restoreVault({ attachOnly })
    // Only the restore itself may reach the parked bridge before the root and pages are published.
    return store().restoreVault({ attachOnly }, {
      read: () => local.restoreVault(attachOnly),
      current: () => generation === changeGeneration,
      published: releaseStartup,
    })
  }
  local.onPluginFileExtensionsChanged?.((extensions) => {
    pluginExtensionsVersion++
    pluginExtensions = extensions
    void enqueue(async () => {
      if (current && store().vaultRoot) await store().refreshStructure()
    }).catch(() => {})
  })
  const holds = new Map<string, () => void>()
  local.onOnlineLandingReleased?.((id) => {
    holds.get(id)?.()
    holds.delete(id)
  })
  local.onOnlineLandingPrepare?.((request) => {
    const { id } = request
    const stillMounted = () => request.kind === 'online' ? sameOnlineLibrary(current?.ref, request.ref)
      : !store().onlineVault && store().vaultRoot === request.root
    if (!stillMounted()) {
      void local.onlineLandingPrepared?.(id, false).catch(() => {})
      return
    }
    holds.set(id, holdInteraction())
    void flushAllScopes(true).then(() => shell.drain()).then(
      () => local.onlineLandingPrepared?.(id, stillMounted()),
      () => local.onlineLandingPrepared?.(id, false),
    ).catch(() => {
      holds.get(id)?.()
      holds.delete(id)
    })
  })
  const capable = !!(window.tangu?.onCloudVaultEvent && window.tangu?.cloudInvoke && local.onlineOpened && local.activeVaultSet && local.onOpenOnline)
  local.onActiveVaultChanged?.(({ ref, legacyMirrorRoot }) => {
    // The main window performs every online open itself. A delayed echo must not reopen a former vault.
    if (ref && main()) return
    const generation = ++changeGeneration
    let target = ref
    void enqueue(async () => {
      if (generation !== changeGeneration) return
      if (!ref) {
        if (current) await installLocal((api) => api.restoreVault(true), 'strict', legacyMirrorRoot)
        else if (releaseStartup) await restoreLocal(true, generation)
      } else if (capable && !sameOnlineLibrary(current?.ref, ref)) {
        const status = await vaultSync.get()
        if (!status.ok || status.value?.mode !== 'full' || generation !== changeGeneration) return
        while (target && !sameOnlineLibrary(current?.ref, target) && generation === changeGeneration) {
          if (await installOnline(target, { isLatest: () => generation === changeGeneration }) === 'mounted') return
          target = null
          target = (await local.activeVaultGet!()).ref
        }
        if (!target && current && generation === changeGeneration) await installLocal((api) => api.restoreVault(true))
      }
    }).catch(() => {
      if (generation === changeGeneration) switchFailed(target ? displayRef(target) : undefined)
    })
  })
  if (main() && capable) {
    local.onOpenOnline!(({ ref, requestId }) => {
      const generation = changeGeneration
      const isLatest = () => generation === changeGeneration
      void enqueue(async () => {
        if (!isLatest()) throw new Error('vault-scope-changed')
        await installOnline(ref, { requestId, isLatest })
      }).catch((e) => {
        local.openOnlineResult?.({ requestId, ok: false, code: /\baccount_changed$/.test((e as Error)?.message ?? '') ? 'account_changed' : 'switch_failed' })
      })
    })
    local.onlineCapable?.()
    // Bring up the app-wide monitor once, even when no editor is visible.
    if (local.onlineLandingSeal) {
      const monitor = import('../sync/v2/onlineLandingSwitch')
      void monitor.then(({ startOnlineLandingMonitor }) => startOnlineLandingMonitor()).catch(() => {})
      local.onOnlineLandingTracked?.(({ ref, bindingId, root }) => {
        void monitor.then(({ trackOnlineDownload }) => {
          const actual = store().onlineVault
          if (actual && sameOnlineLibrary(actual, ref)) trackOnlineDownload(actual, bindingId, root)
        }).catch(() => {})
      })
    }

  }
  const restore = enqueue(async () => {
    let waitedForSeal = false
    for (;;) {
      const generation = changeGeneration
      let requested: OnlineVaultRef | null = null
      let fallbackName: string | undefined
      try {
        const saved = await local.activeVaultGet!(true)
        fallbackName = saved.fallback?.name === 'My Vault' ? translate('amadeus.default.cloudNotes') : saved.fallback?.name
        requested = saved.ref
        let version = saved.selectionVersion
        if (capable && !saved.fallback) {
          const status = await vaultSync.get()
          if (!status.ok || status.value?.mode !== 'full') return
          if (!requested && main() && status.value.onlineCapable === true) {
            const migrated = await local.activeVaultMigrate?.(true)
            if (migrated) {
              requested = migrated.ref
              version = migrated.selectionVersion
            }
          }
          if (requested && (!main() || version !== undefined)) {
            if (main() && !releaseStartup) {
              releaseStartup = shell.holdStartup(ready)
              usePageStore.setState({ onlineVaultOpening: ready, vaultLoading: true })
              onOpening?.()
            }
            if (await installOnline(requested, { version, isLatest: () => generation === changeGeneration }) === 'mounted') {
              releaseStartup?.()
              return
            }
            waitedForSeal = true
            continue
          }
        }
      } catch { /* The config or online vault could not be read. Local restore owns its strict fallback. */ }
      if (main()) await local.onlineOpened?.(null).catch(() => {})
      if (generation === changeGeneration && (requested || fallbackName || waitedForSeal)) {
        await restoreLocal(!main(), generation)
        if (generation === changeGeneration && (requested || fallbackName)) fallbackToast(fallbackName ?? displayRef(requested!), store().vaultRoot, !!fallbackName)
      }
      return
    }
  })
  const ready: Promise<void> = restore.finally(async () => {
    if (!releaseStartup) return
    // A newer selection may already be queued behind this restore. Keep consumers waiting for its mount.
    let last
    do {
      last = queue
      await last
    } while (last !== queue)
    releaseStartup()
    releaseStartup = undefined
    usePageStore.setState({ onlineVaultOpening: undefined, vaultLoading: false })
  })
  return ready
}
