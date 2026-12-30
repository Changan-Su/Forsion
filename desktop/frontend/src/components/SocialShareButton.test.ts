// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installNativeSheetPresenter, type NativeSheetPayload } from '@lcl/engine/nativeSheet'
import { canSharePublishedLink, createSocialShare, type SocialSharePlugin } from '../services/socialShare'
import { SocialShareButton } from './SocialShareButton'

vi.mock('@lcl/engine', async () => import('@lcl/engine/nativeSheet'))

const token = 'A_12345678901234567890-z'
const url = `https://ai.forsion.net/share/${token}`
const api = 'https://ai.forsion.net/api'
const resource = `${api}/amadeus/public/shares/${token}`
const card = { title: '按时出发', description: '公开笔记', imageUrl: 'https://other.test/cover' }
const toast = vi.fn()
const availability = vi.fn<SocialSharePlugin['availability']>()
const share = vi.fn<SocialSharePlugin['share']>()
const request = vi.fn<typeof fetch>()
const pick = vi.fn<(payload: NativeSheetPayload) => Promise<{ id: string } | null>>()
let remove: () => void, host: HTMLDivElement, root: Root
let logout: () => void
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  toast.mockReset()
  availability.mockReset().mockResolvedValue({ wechat: true, qq: true })
  share.mockReset().mockResolvedValue({ opened: true })
  request.mockReset().mockImplementation(async input => Response.json(String(input).endsWith('/tree') ? { pages: ['folder/sub.md'] } : card))
  pick.mockReset().mockResolvedValue({ id: 'wechat' })
  remove = installNativeSheetPresenter(pick)
  window.tangu = {
    socialShare: createSocialShare({ availability, share }, api, request),
    onAuthChanged: (fn: () => void) => { logout = fn; return () => {} },
  } as unknown as Window['tangu']
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  remove()
  delete window.tangu
  vi.unstubAllGlobals()
})
const render = (link = url) => act(async () => root.render(createElement(SocialShareButton, { url: link, toast })))
const button = () => host.querySelector('button')
const click = () => act(async () => button()!.click())

it('only offers published notes, readable views and open forms in the published list', () => {
  expect(canSharePublishedLink({ mode: 'page' })).toBe(true)
  expect(canSharePublishedLink({ mode: 'subtree' })).toBe(true)
  expect(canSharePublishedLink({ mode: 'view', kind: 'read' })).toBe(true)
  expect(canSharePublishedLink({ mode: 'view', kind: 'form', state: 'open' })).toBe(true)
  expect(canSharePublishedLink({ mode: 'view', kind: 'form', state: 'open', blocked: true })).toBe(false)
  expect(canSharePublishedLink({ mode: 'view' })).toBe(false)
  expect(canSharePublishedLink({ mode: 'invite' })).toBe(false)
  for (const state of ['paused', 'full', 'expired', undefined] as const) {
    expect(canSharePublishedLink({ mode: 'view', kind: 'form', state })).toBe(false)
  }
})
it('shows no share option without the native bridge or configured apps', async () => {
  availability.mockResolvedValue({ wechat: false, qq: false })
  await render()
  expect(button()).toBeNull()
  delete window.tangu
  await render()
  expect(button()).toBeNull()
})
it('does not offer invite, signed, malformed or third-party links to the native sheet', async () => {
  for (const link of [url.replace('/share/', '/invite/'), url + '?token=abc', url + '/path', url.replace('ai.', 'unknown.'), url.replace('https:', 'http:'), url.replace('ai.', 'other@ai.'), url + '#%00', url + '#%zz', url + '#.trash%2Ffile.md', url + '#folder%2F%2Fa.md', url + '#' + 'a'.repeat(2048)]) {
    await render(link)
    expect(button()).toBeNull()
  }
  expect(availability).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})
it.each(['wechat', 'timeline', 'qq', 'qzone'])('checks the public card and subpage before offering %s, sending only the original link to native', async (channel) => {
  const link = `https://ai2.forsion.net/web/share/${token}#folder%2Fsub.md`
  pick.mockResolvedValue({ id: channel })
  await render(link)
  expect(request).not.toHaveBeenCalled()
  await click()
  expect(request.mock.calls.map(([input]) => input)).toEqual([resource + '/card', resource + '/tree'])
  for (const [, init] of request.mock.calls) expect(init).toMatchObject({
    signal: expect.any(AbortSignal), credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  expect(request.mock.invocationCallOrder[1]).toBeLessThan(pick.mock.invocationCallOrder[0])
  expect(share).toHaveBeenCalledExactlyOnceWith({ channel, url: link, locale: 'zh' })
  expect(toast).not.toHaveBeenCalled()
})
it('rejects missing, unavailable or malformed public trees before showing the menu', async () => {
  await render(url + '#folder%2Fprivate.md')
  for (const tree of [Response.json({ pages: ['private.md'] }), Response.json({ pages: 'folder/private.md' }), new Response(null, { status: 404 })]) {
    request.mockResolvedValueOnce(Response.json(card)).mockResolvedValueOnce(tree)
    await click()
  }
  expect(pick).not.toHaveBeenCalled()
  expect(share).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledTimes(3)
})
it('only lists configured channels and never sends on dismissal', async () => {
  availability.mockResolvedValue({ wechat: false, qq: true })
  pick.mockResolvedValue(null)
  await render()
  await click()
  const menu = pick.mock.calls[0][0]
  if (menu.kind !== 'menu') throw new Error('missing menu')
  expect(menu.sections[0].items.map((i) => i.label)).toEqual(['QQ 好友', 'QQ 空间'])
  expect(request).toHaveBeenCalledTimes(1)
  expect(share).not.toHaveBeenCalled()
  expect(toast).not.toHaveBeenCalled()
})
it('keeps the copy fallback on a revoked share or missing app and stays silent on native cancellation', async () => {
  await render()
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await click()
  expect(pick).not.toHaveBeenCalled()
  expect(share).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('复制链接'), true)
  share.mockRejectedValueOnce(new Error('missing app')).mockResolvedValueOnce({ opened: false })
  await click()
  await click()
  expect(toast).toHaveBeenCalledTimes(2)
  expect(share).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenCalledTimes(3)
})
it.each(['change', 'logout'])('aborts stale card data on %s and ignores repeated clicks', async (action) => {
  let resolve!: (value: Response) => void
  request.mockReturnValueOnce(new Promise((done) => { resolve = done }))
  await render()
  await click()
  await click()
  expect(request).toHaveBeenCalledOnce()
  if (action === 'change') await render(url + '#next.md')
  else logout()
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await act(async () => resolve(Response.json(card)))
  expect(pick).not.toHaveBeenCalled()
  expect(share).not.toHaveBeenCalled()
  expect(button()?.disabled).toBe(false)
})

it('returns to the link when the preview request times out', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementationOnce((_, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))))
    await render()
    await click()
    expect(button()?.disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(8001) })
    expect(button()?.disabled).toBe(false)
    expect(pick).not.toHaveBeenCalled()
    expect(share).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('复制链接'), true)
  } finally { vi.useRealTimers() }
})
