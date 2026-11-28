import { resetAssetUrlBuilder } from '@amadeus-shared/assets'
import { onlineVaultRoot, type AmadeusApi, type OnlineVaultRef, type VaultInfo } from '@amadeus-shared/ipc'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import type { CloudLibraryState } from '../../../../web/src/amadeus/cloudScope'
import { registerMessages, translate } from '../i18n'
import '../components/vaultLandingMessages'
import { useApp } from '../stores/appStore'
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
}

let current: Candidate | null = null
let queue: Promise<unknown> = Promise.resolve()
let installed = false
let changeGeneration = 0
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

export async function openDefaultOnlineVault(): Promise<boolean> {
  const status = await vaultSync.get()
  if (!status.ok || status.value.mode !== 'full' || status.value.onlineCapable !== true) return false
  const library = await defaultLibrary()
  const opened = library && await vaultSync.openOnline(library.id)
  if (!opened?.ok) useApp.getState().toast(translate('onlineVault.switchFailed'))
  return true
}

function displayRef(ref: OnlineVaultRef): string {
  return ref.name === 'My Vault' && ref.libraryId === ref.vaultId ? translate('amadeus.default.cloudNotes') : ref.name
}

function fallbackToast(name: string, root: string | null, account: boolean): void {
  if (main() && root) useApp.getState().toast(translate(account ? 'landing.toastAccount' : 'landing.toastOffline', { name, local: root.split(/[\\/]/).pop() ?? root }))
}

function onLibraryState(state: CloudLibraryState, ref: OnlineVaultRef): void {
  if (!main() || current?.ref !== ref) return
  if (state.kind === 'moved' && state.reopen) {
    void vaultSync.openOnline(state.to.libraryId).then((r) => {
      if (r.ok) useApp.getState().toast(translate('landing.toastMoved', { name: displayRef(ref) }))
      else useApp.getState().toast(translate('onlineVault.switchFailed'))
    })
  } else if (state.kind === 'deleted') {
    void defaultLibrary().then(async (lib) => {
      if (current?.ref !== ref) return
      const result = lib && lib.id !== ref.libraryId && await vaultSync.openOnline(lib.id)
      if (result && result.ok) useApp.getState().toast(translate('landing.toastDeleted', { name: displayRef(ref) }))
      else useApp.getState().toast(translate('onlineVault.switchFailed'))
    })
  }
}

async function prepare(ref: OnlineVaultRef): Promise<Candidate> {
  const port = window.tangu
  if (!port?.cloudInvoke || !port.onCloudVaultEvent) throw new Error('renderer_unsupported')
  const ctrl = new AbortController()
  const transport = createDesktopCloudTransport({ cloudInvoke: port.cloudInvoke, onCloudVaultEvent: port.onCloudVaultEvent }, ctrl.signal, () => {
    if (current?.ctrl === ctrl) void restoreDesktopOnlineAfterAccountChange(ctrl)
  })
  try {
    const response = await transport.fetch('GET', '/amadeus/libraries', { clientId: '' })
    const list = (response.json as { libraries?: LibraryInfo[] } | null)?.libraries
    if (response.status !== 200 || !Array.isArray(list)) throw new Error('switch_failed')
    const library = list.find((l) => l.id === ref.libraryId && l.vaultId === ref.vaultId && l.prefix === ref.prefix && !l.deleted)
    if (!library) throw new Error('library_not_found')
    const bridge = createCloudAmadeusBridge({
      apiBase: '', accountScope: ref.account, transport, signal: ctrl.signal, onAuthError: () => {},
      library: ref, rootPrefix: ref.prefix,
      excludePrefixes: library.kind === 'default' ? list.filter((l) => l.kind === 'legacy' && !l.deleted && l.vaultId === ref.vaultId).map((l) => l.prefix) : [],
      onLibraryState: (state) => onLibraryState(state, ref),
    })
    const info = await bridge.restoreVault()
    if (!info || info.root !== onlineVaultRoot(ref)) throw new Error('switch_failed')
    return { ref, ctrl, bridge, info }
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

async function installOnline(ref: OnlineVaultRef, requestId?: string, persist = false, isLatest = () => true): Promise<void> {
  const shell = getBridgeShell(window)!
  const local = shell.local
  const candidate = await prepare(ref)
  const previous = current
  const body = document.body
  const inert = body.inert
  body.inert = true
  let release: (() => void) | undefined
  let replaced = false
  try {
    await flushAllScopes(true)
    release = shell.hold()
    await shell.drain()
    if (!isLatest()) throw new Error('vault-scope-changed')
    shell.replace(candidate.bridge)
    replaced = true
    if (main()) {
      await local.onlineOpened!(ref)
      if (persist) await local.activeVaultSet!(ref, requestId)
    }
    refreshDocuments()
    current = candidate
    previous?.ctrl.abort()
    candidate.bridge.activate()
    release()
    release = undefined
    await store().mountVault(candidate.info, 'cloud', ref)
  } catch (error) {
    if (current !== candidate) {
      candidate.ctrl.abort()
      if (replaced) {
        shell.replace(previous?.bridge ?? local)
        if (main()) await local.onlineOpened?.(previous?.ref ?? null).catch(() => {})
      }
    }
    throw error
  } finally {
    release?.()
    body.inert = inert
  }
}

type LocalAction = (api: AmadeusApi) => Promise<VaultInfo | null>
async function installLocal(action: LocalAction, flush = true): Promise<string | null> {
  const shell = getBridgeShell(window)!
  const local = shell.local
  const body = document.body
  const inert = body.inert
  body.inert = true
  let release: (() => void) | undefined
  try {
    if (flush) await flushAllScopes(true)
    release = shell.hold()
    await shell.drain()
    const info = await action(local)
    if (!info) return null
    refreshDocuments()
    shell.replace(local)
    const previous = current
    current = null
    previous?.ctrl.abort()
    resetAssetUrlBuilder()
    if (main()) await local.onlineOpened?.(null)
    release()
    release = undefined
    await store().mountVault(info, 'local')
    return info.root
  } finally {
    release?.()
    body.inert = inert
  }
}

export function switchFromOnline(action: LocalAction): Promise<string | null> {
  return enqueue(() => installLocal(action))
}

export async function returnToLocalVault(): Promise<void> {
  const shell = getBridgeShell(window)
  try {
    const rows = await shell?.local.listVaults?.()
    const parked = rows?.find((row) => row.current && row.exists)
    if (!parked) throw new Error('vault-missing')
    await switchFromOnline((local) => local.switchVault!(parked.root))
  }
  catch { useApp.getState().toast(translate('onlineVault.switchFailed')) }
}

export function restoreDesktopOnlineAfterAccountChange(expected?: AbortController): Promise<void> {
  return enqueue(async () => {
    const previous = current
    if (!previous || (expected && previous.ctrl !== expected)) return
    // The credential barrier already flushed this window. An old bridge must not send any further writes.
    try {
      const root = await installLocal((local) => local.restoreVault(true), false)
      fallbackToast(displayRef(previous.ref), root, true)
    } catch {
      useApp.getState().toast(translate('onlineVault.switchFailed'))
    }
  })
}

/** Called before plug-in activation and workspace rendering in every desktop window. */
export async function startDesktopOnlineVault(): Promise<void> {
  const shell = getBridgeShell(window)
  if (installed || !shell?.local.activeVaultGet) return
  installed = true
  const local = shell.local
  const capable = !!(window.tangu?.onCloudVaultEvent && window.tangu?.cloudInvoke && local.onlineOpened && local.activeVaultSet && local.onOpenOnline)
  local.onActiveVaultChanged?.(({ ref }) => {
    // The main window performs every online open itself. A delayed echo must not reopen a former vault.
    if (ref && main()) return
    const generation = ++changeGeneration
    void enqueue(async () => {
      if (generation !== changeGeneration) return
      if (!ref) {
        if (current) await installLocal((api) => api.restoreVault(true))
      } else if (capable && (ref.account !== current?.ref.account || ref.libraryId !== current.ref.libraryId || ref.vaultId !== current.ref.vaultId || ref.prefix !== current.ref.prefix)) {
        await installOnline(ref, undefined, false, () => generation === changeGeneration)
      }
    }).catch(() => {
      if (generation === changeGeneration) useApp.getState().toast(translate('onlineVault.switchFailed'))
    })
  })
  if (main() && capable) {
    local.onOpenOnline!(({ ref, requestId }) => {
      void enqueue(() => installOnline(ref, requestId, true)).catch((e) => {
        local.openOnlineResult?.({ requestId, ok: false, code: /\baccount_changed$/.test((e as Error)?.message ?? '') ? 'account_changed' : 'switch_failed' })
      })
    })
    local.onlineCapable?.()
  }
  await enqueue(async () => {
    let requested: OnlineVaultRef | null = null
    let fallbackName: string | undefined
    try {
      const saved = await local.activeVaultGet!()
      fallbackName = saved.fallback?.name === 'My Vault' ? translate('amadeus.default.cloudNotes') : saved.fallback?.name
      requested = saved.ref
      let migrate = false
      if (!requested && !saved.fallback && main() && capable && local.activeVaultMigrate) {
        const status = await vaultSync.get()
        migrate = status.ok && status.value.mode === 'full' && status.value.onlineCapable === true
      }
      if (migrate) requested = await local.activeVaultMigrate?.() ?? null
      if (requested && capable) {
        // Park the local host on its existing root so host-only channels keep their local context.
        if (main()) await local.restoreVault(true).catch(() => null)
        await installOnline(requested, undefined, migrate)
        return
      }
    } catch { /* The config or online vault could not be read. Local restore owns its strict fallback. */ }
    if (main()) await local.onlineOpened?.(null).catch(() => {})
    if (requested || fallbackName) {
      await store().restoreVault({ attachOnly: !main() })
      fallbackToast(fallbackName ?? displayRef(requested!), store().vaultRoot, !!fallbackName)
    }
  })
}
