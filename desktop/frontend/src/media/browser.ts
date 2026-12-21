import { setMediaHost, type MediaRef } from '@lcl/engine/media'
import { webviewUrlAllowed } from '@amadeus-shared/dashboard'
import { createMediaRuntime, type Driver, type MediaInput } from './runtime'

/** Only explicitly activated HTTPS embeds enter the stream pipeline. */
export function streamInput(raw: string): MediaInput | null {
  if (!webviewUrlAllowed(raw)) return null
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (/\.m3u8$/i.test(url.pathname)) return { format: 'hls', url: url.href }
  if (/\.(mp4|webm)$/i.test(url.pathname)) return { format: 'direct', url: url.href }
  return null
}

function resolve(ref: MediaRef): MediaInput | null {
  if (ref.source === 'embed') return streamInput(ref.resourceId)
  // Existing View URLs come from the host's vault / file bridges, never a plugin.
  if (ref.source === 'file' && ref.resourceId) return { format: 'file', url: ref.resourceId }
  return null
}

function reset(el: HTMLMediaElement) {
  el.pause()
  el.removeAttribute('src')
  el.load()
}

export const elementDriver: Driver = {
  id: 'html-media',
  apiMajor: 1,
  probe: input => input.format === 'file' ? ['play', 'seek', 'rate'] : [],
  prepare: input => el => {
    el.src = input.url
    return () => reset(el)
  },
}

/** Apply the same policy to playlists, keys, subtitles, init segments and fragments. */
export function streamRequest(origin: string, target: string, init: RequestInit) {
  const url = new URL(target)
  if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password) throw new Error('Media origin denied')
  return new Request(url.href, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors' })
}

// Remote single files are bounded previews. A media element following a redirect
// by itself would lose the URL policy. Long-form sources should provide HLS.
const PREVIEW_LIMIT = 64 * 1024 * 1024
export const previewDriver: Driver = {
  id: 'https-preview',
  apiMajor: 1,
  probe: input => input.format === 'direct' ? ['play', 'seek', 'rate'] : [],
  prepare: (input, signal) => (el, fail) => {
    let objectUrl: string | undefined
    async function load() {
      const url = new URL(input.url)
      const response = await fetch(streamRequest(url.origin, input.url, { signal }))
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > PREVIEW_LIMIT) {
        await response.body?.cancel()
        fail('load')
        return
      }
      const reader = response.body.getReader()
      const chunks: BlobPart[] = []
      let bytes = 0
      while (!signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > PREVIEW_LIMIT) {
          await reader.cancel()
          fail('load')
          return
        }
        chunks.push(value)
      }
      if (signal.aborted) return
      const type = /[.]webm$/i.test(url.pathname) ? 'video/webm' : 'video/mp4'
      objectUrl = URL.createObjectURL(new Blob(chunks, { type }))
      el.src = objectUrl
    }
    void load().catch(() => fail('load'))
    return () => {
      reset(el)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  },
}

export const hlsDriver: Driver = {
  id: 'hls-mse',
  apiMajor: 1,
  probe: input => input.format === 'hls' && typeof window !== 'undefined' && ('MediaSource' in window || 'ManagedMediaSource' in window) && typeof fetch !== 'undefined'
    ? ['play', 'seek', 'rate', 'live', 'adaptive'] : [],
  async prepare(input, signal) {
    const { default: Hls, FetchLoader } = await import('hls.js')
    if (signal.aborted || !Hls.isSupported()) throw new Error('HLS unavailable')
    const origin = new URL(input.url).origin
    return (el, fail) => {
      const hls = new Hls({
        loader: FetchLoader,
        fetchSetup: async (context, init) => streamRequest(origin, context.url, init),
        enableWorker: false,
        contentSteeringController: undefined,
        interstitialsController: undefined,
        enableInterstitialPlayback: false,
        maxBufferLength: 15,
        maxMaxBufferLength: 30,
        backBufferLength: 10,
        maxBufferSize: 30 * 1024 * 1024,
      })
      const cleanup = () => {
        hls.destroy()
        reset(el)
      }
      hls.on(Hls.Events.ERROR, (_, event) => {
        if (event.fatal) {
          hls.stopLoad()
          fail(event.type === Hls.ErrorTypes.MEDIA_ERROR ? 'decode' : 'load')
        }
      })
      try {
        hls.attachMedia(el)
        hls.loadSource(input.url)
        return cleanup
      } catch (error) {
        cleanup()
        throw error
      }
    }
  },
}

export function installMediaLayer() {
  const runtime = createMediaRuntime(resolve)
  runtime.register(elementDriver)
  runtime.register(previewDriver)
  runtime.register(hlsDriver)
  return setMediaHost(runtime.host)
}
