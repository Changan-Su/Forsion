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
