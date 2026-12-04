// This is a device transport choice. Account identity, provider URLs and storage keys stay canonical.
export const serviceIds = ['chat', 'tts', 'catalog', 'market', 'connect', 'vault'] as const
export type CloudService = typeof serviceIds[number]
export type ApiService = Exclude<CloudService, 'vault'>
export type RoutePreference = 'auto' | 'direct' | 'hk'
export type RouteNode = 'direct' | 'hk' | 'offline'
export const canonicalCloud = 'https://api.forsion.net'
export const hongKongCloud = 'https://ai2.forsion.net'
export const serviceEdge = hongKongCloud + '/forsion-service-relay/edge'
export const serviceStatus = hongKongCloud + '/forsion-service-relay/v1/status'
export const probePaths: Record<ApiService, string> = {
  chat: '/api/models?type=llm', tts: '/api/models?type=tts', catalog: '/api/models',
  market: '/api/market/items', connect: '/api/connect/store',
}
export const routeLifetime = 180_000
export interface RouteReading {
  direct: number | null
  hk: number | null
  pairs: number
  hkWins: number
}
export interface ServiceRouteState {
  preferences: Partial<Record<CloudService, RoutePreference>>
  readings: Partial<Record<ApiService, RouteReading>>
  measuredAt: number
}
export const validPreference = (v: unknown): v is RoutePreference => v === 'auto' || v === 'direct' || v === 'hk'

export function selectNode(pref: RoutePreference, reading?: RouteReading): RouteNode {
  if (!reading) return pref === 'hk' ? 'hk' : 'direct'
  if (reading.direct === null) return reading.hk === null ? 'offline' : 'hk'
  if (reading.hk === null || pref === 'direct') return 'direct'
  if (pref === 'hk') return 'hk'
  return reading.pairs >= 6 && reading.hkWins >= reading.pairs * .7 &&
    reading.direct - reading.hk >= Math.max(50, reading.direct * .15) ? 'hk' : 'direct'
}

export function routedService(url: URL, method: string): ApiService | undefined {
  if (url.origin !== canonicalCloud || url.username || url.password || url.hash) return
  const p = url.pathname
  if (method === 'POST') {
    if (/^\/api\/brain\/llm\/(build-and-stream|build-payload|resolve|stream)$/.test(p)) return 'chat'
    if (p === '/api/brain/tts') return 'tts'
  }
  if (method !== 'GET') return
  if (p === '/api/models' || p === '/api/brain/models') return 'catalog'
  if (p === '/api/connect/store') return 'connect'
  if (p === '/api/market/items' || /^\/api\/market\/items\/[\w.-]+(?:\/(versions|comments|install))?$/.test(p)) return 'market'
}

// Admission is anonymous, short lived, and shared by simultaneous calls in this process.
const admissionCache = new WeakMap<typeof fetch, { until: number; result: Promise<boolean> }>()
export function admittedServiceRelay(transport: typeof fetch = fetch): Promise<boolean> {
  const old = admissionCache.get(transport)
  if (old && Date.now() < old.until) return old.result
  const result = (async () => {
    try {
      const r = await transport(serviceStatus, { redirect:'error', signal:AbortSignal.timeout(3000) })
      if (!r.ok || r.headers.get('X-Forsion-Service-Relay') !== 'hk-api-v1') { await r.body?.cancel(); return false }
      const body = await r.json() as { node?: unknown; ready?: unknown } | null
      return body?.node === 'hong-kong' && body.ready === true
    } catch { return false }
  })()
  admissionCache.set(transport, { until:Date.now() + 10_000, result })
  return result
}

const failures = new WeakMap<typeof fetch, Map<ApiService, number>>()
function coolDown(transport: typeof fetch, service: ApiService) {
  const until = failures.get(transport) ?? new Map<ApiService, number>()
  until.set(service, Date.now() + 30_000)
  failures.set(transport, until)
}

export async function fetchCloudRoute(input: string, init: RequestInit, read: () => Promise<ServiceRouteState | undefined>,
  transport: typeof fetch = fetch): Promise<Response> {
  const url = new URL(input)
  const service = routedService(url, (init.method || 'GET').toUpperCase())
  if (!service) return transport(input, init)
  const state = await read()
  if (!state) return transport(input, init)
  const fresh = Date.now() >= state.measuredAt && Date.now() - state.measuredAt < routeLifetime
  const pref = state.preferences[service] ?? 'auto'
  const reading = fresh ? state.readings[service] : undefined
  const node = pref === 'hk' ? 'hk' : selectNode(pref, reading)
  // Even when both anonymous probes failed, let the canonical request try the recovered service.
  // Paid calls and install receipts are never replayed.
  if (node !== 'hk' || (failures.get(transport)?.get(service) ?? 0) > Date.now()) return transport(input, init)
  const ready = await admittedServiceRelay(transport)
  init.signal?.throwIfAborted()
  if (!ready) return transport(input, init)
  if (pref === 'hk' && reading?.hk === null) {
    try {
      const r = await transport(serviceEdge + probePaths[service], {method:'HEAD',redirect:'error',
        signal: AbortSignal.any([AbortSignal.timeout(3000), ...(init.signal ? [init.signal] : [])])})
      if (!r.ok || r.headers.get('X-Forsion-Relay-Edge') !== 'hk-api-v1') return transport(input, init)
    } catch { init.signal?.throwIfAborted(); return transport(input, init) }
  }
  const retryRead = (init.method ?? 'GET').toUpperCase() === 'GET' && !url.pathname.endsWith('/install')
  let response: Response
  try {
    response = await transport(serviceEdge + url.pathname + url.search, { ...init, redirect: 'error' })
  } catch (error) {
    if (!init.signal?.aborted || init.signal.reason?.name === 'TimeoutError') coolDown(transport, service)
    if (!retryRead || init.signal?.aborted) throw error
    return transport(input, init)
  }
  if (response.status >= 500 || response.status === 408) {
    coolDown(transport, service)
    if (retryRead && !init.signal?.aborted) {
      await response.body?.cancel()
      return transport(input, init)
    }
  }
  return response
}
