import { HttpError } from '../../../../web/src/amadeus/cloudHttp'
import type { CloudEventSource, CloudRelayReply, CloudTransport } from '../../../../web/src/amadeus/cloudTransport'

type RelayPort = {
  cloudInvoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  onCloudVaultEvent: (callback: (payload: unknown) => void) => () => void
}

type RelayResult = { accountGeneration?: string; error?: string }
type StreamReply = RelayResult & { ok: boolean; subscriptionId?: string; state?: string }
type StreamPush = { subscriptionId?: string; state?: string; event?: { type: string; data: unknown } }

/** Pin every request after the initial GET to the same account generation. */
export function createDesktopCloudTransport(port: RelayPort, signal: AbortSignal, onAccountChanged: () => void): CloudTransport {
  let generation: string | undefined
  let invalid = false
  const accountChanged = () => new HttpError(409, { code: 'ACCOUNT_CHANGED' })
  function checkAlive(): void {
    if (invalid || signal.aborted) throw accountChanged()
  }
  function checkReply(reply: RelayResult): void {
    checkAlive()
    if (reply.error === 'account_changed' || (generation && reply.accountGeneration && generation !== reply.accountGeneration)) {
      invalid = true
      onAccountChanged()
      throw accountChanged()
    }
  }
  function pinned(): string {
    checkAlive()
    if (!generation) throw new HttpError(0, null, 'generation_required')
    return generation
  }
  const invoke = async <T,>(channel: string, ...args: unknown[]): Promise<T> => {
    try { return await port.cloudInvoke(channel, ...args) as T }
    catch {
      checkAlive()
      throw new HttpError(0, null, 'cloud_relay_unavailable')
    }
  }
  return {
    async fetch(method, path, init) {
      checkAlive()
      const accountGeneration = method === 'GET' ? generation : pinned()
      const reply = await invoke<CloudRelayReply>('cloudvault:fetch', method, path, { query: init.query, json: init.json, ...(init.clientId === undefined ? {} : { client: init.clientId }), accountGeneration })
      checkReply(reply)
      if (!generation && reply.status >= 200 && reply.status < 300) {
        if (!reply.accountGeneration) throw new HttpError(0, null, 'generation_required')
        generation = reply.accountGeneration
      }
      return reply
    },
    async upload(path, parts, clientId) {
      const reply = await invoke<CloudRelayReply>('cloudvault:upload', path, parts, { client: clientId, accountGeneration: pinned() })
      checkReply(reply)
      return reply
    },
    async assetUrl(vaultId, ref) {
      const reply = await invoke<RelayResult & { ok: boolean; url: string; expiresAt: number; status?: number }>(
        'cloudvault:asset-url', vaultId, ref, { accountGeneration: pinned() },
      )
      checkReply(reply)
      if (!reply.ok) throw new HttpError(reply.status ?? 0, null, reply.error)
      return reply
    },
    events(vaultId) {
      const accountGeneration = pinned()
      let stopped = false
      let id: string | undefined
      const events = new EventTarget()
      const early: StreamPush[] = []
      const close = (subscription: string) => { void port.cloudInvoke('cloudvault:events:close', subscription).catch(() => {}) }
      const deliver = (push: StreamPush) => {
        if (stopped || signal.aborted || push.subscriptionId !== id) return
        if (push.state === 'open') source.onopen?.()
        else if (push.state === 'closed') source.onerror?.()
        else if (push.state === 'reset') events.dispatchEvent(new MessageEvent('reset'))
        else if (typeof push.event?.type === 'string') {
          events.dispatchEvent(new MessageEvent(push.event.type, { data: JSON.stringify(push.event.data) }))
        }
      }
      const off = port.onCloudVaultEvent((payload) => {
        if (stopped || !payload || typeof payload !== 'object') return
        if (id) deliver(payload)
        else if (early.length < 128) early.push(payload)
      })
      const source: CloudEventSource = {
        onopen: null,
        onerror: null,
        addEventListener: (type, listener) => events.addEventListener(type, listener as EventListener),
        close() {
          if (stopped) return
          stopped = true
          off()
          early.length = 0
          if (id) close(id)
        },
      }
      void invoke<StreamReply>('cloudvault:events:open', vaultId, { accountGeneration }).then((reply) => {
        id = reply.subscriptionId
        if (stopped || signal.aborted) { if (id) close(id); return }
        checkReply(reply)
        if (!reply.ok || !id) throw new Error('cloud_relay_unavailable')
        if (reply.state === 'open') source.onopen?.()
        for (const push of early.splice(0)) deliver(push)
      }).catch(() => { if (!stopped) source.onerror?.() })
      return source
    },
  }
}
