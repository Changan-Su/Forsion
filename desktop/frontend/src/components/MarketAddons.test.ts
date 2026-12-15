// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MarketAddons, useMarketAddonsTab } from './MarketAddons'
import { LocaleProvider } from '../i18n'
import { resetMarketAddonsSupport } from '../services/marketAddons'

type Reply = { status: number; json?: any; error?: string } | Promise<{ status: number; json?: any }>
let routes: Record<string, (q: URLSearchParams) => Reply>
const cloudFetch = vi.fn(async (req: { path: string }) => {
  const [p, qs] = req.path.split('?')
  const r = routes[p]
  return r ? r(new URLSearchParams(qs || '')) : { status: 404, json: { detail: 'Not found' } }
})
let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const text = () => host.textContent || ''
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel)
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)]
const ids = () => qa('[data-market-addon]').map((el) => el.dataset.marketAddon)

const card = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, name: `Add-on ${id}`, type: 'amadeus-plugin', summary: `Summary ${id}`, author: 'demo-kai', latestVersion: '1.0.0', addon: { kind }, subscribers: 2, pinned: false, recommended: false, byAuthor: false, absorbedBy: [], ...extra })
const ALL = [
  card('c1', 'content'),
  card('f1', 'feature', { pinned: true, recommended: true, subscribers: 1200 }),
  card('f2', 'feature', { byAuthor: true, absorbedBy: [{ parentId: 'p1', version: '1.5.0', match: 'same' }] }),
  card('a1', 'adapter'),
  card('x1', 'widget'),
]
const COUNTS = { all: 5, content: 1, feature: 2, adapter: 1, widget: 1 }
function serve(list = ALL, counts: Record<string, number> = COUNTS, closed = false) {
  routes['/market/items/p1/addons'] = (qs) => {
    const kind = qs.get('kind')
    const picked = kind ? list.filter((x) => x.addon.kind === kind) : list
    if (!qs.get('page')) return { status: 200, json: { closed, counts, items: picked } }
    const page = Number(qs.get('page')), size = Number(qs.get('pageSize'))
    return { status: 200, json: { closed, counts, items: picked.slice((page - 1) * size, page * size), total: picked.length, page, pageSize: size } }
  }
}
async function mount(props: Partial<React.ComponentProps<typeof MarketAddons>> = {}, locale: 'zh' | 'en' = 'en') {
  localStorage.setItem('tangu_locale', locale)
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p1' }, ...props }))) })
  await tick(); await tick()
}
async function click(el: Element | null) { expect(el, 'element').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await tick(); await tick() }

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  routes = {}
  cloudFetch.mockClear()
  resetMarketAddonsSupport()
  ;(window as any).tangu = { cloudFetch }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as any).tangu; localStorage.clear() })

it('lists add-ons with kind, marks, subscribers and author; chips by kind with "Other" for kinds it does not know', async () => {
  serve()
  const onOpen = vi.fn()
  await mount({ onOpen })
  expect(ids()).toEqual(['c1', 'f1', 'f2', 'a1', 'x1'])
  const f1 = q('[data-market-addon="f1"]')!
  expect(f1.textContent).toContain('Feature add-on'); expect(f1.textContent).toContain('Pinned'); expect(f1.textContent).toContain('Recommended by the author')
  expect(f1.textContent).toContain('1200 subscribed'); expect(f1.textContent).toContain('demo-kai'); expect(f1.textContent).toContain('v1.0.0')
  const f2 = q('[data-market-addon="f2"]')!
  expect(f2.textContent).toContain('By the author'); expect(f2.querySelector('[data-addon-mark="absorbed"]')!.textContent).toBe('Built into 1.5.0')
  expect(q('[data-market-addon="x1"]')!.textContent).toContain('Add-on')
  expect(qa('[data-addons-kind]').map((b) => `${b.dataset.addonsKind}:${b.querySelector('small')!.textContent}`)).toEqual(['all:5', 'content:1', 'feature:2', 'adapter:1', 'other:1'])
  expect(text()).not.toMatch(/[㐀-鿿]/)
  await click(q('[data-market-addon="f1"] .mk-addon-name'))
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1' }))
  // nothing to act on: read only
  expect(qa('[data-market-addons] button').map((b) => b.textContent)).not.toContain('Install')

  await click(q('[data-addons-kind="feature"]'))
  expect(ids()).toEqual(['f1', 'f2'])
  expect(cloudFetch.mock.calls.at(-1)![0].path).toBe('/market/items/p1/addons?kind=feature&sort=default&page=1&pageSize=20')
  await click(q('[data-addons-kind="other"]'))
  expect(ids()).toEqual(['x1'])
  expect(cloudFetch.mock.calls.at(-1)![0].path).toBe('/market/items/p1/addons?sort=default')
  expect(q('[data-addons-more]')).toBeNull()
})

it('sort goes to the server; paging loads more without repeating rows', async () => {
  const many = Array.from({ length: 23 }, (_, i) => card(`f${i}`, 'feature'))
  serve(many, { all: 23, feature: 23, adapter: 0, content: 0 })
  await mount()
  expect(ids()).toHaveLength(20)
  expect(qa('[data-addons-kind]')).toHaveLength(0) // one kind only: no chips
  expect(q('[data-addons-more]')!.textContent).toBe('Load more (3 left)')
  await click(q('[data-addons-more]'))
  expect(ids()).toHaveLength(23); expect(new Set(ids()).size).toBe(23)
  expect(q('[data-addons-more]')).toBeNull()
  const select = q<HTMLSelectElement>('[data-addons-sort] select')!
  await act(async () => { select.value = 'subscribers'; select.dispatchEvent(new Event('change', { bubbles: true })) }); await tick(); await tick()
  expect(cloudFetch.mock.calls.at(-1)![0].path).toBe('/market/items/p1/addons?sort=subscribers&page=1&pageSize=20')
  expect(ids()).toHaveLength(20)
})

it('empty, closed, and a failed load with a retry', async () => {
  serve([], { all: 0, content: 0, feature: 0, adapter: 0 })
  await mount()
  expect(q('[data-addons-empty]')!.textContent).toBe('No one has built an add-on for this plugin yet.')
  await act(async () => root.unmount()); root = createRoot(host)

  serve([], { all: 0, content: 0, feature: 0, adapter: 0 }, true)
  await mount()
  expect(q('[data-addons-closed]')).toBeTruthy(); expect(q('[data-addons-empty]')).toBeNull(); expect(q('[data-addons-sort]')).toBeNull()
  await act(async () => root.unmount()); root = createRoot(host)

  routes['/market/items/p1/addons'] = () => ({ status: 503, json: { detail: 'down' } })
  await mount()
  expect(q('[role="alert"]')!.textContent).toContain('Could not load the add-ons.')
  expect(text()).not.toContain('down')
  serve()
  await click(q('[role="alert"] button'))
  expect(q('[role="alert"]')).toBeNull(); expect(ids()).toHaveLength(5)
})

it('a list that moves under paging stops at the last page; closed between pages replaces the list; unknown kinds counted only in "all" still get Other', async () => {
  // page 2 repeats a row page 1 already had (a new add-on pushed the boundary): no endless "Load more"
  const first = Array.from({ length: 20 }, (_, i) => card(`f${i}`, 'feature'))
  routes['/market/items/p1/addons'] = (qs) => {
    const page = Number(qs.get('page'))
    const items = page === 1 ? first : [card('f19', 'feature'), card('f20', 'feature')]
    return { status: 200, json: { closed: false, counts: { all: 22, feature: 22, adapter: 0, content: 0 }, items, total: 22, page, pageSize: 20 } }
  }
  await mount()
  await click(q('[data-addons-more]'))
  expect(ids()).toHaveLength(21)
  expect(q('[data-addons-more]')).toBeNull()
  await act(async () => root.unmount()); root = createRoot(host)

  // the author closes add-ons before page 2: the old rows and chips go, only the note stays
  let closed = false
  routes['/market/items/p1/addons'] = (qs) => {
    const page = Number(qs.get('page'))
    if (closed) return { status: 200, json: { closed: true, counts: { all: 0, feature: 0, adapter: 0, content: 0 }, items: [], total: 0, page, pageSize: 20 } }
    const items = Array.from({ length: 20 }, (_, i) => card(`g${i}`, i % 2 ? 'feature' : 'adapter'))
    return { status: 200, json: { closed: false, counts: { all: 25, feature: 12, adapter: 13, content: 0 }, items, total: 25, page, pageSize: 20 } }
  }
  await mount()
  expect(qa('[data-addons-kind]')).toHaveLength(3)
  closed = true
  await click(q('[data-addons-more]'))
  expect(ids()).toHaveLength(0); expect(q('[data-addons-closed]')).toBeTruthy()
  expect(qa('[data-addons-kind]')).toHaveLength(0); expect(q('[data-addons-more]')).toBeNull()
  await act(async () => root.unmount()); root = createRoot(host)

  serve([card('f1', 'feature'), card('w1', 'widget')], { all: 2, feature: 1, adapter: 0, content: 0 })
  await mount()
  expect(qa('[data-addons-kind]').map((b) => `${b.dataset.addonsKind}:${b.querySelector('small')!.textContent}`)).toEqual(['all:2', 'feature:1', 'other:1'])
})

it('a failed list read because the user signed out or the switch went off makes the next detail page ask /features again', async () => {
  routes['/features'] = () => ({ status: 200, json: { market_addons: true } })
  expect(await probe({ id: 'p1', type: 'amadeus-plugin' })).toBe('true')
  routes['/market/items/p1/addons'] = () => ({ status: 404, json: { detail: 'market_addon_disabled' } })
  await mount()
  expect(q('[role="alert"]')).toBeTruthy()
  routes['/features'] = () => ({ status: 200, json: { market_addons: false } })
  await act(async () => root.unmount()); root = createRoot(host)
  expect(await probe({ id: 'p2', type: 'amadeus-plugin' })).toBe('false')
  expect(cloudFetch.mock.calls.filter((c) => c[0].path === '/features')).toHaveLength(2)
})

it('Chinese UI; on the phone a line says add-ons are for the desktop app', async () => {
  serve()
  ;(window as any).tangu.mobile = true
  await mount({}, 'zh')
  expect(q('[data-addons-desktop-only]')!.textContent).toContain('桌面版')
  expect(q('[data-market-addon="f1"]')!.textContent).toContain('作者推荐')
  expect(q('[data-market-addon="f2"] [data-addon-mark="absorbed"]')!.textContent).toBe('已并入 1.5.0')
  expect(q('[data-market-addon="f2"] [data-addon-mark="absorbed"]')!.getAttribute('title')).toBe('这个插件的 1.5.0 已经包含这个拓展的这一版。')
})

function Probe({ item }: { item: any }) { return React.createElement('i', { 'data-tab': String(useMarketAddonsTab(item)) }) }
async function probe(item: any) {
  await act(async () => { root.render(React.createElement(Probe, { item })) })
  await tick(); await tick()
  return q('[data-tab]')!.getAttribute('data-tab')
}

it('the tab shows only when /features says add-ons are on, and only for a Store plugin that is not an add-on', async () => {
  routes['/features'] = () => ({ status: 200, json: { market_addons: false } })
  expect(await probe({ id: 'p1', type: 'amadeus-plugin' })).toBe('false')
  resetMarketAddonsSupport()
  routes['/features'] = () => ({ status: 200, json: { market_addons: true } })
  expect(await probe({ id: 'p2', type: 'amadeus-plugin' })).toBe('true')
  expect(await probe({ id: 'a1', type: 'amadeus-plugin', addon: { kind: 'feature' } })).toBe('false')
  expect(await probe({ id: 's1', type: 'skill' })).toBe('false')
  expect(cloudFetch.mock.calls.filter((c) => c[0].path === '/features')).toHaveLength(2) // once per session after an answer
  expect(cloudFetch.mock.calls.filter((c) => c[0].path.includes('/addons'))).toHaveLength(0) // the hook itself never lists
})
