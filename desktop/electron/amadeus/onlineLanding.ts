import { isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { ONLINE_LANDING_IPC as ch, sameOnlineLibrary, type OnlineLandingDownload, type OnlineLandingSeal, type OnlineWriteReceipt } from '@amadeus-shared/onlineLanding'
import { parseOnlineVaultRef } from './settings'

type Relay = (event: IpcMainInvokeEvent, ...args: any[]) => unknown
type Mount = { ref: OnlineVaultRef; frame: IpcMainInvokeEvent['senderFrame'] }
type Seal = {
  id: string
  ref: OnlineVaultRef
  prefix: string
  owner: WebContents
  waiting: Set<WebContents>
  peers: Set<WebContents>
  ready: (ok: boolean) => void
  sealed: boolean
  drained: boolean
}

const within = (path: string, prefix: string): boolean => path === prefix.slice(0, -1) || path.startsWith(prefix)
const touches = (path: string, prefix: string): boolean => !path || within(path, prefix) || prefix.startsWith(path + '/')
// These POST routes read data or rebuild the derived index. They have no file write receipt.
const nonContentPosts = new Set(['asset-token', 'ref-candidates', 'replace-sources', 'replace-candidates', 'reindex'])
const hidden = (path: string): boolean => path.split('/').some((part) => part.startsWith('.'))

export function createOnlineLandingHost(deps: {
  trusted(event: IpcMainInvokeEvent): boolean
  main(): WebContents | null
  opened(): OnlineVaultRef | null
  account(): string | null
  canSeal(): boolean
}) {
  const mounts = new Map<WebContents, Mount>()
  const watched = new WeakSet<WebContents>()
  const receipts = new Map<string, Map<string, OnlineWriteReceipt | null>>()
  const pending = new Set<{ key: string; paths: string[]; task: Promise<unknown> }>()
  let seal: Seal | null = null

  function release(request: Seal) {
    if (seal !== request) return
    seal = null
    request.ready(false)
    for (const wc of request.peers) {
      if (!wc.isDestroyed()) wc.send(ch.released, request.id)
    }
  }

  function watch(wc: WebContents) {
    if (watched.has(wc)) return
    watched.add(wc)
    const drop = () => {
      mounts.delete(wc)
      if (seal?.owner === wc || seal?.waiting.has(wc)) release(seal)
    }
    wc.on('did-navigate', drop)
    wc.on('render-process-gone', drop)
    wc.on('did-fail-load', (_event, code, _message, _url, isMainFrame) => { if (isMainFrame && code !== -3) drop() })
    wc.once('destroyed', drop)
  }

  function register(ipc: IpcMain) {
    const top = (e: IpcMainInvokeEvent) => !!e.senderFrame && e.senderFrame === e.sender.mainFrame && deps.trusted(e)
    ipc.handle(ch.track, (e, raw: unknown) => {
      const ref = deps.opened()
      const main = deps.main()
      const d = raw as Partial<OnlineLandingDownload> | null
      if (!top(e) || !main || !ref || d?.libraryId !== ref.libraryId || typeof d.bindingId !== 'string' ||
        !d.bindingId || typeof d.root !== 'string' || !isAbsolute(d.root)) return
      main.send(ch.tracked, { ref, libraryId: d.libraryId, bindingId: d.bindingId, root: d.root })
    })
    ipc.handle(ch.mounted, (e, raw: unknown) => {
      if (!top(e)) throw new Error('forbidden')
      if (raw === null) { mounts.delete(e.sender); return }
      const ref = parseOnlineVaultRef(raw)
      if (!ref || ref.account !== deps.account()) throw new Error('account_changed')
      if (seal && sameOnlineLibrary(ref, seal.ref) && e.sender !== seal.owner) throw new Error('vault-scope-changed')
      watch(e.sender)
      mounts.set(e.sender, { ref, frame: e.senderFrame })
    })
    ipc.handle(ch.prepared, (e, id: unknown, ok: unknown) => {
      const request = seal
      if (!request || request.id !== id || !top(e) || !request.waiting.delete(e.sender)) return
      if (ok !== true) release(request)
      else if (!request.waiting.size) request.ready(true)
    })
    ipc.handle(ch.release, (e, id: unknown) => {
      const request = seal
      if (request && request.id === id && request.owner === e.sender && top(e)) release(request)
    })
    ipc.handle(ch.seal, async (e, raw: unknown): Promise<OnlineLandingSeal | null> => {
      const ref = parseOnlineVaultRef(raw)
      if (!ref || !top(e) || e.sender !== deps.main() || !sameOnlineLibrary(deps.opened(), ref) || seal || !deps.canSeal()) return null
      const peers = new Set([...mounts].filter(([wc, mount]) =>
        wc !== e.sender && !wc.isDestroyed() && wc.mainFrame === mount.frame && sameOnlineLibrary(mount.ref, ref)).map(([wc]) => wc))
      let ready!: (ok: boolean) => void
      const prepared = new Promise<boolean>((resolve) => { ready = resolve })
      // The relay uses REST paths, without the content sync's Amadeus/ container.
      const prefix = ref.prefix.slice('Amadeus/'.length).normalize('NFC')
      const request: Seal = { id: randomUUID(), ref, prefix, owner: e.sender, waiting: new Set(peers), peers, ready, sealed: false, drained: false }
      seal = request
      watch(e.sender)
      const timer = setTimeout(() => release(request), 15_000)
      let succeeded = false
      try {
        for (const peer of peers) peer.send(ch.prepare, { id: request.id, ref })
        if (!peers.size) ready(true)
        if (!(await prepared) || seal !== request) return null
        request.sealed = true
        const sealedAt = Date.now()
        const key = JSON.stringify([ref.account, ref.vaultId])
        await Promise.race([
          Promise.allSettled([...pending].filter((write) => write.key === key && write.paths.some((p) => touches(p, prefix))).map((write) => write.task)),
          new Promise<void>((resolve) => { request.ready = () => resolve() }),
        ])
        if (seal !== request || !sameOnlineLibrary(deps.opened(), ref)) return null
        const result: OnlineLandingSeal = { id: request.id, sealedAt, receipts: [], uncertain: [], hidden: [] }
        for (const [wire, receipt] of receipts.get(key) ?? []) {
          if (!touches(wire, prefix)) continue
          const path = within(wire, prefix) ? wire.slice(prefix.length) : wire
          if (path && hidden(path)) result.hidden.push(path)
          else if (path && receipt) result.receipts.push({ ...receipt, path })
          else result.uncertain.push(path)
        }
        request.drained = true
        succeeded = true
        return result
      } finally {
        clearTimeout(timer)
        if (!succeeded) release(request)
      }
    })
  }

  function wrap(channel: string, run: Relay): Relay {
    if (channel !== 'cloudvault:fetch' && channel !== 'cloudvault:upload') return run
    return async (e, ...args) => {
      const upload = channel === 'cloudvault:upload'
      const method = upload ? 'POST' : String(args[0]).toUpperCase()
      if (method === 'GET' || method === 'HEAD' || !deps.trusted(e)) return run(e, ...args)
      const match = /^\/amadeus\/vaults\/([^/]+)\/(.+)$/.exec(String(args[upload ? 0 : 1]))
      const account = deps.account()
      if (!account || !match) return run(e, ...args)
      if (!upload && method === 'POST' && nonContentPosts.has(match[2].toLowerCase())) return run(e, ...args)
      let vaultId: string
      try { vaultId = decodeURIComponent(match[1]) } catch { return run(e, ...args) }
      const key = JSON.stringify([account, vaultId])
      const options = args[2]
      const body = upload ? undefined : options?.json
      const query = options?.query
      const part = upload && Array.isArray(args[1]) ? args[1].find((item) => item?.name === 'path' && item.filename === undefined) : undefined
      const uploadPath = part?.bytes instanceof Uint8Array && part.bytes.byteLength <= 8192 ? new TextDecoder().decode(part.bytes) : undefined
      // Folder operations can affect an entire subtree, including descendants that the request doesn't list.
      const rawPaths = [uploadPath, body?.path, body?.from, body?.to, body?.parent, body?.dest, query?.path]
      const paths = rawPaths.filter((p): p is string => typeof p === 'string').map((p) => p.normalize('NFC').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
      if (!paths.length) paths.push('')
      const request = seal
      if (request?.sealed && request.ref.account === account && request.ref.vaultId === vaultId &&
        paths.some((p) => touches(p, request.prefix))) {
        return { status: 423, json: { code: 'ONLINE_LANDING_SEALED' }, headers: {} }
      }
      const remember = (path: string, receipt: OnlineWriteReceipt | null) => {
        let ledger = receipts.get(key)
        if (!ledger) receipts.set(key, ledger = new Map())
        const prior = ledger.get(path)
        if (prior && receipt?.fileId === prior.fileId && receipt.seq < prior.seq) return
        ledger.set(path, prior && receipt && prior.fileId !== receipt.fileId ? null : receipt)
      }
      const task = (async () => run(e, ...args))().then((reply) => {
        const r = reply as { status?: number; json?: Partial<OnlineWriteReceipt> } | undefined
        const data = r?.json
        if (r?.status && r.status >= 200 && r.status < 300) {
          const path = (upload ? data?.path : body?.path) as unknown
          if ((upload || (method === 'PUT' && match[2] === 'file')) && typeof path === 'string' &&
            typeof data?.fileId === 'string' && !!data.fileId && Number.isSafeInteger(data.seq) && data.seq! > 0 && typeof data.hash === 'string' && /^[a-f0-9]{64}$/i.test(data.hash)) {
            remember(path.normalize('NFC').trim(), { path, fileId: data.fileId, seq: data.seq!, hash: data.hash })
          } else for (const path of paths) remember(path, null)
        } else if (!r?.status || r.status >= 500 || (data as { code?: string } | undefined)?.code === 'ACCOUNT_CHANGED') {
          for (const path of paths) remember(path, null)
        }
        return reply
      }, (error) => {
        for (const path of paths) remember(path, null)
        throw error
      })
      const write = { key, paths, task }
      pending.add(write)
      try { return await task } finally { pending.delete(write) }
    }
  }

  function canCommit(event: IpcMainInvokeEvent, id: unknown, ref: OnlineVaultRef): boolean {
    return !!seal?.drained && seal.id === id && seal.owner === event.sender && event.sender === deps.main() &&
      !!event.senderFrame && event.senderFrame === event.sender.mainFrame && deps.trusted(event) &&
      sameOnlineLibrary(seal.ref, ref) && sameOnlineLibrary(deps.opened(), ref)
  }

  return { register, wrap, canCommit }
}
