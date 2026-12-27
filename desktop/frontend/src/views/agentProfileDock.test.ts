// @vitest-environment happy-dom
import { createRequire } from 'node:module'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDockview, type DockviewApi } from 'dockview-core'
import { registerView, unregisterView, useSpaceStore } from '@lcl/engine'
import { attachLayoutCoordinator, useWorkspace } from '@lcl/engine/dockviewStore'
import { backToChats, openAgentsSpace, trackChatActivations } from './agentProfileNav'

vi.mock('../sessionNav', () => ({ openNewChatTab: vi.fn() }))
const separateProfileGroups = createRequire(import.meta.url)('../../../scripts/lib/agent-profile-groups.cjs')
const ws = useWorkspace.getState
const types = ['chat', 'workspace', 'agent-profile']
let stopTracking: () => void
let api: DockviewApi
let layout: ReturnType<typeof attachLayoutCoordinator>

beforeEach(() => {
  const viewport = document.createElement('div'), canvas = document.createElement('div')
  viewport.append(canvas)
  document.body.append(viewport)
  Object.defineProperty(viewport, 'clientWidth', { value: 1500 })
  Object.defineProperty(viewport, 'clientHeight', { value: 800 })
  api = createDockview(canvas, {
    defaultRenderer: 'always', disableAutoResizing: true,
    createComponent: ({ name }) => {
      const element = document.createElement('div')
      if (name === 'workspace') element.className = 'agents-roster'
      return { element, init({ params }) {
        if (params.__type === 'agent-profile') element.dataset.agentsSpace = ''
      } }
    },
  })
  api.layout(1500, 800)
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  stopTracking = trackChatActivations()
  ws().setApi(api)
  api.onDidActivePanelChange(({ panel }) => { ws().setFocusedLeaf(panel); ws().refreshTabs() })
  for (const type of types) registerView({ type, displayName: type, singleton: type !== 'workspace', factory: () => null })
  ws().openView('chat', { reuseKey: 'primary' }, 'main')
  ws().openView('workspace', { mode: 'orbits' }, 'left')
  layout = attachLayoutCoordinator(api, viewport, canvas)
  layout.initialize()
})
afterEach(() => {
  stopTracking()
  layout?.dispose()
  api?.dispose()
  types.forEach(unregisterView)
  useWorkspace.setState({ api: null, mainTabs: [], focusedChatLeafId: null })
  document.body.replaceChildren()
})

it('keeps the roster and reopened profile in distinct native groups', () => {
  openAgentsSpace()
  const id = ws().mainTabs.find(t => t.type === 'agent-profile')!.id
  backToChats(false)
  ws().activateLeaf(id)
  ws().closeLeaf(id)
  expect(api.getPanel(id)).toBeUndefined()
  openAgentsSpace()
  layout.refresh(false)
  const group = (type: string) => api.panels.find(p => p.params?.__type === type)!.group.id
  expect(group('agent-profile')).toBe(group('chat'))
  expect(group('agent-profile')).not.toBe(group('workspace'))
  const roster = document.querySelector<HTMLElement>('.agents-roster')!
  const page = document.querySelector<HTMLElement>('[data-agents-space]')!
  expect(roster.closest('.dv-groupview')).toBeNull()
  expect(page.closest('.dv-groupview')).toBeNull()
  expect(roster.closest<HTMLElement>('.dv-render-overlay')!.dataset.lclGroup).toBe(group('workspace'))
  expect(page.closest<HTMLElement>('.dv-render-overlay')!.dataset.lclGroup).toBe(group('agent-profile'))
  expect(separateProfileGroups(roster)).toBe(true)
  page.closest<HTMLElement>('.dv-render-overlay')!.dataset.lclGroup = group('workspace')
  expect(separateProfileGroups(roster)).toBe(false)
})

it('returns to C after closing the more recently activated B behind Agents', () => {
  const b = ws().openView('chat', { sessionId: 'B', followActive: false }, 'main', { newTab: true })!
  const c = ws().openView('chat', { sessionId: 'C', followActive: false }, 'main', { newTab: true })!
  expect(ws().mainTabs).toHaveLength(3)
  ws().activateLeaf(c.id)
  ws().activateLeaf(b.id)
  openAgentsSpace()
  ws().closeLeaf(b.id)
  expect(api.activePanel?.params?.__type).toBe('agent-profile')
  backToChats(false)
  expect(api.activePanel?.id).toBe(c.id)
})
