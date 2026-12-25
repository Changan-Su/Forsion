import type { ViewRef } from '@lcl/engine/detachSeam'

export interface WindowBinding { leafId: string; ticket?: unknown; file?: File }
type Playing = { element: HTMLMediaElement; remote?: string; file?: File; moving?: boolean }
const players = new Map<string, Playing>()
const prefix = 'forsion-media-move:'
const timeout = 20_000

function receiver(ticket: unknown) {
  if (typeof BroadcastChannel === 'undefined' || typeof ticket !== 'string' || !/^[0-9a-f-]{36}$/.test(ticket)) return
  return new BroadcastChannel(prefix + ticket)
}

/** An independent player has no path in the layout. Only the live source window can supply it. */
export function receiveSource(ticket: unknown, apply: (source: File | string) => void) {
  const port = receiver(ticket)
  if (!port) return
  const timer = setTimeout(stop, timeout)
  function stop() { clearTimeout(timer); port?.close() }
  port.onmessage = ({ data }) => {
    if (data?.type !== 'source') return
    stop()
    if (data.value instanceof File || typeof data.value === 'string') apply(data.value)
  }
  port.postMessage({ type: 'request' })
  return stop
}

export function bindMediaWindow(id: string, ticket: unknown, el: HTMLMediaElement, remote?: string, file?: File, cancel?: () => void) {
  const player = { element: el, remote, file }
  players.set(id, player)
  const port = receiver(ticket)
  const life = new AbortController()
  let pending = !!port && (file != null || remote != null)
  const timer = port ? setTimeout(abandon, timeout) : undefined
  function abandon() {
    if (life.signal.aborted) return
    stop()
    if (pending && players.get(id) === player) {
      players.delete(id)
      cancel?.()
    }
  }
  function stop() {
    clearTimeout(timer)
    life.abort()
    port?.close()
  }
  if (port) {
    port.postMessage({ type: 'bound' })
    const ready = () => port.postMessage({ type: 'ready' })
    let prepared = false
    port.onmessage = ({ data }) => {
      if (players.get(id) !== player || life.signal.aborted) return
      if (data?.type === 'pending') pending = true
      if (data?.type === 'cancel') { pending = true; abandon(); return }
      if (data?.type === 'prepare' && !prepared && Number.isFinite(data.at)) {
        prepared = true
        const confirm = () => port.postMessage({ type: 'prepared' })
        if (Math.abs(el.currentTime - data.at) < 0.15 && !el.seeking) confirm()
        else {
          el.addEventListener('seeked', confirm, { once: true, signal: life.signal })
          el.currentTime = data.at
        }
      } else if (data?.type === 'commit' && prepared) {
        if (data.rate >= 0.25 && data.rate <= 4) el.playbackRate = data.rate
        if (Number.isFinite(data.volume)) el.volume = Math.min(1, Math.max(0, data.volume))
        el.muted = !!data.muted
        if (Number.isFinite(data.at) && Math.abs(data.at - el.currentTime) > 0.25) el.currentTime = data.at
        if (data.play === true) void el.play().catch(() => {})
        port.postMessage({ type: 'accepted' })
        stop()
      }
    }
    if (el.readyState >= 1) ready()
    else el.addEventListener('loadedmetadata', ready, { once: true, signal: life.signal })
  }
  return () => {
    if (players.get(id) === player) players.delete(id)
    stop()
  }
}

/** Returns undefined for ordinary tabs. Never put a stream URL, File or play command in layout params. */
export function moveMediaWindow(id: string, view: ViewRef, open: (view: ViewRef) => Promise<boolean>) {
  const player = players.get(id)
  if (!player) return
  if (player.moving || !globalThis.BroadcastChannel || !globalThis.crypto?.randomUUID) return Promise.resolve(false)
  const ticket = crypto.randomUUID()
  const channel = new BroadcastChannel(prefix + ticket)
  player.moving = true
  const el = player.element
  return new Promise<boolean>(resolve => {
    let finished = false
    let prepared = false
    let committed = false
    const timer = setTimeout(() => finish(false), timeout)
    function finish(ok: boolean) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (!ok && !committed) channel.postMessage({ type: 'cancel' })
      channel.close()
      player!.moving = false
      resolve(ok && players.get(id) === player)
    }
    channel.onmessage = ({ data }) => {
      if (players.get(id) !== player || finished) return finish(false)
      if (data?.type === 'bound') channel.postMessage({ type: 'pending' })
      if (data?.type === 'request' && view.type === 'media-player') {
        channel.postMessage({ type: 'source', value: player.file ?? player.remote })
      } else if (data?.type === 'ready' && !committed) {
        prepared = true
        channel.postMessage({ type: 'prepare', at: el.currentTime })
      } else if (data?.type === 'prepared' && prepared && !committed) {
        const play = !el.paused && !el.ended
        el.pause()
        if (!el.paused) return finish(false)
        committed = true
        channel.postMessage({ type: 'commit', play, at: el.currentTime, rate: el.playbackRate, volume: el.volume, muted: el.muted })
      } else if (data?.type === 'accepted' && committed) finish(true)
    }
    void open({ ...view, params: { ...view.params, mediaMove: ticket } }).then(ok => {
      if (!ok) finish(false)
    }).catch(() => finish(false))
  })
}
