import { describe, expect, it } from 'vitest'
import { liveNote } from './voiceCallLive'

const t = (k: string): string => k
const base = { on: false, acting: false, justDone: false }

describe('voice call live control note', () => {
  it('says why the switch is off; an engine that never said (null) reads as needing the plugin', () => {
    expect(liveNote({ ...base, availability: null }, t)).toBe('livecall.liveNeedsPlugin')
    expect(liveNote({ ...base, availability: 'unavailable' }, t)).toBe('livecall.liveNeedsPlugin')
    expect(liveNote({ ...base, availability: 'companion-off' }, t)).toBe('livecall.liveNeedsCompanion')
    expect(liveNote({ ...base, availability: 'ready' }, t)).toBe('')
  })
  it('says just finished only while on', () => {
    expect(liveNote({ ...base, availability: 'ready', on: true, justDone: true }, t)).toBe('livecall.liveJustDone')
    expect(liveNote({ ...base, availability: 'ready', on: true }, t)).toBe('')
  })
})
