import { describe, expect, it } from 'vitest'
import { chatCallReady, dictationStreamable } from './realtimeModel'
import { patchVoiceCallMode, readVoiceCallMode } from '../../../shared/voiceCallMode'

const on = { bridge: true, signedIn: false, directProviderIds: ['BailianTTS'] }
describe('voiceCallMode', () => {
  it('uses realtime only as the default and leaves explicit choices alone on unrelated saves', () => {
    expect(readVoiceCallMode(undefined)).toBe('realtime')
    expect(readVoiceCallMode({ voice: 'v' })).toBe('realtime')
    for (const callMode of ['chat', 'realtime']) {
      const tts = { callMode, voice: 'v' }
      expect(readVoiceCallMode(tts)).toBe(callMode)
      expect(patchVoiceCallMode(tts, undefined)).toBeUndefined()
      expect(patchVoiceCallMode(tts, null)).toBeUndefined()
      expect(patchVoiceCallMode({}, callMode)).toBe(callMode)
      expect(tts).toEqual({ callMode, voice: 'v' })
    }
  })
  it('treats malformed settings as unknown and refuses to overwrite them', () => {
    for (const tts of [null, 'bad', [], { callMode: 'unknown' }]) {
      expect(readVoiceCallMode(tts)).toBeNull()
      expect(() => patchVoiceCallMode(tts, 'chat')).toThrow()
    }
  })
  it('听写:本机 / 直连实时模型 / 登录后云端', () => {
    expect(dictationStreamable({ asrBackend: 'local' }, { ...on, localReady: true })).toBe(true)
    expect(dictationStreamable({ asrBackend: 'local' }, on)).toBe(false)
    expect(dictationStreamable({ asrBackend: 'cloud', asrModelId: 'BailianTTS/qwen3-asr-flash-realtime' }, on)).toBe(true)
    expect(dictationStreamable({ asrBackend: 'cloud', asrModelId: 'BailianTTS/paraformer-v2' }, on)).toBe(false)
    expect(dictationStreamable({ asrBackend: 'cloud', asrModelId: '' }, on)).toBe(false)
    expect(dictationStreamable({ asrBackend: 'cloud', asrModelId: '' }, { ...on, signedIn: true })).toBe(true)
    expect(dictationStreamable({ asrBackend: 'local' }, { ...on, localReady: true, bridge: false })).toBe(false)
    expect(dictationStreamable(null, on)).toBe(false)
  })
  it('主模型语音要听写和朗读都配好', () => {
    expect(chatCallReady({ asr: true, tts: { model: 'x/y' }, modelName: 'm' })).toBe(true)
    expect(chatCallReady({ asr: false, tts: { model: 'x/y' }, modelName: 'm' })).toBe(false)
    expect(chatCallReady({ asr: true, tts: null, modelName: 'm' })).toBe(false)
    expect(chatCallReady(null)).toBe(false)
  })
})
