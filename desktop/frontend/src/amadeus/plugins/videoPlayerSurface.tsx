/**
 * `ctx.ui.mountVideoPlayer`: Forsion's player and controls in a plugin's view, for video on websites the user allowed.
 * The plugin never gets the element's source or the read handle. The main process checks permission on every read.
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

/** What went wrong, told apart for the plugin. Reads fail in the main process, so ask there first; decoding fails here. */
async function reasonOf(call: PluginSitesCall, handle: string, error: MediaFailure): Promise<VideoFailure> {
  if (['decode', 'unsupported', 'unavailable', 'size', 'range'].includes(error)) return { reason: 'unsupported' }
  const known = await call('videoFailure', handle).catch(() => null) as VideoFailure | null
  // `load` with nothing wrong on our side: the element could not make sense of the file.
  return known ?? { reason: error === 'load' ? 'unsupported' : 'network' }
}

interface Host {
  call: PluginSitesCall
  alive(): boolean
  /** The user's answers for this plugin changed. */
  watch(cb: () => void): () => void
}
type Commands = { play(): void; pause(): void; seek(at: number): void; state(): PluginVideoState }

function Player({ host, options, play, bind }: { host: Host; options: PluginVideoPlayerOptions; play: number; bind(c: Commands): void }) {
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
  const seat = useRef({ handle: '', done: false })
  const { source } = options
  const key = 'found' in source ? `found ${source.found}` : `url ${source.url} ${source.referer ?? ''}`

  const tell = (next: PluginVideoState): void => {
    last.current = next
    const now = Date.now()
    if (next.phase === told.current.phase && now - told.current.at < TICK_MS) return
    told.current = { phase: next.phase, at: now }
    if (host.alive()) try { latest.current.onState?.(next) } catch (e) { console.error('[amadeus] video player onState threw', e) }
  }
  const broke = (f: VideoFailure): void => {
    const { position } = last.current
    const error: PluginVideoError = f.reason === 'not-allowed' ? { reason: f.reason, hosts: f.hosts ?? [], position } : { reason: f.reason, ...(f.status != null ? { status: f.status } : {}), position }
    setFailure(error)
    setOpening(false)
    if (host.alive()) try { latest.current.onError?.(error) } catch (e) { console.error('[amadeus] video player onError threw', e) }
  }

  useEffect(() => {
    const life = { gone: false }
    const start = Math.max(0, Number(latest.current.startAt) || 0)
    let release: (() => void) | undefined, handle = ''
    last.current = { phase: 'opening', position: start, duration: null }
    told.current = { phase: '', at: 0 }
    setFailure(null)
    setOpening(true)
    void (host.call('openVideo', source) as Promise<{ ok: true; value: OpenedVideo } | { ok: false; failure: VideoFailure } | SitesFailure>).then((r) => {
      if (r.ok) handle = r.value.handle
      if (life.gone) { if (handle) void host.call('closeVideo', handle).catch(() => {}); return }
      if (!r.ok) {
        if ('code' in r) console.warn(`[amadeus] video player: ${r.message}`)
        return broke('failure' in r ? r.failure : r.code === 'sites_not_allowed' ? { reason: 'not-allowed', hosts: r.hosts } : { reason: 'network' })
      }
      const client = mediaForOwner({})
      if (!client || !slot.current) return broke({ reason: 'unsupported' })
      const el = document.createElement('video')
      el.className = 'embed-video'
      el.controls = el.playsInline = true
      el.preload = 'metadata'
      // Before the session: it puts the element back to this point after recovering from a broken read.
      el.addEventListener('loadedmetadata', () => {
        // Too close to the end to be worth resuming: start over instead of finishing at once.
        if (start > 0 && start < el.duration - 3) el.currentTime = start
        if (latest.current.autoplay !== false) void opened.command({ type: 'play' }).catch(() => {})
      }, { once: true })
      surface.current = el
      slot.current.replaceChildren(el)
      const opened = client.open({ ref: { source: 'site', resourceId: `${r.value.kind} ${r.value.src}` } }, el)
      seat.current = { handle, done: false }
      release = () => { client.release(); el.remove(); surface.current = null; void host.call('closeVideo', handle).catch(() => {}) }
      setSession(opened)
    }, () => { if (!life.gone) broke({ reason: 'network' }) })
    return () => { life.gone = true; setSession(undefined); release?.() }
    // The source is the identity of a playback; startAt and callbacks are read when needed.
  }, [key, play])

  const playback = useMediaStatus(session, (s: MediaState) => {
    const at = surface.current
    if (s.phase === 'closed' || !at) return
    if (s.phase === 'failed') {
      if (seat.current.done) return
      seat.current.done = true
      const { handle } = seat.current
      void reasonOf(host.call, handle, s.error ?? 'load').then((f) => { if (seat.current.handle === handle) broke(f) })
      return
    }
    if (s.phase !== 'opening') setOpening(false)
    // Before the resume point is applied the element still says 0: reporting that would wipe the caller's saved position.
    const position = at.readyState >= 1 && !at.seeking ? s.positionMs / 1000 : last.current.position
    tell({ phase: s.phase === 'ready' ? 'paused' : s.phase, position, duration: s.durationMs == null ? null : s.durationMs / 1000 })
  })

  // A site taken back ends playback now, not when the buffer runs out.
  useEffect(() => {
    if (!session || failure) return
    return host.watch(() => {
      const { handle, done } = seat.current
      if (!done) void host.call('videoFailure', handle).then((f) => {
        if ((f as VideoFailure | null)?.reason !== 'not-allowed' || seat.current.handle !== handle || seat.current.done) return
        seat.current.done = true
        void session.command({ type: 'pause' }).catch(() => {})
        broke(f as VideoFailure)
      }).catch(() => {})
    })
  }, [session, failure, host])

  useEffect(() => {
    bind({
      play: () => { void session?.command({ type: 'play' }).catch(() => {}) },
      pause: () => { void session?.command({ type: 'pause' }).catch(() => {}) },
      seek: (at) => { if (Number.isFinite(at) && at >= 0) void session?.command({ type: 'seek', atMs: at * 1000 }).catch(() => {}) },
      state: () => last.current,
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
  let options = readOptions(first), plays = 0
  let commands: Commands = { play() {}, pause() {}, seek() {}, state: () => PAUSED }
  const bind = (c: Commands): void => { commands = c }
  const tree = () => <HostLocaleProvider><Player host={host} options={options} play={plays} bind={bind} /></HostLocaleProvider>
  const mounted = mountHostReact(el, tree())
  return {
    update(patch) {
      // Naming a source starts it, even when it is the one that just failed.
      options = readOptions({ ...(patch.source ? { startAt: 0 } : {}), ...patch } as PluginVideoPlayerOptions, options)
      if (patch.source) plays++
      mounted.render(tree())
    },
    play: () => commands.play(), pause: () => commands.pause(), seek: (at) => commands.seek(at), state: () => commands.state(),
    dispose: () => mounted.dispose(),
  }
}
