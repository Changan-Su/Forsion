/** Local brake only. It never recognizes commands or grants permission to resume.
 * Require two voiced 20 ms frames in three (16 kHz mono). Reject DC and
 * stationary periodic tones. Expressive music can still resemble speech. */
const FRAME = 320;

function periodic(x: Float32Array): boolean {
  // Normalized correlation over plausible pitch periods (70–420 Hz).
  let peak = 0;
  for (let lag = 38; lag <= 228; lag++) {
    let cross = 0, energy = 0;
    for (let i = lag + 2; i < FRAME; i++) {
      const a = x[i], b = x[i - lag];
      cross += a * b;
      energy += a * a + b * b;
    }
    if (energy) peak = Math.max(peak, 2 * cross / energy);
  }
  return peak > 0.46 && peak < 0.985;
}

function voiced(x: Float32Array, high: Float32Array): boolean {
  let energy = 0, slope = 0, curvature = 0, product = 0;
  for (let i = 2; i < FRAME; i++) {
    const d = x[i] - x[i - 1];
    const h = high[i] = d - (x[i - 1] - x[i - 2]);
    energy += x[i - 1] ** 2;
    slope += d * d;
    curvature += h * h;
    product += h * x[i - 1];
  }
  // A sinusoid's second difference is proportional to the signal. Remove
  // that component before testing for energy in higher harmonics.
  return energy > FRAME * (32768 * 0.0025) ** 2 &&
    curvature - product * product / energy > 0.13 * slope &&
    curvature < 1.5 * energy && periodic(high);
}

// During a streamed utterance the provider may join clauses across a
// short pause. The caller also resets at a confirmed utterance boundary.
export function voiceActivity(silenceMs = 200) {
  const frame = new Float32Array(FRAME), high = new Float32Array(FRAME);
  let count = 0, history = 0, quiet = 0, unvoiced = 0, speaking = false;
  return (pcm: Int16Array): boolean => {
    let onset = false;
    for (const sample of pcm) {
      frame[count++] = sample;
      if (count < FRAME) continue;
      count = 0;
      history = (history << 1) & 7;
      if (voiced(frame, high)) {
        quiet = unvoiced = 0;
        if (history && !speaking) { speaking = true; onset = true; }
        history |= 1;
      } else {
        // An unvoiced consonant inside a word must not discard its pending
        // transcript. Re-arm after silence, or a longer non-speech interval.
        quiet = frame.some(s => Math.abs(s) > 80) ? 0 : quiet + 1;
        if (++unvoiced >= 25 || quiet * 20 >= silenceMs) speaking = false;
      }
    }
    return onset;
  };
}
