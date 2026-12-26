import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ViewDefinition, ViewProps } from '@lcl/engine'
import { MAIN_SCOPE, pageStoreFor } from '@amadeus/store/pageStore'
import { NATIVE_FEATURE_IDS, isNativeFeatureId, nativeFeatureEnabled, nativeFeatureSpaceIds, type NativeFeatureId } from '../../../shared/nativeFeatures'

const state = vi.hoisted(() => ({
  profile: { spaces: ['tangu', 'amadeus', 'calendar', 'automation', 'public'], nativeFeatures: [] as NativeFeatureId[] | undefined },
  views: new Map<string, unknown>(),
}))
vi.mock('../product', () => ({ PRODUCT: state.profile }))
vi.mock('@lcl/engine', () => ({
  registerView: (view: { type: string }) => state.views.set(view.type, view),
  addCommand: vi.fn(),
  registerSpace: vi.fn(), unregisterSpace: vi.fn(), addRibbonIcon: vi.fn(), removeRibbonIcon: vi.fn(),
  setActiveSpace: vi.fn(), useSpaceStore: { getState: () => ({ spaces: [] }) }, useWorkspace: { getState: () => ({}) },
  Skeleton: ({ variant }: { variant: string }) => variant,
  // features/amadeus picks the whiteboard's right companions by shell form at registration; desktop is not single-column.
  inSingleColumnShell: () => false,
  // registerTanguViews registers the Summary right-panel view only outside the mobile shell.
  UI_MODE: 'desktop',
}))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ tr: (key: string) => key }), subscribe: () => () => {} } }))
vi.mock('../components/SpaceButton', () => ({ SpaceButton: () => null }))
vi.mock('../views/DashboardCompactViews', () => ({ CalendarDashboardCard: () => null, TodoDashboardCard: () => null }))
vi.mock('../views/ChatView', () => ({ ChatView: () => 'Chat' }))
vi.mock('../views/OrbitsView', () => ({ OrbitsView: () => null, AgentsSidebar: () => null, AutomationSidebar: () => null }))
vi.mock('../views/SessionsView', () => ({ SessionsView: () => null }))
vi.mock('../views/newChatComposer', () => ({ NewChatComposer: () => null, mountNewChatComposer: vi.fn(), sendFromNewChat: vi.fn(), startNewChatCall: vi.fn() }))
vi.mock('../views/RightViews', () => ({ MemoryPanelView: () => null, SubchatsView: () => null, SessionFilesView: () => null, TocView: () => null }))
vi.mock('../views/SpecialViews', () => ({ AgentsDetailSpecialView: () => null, WorkspaceDetailSpecialView: () => null, openSpecial: vi.fn() }))
vi.mock('../amadeusViews', () => ({ AmadeusEditorView: () => 'Notes', AmadeusBacklinksView: () => null, NoteTabIcon: () => null }))
vi.mock('../views/AmadeusDbView', () => ({ AmadeusDbView: () => null }))
vi.mock('../views/AmadeusDrawingView', () => ({ AmadeusDrawingView: () => null }))
vi.mock('../views/DashboardView', () => ({ DashboardView: () => null }))
vi.mock('../views/AmadeusPluginFileView', () => ({ AmadeusPluginFileView: () => null }))
vi.mock('../views/AmadeusPdfView', () => ({ AmadeusPdfView: () => null }))
vi.mock('../views/AmadeusImageView', () => ({ AmadeusImageView: () => null }))
vi.mock('../views/AmadeusMediaView', () => ({ AmadeusMediaView: () => null }))
vi.mock('../amadeusPanels', () => ({ AmadeusSearchView: () => null, AmadeusTagsView: () => null, AmadeusLocalGraphView: () => null }))
vi.mock('../views/PublicView', () => ({ PublicView: () => null }))
vi.mock('../views/automation/AutomationListView', () => ({ AutomationListView: () => null }))
vi.mock('../views/automation/AutomationDetailView', () => ({ AutomationDetailView: () => null }))
vi.mock('../views/automation/AutomationRunsView', () => ({ AutomationRunsView: () => null }))

import { registerAmadeusViews } from './amadeus'
import { activateTangu, registerTanguViews } from './tangu'
import { registerOperationsViews } from './operations'
import { installCalendarViews } from '../builtins/calendar'
import { amadeusAvailable, inboxAvailable, miniFeatureAvailable, museAvailable, sessionsAvailable } from './runtime'
import * as seam from '../amadeus/plugins/tanguSeam'
const register = () => { registerAmadeusViews(); registerTanguViews(); registerOperationsViews(); installCalendarViews() }

// 核心插件化 2e:Tangu 激活时交给宿主的接缝槽(模块级,测试之间要清掉)
const SLOTS = [
  [seam.setTanguInboxTasks, seam.readTanguInboxTasks],
  [seam.setTanguPrefs, seam.readTanguPrefs],
  [seam.setTanguNewChat, seam.readTanguNewChat],
  [seam.setTanguSidebarModes, seam.readTanguSidebarModes],
  [seam.setTanguChatOutline, seam.readTanguChatOutline],
  [seam.setTanguChatViews, seam.readTanguChatViews],
] as const

beforeEach(() => {
  state.views.clear()
  for (const [set] of SLOTS) set(null)
  state.profile.nativeFeatures = []
  vi.stubGlobal('window', { amadeus: {} })
})

describe('native package contribution boundary', () => {
  it('shows a skeleton for restored vault tabs while chat can render', () => {
    state.profile.nativeFeatures = ['amadeus', 'tangu']
    const render = (type: string) => renderToStaticMarkup((state.views.get(type) as ViewDefinition).factory({
      leaf: { loc: 'main' }, params: {},
    } as ViewProps))
    const page = pageStoreFor(MAIN_SCOPE)
    // Static rendering asks Zustand for the initial snapshot, before startup has selected a vault.
    const snapshot = vi.spyOn(page, 'getInitialState').mockImplementation(page.getState)
    page.setState({ onlineVaultOpening: new Promise<void>(() => {}) })
    try {
      register()
      expect(render('chat')).toBe('Chat')
      for (const type of ['amadeus-editor', 'amadeus-db', 'amadeus-drawing', 'dashboard', 'amadeus-plugin-file']) {
        expect(render(type)).toBe('document')
      }
      page.setState({ onlineVaultOpening: undefined })
      expect(render('amadeus-editor')).toBe('Notes')
    } finally {
      page.setState({ onlineVaultOpening: undefined })
      snapshot.mockRestore()
    }
  })

  it('blocks calendar editors, dashboard cards and chat cards until vault identity is known', () => {
    state.profile.nativeFeatures = ['amadeus', 'calendar']
    const page = pageStoreFor(MAIN_SCOPE)
    const snapshot = vi.spyOn(page, 'getInitialState').mockImplementation(page.getState)
    const props = { leaf: { loc: 'main' }, params: {} } as ViewProps
    page.setState({ onlineVaultOpening: new Promise<void>(() => {}) })
    try {
      register()
      for (const type of ['todo-list', 'calendar', 'calendar-side', 'calendar-config']) {
        const view = state.views.get(type) as ViewDefinition
        expect(renderToStaticMarkup(view.factory(props))).toBe('list')
        if (type === 'calendar' || type === 'todo-list') {
          expect(renderToStaticMarkup(view.dashboard!.factory!(props, { size: 'lg' }))).toBe('list')
          expect(renderToStaticMarkup(view.intelligent!.render())).toBe('list')
        }
      }
      page.setState({ onlineVaultOpening: undefined, vaultRestoreFailed: true })
      const view = state.views.get('todo-list') as ViewDefinition
      expect(renderToStaticMarkup(view.intelligent!.render())).toBe('list')
      page.setState({ vaultRestoreFailed: false })
      expect(renderToStaticMarkup(view.intelligent!.render())).toBe('')
    } finally {
      page.setState({ onlineVaultOpening: undefined, vaultRestoreFailed: false })
      snapshot.mockRestore()
    }
  })

  it('does not activate any business view from a full product profile or a plugin-data bridge alone', () => {
    register()
    expect([...state.views.keys()]).toEqual([])
    expect(amadeusAvailable()).toBe(false)
    expect(sessionsAvailable()).toBe(false)
    expect(NATIVE_FEATURE_IDS.every((id) => !miniFeatureAvailable(id))).toBe(true)
  })

  it('installs only Tangu views when only its package is present', () => {
    state.profile.nativeFeatures = ['tangu']
    register()
    expect(state.views.has('chat')).toBe(true)
    expect(state.views.has('chat-panel')).toBe(true)
    expect(state.views.has('amadeus-editor')).toBe(false)
    expect(state.views.has('calendar')).toBe(false)
    expect(state.views.has('automation-detail')).toBe(false)
    expect(state.views.has('public-view')).toBe(false)
    expect(state.views.has('library-work')).toBe(false)
    expect(state.views.has('library-shared')).toBe(false)
    expect(sessionsAvailable()).toBe(true)
  })

  it('hands the host seams over only when Tangu activates', () => {
    register()
    expect(SLOTS.map(([, read]) => read())).toEqual(SLOTS.map(() => null))
    state.profile.nativeFeatures = ['tangu']
    register()
    expect(SLOTS.filter(([, read]) => read() === null)).toEqual([])
  })

  // 界面热更新 3b:Tangu 唯一的入口。探针的门比 Tangu 宽 —— automation-only 也要 ctx.tangu,只是没有对话那几块
  it('activateTangu installs the probe for Tangu or automation, and hands askInChat over only with Tangu', () => {
    const probes: Record<string, unknown>[] = []
    const host = { installSlice: () => {}, installProbe: (p: Record<string, unknown>) => { probes.push(p) } }
    activateTangu(host)
    expect(probes).toEqual([])
    expect(state.views.has('chat')).toBe(false)
    state.profile.nativeFeatures = ['automation']
    activateTangu(host)
    expect(probes).toEqual([{}])
    expect(state.views.has('chat')).toBe(false)
    state.profile.nativeFeatures = ['tangu']
    activateTangu(host)
    expect(probes).toHaveLength(2)
    expect(typeof probes[1].askInChat).toBe('function')
    expect(state.views.has('chat')).toBe(true)
    state.profile.nativeFeatures = undefined // 老档案(没写 nativeFeatures):照旧装探针
    state.profile.spaces = state.profile.spaces.filter((x) => x !== 'tangu' && x !== 'automation')
    activateTangu(host)
    expect(probes).toEqual([{}, probes[1], {}])
    state.profile.spaces = ['tangu', 'amadeus', 'calendar', 'automation', 'public']
  })

  it('adds and removes Calendar independently of Amadeus between page boots', () => {
    state.profile.nativeFeatures = ['amadeus', 'calendar']
    register()
    expect(state.views.has('amadeus-editor')).toBe(true)
    expect(state.views.has('dashboard')).toBe(true)
    expect(state.views.has('calendar')).toBe(true)
    expect(state.views.has('todo-list')).toBe(true)
    expect(state.views.has('home-week')).toBe(true)
    expect(state.views.has('home-tasks')).toBe(true)
    expect(state.views.has('chat')).toBe(false)
    state.views.clear()
    state.profile.nativeFeatures = ['amadeus']
    register()
    expect(state.views.has('amadeus-editor')).toBe(true)
    expect(state.views.has('calendar')).toBe(false)
    expect(state.views.has('calendar-config')).toBe(false)
    expect(state.views.has('home-week')).toBe(false)
    expect(state.views.has('home-tasks')).toBe(false)
  })

  it('requires the Amadeus bridge and contribution before Calendar can activate', () => {
    state.profile.nativeFeatures = ['calendar']
    register()
    expect(state.views.size).toBe(0)
    state.profile.nativeFeatures = ['amadeus', 'calendar']
    vi.stubGlobal('window', {})
    register()
    expect(state.views.size).toBe(0)
  })

  it('separates automation and publishing from Tangu view activation', () => {
    state.profile.nativeFeatures = ['automation', 'public']
    register()
    expect([...state.views.keys()].sort()).toEqual(['automation-detail', 'automation-list', 'automation-runs', 'public-view'])
    expect(sessionsAvailable()).toBe(false)
  })

  it('preserves existing desktop product behavior when there is no explicit installation list', () => {
    state.profile.nativeFeatures = undefined
    register()
    expect(state.views.has('chat')).toBe(true)
    expect(state.views.has('amadeus-editor')).toBe(true)
    expect(state.views.has('calendar')).toBe(true)
    expect(state.views.has('public-view')).toBe(true)
    expect(state.views.has('library-work')).toBe(true)
    expect(state.views.has('library-shared')).toBe(true)
    expect(sessionsAvailable()).toBe(true)
    expect(miniFeatureAvailable('amadeus')).toBe(true)
  })

  it('grants Inbox and Muse with the tangu package on a Unit, and by profile spaces on legacy hosts', () => {
    const engine = { tangu: { backendStatus: async () => ({}) } }
    state.profile.nativeFeatures = ['tangu']
    vi.stubGlobal('window', engine)
    expect(inboxAvailable()).toBe(true)
    expect(museAvailable()).toBe(true)
    state.profile.nativeFeatures = ['amadeus']
    expect(inboxAvailable()).toBe(false)
    expect(museAvailable()).toBe(false)
    state.profile.nativeFeatures = ['tangu']
    vi.stubGlobal('window', { tangu: {} }) // Unit whose Tangu runs on the cloud fleet only: no local engine
    expect(inboxAvailable()).toBe(false)
    expect(museAvailable()).toBe(false)
    const spaces = state.profile.spaces
    state.profile.nativeFeatures = undefined // legacy: profile spaces decide, the local backend is still required
    vi.stubGlobal('window', engine)
    expect(inboxAvailable()).toBe(false)
    expect(museAvailable()).toBe(false)
    state.profile.spaces = [...spaces, 'inbox', 'muse']
    expect(inboxAvailable()).toBe(true)
    expect(museAvailable()).toBe(true)
    vi.stubGlobal('window', { tangu: { mobile: true } }) // mobile shell keeps its local inbox; Muse needs the engine
    expect(inboxAvailable()).toBe(true)
    expect(museAvailable()).toBe(false)
    state.profile.spaces = spaces
  })

  it('enables ordinary Web inbox without a local engine, while keeping Unit projections isolated', () => {
    state.profile.nativeFeatures = undefined
    state.profile.spaces = [...state.profile.spaces, 'inbox']
    vi.stubGlobal('window', { tangu: { cloudWeb: true } })
    expect(inboxAvailable()).toBe(true)
    expect(museAvailable()).toBe(false)
    vi.stubGlobal('window', { tangu: { cloudWeb: true, unitPage: true } })
    expect(inboxAvailable()).toBe(false)
    vi.stubGlobal('window', { tangu: { cloudWeb: true, unitPage: true, unitPublicEntry: true } })
    expect(inboxAvailable()).toBe(true)
    state.profile.spaces = state.profile.spaces.filter((s) => s !== 'inbox')
    vi.stubGlobal('window', { tangu: { cloudWeb: true } })
    expect(inboxAvailable()).toBe(false)
    state.profile.nativeFeatures = []
    expect(inboxAvailable()).toBe(false)
  })

  it('provides stable Space identities and never lets legacy flags bypass an explicit empty list', () => {
    expect(nativeFeatureSpaceIds(['amadeus', 'calendar', 'amadeus'])).toEqual(['amadeus', 'calendar'])
    expect(isNativeFeatureId('server-admin')).toBe(false)
    expect(isNativeFeatureId('amadeus')).toBe(true)
    expect(nativeFeatureEnabled({ spaces: ['tangu'], nativeFeatures: [] }, 'tangu', true)).toBe(false)
    expect(nativeFeatureEnabled({ spaces: ['tangu'] }, 'tangu')).toBe(true)
  })
})
