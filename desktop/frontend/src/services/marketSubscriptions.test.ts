// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { useApp } from '../stores/appStore'
import {
  baseState, deviceRecord, forgetHere, listSubscriptions, markInstalledHere, MAX_FAILS, myItemIds, resetSubscriptionsForTest, restoreSubscriptions, runRestore,
  sayAfterOnboarding, startSubscriptionRestore, subscribeAddon, SubscriptionError, unsubscribeAddon, type RestoreEnv, type Subscription, type SubscriptionList,
  dataAccessForServer, dataAccessFromServer, pushDataAccess, liveEnv, notePendingDataChoice, pendingDataChoices, replayDataChoices, sendNewDataChoice, clearPendingDataChoice,
} from './marketSubscriptions'
import { needsGrantReview, loadAddonDataChoices, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'

const plugin = (id: string, version: string, extra: Partial<AmadeusPlugin> = {}) => ({ id, name: id, version, setup: () => {}, ...extra }) as AmadeusPlugin
const sub = (itemId: string, extra: Partial<Subscription> = {}): Subscription => ({
  itemId,
  subscribedAt: '2026-12-09T00:00:00Z',
  available: true,
  reason: null,
  absorbed: [],
  item: { id: itemId, name: `Add-on ${itemId}`, type: 'amadeus-plugin', installSlug: `market-${itemId}`, addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0' }] } } as Subscription['item'],
  install: { id: itemId, installSlug: `market-${itemId}`, type: 'amadeus-plugin', version: '1.0.0' },
  ...extra,
})

function env(over: Partial<RestoreEnv> & { items?: Subscription[]; have?: string[]; plugins?: AmadeusPlugin[] } = {}) {
  const have = new Set(over.have ?? [])
  const said: Array<[string, boolean | undefined]> = []
  const installs: string[] = []
  let epoch = 0
  const e: RestoreEnv & { said: typeof said; installs: string[]; bump: () => void } = {
    ready: () => true,
    supported: async () => true,
    account: async () => 'acc-1',
    list: async () => ({ limit: 500, items: over.items ?? [] }) as SubscriptionList,
    installed: async () => ({ 'amadeus-plugin': [...have].map((slug) => ({ slug, version: '1.0.0' })) }),
    plugins: () => over.plugins ?? [plugin('market-p-tally', '1.2.0', { packageId: 'tally' })],
    fits: async () => true,
    install: vi.fn(async (itemId: string) => { installs.push(itemId); have.add(`market-${itemId}`); return { type: 'amadeus-plugin', id: `market-${itemId}` } }),
    after: vi.fn(async () => {}),
    say: (text, error) => { said.push([text, error]) },
    epoch: () => epoch,
    said,
    installs,
    bump: () => { epoch++ },
    ...over,
  }
  return e
}

beforeEach(() => { localStorage.clear(); resetSubscriptionsForTest() })
afterEach(() => { delete (window as any).tangu; setAddonsEnabledForTest(undefined); vi.restoreAllMocks() })

describe('server calls', () => {
  it('lists defensively, subscribes without a body (keeps the data-access choice), unsubscribes, and keeps the server wording', async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = []
    ;(window as any).tangu = {
      cloudFetch: async (req: { path: string; method?: string; body?: unknown }) => {
        calls.push(req)
        if (req.path === '/market/subscriptions') return { status: 200, json: { limit: 500, items: [
          { itemId: 'a1', available: true, reason: null, item: { id: 'a1', name: 'A1' }, install: { id: 'a1', installSlug: 'market-a1', type: 'amadeus-plugin', version: '1.0.0', minAppVersion: '2.0.0', platforms: ['desktop', 3] }, absorbedBy: [{ parentId: 'p', version: '2.1.0', match: 'same' }, 'junk'] },
          { itemId: 'gone', available: false, reason: 'deleted', item: null, install: null },
          'junk', { itemId: '' },
        ] } }
        if (req.method === 'PUT') return { status: 400, json: { detail: '这个不能订阅', detailEn: 'Cannot subscribe', error: 'market_subscription_parent_closed' } }
        return { status: 200, json: { itemId: 'a1', subscribed: false } }
      },
    }
    const list = await listSubscriptions()
    expect(list.items.map((x) => x.itemId)).toEqual(['a1', 'gone'])
    expect(list.items[0].install).toMatchObject({ installSlug: 'market-a1', minAppVersion: '2.0.0', platforms: ['desktop'] })
    expect(list.items[0].absorbed).toEqual([{ parentId: 'p', version: '2.1.0' }])
    expect(list.items[1]).toMatchObject({ available: false, reason: 'deleted', item: null, install: null })
    const err = await subscribeAddon('a1').catch((e) => e)
    expect(err).toBeInstanceOf(SubscriptionError)
    expect(err).toMatchObject({ status: 400, code: 'market_subscription_parent_closed' })
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ path: '/market/items/a1/subscription', method: 'PUT' }) // no body: dataAccess untouched
    await unsubscribeAddon('a1')
    expect(calls.at(-1)).toEqual({ path: '/market/items/a1/subscription', method: 'DELETE' })
  })

  it('reads "my submissions" once per account and treats a failure as none', async () => {
    let n = 0
    ;(window as any).tangu = { cloudFetch: async () => { n++; return n === 1 ? { status: 500 } : { status: 200, json: { items: [{ id: 'mine-1' }, { id: 7 }] } } } }
    expect([...(await myItemIds('acc-1'))]).toEqual([])
    expect([...(await myItemIds('acc-1'))]).toEqual(['mine-1']) // a failure is not kept
    expect([...(await myItemIds('acc-1'))]).toEqual(['mine-1'])
    expect(n).toBe(2)
    await myItemIds('acc-2')
    expect(n).toBe(3)
  })

  it('reads an original plugin as missing / too old / ready by package id and minVersion', () => {
    const here = [plugin('market-p', '1.2.0', { packageId: 'tally' }), plugin('local-only', '3.0.0')]
    expect(baseState({ packageId: 'tally', minVersion: '1.0.0' }, here)).toBeNull()
    expect(baseState({ packageId: 'tally', minVersion: '1.5.0' }, here)).toBe('old')
    expect(baseState({ packageId: 'local-only', minVersion: null }, here)).toBeNull()
    expect(baseState({ packageId: 'nope', minVersion: null }, here)).toBe('missing')
  })
})

describe('restore on this device', () => {
  it('installs what is subscribed, listed and not here when its original plugin is here; one summary', async () => {
    const e = env({ items: [sub('a1'), sub('a2')] })
    const out = await restoreSubscriptions(e)
    expect(out?.installed).toEqual(['a1', 'a2'])
    expect(e.after).toHaveBeenCalledTimes(2)
    expect(e.said).toEqual([['装回了 2 个订阅的拓展。', false]])
    expect(deviceRecord('acc-1').seen).toEqual(['a1', 'a2'])
    // the next round has nothing to do and says nothing
    const again = env({ items: [sub('a1'), sub('a2')], have: ['market-a1', 'market-a2'] })
    expect((await restoreSubscriptions(again))?.installed).toEqual([])
    expect(again.said).toEqual([])
  })

  it('never installs what is not available, not an add-on, or whose install answer is for another item', async () => {
    const e = env({ items: [
      sub('gone', { available: false, reason: 'deleted', item: null, install: null }),
      sub('hidden', { available: false, reason: 'unlisted', install: null }),
      sub('plain', { item: { id: 'plain', name: 'Plain', type: 'amadeus-plugin', installSlug: 'market-plain' } as Subscription['item'] }),
      sub('theme', { install: { id: 'theme', installSlug: 'market-theme', type: 'theme', version: '1.0.0' } }),
      sub('swap', { install: { id: 'other-item', installSlug: 'market-other-item', type: 'amadeus-plugin', version: '1.0.0' } }),
    ] })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(Object.values(out!.skipped)).toEqual(['unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable'])
    expect(e.said).toEqual([])
  })

  it('never installs a content add-on through the plugin install path (files for the original plugin, installed another way)', async () => {
    const content = { ...sub('c1').item!, addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] } } as Subscription['item']
    const e = env({ items: [sub('c1', { item: content }), sub('f1')] })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual(['f1'])
    expect(out!.skipped).toEqual({ c1: 'content' })
    expect(deviceRecord('acc-1').failed).toEqual({})
  })

  it('leaves for later: original plugin missing / too old / a placeholder; an add-on that does not fit this app', async () => {
    const parent = (extra: object) => ({ addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0', ...extra }] } })
    const item = (id: string, extra: object) => ({ ...sub(id).item!, ...parent(extra) }) as Subscription['item']
    const e = env({
      items: [sub('old', { item: item('old', { minVersion: '9.0.0' }) }), sub('ph', { item: item('ph', { placeholder: true }) }), sub('nofit'), sub('nobase', { item: item('nobase', { packageId: 'missing' }) })],
      fits: async (ins) => ins.id !== 'nofit',
    })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(out!.skipped).toEqual({ old: 'base', ph: 'base', nofit: 'incompatible', nobase: 'base' })
    expect(deviceRecord('acc-1').failed).toEqual({}) // none of these count as failures
  })

  it('does not put back what was removed on this device; an installed one is remembered as had', async () => {
    markInstalledHere('acc-1', 'removed')
    const e = env({ items: [sub('removed'), sub('present')], have: ['market-present'] })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(out!.skipped).toEqual({ removed: 'removed-here', present: 'here' })
    expect(deviceRecord('acc-1').seen).toEqual(['removed', 'present'])
    forgetHere('acc-1', 'removed') // unsubscribed: forgotten, so a later subscription restores again
    expect(deviceRecord('acc-1').seen).toEqual(['present'])
  })

  it('records a failure with its reason, retries next round, stops after two in a row', async () => {
    const failing = () => env({ items: [sub('bad')], install: vi.fn(async () => { throw new Error('install: plugin id taken') }) })
    const first = failing()
    expect((await restoreSubscriptions(first))?.failed).toEqual(['bad'])
    expect(first.said).toEqual([['1 个订阅的拓展没装上，原因见商店 › 已安装。', true]])
    expect(deviceRecord('acc-1').failed.bad).toMatchObject({ n: 1, reason: 'install: plugin id taken' })
    await restoreSubscriptions(failing())
    expect(deviceRecord('acc-1').failed.bad.n).toBe(MAX_FAILS)
    const third = failing()
    const out = await restoreSubscriptions(third)
    expect(third.install).not.toHaveBeenCalled()
    expect(out!.skipped.bad).toBe('failed')
    expect(third.said).toEqual([])
  })

  it('reads the install records again right before installing (another round may have installed it meanwhile)', async () => {
    let reads = 0
    const e = env({ items: [sub('a1')] })
    e.installed = async () => ({ 'amadeus-plugin': ++reads > 1 ? [{ slug: 'market-a1', version: '1.0.0' }] : [] })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(out!.skipped.a1).toBe('here')
    expect(e.said).toEqual([])
  })

  it('keeps each account to its own record', async () => {
    await restoreSubscriptions(env({ items: [sub('a1')] }))
    expect(deviceRecord('acc-1').seen).toEqual(['a1'])
    expect(deviceRecord('acc-2').seen).toEqual([])
  })

  it('signed out: asks nothing', async () => {
    const e = env({ account: async () => null, list: vi.fn(async () => ({ limit: 500, items: [] })) })
    expect(await restoreSubscriptions(e)).toBeNull()
    expect(e.list).not.toHaveBeenCalled()
  })

  it('the account changes while the list is read: that list is not used', async () => {
    const e = env({ items: [sub('a1')] })
    const list = e.list
    e.list = async () => { const l = await list(); e.bump(); return l }
    expect(await restoreSubscriptions(e)).toBeNull()
    expect(e.installs).toEqual([])
  })

  it('the account changes mid-round: installs nothing more', async () => {
    const e = env({ items: [sub('a1'), sub('a2'), sub('a3')] })
    const install = e.install
    e.install = vi.fn(async (id: string) => { const r = await install(id); e.bump(); return r })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual(['a1'])
    expect(out!.installed).toEqual(['a1'])
  })

  it('one round at a time; a sign-in during a round gets one more round after it, a repeat of the same one does not', async () => {
    let lists = 0
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const e = env({ items: [], list: async () => { lists++; if (lists === 1) await gate; return { limit: 500, items: [] } } })
    const a = runRestore(e)
    expect(runRestore(e)).toBe(a) // the same sign-in again: no new round
    release()
    await a
    expect(lists).toBe(1)
    let release2!: () => void
    const gate2 = new Promise<void>((r) => { release2 = r })
    lists = 0
    const e2 = env({ items: [], list: async () => { lists++; if (lists === 1) await gate2; return { limit: 500, items: [] } } })
    const b = runRestore(e2)
    e2.bump() // a sign-in while that round reads its list: that round stops, one more round runs for the new account
    expect(runRestore(e2)).toBe(b)
    release2()
    await b
    expect(lists).toBe(2)
  })

  it('a sign-in while the startup round is still asking whether the server has add-ons is not dropped', async () => {
    let lists = 0
    let answer!: (v: boolean) => void
    const e = env({ items: [], list: async () => { lists++; return { limit: 500, items: [] } } })
    let first = true
    e.supported = () => (first ? (first = false, new Promise<boolean>((r) => { answer = r })) : Promise.resolve(true))
    const a = runRestore(e)
    await Promise.resolve()
    e.bump(); runRestore(e) // signed in meanwhile
    answer(false) // the startup probe (signed out) says no
    await a
    expect(lists).toBe(1)
  })

  it('nothing before the plugins load or with the server switch off', async () => {
    let lists = 0
    await runRestore(env({ ready: () => false, list: async () => { lists++; return { limit: 500, items: [] } } }))
    await runRestore(env({ supported: async () => false, list: async () => { lists++; return { limit: 500, items: [] } } }))
    expect(lists).toBe(0)
  })

  it('a row whose card is another item\'s is not installed', async () => {
    const e = env({ items: [sub('a1', { item: { ...sub('other').item! } })] })
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(out!.skipped.a1).toBe('unavailable')
  })

  it('the account moves while the last checks run: no install, no summary', async () => {
    const e = env({ items: [sub('a1')] })
    e.fits = async () => { e.bump(); return true }
    await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(e.said).toEqual([])
  })

  it('an original plugin whose version cannot be compared is not taken as new enough', () => {
    expect(baseState({ packageId: 'tally', minVersion: '1.0.0' }, [plugin('market-p', 'dev', { packageId: 'tally' })])).toBe('old')
  })
})

describe('the summary', () => {
  it('waits for the first-run guide to close (the main window shows no notices under it)', () => {
    const toast = vi.fn()
    const was = useApp.getState()
    useApp.setState({ toast, onboarding: true })
    try {
      sayAfterOnboarding('装回了 1 个订阅的拓展。')
      expect(toast).not.toHaveBeenCalled()
      useApp.setState({ onboarding: false })
      useApp.setState({ onboarding: false })
      expect(toast).toHaveBeenCalledTimes(1)
      sayAfterOnboarding('again')
      expect(toast).toHaveBeenCalledTimes(2)
    } finally { useApp.setState({ toast: was.toast, onboarding: was.onboarding }) }
  })
})

describe('starting', () => {
  it('with "Plugin add-ons" off (the default) it does not even listen, let alone ask', () => {
    const cloudFetch = vi.fn()
    const onAuthChanged = vi.fn()
    ;(window as any).tangu = { cloudFetch, marketInstall: vi.fn(), onAuthChanged, authStatus: vi.fn() }
    setAddonsEnabledForTest(false)
    startSubscriptionRestore()
    expect(onAuthChanged).not.toHaveBeenCalled()
    expect(cloudFetch).not.toHaveBeenCalled()
  })

  it('not on a phone or in the plugin sandbox; on the desktop it follows sign-ins', () => {
    const onAuthChanged = vi.fn()
    setAddonsEnabledForTest(true)
    ;(window as any).tangu = { cloudFetch: vi.fn(), marketInstall: vi.fn(), onAuthChanged, mobile: true }
    startSubscriptionRestore()
    ;(window as any).tangu = { cloudFetch: vi.fn(), marketInstall: vi.fn(), onAuthChanged, sandbox: {} }
    startSubscriptionRestore()
    expect(onAuthChanged).not.toHaveBeenCalled()
    ;(window as any).tangu = { cloudFetch: vi.fn(), marketInstall: vi.fn(), onAuthChanged }
    startSubscriptionRestore()
    startSubscriptionRestore()
    expect(onAuthChanged).toHaveBeenCalledTimes(1)
  })
})

describe('C3 读取原插件数据的选择', () => {
  const ADAPTER_PARENTS = [{ id: 'p-cards', name: 'Cards', packageId: 'flashcards', minVersion: null }, { id: 'p-log', name: 'Log', packageId: 'reading-log', minVersion: null }]
  beforeEach(() => { setAddonsEnabledForTest(true) })
  afterEach(() => { resetAddonDataChoicesForTest() })
  it('订阅带 dataAccess 时 PUT 有 body(两边都带);不带时照旧没有 body;「我订阅的」读回每项的 dataAccess(只收布尔)', async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = []
    ;(window as any).tangu = { cloudFetch: async (req: { path: string; method?: string; body?: unknown }) => {
      calls.push(req)
      if (req.path === '/market/subscriptions') return { status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, item: { id: 'a1' }, install: null, dataAccess: { 'p-cards': true, 'p-log': 'x' } }, { itemId: 'a2', available: true, item: { id: 'a2' }, install: null }] } }
      return { status: 200, json: {} }
    } }
    await subscribeAddon('a1', { 'p-cards': true, 'p-log': false })
    await subscribeAddon('a1')
    expect(calls).toStrictEqual([
      { path: '/market/subscriptions', method: 'GET' },
      { path: '/market/items/a1/subscription', method: 'PUT', body: { dataAccess: { 'p-cards': true, 'p-log': false } } },
      { path: '/market/items/a1/subscription', method: 'PUT' },
    ])
    const list = await listSubscriptions()
    expect(list.items.map((x) => x.dataAccess)).toEqual([{ 'p-cards': true }, {}])
  })
  it('本机的选择 → 服务端那一格:只带本机有表态的那几个原插件(按商店 id);本机读不出 = null(什么都不发)', async () => {
    const ADDON = 'market-a1'
    ;(window as any).tangu = { addonDataAccess: { get: async () => ({ ok: true, choices: { [ADDON]: { flashcards: true, 'reading-log': false } } }), set: vi.fn(), onChanged: () => () => {} } }
    await loadAddonDataChoices()
    expect(dataAccessForServer(ADDON, ADAPTER_PARENTS)).toEqual({ 'p-cards': true, 'p-log': false })
    expect(dataAccessForServer('market-other', ADAPTER_PARENTS)).toEqual({})
    resetAddonDataChoicesForTest()
    ;(window as any).tangu = { addonDataAccess: { get: async () => ({ ok: false }), set: vi.fn(), onChanged: () => () => {} } }
    await loadAddonDataChoices()
    expect(dataAccessForServer(ADDON, ADAPTER_PARENTS)).toBeNull()
  })
  it('设置里改了推给账号:只在还订阅着时推(不借此重新订阅);本机没表态的那边带上账号那份(整格换掉时别抹掉);空格不发', async () => {
    const ADDON = 'market-a1'
    const puts: unknown[] = []
    let subscribed = false
    let local: Record<string, boolean> = { flashcards: false }
    ;(window as any).tangu = {
      addonDataAccess: { get: async () => ({ ok: true, choices: { [ADDON]: local } }), set: vi.fn(), onChanged: () => () => {} },
      cloudFetch: async (req: { path: string; method?: string; body?: unknown }) => {
        if (req.method === 'PUT') { puts.push(req.body); return { status: 200, json: {} } }
        return { status: 200, json: { limit: 500, items: subscribed ? [{ itemId: 'a1', available: true, item: { id: 'a1' }, install: null, dataAccess: { 'p-cards': true, 'p-log': true } }] : [] } }
      },
    }
    await loadAddonDataChoices()
    expect(await pushDataAccess('a1', ADDON, ADAPTER_PARENTS)).toBe('not-subscribed')
    subscribed = true
    expect(await pushDataAccess('a1', ADDON, ADAPTER_PARENTS)).toBe('pushed')
    expect(puts).toEqual([{ dataAccess: { 'p-cards': false, 'p-log': true } }]) // 本机只设了 cards:log 照账号那份
    resetAddonDataChoicesForTest(); local = {}
    ;(window as any).tangu.cloudFetch = async (req: { method?: string }) => (req.method === 'PUT' ? (puts.push('x'), { status: 200, json: {} }) : { status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, item: { id: 'a1' }, install: null }] } })
    await loadAddonDataChoices()
    expect(await pushDataAccess('a1', ADDON, ADAPTER_PARENTS)).toBe('nothing')
    expect(puts.length).toBe(1)
  })
  it('同一个拓展两边先后改、推送还在路上:后一次等前一次的 PUT 落地再读账号那一格(两边都是本机的「不给」,不复活旧的「给」)', async () => {
    const ADDON = 'market-a1'
    let account: Record<string, boolean> = { 'p-cards': true, 'p-log': true }
    let local: Record<string, boolean> = { flashcards: false, 'reading-log': true }
    const gates: Array<() => void> = []
    const sent: unknown[] = []
    ;(window as any).tangu = {
      addonDataAccess: { get: async () => ({ ok: true, choices: { [ADDON]: local } }), set: vi.fn(), onChanged: () => () => {} },
      cloudFetch: async (req: { path: string; method?: string; body?: { dataAccess: Record<string, boolean> } }) => {
        if (req.method === 'PUT') {
          sent.push(req.body)
          await new Promise<void>((resolve) => gates.push(resolve)) // the PUT is still on its way
          account = { ...req.body!.dataAccess }
          return { status: 200, json: {} }
        }
        return { status: 200, json: { limit: 500, items: [{ itemId: 'a1', available: true, item: { id: 'a1' }, install: null, dataAccess: account }] } }
      },
    }
    await loadAddonDataChoices()
    const first = pushDataAccess('a1', ADDON, ADAPTER_PARENTS, ['flashcards']) // cards switched off
    await vi.waitFor(() => expect(gates.length).toBe(1))
    local = { flashcards: false, 'reading-log': false } // then log switched off, while the first PUT is on its way
    resetAddonDataChoicesForTest(); await loadAddonDataChoices()
    const second = pushDataAccess('a1', ADDON, ADAPTER_PARENTS, ['reading-log'])
    await new Promise((r) => setTimeout(r, 20))
    expect(gates.length).toBe(1) // the second waits for the first to land before it reads the account
    gates[0]()
    await vi.waitFor(() => expect(gates.length).toBe(2))
    gates[1]()
    expect([await first, await second]).toEqual(['pushed', 'pushed'])
    expect(sent).toEqual([{ dataAccess: { 'p-cards': false, 'p-log': true } }, { dataAccess: { 'p-cards': false, 'p-log': false } }])
    expect(account).toEqual({ 'p-cards': false, 'p-log': false })
  })
  // Store add-on folders are market-<uuid>: the choice is only kept for those
  const X1 = '00000000-0000-4000-8000-0000000000a1', X2 = '00000000-0000-4000-8000-0000000000a2'
  it('换设备装回不放宽本机设过的「不给」(账号说给也不改);本机读不出 → 照装(什么也读不到);别的写失败 → 这一轮不装', async () => {
    const run = async (local: Record<string, boolean> | null, fail?: string) => {
      localStorage.clear() // 这台设备的「装过」记录每次从头来
      const sets: unknown[] = []
      const e = env({ items: [sub(X1, { dataAccess: { 'p-tally': true } })] })
      e.localDataAccess = async () => local
      e.setDataAccess = vi.fn(async (_a: string, patch: Record<string, boolean | null>) => { if (fail) throw new Error(fail); sets.push(patch) })
      await restoreSubscriptions(e)
      return { sets, installs: e.installs }
    }
    expect(await run({ tally: false })).toEqual({ sets: [{}], installs: [X1] })
    expect(await run({})).toEqual({ sets: [{ tally: true }], installs: [X1] })
    expect(await run(null, 'addon data access: the saved choices could not be read; not overwriting them')).toEqual({ sets: [], installs: [X1] })
    // this device's choices unknown (the cache could not read them) but the write goes through: no "yes" is written
    expect(await run(null)).toEqual({ sets: [{}], installs: [X1] })
    expect(await run({}, 'ENOSPC: no space left on device')).toEqual({ sets: [], installs: [] })
  })
  it('换设备装回:服务端有表态的照它写进本机,没表态的不动本机那份(本机也没有 = 问之前不给读),在装之前写;封存的原插件不写 true', async () => {
    expect(dataAccessFromServer([...ADAPTER_PARENTS, { id: 'p-admin', name: 'A', packageId: 'server-admin', minVersion: null }], { 'p-cards': true, 'p-admin': true, 'p-old': true }))
      .toEqual({ flashcards: true, 'server-admin': false })
    const order: string[] = []
    const e = env({ items: [sub(X1, { dataAccess: { 'p-tally': false } }), sub(X2)] })
    e.setDataAccess = vi.fn(async (addonId: string, patch: Record<string, boolean | null>) => { order.push(`set ${addonId} ${JSON.stringify(patch)}`) })
    const install = e.install
    e.install = vi.fn(async (itemId: string) => { order.push(`install ${itemId}`); return install(itemId) })
    await restoreSubscriptions(e)
    expect(order).toEqual([`set market-${X1} {"tally":false}`, `install ${X1}`, `set market-${X2} {}`, `install ${X2}`])
  })
  it('R2 P1-2 换设备装回:账号对某个原插件没表态 → 本机原来的「不给」留着(不删成没表态);说了「给」也不放宽它', async () => {
    const sets: Array<[string, unknown]> = []
    const e = env({ items: [sub(X1, { dataAccess: {} }), sub(X2, { dataAccess: { 'p-tally': true } })] })
    e.localDataAccess = async () => ({ tally: false })
    e.setDataAccess = vi.fn(async (addonId: string, patch: Record<string, boolean | null>) => { sets.push([addonId, patch]) })
    await restoreSubscriptions(e)
    expect(sets).toEqual([[`market-${X1}`, {}], [`market-${X2}`, {}]])
    expect(e.installs).toEqual([X1, X2])
  })
  it('R2 P1-2 换设备装回:「给」只写在主进程此刻那份里还没表态的原插件上(本窗口那份慢一拍也不算):另一个窗口刚写下的「不」留着', async () => {
    const A = `market-${X1}`
    let main: Record<string, Record<string, boolean>> = {}
    const snap = () => ({ ok: true, choices: JSON.parse(JSON.stringify(main)) })
    const set = vi.fn(async (addonId: string, patch: Record<string, boolean | null>) => {
      const row = { ...(main[addonId] ?? {}) }
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete row[k]; else row[k] = v }
      main = { ...main, [addonId]: row }
      return snap()
    })
    ;(window as any).tangu = { addonDataAccess: { get: vi.fn(async () => snap()), set, onChanged: () => () => {} } }
    await loadAddonDataChoices() // this window's copy: nothing for the add-on yet
    main = { [A]: { tally: false } } // another window's "no" has landed in the main process; its broadcast has not reached this window
    const live = liveEnv()
    const e = env({ items: [sub(X1, { dataAccess: { 'p-tally': true } })] })
    e.localDataAccess = live.localDataAccess
    e.setDataAccess = live.setDataAccess
    await restoreSubscriptions(e)
    expect(set.mock.calls).toEqual([[A, {}]])
    expect(main[A]).toEqual({ tally: false })
    // with nothing there (main agrees), the account's "yes" is written as before
    main = {}
    localStorage.clear()
    const e2 = env({ items: [sub(X1, { dataAccess: { 'p-tally': true } })] })
    e2.localDataAccess = live.localDataAccess
    e2.setDataAccess = live.setDataAccess
    await restoreSubscriptions(e2)
    expect(main[A]).toEqual({ tally: true })
  })
  it('换设备装回:不是 market-<uuid> 的旧式文件夹名不写选择(主进程会拒),照装(什么也读不到),不卡住这一轮', async () => {
    const e = env({ items: [sub('legacy', { dataAccess: { 'p-tally': true } })] })
    e.localDataAccess = async () => ({})
    e.setDataAccess = vi.fn(async () => { throw new Error('addon data access: bad add-on id (only Store add-ons)') })
    await restoreSubscriptions(e)
    expect(e.setDataAccess).not.toHaveBeenCalled()
    expect(e.installs).toEqual(['legacy'])
  })
})

describe('R2 P1-4 没送到账号的读数据选择:按账号记下,之后补发', () => {
  const X = '00000000-0000-4000-8000-0000000000b1'
  const SX = `market-${X}`
  const P = [{ id: 'p-tally', packageId: 'tally' }, { id: 'p-aux', packageId: 'aux' }, { id: 'p-third', packageId: 'third' }]
  let cell: Record<string, boolean> | null // null = this account does not subscribe to it
  let parents: Array<{ id: string; packageId: string }> // the add-on's originals as the Store lists them now
  let putFail: { status: number; error?: string } | null
  let putAnswer: Record<string, unknown>
  let who: string
  let local: Record<string, Record<string, boolean>> | null // this device's choices in the main process (null = can't be read)
  let setFails: boolean
  let calls: Array<{ path: string; method?: string; body?: any }>
  const puts = () => calls.filter((c) => c.method === 'PUT').map((c) => c.body)
  const byPkg = (want: Record<string, boolean>) => Object.fromEntries(Object.entries(want).map(([k, v]) => [P.find((p) => p.id === k)!.packageId, v]))
  // made the way the Store makes one (this device's choices as the main process has them right after; the account's then)
  const note = (account: string, itemId: string, want: Record<string, boolean>, was: Record<string, boolean> = {}, slug = `market-${itemId}`) =>
    notePendingDataChoice(account, itemId, want, { parents: P, slug, here: local ? { ...(local[slug] ?? {}) } : null, was })
  // a choice this device took (its choices say so), then noted for the account
  const took = (want: Record<string, boolean>, was: Record<string, boolean> = {}, itemId = X) => {
    local![`market-${itemId}`] = { ...(local![`market-${itemId}`] ?? {}), ...byPkg(want) }
    note('acc-1', itemId, want, was)
  }
  const listItem = (itemId: string, c: Record<string, boolean>) => ({ itemId, available: true, item: { id: itemId, installSlug: `market-${itemId}`, addon: { parents } }, install: null, dataAccess: c })
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    const held: Record<string, Record<string, boolean>> = {}
    cell = {}; parents = P; putFail = null; putAnswer = {}; who = 'acc-1'; local = {}; setFails = false; calls = []
    ;(window as any).tangu = {
      authStatus: vi.fn(async () => ({ loggedIn: true, accountId: who })),
      cloudFetch: vi.fn(async (req: { path: string; method?: string; body?: any }) => {
        calls.push(req)
        if (req.method === 'PUT') {
          if (putFail) return { status: putFail.status, json: putFail.error ? { error: putFail.error } : null }
          cell = { ...req.body.dataAccess }
          return { status: 200, json: putAnswer }
        }
        if (req.method === 'DELETE') { cell = null; return { status: 200, json: { subscribed: false } } }
        return { status: 200, json: { limit: 500, items: cell ? [listItem(X, cell)] : [] } }
      }),
      addonDataAccess: {
        get: vi.fn(async () => (local ? { ok: true, choices: local, holds: held } : { ok: false })),
        hold: vi.fn(async (slug: string, pkg: string) => {
          if (setFails || !local) throw Error('rename failed')
          if (local[slug]?.[pkg] !== false) {
            if (local[slug]) delete local[slug][pkg]
            ;(held[slug] ??= {})[pkg] = true
          }
          return { ok: true, choices: local, holds: held }
        }),
        set: vi.fn(async (addonId: string, patch: Record<string, boolean | null> | null, expected?: Record<string, boolean>) => {
          if (setFails || !local) throw new Error('EACCES: permission denied, rename')
          const row = { ...(local[addonId] ?? {}) }
          if (Object.entries(expected ?? {}).some(([k, v]) => row[k] !== v)) return { ok: false, reason: 'changed', current: row }
          for (const [k, v] of Object.entries(patch ?? {})) { if (v === null) delete row[k]; else row[k] = v }
          local[addonId] = row
          return { ok: true, choices: local }
        }),
        onChanged: () => () => {},
      },
    }
  })

  it('I5 wire replay on a legacy server', async () => {
    cell = { 'p-aux': false }
    took({ 'p-tally': true })
    await replayDataChoices(who)
    if (process.env.A4_TRACE) console.log('TRACE replay', JSON.stringify(calls.map((r) => [r.method ?? 'GET', r.path, JSON.stringify(r.body)])))
    expect(puts()).toEqual([{ dataAccess: { 'p-aux': false, 'p-tally': true } }])
  })

  it('a new cell goes at once; one that did not land (5xx) is noted and goes at the next replay, then the note is gone', async () => {
    putFail = { status: 503 }
    local![SX] = { tally: false }
    expect(await sendNewDataChoice('acc-1', X, { 'p-tally': false }, { parents: P, slug: SX, here: { tally: false } })).toBe(false)
    expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([X])
    expect(pendingDataChoices('acc-2')).toEqual([])
    await replayDataChoices('acc-1') // still failing: kept
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
    putFail = null
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([{ dataAccess: { 'p-tally': false } }, { dataAccess: { 'p-tally': false } }, { dataAccess: { 'p-tally': false } }])
    expect(cell).toEqual({ 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
    // landed at once: nothing kept
    expect(await sendNewDataChoice('acc-1', X, { 'p-tally': true }, { parents: P, slug: SX, here: { tally: true } })).toBe(true)
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('only where the account still has what it had when the choice was made: another device\'s newer answer stays, the rest of the cell too', async () => {
    cell = { 'p-tally': true, 'p-aux': true, 'p-third': false }
    // tally was "yes" then (changed here to "no"); aux had no answer then (another device answered since)
    took({ 'p-tally': false, 'p-aux': false }, { 'p-tally': true })
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([{ dataAccess: { 'p-tally': false, 'p-aux': true, 'p-third': false } }])
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('nothing left to change, or no longer subscribed: no PUT, the note is dropped (it never subscribes again)', async () => {
    cell = { 'p-tally': false }
    took({ 'p-tally': false })
    await replayDataChoices('acc-1')
    cell = null
    took({ 'p-tally': true })
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('another account signed in: nothing is read or sent, the note waits for its account; a refusal that will not change drops it', async () => {
    took({ 'p-tally': false })
    who = 'acc-2'
    await replayDataChoices('acc-1')
    expect(calls).toEqual([])
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
    who = 'acc-1'; putFail = { status: 400, error: 'market_subscription_choice_invalid' }
    await replayDataChoices('acc-1')
    expect(puts()).toHaveLength(1)
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('B P0 the add-on now sits on another package under the same Store id: a queued "yes" is never sent for it (that side is asked again); the other side still goes', async () => {
    took({ 'p-tally': true, 'p-aux': false })
    // the Store replaced tally's package and the add-on was updated to sit on the new one; the server hides the old grant
    parents = [{ id: 'p-tally', packageId: 'tally-next' }, P[1], P[2]]
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([{ dataAccess: { 'p-aux': false } }])
    expect(cell).toEqual({ 'p-aux': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
    // only that side, changed: nothing goes at all
    cell = {}
    took({ 'p-tally': true })
    await replayDataChoices('acc-1')
    expect(puts()).toHaveLength(1)
    expect(cell).toEqual({})
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('B P1 an Install-here "yes" that did not land, then turned off here in Settings (and that "no" synced): the old note does not grant it again', async () => {
    cell = { 'p-tally': false }
    took({ 'p-tally': true }, { 'p-tally': false }) // the account said "no" when the card said "yes"
    local![SX] = { tally: false } // Settings, later: off (its push landed: the account still says "no")
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(cell).toEqual({ 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
    // this device's choices can't be read when it would go: nothing is sent, the note waits
    cell = {}
    took({ 'p-tally': false })
    local = null
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
  })

  it('B P1 unsubscribed (in another window) after the replay read the cell: no PUT, nothing subscribed again; a replay never deletes anything', async () => {
    took({ 'p-tally': false })
    const fetch = (window as any).tangu.cloudFetch
    ;(window as any).tangu.cloudFetch = vi.fn(async (req: { path: string; method?: string; body?: any }) => {
      const r = await fetch(req)
      if (!req.method || req.method === 'GET') {
        // the other window's unsubscribe: its mark goes first, then the DELETE, then the note
        localStorage.setItem('forsion.addonDataAccessCellGen.v1', JSON.stringify({ [X]: 'other-window' }))
        cell = null
        clearPendingDataChoice('acc-1', X)
      }
      return r
    })
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(cell).toBeNull()
    // the DELETE landed while the PUT was on its way (known gap: the PUT made the subscription again): never deleted here
    // (the user may have subscribed again meanwhile, or another account be signed in) — an update-only PUT is the fix
    ;(window as any).tangu.cloudFetch = fetch
    cell = {}
    took({ 'p-tally': false })
    putAnswer = { itemId: X, subscribed: true, created: true }
    await replayDataChoices('acc-1')
    expect(calls.map((c) => c.method ?? 'GET')).toEqual(['GET', 'GET', 'PUT'])
    expect(cell).toEqual({ 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('B P1 another window wrote this cell (another original) after the replay read it: not overwritten now; the next replay reads it again', async () => {
    cell = { 'p-tally': true, 'p-aux': true }
    took({ 'p-tally': false }, { 'p-tally': true })
    const fetch = (window as any).tangu.cloudFetch
    let once = true
    ;(window as any).tangu.cloudFetch = vi.fn(async (req: { path: string; method?: string; body?: any }) => {
      const r = await fetch(req)
      if (once && (!req.method || req.method === 'GET')) {
        once = false
        // Settings in another window turns aux off: its mark first, then its PUT
        localStorage.setItem('forsion.addonDataAccessCellGen.v1', JSON.stringify({ [X]: 'other-window' }))
        cell = { 'p-tally': true, 'p-aux': false }
      }
      return r
    })
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([{ dataAccess: { 'p-tally': false, 'p-aux': false } }])
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('B P1 the original\'s author closed add-ons for now (or it is off the Store for now): the note stays, the next one still goes; reopened → sent', async () => {
    const Y = '00000000-0000-4000-8000-0000000000b2'
    const cells: Record<string, Record<string, boolean>> = { [X]: {}, [Y]: {} }
    let closed: string | null = 'market_subscription_parent_closed'
    ;(window as any).tangu.cloudFetch = vi.fn(async (req: { path: string; method?: string; body?: any }) => {
      calls.push(req)
      const id = decodeURIComponent(/items\/([^/]+)\/subscription/.exec(req.path)?.[1] ?? '')
      if (req.method === 'PUT') {
        if (id === X && closed) return { status: 400, json: { error: closed } }
        cells[id] = { ...req.body.dataAccess }
        return { status: 200, json: {} }
      }
      return { status: 200, json: { limit: 500, items: Object.entries(cells).map(([itemId, c]) => listItem(itemId, c)) } }
    })
    took({ 'p-tally': false }); took({ 'p-tally': false }, {}, Y)
    for (const code of ['market_subscription_parent_closed', 'market_subscription_unavailable']) {
      closed = code
      await replayDataChoices('acc-1')
      expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([X])
    }
    expect(cells[Y]).toEqual({ 'p-tally': false })
    closed = null
    await replayDataChoices('acc-1')
    expect(cells[X]).toEqual({ 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('B P2 a server that does not keep the choice on the account (no such route: its own 404): the note goes, restore is not held back (the choice is kept here)', async () => {
    took({ 'p-tally': false })
    putFail = { status: 404 } // no JSON: the server's own "no such route"
    await replayDataChoices('acc-1')
    expect(puts()).toHaveLength(1)
    expect(pendingDataChoices('acc-1')).toEqual([])
    const e = env({ items: [sub(X)] })
    e.replayPending = replayDataChoices
    expect((await restoreSubscriptions(e))?.installed).toEqual([X])
  })

  it('a "no" this device did not take (its file still says "yes"): a refusal for good keeps the note until the "no" is kept here, and restore holds it back meanwhile', async () => {
    local![SX] = { tally: true }
    note('acc-1', X, { 'p-tally': false }) // the card's "no", its save here failed
    setFails = true
    for (const f of [{ status: 400, error: 'market_subscription_choice_invalid' }, { status: 404 }]) {
      putFail = f
      const e = env({ items: [sub(X)] })
      e.replayPending = replayDataChoices
      const out = await restoreSubscriptions(e)
      expect(e.installs).toEqual([])
      expect(out?.skipped[X]).toBe('data-access')
      expect(pendingDataChoices('acc-1')).toHaveLength(1)
    }
    // kept here at last (tried again with the next refusal): the note goes, restore goes ahead
    setFails = false
    const e = env({ items: [sub(X)] })
    e.replayPending = replayDataChoices
    expect((await restoreSubscriptions(e))?.installed).toEqual([X])
    expect(needsGrantReview(SX, 'tally')).toBe(true)
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('a refusal for good never writes over a choice changed here since: a "yes" given in Settings after a queued "no" stays "yes"', async () => {
    took({ 'p-tally': false, 'p-aux': true }) // A "no", B "yes", both taken here
    local![SX] = { ...local![SX], tally: true } // Settings, later: A allowed
    putFail = { status: 404 }
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([{ dataAccess: { 'p-aux': true } }]) // A's newer answer stays out of it
    expect(local![SX]).toEqual({ tally: true, aux: true })
    expect((window as any).tangu.addonDataAccess.set).not.toHaveBeenCalled()
    expect(pendingDataChoices('acc-1')).toEqual([])
    // still "yes" where what it was then is not known: nothing written over it, the note stays (restore holds it back)
    local = null
    note('acc-1', X, { 'p-tally': false })
    local = { [SX]: { tally: true } }
    putFail = { status: 400, error: 'market_subscription_choice_invalid' }
    await replayDataChoices('acc-1')
    expect(needsGrantReview(SX, 'tally')).toBe(true)
    expect(pendingDataChoices('acc-1')).toHaveLength(0)
  })

  it('B P1 the notes can\'t be read: nothing is sent or cleared over them; restore holds every add-on back once and sets them aside (the next round goes ahead); a new note sets them aside too, never overwrites them', async () => {
    const KEY = 'forsion.addonDataAccessPending.v1'
    const aside = () => Object.keys(localStorage).filter((k) => k.startsWith(`${KEY}.unreadable.`)).map((k) => localStorage.getItem(k))
    for (const broken of ['{ "acc-1": { broken', '[]', '{ "acc-1": 5 }']) {
      localStorage.clear(); calls = []
      localStorage.setItem(KEY, broken)
      await replayDataChoices('acc-1')
      expect(calls).toEqual([])
      expect(() => clearPendingDataChoice('acc-1', X)).toThrow()
      expect(localStorage.getItem(KEY)).toBe(broken)
      const e = env({ items: [sub('a1')] })
      e.replayPending = async () => {}
      const out = await restoreSubscriptions(e)
      expect(e.installs).toEqual([])
      expect(out?.skipped.a1).toBe('data-access')
      expect(aside()).toEqual([broken])
      expect(localStorage.getItem(KEY)).toBeNull()
      expect((await restoreSubscriptions(e))?.installed).toEqual(['a1'])
      // a new note over notes that can't be read: set aside the same way first
      localStorage.setItem(KEY, broken)
      took({ 'p-tally': false })
      expect(aside()).toEqual([broken, broken])
      expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([X])
    }
  })

  it('a "no" whose save here failed while this device\'s choices could not be read, and whose PUT failed: once they read "yes" again, the "no" still goes (restore holds it back until then)', async () => {
    local = null
    note('acc-1', X, { 'p-tally': false }) // nothing known here then
    local = { [SX]: { tally: true } } // readable again: the old "yes"
    putFail = { status: 503 }
    const e = env({ items: [sub(X)] })
    e.replayPending = replayDataChoices
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(out?.skipped[X]).toBe('data-access')
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
    putFail = null
    await replayDataChoices('acc-1')
    expect(cell).toEqual({ 'p-tally': false })
    expect(pendingDataChoices('acc-1')).toEqual([])
    // a "yes" noted with nothing known here then: not sent once this device says "no"
    cell = {}
    local = null
    note('acc-1', X, { 'p-tally': true })
    local = { [SX]: { tally: false } }
    await replayDataChoices('acc-1')
    expect(cell).toEqual({})
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('a refusal about one item does not hold up the notes after it; one not about the item (switch off, 5xx) stops the round, every note kept', async () => {
    const Y = '00000000-0000-4000-8000-0000000000b2', Z = '00000000-0000-4000-8000-0000000000b3'
    const cells: Record<string, Record<string, boolean>> = { [X]: {}, [Y]: {}, [Z]: {} }
    const fail: Record<string, { status: number; error: string } | undefined> = {}
    ;(window as any).tangu.cloudFetch = vi.fn(async (req: { path: string; method?: string; body?: any }) => {
      calls.push(req)
      const id = decodeURIComponent(/items\/([^/]+)\/subscription/.exec(req.path)?.[1] ?? '')
      if (req.method === 'PUT') {
        const f = fail[id]
        if (f) return { status: f.status, json: { error: f.error } }
        cells[id] = { ...req.body.dataAccess }
        return { status: 200, json: {} }
      }
      return { status: 200, json: { limit: 500, items: Object.entries(cells).map(([itemId, c]) => listItem(itemId, c)) } }
    })
    const noted = () => pendingDataChoices('acc-1').map((p) => p.itemId)
    for (const id of [X, Y, Z]) took({ 'p-tally': false }, {}, id)
    // X is gone from the Store (dropped); Y's original is closed for now (kept); Z still goes
    fail[X] = { status: 404, error: 'market_not_found' }
    fail[Y] = { status: 400, error: 'market_subscription_parent_closed' }
    await replayDataChoices('acc-1')
    expect(cells[Z]).toEqual({ 'p-tally': false })
    expect(noted()).toEqual([Y])
    // the Store's add-on switch is off (also a 404) or it is busy: nothing after the first is tried, every note stays
    took({ 'p-tally': true }, {}, Z)
    for (const f of [{ status: 404, error: 'market_addon_disabled' }, { status: 503, error: 'x' }]) {
      fail[Y] = f
      const before = calls.filter((c) => c.method === 'PUT').length
      await replayDataChoices('acc-1')
      expect(calls.filter((c) => c.method === 'PUT').length - before).toBe(1)
      expect(noted()).toEqual([Y, Z])
    }
    expect(cells[Z]).toEqual({ 'p-tally': false })
  })

  it('a restore round does not install an add-on whose choice is still noted after the replay (its account cell is not that choice yet)', async () => {
    const e = env({ items: [sub('a1'), sub('a2')] })
    e.replayPending = vi.fn(async () => {}) // did not land
    note('acc-1', 'a1', { 'p-tally': false })
    note('acc-2', 'a2', { 'p-tally': false }) // another account's note: not this round's business
    const out = await restoreSubscriptions(e)
    expect(e.installs).toEqual(['a2'])
    expect(out?.skipped.a1).toBe('data-access')
    // landed next time: installed from the account's cell
    e.replayPending = vi.fn(async (account: string) => { for (const p of pendingDataChoices(account)) clearPendingDataChoice(account, p.itemId) })
    expect((await restoreSubscriptions(e))?.installed).toEqual(['a1'])
  })

  it('the account changes between reading its cell and the PUT: not sent', async () => {
    took({ 'p-tally': false })
    const fetch = (window as any).tangu.cloudFetch
    ;(window as any).tangu.cloudFetch = vi.fn(async (req: { path: string; method?: string; body?: any }) => { const r = await fetch(req); if (req.method !== 'PUT') who = 'acc-2'; return r })
    await replayDataChoices('acc-1')
    expect(puts()).toEqual([])
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
  })

  it('关态 / 没有记录:一个请求、一次 IPC 都不发', async () => {
    const t = (window as any).tangu
    await replayDataChoices('acc-1')
    expect(t.cloudFetch).not.toHaveBeenCalled()
    expect(t.authStatus).not.toHaveBeenCalled()
    took({ 'p-tally': false })
    setAddonsEnabledForTest(false)
    await replayDataChoices('acc-1')
    expect(t.cloudFetch).not.toHaveBeenCalled()
    expect(t.authStatus).not.toHaveBeenCalled()
    expect(t.addonDataAccess.get).not.toHaveBeenCalled()
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
  })

  it('a restore round sends what is noted before it reads the list (the list then carries it); the live round is wired to it', async () => {
    const order: string[] = []
    const e = env({ items: [] })
    e.replayPending = vi.fn(async (account: string) => { order.push(`replay ${account}`) })
    const list = e.list
    e.list = async () => { order.push('list'); return list() }
    await restoreSubscriptions(e)
    expect(order).toEqual(['replay acc-1', 'list'])
    expect(liveEnv().replayPending).toBe(replayDataChoices)
  })

  it('G ⑯ a read of the notes that throws = not known: restore installs none of them, nothing is set aside or cleared; the next read goes on as usual', async () => {
    const KEY = 'forsion.addonDataAccessPending.v1'
    took({ 'p-tally': false }, { 'p-tally': true })
    const raw = localStorage.getItem(KEY)
    const get = localStorage.getItem.bind(localStorage)
    let throws = 1 // only the first read throws: the read right after it (setting them aside) would work
    const spy = vi.spyOn(localStorage, 'getItem').mockImplementation((k: string) => { if (k === KEY && throws > 0) { throws--; throw new Error('storage busy') } return get(k) })
    const e = env({ items: [sub(X)] })
    e.replayPending = async () => {}
    const out = await restoreSubscriptions(e)
    spy.mockRestore()
    expect(e.installs).toEqual([]) // negative control: the thrown read taken as "nothing noted" → installed from the account's answer
    expect(out?.skipped[X]).toBe('data-access')
    expect(localStorage.getItem(KEY)).toBe(raw)
    expect(Object.keys(localStorage).filter((k) => k.startsWith(`${KEY}.unreadable.`))).toEqual([])
    expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([X])
  })

  it('G ⑯ a new note while a read of the notes throws: nothing is written over them', async () => {
    const KEY = 'forsion.addonDataAccessPending.v1'
    const Y = '00000000-0000-4000-8000-0000000000b2'
    took({ 'p-tally': false }, { 'p-tally': true })
    const raw = localStorage.getItem(KEY)
    const get = localStorage.getItem.bind(localStorage)
    let throws = 1
    const spy = vi.spyOn(localStorage, 'getItem').mockImplementation((k: string) => { if (k === KEY && throws > 0) { throws--; throw new Error('storage busy') } return get(k) })
    expect(() => took({ 'p-tally': true }, {}, Y)).toThrow()
    spy.mockRestore()
    expect(localStorage.getItem(KEY)).toBe(raw) // negative control: the thrown read taken as empty → written over with only the new one
    expect(Object.keys(localStorage).filter((k) => k.startsWith(`${KEY}.unreadable.`))).toEqual([])
  })

  it('G 11 a noted "yes" this device can\'t check (its choices stay unreadable): held back a few rounds, then installed without writing anything for that original here (Settings shows "Your call"); the note stays', async () => {
    took({ 'p-tally': true })
    local = null // this device's choices can't be read from now on: the replay can never tell, the note stays
    const e = env({ items: [sub(X, { dataAccess: { 'p-tally': true } })] })
    e.replayPending = replayDataChoices
    const writes: unknown[] = []
    e.setDataAccess = vi.fn(async (_a: string, patch: Record<string, boolean | null>) => { writes.push(patch) })
    e.localDataAccess = async () => null
    for (let i = 0; i < 3; i++) expect((await restoreSubscriptions(e))?.skipped[X]).toBe('data-access')
    const out = await restoreSubscriptions(e)
    expect(out?.installed).toEqual([X]) // negative control: held back every round, for ever
    expect(writes).toEqual([{}])
    expect(pendingDataChoices('acc-1').map((p) => p.itemId)).toEqual([X])
  })

  it('G2 A9 G 11 a noted "no" is never let go that way (its save here may have failed: holding it back is what keeps the old "yes" from being used)', async () => {
    took({ 'p-tally': false })
    // Another parent is noted while the first revocation is still waiting.
    took({ 'p-aux': true })
    local = null
    const e = env({ items: [sub(X, { dataAccess: { 'p-tally': true } })] })
    e.replayPending = replayDataChoices
    e.setDataAccess = vi.fn(async () => {})
    e.localDataAccess = async () => null
    for (let i = 0; i < 6; i++) expect((await restoreSubscriptions(e))?.skipped[X]).toBe('data-access')
    expect(e.installs).toEqual([])
  })
  it('G2 A1 binds the settings PUT to the deciding account and keeps its note on account_changed', async () => {
    resetAddonDataChoicesForTest()
    local![SX] = { tally: false }
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = vi.fn(async (r) => r.method === 'PUT' && r.expectAccountId === who ? { status: 0, error: 'account_changed' } : send(r))
    await pushDataAccess(X, SX, P, ['tally'], who).catch(() => {})
    expect(cell).toEqual({})
    expect(t.cloudFetch.mock.calls.filter(([r]: any[]) => r.method === 'PUT')).toEqual([[expect.objectContaining({ expectAccountId: who })]])
    expect(pendingDataChoices(who)[0]?.want).toEqual({ 'p-tally': false })
  })

  it('G2 A1 an unchecked success after switching accounts cannot settle the old note', async () => {
    took({ 'p-tally': false })
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = async (r: any) => { const ans = await send(r); if (r.method === 'PUT') who = 'acc-2'; return ans }
    await replayDataChoices(who)
    expect(puts()).toHaveLength(1)
    expect(pendingDataChoices('acc-1')).toHaveLength(1)
    expect(pendingDataChoices('acc-2')).toHaveLength(0)
  })

  it('G2 A1 an unchecked PUT cannot use a username as proof when accountId disappeared', async () => {
    took({ 'p-tally': false })
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = async (r: any) => {
      const reply = await send(r)
      if (r.method === 'PUT') t.authStatus = async () => ({ loggedIn: true, username: who })
      return reply
    }
    await replayDataChoices(who)
    expect(puts()).toHaveLength(1)
    expect(pendingDataChoices(who)).toHaveLength(1)
  })

  it('G2 B8 checked success is final even when the user switches after dispatch', async () => {
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = vi.fn(async (r) => { const ans = await send(r); if (r.method === 'PUT') who = 'acc-2'; return { ...ans, accountChecked: true } })
    expect(await sendNewDataChoice(who, X, { 'p-tally': false }, { parents: P, slug: SX, here: {} })).toBe(true)
    expect(t.cloudFetch.mock.calls.at(-1)[0].expectAccountId).toBe('acc-1')
    expect(pendingDataChoices('acc-1')).toEqual([])
  })

  it('G2 A2 while the PUT waits a new choice for another parent survives, only the sent parent leaves', async () => {
    resetAddonDataChoicesForTest()
    local![SX] = { aux: false }
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = async (r: any) => { if (r.method === 'PUT') took({ 'p-tally': false }); return send(r) }
    await pushDataAccess(X, SX, P, ['aux'], who)
    expect(pendingDataChoices(who).map((p) => p.want)).toEqual([{ 'p-tally': false }])
    expect(pendingDataChoices(who)[0]?.pkg).toEqual({ 'p-tally': 'tally' })
  })

  it('G2 A2 a same-parent reversal during a PUT is not acknowledged by the older PUT', async () => {
    resetAddonDataChoicesForTest()
    local![SX] = { aux: true }
    const t = window.tangu! as any
    const send = t.cloudFetch
    t.cloudFetch = async (r: any) => { if (r.method === 'PUT') { took({ 'p-tally': false }); took({ 'p-aux': false }) } return send(r) }
    await pushDataAccess(X, SX, P, ['aux'], who)
    expect(pendingDataChoices(who)[0]?.want).toEqual({ 'p-tally': false, 'p-aux': false })
  })

  it('G2 A3 unknown baselines fill only unanswered parents in either direction', async () => {
    cell = { 'p-tally': true, 'p-aux': false }
    local![SX] = { tally: false, aux: true, third: false }
    notePendingDataChoice(who, X, { 'p-tally': false, 'p-aux': true, 'p-third': false }, { parents: P, slug: SX, here: local![SX] }, { wasUnknown: true })
    await replayDataChoices(who)
    expect(cell).toEqual({ 'p-tally': true, 'p-aux': false, 'p-third': false })
    expect(local![SX].tally).toBe(false)
  })

  it('G2 A4 a readable choice with failed delivery never counts towards release', async () => {
    took({ 'p-tally': true })
    putFail = { status: 503 }
    const e = env({ items: [sub(X)], replayPending: replayDataChoices, localDataAccess: async () => ({ tally: true }) })
    for (let i = 0; i < 5; i++) await restoreSubscriptions(e)
    expect(e.installs).toEqual([])
    expect(pendingDataChoices(who)[0].holds).toBeUndefined()
  })

  it.each(['fits', 'write', 'unreadable'])('G2 A4/A9 a released yes cannot race a new no or a failed read at %s', async (stage) => {
    took({ 'p-aux': true })
    const e = env({ items: [sub(X, { dataAccess: { 'p-tally': true } })], replayPending: async () => {}, localDataAccess: async () => null })
    for (let i = 0; i < 3; i++) await restoreSubscriptions(e)
    const revoke = () => note(who, X, { 'p-tally': false })
    e.fits = async () => {
      if (stage === 'fits') revoke()
      if (stage === 'unreadable') {
        const get = localStorage.getItem.bind(localStorage)
        vi.spyOn(localStorage, 'getItem').mockImplementation((k) => { if (k === 'forsion.addonDataAccessPending.v1') throw Error(); return get(k) })
      }
      return true
    }
    e.localDataAccess = async () => ({})
    e.setDataAccess = vi.fn(async () => { if (stage === 'write') revoke() })
    const out = await restoreSubscriptions(e)
    expect(out?.skipped[X]).toBe('data-access')
    if (stage !== 'write') expect(e.setDataAccess).not.toHaveBeenCalled()
    expect(e.installs).toEqual([])
  })

  it('G2 A8 storage getter throwing blocks restore', async () => {
    const e = env({ items: [sub(X)], replayPending: replayDataChoices })
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('storage denied') } })
    try { expect((await restoreSubscriptions(e))?.skipped[X]).toBe('data-access') }
    finally { if (desc) Object.defineProperty(globalThis, 'localStorage', desc); else Reflect.deleteProperty(globalThis, 'localStorage') }
  })

  it('G3 C3 a refused revocation with no receipt is held before restore', async () => {
    cell = { 'p-tally': true }
    local![SX] = { tally: true }
    note(who, X, { 'p-tally': false }, cell)
    putFail = { status: 404 }
    await replayDataChoices(who)
    expect(window.tangu!.addonDataAccess!.hold).toHaveBeenCalledExactlyOnceWith(SX, 'tally', undefined)
    expect(pendingDataChoices(who)).toEqual([])
    expect(needsGrantReview(SX, 'tally')).toBe(true)
    const e = env({ items: [sub(X, { dataAccess: cell })], replayPending: replayDataChoices,
      localDataAccess: async () => local![SX], setDataAccess: vi.fn(async () => {}) })
    await restoreSubscriptions(e)
    expect(e.setDataAccess).toHaveBeenCalledWith(SX, {})
    expect(puts()).toHaveLength(1)
  })

  it('G3 C3 a lost hold receipt keeps the affected generation until the next read', async () => {
    local![SX] = { tally: true, aux: true }
    note(who, X, { 'p-tally': false, 'p-aux': false })
    putFail = { status: 404 }
    vi.mocked(window.tangu!.addonDataAccess!.hold).mockRejectedValueOnce(Error('unreadable'))
    await expect(replayDataChoices(who)).rejects.toThrow('unreadable')
    expect(pendingDataChoices(who)[0]?.want).toEqual({ 'p-tally': false, 'p-aux': false })
    await replayDataChoices(who)
    expect(needsGrantReview(SX, 'aux')).toBe(true)
    expect(needsGrantReview(SX, 'tally')).toBe(true)
    expect(pendingDataChoices(who)).toEqual([])
  })

  describe('A4', () => {
    const digest = 'ft1:' + 'a'.repeat(64)
    let caps: unknown
    let subscriptionId: string | undefined
    let pack: string | null
    let response: () => unknown
    beforeEach(() => {
      resetAddonDataChoicesForTest()
      caps = ['other', 'grant-patch']
      subscriptionId = 'original'
      pack = digest
      response = () => ({ status: 200, json: { dataAccess: { 'p-tally': true, 'p-aux': true } } })
      ;(window.tangu as any).cloudFetch = async (req: any) => {
        calls.push(req)
        if (req.method === 'PUT') return response()
        return { status: 200, json: { caps, items: cell ? [{ ...listItem(X, cell), subscriptionId, digest: pack }] : [] } }
      }
    })
    afterEach(() => resetAddonDataChoicesForTest())

    it.each(['grant', 'seen'])('R2-4 a failed capability read sends no %s write', async (action) => {
      const { setCollectionSeen } = await import('./marketCollections')
      caps = ['grant-patch', 'seen-delta']
      await listSubscriptions()
      const t = window.tangu as any, fetch = t.cloudFetch
      t.cloudFetch = async (req: any) => req.method === 'GET' ? { status: 503 } : fetch(req)
      await listSubscriptions().catch(() => {})
      if (action === 'grant') await subscribeAddon(X, { 'p-tally': true }, who, digest).catch(() => {})
      else await setCollectionSeen('kit', ['old', X], who, { add: [X] }).catch(() => {})
      expect(puts()).toEqual([])
    })

    it('R2-4 a rollback at the same address is detected before sending new fields', async () => {
      const { setCollectionSeen } = await import('./marketCollections')
      caps = ['grant-patch', 'seen-delta']
      await listSubscriptions()
      caps = undefined
      await subscribeAddon(X, { 'p-tally': true }, who, digest)
      await setCollectionSeen('kit', [X], who, { add: [X] })
      expect(puts()).toEqual([{ dataAccess: { 'p-tally': true } }, { seen: [X] }])
    })

    it('R2-5 preserves the unidentified choice until explicit confirmation, independently of its sibling', async () => {
      local![SX] = { tally: true, aux: false }
      const ctx = { parents: P, slug: SX, here: local![SX], digest }
      await sendNewDataChoice(who, X, { 'p-tally': true }, ctx, async () => { throw Error('offline') })
      notePendingDataChoice(who, X, { 'p-aux': false }, { ...ctx, subscriptionId })
      await replayDataChoices(who)
      await replayDataChoices(who)
      expect(puts().map((x) => x.dataAccessPatch)).toEqual([{ 'p-aux': false }])
      expect(pendingDataChoices(who)).toEqual([])
      expect(needsGrantReview(SX, 'tally')).toBe(true)
      local![SX].tally = true
      ;(window as any).tangu.addonDataAccess.get.mockResolvedValue({ ok: true, choices: local })
      notePendingDataChoice(who, X, { 'p-tally': true }, { ...ctx, subscriptionId })
      await replayDataChoices(who)
      expect(puts()[1].expect.subscriptionId).toBe(subscriptionId)
      expect(pendingDataChoices(who)).toEqual([])
    })

    it('R2-6 a late checked 409 can settle only the dispatching account', async () => {
      local![SX] = { tally: true }
      notePendingDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId, revision: 'A' })
      response = () => {
        who = 'acc-2'
        vi.mocked(window.tangu!.addonDataAccess!.hold).mockResolvedValue({ ok: true, outcome: 'newer', choices: local })
        local![SX] = { tally: true }
        notePendingDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId, revision: 'B' })
        return { status: 409, accountChecked: true, json: { error: 'market_stale', reason: 'replaced' } }
      }
      await replayDataChoices(who)
      expect(local![SX]).toEqual({ tally: true })
      expect(needsGrantReview(SX, 'tally')).toBe(false)
      expect(pendingDataChoices('acc-1')).toEqual([])
      expect(pendingDataChoices('acc-2')).toHaveLength(1)
    })

    it('R2-6 a delayed closure uses the original receipt, including after a local-only retry', async () => {
      local![SX] = { tally: true }
      notePendingDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId, revision: 'first' })
      response = () => ({ status: 409, json: { error: 'market_stale', reason: 'replaced' } })
      const clear = vi.fn().mockRejectedValueOnce(Error('unwritable')).mockResolvedValue({ ok: true, outcome: 'newer', choices: local })
      window.tangu!.addonDataAccess!.hold = clear
      await expect(replayDataChoices(who)).rejects.toThrow('unwritable')
      expect(pendingDataChoices(who)).toHaveLength(1)
      expect(clear).toHaveBeenCalledExactlyOnceWith(SX, 'tally', 'first')
      who = 'acc-2'
      await replayDataChoices(who)
      expect(clear).toHaveBeenCalledTimes(1)
      who = 'acc-1'
      await replayDataChoices(who)
      expect(clear).toHaveBeenCalledTimes(2)
      expect(clear).toHaveBeenLastCalledWith(SX, 'tally', 'first')
      expect(needsGrantReview(SX, 'tally')).toBe(false)
      expect(puts()).toHaveLength(2)
    })

    it('R2-4 a server change during the capability read aborts the write', async () => {
      const t = window.tangu as any, fetch = t.cloudFetch
      let server = 'one'
      t.authStatus = async () => ({ loggedIn: true, accountId: who, cloudUrl: server })
      t.cloudFetch = async (r: any) => { server = 'two'; return fetch(r) }
      await expect(subscribeAddon(X, { 'p-tally': true }, who, digest)).rejects.toMatchObject({ code: 'account_changed' })
      expect(puts()).toEqual([])
    })

    it.each(['local', 'review'])('I8 migrates a legacy %s note into a disk hold without sending', async (disposition) => {
      local![SX] = { tally: true }
      const n = note(who, X, { 'p-tally': false })
      localStorage.setItem('forsion.addonDataAccessPending.v1', JSON.stringify({ [who]: { [X]: { ...n, disposition } } }))
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(needsGrantReview(SX, 'tally')).toBe(true)
      expect(pendingDataChoices(who)).toEqual([])
    })

    it('R2-1 a switch after the GET cannot queue a mismatched installed digest', async () => {
      local![SX] = { tally: true }
      const t = window.tangu as any
      t.authStatus.mockResolvedValueOnce({ loggedIn: true, accountId: who })
        .mockResolvedValueOnce({ loggedIn: true, accountId: who })
        .mockResolvedValueOnce({ loggedIn: true, accountId: 'other' })
      await pushDataAccess(X, SX, P, ['tally'], who, {
        value: true, installedDigest: 'older', sub: sub(X, { digest, subscriptionId }),
      }).catch(() => {})
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(needsGrantReview(SX, 'tally')).toBe(true)
    })

    it('R2-9 invalid choices stop network retries even with an unreadable local baseline', async () => {
      local![SX] = { tally: true }
      notePendingDataChoice(who, X, { 'p-tally': false }, { parents: P, slug: SX, here: null, digest, subscriptionId })
      response = () => ({ status: 400, json: { error: 'market_subscription_choice_invalid' } })
      await replayDataChoices(who)
      await replayDataChoices(who)
      expect(puts()).toHaveLength(1)
      expect(pendingDataChoices(who)).toEqual([])
      expect(needsGrantReview(SX, 'tally')).toBe(true)
      local![SX].tally = false
      await replayDataChoices(who)
      expect(puts()).toHaveLength(1)
      expect(pendingDataChoices(who)).toEqual([])
    })

    const pushReviewed = () => pushDataAccess(X, SX, P, ['tally'], who, {
      value: local![SX].tally, revision: 'original-write', installedDigest: digest,
      sub: sub(X, { digest, subscriptionId: Array.isArray(caps) && caps.includes('grant-patch') ? subscriptionId : undefined, dataAccess: cell ?? {} }),
    })

    it('patches only the changed parent and preserves false in the expectation', async () => {
      local![SX] = { tally: true, aux: false }
      cell = { 'p-tally': false, 'p-aux': true }
      await pushReviewed()
      expect(puts()).toEqual([{ ifSubscribed: true, dataAccessPatch: { 'p-tally': true }, expect: { subscriptionId, dataAccess: { 'p-tally': false }, digest } }])
    })

    it('replays only the pending change with null for no answer and retains it on 503 and network failure', async () => {
      cell = { 'p-aux': true }
      local![SX] = { tally: false }
      notePendingDataChoice(who, X, { 'p-tally': false }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId })
      response = () => { throw Error('offline') }
      await replayDataChoices(who)
      expect(pendingDataChoices(who)).toHaveLength(1)
      response = () => ({ status: 503 })
      await replayDataChoices(who)
      expect(pendingDataChoices(who)).toHaveLength(1)
      response = () => ({ status: 200, json: { dataAccess: { 'p-tally': false, 'p-aux': true } } })
      await replayDataChoices(who)
      expect(puts()).toEqual(Array(3).fill({ ifSubscribed: true, dataAccessPatch: { 'p-tally': false }, expect: { subscriptionId, dataAccess: { 'p-tally': null }, digest } }))
      expect(pendingDataChoices(who)).toEqual([])
    })

    it.each(['not_subscribed', 'changed', 'replaced'])('settles %s without replaying or touching an unrelated parent', async (reason) => {
      local![SX] = { tally: true, aux: true }
      response = () => ({ status: 409, json: { error: 'market_stale', reason, values: { dataAccess: { 'p-tally': false }, digest } } })
      await pushReviewed().catch(() => {})
      await replayDataChoices(who)
      expect(puts()).toHaveLength(1)
      expect(puts()[0].ifSubscribed).toBe(true)
      expect(pendingDataChoices(who)).toEqual([])
      expect(local![SX]).toEqual(reason === 'not_subscribed' ? { tally: true, aux: true } : { aux: true })
    })

    it('never rebinds a failed grant to a later digest, even after another parent joins the note', async () => {
      local![SX] = { tally: true }
      response = () => ({ status: 503 })
      await pushReviewed().catch(() => {})
      pack = 'ft1:' + 'b'.repeat(64)
      local![SX].aux = false
      notePendingDataChoice(who, X, { 'p-aux': false }, { parents: P, slug: SX, here: local![SX], digest: pack, subscriptionId })
      response = () => ({ status: 200, json: { dataAccess: { 'p-aux': false } } })
      await replayDataChoices(who)
      expect(puts()[1]).toEqual({ ifSubscribed: true, dataAccessPatch: { 'p-aux': false }, expect: { subscriptionId, dataAccess: { 'p-aux': null }, digest: pack } })
      expect(local![SX]).toEqual({ aux: false })
      expect(pendingDataChoices(who)).toEqual([])
    })

    it('does not transfer a pending choice across unsubscribe and resubscribe with the same time and digest', async () => {
      local![SX] = { tally: true }
      response = () => ({ status: 503 })
      await pushReviewed().catch(() => {})
      expect.soft(pendingDataChoices(who)[0]).toMatchObject({ subscriptionId })
      subscriptionId = 'second'
      const conflict = vi.fn()
      await replayDataChoices(who, [X], conflict)
      expect(puts()).toHaveLength(1)
      expect(local![SX]).toEqual({ tally: true })
      expect(pendingDataChoices(who)).toEqual([])
      expect(conflict).toHaveBeenCalledWith(expect.objectContaining({ reason: 'not_subscribed' }))
    })

    it('never fills in a missing original subscription id from a later GET', async () => {
      local![SX] = { tally: false }
      notePendingDataChoice(who, X, { 'p-tally': false }, { parents: P, slug: SX, here: local![SX], digest })
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(local![SX]).toEqual({ tally: false })
    })

    it('settles each subscription instance separately even when notes were merged', async () => {
      local![SX] = { tally: true, aux: false }
      notePendingDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId })
      subscriptionId = 'second'
      notePendingDataChoice(who, X, { 'p-aux': false }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId })
      await replayDataChoices(who)
      expect(puts()).toEqual([{ ifSubscribed: true, dataAccessPatch: { 'p-aux': false }, expect: { subscriptionId, dataAccess: { 'p-aux': null }, digest } }])
      expect(local![SX]).toEqual({ tally: true, aux: false })
      expect(pendingDataChoices(who)).toEqual([])
    })

    it('uses the replay GET even if a concurrent failed collection read clears cached caps', async () => {
      const { listSubscribedCollections } = await import('./marketCollections')
      local![SX] = { tally: true }
      notePendingDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId })
      subscriptionId = 'second'
      const t = window.tangu as any, fetch = t.cloudFetch
      t.cloudFetch = async (req: any) => req.path.endsWith('/collections') ? { status: 503 } : fetch(req)
      t.addonDataAccess.get.mockImplementationOnce(async () => {
        await listSubscribedCollections().catch(() => {})
        return { ok: true, choices: local }
      })
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(pendingDataChoices(who)).toEqual([])
      expect(local![SX]).toEqual({ tally: true })
    })

    it('holds after recovery when the post-subscription GET failed before an ID was known', async () => {
      local![SX] = { tally: true }
      await listSubscriptions()
      const t = window.tangu as any, fetch = t.cloudFetch
      t.cloudFetch = async () => ({ status: 503 })
      await sendNewDataChoice(who, X, { 'p-tally': true }, { parents: P, slug: SX, here: local![SX], digest })
      expect(pendingDataChoices(who)).toHaveLength(1)
      t.cloudFetch = fetch
      subscriptionId = 'second'
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(needsGrantReview(SX, 'tally')).toBe(true)
    })

    it('does not collapse different instances or clear a later one when note timestamps coincide', () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1234)
      const random = vi.spyOn(Math, 'random').mockReturnValue(0)
      try {
        const save = (id: string, subscriptionId: string) => notePendingDataChoice(who, X, { [id]: true }, { parents: P, slug: SX, here: {}, digest, subscriptionId })
        const first = save('p-tally', 'first')
        save('p-aux', 'second')
        const third = save('p-third', 'second')
        clearPendingDataChoice(who, X, third)
        expect.soft(pendingDataChoices(who)[0]?.parts?.['p-aux']?.subscriptionId).toBe('second')
        save('p-tally', 'second')
        clearPendingDataChoice(who, X, first)
        expect(pendingDataChoices(who)[0]?.want).toEqual({ 'p-tally': true, 'p-aux': true })
      } finally { clock.mockRestore(); random.mockRestore() }
    })

    it('never retries an unbound legacy yes against the current release', async () => {
      took({ 'p-tally': true })
      await replayDataChoices(who)
      expect(puts()).toEqual([])
      expect(local![SX]).toEqual({})
      expect(needsGrantReview(SX, 'tally')).toBe(true)
      expect(pendingDataChoices(who)).toHaveLength(0)
    })

    it('only settles the parents in the rejected patch, with local-only retry if closing the gate fails', async () => {
      local![SX] = { tally: true, aux: true }
      cell = { 'p-tally': true }
      notePendingDataChoice(who, X, { 'p-tally': true, 'p-aux': true }, { parents: P, slug: SX, here: local![SX], digest, subscriptionId, revision: 'receipt' })
      response = () => ({ status: 409, json: { error: 'market_stale', reason: 'changed', values: { dataAccess: { 'p-aux': false }, digest } } })
      setFails = true
      await expect(replayDataChoices(who)).rejects.toThrow('rename failed')
      expect(pendingDataChoices(who)[0]?.want).toEqual({ 'p-aux': true })
      setFails = false
      await replayDataChoices(who)
      expect(local![SX]).toEqual({ tally: true })
      expect(puts()).toHaveLength(2)
    })

    it('a concurrent lists request cannot downgrade a patch while still pending', async () => {
      const { listSubscribedCollections } = await import('./marketCollections')
      local![SX] = { tally: true }
      const t = window.tangu as any, fetch = t.cloudFetch
      let release!: () => void, start!: () => void
      const started = new Promise<void>((resolve) => { start = resolve })
      t.cloudFetch = async (req: any) => {
        if (req.path === '/market/subscriptions') {
          void listSubscribedCollections()
          await started
        }
        if (req.path === '/market/subscriptions/collections') {
          await new Promise<void>((resolve) => { release = resolve; start() })
        }
        return fetch(req)
      }
      await pushReviewed()
      release()
      expect(puts()[0].ifSubscribed).toBe(true)
    })

    it('does not replay a grant without a verifiable digest', async () => {
      pack = null
      took({ 'p-tally': true })
      await replayDataChoices(who)
      expect(puts()).toEqual([])
    })

    it('rechecks caps after an account switch or failed read and rejects malformed capabilities', async () => {
      const { listSubscribedCollections } = await import('./marketCollections')
      const send = () => sendNewDataChoice(who, X, { 'p-tally': false }, { parents: P, slug: SX, here: {}, digest })
      await listSubscribedCollections()
      await send()
      expect.soft(puts()[0]).toEqual({ ifSubscribed: true, dataAccessPatch: { 'p-tally': false }, expect: { subscriptionId, dataAccess: { 'p-tally': null }, digest } })
      who = 'acc-2'
      await send()
      who = 'acc-1'
      await send()
      await listSubscriptions()
      const t = window.tangu as any, fetch = t.cloudFetch
      t.cloudFetch = async () => ({ status: 503 })
      await listSubscriptions().catch(() => {})
      t.cloudFetch = fetch
      await send()
      expect(puts().map((r) => r.ifSubscribed)).toEqual([true, true, true, true])
      caps = 'grant-patch'
      await expect(listSubscriptions()).rejects.toMatchObject({ code: 'bad_answer' })
      expect(await send()).toBe(false)
      for (caps of [['seen-delta'], undefined]) await send()
      expect(puts().slice(4).map((r) => JSON.stringify(r))).toEqual(Array(2).fill('{"dataAccess":{"p-tally":false}}'))
    })

    it('keeps legacy retries byte for byte when an ID alone is present without caps', async () => {
      caps = undefined
      local![SX] = { tally: true }
      cell = { 'p-aux': false }
      response = () => ({ status: 503 })
      await pushReviewed().catch(() => {})
      await replayDataChoices(who)
      expect(puts().map((r) => JSON.stringify(r))).toEqual([
        '{"dataAccess":{"p-tally":true,"p-aux":false}}', '{"dataAccess":{"p-aux":false,"p-tally":true}}',
      ])
    })

    it('does not strip a saved instance condition if a later server lacks caps', async () => {
      local![SX] = { tally: true }
      response = () => ({ status: 503 })
      await pushReviewed().catch(() => {})
      caps = undefined
      await replayDataChoices(who)
      expect(puts()).toHaveLength(1)
      expect(pendingDataChoices(who)[0]).toMatchObject({ subscriptionId })
    })

    it('keeps pre-A4 settings and replay request bodies byte for byte without caps', async () => {
      caps = undefined
      local![SX] = { tally: true }
      cell = { 'p-aux': false }
      await pushReviewed()
      took({ 'p-tally': false })
      await replayDataChoices(who)
      expect(puts().map((r) => JSON.stringify(r))).toEqual([
        '{"dataAccess":{"p-tally":true,"p-aux":false}}', '{"dataAccess":{"p-aux":false,"p-tally":false}}',
      ])
    })
  })

})

describe('A4 durable settlement', () => {
  const id = '00000000-0000-4000-8000-0000000000b1', slug = 'market-' + id
  const parents = [{ id: 'a', packageId: 'tally' }, { id: 'b', packageId: 'aux' }]
  const key = 'forsion.addonDataAccessPending.v1'
  const account = 'alice'
  const context = { parents, slug, digest: 'd', subscriptionId: 's', here: { tally: true } }
  const pending = () => pendingDataChoices(account)[0]
  let dir: string, who: string, db: import('../../../electron/addonDataAccess').AddonDataAccess
  let response: () => unknown
  const conflict = () => ({ status: 409, accountChecked: true, json: { error: 'market_stale', reason: 'replaced' } })
  let restart: () => Promise<void>
  let puts: number
  let revision: string | undefined
  const note = (v = true) => notePendingDataChoice(account, id, { a: v }, { ...context, revision })
  beforeEach(async () => {
    const { createAddonDataAccess } = await import('../../../electron/addonDataAccess')
    dir = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'grant-restart-'))
    setAddonsEnabledForTest(true)
    who = account
    response = conflict
    puts = 0
    restart = async () => {
      const raw = localStorage.getItem(key)
      localStorage.clear()
      if (raw) localStorage.setItem(key, raw)
      resetSubscriptionsForTest()
      resetAddonDataChoicesForTest()
      db = createAddonDataAccess({ home: () => dir })
      ;(window as any).tangu = {
        authStatus: async () => ({ loggedIn: true, accountId: who }),
        cloudFetch: async (r: any) => {
          if (r.method === 'PUT') { puts++; return response() }
          return { status: 200, json: { caps: ['grant-patch'], items: [{ itemId: id, subscriptionId: 's', digest: 'd', item: { id, addon: { parents } } }] } }
        },
        addonDataAccess: { get: db.read, set: db.update, hold: db.hold, confirm: db.confirm, onChanged: () => () => {} },
      }
      await loadAddonDataChoices()
    }
    await restart()
    const saved = await db.update(slug, { tally: true })
    revision = saved.ok ? saved.revision : undefined
    await restart()
  })
  afterEach(async () => {
    resetAddonDataChoicesForTest()
    ;(await import('node:fs')).rmSync(dir, { recursive: true, force: true })
  })

  it('I1 late checked 409 after switch closes the original grant on disk', async () => {
    note()
    response = () => { who = 'bob'; return conflict() }
    await replayDataChoices(account)
    await restart()
    expect(await db.grant(slug, 'tally')).toBeUndefined()
    expect(needsGrantReview(slug, 'tally')).toBe(true)
    expect(pending()).toBeUndefined()
  })

  it('I1 failed refusal plus replaced cannot inherit the old yes', async () => {
    note(false)
    await replayDataChoices(account)
    await restart()
    await db.update(slug, { tally: true })
    expect(await db.grant(slug, 'tally')).toBeUndefined()
    expect(needsGrantReview(slug, 'tally')).toBe(true)
  })

  it('I7 restore stops on a missing refusal acknowledgement even if the previous read worked', async () => {
    const e = env({ items: [sub(id, { dataAccess: { 'p-tally': false } })] })
    e.localDataAccess = async () => ({ tally: true })
    e.setDataAccess = liveEnv().setDataAccess
    const set = vi.fn(async () => ({ ok: false }))
    ;(window as any).tangu.addonDataAccess.set = set
    const result = await restoreSubscriptions(e)
    expect(set).toHaveBeenCalledWith(slug, { tally: false })
    expect(result?.skipped[id]).toBe('data-access')
    expect(e.installs).toEqual([])
  })

  it('I3 a rejected refusal cannot overwrite another account’s later yes', async () => {
    note(false)
    response = async () => {
      who = 'bob'
      await db.update(slug, { tally: true })
      return { status: 400, accountChecked: true, json: { error: 'market_subscription_choice_invalid' } }
    }
    await replayDataChoices(account)
    await restart()
    who = account
    await replayDataChoices(account)
    expect(await db.grant(slug, 'tally')).toBe(true)
    expect(pending()).toBeUndefined()
  })

  it('I4 an explicit subscription retires only the old parent generation', async () => {
    const { pendingConfirmation } = await import('./marketSubscriptions')
    note()
    notePendingDataChoice(account, id, { b: false }, { ...context, here: { aux: false } })
    notePendingDataChoice('bob', id, { a: false }, context)
    const finish = pendingConfirmation(account, id, parents, ['tally'])
    await db.confirm(slug, { tally: true }, ['tally'])
    finish()
    expect(pending().want).toEqual({ b: false })
    expect(pendingDataChoices('bob')[0].want).toEqual({ a: false })
    note()
    const late = pendingConfirmation(account, id, parents, ['tally'])
    note(false)
    late()
    expect(pending().want).toEqual({ a: false, b: false })
  })

  it('I4 a later decision made during the preflight survives an older confirmation', async () => {
    note()
    const before = pending()
    await expect(sendNewDataChoice(account, id, { a: true }, { ...context, before }, async () => {
      note(false)
      return { limit: 1, items: [] }
    })).rejects.toThrow()
    await restart()
    expect(pending().want).toEqual({ a: false })
    expect(puts).toBe(0)
  })

  it('I5 a failed GET waits for an A4 answer before holding an unbound choice', async () => {
    await sendNewDataChoice(account, id, { a: true }, { parents, slug, here: { tally: true }, digest: 'd', revision }, async () => { throw Error('offline') })
    await restart()
    expect(pending().want).toEqual({ a: true })
    expect(needsGrantReview(slug, 'tally')).toBe(false)
    await replayDataChoices(account)
    await restart()
    expect(pending()).toBeUndefined()
    expect(puts).toBe(0)
    expect(await db.grant(slug, 'tally')).toBeUndefined()
    expect(needsGrantReview(slug, 'tally')).toBe(true)
  })

  it('I5 a caps-less collection card cannot carry legacy writes to another server', async () => {
    const { prepareMarketCaps } = await import('./marketSubscriptions')
    const api = window.tangu as any
    let url = 'one'
    api.authStatus = async () => ({ loggedIn: true, accountId: who, cloudUrl: url })
    api.cloudFetch = vi.fn(async () => ({ status: 200, json: { items: [] } }))
    const card = await prepareMarketCaps(account)
    expect(card?.legacy).toBeTypeOf('function')
    url = 'two'
    await expect(sendNewDataChoice(account, id, { a: true }, context, card?.legacy)).rejects.toMatchObject({ code: 'account_changed' })
    expect(api.cloudFetch).toHaveBeenCalledTimes(1)
    expect(pending()).toBeUndefined()
  })

  it.each(['offline', 'bad', 'empty', 'patch'])('I5 a %s collection list cannot bypass a failed post-subscription read', async (kind) => {
    const { prepareMarketCaps } = await import('./marketSubscriptions')
    const api = window.tangu as any
    api.cloudFetch = vi.fn().mockResolvedValueOnce({
      status: kind === 'offline' ? 503 : 200,
      json: { items: [], caps: kind === 'bad' ? {} : kind === 'empty' ? [] : ['grant-patch'] },
    }).mockResolvedValue({ status: 503 })
    const card = await prepareMarketCaps(account)
    expect(card?.legacy).toBeUndefined()
    expect(await sendNewDataChoice(account, id, { a: true }, context, card?.legacy)).toBe(false)
    expect(api.cloudFetch.mock.calls.map(([req]: any[]) => req.method)).toEqual(['GET', 'GET'])
    expect(pending().want).toEqual({ a: true })
  })

  it('I5 a failed GET waits for capabilities then replays on a legacy server', async () => {
    await sendNewDataChoice(account, id, { a: true }, { parents, slug, here: { tally: true }, digest: 'd' }, async () => { throw Error('offline') })
    expect(needsGrantReview(slug, 'tally')).toBe(false)
    await restart()
    const requests: unknown[] = []
    ;(window as any).tangu.cloudFetch = async (r: any) => {
      requests.push([r.method, r.path, r.body])
      return { status: 200, json: { items: [{ itemId: id, item: { id, addon: { parents } }, dataAccess: { b: false } }] } }
    }
    await replayDataChoices(account)
    expect(requests).toEqual([['GET', '/market/subscriptions', undefined], ['PUT', '/market/items/' + id + '/subscription', { dataAccess: { b: false, a: true } }]])
    expect(pending()).toBeUndefined()
  })

  it('I8 no renderer review or local disposition survives settlement', async () => {
    note()
    await replayDataChoices(account)
    expect(Object.keys(localStorage).filter((k) => k.includes('GrantReview'))).toEqual([])
    expect(pending()).toBeUndefined()
    await restart()
    expect(needsGrantReview(slug, 'tally')).toBe(true)
  })

  for (const point of ['note', 'PUT', 'delete']) {
    for (const phase of ['before', 'after']) it(`I2 crash ${point} ${phase}`, async () => {
      await db.update(slug, { tally: false })
      const denied = () => notePendingDataChoice(account, id, { a: false }, { ...context, here: { tally: false } })
      if (point === 'note') {
        notePendingDataChoice(account, id, { b: false }, { ...context, here: { aux: false } })
        if (phase === 'before') {
          const fail = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('quota') })
          expect(denied).toThrow()
          fail.mockRestore()
        } else denied()
      } else {
        denied()
        if (point === 'PUT') {
          const remote: { a?: boolean } = {}
          response = () => {
            if (phase === 'before') throw Error('transport offline')
            remote.a = false
            throw Error('lost response')
          }
          await replayDataChoices(account)
          expect(puts).toBe(1)
          expect(remote).toEqual(phase === 'before' ? {} : { a: false })
        } else {
          response = () => ({ status: 200, json: {} })
          const fail = phase === 'before' ? vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => { throw Error('quota') }) : null
          const replay = replayDataChoices(account)
          if (fail) await expect(replay).rejects.toThrow()
          else await replay
          fail?.mockRestore()
        }
      }
      await restart()
      expect(await db.grant(slug, 'tally')).toBe(false)
      if (point === 'note') expect(pending().want).toEqual(phase === 'before' ? { b: false } : { b: false, a: false })
      else if (point === 'delete' && phase === 'after') expect(pending()).toBeUndefined()
      else expect(pending().want).toEqual({ a: false })
    })
  }

  for (const phase of ['before', 'after']) it(`I2 crash settlement ${phase}`, async () => {
    note(false)
    // Fail the IPC before the atomic write or lose its reply right after rename.
    ;(window as any).tangu.addonDataAccess.hold = async () => {
      if (phase === 'after') await db.hold(slug, 'tally', revision)
      throw Error('interrupted')
    }
    await expect(replayDataChoices(account)).rejects.toThrow()
    await restart()
    expect(pending().want).toEqual({ a: false })
    expect(await db.grant(slug, 'tally')).toBe(phase === 'before' ? true : undefined)
    expect(needsGrantReview(slug, 'tally')).toBe(phase === 'after')
    await replayDataChoices(account)
    await restart()
    expect(pending()).toBeUndefined()
    expect(await db.grant(slug, 'tally')).toBeUndefined()
    expect(needsGrantReview(slug, 'tally')).toBe(true)
    expect(puts).toBe(phase === 'after' ? 1 : 2)
  })

  it('I2 permanent 400 with failed queue deletion keeps the note and disk hold, never resends', async () => {
    note(false)
    response = () => ({ status: 400, json: { error: 'market_subscription_choice_invalid' } })
    const fail = vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => { throw Error('quota') })
    await expect(replayDataChoices(account)).rejects.toThrow()
    fail.mockRestore()
    await restart()
    expect(pending().want).toEqual({ a: false })
    expect(await db.grant(slug, 'tally')).toBeUndefined()
    await replayDataChoices(account)
    expect(puts).toBe(1)
    expect(pending()).toBeUndefined()
  })
})
