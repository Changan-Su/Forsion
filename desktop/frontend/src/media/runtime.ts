import { playbackGate, watchHlsStartup, type PlaybackPolicy } from './playback'
import { attachCaptions } from './captions'
import type { MediaFailure, MediaFeature, MediaHost, MediaRef, MediaRequest, MediaSession, MediaState, MediaSelection, MediaTracks } from '@lcl/engine/media'

export interface MediaInput {
  format: 'file' | 'hls' | 'direct'
  url: string
  /** Only trusted host resolvers can issue and renew a versioned resource. */
  version?: string
  expiresAt?: number
  renew?: (signal: AbortSignal) => Promise<MediaInput>
  captions?: { url: string; lang: string; label: string }
}

export interface Driver {
  readonly id: string
  readonly apiMajor: 1
  probe(input: MediaInput): readonly MediaFeature[]
  /** Load code before touching the surface. Only the current session may attach. */
  prepare(input: MediaInput, signal: AbortSignal): Promise<Attach> | Attach
}
type SelectTrack = (kind: MediaSelection, index: number) => void
export type Attach = (
  el: HTMLMediaElement,
  fail: (reason: MediaFailure, status?: number) => void,
  controls: (tracks: MediaTracks, select: SelectTrack) => void,
) => () => void

export function createMediaRuntime(resolve: (ref: MediaRef) => MediaInput | null, policy: PlaybackPolicy = {}) {
  const drivers = new Map<string, Driver>()
  const surfaces = new Map<HTMLMediaElement, { session: MediaSession; owner: object; pause: () => void }>()
  let audible: HTMLMediaElement | undefined
  let disposed = false
  let teardown: (() => void) | undefined
  let claim: (() => void) | undefined
  function observeWindow() {
    if (teardown) return
    const life = new AbortController()
    const { signal } = life
    const pause = () => {
      for (const [el, entry] of surfaces) {
        if (el !== document.pictureInPictureElement) entry.pause()
      }
    }
    window.addEventListener('pagehide', pause, { signal })
    window.addEventListener('forsion:media-interruption', pause, { signal })
    let focus: BroadcastChannel | undefined
    try {
      focus = new BroadcastChannel('forsion-media-focus')
      focus.onmessage = () => { if (audible && !audible.paused && !audible.muted) audible.pause() }
      claim = () => focus?.postMessage('playing')
    } catch { /* Some embedded environments disable same-origin channels. */ }
    teardown = () => { life.abort(); focus?.close(); claim = undefined }
  }

  function register(driver: Driver) {
    if (disposed || driver.apiMajor !== 1 || !driver.id || drivers.has(driver.id)) throw new Error('Invalid media driver')
    drivers.set(driver.id, driver)
    let active = true
    // Withdrawal drains existing sessions. Explicit host disposal also cancels them.
    return () => {
      if (active) drivers.delete(driver.id)
      active = false
    }
  }

  function select(request: MediaRequest) {
    const input = disposed ? null : resolve(request.ref)
    const matches = []
    if (input) {
      for (const driver of drivers.values()) {
        try {
          const features = driver.probe(input)
          if (features.includes('play') && request.require?.every(f => features.includes(f)) !== false) {
            matches.push({ driver, features })
          }
        } catch { /* One unavailable backend does not remove the others. */ }
      }
    }
    return { input, matches }
  }

  const host: MediaHost = {
    probe: request => select(request).matches[0]?.features ?? [],
    releaseOwner(owner) {
      for (const entry of [...surfaces.values()]) if (entry.owner === owner) entry.session.close()
    },
    dispose() {
      disposed = true
      teardown?.()
      drivers.clear()
      for (const { session } of [...surfaces.values()]) session.close()
    },
    open(request, el, owner) {
      if (disposed) throw new Error('Media host disposed')
      surfaces.get(el)?.session.close()
      const { input, matches } = select(request)
      const controller = new AbortController()
      const { signal } = controller
      const gate = playbackGate(el, signal, policy)
      // Pause also cancels recovery while the old source is detached.
      let resumePending = false
      function pause() {
        resumePending = false
        gate.pause()
      }
      let finalState: MediaState | undefined
      const listeners = new Set<(state: MediaState) => void>()
      let phase: MediaState['phase'] = 'opening'
      let error: MediaFailure | undefined
      let tracks: MediaTracks | undefined
      let selectTrack: SelectTrack | undefined
      let attempt: AbortController | undefined
      let detach: (() => void) | undefined
      let features: readonly MediaFeature[] = []
      function state(): MediaState {
        if (finalState) return finalState
        const rangesMs: [number, number][] = []
        for (let i = 0; i < el.seekable.length; i++) rangesMs.push([el.seekable.start(i) * 1000, el.seekable.end(i) * 1000])
        return { phase, tracks, positionMs: el.currentTime * 1000, durationMs: Number.isFinite(el.duration) ? el.duration * 1000 : null, rangesMs, error }
      }
      function notify() {
        if (!listeners.size) return
        const snapshot = state()
        for (const listener of listeners) {
          try { listener(snapshot) } catch { /* A consumer cannot interrupt host cleanup. */ }
        }
      }
      function fail(reason: MediaFailure) {
        if (signal.aborted || error) return
        error = reason
        phase = 'failed'
        el.pause()
        notify()
        // Abort outstanding siblings after hls.js finishes the current callback.
        queueMicrotask(() => { if (!signal.aborted) stopAttempt() })
      }
      function listen(event: string, next?: MediaState['phase']) {
        el.addEventListener(event, () => {
          if (signal.aborted || error || renewing || attempt?.signal.aborted) return
          if (event === 'playing' && gate.blocked()) { el.pause(); return }
          if (next) phase = next
          if (event === 'timeupdate' && !el.seeking && el.readyState >= 1) confirmed = el.currentTime
          if (event === 'volumechange' && el.muted && audible === el) audible = undefined
          if ((event === 'playing' || (event === 'volumechange' && !el.paused)) && !el.muted) {
            if (audible && audible !== el) audible.pause()
            if (audible !== el || event === 'playing') claim?.()
            audible = el
          }
          notify()
        }, { signal })
      }
      const session: MediaSession = {
        state,
        subscribe(listener) {
          if (!signal.aborted) { listeners.add(listener); listener(state()) }
          return () => { listeners.delete(listener) }
        },
        async command(action) {
          if (signal.aborted || error || (!detach && action.type !== 'pause')) throw new Error('Media unavailable')
          switch (action.type) {
            case 'select': {
              if (!tracks || !selectTrack) throw new Error('No tracks')
              const list = action.kind === 'level' ? tracks.levels : action.kind === 'audioTrack' ? tracks.audio : tracks.subtitles
              if (!Number.isInteger(action.index) || action.index >= list.length || action.index < (action.kind === 'audioTrack' ? 0 : -1)) throw new Error('Invalid track')
              selectTrack(action.kind, action.index)
              return
            }
            case 'play': return gate.play(attempt!.signal, input?.format === 'hls', true)
            case 'pause': pause(); return
            case 'seek':
              if (!features.includes('seek') || !Number.isFinite(action.atMs) || action.atMs < 0 || el.readyState < 1) throw new Error('Cannot seek')
              if (el.seekable.length && !state().rangesMs.some(([a, b]) => action.atMs >= a && action.atMs <= b)) throw new Error('Outside seekable range')
              el.currentTime = action.atMs / 1000
              return
            case 'rate':
              if (!features.includes('rate') || !Number.isFinite(action.value) || action.value <= 0) throw new Error('Invalid playback rate')
              el.playbackRate = action.value
          }
        },
        close() {
          if (signal.aborted) return
          if (surfaces.get(el)?.session === session) surfaces.delete(el)
          if (audible === el) audible = undefined
          phase = 'closed'
          finalState = state()
          controller.abort()
          attempt?.abort()
          try { detach?.() } finally { notify(); listeners.clear() }
        },
      }
      // A close subscriber may have rebound the same element or replaced the host.
      if (disposed || surfaces.has(el)) {
        session.close()
        return session
      }
      surfaces.set(el, { session, owner, pause })
      let confirmed = 0
      let renewing = false
      let renewed = false
      let fallbackUsed = false
      const recover = (source: MediaInput, reason: MediaFailure, status?: number) => {
        if (signal.aborted || error || renewing) return
        const expired = source.expiresAt != null && source.expiresAt <= Date.now()
        if (!renewed && expired && source.version && source.renew && (reason === 'expired' || status === 401 || status === 403)) {
          renewing = renewed = true
          resumePending = !el.paused && !el.ended
          const at = confirmed
          stopAttempt()
          phase = 'opening'
          notify()
          void Promise.resolve().then(() => {
            if (signal.aborted) throw signal.reason
            return source.renew!(signal)
          }).then(next => {
            if (signal.aborted) return
            renewing = false
            if (next.version !== source.version || next.format !== source.format || new URL(next.url).origin !== new URL(source.url).origin
              || next.expiresAt != null && next.expiresAt <= Date.now()) return fail('expired')
            void start(next, 0, at)
          }).catch(() => fail('expired'))
          return
        }
        if (reason === 'decode' && matches.length > 1 && !fallbackUsed) {
          fallbackUsed = true
          resumePending = !el.paused
          stopAttempt()
          void start(source, 1, confirmed)
          return
        }
        fail(reason)
      }
      function stopAttempt() {
        attempt?.abort()
        const cleanup = detach
        detach = undefined
        tracks = undefined
        selectTrack = undefined
        cleanup?.()
      }
      async function start(source: MediaInput, index = 0, at = 0) {
        if (signal.aborted) return
        const match = matches[index]
        if (!match) return fail('unsupported')
        attempt = new AbortController()
        const current = attempt.signal
        const failed = (reason: MediaFailure, status?: number) => {
          if (!current.aborted) recover(source, reason, status)
        }
        let attach: Attach
        try { attach = await match.driver.prepare(source, current) }
        catch {
          if (current.aborted) return
          if (!index && !fallbackUsed && matches.length > 1) {
            fallbackUsed = true
            stopAttempt()
            return void start(source, 1, at)
          }
          return fail('load')
        }
        if (current.aborted) return
        features = match.features
        if (policy.webKit && source.format === 'hls') watchHlsStartup(el, current)
        el.addEventListener('error', () => {
          // A WebView poster error has no media error. Let the HLS driver try one decoder recovery.
          if (!el.error) return
          if (el.error.code === 3 && source.format === 'hls') {
            const timer = setTimeout(() => { if (!current.aborted && el.error) failed('decode') }, 1000)
            current.addEventListener('abort', () => clearTimeout(timer), { once: true })
          } else failed(el.error.code === 3 ? 'decode' : 'load')
        }, { signal: current })
        if (at || resumePending) el.addEventListener('loadedmetadata', () => {
          if (current.aborted) return
          if (at && (!Number.isFinite(el.duration) || at < el.duration)) el.currentTime = at
          if (resumePending) {
            resumePending = false
            void gate.play(current, source.format === 'hls', false).catch(() => {})
          }
        }, { once: true, signal: current })
        try {
          const cleanup = attach(el, failed, (available, choose) => {
            if (!current.aborted) { tracks = available; selectTrack = choose; notify() }
          })
          if (current.aborted) cleanup()
          else {
            detach = cleanup
            if (source.captions) attachCaptions(source, el, current)
          }
        } catch { failed('load') }
      }
      listen('loadedmetadata', 'ready')
      listen('playing', 'playing')
      listen('volumechange')
      listen('waiting', 'buffering')
      listen('pause', 'paused')
      listen('ended', 'ended')
      listen('timeupdate')
      listen('seeked')
      if (!input) fail('denied')
      else if (!matches.length) fail('unsupported')
      else if (input.expiresAt != null && input.expiresAt <= Date.now()) recover(input, 'expired')
      else void start(input)
      return session
    },
  }
  return { host, register, observeWindow }
}
