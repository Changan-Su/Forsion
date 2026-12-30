import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceInputStreamEvent } from '../../../shared/voiceInputStream'
import type { AgentRunEvent } from '../types'
import type { EngineTarget } from './engine/target'
import { startCascadeCall } from './cascadeCall'
import { endCall, getCall, getCallError, postCallEvent, toggleMute, updateCallRun } from './realtimeCall'

const api = vi.hoisted(() => ({
  abortVoiceStart: vi.fn(), abortRun: vi.fn(), abortRunAndWait: vi.fn(), expediteSteer: vi.fn(), listActiveRuns: vi.fn(),
  sendRunPartial: vi.fn(), startRun: vi.fn(), steerRun: vi.fn(), subscribeRunEvents: vi.fn(),
}))
const synth = vi.hoisted(() => vi.fn())
vi.mock('./agentRunService', () => api)
vi.mock('./backendService', () => ({ synthesizeTts: synth }))
vi.mock('./callVoice', () => ({ CALL_VOICE_TICK_MS: 50, CALL_VOICE_BEAT_MS: 1000, postCallVoice: vi.fn() }))
vi.mock('../i18n', () => ({ translate: (key: string) => key }))

const target = {} as EngineTarget
const close = vi.fn()
const sources: Array<{ start: () => void; stop: () => void; onended?: () => void }> = []
const gain = { value: 1 }
const media = vi.fn()
const node = () => ({ connect() {}, disconnect() {} })
class FakeAudio {
  createAnalyser = () => ({ ...node(), fftSize: 32, getByteTimeDomainData() {} })
  createGain = () => ({ ...node(), gain })
  createScriptProcessor = node
  createMediaStreamSource = node
  createBufferSource() {
    const source = { ...node(), start: vi.fn(), stop: vi.fn() }
    sources.push(source)
    return source
  }
  decodeAudioData = async () => ({})
  close = async () => {}
  resume = async () => {}
}

let receive: (e: VoiceInputStreamEvent) => void
let emit: (e: AgentRunEvent) => void
let seq = 0
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const event = (type: string, payload: object = {}) => emit({ type, payload, seq: ++seq })
const say = (text: string) => event('tool_say', { callId: 'tool', text })
const asr = async (type: string, data: object = {}) => {
  receive({ type: 'message', data: JSON.stringify({ type, ...data }) })
  await tick()
}
const partial = (text: string, stash = '') => asr('conversation.item.input_audio_transcription.text', { item_id: 'next', text, stash })
const final = (transcript: string, item_id = 'next') => asr('conversation.item.input_audio_transcription.completed', { item_id, transcript })
const connect = async (active = true) => {
  api.listActiveRuns.mockResolvedValue([{ id: 'previous', status: 'done' }, ...(active ? [{ id: 'A', status: 'running', lastSeq: 0, readerId: 'reader' }] : [])])
  await startCascadeCall({
    startVoice: async (text, id) => (await api.startRun(text, id)).runId,
    target, sessionId: 's', run: { model_id: 'model', agent_config: {} }, tts: { model: 'tts', voice: 'v', speed: 1.2 },
    openVoiceInput: (_, listener) => { receive = listener; return { close, write() {}, finish() {} } },
  })
  if (getCall()) await asr('session.updated')
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  sources.length = 0
  gain.value = 1
  media.mockResolvedValue({ getTracks: () => [] })
  vi.stubGlobal('window', { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: media } })
  vi.stubGlobal('AudioContext', FakeAudio)
  api.startRun.mockResolvedValue({ runId: 'new' })
  api.steerRun.mockResolvedValue({ ok: true, userMessageId: 'u' })
  api.expediteSteer.mockResolvedValue({ ok: true })
  api.sendRunPartial.mockResolvedValue(true)
  api.abortVoiceStart.mockResolvedValue(false)
  api.abortRun.mockResolvedValue(undefined)
  api.abortRunAndWait.mockResolvedValue('aborted')
  api.subscribeRunEvents.mockImplementation((_target, _id, callback, signal) => {
    emit = callback
    return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
  })
  synth.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(0) })
})
afterEach(() => { endCall(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('chat voice call', () => {
  it('stays idle until a real final, then uses the current chat model and reads streamed sentences in order', async () => {
    await connect(false)
    await partial('open')
    await final('嗯', 'filler')
    expect(api.sendRunPartial).not.toHaveBeenCalled()
    expect(api.startRun).not.toHaveBeenCalled()
    expect(synth).not.toHaveBeenCalled()
    updateCallRun({ model_id: 'selected', agent_config: { thinkingLevel: 'low' } })
    await final('open this')
    await final('duplicate')
    expect(api.startRun).toHaveBeenCalledExactlyOnceWith('open this', expect.any(String))
    event('token', { delta: 'First! Second!' })
    await tick()
    expect(getCall()?.line).toBe('First!')
    expect(synth.mock.calls.map(([, b]) => b.text)).toEqual(['First!', 'Second!'])
    sources[0].onended?.()
    await tick()
    expect(getCall()?.line).toBe('Second!')
    event('done')
    sources[1].onended?.()
    expect(getCall()?.phase).toBe('listening')
    endCall()
    expect(api.abortRun).not.toHaveBeenCalled()
  })

  it('limits changed partials to one per 250 ms, including stash, and drops the trailing one at final', async () => {
    await connect()
    await partial(' 🙂 ')
    await partial('a')
    expect(api.sendRunPartial).not.toHaveBeenCalled()
    await partial('go')
    await partial('go t')
    await partial('go ', 'there')
    await tick(249)
    expect(api.sendRunPartial.mock.calls).toEqual([[target, 'A', 'go', 1, expect.objectContaining({ readerId: 'reader' })]])
    await tick(1)
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'A', 'go there', 2, expect.anything())
    await tick(250)
    await partial('go there ')
    await partial('go here')
    await partial('stale')
    await final('go here')
    await partial('late')
    await tick(500)
    expect(api.sendRunPartial.mock.calls.filter(([, , text]) => text)).toHaveLength(3)
    expect(api.sendRunPartial.mock.calls.at(-1)?.[4]).toMatchObject({ withdraw: true })
    expect(api.steerRun).toHaveBeenCalledWith(target, 'A', { message: 'go here', voiceCall: true, ...api.sendRunPartial.mock.calls[0][4] })
    expect(api.expediteSteer).toHaveBeenCalledOnce()
    say('Old!')
    event('turn_boundary', { userMessages: [{ id: 'other' }] })
    event('token', { delta: 'Old!' })
    expect(synth).not.toHaveBeenCalled()
    event('turn_boundary', { userMessages: [{ id: 'u' }] })
    event('token', { delta: 'New!' })
    await tick()
    expect(getCall()?.line).toBe('New!')
  })

  it('sends drafts only to the reader named by a live status event', async () => {
    await connect()
    event('status', { phase: 'live_input', readerId: null })
    await partial('waiting')
    expect(api.sendRunPartial).not.toHaveBeenCalled()
    event('status', { phase: 'live_input', readerId: 'new-reader' })
    await partial('ready')
    expect(api.sendRunPartial.mock.calls[0][4].readerId).toBe('new-reader')
    event('done')
    api.listActiveRuns.mockResolvedValue([{ id: 'B', status: 'running', lastSeq: seq, readerId: 'other' }])
    postCallEvent({ kind: 'run-started', sessionId: 's', runId: 'B' })
    await tick()
    await partial('same item')
    expect(api.sendRunPartial.mock.calls.at(-1)?.[1]).toBe('A')
    await asr('conversation.item.input_audio_transcription.text', { item_id: 'new', text: 'different run' })
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'B', 'different run', 1, expect.objectContaining({ readerId: 'other' }))
  })

  it('reads tool speech in the same queue, ducks on speech and discards it on a real correction', async () => {
    await connect()
    api.steerRun.mockResolvedValue({ ok: true, delivered: 'tool', userMessageId: 'u' })
    say('First! Second!')
    await tick()
    expect(getCall()).toMatchObject({ line: 'First!', phase: 'speaking' })
    expect(synth.mock.calls[0][1]).toEqual({ text: 'First!', model: 'tts', voice: 'v', speed: 1.2 })
    await asr('input_audio_buffer.speech_started')
    expect(gain.value).toBe(0.3)
    await partial('no')
    expect(sources[0].stop).toHaveBeenCalledOnce()
    expect(getCall()?.line).toBeNull()
    await final('no, go back')
    expect(api.steerRun).toHaveBeenCalledOnce()
    expect(api.expediteSteer).not.toHaveBeenCalled()
    say('Going back')
    await tick()
    expect(sources).toHaveLength(2)
    expect(getCall()?.line).toBe('Going back')
    event('error', { aborted: true })
    expect(sources[1].stop).toHaveBeenCalledOnce()
    expect(getCall()?.line).toBeNull()
  })

  it('keeps tool speech that beats the steer receipt and cancels pending synthesis on the next barge-in', async () => {
    await connect()
    api.steerRun.mockImplementationOnce(async () => {
      say('Early!')
      return { ok: true, delivered: 'tool' }
    })
    await final('change it')
    expect(getCall()?.line).toBe('Early!')
    expect(api.expediteSteer).not.toHaveBeenCalled()
    sources[0].onended?.()
    let resolve!: (value: Blob) => void
    synth.mockReturnValueOnce(new Promise<Blob>((r) => { resolve = r }))
    say('Stale!')
    await final('another change', 'later')
    resolve(new Blob())
    await tick()
    expect(sources).toHaveLength(1)
    expect(getCall()?.line).toBeNull()
  })

  it('honors stop words without steering, and hang-up aborts even while a new run is starting', async () => {
    await connect()
    await final('go ahead', 'prior')
    await final('停！')
    expect(api.abortRunAndWait).toHaveBeenCalledWith(target, 'A', 's')
    expect(api.steerRun).toHaveBeenCalledOnce()
    expect(getCall()?.line).toBe('livecall.stoppedSpoken')
    event('error', { aborted: true })
    endCall()
    await connect(false)
    let resolve!: (v: object) => void
    api.startRun.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await final('go')
    endCall()
    resolve({ runId: 'late' })
    await tick()
    expect(api.abortRun).toHaveBeenCalledExactlyOnceWith(target, 'late', true)
  })

  it('hangs up the active run and cancels pending partials and SSE', async () => {
    await connect()
    await final('go ahead', 'prior')
    await partial('now')
    await partial('stale')
    endCall()
    say('Late!')
    await tick(500)
    expect(api.sendRunPartial.mock.calls.map(c => c[2])).toEqual(['now', ''])
    expect(api.abortRun).toHaveBeenCalledExactlyOnceWith(target, 'A', true)
    expect(close).toHaveBeenCalledOnce()
    expect(synth).not.toHaveBeenCalled()
  })

  it('does not narrate generic progress over tool speech, or send partials while muted', async () => {
    await connect()
    toggleMute()
    await partial('muted')
    expect(api.sendRunPartial).not.toHaveBeenCalled()
    toggleMute()
    event('tool_call', { id: 'tool', name: 'lookup' })
    say('Ready!')
    await tick()
    sources[0].onended?.()
    await tick(5000)
    expect(synth).toHaveBeenCalledOnce()
    event('tool_result', { id: 'tool' })
    expect(getCall()?.acting).toBe(false)
  })

  it('preserves the speech cursor and retries declined drafts when a disconnected stream resumes', async () => {
    let disconnect!: () => void
    api.subscribeRunEvents.mockImplementationOnce((_target, _id, callback) => {
      emit = callback
      return new Promise<void>((resolve) => { disconnect = resolve })
    })
    await connect()
    say('Already read!')
    await tick()
    const replay = { seq, type: 'tool_say', payload: { callId: 'tool', text: 'Already read!' } }
    api.sendRunPartial.mockResolvedValueOnce(false)
    await partial('first')
    disconnect()
    await tick()
    api.listActiveRuns.mockRejectedValueOnce(new Error('unknown'))
    await tick(3000)
    expect(api.subscribeRunEvents).toHaveBeenCalledTimes(2)
    emit(replay)
    await partial('resumed')
    expect(synth).toHaveBeenCalledOnce()
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'A', 'resumed', 3, expect.anything())
  })

  it('does not expedite or resend an utterance with an unreadable steer receipt', async () => {
    await connect()
    api.steerRun.mockResolvedValue({ ok: true, receiptUnknown: true })
    await final('change this')
    expect(getCall()?.line).toBe('livecall.sendFailed')
    expect(api.expediteSteer).not.toHaveBeenCalled()
    event('done')
    await tick()
    expect(api.steerRun).toHaveBeenCalledOnce()
    expect(api.startRun).not.toHaveBeenCalled()
  })

  it('never assumes idle after a failed run lookup', async () => {
    api.listActiveRuns.mockRejectedValueOnce(new Error('unavailable'))
    await connect(false)
    expect(getCallError()).toBeTruthy()
    expect(media).not.toHaveBeenCalled()
    expect(api.startRun).not.toHaveBeenCalled()
  })
})


it('4 never stops an observed run on hangup or a stop without a prior instruction', async () => {
  await connect()
  await final('stop')
  endCall()
  expect(api.abortRun).not.toHaveBeenCalled()
  expect(api.abortRunAndWait).not.toHaveBeenCalled()
})

it('5 steers the running task ahead of a queued sibling', async () => {
  api.listActiveRuns.mockResolvedValueOnce([{ id: 'B', status: 'queued', lastSeq: 0 }, { id: 'A', status: 'running', lastSeq: 0 }])
  await connect()
  await final('Thursday')
  expect(api.steerRun.mock.calls[0][1]).toBe('A')
  await final('stop', 'stop-1')
  expect(api.abortRunAndWait.mock.calls[0][1]).toBe('A')
})

it('6 cancels an outstanding start by request ID even when Mini closes before the receipt', async () => {
  await connect(false)
  let resolve!: (r: object) => void
  api.startRun.mockReturnValueOnce(new Promise(r => { resolve = r }))
  await final('do this')
  await final('stop', 'stop')
  expect(synth).not.toHaveBeenCalled()
  endCall()
  expect(api.abortVoiceStart).toHaveBeenCalledWith(target, 's', expect.any(String))
  resolve({ runId: 'late' })
  await tick()
  expect(api.abortRunAndWait).toHaveBeenCalledWith(target, 'late', 's')
})

it('10 uses the masked speech delta instead of restored display text', async () => {
  await connect()
  event('token', { delta: 'Private value!', speechDelta: 'Hidden!' })
  expect(synth.mock.calls.map(([, p]) => p.text)).toEqual(['Hidden!'])
})

it('15 stops queued and playing audio at a typed correction', async () => {
  await connect()
  event('token', { delta: 'Old! More! Unfinished' })
  await tick()
  event('turn_boundary', { userMessages: [{ id: 'typed', content: 'Tuesday' }] })
  event('token', { delta: 'New!' })
  await tick()
  expect(sources[0].stop).toHaveBeenCalledOnce()
  expect(getCall()?.line).toBe('New!')
  expect(synth.mock.calls.flatMap(([, p]) => p.text)).not.toContain('Unfinished')
})

it('16 keeps a whole sentence after the matching boundary before receipt', async () => {
  await connect()
  api.steerRun.mockImplementationOnce(async () => {
    event('turn_boundary', { userMessages: [{ id: 'u' }] })
    event('token', { delta: 'Fast answer!' })
    return { ok: true, userMessageId: 'u' }
  })
  await final('change it')
  expect(getCall()?.line).toBe('Fast answer!')
})

it('17 keeps a direct reply when the run ends before its receipt', async () => {
  await connect()
  api.steerRun.mockImplementationOnce(async () => {
    say('Already done!')
    event('done')
    return { ok: true, delivered: 'tool', userMessageId: 'u' }
  })
  await final('change it')
  expect(getCall()?.line).toBe('Already done!')
})

it('18 joins at the current event cursor and skips old speech and approvals', async () => {
  const lastSeq = seq + 2
  api.listActiveRuns.mockResolvedValueOnce([{ id: 'A', status: 'running', lastSeq }])
  await connect()
  event('token', { delta: 'Private!' })
  event('approval_request', { id: 'resolved' })
  event('token', { delta: 'Fresh!' })
  expect(synth.mock.calls.map(([, p]) => p.text)).toEqual(['Fresh!'])
})

it('19 a new run notification cannot evict the running subscription', async () => {
  await connect()
  const first = emit
  postCallEvent({ kind: 'run-started', sessionId: 's', runId: 'B' })
  await tick()
  first({ seq: ++seq, type: 'token', payload: { delta: 'Still here!' } })
  expect(api.subscribeRunEvents).toHaveBeenCalledOnce()
  expect(synth).toHaveBeenCalledOnce()
})

it('20 resumes the interrupted clip after a filler final', async () => {
  await connect()
  say('First! Second!')
  await tick()
  await partial('um well')
  await final('um')
  expect(getCall()?.line).toBe('First!')
  expect(sources).toHaveLength(2)
  expect(synth).toHaveBeenCalledTimes(2)
})

it.each(['failed', 'completed'])('21 withdraws a %s draft and ignores a late completion', async kind => {
  await connect()
  await partial('maybe')
  await asr('conversation.item.input_audio_transcription.' + kind, { item_id: 'next', transcript: '' })
  await final('late')
  expect(api.steerRun).not.toHaveBeenCalled()
  expect(api.sendRunPartial.mock.calls.at(-1)?.[4]).toMatchObject({ withdraw: true, readerId: 'reader' })
})

it('22 retries after a silent reader opens and allows repeated first words', async () => {
  await connect()
  api.sendRunPartial.mockResolvedValueOnce(false)
  await partial('same')
  await tick(300)
  await partial('same again')
  await final('um')
  await tick(300)
  await asr('conversation.item.input_audio_transcription.text', { item_id: 'other', text: 'same again' })
  expect(api.sendRunPartial.mock.calls.filter(([, , text]) => text === 'same again')).toHaveLength(2)
})

it('24 suppresses a late stop acknowledgment and restores speech if abort failed', async () => {
  await connect()
  api.steerRun.mockResolvedValue({ ok: true, delivered: 'tool' })
  await final('change it')
  let finish!: (status: string) => void
  api.abortRunAndWait.mockReturnValueOnce(new Promise(r => { finish = r }))
  await final('stop', 'two')
  await final('actually continue', 'three')
  finish('failed')
  await tick()
  say('Continuing!')
  await tick()
  expect(synth.mock.calls.map(([, p]) => p.text)).toEqual(['Continuing!'])
})

it('30 never writes the session prompt to local storage', () => {
  const setItem = vi.fn()
  vi.stubGlobal('localStorage', { setItem })
  postCallEvent({ kind: 'run', sessionId: 's', run: { model_id: 'm', agent_config: { systemPrompt: 'private' } } })
  expect(JSON.stringify(setItem.mock.calls)).not.toContain('private')
})

it('17 associates early tool speech with the final the tool read', async () => {
  await connect()
  let first!: () => void
  api.steerRun.mockImplementationOnce(() => new Promise(resolve => {
    first = () => resolve({ ok: true, delivered: 'tool', userMessageId: 'one' })
  })).mockImplementationOnce(async () => {
    event('tool_say', { text: 'Current!', userMessageId: 'two' })
    return { ok: true, delivered: 'tool', userMessageId: 'two' }
  })
  await final('Tuesday', 'one')
  await final('Thursday', 'two')
  event('tool_say', { text: 'Obsolete!', userMessageId: 'one' })
  first()
  await tick()
  expect(synth.mock.calls.map(([, p]) => p.text)).toEqual(['Current!'])
})

it('15 typing interrupts playback even when the run has already ended', async () => {
  await connect()
  say('Long answer!')
  event('done')
  await tick()
  postCallEvent({ kind: 'typed', sessionId: 's' })
  expect(sources[0].stop).toHaveBeenCalledOnce()
})

it('23 does not transfer the same ASR item to a new reader', async () => {
  await connect()
  await partial('some words')
  event('status', { phase: 'live_input', readerId: 'another' })
  await tick(300)
  await partial('some words again')
  expect(api.sendRunPartial.mock.calls.filter(([, , text]) => text)).toHaveLength(1)
})

it('6 does not play a response while a late start is being cancelled', async () => {
  await connect(false)
  let resolve!: (r: object) => void
  api.startRun.mockReturnValueOnce(new Promise(r => { resolve = r }))
  await final('do this')
  await final('stop', 'stop')
  api.abortRunAndWait.mockReturnValueOnce(new Promise(() => {}))
  resolve({ runId: 'late' })
  api.listActiveRuns.mockResolvedValue([{ id: 'late', status: 'running', lastSeq: 1 }])
  await tick(1800)
  expect(api.subscribeRunEvents).not.toHaveBeenCalled()
  expect(synth).not.toHaveBeenCalled()
})

it('8 withdraws a draft while its final waits in the queue and stop cancels the wait', async () => {
  await connect()
  api.steerRun.mockImplementationOnce(() => new Promise(() => {}))
  await final('change this', 'prior')
  await partial('unfinished')
  await final('unfinished task')
  await final('stop', 'stop')
  const draft = api.sendRunPartial.mock.calls[0][4]
  expect(api.sendRunPartial.mock.calls.at(-1)?.[4]).toEqual({ ...draft, withdraw: true })
  expect(api.steerRun).toHaveBeenCalledOnce()
})

it('15 ignores old speech until the typed boundary and recovers if typing failed', async () => {
  await connect()
  postCallEvent({ kind: 'typed', sessionId: 's' })
  event('token', { delta: 'Old!' })
  event('turn_boundary', { userMessages: [{ id: 'typed' }] })
  event('token', { delta: 'New!' })
  postCallEvent({ kind: 'typed', sessionId: 's' })
  postCallEvent({ kind: 'typed', sessionId: 's', failed: true })
  event('token', { delta: 'Continue!' })
  await tick()
  expect(synth.mock.calls.map(([, p]) => p.text)).toEqual(['New!', 'Continue!'])
})
