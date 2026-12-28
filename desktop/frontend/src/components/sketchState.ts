/** Local presentation state only: never sent to the model or exposed to another card. */
export const SKETCH_STATE_LIMIT = 16_384
const STORAGE_KEY = 'forsion_sketch_state_v1'
const MAX_ENTRIES = 48
type Entry = { key: string; state: unknown }

export function serializeSketchState(value: unknown): string | undefined {
  try {
    const json = JSON.stringify(value)
    return json && new TextEncoder().encode(json).length <= SKETCH_STATE_LIMIT ? json : undefined
  } catch { return undefined }
}

/** Include source identity so a regenerated card never inherits an incompatible snapshot. */
export function sketchStateKey(scope: string, callId: string, html: string): string {
  let hash = 2166136261
  for (let i = 0; i < html.length; i++) hash = Math.imul(hash ^ html.charCodeAt(i), 16777619)
  return JSON.stringify([scope, callId, html.length, hash >>> 0])
}

// The wire name and the stored name denote the same API. Chat trims the HTML before rendering.
export function widgetSketchKey(id: string, html: string): string {
  return sketchStateKey('widget', id, html.trim().replaceAll('forsionSketch', 'forsionIntelligentUi'))
}

function entries(storage: Storage): Entry[] {
  const raw = storage.getItem(STORAGE_KEY)
  if (raw == null) return []
  if (raw.length > SKETCH_STATE_LIMIT * (MAX_ENTRIES + 4)) throw new Error('Oversized card storage')
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('Unreadable card storage')
  return parsed.filter((e): e is Entry =>
    !!e && typeof e.key === 'string' && e.key.length < 2048 && serializeSketchState(e.state) !== undefined,
  ).slice(-MAX_ENTRIES)
}

export function readSketchState(key: string, previous?: string): unknown {
  try {
    const all = entries(localStorage)
    const found = all.find(e => e.key === key) ?? (previous ? all.find(e => e.key === previous) : undefined)
    return found?.state ?? null
  } catch { return null }
}

/** Copy a pre-widget snapshot only if this card has no shared value, including an explicit null. */
export function adoptSketchState(key: string, previous: string): void {
  try {
    const all = entries(localStorage)
    if (all.some(e => e.key === key)) return
    const old = all.find(e => e.key === previous)
    if (old) saveSketchState(key, old.state)
  } catch { /* Leave unreadable storage alone. */ }
}

/** Another open copy may have saved since this iframe loaded. Never replace its changes from a stale snapshot. */
export function saveSketchState(key: string, value: unknown, expected?: string): boolean {
  const json = serializeSketchState(value)
  if (!json || key.length >= 2048) return false
  try {
    const all = entries(localStorage)
    if (expected !== undefined) {
      const current = JSON.stringify(all.find(e => e.key === key)?.state ?? null)
      if (current === json) return true
      if (current !== expected) return false
    }
    const next = all.filter((e) => e.key !== key)
    next.push({ key, state: JSON.parse(json) })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next.slice(-MAX_ENTRIES)))
    return true
  } catch { return false }
}
