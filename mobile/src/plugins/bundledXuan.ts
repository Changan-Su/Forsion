import { validateXuanArchive } from '../../../desktop/shared/xuanArchive'
import manifest from '@forsion/xuan/manifest.json'
import code from '@forsion/xuan/main.js?raw'
import { cmpVersion, gatePluginManifest } from '../../../desktop/shared/amadeus/ipc'
import { installedPluginFields } from '../../../desktop/shared/amadeus/pluginSource'
import { xuanAssetBaseUrl } from './capacitorPluginFs'
import type { MobilePluginHost } from './pluginHost'
import type { CoreBundle, VerifiedCopy } from './coreUpdates'

export const xuanCoreBundle: CoreBundle = { pkg: '@forsion/xuan', manifest, preserveUnmanaged: true, validateArchive: validateXuanArchive }
export function withBundledXuan(host: MobilePluginHost, version: () => string | null, verified: Promise<ReadonlyMap<string, VerifiedCopy>>): MobilePluginHost {
  return { ...host,
    async listPlugins() {
      const list = await host.listPlugins()
      const expected = (await verified).get(manifest.id)?.version
      const installed = list.find(p => p.id === manifest.id && !p.blocked && p.version === expected && cmpVersion(p.version, manifest.version) > 0)
      const base = installed && await xuanAssetBaseUrl()
      const blocked = gatePluginManifest(manifest, version()) ?? undefined
      const source = installed && base ? { ...installed, xuanAssetBase: base } : {
        ...installedPluginFields(manifest, manifest.id, manifest.id), id: manifest.id, code: blocked ? '' : code, blocked,
      }
      return [...list.filter(p => p.id !== manifest.id), { ...source, preinstalled: true }]
    },
    uninstallPlugin: (id, opts) => id === manifest.id ? Promise.reject(new Error('Core plugin')) : host.uninstallPlugin(id, opts),
  }
}
