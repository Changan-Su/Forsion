import { randomUUID } from 'node:crypto'
import { IPC, type ExternalPluginSource } from '../shared/amadeus/ipc'
import { grantWrites, HOST_IPC, type GrantWrite, type HostUsageSummary } from '../shared/pluginHostChannels'
import { createHostUsage } from './pluginHostUsage'

type Sender = Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>
type IssuingDocument = {
  webContents: Electron.WebContents
  frame: Electron.WebFrameMain
  documentKey: string
  host: string
  inventory: Map<string, string>
  stamps: Map<string, Activation>
}
/** One running copy of a plugin in one page. `signal` aborts when it is disabled or reloaded, or its page goes away. */
export interface Activation { pluginId: string; version: string; stamp: string; webContents: Electron.WebContents; signal: AbortSignal; end(): void }
// These ship as renderer code and aren't in the on-disk bundle inventory.
const included = new Set(['core-commands', 'word-count', 'outline', 'callout-blocks', 'extra-themes', 'forsion-xuan'])

export function createHostIdentity() {
  // webContents id → current document → activation. Close by stamp, never by plugin id.
  const docs = new Map<number, IssuingDocument>()
  const watching = new WeakSet<Electron.WebContents>()
  let trusted: (e: Sender) => boolean = () => false
  let bundled: () => ReadonlySet<string> = () => included
  let usage: ReturnType<typeof createHostUsage> | undefined
  function current(event: unknown) {
    try {
      const e = event as Sender
      const doc = docs.get(e.sender.id)
      return doc && doc.webContents === e.sender && e.senderFrame === doc.frame && trusted(e) ? doc : undefined
    } catch { return undefined } // A frame can disappear while an old request is in flight.
  }
  function claim(e: Sender) {
    const wc = e.sender
    if (!trusted(e) || !e.senderFrame || e.senderFrame !== wc.mainFrame || docs.has(wc.id)) return null
    if (!watching.has(wc)) {
      watching.add(wc)
      const id = wc.id
      const clear = () => {
        const doc = docs.get(id)
        if (doc?.webContents !== wc) return
        docs.delete(id)
        for (const entry of doc.stamps.values()) entry.end()
      }
      // A navigation attempt can be cancelled. Only a committed main-frame document replaces this one.
      wc.on('did-navigate', clear)
      wc.on('render-process-gone', clear)
      wc.once('destroyed', clear)
    }
    const keys = { documentKey: 'plugin-host/v1:' + randomUUID(), host: randomUUID() }
    docs.set(wc.id, { ...keys, webContents: wc, frame: e.senderFrame, inventory: new Map(), stamps: new Map() })
    return keys
  }
  function open(e: Sender, key: string, id: string, version: string) {
    const doc = current(e)
    if (!doc || doc.documentKey !== key || typeof version !== 'string' ||
        !(doc.inventory.get(id) === version || included.has(id) || bundled().has(id))) return null
    const stamp = randomUUID()
    const life = new AbortController()
    doc.stamps.set(stamp, { pluginId: id, version, stamp, webContents: doc.webContents, signal: life.signal, end: () => life.abort() })
    return stamp
  }
  function close(e: Sender, key: string, stamp: string) {
    const doc = current(e)
    if (!doc || doc.documentKey !== key) return false
    doc.stamps.get(stamp)?.end()
    return doc.stamps.delete(stamp)
  }
  // Use the main process's own discovery result, never an id list supplied by a renderer.
  async function list(event: unknown, read: () => Promise<ExternalPluginSource[]>) {
    const doc = event && usage ? current(event) : undefined
    const plugins = await read()
    if (doc) doc.inventory = new Map(plugins.filter(p => !p.blocked).map(p => [p.id, p.version]))
    return plugins
  }
  function observe<E, A extends unknown[], R>(channel: string, handler: (event: E, ...args: A) => R) {
    return (event: E, ...wire: unknown[]): R => {
      if (!event) return handler(event, ...wire as A) // Unit RPC, including old JSON read/write
      const [key, stamp, hint, payload] = wire
      let args = wire
      let inferred: string | null = null
      if (wire.length === 4 && typeof key === 'string' && key.startsWith('plugin-host/v1:') && Array.isArray(payload)) {
        const doc = current(event)
        const matches = doc && doc.documentKey === key
        args = payload
        if (stamp !== null) {
          if (!matches || typeof stamp !== 'string') throw new Error('Invalid plugin activation')
          if (stamp !== doc.host) {
            const entry = doc.stamps.get(stamp)
            if (!entry || !matchesPlugin(channel, args, entry.pluginId)) throw new Error('Invalid plugin activation')
          }
          return handler(event, ...args as A)
        }
        // Discovery gates new activations. A later partial scan cannot revoke a running one.
        if (matches && typeof hint === 'string') {
          for (const entry of doc.stamps.values()) {
            if (entry.pluginId === hint) { inferred = hint; break }
          }
        }
      }
      usage?.note(channel, args, inferred)
      return handler(event, ...args as A)
    }
  }
  /** 只收宿主自己发的:这一页开头领走的那把钥匙,插件拿不到。别的一律不进 handler。 */
  function hostOnly<A extends unknown[], R>(handler: (event: Electron.IpcMainInvokeEvent, ...args: A) => R) {
    return (event: Electron.IpcMainInvokeEvent, ...wire: unknown[]): R => {
      const [key, stamp, , payload] = wire, doc = current(event)
      if (wire.length !== 4 || !doc || key !== doc.documentKey || stamp !== doc.host || !Array.isArray(payload)) throw new Error('Host only')
      return handler(event, ...payload as A)
    }
  }
  /** Only a running plugin's own signed bridge gets through. Which plugin it is comes from the stamp, never from the arguments. */
  function pluginOnly<R>(handler: (who: Activation, ...args: unknown[]) => R) {
    return (event: Electron.IpcMainInvokeEvent, ...wire: unknown[]): R => {
      const [key, stamp, , payload] = wire, doc = current(event)
      const who = doc && key === doc.documentKey && typeof stamp === 'string' ? doc.stamps.get(stamp) : undefined
      if (wire.length !== 4 || !who || who.signal.aborted || !Array.isArray(payload)) throw new Error('Plugin only')
      return handler(who, ...payload)
    }
  }
  function observeGrant<A extends unknown[], R>(op: GrantWrite, handler: (e: Electron.IpcMainInvokeEvent, ...args: A) => R) {
    return observe(grantWrites[op].channel, handler)
  }
  function broadcast(rows: HostUsageSummary) {
    const unknown = rows.filter(row => row.caller.kind === 'unknown')
    if (unknown.length) console.debug('[plugin-host] unknown', unknown)
    for (const doc of docs.values()) {
      try { doc.webContents.send(HOST_IPC.changed, rows) } catch { /* closing window */ }
    }
  }
  function register(ipc: Electron.IpcMain, trust: typeof trusted, bundles: typeof bundled, app: Pick<Electron.App, 'getPath'>) {
    trusted = trust
    bundled = bundles
    const sync = (channel: string, run: (e: Sender, ...args: any[]) => unknown) => {
      ipc.on(channel, (e, ...args) => {
        try { e.returnValue = run(e, ...args) } catch { e.returnValue = null }
      })
    }
    sync(HOST_IPC.claim, e => {
      const keys = claim(e)
      if (keys) usage ??= createHostUsage(app.getPath('userData'), broadcast)
      return keys
    })
    sync(HOST_IPC.open, open)
    sync(HOST_IPC.close, close)
    ipc.handle(HOST_IPC.usage, e => current(e) ? usage?.summary() ?? [] : [])
  }
  return { register, observe, observeGrant, hostOnly, pluginOnly, list, flush: () => usage?.flush() }
}

function matchesPlugin(channel: string, args: unknown[], id: string): boolean {
  if (channel === IPC.pluginDataPeek) return args[1] === id
  if (channel === IPC.pluginDataRead || channel === IPC.pluginDataWrite) return args[0] === id
  if (channel !== IPC.pluginStorage) return false
  const req = args[0] as { id?: unknown; addon?: unknown; op?: unknown }
  if (!req || req.op === 'clearCache' || req.op === 'reveal') return false
  return (Object.hasOwn(req, 'addon') ? req.addon : req.id) === id
}

export const pluginHostIdentity = createHostIdentity()
