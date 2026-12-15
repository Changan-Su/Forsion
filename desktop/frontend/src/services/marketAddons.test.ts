import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addonsPath, canHaveAddons, listMarketAddons, marketAddonsSupported, parseAddonsPage, resetMarketAddonsSupport } from './marketAddons'

const cloudFetch = vi.fn()
beforeEach(() => {
  resetMarketAddonsSupport()
  cloudFetch.mockReset()
  ;(globalThis as any).window = { tangu: { cloudFetch } }
})
afterEach(() => { delete (globalThis as any).window })

const card = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Add-on ${id}`, type: 'amadeus-plugin', summary: 's', author: 'demo-kai', latestVersion: '1.0.0', addon: { kind: 'feature', parents: [{ id: 'p1', name: 'Flashcards' }] }, subscribers: 3, pinned: false, recommended: false, byAuthor: false, digest: null, absorbedBy: [], ...extra })

it('parses a page: marks, subscribers, kind, and "built in" only for this parent', () => {
  const page = parseAddonsPage({
    parent: { id: 'p1' }, closed: false, absorbs: null, counts: { all: 3, feature: 2, adapter: 1, content: 0 }, total: 3, page: 1, pageSize: 20,
    items: [
      card('a1', { pinned: true, recommended: true, absorbedBy: [{ parentId: 'other', version: '9.0.0', match: 'same' }, { parentId: 'p1', version: '1.5.0', match: 'same' }] }),
      card('a2', { byAuthor: true, subscribers: -4, absorbedBy: [{ parentId: 'p1', version: null, match: 'weird' }] }),
      card('a3', { addon: { kind: 'adapter' } }),
      null, { name: 'no id' },
    ],
  }, 'p1', { page: 1, pageSize: 20 })
  expect(page.items.map((x) => x.id)).toEqual(['a1', 'a2', 'a3'])
  expect(page.items[0]).toMatchObject({ pinned: true, recommended: true, byAuthor: false, kind: 'feature', subscribers: 3, absorbed: { version: '1.5.0', match: 'same' } })
  expect(page.items[1]).toMatchObject({ byAuthor: true, subscribers: 0, absorbed: { version: null, match: 'unknown' } })
  expect(page.items[2]).toMatchObject({ kind: 'adapter', absorbed: null })
  expect(page.items[0].card.id).toBe('a1')
  expect(page.counts).toEqual({ all: 3, feature: 2, adapter: 1, content: 0 })
  expect(page).toMatchObject({ closed: false, total: 3, page: 1, pageSize: 20 })
})

it('an answer that is not a list reads as a failure, not an empty list', () => {
  expect(() => parseAddonsPage({ detail: 'nope' }, 'p1', { page: 1, pageSize: 20 })).toThrow()
  expect(() => parseAddonsPage(null, 'p1', { page: 1, pageSize: 20 })).toThrow()
  expect(parseAddonsPage({ closed: true, items: [], counts: { all: 0 } }, 'p1', { page: 1, pageSize: 20 })).toMatchObject({ closed: true, items: [], total: 0 })
})

it('asks the server for one page with kind / sort / paging', async () => {
  expect(addonsPath('p 1', { kind: 'feature', sort: 'new', page: 2, pageSize: 20 })).toBe('/market/items/p%201/addons?kind=feature&sort=new&page=2&pageSize=20')
  expect(addonsPath('p1')).toBe('/market/items/p1/addons?sort=default&page=1&pageSize=20')
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { items: [card('a1')], counts: { all: 1, feature: 1 }, total: 1, page: 1, pageSize: 20 } })
  const page = await listMarketAddons('p1', { sort: 'subscribers' })
  expect(cloudFetch).toHaveBeenCalledWith({ path: '/market/items/p1/addons?sort=subscribers&page=1&pageSize=20', method: 'GET' })
  expect(page.items).toHaveLength(1)
  cloudFetch.mockResolvedValueOnce({ status: 500, json: { detail: 'boom' } })
  await expect(listMarketAddons('p1')).rejects.toMatchObject({ status: 500 })
})

it('support: an answer is kept for 10 minutes; signed out asks again; failing waits a minute; one request in flight', async () => {
  const T0 = 1_000_000
  cloudFetch.mockResolvedValueOnce({ status: 401, error: 'not_signed_in' })
  expect(await marketAddonsSupported(T0)).toBe(false)
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { market_addons: true } })
  expect(await marketAddonsSupported(T0 + 1)).toBe(true)
  expect(await marketAddonsSupported(T0 + 9 * 60_000)).toBe(true)
  expect(cloudFetch).toHaveBeenCalledTimes(2)
  expect(cloudFetch).toHaveBeenLastCalledWith({ path: '/features' })
  // the switch flipped on the server: seen once the 10 minutes are up
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { market_addons: false } })
  expect(await marketAddonsSupported(T0 + 11 * 60_000)).toBe(false)
  expect(cloudFetch).toHaveBeenCalledTimes(3)

  resetMarketAddonsSupport(); cloudFetch.mockReset()
  cloudFetch.mockResolvedValueOnce({ status: 404, json: { detail: 'Not found' } }) // a server older than /features
  expect(await marketAddonsSupported(T0)).toBe(false)
  expect(await marketAddonsSupported(T0 + 60_000)).toBe(false)
  expect(cloudFetch).toHaveBeenCalledTimes(1)

  resetMarketAddonsSupport(); cloudFetch.mockReset()
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { market_addons: 'yes' } }) // only a real true counts
  expect(await marketAddonsSupported(T0)).toBe(false)

  // offline / 5xx: "no" for a minute (no failing request per detail page), then asked again
  resetMarketAddonsSupport(); cloudFetch.mockReset()
  cloudFetch.mockRejectedValueOnce(new Error('offline'))
  expect(await marketAddonsSupported(T0)).toBe(false)
  expect(await marketAddonsSupported(T0 + 30_000)).toBe(false)
  expect(cloudFetch).toHaveBeenCalledTimes(1)
  cloudFetch.mockResolvedValueOnce({ status: 503, error: 'unavailable' })
  expect(await marketAddonsSupported(T0 + 61_000)).toBe(false)
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { market_addons: true } })
  expect(await marketAddonsSupported(T0 + 122_000)).toBe(true)
  expect(cloudFetch).toHaveBeenCalledTimes(3)

  // two detail pages at once share one request, and neither sees a rejection
  resetMarketAddonsSupport(); cloudFetch.mockReset()
  let answer: (v: unknown) => void = () => {}
  cloudFetch.mockReturnValueOnce(new Promise((r) => { answer = r }))
  const a = marketAddonsSupported(T0), b = marketAddonsSupported(T0)
  answer({ status: 200, json: { market_addons: true } })
  expect(await Promise.all([a, b])).toEqual([true, true])
  expect(cloudFetch).toHaveBeenCalledTimes(1)

  resetMarketAddonsSupport(); (globalThis as any).window = { tangu: {} } // no cloud fetch on this host
  expect(await marketAddonsSupported(T0)).toBe(false)
})

it('only a Forsion note plugin from the Store that is not an add-on itself can have add-ons', () => {
  expect(canHaveAddons({ id: 'p1', type: 'amadeus-plugin' })).toBe(true)
  expect(canHaveAddons({ id: 'p1', type: 'amadeus-plugin', addon: { kind: 'feature' } })).toBe(false)
  expect(canHaveAddons({ id: 'p1', type: 'skill' })).toBe(false)
  expect(canHaveAddons({ id: 'src_25aae625_some-skill', type: 'amadeus-plugin' })).toBe(false)
  expect(canHaveAddons(null)).toBe(false)
})
