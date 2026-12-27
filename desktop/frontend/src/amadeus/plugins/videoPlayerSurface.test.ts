// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountHostReact } from '@lcl/components'
import { setMediaHost, type MediaState } from '@lcl/engine/media'
import { captureVideoFrame, mountPluginVideoPlayer } from './videoPlayerSurface'
import type { PluginVideoPlayerHandle } from './types'
import type { VideoFailure } from '../../../../shared/pluginSites'

vi.mock('../../media/MediaControls', () => ({ MediaControls: () => null }))

const noFrame = { code: 'player_no_frame' }
const failed = { code: 'player_capture_failed' }
const jpeg = () => new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' })
const draw = vi.fn()
const pixels = vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }))
const encode = vi.fn((done: BlobCallback) => done(jpeg()))
const frame = (video = document.createElement('video'), width = 640, height = 360) => {
  Object.defineProperties(video, {
    videoWidth: { value: width }, videoHeight: { value: height },
    currentTime: { value: 3.25, writable: true }, readyState: { value: 2, writable: true },
    seeking: { value: false, writable: true },
  })
  return video
}
const capture = (video: HTMLVideoElement, maxWidth?: number) =>
  captureVideoFrame(video, { maxWidth }, new AbortController().signal)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw, getImageData: pixels } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(encode)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  [3840, 2160, undefined, 1280, 720],
  [3840, 2160, 9999, 1920, 1080],
  [640, 360, 0, 160, 90],
  [1000, 3000, 1920, 640, 1920],
  [100, 50, 160, 100, 50],
])('scales %i x %i with maxWidth %s', async (w, h, limit, width, height) => {
  const video = frame(undefined, w, h)
  expect(await capture(video, limit)).toEqual({ bytes: new Uint8Array([255, 216, 255]), mime: 'image/jpeg', width, height, position: 3.25 })
  expect(draw).toHaveBeenCalledWith(video, 0, 0, width, height)
  expect(encode).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.85)
})

it('rejects a canvas left transparent by drawImage but accepts a black frame', async () => {
  pixels.mockReturnValueOnce({ data: new Uint8ClampedArray(8) })
  await expect(capture(frame())).rejects.toMatchObject(noFrame)
  expect(encode).not.toHaveBeenCalled()
  pixels.mockReturnValueOnce({ data: new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]) })
  await expect(capture(frame())).resolves.toMatchObject({ mime: 'image/jpeg' })
  expect(pixels).toHaveBeenCalledWith(0, 0, 640, 360)
})

it('needs decoded video and rejects tainted or unencodable frames', async () => {
  const video = frame()
  Object.assign(video, { readyState: 1 })
  await expect(capture(video)).rejects.toMatchObject(noFrame)
  await expect(capture(frame(undefined, 0, 0))).rejects.toMatchObject(noFrame)
  expect(draw).not.toHaveBeenCalled()
  pixels.mockImplementationOnce(() => { throw new DOMException('Tainted canvas', 'SecurityError') })
  await expect(capture(frame())).rejects.toMatchObject(failed)
  for (const blob of [null, new Blob([], { type: 'image/jpeg' })]) {
    encode.mockImplementationOnce(done => done(blob))
    await expect(capture(frame())).rejects.toMatchObject(failed)
  }
})

it('waits for the seek and takes the time with the pixels, before encoding', async () => {
  vi.useFakeTimers()
  const video = frame()
  Object.assign(video, { seeking: true, readyState: 1, currentTime: 8 })
  let finish!: BlobCallback
  encode.mockImplementationOnce(done => { finish = done })
  const shot = capture(video)
  expect(draw).not.toHaveBeenCalled()
  Object.assign(video, { seeking: false, readyState: 2, currentTime: 8.125 })
  video.dispatchEvent(new Event('seeked'))
  await Promise.resolve()
  expect(draw).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  video.currentTime = 9
  finish(jpeg())
  await expect(shot).resolves.toMatchObject({ position: 8.125 })
})

it.each(['timeout', 'error', 'abort', 'invalidated after seeked'])('cleans up the seek on %s', async (reason) => {
  vi.useFakeTimers()
  const video = frame(), life = new AbortController()
  Object.assign(video, { seeking: true })
  const off = vi.spyOn(video, 'removeEventListener')
  const offAbort = vi.spyOn(life.signal, 'removeEventListener')
  const shot = captureVideoFrame(video, undefined, life.signal)
  if (reason === 'timeout') vi.advanceTimersByTime(3000)
  else if (reason === 'error') video.dispatchEvent(new Event('error'))
  else {
    if (reason === 'invalidated after seeked') {
      Object.assign(video, { seeking: false })
      video.dispatchEvent(new Event('seeked'))
    }
    life.abort()
  }
  await expect(shot).rejects.toMatchObject(noFrame)
  for (const name of ['seeked', 'error', 'emptied']) expect(off).toHaveBeenCalledWith(name, expect.any(Function))
  expect(offAbort).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(vi.getTimerCount()).toBe(0)
  expect(draw).not.toHaveBeenCalled()
})

async function mount(mode?: 'missing' | 'throws') {
  const box = document.createElement('div')
  let player!: PluginVideoPlayerHandle
  const source = { found: 'clip' }
  const watchers = new Map<string, (failure: VideoFailure) => void>()
  const owners = new Map<object, () => void>()
  const sessions: Array<{
    video: HTMLVideoElement; resource: string; close(): void; off(): void
    fail(): void
  }> = []
  const uninstall = setMediaHost(mode === 'missing' ? null : {
    probe: () => ['play'], dispose() {},
    releaseOwner(owner) { owners.get(owner)?.(); owners.delete(owner) },
    open({ ref }, el, owner) {
      if (mode === 'throws') throw new Error('Unavailable')
      const n = sessions.length + 1
      const video = frame(el as HTMLVideoElement, 640 * n, 360 * n)
      Object.defineProperty(video, 'duration', { value: 30 })
      video.setAttribute('src', ref.resourceId.split(' ')[1])
      const state = (): MediaState => ({ phase: 'playing', positionMs: 3250, durationMs: 30_000, rangesMs: [] })
      let report: ((s: MediaState) => void) | undefined
      const close = vi.fn(), off = vi.fn(() => { report = undefined })
      owners.set(owner, close)
      sessions.push({ video, resource: ref.resourceId, close, off, fail: () => report?.({ ...state(), phase: 'failed', error: 'decode' }) })
      return { state, command: async () => {}, close, subscribe(cb) { report = cb; cb(state()); return off } }
    },
  })
  const allowed = vi.fn(async (_handle: string) => true)
  const failure = vi.fn(async () => ({ reason: 'network', status: 503 }))
  const onError = vi.fn(), onDispose = vi.fn()
  const sources: string[] = [], closed: string[] = []
  await act(async () => {
    player = mountPluginVideoPlayer(box, { source, onError }, {
      alive: () => true, onDispose,
      watch(handle, cb) { watchers.set(handle, cb); return () => { watchers.delete(handle) } },
      async call(op, arg) {
        if (op === 'canCaptureVideo') return allowed(String(arg))
        if (op === 'videoFailure') return failure()
        if (op === 'closeVideo') closed.push(String(arg))
        if (op === 'openVideo') {
          const found = (arg as typeof source).found
          const handle = 'h' + sources.push(found)
          return { ok: true, value: { handle, kind: 'file', src: `forsion-media://${handle}/${found}` } }
        }
        return null
      },
    })
  })
  return {
    player, source, box, sessions, sources, closed, allowed, failure, watchers, onError, onDispose,
    async close() { await act(async () => player.dispose()); uninstall() },
  }
}

it.each(['change', 'retry', 'dispose', 'replace', 'error'])('drops a pending JPEG on %s', async (action) => {
  const m = await mount()
  try {
    const first = m.sessions[0]
    expect(first.video.crossOrigin).toBe('anonymous')
    await expect(m.player.capture!()).resolves.toMatchObject({ width: 640 })
    expect(m.failure).not.toHaveBeenCalled()
    let finish!: BlobCallback
    encode.mockImplementationOnce(done => { finish = done })
    const shot = m.player.capture!()
    await act(async () => {
      if (action === 'dispose') m.player.dispose()
      else if (action === 'replace') mountHostReact(m.box, null).dispose()
      else if (action === 'error') first.fail()
      else m.player.update({ source: action === 'retry' ? m.source : { found: 'next' } })
      finish(jpeg())
      await expect(shot).rejects.toMatchObject(noFrame)
      await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
    })
    expect(m.closed).toEqual(['h1'])
    expect(first.close).toHaveBeenCalledOnce()
    expect(first.off).toHaveBeenCalledOnce()
    expect(m.watchers.has('h1')).toBe(false)
    if (action === 'change' || action === 'retry') {
      const next = action === 'change' ? 'next' : 'clip'
      expect(m.sources).toEqual(['clip', next])
      expect(m.sessions[1].resource).toBe(`file forsion-media://h2/${next}`)
      await expect(m.player.capture!()).resolves.toMatchObject({ width: 1280 })
      expect(draw.mock.lastCall?.[0]).toBe(m.sessions[1].video)
      expect(m.allowed).toHaveBeenLastCalledWith('h2')
    } else {
      await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
      if (action === 'error') {
        expect(m.onError).toHaveBeenCalledExactlyOnceWith({ reason: 'unsupported', position: 3.25 })
        await act(async () => m.player.update({ source: { found: 'replacement' } }))
        expect(m.sessions[1].resource).toBe('file forsion-media://h2/replacement')
        await expect(m.player.capture!()).resolves.toMatchObject({ width: 1280 })
        expect(draw.mock.lastCall?.[0]).toBe(m.sessions[1].video)
      } else expect(m.onDispose).toHaveBeenCalledOnce()
    }
  } finally { await m.close() }
  expect(m.closed).toEqual(m.sessions.map((_, i) => 'h' + (i + 1)))
  for (const s of m.sessions) expect(s.close).toHaveBeenCalledOnce()
})

it.each(['change', 'dispose'])('suppresses an old failure during %s', async action => {
  const m = await mount()
  try {
    await act(async () => {
      m.sessions[0].fail()
      if (action === 'dispose') m.player.dispose()
      else m.player.update({ source: { found: 'next' } })
    })
    expect(m.onError).not.toHaveBeenCalled()
    expect(m.closed).toEqual(['h1'])
  } finally { await m.close() }
})

it.each(['not-allowed', 'network'] as const)('clears buffered video on %s and can retry at the saved position', async reason => {
  const m = await mount()
  try {
    const { video, close } = m.sessions[0]
    await expect(m.player.capture!()).resolves.toMatchObject({ width: 640 })
    await act(async () => {
      m.watchers.get('h1')!({ reason, hosts: ['video.test'] })
      expect(video.hasAttribute('src')).toBe(false)
      expect(m.box.querySelector('video')).toBeNull()
      expect(close).toHaveBeenCalledOnce()
    })
    expect(m.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason, position: 3.25 }))
    await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
    await act(async () => m.player.update({ source: m.source, startAt: m.onError.mock.calls[0][0].position }))
    const next = m.sessions[1]
    expect(next.resource).toBe('file forsion-media://h2/clip')
    next.video.currentTime = 0
    next.video.dispatchEvent(new Event('loadedmetadata'))
    await expect(m.player.capture!()).resolves.toMatchObject({ position: 3.25, width: 1280 })
    expect(m.closed).toEqual(['h1'])
    expect(next.close).not.toHaveBeenCalled()
  } finally { await m.close() }
  expect(m.closed).toEqual(['h1', 'h2'])
})

it.each([true, false])('checks for withdrawal before delivering an encoding result (success: %s)', async success => {
  const m = await mount()
  try {
    let finish!: BlobCallback
    encode.mockImplementationOnce(done => { finish = done })
    const shot = m.player.capture!()
    expect(m.allowed).not.toHaveBeenCalled()
    m.allowed.mockResolvedValueOnce(false)
    finish(success ? jpeg() : null)
    await expect(shot).rejects.toMatchObject(noFrame)
    expect(m.allowed).toHaveBeenCalledExactlyOnceWith('h1')
    m.allowed.mockRejectedValueOnce(new Error('Offline'))
    await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
    encode.mockImplementationOnce(done => done(null))
    await expect(m.player.capture!()).rejects.toMatchObject(failed)
  } finally { await m.close() }
})

it.each(['missing', 'throws'] as const)('closes the read handle when the media host is %s', async mode => {
  const m = await mount(mode)
  try {
    expect(m.closed).toEqual(['h1'])
    expect(m.onError).toHaveBeenCalledOnce()
    expect(m.watchers.size).toBe(0)
    expect(m.box.querySelector('video')).toBeNull()
  } finally { await m.close() }
  expect(m.closed).toEqual(['h1'])
})
