// @vitest-environment happy-dom
/** 对话里的商店推荐卡:主动推荐的才有「不感兴趣」,点了收成一行、能撤销;没有记录、老引擎、没记上时卡片照旧。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../../i18n.generated'

const api = vi.hoisted(() => ({ getStoreOffers: vi.fn(), answerStoreOffer: vi.fn() }))
vi.mock('../../services/backendService', async (real) => ({ ...(await real<object>()), ...api }))
vi.mock('../../services/engine/targets', async (real) => ({ ...(await real<object>()), targetForSession: () => ({ key: 'home', base: '' }) }))
const { StoreOfferCards } = await import('./StoreOfferCards')
const { setLocaleGlobal } = await import('../../i18n')

const eventOf = (more: object) => ({ id: 'e', name: 'recommend_marketplace_plugin', done: true, result: JSON.stringify({ kind: 'marketplace', version: 1, ...more, items: [{ id: 'cards', name: 'Recall Deck', type: 'amadeus-plugin', installSlug: 'cards', summary: 'Flashcards', tags: [] }] }) })
let host: HTMLDivElement, root: Root
const draw = (more: object = { offer: true }) => act(async () => { root.render(React.createElement(StoreOfferCards, { event: eventOf(more) as never, sessionId: 's' })) })
const q = (sel: string) => host.querySelector<HTMLButtonElement>(sel)
const click = (sel: string) => act(async () => { q(sel)!.click() })
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; setLocaleGlobal('zh'); vi.clearAllMocks(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

it('主动推荐的:不感兴趣收成一行,撤销放回卡片', async () => {
  api.getStoreOffers.mockResolvedValue({ cards: 'shown' })
  api.answerStoreOffer.mockResolvedValueOnce({ status: 'dismissed' }).mockResolvedValueOnce({ status: 'shown' })
  await draw()
  await click('[data-market-card-dismiss]')
  expect(api.answerStoreOffer.mock.calls[0].slice(1)).toEqual(['cards', 'dismiss'])
  expect(host.textContent).toContain('不再推荐 Recall Deck')
  expect(q('[data-marketplace-item]')).toBeNull()
  await click('[data-store-offer-undo]')
  expect(q('[data-market-card-dismiss]')).not.toBeNull()
})
it('用户要来的卡(哪怕以前点过不感兴趣)和老引擎:卡片照旧,没有这颗按钮', async () => {
  api.getStoreOffers.mockResolvedValue({ cards: 'dismissed' })
  await draw({})
  expect(api.getStoreOffers).not.toHaveBeenCalled()
  expect(q('[data-marketplace-item]')).not.toBeNull()
  expect(q('[data-market-card-dismiss]')).toBeNull()
  await act(async () => root.unmount()); root = createRoot(host)
  api.getStoreOffers.mockRejectedValue(new Error('404'))
  await draw()
  expect(q('[data-marketplace-item]')).not.toBeNull()
  expect(q('[data-market-card-dismiss]')).toBeNull()
})
it('没记上:卡片留在原样', async () => {
  api.getStoreOffers.mockResolvedValue({ cards: 'shown' })
  api.answerStoreOffer.mockRejectedValue(new Error('offline'))
  await draw()
  await click('[data-market-card-dismiss]')
  expect(q('[data-market-card-dismiss]')).not.toBeNull()
})
