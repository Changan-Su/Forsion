/** Account authority that verifies Forsion logins with a Forsion server reached over HTTPS.
 * A public Unit that does not run the server in-process uses this instead of a backend plugin. */
import { createHash } from 'node:crypto'
import type { BackendAccount, BackendIdentity } from './backendTypes'

export interface RemoteAccountConfig {
  /** Origin of the Forsion server that owns the accounts, e.g. https://api.example.com. No path. */
  origin: string
  /** Optional sign-in page on another public entry of the same operator. Visitors without a login
   *  are sent there and come back with a one-time handoff code (see the web account adapter). */
  loginVia?: string
}

export interface RemoteAccountOptions extends RemoteAccountConfig {
  timeoutMs?: number
  /** How long a verified identity is reused. Revocation takes up to this long to apply. */
  cacheMs?: number
  maxEntries?: number
  fetch?: typeof fetch
  now?: () => number
  /** The Unit's device credential (the one model tickets use), when it has one: identity lookups then also carry
   *  X-Unit-Id / X-Unit-Secret, so the account service knows which Unit asks. reload re-reads it (after a 401). Never throws. */
  deviceCredential?: (options?: { reload?: boolean }) => Promise<{ unitId: string; unitSecret: string } | null>
}

/** Why the last lookup of a token answered "no identity", when the account service said more than "signed out". */
export type AccessRefusal = 'ACCESS_STOPPED'
const refusalReaders = new WeakMap<object, (token: string, purpose?: 'administration') => AccessRefusal | null>()
/**
 * Only for a token whose resolve() just returned null: 'ACCESS_STOPPED' when the account service answered that this
 * account's access to this Unit is stopped (403 `{ code: "ACCESS_STOPPED" }`), else null. Kept beside resolve() so the
 * BackendAccount contract plugins implement stays as it is; other authorities never report a refusal.
 */
export function accessRefusal(account: unknown, token: string, purpose?: 'administration'): AccessRefusal | null {
  return account && typeof account === 'object' ? refusalReaders.get(account)?.(token, purpose) ?? null : null
}
const STOPPED = Symbol('access stopped')

/** Thrown when the account service cannot answer. Callers must not treat it as "signed out". */
export class RemoteAccountUnavailable extends Error {}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function checkedOrigin(value: unknown, what: string): URL {
  if (typeof value !== 'string') throw new Error(`${what} must be a URL`)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${what} must be a URL`) }
  // Plain HTTP only for a server on this machine (development and tests).
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new Error(`${what} must use HTTPS`)
  if (url.username || url.password || url.search || url.hash) throw new Error(`${what} must not carry credentials, a query or a fragment`)
  if (!LOOPBACK.has(url.hostname) && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname)) throw new Error(`${what} must name a plain host`)
  return url
}

export function validateRemoteAccount(config: unknown): RemoteAccountConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('remoteAccount must be an object')
  const { origin, loginVia } = config as Record<string, unknown>
  const server = checkedOrigin(origin, 'remoteAccount.origin')
  if (server.pathname !== '/') throw new Error('remoteAccount.origin must be an origin without a path')
  const result: RemoteAccountConfig = { origin: server.origin }
  if (loginVia !== undefined) result.loginVia = checkedOrigin(loginVia, 'remoteAccount.loginVia').href
  return result
}

const isText = (value: unknown, max = 256): value is string => typeof value === 'string' && value.length > 0 && value.length <= max

/** Only the fields a Unit uses, copied from a server reply; anything else is dropped. */
function parseIdentity(body: unknown): BackendIdentity | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  if (!isText(b.userId) || !isText(b.username) || !isText(b.role, 64)) return null
  const identity: BackendIdentity = { userId: b.userId, username: b.username, role: b.role }
  for (const key of ['tenantId', 'workspaceId', 'adminAccessRole'] as const) if (isText(b[key])) identity[key] = b[key] as string
  if (Array.isArray(b.adminPermissions) && b.adminPermissions.every((p) => isText(p, 128))) identity.adminPermissions = [...b.adminPermissions as string[]]
  return identity
}

export function createRemoteAccount(options: RemoteAccountOptions): Required<Pick<BackendAccount, 'metadata'>> & BackendAccount & { loginVia?: string } {
  const { origin, loginVia } = validateRemoteAccount(options)
  const timeoutMs = options.timeoutMs ?? 8000
  const cacheMs = options.cacheMs ?? 30_000
  const maxEntries = options.maxEntries ?? 2000
  const doFetch = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const cache = new Map<string, { identity: BackendIdentity; expires: number }>()
  const pending = new Map<string, Promise<BackendIdentity | null>>()
  // The refusal behind the latest null answer per lookup key. Bounded like the cache; replaced by every later answer.
  const refusals = new Map<string, AccessRefusal>()
  const keyOf = (token: string, purpose: 'administration' | undefined) => createHash('sha256').update(`${purpose || ''}\0${token}`).digest('hex')
  const credentialOf = async (reload = false) => {
    try { return await options.deviceCredential?.({ reload }) ?? null } catch { return null }
  }

  // One lookup may serve several callers, so it runs under its own deadline, not any one caller's signal.
  async function ask(token: string, purpose: 'administration' | undefined): Promise<BackendIdentity | null | typeof STOPPED> {
    const url = new URL('/api/auth/unit-identity', origin)
    if (purpose) url.searchParams.set('purpose', purpose)
    const send = (credential: { unitId: string; unitSecret: string } | null) => doFetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(credential ? { 'X-Unit-Id': credential.unitId, 'X-Unit-Secret': credential.unitSecret } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    let response: Response
    try {
      const credential = await credentialOf()
      response = await send(credential)
      if (response.status === 401 && credential) {
        // The host may have rotated the credential since it was read: once, and only with a changed one.
        const again = await credentialOf(true)
        if (again && (again.unitId !== credential.unitId || again.unitSecret !== credential.unitSecret)) {
          await response.body?.cancel().catch(() => {})
          response = await send(again)
        }
      }
    } catch (error) {
      throw new RemoteAccountUnavailable(`Account service unreachable: ${error instanceof Error ? error.message : String(error)}`)
    }
    // Only an explicit refusal means "not signed in". Anything else keeps the visitor's login intact.
    if (response.status === 403) {
      const body = await response.json().catch(() => null) as { code?: unknown } | null
      return body?.code === 'ACCESS_STOPPED' ? STOPPED : null
    }
    if (response.status === 401) { await response.body?.cancel(); return null }
    if (response.status !== 200) { await response.body?.cancel(); throw new RemoteAccountUnavailable(`Account service answered ${response.status}`) }
    const identity = parseIdentity(await response.json().catch(() => null))
    if (!identity) throw new RemoteAccountUnavailable('Account service sent an unreadable identity')
    return identity
  }

  const account: Required<Pick<BackendAccount, 'metadata'>> & BackendAccount & { loginVia?: string } = {
    metadata: { apiBase: '/api', loginPath: '/auth' },
    ...(loginVia ? { loginVia } : {}),
    async resolve(token, opts = {}) {
      opts.signal?.throwIfAborted()
      // Bearer values are header-safe by construction; anything else is not a Forsion token.
      if (!/^[\x21-\x7e]{1,8192}$/.test(token)) return null
      const purpose = opts.purpose === 'administration' ? 'administration' : undefined
      const key = keyOf(token, purpose)
      const hit = cache.get(key)
      if (hit && hit.expires > now() && !opts.fresh) return structuredClone(hit.identity)
      if (hit) cache.delete(key)
      // Concurrent requests with one token share one lookup; the caller's own signal still applies.
      // A fresh re-check never joins a lookup that started before it.
      let job = opts.fresh ? undefined : pending.get(key)
      if (!job) {
        job = ask(token, purpose).then((answer) => {
          refusals.delete(key)
          if (answer === STOPPED) {
            if (refusals.size >= maxEntries) refusals.delete(refusals.keys().next().value!)
            refusals.set(key, 'ACCESS_STOPPED')
            return null
          }
          const identity = answer
          if (identity && cacheMs > 0) {
            if (cache.size >= maxEntries) cache.delete(cache.keys().next().value!)
            cache.set(key, { identity, expires: now() + cacheMs })
          }
          return identity
        }).finally(() => { if (pending.get(key) === job) pending.delete(key) })
        pending.set(key, job)
      }
      let result: BackendIdentity | null
      if (!opts.signal) result = await job
      else {
        const signal = opts.signal
        let onAbort: (() => void) | undefined
        try {
          result = await Promise.race([job, new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason)
            signal.addEventListener('abort', onAbort, { once: true })
          })])
        } finally { if (onAbort) signal.removeEventListener('abort', onAbort) }
      }
      return result ? structuredClone(result) : null
    },
  }
  refusalReaders.set(account, (token, purpose) => refusals.get(keyOf(token, purpose === 'administration' ? 'administration' : undefined)) ?? null)
  return account
}

/** A single operation, never an owner login, plugin credential or reusable account session. */
export interface MemberAuthority {
  origin: string
  unitId: string
  credential: (signal: AbortSignal) => Promise<{ unitId: string; unitSecret: string } | null>
}
export const MEMBER_ACCESS_FEATURE = 'member-access-v1'

export function createMemberResolver({ origin, unitId, credential }: MemberAuthority) {
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(unitId) || typeof credential !== 'function') throw new Error('Invalid member authority')
  const url = new URL(`/api/units/${unitId}/member-identity`, validateRemoteAccount({ origin }).origin)
  return async (ticket: string, expectedUser: string, access: 'read' | 'write', signal?: AbortSignal, onModel?: (ticket: string) => void, selection?: { item: string; plugin: string; version: string }, uiPlan = false) => {
    if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket) ||
        typeof expectedUser !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(expectedUser) ||
        (access !== 'read' && access !== 'write')) return null
    signal?.throwIfAborted()
    const deadline = AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])])
    try {
      // Stop waiting even if a storage adapter has no native cancellation.
      let abort!: () => void
      const cancelled = new Promise<never>((_, reject) => { abort = () => reject(deadline.reason) })
      deadline.addEventListener('abort', abort, { once: true })
      const device = await Promise.race([Promise.resolve().then(() => credential(deadline)), cancelled])
        .finally(() => deadline.removeEventListener('abort', abort))
      deadline.throwIfAborted()
      if (!device || device.unitId !== unitId || !device.unitSecret) throw new RemoteAccountUnavailable()
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Unit-Secret': device.unitSecret },
        body: JSON.stringify({ ticket, selection, ...(uiPlan && { uiPlan }) }),
        signal: deadline,
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403) return null
        throw new RemoteAccountUnavailable()
      }
      const body = await response.json() as Record<string, unknown>
      deadline.throwIfAborted()
      if (body.version !== 1 || body.unit !== unitId || body.userId !== expectedUser || body.access !== access) return null
      if (onModel && typeof body.modelTicket === 'string' && body.modelTicket.length <= 8192 &&
          /^[\w-]+\.[\w-]+\.[\w-]+$/.test(body.modelTicket)) {
        // The authenticated authority supplies the ticket. Reject mismatched envelopes before dispatch.
        const grant = JSON.parse(Buffer.from(body.modelTicket.split('.')[1], 'base64url').toString())
        if (grant.userId === expectedUser && grant.unit === unitId && grant.memberSession &&
            grant.aud === 'forsion:model-ticket' && grant.scope === (access === 'write' ? 'model-ticket' : 'member-model-list') &&
            Number.isSafeInteger(grant.exp) && grant.exp * 1000 > Date.now() + 5000) onModel(body.modelTicket)
      }
      return { userId: expectedUser, access,
        uiGrants: Array.isArray(body.uiGrants) ? body.uiGrants as import('./memberUi').Grant[] : undefined,
        ...(body.operator === true && (!selection || body.releaseApproved === true) && { operator: true }),
        ...(access === 'write' && body.paid === true && { paid: true }),
        ...(typeof body.schedule === 'string' && /^[0-9a-f]{64}$/.test(body.schedule) && { schedule: body.schedule }) }
    } catch {
      signal?.throwIfAborted()
      throw new RemoteAccountUnavailable('Member authority unavailable')
    }
  }
}

/** Validate a stored schedule with its issuing authority before each dispatch. */
export function remoteScheduleGrant({ unitId, origin, credential }: MemberAuthority) {
  const url = new URL('/api/units/' + unitId + '/member-schedule', validateRemoteAccount({ origin }).origin)
  return async (user: string, stamp: string, signal: AbortSignal) => {
    const device = await credential(signal)
    if (!device?.unitSecret || device.unitId !== unitId) return false
    const reply = await fetch(url, { method: 'POST', signal, redirect: 'error', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-Unit-Secret': device.unitSecret },
      body: JSON.stringify({ user, stamp }) })
    return scheduleGrant(reply, user, unitId, stamp)
  }
}

/** A notification grant is empty. Only accept model tickets for this exact clock. */
export async function scheduleGrant(response: Response, user: string, unit: string, stamp: string): Promise<boolean | string> {
  if (response.status !== 200) { await response.body?.cancel(); return response.status === 204 }
  const raw = (await response.json())?.ticket
  if (typeof raw !== 'string' || raw.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(raw)) return false
  const p = JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString())
  return p?.userId === user && p.unit === unit && p.schedule === stamp && p.aud === 'forsion:model-ticket' &&
    p.scope === 'model-ticket' && Number.isSafeInteger(p.exp) && p.exp * 1000 > Date.now() + 5000 ? raw : false
}
