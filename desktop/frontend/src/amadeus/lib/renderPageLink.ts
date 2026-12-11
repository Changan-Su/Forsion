import { pageKey, resolvePageName } from '@amadeus-shared/links'

// Renderers share immutable page-list snapshots from the vault store. Keep only
// same-name candidates, in vault order, so the canonical resolver still decides
// sibling, .fd descendant and duplicate-name precedence.
const byList = new WeakMap<readonly string[], Map<string, string[]>>()

// A qualified name is independent of the source folder. Reuse the canonical
// result (including misses) across renders, bounded for live-edited link text.
const qualifiedByList = new WeakMap<readonly string[], Map<string, string | null>>()
const MAX_QUALIFIED = 4096

export function resolveRenderPage(name: string, pages: string[], sourcePath?: string): string | null {
  const raw = name.trim()
  if (!raw || pages.length === 0) return null
  if (/[\\/]/.test(raw)) {
    let cache = qualifiedByList.get(pages)
    if (!cache) qualifiedByList.set(pages, cache = new Map())
    const hit = cache.get(raw)
    if (hit !== undefined) return hit
    const path = resolvePageName(raw, pages)
    if (cache.size >= MAX_QUALIFIED) cache.delete(cache.keys().next().value!)
    cache.set(raw, path)
    return path
  }
  const target = pageKey(raw)
  if (!target) return null
  let index = byList.get(pages)
  if (!index) {
    index = new Map()
    for (const path of pages) {
      const key = pageKey(path)
      const candidates = index.get(key)
      if (candidates) candidates.push(path)
      else index.set(key, [path])
    }
    byList.set(pages, index)
  }
  const candidates = index.get(target)
  if (!candidates) return null
  return candidates.length === 1 ? candidates[0] : resolvePageName(name, candidates, sourcePath)
}
