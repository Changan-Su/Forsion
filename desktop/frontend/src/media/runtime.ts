import type { MediaFailure, MediaFeature, MediaHost, MediaRef, MediaRequest, MediaSession, MediaState } from '@lcl/engine/media'

export interface MediaInput {
  format: 'file' | 'hls' | 'direct'
  url: string
}

export interface Driver {
  readonly id: string
  readonly apiMajor: 1
  probe(input: MediaInput): readonly MediaFeature[]
  /** Load code before touching the surface. Only the current session may attach. */
  prepare(input: MediaInput, signal: AbortSignal): Promise<Attach> | Attach
}
type Attach = (el: HTMLMediaElement, fail: (reason: MediaFailure) => void) => () => void

export function createMediaRuntime(resolve: (ref: MediaRef) => MediaInput | null) {
  const drivers = new Map<string, Driver>()
  const surfaces = new Map<HTMLMediaElement, { session: MediaSession; owner: object }>()
  let audible: HTMLMediaElement | undefined
  let disposed = false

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
      drivers.clear()
      for (const { session } of [...surfaces.values()]) session.close()
    },
    open(request, el, owner) {
      if (disposed) throw new Error('Media host disposed')
      surfaces.get(el)?.session.close()
      const { input, matches } = select(request)
      const controller = new AbortController()
      const { signal } = controller
      let finalState: MediaState | undefined
      const listeners = new Set<(state: MediaState) => void>()
      let phase: MediaState['phase'] = 'opening'
      let error: MediaFailure | undefined
      let detach: (() => void) | undefined
      let features: readonly MediaFeature[] = []
      function state(): MediaState {
        if (finalState) return finalState
        const rangesMs: [number, number][] = []
        for (let i = 0; i < el.seekable.length; i++) rangesMs.push([el.seekable.start(i) * 1000, el.seekable.end(i) * 1000])
        return { phase, positionMs: el.currentTime * 1000, durationMs: Number.isFinite(el.duration) ? el.duration * 1000 : null, rangesMs, error }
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
        notify()
      }
      function listen(event: string, next?: MediaState['phase']) {
        el.addEventListener(event, () => {
          if (signal.aborted || error) return
          if (next) phase = next
          if ((event === 'playing' || (event === 'volumechange' && !el.paused)) && !el.muted) {
            if (audible && audible !== el) audible.pause()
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
          if (signal.aborted || error || !detach) throw new Error('Media unavailable')
          switch (action.type) {
            case 'play': return el.play()
            case 'pause': el.pause(); return
            case 'seek':
              if (!features.includes('seek') || !Number.isFinite(action.atMs) || action.atMs < 0 || el.readyState < 1) throw new Error('Cannot seek')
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
          try { detach?.() } finally { notify(); listeners.clear() }
        },
      }
      // A close subscriber may have rebound the same element or replaced the host.
      if (disposed || surfaces.has(el)) {
        session.close()
        return session
      }
      surfaces.set(el, { session, owner })
      async function start() {
        if (!input) return fail('denied')
        if (!matches.length) return fail('unsupported')
        for (const match of matches.slice(0, 2)) {
          let attach: Attach
          try { attach = await match.driver.prepare(input, signal) }
          catch { if (signal.aborted) return; continue }
          if (signal.aborted) return
          features = match.features
          listen('loadedmetadata', 'ready')
          listen('playing', 'playing')
          listen('volumechange')
          listen('waiting', 'buffering')
          listen('pause', 'paused')
          listen('ended', 'ended')
          listen('timeupdate')
          listen('seeked')
          el.addEventListener('error', () => {
            // Android WebView can emit an error for its default poster while the stream is healthy.
            if (el.error) fail(el.error.code === 3 ? 'decode' : 'load')
          }, { signal })
          try {
            const cleanup = attach(el, fail)
            if (signal.aborted) cleanup()
            else detach = cleanup
          } catch { fail('load') }
          return
        }
        fail('load')
      }
      void start()
      return session
    },
  }
  return { host, register }
}
