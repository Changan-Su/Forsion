/** What the watcher processes write: one JSON line per event; a line with `bytes: N` is followed by N raw bytes. */
export type WatchFrame = Record<string, unknown> & { t: string }

export const FRAME_MAX_LINE = 16 * 1024 * 1024

/** Feed stdout chunks; `onFrame` gets complete frames in order. A line that is not JSON, or a size out of range, is a
 *  broken stream: `onBroken` fires once and nothing more is parsed (the caller restarts the process). */
export function createFrameReader(maxBytes: number, onFrame: (frame: WatchFrame, data: Uint8Array | null) => void, onBroken: (why: string) => void): (chunk: Buffer) => void {
  let chunks: Buffer[] = []
  let size = 0
  let pending: { frame: WatchFrame; bytes: number } | null = null
  let broken = false
  const fail = (why: string): void => { broken = true; chunks = []; size = 0; pending = null; onBroken(why) }
  const joined = (): Buffer => { const b = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size); chunks = [b]; return b }
  const drop = (n: number, b: Buffer): void => { const rest = b.subarray(n); chunks = rest.length ? [rest] : []; size = rest.length }
  return (chunk) => {
    if (broken) return
    chunks.push(chunk)
    size += chunk.length
    for (;;) {
      if (pending) {
        if (size < pending.bytes) return
        const b = joined(), { frame, bytes } = pending
        pending = null
        const data = Uint8Array.prototype.slice.call(b, 0, bytes) as Uint8Array
        drop(bytes, b)
        onFrame(frame, data)
        continue
      }
      if (!size) return
      // Only the newest chunk can hold the first newline: everything before it was already searched.
      if (chunk.indexOf(10) < 0 && chunks.length > 1) { if (size > FRAME_MAX_LINE) fail('line too long'); return }
      const b = joined(), nl = b.indexOf(10)
      if (nl < 0) { if (size > FRAME_MAX_LINE) fail('line too long'); return }
      const line = b.toString('utf8', 0, nl).replace(/^\uFEFF/, '').trim()
      drop(nl + 1, b)
      if (!line) continue
      let frame: WatchFrame
      try { frame = JSON.parse(line) as WatchFrame } catch { fail('not json'); return }
      if (!frame || typeof frame !== 'object' || typeof frame.t !== 'string') { fail('not a frame'); return }
      if (frame.bytes === undefined) { onFrame(frame, null); continue }
      const n = frame.bytes
      if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n > maxBytes) { fail('bad size'); return }
      pending = { frame, bytes: n }
    }
  }
}
