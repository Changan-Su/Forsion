// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadNamedLayout, saveLayout, saveNamedLayout, type LayoutBlob } from '@lcl/engine/layoutPersist'
import { useBuiltins } from './builtins'
import { pluginSpaceOwner } from './stores/spaceProgress'
import { resolveSpaceLanding } from './spaceLanding'
import { SpacesTab } from './components/SpacesTab'
import { setLocaleGlobal } from './i18n'
import { installSpaceObject, spaceRef } from './objects/space'
import { executeAction, setDetachApi, registerView, useRibbonStore, useSpaceStore, useWorkspace } from '@lcl/engine'
import { HOME_SLOT_KEY, homeSlotSpaceId, setHomeSlotSpace, syncHomeSlot } from './homeSlot'
import {
  applyStartupLanding, awaitedStartupSpace, DEFAULT_SPACE_KEY, HOME_SLOT_SPACE, LAST_EXIT_SPACE, openStartupPage, registerSpaces,
  resolveStartupLanding, resolveStartupTarget, startupSpacePref,
} from './spaces'
import { openAgentsSpace } from './views/agentProfileNav'
import { loadUserSpaces, settleAsyncStartupSpace } from './userSpaces'
import { installTanguSlice } from './stores/appStore'
import { TANGU_SLICE } from './tangu/store/tanguSlice'

vi.mock('./components/SpaceAppearancePanel', () => ({ SpaceAppearancePanel: () => null }))
vi.mock('./objects/install', () => ({ installObjectLayer: vi.fn() }))
vi.mock('./views/agentProfileNav', () => ({ openAgentsSpace: vi.fn(), FLOAT_ONLY_VIEWS: new Set() }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  useWorkspace.setState({ mainTabs: [] })
  useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [] })
  registerSpaces()
})
afterEach(() => { setDetachApi(null); vi.unstubAllGlobals() })

it('registers Tangu without a separate Agents Space or ribbon slot', () => {
  const ids = useSpaceStore.getState().spaces.map((s) => s.id)
  expect(ids).toContain('tangu')
  expect(ids).not.toContain('agents')
  expect(useRibbonStore.getState().items.some((item) => item.id === 'space:agents')).toBe(false)
})

it('keeps the legacy id reserved when plugin Spaces arrive', async () => {
  const type = 'plugin:demo-suite:chat'
  registerView({ type, displayName: 'Chat', factory: () => null })
  const json = JSON.stringify({ id: 'agents', name: 'Demo', layout: { main: [{ type }], left: [], right: [] } })
  vi.stubGlobal('tangu', {
    spacesList: async () => [{ slug: 'agents', json, plugin: 'demo-suite' }],
    appVersion: async () => '9.9.9',
  })
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some((s) => s.id === 'agents')).toBe(false)
})

it.each([
  ['fixed', 'agents', 'home', 'home'],
  ['home slot', HOME_SLOT_SPACE, 'agents', 'home'],
  ['last exit', LAST_EXIT_SPACE, 'home', 'agents'],
])('resolves the old Agents %s to Tangu and opens the page without rewriting preferences', (_, pref, home, last) => {
  localStorage.setItem(DEFAULT_SPACE_KEY, pref)
  localStorage.setItem(HOME_SLOT_KEY, home)
  localStorage.setItem('forsion_tangu_active_space', last)
  expect(resolveStartupTarget(last)).toBe('tangu')
  expect(awaitedStartupSpace()).toBeNull()
  if (home === 'agents') expect(homeSlotSpaceId()).toBe('tangu')
  expect(resolveStartupLanding(last)).toEqual({ id: 'tangu', page: 'agents', waitingFor: null })
  expect(startupSpacePref()).toBe(pref)
  expect(localStorage.getItem(HOME_SLOT_KEY)).toBe(home)
  expect(localStorage.getItem('forsion_tangu_active_space')).toBe(last)
})

it('honors system restore before startup preferences', () => {
  vi.stubGlobal('__forsionRestored', true)
  localStorage.setItem(DEFAULT_SPACE_KEY, 'late-plugin')
  expect(resolveStartupTarget('agents')).toBe('tangu')
  expect(resolveStartupLanding('agents').page).toBe('agents')
  expect(awaitedStartupSpace()).toBeNull()
  localStorage.setItem(DEFAULT_SPACE_KEY, 'agents')
  expect(resolveStartupLanding('tangu').page).toBeNull()
})

it('opens Agents from the old home button until the user explicitly picks Tangu', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  installTanguSlice(TANGU_SLICE)
  localStorage.setItem(HOME_SLOT_KEY, 'agents')
  syncHomeSlot()
  const slot = useRibbonStore.getState().items.find((i) => i.id === 'space:tangu')!
  expect(slot.side).toBe('home')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(slot.component!, { expanded: false })))
    const button = host.querySelector<HTMLButtonElement>('[data-space-id="tangu"]')!
    await act(async () => button.click())
    expect(openAgentsSpace).toHaveBeenCalledOnce()
    expect(localStorage.getItem(HOME_SLOT_KEY)).toBe('agents')
    setHomeSlotSpace('tangu')
    await act(async () => button.click())
    expect(openAgentsSpace).toHaveBeenCalledOnce()
    expect(localStorage.getItem(HOME_SLOT_KEY)).toBe('tangu')
  } finally {
    await act(async () => root.unmount())
  }
})

it('keeps waiting for an unregistered plugin, without interpreting a Tangu fallback as Agents', () => {
  localStorage.setItem(HOME_SLOT_KEY, 'late-plugin')
  expect(awaitedStartupSpace()).toBe('late-plugin')
  expect(resolveStartupLanding('agents').page).toBeNull()
  localStorage.setItem(DEFAULT_SPACE_KEY, 'tangu')
  expect(resolveStartupLanding('agents')).toEqual({ id: 'tangu', page: null, waitingFor: null })
})

it('retains the administrator landing regardless of the device owner’s preference', () => {
  vi.stubGlobal('tangu', { unitPage: true, delegatedAdmin: {} })
  useSpaceStore.setState({ spaces: [] })
  registerSpaces()
  expect(useSpaceStore.getState().spaces.map((s) => s.id)).toEqual(['agents'])
  expect(useSpaceStore.getState().spaces[0].pinned?.left?.[0].type).toBe('agents-roster')
  localStorage.setItem(DEFAULT_SPACE_KEY, 'late-plugin')
  expect(resolveStartupTarget('tangu')).toBe('agents')
  expect(awaitedStartupSpace()).toBeNull()
})

it('does not redirect again when asynchronous Spaces finish loading', () => {
  localStorage.setItem(DEFAULT_SPACE_KEY, 'agents')
  localStorage.setItem('forsion_tangu_active_space', 'home')
  useSpaceStore.setState({ activeSpaceId: 'home' })
  settleAsyncStartupSpace()
  expect(useSpaceStore.getState().activeSpaceId).toBe('home')
  expect(localStorage.getItem('forsion_tangu_active_space')).toBe('home')
})

const ready = () => useWorkspace.setState({ mainTabs: [{ type: 'chat', id: 'c', active: true, title: 'Chat', closable: false, front: true, followActive: true, sig: '' }] })
it('waits for layout initialization and opens once, even if the main tabs change again', async () => {
  openStartupPage('agents')
  expect(openAgentsSpace).not.toHaveBeenCalled()
  ready()
  ready()
  await Promise.resolve()
  expect(openAgentsSpace).toHaveBeenCalledOnce()
})

it('does not pull a user back if they already switched away', async () => {
  openStartupPage('agents')
  ready()
  useSpaceStore.setState({ activeSpaceId: 'home' })
  await Promise.resolve()
  expect(openAgentsSpace).not.toHaveBeenCalled()
})

const activeKey = 'forsion_tangu_active_space'
it('keeps the owner of an unstamped layout until startup finishes the handover', () => {
  const layout: LayoutBlob = {
    version: 4, dockview: { panels: { tab: { id: 'tab' } } },
    sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } },
  }
  localStorage.setItem(activeKey, 'tangu')
  localStorage.setItem(DEFAULT_SPACE_KEY, 'home')
  saveLayout(layout)
  localStorage.setItem('tangu2_named_layouts', '{')
  applyStartupLanding(localStorage.getItem(activeKey)!)
  expect(useSpaceStore.getState().activeSpaceId).toBe('home')
  expect(localStorage.getItem(activeKey)).toBe('tangu')
  localStorage.setItem('tangu2_named_layouts', '{}')
  applyStartupLanding(localStorage.getItem(activeKey)!)
  expect(loadNamedLayout('space:tangu')).toEqual(layout)
  expect(localStorage.getItem(activeKey)).toBe('home')
})

it('retries layout upgrades after a failed read without clearing the current tabs', () => {
  const flags = ['forsion_pinned_layout_v1', 'forsion_image_studio_layout_v2', 'forsion_calendar_layout_v2',
    'forsion_rightpanel_collapse_v1', 'tangu_details_layout_v1']
  for (const key of flags) localStorage.removeItem(key)
  localStorage.setItem(activeKey, 'tangu')
  const current = JSON.stringify({
    version: 4, space: 'tangu', dockview: { panels: { tab: { id: 'tab' } } },
    sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } },
  })
  localStorage.setItem('tangu2_layout_v4', current)
  localStorage.setItem('tangu2_named_layouts', '{')
  registerSpaces()
  expect(localStorage.getItem('tangu2_layout_v4')).toBe(current)
  for (const key of flags) expect(localStorage.getItem(key)).toBeNull()
  localStorage.setItem('tangu2_named_layouts', '{}')
  registerSpaces()
  for (const key of flags) expect(localStorage.getItem(key)).toBe('1')
})

it('leaves the shared upgrade pending if the single-column archive cannot be read', () => {
  localStorage.removeItem('forsion_pinned_layout_v1')
  localStorage.setItem('lcl_sc_named_layouts_v1', '{')
  registerSpaces()
  expect(localStorage.getItem('forsion_pinned_layout_v1')).toBeNull()
  localStorage.setItem('lcl_sc_named_layouts_v1', '{}')
  registerSpaces()
  expect(localStorage.getItem('forsion_pinned_layout_v1')).toBe('1')
})

it('does not mark a recipe as upgraded when its saved layout cannot be removed', async () => {
  const type = 'work-view'
  registerView({ type, displayName: 'Work', factory: () => null })
  const json = JSON.stringify({ id: 'work', name: 'Work', version: '2', layout: { main: [{ type }], left: [], right: [] } })
  vi.stubGlobal('tangu', { spacesList: async () => [{ slug: 'work', json }], appVersion: async () => '9.9.9' })
  const versions = JSON.stringify({ work: '1', notes: '3' })
  localStorage.setItem('forsion_space_recipe_ver', versions)
  localStorage.setItem('tangu2_named_layouts', '{')
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'work')).toBe(true)
  expect(localStorage.getItem('forsion_space_recipe_ver')).toBe(versions)
  expect(localStorage.getItem('tangu2_named_layouts')).toBe('{')
})

it('keeps the recipe version when the current layout of a late Space cannot be cleared', async () => {
  const type = 'notes-view'
  registerView({ type, displayName: 'Notes', factory: () => null })
  const json = JSON.stringify({ id: 'notes', name: 'Notes', version: '2', layout: { main: [{ type }], left: [], right: [] } })
  vi.stubGlobal('tangu', { spacesList: async () => [{ slug: 'notes', json }], appVersion: async () => '9.9.9' })
  const versions = JSON.stringify({ notes: '1', work: '3' })
  localStorage.setItem('forsion_space_recipe_ver', versions)
  const current = JSON.stringify({
    version: 4, space: 'notes', dockview: { panels: { tab: { id: 'tab' } } },
    sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } },
  })
  localStorage.setItem('tangu2_layout_v4', current)
  const store = localStorage
  const removeItem = vi.fn((key: string) => { if (key !== 'tangu2_layout_v4') store.removeItem(key) })
  vi.stubGlobal('localStorage', {
    getItem: store.getItem.bind(store), setItem: store.setItem.bind(store), removeItem,
  })
  await loadUserSpaces()
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'notes')).toBe(true)
  expect(removeItem).toHaveBeenCalledWith('tangu2_layout_v4')
  expect(localStorage.getItem('tangu2_layout_v4')).toBe(current)
  expect(localStorage.getItem('forsion_space_recipe_ver')).toBe(versions)
})

it('archives the latest desktop tabs when startup changes from Agents to Home', async () => {
  const layout = (tabs: string[]): LayoutBlob => ({
    version: 4, space: 'tangu', dockview: { tabs },
    sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } },
  })
  localStorage.setItem(activeKey, 'agents')
  localStorage.setItem(DEFAULT_SPACE_KEY, 'agents')
  localStorage.setItem(HOME_SLOT_KEY, 'agents')
  saveNamedLayout('space:tangu', layout(['A']))
  ready()
  applyStartupLanding('agents')
  await Promise.resolve()
  expect(openAgentsSpace).toHaveBeenCalledOnce()
  expect(startupSpacePref()).toBe('agents')
  expect(localStorage.getItem(HOME_SLOT_KEY)).toBe('agents')
  const latest = layout(['A', 'B'])
  saveLayout(latest)
  localStorage.setItem(DEFAULT_SPACE_KEY, 'home')
  applyStartupLanding(localStorage.getItem(activeKey)!)
  expect(loadNamedLayout('space:tangu')).toEqual(latest)
})

it.each(['zh', 'en'] as const)('shows the saved Agents startup option only until explicit selection (%s)', async (locale) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal(locale)
  localStorage.setItem(DEFAULT_SPACE_KEY, 'agents')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(SpacesTab, { phone: true })))
    const select = host.querySelector('select')!
    expect(select.value).toBe('agents')
    expect(select.selectedOptions[0].textContent).toBe('Agents')
    expect(startupSpacePref()).toBe('agents')
    await act(async () => {
      select.value = 'tangu'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(startupSpacePref()).toBe('tangu')
    expect(select.querySelector('option[value="agents"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    setLocaleGlobal('zh')
  }
})

it('carries the old home slot intent through Cmd and Ctrl clicks', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  installTanguSlice(TANGU_SLICE)
  const openSpace = vi.fn()
  setDetachApi({ detach: vi.fn(), openSpace })
  setHomeSlotSpace('agents')
  const slot = useRibbonStore.getState().items.find(i => i.id === 'space:tangu')!
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(slot.component!, { expanded: false })))
    const click = (key: string) => host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, [key]: true }))
    click('metaKey')
    click('ctrlKey')
    setHomeSlotSpace('tangu')
    click('metaKey')
    expect(openSpace.mock.calls).toEqual([['agents'], ['agents'], ['tangu']])
    expect(openAgentsSpace).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})

it.each(['space.open', 'space.openInNewWindow'])('resolves the old home slot in %s from another Space', async action => {
  installSpaceObject()
  const openSpace = vi.fn()
  setDetachApi({ detach: vi.fn(), openSpace })
  setHomeSlotSpace('agents')
  useSpaceStore.setState({ activeSpaceId: 'home' })
  const caps = { openWindow: true, desktopShortcut: true, pinHome: false, revealFile: false, singleColumn: false }
  const [result] = await executeAction(action, [spaceRef('tangu')], { place: { kind: 'home-slot' }, caps })
  expect(result.ok).toBe(true)
  if (action === 'space.open') expect(openAgentsSpace).toHaveBeenCalledOnce()
  else expect(openSpace).toHaveBeenCalledWith('agents')
  expect(localStorage.getItem(HOME_SLOT_KEY)).toBe('agents')
})

it('routes legacy studios through Creations and restores standalone access on toggle', () => {
  vi.stubGlobal('tangu', { productsList: vi.fn(), codePreviewServe: vi.fn() })
  useSpaceStore.setState({ spaces: [] })
  registerSpaces()
  const studios = () => useSpaceStore.getState().spaces.map(s => s.id).filter(id => ['coding', 'image-studio'].includes(id))
  expect(studios()).toEqual([])
  for (const page of ['coding', 'image-studio']) expect(resolveSpaceLanding(page)).toEqual({ id: 'tangu', page })
  useBuiltins.getState().toggle('artificial', false)
  expect(studios()).toEqual(['coding', 'image-studio'])
  useBuiltins.getState().toggle('artificial', true)
  expect(studios()).toEqual([])
  localStorage.setItem('builtin.image-studio.enabled', '0')
  expect(resolveSpaceLanding('image-studio').page).toBeNull()
})

it('opens the requested Unit Space before narrow layout restore without changing startup preferences', () => {
  localStorage.setItem(DEFAULT_SPACE_KEY, LAST_EXIT_SPACE)
  vi.stubGlobal('tangu', { unitPage: true, unitLaunchSpace: 'amadeus' })
  const { spaces } = useSpaceStore.getState()
  if (!spaces.some(s => s.id === 'amadeus')) {
    expect(resolveStartupLanding('tangu', true).waitingFor).toBe('amadeus')
    useSpaceStore.setState({ spaces: [...spaces, { ...spaces[0], id: 'amadeus' }] })
  }
  expect(applyStartupLanding('tangu', true)).toMatchObject({ id: 'amadeus', waitingFor: null })
  expect(useSpaceStore.getState().activeSpaceId).toBe('amadeus')
  expect(startupSpacePref()).toBe(LAST_EXIT_SPACE)
  vi.stubGlobal('tangu', { unitPage: true })
  expect(resolveStartupLanding('tangu', true).id).toBe('tangu')
})

it('keeps the current narrow layout owner until a delayed plugin registers', () => {
  vi.stubGlobal('tangu', { unitPage: true, unitLaunchSpace: 'waiting-plugin' })
  const { spaces } = useSpaceStore.getState()
  useSpaceStore.setState({ activeSpaceId: 'current', spaces: [...spaces, { ...spaces[0], id: 'current' }] })
  localStorage.setItem('forsion_tangu_active_space', 'current')
  expect(applyStartupLanding('current', true).waitingFor).toBe('waiting-plugin')
  expect(useSpaceStore.getState().activeSpaceId).toBe('current')
  expect(localStorage.getItem('forsion_tangu_active_space')).toBe('current')
})

it('retires legacy shortcuts while retaining the destination page and user preferences', () => {
  expect(useSpaceStore.getState().spaces.some(s => s.id === 'public')).toBe(false)
  expect(resolveSpaceLanding('public')).toEqual({ id: 'amadeus', page: 'public' })
  expect(resolveSpaceLanding('forsion-todo')).toEqual({ id: 'calendar', page: 'forsion-todo' })
  localStorage.setItem(DEFAULT_SPACE_KEY, 'forsion-guide')
  expect(resolveStartupLanding('forsion-guide').waitingFor).toBe('forsion-guide')
  expect(resolveStartupTarget('forsion-guide')).not.toBe('forsion-guide')
  expect(localStorage.getItem(DEFAULT_SPACE_KEY)).toBe('forsion-guide')
  useSpaceStore.setState(s => ({ spaces: [...s.spaces, { ...s.spaces[0], id: 'forsion-guide' }] }))
  expect(resolveStartupTarget('home')).toBe('forsion-guide')
  localStorage.setItem('builtin.calendar.enabled', '0')
  expect(resolveSpaceLanding('forsion-todo').page).toBeNull()
})

it('keeps the address of a legacy Calendar recipe without the integrated rail', () => {
  pluginSpaceOwner.set('forsion-todo', 'forsion-calendar')
  try {
    expect(resolveSpaceLanding('forsion-todo')).toEqual({ id: 'forsion-todo', page: null })
  } finally { pluginSpaceOwner.delete('forsion-todo') }
})

it('keeps Muse available as a dashboard without restoring its standalone Space by default', async () => {
  const { standaloneMuse, MUSE_SPACE_KEY } = await import('./builtins/musePreference')
  vi.stubGlobal('tangu', { backendStatus: vi.fn() })
  localStorage.setItem('builtin.muse.enabled', '1')
  localStorage.setItem(DEFAULT_SPACE_KEY, LAST_EXIT_SPACE)
  expect(standaloneMuse()).toBe(false)
  registerSpaces()
  expect(useSpaceStore.getState().spaces.some(s=>s.id==='muse')).toBe(false)
  expect(resolveStartupLanding('muse').id).toBe('home')
  localStorage.setItem(DEFAULT_SPACE_KEY, 'muse')
  expect(standaloneMuse()).toBe(true)
  localStorage.setItem(MUSE_SPACE_KEY, '0')
  expect(standaloneMuse()).toBe(false)
  localStorage.setItem(MUSE_SPACE_KEY, '1')
  expect(standaloneMuse()).toBe(true)
})

it.each(['tangu', 'amadeus'])('puts Home first and keeps %s as a selectable Unit target', async (target) => {
  const { PRODUCT } = await import('./product')
  const original = PRODUCT.publicWebHome
  const originalSpace = PRODUCT.defaultSpace
  try {
    PRODUCT.publicWebHome = true
    PRODUCT.defaultSpace = target
    vi.stubGlobal('amadeus', {})
    vi.stubGlobal('tangu', { unitPage: true })
    registerSpaces()
    expect(useRibbonStore.getState().items.filter(i => i.side === 'home').map(i => i.id)).toEqual(['space:home'])
    expect(resolveStartupTarget(target)).toBe('home')
    expect(applyStartupLanding(target, true).id).toBe('home')
    expect(useSpaceStore.getState().activeSpaceId).toBe('home')
    expect(localStorage.getItem(HOME_SLOT_KEY)).toBeNull()
    localStorage.setItem(HOME_SLOT_KEY, target)
    expect(resolveStartupTarget('home')).toBe(target)
    localStorage.setItem(DEFAULT_SPACE_KEY, 'home')
    expect(resolveStartupTarget(target)).toBe('home')
    vi.stubGlobal('tangu', { unitPage: true, unitLaunchSpace: target })
    expect(resolveStartupTarget('home')).toBe(target)
    expect(startupSpacePref()).toBe('home')
  } finally {
    PRODUCT.defaultSpace = originalSpace
    PRODUCT.publicWebHome = original
  }
})

it.each([false, true])('waits for the narrow public Web plugin unless navigation took over (%s)', async (navigate) => {
  const { PRODUCT } = await import('./product')
  const original = PRODUCT.publicWebHome
  const target = 'late-plugin'
  const store = useSpaceStore.getState()
  const change = vi.fn()
  try {
    PRODUCT.publicWebHome = true
    useSpaceStore.setState({ setActiveSpace: change })
    localStorage.setItem(DEFAULT_SPACE_KEY, target)
    expect(applyStartupLanding('tangu', true).waitingFor).toBe(target)
    expect(change).not.toHaveBeenCalled()
    useSpaceStore.setState({ spaces: [...store.spaces, { ...store.spaces[0], id: target }] })
    if (navigate) {
      useSpaceStore.setState({ activeSpaceId: 'home' })
      useSpaceStore.setState({ activeSpaceId: 'tangu' })
    }
    await Promise.resolve()
    if (navigate) expect(change).not.toHaveBeenCalled()
    else expect(change).toHaveBeenCalledWith(target)
  } finally {
    useSpaceStore.setState({ setActiveSpace: store.setActiveSpace })
    PRODUCT.publicWebHome = original
  }
})
