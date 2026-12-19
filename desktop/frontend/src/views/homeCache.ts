// Last text read from a human or Muse home file, so entering Home can paint the
// previous layout at once while the engine boots. Display only: nothing here is
// ever used as a write base or a version for saving.
import type { HomeOwner } from '../services/backendService'

export type HomeCacheEntry = { text: string; version: string; tag: string }

// No in-memory copy: another window may have dropped or replaced the entry.
const PREFIX = 'forsion.home.cache.'

/** Empty key = not cacheable (agent boards and anything that is not a human / Muse home file). */
export function homeCacheKey(account: string, vault: string, owner: HomeOwner, slug: string | undefined, name: string) {
  if (slug || (owner !== 'human' && owner !== 'muse')) return ''
  return PREFIX + JSON.stringify([account, vault, owner, name])
}

/** Unreadable or malformed = no cache. */
export function readHomeCache(key: string): HomeCacheEntry | undefined {
  if (!key) return undefined
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.text === 'string' && typeof value.version === 'string' && typeof value.tag === 'string') {
      return { text: value.text, version: value.version, tag: value.tag }
    }
  } catch { /* Treat as missing. */ }
  return undefined
}

export function writeHomeCache(key: string, entry: HomeCacheEntry) {
  if (!key) return
  try { localStorage.setItem(key, JSON.stringify(entry)) } catch { /* Quota or private mode: just no cache. */ }
}

export function dropHomeCache(key: string) {
  if (!key) return
  try { localStorage.removeItem(key) } catch { /* Ignore. */ }
}
