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
const notices = await import('./PanelNotice')
const { usePluginStore, seedDefaultOff } = await import('@amadeus/plugins/pluginStore')
const { setAddonsEnabledForTest } = await import('@amadeus/plugins/addons/flag')
const { resetAddonControlForTest, setOriginalOnly, addonStatus, confirmAddonDeep, applyAddonRebaseSwap } = await import('@amadeus/plugins/addons/control')
const { ADDON_DEEP_OK_PREFIX } = await import('@amadeus/plugins/addons/deepCheck')
const { addonViewMounted } = await import('@amadeus/plugins/addons/host')
const { PLUGIN_VIEW_HOST_ATTR } = await import('@amadeus/plugins/pluginViewModes')
const { PluginAddonsSection, PluginAddonsNotice } = await import('./PluginAddonsSection')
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
  await act(async () => { root!.render(<LocaleProvider><PluginAddonsNotice base={base()} /><PluginAddonsSection base={base()} renderSwitch={() => null} blockedLabel={() => ''} /></LocaleProvider>) })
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
    failed: async pair => await listener({ op: 'failed', pair }) === true,
    check: vi.fn(async () => ({ ok: true as const, source: 'local' as const, pair, rows: plan.samples, entry: { original: b.code, patched } })),
    pages: vi.fn(async () => [{ windowId: 1, running: null, pages: [{ id: 'review', title: '复习台' }] }]),
    change: vi.fn(async change => {
      const result = await listener(change)
      return result === true || result === 'local'
    }),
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  resetAddonControlForTest()
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  document.body.replaceChildren()
  vi.unstubAllGlobals()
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
  expect(setOriginalOnly(baseId, true)).toBe(false)
  expect(await listener({ op: 'original-only', baseId, addonId, pair, pages: [] })).toBe(true)
  expect(run('interval')).toBe(14)
  expect(globals.__starts).toEqual(['stop:plain', 'stop:deep', 'stop:base', 'start:base'])
  globals.__starts = []
  expect(setOriginalOnly(baseId, false)).toBe(false)
  expect(await listener({ op: 'resume', baseId, addonId, pair, pages: [] })).toBe(true)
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
  expect(q('dialog').textContent).toContain('复习台')
  expect(q('dialog').textContent).toContain('怎样撤回')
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
  expect(q('dialog').textContent).toContain('Enable Shorter intervals?')
  expect(q('dialog').textContent).toContain('80% of the original interval')
  expect(q('dialog').textContent).toContain('Made locally')
  expect(q(confirm).disabled).toBe(true)
  expect(bridge.change).not.toHaveBeenCalled()
})

it('uses the original without checking the store or changing consent when deep changes are off', async () => {
  save()
  setAddonsEnabledForTest(undefined)
  setAddonsEnabledForTest(true)
  window.tangu!.pluginAddonDeepEnabled = () => false
  env.sources[1].installedFrom = 'store'
  await st().loadExternal()
  await render()
  expect(bridge.check).not.toHaveBeenCalled()
  expect(q('[data-addon-touched="shorter-intervals"]').textContent).toContain('本次启动未开启深改')
  expect(run('interval')).toBe(14)
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([pair])
})

it('cannot approve a store change or a missing window list', async () => {
  env.sources[1].installedFrom = 'store'
  bridge.pages = async () => null
  await st().loadExternal()
  await render()
  await click(toggle)
  expect(q('dialog').textContent).toContain('未能核实这份深改的商店审核结果')
  expect(q('dialog').textContent).toContain('尚未核清')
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
  expect(await listener(baseId)).toMatchObject({ pages: [{ title: '复习台' }] })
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

const disabled = 'amadeus.plugins.disabled'
it('preserves another window’s disabled IDs before storage events arrive', async () => {
  await st().loadExternal()
  localStorage.setItem(disabled, JSON.stringify(['other']))
  st().disable(baseId)
  expect(JSON.parse(localStorage.getItem(disabled)!)).toEqual(['other', baseId])
  localStorage.setItem(disabled, JSON.stringify(['third', baseId]))
  st().enable(baseId)
  expect(JSON.parse(localStorage.getItem(disabled)!)).toEqual(['third'])
  expect(st().disabledIds).toEqual(['third'])
})

it('seeds new defaults on the latest preferences without dropping another choice', () => {
  localStorage.setItem(disabled, JSON.stringify(['other']))
  const seeded = seedDefaultOff([{ id: 'sample', name: 'Sample', version: '1', builtin: true, defaultOff: true, setup() {} }], [])
  expect(seeded).toEqual(['other', 'sample'])
  expect(JSON.parse(localStorage.getItem(disabled)!)).toEqual(seeded)
})

it('does not run enable effects when saving the preference fails', async () => {
  const op = 'enable'
  save()
  localStorage.setItem(disabled, JSON.stringify([addonId]))
  st().syncDisabledPreferences()
  await st().loadExternal()
  const prev = st()
  globals.__starts = []
  const write = localStorage.setItem.bind(localStorage)
  vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
    if (k === disabled) throw Error('disk full')
    write(k, value)
  })
  expect(await listener({ op, baseId, addonId, pages: [], pair })).toBe(false)
  expect(globals.__starts).toEqual([])
  expect(st().activeIds).toEqual(prev.activeIds)
  expect(st().disabledIds).toEqual(prev.disabledIds)
  expect(localStorage.getItem('amadeus.plugins.enableStamp')).toBeNull()
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([pair])
})

const storageFailures = ['missing storage', 'failed write', 'unreadable record'] as const
function breakStorage(mode: typeof storageFailures[number], record = disabled) {
  const storage = localStorage
  if (mode === 'unreadable record') storage.setItem(record, '{broken')
  const before = storage.getItem(record)
  const write = storage.setItem.bind(storage)
  const writes = vi.spyOn(storage, 'setItem').mockImplementation((k, value) => {
    if (mode === 'failed write') throw Error('disk full')
    write(k, value)
  })
  if (mode === 'missing storage') vi.stubGlobal('localStorage', undefined)
  return () => {
    expect(storage.getItem(record)).toBe(before)
    if (mode !== 'failed write') expect(writes.mock.calls.some(([k]) => k === record)).toBe(false)
  }
}

it.each(storageFailures)('stops the base and its dependents locally and refuses to restart on %s', async mode => {
  env.sources.push(source('sheet-export'))
  await st().loadExternal()
  const toast = vi.spyOn(notices, 'panelToast')
  const unchanged = breakStorage(mode)
  expect(st().disable(baseId)).toBe(true)
  expect(st().activeIds).toEqual([])
  expect(st().disabledIds).toEqual([baseId])
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('重启后'), true)
  st().syncDisabledPreferences()
  expect(st().enable(baseId)).toBe(false)
  expect(st().activeIds).toEqual([])
  expect(st().disabledIds).toEqual([baseId])
  unchanged()
})

it.each(['immediate', 'reload', 'reload one'])('preserves artwork for a temporary stop and its dependents (%s)', async step => {
  const { useAppearance } = await import('../appearance/store')
  const previous = useAppearance.getState().value
  const child = source('sheet-export')
  env.sources.push(child)
  await st().loadExternal()
  const image = 'data:image/png;base64,aGVsbG8='
  const value = {
    ...previous, icon: { id: 'blue', label: 'Blue', pluginId: baseId, image },
    splash: { id: 'sky', label: 'Sky', pluginId: child.id, image },
  }
  const update = vi.fn(async () => value)
  window.tangu!.startupAppearance = { initial: value, update, subscribe: () => () => {} }
  useAppearance.setState({ value })
  try {
    expect(st().activeIds).toContain(child.id)
    const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('full') })
    st().disable(baseId)
    write.mockRestore()
    expect(st().activeIds).toEqual([])
    if (step !== 'immediate') {
      update.mockClear()
      if (step === 'reload') await st().reloadExternal()
      else { await st().reloadOne(baseId); await st().reloadOne(child.id) }
    }
    expect(update).not.toHaveBeenCalled()
    expect(useAppearance.getState().value).toEqual(value)
  } finally {
    delete window.tangu!.startupAppearance
    useAppearance.setState({ value: previous })
  }
})

it.each(['other', baseId])('never overwrites a concurrent disable of %s during a restart probe', async id => {
  await st().loadExternal()
  const fail = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('full') })
  st().disable(baseId)
  fail.mockRestore()
  const read = localStorage.getItem.bind(localStorage)
  const write = localStorage.setItem.bind(localStorage)
  const writes = vi.spyOn(localStorage, 'setItem')
  let pending = true
  vi.spyOn(localStorage, 'getItem').mockImplementation(k => {
    const snapshot = read(k)
    if (k === disabled && pending) {
      pending = false
      write(disabled, JSON.stringify([id]))
    }
    return snapshot
  })
  const enabled = st().enable(baseId)
  expect(pending).toBe(false)
  expect(JSON.parse(read(disabled)!)).toEqual([id])
  expect(writes.mock.calls.some(([k]) => k === disabled)).toBe(false)
  expect(enabled).toBe(id !== baseId)
  expect(st().disabledIds).toEqual([id])
  expect(st().activeIds.includes(baseId)).toBe(enabled)
  expect(Object.keys(localStorage).filter(k => k.startsWith('amadeus.plugins.writeProbe.'))).toEqual([])
})

it('keeps a temporary stop across unrelated writes without persisting it and allows a saved restart', async () => {
  await st().loadExternal()
  setLocaleGlobal('en')
  const toast = vi.spyOn(notices, 'panelToast')
  const fail = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('full') })
  st().disable(baseId)
  fail.mockRestore()
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('restart'), true)
  st().disable('other')
  expect(JSON.parse(localStorage.getItem(disabled)!)).toEqual(['other'])
  expect(st().activeIds).toEqual([])
  expect(st().enable(baseId)).toBe(true)
  expect(st().activeIds).toEqual([baseId])
  expect(st().disabledIds).toEqual(['other'])
})

it.each(storageFailures)('returns to the original locally on %s and blocks a deep restart', async mode => {
  save()
  await st().loadExternal()
  expect(run('interval')).toBe(11)
  const toast = vi.spyOn(notices, 'panelToast')
  const unchanged = breakStorage(mode)
  const request = { baseId, addonId, pair, pages: [] }
  expect(await listener({ ...request, op: 'disable' })).toBe('local')
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('重启后'), true)
  expect(st().disabledIds).toContain(addonId)
  expect(run('interval')).toBe(14)
  st().syncDisabledPreferences()
  expect(await listener({ ...request, op: 'enable' })).toBe(false)
  expect(run('interval')).toBe(14)
  unchanged()
})

it.each(storageFailures)('stays original-only locally on %s until the preference can be saved', async mode => {
  const { ADDON_CONTROL_KEY, originalOnly } = await import('@amadeus/plugins/addons/control')
  save()
  await st().loadExternal()
  const toast = vi.spyOn(notices, 'panelToast')
  const unchanged = breakStorage(mode, ADDON_CONTROL_KEY)
  const request = { baseId, addonId, pair, pages: [] }
  expect(await listener({ ...request, op: 'original-only' })).toBe('local')
  expect(originalOnly(baseId)).toBe(true)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('重启后'), true)
  expect(await listener({ ...request, op: 'resume' })).toBe(false)
  expect(run('interval')).toBe(14)
  unchanged()
})

it.each([toggle, '[data-addon-original-only]'])('can confirm a local stop from %s when approval becomes unreadable', async selector => {
  save()
  await st().loadExternal()
  localStorage.setItem(key, '{broken')
  await render()
  expect(q(selector).disabled).toBe(false)
  await click(selector)
  expect(q(confirm).disabled).toBe(false)
  await click(confirm)
  expect(run('interval')).toBe(14)
  expect(q('dialog')).toBeNull()
  expect(localStorage.getItem(key)).toBe('{broken')
  expect(localStorage.getItem(disabled)).toBeNull()
})

it('applies a relayed stop without touching preferences and rejects a relayed enable', async () => {
  save()
  await st().loadExternal()
  const change = { op: 'disable' as const, baseId, addonId, pair, pages: [] }
  expect(await listener({ op: 'stop-local', change })).toBe('local')
  expect(run('interval')).toBe(14)
  expect(await listener({ op: 'stop-local', change: { ...change, op: 'enable' } })).toBe(false)
  expect(localStorage.getItem(disabled)).toBeNull()
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([pair])
  expect(run('interval')).toBe(14)
})

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void
  const pending = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { pending, resolve, reject }
}
it.each(['success', 'base failure', 'addon failure'])('waits for both setups and handles %s', async mode => {
  const baseTask = deferred(), addonTask = deferred()
  vi.stubGlobal('__baseTask', baseTask.pending)
  vi.stubGlobal('__addonTask', addonTask.pending)
  patched = patched.replace(starts('base'), 'return globalThis.__baseTask')
  env.sources[1].code = 'return globalThis.__addonTask'
  await st().loadExternal()
  let result: boolean | undefined
  const done = bridge.change({ op: 'enable', baseId, addonId, pair, pages: [] }).then(ok => { result = ok })
  await Promise.resolve()
  await Promise.resolve()
  const early = result
  if (mode === 'base failure') baseTask.reject(Error('base failed'))
  else baseTask.resolve()
  await Promise.resolve()
  await Promise.resolve()
  const beforeAddon = result
  if (mode === 'addon failure') addonTask.reject(Error('addon failed'))
  else addonTask.resolve()
  await done
  expect(early).toBeUndefined()
  if (mode !== 'base failure') expect(beforeAddon).toBeUndefined()
  expect(result).toBe(mode === 'success')
  if (mode === 'success') return
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([])
  expect(st().activeIds).not.toContain(addonId)
  await render()
  expect(q('[data-addon-deep-enable]')?.disabled).toBe(false)
  await click('[data-addon-deep-enable]')
  expect(q(confirm)?.disabled).toBe(false)
  await click('.dialog-btn:not([data-primary])')
  await act(async () => st().reloadExternal())
  expect(run('interval')).toBe(14)
})

it('asks before clearing a deep fault and restarting the base', async () => {
  save()
  const { ADDON_HOLD_PREFIX } = await import('@amadeus/plugins/addons/control')
  const hold = ADDON_HOLD_PREFIX + addonId
  localStorage.setItem(hold, JSON.stringify({ reason: 'faulted', version: pair.addonVersion, at: Date.now(), errors: [] }))
  await st().loadExternal()
  await render()
  await click('[data-addon-reenable]')
  expect(run('interval')).toBe(14)
  expect(q(confirm)).toBeTruthy()
  await click('.dialog-btn:not([data-primary])')
  expect(localStorage.getItem(hold)).not.toBeNull()
  await click('[data-addon-reenable]')
  await click(confirm)
  expect(localStorage.getItem(hold)).toBeNull()
  expect(run('interval')).toBe(11)
})

it('includes dependent pages and distinguishes same-title replacement instances', async () => {
  const child = source('sheet-export')
  child.code = "ctx.registerView({ id: 'draft', title: 'Draft', mount() {} })"
  env.sources.push(child)
  await st().loadExternal()
  const el = document.body.appendChild(document.createElement('div'))
  el.setAttribute(PLUGIN_VIEW_HOST_ATTR, '')
  const open = () => addonViewMounted(child.id, 'draft', el)
  let close = open()
  try {
    const before = await listener(baseId)
    expect(JSON.stringify(before)).toContain('Draft')
    close()
    close = open()
    expect(await listener(baseId)).not.toEqual(before)
  } finally { close() }
})

it.each(['only', 'base off'])('saves an inactive deep switch directly when %s', async mode => {
  save()
  await st().loadExternal()
  if (mode === 'only') expect(await listener({ op: 'original-only', baseId, addonId, pair, pages: [] })).toBe(true)
  else st().disable(baseId)
  globals.__starts = []
  await render()
  expect(q(toggle).disabled).toBe(false)
  await click(toggle)
  expect(q('dialog')).toBeNull()
  expect(st().disabledIds).toContain(addonId)
  expect(globals.__starts).toEqual([])
  await act(async () => {
    if (mode === 'only') setOriginalOnly(baseId, false)
    else st().enable(baseId)
  })
  expect(run('interval')).toBe(14)
})

it.each(['unconfirmed', 'disabled'])('does not delay ordinary dependents for an %s change', async mode => {
  if (mode === 'disabled') {
    save()
    localStorage.setItem(disabled, JSON.stringify([addonId]))
    st().syncDisabledPreferences()
  }
  const ready = deferred()
  vi.stubGlobal('__ready', ready.pending)
  env.sources[0].code = env.sources[0].code.replace(starts('base'), 'return globalThis.__ready')
  const plain = source('sheet-export')
  plain.code = starts('plain')
  env.sources.push(plain)
  await st().loadExternal()
  const before = [...globals.__starts]
  ready.resolve()
  await Promise.resolve()
  expect(before).toEqual(['start:plain'])
})

it('clears a selection made in another window before the original radio refreshes', async () => {
  env.sources = [env.sources[0], source('sheet-export')]
  await st().loadExternal()
  await render()
  const selection = 'forsion.pluginAddons.commandOwner.v1.' + JSON.stringify([baseId, 'export'])
  localStorage.setItem(selection, JSON.stringify({ addonId: 'sheet-export' }))
  await click('.choose-row [role=radio]')
  expect(localStorage.getItem(selection)).toBeNull()
  expect(await run('export')).toBe('original')
})

it('clears an unavailable command owner even though the original is running', async () => {
  env.sources = [env.sources[0], source('sheet-export'), source('handout-export')]
  await st().loadExternal()
  await render()
  const radios = () => [...document.querySelectorAll<HTMLButtonElement>('.choose-row [role=radio]')]
  await act(async () => radios()[1].click())
  await act(async () => { st().disable('sheet-export') })
  const hint = q('.choose-row').textContent
  await act(async () => radios()[0].click())
  await act(async () => { st().enable('sheet-export') })
  expect(await run('export')).toBe('original')
  expect(hint).toContain('暂时不可用')
})

it.each(['enable', 'disable'] as const)('only permits stopping locally when the %s decision cannot be written', async op => {
  if (op === 'enable') {
    localStorage.setItem(disabled, JSON.stringify([addonId]))
    st().syncDisabledPreferences()
  } else save()
  await st().loadExternal()
  const before = st()
  globals.__starts = []
  const write = localStorage.setItem.bind(localStorage)
  vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
    if (k === key) throw Error('no room for the decision')
    write(k, value)
  })
  const toast = vi.spyOn(notices, 'panelToast')
  const result = await listener({ op, baseId, addonId, pair, pages: [] })
  if (op === 'disable') {
    expect(result).toBe('local')
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('重启后'), true)
    expect(st().disabledIds).toContain(addonId)
    expect(run('interval')).toBe(14)
    expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([pair])
    expect(JSON.parse(localStorage.getItem(disabled) ?? '[]')).toEqual(before.disabledIds)
    return
  }
  expect(result).toBe(false)
  expect(globals.__starts).toEqual([])
  expect(st().disabledIds).toEqual(before.disabledIds)
  expect(JSON.parse(localStorage.getItem(disabled) ?? '[]')).toEqual(before.disabledIds)
  expect(st().activeIds).toEqual(before.activeIds)
})

it('keeps a disable already saved by another window if revoking the decision fails', async () => {
  save()
  await st().loadExternal()
  localStorage.setItem(disabled, JSON.stringify(['other', addonId]))
  const write = localStorage.setItem.bind(localStorage)
  vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
    if (k === key) throw Error('disk full')
    write(k, value)
  })
  expect(await listener({ op: 'disable', baseId, addonId, pair, pages: [] })).toBe('local')
  expect(JSON.parse(localStorage.getItem(disabled)!)).toEqual(['other', addonId])
  expect(run('interval')).toBe(14)
})

it('retries a failed setup only after explicit approval and shares a later failure with other hosts', async () => {
  vi.stubGlobal('__failOnce', true)
  patched = 'if (globalThis.__failOnce) { globalThis.__failOnce = false; throw Error("stop") }\n' + patched
  await st().loadExternal()
  const request = { op: 'enable' as const, baseId, addonId, pair, pages: [] }
  expect(await listener(request)).toBe(false)
  expect(st().activeIds).toEqual([])
  expect(await listener(request)).toBe(true)
  expect(run('interval')).toBe(11)
  expect(await bridge.failed(pair)).toBe(true)
  expect(run('interval')).toBe(14)
  expect(JSON.parse(localStorage.getItem(key)!).pairs).toEqual([])
  expect(await bridge.failed({ ...pair, baseVersion: 'stale' })).toBe(true)
  expect(run('interval')).toBe(14)
})

it('does not let a generic enable restore a disabled deep add-on', async () => {
  save()
  localStorage.setItem(disabled, JSON.stringify([addonId]))
  st().syncDisabledPreferences()
  await st().loadExternal()
  expect(st().enable(addonId)).toBe(false)
  expect(run('interval')).toBe(14)
  expect(await listener({ op: 'enable', baseId, addonId, pair, pages: [] })).toBe(true)
  expect(run('interval')).toBe(11)
})

it('does not seed or overwrite when the first boot read fails and later reads work', () => {
  localStorage.setItem(disabled, JSON.stringify(['other']))
  const read = localStorage.getItem.bind(localStorage)
  let broken = true
  vi.spyOn(localStorage, 'getItem').mockImplementation(k => {
    if (k === disabled && broken) { broken = false; throw Error('busy') }
    return read(k)
  })
  usePluginStore.setState({ initialized: false })
  st().init([{ id: 'sample', name: 'Sample', version: '1', builtin: true, defaultOff: true, setup() {} }])
  expect(localStorage.getItem(disabled)).toBe('["other"]')
  expect(localStorage.getItem('amadeus.plugins.defaultOffSeen')).toBeNull()
  expect(st().activeIds).toEqual([])
})

it.each(['settings', 'dependency'])('confirms a deep change from the %s enable action', async entry => {
  const { ForsionPluginSettingsPage } = await import('./PluginSettingsHost')
  const { RequiredPlugins } = await import('./AmadeusPluginsTab')
  localStorage.setItem(disabled, JSON.stringify([addonId]))
  st().syncDisabledPreferences()
  await st().loadExternal()
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(<LocaleProvider>{entry === 'settings'
    ? <ForsionPluginSettingsPage plugin={addon()} />
    : <RequiredPlugins p={{ ...base(), id: 'reader', requiresPlugins: [{ id: addonId }] }} />
  }</LocaleProvider>))
  const enable = [...host.querySelectorAll('button')].find(b => b.textContent === '启用')
  expect(enable).toBeTruthy()
  await act(async () => enable!.click())
  expect(run('interval')).toBe(14)
  expect(q(confirm)).toBeTruthy()
  await click(confirm)
  expect(run('interval')).toBe(11)
})

it('asks for separate confirmation again after an identical store reinstall', async () => {
  const base = 'market-00000000-0000-4000-8000-000000000001'
  const addon = 'market-00000000-0000-4000-8000-000000000002'
  const nonce = sha('first install')
  env.sources = env.sources.map((src, i) => ({ ...src, packageId: src.id, id: i ? addon : base,
    dir: i ? addon : base, installedFrom: 'store' }))
  pair = { ...pair, addonId: addon, baseId: base, storeInstallation: nonce }
  bridge.check = async () => ({ ok: true, source: 'store', pair, rows: env.sources[1].deep!.samples,
    entry: { original: env.sources[0].code, patched } })
  const interval = () => st().commands.find(c => c.pluginId === base && c.item.id === 'interval')!.item.run()
  const current = () => st().plugins.find(p => p.id === addon)!
  await st().loadExternal()
  expect(interval()).toBe(14)
  const shown = addonStatus(current()).deep?.pair
  expect(shown).toEqual(pair)
  expect(confirmAddonDeep(current(), pair)).toBe(true)
  expect(interval()).toBe(11)
  pair = { ...pair, storeInstallation: sha('reinstall') }
  await st().reloadExternal()
  expect(interval()).toBe(14)
  expect(confirmAddonDeep(current(), shown!)).toBe(false)
  expect(confirmAddonDeep(current(), pair)).toBe(true)
  expect(interval()).toBe(11)
  bridge.check = async () => { throw Error('offline') }
  await st().reloadExternal()
  expect(interval()).toBe(14)
  const change = await listener({ op: 'disable', baseId: base, addonId: addon, pages: null })
  expect(change).toBe(true)
  expect(st().disabledIds).toContain(addon)
})
