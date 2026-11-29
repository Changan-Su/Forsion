// 与我共享的页面 + 当前活动库:左栏分区、编辑器参与者标记、范围外双链提示共用这一份。
import { create } from 'zustand'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import type { AmadeusSharedItem } from '../types'

interface SharedVaultState {
  items: AmadeusSharedItem[]
  activeVault: string
  ownVaults: string[]
  onlineReceived: { ref: OnlineVaultRef; items: AmadeusSharedItem[] } | null
  refresh(): Promise<void>
}

export const useSharedVault = create<SharedVaultState>((set) => ({
  items: [],
  activeVault: '',
  ownVaults: [],
  onlineReceived: null,
  async refresh() {
    const collab = window.amadeusCollab
    if (!collab) return
    const [items, activeVault, vaults] = await Promise.all([
      collab.sharedWithMe().catch(() => null),
      collab.activeVaultId().catch(() => ''),
      collab.listVaults().catch(() => null),
    ])
    set((s) => ({ items: items ?? s.items, activeVault, ownVaults: vaults ? vaults.map((v) => v.id) : s.ownVaults }))
  },
}))

/** 活动库是别人的(Web 切到对方的库之后);桌面的共享在镜像里,永远是 false。 */
export function foreignVaultOwner(s: Pick<SharedVaultState, 'items' | 'activeVault' | 'ownVaults'>): AmadeusSharedItem | null {
  if (!s.activeVault || !s.ownVaults.length || s.ownVaults.includes(s.activeVault)) return null
  return s.items.find((it) => it.vaultId === s.activeVault) ?? null
}

/** 退出共享之后刷新;退的是正在看的库且那里没有别的共享了,回到自己的库,否则树是空的。 */
export async function refreshAfterLeave(vaultId: string): Promise<void> {
  const { activeVault, ownVaults, refresh } = useSharedVault.getState()
  await refresh()
  const foreign = vaultId === activeVault && !ownVaults.includes(vaultId)
  if (foreign && ownVaults[0] && !useSharedVault.getState().items.some((it) => it.vaultId === vaultId)) window.amadeusCollab?.switchVault(ownVaults[0])
}

const stemPrefix = (path: string): string => `${path.replace(/\.md$/i, '')}.fd/`
const covers = (root: string, path: string): boolean => path === root || path.startsWith(stemPrefix(root))

/** 这一页属于哪条共享;所有者自己的页面没有。path 是编辑器里的路径(桌面 = 镜像内路径)。 */
export function sharedEntryFor(
  s: Pick<SharedVaultState, 'items' | 'activeVault'> & Partial<Pick<SharedVaultState, 'onlineReceived'>>,
  path: string, onlineVault?: OnlineVaultRef | null,
): AmadeusSharedItem | null {
  const inScope = (item: AmadeusSharedItem, rel: string): boolean =>
    covers(item.path, rel) || !!item.items?.some((extra) => covers(extra, rel))
  if (onlineVault) {
    // A mounted shared vault is the entire server view, with server-relative paths.
    const online = s.onlineReceived
    return online?.ref === onlineVault ? online.items.find((item) => item.vaultId === onlineVault.vaultId && inScope(item, path)) ?? null : null
  }
  const locate = typeof window === 'undefined' ? undefined : window.amadeusCollab?.noteLocation
  const wire = locate ? locate(path) : { vaultId: s.activeVault, path }
  for (const it of s.items) {
    if (it.localPath) {
      if (path.startsWith(it.localPath.slice(0, it.localPath.lastIndexOf('/') + 1))) return it
    } else if (wire && it.vaultId === wire.vaultId && inScope(it, wire.path)) return it
  }
  return null
}
