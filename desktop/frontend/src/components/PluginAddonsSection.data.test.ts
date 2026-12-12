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
import { resetMarketAddonsSupport } from '../services/marketAddons'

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
    expect(puts).toEqual([{ path: `/market/items/${ITEM}/subscription`, method: 'PUT', body: { dataAccess: { 'p-tally': true, 'p-aux': true } } }])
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
