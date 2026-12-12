// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import type { MarketCard } from '../types'
import type { ContentHere } from './marketContent'
import {
  AccountMovedError, collectionRecords, createCollection, DataChoiceNotSavedError, editCollectionText, forgetCollection, getCollection, listCollections, newEntries, parseCollectionDetail,
  listSubscribedCollections, parseOneClick, parseSubscribedCollections, planCollection, readPlanBases, rememberCollection, replaceCollectionItems, reportCollection, retryLater, runCollectionPlan,
  seenAfterEach, seenAfterOneClick, seenAll, setCollectionSeen, subscribeCollection, unsubscribeCollection,
  type CollectionEntry, type OneClickAnswer, type PlanContext, type RunEnv,
} from './marketCollections'
import { collectionSubsKnown, collectionSubsNow, myItemIdsKnown, resetSubscriptionsForTest } from './marketSubscriptions'

const plugin = (id: string, version: string, packageId?: string) => ({ id, name: id, version, packageId, setup: () => {} }) as AmadeusPlugin
const tally = plugin('market-p-tally', '1.2.0', 'tally')
const card = (id: string, extra: Record<string, unknown> = {}, parent: Record<string, unknown> = {}) => ({
  id, name: `Add-on ${id}`, type: 'amadeus-plugin', installSlug: `market-${id}`, author: 'demo-kai', latestVersion: '1.0.0', minAppVersion: '2.0.0',
  addon: { kind: 'feature', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0', ...parent }] }, ...extra,
}) as unknown as MarketCard
const entry = (id: string, extra: Partial<CollectionEntry> = {}, c: Record<string, unknown> = {}, parent: Record<string, unknown> = {}): CollectionEntry =>
  ({ addonId: id, note: null, available: true, reason: null, item: card(id, c, parent), ...extra })
const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  mine: new Set(), plugins: [tally], installed: () => false, appVersion: '2.15.0', platform: 'darwin', ...over,
})

type Req = { path: string; method?: string; body?: unknown }
let calls: Req[]
let routes: Record<string, (req: Req) => { status: number; json?: unknown }>
beforeEach(() => {
  localStorage.clear()
  calls = []
  routes = {}
  ;(window as any).tangu = {
    cloudFetch: vi.fn(async (req: Req) => { calls.push(req); const r = routes[`${req.method || 'GET'} ${req.path}`]; return r ? r(req) : { status: 404, json: { detail: 'Not found' } } }),
  }
})
afterEach(() => { delete (window as any).tangu })

describe('server calls', () => {
  it('reads lists, details (owner view with review state) and sends only what the server takes', async () => {
    routes['GET /market/items/p-tally/collections'] = () => ({ status: 200, json: { closed: false, items: [{ id: 'c1', name: 'Starter', summary: 'S', owner: 'kai', items: 3, available: 2, subscribers: 4 }, { bogus: true }] } })
    expect(await listCollections('p-tally')).toEqual({ closed: false, items: [{ id: 'c1', name: 'Starter', summary: 'S', owner: 'kai', items: 3, available: 2, subscribers: 4 }] })
    routes['GET /market/collections/c1'] = () => ({ status: 200, json: { id: 'c1', name: 'Starter', owner: 'lin', parent: { id: 'p-tally', name: 'Tally', installSlug: 'market-p-tally', packageId: 'tally' },
      items: [{ addonId: 'a1', note: 'first', available: true, reason: null, item: card('a1') }, { addonId: 'gone', available: false, reason: 'deleted', item: null }],
      mine: true, status: 'approved', rev: 7, textReview: { rejected: true, note: 'too vague' }, visibility: { listed: false, reason: 'hidden' } } })
    const d = await getCollection('c1')
    expect(d.items.map((e) => [e.addonId, e.available, e.reason, !!e.item, e.note])).toEqual([['a1', true, null, true, 'first'], ['gone', false, 'deleted', false, null]])
    expect(d.mine).toEqual({ status: 'approved', reviewNote: null, rev: 7, textReview: { pending: false, rejected: true, note: 'too vague' }, hiddenBecause: 'hidden' })
    routes['POST /market/collections'] = () => ({ status: 201, json: { id: 'c2', name: 'New', items: [], mine: true, status: 'pending', rev: 1 } })
    await createCollection('p-tally', { name: 'New', summary: '', description: '' }, ['a1', 'a2'])
    expect(calls.at(-1)).toEqual({ path: '/market/collections', method: 'POST', body: { parentId: 'p-tally', name: 'New', summary: '', description: '', items: [{ addonId: 'a1' }, { addonId: 'a2' }] } })
    routes['PATCH /market/collections/c2'] = () => ({ status: 200, json: { id: 'c2', name: 'Renamed', items: [], mine: true, status: 'pending', rev: 2 } })
    await editCollectionText('c2', { name: 'Renamed' }, 1)
    expect(calls.at(-1)?.body).toEqual({ name: 'Renamed', rev: 1 })
    routes['PUT /market/collections/c2/items'] = () => ({ status: 200, json: { id: 'c2', name: 'Renamed', items: [], mine: true, status: 'pending', rev: 3 } })
    await replaceCollectionItems('c2', ['a2', 'a1'], 2)
    expect(calls.at(-1)?.body).toEqual({ items: [{ addonId: 'a2' }, { addonId: 'a1' }], rev: 2 })
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [{ addonId: 'a1', result: 'subscribed' }, { addonId: 'x', result: 'weird' }, { addonId: 'g', result: 'unavailable', reason: 'deleted' }] } })
    expect(await subscribeCollection('c1')).toEqual({ items: [{ addonId: 'a1', result: 'subscribed', reason: null }, { addonId: 'g', result: 'unavailable', reason: 'deleted' }] })
    routes['POST /market/mine/p-tally/collections/c1/report'] = () => ({ status: 201, json: { duplicate: false } })
    await reportCollection('p-tally', 'c1', 'spam', '  ')
    expect(calls.at(-1)?.body).toEqual({ reason: 'spam' })
  })

  it('a detail that is not one reads as a failure', () => {
    expect(() => parseCollectionDetail({ id: 'c1' })).toThrow()
    expect(() => parseCollectionDetail(null)).toThrow()
  })

  it('the server\'s refusal comes through with its wording (stale, limit)', async () => {
    routes['PATCH /market/collections/c1'] = () => ({ status: 409, json: { detail: '这个合集刚刚被改过,请刷新后重试', detailEn: 'Changed meanwhile', error: 'market_stale' } })
    await expect(editCollectionText('c1', { name: 'x' }, 1)).rejects.toMatchObject({ status: 409, code: 'market_stale' })
  })
})

describe('the plan on this device', () => {
  it('installs what fits, keeps what is here, and says why each other entry is skipped', () => {
    const plan = planCollection([
      entry('ok'),
      entry('here'),
      entry('gone', { available: false, reason: 'unlisted', item: { id: 'gone', name: 'Gone', type: 'amadeus-plugin' } as never }),
      entry('deleted', { available: false, reason: 'deleted', item: null }),
      entry('content', {}, { addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] } }),
      entry('own'),
      entry('future', {}, { minAppVersion: '99.0.0' }),
      entry('pro', {}, {}, { minVersion: '9.0.0' }),
      entry('ph', {}, {}, { placeholder: true }),
      entry('closed', {}, {}, { addonsClosed: true }),
      entry('nobase', {}, { addon: { kind: 'feature', parents: [] } }),
    ], ctx({ mine: new Set(['own']), installed: (slug) => slug === 'market-here' }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip])).toEqual([
      ['ok', 'install', null], ['here', 'here', null], ['gone', 'skip', 'unavailable'], ['deleted', 'skip', 'unavailable'], ['content', 'skip', 'content'],
      ['own', 'skip', 'mine'], ['future', 'skip', 'version'], ['pro', 'skip', 'baseOld'], ['ph', 'skip', 'basePlaceholder'], ['closed', 'skip', 'baseClosed'], ['nobase', 'skip', 'noBase'],
    ])
    expect(plan.entries[2].detail).toBe('unlisted')
    expect(plan.bases).toEqual([])
  })

  // C7: where content can be placed (the desktop passes ctx.content), a content add-on is planned by how it stands in the open
  // vault instead of "skip:content" (which stays for phones and the web, the case above)
  it('content add-ons where content can be placed: by how they stand in the open vault', () => {
    const c = (id: string) => entry(id, {}, { addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] } })
    const here: Record<string, ContentHere | 'asking'> = { 'c-new': 'absent', 'c-placed': 'placed', 'c-there': 'there', 'c-novault': 'noVault', 'c-unknown': 'unknown', 'c-asking': 'asking', 'c-mine': 'absent' }
    const plan = planCollection(Object.keys(here).map(c), ctx({ mine: new Set(['c-mine']), content: (id) => here[id] }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip])).toEqual([
      ['c-new', 'install', null], ['c-placed', 'here', null], ['c-there', 'here', null], ['c-novault', 'skip', 'noVault'], ['c-unknown', 'skip', 'contentUnknown'], ['c-asking', 'skip', 'contentUnknown'], ['c-mine', 'skip', 'mine'],
    ])
  })

  it('a missing original is installed first (once for all, the strictest need); one the Store cannot give skips its entries', async () => {
    const two = entry('two', {}, { addon: { kind: 'adapter', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0' }, { id: 'p-ink', name: 'Ink', packageId: 'ink', minVersion: '2.0.0' }] } })
    const draft = planCollection([entry('a1', {}, {}, { minVersion: '1.1.0' }), entry('a2'), two], ctx({ plugins: [] }))
    expect(draft.entries.map((e) => [e.addonId, e.action, e.needs])).toEqual([['a1', 'install', ['tally']], ['a2', 'install', ['tally']], ['two', 'install', ['tally', 'ink']]])
    expect(draft.bases.map((b) => [b.p.packageId, b.p.minVersion])).toEqual([['tally', '1.1.0'], ['ink', '2.0.0']])
    const detail = vi.fn(async (id: string) => (id === 'p-tally' ? { id, name: 'Tally', latestVersion: '1.2.0' } : { id, name: 'Ink', latestVersion: '1.5.0' }) as MarketCard)
    const reads = await readPlanBases(draft, '2.15.0', detail)
    expect(detail).toHaveBeenCalledTimes(2)
    expect(reads.get('tally')?.ok).toBe(true)
    expect(reads.get('ink')?.ok).toBe(true) // read for whether it fits here; new enough is judged per entry
    const plan = planCollection([entry('a1', {}, {}, { minVersion: '1.1.0' }), entry('a2'), two], ctx({ plugins: [], baseReads: reads }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip, e.detail])).toEqual([['a1', 'install', null, null], ['a2', 'install', null, null], ['two', 'skip', 'baseStoreOld', 'Ink']])
    expect(plan.entries[2].storeOld).toEqual({ version: '1.5.0', need: '2.0.0' })
    expect(plan.bases.map((b) => b.p.packageId)).toEqual(['tally'])
  })

  it('one entry needing a newer original than the Store has does not rule out another that needs an older one', async () => {
    const list = [entry('old-need', {}, {}, { minVersion: '1.0.0' }), entry('new-need', {}, {}, { minVersion: '2.0.0' })]
    const draft = planCollection(list, ctx({ plugins: [] }))
    expect(draft.bases.map((b) => b.p.minVersion)).toEqual(['2.0.0'])
    const reads = await readPlanBases(draft, '2.15.0', async (id) => ({ id, name: 'Tally', latestVersion: '1.5.0' }) as MarketCard)
    const plan = planCollection(list, ctx({ plugins: [], baseReads: reads }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip])).toEqual([['old-need', 'install', null], ['new-need', 'skip', 'baseStoreOld']])
    expect(plan.bases.map((b) => [b.p.packageId, b.p.minVersion])).toEqual([['tally', '1.0.0']]) // the need of the entries still taking it
  })

  it('an original that cannot be read only rules out the entries that need it', async () => {
    const two = entry('two', {}, { addon: { kind: 'adapter', parents: [{ id: 'p-ink', name: 'Ink', packageId: 'ink', minVersion: null }] } })
    const list = [entry('a1'), two]
    const draft = planCollection(list, ctx({ plugins: [] }))
    const reads = await readPlanBases(draft, '2.15.0', async (id) => { if (id === 'p-ink') throw new Error('404'); return { id, name: 'Tally', latestVersion: '1.2.0' } as MarketCard })
    expect(reads.get('ink')).toMatchObject({ ok: false, problem: 'unreadable', name: 'Ink' }) // not known, not "does not fit"
    const plan = planCollection(list, ctx({ plugins: [], baseReads: reads }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip])).toEqual([['a1', 'install', null], ['two', 'skip', 'baseUnreadable']])
    expect(plan.entries[1].detail).toBe('Ink')
  })

  it('what is left to try again: not subscribed for a reason that may pass, or an original that could not be read', () => {
    const r = (outcome: string, skip: string | null = null) => retryLater({ outcome, skip: skip as never })
    expect(['failed', 'limit', 'baseFailed', 'movedBefore'].map((o) => r(o))).toEqual([true, true, true, true])
    expect(r('skipped', 'baseUnreadable')).toBe(true)
    expect(['installed', 'here', 'notInstalled', 'unavailable', 'accountMoved'].map((o) => r(o))).toEqual([false, false, false, false, false])
    expect(['content', 'mine', 'version', 'baseUnavailable', 'baseStoreOld', 'unavailable'].map((k) => r('skipped', k))).toEqual([false, false, false, false, false, false])
  })
})

describe('running it', () => {
  function env(over: Partial<RunEnv> & { serverSays?: Array<[string, 'subscribed' | 'already' | 'unavailable' | 'limit']>; have?: string[]; plugins?: AmadeusPlugin[] } = {}) {
    const have = new Set(over.have ?? [])
    let plugins = over.plugins ?? [tally]
    const log: string[] = []
    const e: RunEnv & { log: string[] } = {
      account: 'acc-1',
      currentAccount: async () => 'acc-1',
      installBase: vi.fn(async (c: MarketCard) => { log.push(`base:${c.id}`); plugins = [...plugins, tally]; return { ok: true } }),
      plugins: () => plugins,
      mode: 'all',
      subscribeAll: vi.fn(async () => { log.push('POST'); return { items: (over.serverSays ?? []).map(([addonId, result]) => ({ addonId, result, reason: null })) } }),
      subscribeOne: vi.fn(async (id: string) => { log.push(`PUT:${id}`) }),
      unsubscribe: vi.fn(async (id: string) => { log.push(`DELETE:${id}`) }),
      install: vi.fn(async (c: MarketCard) => { log.push(`install:${c.id}`); have.add(c.installSlug); return { ok: true } }),
      installed: (slug) => have.has(slug),
      markHere: vi.fn(),
      log,
      ...over,
    }
    return e
  }

  it('one click: originals first, then the call, then the skipped ones it just subscribed come off again (never ones subscribed before), then installs one by one', async () => {
    const entries = [entry('a1'), entry('here'), entry('own'), entry('own-old'), entry('content', {}, { addon: { kind: 'content', parents: [] } }), entry('a2')]
    const plan = planCollection(entries, ctx({ mine: new Set(['own', 'own-old']), installed: (slug) => slug === 'market-here' }))
    const e = env({ have: ['market-here'], serverSays: [['a1', 'subscribed'], ['here', 'already'], ['own', 'subscribed'], ['own-old', 'already'], ['content', 'subscribed'], ['a2', 'subscribed']] })
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'DELETE:own', 'DELETE:content', 'install:a1', 'install:a2'])
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['a1', 'installed'], ['here', 'here'], ['own', 'skipped'], ['own-old', 'skipped'], ['content', 'skipped'], ['a2', 'installed']])
    expect(e.markHere).toHaveBeenCalledTimes(3)
    expect(out.undoFailed).toEqual([])
  })

  it('C3: the card\'s data choice is kept for each code add-on this run subscribed, before it installs; never for one the account already had, content, or a skipped one', async () => {
    const entries = [entry('a1'), entry('had'), entry('own'), entry('content', {}, { addon: { kind: 'content', parents: [] } }), entry('a2')]
    const plan = planCollection(entries, ctx({ mine: new Set(['own']) }))
    let e!: ReturnType<typeof env>
    const saveDataAccess = vi.fn(async (card: MarketCard) => { e.log.push(`data:${card.id}`) })
    e = env({ serverSays: [['a1', 'subscribed'], ['had', 'already'], ['own', 'subscribed'], ['content', 'subscribed'], ['a2', 'subscribed']], saveDataAccess })
    await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'DELETE:own', 'DELETE:content', 'data:a1', 'install:a1', 'install:had', 'data:a2', 'install:a2'])
    // one by one too; a failed save never stops the install; signed in as someone else meanwhile → nothing written
    const e2 = env({ mode: 'each', saveDataAccess: vi.fn(async () => { throw new Error('offline') }) })
    expect((await runCollectionPlan(planCollection([entry('n1')], ctx()), e2)).results[0].outcome).toBe('installed')
    let who = 'acc-1'
    const e3 = env({ serverSays: [['a1', 'subscribed']], saveDataAccess: vi.fn(async () => {}), currentAccount: async () => who })
    e3.subscribeAll = vi.fn(async () => { who = 'acc-2'; return { items: [{ addonId: 'a1', result: 'subscribed' as const, reason: null }] } })
    await runCollectionPlan(planCollection([entry('a1')], ctx()), e3)
    expect(e3.saveDataAccess).not.toHaveBeenCalled()
    // one by one: the server says the account already had it (created: false) → its choice stays as it was
    const e4 = env({ mode: 'each', saveDataAccess: vi.fn(async () => {}), subscribeOne: vi.fn(async (id: string) => ({ itemId: id, subscribed: true, created: id !== 'had' })) })
    const out4 = await runCollectionPlan(planCollection([entry('had'), entry('n1')], ctx()), e4)
    expect((e4.saveDataAccess as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].id)).toEqual(['n1'])
    expect(out4.results.map((r) => [r.addonId, r.outcome])).toEqual([['had', 'installed'], ['n1', 'installed']])
  })

  it('R2 P0-4 a "no" on the card that could not be kept here: that entry is subscribed but not installed; any other failed save still installs', async () => {
    const plan = planCollection([entry('a1'), entry('a2')], ctx())
    const e = env({ serverSays: [['a1', 'subscribed'], ['a2', 'subscribed']], saveDataAccess: vi.fn(async (c: MarketCard) => { if (c.id === 'a1') throw new DataChoiceNotSavedError(); throw new Error('offline') }) })
    const out = await runCollectionPlan(plan, e)
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['a1', 'dataNotSaved'], ['a2', 'installed']])
    expect(e.log).toEqual(['POST', 'install:a2'])
    expect(retryLater(out.results[0])).toBe(false) // subscribed: offered under Subscribed add-ons, not as new
  })

  it('content add-ons (C7): placed in the vault, never installed as a plugin; already there = only subscribed; a failed placement keeps the others', async () => {
    const c = (id: string) => entry(id, {}, { addon: { kind: 'content', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }] } })
    const plan = planCollection([entry('a1'), c('c-new'), c('c-there'), c('c-fail')], ctx({ content: (id) => (id === 'c-there' ? 'there' : 'absent') }))
    let e!: ReturnType<typeof env>
    const placeContent = vi.fn(async (card: MarketCard) => { e.log.push(`place:${card.id}`); return card.id === 'c-fail' ? { ok: false, error: 'exists' } : { ok: true } })
    e = env({ serverSays: [['a1', 'subscribed'], ['c-new', 'subscribed'], ['c-there', 'subscribed'], ['c-fail', 'subscribed']], placeContent })
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'install:a1', 'place:c-new', 'place:c-fail'])
    expect(out.results.map((r) => [r.addonId, r.outcome, r.error ?? null])).toEqual([['a1', 'installed', null], ['c-new', 'installed', null], ['c-there', 'here', null], ['c-fail', 'notInstalled', 'exists']])
    expect(e.markHere).toHaveBeenCalledTimes(1) // only the plugin: content is never "installed here" as a plugin
    expect(e.unsubscribe).not.toHaveBeenCalled()
  })

  it('a failed install does not undo the others; the limit and an item gone meanwhile are said per entry', async () => {
    const plan = planCollection([entry('a1'), entry('a2'), entry('a3'), entry('a4')], ctx())
    const e = env({ serverSays: [['a1', 'subscribed'], ['a2', 'subscribed'], ['a3', 'limit']] })
    ;(e.install as ReturnType<typeof vi.fn>).mockImplementation(async (c: MarketCard) => ({ ok: c.id !== 'a1' }))
    const out = await runCollectionPlan(plan, e)
    expect(out.results.map((r) => r.outcome)).toEqual(['notInstalled', 'installed', 'limit', 'unavailable'])
    expect(e.unsubscribe).not.toHaveBeenCalled()
  })

  it('an original that does not install: its entries are not subscribed (taken off again), the rest go on', async () => {
    const two = entry('two', {}, { addon: { kind: 'adapter', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: null }, { id: 'p-ink', name: 'Ink', packageId: 'ink', minVersion: null }] } })
    const plan = planCollection([entry('a1'), two], ctx({ plugins: [tally], baseReads: new Map([['ink', { ok: true, card: { id: 'p-ink', name: 'Ink' } as MarketCard }]]) }))
    expect(plan.bases.map((b) => b.p.packageId)).toEqual(['ink'])
    const e = env({ serverSays: [['a1', 'subscribed'], ['two', 'subscribed']] })
    ;(e.installBase as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ ok: false }))
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'DELETE:two', 'install:a1'])
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['a1', 'installed'], ['two', 'baseFailed']])
  })

  it('the account moved before anything: nothing subscribed; while installing: the rest are left for later', async () => {
    const plan = planCollection([entry('a1'), entry('a2')], ctx())
    const before = env({ currentAccount: async () => 'someone-else' })
    await expect(runCollectionPlan(plan, before)).rejects.toBeInstanceOf(AccountMovedError)
    expect(before.subscribeAll).not.toHaveBeenCalled()
    let n = 0
    const during = env({ serverSays: [['a1', 'subscribed'], ['a2', 'subscribed']], currentAccount: async () => (++n <= 3 ? 'acc-1' : 'someone-else') })
    const out = await runCollectionPlan(plan, during)
    expect(out.results.map((r) => r.outcome)).toEqual(['installed', 'accountMoved'])
    expect(during.log).toEqual(['POST', 'install:a1'])
  })

  it('the account moved while taking skipped ones off: no take-off goes out as the new account; the rest are reported', async () => {
    const plan = planCollection([entry('a1'), entry('own'), entry('own2')], ctx({ mine: new Set(['own', 'own2']) }))
    let n = 0
    const e = env({ serverSays: [['a1', 'subscribed'], ['own', 'subscribed'], ['own2', 'subscribed']], currentAccount: async () => (++n <= 3 ? 'acc-1' : 'someone-else') })
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'DELETE:own'])
    expect(out.undoFailed).toEqual(['own2'])
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['a1', 'accountMoved'], ['own', 'skipped'], ['own2', 'skipped']])
  })

  it('a skipped entry that took the last free place: once it is off again, the wanted one at the limit is subscribed on its own', async () => {
    const plan = planCollection([entry('content', {}, { addon: { kind: 'content', parents: [] } }), entry('a1')], ctx())
    const e = env({ serverSays: [['content', 'subscribed'], ['a1', 'limit']] })
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['POST', 'DELETE:content', 'PUT:a1', 'install:a1'])
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['content', 'skipped'], ['a1', 'installed']])
    expect(out.recorded).toBe(true)
  })

  it('the server records the collection only when it subscribed something or found it subscribed', async () => {
    const plan = planCollection([entry('a1'), entry('a2')], ctx())
    expect((await runCollectionPlan(plan, env({ serverSays: [['a1', 'limit'], ['a2', 'unavailable']] }))).recorded).toBe(false)
    expect((await runCollectionPlan(plan, env({ serverSays: [['a1', 'already'], ['a2', 'limit']] }))).recorded).toBe(true)
  })

  it('what changed while it ran is not installed without asking again: an "already here" copy gone, an original gone', async () => {
    const plan = planCollection([entry('here'), entry('a1')], ctx({ installed: (slug) => slug === 'market-here' }))
    let plugins: AmadeusPlugin[] = [tally]
    const e = env({ subscribeAll: vi.fn(async () => { plugins = []; return { items: [{ addonId: 'here', result: 'already' as const, reason: null }, { addonId: 'a1', result: 'subscribed' as const, reason: null }] } }) })
    e.plugins = () => plugins
    const out = await runCollectionPlan(plan, e)
    expect(e.install).not.toHaveBeenCalled()
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['here', 'notInstalled'], ['a1', 'notInstalled']])
  })

  it('a skipped one that cannot be taken off again is reported, not hidden', async () => {
    const plan = planCollection([entry('a1'), entry('own')], ctx({ mine: new Set(['own']) }))
    const e = env({ serverSays: [['a1', 'subscribed'], ['own', 'subscribed']], unsubscribe: vi.fn(async () => { throw new Error('offline') }) })
    expect((await runCollectionPlan(plan, e)).undoFailed).toEqual(['own'])
  })

  it('new entries of a subscribed collection go one by one (another one-click call would subscribe again what was dropped)', async () => {
    const plan = planCollection([entry('n1'), entry('n2'), entry('own')], ctx({ mine: new Set(['own']) }))
    const e = env({ mode: 'each' })
    ;(e.subscribeOne as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => { e.log.push(`PUT:${id}`); if (id === 'n1') throw new Error('Too many') })
    const out = await runCollectionPlan(plan, e)
    expect(e.subscribeAll).not.toHaveBeenCalled()
    expect(e.log).toEqual(['PUT:n1', 'PUT:n2', 'install:n2'])
    expect(out.results.map((r) => [r.addonId, r.outcome, r.error])).toEqual([['n1', 'failed', 'Too many'], ['n2', 'installed', undefined], ['own', 'skipped', undefined]])
  })

  it('entry by entry: once the account changed, no more subscribe goes out', async () => {
    const plan = planCollection([entry('n1'), entry('n2')], ctx())
    let n = 0
    const e = env({ mode: 'each', currentAccount: async () => (++n <= 3 ? 'acc-1' : 'someone-else') })
    const out = await runCollectionPlan(plan, e)
    expect(e.log).toEqual(['PUT:n1'])
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['n1', 'accountMoved'], ['n2', 'movedBefore']])
  })
})

describe('this device\'s record of subscribed collections', () => {
  it('remembers every entry at subscribe time; only later ones are new; per account; can be forgotten', () => {
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter' }, ['a1', 'gone', 'own'])
    const rec = collectionRecords('acc-1')[0]
    expect(rec.known).toEqual(['a1', 'gone', 'own'])
    const d = { id: 'c1', items: [entry('a1'), entry('a3'), entry('gone', { available: false, item: null })] } as never
    expect(newEntries(rec, d).map((e) => e.addonId)).toEqual(['a3'])
    expect(collectionRecords('acc-2')).toEqual([])
    rememberCollection('acc-1', { id: 'c1', parentId: 'p-tally', name: 'Starter' }, ['a3'])
    expect(collectionRecords('acc-1')[0].known).toEqual(['a1', 'gone', 'own', 'a3'])
    forgetCollection('acc-1', 'c1')
    expect(collectionRecords('acc-1')).toEqual([])
  })
})

// ── S9: the skip list, the account's subscribed collections, what was seen (C6b) ──
describe('S9: the capability bit', () => {
  beforeEach(() => resetSubscriptionsForTest())
  it('only `collectionSubscriptions: true` on /market/mine counts; read with the own-items answer (one request); a failed read = not known', async () => {
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [{ id: 'own1' }], dryRun: true, collectionSubscriptions: true } })
    expect(await collectionSubsKnown('acc-1')).toBe(true)
    expect([...(await myItemIdsKnown('acc-1'))!]).toEqual(['own1'])
    expect(calls.filter((c) => c.path === '/market/mine')).toHaveLength(1)
    resetSubscriptionsForTest()
    for (const v of [undefined, 'true', 1, false]) {
      routes['GET /market/mine'] = () => ({ status: 200, json: { items: [], ...(v === undefined ? {} : { collectionSubscriptions: v }) } })
      resetSubscriptionsForTest()
      expect(await collectionSubsKnown('acc-1')).toBe(false)
      expect(await collectionSubsNow()).toBe(false)
    }
    resetSubscriptionsForTest()
    routes['GET /market/mine'] = () => ({ status: 500, json: {} })
    expect(await collectionSubsKnown('acc-1')).toBeNull() // not known, which is not "no"
    expect(await collectionSubsNow()).toBeNull() // R3 P1-4: right before the one click too (not the old way)
    // A5: a 200 whose body could not be read (the account bridge answers json: null) is not known either, not "no"
    for (const json of [null, 'oops', [1]]) {
      resetSubscriptionsForTest()
      routes['GET /market/mine'] = () => ({ status: 200, json })
      expect(await collectionSubsKnown('acc-1')).toBeNull()
      expect(await myItemIdsKnown('acc-1')).toBeNull()
      expect(await collectionSubsNow()).toBeNull()
    }
  })
  it('right before the one click it is read again (a remembered "yes" is not trusted)', async () => {
    let on = true
    routes['GET /market/mine'] = () => ({ status: 200, json: { items: [], ...(on ? { collectionSubscriptions: true } : {}) } })
    expect(await collectionSubsKnown('acc-1')).toBe(true)
    on = false
    expect(await collectionSubsNow()).toBe(false)
    expect(calls.filter((c) => c.path === '/market/mine')).toHaveLength(2)
  })
})

describe('S9: the one click with a skip list', () => {
  /** A server that takes the skip list (S9) or ignores it (older): the same entries, the same accounts. */
  function serverEnv(kind: 'S9' | 'old', over: Partial<RunEnv> = {}, says: Record<string, 'subscribed' | 'already' | 'unavailable'> = {}) {
    const log: string[] = []
    const sent: Array<string[] | null> = []
    const e: RunEnv & { log: string[]; sent: Array<string[] | null> } = {
      account: 'acc-1', currentAccount: async () => 'acc-1', installBase: vi.fn(async () => ({ ok: true })), plugins: () => [tally], mode: 'all',
      subscribeAll: vi.fn(async (skip: string[] | null) => {
        sent.push(skip); log.push('POST')
        const honour = kind === 'S9' && skip
        const items = Object.entries(says).map(([addonId, r]) => ({ addonId, result: r !== 'subscribed' ? r : honour && skip.includes(addonId) ? 'skipped' as const : r, reason: null }))
        return { items, ...(honour ? { skipped: items.filter((x) => x.result === 'skipped').length, skipIgnored: skip.filter((x) => !(x in says)) } : {}) } as OneClickAnswer
      }),
      subscribeOne: vi.fn(async (id: string) => { log.push(`PUT:${id}`) }),
      unsubscribe: vi.fn(async (id: string) => { log.push(`DELETE:${id}`) }),
      install: vi.fn(async (c: MarketCard) => { log.push(`install:${c.id}`); return { ok: true } }),
      installed: () => false, markHere: vi.fn(), log, sent, ...over,
    }
    return e
  }
  const entries = () => [entry('a1'), entry('own'), entry('new', {}, { minAppVersion: '99.0.0' }), entry('gone', { available: false, reason: 'unlisted' }), entry('had')]
  const planOf = () => planCollection(entries(), ctx({ mine: new Set(['own']) }))
  const says = { a1: 'subscribed', own: 'subscribed', new: 'subscribed', gone: 'unavailable', had: 'already' } as const

  it('the server says it takes one: the skipped entries go with the call and nothing is taken off afterwards', async () => {
    const e = serverEnv('S9', { takesSkip: async () => true }, says)
    const out = await runCollectionPlan(planOf(), e)
    expect(e.sent).toEqual([['own', 'new', 'gone']]) // what this device does not take ("had" is taken: already subscribed)
    expect(e.log).toEqual(['POST', 'install:a1', 'install:had'])
    expect(e.unsubscribe).not.toHaveBeenCalled()
    expect(out.skipSent).toBe(true)
    expect(out.recorded).toBe(true)
    expect(out.results.map((r) => [r.addonId, r.outcome])).toEqual([['a1', 'installed'], ['own', 'skipped'], ['new', 'skipped'], ['gone', 'skipped'], ['had', 'installed']])
  })

  it('no capability (or not asked): no skip list; the skipped ones the server subscribed come off one by one, as before', async () => {
    for (const takesSkip of [async () => false, undefined]) {
      const e = serverEnv('old', takesSkip ? { takesSkip } : {}, says)
      const out = await runCollectionPlan(planOf(), e)
      expect(e.sent).toEqual([null])
      expect(e.log).toEqual(['POST', 'DELETE:own', 'DELETE:new', 'install:a1', 'install:had'])
      expect(out.skipSent).toBe(false)
    }
  })

  it('negative control: a skip list sent to an older server is ignored — it subscribes them, and only the sweep takes them off', async () => {
    const e = serverEnv('old', { takesSkip: async () => true }, says)
    const out = await runCollectionPlan(planOf(), e)
    expect(e.sent).toEqual([['own', 'new', 'gone']])
    expect(e.log).toEqual(['POST', 'DELETE:own', 'DELETE:new', 'install:a1', 'install:had'])
    expect(out.answer).not.toHaveProperty('skipped')
  })

  it('an entry the collection gained after the card was drawn is not in the skip list: subscribed by the server, taken off again', async () => {
    const e = serverEnv('S9', { takesSkip: async () => true }, { ...says, late: 'subscribed' })
    await runCollectionPlan(planOf(), e)
    expect(e.log).toEqual(['POST', 'DELETE:late', 'install:a1', 'install:had'])
  })

  it('R3 P1-4 whether the server takes one cannot be told right before (not known): nothing is subscribed or taken off; asked again it goes', async () => {
    const e = serverEnv('S9', { takesSkip: async () => null }, says)
    await expect(runCollectionPlan(planOf(), e)).rejects.toThrow()
    expect(e.subscribeAll).not.toHaveBeenCalled()
    expect(e.unsubscribe).not.toHaveBeenCalled()
    expect(e.install).not.toHaveBeenCalled()
    const again = serverEnv('S9', { takesSkip: async () => true }, says)
    const out = await runCollectionPlan(planOf(), again)
    expect(again.sent).toEqual([['own', 'new', 'gone']])
    expect(out.skipSent).toBe(true)
  })

  it('a skipped entry the server no longer has (skipIgnored) says so after the run; the capability is asked once, only for the one click', async () => {
    const takesSkip = vi.fn(async () => true)
    const { own: _own, ...rest } = says
    const e = serverEnv('S9', { takesSkip }, rest)
    const out = await runCollectionPlan(planOf(), e)
    expect(out.answer?.skipIgnored).toEqual(['own'])
    expect(out.results.find((r) => r.addonId === 'own')).toMatchObject({ outcome: 'skipped', skip: 'mine', notInCollection: true })
    expect(out.results.find((r) => r.addonId === 'new')).not.toHaveProperty('notInCollection')
    expect(takesSkip).toHaveBeenCalledTimes(1)
    const each = serverEnv('S9', { takesSkip, mode: 'each' })
    await runCollectionPlan(planCollection([entry('n1')], ctx()), each)
    expect(takesSkip).toHaveBeenCalledTimes(1) // entry by entry: never asked, never a one click
    expect(each.subscribeAll).not.toHaveBeenCalled()
  })

  it('the answer: `skipped` / `skipIgnored` only when the server sent them (no skip list = no new keys)', async () => {
    expect(parseOneClick({ items: [{ addonId: 'a', result: 'subscribed' }] })).toEqual({ items: [{ addonId: 'a', result: 'subscribed', reason: null }] })
    expect(parseOneClick({ items: [{ addonId: 'a', result: 'skipped' }, { addonId: 'b', result: 'bogus' }], skipped: 1, skipIgnored: ['x', 7, ''] }))
      .toEqual({ items: [{ addonId: 'a', result: 'skipped', reason: null }], skipped: 1, skipIgnored: ['x'] })
    routes['POST /market/collections/c1/subscribe'] = () => ({ status: 200, json: { items: [] } })
    await subscribeCollection('c1')
    await subscribeCollection('c1', null)
    await subscribeCollection('c1', ['a', 'b'])
    await subscribeCollection('c1', [])
    expect(calls.map((c) => c.body)).toEqual([undefined, undefined, { skip: ['a', 'b'] }, { skip: [] }])
  })
})

describe('S9: the account\'s subscribed collections', () => {
  const ITEM = (over: Record<string, unknown> = {}) => ({
    collectionId: 'c1', subscribedAt: '2026-12-11T00:00:00Z', available: true, reason: null,
    collection: { id: 'c1', name: 'Starter', summary: 'S', owner: 'kai', parentId: 'p-tally', parent: { id: 'p-tally', name: 'Tally', installSlug: 'market-p-tally', packageId: 'tally' } },
    snapshot: ['a1', 'a2'], seen: ['a1', 'a2'], items: ['a1', 'a2', 'a3'], newItems: ['a3'], ...over,
  })
  it('lists them; one that cannot be used keeps its last name, says why, and has no entries (not known, not "none")', async () => {
    routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { items: [
      ITEM(),
      ...['deleted', 'parent_gone', 'parent_unavailable', 'parent_closed', 'unlisted', 'rejected'].map((reason, i) => ITEM({ collectionId: `g${i}`, available: false, reason, items: null, newItems: [], collection: { id: `g${i}`, name: `Old ${i}`, summary: '', owner: 'kai', parentId: null, parent: null } })),
      { bogus: true },
    ] } })
    const l = await listSubscribedCollections()
    expect(l[0]).toEqual({ id: 'c1', subscribedAt: '2026-12-11T00:00:00Z', available: true, reason: null, name: 'Starter', summary: 'S', owner: 'kai', parentId: 'p-tally',
      parent: { id: 'p-tally', name: 'Tally', installSlug: 'market-p-tally', packageId: 'tally' }, seen: ['a1', 'a2'], items: ['a1', 'a2', 'a3'], newItems: ['a3'] })
    expect(l.slice(1).map((x) => [x.name, x.available, x.reason, x.items, x.newItems])).toEqual(
      ['deleted', 'parent_gone', 'parent_unavailable', 'parent_closed', 'unlisted', 'rejected'].map((r, i) => [`Old ${i}`, false, r, null, []]))
    expect(parseSubscribedCollections({ items: [ITEM({ available: false, reason: null, items: ['a1'], newItems: ['a1'] })] })[0]).toMatchObject({ reason: 'unknown', items: null, newItems: [] })
    expect(() => parseSubscribedCollections({})).toThrow()
  })

  it('"N new" = newItems; "Not now" sends everything in it now; after subscribing the new ones: seen + handled, left-to-try-again ones stay new', async () => {
    const [s] = parseSubscribedCollections({ items: [ITEM({ seen: ['a1', 'gone-meanwhile'], items: ['a1', 'a2', 'a3', 'a4'], newItems: ['a2', 'a3', 'a4'] })] })
    expect(s.newItems).toHaveLength(3)
    expect(seenAll(s)).toEqual(['a1', 'a2', 'a3', 'a4'])
    // a3 failed (to try again); a4 was added after the list was read (not handled): both stay new; order = the collection's
    expect(seenAfterEach(s, ['a4', 'a1', 'a2', 'a3'], new Set(['a2']))).toEqual(['a1', 'a2'])
    routes['PUT /market/collections/c1/seen'] = () => ({ status: 200, json: {} })
    routes['GET /market/subscriptions/collections'] = () => ({ status: 200, json: { items: [ITEM({})] } })
    await setCollectionSeen('c1', ['a1', 'a2', 'a1'])
    expect(calls.at(-1)).toEqual({ path: '/market/collections/c1/seen', method: 'PUT', body: { seen: ['a1', 'a2'] } })
  })

  it('after the one click with a skip list: the server counted all as seen; ones left to try again and ones the card did not show are not (null = nothing to send)', () => {
    const answer: OneClickAnswer = { items: ['a1', 'a2', 'late', 'a3'].map((addonId) => ({ addonId, result: 'subscribed' as const, reason: null })) }
    expect(seenAfterOneClick(answer, new Set(['a1', 'a2', 'a3']), new Set(['a2']))).toEqual(['a1', 'a3'])
    expect(seenAfterOneClick(answer, new Set(['a1', 'a2', 'late', 'a3']), new Set())).toBeNull()
  })

  it('unsubscribing from a collection is one DELETE on the collection, never on its add-ons', async () => {
    routes['DELETE /market/collections/c1/subscription'] = () => ({ status: 200, json: { collectionId: 'c1', subscribed: false, removed: true } })
    await unsubscribeCollection('c1')
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['DELETE /market/collections/c1/subscription'])
  })

  it('a detail\'s entries keep what the server read for the row (touches / absorbedBy) beside the card, only when it sent them', () => {
    const d = parseCollectionDetail({ id: 'c1', items: [
      { addonId: 'a1', available: true, item: card('a1'), touches: { code: true }, absorbedBy: [] },
      { addonId: 'c1', available: true, item: card('c1'), absorbedBy: [] },
      { addonId: 'a2', available: true, item: card('a2') },
    ] })
    expect(d.items.map((e) => e.facts)).toEqual([{ absorbedBy: [], touches: { code: true } }, { absorbedBy: [] }, undefined])
  })
})
