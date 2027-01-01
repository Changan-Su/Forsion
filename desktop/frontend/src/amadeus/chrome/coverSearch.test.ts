import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const searchImages = vi.fn()
vi.mock('@amadeus/api', () => ({ amadeus: { searchImages } }))
const photo = { thumb: 't', full: 'f', author: 'Ada', authorUrl: 'u', downloadLocation: 'd' }
const open = [{ thumb: 'ot', full: 'https://o/f', author: 'Bo' }]
let cloudFetch: ReturnType<typeof vi.fn>
let mod: typeof import('./coverSearch')

beforeEach(async () => {
  vi.resetModules()
  cloudFetch = vi.fn()
  searchImages.mockReset().mockResolvedValue(open)
  vi.stubGlobal('window', { tangu: { cloudFetch } })
  mod = await import('./coverSearch')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('uses Unsplash results when the cloud has them', async () => {
  cloudFetch.mockResolvedValue({ status: 200, json: { photos: [photo] } })
  expect(await mod.searchCovers(' 红酒 ')).toEqual({ source: 'unsplash', hits: [photo] })
  expect(cloudFetch.mock.calls[0][0].path).toBe(`/amadeus/cover-search?q=${encodeURIComponent('红酒')}`)
  expect(searchImages).not.toHaveBeenCalled()
})

it.each([{ status: 0, error: 'offline' }, { status: 401 }, { status: 429 }, { status: 503, json: { detail: 'cover_search_unavailable' } }, { status: 200, json: { photos: [] } }])('falls back to Openverse and keeps trying the cloud on %o', async (reply) => {
  cloudFetch.mockResolvedValue(reply)
  expect(await mod.searchCovers('helix')).toEqual({ source: 'openverse', hits: open })
  await mod.searchCovers('helix')
  expect(cloudFetch).toHaveBeenCalledTimes(2)
})

it.each([{ status: 404 }, { status: 503, json: { detail: 'cover_search_not_configured' } }])('pauses the cloud for ten minutes after %o', async (reply) => {
  vi.useFakeTimers()
  cloudFetch.mockResolvedValue(reply)
  await mod.searchCovers('a')
  await mod.searchCovers('b')
  expect(cloudFetch).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(10 * 60_000)
  await mod.searchCovers('c')
  expect(cloudFetch).toHaveBeenCalledTimes(2)
})

it('throws only when both sources are unreachable', async () => {
  cloudFetch.mockRejectedValue(new Error('x'))
  searchImages.mockRejectedValue(new Error('offline'))
  await expect(mod.searchCovers('helix')).rejects.toThrow('offline')
})

it('reports use for Unsplash photos only', () => {
  cloudFetch.mockRejectedValue(new Error('x'))
  mod.reportCoverUsed(open[0])
  expect(cloudFetch).not.toHaveBeenCalled()
  mod.reportCoverUsed(photo)
  expect(cloudFetch.mock.calls[0][0]).toMatchObject({ path: '/amadeus/cover-search/used', method: 'POST', body: { downloadLocation: 'd' } })
})

it('gives up on sources that never answer', async () => {
  vi.useFakeTimers()
  cloudFetch.mockReturnValue(new Promise(() => {}))
  searchImages.mockReturnValue(new Promise(() => {}))
  const done = expect(mod.searchCovers('helix')).rejects.toThrow('timeout')
  await vi.advanceTimersByTimeAsync(24_000)
  await done
})

it('uses the https thumbnail when the original is http only', async () => {
  cloudFetch.mockResolvedValue({ status: 0 })
  searchImages.mockResolvedValue([{ thumb: 'https://o/t', full: 'http://o/f' }])
  expect((await mod.searchCovers('helix')).hits[0].full).toBe('https://o/t')
})

it('never cuts an emoji in half', async () => {
  cloudFetch.mockResolvedValue({ status: 0 })
  await mod.searchCovers('a'.repeat(99) + '🌲')
  expect(searchImages).toHaveBeenCalledWith('a'.repeat(99))
})

it('keeps the photographer in the saved cover and only links to Unsplash', () => {
  const full = 'https://images.unsplash.com/photo-1?ixid=a'
  const authorUrl = 'https://unsplash.com/@ada?utm_source=forsion&utm_medium=referral'
  const saved = mod.coverValue({ ...photo, full, author: 'Ada & 李', authorUrl })
  expect(saved.startsWith(full + '#')).toBe(true)
  expect(mod.coverCredit(saved)).toEqual({ author: 'Ada & 李', authorUrl })
  expect(mod.coverValue(open[0])).toBe(open[0].full)
  expect(mod.coverCredit(full)).toBeNull()
  expect(mod.coverCredit(full + '#photographer=x&profile=' + encodeURIComponent('https://evil.test/'))).toBeNull()
})
