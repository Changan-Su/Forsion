/**
 * A web entry URL: origin plus base path, e.g. https://ai.example.com/web/. One rule for the Unit host
 * (web entries' handoffTargets) and the renderer (the public Unit directory it navigates to).
 *   - https, or http on a loopback host
 *   - plain host names only: URL parsing accepts characters such as '*' that read like a wildcard
 *   - already normalized (href round-trips), no user info, no query, no fragment (not even an empty '?' or '#':
 *     those survive the round trip and would make one entry look like two)
 *   - the path is one or more segments ending in '/'
 */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function validEntryUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    const host = LOOPBACK.has(url.hostname) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname)
    return host && url.href === value && !/[?#]/.test(value) && !url.username && !url.password && !url.search && !url.hash
      && /^\/(?:[A-Za-z0-9_-]+\/)+$/.test(url.pathname)
      && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
  } catch { return false }
}

/** Is `page` (a full page address) inside the entry `entry` (a valid entry URL)? Same origin, path under the base path. */
export function insideEntry(page: string, entry: string): boolean {
  try {
    const p = new URL(page), e = new URL(entry)
    return p.origin === e.origin && p.pathname.startsWith(e.pathname)
  } catch { return false }
}
