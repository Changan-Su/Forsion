import type { AmadeusApi } from '@amadeus-shared/ipc'

/** `file.openWithSystem` for one mounted file view: hands **this one file** to the operating system's default app.
 * Bound to the path the view was mounted with; the plugin cannot pass a different path. Vault files go through
 * openVaultFile (vault-relative); files outside the vault go through the main process, which re-validates the
 * path with the read bridge's checks (absolute, .pdf/.docx/.xlsx/.pptx, regular file, no symlink).
 * Returns false when the host cannot open it (no bridge, the view closed, the OS refused). Absent when the
 * host has no way to open files with the system (web / mobile). */
export function fileOpenWithSystem(
  filePath: string,
  external: boolean,
  bridge: Partial<Pick<AmadeusApi, 'openVaultFile' | 'openExternalWithSystem'>>,
): { open?: () => Promise<boolean>; dispose(): void } {
  let live = true
  const run: ((p: string) => Promise<boolean | void>) | undefined = external
    ? bridge.openExternalWithSystem && ((p) => bridge.openExternalWithSystem!(p))
    : bridge.openVaultFile && ((p) => bridge.openVaultFile!(p))
  if (!run) return { dispose() { live = false } }
  return {
    async open() {
      if (!live) return false
      try {
        const r = await run(filePath)
        return r !== false
      } catch {
        return false
      }
    },
    dispose() { live = false },
  }
}
