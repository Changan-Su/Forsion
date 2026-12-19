import type { AmadeusApi } from '@amadeus-shared/ipc'
import type { PluginFileIO } from './types'

/** Read-only io for an external .docx / .xlsx / .pptx file view. The mount owns exactly the one path it
 * was opened with; nothing is writable (no sidecar, no save-as) — the Office original is never touched. */
export function externalOfficeSurface(filePath: string, bridge: Pick<AmadeusApi, 'readExternalOffice'>): { io: PluginFileIO; dispose(): void } {
  let live = true
  const file = filePath.replace(/\\/g, '/')
  const check = (): void => { if (!live) throw new Error('File view closed') }
  return {
    io: {
      async readBytes(p) {
        check()
        if (p.replace(/\\/g, '/') !== file) throw new Error('Path outside this file view')
        if (!bridge.readExternalOffice) throw new Error('External Office files unavailable')
        const bytes = await bridge.readExternalOffice(filePath)
        check()
        return bytes
      },
      async writeBytes() {
        check()
        throw new Error('External Office files are read-only')
      },
    },
    dispose() { live = false },
  }
}

/** View-close release for a file view's external io. Only an external **PDF** keeps its io until the plugin's
 * async cleanup settles (the last annotation save needs the sidecar write); an Office io (read-only, nothing to
 * save) and everything else is revoked immediately, even while the plugin's cleanup promise is pending. */
export function releaseExternalSurface(filePath: string, external: { dispose(): void } | null, saving: unknown, dereg: () => void): void {
  if (external && saving && /\.pdf$/i.test(filePath)) void Promise.resolve(saving).catch(console.error).finally(() => { dereg(); external.dispose() })
  else { dereg(); external?.dispose() }
}
