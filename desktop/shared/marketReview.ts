/**
 * Store review marks: this client can tell reviewed items from unreviewed ones, so every Store read carries
 * `review=v1` (passed like `identity=uuid-v1`). Without it the Store treats the client as one that can't.
 */
export const MARKET_REVIEW_PARAM = 'review=v1'

/** Adds `review=v1` to a Store URL or path once, keeping any query and hash it already has. */
export function withMarketReview(url: string): string {
  const hashAt = url.indexOf('#')
  const head = hashAt >= 0 ? url.slice(0, hashAt) : url
  const hash = hashAt >= 0 ? url.slice(hashAt) : ''
  const q = head.indexOf('?')
  if (q >= 0 && head.slice(q + 1).split('&').includes(MARKET_REVIEW_PARAM)) return url
  return `${head}${q >= 0 ? (head.endsWith('?') || head.endsWith('&') ? '' : '&') : '?'}${MARKET_REVIEW_PARAM}${hash}`
}

/** Store reads (GET on `/market/...`, with or without the `/api` prefix) carry the mark; writes and other paths don't. */
export function marketReadPath(path: string, method = 'GET'): string {
  if (method.toUpperCase() !== 'GET') return path
  return /^(?:\/api)?\/market\//.test(path) ? withMarketReview(path) : path
}
