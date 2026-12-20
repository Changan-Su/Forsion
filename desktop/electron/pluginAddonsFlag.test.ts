import { afterEach, expect, it } from 'vitest'
import {
  initPluginAddons, initPluginAddonFeatures, pluginAddonPointsEnabled, pluginAddonPointSuggestionsEnabled,
  pluginAddonReplaceEnabled, pluginAddonDeepEnabled, sandboxAddonFeatures,
} from './pluginAddonsFlag'

const all = {
  pluginAddonPointsEnabled: true, pluginAddonPointSuggestionsEnabled: true,
  pluginAddonReplaceEnabled: true, pluginAddonDeepEnabled: true,
}
const flags = () => [pluginAddonPointsEnabled(), pluginAddonPointSuggestionsEnabled(), pluginAddonReplaceEnabled(), pluginAddonDeepEnabled()]
const off = [false, false, false, false]
afterEach(() => { initPluginAddons(false); initPluginAddonFeatures(null) })

it('uses a startup snapshot and requires the master switch', () => {
  const saved = { ...all }
  initPluginAddonFeatures(saved)
  expect(flags()).toEqual(off)
  expect(sandboxAddonFeatures()).toEqual({})
  initPluginAddons(true)
  saved.pluginAddonPointsEnabled = false
  expect(flags()).toEqual([true, true, true, true])
  expect(sandboxAddonFeatures()).toEqual(all)
  initPluginAddonFeatures(saved)
  expect(flags()).toEqual([false, false, true, true])
  expect(sandboxAddonFeatures()).toEqual({ pluginAddonReplaceEnabled: true, pluginAddonDeepEnabled: true })
})

it('defaults off, including unreadable config and non-boolean values', () => {
  initPluginAddons(true)
  for (const cfg of [null, {}, JSON.parse('{"pluginAddonPointsEnabled":1,"pluginAddonReplaceEnabled":"true","pluginAddonDeepEnabled":{}}')]) {
    initPluginAddonFeatures(cfg)
    expect(flags()).toEqual(off)
  }
})
