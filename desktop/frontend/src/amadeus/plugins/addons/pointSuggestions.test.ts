// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { installedPluginFields } from '@amadeus-shared/pluginSource'
import type { PluginContext } from '../types'
import { PLUGIN_VIEW_HOST_ATTR, clearPluginViewModes } from '../pluginViewModes'
import fixture from '../../../../../scripts/fixtures/sample-board-suggestions.json'
import { normalizeMainAction, pointSuggestionRecipient, type MainAction } from '../../../../../shared/floatingPanel'
import { HostLocaleProvider, setLocaleGlobal } from '../../../i18n'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../../api', () => ({ amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [] } }))
const { usePluginStore } = await import('../pluginStore')
const { useApp } = await import('../../../stores/appStore')
const { AddonPointSuggestionNotice } = await import('../../../components/AddonPointSuggestionNotice')
const { addonViewMounted } = await import('./host')
const { resetAddonControlForTest } = await import('./control')
const { setAddonsEnabledForTest } = await import('./flag')
const { nextPointOffer, answerPointOffer } = await import('./pointSuggestions')
const { SEALED_BASES } = await import('./data')
const { actualAddonHits, viewActionsPoint } = await import('./points')
const { marketItemOfBase, setAddonPreswapMarketForTest } = await import('./preswap')

const id = fixture.sources[0].id
const account = 'author-test'
const state = () => usePluginStore.getState()
const base = () => state().plugins.find(p => p.id === id)!
const offer = () => nextPointOffer(base())
const globals = globalThis as typeof globalThis & { __boardContexts: Record<string, PluginContext>; IS_REACT_ACT_ENVIRONMENT?: boolean }
const ctx = globals.__boardContexts = {} as Record<string, PluginContext>
const supported = { status: 200, json: { market_addons: true, market_addon_point_suggestions: true }, accountChecked: true }
const fetch = vi.fn(async (request: { path: string }): Promise<{ status: number; json: Record<string, unknown>; accountChecked: boolean }> =>
  request.path === '/features' ? supported : { status: 200, json: { success: true }, accountChecked: true })
const sends = () => fetch.mock.calls.map(([r]) => r).filter(r => r.path === '/market/addon-point-suggestions')
const toast = vi.fn()
let current = account
let enabled = true
let market = structuredClone(fixture.market)
const cleanups: (() => void)[] = []
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const records = () => Object.keys(localStorage).filter(k => k.startsWith('forsion.addonPointSuggestion.v1:'))
let root: Root
let host: HTMLDivElement
const show = async (visible = true) => act(async () => {
  const item = marketItemOfBase(base())
  root.render(visible && item ? h(HostLocaleProvider, { children: h(AddonPointSuggestionNotice, { base: base(), item }) }) : null)
})
const click = async (action: 'primary' | 'ghost', trusted = true) => act(async () => {
  const button = host.querySelector<HTMLButtonElement>('.' + action)
  expect(button).toBeTruthy()
  if (!trusted) button!.click()
  else {
    // happy-dom has no physical input device. Exercise React's trusted branch separately from .click().
    const event = new MouseEvent('click', { bubbles: true })
    Object.defineProperty(event, 'isTrusted', { value: true })
    button!.dispatchEvent(event)
  }
  await settle()
})

beforeEach(() => {
  globals.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  market = structuredClone(fixture.market)
  enabled = true
  current = account
  fetch.mockClear()
  toast.mockClear()
  window.tangu = {
    pluginAddonPointsEnabled: () => true, pluginAddonPointSuggestionsEnabled: () => enabled,
    onMarketUpdateStatus: (cb: (s: unknown) => void) => { cb(market); return () => {} },
    cloudFetch: fetch, authStatus: async () => ({ loggedIn: true, accountId: current, cloudUrl: 'https://cloud.test' }),
  } as unknown as typeof window.tangu
  setAddonsEnabledForTest(true)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  useApp.setState({ authInfo: signedIn(), toast })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
function signedIn() {
  return { loggedIn: true, accountId: account, cloudUrl: 'https://cloud.test', username: null, tokenSource: null }
}
afterEach(async () => {
  await act(async () => root.unmount())
  for (const close of cleanups.splice(0)) close()
  for (const plugin of [...state().activeIds].reverse()) state().disable(plugin)
  for (const name of Object.keys(ctx)) delete ctx[name]
  resetAddonControlForTest()
  setAddonsEnabledForTest(undefined)
  setLocaleGlobal('zh')
  delete window.tangu
  window.history.replaceState({}, '', '/')
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function load(codes?: string[], overrides: Partial<ExternalPluginSource> = {}) {
  env.sources = fixture.sources.map((p, i) => ({
    ...p, ...(i ? {
      ...(overrides.packageId ? { extends: [{ id: overrides.packageId }] } : {}),
      ...(codes ? { code: codes[i - 1] ?? '' } : {}),
    } : overrides),
  })).map(p => ({ ...p, code: `globalThis.__boardContexts["${p.id}"] = ctx;\n${p.code}` })) as ExternalPluginSource[]
  await state().loadExternal()
  expect(state().lastSetupError).toEqual({})
  expect(state().activeIds).toHaveLength(4)
}

async function open(html?: string, viewId = 'board') {
  const el = document.body.appendChild(document.createElement('div'))
  el.setAttribute(PLUGIN_VIEW_HOST_ATTR, '')
  const detach = addonViewMounted(id, viewId, el)
  cleanups.push(() => { detach(); clearPluginViewModes(el); el.remove() })
  if (html !== undefined) el.innerHTML = html
  else state().views.find(v => v.pluginId === id && v.item.id === viewId)!.item.mount(el)
  await settle()
  return el
}
const insert = (selector = 'header', key = 'button', view = 'board') =>
  `ctx.base.view('${view}').insert('${selector}', document.createElement('button'), { id: '${key}' });`
const all = [insert(), insert(), insert()]

describe('device evidence', () => {
  it('groups different selectors by the actual element, retains the count after close and sends exactly the preview once', async () => {
    await load()
    const el = await open()
    expect(el.querySelectorAll('button')).toHaveLength(3)
    expect(offer()?.count).toBe(3)
    el.innerHTML = '<header class="tools" data-ext="toolbar">Private note</header>'
    await settle()
    await open()
    for (const close of cleanups.splice(0)) close()
    expect(offer()?.count).toBe(3)
    await open()
    await show()
    expect(Array.from(host.querySelectorAll('dd'), n => n.textContent)).toEqual(['Sample board', '1.0.0', 'board', 'toolbar', '3'])
    expect(host.textContent).toContain('不向作者发送')
    expect(sends()).toEqual([])
    await show(false)
    expect(records()).toEqual([])
    setLocaleGlobal('en')
    await show()
    expect(host.textContent).toContain('Send once')
    expect(fetch).not.toHaveBeenCalled()
    const preview = offer()!
    await click('primary')
    await answerPointOffer(id, preview, 'send', account)
    expect(sends()).toEqual([{ method: 'POST', path: '/market/addon-point-suggestions', expectAccountId: account, body: {
      parentId: fixture.market.items[0].id, parentVersion: '1.0.0', viewId: 'board', point: { kind: 'mount', name: 'toolbar' }, count: 3,
    } }])
    expect(host.textContent).toBe('')
    expect(records()).toHaveLength(1)
    expect(localStorage.getItem(records()[0])).toBe('sent')
  })

  it('counts one add-on placing three buttons only once', async () => {
    await load([[1, 2, 3].map(n => insert('header', 'button-' + n)).join('')])
    const el = await open()
    expect(el.querySelectorAll('button')).toHaveLength(3)
    expect(actualAddonHits('board-one')).toHaveLength(3)
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })

  it('never combines two views with the same marker', async () => {
    await load([insert(), insert(), insert('header', 'third', 'other')], { declaredViewIds: ['board', 'other'] })
    ctx[id].registerView({ id: 'other', title: 'Other', mount() {} })
    await open()
    await open('<header data-ext="toolbar"></header>', 'other')
    expect(actualAddonHits('board-three')[0].viewId).toBe('other')
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })

  it('forwards only static manifest view identifiers to the loaded plugin', async () => {
    const fields = installedPluginFields({ views: ['board', { id: 'other', title: 'Notes' }, 'board', { id: 'x@y' }, null] }, id)
    expect(fields.declaredViewIds).toEqual(['board', 'other'])
    expect(installedPluginFields({ views: 'board' }, id)).not.toHaveProperty('declaredViewIds')
    await load(all, { declaredViewIds: fields.declaredViewIds })
    expect(base().declaredViewIds).toEqual(['board', 'other'])
    await open()
    expect(offer()?.viewId).toBe('board')
  })

  it('never reports a runtime-only view id', async () => {
    const dynamic = 'record-42'
    await load(all.map(() => insert('header', 'button', dynamic)))
    ctx[id].registerView({ id: dynamic, title: 'Notes', mount() {} })
    await open('<header data-ext="toolbar"></header>', dynamic)
    expect(actualAddonHits('board-one')[0].viewId).toBe(dynamic)
    expect(offer()).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['class', 'data-ext'])('rejects numeric position suffixes in %s', async attr => {
    await load(all)
    await open(`<header ${attr}="row-42"></header>`)
    expect(actualAddonHits('board-one')).toHaveLength(1)
    expect(offer()).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects ambiguous selectors even when the first hit has a unique marker', async () => {
    await load(all)
    await open('<header data-ext="toolbar"></header><header data-ext="sidebar"></header>')
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })

  it('recognizes a static class without using text and ignores a runtime mount with a different name', async () => {
    await load(all)
    const el = await open('<header class="ui-tools">Notes</header>')
    expect(offer()?.point).toEqual({ kind: 'selector', name: 'ui-tools' })
    ctx[id].ext!.mount('fixed', el.querySelector('header')!)
    await settle()
    expect(offer()).toBeUndefined()
  })

  it('recognizes the host’s own actions element', async () => {
    const name = viewActionsPoint('board')
    await load(all.map(() => `ctx.base.point('${name}').add(document.createElement('button'))`))
    const el = await open()
    ctx[id].ui!.setViewHead!(el)
    await settle()
    expect(offer()?.point).toEqual({ name, kind: 'mount' })
  })

  it.each(['<header class="user-name"></header>', '<header data-ext="private" class="tools"></header>',
    '<header data-ext="a@b"></header>', '<header data-ext="123"></header>', '<header class="header tools"></header>',
    '<header data-ext="toolbar"></header><div class="toolbar"></div>',
    '<header data-ext="toolbar" contenteditable></header>', '<header data-ext="toolbar"></header><div data-ext="toolbar"></div>',
  ])('skips unsafe or ambiguous locations %s', async html => {
    await load(all)
    await open(html)
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })

  it.each(['disabled', 'detached', 'missing', 'wrong', 'local', 'sealed', 'declared', 'two'])('does not offer or send when %s', async reason => {
    if (reason === 'disabled') enabled = false
    if (reason === 'detached') window.history.replaceState({}, '', '/?window=detached')
    if (reason === 'missing') market.items = []
    if (reason === 'wrong') market.items[0].id = 'other'
    await load(reason === 'two' ? all.slice(0, 2) : all,
      reason === 'local' ? { dev: true } : reason === 'sealed' ? { packageId: [...SEALED_BASES][0] } :
        reason === 'declared' ? { extensionPoints: [{ name: 'toolbar', kind: 'mount' }] } : {})
    await open()
    await show()
    expect(host.querySelector('button')).toBeNull()
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })
})

describe('one-time consent', () => {
  it('ignores synthetic send clicks without consuming consent', async () => {
    await load()
    await open()
    await show()
    await click('primary', false)
    expect(fetch).not.toHaveBeenCalled()
    expect(records()).toEqual([])
    expect(offer()?.count).toBe(3)
  })

  it.each(['before consent', 'during preflight', 'after closing'])('drops a stale preview %s', async when => {
    await load()
    const el = await open()
    const preview = offer()!
    const duplicate = () => el.insertAdjacentHTML('beforeend', '<aside data-ext="toolbar"></aside>')
    if (when === 'after closing') cleanups.pop()!()
    else if (when === 'during preflight') fetch.mockImplementationOnce(async () => { duplicate(); return supported })
    else duplicate()
    await answerPointOffer(id, preview, 'send', account)
    expect(sends()).toEqual([])
    expect(offer()).toBeUndefined()
    expect(records()).toEqual([])
  })

  it('declining never sends and dismisses the same version', async () => {
    await load()
    await open()
    await show()
    await click('ghost')
    expect(sends()).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(localStorage.getItem(records()[0])).toBe('declined')
    await open()
    expect(offer()).toBeUndefined()
  })

  it('a previous answer suppresses only the exact listing, version, view and spot', async () => {
    await load()
    const key = (version: string) => 'forsion.addonPointSuggestion.v1:' + JSON.stringify([fixture.market.items[0].id, version, 'board', 'toolbar'])
    localStorage.setItem(key('0.9.0'), 'declined')
    await open()
    expect(offer()?.count).toBe(3)
    localStorage.setItem(key('1.0.0'), 'sent')
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
  })

  it('parallel clicks send only once', async () => {
    await load()
    await open()
    const preview = offer()!
    const pending = answerPointOffer(id, preview, 'send', account)
    await Promise.all([pending, answerPointOffer(id, preview, 'send', account)])
    expect(sends()).toHaveLength(1)
  })

  it('refuses stale account and listing identities', async () => {
    await load()
    await open()
    const preview = offer()!
    current = 'another-account'
    await answerPointOffer(id, preview, 'send', account)
    current = account
    setAddonPreswapMarketForTest({ ...market, items: [] })
    await answerPointOffer(id, preview, 'send', account)
    expect(sends()).toEqual([])
    expect(records()).toEqual([])
  })

  it('an unreadable record is neither consent nor a writable blank', async () => {
    await load()
    const key = 'forsion.addonPointSuggestion.v1:' + JSON.stringify([fixture.market.items[0].id, '1.0.0', 'board', 'toolbar'])
    localStorage.setItem(key, 'broken')
    await open()
    await show()
    expect(sends()).toEqual([])
    await click('ghost')
    expect(localStorage.getItem(key)).toBe('broken')
    expect(sends()).toEqual([])
  })

  it.each([
    { status: 404, json: {} },
    { status: 200, json: { market_addons: true } },
    { status: 200, json: { market_addons: true, market_addon_point_suggestions: false } },
    { status: 200, json: { market_addons: false, market_addon_point_suggestions: true } },
  ])('never posts to a legacy or disabled server ($status / $json)', async reply => {
    await load()
    await open()
    await show()
    fetch.mockResolvedValueOnce({ ...reply, accountChecked: true })
    await click('primary')
    expect(fetch.mock.calls).toEqual([[{ method: 'GET', path: '/features', expectAccountId: account }]])
    expect(sends()).toEqual([])
    expect(toast).not.toHaveBeenCalled()
    expect(offer()).toBeUndefined()
  })

  it.each([404, 503])('consumes one answer after HTTP %i without retrying', async status => {
    await load()
    await open()
    await show()
    fetch.mockResolvedValueOnce(supported).mockResolvedValueOnce({ status, json: { success: false }, accountChecked: true })
    await click('primary')
    await open()
    expect(sends()).toHaveLength(1)
    expect(toast).toHaveBeenCalledTimes(status === 404 ? 0 : 1)
    expect(offer()).toBeUndefined()
  })
})

describe('floating settings', () => {
  const action = 'addon-point-suggestion'
  it('routes only between main and settings with a bounded payload', () => {
    const main = {}, settings = {}
    expect(pointSuggestionRecipient(main, main, settings)).toBe(settings)
    expect(pointSuggestionRecipient(settings, main, settings)).toBe(main)
    expect(pointSuggestionRecipient({}, main, settings)).toBeUndefined()
    expect(pointSuggestionRecipient(main, main, undefined)).toBeUndefined()
    expect(normalizeMainAction(action, '{}')).toEqual({ action, payload: '{}' })
    expect(normalizeMainAction(action, 'x'.repeat(1025))).toBeUndefined()
  })

  function bridge() {
    type Handler = (kind: MainAction, payload?: string) => void
    const main = new Set<Handler>(), settings = new Set<Handler>()
    const out: string[] = []
    Object.assign(window.tangu!, {
      onMainAction: (fn: Handler) => {
        const listeners = location.search ? settings : main
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      requestMainAction: (kind: MainAction, payload?: string) => {
        if (kind === action && payload) out.push(payload)
      },
    })
    const panel = () => window.history.replaceState({}, '', '/?window=floating&id=settings')
    const deliver = async (toMain: boolean, payload = out.shift()) => {
      expect(payload).toBeTruthy()
      await act(async () => {
        if (toMain) window.history.replaceState({}, '', '/')
        for (const fn of toMain ? main : settings) fn(action, payload)
        await settle()
        panel()
      })
    }
    const preview = async () => {
      panel()
      await show()
      await deliver(true)
      await deliver(false)
      expect(host.querySelector('[data-addon-point-ask]')).toBeTruthy()
    }
    return { out, deliver, preview }
  }

  it('uses only the current main-window preview and rejects a stale or replayed answer', async () => {
    const { out, deliver, preview } = bridge()
    await load()
    await open()
    await preview()
    expect(offer()).toBeUndefined()
    expect(sends()).toEqual([])
    await click('primary', false)
    expect(out).toEqual([])
    await click('primary')
    const answer = JSON.parse(out.shift()!)
    expect(Object.keys(answer).sort()).toEqual(['account', 'nonce', 'op', 'request'])
    await deliver(true, JSON.stringify({ ...answer, nonce: 'old' }))
    expect(sends()).toEqual([])
    await deliver(true, JSON.stringify({ ...answer, count: 91, point: { name: 'other' } }))
    await deliver(true, JSON.stringify(answer))
    await deliver(false)
    expect(sends()).toHaveLength(1)
    expect(sends()[0]).toMatchObject({ body: { count: 3, point: { name: 'toolbar' } } })
    expect(host.textContent).toBe('')
  })

  it('does not consume a closed preview and shows a failed submission only once', async () => {
    const { out, deliver, preview } = bridge()
    await load()
    await open()
    await preview()
    await show(false)
    await deliver(true)
    expect(sends()).toEqual([])
    expect(records()).toEqual([])
    await preview()
    fetch.mockResolvedValueOnce(supported).mockResolvedValueOnce({ status: 503, json: { success: false }, accountChecked: true })
    await click('primary')
    await deliver(true)
    expect(out.map(payload => JSON.parse(payload).op)).toEqual(['preview', 'failed'])
    await deliver(false)
    await deliver(false)
    expect(sends()).toHaveLength(1)
    expect(toast).toHaveBeenCalledTimes(1)
  })
})
