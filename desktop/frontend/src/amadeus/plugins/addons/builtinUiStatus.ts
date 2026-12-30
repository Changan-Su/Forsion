import type { BuiltinSurfaceState } from './builtinSurfaces'

interface Report {
  addonId: string
  id: string
  state: BuiltinSurfaceState
}
const local = new Map<string, Report>()
const remote = new Map<string, { seen: number; rules: Report[] }>()
const listeners = new Set<() => void>()
const states = new Set(['attached', 'ambiguous', 'conflict', 'incompatible', 'faulted'])
const interval = 15_000
let channel: BroadcastChannel | undefined
let timer: ReturnType<typeof setInterval> | undefined
let queued = false
let active = 0
let source = ''

export function subscribeBuiltinUiStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function refresh(): void {
  for (const fn of listeners) fn()
}

// Settings can live in another window. Exchange only rule IDs and outcomes, never selectors or page contents.
function publish(): void {
  channel?.postMessage({ source, rules: [...local.values()].filter(r => r.state !== 'pending') })
}

function close(): void {
  clearInterval(timer)
  window.removeEventListener('pagehide', close)
  channel?.postMessage({ source, rules: [] })
  channel?.close()
  channel = undefined
  remote.clear()
}

function connect(): void {
  if (channel || typeof window === 'undefined' || !window.BroadcastChannel) return
  try {
    source = crypto.randomUUID()
    channel = new window.BroadcastChannel('forsion.builtinUi.status.v1')
  } catch { return }
  channel.onmessage = ({ data }) => {
    if (data === 'query') { publish(); return }
    if (!data || typeof data.source !== 'string' || !Array.isArray(data.rules)) return
    const rules: Report[] = data.rules.filter((r: Report) => r && typeof r.id === 'string' &&
      typeof r.addonId === 'string' && states.has(r.state))
    const before = remote.get(data.source)?.rules ?? []
    if (rules.length) remote.set(data.source, { rules, seen: Date.now() })
    else remote.delete(data.source)
    if (JSON.stringify(before) !== JSON.stringify(rules)) refresh()
  }
  channel.postMessage('query')
  window.addEventListener('pagehide', close)
  // A renderer crash need not send pagehide. Expire its reports even when the settings window stays open.
  timer = setInterval(() => {
    publish()
    for (const [key, value] of remote) {
      if (Date.now() - value.seen <= 3 * interval) continue
      remote.delete(key)
      refresh()
    }
  }, interval)
}

// A plug-in may choose to register rules in the main window only. Settings still needs its reports.
export function observeBuiltinUi(): () => void {
  active++
  connect()
  return () => {
    if (--active === 0 && channel) close()
  }
}

export function updateBuiltinUiStatus(hookId: string, report?: Report): void {
  if (report) {
    if (local.get(hookId)?.state === report.state) return
    local.set(hookId, report)
  } else if (!local.delete(hookId)) return
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    publish()
    refresh()
  })
}

function reports(addonId: string): Report[] {
  return [...local.values(), ...[...remote.values()].flatMap(value => value.rules)].filter(r => r.addonId === addonId)
}

export function builtinUiAttached(addonId: string): boolean {
  return reports(addonId).some(r => r.state === 'attached')
}

export function builtinUiIssues(addonId: string) {
  const issues = new Map<string, { id: string; reason: Exclude<BuiltinSurfaceState, 'attached' | 'pending'> }>()
  for (const { id, state } of reports(addonId)) {
    if (state !== 'attached' && state !== 'pending') issues.set(JSON.stringify([id, state]), { id, reason: state })
  }
  return [...issues.values()]
}
