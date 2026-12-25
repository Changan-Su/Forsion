import { afterEach, expect, it, vi } from 'vitest'
import { createCloudHttp, trackCloudDownload } from '../../../../web/src/amadeus/cloudHttp'
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const http = (signal?: AbortSignal) => createCloudHttp({ apiBase: 'https://test/api', getToken: () => 'token', clientId: 'test', onUnauthorized: vi.fn(), signal })
function stalled() {
  let signal: AbortSignal
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    signal = init.signal
    return { status: 200, ok: true, text: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) }
  }))
  return () => signal!
}
it('times out after headers while reading a stalled body', async () => {
  vi.useFakeTimers(); const signal = stalled()
  const result = expect(http().get('/file')).rejects.toMatchObject({ status: 0 })
  await vi.advanceTimersByTimeAsync(30_000); await result; expect(signal().aborted).toBe(true)
})
it('propagates session cancellation after headers', async () => {
  const signal = stalled(), scope = new AbortController()
  const result = expect(http(scope.signal).get('/file')).rejects.toMatchObject({ body: { code: 'ACCOUNT_CHANGED' } })
  await Promise.resolve(); scope.abort(); await result; expect(signal().aborted).toBe(true)
})
it('body failures reject, but valid empty responses succeed', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, ok: true, text: async () => { throw Error('body disconnected') } })))
  await expect(http().put('/file', {})).rejects.toMatchObject({ status: 0 })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
  await expect(http().del('/file')).resolves.toBeUndefined()
})
it('cancels a successful event stream probe without waiting for the stream to end', async () => {
  const cancel = vi.fn()
  const request = vi.fn(async () => new Response(new ReadableStream({ cancel })))
  vi.stubGlobal('fetch', request)
  await expect(http().checkEventStream('/events')).resolves.toBeUndefined()
  expect(request).toHaveBeenCalledWith('https://test/api/events', expect.objectContaining({
    headers: expect.objectContaining({ Accept: 'text/event-stream' }),
  }))
  expect(cancel).toHaveBeenCalledOnce()
})

it('reports bytes from a streaming file and uses an unknown total for encoded responses', async () => {
  for (const encoding of ['identity', 'gzip']) {
    const bytes = new TextEncoder().encode('{"note": "ready"}')
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 5))
        controller.enqueue(bytes.slice(5))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
      headers: { 'Content-Length': String(bytes.length), 'Content-Encoding': encoding },
    })))
    const progress = vi.fn()
    await expect(http().get('/file', undefined, { onProgress: progress })).resolves.toEqual({ note: 'ready' })
    const total = encoding === 'identity' ? bytes.length : null
    expect(progress.mock.calls).toEqual([[0, total], [5, total], [bytes.length, total]])
  }
})

it('takes the total from the file list when another origin hides the encoding, and drops it once it is exceeded', async () => {
  const chunks = [new Uint8Array(4), new Uint8Array(6)]
  const run = async (knownSize?: number) => {
    const response = new Response(new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close() } }), { headers: { 'Content-Length': '10' } })
    Object.defineProperty(response, 'type', { value: 'cors' })
    const progress = vi.fn()
    expect((await trackCloudDownload(response, new AbortController().signal, progress, knownSize).arrayBuffer()).byteLength).toBe(10)
    return progress.mock.calls
  }
  expect(await run()).toEqual([[0, null], [4, null], [10, null]])
  expect(await run(10)).toEqual([[0, 10], [4, 10], [10, 10]])
  expect(await run(5)).toEqual([[0, 5], [4, 5], [10, null]])
})

it('cancels an individual view read after headers without invalidating the account', async () => {
  const view = new AbortController()
  const account = new AbortController()
  const cancel = vi.fn()
  const makeProgress = vi.fn()
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
    .mockResolvedValueOnce(new Response('{}')))
  const client = http(account.signal)
  const result = expect(client.get('/file', undefined, { signal: view.signal, onProgress: makeProgress })).rejects.toMatchObject({ name: 'AbortError' })
  await vi.waitFor(() => expect(makeProgress).toHaveBeenCalledWith(0, null))
  view.abort()
  await result
  expect(cancel).toHaveBeenCalledOnce()
  await expect(client.get('/file')).resolves.toEqual({})
})
