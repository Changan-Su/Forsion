/** /unit/notes-link: only the account owner coming through the relay may ask or connect (real HTTP).
 *  Run: npx vitest run electron/unitNotesLinkWeb.test.ts */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startUnitWeb, type UnitWebDeps } from './unitWeb'
import { PRODUCT } from './product'
import { signProxyCaller, type ProxyCaller, type ProxyOperator } from './unitCaller'
import type { NotesLink, NotesLinkResult } from '../../unit/notesLink'

const PATH = '/unit/notes-link', LAN_TOKEN = 'paired-device-token'
const PHONE: ProxyCaller = { unit: '0f8e8c1e-9b7a-4c55-9d3e-3a1b2c4d5e6f', kind: 'phone', name: 'Phone', platform: 'android', registeredAt: null }
const operator = (role: ProxyOperator['role']): ProxyOperator => ({ uid: 'someone', role, name: 'Someone' })
const open: Array<{ close(): unknown }> = []
afterEach(async () => { for (const h of open.splice(0)) await h.close() })

async function boot(o: { delegated?: boolean; locked?: boolean; absent?: boolean; result?: NotesLinkResult } = {}) {
  const dist = await mkdtemp(join(tmpdir(), 'unit-notes-web-'))
  await writeFile(join(dist, 'index.html'), '<!doctype html><html><head></head><body></body></html>')
  const calls: string[] = []
  const link: NotesLink = {
    status: async (details) => { calls.push(details ? 'details' : 'status'); return { state: 'disconnected', localFiles: 3 } },
    connect: async () => { calls.push('connect'); return o.result ?? { ok: true, status: { state: 'connected', merging: true } } },
  }
  const deps = {
    getEngine: () => null, confirmPair: async () => false,
    pairedDevices: { list: () => [{ id: 'd', name: 'd', tokenHash: createHash('sha256').update(LAN_TOKEN).digest('hex'), createdAt: 0 }], add: async () => {} },
    readPlugins: async () => [], readSpaces: async () => [], readConfig: async () => ({}), writeConfig: async () => ({}), readProviders: async () => [],
    readHostFile: async () => null, readHostDir: async () => null, readHostStat: async () => null,
    meta: { instanceId: 'i', name: 'Unit', version: '9.9.9' }, projection: { mode: 'local', basePath: '/web/', product: PRODUCT },
    webDistDir: () => dist, vault: () => ({ call: async () => null, onEvent: () => () => {}, assetAbs: async () => null, absPath: () => '/nonexistent', root: () => null }), log: () => {},
    ...(o.absent ? {} : { notesLink: () => link }),
    ...(o.delegated ? { delegatedAdmin: () => true } : {}), ...(o.locked ? { remoteLock: () => true } : {}),
  } as unknown as UnitWebDeps
  const h = await startUnitWeb(deps, { port: 0, bindHost: '127.0.0.1' })
  open.push(h)
  let n = 0
  const send = async (method: string, headers: Record<string, string>, body?: string, path = PATH) => {
    const r = await fetch(`http://127.0.0.1:${h.port}${path}`, { method, headers, body, redirect: 'manual' })
    const text = await r.text()
    let json: any = null; try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: r.status, json }
  }
  const signed = (method: string, who: { caller?: ProxyCaller; operator?: ProxyOperator }, target = PATH) =>
    signProxyCaller(h.proxyCallerKey, { dispatchId: `d${++n}`, method, target, caller: who.caller ?? null, operator: who.operator ?? null })
  const relay = (method: string, who?: { caller?: ProxyCaller; operator?: ProxyOperator }, extra: Record<string, string> = {}, path = PATH) => send(method, {
    'x-unit-internal': h.internalSecret, ...(who ? { 'x-unit-caller': signed(method, who, path) } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), ...extra,
  }, method === 'POST' ? '{"action":"connect"}' : undefined, path)
  return { calls, send, relay, signed, p2p: { 'x-unit-p2p': h.p2pSecret } }
}

describe('/unit/notes-link', () => {
  it('answers the owner on the relay, with or without a device assertion', async () => {
    const u = await boot()
    expect((await u.relay('GET')).json).toEqual({ link: { state: 'disconnected', localFiles: 3 } })
    expect((await u.relay('GET', undefined, {}, `${PATH}?details=1`)).status).toBe(200)
    expect((await u.relay('POST', { caller: PHONE })).json).toEqual({ link: { state: 'connected', merging: true } })
    expect(u.calls).toEqual(['status', 'details', 'connect'])
  })
  it('refuses everyone else, reading included', async () => {
    const u = await boot({ delegated: true }), off = await boot()
    for (const method of ['GET', 'POST']) {
      const body = method === 'POST' ? '{"action":"connect"}' : undefined, json = { 'content-type': 'application/json' }
      expect((await u.send(method, json, body)).status, `${method} no credentials`).toBe(401)
      expect((await u.send(method, { ...json, Authorization: `Bearer ${LAN_TOKEN}` }, body)).status, `${method} LAN`).toBe(403)
      expect((await u.send(method, { ...json, ...u.p2p }, body)).status, `${method} P2P`).toBe(403)
      expect((await u.relay(method, undefined, { 'x-unit-caller': 'forged' })).status, `${method} bad assertion`).toBe(403)
      expect((await u.relay(method, undefined, { 'x-unit-caller': u.signed(method === 'GET' ? 'POST' : 'GET', { caller: PHONE }) })).status, `${method} assertion for another method`).toBe(403)
      for (const role of ['admin', 'member'] as ProxyOperator['role'][]) for (const unit of [u, off])
        expect((await unit.relay(method, { operator: operator(role) })).status, `${method} ${role}`).toBe(403)
    }
    expect([...u.calls, ...off.calls]).toEqual([])
  })
  it('writes nothing while locked', async () => {
    const u = await boot({ locked: true })
    expect((await u.relay('POST')).status).toBe(423)
    expect(u.calls).toEqual([])
  })
  it('takes only the JSON body it documents', async () => {
    const u = await boot()
    expect((await u.relay('POST', undefined, { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await u.relay('PUT')).status).not.toBe(200)
    expect(u.calls).toEqual([])
  })
  it('says why it could not connect', async () => {
    expect(await (await boot({ result: { ok: false, code: 'UNKNOWN_STATE' } })).relay('POST')).toMatchObject({ status: 409, json: { code: 'UNKNOWN_STATE' } })
    expect(await (await boot({ result: { ok: false, code: 'FAILED' } })).relay('POST')).toMatchObject({ status: 503, json: { code: 'FAILED' } })
  })
  it('does not exist on a host that has nothing to connect', async () => {
    const u = await boot({ absent: true })
    expect((await u.relay('GET')).status).toBe(404)
    expect((await u.relay('POST')).status).toBe(404)
  })
})
