import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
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
      expect(seen).toHaveLength(9)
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
