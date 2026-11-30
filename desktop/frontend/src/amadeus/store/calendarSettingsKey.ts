/** The account settings file uses the default library's relative paths.
 * Desktop binding identity survives a sync pause. Files are sent to the cloud
 * by the engine or Extend under their own consent checks.
 * Other libraries keep independent renderer mirrors. */
import { useSharedVault } from '../../stores/sharedVaultStore'
import { accountStorageId } from '../../services/engine/targets'
import type { LocalVaultRow } from '@amadeus-shared/ipc'
import { CHANNEL_MISSING, EXTEND_UNAVAILABLE, vaultSync, type VsResult } from '../../sync/v2/client'
import type { LibraryInfo, VaultSyncStatus } from '../../sync/v2/types'
import type { SettingsKey } from './calendarSettingsSync'

export interface KeyEnv {
  ownVaults(): string[]
  refreshOwnVaults(): void
  listVaults: (() => Promise<LocalVaultRow[]>) | null
  listLibraries?: () => Promise<Array<Pick<LibraryInfo, 'id' | 'kind' | 'vaultId'>>>
  bindingStatus?: () => Promise<VsResult<VaultSyncStatus>>
  account(): string | null
  unitPage: boolean
}

const UNKNOWN: SettingsKey = { kind: 'unknown' }
const LOCAL: SettingsKey = { kind: 'local' }
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
const samePath = (a: string, b: string): boolean => {
  const x = norm(a), y = norm(b)
  return x === y || (/^[a-z]:\//i.test(x) && x.toLowerCase() === y.toLowerCase())
}

export async function resolveCalendarSettingsKey(root: string, env: KeyEnv = defaultKeyEnv()): Promise<SettingsKey> {
  if (!root) return UNKNOWN
  if (env.unitPage) return LOCAL
  const acct = env.account()
  const sync = (): SettingsKey => acct && env.account() === acct ? { kind: 'sync', acct } : UNKNOWN
  if (root.startsWith('cloud://')) {
    const id = root.slice('cloud://'.length)
    if (id.includes('/')) return LOCAL // 原位置库有独立的根和相对路径
    if (env.listLibraries) {
      try {
        const libraries = await env.listLibraries()
        if (env.account() !== acct) return UNKNOWN
        const defaults = libraries.filter((library) => library.kind === 'default')
        const [library] = defaults
        if (defaults.length !== 1 || !library?.id || library.id !== library.vaultId) return UNKNOWN
        return library.id === id ? sync() : LOCAL
      } catch { return UNKNOWN }
    }
    const own = env.ownVaults()
    if (!own.length) { env.refreshOwnVaults(); return UNKNOWN }
    if (!own.includes(id)) return LOCAL
    return own.length === 1 ? sync() : UNKNOWN
  }
  if (!env.listVaults) return LOCAL
  let rows: unknown
  try { rows = await env.listVaults() } catch { return UNKNOWN }
  if (!Array.isArray(rows)) return UNKNOWN
  const cur = (rows as LocalVaultRow[]).find((r) => r && r.current === true)
  if (!cur) return LOCAL // 当前库不在本地清单里(托管的云端库等):不是同步库
  if (typeof cur.root !== 'string' || !samePath(cur.root, root)) return UNKNOWN // 刚换库那一拍,两边说的不是同一个库
  const pinned = (): SettingsKey => cur.pinned === true ? sync() : LOCAL
  if (cur.sync === true) return sync()
  if (!env.bindingStatus) return pinned()
  try {
    const r = await env.bindingStatus()
    if (env.account() !== acct) return UNKNOWN
    if (!r.ok) return r.error === CHANNEL_MISSING || r.error === EXTEND_UNAVAILABLE ? pinned() : UNKNOWN
    if (r.value.mode === 'compat') return r.value.compatReason === 'state-unreadable' ? UNKNOWN : pinned()
    if (r.value.mode !== 'full') return UNKNOWN
    const defaults = r.value.bindings.filter((b) => b.role === 'primary'
      && b.target.kind === 'penzor' && b.target.placement === 'default' && b.target.prefix === 'Amadeus/')
    const binding = defaults.find((b) => samePath(b.root, root))
    if (!binding) return defaults.length ? LOCAL : pinned()
    return binding.enabled === false || (binding.enabled === true && binding.state === 'active') ? sync() : UNKNOWN
  } catch { return UNKNOWN }
}

let refreshing = false
export function defaultKeyEnv(): KeyEnv {
  const w = typeof window !== 'undefined' ? window : undefined
  const list = w?.amadeus?.listVaults
  const collab = w?.amadeusCollab
  const listLibraries = collab?.listLibraries
  const extend = typeof w?.tangu?.cloudInvoke === 'function'
  return {
    ownVaults: () => useSharedVault.getState().ownVaults,
    refreshOwnVaults: () => {
      if (refreshing) return
      refreshing = true
      void useSharedVault.getState().refresh().finally(() => { refreshing = false })
    },
    listVaults: typeof list === 'function' ? () => list.call(w!.amadeus) : null,
    listLibraries: typeof listLibraries === 'function' ? () => listLibraries.call(collab) : extend ? async () => {
      const r = await vaultSync.libraries()
      if (!r.ok || r.value.stale) throw new Error('calendar_library_list_unavailable')
      return r.value.list.libraries.filter((library) => !library.deleted)
    } : undefined,
    bindingStatus: extend ? vaultSync.status : undefined,
    account: () => accountStorageId(),
    unitPage: !!w?.tangu?.unitPage,
  }
}
