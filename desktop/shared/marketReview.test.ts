import { describe, expect, it } from 'vitest'
import { marketReadPath, withMarketReview } from './marketReview'

describe('商店审核标:请求带 review=v1', () => {
  it('没有查询串 / 已有查询串 / 已带过', () => {
    expect(withMarketReview('https://x/api/market/items')).toBe('https://x/api/market/items?review=v1')
    expect(withMarketReview('/market/items/a/install?identity=uuid-v1')).toBe('/market/items/a/install?identity=uuid-v1&review=v1')
    expect(withMarketReview('/market/items?review=v1')).toBe('/market/items?review=v1')
    expect(withMarketReview('/market/items#top')).toBe('/market/items?review=v1#top')
  })
  it('只给商店的读请求带', () => {
    expect(marketReadPath('/market/subscriptions')).toBe('/market/subscriptions?review=v1')
    expect(marketReadPath('/api/market/items/a')).toBe('/api/market/items/a?review=v1')
    expect(marketReadPath('/market/items/a/subscription', 'PUT')).toBe('/market/items/a/subscription')
    expect(marketReadPath('/auth/me')).toBe('/auth/me')
  })
})
