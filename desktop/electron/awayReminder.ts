import type { PendingPromptWire } from './approvalDelivery'

const MIN_WAIT = 60_000
const MAX_AWAKE = 300_000
const COOLDOWN = 30 * 60_000
const POLL = 10_000

type Prompt = Pick<PendingPromptWire, 'id' | 'sessionId' | 'remote' | 'channel' | 'createdAt'>
interface Waiting { sessionId: string; since: number; reminded: boolean }
interface Notice { count: number; deviceName: string; locale: 'zh' | 'en'; hasPhone: boolean }
interface State { enabled: boolean; available: boolean }
interface Deps {
  status(): Promise<State | 'unsupported'>
  send(body: Notice): Promise<boolean | 'unsupported'>
  idleSeconds(): number
  isLocked(): boolean
  hasPhone(): Promise<boolean>
  deviceName(): Promise<string>
  locale(): Notice['locale']
  force(key: string, on: boolean): void
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (id: unknown) => void
}

export function noticeClient(getEngine: () => { url: string | null; token: string }, request = fetch): Pick<Deps, 'status' | 'send'> {
  const call = async (body?: Notice) => {
    const { url, token } = getEngine()
    if (!url) throw new Error('Engine offline')
    const response = await request(`${url}/agent/channels/owner-notice`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(body ? 60_000 : 5_000),
    })
    if (response.status === 404) return 'unsupported'
    if (!response.ok) throw new Error('Reminder unavailable')
    return response.json()
  }
  return {
    status: () => call(),
    send: async (body) => {
      const r = await call(body)
      return r === 'unsupported' ? r : r?.ok === true
    },
  }
}

/** Only unsent local prompts keep the clock running. A stream gap preserves their ages and receipts. */
export function createAwayReminder(d: Deps) {
  const now = d.now ?? Date.now
  const set = d.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clear = d.clearTimeout ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
  const waiting = new Map<string, Waiting>()
  let connected = false
  let unsupported = false
  let lockedSince: number | null = null
  let lastSent: number | null = null
  /** A failed send may still have arrived, so attempts back off (1, 2, 4… up to 30 minutes) instead of repeating on every check. */
  let failures = 0
  let retryAt = 0
  let checkGap = false
  let timer: unknown = null
  let deadline: unknown = null
  let awake = false
  let checking = false
  let revision = 0
  let engine = 0

  const fresh = () => [...waiting.values()].filter(p => !p.reminded)
  function force(on: boolean) {
    if (awake === on) return
    awake = on
    d.force('away-reminder', on)
  }
  function keepUntilExpiry(available: boolean) {
    if (deadline !== null) clear(deadline)
    deadline = null
    const end = fresh().reduce((max, p) => Math.max(max, p.since + MAX_AWAKE), 0)
    const ms = end - now()
    force(available && ms > 0)
    // Even a hung send or status read cannot extend the five minutes.
    if (awake) deadline = set(() => { deadline = null; force(false) }, ms)
  }

  function idleTime(): number | null {
    try {
      const idle = d.idleSeconds()
      return Number.isFinite(idle) && idle >= 0 ? idle : null
    } catch { return null } // Lock events are independent evidence.
  }
  function isAway(idle = idleTime()): boolean {
    return (lockedSince !== null && now() - lockedSince >= MIN_WAIT) || (idle !== null && idle >= 180)
  }
  function away(): boolean {
    const idle = idleTime()
    if (lockedSince === null && idle !== null) {
      // Input may have happened while there were no pending prompts and no timer.
      if (idle < 180 || (checkGap && lastSent !== null && now() - idle * 1000 > lastSent + 1000)) lastSent = null
      checkGap = false
    }
    return isAway(idle)
  }
  function active() {
    return connected && !unsupported && !d.isLocked() && fresh().length > 0
  }
  function due() {
    return away() && now() >= retryAt && (lastSent === null || now() - lastSent >= COOLDOWN)
      && fresh().some(p => now() - p.since >= MIN_WAIT)
  }

  async function check() {
    if (checking || !active()) return
    checking = true
    const version = revision
    const generation = engine
    let disabled = false
    try {
      const state = await d.status()
      if (generation !== engine) return
      if (state === 'unsupported') { unsupported = true; return }
      if (version !== revision || !active()) return
      disabled = state?.enabled === false
      const available = state?.enabled === true && state.available === true
      keepUntilExpiry(available)
      if (!available || !due()) return
      const [hasPhone, deviceName] = await Promise.all([d.hasPhone().catch(() => false), d.deviceName()])
      if (generation !== engine || !active() || !due()) return // the engine checks the switch again before it sends
      const batch = [...waiting.values()]
      const count = new Set(batch.map(p => p.sessionId)).size
      const sentAt = now()
      let ok: boolean | 'unsupported' = false
      try {
        ok = await d.send({ count, deviceName, locale: d.locale(), hasPhone })
      } finally {
        retryAt = now() + Math.min(COOLDOWN, MIN_WAIT * 2 ** failures++)
      }
      if (generation !== engine) return
      if (ok === 'unsupported') unsupported = true
      if (ok === true) {
        lastSent = sentAt
        failures = retryAt = 0
        for (const p of batch) p.reminded = true
        keepUntilExpiry(false)
      }
    } catch {
      keepUntilExpiry(false)
    } finally {
      checking = false
      if (!active() || disabled && revision === version) { checkGap = true; keepUntilExpiry(false) }
      else if (revision !== version) void check()
      else timer = set(() => { timer = null; void check() }, POLL)
    }
  }

  function refresh() {
    revision++
    if (timer !== null) clear(timer)
    timer = null
    if (!active()) { checkGap = true; keepUntilExpiry(false); return }
    if (awake) keepUntilExpiry(true)
    void check()
  }
  return {
    /** The same answer the reminder uses, without touching its state. */
    isAway: () => isAway(),
    pending(items: Prompt[] | null) {
      connected = items !== null
      if (items) {
        const ids = new Set<string>()
        for (const item of items) {
          if (item.remote || item.channel || !item.sessionId?.trim()) continue
          ids.add(item.id)
          const at = Date.parse(item.createdAt)
          if (!waiting.has(item.id)) waiting.set(item.id, {
            sessionId: item.sessionId, since: Number.isFinite(at) ? Math.min(at, now()) : now(), reminded: false,
          })
        }
        for (const id of waiting.keys()) if (!ids.has(id)) waiting.delete(id)
        if (!fresh().length) failures = retryAt = 0
      }
      refresh()
    },
    screen(locked: boolean) {
      if (locked) lockedSince ??= now()
      else {
        lockedSince = null
        if (lastSent !== null) away()
      }
      refresh()
    },
    settingsChanged() { failures = retryAt = 0; keepUntilExpiry(false); refresh() },
    refresh,
    stop() {
      engine++
      connected = unsupported = false
      failures = retryAt = 0
      waiting.clear()
      refresh()
    },
  }
}
