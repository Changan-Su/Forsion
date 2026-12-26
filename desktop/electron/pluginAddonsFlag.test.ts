import { afterEach, expect, it } from 'vitest'
import {
  initPluginAddons, initPluginAddonFeatures, pluginAddonPointsEnabled, pluginAddonPointSuggestionsEnabled,
  pluginAddonReplaceEnabled, pluginAddonDeepEnabled, preferenceOr, sandboxAddonFeatures,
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

it('applies a desktop default only to a preference that was never written', () => {
  const key = 'pluginAddonPointsEnabled'
  expect(preferenceOr({}, key, true)).toBe(true)
  expect(preferenceOr({}, key, false)).toBe(false)
  expect(preferenceOr({ [key]: false }, key, true)).toBe(false)
  expect(preferenceOr({ [key]: true }, key, false)).toBe(true)
  for (const value of [null, 1, 'true', {}]) expect(preferenceOr({ [key]: value }, key, true)).toBe(false)
  expect(preferenceOr(undefined, key, true)).toBe(false) // unreadable config
})
