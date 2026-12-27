/**
 * `capture()` returns video pixels without a source address or read handle.
 * The main process checks permission on every read and before delivering a capture.
 */
import { useEffect, useRef, useState } from 'react'
import { mountHostReact } from '@lcl/components'
import { mediaForOwner, type MediaFailure, type MediaSession, type MediaState } from '@lcl/engine/media'
import type { OpenedVideo, PluginSitesCall, SitesFailure, VideoFailure } from '../../../../shared/pluginSites'
import { registerMessages, useI18n, HostLocaleProvider } from '../../i18n'
import { MediaControls } from '../../media/MediaControls'
import { useMediaStatus } from '../../media/useMediaSurface'
import type { PluginVideoError, PluginVideoPlayerHandle, PluginVideoPlayerOptions, PluginVideoState } from './types'

registerMessages({
  'pluginvideo.opening': { zh: '正在打开视频…', en: 'Opening the video…' },
  'pluginvideo.notAllowed': { zh: '你没有允许从 {hosts} 读取视频。', en: 'You have not allowed loading video from {hosts}.' },
  'pluginvideo.expired': { zh: '网站不再提供这个地址，可能已经过期。', en: 'The website no longer serves this address. It may have expired.' },
  'pluginvideo.unsupported': { zh: '这个视频的格式不支持播放。', en: "This video's format isn't supported." },
  'pluginvideo.network': { zh: '视频读取中断。请检查网络后重试。', en: 'Loading the video was interrupted. Check your connection and try again.' },
})

const TEXT = { expired: 'pluginvideo.expired', unsupported: 'pluginvideo.unsupported', network: 'pluginvideo.network' } as const

const TICK_MS = 1000
const PAUSED: PluginVideoState = { phase: 'opening', position: 0, duration: null }

type Commands = Required<Omit<PluginVideoPlayerHandle, 'update' | 'dispose'>>
const captureError = (code: 'player_no_frame' | 'player_capture_failed') => Object.assign(new Error(code), { code })
const noFrame = () => captureError('player_no_frame')

// During a seek currentTime already points at the target, but drawImage can still read the previous frame.
function waitForSeek(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    function finish(event?: Event) {
      clearTimeout(timer)
      video.removeEventListener('seeked', finish)
      video.removeEventListener('error', finish)
      video.removeEventListener('emptied', finish)
      signal.removeEventListener('abort', finish)
      if (event?.type === 'seeked') resolve()
      else reject(noFrame())
    }
    const timer = setTimeout(() => finish(), 3000)
    video.addEventListener('seeked', finish)
    video.addEventListener('error', finish)
    video.addEventListener('emptied', finish)
    signal.addEventListener('abort', finish)
  })
}

export async function captureVideoFrame(video: HTMLVideoElement, opts: { maxWidth?: number } | undefined, signal: AbortSignal): ReturnType<Commands['capture']> {
  const requested = opts?.maxWidth
  const limit = typeof requested === 'number' && !Number.isNaN(requested) ? Math.min(1920, Math.max(160, Math.floor(requested))) : 1280
  if (signal.aborted || video.error) throw noFrame()
  if (video.seeking) await waitForSeek(video, signal)
  const { videoWidth, videoHeight } = video
  if (signal.aborted || video.error || video.seeking || video.readyState < 2 || !videoWidth || !videoHeight || !Number.isFinite(video.currentTime)) throw noFrame()

  const scale = Math.min(1, limit / videoWidth, 1920 / videoHeight)
  const width = Math.max(1, Math.round(videoWidth * scale))
  const height = Math.max(1, Math.round(videoHeight * scale))
  let position: number, bytes: Uint8Array
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    position = video.currentTime
    context.drawImage(video, 0, 0, width, height)
    // drawImage can leave the canvas untouched. A black video frame still has alpha.
    const { data } = context.getImageData(0, 0, width, height)
    if (!data.some((value, i) => i % 4 === 3 && value > 0)) return Promise.reject(noFrame())
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (signal.aborted || video.error) throw noFrame()
    if (!blob?.size || blob.type !== 'image/jpeg') throw new Error('JPEG unavailable')
    bytes = new Uint8Array(await blob.arrayBuffer())
  } catch {
    throw signal.aborted || video.error ? noFrame() : captureError('player_capture_failed')
  }
  if (signal.aborted || video.error) throw noFrame()
  if (!bytes.byteLength) throw captureError('player_capture_failed')
  return { bytes, mime: 'image/jpeg', width, height, position }
}

/** For read and load errors the main process knows which request failed. */
async function reasonOf(call: PluginSitesCall, handle: string, error: MediaFailure): Promise<VideoFailure> {
  if (['decode', 'unsupported', 'unavailable', 'size', 'range'].includes(error)) return { reason: 'unsupported' }
  const known = await call('videoFailure', handle).catch(() => null) as VideoFailure | null
  // `load` with nothing wrong on our side: the element could not make sense of the file.
  return known ?? { reason: error === 'load' ? 'unsupported' : 'network' }
}

interface Host {
  call: PluginSitesCall
  alive(): boolean
  watch(handle: string, cb: (failure: VideoFailure) => void): () => void
  onDispose?(): void
}

function Player({ host, options, play, bind }: { host: Host; options: PluginVideoPlayerOptions; play: AbortController; bind(c: Commands): void }) {
  const { t } = useI18n()
  const slot = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLVideoElement | null>(null)
  const latest = useRef(options)
  latest.current = options
  const [session, setSession] = useState<MediaSession>()
  const [failure, setFailure] = useState<PluginVideoError | null>(null)
  const [opening, setOpening] = useState(true)
  const last = useRef<PluginVideoState>(PAUSED)
  const told = useRef({ phase: '', at: 0 })
  const seat = useRef<{ handle: string; frames: AbortController; release(): void } | null>(null)
  const { source } = options

  const tell = (next: PluginVideoState): void => {
    last.current = next
    const now = Date.now()
    if (next.phase === told.current.phase && now - told.current.at < TICK_MS) return
    told.current = { phase: next.phase, at: now }
    if (host.alive()) try { latest.current.onState?.(next) } catch (e) { console.error('[amadeus] video player onState threw', e) }
  }
  const broke = (f: VideoFailure): void => {
    if (play.signal.aborted) return
    const { position } = last.current
    const error: PluginVideoError = f.reason === 'not-allowed' ? { reason: f.reason, hosts: f.hosts ?? [], position } : { reason: f.reason, ...(f.status != null ? { status: f.status } : {}), position }
    setFailure(error)
    setOpening(false)
    if (host.alive()) try { latest.current.onError?.(error) } catch (e) { console.error('[amadeus] video player onError threw', e) }
  }

  useEffect(() => {
    const start = Math.max(0, Number(latest.current.startAt) || 0)
    last.current = { phase: 'opening', position: start, duration: null }
    told.current = { phase: '', at: 0 }
    setFailure(null)
    setOpening(true)
    void (host.call('openVideo', source) as Promise<{ ok: true; value: OpenedVideo } | { ok: false; failure: VideoFailure } | SitesFailure>).then((r) => {
      if (!r.ok) {
        if ('code' in r) console.warn(`[amadeus] video player: ${r.message}`)
        return broke('failure' in r ? r.failure : r.code === 'sites_not_allowed' ? { reason: 'not-allowed', hosts: r.hosts } : { reason: 'network' })
      }
      const { handle, kind, src } = r.value
      const close = () => { void host.call('closeVideo', handle).catch(() => {}) }
      if (play.signal.aborted) return close()
      const client = mediaForOwner({})
      if (!client || !slot.current) { close(); return broke({ reason: 'unsupported' }) }
      const el = document.createElement('video')
      if (kind === 'file') el.crossOrigin = 'anonymous'
      el.className = 'embed-video'
      el.controls = el.playsInline = true
      el.preload = 'metadata'
      const frames = new AbortController()
      const release = () => {
        if (seat.current?.handle !== handle) return
        seat.current = null
        surface.current = null
        frames.abort()
        play.signal.removeEventListener('abort', release)
        unwatch()
        close()
        client.release()
        if (el.hasAttribute('src')) { el.removeAttribute('src'); el.load() }
        el.remove()
        setSession(undefined)
      }
      const unwatch = host.watch(handle, (failure) => {
        release()
        broke(failure)
      })
      seat.current = { handle, frames, release }
      play.signal.addEventListener('abort', release, { once: true })
      // Install before the session so recovery resumes at the requested position.
      el.addEventListener('loadedmetadata', () => {
        if (frames.signal.aborted) return
        if (start > 0 && start < el.duration - 3) el.currentTime = start
        if (latest.current.autoplay !== false) void opened.command({ type: 'play' }).catch(() => {})
      }, { once: true, signal: frames.signal })
      surface.current = el
      slot.current.replaceChildren(el)
      let opened: MediaSession
      try { opened = client.open({ ref: { source: 'site', resourceId: `${kind} ${src}` } }, el) }
      catch { release(); return broke({ reason: 'unsupported' }) }
      setSession(opened)
    }, () => broke({ reason: 'network' }))
    return () => play.abort()
    // Naming a source starts a new playback, even for a retry of the same address.
  }, [play])

  const playback = useMediaStatus(session, (s: MediaState) => {
    const at = surface.current
    const current = seat.current
    if (!at || !current || current.frames.signal.aborted) return
    if (s.phase === 'closed') { current.release(); return }
    if (s.phase === 'failed') {
      current.frames.abort()
      void reasonOf(host.call, current.handle, s.error ?? 'load').then((f) => {
        if (seat.current !== current) return
        current.release()
        broke(f)
      })
      return
    }
    if (s.phase !== 'opening') setOpening(false)
    // Before the resume point is applied the element still says 0: reporting that would wipe the caller's saved position.
    const position = at.readyState >= 1 && !at.seeking ? s.positionMs / 1000 : last.current.position
    tell({ phase: s.phase === 'ready' ? 'paused' : s.phase, position, duration: s.durationMs == null ? null : s.durationMs / 1000 })
  })

  useEffect(() => {
    bind({
      play: () => { void session?.command({ type: 'play' }).catch(() => {}) },
      pause: () => { void session?.command({ type: 'pause' }).catch(() => {}) },
      seek: (at) => { if (Number.isFinite(at) && at >= 0) void session?.command({ type: 'seek', atMs: at * 1000 }).catch(() => {}) },
      state: () => last.current,
      capture: async (opts) => {
        const video = surface.current
        const current = seat.current
        if (!video || !current || !host.alive()) throw noFrame()
        try {
          return await captureVideoFrame(video, opts, current.frames.signal)
        } finally {
          // Permission can change before the stop notification reaches this player.
          const allowed = await host.call('canCaptureVideo', current.handle).catch(() => false)
          if (allowed !== true || current.frames.signal.aborted || video.error || !host.alive()) throw noFrame()
        }
      },
    })
  }, [session, bind])

  const { next } = options
  const text = failure && (failure.reason === 'not-allowed'
    ? t('pluginvideo.notAllowed', { hosts: failure.hosts.join(t('common.listSep')) }) : t(TEXT[failure.reason]))
  return <div className="am-app tangu-lovable amx-mediaview media-player-view plugin-video-player" data-opening={opening || undefined}>
    <div className="amx-mediaview-box">
      <div className="media-viewport" ref={slot} />
      {(opening || (failure && !options.onError)) && <div role="status" className="plugin-video-note">{opening ? t('pluginvideo.opening') : text}</div>}
      {(session && !failure || next) && <div className="amx-web-foot">
        {session && !failure && <MediaControls surface={surface} playback={playback} />}
        {next && <button type="button" className="embed-media-btn plugin-video-next" onClick={() => { if (host.alive()) try { next.run() } catch (e) { console.error('[amadeus] video player next threw', e) } }}>{next.label}</button>}
      </div>}
    </div>
  </div>
}

function readOptions(raw: PluginVideoPlayerOptions, base?: PluginVideoPlayerOptions): PluginVideoPlayerOptions {
  const o = { ...base, ...raw }, s = o.source as { found?: unknown; url?: unknown; referer?: unknown } | undefined
  const found = typeof s?.found === 'string' && !!s.found
  if (!s || (!found && (typeof s.url !== 'string' || !s.url || (s.referer != null && typeof s.referer !== 'string')))) {
    throw new TypeError('mountVideoPlayer needs source: { found } from ctx.sites.findVideo, or { url, referer? }')
  }
  const next = o.next && typeof o.next.run === 'function' && typeof o.next.label === 'string' ? { label: o.next.label.slice(0, 60), run: o.next.run } : undefined
  return {
    source: found ? { found: s.found as string } : { url: s.url as string, ...(s.referer ? { referer: s.referer as string } : {}) },
    startAt: o.startAt, autoplay: o.autoplay, next,
    ...(typeof o.onState === 'function' ? { onState: o.onState } : {}), ...(typeof o.onError === 'function' ? { onError: o.onError } : {}),
  }
}

export function mountPluginVideoPlayer(el: HTMLElement, first: PluginVideoPlayerOptions, host: Host): PluginVideoPlayerHandle {
  let options = readOptions(first), play = new AbortController()
  let commands: Commands = { play() {}, pause() {}, seek() {}, state: () => PAUSED, capture: () => Promise.reject(noFrame()) }
  const bind = (c: Commands): void => { commands = c }
  const tree = () => <HostLocaleProvider><Player host={host} options={options} play={play} bind={bind} /></HostLocaleProvider>
  const mounted = mountHostReact(el, tree(), () => { play.abort(); host.onDispose?.() })
  return {
    update(patch) {
      // Naming a source starts it, even when it is the one that just failed.
      options = readOptions({ ...(patch.source ? { startAt: 0 } : {}), ...patch } as PluginVideoPlayerOptions, options)
      // Invalidate the old frame synchronously, before React releases the video element.
      if (patch.source) { play.abort(); play = new AbortController() }
      mounted.render(tree())
    },
    play: () => commands.play(), pause: () => commands.pause(), seek: (at) => commands.seek(at), state: () => commands.state(),
    capture: (opts) => commands.capture(opts),
    dispose: () => mounted.dispose(),
  }
}
