// The window that opened Mini owns UI commands. It submits speech through
// the same store as typed messages, even if its composer has since unmounted.
export interface VoiceStart {
  (text: string, requestId: string): Promise<string>
  close?(): void
}
let owner: { sessionId: string; channel: BroadcastChannel } | undefined

export function bindVoiceStart(sessionId: string, start: VoiceStart, cancel?: (runId: string) => void): string {
  if (owner?.sessionId === sessionId) return owner.channel.name
  owner?.channel.close()
  const channel = new BroadcastChannel('voice-start-' + crypto.randomUUID())
  owner = { sessionId, channel }
  const pending = new Map<string, { cancelled: boolean }>()
  channel.onmessage = async ({ data }) => {
    const { text, requestId, expires } = data ?? {}
    if (data?.closed) {
      const entry = pending.get(requestId)
      if (entry) entry.cancelled = true
      return
    }
    if (typeof text !== 'string' || !text.trim() || typeof requestId !== 'string' || !(expires > Date.now())) return
    if (pending.has(requestId)) return
    const entry = { cancelled: false }
    pending.set(requestId, entry)
    const runId = await start(text, requestId).catch(() => null)
    pending.delete(requestId)
    if (entry.cancelled && runId) cancel?.(runId)
    if (owner?.channel === channel) channel.postMessage({ requestId, runId })
  }
  return channel.name
}

export function voiceStartClient(name: unknown): VoiceStart {
  const pending = new Map<string, BroadcastChannel>()
  const start: VoiceStart = (text, requestId) => new Promise((resolve, reject) => {
    if (typeof name !== 'string' || !name.startsWith('voice-start-')) throw new Error('Missing voice owner')
    const channel = new BroadcastChannel(name)
    pending.set(requestId, channel)
    const timeout = setTimeout(() => {
      pending.delete(requestId)
      channel.close()
      reject(new DOMException('Voice start timed out', 'TimeoutError'))
    }, 15_000)
    channel.onmessage = ({ data }) => {
      if (data?.requestId !== requestId || !('runId' in data)) return
      clearTimeout(timeout)
      pending.delete(requestId)
      channel.close()
      if (data.runId) resolve(data.runId)
      else reject(new Error('Voice start unconfirmed'))
    }
    channel.postMessage({ text, requestId, expires: Date.now() + 15_000 })
  })
  // The opener can receive the start receipt after Mini has been destroyed.
  start.close = () => {
    for (const [requestId, channel] of pending) channel.postMessage({ requestId, closed: true })
  }
  return start
}
