/** PCM16 mono at 16 kHz. This is an early brake, never a stop-word recognizer
 * or permission to resume. Require two voiced 20 ms frames and reject DC. */
export function voiceActivity() {
  let count = 0, sum = 0, power = 0, voiced = 0, quiet = 0, speaking = false
  return (pcm: Int16Array): boolean => {
    let onset = false
    for (const sample of pcm) {
      sum += sample
      power += sample * sample
      if (++count < 320) continue
      const variance = power / count - (sum / count) ** 2
      if (variance >= (32768 * 0.012) ** 2) {
        quiet = 0
        if (++voiced >= 2 && !speaking) { speaking = true; onset = true }
      } else {
        voiced = 0
        if (++quiet >= 10) speaking = false
      }
      count = sum = power = 0
    }
    return onset
  }
}
