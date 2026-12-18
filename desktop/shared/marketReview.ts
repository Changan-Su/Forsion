/**
 * Store review marks: this client can tell reviewed items from unreviewed ones, so Store requests that return
 * or subscribe to items carry `review=v1` (passed like `identity=uuid-v1`).
 */
export const MARKET_REVIEW_PARAM = 'review=v1'

const isReviewKey = (pair: string): boolean => {
  const key = pair.split('=')[0]
  try { return decodeURIComponent(key.replace(/\+/g, ' ')).toLowerCase() === 'review' } catch { return key.toLowerCase() === 'review' }
}

/** Sets `review=v1` on a Store URL or path: an existing `review` value (any spelling) is replaced, other query and hash kept. */
export function withMarketReview(url: string): string {
  const hashAt = url.indexOf('#')
  const head = hashAt >= 0 ? url.slice(0, hashAt) : url
  const hash = hashAt >= 0 ? url.slice(hashAt) : ''
  const q = head.indexOf('?')
  const base = q >= 0 ? head.slice(0, q) : head
  const pairs = q >= 0 ? head.slice(q + 1).split('&').filter((p) => p && !isReviewKey(p)) : []
  return `${base}?${[...pairs, MARKET_REVIEW_PARAM].join('&')}${hash}`
}

/** Store paths whose answers list items (catalog, collections, subscriptions); comments and notifications aren't. */
const ITEM_READ = /^\/market\/(?:items|collections|subscriptions)(?:[/?#]|$)/
const NOT_ITEMS = /\/(?:comments|notifications)(?:[/?#]|$)/
const SUBSCRIBE = /^\/market\/(?:items|collections)\/[^/?#]+\/subscription(?:[?#]|$)/

/**
 * Bridge paths (relative, without `/api`: the bridge adds it) that carry the mark: item reads (GET; a missing or
 * null method counts as GET) and subscribe PUTs. Anything else, including paths already starting with `/api`, is left alone.
 */
export function marketReadPath(path: string, method?: unknown): string {
  const m = typeof method === 'string' && method ? method.toUpperCase() : 'GET'
  if (m === 'GET') return ITEM_READ.test(path) && !NOT_ITEMS.test(path) ? withMarketReview(path) : path
  if (m === 'PUT') return SUBSCRIBE.test(path) ? withMarketReview(path) : path
  return path
}
