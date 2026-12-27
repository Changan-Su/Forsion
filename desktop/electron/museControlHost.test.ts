import { describe, expect, it } from 'vitest'
import { createMuseControlHost } from './museControlHost'

const host = (status: number, json: unknown, seen: any[] = []) => createMuseControlHost(() => ({ url: 'http://e', token: 't', mark: 'm' }),
  (async (url: string, init: any) => { seen.push([url, init.method, init.body && JSON.parse(init.body), init.headers.Authorization + init.headers['x-forsion-host-mark']]); return new Response(JSON.stringify(json), { status }) }) as any)

describe('museControl host seam', () => {
  it('relays apply and release to the engine', async () => {
    const seen: any[] = []
    const h = host(200, { result: { ok: true, changed: true } }, seen)
    expect(await h.apply('ns', { v: 1 })).toEqual({ ok: true, changed: true })
    await h.release('ns', 4)
    expect(seen).toEqual([
      ['http://e/agent/special/muse/control', 'POST', { ownerNamespace: 'ns', envelope: { v: 1 } }, 'Bearer tm'],
      ['http://e/agent/special/muse/control', 'POST', { ownerNamespace: 'ns', envelope: { v: 1, revision: 4, managed: false } }, 'Bearer tm'],
    ])
  })
  it('names why it could not apply', async () => {
    expect(await host(200, { result: { ok: false, reason: 'account' } }).apply('ns', {})).toEqual({ ok: false, reason: 'account' })
    expect(await host(404, {}).apply('ns', {})).toEqual({ ok: false, reason: 'unsupported' })
    expect(await host(500, {}).apply('ns', {})).toEqual({ ok: false, reason: 'engine-not-ready' })
    expect(await createMuseControlHost(() => null).apply('ns', {})).toEqual({ ok: false, reason: 'engine-not-ready' })
  })
  it('reads the snapshot, or null', async () => {
    expect(await host(200, { control: { v: 1 } }).read()).toEqual({ v: 1 })
    expect(await host(404, {}).read()).toBeNull()
    expect(await createMuseControlHost(() => null).read()).toBeNull()
  })
})
