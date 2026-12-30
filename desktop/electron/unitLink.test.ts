import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUnitLinkClient, createUnitLinkHost, unitLinkAddress, unitLinkFile, type UnitLinkClient, type UnitLinkHost } from './unitLink'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
let dir: string, registryFile: string
let host: UnitLinkHost
const onChange = vi.fn(), onMessage = vi.fn()
const clients: UnitLinkClient[] = []
const make = (unitId = U1) => {
  const h = { onUp: vi.fn(), onDown: vi.fn(), onMessage: vi.fn() }
  const c = createUnitLinkClient({ registryFile, unitId, retryMs: 20, ...h })
  clients.push(c)
  c.start()
  return { c, h }
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'unit-link-'))
  registryFile = join(dir, 'local-units.json')
  onChange.mockClear(); onMessage.mockClear()
  host = createUnitLinkHost({ registryFile, address: unitLinkAddress(registryFile, tmpdir()), onChange, onMessage, log: () => {} })
})
afterEach(() => { for (const c of clients.splice(0)) c.dispose(); host.quitAll(); rmSync(dir, { recursive: true, force: true }) })

describe('unit link', () => {
  it('connects, reports state and passes messages both ways', async () => {
    expect(await host.listen()).toBe(true)
    if (process.platform !== 'win32') expect(statSync(unitLinkFile(registryFile)).mode & 0o777).toBe(0o600)
    const { c, h } = make()
    await vi.waitFor(() => expect(h.onUp).toHaveBeenCalledTimes(1))
    c.send({ t: 'state', visible: true, arriving: true, business: true, unread: 0 })
    await vi.waitFor(() => expect(host.peers().get(U1)).toMatchObject({ visible: true, arriving: true, business: true, unread: 0 }))
    c.send({ t: 'notify', id: 3, title: '甲', body: 'b\nc', sticky: false })
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith(U1, { t: 'notify', id: 3, title: '甲', body: 'b\nc', sticky: false }))
    host.send(U1, { t: 'clicked', id: 3 }); host.send(U1, { t: 'pull', to: 'default' })
    await vi.waitFor(() => expect(h.onMessage.mock.calls.map((x) => x[0])).toEqual([{ t: 'clicked', id: 3 }, { t: 'pull', to: 'default' }]))
  })

  it('tells a normal quit apart from a lost owner', async () => {
    await host.listen()
    const a = make(U1), b = make(U2)
    await vi.waitFor(() => expect(host.peers().size).toBe(2))
    host.quitAll()
    await vi.waitFor(() => { expect(a.h.onDown).toHaveBeenCalledWith(true); expect(b.h.onDown).toHaveBeenCalledWith(true) })
  })

  it('drops the peer when it goes away, and the client comes back to a new owner', async () => {
    await host.listen()
    const { c, h } = make()
    await vi.waitFor(() => expect(host.peers().size).toBe(1))
    c.dispose()
    await vi.waitFor(() => expect(host.peers().size).toBe(0))
    expect(h.onDown).toHaveBeenCalledWith(false)
    const again = make()
    await vi.waitFor(() => expect(host.peers().size).toBe(1))
    host.quitAll()
    await vi.waitFor(() => expect(again.h.onDown).toHaveBeenCalled())
    host = createUnitLinkHost({ registryFile, address: unitLinkAddress(registryFile, tmpdir()), onChange, onMessage, log: () => {} })
    await host.listen()
    await vi.waitFor(() => expect(again.h.onUp).toHaveBeenCalledTimes(2))
  })

  it('refuses a wrong token: never counts as connected on either side', async () => {
    await host.listen()
    const f = unitLinkFile(registryFile)
    const j = JSON.parse(readFileSync(f, 'utf8'))
    writeFileSync(f, JSON.stringify({ ...j, token: 'x'.repeat(j.token.length) }))
    const { h } = make()
    await new Promise((r) => setTimeout(r, 120))
    expect(h.onUp).not.toHaveBeenCalled()
    expect(h.onDown).not.toHaveBeenCalled()
    expect(host.peers().size).toBe(0)
  })

  it('cuts off a peer that sends garbage', async () => {
    await host.listen()
    const s = createConnection(unitLinkAddress(registryFile, tmpdir()))
    const closed = new Promise((r) => s.on('close', r))
    s.on('error', () => {})
    s.write('not json\n')
    await closed
  })
})
