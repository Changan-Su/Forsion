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
