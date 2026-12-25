import manifest from '@forsion/xuan/manifest.json'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

// The offline web build also exposes the preinstalled plugin in Settings. It loads the same runtime without evaluating external code.
export const packagedXuan: ExternalPluginSource = { ...manifest, code: '', preinstalled: true }
export const XUAN_ID = manifest.id
type Source = Pick<ExternalPluginSource, 'id' | 'preinstalled' | 'version' | 'xuanAssetBase' | 'blocked'>
let installed: Source | undefined
let discovery: Promise<unknown> = Promise.resolve()
export function setXuanDiscovery(ready: Promise<unknown>): void { discovery = ready }

export function activateXuan(source: Source, api: number) {
  if (api !== 1) throw new Error('Unsupported Forsion-Xuan renderer protocol')
  installed = source
  return () => { if (installed === source) installed = undefined }
}

export function packagedXuanSource() {
  return { version: manifest.version, base: new URL('excalidraw/', document.baseURI).href }
}

export async function resolveXuanSource() {
  if (!installed || installed === packagedXuan) {
    await discovery.catch(() => {})
  }
  return currentXuanSource()
}

/** What this window would load right now, without waiting for plugin discovery (until it finishes: the packaged build).
 *  Synchronous for the whiteboard tools' capability declaration (amadeus/boardAgent/surface.ts). */
export function currentXuanSource() {
  const packaged = packagedXuanSource()
  const current = installed
  if (!current?.xuanAssetBase || current.blocked) return packaged
  const url = new URL(current.xuanAssetBase)
  if (url.protocol === 'forsion-xuan:' && (!window.tangu || '__FORSION_UNIT_PAGE__' in window)) return packaged
  if (url.protocol !== 'forsion-xuan:' && url.origin !== location.origin) return packaged
  return { version: current.version, base: url.href }
}
