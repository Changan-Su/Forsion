import { LocalVaultIndex } from '@amadeus-shared/localVaultIndex'
import type { VaultManager } from './vaultManager'

export class VaultIndex extends LocalVaultIndex<VaultManager> {
  protected readText(p: string): Promise<string> {
    return this.vault.readTextAbs(this.vault.absPath(p))
  }

  override async update(path: string): Promise<void> {
    // Plugin registration can reclassify a .md file while its previous read is in flight.
    if (!this.vault.isPagePath(path)) return this.remove(path)
    await super.update(path)
  }
}
