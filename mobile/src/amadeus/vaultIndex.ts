import { LocalVaultIndex } from '@amadeus-shared/localVaultIndex'
import type { VaultManager } from './vaultManager'

export class VaultIndex extends LocalVaultIndex<VaultManager> {
  protected readText(p: string): Promise<string> {
    return this.vault.readTextAbs(this.vault.absPath(p))
  }

  override build(removed?: string): Promise<void> {
    // Mobile rescans after moving a folder or trashing an entry. Never offer
    // an old embed target to loadPage, which can create a missing note.
    if (removed) this.discardSubtree(removed.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    return super.build()
  }

  override async update(path: string): Promise<void> {
    // Plugin registration can reclassify a .md file while its previous read is in flight.
    if (!this.vault.isPagePath(path)) return this.remove(path)
    await super.update(path)
  }
}
