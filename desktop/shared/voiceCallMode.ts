export type VoiceCallMode = 'chat' | 'realtime'

export function readVoiceCallMode(tts: unknown): VoiceCallMode | null {
  if (tts === undefined) return 'realtime'
  if (!tts || typeof tts !== 'object' || Array.isArray(tts)) return null
  const mode = (tts as { callMode?: unknown }).callMode
  return mode === undefined ? 'realtime' : mode === 'chat' || mode === 'realtime' ? mode : null
}

/** The caller holds the config write lock. Only an explicit selection may change the mode. */
export function patchVoiceCallMode(tts: unknown, mode: unknown): VoiceCallMode | undefined {
  if (mode !== 'realtime' && mode !== 'chat') return
  if (readVoiceCallMode(tts) === null) throw new Error('Invalid voice call settings')
  return mode
}
