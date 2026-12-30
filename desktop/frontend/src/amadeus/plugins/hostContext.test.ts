// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from './types'
import { appSignals, attachHost, hostMembers, withHost } from './hostContext'
import type { HostFactory } from '../../../../shared/pluginHostChannels'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  fallback: vi.fn(async () => 'local'),
  issued: vi.fn(async () => 'issued'),
  disk: new Map<string, string>(),
  read: vi.fn(async (id: string) => env.disk.get(id) ?? '{"ok":true}'),
  hostRead: vi.fn(async (id: string) => env.disk.get(id) ?? null),
  write: vi.fn(async (id: string, text: string) => { env.disk.set(id, text) }), peek: vi.fn(async () => '{}'),
  close: vi.fn(), untrack: vi.fn(), track: vi.fn(), fail: false,
}))
vi.mock('../../services/syncSeal', () => ({ AGENT_SYNC_SEALED: true, PLUGIN_DATA_SYNC_SEALED: false }))
vi.mock('../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    pluginStorage: env.fallback, readPluginData: async () => null, writePluginData: async () => {} },
}))
const contexts = new Map<string, PluginContext>()
Object.assign(globalThis, { contexts })
const factory = {
  host: { readPluginData: env.hostRead },
  open() {
    if (env.fail) return null
    let live = true
    const guarded = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      (...args: A) => live ? call(...args) : Promise.reject(new Error('plugin-disposed'))
    return {
      close() { live = false; env.close() },
      pluginStorage: guarded(env.issued), readPluginData: guarded(env.read),
      sites: guarded(async () => ({ ok: false, failure: { reason: 'network' } })),
      writePluginData: guarded(env.write), peekPluginData: guarded(env.peek),
    }
  },
  track: (url: string, id: string) => { env.track(url, id); return env.untrack },
  watch: vi.fn(),
} as unknown as HostFactory
Object.assign(window, { takePluginHost: () => factory })
const { usePluginStore, pluginFootprint } = await import('./pluginStore')
const { setAddonsEnabledForTest } = await import('./addons/flag')
const { getDevRecord } = await import('./devRecords')
const store = usePluginStore.getState
function plugin(id: string, bases: string[] = [], extra: Partial<ExternalPluginSource> = {}): ExternalPluginSource {
  return { id, name: id, version: '1.0.0', apiVersion: bases.length ? 2 : 1, code: 'contexts.set(' + JSON.stringify(id) + ', ctx)',
    ...(bases.length ? { extends: bases.map(id => ({ id })) } : {}), ...extra }
}
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  contexts.clear()
  env.disk.clear()
  env.fail = false
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, settings: [] })
  window.tangu = { account: { request: vi.fn() } } as unknown as typeof window.tangu
  setAddonsEnabledForTest(true)
})
afterEach(() => {
  for (const id of [...store().activeIds].reverse()) store().disable(id)
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  vi.restoreAllMocks()
})

function check(ctx: PluginContext) {
  const host = ctx.host!
  expect(Object.keys(host)).toEqual(['commands', 'signals', 'data', 'ui', 'menu'])
  expect(Object.getOwnPropertyDescriptor(ctx, 'host')).toMatchObject({ enumerable: false, writable: false, configurable: false })
  expect({ ...ctx }).not.toHaveProperty('host')
  // Add-on facades belong to a particular plugin, outside the five host groups.
  const top = new Set(Object.keys(ctx).filter(k => !['internals', 'base', 'bases', 'ext', 'ui'].includes(k)))
  for (const [group, value] of Object.entries(host)) {
    expect(Object.isFrozen(value)).toBe(true)
    for (const [key, leaf] of Object.entries(value)) {
      expect(['internals', 'base', 'bases', 'ext']).not.toContain(key)
      const original = key === 'surface' ? ctx.ui : key === 'spaceContextMenu' ? ctx.spaces?.contextMenu
        : key in ctx ? Reflect.get(ctx, key)
        : group === 'ui' || key === 'contextMenu' ? Reflect.get(ctx.ui!, key) : Reflect.get(ctx.app, key)
      expect(leaf, group + '.' + key).toBe(original)
      top.delete(key)
    }
  }
  expect([...top]).toEqual([])
  expect(host.ui.surface).toBe(ctx.ui)
  for (const key of Object.keys(ctx.ui ?? {})) expect(Reflect.get(host.ui, key)).toBe(Reflect.get(ctx.ui!, key))
  expect(host.commands.registerCommand).toBe(ctx.registerCommand)
  expect(host.data.saveData).toBe(ctx.saveData)
  expect(host.menu.contextMenu).toBe(ctx.ui?.contextMenu)
  expect(host.signals.subscribePage).toBe(ctx.app.subscribePage)
}

it.each([false, true])('projects final references with add-ons enabled=%s', async enabled => {
  setAddonsEnabledForTest(enabled)
  env.sources = [plugin('notes'), plugin('work'), plugin('dev', [], { dev: true })]
  await store().loadExternal()
  expect(contexts.size).toBe(3)
  for (const ctx of contexts.values()) {
    expect('ext' in ctx).toBe(enabled)
    check(ctx)
  }
  expect(new Set(env.track.mock.calls.map(c => c[0])).size).toBe(3)
  expect(env.track.mock.calls.every(([url]) => /^forsion-host\/\d+\/main\.js$/.test(url))).toBe(true)
})

it('projects only the decorated account for both add-ons and adapters', async () => {
  env.sources = [plugin('notes'), plugin('work'), plugin('reader', ['notes']), plugin('adapter', ['notes', 'work'])]
  await store().loadExternal()
  for (const id of ['reader', 'adapter']) {
    const ctx = contexts.get(id)!
    expect(ctx.host!.data.account).toBeDefined()
    expect(ctx.host!.data.account!.request).toBeUndefined()
    expect(ctx.host!.ui.confirm).toBe(ctx.ui?.confirm)
    check(ctx)
  }
  expect(Object.keys(contexts.get('adapter')!.bases!)).toEqual(['notes', 'work'])
  for (const id of ['notes', 'work']) {
    const ctx = contexts.get(id)!
    expect(ctx.host!.data.account?.request).toBeTypeOf('function')
    check(ctx)
  }
})

it('keeps dynamic getters, optional absence, shallow freeze and the explicit copy', () => {
  let locations = ['main']
  const ui = { confirm: vi.fn() }
  const ctx = attachHost({ ui, app: {}, get viewLocations() { return locations } } as unknown as PluginContext)
  const copy = withHost(Object.assign({}, ctx), ctx.host)
  expect(copy.host).toBe(ctx.host)
  expect(Object.keys(copy)).not.toContain('host')
  expect(ctx.host!.data).not.toHaveProperty('storage')
  expect(ctx.host!.ui).not.toHaveProperty('haptic')
  expect(Object.isFrozen(ui)).toBe(false)
  expect(Object.isFrozen(ctx)).toBe(false)
  locations = ['left']
  expect(copy.host!.ui.viewLocations).toBe(locations)
})

it('forgets a video mount when another player takes its container', async () => {
  const id = 'one'
  env.sources = [plugin(id, [], { userSites: true })]
  await store().loadExternal()
  const box = document.createElement('div')
  const mount = contexts.get(id)!.ui!.mountVideoPlayer!
  const mounts = () => pluginFootprint(id).effects.filter(e => e.label === 'videoPlayer')
  const onError = vi.fn()
  const first = mount(box, { source: { found: 'first' }, onError })
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce())
  const second = mount(box, { source: { found: 'second' }, onError })
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
  expect(mounts()).toHaveLength(1)
  await expect(first.capture!()).rejects.toMatchObject({ code: 'player_no_frame' })
  first.dispose()
  expect(mounts()).toHaveLength(1)
  second.dispose()
  expect(mounts()).toHaveLength(0)
})

it('uses the issued storage bridge and revokes the scope on disable', async () => {
  env.sources = [plugin('notes')]
  await store().loadExternal()
  const storage = contexts.get('notes')!.host!.data.storage!
  expect(await storage.readText('a')).toBe('issued')
  store().disable('notes')
  expect(env.close).toHaveBeenCalledOnce()
  expect(env.untrack).toHaveBeenCalledOnce()
  await expect(storage.readText('a')).rejects.toThrow('plugin-disposed')
  expect(env.issued).toHaveBeenCalledOnce()
})

it('keeps the legacy bridge on issuance failure', async () => {
  env.fail = true
  env.sources = [plugin('fallback', [], { dev: true })]
  await store().loadExternal()
  expect(await contexts.get('fallback')!.host!.data.storage!.readText('a')).toBe('local')
  expect(env.issued).not.toHaveBeenCalled()
  expect(getDevRecord('fallback').logs.some(row => row.level === 'debug')).toBe(true)
})

it.each(['throw new Error("failed")', 'return Promise.reject(new Error("failed"))'])('tears down failed setup %s', async code => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  env.sources = [plugin('broken', [], { code })]
  await store().loadExternal()
  await Promise.resolve()
  expect(env.close).toHaveBeenCalledOnce()
  expect(env.untrack).toHaveBeenCalledOnce()
})

it('uses the same activation for JSON and both delegated data paths', async () => {
  env.sources = [plugin('notes'), plugin('reader', ['notes'], { dev: true })]
  await store().loadExternal()
  const ctx = contexts.get('reader')!
  expect(await ctx.host!.data.loadData!()).toEqual({ ok: true })
  await ctx.saveData!({ demo: true })
  expect(env.read).toHaveBeenCalledWith('reader')
  expect(env.write).toHaveBeenCalledWith('reader', '{"demo":true}')
  if (!ctx.base || ctx.base.ui) throw new Error('Expected a plugin base')
  await ctx.base.data.read()
  await ctx.base.storage.readText('a')
  expect(env.peek).toHaveBeenCalledWith('notes', 'reader')
  expect(env.issued).toHaveBeenCalledWith({ addon: 'reader', id: 'notes', op: 'readText', path: 'a' })
})

it('finishes a queued sync upload after disable without keeping the plugin bridge alive', async () => {
  let release!: () => void
  const first = new Promise<void>(resolve => { release = resolve })
  const uploads: string[] = []
  const cloudFetch = vi.fn(async ({ method, path, body }) => {
    if (method !== 'PUT' || path !== '/plugin-data/notes') return { status: 404 }
    uploads.push(body.value)
    if (uploads.length === 1) await first
    return { status: 200, json: { version: uploads.length } }
  })
  Object.assign(window.tangu!, { cloudFetch })
  env.sources = [plugin('notes', [], { syncData: true })]
  await store().loadExternal()
  const ctx = contexts.get('notes')!
  await ctx.saveData!({ n: 1 })
  await vi.waitFor(() => expect(uploads).toEqual(['{"n":1}']))
  await ctx.saveData!({ n: 2 })
  store().disable('notes')
  expect(env.close).toHaveBeenCalledOnce()
  await expect(ctx.saveData!({ n: 3 })).rejects.toThrow('plugin-disposed')
  await expect(ctx.loadData!()).rejects.toMatchObject({ code: 'plugin-data-unreadable' })
  expect(uploads).toHaveLength(1)
  release()
  await vi.waitFor(() => expect(uploads).toEqual(['{"n":1}', '{"n":2}']))
  expect(env.hostRead.mock.calls).toEqual([['notes'], ['notes']])
  expect(env.write).toHaveBeenCalledTimes(2)
})

it.each(['data', 'storage'] as const)('preserves disposed for %s while waiting for access and before IPC', async kind => {
  const { AddonDataError } = await import('./addons/data')
  const { addonHooks } = await import('./addons/hookTable')
  env.sources = [plugin('notes'), plugin('reader', ['notes'], { dev: true })]
  await store().loadExternal()
  const read = () => {
    const base = contexts.get('reader')!.base!
    if (base.ui) throw new Error('Expected a plugin base')
    return kind === 'data' ? base.data.read() : base.storage.readText('a')
  }
  const disposed = async (pending: Promise<unknown>) => {
    await expect(pending).rejects.toBeInstanceOf(AddonDataError)
    await expect(pending).rejects.toMatchObject({ code: 'addon-data-denied', reason: 'disposed' })
  }
  const pending = read()
  store().disable('reader')
  await disposed(pending)
  await disposed(read())
  store().enable('reader')
  expect(store().activeIds).toContain('reader')
  // Queue disable after the permission check succeeds, before the awaiting caller can use the bridge.
  const stop = addonHooks.subscribe(({ type, hook }) => {
    if (type === 'add' && hook.kind === 'data-read') queueMicrotask(() => store().disable('reader'))
  })
  try { await disposed(read()) } finally { stop() }
  expect(env.close).toHaveBeenCalledTimes(2)
  expect(env.issued).not.toHaveBeenCalled()
  expect(env.peek).not.toHaveBeenCalled()
})

it('releases the old activation on reload and unload', async () => {
  env.sources = [plugin('work')]
  await store().loadExternal()
  const first = env.track.mock.calls[0][0]
  await store().reloadOne('work', { force: true })
  expect(env.track.mock.calls.at(-1)![0]).not.toBe(first)
  expect(env.close).toHaveBeenCalledOnce()
  env.sources = []
  await store().loadExternal()
  expect(env.close).toHaveBeenCalledTimes(2)
  expect(env.untrack).toHaveBeenCalledTimes(2)
})

it('covers all 79 top-level capabilities, including members unavailable in this window', () => {
  const keys = Object.values(hostMembers).flat()
  type Missing = Exclude<keyof PluginContext, typeof keys[number] | 'ui' | 'host' | 'base' | 'bases' | 'ext' | 'internals'>
  const exhaustive: Record<Missing, never> = {}
  expect(Object.keys(exhaustive)).toHaveLength(0)
  expect(new Set(keys).size + 1).toBe(79)
  const ctx = Object.fromEntries(keys.map(key => [key, vi.fn()])) as unknown as PluginContext
  ctx.app = Object.fromEntries([...appSignals, 'runCommand'].map(key => [key, vi.fn()])) as unknown as PluginContext['app']
  ctx.ui = { contextMenu: vi.fn(), mountChatBox: vi.fn() } as unknown as PluginContext['ui']
  ctx.spaces = { contextMenu: vi.fn() } as unknown as PluginContext['spaces']
  check(attachHost(ctx))
  expect(ctx.host!.menu.spaceContextMenu).toBe(ctx.spaces!.contextMenu)
  expect(ctx.host!.commands.runCommand).toBe(ctx.app.runCommand)
  for (const key of appSignals) expect(ctx.host!.signals[key]).toBe(ctx.app[key])
})
