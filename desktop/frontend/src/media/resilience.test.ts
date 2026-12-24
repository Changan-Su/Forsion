// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { readMedia, checkRange } from './network'
import { createMediaRuntime, type Attach, type Driver, type MediaInput } from './runtime'
import { bindMediaWindow, moveMediaWindow, receiveSource } from './windowMove'
import { attachCaptions } from './captions'
import { mediaLoader, prepareHls } from './hls'
import Hls, { ErrorDetails, ErrorTypes, LoadStats, type LoaderCallbacks, type LoaderContext, type LoaderConfiguration } from 'hls.js'

const origin = 'https://media.example.com'
const url = origin + '/a.mp4'
const read = (signal = new AbortController().signal) => readMedia({ origin, url, signal, limit: 16 })
const request = { ref: { source: 'test', resourceId: 'a' } }
const backend = (id: string, attach: Attach): Driver => ({ id, apiMajor: 1, probe: () => ['play', 'seek'], prepare: () => attach })
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('bounds retries, recovers from an interrupted read and does not retry a refusal', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response('ok'))
    .mockResolvedValueOnce(new Response('', { status: 403 }))
  vi.stubGlobal('fetch', fetch)
  const result = read()
  await vi.advanceTimersByTimeAsync(3500)
  expect(new TextDecoder().decode((await result).data)).toBe('ok')
  await expect(read()).rejects.toMatchObject({ reason: 'denied', status: 403 })
  expect(fetch).toHaveBeenCalledTimes(4)
  fetch.mockRejectedValue(new TypeError())
  const failed = expect(read()).rejects.toMatchObject({ reason: 'network' })
  await vi.advanceTimersByTimeAsync(8000)
  await failed
  expect(fetch).toHaveBeenCalledTimes(8)
})

it('waits offline without spending retries and aborts before the next network call', async () => {
  const nav = { onLine: false }
  vi.stubGlobal('navigator', nav)
  const fetch = vi.fn().mockResolvedValueOnce(new Response('ok'))
  vi.stubGlobal('fetch', fetch)
  const result = read()
  expect(fetch).not.toHaveBeenCalled()
  nav.onLine = true
  window.dispatchEvent(new Event('online'))
  await result
  nav.onLine = false
  const c = new AbortController()
  const pending = read(c.signal)
  c.abort()
  await expect(pending).rejects.toBeDefined()
  window.dispatchEvent(new Event('online'))
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('validates range, advertised body and actual streamed size before appending', async () => {
  expect(checkRange('bytes 4-6/7', [4, 8])).toBe(7)
  for (const h of [null, 'bytes 2-5/20', 'bytes 4-7/7', 'bytes 4-6/20', 'bytes 4-7/*']) {
    expect(() => checkRange(h, [4, 8])).toThrow()
  }
  const fetch = vi.fn().mockResolvedValueOnce(new Response('12345678901234567'))
    .mockResolvedValueOnce(new Response('ok', { headers: { 'Content-Length': '99' } }))
    .mockResolvedValueOnce(new Response('1234'))
  vi.stubGlobal('fetch', fetch)
  await expect(read()).rejects.toMatchObject({ reason: 'size' })
  await expect(read()).rejects.toMatchObject({ reason: 'size' })
  await expect(readMedia({ url, origin, limit: 10, range: [4, 8], signal: new AbortController().signal })).rejects.toMatchObject({ reason: 'range' })
  expect(fetch.mock.calls[2][0].headers.get('range')).toBe('bytes=4-7')
})

it('denies a foreign fragment immediately without a fetch or retry, optional subtitles stay isolated', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const fail = vi.fn()
  const Loader = mediaLoader(LoadStats, origin, fail)
  const onError = vi.fn()
  for (const type of ['media-fragment', 'subtitleTrack']) {
    new Loader().load({ type, url: 'https://elsewhere.example.net/chunk', responseType: 'arraybuffer' } as LoaderContext,
      {} as LoaderConfiguration, { onError } as unknown as LoaderCallbacks<LoaderContext>)
    await tick()
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(fail).toHaveBeenCalledTimes(1)
  expect(fail).toHaveBeenCalledWith('denied', 0)
  expect(onError).toHaveBeenCalledTimes(2)
})

it('never lets a caption error stop audio and video, but still stops for a video error', async () => {
  vi.spyOn(Hls, 'isSupported').mockReturnValue(true)
  vi.spyOn(Hls.prototype, 'attachMedia').mockImplementation(() => {})
  let hls!: Hls
  vi.spyOn(Hls.prototype, 'loadSource').mockImplementation(function (this: Hls) { hls = this })
  const calls: string[] = []
  vi.spyOn(Hls.prototype, 'stopLoad').mockImplementation(() => { calls.push('stop') })
  vi.spyOn(Hls.prototype, 'startLoad').mockImplementation(() => { calls.push('start') })
  const fail = vi.fn()
  const attach = await prepareHls({ format: 'hls', url: origin + '/a.m3u8' }, new AbortController().signal)
  const cleanup = attach(document.createElement('video'), fail, vi.fn())
  const report = (details: ErrorDetails, extra: object) => {
    calls.length = 0
    hls.trigger(Hls.Events.ERROR, { type: ErrorTypes.NETWORK_ERROR, details, fatal: false, error: new Error(details), ...extra })
    return calls.join()
  }
  // hls.js raises these as non-fatal and escalates them itself when there is nothing to switch to.
  const escalate = { errorAction: { action: 2, flags: 0 } }
  expect(report(ErrorDetails.SUBTITLE_LOAD_ERROR, escalate)).toBe('')
  expect(report(ErrorDetails.FRAG_LOAD_ERROR, { frag: { type: 'subtitle' }, ...escalate })).toBe('')
  // A caption playlist that is not a playlist is reported as a manifest error.
  expect(report(ErrorDetails.MANIFEST_PARSING_ERROR, { context: { type: 'subtitleTrack' }, ...escalate })).toBe('')
  expect(fail).not.toHaveBeenCalled()
  expect(report(ErrorDetails.FRAG_LOAD_ERROR, { fatal: true, frag: { type: 'main' } })).toMatch(/^stop/)
  expect(fail).toHaveBeenCalledWith('load')
  cleanup()
})

it('renews once on confirmed expiry, restores the confirmed position and ignores old failures', async () => {
  const renew = vi.fn(async () => ({ ...source, expiresAt: Date.now() + 100_000, url: origin + '/new.mp4' }))
  const source: MediaInput = { url, format: 'direct', version: 'v1', expiresAt: Date.now() + 10000, renew }
  const runtime = createMediaRuntime(() => source)
  const errors: Parameters<Attach>[1][] = []
  const off = vi.fn()
  runtime.register(backend('test', (_, fail) => { errors.push(fail); return off }))
  const el = document.createElement('video')
  const s = runtime.host.open(request, el, {})
  await tick()
  Object.defineProperty(el, 'readyState', { value: 2 })
  el.currentTime = 11
  el.dispatchEvent(new Event('timeupdate'))
  source.expiresAt = Date.now() - 1
  errors[0]('denied', 403)
  errors[0]('denied', 403)
  el.currentTime = 0
  await tick()
  errors[0]('decode')
  el.dispatchEvent(new Event('loadedmetadata'))
  expect(el.currentTime).toBe(11)
  expect(renew).toHaveBeenCalledTimes(1)
  expect(off).toHaveBeenCalledTimes(1)
  expect(s.state().phase).toBe('ready')
  errors[1]('denied', 403)
  expect(s.state().error).toBe('denied')
  runtime.host.dispose()
})

it('rejects version changes and never tries a second backend for a denial', async () => {
  const input: MediaInput = { url, version: 'v1', expiresAt: 1, format: 'file', renew: async () => ({ url, format: 'file', version: 'v2' }) }
  const r = createMediaRuntime(() => input)
  const fallback = vi.fn(() => vi.fn())
  r.register(backend('a', (_, fail) => { fail('denied', 403); return vi.fn() }))
  r.register(backend('b', fallback))
  const expired = r.host.open(request, document.createElement('video'), {})
  await tick()
  expect(expired.state().error).toBe('expired')
  input.expiresAt = Date.now() + 5000
  const denied = r.host.open(request, document.createElement('video'), {})
  await tick()
  expect(denied.state().error).toBe('denied')
  expect(fallback).not.toHaveBeenCalled()
  r.host.dispose()
})

it('allows only one decoder switch and pauses on app interruption without spontaneous playback', async () => {
  const r = createMediaRuntime(() => ({ format: 'file', url }))
  r.observeWindow()
  const clean = vi.fn()
  r.register(backend('first', (_, fail) => { queueMicrotask(() => fail('decode')); return clean }))
  const fallback = vi.fn(() => vi.fn())
  r.register(backend('second', fallback))
  const el = document.createElement('video')
  const s = r.host.open(request, el, {})
  await tick()
  expect(clean).toHaveBeenCalledTimes(1)
  expect(fallback).toHaveBeenCalledTimes(1)
  Object.defineProperty(el, 'paused', { value: false })
  const pause = vi.spyOn(el, 'pause').mockImplementation(() => {})
  const play = vi.spyOn(el, 'play')
  window.dispatchEvent(new Event('forsion:media-interruption'))
  expect(pause).toHaveBeenCalledTimes(1)
  expect(play).not.toHaveBeenCalled()
  Object.defineProperty(el, 'error', { value: { code: 3 } })
  el.dispatchEvent(new Event('error'))
  expect(s.state().error).toBe('decode')
  r.host.dispose()
})

it('keeps the source available on failed window creation and never serializes the address', async () => {
  const el = document.createElement('video')
  const pause = vi.spyOn(el, 'pause')
  const off = bindMediaWindow('a', null, el, url)
  const move = vi.fn(async (_view: unknown) => false)
  try {
    expect(await moveMediaWindow('a', { type: 'media-player' }, move)).toBe(false)
    expect(JSON.stringify(move.mock.calls)).not.toContain(url)
    expect(pause).not.toHaveBeenCalled()
  } finally { off() }
  expect(moveMediaWindow('a', { type: 'media-player' }, move)).toBeUndefined()
})

it('waits for the receiver before pausing, then starts the new window exactly once', async () => {
  const a = document.createElement('video')
  const b = document.createElement('video')
  const events: string[] = []
  let paused = false
  Object.defineProperty(a, 'paused', { get: () => paused })
  Object.defineProperty(b, 'readyState', { value: 1 })
  vi.spyOn(a, 'pause').mockImplementation(() => { paused = true; events.push('pause') })
  vi.spyOn(b, 'play').mockImplementation(async () => { events.push('play') })
  a.playbackRate = 1.5
  a.currentTime = b.currentTime = 13
  const off = bindMediaWindow('from', null, a, url)
  let stop: (() => void) | undefined
  let release: (() => void) | undefined
  try {
    expect(await moveMediaWindow('from', { type: 'media-player' }, async view => {
      const ticket = view.params?.mediaMove
      stop = receiveSource(ticket, source => {
        events.push(String(source))
        release = bindMediaWindow('to', ticket, b)
      })
      return true
    })).toBe(true)
    expect(events).toEqual([url, 'pause', 'play'])
    expect(b.playbackRate).toBe(1.5)
    expect(b.currentTime).toBe(13)
  } finally { off(); stop?.(); release?.() }
})

it('attaches only valid WebVTT from the same origin and removes it on release', async () => {
  const el = document.createElement('video')
  const fetch = vi.fn(async () => new Response('WEBVTT\n\n00:00.000 --> 00:01.000\nHi'))
  vi.stubGlobal('fetch', fetch)
  const life = new AbortController()
  const attach = (path: string) => attachCaptions({
    format: 'direct', url, captions: { url: path, label: 'English', lang: 'en' },
  }, el, life.signal)
  attach('https://other.example.org/c.vtt')
  await tick()
  expect(fetch).not.toHaveBeenCalled()
  attach(origin + '/c.vtt')
  await tick()
  expect(el.querySelector('track')?.label).toBe('English')
  life.abort()
  expect(el.querySelector('track')).toBeNull()
})

it('cancels the target session when a transfer times out during loading', async () => {
  vi.useFakeTimers()
  const target = document.createElement('video')
  const release = vi.fn()
  const off = bindMediaWindow('loading', crypto.randomUUID(), target, url, undefined, release)
  try {
    vi.advanceTimersByTime(20_001)
    expect(release).toHaveBeenCalledTimes(1)
    expect(moveMediaWindow('loading', { type: 'media-player' }, vi.fn())).toBeUndefined()
  } finally { off() }
})

it('falls back to a bounded whole MP4 only when segmentation is unsupported', async () => {
  vi.stubGlobal('MediaSource', class {})
  const first = 1024 * 1024
  const size = first + 7
  const fetch = vi.fn(async (request: Request) => request.headers.has('Range')
    ? new Response(new Uint8Array(first), { status: 206, headers: { 'Content-Range': 'bytes 0-1048575/' + size } })
    : new Response(new Uint8Array(size)))
  vi.stubGlobal('fetch', fetch)
  const dispose = vi.fn()
  vi.doMock('./mp4', () => ({ attachMp4: (_el: unknown, _o: unknown, _part: unknown, fail: (reason: string) => void) => {
    queueMicrotask(() => fail('unsupported'))
    return dispose
  } }))
  const { previewDriver } = await import('./browser')
  const el = document.createElement('video')
  const life = new AbortController()
  const attach = await previewDriver.prepare({ format: 'direct', url }, life.signal)
  const fail = vi.fn()
  const close = attach(el, fail, vi.fn())
  try {
    await vi.waitFor(() => expect(el.getAttribute('src')).toMatch(/^blob:/))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(fail).not.toHaveBeenCalled()
  } finally { life.abort(); close(); vi.doUnmock('./mp4') }
})

it('waits for buffered WebKit HLS data, and cancels stale starts on pause or replacement', async () => {
  const r = createMediaRuntime(() => ({ format: 'hls', url }), { webKit: true })
  r.register(backend('a', () => () => {}))
  const el = document.createElement('video')
  el.muted = true
  let ready = 1
  Object.defineProperty(el, 'readyState', { get: () => ready })
  const play = vi.spyOn(el, 'play').mockResolvedValue(undefined)
  const s = r.host.open(request, el, {})
  await tick()
  const pending = s.command({ type: 'play' })
  expect(play).not.toHaveBeenCalled()
  el.dispatchEvent(new Event('canplay'))
  expect(play).not.toHaveBeenCalled()
  await s.command({ type: 'pause' })
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  const second = s.command({ type: 'play' })
  const next = r.host.open(request, el, {})
  await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  await tick()
  const third = next.command({ type: 'play' })
  ready = 3
  el.dispatchEvent(new Event('canplay'))
  await third
  expect(play).toHaveBeenCalledTimes(1)
  r.host.dispose()
})

it('nudges only a stationary buffered WebKit start and never a pause, normal playback or new source', async () => {
  vi.useFakeTimers()
  const r = createMediaRuntime(() => ({ format: 'hls', url }), { webKit: true })
  r.register(backend('a', () => () => {}))
  const el = document.createElement('video')
  let pos = 0.123
  const move = vi.fn((t: number) => { pos = t })
  Object.defineProperties(el, {
    currentTime: { get: () => pos, set: move },
    paused: { value: false }, readyState: { value: 4 }, playbackRate: { value: 1 },
    buffered: { value: { length: 1, start: () => 0.023, end: () => 10 } },
  })
  r.host.open(request, el, {})
  await Promise.resolve()
  el.dispatchEvent(new Event('playing'))
  pos += 0.2
  vi.advanceTimersByTime(1000)
  el.dispatchEvent(new Event('playing'))
  el.dispatchEvent(new Event('pause'))
  vi.advanceTimersByTime(1000)
  expect(move).not.toHaveBeenCalled()
  pos = 0.123
  el.dispatchEvent(new Event('playing'))
  vi.advanceTimersByTime(1000)
  expect(move).toHaveBeenCalledWith(0.133)
  el.dispatchEvent(new Event('playing'))
  vi.advanceTimersByTime(1000)
  r.host.open(request, el, {})
  await Promise.resolve()
  el.dispatchEvent(new Event('playing'))
  r.host.dispose()
  vi.advanceTimersByTime(1000)
  expect(move).toHaveBeenCalledTimes(1)
})

it('holds Android playback through unsolicited focus gain, then lets the user resume', async () => {
  const r = createMediaRuntime(() => ({ format: 'file', url }), { requireExplicitResume: true })
  r.register(backend('a', () => () => {}))
  r.observeWindow()
  const el = document.createElement('video')
  let paused = true
  Object.defineProperties(el, {
    paused: { get: () => paused },
    readyState: { value: 4 },
    seekable: { value: { length: 1, start: () => 0, end: () => 12 } },
  })
  vi.spyOn(el, 'pause').mockImplementation(() => { paused = true })
  const start = () => {
    paused = false
    el.dispatchEvent(new Event('play'))
    el.dispatchEvent(new Event('playing'))
  }
  vi.spyOn(el, 'play').mockImplementation(async () => start())
  const s = r.host.open(request, el, {})
  await tick()
  start()
  expect(s.state().phase).toBe('playing')
  el.pause()
  el.dispatchEvent(new Event('pause'))
  el.dispatchEvent(new Event('pointerdown'))
  el.currentTime = 3
  el.dispatchEvent(new Event('seeked'))
  el.currentTime = 3.23
  start()
  expect(el.currentTime).toBe(3)
  expect(paused).toBe(true)
  expect(s.state().phase).toBe('paused')
  await s.command({ type: 'play' })
  expect(paused).toBe(false)
  window.dispatchEvent(new Event('forsion:media-interruption'))
  start()
  expect(paused).toBe(true)
  r.host.dispose()
})

it('limits Android native control touches to the paused player that received them', async () => {
  const r = createMediaRuntime(() => ({ format: 'file', url }), { requireExplicitResume: true })
  r.register(backend('a', () => () => {}))
  const a = document.createElement('video')
  const b = document.createElement('video')
  const pauseA = vi.spyOn(a, 'pause')
  const pauseB = vi.spyOn(b, 'pause')
  document.body.append(a, b)
  try {
    r.host.open(request, a, {})
    r.host.open(request, b, {})
    await tick()
    a.dispatchEvent(new Event('pause'))
    b.dispatchEvent(new Event('pause'))
    const touch = new Event('pointerover', { bubbles: true })
    Object.defineProperties(touch, { isTrusted: { value: true }, pointerType: { value: 'touch' } })
    b.dispatchEvent(touch)
    a.dispatchEvent(new Event('play'))
    b.dispatchEvent(new Event('play'))
    expect(pauseA).toHaveBeenCalledTimes(1)
    expect(pauseB).not.toHaveBeenCalled()
    b.dispatchEvent(new Event('pause'))
    b.dispatchEvent(new Event('play'))
    expect(pauseB).toHaveBeenCalledTimes(1)
  } finally {
    r.host.dispose()
    a.remove()
    b.remove()
  }
})

it.each(['pause', 'interrupt', 'continue'])('respects %s while renewing a playing WebKit stream', async mode => {
  const source: MediaInput = { url, format: 'hls', version: 'v1', renew: async () => ({ ...source, expiresAt: undefined }) }
  const r = createMediaRuntime(() => source, { webKit: true })
  r.observeWindow()
  const errors: Parameters<Attach>[1][] = []
  r.register(backend('a', (_, fail) => { errors.push(fail); return () => {} }))
  const el = document.createElement('video')
  Object.defineProperties(el, { paused: { value: false }, readyState: { value: 3 } })
  const play = vi.spyOn(el, 'play').mockResolvedValue(undefined)
  const session = r.host.open(request, el, {})
  await tick()
  source.expiresAt = 1
  errors[0]('denied', 403)
  if (mode === 'pause') await session.command({ type: 'pause' })
  await tick()
  expect(errors).toHaveLength(2)
  if (mode === 'interrupt') window.dispatchEvent(new Event('forsion:media-interruption'))
  el.dispatchEvent(new Event('loadedmetadata'))
  expect(play).toHaveBeenCalledTimes(mode === 'continue' ? 1 : 0)
  r.host.dispose()
})
