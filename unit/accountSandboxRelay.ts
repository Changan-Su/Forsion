/** Remote sandboxes for some accounts of a hosted public Unit's visitor engine.
 *
 * The engine decides when an account's sandbox is opened, saved and closed, but it holds neither the device credential
 * nor anyone's sign-in. This relay, listening on this machine only, passes a fixed list of calls to the account server
 * with the device credential added. The engine proves itself with a random token made for this process.
 *
 * The server opens a sandbox only for an account that signed in here within the last 24 hours. When a visitor's request
 * arrives, the relay exchanges their sign-in for a proof (about once an hour) and keeps it in memory; the engine never
 * sees the sign-in or the proof. After a restart, tasks that run without the visitor wait for their next visit.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { DeviceCredential } from './modelTickets'

export interface AccountSandboxRelayOptions {
  /** The account server. */
  origin: string
  credential(): Promise<DeviceCredential | null>
  log?: (message: string) => void
  now?: () => number
  timeoutMs?: number
}
export interface AccountSandboxRelay {
  /** For the engine only. */
  readonly url: string
  readonly token: string
  /** A signed-in visitor's request passed by. Never waits and never throws. */
  seen(account: string, bearer: string): void
  close(): Promise<void>
}

const PATHS = /^\/(status|open|restored|extend|manifest|downloads|saves|saves\/[0-9a-f-]{36}\/(?:uploads|commit)|close)$/
const NEEDS_PROOF = new Set(['open', 'manifest', 'downloads'])
const MAX_BYTES = 40 * 1024 * 1024
const MINUTE = 60_000

export function accountSandboxSettings(value: unknown): true {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) throw new Error('visitorEngine.accountSandbox must be {}')
  return true
}

export async function createAccountSandboxRelay(options: AccountSandboxRelayOptions): Promise<AccountSandboxRelay> {
  const now = options.now ?? Date.now
  const log = options.log ?? ((m: string) => console.log(m))
  const timeoutMs = options.timeoutMs ?? 95_000
  const token = randomBytes(32).toString('base64url')
  const proofs = new Map<string, { proof: string; expiresAt: number }>()
  const checks = new Map<string, { at: number; running: Promise<void> }>()

  class Unavailable extends Error {}
  /** One JSON call to the server. Rejects when there is no usable answer; the status is passed on otherwise. */
  async function call(path: string, body: unknown, bearer: string | undefined, limitMs: number): Promise<{ status: number; body: any }> {
    const credential = await options.credential()
    if (!credential) throw new Unavailable('no device credential')
    const abort = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Unavailable('timed out')) }, limitMs) })
    const work = (async () => {
      const res = await fetch(`${options.origin}/api/units/account-sandbox/${path}`, {
        method: 'POST', redirect: 'error', signal: abort.signal, body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', 'X-Unit-Id': credential.unitId, 'X-Unit-Secret': credential.unitSecret, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      })
      const chunks: Uint8Array[] = []
      let size = 0
      if (res.body) for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) { size += c.length; if (size > MAX_BYTES) throw new Unavailable('answer too large'); chunks.push(c) }
      let parsed: any
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Unavailable(`HTTP ${res.status} without JSON`) }
      if (!parsed || typeof parsed !== 'object') throw new Unavailable(`HTTP ${res.status} without JSON`)
      return { status: res.status, body: parsed }
    })()
    work.catch(() => {})
    try { return await Promise.race([work, late]) } finally { clearTimeout(timer) }
  }

  function seen(account: string, bearer: string): void {
    const last = checks.get(account), held = proofs.get(account)
    if (last && now() - last.at < (held ? 60 : 5) * MINUTE) return
    const running = call('attest', {}, bearer, 15_000).then(({ status, body }) => {
      if (status === 200 && body.enrolled === true && typeof body.proof === 'string' && Number.isFinite(body.expiresAt)) proofs.set(account, { proof: body.proof, expiresAt: body.expiresAt * 1000 })
      else if (status === 200 && body.enrolled === false) proofs.delete(account)
      else checks.delete(account) // refused or not understood: the next request asks again; the server still judges the old proof
    }, (error) => { checks.delete(account); log(`[unit] Account sandbox: the account server could not be asked: ${error?.message || error}`) })
    checks.set(account, { at: now(), running })
    if (checks.size > 5000) for (const [id, c] of checks) if (now() - c.at > 24 * 60 * MINUTE) { checks.delete(id); proofs.delete(id) }
  }

  const expected = Buffer.from(`Bearer ${token}`)
  const server = http.createServer((req, res) => {
    const reply = (status: number, body: object): void => {
      if (res.headersSent || res.destroyed) return
      const data = Buffer.from(JSON.stringify(body))
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length, 'Cache-Control': 'no-store' }); res.end(data)
    }
    void (async () => {
      const given = Buffer.from(String(req.headers.authorization || ''))
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401, { code: 'RELAY_CREDENTIAL', detail: 'not the engine' })
      const path = PATHS.exec(req.url || '')?.[1]
      if (req.method !== 'POST' || !path) return reply(404, { code: 'RELAY_ROUTE', detail: 'no such call' })
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) { size += (c as Buffer).length; if (size > MAX_BYTES) return reply(413, { code: 'TOO_LARGE', detail: 'request too large' }); chunks.push(c as Buffer) }
      let body: any
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return reply(400, { code: 'RELAY_BODY', detail: 'not JSON' }) }
      if (!body || typeof body !== 'object' || typeof body.user !== 'string') return reply(400, { code: 'RELAY_BODY', detail: 'user is required' })
      delete body.proof
      if (NEEDS_PROOF.has(path)) {
        await checks.get(body.user)?.running // the visitor's own request may have started the exchange a moment ago
        const held = proofs.get(body.user)
        if (held && held.expiresAt > now()) body.proof = held.proof
      }
      const answer = await call(path, body, undefined, timeoutMs)
      reply(answer.status, answer.body)
    })().catch((error) => { log(`[unit] Account sandbox: a call to the account server failed: ${error?.message || error}`); reply(502, { code: 'UNREACHABLE', detail: 'the account server did not answer' }) })
  })
  await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); done() }) })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token, seen, close: async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())) } }
}
