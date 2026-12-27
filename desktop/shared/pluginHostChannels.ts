import type { GrantOperations } from './addonDataAccess'
import type { HandoffCall } from './pluginHandoff'
import type { PluginSitesAdmin, PluginSitesCall, VideoFailure } from './pluginSites'
import { IPC, type AmadeusApi } from './amadeus/ipc'
import type { PluginStorageRequest } from './amadeus/pluginStorage'

export const HOST_IPC = {
  claim: 'pluginHost:claim', open: 'pluginHost:open', close: 'pluginHost:close',
  usage: 'pluginHost:usage', changed: 'pluginHost:changed',
  signShoot: 'pluginHost:signShoot',
  videoStopped: 'pluginHost:videoStopped',
} as const

// Use the single add-on id, never the account. Multi-add-on imports have no claimed id.
export const grantWrites = {
  set: { channel: 'addons:dataAccess:set', claimedIndex: 0 },
  confirm: { channel: 'addons:dataAccess:confirm', claimedIndex: 1 },
  queueSetting: { channel: 'addons:dataAccess:queueSetting', claimedIndex: 1 },
  annotate: { channel: 'addons:dataAccess:annotate', claimedIndex: 1 },
  settle: { channel: 'addons:dataAccess:settle', claimedIndex: 1 },
  retire: { channel: 'addons:dataAccess:retire', claimedIndex: 1 },
  fill: { channel: 'addons:dataAccess:fill', claimedIndex: 0 },
  unsubscribed: { channel: 'addons:dataAccess:unsubscribed', claimedIndex: 1 },
  importLegacy: { channel: 'addons:dataAccess:importLegacy', claimedIndex: null },
} as const satisfies Record<'set' | Exclude<keyof GrantOperations, 'digest'>, { channel: string; claimedIndex: number | null }>
export type GrantWrite = keyof typeof grantWrites
export const storageOperations = [
  'readText', 'readBytes', 'stat', 'remove', 'list', 'write', 'append', 'move',
  'usage', 'import', 'hostPath', 'clearCache', 'reveal',
] as const satisfies readonly PluginStorageRequest['op'][]
export const hostOperations: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  [IPC.pluginStorage, [...storageOperations, 'unknown']],
  [IPC.pluginDataRead, ['readPluginData']],
  [IPC.pluginDataWrite, ['writePluginData']],
  [IPC.pluginDataPeek, ['peekPluginData']],
  ...Object.entries(grantWrites).map(([op, entry]): [string, string[]] => [entry.channel, [op]]),
])

export type UsageCaller = { kind: 'inferred' | 'signed'; id: string } | { kind: 'unknown' }
export interface HostUsageRow {
  channel: string
  operation: string
  caller: UsageCaller
  claimedId: string | null
  count: number
  firstAt: number
  lastAt: number
}
export type HostUsageSummary = Pick<HostUsageRow, 'caller' | 'operation' | 'count'>[]
export type DataBridge = Required<Pick<AmadeusApi, 'pluginStorage' | 'readPluginData' | 'writePluginData' | 'peekPluginData'>>
export interface IssuedBridge extends DataBridge {
  /** ctx.sites, ctx.net on allowed websites, and video playback. Signed with this activation, so a plugin cannot use another one's permission. */
  sites: PluginSitesCall
  close(): void
}
export interface HostFactory {
  open(pluginId: string, version: string): IssuedBridge | null
  host: DataBridge
  grant(op: GrantWrite, ...args: unknown[]): Promise<unknown>
  /** ctx.handoff 的主进程半边。只在这里给,不挂到公开的桥上:插件和宿主同页,公开的桥它也叫得到,那就绕过了「只认真人按」。 */
  handoff: HandoffCall
  /** 开拍凭证,同样只在这里给。托管引擎没在跑 → null。 */
  signShoot(id: string, rev: number, quoteId: string | null): Promise<string | null>
  /** Settings → Plugins. The plugin itself never gets this. */
  sites: PluginSitesAdmin
  watchSites(listener: (pluginId: string) => void): void
  watchVideo(listener: (handle: string, failure: VideoFailure) => void): void
  track(url: string, pluginId: string): () => void
  watch(listener: (rows: HostUsageSummary, initial: boolean) => void): void
}
export type TakeHostFactory = (mainFrames: () => string[], probe?: (channel: string, preload: boolean, main: boolean) => void) => HostFactory | null
