import type { OnlineVaultRef } from '@amadeus-shared/ipc'

export type VaultKind = 'local' | 'online' | 'legacy-mirror' | 'shared'

interface VaultIdentity {
  vaultRoot?: string | null
  onlineVault?: OnlineVaultRef | null
  vaultSurface?: 'local' | 'online' | 'shared'
  vaultSide?: 'local' | 'cloud'
}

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

export function workspaceVaultFilter(state: VaultIdentity, desktop: boolean, left: boolean): 'local' | 'cloud' | undefined {
  return desktop && left && vaultKindOf(state) !== 'shared' ? vaultRouteSide(state) : undefined
}
