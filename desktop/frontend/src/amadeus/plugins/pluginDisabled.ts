/** Disabled plug-ins share a single preference. An unreadable list can neither authorize a deep change
 *  nor be replaced with the defaults for a new installation. */
const DISABLED_KEY = 'amadeus.plugins.disabled'
export function readDisabledPreference(): string[] | null {
  try {
    const raw = localStorage.getItem(DISABLED_KEY)
    const ids = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(ids) && ids.every(v => typeof v === 'string') ? ids : null
  } catch { return null }
}

// Merge only the requested change. Storage events can lag behind another window's write.
export function editDisabled(id: string | readonly string[], disabled: boolean, requireWrite = false): { ids: string[]; changed: boolean } | null {
  const latest = readDisabledPreference()
  if (!latest) return null
  const ids = typeof id === 'string' ? [id] : id
  const next = disabled ? [...latest, ...ids.filter(x => !latest.includes(x))] : latest.filter(x => !ids.includes(x))
  const changed = next.length !== latest.length
  try {
    // An explicit restart must have a writable preference even when the preceding stop was local.
    if (changed || requireWrite) localStorage.setItem(DISABLED_KEY, JSON.stringify(next))
    return { ids: next, changed }
  } catch { return null }
}
