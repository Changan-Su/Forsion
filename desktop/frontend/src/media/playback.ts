export interface PlaybackPolicy {
  webKit?: boolean
  requireExplicitResume?: boolean
}

/** One gate per session. A delayed start must never survive a pause, source change or interruption. */
export function playbackGate(el: HTMLMediaElement, life: AbortSignal, policy: PlaybackPolicy) {
  let pending: { promise: Promise<void>; cancel: () => void } | undefined
  let held = false
  let activationUntil = 0
  let heldAt = 0

  function hold() {
    pending?.cancel()
    if (policy.requireExplicitResume) {
      heldAt = el.currentTime
      held = true
      activationUntil = 0
    }
  }
  function pause() {
    hold()
    el.pause()
  }
  if (policy.requireExplicitResume) {
    // Android WebView can resume on audio focus gain without an Activity transition.
    // Only a fresh interaction with this paused control can authorize native playback.
    const authorize = (e: Event) => {
      if (!e.isTrusted || !held) return
      // WebView consumes pointerdown on native controls but exposes the
      // touch pointer entering the specific media element before playback.
      if (e.type === 'pointerover' && (e as PointerEvent).pointerType !== 'touch') return
      activationUntil = 0
      if (e.target !== el || !el.paused || document.hidden) return
      if (e instanceof KeyboardEvent && ![' ', 'Enter', 'k', 'MediaPlay', 'MediaPlayPause'].includes(e.key)) return
      activationUntil = performance.now() + 800
    }
    for (const type of ['pointerover', 'pointerdown', 'keydown']) {
      window.addEventListener(type, authorize, { signal: life, capture: true })
    }
    el.addEventListener('pause', () => { if (el.paused) hold() }, { signal: life })
    el.addEventListener('seeked', () => {
      if (held && el.paused) heldAt = el.currentTime
    }, { signal: life })
    el.addEventListener('play', () => {
      if (held && (document.hidden || performance.now() >= activationUntil)) {
        // WebView may advance its clock while dispatching an unrequested
        // play. Preserve the pause point, including any user seek while held.
        const at = heldAt
        pause()
        if (!el.seeking && el.readyState >= 1 && el.currentTime > at) {
          for (let i = 0; i < el.seekable.length; i++) {
            if (el.seekable.start(i) <= at && at < el.seekable.end(i)) {
              el.currentTime = at
              break
            }
          }
        }
        return
      }
      held = false
      activationUntil = 0
    }, { signal: life })
  }
  function play(signal: AbortSignal, hls: boolean, explicit: boolean): Promise<void> {
    if (signal.aborted || life.aborted) return Promise.reject(new DOMException('Playback cancelled', 'AbortError'))
    if (explicit) held = false
    if (held) return Promise.reject(new DOMException('Playback interrupted', 'AbortError'))
    // A gesture must reach the browser synchronously. WebKit can otherwise start its
    // clock at metadata and stall before the first pair of decoded frames is ready.
    if (!hls || !policy.webKit || el.readyState >= 3 || (!el.muted && navigator.userActivation?.isActive)) {
      pending?.cancel()
      return el.play()
    }
    if (pending) return pending.promise
    let cancel!: () => void
    const promise = new Promise<void>((resolve, reject) => {
      const clear = () => {
        pending = undefined
        signal.removeEventListener('abort', cancel)
        el.removeEventListener('canplay', ready)
        el.removeEventListener('pause', cancel)
      }
      function ready() {
        if (el.readyState < 3) return
        clear()
        resolve(el.play())
      }
      cancel = () => {
        clear()
        reject(new DOMException('Playback cancelled', 'AbortError'))
      }
      signal.addEventListener('abort', cancel, { once: true })
      el.addEventListener('canplay', ready)
      el.addEventListener('pause', cancel, { once: true })
    })
    pending = { promise, cancel }
    return promise
  }
  return { pause, play, blocked: () => held }
}

/** WebKit may signal playing, seek past the initial audio offset, then freeze its
 * clock despite decoded, buffered frames. Nudge once, only inside that range. */
export function watchHlsStartup(el: HTMLMediaElement, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let started = false
  let finished = false
  const cancel = () => clearTimeout(timer)
  const check = () => {
    cancel()
    const at = el.currentTime
    if (finished || !started || el.paused || el.seeking || el.ended) return
    if (at >= 0.5) { finished = true; return }
    timer = setTimeout(() => {
      if (signal.aborted || el.paused || el.seeking || el.ended || document.hidden || el.playbackRate <= 0) return
      if (el.currentTime >= 0.5) { finished = true; return }
      if (el.currentTime !== at || el.readyState < 3 || !el.buffered.length) return
      if (el.buffered.start(0) > at || el.buffered.end(0) < at + 0.25) return
      finished = true
      el.currentTime = at + 0.01
    }, 850)
  }
  el.addEventListener('playing', () => { started = true; check() }, { signal })
  el.addEventListener('seeked', check, { signal })
  el.addEventListener('seeking', cancel, { signal })
  el.addEventListener('pause', cancel, { signal })
  signal.addEventListener('abort', cancel, { once: true })
}
