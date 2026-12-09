// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import type { MarketCard } from '../types'
import {
  AccountMovedError, collectionRecords, createCollection, editCollectionText, forgetCollection, getCollection, listCollections, newEntries, parseCollectionDetail,
  planCollection, readPlanBases, rememberCollection, replaceCollectionItems, reportCollection, runCollectionPlan, subscribeCollection,
  type CollectionEntry, type PlanContext, type RunEnv,
} from './marketCollections'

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

  it('a missing original is installed first (once for all, the strictest need); one the Store cannot give skips its entries', async () => {
    const two = entry('two', {}, { addon: { kind: 'adapter', parents: [{ id: 'p-tally', name: 'Tally', packageId: 'tally', minVersion: '1.0.0' }, { id: 'p-ink', name: 'Ink', packageId: 'ink', minVersion: '2.0.0' }] } })
    const draft = planCollection([entry('a1', {}, {}, { minVersion: '1.1.0' }), entry('a2'), two], ctx({ plugins: [] }))
    expect(draft.entries.map((e) => [e.addonId, e.action, e.needs])).toEqual([['a1', 'install', ['tally']], ['a2', 'install', ['tally']], ['two', 'install', ['tally', 'ink']]])
    expect(draft.bases.map((b) => [b.p.packageId, b.p.minVersion])).toEqual([['tally', '1.1.0'], ['ink', '2.0.0']])
    const detail = vi.fn(async (id: string) => (id === 'p-tally' ? { id, name: 'Tally', latestVersion: '1.2.0' } : { id, name: 'Ink', latestVersion: '1.5.0' }) as MarketCard)
    const reads = await readPlanBases(draft, '2.15.0', detail)
    expect(detail).toHaveBeenCalledTimes(2)
    expect(reads.get('tally')?.ok).toBe(true)
    expect(reads.get('ink')).toMatchObject({ ok: false, problem: 'storeOld', version: '1.5.0', need: '2.0.0' })
    const plan = planCollection([entry('a1', {}, {}, { minVersion: '1.1.0' }), entry('a2'), two], ctx({ plugins: [], baseReads: reads }))
    expect(plan.entries.map((e) => [e.addonId, e.action, e.skip, e.detail])).toEqual([['a1', 'install', null, null], ['a2', 'install', null, null], ['two', 'skip', 'baseUnavailable', 'Ink']])
    expect(plan.bases.map((b) => b.p.packageId)).toEqual(['tally'])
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
