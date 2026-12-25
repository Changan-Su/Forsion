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
    expect(marketReadPath('/market/items/a/subscription', 'POST')).toBe('/market/items/a/subscription')
    expect(marketReadPath('/market/items/a/comments')).toBe('/market/items/a/comments')
    expect(marketReadPath('/market/notifications')).toBe('/market/notifications')
    expect(marketReadPath('/market/proposals/p1')).toBe('/market/proposals/p1')
    expect(marketReadPath('/auth/me')).toBe('/auth/me')
  })
  it('订阅 PUT 也带', () => {
    expect(marketReadPath('/market/items/a/subscription', 'PUT')).toBe('/market/items/a/subscription?review=v1')
    expect(marketReadPath('/market/collections/c/subscription', 'put')).toBe('/market/collections/c/subscription?review=v1')
    expect(marketReadPath('/market/items/a', 'PUT')).toBe('/market/items/a')
  })
  it('已有 review 值(含编码写法)换成 v1,不重复', () => {
    expect(withMarketReview('/market/items?review=v0#top')).toBe('/market/items?review=v1#top')
    expect(withMarketReview('/market/items?q=x&%72eview=v1')).toBe('/market/items?q=x&review=v1')
    expect(withMarketReview('/market/items?')).toBe('/market/items?review=v1')
  })
  it('带 /api 前缀的路径原样不动;method 为 null / 缺省当 GET', () => {
    expect(marketReadPath('/api/market/items/a')).toBe('/api/market/items/a')
    expect(marketReadPath('/market/items', null)).toBe('/market/items?review=v1')
    expect(marketReadPath('/market/items', undefined)).toBe('/market/items?review=v1')
  })
})
