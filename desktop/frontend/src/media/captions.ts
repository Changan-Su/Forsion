import { readMedia } from './network'
import type { MediaInput } from './runtime'

/** Optional sidecars share the media policy. Only the browser's WebVTT parser handles their content. */
export function attachCaptions(input: MediaInput, element: HTMLMediaElement, signal: AbortSignal) {
  const caption = input.captions
  if (!caption || input.format === 'file') return
  const track = document.createElement('track')
  track.kind = 'subtitles'
  track.label = caption.label
  track.srclang = caption.lang
  const url = new URL(input.url)
  let objectUrl: string | undefined
  const cleanup = () => {
    track.remove()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = undefined
  }
  signal.addEventListener('abort', cleanup, { once: true })
  track.addEventListener('error', cleanup, { once: true, signal })
  void readMedia({ origin: url.origin, url: caption.url, signal, limit: 2 * 1024 * 1024 }).then(({ data }) => {
    if (signal.aborted) return
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (!/^WEBVTT(?:[ \t]|\r?\n)/.test(text)) return
    objectUrl = URL.createObjectURL(new Blob([data], { type: 'text/vtt' }))
    track.src = objectUrl
    element.appendChild(track)
  }).catch(cleanup)
}
