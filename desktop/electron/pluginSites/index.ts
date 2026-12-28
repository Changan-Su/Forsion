/** Connects ctx.sites and the plugin video player to Electron: channels, the `forsion-media:` protocol, windows. */
import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { IPC } from '../../shared/amadeus/ipc'
import { HOST_IPC } from '../../shared/pluginHostChannels'
import { MEDIA_SCHEME } from '../../shared/pluginSites'
import { startBrowserControlProxy } from '../browserControlNetwork'
import { mainLocale } from '../mainI18n'
import { pluginHostIdentity } from '../pluginHostIdentity'
import type { PluginNetDeps } from '../pluginNet'
import { hostMatchesNetworkPatterns, sanitizeNetworkPatterns } from '../../shared/pluginNetwork'
import { askSites } from './dialog'
import { createSiteGrants } from './grants'
import { readSitesHarness } from './harness'
import { createSiteMedia } from './media'
import { createSitePages } from './pages'
import { createSitesService } from './service'

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '')

let removePlugin: ((pluginId: string) => boolean) | null = null
/** Uninstalled: whatever is installed under this id next has to ask again. */
export const forgetPluginSites = (pluginId: string): void => { removePlugin?.(pluginId) }

export function registerPluginSites(h: {
  manifest(pluginId: string): Promise<Record<string, unknown> | null>
  /** Forsion's own look, which can differ from the system's. */
  dark(): boolean
  /** A test bench runs this copy: windows must not take the focus. */
  quiet: boolean
}): void {
  const harness = readSitesHarness(app.isPackaged)
  const grants = createSiteGrants({ userDataDir: app.getPath('userData'), log: (m) => console.warn(m) })
  const net: Pick<PluginNetDeps, 'resolve' | 'transport' | 'isBlockedIp' | 'userAgent'> = {
    userAgent: `Forsion/${app.getVersion()}`,
    ...(harness ? { resolve: harness.resolve, transport: harness.transport, isBlockedIp: harness.isBlockedIp } : {}),
  }
  let proxy: Promise<string> | undefined
  const pages = createSitePages({
    allows: grants.allowed, quiet: h.quiet, harness,
    proxy: () => proxy ??= startBrowserControlProxy(undefined, harness ? async (host) => {
      if (!harness.owns(host)) return null
      const [{ address, family }] = await harness.resolve(host)
      if (harness.isBlockedIp(address)) throw Error('Private browser destination')
      return { address, family, port: harness.port }
    } : undefined).catch((e) => { proxy = undefined; throw e }),
  })
  // manifest `network` hosts count as allowed for video too. Kept per plugin because reads check synchronously, on every hop.
  const declared = new Map<string, readonly string[]>()
  const manifest = async (pluginId: string): Promise<Record<string, unknown> | null> => {
    const m = await h.manifest(pluginId)
    declared.set(pluginId, m ? sanitizeNetworkPatterns(m.network).patterns : [])
    return m
  }
  const media = createSiteMedia({
    allows: (id, host) => grants.allowed(id, host) || hostMatchesNetworkPatterns(host, declared.get(id) ?? []),
    followsVideos: grants.followsVideos, sighting: pages.sighting, net, cookieFor: pages.cookieFor,
    stopped({ webContents }, handle, failure) {
      if (!webContents.isDestroyed()) webContents.send(HOST_IPC.videoStopped, handle, failure)
    },
  })
  const service = createSitesService({
    manifest, grants, pages, media, net,
    nameOf: (m, id) => (mainLocale() === 'en' ? text(m.nameEn) : '') || text(m.name) || id,
    ask: (who, q) => askSites(BrowserWindow.fromWebContents(who.webContents), q, { quiet: h.quiet, dark: h.dark(), signal: who.signal }),
  })
  grants.onChange((pluginId) => {
    media.recheck(pluginId)
    pages.recheck(pluginId)
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IPC.pluginSitesChanged, pluginId)
  })
  removePlugin = grants.removePlugin

  protocol.handle(MEDIA_SCHEME, (request) => media.serve(request))
  // Straight on ipcMain: unrelated to the open vault, and never reachable from a remote device page.
  ipcMain.handle(IPC.pluginSites, pluginHostIdentity.pluginOnly((who, op, ...args) => service.call(who, op, ...args)))
  ipcMain.handle(IPC.pluginSitesAdmin, pluginHostIdentity.hostOnly((_e, op: unknown, pluginId: unknown, host: unknown) => service.admin(op, pluginId, host)))
}
