import { accountScheduler } from './accountScheduler'
import { validateRemoteAccount } from './remoteAccount'

export function callAccountEngine(root: string, token: string, user: string, path: string, signal: AbortSignal, body?: unknown, modelTicket?: string, verb?: string) {
  const inbox = /^\/agent\/inbox\/[\w-]{1,100}\/(patch|remove)$/.exec(path)
  const method = verb ?? (body === undefined ? 'GET' : !inbox ? 'POST' : inbox[1] === 'patch' ? 'PATCH' : 'DELETE')
  return fetch(root + (inbox ? path.slice(0, path.lastIndexOf('/')) : path), {
    method, signal, redirect: 'error', body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'X-Forsion-User': user, 'Content-Type': 'application/json', ...(modelTicket && { 'X-Forsion-Model-Ticket': modelTicket }) },
  })
}

export const taskPath = (route: string) => /^\/agent\/(?:inbox|special)(?:\/|$)/i.test(route)

export function validTaskRequest(path: string, body?: unknown): boolean {
  if (path.length > 8192 || path.split('?').length > 2) return false
  const [route, query] = path.split('?')
  const write = body !== undefined
  const inbox = route === '/agent/inbox' || route.startsWith('/agent/inbox/')
  const automation = route.startsWith('/agent/special/')
  if (inbox) {
    if (write) {
      if (!/^\/agent\/inbox\/(?:read-all|[\w-]{1,100}\/(?:patch|remove))$/.test(path) ||
          !body || typeof body !== 'object' || Array.isArray(body)) return false
    } else {
      if (route !== '/agent/inbox' && route !== '/agent/inbox/unread-count') return false
      for (const key of new URLSearchParams(query).keys())
        if (!['filter', 'limit', 'offset', 'projection', 'include'].includes(key)) return false
    }
  } else if (automation) {
    for (const [key, value] of new URLSearchParams(query)) {
      if (!(key === 'limit' && /^\d{1,3}$/.test(value)) && !(key === 'triggerId' && /^[\w-]{1,100}$/.test(value))) return false
    }
    if (write) {
      if (!/^\/agent\/special\/(?:muse\/triggers(?:\/[\w-]{1,100}\/remove)?|automation\/(?:triggers\/[\w-]{1,100}\/fire))$/.test(path) ||
          !body || typeof body !== 'object' || Array.isArray(body)) return false
    } else if (route !== '/agent/special/muse/triggers' && route !== '/agent/special/automation/executions') return false
  } else return false
  return true
}

export function dispatchTask(clock: ReturnType<typeof accountScheduler>, user: string, path: string, body: unknown,
  stamp: string, dispatch: (payload: unknown) => Promise<Response>) {
  if (path !== '/agent/special/muse/triggers' || body === undefined) return dispatch(body)
  return clock.save(user, stamp, () => dispatch({ ...body as object, scheduleStamp: stamp }))
}

type Credential = { unitId: string; unitSecret: string }
type Endpoint = { url: string; token: string }

/** Public visitors have no organization seat. Obtain the account incarnation from the
 * verified login once, then check it with the device authority on every wake. */
export function visitorTasks(dir: string, origin: string, read: () => Promise<Credential | null>,
  lifetime: AbortSignal, endpoint: () => Endpoint | null, changed: (user: string) => void) {
  const url = new URL('/api/units/account-schedule', validateRemoteAccount({ origin }).origin)
  let clock: ReturnType<typeof accountScheduler> | undefined
  let unit = ''
  let verified: Endpoint | undefined
  const ready = () => {
    const live = endpoint()
    return !!verified && live?.url === verified.url && live.token === verified.token
  }
  const authority = async (user: string, signal: AbortSignal, stamp?: string, bearer?: string) => {
    const device = await read()
    if (!device || device.unitId !== unit) throw Error('Device unavailable')
    return fetch(url, { method: 'POST', credentials: 'omit', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'X-Unit-Id': unit, 'X-Unit-Secret': device.unitSecret,
        ...(bearer && { Authorization: 'Bearer ' + bearer }) }, body: JSON.stringify({ user, stamp }) })
  }
  const send = (user: string, path: string, signal: AbortSignal, body?: unknown) => {
    if (!verified || !ready()) throw Error('Account engine unavailable')
    return callAccountEngine(new URL('/_member', verified.url).href, verified.token, user, path, signal, body)
  }
  const refresh = async () => {
    if (ready() || lifetime.aborted) return
    const live = endpoint()
    if (!live) return
    try {
      const device = await read()
      if (!device || (unit && unit !== device.unitId)) return
      const check = await callAccountEngine(new URL('/_member', live.url).href, live.token, 'runtime-check', '/health',
        AbortSignal.any([lifetime, AbortSignal.timeout(3000)]))
      const state = check.ok && await check.json()
      if (state?.mode !== 'multi-account' || state.scheduler !== 'notifications-v1' || lifetime.aborted) return
      const current = endpoint()
      if (!current || current.url !== live.url || current.token !== live.token || (unit && unit !== device.unitId)) return
      unit = device.unitId
      verified = live
      clock ??= accountScheduler(dir, unit, lifetime, async (user, stamp, signal) => {
        const response = await authority(user, signal, stamp)
        await response.body?.cancel()
        return response.status === 204
      }, ready, async (user, stamp, signal) => {
        try { return await send(user, '/agent/special/automation/kick', signal, { stamp }) }
        finally { changed(user) }
      })
    } catch { /* An old engine or a missing credential must not advertise tasks. */ }
  }
  // A restarted plugin can move to a new port without any browser reconnecting.
  const retry = setInterval(() => { void refresh() }, 30000)
  retry.unref()
  lifetime.addEventListener('abort', () => clearInterval(retry), { once: true })
  return { refresh, ready, tick: async () => { await refresh(); await clock?.tick() },
    async request(bearer: string, user: string, path: string, body: unknown, signal: AbortSignal) {
      if (!clock || !ready() || !validTaskRequest(path, body)) return null
      const stop = AbortSignal.any([lifetime, signal, AbortSignal.timeout(10000)])
      let stamp = ''
      if (body !== undefined && path === '/agent/special/muse/triggers') {
        const registration = await authority(user, stop, undefined, bearer)
        if (!registration.ok) { await registration.body?.cancel(); return null }
        stamp = (await registration.json()).stamp
        if (!/^[a-f0-9]{64}$/.test(stamp)) return null
      }
      return dispatchTask(clock, user, path, body, stamp, payload => send(user, path, stop, payload))
    } }
}
