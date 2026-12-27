import { pageKey, resolvePageName } from './links'

// Keys are immutable, ordered page lists. Do not retain arbitrary user queries or
// cache by vault ID: adding a sibling may change the meaning of every bare link.
const byName = new WeakMap<readonly string[], Map<string, string[]>>()
const byPath = new WeakMap<readonly string[], Map<string, string>>()

// Mirrors links.ts (vendored by the server). Only queries strip leading slashes.
const pathKey = (p: string) => p.replace(/\\/g, '/').replace(/\.md$/i, '').trim().toLowerCase()

export function resolveSnapshotPage(name: string, pages: readonly string[], sourcePath?: string): string | null {
  const raw = name.trim()
  if (!raw || pages.length === 0) return null
  if (/[\\/]/.test(raw)) {
    let paths = byPath.get(pages)
    if (!paths) {
      paths = new Map()
      for (const path of pages) {
        const key = pathKey(path)
        if (!paths.has(key)) paths.set(key, path)
      }
      byPath.set(pages, paths)
    }
    return paths.get(pathKey(raw).replace(/^\/+/, '')) ?? null
  }
  // Keep all same-name candidates in original order. Only a collision needs
  // the sibling / .fd descendant tie-breaks of the canonical resolver.
  const target = pageKey(raw)
  if (!target) return null
  let index = byName.get(pages)
  if (!index) {
    index = new Map()
    for (const path of pages) {
      const key = pageKey(path)
      const candidates = index.get(key)
      if (candidates) candidates.push(path)
      else index.set(key, [path])
    }
    byName.set(pages, index)
  }
  const candidates = index.get(target)
  if (!candidates) return null
  return candidates.length === 1 ? candidates[0] : resolvePageName(name, candidates, sourcePath)
}
