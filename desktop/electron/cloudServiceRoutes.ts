import { readFile } from 'node:fs/promises'
import { createSerialQueue, writePrivateJson } from './configWrite'
import {
  canonicalCloud, serviceEdge, admittedServiceRelay, probePaths, serviceIds, validPreference,
  type ApiService, type CloudService, type RoutePreference, type RouteReading, type ServiceRouteState,
} from '../../tangu-agent/src/contracts/cloudServiceRoutes'

const median = (values: number[]): number | null => {
  if (!values.length) return null
  const v = [...values].sort((a,b) => a-b), half = Math.floor(v.length / 2)
  return Math.round(v.length % 2 ? v[half] : (v[half-1] + v[half]) / 2)
}

export class CloudServiceRoutes {
  private state: ServiceRouteState = { preferences: {}, readings: {}, measuredAt: 0 }
  private readonly queue = createSerialQueue()
  private pending?: Promise<void>
  private readonly loaded: Promise<void>
  constructor(private readonly file: string, private readonly active: () => boolean | Promise<boolean>, private readonly transport = fetch) {
    this.loaded = this.load()
  }
  private async load() {
    try {
      const stored = JSON.parse(await readFile(this.file, 'utf8'))
      if (Number.isFinite(stored.measuredAt) && stored.measuredAt <= Date.now()) {
        for (const id of Object.keys(probePaths) as ApiService[]) {
          const r = stored.readings?.[id]
          if (r && [r.direct, r.hk].every(n => n === null || (Number.isFinite(n) && n >= 0)) &&
              Number.isSafeInteger(r.pairs) && Number.isSafeInteger(r.hkWins)) this.state.readings[id] = r
        }
        this.state.measuredAt = stored.measuredAt
      }
      for (const id of serviceIds) {
        if (validPreference(stored.preferences?.[id])) this.state.preferences[id] = stored.preferences[id]
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[cloud-routes] Could not read device preferences') }
  }
  async get() { await this.loaded; return this.state }
  async set(id: CloudService, pref: RoutePreference) {
    if (!serviceIds.includes(id) || !validPreference(pref)) throw new Error('Invalid route preference')
    await this.loaded
    return this.queue(async () => {
      const next = { ...this.state, preferences: { ...this.state.preferences, [id]:pref } }
      await writePrivateJson(this.file, next)
      this.state = next
      return next
    })
  }
  startAutomatic(profile: { isPackaged: boolean; harness: boolean; sandbox: boolean; customProfile: boolean }) {
    // Isolated test profiles each own a main process and would otherwise all
    // probe the same cloud from the same network. Manual refresh stays available.
    if (!profile.isPackaged || profile.harness || profile.sandbox || profile.customProfile) return
    const run = () => this.refresh().catch(err => console.warn('[cloud-routes]', String(err)))
    void run()
    const timer = setInterval(run, 120_000)
    timer.unref()
    return () => clearInterval(timer)
  }
  private async time(origin: string, path: string): Promise<number | null | 'limited'> {
    const start = performance.now()
    try {
      const r = await this.transport(origin + path, { method:'HEAD', redirect:'error', signal:AbortSignal.timeout(3500) })
      if (r.status === 429) return 'limited'
      if (!r.ok || !r.headers.get('content-type')?.includes('application/json') ||
          (origin === serviceEdge && r.headers.get('X-Forsion-Relay-Edge') !== 'hk-api-v1')) return null
      return Math.round(performance.now() - start)
    } catch { return null }
  }
  private async measure() {
    if (!await this.active()) return
    const available = await admittedServiceRelay(this.transport)
    const readings: ServiceRouteState['readings'] = {}
    // One pair at a time. HEAD probes never run inference or duplicate a user request.
    for (const id of Object.keys(probePaths) as ApiService[]) {
      const direct: number[] = [], hk: number[] = [], pairedDirect: number[] = [], pairedHk: number[] = []
      let wins = 0
      for (let i=0; i<(available ? 6 : 1); i++) {
        const [a,b] = await Promise.all([this.time(canonicalCloud, probePaths[id]),
          available ? this.time(serviceEdge, probePaths[id]) : null])
        // A quota response says nothing about latency. Stop this round without
        // overwriting the last complete measurements or extending their lifetime.
        if (a === 'limited' || b === 'limited') return
        if (a !== null) direct.push(a)
        if (b !== null) hk.push(b)
        if (a !== null && b !== null) { pairedDirect.push(a); pairedHk.push(b); if (b<a) wins++ }
        // Allow a second attempt to determine availability. After that a
        // missed pair or two direct wins rule out six pairs with five HK wins.
        if (i >= 1 && (pairedDirect.length < i + 1 || pairedDirect.length - wins >= 2)) break
      }
      const reading: RouteReading = { direct:median(pairedDirect.length ? pairedDirect : direct),
        hk:median(pairedHk.length ? pairedHk : hk), pairs:pairedDirect.length, hkWins:wins }
      readings[id] = reading
    }
    await this.queue(async () => {
      const next = { ...this.state, readings, measuredAt:Date.now() }
      await writePrivateJson(this.file, next)
      this.state = next
    })
  }
  async refresh() {
    await this.loaded
    this.pending ??= this.measure().finally(() => { this.pending = undefined })
    await this.pending
    return this.state
  }
}
