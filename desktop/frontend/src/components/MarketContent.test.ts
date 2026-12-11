// @vitest-environment happy-dom
/**
 * Content add-ons on the Store's cards (C7), the renderer half, with the main process's bridge faked: what the confirm card
 * says (folder, files, own copy, nothing runs, open once, sync; no data-access row), that subscribing places the files
 * into the vault the card showed (never the plugin install), that unsubscribing touches only this device's record, and
 * the "new version" offer in Subscribed add-ons.
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./pluginUninstall', () => ({ uninstallForsionPlugin: vi.fn(async () => true) }))
vi.mock('../amadeus/plugins/pluginStore', async (orig) => ({ ...(await orig<typeof import('../amadeus/plugins/pluginStore')>()), externalPluginsLoaded: () => true }))
vi.mock('./PanelNotice', () => ({ panelToast: vi.fn() }))
const sync = vi.hoisted(() => ({ view: { state: 'off', target: null, scope: null } as { state: string; target: string | null; scope: { kind: string } | null } }))
vi.mock('../sync/vaultSyncStore', async (orig) => ({ ...(await orig<typeof import('../sync/vaultSyncStore')>()), ensureVaultSyncSubscribed: () => {}, useVaultSync: () => ({ ...sync.view, now: 0 }) }))

import { AddonSubscribe, MarketSubscriptions, type AddonStore } from './MarketAddons'
import { placeAndReport } from './MarketContent'
import { panelToast } from './PanelNotice'
import { LocaleProvider } from '../i18n'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { resetMarketAddonsSupport } from '../services/marketAddons'
import { resetSubscriptionsForTest } from '../services/marketSubscriptions'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { ContentStateAnswer } from '../../../shared/marketContent'

type Req = { path: string; method?: string; body?: unknown }
let routes: Record<string, (req: Req) => { status: number; json?: any }>
const cloudFetch = vi.fn(async (req: Req) => {
  const key = `${req.method || 'GET'} ${req.path.split('?')[0]}`
  const r = routes[key]
  return r ? r(req) : { status: 404, json: { detail: 'Not found' } }
})
let host: HTMLDivElement
let root: Root
let store: AddonStore & { install: ReturnType<typeof vi.fn>; reveal: ReturnType<typeof vi.fn> }
let vault: ContentStateAnswer
let bridge: Record<string, ReturnType<typeof vi.fn>>
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const settle = async () => { for (let i = 0; i < 5; i++) await tick() }
const q = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel)
async function click(el: Element | null) { expect(el, 'element').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
const writes = () => cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method && r.method !== 'GET').map((r) => `${r.method} ${r.path}`)

const tally = { id: 'market-p-tally', name: 'tally', version: '1.2.0', packageId: 'tally', setup: () => {} } as AmadeusPlugin
const card = (extra: Record<string, unknown> = {}) => ({
  id: 'c1', name: 'N3 decks', type: 'amadeus-plugin', installSlug: 'market-c1', summary: 's', author: 'demo-kai', latestVersion: '1.0.0', minAppVersion: '2.0.0',
  addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] }, content: { files: 3, bytes: 2048 },
  subscribers: 3, subscribed: false, absorbedBy: [], ...extra,
})
const item = (over: Partial<ContentStateAnswer['items'][string]> = {}) => ({ records: [], folder: 'absent' as const, dismissed: null, ...over })

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  localStorage.setItem('tangu_locale', 'en')
  resetMarketAddonsSupport(); resetSubscriptionsForTest()
  setAddonsEnabledForTest(true)
  cloudFetch.mockClear(); vi.mocked(panelToast).mockClear()
  sync.view = { state: 'off', target: null, scope: null }
  useVaultSyncRaw.setState({ legacy: {} })
  routes = {
    'GET /features': () => ({ status: 200, json: { market_addons: true } }),
    'GET /market/mine': () => ({ status: 200, json: { items: [] } }),
    'PUT /market/items/c1/subscription': () => ({ status: 200, json: { itemId: 'c1', subscribed: true } }),
    'DELETE /market/items/c1/subscription': () => ({ status: 200, json: { itemId: 'c1', subscribed: false } }),
  }
  vault = { vault: { name: 'Notes', root: '/real/Notes', configured: '/Users/x/Notes' }, ledger: true, items: { c1: item() } }
  bridge = {
    marketContentState: vi.fn(async () => vault),
    marketContentInstall: vi.fn(async (_id: string, o: { folder: string }) => ({ ok: true, folder: o.folder, files: 3, bytes: 2048, version: '1.0.0', sizes: [] })),
    marketContentRemovePlan: vi.fn(async () => ({ vault: true, records: [{ folder: 'Plugins/market-c1', version: '1.0.0', total: 4, unchanged: 3, modified: 1, missing: 0, extra: 0 }] })),
    marketContentRemove: vi.fn(async () => ({ vault: true, trashed: 3, kept: 1, folders: ['Plugins/market-c1'] })),
    marketContentDismiss: vi.fn(async () => true),
  }
  ;(window as any).tangu = {
    cloudFetch, marketInstall: vi.fn(), marketDetail: vi.fn(async () => null), appVersion: async () => '2.15.0',
    authStatus: async () => ({ loggedIn: true, accountId: 'acc-1', username: 'demo-lin' }), onAuthChanged: () => () => {}, ...bridge,
  }
  usePluginStore.setState({ plugins: [tally] })
  store = { install: vi.fn(async () => ({ ok: true })), installed: () => undefined, refresh: vi.fn(), openSettings: vi.fn(), reveal: vi.fn() }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  delete (window as any).tangu; setAddonsEnabledForTest(undefined); usePluginStore.setState({ plugins: [] })
})
async function mountOne(c: Record<string, unknown> = card()) {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(AddonSubscribe, { card: c as any, store }))) })
  await settle()
}
const lastToast = () => vi.mocked(panelToast).mock.calls.at(-1)!

describe('subscribing to a content add-on', () => {
  it('the card: target folder, files and size, own copy, nothing runs, open once; no data-access row; then the files go into the vault it showed', async () => {
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    const folderRow = q('[data-addon-confirm-row="content-folder"]')!
    expect(folderRow.textContent).toContain('Into "Notes"')
    expect(folderRow.textContent).toContain('Plugins/market-c1 · 3 files · 2 KB')
    expect(folderRow.textContent).toContain('New folder')
    expect(q('[data-content-note="own-copy"]')!.textContent).toContain('the author\'s updates never change it')
    expect(q('[data-content-note="own-copy"]')!.textContent).toContain('nothing runs')
    expect(q('[data-content-note="open-once"]')!.textContent).toBe('Some plugins only count these files after you open each one in the plugin once.')
    expect(q('[data-addon-confirm-row="content-sync"]')).toBeNull() // the vault does not sync
    expect(q('[data-addon-confirm-row="data-access"]')).toBeNull()
    expect(q('[data-addon-confirm-go]')!.textContent).toBe('Subscribe and place')
    await click(q('[data-addon-confirm-go]'))
    expect(writes()).toEqual(['PUT /market/items/c1/subscription'])
    expect(bridge.marketContentInstall.mock.calls).toEqual([['c1', { folder: 'Plugins/market-c1', vault: '/real/Notes' }]])
    expect(store.install).not.toHaveBeenCalled() // never the plugin install
    expect((window as any).tangu.marketInstall).not.toHaveBeenCalled()
    const [text, error, opts] = lastToast()
    expect([text, error]).toEqual(['Subscribed to "N3 decks" and placed it in Plugins/market-c1.', false])
    opts!.action!.run()
    expect(store.reveal).toHaveBeenCalledWith('Plugins/market-c1')
  })

  it('the folder is the plugin work folder of market-<id>: the user\'s own setting first', async () => {
    localStorage.setItem('plugin.market-c1.workFolder', 'Decks/N3')
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-row="content-folder"]')!.textContent).toContain('Decks/N3')
    expect(bridge.marketContentState.mock.calls[0][0]).toEqual([{ itemId: 'c1', folder: 'Decks/N3' }])
    await click(q('[data-addon-confirm-go]'))
    expect(bridge.marketContentInstall.mock.calls[0][1]).toEqual({ folder: 'Decks/N3', vault: '/real/Notes' })
  })

  it('a vault that syncs: the card says it counts toward Penzor Cloud, with the size', async () => {
    sync.view = { state: 'synced', target: 'penzor', scope: { kind: 'vault' } }
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-row="content-sync"]')!.textContent).toBe('They sync with the vault and count toward your Penzor Cloud storage (2 KB).')
    sync.view = { state: 'synced', target: 'penzor', scope: { kind: 'items' } } // only picked items sync: not said
    await act(async () => root.unmount()); root = createRoot(host)
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-row="content-sync"]')).toBeNull()
  })

  it('no local vault, an online vault, an unreadable record: says so and cannot go; nothing subscribed or placed', async () => {
    for (const [state, note] of [
      [{ vault: null, reason: 'no-vault', ledger: true, items: {} }, 'No local vault is open'],
      [{ vault: null, reason: 'online-vault', ledger: true, items: {} }, 'An online vault is open'],
      [{ ...vault, ledger: false }, 'placement record cannot be read'],
      [{ ...vault, items: { c1: item({ unclear: true }) } }, 'placement record cannot be read'],
    ] as const) {
      vault = state as ContentStateAnswer
      await mountOne()
      await click(q('[data-addon-subscribe="off"]'))
      expect(q('[data-addon-confirm-note="content-blocked"]')!.textContent).toContain(note)
      expect(q<HTMLButtonElement>('[data-addon-confirm-go]')!.disabled).toBe(true)
      await act(async () => root.unmount()); root = createRoot(host)
    }
    expect(writes()).toEqual([])
    expect(bridge.marketContentInstall).not.toHaveBeenCalled()
  })

  it('its folder is already there (not from this device): only subscribed, nothing copied', async () => {
    vault = { ...vault, items: { c1: item({ folder: 'present' }) } }
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-note="content-there"]')!.textContent).toContain('"Plugins/market-c1" is already there')
    expect(q('[data-addon-confirm-go]')!.textContent).toBe('Subscribe')
    await click(q('[data-addon-confirm-go]'))
    expect(writes()).toEqual(['PUT /market/items/c1/subscription'])
    expect(bridge.marketContentInstall).not.toHaveBeenCalled()
    expect(lastToast()[0]).toBe('Subscribed to "N3 decks": its files are already in the vault, nothing was copied.')
  })

  it('not placed (the package refused): the subscription stays, the toast says why', async () => {
    bridge.marketContentInstall.mockResolvedValueOnce({ ok: false, code: 'code' })
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    await click(q('[data-addon-confirm-go]'))
    expect(lastToast().slice(0, 2)).toEqual(['Subscribed to "N3 decks", but it was not placed: the package contains code, so all of it was refused.', true])
  })
})

describe('unsubscribing from a content add-on', () => {
  it('the card counts this vault\'s unchanged files (to the trash) and changed ones (kept); confirm → off the account, then only those', async () => {
    await mountOne(card({ subscribed: true }))
    await click(q('[data-addon-subscribe="on"]'))
    const rows = [...document.body.querySelectorAll('[data-uninstall-dialog] .un-row')].map((r) => r.textContent)
    expect(rows).toEqual(['Subscription on your accountRemoved', '3 unchanged files in this vaultPlugins/market-c1To the trash', '1 changed fileKept', 'The original pluginUntouched'])
    expect(bridge.marketContentRemovePlan.mock.calls).toEqual([['c1', '/real/Notes']])
    await click(q('[data-uninstall-dialog] [data-danger]'))
    expect(writes()).toEqual(['DELETE /market/items/c1/subscription'])
    expect(bridge.marketContentRemove.mock.calls).toEqual([['c1', '/real/Notes']])
    expect(lastToast()[0]).toBe('Unsubscribed from "N3 decks". Moved to the trash: 3; changed and kept: 1.')
  })

  it('no record of placing it here (another device, a copy synced in): the files are untouched', async () => {
    bridge.marketContentRemovePlan.mockResolvedValue({ vault: true, records: [] })
    await mountOne(card({ subscribed: true }))
    await click(q('[data-addon-subscribe="on"]'))
    expect(q('[data-uninstall-dialog]')!.textContent).toContain('No record of placing it from this device')
    await click(q('[data-uninstall-dialog] [data-danger]'))
    expect(writes()).toEqual(['DELETE /market/items/c1/subscription'])
    expect(bridge.marketContentRemove).not.toHaveBeenCalled()
  })
})

describe('Subscribed add-ons: content', () => {
  const list = (latest = '1.0.0') => ({ status: 200, json: { limit: 500, items: [{ itemId: 'c1', available: true, reason: null, item: card({ latestVersion: latest }), install: null }] } })
  const mountList = async () => {
    await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
    await settle()
  }
  it('not in this vault: "Place in this vault" (the same card); never restored on its own', async () => {
    routes['GET /market/subscriptions'] = () => list()
    await mountList()
    expect(q('[data-subscription="c1"]')!.dataset.subscriptionState).toBe('content-absent')
    expect(q('[data-subscription="c1"] .mk-subs-status')!.textContent).toBe('Not in this vault yet')
    await click(q('[data-subscription-place="c1"]'))
    expect(q('[data-addon-confirm-go]')!.textContent).toBe('Place in this vault')
    await click(q('[data-addon-confirm-go]'))
    expect(writes()).toEqual([]) // already subscribed: not again
    expect(bridge.marketContentInstall.mock.calls).toEqual([['c1', { folder: 'Plugins/market-c1', vault: '/real/Notes' }]])
  })

  it('a recorded copy the user moved away or trashed no longer counts as placed: "Place in this vault" again', async () => {
    vault = { ...vault, items: { c1: item({ records: [{ folder: 'Plugins/market-c1', version: '1.0.0', files: 3, bytes: 2048, present: 'absent' }], folder: 'absent' }) } }
    routes['GET /market/subscriptions'] = () => list('1.1.0')
    await mountList()
    expect(q('[data-subscription="c1"]')!.dataset.subscriptionState).toBe('content-absent')
    expect(q('[data-subscription-place="c1"]')).toBeTruthy()
    expect(q('[data-subscription-save-new="c1"]')).toBeNull()
  })

  it('placed, and a newer version is out: "Save a new copy" goes beside it (never over it); "Leave it" remembers that version', async () => {
    vault = { ...vault, items: { c1: item({ records: [{ folder: 'Plugins/market-c1', version: '1.0.0', files: 3, bytes: 2048, present: 'present' }], folder: 'present' }) } }
    routes['GET /market/subscriptions'] = () => list('1.1.0')
    await mountList()
    expect(q('[data-subscription="c1"] .mk-subs-status')!.textContent).toBe('In this vault at Plugins/market-c1 · Version 1.1.0 is out')
    expect(q('[data-subscription-place="c1"]')).toBeNull()
    await click(q('[data-subscription-save-new="c1"]'))
    // the same card: where it goes (beside the copy here), then the files
    expect(q('[data-addon-confirm] .dialog-title')!.textContent).toBe('Place "N3 decks" v1.1.0 in this vault')
    expect(q('[data-addon-confirm-row="content-folder"]')!.textContent).toContain('A separate copy')
    expect(q('[data-addon-confirm-note="content-copy"]')).toBeTruthy()
    await click(q('[data-addon-confirm-go]'))
    expect(bridge.marketContentInstall.mock.calls).toEqual([['c1', { folder: 'Plugins/market-c1', vault: '/real/Notes', version: '1.1.0', copy: true }]])
    expect(writes()).toEqual([])
    await click(q('[data-subscription-leave="c1"]'))
    expect(bridge.marketContentDismiss.mock.calls).toEqual([['c1', '1.1.0']])
  })
})

const list = (latest = '1.0.0') => ({ status: 200, json: { limit: 500, items: [{ itemId: 'c1', available: true, reason: null, item: card({ latestVersion: latest }), install: null }] } })
const mountList = async () => {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(MarketSubscriptions, { store }))) })
  await settle()
}
describe('plugin add-ons off on this device', () => {
  it('the card cannot go (nothing subscribed, nothing placed); Subscribed add-ons offers no place / save-new / leave', async () => {
    setAddonsEnabledForTest(false)
    await mountOne()
    await click(q('[data-addon-subscribe="off"]'))
    expect(q('[data-addon-confirm-note="switch-off"]')).toBeTruthy()
    expect((q('[data-addon-confirm-go]') as HTMLButtonElement).disabled).toBe(true)
    await click(q('[data-addon-confirm-go]'))
    expect(writes()).toEqual([])
    expect(bridge.marketContentInstall).not.toHaveBeenCalled()
    await act(async () => root.unmount()); root = createRoot(host)
    vault = { ...vault, items: { c1: item({ records: [{ folder: 'Plugins/market-c1', version: '1.0.0', files: 3, bytes: 2048, present: 'present' }], folder: 'present' }) } }
    routes['GET /market/subscriptions'] = () => list('1.1.0')
    await mountList()
    expect(q('[data-subscriptions-switch-off]')).toBeTruthy()
    expect(q('[data-subscription-place="c1"]')).toBeNull()
    expect(q('[data-subscription-save-new="c1"]')).toBeNull()
    expect(q('[data-subscription-leave="c1"]')).toBeNull()
    // not in this vault: still no "Place in this vault"
    await act(async () => root.unmount()); root = createRoot(host)
    vault = { ...vault, items: { c1: item() } }
    await mountList()
    expect(q('[data-subscription="c1"]')!.dataset.subscriptionState).toBe('content-absent')
    expect(q('[data-subscription-place="c1"]')).toBeNull()
  })
})

describe('a newer version, two-part version numbers', () => {
  it('1.2 placed, 1.3 out: offered ("Save a new copy")', async () => {
    vault = { ...vault, items: { c1: item({ records: [{ folder: 'Plugins/market-c1', version: '1.2', files: 3, bytes: 2048, present: 'present' }], folder: 'present' }) } }
    routes['GET /market/subscriptions'] = () => list('1.3')
    await mountList()
    expect(q('[data-subscription-save-new="c1"]')).toBeTruthy()
  })
})

describe('after placing: files too large for the vault sync', () => {
  it('counted against the limit the sync engine reports (text notes not counted); no limit reported → not said', async () => {
    const sizes = [{ path: 'a.png', bytes: 200 }, { path: 'b.mp3', bytes: 50 }, { path: 'c.md', bytes: 500 }]
    bridge.marketContentInstall.mockResolvedValue({ ok: true, folder: 'Plugins/market-c1', files: 3, bytes: 750, version: '1.0.0', sizes })
    useVaultSyncRaw.setState({ legacy: { mirror: { enabled: true, state: 'idle', lastSyncAt: null, pending: 0, conflicts: 0, skipped: [], error: null, maxFileBytes: 100 } } })
    await placeAndReport({ itemId: 'c1', name: 'N3 decks', state: vault, subscribed: false, syncOn: true })
    expect(lastToast()[0]).toBe('"N3 decks" is now in Plugins/market-c1. 1 of them is too large to sync to your other devices.')
    await placeAndReport({ itemId: 'c1', name: 'N3 decks', state: vault, subscribed: false, syncOn: false }) // this vault does not sync
    expect(lastToast()[0]).toBe('"N3 decks" is now in Plugins/market-c1.')
    useVaultSyncRaw.setState({ legacy: {} })
    await placeAndReport({ itemId: 'c1', name: 'N3 decks', state: vault, subscribed: false, syncOn: true })
    expect(lastToast()[0]).toBe('"N3 decks" is now in Plugins/market-c1.')
  })
})
