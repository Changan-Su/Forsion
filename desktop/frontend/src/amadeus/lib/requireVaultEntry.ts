type VaultIndex = {
  vaultRoot: string | null
  onlineVault?: unknown
  pages: string[]
  files: string[]
  refreshStructure(): Promise<void>
}

/** A normal note lives in pages. Cloud writes can precede the structure change notification. */
export async function requireVaultEntry(path: string, state: () => VaultIndex): Promise<string> {
  const normalize = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '')
  const norm = normalize(path)
  const contains = (s: VaultIndex) => s.pages.some(p => normalize(p) === norm) || s.files.some(p => normalize(p) === norm)
  const before = state()
  if (contains(before)) return norm
  await before.refreshStructure()
  const after = state()
  if (after.vaultRoot !== before.vaultRoot || after.onlineVault !== before.onlineVault) throw new Error('The active vault changed')
  if (!contains(after)) throw new Error('no such file in the vault: ' + norm)
  return norm
}
