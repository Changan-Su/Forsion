import type { OnlineVaultRef } from '@amadeus-shared/ipc'

export type VaultKind = 'local' | 'online' | 'legacy-mirror' | 'shared'

interface VaultIdentity {
  vaultRoot?: string | null
  onlineVault?: OnlineVaultRef | null
  vaultSurface?: 'local' | 'online' | 'shared'
  vaultSide?: 'local' | 'cloud'
}

interface VaultStartup extends VaultIdentity {
  onlineVaultOpening?: Promise<void>
  vaultRestoreFailed?: boolean
  filesPendingFor?: string | null
}

export const vaultScopePending = (state: VaultStartup): boolean =>
  !!state.onlineVaultOpening || (!state.vaultRoot && !!state.vaultRestoreFailed)

export const vaultFilesPending = (state: VaultStartup): boolean =>
  vaultScopePending(state) || !!state.filesPendingFor

/** The old side bit is only authoritative for the desktop compatibility mirror. */
export function vaultKindOf(state?: VaultIdentity): VaultKind {
  if (state?.onlineVault) return 'online'
  if (state?.vaultSurface) return state.vaultSurface
  if (state?.vaultRoot?.startsWith('cloud://')) return 'online'
  return state?.vaultSide === 'cloud' ? 'legacy-mirror' : 'local'
}

export function vaultScopeKey(state: VaultIdentity): string {
  return JSON.stringify([vaultKindOf(state), state.onlineVault?.account ?? null, state.vaultRoot ?? null])
}

/** The compatibility control still uses the old two labels and route payload. */
export const vaultRouteSide = (state: VaultIdentity): 'local' | 'cloud' =>
  vaultKindOf(state) === 'local' ? 'local' : 'cloud'

/** 桌面左栏的会话 / 文件侧过滤。在线打开智库只换笔记从哪读;引擎、agents/、human/ 都还在这台电脑,
 *  而且在线时「本地 | 云端」滑块是藏掉的,没法换侧 —— 所以不过滤:本机 Agent、本机项目、云端 Project 都列。
 *  只有旧的云端镜像那一侧还按「云端」过滤。 */
export function workspaceVaultFilter(state: VaultIdentity, desktop: boolean, left: boolean): 'local' | 'cloud' | undefined {
  if (!desktop || !left) return undefined
  const kind = vaultKindOf(state)
  if (kind === 'local') return 'local'
  if (kind === 'legacy-mirror') return 'cloud'
  return undefined
}
