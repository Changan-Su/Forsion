import { IPC } from '../shared/amadeus/ipc'
import { attributeCaller } from '../shared/legacyCaller'
import type { HandoffCall } from '../shared/pluginHandoff'
import type { PluginSitesAdmin, PluginSitesOp } from '../shared/pluginSites'
import { HOST_IPC, grantWrites, type DataBridge, type GrantWrite, type HostUsageSummary, type TakeHostFactory } from '../shared/pluginHostChannels'

type Invoke = (channel: string, ...args: unknown[]) => Promise<any>
type Transport = Pick<Electron.IpcRenderer, 'invoke' | 'sendSync' | 'on'>

// Both transports normalize optional arguments exactly like the original public bridge.
function dataBridge(invoke: Invoke): DataBridge {
  return {
    readPluginData: id => invoke(IPC.pluginDataRead, id),
    writePluginData: (id, text, opts) => invoke(IPC.pluginDataWrite, id, text, opts?.backup === true ? { backup: true } : undefined),
    peekPluginData: (id, addon) => invoke(IPC.pluginDataPeek, id, addon),
    pluginStorage: req => invoke(IPC.pluginStorage, req),
  }
}

export function createHostPreload(ipc: Transport) {
  let taken = false
  let documentKey: string | undefined
  let identify: ((channel: string) => string | null) | undefined
  let inspecting = false
  // The envelope carries a document key and an argument array, including for four-argument writes.
  // No promise wrapper, retries, or inspection of user-supplied objects.
  const legacy: Invoke = (channel, ...args) => {
    if (!documentKey) return ipc.invoke(channel, ...args)
    let inferred: string | null = null
    if (!inspecting) {
      inspecting = true
      try { inferred = identify?.(channel) ?? null } catch { /* unknown */ } finally { inspecting = false }
    }
    return ipc.invoke(channel, documentKey, null, inferred, args)
  }
  const take: TakeHostFactory = (mainFrames, probe) => {
    if (taken) return null
    taken = true
    const active = new Map<string, string>()
    identify = channel => attributeCaller(active, mainFrames, probe && ((a, b) => probe(channel, a, b)))
    const claim = ipc.sendSync(HOST_IPC.claim)
    if (!claim?.documentKey || !claim.host) return null
    const key: string = claim.documentKey
    documentKey = key
    const host: Invoke = (channel, ...args) => ipc.invoke(channel, key, claim.host, null, args)
    return {
      host: dataBridge(host),
      grant: (op, ...args) => host(grantWrites[op].channel, ...args),
      handoff: ((op: string, ...args: unknown[]) => host(IPC.pluginHandoff, op, ...args)) as HandoffCall,
      sites: Object.fromEntries((['list', 'revoke', 'forget'] as const).map((op) =>
        [op, (...args: unknown[]) => host(IPC.pluginSitesAdmin, op, ...args)])) as unknown as PluginSitesAdmin,
      watchSites(listener) {
        ipc.on(IPC.pluginSitesChanged, (_event, pluginId: unknown) => { if (typeof pluginId === 'string') listener(pluginId) })
      },
      watchVideo(listener) {
        ipc.on(HOST_IPC.videoStopped, (_event, handle, failure) => listener(handle, failure))
      },
      signShoot: (id, rev, quoteId) => host(HOST_IPC.signShoot, id, rev, quoteId),
      open(id, version) {
        const stamp = ipc.sendSync(HOST_IPC.open, key, id, version)
        if (!stamp) return null
        let live = true
        return {
          ...dataBridge((channel, ...args) => live ? ipc.invoke(channel, key, stamp, null, args) : Promise.reject(new Error('plugin-disposed'))),
          sites: (op: PluginSitesOp, ...args: unknown[]) => live ? ipc.invoke(IPC.pluginSites, key, stamp, null, [op, ...args]) : Promise.reject(new Error('plugin-disposed')),
          close() {
            if (!live) return
            live = false
            ipc.sendSync(HOST_IPC.close, key, stamp)
          },
        }
      },
      track(url, id) {
        active.set(url, id)
        return () => { active.delete(url) }
      },
      watch(listener) {
        let changed = false
        ipc.on(HOST_IPC.changed, (_event, rows: HostUsageSummary) => { changed = true; listener(rows, false) })
        void ipc.invoke(HOST_IPC.usage).then(rows => { if (!changed) listener(rows, true) }).catch(() => {})
      },
    }
  }
  const grant = (op: GrantWrite, ...args: unknown[]) => legacy(grantWrites[op].channel, ...args)
  return {
    take, grant, data: dataBridge(legacy),
    set: (id: string, patch: unknown, expect?: unknown) => expect === undefined
      ? grant('set', id, patch)
      : grant('set', id, patch, expect),
  }
}
