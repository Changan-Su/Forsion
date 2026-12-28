// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { mediaCapabilities, mediaForOwner, setMediaHost, type MediaRequest } from '@lcl/engine/media'
import { createMediaRuntime, type Driver } from './runtime'
import { streamInput, streamRequest, hlsDriver } from './browser'

const request: MediaRequest = { ref: { source: 'file', resourceId: 'sample' } }
const runtime = () => createMediaRuntime(ref => ({ format: 'file', url: ref.resourceId }))
const driver = (id: string, cleanup = vi.fn()): Driver => ({
  id, apiMajor: 1, probe: () => ['play', 'seek'],
  prepare: () => el => { el.dataset.backend = id; return cleanup },
})
afterEach(() => { setMediaHost(null) })

it('requires a host, drains old drivers and replaces a driver without changing the caller', async () => {
  expect(mediaCapabilities(request)).toEqual([])
  expect(mediaForOwner({})).toBeNull()
  const r = runtime()
  const reset = setMediaHost(r.host)
  const old = mediaForOwner({})!
  const el = document.createElement('video')
  const cleanup = vi.fn()
  const withdraw = r.register(driver('first', cleanup))
  expect(() => r.register(driver('first'))).toThrow()
  expect(mediaCapabilities({ ...request, require: ['live'] })).toEqual([])
  const a = old.open(request, el)
  await Promise.resolve()
  expect(el.dataset.backend).toBe('first')
  withdraw()
  expect(cleanup).not.toHaveBeenCalled()
  r.register(driver('second'))
  const b = mediaForOwner({})!.open(request, el)
  await Promise.resolve()
  expect(cleanup).toHaveBeenCalledTimes(1)
  old.release()
  a.close()
  expect(el.dataset.backend).toBe('second')
  el.dispatchEvent(new Event('loadedmetadata'))
  expect(b.state().phase).toBe('ready')
  await expect(a.command({ type: 'play' })).rejects.toThrow()
  const replacement = runtime()
  setMediaHost(replacement.host)
  reset()
  expect(b.state().phase).toBe('closed')
  expect(mediaForOwner({})).not.toBeNull()
})

it('cancels a pending driver before a stale attachment can take ownership', async () => {
  const r = runtime()
  const el = document.createElement('video')
  const stale = vi.fn(() => vi.fn())
  let finish!: () => void
  const withdraw = r.register({ ...driver('slow'), prepare: () => new Promise(resolve => { finish = () => resolve(stale) }) })
  const first = r.host.open(request, el, {})
  withdraw()
  r.register(driver('current'))
  const active = r.host.open(request, el, {})
  finish()
  await Promise.resolve()
  expect(stale).not.toHaveBeenCalled()
  expect(el.dataset.backend).toBe('current')
  expect(first.state().phase).toBe('closed')
  expect(active.state().phase).not.toBe('closed')
  r.host.dispose()
})

it('falls back once at initialization and rejects unsupported commands', async () => {
  const r = runtime()
  r.register({ ...driver('broken'), prepare: () => { throw Error('failed') } })
  r.register(driver('fallback'))
  const el = document.createElement('video')
  const a = r.host.open(request, el, {})
  await Promise.resolve()
  expect(el.dataset.backend).toBe('fallback')
  await expect(a.command({ type: 'rate', value: 1.5 })).rejects.toThrow()
  await expect(a.command({ type: 'seek', atMs: NaN })).rejects.toThrow()
  expect(r.host.open({ ...request, require: ['live'] }, el, {}).state().error).toBe('unsupported')
  r.host.dispose()
})

it('pauses the previous audible session and releases only the requested owner', async () => {
  const r = runtime()
  r.register(driver('test'))
  const el = document.createElement('video')
  const second = document.createElement('audio')
  const pause = vi.spyOn(el, 'pause')
  const owner = {}
  const a = r.host.open(request, el, owner)
  const b = r.host.open(request, second, {})
  await Promise.resolve()
  el.dispatchEvent(new Event('playing'))
  second.dispatchEvent(new Event('playing'))
  expect(pause).toHaveBeenCalledTimes(1)
  r.host.releaseOwner(owner)
  expect(a.state().phase).toBe('closed')
  expect(b.state().phase).toBe('playing')
  r.host.dispose()
})

it('isolates remote streaming from file playback and enforces loader policy on every request', () => {
  const base = 'https://media.example.com'
  expect(streamInput(base + '/live.M3U8?quality=low')?.format).toBe('hls')
  expect(streamInput(base + '/clip.mp4')?.format).toBe('direct')
  for (const raw of ['file:///a.mp4', 'http://example.org/v.mp4', 'https://localhost/live.m3u8', base + '/page', base + ':9000/x.mp4']) {
    expect(streamInput(raw)).toBeNull()
  }
  expect(hlsDriver.probe({ format: 'file', url: 'example.m3u8' })).toEqual([])
  const req = streamRequest(base, base + '/seg.ts', { headers: { Range: 'bytes=1-2' } })
  expect(req.credentials).toBe('omit')
  expect(req.redirect).toBe('error')
  expect(req.headers.get('Range')).toBe('bytes=1-2')
  expect(() => streamRequest(base, 'https://other.example.com/seg.ts', {})).toThrow()
})

it('preserves the latest binding when a close listener reopens the same element', async () => {
  const r = runtime()
  const cleanup = vi.fn()
  r.register(driver('test', cleanup))
  const el = document.createElement('video')
  const first = r.host.open(request, el, {})
  const owner = {}
  first.subscribe(state => {
    if (state.phase === 'closed') r.host.open(request, el, owner)
  })
  await Promise.resolve()
  const overtaken = r.host.open(request, el, {})
  await Promise.resolve()
  expect(overtaken.state().phase).toBe('closed')
  r.host.releaseOwner(owner)
  expect(cleanup).toHaveBeenCalledTimes(2)
  r.host.dispose()
  expect(cleanup).toHaveBeenCalledTimes(2)
})

it('ignores Android poster errors but retains actual media failures', async () => {
  const r = runtime()
  r.register(driver('test'))
  const el = document.createElement('video')
  const session = r.host.open(request, el, {})
  await Promise.resolve()
  el.dispatchEvent(new Event('error'))
  expect(session.state().error).toBeUndefined()
  Object.defineProperty(el, 'error', { value: { code: 3 } })
  el.dispatchEvent(new Event('error'))
  expect(session.state().error).toBe('decode')
  session.close()
})
