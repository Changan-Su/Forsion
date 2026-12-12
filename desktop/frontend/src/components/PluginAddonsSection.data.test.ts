// @vitest-environment happy-dom
// C3:原插件设置页「拓展」一节里商店拓展的「读取数据」开关 —— 四种状态、改了立刻存本机、带全两边推给账号。
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AddonDataSwitch } from './PluginAddonsSection'
import { LocaleProvider } from '../i18n'
import { addonDataChoice, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { marketAddonsSupported, resetMarketAddonsSupport } from '../services/marketAddons'

const ID = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
const ITEM = ID.slice('market-'.length)
const addon = { id: ID, name: 'Tally extras', version: '1.0.0', setup: () => {} } as AmadeusPlugin
type Req = { path: string; method?: string; body?: unknown }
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
const settle = async () => { for (let i = 0; i < 4; i++) await tick() }
const el = (pkg: string) => document.body.querySelector<HTMLElement>(`[data-addon-data-base="${pkg}"]`)
const sw = (pkg: string) => el(pkg)!.querySelector<HTMLButtonElement>('[data-addon-data-switch]')!

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); localStorage.setItem('tangu_locale', 'en')
  resetAddonDataChoicesForTest(); setAddonsEnabledForTest(true)
  choices = {}; getOk = true; account = { 'p-aux': true }; serverOn = true; acct = 'acc-1'; switchOnFeatures = null
  resetMarketAddonsSupport()
  cloudFetch = vi.fn(async (req: Req) => {
    if (req.path === '/features') { if (switchOnFeatures) acct = switchOnFeatures; return { status: 200, json: { market_addons: serverOn } } }
    if ((req.method || 'GET') === 'GET' && req.path === '/market/subscriptions') return { status: 200, json: { limit: 500, items: [{ itemId: ITEM, available: true, item: { id: ITEM }, dataAccess: account }] } }
    if (req.method === 'PUT') return { status: 200, json: { subscribed: true } }
    return { status: 404, json: {} }
  })
  ;(window as any).tangu = {
    cloudFetch, marketList: vi.fn(async () => ({ items: [] })),
    authStatus: async () => ({ loggedIn: true, accountId: acct }),
    marketDetail: vi.fn(async () => ({ id: ITEM, addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally' }, { id: 'p-aux', name: 'Aux', packageId: 'aux' }] } })),
    addonDataAccess: {
      confirm: (id: string, patch: Record<string, boolean>) => (window as any).tangu.addonDataAccess.set(id, patch),
      hold: async (id: string, pkg: string) => { delete choices[id][pkg]; return { ok: true, choices, holds: { [id]: { [pkg]: true } } } },
      installedDigest: vi.fn(async () => 'old'),
      get: vi.fn(async () => (getOk ? { ok: true, choices } : { ok: false })),
      set: vi.fn(async (addonId: string, patch: Record<string, boolean>) => { choices[addonId] = { ...(choices[addonId] ?? {}), ...patch }; return { ok: true, choices } }),
      onChanged: () => () => {},
    },
  }
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  resetAddonDataChoicesForTest(); setAddonsEnabledForTest(undefined); delete (window as any).tangu
})

async function mount(pkgs: string[]) {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, pkgs.map((pkg) => React.createElement(AddonDataSwitch, { key: pkg, addon, pkg, baseName: pkg })))) })
  await settle()
}

describe('C3: the "Read data" switch on the original plugin\'s page', () => {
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

  it('a sealed original: no switch at all', async () => {
    await mount(['server-admin'])
    expect(el('server-admin')).toBeNull()
  })
})

describe('G-ui: the "Read data" switch when the account is slow or a push fails', () => {
  const puts = () => cloudFetch.mock.calls.map((c) => c[0]).filter((r: Req) => r.method === 'PUT')
  const realFetch = () => cloudFetch.getMockImplementation()!
  /** 「已订阅」列表照服务端的样子带上这个拓展的原插件(补发按它核对包名)。 */
  const listed = () => ({ status: 200, json: { limit: 500, items: [{ itemId: ITEM, available: true, item: { id: ITEM, addon: { parents: [{ id: 'p-tally', packageId: 'tally' }, { id: 'p-aux', packageId: 'aux' }] } }, dataAccess: account }] } })

  it.each(['not_subscribed', 'changed', 'replaced'])('A4 displays %s and asks again only for unresolved grants', async (reason) => {
    const ok = realFetch()
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT') return { status: 409, json: { error: 'market_stale', reason, values: { digest: 'latest', dataAccess: { 'p-tally': false } } } }
      if (req.path === '/market/subscriptions') return { status: 200, json: { caps: ['grant-patch'], items: [{ ...listed().json.items[0], subscriptionId: 'instance', digest: 'old' }] } }
      return ok(req)
    })
    await mount(['tally'])
    await act(async () => sw('tally').click()); await settle()
    expect(el('tally')!.dataset.addonDataError).toBe(reason)
    expect(el('tally')!.dataset.addonDataState).toBe(reason === 'not_subscribed' ? 'on' : 'undecided')
    expect(el('tally')!.title).not.toContain('409')
    expect(puts()).toHaveLength(1)
  })

  it.each(['digest', 'instance', 'missing', 'installed', 'local-repack'])('R2-1 settings holds the local grant and asks again on %s mismatch', async (kind) => {
    const ok = realFetch()
    let clicked = false
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.path !== '/market/subscriptions') return ok(req)
      if (!clicked && kind === 'missing') return { status: 503 }
      return { status: 200, json: { caps: ['grant-patch'], items: [{ ...listed().json.items[0],
        subscriptionId: clicked && kind === 'instance' ? 'second' : 'first', digest: kind === 'installed' || (clicked && kind === 'digest') ? 'new' : 'old' }] } }
    })
    await mount(['tally'])
    clicked = true
    if (kind === 'local-repack') (window.tangu as any).addonDataAccess.installedDigest.mockResolvedValue('other')
    await act(async () => sw('tally').click()); await settle()
    const { replayDataChoices } = await import('../services/marketSubscriptions')
    await replayDataChoices(acct)
    expect(puts()).toEqual([])
    expect(choices[ID]?.tally).toBeUndefined()
    expect(el('tally')!.dataset.addonDataState).toBe('undecided')
  })

  it('R2-1 compares the value seen before the click, not a concurrent answer', async () => {
    const ok = realFetch()
    account = { 'p-tally': false }
    cloudFetch.mockImplementation(async (r: Req) => r.path !== '/market/subscriptions' ? ok(r)
      : { status: 200, json: { caps: ['grant-patch'], items: [{ ...listed().json.items[0], subscriptionId: 'first', digest: 'old' }] } })
    await mount(['tally'])
    account = {}
    await act(async () => sw('tally').click()); await settle()
    expect(puts()[0]?.body).toMatchObject({ expect: { dataAccess: { 'p-tally': false } } })
  })

  it('A4 a concurrent matching choice is already settled', async () => {
    ;(window.tangu as any).addonDataAccess.installedDigest.mockResolvedValue('pack')
    const ok = realFetch()
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT') return { status: 409, json: { error: 'market_stale', reason: 'changed', values: { digest: 'pack', dataAccess: { 'p-tally': true } } } }
      if (req.path === '/market/subscriptions') return { status: 200, json: { caps: ['grant-patch'], items: [{ ...listed().json.items[0], subscriptionId: 'instance', digest: 'pack' }] } }
      return ok(req)
    })
    await mount(['tally'])
    await act(async () => sw('tally').click()); await settle()
    expect(puts().map((r) => r.body)).toEqual([{ ifSubscribed: true, dataAccessPatch: { 'p-tally': true }, expect: { subscriptionId: 'instance', digest: 'pack', dataAccess: { 'p-tally': null } } }])
    expect(el('tally')!.dataset.addonDataError).toBeUndefined()
    expect(el('tally')!.dataset.addonDataState).toBe('on')
  })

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
    const { pendingDataChoices, replayDataChoices } = await import('../services/marketSubscriptions')
    expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([ITEM]) // negative control: `.catch(() => {})` → nothing noted
    putFails = false
    await replayDataChoices('acc-1')
    expect(account).toEqual({ 'p-aux': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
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
    const { pendingDataChoices, replayDataChoices } = await import('../services/marketSubscriptions')
    expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([ITEM])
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
    const { pendingDataChoices, replayDataChoices } = await import('../services/marketSubscriptions')
    expect(pendingDataChoices('acc-1').map((p) => p.want)).toEqual([{ 'p-aux': false, 'p-tally': false }]) // negative control: only the last side
    putFails = false
    await replayDataChoices('acc-1')
    expect(account).toEqual({ 'p-aux': false, 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('G2 A2/A9 a push that lands puts the earlier note for the other side back exactly as it was ("Install here" whose "no" did not land)', async () => {
    choices = { [ID]: { aux: true, tally: true } }
    account = { 'p-aux': true, 'p-tally': true }
    const ok = realFetch()
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.method === 'PUT') { account = { ...(req.body as { dataAccess: Record<string, boolean> }).dataAccess }; return { status: 200, json: {} } }
      if (req.path === '/market/subscriptions') return listed()
      return ok(req)
    })
    const { notePendingDataChoice, pendingDataChoices } = await import('../services/marketSubscriptions')
    let before: string | null = null
    const send = realFetch()
    cloudFetch.mockImplementation(async (req: Req) => {
      if (req.path === '/market/subscriptions') {
        // the card's "no" for Tally, not kept here (this device still says "yes") and not sent yet
        notePendingDataChoice('acc-1', ITEM, { 'p-tally': false }, { parents: [{ id: 'p-tally', packageId: 'tally' }, { id: 'p-aux', packageId: 'aux' }], slug: ID, here: { tally: true }, was: { 'p-tally': true } })
        before = localStorage.getItem('forsion.addonDataAccessPending.v1')
      }
      return send(req)
    })
    await mount(['aux', 'tally'])
    await act(async () => { sw('aux').click() }); await settle()
    expect(account).toEqual({ 'p-aux': false, 'p-tally': true }) // this push: Aux as here, Tally the account's answer
    expect(localStorage.getItem('forsion.addonDataAccessPending.v1')).toBe(before) // negative control: the note is gone (cleared with this push)
    expect(pendingDataChoices('acc-1').map((p) => p.want)).toEqual([{ 'p-tally': false }])
  })

  it('G2 A7 a disabled response after cached features leaves the earlier note unchanged', async () => {
    const { notePendingDataChoice } = await import('../services/marketSubscriptions')
    notePendingDataChoice(acct, ITEM, { 'p-tally': false }, { parents: [{ id: 'p-tally', packageId: 'tally' }], slug: ID, here: {} })
    const before = localStorage.getItem('forsion.addonDataAccessPending.v1')
    const ok = realFetch()
    cloudFetch.mockImplementation(async (r: Req) => r.path === '/market/subscriptions' ? { status: 404, json: { error: 'market_addon_disabled' } } : ok(r))
    await mount(['aux'])
    await act(async () => sw('aux').click()); await settle()
    expect(choices[ID]).toEqual({ aux: true })
    expect(localStorage.getItem('forsion.addonDataAccessPending.v1')).toBe(before)
    expect(puts()).toEqual([])
  })

  it('G3 C5 cached support and unreadable detail keep a new choice local even after reopening', async () => {
    const { marketAddonsSupported } = await import('../services/marketAddons')
    const { pendingDataChoices, replayDataChoices } = await import('../services/marketSubscriptions')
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
    expect.soft(pendingDataChoices(acct)).toEqual([])
    serverOn = true
    await replayDataChoices(acct)
    expect(puts()).toEqual([])
  })

  it('⑭c with the Store\'s add-ons switch off, turning "Read data" off takes effect here before the account lookup comes back', async () => {
    choices = { [ID]: { tally: true } }
    serverOn = false
    let release: () => void = () => {}
    const slow = new Promise<void>((r) => { release = r })
    ;(window as any).tangu.authStatus = async () => { await slow; return { loggedIn: true, accountId: acct } }
    await mount(['tally'])
    await act(async () => { sw('tally').click() }); await settle()
    expect(choices[ID]).toEqual({ tally: false }) // negative control: the local revocation waits for authStatus
    release(); await settle()
    expect(choices[ID]).toEqual({ tally: false })
  })
})

it('I5 settings reads current parents at click and retains the new sibling refusal', async () => {
  let clicked = false
  const fetch = cloudFetch.getMockImplementation()!
  cloudFetch.mockImplementation(async (r: Req) => r.path !== '/market/subscriptions' ? fetch(r) : {
    status: 200, json: { items: [{ itemId: ITEM, item: { id: ITEM, addon: { parents: [
      { id: 'p-tally', packageId: 'tally' }, ...(clicked ? [{ id: 'p-aux', packageId: 'aux' }] : []),
    ] } }, dataAccess: clicked ? { 'p-aux': false } : {} }] },
  })
  await marketAddonsSupported()
  await mount(['tally'])
  clicked = true
  cloudFetch.mockClear()
  await act(async () => sw('tally').click()); await settle()
  const requests = cloudFetch.mock.calls.map(([r]) => [r.method ?? 'GET', r.path, JSON.stringify(r.body)])
  expect(window.tangu!.marketDetail).toHaveBeenCalledWith(ITEM)
  if (process.env.A4_TRACE) console.log('TRACE settings', JSON.stringify(requests))
  expect(requests.filter(([m]) => m === 'PUT')).toEqual([['PUT', `/market/items/${ITEM}/subscription`, '{"dataAccess":{"p-tally":true,"p-aux":false}}']])
})
