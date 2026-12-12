// @vitest-environment happy-dom
import { readFileSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAddonDataAccess } from '../../../electron/addonDataAccess'
import { readGrants, resetAddonDataChoicesForTest } from '../amadeus/plugins/addons/dataAccess'
import { setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { uninstallForsionPlugin } from '../components/pluginUninstall'
import { grantTestBridge } from './grantTestBridge'
import {
  confirmGrant, liveEnv, resetSubscriptionsForTest, migrateGrantNotes, pushDataAccess, replayDataChoices, restoreSubscriptions, sendConfirmed,
  subscribeConfirmed, unsubscribeAndRemove, type Subscription,
} from './marketSubscriptions'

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
const fetch = vi.fn(async (req: Request): Promise<any> => req.method === 'GET' ? list() : ok)
const puts = () => fetch.mock.calls.map(([r]) => r).filter((r) => r.method === 'PUT')
let account: string
let bridge: ReturnType<typeof grantTestBridge>
const open = () => createAddonDataAccess({ home: () => bridge.home })
const plugin = { id: slug, dir: slug, packageId: 'extra' } as AmadeusPlugin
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
  fetch.mockClear()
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
    await vi.waitFor(() => expect(puts()).toHaveLength(1))
    if (mode === 'subscribe') {
      expect(await record()).toBeUndefined()
      expect(puts()[0].body).toEqual({ dataAccess: { p: true } })
    } else expect(await record()).toMatchObject({ gen: 2, state: 'send', snap: { subscriptionId: 's1' } })
    const reads = bridge.get.mock.calls.length
    const replay = replayDataChoices('A')
    await vi.waitFor(() => expect(bridge.get.mock.calls.length).toBeGreaterThan(reads))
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

  it('I2 collection patch without an instance is only sent once, then reviewed on replay', async () => {
    const c = { ...input(true), mode: 'collection' as const, subscription: undefined, digest }
    fetch.mockResolvedValueOnce(offline)
    await expect(sendConfirmed(c, await confirmGrant(c))).rejects.toMatchObject({ status: 503 })
    expect(puts()[0].body).toEqual({ ifSubscribed: true, dataAccessPatch: { p: true }, expect: { dataAccess: { p: null }, digest } })
    expect(await record()).toMatchObject({ state: 'send' })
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
    const saved = await confirmGrant({ ...input(), mode: 'settings' })
    fetch.mockResolvedValueOnce(list(false)).mockResolvedValueOnce(offline)
    await expect(pushDataAccess('A', slug, 'tally', saved, parents)).rejects.toMatchObject({ status: 503 })
    expect((await open().read())).toMatchObject({ records: { A: { [slug]: { tally: { legacy: { was: true, wasUnknown: false } } } } } })
    ;(window as any).tangu.addonDataAccess = { ...open(), get: open().read }
    fetch.mockResolvedValueOnce(list(false))
    await replayDataChoices('A')
    expect(puts().map((r) => r.body)).toEqual(Array(2).fill({ dataAccess: { p: false, q: true } }))
  })
  it('R4 exit after settings GET and annotate, replay uses persisted was before the first PUT', async () => {
    const saved = await confirmGrant({ ...input(), mode: 'settings', caps: undefined })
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
    const saved = await confirmGrant({ ...input(true), mode: 'settings' })
    vi.spyOn(bridge, 'digest').mockResolvedValue('ft1:' + '2'.repeat(64))
    await pushDataAccess('A', slug, 'tally', saved, parents)
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-digest' })
    expect(await open().grant(slug, 'tally')).toBe(false)
    expect(puts()).toEqual([])
  })
  it('R4 queued replay uses the annotated snapshot after a settings 503', async () => {
    const saved = await confirmGrant({ ...input(), mode: 'settings' })
    let resume!: () => void
    fetch.mockImplementationOnce(() => new Promise((resolve) => { resume = () => resolve(list()) })).mockResolvedValueOnce(offline)
    const first = pushDataAccess('A', slug, 'tally', saved, parents)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const replay = replayDataChoices('A')
    await vi.waitFor(() => expect(bridge.get).toHaveBeenCalledTimes(2))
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
    const saved = await confirmGrant({ ...input(false, 'B'), mode: 'settings', caps: undefined })
    if (why === 'revoked') await confirmGrant({ ...input(false, 'B'), mode: 'settings', caps: undefined, data: { other: false } })
    fetch.mockResolvedValueOnce({ ...ok, json: { items: [{ ...subscription, dataAccess: {} }] } })
    await pushDataAccess('B', slug, 'tally', saved, parents)
    expect(puts()[0].body.dataAccess).toEqual(why === 'review' ? { p: false } : { p: false, q: false })
  })
  it('I2 missing collection digest asks again without discovering or transmitting an allow', async () => {
    const c = { ...input(true), mode: 'collection' as const, subscription: undefined }
    await sendConfirmed(c, await confirmGrant(c))
    expect(await record()).toMatchObject({ state: 'review', reason: 'no-digest' })
    expect(await open().grant(slug, 'tally')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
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
    expect(localStorage.getItem(V1)).toBe('{')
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
    const saved = await confirmGrant({ ...input(), mode: 'settings', data: { other: false }, caps: undefined })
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
    expect(localStorage.getItem(V1)).toBe('{')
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
      const c = { ...input(), mode: 'settings' as const, caps: undefined }
      const saved = await confirmGrant(c)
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
