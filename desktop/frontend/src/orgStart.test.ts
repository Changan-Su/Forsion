// @vitest-environment happy-dom
/** 组织的 Unit 启动时落在哪。插件从商店装(id 是 market-…),它的 Space 在启动落点定下之后才注册。 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadLayout, loadNamedLayout, saveLayout, saveNamedLayout, type LayoutBlob } from '@lcl/engine/layoutPersist'
import { registerSpace, registerView, setActiveSpace, spaceLayoutName, useSpaceStore, useWorkspace } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { pluginSpaceOwner } from './stores/spaceProgress'
import { SpacesTab } from './components/SpacesTab'
import { HOME_SLOT_KEY } from './homeSlot'
import { HostLocaleProvider, setLocaleGlobal, translate } from './i18n'
import { useApp } from './stores/appStore'
import { DEFAULT_SPACE_KEY, HOME_SLOT_SPACE, LAST_EXIT_SPACE, registerSpaces, startupSpacePref } from './spaces'
import { afterStartupHold, useStartupHold } from './startupHold'
import { __resetStartupLanding, landOnStartup, loadUserSpaces, settleAsyncStartupSpace, STARTUP_HOLD_MS } from './userSpaces'

vi.mock('./components/SpaceAppearancePanel', () => ({ SpaceAppearancePanel: () => null }))
vi.mock('./objects/install', () => ({ installObjectLayer: vi.fn() }))

const STORE = 'market-00000000-0000-4000-8000-00000000000a'
const VIEW = `plugin:${STORE}:chat`
const ACTIVE = 'forsion_tangu_active_space'
const recipe = JSON.stringify({ id: 'business', name: 'Business', layout: { main: [{ type: VIEW }], left: [], right: [] } })
const active = () => useSpaceStore.getState().activeSpaceId
const held = () => useStartupHold.getState().held
const blob = (space: string): LayoutBlob => ({ version: 4, space, dockview: { panels: { a: { id: 'a', params: { __loc: 'main', __type: VIEW } } } }, sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } } }) as unknown as LayoutBlob

let listing: Array<{ slug: string; json: string; plugin: string }>
const installed = (on = true) => {
  usePluginStore.setState({ plugins: on ? [{ id: STORE, packageId: 'forsion-business' }] as never : [], activeIds: on ? [STORE] : [], lastSetupError: {} })
  listing = on ? [{ slug: 'business', json: recipe, plugin: STORE }] : []
}
/** 外置插件第一遍装载落定(amadeusPlugins.ts 的那一处)。 */
const pluginsLoaded = async () => { await loadUserSpaces(); settleAsyncStartupSpace(true); await Promise.resolve() }

beforeEach(async () => {
  vi.useFakeTimers()
  localStorage.clear()
  useWorkspace.setState({ mainTabs: [] })
  listing = []
  vi.stubGlobal('tangu', { orgUnit: true, spacesList: async () => listing, appVersion: async () => '9.9.9' })
  await loadUserSpaces() // 撤掉上一例的插件 Space
  usePluginStore.setState({ plugins: [], activeIds: [], lastSetupError: {} })
  registerView({ type: VIEW, displayName: 'Chat', factory: () => null })
  useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [] })
  __resetStartupLanding()
  registerSpaces()
  registerSpace({ id: 'other', name: 'Other', sidebarDefaults: { left: [], right: [] }, build: () => {} } as never)
})
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('lands in the Business Space when the start page was never chosen, without drawing the fallback or writing the preference', async () => {
  landOnStartup()
  expect(held()).toBe(true)
  expect(localStorage.getItem(ACTIVE)).toBeNull()
  installed()
  await pluginsLoaded()
  expect(pluginSpaceOwner.get('business')).toBe(STORE)
  expect([active(), held()]).toEqual(['business', false])
  expect(localStorage.getItem(DEFAULT_SPACE_KEY)).toBeNull()
  expect(localStorage.getItem(HOME_SLOT_KEY)).toBeNull()
})

it('hands Business its own saved layout before the workspace mounts', async () => {
  installed()
  await loadUserSpaces() // 配方版本先记过,存档不算旧
  listing = []; await loadUserSpaces()
  saveLayout(blob('tangu')); saveNamedLayout(spaceLayoutName('business'), blob('business'))
  landOnStartup()
  installed()
  await pluginsLoaded()
  expect(loadLayout()?.space).toBe('business')
  expect(loadNamedLayout(spaceLayoutName('tangu'))?.space).toBe('tangu')
  expect(useWorkspace.getState().sideProfileKey).toBe('business')
})

it.each([
  ['home slot, same as the ordinary default', DEFAULT_SPACE_KEY, HOME_SLOT_SPACE, 'home'],
  ['a fixed Space', DEFAULT_SPACE_KEY, 'tangu', 'tangu'],
  ['last exit', DEFAULT_SPACE_KEY, LAST_EXIT_SPACE, 'tangu'],
  ['another Space in the home slot', HOME_SLOT_KEY, 'tangu', 'tangu'],
])('follows the user choice: %s', async (_, key, value, want) => {
  localStorage.setItem(key, value)
  landOnStartup()
  expect([active(), held()]).toEqual([want, false])
  installed()
  await pluginsLoaded()
  expect(active()).toBe(want)
  expect(localStorage.getItem(key)).toBe(value)
})

it('treats an unreadable preference as unknown: ordinary landing, nothing written', async () => {
  const real = localStorage, writes: string[] = []
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => { if (k === DEFAULT_SPACE_KEY) throw new Error('storage unavailable'); return real.getItem(k) },
    setItem: (k: string, v: string) => { writes.push(k); real.setItem(k, v) },
    removeItem: (k: string) => real.removeItem(k),
  })
  landOnStartup()
  expect([active(), held(), startupSpacePref()]).toEqual(['home', false, HOME_SLOT_SPACE])
  expect(writes.filter((k) => k === DEFAULT_SPACE_KEY || k === HOME_SLOT_KEY)).toEqual([])
})

it('stops waiting as soon as the plugin pass ends without Business, and does not move again', async () => {
  landOnStartup()
  await pluginsLoaded()
  expect([active(), held()]).toEqual(['home', false])
  installed()
  await pluginsLoaded()
  expect(active()).toBe('home')
})

it('does not wait for a disabled Business plugin', async () => {
  installed()
  usePluginStore.setState({ activeIds: [] })
  localStorage.setItem('amadeus.plugins.disabled', JSON.stringify([STORE]))
  landOnStartup()
  await pluginsLoaded()
  expect([active(), held()]).toEqual(['home', false])
})

it.each([
  ['blocked by the version gate', { blocked: 'api' }],
  ['missing a plugin it depends on', { requiresPlugins: [{ id: 'not-there' }] }],
])('does not wait for a Business plugin %s', async (_, extra) => {
  usePluginStore.setState({ plugins: [{ id: STORE, packageId: 'forsion-business', ...extra }] as never })
  landOnStartup()
  await pluginsLoaded()
  expect([active(), held()]).toEqual(['home', false])
})

it('keeps the only copy of another Space layout when it could not be archived', async () => {
  saveLayout(blob('tangu'))
  localStorage.removeItem('forsion_space_recipe_ver')
  landOnStartup()
  installed()
  listing[0].json = JSON.stringify({ ...JSON.parse(recipe), version: '2' })
  const real = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => real.getItem(k), removeItem: (k: string) => real.removeItem(k),
    setItem: (k: string, v: string) => { if (v.includes('space:tangu')) throw new Error('quota'); real.setItem(k, v) },
  })
  await pluginsLoaded()
  expect([active(), held()]).toEqual(['business', false])
  expect(loadNamedLayout(spaceLayoutName('tangu'))).toBeFalsy()
  expect(loadLayout()?.space).toBe('tangu')
})

it('lets the workspace out even when the hand-over throws', async () => {
  landOnStartup()
  const real = localStorage
  vi.stubGlobal('localStorage', { getItem: (k: string) => real.getItem(k), setItem: () => { throw new Error('storage unavailable') }, removeItem: () => { throw new Error('storage unavailable') } })
  try { vi.advanceTimersByTime(STARTUP_HOLD_MS) } catch { /* 存储的错照样抛出来 */ }
  expect(held()).toBe(false)
})

it('runs an outside action only after the workspace has mounted', async () => {
  const run = vi.fn()
  useWorkspace.setState({ api: null })
  landOnStartup()
  afterStartupHold(run)
  await pluginsLoaded()
  await vi.dynamicImportSettled()
  expect([held(), run.mock.calls.length]).toEqual([false, 0])
  useWorkspace.setState({ api: {} as never })
  await vi.advanceTimersByTimeAsync(0)
  expect(run).toHaveBeenCalledTimes(1)
  useWorkspace.setState({ api: null })
  afterStartupHold(run) // 没在等:当场做
  expect(run).toHaveBeenCalledTimes(2)
})

it('gives up at the limit when Business is enabled but never registers, and does not move again', async () => {
  installed()
  listing = []
  landOnStartup()
  await pluginsLoaded()
  expect(held()).toBe(true) // 装着也开着:还可能注册上来
  vi.advanceTimersByTime(STARTUP_HOLD_MS)
  expect([active(), held()]).toEqual(['home', false])
  installed()
  await pluginsLoaded()
  expect(active()).toBe('home')
})

it('keeps the Space someone switched to while waiting', async () => {
  saveLayout(blob('tangu')); saveNamedLayout(spaceLayoutName('other'), blob('other'))
  landOnStartup()
  setActiveSpace('tangu')
  setActiveSpace('other') // 同一下里连切两次:按最后那个
  await Promise.resolve()
  expect([active(), held()]).toEqual(['other', false])
  expect(loadLayout()?.space).toBe('other') // 工作区还没挂上:布局要在这里交接,不然摆出来的是别的 Space 的
  installed()
  await pluginsLoaded()
  expect(active()).toBe('other')
})

it.each([
  ['Personal and standalone Units', { orgUnit: false }],
  ['web and mobile hosts', { orgUnit: undefined }],
])('leaves %s alone', async (_, host) => {
  vi.stubGlobal('tangu', { ...host, spacesList: async () => listing, appVersion: async () => '9.9.9' })
  landOnStartup()
  expect([active(), held()]).toEqual(['home', false])
  installed()
  await pluginsLoaded()
  expect(active()).toBe('home')
})

it('honors a named launch target and system restore', () => {
  vi.stubGlobal('tangu', { orgUnit: true, unitPage: true, unitLaunchSpace: 'other' })
  landOnStartup()
  expect([active(), held()]).toEqual(['other', false])
  vi.stubGlobal('tangu', { orgUnit: true })
  vi.stubGlobal('__forsionRestored', true)
  landOnStartup()
  expect([active(), held()]).toEqual(['tangu', false])
})

it.each([
  ['zh', '商业版 Biz（默认）', '主位槽的 Space（当前是「主页」）'],
  ['en', '商业版 Biz (default)', 'Space in the home slot (now “Home”)'],
] as const)('settings show Business as the default until a choice is made (%s)', async (locale, first, slot) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal(locale)
  useApp.getState().setTr(translate)
  installed()
  listing = [{ slug: 'business', json: recipe.replace('"Business"', '"商业版 Biz"'), plugin: STORE }]
  await loadUserSpaces()
  const host = document.createElement('div'), root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(HostLocaleProvider, null, React.createElement(SpacesTab))))
    const select = host.querySelector('select')!
    expect([...select.options].slice(0, 2).map((o) => o.textContent)).toEqual([first, slot])
    expect(select.selectedIndex).toBe(0)
    expect(localStorage.getItem(DEFAULT_SPACE_KEY)).toBeNull()
    await act(async () => { select.value = HOME_SLOT_SPACE; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(localStorage.getItem(DEFAULT_SPACE_KEY)).toBe(HOME_SLOT_SPACE)
    expect([select.value, select.options[0].textContent]).toEqual([HOME_SLOT_SPACE, slot])
  } finally { await act(async () => root.unmount()); setLocaleGlobal('zh') }
})
