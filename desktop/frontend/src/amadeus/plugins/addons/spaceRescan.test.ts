// @vitest-environment happy-dom
/**
 * When the add-on controls stop or start an add-on (here: Original only), the Space list is rescanned so an
 * add-on's own Space leaves and comes back with it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[], rescans: 0 }))
vi.mock('../../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [], writeTextFile: async () => {}, readTextFile: async () => '' },
}))
vi.mock('../../../userSpaces', () => ({ loadUserSpaces: vi.fn(async () => { env.rescans++ }) }))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const control = await import('./control')

const st = () => usePluginStore.getState()
const src = (id: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code: '', ...over, id })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = [src('base'), src('addon', { apiVersion: 2, extends: [{ id: 'base' }] }), src('other')]
  env.rescans = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  control.resetAddonControlForTest()
  setAddonsEnabledForTest(true)
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  control.resetAddonControlForTest()
})

it('Original only stopping and restarting an add-on rescans the Space list each time', async () => {
  await st().loadExternal()
  expect(st().activeIds).toContain('addon')
  await tick()
  env.rescans = 0
  control.setOriginalOnly('base', true)
  expect(st().activeIds).not.toContain('addon')
  await tick(); await tick()
  expect(env.rescans).toBe(1)
  control.setOriginalOnly('base', false)
  expect(st().activeIds).toContain('addon')
  await tick(); await tick()
  expect(env.rescans).toBe(2)
})

it('a reconcile that changes no add-on does not rescan', async () => {
  await st().loadExternal()
  await tick()
  env.rescans = 0
  control.setOriginalOnly('other', true) // not a base of any add-on: nothing stops
  await tick(); await tick()
  expect(env.rescans).toBe(0)
})
