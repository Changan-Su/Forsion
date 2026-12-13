import { IPC, type AmadeusApi } from './amadeus/ipc'
import type { PluginStorageRequest } from './amadeus/pluginStorage'

export const HOST_IPC = {
  claim: 'pluginHost:claim', open: 'pluginHost:open', close: 'pluginHost:close',
  usage: 'pluginHost:usage', changed: 'pluginHost:changed',
} as const

// Grant mutations only. A4 adds one entry per new write here (use null for a batch
// without a single claimed id). Reads and change notifications stay outside this table.
export const grantWrites = {
  set: { channel: 'addons:dataAccess:set', claimedIndex: 0 },
} as const satisfies Record<string, { channel: string; claimedIndex: number | null }>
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
export interface IssuedBridge extends DataBridge { close(): void }
export interface HostFactory {
  open(pluginId: string, version: string): IssuedBridge | null
  host: DataBridge
  grant(op: GrantWrite, ...args: unknown[]): Promise<unknown>
  track(url: string, pluginId: string): () => void
  watch(listener: (rows: HostUsageSummary, initial: boolean) => void): void
}
export type TakeHostFactory = (mainFrames: () => string[], probe?: (channel: string, preload: boolean, main: boolean) => void) => HostFactory | null
