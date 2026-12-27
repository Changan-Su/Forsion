import { IPC } from './amadeus/ipc'

export const CALENDAR_READ = 'plugins:calendar-read'
export const CALENDAR_WRITE = 'plugins:calendar-write'
export const WORK_READ = 'plugins:work-read'
export const WORK_WRITE = 'plugins:work-write'

const reads = new Set<string>([IPC.restoreVault, IPC.listPages, IPC.listFiles, IPC.listFolders, IPC.readPage,
  IPC.pageIcons, IPC.listTags, IPC.pagesByTag, IPC.listPageProps, IPC.search, IPC.backlinks, IPC.blockBacklinks,
  IPC.resolveEmbed, IPC.readTextFile, IPC.dbRead, IPC.listTrash])
// Only modern note writes have a create-only or checked text baseline.
export function memberDataAccess(channel: string): 'read' | 'write' | null {
  if (channel === CALENDAR_READ || channel === WORK_READ || channel === 'market.plan' || channel === 'market.operation' || channel === 'market.releases' || channel === 'preferences.get' || channel === IPC.pluginDataRead || reads.has(channel)) return 'read'
  if (channel === CALENDAR_WRITE || channel === WORK_WRITE || channel === 'market.change' || channel === 'market.apply' || channel === 'preferences.patch' || channel === IPC.pluginDataWrite || channel === IPC.writeTextFile) return 'write'
  return null
}
