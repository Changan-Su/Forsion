import type { LoaderCallbacks, LoaderConfiguration, LoaderContext, LoadStats } from 'hls.js'
import type { MediaFailure, MediaTracks } from '@lcl/engine/media'
import type { Attach, MediaInput } from './runtime'
import { MediaError, readMedia } from './network'

export function mediaLoader(Stats: typeof LoadStats, origin: string, failed: (reason: MediaFailure, status: number) => void) {
  return class {
    context: LoaderContext | null = null
    stats = new Stats()
    private request = new AbortController()
    private aborted?: () => void

    load(context: LoaderContext, _config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      this.context = context
      const { signal } = this.request
      const { stats } = this
      this.aborted = () => callbacks.onAbort?.(stats, context, null)
      stats.loading.start = performance.now()
      const binary = context.responseType === 'arraybuffer'
      const end = context.rangeEnd
      void readMedia({
        url: context.url, origin, signal, limit: (binary ? 32 : 2) * 1024 * 1024,
        range: end ? [context.rangeStart ?? 0, end] : undefined,
        onRetry: n => { stats.retry = n },
        onStart: size => {
          stats.loading.first = performance.now()
          stats.total = size
          stats.loaded = 0
        },
        onBytes: n => { stats.loaded = n },
      }).then(result => {
        if (signal.aborted) return
        this.aborted = undefined
        stats.loading.end = performance.now()
        stats.total = stats.loaded = result.data.byteLength
        const data = binary ? result.data : new TextDecoder().decode(result.data)
        const response = { url: context.url, data, code: result.status }
        callbacks.onProgress?.(stats, context, data, null)
        if (!signal.aborted) callbacks.onSuccess(response, stats, context, null)
      }, error => {
        if (signal.aborted) return
        this.aborted = undefined
        const e = error instanceof MediaError ? error : new MediaError('load')
        const subtitle = context.type === 'subtitleTrack' || ('frag' in context && (context.frag as {type?: string})?.type === 'subtitle')
        if (!subtitle) failed(e.reason, e.status)
        if (!signal.aborted) callbacks.onError({ code: e.status, text: e.reason }, context, null, stats)
      })
    }

    abort() {
      if (this.request.signal.aborted) return
      this.request.abort()
      if (this.aborted) { this.stats.aborted = true; this.aborted() }
    }
    destroy() { this.aborted = undefined; this.abort(); this.context = null }
  }
}

export async function prepareHls(input: MediaInput, signal: AbortSignal): Promise<Attach> {
  const { default: Hls, LoadStats } = await import('hls.js')
  if (signal.aborted || !Hls.isSupported()) throw new Error('HLS unavailable')
  const origin = new URL(input.url).origin
  return (el, fail, controls) => {
    const policy = { default: { maxTimeToFirstByteMs: 15000, maxLoadTimeMs: 60000, timeoutRetry: null, errorRetry: null } }
    const hls = new Hls({
      loader: mediaLoader(LoadStats, origin, fail),
      manifestLoadPolicy: policy, playlistLoadPolicy: policy, fragLoadPolicy: policy, keyLoadPolicy: policy,
      enableWorker: false,
      contentSteeringController: undefined,
      interstitialsController: undefined,
      enableInterstitialPlayback: false,
      maxBufferLength: 15,
      maxMaxBufferLength: 30,
      backBufferLength: 10,
      maxBufferSize: 30 * 1024 * 1024,
    })
    let verifySize: ReturnType<typeof setTimeout> | undefined
    const recoverDecoder = () => {
      const playing = !el.paused && !el.ended
      const rate = el.playbackRate
      hls.recoverMediaError()
      el.playbackRate = rate
      if (playing) void el.play().catch(() => {})
    }
    let level = -1
    const update = () => {
      level = hls.autoLevelEnabled ? -1 : hls.manualLevel
      const tracks: MediaTracks = {
        levels: hls.levels.map(l => l.height ? l.height + 'p' : Math.round(l.bitrate / 1000) + ' kbps'),
        audio: hls.audioTracks.map(t => t.name || t.lang || String(t.id + 1)),
        subtitles: hls.subtitleTracks.map(t => t.name || t.lang || String(t.id + 1)),
        level,
        audioTrack: hls.audioTrack,
        subtitleTrack: hls.subtitleTrack,
      }
      controls(tracks, (kind, index) => {
        if (kind === 'level') {
          // Flush queued frames on a manual switch. A long buffered tail can otherwise
          // keep an Android decoder on the previous resolution until the end of a clip.
          clearTimeout(verifySize)
          if (index < 0) hls.nextLevel = -1
          else {
            const target = hls.levels[index]
            hls.currentLevel = index
            // Some decoders keep outputting the old frame size after a rendition change.
            // Rebuild once only if the selected rendition is active and frames are advancing.
            if (el instanceof HTMLVideoElement && target.height) {
              const previous = el.videoHeight
              verifySize = setTimeout(() => {
                if (signal.aborted || el.paused || el.seeking || hls.manualLevel !== index || hls.currentLevel !== index) return
                if (previous && el.videoHeight === previous && Math.abs(previous - target.height) > 16) recoverDecoder()
              }, 1800)
            }
          }
        } else if (kind === 'audioTrack') hls.audioTrack = index
        else { hls.subtitleDisplay = index >= 0; hls.subtitleTrack = index }
        update()
      })
    }
    const cleanup = () => {
      clearTimeout(verifySize)
      hls.destroy()
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
    hls.on(Hls.Events.MANIFEST_PARSED, update)
    hls.on(Hls.Events.LEVEL_SWITCHED, update)
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, update)
    hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, update)
    hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, update)
    hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, update)
    let recovered = false
    hls.on(Hls.Events.ERROR, (_, event) => {
      if (event.frag?.type === 'subtitle' || event.context?.type === 'subtitleTrack' || event.details.startsWith('subtitle')) {
        // On a caption error hls.js drops a manual quality choice, and stops all loading when the error is fatal.
        if (level >= 0 && hls.autoLevelEnabled) hls.loadLevel = level
        if (hls.subtitleTrack !== -1) hls.subtitleTrack = -1
        // Without a position hls.js may resume from before the last seek.
        if (event.fatal && !signal.aborted) hls.startLoad(el.currentTime || -1)
        return
      }
      if (!event.fatal) return
      if (event.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
        recovered = true
        recoverDecoder()
        return
      }
      hls.stopLoad()
      fail(event.type === Hls.ErrorTypes.MEDIA_ERROR ? 'decode' : 'load')
    })
    try {
      // ManagedMediaSource requires explicit opt-out of remote playback on some devices.
      if (!('MediaSource' in window) && 'ManagedMediaSource' in window) el.disableRemotePlayback = true
      hls.attachMedia(el)
      hls.loadSource(input.url)
      return cleanup
    } catch (error) {
      cleanup()
      throw error
    }
  }
}
