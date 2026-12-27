import { setMediaHost, type MediaRef } from '@lcl/engine/media'
import { webviewUrlAllowed } from '@amadeus-shared/dashboard'
import { MediaError, readMedia } from './network'
import { prepareHls } from './hls'
export { streamRequest } from './network'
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
  // A plugin's video, read through a handle the main process made. mountVideoPlayer is the only caller that knows one.
  if (ref.source === 'site') {
    const m = /^(hls|file) (forsion-media:\/\/[0-9a-f-]{36}\/[0-9a-f-]{36})$/.exec(ref.resourceId)
    return m ? { format: m[1] as 'hls' | 'file', url: m[2] } : null
  }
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

const PREVIEW_LIMIT = 64 * 1024 * 1024
const RANGE_SIZE = 1024 * 1024
export const previewDriver: Driver = {
  id: 'https-preview',
  apiMajor: 1,
  probe: input => input.format === 'direct' ? ['play', 'seek', 'rate'] : [],
  prepare: (input, signal) => (el, fail) => {
    let dispose: (() => void) | undefined
    const report = (error: unknown) => {
      if (!signal.aborted) fail(error instanceof MediaError ? error.reason : 'load', error instanceof MediaError ? error.status : undefined)
    }
    async function load() {
      const url = new URL(input.url)
      const webm = /[.]webm$/i.test(url.pathname)
      const options = { origin: url.origin, url: input.url, signal, limit: PREVIEW_LIMIT }
      const first = await readMedia({ ...options, range: webm ? undefined : [0, RANGE_SIZE], allowWhole: true })
      if (signal.aborted) return
      if (first.total && first.total > first.data.byteLength) {
        // A browser may play a whole file whose tracks cannot be remuxed into SourceBuffers.
        const whole = async () => {
          const result = await readMedia(options)
          if (signal.aborted) return
          if (result.validator !== first.validator || result.data.byteLength !== first.total) throw new MediaError('range')
          show(result.data)
        }
        if (typeof MediaSource === 'undefined') {
          if (first.total > PREVIEW_LIMIT) throw new MediaError('unsupported')
          return whole()
        }
        const { attachMp4 } = await import('./mp4')
        if (!signal.aborted) dispose = attachMp4(el, options, first, (reason, status) => {
          if (signal.aborted) return
          if (reason !== 'unsupported' || first.total! > PREVIEW_LIMIT) return fail(reason, status)
          dispose?.()
          dispose = undefined
          void whole().catch(report)
        })
        return
      }
      show(first.data)
    }
    function show(data: ArrayBuffer) {
      const webm = /[.]webm$/i.test(new URL(input.url).pathname)
      const type = webm ? 'video/webm' : 'video/mp4'
      const objectUrl = URL.createObjectURL(new Blob([data], { type }))
      dispose = () => URL.revokeObjectURL(objectUrl)
      el.src = objectUrl
    }
    void load().catch(report)
    return () => { reset(el); dispose?.() }
  },
}

export const hlsDriver: Driver = {
  id: 'hls-mse',
  apiMajor: 1,
  probe: input => input.format === 'hls' && typeof window !== 'undefined' && ('MediaSource' in window || 'ManagedMediaSource' in window) && typeof fetch !== 'undefined'
    ? ['play', 'seek', 'rate', 'adaptive', 'audioTracks', 'subtitles'] : [],
  prepare: prepareHls,
}

export function installMediaLayer(resolveVersioned?: (ref: MediaRef) => MediaInput | null, requireExplicitResume = false) {
  const runtime = createMediaRuntime(ref => {
    if (ref.source !== 'versioned') return resolve(ref)
    const input = resolveVersioned?.(ref)
    if (!input?.version || streamInput(input.url)?.format !== input.format) return null
    return input
  }, { requireExplicitResume, webKit: typeof navigator !== 'undefined' && navigator.vendor?.startsWith('Apple') })
  if (typeof window !== 'undefined') runtime.observeWindow()
  runtime.register(elementDriver)
  runtime.register(previewDriver)
  runtime.register(hlsDriver)
  return setMediaHost(runtime.host)
}
