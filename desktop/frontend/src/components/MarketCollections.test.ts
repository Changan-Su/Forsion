// @vitest-environment happy-dom
import { grantTestBridge, legacyTrace } from '../services/grantTestBridge'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./pluginUninstall', () => ({ uninstallForsionPlugin: vi.fn(async () => true) }))
vi.mock('../amadeus/plugins/pluginStore', async (orig) => ({ ...(await orig<typeof import('../amadeus/plugins/pluginStore')>()), externalPluginsLoaded: () => true }))

import { AddonCountChip, AddonRow, MarketAddons, MarketSubscriptions, type AddonStore } from './MarketAddons'
import { LocaleProvider, setLocaleGlobal } from '../i18n'
import { loadAddonDataChoices, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { addonOfCard, resetMarketAddonsSupport } from '../services/marketAddons'
import { collectionRecords, listSubscribedCollections, rememberCollection } from '../services/marketCollections'
import { resetSubscriptionsForTest } from '../services/marketSubscriptions'

type Req = { path: string; method?: string; body?: unknown; expectAccountId?: string }
let routes: Record<string, (req: Req) => { status: number; json?: any }>
const cloudFetch = vi.fn(async (req: Req) => {
  const key = `${req.method || 'GET'} ${req.path.split('?')[0]}`
  const r = routes[key]
  if (req.expectAccountId && req.expectAccountId !== 'acc-1') return { status: 0, error: 'account_changed' }
  const response = r ? await r(req) : { status: 404, json: { detail: 'Not found' } }
  return { ...response, accountChecked: !!req.expectAccountId }
})
let host: HTMLDivElement
let root: Root
let store: AddonStore & { install: ReturnType<typeof vi.fn> }
let have: Set<string>
let contentHere: Record<string, 'present' | 'absent'> = {}
let contentVault: 'open' | 'none' | 'unreadable' = 'open'
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
// A confirm keeps its spinner until its whole run has landed (grant file write, then the PUTs after it). The grant is
// real file I/O on libuv's pool, which does not move with event-loop ticks: wait for the spinner by the clock, not by
// a tick count (100 ticks ran out first on busy CI workers; GRANT_IO_DELAY_MS=300 reproduces it every time).
const settle = async () => {
  const spinning = () => document.querySelector('[data-addon-confirm-go] .mk-spin, [data-collection-confirm-go] .mk-spin')
  for (let i = 0; i < 6; i++) await tick()
  const deadline = Date.now() + 4000
  while (spinning()) {
    if (Date.now() > deadline) throw new Error('settle: the confirm is still working after 4s')
    await tick()
  }
}
const q = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel)
const qa = (sel: string) => [...document.body.querySelectorAll<HTMLElement>(sel)]
async function click(el: Element | null) { expect(el, 'element').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
async function type(el: Element | null, value: string) {
  expect(el, 'field').toBeTruthy()
  const input = el as HTMLInputElement
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const calls = (method: string, path?: string) => cloudFetch.mock.calls.map((c) => c[0]).filter((r) => (r.method || 'GET') === method && (!path || r.path === path))

const tally = { id: 'market-p-tally', name: 'tally', version: '1.2.0', packageId: 'tally', setup: () => {} } as AmadeusPlugin
const addon = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Add-on ${id}`, type: 'amadeus-plugin', installSlug: `market-${id}`, summary: 's', author: 'demo-kai', latestVersion: '1.0.0', minAppVersion: '2.0.0',
  addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0' }] }, subscribers: 1, subscribed: false, ...extra,
})
const DETAIL = {
  id: 'c1', name: 'Starter kit', summary: 'Three to begin with', description: 'Line one\nLine two', owner: 'demo-kai', subscribers: 2,
  parent: { id: 'p-tally', name: 'Tally', installSlug: 'market-p-tally', packageId: 'tally' },
  items: [
    { addonId: 'a1', note: 'Start here', available: true, reason: null, item: addon('a1') },
    { addonId: 'a2', note: null, available: true, reason: null, item: addon('a2') },
    { addonId: 'cx', note: null, available: true, reason: null, item: addon('cx', { addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] }, content: { files: 3, bytes: 2048 } }) },
    { addonId: 'own1', note: null, available: true, reason: null, item: addon('own1') },
    { addonId: 'gone', note: null, available: false, reason: 'unlisted', item: { id: 'gone', name: 'Old one', type: 'amadeus-plugin' } },
  ],
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  localStorage.setItem('tangu_locale', 'en')
  resetMarketAddonsSupport(); resetSubscriptionsForTest()
  setAddonsEnabledForTest(true)
  cloudFetch.mockClear()
  have = new Set()
  routes = {
    'GET /features': () => ({ status: 200, json: { market_addons: true } }),
    'GET /market/mine': () => ({ status: 200, json: { items: [{ id: 'own1' }] } }),
    'GET /market/mine/collections': () => ({ status: 200, json: { limit: 50, itemsMax: 50, items: [] } }),
    'GET /market/items/p-tally/addons': () => ({ status: 200, json: { closed: false, counts: { all: 2 }, items: [addon('a1'), addon('a2', { absorbedBy: [{ parentId: 'p-tally', version: '1.5.0', match: 'same' }] })], total: 2, page: 1, pageSize: 20 } }),
    'GET /market/items/p-tally/collections': () => ({ status: 200, json: { closed: false, items: [{ id: 'c1', name: 'Starter kit', summary: 'Three to begin with', owner: 'demo-kai', items: 5, available: 4, subscribers: 2 }] } }),
    'GET /market/collections/c1': () => ({ status: 200, json: DETAIL }),
    'POST /market/collections/c1/subscribe': () => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'subscribed' }, { addonId: 'cx', result: 'subscribed' }, { addonId: 'own1', result: 'subscribed' }, { addonId: 'gone', result: 'unavailable', reason: 'unlisted' },
    ] } }),
    'DELETE /market/items/cx/subscription': () => ({ status: 200, json: { subscribed: false } }),
    'DELETE /market/items/own1/subscription': () => ({ status: 200, json: { subscribed: false } }),
  }
  contentHere = {}
  ;(window as any).tangu = {
    cloudFetch, marketInstall: vi.fn(), marketDetail: vi.fn(async () => null), appVersion: async () => '2.15.0',
    authStatus: async () => ({ loggedIn: true, accountId: 'acc-1', username: 'demo-lin' }), onAuthChanged: () => () => {},
    // the desktop's content add-on bridge (C7): a local vault "Notes" is open; nothing placed yet unless a test says so
    marketContentState: vi.fn(async (items: Array<{ itemId: string }>) => contentVault === 'none' ? { vault: null, reason: 'no-vault', ledger: true, items: {} }
      : { vault: { name: 'Notes', root: '/v', configured: '/v' }, ledger: contentVault !== 'unreadable', items: Object.fromEntries(items.map(({ itemId }) => [itemId, { records: [], folder: contentHere[itemId] ?? 'absent', dismissed: null }])) }),
    marketContentInstall: vi.fn(async (_id: string, o: { folder: string }) => ({ ok: true, folder: o.folder, files: 3, bytes: 2048, version: '1.0.0', sizes: [] })),
    marketContentRemovePlan: vi.fn(async () => ({ vault: true, records: [] })), marketContentRemove: vi.fn(), marketContentDismiss: vi.fn(async () => true),
  }
  contentVault = 'open'
  usePluginStore.setState({ plugins: [tally] })
  store = {
    install: vi.fn(async (c: { installSlug: string }) => { have.add(c.installSlug); return { ok: true } }),
    installed: (slug) => (have.has(slug) ? { slug, version: '1.0.0' } : undefined),
    refresh: vi.fn(),
    openSettings: vi.fn(),
  }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); resetAddonDataChoicesForTest()
  delete (window as any).tangu; setAddonsEnabledForTest(undefined); usePluginStore.setState({ plugins: [] })
})
async function mountTab(extra: Record<string, unknown> = {}) {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p-tally' }, store, ...extra }))) })
  await settle()
  await click(q('[data-addons-view-pick="collections"]'))
}

describe('what an add-on touches (S7b) and content add-ons', () => {
  const render = async (raw: Record<string, unknown>) => {
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(AddonRow, { x: addonOfCard(raw, 'p-tally')! }))) })
    await settle()
  }
  it('code: true is never drawn as "changes nothing"; commands list their names; null draws nothing', async () => {
    await render(addon('x', { touches: { code: true } }))
    expect(q('[data-addon-touches]')!.dataset.addonTouches).toBe('code')
    expect(q('[data-addon-touch-code]')!.textContent).toContain('Has code')
    expect(q('[data-addon-touch-code]')!.textContent).toContain('see all its hooks in the original plugin\'s Add-ons section in Settings')
    await render(addon('x', { touches: { code: true, commands: { count: 18, names: Array.from({ length: 16 }, (_, i) => `cmd-${i}`) } } }))
    expect(q('[data-addon-touches]')!.dataset.addonTouches).toBe('code+commands')
    expect(q('.mk-addon-touch-cmds summary')!.textContent).toBe('Changes how 18 commands look')
    expect(qa('.mk-addon-touch-cmds code')).toHaveLength(16)
    expect(q('.mk-addon-touch-cmds')!.textContent).toContain('and 2 more')
    await render(addon('x', { touches: { code: false, commands: { count: 2, names: ['count', 'reset'] } } }))
    expect(q('[data-addon-touches]')!.dataset.addonTouches).toBe('commands')
    expect(q('[data-addon-touch-code]')).toBeNull()
    for (const touches of [null, undefined, { code: false }, 'junk']) {
      await render(addon('x', { touches }))
      expect(q('[data-addon-touches]')).toBeNull()
    }
  })
  // C7 flipped this (it used to say "no subscribe button"): content add-ons are subscribed like the others where content can
  // be placed (the desktop); without that bridge (phones, the web) the row stays read only
  it('a content add-on shows its files and size, not touches; it gets the subscribe button where content can be placed', async () => {
    await render(addon('c', { addon: { kind: 'content', parents: [] }, content: { files: 12, bytes: 3 * 1024 * 1024 }, touches: { code: true } }))
    expect(q('[data-addon-content-facts]')!.textContent).toBe('12 files · 3 MB')
    expect(q('[data-addon-touches]')).toBeNull()
    await act(async () => root.unmount()); root = createRoot(host)
    routes['GET /market/items/p-tally/addons'] = () => ({ status: 200, json: { closed: false, counts: { all: 2, content: 1, feature: 1 }, items: [addon('a1'), addon('c', { addon: { kind: 'content', parents: [] }, content: { files: 1, bytes: 10 } })], total: 2, page: 1, pageSize: 20 } })
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p-tally' }, store }))) })
    await settle()
    expect(q('[data-market-addon="a1"] [data-addon-subscribe]')).toBeTruthy()
    expect(q('[data-market-addon="c"] [data-addon-subscribe]')).toBeTruthy()
    expect(q('[data-market-addon="c"] [data-addon-content-facts]')!.textContent).toBe('1 file · 10 B')
    // no content bridge: read only
    await act(async () => root.unmount()); root = createRoot(host)
    delete (window as any).tangu.marketContentInstall
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p-tally' }, store }))) })
    await settle()
    expect(q('[data-market-addon="a1"] [data-addon-subscribe]')).toBeTruthy()
    expect(q('[data-market-addon="c"] [data-addon-subscribe]')).toBeNull()
  })
  it('the Content chip: its own chip (never "Other"), its own empty state; a kind this client does not know falls into "Other"', async () => {
    routes['GET /market/items/p-tally/addons'] = (req) => {
      const kind = new URLSearchParams(req.path.split('?')[1] || '').get('kind')
      const all = [addon('a1'), addon('c', { addon: { kind: 'content', parents: [] }, content: { files: 1, bytes: 10 } }), addon('t', { addon: { kind: 'theme', parents: [] } })]
      const items = kind === 'content' ? [] : kind ? all.filter((x) => x.addon.kind === kind) : all // content: gone since the counts were read
      return { status: 200, json: { closed: false, counts: { all: 3, content: 1, feature: 1, theme: 1 }, items, total: items.length, page: 1, pageSize: 20 } }
    }
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p-tally' }, store }))) })
    await settle()
    expect(qa('[data-addons-kind]').map((x) => x.dataset.addonsKind)).toEqual(['all', 'content', 'feature', 'other'])
    expect(q('[data-addons-kind="content"]')!.textContent).toBe('Content1')
    await click(q('[data-addons-kind="other"]'))
    expect(qa('[data-market-addon]').map((x) => x.dataset.marketAddon)).toEqual(['t'])
    await click(q('[data-addons-kind="content"]'))
    expect(qa('[data-market-addon]')).toHaveLength(0)
    expect(q('[data-addons-empty]')!.textContent).toBe('No add-ons of this kind yet.')
  })

  it('the row\'s Subscribe is a quiet button (not the solid main one)', async () => {
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p-tally' }, store }))) })
    await settle()
    const btn = q('[data-market-addon="a1"] [data-addon-subscribe="off"]')!
    expect(btn.className).toContain('ghost')
    expect(btn.className).not.toContain('primary')
  })
  it('"N add-ons" only when the server sends a positive count; it opens the add-ons', async () => {
    const open = vi.fn()
    for (const n of [undefined, 0, -1, 'x']) {
      await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(AddonCountChip, { n, onOpen: open }))) })
      expect(q('[data-addon-count]')).toBeNull()
    }
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(AddonCountChip, { n: 7, onOpen: open }))) })
    expect(q('[data-addon-count]')!.textContent).toBe('7 add-ons')
    await click(q('[data-addon-count]'))
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('collections in the Add-ons tab', () => {
  it('lists them; a collection shows its entries as add-on rows, taken-down ones greyed and not openable', async () => {
    await mountTab()
    expect(q('[data-collection="c1"]')!.textContent).toContain('Starter kit')
    expect(q('[data-collection="c1"]')!.textContent).toContain('5 add-ons')
    expect(q('[data-collection="c1"]')!.textContent).toContain('4 available')
    await click(q('[data-collection-open="c1"]'))
    expect(q('[data-collection-view="c1"]')!.textContent).toContain('Line one')
    expect(qa('[data-collection-entries] [data-market-addon]').map((x) => x.dataset.marketAddon)).toEqual(['a1', 'a2', 'cx', 'own1', 'gone'])
    expect(q('[data-market-addon="a1"] [data-addon-note]')!.textContent).toBe('Start here')
    expect(q('[data-market-addon="gone"]')!.hasAttribute('data-addon-dim')).toBe(true)
    expect(q('[data-market-addon="gone"] [data-addon-mark="unavailable"]')!.textContent).toBe('Taken down')
    expect(q('[data-market-addon="gone"] button.mk-addon-name')).toBeNull()
    expect(q('[data-market-addon="cx"] [data-addon-subscribe]')).toBeTruthy() // content: subscribed like the others (C7 flipped "read only")
    expect(q('[data-collection-report]')).toBeNull() // not the plugin's author
  })

  it.each(['bridge','exists'])('keeps the subscription and translates placement failures (%s)', async (kind) => {
    const place = (window as any).tangu.marketContentInstall
    if (kind === 'bridge') place.mockRejectedValueOnce(new Error("Error invoking remote method 'market:contentInstall': Error: install: test"))
    else place.mockResolvedValueOnce({ ok: false, code: 'exists' })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    const item = () => q('[data-collection-confirm-entry="cx"]')!
    expect(item().dataset.collectionConfirmOutcome).toBe('notInstalled')
    expect(item().textContent).toContain(kind === 'bridge' ? 'Try again later' : 'nothing was overwritten')
    expect(item().textContent).not.toMatch(/market:|remote method|Error:/)
    await act(async () => setLocaleGlobal('zh'))
    expect(item().textContent).toContain(kind === 'bridge' ? '稍后再试' : '没有覆盖')
    expect(place).toHaveBeenCalledTimes(1)
    expect(calls('POST')).toHaveLength(1)
    await act(async () => setLocaleGlobal('en'))
  })

  it('subscribe to all: one card says what each entry does; then the call, the skipped ones off again, installs one by one', async () => {
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    const action = (id: string) => q(`[data-collection-confirm-entry="${id}"]`)!.dataset.collectionConfirmAction
    // C7 flipped cx from "skip:content": a content add-on is placed in the open vault, and the card says how many files, how large
    expect(['a1', 'a2', 'cx', 'own1', 'gone'].map(action)).toEqual(['install', 'install', 'install', 'skip:mine', 'skip:unavailable'])
    expect(q('[data-collection-confirm-entry="cx"]')!.textContent).toContain('Subscribe and place 3 files · 2 KB')
    expect(q('[data-collection-confirm-note="content"]')!.textContent).toContain('"Notes"')
    expect(q('[data-collection-confirm-entry="a2"] [data-collection-confirm-absorbed]')!.textContent).toContain('1.5.0')
    expect(q('[data-collection-confirm-entry="gone"]')!.textContent).toContain('Skipped: Taken down')
    expect(q('[data-collection-confirm-go]')!.textContent).toBe('Subscribe to 3')
    await click(q('[data-collection-confirm-go]'))
    const order = cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method && r.method !== 'GET').map((r) => `${r.method} ${r.path}`)
    expect([...calls('POST'), ...calls('DELETE')].map((r) => (r as any).expectAccountId)).toEqual(['acc-1', 'acc-1'])
    expect(order).toEqual(['POST /market/collections/c1/subscribe', 'DELETE /market/items/own1/subscription'])
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual(['a1', 'a2']) // never the plugin install for content
    const host = q('[data-collection-confirm="c1"] .mk-addon-review')
    expect(host).toBeInstanceOf(HTMLElement)
    for (const call of store.install.mock.calls) expect(call.at(1)).toBe(host)
    expect((window as any).tangu.marketContentInstall.mock.calls).toEqual([['cx', { folder: 'Plugins/market-cx', vault: '/v' }]])
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('installed')
    expect(q('[data-collection-confirm-entry="cx"]')!.dataset.collectionConfirmOutcome).toBe('installed')
    expect(q('[data-collection-confirm-entry="cx"]')!.textContent).toContain('Subscribed and placed in the vault')
    expect(collectionRecords('acc-1')[0]).toMatchObject({ id: 'c1', parentId: 'p-tally', known: ['a1', 'a2', 'cx', 'own1', 'gone'] })
    await click(q('[data-collection-confirm-done]'))
    expect(q('[data-collection-confirm]')).toBeNull()
  })

  it('G2 B8 dispatch rejection on the first data PUT stops the collection before installation or another write', async () => {
    const bridge = grantTestBridge()
    const set = bridge.confirm
    ;(window as any).tangu.addonDataAccess = bridge
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((it) =>
      ['a1', 'a2'].includes(it.addonId) ? { ...it, item: { ...it.item, installSlug: `market-00000000-0000-4000-8000-00000000000${it.addonId[1]}` } } : it) } })
    // The host has detected the switch but the auth broadcast is still pending.
    routes['PUT /market/items/a1/subscription'] = () => ({ status: 0, error: 'account_changed' })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(calls('PUT')).toEqual([expect.objectContaining({ expectAccountId: 'acc-1', path: '/market/items/a1/subscription' })])
    expect(set).toHaveBeenCalledTimes(1)
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-collection-confirm]')).toBeNull()
    expect(q('[data-collection-subscribe="c1"]')).toBeNull()
  })

  it('cancel an original on a server without skip lists: no subscriptions, the same choices are ready to retry', async () => {
    usePluginStore.setState({ plugins: [] })
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    ;(window as any).tangu.addonDataAccess = grantTestBridge({})
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((it) => (it.addonId === 'a1' || it.addonId === 'a2' ? { ...it, item: { ...it.item, installSlug: SL(it.addonId) } } : it)) } })
    ;(window as any).tangu.marketList = vi.fn()
    ;(window as any).tangu.marketDetail = vi.fn(async () => ({ id: 'p-tally', name: 'Tally', type: 'amadeus-plugin', installSlug: 'market-p-tally', latestVersion: '1.2.0' }))
    store.install.mockResolvedValueOnce({ ok: false, cancelled: true })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    const go = q('[data-collection-confirm-go]') as HTMLButtonElement
    await click(go)
    expect(store.install.mock.calls.map((c) => [c[0].id, c.at(2)])).toEqual([['p-tally', 'base']])
    expect(calls('POST')).toEqual([])
    expect(calls('PUT')).toEqual([])
    expect(calls('DELETE')).toEqual([])
    expect(collectionRecords('acc-1')).toEqual([])
    expect(q('[data-collection-confirm-done]')).toBeNull()
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('off')
    expect(q('[data-collection-confirm-go]')).toBe(go)
    expect(go.disabled).toBe(false)
    store.install.mockImplementationOnce(async () => {
      usePluginStore.setState({ plugins: [tally] })
      return { ok: true }
    })
    await click(go)
    expect(calls('POST', '/market/collections/c1/subscribe')).toHaveLength(1)
    expect(store.install.mock.calls.map((c) => c.at(2))).toEqual(['base', 'base', 'addon', 'addon'])
    expect(calls('PUT').map((r) => r.body)).toEqual([{ dataAccess: { 'p-tally': false } }, { dataAccess: { 'p-tally': false } }])
    expect(q('[data-collection-confirm-done]')).toBeTruthy()
  })

  it('C3: one data row per original the code add-ons sit on (content: none); unticked → kept here and on the account as "no" for each one subscribed', async () => {
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    // a2 was set to "no" on this device before (subscribed alone, then switched off): a ticked collection row never widens it
    const choices: Record<string, Record<string, boolean>> = { [SL('a2')]: { tally: false } }
    ;(window as any).tangu.addonDataAccess = grantTestBridge(choices)
    // Store add-on folders are market-<uuid> (the choice is only kept for those)
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((it) => (it.addonId === 'a1' || it.addonId === 'a2' ? { ...it, item: { ...it.item, installSlug: SL(it.addonId) } } : it)) } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    expect(qa('[data-collection-confirm] [data-addon-data-row]').map((r) => [r.dataset.addonDataRow, r.dataset.addonDataOn])).toEqual([['tally', 'on']])
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('off')
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on')
    await click(q('[data-collection-confirm-go]'))
    expect(choices).toEqual({ [SL('a1')]: { tally: true }, [SL('a2')]: { tally: false } })
    expect(calls('PUT').map((r) => [r.path, r.body])).toEqual([['/market/items/a1/subscription', { dataAccess: { 'p-tally': true } }], ['/market/items/a2/subscription', { dataAccess: { 'p-tally': false } }]])
  })

  it('C3: this device\'s choices can\'t be read → no "yes" is written for any add-on (here or on the account); a "no" still is', async () => {
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    const bridge = grantTestBridge()
    bridge.get.mockResolvedValue({ ok: false })
    ;(window as any).tangu.addonDataAccess = bridge
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((it) => (it.addonId === 'a1' || it.addonId === 'a2' ? { ...it, item: { ...it.item, installSlug: SL(it.addonId) } } : it)) } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(bridge.confirm).not.toHaveBeenCalled()
    expect(calls('PUT')).toEqual([])
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual(['a1', 'a2']) // installed all the same: they just can't read
    // unticked: the "no" is kept even so
    await act(async () => root.unmount()); root = createRoot(host); resetAddonDataChoicesForTest(); cloudFetch.mockClear(); have = new Set()
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(bridge.confirm.mock.calls.map((c) => c[1])).toEqual([SL('a1'), SL('a2')])
    expect(calls('PUT')).toEqual([])
  })

  it('R2 P0-4 a "no" that could not be kept here where this device has a "yes": subscribed, but no grant sent or install attempted', async () => {
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    const choices: Record<string, Record<string, boolean>> = { [SL('a1')]: { tally: true } }
    const bridge = grantTestBridge(choices)
    const set = bridge.confirm.mockRejectedValue(new Error('rename'))
    ;(window as any).tangu.addonDataAccess = bridge
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((it) => (it.addonId === 'a1' || it.addonId === 'a2' ? { ...it, item: { ...it.item, installSlug: SL(it.addonId) } } : it)) } })
    routes['PUT /market/items/a1/subscription'] = () => ({ status: 200, json: {} })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: {} })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(set.mock.calls.map((c) => c[1])).toEqual([SL('a1'), SL('a2')])
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual([])
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('dataNotSaved')
    expect(q('[data-collection-confirm-entry="a1"]')!.textContent).toContain('Subscribed, but this device could not save the read permissions. The add-on was not installed.')
    expect(q('[data-collection-confirm-entry="a2"]')!.dataset.collectionConfirmOutcome).toBe('dataNotSaved')
    expect(calls('PUT')).toEqual([])
  })

  it('A1 this window\'s copy is older than the main process (another window kept a "yes" since): the "no" that can\'t be saved still keeps it from being installed', async () => {
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    const choices: Record<string, Record<string, boolean>> = {}
    const bridge = grantTestBridge(choices)
    const set = bridge.confirm.mockRejectedValue(new Error('rename'))
    ;(window as any).tangu.addonDataAccess = bridge
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.filter((it) => it.addonId === 'a1').map((it) => ({ ...it, item: { ...it.item, installSlug: SL('a1') } })) } })
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [{ addonId: 'a1', result: 'subscribed' }] } })
    routes['PUT /market/items/a1/subscription'] = () => ({ status: 200, json: {} })
    await loadAddonDataChoices() // this window read them earlier: nothing kept for it then
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await bridge.otherWindow(SL('a1'), { tally: true }) // committed without a broadcast to this window
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('dataNotSaved')
    expect(calls('PUT')).toEqual([])
  })

  it('R2 P1-4 the choice did not reach the account after the one click (its PUT failed): noted, and sent when Store › Installed opens, as this account', async () => {
    const SL = (id: string) => `market-00000000-0000-4000-8000-0000000000${id === 'a1' ? '01' : '02'}`
    const choices: Record<string, Record<string, boolean>> = {}
    ;(window as any).tangu.addonDataAccess = grantTestBridge(choices)
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.filter((it) => it.addonId === 'a1').map((it) => ({ ...it, item: { ...it.item, installSlug: SL('a1') } })) } })
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [{ addonId: 'a1', result: 'subscribed' }] } })
    let down = true
    let cell: Record<string, boolean> = {}
    routes['PUT /market/items/a1/subscription'] = (req) => { if (down) return { status: 503, json: { detail: 'Try later' } }; cell = (req.body as { dataAccess: Record<string, boolean> }).dataAccess; return { status: 200, json: {} } }
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('installed')
    expect(choices[SL('a1')]).toEqual({ tally: false })
    expect(calls('PUT', '/market/items/a1/subscription')).toHaveLength(1)
    // later: the Store's Installed tab opens (the server is back); the account still subscribes, with no answer yet
    await act(async () => root.unmount()); root = createRoot(host)
    down = false
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, reason: null, item: { ...addon('a1'), installSlug: SL('a1') }, install: { id: 'a1', installSlug: SL('a1'), type: 'amadeus-plugin', version: '1.0.0' }, dataAccess: cell }] } })
    // The list renders after the disk-backed replay finishes, including a no-op replay.
    const openInstalled = async () => {
      await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
      await vi.waitFor(async () => {
        await tick()
        expect(q('[data-market-subscriptions="1"]')).toBeTruthy()
      }, { timeout: 3000 })
    }
    await openInstalled()
    expect(cell).toEqual({ 'p-tally': false })
    expect(calls('PUT', '/market/items/a1/subscription').map((r) => r.body)).toEqual([{ dataAccess: { 'p-tally': false } }, { dataAccess: { 'p-tally': false } }])
    // sent once: opening it again sends nothing more
    await act(async () => root.unmount()); root = createRoot(host)
    await openInstalled()
    expect(calls('PUT', '/market/items/a1/subscription')).toHaveLength(2)
  })

  it('content add-ons (C7): no local vault, an unreadable placement record → skipped and why; already in this vault → only subscribed, nothing copied', async () => {
    const actionOf = async () => {
      await mountTab(); await click(q('[data-collection-open="c1"]')); await click(q('[data-collection-subscribe="c1"]'))
      const a = q('[data-collection-confirm-entry="cx"]')!.dataset.collectionConfirmAction
      const text = q('[data-collection-confirm-entry="cx"]')!.textContent
      await act(async () => root.unmount()); root = createRoot(host)
      return [a, text]
    }
    contentVault = 'none'
    expect(await actionOf()).toEqual(['skip:noVault', expect.stringContaining('Skipped: no local vault is open')])
    contentVault = 'unreadable'
    expect(await actionOf()).toEqual(['skip:contentUnknown', expect.stringContaining('Skipped: unclear whether it is in this vault')])
    contentVault = 'open'; contentHere = { cx: 'present' }
    await mountTab(); await click(q('[data-collection-open="c1"]')); await click(q('[data-collection-subscribe="c1"]'))
    expect(q('[data-collection-confirm-entry="cx"]')!.dataset.collectionConfirmAction).toBe('here')
    expect(q('[data-collection-confirm-entry="cx"]')!.textContent).toContain('Already in this vault')
    await click(q('[data-collection-confirm-go]'))
    expect((window as any).tangu.marketContentInstall).not.toHaveBeenCalled()
    expect(q('[data-collection-confirm-entry="cx"]')!.dataset.collectionConfirmOutcome).toBe('here')
  })

  it('which add-ons are your own could not be read: the card says so and subscribes nothing (not known is not "none")', async () => {
    routes['GET /market/mine'] = () => ({ status: 503, json: { detail: 'busy' } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    expect(q('[data-collection-confirm-note="mine-failed"]')).toBeTruthy()
    expect(q<HTMLButtonElement>('[data-collection-confirm-go]')!.disabled).toBe(true)
    expect(calls('POST')).toHaveLength(0)
  })

  it('an original whose Store details cannot be read: its entry says so (not "does not fit") and stays new, to try again', async () => {
    const aux = { addonId: 'ax', note: null, available: true, reason: null, item: addon('ax', { addon: { kind: 'feature', parents: [{ id: 'p-aux', name: 'Aux', packageId: 'aux', minVersion: null }] } }) }
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: [...DETAIL.items, aux] } })
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'subscribed' }, { addonId: 'cx', result: 'subscribed' }, { addonId: 'own1', result: 'subscribed' },
      { addonId: 'gone', result: 'unavailable', reason: 'unlisted' }, { addonId: 'ax', result: 'subscribed' },
    ] } })
    routes['DELETE /market/items/ax/subscription'] = () => ({ status: 200, json: { subscribed: false } })
    ;(window as any).tangu.marketDetail = vi.fn(async (id: string) => { throw new Error(`${id}: timeout`) })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    expect(q('[data-collection-confirm-entry="ax"]')!.dataset.collectionConfirmAction).toBe('skip:baseUnreadable')
    expect(q('[data-collection-confirm-entry="ax"]')!.textContent).toContain('Skipped: could not read "Aux" from the Store; try again later')
    expect(q('[data-collection-confirm-entry="ax"]')!.textContent).not.toContain('does not fit')
    await click(q('[data-collection-confirm-go]'))
    expect(calls('DELETE').map((r) => r.path)).toContain('/market/items/ax/subscription') // not left subscribed
    const rec = collectionRecords('acc-1')[0]
    expect(rec.known).toEqual(['a1', 'a2', 'cx', 'own1', 'gone'])
    expect(rec.known).not.toContain('ax')
  })

  it('nothing the server could subscribe: the collection is not remembered as subscribed', async () => {
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'limit' }, { addonId: 'a2', result: 'limit' }, { addonId: 'cx', result: 'limit' }, { addonId: 'own1', result: 'limit' }, { addonId: 'gone', result: 'unavailable', reason: 'unlisted' },
    ] } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('limit')
    expect(collectionRecords('acc-1')).toEqual([])
  })

  it('another account signs in: an open collection (maybe the last one\'s draft) closes', async () => {
    let onAuth: (() => void) | null = null
    let who = 'acc-1'
    ;(window as any).tangu.authStatus = async () => ({ loggedIn: true, accountId: who, username: who })
    ;(window as any).tangu.onAuthChanged = (fn: () => void) => { onAuth = fn; return () => {} }
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    expect(q('[data-collection-view="c1"]')).toBeTruthy()
    who = 'acc-2'
    await act(async () => { onAuth?.() }); await settle()
    expect(q('[data-collection-view="c1"]')).toBeNull()
    expect(q('[data-collection="c1"]')).toBeTruthy()
  })

  it('"Plugin add-ons" off: the card says so and links to the setting; nothing can be subscribed', async () => {
    setAddonsEnabledForTest(false)
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    expect(q('[data-collection-confirm] [data-addon-confirm-note="switch-off"]')).toBeTruthy()
    expect(q<HTMLButtonElement>('[data-collection-confirm-go]')!.disabled).toBe(true)
    await click(q('[data-collection-confirm] [data-addon-open-setting]'))
    expect(store.openSettings).toHaveBeenCalledWith('amadeus-plugins/pl-forsion')
  })

  it('new collection: name, add-ons in order, then one create request (it goes to review)', async () => {
    await mountTab()
    routes['POST /market/collections'] = (req) => ({ status: 201, json: { id: 'c9', name: (req.body as { name: string }).name, owner: 'demo-lin', items: [], mine: true, status: 'pending', rev: 1 } })
    routes['GET /market/collections/c9'] = () => ({ status: 200, json: { id: 'c9', name: 'Mine', owner: 'demo-lin', items: [], mine: true, status: 'pending', rev: 1, parent: DETAIL.parent } })
    await click(q('[data-collection-new]'))
    expect(q('[data-collection-editor]')!.textContent).toContain('It goes to review when saved')
    await type(q('[data-collection-field="name"]'), 'Mine')
    await click(q('[data-collection-add="a2"]'))
    await click(q('[data-collection-add="a1"]'))
    await click(q('[data-collection-up="a1"]'))
    await click(q('[data-collection-save]'))
    expect(calls('POST', '/market/collections')[0].body).toEqual({ parentId: 'p-tally', name: 'Mine', summary: '', description: '', items: [{ addonId: 'a1' }, { addonId: 'a2' }] })
    expect(q('[data-collection-view="c9"]')!.dataset.collectionStatus).toBe('pending')
    expect(q('[data-collection-own-note]')!.textContent).toContain('only you can see it')
  })

  it('edit: only the changed text is sent (with rev), then the new order with the rev it got back', async () => {
    const own = { ...DETAIL, owner: 'demo-lin', mine: true, status: 'approved', rev: 4, textReview: null }
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: own })
    routes['PATCH /market/collections/c1'] = () => ({ status: 200, json: { ...own, rev: 5, textReview: { pending: true } } })
    routes['PUT /market/collections/c1/items'] = () => ({ status: 200, json: { ...own, rev: 6, textReview: { pending: true } } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-edit="c1"]'))
    expect(q('[data-collection-editor]')!.textContent).toContain('A new name or description is reviewed again')
    await type(q('[data-collection-field="summary"]'), 'Better summary')
    await click(q('[data-collection-remove="a2"]'))
    await click(q('[data-collection-save]'))
    expect(calls('PATCH', '/market/collections/c1').map((r) => r.body)).toEqual([{ summary: 'Better summary', rev: 4 }])
    expect(calls('PUT', '/market/collections/c1/items').map((r) => r.body)).toEqual([{ items: ['a1', 'cx', 'own1', 'gone'].map((addonId) => ({ addonId })), rev: 5 }])
  })

  it.each([
    [{ detail: 'Try later' }, 'Try later', 'Try later'],
    [{ detail: '稍后再试', detailEn: 'Please retry' }, 'Please retry', '稍后再试'],
    [{}, 'The request failed (503)', '请求失败（503）'],
  ] as const)('edit: text saved, list failed (%j); translate the reason and retry only the list', async (reply, en, zh) => {
    const own = { ...DETAIL, owner: 'demo-lin', mine: true, status: 'pending', rev: 4, textReview: null }
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: own })
    routes['PATCH /market/collections/c1'] = (req) => ({ status: 200, json: { ...own, ...(req.body as object), rev: 5 } })
    routes['PUT /market/collections/c1/items'] = () => ({ status: 503, json: reply })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-edit="c1"]'))
    await type(q('[data-collection-field="summary"]'), 'Better summary')
    await click(q('[data-collection-remove="a2"]'))
    await click(q('[data-collection-save]'))
    expect(q('[data-collection-editor-error]')!.textContent).toContain('the add-on list was not: ' + en)
    await act(async () => setLocaleGlobal('zh'))
    expect(q('[data-collection-editor-error]')!.textContent).toContain('拓展列表没保存：' + zh)
    await act(async () => setLocaleGlobal('en'))
    expect(calls('PUT', '/market/collections/c1/items')).toHaveLength(1)
    expect(q('[data-collection-picked]')!.dataset.collectionPicked).toBe('4')
    routes['PUT /market/collections/c1/items'] = () => ({ status: 200, json: { ...own, summary: 'Better summary', rev: 6 } })
    await click(q('[data-collection-save]'))
    expect(calls('PATCH', '/market/collections/c1')).toHaveLength(1)
    expect(calls('PUT', '/market/collections/c1/items').map((r) => (r.body as { rev: number }).rev)).toEqual([5, 5])
    expect(q('[data-collection-editor]')).toBeNull()
  })

  it('delete: one confirm, then the DELETE, then back on the list', async () => {
    const own = { ...DETAIL, owner: 'demo-lin', mine: true, status: 'pending', rev: 1 }
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: own })
    routes['DELETE /market/collections/c1'] = () => ({ status: 200, json: { ok: true } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-delete="c1"]'))
    expect(calls('DELETE', '/market/collections/c1')).toHaveLength(0) // not before the confirm
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('.dialog-actions .dialog-btn')].find((b) => b.textContent === 'Delete')
    await click(confirm ?? null)
    expect(calls('DELETE', '/market/collections/c1')).toHaveLength(1)
    expect(q('[data-collection-view="c1"]')).toBeNull()
    expect(q('[data-market-collections]')).toBeTruthy()
  })

  it.each([false, true])('an open report follows the UI language without resubmitting (duplicate: %s)', async (duplicate) => {
    const path = '/market/mine/p-tally/collections/c1/report'
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'p-tally' }] } })
    routes['POST ' + path] = () => ({ status: 201, json: { duplicate } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-report="c1"]'))
    const form = '[data-collection-report-form]'
    const reason = q<HTMLSelectElement>(form + ' select')!
    await act(async () => { reason.value = 'other'; reason.dispatchEvent(new Event('change', { bubbles: true })) })
    await click(q(form + ' button[type="submit"]'))
    expect(q(form + ' [role="alert"]')!.textContent).toContain('Add a few words')
    await act(async () => setLocaleGlobal('zh'))
    expect(q(form + ' [role="alert"]')!.textContent).toContain('请写几句说明')
    expect(calls('POST', path)).toHaveLength(0)
    await type(q(form + ' textarea'), 'Wrong description')
    await click(q(form + ' button[type="submit"]'))
    const message = () => q('[data-collection-report-done] [role="status"]')!.textContent
    expect(message()).toContain(duplicate ? '已经举报' : '举报已提交')
    await act(async () => setLocaleGlobal('en'))
    expect(message()).toContain(duplicate ? 'already reported' : 'Report sent')
    expect(calls('POST', path)).toHaveLength(1)
  })

  it('rejected: the reason shows; the plugin\'s author gets a quiet report link and sends a report', async () => {
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'p-tally' }] } })
    routes['POST /market/mine/p-tally/collections/c1/report'] = () => ({ status: 201, json: { duplicate: false } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-report="c1"]'))
    await click(q('[data-collection-report-form] button[type="submit"]'))
    expect(calls('POST', '/market/mine/p-tally/collections/c1/report')[0].body).toEqual({ reason: 'spam' })
    expect(q('[data-collection-report-done]')!.textContent).toContain('Report sent')
    await act(async () => root.unmount()); root = createRoot(host)
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, mine: true, status: 'rejected', reviewNote: 'Too thin', rev: 2 } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    expect(q('[data-collection-own-note]')!.textContent).toContain('Not approved: Too thin')
  })

  it('on a phone: look only — no subscribe, no new, no edit', async () => {
    ;(window as any).tangu.mobile = true
    await mountTab()
    expect(q('[data-collection-new]')).toBeNull()
    await click(q('[data-collection-open="c1"]'))
    expect(q('[data-collection-subscribe]')).toBeNull()
    expect(q('[data-addon-subscribe]')).toBeNull()
    expect(calls('GET', '/market/mine/collections')).toHaveLength(0)
  })
})

describe('Store › Installed: subscribed collections', () => {
  it('points out entries added since; offers them, never installs on its own; "Not now" marks them seen', async () => {
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter kit' }, ['a1', 'cx', 'own1', 'gone'])
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [] } })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: { subscribed: true } })
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
    await settle()
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('1')
    expect(store.install).not.toHaveBeenCalled()
    await click(q('[data-collection-look-new="c1"]'))
    expect(qa('[data-collection-confirm-entry]').map((x) => x.dataset.collectionConfirmEntry)).toEqual(['a2'])
    await click(q('[data-collection-confirm-go]'))
    expect(calls('PUT').map((r) => r.path)).toEqual(['/market/items/a2/subscription'])
    expect(calls('POST')).toHaveLength(0) // not the one click again: it would bring back what was dropped
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual(['a2'])
    expect(collectionRecords('acc-1')[0].known).toContain('a2')
    // the card stays open with how each went (the list behind it reloads)
    expect(q('[data-collection-confirm-entry="a2"]')!.dataset.collectionConfirmOutcome).toBe('installed')
    await click(q('[data-collection-confirm-done]'))
    expect(q('[data-collection-confirm]')).toBeNull()
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('0')
  })

  it('a new entry that did not get subscribed stays new, to try again', async () => {
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter kit' }, ['a1', 'cx', 'own1', 'gone'])
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [] } })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 503, json: { detail: 'Try later' } })
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
    await settle()
    await click(q('[data-collection-look-new="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(q('[data-collection-confirm-entry="a2"]')!.dataset.collectionConfirmOutcome).toBe('failed')
    expect(collectionRecords('acc-1')[0].known).not.toContain('a2')
    await click(q('[data-collection-confirm-done]'))
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('1')
  })

  it('the server switch went off (a remembered "on" was stale): no collections either', async () => {
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter kit' }, ['a1'])
    routes['GET /market/subscriptions'] = () => ({ status: 404, json: { error: 'not_found' } })
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
    await settle()
    expect(q('[data-subscribed-collections]')).toBeNull()
    expect(calls('GET', '/market/collections/c1')).toHaveLength(0)
  })
})

// ── C6b: the server's S9 (skip list, the account's subscribed collections, the row facts on entries) ──
describe('S9: a collection entry shows what it touches, as an Add-ons row', () => {
  it('touches / absorbedBy beside the card: code: true is "Has code", never "changes nothing"; null / absent draws nothing; content: its files only', async () => {
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: [
      { ...DETAIL.items[0], touches: { code: true }, absorbedBy: [] },
      { ...DETAIL.items[1], touches: { code: false, commands: { count: 2, names: ['tally-add', 'tally-sum'] } }, absorbedBy: [{ parentId: 'p-tally', version: '1.5.0', match: 'same' }] },
      { ...DETAIL.items[2], absorbedBy: [] }, // content: no touches key
      { ...DETAIL.items[3], touches: null, absorbedBy: [] }, // not known
      { ...DETAIL.items[4], absorbedBy: [] }, // taken down: no touches
    ] } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    const row = (id: string) => q(`[data-collection-entries] [data-market-addon="${id}"]`)!
    expect(row('a1').querySelector('[data-addon-touches]')!.getAttribute('data-addon-touches')).toBe('code')
    expect(row('a1').querySelector('[data-addon-touch-code]')!.textContent).toContain('Has code')
    expect(row('a1').textContent).not.toMatch(/changes nothing|does not touch/i)
    expect(row('a2').querySelector('[data-addon-touches]')!.getAttribute('data-addon-touches')).toBe('commands')
    expect(row('a2').querySelector('details summary')!.textContent).toBe('Changes how 2 commands look')
    expect(row('a2').querySelector('[data-addon-mark="absorbed"]')!.getAttribute('data-absorbed-match')).toBe('same')
    expect(row('cx').querySelector('[data-addon-touches]')).toBeNull()
    expect(row('cx').querySelector('[data-addon-content-facts]')).toBeTruthy()
    expect(row('own1').querySelector('[data-addon-touches]')).toBeNull()
    expect(row('gone').querySelector('[data-addon-touches]')).toBeNull()
  })

  it('an older server (nothing beside the card): the rows are as before', async () => {
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    expect(qa('[data-collection-entries] [data-addon-touches]')).toHaveLength(0)
  })
})

describe('S9: subscribe to all with a skip list', () => {
  const S9_MINE = () => ({ status: 200, json: { items: [{ id: 'own1' }], collectionSubscriptions: true } })
  it('the server says it takes one: the skipped entries go with the one click; nothing is taken off afterwards; the bit is read again right before', async () => {
    routes['GET /market/mine'] = S9_MINE
    routes['POST /market/collections/c1/subscribe'] = (req) => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'subscribed' }, { addonId: 'cx', result: 'subscribed' }, { addonId: 'own1', result: 'skipped' }, { addonId: 'gone', result: 'unavailable', reason: 'unlisted' },
    ], skipped: 1, skipIgnored: ((req.body as { skip?: string[] })?.skip ?? []).filter((x) => !['a1', 'a2', 'cx', 'own1', 'gone'].includes(x)) } })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    const before = calls('GET', '/market/mine').length
    await click(q('[data-collection-confirm-go]'))
    expect(calls('GET', '/market/mine').length).toBe(before + 1)
    expect(calls('POST').map((r) => r.body)).toEqual([{ skip: ['own1', 'gone'] }])
    expect(calls('DELETE')).toHaveLength(0)
    expect(calls('PUT', '/market/collections/c1/seen')).toHaveLength(0) // nothing left to try again: the server's seen stands
    expect(q('[data-collection-confirm-entry="own1"]')!.dataset.collectionConfirmOutcome).toBe('skipped')
    expect(q('[data-collection-confirm-entry="own1"]')!.textContent).toContain('Skipped: you made it')
    expect(q('[data-collection-confirm-entry="a1"]')!.dataset.collectionConfirmOutcome).toBe('installed')
    expect(q('[data-collection-confirm-note="undo-failed"]')).toBeNull()
  })

  it('a skipped entry the server says is no longer in the collection says so; an entry left to try again is taken out of seen', async () => {
    routes['GET /market/mine'] = S9_MINE
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'limit' }, { addonId: 'cx', result: 'subscribed' }, { addonId: 'gone', result: 'unavailable', reason: 'unlisted' },
    ], skipped: 0, skipIgnored: ['own1'] } })
    routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(q('[data-collection-confirm-entry="own1"]')!.textContent).toContain('Skipped: no longer in this collection')
    expect(q('[data-collection-confirm-entry="a2"]')!.dataset.collectionConfirmOutcome).toBe('limit')
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ seen: ['a1', 'cx', 'gone'] }])
  })

  it.each([['a failed read', { status: 503, json: {} }], ['A5 a 200 whose body could not be read', { status: 200, json: null }]])('R3 P1-4 an S9 account whose bit cannot be read again right before (%s): nothing is subscribed (not the old way), the card stays and says so; again → the skip list', async (_why, broken) => {
    let down = false
    routes['GET /market/mine'] = () => (down ? broken : S9_MINE())
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
      { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'limit' }, { addonId: 'cx', result: 'subscribed' }, { addonId: 'own1', result: 'skipped' }, { addonId: 'gone', result: 'unavailable', reason: 'unlisted' },
    ], skipped: 1, skipIgnored: [] } })
    routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
    await mountTab()
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    down = true
    await click(q('[data-collection-confirm-go]'))
    expect(calls('POST')).toEqual([])
    expect(calls('DELETE')).toEqual([])
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-collection-confirm]')).toBeTruthy()
    expect(q('[data-collection-confirm] [data-addon-confirm-note="error"]')!.textContent).toBe('Could not check with the Store whether the skipped add-ons can be left out, so nothing was subscribed. Try again later.')
    expect(q<HTMLButtonElement>('[data-collection-confirm-go]')!.disabled).toBe(false)
    down = false
    await click(q('[data-collection-confirm-go]'))
    expect(calls('POST').map((r) => r.body)).toEqual([{ skip: ['own1', 'gone'] }])
    expect(calls('DELETE')).toEqual([])
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ seen: ['a1', 'cx', 'own1', 'gone'] }])
  })

  it('no capability bit (an older server, or its switch off): no skip list; the skipped ones it subscribed come off one by one; no extra read of the bit', async () => {
    await mountTab() // GET /market/mine answers without the bit
    await click(q('[data-collection-open="c1"]'))
    await click(q('[data-collection-subscribe="c1"]'))
    const before = calls('GET', '/market/mine').length
    await click(q('[data-collection-confirm-go]'))
    expect(calls('GET', '/market/mine').length).toBe(before) // the request set of the old way
    expect(calls('POST').map((r) => r.body)).toEqual([undefined])
    expect(calls('DELETE').map((r) => r.path)).toEqual(['/market/items/own1/subscription'])
    expect(calls('PUT', '/market/collections/c1/seen')).toHaveLength(0)
  })
})

describe('S9: Store › Installed lists the account\'s collections', () => {
  const LIST = (): { status: number; json: { items: Array<Record<string, any>> } } => ({ status: 200, json: { items: [
    { collectionId: 'c1', subscribedAt: '2026-12-11T00:00:00Z', available: true, reason: null, collection: { id: 'c1', name: 'Starter kit', summary: '', owner: 'demo-kai', parentId: 'p-tally', parent: { id: 'p-tally', name: 'Tally', installSlug: 'market-p-tally', packageId: 'tally' } },
      snapshot: ['a1', 'cx', 'own1', 'gone'], seen: ['a1', 'cx', 'own1', 'gone'], items: ['a1', 'a2', 'cx', 'own1', 'gone'], newItems: ['a2'] },
    ...['deleted', 'parent_gone', 'parent_unavailable', 'parent_closed', 'unlisted', 'rejected'].map((reason, i) => ({ collectionId: `g${i}`, subscribedAt: '2026-12-11T00:00:00Z', available: false, reason,
      collection: { id: `g${i}`, name: `Old set ${i}`, summary: '', owner: 'demo-kai', parentId: 'p-tally', parent: null }, snapshot: [], seen: [], items: null, newItems: [] })),
  ] } })
  beforeEach(() => {
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'own1' }], collectionSubscriptions: true } })
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [] } })
    routes['GET /market/subscriptions/collections'] = LIST
    routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
  })
  const mountInstalled = async () => {
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
    // The list is asked only after the grant replay, a real file read when the test uses grantTestBridge: wait for it by the clock
    const deadline = Date.now() + 4000
    while (!q('[data-subscribed-collections]')) {
      if (Date.now() > deadline) throw new Error('mountInstalled: no collections list after 4s')
      await tick()
    }
    await settle()
  }

  it('I8 the displayed list keeps seen-delta while a refresh replaces cached caps', async () => {
    routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { ...LIST().json, caps: ['seen-delta'] } })
    await mountInstalled()
    routes['GET /market/subscriptions/collections'] = LIST
    await listSubscribedCollections('acc-1')
    await click(q('[data-collection-dismiss-new="c1"]'))
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ add: ['a2'] }])
  })

  async function waitForCollectionDone() {
    // Wait for the file-backed grant and its follow-up request, even on a busy worker.
    const deadline = Date.now() + 3000
    while (!q('[data-collection-confirm-done]') && Date.now() < deadline) await tick()
    expect(q('[data-collection-confirm-done]')).toBeTruthy()
  }

  it.each(['dismiss', 'each'])('I6 collection %s', async (mode) => {
    const slug = 'market-00000000-0000-4000-8000-000000000002'
    ;(window as any).tangu.addonDataAccess = grantTestBridge()
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((e) =>
      e.addonId === 'a2' ? { ...e, item: { ...e.item, installSlug: slug } } : e) } })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: { created: true } })
    await mountInstalled()
    if (mode === 'dismiss') await click(q('[data-collection-dismiss-new="c1"]'))
    else {
      await click(q('[data-collection-look-new="c1"]'))
      await click(q('[data-collection-confirm-go]'))
      await waitForCollectionDone()
      expect(calls('PUT', '/market/items/a2/subscription').map((r) => r.body)).toEqual([undefined, { dataAccess: { 'p-tally': true } }])
    }
    await vi.waitFor(() => expect(calls('PUT', '/market/collections/c1/seen')).toHaveLength(1), { timeout: 3000 })
    // Both lists reload after the action. Include their reads in this trace,
    // even if replay must first cross the process boundary to read the file.
    await vi.waitFor(() => {
      expect(calls('GET', '/market/subscriptions')).toHaveLength(2)
      expect(calls('GET', '/market/subscriptions/collections')).toHaveLength(2)
      expect(calls('GET', '/market/collections/c1')).toHaveLength(2)
    })
    legacyTrace('collection-' + mode, cloudFetch.mock.calls.map(([r]) => r))
  })

  it('R15 each sends the initial patch for a #263 detail item without digest', async () => {
    const slug = 'market-00000000-0000-4000-8000-000000000002'
    const bridge = grantTestBridge()
    ;(window as any).tangu.addonDataAccess = bridge
    routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { ...LIST().json, caps: ['grant-patch', 'seen-delta'] } })
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((e) =>
      e.addonId === 'a2' ? { ...e, item: { ...e.item, installSlug: slug }, absorbedBy: [] } : e) } })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: { created: true } })
    await mountInstalled()
    await click(q('[data-collection-look-new="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    await waitForCollectionDone()
    expect(calls('PUT', '/market/items/a2/subscription').map((r) => r.body)).toEqual([undefined,
      { ifSubscribed: true, dataAccessPatch: { 'p-tally': true }, expect: { dataAccess: { 'p-tally': null } } }])
    expect(await bridge.grant(slug, 'tally')).toBe(true)
    // the refresh "Done" starts (grant replay, then both lists) ends here, not in the next test's fixtures
    await vi.waitFor(() => {
      expect(calls('GET', '/market/subscriptions')).toHaveLength(2)
      expect(calls('GET', '/market/subscriptions/collections')).toHaveLength(2)
    })
  })

  it.each(['dismiss', 'each'])('I8 R11 seen-delta %s adds only the handled entry', async (mode) => {
    routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { ...LIST().json, caps: ['seen-delta'] } })
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: { created: true } })
    await mountInstalled()
    if (mode === 'dismiss') await click(q('[data-collection-dismiss-new="c1"]'))
    else {
      await click(q('[data-collection-look-new="c1"]'))
      await click(q('[data-collection-confirm-go]'))
    }
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ add: ['a2'] }])
  })

  it('another device (nothing remembered here): the server\'s list, "N new" from newItems; one that cannot be used says why under its last name', async () => {
    expect(collectionRecords('acc-1')).toEqual([])
    await mountInstalled()
    expect(q('[data-subscribed-collections]')!.dataset.subscribedCollectionsFrom).toBe('account')
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('1')
    expect(q('[data-subscribed-collection="c1"] [data-collection-new-tag]')!.textContent).toBe('1 new')
    expect(q('[data-subscribed-collection="c1"]')!.textContent).toContain('On "Tally"')
    const said = ['deleted', 'parent_gone', 'parent_unavailable', 'parent_closed', 'unlisted', 'rejected'].map((_, i) => [q(`[data-subscribed-collection="g${i}"] .mk-addon-name`)!.textContent, q(`[data-subscribed-collection="g${i}"]`)!.dataset.collectionGone, q(`[data-subscribed-collection="g${i}"] .mk-subs-status`)!.textContent])
    expect(said).toEqual([
      ['Old set 0', 'deleted', 'This collection was deleted.'],
      ['Old set 1', 'parent_gone', 'Its plugin is no longer in the Store.'],
      ['Old set 2', 'parent_unavailable', 'Its plugin is not in the Store now, or can no longer have add-ons.'],
      ['Old set 3', 'parent_closed', 'The plugin\'s author closed add-ons.'],
      ['Old set 4', 'unlisted', 'This collection was taken down.'],
      ['Old set 5', 'rejected', 'This collection was not approved.'],
    ])
    expect(q('[data-subscribed-collection="g0"] [data-collection-look-new]')).toBeNull()
    expect(calls('GET', '/market/collections/g0')).toHaveLength(0) // one that cannot be used is never read
  })

  it('G2 B8 account_changed while marking seen reloads the account without a second write', async () => {
    await mountInstalled()
    routes['PUT /market/collections/c1/seen'] = () => {
      ;(window.tangu as any).authStatus = async () => ({ loggedIn: false })
      return { status: 0, error: 'account_changed' }
    }
    await click(q('[data-collection-dismiss-new="c1"]'))
    expect(calls('PUT')).toEqual([expect.objectContaining({ expectAccountId: 'acc-1' })])
    expect(q('[data-collection-unsubscribe="c1"]')).toBeNull()
  })

  it('"Not now": the whole seen list = everything in it now; then nothing new', async () => {
    await mountInstalled()
    routes['GET /market/subscriptions/collections'] = () => { const l = LIST(); l.json.items[0] = { ...l.json.items[0], seen: l.json.items[0].items!, newItems: [] }; return l }
    await click(q('[data-collection-dismiss-new="c1"]'))
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ seen: ['a1', 'a2', 'cx', 'own1', 'gone'] }])
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('0')
    expect(collectionRecords('acc-1')).toEqual([]) // this device's record is not the truth here
  })

  it('another account is signed in now (the list still shows the last one): "Not now" writes nothing', async () => {
    await mountInstalled()
    ;(window as any).tangu.authStatus = async () => ({ loggedIn: true, accountId: 'acc-2', username: 'someone' })
    await click(q('[data-collection-dismiss-new="c1"]'))
    expect(calls('PUT')).toHaveLength(0)
  })

  it('"Review": the new one entry by entry, then the whole seen list (seen before + the one handled)', async () => {
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 200, json: { subscribed: true } })
    await mountInstalled()
    await click(q('[data-collection-look-new="c1"]'))
    expect(qa('[data-collection-confirm-entry]').map((x) => x.dataset.collectionConfirmEntry)).toEqual(['a2'])
    await click(q('[data-collection-confirm-go]'))
    expect(calls('POST')).toHaveLength(0)
    expect(calls('PUT').map((r) => (r as any).expectAccountId)).toEqual(['acc-1', 'acc-1'])
    expect(calls('PUT').map((r) => [r.path, r.body])).toEqual([['/market/items/a2/subscription', undefined], ['/market/collections/c1/seen', { seen: ['a1', 'a2', 'cx', 'own1', 'gone'] }]])
  })

  it('"Review", and the new one could not be subscribed: it stays out of seen (new again, to try again)', async () => {
    routes['PUT /market/items/a2/subscription'] = () => ({ status: 503, json: { detail: 'Try later' } })
    await mountInstalled()
    await click(q('[data-collection-look-new="c1"]'))
    await click(q('[data-collection-confirm-go]'))
    expect(calls('PUT', '/market/collections/c1/seen').map((r) => r.body)).toEqual([{ seen: ['a1', 'cx', 'own1', 'gone'] }])
  })

  it('unsubscribe: the confirm says its add-ons stay subscribed; one DELETE on the collection, none on its add-ons', async () => {
    routes['DELETE /market/collections/c1/subscription'] = () => ({ status: 200, json: { collectionId: 'c1', subscribed: false, removed: true } })
    await mountInstalled()
    await click(q('[data-collection-unsubscribe="c1"]'))
    expect(q('[data-collection-unsubscribe-confirm="c1"]')!.textContent).toContain('stay subscribed')
    routes['GET /market/subscriptions/collections'] = () => { const l = LIST(); l.json.items.shift(); return l }
    await click([...document.body.querySelectorAll<HTMLButtonElement>('[data-collection-unsubscribe-confirm] .dialog-btn')].find((b) => b.textContent === 'Unsubscribe')!)
    expect(calls('DELETE')[0]).toHaveProperty('expectAccountId', 'acc-1')
    expect(calls('DELETE').map((r) => r.path)).toEqual(['/market/collections/c1/subscription'])
    expect(q('[data-subscribed-collection="c1"]')).toBeNull()
  })

  it('its list cannot be read: says so with a retry (not an empty list)', async () => {
    routes['GET /market/subscriptions/collections'] = () => ({ status: 503, json: { detail: 'down' } })
    await mountInstalled()
    expect(q('[data-subscribed-collections="failed"]')!.textContent).toContain('Could not load the collections.')
  })

  it('no capability bit: this device\'s record, and the server\'s list is never asked', async () => {
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [] } })
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter kit' }, ['a1', 'cx', 'own1', 'gone'])
    await mountInstalled()
    expect(q('[data-subscribed-collections]')!.dataset.subscribedCollectionsFrom).toBe('device')
    expect(q('[data-subscribed-collection="c1"]')!.dataset.collectionNew).toBe('1')
    expect(calls('GET', '/market/subscriptions/collections')).toHaveLength(0)
  })

  it('"Plugin add-ons" off: as before — this device\'s record, and neither the bit nor the server\'s list is asked', async () => {
    setAddonsEnabledForTest(false)
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter kit' }, ['a1', 'cx', 'own1', 'gone'])
    await mountInstalled()
    expect(q('[data-subscribed-collections]')!.dataset.subscribedCollectionsFrom).toBe('device')
    expect(calls('GET', '/market/mine')).toHaveLength(0)
    expect(calls('GET', '/market/subscriptions/collections')).toHaveLength(0)
  })
})

it('I8 one-click removes only locally unreadable entries the POST confirms as skipped', async () => {
  const { seenRemovals, setCollectionSeen } = await import('../services/marketCollections')
  const remove = seenRemovals({ items: [
    { addonId: 'a', result: 'skipped', reason: null }, { addonId: 'b', result: 'limit', reason: null },
    { addonId: 'c', result: 'skipped', reason: null }, { addonId: 'd', result: 'skipped', reason: null }, { addonId: 'e', result: 'skipped', reason: null },
  ] }, [
    { addonId: 'a', outcome: 'skipped', skip: 'baseUnreadable' },
    { addonId: 'b', outcome: 'skipped', skip: 'baseUnreadable' },
    { addonId: 'c', outcome: 'skipped', skip: null }, { addonId: 'e', outcome: 'skipped', skip: 'contentUnknown' },
  ])
  routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
  await setCollectionSeen('c1', remove, 'acc-1', 'remove')
  expect(calls('PUT').map((r) => r.body)).toEqual([{ remove: ['a', 'e'] }])
  expect(calls('GET')).toEqual([])
})

it('I6 one-click, grant, limit and seen without an extra GET', async () => {
  const slug = 'market-00000000-0000-4000-8000-000000000001'
  ;(window as any).tangu.addonDataAccess = grantTestBridge()
  routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'own1' }], collectionSubscriptions: true } })
  routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: DETAIL.items.map((e) =>
    e.addonId === 'a1' ? { ...e, item: { ...e.item, installSlug: slug } } : e) } })
  routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
    { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'limit' }, { addonId: 'cx', result: 'subscribed' },
    { addonId: 'own1', result: 'skipped' }, { addonId: 'gone', result: 'unavailable' },
  ], skipped: 1 } })
  routes['PUT /market/items/a1/subscription'] = () => ({ status: 200, json: {} })
  routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
  await mountTab()
  await click(q('[data-collection-open="c1"]'))
  await click(q('[data-collection-subscribe="c1"]'))
  await click(q('[data-addon-data-row="tally"] input'))
  await click(q('[data-collection-confirm-go]'))
  expect(calls('PUT').map((r) => r.path)).toEqual(['/market/items/a1/subscription', '/market/collections/c1/seen'])
  legacyTrace('collection', cloudFetch.mock.calls.map(([r]) => r))
})

it('I8 R11 one-click with loaded caps patches a new grant and removes only the temporarily unreadable skip', async () => {
  const slug = 'market-00000000-0000-4000-8000-000000000001'
  const aux = { addonId: 'ax', note: null, available: true, reason: null, item: addon('ax', { addon: { kind: 'feature', parents: [{ id: 'p-aux', name: 'Aux', packageId: 'aux', minVersion: null }] } }) }
  ;(window as any).tangu.addonDataAccess = grantTestBridge()
  ;(window as any).tangu.marketDetail = vi.fn(async () => { throw new Error('timeout') })
  routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'own1' }], collectionSubscriptions: true } })
  routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { items: [], caps: ['grant-patch', 'seen-delta'] } })
  routes['GET /market/collections/c1'] = () => ({ status: 200, json: { ...DETAIL, items: [...DETAIL.items.map((e) =>
    e.addonId === 'a1' ? { ...e, item: { ...e.item, installSlug: slug } } : e), aux] } })
  routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [
    { addonId: 'a1', result: 'subscribed' }, { addonId: 'a2', result: 'limit' }, { addonId: 'cx', result: 'subscribed' },
    { addonId: 'own1', result: 'skipped' }, { addonId: 'gone', result: 'unavailable' }, { addonId: 'ax', result: 'skipped' },
  ], skipped: 2 } })
  routes['PUT /market/items/a1/subscription'] = () => ({ status: 200, json: {} })
  routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
  await listSubscribedCollections('acc-1')
  await mountTab()
  await click(q('[data-collection-open="c1"]'))
  await click(q('[data-collection-subscribe="c1"]'))
  await click(q('[data-collection-confirm-go]'))
  expect.soft(calls('GET', '/market/subscriptions/collections')).toHaveLength(2)
  expect.soft(cloudFetch.mock.calls.at(-2)?.[0].path).toBe('/market/subscriptions/collections')
  expect(calls('PUT').map((r) => r.body)).toEqual([
    { ifSubscribed: true, dataAccessPatch: { 'p-tally': true }, expect: { dataAccess: { 'p-tally': null } } },
    { remove: ['ax'] },
  ])
})
