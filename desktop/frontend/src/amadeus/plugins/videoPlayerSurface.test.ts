// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountHostReact } from '@lcl/components'
import { setMediaHost, type MediaState } from '@lcl/engine/media'
import { captureVideoFrame, mountPluginVideoPlayer } from './videoPlayerSurface'
import type { PluginVideoPlayerHandle } from './types'

vi.mock('../../media/MediaControls', () => ({ MediaControls: () => null }))

const noFrame = { code: 'player_no_frame' }
const failed = { code: 'player_capture_failed' }
const jpeg = () => new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' })
const draw = vi.fn()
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as never)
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

it('needs decoded video and rejects tainted or unencodable frames', async () => {
  const video = frame()
  Object.assign(video, { readyState: 1 })
  await expect(capture(video)).rejects.toMatchObject(noFrame)
  await expect(capture(frame(undefined, 0, 0))).rejects.toMatchObject(noFrame)
  expect(draw).not.toHaveBeenCalled()
  encode.mockImplementationOnce(() => { throw new DOMException('Tainted canvas', 'SecurityError') })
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

async function mount() {
  const box = document.createElement('div')
  let player!: PluginVideoPlayerHandle, changed!: () => void, report!: (s: MediaState) => void
  const source = { found: 'clip' }
  const state = (): MediaState => ({ phase: 'paused', positionMs: 0, durationMs: null, rangesMs: [] })
  const cors: Array<string | null> = []
  const uninstall = setMediaHost({
    probe: () => ['play'], releaseOwner() {}, dispose() {},
    open(_request, el) {
      cors.push(el.crossOrigin)
      frame(el as HTMLVideoElement)
      return { state, command: async () => {}, close() {}, subscribe(cb) { report = cb; cb(state()); return () => {} } }
    },
  })
  const failure = vi.fn<() => Promise<unknown>>(async () => null)
  const onError = vi.fn()
  await act(async () => {
    player = mountPluginVideoPlayer(box, { source, onError }, {
      alive: () => true,
      watch(cb) { changed = cb; return () => {} },
      async call(op) {
        if (op === 'videoFailure') return failure()
        if (op === 'openVideo') return { ok: true, value: { handle: 'read', kind: 'file', src: 'forsion-media://test/clip' } }
        return null
      },
    })
  })
  return {
    player, source, box, cors, failure, onError, changed: () => changed(),
    fail: () => report({ ...state(), phase: 'failed', error: 'decode' }),
    async close() { await act(async () => player.dispose()); uninstall() },
  }
}

it.each(['change', 'retry', 'dispose', 'replace', 'error'])('drops a pending JPEG on %s', async (action) => {
  const m = await mount()
  try {
    expect(m.cors).toEqual(['anonymous'])
    let finish!: BlobCallback
    encode.mockImplementationOnce(done => { finish = done })
    const shot = m.player.capture!()
    await act(async () => {
      if (action === 'dispose') m.player.dispose()
      else if (action === 'replace') mountHostReact(m.box, null).dispose()
      else if (action === 'error') m.fail()
      else m.player.update({ source: action === 'retry' ? m.source : { found: 'next' } })
      finish(jpeg())
      await expect(shot).rejects.toMatchObject(noFrame)
      await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
    })
    if (action === 'change' || action === 'retry') await expect(m.player.capture!()).resolves.toMatchObject({ width: 640 })
    else await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
  } finally { await m.close() }
})

it('keeps unrelated permissions independent and refuses buffered pixels on revocation', async () => {
  const m = await mount()
  try {
    await act(async () => m.changed())
    await expect(m.player.capture!()).resolves.toMatchObject({ width: 640 })
    m.failure.mockRejectedValueOnce(new Error('Offline'))
    await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
    const shot = m.player.capture!()
    m.failure.mockResolvedValue({ reason: 'not-allowed', hosts: ['video.test'] })
    await expect(shot).rejects.toMatchObject(noFrame)
    await act(async () => m.changed())
    expect(m.onError).toHaveBeenCalledWith(expect.objectContaining({ reason: 'not-allowed' }))
    m.failure.mockResolvedValue(null)
    await expect(m.player.capture!()).rejects.toMatchObject(noFrame)
  } finally { await m.close() }
})
