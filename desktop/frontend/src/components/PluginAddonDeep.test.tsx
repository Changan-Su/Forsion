// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { installedPluginFields } from '@amadeus-shared/pluginSource'
import { prepareDeepTrial } from '../../../shared/addonDeepSource'
import { deepDeclarationJson, type DeepBridge, type DeepPair } from '../../../shared/addonDeep'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[], unreadable: false }))
vi.mock('../amadeus/api', () => ({
  amadeus: { listPlugins: async () => { if (env.unreadable) throw Error('unreadable'); return env.sources }, listPages: async () => [], listFiles: async () => [], readPluginData: async () => null },
}))
vi.mock('../stores/notificationStore', async importOriginal => ({ ...await importOriginal<object>(), notifyApp: vi.fn() }))
vi.mock('../services/backendService', async importOriginal => ({ ...await importOriginal<object>(), postInboxMessage: vi.fn(async () => ({ id: 'message' })) }))
const { usePluginStore, seedDefaultOff } = await import('@amadeus/plugins/pluginStore')
const { setAddonsEnabledForTest } = await import('@amadeus/plugins/addons/flag')
const { resetAddonControlForTest, setOriginalOnly, addonStatus, confirmAddonDeep, applyAddonRebaseSwap } = await import('@amadeus/plugins/addons/control')
const { ADDON_DEEP_OK_PREFIX } = await import('@amadeus/plugins/addons/deepCheck')
const { addonViewMounted } = await import('@amadeus/plugins/addons/host')
const { PLUGIN_VIEW_HOST_ATTR } = await import('@amadeus/plugins/pluginViewModes')
const { PluginAddonsSection } = await import('./PluginAddonsSection')
const { LocaleProvider, setLocaleGlobal } = await import('../i18n')
const st = () => usePluginStore.getState()
const baseId = 'review-desk', addonId = 'shorter-intervals', key = ADDON_DEEP_OK_PREFIX + addonId
const addon = () => st().plugins.find(p => p.id === addonId)!
const base = () => st().plugins.find(p => p.id === baseId)!
const run = (id: string) => st().commands.find(c => c.pluginId === baseId && c.item.id === id)!.item.run()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const manifest = (id: string) => JSON.parse(readFileSync(`scripts/fixtures/${id}/manifest.json`, 'utf8'))
const source = (id: string): ExternalPluginSource => ({
  id, dir: id, ...installedPluginFields(manifest(id), id, id),
  code: id === addonId ? '' : readFileSync(`scripts/fixtures/${id}/main.js`, 'utf8'),
})
const globals = globalThis as typeof globalThis & { __starts: string[]; IS_REACT_ACT_ENVIRONMENT: boolean }
const starts = (id: string) => `globalThis.__starts.push('start:${id}'); return () => globalThis.__starts.push('stop:${id}')`
let root: Root | undefined
let bridge: DeepBridge
let pair: DeepPair
let patched: string
let listener: Parameters<DeepBridge['listen']>[0]
const q = (s: string) => document.querySelector<HTMLButtonElement>(s)!
const click = (s: string) => act(async () => { q(s).click() })
const toggle = '[data-addon-controls="shorter-intervals"] [data-plugin-switch]'
const confirm = '[data-addon-deep] [data-primary]'
const save = () => localStorage.setItem(key, JSON.stringify({ v: 1, pairs: [pair] }))
async function render() {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => { root!.render(<LocaleProvider><PluginAddonsSection base={base()} renderSwitch={() => null} blockedLabel={() => ''} /></LocaleProvider>) })
}
beforeEach(async () => {
  globals.IS_REACT_ACT_ENVIRONMENT = true
  globals.__starts = []
  localStorage.clear()
  const b = source(baseId)
  const a = source(addonId)
  b.code += '\n' + starts('base')
  b.entryHash = sha(b.code)
  a.code = starts('deep')
  a.addonDigest = 'ft1:' + sha(a.code)
  const raw = manifest(addonId)
  raw.deep.target.sha256 = b.entryHash
  a.deep = raw.deep
  const plan = await prepareDeepTrial(raw, { runtimeId: b.id, manifest: manifest(b.id), signed: false, entry: new TextEncoder().encode(b.code) })
  if (!plan.ok) throw new Error(plan.reason)
  patched = plan.patched
  pair = { addonId, baseId, baseVersion: b.version, addonVersion: a.version, entryHash: b.entryHash, addonDigest: a.addonDigest, declarationHash: sha(deepDeclarationJson(a.deep)) }
  bridge = {
    check: vi.fn(async () => ({ ok: true as const, source: 'local' as const, pair, rows: plan.samples, entry: { original: b.code, patched } })),
    pages: vi.fn(async () => ['复习台']),
    change: vi.fn(async change => await listener(change) === true),
    listen: handler => { listener = handler; return () => {} },
  }
  env.unreadable = false
  env.sources = [b, a]
  window.tangu = { pluginAddonDeepEnabled: () => true, pluginAddonReplaceEnabled: () => true, pluginAddonPointsEnabled: () => true, addonDeep: bridge } as typeof window.tangu
  setAddonsEnabledForTest(true)
  setLocaleGlobal('zh')
  resetAddonControlForTest()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  st().init([])
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  resetAddonControlForTest()
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  document.body.replaceChildren()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('never loads an unconfirmed calculation even when both trial rows passed', async () => {
  await st().loadExternal()
  expect(run('interval')).toBe(14)
  expect(st().activeIds).toEqual([baseId])
  expect(addonStatus(addon()).state).toBe('confirm')
})

it('rejects unreadable consent even when a valid pair occurs in a damaged list', async () => {
  const raw = JSON.stringify({ v: 1, pairs: [pair, {}] })
  localStorage.setItem(key, raw)
  await st().loadExternal()
  expect(run('interval')).toBe(14)
  expect(addonStatus(addon()).deep?.reason).toBe('unreadable-confirmation')
  expect(st().activeIds).toEqual([baseId])
  expect(localStorage.getItem(key)).toBe(raw)
})

it('loads the approved entry on the first evaluation, then restarts in dependency order only for deep changes', async () => {
  save()
  const plain = source('sheet-export')
  plain.code = starts('plain')
  env.sources.push(plain)
  await st().loadExternal()
  expect(run('interval')).toBe(11)
  expect(globals.__starts).toEqual(['start:base', 'start:deep', 'start:plain'])
  globals.__starts = []
  st().disable(plain.id)
  st().enable(plain.id)
  expect(globals.__starts).toEqual(['stop:plain', 'start:plain'])
  globals.__starts = []
  setOriginalOnly(baseId, true)
  expect(run('interval')).toBe(14)
  expect(globals.__starts).toEqual(['stop:plain', 'stop:deep', 'stop:base', 'start:base'])
  globals.__starts = []
  setOriginalOnly(baseId, false)
  expect(run('interval')).toBe(11)
  expect(globals.__starts).toEqual(['stop:base', 'start:base', 'start:deep', 'start:plain'])
  globals.__starts = []
  st().disable(addonId)
  expect(run('interval')).toBe(14)
  expect(globals.__starts).toEqual(['stop:plain', 'stop:deep', 'stop:base', 'start:base', 'start:plain'])
})

it.each(['unavailable', 'changed source', 'changed digest', 'store', 'disabled', 'broken preferences'])('keeps the original on %s', async why => {
  save()
  if (why === 'unavailable') bridge.check = async () => { throw new Error('no reply') }
  if (why === 'changed source') env.sources[0] = { ...env.sources[0], code: env.sources[0].code + '\n// new' }
  if (why === 'changed digest') env.sources[1].addonDigest = 'ft1:' + 'a'.repeat(64)
  if (why === 'store') env.sources[1].installedFrom = 'store'
  if (why === 'disabled') localStorage.setItem('amadeus.plugins.disabled', JSON.stringify([addonId]))
  if (why === 'broken preferences') localStorage.setItem('forsion.pluginAddons.v1', '{')
  await st().loadExternal()
  expect(run('interval')).toBe(14)
  expect(st().activeIds).toEqual([baseId])
})

it('applies the verified source in the developer console branch', async () => {
  save()
  env.sources[0].dev = true
  await st().loadExternal()
  expect(run('interval')).toBe(11)
  expect(st().activeIds).toContain(addonId)
})

it.each(['no bridge', 'failed trial', 'missing entry', 'unreadable inventory', 'bad rows'] as const)('drops earlier installed evidence after %s', async cause => {
  save()
  await st().loadExternal()
  expect(run('interval')).toBe(11)
  if (cause === 'unreadable inventory') env.unreadable = true
  if (cause === 'bad rows') bridge.check = async () => ({ ok: true, pair, source: 'local', rows: [],
    entry: { original: env.sources[0].code, patched } })
  if (cause === 'no bridge') delete window.tangu!.addonDeep
  if (cause === 'failed trial') bridge.check = async () => { throw new Error('sandbox unavailable') }
  if (cause === 'missing entry') bridge.check = async () => ({ ok: true, pair, rows: addon().deep!.samples, source: 'local' })
  await st().reloadExternal()
  expect(run('interval')).toBe(14)
  expect(st().activeIds).toEqual([baseId])
})

it('never seeds over an unreadable disabled list or treats it as consent', async () => {
  save()
  const raw = '{"broken":true}'
  localStorage.setItem('amadeus.plugins.disabled', raw)
  st().syncDisabledPreferences()
  expect(seedDefaultOff([{ id: 'sample', name: 'Sample', version: '1', builtin: true, defaultOff: true, setup: () => {} }], [])).toEqual(['sample'])
  await st().loadExternal()
  expect(run('interval')).toBe(14)
  expect(await listener({ op: 'enable', baseId, addonId, pages: [], pair })).toBe(false)
  expect(localStorage.getItem('amadeus.plugins.disabled')).toBe(raw)
  expect(localStorage.getItem('amadeus.plugins.defaultOffSeen')).toBeNull()
})

it('does not overwrite a damaged original-only record even when explicitly toggled', async () => {
  localStorage.setItem('forsion.pluginAddons.v1', '{')
  await st().loadExternal()
  expect(setOriginalOnly(baseId, true)).toBe(false)
  expect(localStorage.getItem('forsion.pluginAddons.v1')).toBe('{')
})

it('rejects ambiguous changes instead of picking one by load order', async () => {
  save()
  const id = 'another-interval'
  const second = { ...env.sources[1], id, dir: id, addonDigest: 'ft1:' + sha(id) }
  env.sources.push(second)
  const otherPair = { ...pair, addonId: id, addonDigest: second.addonDigest }
  localStorage.setItem(ADDON_DEEP_OK_PREFIX + id, JSON.stringify({ v: 1, pairs: [otherPair] }))
  const check = bridge.check
  bridge.check = async (a, b) => {
    const result = await check(a, b)
    return a === id && result.ok ? { ...result, pair: otherPair } : result
  }
  await st().loadExternal()
  expect(run('interval')).toBe(14)
  expect(st().activeIds).toEqual([baseId])
})

it('waits for the async base before starting either kind of add-on', async () => {
  save()
  const plain = source('sheet-export')
  plain.code = starts('plain')
  env.sources.push(plain)
  let finish!: () => void
  vi.stubGlobal('__ready', new Promise<void>(resolve => { finish = resolve }))
  try {
    patched = patched.replace(starts('base'), 'globalThis.__starts.push("start:base"); return globalThis.__ready')
    await st().loadExternal()
    expect(globals.__starts).toEqual(['start:base'])
    finish()
    await Promise.resolve()
    expect(globals.__starts).toEqual(['start:base', 'start:deep', 'start:plain'])
  } finally { vi.unstubAllGlobals() }
})

it('restores the original once after a failing add-on without retrying the add-on', async () => {
  env.sources[1].code = 'globalThis.__starts.push("once"); throw new Error("failed add-on")'
  await st().loadExternal()
  globals.__starts = []
  expect(await listener({ op: 'enable', baseId, addonId, pages: [], pair })).toBe(false)
  expect(globals.__starts).toEqual(['stop:base', 'start:base', 'once', 'stop:base', 'start:base'])
  expect(run('interval')).toBe(14)
  expect(st().lastSetupError[addonId]).toBe('failed add-on')
  const { notifyApp } = await import('../stores/notificationStore')
  expect(notifyApp).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('已恢复原版') }))
})

it('does not retry a partially executed failing entry', async () => {
  save()
  patched = 'globalThis.__starts.push("written"); throw new Error("stop")'
  await st().loadExternal()
  expect(globals.__starts).toEqual(['written'])
  expect(st().activeIds).toEqual([])
  expect(st().lastSetupError[baseId]).toBe('stop')
  const { notifyApp } = await import('../stores/notificationStore')
  expect(notifyApp).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('原版未恢复') }))
})

it('reconciles a second window on consent and revocation without duplicating starts', async () => {
  await st().loadExternal()
  save()
  const sync = () => window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))
  sync(); sync()
  expect(run('interval')).toBe(11)
  expect(globals.__starts.filter(s => s === 'start:deep')).toHaveLength(1)
  localStorage.removeItem(key)
  sync()
  expect(run('interval')).toBe(14)
})

it('reviews real samples and pages before enabling, disabling or switching to original only', async () => {
  await st().loadExternal()
  await render()
  expect(q(toggle).getAttribute('aria-checked')).toBe('false')
  await click(toggle)
  expect(q('.trial').textContent).toContain('141411')
  expect(q('.trial').textContent).toContain('353528')
  expect(q('.impact').textContent).toContain('main.js → interval(days)')
  expect(q('.impact').textContent).toContain('80%，四舍五入')
  expect(q('[role=dialog]').textContent).toContain('复习台')
  expect(q('[role=dialog]').textContent).toContain('怎样撤回')
  await click('.dialog-btn:not([data-primary])')
  expect(localStorage.getItem(key)).toBeNull()
  await click(toggle)
  await click(confirm)
  expect(run('interval')).toBe(11)
  await click('[data-addon-original-only]')
  expect(run('interval')).toBe(11)
  await click(confirm)
  expect(run('interval')).toBe(14)
  await click('[data-addon-original-only]')
  await click(confirm)
  expect(run('interval')).toBe(11)
  await click(toggle)
  await click(confirm)
  expect(run('interval')).toBe(14)
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([])
  await click(toggle)
  expect(run('interval')).toBe(14)
  await click(confirm)
  expect(run('interval')).toBe(11)
})

it('keeps the switch on after an update and routes recheck to adaptation', async () => {
  localStorage.setItem(key, JSON.stringify({ v: 1, pairs: [{ ...pair, baseVersion: '1.3.0' }] }))
  await st().loadExternal()
  applyAddonRebaseSwap(addon(), { confirmData: false })
  const rebase = vi.spyOn(await import('@amadeus/plugins/addons/rebaseState'), 'requestAddonRebase').mockImplementation(() => {})
  await render()
  expect(q('[data-addon-state=confirm]').textContent).toBe('已暂停 · 等你确认')
  expect(q(toggle).getAttribute('aria-checked')).toBe('true')
  await click('[data-addon-rebase]')
  expect(rebase).toHaveBeenCalledWith({ op: 'start', addonId })
  await click('[data-addon-deep-enable]')
  expect(run('interval')).toBe(14)
  await click(confirm)
  expect(run('interval')).toBe(11)
})

it('disables confirmation when the installed pair changes under an open dialog', async () => {
  await st().loadExternal()
  await render()
  await click(toggle)
  expect(q(confirm).disabled).toBe(false)
  env.sources[1].addonDigest = 'ft1:' + sha('different')
  await act(async () => st().reloadExternal())
  expect(q(confirm).disabled).toBe(true)
  expect(q('.trial')).toBeNull()
  expect(bridge.change).not.toHaveBeenCalled()
  expect(run('interval')).toBe(14)
})

it('keeps an English dialog disabled on an unknown page list even when the trial passed', async () => {
  setLocaleGlobal('en')
  bridge.pages = async () => null
  await st().loadExternal()
  await render()
  await click(toggle)
  expect(q('[role=dialog]').textContent).toContain('Enable Shorter intervals?')
  expect(q('[role=dialog]').textContent).toContain('80% of the original interval')
  expect(q('[role=dialog]').textContent).toContain('Made locally')
  expect(q(confirm).disabled).toBe(true)
  expect(bridge.change).not.toHaveBeenCalled()
})

it('cannot approve a store change or a missing window list', async () => {
  env.sources[1].installedFrom = 'store'
  bridge.pages = async () => null
  await st().loadExternal()
  await render()
  await click(toggle)
  expect(q('[role=dialog]').textContent).toContain('商店深改审核尚未上线')
  expect(q('[role=dialog]').textContent).toContain('尚未核清')
  expect(q(confirm).disabled).toBe(true)
  expect(confirmAddonDeep(addon(), pair)).toBe(false)
})

it('shows the named point separately from the selector, picks either owner and reports a stopped command', async () => {
  const handout = source('handout-export')
  handout.code = handout.code.replace("() => 'handout'", "() => { throw new Error('stopped') }")
  env.sources = [env.sources[0], source('sheet-export'), handout]
  await st().loadExternal()
  const open = vi.fn()
  st().setViewOpener(open)
  try {
    run('open-review')
    expect(open).toHaveBeenCalledWith('plugin:review-desk:review', undefined, undefined)
  } finally { st().setViewOpener(null) }
  const el = document.body.appendChild(document.createElement('div'))
  el.setAttribute(PLUGIN_VIEW_HOST_ATTR, '')
  const off = addonViewMounted(baseId, 'review', el)
  const view = st().views.find(v => v.pluginId === baseId)!
  const unmount = view.item.mount(el, {} as never)
  expect(await listener(baseId)).toEqual(['复习台'])
  await render()
  expect(q('[data-addon-touched="sheet-export"]').textContent).toContain('稳定位置 toolbar')
  expect(q('[data-addon-touched="handout-export"]').textContent).toContain('跟着界面走')
  expect(q('[data-addon-touched="sheet-export"]').textContent).toContain('包括 Agent 调用')
  expect(q('[data-addon-touched="handout-export"]').textContent).toContain('仅手动执行')
  const radios = () => [...document.querySelectorAll<HTMLButtonElement>('.choose-row [role=radio]')]
  expect(radios().map(b => b.textContent)).toEqual(['原版', '导出表格', '导出讲义'])
  expect(run('export')).toBe('original')
  await act(async () => radios()[1].click())
  await act(async () => { expect(await run('export')).toBe('sheet') })
  const selection = 'forsion.pluginAddons.commandOwner.v1.' + JSON.stringify([baseId, 'export'])
  const stored = localStorage.getItem(selection)!
  await act(async () => {
    localStorage.removeItem(selection)
    window.dispatchEvent(new StorageEvent('storage', { key: selection, oldValue: stored }))
  })
  expect(radios()[0].getAttribute('aria-checked')).toBe('true')
  expect(run('export')).toBe('original')
  await act(async () => radios()[2].click())
  await act(async () => { await run('export') })
  expect(q('.stop-note').textContent).toContain('原版没有补跑')
  expect(radios()[2].getAttribute('aria-checked')).toBe('true')
  await act(async () => radios()[0].click())
  expect(run('export')).toBe('original')
  expect(q('.stop-note')).toBeNull()
  await act(async () => {
    if (typeof unmount === 'function') unmount()
    off()
  })
})
