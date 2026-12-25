// @vitest-environment happy-dom
// C3:原插件设置页「拓展」一节里商店拓展的「读取数据」开关 —— 四种状态、改了立刻存本机、带全两边推给账号。
import { writeFile } from 'node:fs/promises'
import { grantTestBridge, legacyTrace } from '../services/grantTestBridge'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AddonDataSwitch } from './PluginAddonsSection'
import { LocaleProvider } from '../i18n'
import { addonDataChoice, loadAddonDataChoices, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { resetMarketAddonsSupport } from '../services/marketAddons'
import { useApp } from '../stores/appStore'
import type { GrantRead } from '../../../shared/addonDataAccess'

const ID = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
const ITEM = ID.slice('market-'.length)
const addon = { id: ID, name: 'Tally extras', version: '1.0.0', setup: () => {} } as AmadeusPlugin
type Req = { path: string; method?: string; body?: unknown; expectAccountId?: string }
let cloudFetch: ReturnType<typeof vi.fn>
let choices: Record<string, Record<string, boolean>>
let getOk: boolean
let account: Record<string, boolean> | undefined
/** 服务端的拓展开关(GET /features 的 market_addons)。 */
let serverOn: boolean
/** 此刻登录的账号(authStatus 的 accountId);switchOnFeatures = /features 还没回时切到这个号(F2 返修第二轮)。 */
let acct: string
let switchOnFeatures: string | null
let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
// The switch stays disabled through confirm, annotate, dispatch and settlement.
// A busy CI worker must never turn an unfinished save into a successful wait.
// One save is about six grant file reads and writes on libuv's pool (GRANT_IO_DELAY_MS=300: 1.3-2s each), so the
// wait has room for a slow disk and a test with three saves and a replay has room past vitest's 5s default.
vi.setConfig({ testTimeout: 30_000 })
const slowDisk = { interval: 10, timeout: 8000 }
const settle = () => vi.waitFor(async () => {
  await tick()
  if (getOk) {
    const controls = host.querySelectorAll<HTMLButtonElement>('[data-addon-data-switch], [data-grant-deny], [data-grant-allow]')
    for (const control of controls) expect(control.disabled).toBe(false)
  } else expect(host.querySelector('[data-addon-data-state="unknown"]')).toBeTruthy()
}, slowDisk)
const el = (pkg: string) => document.body.querySelector<HTMLElement>(`[data-addon-data-base="${pkg}"]`)
const sw = (pkg: string) => el(pkg)!.querySelector<HTMLButtonElement>('[data-addon-data-switch]')!

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); localStorage.setItem('tangu_locale', 'en')
  resetAddonDataChoicesForTest(); setAddonsEnabledForTest(true)
  choices = {}; getOk = true; account = { 'p-aux': true }; serverOn = true; acct = 'acc-1'; switchOnFeatures = null
  useApp.setState({ authInfo: { loggedIn: true, accountId: acct, cloudUrl: '', username: null, tokenSource: null } })
  resetMarketAddonsSupport()
  cloudFetch = vi.fn(async (req: Req) => {
    if (req.path === '/features') { if (switchOnFeatures) acct = switchOnFeatures; return { status: 200, json: { market_addons: serverOn } } }
    if ((req.method || 'GET') === 'GET' && req.path === '/market/subscriptions') return { status: 200, json: { limit: 500, items: [{ itemId: ITEM, available: true, item: { id: ITEM }, dataAccess: account }] } }
    if (req.method === 'PUT') return { status: 200, json: { subscribed: true } }
    return { status: 404, json: {} }
  })
  ;(window as any).tangu = {
    cloudFetch: async (req: Req) => {
      if (!req.expectAccountId) return cloudFetch(req)
      if (req.expectAccountId !== acct) return { status: 0, error: 'account_changed' }
      return { ...await cloudFetch(req), accountChecked: true }
    },
    marketList: vi.fn(async () => ({ items: [] })),
    authStatus: async () => ({ loggedIn: true, accountId: acct }),
    marketDetail: vi.fn(async () => ({ id: ITEM, addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally' }, { id: 'p-aux', name: 'Aux', packageId: 'aux' }] } })),
  }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  useApp.setState({ authInfo: null })
  resetAddonDataChoicesForTest(); setAddonsEnabledForTest(undefined); delete (window as any).tangu
})

async function mount(pkgs: string[], io?: Parameters<typeof grantTestBridge>[1]) {
  const bridge = grantTestBridge(choices, io)
  if (!getOk) bridge.get.mockResolvedValue({ ok: false })
  ;(window as any).tangu.addonDataAccess = bridge
  await act(async () => { root.render(React.createElement(LocaleProvider, null, pkgs.map((pkg) => React.createElement(AddonDataSwitch, { key: pkg, addon, pkg, baseName: pkg })))) })
  // Even a sealed original subscribes. Finish its read before the fixture is removed.
  await act(async () => { await loadAddonDataChoices() })
  await settle()
}

describe('C3: the "Read data" switch on the original plugin\'s page', () => {
  it('R4 replay cannot take an unbound setting while its original detail request is pending', async () => {
    choices = { [ID]: { tally: true } }
    const parents = [{ id: 'p-tally', packageId: 'tally' }]
    const original = cloudFetch.getMockImplementation()!
    cloudFetch.mockImplementation(async (req: Req) => req.path === '/market/subscriptions' ? { status: 200, json: {
      caps: ['grant-patch'], items: [{ itemId: ITEM, subscriptionId: 's1', dataAccess: { 'p-tally': true }, item: { id: ITEM, addon: { parents } } }],
    } } : original(req))
    let resume!: () => void
    const detail = vi.fn(() => new Promise((resolve) => { resume = () => resolve({ id: ITEM, addon: { parents } }) }))
    ;(window as any).tangu.marketDetail = detail
    await mount(['tally'])
    await act(async () => { sw('tally').click() })
    await vi.waitFor(() => expect(detail).toHaveBeenCalled(), slowDisk)
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    await act(async () => { await replayDataChoices('acc-1'); resume() })
    await settle()
    expect(cloudFetch.mock.calls.filter(([r]) => r.method === 'PUT').map(([r]) => r.body.dataAccessPatch)).toEqual([{ 'p-tally': false }])
  })

  it('resolves a signed-in account before the settings cache is populated', async () => {
    choices = { [ID]: { tally: true } }
    useApp.setState({ authInfo: null })
    await mount(['tally'])
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID].tally).toBe(false)
    expect(cloudFetch.mock.calls.some(([req]) => req.method === 'PUT' && req.body.dataAccess['p-tally'] === false)).toBe(true)
  })

  it('I1 R10 failed settings rename leaves the grant unchanged, reports an error and sends nothing', async () => {
    choices = { [ID]: { tally: true } }
    await mount(['tally'], { writeFile, rename: async () => { throw Error('rename') } })
    await act(async () => { sw('tally').click() }); await settle()
    expect(cloudFetch).not.toHaveBeenCalled()
    expect((window as any).tangu.marketDetail).not.toHaveBeenCalled()
    expect(el('tally')!.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    expect(addonDataChoice(ID, 'tally')).toBe(true)
    expect(await (window as any).tangu.addonDataAccess.grant(ID, 'tally')).toBe(true)
  })

  it('no choice on this device: off and "Your call"; turning it on is kept here at once and sent with the other side the account has', async () => {
    await mount(['tally'])
    expect(el('tally')!.dataset.addonDataState).toBe('undecided')
    expect(el('tally')!.textContent).toContain('Your call')
    expect(sw('tally').getAttribute('aria-checked')).toBe('false')
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID]).toEqual({ tally: true })
    expect(addonDataChoice(ID, 'tally')).toBe(true)
    expect(el('tally')!.dataset.addonDataState).toBe('on')
    const puts = cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method === 'PUT')
    // both sides: this device's "yes" for Tally, the account's own answer for Aux (no choice here for it)
    expect(puts).toEqual([{ expectAccountId: 'acc-1', path: `/market/items/${ITEM}/subscription`, method: 'PUT', body: { dataAccess: { 'p-tally': true, 'p-aux': true } } }])
  })

  it('an adapter: one switch per original, each on its own; only the side changed goes as this device has it', async () => {
    choices = { [ID]: { tally: true, aux: false } }
    await mount(['tally', 'aux'])
    expect([el('tally')!.dataset.addonDataState, el('aux')!.dataset.addonDataState]).toEqual(['on', 'off'])
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID]).toEqual({ tally: false, aux: false })
    // Aux was turned on from another device since (the account says yes): this device's older "no" does not overwrite it
    expect(cloudFetch.mock.calls.map((c) => c[0]).filter((r) => r.method === 'PUT')[0].body).toEqual({ dataAccess: { 'p-tally': false, 'p-aux': true } })
  })

  it('this device\'s choices can\'t be read: greyed out, nothing written', async () => {
    getOk = false
    await mount(['tally'])
    expect(el('tally')!.dataset.addonDataState).toBe('unknown')
    expect(sw('tally').disabled).toBe(true)
    await act(async () => { sw('tally').click() }); await settle()
    expect((window as any).tangu.addonDataAccess.set).not.toHaveBeenCalled()
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(0)
  })

  it('the server\'s add-ons switch is off (R2 P1-6): the choice is kept here, but nothing goes to the Store (no market:detail, no subscription calls)', async () => {
    serverOn = false
    await mount(['tally'])
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID]).toEqual({ tally: true })
    expect(el('tally')!.dataset.addonDataState).toBe('on')
    expect((window as any).tangu.marketDetail).not.toHaveBeenCalled()
    expect(cloudFetch.mock.calls.map((c) => c[0].path).filter((p) => p !== '/features')).toEqual([])
  })

  it('the account changes while the Store calls are in flight (F2 round 2): the choice stays on this device, nothing is written to the new account, and it says so', async () => {
    switchOnFeatures = 'acc-2' // A clicked; switched to B before /features came back
    await mount(['tally'])
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID]).toEqual({ tally: true })
    expect(cloudFetch.mock.calls.filter((c) => c[0].method === 'PUT')).toHaveLength(0)
    expect(el('tally')!.dataset.addonDataError).toBe('account-changed')
    expect(el('tally')!.title).toBe('The account changed before this choice reached it, so it was kept on this device only. Turn it off and on again to send it to the account you\'re signed in to now.')
  })

  it('R23 a later refusal in a second window wins while the first click waits for auth', async () => {
    serverOn = false
    await mount(['tally'])
    const bridge = window.tangu!.addonDataAccess!
    await act(async () => {
      const review = await bridge.confirm(acct, ID, {
        tally: { want: true, itemId: ITEM, parentId: 'p-tally', snap: null, legacy: { was: null, wasUnknown: false } },
      })
      await bridge.settle(acct, ID, 'tally', review.gens[ID].tally, { review: 'legacy' })
    })
    const otherHost = document.createElement('div')
    document.body.appendChild(otherHost)
    const otherRoot = createRoot(otherHost)
    let resume!: () => void
    const slow = new Promise<void>((resolve) => { resume = resolve })
    const signedIn = () => ({ loggedIn: true, accountId: acct })
    const auth = vi.fn(async () => signedIn()).mockImplementationOnce(async () => { await slow; return signedIn() })
    try {
      await act(async () => {
        otherRoot.render(React.createElement(LocaleProvider, null,
          React.createElement(AddonDataSwitch, { addon, pkg: 'tally', baseName: 'Tally', grantAccount: acct })))
      })
      ;(window as any).tangu.authStatus = auth
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-grant-allow]')!.click() })
      await vi.waitFor(() => expect(auth).toHaveBeenCalled(), slowDisk)
      const deny = otherHost.querySelector<HTMLButtonElement>('[data-grant-deny], [data-addon-data-switch]')!
      await act(async () => { deny.click() })
      await vi.waitFor(async () => { await tick(); expect(choices[ID]?.tally).toBe(false) }, slowDisk)
      resume(); await settle()
      const final = await bridge.get() as GrantRead
      expect(final.ok && final.choices[ID].tally).toBe(false)
      expect(addonDataChoice(ID, 'tally')).toBe(false)
    } finally {
      resume()
      await act(async () => { otherRoot.unmount() })
      otherHost.remove()
    }
  })

  it('a sealed original: no switch at all', async () => {
    await mount(['server-admin'])
    expect(el('server-admin')).toBeNull()
  })
})

async function records() {
  const state = await window.tangu!.addonDataAccess!.get() as import('../../../shared/addonDataAccess').GrantState
  return Object.values(state.records[acct]?.[ID] ?? {})
}

describe('G-ui: the "Read data" switch when the account is slow or a push fails', () => {
  const puts = () => cloudFetch.mock.calls.map((c) => c[0]).filter((r: Req) => r.method === 'PUT')
  const realFetch = () => cloudFetch.getMockImplementation()!
  /** 「已订阅」列表照服务端的样子带上这个拓展的原插件(补发按它核对包名)。 */
  const listed = () => ({ status: 200, json: { limit: 500, items: [{ itemId: ITEM, available: true, item: { id: ITEM, addon: { parents: [{ id: 'p-tally', packageId: 'tally' }, { id: 'p-aux', packageId: 'aux' }] } }, dataAccess: account }] } })

  it('⑯ the push to the account fails: the choice is noted for this account and sent again later (the account\'s old "yes" for it is replaced by this "no")', async () => {
    choices = { [ID]: { aux: true } }
    account = { 'p-aux': true }
    const ok = realFetch()
    let putFails = true
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT' && putFails) return { status: 503, json: {} }
      if (req.method === 'PUT') { account = { ...(req.body as { dataAccess: Record<string, boolean> }).dataAccess }; return { status: 200, json: {} } }
      if (req.path === '/market/subscriptions') return listed()
      return ok(req)
    })
    await mount(['aux'])
    await act(async () => { sw('aux').click() }); await settle()
    expect(choices[ID]).toEqual({ aux: false })
    expect(puts()).toHaveLength(1)
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    expect((await records()).map((p) => p.itemId)).toEqual([ITEM]) // negative control: `.catch(() => {})` → nothing noted
    putFails = false
    await replayDataChoices('acc-1')
    expect(account).toEqual({ 'p-aux': false })
    expect((await records())).toEqual([])
  })

  it('G2 A3 the account\'s cell can\'t even be read (offline right after the switch): a "no" stays local against a newer explicit "yes"', async () => {
    choices = { [ID]: { aux: true } }
    account = { 'p-aux': true }
    const ok = realFetch()
    let offline = true
    cloudFetch.mockImplementation(async (req: Req) => {
      if (offline && req.path === '/market/subscriptions') return { status: 503, json: {} }
      if (req.method === 'PUT') { account = { ...(req.body as { dataAccess: Record<string, boolean> }).dataAccess }; return { status: 200, json: {} } }
      if (req.path === '/market/subscriptions') return listed()
      return ok(req)
    })
    await mount(['aux'])
    await act(async () => { sw('aux').click() }); await settle()
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    expect((await records()).map((p) => p.itemId)).toEqual([ITEM])
    offline = false
    await replayDataChoices('acc-1')
    expect(account).toEqual({ 'p-aux': true })
    expect(choices[ID]).toEqual({ aux: false })
    expect(puts()).toEqual([])
  })

  it('⑯ two originals: the other side\'s choice still on its way is kept in the note (not written over by this push) and both go later', async () => {
    choices = { [ID]: { aux: true, tally: true } }
    account = { 'p-aux': true, 'p-tally': true }
    const ok = realFetch()
    let putFails = true
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT' && putFails) return { status: 503, json: {} }
      if (req.method === 'PUT') { account = { ...(req.body as { dataAccess: Record<string, boolean> }).dataAccess }; return { status: 200, json: {} } }
      if (req.path === '/market/subscriptions') return listed()
      return ok(req)
    })
    await mount(['aux', 'tally'])
    await act(async () => { sw('aux').click() }); await settle()
    await act(async () => { sw('tally').click() }); await settle()
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    expect((await records()).map((p) => [p.parentId, p.want])).toEqual([['p-aux', false], ['p-tally', false]]) // negative control: only the last side
    putFails = false
    await replayDataChoices('acc-1')
    expect(account).toEqual({ 'p-aux': false, 'p-tally': false })
    expect((await records())).toEqual([])
  })

  it('G2 A2/A9 a push that lands puts the earlier note for the other side back exactly as it was ("Install here" whose "no" did not land)', async () => {
    choices = { [ID]: { aux: true, tally: true } }
    account = { 'p-aux': true, 'p-tally': true }
    const ok = realFetch()
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT') {
        // The full desktop suite can take longer than 40 timer ticks to complete a write.
        await new Promise((resolve) => setTimeout(resolve, 120))
        account = { ...(req.body as { dataAccess: Record<string, boolean> }).dataAccess }
        return { status: 200, json: {} }
      }
      if (req.path === '/market/subscriptions') return listed()
      return ok(req)
    })
    await mount(['aux', 'tally'])
    const { confirmGrant } = await import('../services/marketSubscriptions')
    await act(async () => { await confirmGrant({ account: acct, itemId: ITEM, slug: ID, parents: [{ id: 'p-tally', packageId: 'tally' }], mode: 'install', data: { tally: false } }) })
    const before = await records()
    await act(async () => { sw('aux').click() }); await settle()
    expect(account).toEqual({ 'p-aux': false, 'p-tally': true }) // this push: Aux as here, Tally the account's answer
    expect(await records()).toEqual(before)
  })

  it('a disabled settings GET keeps the local choice without replaying it after recovery', async () => {
    const ok = realFetch()
    account = {}
    let disabled = true
    let changeAccountOnResponse = false
    cloudFetch.mockImplementation(async (r: Req) => {
      if (r.path !== '/market/subscriptions') return ok(r)
      if (!disabled) return listed()
      if (changeAccountOnResponse) acct = 'acc-2'
      return { status: 404, json: { error: 'market_addon_disabled' } }
    })
    await mount(['aux', 'tally'])
    await act(async () => sw('aux').click()); await settle()
    expect(choices[ID]).toEqual({ aux: true })
    expect.soft(await records()).toEqual([])
    disabled = false
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    await replayDataChoices(acct)
    expect(puts()).toEqual([])

    disabled = true; changeAccountOnResponse = true
    await act(async () => sw('tally').click()); await settle()
    expect(acct).toBe('acc-2')
    acct = 'acc-1'
    expect(choices[ID].tally).toBe(true)
    expect(await records()).toEqual([])
  })

  it('G3 C5 unreadable detail keeps the setting local without a replay record', async () => {
    const { marketAddonsSupported } = await import('../services/marketAddons')
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    expect(await marketAddonsSupported()).toBe(true)
    serverOn = false
    const ok = realFetch()
    account = {}
    ;(window.tangu as any).marketDetail.mockRejectedValueOnce(Error('offline'))
    cloudFetch.mockImplementation(async (r: Req) => r.path === '/market/subscriptions'
      ? serverOn ? listed() : { status: 404, json: { error: 'market_addon_disabled' } } : ok(r))
    await mount(['aux'])
    await act(async () => sw('aux').click()); await settle()
    expect(choices[ID]).toEqual({ aux: true })
    expect(window.tangu!.marketDetail).toHaveBeenCalled()
    expect(await records()).toEqual([])
    serverOn = true
    await replayDataChoices(acct)
    expect(puts()).toHaveLength(0)
  })

  it('⑭c with the Store\'s add-ons switch off, revokes locally while the deciding account check is pending', async () => {
    choices = { [ID]: { tally: true } }
    serverOn = false
    let release: () => void = () => {}
    const slow = new Promise<void>((r) => { release = r })
    ;(window as any).tangu.authStatus = async () => { await slow; return { loggedIn: true, accountId: acct } }
    await mount(['tally'])
    await act(async () => { sw('tally').click() })
    expect(sw('tally').disabled).toBe(true)
    await vi.waitFor(async () => { await tick(); expect(choices[ID]).toEqual({ tally: false }) }, slowDisk)
    release(); await settle()
    expect(choices[ID]).toEqual({ tally: false })
  })
})

it.each(['503', '400', '409', 'not-subscribed'])('I6 settings and replay %s', async (failure) => {
  choices = { [ID]: { tally: true } }
  account = { 'p-tally': true, 'p-aux': false }
  const original = cloudFetch.getMockImplementation()!
  let count = 0
  cloudFetch.mockImplementation(async (req: Req) => {
    if (req.path === '/market/subscriptions') return { status: 200, json: {
      items: failure === 'not-subscribed' ? [] : [{ itemId: ITEM, dataAccess: account,
        item: { id: ITEM, addon: { parents: [{ id: 'p-tally', packageId: 'tally' }, { id: 'p-aux', packageId: 'aux' }] } } }],
    } }
    if (req.method === 'PUT' && ++count === 1) return {
      status: Number(failure), json: failure === '409' ? { error: 'market_stale', reason: 'not_subscribed' }
        : failure === '400' ? { error: 'market_subscription_choice_invalid' } : {},
    }
    return original(req)
  })
  await mount(['tally'])
  await act(async () => { sw('tally').click() })
  await settle()
  const { replayDataChoices } = await import('../services/marketSubscriptions')
  await act(async () => { await replayDataChoices(acct) })
  expect(count).toBe(failure === 'not-subscribed' ? 0 : failure === '503' ? 2 : 1)
  legacyTrace('settings-' + failure, cloudFetch.mock.calls.map(([r]) => r))
})

it.each(['merge', 'detail-failure'])('I6 settings %s', async (mode) => {
  account = {}
  const original = cloudFetch.getMockImplementation()!
  const parents = [{ id: 'p', packageId: 'tally' }, { id: 'q', packageId: 'aux' }]
  ;(window as any).tangu.marketDetail = vi.fn(async () => {
    if (mode === 'detail-failure') throw Error('offline')
    return { id: ITEM, addon: { kind: 'feature', parents } }
  })
  let replay = false
  cloudFetch.mockImplementation(async (r: Req) => {
    if (r.path === '/market/subscriptions') return { status: 200, json: { items: [
      { itemId: ITEM, item: { id: ITEM, addon: { parents } }, dataAccess: {} },
    ] } }
    if (r.method === 'PUT' && !replay) return { status: 503, json: {} }
    return original(r)
  })
  await mount(['tally', 'aux'])
  for (const pkg of mode === 'merge' ? ['tally', 'aux', 'tally'] : ['tally']) {
    await act(async () => sw(pkg).click()); await settle()
  }
  replay = true
  const { replayDataChoices } = await import('../services/marketSubscriptions')
  await act(async () => { await replayDataChoices(acct) })
  legacyTrace('settings-' + mode, cloudFetch.mock.calls.map(([r]) => r))
  const writes = cloudFetch.mock.calls.map(([r]) => r).filter((r) => r.method === 'PUT')
  if (mode === 'merge') {
    expect(writes).toHaveLength(4)
    expect(Object.keys(writes.at(-1).body.dataAccess)).toEqual(['q', 'p'])
  } else {
    expect(writes).toEqual([])
    expect(choices[ID]).toEqual({ tally: true })
  }
})

it('keeps a settings refusal when offline before the parent detail is available', async () => {
  choices = { [ID]: { tally: true } }
  ;(window.tangu as any).marketDetail.mockRejectedValueOnce(Error('offline'))
  await mount(['tally'])
  await act(async () => sw('tally').click()); await settle()
  expect(choices[ID].tally).toBe(false)
  expect(await records()).toMatchObject([{ want: false, fromSettings: true }])
  const { replayDataChoices } = await import('../services/marketSubscriptions')
  cloudFetch.mockResolvedValueOnce({ status: 200, json: { caps: ['grant-patch'], items: [{
    itemId: ITEM, subscriptionId: 'replacement', dataAccess: { 'p-tally': true },
    item: { id: ITEM, addon: { parents: [{ id: 'p-tally', packageId: 'tally' }] } },
  }] } })
  await act(async () => replayDataChoices(acct))
  expect(cloudFetch.mock.calls.filter(([req]) => req.method === 'PUT')).toEqual([])
  expect(await records()).toMatchObject([{ want: false, state: 'review', reason: 'no-instance' }])
})
