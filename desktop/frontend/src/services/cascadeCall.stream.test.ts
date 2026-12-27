import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceInputStreamEvent } from '../../../shared/voiceInputStream'
import type { AgentRunEvent } from '../types'
import type { EngineTarget } from './engine/target'
import { startCascadeCall } from './cascadeCall'
import { endCall, getCall, getCallError, postCallEvent, toggleMute, updateCallRun } from './realtimeCall'
import { CASCADE_VOICE_HINT } from './voiceCascadeHint'

const api = vi.hoisted(() => ({
  abortRun: vi.fn(), abortRunAndWait: vi.fn(), expediteSteer: vi.fn(), listActiveRuns: vi.fn(),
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
  api.listActiveRuns.mockResolvedValue([{ id: 'previous', status: 'done' }, ...(active ? [{ id: 'A', status: 'running' }] : [])])
  await startCascadeCall({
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
    expect(api.startRun).toHaveBeenCalledExactlyOnceWith(target, {
      sessionId: 's', message: 'open this', modelId: 'selected', agentConfig: { thinkingLevel: 'low' }, ephemeralHint: CASCADE_VOICE_HINT,
    })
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
    expect(api.sendRunPartial.mock.calls).toEqual([[target, 'A', 'go', 1]])
    await tick(1)
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'A', 'go there', 2)
    await tick(250)
    await partial('go there ')
    await partial('go here')
    await partial('stale')
    await final('go here')
    await partial('late')
    await tick(500)
    expect(api.sendRunPartial).toHaveBeenCalledTimes(3)
    expect(api.steerRun).toHaveBeenCalledWith(target, 'A', { message: 'go here' })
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

  it('pauses only on explicit refusal and resumes on either tool event, ignoring stale refusals and errors', async () => {
    await connect()
    api.sendRunPartial.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    await partial('one')
    await tick(260)
    await partial('blocked')
    event('tool_result', { id: 't' })
    await partial('still blocked')
    expect(api.sendRunPartial).toHaveBeenCalledOnce()
    event('tool_call', { id: 'tool', name: 'lookup' })
    await partial('two')
    await tick(260)
    await partial('blocked again')
    expect(api.sendRunPartial).toHaveBeenCalledTimes(2)
    say('Ready.')
    let resolve!: (result: boolean) => void
    api.sendRunPartial.mockReturnValueOnce(new Promise<boolean>((r) => { resolve = r })).mockRejectedValueOnce(new Error('offline'))
    await partial('three')
    event('tool_call', { id: 'other' })
    resolve(false)
    await tick(250)
    await partial('four')
    await tick(250)
    await partial('five')
    expect(api.sendRunPartial.mock.calls.map(([, , text]) => text)).toEqual(['one', 'two', 'three', 'four', 'five'])
    event('done')
    postCallEvent({ kind: 'run-started', sessionId: 'other', runId: 'wrong' })
    postCallEvent({ kind: 'run-started', sessionId: 's', runId: 'B' })
    await partial('different run')
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'B', 'different run', 1)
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
    await final('停！')
    expect(api.abortRunAndWait).toHaveBeenCalledWith(target, 'A', 's')
    expect(api.steerRun).not.toHaveBeenCalled()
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
    await partial('now')
    await partial('stale')
    endCall()
    say('Late!')
    await tick(500)
    expect(api.sendRunPartial).toHaveBeenCalledOnce()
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

  it('preserves refusal and the speech cursor when a disconnected stream resumes', async () => {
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
    await partial('blocked')
    expect(api.sendRunPartial).toHaveBeenCalledOnce()
    expect(synth).toHaveBeenCalledOnce()
    event('tool_call', { id: 'next' })
    await partial('resumed')
    expect(api.sendRunPartial).toHaveBeenLastCalledWith(target, 'A', 'resumed', 2)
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
