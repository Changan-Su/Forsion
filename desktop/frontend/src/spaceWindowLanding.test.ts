// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const open = vi.hoisted(() => vi.fn())
vi.mock('./views/agentProfileNav', () => ({ openAgentsSpace: open }))
afterEach(() => {
  vi.doUnmock('@lcl/engine/workspaceStore')
  vi.unstubAllGlobals()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  open.mockClear()
})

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
