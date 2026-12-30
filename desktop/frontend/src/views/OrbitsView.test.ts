// @vitest-environment happy-dom
import React, { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  dispatchNativeChromeAction, getView, installNativeChromeHost, installPageSlideHost, nativeChromeState,
  pageSlideBack, registerView, useSpaceStore,
} from '@lcl/engine'
import { useWorkspace } from '@lcl/engine/singleColumnStore'
import { SingleColumnHost } from '@lcl/engine/SingleColumnHost'
import { registerTanguViews } from '../features/tangu'
import { setLocaleGlobal, translate } from '../i18n'
import { installTanguSlice, useApp } from '../stores/appStore'
import { TANGU_SLICE } from '../tangu/store/tanguSlice'
import { backToChats, openAgentsSpace, trackChatActivations } from './agentProfileNav'
import { WorkspaceView } from './WorkspaceView'
import { showDetails } from '../stores/detailsSubject'
import { registerOperationsViews } from '../features/operations'
import { installArtificialViews } from '../builtins/artificial'
import { useBuiltins } from '../builtins'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { AUTOMATION_WORKSPACE_MODE } from './workspaceMode'

vi.mock('@lcl/engine/workspaceStore', async () => import('@lcl/engine/singleColumnStore'))
vi.mock('./AgentStandIns', () => ({ useStandInsByBody: () => new Map(), StandInRosterRows: () => null }))
vi.mock('../stores/detailsSubject', async (original) => ({ ...await original<object>(), showDetails: vi.fn() }))

const ws = useWorkspace.getState
let host: HTMLDivElement
let root: Root
let detach: (() => void) | undefined
const find = (selector: string) => host.querySelector<HTMLElement>(selector)
const click = async (selector: string) => {
  const button = find(selector)
  expect(button, selector).toBeTruthy()
  await act(async () => button!.click())
}
const entry = '[data-act="agents"]'
const back = '[data-act="agents-back"]'
const profile = () => ws().mainLeaves.find((leaf) => leaf.type === 'agent-profile')!

beforeAll(() => {
  registerView({ type: 'workspace', displayName: 'Workspace', factory: (props) => React.createElement(WorkspaceView, props) })
  installTanguSlice(TANGU_SLICE)
  registerTanguViews()
  // Keep the actual navigation contracts. The main editors would also mount the backend and streaming UI.
  registerOperationsViews()
  installArtificialViews()
  for (const type of ['chat', 'agent-profile', 'automation-detail', 'artificial']) registerView({ ...getView(type)!, factory: () => null })
  // The real rule list polls the backend; the drill tests install a fake one with the same id.
  usePluginStore.setState((s) => ({ listSources: s.listSources.filter((o) => o.pluginId !== 'automation') }))
})
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
  localStorage.clear()
  useSpaceStore.setState({ activeSpaceId: 'tangu', spaces: [{ id: 'tangu', name: 'Tangu', autoWorkspaceMode: 'orbits', build() {}, sidebarDefaults: { left: [], right: [] } }] })
  useWorkspace.setState({ mainLeaves: [], leftLeaves: [], rightLeaves: [], activeMainId: null, leftVisible: true, rightVisible: false })
  useApp.setState({
    sessions: [], archivedSessions: [], teams: [], engines: [], sessionMode: 'work', tr: translate,
    agentDefs: ['Writer', 'Retired', 'Editor', 'Planner'].map((name) => ({ name, slug: name.toLowerCase(), disabled: name === 'Retired', createdBy: 'user' })) as ReturnType<typeof useApp.getState>['agentDefs'],
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete document.documentElement.dataset.nativeWide
  detach?.()
  detach = undefined
  setLocaleGlobal('zh')
  vi.unstubAllGlobals()
  usePluginStore.setState((s) => ({ listSources: s.listSources.filter((o) => o.pluginId !== 'automation') }))
})

async function renderSidebar(phone = false, mode = 'orbits') {
  if (phone) {
    vi.stubGlobal('React', React) // LCL lives outside the desktop JSX compiler configuration.
    document.documentElement.dataset.nativeWide = '0'
    detach = installNativeChromeHost({ spaces: true, render() {} })
  }
  ws().openView('chat', { reuseKey: 'primary' }, 'main')
  const leaf = ws().openView('workspace', { mode }, 'left')!
  ws().initializeSidebar('left', true)
  await act(async () => root.render(phone
    ? React.createElement(SingleColumnHost)
    : React.createElement(WorkspaceView, { leaf, params: leaf.params })))
}

it('lets a phone send paint before refreshing the hidden list and shows the latest chat immediately on return', async () => {
  const sessions = (title: string): ReturnType<typeof useApp.getState>['sessions'] => [{
    id: 'phone-chat', title, created_at: '2026-01-01', updated_at: '2026-01-01', projectless: true,
    model_id: null, archived: false, emoji: null, agent_config: null,
  }]
  const title = () => find('.t2o-projects')?.textContent
  useApp.setState({ sessions: sessions('Before sending') })
  await renderSidebar(true)
  await act(async () => useWorkspace.setState({ leftVisible: false }))
  expect(title()).toContain('Before sending')
  await act(async () => {
    flushSync(() => useApp.setState({ sessions: sessions('First reply') }))
    expect(title()).toContain('Before sending')
  })
  expect(title()).toContain('First reply')
  // The Android back preview reveals the list before navigation commits.
  let preview: string | undefined, previewCommitted: boolean | undefined
  const uninstall = installPageSlideHost({
    ready: () => true, capture: async () => true, uncover: async () => {}, settle() {},
    run: async () => {
      previewCommitted = useWorkspace.getState().leftVisible
      flushSync(() => useApp.setState({ sessions: sessions('Updated at swipe') }))
      preview = title() ?? ''
    },
  })
  try {
    await act(async () => { expect(pageSlideBack.begin(vi.fn())).toBe(true) })
    expect(previewCommitted).toBe(false)
    expect(preview).toContain('Updated at swipe')
    expect(useWorkspace.getState().leftVisible).toBe(false)
  } finally {
    uninstall()
  }
  await act(async () => {
    flushSync(() => useApp.setState({ sessions: sessions('Second reply') }))
    flushSync(() => useWorkspace.setState({ leftVisible: true }))
    expect(title()).toContain('Second reply')
    flushSync(() => useApp.setState({ sessions: sessions('Visible update') }))
    expect(title()).toContain('Visible update')
  })
  expect(title()).toContain('Visible update')
  // Only the single-column host adds leftDocked to the workspace.
  const undocked = useWorkspace.getState()
  try {
    const docked = { leftVisible: false, leftDocked: true }
    await act(async () => useWorkspace.setState(docked))
    await act(async () => {
      flushSync(() => useApp.setState({ sessions: sessions('Docked update') }))
      expect(title()).toContain('Docked update')
    })
  } finally {
    await act(async () => useWorkspace.setState(undocked, true))
  }
  const cfg = useApp.getState().cfg
  try {
    await act(async () => useWorkspace.setState({ leftVisible: false }))
    await act(async () => {
      flushSync(() => useApp.setState({ sessions: sessions('Next account'), cfg: { ...cfg, backendUrl: 'http://localhost:9876' } }))
      expect(title()).toContain('Next account')
      expect(title()).not.toContain('Visible update')
    })
  } finally {
    await act(async () => useApp.setState({ cfg }))
  }
})

it('keeps all four creation targets and the saved agent value, with one separate Agents row', async () => {
  localStorage.setItem('forsion_orbits_filter', 'agent')
  await renderSidebar()
  expect(find('[data-filter="agent"][aria-selected="true"]')?.textContent).toBe('私聊')
  // 12-13: entry rows scroll with the list (first child of the scroller); the filter chips stay pinned outside it.
  expect(find('.t2s-scroll')?.firstElementChild?.classList.contains('t2o-head')).toBe(true)
  expect(find('.t2o-filters')?.closest('.t2s-scroll')).toBeNull()
  for (const filter of ['all', 'team', 'project', 'agent']) {
    await click(`[data-filter="${filter}"]`)
    const actions = [...host.querySelectorAll('.t2o-head [data-act]')].map((el) => el.getAttribute('data-act'))
    expect(actions).toEqual([`new-${filter === 'all' ? 'chat' : filter}`, 'agents'])
    expect(find(entry)?.textContent).toBe('Agents')
    expect(find(entry)?.closest('.t2s-special-row')?.querySelectorAll('button')).toHaveLength(1)
    expect(find(entry + ' .lucide-users')).toBeTruthy()
  }
  expect(localStorage.getItem('forsion_orbits_filter')).toBe('agent')
  expect(find('[data-act="new-agent"]')?.textContent).toBe('新 Agent')
  await click('[data-act="new-agent"]')
  expect(profile().params).toMatchObject({ creating: true, reuseKey: 'primary' })
  setLocaleGlobal('en')
  expect(translate('orbits.filter.agent')).toBe('Direct')
})

it('uses the same left workspace on entry, tab changes, back and close; only the roster includes disabled agents', async () => {
  await renderSidebar()
  expect(getView('agent-profile')?.workspaceSource).toBe('agents')
  expect(host.textContent).not.toContain('Retired')
  await click(entry)
  expect(find('.agents-roster')?.textContent).toContain('Retired')
  expect(find(entry)).toBeNull()
  expect(ws().leftLeaves.map((l) => l.type)).toEqual(['workspace'])
  await click('.agents-roster-list .agents-roster-item')
  const id = profile().id
  await click(back)
  expect(find(entry)).toBeTruthy()
  expect(ws().getActiveLeaf()?.type).toBe('chat')
  await act(async () => ws().activateLeaf(id))
  expect(find(back)).toBeTruthy()
  expect(profile().params.agentSlug).toBe('writer')
  await act(async () => ws().closeLeaf(id))
  expect(find(entry)).toBeTruthy()
  expect(find('.agents-roster')).toBeNull()
  expect(ws().leftLeaves[0].params.mode).toBe('orbits')
})

it('keeps the profile and opens a fresh chat if the previous chat was closed', async () => {
  await renderSidebar()
  const chat = ws().getActiveLeaf()!.id
  await click(entry)
  const id = profile().id
  await act(async () => ws().closeLeaf(chat))
  expect(ws().mainTabs.map((t) => t.type)).toEqual(['agent-profile'])
  await click(back)
  expect(ws().getActiveLeaf()?.type).toBe('chat')
  expect(profile().id).toBe(id)
  expect(find(entry)).toBeTruthy()
})

it('closes the + menu when the list scrolls, since its anchor scrolls away with the entry rows', async () => {
  await renderSidebar()
  await click('.t2o-plus')
  expect(document.querySelector('[data-lcl-menu]')).toBeTruthy()
  await act(async () => { find('.t2s-scroll')!.dispatchEvent(new Event('scroll')) })
  expect(document.querySelector('[data-lcl-menu]')).toBeNull()
})

it('keeps details compact but edits the selected agent in the main profile', async () => {
  await renderSidebar()
  await click('.t2o-row .t2o-tail')
  await act(async () => document.querySelector<HTMLElement>('[data-act="agent-details"]')!.click())
  expect(showDetails).toHaveBeenCalledWith({ kind: 'agent', slug: 'writer' })
  expect(profile()).toBeUndefined()
  await click('.t2o-row .t2o-tail')
  const edit = [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu button')].find((b) => b.textContent?.trim() === '编辑 Agent')
  await act(async () => edit!.click())
  expect(profile()?.params).toMatchObject({ agentSlug: 'writer', creating: false })
})

it('navigates phone list → roster → profile and back one level at a time with native and system Back', async () => {
  await renderSidebar(true)
  expect(find('.pl-chips [data-filter="agent"]')?.textContent).toBe('私聊')
  expect(find('.t2o-head')).toBeNull()
  expect(find('.t2s-scroll .t2o-agents-entry .t2s-srow-sub')?.textContent).toBe('Writer、Editor')
  await click('[data-filter="project"]')
  await click('.t2o-agents-entry')
  expect(ws().leftVisible).toBe(true)
  expect(nativeChromeState()).toMatchObject({ mode: 'shell', leftBack: true, title: 'Agents' })
  expect(nativeChromeState()).not.toHaveProperty('spaces')
  expect(find(back)).toBeNull()
  await click('.agents-roster-list .agents-roster-item')
  expect(ws().leftVisible).toBe(false)
  expect(profile().params.agentSlug).toBe('writer')
  expect(find('.mb-shell')?.dataset.nav).toBe('detail')
  await act(async () => { expect(dispatchNativeChromeAction('left')).toBe(true) })
  expect(find('.agents-roster')).toBeTruthy()
  const probe = new CustomEvent('forsion:mobile-list-back', { cancelable: true, detail: { probe: true } })
  expect(window.dispatchEvent(probe)).toBe(false)
  expect(ws().getActiveLeaf()?.type).toBe('agent-profile')
  await act(async () => { window.dispatchEvent(new Event('forsion:mobile-list-back', { cancelable: true })) })
  expect(find('.t2o-agents-entry')).toBeTruthy()
  expect(ws().leftVisible).toBe(true)
  await click('.t2o-agents-entry')
  await act(async () => { expect(dispatchNativeChromeAction('left')).toBe(true) })
  expect(nativeChromeState()).toHaveProperty('spaces')
  expect(ws().leftVisible).toBe(true)
  expect(ws().mainLeaves.filter((l) => l.type === 'agent-profile')).toHaveLength(1)
  expect(find('.t2o-agents-entry')).toBeTruthy()
})

it.each(['sessions', 'orbits'])('restores the saved %s sidebar after leaving Agents', async (mode) => {
  await renderSidebar(false, mode)
  const sidebar = find('.t2sw-body')!.firstElementChild!.className
  await act(async () => openAgentsSpace())
  expect(find('.agents-roster')).toBeTruthy()
  expect(ws().leftLeaves[0].params.mode).toBe(mode)
  await click(back)
  expect(find('.agents-roster')).toBeNull()
  expect(find('.t2sw-body')!.firstElementChild!.className).toBe(sidebar)
  expect(ws().leftLeaves[0].params.mode).toBe(mode)
})

it('returns to the last surviving chat on the single-column shell', () => {
  const stop = trackChatActivations()
  try {
    const a = ws().openView('chat', { reuseKey: 'primary' }, 'main')!
    const b = ws().openView('chat', { sessionId: 'B', followActive: false }, 'main', { newTab: true, sourceId: a.id })!
    const c = ws().openView('chat', { sessionId: 'C', followActive: false }, 'main', { newTab: true, sourceId: b.id })!
    expect(ws().mainTabs).toHaveLength(3)
    ws().activateLeaf(c.id)
    ws().activateLeaf(b.id)
    openAgentsSpace()
    ws().closeLeaf(b.id)
    expect(ws().activeMainId).toBe(profile().id)
    backToChats(true)
    expect(ws().activeMainId).toBe(c.id)
    expect(ws().leftVisible).toBe(true)
  } finally {
    stop()
  }
})

// Automation and Creations folded into Tangu (12-12): two entry rows under Agents, behind the host gates.
const automationEntry = '[data-act="automation"]'
const automationBack = '[data-act="automation-back"]'
const creationsEntry = '[data-act="artificial"]'
const headActs = () => [...host.querySelectorAll('.t2o-head [data-act]')].map((el) => el.getAttribute('data-act'))
function gatesOn() {
  vi.stubGlobal('tangu', { backendStatus: async () => ({ ok: true }), productsList: async () => [] })
  // enabled is computed when the store is created; toggle() would also install Spaces.
  useBuiltins.setState((s) => ({ enabled: { ...s.enabled, artificial: true } }))
  usePluginStore.setState((s) => ({ listSources: [...s.listSources, { pluginId: 'automation', item: {
    id: 'rules', title: 'Rules', items: () => [], subscribe: () => () => {}, open() {},
  } }] }))
}

it('lists new chat, Agents, Automation and Creations in order only while their gates are open', async () => {
  await renderSidebar()
  expect(headActs()).toEqual(['new-chat', 'agents'])
  await act(async () => root.unmount())
  root = createRoot(host)
  useWorkspace.setState({ mainLeaves: [], leftLeaves: [], rightLeaves: [], activeMainId: null })
  gatesOn()
  await renderSidebar()
  expect(headActs()).toEqual(['new-chat', 'agents', 'automation', 'artificial'])
  expect(find(automationEntry)?.textContent).toBe(translate('space.automation'))
  expect(find(creationsEntry)?.textContent).toBe(translate('space.artificial'))
})

it('drills the left column into Automation, goes back to the chat and leaves the tab, and closes back to the sessions', async () => {
  gatesOn()
  await renderSidebar()
  expect(getView('automation-detail')?.workspaceSource).toBe(AUTOMATION_WORKSPACE_MODE)
  await click(automationEntry)
  const page = () => ws().mainLeaves.filter((leaf) => leaf.type === 'automation-detail')
  expect(page()).toHaveLength(1)
  expect(ws().getActiveLeaf()?.type).toBe('automation-detail')
  expect(find(automationBack)).toBeTruthy()
  expect(find(automationEntry)).toBeNull()
  expect(find(entry)).toBeNull()
  expect(ws().leftLeaves.map((l) => l.type)).toEqual(['workspace'])
  await click(automationBack)
  expect(ws().getActiveLeaf()?.type).toBe('chat')
  expect(page()).toHaveLength(1)
  expect(find(automationBack)).toBeNull()
  expect(find(automationEntry)).toBeTruthy()
  await click(automationEntry)
  expect(page()).toHaveLength(1)
  expect(find(automationBack)).toBeTruthy()
  await act(async () => ws().closeLeaf(page()[0].id))
  expect(find(automationBack)).toBeNull()
  expect(find(automationEntry)).toBeTruthy()
  expect(ws().leftLeaves[0].params.mode).toBe('orbits')
})

// S1 is a direct chat with a local Writer (its orbit row stands for it); S2 is a plain chat shown as a session row.
it.each([
  ['agent orbit', 'S1', '.t2o-row'],
  ['session', 'S2', '.t2s-srow'],
])('highlights only the Creations row while its tab is in front, then restores the %s highlight', async (_, activeId, rowSel) => {
  gatesOn()
  const now = Date.now()
  const session = (id: string, title: string) => ({ id, title, created_at: now, updated_at: now, model_id: '', summary: '', projectless: true })
  useApp.setState({
    agentDefs: useApp.getState().agentDefs.map((a) => a.slug === 'writer' ? { ...a, libraryDir: '/agents/writer' } : a),
    sessions: [session('S1', 'Writer chat'), session('S2', 'Plain chat')] as unknown as ReturnType<typeof useApp.getState>['sessions'],
    activeId,
    configBySession: { S1: { soloAgentSlug: 'writer' } } as unknown as ReturnType<typeof useApp.getState>['configBySession'],
  })
  await renderSidebar()
  const activeRows = () => [...host.querySelectorAll<HTMLElement>('.active')]
  const rowActive = () => activeRows().some((el) => el.matches(rowSel) && !!el.textContent?.includes(activeId === 'S1' ? 'Writer' : 'Plain chat'))
  // Positive control: before Creations, the selected chat's row is highlighted.
  expect(rowActive()).toBe(true)
  expect(find(creationsEntry + '.active')).toBeNull()
  const chat = ws().getActiveLeaf()!.id
  await click(creationsEntry)
  expect(ws().getActiveLeaf()?.type).toBe('artificial')
  expect(activeRows()).toEqual([find(creationsEntry)])
  expect(useApp.getState().activeId).toBe(activeId)
  expect(find('.agents-roster')).toBeNull()
  await act(async () => ws().activateLeaf(chat))
  expect(find(creationsEntry + '.active')).toBeNull()
  expect(rowActive()).toBe(true)
})

it.each([false, true])('shows only enabled Super Agent badges and clears stale results (phone %s)', async phone => {
  const api = await import('../services/backendService')
  const targets = await import('../services/engine/targets')
  const kind = vi.spyOn(targets, 'homeKind').mockReturnValue('local')
  const flags = vi.spyOn(api, 'superFlags').mockResolvedValue({ enabled: ['writer'] })
  try {
    await renderSidebar(phone)
    expect(find('.t2o-super')?.textContent).toBe('Super')
    expect(find('.t2o-super')?.closest('button')?.textContent).toContain('Writer')
    expect(host.querySelectorAll('.t2o-super')).toHaveLength(1)
    flags.mockRejectedValue(new Error('unavailable'))
    const cfg = useApp.getState().cfg
    await act(async () => { useApp.setState({ cfg: { ...cfg, backendUrl: 'http://localhost:9876' } }) })
    expect(find('.t2o-super')).toBeNull()
    await act(async () => { useApp.setState({ cfg }) })
    expect(find('.t2o-super')).toBeNull()
  } finally {
    flags.mockRestore()
    kind.mockRestore()
  }
})

it('refreshes the same chat tabs only when the local day or timezone offset changes', async () => {
  const pane = vi.spyOn(await import('./chat2/SidebarPane'), 'SidebarPane')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 4, 8, 23, 59).getTime())
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset')
  const refreshTabs = () => act(async () => useWorkspace.setState({ mainTabs: [...ws().mainTabs] }))
  const time = () => find('[data-sel-id="unchanged"] .t2s-srow-time')?.textContent
  try {
    useApp.setState({ sessions: [{
      id: 'unchanged', title: 'Same chat', projectless: true, created_at: '2026-05-08', updated_at: '2026-05-08T14:35:00',
      model_id: null, archived: false, emoji: null, agent_config: null,
    }] })
    await renderSidebar()
    expect(time()).toBe('14:35')
    pane.mockClear()
    await refreshTabs()
    expect(pane).not.toHaveBeenCalled()
    clock.mockReturnValue(new Date(2026, 4, 9, 0, 1).getTime())
    await refreshTabs()
    expect(time()).toBe('昨天')
    pane.mockClear()
    offset.mockReturnValue(new Date(Date.now()).getTimezoneOffset() + 60)
    await refreshTabs()
    expect(pane).toHaveBeenCalled()
  } finally {
    offset.mockRestore()
    clock.mockRestore()
    pane.mockRestore()
  }
})

it('reuses workspace groups between chats and refreshes them on directory and channel changes', async () => {
  const { workspaces, defaultWsDir, channelWorkspaces, activeId } = useApp.getState()
  const read = vi.fn(workspaces)
  try {
    useApp.setState({ workspaces: read, activeId: 'first', defaultWsDir: '/first' })
    await renderSidebar()
    expect(find('[data-workspace-key="/first"]')).toBeTruthy()
    read.mockClear()
    await act(async () => useApp.setState({ activeId: 'second' }))
    expect(read).not.toHaveBeenCalled()
    await act(async () => useApp.setState({ defaultWsDir: '/second' }))
    expect(find('[data-workspace-key="/first"]')).toBeNull()
    expect(find('[data-workspace-key="/second"]')).toBeTruthy()
    await act(async () => useApp.setState({ channelWorkspaces: [{ key: '/channel', kind: 'channel', path: '/channel', name: 'Channel', channel: 'telegram' }] }))
    expect(find('[data-workspace-key="/channel"]')).toBeTruthy()
  } finally {
    await act(async () => useApp.setState({ workspaces, defaultWsDir, channelWorkspaces, activeId }))
  }
})
