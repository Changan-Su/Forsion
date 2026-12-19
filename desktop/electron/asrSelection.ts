/** Explicit per-call routing must override the global slot, without changing it. */
export function asrBackendFor(globalBackend: string | undefined, requested: 'local' | 'cloud' | undefined, localReady: boolean): 'local' | 'cloud' {
  if (requested != null && requested !== 'local' && requested !== 'cloud') throw new Error('Invalid speech recognition backend')
  if (requested === 'cloud') return 'cloud'
  if (requested === 'local') {
    if (!localReady) throw new Error('On-device speech recognition model is not ready')
    return 'local'
  }
  return globalBackend === 'local' && localReady ? 'local' : 'cloud'
}

/** Where a dictation stream runs. A model the caller names wins over the global slot (a plugin's own choice):
 *  `local` streams on device, any other name streams from the cloud. `null` = the named on-device model is not
 *  ready: the stream does not open, so the caller fails instead of sending `local` to the cloud as a model name. */
export function voiceInputBackendFor(globalBackend: string | undefined, requestedModel: string | undefined, localReady: boolean): 'local' | 'cloud' | null {
  const named = (requestedModel || '').trim()
  if (named === 'local') return localReady ? 'local' : null
  if (named) return 'cloud'
  return globalBackend === 'local' && localReady ? 'local' : 'cloud'
}
