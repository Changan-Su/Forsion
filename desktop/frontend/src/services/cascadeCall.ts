import type { EngineTarget } from './engine/target'
import type { AgentConfig, AgentRunEvent } from '../types'
import type { OpenVoiceInput, VoiceInputConnection } from '../../../shared/voiceInputStream'
import { VOICE_INPUT_RATE } from '../../../shared/voiceInputStream'
import { abortRun, abortRunAndWait, expediteSteer, listActiveRuns, sendRunPartial, startRun, steerRun, subscribeRunEvents } from './agentRunService'
import { synthesizeTts } from './backendService'
import { BARGE_IN_RMS, claimCall, getCall as currentState, onCallEvent, type CallState } from './realtimeCall'
import { CALL_VOICE_BEAT_MS, CALL_VOICE_TICK_MS, postCallVoice } from './callVoice'
import { createSpeechChunker, type SpeechChunker } from './speechChunker'
import { createProgressGate, voiceProgressKey, type VoiceProgressKey } from './voiceProgress'
import { interruptChars, isFillerUtterance, isStopUtterance } from './voiceStopWords'
import { CASCADE_VOICE_HINT } from './voiceCascadeHint'
import { translate } from '../i18n'

export interface TurnPort {
  /** Null means idle. A failed read must reject. */
  activeRun(): Promise<string | null>
  start(text: string): Promise<string>
  steer(runId: string, text: string): ReturnType<typeof steerRun>
  expedite(runId: string): Promise<void>
  abort(runId: string): Promise<boolean>
}

export type TurnOutcome =
  | { kind: 'ignored' }
  | { kind: 'stopped'; runId: string | null; confirmed: boolean }
  | { kind: 'steered'; runId: string; messageId: string }
  | { kind: 'tool'; runId: string }
  | { kind: 'unconfirmed'; runId: string }
  | { kind: 'started'; runId: string }
  | { kind: 'deferred'; runId: string }

export interface TurnRouter {
  final(text: string): Promise<TurnOutcome>
  runEnded(runId: string): Promise<TurnOutcome | null>
}

export function createTurnRouter(port: TurnPort): TurnRouter {
  let chain: Promise<unknown> = Promise.resolve()
  let generation = 0
  const deferred = new Map<string, string[]>()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }
  const route = async (text: string, ticket: number): Promise<TurnOutcome> => {
    if (ticket !== generation) return { kind: 'ignored' }
    const active = await port.activeRun()
    if (ticket !== generation) return { kind: 'ignored' }
    if (!active) {
      const runId = await port.start(text)
      if (ticket !== generation) {
        await port.abort(runId)
        return { kind: 'ignored' }
      }
      return { kind: 'started', runId }
    }
    const queued = deferred.get(active)
    if (queued) { queued.push(text); return { kind: 'deferred', runId: active } }
    const reply = await port.steer(active, text)
    if (ticket !== generation) return { kind: 'ignored' }
    if (reply.ok) {
      if (reply.receiptUnknown) return { kind: 'unconfirmed', runId: active }
      if (reply.delivered === 'tool') return { kind: 'tool', runId: active }
      void port.expedite(active).catch(() => {})
      return { kind: 'steered', runId: active, messageId: reply.userMessageId || '' }
    }
    deferred.set(active, [text])
    return { kind: 'deferred', runId: active }
  }
  return {
    final: (raw) => {
      const text = raw.trim()
      if (!text || isFillerUtterance(text)) return Promise.resolve({ kind: 'ignored' })
      if (isStopUtterance(text)) {
        // Stop bypasses blocked requests and invalidates queued speech.
        generation++
        deferred.clear()
        return (async (): Promise<TurnOutcome> => {
          const active = await port.activeRun()
          return { kind: 'stopped', runId: active, confirmed: active ? await port.abort(active) : true }
        })()
      }
      const ticket = generation
      return serial(() => route(text, ticket))
    },
    runEnded: (runId) => serial(async () => {
      const queued = deferred.get(runId)
      if (!queued) return null
      deferred.delete(runId)
      const ticket = generation
      try {
        return await route(queued.join('\n'), ticket)
      } catch (e) {
        if (ticket === generation) deferred.set(runId, queued)
        throw e
      }
    }),
  }
}

// Keep only the newest hypothesis. Never send a trailing partial after its final.
function partialSender(target: EngineTarget, runId: string) {
  let epoch = 0
  let seq = 0
  let blocked = false
  let last = ''
  let lastAt = -Infinity
  let timer: number | undefined
  const cancel = (): void => {
    window.clearTimeout(timer)
    timer = undefined
  }
  const send = (text: string): void => {
    cancel()
    if (blocked || currentState()?.muted || text === last || Array.from(text).length < 2) return
    const wait = lastAt + 250 - Date.now()
    if (wait > 0) {
      timer = window.setTimeout(() => send(text), wait)
      return
    }
    last = text
    lastAt = Date.now()
    const sent = epoch
    void sendRunPartial(target, runId, text, ++seq).then((accepted) => {
      // A newer tool event supersedes a late refusal.
      if (accepted === false && sent === epoch) { blocked = true; cancel() }
    }).catch(() => {})
  }
  return {
    send, cancel,
    resume() { epoch++; blocked = false },
  }
}

export interface CascadeCallOptions {
  target: EngineTarget
  sessionId: string
  run: { model_id: string; agent_config: object }
  micId?: string
  speakerId?: string
  tts: { model: string; voice?: string; speed?: number }
  asrModelId?: string
  onActivity?: () => void
  connectedAt?: number | null
  muted?: boolean
  openVoiceInput?: OpenVoiceInput
}

export const DUCK_GAIN = 0.3
const DISCOVER_MS = 1500
const ASR_RETRIES = 3
const ASR_READY_MS = 8000
const UTTERANCE_MS = 8000

interface Clip { text: string; buffer?: Promise<AudioBuffer | null> }

export async function startCascadeCall(o: CascadeCallOptions): Promise<void> {
  const t = (key: string): string => translate(key)
  let ended = false
  const finish = (error?: string): void => {
    if (ended) return
    ended = true
    window.clearInterval(tickTimer)
    window.clearInterval(voiceTimer)
    window.clearInterval(discoverTimer)
    window.clearTimeout(unduck)
    window.clearTimeout(utteranceTimer)
    window.clearTimeout(readyTimer)
    window.clearTimeout(retryTimer)
    offRunEvents()
    window.removeEventListener('pagehide', hangUp)
    watched?.partials.cancel()
    if (watched) void abortRun(o.target, watched.runId, true).catch(() => {})
    subs.forEach((ac) => ac.abort())
    subs.clear()
    synthAbort.abort()
    stopPlayback(true)
    asr?.close()
    asr = null
    capture?.disconnect()
    stream?.getTracks().forEach((tr) => tr.stop())
    void inCtx.close().catch(() => {})
    void outCtx.close().catch(() => {})
    if (handle.current()) voiceBye()
    handle.release(error)
    ping(300)
  }
  const init: CallState = {
    sessionId: o.sessionId, phase: 'connecting', muted: !!o.muted, working: null, analyser: null,
    connectedAt: o.connectedAt ?? null,
    mode: 'chat', line: null, acting: false, waiting: false,
  }
  let run = o.run

  let inCtx: AudioContext
  let outCtx: AudioContext
  try {
    inCtx = new AudioContext({ sampleRate: VOICE_INPUT_RATE })
    outCtx = new AudioContext()
  } catch {
    claimCall(init, () => {}, { mic: async () => {}, speaker: async () => {}, run: () => {}, text: () => false }).release(t('livecall.serviceError'))
    return
  }
  const handle = claimCall(init, finish, {
    mic: async (id) => {
      const next = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(id) })
      if (ended) { next.getTracks().forEach((tr) => tr.stop()); return }
      micSrc?.disconnect()
      stream?.getTracks().forEach((tr) => tr.stop())
      stream = next
      attachMic()
    },
    speaker: (id) => setSink(id),
    run: (next) => { run = next },
    text: () => false,
  })
  const own = handle.own
  const ping = (delay = 500): void => { if (o.onActivity) window.setTimeout(o.onActivity, delay) }

  const micAnalyser = inCtx.createAnalyser()
  const outGain = outCtx.createGain()
  const outAnalyser = outCtx.createAnalyser()
  outGain.connect(outAnalyser)
  outAnalyser.connect(outCtx.destination)
  let stream: MediaStream | null = null
  let micSrc: MediaStreamAudioSourceNode | null = null
  let capture: ScriptProcessorNode | null = null
  const micConstraints = (id?: string): MediaTrackConstraints => ({
    echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(id ? { deviceId: id } : {}),
  })
  const attachMic = (): void => {
    if (!stream) return
    micSrc = inCtx.createMediaStreamSource(stream)
    micSrc.connect(micAnalyser)
    if (capture) micSrc.connect(capture)
  }
  const setSink = (id: string): Promise<void> =>
    ((outCtx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(id) ?? Promise.resolve())
      .catch((e: unknown) => console.warn('[cascade] setSinkId failed:', e))

  const synthAbort = new AbortController()
  const queue: Clip[] = []
  let playing: { clip: Clip; src: AudioBufferSourceNode } | null = null
  let paused = false
  let generation = 0
  let lastSpokeAt = 0
  const synth = (text: string): Promise<AudioBuffer | null> =>
    synthesizeTts(o.target, { text, model: o.tts.model, ...(o.tts.voice ? { voice: o.tts.voice } : {}), ...(o.tts.speed && o.tts.speed !== 1 ? { speed: o.tts.speed } : {}) }, synthAbort.signal)
      .then((blob) => blob.arrayBuffer())
      .then((buf) => outCtx.decodeAudioData(buf))
      .catch((e) => { if (!ended && e?.name !== 'AbortError') console.warn('[cascade] tts failed:', e); return null })

  const ensure = (clip: Clip | undefined): void => { if (clip && !clip.buffer) clip.buffer = synth(clip.text) }
  const enqueue = (text: string): void => {
    if (ended) return
    queue.push({ text })
    pump()
  }
  const pump = (): void => {
    ensure(queue[0]); ensure(queue[1])
    if (ended || playing || paused || !queue.length) return
    const clip = queue[0]
    const gen = generation
    void clip.buffer!.then((buffer) => {
      if (ended || gen !== generation || playing || paused || queue[0] !== clip) return
      queue.shift()
      if (!buffer) {
        if (!queue.length) settleIdle()
        pump()
        return
      }
      const src = outCtx.createBufferSource()
      src.buffer = buffer
      src.connect(outGain)
      if (userSpeaking) outGain.gain.value = DUCK_GAIN
      playing = { clip, src }
      src.onended = () => {
        if (playing?.src !== src) return
        playing = null
        lastSpokeAt = Date.now()
        if (!queue.length) settleIdle()
        pump()
      }
      src.start()
      lastSpokeAt = Date.now()
      ensure(queue[0]); ensure(queue[1])
      own({ phase: 'speaking', analyser: outAnalyser, line: clip.text })
    })
  }

  function settleIdle(): void {
    if (playing || queue.length) return
    own({ phase: watched ? 'thinking' : 'listening', analyser: micAnalyser, line: null })
  }

  function stopPlayback(clear: boolean): void {
    generation++
    if (playing) { const p = playing; playing = null; try { p.src.onended = null; p.src.stop() } catch {} }
    if (clear) queue.length = 0
    outGain.gain.value = 1
  }

  // Cache fixed phrases on first use so an idle call never requests synthesis.
  const cached = new Map<string, Clip>()
  const cachedClip = (key: string): Clip => {
    let c = cached.get(key)
    if (!c) {
      const made: Clip = { text: t(key) }
      ensure(made)
      void made.buffer!.then((b) => { if (!b && cached.get(key) === made) cached.delete(key) })
      cached.set(key, made)
      c = made
    }
    return c
  }
  const speakCached = (key: string): void => {
    if (ended) return
    const c = cachedClip(key)
    queue.push({ text: c.text, buffer: c.buffer })
    pump()
  }

  const lvl = new Uint8Array(outAnalyser.fftSize)
  let saidPhase = ''
  let saidAt = 0
  const voiceTimer = window.setInterval(() => {
    const s = getState()
    if (ended || !s) return
    const speaking = !!playing
    const phase = speaking ? 'speaking' : s.phase
    const now = Date.now()
    if (!speaking && phase === saidPhase && now - saidAt < CALL_VOICE_BEAT_MS) return
    let level = 0
    if (speaking) {
      outAnalyser.getByteTimeDomainData(lvl)
      const from = lvl.length >> 1
      let sum = 0
      for (let i = from; i < lvl.length; i++) { const v = (lvl[i] - 128) / 128; sum += v * v }
      level = Math.min(1, Math.sqrt(sum / (lvl.length - from)) * 4)
    }
    saidPhase = phase
    saidAt = now
    postCallVoice({ sessionId: o.sessionId, phase, level })
  }, CALL_VOICE_TICK_MS)
  const voiceBye = (): void => postCallVoice(null)
  const hangUp = (): void => finish()
  window.addEventListener('pagehide', hangUp)

  interface Watched {
    runId: string
    chunker: SpeechChunker
    interrupting: number
    partials: ReturnType<typeof partialSender>
    pendingSay: string[]
    consumed: Set<string>
    lastSeq: number
    steers: Set<string>
    dead: boolean
    tools: Map<string, { key: VoiceProgressKey; at: number; spoke?: boolean }>
    approvals: Set<string>
    announced: boolean
    gate: ReturnType<typeof createProgressGate>
  }
  const speechBlocked = (w: Watched): boolean => w.interrupting > 0 || w.dead || w.steers.size > 0
  const subs = new Map<string, AbortController>()
  const seen = new Set<string>()
  let watched: Watched | null = null
  const activeId = (): string | undefined => watched?.runId

  const takeSentences = (w: Watched, list: string[]): void => {
    if (speechBlocked(w) || watched !== w) return
    for (const s of list) enqueue(s)
  }
  const sayToolLine = (w: Watched, text: string): void => {
    if (w !== watched || w.dead || !text.trim()) return
    // The event can arrive before the HTTP receipt for the same utterance.
    if (w.interrupting) { w.pendingSay.push(text); return }
    const chunker = createSpeechChunker()
    takeSentences(w, [...chunker.push(text, Date.now()), ...chunker.flush()])
  }
  const watch = (runId: string, resume?: Watched): void => {
    if (ended || subs.has(runId) || (!resume && seen.has(runId))) return
    watched?.partials.cancel()
    seen.add(runId)
    const w: Watched = resume ?? {
      runId, lastSeq: 0, chunker: createSpeechChunker(), interrupting: 0,
      partials: partialSender(o.target, runId), pendingSay: [], consumed: new Set(), steers: new Set(), dead: false,
      tools: new Map(), approvals: new Set(), announced: false, gate: createProgressGate(),
    }
    watched = w
    const ac = new AbortController()
    subs.set(runId, ac)
    if (!resume) own({ phase: playing ? 'speaking' : 'thinking', acting: false, waiting: false })
    let terminal = false
    const onEvent = (ev: AgentRunEvent): void => {
      if (ended || ac.signal.aborted || ev.seq <= w.lastSeq) return
      w.lastSeq = ev.seq
      const p = ev.payload || {}
      if (!w.announced) { w.announced = true; ping(0) }
      switch (ev.type) {
        case 'token':
          if (typeof p.delta === 'string') takeSentences(w, w.chunker.push(p.delta, Date.now()))
          break
        case 'tool_say':
          w.partials.resume()
          if (typeof p.text === 'string' && p.text.trim()) {
            // A speaking tool provides its own progress updates.
            const tool = w.tools.get(String(p.callId))
            if (tool) tool.spoke = true
            sayToolLine(w, p.text)
          }
          break
        case 'tool_call':
          w.partials.resume()
          if (p.id) w.tools.set(String(p.id), { key: voiceProgressKey(String(p.name || ''), p.arguments), at: Date.now() })
          if (watched === w) own({ acting: true })
          break
        case 'tool_result':
          if (p.id) w.tools.delete(String(p.id))
          if (watched === w && !w.tools.size) own({ acting: false })
          break
        case 'approval_request': {
          const id = String(p.approvalId || p.id || p.approval_id || '')
          if (id && !w.approvals.has(id)) {
            w.approvals.add(id)
            if (watched === w) { own({ waiting: true }); if (!speechBlocked(w)) speakCached('livecall.approvalSpoken') }
          }
          break
        }
        case 'approval_result': {
          const id = String(p.approvalId || p.id || p.approval_id || '')
          if (id) w.approvals.delete(id); else w.approvals.clear()
          if (watched === w) own({ waiting: w.approvals.size > 0 })
          break
        }
        case 'turn_boundary': {
          if (!speechBlocked(w)) takeSentences(w, w.chunker.flush())
          w.chunker = createSpeechChunker()
          const users: Array<{ id?: string }> = Array.isArray(p.userMessages) ? p.userMessages : []
          for (const u of users) {
            if (w.interrupting && u.id) w.consumed.add(u.id)
            if (!u.id || !w.steers.delete(u.id)) w.steers.delete('')
          }
          w.tools.clear()
          if (watched === w) own({ acting: false })
          break
        }
        case 'error':
          terminal = true

          endRun(w, p.aborted ? 'aborted' : 'error')
          break
        case 'done': case 'aborted': case 'interrupted':
          terminal = true
          endRun(w, ev.type)
          break
      }
    }
    void subscribeRunEvents(o.target, runId, onEvent, ac.signal).catch((e) => {
      if (!ac.signal.aborted) console.warn('[cascade] run events failed:', e)
    }).finally(() => {
      if (terminal || ended || ac.signal.aborted) return
      subs.delete(runId)
      w.partials.cancel()
      // Losing the event stream does not prove that the run ended.
      const retry = async (): Promise<void> => {
        if (ended || watched !== w) return
        try {
          const list = await listActiveRuns(o.target, o.sessionId)
          if (ended || watched !== w) return
          const row = list.find((r) => r.id === runId)
          if (!row || (row.status !== 'running' && row.status !== 'queued')) {
            endRun(w, row?.status || 'done', true)
            return
          }
          watch(runId, w)
        } catch { window.setTimeout(retry, DISCOVER_MS) }
      }
      window.setTimeout(retry, DISCOVER_MS)
    })
  }
  const endRun = (w: Watched, how: string, unsubscribed = false): void => {
    const ac = subs.get(w.runId)
    if (!ac && !unsubscribed) return
    subs.delete(w.runId)
    ac?.abort()
    w.partials.cancel()
    if (how === 'aborted' || how === 'interrupted') {
      if (watched === w && !w.dead) stopPlayback(true)
    } else takeSentences(w, w.chunker.flush())
    if (watched === w) {
      watched = null
      own({ acting: false, waiting: false })
      settleIdle()
    }
    ping(300)
    void router.runEnded(w.runId).catch((e) => sendFailed(e))
  }

  const router = createTurnRouter({
    activeRun: async () => {
      if (ended) throw new Error('Call ended')
      const known = activeId()
      if (known) return known
      const list = await listActiveRuns(o.target, o.sessionId)
      const active = list.find((r) => r.status === 'running' || r.status === 'queued')
      const current = activeId()
      if (current) return current
      if (active && !seen.has(active.id)) watch(active.id)
      return active?.id ?? null
    },
    start: async (text) => {
      if (ended) throw new Error('Call ended')
      const r = await startRun(o.target, { sessionId: o.sessionId, message: text, modelId: run.model_id || undefined, agentConfig: run.agent_config as AgentConfig, ephemeralHint: CASCADE_VOICE_HINT })
      if (ended) void abortRun(o.target, r.runId, true).catch(() => {})
      else watch(r.runId)
      return r.runId
    },
    steer: async (runId, text) => {
      if (ended) throw new Error('Call ended')
      return steerRun(o.target, runId, { message: text })
    },
    expedite: async (runId) => { await expediteSteer(o.target, runId) },
    abort: async (runId) => (await abortRunAndWait(o.target, runId, o.sessionId).catch(() => null)) === 'aborted',
  })

  const sendFailed = (e: unknown, text?: string): void => {
    console.warn('[cascade] send failed:', e)
    if (ended) return
    own({ phase: watched ? 'thinking' : 'listening', line: text ? translate('livecall.sendFailed', { text }) : t('livecall.sendFailedPlain') })
  }
  const onFinal = (text: string): void => {
    watched?.partials.cancel()
    heardChars = 0
    userSpeaking = false
    window.clearTimeout(utteranceTimer)
    const real = !!text.trim() && !isFillerUtterance(text)
    if (!real) {
      outGain.gain.value = 1
      if (paused) { paused = false; pump() }
      settleIdle()
      return
    }
    paused = false
    stopPlayback(true)
    const w = watched
    if (w) {
      w.interrupting++
      w.pendingSay.length = 0
      w.chunker = createSpeechChunker()
      if (isStopUtterance(text)) w.dead = true
    }
    own({ phase: 'thinking', analyser: micAnalyser, line: null })
    void router.final(text).then((out) => {
      if (ended) return
      if (w) {
        w.interrupting--
        if (out.kind === 'tool' && out.runId === w.runId) w.steers.clear()
        if (out.kind === 'steered' && out.runId === w.runId && !w.consumed.has(out.messageId)) w.steers.add(out.messageId)
        if (out.kind === 'stopped' || out.kind === 'deferred') w.dead = true
        if (!w.interrupting) {
          w.consumed.clear()
          const pending = w.pendingSay.splice(0)
          if (out.kind === 'tool') for (const line of pending) sayToolLine(w, line)
        }
      }
      if (out.kind === 'unconfirmed') {
        own({ line: translate('livecall.sendFailed', { text }) })
        return
      }
      if (out.kind === 'stopped') speakCached(out.confirmed ? 'livecall.stoppedSpoken' : 'livecall.stopUnconfirmed')
      settleIdle()
    }).catch((e) => {
      if (w) { w.interrupting--; w.pendingSay.length = 0 }
      sendFailed(e, text)
    })
  }
  let heardChars = 0
  let userSpeaking = false
  let unduck = 0
  let utteranceTimer = 0
  const onSpeechStarted = (): void => {
    userSpeaking = true
    if (playing || queue.length) {
      outGain.gain.value = DUCK_GAIN

      window.clearTimeout(unduck)
      unduck = window.setTimeout(() => { if (!paused && heardChars < 2) { userSpeaking = false; outGain.gain.value = 1 } }, 5000)
    }
    own({ phase: 'hearing', analyser: micAnalyser })
  }
  const onPartial = (text: string): void => {
    if (watched && !watched.dead) watched.partials.send(text.trim())
    heardChars = interruptChars(text)
    if (heardChars >= 2 && !isFillerUtterance(text) && (playing || queue.length) && !paused) {
      paused = true
      stopPlayback(false)
      own({ line: null })

      window.clearTimeout(utteranceTimer)
      utteranceTimer = window.setTimeout(() => { if (paused) { paused = false; userSpeaking = false; pump(); settleIdle() } }, UTTERANCE_MS)
    }
    if (getState()?.phase !== 'hearing') own({ phase: 'hearing', analyser: micAnalyser })
  }

  const resetHearing = (): void => {
    watched?.partials.cancel()
    heardChars = 0
    userSpeaking = false
    window.clearTimeout(utteranceTimer)
    outGain.gain.value = 1
    if (paused) { paused = false; pump() }
  }

  const open = o.openVoiceInput ?? window.tangu?.openVoiceInput
  let asr: VoiceInputConnection | null = null
  let asrReady = false
  let asrFails = 0
  const asrBuffered: ArrayBuffer[] = []
  const doneItems = new Set<string>()
  let readyTimer = 0
  let retryTimer = 0
  const connectAsr = (): void => {
    if (ended || !open) return
    asrReady = false
    doneItems.clear()
    let conn: VoiceInputConnection | null = null
    const lost = (): void => {
      if (ended || asr !== conn) return
      window.clearTimeout(readyTimer)
      asrReady = false
      asr?.close()
      asr = null
      resetHearing()
      if (++asrFails > ASR_RETRIES) { finish(t('livecall.dictationLost')); return }
      own({ phase: 'reconnecting' })
      retryTimer = window.setTimeout(connectAsr, 300 * asrFails)
    }

    readyTimer = window.setTimeout(() => { if (!asrReady) lost() }, ASR_READY_MS)
    conn = open(o.asrModelId, (event) => queueMicrotask(() => {
      if (ended || asr !== conn) return
      if (event.type === 'closed') { lost(); return }
      if (event.type !== 'message') return
      let m: any
      try { m = JSON.parse(event.data) } catch { return }
      if (m.type === 'session.updated') {
        if (!asrReady) {
          asrReady = true
          window.clearTimeout(readyTimer)
          for (const pcm of asrBuffered.splice(0)) { try { conn?.write(pcm) } catch { lost(); return } }
          if (!getState()?.connectedAt) own({ connectedAt: Date.now() })
          const ph = getState()?.phase
          if (ph === 'connecting' || ph === 'reconnecting') { own({ phase: 'listening', analyser: micAnalyser }); settleIdle() }
        }
      } else if (m.type === 'input_audio_buffer.speech_started') onSpeechStarted()
      else if (m.type === 'conversation.item.input_audio_transcription.text' && typeof m.item_id === 'string') {
        if (doneItems.has(m.item_id)) return
        const text = String(m.text || '') + (typeof m.stash === 'string' ? m.stash : '')
        onPartial(text)
      } else if (m.type === 'conversation.item.input_audio_transcription.completed' && typeof m.item_id === 'string') {
        if (doneItems.has(m.item_id)) return
        doneItems.add(m.item_id)
        asrFails = 0
        onFinal(String(m.transcript || ''))
      } else if (m.type === 'conversation.item.input_audio_transcription.failed') {
        console.warn('[cascade] dictation failed:', m.error?.message || m.type)
        onFinal('')
        own({ line: t('livecall.notHeard') })
      } else if (m.type === 'error') {
        console.warn('[cascade] dictation error:', m.error?.message || m.type)
        lost()
      }
    }))
    asr = conn
    if (!conn) lost()
  }

  const tickTimer = window.setInterval(() => {
    const w = watched
    if (ended || !w) return
    takeSentences(w, w.chunker.tick(Date.now()))

    if (speechBlocked(w) || w.approvals.size || paused || playing || queue.length || !w.tools.size) return
    const now = Date.now()
    for (const tool of w.tools.values()) {
      if (!tool.spoke && w.gate.shouldSpeak(tool.key, now - tool.at, now, lastSpokeAt)) {
        w.gate.spoke(tool.key, now)
        speakCached(tool.key)
        break
      }
    }
  }, 100)

  const offRunEvents = onCallEvent((e) => {
    if (e.kind === 'run-started' && e.sessionId === o.sessionId && !seen.has(e.runId) && !ended) watch(e.runId)
  })
  let discovering = false
  const discoverTimer = window.setInterval(() => {
    if (ended || !asrReady || watched || discovering) return
    discovering = true
    void listActiveRuns(o.target, o.sessionId).then((list) => {
      if (watched) return
      for (const r of list) if ((r.status === 'running' || r.status === 'queued') && !seen.has(r.id)) { watch(r.id); break }
    }).catch(() => {}).finally(() => { discovering = false })
  }, DISCOVER_MS)

  try {
    if (!open) throw new Error(t('livecall.chatNeedsSetup'))

    const initial = await listActiveRuns(o.target, o.sessionId)
    if (ended) return
    const active = initial.find((r) => r.status === 'running' || r.status === 'queued')
    stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(o.micId) })
    if (ended) { stream.getTracks().forEach((tr) => tr.stop()); return }
    if (o.speakerId) await setSink(o.speakerId)
    if (ended) return
    capture = inCtx.createScriptProcessor(1024, 1, 1)
    capture.connect(inCtx.destination)
    capture.onaudioprocess = (e) => {
      const s = getState()
      if (ended || !s) return
      const f = e.inputBuffer.getChannelData(0)
      let sum = 0
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i]

      const gated = s.muted || (!!playing && Math.sqrt(sum / f.length) < BARGE_IN_RMS)
      const pcm = new Int16Array(f.length)
      if (!gated) for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)))
      if (asr && asrReady) { try { asr.write(pcm.buffer) } catch {} }
      else if (asrBuffered.length < 256) asrBuffered.push(pcm.buffer)
    }
    attachMic()
    if (active && !watched) watch(active.id)
    connectAsr()
    void inCtx.resume().catch(() => {})
    void outCtx.resume().catch(() => {})
  } catch {
    finish(t('livecall.serviceError'))
  }

  function getState(): CallState | null {
    return handle.current() ? currentState() : null
  }
}
