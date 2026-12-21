import { voiceActivity } from '../../../../tangu-agent/src/contracts/voiceActivity'

// The microphone delivers 64 ms packets at 16 kHz. Match them against audio
// actually rendered (including gain), never against queued TTS.
const RATE = 16000
const MAX_DELAY = Math.round(RATE * 0.32)

function match(mic: Float32Array, reference: Float32Array): number {
  let best = 0, offset = 0, scale = 0
  function search(from: number, to: number, step: number, stride: number) {
    best = 0
    for (let p = from; p <= to; p += step) {
      let dot = 0, power = 0
      for (let i = 0; i < mic.length; i += stride) {
        const r = reference[p + i]
        dot += mic[i] * r
        power += r * r
      }
      if (power > 0 && dot * dot > best * power) {
        best = dot * dot / power
        scale = dot / power
        offset = p
      }
    }
  }
  const last = reference.length - mic.length
  search(0, last, 2, 8)
  search(Math.max(0, offset - 2), Math.min(last, offset + 2), 1, 1)
  let energy = 0
  for (const s of mic) energy += s * s
  if (!energy || best < 0.28 * energy || Math.abs(scale) > 4) return -1
  return offset
}

// Greedily find the direct path and delayed reflections. Refit their gains
// against the residual so correlated copies do not leave a second voice.
interface Path { delay: number; gain: number }
function removeEcho(local: Float32Array, reference: Float32Array, power: number, prior: Path[]) {
  const paths = new Map<number, number>()
  let candidate: Float32Array | undefined, best = power * 0.25
  for (let pass = 0; pass < 5; pass++) {
    const offset = match(local, reference)
    if (offset < 0 || paths.has(offset)) break
    // A stable room response helps when a periodic sound has several
    // plausible matches. Reuse only if it explains the current packet.
    if (!pass && prior.length > 1) {
      let anchor = -1
      for (let p = offset - 3; p <= offset + 3; p++) {
        if (prior.some(path => p + path.delay < 0 || p + path.delay + local.length > reference.length)) continue
        let residual = 0
        for (let i = 0; i < local.length; i++) {
          let sample = local[i]
          for (const path of prior) sample -= path.gain * reference[i + p + path.delay]
          residual += sample * sample
        }
        if (residual < best) { best = residual; anchor = p }
      }
      if (anchor >= 0) {
        if (best < power * 0.005) { local.fill(0); return true }
        candidate = local.slice()
        for (let i = 0; i < local.length; i++) {
          for (const path of prior) candidate[i] -= path.gain * reference[i + anchor + path.delay]
        }
      }
    }
    paths.set(offset, 0)
    for (let sweep = 0; sweep < 3; sweep++) {
      for (const [p, total] of paths) {
        let dot = 0, norm = 0
        for (let i = 0; i < local.length; i++) {
          const x = reference[p + i]
          dot += x * local[i]
          norm += x * x
        }
        const gain = dot / norm
        paths.set(p, total + gain)
        for (let i = 0; i < local.length; i++) local[i] -= gain * reference[p + i]
      }
    }
    let residual = 0
    for (const x of local) residual += x * x
    if (residual < 0.005 * power) {
      if (paths.size > 1 && residual < 0.002 * power) {
        const anchor = paths.keys().next().value!
        prior.splice(0, prior.length, ...Array.from(paths, ([p, gain]) => ({ delay: p - anchor, gain })))
      }
      local.fill(0)
      return true
    }
  }
  if (candidate) {
    let energy = 0
    for (const x of local) energy += x * x
    if (best < energy) local.set(candidate)
  }
  return paths.size > 0
}

export function createInputBrake(ctx: AudioContext, output: AnalyserNode) {
  const tap = ctx.createAnalyser()
  tap.fftSize = 32768
  output.connect(tap)
  tap.connect(ctx.destination)
  const rendered = new Float32Array(tap.fftSize)
  const reference = new Float32Array(MAX_DELAY + 1024)
  let activity: ReturnType<typeof voiceActivity> | undefined
  let tail = 0, aboveGate = false
  const prior: Path[] = []
  return {
    reset() { activity = undefined; prior.length = 0; aboveGate = false },
    read(f: Float32Array, playing: boolean, threshold: number) {
      let sum = 0
      for (const x of f) sum += x * x
      const gated = playing && sum < threshold ** 2 * f.length
      if (playing) tail = MAX_DELAY + f.length
      const local = f.slice()
      let echo = false
      if (tail > 0 && sum && tap.getFloatTimeDomainData) {
        tap.getFloatTimeDomainData(rendered)
        for (let i = 0; i < reference.length; i++) {
          const pos = rendered.length - (reference.length - i) * ctx.sampleRate / RATE
          const j = Math.floor(pos)
          reference[i] = j < 0 ? 0 : rendered[j] + (pos - j) * ((rendered[j + 1] ?? rendered[j]) - rendered[j])
        }
        echo = removeEcho(local, reference, sum, prior)
        // Suppress interpolation noise on the residual only.
        if (echo && ctx.sampleRate % RATE !== 0) {
          let prev = local[0]
          for (let i = 0; i < local.length - 1; i++) {
            const x = local[i]
            local[i] = (prev + 2 * x + local[i + 1]) * 0.25
            prev = x
          }
        }
      }
      tail = Math.max(0, tail - f.length)
      const pcm = Int16Array.from(local, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767))))
      activity ??= voiceActivity(400)
      const onset = activity(pcm)
      // Never transmit the reference or the residual. Keep the upload
      // gate for quiet speech, but preserve a loud near-end correction.
      if (gated || echo) {
        let residual = 0
        if (!gated) for (const x of local) residual += x * x
        if (gated || residual < (playing ? threshold : 0.0025) ** 2 * f.length) pcm.fill(0)
        else for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)))
      }
      // An isolated beat just above the playback gate can start a new
      // server transcript and invalidate a pending correction. Require a
      // second packet for marginal peaks unless a voice already qualified.
      if (playing && !gated && !aboveGate && !onset && sum < (1.5 * threshold) ** 2 * f.length) pcm.fill(0)
      aboveGate = playing && !gated
      return { pcm, onset }
    },
  }
}
