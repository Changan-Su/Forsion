// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchSocialCard } from '../../../shared/amadeus/socialCard'
import { installSharePreview } from '../../../../web/src/sharePreview'

const token = 'a'.repeat(24)
const origin = 'https://viewer.test'
const api = origin + '/api'
const base = origin + '/web/share/' + token
const item = api + '/amadeus/public/shares/' + token
const card = { title: 'Report "<img>"', description: 'Published view', imageUrl: origin + '/shared/forsion-share.png', url: base }
const signed = { enabled: true, appId: 'app', timestamp: 123456, nonceStr: 'n', signature: 'sig' }
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  request.mockReset().mockResolvedValueOnce(Response.json(card))
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('location', new URL(base))
  vi.stubGlobal('navigator', { userAgent: 'MicroMessenger/8.0' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.head.replaceChildren()
})

it('only reads public metadata, without forwarding the browser session or following redirects', async () => {
  await expect(fetchSocialCard(api, '../invite')).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  expect(await fetchSocialCard(api, token)).toEqual(card)
  expect(request).toHaveBeenCalledWith(item + '/card', expect.objectContaining({
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  }))
  request.mockResolvedValueOnce(Response.json({ ...card, imageUrl: 'data:text/html,body', url: base + '?token=secret' }))
  expect(await fetchSocialCard(api, token)).toEqual({ ...card, imageUrl: '', url: '' })
})

it('never emits an off-site canonical link or image even if its path matches', async () => {
  request.mockReset().mockResolvedValue(Response.json({
    ...card, url: 'https://other.test/share/' + token, imageUrl: 'https://other.test/shared/forsion-share.png',
  }))
  installSharePreview(api, token)
  await vi.waitFor(() => expect(document.querySelector('meta[property="og:title"]')).not.toBeNull())
  expect(document.querySelector('meta[property="og:url"],meta[property="og:image"],script')).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
})

it('does not sign a stale subpage on initial load when the live anonymous tree no longer contains it', async () => {
  vi.stubGlobal('location', new URL(base + '#Private.md'))
  request.mockResolvedValueOnce(Response.json({ pages: ['Other.md'] }))
  installSharePreview(api, token, ['Private.md'])
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(request).toHaveBeenLastCalledWith(item + '/tree', expect.objectContaining({
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  }))
  expect(document.querySelector('script')).toBeNull()
})

it.each(['?token=private', '?from=timeline&code=login', '?from=timeline&from=groupmessage', '#unpublished.md', '#token=login', '?from=timeline#bogus'])(
  'does not sign or load third-party code with unrelated location data %s', async suffix => {
    vi.stubGlobal('location', new URL(base + suffix))
    installSharePreview(api, token, ['A.md'])
    await vi.waitFor(() => expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(card.title))
    expect(request).toHaveBeenCalledTimes(1)
    expect(document.querySelector('script,img')).toBeNull()
  })

it('keeps cards as metadata in ordinary browsers and skips the SDK when credentials are disabled', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Browser' })
  installSharePreview(api, token)
  await vi.waitFor(() => expect(document.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe(card.imageUrl))
  expect(request).toHaveBeenCalledTimes(1)
  vi.stubGlobal('navigator', { userAgent: 'MicroMessenger/8.0' })
  request.mockResolvedValueOnce(Response.json(card)).mockResolvedValueOnce(Response.json({ enabled: false }))
  installSharePreview(api, token)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  expect(document.head.querySelectorAll('meta[property="og:title"]')).toHaveLength(1)
  expect(document.querySelector('script')).toBeNull()
})

it('signs the exact page without its fragment and sends only a published subpage to the menus', async () => {
  vi.stubGlobal('location', new URL(base + '?from=timeline&isappinstalled=0#A%2FB.md'))
  request.mockResolvedValueOnce(Response.json({ pages: ['A/B.md', 'C.md'] })).mockResolvedValueOnce(Response.json(signed))
  const wx = {
    config: vi.fn(), ready: vi.fn(), error: vi.fn(),
    updateAppMessageShareData: vi.fn(), updateTimelineShareData: vi.fn(),
  }
  vi.stubGlobal('wx', wx)
  const append = document.head.appendChild.bind(document.head)
  let script: HTMLScriptElement | undefined
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) { script = node; return node }
    return append(node)
  })
  const page = installSharePreview(api, token, ['A/B.md', 'C.md'])
  await vi.waitFor(() => expect(script?.src).toBe('https://res.wx.qq.com/open/js/jweixin-1.6.0.js'))
  expect(script?.integrity).toMatch(/^sha384-/)
  expect(script?.referrerPolicy).toBe('no-referrer')
  expect(request).toHaveBeenLastCalledWith(item + '/wechat-signature', expect.objectContaining({
    method: 'POST', credentials: 'omit', body: JSON.stringify({ url: base + '?from=timeline&isappinstalled=0' }),
  }))
  script!.dispatchEvent(new Event('load'))
  await vi.waitFor(() => expect(wx.config).toHaveBeenCalledWith(expect.objectContaining({ appId: 'app', signature: 'sig', debug: false })))
  expect(wx.updateTimelineShareData).not.toHaveBeenCalled()
  wx.ready.mock.calls[0][0]()
  const data = { title: card.title, link: base + '#A%2FB.md', imgUrl: card.imageUrl }
  expect(wx.updateAppMessageShareData).toHaveBeenCalledWith({ ...data, desc: card.description })
  expect(wx.updateTimelineShareData).toHaveBeenCalledWith(data)
  location.hash = '#C.md'
  request.mockResolvedValueOnce(Response.json({ pages: ['C.md'] }))
  const openChild = page('C.md')
  expect(wx.updateTimelineShareData).toHaveBeenLastCalledWith({ ...data, link: base })
  await openChild
  expect(wx.updateTimelineShareData).toHaveBeenLastCalledWith({ ...data, link: base + '#C.md' })
  // A link in the old sidebar cannot re-publish the path of a removed child.
  location.hash = '#A%2FB.md'
  request.mockResolvedValueOnce(Response.json({ pages: ['C.md'] }))
  const count = wx.updateTimelineShareData.mock.calls.length
  await page('A/B.md')
  expect(wx.updateTimelineShareData).toHaveBeenCalledTimes(count + 1)
  expect(wx.updateTimelineShareData).toHaveBeenLastCalledWith({ ...data, link: base })
  await page('draft.md')
  expect(wx.updateTimelineShareData).toHaveBeenLastCalledWith({ ...data, link: base })
})

it('never signs or decorates a missing, private or revoked publication', async () => {
  request.mockReset().mockResolvedValue(new Response(null, { status: 404 }))
  installSharePreview(api, token)
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  expect(document.head.querySelector('meta[property], script')).toBeNull()
})
