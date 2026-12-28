import type { EngineTarget } from './engine/target'
import type { AgentRunEvent } from '../types'
import type { OpenVoiceInput, VoiceInputConnection } from '../../../shared/voiceInputStream'
import { VOICE_INPUT_RATE } from '../../../shared/voiceInputStream'
import { abortRun, abortRunAndWait, abortVoiceStart, expediteSteer, listActiveRuns, sendRunPartial, steerRun, subscribeRunEvents, type DraftAddress } from './agentRunService'
import { synthesizeTts } from './backendService'
import { BARGE_IN_RMS, claimCall, getCall as currentState, onCallEvent, type CallState } from './realtimeCall'
import { CALL_VOICE_BEAT_MS, CALL_VOICE_TICK_MS, postCallVoice } from './callVoice'
import { createSpeechChunker, type SpeechChunker } from './speechChunker'
import { createProgressGate, voiceProgressKey, type VoiceProgressKey } from './voiceProgress'
import { interruptChars, isFillerUtterance, isStopUtterance } from './voiceStopWords'
import type { VoiceStart } from './voiceStart'
import { translate } from '../i18n'

export interface TurnPort {
  /** Null means idle. A failed read must reject. */
  activeRun(): Promise<string | null>
  start: VoiceStart
  started?(runId: string): void
  cancelled?(runId: string): void
  cancelStart?(requestId: string): Promise<boolean>
  steer(runId: string, text: string, address?: DraftAddress): ReturnType<typeof steerRun>
  expedite(runId: string): Promise<void>
  abort(runId: string, close?: boolean): Promise<boolean>
}

export type TurnOutcome =
  | { kind: 'ignored' }
  | { kind: 'stopped'; runId: string | null; confirmed: boolean }
  | { kind: 'steered'; runId: string; messageId: string }
  | { kind: 'tool'; runId: string; messageId?: string }
  | { kind: 'unconfirmed'; runId: string }
  | { kind: 'started'; runId: string }
  | { kind: 'deferred'; runId: string }

export interface TurnRouter {
  final(text: string, address?: DraftAddress): Promise<TurnOutcome>
  close(): void
  runEnded(runId: string): Promise<TurnOutcome | null>
}

export function createTurnRouter(port: TurnPort): TurnRouter {
  let chain: Promise<unknown> = Promise.resolve()
  let generation = 0
  let owned: string | undefined
  let steering: string | undefined
  let starting: { requestId: string; receipt: Promise<string> } | undefined
  const uncertain = new Set<string>()
  const finished = new Set<string>()
  const deferred = new Map<string, string[]>()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }
  const route = async (text: string, ticket: number, address?: DraftAddress): Promise<TurnOutcome> => {
    if (ticket !== generation) return { kind: 'ignored' }
    // The end event can be queued behind this turn. Keep its older messages first.
    const waiting = deferred.entries().next().value
    if (waiting) { waiting[1].push(text); return { kind: 'deferred', runId: waiting[0] } }
    const active = await port.activeRun()
    if (ticket !== generation) return { kind: 'ignored' }
    if (!active || finished.has(active)) {
      const requestId = crypto.randomUUID()
      const receipt = port.start(text, requestId)
      starting = { requestId, receipt }
      try {
        const runId = await receipt
        if (ticket !== generation) {
          port.cancelled?.(runId)
          return { kind: 'ignored' }
        }
        if (!finished.has(runId)) {
          owned = runId
          port.started?.(runId)
        }
        return { kind: 'started', runId }
      } catch (error) {
        if (ticket !== generation) return { kind: 'ignored' }
        uncertain.add(requestId)
        throw error
      } finally { starting = undefined }
    }
    steering = active
    try {
      const reply = await port.steer(active, text, address)
      if (ticket !== generation) return { kind: 'ignored' }
      if (reply.ok) {
        if (!finished.has(active)) owned = active
        if (reply.receiptUnknown) return { kind: 'unconfirmed', runId: active }
        if (reply.delivered === 'tool') return { kind: 'tool', runId: active, messageId: reply.userMessageId }
        void port.expedite(active).catch(() => {})
        return { kind: 'steered', runId: active, messageId: reply.userMessageId || '' }
      }
      // Only a definite refusal permits another submission.
      if (finished.has(active)) return route(text, ticket)
      deferred.set(active, [text])
      return { kind: 'deferred', runId: active }
    } finally { steering = undefined }
  }
  let stopping: Promise<TurnOutcome> | undefined
  const stop = async (close: boolean): Promise<TurnOutcome> => {
    generation++
    deferred.clear()
    const pending = starting
    const run = steering || owned
    const ids = [...uncertain]
    if (pending) ids.push(pending.requestId)
    if (!ids.length && !run) return { kind: 'ignored' }
    // The keepalive request survives pagehide. A late receipt can also confirm
    // the exact run even when cancellation arrived before the engine created it.
    const cancellations = ids.map(id => port.cancelStart?.(id).catch(() => false) ?? Promise.resolve(false))
    const abort = (id: string) => port.abort(id, close).catch(() => false)
    let confirmed = run ? await abort(run) : true
    if (confirmed && owned === run) owned = undefined
    let runId = run ?? null
    if (pending) {
      const byRequest = cancellations.pop()!
      const late = await pending.receipt.catch(() => null)
      if (late) runId = late
      const stopped = late ? await abort(late) : false
      confirmed = (stopped || await byRequest) && confirmed
    }
    for (const [i, result] of cancellations.entries()) {
      if (await result) uncertain.delete(ids[i])
      else confirmed = false
    }
    return { kind: 'stopped', runId, confirmed }
  }
  const cancel = (close: boolean) => {
    if (stopping) return stopping
    const request = stop(close).finally(() => { if (stopping === request) stopping = undefined })
    return stopping = request
  }
  return {
    close() { void cancel(true) },
    final(raw, address) {
      const text = raw.trim()
      if (!text || isFillerUtterance(text)) return Promise.resolve({ kind: 'ignored' })
      if (isStopUtterance(text)) return cancel(false)
      stopping = undefined
      const ticket = generation
      return serial(() => route(text, ticket, address))
    },
    runEnded(runId) {
      finished.add(runId)
      if (owned === runId) owned = undefined
      if (steering === runId) steering = undefined
      return serial(async () => {
        const queued = deferred.get(runId)
        if (!queued) return null
        deferred.delete(runId)
        const utterance = queued.join('\n')
        try {
          const result = await route(utterance, generation)
          if (result.kind === 'unconfirmed') throw new Error('Delivery unconfirmed')
          return result
        } catch (cause) {
          throw Object.assign(new Error('Delivery unconfirmed', { cause }), { utterance })
        }
      })
    },
  }
}

function partialSender(target: EngineTarget, runId: string, readers: Map<string, string>, initialReader?: string) {
  let readerId = initialReader
  let seq = 0
  let lastAt = -Infinity
  let timer: number | undefined
  let active: { item: string; address: DraftAddress; last: string } | undefined
  const finish = (item?: string): DraftAddress | undefined => {
    if (!active || (item && item !== active.item)) return
    window.clearTimeout(timer)
    const { address } = active
    active = undefined
    // The final may wait behind a different POST. Retire the draft immediately.
    void sendRunPartial(target, runId, '', ++seq, { ...address, withdraw: true }).catch(() => {})
    return address
  }
  const send = (item: string, text: string): void => {
    if (!readerId || (readers.has(item) && readers.get(item) !== readerId)) return
    window.clearTimeout(timer)
    if (active && active.item !== item) finish()
    if (currentState()?.muted || Array.from(text).length < 2) return
    readers.set(item, readerId)
    const draft = active ??= { item, address: { readerId, utteranceId: crypto.randomUUID() }, last: '' }
    if (draft.last === text) return
    const wait = lastAt + 250 - Date.now()
    if (wait > 0) {
      timer = window.setTimeout(() => { if (active === draft) send(item, text) }, wait)
      return
    }
    draft.last = text
    lastAt = Date.now()
    void sendRunPartial(target, runId, text, ++seq, draft.address).then(accepted => {
      if (!accepted && draft.last === text) draft.last = ''
    }).catch(() => { draft.last = '' })
  }
  return {
    send, finish,
    reader(id?: string) {
      if (readerId === id) return
      finish()
      readerId = id
    },
  }
}

export interface CascadeCallOptions {
  target: EngineTarget
  sessionId: string
  run: { model_id: string; agent_config: object }
  startVoice: VoiceStart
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

interface Clip { text: string; offset?: number; buffer?: Promise<AudioBuffer | null> }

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
    watched?.partials.finish()
    o.startVoice.close?.()
    router.close()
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
    run: () => {},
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
  let playing: { clip: Clip; src: AudioBufferSourceNode; started: number } | null = null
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
      playing = { clip, src, started: outCtx.currentTime }
      src.onended = () => {
        if (playing?.src !== src) return
        playing = null
        lastSpokeAt = Date.now()
        if (!queue.length) settleIdle()
        pump()
      }
      src.start(0, clip.offset ?? 0)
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
    if (playing) {
      const { clip, src, started } = playing
      playing = null
      if (!clear) {
        clip.offset = (clip.offset ?? 0) + Math.max(0, outCtx.currentTime - started || 0)
        queue.unshift(clip)
      }
      try { src.onended = null; src.stop() } catch {}
    }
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

  interface PendingSpeech {
    boundaries: Set<string>
    sentences: string[]
    toolLines: Array<{ text: string; userMessageId?: string }>
  }
  interface Watched {
    runId: string
    chunker: SpeechChunker
    partials: ReturnType<typeof partialSender>
    pending?: PendingSpeech
    lastSeq: number
    steerId?: string
    toolMessageId?: string
    dead: boolean
    tools: Map<string, { key: VoiceProgressKey; at: number; spoke?: boolean }>
    approvals: Set<string>
    announced: boolean
    gate: ReturnType<typeof createProgressGate>
  }
  const draftReaders = new Map<string, string>()
  let turn = 0
  let starting = false
  const speechBlocked = (w: Watched): boolean => !!w.pending || w.dead || w.steerId !== undefined
  const subs = new Map<string, AbortController>()
  const seen = new Set<string>()
  let watched: Watched | null = null
  const activeId = (): string | undefined => watched?.runId

  const takeSentences = (w: Watched, list: string[]): void => {
    if (watched !== w || w.dead) return
    if (w.pending) {
      if (w.pending.boundaries.size) w.pending.sentences.push(...list)
    } else if (!speechBlocked(w)) for (const s of list) enqueue(s)
  }
  const speakLine = (text: string): void => {
    const chunker = createSpeechChunker()
    for (const line of [...chunker.push(text, Date.now()), ...chunker.flush()]) enqueue(line)
  }
  const watch = (runId: string, lastSeq = 0, readerId?: string, resume?: Watched): void => {
    if (ended || subs.has(runId) || (!resume && (seen.has(runId) || watched))) return
    seen.add(runId)
    const w: Watched = resume ?? {
      runId, lastSeq, chunker: createSpeechChunker(),
      partials: partialSender(o.target, runId, draftReaders, readerId), dead: false,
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
        case 'status':
          if (p.phase === 'live_input') w.partials.reader(typeof p.readerId === 'string' ? p.readerId : undefined)
          break
        case 'token': {
          const speech = p.speechDelta ?? p.delta
          if (!w.dead && typeof speech === 'string') takeSentences(w, w.chunker.push(speech, Date.now()))
          break
        }
        case 'tool_say':
          if (typeof p.text === 'string' && p.text.trim()) {
            // A speaking tool provides its own progress updates.
            const tool = w.tools.get(String(p.callId))
            if (tool) tool.spoke = true
            if (w.pending) w.pending.toolLines.push({ text: p.text, userMessageId: p.userMessageId })
            else if (!speechBlocked(w) && (!p.userMessageId || !w.toolMessageId || w.toolMessageId === p.userMessageId)) speakLine(p.text)
          }
          break
        case 'tool_call':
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
          const users: Array<{ id?: string }> = Array.isArray(p.userMessages) ? p.userMessages : []
          if (users.length && !p.machine) {
            w.toolMessageId = users.at(-1)?.id
            stopPlayback(true)
            own({ line: null })
            if (w.pending) {
              w.pending.boundaries.clear()
              w.pending.sentences.length = 0
              w.pending.toolLines.length = 0
            }
            for (const u of users) {
              if (u.id) w.pending?.boundaries.add(u.id)
              if (w.steerId === u.id || w.steerId === '') w.steerId = undefined
            }
          } else takeSentences(w, w.chunker.flush())
          w.chunker = createSpeechChunker()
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
    void subscribeRunEvents(o.target, runId, onEvent, ac.signal, undefined, undefined, undefined, w.lastSeq).catch((e) => {
      if (!ac.signal.aborted) console.warn('[cascade] run events failed:', e)
    }).finally(() => {
      if (terminal || ended || ac.signal.aborted) return
      subs.delete(runId)
      w.partials.finish()
      // Losing the event stream does not prove that the run ended.
      const retry = async (): Promise<void> => {
        if (ended || watched !== w) return
        try {
          const list = await listActiveRuns(o.target, o.sessionId, true)
          if (ended || watched !== w) return
          const row = list.find((r) => r.id === runId)
          if (!row || (row.status !== 'running' && row.status !== 'queued')) {
            endRun(w, row?.status || 'done', true)
            return
          }
          watch(runId, w.lastSeq, undefined, w)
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
    w.partials.finish()
    if (how === 'aborted' || how === 'interrupted') {
      if (watched === w && !w.dead) stopPlayback(true)
    } else takeSentences(w, w.chunker.flush())
    if (watched === w) {
      watched = null
      own({ acting: false, waiting: false })
      settleIdle()
    }
    ping(300)
    void router.runEnded(w.runId).catch((e) => sendFailed(e, e.utterance))
  }

  type RunList = Awaited<ReturnType<typeof listActiveRuns>>
  const joinRunning = (list: RunList): string | null => {
    const known = activeId()
    if (known) return known
    const row = list.find(r => r.status === 'running' && !seen.has(r.id))
    if (!row) return null
    // Without a cursor a replay could contain private history or resolved approvals.
    if (!Number.isSafeInteger(row.lastSeq) || row.lastSeq! < 0) throw new Error('Run cursor unavailable')
    watch(row.id, row.lastSeq, row.readerId)
    return row.id
  }

  const router = createTurnRouter({
    activeRun: async () => {
      if (ended) throw new Error('Call ended')
      return activeId() ?? joinRunning(await listActiveRuns(o.target, o.sessionId, true))
    },
    start: async (text, requestId) => {
      if (ended) throw new Error('Call ended')
      starting = true
      try {
        const runId = await o.startVoice(text, requestId)
        if (!runId) throw new Error('Voice start unconfirmed')
        return runId
      } finally { starting = false }
    },
    started: runId => watch(runId),
    cancelled: runId => { seen.add(runId) },
    cancelStart: requestId => abortVoiceStart(o.target, o.sessionId, requestId),
    steer: async (runId, text, address) => {
      if (ended) throw new Error('Call ended')
      return steerRun(o.target, runId, { message: text, voiceCall: true, ...address })
    },
    expedite: async (runId) => { await expediteSteer(o.target, runId) },
    abort: async (runId, close) => {
      if (close) { await abortRun(o.target, runId, true); return false }
      return (await abortRunAndWait(o.target, runId, o.sessionId).catch(() => null)) === 'aborted'
    },
  })

  const sendFailed = (e: unknown, text?: string): void => {
    console.warn('[cascade] send failed:', e instanceof Error ? e.name : 'unknown')
    if (ended) return
    own({ phase: watched ? 'thinking' : 'listening', line: text ? translate('livecall.sendFailed', { text }) : t('livecall.sendFailedPlain') })
  }
  const onFinal = (text: string, item?: string): void => {
    const real = !!text.trim() && !isFillerUtterance(text)
    const stop = isStopUtterance(text)
    const w = watched
    const address = w?.partials.finish(stop ? undefined : item)
    heardChars = 0
    userSpeaking = false
    window.clearTimeout(utteranceTimer)
    if (!real) {
      outGain.gain.value = 1
      if (paused) { paused = false; pump() }
      settleIdle()
      return
    }
    const ticket = ++turn
    paused = false
    stopPlayback(true)
    const pending: PendingSpeech = { boundaries: new Set(), sentences: [], toolLines: [] }
    if (w) {
      w.pending = pending
      w.chunker = createSpeechChunker()
      w.steerId = undefined
      w.dead = stop
    }
    own({ phase: 'thinking', analyser: micAnalyser, line: null })
    void router.final(text, address).then((out) => {
      if (ended) return
      if (ticket !== turn) {
        if (out.kind === 'unconfirmed') own({ line: translate('livecall.sendFailed', { text }) })
        return
      }
      if (w && w.pending === pending) {
        w.pending = undefined
        w.dead = out.kind === 'deferred' || (out.kind === 'stopped' && out.confirmed)
        if (out.kind === 'tool' && out.runId === w.runId) {
          w.toolMessageId = out.messageId
          for (const line of pending.toolLines) {
            if (!line.userMessageId || line.userMessageId === out.messageId) speakLine(line.text)
          }
        } else if (out.kind === 'steered' && out.runId === w.runId) {
          if (pending.boundaries.has(out.messageId)) {
            for (const sentence of pending.sentences) enqueue(sentence)
          } else w.steerId = out.messageId
        }
      }
      if (out.kind === 'unconfirmed') {
        own({ line: translate('livecall.sendFailed', { text }) })
        return
      }
      if (out.kind === 'stopped') speakCached(out.confirmed ? 'livecall.stoppedSpoken' : 'livecall.stopUnconfirmed')
      settleIdle()
    }).catch((e) => {
      if (w?.pending === pending) { w.pending = undefined; w.dead = false }
      if (!ended) sendFailed(e, text)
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
  const onPartial = (text: string, item: string): void => {
    if (watched && !watched.dead) watched.partials.send(item, text.trim())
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
    watched?.partials.finish()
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
    draftReaders.clear()
    let latestItem: string | undefined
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
        latestItem = m.item_id
        onPartial(text, m.item_id)
      } else if (m.type === 'conversation.item.input_audio_transcription.completed' && typeof m.item_id === 'string') {
        if (doneItems.has(m.item_id)) return
        doneItems.add(m.item_id)
        asrFails = 0
        const text = String(m.transcript || '')
        if (isStopUtterance(text) && latestItem) doneItems.add(latestItem)
        onFinal(text, m.item_id)
      } else if (m.type === 'conversation.item.input_audio_transcription.failed') {
        const item = typeof m.item_id === 'string' ? m.item_id : latestItem
        if (item) {
          if (doneItems.has(item)) return
          doneItems.add(item)
        }
        onFinal('', item)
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

  let discovering = false
  const discover = (): void => {
    if (ended || starting || watched || discovering) return
    discovering = true
    void listActiveRuns(o.target, o.sessionId, true).then(list => {
      if (!ended && !starting && !watched) joinRunning(list)
    }).catch(() => {}).finally(() => { discovering = false })
  }
  const offRunEvents = onCallEvent((e) => {
    if (e.kind === 'run-started' && e.sessionId === o.sessionId && !seen.has(e.runId)) discover()
    if (e.kind === 'typed' && e.sessionId === o.sessionId) {
      if (e.failed) {
        if (watched?.steerId === '') {
          watched.steerId = undefined
          watched.chunker = createSpeechChunker()
        }
        return
      }
      turn++
      stopPlayback(true)
      if (watched) {
        watched.pending = undefined
        watched.steerId = ''
        watched.dead = false
        watched.chunker = createSpeechChunker()
      }
      settleIdle()
    }
  })
  const discoverTimer = window.setInterval(() => { if (asrReady) discover() }, DISCOVER_MS)

  try {
    if (!open) throw new Error(t('livecall.chatNeedsSetup'))

    const initial = await listActiveRuns(o.target, o.sessionId, true)
    if (ended) return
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
    joinRunning(initial)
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
