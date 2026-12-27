import { join } from 'node:path'
import { IPC } from '../shared/amadeus/ipc'
import type { PluginStorageRequest } from '../shared/amadeus/pluginStorage'
import { createPluginStorageHost } from './amadeus/pluginStorage'
import { pluginHostIdentity } from './pluginHostIdentity'

/** The trial process never registers the vault host. Its only data services are private to this one entry. */
export function registerDeepTrialData(ipc: Pick<Electron.IpcMain, 'handle'>, root: string, runtimeId: string, isTrustedSender: (e: Electron.IpcMainInvokeEvent) => boolean): void {
  let data: string | null = null
  const storage = createPluginStorageHost({ base: () => join(root, 'storage'), vaultRoot: () => null })
  const own = (id: unknown) => {
    if (id !== runtimeId) throw new Error('trial-data-denied')
  }
  // Observation can persist usage, even when the data itself lives in memory.
  const trusted = (fn: Parameters<Electron.IpcMain['handle']>[1]) => (e: Electron.IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return fn(e, ...args)
  }
  ipc.handle(IPC.pluginDataRead, trusted(pluginHostIdentity.observe(IPC.pluginDataRead, (_e, id: string) => {
    own(id)
    return data
  })))
  ipc.handle(IPC.pluginDataWrite, trusted(pluginHostIdentity.observe(IPC.pluginDataWrite, (_e, id: string, text: string) => {
    own(id)
    if (typeof text !== 'string') throw new Error('invalid-trial-data')
    data = text
  })))
  ipc.handle(IPC.pluginStorage, trusted(pluginHostIdentity.observe(IPC.pluginStorage, (_e, req: PluginStorageRequest) => {
    own(req?.id)
    if (req.addon !== undefined || req.vault !== undefined || req.op === 'import' || req.op === 'reveal' ||
        req.op === 'hostPath') throw new Error('trial-data-denied')
    return storage.handle(req)
  })))
  // Explicit errors for common writes. All other vault channels are absent and reject at IPC.
  const deny = () => { throw new Error('trial-vault-write-denied') }
  ipc.handle(IPC.writeTextFile, deny)
  ipc.handle(IPC.savePage, deny)
}
