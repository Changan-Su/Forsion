import type { MediaFailure } from '@lcl/engine/media'
import { MEDIA_SCHEME } from '../../../shared/pluginSites'

export class MediaError extends Error {
  constructor(readonly reason: MediaFailure, readonly status = 0) { super(reason) }
}

/** URL.origin is "null" for a scheme of our own. */
export const sourceOrigin = (url: URL): string => url.protocol === MEDIA_SCHEME + ':' ? url.protocol + '//' + url.host : url.origin

export function streamRequest(origin: string, target: string, init: RequestInit) {
  let url: URL
  try { url = new URL(target) } catch { throw new MediaError('denied') }
  // `forsion-media:` is our own read handle for a plugin's video (electron/pluginSites/media.ts). A playlist under it only
  // names addresses under the same handle; the main process checks each one.
  if (sourceOrigin(url) !== origin || !['https:', MEDIA_SCHEME + ':'].includes(url.protocol) || url.username || url.password) throw new MediaError('denied')
  return new Request(url.href, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors' })
}

function wait(signal: AbortSignal, delay?: number) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const timer = delay == null ? undefined : setTimeout(done, delay)
    function done() {
      clearTimeout(timer)
      window.removeEventListener('online', done)
      signal.removeEventListener('abort', done)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    if (delay == null) window.addEventListener('online', done, { once: true })
    signal.addEventListener('abort', done, { once: true })
  })
}

export interface MediaRead {
  origin: string
  url: string
  signal: AbortSignal
  limit: number
  range?: [number, number]
  allowWhole?: boolean
  onStart?: (size: number) => void
  onBytes?: (n: number) => void
  onRetry?: (attempt: number) => void
}

// The byte range is half-open. Only the initial request may fall back to a bounded whole file.
export function checkRange(header: string | null, [start, end]: [number, number]) {
  const parts = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header ?? '')
  const total = Number(parts?.[3])
  if (!parts || !Number.isSafeInteger(total) || total <= start || Number(parts[1]) !== start
    || Number(parts[2]) + 1 !== Math.min(total, end)) throw new MediaError('range')
  return total
}

async function readOnce(o: MediaRead) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  let timer: ReturnType<typeof setTimeout>
  const touch = () => { clearTimeout(timer); timer = setTimeout(abort, 15_000) }
  o.signal.addEventListener('abort', abort, { once: true })
  touch()
  try {
    const headers = new Headers()
    if (o.range) headers.set('Range', 'bytes=' + o.range[0] + '-' + (o.range[1] - 1))
    const response = await fetch(streamRequest(o.origin, o.url, { signal: controller.signal, headers }))
    const status = response.status
    if (status === 401 || status === 403) throw new MediaError('denied', status)
    if (status === 408 || status === 429 || status >= 500) throw new MediaError('network', status)
    if (!response.ok || !response.body) throw new MediaError('load', status)
    const partial = status === 206
    if (partial && !o.range || o.range && !partial && !o.allowWhole) throw new MediaError('range')
    const total = partial ? checkRange(response.headers.get('content-range'), o.range!) : null
    const count = total != null ? Math.min(o.range![1], total) - o.range![0] : null
    const size = Number(response.headers.get('content-length'))
    const cap = count ?? o.limit
    if (cap > o.limit || size > cap) throw new MediaError('size')
    o.onStart?.(count ?? size)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      touch()
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > cap) throw new MediaError('size')
      chunks.push(value)
      o.onBytes?.(bytes)
    }
    if (!bytes || count != null && bytes !== count) throw new MediaError('network')
    const data = new Uint8Array(bytes)
    let offset = 0
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }
    return { data: data.buffer, total, status, validator: response.headers.get('etag') ?? response.headers.get('last-modified') }
  } finally {
    clearTimeout(timer!)
    o.signal.removeEventListener('abort', abort)
    controller.abort()
  }
}

/** One retry budget per read. hls.js must not compound these retries. */
export async function readMedia(o: MediaRead) {
  // Re-read after asynchronous I/O. Connectivity can change while a response is in flight.
  const isOffline = () => navigator.onLine === false
  let retries = 0
  for (;;) {
    if (o.signal.aborted) throw o.signal.reason
    if (isOffline()) {
      await wait(o.signal)
      continue
    }
    try { return await readOnce(o) }
    catch (error) {
      if (o.signal.aborted) throw o.signal.reason
      if (error instanceof MediaError && error.reason !== 'network') throw error
      if (isOffline()) continue
      if (retries >= 3) throw new MediaError('network')
      const delay = (900 + Math.random() * 200) * 2 ** retries++
      o.onRetry?.(retries)
      await wait(o.signal, delay)
    }
  }
}
