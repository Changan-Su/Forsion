import { vaultSync } from './client'
import type { VaultSyncGet } from './types'

export function canOpenDesktopCloudVault(data: VaultSyncGet | null): boolean {
  return data?.mode === 'full' && data.onlineCapable === true
    && typeof window.tangu?.cloudInvoke === 'function'
    && typeof window.tangu?.onCloudVaultEvent === 'function'
}

/** The host focuses the main window and switches the vault, including when Settings made the request. */
export async function openDesktopCloudVault(libraryId: string, failed: (key: string) => void): Promise<void> {
  const result = await vaultSync.openOnline(libraryId)
  if (result.ok) return
  failed(result.error === 'switch_timeout' ? 'landing.toastSwitchTimeout' : result.error === 'library_not_found'
    ? 'landing.err.library_not_found' : result.error === 'account_changed' ? 'landing.toastOpenAccountChanged' : 'landing.toastSwitchFailed')
}
