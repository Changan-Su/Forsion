import { isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { ONLINE_LANDING_IPC as ch, sameOnlineLibrary, type LandingScope, type OnlineLandingCommit, type OnlineLandingDownload, type OnlineLandingSeal, type OnlineLandingWait, type OnlineWriteReceipt } from '@amadeus-shared/onlineLanding'
import { parseOnlineVaultRef } from './settings'
import { samePath } from './vaultList'
import { ONLINE_LANDING_RENEW_MS, type OnlineLandingEngineLease } from './onlineLandingEngine'

type Relay = (event: IpcMainInvokeEvent, ...args: any[]) => unknown
type Mount = { localRoot?: string; online?: OnlineVaultRef; frame: IpcMainInvokeEvent['senderFrame'] }
type Seal = {
  id: string
  scope: LandingScope
  prefix: string
  owner: WebContents
  waiting: Set<WebContents>
  peers: Set<WebContents>
  ready: (ok: boolean) => void
  done: Promise<void>
  settle(): void
  cancelled: Promise<void>
  cancel(): void
  sealed: boolean
  drained: boolean
  committed?: boolean
  tracked?: TrackedDownload
  releasing?: Promise<void>
  engine?: OnlineLandingEngineLease
  renewTimer?: ReturnType<typeof setInterval>
  cutoverTimer?: ReturnType<typeof setTimeout>
}
type TrackedDownload = OnlineLandingDownload & { ref: OnlineVaultRef; instance: object | null }

const within = (path: string, prefix: string): boolean => path === prefix.slice(0, -1) || path.startsWith(prefix)
const touches = (path: string, prefix: string): boolean => !path || within(path, prefix) || prefix.startsWith(path + '/')
// These POST routes read data or rebuild the derived index. They have no file write receipt.
function contentRoute(path: unknown, method: string): { vaultId: string; resource: string; queryPath: string | null } | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  try {
    // Match the same normalized /api route used by the account relay, including its query for DELETE.
    const url = new URL('https://relay.invalid/api' + path)
    const [, api, amadeus, vaults, vaultId, ...parts] = url.pathname.split('/').map(decodeURIComponent)
    if (api !== 'api' || amadeus?.toLowerCase() !== 'amadeus' || vaults?.toLowerCase() !== 'vaults' || !vaultId || vaultId.includes('/')) return null
    const resource = parts.join('/').replace(/\/$/, '').toLowerCase()
    const writes = method === 'PUT' ? resource === 'file'
      : method === 'DELETE' ? resource === '' || resource === 'file' || resource === 'folders'
        : method === 'POST' && ['restore', 'move', 'folders', 'folders/rename', 'folders/move', 'binary', 'import'].includes(resource)
    return writes ? { vaultId, resource, queryPath: url.searchParams.get('path') } : null
  } catch { return null }
}
// Binding changes admitted through Extend can invalidate a check while settings are queued.
const bindingWrites = new Set([
  'vaultsync:apply', 'vaultsync:setEnabled', 'vaultsync:setScope', 'vaultsync:setTarget',
  'vaultsync:rename:answer', 'vaultsync:choose', 'vaultsync:takeover:revert', 'vaultsync:dismissCard',
  'vaultsync:download', 'vaultsync:create', 'vaultsync:unbind', 'vaultsync:run',
  'vaultsync:resolve', 'vaultsync:resolveAll', 'vaultsync:deletes:confirm',
  'vaultsync:deletes:abandon', 'vaultsync:recovery:restore',
])
const sameScope = (a: LandingScope, b: LandingScope): boolean => a.kind === 'online'
  ? b.kind === 'online' && sameOnlineLibrary(a.ref, b.ref)
  : b.kind === 'local' && samePath(a.root, b.root)
// Original-location libraries belong to the default vault, which the REST API also names "default".
const vaultKeys = (ref: OnlineVaultRef): string[] => [...new Set([
  ref.vaultId, ...(ref.libraryId !== ref.vaultId ? ['default'] : []),
])].map((id) => JSON.stringify([ref.account, id]))
const hidden = (path: string): boolean => path.split('/').some((part) => part.startsWith('.'))

export function createOnlineLandingHost(deps: {
  trusted(event: IpcMainInvokeEvent): boolean
  main(): WebContents | null
  opened(): OnlineVaultRef | null
  account(): string | null
  sealEngine?(ref: OnlineVaultRef, id: string): OnlineLandingEngineLease | null
  engineIdentity?(): object | null
  drainLocalWrites?(): Promise<void>
  prepareTimeoutMs?: number
  cutoverTimeoutMs?: number
}) {
  const mounts = new Map<WebContents, Mount>()
  const watched = new WeakSet<WebContents>()
  const receipts = new Map<string, Map<string, OnlineWriteReceipt | null>>()
  const pending = new Set<{ key: string; paths: string[]; task: Promise<unknown> }>()
  const tracked = new Map<string, TrackedDownload>()
  let seal: Seal | null = null
  let readBindings: Relay | undefined
  let bindingRevision = 0
  let changingBindings = 0

  const top = (e: IpcMainInvokeEvent) => !!e.senderFrame && e.senderFrame === e.sender.mainFrame && deps.trusted(e)

  function release(request: Seal): Promise<void> | undefined {
    if (seal !== request) return
    if (request.releasing) return request.releasing
    request.drained = false
    request.ready(false)
    request.cancel()
    clearInterval(request.renewTimer)
    clearTimeout(request.cutoverTimer)
    const complete = () => {
      seal = null
      request.settle()
      for (const wc of request.peers) {
        if (wc.isDestroyed()) continue
        try { wc.send(ch.released, request.id) } catch { /* The frame is leaving. */ }
      }
    }
    if (!request.engine) { complete(); return }
    return request.releasing = request.engine.release(request.committed ? 'committed' : 'cancelled').finally(complete)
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

  function changeMount(e: IpcMainInvokeEvent, patch: Pick<Mount, 'localRoot' | 'online'>) {
    watch(e.sender)
    const old = mounts.get(e.sender)
    const next = { ...(old?.frame === e.senderFrame ? old : {}), frame: e.senderFrame, ...patch }
    if (next.localRoot || next.online) mounts.set(e.sender, next)
    else mounts.delete(e.sender)
  }

  function localMounted(e: IpcMainInvokeEvent, root: string) {
    if (top(e)) changeMount(e, { localRoot: root })
  }

  function mountedIn(mount: Mount, scope: LandingScope): boolean {
    if (scope.kind === 'online') return sameOnlineLibrary(mount.online, scope.ref)
    return !mount.online && samePath(mount.localRoot, scope.root)
  }

  // Participants may flush until they acknowledge. An unregistered window cannot begin writing
  // to the held local root, and a renderer that already acknowledged cannot start another write.
  function blocksLocalWrite(root: string | null, sender?: WebContents): boolean {
    const request = seal
    return !!request && request.scope.kind === 'local' && !!root && samePath(request.scope.root, root) &&
      (!sender || !request.waiting.has(sender))
  }

  function waitForLocalMount(e: IpcMainInvokeEvent, root: string | null): Promise<void> | undefined {
    const request = seal
    if (request?.scope.kind === 'local' && root && samePath(request.scope.root, root) && e.sender !== request.owner &&
      (!request.peers.has(e.sender) || mounts.get(e.sender)?.frame !== e.senderFrame)) return request.done
  }

  async function prepareSeal<T>(
    e: IpcMainInvokeEvent, scope: LandingScope, drain: (request: Seal, at: number) => Promise<T>, current: () => boolean,
  ): Promise<T | null> {
    if (!top(e) || e.sender !== deps.main() || seal || !current()) return null
    const peers = new Set([...mounts].filter(([wc, mount]) =>
      (scope.kind === 'local' || wc !== e.sender) && !wc.isDestroyed() &&
      wc.mainFrame === mount.frame && mountedIn(mount, scope)).map(([wc]) => wc))
    let ready!: (ok: boolean) => void
    const prepared = new Promise<boolean>((resolve) => { ready = resolve })
    let settle!: () => void
    const done = new Promise<void>((resolve) => { settle = resolve })
    let cancel!: () => void
    const cancelled = new Promise<void>((resolve) => { cancel = resolve })
    // The relay uses REST paths, without the content sync's Amadeus/ container.
    const prefix = scope.kind === 'online' ? scope.ref.prefix.slice('Amadeus/'.length).normalize('NFC') : ''
    const request: Seal = {
      id: randomUUID(), scope, prefix, owner: e.sender, waiting: new Set(peers), peers, ready, done, settle, cancelled, cancel,
      sealed: false, drained: false,
    }
    seal = request
    watch(e.sender)
    const timer = setTimeout(() => release(request), deps.prepareTimeoutMs ?? 15_000)
    let succeeded = false
    try {
      for (const peer of peers) peer.send(ch.prepare, { id: request.id, ...scope })
      if (!peers.size) ready(true)
      if (!(await prepared) || seal !== request) return null
      request.sealed = true
      const result = await Promise.race([drain(request, Date.now()), request.cancelled.then(() => null)])
      if (result === null || seal !== request || request.releasing || !current()) return null
      request.drained = true
      if (request.engine) {
        request.renewTimer = setInterval(() => {
          void request.engine!.renew().then((ok) => { if (!ok) return release(request) })
        }, ONLINE_LANDING_RENEW_MS)
        request.cutoverTimer = setTimeout(() => release(request), deps.cutoverTimeoutMs ?? 120_000)
      }
      succeeded = true
      return result
    } finally {
      clearTimeout(timer)
      if (!succeeded) await release(request)
    }
  }

  function register(ipc: IpcMain) {
    ipc.handle(ch.track, (e, raw: unknown) => {
      const ref = deps.opened()
      const main = deps.main()
      const d = raw as Partial<OnlineLandingDownload> | null
      if (!top(e) || !main || !ref || d?.libraryId !== ref.libraryId || typeof d.bindingId !== 'string' ||
        !d.bindingId || typeof d.root !== 'string' || !isAbsolute(d.root)) return
      const prior = tracked.get(d.bindingId)
      if (deps.engineIdentity && (!prior || !sameOnlineLibrary(prior.ref, ref) || prior.root !== d.root)) {
        tracked.set(d.bindingId, { ref, libraryId: d.libraryId, bindingId: d.bindingId, root: d.root, instance: deps.engineIdentity() })
      }
      main.send(ch.tracked, { ref, libraryId: d.libraryId, bindingId: d.bindingId, root: d.root })
    })
    ipc.handle(ch.mounted, (e, raw: unknown): OnlineLandingWait | void => {
      if (!top(e)) throw new Error('forbidden')
      if (raw === null) { changeMount(e, { online: undefined }); return }
      const ref = parseOnlineVaultRef(raw)
      if (!ref || ref.account !== deps.account()) throw new Error('account_changed')
      const scope: LandingScope = { kind: 'online', ref }
      if (seal && sameScope(scope, seal.scope) && e.sender !== seal.owner) return { state: 'waiting', id: seal.id }
      changeMount(e, { online: ref })
    })
    ipc.handle(ch.wait, (e, id: unknown) => {
      if (!top(e)) throw new Error('forbidden')
      if (seal && seal.id === id) return seal.done
    })
    ipc.handle(ch.prepared, (e, id: unknown, ok: unknown) => {
      const request = seal
      if (!request || request.id !== id || !top(e) || !request.waiting.delete(e.sender)) return
      if (ok !== true) release(request)
      else if (!request.waiting.size) request.ready(true)
    })
    ipc.handle(ch.release, (e, id: unknown) => {
      const request = seal
      if (request && request.id === id && request.owner === e.sender && top(e)) return release(request)
    })
    ipc.handle(ch.stop, (e, root: unknown) => {
      if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0') || !deps.drainLocalWrites) return null
      return prepareSeal(e, { kind: 'local', root }, async (request) => {
        await deps.drainLocalWrites!()
        return request.id
      }, () => true)
    })
    ipc.handle(ch.seal, async (e, raw: unknown, attempt?: { bindingId?: unknown; root?: unknown }): Promise<OnlineLandingSeal | null> => {
      const ref = parseOnlineVaultRef(raw)
      if (!ref) return null
      const download = typeof attempt?.bindingId === 'string' ? tracked.get(attempt.bindingId) : undefined
      const continuous = () => !deps.engineIdentity || !!download?.instance && download.instance === deps.engineIdentity() &&
        download.root === attempt?.root && sameOnlineLibrary(download.ref, ref)
      if (!continuous()) return null
      return prepareSeal(e, { kind: 'online', ref }, async (request, at) => {
        const { id, prefix } = request
        request.tracked = download
        const keys = vaultKeys(ref)
        await Promise.allSettled([...pending].filter((write) => keys.includes(write.key) && write.paths.some((p) => touches(p, prefix))).map((write) => write.task))
        if (seal !== request || request.releasing || !continuous() || !sameOnlineLibrary(deps.opened(), ref)) return null
        let engineResult: Awaited<OnlineLandingEngineLease['result']> = null
        if (deps.sealEngine) {
          const engine = deps.sealEngine(ref, id)
          if (!engine) return null
          request.engine = engine
          engineResult = await engine.result
          if (engineResult?.state !== 'sealed' || !engine.valid()) return null
        }
        const result: OnlineLandingSeal = { id, sealedAt: engineResult ? Date.now() : at, receipts: [], uncertain: [], hidden: [] }
        const latest = new Map<string, OnlineWriteReceipt | null>()
        const merge = (path: string, receipt: OnlineWriteReceipt | null) => {
          const prior = latest.get(path)
          if (prior === undefined) latest.set(path, receipt)
          else if (prior && receipt && prior.fileId === receipt.fileId && (prior.seq !== receipt.seq || prior.hash === receipt.hash)) {
            latest.set(path, receipt.seq > prior.seq ? receipt : prior)
          } else latest.set(path, null)
        }
        for (const key of keys) {
          for (const [path, receipt] of receipts.get(key) ?? []) merge(path, receipt)
        }
        if (engineResult?.state === 'sealed') {
          for (const receipt of engineResult.receipts) merge(prefix + receipt.path, receipt)
          for (const path of engineResult.uncertain) merge(prefix + path, null)
        }
        for (const [wire, receipt] of latest) {
          if (!touches(wire, prefix)) continue
          const path = within(wire, prefix) ? wire.slice(prefix.length) : wire
          if (path && hidden(path)) result.hidden.push(path)
          else if (path && receipt) result.receipts.push({ ...receipt, path })
          else result.uncertain.push(path)
        }
        return result
      }, () => continuous() && sameOnlineLibrary(deps.opened(), ref))
    })
  }

  function wrap(channel: string, run: Relay): Relay {
    if (channel === 'vaultsync:get') readBindings = run
    if (bindingWrites.has(channel)) return async (e, ...args) => {
      if (!deps.trusted(e)) return run(e, ...args)
      bindingRevision++
      changingBindings++
      try { return await run(e, ...args) } finally { changingBindings-- }
    }
    const accountFetch = channel === 'cloud:fetch'
    const upload = channel === 'cloudvault:upload'
    if (!accountFetch && !upload && channel !== 'cloudvault:fetch') return run
    return async (e, ...args) => {
      const options = accountFetch ? args[0] : args[2]
      const method = upload ? 'POST' : String(accountFetch ? options?.method ?? 'GET' : args[0]).toUpperCase()
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || !deps.trusted(e)) return run(e, ...args)
      const route = contentRoute(accountFetch ? options?.path : args[upload ? 0 : 1], method)
      const account = deps.account()
      if (!account || !route) return run(e, ...args)
      const { vaultId, resource, queryPath } = route
      const key = JSON.stringify([account, vaultId])
      const body = upload ? undefined : accountFetch ? options?.body : options?.json
      const part = upload && Array.isArray(args[1]) ? args[1].find((item) => item?.name === 'path' && item.filename === undefined) : undefined
      const uploadPath = part?.bytes instanceof Uint8Array && part.bytes.byteLength <= 8192 ? new TextDecoder().decode(part.bytes) : undefined
      // Folder operations can affect an entire subtree, including descendants that the request doesn't list.
      const rawPaths = [uploadPath, body?.path, body?.from, body?.to, body?.parent, body?.dest, accountFetch ? queryPath : options?.query?.path]
      const paths = rawPaths.filter((p): p is string => typeof p === 'string').map((p) => p.normalize('NFC').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
      if (!paths.length) paths.push('')
      const request = seal
      if (request?.sealed && request.scope.kind === 'online' && vaultKeys(request.scope.ref).includes(key) &&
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
        if (deps.account() !== account) {
          for (const path of paths) remember(path, null)
        } else if (r?.status && r.status >= 200 && r.status < 300) {
          const path = (upload ? data?.path : body?.path) as unknown
          if ((upload || (method === 'PUT' && resource === 'file')) && typeof path === 'string' &&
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

  async function commitGuard(event: IpcMainInvokeEvent, landing: OnlineLandingCommit): Promise<(() => boolean) | null> {
    const request = seal
    const { id, ref, binding } = landing
    const revision = bindingRevision
    const valid = () => !!request?.drained && seal === request && request.id === id && (!request.engine || request.engine.valid()) &&
      (!deps.engineIdentity || !!request.tracked?.instance && request.tracked.instance === deps.engineIdentity() &&
        request.tracked.bindingId === binding.id && request.tracked.root === binding.root) &&
      request.scope.kind === 'online' && request.owner === event.sender && event.sender === deps.main() &&
      top(event) && sameOnlineLibrary(request.scope.ref, ref) && sameOnlineLibrary(deps.opened(), ref) &&
      revision === bindingRevision && changingBindings === 0
    if (!valid() || !readBindings) return null
    const reply = await readBindings(event) as { ok?: boolean; value?: { mode?: string; bindings?: unknown[] } } | undefined
    if (!valid() || !reply?.ok || reply.value?.mode !== 'full' || !Array.isArray(reply.value.bindings)) return null
    const match = reply.value.bindings.find((raw) => {
      const row = raw as { id?: unknown; root?: unknown; generation?: unknown; enabled?: unknown; paused?: unknown;
        state?: unknown; role?: unknown; scope?: { mode?: unknown }; target?: { kind?: unknown; vaultId?: unknown; prefix?: unknown } } | null
      return row?.id === binding.id && row.root === binding.root && row.generation === binding.generation &&
        row.enabled === true && row.paused === false && row.state === 'active' && row.role === 'primary' && row.scope?.mode === 'all' &&
        row.target?.kind === 'penzor' && row.target.vaultId === ref.vaultId && row.target.prefix === ref.prefix
    })
    if (!match) return null
    if (request?.engine && !await request.engine.renew()) {
      await release(request)
      return null
    }
    return valid() ? valid : null
  }

  function committed(id: string) {
    if (seal?.id === id) {
      seal.committed = true
      if (seal.tracked) tracked.delete(seal.tracked.bindingId)
    }
  }

  return { register, wrap, commitGuard, committed, localMounted, blocksLocalWrite, waitForLocalMount }
}
