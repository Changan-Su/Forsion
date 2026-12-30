import type { AmadeusApi } from '@amadeus-shared/ipc'
import { isHostPath } from '@amadeus-shared/pdfLink'

type SystemOpenBridge = Partial<Pick<AmadeusApi, 'openVaultFileWithSystem' | 'openExternalWithSystem'>>

export const isExternalPluginPath = (path: string): boolean => isHostPath(path) || path.startsWith('\\\\')

/** The host's "hand this file to the system app" for one file, or undefined when the host cannot do it natively.
 * Only a desktop **local** vault offers it (web, mobile and a desktop online vault get undefined, so plugins hide
 * the button). Both branches go through the main process, which re-checks the realpath'd target: vault files must
 * stay inside the vault, and only .pdf/.docx/.xlsx/.pptx are handed to the OS. Resolves true only when the OS
 * accepted the request; any refusal or error resolves false. */
export function systemOpener(filePath: string, external: boolean, bridge: SystemOpenBridge, localVault: boolean): (() => Promise<boolean>) | undefined {
  if (!localVault) return undefined
  const run: ((p: string) => Promise<boolean>) | undefined = external
    ? bridge.openExternalWithSystem && ((p) => bridge.openExternalWithSystem!(p))
    : bridge.openVaultFileWithSystem && ((p) => bridge.openVaultFileWithSystem!(p))
  if (!run) return undefined
  return async () => {
    try { return (await run(filePath)) === true } catch { return false }
  }
}

/** `file.openWithSystem` for one mounted file view: bound to the path the view was mounted with (the plugin cannot
 * pass another), see systemOpener. dispose() revokes it at once; later calls resolve false without reaching the host. */
export function fileOpenWithSystem(filePath: string, external: boolean, bridge: SystemOpenBridge, localVault: boolean): { open?: () => Promise<boolean>; dispose(): void } {
  let live = true
  const run = systemOpener(filePath, external, bridge, localVault)
  if (!run) return { dispose() { live = false } }
  return {
    async open() { return live ? run() : false },
    dispose() { live = false },
  }
}
