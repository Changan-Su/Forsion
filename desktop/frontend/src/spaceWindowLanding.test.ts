// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

const open = vi.hoisted(() => vi.fn())
vi.mock('./views/agentProfileNav', () => ({ openAgentsSpace: open, FLOAT_ONLY_VIEWS: new Set() }))
afterEach(() => {
  vi.doUnmock('@lcl/engine/workspaceStore')
  vi.unstubAllGlobals()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  open.mockClear()
})

const versions = 'forsion_space_recipe_ver'
const layout = (space: string) => ({
  version: 4 as const, space, dockview: { panels: { tab: { id: 'tab', title: 'note', params: { __type: 'note', __loc: 'main', id: 'saved' } } } },
  sidebars: { left: { visible: false, stash: [] }, right: { visible: false, stash: [] } },
})

async function recipeWindow(query: string) {
  vi.resetModules()
  window.history.replaceState(null, '', '/' + query)
  const recipes = ['work', 'notes'].map(id => ({
    slug: id, plugin: 'tools',
    json: JSON.stringify({ id, name: id, version: '2', layout: { main: [{ type: id + '-view' }], left: [], right: [] } }),
  }))
  vi.stubGlobal('tangu', { spacesList: async () => recipes, appVersion: async () => '9.9.9' })
  localStorage.setItem(versions, JSON.stringify({ work: '1', notes: '1' }))
  localStorage.setItem('forsion_pinned_layout_v1', '1')
  const engine = await import('@lcl/engine')
  const storage = await import('@lcl/engine/layoutPersist')
  const { tryRestoreLayout } = await import('@lcl/engine/dockviewStore')
  const spaces = await import('./spaces')
  const user = await import('./userSpaces')
  for (const type of ['note', 'work-view', 'notes-view']) engine.registerView({ type, displayName: type, factory: () => null })
  spaces.registerSpaces()
  const ws = engine.useWorkspace.getState()
  function mount() {
    type Tab = { id: string; title: string; params: Record<string, unknown> }
    const panels: Tab[] = []
    const api = {
      panels, groups: [], getPanel: (id: string) => panels.find(p => p.id === id),
      clear() { panels.length = 0 },
      fromJSON(data: { panels: Record<string, Tab> }) { panels.push(...Object.values(data.panels)) },
      toJSON: () => ({ panels: Object.fromEntries(panels.map(p => [p.id, p])) }),
      addPanel(tab: Tab) { panels.push(tab); return tab },
    } as unknown as DockviewApi
    ws.setApi(api)
    if (!tryRestoreLayout(api)) { api.clear(); engine.getActiveSpace()?.build() }
    return panels
  }
  return { engine, storage, spaces, user, ws, mount }
}

const upgradeKey = 'forsion_pinned_layout_v1'
const desktopKey = 'tangu2_named_layouts'
const singleKey = 'lcl_sc_named_layouts_v1'
const singleCurrent = 'lcl_sc_layout_v1'
function seedUpgrade() {
  localStorage.removeItem(upgradeKey)
  const desktop = layout('work')
  const single = { v: 1, space: 'work', main: [{ id: 'tab', type: 'note', params: {} }], left: [], right: [] }
  localStorage.setItem('tangu2_layout_v4', JSON.stringify(desktop))
  localStorage.setItem(desktopKey, JSON.stringify({ 'space:work': desktop }))
  localStorage.setItem(singleKey, JSON.stringify({ 'space:work': single }))
  localStorage.setItem(singleCurrent, JSON.stringify(single))
}

it('preserves newly saved single-column tabs when the desktop upgrade fails and the app restarts', async () => {
  vi.resetModules()
  const { registerSpaces } = await import('./spaces')
  const { registerView } = await import('@lcl/engine/viewRegistry')
  const { restoreSingleColumnLayout, useWorkspace: useSingle } = await import('@lcl/engine/singleColumnStore')
  registerSpaces()
  seedUpgrade()
  const store = localStorage
  const oldTable = store.getItem(desktopKey)
  const setItem = vi.fn((key: string, value: string) => {
    if (key === desktopKey) throw Error('unavailable')
    store.setItem(key, value)
  })
  vi.stubGlobal('localStorage', { getItem: store.getItem.bind(store), removeItem: store.removeItem.bind(store), setItem })
  registerSpaces()
  vi.unstubAllGlobals()
  expect(setItem).toHaveBeenCalledWith(desktopKey, '{}')
  expect(localStorage.getItem(desktopKey)).toBe(oldTable)
  expect(localStorage.getItem(singleKey)).toBe('{}')
  expect(localStorage.getItem(singleCurrent)).toBeNull()
  registerView({ type: 'note', displayName: 'Notes', factory: () => null })
  const ws = useSingle.getState()
  vi.useFakeTimers()
  try {
    ws.setSideProfile('work', {})
    restoreSingleColumnLayout()
    ws.openView('note', { id: 'new' })
    await vi.advanceTimersByTimeAsync(300)
  } finally {
    vi.useRealTimers()
  }
  expect(ws.saveNamed('space:work')).toBe(true)
  const current = localStorage.getItem(singleCurrent)
  const saved = localStorage.getItem(singleKey)
  expect(JSON.parse(current!).main[0].params.id).toBe('new')
  vi.resetModules()
  const restarted = await import('./spaces')
  restarted.registerSpaces()
  expect(localStorage.getItem(singleCurrent)).toBe(current)
  expect(localStorage.getItem(singleKey)).toBe(saved)
}, 30000)

it.each([desktopKey, singleKey, 'tangu2_layout_v4', singleCurrent, upgradeKey])('leaves both layouts intact when the upgrade cannot start (%s)', async key => {
  const { registerSpaces } = await import('./spaces')
  registerSpaces()
  seedUpgrade()
  const store = localStorage
  const snapshot = () => [desktopKey, singleKey, 'tangu2_layout_v4', singleCurrent, upgradeKey].map(k => store.getItem(k))
  const before = snapshot()
  vi.stubGlobal('localStorage', {
    getItem(k: string) {
      if (k === key && key !== upgradeKey) throw Error('unavailable')
      return store.getItem(k)
    },
    setItem(k: string, value: string) { if (k !== key) store.setItem(k, value) },
    removeItem: store.removeItem.bind(store),
  })
  registerSpaces()
  expect(snapshot()).toEqual(before)
}, 30000)

it.each([false, true])('limits recipe upgrades to the Space owned by a detached window (dedicated=%s)', async dedicated => {
  const { storage, user, mount, ws } = await recipeWindow('?window=detached&id=D' + (dedicated ? '&space=work' : ''))
  const current = JSON.stringify(layout('work'))
  const named = JSON.stringify({ 'space:work': layout('work'), 'space:notes': layout('notes') })
  localStorage.setItem('tangu2_layout_detached_D', current)
  localStorage.setItem(storage.NAMED_LAYOUTS_KEY, named)
  ws.setSideProfile('work', {})
  await user.loadUserSpaces()
  expect(JSON.parse(localStorage.getItem(versions)!)).toEqual({ work: dedicated ? '2' : '1', notes: '1' })
  expect(storage.loadNamedLayout('space:notes')).toEqual(layout('notes'))
  if (dedicated) {
    expect(storage.loadNamedLayout('space:work')).toBeNull()
    expect(storage.readLayout()).toBeNull()
  } else {
    expect(localStorage.getItem(storage.LAYOUT_KEY)).toBe(current)
    expect(localStorage.getItem(storage.NAMED_LAYOUTS_KEY)).toBe(named)
    expect(mount()).toMatchObject([{ params: { __type: 'note', id: 'saved' } }])
  }
}, 30000)

it.each([false, true])('hands off the fallback layout before mounting an upgraded startup Space (archive denied=%s)', async denied => {
  const { engine, storage, spaces, user, ws, mount } = await recipeWindow('')
  localStorage.setItem(spaces.DEFAULT_SPACE_KEY, 'work')
  localStorage.setItem('forsion_tangu_active_space', 'tangu')
  expect(spaces.applyStartupLanding('tangu').waitingFor).toBe('work')
  user.parkOnStartupFallback()
  ws.setSideProfile('tangu', {})
  const original = layout('tangu')
  storage.saveLayout(original)
  storage.saveNamedLayout('space:work', layout('work'))
  await user.loadUserSpaces()
  expect(storage.loadNamedLayout('space:work')).toBeNull()
  expect(ws.api).toBeNull()
  const store = localStorage
  if (denied) vi.stubGlobal('localStorage', {
    getItem: store.getItem.bind(store), removeItem: store.removeItem.bind(store),
    setItem(key: string, value: string) { if (key !== storage.NAMED_LAYOUTS_KEY) store.setItem(key, value) },
  })
  user.settleAsyncStartupSpace()
  expect(engine.getActiveSpace()?.id).toBe('work')
  const panels = mount()
  expect(panels.map(p => p.params.__type)).toEqual(['work-view'])
  ws.openView('note', { id: 'new' }, 'main', { newTab: true })
  ws.saveCurrent()
  expect(ws.layoutTemporary()).toBe(denied)
  if (denied) {
    expect(store.getItem(storage.LAYOUT_KEY)).toBe(JSON.stringify(original))
    expect(store.getItem('forsion_tangu_active_space')).toBe('tangu')
    expect(storage.loadNamedLayout('space:work')).toBeNull()
  } else {
    expect(storage.loadNamedLayout('space:tangu')).toEqual(original)
    expect(storage.readLayout()).toMatchObject({ space: 'work', dockview: { panels: { 'note#1': { params: { id: 'new' } } } } })
    expect(store.getItem('forsion_tangu_active_space')).toBe('work')
  }
}, 30000)

it.each([false, true])('opens a restored Agents window with its own layout (delegated=%s)', async delegated => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', delegated ? { unitPage: true, delegatedAdmin: {} } : {})
  window.history.replaceState(null, '', '/?window=detached&id=sp_agents&space=agents')
  localStorage.setItem('forsion_tangu_active_space', 'home')
  const legacyKey = 'tangu2_layout_detached_sp_agents'
  const original = JSON.stringify({
    version: 4, space: 'agents', dockview: { panels: {} },
    sidebars: { left: { visible: true, stash: [] }, right: { visible: false, stash: [] } },
  })
  localStorage.setItem(legacyKey, original)
  await import('./spaceWindowLanding')
  const { getActiveSpace, useWorkspace, seedSpaceWindowLayout, WINDOW_SPACE_ID } = await import('@lcl/engine')
  const { registerSpaces } = await import('./spaces')
  const { useWindowSpace } = await import('./useWindowSpace')
  const { LAYOUT_KEY } = await import('@lcl/engine/layoutPersist')
  const { singleColumnKey } = await import('@lcl/engine/singleColumnKey')
  registerSpaces()
  seedSpaceWindowLayout()
  const host = document.createElement('div')
  const root = createRoot(host)
  const Window = () => React.createElement('span', null, useWindowSpace())
  try {
    await act(async () => root.render(React.createElement(Window)))
    expect(host.textContent).toBe('ready')
    expect(WINDOW_SPACE_ID).toBe(delegated ? 'agents' : 'tangu')
    expect(getActiveSpace()?.id).toBe(WINDOW_SPACE_ID)
    expect(LAYOUT_KEY === legacyKey).toBe(delegated)
    expect(singleColumnKey('layout') === 'layout_space_agents').toBe(delegated)
    expect(open).not.toHaveBeenCalled()
    useWorkspace.setState({ mainTabs: [{ id: 'c', type: 'chat', title: 'Chat', active: true, front: true, closable: true, followActive: true, sig: '' }] })
    await Promise.resolve()
    expect(open).toHaveBeenCalledTimes(delegated ? 0 : 1)
    expect(localStorage.getItem('forsion_tangu_active_space')).toBe('home')
    expect(localStorage.getItem(legacyKey)).toBe(original)
  } finally {
    await act(async () => root.unmount())
  }
}, 30000)

// The app swaps the workspace store. Narrow web only adopts the single-column
// layout on a legacy last exit and ignores the fixed startup preference.
it.each([false, true])('archives the latest single-column tabs after Agents (narrowWeb=%s)', async narrowWeb => {
  vi.resetModules()
  vi.doMock('@lcl/engine/workspaceStore', async () => import('@lcl/engine/singleColumnStore'))
  const active = 'forsion_tangu_active_space'
  const named = 'lcl_sc_named_layouts_v1'
  const layout = (ids: string[]) => ({
    v: 1, space: 'tangu', main: ids.map(id => ({ id, type: 'chat', params: {} })), left: [], right: [],
  })
  localStorage.setItem(active, 'agents')
  const { applyStartupLanding, DEFAULT_SPACE_KEY, HOME_SLOT_SPACE, registerSpaces } = await import('./spaces')
  const { useWorkspace } = await import('@lcl/engine')
  registerSpaces()
  localStorage.setItem(named, JSON.stringify({ 'space:tangu': layout(['A']) }))
  localStorage.setItem('forsion_home_slot_space', 'agents')
  const pref = narrowWeb ? 'home' : HOME_SLOT_SPACE
  localStorage.setItem(DEFAULT_SPACE_KEY, pref)
  applyStartupLanding('agents', narrowWeb)
  useWorkspace.setState({ mainTabs: [{ id: 'c', type: 'chat', title: 'Chat', active: true, front: true, closable: true, followActive: true, sig: '' }] })
  await Promise.resolve()
  expect(open).toHaveBeenCalledOnce()
  expect(localStorage.getItem(DEFAULT_SPACE_KEY)).toBe(pref)
  expect(localStorage.getItem('forsion_home_slot_space')).toBe('agents')
  const latest = layout(['A', 'B'])
  localStorage.setItem('lcl_sc_layout_v1', JSON.stringify(latest))
  localStorage.setItem(DEFAULT_SPACE_KEY, 'home')
  applyStartupLanding(localStorage.getItem(active)!)
  expect(JSON.parse(localStorage.getItem(named)!)['space:tangu']).toEqual(latest)
}, 30000)
