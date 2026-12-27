import { createFile, MP4BoxBuffer } from 'mp4box'
import type { MediaFailure } from '@lcl/engine/media'
import { MediaError, readMedia, type MediaRead } from './network'

type Part = Awaited<ReturnType<typeof readMedia>>
type Queue = { buffer: SourceBuffer; pending: ArrayBuffer[] }

/** Repackage a seekable progressive MP4. The element only sees our local MediaSource. */
export function attachMp4(el: HTMLMediaElement, options: MediaRead, first: Part,
  fail: (reason: MediaFailure, status?: number) => void) {
  const source = new MediaSource()
  const url = URL.createObjectURL(source)
  const parser = createFile(false)
  const queues = new Map<number, Queue>()
  const total = first.total!
  const step = first.data.byteLength
  let next = 0
  let request: AbortController | undefined
  let done = false
  let closed = false
  let metadataBytes = 0
  let pendingSeek: number | undefined
  const events = new AbortController()
  const { signal } = events
  function stop() {
    closed = true
    events.abort()
    request?.abort()
    parser.stop()
    queues.clear()
  }
  function error(e: unknown) {
    if (closed) return
    stop()
    if (e instanceof MediaError) fail(e.reason, e.status)
    else fail('decode')
  }
  parser.onError = () => error(new MediaError('decode'))
  parser.onReady = info => {
    if (closed) return
    if (!info.videoTracks.length || info.isFragmented || !info.timescale || !info.duration) throw new MediaError('unsupported')
    const tracks = [...info.videoTracks.slice(0, 1), ...info.audioTracks.slice(0, 1)]
    for (const track of tracks) {
      const mime = (track.video ? 'video' : 'audio') + '/mp4; codecs="' + track.codec + '"'
      if (!MediaSource.isTypeSupported(mime)) throw new MediaError('unsupported')
      const buffer = source.addSourceBuffer(mime)
      queues.set(track.id, { buffer, pending: [] })
      buffer.addEventListener('updateend', pump, { signal })
      buffer.addEventListener('error', error, { signal })
      parser.setSegmentOptions(track.id, null, { nbSamples: 24, rapAlignement: false })
    }
    source.duration = info.duration / info.timescale
    for (const init of parser.initializeSegmentation('per-track')) queues.get(init.id)!.pending.push(init.buffer)
    parser.start()
  }
  parser.onSegment = (id, _, data, sample) => {
    if (closed) return
    queues.get(id)!.pending.push(data)
    parser.releaseUsedSamples(id, sample)
  }

  function append(part: Part, start: number) {
    if (closed) return
    if (part.total !== total || first.validator !== part.validator) throw new MediaError('range')
    if (!queues.size && (metadataBytes += part.data.byteLength) > 16 * 1024 * 1024) throw new MediaError('size')
    next = parser.appendBuffer(MP4BoxBuffer.fromArrayBuffer(part.data, start))
    if (closed) return
    if (!Number.isSafeInteger(next) || next < 0 || next === start) throw new MediaError('range')
    if (next >= total) {
      if (!queues.size) throw new MediaError('unsupported')
      parser.flush()
      done = true
    }
  }
  function pump() {
    if (closed || request || source.readyState === 'closed') return
    try {
      let busy = false
      for (const { buffer, pending } of queues.values()) {
        if (buffer.updating) { busy = true; continue }
        if (pending.length) {
          buffer.appendBuffer(pending.shift()!)
          busy = true
        }
      }
      if (busy) return
      if (pendingSeek != null) {
        next = parser.seek(pendingSeek, true).offset
        pendingSeek = undefined
        done = false
      }
      if (done) {
        if (source.readyState === 'open') source.endOfStream()
        return
      }
      let bufferedAhead = queues.size > 0
      for (const { buffer } of queues.values()) {
        const ranges = buffer.buffered
        if (ranges.length && ranges.start(0) < el.currentTime - 20) {
          buffer.remove(0, el.currentTime - 10)
          return
        }
        let ahead = false
        for (let i = 0; i < ranges.length; i++) {
          if (ranges.start(i) <= el.currentTime + 0.2 && ranges.end(i) >= el.currentTime + 15) ahead = true
        }
        if (!ahead) bufferedAhead = false
      }
      if (bufferedAhead) return
      const start = next
      const slot = request = new AbortController()
      void readMedia({ ...options, signal: slot.signal, range: [start, Math.min(start + step, total)] }).then(part => {
        if (slot.signal.aborted || closed) return
        request = undefined
        append(part, start)
        pump()
      }).catch(e => { if (!slot.signal.aborted) error(e) })
    } catch (e) { error(e) }
  }
  source.addEventListener('sourceopen', () => {
    try { append(first, 0); pump() } catch (e) { error(e) }
  }, { once: true, signal })
  el.addEventListener('timeupdate', pump, { signal })
  el.addEventListener('seeking', () => {
    if (!queues.size || closed) return
    for (let i = 0; i < el.buffered.length; i++) {
      if (el.buffered.start(i) <= el.currentTime && el.currentTime < el.buffered.end(i)) return
    }
    pendingSeek = el.currentTime
    request?.abort()
    request = undefined
    for (const q of queues.values()) q.pending.length = 0
    pump()
  }, { signal })
  options.signal.addEventListener('abort', stop, { once: true, signal })
  el.src = url
  return () => { stop(); URL.revokeObjectURL(url) }
}
