/** 共享文件的库键 `sync` 对应账号的默认云端库及其本机同步副本，库内相对路径一致。
 *  · 云端库以库清单的 default 为准。旧端只有自有库清单时，确认只有一个自有库才沿用旧口径。
 *  · 桌面本地库以当前行的旧 sync 标志，或 v2 中同步到默认云端库的已启用主绑定为准。
 *  · 手机本地 /vault、单独运行的 Unit(设备页)、没有 listVaults 的老主进程 → 留本机。
 *  · 账号:桌面取主进程随中转口给的账号 id,网页 / 手机从令牌解(accountStorageId)。拿不到 = 不知道(中转口还没到 / 没登录),
 *    不写共享那份;没登录时桌面本机引擎那份文件虽然也能读写,但它不同步,这一期不碰它 —— 留本机最保守。 */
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
  if (cur.sync === true) return sync()
  if (!env.bindingStatus) return LOCAL
  try {
    const r = await env.bindingStatus()
    if (env.account() !== acct) return UNKNOWN
    if (!r.ok) return r.error === CHANNEL_MISSING || r.error === EXTEND_UNAVAILABLE ? LOCAL : UNKNOWN
    if (r.value.mode === 'compat') return r.value.compatReason === 'state-unreadable' ? UNKNOWN : LOCAL
    if (r.value.mode !== 'full') return UNKNOWN
    const binding = r.value.bindings.find((b) => samePath(b.root, root) && b.role !== 'backup'
      && b.target.kind === 'penzor' && b.target.placement === 'default' && b.target.prefix === 'Amadeus/')
    if (!binding || binding.enabled === false) return LOCAL
    return binding.enabled === true && binding.role === 'primary' && binding.state === 'active' ? sync() : UNKNOWN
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
