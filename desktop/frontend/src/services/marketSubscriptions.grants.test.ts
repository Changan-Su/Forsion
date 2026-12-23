// @vitest-environment happy-dom
import { readFileSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAddonDataAccess } from '../../../electron/addonDataAccess'
import { addonDataChoice, loadAddonDataChoices, readGrants, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { uninstallForsionPlugin } from '../components/pluginUninstall'
import { grantTestBridge, legacyTrace } from './grantTestBridge'
import {
  confirmGrant, liveEnv, resetSubscriptionsForTest, requireManualInstall, migrateGrantNotes, pushDataAccess, queueSetting, replayDataChoices, restoreSubscriptions, sendConfirmed,
  subscribeConfirmed, unsubscribeAndRemove, type Subscription,
} from './marketSubscriptions'

// Each case runs many grant file reads and writes in a row on libuv's pool (GRANT_IO_DELAY_MS=300: I3 and R22 take 6-8s):
// give a case room past vitest's 5s default, and each wait room past vi.waitFor's 1s default. A case that times out keeps
// running and flips the shared account under the next one (I7 then fails with account_changed).
vi.setConfig({ testTimeout: 30_000 })
const slow = { interval: 10, timeout: 8000 }
vi.mock('../components/pluginUninstall', () => ({ uninstallForsionPlugin: vi.fn(async () => true) }))
vi.mock('../amadeus/plugins/pluginStore', async (orig) => ({ ...(await orig<typeof import('../amadeus/plugins/pluginStore')>()), externalPluginsLoaded: () => true }))

const itemId = '00000000-0000-4000-8000-0000000000a1'
const slug = 'market-' + itemId
const parents = [{ id: 'p', packageId: 'tally' }, { id: 'q', packageId: 'other' }]
const caps = ['grant-patch']
const digest = 'ft1:' + '1'.repeat(64)
const subscription = {
  itemId, digest, subscriptionId: 's1', available: true, dataAccess: { p: true, q: true },
  item: { id: itemId, type: 'amadeus-plugin', installSlug: slug, addon: { parents } },
  install: { id: itemId, type: 'amadeus-plugin', installSlug: slug },
} as unknown as Subscription
const input = (want = false, account = 'A') => ({
  account, slug, itemId, parents, mode: 'install' as const, subscription, caps, initialData: subscription.dataAccess, data: { tally: want },
})
const V1 = 'forsion.addonDataAccessPending.v1'
const note = { itemId, slug, at: 1, want: { p: false }, was: { p: true }, here: { p: false }, pkg: { p: 'tally' } }
const record = async (account = 'A') => (await readGrants()).records[account]?.[slug]?.tally
const ok = { status: 200, json: {}, accountChecked: true }
const offline = { status: 503, json: {}, accountChecked: true }
const conflict = (reason: string, values?: unknown) => ({ status: 409, json: { error: 'market_stale', reason, values }, accountChecked: true })
const list = (modern = true) => ({ ...ok, json: { items: [subscription], ...(modern ? { caps } : {}) } })
type Request = { path: string; method: string; body?: any; expectAccountId?: string }
const answer = async (req: Request): Promise<any> => req.method === 'GET' ? list() : ok
const fetch = vi.fn(answer)
const puts = () => fetch.mock.calls.map(([r]) => r).filter((r) => r.method === 'PUT')
let account: string
let bridge: ReturnType<typeof grantTestBridge>
const open = () => createAddonDataAccess({ home: () => bridge.home })
const plugin = { id: slug, dir: slug, packageId: 'extra' } as AmadeusPlugin
async function confirmSetting(want = false, who = 'A', base = 'tally') {
  const saved = await confirmGrant({ account: who, slug, itemId, parents, mode: 'settings', data: { [base]: want } })
  const parent = parents.find((p) => p.packageId === base)!
  const queued = await queueSetting(who, slug, base, saved, parent.id, want)
  if (!queued) throw Error('setting was replaced')
  return queued
}
function restore() {
  const install = vi.fn(async () => ({ type: 'amadeus-plugin' }))
  const env = {
    ...liveEnv(), installed: async () => ({}), plugins: () => parents.map((p) => ({ id: p.packageId } as AmadeusPlugin)),
    fits: async () => true, install, after: async () => {}, say: () => {},
  }
  return { install, run: () => restoreSubscriptions(env) }
}
beforeEach(() => {
  account = 'A'
  fetch.mockReset().mockImplementation(answer) // no override or unused one-shot answer from the case before
  vi.mocked(uninstallForsionPlugin).mockClear()
  localStorage.clear()
  bridge = grantTestBridge()
  setAddonsEnabledForTest(true)
  usePluginStore.setState({ plugins: [plugin] })
  ;(window as any).tangu = { authStatus: async () => ({ loggedIn: true, accountId: account }), cloudFetch: fetch, addonDataAccess: bridge }
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAddonDataChoicesForTest(); resetSubscriptionsForTest()
  setAddonsEnabledForTest(undefined)
  delete (window as any).tangu
})

describe('grant delivery', () => {
  it('I2 r3-1 keeps a refusal after 503, then delivers false on the next replay', async () => {
    const c = input()
    fetch.mockResolvedValueOnce(offline)
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status: 503 })
    expect(await record()).toMatchObject({ state: 'send', want: false })
    expect(await open().grant(slug, 'tally')).toBe(false)
    let remote = true
    fetch.mockResolvedValueOnce(list()).mockImplementationOnce(async ({ body }) => { remote = body.dataAccessPatch.p; return ok })
    await replayDataChoices('A')
    expect(remote).toBe(false)
    expect(puts().map((r) => r.body)).toEqual(Array(2).fill({
      ifSubscribed: true, dataAccessPatch: { p: false }, expect: { subscriptionId: 's1', dataAccess: { p: true }, digest },
    }))
    expect(await record()).toBeUndefined()
  })

  it.each(['subscribe', 'install'] as const)('R2 R13 r3-2 %s replaces an unbound send before PUT and replay', async (mode) => {
    await confirmGrant({ ...input(), mode: 'collection', subscription: undefined })
    const c = { ...input(true), mode }
    const saved = await confirmGrant(c)
    let finish!: () => void
    fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(ok) }))
    const put = mode === 'subscribe' ? subscribeConfirmed('A', itemId, { p: true }, { slug, saved }) : sendConfirmed(c, saved)
    await vi.waitFor(() => expect(puts()).toHaveLength(1), slow)
    if (mode === 'subscribe') {
      expect(await record()).toBeUndefined()
      expect(puts()[0].body).toEqual({ dataAccess: { p: true } })
    } else expect(await record()).toMatchObject({ gen: 2, state: 'send', snap: { subscriptionId: 's1' } })
    const reads = bridge.get.mock.calls.length
    const replay = replayDataChoices('A')
    await vi.waitFor(() => expect(bridge.get.mock.calls.length).toBeGreaterThan(reads), slow)
    expect(await open().grant(slug, 'tally')).toBe(true)
    finish()
    await Promise.all([put, replay])
    expect(await record()).toBeUndefined()
    expect(await open().grant(slug, 'tally')).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('I3 R12 R14 r3-3 A refusal 503, B DELETE, C restore cannot grant until A settles', async () => {
    const c = input()
    fetch.mockResolvedValueOnce(offline)
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status: 503 })
    account = 'B'
    await unsubscribeAndRemove('B', itemId, slug, 'Extra')
    account = 'C'
    await restore().run()
    expect((await readGrants()).choices[slug]?.tally).toBeUndefined()
    expect(await bridge.update(slug, { tally: true }, { tally: null })).toEqual({ ok: false, reason: 'held' })
    expect(await open().grant(slug, 'tally')).toBe(false)
    expect(await record()).toMatchObject({ state: 'send', gen: 1 })
    account = 'A'
    await replayDataChoices('A')
    expect(puts()[1].body.dataAccessPatch).toEqual({ p: false })
    expect(await record()).toBeUndefined()
    account = 'C'
    localStorage.removeItem('forsion.addonSubscriptions.v1')
    await restore().run()
    expect(await open().grant(slug, 'tally')).toBe(true)
  })

  it('I7 r3-4 DELETE succeeds, rename fails, reports cleanup separately and uninstalls once', async () => {
    const io = { writeFile, rename }
    bridge = grantTestBridge({}, io)
    ;(window as any).tangu.addonDataAccess = bridge
    await confirmGrant(input(true))
    io.rename = async () => { throw new Error('rename') }
    const before = readFileSync(bridge.file())
    expect(await unsubscribeAndRemove('A', itemId, slug, 'Extra')).toEqual({ here: true, cleared: false, removed: true })
    expect(fetch.mock.calls[0][0].method).toBe('DELETE')
    expect(uninstallForsionPlugin).toHaveBeenCalledTimes(1)
    expect(readFileSync(bridge.file())).toEqual(before)
    expect(await open().grant(slug, 'tally')).toBe(true)
    expect(await record()).toMatchObject({ gen: 1 })
  })

  it('I4 late A 409 cannot mask B, old A sends are delivered as A', async () => {
    const c = { ...input(), data: { tally: false, other: false } }
    const saved = await confirmGrant(c)
    fetch.mockImplementationOnce(async () => {
      account = 'B'
      await confirmGrant({ ...input(true, 'B'), data: { tally: true, other: true } })
      return conflict('changed', { digest, dataAccess: { p: true } })
    })
    await expect(sendConfirmed(c, saved)).rejects.toMatchObject({ code: 'account_changed' })
    expect(await record()).toMatchObject({ state: 'review', gen: 1 })
    expect(await record('B')).toMatchObject({ state: 'send', gen: 2 })
    expect(await open().grant(slug, 'tally')).toBe(true)
    account = 'A'
    await replayDataChoices('A')
    expect(puts()[1]).toMatchObject({ expectAccountId: 'A', body: { dataAccessPatch: { q: false } } })
    expect((await readGrants()).records.A).toBeUndefined()
    expect(await open().grant(slug, 'other')).toBe(true)
  })

  it('R3 two revocations, one 409 does not block the other', async () => {
    const c = { ...input(), data: { tally: false, other: false } }
    fetch.mockResolvedValueOnce(conflict('replaced', { digest: 'other', dataAccess: { p: false } }))
    await sendConfirmed(c, await confirmGrant(c))
    expect(puts().map((r) => r.body.dataAccessPatch)).toEqual([{ p: false }, { q: false }])
    expect(await record()).toMatchObject({ state: 'review', reason: 'replaced' })
    expect((await readGrants()).records.A[slug].other).toBeUndefined()
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
  })

  it.each([conflict('not_subscribed'), conflict('changed', { digest, dataAccess: { p: false } }), ok])('I2 terminal %j clears only its own record', async (response) => {
    fetch.mockResolvedValueOnce(response)
    await sendConfirmed(input(), await confirmGrant(input()))
    expect(await record()).toBeUndefined()
    expect(await open().grant(slug, 'tally')).toBe(false)
  })

  it.each([0, 401, 408, 429, 500, 503])('I2 transient %s stops this round without losing either decision', async (status) => {
    const c = { ...input(), data: { tally: false, other: false } }
    fetch.mockResolvedValueOnce({ status, json: {} })
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status })
    expect(puts()).toHaveLength(1)
    expect(Object.keys((await readGrants()).records.A[slug])).toHaveLength(2)
  })

  it.each(['market_subscription_parent_closed', 'market_subscription_unavailable'])('I2 %s retains only that parent while the rest go through', async (error) => {
    const c = { ...input(), data: { tally: false, other: false } }
    fetch.mockResolvedValueOnce({ status: 400, json: { error }, accountChecked: true })
    await sendConfirmed(c, await confirmGrant(c))
    expect(puts()).toHaveLength(2)
    expect(await record()).toMatchObject({ state: 'send' })
    expect((await readGrants()).records.A[slug].other).toBeUndefined()
    await replayDataChoices('A')
    expect(await record()).toBeUndefined()
  })

  it('I2 a definitive rejection of a grant needs a new decision even on the old server', async () => {
    const c = { ...input(true), mode: 'collection' as const, subscription: undefined, caps: undefined }
    fetch.mockResolvedValueOnce({ status: 400, json: { error: 'market_subscription_choice_invalid' }, accountChecked: true })
    await sendConfirmed(c, await confirmGrant(c))
    expect(await record()).toMatchObject({ state: 'review', reason: 'legacy' })
    expect(await open().grant(slug, 'tally')).toBe(false)
    await replayDataChoices('A')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('R15 R17 collection patch without an instance is only sent once, then reviewed on replay', async () => {
    const c = { ...input(true), mode: 'collection' as const, subscription: undefined }
    fetch.mockResolvedValueOnce(offline)
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status: 503 })
    expect(puts()[0].body).toEqual({ ifSubscribed: true, dataAccessPatch: { p: true }, expect: { dataAccess: { p: null } } })
    expect(await record()).toMatchObject({ state: 'send', proto: 'patch' })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [] } })
    await replayDataChoices('A')
    expect(await record()).toMatchObject({ state: 'send', proto: 'patch' })
    await replayDataChoices('A')
    expect(puts()).toHaveLength(1)
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-instance' })
    expect(await open().grant(slug, 'tally')).toBe(false)
  })

  it('I4 an unchecked success from another session cannot settle the original record', async () => {
    fetch.mockImplementationOnce(async () => { account = 'B'; return { ...ok, accountChecked: false } })
    await expect(sendConfirmed(input(), await confirmGrant(input()))).rejects.toMatchObject({ code: 'account_changed' })
    expect(await record()).toMatchObject({ state: 'send' })
    expect(puts()[0].expectAccountId).toBe('A')
  })

  it('R5 an in-flight legacy GET loses to a concurrent whole-cell write and retries with a fresh sibling', async () => {
    await confirmGrant({ ...input(), caps: undefined })
    fetch.mockImplementationOnce(async () => {
      localStorage.setItem('forsion.addonDataAccessCellGen.v1', JSON.stringify({ [itemId]: 'newer' }))
      return list(false)
    })
    await replayDataChoices('A')
    expect(puts()).toEqual([])
    expect(await record()).toMatchObject({ state: 'send' })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: { p: true, q: false } }] } })
    await replayDataChoices('A')
    expect(puts()[0].body).toEqual({ dataAccess: { p: false, q: false } })
    expect(await record()).toBeUndefined()
  })

  it('R6 fill respects existing refusals, an unanswered sibling and a write error before install', async () => {
    await bridge.update(slug, { tally: false })
    const r = restore()
    vi.spyOn(bridge, 'fill').mockRejectedValueOnce(Error('rename'))
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    expect(await open().grant(slug, 'tally')).toBe(false)
    await r.run()
    expect(r.install).toHaveBeenCalledTimes(1)
    expect((await readGrants()).choices[slug]).toEqual({ tally: false, other: true })
  })

  it('R4 persists legacy was before an interrupted PUT, restart uses that exact baseline', async () => {
    const saved = await confirmSetting()
    fetch.mockResolvedValueOnce(list(false)).mockResolvedValueOnce(offline)
    await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toMatchObject({ status: 503 })
    expect((await open().read())).toMatchObject({ records: { A: { [slug]: { tally: { legacy: { was: true, wasUnknown: false } } } } } })
    ;(window as any).tangu.addonDataAccess = { ...open(), get: open().read }
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    expect(puts().map((r) => r.body)).toEqual(Array(2).fill({ dataAccess: { p: false, q: true } }))
  })
  it('R4 exit after settings GET and annotate, replay uses persisted was before the first PUT', async () => {
    const saved = await confirmSetting()
    fetch.mockResolvedValueOnce(list(false))
    let interrupted!: () => void
    const stopped = new Promise<void>((resolve) => { interrupted = resolve })
    bridge.get.mockImplementationOnce(bridge.read).mockImplementationOnce(async () => {
      interrupted()
      return new Promise<never>(() => {})
    })
    const run = pushDataAccess('A', slug, 'tally', saved, parents)
    await Promise.race([stopped, run.then(() => { throw Error('expected interruption') })])
    expect(puts()).toEqual([])
    expect(await open().read()).toMatchObject({ records: { A: { [slug]: { tally: { legacy: { was: true, wasUnknown: false } } } } } })
    resetSubscriptionsForTest()
    resetAddonDataChoicesForTest()
    ;(window as any).tangu.addonDataAccess = { ...open(), get: open().read }
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    expect(puts().map((r) => r.body)).toEqual([{ dataAccess: { p: false, q: true } }])
    expect(await record()).toBeUndefined()
  })
  it('R4 local ft1 mismatch requires review without a PUT', async () => {
    const saved = await confirmSetting(true)
    vi.spyOn(bridge, 'digest').mockResolvedValue('ft1:' + '2'.repeat(64))
    await pushDataAccess('A', slug, 'tally', saved, parents)
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-digest' })
    expect(await open().grant(slug, 'tally')).toBe(false)
    expect(puts()).toEqual([])
  })

  it('R22 does not bind a settings refusal to an unverified account response', async () => {
    const saved = await confirmSetting()
    const before = await record()
    fetch.mockImplementationOnce(async () => {
      account = 'B' // The transport picks B's token after A's preflight.
      const response = { status: 200, json: { caps, items: [{ ...subscription, subscriptionId: 'B-instance' }] } }
      account = 'A' // A pre/post authStatus comparison alone accepts this response.
      return response
    }).mockResolvedValueOnce(conflict('not_subscribed'))
    await pushDataAccess('A', slug, 'tally', saved, parents).catch(() => {})
    expect.soft(await record()).toEqual(before)
    expect.soft(puts()).toEqual([])
    expect(fetch.mock.calls[0][0]).toMatchObject({ method: 'GET', expectAccountId: 'A' })
    fetch.mockReset()
    fetch.mockResolvedValueOnce(list()).mockResolvedValueOnce(ok)
    await pushDataAccess('A', slug, 'tally', saved, parents)
    expect(puts()[0]).toMatchObject({
      expectAccountId: 'A', body: { dataAccessPatch: { p: false }, expect: { subscriptionId: 's1' } },
    })
    expect(await record()).toBeUndefined()

    const next = await confirmSetting()
    fetch.mockClear()
    const readAccount = window.tangu!.authStatus!
    window.tangu!.authStatus = vi.fn(readAccount)
      .mockImplementationOnce(readAccount)
      .mockImplementationOnce(async () => {
        account = 'B'
        return { loggedIn: true, accountId: account, username: null, cloudUrl: '', tokenSource: null }
      })
    await expect(pushDataAccess('A', slug, 'tally', next, parents)).rejects.toMatchObject({ code: 'account_changed' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await record()).toMatchObject({ state: 'send', want: false })
    expect(await open().grant(slug, 'tally')).toBe(false)
    account = 'A'
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    // The legacy baseline is unknown, so don't silently overwrite another
    // device. The refusal stays visible for a deliberate re-confirmation.
    expect(await record()).toMatchObject({ state: 'review', want: false })
    expect(puts()).toHaveLength(0)
    await pushDataAccess('A', slug, 'tally', await confirmSetting(), parents)
    expect(puts()[0].body.dataAccessPatch.p).toBe(false)
  })
  it('R4 queued replay uses the annotated snapshot after a settings 503', async () => {
    const saved = await confirmSetting()
    let resume!: () => void
    fetch.mockImplementationOnce(() => new Promise((resolve) => { resume = () => resolve(list()) })).mockResolvedValueOnce(offline)
    const first = pushDataAccess('A', slug, 'tally', saved, parents)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), slow)
    const replay = replayDataChoices('A')
    await vi.waitFor(() => expect(bridge.get).toHaveBeenCalledTimes(2), slow)
    resume()
    await expect(first).rejects.toMatchObject({ status: 503 })
    await replay
    expect(puts()).toHaveLength(2)
    expect(await record()).toBeUndefined()
  })
  it('R5 replacement while GET is in flight prevents dispatch', async () => {
    await confirmGrant(input())
    fetch.mockImplementationOnce(async () => { await confirmGrant(input(true)); return list() })
    await replayDataChoices('A')
    expect(puts()).toEqual([])
    expect(await record()).toMatchObject({ want: true, gen: 2 })
  })
  it('R6 restore from an earlier GET cannot fill false after a newer confirmation settles', async () => {
    fetch.mockImplementationOnce(async () => {
      await confirmGrant(input(true))
      await bridge.settle('A', slug, 'tally', 1, 'done')
      return { ...ok, json: { items: [{ ...subscription, dataAccess: { p: false } }] } }
    })
    await restore().run()
    expect(await open().grant(slug, 'tally')).toBe(true)
  })
  it('R7 late DELETE cannot erase a resubscription', async () => {
    await confirmGrant(input())
    fetch.mockImplementationOnce(async () => { await confirmGrant(input(true)); return ok })
    await unsubscribeAndRemove('A', itemId, slug, 'Extra')
    expect(await open().grant(slug, 'tally')).toBe(true)
    expect(await record()).toMatchObject({ gen: 2 })
  })
  it.each(['review', 'revoked'])('R8 legacy settings excludes a sibling grant now %s across accounts', async (why) => {
    await confirmGrant({ ...input(true), data: { other: true } })
    await bridge.settle('A', slug, 'other', 1, { review: 'changed' })
    account = 'B'
    const saved = await confirmSetting(false, 'B')
    if (why === 'revoked') await confirmSetting(false, 'B', 'other')
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await pushDataAccess('B', slug, 'tally', saved, parents)
    expect(puts()[0].body.dataAccess).toEqual(why === 'review' ? { p: false } : { p: false, q: false })
  })
  it('R17 collection confirm marks patch before dispatch and hides the unbound sibling on rollback', async () => {
    await confirmGrant({ ...input(true), mode: 'collection', subscription: undefined, initialData: {} })
    expect.soft(await record()).toMatchObject({ state: 'send', proto: 'patch' })
    const sibling = await confirmSetting(false, 'A', 'other')
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await pushDataAccess('A', slug, 'other', sibling, parents)
    expect(puts()[0].body).toEqual({ dataAccess: { q: false } })
  })
  it('I3 a decision during the last account check blocks automatic installation', async () => {
    const r = restore()
    const fill = bridge.fill
    vi.spyOn(bridge, 'fill').mockImplementationOnce(async (...args) => {
      const result = await fill(...args)
      ;(window as any).tangu.authStatus = async () => {
        await confirmGrant(input())
        return { loggedIn: true, accountId: 'A' }
      }
      return result
    })
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    expect(await record()).toMatchObject({ want: false })
  })
  it('R7 corrupt legacy text survives unsubscribe while valid file choices are cleared', async () => {
    await confirmGrant(input(true))
    localStorage.setItem(V1, '{')
    expect(await unsubscribeAndRemove('A', itemId, slug, 'Extra')).toMatchObject({ cleared: true, removed: true })
    expect(await open().grant(slug, 'tally')).toBeUndefined()
    expect(await record()).toBeUndefined()
    expectQuarantined()
  })
  it('I6 replacement retains legacy item order when the first replay fails', async () => {
    const c = { ...input(), caps: undefined }
    const otherId = itemId.replace(/1$/, '2')
    await confirmGrant(c)
    await confirmGrant({ ...c, itemId: otherId, slug: 'market-' + otherId })
    await confirmGrant(c)
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [subscription, { ...subscription, itemId: otherId }] } }).mockResolvedValueOnce(offline)
    await expect(replayDataChoices('A')).rejects.toMatchObject({ status: 503 })
    expect(puts()[0].path).toBe('/market/items/' + itemId + '/subscription')
  })

  it('R8 rollback protects bound records even in a sibling settings PUT', async () => {
    await confirmGrant(input(true))
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    expect(puts()).toHaveLength(0)
    const saved = await confirmSetting(false, 'A', 'other')
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await pushDataAccess('A', slug, 'other', saved, parents)
    expect(puts()[0].body).toEqual({ dataAccess: { q: false } })
    expect(await record()).toMatchObject({ state: 'send' })
  })
})

describe('failure boundaries and migration', () => {
  it('I5 damaged records stop restore and replay before any account request', async () => {
    writeFileSync(bridge.file(), JSON.stringify({ v: 1, choices: { [slug]: { tally: true } }, records: [] }))
    await expect(replayDataChoices('A')).rejects.toThrow()
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(await open().grant(slug, 'tally')).toBeUndefined()
  })
  it('R9 partial import keeps the original; the next attempt only fills missing records', async () => {
    const raw = JSON.stringify({ A: { [itemId]: note }, B: { [itemId]: note } })
    localStorage.setItem(V1, raw)
    const original = bridge.importLegacy
    vi.spyOn(bridge, 'importLegacy').mockImplementationOnce(original).mockRejectedValueOnce(Error('rename'))
    await expect(migrateGrantNotes()).rejects.toThrow()
    expect(localStorage.getItem(V1)).toBe(raw)
    expect(localStorage.getItem(V1 + '.imported')).toBeNull()
    const a = await record()
    expect(a?.gen).toBe(-1)
    expect(await record('B')).toBeUndefined()
    await migrateGrantNotes()
    expect(await record()).toEqual(a)
    expect(await record('B')).toEqual(a)
    expect(localStorage.getItem(V1 + '.backup')).toBe(raw)
    expect(localStorage.getItem(V1)).toBeNull()
  })
  it('R9 malformed v1 storage never stops local revocation or overwrites the source', async () => {
    await confirmGrant(input(true))
    localStorage.setItem(V1, '{')
    await confirmGrant(input(false))
    expect(await open().grant(slug, 'tally')).toBe(false)
    expectQuarantined()
    expect(await record()).toMatchObject({ want: false })
  })
  it('R9 v1 here and parts obey legacy skip rules without masking newer local choices', async () => {
    await confirmGrant({ ...input(true), account: null })
    const old = { ...note, parts: { p: { at: 7 } } }
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: old } }))
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    expect(puts()).toEqual([])
    expect(await open().grant(slug, 'tally')).toBe(true)
  })
  it.each(['failure', 'exit'])('R9 v1 deletion %s keeps backup and cannot repeat migration', async (fault) => {
    const raw = JSON.stringify({ A: { [itemId]: note } })
    localStorage.setItem(V1, raw)
    const storage = localStorage
    vi.stubGlobal('localStorage', {
      getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage),
      removeItem: () => { throw Error(fault) },
    })
    await expect(migrateGrantNotes()).rejects.toThrow(fault)
    vi.unstubAllGlobals()
    expect(localStorage.getItem(V1)).toBe(raw)
    expect(localStorage.getItem(V1 + '.backup')).toBe(raw)
    expect(await open().read()).toMatchObject({ records: { A: { [slug]: { tally: { want: false } } } } })
    expect(await open().grant(slug, 'tally')).not.toBe(true)
    await open().retire('A', slug, 'tally', -1)
    ;(window as any).tangu.addonDataAccess = { ...open(), get: open().read }
    await migrateGrantNotes()
    expect(await record()).toBeUndefined()
    expect(localStorage.getItem(V1)).toBeNull()
  })

  for (const stage of ['before PUT', 'after PUT'] as const) {
    it.each(['failure', 'exit'])('I1 I2 ' + stage + ' %s leaves the committed decision intact', async (fault) => {
      const io = { rename, writeFile }
      bridge = grantTestBridge({}, io)
      ;(window as any).tangu.addonDataAccess = bridge
      const saved = await confirmSetting()
      let before = readFileSync(bridge.file())
      let stop!: () => void
      const stopped = new Promise<void>((resolve) => { stop = resolve })
      const interrupt = async () => {
        if (fault === 'failure') throw Error('injected')
        stop()
        return new Promise<never>(() => {})
      }
      if (stage === 'before PUT') io.rename = interrupt // annotate
      else fetch.mockResolvedValueOnce(list()).mockImplementationOnce(async () => {
        before = readFileSync(bridge.file())
        io.rename = interrupt // settle
        return ok
      })
      const run = pushDataAccess('A', slug, 'tally', saved, parents)
      if (fault === 'exit') await Promise.race([stopped, run.then(() => { throw Error('expected interruption') })])
      else await expect(run).rejects.toThrow('injected')
      expect(puts()).toHaveLength(stage === 'before PUT' ? 0 : 1)
      expect(readFileSync(bridge.file())).toEqual(before)
      expect(await open().grant(slug, 'tally')).toBe(false)
      expect(await open().read()).toMatchObject({ records: { A: { [slug]: { tally: { state: 'send', want: false } } } } })
    })
  }
})

describe('grant recovery after interruption', () => {
  it('serializes two windows even when the second choice matches the old cloud value', async () => {
    const tails = new Map<string, Promise<unknown>>()
    const old = Object.getOwnPropertyDescriptor(navigator, 'locks')
    const request = vi.fn((name: string, run: () => Promise<unknown>) => {
      const tail = (tails.get(name) ?? Promise.resolve()).then(run)
      tails.set(name, tail)
      return tail
    })
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let cloud = false
    try {
      fetch.mockImplementation(async req => {
        if (req.method === 'GET') return { ...ok, json: { caps, items: [{ ...subscription, dataAccess: { p: cloud } }] } }
        if (req.body.dataAccessPatch.p) await blocked
        cloud = req.body.dataAccessPatch.p
        return ok
      })
      const c = { ...input(true), subscription: { ...subscription, dataAccess: { p: false } } }
      const earlier = sendConfirmed(c, await confirmGrant(c))
      await vi.waitFor(() => expect(puts()).toHaveLength(1), slow)
      resetSubscriptionsForTest() // second window has an independent in-memory queue
      const later = pushDataAccess('A', slug, 'tally', await confirmSetting(), parents)
      await vi.waitFor(() => expect(request.mock.calls.filter(([name]) => name.endsWith(itemId))).toHaveLength(2), slow)
      expect(await bridge.grant(slug, 'tally')).toBe(false)
      expect(fetch).toHaveBeenCalledTimes(1)
      release()
      await Promise.all([earlier, later])
      expect(cloud).toBe(false)
      expect(await record()).toBeUndefined()
    } finally {
      release()
      fetch.mockReset()
      if (old) Object.defineProperty(navigator, 'locks', old)
      else Reflect.deleteProperty(navigator, 'locks')
    }
  })
  it('does not automatically install over a failed collection denial after restart', async () => {
    await bridge.update(slug, { tally: true })
    requireManualInstall('A', itemId)
    resetSubscriptionsForTest()
    const r = restore()
    expect((await r.run())?.skipped[itemId]).toBe('data-access')
    expect(r.install).not.toHaveBeenCalled()
  })
  it('a newer local refusal cancels an old allow before legacy replay', async () => {
    await confirmGrant({ ...input(true), caps: [], initialData: {} })
    await confirmGrant({ ...input(false, 'B'), mode: 'settings' })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await replayDataChoices('A')
    expect(puts()).toHaveLength(0)
    expect(await record()).toBeUndefined()
  })
  it('a failed v1 denial with a cleared device cell cannot restore the previous allow', async () => {
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: { ...note, was: {}, here: { p: true } } } }))
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    expect(await record()).toMatchObject({ state: 'review', want: false })
  })
  it('R21 a v1 refusal with an unknown local baseline still masks after a legacy 400 and restore', async () => {
    await bridge.update(slug, { tally: true })
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: { ...note, here: null } } }))
    await migrateGrantNotes()
    expect.soft(await record()).toMatchObject({ gen: 0, want: false, state: 'send' })
    fetch.mockResolvedValueOnce(list(false)).mockResolvedValueOnce({
      ...ok, status: 400, json: { error: 'market_subscription_choice_invalid' },
    })
    await replayDataChoices('A')
    expect(puts()[0].body.dataAccess.p).toBe(false)
    await replayDataChoices('A')
    fetch.mockResolvedValueOnce(list(false))
    const r = restore()
    await r.run()
    expect.soft(r.install).not.toHaveBeenCalled()
    expect.soft(await record()).toMatchObject({ state: 'review', reason: 'legacy' })
    expect(await open().grant(slug, 'tally')).toBe(false)
  })

  it('R16 v1 here=true refusal stays denied through legacy 400, another replay and restore', async () => {
    await bridge.update(slug, { tally: true })
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: { ...note, here: { p: true } } } }))
    await migrateGrantNotes()
    expect.soft(await open().grant(slug, 'tally')).toBe(false)
    expect.soft(await record()).toMatchObject({ gen: 0, want: false, state: 'send', legacy: { was: true, here: true } })
    fetch.mockResolvedValueOnce(list(false)).mockResolvedValueOnce({ ...ok, status: 400, json: { error: 'market_subscription_choice_invalid' } })
    await replayDataChoices('A')
    expect(puts()[0].body.dataAccess.p).toBe(false)
    expect.soft(await open().grant(slug, 'tally')).toBe(false)
    await replayDataChoices('A')
    expect.soft(await open().grant(slug, 'tally')).toBe(false)
    fetch.mockResolvedValueOnce(list(false))
    const r = restore()
    await r.run()
    expect.soft(r.install).not.toHaveBeenCalled()
    expect.soft(await record()).toMatchObject({ state: 'review', reason: 'legacy' })
    expect(await open().grant(slug, 'tally')).toBe(false)
  })

  it.each(['matching', 'mismatch'])('R17 settings exit during ft1, rollback, then %s retry', async (result) => {
    const saved = await confirmSetting(true)
    const compute = vi.spyOn(bridge, 'digest').mockImplementation(() => new Promise<never>(() => {}))
    void pushDataAccess('A', slug, 'tally', saved, parents)
    await vi.waitFor(() => expect(compute).toHaveBeenCalledOnce(), slow)
    expect.soft(await record()).toMatchObject({ proto: 'patch', snap: { subscriptionId: 's1', digest, expect: true }, legacy: { was: true } })
    resetSubscriptionsForTest()
    resetAddonDataChoicesForTest()
    const restarted = open()
    const retry = vi.fn(async () => result === 'matching' ? digest : null)
    ;(window as any).tangu.addonDataAccess = { ...restarted, get: restarted.read, digest: retry }
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await replayDataChoices('A')
    expect.soft(puts()).toHaveLength(0)
    expect.soft(await record()).toMatchObject({ state: 'send' })
    await replayDataChoices('A')
    expect(retry).toHaveBeenCalledOnce()
    if (result === 'matching') {
      expect(puts().map((r) => r.body)).toEqual([{ ifSubscribed: true, dataAccessPatch: { p: true },
        expect: { subscriptionId: 's1', dataAccess: { p: true }, digest } }])
      expect(await record()).toBeUndefined()
    } else {
      expect(puts()).toHaveLength(0)
      expect(await record()).toMatchObject({ state: 'review', reason: 'no-digest' })
    }
  })

  it('R17 a failed digest annotation cannot dispatch an unchecked allow', async () => {
    const saved = await confirmSetting(true)
    vi.spyOn(bridge, 'digest').mockResolvedValue(digest)
    const annotate = bridge.annotate
    vi.spyOn(bridge, 'annotate').mockImplementationOnce(annotate).mockRejectedValueOnce(Error('rename'))
    await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toThrow('rename')
    expect(puts()).toHaveLength(0)
    expect(await record()).toMatchObject({ state: 'send', proto: 'patch' })
  })

  it('R18 failed pre-DELETE read still clears before a remote resubscription with no choice', async () => {
    await confirmGrant(input(true))
    bridge.get.mockRejectedValueOnce(Error('transient read'))
    const out = await unsubscribeAndRemove('A', itemId, slug, 'Extra')
    expect(fetch.mock.calls.map(([r]) => r.method)).toEqual(['DELETE'])
    expect.soft(out).toMatchObject({ removed: true, cleared: true })
    expect.soft(await record()).toBeUndefined()
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, subscriptionId: 's2', dataAccess: {} }], caps } })
    const r = restore()
    await r.run()
    expect(r.install).toHaveBeenCalledOnce()
    expect(await open().grant(slug, 'tally')).toBeUndefined()
  })

  it('I5 invalid records immediately invalidate an already cached renderer grant', async () => {
    await bridge.update(slug, { tally: true })
    await loadAddonDataChoices()
    expect(addonDataChoice(slug, 'tally')).toBe(true)
    const raw = readFileSync(bridge.file(), 'utf8')
    writeFileSync(bridge.file(), JSON.stringify({ ...JSON.parse(raw), records: [] }))
    expect(await bridge.grant(slug, 'tally')).toBeUndefined()
    expect(addonDataChoice(slug, 'tally')).toBeUndefined()
    writeFileSync(bridge.file(), raw)
    await loadAddonDataChoices()
    expect(addonDataChoice(slug, 'tally')).toBe(true)
  })

  it('R9 malformed v1 JSON is copied aside once and the next restore proceeds', async () => {
    localStorage.setItem(V1, '{')
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    await r.run()
    expect(r.install).toHaveBeenCalledOnce()
    expectQuarantined()
  })

  it('recovers a refusal when another parent in the same v1 entry is malformed', async () => {
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: { ...note, want: { p: false, other: 1 } } } }))
    await migrateGrantNotes()
    expect(await record()).toMatchObject({ want: false })
    expect(localStorage.getItem(V1 + '.backup')).toContain('other')
  })

  it('isolates malformed v1 entries, imports a valid neighbor and lets unrelated restore proceed', async () => {
    const bad = { ...note, want: { p: 'false' } }
    localStorage.setItem(V1, JSON.stringify({ B: { invalid: null, wrongShape: bad, [itemId]: note } }))
    const r = restore()
    await r.run()
    expect.soft(r.install).toHaveBeenCalledOnce()
    expect.soft(await record('B')).toMatchObject({ want: false })
    const isolated = Object.keys(localStorage).filter((key) => key.startsWith(V1 + '.unreadable.'))
    expect(isolated).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(isolated[0])!)).toEqual({ B: { invalid: null, wrongShape: bad } })
    expect(localStorage.getItem(V1)).toBeNull()
  })

  it.each(['read', 'backup'])('R9 v1 %s I/O failure holds restore and preserves source', async (fault) => {
    localStorage.setItem(V1, '{')
    const storage = localStorage
    const fail = () => { throw Error('I/O') }
    vi.stubGlobal('localStorage', {
      getItem: fault === 'read' ? fail : storage.getItem.bind(storage),
      setItem: fault === 'backup' ? fail : storage.setItem.bind(storage),
      removeItem: storage.removeItem.bind(storage),
    })
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    expect(storage.getItem(V1)).toBe('{')
  })
})

function expectQuarantined() {
  expect(localStorage.getItem(V1)).toBeNull()
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(V1 + '.unreadable.'))
  expect(keys.map((k) => localStorage.getItem(k))).toEqual(['{'])
}

it.each(['restore', 'unsubscribe', 'migration'])('I6 legacy %s', async (mode) => {
  fetch.mockImplementation(async (r) => r.method === 'GET' ? list(false) : ok)
  if (mode === 'restore') {
    const r = restore()
    await r.run()
    expect(r.install).toHaveBeenCalledOnce()
    expect(await open().grant(slug, 'tally')).toBe(true)
  } else if (mode === 'unsubscribe') {
    await bridge.update(slug, { tally: true })
    await unsubscribeAndRemove('A', itemId, slug, 'Extra')
    expect(uninstallForsionPlugin).toHaveBeenCalledOnce()
    expect(await open().grant(slug, 'tally')).toBeUndefined()
  } else {
    await bridge.update(slug, { tally: false })
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: note } }))
    await replayDataChoices('A')
    expect(puts().map((r) => r.body)).toEqual([{ dataAccess: { p: false, q: true } }])
  }
  legacyTrace(mode, fetch.mock.calls.map(([r]) => r))
})

describe('interrupted grant writes across server changes', () => {
  it('R17 failed first annotation cannot become a legacy allow', async () => {
    const saved = await confirmSetting(true)
    vi.spyOn(bridge, 'annotate').mockRejectedValueOnce(Error('rename'))
    await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toThrow('rename')
    ;(window as any).tangu.addonDataAccess = { ...open(), get: open().read }
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await replayDataChoices('A')
    expect(puts()).toEqual([])
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-instance' })
  })

  it('R17 an unavailable GET still permits the legacy unknown-baseline replay', async () => {
    const saved = await confirmSetting(true)
    fetch.mockResolvedValueOnce(offline)
    await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toMatchObject({ status: 503 })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await replayDataChoices('A')
    expect(puts().map((r) => r.body)).toEqual([{ dataAccess: { p: true } }])
  })

  it('R16 two accounts importing the same failed refusal retain both reviews without a second mask', async () => {
    await bridge.update(slug, { tally: true })
    const failed = { [itemId]: { ...note, here: { p: true } } }
    localStorage.setItem(V1, JSON.stringify({ A: failed, B: failed }))
    await migrateGrantNotes()
    expect(await record('A')).toMatchObject({ gen: 0, want: false })
    expect(await record('B')).toMatchObject({ gen: -1, want: false })
    for (account of ['A', 'B']) {
      await replayDataChoices(account)
      await replayDataChoices(account)
      expect(await record(account)).toMatchObject({ state: 'review', reason: 'no-instance' })
    }
    expect(await bridge.grant(slug, 'tally')).toBe(false)
  })

  it('R15 rollback after collection 503 keeps the unbound decision for review', async () => {
    const c = { ...input(true), mode: 'collection' as const, subscription: undefined, initialData: {} }
    fetch.mockResolvedValueOnce(offline)
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status: 503 })
    expect(await record()).toMatchObject({ state: 'send', proto: 'patch' })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await replayDataChoices('A')
    expect(puts()).toHaveLength(1)
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-instance' })
    expect(await bridge.grant(slug, 'tally')).toBe(false)
  })
})

describe('subscription lifetime', () => {
  it('does not restore an allow or reinstall from a GET that predates unsubscribe', async () => {
    const r = restore()
    fetch.mockImplementationOnce(async () => {
      await unsubscribeAndRemove('A', itemId, slug, 'Extra')
      return list()
    })
    await r.run()
    expect(await open().grant(slug, 'tally')).toBeUndefined()
    expect(r.install).not.toHaveBeenCalled()
    // A new GET for the next subscription can still restore it.
    fetch.mockResolvedValueOnce({ ...ok, json: { caps, items: [{ ...subscription, subscriptionId: 's2' }] } })
    await r.run()
    expect(r.install).toHaveBeenCalledOnce()
    expect(await open().grant(slug, 'tally')).toBe(true)
  })

  it('rejects a pre-unsubscribe confirmation even when the parent was unanswered', async () => {
    const before = await readGrants()
    const c = { ...input(true), seen: before.gens[slug] ?? {}, epoch: 0 }
    await unsubscribeAndRemove('A', itemId, slug, 'Extra')
    await expect(confirmGrant(c)).rejects.toThrow()
    expect(await open().grant(slug, 'tally')).toBeUndefined()
  })

  it.each(['malformed', 'duplicate', 'incomplete', 'invalid choice'])('retains a refusal if the subscription list is %s', async (fault) => {
    await confirmGrant(input())
    const items = fault === 'malformed' ? [null] : fault === 'duplicate' ? [subscription, subscription]
      : [{ ...subscription, dataAccess: fault === 'incomplete' ? undefined : { p: 'true' } }]
    fetch.mockResolvedValueOnce({ ...ok, json: { caps, items } })
    await expect(replayDataChoices('A')).rejects.toMatchObject({ code: 'bad_answer' })
    expect(puts()).toEqual([])
    expect(await record()).toMatchObject({ state: 'send', want: false })
  })

  it('binds replay and restore reads to the account even when auth changes back before the response', async () => {
    await confirmGrant(input())
    fetch.mockImplementation(async req => req.method !== 'GET' ? ok
      : req.expectAccountId === 'A' ? { status: 0, error: 'account_changed' } : { ...ok, json: { caps, items: [] } })
    await expect(replayDataChoices('A')).rejects.toMatchObject({ code: 'account_changed' })
    expect(await record()).toMatchObject({ state: 'send', want: false })
    await bridge.retire('A', slug, 'tally', 1)
    expect(await restore().run()).toBeNull()
    expect(fetch.mock.calls.map(([req]) => req.expectAccountId)).toEqual(['A', 'A'])
  })
})

it('a replaced subscription cannot inherit a pending allow', async () => {
  const c = input(true)
  const saved = await confirmGrant(c)
  fetch.mockResolvedValueOnce(conflict('not_subscribed', { subscriptionId: 'new' }))
  await sendConfirmed(c, saved)
  expect(puts()[0].body.expect.subscriptionId).toBe('s1')
  expect(await open().grant(slug, 'tally')).toBe(false)
  expect(await record()).toMatchObject({ state: 'review', reason: 'no-instance' })
})

it('a bad settings answer cannot downgrade a new allow to the legacy protocol', async () => {
  const saved = await confirmSetting(true)
  fetch.mockResolvedValueOnce({ ...ok, json: { caps, items: [null] } })
  await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toMatchObject({ code: 'bad_answer' })
  fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
  await replayDataChoices('A')
  expect(puts()).toEqual([])
  expect(await record()).toMatchObject({ state: 'review' })
})

it.each([true, false])('never replays %s to a new subscription instance', async (want) => {
  await confirmGrant(input(want))
  fetch.mockResolvedValueOnce({ ...ok, json: { caps, items: [{ ...subscription, subscriptionId: 's2' }] } })
  await replayDataChoices('A')
  expect(puts()).toEqual([])
  expect(await open().grant(slug, 'tally')).toBe(false)
  if (want) expect(await record()).toMatchObject({ state: 'review', reason: 'no-instance' })
  else expect(await record()).toBeUndefined()
})

it('a failed preflight read cannot cause DELETE to clear a later confirmation', async () => {
  await confirmGrant(input())
  bridge.get.mockRejectedValueOnce(Error('transient read'))
  fetch.mockImplementationOnce(async () => {
    await confirmGrant({ ...input(true), subscription: { ...subscription, subscriptionId: 's2' } })
    return ok
  })
  await unsubscribeAndRemove('A', itemId, slug, 'Extra')
  expect(await record()).toMatchObject({ gen: 2, snap: { subscriptionId: 's2' } })
  expect(await open().grant(slug, 'tally')).toBe(true)
})

it.each([true, false])('repeated read errors before DELETE still revoke an earlier allow (uninstalled: %s)', async (removed) => {
  await confirmGrant(input(true))
  await bridge.settle('A', slug, 'tally', 1, 'done')
  bridge.get.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'))
  vi.mocked(uninstallForsionPlugin).mockResolvedValueOnce(removed)
  const result = await unsubscribeAndRemove('A', itemId, slug, 'Extra')
  expect(result).toMatchObject({ removed, cleared: true })
  expect(await open().grant(slug, 'tally')).toBeUndefined()
  await expect(confirmGrant({ ...input(true), epoch: 0 })).rejects.toThrow('Subscription changed')
})

it('repeated read errors before DELETE keep refusals, including one made during DELETE', async () => {
  await confirmGrant({ ...input(), data: { tally: true, other: false } })
  bridge.get.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'))
  fetch.mockImplementationOnce(async () => { await confirmSetting(false); return ok })
  await unsubscribeAndRemove('A', itemId, slug, 'Extra')
  const rows = (await readGrants()).records.A[slug]
  expect(rows).toMatchObject({ tally: { want: false, gen: 2 }, other: { want: false, gen: 1 } })
  expect(await open().grant(slug, 'tally')).toBe(false)
  expect(await open().grant(slug, 'other')).toBe(false)
})

describe('grant delivery after interrupted cleanup', () => {
  it('does not attach a delayed settings lookup to a restored choice with the same generation', async () => {
    const saved = await confirmGrant({ ...input(true), mode: 'settings' })
    await unsubscribeAndRemove('A', itemId, slug, 'Extra')
    await restore().run()
    expect(await open().grant(slug, 'tally')).toBe(true)
    expect(await queueSetting('A', slug, 'tally', saved, 'p', true)).toBeNull()
    expect(await record()).toBeUndefined()
  })

  it('a failed cleanup blocks automatic installation for another account until cleanup succeeds', async () => {
    await bridge.update(slug, { tally: true })
    vi.spyOn(bridge, 'unsubscribed').mockRejectedValueOnce(Error('rename'))
    expect((await unsubscribeAndRemove('A', itemId, slug, 'Extra')).cleared).toBe(false)
    account = 'B'
    const r = restore()
    await r.run()
    expect(r.install).not.toHaveBeenCalled()
    account = 'A'
    expect((await unsubscribeAndRemove('A', itemId, slug, 'Extra')).cleared).toBe(true)
    account = 'B'
    await r.run()
    expect(r.install).toHaveBeenCalledOnce()
  })

  it.each([undefined, [], [{}], [...parents, parents[0]]].map(rows => ({ rows })))('preserves a migrated refusal on invalid parent mappings %#', async ({ rows }) => {
    await bridge.update(slug, { tally: false })
    localStorage.setItem(V1, JSON.stringify({ A: { [itemId]: note } }))
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, item: { id: itemId, addon: { parents: rows } } }] } })
    await replayDataChoices('A').catch(error => expect(error).toMatchObject({ code: 'bad_answer' }))
    expect(puts()).toEqual([])
    expect(await record()).toMatchObject({ state: 'send', want: false })
  })
})
