import { describe, expect, it, vi } from 'vitest'
import { createCloudHttp } from '../../../../web/src/amadeus/cloudHttp'
import { createDesktopCloudTransport } from './desktopCloudTransport'

const reply = (accountGeneration = 'host.1', json: unknown = {}) => ({ status: 200, headers: {}, json, accountGeneration })
function setup() {
  const ctrl = new AbortController()
  const changed = vi.fn()
  const invoke = vi.fn(async (_channel: string, ..._args: unknown[]): Promise<unknown> => reply())
  let push: (payload: unknown) => void = () => {}
  const off = vi.fn()
  const transport = createDesktopCloudTransport({
    cloudInvoke: invoke,
    onCloudVaultEvent: (cb) => { push = cb; return off },
  }, ctrl.signal, changed)
  return { ctrl, changed, invoke, off, transport, push: (payload: unknown) => push(payload) }
}

describe('desktop online relay', () => {
  it('gets a generation before any write, then pins fetch and multipart upload without reading the token', async () => {
    const { transport, invoke } = setup()
    const getToken = vi.fn(() => { throw new Error('Unexpected renderer token access') })
    const request = vi.fn()
    const http = createCloudHttp({ apiBase: '', clientId: 'test', transport, getToken, request, onUnauthorized: vi.fn() })
    await expect(http.put('/amadeus/vaults/v/file', { content: 'draft' })).rejects.toThrow('generation_required')
    expect(invoke).not.toHaveBeenCalled()
    await http.get('/amadeus/libraries')
    await http.del('/amadeus/vaults/v/file', { path: 'a.md' })
    const form = new FormData()
    form.append('path', 'image.png')
    form.append('file', new Blob([Uint8Array.of(7, 8)], { type: 'image/png' }), 'image.png')
    const progress = vi.fn()
    await http.postForm('/amadeus/vaults/v/binary', form, progress)
    expect(invoke.mock.calls).toEqual([
      ['cloudvault:fetch', 'GET', '/amadeus/libraries', { client: 'test', accountGeneration: undefined, query: undefined, json: undefined }],
      ['cloudvault:fetch', 'DELETE', '/amadeus/vaults/v/file', { client: 'test', accountGeneration: 'host.1', query: { path: 'a.md' }, json: undefined }],
      ['cloudvault:upload', '/amadeus/vaults/v/binary', [
        { name: 'path', bytes: new TextEncoder().encode('image.png') },
        { name: 'file', filename: 'image.png', type: 'image/png', bytes: Uint8Array.of(7, 8) },
      ], { client: 'test', accountGeneration: 'host.1' }],
    ])
    expect(getToken).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(progress).not.toHaveBeenCalled()
  })

  it('rejects a late response after A → B → A and never repins or sends another write', async () => {
    const { transport, invoke, changed } = setup()
    await transport.fetch('GET', '/amadeus/libraries', { clientId: 'test' })
    invoke.mockResolvedValueOnce(reply('host.3', ['new account data']))
    await expect(transport.fetch('GET', '/amadeus/libraries', { clientId: 'test' })).rejects.toMatchObject({ status: 409, body: { code: 'ACCOUNT_CHANGED' } })
    await expect(transport.upload('/amadeus/vaults/v/binary', [], 'test')).rejects.toMatchObject({ status: 409 })
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('gets an asset grant through the pinned channel', async () => {
    const { transport, invoke } = setup()
    await transport.fetch('GET', '/amadeus/libraries', { clientId: 'test' })
    const url = 'https://example.invalid/api/amadeus/vaults/v/asset?at=fixture'
    invoke.mockResolvedValueOnce({ ok: true, accountGeneration: 'host.1', url, expiresAt: 10000 })
    await expect(transport.assetUrl('v', 'file.png')).resolves.toMatchObject({ url })
    expect(invoke).toHaveBeenLastCalledWith('cloudvault:asset-url', 'v', 'file.png', { accountGeneration: 'host.1' })
  })

  it('subscribes before the open reply, filters another subscription, and removes the listener on close', async () => {
    const { transport, invoke, push, off } = setup()
    await transport.fetch('GET', '/amadeus/libraries', { clientId: 'test' })
    invoke.mockImplementationOnce(async () => {
      push({ subscriptionId: 'other', event: { type: 'change', data: 'wrong' } })
      push({ subscriptionId: 'mine', event: { type: 'change', data: { path: 'a.md' } } })
      return { ok: true, subscriptionId: 'mine', accountGeneration: 'host.1', state: 'open' }
    })
    const stream = transport.events('v')
    const change = vi.fn()
    stream.addEventListener('change', (e) => change(JSON.parse(e.data)))
    await vi.waitFor(() => expect(change).toHaveBeenCalledWith({ path: 'a.md' }))
    stream.close()
    push({ subscriptionId: 'mine', event: { type: 'change', data: 'late' } })
    expect(change).toHaveBeenCalledTimes(1)
    expect(off).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenLastCalledWith('cloudvault:events:close', 'mine')
  })

  it('closes a stream whose id arrives after the window has released it', async () => {
    const { transport, invoke, off } = setup()
    await transport.fetch('GET', '/amadeus/libraries', { clientId: 'test' })
    invoke.mockResolvedValueOnce({ ok: true, subscriptionId: 'late', accountGeneration: 'host.1', state: 'open' })
    transport.events('v').close()
    expect(off).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('cloudvault:events:close', 'late'))
  })
})
