// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerView, useRibbonStore, useSpaceStore, useWorkspace } from '@lcl/engine'
import { HOME_SLOT_KEY, homeSlotSpaceId, setHomeSlotSpace, syncHomeSlot } from './homeSlot'
import {
  awaitedStartupSpace, DEFAULT_SPACE_KEY, HOME_SLOT_SPACE, LAST_EXIT_SPACE, openStartupAgents, registerSpaces,
  resolveStartupLanding, resolveStartupTarget, startupSpacePref,
} from './spaces'
import { openAgentsSpace } from './views/agentProfileNav'
import { loadUserSpaces, settleAsyncStartupSpace } from './userSpaces'
import { installTanguSlice } from './stores/appStore'
import { TANGU_SLICE } from './tangu/store/tanguSlice'

vi.mock('./views/agentProfileNav', () => ({ openAgentsSpace: vi.fn() }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  useWorkspace.setState({ mainTabs: [] })
  useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [] })
  registerSpaces()
})
afterEach(() => { vi.unstubAllGlobals() })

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
  expect(resolveStartupLanding(last)).toEqual({ id: 'tangu', agents: true, waitingFor: null })
  expect(startupSpacePref()).toBe(pref)
  expect(localStorage.getItem(HOME_SLOT_KEY)).toBe(home)
  expect(localStorage.getItem('forsion_tangu_active_space')).toBe(last)
})

it('honors system restore before startup preferences', () => {
  vi.stubGlobal('__forsionRestored', true)
  localStorage.setItem(DEFAULT_SPACE_KEY, 'late-plugin')
  expect(resolveStartupTarget('agents')).toBe('tangu')
  expect(resolveStartupLanding('agents').agents).toBe(true)
  expect(awaitedStartupSpace()).toBeNull()
  localStorage.setItem(DEFAULT_SPACE_KEY, 'agents')
  expect(resolveStartupLanding('tangu').agents).toBe(false)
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
  expect(resolveStartupLanding('agents').agents).toBe(false)
  localStorage.setItem(DEFAULT_SPACE_KEY, 'tangu')
  expect(resolveStartupLanding('agents')).toEqual({ id: 'tangu', agents: false, waitingFor: null })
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
  openStartupAgents()
  expect(openAgentsSpace).not.toHaveBeenCalled()
  ready()
  ready()
  await Promise.resolve()
  expect(openAgentsSpace).toHaveBeenCalledOnce()
})

it('does not pull a user back if they already switched away', async () => {
  openStartupAgents()
  ready()
  useSpaceStore.setState({ activeSpaceId: 'home' })
  await Promise.resolve()
  expect(openAgentsSpace).not.toHaveBeenCalled()
})
