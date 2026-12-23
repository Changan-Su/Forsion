import { memberData } from '../../unit/memberData'
import { assertMemberWorkspace } from '../../unit/config'
import { IPC } from '../shared/amadeus/ipc'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { memberSpaces } from '../../unit/memberSpaces'
import { startBasicUnit } from '../../unit/host'
import { createMemberResolver, RemoteAccountUnavailable } from '../../unit/remoteAccount'

it('checks the current device, account and operation on every request, without granting an owner identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unit-member-'))
  const seen: unknown[] = []
  const identity = { version: 1, unit: 'device', userId: 'alice', access: 'read', role: 'ADMIN', extra: true }
  let reply = identity, status = 200
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push([req.method, req.url, req.headers['x-unit-secret'], req.headers.authorization, JSON.parse(body)])
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = { instanceId: 'test', name: 'Test', version: '1.0.0', port: 0, basePath: '/web/',
    webDist: root, dataDir: join(root, 'data'), plugins: [], workspace: { mode: 'local' as const } }
  let device = { unitId: 'device', unitSecret: 'fixture' }
  const memberAuthority = { origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    unitId: 'device', credential: async () => device }
  const ticket = 'a'.repeat(64)
  try {
    await writeFile(join(root, 'index.html'), '<html></html>')
    await expect(startBasicUnit({ ...config, workspace: undefined }, { memberAuthority })).rejects.toThrow('local Unit')
    const legacy = await startBasicUnit(config)
    try { expect(legacy.resolveMember).toBeUndefined() } finally { await legacy.close() }
    const host = await startBasicUnit(config, { memberAuthority })
    const resolve = host.resolveMember!
    try {
      expect(await resolve('invalid', 'alice', 'read')).toBeNull()
      expect(await resolve(ticket, 'Alice', 'read')).toBeNull()
      expect(seen).toEqual([])
      expect(await resolve(ticket, 'alice', 'read')).toEqual({ userId: 'alice', access: 'read' })
      expect(seen).toEqual([['POST', '/api/units/device/member-identity', 'fixture', undefined, { ticket }]])
      const supplied: string[] = []
      const make = (userId: string, exp = Math.ceil(Date.now()/1000) + 120) =>
        'a.' + Buffer.from(JSON.stringify({ userId, unit: 'device', exp, scope: 'model-ticket', aud: 'forsion:model-ticket', memberSession: 's' })).toString('base64url') + '.b'
      const valid = make('alice')
      for (const modelTicket of ['broken', make('bob'), make('alice', 1)]) {
        reply = Object.assign({}, identity, { modelTicket, access: 'write' })
        await resolve(ticket, 'alice', 'write', undefined, value => supplied.push(value))
      }
      reply = Object.assign({}, identity, { modelTicket: valid, access: 'write' })
      expect(await resolve(ticket, 'alice', 'write', undefined, value => supplied.push(value))).toEqual({ userId: 'alice', access: 'write' })
      expect(await resolve(ticket, 'bob', 'write', undefined, value => supplied.push(value))).toBeNull()
      reply = Object.assign({}, identity, { modelTicket: 'read' })
      await resolve(ticket, 'alice', 'read', undefined, value => supplied.push(value))
      expect(supplied).toEqual([valid])
      reply = identity
      status = 401
      expect(await resolve(ticket, 'alice', 'read')).toBeNull()
      status = 403
      expect(await resolve(ticket, 'alice', 'read')).toBeNull()
      status = 503
      await expect(resolve(ticket, 'alice', 'read')).rejects.toBeInstanceOf(RemoteAccountUnavailable)
      status = 200
      expect(await resolve(ticket, 'alice', 'write')).toBeNull()
      for (const mismatch of [{ userId: 'bob' }, { unit: 'other' }, { version: 2 }, { access: 'write' }]) {
        reply = { ...identity, ...mismatch }
        expect(await resolve(ticket, 'alice', 'read')).toBeNull()
      }
      device = { unitId: 'other', unitSecret: 'other' }
      await expect(resolve(ticket, 'alice', 'read')).rejects.toBeInstanceOf(RemoteAccountUnavailable)
      expect(seen).toHaveLength(15)
    } finally { await host.close() }
    await expect(resolve(ticket, 'alice', 'read')).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('refuses untrusted origins and malformed device paths before sending anything', () => {
  const options = { origin: 'http://example.org', unitId: 'device', credential: async () => null }
  expect(() => createMemberResolver(options)).toThrow('HTTPS')
  expect(() => createMemberResolver({ ...options, origin: 'https://example.org', unitId: '../other' })).toThrow()
})

it('cancels a pending device read even when the credential adapter ignores cancellation', async () => {
  const controller = new AbortController()
  const resolve = createMemberResolver({
    origin: 'https://example.org', unitId: 'device',
    credential: async () => {
      controller.abort()
      return new Promise<null>(() => {})
    },
  })
  await expect(resolve('a'.repeat(64), 'alice', 'read', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

it('lists only live, approved member spaces and never falls back to the owner preference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unit-spaces-'))
  const unitId = 'device'
  const server = createServer((req, res) => {
    req.resume()
    res.end(JSON.stringify({ version: 1, unit: unitId, userId: 'alice', access: 'read' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await writeFile(join(root, 'index.html'), '<html></html>')
    const plugins = []
    for (const id of ['notes', 'pages', 'reader', 'owner', 'hidden']) {
      const path = join(root, id)
      const requires = id === 'notes' ? { entitlement: 'notes' } : id === 'pages' ? ['notes'] : id === 'reader' ? ['pages'] : []
      await mkdir(join(path, 'spaces', id), { recursive: true })
      await writeFile(join(path, 'main.js'), 'ctx.registerView({id:"v"})')
      await writeFile(join(path, 'manifest.json'), JSON.stringify({ id, version: '1.0.0', apiVersion: 1, main: 'main.js', requires }))
      await writeFile(join(path, 'spaces', id, 'space.json'), JSON.stringify({ id, name: 'private label' }))
      plugins.push({ path, publish: id !== 'hidden' })
    }
    let available = true
    let entitlements = ['notes']
    let preferredSpace: string | null | undefined
    const packages = ['notes', 'pages', 'reader', 'hidden'].map(id => ({ id, version: '1.0.0', spaceIds: [id], entitlement: id === 'notes' ? 'notes' : undefined }))
    const host = await startBasicUnit({
      instanceId: 'local', name: 'Test', version: '3.0.0', port: 0, basePath: '/web/', defaultSpace: 'owner',
      webDist: root, dataDir: join(root, 'data'), plugins, workspace: { mode: 'local' },
    }, {
      memberAuthority: { origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
        unitId, credential: async () => ({ unitId, unitSecret: 'fixture' }) },
      memberSpaces: (unit, user) => {
        expect([unit, user]).toEqual([unitId, 'alice'])
        return available ? { packages, entitlements, defaultSpace: 'notes', preferredSpace } : null
      },
    })
    try {
      const read = (requested?: string) => host.readMemberSpaces!('a'.repeat(64), 'alice', requested)
      expect(await host.readMemberSpaces!('b'.repeat(64), 'bob')).toBeNull()
      const catalog = (user: string, internal = true) => fetch('http://127.0.0.1:' + host.port + '/unit/member-catalog', {
        method: 'POST', headers: internal ? { 'x-unit-internal': host.internalSecret } : {},
        body: JSON.stringify({ ticket: 'a'.repeat(64), user, requested: 'pages' }),
      })
      expect((await catalog('alice', false)).ok).toBe(false)
      expect((await catalog('bob')).status).toBe(403)
      expect(await (await catalog('alice')).json()).toMatchObject({ activeSpace: 'pages' })
      const initial = await read()
      expect(initial?.spaces.map(s => s.id)).toEqual(['notes', 'pages', 'reader'])
      expect(initial?.activeSpace).toBe('notes')
      expect(JSON.stringify(initial)).not.toContain('private label')
      preferredSpace = 'reader'
      expect((await read())?.activeSpace).toBe('reader')
      expect((await read('pages'))?.activeSpace).toBe('pages')
      expect(await read('owner')).toMatchObject({ activeSpace: null, unavailable: true })
      preferredSpace = null
      expect(await read()).toMatchObject({ activeSpace: null, unavailable: false })
      entitlements = []
      expect((await read())?.spaces).toEqual([])
      entitlements = ['notes']
      packages[0].version = '0.9.0'
      expect((await read())?.spaces).toEqual([])
      packages[0].version = '1.0.0'
      packages[0].spaceIds = []
      expect((await read())?.spaces).toEqual([])
      packages[0].spaceIds = ['notes']
      packages[0].entitlement = undefined
      expect((await read())?.spaces).toEqual([])
      packages[0].entitlement = 'notes'
      await host.disable('reader')
      expect((await read())?.spaces.map(s => s.id)).toEqual(['notes', 'pages'])
      available = false
      expect((await catalog('alice')).status).toBe(503)
      await expect(read()).rejects.toThrow('policy unavailable')
    } finally { await host.close() }
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('withholds a same-version replacement that added a Space until approved', () => {
  const pack = { root: '', manifest: { id: 'notes', apiVersion: 1, version: '1.0.0' },
    spaces: [], spaceIds: new Set(['notes']) }
  const policy = { packages: [{ id: 'notes', version: '1.0.0', spaceIds: ['notes'] }], entitlements: [] }
  expect(memberSpaces([pack], policy).spaces).toHaveLength(1)
  pack.spaceIds.add('extra')
  expect(memberSpaces([pack], policy).spaces).toEqual([])
  policy.packages[0].spaceIds.push('extra')
  expect(memberSpaces([pack], policy).spaces.map(s => s.id)).toEqual(['notes', 'extra'])
})

it('opts in only for the configured device and a separate multi-account runtime', async () => {
  const { memberRuntime } = await import('../../unit/memberRuntime')
  expect(await memberRuntime(undefined, 'local')).toEqual({})
  const dir = await mkdtemp(join(tmpdir(), 'member-runtime-'))
  const credentialFile = join(dir, 'credential.json')
  const file = join(dir, 'host.json')
  let multi = false
  const calls: unknown[] = []
  const server = createServer((req, res) => {
    if (!multi || req.headers.authorization !== 'Bearer ' + 'fixture'.repeat(4)) { res.writeHead(404).end(); return }
    if (req.url === '/_member/health') { res.end(JSON.stringify({ mode: 'multi-account' })); return }
    calls.push([req.method, req.url, req.headers['x-forsion-user']])
    res.end('{}')
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    await writeFile(credentialFile, JSON.stringify({ unitId: 'device', unitSecret: 'fixture' }))
    await writeFile(file, JSON.stringify({ instanceId: 'local', unitId: 'device', credentialFile,
      origin: 'https://example.org', engine: { port: (server.address() as AddressInfo).port, token: 'fixture'.repeat(4) },
      members: { alice: { packages: [], entitlements: [] } } }), { mode: 0o600 })
    await expect(memberRuntime(file, 'other')).rejects.toThrow('host')
    await expect(memberRuntime(file, 'local')).rejects.toThrow('unavailable')
    multi = true
    const runtime = await memberRuntime(file, 'local')
    expect(runtime.memberSpaces!('device', 'bob')).toBeNull()
    expect(runtime.memberSpaces!('device', 'alice')).toMatchObject({ packages: [] })
    const signal = new AbortController().signal
    await (await runtime.memberEngine!('alice', '/agent/models?app_id=tangu', signal)).json()
    multi = false
    expect((await runtime.memberEngine!('alice', '/agent/runs', signal, {})).status).toBe(404)
    expect(calls).toEqual([['GET', '/_member/agent/models?app_id=tangu', 'alice']])
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('isolates device member data, rejects stale or revoked saves and never resets an unreadable record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'member-records-'))
  const open = (unit: string) => memberData(dir, unit, async ticket => ticket === 'expired' ? null :
    { spaces: [{ id: 'notes', plugin: 'example' }] }, () => undefined)
  const signal = new AbortController().signal
  const read = { ticket: 'read', user: 'alice', channel: 'preferences.get', args: [] }
  const device = open('one')
  try {
    await expect(assertMemberWorkspace(dir, join(dir, 'accounts'))).rejects.toThrow()
    const noSpaces = memberData(join(dir, 'headless'), 'headless', async ticket => ({ spaces: [],
      memberUi: ticket === 'expired' ? [] : [{ plugin: 'library', generation: 1 }] }), () => undefined)
    const state = await noSpaces(read, signal)
    expect(state.status).toBe(200)
    const patch = { ...read, channel: 'preferences.patch', args: [{ notesDailyFolder: 'Weekly' }],
      revision: (state.body as { revision: string }).revision }
    expect((await noSpaces({ ...patch, commit: 'expired' }, signal)).status).toBe(403)
    expect((await noSpaces({ ...patch, commit: 'fresh' }, signal)).status).toBe(200)
    expect((await noSpaces(read, signal)).body).toMatchObject({ result: { notesDailyFolder: 'Weekly' } })
    const first = await device(read, signal)
    expect(first.body).toMatchObject({ exists: false, result: {} })
    const save = { ...read, channel: 'preferences.patch', commit: 'fresh', ticket: 'write',
      revision: (first.body as any).revision, args: [{ notesDailyFolder: 'Weekly', token: 'never' }] }
    const pair = await Promise.all([device(save, signal), device(save, signal)])
    expect(pair.map(x => x.status)).toEqual([200, 409])
    const confirmed = await open('one')(read, signal)
    expect((confirmed.body as any).result).toEqual({ notesDailyFolder: 'Weekly' })
    expect((await device({ ...read, user: 'bob' }, signal)).body).toMatchObject({ exists: false })
    expect((await open('two')(read, signal)).body).toMatchObject({ exists: false })
    const clear = { ...save, revision: (confirmed.body as any).revision, args: [{ notesDailyFolder: '' }] }
    expect((await device({ ...clear, commit: 'expired' }, signal)).status).toBe(403)
    expect(await device(read, signal)).toEqual(confirmed)
    expect((await device(clear, signal)).status).toBe(200)
    expect((await open('one')(read, signal)).body).toMatchObject({ exists: true, result: { notesDailyFolder: '' } })
    expect((await device({ ...read, channel: 'unknown' }, signal)).status).toBe(400)
    expect((await device({ ...read, channel: IPC.pluginDataRead, args: ['other'] }, signal)).status).toBe(403)
    const root = join(dir, 'accounts', 'members')
    const memberDir = join(root, (await readdir(root))[0])
    const file = join(memberDir, 'preferences.json')
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ notesDailyFolder: '' })
    for (const channel of [IPC.savePage, IPC.renamePage, IPC.dbWriteCas]) {
      expect((await device({ ...save, channel }, signal)).status).toBe(400)
    }
    const plugin = { ...read, channel: IPC.pluginDataRead, args: ['example'] }
    const initial = await device(plugin, signal)
    const store = { ...save, channel: IPC.pluginDataWrite, revision: (initial.body as any).revision }
    expect((await device({ ...store, args: ['example', '{'] }, signal)).status).toBe(400)
    expect((await device({ ...store, args: ['example', '{}'] }, signal)).status).toBe(200)
    const pluginName = (await readdir(memberDir)).find(n => n !== 'preferences.json')!
    const pluginFile = join(memberDir, pluginName)
    await writeFile(pluginFile, JSON.stringify('{'))
    await expect(device(plugin, signal)).rejects.toThrow()
    await expect(device({ ...store, args: ['example', '{}'] }, signal)).rejects.toThrow()
    expect(await readFile(pluginFile, 'utf8')).toBe(JSON.stringify('{'))
    await writeFile(file, '{')
    await expect(device(save, signal)).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('{')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('projects published member adapters and exact packaged UI without a host package list', async () => {
  const { projectWebCatalog, unitProduct } = await import('../shared/unitProduct')
  const native = (id: 'tangu' | 'automation') => ({ root: '', spaces: [], spaceIds: new Set([id]),
    manifest: { id, version: '2.0.0', apiVersion: 1, frontend: { features: [id] } } })
  const extra = { root: '', spaces: [], spaceIds: new Set(['reader']), entitlement: 'read',
    manifest: { id: 'addon', version: '3.0.0', apiVersion: 1, requires: ['tangu'] } }
  const packs = [native('tangu'), native('automation'), extra]
  const policy = { packages: 'published' as const, entitlements: ['read'], defaultSpace: 'reader' }
  const imitation = { ...extra, manifest: { id: 'tangu', version: '2.0.0', apiVersion: 1 }, spaceIds: new Set(['tangu']) }
  expect(memberSpaces([imitation], policy, undefined, ['engine']).spaces).toEqual([])
  const live = (config = policy as typeof policy & { preferredSpace?: string | null }) =>
    ({ ...memberSpaces(packs, config, undefined, ['engine']), memberEngine: true })
  expect(memberSpaces(packs, policy).spaces).toEqual([])
  const catalog = live()
  expect(catalog.spaces.map(s => s.id)).toEqual(['tangu', 'reader'])
  const bundle = { plugin: { id: 'addon', version: '3.0.0', packagedSetup() {} },
    spaces: [{ slug: 'reader', plugin: 'addon', json: '{"id":"reader"}' }] }
  const projected = projectWebCatalog(catalog, [bundle])
  expect(projected.product).toEqual(unitProduct([{ ids: ['tangu'], features: ['tangu'] }, { ids: ['reader'] }], 'reader'))
  expect(projected.plugins).toEqual([bundle.plugin])
  expect(memberSpaces([extra], policy).spaces).toEqual([])
  expect(memberSpaces(packs, { ...policy, entitlements: [] }, undefined, ['engine']).spaces.map(s => s.id)).toEqual(['tangu'])
  expect(memberSpaces(packs, { ...policy, packages: [] }, undefined, ['engine']).spaces).toEqual([])
  expect(projectWebCatalog(live({ ...policy, preferredSpace: null }), [bundle]).product)
    .toMatchObject({ defaultSpace: 'home', spaces: ['home'] })
  expect(() => projectWebCatalog({ spaces: [], activeSpace: null }, [])).toThrow()
  extra.manifest.version = '4.0.0'
  expect(projectWebCatalog(live(), [bundle])).toMatchObject({
    plugins: [], product: { defaultSpace: 'home', spaces: ['home'] },
  })
  expect(() => projectWebCatalog(live(), [bundle], 'reader')).toThrow()
  bundle.plugin.version = '4.0.0'
  expect(projectWebCatalog(live(), [bundle]).plugins).toHaveLength(1)
  extra.spaceIds.add('unreviewed')
  expect(projectWebCatalog(live(), [{ ...bundle, spaces: [...bundle.spaces, ...bundle.spaces] }]).plugins).toEqual([])
  expect(projectWebCatalog(live(), [bundle])).toMatchObject({
    plugins: [], product: { defaultSpace: 'home', spaces: ['home'] },
  })
  expect(() => projectWebCatalog(live(), [bundle], 'reader')).toThrow()
})

it('requires the native service for every projected feature, including automation', async () => {
  const { canServeFeature } = await import('../shared/nativeFeatures')
  const { projectWebCatalog } = await import('../shared/unitProduct')
  expect(canServeFeature('automation', ['engine'])).toBe(false)
  expect(canServeFeature('automation', ['engine', 'scheduler'])).toBe(true)
  const empty = { spaces: [], activeSpace: null }
  expect(projectWebCatalog(empty, [], undefined, { market: true })).toMatchObject({
    plugins: [], spaces: [], product: { spaces: ['home'], defaultSpace: 'home', market: true, agentBackend: false },
  })
  expect(() => projectWebCatalog(empty, [], 'tangu', { market: true })).toThrow()
  const spaces = ['tangu', 'amadeus', 'calendar', 'automation', 'public'].map(id => ({ id, plugin: id, version: '1' }))
  const catalog = { spaces, activeSpace: 'tangu', memberNotes: true, memberEngine: false }
  expect(projectWebCatalog(catalog, []).product).toMatchObject({
    defaultSpace: 'home', nativeFeatures: ['amadeus', 'calendar'], agentBackend: false,
  })
  expect(projectWebCatalog({ ...catalog, memberEngine: true }, []).product.nativeFeatures)
    .toEqual(['tangu', 'amadeus', 'calendar'])
})

it('persists only rule references and rechecks live policy and original membership on every wake', async () => {
  const { accountScheduler } = await import('../../unit/accountScheduler')
  const { remoteScheduleGrant } = await import('../../unit/remoteAccount')
  const root = await mkdtemp(join(tmpdir(), 'unit-member-'))
  const calls: unknown[] = []
  let admitted = true, active = false
  const stamp = 'd'.repeat(64)
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const ref = JSON.parse(body)
    res.writeHead(active && ref.user === 'alice' && ref.stamp === stamp ? 204 : 403).end()
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const open = (stop: AbortController) => accountScheduler(root, 'device', stop.signal, remoteScheduleGrant({
    unitId: 'device', origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    credential: async () => ({ unitId: 'device', unitSecret: 'test' }),
  }), () => admitted, async (user, token) => {
    calls.push([user, token])
    return Response.json({ ok: true })
  })
  const a = new AbortController(), b = new AbortController()
  try {
    const first = open(a)
    await first.save('alice', stamp, async () => Response.json({ ok: true }))
    await first.tick()
    a.abort()
    const next = open(b)
    active = true
    admitted = false
    await next.tick()
    expect(calls).toEqual([])
    admitted = true
    await next.tick()
    await next.save('alice', 'c'.repeat(64), async () => Response.json({ ok: true }))
    await next.tick()
    expect(calls).toEqual([['alice', stamp], ['alice', stamp]])
  } finally {
    a.abort(); b.abort(); server.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('requires a fresh operator grant and exact staged bytes before changing a shared package', async () => {
  const { memberMarket } = await import('../../unit/memberMarket')
  const { stageRelease } = await import('../../unit/releases')
  const { signDir, testKeyPair } = await import('./bundleSignature.testutil')
  const dir = await mkdtemp(join(tmpdir(), 'unit-market-'))
  const keys = testKeyPair()
  try {
    const source = join(dir, 'fixture')
    await mkdir(source)
    await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: 'clock', version: '2.0.0', apiVersion: 1, backend: { apiVersion: 1, main: 'main.js' } }))
    await writeFile(join(source, 'main.js'), 'export default () => ({})')
    await signDir(source, keys.privateKey)
    const staged = await stageRelease(dir, source, '2.15.0')
    let version = '1.0.0'
    const { createManagement } = await import('../../unit/management')
    const management = await createManagement({ enabled: true, dataDir: dir, version: '2.15.0', trustedKeys: [keys.publicKeyPem],
      provider: () => undefined, status: () => ({ plugins: [{ id: 'clock', version, state: 'active', requires: [] }] }),
      execute: async (command, commit) => {
        expect(command.action).toBe('update')
        await commit()
        version = '2.0.0'
      } })
    const market = memberMarket({ releases: management.releases,
      items: { time: { plugin: 'clock', digests: { '2.0.0': staged.sha256 } } }, installed: () => version, available: () => true,
      authorize: async ticket => ticket === 'operator',
    })
    const apply = (commit: string, previous = '1.0.0') => market('market.apply',
      ['time', 'clock', '2.0.0', staged.releaseId, previous], 'alice', 'operator', commit, new AbortController().signal)
    const alternate = join(dir, 'other')
    await mkdir(alternate)
    await writeFile(join(alternate, 'manifest.json'), await readFile(join(source, 'manifest.json')))
    await writeFile(join(alternate, 'main.js'), 'export default () => ({ different: true })')
    await signDir(alternate, keys.privateKey)
    const other = await stageRelease(dir, alternate, '2.15.0')
    await expect(market('market.apply', ['time', 'clock', '2.0.0', other.releaseId, '1.0.0'],
      'alice', 'operator', 'operator', new AbortController().signal)).rejects.toThrow('Stale')
    await expect(apply('demoted')).rejects.toThrow('permission changed')
    await expect(apply('operator', '0.9.0')).rejects.toThrow('Stale')
    expect(version).toBe('1.0.0')
    await apply('operator')
    expect(version).toBe('2.0.0')
    const log = JSON.parse(await readFile(join(dir, 'management-jobs.json'), 'utf8'))
    expect(log.map((job: { state: string }) => job.state)).toEqual(['failed', 'succeeded'])
    await expect(apply('operator', version)).rejects.toThrow('Stale')
    version = '1.0.0'
    const inspected = await management.releases.inspect(staged.releaseId, 'clock')
    await writeFile(join(dir, 'releases', staged.releaseId, 'package', 'main.js'), 'changed')
    let committed = false
    await expect(management.releases.apply('alice', inspected, version, new AbortController().signal,
      async () => { committed = true })).rejects.toThrow()
    expect(committed).toBe(false)
    const failed = JSON.parse(await readFile(join(dir, 'management-jobs.json'), 'utf8')).at(-1)
    expect(failed).toMatchObject({ phase: 'verifying-release', state: 'failed' })
    await expect(apply('operator')).rejects.toThrow()
    expect(version).toBe('1.0.0')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('switches approved UI pairs, preserving personal data, receipts and generation fences across restart', async () => {
  const { memberUi } = await import('../../unit/memberUi')
  const { createManagement } = await import('../../unit/management')
  const { stageRelease } = await import('../../unit/releases')
  const { signDir, testKeyPair } = await import('./bundleSignature.testutil')
  const { randomUUID } = await import('node:crypto')
  const dir = await mkdtemp(join(tmpdir(), 'member-ui-'))
  const keys = testKeyPair()
  const plugin = 'member-clock'
  const signal = new AbortController().signal
  try {
    const management = await createManagement({ enabled: true, dataDir: dir, version: '2.15.0', trustedKeys: [keys.publicKeyPem],
      provider: () => undefined, status: () => ({ plugins: [] }) })
    const grants: import('../../unit/memberUi').Grant[] = []
    for (const version of ['1.0.0', '2.0.0']) {
      const source = join(dir, version)
      await mkdir(join(source, 'spaces', plugin), { recursive: true })
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: plugin, version, apiVersion: 1, main: 'main.js' }))
      await writeFile(join(source, 'main.js'), 'throw Error("never execute staged code")')
      await writeFile(join(source, 'spaces', plugin, 'space.json'), JSON.stringify({ id: plugin }))
      await signDir(source, keys.privateKey)
      const staged = await stageRelease(dir, source, '2.15.0')
      grants.push({ plugin, item: 'clock', version, unitDigest: staged.sha256, webDigest: version[0].repeat(64),
        format: 'notes', latest: version === '1.0.0', rollback: true })
    }
    const items = { clock: { plugin, digests: Object.fromEntries(grants.map(g => [g.version, g.unitDigest])) } }
    const options: Parameters<typeof memberUi>[0] = { dir, unit: 'a', version: '2.15.0', items, releases: management.releases,
      available: () => true, authorize: async (ticket, user) => user === 'alice' && ticket === 'ok' ? grants : undefined }
    let ui = memberUi(options)
    const catalog = () => ui.catalog(grants, { packages: 'published', entitlements: [] })
    const data = () => memberData(dir, 'a', async ticket => ticket === 'ok' ? {
      spaces: (await catalog()).map(g => ({ id: g.plugin, plugin: g.plugin })) } : null, () => undefined, signal, undefined, ui)
    const invoke = (channel: string, args: unknown[], user = 'alice', revision?: string, commit = 'ok') =>
      data()({ channel, args, user, revision, ticket: 'ok', commit }, signal)
    const select = async (action: string) => {
      const reply = await invoke('market.plan', [])
      const rows = (reply.body as { result: { action: string; releaseId: string }[] }).result
      return rows.find(r => r.action === action)?.releaseId
    }
    const change = async (action: string) => {
      const choice = await select(action)
      expect(choice).toBeTruthy()
      expect((await invoke('market.change', [plugin, randomUUID(), choice])).status).toBe(200)
    }
    expect((await invoke('market.plan', [], 'bob')).status).toBe(403)
    const install = [plugin, randomUUID(), await select('install')]
    expect((await invoke('market.change', install, 'alice', undefined, 'revoked')).status).toBe(403)
    expect(await catalog()).toEqual([])
    const concurrent = await Promise.all([invoke('market.change', install), invoke('market.change', [plugin, randomUUID(), install[2]])])
    expect(concurrent.map(r => r.status)).toEqual([200, 409])
    expect(await ui.catalog(grants, { packages: [], entitlements: [] })).toEqual([])
    const read = (n: number, user = 'alice') => invoke(IPC.pluginDataRead, [plugin, n], user)
    const revision = async (n: number) => ((await read(n)).body as { revision: string }).revision
    const save = (n: number, rev: string) => invoke(IPC.pluginDataWrite, [plugin, '{"new":true}', n], 'alice', rev)
    const old = await revision(1)
    grants[0].latest = false
    grants[1].latest = true
    grants[1].format = 'other'
    expect(await select('update')).toBeUndefined()
    grants[1].format = 'notes'
    await change('update')
    expect((await save(1, old)).status).toBe(409)
    expect((await save(2, await revision(2))).status).toBe(200)
    grants[0].rollback = false
    expect(await select('rollback')).toBeUndefined()
    grants[0].rollback = true
    await change('rollback')
    ui = memberUi(options)
    expect((await invoke('market.operation', install.slice(0, 2))).body).toMatchObject({ result: { ok: true, generation: 1 } })
    expect((await invoke('market.change', install)).status).toBe(200)
    expect(await catalog()).toMatchObject([{ generation: 3, version: '1.0.0' }])
    expect((await save(1, await revision(3))).status).toBe(409)
    expect((await read(3)).body).toMatchObject({ result: '{"new":true}' })
    expect((await read(3, 'bob')).body).toMatchObject({ exists: false })
    await change('disable')
    expect(await catalog()).toEqual([])
    expect((await read(3)).status).toBe(409)
    grants[0].rollback = false
    await change('update')
    expect(await catalog()).toEqual([])
    expect(await select('rollback')).toBeUndefined()
    grants[0].rollback = true
    await change('rollback')
    expect(await catalog()).toEqual([])
    await change('enable')
    expect((await read(7)).body).toMatchObject({ result: '{"new":true}' })
    const state = join(dir, 'member-ui', plugin + '.json')
    await writeFile(state, '{')
    expect(await catalog()).toEqual([])
    expect((await invoke('market.change', install)).status).not.toBe(200)
    expect(await readFile(state, 'utf8')).toBe('{')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('projects approved packages independently of the navigation list and preserves their original entry', async () => {
  const { projectWebCatalog } = await import('../shared/unitProduct')
  const { packageMemberUi } = await import('../../unit/memberPackage')
  const { readPackage } = await import('../../unit/packages')
  const dir = await mkdtemp(join(tmpdir(), 'package-ui-'))
  const plugin = { id: 'reader', version: '1.0.0', packagedSetup: () => undefined }
  const code = 'throw Error("only the renderer calls this")'
  try {
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...plugin, apiVersion: 1, main: 'main.js' }))
    await writeFile(join(dir, 'main.js'), code)
    const pack = await readPackage(dir)
    const first = packageMemberUi(pack)
    expect(first.source).toContain(code)
    expect(first.webDigest).not.toEqual(packageMemberUi(pack, true).webDigest)
    const approved = [{ plugin: plugin.id, version: plugin.version, profile: first.profile }]
    const catalog = { spaces: [], memberUi: approved, activeSpace: null }
    expect(projectWebCatalog(catalog, [{ plugin, spaces: [] }]).plugins).toEqual([plugin])
    expect(() => projectWebCatalog({ ...catalog, memberUi: [] }, [{ plugin, spaces: [] }])).toThrow()
    for (const name of ['reader-list', 'reader-page']) {
      await mkdir(join(dir, 'spaces', name), { recursive: true })
      await writeFile(join(dir, 'spaces', name, 'space.json'), JSON.stringify({ id: name }))
    }
    const multi = await readPackage(dir)
    const next = packageMemberUi(multi)
    expect(next.profile.spaces).toEqual(['reader-list', 'reader-page'])
    const rows = next.profile.spaces.map(id => ({ id, plugin: plugin.id, version: plugin.version }))
    const bundle = { plugin, spaces: multi.spaces }
    const both = { spaces: rows, activeSpace: 'reader-page', memberUi: [{ ...approved[0], profile: next.profile }] }
    expect(projectWebCatalog(both, [bundle], 'reader-page').plugins).toEqual([plugin])
    expect(() => projectWebCatalog({ ...both, spaces: rows.slice(1) }, [bundle])).toThrow()
    for (const id of ['amadeus', 'forsion-extend', 'home']) {
      expect(() => packageMemberUi({ ...multi, manifest: { ...multi.manifest, id } })).toThrow()
      expect(() => packageMemberUi({ ...multi, spaceIds: new Set([id]) })).toThrow()
    }
    expect(() => packageMemberUi({ ...multi, entitlement: 'private' })).toThrow()
    expect(() => packageMemberUi({ ...multi, manifest: { ...multi.manifest, requires: ['missing'] } })).toThrow()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('checks package provenance, work file baselines, seat permissions and old pages against the real notes runtime', async () => {
  const { createRuntime } = await import('../../unit/plugins/amadeus/runtime')
  const { memberUi } = await import('../../unit/memberUi')
  const { packageMemberUi } = await import('../../unit/memberPackage')
  const { memberFiles } = await import('../../web/src/memberFiles')
  const { WORK_READ, WORK_WRITE, CALENDAR_READ, CALENDAR_WRITE } = await import('../shared/memberData')
  const { createManagement } = await import('../../unit/management')
  const { readPackage } = await import('../../unit/packages')
  const { stageRelease } = await import('../../unit/releases')
  const { signDir, testKeyPair } = await import('./bundleSignature.testutil')
  const { randomUUID } = await import('node:crypto')
  const { symlink } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'member-work-'))
  const keys = testKeyPair(), plugin = 'library', version = '1.0.0', signal = new AbortController().signal
  const notes = await createRuntime({ dataDir: join(dir, 'state'), workspaceDir: join(dir, 'owner'), packageDir: dir, log() {}, config: {} })
  try {
    const source = join(dir, 'source')
    await mkdir(source)
    await writeFile(join(source, 'manifest.json'), JSON.stringify({ id: plugin, apiVersion: 1, version, main: 'main.js' }))
    await writeFile(join(source, 'main.js'), 'return () => {}')
    const { addonFolderDigest } = await import('./addonDigest')
    const packageDigest = await addonFolderDigest(source)
    expect(packageDigest).toMatch(/^ft1:/)
    await signDir(source, keys.privateKey)
    const { profile, webDigest } = packageMemberUi(await readPackage(source), true)
    const staged = await stageRelease(dir, source, '2.15.0')
    const management = await createManagement({ enabled: true, dataDir: dir, version: '2.15.0', trustedKeys: [keys.publicKeyPem],
      provider: () => undefined, status: () => ({ plugins: [] }) })
    const grant = { item: 'book', plugin, version, unitDigest: staged.sha256, profile, webDigest, packageDigest, format: 'v1', latest: true, rollback: false }
    let ready = false
    const ui = memberUi({ dir, unit: 'one', workFilesAvailable: () => ready, items: { book: { plugin, digests: { [version]: staged.sha256 } } },
      version: '2.15.0', releases: management.releases, available: () => true, authorize: async () => [grant] })
    const plan = async () => (await ui.handle('market.plan', [], 'admin', 'yes', undefined, signal)).body as { result: { releaseId: string }[] }
    expect((await plan()).result).toEqual([])
    ready = true
    grant.packageDigest = undefined
    expect((await plan()).result).toEqual([])
    grant.packageDigest = 'ft1:' + '0'.repeat(64)
    expect((await plan()).result).toEqual([])
    grant.packageDigest = packageDigest
    grant.webDigest = 'a'.repeat(64)
    expect((await plan()).result).toEqual([])
    grant.webDigest = webDigest
    const change = async () => ui.handle('market.change', [plugin, randomUUID(), (await plan()).result[0].releaseId], 'admin', 'yes', 'yes', signal)
    expect((await change()).status).toBe(200)
    let enabled = true
    const data = memberData(dir, 'one', async ticket => ticket !== 'yes' ? null : {
      spaces: [{ plugin: 'amadeus', id: 'amadeus' }],
      memberUi: await ui.catalog(enabled ? [grant] : [], { packages: 'published', entitlements: [] }),
    }, () => notes, signal, undefined, ui)
    const call = (channel: string, args: unknown[], user = 'alice', commit = 'yes') =>
      data({ channel, args, user, ticket: 'yes', commit }, signal)
    const view = () => memberFiles(plugin, 1, true, async (channel, args) => {
      const result = await call(channel, args)
      if (result.status !== 200) throw Error('conflict')
      return (result.body as { result: unknown }).result
    })
    const a = view(), b = view(), path = 'Plugins/library/.index.json'
    const raw = (file: string) => [plugin, 1, file]
    expect((await call(IPC.pluginDataRead, [plugin, 1])).status).toBe(200)
    expect((await call(CALENDAR_READ, [plugin, 1])).status).toBe(403)
    expect((await call(CALENDAR_WRITE, [plugin, 1, {}, ''])).status).toBe(403)
    expect((await call(WORK_WRITE, [...raw(path), '[1]', null, randomUUID()], 'alice', 'revoked')).status).not.toBe(200)
    expect((await call(WORK_READ, [plugin, 1, null])).body).toEqual({ result: null })
    expect(await a.write(path, '[1]', true)).toBe(true)
    expect(await a.write(path, '[]', true)).toBe(false)
    expect((await call(WORK_READ, raw(path), 'bob')).body).toEqual({ result: null })
    expect(await a.read(path)).toBe('[1]')
    expect(await a.read(path)).toBe('[1]')
    expect(await b.read(path)).toBe('[1]')
    await a.write(path, '[2]', false)
    await expect(a.write(path, '[3]', false)).rejects.toThrow()
    await expect(b.write(path, '[4]', false)).rejects.toThrow()
    expect(await view().read(path)).toBe('[2]')
    const page = 'Plugins/library/Note.md'
    expect((await call(WORK_WRITE, [...raw(page), '# text', null], 'alice', 'revoked')).status).not.toBe(200)
    expect(await view().read(page)).toBeNull()
    expect(await a.write(page, '# text', true)).toBe(true)
    expect((await call(IPC.listPages, [])).body).toMatchObject({ result: [page] })
    for (const bad of ['../outside.md', 'Plugins/library/../file.md', 'Plugins/other/a.md', 'Plugins/library/bin.js']) {
      expect((await call(WORK_WRITE, [...raw(bad), 'x', null])).status).not.toBe(200)
    }
    const base = join(dir, 'accounts', 'members')
    const files = (await readdir(base)).map(name => join(base, name, 'notes', 'Plugins', plugin))
    const folder = (await Promise.all(files.map(async f => (await readFile(join(f, '.index.json'), 'utf8').catch(() => '')) ? f : undefined))).find(Boolean)!
    await writeFile(join(folder, '.index.json'), '{')
    await expect(view().read(path)).rejects.toThrow()
    expect(await readFile(join(folder, '.index.json'), 'utf8')).toBe('{')
    if (process.platform !== 'win32') {
      await symlink(dir, join(folder, 'link'))
      expect((await call(WORK_WRITE, [...raw('Plugins/library/link/file.md'), 'no', null])).status).not.toBe(200)
    }
    enabled = false
    expect((await call(WORK_READ, raw(page))).status).toBe(403)
    enabled = true
    // An existing pin predating store digests remains usable and reversible.
    grant.packageDigest = undefined
    grant.latest = false
    expect(await ui.catalog([grant], { packages: 'published', entitlements: [] })).toHaveLength(1)
    expect((await change()).status).toBe(200)
    expect((await call(WORK_READ, raw(page))).status).toBe(409)
    expect((await plan()).result).toMatchObject([{ action: 'enable' }])
    expect((await change()).status).toBe(200)
    expect(await ui.catalog([grant], { packages: 'published', entitlements: [] })).toHaveLength(1)
    expect((await call(WORK_READ, raw(page))).status).toBe(409)
  } finally { await notes.close(); await rm(dir, { recursive: true, force: true }) }
}, 20000)

it('resumes only the accepted file after interruption and never replays a sequence', async () => {
  const { recoverableMemberFile } = await import('../../unit/memberRecovery')
  const { memberFiles } = await import('../../web/src/memberFiles')
  const { memberFile } = await import('../../unit/plugins/amadeus/memberFiles')
  const { createLocalVault } = await import('../../unit/localVault')
  const { WORK_READ, WORK_WRITE } = await import('../shared/memberData')
  const { randomUUID } = await import('node:crypto')
  const dir = await mkdtemp(join(tmpdir(), 'work-resume-'))
  const start = () => createLocalVault({ root: join(dir, 'notes'), stateDir: join(dir, 'state') })
  let vault = await start()
  const plugin = 'library', gen = 7
  const paths = ['entry.md', '.items/entry.json', '.index.json'].map(f => 'Plugins/library/' + f)
  const bodies = ['# First', '{"file":"entry.md"}', '["entry"]']
  let crash = '', commits = 0
  const invoke = async (ch: string, args: unknown[], check: () => Promise<void>) => {
    const result = await memberFile(vault, ch, args, async () => {
      await check()
      if (ch === WORK_WRITE && crash === 'prepared') throw Error('process stopped')
    })
    if (ch === WORK_WRITE) {
      commits++
      if (crash === 'committed') throw Error('receipt lost')
    }
    return result
  }
  const run = (ch: string, args: unknown[]) => {
    let used = false
    return recoverableMemberFile(dir, ch, args, async () => {
      if (used) throw Error('Commit ticket already consumed')
      used = true
    }, invoke, () => {})
  }
  const events: boolean[] = []
  const mount = () => memberFiles(plugin, gen, true, run, { onRecovery: result => events.push(result) })
  try {
    for (const [i, path] of paths.entries()) {
      const request = [plugin, gen, path, bodies[i], null, randomUUID()]
      crash = i === 1 ? 'committed' : 'prepared'
      await expect(run(WORK_WRITE, request)).rejects.toThrow()
      await vault.close()
      vault = await start()
      crash = ''
      expect(await run(WORK_READ, [plugin, gen + 1, null])).toBeNull()
      const file = join(dir, 'work-library.7.json')
      const original = await readFile(file, 'utf8')
      const damaged = JSON.parse(original)
      damaged.record.pending.text = '[]'
      await writeFile(file, JSON.stringify(damaged))
      await expect(mount().read(path)).rejects.toThrow(/checksum/)
      expect(events.pop()).toBe(false)
      await writeFile(file, original)
      await expect(recoverableMemberFile(dir, WORK_WRITE, [plugin, gen, null, request[5]],
        async () => { throw Error('Permission changed') }, invoke, () => {})).rejects.toThrow('Permission changed')
      expect(await readFile(file, 'utf8')).toBe(original)
      expect(await mount().read(path)).toBe(bodies[i])
      expect(await run(WORK_WRITE, request)).toBe(true)
      await expect(run(WORK_WRITE, [...request.slice(0, 3), '{}', ...request.slice(4)])).rejects.toThrow()
      expect(commits).toBe(i + 1)
      for (let j = 0; j < paths.length; ++j) expect(await mount().read(paths[j])).toBe(j <= i ? bodies[j] : null)
    }
    expect(events).toEqual([true, true, true])
    const duplicate = [plugin, gen, paths[0], bodies[0], null, randomUUID()]
    crash = 'prepared'
    expect(await run(WORK_WRITE, duplicate)).toBe(false)
    expect(await run(WORK_READ, [plugin, gen, null])).toBeNull()
    expect(await run(WORK_WRITE, [plugin, gen, null, duplicate[5]])).toBe(false)
    expect(commits).toBe(3)
    crash = ''
    const detached = memberFiles(plugin, gen, true, async (ch, args) => {
      const value = await run(ch, args)
      if (ch === WORK_WRITE && args[2] !== null) throw Error('response dropped')
      return value
    }, {})
    expect(await detached.write('Plugins/library/another.md', '# Second', true)).toBe(true)
    expect(commits).toBe(4)
    const index = paths[2], before = await mount().read(index)
    const { textFingerprint } = await import('../shared/amadeus/writeConflict')
    crash = 'prepared'
    await expect(run(WORK_WRITE, [plugin, gen, index, '[]', textFingerprint(before!), randomUUID()])).rejects.toThrow()
    crash = ''
    await writeFile(join(dir, 'notes', index), '["newer"]')
    await expect(mount().read(index)).rejects.toThrow()
    expect(events.at(-1)).toBe(false)
    expect(await readFile(join(dir, 'notes', index), 'utf8')).toBe('["newer"]')
  } finally { await vault.close(); await rm(dir, { recursive: true, force: true }) }
}, 20000)

it('checks the personal calendar grant and rejects stale, corrupt or revoked calendar writes', async () => {
  const { memberCalendar } = await import('../../unit/memberCalendar')
  const { memberCore, memberCores } = await import('../shared/memberCores')
  const { CALENDAR_READ, CALENDAR_WRITE } = await import('../shared/memberData')
  const core = memberCores[0]
  const approved = { ...core, profile: { spaces: core.spaces, workFolder: false } }
  expect(memberCore(approved)).toBe(core)
  expect(memberCore({ ...approved, webDigest: '0'.repeat(64) })).toBeUndefined()
  expect(memberCore({ ...approved, profile: { ...approved.profile, spaces: core.spaces.slice(0, 1) } })).toBeUndefined()
  const dir = await mkdtemp(join(tmpdir(), 'calendar-member-'))
  const key = [core.plugin, 1], db = { version: 2, name: 'Home', columns: [{ id: 'title', type: 'text', name: 'Title' }], rows: [] }
  const guard = async () => {}
  const read = () => memberCalendar(dir, CALENDAR_READ, key, guard)
  const save = (rev: string, check = guard) => memberCalendar(dir, CALENDAR_WRITE, [...key, db, rev], check)
  try {
    expect(await read()).toEqual({ status: 'empty' })
    await expect(save('', async () => { throw Error('revoked') })).rejects.toThrow()
    expect(await read()).toEqual({ status: 'empty' })
    const wrote = await save('')
    expect(wrote).toMatchObject({ ok: true })
    expect(await save('')).toEqual({ ok: false })
    expect(await read()).toMatchObject({ status: 'ok', data: db })
    await writeFile(join(dir, 'CALENDAR.db'), '{')
    await expect(read()).rejects.toThrow()
    await expect(save('')).rejects.toThrow()
    expect(await readFile(join(dir, 'CALENDAR.db'), 'utf8')).toBe('{')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
