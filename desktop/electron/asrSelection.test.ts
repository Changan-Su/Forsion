import { describe, expect, it } from 'vitest'
import { asrBackendFor, voiceInputBackendFor } from './asrSelection'
describe('per-call ASR routing', () => {
  it('allows a cloud recording while global voice stays local', () => expect(asrBackendFor('local', 'cloud', true)).toBe('cloud'))
  it('allows an offline recording while global voice stays cloud', () => expect(asrBackendFor('cloud', 'local', true)).toBe('local'))
  it('never silently sends an explicitly offline recording to cloud', () => expect(() => asrBackendFor('cloud', 'local', false)).toThrow(/not ready/))
  it('preserves the legacy default when no override is given', () => {
    expect(asrBackendFor('local', undefined, true)).toBe('local')
    expect(asrBackendFor('local', undefined, false)).toBe('cloud')
  })
})
describe('dictation stream routing', () => {
  it('keeps the global slot when the caller names no model', () => {
    expect(voiceInputBackendFor('local', undefined, true)).toBe('local')
    expect(voiceInputBackendFor('local', '', false)).toBe('cloud')
    expect(voiceInputBackendFor('cloud', undefined, true)).toBe('cloud')
  })
  it('a named cloud model streams from the cloud while the global slot stays local', () => expect(voiceInputBackendFor('local', 'BailianTTS/qwen3-asr-flash-realtime', true)).toBe('cloud'))
  it('local streams on device while the global slot is cloud', () => expect(voiceInputBackendFor('cloud', 'local', true)).toBe('local'))
  it('local is never sent to the cloud as a model name when the on-device model is not ready', () => expect(voiceInputBackendFor('cloud', 'local', false)).toBeNull())
})
