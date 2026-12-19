// @vitest-environment happy-dom
/** An add-on's own Space (recipe flagged `addon`) is listed only while that add-on runs. */
import { beforeEach, expect, it } from 'vitest'
import { registerView } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { useSpaceStore } from '@lcl/engine'
import { loadUserSpaces } from './userSpaces'

const ADDON = 'demo-addon'
const recipe = JSON.stringify({ id: 'addon-space', name: 'Addon space', layout: { main: [{ type: `plugin:${ADDON}:page` }], left: [], right: [] } })

beforeEach(() => {
  ;(window as any).tangu = { spacesList: async () => [{ slug: 'addon-space', json: recipe, plugin: ADDON, addon: true }], appVersion: async () => '9.9.9' }
  registerView({ type: `plugin:${ADDON}:page`, displayName: () => 'page', factory: () => null })
})

it('lists an add-on Space only while the add-on runs', async () => {
  usePluginStore.setState({ activeIds: [] })
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'addon-space')).toBe(false)
  usePluginStore.setState({ activeIds: [ADDON] })
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'addon-space')).toBe(true)
  usePluginStore.setState({ activeIds: [] })
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'addon-space')).toBe(false)
})

it('two folders with the same plugin ID: only the folder the loader runs lists its recipe', async () => {
  const builtinOnly = (id: string) => JSON.stringify({ id, name: id, layout: { main: [{ type: `plugin:${ADDON}:page` }], left: [], right: [] } })
  ;(window as any).tangu.spacesList = async () => [
    { slug: 'refused-space', json: builtinOnly('refused-space'), plugin: 'twin', dir: 'twin-old' },
    { slug: 'loaded-space', json: builtinOnly('loaded-space'), plugin: 'twin', dir: 'twin-new' },
  ]
  usePluginStore.setState({ plugins: [{ id: 'twin', name: 'Twin', version: '1', dir: 'twin-new', setup() {} }] as never, activeIds: ['twin'] })
  await loadUserSpaces()
  const ids = useSpaceStore.getState().spaces.map((s) => s.id)
  expect(ids).toContain('loaded-space')
  expect(ids).not.toContain('refused-space')
})
