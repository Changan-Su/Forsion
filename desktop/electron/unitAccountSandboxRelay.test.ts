/**
 * Hosted public Unit: the relay through which the visitor engine asks for an account's remote sandbox
 * (unit/accountSandboxRelay.ts + host.ts). The engine never holds the device credential, a visitor's sign-in or the
 * proof made from it; only the fixed calls get through; a server that does not answer is reported as exactly that.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountSandboxSettings, createAccountSandboxRelay, type AccountSandboxRelay } from '../../unit/accountSandboxRelay'
import { startBasicUnit } from '../../unit/host'

const SECRET = 'DEVICE-SECRET-never-leaves-the-unit-0123456789'
const calls: Array<{ path: string; headers: http.IncomingHttpHeaders; body: any }> = []
const answers: Record<string, { status: number; body: unknown; delayMs?: number }> = {}
let server: http.Server, origin = '', relay: AccountSandboxRelay
let clock = 0
const logs: string[] = []
beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const p of req) parts.push(p as Buffer)
    const path = req.url!.replace('/api/units/account-sandbox/', '')
    calls.push({ path, headers: req.headers, body: JSON.parse(Buffer.concat(parts).toString() || '{}') })
    const a = path === 'attest' && !answers.attest ? { status: 200, body: { enrolled: true, proof: `proof-of-${req.headers.authorization}`, expiresAt: Math.floor(Date.now() / 1000) + 86_400 } } : answers[path] ?? { status: 200, body: { ok: true } }
    if ('delayMs' in a && a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs))
    res.writeHead(a.status, { 'Content-Type': 'application/json' }); res.end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body))
  })
  origin = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(async () => { await relay?.close(); server.closeAllConnections(); server.close() })
beforeEach(async () => {
  await relay?.close()
  calls.length = 0; logs.length = 0; clock = 0; for (const k of Object.keys(answers)) delete answers[k]
  relay = await createAccountSandboxRelay({ origin, credential: async () => ({ unitId: 'unit-1', unitSecret: SECRET }), log: (m) => logs.push(m), now: () => Date.now() + clock, timeoutMs: 300 })
})
const ask = async (path: string, body: unknown = { user: 'alice' }, token = relay.token, method = 'POST') => {
  const r = await fetch(`${relay.url}/${path}`, { method, headers: { Authorization: `Bearer ${token}` }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json() as any }
}

describe('account sandbox relay', () => {
  it('adds the device credential, and the proof only where it is needed', async () => {
    answers.attest = { status: 200, body: { enrolled: true, proof: 'proof-a', expiresAt: Math.floor(Date.now() / 1000) + 3600 }, delayMs: 80 }
    relay.seen('alice', 'sign-in-of-alice')
    expect((await ask('open')).body).toEqual({ ok: true }) // waits for the exchange that is under way
    await ask('extend', { user: 'alice', seq: 1, proof: 'made up by the engine' })
    await ask('manifest', { user: 'bob', proof: 'made up by the engine' })
    expect(calls.map((c) => [c.path, c.body.proof, c.headers['x-unit-secret'], c.headers.authorization])).toEqual([
      ['attest', undefined, SECRET, 'Bearer sign-in-of-alice'], ['open', 'proof-a', SECRET, undefined], ['extend', undefined, SECRET, undefined], ['manifest', undefined, SECRET, undefined]])
  })

  it('asks about a visitor once an hour, about one without a sandbox every few minutes, and again after an error', async () => {
    const attests = () => calls.filter((c) => c.path === 'attest').length
    const settled = async (n: number) => { await vi.waitFor(() => expect(attests()).toBe(n)); await ask('open') }
    relay.seen('alice', 'a'); await settled(1)
    relay.seen('alice', 'a'); clock = 59 * 60_000; relay.seen('alice', 'a'); await settled(1)
    clock = 61 * 60_000; relay.seen('alice', 'a'); await settled(2)
    answers.attest = { status: 200, body: { enrolled: false } }
    relay.seen('carl', 'c'); await vi.waitFor(() => expect(attests()).toBe(3)); await ask('open', { user: 'carl' })
    relay.seen('carl', 'c'); clock += 6 * 60_000; relay.seen('carl', 'c'); await vi.waitFor(() => expect(attests()).toBe(4))
    answers.attest = { status: 500, body: 'oops' }
    relay.seen('dora', 'd'); await vi.waitFor(() => expect(attests()).toBe(5)); await ask('open', { user: 'dora' })
    relay.seen('dora', 'd'); await vi.waitFor(() => expect(attests()).toBe(6))
  })

  it('only the engine gets through, and only to the fixed calls', async () => {
    expect((await ask('open', undefined, 'wrong')).status).toBe(401)
    expect((await ask('open', undefined, `${relay.token}x`)).status).toBe(401)
    for (const p of ['attest', '../../admin/account-sandbox', 'open?x=1', 'saves/not-an-id/commit', 'saves/11111111-1111-4111-8111-111111111111/other', '']) expect((await ask(p)).status, p).toBe(404)
    expect((await ask('status', undefined, relay.token, 'GET')).status).toBe(404)
    expect((await ask('status', { nobody: 1 })).status).toBe(400)
    expect(calls).toEqual([])
    expect((await ask('saves/11111111-1111-4111-8111-111111111111/commit')).status).toBe(200)
  })

  it('passes refusals on as they are; no answer, or one that is not JSON, is UNREACHABLE', async () => {
    answers.open = { status: 429, body: { code: 'SANDBOX_LIMIT', reason: 'daily' } }
    expect(await ask('open')).toEqual({ status: 429, body: { code: 'SANDBOX_LIMIT', reason: 'daily' } })
    answers.open = { status: 502, body: '<html>bad gateway</html>' }
    expect(await ask('open')).toMatchObject({ status: 502, body: { code: 'UNREACHABLE' } })
    answers.open = { status: 200, body: { ok: true }, delayMs: 1000 }
    expect(await ask('open')).toMatchObject({ status: 502, body: { code: 'UNREACHABLE' } })
    expect(logs.join('\n')).not.toContain(SECRET)
  })

  it('carries what closing needs in both directions: the time limit in, the clock and how the sandbox ended out', async () => {
    const until = '2026-01-01T00:02:00.123Z'
    await ask('close', { user: 'alice', seq: 3, revision: 7, until })
    expect(calls.at(-1)).toMatchObject({ path: 'close', body: { user: 'alice', seq: 3, revision: 7, until } })
    answers.extend = { status: 200, body: { ok: true, now: '2026-01-01T00:00:00.123Z', expiresAt: '2026-01-01T00:30:00.000Z' } }
    expect((await ask('extend', { user: 'alice', seq: 3, purpose: 'save' })).body.now).toBe('2026-01-01T00:00:00.123Z')
    answers.extend = { status: 410, body: { code: 'SANDBOX_GONE', detail: 'gone', ended: 'closed' } }
    expect(await ask('extend', { user: 'alice', seq: 3, purpose: 'save' })).toEqual({ status: 410, body: { code: 'SANDBOX_GONE', detail: 'gone', ended: 'closed' } })
  })

  it('carries which engine opens a sandbox, and which one holds it, untouched', async () => {
    const opening = { user: 'alice', engine: '11111111-1111-4111-8111-111111111111', startedAt: 1_700_000_000_000, attempt: 3 }
    await ask('open', opening)
    expect(calls.at(-1)).toMatchObject({ path: 'open', body: opening })
    const stale = { code: 'STALE', detail: 'another engine holds it', engine: '22222222-2222-4222-8222-222222222222' }
    answers.open = { status: 409, body: stale }
    expect(await ask('open', opening)).toEqual({ status: 409, body: stale })
    answers.status = { status: 200, body: { enrolled: true, sandbox: null, seq: 4 } }
    expect((await ask('status')).body).toEqual({ enrolled: true, sandbox: null, seq: 4 })
  })

  it('takes no settings', () => {
    expect(accountSandboxSettings({})).toBe(true)
    for (const bad of [null, true, [], { idleMinutes: 3 }]) expect(() => accountSandboxSettings(bad)).toThrow()
  })
})

describe('the Unit', () => {
  const start = async (visitorEngine: object) => {
    const root = await mkdtemp(join(tmpdir(), 'unit-sandbox-'))
    await mkdir(join(root, 'web')); await mkdir(join(root, 'engine')); await mkdir(join(root, 'data/cloud'), { recursive: true })
    await writeFile(join(root, 'web/index.html'), '<html><head></head><body></body></html>')
    await writeFile(join(root, 'data/cloud/device.json'), JSON.stringify({ unitId: 'unit-1', unitSecret: SECRET, gen: 0 }))
    await writeFile(join(root, 'engine/manifest.json'), JSON.stringify({ id: 'visitor-engine', version: '1.0.0', apiVersion: 1, runtime: { apiVersion: 1, main: 'runtime.mjs' } }))
    await writeFile(join(root, 'engine/runtime.mjs'), `import { writeFileSync } from 'node:fs'
      export function createRuntime(context) { writeFileSync(context.dataDir + '/context.json', JSON.stringify(context)); return { engine: { endpoint: () => ({ url: 'http://127.0.0.1:1', token: 't', multiAccount: true }), status: () => ({}) }, close: async () => {} } }`)
    const handle = await startBasicUnit({ instanceId: 'u', name: 'U', version: '3.0.0', dataDir: join(root, 'data'), port: 0, basePath: '/web/', plugins: [join(root, 'engine')], webDist: join(root, 'web'), remoteAccount: { origin }, visitorEngine: { plugin: 'visitor-engine', ...visitorEngine } as any })
    return { handle, context: await readFile(join(root, 'data/plugins/visitor-engine/context.json'), 'utf8') }
  }
  it('gives the engine a relay only when it is configured, and never the device credential', async () => {
    const off = await start({ deviceCredential: 'cloud/device.json' })
    expect(JSON.parse(off.context)).not.toHaveProperty('accountSandbox')
    await off.handle.close()
    const on = await start({ deviceCredential: 'cloud/device.json', accountSandbox: {} })
    const { accountSandbox } = JSON.parse(on.context)
    expect(accountSandbox.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(on.context).not.toContain(SECRET)
    await on.handle.close()
    await expect(fetch(accountSandbox.url)).rejects.toThrow() // gone with the Unit
  })
  it('refuses to start without a device credential', async () => { await expect(start({ accountSandbox: {} })).rejects.toThrow(/deviceCredential/) })
})
