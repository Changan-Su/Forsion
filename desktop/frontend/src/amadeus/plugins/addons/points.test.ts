// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'
import type { PluginAddonBase } from './types'
import { installedPluginFields } from '@amadeus-shared/pluginSource'
import { setLocaleGlobal } from '../../../i18n'
import { PLUGIN_VIEW_HOST_ATTR, clearPluginViewModes } from '../pluginViewModes'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [] },
}))

const { usePluginStore } = await import('../pluginStore')
const { addonHooks } = await import('./hookTable')
const { addonViewMounted } = await import('./host')
const { setAddonsEnabledForTest } = await import('./flag')
const { actualAddonHits, addonPointInfo, viewActionsPoint } = await import('./points')
const { setAddonDataGrantForTest, resetAddonDataForTest, SEALED_BASES } = await import('./data')
const { addonFaults, resetAddonFaultsForTest } = await import('./attribution')
const { ADDON_STEP_TIMEOUT_MS } = await import('./commands')
const { resetMenuAddonsForTest } = await import('./menu')
const globals = globalThis as typeof globalThis & { __pointCtx: Record<string, PluginContext>; IS_REACT_ACT_ENVIRONMENT?: boolean }
const contexts = globals.__pointCtx = {} as Record<string, PluginContext & {
  base: PluginAddonBase
  bases: Record<string, PluginAddonBase>
}>
const state = () => usePluginStore.getState()
const BOARD = 'sample-board'
const ADDON = 'sample-board-addon'
const MARKET = 'market-11111111-1111-4111-8111-111111111111'
const source = (id: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({
  id, name: id, version: '1.0.0', apiVersion: 1, code: `globalThis.__pointCtx["${id}"] = ctx`, ...over,
})
const addon = (id = ADDON, bases = [BOARD]) => source(id, { apiVersion: 2, dev: id !== MARKET, extends: bases.map(id => ({ id })) })
const load = async (...plugins: ExternalPluginSource[]) => {
  env.sources = plugins.length ? plugins : [source(BOARD), addon()]
  await state().loadExternal()
  expect(state().lastSetupError).toEqual({})
  for (const p of env.sources) expect(state().activeIds).toContain(p.id)
}
const ext = (id = BOARD) => contexts[id].ext!
const point = (name: string, id = ADDON) => contexts[id].base!.point(name)
const button = (text = 'Run') => Object.assign(document.createElement('button'), { textContent: text })
const cleanup: (() => void)[] = []
function view(base = BOARD, id = 'board') {
  const root = document.body.appendChild(document.createElement('div'))
  root.setAttribute(PLUGIN_VIEW_HOST_ATTR, '')
  const detach = addonViewMounted(base, id, root)
  const close = () => { detach(); clearPluginViewModes(root); root.remove() }
  cleanup.push(close)
  return { root, close, target: root.appendChild(document.createElement('header')) }
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
const settle = async () => { await act(async () => { await import('../contextMenuSurface'); await new Promise(r => setTimeout(r, 0)) }) }
const menuButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu button')]
const menuLabels = () => menuButtons().map(b => b.textContent?.trim())
async function openMenu(name: string, subject: unknown, anchor: HTMLElement, keepOpen = false, base = BOARD) {
  const handle = contexts[base].ui!.contextMenu!({ anchor }, [{ label: 'Edit', run() {} }], { point: name, subject, keepOpen })
  await settle()
  return handle
}

beforeEach(() => {
  globals.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  window.tangu = { pluginAddonPointsEnabled: () => true } as typeof window.tangu
  setAddonsEnabledForTest(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  act(() => {
    for (const close of cleanup.splice(0)) close()
    for (const id of [...state().activeIds].reverse()) state().disable(id)
  })
  for (const id of Object.keys(contexts)) delete contexts[id]
  setLocaleGlobal('zh')
  resetMenuAddonsForTest()
  resetAddonDataForTest()
  setAddonDataGrantForTest(null)
  resetAddonFaultsForTest()
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('named mounts', () => {
  it('remounts once after innerHTML redraw and binds a replacement only by name, never by CSS or data-ext', async () => {
    await load()
    const subject = { deck: { id: 1 } }
    const make = vi.fn((_data: unknown) => button())
    const revoke = point('toolbar').add(make)
    const { root, target } = view()
    const old = ext().mount('toolbar', target, subject)
    expect(old).not.toHaveProperty('forget')
    subject.deck.id++
    expect(make.mock.calls[0][0]).toEqual({ deck: { id: 1 } })
    expect(Object.isFrozen((make.mock.calls[0][0] as typeof subject).deck)).toBe(true)
    const original = target.querySelector('button')
    expect(original).toBeTruthy()
    for (let i = 0; i < 3; i++) {
      target.innerHTML = '<span>Updated</span>'
      await flush()
      expect([...target.querySelectorAll('button')]).toEqual([original])
    }
    expect(make).toHaveBeenCalledTimes(1)
    root.innerHTML = '<aside data-ext="toolbar"></aside><nav class="new"></nav>'
    await flush()
    expect(actualAddonHits(ADDON)).toEqual([])
    const next = root.querySelector('nav')!
    const off = ext().mount('toolbar', next, subject)
    old()
    expect(root.querySelectorAll('button')).toHaveLength(1)
    expect(next.querySelector('button')).toBeTruthy()
    expect(make.mock.calls[1][0]).toEqual({ deck: { id: 2 } })
    off()
    expect(root.querySelector('button')).toBeNull()
    ext().mount('toolbar', next)
    revoke()
    expect(root.querySelector('button')).toBeNull()
    expect(addonPointInfo(ADDON)).toEqual([])
  })

  it('keeps simultaneous view instances independent, including pause, resume and disposal', async () => {
    await load()
    const a = view(), b = view()
    for (const v of [a, b]) ext().mount('toolbar', v.target)
    point('toolbar').add(() => button())
    const [hook] = addonHooks.byAddon(ADDON)
    expect(actualAddonHits(ADDON).map(h => h.target)).toEqual([a.target, b.target])
    addonHooks.setStatus(hook.id, 'paused')
    await flush()
    expect(document.querySelectorAll('button')).toHaveLength(0)
    addonHooks.setStatus(hook.id, 'ok')
    await flush()
    expect(document.querySelectorAll('button')).toHaveLength(2)
    a.close()
    expect(b.target.querySelectorAll('button')).toHaveLength(1)
    state().disable(ADDON)
    expect(b.target.querySelectorAll('button')).toHaveLength(0)
  })

  it('does not move base nodes, foreign targets, another contribution or active content', async () => {
    await load(source(BOARD), source('notes'), addon(), addon('second'))
    const { target } = view()
    const foreign = view('notes')
    expect(() => ext().mount('toolbar', foreign.target)).toThrow(/own mounted view/)
    ext().mount('toolbar', target)
    expect(() => point('toolbar').add(target)).toThrow(/new element/)
    for (const tag of ['style', 'link', 'script']) {
      const el = button()
      el.append(document.createElement(tag))
      expect(() => point('toolbar').add(el)).toThrow(/style/)
      expect(() => point('toolbar').add(document.createElement(tag))).toThrow(/style/)
    }
    const first = button('First')
    point('toolbar').add(first)
    expect(() => point('toolbar', 'second').add(first)).toThrow(/new element/)
    expect(() => point('toolbar').add(button())).toThrow(/Duplicate/)
    point('toolbar', 'second').add(button('Second'))
    expect(target.textContent).toBe('FirstSecond')
    state().disable(ADDON)
    expect(target.textContent).toBe('Second')
  })

  it('attributes factory errors and discards a factory that closes its own generation', async () => {
    await load()
    const { target } = view()
    ext().mount('toolbar', target)
    point('toolbar').add(() => { throw new Error('factory failed') })
    expect(addonFaults(ADDON)[0].hookId).toBe(addonHooks.byAddon(ADDON)[0].id)
    point('toolbar').add(() => { state().disable(ADDON); return button() }, { id: 'late' })
    expect(target.childElementCount).toBe(0)
  })

  it('distinguishes an actual text read from the same selector after a redraw and keeps point hits out of history', async () => {
    await load()
    const { root, target, close } = view()
    target.textContent = 'Notes'
    const reader = contexts[ADDON].base!.view('board')
    expect(reader.text('header')).toBe('Notes')
    expect(actualAddonHits(ADDON)[0].target).toBe(target)
    root.innerHTML = '<header>Work</header>'
    expect(actualAddonHits(ADDON)).toEqual([])
    ext().mount('toolbar', root)
    point('toolbar').add(button())
    const hook = addonHooks.byAddon(ADDON, 'point')[0]
    reader.insert('header', button('Anchor'), { id: hook.id })
    expect(root.querySelectorAll('button')).toHaveLength(2)
    expect(actualAddonHits(ADDON).map(h => h.name)).toEqual(['toolbar', 'header'])
    close()
    expect(localStorage.getItem('forsion.addonAnchors.v1') ?? '').not.toContain('toolbar')
  })

  it('follows both host header APIs and actions replacement without duplicating buttons', async () => {
    await load()
    const { root, close } = view()
    const ui = contexts[BOARD].ui!
    point(viewActionsPoint('board')).add(button('Extra'))
    const modes = ui.setViewModes!(root, { modes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], value: 'a' })
    expect(modes.actions.textContent).toBe('Extra')
    const head = ui.setViewHead!(root, { actions: button('Base') })
    expect(modes.actions.textContent).toBe('')
    expect(head.actions.textContent).toBe('BaseExtra')
    head.update({ actions: button('Next') })
    await flush()
    expect(head.actions.textContent).toBe('NextExtra')
    const replacement = ui.setViewHead!(root)
    head.dispose()
    expect(replacement.actions.textContent).toBe('Extra')
    expect(head.actions.textContent).toBe('Next')
    replacement.dispose()
    expect(modes.actions.textContent).toBe('Extra')
    close()
    expect(modes.actions.textContent).toBe('')
  })

  it('exposes actual targets by identity, separate from names, unplaced watches and selectors that missed', async () => {
    await load()
    const a = view(), b = view()
    a.target.className = b.target.className = 'tools'
    ext().mount('toolbar', a.target)
    const anchor = contexts[ADDON].base!.view('board')
    anchor.insert('header', button(), { id: 'old' })
    anchor.on('.tools', 'click', () => {})
    anchor.insert('.absent', button(), { id: 'missing' })
    point('toolbar').add(button())
    const hits = actualAddonHits(ADDON)
    expect(hits.filter(h => h.target === a.target).map(h => h.source)).toEqual(['anchor', 'anchor', 'point'])
    expect(hits.filter(h => h.target === b.target).map(h => h.name)).toEqual(['.tools'])
    expect(hits.every(h => h.viewId === 'board' && h.baseId === BOARD && addonHooks.get(h.hookId))).toBe(true)
    expect(addonPointInfo(ADDON)).toEqual([expect.objectContaining({ name: 'toolbar', kind: 'mount' })])
    a.close()
    expect(actualAddonHits(ADDON).every(h => h.target === b.target)).toBe(true)
  })
})

describe('menu', () => {
  it.each(['web', 'native'] as const)('prepares the same subject before %s closes and rejects an unmounted view', async mode => {
    await load()
    const { target, close } = view()
    const run = vi.fn()
    point('card.menu').add({ id: 'read', label: 'Read', run })
    let pick!: (value: unknown) => void
    const native = mode === 'native'
    if (native) {
      const { installNativeSheetPresenter } = await import('@lcl/engine')
      cleanup.push(installNativeSheetPresenter(() => new Promise(resolve => { pick = resolve })))
    }
    const choose = async () => {
      if (native) { pick({ id: 'i2' }); await settle() }
      else act(() => menuButtons()[1].click())
    }
    await openMenu('card.menu', { id: 7 }, target)
    await choose()
    expect(run).toHaveBeenCalledWith({ id: 7 })
    const cancel = await openMenu('card.menu', { id: 8 }, target)
    act(() => cancel())
    if (native) await choose()
    await openMenu('card.menu', { id: 9 }, target)
    close()
    await choose()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('captures before lazy import, updates rows in both languages and delivers only this opening’s frozen subject', async () => {
    await load()
    const { target } = view()
    const run = vi.fn()
    point('card.menu').add({ id: 'read', label: { zh: '朗读', en: 'Read' }, run })
    const subject = { card: { id: 1 } }
    const handle = contexts[BOARD].ui!.contextMenu!({ anchor: target }, [{ label: '编辑', run() {} }], { point: 'card.menu', subject })
    subject.card.id = 2
    await settle()
    expect(menuLabels()).toEqual(['编辑', '朗读'])
    expect(actualAddonHits(ADDON)[0]).toMatchObject({ name: 'card.menu', viewId: 'board' })
    act(() => { setLocaleGlobal('en'); handle.update!([{ label: 'Remove', run() {} }]) })
    expect(menuLabels()).toEqual(['Remove', 'Read'])
    act(() => menuButtons()[1].click())
    expect(run).toHaveBeenCalledWith({ card: { id: 1 } })
    expect(Object.isFrozen(run.mock.calls[0][0].card)).toBe(true)
    expect(actualAddonHits(ADDON)).toEqual([])
    await openMenu('another', subject, target)
    expect(menuLabels()).toEqual(['Edit'])
    await openMenu('card.menu', subject, target)
    act(() => menuButtons()[1].click())
    expect(run).toHaveBeenLastCalledWith({ card: { id: 2 } })
  })

  it('orders legacy and named items together without matching text added by either add-on', async () => {
    await load(source(BOARD), addon(), addon('second'))
    const { target } = view()
    point('menu').add({ id: 'first', label: 'First', run() {} })
    const legacy = contexts.second.base!
    legacy.menu({ has: 'Edit' }).add({ id: 'second', label: 'Second', run() {} })
    legacy.menu({ has: 'First' }).add({ id: 'third', label: 'Unexpected', run() {} })
    const menu = await openMenu('menu', undefined, target)
    expect(menuLabels()).toEqual(['Edit', 'First', 'Second'])
    act(() => menu())
    const invalid = await openMenu('menu', { fn() {} }, target)
    expect(menuLabels()).toEqual(['Edit', 'Second'])
    act(() => invalid())
  })

  it('removes and restores rows in an open menu, even for equal ids and different add-ons', async () => {
    await load(source(BOARD), addon(), addon('second'))
    const { target } = view()
    const item = { id: 'same', label: 'More', run: vi.fn() }
    const handle = await openMenu('menu', {}, target, true)
    let remove!: () => void
    act(() => { remove = point('menu').add(item) })
    expect(() => point('menu').add(item)).toThrow(/Duplicate/)
    act(() => { point('menu', 'second').add({ ...item, label: 'Other' }) })
    expect(menuLabels()).toEqual(['Edit', 'More', 'Other'])
    act(remove)
    expect(menuLabels()).toEqual(['Edit', 'Other'])
    act(() => { point('menu').add(item) })
    expect(menuButtons()).toHaveLength(3)
    act(() => state().disable(ADDON))
    expect(menuLabels()).toEqual(['Edit', 'Other'])
    act(() => handle())
    expect(actualAddonHits('second')).toEqual([])
  })
})

describe('append-only collections', () => {
  it('preserves identical item names from different owners, ordered and deeply immutable, across re-registration', async () => {
    await load(source(BOARD), addon(), addon('second'))
    const first = ext().collection('formats')
    const entry = { id: 'file', value: { columns: ['title'] } }
    const off = point('formats').add(entry)
    expect(() => point('formats').add(entry)).toThrow(/Duplicate/)
    point('formats', 'second').add(entry)
    entry.value.columns.push('tag')
    const list = first.items!()
    expect(list.map(x => x.addonId).sort()).toEqual([ADDON, 'second'].sort())
    expect(list[0].value).toEqual({ columns: ['title'] })
    expect(Object.isFrozen(list) && Object.isFrozen(list[0]) && Object.isFrozen((list[0].value as typeof entry.value).columns)).toBe(true)
    const second = ext().collection('formats')
    first()
    expect(first.items!()).toEqual([])
    expect(second.items!()).toHaveLength(2)
    off()
    expect(second.items!().map(x => x.addonId)).toEqual(['second'])
    second()
    expect(actualAddonHits('second')).toEqual([])
    const third = ext().collection('formats')
    expect(third.items!()).toHaveLength(1)
    state().disable('second')
    expect(third.items!()).toHaveLength(0)
  })

  it('keeps adapter contributions on their own runtime identity', async () => {
    await load(source(MARKET, { packageId: BOARD }), source('notes'), addon(ADDON, [BOARD, 'notes']))
    const a = ext(MARKET).collection('formats')
    const b = ext('notes').collection('formats')
    const both = contexts[ADDON].bases!
    expect(() => point('formats')).toThrow(/ctx.bases/)
    both[BOARD].point('formats').add({ id: 'one', value: 1 })
    both.notes.point('formats').add({ id: 'one', value: 2 })
    expect(a.items!()[0].value).toBe(1)
    expect(b.items!()[0].value).toBe(2)
    expect(addonPointInfo(ADDON).map(h => h.baseId)).toEqual([MARKET, 'notes'])
  })
})

describe('versioned reads', () => {
  it('returns a frozen copy with the manifest version or 1, and a separate hook per read', async () => {
    await load(source(BOARD, { extensionPoints: [{ kind: 'data', name: 'cards', version: 4 }] }), addon())
    const data = { cards: [{ id: 7 }] }
    const old = ext().data('cards', () => data)
    const read = point('cards').read<typeof data>
    const first = await read()
    expect(first).toEqual({ version: 4, data })
    expect(first.data).not.toBe(data)
    expect([first, first.data, first.data.cards, first.data.cards[0]].every(Object.isFrozen)).toBe(true)
    data.cards[0].id = 8
    expect(first.data.cards[0].id).toBe(7)
    expect(actualAddonHits(ADDON).map(h => h.name)).toEqual(['cards'])
    const next = ext().data('cards', async () => ({ cards: [] }))
    expect(actualAddonHits(ADDON)).toEqual([])
    old()
    expect((await read()).data.cards).toEqual([])
    next()
    await expect(read()).rejects.toMatchObject({ reason: 'unavailable' })
    ext().data('other', () => 0)
    expect(await point('other').read()).toEqual({ version: 1, data: 0 })
    expect(addonPointInfo(ADDON).map(h => h.name)).toEqual(['cards', 'cards', 'cards', 'other'])
    expect(actualAddonHits(ADDON).map(h => h.name)).toEqual(['other'])
    state().disable(ADDON)
    expect(addonHooks.byAddon(ADDON)).toEqual([])
  })

  it.each(['sealed', 'author-closed', 'not-allowed', 'unknown', 'not-local'])('does not invoke the provider for %s', async reason => {
    const id = reason === 'sealed' ? [...SEALED_BASES][0] : BOARD
    const consumer = reason === 'not-allowed' || reason === 'unknown' ? MARKET : ADDON
    setAddonDataGrantForTest(() => reason === 'unknown' ? undefined : reason !== 'not-allowed')
    await load(source(id, reason === 'author-closed' ? { extensible: { data: false } } : {}), {
      ...addon(consumer, [id]), dev: consumer !== MARKET && reason !== 'not-local',
    })
    const provider = vi.fn(() => 'private')
    ext(id).data('cards', provider)
    await expect(point('cards', consumer).read()).rejects.toMatchObject({ code: 'addon-data-denied', reason: reason === 'unknown' ? 'not-allowed' : reason })
    expect(provider).not.toHaveBeenCalled()
    expect(actualAddonHits(consumer)).toEqual([])
  })

  it('checks each side of an adapter and rechecks consent during a pending read', async () => {
    let allowed = true
    setAddonDataGrantForTest((id, pkg) => allowed && id === MARKET && pkg === BOARD)
    await load(source(BOARD), source('notes'), addon(MARKET, [BOARD, 'notes']))
    const both = contexts[MARKET].bases!
    const other = vi.fn(() => 2)
    ext('notes').data('cards', other)
    await expect(both.notes.point('cards').read()).rejects.toMatchObject({ reason: 'not-allowed' })
    expect(other).not.toHaveBeenCalled()
    let finish!: () => void
    const provider = vi.fn(() => new Promise<number>(resolve => { finish = () => resolve(1) }))
    ext().data('cards', provider)
    const pending = both[BOARD].point('cards').read()
    await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce())
    allowed = false
    finish()
    await expect(pending).rejects.toMatchObject({ reason: 'not-allowed' })
    await expect(both[BOARD].point('cards').read()).rejects.toMatchObject({ reason: 'not-allowed' })
    expect(provider).toHaveBeenCalledOnce()
  })

  it('keeps a paused data point closed to repeat reads', async () => {
    await load()
    const provider = vi.fn(() => 1)
    ext().data('cards', provider)
    await point('cards').read()
    const [hook] = addonHooks.byAddon(ADDON)
    addonHooks.setStatus(hook.id, 'paused')
    await expect(point('cards').read()).rejects.toMatchObject({ reason: 'paused' })
    expect(provider).toHaveBeenCalledOnce()
    addonHooks.setStatus(hook.id, 'ok')
    await point('cards').read()
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('rejects errors, accessors, active objects and timeouts without inventing an empty result', async () => {
    await load()
    const read = point('cards').read
    ext().data('cards', () => { throw new Error('cannot read') })
    await expect(read()).rejects.toThrow('cannot read')
    const getter = vi.fn()
    ext().data('cards', () => Object.defineProperty({}, 'x', { enumerable: true, get: getter }))
    await expect(read()).rejects.toThrow(/getters/)
    expect(getter).not.toHaveBeenCalled()
    ext().data('cards', () => ({ rows: new Map() }))
    await expect(read()).rejects.toThrow(/plain data/)
    vi.useFakeTimers()
    const slow = vi.fn(() => new Promise<void>(() => {}))
    ext().data('cards', slow)
    const pending = expect(read()).rejects.toMatchObject({ code: 'addon-point-timeout' })
    await vi.waitFor(() => expect(slow).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(ADDON_STEP_TIMEOUT_MS)
    await pending
  })

  it.each(['provider', 'addon', 'base'])('rejects a late result after retiring the %s', async who => {
    await load()
    let finish!: () => void
    const read = vi.fn(() => new Promise<number>(resolve => { finish = () => resolve(1) }))
    ext().data('cards', read)
    const result = point('cards').read()
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    if (who === 'provider') ext().data('cards', () => 2)
    else state().disable(who === 'addon' ? ADDON : BOARD)
    finish()
    await expect(result).rejects.toMatchObject({ reason: 'disposed' })
  })
})

describe('owner and generation boundaries', () => {
  it('rejects conflicting kinds and retains names registered only at runtime outside the manifest', async () => {
    await load(source(BOARD, { extensionPoints: [{ kind: 'menu', name: 'card' }] }), addon())
    const { target } = view()
    const mismatch = { code: 'addon-point-kind' }
    expect(() => ext().mount('card', target)).toThrow(expect.objectContaining(mismatch))
    ext().data('cards', () => 1)
    expect(() => point('cards').add(button())).toThrow(expect.objectContaining(mismatch))
    expect(() => ext().collection('cards')).toThrow(expect.objectContaining(mismatch))
    expect(() => point('card').add({ id: 'x', value: {} })).toThrow(expect.objectContaining(mismatch))
    await expect(point('card').read()).rejects.toMatchObject(mismatch)
    expect(() => ext().data('bad name', () => 1)).toThrow(/names/)
    expect(() => point('bad name')).toThrow(/names/)
    ext().collection('formats')
    expect(() => contexts[BOARD].ui!.contextMenu!(1, 2, [{ label: 'Edit', run() {} }], { point: 'formats' })).toThrow(expect.objectContaining(mismatch))
    expect(state().plugins.find(p => p.id === BOARD)?.extensionPoints).toEqual([{ kind: 'menu', name: 'card' }])
  })

  it('applies author policy immediately without restarting the base, and retires old providers on a schema change', async () => {
    const board = source(BOARD, { extensionPoints: [{ name: 'cards', kind: 'data', version: 1 }] })
    await load(board, addon())
    const old = ext()
    const provider = vi.fn(() => 1)
    old.data('cards', provider)
    await load({ ...board, extensible: { data: false } }, addon())
    await expect(point('cards').read()).rejects.toMatchObject({ reason: 'author-closed' })
    expect(provider).not.toHaveBeenCalled()
    env.sources = [{ ...board, extensible: false }, addon()]
    await state().loadExternal()
    expect(state().activeIds).toEqual([BOARD])
    expect(addonHooks.byAddon(ADDON)).toEqual([])
    await load(board, addon())
    expect(ext()).toBe(old)
    expect(await point('cards').read()).toEqual({ version: 1, data: 1 })
    await load({ ...board, extensionPoints: [{ name: 'cards', kind: 'data', version: 2 }] }, addon())
    expect(ext()).not.toBe(old)
    await expect(point('cards').read()).rejects.toMatchObject({ reason: 'unavailable' })
    expect(provider).toHaveBeenCalledOnce()
  })

  it('old contexts and disposers cannot replace or invoke any of the four new registrations', async () => {
    await load()
    const { target, close } = view()
    const old = contexts[BOARD]
    const base = contexts[ADDON].base!
    const oldOff = [
      old.ext!.mount('toolbar', target), old.ext!.collection('formats'), old.ext!.data('cards', () => 0),
      base.point('toolbar').add(button()), base.point('formats').add({ id: 'one', value: 1 }),
      base.point('menu').add({ id: 'one', label: 'Old', run() {} }),
    ]
    const previous = await openMenu('menu', {}, target)
    act(() => state().disable(BOARD))
    expect(target.querySelector('button')).toBeNull()
    expect(menuButtons()).toEqual([])
    close()
    state().enable(BOARD)
    const next = view()
    ext().mount('toolbar', next.target)
    const list = ext().collection('formats')
    const provider = vi.fn(() => 2)
    ext().data('cards', provider)
    point('formats').add({ id: 'one', value: 2 })
    point('toolbar').add(button('Current'))
    point('menu').add({ id: 'one', label: 'New', run() {} })
    const menu = await openMenu('menu', {}, next.target)
    const late = vi.fn()
    old.ext!.mount('toolbar', next.target)
    old.ext!.collection('formats')
    old.ext!.data('cards', late)
    old.ui!.contextMenu!(1, 2, [{ label: 'Late', run() {} }], { point: 'menu' })
    base.point('toolbar').add(button('Old'))
    base.point('menu').add({ id: 'one', label: 'Old', run: late })
    base.point('formats').add({ id: 'one', value: 0 })
    for (const off of oldOff) off()
    previous()
    await expect(base.point('cards').read()).rejects.toMatchObject({ reason: 'disposed' })
    expect(provider).not.toHaveBeenCalled()
    expect(list.items!().map(it => it.value)).toEqual([2])
    expect(next.target.textContent).toBe('Current')
    expect(menuLabels()).toEqual(['Edit', 'New'])
    expect(await point('cards').read()).toEqual({ version: 1, data: 2 })
    expect(late).not.toHaveBeenCalled()
    act(() => menu())
  })

  it('leaves options unread and returns only inert disposers when points are off', async () => {
    window.tangu!.pluginAddonPointsEnabled = () => false
    await load()
    const provider = vi.fn()
    expect(ext().collection('formats').items).toBeUndefined()
    ext().data('cards', provider)()
    ext().mount('toolbar', button())()
    expect(() => point('cards')).toThrow(expect.objectContaining({ code: 'addon-not-implemented' }))
    const get = vi.fn(() => 'menu')
    const menu = contexts[BOARD].ui!.contextMenu!(1, 2, [{ label: 'Base', run() {} }], { get point() { return get() } })
    await settle()
    expect(menuLabels()).toEqual(['Base'])
    act(() => menu())
    expect(get).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
    expect(addonHooks.byAddon(ADDON)).toEqual([])
  })
})

it('loads the sample packages, exercises all four points and removes the add-on while the board stays open', async () => {
  const fixture = (id: string): ExternalPluginSource => {
    const dir = 'scripts/fixtures/' + id + '/'
    const manifest = JSON.parse(readFileSync(dir + 'manifest.json', 'utf8'))
    return { id, ...installedPluginFields(manifest, id), dev: true, code: readFileSync(dir + manifest.main, 'utf8') }
  }
  setLocaleGlobal('en')
  await load(fixture(BOARD), fixture(ADDON))
  const { root } = view()
  const unmount = await state().views.find(v => v.pluginId === BOARD)!.item.mount(root)
  if (unmount) cleanup.unshift(unmount)
  const click = (id: string) => root.querySelector<HTMLButtonElement>(`[data-${id}]`)!.click()
  click('redraw')
  expect(root.querySelectorAll('[data-sample-read]')).toHaveLength(1)
  click('sample-read')
  await vi.waitFor(() => expect(root.querySelector('[data-sample-read]')?.textContent).toBe('v2 · Notes'))
  click('formats')
  expect(root.querySelector('output')?.textContent).toBe('CSV')
  click('menu')
  await settle()
  expect(menuLabels()).toEqual(['Refresh', 'Show card ID'])
  expect(addonPointInfo(ADDON).map(h => h.kind).sort()).toEqual(['collection', 'data', 'menu', 'mount'])
  act(() => state().disable(ADDON))
  expect(menuLabels()).toEqual(['Refresh'])
  expect(root.querySelector('[data-sample-read]')).toBeNull()
  click('formats')
  expect(root.querySelector('output')?.textContent).toBe('—')
  expect(addonHooks.byAddon(ADDON)).toEqual([])
})

it('isolates the same runtime identities in two renderer module graphs', async () => {
  await load()
  const a = view()
  ext().mount('toolbar', a.target)
  point('toolbar').add(button('One'))
  // A second renderer gets its own module instances, including the scope counter and hook table.
  vi.resetModules()
  const second = await import('./host')
  const flags = await import('./flag')
  const { createEffectScope } = await import('../effectScope')
  const { createAddonBase } = await import('./context')
  flags.setAddonsEnabledForTest(true)
  const owner = createEffectScope(BOARD)
  const scope = createEffectScope(ADDON)
  const ctx = {} as PluginContext
  second.addonContextBuilt(BOARD, ctx, owner, state().plugins)
  const root = document.body.appendChild(document.createElement('div'))
  const detach = second.addonViewMounted(BOARD, 'board', root)
  cleanup.push(() => { detach(); scope.close(); owner.close(); flags.setAddonsEnabledForTest(undefined) })
  ctx.ext!.mount('toolbar', root)
  const base = createAddonBase({ addonId: ADDON, base: { id: BOARD, packageId: BOARD, version: '1' }, scope })
  if (base.ui) throw new Error('Expected a plugin base')
  base.point('toolbar').add(button('Two'))
  expect(a.target.textContent).toBe('One')
  expect(root.textContent).toBe('Two')
  expect(actualAddonHits(ADDON)).toHaveLength(1)
  scope.close()
  expect(root.textContent).toBe('')
  expect(a.target.textContent).toBe('One')
})
