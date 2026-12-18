// Last text read from a human or Muse home file, so entering Home can paint the
// previous layout at once while the engine boots. Display only: nothing here is
// ever used as a write base or a version for saving.
import type { HomeOwner } from '../services/backendService'

export type HomeCacheEntry = { text: string; version: string; tag: string }

const PREFIX = 'forsion.home.cache.'
const memory = new Map<string, HomeCacheEntry>()

/** Empty key = not cacheable (agent boards and anything that is not a human / Muse home file). */
export function homeCacheKey(account: string, vault: string, owner: HomeOwner, slug: string | undefined, name: string) {
  if (slug || (owner !== 'human' && owner !== 'muse')) return ''
  return PREFIX + JSON.stringify([account, vault, owner, name])
}

/** Unreadable or malformed = no cache. */
export function readHomeCache(key: string): HomeCacheEntry | undefined {
  if (!key) return undefined
  const hit = memory.get(key)
  if (hit) return hit
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.text === 'string' && typeof value.version === 'string' && typeof value.tag === 'string') {
      const entry = { text: value.text, version: value.version, tag: value.tag }
      memory.set(key, entry)
      return entry
    }
  } catch { /* Treat as missing. */ }
  return undefined
}

export function writeHomeCache(key: string, entry: HomeCacheEntry) {
  if (!key) return
  memory.set(key, entry)
  try { localStorage.setItem(key, JSON.stringify(entry)) } catch { /* Quota or private mode: memory copy is enough. */ }
}

export function dropHomeCache(key: string) {
  if (!key) return
  memory.delete(key)
  try { localStorage.removeItem(key) } catch { /* Ignore. */ }
}
