// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [] },
}))

const { usePluginStore, pluginSetupSettled, pluginWanted, unmetPluginDeps } = await import('../pluginStore')
const { ADDON_HOLD_PREFIX, addonControlState, BUILTIN_ADDONS_KEY, addonHold, originalOnly, resetAddonControlForTest, setOriginalOnly } = await import('./control')
const { setAddonsEnabledForTest } = await import('./flag')

const state = usePluginStore.getState
const plugin = (id: string) => state().plugins.find(p => p.id === id)!
const log: string[] = []
const appVersion = vi.fn(async () => '2.15.21+build.2')
const addon = (id: string, opts: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({
  id, dir: id, name: id, version: '1.0.0', apiVersion: 2, minAppVersion: '2.15.19', extends: [{ id: 'forsion' }],
  code: `globalThis.builtinLog.push('${id}:' + ctx.base.id + '@' + ctx.base.version)
    return () => globalThis.builtinLog.push('off:${id}')`,
  ...opts,
})
const disabled = 'amadeus.plugins.disabled'

beforeEach(() => {
  vi.stubGlobal('builtinLog', log)
  vi.stubGlobal('tangu', { appVersion })
  appVersion.mockClear()
  log.length = 0
  localStorage.clear()
  env.sources = []
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], lastSetupError: {}, initialized: false })
  resetAddonControlForTest()
  setAddonsEnabledForTest(true)
})

afterEach(async () => {
  env.sources = []
  await state().reloadExternal()
  resetAddonControlForTest()
  setAddonsEnabledForTest(undefined)
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('desktop UI add-on host', () => {
  it('does not introduce a dependency or query the app version for ordinary plugins alone', async () => {
    env.sources = [{ id: 'ordinary', name: 'Ordinary', apiVersion: 1, version: '1.0.0', code: '' }]
    await state().loadExternal()
    expect(state().activeIds).toEqual(['ordinary'])
    expect(plugin('forsion')).toBeUndefined()
    expect(appVersion).not.toHaveBeenCalled()
  })

  it('never satisfies an ordinary dependency through a temporary app entry', async () => {
    const ordinary = { id: 'ordinary', name: 'Ordinary', apiVersion: 1, version: '1.0.0',
      requiresPlugins: [{ id: 'forsion' }], code: 'globalThis.builtinLog.push("unexpected")' }
    for (const list of [[ordinary], [ordinary, addon('local')], [ordinary]]) {
      env.sources = list
      await state().reloadExternal()
      expect(unmetPluginDeps(plugin('ordinary'))[0]?.reason).toBe('missing')
      expect(state().activeIds).not.toContain('ordinary')
    }
    expect(log).toEqual([])
  })

  it('runs only with consent, preserves explicit stops and never turns the app into a switchable plugin', async () => {
    localStorage.setItem(disabled, JSON.stringify(['forsion', 'off']))
    env.sources = [addon('local'), addon('project', { dev: true, dir: undefined }), addon('off')]
    state().init([])
    await state().loadExternal()
    const base = plugin('forsion')
    expect(base).toMatchObject({ builtin: true, packageId: 'forsion', version: '2.15.21+build.2' })
    expect(state().activeIds).toEqual(['forsion'])
    expect(state().settings.some(row => row.pluginId === 'forsion')).toBe(false)
    expect(pluginSetupSettled('forsion')).toBe(true)
    expect(pluginWanted(base)).toBe(true)
    expect(originalOnly('forsion')).toBe(true)
    expect(log).toEqual([])
    expect(setOriginalOnly('forsion', false)).toBe(true)
    expect(log).toEqual(['local:forsion@2.15.21+build.2', 'project:forsion@2.15.21+build.2'])
    state().toggle('forsion')
    expect(state().disable('forsion')).toBe(false)
    expect(state().enable('forsion')).toBe(false)
    await state().reloadOne('forsion')
    await state().reloadExternal()
    expect(plugin('forsion')).toBe(base)
    expect(appVersion).toHaveBeenCalledTimes(1)
    expect(log).toHaveLength(2)
    expect(setOriginalOnly('forsion', true)).toBe(true)
    expect(log.slice(2)).toEqual(['off:project', 'off:local'])
    expect(state().activeIds).toEqual(['forsion'])
    expect(setOriginalOnly('forsion', false)).toBe(true)
    expect(state().activeIds).toEqual(['forsion', 'local', 'project'])
    expect(localStorage.getItem(disabled)).toBe(JSON.stringify(['forsion', 'off']))
  })

  it('follows the app-wide choice in another window after a single-project reload', async () => {
    env.sources = [addon('local')]
    await state().reloadOne('local')
    expect(state().activeIds).toEqual(['forsion'])
    const change = (value: string) => {
      localStorage.setItem(BUILTIN_ADDONS_KEY, value)
      window.dispatchEvent(new StorageEvent('storage', { key: BUILTIN_ADDONS_KEY, newValue: value }))
    }
    change('enabled')
    expect(log).toEqual(['local:forsion@2.15.21+build.2'])
    change('disabled')
    expect(log.at(-1)).toBe('off:local')
    expect(state().activeIds).toEqual(['forsion'])
    expect(localStorage.getItem(disabled)).toBeNull()
    change('enabled')
    expect(state().activeIds).toEqual(['forsion', 'local'])
    expect(log).toHaveLength(3)
  })

  it('respects a fault pause saved elsewhere even before the storage event arrives', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    expect(addonControlState().holds.local).toBeUndefined()
    localStorage.setItem(ADDON_HOLD_PREFIX + 'local', JSON.stringify({
      reason: 'faulted', version: '1.0.0', at: Date.now(), errors: ['failed'],
    }))
    env.sources = [addon('local')]
    await state().loadExternal()
    expect(state().activeIds).toEqual(['forsion'])
    expect(log).toEqual([])
  })

  it('restores the original in this window without overwriting damaged preferences', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    env.sources = [addon('local')]
    await state().loadExternal()
    expect(state().activeIds).toContain('local')
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'damaged')
    expect(setOriginalOnly('forsion', true)).toBe(false)
    expect(state().activeIds).toEqual(['forsion'])
    expect(localStorage.getItem(BUILTIN_ADDONS_KEY)).toBe('damaged')
  })

  it('rechecks consent if the original UI is restored between planning and setup', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    env.sources = [
      { name: 'Restore', id: 'restore', apiVersion: 1, version: '1.0.0', code: `localStorage.removeItem('${BUILTIN_ADDONS_KEY}')` },
      addon('local'),
    ]
    await state().loadExternal()
    expect(state().activeIds).toEqual(['forsion', 'restore'])
    expect(log).toEqual([])
  })

  it('never treats an external ID or alias as the app, or a remote package as a local add-on', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    const impostor = { name: 'Other', apiVersion: 1, version: '9.0.0', code: "globalThis.builtinLog.push('fake')" }
    env.sources = [
      { ...impostor, id: 'forsion' }, { ...impostor, id: 'alias', packageId: 'forsion' },
      addon('store', { installedFrom: 'store' }), addon('staged', { dir: 'market-342ecb10-a922-462d-ac28-5cc3cb812168' }),
      addon('unknown', { dir: undefined }), addon('agent', { agent: 'demo' }), addon('bundle', { addonEngineHalf: true }),
      addon('adapter', { extends: [{ id: 'forsion' }, { id: 'local' }] }), addon('local'),
    ]
    await state().loadExternal()
    expect(log).toEqual(['local:forsion@2.15.21+build.2'])
    expect(state().plugins.filter(p => p.id === 'forsion')).toHaveLength(1)
    expect(plugin('alias')).toBeUndefined()
    for (const id of ['store', 'staged', 'unknown', 'agent', 'bundle', 'adapter']) expect(plugin(id).blocked).toBe('invalid')
    env.sources = [addon('local', { installedFrom: 'store' })]
    await state().reloadOne('local')
    expect(plugin('local').blocked).toBe('invalid')
    expect(log.at(-1)).toBe('off:local')
  })

  it('checks the running app version, including prerequisites, and respects a loader refusal on refresh', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    env.sources = [
      addon('future', { minAppVersion: '2.15.21+build.3' }),
      addon('later', { extends: [{ id: 'forsion', minVersion: '2.16.0' }] }),
      addon('compatible', { minAppVersion: '2.15.21+build.1' }),
    ]
    await state().loadExternal()
    expect(log).toEqual(['compatible:forsion@2.15.21+build.2'])
    expect(plugin('future').blocked).toBe('minApp')
    expect(unmetPluginDeps(plugin('later'))[0]).toMatchObject({ reason: 'version', have: '2.15.21+build.2' })
    env.sources = [addon('compatible', { blocked: 'invalid', blockedReason: 'Unsupported app version' })]
    await state().reloadExternal()
    expect(plugin('compatible').blockedReason).toBe('Unsupported app version')
    expect(log.at(-1)).toBe('off:compatible')
    env.sources = [addon('compatible')]
    await state().reloadOne('compatible')
    expect(log.at(-1)).toBe('compatible:forsion@2.15.21+build.2')
  })

  it('trips only the faulty version after three render errors during setup, then accepts a fixed version', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    document.body.innerHTML = '<main><h2>Original</h2></main>'
    const original = document.querySelector('h2')!
    const good = `ctx.base.ui.mount({
      id: 'title', selector: 'main > h2', position: 'replace',
      render() { const title = document.createElement('strong'); title.textContent = 'Replacement'; return title }
    })`
    const broken = good + `
      for (let i = 0; i < 3; i++) ctx.base.ui.mount({
        id: 'failed-' + i, selector: 'main > h2', position: 'after',
        render() { throw new Error('Title failure ' + i) }
      })`
    env.sources = [addon('other'), addon('faulty', { code: broken })]
    await state().loadExternal()
    await vi.waitFor(() => expect(state().activeIds).toEqual(['forsion', 'other']))
    expect(addonHold(plugin('faulty'))?.errors).toEqual(['Title failure 0', 'Title failure 1', 'Title failure 2'])
    expect(document.querySelector('strong')).toBeNull()
    expect(getComputedStyle(original).display).not.toBe('none')
    expect(pluginWanted(plugin('faulty'))).toBe(true)
    await state().reloadOne('faulty', { force: true })
    expect(state().isActive('faulty')).toBe(false)
    env.sources[1] = addon('faulty', { code: good, version: '1.0.1' })
    await state().reloadOne('faulty')
    expect(state().isActive('faulty')).toBe(true)
    expect(document.querySelector('strong')?.textContent).toBe('Replacement')
    expect(log).toEqual(['other:forsion@2.15.21+build.2'])
    expect(setOriginalOnly('forsion', true)).toBe(true)
    expect(document.querySelector('strong')).toBeNull()
    expect(document.querySelector('h2')).toBe(original)
    expect(getComputedStyle(original).display).not.toBe('none')
  })

  it('leaves an unreadable disabled list intact and waits for a readable choice', async () => {
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    localStorage.setItem(disabled, '{broken')
    env.sources = [addon('local')]
    state().init([])
    await state().loadExternal()
    expect(log).toEqual([])
    expect(localStorage.getItem(disabled)).toBe('{broken')
    localStorage.setItem(disabled, '[]')
    state().syncDisabledPreferences()
    expect(log).toEqual(['local:forsion@2.15.21+build.2'])
  })

  it.each(['switch off', 'no bridge', 'unit', 'sandbox', 'unreadable version'])('keeps UI add-ons inactive for %s', async reason => {
    if (reason === 'switch off') setAddonsEnabledForTest(false)
    if (reason === 'no bridge') vi.stubGlobal('tangu', {})
    if (reason === 'unit') vi.stubGlobal('tangu', { appVersion, unitPage: true })
    if (reason === 'sandbox') vi.stubGlobal('tangu', { appVersion, sandbox: { self: { samples: {} } } })
    if (reason === 'unreadable version') appVersion.mockRejectedValueOnce(new Error('unavailable'))
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'enabled')
    env.sources = [addon('local')]
    await state().loadExternal()
    expect(state().activeIds).toEqual([])
    expect(plugin('forsion')).toBeUndefined()
    expect(plugin('local').blocked).toBe('api')
    expect(log).toEqual([])
  })
})
