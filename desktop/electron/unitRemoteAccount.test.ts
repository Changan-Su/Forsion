import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { getEventListeners } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBasicUnit } from '../../unit/host'
import { accessRefusal, createRemoteAccount, validateRemoteAccount, RemoteAccountUnavailable } from '../../unit/remoteAccount'

type Reply = { status: number; body?: unknown; delayMs?: number }
const identities: Record<string, Reply> = {
  'tok-alice': { status: 200, body: { userId: 'a1b2c3d4-0000-4000-8000-000000000001', username: 'alice', role: 'USER', tenantId: 'personal:a', workspaceId: 'personal:a', secret: 'DROP_ME' } },
  'tok-bob': { status: 200, body: { userId: 'b1b2c3d4-0000-4000-8000-000000000002', username: 'bob', role: 'USER' } },
  'tok-upper': { status: 200, body: { userId: 'Alice', username: 'Alice', role: 'USER' } },
  'tok-scoped': { status: 200, body: { userId: 'admin-1', username: 'admin', role: 'ADMIN_SCOPED' } },
  'tok-down': { status: 502 },
  'tok-garbled': { status: 200, body: { username: 'no-id' } },
  'tok-slow': { status: 200, delayMs: 400, body: { userId: 'slow-1', username: 'slow', role: 'USER' } },
  'tok-stopped': { status: 403, body: { code: 'ACCESS_STOPPED', detail: 'Access stopped' } },
  'tok-refused': { status: 403, body: { detail: 'Forbidden' } },
}
/** Signed in only when the Unit presents this device secret (an account service that checks it). */
const ROTATED = { token: 'tok-rotated', secret: 'secret-2', body: { userId: 'rotated-1', username: 'rotated', role: 'USER' } }

let accountServer: http.Server, accountOrigin = ''
const accountCalls: Array<{ token: string; purpose: string | null; unitId?: string; unitSecret?: string }> = []
let engineServer: http.Server, engineUrl = ''
const engineCalls: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = []

const listen = (server: http.Server) => new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

beforeAll(async () => {
  accountServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x')
    const token = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''))?.[1] || ''
    const unitId = req.headers['x-unit-id'] as string | undefined, unitSecret = req.headers['x-unit-secret'] as string | undefined
    accountCalls.push({ token, purpose: url.searchParams.get('purpose'), ...(unitId ? { unitId } : {}), ...(unitSecret ? { unitSecret } : {}) })
    const rotated: Reply | undefined = token === ROTATED.token ? (unitSecret === ROTATED.secret ? { status: 200, body: ROTATED.body } : { status: 401, body: {} }) : undefined
    const reply = url.pathname === '/api/auth/unit-identity' ? rotated || identities[token] || { status: 401, body: { detail: 'invalid' } } : { status: 404 }
    setTimeout(() => {
      res.writeHead(reply.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply.body ?? {}))
    }, reply.delayMs ?? 0)
  })
  accountOrigin = await listen(accountServer)
  engineServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      engineCalls.push({ method: req.method || '', url: req.url || '', headers: req.headers, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ user: req.headers['x-forsion-user'] ?? null }))
    })
  })
  engineUrl = await listen(engineServer)
})
afterAll(async () => {
  await new Promise((done) => accountServer.close(done))
  await new Promise((done) => engineServer.close(done))
})

describe('remote account authority', () => {
  it('accepts only an origin it can reach safely', () => {
    expect(validateRemoteAccount({ origin: 'https://api.example.com' })).toEqual({ origin: 'https://api.example.com' })
    expect(validateRemoteAccount({ origin: 'http://127.0.0.1:3001', loginVia: 'https://www.example.com/web/' }).loginVia).toBe('https://www.example.com/web/')
    for (const origin of ['http://api.example.com', 'https://api.example.com/api', 'https://u:p@api.example.com', 'https://api.example.com/?x=1', 'ftp://api.example.com', 42]) {
      expect(() => validateRemoteAccount({ origin })).toThrow()
    }
    expect(() => validateRemoteAccount({ origin: 'https://api.example.com', loginVia: 'http://www.example.com/web/' })).toThrow()
  })

  it('maps explicit refusals to signed out, every other failure to unavailable, and caches only verified identities', async () => {
    let clock = 1_000
    const account = createRemoteAccount({ origin: accountOrigin, cacheMs: 30_000, timeoutMs: 200, now: () => clock })
    accountCalls.length = 0
    const alice = await account.resolve('tok-alice')
    expect(alice).toEqual({ userId: 'a1b2c3d4-0000-4000-8000-000000000001', username: 'alice', role: 'USER', tenantId: 'personal:a', workspaceId: 'personal:a' })
    await account.resolve('tok-alice')
    expect(accountCalls).toHaveLength(1)
    // The purpose is part of the question, so it is part of the cache key.
    await account.resolve('tok-alice', { purpose: 'administration' })
    expect(accountCalls.at(-1)).toEqual({ token: 'tok-alice', purpose: 'administration' })
    clock += 30_001
    await account.resolve('tok-alice')
    expect(accountCalls.filter((c) => c.token === 'tok-alice')).toHaveLength(3)

    expect(await account.resolve('tok-nobody')).toBeNull()
    expect(await account.resolve('tok-nobody')).toBeNull()
    expect(accountCalls.filter((c) => c.token === 'tok-nobody')).toHaveLength(2)
    await expect(account.resolve('tok-down')).rejects.toBeInstanceOf(RemoteAccountUnavailable)
    await expect(account.resolve('tok-garbled')).rejects.toBeInstanceOf(RemoteAccountUnavailable)
    await expect(account.resolve('tok-slow')).rejects.toBeInstanceOf(RemoteAccountUnavailable)
    // Not a bearer value at all: refused without asking the server.
    const before = accountCalls.length
    expect(await account.resolve('two words')).toBeNull()
    expect(accountCalls).toHaveLength(before)
    // A caller that goes away stops waiting; the identity returned is a copy.
    const gone = new AbortController()
    const waiting = createRemoteAccount({ origin: accountOrigin, timeoutMs: 2000 }).resolve('tok-slow', { signal: gone.signal })
    gone.abort(new Error('closed'))
    await expect(waiting).rejects.toThrow('closed')
    // A re-check before a write asks again instead of trusting the cache.
    const aliceCalls = () => accountCalls.filter((c) => c.token === 'tok-alice' && !c.purpose).length
    const asked = aliceCalls()
    await account.resolve('tok-alice')
    expect(aliceCalls()).toBe(asked)
    await account.resolve('tok-alice', { fresh: true })
    expect(aliceCalls()).toBe(asked + 1)
    // A long-lived caller signal keeps no listener once a lookup settles.
    const live = new AbortController()
    for (const token of ['tok-bob', 'tok-nobody', 'tok-down']) await account.resolve(token, { signal: live.signal, fresh: true }).catch(() => null)
    expect(getEventListeners(live.signal, 'abort')).toHaveLength(0)
    const copy = (await account.resolve('tok-alice'))!
    copy.userId = 'changed'
    expect((await account.resolve('tok-alice'))!.userId).toBe('a1b2c3d4-0000-4000-8000-000000000001')
    // Without a device credential the lookup carries no Unit headers.
    expect(accountCalls.some((c) => c.unitId || c.unitSecret)).toBe(false)
  })

  it('tells an account stopped on this Unit from a signed-out one, beside resolve() and per question', async () => {
    const account = createRemoteAccount({ origin: accountOrigin, cacheMs: 30_000 })
    expect(await account.resolve('tok-stopped')).toBeNull()
    expect(accessRefusal(account, 'tok-stopped')).toBe('ACCESS_STOPPED')
    // The administration question is asked and answered separately.
    expect(accessRefusal(account, 'tok-stopped', 'administration')).toBeNull()
    expect(await account.resolve('tok-stopped', { purpose: 'administration' })).toBeNull()
    expect(accessRefusal(account, 'tok-stopped', 'administration')).toBe('ACCESS_STOPPED')
    // Any other 401 / 403 stays plain "signed out".
    expect(await account.resolve('tok-refused')).toBeNull()
    expect(accessRefusal(account, 'tok-refused')).toBeNull()
    expect(await account.resolve('tok-nobody')).toBeNull()
    expect(accessRefusal(account, 'tok-nobody')).toBeNull()
    // Only this authority reports refusals; plugin authorities and other instances never do.
    expect(accessRefusal({ resolve: async () => null }, 'tok-stopped')).toBeNull()
    expect(accessRefusal(createRemoteAccount({ origin: accountOrigin }), 'tok-stopped')).toBeNull()
    // Access given back: the next answer replaces the refusal.
    const saved = identities['tok-stopped']
    identities['tok-stopped'] = { status: 200, body: { userId: 'back-1', username: 'back', role: 'USER' } }
    try {
      expect(await account.resolve('tok-stopped')).toMatchObject({ userId: 'back-1' })
      expect(accessRefusal(account, 'tok-stopped')).toBeNull()
    } finally { identities['tok-stopped'] = saved }
  })

  it('sends the device credential with each lookup and, after a 401, retries once only with a rotated one', async () => {
    let current = { unitId: 'unit-1', unitSecret: 'secret-1' }
    const reads: boolean[] = []
    const account = createRemoteAccount({ origin: accountOrigin, cacheMs: 0, deviceCredential: async (options) => {
      reads.push(options?.reload === true)
      return current
    } })
    accountCalls.length = 0
    expect(await account.resolve('tok-bob')).toMatchObject({ username: 'bob' })
    expect(accountCalls).toEqual([{ token: 'tok-bob', purpose: null, unitId: 'unit-1', unitSecret: 'secret-1' }])
    // Unchanged after the 401: no second request.
    expect(await account.resolve('tok-rotated')).toBeNull()
    expect(accountCalls.filter((c) => c.token === 'tok-rotated')).toHaveLength(1)
    expect(reads.at(-1)).toBe(true)
    // Rotated by the host in the meantime: asked again once with the new credential.
    const rotate = async (options?: { reload?: boolean }) => { if (options?.reload) current = { unitId: 'unit-1', unitSecret: ROTATED.secret }; return current }
    current = { unitId: 'unit-1', unitSecret: 'secret-1' }
    const rotating = createRemoteAccount({ origin: accountOrigin, cacheMs: 0, deviceCredential: rotate })
    accountCalls.length = 0
    expect(await rotating.resolve('tok-rotated')).toMatchObject({ userId: 'rotated-1' })
    expect(accountCalls.map((c) => c.unitSecret)).toEqual(['secret-1', ROTATED.secret])
    // A credential reader that fails is the same as none.
    const broken = createRemoteAccount({ origin: accountOrigin, deviceCredential: async () => { throw new Error('unreadable') } })
    accountCalls.length = 0
    expect(await broken.resolve('tok-bob')).toMatchObject({ username: 'bob' })
    expect(accountCalls[0].unitSecret).toBeUndefined()
  })
})

describe('public Unit with a remote account and a visitor engine', () => {
  async function fixture(options: { visitorEngine?: boolean; legacyRuntime?: boolean } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'unit-visitor-engine-'))
    await mkdir(join(root, 'web'), { recursive: true })
    await writeFile(join(root, 'web/index.html'), '<html><head></head><body></body></html>')
    const engine = join(root, 'engine')
    await mkdir(engine)
    await writeFile(join(engine, 'manifest.json'), JSON.stringify({ id: 'visitor-engine', version: '1.0.0', apiVersion: 1, runtime: { apiVersion: 1, main: 'runtime.mjs' } }))
    await writeFile(join(engine, 'runtime.mjs'), `export function createRuntime(context) {
      if (context.multiAccount !== true) throw new Error('expected a multi-account runtime')
      return { engine: { endpoint: () => ({ url: ${JSON.stringify(engineUrl)}, token: 'engine-secret'${options.legacyRuntime ? '' : ', multiAccount: true'} }), status: () => ({}) }, close: async () => {} }
    }`)
    const handle = await startBasicUnit({ instanceId: 'public-visitors', name: 'Public', version: '3.0.0', dataDir: join(root, 'data'), port: 0,
      basePath: '/web/', plugins: [engine], webDist: join(root, 'web'),
      remoteAccount: { origin: accountOrigin, loginVia: 'https://www.example.com/web/' },
      ...(options.visitorEngine === false ? {} : { visitorEngine: { plugin: 'visitor-engine' } }) })
    return { root, handle, base: `http://127.0.0.1:${handle.port}/web` }
  }

  it('turns each visitor login into the engine account and never forwards what the visitor claims', async () => {
    const { root, handle, base } = await fixture()
    try {
      engineCalls.length = 0
      const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers })
      const alice = await get('/engine/agent/sessions?limit=5', { Authorization: 'Bearer tok-alice', 'X-Forsion-User': 'b1b2c3d4-0000-4000-8000-000000000002', 'X-Forsion-Remote': 'lan' })
      expect(alice.status).toBe(200)
      expect(await alice.json()).toEqual({ user: 'a1b2c3d4-0000-4000-8000-000000000001' })
      const seen = engineCalls.at(-1)!
      expect(seen.url).toBe('/agent/sessions?limit=5')
      expect(seen.headers.authorization).toBe('Bearer engine-secret')
      expect(seen.headers['x-forsion-remote']).toBeUndefined()
      expect(seen.headers['x-forsion-remote-mark']).toBeUndefined()
      expect(JSON.stringify(seen.headers)).not.toContain('tok-alice')

      const bob = await fetch(base + '/engine/agent/sessions', { method: 'POST', headers: { Authorization: 'Bearer tok-bob', 'Content-Type': 'application/json' }, body: '{"title":"x"}' })
      expect(await bob.json()).toEqual({ user: 'b1b2c3d4-0000-4000-8000-000000000002' })
      expect(engineCalls.at(-1)).toMatchObject({ method: 'POST', body: '{"title":"x"}' })

      const calls = engineCalls.length
      expect((await get('/engine/agent/sessions')).status).toBe(401)
      expect((await get('/engine/agent/sessions', { 'X-Forsion-User': 'a1b2c3d4-0000-4000-8000-000000000001' })).status).toBe(401)
      expect((await get('/engine/agent/sessions', { Authorization: 'Bearer tok-nobody' })).status).toBe(401)
      expect((await get('/engine/agent/sessions', { Authorization: 'Bearer tok-upper' })).status).toBe(403)
      expect((await get('/engine/agent/sessions', { Authorization: 'Bearer tok-scoped' })).status).toBe(403)
      expect((await get('/engine/agent/sessions', { Authorization: 'Bearer tok-down' })).status).toBe(503)
      expect((await get('/engine/agent%2fsessions', { Authorization: 'Bearer tok-alice' })).status).toBe(400)
      expect(engineCalls.length).toBe(calls)

      const meta = await get('/unit/meta').then((r) => r.json())
      expect(meta).toMatchObject({ projection: 'public', visitorEngine: true, account: { apiBase: '/api', loginPath: '/auth', loginVia: 'https://www.example.com/web/' } })
      expect(await get('/unit/account', { Authorization: 'Bearer tok-alice' }).then((r) => r.json())).toMatchObject({ userId: 'a1b2c3d4-0000-4000-8000-000000000001' })
      expect((await get('/unit/account', { Authorization: 'Bearer tok-down' })).status).toBe(503)
      // Visitor storage is per identity: one visitor never reads another's preferences.
      await fetch(base + '/unit/config', { method: 'PUT', headers: { Authorization: 'Bearer tok-alice' }, body: JSON.stringify({ theme: 'dark' }) })
      const bobConfig = await get('/unit/config', { Authorization: 'Bearer tok-bob' }).then((r) => r.json())
      expect(JSON.stringify(bobConfig)).not.toContain('dark')
      // The rest of the host surface stays unpublished.
      for (const path of ['/vault/rpc', '/unit/hostfile?path=/etc/passwd', '/unit/pair/poll']) expect((await get(path, { Authorization: 'Bearer tok-alice' })).status).toBe(403)
      // Removing the visitor engine would leave a unit.json the next start refuses.
      await expect(handle.uninstall('visitor-engine')).rejects.toThrow('visitor engine')
    } finally { await handle.close(); await rm(root, { recursive: true, force: true }) }
  })

  it('answers an account stopped on this Unit with ACCESS_STOPPED on the engine and account endpoints; other refusals stay 401', async () => {
    const { root, handle, base } = await fixture()
    try {
      engineCalls.length = 0
      for (const path of ['/engine/agent/sessions', '/unit/account', '/unit/config', '/unit/plugin-data/visitor-engine']) {
        const stopped = await fetch(base + path, { headers: { Authorization: 'Bearer tok-stopped' } })
        expect(stopped.status).toBe(403)
        expect(await stopped.json()).toMatchObject({ code: 'ACCESS_STOPPED', detail: expect.any(String), error: expect.any(String) })
        expect((await fetch(base + path, { headers: { Authorization: 'Bearer tok-refused' } })).status).toBe(401)
        expect((await fetch(base + path, { headers: { Authorization: 'Bearer tok-nobody' } })).status).toBe(401)
      }
      expect(engineCalls).toHaveLength(0)
    } finally { await handle.close(); await rm(root, { recursive: true, force: true }) }
  })

  it('keeps visitors out of an engine that did not confirm multi-account mode', async () => {
    const { root, handle, base } = await fixture({ legacyRuntime: true })
    try {
      engineCalls.length = 0
      const r = await fetch(base + '/engine/agent/sessions', { headers: { Authorization: 'Bearer tok-alice' } })
      expect(r.status).toBe(503)
      expect(engineCalls).toHaveLength(0)
    } finally { await handle.close(); await rm(root, { recursive: true, force: true }) }
  })

  it('keeps /engine closed on a public Unit without a visitor engine, and refuses the combination on a local Unit', async () => {
    const { root, handle, base } = await fixture({ visitorEngine: false })
    try {
      engineCalls.length = 0
      expect((await fetch(base + '/engine/agent/sessions', { headers: { Authorization: 'Bearer tok-alice' } })).status).toBe(403)
      expect(engineCalls).toHaveLength(0)
      expect((await fetch(base + '/unit/meta').then((r) => r.json())).visitorEngine).toBeUndefined()
    } finally { await handle.close(); await rm(root, { recursive: true, force: true }) }
    const local = await mkdtemp(join(tmpdir(), 'unit-visitor-local-'))
    try {
      await mkdir(join(local, 'web'))
      await writeFile(join(local, 'web/index.html'), '<html></html>')
      await expect(startBasicUnit({ instanceId: 'local-visitors', name: 'Local', version: '3.0.0', dataDir: join(local, 'data'), port: 0, basePath: '/',
        plugins: [], webDist: join(local, 'web'), workspace: { mode: 'local' }, remoteAccount: { origin: accountOrigin } })).rejects.toThrow('require a public Unit')
      await expect(startBasicUnit({ instanceId: 'no-engine', name: 'Public', version: '3.0.0', dataDir: join(local, 'data2'), port: 0, basePath: '/web/',
        plugins: [], webDist: join(local, 'web'), remoteAccount: { origin: accountOrigin }, visitorEngine: { plugin: 'missing' } })).rejects.toThrow('visitorEngine.plugin')
    } finally { await rm(local, { recursive: true, force: true }) }
  })

  it('publishes handoff targets only on the web entry that lists them, and only exact https origins', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unit-handoff-targets-'))
    try {
      await mkdir(join(root, 'web'))
      await writeFile(join(root, 'web/index.html'), '<html><head></head><body></body></html>')
      for (const id of ['site', 'other']) {
        await mkdir(join(root, id))
        await writeFile(join(root, id, 'manifest.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, main: 'main.js' }))
        await writeFile(join(root, id, 'main.js'), 'ctx.registerView({id:"v"})')
      }
      const start = (handoffTargets: unknown) => startBasicUnit({ instanceId: 'entries', name: 'Entries', version: '3.0.0', dataDir: join(root, 'data'), port: 0,
        basePath: '/admin/', plugins: [join(root, 'site'), join(root, 'other')], webDist: join(root, 'web'), remoteAccount: { origin: accountOrigin },
        webEntries: [{ basePath: '/web/', plugins: ['site'], handoffTargets: handoffTargets as string[] }, { basePath: '/other/', plugins: ['other'] }] })
      for (const bad of [['https://*.example.com/web/'], ['https://www.example.com'], ['https://www.example.com/web'], ['http://www.example.com/web/'], ['https://www.example.com/web/?x=1'], 'https://www.example.com/web/']) {
        await expect(start(bad)).rejects.toThrow('handoff targets')
      }
      const handle = await start(['https://www.example.com/web/'])
      try {
        const base = `http://127.0.0.1:${handle.port}`
        expect((await fetch(base + '/web/unit/meta').then((r) => r.json())).account).toEqual({ apiBase: '/api', loginPath: '/auth', handoffTargets: ['https://www.example.com/web/'] })
        expect((await fetch(base + '/other/unit/meta').then((r) => r.json())).account.handoffTargets).toBeUndefined()
      } finally { await handle.close() }
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
