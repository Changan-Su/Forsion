// @vitest-environment happy-dom
import { grantTestBridge, legacyTrace } from '../services/grantTestBridge'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./pluginUninstall', () => ({ uninstallForsionPlugin: vi.fn(async () => true) }))
vi.mock('./PanelNotice', async (orig) => { const m = await orig<typeof import('./PanelNotice')>(); return { ...m, panelToast: vi.fn(m.panelToast) } })
// The Store window has read its plugins (in the app: FloatingRoot → ensureAmadeusReady).
vi.mock('../amadeus/plugins/pluginStore', async (orig) => ({ ...(await orig<typeof import('../amadeus/plugins/pluginStore')>()), externalPluginsLoaded: () => true }))

import { AddonSubscribe, MarketAddons, MarketSubscriptions, type AddonStore } from './MarketAddons'
import { uninstallForsionPlugin } from './pluginUninstall'
import { panelToast } from './PanelNotice'
import { LocaleProvider } from '../i18n'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { resetMarketAddonsSupport } from '../services/marketAddons'
import { deviceRecord, markInstalledHere, resetSubscriptionsForTest } from '../services/marketSubscriptions'
import { addonDataChoice, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'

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
let installedSlugs: Set<string>
let store: AddonStore & { install: ReturnType<typeof vi.fn>; openSettings: ReturnType<typeof vi.fn> }
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
// Grant reads and writes are real file I/O on libuv's pool, which does not move with event-loop ticks: wait for
// a condition by the clock, never by a tick count (GRANT_IO_DELAY_MS=300 makes a tick-count wait fail every time).
// A case runs several grant writes in a row: room past vitest's 5s default (a timed-out case keeps running into the next one).
vi.setConfig({ testTimeout: 30_000 })
const slowDisk = { interval: 10, timeout: 8000 }
const until = async (done: () => boolean, what: string, ms = slowDisk.timeout) => {
  const deadline = Date.now() + ms
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`${what} after ${ms}ms`)
    await tick()
  }
}
// A confirm keeps its spinner until its whole run has landed (grant file write, then the PUTs after it).
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick()
  await until(() => !document.querySelector('[data-addon-confirm-go] .mk-spin, [data-collection-confirm-go] .mk-spin'), 'settle: the confirm is still working')
}
const q = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel)
const dialog = () => q('[data-addon-confirm]')
async function click(el: Element | null) { expect(el, 'element').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
// a list row is there only once the list answer has rendered (the GET seen first can be the grant replay's own)
async function clickWhen(sel: string) { await until(() => !!q(sel), `no ${sel}`); await click(q(sel)) }

const plugin = (id: string, version: string, packageId?: string) => ({ id, name: packageId ?? id, version, packageId, setup: () => {} }) as AmadeusPlugin
const tally = plugin('market-p-tally', '1.2.0', 'tally')
const baseAddon = (id: string, extra: Record<string, unknown> = {}, parent: Record<string, unknown> = {}) => ({
  id, name: `Add-on ${id}`, type: 'amadeus-plugin', installSlug: `market-${id}`, summary: 's', author: 'demo-kai', latestVersion: '1.0.0', minAppVersion: '2.0.0',
  addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0', ...parent }] },
  subscribers: 3, subscribed: false, absorbedBy: [], ...extra,
})
const addon = baseAddon
const tallyCard = { id: 'p-tally', name: 'Tally', type: 'amadeus-plugin', installSlug: 'market-p-tally', latestVersion: '1.2.0', minAppVersion: '2.0.0' }

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  localStorage.setItem('tangu_locale', 'en')
  resetMarketAddonsSupport(); resetSubscriptionsForTest()
  setAddonsEnabledForTest(true)
  cloudFetch.mockClear(); vi.mocked(uninstallForsionPlugin).mockClear()
  installedSlugs = new Set()
  routes = {
    'GET /features': () => ({ status: 200, json: { market_addons: true } }),
    'GET /market/mine': () => ({ status: 200, json: { items: [{ id: 'own1' }] } }),
    'PUT /market/items/a1/subscription': () => ({ status: 200, json: { itemId: 'a1', subscribed: true, created: true } }),
    'DELETE /market/items/a1/subscription': () => ({ status: 200, json: { itemId: 'a1', subscribed: false } }),
  }
  ;(window as any).tangu = {
    cloudFetch, marketInstall: vi.fn(), marketList: vi.fn(), marketDetail: vi.fn(async (id: string) => (id === 'p-tally' ? tallyCard : null)),
    appVersion: async () => '2.15.0',
    authStatus: async () => ({ loggedIn: true, accountId: 'acc-1', username: 'demo-lin' }),
    onAuthChanged: () => () => {},
  }
  usePluginStore.setState({ plugins: [tally] })
  store = {
    install: vi.fn(async (c: { id: string; installSlug: string }) => {
      installedSlugs.add(c.installSlug)
      if (c.id === 'p-tally') usePluginStore.setState({ plugins: [tally] })
      return { ok: true }
    }),
    installed: (slug) => (installedSlugs.has(slug) ? { slug, version: '1.0.0' } : undefined),
    refresh: vi.fn(),
    openSettings: vi.fn(),
  }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  delete (window as any).tangu; setAddonsEnabledForTest(undefined); usePluginStore.setState({ plugins: [] })
})

// The Installed list is asked only after the grant replay, a real file read with grantTestBridge: wait for its request by the clock
// (the server switch off: only the switch is asked, the list never is)
async function renderList(asks: '/market/subscriptions' | '/features' = '/market/subscriptions') {
  const asked = () => cloudFetch.mock.calls.filter((c) => (c[0].method || 'GET') === 'GET' && c[0].path.split('?')[0] === asks).length
  const before = asked()
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
  await until(() => asked() > before, `renderList: ${asks} was not asked for`)
  await settle()
}

async function mountOne(card: Record<string, unknown>, extra: Partial<React.ComponentProps<typeof AddonSubscribe>> = {}) {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(AddonSubscribe, { card: card as any, store, ...extra }))) })
  await settle()
}

describe('the subscribe button', () => {
  it('rows of the Add-ons tab carry Subscribe / Subscribed / "You made this"; phones and signed-out get none', async () => {
    routes['GET /market/items/p1/addons'] = () => ({ status: 200, json: { closed: false, counts: { all: 3, feature: 3 }, items: [addon('a1'), addon('a2', { subscribed: true }), addon('own1')], total: 3, page: 1, pageSize: 20 } })
    const authStatus = vi.fn(async () => ({ loggedIn: true, accountId: 'acc-1', username: 'demo-lin' }))
    ;(window as any).tangu.authStatus = authStatus
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p1' }, store }))) })
    await settle()
    expect(authStatus).toHaveBeenCalledTimes(1) // one account read for all the rows (each read checks the token with the server)
    expect(cloudFetch.mock.calls.filter((c) => c[0].path === '/market/mine')).toHaveLength(1)
    expect(q('[data-market-addon="a1"] [data-addon-subscribe]')!.dataset.addonSubscribe).toBe('off')
    expect(q('[data-market-addon="a1"] [data-addon-subscribe]')!.textContent).toBe('Subscribe')
    expect(q('[data-market-addon="a2"] [data-addon-subscribe]')!.dataset.addonSubscribe).toBe('on')
    expect(q('[data-market-addon="own1"] [data-addon-subscribe]')).toBeNull()
    expect(q('[data-market-addon="own1"] [data-addon-own]')!.textContent).toBe('You made this')
    await act(async () => root.unmount()); root = createRoot(host)
    ;(window as any).tangu.mobile = true
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketAddons, { item: { id: 'p1' }, store }))) })
    await settle()
    expect(q('[data-addon-subscribe]')).toBeNull()
    expect(q('[data-addons-desktop-only]')).toBeTruthy()
    await act(async () => root.unmount()); root = createRoot(host)
    ;(window as any).tangu.mobile = false
    ;(window as any).tangu.authStatus = async () => ({ loggedIn: false })
    await mountOne(addon('a1'))
    expect(q('[data-addon-subscribe]')).toBeNull()
  })

  it('subscribe: the confirm card says what, on what, reviewed, requirements; then records on the account and installs through the Store', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    const d = dialog()!
    expect(d.textContent).toContain('Subscribe to "Add-on a1"')
    expect(q('[data-addon-confirm-row="item"]')!.textContent).toContain('Store · Reviewed')
    expect(q('[data-addon-confirm-base="ready"]')!.textContent).toContain('Sits on "tally"') // the local plugin's display name
    expect(q('[data-addon-confirm-base="ready"]')!.textContent).toContain('Needs 1.0.0 or later · Here: v1.2.0')
    expect(q('[data-addon-confirm-row="app"]')!.dataset.addonConfirmCompat).toBe('compatible')
    expect(q('[data-addon-confirm-note]')).toBeNull()
    // 安装卡说明插件权限:带代码的拓展,这一行在勾选列表下面
    const note = q('[data-market-permission-note="a1"]')!
    expect(note.textContent).toContain('This plugin runs with your full permissions')
    expect(q('.mk-addon-confirm .un-list')!.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await click(q('[data-addon-confirm-go="subscribe"]'))
    const put = cloudFetch.mock.calls.find((c) => c[0].method === 'PUT')![0]
    expect(put).toEqual({ expectAccountId: 'acc-1', path: '/market/items/a1/subscription', method: 'PUT' })
    expect(store.install).toHaveBeenCalledTimes(1)
    expect(store.install.mock.calls[0][0]).toMatchObject({ id: 'a1' })
    expect(dialog()).toBeNull()
    expect(q('[data-addon-subscribe]')!.dataset.addonSubscribe).toBe('on')
    expect(deviceRecord('acc-1').seen).toEqual(['a1'])
  })

  it('separates store review from approval for internal changes', async () => {
    await mountOne(addon('a1', { capabilities: ['internals', 'internals-raw'], reviewed: true }))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-market-addon-deep]')?.textContent).toContain('cannot verify store reviews for internal changes')
  })

  it('商店审核标:reviewed:false 的拓展在订阅卡上标未审核', async () => {
    await mountOne(addon('a1', { reviewed: false }))
    await click(q('[data-addon-subscribe="off"]'))
    const row = q('[data-addon-confirm-row="item"]')!
    expect(row.textContent).toContain('Store · Unreviewed')
    expect(row.querySelector('[data-market-review]')!.getAttribute('data-market-review')).toBe('unreviewed')
  })

  it('original plugin missing: "Install Tally, then subscribe" installs it from the Store first (each of an adapter\'s)', async () => {
    usePluginStore.setState({ plugins: [] })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-base="missing"]')).toBeTruthy()
    expect(q('[data-addon-confirm-go]')!.textContent).toBe('Install "Tally", then subscribe')
    await click(q('[data-addon-confirm-go="with-bases"]'))
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual(['p-tally', 'a1'])
    expect(store.install.mock.calls.map((c) => c.at(2))).toEqual(['base', 'addon'])
    const hosts = store.install.mock.calls.map((call) => call.at(1))
    expect(hosts[0]).toBeInstanceOf(HTMLElement)
    expect(hosts[1]).toBe(hosts[0])
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(1)
  })

  it('base install fails: nothing is subscribed', async () => {
    usePluginStore.setState({ plugins: [] })
    store.install.mockImplementation(async () => ({ ok: false }))
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go]'))
    expect(store.install.mock.calls[0].at(1)).toBe(dialog()!.querySelector('.mk-addon-review'))
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(0)
    expect(dialog()).toBeTruthy()
  })

  it('a missing original whose Store version is too low, or one of an adapter\'s that cannot be installed: nothing installed, nothing subscribed', async () => {
    usePluginStore.setState({ plugins: [] })
    await mountOne(addon('a1', {}, { minVersion: '9.0.0' }))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go="with-bases"]'))
    expect(store.install).not.toHaveBeenCalled()
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(0)
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toBe('The Store has "Tally" 1.2.0; this add-on needs 9.0.0 or later, so nothing was installed or subscribed.')
    // an adapter: the first original fits, the second needs a newer Forsion → the first is not installed either
    await act(async () => root.unmount()); root = createRoot(host)
    ;(window as any).tangu.marketDetail = vi.fn(async (id: string) => (id === 'p-tally' ? tallyCard : id === 'p-other' ? { ...tallyCard, id: 'p-other', name: 'Other', installSlug: 'market-p-other', minAppVersion: '99.0.0' } : null))
    const adapter = addon('a1')
    adapter.addon.parents.push({ id: 'p-other', name: 'Other', packageId: 'other', minVersion: '1.0.0' })
    await mountOne(adapter)
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go="with-bases"]'))
    expect(store.install).not.toHaveBeenCalled()
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(0)
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('"Other" cannot be installed here')
  })

  it('cannot subscribe: original plugin too old, a placeholder, Forsion too old, wrong system; the server\'s refusal is shown as said', async () => {
    const blocked = async (card: Record<string, unknown>, text: string) => {
      await act(async () => root.unmount()); root = createRoot(host)
      await mountOne(card)
      await click(q('[data-addon-subscribe="off"]'))
      expect(q('[data-addon-confirm-go]')!.hasAttribute('disabled')).toBe(true)
      expect([...document.body.querySelectorAll('[data-addon-confirm-note="blocked"]')].map((x) => x.textContent).join(' | ')).toContain(text)
    }
    await blocked(addon('a1', {}, { minVersion: '2.0.0' }), '"tally" here is v1.2.0 and this add-on needs 2.0.0 or later')
    await blocked(addon('a1', {}, { placeholder: true }), 'has no package in the Store yet')
    await blocked(addon('a1', { minAppVersion: '99.0.0' }), 'This add-on needs Forsion 99.0.0+; this app is 2.15.0.')
    await blocked(addon('a1', { platforms: ['android'] }), 'does not support this system')
    await act(async () => root.unmount()); root = createRoot(host)
    routes['PUT /market/items/a1/subscription'] = () => ({ status: 400, json: { error: 'market_subscription_parent_closed', detail: '关了', detailEn: 'The original author closed add-ons.' } })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go]'))
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toBe('The original author closed add-ons.')
    expect(store.install).not.toHaveBeenCalled()
  })

  it('"Plugin add-ons" off: can look, cannot subscribe, a link opens that setting (never flips it)', async () => {
    setAddonsEnabledForTest(false)
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-note="switch-off"]')!.textContent).toContain('Turn on plugin add-ons in Settings first.')
    expect(q('[data-addon-confirm-go]')!.hasAttribute('disabled')).toBe(true)
    await click(q('[data-addon-open-setting]'))
    expect(store.openSettings).toHaveBeenCalledWith('amadeus-plugins/pl-forsion')
    expect(dialog()).toBeNull()
  })

  it('an add-on\'s own page (anonymous detail, no `subscribed`) asks the signed-in detail once', async () => {
    routes['GET /market/items/a1'] = () => ({ status: 200, json: { id: 'a1', subscribed: true } })
    await mountOne(addon('a1', { subscribed: undefined }))
    expect(q('[data-addon-subscribe]')!.dataset.addonSubscribe).toBe('on')
    expect(cloudFetch.mock.calls.filter((c) => c[0].path === '/market/items/a1')).toHaveLength(1)
  })

  it('absorbed: says the original has it built in, still subscribable', async () => {
    await mountOne(addon('a1', { absorbedBy: [{ parentId: 'p-tally', version: '1.5.0', match: 'same' }] }))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-note="absorbed"]')!.textContent).toBe('The original plugin has this built in from 1.5.0.')
    expect(q('[data-addon-confirm-go]')!.hasAttribute('disabled')).toBe(false)
  })

  it('unsubscribe: one confirm, off the account, this device\'s copy through the normal uninstall (settings kept)', async () => {
    usePluginStore.setState({ plugins: [tally, { ...plugin('market-a1', '1.0.0', 'tally-extra'), dir: 'market-a1' } as AmadeusPlugin] })
    installedSlugs.add('market-a1')
    markInstalledHere('acc-1', 'a1')
    // B P1: the mark that stops a replay already reading this cell is written before the DELETE leaves
    let markAtDelete: string | null = null
    routes['DELETE /market/items/a1/subscription'] = () => { markAtDelete = localStorage.getItem('forsion.addonDataAccessCellGen.v1'); return { status: 200, json: { itemId: 'a1', subscribed: false } } }
    await mountOne(addon('a1', { subscribed: true }))
    await click(q('[data-addon-subscribe="on"]'))
    const d = q('[data-uninstall-dialog]')!
    expect(d.textContent).toContain('Unsubscribe from "Add-on a1"?')
    expect(d.textContent).toContain('The original plugin')
    await click([...d.querySelectorAll('button')].find((b) => b.textContent === 'Unsubscribe')!)
    expect(cloudFetch.mock.calls.find((c) => c[0].method === 'DELETE')![0].path).toBe('/market/items/a1/subscription')
    expect(vi.mocked(uninstallForsionPlugin)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(uninstallForsionPlugin).mock.calls[0][2]).toEqual({ keepSettings: true, moveVault: false })
    expect(q('[data-addon-subscribe]')!.dataset.addonSubscribe).toBe('off')
    expect(deviceRecord('acc-1').seen).toEqual([])
    expect(JSON.parse(markAtDelete ?? '{}')).toHaveProperty('a1')
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toEqual([])
  })
})

describe('Store › Installed: subscribed add-ons', () => {
  const subs = () => [
    { itemId: 'here', available: true, reason: null, item: addon('here'), install: { id: 'here', installSlug: 'market-here', type: 'amadeus-plugin', version: '1.0.0' }, absorbedBy: [] },
    { itemId: 'gone', available: false, reason: 'unlisted', item: { ...addon('gone'), addon: undefined }, install: null },
    { itemId: 'removed', available: true, reason: null, item: addon('removed'), install: { id: 'removed', installSlug: 'market-removed', type: 'amadeus-plugin', version: '1.0.0' } },
    { itemId: 'failed', available: true, reason: null, item: addon('failed'), install: { id: 'failed', installSlug: 'market-failed', type: 'amadeus-plugin', version: '1.0.0' } },
    { itemId: 'wait', available: true, reason: null, item: addon('wait', {}, { packageId: 'nope', name: 'Nope' }), install: { id: 'wait', installSlug: 'market-wait', type: 'amadeus-plugin', version: '1.0.0' } },
    { itemId: 'closed', available: false, reason: 'parent_closed', item: addon('closed'), install: null },
    { itemId: 'del', available: false, reason: 'deleted', item: null, install: null },
  ]
  const mountList = renderList
  const status = (id: string) => q(`[data-subscription="${id}"] .mk-subs-status`)!.textContent

  it('lists each with how it stands here; delisted keeps the local copy; failures show their reason; install and unsubscribe', async () => {
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: subs() } })
    routes['PUT /market/items/removed/subscription'] = () => ({ status: 200, json: { itemId: 'removed', subscribed: true } })
    routes['DELETE /market/items/gone/subscription'] = () => ({ status: 200, json: { itemId: 'gone', subscribed: false } })
    installedSlugs.add('market-here'); installedSlugs.add('market-gone'); installedSlugs.add('market-del')
    usePluginStore.setState({ plugins: [tally, { ...plugin('market-del', '1.0.0', 'tally-old'), name: 'Tally old', dir: 'market-del' } as AmadeusPlugin] })
    markInstalledHere('acc-1', 'removed')
    localStorage.setItem('forsion.addonSubscriptions.v1', JSON.stringify({ 'acc-1': { ...deviceRecord('acc-1'), failed: { failed: { n: 2, reason: 'install: plugin id taken', at: 1 } } } }))
    await mountList()
    expect(q('[data-market-subscriptions]')!.textContent).toContain('Subscribed add-ons')
    expect(status('here')).toBe('Installed here')
    expect(status('gone')).toBe('Delisted; the copy here keeps working')
    expect(status('removed')).toBe('You removed it on this device')
    expect(status('failed')).toBe('Could not install: install: plugin id taken')
    expect(status('wait')).toBe('Installs on the next start once "Nope" is installed')
    expect(status('closed')).toBe('The original plugin\'s author closed add-ons')
    // deleted from the Store (item: null): named after the copy here, which keeps working; can still be unsubscribed
    expect(q('[data-subscription="del"] .mk-addon-name')!.textContent).toBe('Tally old')
    expect(status('del')).toBe('Delisted; the copy here keeps working')
    expect(q('[data-subscription-unsubscribe="del"]')).toBeTruthy()
    expect(q('[data-subscription-install="gone"]')).toBeNull()
    expect(q('[data-subscription-install="here"]')).toBeNull()
    expect(q('[data-subscription-install="failed"]')!.textContent).toBe('Retry')
    await click(q('[data-subscription-install="removed"]'))
    expect(dialog()!.textContent).toContain('Install "Add-on removed" on this device')
    await click(q('[data-addon-confirm-go="install"]'))
    expect(store.install.mock.calls.map((c) => c[0].id)).toEqual(['removed'])
    expect(cloudFetch.mock.calls.some((c) => c[0].method === 'PUT')).toBe(false) // "Install here" does not subscribe again
    await click(q('[data-subscription-unsubscribe="gone"]'))
    await click([...q('[data-uninstall-dialog]')!.querySelectorAll('button')].find((b) => b.textContent === 'Unsubscribe')!)
    expect(cloudFetch.mock.calls.some((c) => c[0].method === 'DELETE' && c[0].path === '/market/items/gone/subscription')).toBe(true)
  })

  it('G3 C4 Installed unsubscribes with the original DELETE and no account lookup when off', async () => {
    setAddonsEnabledForTest(false)
    installedSlugs.add('market-here')
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: subs() } })
    routes['DELETE /market/items/here/subscription'] = () => ({ status: 200, json: { subscribed: false } })
    await mountList()
    await click(q('[data-subscription-unsubscribe="here"]'))
    const authStatus = vi.fn().mockRejectedValue(Error('offline'))
    ;(window as any).tangu.authStatus = authStatus
    await click([...q('[data-uninstall-dialog]')!.querySelectorAll('button')].find((b) => b.textContent === 'Unsubscribe')!)
    expect.soft(authStatus).not.toHaveBeenCalled()
    expect(cloudFetch.mock.calls.filter(([req]) => req.method === 'DELETE')).toEqual([
      [{ path: '/market/items/here/subscription', method: 'DELETE' }],
    ])
  })

  it('"Plugin add-ons" off: a note with the setting link, no installing', async () => {
    setAddonsEnabledForTest(false)
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: subs() } })
    await mountList()
    expect(q('[data-subscriptions-switch-off]')).toBeTruthy()
    expect(q('[data-subscription-install]')).toBeNull()
    expect(q('[data-subscription-unsubscribe="here"]')).toBeTruthy()
    // unsubscribing in this state writes nothing for the data choices (no mark, no IPC)
    routes['DELETE /market/items/here/subscription'] = () => ({ status: 200, json: { itemId: 'here', subscribed: false } })
    await click(q('[data-subscription-unsubscribe="here"]'))
    await click([...q('[data-uninstall-dialog]')!.querySelectorAll('button')].find((b) => b.textContent === 'Unsubscribe')!)
    expect(cloudFetch.mock.calls.some((c) => c[0].method === 'DELETE' && c[0].path === '/market/items/here/subscription')).toBe(true)
    expect(localStorage.getItem('forsion.addonDataAccessCellGen.v1')).toBeNull()
  })

  it('nothing subscribed, signed out, or the server switch off: nothing at all (the Installed tab stays as it was)', async () => {
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [] } })
    await mountList()
    expect(host.innerHTML).toBe('')
    await act(async () => root.unmount()); root = createRoot(host)
    resetMarketAddonsSupport()
    routes['GET /features'] = () => ({ status: 200, json: { market_addons: false } })
    await mountList('/features')
    expect(host.innerHTML).toBe('')
    expect(cloudFetch.mock.calls.filter((c) => c[0].path === '/market/subscriptions')).toHaveLength(1) // only the first mount asked
  })
})

const dataBridge = grantTestBridge

describe('C3: reading the original plugin\'s saved data', () => {
  // a Store add-on's folder is market-<uuid> (the choice is only kept for those)
  const SLUG = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  const addon = (id: string, extra: Record<string, unknown> = {}, parent: Record<string, unknown> = {}) => baseAddon(id, { installSlug: id === 'a1' ? SLUG : `market-${id}`, ...extra }, parent)
  let bridge: ReturnType<typeof dataBridge>
  const aux = plugin('market-p-aux', '1.0.0', 'aux')
  const adapter = () => { const a = addon('a1'); a.addon.parents.push({ id: 'p-aux', name: 'Aux', packageId: 'aux', minVersion: '1.0.0' }); return a }
  const puts = () => cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method === 'PUT')
  beforeEach(() => { resetAddonDataChoicesForTest(); bridge = dataBridge(); (window as any).tangu.addonDataAccess = bridge })
  afterEach(() => { resetAddonDataChoicesForTest() })

  it('a late card cannot replace a denial committed while auth was pending', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    let resume!: () => void
    const waiting = new Promise<void>(resolve => { resume = resolve })
    const auth = vi.fn(async () => { await waiting; return { loggedIn: true, accountId: 'acc-1' } })
    ;(window as any).tangu.authStatus = auth
    await act(async () => { q('[data-addon-confirm-go="subscribe"]')!.click() })
    await vi.waitFor(() => expect(auth).toHaveBeenCalled(), slowDisk)
    await act(async () => {
      await bridge.confirm('acc-1', SLUG, { tally: { want: false, parentId: 'p', itemId: 'a1', snap: null, legacy: { wasUnknown: true, was: null } } })
      resume()
    })
    await settle()
    expect(bridge.choices[SLUG].tally).toBe(false)
    expect(puts()).toHaveLength(0)
  })

  it('one row per original, ticked by default; unticked → this device keeps "no" and the account gets "no"', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    const row = q('[data-addon-data-row="tally"]')!
    expect(row.dataset.addonDataOn).toBe('on')
    expect(row.textContent).toContain('Read the data "tally" saves (read-only)')
    const box = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(box.checked).toBe(true)
    await click(box)
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('off')
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).toHaveBeenCalledWith('acc-1', SLUG, { tally: expect.objectContaining({ want: false }) }, false, 0)
    expect(bridge.choices[SLUG]).toEqual({ tally: false })
    expect(addonDataChoice(SLUG, 'tally')).toBe(false)
    expect(puts()).toEqual([{ expectAccountId: 'acc-1', path: '/market/items/a1/subscription', method: 'PUT', body: { dataAccess: { 'p-tally': false } } }])
    // kept here before the add-on is installed (its first read already sees the choice)
    expect(bridge.confirm.mock.invocationCallOrder[0]).toBeLessThan(store.install.mock.invocationCallOrder[0])
  })

  it('an adapter: a row for each of its two originals, each kept on its own; both go to the account', async () => {
    usePluginStore.setState({ plugins: [tally, aux] })
    await mountOne(adapter())
    await click(q('[data-addon-subscribe="off"]'))
    expect([...document.querySelectorAll<HTMLElement>('[data-addon-data-row]')].map((r) => [r.dataset.addonDataRow, r.dataset.addonDataOn])).toEqual([['tally', 'on'], ['aux', 'on']])
    await click(q('[data-addon-data-row="aux"] input[type="checkbox"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.choices[SLUG]).toEqual({ tally: true, aux: false })
    expect(puts()[0].body).toEqual({ dataAccess: { 'p-tally': true, 'p-aux': false } })
  })

  it('a sealed original has no box and is never sent as "yes"', async () => {
    usePluginStore.setState({ plugins: [tally, plugin('market-p-admin', '1.0.0', 'server-admin')] })
    const a = addon('a1'); a.addon.parents.push({ id: 'p-admin', name: 'Admin', packageId: 'server-admin', minVersion: '1.0.0' })
    await mountOne(a)
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-data-row="server-admin"]')!.dataset.addonDataOn).toBe('off')
    expect(q('[data-addon-data-row="server-admin"] input')).toBeNull()
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.choices[SLUG]).toEqual({ tally: true, 'server-admin': false })
    expect(puts()[0].body).toEqual({ dataAccess: { 'p-tally': true, 'p-admin': false } })
  })

  it('the card starts from what this device already has', async () => {
    bridge = dataBridge({ [SLUG]: { tally: false } }); (window as any).tangu.addonDataAccess = bridge
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    // the row follows this device's choices as they load (a file read): wait for them by the clock
    await until(() => q('[data-addon-data-row="tally"]')?.dataset.addonDataOn === 'off', 'the row never showed this device\'s "no"')
  })

  it('"Plugin add-ons" off: no data row and this device\'s choices are never read (no IPC)', async () => {
    setAddonsEnabledForTest(false)
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(dialog()).toBeTruthy()
    expect(q('[data-addon-data-row]')).toBeNull()
    expect(bridge.get).not.toHaveBeenCalled()
    expect(bridge.confirm).not.toHaveBeenCalled()
  })

  it('a content add-on: no data row, the subscription goes without a choice', async () => {
    routes['PUT /market/items/cx/subscription'] = () => ({ status: 200, json: { itemId: 'cx', subscribed: true, created: true } })
    ;(window as any).tangu.marketContentState = vi.fn(async () => ({ vault: { name: 'Notes', root: '/v', configured: '/v' }, ledger: true, items: { cx: { records: [], folder: 'absent', dismissed: null } } }))
    ;(window as any).tangu.marketContentInstall = vi.fn(async (_id: string, o: { folder: string }) => ({ ok: true, folder: o.folder, files: 1, bytes: 10, version: '1.0.0', sizes: [] }))
    await mountOne(addon('cx', { addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] }, content: { files: 1, bytes: 10 } }))
    await click(q('[data-addon-subscribe="off"]'))
    expect(dialog()).toBeTruthy()
    expect(q('[data-addon-data-row]')).toBeNull()
    await click(q('[data-addon-confirm-go]'))
    expect(bridge.confirm).not.toHaveBeenCalled()
    expect(puts()).toEqual([{ expectAccountId: 'acc-1', path: '/market/items/cx/subscription', method: 'PUT' }])
  })

  it('the Store\'s originals changed since the card was read (the server refuses the choice): subscribed as before, the choice kept here', async () => {
    routes['PUT /market/items/a1/subscription'] = (req) => (req.body ? { status: 400, json: { error: 'market_subscription_choice_invalid', detail: 'x' } } : { status: 200, json: { itemId: 'a1', subscribed: true, created: true } })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(puts().map((r) => r.body)).toEqual([{ dataAccess: { 'p-tally': true } }, undefined])
    expect(store.install).toHaveBeenCalledTimes(1)
    expect(bridge.choices[SLUG]).toEqual({ tally: true })
    expect(dialog()).toBeNull()
  })

  it('I1 a failed commit reports an error and never sends a grant', async () => {
    bridge.confirm.mockImplementation(async () => { throw new Error('the add-on data choices file could not be read') })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('Could not save read access')
    expect(puts()).toEqual([])
  })

  it('R2 P0-4 unticked over a "yes" this device keeps, and the "no" can\'t be saved: nothing subscribed or installed, the card says so', async () => {
    bridge = dataBridge({ [SLUG]: { tally: true } }); (window as any).tangu.addonDataAccess = bridge
    bridge.confirm.mockImplementation(async () => { throw new Error('EACCES: permission denied, rename') })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on')
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).toHaveBeenCalledWith('acc-1', SLUG, { tally: expect.objectContaining({ want: false }) }, false, 0)
    expect(puts()).toEqual([])
    expect(store.install).not.toHaveBeenCalled()
    expect(dialog()).toBeTruthy()
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('Could not save read access')
    expect(q('[data-addon-subscribe="on"]')).toBeNull()
  })

  it('R2 P0-4 a "no" over nothing kept here that can\'t be saved: no subscription without a commit', async () => {
    bridge.confirm.mockImplementation(async () => { throw new Error('EACCES: permission denied, rename') })
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(puts()).toEqual([])
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('Could not save read access')
  })

  it('R2 P0-4 Install here: unticked over a "yes" kept here, the "no" can\'t be saved: not installed; the account also stays unchanged', async () => {
    bridge = dataBridge({ [SLUG]: { tally: true } }); (window as any).tangu.addonDataAccess = bridge
    bridge.confirm.mockImplementation(async () => { throw new Error('EACCES: permission denied, rename') })
    let cell: Record<string, boolean> = { 'p-tally': true }
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, reason: null, item: addon('a1'), install: { id: 'a1', installSlug: SLUG, type: 'amadeus-plugin', version: '1.0.0' }, dataAccess: cell }] } })
    routes['PUT /market/items/a1/subscription'] = (req) => { cell = (req.body as { dataAccess: Record<string, boolean> }).dataAccess; return { status: 200, json: {} } }
    await renderList()
    await clickWhen('[data-subscription-install="a1"]')
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on')
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-addon-confirm-go="install"]'))
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('Could not save read access')
    expect(cell).toEqual({ 'p-tally': true })
    expect(puts()).toEqual([])
  })

  it('R2 P1-3 this device\'s choices can\'t be read and the account has no answer: "Your call" (unticked); untouched → nothing kept here, nothing sent', async () => {
    bridge.get.mockImplementation(async () => ({ ok: false }) as any)
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    const row = q('[data-addon-data-row="tally"]')!
    expect(row.dataset.addonDataOn).toBe('undecided')
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false)
    expect(row.querySelector('[data-addon-data-undecided]')!.textContent).toBe('Your call')
    expect(row.textContent).toContain('The choices on this device can\'t be read right now. Left unticked, this device keeps what it has and your account gets nothing')
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).not.toHaveBeenCalled()
    expect(puts()).toEqual([{ expectAccountId: 'acc-1', path: '/market/items/a1/subscription', method: 'PUT' }]) // no body: the account's cell stays as it is
    expect(store.install).toHaveBeenCalledTimes(1)
  })

  it('R2 P1-3 the same, ticked by hand: that is the user\'s choice and goes to the account; an adapter\'s other, untouched side does not', async () => {
    bridge.get.mockImplementation(async () => ({ ok: false }) as any)
    usePluginStore.setState({ plugins: [tally, aux] })
    await mountOne(adapter())
    await click(q('[data-addon-subscribe="off"]'))
    expect([...document.querySelectorAll<HTMLElement>('[data-addon-data-row]')].map((r) => r.dataset.addonDataOn)).toEqual(['undecided', 'undecided'])
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on')
    expect(q('[data-addon-data-row="tally"] [data-addon-data-undecided]')).toBeNull()
    bridge.get.mockImplementation(bridge.read)
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).toHaveBeenCalledWith('acc-1', SLUG, { tally: expect.objectContaining({ want: true }) }, false, 0)
    expect(puts()[0].body).toEqual({ dataAccess: { 'p-tally': true } })
  })

  it('A3 the card showed "Your call" and this device\'s choices come in before the click (nothing kept for it): the untouched box still sends nothing', async () => {
    let readable = false
    bridge.get.mockImplementation(async () => (readable ? { ok: true, choices: {} } : { ok: false }) as any)
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('undecided')
    readable = true // read again when the button is pressed: now it can be, and has nothing for this add-on
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.get.mock.calls.length).toBeGreaterThan(1)
    expect(bridge.confirm).not.toHaveBeenCalled()
    expect(puts()).toEqual([{ expectAccountId: 'acc-1', path: '/market/items/a1/subscription', method: 'PUT' }])
    expect(store.install).toHaveBeenCalledTimes(1)
  })

  it('A1 this window\'s copy is older than the main process (another window kept a "yes" since): the "no" that can\'t be saved still stops the install', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on') // nothing kept here as far as this window knows
    await bridge.otherWindow(SLUG, { tally: true }) // committed without a broadcast to this window
    bridge.confirm.mockImplementation(async () => { throw new Error('EACCES: permission denied, rename') })
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(puts()).toEqual([])
    expect(store.install).not.toHaveBeenCalled()
    expect(q('[data-addon-confirm-note="error"]')!.textContent).toContain('Could not save read access')
  })

  it('R2 P1-3 can\'t read here but the account answered (Install here): the card starts from the account\'s answer, nothing undecided', async () => {
    bridge.get.mockImplementation(async () => ({ ok: false }) as any)
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, reason: null, item: addon('a1'), install: { id: 'a1', installSlug: SLUG, type: 'amadeus-plugin', version: '1.0.0' }, dataAccess: { 'p-tally': false } }] } })
    await renderList()
    await clickWhen('[data-subscription-install="a1"]')
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('off')
    expect(q('[data-addon-data-undecided]')).toBeNull()
  })

  it('关态:「插件拓展」关着时,Store › Installed 记着待补发的选择也不发、不读本机那份(请求与改前相同)', async () => {
    setAddonsEnabledForTest(false)
    localStorage.setItem('forsion.addonDataAccessPending.v1', JSON.stringify({ 'acc-1': { a1: { itemId: 'a1', want: { 'p-tally': false }, was: {}, at: 1 } } }))
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, reason: null, item: addon('a1'), install: { id: 'a1', installSlug: SLUG, type: 'amadeus-plugin', version: '1.0.0' } }] } })
    await renderList()
    expect(cloudFetch.mock.calls.map((c) => `${c[0].method || 'GET'} ${c[0].path}`)).toEqual(['GET /features', 'GET /market/subscriptions'])
    expect(bridge.get).not.toHaveBeenCalled()
    expect(bridge.confirm).not.toHaveBeenCalled()
  })
})

describe('G-ui ⑯ an untouched "Your call" row stays "Your call" through a broadcast', () => {
  const SLUG = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  const addon = (id: string) => baseAddon(id, { installSlug: SLUG })
  const puts = () => cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method === 'PUT')
  let bridge: ReturnType<typeof dataBridge>
  let broadcast: ((r: unknown) => void) | null
  beforeEach(() => {
    resetAddonDataChoicesForTest()
    bridge = dataBridge()
    broadcast = null
    bridge.get.mockImplementation(async () => ({ ok: false }) as any)
    ;(bridge as any).onChanged = (fn: (r: unknown) => void) => { broadcast = fn; return () => { broadcast = null } }
    ;(window as any).tangu.addonDataAccess = bridge
  })
  afterEach(() => { resetAddonDataChoicesForTest() })

  it('the card showed "Your call"; another window\'s change comes in (this device\'s choices readable now) before the click: the row is still "Your call", and confirming keeps and sends nothing for it', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('undecided')
    expect(broadcast).toBeTruthy()
    bridge.get.mockImplementation(async () => ({ ok: true, choices: {} }) as any)
    await act(async () => { broadcast!({ ok: true, choices: {} }) }); await settle()
    const row = q('[data-addon-data-row="tally"]')!
    expect(row.dataset.addonDataOn).toBe('undecided') // negative control: recomputed from the broadcast → the default "yes"
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false)
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).not.toHaveBeenCalled()
    expect(puts()).toEqual([{ expectAccountId: 'acc-1', path: '/market/items/a1/subscription', method: 'PUT' }])
  })

  it('ticked by hand after the broadcast: that is the user\'s choice and goes', async () => {
    await mountOne(addon('a1'))
    await click(q('[data-addon-subscribe="off"]'))
    await act(async () => { broadcast!({ ok: true, choices: {} }) }); await settle()
    await click(q('[data-addon-data-row="tally"] input[type="checkbox"]'))
    expect(q('[data-addon-data-row="tally"]')!.dataset.addonDataOn).toBe('on')
    bridge.get.mockImplementation(bridge.read)
    await click(q('[data-addon-confirm-go="subscribe"]'))
    expect(bridge.confirm).toHaveBeenCalledWith('acc-1', SLUG, { tally: expect.objectContaining({ want: true }) }, false, 0)
    expect(puts()[0].body).toEqual({ dataAccess: { 'p-tally': true } })
  })
})

it.each(['subscribe', 'install'])('I6 card %s', async (mode) => {
  const slug = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  resetAddonDataChoicesForTest()
  ;(window as any).tangu.addonDataAccess = grantTestBridge()
  const card = addon('a1', { installSlug: slug })
  let writes = 0
  routes['PUT /market/items/a1/subscription'] = () => ++writes === 1 && mode === 'subscribe'
    ? { status: 400, json: { error: 'market_subscription_choice_invalid' } } : { status: 200, json: { subscribed: true } }
  if (mode === 'subscribe') {
    await mountOne(card)
    await click(q('[data-addon-subscribe="off"]'))
  } else {
    routes['GET /market/subscriptions'] = () => ({ status: 200, json: { items: [{
      itemId: card.id, available: true, item: card, dataAccess: { 'p-tally': true },
      install: { id: card.id, type: card.type, installSlug: slug },
    }] } })
    await renderList()
    await clickWhen('[data-subscription-install="a1"]')
  }
  await click(q('[data-addon-data-row="tally"] input'))
  await click(q('[data-addon-confirm-go]'))
  // each step behind a grant file write: by the clock, with room for a slow disk
  await vi.waitFor(() => expect(writes).toBe(mode === 'install' ? 1 : 2), slowDisk)
  if (mode === 'install') await vi.waitFor(() => expect(cloudFetch.mock.calls.filter(([r]) => r.path === '/market/subscriptions').length).toBeGreaterThanOrEqual(3), slowDisk)
  await settle()
  legacyTrace('card-' + mode, cloudFetch.mock.calls.map(([r]) => r))
  resetAddonDataChoicesForTest()
})

it('review of a removed parent needs explicit local denial and never sends that obsolete key', async () => {
  const slug = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  resetAddonDataChoicesForTest()
  const bridge = grantTestBridge()
  ;(window as any).tangu.addonDataAccess = bridge
  const card = addon('a1', { installSlug: slug })
  await bridge.confirm('acc-1', slug, { former: {
    itemId: card.id, parentId: 'p-former', want: true, snap: null, legacy: { was: null, wasUnknown: false },
  } })
  await bridge.settle('acc-1', slug, 'former', 1, { review: 'replaced' })
  routes['GET /market/subscriptions'] = () => ({ status: 200, json: { items: [{
    itemId: card.id, available: true, item: card, dataAccess: { 'p-tally': true },
    install: { id: card.id, type: card.type, installSlug: slug },
  }] } })
  await renderList()
  await vi.waitFor(() => expect(q('[data-grant-review="a1"]')).toBeTruthy(), slowDisk)
  expect(await bridge.grant(slug, 'former')).toBe(false)
  await click(q('[data-grant-remove="former"]'))
  await vi.waitFor(async () => {
    await tick()
    expect(q('[data-grant-review="a1"]')).toBeNull()
  }, slowDisk)
  expect(await bridge.read()).toMatchObject({ choices: { [slug]: { former: false } }, gens: { [slug]: { former: 2 } }, records: {} })
  expect(cloudFetch.mock.calls.some(([r]) => r.method === 'PUT')).toBe(false)
  resetAddonDataChoicesForTest()
})

it('I1 legacy Install here reports a failed settlement even after closing the card', async () => {
  const slug = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  resetAddonDataChoicesForTest()
  vi.mocked(panelToast).mockClear()
  const bridge = grantTestBridge()
  ;(window as any).tangu.addonDataAccess = bridge
  const save = vi.spyOn(bridge, 'settle').mockRejectedValue(Error('rename'))
  const card = addon('a1', { installSlug: slug })
  routes['GET /market/subscriptions'] = () => ({ status: 200, json: { items: [{
    itemId: card.id, available: true, item: card, dataAccess: { 'p-tally': true },
    install: { id: card.id, type: card.type, installSlug: slug },
  }] } })
  routes['PUT /market/items/a1/subscription'] = () => ({ status: 200, json: { subscribed: true } })
  await renderList()
  await clickWhen('[data-subscription-install="a1"]')
  await click(q('[data-addon-data-row="tally"] input'))
  await click(q('[data-addon-confirm-go]'))
  // the toast follows the failed settlement, which comes after the grant file write: wait for the toast itself, by the clock
  await vi.waitFor(() => {
    expect(save).toHaveBeenCalled()
    expect(panelToast).toHaveBeenCalledWith('Could not save read access. Please try again.', true)
  }, slowDisk)
  expect(await bridge.read()).toMatchObject({ records: { 'acc-1': { [slug]: { tally: { state: 'send' } } } } })
})
