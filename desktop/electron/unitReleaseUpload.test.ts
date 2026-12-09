/**
 * POST /api/admin/unit/releases (unit/management.ts): a signed plugin package ZIP is unpacked with the archive checks and
 * staged like `main.mjs stage`. unit.stage (or '*') is required besides unit.read, checked before the body is read and again
 * before staging; the size cap is management.maxUploadMB; nothing is kept when any step fails.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import JSZip from 'jszip'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, type KeyObject } from 'node:crypto'
import { createManagement } from '../../unit/management'
import type { BackendIdentity } from '../../unit/backendTypes'
import { signDir, testKeyPair } from './bundleSignature.testutil'

const trusted = testKeyPair(), stranger = testKeyPair()
const scoped = (permissions: string[]): BackendIdentity => ({ userId: 'admin-1', username: 'admin', role: 'ADMIN_SCOPED', adminPermissions: permissions })
const people: Record<string, BackendIdentity> = {
  admin: { userId: 'admin-1', username: 'admin', role: 'ADMIN' },
  stager: scoped(['unit.read', 'unit.stage']),
  star: scoped(['*']),
  reader: scoped(['unit.read']),
  updater: scoped(['unit.read', 'unit.update', 'unit.lifecycle']),
  stageOnly: scoped(['unit.stage']),
  user: { userId: 'user-1', username: 'user', role: 'USER' },
}
let root: string, data: string, server: http.Server, base: string, close: (() => Promise<void>) | undefined
/** Tokens that stop resolving after this many lookups (a grant revoked while the body uploads). */
const lookupsLeft = new Map<string, number>()
/** Tokens answered with a different identity per lookup (a grant changed while the body uploads). */
const sequences = new Map<string, BackendIdentity[]>()
const lookups: Array<{ token: string; fresh: boolean }> = []

const authority = { id: 'authority', account: { resolve: async (token: string, options?: { fresh?: boolean }) => {
  lookups.push({ token, fresh: options?.fresh === true })
  const sequence = sequences.get(token)
  if (sequence) return structuredClone(sequence.length > 1 ? sequence.shift()! : sequence[0])
  const left = lookupsLeft.get(token)
  if (left !== undefined) { if (left <= 0) return null; lookupsLeft.set(token, left - 1) }
  return people[token] ? structuredClone(people[token]) : null
} } }
async function start(options: { maxUploadMB?: unknown; enabled?: boolean } = {}) {
  const management = await createManagement({ enabled: options.enabled ?? true, dataDir: data, version: '3.0.0',
    trustedKeys: [trusted.publicKeyPem], maxUploadMB: options.maxUploadMB,
    provider: () => authority,
    status: () => ({ plugins: [] }), execute: async () => ({}) })
  server = http.createServer((req, res) => { if (!management.route(req, res)) { res.writeHead(404); res.end() } })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/unit`
  close = async () => { await management.close(); await new Promise((done) => server.close(done)) }
}
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'unit-release-upload-')); data = join(root, 'data'); lookupsLeft.clear(); sequences.clear(); lookups.length = 0; close = undefined })
afterEach(async () => { await close?.(); await rm(root, { recursive: true, force: true }) })

async function packageZip(options: { id?: string; version?: string; key?: KeyObject | null; extra?: Record<string, string> } = {}): Promise<Buffer> {
  const dir = join(root, `pkg-${Math.random().toString(36).slice(2)}`)
  await mkdir(dir)
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: options.id ?? 'sample', version: options.version ?? '1.0.0', apiVersion: 1, main: 'main.js' }))
  await writeFile(join(dir, 'main.js'), 'export default {}')
  for (const [name, content] of Object.entries(options.extra ?? {})) await writeFile(join(dir, name), content)
  if (options.key !== null) await signDir(dir, options.key ?? trusted.privateKey)
  const zip = new JSZip()
  for (const name of await readdir(dir)) zip.file(name, await readFile(join(dir, name)))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
const upload = (body: Buffer | string, token = 'admin', type = 'application/zip') => fetch(`${base}/releases`, {
  method: 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': type }, body: typeof body === 'string' ? body : new Uint8Array(body) })
const releases = async () => (await (await fetch(`${base}/releases`, { headers: { Authorization: 'Bearer admin' } })).json()).releases as Array<Record<string, unknown>>
const leftovers = async () => (await readdir(join(data, 'release-uploads')).catch(() => [])) as string[]

describe('package upload to a Unit', () => {
  it('stages a signed package and reports the same signature verdict as the release list', async () => {
    await start()
    const response = await upload(await packageZip())
    expect(response.status).toBe(201)
    const staged = await response.json()
    expect(staged).toEqual({ releaseId: expect.stringMatching(/^[0-9a-f-]{36}$/), pluginId: 'sample', version: '1.0.0', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), signature: 'trusted' })
    expect(await releases()).toEqual([expect.objectContaining({ ...staged, installed: false })])
    // Unsigned and foreign-signed packages are staged too, and say so; only install / update refuse them.
    expect((await (await upload(await packageZip({ key: null, version: '1.0.1' }))).json()).signature).toBe('missing')
    expect((await (await upload(await packageZip({ key: stranger.privateKey, version: '1.0.2' }))).json()).signature).toBe('untrusted')
    // A file the signature does not cover makes the package untrusted.
    const padded = await packageZip({ version: '1.0.3' })
    const zip = await JSZip.loadAsync(padded); zip.file('extra.js', 'unsigned')
    expect((await (await upload(await zip.generateAsync({ type: 'nodebuffer' }))).json()).signature).toBe('untrusted')
    expect(await leftovers()).toEqual([])
  })

  it('needs unit.stage or * from a scoped administrator, besides unit.read', async () => {
    await start()
    const body = await packageZip()
    for (const token of ['stager', 'star']) expect((await upload(body, token)).status).toBe(201)
    for (const token of ['reader', 'updater', 'stageOnly', 'user']) expect((await upload(body, token)).status).toBe(403)
    expect((await upload(body, 'nobody')).status).toBe(401)
    expect((await upload(body, '')).status).toBe(401)
    expect(await releases()).toHaveLength(2)
  })

  it('checks the grant again before staging: a token revoked during the upload stages nothing', async () => {
    await start()
    // 1: unit.read on arrival, 2: unit.stage before the body, 3: before staging → gone.
    lookupsLeft.set('stager', 2)
    const response = await upload(await packageZip(), 'stager')
    expect(response.status).toBe(401)
    // The last check asks the authority afresh, not a cached answer.
    expect(lookups.map((l) => l.fresh)).toEqual([false, false, true])
    // unit.read taken away during the upload: both permissions must hold in the answer that lets it be staged.
    sequences.set('shifting', [scoped(['unit.read', 'unit.stage']), scoped(['unit.read', 'unit.stage']), scoped(['unit.stage'])])
    expect((await upload(await packageZip(), 'shifting')).status).toBe(403)
    lookupsLeft.clear()
    expect(await releases()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  it('refuses other bodies, oversized uploads and unsafe archives without keeping anything', async () => {
    await start({ maxUploadMB: 1 })
    const good = await packageZip()
    expect((await upload(good, 'admin', 'application/json')).status).toBe(415)
    expect((await upload(Buffer.alloc(0))).status).toBe(400)
    const big = await packageZip({ extra: { 'blob.bin': randomBytes(1536 * 1024).toString('base64') } })
    const tooBig = await upload(big)
    expect(tooBig.status).toBe(413)
    expect((await tooBig.json()).detail).toBe('Package exceeds 1 MB')
    // Without a Content-Length the cap is counted on what arrives.
    const chunked = await new Promise<{ status: number; body: string }>((done, fail) => {
      const request = http.request(`${base}/releases`, { method: 'POST', headers: { Authorization: 'Bearer admin', 'Content-Type': 'application/zip', 'Transfer-Encoding': 'chunked' } }, (res) => {
        let text = ''; res.on('data', (c) => { text += c }); res.on('end', () => done({ status: res.statusCode!, body: text }))
      })
      request.on('error', fail)
      const piece = Buffer.alloc(256 * 1024, 1)
      let sent = 0
      const pump = () => { while (sent < 8 && request.write(piece)) sent++; if (sent < 8) request.once('drain', () => { sent++; pump() }); else request.end() }
      pump()
    })
    expect(chunked.status).toBe(413)
    const evil = new JSZip()
    evil.file('manifest.json', '{}'); evil.file('../escape.js', 'x', { createFolders: false })
    const unsafe = await upload(await evil.generateAsync({ type: 'nodebuffer' }))
    expect(unsafe.status).toBe(400)
    expect((await unsafe.json()).detail).toMatch(/Unsafe path/)
    const link = new JSZip()
    link.file('manifest.json', '{}'); link.file('main.js', '/etc/passwd', { unixPermissions: 0o120777 })
    expect((await upload(await link.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }))).status).toBe(400)
    expect((await upload('not a zip')).status).toBe(400)
    const invalid = await upload(await packageZip({ id: 'Not Valid' }))
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).detail).toBe('Invalid plugin identity or unsupported plugin API')
    expect(await readdir(root)).not.toContain('escape.js')
    expect(await releases()).toEqual([])
    expect(await leftovers()).toEqual([])
    expect((await upload(good)).status).toBe(201)
  })

  it('validates the cap at start and stays off without management', async () => {
    for (const maxUploadMB of [0, 1.5, '50', 2048]) await expect(start({ maxUploadMB })).rejects.toThrow('maxUploadMB')
    await start({ enabled: false })
    expect((await upload(await packageZip())).status).toBe(503)
  })
})
